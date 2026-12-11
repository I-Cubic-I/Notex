# Linux Remote SSH 작업 PC 연결

기존 Notex Site와 Slack 수신기에 Linux 작업 PC를 추가하는 절차입니다. **초기 Linux 지원**이며, 격리된 Linux 환경에서 설치·권한·소켓·대화 연결 로직을 검증했습니다. 실제 Remote SSH의 Codex와 Slack 왕복은 연결할 PC에서 확인해야 합니다.

원격 Linux에 Node.js 24 이상과 VS Code Remote SSH의 Codex 확장이 필요합니다. x64/arm64용 확장 경로를 처리하며, 기본 VS Code Server 위치는 `~/.vscode-server`입니다. 수신기와 Site를 다시 만들 필요는 없습니다.

## 1. 원격 Linux에 설치

VS Code로 Linux에 Remote SSH 접속한 뒤 **원격 터미널**에서 실행합니다. 이미 받은 저장소가 있다면 그 폴더를 사용합니다.

```sh
git clone https://github.com/I-Cubic-I/Notex.git
cd Notex
node --version
node tools/audit.mjs
node skills/notex-install/scripts/install.mjs --register-skills
node skills/notex-install/scripts/manage.mjs status
```

에이전트는 기본적으로 `~/.local/share/notex`, 세 스킬은 `~/.codex/skills`에 설치됩니다. `XDG_DATA_HOME` 또는 `CODEX_HOME`을 설정했다면 그 위치를 따릅니다. 설치 위치를 바꾸려면 `--install-root /원하는/경로`를 설치와 이후 관리 명령에 동일하게 전달합니다. 기존 다른 버전이나 동명 스킬은 자동으로 덮어쓰지 않습니다.

## 2. 기존 Site에 PC 등록

접속용 컴퓨터의 브라우저에서 Site에 로그인하고 **내 PC → 새 PC 연결**에서 Linux PC 이름과 연결 코드를 만듭니다. 원격 터미널에서 실행합니다.

```sh
node skills/notex-install/scripts/manage.mjs connect --site-url https://YOUR-SITE-ORIGIN
```

**작업 PC 연결 코드 → 기존 Site 서비스 접근 토큰** 순서로 입력합니다. 입력 내용은 표시되지 않습니다. 이 명령은 사용자가 직접 입력할 수 있는 SSH 터미널에서 실행하며, 토큰을 Codex 채팅이나 명령 인수에 넣지 않습니다. Linux에는 브라우저나 Slack 토큰이 필요하지 않습니다.

Linux 인증 파일은 해당 사용자만 접근하도록 디렉터리 `0700`, 파일 `0600` 권한으로 저장합니다. Windows의 계정 암호화와 달리 **파일 권한으로 보호하며, 파일 자체를 암호화하지는 않습니다.**

등록 후 에이전트가 시작됩니다. Site에서 PC별 채널 상태를 확인하세요. PC 등록만으로 특정 Codex 대화가 연결되지는 않습니다.

## 3. 원격 Codex 연결 준비

Codex 확장이 VS Code의 **SSH 호스트 확장 목록**에 설치되어 있는지 확인한 뒤 실행합니다.

```sh
node skills/notex-install/scripts/manage.mjs bridge
```

출력된 `launcher` 경로를 다음 단계에서 사용합니다. 기본 경로는 `/home/YOU/.local/share/notex/.bridge-local/notex-codex`입니다. VS Code Server 위치를 변경했다면 `bridge --server-root /서버/경로`로 지정합니다.

현재 Codex 확장의 `chatgpt.cliExecutable`은 VS Code 전체에 적용되는 설정입니다. 원격 설정이나 일반 프로필로 구분할 수 없으므로, **설정 폴더가 분리된 Remote SSH 창**을 사용합니다. 이 방식은 접속용 PC의 기존 Windows Codex 연결 설정을 보존합니다. [VS Code 설정 범위](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration), [별도 사용자 데이터 디렉터리](https://code.visualstudio.com/docs/configure/command-line#_advanced-cli-options)

## 4. 접속용 PC에서 전용 VS Code 창 열기

이 단계는 **Linux 터미널이 아니라 VS Code 화면을 띄우는 컴퓨터**에서 진행합니다. 이 컴퓨터에도 저장소를 받되, 작업 PC 에이전트까지 설치할 필요는 없습니다.

Windows PowerShell에서 저장소 폴더를 열고 실행합니다. `my-linux`는 기존 SSH 별칭, 두 Linux 경로는 자신의 값으로 바꿉니다.

```powershell
$notexRemoteWindow = node .\skills\notex-install\scripts\remote-window.mjs `
  --ssh-host my-linux `
  --remote-folder /home/YOU/project `
  --bridge-launcher /home/YOU/.local/share/notex/.bridge-local/notex-codex | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Remote window preparation failed.' }
& code @($notexRemoteWindow.extensionArgs)
if ($LASTEXITCODE -ne 0) { throw 'Remote SSH extension installation failed.' }
& code @($notexRemoteWindow.codeArgs)
```

`code` 명령은 VS Code의 명령줄 실행 기능입니다. 다른 데스크톱 운영체제에서는 같은 Node 도우미가 반환하는 `extensionArgs`와 `codeArgs` 배열을 `code` 명령에 전달합니다. 도우미 자체는 SSH 인증을 변경하거나 창을 자동으로 닫지 않습니다.

기존 원격 대화에서 작업 중이라면 먼저 마칩니다. 새 창에서 **원래 Codex 대화**를 열고, 같은 대화를 열어 둔 이전 원격 창은 닫습니다. 동시에 두 프로세스가 같은 대화를 제어하도록 두지 않습니다. 이후에도 위 명령으로 전용 창을 열면 됩니다.

## 5. 대화 연결

새 창의 원격 터미널에서 확인합니다.

```sh
node ~/.codex/skills/notex-install/scripts/manage.mjs doctor
node ~/.codex/skills/notex-install/scripts/manage.mjs status
```

사용자 지정 스킬·설치 경로를 사용했다면 그 경로로 바꿉니다. `doctor`는 프롬프트를 보내지 않고 Codex 연결을 확인합니다. 연결된 원격 Codex 대화에서 `$notex-connect`를 호출하면 그 대화의 Slack 스레드를 만듭니다. 한 번만 알리려면 `$notex`를 사용합니다.

VS Code 창이나 원격 Codex 프로세스가 종료되면 해당 대화를 제어할 수 없습니다. 에이전트가 백그라운드에서 실행 중이라는 것만으로 편집기를 닫은 뒤에도 Codex가 계속 동작하는 것은 아닙니다.

## 실행 관리

```sh
node ~/.codex/skills/notex-install/scripts/manage.mjs start
node ~/.codex/skills/notex-install/scripts/manage.mjs stop
node ~/.codex/skills/notex-install/scripts/manage.mjs run
```

`run`은 시작 오류를 확인할 때 쓰는 전경 실행입니다. 실행 중인 에이전트가 있다면 중복으로 시작하지 않습니다. 재부팅 후에는 `start`로 다시 시작하며 자동 시작 서비스는 등록하지 않습니다.

`stale_lock`일 때 `recover`는 기록된 프로세스가 사라졌음을 확인하고 잠금 파일만 제거합니다. 저널과 등록 정보는 보존합니다. `unverified_lock`은 프로세스 확인이 필요하며 강제로 종료하지 않습니다.

연결 도중 `Enrollment was not confirmed`가 나오면 Site에서 PC가 생성됐는지 먼저 확인합니다. `.agent-local/enrollment.json`이 남아 있는 동안 자동 재등록하지 않습니다. 등록을 취소하고 다시 연결해야 할 경우 기존 부분 상태를 보관한 뒤 복구 절차를 진행합니다.

브리지만 끄려면 `bridge-disable`을 실행하고 작업 종료 후 원격 창을 다시 로드합니다. 준비된 실행 파일은 기본 Codex로 전달하며 PC 등록과 대화 기록은 남습니다.
