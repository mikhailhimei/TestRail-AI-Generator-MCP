import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localAuthStatus, probeCopilotAuth, createAuthStatusReader } from '../testrail-chat/runtime/local-auth-status.mjs';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';
import { requireGeminiAuth, recordGeminiAuthFailure } from '../testrail-chat/runtime/gemini-auth.mjs';
import { runJsonCli } from '../testrail-chat/runtime/local-agents.mjs';

test('saved OAuth login differs from a selected method, expired token, configured key and logout', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'auth-status-'));
  try {
    for (const [agent, directory, method] of [['gemini-mcp', '.gemini', 'oauth-personal'], ['qwen-mcp', '.qwen', 'qwen-oauth']]) {
      const root = path.join(home, directory);
      await mkdir(root);
      const options = { home, env: {}, now: 1000 };
      assert.equal((await localAuthStatus(agent, options)).authenticated, false);
      await writeFile(path.join(root, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: method } } }));
      assert.equal((await localAuthStatus(agent, options)).authenticated, false, 'selected auth method is not a session');
      const filename = path.join(root, 'oauth_creds.json');
      await writeFile(filename, JSON.stringify({ access_token: 'secret-access', refresh_token: 'secret-refresh' }));
      const status = await localAuthStatus(agent, options);
      assert.deepEqual(status, { authenticated: true, basis: 'saved-session' });
      assert.doesNotMatch(JSON.stringify(status), /secret-/);
      await writeFile(filename, JSON.stringify({ access_token: 'secret-access', expiry_date: 999 }));
      assert.equal((await localAuthStatus(agent, options)).authenticated, false);
      await writeFile(filename, JSON.stringify({ access_token: 'secret-access', expiry_date: 2000 }));
      assert.equal((await localAuthStatus(agent, options)).authenticated, true);
      await rm(filename);
      assert.equal((await localAuthStatus(agent, options)).authenticated, false);
    }
    assert.deepEqual(await localAuthStatus('gemini-mcp', { home, env: { GEMINI_API_KEY: 'unverified-key' } }), { authenticated: null, basis: 'configured' });
    assert.equal((await localAuthStatus('qwen-mcp', { home, env: { OPENAI_API_KEY: 'unverified-key' } })).authenticated, null);
    assert.equal((await localAuthStatus('gemini-mcp', { home, env: { GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: 'true' } })).authenticated, null);
    await writeFile(path.join(home, '.gemini', 'oauth_creds.json'), 'invalid-json');
    assert.equal((await localAuthStatus('gemini-mcp', { home, env: {} })).authenticated, null);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('Codex uses login status without prompts and distinguishes logged out from failed checks', async () => {
  const command = () => ['node', ['codex.mjs']];
  const options = { command, run: async (binary, args) => {
    assert.equal(binary, 'node'); assert.deepEqual(args, ['codex.mjs', 'login', 'status']);
  } };
  assert.deepEqual(await localAuthStatus('codex', options), { authenticated: true, basis: 'cli' });
  assert.equal((await localAuthStatus('codex', { command, run: async () => { throw { code: 1, stderr: 'Not logged in' }; } })).authenticated, false);
  assert.equal((await localAuthStatus('codex', { command, run: async () => { throw { code: 1, stderr: 'Invalid settings' }; } })).authenticated, null);
  assert.equal((await localAuthStatus('codex', { command, run: async () => { throw { code: 'ENOENT' }; } })).authenticated, null);
});

test('Gemini UI and preflight share a snapshot and CLI rejection lasts until the session changes', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'gemini-consistent-auth-'));
  const root = path.join(home, '.gemini');
  const options = { home, env: {} };
  try {
    await mkdir(root);
    await writeFile(path.join(root, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
    await assert.rejects(requireGeminiAuth(options), { code: 'GEMINI_AUTH_REQUIRED' });
    assert.equal((await localAuthStatus('gemini-mcp', options)).authenticated, false);
    await writeFile(path.join(root, 'oauth_creds.json'), JSON.stringify({ refresh_token: 'rejected-session' }));
    await requireGeminiAuth(options);
    assert.equal((await localAuthStatus('gemini-mcp', options)).authenticated, true);
    await recordGeminiAuthFailure(options);
    assert.deepEqual(await localAuthStatus('gemini-mcp', options), { authenticated: false, basis: 'cli' });
    await assert.rejects(requireGeminiAuth(options), { code: 'GEMINI_AUTH_REQUIRED' });
    await writeFile(path.join(root, 'oauth_creds.json'), JSON.stringify({ refresh_token: 'new-session' }));
    assert.equal((await localAuthStatus('gemini-mcp', options)).authenticated, true);
    await requireGeminiAuth(options);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('Gemini code 41 preserves the real sanitized failure instead of claiming no login was configured', async () => {
  await assert.rejects(runJsonCli({ command: () => [process.execPath, []],
    args: ['-e', 'process.stderr.write("Account requires GOOGLE_CLOUD_PROJECT; Bearer secret-value"); process.exitCode = 41;'],
    cwd: tmpdir(), prompt: '', signal: new AbortController().signal, label: 'Gemini MCP', onEvent() {} }), error => {
      assert.equal(error.code, 'GEMINI_AUTH_FAILED');
      assert.match(error.message, /GOOGLE_CLOUD_PROJECT/);
      assert.doesNotMatch(error.message, /secret-value|Войдите в Google/);
      return true;
    });
});

test('CLI rejection invalidates a cached true status and the login button can reappear immediately', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'gemini-rejected-status-'));
  const keys = ['GEMINI_CLI_HOME', 'GEMINI_BIN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_GENAI_USE_VERTEXAI'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let server;
  try {
    await mkdir(path.join(home, '.gemini'));
    await writeFile(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
    await writeFile(path.join(home, '.gemini', 'oauth_creds.json'), JSON.stringify({ refresh_token: 'integration-session' }));
    const script = path.join(home, 'gemini.mjs');
    await writeFile(script, 'process.stdin.resume(); process.stderr.write("GOOGLE_CLOUD_PROJECT is required for this account"); process.exitCode=41;');
    keys.forEach(key => { delete process.env[key]; });
    process.env.GEMINI_CLI_HOME = home;
    process.env.GEMINI_BIN = script;
    const token = 't'.repeat(32);
    server = createBridge({ token });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const status = async () => (await fetch(base + '/auth/gemini-mcp/status', { headers })).json();
    assert.equal((await status()).authenticated, true);
    const response = await fetch(base + '/generate/gemini-mcp', { method: 'POST', headers,
      body: JSON.stringify({ prompt: 'test', systemPrompt: 'test', model: '', images: [] }) });
    const failure = await response.json();
    assert.equal(failure.code, 'GEMINI_AUTH_FAILED');
    assert.match(failure.error, /GOOGLE_CLOUD_PROJECT/);
    assert.deepEqual(await status(), { authenticated: false, basis: 'cli' });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(home, { recursive: true, force: true });
  }
});

test('Copilot reads only auth.getStatus from framed SDK responses and times out safely', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'copilot-status-'));
  const filename = path.join(directory, 'copilot.mjs');
  try {
    for (const authenticated of [true, false]) {
      await writeFile(filename, `
        if (!process.argv.includes('--headless') || !process.argv.includes('--stdio')) process.exit(1);
        let pending = '';
        process.stdin.on('data', chunk => {
          pending += chunk;
          const end = pending.indexOf('\\r\\n\\r\\n'); if (end < 0) return;
          const size = Number(/Content-Length: (\\d+)/.exec(pending)?.[1]);
          if (pending.length < end + 4 + size) return;
          const request = JSON.parse(pending.slice(end + 4, end + 4 + size));
          if (request.method !== 'auth.getStatus') process.exit(2);
          const json = JSON.stringify({jsonrpc:'2.0',id:request.id,result:{isAuthenticated:${authenticated},login:'private-user',token:'secret-token'}});
          const response = 'Content-Length: '+Buffer.byteLength(json)+'\\r\\n\\r\\n'+json;
          process.stdout.write(response.slice(0,8)); setTimeout(() => process.stdout.write(response.slice(8)), 10);
        });
      `);
      assert.deepEqual(await probeCopilotAuth([process.execPath, [filename]]), { authenticated, basis: 'cli' });
    }
    await writeFile(filename, 'process.stdin.resume();');
    assert.equal((await probeCopilotAuth([process.execPath, [filename]], { timeoutMs: 100 })).authenticated, null);
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('status reader coalesces requests and refreshes after login without returning CLI diagnostics', async () => {
  let calls = 0;
  const read = createAuthStatusReader({ command: () => ['codex', []], run: async () => { calls++; } });
  const [first, second] = await Promise.all([read('codex'), read('codex')]);
  assert.deepEqual(first, second); assert.equal(calls, 1);
  await read('codex'); assert.equal(calls, 1);
  read.clear('codex'); await read('codex'); assert.equal(calls, 2);
});

test('extension can check before pairing without exposing accounts or credentials', async () => {
  const token = 't'.repeat(32);
  let prompts = 0;
  const server = createBridge({ token, confirmPair: async () => { prompts++; return true; },
    authStatus: async () => ({ authenticated: true, basis: 'cli', login: 'private-user', token: 'secret-token' }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const agent of ['codex', 'gemini-mcp', 'copilot-mcp', 'qwen-mcp']) {
      const route = `${base}/auth/${agent}/status`;
      assert.equal((await fetch(route)).status, 403);
      assert.equal((await fetch(route, { headers: { Origin: 'https://example.com' } })).status, 403);
      const response = await fetch(route, { headers: { Origin: `chrome-extension://${'a'.repeat(32)}` } });
      assert.deepEqual(await response.json(), { authenticated: true, basis: 'cli' });
    }
    assert.equal(prompts, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
