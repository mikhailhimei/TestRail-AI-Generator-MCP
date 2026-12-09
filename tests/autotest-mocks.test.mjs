import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateAutotestRequest, autotestPrompt, createAutotestJobs } from '../testrail-chat/runtime/codex-autotests.mjs';

test('JSON mocks survive validation, agent execution, persistence and continuation', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-autotest-mocks-'));
  try {
    await mkdir(path.join(directory, '.git'));
    const mockFiles = [{ name: 'orders.json', json: '{"orders":[]}' }];
    const request = { projectPath: directory, mocks: 'Use empty orders', mockFiles, cases: [] };
    const validated = validateAutotestRequest(request);
    assert.deepEqual(validated.mockFiles, mockFiles);
    assert.equal(validateAutotestRequest({ ...request,
      mockFiles: Array.from({ length: 50 }, (_, i) => ({ name: `mock-${i}.json`, json: '{}' })) }).mockFiles.length, 50);
    assert.match(autotestPrompt(validated), /сохрани файлы в ней и подключи их к автотестам/);
    assert.match(autotestPrompt(validated), /orders\.json/);
    for (const files of [null, Array(51).fill(mockFiles[0]), [...mockFiles, ...mockFiles],
      [{ name: '../orders.json', json: '{}' }], [{ name: 'C:\\orders.json', json: '{}' }],
      [{ name: 'invalid.txt', json: '{}' }], [{ name: 'bad.json', json: '{broken' }],
      [{ name: 'large.json', json: JSON.stringify('x'.repeat(1024 * 1024)) }]]) {
      assert.throws(() => validateAutotestRequest({ ...request, mockFiles: files }));
    }
    const calls = [];
    const storagePath = path.join(directory, 'jobs.json');
    const jobs = createAutotestJobs({ storagePath, execute: async request => { calls.push(request); } });
    const started = await jobs.start(request);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls[0].mockFiles, mockFiles);
    const restored = createAutotestJobs({ storagePath, execute: async request => { calls.push(request); } });
    restored.continue(started.id, 'Add an empty-state check');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls[1].mockFiles, mockFiles);
    jobs.close(); restored.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
