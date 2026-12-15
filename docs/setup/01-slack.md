# 1. 자신의 Slack 앱 준비

처음 구성하는 운영자는 자신의 Slack 워크스페이스에 새 앱을 만듭니다. 앱을 설치할 권한이 필요하며 조직 설정에 따라 관리자의 승인이 필요할 수 있습니다. 이 문서의 예시는 개인별로 독립적인 앱과 Site를 만드는 구성입니다.

## 앱 만들기

[Slack 앱 관리](https://api.slack.com/apps)에서 새 앱을 만들고, manifest를 사용하는 옵션을 선택합니다. [포함된 manifest 파일](../../templates/sites-relay/slack-app-manifest.json) 또는 다음 JSON을 사용합니다. 토큰이나 워크스페이스 식별자는 없습니다. 자신의 워크스페이스를 선택한 뒤 가져오세요. [Slack manifest 안내](https://docs.slack.dev/app-manifests/)

```json
{
  "display_information": {
    "name": "Notex",
    "description": "Route Codex requests to your registered PCs",
    "background_color": "#111827"
  },
  "features": {
    "bot_user": {
      "display_name": "Notex",
      "always_online": false
    },
    "slash_commands": [
      {
        "command": "/notex",
        "description": "Show PC status and list conversations",
        "usage_hint": "[list]",
        "should_escape": false
      }
    ]
  },
  "oauth_config": {
    "scopes": {
      "bot": [
        "app_mentions:read",
        "chat:write",
        "commands",
        "channels:manage",
        "channels:read",
        "reactions:read",
        "reactions:write",
        "files:write",
        "files:read"
      ]
    }
  },
  "settings": {
    "socket_mode_enabled": true,
    "interactivity": {
      "is_enabled": true
    },
    "event_subscriptions": {
      "bot_events": [
        "app_mention",
        "reaction_added"
      ]
    },
    "org_deploy_enabled": false,
    "token_rotation_enabled": false
  }
}
```

Socket Mode에서는 수신기가 Slack에 WebSocket으로 연결하므로 공개 Request URL을 등록하지 않습니다. 스레드의 관리 버튼을 사용하려면 **Interactivity & Shortcuts → Interactivity**를 켜고 저장하세요. 앱 설정에서 Socket Mode와 `app_mention`, `reaction_added` 이벤트 구독이 켜졌는지 확인하세요. [Slack Socket Mode 안내](https://docs.slack.dev/apis/events-api/using-socket-mode/)

파일·이미지 첨부에는 `files:write`와 `files:read`가 필요합니다. 기존 앱에 권한을 추가하면 **Reinstall to Workspace**로 적용하세요.

채널 명령은 `/notex`(PC 연결 상태)와 `/notex list`(대화 목록)입니다. 대화별로는 [첫 메시지의 버튼이나 스레드 명령](../reference/slack-commands.md)을 사용합니다. 기존 앱을 사용하는 경우 **Slash Commands → /notex**의 설명은 `Show PC status and list conversations`, Usage Hint는 `[list]`로 맞추세요.

## 두 종류의 Slack 토큰

| 항목 | 만드는 곳 | 사용하는 곳 |
| --- | --- | --- |
| Bot User OAuth Token (`xoxb-` 형식) | 앱 설치 후 OAuth & Permissions | 개인 Site의 서버 전용 비밀 설정 |
| App-Level Token (`xapp-` 형식) | Basic Information의 App-Level Tokens, `connections:write` 권한 | 상시 켜둘 수신기 PC |

앱을 워크스페이스에 설치합니다. 권한을 나중에 추가했다면 재설치해야 반영됩니다. Bot Token Scopes에 위 권한이 있는지 확인하세요. `channels:manage`는 PC별 공개 채널 생성에, `channels:read`는 생성된 채널 확인에 사용합니다. [채널 생성 API](https://docs.slack.dev/reference/methods/conversations.create/)

발급한 토큰은 운영자의 비밀 저장소에 보관하세요. GitHub 파일, Codex 채팅, 명령 인수, URL, 화면 캡처에 넣지 않습니다. 수신기에 필요한 토큰과 Site에 필요한 토큰을 구분해서 전달합니다.

## 기본 채널과 식별자

1. Slack에 기본 공개 채널 하나를 만듭니다. 예시는 `notex-control`입니다.
2. 그 채널에 설치한 Notex 봇을 초대합니다.
3. 자신의 Slack 프로필 메뉴에서 멤버 ID를 확인합니다. 이것이 `SLACK_OWNER_USER_ID`입니다.
4. 기본 채널의 상세 정보 또는 채널 링크에서 채널 ID를 확인합니다. 이것이 `SLACK_CHANNEL_ID`입니다.
5. 봇 토큰으로 `auth.test`를 실행해 `team_id`와 `user_id`를 확인합니다. 각각 `SLACK_TEAM_ID`, `SLACK_BOT_USER_ID`에 넣습니다. `bot_id`를 봇 사용자 ID 대신 넣지 않습니다.

아래는 Windows PowerShell에서 토큰을 가려서 입력받고 식별자만 표시하는 읽기 전용 예시입니다. 코드는 자신의 터미널에서 실행합니다. 토큰 값을 코드에 붙여 넣지 마세요. [Slack 인증 확인 API](https://docs.slack.dev/reference/methods/auth.test/)

```powershell
$ErrorActionPreference = 'Stop'
$slackToken = Read-Host 'Bot User OAuth Token' -AsSecureString
$tokenPointer = [IntPtr]::Zero
$slackHeaders = $null
try {
    $tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($slackToken)
    $slackHeaders = @{
        Authorization = 'Bearer ' + [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    }
    $identity = Invoke-RestMethod -Uri 'https://slack.com/api/auth.test' `
        -Method Post -Headers $slackHeaders -MaximumRedirection 0 -TimeoutSec 25
    if ($identity.ok -ne $true) { throw 'Slack authentication check failed.' }
    $identity | Select-Object team_id, user_id
} finally {
    $slackHeaders = $null
    if ($tokenPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
    }
    $slackToken.Dispose()
}
```

## 이 단계의 완료 조건

- 자신의 워크스페이스에 앱이 설치되어 있습니다.
- Socket Mode, Interactivity, 이벤트 구독, 필요한 권한이 켜져 있습니다.
- Bot Token, App-Level Token, 네 가지 Slack 식별자를 구분해 보관했습니다.
- 기본 채널에 봇이 참여하고 있습니다.

이 시점에는 아직 수신기가 실행되지 않습니다. 다음은 [개인 Site 만들기](02-sites.md)입니다.
