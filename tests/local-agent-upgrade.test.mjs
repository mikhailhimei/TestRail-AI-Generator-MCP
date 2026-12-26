import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sourceChat,tagFilter,runOllamaTests} from '../testrail-chat/runtime/ollama.mjs';
import {createChatChannel} from '../testrail-chat/runtime/codex-chat.mjs';

test('Ollama reads selected source only via native tools', async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'qa-read-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=path.join(root,'example.txt');
  await writeFile(file,'sample text');
  let n=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert(url.startsWith('http://127.0.0.1:11434/api/'));
    if(url.endsWith('show'))return Response.json({capabilities:['tools']});
    const body=JSON.parse(opts.body);
    if (!n++) return Response.json({message:{role:'assistant',tool_calls:[path.resolve('README.md'),file].map(p=>({function:{name:'read_file',arguments:{path:p}}}))}});
    assert.match(body.messages.at(-2).content,/запрещён/);
    assert.equal(body.messages.at(-1).content,'sample text');
    return Response.json({message:{content:'{"cases":[]}'}});
  });
  assert.equal(await sourceChat('demo','test','review',new AbortController().signal,[],[root]),'{"cases":[]}');
});
test('Playwright accepts plain tags and more than 50 selected cases',async()=>{
  const request={model:'demo',description:'Запусти тесты',cases:Array.from({length:75},(_,i)=>({caseIdNumeric:String(i+1)}))};
  for (const playwrightTags of ['checkout; @cart', '']) {
    await runOllamaTests({...request,playwrightTags},new AbortController().signal,()=>{},()=>assert.fail(),async(_,tags)=>{
      if(playwrightTags)assert.deepEqual(tags,['@checkout','@cart']);
      else assert.equal(tags.length,75);
      assert.doesNotThrow(()=>tagFilter(tags));
      return {summary:'ok',failures:[]};
    });
  }
});
test('MCP exposes bug drafts to chat but not to read-only panel requests', async()=>{
  const channel=createChatChannel();
  for(const readOnlyOnly of [true,false]){
    const {result}=await channel.rpc({id:1,jsonrpc:'2.0',method:'tools/list'},{readOnlyOnly});
    assert.equal(result.tools.some(t=>t.name==='add_bug_drafts'),!readOnlyOnly);
  }
  channel.close();
});
