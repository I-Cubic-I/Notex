// This transport never logs Slack payloads, temporary URLs, or credentials.
// The native WebSocket handles protocol ping/pong; bounded connection lifetimes
// also recover silent network black holes without depending on incoming events.
export class SocketReceiver {
  constructor({appToken,onEnvelope,logger=console,fetch=globalThis.fetch,WebSocket=globalThis.WebSocket,
    timers=globalThis,random=Math.random,refreshMs=300_000,connectTimeoutMs=15_000}) {
    if(!/^xapp-[^\s]+$/.test(appToken||'')) throw new Error('invalid_slack_app_token');
    Object.assign(this,{appToken,onEnvelope,logger,fetch,WebSocket,timers,random,refreshMs,connectTimeoutMs});
    this.running=false;this.connected=false;this.generation=0;this.attempt=0;
  }
  start() {if(this.running)return;this.running=true;void this.connect();}
  stop() {this.running=false;this.reset();}
  reset() {
    this.generation++;this.connected=false;
    this.abort?.abort();this.abort=null;
    for(const key of ['retryTimer','deadline','refreshTimer']) {this.timers.clearTimeout(this[key]);this[key]=null;}
    const socket=this.socket;this.socket=null;try{socket?.close();}catch{}
  }
  reconnect(generation,minimumDelay=0) {
    if(!this.running || generation!==this.generation)return;
    this.reset();const next=this.generation;
    const delay=Math.max(minimumDelay,Math.min(60_000,1000*2**Math.min(this.attempt++,6))*(0.8+this.random()*0.4));
    this.retryTimer=this.timers.setTimeout(()=>{if(this.running&&next===this.generation)void this.connect();},delay);
  }
  async connect() {
    if(!this.running)return;
    const generation=++this.generation;this.abort=new AbortController();
    this.deadline=this.timers.setTimeout(()=>this.reconnect(generation),this.connectTimeoutMs);
    try {
      const result=await this.fetch('https://slack.com/api/apps.connections.open',{method:'POST',redirect:'error',signal:this.abort.signal,
        headers:{authorization:`Bearer ${this.appToken}`,'content-type':'application/json'},body:'{}'});
      if(!result.ok) {
        const error=new Error('slack_connect_failed');
        if(result.status===429) error.retryAfterMs=Math.min(3600_000,Math.max(1000,Number(result.headers.get('retry-after'))*1000||60_000));
        throw error;
      }
      const data=await result.json(),url=new URL(data.url);
      if(data.ok!==true || url.protocol!=='wss:' || url.username || url.password || url.hash || url.port || !url.hostname.endsWith('.slack.com')) throw new Error('invalid_socket_url');
      if(!this.running || generation!==this.generation)return;
      const socket=this.socket=new this.WebSocket(url.href);
      socket.addEventListener('message',event=>{
        if(this.running && generation===this.generation) this.receive(event.data,socket,generation);
      });
      socket.addEventListener('error',()=>this.reconnect(generation));
      socket.addEventListener('close',()=>this.reconnect(generation));
    } catch(error) {if(this.running && generation===this.generation){this.logger.warn('Slack connection unavailable; retrying.');this.reconnect(generation,error.retryAfterMs||0);}}
  }
  receive(raw,socket,generation) {
    if(typeof raw!=='string' || raw.length>512*1024)return;
    let envelope;try{envelope=JSON.parse(raw);}catch{return;}
    if(!envelope || typeof envelope!=='object')return;
    if(envelope.type==='hello') {
      this.timers.clearTimeout(this.deadline);this.connected=true;this.attempt=0;
      this.timers.clearTimeout(this.refreshTimer);
      this.refreshTimer=this.timers.setTimeout(()=>this.reconnect(generation),this.refreshMs);
      this.logger.info('Slack Socket Mode connected.');return;
    }
    if(envelope.type==='disconnect') {this.reconnect(generation);return;}
    if(typeof envelope.envelope_id!=='string' || !envelope.envelope_id || envelope.envelope_id.length>200)return;
    try {
      // Intentionally synchronous: the inbox commit must precede ACK.
      const payload=this.onEnvelope(envelope);
      if(payload?.then) throw new Error('async_envelope_handler');
      socket.send(JSON.stringify({envelope_id:envelope.envelope_id,...(envelope.accepts_response_payload===true && payload?{payload}:{})}));
    } catch {
      this.logger.error('Event could not be acknowledged; reconnecting. Check the receiver inbox.');
      this.reconnect(generation);
    }
  }
}
