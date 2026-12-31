import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {ReceiverEngine} from '../receiver/engine.mjs';
import {Inbox} from '../receiver/journal.mjs';
import {ControlEngine} from './work-pc/controls.mjs';
import {projectAction} from '../relay/ingress.mjs';

async function setup(t,mode='watch'){
  const f=fixture();t.after(f.close);f.env.SLACK_TRANSPORT='socket';
  const pair=(await f.admin('pair-receiver',{name:'Receiver'})).data;
  const receiver=(await f.request('/api/relay/receiver/enroll',{code:pair.code})).data;
  const post=async(action,body)=>{
    const r=await f.request('/api/relay/receiver/'+action,body,{authorization:'Bearer '+receiver.token});
    assert.equal(r.status,200,JSON.stringify(r.data));return r.data;
  };
  const inbox=new Inbox(':memory:');t.after(()=>inbox.close());
  const engine=new ReceiverEngine({inbox,client:{post},now:f.relay.now});
  await engine.heartbeat(true);
  const pc=await f.pair(),session=await f.session(pc,'conversation-0001',mode);
  await f.relay.flush();
  const row=()=>f.database.prepare('SELECT * FROM sessions WHERE id=?').get(session.id);
  const root=()=>f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='root'").get(session.id);
  const bar=()=>JSON.parse(root().blocks_json)[1];
  const calls=m=>f.apiCalls.filter(c=>c.method===m).map(c=>c.body);
  const count=table=>f.database.prepare('SELECT COUNT(*) n FROM '+table).get().n;
  let seq=0;
  function click(name,block=bar(),choice){
    const item=block.elements.find(b=>b.action_id==='notex.'+name);
    const picker=block.block_id.startsWith('notex.pick.');
    const ts=picker?'1800000002.123456':row().root_ts;
    return {type:'interactive',envelope_id:'env-'+(++seq),accepts_response_payload:false,payload:{
      type:'block_actions',user:{id:'UTEST'},team:{id:'TTEST'},channel:{id:'CTEST'},
      container:{type:'message',channel_id:'CTEST',message_ts:ts,is_ephemeral:picker,...(picker?{thread_ts:row().root_ts}:{})},
      message:{ts,user:'UBOT',text:'never retain'},response_url:'never retain',trigger_id:'never retain',token:'never retain',
      actions:[{type:item.type,action_id:item.action_id,block_id:block.block_id,action_ts:'1800000000.'+String(seq).padStart(6,'0'),
        ...(choice?{selected_option:{value:choice}}:{value:item.value})}],
    }};
  }
  async function send(e){
    engine.receive(e);await engine.drain();await f.relay.flush();
    assert.equal(inbox.stats().failed,0);
  }
  const state={version:1,watches:{},jobs:{}};
  const agent=new ControlEngine({now:f.relay.now,client:{post:async(_,body)=>{
    const r=await f.device(pc,'control',body);assert.equal(r.status,200);
  }},readState:async()=>structuredClone(state),saveState:async next=>Object.assign(state,structuredClone(next)),
  registrations:async()=>[{id:session.id,conversationId:'conversation-0001',mode:row().mode,registrationKey:row().registration_key}],
  inspect:async()=>({state:{latestModel:'test-sol',latestReasoningEffort:'medium',threadRuntimeStatus:{type:'idle'}},
    models:[{model:'test-sol',efforts:['medium','high'],defaultEffort:'medium'},{model:'test-luna',efforts:['low','high'],defaultEffort:'low'}]})});
  async function tick(){
    const {data}=await f.device(pc,'poll',{controlsVersion:2});assert.deepEqual(data.jobs,[]);
    await agent.tick(data.controls);await f.relay.flush();return data.controls;
  }
  return {...f,post,pc,session,row,root,bar,calls,count,click,send,inbox,engine,state,tick};
}

test('a fresh socket thread has three buttons and no mute reaction; only a sanitized click is persisted before ACK',async t=>{
  const f=await setup(t);
  const [body]=f.calls('chat.postMessage');
  assert.match(body.text,/Project A/);assert.match(body.text,/Test PC/);
  assert.deepEqual(body.blocks[1].elements.map(e=>e.text.text),['🔕 알림 끄기','⚙️ 모델 변경','📊 상태 확인']);
  assert.ok(!f.calls('reactions.add').some(r=>r.name==='no_bell'));
  const event=f.click('status');
  assert.equal(f.engine.receive(event),undefined);
  f.engine.receive({...event,envelope_id:'retry'});
  assert.equal(f.inbox.stats().pending,1);
  const {payload}=f.inbox.next();
  assert.doesNotMatch(JSON.stringify(payload),/never retain|response_url|trigger_id|token/);
  await f.engine.drain();await f.post('event',payload);
  assert.equal(f.count('controls'),1);
  const [c]=await f.tick();assert.equal(c.kind,'status');
  const [result]=f.calls('chat.postEphemeral');
  assert.equal(result.user,'UTEST');assert.equal(result.thread_ts,f.row().root_ts);
  assert.match(result.text,/상태: 대기 중/);assert.equal(f.count('jobs'),0);
});

test('mute and watch replace the root controls once and ignore obsolete or duplicate clicks',async t=>{
  const f=await setup(t),old=f.bar(),mute=f.click('mute');
  await f.send(mute);
  assert.equal(f.row().mode,'mute');assert.equal(f.bar().elements[0].text.text,'🔔 알림 켜기');
  assert.equal(f.calls('chat.update')[0].ts,f.row().root_ts);
  assert.equal(f.calls('chat.postMessage').length,1);
  await f.send(f.click('mute',old));await f.send(mute);
  await f.send(f.click('watch'));await f.send(f.click('mute',old));
  assert.equal(f.row().mode,'watch');assert.equal(f.row().mode_revision,2);
  assert.equal(f.bar().elements[0].text.text,'🔕 알림 끄기');
  assert.equal(f.calls('chat.update').length,2);assert.equal(f.count('jobs'),0);
});

test('updating the notification button retains the mobile link and accepts the new button',async t=>{
  const f=await setup(t);
  await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-with-mobile-link',text:'Completed'});
  await f.relay.flush();
  const latest=()=>JSON.parse(f.root().blocks_json);
  const link=latest().at(-1);
  assert.equal(link.elements[0].elements[0].text,'맨 아래로');
  await f.send(f.click('mute'));
  assert.equal(f.row().mode,'mute');
  assert.deepEqual(latest().at(-1),link);
  await f.send(f.click('watch'));
  assert.equal(f.row().mode,'watch');
  assert.deepEqual(latest().at(-1),link);
  await f.send(f.click('status'));
  assert.equal((await f.tick())[0].kind,'status');
  assert.equal(f.count('jobs'),0);
});

test('model menu uses PC results, permits one validated choice, and returns to conversation defaults',async t=>{
  const f=await setup(t);
  await f.send(f.click('models'));
  assert.equal((await f.tick())[0].kind,'models');
  const menu=f.calls('chat.postEphemeral')[0];
  assert.equal(menu.user,'UTEST');assert.equal(menu.thread_ts,f.row().root_ts);
  const block=menu.blocks[1],option=block.elements[0].option_groups[1].options[1];
  assert.match(option.text.text,/test-luna · high/);
  await f.send(f.click('select',block,'94.1'));assert.equal(f.count('controls'),1);
  const selection=f.click('select',block,option.value);
  await f.send(selection);await f.send(f.click('default',block));
  const [c]=await f.tick();assert.equal(c.kind,'model');assert.deepEqual(JSON.parse(c.args),['test-luna','high']);
  assert.deepEqual(f.state.modelOverrides['conversation-0001'],{model:'test-luna',effort:'high'});
  await f.send(f.click('models'));await f.tick();
  await f.send(f.click('default',f.calls('chat.postEphemeral').at(-1).blocks[1]));await f.tick();
  assert.deepEqual(f.state.modelOverrides,{});assert.equal(f.count('jobs'),0);
});

test('foreign, invalid, disconnected and stale interactions never become jobs or controls',async t=>{
  const f=await setup(t),base=f.click('status').payload,policy=f.engine.snapshot.policy;
  for(const change of [{team:{id:'TOTHER'}},{user:{id:'UOTHER'}},{message:{user:'UOTHER'}},
    {channel:{id:'COTHER'}},{actions:[]},{actions:[{...base.actions[0],value:'off'}]},{type:'view_submission'}]){
    f.engine.receive({type:'interactive',payload:{...base,...change}});
  }
  assert.equal(f.inbox.stats().pending,0);
  const raw=projectAction(base,policy);
  assert.deepEqual(projectAction({...base,container:{...base.container,type:'message_attachment'}},policy),raw);
  assert.equal(projectAction({...base,container:{...base.container,is_app_unfurl:true}},policy),null);
  assert.equal(projectAction({...base,user:{...base.user,team_id:'TOTHER'}},policy),null);
  for(const patch of [{team_id:'TOTHER'},{channel_id:'COTHER'},{user_id:'UOTHER'},{message_ts:'1800000001.123456'},
    {action_ts:'1000000000.123456'},{value:'unlock'},{block_id:'notex.root.9'}]){
    assert.equal((await f.post('event',{...raw,...patch})).ignored,true);
  }
  await f.admin('revoke',{id:f.pc.id});await f.send(f.click('status'));
  assert.equal(f.count('controls'),0);assert.equal(f.count('jobs'),0);
});

test('new code never upgrades existing thread roots, even on re-registration or mode changes',async t=>{
  const f=await setup(t),click=f.click('mute');
  f.database.prepare('UPDATE deliveries SET blocks_json=NULL WHERE id=?').run(f.root().id);
  await f.send(click);
  assert.equal(f.row().mode,'watch');
  await f.device(f.pc,'sessions',{conversationId:'conversation-0001',title:'Re-registered',mode:'mute'});
  await f.relay.flush();assert.equal(f.root().blocks_json,null);
  assert.equal(f.calls('chat.update').length,0);
  assert.equal(f.calls('chat.postMessage').length,1);
  assert.equal(f.calls('reactions.add').length,0);
});

test('a completed once session refreshes to watch action and respects rate limits without reposting',async t=>{
  const f=await setup(t,'once'),normal=f.relay.fetch;let attempts=0;
  f.relay.fetch=async(url,opts)=>{
    if(url.endsWith('chat.update')&&++attempts===1)return new Response('',{status:429,headers:{'retry-after':'3'}});
    return normal(url,opts);
  };
  await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-for-once-1',text:'Done'});
  await f.relay.flush();await f.relay.flush();assert.equal(attempts,1);
  assert.equal(f.row().mode,'mute');f.advance(3001);
  await Promise.all([f.relay.navigation.flush(),f.relay.navigation.flush()]);
  assert.equal(attempts,2);assert.equal(f.bar().elements[0].value,'watch');
  assert.equal(f.calls('chat.postMessage').filter(m=>!m.thread_ts).length,1);
});

test('owner menu cannot outlive its grant, channel, thread, or expiry',async t=>{
  const f=await setup(t);
  await f.send(f.click('models'));await f.tick();
  const menu=f.calls('chat.postEphemeral').at(-1).blocks[1];
  const pick=f.click('default',menu);
  pick.payload.container.thread_ts='1800000001.100000';
  await f.send(pick);
  await f.send(f.click('mute'));await f.send(f.click('default',menu));
  assert.deepEqual(await f.tick(),[]);
  await f.send(f.click('models'));await f.tick();
  const second=f.calls('chat.postEphemeral').at(-1).blocks[1];
  f.advance(600001);
  const old=f.click('default',second);old.payload.actions[0].action_ts='1800000600.100001';
  await f.send(old);assert.deepEqual(await f.tick(),[]);
  assert.equal(f.database.prepare("SELECT COUNT(*) n FROM controls WHERE kind='model'").get().n,0);
});

test('a queued model selection cannot carry over to a new registration',async t=>{
  const f=await setup(t);
  await f.send(f.click('models'));await f.tick();
  const menu=f.calls('chat.postEphemeral').at(-1).blocks[1];
  await f.send(f.click('select',menu,'0.1'));
  await f.device(f.pc,'sessions',{conversationId:'conversation-0001',title:'Re-registered',mode:'watch'});
  assert.deepEqual(await f.tick(),[]);
  f.advance(600001);await f.relay.flush();
  assert.equal(f.calls('chat.postEphemeral').length,1);
  assert.equal(f.count('jobs'),0);
});

test('mode switches retain the currently accepted job and text commands update the buttons',async t=>{
  const f=await setup(t);
  const mention=(id,text)=>f.post('event',{type:'event_callback',team_id:'TTEST',event_id:id,
    event:{type:'app_mention',channel:'CTEST',thread_ts:f.row().root_ts,user:'UTEST',text:'<@UBOT> '+text}});
  await mention('Ev-button-job','do task');const [job]=(await f.device(f.pc,'poll')).data.jobs;
  await f.send(f.click('mute'));assert.equal(f.database.prepare('SELECT state FROM jobs WHERE id=?').get(job.id).state,'claimed');
  await mention('Ev-watch-back','/watch');await f.relay.flush();
  assert.equal(f.bar().elements[0].value,'mute');
  const stale=f.click('models');await mention('Ev-button-off','/off');await f.relay.flush();
  assert.equal(f.bar(),undefined);await f.send(stale);
  assert.equal(f.database.prepare("SELECT COUNT(*) n FROM controls WHERE kind='models'").get().n,0);
});
