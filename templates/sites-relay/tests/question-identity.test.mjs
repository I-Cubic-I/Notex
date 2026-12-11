import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fixture} from './harness.mjs';
import {questionIdentity,sameQuestion} from '../relay/question-identity.mjs';
import {QuestionAgent} from './work-pc/questions.mjs';

const question=(item='item-3',turnId='turn-question-01')=>({requestId:JSON.stringify(['async',turnId,item]),turnId,kind:'async',questions:[{id:JSON.stringify(['request_user_input_async',item,0]),question:'Which colour?',options:[{label:'Blue',description:''},{label:'Green',description:''}],allowFreeform:true}]});
test('synthetic ordinal changes preserve identity only within the same turn and exact question content',()=>{
 assert.equal(sameQuestion(question(),question('item-33')),true);
 assert.notEqual(questionIdentity(question()),questionIdentity(question('item-33','turn-next-0001')));
 assert.equal(sameQuestion(question('call_first'),question('call_second')),false);
 for(const mutate of [r=>r.questions[0].question+=' again',r=>r.questions[0].options.reverse(),r=>r.questions[0].allowFreeform=false,r=>r.questions[0].id=JSON.stringify(['request_user_input_async','item-33',1])]){
  const r=question('item-33');mutate(r);assert.equal(sameQuestion(question(),r),false);
 }
 const native={...question(),kind:'rpc',requestId:'native-1'};assert.equal(sameQuestion(native,{...native,requestId:'native-2'}),false);
});
async function queueFixture(t){
 const f=fixture();t.after(f.close);const pc=await f.pair(),session=await f.session(pc);await f.relay.flush();let sequence=0;
 const sync=async requests=>{const result=await f.device(pc,'questions',{sequence:++sequence,items:[{sessionId:session.id,registrationKey:session.registrationKey,known:true,requests}]});assert.equal(result.status,200);await f.relay.flush(20);};
 const cards=()=>f.database.prepare("SELECT * FROM deliveries WHERE kind='question' ORDER BY created_at,id").all();
 const reaction=async(card,eventId='Ev-answer',kind='one')=>f.relay.acceptSlackEvent({type:'event_callback',team_id:'TTEST',event_id:eventId,event:{type:'reaction_added',user:'UTEST',item_user:'UBOT',reaction:kind,item:{type:'message',channel:'CTEST',ts:card.slack_ts}}});
 return {...f,pc,session,sync,cards,reaction};
}
test('renumbering a pending question preserves one card and submits its answer once',async t=>{
 const f=await queueFixture(t);await f.sync([question()]);const first=f.cards()[0];await f.sync([question('item-33')]);assert.equal(f.cards().length,1);assert.equal(f.cards()[0].id,first.id);
 assert.deepEqual(JSON.parse(f.database.prepare('SELECT request_json FROM questions').get().request_json),question('item-33'));
 await f.reaction(first);await f.relay.flush(20);const answer=(await f.device(f.pc,'poll',{questionsVersion:1})).data.questionReplies[0];assert.ok(answer);
 await f.device(f.pc,'answer',{id:answer.id,claimToken:answer.claim_token,result:'submitted'});
 await f.sync([question('item-63')]);await f.reaction(first,'Ev-old-card','two');await f.relay.flush(20);
 assert.equal(f.cards().length,1);assert.equal(f.database.prepare('SELECT count(*) n FROM questions').get().n,1);assert.equal((await f.device(f.pc,'poll',{questionsVersion:1})).data.questionReplies.length,0);
});
test('two aliases in one frame and overlapping sync requests never create two live cards',async t=>{
 const f=await queueFixture(t);await f.sync([question(),question('item-33')]);assert.equal(f.cards().length,1);
 const make=(sequence,item)=>f.device(f.pc,'questions',{sequence,items:[{sessionId:f.session.id,registrationKey:f.session.registrationKey,known:true,requests:[question(item)]}]});
 await Promise.all([make(2,'item-63'),make(3,'item-93')]);await f.relay.flush(20);assert.equal(f.cards().length,1);assert.equal(f.database.prepare("SELECT count(*) n FROM questions WHERE state='pending'").get().n,1);
});
test('pre-fix submitted rows remain consumed after deployment instead of gaining a new identity',async t=>{
 const f=await queueFixture(t),request=question(),oldId=createHash('sha256').update(JSON.stringify([f.session.id,f.session.registrationKey,JSON.stringify(request)])).digest('hex');
 f.database.prepare("INSERT INTO questions(id,session_id,device_id,registration_key,request_json,state,created_at,updated_at,closed_at) VALUES(?,?,?,?,?,'submitted',1,1,1)").run(oldId,f.session.id,f.pc.id,f.session.registrationKey,JSON.stringify(request));
 const alias=question('item-33');f.database.prepare("INSERT INTO questions(id,session_id,device_id,registration_key,request_json,state,created_at,updated_at) VALUES(?,?,?,?,?,'pending',2,2)").run('legacy-alias',f.session.id,f.pc.id,f.session.registrationKey,JSON.stringify(alias));
 await f.sync([question('item-63')]);assert.equal(f.cards().length,0);assert.equal(f.database.prepare("SELECT count(*) n FROM questions WHERE state='pending'").get().n,0);assert.equal(f.database.prepare('SELECT count(*) n FROM questions').get().n,2);
});
test('identical wording in a different turn or with real native IDs remains a distinct question',async t=>{
 const f=await queueFixture(t);await f.sync([question()]);f.database.prepare("UPDATE questions SET state='submitted'").run();await f.sync([question('item-33','turn-next-0001')]);assert.equal(f.cards().length,2);
});
function agentFixture(){
 let state={version:1,jobs:{},watches:{}},current=question(),behavior='success';const sends=[],posts=[];
 const local={id:'session-01',conversationId:'conversation-01',mode:'watch'},remote={id:local.id,conversation_id:local.conversationId,mode:'watch',registration_key:''};
 const reply=(id,request)=>({id,session_id:local.id,conversation_id:local.conversationId,registration_key:'',request_json:JSON.stringify(request),question_index:0,answers_json:'[]',value:'Blue',claim_token:'test-claim'});
 const options={client:{post:async(path,data)=>{posts.push({path,data});return {ok:true};}},readState:async()=>structuredClone(state),saveState:async s=>{state=structuredClone(s);},registrations:async()=>[local],readInputs:async()=>({requests:[current]}),submit:async r=>{sends.push(r);if(behavior!=='success')throw Object.assign(Error('test'),behavior==='failed'?{code:'IPC_BRIDGE_NOT_RUNNING'}:{code:'IPC_DISCONNECTED',outcomeUnknown:true});return {ok:true,turnId:'turn-followup-01'};}};
 return {options,reply,sends,posts,get state(){return state;},current:v=>{current=v;},behavior:v=>{behavior=v;},snapshot:replies=>({sessions:[remote],jobs:[],questionReplies:replies})};
}
test('PC refreshes transport IDs before answering and remembers consumption across restart',async()=>{
 const f=agentFixture(),agent=new QuestionAgent(f.options);f.current(question('item-33'));
 await agent.tick(f.snapshot([f.reply('reply-first',question())]));assert.equal(f.sends.length,1);assert.deepEqual(f.sends[0].request,question('item-33'));
 f.current(question('item-63'));await new QuestionAgent(f.options).tick(f.snapshot([f.reply('reply-second',question('item-63'))]));assert.equal(f.sends.length,1);
 assert.equal(f.posts.filter(p=>p.path.endsWith('/answer')).at(-1).data.result,'stale');assert.deepEqual(f.posts.filter(p=>p.path.endsWith('/questions')).at(-1).data.items[0].requests,[]);
});
test('uncertain logical answers cannot replay through a new card; definite non-delivery may retry',async()=>{
 for(const behavior of ['uncertain','failed']){
  const f=agentFixture();f.behavior(behavior);await new QuestionAgent(f.options).tick(f.snapshot([f.reply('reply-first',question())]));
  f.current(question('item-33'));f.behavior('success');await new QuestionAgent(f.options).tick(f.snapshot([f.reply('reply-second',question('item-33'))]));
  assert.equal(f.sends.length,behavior==='uncertain'?1:2);
 }
});
