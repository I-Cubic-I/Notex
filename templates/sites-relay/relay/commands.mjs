import {randomToken,equal} from './security.mjs';

const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const all=async q=>(await q.all()).results;
const safe=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const selector=/^[a-zA-Z0-9_-]{4,160}$/;
const model=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
export function parseCommand(text,{slash=false}={}) {
  const value=String(text??'').trim();
  if(!slash&&!value.startsWith('/'))return null;
  const [verb,...parts]=value.replace(/^\//,'').split(/\s+/);
  if(!['status','model','models'].includes(verb))return {kind:'help',args:[]};
  const target=slash?parts.shift():undefined;
  if(target&&!selector.test(target))return {kind:'help',args:[]};
  if((verb!=='model'&&parts.length)||parts.length>2||parts.some(x=>!model.test(x)))return {kind:'help',args:[]};
  return {kind:verb,args:parts,...(target?{selector:target}:{})};
}
export class ControlQueue {
  constructor({db,env,now,fetch}){Object.assign(this,{db,env,now,fetch});}
  help(){return `스레드: @봇 /status · /model · /models · /model <모델> [추론 강도] · /model default\n채널: ${this.env.SLACK_COMMAND||'/notex-relay'} status|model|models <대화 ID 앞부분>\n모델 설정은 이 대화의 다음 Slack 작업부터 적용됩니다.`;}
  async enqueue({eventId,channel,user,thread,command,session}) {
    let result;
    if(command.kind==='help')result=this.help();
    if(!result&&!session){
      const rows=await all(sql(this.db,`SELECT s.* FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.channel_id=? AND s.mode!='off' AND d.revoked=0 ORDER BY s.created_at`,channel));
      const matches=command.selector?rows.filter(s=>s.conversation_id.startsWith(command.selector)||s.id===command.selector):rows;
      if(matches.length===1)session=matches[0];
      else result=(rows.length?'대화를 하나 선택해 주세요.\n'+rows.slice(0,15).map(s=>`${s.conversation_id} · ${s.title}`).join('\n'):'이 채널에 연결된 대화가 없습니다. PC에서 notex-connect로 먼저 연결해 주세요.')+'\n'+this.help();
    }
    const now=this.now();
    await sql(this.db,`INSERT OR IGNORE INTO controls(id,event_id,session_id,device_id,channel_id,user_id,thread_ts,kind,args,state,result_text,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,crypto.randomUUID(),eventId,session?.id??null,session?.device_id??null,channel,user,thread??null,command.kind,JSON.stringify(command.args),result?'completed':'queued',result??null,now,now,now+600000).run();
  }
  async poll(device) {
    await sql(this.db,`UPDATE controls SET state='claimed',claim_token=?,updated_at=? WHERE id IN
      (SELECT c.id FROM controls c JOIN sessions s ON s.id=c.session_id WHERE c.device_id=? AND c.state='queued' AND c.expires_at>? AND s.mode!='off' ORDER BY c.created_at,c.rowid LIMIT 10) AND state='queued'`,randomToken(),this.now(),device.id,this.now()).run();
    return all(sql(this.db,`SELECT c.id,c.session_id,c.kind,c.args,c.claim_token,c.expires_at,s.conversation_id,s.title,s.mode FROM controls c JOIN sessions s ON s.id=c.session_id WHERE c.device_id=? AND c.state='claimed' AND c.expires_at>? AND s.mode!='off' ORDER BY c.created_at,c.rowid LIMIT 10`,device.id,this.now()));
  }
  async complete(device,data) {
    if(typeof data.id!=='string'||typeof data.claimToken!=='string'||!/^[a-f0-9]{64}$/.test(data.claimToken)||typeof data.text!=='string'||!data.text.trim()||data.text.length>12000)return false;
    const row=await sql(this.db,'SELECT * FROM controls WHERE id=? AND device_id=?',data.id,device.id).first();
    if(!row||!equal(row.claim_token,data.claimToken)||!['claimed','completed'].includes(row.state)||(row.state==='claimed'&&row.expires_at<=this.now()))return false;
    await sql(this.db,"UPDATE controls SET state='completed',result_text=?,updated_at=? WHERE id=? AND state='claimed'",data.text,this.now(),row.id).run();return true;
  }
  async flush(limit=4) {
    const now=this.now();
    await sql(this.db,`UPDATE controls SET state='expired',result_text='관리 명령의 대기 시간이 지났습니다. PC 실행기와 VS Code 연결을 확인한 뒤 다시 요청해 주세요.',updated_at=? WHERE state IN ('queued','claimed') AND expires_at<=?`,now,now).run();
    await sql(this.db,"UPDATE controls SET delivery_state='uncertain' WHERE delivery_state='sending' AND updated_at<?",now-60000).run();
    for(let n=0;n<limit;n++){
      const row=await sql(this.db,`UPDATE controls SET delivery_state='sending',updated_at=? WHERE id=(SELECT c.id FROM controls c LEFT JOIN devices d ON d.id=c.device_id LEFT JOIN sessions s ON s.id=c.session_id WHERE c.result_text IS NOT NULL AND c.delivery_state='pending' AND c.available_at<=? AND (c.device_id IS NULL OR d.revoked=0) AND (c.session_id IS NULL OR s.mode!='off') ORDER BY c.created_at,c.rowid LIMIT 1) AND delivery_state='pending' RETURNING *`,now,now).first();
      if(!row)break;
      try {
        const r=await this.fetch('https://slack.com/api/chat.postEphemeral',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},body:JSON.stringify({channel:row.channel_id,user:row.user_id,...(row.thread_ts?{thread_ts:row.thread_ts}:{}),text:safe(row.result_text),parse:'none',mrkdwn:false})});
        if(r.status===429){const delay=Math.max(1000,Math.min(3600000,(Number(r.headers.get('retry-after'))||30)*1000));await sql(this.db,"UPDATE controls SET delivery_state='pending',available_at=? WHERE id=?",now+delay,row.id).run();break;}
        if(!r.ok)throw new Error('unconfirmed');
        const body=await r.json();await sql(this.db,'UPDATE controls SET delivery_state=?,updated_at=? WHERE id=?',body.ok===true?'sent':'failed',this.now(),row.id).run();
      }catch{await sql(this.db,"UPDATE controls SET delivery_state='uncertain',updated_at=? WHERE id=?",this.now(),row.id).run();}
    }
  }
}
