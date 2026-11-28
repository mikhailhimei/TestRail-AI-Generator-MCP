import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { antigravityCommand, probeAntigravityAuth } from '../testrail-chat/runtime/antigravity.mjs';
import { runLocalAgent } from '../testrail-chat/runtime/local-agents.mjs';

test('Antigravity resolves its native binary and ignores legacy GEMINI_BIN', () => {
  assert.deepEqual(antigravityCommand({ env: { AGY_BIN: '/test/agy.mjs', GEMINI_BIN: 'old-gemini' } }), [process.execPath, ['/test/agy.mjs']]);
  assert.deepEqual(antigravityCommand({ env: { AGY_BIN: '/test/agy-native' } }), ['/test/agy-native', []]);
});

test('ACP timeout, malformed output and service failures are unknown, never a false successful login', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'agy-probe-'));
  const file = path.join(home, 'cli.mjs');
  try {
    for (const source of ['process.stdin.resume();', 'console.log("not json");',
      'console.log(JSON.stringify({id:1,error:{code:-1,message:"backend unavailable"}}));']) {
      await writeFile(file, source);
      assert.deepEqual(await probeAntigravityAuth({ command: [process.execPath, [file]], home, timeoutMs: 300 }), { authenticated: null, basis: 'unavailable' });
    }
    assert.equal((await probeAntigravityAuth({ command: [path.join(home, 'missing'), []], home })).authenticated, null);
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Antigravity consumes its actual stream protocol, final response and scoped permissions', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'agy-generation-'));
  const file = path.join(home, 'cli.mjs');
  const saved = process.env.AGY_BIN;
  try {
    await writeFile(file, `
      import assert from 'node:assert/strict';
      if(process.argv.includes('acp')) {
        let b='';process.stdin.on('data',c=>{b+=c;let e;while((e=b.indexOf('\\n'))!==-1){const q=JSON.parse(b.slice(0,e));b=b.slice(e+1);assert.ok(['initialize','session/new'].includes(q.method));
          console.log(JSON.stringify({id:q.id,result:q.id===1?{protocolVersion:1}:{sessionId:'private-session'}}));}});
      } else {
        const args=process.argv.slice(2);let input='';for await(const c of process.stdin)input+=c;
        const q=JSON.parse(input);assert.equal(q.event,'user');assert.match(q.message.content,/task with literal/);
        assert.ok(args.includes('--input-format'));assert.ok(args.includes('--disable-slash-commands'));assert.ok(args.includes('--sandbox'));
        assert.ok(!args.includes('--approval-mode'));assert.ok(!args.includes('--skip-trust'));
        const policy=JSON.parse(args[args.indexOf('--settings')+1]);assert.equal(policy.allowNonWorkspaceAccess,false);assert.ok(policy.permissions.deny.includes('mcp(*)'));
        if(args.includes('plan')){assert.ok(policy.permissions.deny.includes('write_file(*)'));assert.ok(policy.permissions.deny.includes('command(*)'));}
        else {assert.ok(args.includes('auto'));assert.ok(policy.permissions.deny.includes('command(git push)'));}
        const emit=e=>console.log(JSON.stringify(e));
        emit({event:'init',init:{model:'agy-model'}});
        emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'intermediate'}});
        emit({event:'step_update',step_update:{step_type:'tool',tool_name:'view_file',state:'DONE'}});
        if(q.message.content.includes('FAIL'))emit({event:'result',result:{status:'ERROR',response:'',error:'provider failed'}});
        else emit({event:'result',result:{status:'SUCCESS',response:'final answer'}});
      }
    `);
    process.env.AGY_BIN = file;
    for (const editing of [false, true]) {
      const events = [], models = [];
      const result = await runLocalAgent({ agent: 'gemini-mcp', cwd: home, prompt: 'task with literal $(value)',
        signal: new AbortController().signal, model: '', ...(editing ? { report: text => events.push(text) } : {}), onModel: model => models.push(model) });
      assert.equal(result, 'final answer');
      assert.deepEqual(models, ['agy-model']);
      if (editing) assert.ok(events.some(text => text.includes('view_file')));
    }
    await assert.rejects(runLocalAgent({ agent: 'gemini-mcp', cwd: home, prompt: 'task with literal FAIL',
      signal: new AbortController().signal, model: '' }), /provider failed/);
  } finally {
    if (saved === undefined) delete process.env.AGY_BIN; else process.env.AGY_BIN = saved;
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
