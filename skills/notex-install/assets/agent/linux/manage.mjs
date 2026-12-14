import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {lstat} from 'node:fs/promises';
import {requireLinux,readPrivateJson} from './files.mjs';
import {readCredentials} from './credentials.mjs';
import {defaultInstallRoot} from './install.mjs';
import {pair} from './pair.mjs';
import {setupBridge} from './bridge-setup.mjs';
import {agentState,startAgent,stopAgent,recoverLock} from './process.mjs';

export function argumentsFor(argv) {
  const [action,...rest]=argv,options={};
  const allowed={status:[],start:[],stop:[],recover:[],run:[],doctor:[],connect:['site-url'],bridge:['server-root'],'bridge-disable':['server-root'],list:['conversation-id'],watch:['conversation-id','title'],once:['conversation-id','title'],mute:['conversation-id','title'],off:['conversation-id','title'],attach:['conversation-id','file','turn']};
  if(!Object.hasOwn(allowed,action))throw new Error('Usage: manage.mjs status|connect|bridge|doctor|start|stop|run|recover|list|watch|once|mute|off|attach [options]');
  for(let i=0;i<rest.length;i+=2) {
    const key=rest[i].slice(2),value=rest[i+1];
    if(!rest[i].startsWith('--')||!['install-root',...allowed[action]].includes(key)||!value||value.startsWith('--')||Object.hasOwn(options,key))throw new Error('Invalid or duplicate management option.');
    options[key]=value;
  }
  return {action,options,root:resolve(options['install-root']??defaultInstallRoot())};
}
async function runtimeCommand(root,args,entry='cli.mjs') {
  const child=spawn(process.execPath,[join(root,'agent',entry),...args],{stdio:'inherit',env:process.env});
  await new Promise((resolve,reject)=>{child.once('error',()=>reject(new Error('Could not launch the installed Notex helper.')));child.once('exit',code=>code===0?resolve():reject(new Error('Notex command failed.')));});
}
export async function run(argv) {
  requireLinux();const {action,options,root}=argumentsFor(argv);
  let installed=false;try{installed=(await lstat(join(root,'agent/main.mjs'))).isFile();}catch(error){if(error.code!=='ENOENT')throw error;}
  if(action==='status') {
    let paired=false;try{await readPrivateJson(join(root,'.agent-local/config.json'));await readCredentials(join(root,'.agent-local'));paired=true;}catch{/* Status never prints credential values. */}
    console.log(JSON.stringify({installed,paired,agent:(await agentState(root)).state,installRoot:root}));return;
  }
  if(!installed)throw new Error('Install the Linux work-PC agent first.');
  if(action==='connect') {
    if(!options['site-url'])throw new Error('Supply --site-url with your existing HTTPS Site origin.');
    await pair(root,options['site-url']);console.log('PC paired. Credentials are stored with owner-only Linux permissions. No conversation was registered.');
    console.log(JSON.stringify(await startAgent(root)));return;
  }
  if(action==='bridge'||action==='bridge-disable') {
    const result=await setupBridge(root,{disable:action==='bridge-disable',serverRoot:options['server-root']});
    console.log(JSON.stringify(result));
    if(result.enabled&&!result.pathReady)console.log('Add ~/.local/bin to the SSH login PATH and restart the remote VS Code Server after work finishes.');
    console.log(result.enabled?'On the desktop, set chatgpt.cliExecutable to codex and exclude it from Settings Sync. Reconnect normally, then run doctor.':'Reconnect after work finishes. Pairing and journal retained.');
    return;
  }
  if(action==='doctor'){await runtimeCommand(root,['doctor']);return;}
  if(action==='list'){await runtimeCommand(root,['list',...(options['conversation-id']?[options['conversation-id']]:[])]);return;}
  if(action==='stop'){console.log(JSON.stringify(await stopAgent(root)));return;}
  if(action==='recover'){console.log(JSON.stringify(await recoverLock(root)));return;}
  await readCredentials(join(root,'.agent-local'));
  if(action==='start'){console.log(JSON.stringify(await startAgent(root)));return;}
  if(action==='run'){await runtimeCommand(root,[],'main.mjs');return;}
  const id=options['conversation-id']??process.env.CODEX_THREAD_ID;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(id??''))throw new Error('Supply the exact parent Codex conversation ID.');
  const args=[action,id];
  if(action==='attach') {
    if(!options.file)throw new Error('Attach requires --file.');
    args.push(resolve(options.file));if(options.turn)args.push('--turn',options.turn);
  }else if(options.title)args.push(options.title);
  await runtimeCommand(root,args);
  if(['watch','once'].includes(action))console.log(JSON.stringify(await startAgent(root)));
}
