# 2. 자신의 비공개 Site 만들기

이 단계는 Site를 운영할 사람이 한 번 진행합니다. [Site 템플릿](../../templates/sites-relay/README.md)에는 관리 화면, 등록 API, 요청 대기열, Slack 채널 생성, DB 마이그레이션이 들어 있습니다. Slack 연결은 [앞 단계](01-slack.md)에서 만든 자신의 앱을 사용합니다.

## 템플릿으로 새 Site 생성

Sites를 사용할 수 있는 Codex 환경에서 다음과 같이 요청하세요.

> https://github.com/I-Cubic-I/Notex 의 README와 docs/setup/02-sites.md를 읽고 templates/sites-relay를 사용해 내 계정에 새로운 Notex Relay Site를 만들어줘. Sites 스킬의 템플릿 재사용 절차를 따라 별도의 빈 작업 폴더에서 준비하고, 새 project_id와 D1의 DB 바인딩을 설정해줘. 기존 Site를 수정하거나 재사용하지 말고 소유자만 접근하는 비공개 범위를 유지해줘. 테스트와 Worker 빌드를 확인한 뒤 비공개로 배포해줘. Slack 비밀 설정은 보안 입력으로 받고 소스·채팅·로그에 값을 출력하지 마. 먼저 관리자 ID를 설정할 수 있는 초기 화면까지 준비해줘.

Sites 플러그인이 없다면 먼저 연결해야 합니다. 계정에서 Site 생성·배포 기능을 사용할 수 없다면 그 상태를 해결한 뒤 진행하세요. GitHub 저장소를 복제하는 것만으로 Sites 호스팅이 생성되지는 않습니다.

Codex는 템플릿을 별도 폴더로 가져오고 Sites 도구로 **새 Site**를 등록해야 합니다. 템플릿의 `.openai/hosting.json`에는 `d1: "DB"`, `r2: null`만 있고 `project_id`는 없습니다. 자신의 Site를 생성하면서 반환받은 ID를 설정합니다. 다른 사람의 ID를 복사하지 않습니다.

이 템플릿은 정적 홈페이지가 아니라 서버 기능이 있는 Worker입니다. `static.directory`를 추가하지 않습니다. 정상 빌드 결과는 `dist/server/index.js`이며, Sites의 소스 저장·비공개 배포 절차를 사용합니다. `wrangler deploy`로 별도의 공개 Worker를 만드는 절차가 아닙니다.

## 관리자 설정

1. 배포된 자신의 Site 주소를 열고 본인 계정으로 로그인합니다.
2. 초기 화면에 표시되는 해당 Site의 사용자 ID를 확인합니다.
3. Sites의 서버 환경 설정에 `NOTEX_ADMIN_USER_ID`를 그 값으로 등록합니다. 값은 공개 저장소에 저장하지 않습니다.
4. 설정이 적용된 버전을 다시 배포하고 새로고침합니다. **내 PC**, **Slack 수신기** 관리 영역이 열려야 합니다.

사이트마다 사용자 ID가 다르므로 다른 Site에서 사용하던 값을 그대로 쓰지 않습니다. 이 템플릿은 사용자 ID를 우선하며, ID가 없을 때만 `NOTEX_ADMIN_EMAIL`을 대안으로 사용합니다. 서비스 접근 토큰은 관리자 로그인으로 인정하지 않습니다. [Sites 로그인과 서비스 인증](https://learn.chatgpt.com/docs/sites/data-and-connections)

## 서버 설정 목록

다음 이름을 Sites의 서버 환경 변수·비밀 설정에 등록합니다. `.env.example`은 이름을 설명하는 빈 예시입니다. 실제 토큰을 채운 파일을 Git에 커밋하지 마세요. 로컬 `.env`를 작성했다고 배포 환경에 자동 적용되는 것도 아닙니다.

| 이름 | 값 또는 가져오는 곳 |
| --- | --- |
| `NOTEX_ADMIN_USER_ID` | 방금 자신의 Site에 로그인해 확인한 사용자 ID |
| `SLACK_BOT_TOKEN` | 자신의 Slack Bot User OAuth Token |
| `SLACK_BOT_USER_ID` | Bot Token으로 실행한 `auth.test`의 `user_id` |
| `SLACK_TEAM_ID` | 같은 `auth.test`의 `team_id` |
| `SLACK_OWNER_USER_ID` | 작업을 요청할 자신의 Slack 멤버 ID |
| `SLACK_CHANNEL_ID` | 봇을 초대한 기본 공개 채널 ID |
| `SLACK_TRANSPORT` | `socket` |
| `SLACK_CHANNEL_MODE` | `per-pc` |
| `SLACK_COMMAND` | `/notex-relay` — Slack manifest와 같은 값 |

기본 구성은 **한 운영자·한 Slack 워크스페이스**용입니다. 등록된 Slack 사용자만 작업 요청을 보낼 수 있습니다. PC별 채널은 공개 채널로 만들어지므로 워크스페이스의 다른 멤버도 열람할 수 있습니다. 비공개 채널 구성은 별도의 코드·권한 검토가 필요합니다.

`SLACK_APP_TOKEN`은 Site에 넣지 않습니다. 수신기 PC에서 사용합니다. Socket Mode 구성에는 `SLACK_SIGNING_SECRET`도 필요하지 않습니다. [Slack 설정 안내](01-slack.md)

## Site 서비스 접근 토큰 준비

브라우저의 ChatGPT 로그인은 사람이 관리 화면을 열 때 사용합니다. 수신기와 작업 PC는 브라우저 없이 접근하므로 Sites가 제공하는 **서비스 접근 토큰**이 별도로 필요합니다. 토큰은 `OAI-Sites-Authorization` 헤더로 보내며, PC·수신기 인증 토큰은 별도의 `Authorization` 헤더로 보냅니다. [Sites 서비스 접근](https://learn.chatgpt.com/docs/sites/data-and-connections)

자신의 Site를 관리하는 Codex 대화에서 다음과 같이 요청할 수 있습니다.

> 방금 만든 내 비공개 Notex Site의 서비스 접근 토큰을 준비해줘. 지원되는 Sites 도구에서 기존 토큰을 확인할 수 있으면 재사용하고, 최초 토큰이 없다면 새로 발급해줘. 값을 대화나 파일 저장소에 출력하지 말고, 내 로컬 보안 저장소나 보안 입력 절차로 전달해줘. 기존 토큰의 교체가 필요한 상황이면 연결된 수신기와 PC에 미칠 영향을 먼저 알려줘.

현재 연결된 도구가 토큰을 제공하지 않는다면 지원되는 발급·전달 방법부터 확인해야 합니다. 이 템플릿의 관리 화면에는 Site 서비스 토큰을 조회하는 버튼이 없으며, PC 설치 스킬도 토큰을 자동 발급하지 않습니다. **PC·수신기 연결 코드는 Site 관리 화면에서 만들지만, 서비스 접근 토큰은 Sites 플랫폼 관리 기능에서 준비합니다.** 브라우저 쿠키를 대신 사용하지 않습니다.

이미 쓰던 토큰을 새로 발급하면 기존 토큰이 교체되어 연결된 모든 수신기·PC의 설정을 갱신해야 할 수 있습니다. 단순 진단 목적으로 재발급하지 마세요. [서비스 토큰 교체 안내](https://learn.chatgpt.com/docs/sites/data-and-connections)

## 배포 전 확인

템플릿을 복사한 Site 프로젝트 폴더에서 Node.js 24 이상으로 테스트와 빌드를 수행합니다. Windows PowerShell에서는 `npm.ps1` 실행 정책 문제를 피하려고 `npm.cmd`를 사용할 수 있습니다.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

Sites와 함께 작업하는 Codex는 설치·빌드에 현재 Sites 스킬의 도구를 우선 사용합니다. 위 명령은 독립적인 로컬 확인용입니다. DB 스키마를 바꾸지 않았다면 기존 `drizzle/` 마이그레이션을 사용하며, 배포 때 Sites가 호스팅 DB에 적용합니다. 로컬 DB와 배포 DB는 별개입니다.

완료 조건은 자신의 비공개 주소에서 관리자 화면이 열리고, Slack 설정이 준비됨으로 표시되고, 수신기와 PC의 연결 코드를 각각 만들 수 있는 상태입니다. 초기 DB에는 작성자의 PC·수신기·대화가 없어야 합니다. 다음은 [Slack 수신기 설치](03-receiver.md)입니다.
