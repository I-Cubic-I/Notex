const icons={start:'🚀',info:'ℹ️',step:'✅',warning:'⚠️',done:'🏁',failed:'❌'};
const mentions={milestones:['step','done','failed'],result:['done','failed'],failure:['failed'],none:[]};

// The Slack channel, thread and only allowed user mention come from the Site.
// All caller-provided strings remain literal even if they contain Slack markup.
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export function renderEvent({alias,mention,pcName,runId,kind,title,detail,progress},owner) {
  const ping=mentions[mention].includes(kind);
  const heading=icons[kind]+' '+alias+' · '+(progress?progress.join('/')+' ':'')+title;
  const elements=[
    ...(ping?[{type:'user',user_id:owner},{type:'text',text:' '}]:[]),
    {type:'text',text:heading,style:{bold:true}},
    {type:'text',text:detail?'\n'+detail+'\n':'\n'},
    {type:'text',text:runId,style:{code:true}},
    {type:'text',text:' · '+pcName},
  ];
  const text=(ping?'<@'+owner+'> ':'')+escape([heading,runId+' · '+pcName,detail].filter(Boolean).join('\n'));
  return {text,blocks:[{type:'rich_text',elements:[{type:'rich_text_section',elements}]}]};
}

// Only a definite refusal (rate limit) is safe to replay automatically.
// An interrupted network request may already have produced a visible post.
export async function sendSlackEvent({fetch,env,target,event}) {
  const {text,blocks}=renderEvent({...JSON.parse(event.payload),alias:target.alias,mention:target.mention,
    pcName:target.name,runId:event.run_id},env.SLACK_OWNER_USER_ID);
  const response=await fetch('https://slack.com/api/chat.postMessage',{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(15_000),
    headers:{'content-type':'application/json',authorization:'Bearer '+env.SLACK_BOT_TOKEN},
    body:JSON.stringify({channel:target.channel_id,thread_ts:target.root_ts,text,blocks,
      mrkdwn:true,parse:'none',unfurl_links:false,unfurl_media:false}),
  });
  if(response.status===429){
    const seconds=Number(response.headers.get('retry-after'));
    const delay=(Number.isFinite(seconds)&&seconds>0?Math.ceil(seconds):30)*1000;
    return {state:'pending',error:'rate_limited',delay};
  }
  if(!response.ok&&response.status!==400)throw new Error('send_unconfirmed');
  const result=await response.json();
  if(result.ok===false)return {state:'failed',error:/^[a-z_]{1,80}$/.test(result.error||'')?result.error:'slack_rejected'};
  if(!response.ok||result.ok!==true||result.channel!==target.channel_id||!/^\d+\.\d+$/.test(result.ts||''))throw new Error('send_unconfirmed');
  return {state:'sent',ts:result.ts,text,blocks};
}
