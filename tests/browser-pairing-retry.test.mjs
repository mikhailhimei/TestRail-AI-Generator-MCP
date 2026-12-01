import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';
import { createBrowserPairing } from '../testrail-chat/runtime/browser-pairing.mjs';

test('retrying pairing reopens the same approval page and completes every waiting request', async () => {
  const opened = [];
  let onOpen;
  const nextOpen = () => new Promise(resolve => { onOpen = resolve; });
  const token = 'retry-token-'.repeat(4);
  const server = createBridge({ token, browserPairingOptions: { openBrowser: async url => { opened.push(url); onOpen?.(url); } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = () => fetch(`${base}/pair`, { method: 'POST', headers: { Origin: `chrome-extension://${'a'.repeat(32)}` }, signal: AbortSignal.timeout(3000) });
  const requests = [];
  try {
    const firstOpen = nextOpen();
    requests.push(request()); requests.at(-1).catch(() => {});
    const firstUrl = await firstOpen;
    // The user closes the page or panel and clicks Connect again while the first request still waits.
    const retryOpen = nextOpen();
    requests.push(request()); requests.at(-1).catch(() => {});
    assert.equal(await retryOpen, firstUrl);
    assert.equal(opened.length, 2);
    const html = await (await fetch(firstUrl)).text();
    const action = /action="([^"]+\/allow)"/.exec(html)[1];
    assert.equal((await fetch(base + action, { method: 'POST', headers: { Origin: base } })).status, 200);
    for (const response of await Promise.all(requests)) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { token });
    }
    assert.equal((await fetch(firstUrl)).status, 410);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('reopening renews the approval timeout and a failed browser launch releases the pending request', async () => {
  let clock = 0;
  let url;
  let fail = false;
  const pairing = createBrowserPairing({ timeoutMs: 500, openBrowser: async value => { url = value; if (fail) throw Error('no browser'); } });
  const origin = `chrome-extension://${'a'.repeat(32)}`, base = 'http://127.0.0.1:3210';
  try {
    const first = pairing.confirm(origin, base);
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(pairing.confirm(origin, base), first);
    await new Promise(resolve => setTimeout(resolve, 250));
    const response = { writeHead(status) { clock = status; }, end() {} };
    pairing.handle({ method: 'GET', url: new URL(url).pathname, headers: { host: '127.0.0.1:3210' } }, response);
    assert.equal(clock, 200, 'the old timeout must not expire a reopened request');
    fail = true;
    pairing.confirm(origin, base);
    assert.equal(await first, false, 'a failed reopen resolves the pending request');
    const failedUrl = url;
    fail = false;
    const fresh = pairing.confirm(origin, base);
    await Promise.resolve();
    assert.notEqual(url, failedUrl, 'a new attempt is available immediately after failure');
    pairing.close();
    assert.equal(await fresh, false);
  } finally { pairing.close(); }
});
