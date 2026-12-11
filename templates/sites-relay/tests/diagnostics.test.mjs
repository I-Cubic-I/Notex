import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './harness.mjs';
import {validDiagnostic,DIAGNOSTIC_IDLE_MS} from '../relay/diagnostic-protocol.mjs';
import {diagnosticView,REPOSITORY_URL,ISSUE_URL} from '../relay/diagnostic-view.mjs';
const report=(extra={})=>({version:1,sequence:1,code:'ok',transport:'bridge',extensionVersion:'26.1201.41126',runningVersions:['26.1201.41126'],agentVersion:'diagnostics-1',...extra});
test('diagnostic endpoint binds reports to authenticated PC and exposes no credentials in admin view',async t=>{
 const f=fixture();t.after(f.close);const pc=await f.pair(),other=await f.pair('Other');
 assert.equal((await f.request('/api/relay/device/diagnostics',report())).status,401);
 assert.equal((await f.device(pc,'diagnostics',report())).status,200);
 const {data:s}=await f.admin('snapshot');const d=s.devices.find(d=>d.id===pc.id),o=s.devices.find(d=>d.id===other.id);assert.deepEqual(JSON.parse(d.diagnostic_json),report());assert.equal(d.diagnostic_checked_at,s.now);assert.equal(o.diagnostic_json,null);assert.ok(!JSON.stringify(s).includes(pc.token));assert.equal(f.messages.length,0);
 assert.equal((await f.request('/api/relay/admin/snapshot',undefined,{'oai-authenticated-user-id':'someone-else'})).status,403);
});
test('only allowlisted diagnosis data is persisted; malformed diagnostics never stop normal polling',async t=>{
 const f=fixture();t.after(f.close);const pc=await f.pair();
 for(const change of [{message:'private raw error'},{token:'secret'},{deviceId:'other-device'},{sequence:0},{sequence:1.5},{sequence:Number.MAX_SAFE_INTEGER+1},{version:2},{transport:'remote'},{code:'<script>'},{extensionVersion:'C:/private/path'},{runningVersions:['26.1','26.1']},{runningVersions:Array.from({length:9},(_,i)=>'26.'+i)},{agentVersion:'token-value'}]){const value=report(change);assert.equal(validDiagnostic(value),false);assert.equal((await f.device(pc,'diagnostics',value)).status,400);}
 assert.equal(f.database.prepare('SELECT COUNT(*) n FROM device_diagnostics').get().n,0);assert.equal((await f.device(pc,'poll')).status,200);
});
test('late or duplicate reports do not overwrite newer results or refresh freshness',async t=>{
 const f=fixture();t.after(f.close);const pc=await f.pair();await f.device(pc,'diagnostics',report({sequence:2,code:'bridge_reload_required'}));const initial=f.database.prepare('SELECT * FROM device_diagnostics').get();
 f.advance(60000);await f.device(pc,'diagnostics',report());await f.device(pc,'diagnostics',report({sequence:2}));assert.deepEqual(f.database.prepare('SELECT * FROM device_diagnostics').get(),initial);
 await f.device(pc,'diagnostics',report({sequence:3}));const updated=f.database.prepare('SELECT * FROM device_diagnostics').get();assert.equal(JSON.parse(updated.report_json).code,'ok');assert.ok(updated.checked_at>initial.checked_at);
});
test('revoked PCs and receiver credentials cannot report diagnostics',async t=>{
 const f=fixture();t.after(f.close);const pc=await f.pair();await f.admin('revoke',{id:pc.id});assert.equal((await f.device(pc,'diagnostics',report())).status,401);
 const {data:pair}=await f.admin('pair-receiver',{name:'Receiver'}),{data:receiver}=await f.request('/api/relay/receiver/enroll',{code:pair.code});assert.equal((await f.device(receiver,'diagnostics',report())).status,401);assert.equal(f.database.prepare('SELECT COUNT(*) n FROM device_diagnostics').get().n,0);
});
test('unknown, stale, warning and recovered health are distinct from the PC connection badge',()=>{
 const now=1800000000000,base={paired:1,revoked:0,diagnostic_json:JSON.stringify(report()),diagnostic_checked_at:now};
 assert.equal(diagnosticView(base,now).tone,'healthy');assert.equal(diagnosticView({...base,paired:0},now),null);assert.equal(diagnosticView({...base,revoked:1},now),null);
 for(const json of [null,'not json','{}',JSON.stringify(report({code:'unrecognized'}))])assert.equal(diagnosticView({...base,diagnostic_json:json},now).tone,'neutral');
 assert.equal(diagnosticView(base,now+180001).tone,'healthy');assert.match(diagnosticView(base,now).label,/마지막/);
 assert.equal(diagnosticView(base,now+DIAGNOSTIC_IDLE_MS-1).stale,false);
 const stale=diagnosticView(base,now+DIAGNOSTIC_IDLE_MS);assert.equal(stale.tone,'neutral');assert.equal(stale.stale,true);assert.match(stale.description,/현재/);assert.match(stale.description,/7일 이상 메시지/);
 const warning=diagnosticView({...base,diagnostic_json:JSON.stringify(report({code:'bridge_reload_required'}))},now+DIAGNOSTIC_IDLE_MS);assert.equal(warning.tone,'warning');assert.equal(warning.stale,true);assert.match(warning.description,/작업을 마친 뒤/);assert.match(warning.description,/마지막 진단/);
 assert.equal(REPOSITORY_URL,'https://github.com/I-Cubic-I/Notex');assert.equal(ISSUE_URL,REPOSITORY_URL+'/issues/new');
});
