import {boundedText,sha256,equal} from './security.mjs';
import {uploadURL,validFile} from './attachment-protocol.mjs';
const sql=(db,q,...p)=>db.prepare(q).bind(...p),id=/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/;
const code=e=>/^[a-z_]{1,80}$/.test(e?.code??'')?e.code:'upload_unconfirmed';
const fault=c=>Object.assign(new Error(c),{code:c});
export class AttachmentQueue {
 constructor({db,env,fetch,now}){Object.assign(this,{db,env,fetch,now});}
 async authorize(device,data,readOnly=false){
  if(!id.test(data.sessionId??'')||!id.test(data.turnId??'')||typeof data.registrationKey!=='string')return null;
  const s=await sql(this.db,`SELECT s.* FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.device_id=? AND s.registration_key=? AND s.mode!='off' AND d.revoked=0`,data.sessionId,device.id,data.registrationKey).first();if(!s)return null;
  if(data.jobId){const j=await sql(this.db,'SELECT * FROM jobs WHERE id=? AND device_id=? AND session_id=?',data.jobId,device.id,s.id).first();if(!j||j.turn_id!==data.turnId||!equal(j.claim_token,data.claimToken)||!['running',...(readOnly?['completed']:[])].includes(j.state))return null;}
  else if(!readOnly&&(!['watch','once'].includes(s.mode)||(s.mode==='once'&&s.once_turn_id&&s.once_turn_id!==data.turnId)))return null;
  if(!readOnly&&await sql(this.db,'SELECT id FROM completions WHERE session_id=? AND turn_id=?',s.id,data.turnId).first())return null;
  return s;
 }
 async api(method,data,signal=AbortSignal.timeout(8000)){
  const read=method==='files.info',form=method==='files.getUploadURLExternal';
  const u=new URL('https://slack.com/api/'+method);if(read)u.search=new URLSearchParams(data).toString();
  const response=await this.fetch(u.href,{method:read?'GET':'POST',redirect:'manual',signal,headers:{authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`,...(!read?{'content-type':form?'application/x-www-form-urlencoded':'application/json'}:{})},...(!read?{body:form?new URLSearchParams(data).toString():JSON.stringify(data)}:{})});
  if(!response.ok)throw fault(response.status===429?'rate_limited':'upload_unconfirmed');
  const result=JSON.parse(await boundedText(response,256*1024));if(result.ok!==true)throw fault(/^[a-z_]{1,80}$/.test(result.error??'')?result.error:'upload_unconfirmed');return result;
 }
 view(row){return {id:row.id,state:row.state,...(row.state==='ready'&&uploadURL(row.upload_url)?{uploadUrl:row.upload_url}:{}),...(row.state==='done'&&row.permalink?{url:row.permalink}:{}),...(row.error?{error:row.error}:{})};}
 async handle(device,data){
  if(!['begin','complete','status'].includes(data.action))return null;
  const s=await this.authorize(device,data,data.action==='status');if(!s)return {state:'cancelled',error:'registration_changed'};
  if(!s.root_ts||!s.channel_id)return {state:'waiting',error:'thread_not_ready'};
  const key=data.action==='begin'?await sha256(JSON.stringify([s.id,data.turnId,data.file?.index])):data.id;
  let row=typeof key==='string'?await sql(this.db,'SELECT * FROM attachments WHERE id=? AND device_id=?',key,device.id).first():null;
  if(data.action==='begin'){
   if(!validFile(data.file))return null;
   const f=data.file;
   if(row&&(row.filename!==f.name||row.size!==f.size||row.digest!==f.digest))return null;
   if(!row){
    const now=this.now();row=await sql(this.db,`INSERT OR IGNORE INTO attachments(id,session_id,device_id,turn_id,registration_key,job_id,channel_id,thread_ts,position,filename,size,digest,state,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'allocating',?,? WHERE EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.registration_key=? AND s.mode!='off' AND d.revoked=0) RETURNING *`,key,s.id,device.id,data.turnId,s.registration_key,data.jobId??null,s.channel_id,s.root_ts,f.index,f.name,f.size,f.digest,now,now,s.id,s.registration_key).first();
    if(row){try{
      const ticket=await this.api('files.getUploadURLExternal',{filename:f.name,length:String(f.size)});
      if(!/^F[A-Z0-9]+$/.test(ticket.file_id??'')||!uploadURL(ticket.upload_url))throw fault('invalid_upload_url');
      if(!await this.authorize(device,data))throw fault('registration_changed');
      await sql(this.db,"UPDATE attachments SET state='ready',file_id=?,upload_url=?,updated_at=? WHERE id=? AND state='allocating'",ticket.file_id,ticket.upload_url,this.now(),key).run();
     }catch(e){await sql(this.db,"UPDATE attachments SET state='failed',error=?,updated_at=? WHERE id=? AND state='allocating'",code(e),this.now(),key).run();}
    }
    row=await sql(this.db,'SELECT * FROM attachments WHERE id=? AND device_id=?',key,device.id).first();
   }
  }
  if(!row||row.session_id!==s.id||row.turn_id!==data.turnId||row.registration_key!==s.registration_key||row.channel_id!==s.channel_id||row.thread_ts!==s.root_ts||(row.job_id??null)!==(data.jobId??null))return null;
  if(data.action==='complete'&&row.state==='ready'){
   const claimed=await sql(this.db,`UPDATE attachments SET state='sharing',upload_url=NULL,updated_at=? WHERE id=? AND state='ready' AND EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=attachments.session_id AND s.registration_key=attachments.registration_key AND s.mode!='off' AND d.revoked=0) RETURNING id`,this.now(),key).first();
   if(claimed){try{
     if(!await this.authorize(device,data))throw fault('registration_changed');
     await this.api('files.completeUploadExternal',{files:[{id:row.file_id,title:row.filename}],channel_id:row.channel_id,thread_ts:row.thread_ts});
     await sql(this.db,"UPDATE attachments SET state='shared',updated_at=?,error=NULL WHERE id=? AND state='sharing'",this.now(),key).run();
    }catch(e){const c=code(e),definite=['missing_scope','invalid_auth','not_in_channel','channel_not_found','file_not_found','file_type_not_allowed','registration_changed','rate_limited'].includes(c);await sql(this.db,"UPDATE attachments SET state=?,error=?,updated_at=? WHERE id=? AND state='sharing'",definite?'failed':'uncertain',c,this.now(),key).run();}
   }
  }
  row=await sql(this.db,'SELECT * FROM attachments WHERE id=?',key).first();
  if(data.action!=='begin'&&['shared','sharing','uncertain'].includes(row.state))row=await this.reconcile(row);
  return this.view(row);
 }
 async reconcile(row){
  try{
   const {file}=await this.api('files.info',{file:row.file_id});
   const shares=[...(file?.shares?.public?.[row.channel_id]??[]),...(file?.shares?.private?.[row.channel_id]??[])];
   const share=shares.find(s=>s.thread_ts===row.thread_ts&&typeof s.ts==='string'&&/^\d+\.\d+$/.test(s.ts));
   const u=new URL(file?.permalink);
   if(file.id!==row.file_id||file.user!==this.env.SLACK_BOT_USER_ID||!share||u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.search||!/^[a-z0-9-]+\.slack\.com$/.test(u.hostname)||!u.pathname.startsWith(`/files/${file.user}/${file.id}/`))return row;
   const now=this.now();await this.db.batch([
    sql(this.db,"UPDATE attachments SET state='done',permalink=?,slack_ts=?,upload_url=NULL,error=NULL,updated_at=? WHERE id=? AND state IN ('shared','sharing','uncertain')",u.href,share.ts,now,row.id),
    sql(this.db,`INSERT OR IGNORE INTO deliveries(id,session_id,kind,text,state,slack_ts,created_at,updated_at,available_at) SELECT ?,?,'attachment',?,'sent',?,?,?,? WHERE EXISTS(SELECT 1 FROM attachments WHERE id=? AND state='done')`,'attachment:'+row.id,row.session_id,row.filename,share.ts,now,now,now,row.id),
   ]);return await sql(this.db,'SELECT * FROM attachments WHERE id=?',row.id).first();
  }catch{return row;}
 }
}
