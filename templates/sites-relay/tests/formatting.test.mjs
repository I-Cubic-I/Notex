import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {Relay} from '../relay/server.mjs';
import {renderCompletion} from '../relay/report.mjs';

const sections=messages=>messages.flatMap(m=>m.blocks?.flatMap(b=>b.elements)??[]);
const elements=messages=>sections(messages).flatMap(s=>s.elements);
const reports=f=>f.database.prepare("SELECT * FROM deliveries WHERE kind='report' ORDER BY id").all();
async function setup(t){const f=fixture();t.after(f.close);const device=await f.pair(),session=await f.session(device);await f.relay.flush();f.messages.length=0;return {...f,pc:device,session};}

test('desktop completions persist a literal request and styled report with exactly one owner mention',async t=>{
 const f=await setup(t),request='  **literal request** <@UOTHER> <!channel>\n```js\nx();\n```\n';
 const text='## Result\n**bold** and `inline`\n```js\nconst s = "<&>";\n```\n[Docs](https://example.com/docs)';
 assert.equal((await f.device(f.pc,'completions',{sessionId:f.session.id,turnId:'turn-rich-001',text,request})).status,200);
 const rows=reports(f);assert.ok(rows.every(r=>r.blocks_json));
 await f.relay.flush(100);
 assert.equal(f.messages.length,rows.length);
 assert.deepEqual(elements(f.messages).filter(e=>e.type==='user'),[{type:'user',user_id:'UTEST'}]);
 assert.ok(sections(f.messages).some(s=>s.type==='rich_text_preformatted'&&s.elements.map(e=>e.text).join('')===request));
 assert.ok(elements(f.messages).some(e=>e.text==='bold'&&e.style?.bold));
 assert.ok(elements(f.messages).some(e=>e.text==='inline'&&e.style?.code));
 assert.ok(elements(f.messages).some(e=>e.type==='link'&&e.url==='https://example.com/docs'));
 assert.ok(f.messages.every(m=>m.thread_ts&&m.parse==='none'&&m.unfurl_links===false&&m.unfurl_media===false));
 assert.ok(f.messages.every((m,i)=>m.text===rows[i].text&&JSON.stringify(m.blocks)===rows[i].blocks_json));
 assert.equal(elements(f.messages).filter(e=>['broadcast','usergroup'].includes(e.type)).length,0);
});

test('Slack follow-ups omit the request even with watch enabled and request data supplied',async t=>{
 const f=await setup(t);await f.event(f.session);const job=(await f.device(f.pc,'poll')).data.jobs[0];
 await f.device(f.pc,'job',{id:job.id,claimToken:job.claim_token,state:'running',turnId:'turn-slack-001'});
 assert.equal((await f.device(f.pc,'completions',{sessionId:f.session.id,jobId:job.id,claimToken:job.claim_token,turnId:'turn-slack-001',request:'DO_NOT_REPEAT_REQUEST',text:'**Completed**'})).status,200);
 await f.relay.flush();assert.doesNotMatch(JSON.stringify(f.messages),/사용자 요청|원문이 없습니다|DO_NOT_REPEAT_REQUEST/);
 assert.ok(elements(f.messages).some(e=>e.text==='Completed'&&e.style?.bold));
});

test('a split code report resumes after restart and rate limits with frozen payloads and no repeated mention',async t=>{
 const f=await setup(t),code='const result = "😀<&>";\n'.repeat(900);
 const input={sessionId:f.session.id,turnId:'turn-long-001',text:'```js\n'+code+'```',request:'원문'};
 await f.device(f.pc,'completions',input);const queued=reports(f);assert.ok(queued.length>4);
 await f.relay.flush(2);const first=f.messages.slice();assert.equal(first.length,2);
 const attempted=[];
 const restarted=new Relay(f.env,{now:()=>1800000000000,fetch:async(url,options)=>{if(!url.endsWith('/chat.postMessage'))return f.relay.fetch(url,options);attempted.push(JSON.parse(options.body));return new Response('',{status:429,headers:{'retry-after':'2'}});}});
 await restarted.flush();assert.equal(attempted.length,1);assert.equal(attempted[0].text,queued[2].text);
 const next=new Relay(f.env,{now:()=>1800000002001,fetch:f.relay.fetch});
 await next.flush(100);assert.equal(f.messages.length,queued.length);
 assert.deepEqual(f.messages.slice(0,2),first);
 assert.deepEqual(f.messages[2],attempted[0]);
 assert.deepEqual(elements(f.messages).filter(e=>e.type==='user'),[{type:'user',user_id:'UTEST'}]);
 assert.equal(sections(f.messages).filter(s=>s.type==='rich_text_preformatted').map(s=>s.elements.map(e=>e.text).join('')).join(''),'원문'+code);
 assert.ok(f.messages.every((m,i)=>JSON.stringify(m.blocks)===queued[i].blocks_json));
 const again=await f.device(f.pc,'completions',{...input,text:'changed retry'});assert.equal(again.data.duplicate,true);assert.deepEqual(reports(f).map(r=>r.blocks_json),queued.map(r=>r.blocks_json));
});

test('concurrent retries with different chunk counts cannot append a second report',async t=>{
 const f=await setup(t),base={sessionId:f.session.id,turnId:'turn-race-001',request:'request'};
 const first='FIRST **result**',second='SECOND '.repeat(3000);
 await Promise.all([f.device(f.pc,'completions',{...base,text:first}),f.device(f.pc,'completions',{...base,text:second})]);
 const rows=reports(f),actual=JSON.stringify(rows.map(r=>JSON.parse(r.blocks_json)));
 // Either request may win the transaction; the report must be one complete
 // snapshot, never a combination of the two different chunk counts.
 const candidates=[first,second].map(text=>JSON.stringify(renderCompletion({inputMessages:['request'],text},'UTEST').map(m=>m.blocks)));
 assert.ok(candidates.includes(actual),'only one complete report may be stored');
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM completions').get().n,1);
});

test('pre-upgrade pending rows retain their old text and produce no new blocks',async t=>{
 const f=await setup(t),text='<@UTEST>\nOld **literal** &lt;payload&gt;';
 f.database.prepare('INSERT INTO deliveries(id,session_id,kind,text,created_at,available_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('legacy-delivery',f.session.id,'report',text,1800000000000,1800000000000,1800000000000);
 await f.relay.flush();assert.equal(f.messages.length,1);assert.equal(f.messages[0].text,text);assert.equal(f.messages[0].blocks,undefined);
});

test('queued report insertion failure rolls back dedupe and leaves a one-time notification armed',async t=>{
 const f=await setup(t);await f.device(f.pc,'sessions',{conversationId:'conversation-0001',title:'Project A',mode:'once'});
 f.database.exec("CREATE TRIGGER fail_report BEFORE INSERT ON deliveries WHEN NEW.kind='report' BEGIN SELECT RAISE(ABORT,'test insertion failure'); END;");
 const input={sessionId:f.session.id,turnId:'turn-atomic-001',text:'**Report**'};
 assert.notEqual((await f.device(f.pc,'completions',input)).status,200);
 assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM completions').get().n,0);
 assert.equal(f.database.prepare('SELECT mode FROM sessions').get().mode,'once');
 f.database.exec('DROP TRIGGER fail_report');
 assert.equal((await f.device(f.pc,'completions',input)).status,200);assert.equal(reports(f).length,1);
});
