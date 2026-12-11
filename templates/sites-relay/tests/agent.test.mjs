import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentEngine } from '../../../skills/notex-install/assets/agent/engine.mjs';
import { RelayClient,validateOrigin } from '../../../skills/notex-install/assets/agent/local.mjs';

function setup(overrides={}) {
 let state={version:1,jobs:{},watches:{}},starts=0;const requests=[];
 const job={id:'job-00000001',session_id:'session-0001',claim_token:'a'.repeat(64),state:'claimed',prompt:'do work'};
 const snapshot={jobs:[job],sessions:[{id:'session-0001',conversation_id:'conversation-01',mode:'watch'}]};
 const engine=new AgentEngine({client:{post:async(path,body)=>{requests.push({path,body});return {ok:true};}},
   readState:async()=>structuredClone(state),saveState:async value=>{state=structuredClone(value);},
   registrations:async()=>[{id:'session-0001',conversationId:'conversation-01',mode:'watch'}],
   readStatus:async()=>({available:true,activity:{working:false}}),
   startTurn:async()=>{starts++;return {result:{turn:{id:'turn-00000001'}}};},readCompletion:async()=>undefined,...overrides});
 return {engine,snapshot,requests,get starts(){return starts;},get state(){return state;},set state(v){state=v;}};
}
test('restarting after a dispatch journal entry never repeats the Codex instruction',async()=>{
 const f=setup();f.state.jobs['job-00000001']={phase:'dispatching',sessionId:'session-0001'};
 await f.engine.tick(f.snapshot);await f.engine.tick(f.snapshot);
 assert.equal(f.starts,0);assert.equal(f.state.jobs['job-00000001'].phase,'uncertain');
 assert.ok(f.requests.every(r=>r.body.state==='uncertain'));
});

test('diagnostics observe actual messages and failures, not idle polls, without gating execution',async()=>{
 const events=[];const f=setup({onMessage:(key,error)=>events.push({key,code:error?.code})});
 await f.engine.tick({...f.snapshot,jobs:[]});assert.equal(events.length,0);
 await f.engine.tick(f.snapshot);await f.engine.tick(f.snapshot);assert.equal(f.starts,1);assert.deepEqual(events,[{key:'job:job-00000001',code:undefined}]);
 const failed=setup({onMessage:(key,error)=>events.push({key,code:error?.code}),startTurn:async()=>{throw Object.assign(Error('private'),{code:'IPC_DISCONNECTED'});}});
 await failed.engine.tick(failed.snapshot);assert.equal(events.at(-1).code,'IPC_DISCONNECTED');
 const completion=setup({onMessage:()=>{throw Error('diagnostic failure');},readCompletion:async()=>({id:'conversation-01',turnId:'turn-00000001',text:'done'})});
 await completion.engine.tick(completion.snapshot);assert.equal(completion.starts,1);assert.equal(completion.requests.filter(r=>r.path.endsWith('completions')).length,1);
});

test('stopping during pre-dispatch checks prevents a new Codex turn',async()=>{
 let stopped=false;
 const f=setup({isStopped:()=>stopped,readStatus:async()=>{stopped=true;return {available:true,activity:{working:false}};}});
 await f.engine.tick(f.snapshot);assert.equal(f.starts,0);
 stopped=false;await f.engine.tick(f.snapshot);assert.equal(f.starts,0);
 assert.equal(f.state.jobs['job-00000001'].phase,'uncertain');
});
test('an accepted turn resumes completion recovery after restart without another IPC write',async()=>{
 const f=setup({readCompletion:async()=>({id:'conversation-01',turnId:'turn-00000001',text:'done'})});
 f.state.jobs['job-00000001']={phase:'running',sessionId:'session-0001',turnId:'turn-00000001'};
 f.snapshot.jobs[0].state='running';await f.engine.tick(f.snapshot);
 assert.equal(f.starts,0);assert.equal(f.requests.filter(r=>r.path.endsWith('completions')).length,1);
 assert.equal(f.state.jobs['job-00000001'].phase,'completed');
});

test('both job and desktop completions preserve working directory and exact registration for attachments',async()=>{
 for(const desktop of [false,true]){
  const sent=[];const completion={id:'conversation-01',turnId:'turn-00000001',text:'[file](result.png)',cwd:'C:/work'};
  const f=setup({sendCompletion:async request=>{sent.push(request);},readCompletion:async()=>completion,readStatus:async()=>({available:true,activity:{working:desktop,turnId:completion.turnId}})});
  f.snapshot.sessions[0].registration_key='grant-test';
  if(desktop)f.snapshot.jobs=[];else{f.state.jobs['job-00000001']={phase:'running',sessionId:'session-0001',turnId:completion.turnId};f.snapshot.jobs[0].state='running';}
  await f.engine.tick(f.snapshot);assert.equal(sent.length,1);assert.equal(sent[0].completion.cwd,'C:/work');assert.equal(sent[0].registration.registrationKey,'grant-test');assert.equal(sent[0].payload.sessionId,'session-0001');assert.equal(Boolean(sent[0].payload.jobId),!desktop);
 }
});
test('busy and unavailable Codex conversations do not start new work',async()=>{
 for(const status of [{available:true,activity:{working:true}},{available:false}]){
  const f=setup({readStatus:async()=>status});await f.engine.tick(f.snapshot);assert.equal(f.starts,0);assert.equal(f.state.jobs['job-00000001'].phase,'failed');
 }
});
test('cloud session targets must match the locally registered conversation',async()=>{
 const f=setup();f.snapshot.sessions[0].conversation_id='conversation-evil';await f.engine.tick(f.snapshot);
 assert.equal(f.starts,0);assert.equal(f.requests[0].body.error,'session_not_locally_registered');
});
test('a missing journal fails closed and cannot be silently regenerated',async()=>{
 const f=setup({readState:async()=>undefined});await assert.rejects(f.engine.tick(f.snapshot),/journal missing/);assert.equal(f.starts,0);
});
test('network failure after IPC acceptance retains the turn ID for later recovery',async()=>{
 let requests=0;
 const f=setup({client:{post:async()=>{if(++requests===2)throw new Error('network loss');return {ok:true};}}});
 await assert.rejects(f.engine.tick(f.snapshot),/network loss/);
 assert.equal(f.starts,1);assert.equal(f.state.jobs['job-00000001'].turnId,'turn-00000001');
 f.snapshot.jobs[0].state='running';await f.engine.tick(f.snapshot);assert.equal(f.starts,1);
});
test('an ambiguous IPC error is persisted and never retried',async()=>{
 let calls=0;const f=setup({startTurn:async()=>{calls++;const e=new Error('lost');e.code='IPC_DISCONNECTED';e.outcomeUnknown=true;throw e;}});
 await f.engine.tick(f.snapshot);await f.engine.tick(f.snapshot);assert.equal(calls,1);assert.equal(f.state.jobs['job-00000001'].phase,'uncertain');
});
test('unrelated completions cannot satisfy an accepted request',async()=>{
 const f=setup({readCompletion:async()=>({id:'conversation-other',turnId:'turn-00000001',text:'not ours'})});await f.engine.tick(f.snapshot);
 assert.equal(f.requests.filter(r=>r.path.endsWith('completions')).length,0);
});
test('desktop notifications are pinned to observed turns and never sweep past history',async()=>{
 const f=setup({readStatus:async()=>({available:true,activity:{working:true,turnId:'turn-desktop-01'}}),
   readCompletion:async request=>({...request,text:'desktop result',inputMessages:['request']})});
 f.snapshot.jobs=[];await f.engine.tick(f.snapshot);await f.engine.tick(f.snapshot);
 assert.equal(f.requests.filter(r=>r.path.endsWith('completions')).length,1);assert.equal(f.starts,0);
});
test('device client sends credentials only to the configured HTTPS origin and never follows redirects',async()=>{
 for(const origin of ['http://relay.test','https://user:password@relay.test','https://relay.test/api','https://relay.test/?token=x']) assert.throws(()=>validateOrigin(origin));
 let options;const client=new RelayClient({origin:'https://relay.test',token:'secret',siteAccessToken:'site-secret',fetch:async(url,args)=>{assert.equal(url,'https://relay.test/api/relay/device/poll');options=args;return Response.json({ok:true});}});
 await client.post('/api/relay/device/poll',{});assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer secret');
 await assert.rejects(client.post('https://evil.test',{}));
});

test('engine reports active work and pending desktop results so idle polling cannot delay completion recovery',async()=>{
 const f=setup();assert.equal((await f.engine.tick(f.snapshot)).active,true);
 const desktop=setup();desktop.snapshot.jobs=[];
 assert.equal((await desktop.engine.tick(desktop.snapshot)).active,false);
 desktop.state.watches['session-0001:turn-desktop-01']={sessionId:'session-0001',conversationId:'conversation-01',turnId:'turn-desktop-01'};
 assert.equal((await desktop.engine.tick(desktop.snapshot)).active,true);
 desktop.engine.readCompletion=async request=>({...request,text:'done'});
 assert.equal((await desktop.engine.tick(desktop.snapshot)).active,true);
 assert.equal((await desktop.engine.tick(desktop.snapshot)).active,false);
});

test('uncertain jobs awaiting manual review do not keep an otherwise idle agent in fast polling',async()=>{
 const f=setup();f.snapshot.jobs[0].state='uncertain';
 assert.equal((await f.engine.tick(f.snapshot)).active,false);assert.equal(f.starts,0);
});
