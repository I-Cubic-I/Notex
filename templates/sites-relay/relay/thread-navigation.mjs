import {boundedText,randomToken} from './security.mjs';
const sql=(db,q,...p)=>db.prepare(q).bind(...p);
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const host=value=>typeof value==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.slack\.com$/.test(value);
// Compare the decimal strings without losing Slack's subsecond precision.
export function timestampKey(value){
  if(typeof value!=='string'||value.length>100||/\s/.test(value)||!/^\d+\.\d+$/.test(value))return null;
  const [seconds,fraction]=value.split('.');const s=seconds.replace(/^0+(?=\d)/,'');
  return String(s.length).padStart(3,'0')+':'+s+':'+fraction.replace(/0+$/,'');
}
export function validDestination(url,session,target,workspace){
  const t=timestampKey(target),root=timestampKey(session.root_ts);
  if(!t||!root||t<=root||!host(workspace)||typeof url!=='string'||url.length>3000||/[\s\\]/.test(url))return false;
  try{
    const u=new URL(url),keys=[...u.searchParams.keys()];
    return u.protocol==='https:'&&u.hostname===workspace&&!u.username&&!u.password&&!u.port&&!u.hash&&
      u.pathname===`/archives/${session.channel_id}/p${target.replace('.','')}`&&new Set(keys).size===keys.length&&
      keys.every(k=>['thread_ts','cid'].includes(k))&&(!u.searchParams.has('cid')||u.searchParams.get('cid')===session.channel_id)&&
      (!u.searchParams.has('thread_ts')||u.searchParams.get('thread_ts')===session.root_ts);
  }catch{return false;}
}
export function renderThreadRoot(s,{target,permalink,workspace}={}){
  const details=`\nPC: ${s.pc_name}\n이 스레드에서 봇을 멘션하면 이 PC의 Codex 대화로 전달됩니다.`;
  const blocks=[{type:'rich_text',elements:[{type:'rich_text_section',elements:[{type:'text',text:s.title,style:{bold:true}},{type:'text',text:details}]}]}];
  if(validDestination(permalink,s,target,workspace))blocks.push({type:'rich_text',elements:[{type:'rich_text_section',elements:[{type:'message_mention',channel_id:s.channel_id,message_ts:target,thread_ts:s.root_ts,text:'맨 아래로'}]}]});
  return {text:escape(s.title+details),blocks,mrkdwn:false,parse:'none'};
}
const fault=(code,retry)=>Object.assign(new Error(code),{code,retry});
const signature=(s,target)=>JSON.stringify([1,s.channel_id,s.root_ts,s.title,s.pc_name,s.registration_key,target]);
export class ThreadNavigation {
  constructor({db,env,now,fetch}){Object.assign(this,{db,env,now,fetch});}
  async mention(session,ts){
    const key=timestampKey(ts),root=timestampKey(session.root_ts);if(!key||!root||key<=root)return;
    // Timestamps only: owner messages are never registered as bot deliveries.
    await sql(this.db,`INSERT INTO thread_navigation(session_id,latest_mention_ts,latest_mention_key)
      SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device_id WHERE s.id=? AND s.channel_id=? AND s.root_ts=? AND s.registration_key=? AND s.mode!='off' AND d.revoked=0)
      ON CONFLICT(session_id) DO UPDATE SET latest_mention_ts=excluded.latest_mention_ts,latest_mention_key=excluded.latest_mention_key
      WHERE excluded.latest_mention_key>COALESCE(thread_navigation.latest_mention_key,'')`,session.id,ts,key,session.id,session.channel_id,session.root_ts,session.registration_key).run();
  }
  async context(id){
    const s=await sql(this.db,`SELECT s.*,d.name AS pc_name,n.latest_mention_ts FROM sessions s JOIN devices d ON d.id=s.device_id JOIN thread_navigation n ON n.session_id=s.id JOIN deliveries root ON root.session_id=s.id AND root.kind='root'
      WHERE s.id=? AND s.mode!='off' AND d.revoked=0 AND root.state='sent' AND root.deleted_at IS NULL AND root.slack_ts=s.root_ts`,id).first();if(!s)return null;
    // Decimal ordering remains exact even beyond JavaScript Number precision.
    const child=await sql(this.db,`SELECT slack_ts FROM deliveries WHERE session_id=? AND kind IN ('report','notice','progress','question','attachment') AND state='sent' AND deleted_at IS NULL
      AND length(slack_ts)<=100 AND slack_ts NOT GLOB '*[^0-9.]*' AND instr(slack_ts,'.')>1 AND length(slack_ts)>instr(slack_ts,'.') AND instr(substr(slack_ts,instr(slack_ts,'.')+1),'.')=0
      ORDER BY length(ltrim(substr(slack_ts,1,instr(slack_ts,'.')-1),'0')) DESC,ltrim(substr(slack_ts,1,instr(slack_ts,'.')-1),'0') DESC,rtrim(substr(slack_ts,instr(slack_ts,'.')+1),'0') DESC LIMIT 1`,id).first();
    let target=null,best=timestampKey(s.root_ts);
    for(const ts of [child?.slack_ts,s.latest_mention_ts]){const key=timestampKey(ts);if(key&&best&&key>best){target=ts;best=key;}}
    return {session:s,target,key:signature(s,target)};
  }
  async api(method,params,signal){
    const url=new URL('https://slack.com/api/'+method),headers={authorization:`Bearer ${this.env.SLACK_BOT_TOKEN}`};
    const read=method!=='chat.update';if(read)url.search=new URLSearchParams(params).toString();else headers['content-type']='application/json';
    const r=await this.fetch(url.href,{method:read?'GET':'POST',headers,redirect:'manual',signal,...(!read?{body:JSON.stringify(params)}:{})});
    if(r.status===429)throw fault('rate_limited',Math.max(1000,Math.min(3600000,(Number(r.headers.get('retry-after'))||30)*1000)));
    if(!r.ok)throw fault('request_failed');
    const data=JSON.parse(await boundedText(r,128*1024));
    if(data.ok!==true)throw fault(/^[a-z_]{1,80}$/.test(data.error??'')?data.error:'request_failed');return data;
  }
  async workspace(signal){
    const identity=await this.api('auth.test',{},signal);let url;try{url=new URL(identity.url);}catch{throw fault('invalid_identity');}
    if(identity.team_id!==this.env.SLACK_TEAM_ID||identity.user_id!==this.env.SLACK_BOT_USER_ID||url.protocol!=='https:'||url.username||url.password||url.port||!host(url.hostname))throw fault('invalid_identity');
    return url.hostname;
  }
  async flush(limit=4){
    await sql(this.db,`INSERT OR IGNORE INTO thread_navigation(session_id) SELECT s.id FROM sessions s JOIN devices d ON d.id=s.device_id JOIN deliveries m ON m.session_id=s.id AND m.kind='root'
      WHERE s.mode!='off' AND d.revoked=0 AND m.state='sent' AND m.deleted_at IS NULL AND m.slack_ts=s.root_ts`).run();
    const deadline=Date.now()+10000;let workspace;
    for(let i=0;i<limit&&Date.now()<deadline;i++){
      const now=this.now(),token=randomToken();
      const n=await sql(this.db,`UPDATE thread_navigation SET lease_token=?,lease_until=? WHERE session_id=(SELECT n.session_id FROM thread_navigation n JOIN sessions s ON s.id=n.session_id JOIN devices d ON d.id=s.device_id
        WHERE n.available_at<=? AND n.lease_until<=? AND s.mode!='off' AND d.revoked=0 AND EXISTS(SELECT 1 FROM deliveries m WHERE m.session_id=s.id AND m.kind='root' AND m.state='sent' AND m.deleted_at IS NULL AND m.slack_ts=s.root_ts)
        ORDER BY n.available_at,n.updated_at,n.session_id LIMIT 1) AND lease_until<=? RETURNING *`,token,now+90000,now,now,now).first();if(!n)break;
      let context,stage='read';
      const release=(error=null,delay=30000)=>sql(this.db,'UPDATE thread_navigation SET lease_token=NULL,lease_until=0,available_at=?,updated_at=?,error=? WHERE session_id=? AND lease_token=?',this.now()+delay,this.now(),error,n.session_id,token).run();
      try{
        context=await this.context(n.session_id);if(!context){await release();continue;}
        const {session:s,target,key}=context;
        if(n.applied_key===key&&(!target||now-n.verified_at<300000)){await release();continue;}
        let permalink;
        if(target){
          const signal=AbortSignal.timeout(5000);workspace??=await this.workspace(signal);
          stage='permalink';const link=await this.api('chat.getPermalink',{channel:s.channel_id,message_ts:target},signal);stage='read';
          if((link.channel!==undefined&&link.channel!==s.channel_id)||!validDestination(link.permalink,s,target,workspace))throw fault('invalid_permalink');
          permalink=link.permalink;
        }
        const fresh=await this.context(n.session_id);
        const lease=await sql(this.db,'SELECT session_id FROM thread_navigation WHERE session_id=? AND lease_token=? AND lease_until>?',n.session_id,token,this.now()).first();
        if(!fresh||fresh.key!==key||!lease){await release(null,1000);continue;}
        // A root with no replies needs no cosmetic update on first discovery.
        if(n.applied_key!==key&&(target||n.applied_key!==null)){
          stage='update';await this.api('chat.update',{channel:s.channel_id,ts:s.root_ts,...renderThreadRoot(s,{target,permalink,workspace})},AbortSignal.timeout(5000));
        }
        await sql(this.db,`UPDATE thread_navigation SET applied_key=?,target_ts=?,verified_at=?,available_at=?,updated_at=?,lease_token=NULL,lease_until=0,error=NULL WHERE session_id=? AND lease_token=?`,key,target,this.now(),this.now()+30000,this.now(),n.session_id,token).run();
      }catch(error){
        if(stage==='permalink'&&error.code==='message_not_found'&&context?.target){
          const {session:s,target}=context;
          await this.db.batch([
            sql(this.db,`UPDATE thread_navigation SET latest_mention_ts=NULL,latest_mention_key=NULL WHERE session_id=? AND latest_mention_ts=? AND lease_token=?`,s.id,target,token),
            sql(this.db,`UPDATE deliveries SET deleted_at=? WHERE session_id=? AND slack_ts=? AND kind!='root' AND deleted_at IS NULL AND EXISTS(SELECT 1 FROM thread_navigation WHERE session_id=? AND lease_token=?)`,this.now(),s.id,target,s.id,token),
          ]);
          await release('destination_missing',1000);
        }else await release(/^[a-z_]{1,80}$/.test(error.code??'')?error.code:'request_failed',error.retry??(stage==='update'&&error.code==='message_not_found'?300000:30000));
      }
    }
  }
}
