import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { removeTemporaryWorkspace } from '../testrail-chat/runtime/temp-workspace.mjs';

test('locked workspaces retry after CLI exit without masking the result or original error', async () => {
  const deferred = [], logs = [];
  let locked = true, calls = 0;
  const options = { remove: async (directory, settings) => {
    assert.equal(directory, '/temporary/owned-workspace');
    assert.ok(settings.maxRetries > 0);
    calls++;
    if (locked) throw Object.assign(Error('locked'), { code: 'EBUSY' });
  }, log: value => logs.push(value), schedule: (fn, delay) => { deferred.push({fn, delay}); return {unref(){}}; } };
  const request = async (error) => {
    try { if (error) throw error; return 'generated response'; }
    finally { await removeTemporaryWorkspace('/temporary/owned-workspace', options); }
  };
  assert.equal(await request(), 'generated response');
  const original = Object.assign(Error('provider failed'), {code:'PROVIDER_FAILED'});
  await assert.rejects(request(original), error => error === original);
  assert.equal(deferred.length, 2);
  locked = false;
  for (const {fn, delay} of deferred.splice(0)) { assert.ok(delay > 0); await fn(); }
  assert.equal(calls, 4);
  assert.equal(deferred.length, 0);
  assert.ok(logs.every(line => line.includes('EBUSY')));
});

test('persistent locks use bounded retries and filesystem failures never replace generation', async () => {
  const deferred = [];
  let calls = 0;
  const options = { remove: async () => { calls++; throw Object.assign(Error('locked'), {code:'EPERM'}); },
    log() {}, schedule: fn => { deferred.push(fn); } };
  assert.equal(await removeTemporaryWorkspace('/temporary/owned-workspace', options), false);
  while (deferred.length) { await deferred.shift()(); await new Promise(resolve => setImmediate(resolve)); }
  assert.equal(calls, 4);
  assert.equal(await removeTemporaryWorkspace('/temporary/owned-workspace', {
    remove: async () => { throw Object.assign(Error('disk failure'), {code:'EIO'}); },
    log() {}, schedule() { assert.fail('non-transient errors should not be retried'); }
  }), false);
});

test('Windows retries a real workspace held open by a child process', {skip:process.platform !== 'win32'}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'testrail-cleanup-test-'));
  const child = spawn(process.execPath, ['-e','process.stdout.write("ready");setInterval(()=>{},1000)'], {cwd:directory,windowsHide:true,stdio:['ignore','pipe','ignore']});
  const deferred = [];
  try {
    await once(child.stdout, 'data');
    assert.equal(await removeTemporaryWorkspace(directory, { log(){}, schedule: fn => {deferred.push(fn);} }), false);
    await access(directory);
    const closed = once(child,'close'); child.kill(); await closed;
    assert.equal(deferred.length,1);
    await deferred.shift()();
    await assert.rejects(access(directory), {code:'ENOENT'});
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(()=>{});
  }
});
