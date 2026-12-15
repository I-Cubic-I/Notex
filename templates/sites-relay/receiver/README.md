# Notex Socket Mode 수신기

Windows와 Node.js 24 이상이 필요합니다. [전체 수신기 설치 안내](../../../docs/setup/03-receiver.md)에서 자신의 Slack 앱·Site와 연결하는 순서를 확인하세요. PC별 Codex 에이전트와는 별개의 프로그램입니다.

채널에서는 `/notex`로 PC 연결 상태를, `/notex list`로 대화 목록을 확인합니다. Slack 앱의 **Interactivity & Shortcuts → Interactivity**를 켜고 저장합니다. 새 스레드의 첫 메시지에서 알림을 전환하고 모델을 변경하거나 상태를 확인할 수 있습니다. 기존 스레드에서는 봇을 멘션해 명령을 보냅니다.

템플릿을 별도 폴더로 복사한 뒤 그 폴더에서 실행합니다. 아래 주소는 자신의 Site origin으로 바꿉니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\receiver\scripts\Pair.ps1 -SiteUrl https://YOUR-SITE-ORIGIN
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\receiver\scripts\Start.ps1
```

연결 시 수신기 코드, Site 서비스 토큰, Slack App-Level Token을 차례로 가려서 입력받습니다. 현재 Windows 계정으로 암호화하여 `.receiver-local`에 저장합니다. 이 폴더에는 재시도할 이벤트가 있는 SQLite inbox도 생기므로 다른 PC나 등록에 복사하지 마세요.

`Start.ps1`은 종료할 때까지 실행됩니다. 수신기가 멈추면 Slack 요청을 받을 수 없습니다. 자동 재연결과 영구 inbox는 포함하지만 Windows 자동 시작 작업은 등록하지 않습니다. npm 설치는 필요하지 않으며 같은 Slack 앱에는 수신기 한 개를 운영합니다.

독립 배포 ZIP은 템플릿의 `scripts/package-receiver.ps1`로 만듭니다. ZIP에는 `receiver/`와 공유 검증 코드 `relay/ingress.mjs`만 포함됩니다. ZIP만 전달받았다면 설치 안내 링크 대신 공개 저장소 https://github.com/I-Cubic-I/Notex 의 `docs/setup/03-receiver.md`를 확인하세요.
