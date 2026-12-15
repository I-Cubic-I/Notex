import {normalizeReaction,slackPolicy} from './ingress.mjs';
import {proposalRequest} from './message-references.mjs';
import {NUMBER_REACTIONS} from './question-protocol.mjs';
const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const all=async q=>(await q.all()).results;
const activeJobs="('queued','claimed','running','uncertain')";

// Report and progress IDs end in zero-padded part numbers. Include unsent
// parts so an intermediate message never gets controls while delivery runs.
// Removing the final message does not move controls onto earlier messages.
const lastPart=`CASE
  WHEN m.kind='report' AND m.completion_id IS NOT NULL THEN m.id IN (
    SELECT MAX(id) FROM deliveries WHERE kind='report' GROUP BY session_id,completion_id)
  WHEN m.kind='progress' AND m.control_id IS NOT NULL THEN m.id IN (
    SELECT MAX(id) FROM deliveries WHERE kind='progress' GROUP BY session_id,control_id)
  ELSE 1 END`;

// All actions refer to delivery records written after a confirmed bot post.
// Slack events alone can never authorize an arbitrary message or conversation.
export class ReactionQueue {
  constructor({db,env,now,fetch,controls,questions}){Object.assign(this,{db,env,now,fetch,controls,questions});}
  async accept(payload){
    const normalized=normalizeReaction(payload,slackPolicy(this.env),{checkChannel:false});if(!normalized)return false;
    const e=normalized.event;
    const m=await sql(this.db,`SELECT m.id,s.registration_key FROM deliveries m JOIN sessions s ON s.id=m.session_id JOIN devices d ON d.id=s.device_id
      WHERE m.slack_ts=? AND s.channel_id=? AND m.state='sent' AND m.deleted_at IS NULL AND s.mode!='off' AND d.revoked=0
      AND (? NOT IN ('mag_right','wastebasket') OR ${lastPart})`,e.item.ts,e.item.channel,e.reaction).first();
    if(!m)return false;
    // A second click must not start another worker on the same deletion.
    await sql(this.db,`INSERT OR IGNORE INTO reactions(event_id,delivery_id,kind,registration_key,created_at)
      SELECT ?,?,?,?,? WHERE ?!='wastebasket' OR NOT EXISTS(
        SELECT 1 FROM reactions WHERE delivery_id=? AND kind='wastebasket' AND registration_key=? AND state IN ('pending','processing'))`,
      normalized.event_id,m.id,e.reaction,m.registration_key,this.now(),e.reaction,m.id,m.registration_key).run();return true;
  }
  async feedback(a,s,text){
    const now=this.now();
    await sql(this.db,`INSERT OR IGNORE INTO controls(id,event_id,session_id,device_id,channel_id,user_id,thread_ts,kind,args,state,result_text,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,'reaction','[]','completed',?,?,?,?)`,crypto.randomUUID(),'reaction-'+a.event_id,s.id,s.device_id,s.channel_id,this.env.SLACK_OWNER_USER_ID,s.root_ts,text,now,now,now+600000).run();
  }
  async deletionTarget(m){
    // Each progress expansion has its own control, separate from its report.
    const key=m.kind==='report'&&m.completion_id?'completion_id':
      m.kind==='progress'&&m.control_id?'control_id':null;
    if(!key)return m;
    return sql(this.db,`SELECT id,slack_ts FROM deliveries
      WHERE session_id=? AND kind=? AND ${key}=? AND state='sent' AND deleted_at IS NULL AND id<=?
      ORDER BY id LIMIT 1`,m.session_id,m.kind,m[key],m.id).first();
  }
  async flush(limit=4){
    const now=this.now();
    await sql(this.db,"UPDATE reactions SET state=CASE WHEN kind='wastebasket' THEN 'uncertain' ELSE 'pending' END WHERE state='processing' AND lease_until<=?",now).run();
    for(let n=0;n<limit;n++){
      const a=await sql(this.db,`UPDATE reactions SET state='processing',lease_until=? WHERE event_id=(SELECT event_id FROM reactions WHERE state='pending' AND available_at<=? ORDER BY created_at,rowid LIMIT 1) AND state='pending' RETURNING *`,now+60000,now).first();if(!a)break;
      const m=await sql(this.db,`SELECT m.* FROM deliveries m WHERE m.id=?
        AND (? NOT IN ('mag_right','wastebasket') OR ${lastPart})`,a.delivery_id,a.kind).first();
      const s=m&&await sql(this.db,`SELECT s.* FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.mode!='off' AND d.revoked=0 AND s.registration_key=?`,m.session_id,a.registration_key).first();
      if(!s||m.state!=='sent'||m.deleted_at){await this.finish(a);continue;}
      if(NUMBER_REACTIONS.includes(a.kind)){
        if(m.kind==='question')await this.questions.reaction(s,a,m);
        await this.finish(a);continue;
      }
      if(a.kind==='wastebasket'){
        if(m.kind==='root'){await this.feedback(a,s,'스레드 첫 메시지는 삭제할 수 없습니다. 삭제할 보고서의 마지막 메시지에 🗑️를 달아 주세요.');await this.finish(a);continue;}
        // Keep the final message until the end. One part per queue slot keeps
        // work bounded and rechecks registration and revocation between calls.
        const target=await this.deletionTarget(m);
        if(!target?.slack_ts){await this.finish(a);continue;}
        try{
          const r=await this.call('chat.delete',{channel:s.channel_id,ts:target.slack_ts});
          if(r.retry){await sql(this.db,"UPDATE reactions SET state='pending',available_at=? WHERE event_id=?",now+r.retry,a.event_id).run();break;}
          if(r.ok||r.error==='message_not_found')await this.db.batch([
            sql(this.db,"UPDATE deliveries SET deleted_at=? WHERE id=? AND kind!='root' AND deleted_at IS NULL",now,target.id),
            sql(this.db,"UPDATE reactions SET state=?,lease_until=0 WHERE event_id=? AND state='processing'",target.id===m.id?'done':'pending',a.event_id),
          ]);
          else {await this.feedback(a,s,'메시지를 삭제하지 못했습니다. Slack에서 상태를 확인해 주세요.');await this.finish(a,'failed',r.error);}
        }catch{await this.feedback(a,s,'메시지 삭제 결과를 확인하지 못했습니다. Slack에서 확인해 주세요. 자동으로 재시도하지 않습니다.');await this.finish(a,'uncertain','delete_unconfirmed');}
        continue;
      }
      if(a.kind==='mag_right'){
        let turnId;
        if(m.kind==='report'&&m.completion_id)turnId=(await sql(this.db,'SELECT turn_id FROM completions WHERE id=?',m.completion_id).first())?.turn_id;
        if(turnId)await this.controls.enqueue({eventId:'reaction-'+a.event_id,channel:s.channel_id,user:this.env.SLACK_OWNER_USER_ID,thread:s.root_ts,session:s,command:{kind:'progress',args:[]},turnId,deliveryId:m.id});
        else if(m.kind==='report')await this.feedback(a,s,'이 메시지에서 펼칠 진행 기록을 찾지 못했습니다. 완료 보고서의 🔎를 사용해 주세요.');
        await this.finish(a);continue;
      }
      if(a.kind==='ok'&&m.kind==='report'&&m.completion_id){
        const c=await sql(this.db,'SELECT * FROM completions WHERE id=?',m.completion_id).first();
        const parts=await all(sql(this.db,'SELECT * FROM deliveries WHERE completion_id=? ORDER BY id',m.completion_id));
        const prompt=proposalRequest(c,parts,s);
        if(!prompt){await this.feedback(a,s,'이 제안의 전체 내용을 인용할 수 없어 진행하지 않았습니다. 승인 요청 여부, 삭제·전송 상태 또는 인용 길이(최대 20,000자)를 확인하고 @Notex로 요청해 주세요.');await this.finish(a);continue;}
        const jobId=crypto.randomUUID();
        // Completion claim and job creation share a transaction. Unique active
        // job and event indexes also cover concurrent workers and re-deliveries.
        await this.db.batch([
          sql(this.db,`INSERT OR IGNORE INTO jobs(id,event_id,session_id,device_id,prompt,created_at,updated_at)
            SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM completions c JOIN sessions s ON s.id=c.session_id JOIN devices d ON d.id=s.device_id
              WHERE c.id=? AND c.confirmation_requested=1 AND c.reply_event_id IS NULL AND s.mode!='off' AND s.registration_key=? AND d.revoked=0
              AND NOT EXISTS(SELECT 1 FROM deliveries p WHERE p.completion_id=c.id AND (p.state!='sent' OR p.deleted_at IS NOT NULL))
              AND EXISTS(SELECT 1 FROM deliveries p WHERE p.id=? AND p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM deliveries later WHERE later.completion_id=c.id AND later.id>p.id))
              AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.session_id=s.id AND j.state IN ${activeJobs}))`,jobId,'reaction-'+a.event_id,s.id,s.device_id,prompt,now,now,c.id,s.registration_key,m.id),
          sql(this.db,`UPDATE completions SET reply_event_id=? WHERE id=? AND reply_event_id IS NULL AND EXISTS(SELECT 1 FROM jobs WHERE id=?)`,a.event_id,c.id,jobId),
          sql(this.db,"UPDATE reactions SET state='done' WHERE event_id=?",a.event_id),
        ]);
        if(!await sql(this.db,'SELECT id FROM jobs WHERE event_id=?','reaction-'+a.event_id).first())await this.feedback(a,s,'각 제안의 마지막 메시지에서 한 번만 진행할 수 있습니다. 이미 접수했거나 다른 요청이 처리 중일 수 있습니다. 기존 작업을 확인한 뒤 🆗를 다시 달거나 @Notex로 새 지시를 보내 주세요.');
      }else await this.finish(a);
    }
  }
  finish(a,state='done',error=null){return sql(this.db,'UPDATE reactions SET state=?,error=? WHERE event_id=?',state,error,a.event_id).run();}
  async call(method,body){
    const r=await this.fetch('https://slack.com/api/'+method,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},body:JSON.stringify(body)});
    if(r.status===429)return {retry:Math.max(1000,Math.min(3600000,(Number(r.headers.get('retry-after'))||30)*1000))};
    if(!r.ok)throw new Error('slack_unconfirmed');const data=await r.json();return {ok:data.ok===true,error:/^[a-z_]{1,80}$/.test(data.error||'')?data.error:'slack_rejected'};
  }
  async shortcuts(limit=4){
    const now=this.now();
    // Leave old no_bell reactions untouched. New roots use buttons.
    // Plan controls only on the final part of each report or progress update.
    // The bot only adds/removes its own reactions; user reactions are untouched.
    const rows=await all(sql(this.db,`SELECT m.id,m.kind,m.completion_id FROM deliveries m JOIN sessions s ON s.id=m.session_id JOIN devices d ON d.id=s.device_id
      WHERE m.state='sent' AND m.kind NOT IN ('root','question') AND m.deleted_at IS NULL AND s.mode!='off' AND d.revoked=0
      AND ${lastPart} AND NOT EXISTS(SELECT 1 FROM shortcuts k WHERE k.delivery_id=m.id)
      ORDER BY m.created_at DESC LIMIT 10`));
    for(const m of rows){
      const names=m.kind==='report'&&m.completion_id?['ok','mag_right','wastebasket']:['wastebasket'];
      await this.db.batch(names.map(name=>sql(this.db,'INSERT OR IGNORE INTO shortcuts(id,delivery_id,name) VALUES(?,?,?)',m.id+':'+name,m.id,name)));
    }
    // Apply the final-part rule to additions only. Existing reactions still
    // follow the usual session and device checks.
    const numbers=NUMBER_REACTIONS.map(n=>"'"+n+"'").join(',');
    await sql(this.db,`UPDATE shortcuts SET desired=CASE WHEN shortcuts.name IN ('ok','mag_right','wastebasket',${numbers}) AND EXISTS(SELECT 1 FROM deliveries m JOIN sessions s ON s.id=m.session_id JOIN devices d ON d.id=s.device_id WHERE m.id=shortcuts.delivery_id AND m.deleted_at IS NULL AND s.mode!='off' AND d.revoked=0
      AND (shortcuts.name NOT IN (${numbers}) OR EXISTS(SELECT 1 FROM questions q WHERE q.id=m.question_id AND q.state='pending' AND q.question_index=m.question_index AND q.registration_key=s.registration_key))
      AND (shortcuts.applied=1 OR shortcuts.name NOT IN ('mag_right','wastebasket') OR (m.state='sent' AND ${lastPart}))
      AND (shortcuts.name!='mag_right' OR (m.kind='report' AND m.completion_id IS NOT NULL))
      AND (shortcuts.name!='ok' OR EXISTS(SELECT 1 FROM completions c WHERE c.id=m.completion_id AND c.confirmation_requested=1 AND c.reply_event_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM deliveries later WHERE later.completion_id=c.id AND later.id>m.id)
        AND NOT EXISTS(SELECT 1 FROM deliveries p WHERE p.completion_id=c.id AND (p.state!='sent' OR p.deleted_at IS NOT NULL))))) THEN 1 ELSE 0 END WHERE name!='no_bell'`).run();
    for(let n=0;n<limit;n++){
      const k=await sql(this.db,`UPDATE shortcuts SET lease_until=? WHERE id=(SELECT k.id FROM shortcuts k JOIN deliveries m ON m.id=k.delivery_id WHERE k.desired!=k.applied AND k.name!='no_bell' AND k.available_at<=? AND k.lease_until<=? AND m.deleted_at IS NULL ORDER BY CASE m.kind WHEN 'root' THEN 0 ELSE 1 END,m.created_at DESC,k.rowid LIMIT 1) AND lease_until<=? RETURNING *`,now+30000,now,now,now).first();if(!k)break;
      const m=await sql(this.db,'SELECT m.slack_ts,s.channel_id FROM deliveries m JOIN sessions s ON s.id=m.session_id WHERE m.id=?',k.delivery_id).first();
      try{
        const r=await this.call(k.desired?'reactions.add':'reactions.remove',{channel:m.channel_id,timestamp:m.slack_ts,name:k.name});
        if(r.retry){await sql(this.db,'UPDATE shortcuts SET available_at=?,lease_until=0 WHERE id=?',now+r.retry,k.id).run();break;}
        if(r.ok||r.error===(k.desired?'already_reacted':'no_reaction'))await sql(this.db,'UPDATE shortcuts SET applied=?,lease_until=0,error=NULL WHERE id=?',k.desired,k.id).run();
        else await sql(this.db,'UPDATE shortcuts SET available_at=?,lease_until=0,error=? WHERE id=?',now+3600000,r.error,k.id).run();
      }catch{await sql(this.db,"UPDATE shortcuts SET available_at=?,lease_until=0,error='reaction_unconfirmed' WHERE id=?",now+60000,k.id).run();}
    }
  }
}
