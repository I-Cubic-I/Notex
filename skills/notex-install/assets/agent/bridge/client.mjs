import {EventEmitter} from 'node:events';
import {createConnection} from 'node:net';
import {randomUUID} from 'node:crypto';
import {FrameDecoder,encodeFrame,CodexIpcError} from '../vendor/codex-ipc.mjs';
import {discoverInstances,readBridgeToken} from './environment.mjs';
import {bridgeRoot,checkEndpoint} from './endpoint.mjs';

const fault=(code,message,unknown=false)=>new CodexIpcError(code,message,{outcomeUnknown:unknown});
class Peer extends EventEmitter {
  constructor(instance,root){super();this.instance=instance;this.root=root;this.pending=new Map();this.closed=false;}
  async open(token) {
    try{await checkEndpoint(this.instance.pipe,this.instance.id,this.root);}catch{throw fault('IPC_INVALID_ENDPOINT','Invalid bridge endpoint.');}
    await new Promise((resolve,reject)=>{
      const socket=this.socket=createConnection(this.instance.pipe),decoder=new FrameDecoder({maxFrameBytes:1024*1024});
      const timer=setTimeout(()=>{reject(fault('IPC_CONNECT_TIMEOUT','Bridge connection timed out.'));this.close();},1500);
      socket.once('connect',()=>{clearTimeout(timer);resolve();});
      socket.on('error',()=>{clearTimeout(timer);reject(fault('IPC_DISCONNECTED','Bridge connection failed.'));this.close();});
      socket.on('close',()=>{clearTimeout(timer);reject(fault('IPC_DISCONNECTED','Bridge closed.'));this.close();});
      socket.on('data',chunk=>{
        try {for(const message of decoder.push(chunk)) {
          if(message.type==='response') {
            const pending=this.pending.get(message.id);if(!pending)continue;
            this.pending.delete(message.id);clearTimeout(pending.timer);
            if(message.error)pending.reject(fault(/^IPC_[A-Z_]+$/.test(message.error.code??'')?message.error.code:'IPC_REMOTE_ERROR','The owning Codex process rejected the request.',message.error.outcomeUnknown===true));
            else pending.resolve(message.result);
          } else if(['status','reset'].includes(message.type))this.emit(message.type,message);
          else throw new Error('Invalid bridge message');
        }}catch{this.close();}
      });
    });
    const hello=await this.request('hello',{token});
    if(hello?.protocol!==1||hello.id!==this.instance.id||hello.ready!==true) {this.close();throw fault('IPC_BRIDGE_NOT_RUNNING','Reload the VS Code window to activate the Notex bridge.');}
    this.capabilities=Array.isArray(hello.capabilities)?hello.capabilities:[];
    this.build=typeof hello.build==='string'&&/^[a-f0-9]{64}$/.test(hello.build)?hello.build:null;
    return this;
  }
  request(method,params,mutation=false) {
    if(this.closed||!this.socket?.writable)return Promise.reject(fault('IPC_DISCONNECTED','Bridge disconnected.'));
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(fault(mutation?'IPC_OUTCOME_UNKNOWN':'IPC_TIMEOUT','Bridge response was not confirmed.',mutation));},25000);
      this.pending.set(id,{resolve,reject,timer,mutation});
      try{this.socket.write(encodeFrame({type:'request',id,method,params},1024*1024));}catch{this.close();}
    });
  }
  close() {
    if(this.closed)return;this.closed=true;this.socket?.destroy();
    for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(fault(pending.mutation?'IPC_OUTCOME_UNKNOWN':'IPC_DISCONNECTED','The owning Codex process disconnected.',pending.mutation));}
    this.pending.clear();this.emit('closed');
  }
}

export class BridgeClient extends EventEmitter {
  constructor({root=bridgeRoot,instances=()=>discoverInstances(root),token=()=>readBridgeToken(root)}={}) {
    super();this.root=root;this.instances=instances;this.token=token;this.peers=new Map();this.followed=new Map();this.followAttempts=new Map();this.closed=false;this.revision=0;
  }
  async connect() {
    if(this.closed)throw fault('IPC_CLOSED','Bridge client is closed.');
    if(this.connecting)return this.connecting;
    this.connecting=this.open();return this.connecting;
  }
  async open() {
    this.credential=await this.token();
    await this.refreshPeers();
    const first=this.peers.values().next().value;
    if(!first)throw fault('IPC_BRIDGE_NOT_RUNNING','The Notex bridge is installed but no ready VS Code process is connected. Reload the VS Code window.');
    return {clientId:'notex-local-bridge',version:first.instance.version,transport:'app-server-stdio',capabilities:first.capabilities.filter(c=>[...this.peers.values()].every(p=>p.capabilities.includes(c))),runningVersions:[...new Set([...this.peers.values()].map(p=>p.instance.version))],builds:[...new Set([...this.peers.values()].map(p=>p.build))]};
  }
  async refreshPeers() {
    if(this.refreshing)return this.refreshing;
    this.refreshing=this.addPeers();
    try {await this.refreshing;}finally{this.refreshing=null;}
  }
  async addPeers() {
    const instances=await this.instances();
    // Probe independent editor processes concurrently; stale pipes must not
    // delay a working editor by one timeout per instance.
    await Promise.all(instances.filter(instance=>!this.peers.has(instance.id)).map(async instance=>{
      if(this.closed)return;
      const peer=new Peer(instance,this.root);
      try {
        await peer.open(this.credential);if(this.closed){peer.close();return;}
        this.peers.set(instance.id,peer);
        peer.on('status',message=>{if(this.followed.get(message.conversationId)===peer)this.snapshot(message.conversationId,message.state);});
        peer.on('reset',message=>{if(this.followed.get(message.conversationId)===peer){this.followed.delete(message.conversationId);this.emit('streamReset',{conversationId:message.conversationId,hostId:'local'});}});
        peer.on('closed',()=>{this.peers.delete(instance.id);for(const [id,owner]of this.followed)if(owner===peer){this.followed.delete(id);this.emit('streamReset',{conversationId:id,hostId:'local'});}if(!this.closed&&!this.peers.size)this.emit('disconnected',fault('IPC_DISCONNECTED','VS Code bridge disconnected.'));});
      }catch{peer.close();}
    }));
  }
  async owner({conversationId,hostId='local'}) {
    if(hostId!=='local')throw fault('IPC_UNSUPPORTED_HOST','Only the original conversation on this work PC is supported.');
    await this.connect();await this.refreshPeers();const owners=[];
    for(const peer of this.peers.values())if((await peer.request('owner',{conversationId})).owned===true)owners.push(peer);
    if(owners.length>1)throw fault('IPC_EXTENSION_AMBIGUOUS','This conversation is loaded in more than one VS Code process. Close its duplicate view.');
    return owners[0];
  }
  async discoverOwner(args) {const peer=await this.owner(args);return peer?{clientId:peer.instance.id,hostId:'local',conversationId:args.conversationId,supportsUntrustedAppInput:false}:null;}
  snapshot(id,state) {
    if(state?.id!==id)return;
    this.emit('threadState',{conversationId:id,hostId:'local',change:{type:'snapshot',revision:++this.revision,conversationState:{...state,requests:[]}}});
  }
  async followConversation(args) {
    const attempt={};this.followAttempts.set(args.conversationId,attempt);
    const peer=await this.owner(args);if(!peer)throw fault('IPC_NO_OWNER','Open the original conversation in VS Code.');
    if(this.closed||this.followAttempts.get(args.conversationId)!==attempt)return null;
    this.followed.set(args.conversationId,peer);
    try {const state=await peer.request('follow',{conversationId:args.conversationId});if(this.followAttempts.get(args.conversationId)===attempt&&this.followed.get(args.conversationId)===peer)this.snapshot(args.conversationId,state);}
    catch(error){if(this.followAttempts.get(args.conversationId)===attempt){this.followed.delete(args.conversationId);this.followAttempts.delete(args.conversationId);}throw error;}
    return {clientId:peer.instance.id,hostId:'local',conversationId:args.conversationId};
  }
  async unfollowConversation({conversationId}) {this.followAttempts.delete(conversationId);const peer=this.followed.get(conversationId);this.followed.delete(conversationId);if(peer)await peer.request('unfollow',{conversationId});return Boolean(peer);}
  async inspectConversation({conversationId,kind}) {
    const peer=await this.owner({conversationId});if(!peer)throw fault('IPC_NO_OWNER','Open the original conversation in VS Code.');
    if(!peer.capabilities.includes('controls-v1'))throw fault('IPC_COMMANDS_UNAVAILABLE','Reload VS Code to activate management commands.');
    return peer.request('inspect',{conversationId,kind});
  }
  async startTurn({conversationId,hostId='local',text,expectedTurnId,settings}) {
    if(expectedTurnId!=null)throw fault('IPC_UNSUPPORTED_PRECONDITION','Atomic expected-turn conditions are unavailable.');
    const peer=await this.owner({conversationId,hostId});if(!peer)throw fault('IPC_NO_OWNER','Open the original conversation in VS Code.');
    if(settings&&!peer.capabilities.includes('controls-v1'))throw fault('IPC_COMMANDS_UNAVAILABLE','Reload VS Code to activate model selection.');
    const result=await peer.request('start',{conversationId,text,...(settings?{settings}:{})},true);
    return {ownerClientId:peer.instance.id,result};
  }
  async readUserInputs({conversationId,hostId='local'}) {
    const peer=await this.owner({conversationId,hostId});if(!peer)throw fault('IPC_NO_OWNER','Open the original conversation in VS Code.');
    if(!peer.capabilities.includes('questions-v1'))throw fault('IPC_QUESTIONS_UNAVAILABLE','Reload VS Code to activate question replies.');
    return peer.request('inputs',{conversationId});
  }
  async submitUserInput({conversationId,hostId='local',request,answers}) {
    const peer=await this.owner({conversationId,hostId});if(!peer)throw fault('IPC_NO_OWNER','Open the original conversation in VS Code.');
    if(!peer.capabilities.includes('questions-v1'))throw fault('IPC_QUESTIONS_UNAVAILABLE','Reload VS Code to activate question replies.');
    return peer.request('answer',{conversationId,request,answers},true);
  }
  close() {if(this.closed)return;this.closed=true;this.followAttempts.clear();this.followed.clear();for(const peer of this.peers.values())peer.close();this.peers.clear();}
}
