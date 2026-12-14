import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,chmod,stat,symlink,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep,dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {install} from '../skills/notex-install/assets/agent/linux/install.mjs';
import {privateDirectory,readPrivateJson,writePrivateJson} from '../skills/notex-install/assets/agent/linux/files.mjs';
import {pair} from '../skills/notex-install/assets/agent/linux/pair.mjs';
import {readSecret} from '../skills/notex-install/assets/agent/linux/prompt.mjs';
import {setupBridge} from '../skills/notex-install/assets/agent/linux/bridge-setup.mjs';
import {resolveCodex} from '../skills/notex-install/assets/agent/bridge/environment.mjs';
import {agentState,processIdentity,stopAgent,recoverLock} from '../skills/notex-install/assets/agent/linux/process.mjs';
import {prepareRemoteWindow} from '../skills/notex-install/scripts/remote-window.mjs';
import {BridgeClient} from '../skills/notex-install/assets/agent/bridge/client.mjs';
import {discoverInstances} from '../skills/notex-install/assets/agent/bridge/environment.mjs';

const linux={skip:process.platform!=='linux'},skill=fileURLToPath(new URL('../skills/notex-install/',import.meta.url));
async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'notex-linux-'));
  t.after(async()=>{if(!resolve(directory).startsWith(resolve(tmpdir())+sep))throw new Error('Unsafe fixture cleanup.');await rm(directory,{recursive:true,force:true});});
  return directory;
}
async function extension(root,{arch='x64',version='26.1201.41126'}={}) {
  const extensions=join(root,'extensions'),name=`openai.chatgpt-${version}-linux-${arch}`,folder=join(extensions,name),bin=join(folder,'bin',arch==='x64'?'linux-x86_64':'linux-aarch64');
  await mkdir(bin,{recursive:true});
  await writeFile(join(folder,'package.json'),JSON.stringify({name:'chatgpt',publisher:'openai',version}));
  await writeFile(join(bin,'codex'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  await writeFile(join(extensions,'extensions.json'),JSON.stringify([{identifier:{id:'openai.chatgpt'},relativeLocation:name,version}]));
  return {extensions,bin};
}

test('Linux installs the checked runtime and all three skills; repeat preserves pairing and refuses changed files',linux,async t=>{
  const base=await fixture(t),root=join(base,'runtime'),skillsRoot=join(base,'skills');
  const options={installRoot:root,registerSkills:true,skillsRoot};
  assert.equal((await install(skill,options)).reused,false);
  for(const name of ['notex-install','notex','notex-connect'])assert.ok((await readFile(join(skillsRoot,name,'SKILL.md'),'utf8')).startsWith('---'));
  await privateDirectory(join(root,'.agent-local'),{create:true});
  await writePrivateJson(join(root,'.agent-local/journal.json'),{preserve:true},{exclusive:true});
  assert.equal((await install(skill,options)).reused,true);
  assert.deepEqual(await readPrivateJson(join(root,'.agent-local/journal.json')),{preserve:true});
  await writeFile(join(root,'agent/main.mjs'),'existing different runtime');
  await assert.rejects(install(skill,options),/reviewed update/);
  assert.equal(await readFile(join(root,'agent/main.mjs'),'utf8'),'existing different runtime');
});
test('a conflicting skill is detected before installing the runtime',linux,async t=>{
  const base=await fixture(t),root=join(base,'runtime'),skillsRoot=join(base,'skills');
  await mkdir(join(skillsRoot,'notex'),{recursive:true});await writeFile(join(skillsRoot,'notex/SKILL.md'),'existing skill');
  await assert.rejects(install(skill,{installRoot:root,registerSkills:true,skillsRoot}),/reviewed update/);
  await assert.rejects(lstat(join(root,'agent')),{code:'ENOENT'});
});
test('private Linux state rejects shared permissions and symlinks without repairing them',linux,async t=>{
  const root=await fixture(t),path=join(root,'secrets.json');
  await writePrivateJson(path,{credential:'fixture'},{exclusive:true});
  assert.equal((await stat(path)).mode&0o777,0o600);
  await chmod(path,0o644);await assert.rejects(readPrivateJson(path),/only to this user/);
  assert.equal((await stat(path)).mode&0o777,0o644);
  await symlink(root,join(root,'linked'));await assert.rejects(privateDirectory(join(root,'linked')),/Linked/);
  await chmod(path,0o600);await writeFile(path,'malformed-private-token-value');
  await assert.rejects(readPrivateJson(path),error=>!error.message.includes('private-token-value'));
});
test('pairing persists one device with private permissions and never accepts another code over existing state',linux,async t=>{
  const root=await fixture(t),code=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');let requests=0;
  const values=[code,'fixture-site-token'];
  const options={prompt:async()=>values.shift(),clientFactory:()=>({post:async(path,body)=>{requests++;assert.equal(path,'/api/relay/device/enroll');assert.equal(body.code,code);return {id:'device-fixture-001',token};}})};
  assert.deepEqual(await pair(root,'https://relay.example.test',options),{paired:true});
  const state=join(root,'.agent-local'),credentials=await readPrivateJson(join(state,'secrets.json'));
  assert.equal(credentials.deviceToken,token);assert.equal(credentials.siteAccessToken,'fixture-site-token');
  assert.equal((await stat(state)).mode&0o777,0o700);assert.equal((await stat(join(state,'secrets.json'))).mode&0o777,0o600);
  assert.equal((await readPrivateJson(join(state,'config.json'))).origin,'https://relay.example.test');
  await assert.rejects(pair(root,'https://relay.example.test',options),/Existing pairing/);assert.equal(requests,1);
});
test('uncertain enrollment keeps a marker and never echoes an upstream secret or retries',linux,async t=>{
  const root=await fixture(t),values=[randomBytes(32).toString('hex'),'fixture-secret-value'];let requests=0;
  const options={prompt:async()=>values.shift(),clientFactory:()=>({post:async()=>{requests++;throw new Error('fixture-secret-value');}})};
  await assert.rejects(pair(root,'https://relay.example.test',options),error=>error.message.includes('not confirmed')&&!error.message.includes('fixture-secret-value'));
  assert.equal((await readPrivateJson(join(root,'.agent-local/enrollment.json'))).version,1);
  await assert.rejects(pair(root,'https://relay.example.test',options),/partial enrollment/);assert.equal(requests,1);
});
test('credential input requires a terminal, hides characters and restores raw mode on cancellation',async()=>{
  assert.throws(()=>readSecret('Token',{input:new PassThrough(),output:new PassThrough()}),/interactive SSH terminal/);
  const input=new PassThrough(),output=new PassThrough();input.isTTY=output.isTTY=true;input.isRaw=false;input.setRawMode=value=>{input.isRaw=value;};let text='';output.on('data',chunk=>{text+=chunk;});
  const pending=readSecret('Token',{input,output});input.write('hidden-value\r');assert.equal(await pending,'hidden-value');assert.equal(text,'Token: \n');assert.equal(input.isRaw,false);
  const cancelled=readSecret('Token',{input,output});input.write(Buffer.from([3]));await assert.rejects(cancelled,/cancelled/);assert.equal(input.isRaw,false);
});
test('Linux bridge prepares an authenticated launcher without writing ineffective Remote Machine settings',linux,async t=>{
  const root=await fixture(t),remote=join(root,'server'),runtime=join(root,'runtime');await extension(remote);
  await mkdir(join(remote,'data/Machine'),{recursive:true});const original='{"unrelated":true,"chatgpt.cliExecutable":"custom-remote-value"}';
  await writeFile(join(remote,'data/Machine/settings.json'),original);
  const commandDir=join(root,'bin'),options={serverRoot:remote,commandDir,searchPath:commandDir};
  const result=await setupBridge(runtime,options);assert.equal(result.desktopSetupRequired,true);
  assert.equal(result.pathReady,true);assert.equal(result.launcher,join(commandDir,'codex'));
  assert.equal(await readFile(join(remote,'data/Machine/settings.json'),'utf8'),original);
  const config=await readPrivateJson(join(runtime,'.bridge-local/config.json'));assert.match(config.token,/^[a-f0-9]{64}$/);assert.equal(config.enabled,true);
  const launcher=await readFile(result.launcher,'utf8');assert.ok(launcher.includes('"$@"'));assert.ok(!launcher.includes(config.token));assert.equal((await stat(result.launcher)).mode&0o777,0o700);
  await setupBridge(runtime,options);assert.equal((await readPrivateJson(join(runtime,'.bridge-local/config.json'))).token,config.token);
  await setupBridge(runtime,{...options,disable:true});assert.equal((await readPrivateJson(join(runtime,'.bridge-local/config.json'))).enabled,false);
  await assert.rejects(lstat(result.launcher),{code:'ENOENT'});
  await writeFile(result.launcher,'user command',{mode:0o700});
  await assert.rejects(setupBridge(runtime,options),/different codex/);
  await assert.rejects(setupBridge(runtime,{...options,commandDir:join(root,'elsewhere')}),/different codex/);
  assert.equal(await readFile(result.launcher,'utf8'),'user command');
});
test('Linux extension discovery rejects wrong architectures and ambiguous active installations',linux,async t=>{
  const root=await fixture(t),{extensions}=await extension(root);
  assert.ok((await resolveCodex(extensions)).executable.endsWith('/linux-x86_64/codex'));
  await assert.rejects(resolveCodex(extensions,{platform:'linux',arch:'arm64'}),/architecture/);
  const entry=JSON.parse(await readFile(join(extensions,'extensions.json'),'utf8'))[0];await writeFile(join(extensions,'extensions.json'),JSON.stringify([entry,entry]));
  await assert.rejects(resolveCodex(extensions),/identify/);
});
test('desktop uses its normal user settings and preserves unrelated exclusions',async t=>{
  const base=await fixture(t),settingsPath=join(base,'User','settings.json');
  await mkdir(dirname(settingsPath));await writeFile(settingsPath,JSON.stringify({'settingsSync.ignoredSettings':['editor.fontSize'],other:1}));
  assert.equal((await prepareRemoteWindow({settingsPath})).changed,true);
  const settings=JSON.parse(await readFile(settingsPath,'utf8'));
  assert.deepEqual(settings,{'chatgpt.cliExecutable':'codex','settingsSync.ignoredSettings':['editor.fontSize'],other:1});
  assert.equal((await prepareRemoteWindow({settingsPath})).changed,false);
  await writeFile(settingsPath,'{}');
  await prepareRemoteWindow({settingsPath});
  assert.deepEqual(JSON.parse(await readFile(settingsPath,'utf8')),{'chatgpt.cliExecutable':'codex'});
  await writeFile(settingsPath,'{"chatgpt.cliExecutable":"custom.exe"}');
  await assert.rejects(prepareRemoteWindow({settingsPath}),/custom Codex/);
  assert.equal(await readFile(settingsPath,'utf8'),'{"chatgpt.cliExecutable":"custom.exe"}');
});
test('Linux management refuses unrelated processes and stops only its verified agent',linux,async t=>{
  const root=await fixture(t),state=join(root,'.agent-local');await privateDirectory(state,{create:true});await mkdir(join(root,'agent'));
  await writePrivateJson(join(state,'config.json'),{deviceId:'device-test-001'});
  const main=join(root,'agent/main.mjs');
  await writeFile(main,"import {unlinkSync} from 'node:fs';\nprocess.on('SIGTERM',()=>{unlinkSync(new URL('../.agent-local/agent.lock',import.meta.url));process.exit(0);});\nsetInterval(()=>{},1000);\n");
  const child=spawn(process.execPath,[main],{stdio:'ignore'});t.after(()=>{if(child.exitCode===null)child.kill();});
  await delay(100);const identity=await processIdentity(child.pid);
  await writePrivateJson(join(state,'agent.lock'),{pid:child.pid,deviceId:'device-test-001',linuxProcess:{...identity,start:'0'}});
  assert.equal((await agentState(root)).state,'unverified_lock');await assert.rejects(stopAgent(root),/unverified process/);assert.equal(child.exitCode,null);
  await writePrivateJson(join(state,'agent.lock'),{pid:child.pid,deviceId:'device-test-001',linuxProcess:identity});
  assert.equal((await agentState(root)).state,'running');assert.equal((await stopAgent(root)).state,'stopped');
  await writePrivateJson(join(state,'agent.lock'),{pid:child.pid,deviceId:'device-test-001',linuxProcess:identity});
  await delay(50);assert.equal((await agentState(root)).state,'stale_lock');await recoverLock(root);
  assert.equal((await agentState(root)).state,'stopped');
});

test('installed Linux launcher connects through stdio and an authenticated Unix socket to the original fixture conversation',linux,async t=>{
  const base=await fixture(t),root=join(base,'runtime'),server=join(base,'server');
  await install(skill,{installRoot:root});const {bin}=await extension(server);
  const fake=`#!/usr/bin/env node
import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});
for await(const line of lines) {
 const request=JSON.parse(line);let result;
 if(request.method==='initialize')result={userAgent:'fixture'};
 if(request.method==='thread/loaded/list')result={data:['conversation-fixture-001']};
 if(request.method==='thread/read')result={thread:{id:'conversation-fixture-001',status:{type:'idle',activeFlags:[]},turns:[]}};
 if(request.method==='thread/turns/list')result={data:[]};
 if(request.method==='turn/start') {
  if(request.params.threadId!=='conversation-fixture-001')throw Error('Wrong conversation');
  result={turn:{id:'turn-fixture-001'}};
 }
 if(request.method==='thread/start'||request.method==='thread/resume'||request.method==='thread/fork')throw Error('Must use the loaded conversation');
 if(result)process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
}
`;
  await writeFile(join(bin,'codex'),fake);await chmod(join(bin,'codex'),0o700);
  const commandDir=join(base,'bin');
  const setup=await setupBridge(root,{serverRoot:server,commandDir,searchPath:commandDir}),state=join(root,'.agent-local');await privateDirectory(state,{create:true});
  await writePrivateJson(join(state,'sessions.json'),[{conversationId:'conversation-fixture-001',mode:'watch'}]);
  assert.equal(setup.command,'codex');
  const child=spawn(setup.command,['app-server'],{env:{...process.env,CODEX_INTERNAL_ORIGINATOR_OVERRIDE:'codex_vscode',PATH:commandDir+':'+process.env.PATH},stdio:['pipe','pipe','pipe']});let errors='';child.stderr.on('data',chunk=>{errors+=chunk;});
  const exited=new Promise(resolve=>child.once('exit',resolve));t.after(async()=>{child.stdin.end();await Promise.race([exited,delay(1500).then(()=>{if(child.exitCode===null)child.kill();})]);});
  const initialization=new Promise((resolve,reject)=>{
    let text='';const timer=setTimeout(()=>reject(new Error('Fixture initialization failed: '+errors)),5000);
    child.stdout.on('data',chunk=>{text+=chunk;if(text.includes('"editor-fixture"')){clearTimeout(timer);resolve();}});
  });
  child.stdin.write(JSON.stringify({id:'editor-fixture',method:'initialize',params:{clientInfo:{name:'fixture'}}})+'\n');await initialization;
  const bridge=join(root,'.bridge-local');
  for(let i=0;i<20&&(await discoverInstances(bridge)).length===0;i++)await delay(50);
  const client=new BridgeClient({root:bridge});t.after(()=>client.close());
  assert.equal((await client.connect()).transport,'app-server-stdio');
  assert.equal((await client.discoverOwner({conversationId:'conversation-fixture-001'})).conversationId,'conversation-fixture-001');
  assert.equal((await client.startTurn({conversationId:'conversation-fixture-001',text:'fixture-only request'})).result.turn.id,'turn-fixture-001');
  client.close();child.stdin.end();await exited;
  assert.equal((await discoverInstances(bridge)).length,0);
});
