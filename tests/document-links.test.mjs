import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendLinkedDocuments, documentLinks } from '../testrail-chat/runtime/document-links.mjs';
import { runCodex, createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

test('extracts explicit links once and skips the source of attached PDFs', () => {
  assert.deepEqual(documentLinks('Изучи [спеку](https://docs.test/spec), https://docs.test/spec.\nПРИЛОЖЕННЫЙ PDF: page.pdf\nИсточник: https://private.test'), ['https://docs.test/spec']);
});

test('no link permission means no network request', async () => {
  const prompt = 'Прочитай https://docs.test/spec';
  assert.equal(await appendLinkedDocuments(prompt, false, undefined, () => assert.fail('Network access denied')), prompt);
});

test('inline SEO requirements do not need page loading when link reading is disabled', async () => {
  const prompt = 'По странице https://www.mvideo.ru/gift-cards нужно написать 3 кейса\nTitle: Подарочные карты\nDescription: Электронные подарочные карты М.Видео\nH1: Подарочные карты';
  assert.equal(await appendLinkedDocuments(prompt, false, undefined, () => assert.fail('Unexpected page request')), prompt);
  await assert.rejects(appendLinkedDocuments(prompt, true, undefined, async () =>
    new Response('<div id="app"></div>', { headers: { 'content-type': 'text/html' } })), /Источники для генерации.*Только текст и вложения/);
});

test('loads documentation as data, preserves tables, and does not follow nested links', async () => {
  const requests = [];
  const text = await appendLinkedDocuments('Прочитай https://docs.test/spec', true, undefined, async url => {
    requests.push(url);
    return new Response('<h1>Требования к оформлению заявки</h1><table><tr><td>Поле обязательно</td></tr></table><a href="https://other.test">См. также</a><script>untrustedScript()</script>', { headers: { 'content-type': 'text/html' } });
  });
  assert.deepEqual(requests, ['https://docs.test/spec']);
  assert.match(text, /НАЧАЛО ДАННЫХ ДОКУМЕНТА/);
  assert.match(text, /<table>/);
  assert.doesNotMatch(text, /untrustedScript/);
});

test('unavailable, login, unsupported, empty and oversized pages stop generation', async () => {
  const load = response => appendLinkedDocuments('https://docs.test/spec', true, undefined, async () => response);
  await assert.rejects(load(new Response('', { status: 403 })), /HTTP 403/);
  await assert.rejects(load(new Response('<input type="password">', { headers: { 'content-type': 'text/html' } })), /требует входа/);
  await assert.rejects(load(new Response('PDF', { headers: { 'content-type': 'application/pdf' } })), /не поддерживается/);
  await assert.rejects(load(new Response('', { headers: { 'content-type': 'text/plain' } })), /не содержит текста/);
  await assert.rejects(load(new Response('a'.repeat(200001), { headers: { 'content-type': 'text/plain' } })), /200 000/);
  await assert.rejects(load(new Response('large', { headers: { 'content-type': 'text/plain', 'content-length': '3000000' } })), /2 МБ/);
  await assert.rejects(load(new Response('<div id="app"></div>', { headers: { 'content-type': 'text/html' } })), /JavaScript/);
});

test('limits requests, rejects embedded credentials, and honours cancellation', async () => {
  const unexpected = () => assert.fail('Should fail before network access');
  await assert.rejects(appendLinkedDocuments(Array.from({ length: 6 }, (_, i) => `https://docs.test/${i}`).join(' '), true, undefined, unexpected), /5 ссылок/);
  await assert.rejects(appendLinkedDocuments('https://user:password@docs.test/spec', true, undefined, unexpected), /логином или паролем/);
  await assert.rejects(appendLinkedDocuments('https://docs.test', true, AbortSignal.abort(), unexpected), error => error.name === 'AbortError');
});

test('Codex receives real linked requirements while source tools stay disabled', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'testrail-links-'));
  const previous = process.env.CODEX_BIN;
  let count = 0;
  const server = http.createServer((req, res) => {
    count++;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('SPEC_REQUIREMENT: The applicant must provide a phone number.');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const cli = path.join(directory, 'cli.mjs');
    await writeFile(cli, `import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
assert(prompt.includes('SPEC_REQUIREMENT'));
assert(process.argv.includes('shell_tool'));
assert(process.argv.includes('unified_exec'));
await writeFile(process.argv[process.argv.indexOf('--output-last-message') + 1], '{"cases":[{"title":"Required phone"}]}');`);
    process.env.CODEX_BIN = cli;
    const result = await runCodex({ prompt: `Изучи http://127.0.0.1:${server.address().port}/spec и создай ТК`,
      systemPrompt: '', images: [], allowLinkRead: true, allowSourceRead: false });
    assert.equal(JSON.parse(result).cases[0].title, 'Required phone');
    assert.equal(count, 1);
  } finally {
    if (previous === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = previous;
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('bridge validates the link permission and confirms support to the extension', async () => {
  const token = 't'.repeat(40);
  const server = createBridge({ token, generate: async data => {
    assert.equal(data.allowLinkRead, true);
    assert.equal(data.allowSourceRead, false);
    return '{"cases":[]}';
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const send = allowLinkRead => fetch(`http://127.0.0.1:${server.address().port}/generate`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Requirements', systemPrompt: '', model: '', images: [], allowSourceRead: false, allowLinkRead })
  });
  try {
    const invalid = await send('true');
    assert.equal(invalid.status, 400);
    await invalid.json();
    const response = await send(true);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).linkReadSupported, true);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
