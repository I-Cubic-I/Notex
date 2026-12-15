import { normalizeMention,normalizeReaction,projectAction,normalizeCommand,validPolicy,allowedChannel,channelCommandHelp } from '../relay/ingress.mjs';

export class ReceiverEngine {
  constructor({client,inbox,now=Date.now,onQueued=()=>{}}) {Object.assign(this,{client,inbox,now,onQueued});this.snapshot=null;this.snapshotAt=0;this.retryAt=0;this.failures=0;}
  async heartbeat(connected) {
    const snapshot=await this.client.post('heartbeat',{connected,...this.inbox.stats()});
    if(!validPolicy(snapshot.policy) || typeof snapshot.statusText!=='string') throw new Error('invalid_receiver_policy');
    this.snapshot=snapshot;this.snapshotAt=this.now();
  }
  receive(envelope) {
    if(!this.snapshot) throw new Error('receiver_not_ready');
    if(envelope.type==='interactive') {
      const action=projectAction(envelope.payload,this.snapshot.policy);
      if(action && this.inbox.enqueue(action)) this.onQueued();
      return undefined;
    }
    if(envelope.type==='events_api') {
      // A new channel can appear between heartbeats. Forward owner mentions;
      // the Site authorizes the exact registered channel + thread pair.
      const event=normalizeMention(envelope.payload,this.snapshot.policy,{checkChannel:false})||normalizeReaction(envelope.payload,this.snapshot.policy,{checkChannel:false});
      if(event && this.inbox.enqueue(event)) this.onQueued();
      return undefined;
    }
    if(envelope.type==='slash_commands' && envelope.accepts_response_payload===true) {
      const p=envelope.payload,allowed=this.snapshot.policy;
      let text='이 계정 또는 채널에는 접근 권한이 없습니다.';
      if(p?.team_id===allowed.teamId && p.user_id===allowed.ownerUserId && allowedChannel(allowed,p.channel_id)) {
        const input=String(p.text||'').trim();
        if(p.command!==allowed.command)text='등록된 Notex 명령을 사용해 주세요.';
        else if(input==='')text=this.now()-this.snapshotAt>90_000?'Sites 연결이 지연되어 최신 PC 상태를 확인할 수 없습니다.':this.snapshot.statusText;
        else if(input!=='list')text=channelCommandHelp(allowed.command);
        else {
          const command=typeof envelope.envelope_id==='string'?normalizeCommand({...p,type:'notex_command',event_id:'command-'+envelope.envelope_id,text:input},allowed):null;
          if(!command)text='명령 형식을 확인해 주세요.';
          else {if(this.inbox.enqueue(command))this.onQueued();text='대화 목록 조회를 접수했습니다. 이 채널에 본인만 볼 수 있는 결과를 보냅니다.';}
        }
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
