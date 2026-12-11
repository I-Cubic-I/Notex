import {readFile,lstat,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {readPrivateJson} from './files.mjs';

export async function processIdentity(pid) {
  if(!Number.isSafeInteger(pid)||pid<1)return null;
  try {
    const proc='/proc/'+pid,stat=await readFile(join(proc,'stat'),'utf8');
    const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
    const info=await lstat(proc),argv=(await readFile(join(proc,'cmdline'),'utf8')).split('\0').filter(Boolean);
    const boot=(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim();
    if(!/^\d+$/.test(fields[19]??''))throw new Error('Cannot verify Linux process identity.');
    return {uid:info.uid,start:fields[19],boot,argv};
  } catch(error){if(['ENOENT','ESRCH'].includes(error.code))return null;throw error;}
}
export async function agentState(root) {
  const path=join(root,'.agent-local/agent.lock');
  let lock;try{lock=await readPrivateJson(path);}catch(error){return {state:error.code==='ENOENT'?'stopped':'unverified_lock'};}
  try {
    const config=await readPrivateJson(join(root,'.agent-local/config.json'));
    if(!lock.linuxProcess||lock.deviceId!==config.deviceId||!Number.isSafeInteger(lock.pid)||lock.pid<1)return {state:'unverified_lock'};
    const identity=await processIdentity(lock.pid);
    if(!identity)return {state:'stale_lock'};
    const same=identity.uid===process.getuid()&&identity.uid===lock.linuxProcess.uid&&identity.start===lock.linuxProcess.start&&identity.boot===lock.linuxProcess.boot;
    const expected=resolve(root,'agent/main.mjs');
    if(!same||identity.argv.length!==2||resolve(identity.argv[1])!==expected)return {state:'unverified_lock'};
    return {state:'running',pid:lock.pid};
  }catch{return {state:'unverified_lock'};}
}
export async function startAgent(root) {
  const before=await agentState(root);
  if(before.state==='running')return {state:'running',alreadyRunning:true};
  if(before.state!=='stopped')throw new Error('An agent lock needs review. Preserve the journal and do not start another instance.');
  const child=spawn(process.execPath,[join(root,'agent/main.mjs')],{cwd:root,detached:true,stdio:'ignore',env:process.env});
  let failed=false;child.on('error',()=>{failed=true;});child.unref();
  for(let i=0;i<20;i++) {
    await delay(250);const current=await agentState(root);
    if(current.state==='running')return current;
    if(failed||child.exitCode!==null)break;
  }
  throw new Error('Agent startup was not confirmed. Inspect status before another attempt; use run in your terminal for diagnostics.');
}
export async function stopAgent(root) {
  const current=await agentState(root);
  if(current.state==='stopped')return current;
  if(current.state!=='running')throw new Error('Cannot stop an unverified process. Preserve the lock and journal for inspection.');
  process.kill(current.pid,'SIGTERM');
  for(let i=0;i<40;i++) {await delay(250);const next=await agentState(root);if(next.state==='stopped')return next;if(next.state!=='running')break;}
  throw new Error('Agent shutdown was not confirmed. No process was force-killed.');
}
export async function recoverLock(root) {
  if((await agentState(root)).state!=='stale_lock')throw new Error('Only a lock whose recorded process no longer exists can be recovered.');
  await unlink(join(root,'.agent-local/agent.lock'));
  return {state:'stopped',journalPreserved:true};
}
