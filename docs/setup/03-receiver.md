# 3. Slack 수신기 설치와 시작

수신기는 상시 켜둘 Windows PC 한 대에서 실행합니다. Slack에 나가는 WebSocket 연결을 만들고, 받은 요청을 자신의 비공개 Site에 전달합니다. 이 PC에 VS Code나 Codex가 없어도 됩니다. 다른 PC에서 코드 작업을 실행하려면 그 PC에는 별도의 작업 에이전트가 필요합니다.

필요한 것은 Node.js 24 이상, 자신의 Site 주소, **수신기 연결 코드**, Site 서비스 접근 토큰, Slack App-Level Token입니다. Bot Token은 이미 Site에 설정했으므로 수신기에 입력하지 않습니다.

## 파일 준비

[저장소를 내려받고 검사](04-work-pc.md)한 뒤, 저장소 루트의 PowerShell에서 다음 명령으로 템플릿을 별도 설치 폴더에 복사합니다. 기존 설치가 있으면 덮어쓰지 않고 멈춥니다.

```powershell
$receiverHome = Join-Path $env:LOCALAPPDATA 'NotexSocketReceiver'
if (Test-Path -LiteralPath $receiverHome) {
    throw 'Receiver directory already exists. Inspect the existing installation first.'
}
Copy-Item -LiteralPath '.\templates\sites-relay' -Destination $receiverHome -Recurse
node.exe --version
```

복사된 전체 템플릿 중 수신기는 `receiver/`와 `relay/ingress.mjs`만 사용합니다. **수신기 실행에는 `npm install`이나 Site 빌드가 필요하지 않습니다.** 더 작은 묶음이 필요하면 별도로 복사한 템플릿에서 `scripts/package-receiver.ps1`을 실행해 소스 파일만 들어 있는 ZIP을 만들 수 있습니다. 운영 데이터는 포함하지 않습니다.

## 연결

1. 브라우저에서 자신의 Site에 로그인합니다.
2. **Slack 수신기 → 수신기 코드 만들기**에서 이름을 정하고 코드를 만듭니다. **내 PC → 새 PC 연결**의 코드는 이 용도가 아닙니다.
3. 같은 Windows 계정의 사용자 PowerShell 창에서 아래 명령을 실행합니다. 주소 자리표시자는 자신의 Site 주소로 바꿉니다.

```powershell
$receiverHome = Join-Path $env:LOCALAPPDATA 'NotexSocketReceiver'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$receiverHome\receiver\scripts\Pair.ps1" -SiteUrl https://YOUR-SITE-ORIGIN
```

입력 순서는 **수신기 연결 코드 → 기존 Site 서비스 접근 토큰 → Slack App-Level Token**입니다. 모두 가려진 입력으로 받습니다. App-Level Token에는 `connections:write` 권한이 있어야 합니다. [Socket Mode 토큰](https://docs.slack.dev/apis/events-api/using-socket-mode/)

성공하면 `Receiver paired`가 표시됩니다. 인증 정보는 설치 폴더의 `.receiver-local`에 현재 Windows 계정으로 암호화하여 저장합니다. 다른 계정이나 다른 PC에 이 폴더를 복사해 재사용하지 않습니다. 이 단계에서는 아직 Slack 연결을 열지 않습니다.

## 시작

사용자가 볼 수 있는 PowerShell 창에서 실행합니다.

```powershell
$receiverHome = Join-Path $env:LOCALAPPDATA 'NotexSocketReceiver'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$receiverHome\receiver\scripts\Start.ps1"
```

이 명령은 수신기가 동작하는 동안 반환하지 않습니다. 창을 유지하세요. 같은 앱의 기존 수신기가 있다면 먼저 정상 종료하여 한 수신기만 실행합니다. 자동 재연결은 포함하지만 Windows 재부팅 뒤 시작하는 작업은 등록하지 않습니다.

Site의 수신기 상태가 최근 연결로 갱신되고 **Socket 연결됨**으로 표시되는지 확인합니다. 상태 갱신에는 약 30초가 걸릴 수 있습니다. 봇이 참여한 기본 채널에서 `/notex-relay status`를 실행하면 아직 PC가 없다는 응답 또는 연결된 PC 목록이 나와야 합니다.

Socket Mode에서는 이 수신기가 Slack 쪽으로 연결하므로 Caddy 설정, 공개 Request URL, 공유기 포트 전달을 추가할 필요가 없습니다. 회사 네트워크가 외부 HTTPS·WebSocket을 제한한다면 그 연결은 허용되어야 합니다. [Slack 통신 방식](https://docs.slack.dev/apis/events-api/using-socket-mode/)

## Codex에게 맡기는 경우

> Notex 저장소의 docs/setup/03-receiver.md를 읽고 이 PC에 Slack Socket Mode 수신기를 설치해줘. 내 Site 주소는 별도로 알려줄게. 기존 설치가 있으면 상태와 미전송 이벤트를 먼저 확인하고, 연결 코드·Site 서비스 토큰·Slack 앱 토큰은 사용자에게 보이는 보안 입력창으로 받아줘. 토큰을 채팅이나 명령 인수에 출력하지 마. 연결 후 내 Site에서 수신기 상태를 확인해줘. Windows 자동 시작 등록은 아직 하지 마.

`$notex-install`은 작업 PC 전용 스킬이므로 수신기를 설치하는 요청과 구분합니다. 연결 실패나 재시작은 [운영 안내](05-operation.md)를 확인하세요. 수신기가 연결되었다면 [작업 PC 연결](04-work-pc.md)로 진행합니다.
