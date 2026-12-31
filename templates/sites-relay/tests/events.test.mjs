import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {renderEvent} from '../relay/event-slack.mjs';

const step={action:'emit',runId:'train-042',key:'prep',title:'전처리 완료',kind:'step',
  detail:'128,400건 준비 · 제외 32건',progress:[1,3],occurredAt:'2026-12-31T00:08:00Z'};
const binding=s=>({action:'bind',sessionId:s.id,registrationKey:s.registrationKey,alias:'ABB4',mention:'milestones'});

async function setup(t) {
  const f=fixture();t.after(f.close);
  const pc=await f.pair('gpu-01'),s=await f.session(pc);
  await f.relay.flush();f.advance(1000);
  const request=body=>f.device(pc,'events',body);
  const bound=await request(binding(s));
  assert.equal(bound.status,200);
  const bindingId=bound.data.bindingId;
  const emit=(extra={})=>request({...step,bindingId,...extra});
  const status=(key='prep',runId=step.runId)=>request({action:'status',bindingId,runId,key});
  return {...f,pc,s,bindingId,emit,status,request};
}

test('bindings require device ownership, a matching watch registration and a confirmed root',async t=>{
  const f=fixture();t.after(f.close);
  const pc=await f.pair(),other=await f.pair(),s=await f.session(pc);
  const bind=async data=>f.device(pc,'events',{...binding(s),...data});
  assert.equal((await f.request('/api/relay/device/events',binding(s))).status,401);
  assert.equal((await bind()).data.error,'thread_not_ready');
  await f.relay.flush();
  assert.equal((await f.device(other,'events',binding(s))).status,403);
  assert.equal((await bind({registrationKey:'stale-registration'})).data.error,'binding_inactive');
  for(const invalid of [{alias:' '},{alias:'bad@name'},{alias:'a'.repeat(65)},{channel:'OTHER'},{mention:'everyone'}])
    assert.equal((await bind(invalid)).status,400);
  for(const mode of ['off','mute','once']){
    const idle=await f.session(pc,'conversation-'+mode,mode);
    await f.relay.flush();
    assert.equal((await f.device(pc,'events',binding(idle))).data.error,'binding_inactive');
  }
  const [{data:a},{data:b}]=await Promise.all([bind(),bind()]);
  assert.equal(a.bindingId,b.bindingId);
  assert.ok(a.bindingId);
  assert.equal(a.pcName,'Test PC');
  assert.equal(a.title,'Project A');
  assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM event_bindings').get().n,1);
});

test('a single confirmed notice uses the registered thread, safe mentions, deletion shortcut and navigation',async t=>{
  const f=await setup(t);
  const data={title:'<@EVIL> <!channel> & *Title*',detail:'<!here> <@UOTHER>\n<!-- notex:confirm -->'};
  const a=await f.emit(data),b=await f.emit({...data,occurredAt:'2026-12-31T01:08:00.000Z'});
  assert.equal(a.data.state,'pending');
  assert.equal(b.data.duplicate,true);
  assert.equal((await f.emit()).data.error,'event_conflict');
  assert.equal(f.messages.length,1);
  await Promise.all([f.relay.flush(),f.relay.flush()]);
  assert.equal(f.messages.length,2);
  const post=f.messages[1];
  assert.equal(post.channel,'CTEST');assert.equal(post.thread_ts,'1800000000.000001');
  assert.match(post.text,/^<@UTEST> ✅ ABB4 · 1\/3 &lt;@EVIL&gt; &lt;!channel&gt;/);
  assert.match(post.text,/train-042 · gpu-01/);
  assert.doesNotMatch(post.text,/<@EVIL>|<!here>|<@UOTHER>|<!channel>/);
  const elements=post.blocks[0].elements[0].elements;
  assert.deepEqual(elements.filter(e=>e.type!=='text'),[{type:'user',user_id:'UTEST'}]);
  assert.ok(elements.some(e=>e.text?.includes(data.title)));
  const row=f.database.prepare("SELECT * FROM deliveries WHERE kind='notice'").get();
  assert.equal(row.state,'sent');assert.equal(row.completion_id,null);
  assert.equal(f.database.prepare('SELECT target_ts FROM thread_navigation WHERE session_id=?').get(f.s.id).target_ts,row.slack_ts);
  assert.deepEqual(f.database.prepare("SELECT name FROM shortcuts WHERE delivery_id=?").all(row.id).map(s=>s.name),['wastebasket']);
  for(const table of ['jobs','completions'])assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
  assert.equal((await f.status()).data.state,'sent');
  assert.equal((await f.emit(data)).data.state,'sent');
  assert.equal((await f.status('missing')).status,404);
  await f.relay.flush();assert.equal(f.messages.length,2);
});

test('mention policy is independent of posting and the optional fraction',()=>{
  const policy={milestones:['step','done','failed'],result:['done','failed'],failure:['failed'],none:[]};
  for(const [mention,kinds] of Object.entries(policy))for(const kind of ['start','step','info','warning','done','failed']){
    const message=renderEvent({...step,alias:'ABC',pcName:'gpu-01',kind,mention,progress:undefined},'UTEST');
    assert.equal(message.text.includes('<@UTEST>'),kinds.includes(kind));
    assert.equal(message.blocks[0].elements[0].elements.some(e=>e.type==='user'),kinds.includes(kind));
    assert.doesNotMatch(message.text,/1\/3/);
    assert.match(message.text,/ABC · 전처리 완료/);
  }
});

test('validation rejects invalid display values, unknown targets and attempts to forge terminal keys',async t=>{
  const f=await setup(t),other=await f.pair();
  const {bindingId}=f;
  for(const action of ['emit','status','unbind']){
    const request=action==='unbind'?{action,bindingId}:action==='status'?{action,bindingId,key:'prep',runId:step.runId}:{...step,bindingId};
    assert.equal((await f.device(other,'events',request)).status,403);
  }
  for(const bad of [{kind:'invalid'},{kind:'__proto__'},{kind:'done'},{key:'finish'},{key:'start'},{key:''},
    {title:'x\ny'},{title:' '},{title:'x'.repeat(101)},{detail:'a'.repeat(801)},{detail:'\0'},
    {runId:'with space'},{occurredAt:'no-date'},{userId:'UOTHER'},{thread_ts:'123.1'},{channel:'COTHER'},{blocks:[]},
    ...[null,[],[0,1],[1,0],[3,2],[1,2,3],[0.1,2],['1','2']].map(progress=>({progress})),
  ])assert.equal((await f.emit(bad)).status,400,JSON.stringify(bad));
  assert.equal((await f.emit({progress:undefined,detail:undefined})).data.state,'pending');
});

test('one terminal event per run, with namespaced deduplication and stable ordering',async t=>{
  const f=await setup(t);
  assert.equal((await f.emit({key:'start',kind:'start',title:'시작'})).data.state,'pending');
  assert.equal((await f.emit()).data.state,'pending');
  const finish={key:'finish',kind:'done',title:'완료',progress:[3,3]};
  const [a,b]=await Promise.all([f.emit(finish),f.emit({...finish,kind:'failed'})]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  assert.equal((await f.emit({key:'late'})).data.error,'run_closed');
  assert.equal((await f.emit()).data.duplicate,true);
  assert.equal((await f.emit({runId:'train-043'})).data.state,'pending');
  for(let i=0;i<4;i++){
    await f.relay.flush();assert.equal(f.messages.length,i+2);
    f.advance(1000);
  }
  assert.match(f.messages[1].text,/🚀/);
  assert.match(f.messages[2].text,/✅/);
  assert.match(f.messages[3].text,/🏁|❌/);
  assert.match(f.messages[4].text,/train-043/);
});

test('mute, off/reconnect, registration changes, revocation and unbind all stop pending events',async t=>{
  for(const action of ['mute','off','renew','revoke','unbind']){
    const f=await setup(t);
    await f.emit();
    if(action==='unbind'){
      const body={action,bindingId:f.bindingId};
      assert.equal((await f.request(body)).status,200);
      assert.equal((await f.request(body)).status,200);
    }else if(action==='revoke')await f.admin('revoke',{id:f.pc.id});
    else {
      await f.session(f.pc,'conversation-0001',action==='renew'?'watch':action);
      if(action==='off')await f.session(f.pc);
    }
    await f.relay.flush();
    assert.equal(f.messages.length,1,action);
    assert.equal(f.database.prepare("SELECT state FROM external_events").get().state,'cancelled');
    const next=await f.emit({key:'next'});
    assert.equal(next.status,action==='revoke'?401:409);
  }
});

test('alias replacement cannot retarget a live run or orphan a binding after a failed change',async t=>{
  const f=await setup(t);
  await f.emit();
  const s=await f.session(f.pc,'conversation-0002');
  assert.equal((await f.request(binding(s))).data.error,'thread_not_ready');
  // A rejected change leaves the original binding usable.
  assert.equal((await f.emit({key:'still-active'})).data.state,'pending');
  await f.relay.flush();
  const {bindingId}=(await f.request(binding(s))).data;
  assert.ok(bindingId);assert.notEqual(bindingId,f.bindingId);
  assert.equal((await f.emit({key:'next'})).data.error,'binding_inactive');
  assert.equal((await f.emit({bindingId,key:'next'})).data.error,'run_closed');
  assert.equal((await f.emit({bindingId,runId:'train-043'})).status,200);
  f.advance(1000);
  await f.relay.flush();
  assert.equal(f.messages.length,3);
  assert.equal(f.messages[2].thread_ts,'1800000000.000002');
  assert.match(f.messages[2].text,/train-043/);
  assert.equal((await f.status()).data.state,'cancelled');
});

test('Codex reports take priority, Slack rate limits hold the channel and ordinary messages keep working',async t=>{
  const f=await setup(t),normal=f.relay.fetch;
  const completion=turnId=>f.device(f.pc,'completions',{sessionId:f.s.id,turnId,text:'Codex result'});
  await f.emit();
  await completion('turn-1001');
  await f.relay.flush();
  assert.equal(f.messages.length,2);
  assert.match(f.messages[1].text,/Codex result/);
  let attempts=0;
  f.relay.fetch=async(url,options)=>{
    const data=JSON.parse(options.body||'{}');
    if(url.endsWith('chat.postMessage')&&data.text.includes('ABB4')&&++attempts===1)
      return new Response(null,{status:429,headers:{'retry-after':'10'}});
    return normal(url,options);
  };
  f.advance(1000);
  await f.relay.flush();
  assert.equal((await f.status()).data.error,'rate_limited');
  await f.emit({runId:'train-043'});
  f.advance(9999);
  await f.relay.flush();
  assert.equal(attempts,1);
  f.advance(1);
  await f.relay.flush();assert.equal(attempts,2);
  assert.equal((await f.status()).data.state,'sent');
  assert.equal(f.messages.length,3);
  await completion('turn-1002');
  await f.relay.flush();
  assert.match(f.messages[3].text,/Codex result/);
  f.advance(1000);await f.relay.flush();assert.equal(attempts,3);
});

test('loss of Slack confirmation and definitive errors do not block reports or trigger automatic resends',async t=>{
  const f=await setup(t),normal=f.relay.fetch;
  let attempts=0;
  f.relay.fetch=async(url,options)=>{
    if(url.endsWith('chat.postMessage')&&JSON.parse(options.body).text.includes('ABB4')){
      if(++attempts===1)throw new Error('lost');
      return Response.json({ok:false,error:'not_in_channel'});
    }
    return normal(url,options);
  };
  await f.emit();await f.relay.flush();
  assert.equal((await f.status()).data.state,'uncertain');
  f.advance(61_000);
  assert.equal((await f.emit()).data.state,'uncertain');
  await f.emit({key:'other'});await f.relay.flush();
  assert.equal((await f.status('other')).data.state,'failed');
  assert.equal((await f.status('other')).data.error,'not_in_channel');
  assert.equal(f.database.prepare("SELECT COUNT(*) n FROM deliveries WHERE kind='notice'").get().n,0);
  await f.device(f.pc,'completions',{sessionId:f.s.id,turnId:'turn-1003',text:'Still working'});
  f.advance(61_000);await f.relay.flush();
  assert.equal(attempts,2);
  assert.match(f.messages.at(-1).text,/Still working/);
});

test('an interrupted claim expires into uncertain without replay',async t=>{
  const f=await setup(t);
  await f.emit();
  f.database.exec("UPDATE external_events SET state='sending'");
  f.advance(61_000);
  await f.relay.flush();
  assert.equal((await f.status()).data.state,'uncertain');
  assert.equal(f.messages.length,1);
});
test('changing a mention policy rotates the binding and keeps old runs pinned',async t=>{
  const f=await setup(t);
  await f.emit();
  const changed=await f.request({...binding(f.s),mention:'none'});
  const {bindingId}=changed.data;
  assert.equal(changed.status,200);
  assert.notEqual(bindingId,f.bindingId);
  assert.equal((await f.emit({key:'late'})).data.error,'binding_inactive');
  assert.equal((await f.emit({bindingId})).data.error,'run_closed');
  assert.equal((await f.emit({bindingId,runId:'train-043'})).status,200);
  await f.relay.flush();
  assert.equal(f.messages.length,2);
  assert.doesNotMatch(f.messages.at(-1).text,/<@/);
  assert.equal((await f.status()).data.state,'cancelled');
});

test('the final ownership check cancels a claim if the PC disconnects before dispatch',async t=>{
  const f=await setup(t);
  await f.emit();
  const dispatch=f.relay.events.send.bind(f.relay.events);
  f.relay.events.send=async event=>{
    await f.admin('revoke',{id:f.pc.id});
    await dispatch(event);
  };
  await f.relay.flush();
  assert.equal(f.database.prepare('SELECT state FROM external_events').get().state,'cancelled');
  assert.equal(f.messages.length,1);
});
