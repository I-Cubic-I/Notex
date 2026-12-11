import {pendingUserInputs} from '../vendor/user-input.mjs';
import {cleanQuestionRequest,requestKey,validAnswers} from '../question-protocol.mjs';
const fault=(code,unknown=false)=>Object.assign(new Error(code),{code,outcomeUnknown:unknown});
const key=id=>JSON.stringify([typeof id,id]);
const replyText=items=>items?.filter(i=>i.type==='text').map(i=>i.text).join('\n');
function replyIds(text){
  const match=/^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(text||'');
  if(!match)return [];
  try{const rows=JSON.parse(match[1]);return (Array.isArray(rows)?rows:[rows]).filter(r=>typeof r.questionItemId==='string'&&typeof r.answer==='string').map(r=>r.questionItemId);}catch{return [];}
}
export class BridgeQuestions {
  constructor(router){this.router=router;this.rpc=new Map();this.deliveries=new Map();this.frontendAsync=new Map();this.latestTurns=new Map();this.generation=0;}
  rememberTurn(id,turnId){
    if(typeof id!=='string'||typeof turnId!=='string')return;
    this.latestTurns.delete(id);this.latestTurns.set(id,turnId);
    if(this.latestTurns.size>1000)this.latestTurns.delete(this.latestTurns.keys().next().value);
  }
  answered(id,turnId){return this.frontendAsync.get(JSON.stringify([id,turnId]));}
  rememberAnswers(id,turnId,ids){
    if(typeof id!=='string'||typeof turnId!=='string'||!ids.length)return;
    const scope=JSON.stringify([id,turnId]),answered=this.answered(id,turnId)??new Set();
    for(const questionId of ids)answered.add(questionId);
    this.frontendAsync.delete(scope);this.frontendAsync.set(scope,answered);
    if(this.frontendAsync.size>1000)this.frontendAsync.delete(this.frontendAsync.keys().next().value);
  }
  changed(id){this.generation++;this.router.emit('changed',id);}
  backend(m){
    if(m.method==='item/tool/requestUserInput'){
      const id=m.params?.threadId,requests=pendingUserInputs({id,requests:[m]},id);
      if(requests?.length&&this.rpc.size<100){
        const request=cleanQuestionRequest({...requests[0],requestId:JSON.stringify([this.router.prefix,m.id]),kind:'rpc'});
        if(request){this.rpc.set(key(m.id),{threadId:id,rawId:m.id,request});this.changed(id);}
      }
    }
    if(m.method==='serverRequest/resolved'){
      const k=key(m.params?.requestId),record=this.rpc.get(k);
      if(record?.threadId===m.params?.threadId){this.rpc.delete(k);this.changed(record.threadId);}
      const pending=this.deliveries.get(k);if(pending?.threadId===m.params?.threadId){this.deliveries.delete(k);clearTimeout(pending.timer);pending.resolve({ok:true});}
    }
    if(['turn/started','turn/completed','thread/closed'].includes(m.method)){
      for(const [k,r] of this.rpc)if(r.threadId===m.params?.threadId){this.rpc.delete(k);this.changed(r.threadId);}
      if(m.method==='thread/closed'){
        this.latestTurns.delete(m.params?.threadId);
        for(const scope of this.frontendAsync.keys())if(JSON.parse(scope)[0]===m.params?.threadId)this.frontendAsync.delete(scope);
      }else this.rememberTurn(m.params?.threadId,m.params?.turn?.id);
    }
  }
  frontend(m){
    if(!m.method&&m.id!==undefined){
      const k=key(m.id),r=this.rpc.get(k);
      if(r){this.rpc.delete(k);this.changed(r.threadId);}
      // A Slack response already owns this exact server request. The editor
      // still receives serverRequest/resolved, but cannot answer it twice.
      if(this.deliveries.has(k))return false;
    }
    if(['turn/start','turn/steer'].includes(m.method)){
      this.generation++;
      const id=m.params?.threadId,turnId=m.params?.expectedTurnId??this.latestTurns.get(id);
      this.rememberAnswers(id,turnId,replyIds(replyText(m.params?.input)));
    }
    return true;
  }
  async read(id){
    const r=this.router;if(!await r.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED');
    if(!await r.owns(id))throw fault('IPC_NO_OWNER');
    const page=await r.request('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'full'});
    if(!Array.isArray(page?.data)||page.data.length>1)throw fault('IPC_INVALID_FRAME');
    const turn=page.data[0],requests=[...this.rpc.values()].filter(x=>x.threadId===id).map(x=>x.request);
    if(turn&&Array.isArray(turn.items)&&turn.items.length<=10000){
      this.rememberTurn(id,turn.id);
      const answered=new Set(this.answered(id,turn.id)),seen=new Set();
      // Snapshot item numbers repeat across turns and conversations. A reply
      // starting this turn belongs to an earlier question, not a new one below it.
      for(const item of turn.items){
        if(item.type==='agentMessage'&&Array.isArray(item.questions))item.questions.forEach((_,i)=>seen.add(JSON.stringify(['request_user_input_async',item.id,i])));
        if(item.type==='userMessage'||(item.type==='steeringUserMessage'&&(item.status==='accepted'||item.steerAcknowledged===true)))for(const q of replyIds(replyText(item.content??item.input)))if(seen.has(q))answered.add(q);
      }
      for(const item of turn.items){
        if(item.type!=='agentMessage'||typeof item.id!=='string'||!Array.isArray(item.questions)||!item.questions.length)continue;
        const questions=item.questions.map((q,i)=>({id:JSON.stringify(['request_user_input_async',item.id,i]),question:q.title,options:q.options==null?[]:Array.isArray(q.options)?q.options.map(label=>({label,description:''})):null,allowFreeform:true,isSecret:q.isSecret,isMultiSelect:q.isMultiSelect}));
        // Native partial replies retire only their corresponding questions.
        const remaining=questions.filter(q=>!answered.has(q.id));if(!remaining.length)continue;
        const request=cleanQuestionRequest({requestId:JSON.stringify(['async',turn.id,item.id]),turnId:turn.id,kind:'async',questions:remaining});if(request)requests.push(request);
      }
    }
    if(!await r.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED');
    return {requests:requests.slice(0,20)};
  }
  async answer(id,request,answers){
    if(this.router.starting.has(id))throw fault('IPC_BUSY');
    this.router.starting.add(id);
    try{return await this.deliver(id,request,answers);}finally{this.router.starting.delete(id);}
  }
  async deliver(id,request,answers){
    request=cleanQuestionRequest(request);if(!request||!validAnswers(request,answers))throw fault('IPC_INVALID_ARGUMENT');
    const r=this.router,fresh=await this.read(id);
    if(!fresh.requests.some(q=>requestKey(q)===requestKey(request)))throw fault('IPC_STALE_QUESTION');
    if(!await r.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED');
    if([...r.frontendTurns.values()].includes(id))throw fault('IPC_STALE_QUESTION');
    if(request.kind==='rpc'){
      const pair=[...this.rpc.entries()].find(([,v])=>v.threadId===id&&requestKey(v.request)===requestKey(request));
      if(!pair)throw fault('IPC_STALE_QUESTION');const [k,record]=pair;
      if(this.deliveries.has(k))throw fault('IPC_STALE_QUESTION');
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{this.deliveries.delete(k);reject(fault('IPC_OUTCOME_UNKNOWN',true));},r.timeoutMs);
        this.deliveries.set(k,{threadId:id,resolve,reject,timer});this.rpc.delete(k);this.changed(id);
        try{r.sendBackend(JSON.stringify({id:record.rawId,result:{answers:Object.fromEntries(request.questions.map((q,i)=>[q.id,{answers:[answers[i]]}]))}})+'\n');}
        catch{this.deliveries.delete(k);clearTimeout(timer);reject(fault('IPC_OUTCOME_UNKNOWN',true));}
      });
    }
    // Async question replies use the same envelope as the installed editor.
    // Active turns receive steering; an idle original conversation receives
    // its answer as a follow-up, without creating/resuming another thread.
    const generation=this.generation,status=await r.status(id);
    if(status.turns[0]?.turnId!==request.turnId||generation!==this.generation||[...r.frontendTurns.values()].includes(id))throw fault('IPC_STALE_QUESTION');
    if(!await r.isRegistered(id)||generation!==this.generation)throw fault('IPC_STALE_QUESTION');
    const text='<send_user_message_question_reply>\n'+JSON.stringify(request.questions.map((q,i)=>({questionItemId:q.id,question:q.question,answer:answers[i]})))+'\n</send_user_message_question_reply>';
    if(text.length>100000)throw fault('IPC_INVALID_ARGUMENT');
    if(!['active','idle'].includes(status.threadRuntimeStatus.type)||request.questions.some(q=>this.answered(id,request.turnId)?.has(q.id)))throw fault('IPC_STALE_QUESTION');
    this.rememberAnswers(id,request.turnId,request.questions.map(q=>q.id));this.generation++;
    const input=[{type:'text',text,text_elements:[]}];let result;
    if(status.threadRuntimeStatus.type==='active')result=await r.request('turn/steer',{threadId:id,expectedTurnId:request.turnId,input},true);
    else if(status.threadRuntimeStatus.type==='idle')result=await r.request('turn/start',{threadId:id,input},true);
    else throw fault('IPC_STALE_QUESTION');
    const turnId=result?.turn?.id??result?.turnId;
    if(typeof turnId!=='string')throw fault('IPC_OUTCOME_UNKNOWN',true);
    return {ok:true,turnId};
  }
  close(){for(const p of this.deliveries.values()){clearTimeout(p.timer);p.reject(fault('IPC_OUTCOME_UNKNOWN',true));}this.deliveries.clear();this.rpc.clear();this.frontendAsync.clear();this.latestTurns.clear();}
}
