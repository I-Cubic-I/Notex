# Notex

Slack에서 각 Windows PC의 VS Code Codex 대화에 후속 작업을 요청하고, 결과를 같은 Slack 스레드에서 받는 개인용 도구입니다. 코딩 작업은 해당 PC에서 실행합니다.

이 저장소는 **이미 운영 중인 Notex Relay에 작업 PC를 연결하기 위한 설치 패키지**입니다. Slack 수신기와 비공개 Sites 중계기는 운영자가 먼저 준비해야 합니다. 여기에 개인 Site 주소, Slack 토큰, PC 토큰, 연결 코드, 대화 기록은 포함하지 않습니다.

## 새 PC에서 대화로 설치

로컬 Windows의 VS Code Codex 대화에 다음과 같이 요청하세요.

> https://github.com/I-Cubic-I/Notex 의 README와 skills/notex-install/SKILL.md를 읽고 이 PC에 Notex를 설치해줘. notex-install, notex, notex-connect 스킬도 사용자 범위에 함께 등록해줘.

Codex는 실행기를 설치하고 연결 절차를 안내합니다. 최초 인증 때에는 사용자가 브라우저에서 비공개 Site에 로그인해 **내 PC → 새 PC 연결** 코드를 만들고, 별도의 PowerShell 보안 입력창에 코드와 Site 서비스 접근 토큰을 입력해야 합니다. 토큰을 Codex 대화에 붙여 넣지 마세요. 설치에 Slack 봇 토큰이나 앱 토큰은 필요하지 않습니다.

설치된 스킬을 인식한 다음 대화에서 원하는 작업 대화를 열고 요청하세요.

> $notex 이번 작업 결과를 한 번만 알려줘.

또는 대화의 알림을 계속 유지하려면:

> $notex-connect 이 대화를 Slack에 연결해줘.

| 스킬 | 역할 |
| --- | --- |
| `$notex` | 현재 요청의 최종 결과를 한 번 알림 |
| `$notex-connect` | 대화의 알림·Slack 후속 요청 연결 유지, 음소거·해제 |
| `$notex-install` | 실행기 설치, PC 페어링, 시작·상태·호환성 진단 |

세 스킬은 같은 Relay 실행기를 공유합니다. 이 저장소의 `notex`·`notex-connect`는 새 Sites 방식용이며, 이전 로컬 서버용 동명 스킬을 복원하지 않습니다. 기존 스킬이 있는 PC에서는 내용을 확인하고 백업한 뒤 새 버전으로 교체하세요. 이전 `notex-relay` 스킬의 설치 역할은 `notex-install`로 옮겼습니다. 새 PC의 Codex에는 이전 대화 내역이 필요하지 않습니다.

## 구성과 요구 사항

| 구성 | 실행 위치 |
| --- | --- |
| Slack Socket Mode 수신기 | 상시 켜진 PC 한 대. 이 패키지에 포함하지 않음 |
| 비공개 Sites Relay | PC 등록·채널·요청 대기열을 관리하는 기존 Site |
| 작업 PC 에이전트 | 작업할 각 PC. 이 패키지로 설치 |
| Codex 스킬 | 작업 PC의 사용자 스킬 폴더. 설치와 대화 연결을 안내 |

- Windows, PowerShell 5.1 이상, Node.js 24 이상, 로컬 VS Code Codex 확장이 필요합니다. 실행기에는 npm 설치가 필요하지 않습니다.
- 현재 IPC 어댑터가 검증한 확장 버전은 `26.908.40401`, `26.917.62051`, `26.1007.21434`입니다. 다른 버전은 진단에서 차단합니다. 버전 검사를 임의로 해제하지 마세요.
- Codex Cloud, WSL, SSH 원격 대화는 지원하지 않습니다. PC와 VS Code, 에이전트가 실행 중이어야 합니다.
- 연결된 작업 PC 이름으로 Slack 공개 채널을 만들고, Codex 대화마다 별도 스레드를 사용합니다. 이 동작에는 해당 기능을 지원하는 Relay가 필요합니다.
- 기본 설치 위치는 `%LOCALAPPDATA%\NotexRelay`입니다. `.agent-local`에는 해당 Windows 계정으로 암호화한 인증 정보와 실행 기록을 보관합니다. 다른 PC에 복사하지 마세요.
- 연결 완료 후 에이전트는 숨김 창으로 시작합니다. Windows 재부팅·로그오프 이후에는 `$notex-install 실행기를 시작해줘`로 다시 시작합니다. 이 패키지는 부팅 작업을 자동 등록하지 않습니다.

## 수동 실행과 상태

아래 명령은 저장소 루트에서 실행합니다. `InstallRoot`를 지정했다면 이후 명령에도 같은 값을 사용하세요.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Install.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Manage.ps1 -Action Status
```

Site 주소는 사용자가 자신의 주소를 지정합니다. 다음 명령은 사용자가 볼 수 있는 PowerShell 창에서 실행해야 합니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Connect.ps1 -SiteUrl https://YOUR-SITE-ORIGIN
```

이미 연결한 PC에서는 `Manage.ps1 -Action Start`로 실행기를 시작합니다. `Doctor`는 로컬 Codex IPC 연결만 확인하며 프롬프트를 보내지 않습니다. `Watch`, `Once`, `Mute`, `Off`는 현재 Codex 도구 환경의 `CODEX_THREAD_ID`를 사용하거나 사용자가 명시한 `-ConversationId`를 사용합니다. `-Title`은 대화 제목을 지정합니다.

`Mute`는 자동 완료 알림을 끄고 Slack 멘션 요청은 유지합니다. `Off`는 해당 대화의 새 요청도 차단합니다. 다른 대화와 공용 에이전트는 유지합니다. 설치·PC 등록만으로 특정 대화의 알림을 켜지 않습니다.

## 배포와 개인 정보

공개 파일 목록과 SHA-256은 `release-files.json`에 있습니다. `node tools/audit.mjs`로 허용 목록 밖의 파일, 변경된 파일, 알려진 인증 토큰 형식과 개인 경로를 검사할 수 있습니다. 체크섬은 손상·혼입 검사이며 배포자 서명을 대신하지 않습니다. 신뢰하는 저장소의 버전으로 설치하세요.

`.local`, `.agent-local`, `.receiver-local`, `.env`, 인증 파일, 로그, 실행 DB는 게시 대상이 아닙니다. GitHub 접근 권한과 Notex 사용 권한은 별개이며, 사용 권한은 비공개 Site와 PC별 인증으로 확인합니다.

이 패키지는 에이전트·설치 스크립트와 스킬만 제공합니다. Slack 토큰 발급, Site 서비스 토큰 신규 발급, 수신기 설치, 서버 배포, 기존 Notex의 설정 교체는 수행하지 않습니다. 진행 질문·파일 첨부·이모지 조작 등 기존 구현의 모든 기능을 포함하지 않습니다.
