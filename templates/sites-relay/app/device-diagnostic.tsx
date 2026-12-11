"use client";
import {AlertTriangle,CheckCircle2,Info} from 'lucide-react';
import {diagnosticView,DIAGNOSTIC_HELP_URL,REPOSITORY_URL,ISSUE_URL} from '../relay/diagnostic-view.mjs';
export type DiagnosticDevice={paired:number;revoked:number;diagnostic_json?:string|null;diagnostic_checked_at?:number|null};
export function DeviceDiagnostic({device,now}:{device:DiagnosticDevice;now:number}){
 const view=diagnosticView(device,now);if(!view)return null;
 const Icon=view.tone==='warning'?AlertTriangle:view.tone==='healthy'?CheckCircle2:Info;
 return <details className={'pc-diagnostic '+view.tone} onKeyDown={event=>{if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
  <summary title={view.description}><Icon size={17} aria-hidden="true"/><span>{view.label}</span><span className="sr-only"> · 진단 안내 펼치기</span></summary>
  <div className="diagnostic-detail"><p>{view.description}</p>
   {view.report&&<dl><div><dt>설치된 Codex 확장</dt><dd>{view.report.extensionVersion??'확인 불가'}</dd></div><div><dt>실행 중인 확장</dt><dd>{view.report.runningVersions.join(', ')||'확인 불가'}</dd></div><div><dt>진단 코드</dt><dd>{view.report.code}</dd></div></dl>}
   {view.checkedAt&&<p className="diagnostic-time">마지막 확인 {new Date(view.checkedAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})} KST</p>}
   <div className="diagnostic-links"><a href={DIAGNOSTIC_HELP_URL} target="_blank" rel="noopener noreferrer">해결 방법</a><a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">최신 Notex 확인</a><a href={ISSUE_URL} target="_blank" rel="noopener noreferrer">I-Cubic-I/Notex에 Issue 작성</a></div>
   <p className="diagnostic-note">Issue에는 진단 코드·버전·재현 방법만 적어 주세요. 토큰과 대화 내용은 포함하지 마세요.</p>
  </div>
 </details>;
}
