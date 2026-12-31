// The Site records the first mode revision after a disconnect. On an
// older Site only a single consecutive edit proves there was no missed off.
export function sameConnection(local,next,first){
  const previous=local.modeRevision??0;
  return Number.isSafeInteger(next)&&next>previous&&
    (first===undefined?next===previous+1:Number.isSafeInteger(first)&&first>=0&&first<=previous);
}

export function jobMatchesConnection(job,registration){
  const key=job.connectionKey??job.registrationKey;
  return job.sessionId===registration.id&&registration.mode!=='off'&&job.error!=='session_registration_changed'&&
    (job.conversationId===undefined||job.conversationId===registration.conversationId)&&
    (key===undefined||key===(registration.connectionKey??registration.registrationKey??''));
}

// The Site may change the mode of an already paired local conversation. Never
// create a local registration from a remote row or overwrite a newer CLI edit.
export async function syncSessionModes(snapshot,{registrations,saveRegistrations,readStatus,prodexy}) {
  const observations=new Map();
  for(const r of snapshot.sessions??[]){
    if(['watch','once'].includes(r.mode)&&Number.isSafeInteger(r.mode_revision)&&r.mode_revision>0){
      const local=(await registrations()).find(s=>s.id===r.id&&s.conversationId===r.conversation_id);
      if(local&&(!prodexy||(!local.pendingGrant&&local.mode!=='off'&&sameConnection(local,r.mode_revision,r.connection_revision)))&&r.mode_revision>(local.modeRevision??0)&&r.registration_key!==local.registrationKey){
        let status;try{status=await readStatus(r.conversation_id);}catch{}
        if(status?.available&&status.activity?.working)observations.set(r.id,status.activity.turnId);
      }
    }
  }
  const local=await registrations();let changed=false;
  for(const r of snapshot.sessions??[]){
    const s=local.find(s=>s.id===r.id&&s.conversationId===r.conversation_id);
    if(!s||!Number.isSafeInteger(r.mode_revision)||r.mode_revision<0||r.mode_revision<=(s.modeRevision??0)||!['watch','once','mute','off'].includes(r.mode)||typeof r.registration_key!=='string')continue;
    if(prodexy){
      if(r.mode==='off'||(r.connection_revision!==undefined&&!sameConnection(s,r.mode_revision,r.connection_revision))){
        // A reconnect whose response was lost cannot grant access by polling.
        prodexy.revoke(s.conversationId);
        delete s.pendingGrant;delete s.connectionKey;delete s.pinnedTurnId;delete s.pendingTurnId;
        s.mode='off';s.registrationKey=r.registration_key;s.modeRevision=r.mode_revision;changed=true;
        continue;
      }
      if(s.mode==='off'||s.pendingGrant)continue;
      // Notification settings rotate their key. An accepted job belongs to
      // this uninterrupted local connection, which ends on disconnect.
      s.connectionKey??=s.registrationKey??'';
      if(s.registrationKey!==r.registration_key){
        delete s.pinnedTurnId;delete s.pendingTurnId;
        const turnId=r.once_turn_id||observations.get(r.id);
        if(['watch','once'].includes(r.mode)&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(turnId??'')){
          let origin;
          try{origin=await prodexy.ipc.turnOrigin({conversationId:s.conversationId,turnId});}catch{}
          if(['editor','self'].includes(origin))s.pinnedTurnId=turnId;
          else if(origin!=='other')s.pendingTurnId=turnId;
        }
      }
    }else if(s.registrationKey!==r.registration_key){delete s.pinnedTurnId;const turn=r.once_turn_id||observations.get(r.id);if(/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(turn??''))s.pinnedTurnId=turn;}
    s.mode=r.mode;s.registrationKey=r.registration_key;s.modeRevision=r.mode_revision;changed=true;
  }
  if(changed)await saveRegistrations(local);
}
