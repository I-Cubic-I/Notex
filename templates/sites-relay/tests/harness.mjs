import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { Relay } from '../relay/server.mjs';
import { signSlack } from '../relay/security.mjs';

export function fixture() {
  const database=new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort()) database.exec(readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8'));
  const wrap=(query,values=[])=>({bind:(...args)=>wrap(query,args),first:async()=>database.prepare(query).get(...values)||null,
    all:async()=>({results:database.prepare(query).all(...values)}),run:async()=>({meta:database.prepare(query).run(...values)}),query,values});
  const db={prepare:query=>wrap(query),batch:async statements=>{
    database.exec('BEGIN');try{const result=statements.map(s=>({results:database.prepare(s.query).all(...s.values)}));database.exec('COMMIT');return result;}
    catch(error){database.exec('ROLLBACK');throw error;}
  }};
  let now=1_800_000_000_000;
  const env={DB:db,NOTEX_ADMIN_USER_ID:'owner-site-id',SLACK_TRANSPORT:'http',SLACK_CHANNEL_MODE:'shared',SLACK_SIGNING_SECRET:'test-signing-secret',SLACK_BOT_TOKEN:'xoxb-test',SLACK_TEAM_ID:'TTEST',SLACK_OWNER_USER_ID:'UTEST',SLACK_CHANNEL_ID:'CTEST',SLACK_BOT_USER_ID:'UBOT'};
  const messages=[];
  const apiCalls=[];
  const relay=new Relay(env,{now:()=>now,fetch:async(url,options)=>{
    const u=new URL(url),method=u.pathname.split('/').at(-1),body=options.body?JSON.parse(options.body):Object.fromEntries(u.searchParams);apiCalls.push({method,body});
    if(method==='auth.test')return Response.json({ok:true,team_id:'TTEST',user_id:'UBOT',url:'https://test-workspace.slack.com/'});
    if(method==='chat.getPermalink')return Response.json({ok:true,channel:body.channel,permalink:`https://test-workspace.slack.com/archives/${body.channel}/p${body.message_ts.replace('.','')}`});
    if(!method.startsWith('reactions.')&&!['chat.delete','chat.update'].includes(method))messages.push(body);
    return Response.json({ok:true,channel:'CTEST',ts:`1800000000.${String(messages.length).padStart(6,'0')}`});
  }});
  async function request(path,body,headers={}) {
    const r=await relay.handle(new Request('https://relay.test'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})}));
    return {status:r.status,data:await r.json()};
  }
  const admin=(path,body)=>request('/api/relay/admin/'+path,body,{'oai-authenticated-user-id':'owner-site-id',origin:'https://relay.test'});
  async function pair(name='Test PC') {const {data:p}=await admin('pair',{name});const r=await request('/api/relay/device/enroll',{code:p.code});return r.data;}
  const device=(d,path,body={})=>request('/api/relay/device/'+path,body,{authorization:`Bearer ${d.token}`});
  async function session(d,conversationId='conversation-0001',mode='watch') {const r=await device(d,'sessions',{conversationId,title:'Project A',mode});return r.data;}
  async function event(session,eventId='Ev-test-0001',extra={}) {
    const row=database.prepare('SELECT * FROM sessions WHERE id=?').get(session.id);
    const body=JSON.stringify({type:'event_callback',team_id:'TTEST',event_id:eventId,event:{type:'app_mention',user:'UTEST',channel:'CTEST',thread_ts:row.root_ts,text:'<@UBOT> fix the bug',...extra}});
    const timestamp=String(Math.floor(now/1000));
    const headers={'x-slack-request-timestamp':timestamp,'x-slack-signature':await signSlack(env.SLACK_SIGNING_SECRET,timestamp,body)};
    const r=await relay.handle(new Request('https://relay.test/slack/events',{method:'POST',headers,body}));
    return {status:r.status,data:await r.json()};
  }
  return {database,env,relay,messages,apiCalls,request,admin,pair,device,session,event,advance:ms=>{now+=ms;},close:()=>database.close()};
}
