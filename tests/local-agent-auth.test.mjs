import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { geminiAuthStatus, requireGeminiAuth, geminiLoginCommand, windowsLoginLauncher, openCliLogin, GEMINI_LOGIN_MESSAGE } from '../testrail-chat/runtime/gemini-auth.mjs';
import { runJsonCli } from '../testrail-chat/runtime/local-agents.mjs';
import { createBridge, agentLoginCommand } from '../testrail-chat/runtime/codex-bridge.mjs';

test('Gemini preflight handles missing settings, selected login, environment and custom home', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'gemini-auth-test-'));
  const options = { env: {}, home };
  try {
    assert.deepEqual(await geminiAuthStatus(options), { configured: false });
    await assert.rejects(requireGeminiAuth(options), { code: 'GEMINI_AUTH_REQUIRED', message: GEMINI_LOGIN_MESSAGE });
    for (const env of [{ GEMINI_API_KEY: 'test' }, { GOOGLE_API_KEY: 'test' }, { GOOGLE_GENAI_USE_GCA: 'true' }, { GOOGLE_GENAI_USE_VERTEXAI: 'true' }]) {
      assert.deepEqual(await geminiAuthStatus({ home, env }), { configured: true });
    }
    assert.deepEqual(await geminiAuthStatus({ home, env: { GOOGLE_GENAI_USE_GCA: 'false' } }), { configured: false });
    await mkdir(path.join(home, '.gemini'));
    const filename = path.join(home, '.gemini', 'settings.json');
    await writeFile(filename, JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
    assert.deepEqual(await geminiAuthStatus(options), { configured: true });
    await writeFile(path.join(home, '.gemini', 'oauth_creds.json'), JSON.stringify({ refresh_token: 'test-refresh' }));
    await requireGeminiAuth(options);
    assert.deepEqual(await geminiAuthStatus({ home: tmpdir(), env: { GEMINI_CLI_HOME: home } }), { configured: true });
    await writeFile(filename, '{}');
    assert.deepEqual(await geminiAuthStatus(options), { configured: false });
    await writeFile(filename, 'invalid json');
    await assert.rejects(geminiAuthStatus(options), /Не удалось прочитать настройки/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('interactive Windows launcher quotes executable paths and literal shell syntax', () => {
  const [binary, args] = geminiLoginCommand(["C:\\User's files\\node.exe", ['C:\\CLI\\gemini.js', '$(sensitive)']], 'win32');
  assert.equal(binary, 'powershell.exe');
  assert.ok(args.includes('-NoExit'));
  assert.equal(Buffer.from(args.at(-1), 'base64').toString('utf16le'), "& 'C:\\User''s files\\node.exe' 'C:\\CLI\\gemini.js' '$(sensitive)'");
  assert.deepEqual(geminiLoginCommand(['gemini', []], 'linux'), ['x-terminal-emulator', ['-e', 'gemini']]);
});

test('CLI auth exit is a useful login action instead of raw diagnostics', async () => {
  await assert.rejects(runJsonCli({ command: () => [process.execPath, []],
    args: ['-e', 'process.stderr.write("Please set an Auth method"); process.exitCode = 41;'],
    cwd: tmpdir(), prompt: '', signal: new AbortController().signal, label: 'Gemini MCP', onEvent: () => {} }),
  { code: 'GEMINI_AUTH_REQUIRED', message: GEMINI_LOGIN_MESSAGE });
});

test('Windows login explicitly opens a visible console and waits for its startup receipt', async () => {
  const [, args] = windowsLoginLauncher(['node', ['literal $(value)']], "C:\\User's files\\receipt");
  const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
  assert.match(script, /Start-Process.*-WindowStyle Normal -PassThru/);
  assert.match(script, /while \(!\(Test-Path -LiteralPath 'C:\\User''s files\\receipt'\)\)/);
  assert.match(script, /HasExited/);
  assert.match(script, /Stop-Process -Id \$loginWindow.Id/);
  assert.deepEqual(await openCliLogin(['node', []], 'Gemini', { platform: 'win32', execute: async (_, __, options) => {
    assert.equal(options.windowsHide, true, 'only the helper is hidden');
    return { stdout: '123\r\n' };
  } }), { pid: 123 });
  for (const execute of [async () => { throw Error('startup timeout'); }, async () => ({ stdout: '' })]) {
    await assert.rejects(openCliLogin(['node', []], 'Gemini', { platform: 'win32', execute }), /Не удалось открыть окно входа/);
  }
});

test('a failed terminal startup permits an immediate retry', async () => {
  let attempts = 0;
  const token = 'x'.repeat(32);
  const server = createBridge({ token, loginAgent: async () => { if (++attempts === 1) throw Error('terminal startup failed'); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/auth/gemini-mcp/login`;
  const headers = { Authorization: `Bearer ${token}`, Origin: `chrome-extension://${'a'.repeat(32)}` };
  try {
    assert.equal((await fetch(url, { method: 'POST', headers })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', headers })).status, 202);
    assert.equal(attempts, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Gemini login requires extension origin and permission, limits repeated launches', async () => {
  const token = 'x'.repeat(32);
  let launches = 0;
  const server = createBridge({ token, geminiAuth: async () => ({ configured: false }), geminiLogin: async () => { launches++; } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: `Bearer ${token}`, Origin: `chrome-extension://${'a'.repeat(32)}` };
  try {
    assert.equal((await fetch(base + '/auth/gemini-mcp/login', { method: 'POST' })).status, 403);
    assert.equal((await fetch(base + '/auth/gemini-mcp/login', { method: 'POST', headers: { Authorization: headers.Authorization } })).status, 403);
    assert.equal((await fetch(base + '/auth/gemini-mcp/login', { method: 'POST', headers: { ...headers, Origin: 'https://example.com' } })).status, 403);
    const status = await fetch(base + '/auth/gemini-mcp', { headers });
    assert.deepEqual(await status.json(), { configured: false });
    assert.equal((await fetch(base + '/auth/gemini-mcp/login', { method: 'POST', headers })).status, 202);
    assert.equal((await fetch(base + '/auth/gemini-mcp/login', { method: 'POST', headers })).status, 429);
    assert.equal(launches, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('all MCP agents can authorize before pairing only after local consent', async () => {
  for (const agent of ['codex', 'gemini-mcp', 'copilot-mcp', 'qwen-mcp']) {
    const launched = [];
    let consent = false;
    let prompts = 0;
    const server = createBridge({ token: 'x'.repeat(32), confirmPair: async () => { prompts++; return consent; },
      loginAgent: async name => { launched.push(name); } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Origin: `chrome-extension://${'a'.repeat(32)}` };
    try {
      const login = () => fetch(`${base}/auth/${agent}/login`, { method: 'POST', headers });
      assert.equal((await login()).status, 403);
      assert.deepEqual(launched, []);
      consent = true;
      const response = await login();
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), { opened: true, authenticated: null }, 'opening login never confirms authentication or exposes a pairing token');
      assert.deepEqual(launched, [agent]);
      assert.equal(prompts, 2);
      assert.equal((await fetch(`${base}/health`)).status, 401, 'authorization does not pair the extension');
      assert.equal((await login()).status, 429);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
});

test('each login uses the correct CLI and auth command, never a shell prompt', () => {
  const saved = Object.fromEntries(['CODEX_BIN', 'GEMINI_BIN', 'COPILOT_BIN', 'QWEN_BIN'].map(key => [key, process.env[key]]));
  try {
    for (const key of Object.keys(saved)) process.env[key] = `/test/${key}.mjs`;
    for (const [agent, key, args] of [['codex', 'CODEX_BIN', ['login']], ['gemini-mcp', 'GEMINI_BIN', []],
      ['copilot-mcp', 'COPILOT_BIN', ['login']], ['qwen-mcp', 'QWEN_BIN', []]]) {
      assert.deepEqual(agentLoginCommand(agent), [process.execPath, [`/test/${key}.mjs`, ...args]]);
    }
    assert.throws(() => agentLoginCommand('unknown'), /Неизвестный CLI/);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
