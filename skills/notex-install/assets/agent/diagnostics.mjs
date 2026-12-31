import {join} from 'node:path';
import {CodexClient} from './vendor/codex-client.mjs';
import {configured,resolveCodex} from './bridge/environment.mjs';
import {bridgeBuild} from './bridge/build.mjs';
import {readJson,atomicJson} from './local.mjs';
import {validVersion,validDiagnostic,DIAGNOSTIC_IDLE_MS} from './diagnostic-protocol.mjs';
const reviewedBridgeVersions=new Set(['26.1201.41126']);
const errors={IPC_VERSION_MISMATCH:'extension_unverified',IPC_TRANSPORT_UNAVAILABLE:'transport_removed',IPC_BRIDGE_NOT_RUNNING:'bridge_not_running',IPC_EXTENSION_AMBIGUOUS:'extension_ambiguous',IPC_EXTENSION_MISMATCH:'extension_mismatch',IPC_RESPONSE_MISMATCH:'protocol_changed',IPC_INVALID_FRAME:'protocol_changed',IPC_COMMANDS_UNAVAILABLE:'bridge_reload_required',IPC_QUESTIONS_UNAVAILABLE:'bridge_reload_required',IPC_CONNECT_TIMEOUT:'connection_unavailable',IPC_DISCONNECTED:'connection_unavailable',IPC_CLOSED:'connection_unavailable',IPC_DIAGNOSTIC_TIMEOUT:'diagnostic_timeout'};
export async function collectDiagnostic({prodexy,clientFactory=()=>new CodexClient(),isConfigured=configured,installed=resolveCodex,build=bridgeBuild,signal,timeoutMs=20000}={}){
 const result={code:'diagnostic_failed',transport:'unknown',extensionVersion:null,runningVersions:[],agentVersion:'diagnostics-1'};
 let client,timer,abort,finished=false;
 const check=()=>{if(finished||signal?.aborted)throw Object.assign(new Error('Diagnostic stopped'),{code:'IPC_DIAGNOSTIC_TIMEOUT'});};
 const stopped=new Promise((_,reject)=>{abort=()=>reject(Object.assign(new Error('Diagnostic stopped'),{code:'IPC_DIAGNOSTIC_TIMEOUT'}));timer=setTimeout(abort,timeoutMs);if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});
 try{return await Promise.race([stopped,(async()=>{
  const bridge=!!prodexy||await isConfigured();check();result.transport=bridge?'bridge':'legacy';
  let installationError;try{const info=await installed();if(!validVersion(info.version))throw Error('Invalid version');result.extensionVersion=info.version;}catch(e){installationError=e.code==='ENOENT'?'extension_not_found':'extension_mismatch';}
  check();
  client=clientFactory();const info=await client.connect();check();
  if(prodexy){
   const report=await client.diagnose();check();
   result.code=installationError??(report.ready?'ok':report.instances?'bridge_reload_required':'bridge_not_running');
   // A Prodexy version must never be reported as an extension version.
   return result;
  }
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
 constructor({root,client,probe=collectDiagnostic,now=Date.now}){
  Object.assign(this,{root,client,probe,now});this.pending=null;this.stopped=false;this.abort=new AbortController();
 }
 // Called only for actual message handling. No startup probe, timers or file watcher.
 // Queue diagnostic work separately so it cannot delay or retry the user's action.
 message(key,error){
  if(this.stopped||typeof key!=='string'||!key.length||key.length>400)return;
  const code=errors[error?.code]??(['IPC_TIMEOUT','IPC_OUTCOME_UNKNOWN'].includes(error?.code)?'connection_unavailable':undefined);
  const task=(this.pending??Promise.resolve()).then(()=>this.handle(key,code)).catch(()=>{});
  this.pending=task;void task.then(()=>{if(this.pending===task)this.pending=null;});
 }
 async cache(){
  if(this.state)return this.state;
  const state=await readJson(join(this.root,'diagnostic-state.json'),{version:1,lastMessageAt:0,checkedAt:0,lastAttemptAt:0,retry:false,recent:[]});
  if(state?.version!==1||!['lastMessageAt','checkedAt','lastAttemptAt'].every(k=>Number.isSafeInteger(state[k])&&state[k]>=0)||typeof state.retry!=='boolean'||!Array.isArray(state.recent)||state.recent.length>256||state.recent.some(x=>typeof x?.key!=='string'||x.key.length>400||!Array.isArray(x.errors)||x.errors.some(c=>typeof c!=='string')))throw Error('Invalid diagnostic cache');
  if(state.report!==undefined&&!validDiagnostic(state.report))throw Error('Invalid cached diagnostic report');
  return this.state=state;
 }
 async save(){await atomicJson(join(this.root,'diagnostic-state.json'),this.state);}
 async handle(key,code){
  if(this.stopped)return;
  const state=await this.cache(),now=this.now();
  if(!Number.isSafeInteger(now)||now<=0)throw Error('Invalid diagnostic clock');
  const seen=state.recent.find(x=>x.key===key);
  // Repeated polls/recovery of the same message are not new user activity.
  if(seen&&(!code||seen.errors.includes(code)))return;
  const idle=!state.lastMessageAt||now<state.lastMessageAt||now-state.lastMessageAt>=DIAGNOSTIC_IDLE_MS;
  if(!seen){state.lastMessageAt=now;state.recent.push({key,errors:code?[code]:[]});state.recent=state.recent.slice(-256);}
  else if(code)seen.errors.push(code);
  const due=!state.checkedAt||idle||Boolean(code)||state.retry;
  if(due)state.retry=true;
  await this.save();
  if(!due||this.stopped)return;
  if(state.lastAttemptAt&&now>=state.lastAttemptAt&&now-state.lastAttemptAt<60000){
   // Surface a real message failure even while expensive probes are throttled.
   if(code&&state.report)await this.publish({...state.report,code});
   return;
  }
  state.lastAttemptAt=now;await this.save();
  let result=await this.probe({signal:this.abort.signal});
  if(this.stopped)return;
  // A successful hello cannot disprove an actual message transport failure.
  if(code&&result.code==='ok')result={...result,code};
  await this.publish(result);
  state.retry=Boolean(code)||['diagnostic_failed','diagnostic_timeout','connection_unavailable','bridge_not_running'].includes(result.code);
  await this.save();
 }
 async publish(result){
  if(this.stopped)return;
  const path=join(this.root,'diagnostic-sequence.json'),counter=await readJson(path,{version:1,sequence:0});
  if(counter?.version!==1||!Number.isSafeInteger(counter.sequence)||counter.sequence<0||counter.sequence>=Number.MAX_SAFE_INTEGER)throw Error('Invalid diagnostic sequence');
  const sequence=counter.sequence+1;await atomicJson(path,{version:1,sequence});
  const report={...result,version:1,sequence};
  await this.client.post('/api/relay/device/diagnostics',report);
  this.state.report=report;this.state.checkedAt=this.now();await this.save();
 }
 stop(){this.stopped=true;this.abort.abort();}
}
