import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {ActivityReporter} from './work-pc/activity.mjs';
import {AgentEngine} from './work-pc/engine.mjs';
import {formatProgressStatus} from './work-pc/progress.mjs';

async function setup(t,mode='watch'){
 const f=fixture();t.after(f.close);const pc=await f.pair(),session=await f.session(pc,'conversation-0001',mode);await f.relay.flush();
 const statuses=[],post=f.relay.fetch;
 f.relay.fetch=async(url,options)=>{if(url.endsWith('assistant.threads.setStatus')){statuses.push(JSON.parse(options.body));return Response.json({ok:true});}return post(url,options);};
 const report=(sequence,overrides={})=>f.device(pc,'activity',{sequence,items:[{sessionId:session.id,registrationKey:session.registrationKey,turnId:'turn-activity-01',source:'auto',status:'작업 중 · 10초',...overrides}]});
 return {...f,pc,session,statuses,report};
}
test('activity is a replaceable thread indicator, separate from message delivery and duplicate polls',async t=>{
 const f=await setup(t);assert.equal((await f.report(1)).status,200);await f.relay.activities.flush();
 assert.equal(f.statuses.length,1);assert.deepEqual(f.statuses[0].loading_messages,[f.statuses[0].status]);assert.ok(f.statuses[0].thread_ts);assert.equal(f.statuses[0].channel_id,'CTEST');
 await f.report(1);await f.relay.activities.flush();assert.equal(f.statuses.length,1);
 await f.report(2,{status:'입력 또는 승인 대기 · 20초'});await f.relay.activities.flush();assert.equal(f.statuses.length,2);
 assert.equal(f.messages.length,1);assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
});
test('clear, completion, revocation and expired PC observations remove the indicator',async t=>{
 for(const reason of ['clear','completion','revoke','expiry']){
  const f=await setup(t);await f.report(1);await f.relay.activities.flush();
  if(reason==='clear'){await f.report(3,{status:''});await f.report(2,{status:'stale update'});}
  if(reason==='completion')await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-activity-01',text:'done'});
  if(reason==='revoke')await f.admin('revoke',{id:f.pc.id});
  if(reason==='expiry')f.advance(45001);
  await f.relay.activities.flush();assert.equal(f.statuses.at(-1).status,'',reason);assert.equal(f.statuses.at(-1).loading_messages,undefined);
  const before=f.statuses.length;await f.relay.activities.flush();assert.equal(f.statuses.length,before);
 }
});
test('re-registering invalidates old observations and mute still permits an owned Slack job',async t=>{
 const f=await setup(t);await f.report(1);await f.relay.activities.flush();
 const muted=(await f.device(f.pc,'sessions',{conversationId:'conversation-0001',title:'Test',mode:'mute'})).data;
 await f.report(2);await f.relay.activities.flush();assert.equal(f.statuses.at(-1).status,'');
 await f.report(3,{registrationKey:muted.registrationKey});await f.relay.activities.flush();assert.equal(f.statuses.length,2);
 await f.event(f.session);const job=(await f.device(f.pc,'poll')).data.jobs[0];
 await f.device(f.pc,'job',{id:job.id,claimToken:job.claim_token,state:'running',turnId:'turn-activity-01'});
 await f.report(4,{registrationKey:muted.registrationKey,source:'job',jobId:job.id,claimToken:job.claim_token});await f.relay.activities.flush();assert.notEqual(f.statuses.at(-1).status,'');
 await f.admin('resolve-job',{id:job.id,confirmedStopped:true});await f.relay.activities.flush();assert.equal(f.statuses.at(-1).status,'');
});
test('a one-time display and completion are pinned to their first exact turn',async t=>{
 const f=await setup(t,'once');await f.report(1);await f.relay.activities.flush();
 await f.report(2,{turnId:'turn-different-02',status:'unrelated'});await f.relay.activities.flush();assert.equal(f.statuses.length,1);
 const wrong=await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-different-02',text:'wrong'});assert.equal(wrong.data.suppressed,true);
 assert.equal(f.database.prepare('SELECT mode FROM sessions').get().mode,'once');
 await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-activity-01',text:'right'});await f.relay.activities.flush();assert.equal(f.statuses.at(-1).status,'');
});
test('another PC, invalid status and a foreign job cannot publish activity',async t=>{
 const f=await setup(t),other=await f.pair();
 assert.equal((await f.device(other,'activity',{sequence:1,items:[{sessionId:f.session.id,registrationKey:f.session.registrationKey,status:''}]})).status,403);
 for(const status of ['x'.repeat(51),'bad\ntext','\uD800','&'.repeat(11)])assert.equal((await f.report(1,{status})).status,403);
 assert.equal((await f.report(1,{source:'job',jobId:'foreign-job-001',claimToken:'bad'})).status,403);
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM activities').get().n,0);
});
test('rate limits retry only the latest desired status and status failures never block completion reports',async t=>{
 const f=await setup(t);await f.report(1);const send=f.relay.fetch;let attempts=0;
 f.relay.fetch=async(url,options)=>{if(url.endsWith('setStatus')){attempts++;return new Response('',{status:429,headers:{'retry-after':'2'}});}return send(url,options);};
 await f.relay.activities.flush();assert.equal(attempts,1);await f.report(2,{status:'newest'});await f.relay.activities.flush();assert.equal(attempts,1);
 f.advance(2001);f.relay.fetch=send;await f.relay.activities.flush();assert.equal(f.statuses.at(-1).status,'newest');
 f.relay.fetch=async(url,options)=>{if(url.endsWith('setStatus'))throw new Error('test timeout');return send(url,options);};
 await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-activity-01',text:'final report'});await f.relay.flush();
 assert.match(f.messages.at(-1).text,/final report/);assert.equal(f.database.prepare('SELECT error FROM activities').get().error,'status_unconfirmed');
});
test('an in-flight status serializes concurrent flushes and is followed by the latest clear',async t=>{
 const f=await setup(t);await f.report(1);let release,arrive;const gate=new Promise(r=>release=r),started=new Promise(r=>arrive=r),send=f.relay.fetch;
 f.relay.fetch=async(...args)=>{arrive();await gate;return send(...args);};
 const running=f.relay.activities.flush(1);await started;await f.report(2,{status:''});await f.relay.activities.flush(1);assert.equal(f.statuses.length,0);
 release();await running;f.relay.fetch=send;await f.relay.activities.flush();assert.deepEqual(f.statuses.map(s=>s.status),['작업 중 · 10초','']);
});

function reporterFixture(){
 let state={version:1,jobs:{},watches:{}},now=1800000000000,current={known:true,working:true,turnId:'turn-activity-01'},local=[{id:'session-001',conversationId:'conversation-001',mode:'watch',registrationKey:'grant-001'}];
 const snapshot={jobs:[],sessions:[{id:'session-001',conversation_id:'conversation-001',mode:'watch',registration_key:'grant-001'}]},posts=[];
 const options={readState:async()=>structuredClone(state),saveState:async s=>state=structuredClone(s),registrations:async()=>structuredClone(local),current:()=>current,now:()=>now,client:{post:async(p,b)=>posts.push(b)},readProgress:async()=>({id:'conversation-001',turnId:'turn-activity-01',startedAt:new Date(now-20000).toISOString(),entries:[{text:'공개 진행 메시지'}]})};
 return {snapshot,posts,options,get state(){return state;},set state(v){state=v;},set local(v){local=v;},set current(v){current=v;},advance:ms=>now+=ms};
}
test('the PC sends only a bounded public summary, waits and clears on loss of local state',async()=>{
 const f=reporterFixture(),reporter=new ActivityReporter(f.options);await reporter.tick(f.snapshot);
 assert.match(f.posts[0].items[0].status,/20초 · 공개 진행 메시지/);assert.equal(f.posts[0].items[0].observedStartedAt,undefined);
 f.current={known:true,working:true,turnId:'turn-activity-01',waiting:true};await reporter.tick(f.snapshot);assert.match(f.posts.at(-1).items[0].status,/입력 또는 승인 대기/);
 f.current={known:false,working:false};await reporter.tick(f.snapshot);assert.equal(f.posts.at(-1).items[0].status,'');
 const before=f.posts.length;await reporter.tick(f.snapshot);assert.equal(f.posts.length,before);
});
test('progress from another turn, completed turns and a local mute during reading are not displayed',async()=>{
 const f=reporterFixture();f.options.readProgress=async()=>({id:'conversation-001',turnId:'other-turn-001',entries:[{text:'DO_NOT_FORWARD'}]});
 await new ActivityReporter(f.options).tick(f.snapshot);assert.doesNotMatch(JSON.stringify(f.posts),/DO_NOT_FORWARD/);
 f.options.readProgress=async()=>{f.local=[{id:'session-001',conversationId:'conversation-001',mode:'mute',registrationKey:'grant-001'}];return {id:'conversation-001',turnId:'turn-activity-01',entries:[{text:'stale'}]};};
 await new ActivityReporter(f.options).tick(f.snapshot);assert.equal(f.posts.at(-1).items[0].status,'');
 const g=reporterFixture();g.options.readProgress=async()=>({id:'conversation-001',turnId:'turn-activity-01',complete:true,entries:[{text:'finished'}]});await new ActivityReporter(g.options).tick(g.snapshot);assert.equal(g.posts.length,0);
});
test('uncertain status delivery retains a monotonic sequence across restart, including clears',async()=>{
 const f=reporterFixture();await new ActivityReporter(f.options).tick(f.snapshot);f.current={known:true,working:false};
 f.options.client.post=async()=>{throw new Error('test disconnect');};await assert.rejects(new ActivityReporter(f.options).tick(f.snapshot));const failedSequence=f.state.activitySequence;
 f.options.client.post=async(p,b)=>f.posts.push(b);await new ActivityReporter(f.options).tick(f.snapshot);
 assert.equal(f.posts.at(-1).items[0].status,'');assert.ok(f.posts.at(-1).sequence>failedSequence);
});
test('one-time claims survive restart without moving display or completion watches to a subsequent turn',async()=>{
 const f=reporterFixture();f.snapshot.sessions[0].mode='once';f.local=[{id:'session-001',conversationId:'conversation-001',mode:'once'}];
 const engineOptions={...f.options,startTurn:async()=>{throw new Error('No work expected');},readCompletion:async()=>undefined,readStatus:async()=>({available:true,activity:{known:true,working:true,turnId:'turn-activity-01'}})};
 await new AgentEngine(engineOptions).tick(f.snapshot);assert.equal(f.state.onceClaims['session-001:grant-001'],'turn-activity-01');
 engineOptions.readStatus=async()=>({available:true,activity:{known:true,working:true,turnId:'turn-later-002'}});await new AgentEngine(engineOptions).tick(f.snapshot);
 assert.equal(f.state.watches['session-001:turn-later-002'],undefined);
 f.current={known:true,working:true,turnId:'turn-later-002'};await new ActivityReporter(f.options).tick(f.snapshot);assert.equal(f.posts.length,0);
});
test('disabling activity clears a prior indicator without changing notification registrations',async()=>{
 const f=reporterFixture();await new ActivityReporter(f.options).tick(f.snapshot);await new ActivityReporter({...f.options,enabled:false}).tick(f.snapshot);
 assert.equal(f.posts.at(-1).items[0].status,'');assert.equal(f.snapshot.sessions[0].mode,'watch');
});
test('a muted PC reports only its accepted Slack turn and keeps claim credentials out of the journal',async()=>{
 const f=reporterFixture();f.snapshot.sessions[0].mode='mute';f.local=[{id:'session-001',conversationId:'conversation-001',mode:'mute',registrationKey:'grant-001'}];
 await new ActivityReporter(f.options).tick(f.snapshot);assert.equal(f.posts.length,0);
 f.snapshot.jobs=[{id:'job-activity-001',session_id:'session-001',state:'claimed',claim_token:'test-claim'}];
 f.state={version:1,jobs:{'job-activity-001':{phase:'running',sessionId:'session-001',turnId:'turn-activity-01'}},watches:{}};
 await new ActivityReporter(f.options).tick(f.snapshot);assert.equal(f.posts[0].items[0].source,'job');assert.equal(f.posts[0].items[0].claimToken,'test-claim');
 assert.doesNotMatch(JSON.stringify(f.state),/test-claim/);
 f.current={known:true,working:true,turnId:'unrelated-turn-01'};await new ActivityReporter(f.options).tick(f.snapshot);assert.equal(f.posts.at(-1).items[0].status,'');
});
test('summary formatting excludes non-public fields and bounds escaped text without splitting emoji',()=>{
 const text=formatProgressStatus({startedAt:'2026-01-01T00:00:00Z',entries:[{text:'**공개** 👨‍👩‍👧‍👦 & <값> '.repeat(10)}],reasoning:'SECRET_REASONING',toolOutput:'SECRET_OUTPUT',text:'FINAL_ANSWER'}, {now:Date.parse('2026-01-01T00:02:10Z')});
 assert.match(text,/2분 10초 · 공개/);assert.doesNotMatch(text,/SECRET|FINAL/);assert.ok(text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').length<=50);assert.equal(text.isWellFormed(),true);
});
