import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './harness.mjs';
import { channelName } from '../relay/channels.mjs';
import { ReceiverEngine } from '../receiver/engine.mjs';
import { Inbox } from '../receiver/journal.mjs';

function pcFixture(t) {
  const f=fixture();t.after(f.close);delete f.env.SLACK_CHANNEL_MODE;
  const calls=[],channels=new Map();let sequence=0;
  const fetch=async(url,options)=>{
    const parsed=new URL(url),method=parsed.pathname.split('/').at(-1);
    const data=options.method==='GET'?Object.fromEntries(parsed.searchParams):JSON.parse(options.body);calls.push({method,data});
    if(method==='conversations.create') {
      const channel={id:'CPC'+(++sequence),name:data.name,creator:'UBOT',is_private:false,is_member:true};
      channels.set(channel.id,channel);return Response.json({ok:true,channel});
    }
    if(method==='conversations.info'){
      assert.equal(options.method,'GET');assert.equal(options.body,undefined);
      return Response.json({ok:true,channel:channels.get(data.channel)});
    }
    if(method==='conversations.invite')return Response.json({ok:true});
    assert.equal(method,'chat.postMessage');f.messages.push(data);
    return Response.json({ok:true,channel:data.channel,ts:`1800000000.${String(f.messages.length).padStart(6,'0')}`});
  };
  f.relay.fetch=fetch;
  const row=d=>f.database.prepare('SELECT * FROM device_channels WHERE device_id=?').get(d.id);
  return {...f,calls,channels,fetch,row};
}
const count=(f,method)=>f.calls.filter(c=>c.method===method).length;

test('PC channel names meet Slack constraints and retain readable computer names',()=>{
  assert.equal(channelName('BDSLab25_0'),'notex-bdslab25-0');
  assert.equal(channelName('연구실 PC'),'notex-pc');
  assert.equal(channelName('연구실'),'notex-pc');
  assert.equal(channelName('a'.repeat(200),'abcdef12').length,80);
  assert.match(channelName('a'.repeat(200),'abcdef12'),/-abcdef12$/);
});

test('pairing a work PC provisions one public channel, invites its owner and reuses it for all conversations',async t=>{
  const f=pcFixture(t),d=await f.pair('BDSLab25_0');
  await Promise.all([f.relay.flush(),f.relay.flush()]);
  assert.equal(f.row(d).state,'ready');assert.equal(f.row(d).name,'notex-bdslab25-0');
  assert.deepEqual(f.calls[0],{method:'conversations.create',data:{name:'notex-bdslab25-0',is_private:false}});
  assert.deepEqual(f.calls[1],{method:'conversations.invite',data:{channel:f.row(d).channel_id,users:'UTEST'}});
  const a=await f.session(d),b=await f.session(d,'conversation-0002');await f.relay.flush();
  await f.device(d,'poll');await f.session(d);await f.relay.flush();
  assert.equal(count(f,'conversations.create'),1);assert.equal(count(f,'conversations.invite'),1);assert.equal(f.messages.length,2);
  assert.ok(f.messages.every(m=>m.channel===f.row(d).channel_id));
  assert.notEqual(f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(a.id).root_ts,f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(b.id).root_ts);
  const snapshot=(await f.admin('snapshot')).data.devices[0];assert.equal(snapshot.channel_state,'ready');assert.equal(snapshot.channel_name,'notex-bdslab25-0');
});

test('reports wait for channel and owner invitation, then appear after their session root',async t=>{
  const f=pcFixture(t),d=await f.pair(),s=await f.session(d);
  await f.device(d,'completions',{sessionId:s.id,turnId:'turn-pending-channel',text:'Completed while channel was pending'});
  let inviteCalls=0;
  f.relay.fetch=async(url,options)=>url.endsWith('/conversations.invite')&&++inviteCalls===1?new Response('',{status:429,headers:{'retry-after':'20'}}):f.fetch(url,options);
  await f.relay.flush();assert.equal(f.row(d).state,'inviting');assert.equal(f.messages.length,0);
  await f.relay.flush();assert.equal(inviteCalls,1);
  f.advance(20001);await f.relay.flush();
  assert.equal(count(f,'conversations.create'),1);assert.equal(f.messages.length,2);
  assert.equal(f.messages[0].thread_ts,undefined);assert.ok(f.messages[1].thread_ts);assert.equal(f.messages[1].channel,f.row(d).channel_id);
});

test('same-name PCs and existing Slack names get separate channels without adopting another channel',async t=>{
  const f=pcFixture(t),a=await f.pair('Same PC'),b=await f.pair('Same PC');
  await f.session(a);await f.session(b);assert.notEqual(f.row(a).name,f.row(b).name);
  const original=f.row(a).name;let attempts=0;
  f.relay.fetch=async(url,options)=>{
    if(url.endsWith('/conversations.create')&&JSON.parse(options.body).name===original&&++attempts===1)return Response.json({ok:false,error:'name_taken'});
    return f.fetch(url,options);
  };
  for(let i=0;i<4;i++)await f.relay.flush();
  assert.equal(f.row(a).state,'ready');assert.equal(f.row(b).state,'ready');
  assert.notEqual(f.row(a).name,original);assert.notEqual(f.row(a).channel_id,f.row(b).channel_id);
  assert.equal(f.messages.length,2);assert.equal(count(f,'conversations.info'),0);
});

test('missing channel scope stays visible and an authorized retry recovers after reinstall',async t=>{
  const f=pcFixture(t),d=await f.pair();await f.session(d);
  f.relay.fetch=async()=>Response.json({ok:false,error:'missing_scope'});
  await f.relay.flush();assert.equal(f.row(d).state,'failed');assert.equal(f.row(d).error,'missing_scope');assert.equal(f.messages.length,0);
  assert.equal((await f.request('/api/relay/admin/retry-channel',{id:d.id})).status,403);
  f.relay.fetch=f.fetch;await f.relay.flush();assert.equal(f.calls.length,0);
  assert.equal((await f.admin('retry-channel',{id:d.id})).status,200);await f.relay.flush();
  assert.equal(f.row(d).state,'ready');assert.equal(f.messages.length,1);
});

test('lost create responses never recreate a channel; reconciliation verifies bot ownership and visibility',async t=>{
  const f=pcFixture(t),d=await f.pair();await f.session(d);
  f.relay.fetch=async(url,options)=>{const r=await f.fetch(url,options);if(url.endsWith('/conversations.create'))throw new Error('response lost');return r;};
  await f.relay.flush();assert.equal(f.row(d).state,'uncertain');
  f.relay.fetch=f.fetch;f.advance(120000);await f.relay.flush();assert.equal(count(f,'conversations.create'),1);
  assert.equal((await f.admin('retry-channel',{id:d.id})).status,409);
  const channel=[...f.channels.values()][0];channel.creator='UOTHER';
  assert.equal((await f.admin('resolve-channel',{id:d.id,channelId:channel.id})).status,409);
  channel.creator='UBOT';channel.is_private=true;
  assert.equal((await f.admin('resolve-channel',{id:d.id,channelId:channel.id})).status,409);
  channel.is_private=false;channel.is_shared=true;
  assert.equal((await f.admin('resolve-channel',{id:d.id,channelId:channel.id})).status,409);
  channel.is_shared=false;
  assert.equal((await f.admin('resolve-channel',{id:d.id,channelId:channel.id})).status,200);
  await f.relay.flush();assert.equal(f.row(d).state,'ready');assert.equal(count(f,'conversations.create'),1);assert.equal(f.messages.length,1);
});

test('interrupted creation is uncertain, while a lost invite response retries the known channel',async t=>{
  const f=pcFixture(t),a=await f.pair('Interrupted'),b=await f.pair('Invited');await f.session(a);await f.session(b);
  f.database.prepare("UPDATE device_channels SET state='creating',lease_token='old',lease_until=0 WHERE device_id=?").run(a.id);
  let invites=0;
  f.relay.fetch=async(url,options)=>{
    if(url.endsWith('/conversations.invite')){if(++invites===1)throw new Error('lost invite response');return Response.json({ok:false,error:'already_in_channel'});}
    return f.fetch(url,options);
  };
  await f.relay.flush();assert.equal(f.row(a).state,'uncertain');assert.equal(f.row(b).state,'inviting');assert.equal(f.messages.length,0);
  f.advance(30001);await f.relay.flush();assert.equal(f.row(b).state,'ready');assert.equal(count(f,'conversations.create'),1);assert.equal(f.messages.length,1);
});

test('device-authenticated reconciliation stays within the requesting PC and validates its channel',async t=>{
  const f=pcFixture(t),a=await f.pair('Home'),b=await f.pair('Laptop');
  f.relay.fetch=async(url,options)=>{const r=await f.fetch(url,options);if(url.endsWith('/conversations.create'))throw new Error('response lost');return r;};
  await f.relay.flush();await f.relay.flush();
  assert.equal(f.row(a).state,'uncertain');assert.equal(f.row(b).state,'uncertain');
  f.relay.fetch=f.fetch;
  const channel=[...f.channels.values()].find(c=>c.name===f.row(a).name);
  assert.equal((await f.request('/api/relay/device/channel',{channelId:channel.id})).status,401);
  assert.equal((await f.device(a,'channel',{channelId:'invalid'})).status,400);
  assert.equal((await f.device(b,'channel',{deviceId:a.id,channelId:channel.id})).status,409);
  channel.creator='UOTHER';
  assert.equal((await f.device(a,'channel',{channelId:channel.id})).status,409);
  channel.creator='UBOT';
  assert.equal((await f.device(a,'channel',{channelId:channel.id})).status,200);
  await f.relay.flush();
  assert.equal(f.row(a).state,'ready');assert.equal(f.row(b).state,'uncertain');
  assert.equal(count(f,'conversations.create'),2);
  assert.equal((await f.device(a,'channel',{channelId:channel.id})).status,409);
  await f.admin('revoke',{id:b.id});
  assert.equal((await f.device(b,'channel',{channelId:channel.id})).status,401);
});

test('rate-limited creates wait, and revoked PCs never provision or send pending messages',async t=>{
  const f=pcFixture(t),d=await f.pair();await f.session(d);let attempts=0;
  f.relay.fetch=async(url,options)=>url.endsWith('/conversations.create')&&++attempts===1?new Response('',{status:429,headers:{'retry-after':'45'}}):f.fetch(url,options);
  await f.relay.flush();await f.relay.flush();assert.equal(attempts,1);assert.equal(f.row(d).state,'pending');
  f.advance(45001);await f.admin('revoke',{id:d.id});await f.relay.flush();assert.equal(attempts,1);assert.equal(f.messages.length,0);
});

test('a newly provisioned channel works before the receiver next refreshes its channel list; threads route to one PC only',async t=>{
  const f=pcFixture(t);f.env.SLACK_TRANSPORT='socket';
  const code=(await f.admin('pair-receiver',{name:'Receiver'})).data.code;
  const r=(await f.request('/api/relay/receiver/enroll',{code})).data;
  const post=async(action,body)=>{const response=await f.request('/api/relay/receiver/'+action,body,{authorization:`Bearer ${r.token}`});assert.equal(response.status,200);return response.data;};
  const inbox=new Inbox(':memory:');t.after(()=>inbox.close());const engine=new ReceiverEngine({client:{post},inbox});await engine.heartbeat(true);
  await f.relay.flush();assert.equal(count(f,'conversations.create'),0); // A receiver alone is not a work PC.
  const a=await f.pair('Home'),b=await f.pair('Laptop'),sa=await f.session(a),sb=await f.session(b);
  await f.relay.flush();await f.relay.flush();
  const session=f.database.prepare('SELECT * FROM sessions WHERE id=?').get(sa.id);
  const mention={type:'event_callback',event_id:'Ev-new-channel',team_id:'TTEST',event:{type:'app_mention',user:'UTEST',channel:session.channel_id,thread_ts:session.root_ts,text:'<@UBOT> change this'}};
  engine.receive({type:'events_api',payload:mention});await engine.drain();
  assert.equal((await f.device(a,'poll')).data.jobs.length,1);assert.equal((await f.device(b,'poll')).data.jobs.length,0);
  assert.equal((await post('event',{...mention,event_id:'Ev-wrong-pair',event:{...mention.event,channel:f.row(b).channel_id}})).ignored,true);
  const job=(await f.device(a,'poll')).data.jobs[0];
  assert.equal((await f.device(a,'job',{id:job.id,claimToken:job.claim_token,state:'running',turnId:'turn-pc-channel'})).status,200);
  assert.equal((await f.device(a,'completions',{sessionId:sa.id,jobId:job.id,claimToken:job.claim_token,turnId:'turn-pc-channel',text:'Done'})).status,200);await f.relay.flush();
  assert.equal(f.messages.at(-1).channel,session.channel_id);assert.equal(f.messages.at(-1).thread_ts,session.root_ts);
  await engine.heartbeat(true);
  const slash={type:'slash_commands',accepts_response_payload:true,payload:{team_id:'TTEST',user_id:'UTEST',channel_id:f.row(b).channel_id,command:'/notex-relay',text:'status'}};
  assert.match(engine.receive(slash).text,/Home: 연결됨/);assert.match(engine.receive(slash).text,/Laptop: 연결됨/);
  await f.admin('revoke',{id:b.id});await engine.heartbeat(true);assert.match(engine.receive(slash).text,/접근 권한/);assert.ok(sb.id);
});

test('existing legacy session threads retain their channel after enabling per-PC channels',async t=>{
  const f=pcFixture(t);f.env.SLACK_CHANNEL_MODE='shared';const d=await f.pair(),old=await f.session(d);await f.relay.flush();
  delete f.env.SLACK_CHANNEL_MODE;await f.relay.flush();await f.session(d);await f.session(d,'conversation-new-pc');await f.relay.flush();
  const sessions=f.database.prepare('SELECT * FROM sessions ORDER BY conversation_id').all();
  assert.equal(sessions.find(s=>s.id===old.id).channel_id,'CTEST');assert.equal(f.messages[0].channel,'CTEST');
  assert.equal(f.messages[1].channel,f.row(d).channel_id);assert.equal(f.messages.length,2);
});
