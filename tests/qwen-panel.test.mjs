import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runLocalAgent } from '../testrail-chat/runtime/local-agents.mjs';

test('Qwen panel sends stdin, isolates chat, reports model and switches permissions only for automation', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'qwen panel '));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  const cli = path.join(cwd, 'cli.mjs');
  const old = process.env.QWEN_CLI_BIN;
  t.after(() => { if (old === undefined) delete process.env.QWEN_CLI_BIN; else process.env.QWEN_CLI_BIN = old; });
  process.env.QWEN_CLI_BIN = cli;
  await writeFile(cli, `
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    console.log(JSON.stringify({type:'system',subtype:'init',model:'qwen-test'}));
    console.log(JSON.stringify({type:'result',subtype:'success',result:JSON.stringify([process.argv.slice(2),input])}));
  `);
  for (const automation of [false,true]) {
    let actual;
    const [args, input] = JSON.parse(await runLocalAgent({ agent:'qwen-mcp', cwd, automation,
      signal:new AbortController().signal, model:'qwen-test', prompt:'задача', sourceDirectories:[cwd],
      onModel: model => { actual = model; } }));
    assert.equal(input, 'задача');
    assert.equal(args.includes('run_shell_command(npx playwright test)'), automation);
    assert.equal(actual, 'qwen-test');
    assert.equal(args[args.indexOf('--approval-mode')+1], automation ? 'auto-edit' : 'plan');
    assert.ok(args.includes('testrail-extension') && args.includes(cwd) && args.includes('qwen-test'));
  }
});
