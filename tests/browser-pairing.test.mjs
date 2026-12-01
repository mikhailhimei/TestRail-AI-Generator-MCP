import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

test('browser pairing requires explicit same-origin approval and never exposes the bridge token on the page', async () => {
  const token = 'private-bridge-token-'.repeat(3);
  const extension = `chrome-extension://${'a'.repeat(32)}`;
  let opened;
  const pageOpened = new Promise(resolve => { opened = resolve; });
  const server = createBridge({ token, browserPairingOptions: { openBrowser: async url => opened(url) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let paired = false;
  const pairing = fetch(`${base}/pair`, { method: 'POST', headers: { Origin: extension }, signal: AbortSignal.timeout(3000) })
    .then(async response => { paired = true; return { status: response.status, data: await response.json() }; });
  pairing.catch(() => {});
  try {
    const url = await pageOpened;
    assert.equal(paired, false);
    const page = await fetch(url);
    const html = await page.text();
    assert.ok(html.includes('Разрешить подключение'));
    assert.ok(html.includes(extension));
    assert.ok(!html.includes(token));
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('referrer-policy'), 'same-origin', 'same-origin form submissions must retain their Origin header');
    const action = /action="([^"]+\/allow)"/.exec(html)[1];
    assert.equal((await fetch(url, { headers: { Origin: extension } })).status, 403);
    assert.equal((await fetch(base + action)).status, 403, 'navigation cannot approve a request');
    assert.equal((await fetch(base + action, { method: 'POST' })).status, 403, 'missing origin cannot approve');
    assert.equal((await fetch(base + action, { method: 'POST', headers: { Origin: extension } })).status, 403);
    assert.equal((await fetch(base + action, { method: 'POST', headers: { Origin: 'null' } })).status, 403);
    assert.equal((await fetch(`${base}/pair`, { method: 'POST', headers: { Origin: `chrome-extension://${'b'.repeat(32)}` } })).status, 409);
    assert.equal(paired, false);
    assert.equal((await fetch(base + action, { method: 'POST', headers: { Origin: base } })).status, 200);
    assert.deepEqual(await pairing, { status: 200, data: { token } });
    assert.equal((await fetch(base + action, { method: 'POST', headers: { Origin: base } })).status, 410, 'approval is single use');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('browser denial, expiry and browser launch failure never pair the extension', async () => {
  for (const mode of ['deny', 'expiry', 'failure']) {
    let opened;
    const pageOpened = new Promise(resolve => { opened = resolve; });
    const server = createBridge({ token: 'x'.repeat(32), browserPairingOptions: { timeoutMs: 100,
      openBrowser: async url => { opened(url); if (mode === 'failure') throw Error('no browser'); } } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const pairing = fetch(`${base}/pair`, { method: 'POST', headers: { Origin: `chrome-extension://${'a'.repeat(32)}` }, signal: AbortSignal.timeout(3000) });
    pairing.catch(() => {});
    try {
      const url = await pageOpened;
      if (mode === 'deny') {
        const html = await (await fetch(url)).text();
        const action = /formaction="([^"]+\/deny)"/.exec(html)[1];
        await fetch(base + action, { method: 'POST', headers: { Origin: base } });
      }
      const response = await pairing;
      assert.equal(response.status, 403);
      assert.equal((await response.json()).token, undefined);
      assert.equal((await fetch(url)).status, 410);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  }
});
