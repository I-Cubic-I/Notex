import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {Relay} from '../relay/server.mjs';
import {ReceiverEngine} from '../receiver/engine.mjs';
import {Inbox} from '../receiver/journal.mjs';
import {ControlEngine} from './work-pc/controls.mjs';
import {syncSessionModes} from './work-pc/session-sync.mjs';
import {CONFIRMATION_TAG} from '../relay/confirmation.mjs';
const confirmation=text=>text+'\n\n'+CONFIRMATION_TAG;

async function setup(t){
 const f=fixture();t.after(f.close);const pc=await f.pair(),session=await f.session(pc);await f.relay.flush();
 const row=()=>f.database.prepare('SELECT * FROM sessions WHERE id=?').get(session.id);
 const root=()=>f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='root'").get(session.id);
 const report=async(turn='turn-complete-01',text=confirmation('진행할까요?'))=>{f.advance(1);assert.equal((await f.device(pc,'completions',{sessionId:session.id,turnId:turn,text})).status,200);await f.relay.flush(100);return f.database.prepare("SELECT * FROM deliveries WHERE completion_id=? ORDER BY id").all(session.id+':'+turn);};
 const payload=(message,kind,eventId='Ev-reaction-1')=>({type:'event_callback',team_id:'TTEST',event_id:eventId,event:{type:'reaction_added',user:'UTEST',item_user:'UBOT',reaction:kind,item:{type:'message',channel:'CTEST',ts:message.slack_ts}}});
 const react=(m,k,eventId)=>f.relay.acceptSlackEvent(payload(m,k,eventId));
 const channelCommand=(text,eventId='command-'+crypto.randomUUID())=>f.relay.acceptCommand({type:'notex_command',event_id:eventId,team_id:'TTEST',user_id:'UTEST',channel_id:'CTEST',command:'/notex',text});
 const command=(text,eventId='Ev-control-'+crypto.randomUUID())=>f.event(session,eventId,{text:'<@UBOT> /'+text});
 return {...f,registerSession:f.session,pc,session,row,root,report,payload,react,command,channelCommand};
}
test('reaction ingress rejects wrong owner, workspace, message author, channel, unknown timestamps, and bot self-reactions',async t=>{
 const f=await setup(t),[m]=await f.report(),base=f.payload(m,'ok');
 for(const p of [{...base,team_id:'TOTHER'},{...base,event:{...base.event,user:'UOTHER'}},{...base,event:{...base.event,user:'UBOT'}},{...base,event:{...base.event,item_user:'UOTHER'}},{...base,event:{...base.event,item:{...base.event.item,channel:'COTHER'}}},{...base,event:{...base.event,item:{...base.event.item,ts:'1800000000.999999'}}},{...base,event:{...base.event,reaction:'thumbsup'}}])assert.equal((await (await f.relay.acceptSlackEvent(p)).json()).ignored,true);
 assert.equal(f.database.prepare('SELECT count(*) n FROM reactions').get().n,0);
 await f.admin('revoke',{id:f.pc.id});await f.react(m,'ok');assert.equal(f.database.prepare('SELECT count(*) n FROM reactions').get().n,0);
});
test('Socket receiver persists sanitized reaction events before ACK, including a new PC channel before heartbeat',()=>{
 const inbox=new Inbox(':memory:');try{
  const engine=new ReceiverEngine({inbox,client:{}});engine.snapshot={policy:{teamId:'TTEST',ownerUserId:'UTEST',botUserId:'UBOT',channelId:'CTEST',command:'/notex'}};
  const envelope={type:'events_api',payload:{type:'event_callback',team_id:'TTEST',event_id:'Ev-socket-reaction',secret:'never retain',event:{type:'reaction_added',user:'UTEST',item_user:'UBOT',reaction:'mag_right',private:'never retain',item:{type:'message',channel:'CNEW',ts:'1800000000.000001'}}}};
  assert.equal(engine.receive(envelope),undefined);engine.receive(envelope);assert.equal(inbox.stats().pending,1);assert.doesNotMatch(JSON.stringify(inbox.next()),/never retain/);
 }finally{inbox.close();}
});
test('OK is sent once for the last question chunk across concurrent events and restart',async t=>{
 const f=await setup(t),parts=await f.report('turn-answer-001',confirmation('long answer '.repeat(700)+'\n\n적용할까요?'));assert.ok(parts.length>1);
 await f.react(parts[0],'ok','Ev-wrong-chunk');await f.relay.reactions.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 await Promise.all([f.react(parts.at(-1),'ok','Ev-yes'),f.react(parts.at(-1),'ok','Ev-again'),f.react(parts.at(-1),'ok','Ev-yes')]);
 await Promise.all([f.relay.reactions.flush(),f.relay.reactions.flush()]);
 const jobs=f.database.prepare('SELECT * FROM jobs').all();assert.equal(jobs.length,1);assert.equal(jobs[0].session_id,f.session.id);assert.match(jobs[0].prompt,/turn-answer-001.*네, 제안한 작업을 진행해 주세요/);
 await new Relay(f.env,{fetch:f.relay.fetch,now:()=>1800000001000}).flush();await f.react(parts.at(-1),'ok','Ev-another');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,1);
});
test('partially delivered, disconnected and busy reports do not create a follow-up',async t=>{
 const f=await setup(t),[fresh]=await f.report('turn-new-0002');
 f.database.prepare("UPDATE deliveries SET state='pending',available_at=? WHERE id=?").run(9999999999999,fresh.id);await f.react(fresh,'ok','Ev-pending');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 f.database.prepare("UPDATE deliveries SET state='sent' WHERE id=?").run(fresh.id);await f.event(f.session,'Ev-busy');await f.react(fresh,'ok','Ev-busy-x');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,1);assert.equal(f.database.prepare('SELECT reply_event_id FROM completions WHERE id=?').get(fresh.completion_id).reply_event_id,null);
 await f.command('off');await f.react(fresh,'ok','Ev-off');assert.equal(f.database.prepare("SELECT count(*) n FROM reactions WHERE event_id='Ev-off'").get().n,0);
});
const deleted=f=>f.apiCalls.filter(c=>c.method==='chat.delete').map(c=>c.body.ts);
const shortcuts=(f,parts,method='reactions.add')=>f.apiCalls.filter(c=>c.method===method&&parts.some(m=>m.slack_ts===c.body.timestamp))
 .map(c=>[c.body.timestamp,c.body.name]);

test('split reports have no interim controls; only the last part opens the correct turn',async t=>{
 const f=await setup(t),turnId='turn-chunks-01';
 await f.device(f.pc,'completions',{sessionId:f.session.id,turnId,text:confirmation('many pieces '.repeat(700))});
 const rows=()=>f.database.prepare('SELECT * FROM deliveries WHERE completion_id=? ORDER BY id').all(f.session.id+':'+turnId);
 await f.relay.flush(1);
 assert.ok(rows().length>1);assert.equal(rows()[0].state,'sent');assert.equal(rows().at(-1).state,'pending');
 assert.deepEqual(shortcuts(f,rows()),[]);
 await f.relay.flush(100);
 const parts=rows(),last=parts.at(-1);
 assert.deepEqual(shortcuts(f,parts),['ok','mag_right','wastebasket'].map(name=>[last.slack_ts,name]));
 await f.report('turn-newer-01','a different answer');
 await f.react(parts[0],'mag_right','Ev-old-middle');
 await f.react(last,'mag_right','Ev-only-tail');
 await f.relay.reactions.flush();
 const controls=f.database.prepare("SELECT turn_id,delivery_id FROM controls WHERE kind='progress'").all();
 assert.equal(controls.length,1);assert.equal(controls[0].turn_id,turnId);assert.equal(controls[0].delivery_id,last.id);
});

test('earlier parts keep existing reactions without retrying missing ones',async t=>{
 const f=await setup(t),parts=await f.report('turn-existing-split','many pieces '.repeat(900));
 assert.ok(parts.length>2);
 const earlier=parts.slice(0,-1);
 const insert=f.database.prepare('INSERT INTO shortcuts(id,delivery_id,name,desired,applied) VALUES(?,?,?,1,?)');
 for(const name of ['mag_right','wastebasket']){
   insert.run(earlier[0].id+':'+name,earlier[0].id,name,1);
   insert.run(earlier[1].id+':'+name,earlier[1].id,name,0);
 }
 await f.relay.flush(100);await f.relay.flush(100);
 assert.deepEqual(shortcuts(f,earlier,'reactions.remove'),[]);
 assert.deepEqual(shortcuts(f,earlier),[]);
 assert.deepEqual(shortcuts(f,[parts.at(-1)]).map(([,name])=>name),['mag_right','wastebasket']);
});

test('removing the final message does not add controls to an earlier message',async t=>{
 const f=await setup(t),parts=await f.report('turn-missing-tail','many pieces '.repeat(600));
 assert.ok(parts.length>1);
 f.database.prepare('UPDATE deliveries SET deleted_at=? WHERE id=?').run(f.relay.now(),parts.at(-1).id);
 await f.relay.flush(100);
 assert.deepEqual(shortcuts(f,parts.slice(0,-1)),[]);
 await f.react(parts.at(-2),'wastebasket');await f.relay.flush(100);
 assert.deepEqual(deleted(f),[]);
});

test('trash on the last report part deletes exactly that answer, once, leaving other reports and the root intact',async t=>{
 const f=await setup(t),parts=await f.report('turn-trash-01','many pieces '.repeat(800)),last=parts.at(-1);
 assert.ok(parts.length>1);
 const [other]=await f.report('turn-keep-01','another report');
 await f.react(f.root(),'wastebasket','Ev-root-delete');
 await f.react(parts[0],'wastebasket','Ev-middle-delete');
 await f.relay.flush();assert.deepEqual(deleted(f),[]);
 await Promise.all(['Ev-trash-1','Ev-trash-2'].map(id=>f.react(last,'wastebasket',id)));
 await Promise.all([f.relay.reactions.flush(1),f.relay.reactions.flush(1)]);
 assert.deepEqual(deleted(f),[parts[0].slack_ts]);
 assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(last.id).deleted_at,null);
 await f.relay.flush(100);await f.react(last,'wastebasket','Ev-trash-1');await f.relay.flush(100);
 assert.deepEqual(deleted(f),parts.map(m=>m.slack_ts));
 for(const m of parts)assert.ok(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(m.id).deleted_at);
 for(const m of [other,f.root()])assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(m.id).deleted_at,null);
 await f.react(last,'ok','Ev-deleted-yes');assert.equal(f.database.prepare("SELECT count(*) n FROM reactions WHERE event_id='Ev-deleted-yes'").get().n,0);
});

test('split deletion resumes after a rate limit and restart, skipping confirmed or already missing parts',async t=>{
 const f=await setup(t),parts=await f.report('turn-retry-delete','many pieces '.repeat(1000)),attempts=[],original=f.relay.fetch;
 assert.ok(parts.length>2);
 f.relay.fetch=async(url,options)=>{
   if(!url.endsWith('/chat.delete'))return original(url,options);
   attempts.push(JSON.parse(options.body).ts);
   if(attempts.length===1)return Response.json({ok:false,error:'message_not_found'});
   if(attempts.length===2)return new Response('',{status:429,headers:{'retry-after':'2'}});
   return Response.json({ok:true});
 };
 await f.react(parts.at(-1),'wastebasket');await f.relay.flush(100);await f.relay.flush(100);
 assert.deepEqual(attempts,parts.slice(0,2).map(m=>m.slack_ts));
 f.advance(2001);await new Relay(f.env,{fetch:f.relay.fetch,now:f.relay.now}).flush(100);
 assert.deepEqual(attempts,[parts[0].slack_ts,parts[1].slack_ts,...parts.slice(1).map(m=>m.slack_ts)]);
 assert.equal(f.database.prepare('SELECT state FROM reactions').get().state,'done');
});

test('disconnect stops the remaining deletes after a partially removed answer',async t=>{
 const f=await setup(t),parts=await f.report('turn-revoke-delete','many pieces '.repeat(600));
 assert.ok(parts.length>1);
 await f.react(parts.at(-1),'wastebasket');await f.relay.reactions.flush(1);
 await f.admin('revoke',{id:f.pc.id});await f.relay.reactions.flush(100);
 assert.deepEqual(deleted(f),[parts[0].slack_ts]);
});
test('trash retries explicit rate limits but keeps an unknown delete result uncertain across restart',async t=>{
 const f=await setup(t),[m]=await f.report(),original=f.relay.fetch;let calls=0;
 f.relay.fetch=async(url,options)=>{if(!url.endsWith('/chat.delete'))return original(url,options);calls++;return new Response('',{status:429,headers:{'retry-after':'2'}});};
 await f.react(m,'wastebasket');await f.relay.flush();await f.relay.flush();assert.equal(calls,1);
 f.advance(2001);f.relay.fetch=async(url,options)=>{if(!url.endsWith('/chat.delete'))return original(url,options);calls++;throw Error('lost response');};await f.relay.flush();f.advance(100000);await f.relay.flush();assert.equal(calls,2);assert.equal(f.database.prepare('SELECT state FROM reactions').get().state,'uncertain');
});
test('previous mute reactions do not change mode or get added or removed',async t=>{
 const f=await setup(t),root=f.root();
 f.database.prepare("INSERT INTO shortcuts(id,delivery_id,name,desired,applied) VALUES(?,?,'no_bell',1,1)").run(root.id+':no_bell',root.id);
 const r=await f.react(root,'no_bell');assert.equal((await r.json()).ignored,true);
 await f.relay.flush();assert.equal(f.row().mode,'watch');
 assert.equal(f.database.prepare('SELECT COUNT(*) n FROM reactions').get().n,0);
 await f.command('mute');await f.relay.flush();
 assert.equal(f.row().mode,'mute');assert.ok(!f.apiCalls.some(c=>c.body.name==='no_bell'));
});
test('channel list and thread mode commands never become a coding prompt; off can be re-enabled',async t=>{
 const f=await setup(t);const foreign=await f.pair('Other PC');const other=await f.registerSession(foreign,'conversation-9999');f.database.prepare('UPDATE sessions SET channel_id=? WHERE id=?').run('COTHER',other.id);
 await f.channelCommand('list','command-list');const list=f.database.prepare("SELECT result_text FROM controls WHERE event_id='command-list'").get().result_text;assert.match(list,/conversation-0001/);assert.doesNotMatch(list,/9999/);
 await f.command('off','command-off');assert.equal(f.row().mode,'off');await f.command('off','command-off');assert.equal(f.row().mode_revision,1);
 await f.relay.flush();assert.ok(f.messages.some(m=>m.user==='UTEST'&&m.text.includes('연결 해제')));
 await f.event(f.session,'Ev-watch',{text:'<@UBOT> /watch'});assert.equal(f.row().mode,'watch');
 for(const mode of ['once','mute','watch']){await f.command(mode);assert.equal(f.row().mode,mode);}
 assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 await f.command('mute conversation-9999');assert.equal(f.database.prepare('SELECT mode FROM sessions WHERE id=?').get(other.id).mode,'watch');
});
test('unlock requires literal confirm and only releases jobs in the selected conversation',async t=>{
 const f=await setup(t);await f.event(f.session);await f.device(f.pc,'poll');
 await f.command('unlock');assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'claimed');
 await f.command('unlock confirm');assert.equal(f.database.prepare('SELECT state FROM jobs').get().state,'cancelled');assert.equal(f.row().mode,'watch');
});
test('a queued reaction cannot act under a different registration grant after disconnect/reconnect',async t=>{
 const f=await setup(t),[m]=await f.report();await f.react(m,'ok');await f.command('off');await f.command('watch');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
});
test('progress is scoped to the report turn and requesting PC, cached once, chunked with no owner ping or private fields',async t=>{
 const f=await setup(t),[m]=await f.report('turn-progress-01');await f.react(m,'mag_right');await f.relay.reactions.flush();
 assert.equal((await f.device(f.pc,'poll',{controlsVersion:1})).data.controls.length,0);
 const [c]=(await f.device(f.pc,'poll',{controlsVersion:2})).data.controls;assert.equal(c.turn_id,'turn-progress-01');
 const other=await f.pair('Other');assert.equal((await f.device(other,'control',{id:c.id,claimToken:c.claim_token,progress:{}})).status,403);
 let journal={version:1,jobs:{},watches:{}},reads=0;
 const engine=new ControlEngine({now:()=>1800000000001,client:{post:async(path,body)=>{const r=await f.device(f.pc,'control',body);assert.equal(r.status,200);}},readState:async()=>structuredClone(journal),saveState:async s=>journal=structuredClone(s),registrations:async()=>[{id:f.session.id,conversationId:'conversation-0001',mode:'watch',registrationKey:f.session.registrationKey}],inspect:()=>{throw Error('must not inspect or start');},readProgress:async request=>{reads++;assert.equal(request.turnId,'turn-progress-01');return {...request,complete:true,durationMs:65000,entries:[{text:'public <@UTEST> commentary '.repeat(300),analysis:'PRIVATE'}],reasoning:'PRIVATE',tools:'PRIVATE',final:'PRIVATE',request:'PRIVATE'};}});
 await engine.tick([c]);await engine.tick([c]);assert.equal(reads,1);assert.doesNotMatch(JSON.stringify(journal),/PRIVATE/);
 const before=f.messages.length;await f.relay.flush(100);const progress=f.messages.slice(before).filter(m=>m.blocks);
 assert.ok(progress.length>1);assert.doesNotMatch(JSON.stringify(progress),/PRIVATE|"type":"user"/);assert.match(progress[0].text,/1분 5초/);assert.ok(progress.every(m=>m.thread_ts===f.row().root_ts));
 const count=f.database.prepare("SELECT count(*) n FROM deliveries WHERE kind='progress'").get().n;await engine.tick([c]);assert.equal(f.database.prepare("SELECT count(*) n FROM deliveries WHERE kind='progress'").get().n,count);
 const chunks=f.database.prepare("SELECT * FROM deliveries WHERE kind='progress' ORDER BY id").all();
 assert.deepEqual(shortcuts(f,chunks),[[chunks.at(-1).slack_ts,'wastebasket']]);
 await f.react(chunks.at(-1),'wastebasket','Ev-delete-progress');await f.relay.flush(100);
 assert.deepEqual(deleted(f),chunks.map(p=>p.slack_ts));
 assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(m.id).deleted_at,null);
});
test('root magnifiers are retired while report progress remains scoped and stops after disconnect',async t=>{
 const f=await setup(t),[report]=await f.report('turn-previous-01'),root=f.root();
 assert.ok(!f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.name==='mag_right'&&c.body.timestamp===root.slack_ts));
 f.database.prepare("INSERT INTO shortcuts(id,delivery_id,name,desired,applied) VALUES(?,?,'mag_right',1,1)").run(root.id+':mag_right',root.id);
 await f.relay.flush(100);
 assert.ok(f.apiCalls.some(c=>c.method==='reactions.remove'&&c.body.name==='mag_right'&&c.body.timestamp===root.slack_ts));
 assert.equal(f.database.prepare('SELECT desired,applied FROM shortcuts WHERE id=?').get(root.id+':mag_right').applied,0);
 assert.equal(f.database.prepare('SELECT applied FROM shortcuts WHERE id=?').get(root.id+':no_bell'),undefined);
 assert.equal(f.database.prepare('SELECT applied FROM shortcuts WHERE id=?').get(report.id+':mag_right').applied,1);
 await f.react(root,'mag_right','Ev-root-progress');await f.relay.reactions.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM controls').get().n,0);
 await f.react(report,'mag_right','Ev-report-progress');await f.relay.reactions.flush();const [c]=(await f.device(f.pc,'poll',{controlsVersion:2})).data.controls;assert.equal(c.turn_id,'turn-previous-01');
 const data={id:c.id,claimToken:c.claim_token,progress:{id:'conversation-0001',turnId:c.turn_id,entries:[{text:'public'}]}};
 assert.equal((await f.device(f.pc,'control',{...data,progress:{...data.progress,turnId:'wrong-turn-001'}})).status,403);
 assert.equal((await f.device(f.pc,'control',data)).status,200);await f.command('off');await f.relay.flush();assert.equal(f.messages.filter(m=>m.text?.includes('공개 진행 기록')).length,0);
 await f.command('watch');await f.react(report,'mag_right','Ev-progress-previous');await f.relay.reactions.flush();const [next]=(await f.device(f.pc,'poll',{controlsVersion:2})).data.controls;assert.equal(next.turn_id,'turn-previous-01');
});
test('shortcuts are idempotent, keep historical OK and user reactions, and tolerate missing scope',async t=>{
 const f=await setup(t),[old]=await f.report('turn-shortcut-01');const first=f.apiCalls.filter(c=>c.method==='reactions.add').length;await f.relay.flush();assert.equal(f.apiCalls.filter(c=>c.method==='reactions.add').length,first);
 await f.report('turn-shortcut-02');assert.ok(!f.apiCalls.some(c=>c.method==='reactions.remove'&&c.body.timestamp===old.slack_ts&&c.body.name==='ok'));assert.ok(f.apiCalls.every(c=>!c.body.user||c.body.user==='UTEST'));
 const original=f.relay.fetch;f.relay.fetch=async(url,options)=>url.includes('/reactions.')?Response.json({ok:false,error:'missing_scope'}):original(url,options);await f.report('turn-shortcut-03');assert.ok(f.database.prepare("SELECT id FROM shortcuts WHERE error='missing_scope'").get());assert.equal(f.database.prepare("SELECT count(*) n FROM deliveries WHERE state!='sent'").get().n,0);
});
test('remote mode synchronization never enrolls an unknown conversation or overwrites a newer local CLI edit',async()=>{
 let local=[{id:'session-001',conversationId:'conversation-001',mode:'off',registrationKey:'old',modeRevision:1}],reads=0;
 const options={registrations:async()=>structuredClone(local),saveRegistrations:async s=>local=structuredClone(s),readStatus:async()=>{reads++;return {available:true,activity:{working:true,turnId:'turn-active-001'}};}};
 const remote={id:'session-001',conversation_id:'conversation-001',mode:'once',registration_key:'new',mode_revision:2};
 await syncSessionModes({sessions:[remote,{...remote,id:'session-unknown'}]},options);assert.equal(local.length,1);assert.equal(local[0].mode,'once');assert.equal(local[0].pinnedTurnId,'turn-active-001');assert.equal(reads,1);
 await syncSessionModes({sessions:[{...remote,mode:'mute',mode_revision:1}]},options);assert.equal(local[0].mode,'once');
 await syncSessionModes({sessions:[{...remote,mode:'mute',mode_revision:3}]},options);assert.equal(local[0].mode,'mute');assert.equal(reads,1);
});
test('once pins a fresh active turn, never a completed status, and consumes one completion',async t=>{
 const f=await setup(t);await f.device(f.pc,'activity',{sequence:1,items:[{sessionId:f.session.id,registrationKey:f.session.registrationKey,turnId:'turn-once-active',source:'auto',status:'working'}]});
 await f.command('once');assert.equal(f.row().once_turn_id,'turn-once-active');
 assert.equal((await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-unrelated',text:'wrong'})).data.suppressed,true);
 await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-once-active',text:'done'});assert.equal(f.row().mode,'mute');
 await f.command('watch');const s=f.row();await f.device(f.pc,'activity',{sequence:2,items:[{sessionId:s.id,registrationKey:s.registration_key,turnId:'turn-once-active',source:'auto',status:'stale'}]});
 await f.command('once');assert.equal(f.row().once_turn_id,null);
});
test('deleting the source cancels a queued progress request and late PC result without blocking other reports',async t=>{
 const f=await setup(t),[m]=await f.report();await f.react(m,'mag_right','Ev-expand');await f.relay.reactions.flush();const [c]=(await f.device(f.pc,'poll',{controlsVersion:2})).data.controls;
 await f.react(m,'wastebasket','Ev-remove-source');await f.relay.reactions.flush();
 assert.equal((await f.device(f.pc,'control',{id:c.id,claimToken:c.claim_token,progress:{id:'conversation-0001',turnId:c.turn_id,entries:[{text:'public'}]}})).status,200);
 assert.equal(f.database.prepare("SELECT count(*) n FROM deliveries WHERE kind='progress'").get().n,0);assert.equal(f.database.prepare('SELECT state FROM controls WHERE id=?').get(c.id).state,'completed');
 await f.report('turn-after-delete');assert.equal(f.database.prepare("SELECT count(*) n FROM deliveries WHERE state!='sent'").get().n,0);
});
test('progress transport bounds a huge commentary entry, marks omission and retries the cached projection',async()=>{
 let journal={version:1,jobs:{},watches:{}},result;
 const engine=new ControlEngine({now:()=>1,client:{post:async(p,b)=>result=b},readState:async()=>structuredClone(journal),saveState:async s=>journal=structuredClone(s),registrations:async()=>[{id:'session-001',conversationId:'conversation-001',mode:'watch',registrationKey:'grant'}],readProgress:async()=>({id:'conversation-001',turnId:'turn-progress-01',entries:[{text:'😀'.repeat(30000),tool:'DO NOT SERIALIZE'}],reasoning:'DO NOT SERIALIZE'})});
 await engine.tick([{id:'control-001',conversation_id:'conversation-001',session_id:'session-001',kind:'progress',turn_id:'turn-progress-01',registration_key:'grant',expires_at:100,args:'[]'}]);
 assert.ok(result.progress.truncated);assert.ok(result.progress.entries[0].text.length>0);assert.ok(JSON.stringify(result.progress).length<=20000);assert.doesNotMatch(JSON.stringify(result),/DO NOT SERIALIZE/);assert.ok(!result.progress.entries[0].text.isWellFormed||result.progress.entries[0].text.isWellFormed());
});
test('OK appears only on the final question message and cannot run on ordinary reports even when manually added',async t=>{
 const f=await setup(t);const [ordinary]=await f.report('turn-no-question','작업을 완료했습니다.');
 assert.ok(!f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.name==='ok'&&c.body.timestamp===ordinary.slack_ts));
 await f.react(ordinary,'ok');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 const parts=await f.report('turn-question-long',confirmation('보고서 본문 '.repeat(1000)+'\n\n계속 진행할까요?'));
 const okCalls=f.apiCalls.filter(c=>c.method==='reactions.add'&&c.body.name==='ok');assert.equal(okCalls.length,1);assert.equal(okCalls[0].body.timestamp,parts.at(-1).slack_ts);
});
test('the original final answer decides eligibility, excluding a quoted request and immutable duplicate completions',async t=>{
 const f=await setup(t),body={sessionId:f.session.id,turnId:'turn-request-test',text:'작업을 완료했습니다.',request:confirmation('진행할까요?')};
 await f.device(f.pc,'completions',body);await f.device(f.pc,'completions',{...body,text:confirmation('진행할까요?')});await f.relay.flush();
 assert.equal(f.database.prepare('SELECT confirmation_requested FROM completions WHERE id=?').get(f.session.id+':'+body.turnId).confirmation_requested,0);
 assert.equal(f.apiCalls.filter(c=>c.method==='reactions.add'&&c.body.name==='ok').length,0);
});
test('upgrade removes only bot-owned legacy O/X and never executes old reaction events',async t=>{
 const f=await setup(t),[m]=await f.report('turn-old-format','완료했습니다.');
 for(const name of ['o','x']){
   f.database.prepare('INSERT INTO shortcuts(id,delivery_id,name,desired,applied) VALUES(?,?,?,1,1)').run(m.id+':'+name,m.id,name);
   await f.react(m,name,'Ev-legacy-'+name);
   f.database.prepare("INSERT INTO reactions(event_id,delivery_id,kind,registration_key,created_at) VALUES(?,?,?,?,?)").run('Ev-queued-'+name,m.id,name,f.session.registrationKey,1800000000000);
 }
 await f.relay.flush(100);assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 for(const name of ['o','x'])assert.ok(f.apiCalls.some(c=>c.method==='reactions.remove'&&c.body.name===name&&c.body.timestamp===m.slack_ts));
 assert.equal(f.database.prepare("SELECT count(*) n FROM reactions WHERE event_id LIKE 'Ev-legacy-%'").get().n,0);
});
test('a final confirmation tag is removed from every persisted and posted report representation',async t=>{
 const f=await setup(t),text='본문 **강조** '.repeat(700)+'\n\n이 기능을 원하시나요?';
 const parts=await f.report('turn-tag-hidden',confirmation(text));assert.ok(parts.length>1);
 for(const part of parts){assert.doesNotMatch(part.text,/notex:confirm/);assert.doesNotMatch(part.blocks_json,/notex:confirm/);}
 assert.doesNotMatch(JSON.stringify(f.messages),/notex:confirm/);
 const flags=f.database.prepare('SELECT confirmation_requested FROM completions WHERE id=?').get(parts[0].completion_id);assert.equal(flags.confirmation_requested,1);
 await f.react(parts.at(-1),'ok');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,1);
});
test('untagged wording no longer creates an OK action and a tag alone cannot consume a one-time report',async t=>{
 const f=await setup(t),[m]=await f.report('turn-no-tag','이대로 적용할까요?');await f.react(m,'ok');await f.relay.flush();assert.equal(f.database.prepare('SELECT count(*) n FROM jobs').get().n,0);
 await f.command('once');const count=f.database.prepare('SELECT count(*) n FROM completions').get().n;
 assert.equal((await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-tag-only',text:CONFIRMATION_TAG})).status,400);
 assert.equal(f.row().mode,'once');assert.equal(f.database.prepare('SELECT count(*) n FROM completions').get().n,count);
});
