export class ReceiverClient {
  constructor({origin,token,siteAccessToken,fetch=globalThis.fetch}) {
    const url=new URL(origin);
    if(url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw new Error('invalid_site_origin');
    if(!/^[a-f0-9]{64}$/.test(token||'')) throw new Error('invalid_receiver_token');
    Object.assign(this,{origin:url.origin,token,siteAccessToken,fetch});
  }
  async post(action,body) {
    if(!['event','heartbeat'].includes(action)) throw new Error('invalid_receiver_route');
    const r=await this.fetch(`${this.origin}/api/relay/receiver/${action}`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25_000),
      headers:{'content-type':'application/json',authorization:`Bearer ${this.token}`,...(this.siteAccessToken?{'OAI-Sites-Authorization':`Bearer ${this.siteAccessToken}`}:{})},body:JSON.stringify(body)});
    if(!r.ok) { const error=new Error('receiver_request_rejected'); error.status=r.status; error.retryAfterMs=Math.min(300_000,Math.max(1000,Number(r.headers.get('retry-after'))*1000||30_000)); throw error; }
    let data;try {data=await r.json();} catch {throw new Error('site_access_required');}
    if(data?.ok!==true) throw new Error('invalid_receiver_response');
    return data;
  }
}
