import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {ThreadNavigation,timestampKey,validDestination,renderThreadRoot} from '../relay/thread-navigation.mjs';
const session={id:'session-one',title:'제목 😀',pc_name:'Test PC',channel_id:'CTEST',root_ts:'100.000001'};
const workspace='test-workspace.slack.com',link=ts=>`https://${workspace}/archives/CTEST/p${ts.replace('.','')}`;
const mentions=body=>body.blocks.flatMap(b=>b.elements.flatMap(s=>s.elements)).filter(e=>e.type==='message_mention');
async function setup(t){
 const f=fixture();t.after(f.close);const pc=await f.pair(),s=await f.session(pc);await f.relay.flush();
 const row=()=>f.database.prepare('SELECT * FROM sessions WHERE id=?').get(s.id);
 const nav=()=>f.database.prepare('SELECT * FROM thread_navigation WHERE session_id=?').get(s.id);
 const root=()=>f.database.prepare("SELECT * FROM deliveries WHERE session_id=? AND kind='root'").get(s.id);
 const add=(ts,kind='report',extra={})=>{const values={id:crypto.randomUUID(),sessionId:s.id,kind,ts,state:'sent',deleted:null,...extra};f.database.prepare('INSERT INTO deliveries(id,session_id,kind,text,state,slack_ts,deleted_at,created_at,available_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(values.id,values.sessionId,values.kind,'public text',values.state,values.ts,values.deleted,1800000000000,1800000000000,1800000000000);return values.id;};
 const refresh=async(delay=30001)=>{f.advance(delay);await f.relay.navigation.flush(20);};
 const updates=()=>f.apiCalls.filter(c=>c.method==='chat.update'&&c.body.ts===row().root_ts);
 return {...f,pc,session:s,row,nav,root,add,refresh,updates};
}
test('native root references preserve literal title and PC instructions without URL buttons or mentions',()=>{
 const s={...session,title:'<!channel> <@UOTHER> & title'},base=renderThreadRoot(s),root=renderThreadRoot(s,{target:'101.000001',permalink:link('101.000001'),workspace});
 assert.deepEqual(root.blocks[0],base.blocks[0]);assert.equal(root.text,base.text);assert.match(root.text,/&lt;!channel&gt;/);assert.equal(root.mrkdwn,false);assert.deepEqual(mentions(root),[{type:'message_mention',channel_id:'CTEST',message_ts:'101.000001',thread_ts:s.root_ts,text:'맨 아래로'}]);assert.doesNotMatch(JSON.stringify(root),/"type":"(?:button|user|broadcast)"/);
});
test('navigation validates exact workspace, channel, thread, timestamp and URL syntax',()=>{
 const target='101.000001',url=link(target);
 assert.equal(validDestination(url+'?thread_ts=100.000001&cid=CTEST',session,target,workspace),true);
 for(const bad of [url.replace('https:','http:'),url.replace(workspace,'other.slack.com'),url.replace(workspace,workspace+'.evil.test'),url.replace('/CTEST/','/COTHER/'),url.replace('/CTEST/','/%43TEST/'),url.replace('101000001','101000002'),url+'?cid=COTHER',url+'?thread_ts=102.000001',url+'?cid=CTEST&cid=CTEST',url+'?redirect=https://example.com',url+'#fragment',' '+url,url+' ',url.replace('https://','https://user:pass@'),url.replace('.com/','.com:8080/'),url.replace('/archives/','\\archives/')])assert.equal(validDestination(bad,session,target,workspace),false,bad);
 for(const ts of ['99.999999','100.000001','00100.0000010',null,'','101','101.000001\n'])assert.equal(validDestination(link(String(ts)),session,ts,workspace),false);
});
test('timestamps retain precision and sort equal representations consistently',()=>{
 assert.equal(timestampKey('101.000001\n'),null);
 assert.equal(timestampKey('00110.10000'),timestampKey('110.1'));assert.ok(timestampKey('9007199254740993.000001000000000001')>timestampKey('9007199254740993.000001000000000000'));assert.ok(timestampKey('110.1000')>timestampKey('110.09999999'));
});
test('periodic checks retire a manually deleted owner mention and use the previous report',async t=>{
 const f=await setup(t);f.add('1800000001.000001');await f.event(f.session,'Ev-owner',{text:'<@UBOT> /status',ts:'1800000002.000001'});await f.refresh();assert.equal(f.nav().target_ts,'1800000002.000001');
 const normal=f.relay.fetch;f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')&&new URL(url).searchParams.get('message_ts')==='1800000002.000001'?Response.json({ok:false,error:'message_not_found'}):normal(url,opts);
 await f.refresh(300001);assert.equal(f.nav().latest_mention_ts,null);await f.refresh(1001);assert.equal(f.nav().target_ts,'1800000001.000001');assert.equal(f.root().deleted_at,null);
});
test('identity mismatches fail closed and Slack calls use fixed endpoints without redirects',async t=>{
 const f=await setup(t);f.add('1800000001.000001');const normal=f.relay.fetch;let calledLink=false;
 f.relay.fetch=async(url,opts)=>{const u=new URL(url);if(['auth.test','chat.getPermalink','chat.update'].includes(u.pathname.split('/').at(-1))){assert.equal(u.origin,'https://slack.com');assert.equal(opts.redirect,'manual');assert.ok(opts.headers.authorization.startsWith('Bearer '));if(u.pathname.endsWith('/chat.getPermalink'))calledLink=true;}
 return u.pathname.endsWith('/auth.test')?Response.json({ok:true,team_id:'TOTHER',user_id:'UBOT',url:'https://test-workspace.slack.com/'}):normal(url,opts);};
 await f.refresh();assert.equal(f.nav().error,'invalid_identity');assert.equal(calledLink,false);assert.equal(f.updates().length,0);
});
test('root updates to the newest confirmed child across reports, notices, progress and questions',async t=>{
 const f=await setup(t);assert.equal(f.updates().length,0);
 for(const [i,kind] of ['report','notice','progress','question'].entries())f.add(`180000000${i+1}.000001`,kind);
 f.add('1800000010.000001','report',{state:'uncertain'});f.add('1800000011.000001','report',{deleted:1800000000000});
 await f.refresh();assert.equal(mentions(f.updates().at(-1).body)[0].message_ts,'1800000004.000001');assert.equal(f.nav().target_ts,'1800000004.000001');
 const count=f.apiCalls.length;await f.refresh();assert.equal(f.apiCalls.length,count);assert.equal(f.messages.length,1);
});
test('database selection preserves decimal precision instead of casting timestamps to Number',async t=>{
 const f=await setup(t);for(const ts of ['9007199254740993.000001','9007199254740992.999999999999999999','9007199254740993.000001000000000001','9007199254740993.000001000000000000'])f.add(ts);
 await f.refresh();assert.equal(f.nav().target_ts,'9007199254740993.000001000000000001');
});
test('only authorized owner mentions advance navigation; delayed events never move it backwards',async t=>{
 const f=await setup(t);f.add('1800000001.000001');
 await f.event(f.session,'Ev-foreign',{user:'UOTHER',ts:'1800000009.000001'});assert.equal(f.nav().latest_mention_ts,null);
 await f.event(f.session,'Ev-owner',{text:'<@UBOT> /status',ts:'1800000003.000001'});await f.event(f.session,'Ev-delayed',{text:'<@UBOT> /status',ts:'1800000002.000001'});assert.equal(f.nav().latest_mention_ts,'1800000003.000001');
 await f.refresh();assert.equal(f.nav().target_ts,'1800000003.000001');assert.equal(f.database.prepare('SELECT COUNT(*) n FROM deliveries WHERE slack_ts=?').get('1800000003.000001').n,0);assert.ok(!f.apiCalls.some(c=>c.method==='reactions.add'&&c.body.timestamp==='1800000003.000001'));
});
test('deleting the newest child falls back, and deleting all children removes navigation',async t=>{
 const f=await setup(t),older=f.add('1800000001.000001'),newer=f.add('1800000002.000001');await f.refresh();
 f.database.prepare('UPDATE deliveries SET deleted_at=1 WHERE id=?').run(newer);await f.refresh();assert.equal(f.nav().target_ts,'1800000001.000001');
 f.database.prepare('UPDATE deliveries SET deleted_at=1 WHERE id=?').run(older);await f.refresh();assert.equal(f.nav().target_ts,null);assert.deepEqual(mentions(f.updates().at(-1).body),[]);assert.equal(f.root().deleted_at,null);
});
test('mute retains navigation, while off, revoked PCs and another session are excluded',async t=>{
 const f=await setup(t);f.add('1800000001.000001');f.database.prepare("UPDATE sessions SET mode='mute' WHERE id=?").run(f.session.id);await f.refresh();assert.equal(f.updates().length,1);
 f.database.prepare("UPDATE sessions SET mode='off' WHERE id=?").run(f.session.id);f.add('1800000002.000001');await f.refresh();assert.equal(f.updates().length,1);
 f.database.prepare("UPDATE sessions SET mode='watch' WHERE id=?").run(f.session.id);f.database.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(f.pc.id);await f.refresh();assert.equal(f.updates().length,1);
});
test('rate limits persist retry time across workers and do not duplicate root posts',async t=>{
 const f=await setup(t);f.add('1800000001.000001');const normal=f.relay.fetch;f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')?new Response('',{status:429,headers:{'retry-after':'60'}}):normal(url,opts);
 await f.refresh();assert.equal(f.nav().error,'rate_limited');const until=f.nav().available_at;assert.equal(f.updates().length,0);
 const restarted=new ThreadNavigation({db:f.env.DB,env:f.env,now:()=>until-1,fetch:normal});await restarted.flush();assert.equal(f.updates().length,0);
 restarted.now=()=>until;await restarted.flush();assert.equal(f.updates().length,1);assert.equal(f.messages.length,1);
});
test('missing destination retires only that reply and falls back without resending messages',async t=>{
 const f=await setup(t),old=f.add('1800000001.000001'),gone=f.add('1800000002.000001');const normal=f.relay.fetch;
 f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')&&new URL(url).searchParams.get('message_ts')==='1800000002.000001'?Response.json({ok:false,error:'message_not_found'}):normal(url,opts);
 await f.refresh();assert.equal(f.nav().error,'destination_missing');assert.ok(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(gone).deleted_at);assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(old).deleted_at,null);await f.refresh(1001);assert.equal(f.nav().target_ts,'1800000001.000001');assert.equal(f.messages.length,1);
});
test('missing root never marks a valid destination deleted; arbitrary permalink failures do not retire it',async t=>{
 const f=await setup(t),child=f.add('1800000001.000001'),normal=f.relay.fetch;
 f.relay.fetch=async(url,opts)=>url.endsWith('/chat.update')?Response.json({ok:false,error:'message_not_found'}):normal(url,opts);
 await f.refresh();assert.equal(f.nav().error,'message_not_found');assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(child).deleted_at,null);assert.equal(f.root().deleted_at,null);
 f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')?Response.json({ok:true,channel:'CTEST',permalink:'https://evil.test/'}):normal(url,opts);await f.refresh(300001);assert.equal(f.nav().error,'invalid_permalink');assert.equal(f.database.prepare('SELECT deleted_at FROM deliveries WHERE id=?').get(child).deleted_at,null);
});
test('revocation or a newer target during link lookup prevents a stale root update',async t=>{
 const f=await setup(t);f.add('1800000001.000001');const normal=f.relay.fetch;let changed=false;
 f.relay.fetch=async(url,opts)=>{if(url.includes('/chat.getPermalink')&&!changed){changed=true;f.add('1800000002.000001');}return normal(url,opts);};await f.refresh();assert.equal(f.updates().length,0);await f.refresh(1001);assert.equal(f.nav().target_ts,'1800000002.000001');
 f.add('1800000003.000001');f.relay.fetch=async(url,opts)=>{if(url.includes('/chat.getPermalink'))f.database.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(f.pc.id);return normal(url,opts);};await f.refresh();assert.equal(f.updates().length,1);
});
test('concurrent flushes share a durable lease and unchanged navigation survives restart',async t=>{
 const f=await setup(t);f.add('1800000001.000001');f.advance(30001);await Promise.all([f.relay.navigation.flush(),f.relay.navigation.flush()]);assert.equal(f.updates().length,1);
 const restart=new ThreadNavigation({db:f.env.DB,env:f.env,now:()=>1800000060002,fetch:f.relay.fetch});await restart.flush();assert.equal(f.updates().length,1);
});
test('navigation failures never delay a confirmed completion or create a Codex job',async t=>{
 const f=await setup(t),normal=f.relay.fetch;f.relay.fetch=async(url,opts)=>url.includes('/chat.getPermalink')?Promise.reject(new Error('offline')):normal(url,opts);f.advance(30001);
 await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-result-01',text:'Completed'});await f.relay.flush();assert.equal(f.database.prepare("SELECT state FROM deliveries WHERE kind='report'").get().state,'sent');assert.equal(f.database.prepare('SELECT COUNT(*) n FROM jobs').get().n,0);assert.equal(f.nav().error,'request_failed');
});
