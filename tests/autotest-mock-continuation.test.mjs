import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAutotestJobs } from '../testrail-chat/runtime/codex-autotests.mjs';

test('follow-up mocks merge by filename atomically and survive recovery alongside prior dialog', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mock-continuation-'));
  const attempts = [];
  const jobs = createAutotestJobs({ execute: async request => { attempts.push(request); } });
  const recovered = createAutotestJobs({ execute: async request => { attempts.push(request); } });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await mkdir(path.join(directory, '.git'));
    const old = [{ name: 'orders.json', json: '[]' }, { name: 'shared.json', json: '{}' }];
    const started = await jobs.start({ projectPath: directory, mocks: '', cases: [], mockFiles: old });
    await tick();
    jobs.continue(started.id, 'Earlier clarification');
    await tick();
    const before = jobs.get(started.id);
    assert.throws(() => jobs.continue(started.id, 'Invalid', undefined, [{ name: '../bad.json', json: '{}' }]));
    assert.deepEqual(jobs.get(started.id), before, 'invalid files cannot partially change the request or history');
    assert.throws(() => jobs.continue(started.id, 'Too many', undefined,
      Array.from({ length: 49 }, (_, i) => ({ name: `additional-${i}.json`, json: '{}' }))));
    assert.deepEqual(jobs.get(started.id), before, 'the combined file count is validated before launch');
    const updated = { name: 'ORDERS.json', json: '[{"id":1}]' };
    const extra = { name: 'empty.json', json: '{"empty":true}' };
    jobs.continue(started.id, 'Use these mocks', undefined, [updated, extra]);
    await tick();
    assert.deepEqual(attempts.at(-1).mockFiles, [updated, old[1], extra]);
    assert.deepEqual(attempts.at(-1).followUps, ['Earlier clarification', 'Use these mocks']);
    assert.equal(jobs.get(started.id).id, started.id);
    const last = { name: 'recovered.json', json: '{}' };
    await recovered.recover(started.id, jobs.get(started.id).request, 'Continue after restart', undefined, [last]);
    await tick();
    assert.deepEqual(attempts.at(-1).mockFiles, [updated, old[1], extra, last]);
    assert.deepEqual(attempts.at(-1).followUps, ['Earlier clarification', 'Use these mocks', 'Continue after restart']);
  } finally {
    jobs.close(); recovered.close();
    await rm(directory, { recursive: true, force: true });
  }
});
