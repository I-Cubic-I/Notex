import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectDiagnostic,DiagnosticReporter} from '../../../skills/notex-install/assets/agent/diagnostics.mjs';
import {atomicJson,readJson} from '../../../skills/notex-install/assets/agent/local.mjs';
import {DIAGNOSTIC_IDLE_MS} from '../../../skills/notex-install/assets/agent/diagnostic-protocol.mjs';
const fingerprint='a'.repeat(64),version='26.1201.41126';
const hello={version,transport:'app-server-stdio',runningVersions:[version],builds:[fingerprint],capabilities:['controls-v1','questions-v1']};
async function collect(extra={}){
 let closed=0,connected=0;
 const result=await collectDiagnostic({isConfigured:async()=>true,installed:async()=>({version,executable:'private path'}),build:async()=>fingerprint,clientFactory:()=>({connect:async()=>{connected++;return hello;},close:()=>{closed++;}}),...extra});return {result,closed,connected};
}
test('read-only probe reports known extension and no local executable, fingerprint or exception text',async()=>{
 const f=await collect();assert.equal(f.result.code,'ok');assert.equal(f.closed,1);assert.equal(f.connected,1);assert.deepEqual(Object.keys(f.result).sort(),['agentVersion','code','extensionVersion','runningVersions','transport']);assert.ok(!JSON.stringify(f.result).includes('private path'));assert.ok(!JSON.stringify(f.result).includes(fingerprint));
});
test('new extension, changed running version, missing features and old bridge build are differentiated',async()=>{
 const codes=[['26.9999.1',{...hello,runningVersions:['26.9999.1']},'extension_unverified'],[version,{...hello,runningVersions:['26.1201.41126','26.9999.1']},'bridge_reload_required'],[version,{...hello,builds:undefined},'bridge_reload_required'],[version,{...hello,builds:['b'.repeat(64)]},'bridge_reload_required'],[version,{...hello,capabilities:['controls-v1']},'bridge_reload_required']];
 for(const [installed,info,expected]of codes){const f=await collect({installed:async()=>({version:installed}),clientFactory:()=>({connect:async()=>info,close(){}})});assert.equal(f.result.code,expected);}
 assert.equal((await collect({isConfigured:async()=>false})).result.code,'legacy_features_limited');
});
test('connection and installation errors are reduced to safe codes',async()=>{
 for(const [error,expected]of [['IPC_VERSION_MISMATCH','extension_unverified'],['IPC_TRANSPORT_UNAVAILABLE','transport_removed'],['IPC_BRIDGE_NOT_RUNNING','bridge_not_running'],['IPC_EXTENSION_AMBIGUOUS','extension_ambiguous'],['IPC_RESPONSE_MISMATCH','protocol_changed'],['unexpected_sensitive_code','diagnostic_failed']]){
  const f=await collect({clientFactory:()=>({connect:async()=>{throw Object.assign(Error('private raw detail'),{code:error});},close(){}})});assert.equal(f.result.code,expected);assert.ok(!JSON.stringify(f.result).includes('private'));}
 assert.equal((await collect({installed:async()=>{throw Object.assign(Error('private'),{code:'ENOENT'});}})).result.code,'extension_not_found');
});
test('timeout and stop close a connection and never create a late connection',async()=>{
 let closed=0;const r=await collectDiagnostic({isConfigured:async()=>true,installed:async()=>({version}),clientFactory:()=>({connect:()=>new Promise(()=>{}),close:()=>{closed++;}}),timeoutMs:10});assert.equal(r.code,'diagnostic_timeout');assert.equal(closed,1);
 let release,connections=0;const pending=new Promise(resolve=>{release=resolve;});const q=await collectDiagnostic({isConfigured:()=>pending,clientFactory:()=>{connections++;throw Error('unexpected');},timeoutMs:10});assert.equal(q.code,'diagnostic_timeout');release(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(connections,0);
 const abort=new AbortController();abort.abort();const s=await collectDiagnostic({signal:abort.signal,isConfigured:async()=>true,clientFactory:()=>{connections++;}});assert.equal(s.code,'diagnostic_timeout');assert.equal(connections,0);
});
async function reporterFixture(t,extra={}){
 const root=await mkdtemp(join(tmpdir(),'notex-diagnostic-'));t.after(()=>rm(root,{recursive:true,force:true}));let now=1800000000000,probes=0;const reports=[];
 const options={root,now:()=>now,client:{post:async(p,b)=>{assert.equal(p,'/api/relay/device/diagnostics');reports.push(b);}},probe:async()=>{probes++;return (await collect()).result;},...extra};
 const reporter=new DiagnosticReporter(options);t.after(()=>reporter.stop());
 return {root,reporter,reports,options,get probes(){return probes;},advance:ms=>{now+=ms;},send:async(key,error)=>{assert.equal(reporter.message(key,error),undefined);await reporter.pending;}};
}
test('no startup or idle diagnosis; first message and exactly seven idle days trigger checks',async t=>{
 const f=await reporterFixture(t);assert.equal(DIAGNOSTIC_IDLE_MS,604800000);f.advance(DIAGNOSTIC_IDLE_MS*2);await new Promise(r=>setImmediate(r));assert.equal(f.probes,0);assert.equal(await readJson(join(f.root,'diagnostic-state.json'),null),null);
 await f.send('first');assert.equal(f.probes,1);f.advance(DIAGNOSTIC_IDLE_MS-1);await f.send('second');assert.equal(f.probes,1);
 f.advance(DIAGNOSTIC_IDLE_MS);assert.equal(f.probes,1);await f.send('third');assert.equal(f.probes,2);assert.deepEqual(f.reports.map(r=>r.sequence),[1,2]);
});
test('regular messages reuse the result beyond a week; restart preserves activity and cache',async t=>{
 const f=await reporterFixture(t);await f.send('first');
 for(let n=0;n<4;n++){f.advance(6*86400000);await f.send('regular-'+n);}assert.equal(f.probes,1);
 f.reporter.stop();const restarted=new DiagnosticReporter(f.options);t.after(()=>restarted.stop());f.advance(6*86400000);restarted.message('after-restart');await restarted.pending;assert.equal(f.probes,1);
 f.advance(DIAGNOSTIC_IDLE_MS);restarted.message('after-long-idle');await restarted.pending;assert.equal(f.probes,2);
});
test('delivery retries are not new activity and never trigger idle rechecks',async t=>{
 const f=await reporterFixture(t);await f.send('same-message');const before=await readJson(join(f.root,'diagnostic-state.json'));
 f.advance(DIAGNOSTIC_IDLE_MS+1);await f.send('same-message');assert.equal(f.probes,1);assert.equal((await readJson(join(f.root,'diagnostic-state.json'))).lastMessageAt,before.lastMessageAt);
 await f.send('new-message');assert.equal(f.probes,2);
});
test('message transport failures are reported without probe storms and recover on a later message',async t=>{
 const f=await reporterFixture(t);await f.send('first');await f.send('first',{code:'IPC_RESPONSE_MISMATCH',message:'private detail'});
 assert.equal(f.probes,1);assert.equal(f.reports.at(-1).code,'protocol_changed');assert.ok(!JSON.stringify(f.reports).includes('private'));
 await f.send('first',{code:'IPC_RESPONSE_MISMATCH'});assert.equal(f.reports.length,2);
 f.advance(60000);await f.send('recovery');assert.equal(f.probes,2);assert.equal(f.reports.at(-1).code,'ok');
 f.advance(60000);await f.send('failed-message',{code:'IPC_DISCONNECTED'});assert.equal(f.probes,3);assert.equal(f.reports.at(-1).code,'connection_unavailable');
});
test('slow diagnosis never blocks callers and a concurrent failure supersedes hello success',async t=>{
 let release;const f=await reporterFixture(t,{probe:()=>new Promise(r=>{release=r;})});
 assert.equal(f.reporter.message('first'),undefined);while(!release)await new Promise(r=>setImmediate(r));
 assert.equal(f.reporter.message('first',{code:'IPC_DISCONNECTED'}),undefined);const pending=f.reporter.pending;release((await collect()).result);await pending;
 assert.equal(f.reports.at(-1).code,'connection_unavailable');assert.equal(f.reports.length,2);
});
test('upload failures wait for a later message and sequence survives retries and restart',async t=>{
 let fail=true;const reports=[];const f=await reporterFixture(t,{client:{post:async(p,b)=>{reports.push(b);if(fail)throw Error('offline');}}});
 await f.send('first');f.advance(60000);assert.equal(reports.length,1);fail=false;await f.send('second');assert.deepEqual(reports.map(r=>r.sequence),[1,2]);
 f.reporter.stop();const restarted=new DiagnosticReporter(f.options);t.after(()=>restarted.stop());f.advance(60000);restarted.message('third');await restarted.pending;assert.equal(reports.length,2);
});
test('stop suppresses late publication; invalid cache and counter are preserved',async t=>{
 let release;const f=await reporterFixture(t,{probe:()=>new Promise(r=>{release=r;})});f.reporter.message('first');const pending=f.reporter.pending;while(!release)await new Promise(r=>setImmediate(r));f.reporter.stop();release((await collect()).result);await pending;assert.equal(f.reports.length,0);
 const g=await reporterFixture(t);await atomicJson(join(g.root,'diagnostic-sequence.json'),{version:1,sequence:'bad'});await g.send('first');assert.equal(g.reports.length,0);assert.equal((await readJson(join(g.root,'diagnostic-sequence.json'))).sequence,'bad');
 const h=await reporterFixture(t);await atomicJson(join(h.root,'diagnostic-state.json'),{version:999});await h.send('first');assert.equal(h.probes,0);assert.equal((await readJson(join(h.root,'diagnostic-state.json'))).version,999);
});
test('clock rollback rechecks only when a new message arrives',async t=>{
 const f=await reporterFixture(t);await f.send('first');f.advance(-60000);assert.equal(f.probes,1);await f.send('after-clock-change');assert.equal(f.probes,2);
});
