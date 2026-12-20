import {spawn, spawnSync} from 'node:child_process';
import {copyFile, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createServer, isIP} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';

const self = fileURLToPath(import.meta.url);
const sshDir = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH');
const ssh = path.join(sshDir,'ssh.exe');
const local = '127.0.0.1';

export function target(host,user,port) {
  if (!isIP(host) && (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(host) || host.includes('..') || /^[.0-9]+$/.test(host)))
    throw Error('Укажите IP или имя сервера без протокола и порта.');
  if (!/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(user)) throw Error('Проверьте имя пользователя Linux.');
  if (!/^\d{1,5}$/.test(port) || +port<1 || +port>65535) throw Error('Порт SSH должен быть от 1 до 65535.');
  return {host,user,port:Number(port)};
}

function common({host,user,port}) {
  target(host,user,String(port));
  return ['-F','none','-o','ConnectTimeout=10','-p',String(port),'-l',user];
}
export function tunnelArgs(config,port=11434) {
  return [...common(config),'-N','-T','-n','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
    '-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=20','-o','ServerAliveCountMax=3',
    ...(config.key?['-o','IdentitiesOnly=yes','-i',config.key]:[]),
    '-L',local+':'+port+':127.0.0.1:11434',config.host];
}
function run(exe,args) {
  const result=spawnSync(exe,args,{stdio:'inherit',shell:false});
  if (result.error) throw result.error;
  if (result.status!==0) throw Error('SSH не подключился. Проверьте адрес, отпечаток сервера и способ входа.');
}
export function authorizedKey(publicKey) {
  const match=/^ssh-ed25519 ([A-Za-z0-9+/]+=*)(?: [^\r\n]*)?$/.exec(publicKey.trim());
  if (!match) throw Error('Неверный формат публичного ключа.');
  return 'restrict,port-forwarding,permitopen="127.0.0.1:11434",command="/bin/false" ssh-ed25519 '+match[1]+' TestRail-Ollama';
}
async function authorize(config,dir) {
  console.log('При первом входе сверьте отпечаток ключа Linux-сервера. Пароль вводится только в OpenSSH.');
  if (!config.key) {
    run(ssh,[...common(config),'-o','PreferredAuthentications=publickey',config.host,'true']);
    return;
  }
  await mkdir(dir,{recursive:true});
  if (!existsSync(config.key)) run(path.join(sshDir,'ssh-keygen.exe'),['-q','-t','ed25519','-N','','-C','TestRail-Ollama','-f',config.key]);
  const line=authorizedKey(await readFile(config.key+'.pub','utf8'));
  const command="umask 077 && mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && "+
    "{ grep -Fqx '"+line+"' ~/.ssh/authorized_keys || printf '\\n%s\\n' '"+line+"' >> ~/.ssh/authorized_keys; }";
  run(ssh,[...common(config),config.host,command]);
}
async function freePort(port) {
  const socket=createServer();
  await new Promise((resolve,reject)=>socket.once('error',reject).listen(port,local,resolve));
  const selected=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  return selected;
}
async function checkTunnel(config) {
  const port=await freePort(0);
  const child=spawn(ssh,tunnelArgs(config,port),{stdio:['ignore','ignore','inherit'],windowsHide:true});
  let failure;
  child.once('error',error=>{failure=error;});
  try {
    for (let i=0;i<30;i++) {
      await delay(400);
      if (failure) throw failure;
      if (child.exitCode!==null) throw Error('Не удалось войти без пароля. Выберите отдельный ключ или настройте ssh-agent.');
      try {
        const response=await fetch('http://127.0.0.1:'+port+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(1800)});
        if (response.ok && Array.isArray((await response.json()).models)) return;
        break;
      } catch(error) {
        if (error.cause?.code!=='ECONNREFUSED') break;
      }
    }
    throw Error('Проверьте Ollama на сервере командой curl http://127.0.0.1:11434/api/tags и разрешение SSH на переадресацию.');
  } finally {child.kill();}
}

export async function supervise(file,id,exe=ssh,retry=10000) {
  let child, next=0;
  try {
    for (;;) {
      const config=JSON.parse(await readFile(file,'utf8'));
      if (config.id!==id) return;
      if (!child && Date.now()>=next) {
        child=spawn(exe,tunnelArgs(config),{windowsHide:true,stdio:'ignore'});
        child.on('error',()=>{});
        child.once('close',()=>{child=null;next=Date.now()+retry;});
      }
      await delay(600);
    }
  } finally {child?.kill();}
}

export async function configureTunnel(config,root) {
  const dir=path.join(root,'ollama-ssh');
  const worker=path.join(dir,'worker.mjs');
  const file=path.join(dir,'server.json');
  const startup=path.join(process.env.APPDATA,'Microsoft','Windows','Start Menu','Programs','Startup','TestRail Ollama SSH.vbs');
  if (!config) {
    await rm(startup,{force:true});
    if (existsSync(file)) {
      await rm(file);
      await delay(1200);
    }
    return;
  }
  if (!existsSync(ssh)) throw Error('Установите компонент Windows «Клиент OpenSSH».');
  if (!existsSync(file)) {
    try {await freePort(11434);} catch {throw Error('Порт 11434 занят. Остановите локальную Ollama или ручной туннель и повторите установку.');}
  }
  if (config.generate) config.key=path.join(dir,'id_ed25519');
  let reused=false;
  if (config.key && existsSync(config.key)) {
    try {await checkTunnel(config);reused=true;} catch { /* allow reinstalling a missing public key */ }
  }
  if (!reused) {
    await authorize(config,dir);
    await checkTunnel(config);
  }
  const id=randomUUID();
  await mkdir(dir,{recursive:true});
  await mkdir(path.dirname(startup),{recursive:true});
  await copyFile(self,worker);
  const args=[worker,'--watch',id];
  const command=[process.execPath,...args].map(s=>'"'+s+'"').join(' ');
  const vbs='CreateObject("WScript.Shell").Run "'+command.replaceAll('"','""')+'", 0, False\r\n';
  await writeFile(startup,'\uFEFF'+vbs,'utf16le');
  await writeFile(file+'.tmp',JSON.stringify({...config,id}),{mode:0o600});
  await rename(file+'.tmp',file);
  await delay(1200);
  const child=spawn(process.execPath,args,{detached:true,windowsHide:true,stdio:'ignore'});
  child.unref();
  await delay(1600);
  console.log('SSH проверен. Туннель будет запускаться при входе в Windows.');
}

if (process.argv[2]==='--watch' && path.resolve(process.argv[1])===self) {
  await supervise(path.join(path.dirname(self),'server.json'),process.argv[3]).catch(error=>{
    if (error.code!=='ENOENT') throw error;
  });
}
