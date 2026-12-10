import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {ControlEngine} from './work-pc/controls.mjs';
import {parseCommand} from '../relay/commands.mjs';
import {ReceiverEngine} from '../receiver/engine.mjs';
import {Inbox} from '../receiver/journal.mjs';

async function setup(t){const f=fixture();t.after(f.close);const a=await f.pair('PC A'),b=await f.pair('PC B'),s=await f.session(a);await f.relay.flush();return {...f,a,b,s};}
test('management and unknown slash mentions never enter the coding job queue',async t=>{
 const f=await setup(t);
 for(const [n,command]of ['/status','/model','/models','/model sol high','/unknown'].entries())await f.event(f.s,'Ev-control-'+n,{text:'<@UBOT> '+command});
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM controls').get().n,5);
 await f.event(f.s,'Ev-control-0',{text:'<@UBOT> /status'});assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM controls').get().n,5);
 assert.equal((await f.device(f.b,'poll',{controlsVersion:1})).data.controls.length,0);
 assert.equal((await f.device(f.a,'poll')).data.controls.length,0,'older agents cannot claim commands');
 assert.equal((await f.device(f.a,'poll',{controlsVersion:1})).data.controls.length,4);
});
test('only the claimed PC can finish a command; response loss cannot duplicate its private result',async t=>{
 const f=await setup(t);await f.event(f.s,'Ev-status',{text:'<@UBOT> /status'});
 const c=(await f.device(f.a,'poll',{controlsVersion:1})).data.controls[0];
 assert.equal((await f.device(f.a,'control',{text:'missing fields'})).status,403);
 assert.equal((await f.device(f.b,'control',{id:c.id,claimToken:c.claim_token,text:'wrong'})).status,403);
 assert.equal((await f.device(f.a,'control',{id:c.id,claimToken:'wrong',text:'wrong'})).status,403);
 for(let n=0;n<2;n++)assert.equal((await f.device(f.a,'control',{id:c.id,claimToken:c.claim_token,text:'status <private>'})).status,200);
 await f.relay.flush();await f.relay.flush();
 const replies=f.messages.filter(m=>m.user);assert.equal(replies.length,1);assert.equal(replies[0].user,'UTEST');assert.equal(replies[0].thread_ts,f.database.prepare('SELECT root_ts FROM sessions').get().root_ts);assert.equal(replies[0].text,'status &lt;private&gt;');
});
test('expired and revoked commands cannot update a conversation or send a result',async t=>{
 const f=await setup(t);await f.event(f.s,'Ev-expire',{text:'<@UBOT> /model sol high'});
 const c=(await f.device(f.a,'poll',{controlsVersion:1})).data.controls[0];f.advance(600001);
 assert.equal((await f.device(f.a,'control',{id:c.id,claimToken:c.claim_token,text:'too late'})).status,403);await f.relay.flush();
 assert.equal((await f.device(f.a,'poll',{controlsVersion:1})).data.controls.length,0);assert.equal(f.database.prepare('SELECT state FROM controls').get().state,'expired');
 await f.event(f.s,'Ev-revoke',{text:'<@UBOT> /status'});await f.admin('revoke',{id:f.a.id});const before=f.messages.length;await f.relay.flush();assert.equal(f.messages.length,before);
});
test('channel commands select only a unique conversation in their authorized channel',async t=>{
 const f=await setup(t);await f.session(f.b,'conversation-0002');await f.relay.flush();
 const payload={type:'notex_command',event_id:'command-one',team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex-relay',text:'status conversation-0001'};
 assert.equal((await f.relay.acceptCommand({...payload,user_id:'UOTHER'})).status,403);
 assert.equal((await f.relay.acceptCommand({...payload,channel_id:'COTHER'})).status,403);
 assert.equal((await f.relay.acceptCommand(payload)).status,200);
 assert.equal((await f.device(f.a,'poll',{controlsVersion:1})).data.controls.length,1);
 await f.relay.acceptCommand({...payload,event_id:'command-ambiguous',text:'model conversation'});
 const ambiguous=f.database.prepare("SELECT * FROM controls WHERE event_id='command-ambiguous'").get();assert.equal(ambiguous.device_id,null);assert.match(ambiguous.result_text,/선택/);
});
test('Socket slash commands persist only sanitized values before ACK and reuse the envelope ID',()=>{
 const inbox=new Inbox(':memory:');try{
 const engine=new ReceiverEngine({inbox,client:{}});engine.snapshot={policy:{teamId:'TTEST',ownerUserId:'UTEST',channelId:'CTEST',botUserId:'UBOT',command:'/notex-relay'},statusText:'online'};
 const e={type:'slash_commands',envelope_id:'envelope-command-1',accepts_response_payload:true,payload:{team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex-relay',text:'model conversation-0001 sol high',response_url:'private-callback',token:'private-credential'}};
 assert.match(engine.receive(e).text,/접수/);engine.receive(e);assert.equal(inbox.stats().pending,1);assert.equal(JSON.stringify(inbox.next()).includes('private'),false);
 }finally{inbox.close();}
});
test('model preferences and cached command results survive restart without starting a turn',async t=>{
 const f=await setup(t);let state={version:1,jobs:{},watches:{}},reads=0;
 const registrations=async()=>[{id:f.s.id,conversationId:'conversation-0001',title:'Test',mode:'watch'}];
 const options={client:{post:async(path,body)=>{const r=await f.device(f.a,path.split('/').at(-1),body);assert.equal(r.status,200);return r.data;}},readState:async()=>structuredClone(state),saveState:async s=>state=structuredClone(s),registrations,now:()=>1800000000000,
 inspect:async()=>{reads++;return {state:{latestModel:'test-sol',latestReasoningEffort:'medium',threadRuntimeStatus:{type:'active'}},models:[{model:'test-sol',efforts:['medium','high'],defaultEffort:'medium'}]};}};
 await f.event(f.s,'Ev-model-set',{text:'<@UBOT> /model sol high'});
 const snapshot=(await f.device(f.a,'poll',{controlsVersion:1})).data;
 await new ControlEngine(options).tick(snapshot.controls);await new ControlEngine(options).tick(snapshot.controls);
 assert.equal(reads,1);assert.deepEqual(state.modelOverrides['conversation-0001'],{model:'test-sol',effort:'high'});assert.equal(Object.keys(state.jobs).length,0);
 await f.event(f.s,'Ev-model-clear',{text:'<@UBOT> /model default'});await new ControlEngine(options).tick((await f.device(f.a,'poll',{controlsVersion:1})).data.controls);assert.equal(state.modelOverrides['conversation-0001'],undefined);
});
test('invalid models, efforts and unregistered sessions cannot change a preference',async()=>{
 let state={version:1,jobs:{},watches:{}},replies=[];
 const engine=new ControlEngine({client:{post:async(p,b)=>replies.push(b.text)},readState:async()=>structuredClone(state),saveState:async s=>state=structuredClone(s),registrations:async()=>[{id:'session-001',conversationId:'conversation-001',mode:'watch'}],inspect:async()=>({state:{},models:[{model:'test-sol',efforts:['high'],defaultEffort:'high'}]})});
 for(const [n,args]of [['missing'],['test-sol','bad']].entries())await engine.tick([{id:'command-00'+n,conversation_id:'conversation-001',session_id:'session-001',kind:'model',args:JSON.stringify(args),expires_at:Date.now()+60000}]);
 await engine.tick([{id:'command-002',conversation_id:'conversation-001',session_id:'different-session',kind:'model',args:'["test-sol"]',expires_at:Date.now()+60000}]);
 assert.deepEqual(state.modelOverrides,{});assert.equal(replies.length,3);
 assert.equal(parseCommand('ordinary request'),null);assert.equal(parseCommand('/model a b c').kind,'help');
});
