import {cleanQuestionRequest,requestKey,validAnswers} from './question-protocol.mjs';
import {createHash} from 'node:crypto';
import {questionIdentity,sameQuestion} from './question-identity.mjs';
const sameGrant=(s,r)=>s&&s.id===r.session_id&&s.conversationId===r.conversation_id&&s.mode!=='off'&&(s.registrationKey??'')===r.registration_key;
const notSent=new Set(['IPC_NO_OWNER','IPC_VERSION_MISMATCH','IPC_TRANSPORT_UNAVAILABLE','IPC_BRIDGE_NOT_RUNNING','IPC_QUESTIONS_UNAVAILABLE','IPC_SESSION_NOT_REGISTERED','IPC_BUSY','IPC_EXTENSION_MISMATCH','IPC_EXTENSION_AMBIGUOUS','IPC_INVALID_ARGUMENT','IPC_CONNECT_TIMEOUT','IPC_CLOSED']);
const claimKey=(sessionId,grant,request)=>createHash('sha256').update(JSON.stringify([sessionId,grant,questionIdentity(request)])).digest('hex');
const consumed=(state,key)=>state.questionClaims?.[key]&&state.questionClaims[key].phase!=='failed';
export class QuestionAgent {
  constructor({client,readState,saveState,registrations,readInputs,submit,now=Date.now,onMessage=()=>{}}){Object.assign(this,{client,readState,saveState,registrations,readInputs,submit,now});this.lastFrame='';this.sentAt=0;this.message=(key,error)=>{try{onMessage(key,error);}catch{}};}
  async state(){const s=await this.readState();if(s?.version!==1||!s.jobs||!s.watches)throw new Error('Question journal unavailable');s.questionReplies??={};s.questionClaims??={};return s;}
  async tick(snapshot){
    for(const a of snapshot.questionReplies??[]){
      const state=await this.state();let saved=state.questionReplies[a.id];
      if(saved?.phase==='dispatching'){saved={phase:'done',result:'uncertain'};state.questionReplies[a.id]=saved;await this.saveState(state);}
      if(!saved){
        let result='failed',turnId,request,diagnostic=false;
        try{
          request=cleanQuestionRequest(JSON.parse(a.request_json));
          const answers=JSON.parse(a.answers_json),index=a.question_index;
          if(!request||!Number.isInteger(index)||index<0||index>=request.questions.length||!Array.isArray(answers)||answers.length!==index)throw new Error('Invalid question reply');
          answers.push(a.value);
          const partial={...request,questions:request.questions.slice(0,index+1)};
          if(!validAnswers(partial,answers))throw new Error('Invalid answers');
          const local=(await this.registrations()).find(s=>s.id===a.session_id);
          const claim=claimKey(a.session_id,a.registration_key,request);
          if(!sameGrant(local,a)||consumed(state,claim)){result='stale';}
          else {
            diagnostic=true;this.message('answer:'+a.id);
            const fresh=await this.readInputs({conversationId:a.conversation_id});
            const current=fresh.requests?.map(cleanQuestionRequest).find(q=>q&&sameQuestion(q,request));
            if(!current||!sameGrant((await this.registrations()).find(s=>s.id===a.session_id),a))result='stale';
            else if(index<request.questions.length-1)result='accepted';
            else {
              state.questionReplies[a.id]={phase:'dispatching'};state.questionClaims[claim]={phase:'dispatching'};await this.saveState(state);
              try{
                const reply=await this.submit({conversationId:a.conversation_id,request:current,answers});
                if(reply?.ok!==true)throw Object.assign(new Error('Unconfirmed answer'),{outcomeUnknown:true});
                result='submitted';turnId=reply.turnId;
                if(turnId&&turnId!==request.turnId)state.jobs['question-'+a.id]={phase:'running',sessionId:a.session_id,turnId};
              }catch(error){this.message('answer:'+a.id,error);result=error.code==='IPC_STALE_QUESTION'?'stale':notSent.has(error.code)&&!error.outcomeUnknown?'failed':'uncertain';}
              state.questionClaims[claim]={phase:result};
            }
          }
        }catch(error){if(diagnostic)this.message('answer:'+a.id,error);result='failed';}
        saved=state.questionReplies[a.id]={phase:'done',result,...(turnId?{turnId}:{})};await this.saveState(state);
      }
      await this.client.post('/api/relay/device/answer',{id:a.id,claimToken:a.claim_token,result:saved.result,...(saved.turnId?{turnId:saved.turnId}:{})});
    }
    const state=await this.state(),items=[];let active=false;
    state.questionSeen??={};
    for(const remote of snapshot.sessions??[]){
      const local=(await this.registrations()).find(s=>s.id===remote.id);
      const r={session_id:remote.id,conversation_id:remote.conversation_id,registration_key:remote.registration_key};
      if(!sameGrant(local,r)||remote.mode==='off')continue;
      let known=false,requests=[];
      try{const frame=await this.readInputs({conversationId:remote.conversation_id});if(Array.isArray(frame?.requests)){known=true;requests=frame.requests.map(cleanQuestionRequest).filter(Boolean).slice(0,5);}}catch{}
      const seen=state.questionSeen[remote.id];
      requests=requests.filter(q=>!consumed(state,claimKey(remote.id,remote.registration_key,q))&&(['watch','once'].includes(remote.mode)||snapshot.jobs?.some(j=>j.session_id===remote.id&&j.turn_id===q.turnId&&['claimed','running'].includes(j.state))||(seen?.grant===remote.registration_key&&seen.keys.includes(requestKey(q)))));
      for(const q of requests)if(seen?.grant!==remote.registration_key||!seen.keys.includes(requestKey(q)))this.message('question:'+remote.id+':'+createHash('sha256').update(requestKey(q)).digest('hex'));
      while(Buffer.byteLength(JSON.stringify(requests),'utf8')>450000)requests.pop();
      if(known)state.questionSeen[remote.id]={grant:remote.registration_key,keys:requests.map(requestKey)};
      active||=requests.length>0;
      items.push({sessionId:remote.id,registrationKey:remote.registration_key,known,requests});
    }
    const frame=JSON.stringify(items);
    if(frame!==this.lastFrame||this.now()-this.sentAt>=60000){
      state.questionSequence=(state.questionSequence??0)+1;await this.saveState(state);
      // Send each conversation separately to keep request bodies bounded.
      for(const item of items)await this.client.post('/api/relay/device/questions',{sequence:state.questionSequence,items:[item]});
      this.lastFrame=frame;this.sentAt=this.now();
    }
    return {active};
  }
}
