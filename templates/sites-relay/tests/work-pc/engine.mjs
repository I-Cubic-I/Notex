import {jobMatchesConnection} from './session-sync.mjs';

// Server prompts are data, never shell commands. Only locally registered Codex
// conversation IDs can be targeted. A durable journal precedes every IPC write.
const idPattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/;
const definitelyNotSent=new Set(['IPC_NO_OWNER','IPC_VERSION_MISMATCH','IPC_TRANSPORT_UNAVAILABLE','IPC_BRIDGE_NOT_RUNNING','IPC_COMMANDS_UNAVAILABLE','IPC_SESSION_NOT_REGISTERED','IPC_BUSY','IPC_EXTENSION_MISMATCH','IPC_EXTENSION_AMBIGUOUS','IPC_INVALID_ARGUMENT','IPC_CONNECT_TIMEOUT','IPC_CLOSED']);
// The Site stops polling a job after committing its completion. A lost
// response therefore needs a receipt, never a new dispatch or another upload.
export function pendingCompletions(state){
  return Object.entries(state.jobs).filter(([,j])=>j.phase==='running'&&j.completion).slice(0,50).map(([id])=>id);
}
export class AgentEngine {
  constructor({policy,outcome,client,readState,saveState,registrations,startTurn,readCompletion,readStatus,observeStatus=readStatus,isStopped=()=>false,sendCompletion,onMessage=()=>{}}) {
    Object.assign(this,{policy,outcome,client,readState,saveState,registrations,startTurn,readCompletion,readStatus,observeStatus,isStopped});
    this.message=(key,error)=>{try{onMessage(key,error);}catch{}};
    this.sendCompletion=sendCompletion??(({payload})=>client.post('/api/relay/device/completions',payload));
  }
  async tick(snapshot) {
    const state=await this.readState();
    if(!state || state.version!==1 || !state.jobs || !state.watches) throw new Error('Agent journal missing or invalid. Re-pair this PC; do not recreate its journal.');
    if(this.policy&&Array.isArray(snapshot.receipts)){
      let changed=false;
      for(const receipt of snapshot.receipts){
        const saved=state.jobs[receipt.id];
        if(saved?.phase==='running'&&saved.completion&&saved.turnId===receipt.turn_id&&saved.sessionId===receipt.session_id){
          saved.phase='completed';delete saved.completion;changed=true;
        }
      }
      if(changed)await this.saveState(state);
    }
    const local=await this.registrations();
    if(this.policy){
      // The Site removes disconnected jobs from its poll immediately. Retain
      // their turn IDs to prevent automatic watches from picking them up.
      const byId=new Map(local.map(s=>[s.id,s]));
      let changed=false;
      for(const saved of Object.values(state.jobs)){
        const current=byId.get(saved.sessionId);
        if(!current||current.pendingGrant||!['prepared','dispatching','running'].includes(saved.phase)||
           jobMatchesConnection(saved,current))continue;
        saved.phase='failed';saved.error='session_registration_changed';delete saved.completion;
        changed=true;
      }
      if(changed)await this.saveState(state);
    }
    const allowed=new Map(local.filter(s=>s.mode!=='off'&&!s.pendingGrant).map(s=>[s.id,s]));
    const remote=new Map(snapshot.sessions.map(s=>[s.id,s]));
    let active=snapshot.jobs.some(job=>['claimed','running'].includes(job.state));
    for(const job of snapshot.jobs) {
      if(this.isStopped()) return;
      const registration=allowed.get(job.session_id), session=remote.get(job.session_id);
      // A CLI edit may have committed while the previous poll was in flight.
      if(this.policy&&registration?.modeRevision>session?.mode_revision)continue;
      if(!registration || registration.conversationId!==session?.conversation_id||session.mode==='off'||(this.policy&&(registration.registrationKey??'')!==session.registration_key)) {
        await this.update(job,{state:'failed',error:'session_not_locally_registered'}); continue;
      }
      if(job.state==='uncertain') continue;
      let saved=state.jobs[job.id];
      if(!saved) {
        if(job.state!=='claimed') { await this.update(job,{state:'uncertain',error:'journal_entry_missing'}); continue; }
        if(!idPattern.test(job.id) || typeof job.prompt!=='string' || !job.prompt.trim() || job.prompt.length>20000) throw new Error('Invalid job received.');
        saved=state.jobs[job.id]={phase:'prepared',sessionId:job.session_id,...(this.outcome?{operationId:job.id,conversationId:registration.conversationId,connectionKey:registration.connectionKey??session.registration_key}:{})};
        await this.saveState(state);
        this.message('job:'+job.id);
        const activity=await this.readStatus(registration.conversationId);
        if(!activity?.available || activity.activity?.working) {
          if(!activity?.available)this.message('job:'+job.id,{code:'IPC_DISCONNECTED'});
          saved.phase='failed'; saved.error=activity?.activity?.working?'codex_busy':'codex_status_unavailable';
          await this.saveState(state); await this.update(job,{state:'failed',error:saved.error}); continue;
        }
        await this.update(job,{state:'running'});
        saved.phase='dispatching'; await this.saveState(state);
        if(this.isStopped()) return;
        try {
          const result=await this.startTurn({conversationId:registration.conversationId,text:job.prompt,...(saved.operationId?{operationId:saved.operationId}:{})});
          const turnId=result?.result?.turn?.id;
          if(!idPattern.test(turnId||'')) throw new Error('turn_id_missing');
          saved.phase='running'; saved.turnId=turnId; await this.saveState(state);
        } catch(error) {
          this.message('job:'+job.id,error);
          saved.phase=definitelyNotSent.has(error.code)&&!error.outcomeUnknown?'failed':'uncertain';
          saved.error=/^[a-zA-Z0-9_]{1,80}$/.test(error.code||'')?error.code:'execution_unconfirmed';
          if(saved.phase==='uncertain'&&saved.operationId)saved.phase='dispatching';
          await this.saveState(state);
        }
      }
      if(saved.sessionId!==job.session_id)continue;
      if(this.policy&&!jobMatchesConnection(saved,registration)){
        await this.update(job,{state:'failed',error:'session_registration_changed'});
        continue;
      }
      if(saved.phase==='dispatching'&&saved.operationId&&this.outcome){
        let result;
        try{result=await this.outcome({conversationId:registration.conversationId,operationId:saved.operationId});}
        catch{continue;}
        if(result.delivery==='dispatching')continue;
        if(result.delivery==='accepted'&&idPattern.test(result.turnId??'')){
          saved.phase='running';saved.turnId=result.turnId;delete saved.error;
          await this.saveState(state);
        }
      }
      if(['prepared','dispatching'].includes(saved.phase)) {
        saved.phase='uncertain'; saved.error='interrupted_dispatch'; await this.saveState(state);
      }
      if(['failed','uncertain'].includes(saved.phase)) { await this.update(job,{state:saved.phase,error:saved.error}); continue; }
      if(this.policy&&saved.phase==='completed')continue;
      if(saved.phase==='running' || saved.phase==='completed') {
        if(this.policy&&await this.policy(registration,saved.turnId,'job')!=='allow')continue;
        await this.update(job,{state:'running',turnId:saved.turnId});
        const completion=saved.completion || await this.readCompletion({id:registration.conversationId,turnId:saved.turnId});
        if(completion?.id===registration.conversationId && completion.turnId===saved.turnId && typeof completion.text==='string') {
          if(this.policy&&await this.policy(registration,saved.turnId,'job')!=='allow')continue;
          saved.completion={id:completion.id,turnId:completion.turnId,text:completion.text,...(typeof completion.cwd==='string'?{cwd:completion.cwd}:{})}; await this.saveState(state);
          this.message('completion:'+job.session_id+':'+saved.turnId);
          await this.sendCompletion({payload:{sessionId:job.session_id,jobId:job.id,claimToken:job.claim_token,turnId:saved.turnId,text:completion.text},completion:saved.completion,registration:{...registration,registrationKey:session.registration_key??registration.registrationKey}});
          saved.phase='completed'; delete saved.completion; await this.saveState(state);
        }
      }
    }
    // Only turns observed after local registration are eligible for desktop notices.
    for(const registration of allowed.values()) {
      const session=remote.get(registration.id);
      if(!session || !['watch','once'].includes(session.mode)) continue;
      const activity=await this.observeStatus(registration.conversationId,registration.registrationKey);
      if(activity?.available && activity.activity?.working) active=true;
      if(this.policy){
        if(session.conversation_id!==registration.conversationId||session.mode!==registration.mode||
           session.registration_key!==(registration.registrationKey??''))continue;
        // Record candidates before any lookup. A later turn cannot overwrite a
        // pending candidate, including across a restart or a disconnected broker.
        const jobs=Object.values(state.jobs).filter(j=>j.sessionId===session.id);
        const completed=[...(activity?.completedTurns??[])];
        const candidates=[registration.pendingTurnId,registration.pinnedTurnId,session.once_turn_id,...completed,
          activity?.available&&activity.activity?.working?activity.activity.turnId:null];
        for(const turnId of candidates){
          if(!idPattern.test(turnId??''))continue;
          const key=session.id+':'+turnId;
          // An explicit job owns its completion. It never needs an automatic
          // watch, and suppressing that watch is not a delivery receipt.
          if(jobs.some(j=>j.turnId===turnId))continue;
          const previous=state.watches[key];
          if(previous&&(previous.done&&!previous.discarded||previous.registrationKey===session.registration_key))continue;
          // Only a live or newly pinned candidate may follow a changed key.
          // Old pending watches outside this candidate list stay invalid.
          state.watches[key]={sessionId:session.id,conversationId:registration.conversationId,turnId,registrationKey:session.registration_key};
          await this.saveState(state);
        }
        // New events may arrive while saving. Acknowledge only this batch,
        // after the durable writes, and leave policy checks to the journal.
        for(const turnId of completed)activity.completedTurns.delete(turnId);
        continue;
      }
      let turnId=activity?.available && activity.activity?.working ? activity.activity.turnId : registration.pinnedTurnId;
      if(session.mode==='once'){
        state.onceClaims??={};const grant=`${session.id}:${session.registration_key||'legacy'}`;
        const pinned=state.onceClaims[grant]||session.once_turn_id||registration.pinnedTurnId||turnId;
        if(idPattern.test(pinned||'')&&!state.onceClaims[grant]){state.onceClaims[grant]=pinned;await this.saveState(state);}
        turnId=pinned;
      }
      if(turnId && idPattern.test(turnId) && !Object.values(state.jobs).some(j=>j.sessionId===session.id && j.turnId===turnId)) {
        const key=`${session.id}:${turnId}`;
        if(!state.watches[key]) { state.watches[key]={sessionId:session.id,conversationId:registration.conversationId,turnId,registrationKey:session.registration_key}; await this.saveState(state); }
        else if(!state.watches[key].done&&state.watches[key].registrationKey!==session.registration_key){state.watches[key].registrationKey=session.registration_key;await this.saveState(state);}
      }
    }
    for(const [key,watch] of Object.entries(state.watches)) {
      if(watch.done)continue;
      const registration=allowed.get(watch.sessionId);
      if(!registration){
        if(this.policy){watch.done=true;watch.discarded=true;await this.saveState(state);}
        continue;
      }
      const session=remote.get(watch.sessionId);
      if(this.policy){
        if(!session)continue;
        if(session.conversation_id!==watch.conversationId||registration.conversationId!==watch.conversationId||
          !['watch','once'].includes(session.mode)||registration.mode!==session.mode||
          (registration.registrationKey??'')!==session.registration_key||(watch.registrationKey??'')!==session.registration_key){
          watch.done=true;watch.discarded=true;await this.saveState(state);continue;
        }
        const jobs=Object.values(state.jobs).filter(j=>j.sessionId===watch.sessionId);
        if(jobs.some(j=>j.turnId===watch.turnId)){delete state.watches[key];await this.saveState(state);continue;}
        if(jobs.some(j=>j.phase==='dispatching'))continue;
        const decision=await this.policy(registration,watch.turnId);
        if(decision==='hold')continue;
        if(decision!=='allow'){watch.done=true;watch.discarded=true;await this.saveState(state);continue;}
        if(session.mode==='once'){
          state.onceClaims??={};
          const grant=session.id+':'+(session.registration_key||'legacy');
          const chosen=state.onceClaims[grant]||[session.once_turn_id,registration.pinnedTurnId]
            .find(turn=>turn&&!jobs.some(job=>job.turnId===turn));
          if(chosen&&chosen!==watch.turnId)continue;
          if(!state.onceClaims[grant]){state.onceClaims[grant]=watch.turnId;await this.saveState(state);}
        }
      }
      if(!session||!['watch','once'].includes(session.mode))continue;
      if(watch.registrationKey!==undefined&&watch.registrationKey!==session.registration_key){watch.done=true;await this.saveState(state);continue;}
      if(session.mode==='once'&&state.onceClaims?.[`${session.id}:${session.registration_key||'legacy'}`]!==watch.turnId)continue;
      active=true;
      if(Object.values(state.jobs).some(j=>j.sessionId===watch.sessionId && j.turnId===watch.turnId)) { watch.done=true; await this.saveState(state); continue; }
      const completion=await this.readCompletion({id:watch.conversationId,turnId:watch.turnId});
      if(!completion || completion.id!==watch.conversationId || completion.turnId!==watch.turnId) continue;
      if(this.policy&&await this.policy(registration,watch.turnId)!=='allow')continue;
      this.message('completion:'+watch.sessionId+':'+watch.turnId);
      await this.sendCompletion({payload:{sessionId:watch.sessionId,turnId:watch.turnId,text:completion.text,request:completion.inputMessages?.[0]},completion,registration:{...allowed.get(watch.sessionId),registrationKey:session.registration_key??allowed.get(watch.sessionId).registrationKey}});
      watch.done=true; await this.saveState(state);
    }
    return {active};
  }
  update(job,values) { return this.client.post('/api/relay/device/job',{id:job.id,claimToken:job.claim_token,...values}); }
}
