import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {ControlEngine} from './work-pc/controls.mjs';
import {parseCommand} from '../relay/commands.mjs';
import {ReceiverEngine} from '../receiver/engine.mjs';
import {Inbox} from '../receiver/journal.mjs';
import {signSlack} from '../relay/security.mjs';

const removed=['status','pcs','status conversation-0001','model conversation-0001 sol high','models conversation-0001',...['watch','once','mute','off'].map(mode=>mode+' conversation-0001'),'unlock conversation-0001 confirm','list extra','/list'];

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
test('channel list stays in its authorized channel and old receiver controls cannot mutate a conversation',async t=>{
 const f=await setup(t);await f.session(f.b,'conversation-0002');await f.relay.flush();
 f.database.prepare('UPDATE sessions SET channel_id=? WHERE conversation_id=?').run('COTHER','conversation-0002');
 const before=f.database.prepare('SELECT mode,registration_key,mode_revision FROM sessions WHERE id=?').get(f.s.id);
 const payload={type:'notex_command',event_id:'command-one',team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex',text:'list'};
 assert.equal((await f.relay.acceptCommand({...payload,user_id:'UOTHER'})).status,403);
 assert.equal((await f.relay.acceptCommand({...payload,channel_id:'CNO'})).status,403);
 assert.equal((await f.relay.acceptCommand(payload)).status,200);
 await f.relay.acceptCommand(payload);
 const list=f.database.prepare("SELECT * FROM controls WHERE event_id='command-one'").get();assert.equal(list.kind,'list');assert.match(list.result_text,/conversation-0001/);assert.doesNotMatch(list.result_text,/conversation-0002/);
 for(const [i,text] of removed.entries()){
  assert.equal((await f.relay.acceptCommand({...payload,event_id:'command-retired-'+i,text})).status,200);
  const row=f.database.prepare('SELECT * FROM controls WHERE event_id=?').get('command-retired-'+i);
  assert.equal(row.kind,'help');assert.equal(row.device_id,null);assert.equal(row.state,'completed');assert.match(row.result_text,/스레드/);assert.doesNotMatch(row.result_text,/대화 ID/);
 }
 assert.equal((await f.device(f.a,'poll',{controlsVersion:1})).data.controls.length,0);
 assert.equal(f.database.prepare('SELECT COUNT(*) n FROM jobs').get().n,0);
 assert.deepEqual(f.database.prepare('SELECT mode,registration_key,mode_revision FROM sessions WHERE id=?').get(f.s.id),before);
 assert.equal(f.database.prepare("SELECT COUNT(*) n FROM controls WHERE event_id='command-one'").get().n,1);
});
test('Socket slash commands persist only sanitized values before ACK and reuse the envelope ID',()=>{
 const inbox=new Inbox(':memory:');try{
 const engine=new ReceiverEngine({inbox,client:{}});engine.snapshot={policy:{teamId:'TTEST',ownerUserId:'UTEST',channelId:'CTEST',botUserId:'UBOT',command:'/notex'},statusText:'online'};
 const e={type:'slash_commands',envelope_id:'envelope-command-1',accepts_response_payload:true,payload:{team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex',text:'list',response_url:'private-callback',token:'private-credential'}};
 assert.match(engine.receive(e).text,/접수/);engine.receive(e);assert.equal(inbox.stats().pending,1);assert.equal(JSON.stringify(inbox.next()).includes('private'),false);
 }finally{inbox.close();}
});

test('Socket receiver answers retired channel commands with guidance without queuing them',()=>{
 const inbox=new Inbox(':memory:');try{
  const engine=new ReceiverEngine({inbox,client:{},now:()=>1});engine.snapshot={policy:{teamId:'TTEST',ownerUserId:'UTEST',channelId:'CTEST',botUserId:'UBOT',command:'/custom-notex'},statusText:'online'};
  const e={type:'slash_commands',envelope_id:'envelope-command-1',accepts_response_payload:true,payload:{team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/custom-notex',text:''}};
  assert.equal(engine.receive(e).text,'online');
  for(const text of removed){const r=engine.receive({...e,payload:{...e.payload,text}});assert.equal(r.response_type,'ephemeral');assert.match(r.text,/\/custom-notex list/);assert.match(r.text,/스레드/);}
  assert.equal(inbox.stats().pending,0);
  assert.match(engine.receive({...e,payload:{...e.payload,command:'/notex'}}).text,/등록된 Notex 명령/);
 }finally{inbox.close();}
});

test('signed HTTP channel commands support only PC overview and list while retaining authorization',async t=>{
 const f=await setup(t),call=async(text,extra={})=>{
  const body=new URLSearchParams({team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex',text,...extra}).toString(),timestamp='1800000000';
  return f.relay.handle(new Request('https://relay.test/slack/commands',{method:'POST',body,headers:{'x-slack-request-timestamp':timestamp,'x-slack-signature':await signSlack(f.env.SLACK_SIGNING_SECRET,timestamp,body)}}));
 };
 assert.match((await (await call('')).json()).text,/PC A/);
 for(const text of removed)assert.match((await (await call(text)).json()).text,/스레드/);
 assert.equal(f.database.prepare('SELECT COUNT(*) n FROM controls').get().n,0);
 assert.match((await (await call('list',{user_id:'UOTHER'})).json()).text,/접근 권한/);
 assert.equal((await call('list',{command:'/notex-relay'})).status,400);
 assert.match((await (await call('list')).json()).text,/목록 조회/);
 assert.equal(f.database.prepare('SELECT kind FROM controls').get().kind,'list');
 assert.equal((await f.device(f.a,'poll',{controlsVersion:1})).data.controls.length,0);
 assert.equal(f.database.prepare('SELECT COUNT(*) n FROM jobs').get().n,0);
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
