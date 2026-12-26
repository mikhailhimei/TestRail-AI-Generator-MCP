import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

for (const { allowSourceRead, timeoutMs, expected } of [
  { allowSourceRead: false, expected: 1_800_000 },
  { allowSourceRead: true, expected: 2_400_000 },
  { allowSourceRead: true, timeoutMs: 40, expected: 40 }
]) {
  test(`generation deadline: source=${allowSourceRead}, override=${timeoutMs}`, async t => {
    const originalSetTimeout = globalThis.setTimeout;
    const deadlines = [];
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
      // Exercise the real HTTP/abort path without waiting thirty minutes.
      if (delay === expected) {
        deadlines.push(delay);
        return originalSetTimeout(callback, 40, ...args);
      }
      return originalSetTimeout(callback, delay, ...args);
    });
    const token = 't'.repeat(40);
    let aborted = false;
    const server = createBridge({ token, timeoutMs, generate: async (data, signal) => {
      if (data.prompt === 'success') return '{"cases":[]}';
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        aborted = true;
        reject(signal.reason);
      }, { once: true }));
    } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const generate = prompt => fetch(`${base}/generate`, { method: 'POST', headers,
      body: JSON.stringify({ prompt, systemPrompt: '', model: '', images: [], allowSourceRead }) });
    try {
      const response = await generate('wait');
      assert.equal(response.status, 504);
      const { error } = await response.json();
      assert.match(error, /Превышено время генерации/);
      assert.ok(error.includes(`(${expected / 1000} сек.)`));
      assert.doesNotMatch(error, /отменена/);
      assert.equal(aborted, true);
      assert.deepEqual(deadlines, [expected]);
      // A timeout must release the generation slot for the next request.
      const next = await generate('success');
      assert.equal(next.status, 200);
      assert.equal((await next.json()).text, '{"cases":[]}');
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
