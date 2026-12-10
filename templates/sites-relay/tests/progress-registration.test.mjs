import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlEngine} from './work-pc/controls.mjs';
import {fixture} from './harness.mjs';

function controlFixture({localKey,remoteKey='',readProgress}={}){
  let session={id:'session-001',conversationId:'conversation-001',mode:'watch',...(localKey===undefined?{}:{registrationKey:localKey})};
  let state={version:1,jobs:{},watches:{}},reads=0;const posts=[];
  const command={id:'control-001',conversation_id:session.conversationId,session_id:session.id,kind:'progress',turn_id:'turn-001',registration_key:remoteKey,expires_at:100,args:'[]'};
  const engine=new ControlEngine({now:()=>1,client:{post:async(_,body)=>posts.push(body)},readState:async()=>structuredClone(state),saveState:async s=>{state=s;},registrations:async()=>session?[session]:[],
    inspect:()=>{throw Error('must not call IPC');},readProgress:async request=>{reads++;return readProgress?readProgress(request,{setSession:s=>{session=s;}}):{...request,complete:true,entries:[{text:'public'}]};}});
  return {engine,command,posts,get reads(){return reads;},get state(){return state;}};
}

test('legacy PC registration without a key matches only the explicit empty Site grant',async()=>{
  for(const localKey of [undefined,'']){
    const f=controlFixture({localKey});await f.engine.tick([f.command]);await f.engine.tick([f.command]);
    assert.equal(f.reads,1);assert.equal(f.posts.length,2);assert.equal(f.posts[0].progress.entries[0].text,'public');assert.deepEqual(f.posts[1].progress,f.posts[0].progress);
  }
});

test('missing legacy key never authorizes a new grant, and malformed remote keys are rejected',async()=>{
  for(const [localKey,remoteKey] of [[undefined,'new-grant'],['old-grant','new-grant'],['old-grant',''],[null,''],[undefined,null]]){
    const f=controlFixture({localKey,remoteKey});await f.engine.tick([f.command]);assert.equal(f.reads,0);assert.equal(f.posts[0].progress,undefined);assert.match(f.posts[0].text,/연결 설정이 바뀌어/);
  }
  const f=controlFixture();delete f.command.registration_key;await f.engine.tick([f.command]);assert.equal(f.reads,0);assert.equal(f.posts[0].progress,undefined);
});

test('matching modern keys still work and the stored result remains immutable',async()=>{
  const f=controlFixture({localKey:'matching-grant',remoteKey:'matching-grant'});await f.engine.tick([f.command]);await f.engine.tick([f.command]);assert.equal(f.reads,1);assert.equal(f.posts[0].progress.turnId,'turn-001');
});

test('removal, disconnect, conversation replacement or regrant during a legacy read cancels the result',async()=>{
  for(const fresh of [undefined,{id:'session-001',conversationId:'conversation-001',mode:'off'},{id:'session-001',conversationId:'conversation-other',mode:'watch'},{id:'session-001',conversationId:'conversation-001',mode:'watch',registrationKey:'new-grant'}]){
    const f=controlFixture({readProgress:async(request,{setSession})=>{setSession(fresh);return {...request,entries:[{text:'must not send'}]};}});await f.engine.tick([f.command]);assert.equal(f.posts[0].progress,undefined);assert.match(f.posts[0].text,/연결 설정이 바뀌어/);assert.doesNotMatch(JSON.stringify(f.state),/must not send/);
  }
});

test('missing and failed progress reads report their actual operation without claiming a PC connection failure',async()=>{
  for(const [readProgress,expected] of [[async()=>undefined,/진행 기록을 PC에서 찾지 못/],[async()=>{throw Error('SECRET');},/진행 기록을 읽는 중 오류/],[async r=>({...r,turnId:'wrong-turn',entries:[]}),/진행 기록을 PC에서 찾지 못/]]){
    const f=controlFixture({readProgress});await f.engine.tick([f.command]);assert.match(f.posts[0].text,expected);assert.doesNotMatch(f.posts[0].text,/SECRET|PC 연결|작업은 시작/);
  }
});

test('legacy registered conversation completes the real reaction/control round trip without re-pairing',async t=>{
  const f=fixture();t.after(f.close);const pc=await f.pair(),s=await f.session(pc);await f.relay.flush(100);
  f.database.prepare("UPDATE sessions SET registration_key='',mode_revision=0 WHERE id=?").run(s.id);
  await f.device(pc,'completions',{sessionId:s.id,turnId:'turn-legacy-progress',text:'완료했습니다.'});await f.relay.flush(100);
  const m=f.database.prepare("SELECT * FROM deliveries WHERE completion_id=?").get(s.id+':turn-legacy-progress');
  await f.relay.acceptSlackEvent({type:'event_callback',event_id:'Ev-legacy-progress',team_id:'TTEST',event:{type:'reaction_added',user:'UTEST',item_user:'UBOT',reaction:'mag_right',item:{type:'message',channel:'CTEST',ts:m.slack_ts}}});
  await f.relay.reactions.flush();const [command]=(await f.device(pc,'poll',{controlsVersion:2})).data.controls;assert.equal(command.registration_key,'');
  let state={version:1,jobs:{},watches:{}};
  const engine=new ControlEngine({now:()=>1800000000001,client:{post:async(_,body)=>assert.equal((await f.device(pc,'control',body)).status,200)},readState:async()=>structuredClone(state),saveState:async s=>{state=s;},registrations:async()=>[{id:s.id,conversationId:'conversation-0001',mode:'watch'}],readProgress:async request=>({...request,complete:true,durationMs:65000,entries:[{text:'확인한 공개 진행 기록'}]})});
  await engine.tick([command]);await f.relay.flush(100);
  const reports=f.database.prepare("SELECT text FROM deliveries WHERE kind='progress'").all();assert.equal(reports.length,1);assert.match(reports[0].text,/확인한 공개 진행 기록/);assert.match(reports[0].text,/1분 5초/);assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
});
