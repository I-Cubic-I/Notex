// The Site may change the mode of an already paired local conversation. Never
// create a local registration from a remote row or overwrite a newer CLI edit.
export async function syncSessionModes(snapshot,{registrations,saveRegistrations,readStatus}) {
  const observations=new Map();
  for(const r of snapshot.sessions??[]){
    if(['watch','once'].includes(r.mode)&&Number.isSafeInteger(r.mode_revision)&&r.mode_revision>0){
      const local=(await registrations()).find(s=>s.id===r.id&&s.conversationId===r.conversation_id);
      if(local&&r.mode_revision>(local.modeRevision??0)&&r.registration_key!==local.registrationKey){
        let status;try{status=await readStatus(r.conversation_id);}catch{}
        if(status?.available&&status.activity?.working)observations.set(r.id,status.activity.turnId);
      }
    }
  }
  const local=await registrations();let changed=false;
  for(const r of snapshot.sessions??[]){
    const s=local.find(s=>s.id===r.id&&s.conversationId===r.conversation_id);
    if(!s||!Number.isSafeInteger(r.mode_revision)||r.mode_revision<0||r.mode_revision<=(s.modeRevision??0)||!['watch','once','mute','off'].includes(r.mode)||typeof r.registration_key!=='string')continue;
    if(s.registrationKey!==r.registration_key){delete s.pinnedTurnId;const turn=r.once_turn_id||observations.get(r.id);if(/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(turn??''))s.pinnedTurnId=turn;}
    s.mode=r.mode;s.registrationKey=r.registration_key;s.modeRevision=r.mode_revision;changed=true;
  }
  if(changed)await saveRegistrations(local);
}
