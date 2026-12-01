import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openCodexLogin } from '../testrail-chat/runtime/gemini-auth.mjs';

test('Codex browser login runs directly without a terminal and reuses an active login', async () => {
  let launches = 0;
  let unreferenced = false;
  const child = Object.assign(new EventEmitter(), { pid: 1234, unref() { unreferenced = true; } });
  const command = ['C:\\Codex files\\codex.exe', ['login']];
  const launch = (binary, args, options) => {
    launches++;
    assert.equal(binary, command[0]);
    assert.deepEqual(args, ['login']);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.timeout, 300_000);
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  try {
    const first = openCodexLogin(command, { launch });
    assert.equal(openCodexLogin(command, { launch }), first);
    assert.deepEqual(await first, { pid: 1234 });
    assert.equal(unreferenced, true);
    assert.equal(launches, 1);
    child.emit('close', 0);
    await openCodexLogin(command, { launch });
    assert.equal(launches, 2, 'completed login releases the launcher for another attempt');
  } finally { child.emit('close', 0); }
});

test('Codex background login reports launch failures and allows retry', async () => {
  let launches = 0;
  const launch = () => {
    launches++;
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', Object.assign(Error('missing CLI'), { code: 'ENOENT' })));
    return child;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(openCodexLogin(['missing-codex', ['login']], { launch }), /Не удалось запустить вход в Codex/);
  }
  assert.equal(launches, 2);
});

