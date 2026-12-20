import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {target,tunnelArgs,authorizedKey,supervise} from '../installers/menu/ollama-ssh.mjs';

test('OpenSSH connects without a shell, passwords or public listeners',()=>{
  const config=target('192.168.1.10','qa','2222');
  const args=tunnelArgs({...config,key:'C:\\Test User\\id_ed25519'});
  assert.deepEqual(args.slice(-3),['-L','127.0.0.1:11434:127.0.0.1:11434',config.host]);
  for (const opt of ['-N','-n','ExitOnForwardFailure=yes','BatchMode=yes','StrictHostKeyChecking=yes','2222','C:\\Test User\\id_ed25519']) assert.ok(args.includes(opt));
  assert.equal(tunnelArgs(config,39001).at(-2),'127.0.0.1:39001:127.0.0.1:11434');
  assert.equal(target('::1','qa','22').port,22);
});
test('rejects malformed server, account, port and public key',()=>{
  for (const host of ['-F','a;echo','bad host','ssh://example','999.0.0.2','']) assert.throws(()=>target(host,'qa','22'));
  for (const user of ['a b','-root','a@host','user;id']) assert.throws(()=>target('host',user,'22'));
  for (const port of ['0','65536','abc','-1']) assert.throws(()=>target('host','qa',port));
  assert.throws(()=>authorizedKey("ssh-ed25519 ABC'"));
  assert.throws(()=>authorizedKey('ssh-ed25519 AAA\nssh-ed25519 BBB'));
  const key=authorizedKey("ssh-ed25519 AAAA ignored'comment");
  assert.match(key,/^restrict,port-forwarding,permitopen="127.0.0.1:11434",command="\/bin\/false" ssh-ed25519 AAAA TestRail-Ollama$/);
});
test('worker retries after disconnection and exits on config change',{skip:process.platform==='win32'},async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'tunnel '));
  const file=path.join(dir,'config.json'), exe=path.join(dir,'ssh');
  const calls=path.join(dir,'calls');
  try {
    await writeFile(exe,'#!/bin/sh\necho ok >> "$(dirname "$0")/calls"\n',{mode:0o700});
    await writeFile(file,JSON.stringify({...target('server','qa','22'),id:'a'}));
    const watching=supervise(file,'a',exe,50);
    await wait(1900);
    await writeFile(file,'{"id":"b"}');
    await watching;
    assert.ok((await readFile(calls,'utf8')).trim().split('\n').length>=2);
  } finally {await rm(dir,{recursive:true,force:true});}
});
