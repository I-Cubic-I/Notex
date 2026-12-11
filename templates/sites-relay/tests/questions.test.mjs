import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {QuestionAgent} from './work-pc/questions.mjs';
import {cleanQuestionRequest,questionCard} from '../relay/question-protocol.mjs';
import {normalizeMention,normalizeReaction,slackPolicy} from '../relay/ingress.mjs';
const request={requestId:'request-0001',turnId:'turn-question-01',kind:'async',questions:[{id:'choice',question:'어떤 색으로 할까요?',options:[{label:'파랑',description:'기본 색'},{label:'초록',description:''}],allowFreeform:true},{id:'name',question:'이름을 적어 주세요',options:[],allowFreeform:true}]};
async function setup(t,r=request){
 const f=fixture();t.after(f.close);const pc=await f.pair(),session=await f.session(pc);await f.relay.flush();
 const row=()=>f.database.prepare('SELECT * FROM sessions WHERE id=?').get(session.id);
 let seq=0;
 const sync=(requests=[r],known=true,sequence=++seq)=>f.device(pc,'questions',{sequence,items:[{sessionId:session.id,registrationKey:row().registration_key,known,requests}]});
 assert.equal((await sync()).status,200);await f.relay.flush(20);
 const cards=()=>f.database.prepare("SELECT * FROM deliveries WHERE kind='question' ORDER BY question_index").all();
 const reaction=(name='one',card=cards().at(-1),eventId='Ev-'+crypto.randomUUID(),extra={})=>f.relay.acceptSlackEvent({type:'event_callback',team_id:'TTEST',event_id:eventId,event:{type:'reaction_added',user:'UTEST',item_user:'UBOT',reaction:name,item:{type:'message',channel:'CTEST',ts:card.slack_ts},...extra}});
 const poll=async()=>{const r=await f.device(pc,'poll',{questionsVersion:1});assert.equal(r.status,200);return r.data;};
 const answer=(a,result='accepted',more={})=>f.device(pc,'answer',{id:a.id,claimToken:a.claim_token,result,...more});
 return {...f,pc,session,row,sync,cards,reaction,poll,answer};
}
test('sequential number and free text replies are durable, exact and deduplicated',async t=>{
 const f=await setup(t);assert.equal(f.cards().length,1);assert.ok(f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.name==='one'));
 const eventId='Ev-choice';await Promise.all([f.reaction('two',undefined,eventId),f.reaction('two',undefined,eventId),f.reaction('one')]);await f.relay.flush(20);
 let snapshot=await f.poll();assert.equal(snapshot.questionReplies.length,1);let a=snapshot.questionReplies[0];assert.equal(a.value,'초록');assert.equal((await f.answer(a)).status,200);
 await f.relay.flush(20);assert.equal(f.cards().length,2);assert.ok(f.apiCalls.some(c=>c.method==='reactions.remove'&&c.body.name==='one'));
 await f.event(f.session,'Ev-text',{ts:'1800000000.500000',text:'<@UBOT> My &amp; name'});a=(await f.poll()).questionReplies[0];assert.equal(a.value,'My & name');assert.deepEqual(JSON.parse(a.answers_json),['초록']);
 assert.equal((await f.answer(a,'submitted',{turnId:'turn-continuation'})).status,200);assert.equal((await f.answer(a,'submitted',{turnId:'turn-continuation'})).status,200);await f.relay.flush(20);
 assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,1);assert.equal(f.database.prepare('SELECT state FROM questions').get().state,'submitted');
 await f.event(f.session,'Ev-text',{ts:'1800000000.500000',text:'<@UBOT> My &amp; name'});assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,1);
 const updates=f.apiCalls.filter(c=>c.method==='chat.update');assert.ok(updates.length);assert.ok(updates.every(c=>!JSON.stringify(c.body.blocks).includes('user_id')));
});
test('unknown snapshots retain a question; newer known absence closes it and rejects old reactions',async t=>{
 const f=await setup(t);await f.sync([],false);await f.relay.flush();assert.equal(f.database.prepare('SELECT state FROM questions').get().state,'pending');
 await f.sync([]);await f.sync([request],true,1);await f.relay.flush(20);await f.reaction();await f.relay.flush(20);assert.equal((await f.poll()).questionReplies.length,0);assert.equal(f.database.prepare('SELECT state FROM questions').get().state,'closed');
 assert.ok(f.apiCalls.filter(c=>c.method==='chat.update').at(-1).body.text.includes('종료된'));
});
test('expired delayed mention is consumed instead of creating another task',async t=>{
 const f=await setup(t);f.advance(10000);await f.sync([]);await f.event(f.session,'Ev-late',{ts:'1800000005.000000',text:'<@UBOT> old answer'});assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
});
test('choice-only, missing timestamps and pre-card mentions do not become work',async t=>{
 const r=structuredClone(request);r.questions[0].allowFreeform=false;const f=await setup(t,r);
 for(const extra of [{},{ts:'1799999999.0'},{ts:'1800000001.0'}])await f.event(f.session,'Ev-'+crypto.randomUUID(),{text:'<@UBOT> arbitrary',...extra});
 assert.equal((await f.poll()).questionReplies.length,0);assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
});
test('question events enforce owner, pairing grant and device access',async t=>{
 const f=await setup(t);await f.reaction('one',undefined,undefined,{user:'UOTHER'});await f.relay.flush();assert.equal((await f.poll()).questionReplies.length,0);
 await f.reaction();await f.relay.flush();const a=(await f.poll()).questionReplies[0],other=await f.pair('Other');assert.equal((await f.device(other,'answer',{id:a.id,claimToken:a.claim_token,result:'accepted'})).status,403);
 f.database.prepare("UPDATE sessions SET registration_key='new-grant' WHERE id=?").run(f.session.id);await f.relay.flush();await f.answer(a);assert.equal(f.database.prepare('SELECT state FROM questions').get().state,'closed');assert.equal((await f.poll()).questionReplies.length,0);
});
test('uncertain answers remain blocked and are never automatically offered again',async t=>{
 const f=await setup(t);await f.reaction();await f.relay.flush();const a=(await f.poll()).questionReplies[0];await f.answer(a,'uncertain');await f.sync();await f.reaction();await f.relay.flush(20);assert.equal((await f.poll()).questionReplies.length,0);assert.equal(f.database.prepare('SELECT state FROM questions').get().state,'uncertain');
});
test('question cards and protocol exclude private fields, malformed requests and mentions inside text',()=>{
 for(const delta of [{isSecret:true},{isMultiSelect:true},{options:[{label:'a',description:''},{label:'a',description:''}]}]){const r=structuredClone(request);Object.assign(r.questions[0],delta);assert.equal(cleanQuestionRequest(r),null);}
 const r=cleanQuestionRequest({...request,analysis:'private'});assert.ok(!JSON.stringify(r).includes('private'));r.questions[0].question='<@UOTHER> <!channel>';const c=questionCard(r,0,'UTEST');assert.ok(c.text.includes('&lt;@UOTHER&gt;'));assert.equal(c.blocks[0].elements[0].elements[2].type,'text');
});
test('receiver normalization preserves only public mention timestamps and number actions',()=>{
 const p={teamId:'TTEST',ownerUserId:'UTEST',botUserId:'UBOT',channelId:'CTEST',command:'/notex-relay'},base={type:'event_callback',team_id:'TTEST',event_id:'Ev-ts'};
 const m=normalizeMention({...base,event:{type:'app_mention',user:'UTEST',channel:'CTEST',thread_ts:'1800000000.1',ts:'1800000001.2',text:'<@UBOT> value',secret:'no'}},p);assert.equal(m.event.ts,'1800000001.2');assert.ok(!JSON.stringify(m).includes('secret'));
 assert.ok(normalizeReaction({...base,event:{type:'reaction_added',user:'UTEST',reaction:'keycap_ten',item:{type:'message',channel:'CTEST',ts:'1800000000.1'}}},p));
});
function agentFixture({dispatch,read=async()=>({requests:[request]})}={}){
 let state={version:1,jobs:{},watches:{}},calls=[],submitted=0;
 const local={id:'session-01',conversationId:'conversation-01',mode:'watch'},remote={id:local.id,conversation_id:local.conversationId,registration_key:'',mode:'watch'};
 const a={id:'reply-0001',session_id:local.id,conversation_id:local.conversationId,registration_key:'',request_json:JSON.stringify(request),answers_json:JSON.stringify(['초록']),question_index:1,value:'Name',claim_token:'claim'};
 const options={client:{post:async(path,data)=>{calls.push({path,data});}},readState:async()=>structuredClone(state),saveState:async s=>{state=structuredClone(s);},registrations:async()=>[local],readInputs:read,submit:async r=>{submitted++;return dispatch?dispatch(r):{ok:true,turnId:'turn-followup-01'};}};
 return {a,local,remote,options,agent:new QuestionAgent(options),snapshot:{sessions:[remote],jobs:[],questionReplies:[a]},calls,get state(){return state;},get submitted(){return submitted;},setState:s=>{state=s;}};
}
test('PC persists the final answer and continuation before ACK, without re-executing after restart',async()=>{
 const f=agentFixture();await f.agent.tick(f.snapshot);await new QuestionAgent(f.options).tick(f.snapshot);assert.equal(f.submitted,1);assert.equal(f.state.jobs['question-'+f.a.id].turnId,'turn-followup-01');assert.ok(f.calls.filter(c=>c.path.endsWith('/answer')).every(c=>c.data.result==='submitted'));
});
test('PC crash journal and unconfirmed IPC never resubmit',async()=>{
 const f=agentFixture({dispatch:async()=>{throw Object.assign(new Error('lost'),{outcomeUnknown:true});}});await f.agent.tick(f.snapshot);await new QuestionAgent(f.options).tick(f.snapshot);assert.equal(f.submitted,1);assert.equal(f.state.questionReplies[f.a.id].result,'uncertain');
 const g=agentFixture();g.setState({...g.state,questionReplies:{[g.a.id]:{phase:'dispatching'}}});await g.agent.tick(g.snapshot);assert.equal(g.submitted,0);assert.equal(g.state.questionReplies[g.a.id].result,'uncertain');
});
test('PC rejects changed questions or registration and supports legacy empty grant only',async()=>{
 for(const change of [f=>{f.local.registrationKey='new';},f=>{f.a.request_json=JSON.stringify({...request,requestId:'changed'});},f=>{f.a.registration_key='nonempty';}]){const f=agentFixture();change(f);await f.agent.tick(f.snapshot);assert.equal(f.submitted,0);assert.equal(f.state.questionReplies[f.a.id].result,'stale');}
});
test('PC partial answers are checked against the fresh question without sending IPC',async()=>{
 const f=agentFixture();Object.assign(f.a,{question_index:0,value:'파랑',answers_json:'[]'});await f.agent.tick(f.snapshot);assert.equal(f.submitted,0);assert.equal(f.state.questionReplies[f.a.id].result,'accepted');
});
test('unavailable old bridge reports unknown without closing an existing question',async()=>{
 const f=agentFixture({read:async()=>{throw Object.assign(new Error('Reload required'),{code:'IPC_QUESTIONS_UNAVAILABLE'});}});await f.agent.tick({...f.snapshot,questionReplies:[]});assert.equal(f.calls.find(c=>c.path.endsWith('/questions')).data.items[0].known,false);
});

test('only new public questions and real replies trigger diagnostics; passive reads do not',async()=>{
 const f=agentFixture(),events=[];f.options.onMessage=(key,error)=>events.push({key,code:error?.code});const agent=new QuestionAgent(f.options);
 await agent.tick({...f.snapshot,questionReplies:[]});assert.equal(events.length,1);assert.match(events[0].key,/^question:.*:[a-f0-9]{64}$/);assert.ok(!events[0].key.includes(request.questions[0].question));
 await agent.tick({...f.snapshot,questionReplies:[]});assert.equal(events.length,1);
 await agent.tick(f.snapshot);assert.equal(events.filter(e=>e.key.startsWith('answer:')).length,1);assert.equal(f.submitted,1);
 const g=agentFixture({read:async()=>{throw Object.assign(Error('unavailable'),{code:'IPC_BRIDGE_NOT_RUNNING'});}}),failures=[];g.options.onMessage=(key,error)=>failures.push({key,code:error?.code});const failed=new QuestionAgent(g.options);
 await failed.tick({...g.snapshot,questionReplies:[]});assert.equal(failures.length,0);
 await failed.tick(g.snapshot);assert.equal(failures.at(-1).code,'IPC_BRIDGE_NOT_RUNNING');
});
