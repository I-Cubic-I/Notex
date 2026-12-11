import {sha256,randomToken,equal} from './security.mjs';
import {cleanQuestionRequest,questionCard,NUMBER_REACTIONS} from './question-protocol.mjs';
import {questionIdentity,syntheticAsync,sameQuestion} from './question-identity.mjs';
const sql=(db,q,...p)=>db.prepare(q).bind(...p),all=async q=>(await q.all()).results;
const open="('pending','answering','uncertain')";
export class QuestionQueue {
  constructor({db,env,now,fetch}){Object.assign(this,{db,env,now,fetch});}
  async sync(device,data){
    if(!Number.isSafeInteger(data.sequence)||data.sequence<1||!Array.isArray(data.items)||data.items.length>100)return false;
    const seen=new Set();
    for(const item of data.items){
      if(!item||seen.has(item.sessionId)||typeof item.registrationKey!=='string'||typeof item.known!=='boolean'||!Array.isArray(item.requests)||item.requests.length>20)return false;
      seen.add(item.sessionId);if(item.requests.some(r=>!cleanQuestionRequest(r)))return false;
    }
    for(const item of data.items){
      const s=await sql(this.db,"SELECT * FROM sessions WHERE id=? AND device_id=? AND mode!='off' AND registration_key=?",item.sessionId,device.id,item.registrationKey).first();if(!s)continue;
      const now=this.now();
      const frame=await sql(this.db,`INSERT INTO question_frames(session_id,registration_key,sequence,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET registration_key=excluded.registration_key,sequence=excluded.sequence,updated_at=excluded.updated_at
        WHERE excluded.sequence>question_frames.sequence RETURNING sequence`,s.id,s.registration_key,data.sequence,now).first();if(!frame||!item.known)continue;
      const keyed=new Map(),priorByTurn=new Map();
      for(const request of item.requests.map(cleanQuestionRequest)){
        let id=await sha256(JSON.stringify([s.id,s.registration_key,questionIdentity(request)]));
        if(syntheticAsync(request)){
          // Reuse pre-fix rows as well: a new fingerprint must not resurrect an
          // already answered question when an existing Site is upgraded.
          if(!priorByTurn.has(request.turnId))priorByTurn.set(request.turnId,await all(sql(this.db,"SELECT id,request_json,state,created_at FROM questions WHERE session_id=? AND registration_key=? AND json_extract(request_json,'$.turnId')=? ORDER BY created_at,id",s.id,s.registration_key,request.turnId)));
          const priority={submitted:0,uncertain:1,answering:2,pending:3,closed:4};
          const previous=priorByTurn.get(request.turnId).filter(q=>{try{return sameQuestion(JSON.parse(q.request_json),request);}catch{return false;}}).sort((a,b)=>(priority[a.state]??5)-(priority[b.state]??5));
          if(previous.length)id=previous[0].id;
        }
        if(!keyed.has(id))keyed.set(id,request);
      }
      const keys=[...keyed.keys()];
      const guard=`EXISTS(SELECT 1 FROM question_frames f JOIN sessions s ON s.id=f.session_id WHERE f.session_id=? AND f.sequence=? AND s.registration_key=? AND s.mode!='off')`;
      for(const q of await all(sql(this.db,`SELECT id FROM questions WHERE session_id=? AND state IN ${open}`,s.id))){
        if(!keys.includes(q.id))await this.db.batch([
          sql(this.db,`UPDATE questions SET state='closed',closed_at=?,updated_at=? WHERE id=? AND state IN ${open} AND ${guard}`,now,now,q.id,s.id,data.sequence,s.registration_key),
          sql(this.db,"UPDATE question_replies SET state='rejected',result='stale',updated_at=? WHERE question_id=? AND state='queued' AND EXISTS(SELECT 1 FROM questions WHERE id=? AND state='closed')",now,q.id,q.id),
        ]);
      }
      for(const [id,request] of keyed){
        await sql(this.db,`INSERT OR IGNORE INTO questions(id,session_id,device_id,registration_key,request_json,created_at,updated_at)
          SELECT ?,?,?,?,?,?,? WHERE ${guard}`,id,s.id,device.id,s.registration_key,JSON.stringify(request),now,now,s.id,data.sequence,s.registration_key).run();
        // Keep current transport IDs for unanswered cards without changing the
        // card identity, selected answer, or terminal state.
        await sql(this.db,`UPDATE questions SET request_json=? WHERE id=? AND state='pending' AND ${guard}`,JSON.stringify(request),id,s.id,data.sequence,s.registration_key).run();
      }
    }return true;
  }
  async notice(session,eventId,text){
    const now=this.now();await sql(this.db,`INSERT OR IGNORE INTO controls(id,event_id,session_id,device_id,channel_id,user_id,thread_ts,kind,args,state,result_text,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,'question','[]','completed',?,?,?,?)`,crypto.randomUUID(),'question-'+eventId,session.id,session.device_id,session.channel_id,this.env.SLACK_OWNER_USER_ID,session.root_ts,text,now,now,now+600000).run();
  }
  async offer(session,eventId,q,index,value){
    const now=this.now();
    const inserted=await sql(this.db,`INSERT OR IGNORE INTO question_replies(id,event_id,question_id,question_index,value,created_at,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM questions q JOIN sessions s ON s.id=q.session_id JOIN devices d ON d.id=s.device_id
        WHERE q.id=? AND q.question_index=? AND q.state='pending' AND q.registration_key=s.registration_key AND s.mode!='off' AND d.revoked=0
        AND EXISTS(SELECT 1 FROM deliveries m WHERE m.question_id=q.id AND m.question_index=q.question_index AND m.state='sent' AND m.deleted_at IS NULL)) RETURNING id`,
      crypto.randomUUID(),eventId,q.id,index,value,now,now,q.id,index).first();
    if(!inserted&&!await sql(this.db,'SELECT id FROM question_replies WHERE event_id=?',eventId).first())await this.notice(session,eventId,'이미 답을 접수했거나 종료된 질문입니다. 현재 질문 또는 VS Code 상태를 확인해 주세요.');
  }
  async reaction(session,event,message){
    const option=NUMBER_REACTIONS.indexOf(event.kind);if(option<0)return;
    const q=await sql(this.db,'SELECT * FROM questions WHERE id=?',message.question_id??'').first();
    if(!q||q.state!=='pending'||q.question_index!==message.question_index){await this.notice(session,event.event_id,'이미 처리했거나 종료된 질문입니다. 최신 질문을 확인해 주세요.');return;}
    const value=JSON.parse(q.request_json).questions[q.question_index].options[option]?.label;
    if(value!==undefined)await this.offer(session,event.event_id,q,q.question_index,value);
  }
  async mention(session,payload,text){
    if(await sql(this.db,'SELECT id FROM question_replies WHERE event_id=?',payload.event_id).first())return true;
    const e=payload.event,at=typeof e.ts==='string'&&/^\d+\.\d+$/.test(e.ts)?Number(e.ts)*1000:null;
    const q=await sql(this.db,`SELECT * FROM questions WHERE session_id=? AND state IN ${open}`,session.id).first();
    if(!q){
      if(at!==null&&await sql(this.db,`SELECT q.id FROM questions q JOIN deliveries m ON m.question_id=q.id WHERE q.session_id=? AND q.closed_at>=? AND m.slack_ts IS NOT NULL AND CAST(m.slack_ts AS REAL)*1000<? LIMIT 1`,session.id,at,at).first()){
        await this.notice(session,payload.event_id,'종료된 질문에 대한 늦은 답변입니다. 새 작업으로 전달하지 않았습니다.');return true;
      }return false;
    }
    const card=await sql(this.db,"SELECT slack_ts FROM deliveries WHERE question_id=? AND question_index=? AND state='sent' AND deleted_at IS NULL",q.id,q.question_index).first();
    if(q.state!=='pending'||!card||at===null||at<=Number(card.slack_ts)*1000){await this.notice(session,payload.event_id,'현재 질문에 답을 받을 수 없습니다. 최신 질문의 번호 이모지를 누르거나 잠시 후 다시 답해 주세요.');return true;}
    if(!JSON.parse(q.request_json).questions[q.question_index].allowFreeform){await this.notice(session,payload.event_id,'이 질문은 번호 이모지로 선택해 주세요.');return true;}
    await this.offer(session,payload.event_id,q,q.question_index,text.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&'));return true;
  }
  async poll(device,version){
    if(version!==1)return [];
    const now=this.now();await sql(this.db,`UPDATE question_replies SET state='claimed',claim_token=?,updated_at=? WHERE id IN (
      SELECT a.id FROM question_replies a JOIN questions q ON q.id=a.question_id JOIN sessions s ON s.id=q.session_id WHERE q.device_id=? AND a.state='queued' AND q.state='pending' AND q.question_index=a.question_index AND s.mode!='off' AND s.registration_key=q.registration_key ORDER BY a.created_at LIMIT 10)`,randomToken(),now,device.id).run();
    return all(sql(this.db,`SELECT a.id,a.question_id,a.question_index,a.value,a.claim_token,q.session_id,q.registration_key,q.request_json,q.answers_json,s.conversation_id
      FROM question_replies a JOIN questions q ON q.id=a.question_id JOIN sessions s ON s.id=q.session_id WHERE q.device_id=? AND a.state='claimed' AND q.state IN ('pending','answering') AND q.question_index=a.question_index AND s.mode!='off' AND s.registration_key=q.registration_key ORDER BY a.created_at LIMIT 10`,device.id));
  }
  async result(device,data){
    if(!['accepted','submitted','stale','failed','uncertain'].includes(data.result)||typeof data.claimToken!=='string')return false;
    const a=await sql(this.db,`SELECT a.*,q.session_id,q.device_id,q.registration_key,q.request_json,q.answers_json,q.state AS question_state,s.registration_key AS current_grant,s.mode FROM question_replies a JOIN questions q ON q.id=a.question_id JOIN sessions s ON s.id=q.session_id WHERE a.id=? AND q.device_id=?`,data.id??'',device.id).first();
    if(!a||!equal(a.claim_token,data.claimToken))return false;
    if(a.state!=='claimed')return true;
    const now=this.now(),request=JSON.parse(a.request_json),answers=JSON.parse(a.answers_json);answers[a.question_index]=a.value;
    const stale=a.registration_key!==a.current_grant||a.mode==='off'||a.question_state==='closed';
    const result=stale?'stale':data.result,last=a.question_index===request.questions.length-1;
    if(result==='accepted'&&last||result==='submitted'&&!last)return false;
    if(data.turnId!==undefined&&!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(data.turnId))return false;
    const state=result==='accepted'?'submitted':result==='submitted'?'submitted':result==='uncertain'?'uncertain':'rejected';
    const qState=result==='accepted'?'pending':result==='submitted'?'submitted':result==='uncertain'?'uncertain':result==='stale'?'closed':'pending';
    const statements=[
      sql(this.db,`UPDATE questions SET question_index=?,answers_json=?,state=?,updated_at=?,closed_at=? WHERE id=? AND question_index=? AND state!='closed' AND EXISTS(SELECT 1 FROM question_replies WHERE id=? AND state='claimed') AND EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=questions.session_id AND s.registration_key=questions.registration_key AND s.mode!='off' AND d.revoked=0)`,result==='accepted'?a.question_index+1:a.question_index,['accepted','submitted'].includes(result)?JSON.stringify(answers):a.answers_json,qState,now,['submitted','stale'].includes(result)?now:null,a.question_id,a.question_index,a.id),
      sql(this.db,"UPDATE question_replies SET state=?,result=?,updated_at=? WHERE id=? AND state='claimed'",state,result,now,a.id),
    ];
    // An async answer after a completed turn starts a continuation in the same
    // conversation. Track its completion even if one-time mode became mute.
    if(result==='submitted'&&request.kind==='async'&&data.turnId&&data.turnId!==request.turnId)statements.push(sql(this.db,`INSERT OR IGNORE INTO jobs(id,event_id,session_id,device_id,state,prompt,claim_token,turn_id,created_at,updated_at) SELECT ?,?,?,?,'running','Question answer continuation',?,?,?,? WHERE EXISTS(SELECT 1 FROM questions q JOIN sessions s ON s.id=q.session_id JOIN devices d ON d.id=s.device_id WHERE q.id=? AND q.state='submitted' AND s.registration_key=q.registration_key AND s.mode!='off' AND d.revoked=0)`,'question-'+a.id,'question-'+a.event_id,a.session_id,a.device_id,a.claim_token,data.turnId,now,now,a.question_id));
    await this.db.batch(statements);
    if(['failed','uncertain','stale'].includes(result)){const s=await sql(this.db,'SELECT * FROM sessions WHERE id=?',a.session_id).first();await this.notice(s,'result-'+a.id,result==='uncertain'?'답변 전달 여부를 확인하지 못했습니다. 자동 재전송하지 않으니 VS Code에서 확인해 주세요.':result==='stale'?'이미 답했거나 취소·변경된 질문입니다. 답변을 전달하지 않았습니다.':'현재 질문을 확인하지 못했습니다. VS Code 연결을 확인한 뒤 다시 답해 주세요.');}
    return true;
  }
  async prepare(){
    const now=this.now();await sql(this.db,`UPDATE questions SET state='closed',closed_at=?,updated_at=? WHERE state IN ${open} AND NOT EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=questions.session_id AND s.mode!='off' AND s.registration_key=questions.registration_key AND d.revoked=0)`,now,now).run();
    const rows=await all(sql(this.db,"SELECT q.* FROM questions q WHERE q.state='pending' LIMIT 100"));
    for(const q of rows){const part=questionCard(JSON.parse(q.request_json),q.question_index,this.env.SLACK_OWNER_USER_ID);
      await sql(this.db,`INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,blocks_json,question_id,question_index,created_at,available_at,updated_at)
        SELECT ?,?,'question',?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM questions WHERE id=? AND state='pending' AND question_index=?)`,
        `question:${q.id}:${q.question_index}`,q.session_id,part.text,JSON.stringify(part.blocks),q.id,q.question_index,now,now,now,q.id,q.question_index).run();
    }
    await sql(this.db,`UPDATE deliveries SET state='failed',error='question_closed',updated_at=? WHERE kind='question' AND state='pending' AND NOT EXISTS(SELECT 1 FROM questions q JOIN sessions s ON s.id=q.session_id JOIN devices d ON d.id=s.device_id WHERE q.id=deliveries.question_id AND q.state='pending' AND q.question_index=deliveries.question_index AND s.registration_key=q.registration_key AND s.mode!='off' AND d.revoked=0)`,now).run();
    for(const m of await all(sql(this.db,`SELECT m.id,m.question_index,q.request_json FROM deliveries m JOIN questions q ON q.id=m.question_id WHERE m.state='sent' AND m.deleted_at IS NULL AND q.state='pending' AND q.question_index=m.question_index AND NOT EXISTS(SELECT 1 FROM shortcuts k WHERE k.delivery_id=m.id) LIMIT 10`))){
      const options=JSON.parse(m.request_json).questions[m.question_index].options;
      if(options.length)await this.db.batch(NUMBER_REACTIONS.slice(0,options.length).map(name=>sql(this.db,'INSERT OR IGNORE INTO shortcuts(id,delivery_id,name) VALUES(?,?,?)',m.id+':'+name,m.id,name)));
    }
  }
  async updateCards(limit=4){
    const rows=await all(sql(this.db,`SELECT m.*,q.state AS qstate,q.question_index AS current_index,q.request_json,s.channel_id FROM deliveries m JOIN questions q ON q.id=m.question_id JOIN sessions s ON s.id=q.session_id
      WHERE m.state='sent' AND m.deleted_at IS NULL AND m.available_at<=? AND (q.state!='pending' OR m.question_index<q.question_index)
      AND COALESCE(m.question_status,'')!=CASE q.state WHEN 'closed' THEN '종료된 질문입니다. VS Code에서 답했거나 질문이 취소·변경되었습니다.' WHEN 'submitted' THEN '답변을 Codex에 전달했습니다.' WHEN 'uncertain' THEN '답변 전달 여부를 확인해야 합니다. VS Code에서 확인해 주세요.' ELSE '답변을 저장했습니다. 다음 질문에 답해 주세요.' END
      ORDER BY m.created_at LIMIT 100`,this.now()));
    let sent=0;for(const m of rows){
      const status=m.qstate==='closed'?'종료된 질문입니다. VS Code에서 답했거나 질문이 취소·변경되었습니다.':m.qstate==='submitted'?'답변을 Codex에 전달했습니다.':m.qstate==='uncertain'?'답변 전달 여부를 확인해야 합니다. VS Code에서 확인해 주세요.':m.question_index<m.current_index?'답변을 저장했습니다. 다음 질문에 답해 주세요.':'';
      if(!status||m.question_status===status)continue;if(sent++>=limit)break;
      const part=questionCard(JSON.parse(m.request_json),m.question_index,this.env.SLACK_OWNER_USER_ID,status);
      try{
        const response=await this.fetch('https://slack.com/api/chat.update',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json',authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`},body:JSON.stringify({channel:m.channel_id,ts:m.slack_ts,...part,parse:'none'})});
        const data=response.ok?await response.json():{};
        if(data.ok===true||data.error==='message_not_found')await sql(this.db,'UPDATE deliveries SET question_status=? WHERE id=?',status,m.id).run();
        else await sql(this.db,'UPDATE deliveries SET available_at=? WHERE id=?',this.now()+30000,m.id).run();
      }catch{await sql(this.db,'UPDATE deliveries SET available_at=? WHERE id=?',this.now()+30000,m.id).run();}
    }
  }
}
