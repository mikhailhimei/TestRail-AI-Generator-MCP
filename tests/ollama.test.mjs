import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createBridge} from '../testrail-chat/runtime/codex-bridge.mjs';
import {chat,checkModel,localModel,runOllamaTests,tagFilter} from '../testrail-chat/runtime/ollama.mjs';
import {createAutotestJobs,parseBugDrafts} from '../testrail-chat/runtime/codex-autotests.mjs';

const signal=new AbortController().signal;
const request={projectPath:process.cwd(),model:'automation',bugModel:'bugs',cases:[],mocks:'',
 description:'Прогони @order_details',bugConfig:{prompt:'Составь отчёт',fields:[]}};
function daemon(t) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.ok(url.startsWith('http://127.0.0.1:11434/api/'));
    if(url.endsWith('/tags'))return Response.json({models:[]});
    const data=JSON.parse(options.body);
    if(url.endsWith('/show'))return Response.json(data.model==='remote'?{remote_host:'example'}:{capabilities:data.model==='coder'?['completion','tools']:['completion']});
    calls.push(data.model);
    const content={cases:'{"cases":[]}',spec:'Документ',automation:'Ошибка корзины',bugs:'{"bugs":[{"summary":"Корзина","description":"Цена"}]}'}[data.model];
    return Response.json({message:{content}});
  });
  return calls;
}

test('exact tags, no empty selection or shell expressions',()=>{
  const re=new RegExp(tagFilter(['@a.b']));
  assert.ok(re.test('abc @a.b next'));
  assert.ok(!re.test('@a.b2')&&!re.test('@axb'));
  for(const tags of [[],['@x|.*'],['@z;echo']])assert.throws(()=>tagFilter(tags));
});
test('reject cloud and unsupported tools without fallback',async t=>{
  const calls=daemon(t);
  assert.throws(()=>localModel('abc:cloud'));
  await assert.rejects(chat('remote','x','y',signal),/Облачные/);
  await assert.rejects(checkModel('gemma3:12b',signal,true),/инструмент/);
  assert.deepEqual(calls,[]);
});
test('real HTTP bridge routes text cases and specs to different local models',async t=>{
  const http=globalThis.fetch;
  const calls=daemon(t);
  const token='test'.repeat(10);
  const server=createBridge({token});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const auth=await http(base+'/auth/ollama-mcp/status',{headers});
  assert.equal((await auth.json()).authenticated,true);
  for(const [model,task] of [['cases','cases'],['spec','specification']]){
    const response=await http(base+'/generate/ollama-mcp',{method:'POST',headers,
      body:JSON.stringify({model,task,images:[],prompt:'Текст',systemPrompt:'Тест',allowSourceRead:true})});
    const data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    assert.equal(data.model,model);
  }
  assert.deepEqual(calls,['cases','spec']);
});
test('failed tag run uses automation model then bug model, no agent writes',async t=>{
  const calls=daemon(t);
  const answer=await runOllamaTests(request,signal,()=>{},()=>assert.fail(),async(_,tags)=>{
    assert.deepEqual(tags,['@order_details']);
    return {summary:'1 failed',failures:[{error:'price'}]};
  });
  assert.deepEqual(calls,['automation','bugs']);
  assert.equal(parseBugDrafts(answer,request)[0].summary,'Корзина');
});
test('job retains local agent and model selection on follow-up',async()=>{
  const jobs=createAutotestJobs({execute:async()=> 'OK'});
  const job=await jobs.start(request,'ollama-mcp');
  await new Promise(resolve=>setImmediate(resolve));
  const next=jobs.continue(job.id,'Повтори',undefined,undefined,undefined,'second','third');
  assert.equal(next.request.model,'second');
  assert.equal(next.request.bugModel,'third');
  assert.equal(next.request.agent,'ollama-mcp');
});
test('explicit selector repair checks the same tag before and after editing',async t=>{
  daemon(t);
  const events=[];
  await runOllamaTests({...request,model:'coder',description:'Проверь @cart и актуализируй селекторы'},signal,()=>{},
    async(_,readOnly)=>{assert.equal(readOnly,false);events.push('edit');return 'OK';},
    async(_,tags)=>{events.push(...tags);return {summary:'run',failures:events.length===1?[{error:'missing'}]:[]};});
  assert.deepEqual(events,['@cart','edit','@cart']);
});
test('request for a bug draft never enables code editing',async t=>{
  daemon(t);
  await runOllamaTests({...request,description:'Проверь @cart и создай баг для user@example.com'},signal,()=>{},
    ()=>assert.fail(),async(_,tags)=>{assert.deepEqual(tags,['@cart']);return {summary:'ok',failures:[]};});
});
