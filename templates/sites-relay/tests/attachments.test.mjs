import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {AttachmentQueue} from '../relay/attachments.mjs';
import {uploadURL,validFile,MAX_FILE} from '../relay/attachment-protocol.mjs';
const metadata={index:0,name:'result.png',size:12,digest:'a'.repeat(64)};
async function setup(t){
 const f=fixture();t.after(f.close);const pc=await f.pair(),session=await f.session(pc);await f.relay.flush();
 const root=f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(session.id).root_ts;
 const scope={sessionId:session.id,turnId:'turn-attachments-01',registrationKey:session.registrationKey};
 const calls=[];let shared=false;
 const slack=async(url,options)=>{const u=new URL(url),method=u.pathname.split('/').at(-1);assert.equal(u.origin,'https://slack.com');assert.equal(options.redirect,'manual');assert.equal(options.headers.authorization,'Bearer xoxb-test');const body=options.method==='GET'?Object.fromEntries(u.searchParams):options.headers['content-type']==='application/json'?JSON.parse(options.body):Object.fromEntries(new URLSearchParams(options.body));calls.push({method,body});
  if(method==='files.getUploadURLExternal')return Response.json({ok:true,file_id:'FTEST',upload_url:'https://files.slack.com/upload/test-capability'});
  if(method==='files.completeUploadExternal'){assert.deepEqual(body,{files:[{id:'FTEST',title:metadata.name}],channel_id:'CTEST',thread_ts:root});shared=true;return Response.json({ok:true});}
  if(method==='files.info')return Response.json({ok:true,file:{id:'FTEST',user:'UBOT',permalink:'https://test-workspace.slack.com/files/UBOT/FTEST/result.png',shares:{public:{CTEST:shared?[{thread_ts:root,ts:'1800000001.000001'}]:[]}}}});
  throw Error('Unexpected method');
 };
 f.relay.attachments.fetch=slack;
 const invoke=(action,extra={})=>f.device(pc,'attachments',{...scope,action,...extra});
 return {...f,pc,session,root,scope,calls,slack,invoke,row:()=>f.database.prepare('SELECT * FROM attachments').get()};
}
test('attachment tickets validate strict Slack upload host, limits and metadata',()=>{
 assert.equal(uploadURL('https://files.slack.com/upload/test?signature=test'),true);
 for(const url of ['http://files.slack.com/upload/x','https://files.slack.com.evil.test/upload/x','https://files.slack.com:8080/upload/x','https://user@files.slack.com/upload/x','https://files.slack.com/upload/x#fragment','https://files.slack.com/api/x',' https://files.slack.com/upload/x','https://files.slack.com\\upload/x'])assert.equal(uploadURL(url),false,url);
 assert.equal(validFile(metadata),true);for(const f of [{index:10},{index:-1},{size:MAX_FILE+1},{size:0},{size:1.2},{name:'../x'},{name:'x\n'},{digest:'bad'}])assert.equal(Boolean(validFile({...metadata,...f})),false);
});
test('ticket and share are durable, idempotent, bound to the exact thread and advance the thread reference',async t=>{
 const f=await setup(t);const {data:ticket}=await f.invoke('begin',{file:metadata});assert.equal(ticket.state,'ready');assert.equal(f.row().digest,metadata.digest);assert.deepEqual(f.calls[0].body,{filename:metadata.name,length:'12'});
 assert.deepEqual((await f.invoke('begin',{file:metadata})).data,ticket);assert.equal(f.calls.length,1);
 const results=await Promise.all([f.invoke('complete',{id:ticket.id}),f.invoke('complete',{id:ticket.id})]);assert.ok(results.some(r=>r.data.state==='done'));
 assert.equal(f.calls.filter(c=>c.method==='files.completeUploadExternal').length,1);
 assert.equal(f.row().upload_url,null);assert.equal(f.row().state,'done');assert.equal((await f.invoke('status',{id:ticket.id})).data.url,'https://test-workspace.slack.com/files/UBOT/FTEST/result.png');
 const deliveries=f.database.prepare("SELECT * FROM deliveries WHERE kind='attachment'").all();assert.equal(deliveries.length,1);assert.equal(deliveries[0].slack_ts,'1800000001.000001');
 f.advance(30001);await f.relay.flush();
 assert.equal(f.database.prepare('SELECT target_ts FROM thread_navigation WHERE session_id=?').get(f.session.id).target_ts,'1800000001.000001');
 assert.equal(f.messages.length,1,'only the pre-existing root is posted by this fixture');
});
test('unknown share outcome is read back without repeating completion API across restart',async t=>{
 const f=await setup(t),ticket=(await f.invoke('begin',{file:metadata})).data;
 f.relay.attachments.fetch=async(u,o)=>{const result=await f.slack(u,o);if(u.endsWith('/files.completeUploadExternal'))throw Error('lost reply');return result;};
 assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'done');
 f.relay.attachments=new AttachmentQueue({db:f.env.DB,env:f.env,fetch:f.slack,now:()=>1800000000000});
 assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'done');assert.equal(f.calls.filter(c=>c.method==='files.completeUploadExternal').length,1);
});
test('unconfirmed share never retries; readonly reconciliation cannot accept another thread, file or owner',async t=>{
 for(const mismatch of ['thread','file','owner','url']){
  const f=await setup(t),ticket=(await f.invoke('begin',{file:metadata})).data;
  f.relay.attachments.fetch=async(u,o)=>{if(u.endsWith('/files.completeUploadExternal')){f.calls.push({method:'files.completeUploadExternal'});throw Error('network lost');}const r=await f.slack(u,o),data=await r.json();if(u.includes('/files.info')){data.file.shares.public.CTEST=[{thread_ts:mismatch==='thread'?'999.000001':f.root,ts:'1800000001.000001'}];if(mismatch==='file')data.file.id='FOTHER';if(mismatch==='owner')data.file.user='UOTHER';if(mismatch==='url')data.file.permalink='https://evil.test/files/UBOT/FTEST/result.png';}return Response.json(data);};
  assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'uncertain');await f.invoke('complete',{id:ticket.id});await f.invoke('status',{id:ticket.id});assert.equal(f.calls.filter(c=>c.method==='files.completeUploadExternal').length,1);assert.equal(f.database.prepare("SELECT COUNT(*) n FROM deliveries WHERE kind='attachment'").get().n,0);
 }
});
test('devices, grants, modes, consumed turns and metadata cannot cross attachment authorization',async t=>{
 const f=await setup(t),ticket=(await f.invoke('begin',{file:metadata})).data,other=await f.pair('Other PC');
 for(const extra of [{registrationKey:'wrong'},{sessionId:'session-unknown'}])assert.equal((await f.invoke('complete',{id:ticket.id,...extra})).data.state,'cancelled');
 assert.equal((await f.device(other,'attachments',{...f.scope,action:'status',id:ticket.id})).data.state,'cancelled');
 assert.equal((await f.invoke('begin',{file:{...metadata,size:13}})).status,403);
 assert.equal((await f.invoke('complete',{id:ticket.id,turnId:'turn-other-01'})).status,403);
 f.database.prepare("UPDATE sessions SET mode='mute' WHERE id=?").run(f.session.id);assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'cancelled');assert.equal((await f.invoke('status',{id:ticket.id})).data.state,'ready');
 f.database.prepare("UPDATE sessions SET mode='once',once_turn_id='turn-different' WHERE id=?").run(f.session.id);assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'cancelled');
 f.database.prepare("UPDATE sessions SET mode='watch' WHERE id=?").run(f.session.id);await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:f.scope.turnId,text:'done'});assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'cancelled');assert.equal((await f.invoke('status',{id:ticket.id})).data.state,'ready');
 assert.equal(f.calls.filter(c=>c.method==='files.completeUploadExternal').length,0);
});
test('revocation during ticket allocation never releases upload capability',async t=>{
 const f=await setup(t);f.relay.attachments.fetch=async(u,o)=>{const r=await f.slack(u,o);f.database.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(f.pc.id);return r;};
 const r=await f.invoke('begin',{file:metadata});assert.equal(r.data.state,'failed');assert.equal(r.data.uploadUrl,undefined);assert.equal(f.row().upload_url,null);
});

test('new conversations wait for their root before allocating files',async t=>{
 const f=await setup(t);f.database.prepare('UPDATE sessions SET root_ts=NULL WHERE id=?').run(f.session.id);assert.equal((await f.invoke('begin',{file:metadata})).data.state,'waiting');assert.equal(f.calls.length,0);assert.equal(f.row(),undefined);
 f.database.prepare('UPDATE sessions SET root_ts=? WHERE id=?').run(f.root,f.session.id);assert.equal((await f.invoke('begin',{file:metadata})).data.state,'ready');
});
test('unsafe tickets, redirects, missing scope and interrupted allocation stay unshared',async t=>{
 for(const response of [Response.json({ok:true,file_id:'FTEST',upload_url:'https://evil.test/upload/x'}),new Response(null,{status:302,headers:{location:'https://evil.test'}}),Response.json({ok:false,error:'missing_scope'})]){
  const f=await setup(t);let calls=0;f.relay.attachments.fetch=async()=>{calls++;return response;};const ticket=(await f.invoke('begin',{file:metadata})).data;assert.equal(ticket.state,'failed');assert.equal(ticket.uploadUrl,undefined);await f.invoke('begin',{file:metadata});assert.equal(calls,1);
 }
 const f=await setup(t),ticket=(await f.invoke('begin',{file:metadata})).data;f.database.prepare("UPDATE attachments SET state='allocating',file_id=NULL,upload_url=NULL").run();assert.equal((await f.invoke('begin',{file:metadata})).data.state,'allocating');assert.equal(f.calls.length,1);assert.equal((await f.invoke('complete',{id:ticket.id})).data.state,'allocating');
});
test('Slack job attachments require its running turn and claim, and remain supported while muted',async t=>{
 const f=await setup(t);await f.event(f.session);const {data:poll}=await f.device(f.pc,'poll');const job=poll.jobs[0];
 await f.device(f.pc,'job',{id:job.id,claimToken:job.claim_token,state:'running',turnId:f.scope.turnId});f.database.prepare("UPDATE sessions SET mode='mute' WHERE id=?").run(f.session.id);
 const args={file:metadata,jobId:job.id,claimToken:job.claim_token};assert.equal((await f.invoke('begin',{...args,claimToken:'bad'})).data.state,'cancelled');assert.equal((await f.invoke('begin',{...args,turnId:'turn-wrong-01'})).data.state,'cancelled');
 const ticket=(await f.invoke('begin',args)).data;assert.equal(ticket.state,'ready');assert.equal((await f.invoke('complete',{id:ticket.id,jobId:job.id,claimToken:job.claim_token})).data.state,'done');
});
