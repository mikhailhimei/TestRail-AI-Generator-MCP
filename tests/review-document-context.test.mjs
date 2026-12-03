import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendLinkedDocuments, documentLinks, validBrowserDocuments } from '../testrail-chat/runtime/document-links.mjs';
import { runCodex, createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

test('extracts explicit links once and skips the source of attached PDFs', () => {
  assert.deepEqual(documentLinks('Изучи [спеку](https://docs.test/spec), https://docs.test/spec.\nПРИЛОЖЕННЫЙ PDF: page.pdf\nИсточник: https://private.test'), ['https://docs.test/spec']);
});

test('code review continuations never reload links from requirements history, AI output or cases', async () => {
  const request = 'АКТУАЛЬНЫЙ ЗАПРОС ПОЛЬЗОВАТЕЛЯ:\nПосмотри ещё раз папку, всё покрыли по оценке доставки?\nКОНЕЦ АКТУАЛЬНОГО ЗАПРОСА ПОЛЬЗОВАТЕЛЯ\n\n' +
    'ИСТОРИЯ ЗАДАЧИ (контекст):\nПосмотри спеку https://wiki.test/674023785\n\n' +
    'ПРЕДЫДУЩИЙ ОТВЕТ ИИ:\nhttps://wiki.test/previous\n\nТекущие тест-кейсы:\n[{"customSpecification":"https://wiki.test/case"}]';
  assert.deepEqual(documentLinks(request), []);
  assert.equal(await appendLinkedDocuments(request, true, undefined, () => assert.fail('History documents must not be fetched')), request);
  const explicit = request.replace('Посмотри ещё раз папку, всё покрыли по оценке доставки?', 'Сравни https://wiki.test/new со всеми кейсами');
  assert.deepEqual(documentLinks(explicit), ['https://wiki.test/new']);
  assert.equal(validBrowserDocuments([], request, true), true);
  assert.equal(validBrowserDocuments([{ url: 'https://wiki.test/674023785', content: 'Stale specification' }], request, true), false);
  assert.deepEqual(documentLinks(request.replace('\nКОНЕЦ АКТУАЛЬНОГО ЗАПРОСА ПОЛЬЗОВАТЕЛЯ', '')), [], 'older review requests still exclude history');
});

test('no link permission means no network request', async () => {
  const prompt = 'Прочитай https://docs.test/spec';
  assert.equal(await appendLinkedDocuments(prompt, false, undefined, () => assert.fail('Network access denied')), prompt);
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
    const browserResult = await runCodex({ prompt: 'Изучи https://private.test/spec и создай ТК',
      systemPrompt: '', images: [], allowLinkRead: true, allowSourceRead: false,
      browserDocuments: [{ url: 'https://private.test/spec', content: 'SPEC_REQUIREMENT: Required phone number from authenticated Chrome.' }] });
    assert.equal(JSON.parse(browserResult).cases[0].title, 'Required phone');
    assert.equal(count, 1, 'Browser documents must not be fetched by the server');
  } finally {
    if (previous === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = previous;
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('browser snapshots require link permission and exactly match the requested documents', async () => {
  const prompt = 'Прочитай https://private.test/spec';
  const documents = [{ url: 'https://private.test/spec', content: 'Authenticated requirements' }];
  assert.equal(validBrowserDocuments(documents, prompt, true), true);
  assert.equal(validBrowserDocuments(documents, prompt, false), false);
  assert.equal(validBrowserDocuments([], prompt, true), false);
  assert.equal(validBrowserDocuments([...documents, ...documents], prompt, true), false);
  assert.equal(validBrowserDocuments([{ ...documents[0], url: 'https://other.test/spec' }], prompt, true), false);
  assert.equal(validBrowserDocuments([{ ...documents[0], cookie: 'do not forward' }], prompt, true), false);
  assert.equal(validBrowserDocuments([{ ...documents[0], content: '' }], prompt, true), false);
  const result = await appendLinkedDocuments(prompt, true, undefined, () => assert.fail('Server must not fetch'), documents);
  assert.match(result, /Authenticated requirements/);
  await assert.rejects(appendLinkedDocuments(prompt, false, undefined, undefined, documents), /Некорректные документы/);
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
    const health = await fetch(`http://127.0.0.1:${server.address().port}/health`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal((await health.json()).browserDocumentsSupported, true);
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

test('an old extension gets a reload instruction instead of anonymous server-side retrieval', async () => {
  const token = 't'.repeat(40);
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  const server = createBridge({ token, generate: async () => assert.fail('Old extension must not start generation') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/generate`, {
      method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'https://private.test/spec', systemPrompt: '', model: '', images: [], allowLinkRead: true })
    });
    assert.equal(response.status, 409);
    const data = await response.json();
    assert.equal(data.code, 'EXTENSION_UPDATE_REQUIRED');
    assert.match(data.error, /chrome:\/\/extensions/);
    assert.ok(data.error.includes('a'.repeat(32)));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
