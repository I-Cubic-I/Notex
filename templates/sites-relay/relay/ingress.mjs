// Shared validation only; no secrets or platform-specific dependencies.
import {NUMBER_REACTIONS} from './question-protocol.mjs';
export const slackTransport = env => env.SLACK_TRANSPORT || 'socket';
export const slackReady = env => ['SLACK_BOT_TOKEN','SLACK_TEAM_ID','SLACK_OWNER_USER_ID','SLACK_CHANNEL_ID','SLACK_BOT_USER_ID'].every(k=>Boolean(env[k]));
export const slackPolicy = env => ({teamId:env.SLACK_TEAM_ID,ownerUserId:env.SLACK_OWNER_USER_ID,channelId:env.SLACK_CHANNEL_ID,botUserId:env.SLACK_BOT_USER_ID,command:env.SLACK_COMMAND || '/notex'});
export const channelCommandHelp = command => `채널에서는 ${command}로 PC 연결 상태를, ${command} list로 대화 목록을 확인하세요.\n대화 관리는 해당 스레드에서 봇을 멘션해 /status, /model, /watch 등의 명령을 사용하세요.`;
export const allowedChannel=(p,id)=>id===p.channelId || (Array.isArray(p.channelIds)&&p.channelIds.includes(id));
export function normalizeCommand(payload,p) {
  if(payload?.type!=='notex_command'||!validPolicy(p)||payload.team_id!==p.teamId||payload.user_id!==p.ownerUserId||!allowedChannel(p,payload.channel_id)||payload.command!==p.command||!/^[a-zA-Z0-9_-]{1,160}$/.test(payload.event_id??'')||typeof payload.text!=='string'||payload.text.length>512)return null;
  return {type:'notex_command',event_id:payload.event_id,team_id:p.teamId,user_id:p.ownerUserId,channel_id:payload.channel_id,command:p.command,text:payload.text};
}
export function validPolicy(p) {
  return Boolean(p && /^T[A-Z0-9]+$/.test(p.teamId||'') && /^[UW][A-Z0-9]+$/.test(p.ownerUserId||'') &&
    /^[CG][A-Z0-9]+$/.test(p.channelId||'') && /^[UW][A-Z0-9]+$/.test(p.botUserId||'') && /^\/[a-z0-9_-]{1,32}$/.test(p.command||''));
}
export function normalizeMention(payload,p,{checkChannel=true}={}) {
  const e=payload?.event;
  if(!validPolicy(p) || payload?.type!=='event_callback' || payload.team_id!==p.teamId ||
    e?.type!=='app_mention' || e.user!==p.ownerUserId || !/^[CG][A-Z0-9]+$/.test(e.channel||'') || (checkChannel&&!allowedChannel(p,e.channel)) || e.bot_id || e.subtype ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(payload.event_id||'') || !/^\d+\.\d+$/.test(e.thread_ts||'') ||
    typeof e.text!=='string' || !e.text.trim() || e.text.length>20_000 || !e.text.includes(`<@${p.botUserId}>`)) return null;
  return {type:'event_callback',team_id:p.teamId,event_id:payload.event_id,event:{type:'app_mention',user:e.user,channel:e.channel,thread_ts:e.thread_ts,text:e.text,...(/^\d+\.\d+$/.test(e.ts??'')?{ts:e.ts}:{})}};
}
export function normalizeReaction(payload,p,{checkChannel=true}={}) {
  const e=payload?.event,item=e?.item;
  if(!validPolicy(p)||payload?.type!=='event_callback'||payload.team_id!==p.teamId||e?.type!=='reaction_added'||e.user!==p.ownerUserId||
    (e.item_user&&e.item_user!==p.botUserId)||!['ok','mag_right','wastebasket',...NUMBER_REACTIONS].includes(e.reaction)||item?.type!=='message'||
    !/^[CG][A-Z0-9]+$/.test(item.channel||'')||(checkChannel&&!allowedChannel(p,item.channel))||!/^\d+\.\d+$/.test(item.ts||'')||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(payload.event_id||''))return null;
  return {type:'event_callback',team_id:p.teamId,event_id:payload.event_id,event:{type:'reaction_added',user:e.user,reaction:e.reaction,
    ...(e.item_user?{item_user:e.item_user}:{}),item:{type:'message',channel:item.channel,ts:item.ts}}};
}

// Revalidate this same projection at the Site. Never persist Slack message
// bodies, state, trigger IDs, response URLs or tokens in the receiver inbox.
const timestamp=v=>typeof v==='string'&&/^\d{1,12}\.\d{1,12}$/.test(v);
export function normalizeAction(a,p){
  if(!validPolicy(p)||a?.type!=='notex_action'||a.team_id!==p.teamId||a.user_id!==p.ownerUserId||
    typeof a.channel_id!=='string'||!/^[CG][A-Z0-9]{1,40}$/.test(a.channel_id)||
    !timestamp(a.action_ts)||typeof a.block_id!=='string'||typeof a.action_id!=='string'||typeof a.value!=='string'||
    (a.thread_ts!==undefined&&!timestamp(a.thread_ts)))return null;
  const root=/^notex\.root\.\d{1,16}$/.test(a.block_id);
  if(root){
    if(!timestamp(a.message_ts)||(a.thread_ts&&a.thread_ts!==a.message_ts)||
      !['watch','mute','models','status'].includes(a.value)||a.action_id!=='notex.'+a.value)return null;
  }else{
    if(!/^notex\.pick\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(a.block_id))return null;
    if(a.action_id==='notex.default'?a.value!=='default':
      a.action_id!=='notex.select'||!/^\d{1,3}\.\d{1,3}$/.test(a.value))return null;
  }
  const event_id='button-'+a.action_id.slice(6)+'-'+a.channel_id+'-'+a.action_ts.replace('.','-');
  return {type:'notex_action',event_id,team_id:a.team_id,user_id:a.user_id,channel_id:a.channel_id,
    action_ts:a.action_ts,block_id:a.block_id,action_id:a.action_id,value:a.value,
    ...(root?{message_ts:a.message_ts}:{}),...(a.thread_ts?{thread_ts:a.thread_ts}:{})};
}

export function projectAction(payload,p){
  const c=payload?.container,m=payload?.message;
  if(payload?.type!=='block_actions'||!['message','message_attachment'].includes(c?.type)||!Array.isArray(payload.actions)||payload.actions.length!==1)return null;
  const a=payload.actions[0],channel=payload.channel?.id??c.channel_id;
  if(!a||c.is_app_unfurl||payload.user?.team_id&&payload.user.team_id!==p.teamId||
    (c.channel_id&&c.channel_id!==channel)||(m?.user&&m.user!==p.botUserId)||
    (m?.ts&&c.message_ts&&m.ts!==c.message_ts)||(m?.thread_ts&&c.thread_ts&&m.thread_ts!==c.thread_ts))return null;
  const select=a.action_id==='notex.select';
  if(a.type!==(select?'static_select':'button'))return null;
  return normalizeAction({type:'notex_action',team_id:payload.team?.id,user_id:payload.user?.id,channel_id:channel,
    message_ts:c.message_ts??m?.ts,thread_ts:c.thread_ts??m?.thread_ts,action_ts:a.action_ts,
    block_id:a.block_id,action_id:a.action_id,value:select?a.selected_option?.value:a.value},p);
}
