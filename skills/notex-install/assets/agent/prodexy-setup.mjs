import {existsSync,readFileSync,openSync,closeSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {handover,scopes} from './prodexy.mjs';
import {dataDir} from './local.mjs';
import {withRegistrations} from './registration.mjs';

// Only the installed work PC may import its own registrations. No relay
// credentials, prompt, journal entry or title is copied into Prodexy.
export function enroll(profile,setup,source) {
  const root=join(profile.legacy,'.agent-local');
  const read=name=>JSON.parse(readFileSync(join(root,name),'utf8').replace(/^\uFEFF/,''));
  const lock=join(root,'agent.lock');
  const fd=openSync(lock,'wx');
  try{
    const config=read('config.json'),journal=read('journal.json');
    if(!config.deviceId||config.deviceId!==journal.deviceId||journal.version!==1||!journal.jobs||!journal.watches||
       !existsSync(join(root,'secrets.xml')))throw Error('Check the original PC pairing and journal.');
    if(Object.values(journal.jobs).some(j=>['prepared','dispatching','running','uncertain'].includes(j.phase))||
       Object.values(journal.questionReplies??{}).some(q=>q.phase==='dispatching'||q.result==='uncertain'))
      throw Error('Reconcile unfinished work before switching the bridge.');
    const sessions=existsSync(join(root,'sessions.json'))?read('sessions.json'):[];
    if(!Array.isArray(sessions)||new Set(sessions.map(s=>s.conversationId)).size!==sessions.length||
       new Set(sessions.map(s=>s.id)).size!==sessions.length||
       sessions.some(s=>!s.id||s.pendingGrant||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(s.conversationId??'')||
         !['watch','once','mute','off'].includes(s.mode)))throw Error('Review local conversation registrations.');
    if(Object.values(journal.watches).some(w=>!w.done&&sessions.some(s=>s.id===w.sessionId&&
        ['watch','once'].includes(s.mode)&&(s.registrationKey??'')===(w.registrationKey??''))))
      throw Error('Finish pending desktop notifications before switching the bridge.');
    const initialGrants=sessions.filter(s=>s.mode!=='off').map(({conversationId})=>({conversationId,scopes}));
    const {action,build}=setup(profile,'install',{product:'notex',source,handover,initialGrants});
    return {action,build,eligible:initialGrants.length};
  }finally{closeSync(fd);unlinkSync(lock);}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(!process.argv[2])throw Error('Provide the trusted unpacked Prodexy Windows package.');
  const source=resolve(process.argv[2]);
  const load=file=>import(pathToFileURL(join(source,'windows',file)));
  const {windowsProfile}=await load('profile.mjs');
  const {setup,initialGrantsVersion}=await load('setup.mjs');
  const profile=windowsProfile();
  if(resolve(dataDir).toLowerCase()!==join(profile.legacy,'.agent-local').toLowerCase())
    throw Error('Run from the default installed work PC agent.');
  if(initialGrantsVersion!==1)
    throw Error('Use a Prodexy package with registration migration support.');
  console.log(JSON.stringify(await withRegistrations(dataDir,()=>enroll(profile,setup,source))));
}
