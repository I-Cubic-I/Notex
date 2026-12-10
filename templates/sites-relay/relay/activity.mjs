import {equal,randomToken} from './security.mjs';
const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const id=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(value);
const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
// One replaceable status per session, separate from the durable message queue.
export class ActivityQueue {
  constructor({db,env,now,fetch}){Object.assign(this,{db,env,now,fetch});}
  async accept(device,data) {
    if(!Number.isSafeInteger(data.sequence)||data.sequence<1||!Array.isArray(data.items)||!data.items.length||data.items.length>100)return false;
    const seen=new Set(),statements=[],now=this.now();
    for(const item of data.items){
      if(!item||typeof item!=='object'||Array.isArray(item))return false;
      if(!id(item.sessionId)||seen.has(item.sessionId)||typeof item.registrationKey!=='string'||item.registrationKey.length>160||typeof item.status!=='string'||escape(item.status).length>50||/[\r\n\u0000-\u001f\u007f]/.test(item.status)||!item.status.isWellFormed())return false;
      seen.add(item.sessionId);
      const session=await sql(this.db,'SELECT * FROM sessions WHERE id=? AND device_id=?',item.sessionId,device.id).first();
      if(!session)return false;
      if(session.registration_key!==item.registrationKey)continue;
      if(item.status&&(!id(item.turnId)||!['auto','job'].includes(item.source)))return false;
      let job;
      if(item.status&&item.source==='job'){
        if(!id(item.jobId)||typeof item.claimToken!=='string')return false;
        job=await sql(this.db,'SELECT * FROM jobs WHERE id=? AND session_id=? AND device_id=?',item.jobId,session.id,device.id).first();
        if(!job||!equal(job.claim_token,item.claimToken))return false;
      }
      if(item.status&&item.source==='auto')statements.push(sql(this.db,`UPDATE sessions SET once_turn_id=COALESCE(once_turn_id,?) WHERE id=? AND registration_key=? AND mode='once'`,item.turnId,session.id,item.registrationKey));
      const authorized=!item.status?'1':job?"s.mode!='off' AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=? AND j.session_id=s.id AND j.state='running' AND j.turn_id=?)":"s.mode IN ('watch','once') AND (s.mode!='once' OR s.once_turn_id=?)";
      statements.push(sql(this.db,`INSERT INTO activities(session_id,registration_key,turn_id,source,job_id,status,sequence,expires_at)
        SELECT s.id,s.registration_key,?,?,?,?,?,? FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND d.revoked=0 AND s.registration_key=? AND (${authorized})
        ${item.status?'AND NOT EXISTS(SELECT 1 FROM completions c WHERE c.session_id=s.id AND c.turn_id=?)':''}
        ON CONFLICT(session_id) DO UPDATE SET registration_key=excluded.registration_key,turn_id=excluded.turn_id,source=excluded.source,job_id=excluded.job_id,status=excluded.status,sequence=excluded.sequence,expires_at=excluded.expires_at,revision=activities.revision+1
        WHERE excluded.sequence>activities.sequence OR excluded.registration_key!=activities.registration_key`,
        item.status?item.turnId:null,item.status?item.source:'auto',job?.id??null,item.status,data.sequence,now+45000,session.id,item.registrationKey,
        ...(!item.status?[]:job?[job.id,item.turnId]:[item.turnId]),...(item.status?[item.turnId]:[])));
    }
    if(statements.length)await this.db.batch(statements);
    return true;
  }
  async flush(limit=4) {
    const now=this.now();
    // Completion, revocation, changed grants and expired PC observations clear
    // the display even when the PC can no longer send a clear request itself.
    await sql(this.db,`UPDATE activities SET status='',revision=revision+1 WHERE status!='' AND (expires_at<=? OR NOT EXISTS(
      SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=activities.session_id AND d.revoked=0 AND s.mode!='off' AND s.registration_key=activities.registration_key
      AND NOT EXISTS(SELECT 1 FROM completions c WHERE c.session_id=s.id AND c.turn_id=activities.turn_id)
      AND ((activities.source='auto' AND s.mode IN ('watch','once') AND (s.mode!='once' OR s.once_turn_id=activities.turn_id))
        OR (activities.source='job' AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=activities.job_id AND j.session_id=s.id AND j.state='running' AND j.turn_id=activities.turn_id)))))`,now).run();
    await sql(this.db,"UPDATE activities SET sent_revision=revision WHERE status='' AND may_be_visible=0 AND lease_until<=?",now).run();
    for(let n=0;n<limit;n++){
      const token=randomToken();
      const row=await sql(this.db,`UPDATE activities SET lease_token=?,lease_until=?,may_be_visible=CASE WHEN status!='' THEN 1 ELSE may_be_visible END WHERE session_id=(
        SELECT a.session_id FROM activities a JOIN sessions s ON s.id=a.session_id WHERE a.available_at<=? AND a.lease_until<=? AND s.root_ts IS NOT NULL AND s.channel_id!=''
        AND (a.status!='' OR a.may_be_visible=1) AND (a.revision!=a.sent_revision OR (a.status!='' AND a.sent_at<=?)) ORDER BY a.sent_at,a.session_id LIMIT 1)
        AND lease_until<=? RETURNING *`,token,now+30000,now,now,now-60000,now).first();
      if(!row)break;
      const session=await sql(this.db,'SELECT channel_id,root_ts FROM sessions WHERE id=?',row.session_id).first();
      let retry=0,error=null;
      try{
        const status=escape(row.status);
        const response=await this.fetch('https://slack.com/api/assistant.threads.setStatus',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},body:JSON.stringify({channel_id:session.channel_id,thread_ts:session.root_ts,status,...(status?{loading_messages:[status]}:{})})});
        if(response.status===429){retry=Math.max(1000,Math.min(3600000,(Number(response.headers.get('retry-after'))||30)*1000));error='rate_limited';}
        else {
          if(!response.ok)throw new Error('status_unconfirmed');
          const body=await response.json();
          if(body.ok!==true){retry=30000;error=/^[a-z_]{1,80}$/.test(body.error??'')?body.error:'status_rejected';}
        }
      }catch{retry=30000;error='status_unconfirmed';}
      if(error)await sql(this.db,'UPDATE activities SET available_at=?,lease_token=NULL,lease_until=0,error=? WHERE session_id=? AND lease_token=?',this.now()+retry,error,row.session_id,token).run();
      else await sql(this.db,`UPDATE activities SET sent_revision=?,sent_at=?,may_be_visible=?,available_at=0,lease_token=NULL,lease_until=0,error=NULL WHERE session_id=? AND lease_token=?`,row.revision,this.now(),row.status?1:0,row.session_id,token).run();
    }
  }
}
