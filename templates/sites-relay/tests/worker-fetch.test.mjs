import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

test('native Worker external upload uses form tickets, JSON finalization and readonly reconciliation without redirects',async()=>{
 const calls=[];
 const worker=new Miniflare({modules:true,scriptPath:fileURLToPath(new URL('../worker-fetch-probe.mjs',import.meta.url)),modulesRules:[{type:'ESModule',include:['**/*.mjs']}],compatibilityDate:'2026-05-01',
  script:`import {Relay} from './relay/server.mjs';export default {async fetch(request){try{const relay=new Relay({SLACK_BOT_TOKEN:'test-only'});const ticket=await relay.attachments.api('files.getUploadURLExternal',{filename:new URL(request.url).pathname==='/redirect'?'redirect':'image.png',length:'12'});await relay.attachments.api('files.completeUploadExternal',{files:[{id:ticket.file_id}],channel_id:'CTEST',thread_ts:'100.000001'});await relay.attachments.api('files.info',{file:ticket.file_id});return Response.json({ok:true});}catch(e){return Response.json({error:e.message},{status:500});}}};`,
  outboundService:async request=>{const u=new URL(request.url);assert.equal(u.origin,'https://slack.com');assert.equal(request.headers.get('authorization'),'Bearer test-only');const method=u.pathname.split('/').at(-1);calls.push(method);
   if(method==='files.getUploadURLExternal'){assert.equal(request.method,'POST');assert.match(request.headers.get('content-type'),/^application\/x-www-form-urlencoded/);const data=Object.fromEntries(new URLSearchParams(await request.text()));if(data.filename==='redirect')return new Response(null,{status:302,headers:{location:'https://untrusted.invalid/'}});assert.deepEqual(data,{filename:'image.png',length:'12'});return Response.json({ok:true,file_id:'FTEST'});}
   if(method==='files.completeUploadExternal'){assert.equal(request.method,'POST');assert.equal(request.headers.get('content-type'),'application/json');assert.deepEqual(await request.json(),{files:[{id:'FTEST'}],channel_id:'CTEST',thread_ts:'100.000001'});return Response.json({ok:true});}
   assert.equal(method,'files.info');assert.equal(request.method,'GET');assert.equal(u.searchParams.get('file'),'FTEST');return Response.json({ok:true});}
 });
 try{const r=await worker.dispatchFetch('http://localhost/');assert.equal(r.status,200,JSON.stringify(await r.json()));assert.equal((await worker.dispatchFetch('http://localhost/redirect')).status,500);assert.equal(calls.length,4);}finally{await worker.dispose();}
});

test('native Worker transport preserves fetch binding and refuses credential-bearing redirects',async()=>{
  let requests=0;
  const worker=new Miniflare({
    modules:true,
    scriptPath:fileURLToPath(new URL('../worker-fetch-probe.mjs',import.meta.url)),
    modulesRules:[{type:'ESModule',include:['**/*.mjs']}],
    compatibilityDate:'2026-05-01',
    script:`import { Relay } from './relay/server.mjs';
      export default {async fetch(request) {try {
        const relay=new Relay({SLACK_BOT_TOKEN:'test-only'});
        const channel=new URL(request.url).pathname==='/redirect'?'CREDIRECT':'CTEST';
        const result=await relay.channels.api('conversations.info',{channel});
        return Response.json({ok:result.ok});
      } catch(error) { return Response.json({error:error.message},{status:500}); }
      }};`,
    outboundService:async request=>{
      requests++;
      const url=new URL(request.url);
      assert.equal(url.origin+url.pathname,'https://slack.com/api/conversations.info');
      assert.equal(request.method,'GET');
      assert.equal(request.headers.get('authorization'),'Bearer test-only');
      const data=Object.fromEntries(url.searchParams);
      if(data.channel==='CREDIRECT')return new Response(null,{status:302,headers:{location:'https://untrusted.invalid/'}});
      assert.deepEqual(data,{channel:'CTEST'});
      return Response.json({ok:true});
    },
  });
  try {
    const response=await worker.dispatchFetch('http://localhost/');
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.deepEqual(result,{ok:true});
    assert.equal(requests,1);
    const rejected=await worker.dispatchFetch('http://localhost/redirect');
    assert.equal(rejected.status,500);
    assert.deepEqual(await rejected.json(),{error:'slack_outcome_unknown'});
    assert.equal(requests,2,'redirect destinations must never receive a request');
  } finally {await worker.dispose();}
});

test('native Worker resolves explicit message references and refuses redirected reads',async()=>{
  const calls=[];
  const worker=new Miniflare({
    modules:true,
    scriptPath:fileURLToPath(new URL('../worker-fetch-probe.mjs',import.meta.url)),
    modulesRules:[{type:'ESModule',include:['**/*.mjs']}],
    compatibilityDate:'2026-05-01',
    script:`import {Relay} from './relay/server.mjs';
      export default {async fetch(request){try{
        const relay=new Relay({SLACK_BOT_TOKEN:'test-only',SLACK_TEAM_ID:'TTEST',SLACK_BOT_USER_ID:'UBOT'});
        const channel=new URL(request.url).pathname==='/redirect'?'CREDIRECT':'CTEST';
        const [ref]=await relay.references.resolve('https://test-workspace.slack.com/archives/'+channel+'/p1800000001000001',
          {channel_id:channel,root_ts:'1800000000.000001'});
        return Response.json({text:ref.text});
      }catch(e){return Response.json({error:e.message},{status:500});}}};`,
    outboundService:async request=>{
      const url=new URL(request.url);calls.push(url.pathname);
      assert.equal(url.origin,'https://slack.com');
      assert.equal(request.method,'GET');
      assert.equal(request.headers.get('authorization'),'Bearer test-only');
      if(url.pathname==='/api/auth.test')return Response.json({ok:true,team_id:'TTEST',user_id:'UBOT',url:'https://test-workspace.slack.com/'});
      assert.equal(url.pathname,'/api/reactions.get');
      if(url.searchParams.get('channel')==='CREDIRECT')return new Response(null,{status:302,headers:{location:'https://untrusted.invalid/'}});
      assert.deepEqual(Object.fromEntries(url.searchParams),{channel:'CTEST',timestamp:'1800000001.000001'});
      return Response.json({ok:true,type:'message',channel:'CTEST',message:{ts:'1800000001.000001',thread_ts:'1800000000.000001',text:'source'}});
    }
  });
  try{
    const response=await worker.dispatchFetch('http://localhost/');
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{text:'source'});
    const rejected=await worker.dispatchFetch('http://localhost/redirect');
    assert.equal(rejected.status,500);
    assert.deepEqual(await rejected.json(),{error:'reference_unavailable'});
    assert.deepEqual(calls,['/api/auth.test','/api/reactions.get','/api/auth.test','/api/reactions.get']);
  }finally{await worker.dispose();}
});
