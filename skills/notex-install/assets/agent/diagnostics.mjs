import {join} from 'node:path';
import {CodexClient} from './vendor/codex-client.mjs';
import {configured,resolveCodex} from './bridge/environment.mjs';
import {bridgeBuild} from './bridge/build.mjs';
import {readJson,atomicJson} from './local.mjs';
import {validVersion} from './diagnostic-protocol.mjs';
const reviewedBridgeVersions=new Set(['26.1201.41126']);
const errors={IPC_VERSION_MISMATCH:'extension_unverified',IPC_TRANSPORT_UNAVAILABLE:'transport_removed',IPC_BRIDGE_NOT_RUNNING:'bridge_not_running',IPC_EXTENSION_AMBIGUOUS:'extension_ambiguous',IPC_EXTENSION_MISMATCH:'extension_mismatch',IPC_RESPONSE_MISMATCH:'protocol_changed',IPC_INVALID_FRAME:'protocol_changed',IPC_COMMANDS_UNAVAILABLE:'bridge_reload_required',IPC_QUESTIONS_UNAVAILABLE:'bridge_reload_required',IPC_CONNECT_TIMEOUT:'connection_unavailable',IPC_DISCONNECTED:'connection_unavailable',IPC_CLOSED:'connection_unavailable',IPC_DIAGNOSTIC_TIMEOUT:'diagnostic_timeout'};
export async function collectDiagnostic({clientFactory=()=>new CodexClient(),isConfigured=configured,installed=resolveCodex,build=bridgeBuild,signal,timeoutMs=20000}={}){
 const result={code:'diagnostic_failed',transport:'unknown',extensionVersion:null,runningVersions:[],agentVersion:'diagnostics-1'};
 let client,timer,abort,finished=false;
 const check=()=>{if(finished||signal?.aborted)throw Object.assign(new Error('Diagnostic stopped'),{code:'IPC_DIAGNOSTIC_TIMEOUT'});};
 const stopped=new Promise((_,reject)=>{abort=()=>reject(Object.assign(new Error('Diagnostic stopped'),{code:'IPC_DIAGNOSTIC_TIMEOUT'}));timer=setTimeout(abort,timeoutMs);if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});
 try{return await Promise.race([stopped,(async()=>{
  const bridge=await isConfigured();check();result.transport=bridge?'bridge':'legacy';
  let installationError;try{const info=await installed();if(!validVersion(info.version))throw Error('Invalid version');result.extensionVersion=info.version;}catch(e){installationError=e.code==='ENOENT'?'extension_not_found':'extension_mismatch';}
  check();
  client=clientFactory();const info=await client.connect();check();
  const versions=info.runningVersions??[info.version];result.runningVersions=[...new Set(versions.filter(validVersion))].slice(0,8);
  if(installationError)result.code=installationError;
  else if(bridge){
   const expected=await build();check();
   const staleBuild=!Array.isArray(info.builds)||!info.builds.length||info.builds.some(b=>b!==expected);
   const staleVersion=!result.runningVersions.length||result.runningVersions.some(v=>v!==result.extensionVersion);
   const missing=['controls-v1','questions-v1'].some(c=>!info.capabilities?.includes(c));
   result.code=staleBuild||staleVersion||missing?'bridge_reload_required':reviewedBridgeVersions.has(result.extensionVersion)?'ok':'extension_unverified';
  }else result.code='legacy_features_limited';
  return result;
 })()]);}catch(e){result.code=errors[e.code]??(e.code==='ENOENT'?'extension_not_found':'diagnostic_failed');return {...result};}
 finally{finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);client?.close();}
}
export class DiagnosticReporter {
 constructor({root,client,probe=collectDiagnostic,now=()=>performance.now()}){Object.assign(this,{root,client,probe,now});this.next=0;this.pending=null;this.stopped=false;this.abort=new AbortController();}
 kick(){
  if(this.stopped||this.pending||this.now()<this.next)return;
  this.next=this.now()+60000;
  this.pending=this.run().catch(()=>{}).finally(()=>{this.pending=null;});
 }
 start(){if(this.timer||this.stopped)return;this.kick();this.timer=setInterval(()=>this.kick(),10000);this.timer.unref?.();}
 async run(){
  const path=join(this.root,'diagnostic-sequence.json'),state=await readJson(path,{version:1,sequence:0});
  if(state?.version!==1||!Number.isSafeInteger(state.sequence)||state.sequence<0||state.sequence>=Number.MAX_SAFE_INTEGER)throw Error('Invalid diagnostic sequence');
  const sequence=state.sequence+1;await atomicJson(path,{version:1,sequence});
  const result=await this.probe({signal:this.abort.signal});
  if(!this.stopped)await this.client.post('/api/relay/device/diagnostics',{version:1,sequence,...result});
 }
 stop(){this.stopped=true;clearInterval(this.timer);this.abort.abort();}
}
