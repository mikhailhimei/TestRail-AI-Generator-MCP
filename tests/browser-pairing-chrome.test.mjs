import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

const chromePath = process.env.CHROME_PATH || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');

test('Chrome can reopen a closed confirmation tab and approve the actual form', { timeout: 30000, skip: !existsSync(chromePath) }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pairing-chrome-'));
  let browser, socket, confirmUrl, confirmRetry;
  let phase = 'startup';
  const opened = new Promise(resolve => { confirmUrl = resolve; });
  const token = 'test-token-'.repeat(4);
  const server = createBridge({ token, browserPairingOptions: { openBrowser: async url => { confirmUrl(url); confirmRetry?.(url); } } });
  let formOrigin;
  server.prependListener('request', req => { if (req.method === 'POST' && req.url.startsWith('/pair/confirm/')) formOrigin = req.headers.origin; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const pairing = fetch(`${base}/pair`, { method: 'POST', headers: { Origin: `chrome-extension://${'a'.repeat(32)}` }, signal: AbortSignal.timeout(15000) });
  pairing.catch(() => {});
  try {
    const url = await opened;
    phase = 'Chrome launch';
    browser = spawn(chromePath, ['--headless=new', '--no-first-run', '--disable-gpu', '--remote-debugging-port=0',
      `--user-data-dir=${path.join(dir, 'profile')}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const endpoint = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(Error('Chrome startup timeout')), 10000);
      browser.once('error', error => { clearTimeout(timer); reject(error); });
      browser.stderr.on('data', data => { output += data; const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    socket = new WebSocket(endpoint);
    await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', event => { const message = JSON.parse(event.data); pending.get(message.id)?.(message); pending.delete(message.id); });
    const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const current = ++id;
      const timer = setTimeout(() => reject(Error(`CDP timeout: ${method}`)), 5000);
      pending.set(current, message => { clearTimeout(timer); message.error ? reject(Error(message.error.message)) : resolve(message.result); });
      socket.send(JSON.stringify({ id: current, method, params, sessionId }));
    });
    const visit = async () => {
      const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      await call('Page.enable', {}, sessionId);
      const loaded = new Promise(resolve => {
        const listener = event => { const m = JSON.parse(event.data); if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { socket.removeEventListener('message', listener); resolve(); } };
        socket.addEventListener('message', listener);
      });
      await call('Page.navigate', { url }, sessionId);
      await loaded;
      return { targetId, sessionId };
    };
    phase = 'initial confirmation page';
    const firstPage = await visit();
    await call('Target.closeTarget', { targetId: firstPage.targetId });
    phase = 'reopen closed confirmation page';
    const reopened = new Promise(resolve => { confirmRetry = resolve; });
    const retry = fetch(`${base}/pair`, { method: 'POST', headers: { Origin: `chrome-extension://${'a'.repeat(32)}` }, signal: AbortSignal.timeout(10000) });
    retry.catch(() => {});
    assert.equal(await reopened, url);
    const { sessionId } = await visit();
    phase = 'form click';
    const click = await call('Runtime.evaluate', { expression: "document.querySelector('button[type=submit]').click()" }, sessionId);
    assert.equal(click.exceptionDetails, undefined, JSON.stringify(click.exceptionDetails));
    phase = 'approval response';
    const response = await pairing;
    assert.equal(response.status, 200, `browser form Origin was ${formOrigin}`);
    assert.equal(formOrigin, base);
    assert.deepEqual(await response.json(), { token });
    const retryResponse = await retry;
    assert.equal(retryResponse.status, 200);
    assert.deepEqual(await retryResponse.json(), { token });
  } catch (error) { throw new Error(`${phase}: ${error.message}; form Origin=${formOrigin}`, { cause: error }); }
  finally {
    socket?.close();
    if (browser && browser.exitCode === null) { browser.kill(); await new Promise(resolve => browser.once('exit', resolve)); }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
