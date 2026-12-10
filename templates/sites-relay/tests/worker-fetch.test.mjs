import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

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

test('native Worker navigation reads bounded Slack JSON and rejects redirected lookups',async()=>{
 const calls=[];
 const worker=new Miniflare({modules:true,scriptPath:fileURLToPath(new URL('../worker-fetch-probe.mjs',import.meta.url)),modulesRules:[{type:'ESModule',include:['**/*.mjs']}],compatibilityDate:'2026-05-01',
  script:`import {Relay} from './relay/server.mjs';export default {async fetch(request){try{const relay=new Relay({SLACK_BOT_TOKEN:'test-only',SLACK_TEAM_ID:'TTEST',SLACK_BOT_USER_ID:'UBOT'});const workspace=await relay.navigation.workspace(AbortSignal.timeout(5000));const result=await relay.navigation.api('chat.getPermalink',{channel:new URL(request.url).pathname==='/redirect'?'CREDIRECT':'CTEST',message_ts:'1800000001.000001'},AbortSignal.timeout(5000));await relay.references.read('auth.test');return Response.json({workspace,ok:result.ok});}catch(e){return Response.json({error:e.message},{status:500});}}};`,
  outboundService:async request=>{const u=new URL(request.url);calls.push(u.origin+u.pathname);assert.equal(u.origin,'https://slack.com');assert.equal(request.method,'GET');assert.equal(request.headers.get('authorization'),'Bearer test-only');if(u.pathname.endsWith('/auth.test'))return Response.json({ok:true,team_id:'TTEST',user_id:'UBOT',url:'https://test-workspace.slack.com/'});if(u.searchParams.get('channel')==='CREDIRECT')return new Response(null,{status:302,headers:{location:'https://untrusted.invalid/'}});return Response.json({ok:true,permalink:'https://test-workspace.slack.com/archives/CTEST/p1800000001000001'});}
 });
 try{const r=await worker.dispatchFetch('http://localhost/'),body=await r.json();assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.workspace,'test-workspace.slack.com');const rejected=await worker.dispatchFetch('http://localhost/redirect');assert.equal(rejected.status,500);assert.equal(calls.length,5);}finally{await worker.dispose();}
});
