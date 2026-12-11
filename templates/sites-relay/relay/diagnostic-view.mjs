import {validDiagnostic,DIAGNOSTIC_IDLE_MS} from './diagnostic-protocol.mjs';
export const REPOSITORY_URL='https://github.com/I-Cubic-I/Notex';
export const DIAGNOSTIC_HELP_URL=REPOSITORY_URL+'/blob/main/docs/reference/pc-diagnostics.md';
export const ISSUE_URL=REPOSITORY_URL+'/issues/new';
const messages={
 ok:['마지막 진단 정상','마지막 메시지 처리 중 Codex와 기본 통신을 확인했습니다. 현재 상태나 모든 기능의 정상 동작을 보장하는 검사는 아닙니다.'],
 extension_unverified:['호환성 확인 필요','이 Codex 확장 버전은 현재 Notex에서 검증되지 않아 일부 기능이 제대로 동작하지 않을 수 있습니다. 최신 Notex를 확인하고, 계속 문제가 생기면 저장소에 Issue를 남겨 주세요.'],
 transport_removed:['연결 방식 변경 감지','이 Codex 확장에는 기존 Notex 통신 경로가 없습니다. 최신 설치 안내에 따라 로컬 브리지를 구성해 주세요.'],
 bridge_reload_required:['VS Code 다시 로드 필요','설치된 코드와 실행 중인 브리지의 버전·지원 기능이 다릅니다. 일부 기능이 제대로 동작하지 않을 수 있습니다. 진행 중인 작업을 마친 뒤 VS Code 창을 다시 로드해 주세요.'],
 bridge_not_running:['Codex 연결 확인 필요','응답하는 VS Code 브리지를 찾지 못했습니다. VS Code가 열려 있는지와 브리지 설정을 확인하세요. 설정 직후라면 작업을 마친 뒤 창을 다시 로드해 주세요.'],
 extension_not_found:['Codex 설치 확인 필요','이 PC의 기본 VS Code 설치에서 Codex 확장을 찾지 못했습니다. 설치 경로와 사용 중인 VS Code 환경을 확인해 주세요.'],
 extension_ambiguous:['Codex 설치 확인 필요','활성 Codex 설치를 하나로 확인하지 못했습니다. 설치·프로필 설정을 확인하고 진단 안내를 따라 주세요.'],
 extension_mismatch:['Codex 설치 정보 확인 필요','Codex의 설치 정보가 일치하지 않거나 읽을 수 없습니다. 확장 업데이트가 끝났는지 확인하고 다시 진단해 주세요.'],
 connection_unavailable:['Codex 연결 확인 필요','로컬 Codex 연결에 응답이 없습니다. VS Code와 브리지 상태를 확인하세요. 잠시 끊긴 경우 다음 진단에서 다시 확인합니다.'],
 diagnostic_timeout:['진단 시간 초과','Codex 연결 진단을 제시간에 마치지 못했습니다. 기존 작업은 그대로 두고 다음 진단을 기다리거나 PC에서 Doctor를 확인해 주세요.'],
 legacy_features_limited:['일부 기능 제한','구형 연결 방식으로 기본 연결을 확인했습니다. 모델·상태 관리 등 최신 기능을 사용하려면 설치 안내에 따라 브리지를 구성해 주세요.'],
 protocol_changed:['호환성 확인 필요','예상한 통신 응답과 달라 일부 기능이 제대로 동작하지 않을 수 있습니다. 최신 Notex로 확인하고 계속되면 Issue를 남겨 주세요.'],
 diagnostic_failed:['진단 확인 필요','PC에서 호환성 진단을 완료하지 못했습니다. 로컬 Doctor 결과를 확인하고, 최신 Notex에서도 계속되면 Issue를 남겨 주세요.'],
};
export function diagnosticView(device,now){
 if(!device.paired||device.revoked)return null;
 let report;try{report=JSON.parse(device.diagnostic_json);}catch{}
 if(!validDiagnostic(report)||!Number.isSafeInteger(device.diagnostic_checked_at)||device.diagnostic_checked_at<=0)return {tone:'neutral',label:'첫 메시지 진단 대기',description:'아직 진단 결과가 없습니다. 업데이트된 실행기는 첫 Notex 메시지를 처리할 때 진단합니다. 메시지가 없는 동안에는 검사하지 않습니다.',report:null,checkedAt:null,stale:false};
 const stale=!Number.isFinite(now)||now-device.diagnostic_checked_at>=DIAGNOSTIC_IDLE_MS||now<device.diagnostic_checked_at;
 const [label,description]=messages[report.code];
 const policy=' 진단은 메시지 처리 시에만 합니다. 7일 이상 메시지가 없다가 다시 사용하거나 실제 통신 오류가 발생하면 재확인합니다.';
 if(stale&&report.code==='ok')return {tone:'neutral',label:'이전 진단 정상',description:'마지막 기본 연결 검사는 정상이었습니다. 현재 Codex 상태를 뜻하지 않습니다.'+policy,report,checkedAt:device.diagnostic_checked_at,stale:true};
 return {tone:report.code==='ok'?'healthy':'warning',label,description:description+' 마지막 진단 결과입니다.'+policy,report,checkedAt:device.diagnostic_checked_at,stale};
}
