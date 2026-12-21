import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { autotestPrompt, createAutotestJobs, parseBugDrafts, validateAutotestRequest } from '../testrail-chat/runtime/codex-autotests.mjs';

const dir = await mkdtemp(path.join(tmpdir(),'qa-bugs-'));
test.after(()=>rm(dir,{recursive:true,force:true}));
await mkdir(path.join(dir,'.git'));
const request = {projectPath:dir,mocks:'',cases:[{caseIdNumeric:'123',title:'Проверка баланса',steps:[],preconditions:''}],
  bugConfig:{prompt:'Запрещено писать селекторы',fields:[{key:'customfield_101',label:'Команда',type:'json'}]}};
const data = {summary:'Не обновился баланс',description:'Предусловия\nОткрыта страница лояльности',caseIds:['123','000'],
  fields:{customfield_101:{id:'12'},project:{key:'OTHER'},unexpected:'bad'}};
const answer = 'Работа закончена\n<qa-bugs>'+JSON.stringify([data])+'</qa-bugs>';
const report = parseBugDrafts(answer,request)[0];

test('only prompt and allowed field schema go to the AT agent',()=>{
  const prompt=autotestPrompt(validateAutotestRequest(request));
  assert.match(prompt,/Запрещено писать селекторы/);
  assert.match(prompt,/customfield_101/);
  assert.doesNotMatch(prompt,/jira.example.org|"LOY"/);
  assert.deepEqual(report.caseIds,['123']);
  assert.deepEqual(report.fields,{customfield_101:{id:'12'}});
  assert.deepEqual(parseBugDrafts('Упал тест: timeout',request),[]);
  assert.deepEqual(parseBugDrafts(answer,{...request,bugConfig:{prompt:'',fields:[]}}),[]);
  assert.throws(()=>parseBugDrafts('<qa-bugs>broken',request));
});

test('only final results produce drafts, deduplicated across retries and persisted',async()=>{
  const storagePath=path.join(dir,'state.json');
  let final='Тест исправлен';
  const jobs=createAutotestJobs({storagePath,execute:async(_,signal,log)=>{log(answer);return final;}});
  const job=await jobs.start(request);
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await tick();
  assert.deepEqual(jobs.get(job.id).bugs,[]);
  final=answer;
  jobs.continue(job.id,'Проверь повторно');await tick();
  const first=jobs.get(job.id).bugs;
  assert.equal(first.length,1);
  assert.deepEqual(jobs.get(job.id).answers,[{turn:0,text:'Тест исправлен'},{turn:1,text:'Работа закончена'}]);
  assert.ok(!JSON.stringify(jobs.get(job.id).events).includes('<qa-bugs>'));
  jobs.continue(job.id,'Уточни');await tick();
  assert.deepEqual(jobs.get(job.id).bugs,first);
  assert.deepEqual(createAutotestJobs({storagePath}).get(job.id).bugs,first);
  assert.deepEqual(createAutotestJobs({storagePath}).get(job.id).answers,jobs.get(job.id).answers);
  final='<qa-bugs>broken';
  jobs.continue(job.id,'Уточни');await tick();
  assert.ok(jobs.get(job.id).bugError);
  assert.deepEqual(jobs.get(job.id).bugs,first);
});

test('legacy requests with no bug settings still receive final answers',async()=>{
  const jobs=createAutotestJobs({execute:async()=> 'Проверены 3 кейса'});
  const job=await jobs.start({...request,bugConfig:undefined});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(jobs.get(job.id).answers,[{turn:0,text:'Проверены 3 кейса'}]);
  assert.deepEqual(jobs.get(job.id).bugs,[]);
});

test('tag runs without selected cases retain diagnostic rules and unlinked bug drafts in all modes',()=>{
  for (const commandMode of ['test-cases','combined','actual']) {
    const job=validateAutotestRequest({...request,cases:[],commandMode,description:'Прогони @Critical и проверь на баги'});
    const prompt=autotestPrompt(job);
    assert.match(prompt,/Прогони @Critical/);
    assert.match(prompt,/Не создавай, не изменяй и не удаляй тесты/);
    assert.match(prompt,/Не запускай весь набор/);
    assert.match(prompt,/Для запуска и анализа пропусти этот раздел/);
    assert.match(prompt,/пустой массив caseIds/);
    assert.deepEqual(parseBugDrafts(answer,job)[0].caseIds,[]);
  }
});

test('Jira choice IDs and field types reach the agent without duplicating core fields',()=>{
  const fields=['summary','description','select','multi','checkbox','steps','number','textarea','json'].map(key=>({
    key,label:key,type:key,options:'42=Support'
  }));
  const input=validateAutotestRequest({...request,bugConfig:{...request.bugConfig,fields}});
  assert.deepEqual(input.bugConfig.fields.map(f=>f.type),['text','text','select','multi','checkbox','steps','number','textarea','json']);
  assert.equal(autotestPrompt(input).split('42=Support').length,3);
  const values={multi:['42'],checkbox:false,number:0,steps:[{content:'A',expected:'B'}]};
  const draft={...data,fields:{...values,summary:'duplicate',description:'duplicate'}};
  assert.deepEqual(parseBugDrafts('<qa-bugs>'+JSON.stringify([draft])+'</qa-bugs>',input)[0].fields,values);
});

test('AT returns case analysis together with bugs in a single turn and clears stale edits',async()=>{
  const storagePath=path.join(dir,'ready-cases.json');
  const change={caseIdNumeric:'123',analysis:'Войти как покупатель'};
  let final=answer.replace('<qa-bugs>','<qa-cases>'+JSON.stringify([change])+'</qa-cases>\n<qa-bugs>');
  let calls=0;
  const jobs=createAutotestJobs({storagePath,execute:async(req,signal,log)=>{
    calls++;assert.match(autotestPrompt(req),/<qa-cases>/);log(final);return final;
  }});
  const {id}=await jobs.start(request);
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await tick();
  const result=jobs.get(id);
  assert.equal(calls,1);
  assert.equal(result.bugs.length,1);
  assert.deepEqual(result.caseAnalysis,[change]);
  assert.deepEqual(result.answers,[{turn:0,text:'Работа закончена'}]);
  assert.ok(!JSON.stringify(result.events).includes('qa-cases'));
  assert.deepEqual(createAutotestJobs({storagePath}).get(id).caseAnalysis,[change]);
  for(const invalid of [[{...change,caseIdNumeric:'999'}],[change,change],[{...change,type:'Delete'}],[{...change,steps:[]}],[{...change,analysis:" "}]]) {
    final='Готово\n<qa-cases>'+JSON.stringify(invalid)+'</qa-cases>';
    jobs.continue(id,'Ещё раз');
    assert.deepEqual(jobs.get(id).caseAnalysis,[]);
    await tick();
    assert.ok(jobs.get(id).caseAnalysisError);
  }
  final='Без изменений';
  jobs.continue(id,'Проверить');
  await tick();
  assert.deepEqual(jobs.get(id).caseAnalysis,[]);
  assert.equal(jobs.get(id).caseAnalysisError,undefined);
});
