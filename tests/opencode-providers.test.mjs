import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openCodeEndpoint} from '../testrail-chat/runtime/opencode.mjs';

test('legacy tokens stay at Wormsoft and local profiles can omit authentication',()=>{
  assert.equal(openCodeEndpoint('secret').endpoint,'https://ai.wormsoft.ru/api/gpt/chat/completions');
  assert.deepEqual(openCodeEndpoint({baseUrl:'http://127.0.0.1:11434/v1/',apiKey:''}),
    {endpoint:'http://127.0.0.1:11434/v1/chat/completions',apiKey:''});
  assert.equal(openCodeEndpoint({baseUrl:'https://example.org/v1',apiKey:'custom'}).apiKey,'custom');
});
test('reject insecure cloud URLs and embedded secrets',()=>{
  for(const baseUrl of ['file:///tmp/test','http://example.org','https://user:pw@example.org','https://example.org?api_key=x','https://example.org#x'])
    assert.throws(()=>openCodeEndpoint({baseUrl,apiKey:'token'}));
});
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,statSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {configure,readProfile} from '../testrail-chat/runtime/opencode-profile.mjs';

test('console selects model, hides key from browser, rejects foreign profiles and deletes locally',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'qa-profile-'));
  const previous=process.env.CODEX_BRIDGE_DIR;
  process.env.CODEX_BRIDGE_DIR=dir;
  t.after(()=>{if(previous) process.env.CODEX_BRIDGE_DIR=previous; else delete process.env.CODEX_BRIDGE_DIR;rmSync(dir,{recursive:true,force:true});});
  const wrapper=path.join(dir,'opencode/node_modules/opencode-ai/bin/opencode');
  mkdirSync(path.dirname(wrapper),{recursive:true}); writeFileSync(wrapper,'');
  const http=global.fetch;
  const inputs=['https://demo.example/v1','secret-token','1','да'];
  let masked=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://demo.example/v1/models');
    assert.equal(options.headers.Authorization,'Bearer secret-token');
    return Response.json({data:[{id:'vendor/model'}]});
  });
  await configure('custom',async(_,secret)=>{if(secret)masked=true;return inputs.shift();},()=>{});
  assert(masked);
  assert.equal(readProfile('custom').model,'vendor/model');
  assert.throws(()=>readProfile('openai'));
  if(process.platform!=='win32') assert.equal(statSync(path.join(dir,'.opencode-profiles/custom.json')).mode&0o777,0o600);
  const {createBridge}=await import('../testrail-chat/runtime/codex-bridge.mjs');
  const token='t'.repeat(40);
  let selected;
  const server=createBridge({token,configureOpenCode:id=>{selected=id;}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/opencode/';
  const headers={Origin:'chrome-extension://'+'b'.repeat(32),Authorization:'Bearer '+token};
  assert.equal((await http(base+'custom/connect',{method:'POST'})).status,401);
  assert.equal((await http(base+'invalid/connect',{method:'POST',headers})).status,400);
  assert.equal((await http(base+'custom/connect',{method:'POST',headers})).status,202);
  assert.equal(selected,'custom');
  const status=await (await http(base+'custom/status',{headers})).json();
  assert.deepEqual(Object.keys(status).sort(),['model','revision']);
  assert.equal(status.model,'vendor/model');
  assert.equal((await http(base+'custom/logout',{method:'POST',headers})).status,200);
  assert.throws(()=>readProfile('custom'));
});
