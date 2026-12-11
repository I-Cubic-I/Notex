import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectDiagnostic,DiagnosticReporter} from '../../../skills/notex-install/assets/agent/diagnostics.mjs';
import {atomicJson,readJson} from '../../../skills/notex-install/assets/agent/local.mjs';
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
test('reporter is nonblocking, throttled, restart-safe and independent of Site failures',async t=>{
 const root=await mkdtemp(join(tmpdir(),'notex-diagnostic-'));t.after(()=>rm(root,{recursive:true,force:true}));let now=1,release;const reports=[];
 const reporter=new DiagnosticReporter({root,now:()=>now,client:{post:async(p,b)=>{assert.equal(p,'/api/relay/device/diagnostics');reports.push(b);}},probe:()=>new Promise(resolve=>{release=resolve;})});
 assert.equal(reporter.kick(),undefined);const first=reporter.pending;reporter.kick();assert.equal(reporter.pending,first);
 while(!release)await new Promise(resolve=>setImmediate(resolve));release((await collect()).result);await first;assert.equal(reports[0].sequence,1);reporter.kick();assert.equal(reporter.pending,null);
 const restart=new DiagnosticReporter({root,now:()=>now,client:{post:async(p,b)=>{reports.push(b);throw Error('Site offline');}},probe:async()=>(await collect()).result});restart.kick();await restart.pending;assert.equal(reports[1].sequence,2);assert.equal((await readJson(join(root,'diagnostic-sequence.json'))).sequence,2);restart.stop();reporter.stop();
});
test('stopped reporter never posts a late result; invalid sequence is preserved',async t=>{
 const root=await mkdtemp(join(tmpdir(),'notex-diagnostic-'));t.after(()=>rm(root,{recursive:true,force:true}));let release,posts=0;const reporter=new DiagnosticReporter({root,client:{post:async()=>{posts++;}},probe:()=>new Promise(resolve=>{release=resolve;})});reporter.kick();const pending=reporter.pending;while(!release)await new Promise(resolve=>setImmediate(resolve));reporter.stop();release((await collect()).result);await pending;assert.equal(posts,0);
 await atomicJson(join(root,'diagnostic-sequence.json'),{version:1,sequence:'bad'});const bad=new DiagnosticReporter({root,client:{post:async()=>{posts++;}},probe:async()=>{throw Error('must not probe');}});bad.kick();await bad.pending;assert.equal(posts,0);assert.equal((await readJson(join(root,'diagnostic-sequence.json'))).sequence,'bad');bad.stop();
});
