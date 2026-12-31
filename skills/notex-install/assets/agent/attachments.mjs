import {readFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {prepareAttachments,folderFor} from './attachment-files.mjs';
import {atomicJson,readJson} from './local.mjs';
import {uploadURL} from './attachment-protocol.mjs';
const same=(s,r)=>s&&s.id===r.id&&s.conversationId===r.conversationId&&s.mode!=='off'&&(s.registrationKey??'')===(r.registrationKey??'');
const safeCode=e=>/^[A-Za-z_]{1,80}$/.test(e?.code??'')?e.code:'upload_failed';
const fileURL=value=>{try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&!u.search&&/^[a-z0-9-]+\.slack\.com$/.test(u.hostname)&&/^\/files\/[UW][A-Z0-9]+\/F[A-Z0-9]+\//.test(u.pathname);}catch{return false;}};
const label=value=>value.replace(/[\\[\]`*_]/g,'\\$&').replace(/[\r\n]/g,' ');
export function attachmentReport(bundle){
 let text=bundle.originalText;const notes=[...bundle.errors];
 for(const link of [...bundle.links].reverse()){const f=bundle.files[link.fileIndex];if(f?.url&&fileURL(f.url))text=text.slice(0,link.start)+`[${label(link.label)}](${f.url})`+text.slice(link.end);}
 for(const [index,f]of bundle.files.entries()){
  if(f.url&&!bundle.links.some(l=>l.fileIndex===index))notes.push(`[${label(f.name)}](${f.url})`);
  if(f.status==='failed')notes.push(`${label(f.name)}: 첨부 실패 (${f.error||'upload_failed'}).`);
  if(f.status==='uncertain')notes.push(`${label(f.name)}: 전송 결과 확인이 필요합니다. 중복 업로드하지 않았습니다.`);
  if(f.status==='shared')notes.push(`${label(f.name)}: 스레드에 첨부했습니다. 파일 링크는 확인하지 못했습니다.`);
 }
 if(notes.length){const tag=/(?:\r?\n)<!-- notex:confirm -->\s*$/.exec(text);if(tag)text=text.slice(0,tag.index);text+='\n\n첨부 파일\n'+notes.join('\n');if(tag)text+='\n\n<!-- notex:confirm -->';}
 return text;
}
export class AttachmentSender {
 constructor({policy,root,client,registrations,fetch=(...a)=>globalThis.fetch(...a)}){Object.assign(this,{policy,root,client,registrations,fetch});}
 async eligible(registration){return same((await this.registrations()).find(s=>s.id===registration.id),registration);}
 async send({payload,completion,registration}){
  const check=async()=>{
    if(!this.policy)return;
    if(payload.turnId!==completion.turnId||registration.conversationId!==completion.id||payload.sessionId!==registration.id||
       await this.policy(registration,completion.turnId,payload.jobId?'job':'auto')!=='allow')
      throw Object.assign(Error('Delivery no longer authorized.'),{retry:true});
  };
  const post=async body=>{await check();return this.client.post('/api/relay/device/completions',body);};
  await check();
  if(!await this.eligible(registration))return post(payload);
  const folder=folderFor(this.root,completion.id,completion.turnId),path=join(folder,'bundle.json');
  let bundle=await readJson(path,null);
  if(!bundle){
   try{bundle=await prepareAttachments(this.root,completion);}catch{bundle={originalText:payload.text,files:[],links:[],errors:['첨부 파일을 준비하지 못했습니다.']};}
   if(!bundle.files.length&&!bundle.errors.length)return post(payload);
   bundle.grant=registration.registrationKey??'';await atomicJson(path,bundle);
  }
  const save=()=>atomicJson(path,bundle);
  if(bundle.grant!==(registration.registrationKey??''))return post(payload);
  const cleanup=async()=>{for(const file of bundle.files)await unlink(file.blob).catch(()=>{});};
  if(bundle.done){await cleanup();return {ok:true,duplicate:true};}
  const scope={sessionId:payload.sessionId,turnId:payload.turnId,registrationKey:registration.registrationKey??'',...(payload.jobId?{jobId:payload.jobId,claimToken:payload.claimToken}:{})};
  const api=async(action,extra={})=>{await check();return this.client.post('/api/relay/device/attachments',{...scope,action,...extra});};
  for(const [index,file] of bundle.files.entries()){
   if(bundle.renderedText||['done','shared','failed','uncertain'].includes(file.status))continue;
   if(file.status==='uploading'){file.status='uncertain';await save();continue;}
   try{
    if(!await this.eligible(registration))throw Object.assign(new Error('Registration changed'),{code:'registration_changed'});
    let result;
    if(file.status==='sharing')result=await api('status',{id:file.attachmentId});
    else {
     await check();
     const bytes=await readFile(file.blob);
     if(bytes.length!==file.size||createHash('sha256').update(bytes).digest('hex')!==file.digest)throw Object.assign(new Error('Snapshot changed'),{code:'attachment_snapshot_changed'});
     const ticket=await api('begin',{file:{index,name:file.name,size:file.size,digest:file.digest}});file.attachmentId=ticket.id;
     if(ticket.state==='waiting')throw Object.assign(new Error('Thread is not ready'),{retry:true});
     if(ticket.state!=='ready')result=ticket;
     else {
      if(!uploadURL(ticket.uploadUrl))throw Object.assign(new Error('Invalid upload URL'),{code:'invalid_upload_url'});
      if(!await this.eligible(registration))throw Object.assign(new Error('Registration changed'),{code:'registration_changed'});
      await check();file.status='uploading';await save();
      const r=await this.fetch(ticket.uploadUrl,{method:'POST',body:bytes,headers:{'content-type':'application/octet-stream'},redirect:'manual',signal:AbortSignal.timeout(60000)});await r.body?.cancel();
      if(!r.ok)throw Object.assign(new Error('Upload rejected'),{code:'upload_failed',definite:true});
      file.status='sharing';await save();
      if(!await this.eligible(registration))throw Object.assign(new Error('Registration changed'),{code:'registration_changed',definite:true});
      result=await api('complete',{id:file.attachmentId});
     }
    }
    file.status=result.state==='done'&&fileURL(result.url)?'done':result.state==='shared'?'shared':['failed','cancelled'].includes(result.state)?'failed':'uncertain';
    if(file.status==='done')file.url=result.url;
    if(result.error&&/^[a-z_]{1,80}$/.test(result.error))file.error=result.error;
   }catch(e){
    if(e.retry)throw e;
    file.error=safeCode(e);
    if(file.status==='sharing'&&!e.definite&&file.attachmentId){
     try{const result=await api('status',{id:file.attachmentId});if(result.state==='done'&&fileURL(result.url)){file.status='done';file.url=result.url;}else if(result.state==='shared')file.status='shared';else file.status='uncertain';}catch{file.status='uncertain';}
    }else file.status=['uploading','sharing'].includes(file.status)&&!e.definite?'uncertain':'failed';
   }
   await save();
  }
  if(!bundle.renderedText){bundle.renderedText=attachmentReport(bundle);if(bundle.renderedText.length>100000)bundle.renderedText=payload.text;await save();}
  const result=await post({...payload,text:bundle.renderedText});bundle.done=true;await save();
  await cleanup();
  return result;
 }
}
