const sql=(db,query,...values)=>db.prepare(query).bind(...values);
export const perPcChannels=env=>env.SLACK_CHANNEL_MODE!=='shared';
export function channelName(name,suffix='') {
  const slug=String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'') || 'pc';
  const tail=suffix?'-'+suffix.replace(/[^a-z0-9]/g,'').slice(0,32):'';
  return ('notex-'+slug).slice(0,80-tail.length).replace(/-+$/,'')+tail;
}
const safeCode=value=>/^[a-z_]{1,80}$/.test(value||'')?value:'slack_rejected';

export class DeviceChannels {
  constructor({db,env,fetch,now}) {Object.assign(this,{db,env,fetch,now});}
  async ensure(device) {
    if(!perPcChannels(this.env)) return null;
    const existing=await sql(this.db,'SELECT * FROM device_channels WHERE device_id=?',device.id).first();
    if(existing)return existing;
    for(const suffix of ['',device.id.replaceAll('-','').slice(0,8),device.id.replaceAll('-','')]) {
      await sql(this.db,`INSERT OR IGNORE INTO device_channels(device_id,name,created_at,updated_at)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0 AND token_hash IS NOT NULL)`,device.id,channelName(device.name,suffix),this.now(),this.now(),device.id).run();
      const row=await sql(this.db,'SELECT * FROM device_channels WHERE device_id=?',device.id).first();
      if(row)return row;
    }
    throw new Error('channel_name_conflict');
  }
  async api(method,data) {
    const read=method==='conversations.info';
    const url='https://slack.com/api/'+method+(read?'?'+new URLSearchParams(data):'');
    const response=await this.fetch(url,{method:read?'GET':'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`,...(!read?{'content-type':'application/json'}:{})},
      ...(!read?{body:JSON.stringify(data)}:{})});
    if(response.status===429) {const e=new Error('rate_limited');e.retryMs=Math.max(1000,Number(response.headers.get('retry-after'))*1000||30_000);throw e;}
    if(!response.ok)throw new Error('slack_outcome_unknown');
    const result=await response.json();
    if(result.ok!==true) {const e=new Error(safeCode(result.error));e.definite=!['fatal_error','internal_error'].includes(result.error);throw e;}
    return result;
  }
  validChannel(channel,name) {
    return Boolean(channel && /^C[A-Z0-9]+$/.test(channel.id||'') && channel.name===name && channel.creator===this.env.SLACK_BOT_USER_ID &&
      channel.is_private===false && channel.is_member===true && !channel.is_archived && !channel.is_shared && !channel.is_ext_shared && !channel.is_org_shared && !channel.is_general);
  }
  async retry(deviceId) {
    return sql(this.db,`UPDATE device_channels SET state=CASE WHEN channel_id IS NULL THEN 'pending' ELSE 'inviting' END,
      error=NULL,available_at=0,lease_token=NULL,lease_until=NULL,updated_at=? WHERE device_id=? AND state='failed'
      AND EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0) RETURNING device_id`,this.now(),deviceId,deviceId).first();
  }
  async resolve(deviceId,channelId) {
    const row=await sql(this.db,`SELECT c.* FROM device_channels c JOIN devices d ON d.id=c.device_id
      WHERE c.device_id=? AND c.state='uncertain' AND d.revoked=0`,deviceId).first();
    if(!row || !/^C[A-Z0-9]+$/.test(channelId||''))return false;
    const result=await this.api('conversations.info',{channel:channelId});
    if(!this.validChannel(result.channel,row.name))return false;
    const saved=await sql(this.db,`UPDATE device_channels SET channel_id=?,state='inviting',error=NULL,available_at=0,
      lease_token=NULL,lease_until=NULL,updated_at=? WHERE device_id=? AND state='uncertain' RETURNING device_id`,channelId,this.now(),deviceId).first();
    return Boolean(saved);
  }
  async flush() {
    if(!perPcChannels(this.env))return;
    // Creating a channel is not idempotent: an interrupted create requires an
    // owner to reconcile its result. Invitations to a known ID may be retried.
    await sql(this.db,`UPDATE device_channels SET state='uncertain',error='create_interrupted',lease_token=NULL,lease_until=NULL
      WHERE state='creating' AND lease_until<?`,this.now()).run();
    const token=crypto.randomUUID();
    const row=await sql(this.db,`UPDATE device_channels SET state=CASE WHEN state='pending' THEN 'creating' ELSE state END,
      lease_token=?,lease_until=?,updated_at=? WHERE device_id=(SELECT c.device_id FROM device_channels c JOIN devices d ON d.id=c.device_id
        WHERE c.state IN ('pending','inviting') AND c.available_at<=? AND (c.lease_until IS NULL OR c.lease_until<?)
        AND d.revoked=0 AND d.token_hash IS NOT NULL ORDER BY c.created_at,c.device_id LIMIT 1)
      AND (lease_until IS NULL OR lease_until<?) RETURNING *`,token,this.now()+60_000,this.now(),this.now(),this.now(),this.now()).first();
    if(!row)return;
    let phase=row.state;
    const save=async(state,error=null,delay=0)=>sql(this.db,`UPDATE device_channels SET state=?,error=?,available_at=?,
      lease_token=NULL,lease_until=NULL,updated_at=? WHERE device_id=? AND lease_token=?`,state,error,this.now()+delay,this.now(),row.device_id,token).run();
    try {
      if(phase==='creating') {
        let result;
        try {result=await this.api('conversations.create',{name:row.name,is_private:false});}
        catch(error) {
          if(error.message==='name_taken' && row.name_attempt===0) {
            const device=await sql(this.db,'SELECT name FROM devices WHERE id=?',row.device_id).first();
            await sql(this.db,`UPDATE device_channels SET name=?,name_attempt=1,state='pending',error=NULL,
              lease_token=NULL,lease_until=NULL,updated_at=? WHERE device_id=? AND lease_token=?`,channelName(device.name,row.device_id.replaceAll('-','')),this.now(),row.device_id,token).run();
            return;
          }
          throw error;
        }
        if(!this.validChannel(result.channel,row.name))throw new Error('channel_create_unconfirmed');
        const saved=await sql(this.db,`UPDATE device_channels SET channel_id=?,state='inviting',updated_at=?
          WHERE device_id=? AND lease_token=? RETURNING channel_id`,result.channel.id,this.now(),row.device_id,token).first();
        if(!saved)return;
        row.channel_id=saved.channel_id;phase='inviting';
      }
      const active=await sql(this.db,'SELECT id FROM devices WHERE id=? AND revoked=0',row.device_id).first();
      if(!active) {await save('failed','device_revoked');return;}
      try {await this.api('conversations.invite',{channel:row.channel_id,users:this.env.SLACK_OWNER_USER_ID});}
      catch(error) {if(error.message!=='already_in_channel')throw error;}
      await save('ready');
    } catch(error) {
      if(error.retryMs)await save(phase==='creating'?'pending':'inviting','rate_limited',error.retryMs);
      else if(error.definite)await save('failed',safeCode(error.message));
      else if(phase==='creating')await save('uncertain','create_unconfirmed');
      else await save('inviting','invite_unconfirmed',30_000);
    }
  }
}
