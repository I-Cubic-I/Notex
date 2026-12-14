# 4. 작업 PC 설치와 대화 연결

이 문서는 Windows용입니다. Linux에 VS Code Remote SSH로 접속한다면 [Linux 작업 PC 안내](04-linux.md)를 따르세요.

이 단계는 코드를 실행할 Windows PC마다 진행합니다. 수신기만 실행하는 PC에는 필요하지 않습니다. Site와 수신기를 아직 만들지 않았다면 **로컬 설치·Doctor까지만** 먼저 확인할 수 있습니다.

## 저장소 받기

Git이 설치된 사용자 PowerShell에서 실행합니다. 기존 `Notex` 폴더가 있으면 덮어쓰지 말고 다른 작업 폴더를 선택하세요.

```powershell
git clone https://github.com/I-Cubic-I/Notex.git
Set-Location -LiteralPath .\Notex
node.exe --version
node.exe tools/audit.mjs
```

Git 없이 GitHub의 Code → Download ZIP으로 받은 경우에는 압축을 풀고 그 폴더에서 시작합니다. 인터넷에서 내려받은 스크립트에 실행 제한이 걸렸다면 내용을 검토한 파일만 Windows 속성의 차단 해제 기능으로 해제하세요. 시스템 전체 실행 정책을 완화할 필요는 없습니다.

## 먼저 로컬 호환성 확인

로컬 VS Code에서 연결하려는 Codex 대화를 엽니다. 저장소 루트에서 실행합니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Install.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Manage.ps1 -Action Doctor
```

기본 설치 위치는 `%LOCALAPPDATA%\NotexRelay`입니다. `Doctor`는 로컬 연결을 확인하며 작업 프롬프트를 보내지 않습니다. 구형 확장 `26.908.40401`, `26.917.62051`, `26.1007.21434`는 기존 IPC 어댑터를 사용합니다. 버전 허용 목록만 수정해서 통과시키지 마세요.

확장 `26.1201.41126`처럼 기존 통신 경로가 제거되어 `IPC_TRANSPORT_UNAVAILABLE`이 나오면 로컬 브리지를 설정합니다. 이 기능은 **개발용 `chatgpt.cliExecutable` 설정**으로 VS Code가 실행하는 Codex를 연결하므로 향후 확장 변경 시 재검증이 필요합니다. 기본 Windows VS Code 설치와 기본 사용자 설정을 대상으로 하며, 별도 프로필·Insiders·portable 설치는 자동 구성 대상이 아닙니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Manage.ps1 -Action Bridge
```

브리지는 사용자 PATH 끝에 Notex 전용 폴더를 추가하고 VS Code의 `chatgpt.cliExecutable`을 `"codex"`로 설정합니다. 기존 Notex 경로는 확인 후 전환하며, 다른 사용자 지정 경로나 먼저 실행될 `codex.exe` 또는 `codex.com`이 있으면 설정을 중단합니다.

작업을 마친 뒤 **VS Code 창을 모두 닫고 시작 메뉴에서 다시 열어** 새 PATH를 적용하세요. 이후 `Doctor`로 확인합니다. 기존 PC 등록과 Site 토큰은 그대로 사용합니다. [다른 PC에서 Codex가 열리지 않을 때](../reference/codex-compatibility.md#다른-pc에서-codex가-열리지-않을-때)와 [원복 방법](../reference/codex-compatibility.md)을 참고하세요.

`Install.ps1 -InstallRoot <원하는 경로>`로 설치했다면 이후 `Connect.ps1`, `Manage.ps1`에도 같은 `-InstallRoot`를 전달합니다. 기존 파일이 다른 버전이면 설치 스크립트가 멈춥니다. 인증 정보·실행 기록을 보존한 상태에서 업그레이드를 검토하세요.

## PC 연결

자신의 Site와 서비스 접근 토큰이 준비되고 수신기가 동작하는지 확인합니다.

1. Site에 로그인해 **내 PC → 새 PC 연결**을 엽니다.
2. 구분하기 쉬운 PC 이름을 정하고 연결 코드를 만듭니다. 예: `Home PC`.
3. 사용자 PowerShell에서 아래 명령을 실행합니다. 주소는 자신의 Site 주소로 바꿉니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Connect.ps1 -SiteUrl https://YOUR-SITE-ORIGIN
```

보안 입력창에서 **작업 PC 연결 코드 → 기존 Site 서비스 접근 토큰** 순서로 입력합니다. Slack 토큰이나 수신기 코드를 입력하지 않습니다. 서비스 토큰을 아직 준비하지 않았다면 [Site 단계](02-sites.md)로 돌아갑니다.

등록되면 인증 정보는 해당 Windows 계정으로 암호화되고 에이전트가 숨김 창으로 시작합니다. Site에는 PC가 등록되고, PC 이름을 바탕으로 공개 Slack 채널이 생성되며 운영자가 초대됩니다. 채널 생성은 비동기이므로 Site의 채널 상태가 `ready`가 되는지 확인하세요. 한글 이름이나 같은 이름 때문에 실제 채널 이름에 정규화·접미사가 적용될 수 있습니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Manage.ps1 -Action Status
```

`paired: true`는 로컬 인증 파일이 있다는 뜻입니다. 서버에서 연결이 취소되었는지는 Site 상태도 함께 확인해야 합니다. **PC 등록만으로 Codex 대화가 Slack에 연결되지는 않습니다.**

## 스킬 등록과 대화 연결

Codex에서 설치와 사용자 범위 스킬 등록을 함께 요청할 수 있습니다.

> https://github.com/I-Cubic-I/Notex 의 README와 skills/notex-install/SKILL.md를 읽고 이 PC에 Notex를 설치해줘. notex-install, notex, notex-connect 스킬도 사용자 범위에 함께 등록해줘. 이미 연결되어 있다면 다시 등록하지 말고 상태를 확인해줘.

스킬을 인식하는 대화에서 다음 중 하나를 사용합니다.

- `$notex 이번 요청의 최종 결과를 한 번만 알려줘.`
- `$notex-connect 이 대화를 Slack에 연결해줘.`

스킬을 직접 복사하려면 `skills/notex-install`, `skills/notex`, `skills/notex-connect` **세 폴더 전체**를 자신의 Codex 사용자 스킬 폴더에 넣습니다. 기본 위치는 `%USERPROFILE%\.codex\skills`이며 `CODEX_HOME`을 따로 설정했다면 그 아래 `skills`를 사용합니다. 같은 이름이 이미 있으면 내용을 확인하고 백업한 뒤 교체합니다. 설치 스킬의 `assets`, `scripts`, `runtime-files.json`도 함께 필요합니다.

Codex가 현재 대화의 ID를 확인할 수 있으므로 대화 연결은 스킬 사용이 편합니다. 직접 연결할 경우에는 본인이 확인한 **정확한 대화 ID**를 지정합니다. 최근 대화 파일을 추측해 선택하지 않습니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\skills\notex-install\scripts\Manage.ps1 -Action Watch -ConversationId your-conversation-id -Title 'My project'
```

해당 PC의 Slack 채널에 대화 제목으로 루트 메시지가 생기면 그 **스레드 안에서 봇을 멘션**합니다. 예: `@Notex 현재 프로젝트를 한 문장으로 설명해줘. 파일은 수정하지 마.` 첫 검증은 실제 작업을 허용해도 되는 대화에서 사용자가 직접 진행하세요.

스레드의 후속 요청은 연결된 **동일한 VS Code 대화**에서 실행됩니다. PC 채널에 일반 메시지를 쓰는 것만으로 새 Codex 대화를 만드는 기능은 제공하지 않습니다. 실행 승인은 VS Code에서 처리하며, 적용된 대화 설정을 따릅니다.

`Mute`는 자동 완료 알림을 끄되 Slack의 명시적 후속 요청은 유지합니다. `Off`는 해당 대화의 새 Slack 요청도 막습니다. 이미 실행 중인 Codex 작업을 취소하는 명령은 아닙니다. 다른 대화와 공용 에이전트는 계속 유지됩니다.

다음은 [검증·재시작·문제 해결](05-operation.md)입니다.
