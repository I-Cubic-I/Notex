import {formatProgressStatus} from './progress.mjs';
const id=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(value);
const grant=s=>`${s.id}:${s.registration_key||'legacy'}`;
const identity=s=>JSON.stringify([s?.id,s?.conversationId,s?.mode,s?.registrationKey,s?.pinnedTurnId]);
export class ActivityReporter {
  constructor({policy,client,readState,saveState,registrations,current,readProgress,now=Date.now,enabled=true}){Object.assign(this,{policy,client,readState,saveState,registrations,current,readProgress,now,enabled});}
  async tick(snapshot) {
    const state=await this.readState();
    if(state?.version!==1||!state.jobs||!state.watches)throw new Error('Agent journal unavailable.');
    state.activityFrames??={};
    const local=await this.registrations(),byId=new Map(local.map(s=>[s.id,s])),desired=new Map();
    for(const session of snapshot.sessions){
      const registration=byId.get(session.id),old=state.activityFrames[session.id];
      let frame={sessionId:session.id,registrationKey:session.registration_key??'',status:''};
      if(this.enabled&&registration&&registration.mode!=='off'&&session.mode!=='off'&&registration.conversationId===session.conversation_id&&(!registration.registrationKey||registration.registrationKey===frame.registrationKey)){
        const activity=this.current(registration.conversationId);
        if(activity.known&&activity.working&&id(activity.turnId)){
          const turnId=activity.turnId;
          const job=snapshot.jobs.find(j=>j.session_id===session.id&&['claimed','running'].includes(j.state)&&state.jobs[j.id]?.phase==='running'&&state.jobs[j.id].turnId===turnId);
          const once=state.onceClaims?.[grant(session)]||session.once_turn_id||registration.pinnedTurnId;
          const automatic=['watch','once'].includes(registration.mode)&&['watch','once'].includes(session.mode)&&(session.mode!=='once'||once===turnId)&&!state.watches[`${session.id}:${turnId}`]?.done;
          if((job||automatic)&&(!this.policy||await this.policy(registration,turnId,job?'job':'auto')==='allow')){
            const observedStartedAt=old?.turnId===turnId&&old.registrationKey===frame.registrationKey?old.observedStartedAt:new Date(this.now()).toISOString();
            let progress;try{progress=await this.readProgress({id:registration.conversationId,turnId});}catch{/* Public status can still use the observed start time. */}
            if(progress?.id!==registration.conversationId||progress?.turnId!==turnId)progress=undefined;
            const fresh=(await this.registrations()).find(s=>s.id===session.id),current=this.current(registration.conversationId);
            if(identity(fresh)===identity(registration)&&current.known&&current.working&&current.turnId===turnId&&!progress?.complete){
              frame={...frame,turnId,source:job?'job':'auto',...(job?{jobId:job.id,claimToken:job.claim_token}:{}),
                status:formatProgressStatus(progress,{now:this.now(),waiting:Boolean(current.waiting),fallbackStartedAt:observedStartedAt}),observedStartedAt};
            }
          }
        }
      }
      if(frame.status||old?.status||old?.sentAt===0)desired.set(session.id,frame);
    }
    const pending=[...desired.values()].filter(frame=>{
      const old=state.activityFrames[frame.sessionId];
      return !old||old.sentAt===0||old.registrationKey!==frame.registrationKey||old.turnId!==frame.turnId||old.status!==frame.status||old.source!==frame.source||(frame.status&&this.now()-old.sentAt>=30000);
    });
    for(let start=0;start<pending.length;start+=100){
      const frames=pending.slice(start,start+100),sequence=(state.activitySequence??0)+1;
      if(!Number.isSafeInteger(sequence)||sequence<1)throw new Error('Invalid activity journal sequence.');
      state.activitySequence=sequence;
      for(const {claimToken,...frame} of frames)state.activityFrames[frame.sessionId]={...frame,sentAt:0};
      await this.saveState(state);
      if(this.policy)for(const frame of frames){
        if(frame.status&&await this.policy(byId.get(frame.sessionId),frame.turnId,frame.source)!=='allow'){
          delete frame.turnId;delete frame.jobId;delete frame.source;delete frame.claimToken;frame.status='';
          state.activityFrames[frame.sessionId]={...frame,sentAt:0};
        }
      }
      await this.client.post('/api/relay/device/activity',{sequence,items:frames.map(({observedStartedAt,...item})=>item)});
      for(const frame of frames)state.activityFrames[frame.sessionId].sentAt=this.now();
      await this.saveState(state);
    }
  }
}
