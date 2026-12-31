"use client";
import { useCallback, useEffect, useState } from "react";
import { hasRecentHeartbeat } from "../relay/presence.mjs";
import { Laptop, Network, Link2, RefreshCw, Plus, ShieldCheck, Radio, Copy, Check, ArrowUpRight } from "lucide-react";
import {DeviceDiagnostic,type DiagnosticDevice} from './device-diagnostic';
import {diagnosticView} from '../relay/diagnostic-view.mjs';

type Device=DiagnosticDevice&{id:string;local_reconnect?:number;name:string;last_seen:number|null;revoked:number;paired:number;channel_name?:string;channel_id?:string;channel_state?:string;channel_error?:string};
type Receiver=Device&{socket_connected:number;pending_count:number;failed_count:number};
type Session={id:string;device_id:string;title:string;mode:string;channel_id:string;root_ts:string|null};
type Job={id:string;device_id:string;session_id:string;state:string;error:string|null;updated_at:number};
type Delivery={id:string;session_id:string;state:string;error:string|null};
type Snapshot={now:number;slackConfigured:boolean;slackTransport:string;receivers:Receiver[];devices:Device[];sessions:Session[];jobs:Job[];deliveries:Delivery[]};
type Identity={userId:string|null;admin:boolean;configured:boolean;slackConfigured:boolean};
const labels:Record<string,string>={queued:'PC 연결 대기',rejected:'다른 작업 진행 중',claimed:'전달 중',running:'작업 중',uncertain:'PC 확인 필요',completed:'완료',failed:'실패',cancelled:'해제됨',pending:'전송 대기',sending:'전송 중',watch:'계속 알림',once:'한 번 알림',mute:'자동 알림 꺼짐',off:'연결 해제'};
const date=(v:number)=>new Date(v).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
function ChannelStatus({device,busy,mutate}:{device:Device;busy:boolean;mutate:(action:string,body:unknown)=>Promise<unknown>}) {
  const [channelId,setChannelId]=useState('');
  if(!device.paired)return null;
  const state=device.channel_state;
  const status:Record<string,string>={pending:'채널 생성 대기',creating:'채널 생성 중',inviting:'내 계정 초대 중',ready:'공개 채널 연결됨',failed:'채널 설정 확인 필요',uncertain:'채널 생성 결과 확인 필요'};
  return <div className="pc-channel"><p>{device.channel_id?<a href={'https://slack.com/app_redirect?channel='+encodeURIComponent(device.channel_id)} target="_blank" rel="noreferrer">#{device.channel_name}</a>:device.channel_name?'#'+device.channel_name:'Slack 채널 준비 중'}</p>
    {state&&<small>{status[state]||state}</small>}
    {device.channel_error&&<small className="error-code">{device.channel_error==='missing_scope'?'Slack 채널 권한을 추가하고 앱을 재설치해 주세요.':device.channel_error}</small>}
    {state==='failed'&&<button className="text-button" disabled={busy} onClick={()=>void mutate('retry-channel',{id:device.id})}>설정 확인 후 다시 시도</button>}
    {state==='uncertain'&&<form onSubmit={async e=>{e.preventDefault();if(await mutate('resolve-channel',{id:device.id,channelId:channelId.trim()}))setChannelId('');}}><p>Slack에서 같은 이름의 채널을 확인한 뒤 채널 ID를 입력하세요. 봇이 만든 공개 채널인지 확인해 연결합니다.</p><label className="sr-only" htmlFor={'channel-'+device.id}>확인한 Slack 채널 ID</label><input id={'channel-'+device.id} placeholder="C로 시작하는 채널 ID" value={channelId} onChange={e=>setChannelId(e.target.value)} pattern="C[A-Z0-9]+" required/><button className="text-button" disabled={busy||!channelId.trim()}>채널 확인 후 연결</button></form>}
  </div>;
}
async function api<T>(path:string, body?:unknown):Promise<T> {
  const r=await fetch('/api/relay/'+path,{cache:'no-store',...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  if(!r.ok) throw new Error(r.status===403?'관리자 계정으로 로그인해 주세요.':'요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  return await r.json() as T;
}
export default function Dashboard() {
  const [identity,setIdentity]=useState<Identity|null>(null),[snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[name,setName]=useState('');
  const [clock,setClock]=useState(0),[receivedAt,setReceivedAt]=useState(0);
  const [receiverName,setReceiverName]=useState(''),[receiverPairing,setReceiverPairing]=useState<{code:string;expiresAt:number}|null>(null);
  const [pairing,setPairing]=useState<{code:string;expiresAt:number}|null>(null),[copied,setCopied]=useState(false);
  const refresh=useCallback(async()=>{setClock(Date.now());try{const who=await api<Identity>('identity');setIdentity(who);if(who.admin){setSnapshot(await api<Snapshot>('admin/snapshot'));const received=Date.now();setReceivedAt(received);setClock(received);}setError('');}catch(e){setError((e as Error).message);}},[]);
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),15000);return()=>clearInterval(timer);},[refresh]);
  async function mutate<T=unknown>(action:string,body:unknown){setBusy(true);try{const value=await api<T>('admin/'+action,body);await refresh();return value;}catch(e){setError((e as Error).message);return null;}finally{setBusy(false);}}
  const devices=snapshot?.devices.filter(d=>!d.revoked)||[], online=devices.filter(d=>d.paired && hasRecentHeartbeat(d.last_seen,snapshot!.now)).length;
  const active=snapshot?.jobs.filter(j=>['queued','claimed','running'].includes(j.state)).length||0;
  const diagnosticNow=snapshot?snapshot.now+Math.max(0,clock-receivedAt):clock;
  const concerns=(snapshot?.jobs.filter(j=>j.state==='uncertain').length||0)+(snapshot?.deliveries.filter(d=>['failed','uncertain'].includes(d.state)).length||0)+devices.filter(d=>['failed','uncertain'].includes(d.channel_state||'')).length+devices.filter(d=>diagnosticView(d,diagnosticNow)?.tone==='warning').length;
  return <div className="shell">
    <aside className="rail"><a className="brand" href="/"><span className="brand-icon"><Network size={23}/></span>Notex<span className="edition">RELAY</span></a>
      <div className="rail-label">WORKSPACE</div><a className="nav active" href="#devices"><Laptop size={18}/>내 PC</a><a className="nav" href="#sessions"><Link2 size={18}/>연결된 대화</a><a className="nav" href="#activity"><Radio size={18}/>최근 작업</a>
      <div className="rail-foot"><ShieldCheck size={19}/><div>실행은 내 PC에서<small>중계와 작업 실행을 분리합니다.</small></div></div>
    </aside>
    <main><header><span>내 작업 공간 <span className="slash">/</span> PC 연결</span><div className="header-actions"><span className="pill">실험 버전</span><a href={identity?.userId?'/signout-with-chatgpt?return_to=/':'/signin-with-chatgpt?return_to=/'} target="_top">{identity?.userId?'로그아웃':'ChatGPT로 로그인'}<ArrowUpRight size={14}/></a></div></header>
      <div className="content"><section className="intro"><div><div className="eyebrow">YOUR COMPUTERS, CONNECTED</div><h1>어디서 요청해도,<br className="mobile"/> 실행은 내 PC에서.</h1><p>Slack에서 보낸 요청을 연결된 PC의 Codex 대화로 전달합니다.</p></div><button className="secondary" onClick={()=>void refresh()} disabled={busy}><RefreshCw size={16}/>새로고침</button></section>
      {error&&<div className="notice error" role="alert">{error}</div>}
      {!identity?<div className="notice">연결 상태를 확인하고 있습니다.</div>:!identity.userId?<div className="setup panel"><ShieldCheck size={30}/><h2>내 PC를 연결할 준비가 됐나요?</h2><p>ChatGPT 계정으로 로그인하면 등록한 기기와 작업 상태를 확인할 수 있습니다.</p><a className="primary" target="_top" href="/signin-with-chatgpt?return_to=/">ChatGPT로 로그인</a></div>:!identity.admin?<div className="setup panel"><ShieldCheck size={30}/><h2>{identity.configured?'관리자 전용 공간입니다.':'관리자 연결을 마무리해 주세요.'}</h2><p>{identity.configured?'이 Site에 등록한 관리자 계정으로 로그인해 주세요.':'Site 설정의 NOTEX_ADMIN_USER_ID에 아래 사용자 ID를 등록하고 다시 배포하면 관리 화면이 열립니다.'}</p>{!identity.configured&&<code className="user-id">{identity.userId}</code>}</div>:<>
      <section className="metrics"><div className="metric"><span>연결된 PC</span><strong>{online}<small> / {devices.length}</small></strong><div>최근 2분 이내 응답 기준</div></div><div className="metric"><span>진행 중인 요청</span><strong>{active}<small>건</small></strong><div>각 PC의 원래 대화에서 실행</div></div><div className="metric"><span>확인이 필요한 항목</span><strong className={concerns?'amber':''}>{concerns}<small>건</small></strong><div>실행 또는 전송 결과 확인</div></div></section>
      {!snapshot?.slackConfigured&&<div className="notice"><strong>Slack 연결 전입니다.</strong> 사용할 Slack 봇의 인증 정보와 허용할 계정·채널을 Site 설정에 등록해 주세요.</div>}
      <section id="receivers" className="section"><div className="section-heading"><div><h2>Slack 수신기</h2><p>상시 켜진 PC에서 Slack 요청을 접수합니다. 코딩 작업은 아래에 등록한 PC에서 실행합니다.</p></div></div>
      {snapshot?.slackTransport==='http'?<div className="notice">HTTP 수신 모드입니다. Socket Mode 수신기를 사용하려면 Site 설정을 전환해 주세요.</div>:<div className="device-grid">{snapshot?.receivers.filter(r=>!r.revoked).map(r=>{const recent=Boolean(r.paired&&hasRecentHeartbeat(r.last_seen,snapshot.now));return <article className="device panel" key={r.id}><div className="device-top"><span className="computer"><Radio size={25}/></span><span className={'status '+(recent&&r.socket_connected?'online':'')}>{recent?(r.socket_connected?'Slack 연결됨':'Slack 재연결 중'):r.paired?'오프라인':'등록 대기'}</span></div><h3>{r.name}</h3><p>전달 대기 {r.pending_count}건 · 확인 필요 {r.failed_count}건</p><footer><span>{r.last_seen?date(r.last_seen)+' KST':'수신기를 연결해 주세요.'}</span><button className="text-button" disabled={busy} onClick={()=>{if(confirm('이 수신기의 접수 권한을 해제할까요? 로컬에 남은 요청은 전달할 수 없게 됩니다.'))void mutate('revoke-receiver',{id:r.id});}}>연결 해제</button></footer></article>})}
      <form className="pair-card panel" onSubmit={async e=>{e.preventDefault();const value=await mutate<{code:string;expiresAt:number}>('pair-receiver',{name:receiverName});if(value){setReceiverPairing(value);setReceiverName('');}}}><span className="computer add"><Plus size={25}/></span><h3>수신기 연결</h3><p>상시 켜둘 PC의 이름을 입력하세요.</p><label className="sr-only" htmlFor="receiver-name">수신기 이름</label><input id="receiver-name" placeholder="예: 상시 수신 PC" maxLength={80} value={receiverName} onChange={e=>setReceiverName(e.target.value)} required/><button className="primary" disabled={busy||!receiverName.trim()}>수신기 코드 만들기</button></form></div>}
      {receiverPairing&&<div className="pairing panel"><div><h3>수신기 연결 코드</h3><p>receiver/scripts/Pair.ps1의 보안 입력창에 붙여 넣으세요. {date(receiverPairing.expiresAt)} KST에 만료됩니다.</p></div><code>{receiverPairing.code}</code><button className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(receiverPairing.code);}catch{setError('코드를 직접 선택해 복사해 주세요.');}}}><Copy size={16}/>코드 복사</button><button className="text-button" onClick={()=>setReceiverPairing(null)}>닫기</button></div>}
      </section>
      <section id="devices" className="section"><div className="section-heading"><div><h2>내 PC</h2><p>PC를 연결하면 PC 이름의 공개 Slack 채널이 만들어집니다. 대화마다 그 안에 스레드가 연결됩니다.</p></div><span className="count">{devices.length}</span></div>
      <div className="device-grid">{devices.map(d=>{const live=Boolean(d.paired&&hasRecentHeartbeat(d.last_seen,snapshot!.now));return <article className="device panel" key={d.id}><div className="device-top"><span className="computer"><Laptop size={25}/></span><span className={'status '+(live?'online':'')}>{live?'연결됨':d.paired?'오프라인':'등록 대기'}</span></div><h3>{d.name}</h3><p>{snapshot?.sessions.filter(s=>s.device_id===d.id&&s.mode!=='off').length||0}개 대화 연결</p><DeviceDiagnostic device={d} now={diagnosticNow}/><ChannelStatus device={d} busy={busy} mutate={mutate}/><footer><span>{d.last_seen?date(d.last_seen)+' KST':'PC 실행기를 연결해 주세요.'}</span><button className="text-button" disabled={busy} onClick={()=>{if(confirm('이 PC의 연결을 해제할까요? 이미 실행 중인 Codex 작업은 중단되지 않습니다.'))void mutate('revoke',{id:d.id});}}>연결 해제</button></footer></article>})}
      <form className="pair-card panel" onSubmit={async e=>{e.preventDefault();const value=await mutate<{code:string;expiresAt:number}>('pair',{name});if(value){setPairing(value);setCopied(false);setName('');}}}><span className="computer add"><Plus size={25}/></span><h3>새 PC 연결</h3><p>구분하기 쉬운 이름을 입력해 주세요.</p><label className="sr-only" htmlFor="pc-name">PC 이름</label><input id="pc-name" placeholder="예: 집 데스크톱" maxLength={80} value={name} onChange={e=>setName(e.target.value)} required/><button className="primary" disabled={busy||!name.trim()}>연결 코드 만들기</button></form></div>
      {pairing&&<div className="pairing panel"><div><h3>PC에서 연결 코드를 입력하세요.</h3><p>Pair.ps1의 보안 입력창에 붙여 넣으세요. {date(pairing.expiresAt)} KST에 만료되며 한 번만 사용할 수 있습니다.</p></div><code>{pairing.code}</code><button className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(pairing.code);setCopied(true);}catch{setError('코드를 직접 선택해 복사해 주세요.');}}}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'복사됨':'코드 복사'}</button><button className="text-button" onClick={()=>setPairing(null)}>닫기</button></div>}
      </section>
      <section className="section" id="sessions"><div className="section-heading"><div><h2>연결된 대화</h2><p>각 Slack 스레드는 지정된 PC의 대화 한 개에 연결됩니다.</p></div></div><div className="panel table-wrap"><table><thead><tr><th>대화</th><th>실행할 PC</th><th>알림</th><th>Slack 연결</th></tr></thead><tbody>{snapshot?.sessions.map(s=><tr key={s.id}><td className="title-cell">{s.title}</td><td>{snapshot.devices.find(d=>d.id===s.device_id)?.name||'등록 해제된 PC'}</td><td>{labels[s.mode]||s.mode}</td><td>{s.mode==='off'?(devices.find(d=>d.id===s.device_id)?.local_reconnect?'작업 PC에서 다시 연결':'연결 해제'):s.root_ts?'스레드 연결됨':'첫 메시지 전송 대기'}</td></tr>)}</tbody></table>{!snapshot?.sessions.length&&<div className="empty"><Link2 size={25}/><h3>아직 연결된 대화가 없어요.</h3><p>PC 실행기의 watch 또는 once 명령으로 원하는 Codex 대화를 등록해 주세요.</p></div>}</div></section>
      <section className="section" id="activity"><div className="section-heading"><div><h2>최근 작업</h2><p>요청 내용은 이 목록에 표시하지 않습니다.</p></div></div><div className="panel table-wrap"><table><thead><tr><th>대화</th><th>진행 상태</th><th>업데이트 · KST</th><th>관리</th></tr></thead><tbody>{snapshot?.jobs.map(j=><tr key={j.id}><td>{snapshot.sessions.find(s=>s.id===j.session_id)?.title||'대화'}</td><td><span className={'badge '+j.state}>{labels[j.state]||j.state}</span>{j.error&&<small className="error-code">{j.error}</small>}</td><td>{date(j.updated_at)}</td><td>{['uncertain','running','claimed','queued'].includes(j.state)&&<button className="text-button" disabled={busy} onClick={()=>{if(confirm('PC에서 이 작업이 더 이상 실행 중이지 않음을 확인했나요? 이 동작은 Codex 작업을 취소하지 않고 중계기의 대기 상태만 해제합니다.'))void mutate('resolve-job',{id:j.id,confirmedStopped:true});}}>PC 확인 후 해제</button>}</td></tr>)}</tbody></table>{!snapshot?.jobs.length&&<div className="empty compact"><Radio size={24}/><p>Slack에서 첫 요청을 보내면 여기에 표시됩니다.</p></div>}</div></section>
      {!!snapshot?.deliveries.length&&<section className="section"><h2>Slack 전송 상태</h2><div className="panel delivery-list">{snapshot.deliveries.map(d=><div key={d.id}><span>{snapshot.sessions.find(s=>s.id===d.session_id)?.title||'대화'}</span><span>{labels[d.state]||d.state}{d.error?' · '+d.error:''}</span></div>)}</div></section>}
      </>}
      <div className="page-footer"><span>Notex Relay</span><span>PC의 Codex가 작업하고, Relay가 연결합니다.</span></div></div>
    </main>
  </div>;
}
