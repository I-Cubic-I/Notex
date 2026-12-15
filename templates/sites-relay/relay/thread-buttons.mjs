import {normalizeAction,slackPolicy} from './ingress.mjs';

const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const plain=text=>({type:'plain_text',text,emoji:true});
const button=(label,id,value=id)=>({type:'button',action_id:'notex.'+id,text:plain(label),value});
const rootId=revision=>'notex.root.'+revision;
const modelEvent='button-models-';

export function threadBlocks(title,pc,mode,revision){
  const enabled=mode==='watch'||mode==='once';
  const note=mode==='off'?'이 대화의 연결이 해제되었습니다.':
    '이 스레드에서 봇을 멘션하면 이 PC의 Codex 대화로 전달됩니다.';
  const blocks=[{type:'rich_text',block_id:'notex.head.'+revision,elements:[{type:'rich_text_section',elements:[
    {type:'text',text:title,style:{bold:true}},
    {type:'text',text:'\nPC: '+pc+'\n'+note+(mode==='once'?'\n다음 완료 알림은 한 번만 보냅니다.':'')},
  ]}]}];
  if(mode!=='off')blocks.push({type:'actions',block_id:rootId(revision),elements:[
    enabled?button('🔕 알림 끄기','mute'):button('🔔 알림 켜기','watch'),
    button('⚙️ 모델 변경','models'),button('📊 상태 확인','status'),
  ]});
  return blocks;
}

// Existing work PCs return /models as text. Only parse the delimited model
// rows; never interpret user content or a choice supplied by Slack as a command.
function catalog(row){
  if(row.kind!=='models'||!row.event_id.startsWith(modelEvent)||row.state!=='completed'||!row.result_text)return null;
  const lines=row.result_text.split('\n');
  if(!lines[0]?.startsWith('현재 모델: ')||!lines[1]?.startsWith('다음 Slack 작업: '))return null;
  const models=[];
  for(const line of lines.slice(2)){
    if(line.startsWith('변경: '))break;
    const match=/^([a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}): (.*)$/.exec(line);
    if(!match||match[1]==='default')continue;
    const efforts=match[2]?match[2].split(', '):[];
    if(efforts.some(e=>!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(e)))continue;
    models.push({model:match[1],efforts:efforts.length?efforts:[null]});
  }
  return {summary:lines.slice(0,2).join('\n'),models};
}

const clip=(s,n)=>s.length>n?s.slice(0,n-1)+'…':s;
export function modelMenu(row){
  const data=catalog(row);if(!data)return null;
  const {summary,models}=data;
  const elements=[];
  if(models.length){
    const option_groups=models.slice(0,100).map(({model,efforts},i)=>({
      label:plain(clip(model,75)),options:efforts.slice(0,100).map((effort,j)=>({
        text:plain(clip(model,50)+' · '+clip(effort||'기본',20)),value:i+'.'+j,
      })),
    }));
    elements.push({type:'static_select',action_id:'notex.select',placeholder:plain('모델과 추론 강도 선택'),option_groups});
  }
  elements.push(button('대화 설정 따르기','default'));
  const note=models.length?'한 번 선택하면 이 대화의 다음 Slack 작업부터 적용됩니다. 다시 변경하려면 모델 변경을 누르세요.':'사용 가능한 모델을 찾지 못했습니다.';
  return [{type:'section',text:plain(clip(summary,1500)+'\n'+note)},
    {type:'actions',block_id:'notex.pick.'+row.id,elements}];
}

const liveRoot=`FROM sessions s JOIN devices d ON d.id=s.device_id
  JOIN deliveries m ON m.session_id=s.id AND m.kind='root' AND m.state='sent' AND m.slack_ts=s.root_ts
  WHERE d.revoked=0 AND m.deleted_at IS NULL AND m.blocks_json IS NOT NULL
  AND json_extract(m.blocks_json,'$[0].block_id') LIKE 'notex.head.%'`;

export class ThreadButtons {
  constructor({db,env,now,fetch,controls}){Object.assign(this,{db,env,now,fetch,controls});}
  async accept(payload){
    const a=normalizeAction(payload,slackPolicy(this.env));
    if(!a)return false;
    const now=this.now(),age=now-Number(a.action_ts)*1000;
    if(age>600000||age< -60000)return false;
    const pick=a.block_id.startsWith('notex.pick.');
    const menu=pick?await sql(this.db,`SELECT * FROM controls WHERE id=? AND channel_id=? AND user_id=?
      AND kind='models' AND delivery_state='sent' AND expires_at>?`,a.block_id.slice('notex.pick.'.length),a.channel_id,a.user_id,now).first():null;
    if(pick&&!menu)return false;
    const thread=pick?menu.thread_ts:a.message_ts;
    if(a.thread_ts&&a.thread_ts!==thread)return false;
    const s=await sql(this.db,`SELECT s.*,m.id AS root_id,m.blocks_json ${liveRoot}
      AND s.channel_id=? AND s.root_ts=? AND s.mode!='off'`,a.channel_id,thread).first();
    if(!s)return false;
    let kind=a.value,args=[],eventId=a.event_id;
    if(pick){
      const data=catalog(menu);
      if(!data||menu.session_id!==s.id||menu.device_id!==s.device_id||menu.registration_key!==s.registration_key)return false;
      if(a.value==='default')args=['default'];
      else{
        const [i,j]=a.value.split('.').map(Number),entry=data.models[i];
        if(i>=100||j>=100||!entry||j>=entry.efforts.length)return false;
        args=[entry.model,...(entry.efforts[j]?[entry.efforts[j]]:[])];
      }
      kind='model';
      // Exactly one selection per owner-only menu, even across duplicate clicks.
      eventId='button-apply-'+menu.id;
    }else{
      const bar=JSON.parse(s.blocks_json)[1];
      if(rootId(s.mode_revision)!==a.block_id||bar?.block_id!==a.block_id||
        !bar.elements.some(b=>b.action_id===a.action_id&&b.value===a.value))return false;
      if((kind==='mute'&&!['watch','once'].includes(s.mode))||(kind==='watch'&&s.mode!=='mute'))return false;
    }
    await this.controls.enqueue({eventId,channel:s.channel_id,user:a.user_id,thread,session:s,
      command:{kind,args},deliveryId:s.root_id});
    return true;
  }

  async flush(limit=4){
    // Only roots created with a button header participate. A mode revision
    // changes on commands, clicks, re-registration and consumption of /once.
    const now=this.now();
    const due=await sql(this.db,`SELECT m.id ${liveRoot} AND m.available_at<=?
      AND json_extract(m.blocks_json,'$[0].block_id')!=('notex.head.'||s.mode_revision)
      ORDER BY m.available_at LIMIT ?`,now,limit).all();
    for(const {id} of due.results){
      const lease=now+30000;
      const claimed=await sql(this.db,`UPDATE deliveries SET available_at=? WHERE id=? AND kind='root'
        AND state='sent' AND deleted_at IS NULL AND available_at<=? RETURNING id`,lease,id,now).first();
      if(!claimed)continue;
      const s=await sql(this.db,`SELECT s.*,d.name AS pc_name,m.blocks_json ${liveRoot} AND m.id=?`,id).first();
      if(!s)continue;
      const blocks=threadBlocks(s.title,s.pc_name,s.mode,s.mode_revision);
      const save=(delay,next=null)=>sql(this.db,`UPDATE deliveries SET available_at=?,blocks_json=COALESCE(?,blocks_json)
        WHERE id=? AND available_at=? AND state='sent'`,this.now()+delay,next,id,lease).run();
      if(JSON.parse(s.blocks_json)[0].block_id===blocks[0].block_id){await save(0);continue;}
      try{
        const r=await this.fetch('https://slack.com/api/chat.update',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),
          headers:{authorization:'Bearer '+this.env.SLACK_BOT_TOKEN,'content-type':'application/json'},
          body:JSON.stringify({channel:s.channel_id,ts:s.root_ts,blocks,parse:'none'})});
        if(r.status===429){await save(Math.min(3600000,Math.max(1000,(Number(r.headers.get('retry-after'))||30)*1000)));break;}
        if(!r.ok)throw new Error('update_unconfirmed');
        const result=await r.json();
        if(result.ok===true)await save(0,JSON.stringify(blocks));
        else await save(3600000);
      }catch{await save(60000);}
    }
  }
}
