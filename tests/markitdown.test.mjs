import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { convertDocument, MAX_DOCUMENT_BYTES } from '../testrail-chat/runtime/markitdown.mjs';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

const payload = { name: 'requirements.docx', base64: Buffer.from('document bytes').toString('base64') };

test('MarkItDown rejects unsupported formats, invalid data and oversized documents before startup', () => {
  for (const name of ['file.zip', 'file.exe', 'https://host/file', 'file.pdf']) {
    assert.throws(() => convertDocument({ ...payload, name }), /формат/);
  }
  for (const base64 of ['', '!!!!', 'YWJj=', Buffer.alloc(MAX_DOCUMENT_BYTES + 1).toString('base64')]) {
    assert.throws(() => convertDocument({ ...payload, base64 }), /содержимое|10 МБ/);
  }
});

test('converter transports bytes without a shell, validates results, supports cancellation and timeout', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markitdown-'));
  try {
    const fixture = path.join(dir, 'converter.mjs');
    const options = { command: process.execPath, prefix: [fixture] };
    await writeFile(fixture, `let text = ''; for await (const chunk of process.stdin) text += chunk;
if (text !== 'document bytes' || process.argv.at(-1) !== '.docx') process.exit(1);
console.log(JSON.stringify({ text: '# Требования\\n\\n| A | B |' }));`);
    assert.match((await convertDocument(payload, undefined, options)).text, /^# Требования/);
    await writeFile(fixture, `console.log(JSON.stringify({text: ''}));`);
    await assert.rejects(convertDocument(payload, undefined, options), /результат/);
    await writeFile(fixture, `process.stderr.write('MARKITDOWN_MISSING'); process.exit(2);`);
    await assert.rejects(convertDocument(payload, undefined, options), /pip install/);
    await writeFile(fixture, 'process.stdin.resume(); setInterval(() => {}, 1000);');
    await assert.rejects(convertDocument(payload, AbortSignal.timeout(200), options), error => error.name === 'TimeoutError');
    await assert.rejects(convertDocument(payload, undefined, { ...options, timeoutMs: 200 }), /время/);
    await assert.rejects(convertDocument(payload, undefined, { command: path.join(dir, 'missing-python') }), /запустить MarkItDown/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('document endpoint requires authentication and sends conversion output', async () => {
  let calls = 0;
  const token = 'test-token-'.repeat(4);
  const server = createBridge({ token, convert: async data => { calls++; assert.deepEqual(data, payload); return { text: '# Requirements' }; } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/documents/convert`;
  const request = (headers = {}, body = JSON.stringify(payload)) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
  try {
    assert.equal((await request()).status, 401);
    assert.equal(calls, 0);
    assert.equal((await request({ Authorization: `Bearer ${token}`, Origin: 'https://untrusted.example' })).status, 403);
    const response = await request({ Authorization: `Bearer ${token}` });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { text: '# Requirements' });
    assert.equal((await request({ Authorization: `Bearer ${token}` }, '{')).status, 400);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

