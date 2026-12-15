import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './harness.mjs';
import { Relay } from '../relay/server.mjs';
import { renderCompletion } from '../relay/report.mjs';
import { isDiagram } from '../relay/diagram-delivery.mjs';

const source = 'flowchart LR\nA[수신기]-->B[작업 PC]\n';
const fence = code => '```mermaid\n' + code + '```\n';
const payload = fence(source);
const report = f => f.database.prepare("SELECT * FROM deliveries WHERE kind='report' ORDER BY id LIMIT 1").get();
const blocks = text => renderCompletion({ text, inputMessages:[payload] }, 'UTEST').flatMap(m => m.blocks);
function assertDiagramFallback(message) {
  const sections = message.blocks.filter(b => b.type === 'rich_text').flatMap(b => b.elements);
  const values = type => sections.filter(s => s.type === type).map(s => s.elements[0].text);
  assert.deepEqual(values('rich_text_quote'), ['원문']);
  assert.deepEqual(values('rich_text_preformatted'), [source]);
}
const png = new Uint8Array([137,80,78,71,13,10,26,10]);

test('a Mermaid example inside the request remains one literal quote', () => {
  const parts = blocks('확인했어.');
  assert.deepEqual(parts.map(b => b.type), ['rich_text']);
  const quotes = parts[0].elements.filter(e => e.type === 'rich_text_quote');
  assert.deepEqual(quotes, [{type:'rich_text_quote',elements:[{type:'text',text:payload}]}]);
});

test('only complete, bounded answer fences become diagrams, preserving order around tables', () => {
  const body = '전\n\n' + payload + '\n열 | 값\n---|---\na|b\n\n~~~Mermaid\r\n' + source + '~~~\n\n후';
  assert.deepEqual(blocks(body).map(b => b.type), ['rich_text','notex_mermaid','table','notex_mermaid','rich_text']);
  assert.equal(blocks(payload.repeat(5)).filter(isDiagram).length, 3);
  for (const input of [payload.slice(0,-4), '````md\n'+payload+'````', payload.replace('mermaid','js'),
    fence('gantt\n title 지원 안 함\n'), fence(source+'click A "https://example.com"\n'),
    fence(source + '%%{init: {}}%%\n'), fence('flowchart TD\nA[미완성\n'), fence(source+'A'.repeat(2401)+'\n')]) {
    assert.equal(blocks(input).filter(isDiagram).length,0);
  }
  const all = renderCompletion({text:'가'.repeat(2750)+'\n'+payload+'뒤'.repeat(3000)}, 'UTEST');
  assert.ok(all.every(m => m.text.length <= 2800));
  assert.deepEqual(all.flatMap(m=>m.blocks).filter(isDiagram).map(b=>b.code), [source]);
});

async function setup(t, { text='시작\n'+payload+'끝', onPost, render=async()=>png, fail }={}) {
  const f=fixture();
  t.after(f.close);
  const pc=await f.pair(), session=await f.session(pc);
  await f.relay.flush();
  f.messages.length=0;
  const event={sessionId:session.id,turnId:'turn-diagram-001',text,request:'원문'};
  assert.equal((await f.device(pc,'completions',event)).status,200);
  const uploads=[], posts=[], completions=[];
  const origin='https://files.slack.com/upload/example';
  const fetch=async(url,options)=>{
    if(url.endsWith('/files.getUploadURLExternal')) {
      assert.equal(new URLSearchParams(options.body).get('filename'),'mermaid.png');
      assert.equal(new URLSearchParams(options.body).get('length'),String(png.length));
      if(fail==='permission')return Response.json({ok:false,error:'missing_scope'});
      return Response.json({ok:true,file_id:'FDEMO'+(uploads.length+1),upload_url:fail==='url'?'https://example.com/upload/':origin});
    }
    if(url===origin){
      assert.equal(options.redirect,'manual');
      assert.equal(new Headers(options.headers).has('authorization'),false);
      uploads.push(options.body);
      return new Response('done',{status:fail==='upload'?503:200});
    }
    if(url.endsWith('/files.completeUploadExternal')){
      const body=JSON.parse(options.body);
      completions.push(body);
      return Response.json({ok:true,files:fail==='mismatch'?[{id:'FOTHER'}]:body.files});
    }
    if(url.endsWith('/chat.postMessage')){
      const message=JSON.parse(options.body);
      posts.push(message);
      const result=onPost?.(posts.length);
      if(result)return result;
    }
    return f.relay.fetch(url,options);
  };
  const waits=[];
  const sleep=async ms=>{waits.push(ms);f.advance(ms)};
  const restart=()=>new Relay(f.env,{now:f.relay.now,sleep,fetch,renderDiagram:render});
  return {...f,posts,uploads,completions,restart,event,pc,waits};
}

test('one private upload supplies the inline image in the original report thread, even on replay',async t=>{
  const f=await setup(t);
  await Promise.all([f.restart().flush(),f.restart().flush()]);
  await f.device(f.pc,'completions',f.event);
  await f.restart().flush();
  assert.deepEqual(f.uploads,[png]);
  assert.deepEqual(f.completions,[{files:[{id:'FDEMO1',title:'Mermaid'}]}]);
  assert.equal(f.messages.length,1);
  const m=f.messages[0];
  assert.ok(m.thread_ts);
  assert.deepEqual(m.blocks.map(b=>b.type),['rich_text','image','rich_text']);
  assert.deepEqual(m.blocks[1].slack_file,{id:'FDEMO1'});
  assert.match(m.blocks[1].alt_text,/수신기/);
  assert.doesNotMatch(JSON.stringify(m), /notex_mermaid|upload_url/);
  assert.doesNotMatch(report(f).blocks_json,/upload\/example|137,80|data:image|iVBOR/);
});

test('a rate limit after upload reuses the same file ID after restart',async t=>{
  const f=await setup(t,{onPost:n=>n===1?new Response(null,{status:429,headers:{'retry-after':'2'}}):null});
  await f.restart().flush();
  f.advance(2200);
  await f.restart().flush();
  assert.equal(f.uploads.length,1);
  assert.equal(f.posts.length,2);
  assert.deepEqual(f.posts[0],f.posts[1]);
  assert.equal(f.messages.length,1);
});

test('a newly uploaded Slack file can take time to appear, even across a restart',async t=>{
  const text='테스트\n'+fence("flowchart LR\n    A[Slack] --> B[수신기]\n    B --> C[Notex Site]\n    C --> D[작업 PC]\n    D --> E[Codex]\n")+'마침';
  const f=await setup(t,{text,onPost:n=>n===1?Response.json({
    ok:false,error:'invalid_blocks',errors:['invalid slack file [json-pointer:/blocks/1/slack_file.id/slack_file]'],
  },{status:400}):null});
  await f.restart().flush(1);
  const row=report(f);
  assert.equal(row.state,'pending');
  assert.equal(row.error,'diagram_waiting_for_slack');
  assert.equal(row.available_at-f.relay.now(),1500);
  assert.equal(JSON.parse(row.blocks_json)[1].fileId,'FDEMO1');
  f.advance(1499);
  await f.restart().flush();
  assert.equal(f.posts.length,1);
  f.advance(1);
  await Promise.all([f.restart().flush(),f.restart().flush()]);
  assert.equal(f.posts.length,2);
  assert.deepEqual(f.posts[0],f.posts[1]);
  assert.equal(f.messages.length,1);
  assert.deepEqual(f.messages[0].blocks.map(b=>b.type),['rich_text','image','rich_text']);
  assert.deepEqual(f.messages[0].blocks[1].slack_file,{id:'FDEMO1'});
  assert.equal(f.uploads.length,1);
  assert.equal(f.completions.length,1);
  assert.equal(report(f).state,'sent');
  assert.equal(report(f).error,null);
});

test('two temporary rejections with an intervening rate limit keep both images without a new upload',async t=>{
  const f=await setup(t,{text:payload+payload,onPost:n=>{
    if(n===1||n===3)return Response.json({ok:false,error:'file_not_found'});
    if(n===2)return new Response(null,{status:429,headers:{'retry-after':'1'}});
  }});
  await f.restart().flush();
  assert.equal(f.posts.length,2);
  f.advance(1100);
  await f.restart().flush();
  assert.equal(f.posts.length,4);
  assert.equal(f.messages.length,1);
  assert.deepEqual(f.messages[0].blocks.filter(b=>b.type==='image').map(b=>b.slack_file.id),['FDEMO1','FDEMO2']);
  assert.equal(f.uploads.length,2);
  assert.deepEqual(f.waits,[1500,3500]);
  assert.ok(f.posts.every(post=>!JSON.stringify(post).includes('imageRetry')));
});

test('a lost acknowledgement during an image retry never triggers another upload or post',async t=>{
  const f=await setup(t,{onPost:n=>{
    if(n===1)return Response.json({ok:false,error:'invalid_blocks'});
    throw Error('connection lost');
  }});
  await f.restart().flush();
  await f.restart().flush();
  assert.equal(f.posts.length,2);
  assert.equal(f.uploads.length,1);
  assert.equal(report(f).state,'uncertain');
});

test('a persistent image rejection is bounded and preserves the source in the fallback',async t=>{
  const f=await setup(t,{onPost:n=>n<=3?Response.json({ok:false,error:'invalid_blocks'},{status:400}):null});
  await f.restart().flush();
  await f.restart().flush();
  assert.equal(f.uploads.length,1);
  assert.equal(f.posts.length,4);
  assert.deepEqual(f.waits,[1500,3500]);
  assertDiagramFallback(f.messages[0]);
  assert.equal(f.messages.length,1);
  assert.equal(report(f).state,'sent');
});

test('one failed diagram preserves its source alongside a working image',async t=>{
  const f=await setup(t,{text:payload+fence('graph TD\nA --> B\n'),render:async code=>{
    if(code===source) throw Error('render failed');
    return png;
  }});
  await f.restart().flush();
  assert.equal(f.messages.length,1);
  assertDiagramFallback(f.messages[0]);
  assert.equal(f.messages[0].blocks.at(-1).type,'image');
});

test('the stored literal report recovers if a renderer outlives its lease',async t=>{
  let release,started;
  const ready=new Promise(done=>{started=done});
  const f=await setup(t,{render:async()=>{started();return new Promise(done=>{release=done})}});
  const old=f.restart().flush();
  await ready;
  f.advance(31000);
  await f.restart().flush();
  release(null);
  await old;
  assert.equal(f.posts.length,1);
  assertDiagramFallback(f.messages[0]);
  assert.equal(report(f).state,'sent');
});

for (const fail of ['permission','url','upload','mismatch']) {
  test('upload failure preserves report and original code - '+fail,async t=>{
    const f=await setup(t,{fail});
    await f.restart().flush();
    assert.equal(f.posts.length,1);
    assertDiagramFallback(f.messages[0]);
    assert.match(f.messages[0].text,/시작[\s\S]*끝/);
    if(fail==='url'||fail==='permission') assert.equal(f.uploads.length,0);
  });
}

test('native Worker can post PNG bytes without following redirects or forwarding credentials',async t=>{
  const { Miniflare } = await import('miniflare');
  const { fileURLToPath } = await import('node:url');
  const calls=[];
  const mf=new Miniflare({
    modules:true, scriptPath:fileURLToPath(new URL('../diagram-probe.mjs',import.meta.url)),
    modulesRules:[{type:'ESModule',include:['**/*.mjs']}],compatibilityDate:'2026-05-15',
    script:`import {Relay} from './relay/server.mjs';
      import {prepareDiagrams,slackBlocks} from './relay/diagram-delivery.mjs';
      export default {async fetch() {
        const relay=new Relay({SLACK_BOT_TOKEN:'test-only'});
        const blocks=await prepareDiagrams([{type:'notex_mermaid',code:'graph TD; A-->B'}],
          relay.attachments, async()=>new Uint8Array([137,80,78,71]));
        return Response.json(slackBlocks(blocks));
      }};`,
    outboundService:async req=>{
      const method=new URL(req.url).pathname.split('/').pop();
      calls.push(method);
      if(method==='files.getUploadURLExternal')
        return Response.json({ok:true,file_id:'FSAMPLE',upload_url:'https://files.slack.com/upload/test'});
      if(method==='test'){
        assert.equal(req.headers.has('authorization'),false);
        assert.equal(req.method,'POST');
        assert.deepEqual([...new Uint8Array(await req.arrayBuffer())],[137,80,78,71]);
        return calls.length===2 ? new Response('OK') : Response.redirect('https://example.com/never');
      }
      if(method==='files.completeUploadExternal')return Response.json({ok:true,files:[{id:'FSAMPLE'}]});
      return new Response('Unexpected endpoint',{status:403});
    },
  });
  t.after(()=>mf.dispose());
  const send=async()=> (await mf.dispatchFetch('http://localhost/diagram')).json();
  assert.deepEqual((await send())[0].slack_file,{id:'FSAMPLE'});
  assert.equal((await send())[0].type,'rich_text');
  assert.deepEqual(calls,['files.getUploadURLExternal','test','files.completeUploadExternal','files.getUploadURLExternal','test']);
});
