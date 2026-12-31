import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {Relay} from '../relay/server.mjs';

async function setup(t,socket=false){
  const f=fixture();t.after(f.close);
  if(socket)f.env.SLACK_TRANSPORT='socket';
  const pc=await f.pair(),session=await f.session(pc);
  await f.relay.flush();
  const root=()=>f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='root'").get(session.id);
  const nav=()=>f.database.prepare('SELECT * FROM thread_navigation WHERE session_id=?').get(session.id);
  const edits=()=>f.apiCalls.filter(c=>c.method==='chat.update'&&c.body.ts===root().slack_ts).map(c=>c.body);
  const reply=async i=>{
    const r=await f.device(pc,'completions',{sessionId:session.id,turnId:'turn-root-test-0'+i,text:'Reply '+i});
    assert.equal(r.status,200);await f.relay.flush();
    return f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='report' ORDER BY rowid DESC").get(session.id);
  };
  const mode=async mode=>{
    await f.device(pc,'sessions',{conversationId:'conversation-0001',title:'Project A',mode});
    await f.relay.flush();
  };
  return {...f,pc,session,root,nav,edits,reply,mode};
}
function destination(body){
  const refs=body.blocks.flatMap(b=>b.elements).flatMap(e=>e.elements||[]).filter(e=>e.type==='message_mention');
  assert.ok(refs.length<=1);
  if(refs.length)assert.equal(refs[0].text,'맨 아래로');
  return refs[0]?.message_ts;
}

test('a fresh thread receives its first link only after a confirmed reply',async t=>{
  const f=await setup(t);
  assert.match(f.messages[0].text,/Project A/);
  assert.match(f.messages[0].text,/PC: Test PC/);
  assert.doesNotMatch(JSON.stringify(f.messages[0]),/message_mention|맨 아래로/);
  assert.equal(f.edits().length,0);
  const reply=await f.reply(1);
  assert.equal(f.edits().length,1);
  assert.equal(destination(f.edits()[0]),reply.slack_ts);
  assert.equal(f.root().blocks_json,null);
  assert.ok(!f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.timestamp===f.root().slack_ts));
});

test('stored legacy targets resume without adding buttons, new root posts or extra jobs',async t=>{
  const f=await setup(t);
  const former=await f.reply(1);
  f.database.prepare("UPDATE thread_navigation SET applied_key='old-key' WHERE session_id=?").run(f.session.id);
  assert.equal(f.nav().target_ts,former.slack_ts);
  // Allocate the next timestamp to the user's mention before posting a newer report.
  f.messages.push({thread_ts:f.root().slack_ts,text:'<@UBOT> /status'});
  await f.event(f.session,'Ev-after-upgrade',{ts:'1800000000.000003',text:'<@UBOT> /status'});
  await f.relay.flush();
  assert.equal(destination(f.edits().at(-1)),'1800000000.000003');
  const reply=await f.reply(2);
  assert.equal(destination(f.edits().at(-1)),reply.slack_ts);
  const count=f.edits().length;
  f.advance(300001);
  await new Relay(f.env,{fetch:f.relay.fetch,now:f.relay.now}).flush();
  assert.equal(f.edits().length,count);
  assert.equal(f.root().blocks_json,null);
  assert.ok(f.edits().every(m=>m.blocks.every(b=>b.type!=='actions')));
  assert.equal(f.apiCalls.filter(c=>c.method==='chat.postMessage'&&!c.body.thread_ts).length,1);
  assert.equal(f.database.prepare('SELECT COUNT(*) n FROM jobs').get().n,0);
});

test('a link update keeps all three buttons, and changes of mode retain the latest destination',async t=>{
  const f=await setup(t,true),reply=await f.reply(1);
  const bar=m=>m.blocks.find(b=>b.type==='actions');
  assert.deepEqual(bar(f.edits().at(-1)),bar(f.messages[0]));
  await f.mode('mute');
  assert.equal(bar(f.edits().at(-1)).elements[0].value,'watch');
  assert.equal(destination(f.edits().at(-1)),reply.slack_ts);
  assert.equal(f.apiCalls.filter(c=>c.method==='chat.getPermalink').length,1);
  await f.mode('watch');
  const latest=await f.reply(2);
  const final=f.edits().at(-1);
  assert.equal(destination(final),latest.slack_ts);
  assert.deepEqual(bar(final).elements.map(b=>b.value),['mute','models','status']);
  assert.deepEqual(JSON.parse(f.root().blocks_json),final.blocks);
  await f.mode('off');
  assert.equal(bar(f.edits().at(-1)),undefined);
  assert.equal(destination(f.edits().at(-1)),undefined);
  await f.mode('watch');
  assert.equal(destination(f.edits().at(-1)),latest.slack_ts);
  assert.equal(bar(f.edits().at(-1)).elements.length,3);
});

test('a mode change in flight supersedes the stale update and keeps the link clickable',async t=>{
  const f=await setup(t,true),normal=f.relay.fetch;let changed=false;
  f.relay.fetch=async(url,opts)=>{
    if(!changed&&url.includes('chat.getPermalink')){
      changed=true;
      await f.mode('mute');
    }
    return normal(url,opts);
  };
  const r=await f.reply(1);
  f.advance(1001);await f.relay.flush();
  assert.equal(f.edits().length,1);
  assert.equal(f.edits()[0].blocks[1].elements[0].value,'watch');
  assert.equal(destination(f.edits()[0]),r.slack_ts);
});

test('a permalink outage during once completion cannot block the toggle or duplicate reports',async t=>{
  const f=await setup(t,true);
  await f.mode('once');
  const normal=f.relay.fetch;
  f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')?new Response('',{status:429,headers:{'retry-after':'5'}}):normal(url,opts);
  const r=await f.reply(1);
  assert.equal(f.edits().at(-1).blocks[1].elements[0].value,'watch');
  assert.equal(destination(f.edits().at(-1)),undefined);
  assert.equal(f.nav().error,'rate_limited');
  let earlyReads=0;
  f.relay.fetch=async(url,opts)=>{
    if(url.includes('chat.getPermalink'))earlyReads++;
    return normal(url,opts);
  };
  await f.mode('watch');
  assert.equal(f.edits().at(-1).blocks[1].elements[0].value,'mute');
  assert.equal(earlyReads,0);
  f.relay.fetch=normal;f.advance(5001);await f.relay.flush();
  assert.equal(destination(f.edits().at(-1)),r.slack_ts);
  assert.equal(f.messages.filter(m=>m.thread_ts).length,1);
});

for(const socket of [false,true]){
  test('a saved URL button is replaced once on the existing root even without a new reply (controls='+socket+')',async t=>{
    const f=await setup(t,socket),reply=await f.reply(1);
    const root=f.root(),target=reply.slack_ts;
    const url='https://test-workspace.slack.com/archives/CTEST/p'+target.replace('.','')+'?thread_ts='+root.slack_ts+'&cid=CTEST';
    const old=JSON.stringify({version:2,channel:'CTEST',root:root.slack_ts,target,workspace:'test-workspace.slack.com',url});
    f.database.prepare('UPDATE thread_navigation SET applied_key=? WHERE session_id=?').run(old,f.session.id);
    if(socket){
      const blocks=JSON.parse(root.blocks_json);
      blocks.pop();
      blocks[1].elements.push({type:'button',action_id:'notex.latest',url});
      f.database.prepare('UPDATE deliveries SET blocks_json=? WHERE id=?').run(JSON.stringify(blocks),root.id);
    }
    const edits=f.edits().length,posts=f.messages.length;
    f.advance(30001);await f.relay.flush();
    assert.equal(f.edits().length,edits+1);
    const restored=f.edits().at(-1);
    assert.equal(restored.ts,root.slack_ts);
    assert.equal(destination(restored),target);
    assert.doesNotMatch(JSON.stringify(restored),/notex\.latest|"url":/);
    assert.deepEqual(restored.blocks.filter(b=>b.type==='actions').flatMap(b=>b.elements.map(e=>e.value)),
      socket?['mute','models','status']:[]);
    if(socket)assert.deepEqual(JSON.parse(f.root().blocks_json),restored.blocks);
    else assert.equal(f.root().blocks_json,null);
    f.advance(300001);await new Relay(f.env,{fetch:f.relay.fetch,now:f.relay.now}).flush();
    assert.equal(f.edits().length,edits+1);
    assert.equal(f.messages.length,posts);
    assert.equal(f.database.prepare('SELECT COUNT(*) n FROM jobs').get().n,0);
  });
}

test('a failed lookup keeps the last verified message reference on mute',async t=>{
  const f=await setup(t,true),first=await f.reply(1),normal=f.relay.fetch;
  f.relay.fetch=async(url,opts)=>url.includes('chat.getPermalink')?
    Response.json({ok:true,channel:'CTEST',permalink:'https://wrong.slack.com/archives/CTEST/p1800000000000003'}):normal(url,opts);
  const second=await f.reply(2);
  assert.equal(f.nav().error,'invalid_permalink');
  await f.mode('mute');
  assert.equal(destination(f.edits().at(-1)),first.slack_ts);
  assert.equal(f.edits().at(-1).blocks[1].elements[0].value,'watch');
  assert.doesNotMatch(JSON.stringify(f.edits()),/wrong\.slack\.com/);
  f.relay.fetch=normal;f.advance(30001);await f.relay.flush();
  assert.equal(destination(f.edits().at(-1)),second.slack_ts);
});
