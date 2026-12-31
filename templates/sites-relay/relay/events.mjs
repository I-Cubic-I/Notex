import {slackReady} from './ingress.mjs';
import {sendSlackEvent} from './event-slack.mjs';

const sql=(db,q,...params)=>db.prepare(q).bind(...params);
const fail=(error,status=400)=>({status,body:{error}});
const ok=body=>({status:200,body:{ok:true,...body}});
const receipt=(event,duplicate=false)=>ok({
  runId:event.run_id,key:event.event_key,state:event.state,
  ...(event.error?{error:event.error}:{}),...(duplicate?{duplicate:true}:{}),
});

const kinds=['start','step','info','warning','done','failed'];
const policies=['milestones','result','failure','none'];
const identifier=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(s);
const validAlias=s=>typeof s==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(s);
const allowed=(data,keys)=>Object.keys(data).every(k=>k==='action'||keys.includes(k));
const validText=(s,max)=>typeof s==='string'&&s.isWellFormed()&&Array.from(s).length<=max;
const positive=n=>Number.isInteger(n)&&n>0&&n<=2147483647;
const validProgress=p=>Array.isArray(p)&&p.length===2&&positive(p[0])&&positive(p[1])&&p[0]<=p[1];

function validEvent(data) {
  if(!allowed(data,['bindingId','runId','key','kind','title','detail','progress','occurredAt']))return false;
  const {kind,key,title,detail='',progress,occurredAt}=data;
  if(!kinds.includes(kind))return false;
  if((kind==='start')!==(key==='start')||(['done','failed'].includes(kind))!==(key==='finish'))return false;
  if(!validText(title,100)||!title.trim()||/[\p{Cc}\u2028\u2029]/u.test(title))return false;
  if(!validText(detail,800)||/\p{Cc}/u.test(detail.replace(/\r?\n|\t/g,'')))return false;
  if(progress!==undefined&&!validProgress(progress))return false;
  return typeof occurredAt==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(occurredAt)
    && Number.isFinite(Date.parse(occurredAt));
}

const snapshot=({kind,title,detail='',progress=null,occurredAt})=>({kind,title,detail,progress,occurredAt});
// The same checkpoint may be rediscovered at a different time after restart.
const comparable=event=>JSON.stringify(snapshot({...event,occurredAt:null}));

// Join to the actual confirmed root and the exact registration at both
// acceptance and dispatch. A reconnected conversation may reuse its session ID.
const liveSession=`FROM sessions s JOIN devices pc ON pc.id=s.device_id
  JOIN deliveries root ON root.session_id=s.id AND root.kind='root' AND root.slack_ts=s.root_ts
  WHERE pc.revoked=0 AND s.mode='watch' AND s.channel_id!='' AND root.state='sent' AND root.deleted_at IS NULL`;
const liveBinding=`SELECT 1 ${liveSession} AND s.id=b.session_id AND pc.id=b.device_id
  AND s.registration_key=b.registration_key AND b.revoked_at IS NULL`;
const usable=`EXISTS (SELECT 1 FROM event_bindings b WHERE b.id=? AND b.device_id=? AND EXISTS (${liveBinding}))`;

export class EventQueue {
  constructor({db,env,now,fetch,navigation}) { Object.assign(this,{db,env,now,fetch,navigation}); }

  async handle(pc,data) {
    if(!data||typeof data!=='object'||Array.isArray(data))return fail('invalid_event');
    if(data.action==='bind')return this.bind(pc,data);
    const {action,bindingId,runId,key}=data;
    if(!identifier(bindingId))return fail('invalid_binding');
    if(action==='unbind'){
      if(!allowed(data,['bindingId']))return fail('invalid_binding');
      const now=this.now();
      const [revoked]=await this.db.batch([
        sql(this.db,`UPDATE event_bindings SET revoked_at=COALESCE(revoked_at,?)
          WHERE id=? AND device_id=? RETURNING id`,now,bindingId,pc.id),
        sql(this.db,`UPDATE external_events SET state='cancelled',error='binding_inactive',updated_at=?
          WHERE binding_id=? AND state='pending' AND EXISTS(
            SELECT 1 FROM event_bindings WHERE id=? AND device_id=? AND revoked_at IS NOT NULL)`,now,bindingId,bindingId,pc.id),
      ]);
      return revoked.results.length?ok({bindingId}):fail('binding_not_owned',403);
    }
    if(!identifier(runId)||!identifier(key))return fail('invalid_event');
    if(action==='emit'){
      if(!slackReady(this.env))return fail('slack_not_configured',503);
      if(!validEvent(data))return fail('invalid_event');
    } else if(action!=='status'||!allowed(data,['bindingId','runId','key']))return fail('invalid_event');
    const binding=await sql(this.db,'SELECT id,session_id,alias FROM event_bindings WHERE id=? AND device_id=?',bindingId,pc.id).first();
    if(!binding)return fail('binding_not_owned',403);
    if(action==='emit')return this.emit(pc,binding,data);

    // An authorized POST also schedules a queue flush in the Worker.
    const event=await sql(this.db,`SELECT run_id,event_key,state,error FROM external_events
      WHERE session_id=? AND binding_id=? AND run_id=? AND event_key=?`,binding.session_id,bindingId,runId,key).first();
    return event?receipt(event):fail('event_not_found',404);
  }

  async bind(pc,data) {
    const {sessionId,registrationKey,alias,mention='milestones'}=data;
    if(!allowed(data,['sessionId','registrationKey','alias','mention'])||!identifier(sessionId)||!identifier(registrationKey)
      ||!validAlias(alias)||!policies.includes(mention))return fail('invalid_binding');
    if(!slackReady(this.env))return fail('slack_not_configured',503);
    const active=`EXISTS (SELECT 1 ${liveSession} AND s.id=? AND s.registration_key=? AND pc.id=?)`;
    const args=[sessionId,registrationKey,pc.id],now=this.now();
    // The transaction also makes retries after a lost response idempotent.
    const [,, current]=await this.db.batch([
      sql(this.db,`UPDATE event_bindings SET revoked_at=? WHERE device_id=? AND alias=? AND revoked_at IS NULL
        AND (session_id!=? OR registration_key!=? OR mention!=?) AND ${active}`,now,pc.id,alias,sessionId,registrationKey,mention,...args),
      sql(this.db,`INSERT INTO event_bindings(id,device_id,session_id,registration_key,alias,mention,created_at)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM event_bindings WHERE device_id=? AND alias=? AND revoked_at IS NULL)
        AND ${active}`,crypto.randomUUID(),pc.id,sessionId,registrationKey,alias,mention,now,pc.id,alias,...args),
      sql(this.db,`SELECT b.id,s.title FROM event_bindings b JOIN sessions s ON b.session_id=s.id
        WHERE b.device_id=? AND b.alias=? AND b.revoked_at IS NULL AND b.session_id=? AND b.registration_key=?
        AND EXISTS (${liveBinding})`,pc.id,alias,sessionId,registrationKey),
    ]);
    const binding=current.results[0];
    if(binding)return ok({bindingId:binding.id,alias,mention,pcName:pc.name,title:binding.title});
    const session=await sql(this.db,'SELECT mode,registration_key FROM sessions WHERE id=? AND device_id=?',sessionId,pc.id).first();
    if(!session)return fail('session_not_owned',403);
    return session.mode==='watch'&&session.registration_key===registrationKey?fail('thread_not_ready',409):fail('binding_inactive',409);
  }

  async emit(pc,binding,data) {
    const {id:bindingId,session_id:sessionId,alias}=binding,{runId,key}=data;
    const now=this.now();
    // One conditional write arbitrates duplicate and terminal events. Never
    // move an existing run to a new binding, even after reusing an alias.
    const event=await sql(this.db,`INSERT INTO external_events
      (id,binding_id,session_id,run_id,event_key,payload,created_at,available_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${usable}
      AND NOT EXISTS(SELECT 1 FROM external_events prior WHERE prior.session_id=? AND prior.run_id=?
        AND (prior.event_key='finish' OR prior.binding_id!=?))
      AND NOT EXISTS(SELECT 1 FROM event_bindings old JOIN external_events prior ON prior.binding_id=old.id
        WHERE old.device_id=? AND old.alias=? AND old.id!=? AND prior.run_id=?)
      ON CONFLICT(session_id,run_id,event_key) DO NOTHING RETURNING run_id,event_key,state`,
      crypto.randomUUID(),bindingId,sessionId,runId,key,JSON.stringify(snapshot(data)),now,now,now,bindingId,pc.id,
      sessionId,runId,bindingId,pc.id,alias,bindingId,runId).first();
    if(event)return receipt(event);
    const old=await sql(this.db,'SELECT * FROM external_events WHERE session_id=? AND binding_id=? AND run_id=? AND event_key=?',
      sessionId,bindingId,runId,key).first();
    if(old)return comparable(JSON.parse(old.payload))===comparable(data)?receipt(old,true):fail('event_conflict',409);
    if(!await sql(this.db,'SELECT 1 WHERE '+usable,bindingId,pc.id).first())return fail('binding_inactive',409);
    return fail('run_closed',409);
  }

  async flush(limit=4) {
    const now=this.now();
    // Ordinary PC polls have no event work. Check only the two indexed states.
    const work=await sql(this.db,"SELECT 1 FROM external_events WHERE state='pending' OR (state='sending' AND updated_at<?) LIMIT 1",now-60_000).first();
    if(!work)return;
    await this.db.batch([
      sql(this.db,`UPDATE external_events SET state='uncertain',error='send_interrupted',updated_at=?
        WHERE state='sending' AND updated_at<?`,now,now-60_000),
      sql(this.db,`UPDATE external_events SET state='cancelled',error='binding_inactive',updated_at=?
        WHERE state='pending' AND NOT EXISTS(SELECT 1 FROM event_bindings b WHERE b.id=external_events.binding_id
          AND EXISTS (${liveBinding}))`,now),
    ]);
    for(let n=0;n<limit;n++){
      const at=this.now();
      // Atomic per-channel claim. SQLite rowid orders simultaneous submissions,
      // and a throttled event cannot be overtaken by a later step of its run.
      const event=await sql(this.db,`UPDATE external_events SET state='sending',updated_at=? WHERE id=(
        SELECT e.id FROM external_events e JOIN sessions s ON e.session_id=s.id
        WHERE e.state='pending' AND e.available_at<=?
          AND NOT EXISTS(SELECT 1 FROM external_events earlier WHERE earlier.session_id=e.session_id
            AND earlier.run_id=e.run_id AND earlier.rowid<e.rowid AND earlier.state IN ('pending','sending'))
          AND NOT EXISTS(SELECT 1 FROM external_events other JOIN sessions target ON target.id=other.session_id
            WHERE target.channel_id=s.channel_id AND (other.state='sending'
              OR (other.state IN ('sent','failed','uncertain') AND other.updated_at>?)
              OR (other.state='pending' AND other.error='rate_limited' AND other.available_at>?)))
          AND NOT EXISTS(SELECT 1 FROM deliveries d JOIN sessions ordinary ON ordinary.id=d.session_id
            WHERE ordinary.channel_id=s.channel_id AND (d.state='sending'
              OR (d.state='sent' AND d.updated_at>?)
              OR (d.state='pending' AND d.error='rate_limited' AND d.available_at>?)))
        ORDER BY e.rowid LIMIT 1) AND state='pending' RETURNING *`,at,at,at-1000,at,at-1000,at).first();
      if(!event)return;
      await this.send(event);
    }
  }

  async send(event) {
    const target=await sql(this.db,`SELECT s.channel_id,s.root_ts,pc.name,b.alias,b.mention
      FROM event_bindings b JOIN sessions s ON s.id=b.session_id JOIN devices pc ON pc.id=b.device_id
      WHERE b.id=? AND s.id=? AND EXISTS (${liveBinding})`,event.binding_id,event.session_id).first();
    const finish=(state,error,delay=0)=>sql(this.db,`UPDATE external_events SET state=?,error=?,updated_at=?,available_at=?
      WHERE id=? AND state='sending'`,state,error,this.now(),this.now()+delay,event.id).run();
    if(!target)return finish('cancelled','binding_inactive');
    try {
      const result=await sendSlackEvent({fetch:this.fetch,env:this.env,target,event});
      if(result.state!=='sent')return finish(result.state,result.error,result.delay);
      const {text,blocks}=result;
      // Only confirmed messages enter the ordinary queue, already sent. This
      // reuses notice deletion and thread navigation without blocking reports.
      const now=this.now();
      await this.db.batch([
        sql(this.db,`INSERT INTO deliveries(id,session_id,kind,text,blocks_json,state,slack_ts,created_at,updated_at,available_at)
          SELECT ?,session_id,'notice',?,?,'sent',?,?,?,? FROM external_events WHERE id=? AND state='sending'`,
          'event:'+event.id,text,JSON.stringify(blocks),result.ts,now,now,now,event.id),
        sql(this.db,"UPDATE external_events SET state='sent',error=NULL,updated_at=? WHERE id=? AND state='sending'",now,event.id),
      ]);
      await this.navigation.wake(event.session_id).catch(()=>{});
    } catch {
      await finish('uncertain','send_unconfirmed');
    }
  }
}
