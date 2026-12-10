import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localLinks,snapshotFile,prepareAttachments,registerAttachment,attachToConversation,folderFor} from '../../../skills/notex-install/assets/agent/attachment-files.mjs';
import {AttachmentSender,attachmentReport} from '../../../skills/notex-install/assets/agent/attachments.mjs';
import {atomicJson,readJson} from '../../../skills/notex-install/assets/agent/local.mjs';
const id='conversation-attachments',turnId='turn-attachments-01',sessionId='session-attachments';
async function setup(t){
 const work=await mkdtemp(join(tmpdir(),'notex-attachments-'));t.after(()=>rm(work,{recursive:true,force:true}));const root=join(work,'cache');await mkdir(root);
 const path=join(work,'figure image.png');await writeFile(path,'original-bytes');
 let registration={id:sessionId,conversationId:id,mode:'watch',registrationKey:'grant-test'};
 await atomicJson(join(root,'sessions.json'),[registration]);await atomicJson(join(root,'journal.json'),{version:1,jobs:{},watches:{}});
 const calls=[],uploads=[];let lost=false;
 const client={post:async(route,body)=>{calls.push({route,body});if(route.endsWith('/completions'))return {ok:true};if(body.action==='begin')return {id:'attachment-test',state:'ready',uploadUrl:'https://files.slack.com/upload/test-capability'};if(body.action==='complete'&&lost)throw Error('lost reply');return {id:'attachment-test',state:'done',url:'https://test-workspace.slack.com/files/UBOT/FTEST/image.png'};}};
 const sender=new AttachmentSender({root,client,registrations:async()=>[registration],fetch:async(url,options)=>{uploads.push({url,options});return new Response('OK');}});
 const completion={id,turnId,cwd:work,text:'![image](<figure image.png>)'},payload={sessionId,turnId,text:completion.text};
 return {root,work,path,sender,calls,uploads,completion,payload,get registration(){return registration;},set registration(v){registration=v;},set lost(v){lost=v;},send:()=>sender.send({payload,completion,registration}),bundle:()=>readJson(join(folderFor(root,id,turnId),'bundle.json'))};
}
test('local Markdown extraction excludes code, anchors and web URLs while preserving spans',()=>{
 const text='[file](<C:/work/report.txt:12>) ![image](./image.png) [url](https://example.com) [anchor](#section)\n`[example](secret.txt)`\n```text\n[file](code.txt)\n```\n[file](file:///C:/work/result.pdf#L20)';
 const links=localLinks(text);assert.equal(links.length,3);assert.equal(links[0].path,'C:/work/report.txt:12');assert.equal(text.slice(links[1].start,links[1].end),'![image](./image.png)');
});
test('snapshots use original bytes, strip source-line anchors and deduplicate image/file references',async t=>{
 const f=await setup(t);await registerAttachment(f.root,{id,turnId,path:f.path});await writeFile(f.path,'later bytes');
 const bundle=await prepareAttachments(f.root,{...f.completion,text:'[file](<figure image.png:12>) ![image](<figure image.png#L1-L3>)'});
 assert.equal(bundle.files.length,1);assert.equal(bundle.links[0].fileIndex,0);assert.equal(bundle.links[1].fileIndex,0);
 assert.equal(await readFile(bundle.files[0].blob,'utf8'),'original-bytes');assert.equal(bundle.errors.length,0);
});
test('empty, oversized, directory, UNC, ADS and credential/cache paths are refused',async t=>{
 const f=await setup(t),folder=folderFor(f.root,id,turnId);await writeFile(join(f.work,'empty'),'');await writeFile(join(f.work,'oversized'),Buffer.alloc(20*1024*1024+1));await writeFile(join(f.work,'.env'),'secret');await writeFile(join(f.root,'private'),'private');
 for(const path of ['empty','oversized','.env',f.work,join(f.root,'private'),'//server/share/file',f.path+':secret'])await assert.rejects(snapshotFile(f.root,folder,path,f.work));
 await assert.rejects(snapshotFile(f.root,folder,'figure image.png'),/missing_working_directory/);
});
test('attachment limit is ten and inaccessible links produce bounded notes',async t=>{
 const f=await setup(t);for(let i=0;i<12;i++)await writeFile(join(f.work,`file${i}.txt`),'test');
 const b=await prepareAttachments(f.root,{...f.completion,text:Array.from({length:12},(_,i)=>`[file${i}](file${i}.txt)`).join('\n')});assert.equal(b.files.length,10);assert.equal(b.errors.length,2);assert.ok(b.errors.every(e=>e.includes('too_many_files')));
});
test('explicit attachment resolves only verified current turn and rejects unregistered or delivered turns',async t=>{
 const f=await setup(t);const request={conversationId:id,path:f.path,readStatus:async({id:target})=>{assert.equal(target,id);return {available:true,activity:{working:true,turnId}};}};
 assert.equal(await attachToConversation(f.root,request),'figure image.png');await assert.rejects(attachToConversation(f.root,{...request,conversationId:'conversation-other'}),/Connect/);
 await assert.rejects(attachToConversation(f.root,{...request,readStatus:async()=>({available:true,activity:{working:false}})}),/No active/);
 await atomicJson(join(f.root,'journal.json'),{version:1,jobs:{},watches:{[`${sessionId}:${turnId}`]:{done:true}}});await assert.rejects(attachToConversation(f.root,{...request,turnId}),/already/);
});
test('direct upload sends immutable bytes without credentials and reports Slack file link once',async t=>{
 const f=await setup(t);await f.send();assert.equal(f.uploads.length,1);const {url,options}=f.uploads[0];assert.equal(url,'https://files.slack.com/upload/test-capability');assert.deepEqual(Object.keys(options.headers),['content-type']);assert.equal(options.redirect,'manual');assert.equal(options.body.toString(),'original-bytes');
 const ticket=f.calls.find(c=>c.body.action==='begin').body;assert.deepEqual(Object.keys(ticket.file).sort(),['digest','index','name','size']);assert.equal(ticket.registrationKey,'grant-test');assert.doesNotMatch(JSON.stringify(ticket),/cache|figure image\.png.*[\\/]/);
 const reports=f.calls.filter(c=>c.route.endsWith('/completions'));assert.equal(reports.length,1);assert.match(reports[0].body.text,/\[image\]\(https:\/\/test-workspace.slack.com\/files/);assert.ok(!reports[0].body.text.includes('!['));
 const b=await f.bundle();assert.equal(b.done,true);await assert.rejects(stat(b.files[0].blob),{code:'ENOENT'});await f.send();assert.equal(f.uploads.length,1);assert.equal(f.calls.filter(c=>c.route.endsWith('/completions')).length,1);
});
test('completion reply loss retries only the frozen report and keeps approval marker terminal',async t=>{
 const f=await setup(t);f.completion.text='진행할까요?\n\n<!-- notex:confirm -->';f.payload.text=f.completion.text;await registerAttachment(f.root,{id,turnId,path:f.path});const normal=f.sender.client.post;let attempts=0;
 f.sender.client.post=async(p,b)=>{const result=await normal(p,b);if(p.endsWith('/completions')&&++attempts===1)throw Error('completion response lost');return result;};await assert.rejects(f.send());assert.equal((await f.bundle()).done,undefined);await f.send();
 const reports=f.calls.filter(c=>c.route.endsWith('/completions'));assert.equal(f.uploads.length,1);assert.equal(reports.length,2);assert.equal(reports[0].body.text,reports[1].body.text);assert.match(reports[0].body.text,/첨부 파일[\s\S]*<!-- notex:confirm -->$/);
});
test('uncertain share response reconciles readonly, while interrupted bytes never upload again',async t=>{
 const f=await setup(t);f.lost=true;await f.send();assert.equal(f.calls.filter(c=>c.body.action==='complete').length,1);assert.equal(f.calls.filter(c=>c.body.action==='status').length,1);assert.equal((await f.bundle()).files[0].status,'done');
 const g=await setup(t);const bundle=await prepareAttachments(g.root,g.completion);bundle.grant=g.registration.registrationKey;bundle.files[0].status='uploading';await atomicJson(join(folderFor(g.root,id,turnId),'bundle.json'),bundle);await g.send();assert.equal(g.uploads.length,0);assert.match(g.calls.at(-1).body.text,/전송 결과 확인/);
});
test('untrusted upload URL, redirects and changed snapshot do not block completion text',async t=>{
 for(const failure of ['url','redirect','snapshot']){
  const f=await setup(t);if(failure==='url'){const normal=f.sender.client.post;f.sender.client.post=async(p,b)=>b.action==='begin'?{state:'ready',id:'attachment-test',uploadUrl:'https://evil.test/upload/x'}:normal(p,b);}
  if(failure==='redirect')f.sender.fetch=async()=>new Response(null,{status:302,headers:{location:'https://evil.test'}});
  if(failure==='snapshot'){await registerAttachment(f.root,{id,turnId,path:f.path});const b=await prepareAttachments(f.root,f.completion);await writeFile(b.files[0].blob,'tampered');await writeFile(f.path,'changed source');}
  await f.send();assert.match(f.calls.at(-1).body.text,/첨부 실패/);assert.ok(!f.calls.some(c=>c.body.action==='complete'));if(failure!=='redirect')assert.equal(f.uploads.length,0);
 }
});
test('local registration change after allocation prevents byte transfer and frozen bundles reject additions',async t=>{
 const f=await setup(t),normal=f.sender.client.post;f.sender.client.post=async(p,b)=>{const r=await normal(p,b);if(b.action==='begin')f.registration={...f.registration,mode:'off'};return r;};await f.send();assert.equal(f.uploads.length,0);await assert.rejects(registerAttachment(f.root,{id,turnId,path:f.path}),/frozen/);
});

test('thread creation delay keeps completion pending until its file can be shared',async t=>{
 const f=await setup(t),normal=f.sender.client.post;let waiting=true;f.sender.client.post=async(p,b)=>b.action==='begin'&&waiting?{state:'waiting'}:normal(p,b);await assert.rejects(f.send(),/Thread is not ready/);assert.equal(f.uploads.length,0);assert.equal(f.calls.length,0);waiting=false;await f.send();assert.equal(f.uploads.length,1);assert.equal((await f.bundle()).done,true);
});
test('attachment report preserves literal code and avoids image Markdown duplication',()=>{
 const b={originalText:'`![image](file.png)`\n![image](file.png)',errors:[],files:[{name:'file.png',status:'done',url:'https://test-workspace.slack.com/files/UBOT/FTEST/file.png'}]};b.links=localLinks(b.originalText).map(l=>({...l,fileIndex:0}));const rendered=attachmentReport(b);assert.ok(rendered.startsWith('`![image](file.png)`'));assert.equal((rendered.match(/https:\/\//g)||[]).length,1);
});
