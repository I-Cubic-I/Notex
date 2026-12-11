import { join } from 'node:path';
import { dataDir, readJson, atomicJson, loadRuntime } from './local.mjs';
import { readConversationStatus } from './vendor/conversation-status.mjs';
import { CodexClient as CodexIpcClient } from './vendor/codex-client.mjs';
import {attachToConversation} from './attachment-files.mjs';
import {collectDiagnostic} from './diagnostics.mjs';

async function main() {
  const [command,idArg,...rest]=process.argv.slice(2);
  if(command==='doctor') {const ipc=new CodexIpcClient();try{const result=await ipc.connect();console.log(`Codex connection available: ${result.version} (${result.transport??'legacy-ipc'}). No prompts sent.`);if(result.transport==='app-server-stdio')console.log(result.capabilities?.includes('questions-v1')?'Question replies: available.':'Question replies: reload the VS Code window after current work finishes.');const diagnostic=await collectDiagnostic({clientFactory:()=>ipc});console.log(`Compatibility diagnostic: ${diagnostic.code}. See the Site PC card or the repository diagnostic guide.`);}finally{ipc.close();}return;}
  if(command==='list') {
    const sessions=await readJson(join(dataDir,'sessions.json'),[]);
    if(!idArg) {console.log(`Registered conversations: ${sessions.length}. Supply a conversation ID to inspect its registration.`);return;}
    for(const s of sessions.filter(s=>s.conversationId===idArg))console.log(`${s.mode} ${s.conversationId} ${s.title}`);
    return;
  }
  if(!['watch','once','mute','off','attach'].includes(command)) throw new Error('Usage: doctor | list | watch/once/mute/off <conversation-id|--current> [title] | attach <conversation-id|--current> <file> [--turn <turn-id>]');
  const conversationId=idArg==='--current'?process.env.CODEX_THREAD_ID:idArg;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(conversationId||'')) throw new Error('Supply the exact local Codex conversation ID.');
  if(command==='attach') {
    const [file,option,turnId,...extra]=rest;
    if(!file||extra.length||(option!==undefined&&(option!=='--turn'||!turnId)))throw new Error('Supply one file and optionally --turn <exact-turn-id>.');
    await attachToConversation(dataDir,{conversationId,path:file,turnId,readStatus:readConversationStatus});
    console.log('Attachment snapshot registered for this turn. It will upload when this turn is notified; delivery is not yet confirmed.');return;
  }
  const {client}=await loadRuntime();
  const path=join(dataDir,'sessions.json'),sessions=await readJson(path,[]);
  const old=sessions.find(s=>s.conversationId===conversationId);
  const title=rest.join(' ')||old?.title||conversationId.slice(0,8);
  let pinnedTurnId;
  if(['once','watch'].includes(command)) {
    const status=await readConversationStatus({id:conversationId});
    if(!status.available) throw new Error('Open the original Codex conversation and run doctor before registering.');
    if(status.activity.working) pinnedTurnId=status.activity.turnId;
  }
  const session=await client.post('/api/relay/device/sessions',{conversationId,title,mode:command,...(pinnedTurnId?{pinnedTurnId}:{})});
  const value={id:session.id,conversationId,title,mode:command,...(session.registrationKey?{registrationKey:session.registrationKey}:{}),...(Number.isSafeInteger(session.modeRevision)?{modeRevision:session.modeRevision}:{}),...(pinnedTurnId?{pinnedTurnId}:{})};
  await atomicJson(path,[...sessions.filter(s=>s.conversationId!==conversationId),value]);
  console.log(`Registered ${command}: ${conversationId}. The existing Notex subscription is unchanged.`);
}
main().catch(error=>{console.error(`${error.code ? `[${error.code}] ` : ''}${error.message}`);process.exitCode=1;});
