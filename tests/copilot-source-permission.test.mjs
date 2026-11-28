import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';

test('Copilot receives approved source directories and read permission while writes and shell stay denied', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'copilot-sources-'));
  const source = path.join(root, 'project with spaces');
  const other = path.join(root, 'other project');
  const file = path.join(source, 'requirements.txt');
  const capture = path.join(root, 'cli-args.json');
  const cli = path.join(root, 'copilot.mjs');
  const previous = process.env.COPILOT_BIN;
  let server;
  try {
    await mkdir(source); await mkdir(other);
    await writeFile(file, 'SOURCE_READ_OK');
    await writeFile(cli, `import{writeFile,readFile}from'node:fs/promises';import assert from'node:assert/strict';
      let prompt='';for await(const c of process.stdin)prompt+=c;
      const args=process.argv.slice(2);await writeFile(${JSON.stringify(capture)},JSON.stringify(args));
      assert.ok(args.includes('--deny-tool=write'));assert.ok(args.includes('--deny-tool=shell'));
      assert.ok(!args.includes('--allow-all-paths'));assert.ok(!args.includes('--allow-all-tools'));
      let content='NO_SOURCE';
      if(!prompt.includes('NO_SOURCE')){
        assert.ok(args.includes('--allow-tool=read'));
        assert.ok(args.some((a,i)=>a==='--add-dir'&&args[i+1]===${JSON.stringify(source)}));
        content=await readFile(${JSON.stringify(file)},'utf8');
      }else assert.ok(!args.includes('--add-dir')&&!args.includes('--allow-tool=read'));
      console.log(JSON.stringify({type:'assistant.message',data:{content}}));
    `);
    process.env.COPILOT_BIN = cli;
    const token = 'x'.repeat(32);
    server = createBridge({token});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const request = (prompt,allowed=false)=>fetch(`http://127.0.0.1:${server.address().port}/generate/copilot-mcp`, {
      method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:JSON.stringify({prompt,allowSourceRead:allowed,systemPrompt:'read source',model:'',images:[],task:'specification'})
    });
    const denied = await request(`SOURCE="${file}"`);
    assert.equal(denied.status,502);
    await assert.rejects(access(capture),{code:'ENOENT'},'no CLI starts before consent');
    for(const prompt of [`SOURCE="${file}"`,`SOURCE="${source}" OTHER="${other}"`]){
      const response=await request(prompt,true);
      assert.equal(response.status,200,await response.clone().text());
      assert.equal((await response.json()).text,'SOURCE_READ_OK');
      const args=JSON.parse(await readFile(capture,'utf8'));
      const granted=args.flatMap((arg,i)=>arg==='--add-dir'?[args[i+1]]:[]);
      assert.deepEqual(granted,prompt.includes('OTHER=')?[source,other]:[source]);
      assert.ok(!granted.includes(root),'only checked source directories are granted');
    }
    const noSources=await request('NO_SOURCE');
    assert.equal(noSources.status,200);
    assert.equal((await noSources.json()).text,'NO_SOURCE');
  }finally{
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    if(previous===undefined)delete process.env.COPILOT_BIN;else process.env.COPILOT_BIN=previous;
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
