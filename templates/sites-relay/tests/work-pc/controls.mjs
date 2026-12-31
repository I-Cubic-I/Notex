const id=/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/;
const aliases=new Set(['astra','sol','terra','luna']);
const number=n=>Math.round(n).toLocaleString('en-US');
const time=n=>new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(n*1000))+' KST';
const failures={IPC_COMMANDS_UNAVAILABLE:'VS Code 창을 다시 로드해야 관리 명령을 사용할 수 있습니다.',IPC_NO_OWNER:'PC의 VS Code에서 원래 대화를 열어 주세요.',IPC_EXTENSION_AMBIGUOUS:'같은 대화가 여러 VS Code 창에 열려 있습니다. 중복 창을 정리해 주세요.',IPC_BRIDGE_NOT_RUNNING:'VS Code와 Notex 브리지 연결을 확인해 주세요.'};
const progressFailures={PROGRESS_REGISTRATION_CHANGED:'이 대화의 연결 설정이 바뀌어 진행 기록 조회를 취소했습니다. 현재 연결을 확인한 뒤 🔎를 다시 달아 주세요.',PROGRESS_UNAVAILABLE:'이 작업의 진행 기록을 PC에서 찾지 못했습니다. 해당 작업의 로컬 대화 기록이 남아 있는지 확인해 주세요.'};
const progressError=code=>Object.assign(new Error(code),{code});
// Before registration keys were introduced, the PC omitted this field and
// the Site stored ''. Only that exact legacy pair is equivalent; an absent
// key must never act as a wildcard for a newer registration grant.
const sameGrant=(session,command)=>Boolean(session&&session.id===command.session_id&&session.conversationId===command.conversation_id&&session.mode!=='off'&&
  typeof command.registration_key==='string'&&(session.registrationKey===undefined?'':session.registrationKey)===command.registration_key);
export function formatStatus({state,context,limits},session,override) {
  const type=state.threadRuntimeStatus?.type,waiting=state.threadRuntimeStatus?.activeFlags?.length>0;
  const lines=[session.title,`상태: ${type==='active'?(waiting?'입력 또는 승인 대기':'작업 중'):type==='idle'?'대기 중':'확인 불가'}`,`알림: ${session.mode}`,`현재 모델: ${state.latestModel||'조회 불가'} · ${state.latestReasoningEffort||'기본 추론 강도'}`];
  lines.push(override?`다음 Slack 작업: ${override.model} · ${override.effort}`:'다음 Slack 작업: 현재 대화 설정 따름');
  lines.push(context?`컨텍스트: ${number(context.usedTokens)} / ${number(context.windowTokens)} 토큰 · ${number(context.windowTokens-context.usedTokens)} 남음 (최근 관측값)`:'컨텍스트: 아직 사용량 알림을 관측하지 못했습니다.');
  for(const limit of limits??[]){lines.push(limit.limitName||limit.limitId||'계정 한도');for(const window of [limit.primary,limit.secondary].filter(Boolean))lines.push(`  ${window.windowDurationMins?window.windowDurationMins+'분 한도':'사용 한도'}: ${number(Math.max(0,100-window.usedPercent))}% 남음${Number.isFinite(window.resetsAt)?' · 재설정 '+time(window.resetsAt):''}`);}
  if(!limits?.length)lines.push('계정 사용 한도: 조회 불가');
  return lines.join('\n');
}
export class ControlEngine {
  constructor({policy,client,readState,saveState,registrations,inspect,readProgress,now=Date.now,onMessage=()=>{}}){Object.assign(this,{policy,client,readState,saveState,registrations,inspect,readProgress,now});this.message=(key,error)=>{try{onMessage(key,error);}catch{}};}
  async tick(commands=[]) {
    for(const command of commands){
      if(!id.test(command.id??'')||!id.test(command.conversation_id??'')||!['status','models','model','progress'].includes(command.kind)||command.expires_at<=this.now())continue;
      const state=await this.readState();if(state?.version!==1||!state.jobs||!state.watches)throw new Error('Agent journal unavailable.');
      state.controls??={};state.modelOverrides??={};
      let saved=state.controls[command.id];
      if(!saved){
        let text,progress;
        const session=(await this.registrations()).find(s=>s.id===command.session_id&&s.conversationId===command.conversation_id&&s.mode!=='off');
        if(session)this.message('control:'+command.id);
        try {
          if(!session)text='이 대화는 PC에 연결되어 있지 않습니다.';
          else if(command.kind==='progress'){
            if(!sameGrant(session,command))throw progressError('PROGRESS_REGISTRATION_CHANGED');
            if(!id.test(command.turn_id??''))throw progressError('PROGRESS_UNAVAILABLE');
            if(this.policy&&await this.policy(session,command.turn_id,'progress')!=='allow')continue;
            const p=await this.readProgress({id:session.conversationId,turnId:command.turn_id});
            const fresh=(await this.registrations()).find(s=>s.id===session.id);
            if(!sameGrant(fresh,command))throw progressError('PROGRESS_REGISTRATION_CHANGED');
            if(p?.id!==session.conversationId||p.turnId!==command.turn_id)throw progressError('PROGRESS_UNAVAILABLE');
            // Explicit allowlist: do not serialize extra reader fields. Bound
            // each transport snapshot; omitted entries are visibly marked.
            progress={id:p.id,turnId:p.turnId,complete:p.complete===true,truncated:p.truncated===true,entries:[]};
            for(const k of ['startedAt','completedAt'])if(typeof p[k]==='string'&&p[k].length<=64)progress[k]=p[k];
            if(Number.isFinite(p.durationMs)&&p.durationMs>=0)progress.durationMs=p.durationMs;
            for(const entry of p.entries??[]){
              if(typeof entry?.text!=='string')continue;
              const clean={text:entry.text,...(typeof entry.at==='string'&&entry.at.length<=64?{at:entry.at}:{})};
              if(clean.text.length>16000){clean.text=Array.from(clean.text).slice(0,8000).join('');progress.truncated=true;}
              progress.entries.push(clean);
              if(progress.entries.length>512||JSON.stringify(progress).length>20000){progress.entries.pop();progress.truncated=true;break;}
            }
          }else {
            const args=JSON.parse(command.args);if(!Array.isArray(args)||args.length>2||args.some(x=>typeof x!=='string'||x.length>96))throw new Error('Invalid command');
            const snapshot=await this.inspect({conversationId:session.conversationId,kind:command.kind});
            const override=state.modelOverrides[session.conversationId];
            if(command.kind==='status')text=formatStatus(snapshot,{...session,mode:command.mode??session.mode},override);
            else if(command.kind==='models'||!args.length)text=[`현재 모델: ${snapshot.state.latestModel||'조회 불가'} · ${snapshot.state.latestReasoningEffort||'기본 추론 강도'}`,override?`다음 Slack 작업: ${override.model} · ${override.effort}`:'다음 Slack 작업: 현재 대화 설정 따름',...(snapshot.models??[]).map(m=>`${m.model}: ${m.efforts.join(', ')}`),'변경: /model <모델 ID 또는 축약어> [추론 강도]','해제: /model default · VS Code 모델 선택 메뉴는 직접 변경하지 않습니다.'].join('\n');
            else if(args[0]==='default'&&args.length===1){delete state.modelOverrides[session.conversationId];text='Slack 모델 설정을 해제했습니다. 다음 Slack 작업은 현재 대화의 설정을 따릅니다.';}
            else {
              const exact=snapshot.models.find(m=>m.model===args[0]),alias=args[0].toLowerCase();
              const matches=exact?[exact]:aliases.has(alias)?snapshot.models.filter(m=>m.model.toLowerCase().endsWith('-'+alias)):[];
              if(matches.length!==1)text=matches.length?'축약어가 여러 모델과 일치합니다. /models에서 전체 모델 ID를 확인해 주세요.':'사용할 수 없는 모델입니다. /models로 목록을 확인해 주세요.';
              else {
                const model=matches[0],current=override?.effort||snapshot.state.latestReasoningEffort;
                const effort=args[1]||(model.efforts.includes(current)?current:model.defaultEffort);
                if(!model.efforts.includes(effort))text=`${model.model}에서 지원하는 추론 강도: ${model.efforts.join(', ')}`;
                else {state.modelOverrides[session.conversationId]={model:model.model,effort};text=`이 대화의 다음 Slack 작업부터 ${model.model} · ${effort}를 사용합니다.\n현재 작업과 VS Code 모델 선택 메뉴는 변경하지 않습니다. /model default로 해제할 수 있습니다.`;}
              }
            }
          }
        }catch(error){if(session)this.message('control:'+command.id,error);text=command.kind==='progress'
          ?progressFailures[error?.code]||'PC에서 진행 기록을 읽는 중 오류가 발생했습니다. 잠시 후 🔎를 뺐다가 다시 달아 주세요.'
          :failures[error?.code]||'관리 정보를 확인하지 못했습니다. PC 연결을 확인한 뒤 다시 요청해 주세요. 작업은 시작하지 않았습니다.';}
        // Persist the model preference and the result atomically before sending.
        saved=state.controls[command.id]={...(progress?{progress}:{text:String(text).slice(0,12000)}),createdAt:this.now()};
        const older=Object.entries(state.controls).filter(([key])=>key!==command.id).sort((a,b)=>a[1].createdAt-b[1].createdAt);
        for(const [key] of older.slice(0,Math.max(0,older.length-999)))delete state.controls[key];
        await this.saveState(state);
      }
      if(this.policy&&saved.progress){
        const fresh=(await this.registrations()).find(s=>s.id===command.session_id);
        if(!sameGrant(fresh,command)||saved.progress.turnId!==command.turn_id||
           saved.progress.id!==fresh.conversationId||await this.policy(fresh,command.turn_id,'progress')!=='allow')continue;
      }
      await this.client.post('/api/relay/device/control',{id:command.id,claimToken:command.claim_token,...(saved.progress?{progress:saved.progress}:{text:saved.text})});
    }
  }
}
