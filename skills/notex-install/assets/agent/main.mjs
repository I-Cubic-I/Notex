import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir, readJson, atomicJson, loadRuntime } from './local.mjs';
import { AgentEngine,pendingCompletions } from './engine.mjs';
import { AdaptivePolling, localActivity, waitForNextPoll } from './polling.mjs';
import { CodexClient as CodexIpcClient } from './vendor/codex-client.mjs';
import { CompletionReader } from './vendor/completion-reader.mjs';
import { ActivityMonitor } from './vendor/activity-monitor.mjs';
import { readConversationStatus } from './vendor/conversation-status.mjs';
import {ControlEngine} from './controls.mjs';
import {ActivityReporter} from './activity.mjs';
import {syncSessionModes} from './session-sync.mjs';
import {QuestionAgent} from './questions.mjs';
import {AttachmentSender} from './attachments.mjs';
import {DiagnosticReporter,collectDiagnostic} from './diagnostics.mjs';
import {openProdexy,deliveryPolicy} from './prodexy.mjs';
import {withRegistrations} from './registration.mjs';
import {processIdentity} from './linux/process.mjs';

async function main() {
  const {config,client}=await loadRuntime();
  const statePath=join(dataDir,'journal.json');
  const initial=await readJson(statePath);
  if(initial?.deviceId!==config.deviceId) throw new Error('Journal and device do not match. Re-pair this PC.');
  const lockPath=join(dataDir,'agent.lock');
  const lock=await open(lockPath,'wx',0o600);
  await lock.writeFile(JSON.stringify({pid:process.pid,deviceId:config.deviceId,processStartedAt:Date.now()-Math.round(process.uptime()*1000),...(process.platform==='linux'?{linuxProcess:await processIdentity(process.pid)}:{})})); await lock.close();
  let stopped=false; const abort=new AbortController();
  let prodexy;
  try{prodexy=await openProdexy();}
  catch(error){await unlink(lockPath);throw error;}
  const clientFactory=prodexy?.clientFactory??(()=>new CodexIpcClient());
  const monitor=new ActivityMonitor({clientFactory});
  const readStatus=id=>readConversationStatus({id,clientFactory});
  const sessionsRoot=process.env.CODEX_HOME?join(process.env.CODEX_HOME,'sessions'):undefined;
  const reader=new CompletionReader(sessionsRoot?{sessionsRoot}:{});
  const sessions=()=>readJson(join(dataDir,'sessions.json'),[]);
  const registrations=async()=>(await sessions()).filter(s=>!s.pendingGrant);
  const syncMonitor=async()=>monitor.sync((await registrations()).filter(s=>s.mode!=='off').map(s=>({
    id:s.conversationId,hostId:'local',
    ...(prodexy?{registrationKey:s.registrationKey,watch:['watch','once'].includes(s.mode)}:{})
  })));
  const policy=prodexy?deliveryPolicy(prodexy.ipc,registrations,()=>readJson(statePath)):undefined;
  const outcome=prodexy?(args=>prodexy.ipc.outcome(args)):undefined;
  const attachments=new AttachmentSender({policy,root:dataDir,client,registrations});
  const diagnostics=new DiagnosticReporter({probe:options=>collectDiagnostic({...options,prodexy,clientFactory}),root:dataDir,client});
  const onMessage=(key,error)=>diagnostics.message(key,error);
  const controls=new ControlEngine({policy,client,registrations,onMessage,readState:()=>readJson(statePath),saveState:s=>atomicJson(statePath,s),readProgress:request=>reader.readProgress(request),
    inspect:async request=>{const ipc=clientFactory();try{return await ipc.inspectConversation(request);}finally{ipc.close();}}});
  const polling=new AdaptivePolling();
  const inputs=method=>async request=>{const ipc=clientFactory();try{return await ipc[method](request);}finally{ipc.close();}};
  const questions=new QuestionAgent({policy,outcome,client,registrations,onMessage,readState:()=>readJson(statePath),saveState:s=>atomicJson(statePath,s),readInputs:inputs('readUserInputs'),submit:inputs('submitUserInput')});
  const activity=new ActivityReporter({policy,client,registrations,readState:()=>readJson(statePath),saveState:s=>atomicJson(statePath,s),current:id=>monitor.current(id),readProgress:request=>reader.readProgress(request),enabled:config.enableActivityStatus!==false});
  const observeLocal=async()=>localActivity(await registrations(),id=>monitor.current(id));
  const engine=new AgentEngine({policy,outcome,client,registrations,onMessage,sendCompletion:r=>attachments.send(r),isStopped:()=>stopped,readState:()=>readJson(statePath),saveState:s=>atomicJson(statePath,s),
    startTurn:async request=>{const settings=(await readJson(statePath)).modelOverrides?.[request.conversationId];const ipc=clientFactory();try{return await ipc.startTurn({...request,...(settings?{settings}:{})});}finally{ipc.close();}},
    readCompletion:request=>reader.read(request),readStatus,
    observeStatus:async (id,key)=>{const activity=monitor.current(id);return {
      available:activity.known,activity,completedTurns:monitor.completedTurns(id,key)
    };}});
  const stop=()=>{stopped=true;abort.abort();monitor.stop();diagnostics.stop();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try {
    console.log('Notex Relay PC agent running. Local sessions execute on this PC.');
    while(!stopped) {
      let wait=10_000;
      let readActivity;
      try {
        await syncMonitor();
        const pending=prodexy?pendingCompletions(await readJson(statePath)):[];
        const snapshot=await client.post('/api/relay/device/poll',{controlsVersion:2,questionsVersion:1,localReconnect:!!prodexy,...(pending.length?{pendingCompletions:pending}:{})});
        const sync=()=>syncSessionModes(snapshot,{registrations:sessions,prodexy,saveRegistrations:s=>atomicJson(join(dataDir,'sessions.json'),s),readStatus});
        await (prodexy?withRegistrations(dataDir,sync):sync());
        if(prodexy)await syncMonitor();
        await controls.tick(snapshot.controls);
        // Publish questions before a completion discovered in the same cycle.
        const questionState=await questions.tick(snapshot).catch(()=>{console.error('Question sync delayed; existing work remains enabled.');return {};});
        const result=await engine.tick(snapshot);
        // A transient Slack indicator must never prevent completion recovery.
        await activity.tick(snapshot).catch(()=>console.error('Activity display update delayed; completion delivery remains enabled.'));
        const observed=await observeLocal();
        wait=polling.interval({active:result?.active || questionState.active || snapshot.hasPendingDeliveries || observed.working,serverMinimumMs:snapshot.pollAfterMs});
        readActivity=async()=>{const next=await observeLocal();return monitor.hasCompletions() || next.working || next.signature!==observed.signature;};
      } catch(error) {
        if(error.status===401) throw new Error('Device access was revoked or credentials are invalid.');
        polling.touch();
        console.error('Relay cycle paused; local journal retained. Check the dashboard and PC connection.'); wait=30_000;
      }
      if(!stopped) {
        try {
          if(await waitForNextPoll({milliseconds:wait,signal:abort.signal,readActivity})) polling.touch();
        } catch {
          polling.touch();
          console.error('Local activity check failed; retrying in 30 seconds.');
          await waitForNextPoll({milliseconds:30_000,signal:abort.signal});
        }
      }
    }
  } finally { diagnostics.stop();monitor.stop();prodexy?.close();await unlink(lockPath); }
}
main().catch(error=>{console.error(error.code==='EEXIST'?'An agent lock already exists. Check the recorded process before recovery.':error.message);process.exitCode=1;});
