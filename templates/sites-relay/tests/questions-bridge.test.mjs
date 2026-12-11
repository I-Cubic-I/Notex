import test from 'node:test';
import assert from 'node:assert/strict';
import {AppServerRouter} from '../../../skills/notex-install/assets/agent/bridge/router.mjs';
const id='conversation-0001',turnId='turn-question-01';
function fixture(t,{active=false,timeoutMs=100}={}){
 let registered=true,items=[{id:'message-01',type:'agentMessage',questions:[{title:'Choose',options:['A','B']},{title:'Name'}]}],latest=turnId;
 const backend=[],frontend=[];
 const router=new AppServerRouter({isRegistered:async()=>registered,timeoutMs,sendFrontend:s=>frontend.push(JSON.parse(s)),sendBackend:s=>{
  const m=JSON.parse(s);backend.push(m);if(!m.method)return;
  let result;
  if(m.method==='thread/loaded/list')result={data:[id]};
  if(m.method==='thread/read')result={thread:{id,status:{type:active?'active':'idle'}}};
  if(m.method==='thread/turns/list')result={data:[{id:latest,status:active?'inProgress':'completed',items}]};
  if(m.method==='turn/start')result={turn:{id:'turn-continued-01'}};
  if(m.method==='turn/steer')result={turnId};
  if(result)queueMicrotask(()=>router.fromBackend(JSON.stringify({id:m.id,result})));
 }});router.initialized=true;t.after(()=>router.close());
 return {router,backend,frontend,setItems:v=>{items=v;},setLatest:v=>{latest=v;},revoke:()=>{registered=false;},rpc:(rpcId=7,questions=[{id:'colour',question:'Colour?',options:[{label:'Blue',description:''}],isOther:false}])=>router.fromBackend(JSON.stringify({id:rpcId,method:'item/tool/requestUserInput',params:{threadId:id,turnId,questions}}))};
}
test('bridge publishes only structured public questions and returns native asynchronous IDs',async t=>{
 const f=fixture(t),r=await f.router.questions.read(id);assert.equal(r.requests.length,1);assert.equal(r.requests[0].questions[0].id,JSON.stringify(['request_user_input_async','message-01',0]));assert.ok(r.requests[0].questions.every(q=>q.allowFreeform));
 f.setItems([{id:'private',type:'agentMessage',text:'do not copy',questions:[{title:'Password',isSecret:true}]}]);assert.deepEqual((await f.router.questions.read(id)).requests,[]);
 f.router.fromBackend(JSON.stringify({id:20,method:'item/commandExecution/requestApproval',params:{threadId:id,turnId,command:'private'}}));assert.deepEqual((await f.router.questions.read(id)).requests,[]);
});
for(const active of [false,true])test(`async reply uses native ${active?'steering':'follow-up'} in the same original conversation`,async t=>{
 const f=fixture(t,{active}),[r]=(await f.router.questions.read(id)).requests,result=await f.router.questions.answer(id,r,['B','Test']);assert.equal(result.ok,true);
 const sent=f.backend.find(m=>m.method===(active?'turn/steer':'turn/start'));assert.equal(sent.params.threadId,id);assert.equal(sent.params.expectedTurnId,active?turnId:undefined);
 const text=sent.params.input[0].text;assert.match(text,/^<send_user_message_question_reply>/);assert.match(text,/"answer":"Test"/);assert.deepEqual((await f.router.questions.read(id)).requests,[]);
 await assert.rejects(f.router.questions.answer(id,r,['B','Test']),{code:'IPC_STALE_QUESTION'});assert.equal(f.backend.filter(m=>['turn/start','turn/steer'].includes(m.method)).length,1);
});
test('native partial answers retire only the answered async question',async t=>{
 const f=fixture(t),[r]=(await f.router.questions.read(id)).requests;
 f.router.fromFrontend(JSON.stringify({id:'editor-answer',method:'turn/steer',params:{threadId:id,input:[{type:'text',text:'<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:r.questions[0].id,answer:'A'}])+'\n</send_user_message_question_reply>'}]}}));
 const remaining=(await f.router.questions.read(id)).requests[0];assert.equal(remaining.questions.length,1);assert.equal(remaining.questions[0].question,'Name');await assert.rejects(f.router.questions.answer(id,r,['A','X']),{code:'IPC_STALE_QUESTION'});
});

test('answering an earlier turn never hides a new question with the same snapshot item number',async t=>{
 const f=fixture(t);f.setItems([{id:'item-3',type:'agentMessage',questions:[{title:'Colour?',options:['Blue','Green']}]}]);
 const [first]=(await f.router.questions.read(id)).requests;await f.router.questions.answer(id,first,['Blue']);
 f.setLatest('turn-question-02');const next=await f.router.questions.read(id);
 assert.equal(next.requests.length,1);assert.equal(next.requests[0].turnId,'turn-question-02');
 assert.equal(next.requests[0].questions[0].id,first.questions[0].id);
});

test('native answers in another conversation never hide this conversation snapshot question',async t=>{
 const f=fixture(t),[request]=(await f.router.questions.read(id)).requests;
 f.router.fromFrontend(JSON.stringify({id:'other-answer',method:'turn/steer',params:{threadId:'conversation-other',expectedTurnId:turnId,input:[{type:'text',text:'<send_user_message_question_reply>'+JSON.stringify(request.questions.map(q=>({questionItemId:q.id,answer:'A'})))+'</send_user_message_question_reply>'}]}}));
 assert.equal((await f.router.questions.read(id)).requests[0].questions.length,2);
});
test('persisted accepted native answers are recognized after bridge restart',async t=>{
 const f=fixture(t),[r]=(await f.router.questions.read(id)).requests;
 f.setItems([{id:'message-01',type:'agentMessage',questions:[{title:'Choose',options:['A','B']},{title:'Name'}]},{type:'steeringUserMessage',status:'accepted',input:[{type:'text',text:'<send_user_message_question_reply>'+JSON.stringify(r.questions.map(q=>({questionItemId:q.id,answer:'A'})))+'</send_user_message_question_reply>'}]}]);assert.deepEqual((await f.router.questions.read(id)).requests,[]);
});

test('a follow-up reply to the previous turn never consumes a new question with a reused item number',async t=>{
 const f=fixture(t),question={id:'item-3',type:'agentMessage',questions:[{title:'Choose',options:['A','B']}]};
 f.setItems([question]);const [first]=(await f.router.questions.read(id)).requests;
 const input=[{type:'text',text:'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:first.questions[0].id,answer:'A'}])+'</send_user_message_question_reply>'}];
 f.router.fromFrontend(JSON.stringify({id:'native-follow-up',method:'turn/start',params:{threadId:id,input}}));
 assert.deepEqual((await f.router.questions.read(id)).requests,[]);
 f.setLatest('turn-question-02');f.setItems([{type:'userMessage',content:input},question]);
 assert.equal((await f.router.questions.read(id)).requests.length,1);
});

test('a native answer with an explicit older turn cannot consume this turn question',async t=>{
 const f=fixture(t),[request]=(await f.router.questions.read(id)).requests;
 f.router.fromFrontend(JSON.stringify({id:'old-turn-answer',method:'turn/steer',params:{threadId:id,expectedTurnId:'turn-question-older',input:[{type:'text',text:'<send_user_message_question_reply>'+JSON.stringify(request.questions.map(q=>({questionItemId:q.id,answer:'A'})))+'</send_user_message_question_reply>'}]}}));
 assert.equal((await f.router.questions.read(id)).requests[0].questions.length,2);
});
test('a newer turn, registration revocation and concurrent answer do not dispatch stale input',async t=>{
 const f=fixture(t),[r]=(await f.router.questions.read(id)).requests;f.setLatest('turn-new-0001');await assert.rejects(f.router.questions.answer(id,r,['A','X']),{code:'IPC_STALE_QUESTION'});
 f.setLatest(turnId);const results=await Promise.allSettled([f.router.questions.answer(id,r,['A','X']),f.router.questions.answer(id,r,['B','Y'])]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.backend.filter(m=>m.method==='turn/start').length,1);
 f.revoke();await assert.rejects(f.router.questions.read(id),{code:'IPC_SESSION_NOT_REGISTERED'});
});
test('blocking request is answered once with its original RPC ID and confirmed by resolution',async t=>{
 const f=fixture(t);f.setItems([]);f.rpc();const [r]=(await f.router.questions.read(id)).requests;const promise=f.router.questions.answer(id,r,['Blue']);
 await new Promise(resolve=>setImmediate(resolve));const response=f.backend.find(m=>m.id===7);assert.deepEqual(response,{id:7,result:{answers:{colour:{answers:['Blue']}}}});
 f.router.fromFrontend(JSON.stringify({id:7,result:{answers:{colour:{answers:['Other']}}}}));assert.equal(f.backend.filter(m=>m.id===7).length,1);
 f.router.fromBackend(JSON.stringify({method:'serverRequest/resolved',params:{threadId:id,requestId:7}}));assert.deepEqual(await promise,{ok:true});assert.equal(f.frontend.at(-1).method,'serverRequest/resolved');
});
test('native blocking response or turn completion invalidates old Slack answers',async t=>{
 const f=fixture(t);f.setItems([]);f.rpc('rpc-string');let [r]=(await f.router.questions.read(id)).requests;
 f.router.fromFrontend(JSON.stringify({id:'rpc-string',result:{answers:{colour:{answers:['Blue']}}}}));await assert.rejects(f.router.questions.answer(id,r,['Blue']),{code:'IPC_STALE_QUESTION'});
 f.rpc(8);[r]=(await f.router.questions.read(id)).requests;f.router.fromBackend(JSON.stringify({method:'turn/completed',params:{threadId:id,turn:{id:turnId}}}));await assert.rejects(f.router.questions.answer(id,r,['Blue']),{code:'IPC_STALE_QUESTION'});
});
test('unconfirmed blocking delivery times out and cannot be automatically replayed',async t=>{
 const f=fixture(t,{timeoutMs:20});f.setItems([]);f.rpc();const [r]=(await f.router.questions.read(id)).requests;await assert.rejects(f.router.questions.answer(id,r,['Blue']),{code:'IPC_OUTCOME_UNKNOWN',outcomeUnknown:true});await assert.rejects(f.router.questions.answer(id,r,['Blue']),{code:'IPC_STALE_QUESTION'});assert.equal(f.backend.filter(m=>m.id===7).length,1);
});
