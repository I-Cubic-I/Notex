import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './harness.mjs';
import { ReceiverClient } from '../receiver/client.mjs';
import { ReceiverEngine } from '../receiver/engine.mjs';
import { Inbox } from '../receiver/journal.mjs';
import { SocketReceiver } from '../receiver/socket.mjs';
import { AgentEngine } from './work-pc/engine.mjs';

const policy={teamId:'TTEST',ownerUserId:'UTEST',channelId:'CTEST',botUserId:'UBOT',command:'/notex-relay'};
const mention=(extra={})=>({type:'event_callback',event_id:'Ev-socket-0001',team_id:'TTEST',event:{type:'app_mention',user:'UTEST',channel:'CTEST',thread_ts:'1800000000.000001',text:'<@UBOT> fix the bug',...extra}});
const envelope=payload=>({type:'events_api',envelope_id:'envelope-0001',accepts_response_payload:false,payload});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function socketFixture(t) {
  const f=fixture();t.after(f.close);delete f.env.SLACK_SIGNING_SECRET;f.env.SLACK_TRANSPORT='socket';
  const pair=(await f.admin('pair-receiver',{name:'Always on PC'})).data;
  const receiver=(await f.request('/api/relay/receiver/enroll',{code:pair.code})).data;
  const post=(action,body)=>f.request('/api/relay/receiver/'+action,body,{authorization:`Bearer ${receiver.token}`});
  const client={post:async(action,body)=>{const r=await post(action,body);if(r.status!==200){const e=new Error('rejected');e.status=r.status;throw e;}return r.data;}};
  return {...f,receiver,post,client};
}
function transport(onEnvelope,options={}) {
  const sockets=[],timers=new Map();let counter=0;
  class FakeSocket extends EventTarget {
    constructor(url) {super();this.url=url;this.sent=[];sockets.push(this);}
    send(body) {this.sent.push(JSON.parse(body));}
    close() {this.closed=true;this.dispatchEvent(new Event('close'));}
    receive(value) {this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));}
  }
  const socket=new SocketReceiver({appToken:'xapp-test',onEnvelope,logger:{info(){},warn(){},error(){}},WebSocket:FakeSocket,
    fetch:async()=>Response.json({ok:true,url:'wss://wss.test.slack.com/link/?ticket=private'}),
    random:()=>0.5,timers:{setTimeout:(callback,ms)=>{const id=++counter;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id)},...options});
  return {socket,sockets,timers,run:ms=>{const entry=[...timers].find(([,timer])=>timer.ms===ms);assert.ok(entry,`timer ${ms}`);timers.delete(entry[0]);entry[1].callback();}};
}

test('receiver enrollment is single-use, expiring, hashed and separate from device permissions',async t=>{
  const f=await socketFixture(t),d=await f.pair();
  assert.notEqual(f.database.prepare('SELECT token_hash FROM receivers').get().token_hash,f.receiver.token);
  assert.equal((await f.request('/api/relay/receiver/heartbeat',{connected:true,pending:0,failed:0},{authorization:`Bearer ${d.token}`})).status,401);
  assert.equal((await f.request('/api/relay/device/poll',{}, {authorization:`Bearer ${f.receiver.token}`})).status,401);
  const p=(await f.admin('pair-receiver',{name:'Second'})).data;
  assert.equal((await f.request('/api/relay/device/enroll',{code:p.code})).status,401);
  const enrolled=await Promise.all([1,2].map(()=>f.request('/api/relay/receiver/enroll',{code:p.code})));
  assert.deepEqual(enrolled.map(r=>r.status).sort(),[201,401]);
  const expired=(await f.admin('pair-receiver',{name:'Expired'})).data;f.advance(600001);
  assert.equal((await f.request('/api/relay/receiver/enroll',{code:expired.code})).status,401);
  await f.admin('revoke-receiver',{id:f.receiver.id});
  assert.equal((await f.post('event',mention())).status,401);
  assert.equal((await f.device(d,'poll')).status,200);
});

test('Socket Mode is the default, disables HTTP callbacks and does not require a signing secret',async t=>{
  const f=await socketFixture(t);delete f.env.SLACK_TRANSPORT;
  assert.equal((await f.request('/slack/events',mention())).status,404);
  assert.equal((await f.request('/slack/commands',{})).status,404);
  const status=await f.post('heartbeat',{connected:true,pending:2,failed:1});
  assert.equal(status.status,200);assert.deepEqual(status.data.policy,policy);
  const snap=(await f.admin('snapshot')).data;
  assert.equal(snap.slackConfigured,true);assert.equal(snap.receivers[0].socket_connected,1);assert.equal(snap.receivers[0].pending_count,2);
  assert.equal(JSON.stringify(snap).includes(f.receiver.token),false);
  f.env.SLACK_TRANSPORT='http';assert.equal((await f.post('event',mention())).status,409);
});

test('receiver validates owner mentions and Site enforces the registered channel and thread',async t=>{
  const f=await socketFixture(t),d=await f.pair(),s=await f.session(d);await f.relay.flush();
  const inbox=new Inbox(':memory:');t.after(()=>inbox.close());const engine=new ReceiverEngine({client:f.client,inbox});await engine.heartbeat(true);
  const bad=[mention({user:'UOTHER'}),mention({channel:'invalid'}),mention({bot_id:'BOTHER'}),mention({subtype:'message_changed'}),mention({thread_ts:''}),mention({text:'plain text'}),{...mention(),team_id:'TOTHER'}, {...mention(),event_id:'bad identifier'},mention({text:'x'.repeat(20001)})];
  for(const p of bad) {engine.receive(envelope(p));assert.equal((await f.post('event',p)).data.ignored,true);}
  assert.equal(inbox.stats().pending,0);assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
  const other={...mention({channel:'COTHER'}),event_id:'Ev-other-channel'};engine.receive(envelope(other));
  assert.equal(inbox.stats().pending,1);assert.equal((await f.post('event',other)).data.ignored,true);
  await engine.drain();assert.equal(inbox.stats().pending,0);assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
  const p=mention();p.token='not-for-disk';p.event.files=[{private:'not-for-disk'}];engine.receive(envelope(p));
  assert.equal(JSON.stringify(inbox.next()).includes('not-for-disk'),false);assert.ok(s.id);
});

test('Socket inbox survives restart and a lost Site response never executes the same request twice',async t=>{
  const f=await socketFixture(t),a=await f.pair('Home'),b=await f.pair('Laptop'),s=await f.session(a);await f.session(b,'conversation-0002');await f.relay.flush();
  const request=mention({thread_ts:f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(s.id).root_ts});
  const dir=mkdtempSync(join(tmpdir(),'notex-socket-'));
  const path=join(dir,'inbox.sqlite');let inbox=new Inbox(path);t.after(()=>{inbox.close();rmSync(dir,{recursive:true,force:true});});inbox.bind('receiver-A');
  const initial=new ReceiverEngine({client:f.client,inbox});await initial.heartbeat(true);initial.receive(envelope(request));inbox.close();
  inbox=new Inbox(path);inbox.bind('receiver-A');let now=0,calls=0;
  const engine=new ReceiverEngine({inbox,now:()=>now,client:{post:async(action,body)=>{const result=await f.client.post(action,body);if(action==='event'&&++calls===1)throw new Error('response_lost');return result;}}});
  await engine.heartbeat(true);assert.equal(inbox.stats().pending,1);
  await assert.rejects(engine.drain(),/response_lost/);assert.equal(inbox.stats().pending,1);
  now=60000;await engine.drain();assert.equal(inbox.stats().pending,0);assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);
  engine.receive(envelope(request));assert.equal(inbox.stats().pending,0);
  assert.equal((await f.device(b,'poll')).data.jobs.length,0);
  let state={version:1,jobs:{},watches:{}},starts=0;
  const worker=new AgentEngine({client:{post:async(path,body)=>(await f.device(a,path.split('/').at(-1),body)).data},
    readState:async()=>structuredClone(state),saveState:async value=>{state=structuredClone(value);},registrations:async()=>[{id:s.id,conversationId:'conversation-0001',mode:'watch'}],
    readStatus:async()=>({available:true,activity:{working:false}}),startTurn:async()=>{starts++;return {result:{turn:{id:'turn-socket-001'}}};},
    readCompletion:async()=>({id:'conversation-0001',turnId:'turn-socket-001',text:'Socket result'})});
  await worker.tick((await f.device(a,'poll')).data);await worker.tick((await f.device(a,'poll')).data);await f.relay.flush();
  assert.equal(starts,1);assert.equal(f.messages.at(-1).thread_ts,request.event.thread_ts);assert.match(f.messages.at(-1).text,/Socket result/);
  assert.equal(inbox.db.prepare('SELECT payload FROM inbox').get().payload,null);
});

test('local inbox refuses concurrent ownership and prevents a previous lease owner from writing',t=>{
  let now=0;const dir=mkdtempSync(join(tmpdir(),'notex-lease-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'inbox.sqlite'),a=new Inbox(path,{now:()=>now});
  assert.throws(()=>new Inbox(path,{now:()=>now}),/already_running/);
  now=90001;const b=new Inbox(path,{now:()=>now});
  try {assert.throws(()=>a.enqueue(mention()),/lease_lost/);b.bind('one');assert.throws(()=>b.bind('two'),/another_receiver/);} finally {a.close();b.close();}
});

test('Socket ACK follows a durable commit and is withheld if storage fails',async t=>{
  const inbox=new Inbox(':memory:',{maxPending:1});t.after(()=>inbox.close());
  const engine=new ReceiverEngine({inbox,client:{post:async()=>({policy,statusText:'Home: 연결됨'})}});await engine.heartbeat(true);
  const f=transport(e=>engine.receive(e));t.after(()=>f.socket.stop());f.socket.start();await tick();
  const socket=f.sockets[0];socket.receive({type:'hello'});socket.receive(envelope(mention()));
  assert.equal(inbox.stats().pending,1);assert.deepEqual(socket.sent,[{envelope_id:'envelope-0001'}]);
  socket.receive({...envelope({...mention(),event_id:'Ev-overflow'}),envelope_id:'overflow'});
  assert.equal(socket.sent.length,1);assert.equal(socket.closed,true);assert.equal(inbox.stats().pending,1);
});

test('cached status commands ACK synchronously, authorize the sender and reject stale status',async()=>{
  let now=0;const engine=new ReceiverEngine({now:()=>now,inbox:{stats:()=>({pending:0,failed:0})},client:{post:async()=>({policy,statusText:'Home: 연결됨'})}});await engine.heartbeat(true);
  const request={type:'slash_commands',accepts_response_payload:true,payload:{team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex-relay',text:'status'}};
  assert.equal(engine.receive(request).text,'Home: 연결됨');
  assert.match(engine.receive({...request,payload:{...request.payload,user_id:'UOTHER'}}).text,/접근 권한/);
  assert.match(engine.receive({...request,payload:{...request.payload,text:'run shell'}}).text,/status/);
  now=90001;assert.match(engine.receive(request).text,/지연/);
});

test('Socket reconnects on refresh, ignores obsolete sockets and never acknowledges malformed JSON',async t=>{
  let received=0;const f=transport(()=>{received++;});t.after(()=>f.socket.stop());f.socket.start();await tick();
  const first=f.sockets[0];first.receive({type:'hello'});assert.equal(f.socket.connected,true);
  first.dispatchEvent(new MessageEvent('message',{data:'{broken'}));assert.equal(first.sent.length,0);
  f.run(300000);assert.equal(first.closed,true);f.run(1000);await tick();
  first.receive(envelope(mention()));assert.equal(received,0);
  const second=f.sockets[1];second.receive({type:'hello'});second.receive(envelope(mention()));assert.equal(received,1);
  second.receive({type:'disconnect',reason:'refresh_requested'});assert.equal(second.closed,true);
  f.socket.stop();assert.equal(f.timers.size,0);
});

test('Socket connection rejects untrusted WSS URLs and sends its token only to Slack',async t=>{
  const f=transport(()=>{}, {fetch:async(url,options)=>{assert.equal(url,'https://slack.com/api/apps.connections.open');assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer xapp-test');return Response.json({ok:true,url:'wss://slack.com.evil.test/link'});}});
  t.after(()=>f.socket.stop());f.socket.start();await tick();assert.equal(f.sockets.length,0);assert.ok(f.timers.size);
});

test('receiver HTTPS client isolates credentials, rejects redirects and respects rate-limit delays',async()=>{
  for(const origin of ['http://relay.test','https://user:pass@relay.test','https://relay.test/path','https://relay.test/?key=x'])assert.throws(()=>new ReceiverClient({origin,token:'a'.repeat(64)}));
  const client=new ReceiverClient({origin:'https://relay.test',token:'a'.repeat(64),siteAccessToken:'private-site-token',fetch:async(url,options)=>{
    assert.equal(url,'https://relay.test/api/relay/receiver/event');assert.equal(options.redirect,'error');assert.equal(options.headers['OAI-Sites-Authorization'],'Bearer private-site-token');
    return new Response('',{status:429,headers:{'retry-after':'45'}});
  }});
  await assert.rejects(client.post('event',mention()),error=>error.status===429&&error.retryAfterMs===45000);
  await assert.rejects(client.post('https://evil.test',{}),/invalid_receiver_route/);
});

test('temporary forwarding errors retain requests, explicit rejection is retained for review, revocation stops forwarding',async()=>{
  const inbox=new Inbox(':memory:');try {
    inbox.enqueue(mention());let now=0,status=429,calls=0;
    const engine=new ReceiverEngine({inbox,now:()=>now,client:{post:async()=>{calls++;const e=new Error('rejected');e.status=status;e.retryAfterMs=45000;throw e;}}});
    await assert.rejects(engine.drain());assert.equal(inbox.stats().pending,1);
    now=44000;await engine.drain();assert.equal(calls,1);
    now=45000;status=401;await assert.rejects(engine.drain());assert.equal(inbox.stats().pending,1);
    status=413;await engine.drain();assert.deepEqual(inbox.stats(),{pending:0,failed:1});
  } finally {inbox.close();}
});
