import {EventEmitter} from 'node:events';
import {CodexIpcClient} from './codex-ipc.mjs';
import {BridgeClient} from '../bridge/client.mjs';
import {configured} from '../bridge/environment.mjs';

export class CodexClient extends EventEmitter {
  constructor(options={}){super();this.options=options;this.closed=false;}
  async getClient(){
    if(this.closed)throw Object.assign(new Error('Codex client is closed.'),{code:'IPC_CLOSED'});
    if(!this.pending)this.pending=(async()=>{
      const bridge=await configured();
      if(!bridge&&process.platform==='linux')throw Object.assign(new Error('Set up the Notex Remote SSH bridge and reload the remote VS Code window after current work finishes.'),{code:'IPC_BRIDGE_NOT_RUNNING'});
      const client=bridge?new BridgeClient():new CodexIpcClient(this.options);
      this.client=client;
      for(const name of ['threadState','streamReset','disconnected'])client.on(name,value=>this.emit(name,value));
      if(this.closed){client.close();throw Object.assign(new Error('Codex client is closed.'),{code:'IPC_CLOSED'});}
      return client;
    })();
    return this.pending;
  }
  async connect(){return (await this.getClient()).connect();}
  async discoverOwner(args){return (await this.getClient()).discoverOwner(args);}
  async followConversation(args){return (await this.getClient()).followConversation(args);}
  async unfollowConversation(args){return this.client?.unfollowConversation(args);}
  async startTurn(args){return (await this.getClient()).startTurn(args);}
  async inspectConversation(args){const client=await this.getClient();if(!client.inspectConversation)throw Object.assign(new Error('Management commands require the local VS Code bridge.'),{code:'IPC_COMMANDS_UNAVAILABLE'});return client.inspectConversation(args);}
  async readUserInputs(args){return (await this.getClient()).readUserInputs(args);}
  async submitUserInput(args){return (await this.getClient()).submitUserInput(args);}
  close(){this.closed=true;this.client?.close();}
}
