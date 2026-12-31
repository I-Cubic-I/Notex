import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {CliError,post,safeCode} from './protocol.mjs';

const relayStates=['pending','sending','sent','uncertain','failed','cancelled'];

function transaction(db,fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value=fn();
    db.exec('COMMIT');
    return value;
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Never hold a DB transaction while making a network request. The short lease
// protects concurrent workers; a crash leaves the original event ID reusable.
export function openQueue({dataDir,config}) {
  const db=new DatabaseSync(join(dataDir,'events.sqlite'),{timeout:3000});
  try {
    db.exec([
      'CREATE TABLE IF NOT EXISTS pairing (id INTEGER PRIMARY KEY, device TEXT NOT NULL, origin TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS targets (alias TEXT PRIMARY KEY, binding TEXT UNIQUE NOT NULL, session TEXT NOT NULL,'+
        ' registration TEXT NOT NULL, mention TEXT NOT NULL, pc TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS events ('+
        ' seq INTEGER PRIMARY KEY, alias TEXT NOT NULL, binding TEXT NOT NULL, session TEXT NOT NULL,'+
        ' run TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, occurred TEXT NOT NULL,'+
        " state TEXT NOT NULL DEFAULT 'queued', error TEXT, attempts INTEGER NOT NULL DEFAULT 0,"+
        ' due INTEGER NOT NULL DEFAULT 0, lease TEXT, UNIQUE(alias,run,key), UNIQUE(session,run,key))',
      'CREATE INDEX IF NOT EXISTS due_events ON events(due,seq) WHERE state IN (\'queued\',\'pending\',\'sending\')'
    ].join(';'));
    db.prepare('INSERT OR IGNORE INTO pairing VALUES(1,?,?)').run(config.deviceId,config.origin);
    if(!db.prepare('SELECT id FROM pairing WHERE device=? AND origin=?').get(config.deviceId,config.origin))
      throw new CliError('pairing_changed','This queue belongs to a different pairing. Review the previous installation.');
    return db;
  } catch(error) {
    db.close();
    throw error;
  }
}

export function getTarget(db,alias) {
  const target=db.prepare('SELECT * FROM targets WHERE alias=?').get(alias);
  if(!target)throw new CliError('target_unbound','No such target. Use notex bind first.');
  return target;
}

export function saveTarget(db,alias,registration,mention,result) {
  db.prepare('INSERT INTO targets(alias,binding,session,registration,mention,pc) VALUES(?,?,?,?,?,?) '+
    'ON CONFLICT(alias) DO UPDATE SET binding=excluded.binding, session=excluded.session, '+
    'registration=excluded.registration, mention=excluded.mention, pc=excluded.pc')
    .run(alias,result.bindingId,registration.id,registration.registrationKey,mention,result.pcName??'');
}

// Pin an entire run to the original binding. Looking up only today's alias at
// delivery time could silently route an old training job to another thread.
export function enqueue(db,sessions,{target,event},now) {
  return transaction(db,()=>{
    const {binding,session,registration}=getTarget(db,target);
    if(!sessions.some(s=>s.id===session&&s.registrationKey===registration&&s.mode==='watch'&&!s.pendingGrant))
      throw new CliError('binding_inactive','Check the conversation registration and bind again.');
    const {runId,key}=event;
    const previous=db.prepare('SELECT binding FROM events WHERE (alias=? OR session=?) AND run=? LIMIT 1')
      .get(target,session,runId);
    if(previous&&previous.binding!==binding)
      throw new CliError('binding_changed','The run was bound to another registration. Use a new run ID.');
    const body=JSON.stringify(event);
    const prior=db.prepare('SELECT body,state,error FROM events WHERE alias=? AND run=? AND key=?').get(target,runId,key);
    const receipt={ok:true,target,runId,key};
    if(prior){
      if(prior.body!==body)throw new CliError('event_conflict','A different event already uses this run ID and key.');
      return {...receipt,state:prior.state,duplicate:true,...(prior.error?{error:prior.error}:{})};
    }
    if(db.prepare("SELECT 1 FROM events WHERE alias=? AND run=? AND key='finish'").get(target,runId))
      throw new CliError('run_closed','This run already has a final result. Use a new run ID.');
    db.prepare('INSERT INTO events(alias,binding,session,run,key,body,occurred) VALUES(?,?,?,?,?,?,?)')
      .run(target,binding,session,runId,key,body,new Date(now()).toISOString());
    return {...receipt,state:'queued'};
  });
}

export function status(db,target,run,key) {
  const rows=db.prepare('SELECT alias AS target,run AS runId,key,state,error,occurred AS occurredAt FROM events '+
    'WHERE alias=? AND run=? AND (? IS NULL OR key=?) ORDER BY seq').all(target,run,key??null,key??null);
  return {ok:true,target,runId:run,events:rows};
}

function claim(db,time) {
  // Pending/sending means the relay has already accepted this event. Only
  // unacknowledged predecessors block submission of the next event in a run.
  return db.prepare('UPDATE events SET lease=?,due=? WHERE seq=('+
    "SELECT e.seq FROM events e WHERE e.due<=? AND e.state IN ('queued','pending','sending') "+
    "AND (e.state!='queued' OR NOT EXISTS(SELECT 1 FROM events p WHERE p.alias=e.alias AND p.run=e.run "+
    "AND p.seq<e.seq AND p.state='queued')) ORDER BY e.due,e.seq LIMIT 1) RETURNING *")
    .get(randomUUID(),time+60_000,time);
}

async function advance(db,client,row,now) {
  const {alias,run,key,binding,seq,lease}=row;
  let state=row.state,error=null,delay=0,attempts=0;
  const emit=state==='queued';
  try {
    const body=emit?{action:'emit',bindingId:binding,...JSON.parse(row.body),occurredAt:row.occurred}:
      {action:'status',bindingId:binding,runId:run,key};
    if(emit&&!db.prepare('SELECT 1 FROM targets WHERE alias=? AND binding=?').get(alias,binding))
      throw new CliError('binding_inactive');
    const result=await post(client,body);
    if(!relayStates.includes(result.state)||result.runId!==run||result.key!==key)
      throw new CliError('relay_unavailable');
    state=result.state;
    error=safeCode(result.error);
    if(state==='pending'||state==='sending')delay=3000;
  } catch(e) {
    if(!(e instanceof CliError))throw e;
    error=e.code;
    if(error==='relay_unavailable'){
      attempts=row.attempts+1;
      delay=Math.min(300_000,1000*2**Math.min(attempts,9));
    } else if(error==='binding_inactive'||error==='binding_not_owned'){
      state='cancelled';
    } else {
      // Never re-emit an acknowledged event just because its status is lost.
      state=emit?'failed':'uncertain';
    }
  }
  db.prepare('UPDATE events SET state=?,error=?,attempts=?,due=?,lease=NULL WHERE seq=? AND lease=?')
    .run(state,error,attempts,now()+delay,seq,lease);
  return state;
}

export async function drain(db,client,now,signal) {
  const counts={};
  let processed=0;
  for(;processed<100&&!signal?.aborted;processed++){
    const row=claim(db,now());
    if(!row)break;
    const state=await advance(db,client,row,now);
    counts[state]=(counts[state]??0)+1;
  }
  return {ok:true,processed,counts};
}
