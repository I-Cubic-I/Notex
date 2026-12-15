import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {Relay} from '../relay/server.mjs';

async function setup(t){
  const f=fixture();t.after(f.close);
  const pc=await f.pair(),session=await f.session(pc);
  await f.relay.flush();
  const root=f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='root'").get(session.id);
  return {...f,pc,session,root};
}

function assertNoRootEdits(f){
  const calls=f.apiCalls.filter(({method,body})=>method==='chat.getPermalink'||
    (['chat.update','chat.delete'].includes(method)&&body.ts===f.root.slack_ts));
  assert.deepEqual(calls,[]);
  assert.equal(f.apiCalls.filter(c=>c.method==='chat.postMessage'&&!c.body.thread_ts).length,1);
}

test('a new HTTP thread keeps its title and PC without tracking a latest reply',async t=>{
  const f=await setup(t);
  const first=f.messages[0];
  assert.match(first.text,/Project A/);
  assert.match(first.text,/PC: Test PC/);
  assert.doesNotMatch(JSON.stringify(first),/message_mention|맨 아래로/);
  assert.ok(!f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.timestamp===f.root.slack_ts));
  const result=await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-root-test-01',text:'A new reply'});
  assert.equal(result.status,200);
  f.advance(30001);await f.relay.flush();
  assert.ok(f.messages.some(m=>m.thread_ts===f.root.slack_ts&&m.text.includes('A new reply')));
  assert.equal(f.database.prepare('SELECT COUNT(*) n FROM thread_navigation').get().n,0);
  assertNoRootEdits(f);
});

test('an existing root and its saved target stay untouched after mentions, replies, and restart',async t=>{
  const f=await setup(t);
  f.database.prepare(`INSERT INTO thread_navigation(session_id,latest_mention_ts,applied_key,target_ts)
    VALUES(?,?,?,?)`).run(f.session.id,'1800000002.000001','old-key','1800000002.000001');
  const snapshot=()=>f.database.prepare('SELECT * FROM thread_navigation WHERE session_id=?').get(f.session.id);
  const before=snapshot();
  f.advance(300001);
  const event=await f.event(f.session,'Ev-after-upgrade',{ts:'1800000003.000001'});
  assert.equal(event.status,200);
  assert.equal(f.database.prepare('SELECT prompt FROM jobs WHERE session_id=?').get(f.session.id).prompt,'fix the bug');
  await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-old-thread-01',text:'New reply in existing thread'});
  await f.relay.flush();
  assert.ok(f.messages.some(m=>m.thread_ts===f.root.slack_ts&&m.text.includes('New reply in existing thread')));
  f.advance(300001);
  await new Relay(f.env,{fetch:f.relay.fetch,now:f.relay.now}).flush();
  assert.deepEqual(snapshot(),before);
  assertNoRootEdits(f);
});
