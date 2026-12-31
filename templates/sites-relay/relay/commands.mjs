import {modelMenu} from './thread-buttons.mjs';
import {randomToken,equal} from './security.mjs';
import {renderProgressReport} from './progress.mjs';
import {channelCommandHelp} from './ingress.mjs';

const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const all=async q=>(await q.all()).results;
const safe=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const model=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
export function parseCommand(text,{slash=false}={}) {
  const value=String(text??'').trim();
  // Channel slash commands are navigation only. In-flight events from an older
  // receiver must not dispatch conversation controls after an upgrade.
  if(slash)return {kind:value==='list'?'list':'help',args:[]};
  if(!value.startsWith('/'))return null;
  const [verb,...parts]=value.replace(/^\//,'').split(/\s+/);
  if(!['status','model','models','list','watch','once','mute','off','unlock'].includes(verb))return {kind:'help',args:[]};
  if(verb==='list')return {kind:parts.length?'help':'list',args:[]};
  if(verb==='unlock')return parts.length===1&&parts[0]==='confirm'?{kind:verb,args:parts}:{kind:'help',args:[]};
  if((verb!=='model'&&parts.length)||parts.length>2||parts.some(x=>!model.test(x)))return {kind:'help',args:[]};
  return {kind:verb,args:parts};
}
// Run in the same batch as the guarded mode change. An old claim must
// never become usable again, even if the PC misses the entire off interval.
export function disconnectJobs(db,id,key,now){
  return [
    sql(db,`UPDATE jobs SET state='cancelled',updated_at=? WHERE session_id=? AND state='queued'
      AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND mode='off' AND registration_key=?)`,now,id,id,key),
    sql(db,`UPDATE jobs SET state='failed',error='session_registration_changed',updated_at=?
      WHERE session_id=? AND state IN ('claimed','running')
      AND EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id
        WHERE s.id=? AND s.mode='off' AND s.registration_key=? AND d.local_reconnect=1)`,now,id,id,key)
  ];
}
export class ControlQueue {
  constructor({db,env,now,fetch}){Object.assign(this,{db,env,now,fetch});}
  help(){return `${channelCommandHelp(this.env.SLACK_COMMAND||'/notex')}\n스레드: @봇 /status · /model · /models · /list · /watch · /once · /mute · /off · /unlock confirm\n/model <모델> [추론 강도] · /model default\n/unlock confirm: PC의 실행 상태 확인 후 중계 대기만 해제\n모델 설정은 다음 Slack 작업부터 적용됩니다.`;}
  async enqueue({eventId,channel,user,thread,command,session,turnId,deliveryId}) {
    let result;
    if(command.kind==='help')result=this.help();
    const modes=['watch','once','mute','off'],local=modes.includes(command.kind)||command.kind==='unlock';
    if(command.kind==='list'){
      const rows=await all(sql(this.db,`SELECT s.conversation_id,s.title,s.mode FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.channel_id=? AND d.revoked=0 ORDER BY s.created_at DESC LIMIT 30`,channel));
      result=rows.length?rows.map(s=>`${s.conversation_id} · ${s.title} · ${s.mode}`).join('\n'):'이 채널에 등록된 대화가 없습니다.';session=undefined;
    }
    if(!result&&!session){
      result='관리할 대화의 스레드에서 봇을 멘션해 주세요.\n'+this.help();
    }
    const now=this.now();
    await sql(this.db,`INSERT OR IGNORE INTO controls(id,event_id,session_id,device_id,channel_id,user_id,thread_ts,kind,args,state,result_text,created_at,updated_at,expires_at,registration_key,turn_id,delivery_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,crypto.randomUUID(),eventId,session?.id??null,session?.device_id??null,channel,user,thread??null,command.kind,JSON.stringify(command.args),result?'completed':'queued',result??null,now,now,now+600000,session?.registration_key??null,turnId??null,deliveryId??null).run();
    if(local&&!result)await this.applyMode(eventId);
  }
  async applyMode(eventId) {
    const c=await sql(this.db,"SELECT * FROM controls WHERE event_id=? AND state='queued'",eventId).first();if(!c)return;
    const now=this.now(),key=crypto.randomUUID(),guard=`EXISTS(SELECT 1 FROM controls c JOIN devices d ON d.id=c.device_id WHERE c.id=? AND c.state='queued' AND c.expires_at>? AND d.revoked=0) AND registration_key=?`;
    const statements=[];
    if(c.kind==='unlock')statements.push(sql(this.db,`UPDATE jobs SET state='cancelled',updated_at=? WHERE session_id=? AND state IN ('queued','claimed','running','uncertain') AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND ${guard})`,now,c.session_id,c.session_id,c.id,now,c.registration_key));
    else {
      // Check the current device and grant inside the same batch as the
      // response. Slack cannot restore a revoked local permission.
      statements.push(sql(this.db,`UPDATE sessions SET mode=?,mode_revision=mode_revision+1,registration_key=?,
        connection_revision=CASE WHEN mode='off' THEN mode_revision+1 ELSE connection_revision END,
        once_turn_id=CASE WHEN ?='once' THEN (SELECT a.turn_id FROM activities a WHERE a.session_id=sessions.id
          AND a.source='auto' AND a.status!='' AND a.expires_at>? AND a.registration_key=sessions.registration_key
          AND NOT EXISTS(SELECT 1 FROM completions p WHERE p.session_id=sessions.id AND p.turn_id=a.turn_id)) ELSE NULL END
        WHERE id=? AND ${guard} AND (mode!='off' OR ?='off' OR
          EXISTS(SELECT 1 FROM devices d WHERE d.id=sessions.device_id AND d.local_reconnect=0))`,
        c.kind,key,c.kind,now,c.session_id,c.id,now,c.registration_key,c.kind));
      if(c.kind==='off')statements.push(...disconnectJobs(this.db,c.session_id,key,now));
    }
    const labels={watch:'계속 알림 켜짐',once:'현재 또는 다음 작업 완료 한 번 알림 · 이후 멘션 가능',mute:'자동 알림 끄기 · 멘션 가능',off:'연결 해제 · 실행 중인 Codex 작업은 중단하지 않습니다.',unlock:'중계 대기만 해제했습니다. 기존 지시를 재전송하거나 Codex 작업을 중단하지 않습니다.'};
    statements.push(sql(this.db,`UPDATE controls SET state='completed',updated_at=?,result_text=CASE
      WHEN EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id
        WHERE s.id=? AND s.registration_key=? AND d.revoked=0) THEN ?
      WHEN kind IN ('watch','once','mute') AND EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id
        WHERE s.id=controls.session_id AND s.mode='off' AND d.local_reconnect=1 AND d.revoked=0)
        THEN '연결이 해제되어 있습니다. 작업 PC의 원래 Codex 대화에서 Notex 연결을 다시 요청해 주세요.'
      ELSE '연결 설정이 바뀌었습니다. 목록을 확인한 뒤 다시 요청해 주세요.' END WHERE id=? AND state='queued'`,
      now,c.session_id,c.kind==='unlock'?c.registration_key:key,labels[c.kind],c.id));
    await this.db.batch(statements);
  }
  async poll(device,version=1) {
    // Only dispatch button requests while the same registration is active.
    await sql(this.db,`UPDATE controls SET state='claimed',claim_token=?,updated_at=? WHERE id IN
      (SELECT c.id FROM controls c JOIN sessions s ON s.id=c.session_id WHERE c.device_id=? AND c.state='queued' AND c.expires_at>? AND s.mode!='off' AND c.kind IN ('status','model','models','progress') AND (c.delivery_id IS NULL OR c.kind='progress' OR c.registration_key=s.registration_key) AND (c.kind!='progress' OR ?=2) ORDER BY c.created_at,c.rowid LIMIT 10) AND state='queued'`,randomToken(),this.now(),device.id,this.now(),version).run();
    return all(sql(this.db,`SELECT c.id,c.session_id,c.kind,c.args,c.claim_token,c.expires_at,c.registration_key,c.turn_id,s.conversation_id,s.title,s.mode FROM controls c JOIN sessions s ON s.id=c.session_id WHERE c.device_id=? AND c.state='claimed' AND c.expires_at>? AND s.mode!='off' AND (c.delivery_id IS NULL OR c.kind='progress' OR c.registration_key=s.registration_key) AND (c.kind!='progress' OR ?=2) ORDER BY c.created_at,c.rowid LIMIT 10`,device.id,this.now(),version));
  }
  async complete(device,data) {
    if(data.progress!==undefined)return this.completeProgress(device,data);
    if(typeof data.id!=='string'||typeof data.claimToken!=='string'||!/^[a-f0-9]{64}$/.test(data.claimToken)||typeof data.text!=='string'||!data.text.trim()||data.text.length>12000)return false;
    const row=await sql(this.db,'SELECT * FROM controls WHERE id=? AND device_id=?',data.id,device.id).first();
    if(!row||!equal(row.claim_token,data.claimToken)||!['claimed','completed'].includes(row.state)||(row.state==='claimed'&&row.expires_at<=this.now()))return false;
    await sql(this.db,"UPDATE controls SET state='completed',result_text=?,updated_at=? WHERE id=? AND state='claimed'",data.text,this.now(),row.id).run();return true;
  }
  async completeProgress(device,data) {
    const c=await sql(this.db,'SELECT * FROM controls WHERE id=? AND device_id=?',data.id??'',device.id).first();
    if(!c||c.kind!=='progress'||!equal(c.claim_token,data.claimToken)||!['claimed','completed'].includes(c.state))return false;
    if(c.state==='completed')return true;
    const s=await sql(this.db,`SELECT s.* FROM sessions s JOIN devices d ON d.id=s.device_id JOIN deliveries m ON m.id=? WHERE s.id=? AND s.mode!='off' AND d.revoked=0 AND s.registration_key=? AND m.deleted_at IS NULL`,c.delivery_id,c.session_id,c.registration_key).first();
    const p=data.progress;
    if(!s||c.expires_at<=this.now()){
      await sql(this.db,"UPDATE controls SET state='completed',delivery_state='sent',updated_at=? WHERE id=? AND state='claimed'",this.now(),c.id).run();return true;
    }
    if(p?.id!==s.conversation_id||p.turnId!==c.turn_id||!Array.isArray(p.entries)||p.entries.length>512||JSON.stringify(p).length>22000||p.entries.some(e=>typeof e?.text!=='string'||(e.at!==undefined&&typeof e.at!=='string')))return false;
    const parts=renderProgressReport({complete:p.complete===true,truncated:p.truncated===true,startedAt:p.startedAt,completedAt:p.completedAt,durationMs:p.durationMs,entries:p.entries.map(e=>({text:e.text,at:e.at}))},{now:this.now()}),now=this.now();
    const guard=`EXISTS(SELECT 1 FROM controls c JOIN sessions s ON s.id=c.session_id JOIN devices d ON d.id=s.device_id JOIN deliveries m ON m.id=c.delivery_id WHERE c.id=? AND c.state='claimed' AND c.expires_at>? AND s.registration_key=c.registration_key AND s.mode!='off' AND d.revoked=0 AND m.deleted_at IS NULL)`;
    await this.db.batch([
      ...parts.map((p,i)=>sql(this.db,`INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,blocks_json,created_at,available_at,updated_at,control_id) SELECT ?,?,'progress',?,?,?,?,?,? WHERE ${guard}`,`progress:${c.id}:${String(i).padStart(4,'0')}`,s.id,p.text,JSON.stringify(p.blocks),now,now,now,c.id,c.id,now)),
      sql(this.db,`UPDATE controls SET state='completed',delivery_state='sent',updated_at=? WHERE id=? AND ${guard}`,now,c.id,c.id,now),
      sql(this.db,'UPDATE activities SET sent_at=0 WHERE session_id=?',s.id),
    ]);return true;
  }
  async flush(limit=4) {
    const now=this.now();
    for(const c of await all(sql(this.db,"SELECT event_id FROM controls WHERE state='queued' AND kind IN ('watch','once','mute','off','unlock') ORDER BY created_at LIMIT 10")))await this.applyMode(c.event_id);
    await sql(this.db,`UPDATE controls SET state='expired',result_text=CASE
      WHEN delivery_id IS NOT NULL AND event_id LIKE 'button-%' AND NOT EXISTS(
        SELECT 1 FROM sessions s WHERE s.id=controls.session_id AND s.registration_key=controls.registration_key AND s.mode!='off'
      ) THEN NULL ELSE '관리 명령의 대기 시간이 지났습니다. PC 실행기와 VS Code 연결을 확인한 뒤 다시 요청해 주세요.' END,updated_at=? WHERE state IN ('queued','claimed') AND expires_at<=?`,now,now).run();
    await sql(this.db,"UPDATE controls SET delivery_state='uncertain' WHERE delivery_state='sending' AND updated_at<?",now-60000).run();
    for(let n=0;n<limit;n++){
      const row=await sql(this.db,`UPDATE controls SET delivery_state='sending',updated_at=? WHERE id=(SELECT c.id FROM controls c LEFT JOIN devices d ON d.id=c.device_id LEFT JOIN sessions s ON s.id=c.session_id WHERE c.result_text IS NOT NULL AND c.delivery_state='pending' AND c.available_at<=? AND (c.device_id IS NULL OR d.revoked=0) AND (c.session_id IS NULL OR s.mode!='off' OR c.kind IN ('off','watch','once','mute','unlock')) ORDER BY c.created_at,c.rowid LIMIT 1) AND delivery_state='pending' RETURNING *`,now,now).first();
      if(!row)break;
      try {
        const blocks=modelMenu(row);
        const r=await this.fetch('https://slack.com/api/chat.postEphemeral',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},body:JSON.stringify({channel:row.channel_id,user:row.user_id,...(row.thread_ts?{thread_ts:row.thread_ts}:{}),text:safe(row.result_text),...(blocks?{blocks}:{}),parse:'none',mrkdwn:false})});
        if(r.status===429){const delay=Math.max(1000,Math.min(3600000,(Number(r.headers.get('retry-after'))||30)*1000));await sql(this.db,"UPDATE controls SET delivery_state='pending',available_at=? WHERE id=?",now+delay,row.id).run();break;}
        if(!r.ok)throw new Error('unconfirmed');
        const body=await r.json();await sql(this.db,'UPDATE controls SET delivery_state=?,updated_at=? WHERE id=?',body.ok===true?'sent':'failed',this.now(),row.id).run();
      }catch{await sql(this.db,"UPDATE controls SET delivery_state='uncertain',updated_at=? WHERE id=?",this.now(),row.id).run();}
    }
  }
}
