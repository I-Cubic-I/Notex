import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ActivityMonitor} from '../skills/notex-install/assets/agent/vendor/activity-monitor.mjs';
import {deliveryPolicy} from '../skills/notex-install/assets/agent/prodexy.mjs';
import {AgentEngine} from '../skills/notex-install/assets/agent/engine.mjs';
import {ActivityReporter} from '../skills/notex-install/assets/agent/activity.mjs';
import {ControlEngine} from '../skills/notex-install/assets/agent/controls.mjs';
import {AttachmentSender} from '../skills/notex-install/assets/agent/attachments.mjs';
import {syncSessionModes} from '../skills/notex-install/assets/agent/session-sync.mjs';

const id='conversation-001',turnId='turn-test-001';
function fixture(mode='once'){
  const row={id:'session-01',conversationId:id,mode,registrationKey:'registration-1'};
  const remote={id:row.id,conversation_id:id,mode,registration_key:row.registrationKey};
  const calls=[],reads=[],snapshot={sessions:[remote],jobs:[]};
  let state={version:1,jobs:{},watches:{}};
  const ipc={turnOrigin:async()=>ipc.origin,origin:'unknown'};
  const registrations=async()=>[structuredClone(row)];
  const policy=deliveryPolicy(ipc,registrations);
  const activity={known:true,working:true,turnId};
  const services={registrations,policy,client:{post:async(route,data)=>calls.push({route,data})},
    current:()=>activity,readStatus:async()=>({available:true,activity}),
    readState:async()=>structuredClone(state),saveState:async s=>{state=structuredClone(s);},
    readCompletion:async args=>{reads.push(args);return {...args,text:'result',inputMessages:['request']};},
    readProgress:async args=>{reads.push(args);return {...args,entries:[{text:'detail'}]};}};
  const tick=()=>new AgentEngine(services).tick(snapshot);
  return {row,remote,snapshot,activity,calls,reads,services,ipc,tick};
}

function desktop(t,mode='watch'){
  const f=fixture(mode);
  f.ipc.origin='editor';
  let revision=0,latest='turn-before-watch',follows=0;
  const client=new EventEmitter();
  const publish=(turn,status='completed')=>{
    latest=turn;
    client.emit('threadState',{conversationId:id,change:{type:'snapshot',revision:++revision,
      conversationState:{id,requests:[],turns:[{turnId:turn,status}],
        threadRuntimeStatus:{type:status==='inProgress'?'active':'idle'}}}});
  };
  Object.assign(client,{connect:async()=>{},close(){},unfollowConversation:async()=>{},
    followConversation:async()=>{follows++;publish(latest);return true;}});
  const monitor=new ActivityMonitor({clientFactory:()=>client});
  t.after(()=>monitor.stop());
  const sync=()=>monitor.sync([{id,registrationKey:f.row.registrationKey,watch:['watch','once'].includes(f.row.mode)}]);
  f.services.observeStatus=async (conversation,key)=>({available:true,activity:monitor.current(conversation),
    completedTurns:monitor.completedTurns(conversation,key)});
  return {...f,monitor,sync,publish,follows:()=>follows};
}

test('watch journals each fast completion once and skips initial, interrupted and failed snapshots',async t=>{
  const f=desktop(t);
  await f.sync();
  f.publish('turn-before-watch');
  f.publish('turn-cancelled','interrupted');
  f.publish('turn-failed','failed');
  assert.equal(f.monitor.hasCompletions(),false);
  f.publish(turnId,'inProgress');f.publish(turnId);
  f.publish('turn-fast-two');f.publish('turn-fast-two');
  await f.sync();
  assert.equal(f.follows(),1);
  assert.equal(f.monitor.hasCompletions(),true);
  await f.tick();await f.tick();
  assert.deepEqual(f.calls.map(c=>c.data.turnId),[turnId,'turn-fast-two']);
  assert.equal(f.monitor.hasCompletions(),false);
});

test('an unsaved batch is retried and concurrent completions remain queued',async t=>{
  const f=desktop(t);
  await f.sync();f.publish(turnId);
  const save=f.services.saveState;
  f.services.saveState=async()=>{throw Error('write failed');};
  await assert.rejects(f.tick(),/write failed/);
  assert.equal(f.monitor.hasCompletions(),true);
  f.services.saveState=async s=>{await save(s);f.publish('turn-next-002');};
  await f.tick();
  assert.equal(f.monitor.hasCompletions(),true);
  await f.tick();
  assert.deepEqual(f.calls.map(c=>c.data.turnId),[turnId,'turn-next-002']);
});

test('a replaced grant drops buffered completions and a muted registration cannot replay them',async t=>{
  const f=desktop(t);
  await f.sync();f.publish(turnId);
  f.row.registrationKey=f.remote.registration_key='new-key';
  await f.sync();await f.tick();
  assert.equal(f.follows(),2);
  assert.equal(f.calls.length,0);
  f.row.mode=f.remote.mode='mute';await f.sync();
  f.publish('turn-muted-003');
  assert.equal(f.monitor.hasCompletions(),false);
  f.row.mode=f.remote.mode='watch';await f.sync();await f.tick();
  f.publish('turn-fresh-004');await f.tick();
  assert.deepEqual(f.calls.map(c=>c.data.turnId),['turn-fresh-004']);
});

test('a burst during once excludes other products and only consumes one editor completion',async t=>{
  const f=desktop(t,'once');
  f.ipc.turnOrigin=async ({turnId:turn})=>turn===turnId?'other':'editor';
  await f.sync();f.publish(turnId);f.publish('turn-next-002');f.publish('turn-last-003');
  await f.tick();await f.tick();
  assert.deepEqual(f.calls.map(c=>c.data.turnId),['turn-next-002']);
  assert.deepEqual(f.reads.map(c=>c.turnId),['turn-next-002']);
});

test('pending origins survive restart as IDs and are checked before once is spent',async()=>{
  const f=fixture();
  await f.tick();
  const state=await f.services.readState();
  assert.equal(state.onceClaims,undefined);
  assert.equal(Object.values(state.watches)[0].turnId,turnId);
  assert.equal(f.reads.length,0);
  f.activity.working=false;
  f.ipc.origin='editor';
  await f.tick();await f.tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].data.request,'request');
  assert.equal(f.calls[0].data.turnId,turnId);
});

test('foreign work cannot consume once or read progress, reports or upload files',async()=>{
  const f=fixture();
  f.ipc.origin='other';
  await f.tick();
  const progress={kind:'progress',id:'control-01',session_id:f.row.id,conversation_id:id,turn_id:turnId,
    registration_key:f.row.registrationKey,expires_at:Date.now()+60000};
  await new ControlEngine(f.services).tick([progress]);
  await new ActivityReporter(f.services).tick(f.snapshot);
  const sender=new AttachmentSender({...f.services,fetch:async()=>assert.fail('unexpected upload')});
  await assert.rejects(sender.send({registration:f.row,completion:{id,turnId},payload:{turnId,sessionId:f.row.id}}),{retry:true});
  assert.equal(f.calls.length,0);
  assert.equal(f.reads.length,0);
  assert.equal((await f.services.readState()).onceClaims,undefined);
  f.ipc.origin='editor';f.activity.turnId='turn-next-002';
  await f.tick();
  assert.equal(f.calls[0].data.turnId,'turn-next-002');
});

test('watch activity and cached progress cannot bypass a revoked origin',async()=>{
  const f=fixture('watch');
  const command={kind:'progress',id:'control-02',session_id:f.row.id,conversation_id:id,turn_id:turnId,
    registration_key:f.row.registrationKey,expires_at:Date.now()+60000};
  f.ipc.origin='other';
  await new ActivityReporter(f.services).tick(f.snapshot);
  assert.equal(f.reads.length,0);
  f.ipc.origin='editor';
  const read=f.services.readProgress;
  f.services.readProgress=async args=>{f.ipc.origin='other';return read(args);};
  const controls=new ControlEngine(f.services);
  await controls.tick([command]);await controls.tick([command]);
  assert.equal(f.reads.length,1);
  assert.equal(f.calls.length,0);
});

test('a lookup outage holds a report and grant replacement discards it without reading',async()=>{
  const f=fixture('watch');
  f.ipc.turnOrigin=async()=>{throw Error('disconnected');};
  await f.tick();
  f.activity.working=false;
  f.row.registrationKey=f.remote.registration_key='replacement';
  f.ipc.turnOrigin=async()=>'editor';
  await f.tick();
  assert.ok(Object.values((await f.services.readState()).watches)[0].done);
  assert.equal(f.reads.length,0);assert.equal(f.calls.length,0);
});

test('remote edits neither register a new conversation nor pin another product or undo off',async()=>{
  const f=fixture('watch');
  const revoked=[];
  let sessions=[f.row];
  const apply=(mode,revision)=>syncSessionModes({sessions:[{...f.remote,mode,registration_key:'key-'+revision,mode_revision:revision},
    {...f.remote,id:'remote-only',conversation_id:'conversation-02',mode_revision:revision}]},
    {registrations:async()=>structuredClone(sessions),saveRegistrations:async rows=>{sessions=rows;},
      prodexy:{ipc:f.ipc,revoke:conversationId=>revoked.push(conversationId)},readStatus:f.services.readStatus});
  f.ipc.origin='other';
  await apply('once',1);
  assert.equal(sessions.length,1);assert.equal(sessions[0].pinnedTurnId,undefined);
  await apply('off',2);await apply('watch',3);
  assert.deepEqual(revoked,[id]);assert.equal(sessions[0].mode,'off');
});
