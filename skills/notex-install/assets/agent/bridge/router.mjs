import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {CodexIpcError} from '../vendor/codex-ipc.mjs';
import {sanitizeModels,sanitizeAccountLimits} from './metadata.mjs';
import {BridgeQuestions} from './questions.mjs';

const validId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(value);
const fault=(code,message,unknown=false)=>new CodexIpcError(code,message,{outcomeUnknown:unknown});

export class JsonLines {
  constructor(onLine,{maxBytes=128*1024*1024}={}) {this.onLine=onLine;this.maxBytes=maxBytes;this.chunks=[];this.bytes=0;}
  push(chunk) {
    let offset=0;
    while(offset<chunk.length) {
      const end=chunk.indexOf(10,offset),part=chunk.subarray(offset,end<0?chunk.length:end);
      this.bytes+=part.length;
      if(this.bytes>this.maxBytes)throw fault('IPC_FRAME_SIZE','App Server message exceeds the bridge limit.');
      this.chunks.push(part);
      if(end<0)return;
      const line=Buffer.concat(this.chunks,this.bytes).toString('utf8');this.chunks=[];this.bytes=0;
      if(line.trim())this.onLine(line);
      offset=end+1;
    }
  }
}

// VS Code remains the owner of initialization, approvals and all normal traffic.
// Only bridge responses are removed from stdout; other messages pass unchanged.
export class AppServerRouter extends EventEmitter {
  constructor({sendBackend,sendFrontend,isRegistered,timeoutMs=15000}) {
    super();Object.assign(this,{sendBackend,sendFrontend,isRegistered,timeoutMs});
    this.prefix='notex:'+randomUUID()+':';this.sequence=0;this.pending=new Map();
    this.initializers=new Set();this.initialized=false;this.closed=false;
    this.frontendTurns=new Map();this.starting=new Set();
    this.tokenUsage=new Map();
    this.questions=new BridgeQuestions(this);
  }
  fromFrontend(line) {
    const message=JSON.parse(line);
    if(!this.questions.frontend(message))return;
    if(message.method==='initialize'&&message.id!==undefined)this.initializers.add(message.id);
    if(message.method==='turn/start'&&message.id!==undefined&&validId(message.params?.threadId))this.frontendTurns.set(message.id,message.params.threadId);
    // Refuse a namespace collision rather than stealing an editor response.
    if(message.method&&this.pending.has(message.id))throw fault('IPC_RESPONSE_MISMATCH','App Server request ID collision.');
    this.sendBackend(line+'\n');
  }
  fromBackend(line) {
    const message=JSON.parse(line);
    this.questions.backend(message);
    if(message.method==='thread/tokenUsage/updated') {
      const {threadId,tokenUsage}=message.params??{},used=tokenUsage?.last?.totalTokens,window=tokenUsage?.modelContextWindow;
      if(validId(threadId)&&Number.isFinite(used)&&used>=0&&Number.isFinite(window)&&window>0){this.tokenUsage.set(threadId,{usedTokens:Math.min(used,window),windowTokens:window});if(this.tokenUsage.size>1000)this.tokenUsage.delete(this.tokenUsage.keys().next().value);}
    }
    if(message.method==='thread/closed')this.tokenUsage.delete(message.params?.threadId);
    if(!message.method&&message.id!==undefined) {
      if(this.initializers.delete(message.id))this.initialized=message.result!=null&&!message.error;
      this.frontendTurns.delete(message.id);
      const pending=this.pending.get(message.id);
      if(pending) {
        this.pending.delete(message.id);clearTimeout(pending.timer);
        if(message.error)pending.reject(fault(pending.mutation?'IPC_OUTCOME_UNKNOWN':'IPC_REMOTE_ERROR',pending.mutation?'App Server did not confirm the turn. Do not retry automatically.':'App Server metadata request failed.',pending.mutation));
        else pending.resolve(message.result);
        return;
      }
      // Late bridge responses must never be mistaken for editor responses.
      if(typeof message.id==='string'&&message.id.startsWith(this.prefix))return;
    }
    this.sendFrontend(line+'\n');
    const id=message.params?.threadId;
    if(validId(id)&&['thread/status/changed','turn/started','turn/completed','thread/closed'].includes(message.method))this.emit('changed',id);
  }
  request(method,params,mutation=false) {
    if(this.closed||!this.initialized)return Promise.reject(fault('IPC_CONNECT_TIMEOUT','The VS Code App Server is not ready.'));
    const id=this.prefix+(++this.sequence);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(id);
        reject(fault(mutation?'IPC_OUTCOME_UNKNOWN':'IPC_TIMEOUT',mutation?'Turn delivery was not confirmed. Do not retry automatically.':'App Server metadata request timed out.',mutation));
      },this.timeoutMs);
      this.pending.set(id,{resolve,reject,timer,mutation});
      try {this.sendBackend(JSON.stringify({id,method,params})+'\n');}
      catch {this.close();}
    });
  }
  async owns(id) {
    if(!validId(id))throw fault('IPC_INVALID_ARGUMENT','An exact conversation ID is required.');
    const cursors=new Set();let cursor;
    for(let n=0;n<50;n++) {
      const response=await this.request('thread/loaded/list',{limit:100,...(cursor?{cursor}:{})});
      if(!Array.isArray(response?.data)||response.data.some(x=>!validId(x)))throw fault('IPC_INVALID_FRAME','Invalid loaded-thread response.');
      if(response.data.includes(id))return true;
      if(response.nextCursor==null)return false;
      if(typeof response.nextCursor!=='string'||cursors.has(response.nextCursor))throw fault('IPC_INVALID_FRAME','Invalid loaded-thread cursor.');
      cursor=response.nextCursor;cursors.add(cursor);
    }
    throw fault('IPC_INVALID_FRAME','Loaded-thread listing exceeded its limit.');
  }
  async status(id) {
    if(!await this.owns(id))throw fault('IPC_NO_OWNER','This conversation is not loaded in the owning VS Code process.');
    const {thread}=await this.request('thread/read',{threadId:id,includeTurns:false});
    if(thread?.id!==id||!['active','idle','notLoaded','systemError'].includes(thread.status?.type))throw fault('IPC_INVALID_FRAME','Invalid thread metadata.');
    const turns=await this.request('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
    if(!Array.isArray(turns?.data)||turns.data.length>1)throw fault('IPC_INVALID_FRAME','Invalid turn metadata.');
    const latest=turns.data[0];
    if(latest&&(!validId(latest.id)||!['inProgress','completed','failed','interrupted'].includes(latest.status)))throw fault('IPC_INVALID_FRAME','Invalid latest turn.');
    // Do not return preview, instructions, items, reasoning, paths or history.
    return {id,turns:latest?[{turnId:latest.id,status:latest.status}]:[],
      threadRuntimeStatus:{type:thread.status.type,...(thread.status.type==='active'?{activeFlags:(thread.status.activeFlags??[]).filter(x=>['waitingOnApproval','waitingOnUserInput'].includes(x))}:{})},
      ...(typeof thread.model==='string'?{latestModel:thread.model}:{}),
      ...(typeof thread.modelProvider==='string'?{latestModelProvider:thread.modelProvider}:{}),
      ...(typeof thread.reasoningEffort==='string'?{latestReasoningEffort:thread.reasoningEffort}:{})};
  }
  async inspect(id,kind) {
    if(!['status','model','models'].includes(kind)||!await this.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED','The conversation is not registered locally.');
    const state=await this.status(id);
    if(kind==='status') {
      let limits=[];try{limits=sanitizeAccountLimits(await this.request('account/rateLimits/read',{excludeResetCreditDetails:true}));}catch{/* Status remains useful when account limits are unavailable. */}
      return {state,context:this.tokenUsage.get(id)??null,limits};
    }
    const models=[];let cursor;const seen=new Set();
    for(let n=0;n<10;n++) {
      const page=await this.request('model/list',{limit:100,includeHidden:false,...(state.latestModelProvider?{modelProvider:state.latestModelProvider}:{}),...(cursor?{cursor}:{})});
      models.push(...sanitizeModels({...page,nextCursor:null}));
      if(!page.nextCursor)return {state,models};
      if(typeof page.nextCursor!=='string'||seen.has(page.nextCursor))break;cursor=page.nextCursor;seen.add(cursor);
    }
    throw fault('IPC_INVALID_FRAME','Model listing was incomplete.');
  }
  async start(id,text,settings) {
    if(!validId(id)||typeof text!=='string'||!text.trim()||text.length>20000)throw fault('IPC_INVALID_ARGUMENT','Invalid follow-up request.');
    if(this.starting.has(id))throw fault('IPC_BUSY','A turn request is already pending.');
    this.starting.add(id);
    try {
      if(!await this.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED','The conversation is not registered locally.');
      const status=await this.status(id);
      if(status.threadRuntimeStatus.type!=='idle'||status.turns.some(t=>t.status==='inProgress')||[...this.frontendTurns.values()].includes(id))throw fault('IPC_BUSY','The original Codex conversation is busy.');
      if(!await this.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED','The conversation was disconnected.');
      let selected={};
      if(settings){
        const {models}=await this.inspect(id,'models'),model=models.find(m=>m.model===settings.model);
        if(!model||!model.efforts.includes(settings.effort))throw fault('IPC_INVALID_ARGUMENT','The selected model or effort is unavailable.');
        selected={model:model.model,effort:settings.effort};
        const fresh=await this.status(id);
        if(fresh.threadRuntimeStatus.type!=='idle'||[...this.frontendTurns.values()].includes(id))throw fault('IPC_BUSY','The original conversation is busy.');
        if(!await this.isRegistered(id))throw fault('IPC_SESSION_NOT_REGISTERED','The conversation was disconnected.');
      }
      // No thread/start, resume or fork. Only an explicit Slack preference changes
      // model/effort; cwd, sandbox, approvals, tools and plugins are inherited.
      const result=await this.request('turn/start',{threadId:id,input:[{type:'text',text,text_elements:[]}],clientUserMessageId:randomUUID(),...selected},true);
      if(!validId(result?.turn?.id))throw fault('IPC_OUTCOME_UNKNOWN','App Server did not return a turn ID.',true);
      return {turn:{id:result.turn.id}};
    } finally {this.starting.delete(id);}
  }
  close() {
    if(this.closed)return;this.closed=true;
    this.questions.close();
    for(const item of this.pending.values()) {clearTimeout(item.timer);item.reject(fault(item.mutation?'IPC_OUTCOME_UNKNOWN':'IPC_DISCONNECTED','The owning VS Code process disconnected.',item.mutation));}
    this.pending.clear();this.emit('closed');
  }
}
