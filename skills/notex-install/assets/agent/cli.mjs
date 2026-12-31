import { join } from 'node:path';
import { dataDir, readJson, loadRuntime } from './local.mjs';
import { readConversationStatus } from './vendor/conversation-status.mjs';
import { CodexClient as CodexIpcClient } from './vendor/codex-client.mjs';
import {attachToConversation} from './attachment-files.mjs';
import {collectDiagnostic} from './diagnostics.mjs';
import {openProdexy} from './prodexy.mjs';
import {registerSession,withRegistrations} from './registration.mjs';

async function main() {
  const [command,idArg,...rest]=process.argv.slice(2);
  const prodexy=command==='list'?null:await openProdexy();
  try{return await run(command,idArg,rest,prodexy);}
  finally{prodexy?.close();}
}

async function run(command,idArg,rest,prodexy){
  const clientFactory=prodexy?.clientFactory??(()=>new CodexIpcClient());
  if(command==='doctor') {const ipc=clientFactory();try{const result=await ipc.connect();console.log(`Codex connection available: ${result.version} (${result.transport??'legacy-ipc'}). No prompts sent.`);if(result.transport==='app-server-stdio')console.log(result.capabilities?.includes('questions-v1')?'Question replies: available.':'Question replies: reload the VS Code window after current work finishes.');const diagnostic=await collectDiagnostic({clientFactory:()=>ipc,prodexy});console.log(`Compatibility diagnostic: ${diagnostic.code}. See the Site PC card or the repository diagnostic guide.`);}finally{ipc.close();}return;}
  if(command==='list') {
    const sessions=await readJson(join(dataDir,'sessions.json'),[]);
    if(!idArg) {console.log(`Registered conversations: ${sessions.length}. Supply a conversation ID to inspect its registration.`);return;}
    for(const s of sessions.filter(s=>s.conversationId===idArg))console.log(`${s.mode}${s.pendingGrant?' (repair required)':''} ${s.conversationId} ${s.title}`);
    return;
  }
  if(!['watch','once','mute','off','repair','attach'].includes(command)) throw new Error('Usage: doctor | list | watch/once/mute/off/repair <conversation-id|--current> [title] | attach <conversation-id|--current> <file> [--turn <turn-id>]');
  const conversationId=idArg==='--current'?process.env.CODEX_THREAD_ID:idArg;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(conversationId||'')) throw new Error('Supply the exact local Codex conversation ID.');
  if(command==='attach') {
    const [file,option,turnId,...extra]=rest;
    if(!file||extra.length||(option!==undefined&&(option!=='--turn'||!turnId)))throw new Error('Supply one file and optionally --turn <exact-turn-id>.');
    await attachToConversation(dataDir,{conversationId,path:file,turnId,readStatus:args=>readConversationStatus({...args,clientFactory}),origin:prodexy&&((id,turnId)=>prodexy.ipc.turnOrigin({conversationId:id,turnId}))});
    console.log('Attachment snapshot registered for this turn. It will upload when this turn is notified; delivery is not yet confirmed.');return;
  }
  const {client}=await loadRuntime();
  const register=()=>registerSession({root:dataDir,prodexy,client,readStatus:readConversationStatus,conversationId,command,title:rest.join(' ')});
  await (prodexy?withRegistrations(dataDir,register):register());
  console.log(`Registered ${command}: ${conversationId}. Local registration saved.`);
}
main().catch(error=>{console.error(`${error.code ? `[${error.code}] ` : ''}${error.message}`);process.exitCode=1;});
