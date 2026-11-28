import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoginSession } from '../testrail-chat/runtime/cli-login-session.mjs';
import { windowsLoginLauncher } from '../testrail-chat/runtime/gemini-auth.mjs';

test('completed CLI login closes successfully and failed login preserves its error code', async () => {
  for (const code of [0, 1, 41]) {
    assert.equal(await runLoginSession([process.execPath, ['-e', `process.exitCode = ${code}`]], { agent: 'codex' }), code);
  }
});

test('interactive Gemini and Qwen close only after a confirmed new login', async () => {
  for (const agent of ['gemini-mcp', 'qwen-mcp']) {
    let checks = 0;
    const code = await runLoginSession([process.execPath, ['-e', 'setInterval(() => {}, 1000)']], {
      agent, intervalMs: 40,
      checkAuth: async () => ({ authenticated: ++checks >= 4 ? true : checks === 2 ? null : false })
    });
    assert.equal(code, 0);
    assert.ok(checks >= 4);
  }
});

test('unknown status, probe failure and a pre-existing login never terminate the interactive CLI', async () => {
  for (const checkAuth of [async () => ({ authenticated: null }), async () => { throw Error('probe failed'); },
    async () => ({ authenticated: true })]) {
    assert.equal(await runLoginSession([process.execPath, ['-e', 'setTimeout(() => process.exit(23), 180)']], {
      agent: 'gemini-mcp', intervalMs: 20, checkAuth
    }), 23);
  }
});

test('Windows terminal exits on success and keeps a failure visible until dismissed', () => {
  const [, args] = windowsLoginLauncher(['node', ['login.js']], 'C:\\receipt');
  const helper = Buffer.from(args.at(-1), 'base64').toString('utf16le');
  assert.doesNotMatch(helper, /-NoExit/);
  const encoded = /-EncodedCommand ([A-Za-z0-9+/=]+)'/.exec(helper)[1];
  const interactive = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.match(interactive, /if \(\$LASTEXITCODE -eq 0\) \{ exit 0 \}/);
  assert.match(interactive, /Read-Host 'Press Enter to close'; exit 1/);
});
