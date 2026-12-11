import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {randomUUID,randomBytes} from 'node:crypto';
import {BridgeClient} from '../skills/notex-install/assets/agent/bridge/client.mjs';
import {FrameDecoder,encodeFrame} from '../skills/notex-install/assets/agent/vendor/codex-ipc.mjs';
import {readConversationStatus} from '../skills/notex-install/assets/agent/vendor/conversation-status.mjs';
import {endpointFor,prepareEndpoint} from '../skills/notex-install/assets/agent/bridge/endpoint.mjs';
import {chmod} from 'node:fs/promises';

const windows={skip:!['win32','linux'].includes(process.platform)};
const state={id:'conversation-001',turns:[{turnId:'turn-current-001',status:'inProgress'}],threadRuntimeStatus:{type:'active'},latestModel:'test-model'};
async function endpoint(t,{owned=true,intercept,capabilities=[]}={}) {
  const id=randomUUID(),token=randomBytes(32).toString('hex'),pipe=endpointFor(id);
  await prepareEndpoint(pipe,id);
  const calls=[],sockets=new Set();
  const server=createServer(socket=>{
    sockets.add(socket);socket.on('error',()=>socket.destroy());socket.on('close',()=>sockets.delete(socket));
    const decoder=new FrameDecoder();let authorized=false;
    socket.on('data',chunk=>{for(const message of decoder.push(chunk))void (async()=>{
      calls.push(message.method);
      if(!authorized){if(message.method!=='hello'||message.params?.token!==token){socket.destroy();return;}authorized=true;}
      if(await intercept?.(message,socket))return;
      let result;
      if(message.method==='hello')result={protocol:1,id,ready:true,version:'test',capabilities};
      else if(message.method==='owner')result={owned};
      else if(message.method==='follow')result=state;
      else if(message.method==='inspect')result={state,models:[]};
      else if(message.method==='unfollow')result={ok:true};
      else if(message.method==='start')result={turn:{id:'turn-started-001'}};
      socket.write(encodeFrame({type:'response',id:message.id,result}));
    })().catch(()=>socket.destroy());});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe,resolve);});
  if(process.platform==='linux')await chmod(pipe,0o600);
  t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));});
  return {instance:{id,pipe,version:'test'},token,calls};
}
function clientFor(t,endpoints,token=endpoints[0].token) {
  const client=new BridgeClient({instances:async()=>endpoints.map(e=>e.instance),token:async()=>token});
  t.after(()=>client.close());return client;
}
test('local socket authentication rejects a different credential before metadata or turns',windows,async t=>{
  const e=await endpoint(t),client=clientFor(t,[e],randomBytes(32).toString('hex'));
  await assert.rejects(client.connect(),{code:'IPC_BRIDGE_NOT_RUNNING'});
  assert.deepEqual(e.calls,['hello']);
});
test('a followed bridge snapshot works with the existing status reducer',windows,async t=>{
  const e=await endpoint(t),client=clientFor(t,[e]);
  const result=await readConversationStatus({id:'conversation-001',clientFactory:()=>client});
  assert.equal(result.available,true);assert.equal(result.activity.working,true);
  assert.equal(result.activity.turnId,'turn-current-001');assert.equal(result.model,'test-model');
  assert.equal(e.calls.includes('start'),false);
});
test('two owners fail closed and a newly opened window is discovered',windows,async t=>{
  const a=await endpoint(t,{owned:false}),endpoints=[a],client=clientFor(t,endpoints);
  assert.equal(await client.discoverOwner({conversationId:'conversation-001'}),null);
  const b=await endpoint(t);
  // A real installation shares one encrypted credential across its windows.
  client.credential=b.token;endpoints.push(b);
  assert.equal((await client.discoverOwner({conversationId:'conversation-001'})).clientId,b.instance.id);
  const c=await endpoint(t);client.credential=c.token;endpoints.push(c);
  await assert.rejects(client.startTurn({conversationId:'conversation-001',text:'test'}),{code:'IPC_EXTENSION_AMBIGUOUS'});
  assert.equal([...a.calls,...b.calls,...c.calls].includes('start'),false);
});
test('unfollow during owner discovery cannot resurrect a cancelled subscription',windows,async t=>{
  let release,arrived;const received=new Promise(resolve=>arrived=resolve),gate=new Promise(resolve=>release=resolve);
  const e=await endpoint(t,{intercept:async message=>{if(message.method==='owner'){arrived();await gate;}return false;}});
  const client=clientFor(t,[e]);const follow=client.followConversation({conversationId:'conversation-001'});
  await received;await client.unfollowConversation({conversationId:'conversation-001'});release();
  assert.equal(await follow,null);assert.equal(e.calls.includes('follow'),false);
});
test('disconnect after a turn write is uncertain and never retried',windows,async t=>{
  const e=await endpoint(t,{intercept:async(message,socket)=>{if(message.method==='start'){socket.destroy();return true;}return false;}});
  const client=clientFor(t,[e]);
  await assert.rejects(client.startTurn({conversationId:'conversation-001',text:'test'}),{code:'IPC_OUTCOME_UNKNOWN',outcomeUnknown:true});
  assert.equal(e.calls.filter(method=>method==='start').length,1);
});

test('an older bridge rejects management and model overrides before a turn write',windows,async t=>{
  const e=await endpoint(t),client=clientFor(t,[e]);
  await assert.rejects(client.inspectConversation({conversationId:'conversation-001',kind:'status'}),{code:'IPC_COMMANDS_UNAVAILABLE'});
  await assert.rejects(client.startTurn({conversationId:'conversation-001',text:'test',settings:{model:'test-model',effort:'high'}}),{code:'IPC_COMMANDS_UNAVAILABLE'});
  assert.equal(e.calls.includes('inspect'),false);assert.equal(e.calls.includes('start'),false);
});

test('a capable bridge inspects without a turn and preserves explicit model settings',windows,async t=>{
  const requests=[];
  const e=await endpoint(t,{capabilities:['controls-v1'],intercept:message=>{requests.push(message);return false;}}),client=clientFor(t,[e]);
  assert.deepEqual(await client.inspectConversation({conversationId:'conversation-001',kind:'models'}),{state,models:[]});
  assert.equal(e.calls.includes('start'),false);
  const settings={model:'test-model',effort:'high'};
  await client.startTurn({conversationId:'conversation-001',text:'test',settings});
  assert.deepEqual(requests.find(m=>m.method==='start').params.settings,settings);
});
