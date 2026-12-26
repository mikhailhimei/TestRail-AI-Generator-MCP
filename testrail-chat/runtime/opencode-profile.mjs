import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {readFileSync, mkdirSync, writeFileSync, renameSync, rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {bridgeStateRoot} from './codex-runtime.mjs';

export const providers = {
  wormsoft:'https://ai.wormsoft.ru/api/gpt',
  openai:'https://api.openai.com/v1',
  anthropic:'https://api.anthropic.com/v1',
  gemini:'https://generativelanguage.googleapis.com/v1beta/openai',
  deepseek:'https://api.deepseek.com/v1',
  qwen:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  openrouter:'https://openrouter.ai/api/v1',
  ollama:'http://127.0.0.1:11434/v1',
  custom:''
};
function filename(provider) {
  if (!Object.hasOwn(providers,provider)) throw Error('Неизвестный провайдер OpenCode.');
  return path.join(bridgeStateRoot(),'.opencode-profiles',provider+'.json');
}
export function apiBase(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Укажите базовый URL API.'); }
  const local = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || /[?#]/.test(value))
    throw Error('Нужен HTTPS без параметров и пароля. HTTP разрешён только для localhost.');
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}
export function readProfile(provider) {
  const file = filename(provider);
  try {
    const config = JSON.parse(readFileSync(file,'utf8'));
    if (config.provider !== provider || (providers[provider] && config.baseUrl !== providers[provider])) throw Error();
    return config;
  } catch { throw Error('Подключите выбранный API OpenCode и завершите настройку в консоли.'); }
}
export function forgetProfile(provider) { rmSync(filename(provider),{force:true}); }
export function saveProfile(profile) {
  const file=filename(profile.provider);
  mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+randomUUID();
  try {
    writeFileSync(temp,JSON.stringify({...profile,revision:randomUUID()}),{flag:'wx',mode:0o600});
    renameSync(temp,file);
  } finally { rmSync(temp,{force:true}); }
}

export async function configure(provider, ask, log=console.log) {
  filename(provider);
  let old;
  try { old=readProfile(provider); } catch {}
  log('OpenCode · '+provider+' · Chat Completions');
  const baseUrl=providers[provider] || apiBase((await ask('Базовый URL API, например https://host/v1: ')) || old?.baseUrl);
  log('Сервер API: '+baseUrl);
  if (old?.baseUrl!==baseUrl) old=null;
  let apiKey='';
  if (provider!=='ollama') {
    const hint=old?.apiKey?' (Enter — оставить текущий)':provider==='custom'?' (Enter — без ключа)':'';
    apiKey=(await ask('API-токен'+hint+': ',true)) || old?.apiKey || '';
    if (!apiKey && provider!=='custom') throw Error('Токен не указан.');
  }
  let models=[];
  try {
    const res=await fetch(baseUrl+'/models',{redirect:'error',signal:AbortSignal.timeout(12000),
      headers:apiKey ? (provider==='anthropic'?{'x-api-key':apiKey,'anthropic-version':'2023-06-01'}:{Authorization:'Bearer '+apiKey}) : {}});
    if (res.status===401 || res.status===403) throw Error('AUTH');
    if (res.ok) models=(await res.json()).data.map(m=>m.id).filter(id=>typeof id==='string' && /^[\w./:@+-]{1,200}$/.test(id)).sort();
  } catch(error) {
    if (error.message==='AUTH') throw Error('API отклонил доступ к списку моделей. Проверьте права токена.');
  }
  if (!models.length) log('Каталог недоступен. Укажите ID модели вручную.');
  models.forEach((model,index)=>log((index+1)+'. '+model));
  const choice=await ask('Номер или ID модели с tools'+(old?' ['+old.model+']':'')+': ');
  const model=(/^\d+$/.test(choice)?models[Number(choice)-1]:choice || old?.model);
  if (!model || model.length>200 || /[\x00-\x1f]/.test(model)) throw Error('Неверный номер или ID модели.');
  log('Модель: '+model+'. Настройки и токен сохраняются локально в профиле пользователя.');
  if (!/^(да|yes|y|д|1)$/i.test(await ask('Сохранить подключение? [да/нет] '))) return false;
  saveProfile({provider,baseUrl,apiKey,model});
  return true;
}

export async function openCodeConsole(provider) {
  let muted=false;
  const output=new Writable({write(chunk,encoding,done){ if (!muted) process.stdout.write(chunk); done(); }});
  const input=createInterface({input:process.stdin,output,terminal:!!process.stdin.isTTY,historySize:0});
  const ask=async(text,secret=false)=>{
    process.stdout.write(text);
    muted=secret;
    try { return (await input.question('')).trim(); }
    finally { muted=false; if(secret) process.stdout.write('\n'); }
  };
  try {
    const saved=await configure(provider,ask);
    console.log(saved?'Настройки сохранены. Вернитесь в панель.':'Отменено.');
  } catch(error) { console.error(error.message); }
  finally {
    if (!input.closed) await ask('Enter — закрыть окно.').catch(()=>{});
    input.close();
  }
}
