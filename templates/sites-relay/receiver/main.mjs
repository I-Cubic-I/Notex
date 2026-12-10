import { readFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { ReceiverClient } from './client.mjs';
import { Inbox } from './journal.mjs';
import { ReceiverEngine } from './engine.mjs';
import { SocketReceiver } from './socket.mjs';

const directory=resolve(process.env.NOTEX_RECEIVER_DATA_DIR||fileURLToPath(new URL('../.receiver-local/',import.meta.url)));
let inbox,socket,leaseTimer,stopped=false,wake;
const stop=()=>{stopped=true;socket?.stop();wake?.();};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
try {
  if(Number(process.versions.node.split('.')[0])<24)throw new Error('node_24_required');
  const config=JSON.parse((await readFile(join(directory,'config.json'),'utf8')).replace(/^\uFEFF/,''));
  const client=new ReceiverClient({origin:config.origin,token:process.env.NOTEX_RECEIVER_TOKEN,siteAccessToken:process.env.NOTEX_RELAY_SITE_ACCESS_TOKEN});
  inbox=new Inbox(join(directory,'inbox.sqlite'));inbox.bind(`${client.origin}|${config.receiverId}`);
  leaseTimer=setInterval(()=>{try{inbox.renew();}catch{console.error('Receiver lease lost; stopping.');process.exitCode=1;stop();}},10_000);
  const engine=new ReceiverEngine({client,inbox,onQueued:()=>wake?.()});
  socket=new SocketReceiver({appToken:process.env.SLACK_APP_TOKEN,onEnvelope:envelope=>engine.receive(envelope)});
  let heartbeatAt=0,pruneAt=0;
  while(!stopped) {
    try {
      if(Date.now()>=heartbeatAt) {await engine.heartbeat(socket.connected);heartbeatAt=Date.now()+30_000;if(!stopped)socket.start();}
      if(!stopped)await engine.drain({isStopped:()=>stopped});
      if(Date.now()>=pruneAt) {inbox.prune();pruneAt=Date.now()+3600_000;}
    } catch(error) {
      if([401,403,409].includes(error.status)) {console.error('Receiver authorization or transport changed; pending events are preserved.');process.exitCode=1;stop();break;}
      console.warn('Sites unavailable; pending events remain in the local inbox.');
      heartbeatAt=Math.max(heartbeatAt,Date.now()+15_000);
    }
    if(!stopped) {
      const abort=new AbortController();wake=()=>abort.abort();
      await sleep(1000,undefined,{signal:abort.signal}).catch(()=>{});wake=null;
    }
  }
} catch {console.error('Receiver could not start. Check pairing, Node.js 24+, credentials, and the local inbox.');process.exitCode=1;}
finally {stop();clearInterval(leaseTimer);inbox?.close();}
