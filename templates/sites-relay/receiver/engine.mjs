import { normalizeMention,validPolicy,allowedChannel } from '../relay/ingress.mjs';

export class ReceiverEngine {
  constructor({client,inbox,now=Date.now,onQueued=()=>{}}) {Object.assign(this,{client,inbox,now,onQueued});this.snapshot=null;this.snapshotAt=0;this.retryAt=0;this.failures=0;}
  async heartbeat(connected) {
    const snapshot=await this.client.post('heartbeat',{connected,...this.inbox.stats()});
    if(!validPolicy(snapshot.policy) || typeof snapshot.statusText!=='string') throw new Error('invalid_receiver_policy');
    this.snapshot=snapshot;this.snapshotAt=this.now();
  }
  receive(envelope) {
    if(!this.snapshot) throw new Error('receiver_not_ready');
    if(envelope.type==='events_api') {
      // A new channel can appear between heartbeats. Forward owner mentions;
      // the Site authorizes the exact registered channel + thread pair.
      const event=normalizeMention(envelope.payload,this.snapshot.policy,{checkChannel:false});
      if(event && this.inbox.enqueue(event)) this.onQueued();
      return undefined;
    }
    if(envelope.type==='slash_commands' && envelope.accepts_response_payload===true) {
      const p=envelope.payload,allowed=this.snapshot.policy;
      let text='이 계정 또는 채널에는 접근 권한이 없습니다.';
      if(p?.team_id===allowed.teamId && p.user_id===allowed.ownerUserId && allowedChannel(allowed,p.channel_id)) {
        if(p.command!==allowed.command || !['','status'].includes(String(p.text||'').trim())) text=`${allowed.command} status로 PC 상태를 확인하세요. 작업 요청은 연결된 스레드에서 봇을 멘션하세요.`;
        else text=this.now()-this.snapshotAt>90_000?'Sites 연결이 지연되어 최신 PC 상태를 확인할 수 없습니다.':this.snapshot.statusText;
      }
      return {response_type:'ephemeral',text};
    }
    return undefined;
  }
  async drain({limit=20,isStopped=()=>false,timeBudgetMs=10_000}={}) {
    if(this.now()<this.retryAt) return;
    const deadline=this.now()+timeBudgetMs;
    for(let i=0;i<limit&&!isStopped()&&this.now()<deadline;i++) {
      const row=this.inbox.next();if(!row) return;
      try {
        await this.client.post('event',row.payload);
        this.inbox.delivered(row.id);this.failures=0;this.retryAt=0;
      } catch(error) {
        if([401,403,409].includes(error.status)) throw error;
        if([400,413,422].includes(error.status)) {this.inbox.failed(row.id);continue;}
        this.retryAt=this.now()+(error.status===429?error.retryAfterMs:Math.min(60_000,1000*2**Math.min(this.failures++,6)));
        throw error;
      }
    }
  }
}
