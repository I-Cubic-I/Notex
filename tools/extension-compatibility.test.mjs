import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {root} from './audit.mjs';
import {inspectInstalledCodex,CodexIpcClient,SUPPORTED_EXTENSION_VERSION} from '../skills/notex-install/assets/agent/vendor/codex-ipc.mjs';
import {AgentEngine} from '../skills/notex-install/assets/agent/engine.mjs';

async function fixture(t,source) {
  const base=join(root,'.test-work');await mkdir(base,{recursive:true});
  const directory=await mkdtemp(join(base,'compatibility-'));
  t.after(async()=>{
    if(!resolve(directory).startsWith(resolve(base)+sep))throw new Error('Unsafe fixture cleanup path');
    await rm(directory,{recursive:true});
  });
  const build=async(version,contents)=>{
    const name=`openai.chatgpt-${version}-win32-x64`,dir=join(directory,name);
    await mkdir(join(dir,'out'),{recursive:true});
    await writeFile(join(dir,'package.json'),JSON.stringify({name:'chatgpt',publisher:'openai',version}));
    if(contents!==undefined)await writeFile(join(dir,'out/extension.js'),contents);
    return {identifier:{id:'openai.chatgpt'},version,relativeLocation:name};
  };
  await build(SUPPORTED_EXTENSION_VERSION,'codex-ipc thread-owner-discovery thread-follower-start-turn');
  const active=await build('26.1201.41126',source);
  await writeFile(join(directory,'extensions.json'),JSON.stringify([active]));
  return {directory,inspect:()=>inspectInstalledCodex({extensionsDir:directory})};
}
test('a removed transport is reported distinctly without falling back to an old extension',async t=>{
  const f=await fixture(t,'registerAppHostSessionForWebview startCodexProcess');
  await assert.rejects(f.inspect(),{code:'IPC_TRANSPORT_UNAVAILABLE',outcomeUnknown:false});
  let opened=false;
  const client=new CodexIpcClient({inspectExtension:f.inspect,socketFactory(){opened=true;throw new Error('must not connect');}});
  await assert.rejects(client.connect(),{code:'IPC_TRANSPORT_UNAVAILABLE'});
  assert.equal(opened,false);
});
test('an unreviewed build retaining the old transport stays blocked as unverified',async t=>{
  const f=await fixture(t,'registerAppHostSessionForWebview startCodexProcess codex-ipc thread-owner-discovery thread-follower-start-turn');
  await assert.rejects(f.inspect(),{code:'IPC_VERSION_MISMATCH'});
});
test('missing source does not pretend to prove that a transport was removed',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.inspect(),{code:'IPC_VERSION_MISMATCH'});
});
test('a pre-dispatch transport failure is definite and is not retried as an uncertain job',async()=>{
  const state={version:1,jobs:{},watches:{}},updates=[];
  let starts=0;
  const engine=new AgentEngine({
    client:{post:async(path,body)=>{updates.push({path,body});return {ok:true};}},
    readState:async()=>state,saveState:async()=>{},
    registrations:async()=>[{id:'session-001',conversationId:'conversation-001',mode:'mute'}],
    readStatus:async()=>({available:true,activity:{working:false}}),
    startTurn:async()=>{starts++;throw Object.assign(new Error('transport unavailable'),{code:'IPC_TRANSPORT_UNAVAILABLE',outcomeUnknown:false});},
    readCompletion:async()=>{throw new Error('No turn should be observed');}
  });
  const snapshot={sessions:[{id:'session-001',conversation_id:'conversation-001',mode:'mute'}],jobs:[{id:'job-0001',session_id:'session-001',state:'claimed',claim_token:'a'.repeat(64),prompt:'test fixture'}]};
  await engine.tick(snapshot);await engine.tick(snapshot);
  assert.equal(state.jobs['job-0001'].phase,'failed');
  assert.equal(starts,1);
  assert.equal(updates.at(-1).body.state,'failed');
  assert.equal(updates.at(-1).body.error,'IPC_TRANSPORT_UNAVAILABLE');
});
