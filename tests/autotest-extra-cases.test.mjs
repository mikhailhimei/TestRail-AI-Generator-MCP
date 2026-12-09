import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createAutotestJobs, validateAutotestRequest, autotestPrompt } from '../testrail-chat/runtime/codex-autotests.mjs';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';
const caseData = { caseIdNumeric: '123', title: 'Scenario', type: 'Functional', preconditions: '', steps: [] };
const request = projectPath => ({ projectPath, pageUrl: '', mocks: '', description: '', cases: [caseData] });
const tick = () => new Promise(resolve => setImmediate(resolve));

test('continuation merges cases atomically without losing job, dialog or restart recovery', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-extra-cases-'));
  await mkdir(path.join(directory, '.git'));
  const attempts = [];
  const execute = async input => { attempts.push(input); };
  const storagePath = path.join(directory, 'jobs.json');
  const jobs = createAutotestJobs({ execute, storagePath });
  try {
    const first = await jobs.start(request(directory)); await tick();
    jobs.continue(first.id, 'Earlier clarification'); await tick();
    const before = jobs.get(first.id);
    assert.throws(() => jobs.continue(first.id, 'Invalid addition', [{ ...caseData, steps: null }]), /данные выбранных ТК/);
    assert.deepEqual(jobs.get(first.id), before);
    const updated = { ...caseData, title: 'Updated scenario' };
    const added = { ...caseData, caseIdNumeric: '124', type: 'Delete' };
    const continued = jobs.continue(first.id, 'Add cases', [updated, added]); await tick();
    assert.equal(continued.id, first.id);
    assert.equal(continued.startedAt, first.startedAt);
    assert.deepEqual(continued.caseIds, ['123', '124']);
    assert.deepEqual(attempts.at(-1).cases, [updated, added]);
    assert.deepEqual(attempts.at(-1).followUps, ['Earlier clarification', 'Add cases']);
    jobs.continue(first.id, 'Do not duplicate', [added]); await tick();
    assert.deepEqual(jobs.get(first.id).caseIds, ['123', '124']);
    const persisted = createAutotestJobs({ execute, storagePath });
    assert.deepEqual(persisted.get(first.id).request.cases, [updated, added]);
    const recovery = jobs.get(first.id).request;
    const recovered = createAutotestJobs({ execute });
    await recovered.recover(first.id, recovery, 'After restart', [{ ...caseData, caseIdNumeric: '125' }]); await tick();
    assert.deepEqual(recovered.get(first.id).caseIds, ['123', '124', '125']);
    assert.deepEqual(attempts.at(-1).followUps, [...recovery.followUps, 'After restart']);
  } finally { jobs.close(); await rm(directory, { recursive: true, force: true }); }
});

test('the bridge advertises and passes extra cases for existing and recovered jobs', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-extra-case-routes-'));
  await mkdir(path.join(directory, '.git'));
  const token = 'test-token-'.repeat(4);
  const attempts = [];
  const server = createBridge({ token, autotestOptions: { execute: async input => { attempts.push(input); } } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (action, data) => fetch(`${base}/autotests/${action}`, { method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: `chrome-extension://${'a'.repeat(32)}` }, body: JSON.stringify(data) });
  try {
    assert.equal((await (await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${token}` } })).json()).autotestCaseContinuation, true);
    assert.equal((await (await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${token}` } })).json()).autotestMockFiles, true);
    assert.equal((await (await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${token}` } })).json()).autotestMockContinuation, true);
    const recovery = { ...request(directory), agent: 'gemini-mcp', followUps: ['Earlier clarification'] };
    const added = { ...caseData, caseIdNumeric: '124' };
    const recoveredMocks = [{ name: 'recovered.json', json: '{}' }];
    const recovered = await post('continue', { id: 'lost-job', recovery, cases: [added], mockFiles: recoveredMocks });
    assert.equal(recovered.status, 200); await tick();
    assert.deepEqual(attempts[0].cases, [caseData, added]);
    assert.deepEqual(attempts[0].mockFiles, recoveredMocks);
    const latest = { ...caseData, caseIdNumeric: '125' };
    const newMocks = [{ name: 'additional.json', json: '[]' }];
    const next = await post('follow-up', { id: 'lost-job', recovery: { ...recovery, agent: 'codex' }, message: 'Add more cases', cases: [latest], mockFiles: newMocks });
    assert.equal(next.status, 200); await tick();
    assert.equal(attempts[1].agent, 'gemini-mcp');
    assert.deepEqual(attempts[1].cases, [caseData, added, latest]);
    assert.deepEqual(attempts[1].followUps, ['Earlier clarification', 'Add more cases']);
    assert.deepEqual(attempts[1].mockFiles, [...recoveredMocks, ...newMocks]);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('command basis is validated and retained in autotest prompts', () => {
  for (const commandMode of ['test-cases', 'combined', 'actual']) {
    const validated = validateAutotestRequest({ ...request(path.resolve('test-project')), commandMode });
    assert.equal(validated.commandMode, commandMode);
    assert.match(autotestPrompt(validated), /Основа для команды:/);
  }
  assert.throws(() => validateAutotestRequest({ ...request(path.resolve('test-project')), commandMode: 'unknown' }), /основу для команды/);
});
