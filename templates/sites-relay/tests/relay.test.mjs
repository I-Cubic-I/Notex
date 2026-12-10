import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './harness.mjs';
import { signSlack } from '../relay/security.mjs';
import { AgentEngine } from './work-pc/engine.mjs';
import { AdaptivePolling } from './work-pc/polling.mjs';

test('owner identity and same-origin checks protect pairing and dashboard data',async t=>{
 const f=fixture();t.after(f.close);
 assert.equal((await f.request('/api/relay/admin/snapshot')).status,403);
 assert.equal((await f.request('/api/relay/admin/pair',{name:'PC'},{'oai-authenticated-user-id':'owner-site-id'})).status,403);
 assert.equal((await f.request('/api/relay/admin/pair',{name:'PC'},{'oai-authenticated-user-id':'intruder',origin:'https://relay.test'})).status,403);
 assert.equal((await f.admin('snapshot')).status,200);
});

test('email admin fallback requires an authenticated identity and yields to a configured user ID',async t=>{
 const f=fixture();t.after(f.close);delete f.env.NOTEX_ADMIN_USER_ID;f.env.NOTEX_ADMIN_EMAIL='owner@example.test';
 const headers={'oai-authenticated-user-email':'Owner@Example.Test'};
 assert.equal((await f.request('/api/relay/admin/snapshot',undefined,headers)).status,403);
 headers['oai-authenticated-user-id']='signed-in-user';
 assert.equal((await f.request('/api/relay/admin/snapshot',undefined,headers)).status,200);
 headers['oai-authenticated-user-email']='other@example.test';
 assert.equal((await f.request('/api/relay/admin/snapshot',undefined,headers)).status,403);
 f.env.NOTEX_ADMIN_USER_ID='owner-site-id';headers['oai-authenticated-user-email']='owner@example.test';
 assert.equal((await f.request('/api/relay/admin/snapshot',undefined,headers)).status,403);
});
test('pairing codes expire, are single use, and neither code nor device token is stored in plaintext',async t=>{
 const f=fixture();t.after(f.close);const p=(await f.admin('pair',{name:'Home PC'})).data;
 const [first,second]=await Promise.all([f.request('/api/relay/device/enroll',{code:p.code}),f.request('/api/relay/device/enroll',{code:p.code})]);
 assert.deepEqual([first.status,second.status].sort(),[201,401]);
 const d=first.status===201?first.data:second.data;const row=f.database.prepare('SELECT * FROM devices WHERE id=?').get(d.id);
 assert.notEqual(row.token_hash,d.token);assert.equal(row.pairing_hash,null);
 const expired=(await f.admin('pair',{name:'Expired'})).data;f.advance(601000);
 assert.equal((await f.request('/api/relay/device/enroll',{code:expired.code})).status,401);
});
test('Slack signature verifies the exact raw body and rejects replay outside five minutes',async t=>{
 const f=fixture();t.after(f.close);const body=JSON.stringify({type:'url_verification',challenge:'probe'}),ts='1800000000';
 const sig=await signSlack(f.env.SLACK_SIGNING_SECRET,ts,body);
 const req=(text=body)=>new Request('https://relay.test/slack/events',{method:'POST',body:text,headers:{'x-slack-signature':sig,'x-slack-request-timestamp':ts}});
 assert.equal((await f.relay.handle(req())).status,200);assert.equal((await f.relay.handle(req(body+' '))).status,401);
 f.advance(301000);assert.equal((await f.relay.handle(req())).status,401);
});
test('signed Slack event routes to exactly one of two PCs; original conversation produces the threaded reply',async t=>{
 const f=fixture();t.after(f.close);const a=await f.pair('Home'),b=await f.pair('Laptop');const sa=await f.session(a),sb=await f.session(b,'conversation-0002');
 await f.relay.flush();assert.equal(f.messages.length,2);
 await f.event(sa);await f.event(sa);assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);
 const snap=(await f.device(a,'poll')).data;assert.equal((await f.device(b,'poll')).data.jobs.length,0);
 assert.equal(snap.jobs.length,1);
 let state={version:1,jobs:{},watches:{}},calls=0;
 const engine=new AgentEngine({client:{post:async(path,body)=>{const r=await f.device(a,path.split('/').at(-1),body);assert.equal(r.status,200,JSON.stringify(r.data));return r.data;}},
   readState:async()=>structuredClone(state),saveState:async value=>{state=structuredClone(value);},
   registrations:async()=>[{id:sa.id,conversationId:'conversation-0001',mode:'watch'}],
   readStatus:async()=>({available:true,activity:{known:true,working:false}}),
   startTurn:async req=>{assert.equal(req.conversationId,'conversation-0001');assert.equal(req.text,'fix the bug');calls++;return {result:{turn:{id:'turn-00000001'}}};},
   readCompletion:async()=>({id:'conversation-0001',turnId:'turn-00000001',text:'Fixed <unsafe> & verified.'})});
 await engine.tick(snap);await engine.tick((await f.device(a,'poll')).data);await f.relay.flush();
 assert.equal(calls,1);assert.equal(f.messages.length,3);assert.equal(f.messages[2].thread_ts,f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(sa.id).root_ts);
 assert.match(f.messages[2].text,/&lt;unsafe&gt; &amp;/);assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'completed');
 assert.ok(sb.id);
});
test('another PC cannot update or complete a claimed job',async t=>{
 const f=fixture();t.after(f.close);const a=await f.pair(),b=await f.pair();const s=await f.session(a);await f.relay.flush();await f.event(s);
 const j=(await f.device(a,'poll')).data.jobs[0];
 assert.equal((await f.device(b,'job',{id:j.id,claimToken:j.claim_token,state:'running'})).status,403);
 assert.equal((await f.device(b,'completions',{sessionId:s.id,turnId:'turn-00000001',text:'evil'})).status,403);
});
test('workspace, owner, channel, and bot-event restrictions are enforced',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();
 for(const [i,extra]of[{user:'UOTHER'},{channel:'COTHER'},{bot_id:'BOTHER'},{subtype:'bot_message'},{thread_ts:'999.000001'}].entries())await f.event(s,'Ev-ignored-'+i,extra);
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
});
test('busy requests remain rejected after redelivery even when the previous job finishes',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();await f.event(s,'Ev-first');await f.event(s,'Ev-busy');
 const j=(await f.device(d,'poll')).data.jobs[0];await f.admin('resolve-job',{id:j.id,confirmedStopped:true});await f.event(s,'Ev-busy');
 assert.equal((await f.device(d,'poll')).data.jobs.length,0);
 assert.equal(f.database.prepare("SELECT state FROM jobs WHERE event_id='Ev-busy'").get().state,'rejected');
});
test('concurrent poll requests claim a queued job only once',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();await f.event(s);
 await Promise.all([f.device(d,'poll'),f.device(d,'poll')]);
 const a=(await f.device(d,'poll')).data.jobs[0],b=(await f.device(d,'poll')).data.jobs[0];assert.equal(a.claim_token,b.claim_token);
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);
});
test('concurrent one-time completions generate only one report',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d,'conversation-once','once');
 await Promise.all(['turn-once-001','turn-once-002'].map(turnId=>f.device(d,'completions',{sessionId:s.id,turnId,text:'one report'})));
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM completions').get().n,1);
 await f.relay.flush();assert.equal(f.messages.length,2);assert.equal(f.database.prepare('SELECT mode FROM sessions').get().mode,'mute');
});
test('root is delivered before reports even when their timestamps are equal',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);
 await f.device(d,'completions',{sessionId:s.id,turnId:'turn-report-001',text:'result'});await f.relay.flush();
 assert.equal(f.messages.length,2);assert.equal(f.messages[0].thread_ts,undefined);assert.ok(f.messages[1].thread_ts);
});
test('completion retries are idempotent, and wrong turn IDs cannot finish a job',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();await f.event(s);const j=(await f.device(d,'poll')).data.jobs[0];
 await f.device(d,'job',{id:j.id,claimToken:j.claim_token,state:'running',turnId:'turn-correct-01'});
 const data={sessionId:s.id,jobId:j.id,claimToken:j.claim_token,turnId:'turn-wrong-001',text:'answer'};
 assert.equal((await f.device(d,'completions',data)).status,409);data.turnId='turn-correct-01';
 await Promise.all([f.device(d,'completions',data),f.device(d,'completions',data)]);await f.relay.flush();assert.equal(f.messages.length,2);
});
test('muting suppresses desktop reports while explicit Slack replies remain enabled',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d,'conversation-muted','mute');await f.relay.flush();
 assert.equal((await f.device(d,'completions',{sessionId:s.id,turnId:'turn-muted-001',text:'hidden'})).data.suppressed,true);
 await f.event(s);assert.equal((await f.device(d,'poll')).data.jobs.length,1);
});
test('revoking a device disables polling and cancels queued work',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();await f.event(s);await f.admin('revoke',{id:d.id});
 assert.equal((await f.device(d,'poll')).status,401);assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'cancelled');
});

test('pending Slack deliveries keep only their own device polling quickly until sent',async t=>{
 const f=fixture();t.after(f.close);const a=await f.pair('Home'),b=await f.pair('Laptop');const s=await f.session(a);
 assert.equal((await f.device(a,'poll')).data.hasPendingDeliveries,true);
 assert.equal((await f.device(b,'poll')).data.hasPendingDeliveries,false);
 await f.relay.flush();assert.equal((await f.device(a,'poll')).data.hasPendingDeliveries,false);
 await f.device(a,'completions',{sessionId:s.id,turnId:'turn-pending-01',text:'done'});
 assert.equal((await f.device(a,'poll')).data.hasPendingDeliveries,true);
 await f.relay.flush();assert.equal((await f.device(a,'poll')).data.hasPendingDeliveries,false);
});

test('a Slack request received while the PC is idle is claimed at its next poll and restores ten-second polling',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair(),s=await f.session(d);await f.relay.flush();
 let elapsed=0;const polling=new AdaptivePolling({now:()=>elapsed});elapsed=1800000;f.advance(elapsed);
 assert.equal(polling.interval(),60000);
 await f.event(s);f.advance(60000);elapsed+=60000;
 const snap=(await f.device(d,'poll')).data;assert.equal(snap.jobs.length,1);
 assert.equal(polling.interval({active:snap.jobs.some(j=>j.state==='claimed'),serverMinimumMs:snap.pollAfterMs}),10000);
});

test('signed Slack status reports idle PCs online through the sixty-second interval and offline after two minutes',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair('Idle PC');await f.device(d,'poll');
 const body=new URLSearchParams({team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex-relay'}).toString();
 const check=async elapsed=>{
  const timestamp=String((1800000000000+elapsed)/1000);
  const r=await f.relay.handle(new Request('https://relay.test/slack/commands',{method:'POST',body,headers:{
   'x-slack-request-timestamp':timestamp,'x-slack-signature':await signSlack(f.env.SLACK_SIGNING_SECRET,timestamp,body)}}));
  assert.equal(r.status,200);return (await r.json()).text;
 };
 f.advance(60000);assert.equal(await check(60000),'Idle PC: 연결됨');
 f.advance(60000);assert.equal(await check(120000),'Idle PC: 오프라인');
});
test('uncertain Slack sends are never automatically repeated; explicit rate limits retry',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair();await f.session(d);
 let calls=0;f.relay.fetch=async()=>{calls++;throw new Error('private network details');};await f.relay.flush();await f.relay.flush();assert.equal(calls,1);
 assert.equal(f.database.prepare('SELECT state FROM deliveries').get().state,'uncertain');
 const s=await f.session(d,'conversation-ratelimit');f.relay.fetch=async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'2'}});};await f.relay.flush();
 assert.equal(f.database.prepare('SELECT state FROM deliveries WHERE session_id=?').get(s.id).state,'pending');
 await f.relay.flush();assert.equal(calls,2);f.advance(2001);await f.relay.flush();assert.equal(calls,3);
});
test('oversized bodies and malformed JSON are rejected without echoing payloads',async t=>{
 const f=fixture();t.after(f.close);const d=await f.pair();
 const r=await f.relay.handle(new Request('https://relay.test/api/relay/device/poll',{method:'POST',headers:{authorization:`Bearer ${d.token}`},body:'x'.repeat(600000)}));assert.equal(r.status,413);
 const invalid=await f.relay.handle(new Request('https://relay.test/api/relay/device/poll',{method:'POST',headers:{authorization:`Bearer ${d.token}`},body:'private broken json'}));assert.equal(invalid.status,400);assert.doesNotMatch(await invalid.text(),/private/);
});
