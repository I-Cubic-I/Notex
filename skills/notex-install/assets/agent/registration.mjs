import {join} from 'node:path';
import {atomicJson,readJson} from './local.mjs';
import {sameConnection} from './session-sync.mjs';

// Serialize CLI edits and mode synchronization. The OS releases the SQLite
// lock even if the CLI exits between the registration and grant commits.
export async function withRegistrations(root,fn){
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(root,'registration-lock.sqlite'),{timeout:1500});
  try{db.exec('BEGIN EXCLUSIVE');return await fn();}
  finally{db.close();}
}

export async function registerSession({root,prodexy,client,readStatus,conversationId,command,title}){
  const path=join(root,'sessions.json');
  const sessions=await readJson(path,[]);
  const old=sessions.find(s=>s.conversationId===conversationId);
  title=title||old?.title||conversationId.slice(0,8);
  const persist=value=>atomicJson(path,[...sessions.filter(s=>s.conversationId!==conversationId),value]);
  let value;
  async function save({pinnedTurnId,pendingTurnId}){
    if(prodexy&&pinnedTurnId&&old){
      const journal=await readJson(join(root,'journal.json'));
      const jobs=Object.values(journal?.jobs??{}).filter(j=>j.sessionId===old.id);
      if(jobs.some(j=>j.turnId===pinnedTurnId))pinnedTurnId=undefined;
      else if(jobs.some(j=>j.phase==='dispatching'&&!j.turnId)){
        // A lost start reply leaves the turn ID unknown. Let the agent
        // verify ownership before reserving a once notification on the Site.
        pendingTurnId=pinnedTurnId;pinnedTurnId=undefined;
      }
    }
    const session=await client.post('/api/relay/device/sessions',{conversationId,title,mode:command,...(prodexy?{localReconnect:true}:{}),...(pinnedTurnId?{pinnedTurnId}:{})});
    if(prodexy&&(!session.id||!session.registrationKey||session.conversationId!==conversationId||session.mode!==command))
      throw Error('Registration response did not match this conversation.');
    value={id:session.id,conversationId,title,mode:command,...(session.registrationKey?{registrationKey:session.registrationKey}:{}),
      ...(Number.isSafeInteger(session.modeRevision)?{modeRevision:session.modeRevision}:{}),
      ...(pinnedTurnId?{pinnedTurnId}:{}),...(pendingTurnId?{pendingTurnId}:{})};
    if(prodexy&&command!=='off'){
      // A missed /off leaves the old PC row active. Only the Site can
      // establish that both registrations belong to one connection.
      if(old?.id===session.id&&old.mode!=='off'&&sameConnection(old,session.modeRevision,session.connectionRevision))
        value.connectionKey=old.connectionKey??old.registrationKey??'';
      value.pendingGrant=prodexy.clientId;
    }
    await persist(value);
  }
  if(prodexy){
    if(command==='repair'){
      if(!old||old.mode==='off'||old.pendingGrant!==prodexy.clientId||!old.registrationKey)
        throw Error('No pending grant for this installation.');
      value=old;
      await prodexy.register(conversationId,old.mode,async()=>{});
    }else await prodexy.register(conversationId,command,save);
    if(value.pendingGrant){delete value.pendingGrant;await persist(value);}
    return value;
  }
  if(command==='repair')throw Error('Prodexy enrollment is required.');
  let pinnedTurnId;
  if(['once','watch'].includes(command)){
    const status=await readStatus({id:conversationId});
    if(!status.available)throw Error('Open the original Codex conversation and run doctor before registering.');
    if(status.activity.working)pinnedTurnId=status.activity.turnId;
  }
  await save({pinnedTurnId});
  return value;
}
