import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,writeFile,unlink,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {AppServerRouter,JsonLines} from './router.mjs';
import {bridgeRoot,registrationFile,resolveCodex} from './environment.mjs';
import {FrameDecoder,encodeFrame} from '../vendor/codex-ipc.mjs';
import {bridgeBuild} from './build.mjs';
import {endpointFor,prepareEndpoint} from './endpoint.mjs';
import {privateDirectory} from '../linux/files.mjs';

const args=process.argv.slice(2),position=args.indexOf('app-server');
const isServer=position>=0&&(args[position+1]===undefined||args[position+1].startsWith('-'));
let child,server,instanceFile,router,refreshTimer,stopping=false;
const sockets=new Set();
async function shutdown(code=0) {
  if(stopping)return;stopping=true;clearInterval(refreshTimer);router?.close();
  process.stdin.destroy();
  for(const socket of sockets)socket.destroy();server?.close();
  if(instanceFile)await unlink(instanceFile).catch(()=>{});
  child?.stdin.end();
  if(child&&child.exitCode===null) {
    const timer=setTimeout(()=>child.kill(),3000);timer.unref();
    child.once('exit',()=>clearTimeout(timer));
  }
  process.exitCode=code;
}
try {
  const token=process.env.NOTEX_LOCAL_BRIDGE_TOKEN;
  delete process.env.NOTEX_LOCAL_BRIDGE_TOKEN;
  const codex=await resolveCodex();
  child=spawn(codex.executable,args,{stdio:['pipe','pipe','pipe'],windowsHide:true,env:process.env});
  child.stderr.pipe(process.stderr);
  child.once('error',()=>{console.error('Notex could not start the registered Codex executable.');void shutdown(1);});
  child.once('exit',code=>void shutdown(code??1));
  process.once('SIGINT',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());
  process.stdout.on('error',()=>void shutdown());
  if(!isServer) {
    process.stdin.pipe(child.stdin);child.stdout.pipe(process.stdout);
  } else {
    if(!/^[a-f0-9]{64}$/.test(token??''))throw new Error('Bridge setup is required.');
    const listen=args.indexOf('--listen');
    if(listen>=0&&args[listen+1]!=='stdio://')throw new Error('Only the VS Code stdio transport is supported.');
    const credential=Buffer.from(token,'hex');
    const build=await bridgeBuild();
    const registered=async id=>{
      try {const entries=JSON.parse(await readFile(registrationFile,'utf8'));return Array.isArray(entries)&&entries.some(s=>s.conversationId===id&&['watch','once','mute'].includes(s.mode));}
      catch{return false;}
    };
    router=new AppServerRouter({isRegistered:registered,
      sendBackend:line=>{if(!child.stdin.writable)throw new Error('Codex input closed');if(!child.stdin.write(line))process.stdin.pause();},
      sendFrontend:line=>{if(!process.stdout.write(line))child.stdout.pause();}});
    child.stdin.on('drain',()=>process.stdin.resume());
    process.stdout.on('drain',()=>child.stdout.resume());
    child.stdin.on('error',()=>void shutdown(1));
    const frontend=new JsonLines(line=>router.fromFrontend(line));
    const backend=new JsonLines(line=>router.fromBackend(line));
    process.stdin.on('data',chunk=>{try{frontend.push(chunk);}catch{void shutdown(1);}});
    child.stdout.on('data',chunk=>{try{backend.push(chunk);}catch{void shutdown(1);}});
    process.stdin.once('end',()=>void shutdown());
    const instanceId=randomUUID(),pipe=endpointFor(instanceId);
    await prepareEndpoint(pipe,instanceId);
    const send=(socket,value)=>{if(!socket.destroyed)socket.write(encodeFrame(value,1024*1024));};
    const refresh=async(socket,id)=>{
      if(socket.destroyed||!socket.followed.has(id)||socket.refreshing.has(id))return;
      socket.refreshing.add(id);
      try {const state=await router.status(id);if(socket.followed.has(id))send(socket,{type:'status',conversationId:id,state});}
      catch {if(socket.followed.delete(id))send(socket,{type:'reset',conversationId:id});}
      finally {socket.refreshing.delete(id);}
    };
    server=createServer(socket=>{
      sockets.add(socket);socket.followed=new Set();socket.refreshing=new Set();
      const decoder=new FrameDecoder({maxFrameBytes:1024*1024});let authenticated=false,queued=0,chain=Promise.resolve();
      const authTimer=setTimeout(()=>socket.destroy(),5000);
      socket.on('close',()=>{clearTimeout(authTimer);sockets.delete(socket);socket.followed.clear();});
      socket.on('error',()=>socket.destroy());
      socket.on('data',chunk=>{
        try {for(const message of decoder.push(chunk)) {
          if(++queued>32)throw new Error('Too many pending requests');
          chain=chain.then(async()=>{
            if(socket.destroyed)return;
            if(typeof message.id!=='string'||message.id.length>100||message.type!=='request')throw new Error('Invalid request');
            if(!authenticated) {
              const candidate=message.params?.token;
              if(message.method!=='hello'||!/^[a-f0-9]{64}$/.test(candidate??'')||!timingSafeEqual(credential,Buffer.from(candidate,'hex')))throw new Error('Not authorized');
              authenticated=true;clearTimeout(authTimer);
              send(socket,{type:'response',id:message.id,result:{protocol:1,id:instanceId,version:codex.version,ready:router.initialized,capabilities:['controls-v1','questions-v1'],build}});return;
            }
            const id=message.params?.conversationId;
            try {
              let result;
              if(message.method==='owner')result={owned:await router.owns(id)};
              else if(message.method==='status')result=await router.status(id);
              else if(message.method==='follow') {result=await router.status(id);socket.followed.add(id);}
              else if(message.method==='unfollow') {socket.followed.delete(id);result={ok:true};}
              else if(message.method==='inspect')result=await router.inspect(id,message.params?.kind);
              else if(message.method==='inputs')result=await router.questions.read(id);
              else if(message.method==='answer')result=await router.questions.answer(id,message.params?.request,message.params?.answers);
              else if(message.method==='start')result=await router.start(id,message.params?.text,message.params?.settings);
              else throw Object.assign(new Error('Unsupported local operation'),{code:'IPC_UNSUPPORTED_METHOD'});
              send(socket,{type:'response',id:message.id,result});
            }catch(error){send(socket,{type:'response',id:message.id,error:{code:/^IPC_[A-Z_]+$/.test(error.code??'')?error.code:'IPC_REMOTE_ERROR',outcomeUnknown:error.outcomeUnknown===true}});}
          }).catch(()=>socket.destroy()).finally(()=>queued--);
        }}catch{socket.destroy();}
      });
    });
    server.on('error',()=>{console.error('Notex local bridge listener failed.');void shutdown(1);});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe,resolve);});
    if(process.platform==='linux')await chmod(pipe,0o600);
    const directory=join(bridgeRoot,'instances');
    if(process.platform==='linux')await privateDirectory(directory,{create:true});
    else await mkdir(directory,{recursive:true});
    instanceFile=join(directory,instanceId+'.json');
    await writeFile(instanceFile,JSON.stringify({protocol:1,id:instanceId,pipe,pid:process.pid,version:codex.version}),{flag:'wx',mode:0o600});
    router.on('changed',id=>{for(const socket of sockets)void refresh(socket,id);});
    refreshTimer=setInterval(()=>{for(const socket of sockets)for(const id of socket.followed)void refresh(socket,id);},5000);
  }
}catch {console.error('Notex local bridge could not start. Run bridge setup and check the Codex installation.');await shutdown(1);}
