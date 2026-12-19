import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';
import { normalizeGenerationResponse, legacyClarificationResponse } from '../testrail-chat/runtime/generation-response.mjs';

const question = 'Нужно уточнить ожидаемое поведение кнопки «Обновить код». Передавать type=Yandex и orderId?';

test('clarifications are results while source access and CLI failures remain errors', () => {
  for (const text of [question, JSON.stringify({ testrailSourceError: question })]) {
    assert.deepEqual(JSON.parse(normalizeGenerationResponse(text)), { cases: [], questions: [question] });
  }
  assert.throws(() => normalizeGenerationResponse(JSON.stringify({ testrailSourceError: 'Не удалось прочитать исходники' })), /Не удалось прочитать/);
  assert.throws(() => normalizeGenerationResponse(JSON.stringify({ testrailSourceError: question }), 'mock'), /Нужно уточнить/);
  assert.equal(legacyClarificationResponse('Нужно уточнить путь: исходники недоступны. Где папка?'), null);
  assert.equal(legacyClarificationResponse('Codex CLI завершился с кодом 1'), null);
});

test('generation HTTP returns a clarification as 200 and a real access failure as 502', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-clarification-'));
  const saved = process.env.CODEX_BIN;
  let server;
  try {
    const fixture = path.join(directory, 'cli.mjs');
    await writeFile(fixture, `import assert from 'node:assert/strict'; import {writeFile} from 'node:fs/promises';
let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
assert(prompt.includes('questions'));
const result=prompt.includes('REAL_FAILURE')?'Не удалось прочитать исходники':${JSON.stringify(question)};
await writeFile(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({testrailSourceError:result}));`);
    process.env.CODEX_BIN = fixture;
    const token = 'test-token-'.repeat(4);
    server = createBridge({ token });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const generate = prompt => fetch(`http://127.0.0.1:${server.address().port}/generate`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, systemPrompt: 'Generate cases', model: '', images: [] })
    });
    const clarification = await generate('QR_REFRESH');
    assert.equal(clarification.status, 200);
    assert.deepEqual(JSON.parse((await clarification.json()).text), { cases: [], questions: [question] });
    const failed = await generate('REAL_FAILURE');
    assert.equal(failed.status, 502);
    assert.match((await failed.json()).error, /Не удалось прочитать исходники/);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (saved === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = saved;
    await rm(directory, { recursive: true, force: true });
  }
});

test('case responses preserve configured TestRail field values',()=>{
  const result = {cases:[{title:'Проверка',railValues:{custom_team:'2',custom_note:'','custom_areas[]':['1','4']}}]};
  assert.deepEqual(JSON.parse(normalizeGenerationResponse(JSON.stringify(result))),result);
});
