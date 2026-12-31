import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import {Miniflare} from 'miniflare';

test('Worker + D1: migrate, bind, emit and deduplicate an event in a real Worker isolate', async () => {
  const posted = [];
  const worker = new Miniflare({
    modules:true, scriptPath:fileURLToPath(new URL('../events-probe.mjs',import.meta.url)),
    modulesRules:[{type:'ESModule',include:['**/*.mjs']}],
    compatibilityDate:'2026-05-01', d1Databases:['DB'],
    bindings:{SLACK_BOT_TOKEN:'test-only', SLACK_TEAM_ID:'TTEST', SLACK_BOT_USER_ID:'UBOT',
      SLACK_CHANNEL_ID:'CTEST', SLACK_OWNER_USER_ID:'UTEST'},
    script:`import {Relay} from './relay/server.mjs';
      export default {async fetch(request,env) {
        const relay = new Relay(env);
        const response = await relay.handle(request);
        if(response.ok) await relay.events.flush();
        return response;
      }};`,
    outboundService: async request => {
      assert.equal(request.url,'https://slack.com/api/chat.postMessage');
      assert.equal(request.headers.get('authorization'),'Bearer test-only');
      posted.push(await request.json());
      return Response.json({ok:true,channel:'CTEST',ts:'1800000000.000002'});
    }
  });
  try {
    const db = await worker.getD1Database('DB');
    const dir = new URL('../drizzle/',import.meta.url);
    for (const name of readdirSync(dir).filter(n=>n.endsWith('.sql')).sort()) {
      const commands = readFileSync(new URL(name,dir),'utf8').split('--> statement-breakpoint')
        .map(s=>s.trim()).filter(Boolean);
      await db.batch(commands.map(s=>db.prepare(s)));
    }
    const token = randomBytes(32).toString('hex');
    await db.batch([
      db.prepare("INSERT INTO devices(id,name,token_hash,created_at) VALUES('device-01','worker-01',?,1)")
        .bind(createHash('sha256').update(token).digest('hex')),
      db.prepare(`INSERT INTO sessions(id,device_id,conversation_id,title,channel_id,root_ts,registration_key,created_at)
        VALUES('session-01','device-01','conversation-01','Training','CTEST','1800000000.000001','registration-01',1)`),
      db.prepare(`INSERT INTO deliveries(id,session_id,kind,text,state,slack_ts,created_at,updated_at,available_at)
        VALUES('root:session-01','session-01','root','Training','sent','1800000000.000001',1,1,1)`)
    ]);
    async function call(body) {
      const response = await worker.dispatchFetch('http://localhost/api/relay/device/events',{
        method:'POST', headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify(body)
      });
      const data=await response.json();
      assert.equal(response.status,200,JSON.stringify(data));
      return data;
    }
    const {bindingId}=await call({action:'bind',sessionId:'session-01',registrationKey:'registration-01',alias:'demo'});
    const item={action:'emit',bindingId,runId:'run-001',key:'prep',kind:'step',progress:[1,3],
      title:'전처리 완료',occurredAt:'2026-12-31T00:08:00Z'};
    assert.equal((await call(item)).state,'pending');
    assert.equal((await call(item)).duplicate,true);
    const status=await call({action:'status',bindingId,runId:item.runId,key:item.key});
    assert.equal(status.state,'sent');
    assert.equal(posted.length,1);
    assert.equal(posted[0].thread_ts,'1800000000.000001');
    assert.match(posted[0].text,/1\/3 전처리 완료/);
    await call({action:'unbind',bindingId});
  } finally { await worker.dispose(); }
});
