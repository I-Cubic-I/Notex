import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture} from '../templates/sites-relay/tests/harness.mjs';
import {registerSession,withRegistrations} from '../skills/notex-install/assets/agent/registration.mjs';
import {AgentEngine} from '../skills/notex-install/assets/agent/engine.mjs';
import {syncSessionModes} from '../skills/notex-install/assets/agent/session-sync.mjs';
import {deliveryPolicy} from '../skills/notex-install/assets/agent/prodexy.mjs';
import {attachToConversation,prepareAttachments} from '../skills/notex-install/assets/agent/attachment-files.mjs';
import {readJson,atomicJson} from '../skills/notex-install/assets/agent/local.mjs';

const id='conversation-modes',turnId='turn-modes-001';
async function setup(t){
  const site=fixture();t.after(site.close);
  const pc=await site.pair();
  const dir=await mkdtemp(join(tmpdir(),'notex-modes-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const root=join(dir,'agent'),sessions=join(root,'sessions.json'),journal=join(root,'journal.json');
  await mkdir(root);
  const registrations=()=>readJson(sessions);
  const saveRegistrations=rows=>atomicJson(sessions,rows);
  const readState=()=>readJson(journal);
  const saveState=state=>atomicJson(journal,state);
  await saveState({version:1,jobs:{},watches:{}});
  const activity={working:false,known:true};
  const readStatus=async()=>({available:true,activity});
  const revoked=[];
  const prodexy={clientId:'test-client',ipc:{turnOrigin:async()=>f.origin},revoke:id=>revoked.push(id),
    register:async(conversationId,mode,save)=>{
      if(mode==='off')prodexy.revoke(conversationId);
      await save({conversationId,mode,...(activity.working&&['watch','once'].includes(mode)?{pinnedTurnId:activity.turnId}:{})});
    }};
  const client={post:async(path,data)=>{
    const result=await site.device(pc,path.split('/').at(-1),data);
    assert.equal(result.status,200,JSON.stringify(result.data));
    return result.data;
  }};
  const localMode=(command,relay=client)=>withRegistrations(root,()=>registerSession({root,prodexy,client:relay,conversationId:id,command,readStatus}));
  const session=await localMode('watch');
  await site.relay.flush();
  let seq=0;
  const f={...site,register:site.session,localMode,client,pc,session,root,dir,activity,readStatus,readState,saveState,registrations,saveRegistrations,revoked,
    origin:'editor',starts:0,
    mention:(text,event='Ev-modes-'+(++seq))=>site.event(session,event,{text:'<@UBOT> '+text}),
    row:()=>site.database.prepare('SELECT * FROM sessions WHERE id=?').get(session.id),
    completions:()=>site.database.prepare('SELECT turn_id FROM completions').all().map(r=>r.turn_id),
    begin:()=>Object.assign(activity,{working:true,turnId}),
    finish:()=>{activity.working=false;},
    async tick(){
      const snapshot=await client.post('poll',{localReconnect:true});
      await syncSessionModes(snapshot,{registrations,saveRegistrations,readStatus,prodexy});
      // Re-open the on-disk journal each time, just like an agent restart.
      await new AgentEngine({client,registrations,readState,saveState,readStatus,
        policy:deliveryPolicy(prodexy.ipc,registrations,readState),
        startTurn:async()=>{f.starts++;f.origin='self';f.begin();if(f.lostStart)throw Error('lost start');return {result:{turn:{id:turnId}}};},
        outcome:async()=>{if(f.lostStart)throw Error('offline');assert.fail('unexpected dispatch recovery');},
        readCompletion:async args=>activity.working?null:{...args,text:'result',inputMessages:['request']}
      }).tick(snapshot);
    }
  };
  return f;
}

test('muting a running Slack job still reports once and releases the next mention',async t=>{
  const f=await setup(t);
  await f.mention('work','Ev-first');await f.tick();
  await f.mention('/mute');await f.tick();f.finish();await f.tick();await f.tick();
  await f.mention('more','Ev-next');
  assert.deepEqual(f.database.prepare('SELECT state FROM jobs ORDER BY rowid').all().map(j=>j.state),['completed','queued']);
  assert.deepEqual(f.completions(),[turnId]);assert.equal(f.starts,1);
  assert.equal(f.row().mode,'mute');
});

test('watch to once reselects the current editor turn under the new key',async t=>{
  const f=await setup(t);
  f.begin();await f.tick();await f.mention('/once');await f.tick();
  f.finish();await f.tick();await f.tick();
  assert.deepEqual(f.completions(),[turnId]);
  assert.equal(f.row().mode,'mute');assert.equal(f.starts,0);
});

test('a running Slack job permits manual attachment until its actual completion',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  const path=join(f.dir,'report.txt');
  await writeFile(path,'test bytes');
  const attach=()=>attachToConversation(f.root,{conversationId:id,path,readStatus:f.readStatus,origin:async()=>f.origin,turnId});
  assert.equal(await attach(),'report.txt');
  // Old journals recorded the suppressed automatic watch as completed.
  const prior=await f.readState();
  prior.watches[f.session.id+':'+turnId]={done:true,sessionId:f.session.id,conversationId:id,turnId};
  await f.saveState(prior);
  assert.equal(await attach(),'report.txt');
  const bundle=await prepareAttachments(f.root,{id,turnId,text:'complete'});
  assert.equal(bundle.files.length,1);
  f.finish();await f.tick();
  await assert.rejects(attach(),/already been notified/);
});

test('local reconnect keeps Site, Slack and PC off until the PC grants access again',async t=>{
  const f=await setup(t);
  await f.tick();await f.mention('/off');await f.tick();
  const off=f.row();
  for(const mode of ['watch','once','mute']){
    await f.mention('/'+mode,'Ev-reactivate-'+mode);await f.tick();
    assert.equal(f.row().mode,'off');
    assert.equal(f.row().registration_key,off.registration_key);
    assert.match(f.database.prepare('SELECT result_text FROM controls WHERE event_id=?').get('Ev-reactivate-'+mode).result_text,/PC/);
  }
  assert.equal((await f.registrations())[0].mode,'off');
  assert.equal((await f.admin('snapshot')).data.sessions[0].mode,'off');
  assert.deepEqual(f.revoked,[id]);
  await f.mention('still blocked');await f.tick();assert.equal(f.starts,0);
  await f.localMode('watch');await f.tick();assert.equal(f.row().mode,'watch');
});


test('the once slot remains available when the current turn is an explicit Slack job',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  const [job]=(await f.device(f.pc,'poll',{localReconnect:true})).data.jobs;
  const activity=await f.device(f.pc,'activity',{sequence:1,items:[{sessionId:f.session.id,
    registrationKey:f.session.registrationKey,turnId,source:'job',jobId:job.id,claimToken:job.claim_token,status:'running'}]});
  assert.equal(activity.status,200);
  await f.mention('/once');await f.tick();assert.equal(f.row().once_turn_id,null);
  f.finish();await f.tick();assert.equal(f.row().mode,'once');
  f.origin='editor';Object.assign(f.activity,{working:true,turnId:'turn-editor-002'});
  await f.tick();f.finish();await f.tick();
  assert.deepEqual(f.completions().sort(),['turn-editor-002',turnId]);
  assert.equal(f.row().mode,'mute');
});

test('an off boundary invalidates the job even if the same conversation is locally reconnected',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  const [prior]=await f.registrations();
  await f.mention('/off');
  // Reconnect with a fresh grant before the next engine poll.
  assert.equal((await f.registrations())[0].mode,'watch');
  const fresh=await f.localMode('watch');
  assert.notEqual(fresh.registrationKey,prior.registrationKey);
  assert.equal(fresh.pinnedTurnId,undefined);
  const late=f.database.prepare('SELECT * FROM jobs').get();
  assert.equal(late.state,'failed');
  // A disconnected Slack result must not be reclassified as an editor notice.
  await f.client.post('completions',{sessionId:f.session.id,turnId,text:'old notification'});
  assert.deepEqual(f.completions(),[]);
  assert.equal((await f.device(f.pc,'job',{id:late.id,claimToken:late.claim_token,state:'running',turnId})).status,409);
  await assert.rejects(attachToConversation(f.root,{conversationId:id,turnId,path:join(f.dir,'report.txt'),
    origin:async()=>f.origin}),/disconnected session/);
  f.finish();await f.tick();
  assert.deepEqual(f.completions(),[]);
  assert.notEqual(fresh.connectionKey??fresh.registrationKey,prior.connectionKey??prior.registrationKey);
  assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'failed');
  assert.equal(f.starts,1);
});

test('a local-only PC cannot reactivate between polls, and another PC keeps Slack reconnect',async t=>{
  const f=await setup(t),other=await f.pair('Legacy PC'),otherSession=await f.register(other,'conversation-legacy');
  await f.relay.flush();
  await f.tick();
  await f.mention('/off');await f.mention('/watch');
  assert.equal(f.row().mode,'off');
  await f.event(otherSession,'Ev-other-off',{text:'<@UBOT> /off'});
  await f.event(otherSession,'Ev-other-watch',{text:'<@UBOT> /watch'});
  assert.equal(f.database.prepare('SELECT mode FROM sessions WHERE id=?').get(otherSession.id).mode,'watch');
  const snapshot=(await f.admin('snapshot')).data;
  assert.equal(snapshot.devices.find(d=>d.id===f.pc.id).local_reconnect,1);
  assert.equal(snapshot.devices.find(d=>d.id===other.id).local_reconnect,0);
});


test('off rejects a late explicit completion even before the next PC poll',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  const job=f.database.prepare('SELECT * FROM jobs').get();
  await f.mention('/off');
  const result=await f.device(f.pc,'completions',{jobId:job.id,sessionId:f.session.id,
    claimToken:job.claim_token,turnId,text:'late result'});
  assert.equal(result.status,409);assert.deepEqual(f.completions(),[]);
  await f.tick();assert.deepEqual(f.revoked,[id]);
  assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'failed');
});


test('an unpolled mute and a local mode edit keep one uninterrupted job',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  await f.mention('/mute');
  const updated=await f.localMode('once');
  assert.equal(updated.connectionKey,f.session.registrationKey);
  assert.equal(f.row().once_turn_id,null);
  f.finish();await f.tick();await f.tick();
  assert.deepEqual(f.completions(),[turnId]);
  assert.equal(f.row().mode,'once');
});

test('off between an initial lookup and the registration write ends the connection',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  const ensure=f.relay.channels.ensure.bind(f.relay.channels);
  f.relay.channels.ensure=async device=>{
    f.relay.channels.ensure=ensure;
    await f.mention('/off');
    return ensure(device);
  };
  const fresh=await f.localMode('once');
  assert.equal(f.row().connection_revision,fresh.modeRevision);
  assert.notEqual(fresh.connectionKey??fresh.registrationKey,f.session.registrationKey);
  assert.equal(f.row().once_turn_id,null);
  f.finish();await f.tick();
  assert.deepEqual(f.completions(),[]);
  f.origin='editor';Object.assign(f.activity,{working:true,turnId:'turn-editor-003'});
  await f.tick();f.finish();await f.tick();
  assert.deepEqual(f.completions(),['turn-editor-003']);
});

test('losing the reconnect response cannot restore an old grant on the next poll',async t=>{
  const f=await setup(t);
  await f.mention('work');await f.tick();
  await f.mention('/off');
  await assert.rejects(f.localMode('watch',{post:async(...args)=>{
    await f.client.post(...args);throw Error('lost response');
  }}),/lost response/);
  assert.equal(f.row().mode,'watch');
  await f.mention('/mute');
  await f.tick();
  assert.deepEqual(f.revoked,[id]);
  assert.equal((await f.registrations())[0].mode,'off');
  const fresh=await f.localMode('watch');
  assert.notEqual(fresh.connectionKey??fresh.registrationKey,f.session.registrationKey);
  f.finish();await f.tick();
  assert.deepEqual(f.completions(),[]);
});

test('local off invalidates a claimed job before dispatch and before any further poll',async t=>{
  const f=await setup(t);
  await f.mention('work');
  const [job]=(await f.device(f.pc,'poll',{localReconnect:true})).data.jobs;
  assert.equal(job.state,'claimed');
  await f.localMode('off');await f.localMode('watch');
  assert.equal((await f.device(f.pc,'job',{id:job.id,claimToken:job.claim_token,state:'running'})).status,409);
  await f.tick();
  assert.equal(f.starts,0);
  assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'failed');
});

test('a lost Slack start reply cannot turn into a once notification after off',async t=>{
  const f=await setup(t);
  f.lostStart=true;
  await f.mention('work');await f.tick();
  assert.equal(Object.values((await f.readState()).jobs)[0].phase,'dispatching');
  await f.mention('/off');await f.localMode('once');
  assert.equal(f.row().once_turn_id,null);
  await f.tick();f.finish();await f.tick();
  assert.deepEqual(f.completions(),[]);
  assert.equal(f.starts,1);
  f.origin='editor';Object.assign(f.activity,{working:true,turnId:'turn-editor-004'});
  await f.tick();f.finish();await f.tick();
  assert.deepEqual(f.completions(),['turn-editor-004']);
});
