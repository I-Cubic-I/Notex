# Notex

Slack에서 자신의 작업 PC에 열린 VS Code Codex 대화에 후속 작업을 요청하고, 결과를 같은 Slack 스레드에서 받는 개인용 도구입니다. 코딩 작업은 해당 PC에서 실행합니다. Windows 로컬 환경과 초기 지원 단계인 [Linux Remote SSH](docs/setup/04-linux.md)를 제공합니다.

**처음 구성한다면 [전체 DIY 가이드](docs/setup/README.md)부터 읽으세요.** 자신의 Slack 앱, 비공개 Sites 중계기, 상시 실행할 Slack 수신기를 준비한 다음 작업 PC를 연결하는 순서입니다. 기존 Notex 운영자의 Site나 Slack 계정은 사용하지 않습니다.

연결된 PC의 마지막 Codex 호환성 진단은 Site의 PC 카드에서 확인합니다. 첫 메시지, 7일 이상 유휴 후의 새 메시지, 실제 통신 오류에서만 진단하며 상시 검사하지 않습니다. 경고를 펼치면 원인·확인한 버전과 업데이트·Issue 안내가 나옵니다. [PC 진단 안내](docs/reference/pc-diagnostics.md)를 참고하세요.

Windows에서는 선택적으로 [Prodexy 공용 브리지](skills/notex-install/references/prodexy.md)를 사용할 수 있습니다. 다른 제품에서 시작한 작업은 Notex 알림으로 보내지 않습니다. 기존 설치는 명시적으로 전환하기 전까지 기존 연결을 사용합니다.

## 제공 범위

| 구성 요소 | 이 저장소에서 제공하는 것 |
| --- | --- |
| [외부 이벤트 알림](docs/reference/events.md) | Linux CLI `notex`와 Python `notex-sdk`로 학습·빌드 단계별 결과를 기존 Slack 스레드에 보냅니다. |
| 작업 PC 에이전트 | 설치·연결·실행 스크립트와 실행 코드 |
| Codex 스킬 | `notex-install`, `notex`, `notex-connect` |
| 개인 Sites 중계기 | 관리 화면·서버·DB 마이그레이션·테스트가 포함된 [템플릿](templates/sites-relay/README.md) |
| Slack Socket Mode 수신기 | [수신기 코드](templates/sites-relay/receiver/README.md), 보안 연결·시작 스크립트 |

템플릿은 **자신의 계정에 새 Site로 배포하고 자신의 Slack 앱에 연결**해서 사용합니다. PC 설치 스킬이 Site와 수신기까지 자동 구성하지는 않습니다. 개인 주소·토큰·연결 코드·운영 DB·대화 기록은 포함하지 않습니다.

최종 답변의 로컬 파일·이미지 링크도 같은 Slack 스레드에 첨부합니다. 답변에 링크를 넣지 않을 파일은 별도 등록할 수 있습니다. [첨부 사용법과 제한](docs/reference/attachments.md)을 확인하세요.

## 동작 구조

Codex의 선택지·입력 질문에도 Slack에서 답할 수 있습니다. 번호 이모지 또는 `@Notex` 멘션으로 답하면 원래 대화의 질문에 연결합니다. [질문 응답 연결 안내](docs/reference/question-replies.md)를 참고하세요.

```mermaid
flowchart LR
    S[Slack] <-->|수신기가 여는 WebSocket| R[상시 실행 수신기]
    R -->|인증된 HTTPS| H[개인 Sites 중계기와 DB]
    H -->|Slack API로 결과 전송| S
    P[작업 PC 에이전트] <-->|인증된 HTTPS 조회| H
    P <-->|로컬 IPC| C[VS Code Codex 대화]
```

수신기는 보통 한 PC에 하나, 작업 PC 에이전트는 작업할 PC마다 필요합니다. 같은 PC에서 두 역할을 실행할 수도 있습니다. Socket Mode에서는 Slack이 접근할 공개 웹훅이나 공유기의 포트 개방이 필요하지 않습니다. Sites는 HTTPS 주소를 갖되, 소유자 전용 공개 범위와 서비스 인증을 사용합니다. [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/), [Sites 서비스 연결](https://learn.chatgpt.com/docs/sites/data-and-connections)

## 시작하기 전에 확인

- Windows 작업 PC: PowerShell 5.1 이상, Node.js 24 이상, **로컬 VS Code Codex 확장**이 필요합니다. 에이전트 설치에는 npm 의존성 설치가 필요하지 않습니다.
- Linux 작업 PC: Node.js 24 이상과 원격 Linux에 설치된 **VS Code Remote SSH Codex 확장**을 사용합니다. 평소 쓰는 VS Code 창에서 Remote SSH로 접속합니다. 설치·권한·소켓 테스트와 실제 Remote SSH/Slack 왕복 확인 범위는 [Linux 안내](docs/setup/04-linux.md)를 참고하세요.
- 구형 확장 `26.908.40401`, `26.917.62051`, `26.1007.21434`는 기존 IPC 어댑터를 사용합니다. `26.1201.41126`은 그 통신 경로가 없어 **로컬 VS Code 브리지 설정과 창 다시 로드**가 필요합니다. [PC 설치 안내](docs/setup/04-work-pc.md)를 확인하세요. 버전 검사만 해제하지 마세요.
- 브리지는 VS Code가 실행하는 Codex 프로세스를 공유해 **원래 대화**에 후속 요청을 전달합니다. 각 PC에서 `codex`를 찾도록 개발용 `chatgpt.cliExecutable` 설정을 사용하며, 향후 확장 변경 시 호환성을 다시 확인해야 합니다. 현재 검증 범위와 원복 방법은 [호환성 안내](docs/reference/codex-compatibility.md)에 있습니다.
- 수신기 PC: Windows와 Node.js 24 이상, 계속 실행할 환경이 필요합니다. 수신기만 실행하는 PC에는 Codex가 필요하지 않습니다.
- 개인 Site: 자신의 계정에서 Sites 생성·배포·서버 DB·비밀 설정·서비스 접근 토큰을 사용할 수 있어야 합니다. 사용할 수 없다면 이 가이드의 비공개 Sites 구성은 진행할 수 없습니다.
- 자신의 Slack 워크스페이스에 앱을 설치할 권한이 필요합니다. Codex Cloud, WSL, VS Code 없이 사용하는 SSH 터미널의 Codex CLI는 이 에이전트의 지원 대상이 아닙니다.

## 처음부터 만드는 순서

| 단계 | 안내 | 완료하면 얻는 것 |
| --- | --- | --- |
| 0 | [준비와 역할 구분](docs/setup/README.md) | 필요한 계정·PC·인증 정보 목록 |
| 1 | [Slack 앱 만들기](docs/setup/01-slack.md) | 자신의 봇과 Socket Mode 앱 토큰 |
| 2 | [개인 Site 만들기](docs/setup/02-sites.md) | 비공개 관리 화면·DB·서비스 인증 |
| 3 | [Slack 수신기 만들고 실행하기](docs/setup/03-receiver.md) | Slack과 Site를 연결하는 상시 수신기 |
| 4 | [Windows 작업 PC](docs/setup/04-work-pc.md) · [Linux Remote SSH 작업 PC](docs/setup/04-linux.md) | PC별 채널과 Codex 대화 스레드 |
| 5 | [검증·재시작·문제 해결](docs/setup/05-operation.md) | 실제 왕복 확인과 운영 방법 |

템플릿을 수정할 때는 [구조와 인증 규약](docs/reference/relay-protocol.md)을 함께 확인하세요. 자신의 계정에서 실제 동작하는지는 각 단계의 완료 조건으로 검증합니다.

## 이미 Site와 수신기가 있다면

작업 PC의 VS Code Codex 대화에서 다음과 같이 요청하세요. Linux에서는 Remote SSH로 열린 원격 대화에서 요청합니다.

> https://github.com/I-Cubic-I/Notex 의 README와 skills/notex-install/SKILL.md를 읽고 이 PC에 Notex를 설치해줘. notex-install, notex, notex-connect 스킬도 사용자 범위에 함께 등록해줘.

운영자의 Site 주소와 서비스 접근 토큰이 별도로 필요합니다. Site에 로그인해 **내 PC → 새 PC 연결** 코드를 만들고, Windows에서는 열린 PowerShell 창에, Linux에서는 SSH 터미널에 코드와 토큰을 입력합니다. 입력 내용은 가려집니다. 토큰을 Codex 채팅에 붙여 넣지 마세요. 스킬 자체가 토큰을 발급하거나 자동으로 가져오지는 않습니다. 자세한 [Windows 설치](docs/setup/04-work-pc.md)와 [Linux 설치](docs/setup/04-linux.md) 안내도 제공합니다.

스킬을 인식하는 대화에서 목적에 맞게 호출합니다.

| 스킬 | 사용 예 | 역할 |
| --- | --- | --- |
| `$notex-install` | `이 PC의 Notex 상태를 확인해줘` | 설치, PC 연결, 시작, 호환성 진단 |
| `$notex` | `이번 작업 결과를 한 번만 알려줘` | 현재 요청의 최종 결과를 한 번 알림 |
| `$notex-connect` | `이 대화를 Slack에 연결해줘` | 대화 알림·Slack 후속 요청 연결 유지 |

설치만으로 특정 대화가 연결되지는 않습니다. 세 스킬은 같은 에이전트를 사용합니다. 이전 로컬 서버용 동명 스킬이 있다면 내용을 확인하고 백업한 뒤 교체하세요. 이전 `notex-relay` 스킬의 설치 역할은 `notex-install`로 옮겼습니다.

연결된 스레드에서 `@Notex /status`, `@Notex /model`, `@Notex /models`로 관리 정보를 조회할 수 있습니다. `@Notex /model <모델 ID> [추론 강도]`는 해당 대화의 다음 Slack 작업부터 적용하며 VS Code 모델 선택 메뉴를 변경하지 않습니다. 자세한 [명령 안내](docs/reference/slack-commands.md)를 확인하세요.

완료 알림은 제목·굵은 글씨·인라인 코드·코드 블록·웹 링크를 Slack 서식으로 표시합니다. PC에서 시작한 작업은 사용자 요청을 인용구로 함께 보내고, Slack에서 보낸 요청은 답변만 표시합니다. 긴 답변의 분할과 지원 범위는 [메시지 포매팅 안내](docs/reference/message-formatting.md)를 확인하세요.

작업 중에는 같은 Slack 스레드의 임시 상태에 경과 시간과 최신 공개 진행 메시지를 표시합니다. 입력·승인 대기도 구분하며 완료·중단·연결 해제 시 지웁니다. 표시 대상과 업데이트 방법은 [작업 중 표시 안내](docs/reference/activity-status.md)에 있습니다.

Slack에서 `list/watch/once/mute/off`로 등록 목록과 알림을 제어할 수 있습니다. Prodexy를 쓰는 PC에서 `/off`로 연결을 해제한 경우 작업 PC의 원래 Codex 대화에서 다시 연결하세요. 자동 알림만 잠시 끌 때는 `/mute`를 사용합니다. 연결된 Codex가 최종 답변에 진행 승인 요청 태그를 붙이면 🆗로 응답할 수 있습니다. 태그는 Slack 본문에서 제거합니다. 답변이 여러 메시지로 나뉘면 마지막 메시지의 🔎로 진행 기록을 보고 🗑️로 해당 답변 전체를 삭제합니다. 새 스레드 첫 메시지의 [관리 버튼](docs/reference/slack-commands.md)으로 알림을 켜고 끄거나 모델을 변경하고 상태를 확인할 수 있습니다. 대상과 중복 처리 규칙은 [이모지 액션 안내](docs/reference/slack-actions.md)를 확인하세요.

모바일에서 긴 스레드를 열면 첫 메시지의 [맨 아래로](docs/reference/thread-navigation.md)를 눌러 Notex가 확인한 최신 답글로 이동할 수 있습니다.

과거 제안의 🆗는 새 답변이 올라와도 유지됩니다. 누르면 **그때의 제안을 인용해 같은 대화에서 한 번만 진행**합니다. 직접 내용을 지정하려면 `@Notex`와 같은 스레드의 메시지 링크를 함께 보내세요. [Slack 메시지 링크 인용](docs/reference/message-references.md)에서 범위와 사용법을 확인할 수 있습니다.

## 공개 파일과 개인 정보

공개 파일 목록과 SHA-256은 [release-files.json](release-files.json)에 있습니다. 저장소 루트에서 `node tools/audit.mjs`를 실행하면 허용 목록, 체크섬, 알려진 토큰 형식과 개인 경로를 검사합니다. 체크섬은 손상·혼입 검사이며 배포자 서명을 대신하지 않습니다.

`.local`, `.agent-local`, `.receiver-local`, `.bridge-local`, `.env`, 인증 파일, 로그, 실행 DB는 공개 대상이 아닙니다. 가이드의 주소는 자리표시자이며 자신의 주소로 바꿉니다. Fork나 새 프로젝트를 공개할 때에도 자신의 실제 값은 비밀 설정과 로컬 보안 저장소에만 보관하세요.

Slack에 사용자가 올린 첨부 파일을 PC로 가져오는 기능은 제공하지 않습니다. 부팅·로그인 시 자동 시작 작업이나 서비스도 자동 등록하지 않습니다.
