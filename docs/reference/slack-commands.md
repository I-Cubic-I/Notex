# Slack 관리 명령

연결된 대화의 스레드에서 **봇을 멘션**하고 명령을 보냅니다. `/status`와 `/model`을 독립된 Slack 슬래시 명령으로 설치할 필요는 없습니다.

| 스레드 입력 | 동작 |
| --- | --- |
| `@Notex /status` | 실행·알림 상태, 현재 모델, 최근 컨텍스트 사용량, 계정 사용 한도 |
| `@Notex /model` | 현재 모델, Slack 모델 설정, 사용 가능한 모델·추론 강도 |
| `@Notex /models` | 사용 가능한 모델·추론 강도 목록 |
| `@Notex /model <모델 ID> [추론 강도]` | 이 대화의 다음 Slack 작업부터 사용할 모델 설정 |
| `@Notex /model default` | Slack 모델 설정 해제. 현재 대화의 실행 설정을 따름 |
| `@Notex /list` | 이 채널에 등록된 대화 ID·제목·알림 모드 |
| `@Notex /watch` | 현재 대화의 자동 완료 알림을 계속 켜기 |
| `@Notex /once` | 현재 또는 다음에 관측한 작업 완료 한 번 알림 |
| `@Notex /mute` | 자동 알림만 끄기. 멘션 후속 요청은 유지 |
| `@Notex /off` | 연결 끄기. 대기 중인 요청 취소, 새로운 후속 요청 차단 |
| `@Notex /unlock confirm` | PC 실행 상태를 확인한 뒤 중계 대기만 수동 해제 |

`astra`, `sol`, `terra`, `luna` 축약어는 현재 모델 목록에 하나만 일치할 때 사용할 수 있습니다. 예: `@Notex /model sol high`. 여러 버전에 일치하면 전체 모델 ID를 사용합니다. 추론 강도를 생략하면 이전 강도가 지원될 경우 유지하고, 그렇지 않으면 해당 모델의 기본값을 사용합니다.

채널에서는 기존에 설치한 명령을 사용합니다.

```text
/notex-relay status
/notex-relay status <대화 ID 앞부분>
/notex-relay models <대화 ID 앞부분>
/notex-relay model <대화 ID 앞부분> <모델 ID> [추론 강도]
/notex-relay model <대화 ID 앞부분> default
/notex-relay list
/notex-relay watch <대화 ID 앞부분>
/notex-relay once <대화 ID 앞부분>
/notex-relay mute <대화 ID 앞부분>
/notex-relay off <대화 ID 앞부분>
/notex-relay unlock <대화 ID 앞부분> confirm
```

`status`만 입력하면 기존처럼 PC 연결 상태를 표시합니다. 대화 ID를 붙이면 해당 대화를 조회합니다. 대화 선택은 명령을 보낸 채널 안에서만 이루어지며 접두사가 여러 대화와 일치하면 선택 안내를 표시합니다. 명령 이름을 바꿔 설치했다면 자신의 명령 이름을 사용합니다.

## 적용 범위

`watch/once/mute/off`는 Site에서 즉시 반영하고 작업 PC가 다음 조회 때 기존 로컬 등록에 동기화합니다. `off`인 대화도 같은 스레드나 채널의 `watch`로 다시 켤 수 있습니다. Slack 명령만으로 PC에 새로운 Codex 대화를 등록하지는 않습니다. `off`와 `unlock`은 이미 실행 중인 Codex 작업을 중단하지 않습니다. 특히 `unlock confirm`은 원래 작업이 중단되었는지 PC에서 확인한 뒤 사용하며 이전 지시를 재전송하지 않습니다.

- 관리 명령은 코딩 작업과 별도로 처리하므로 새 Codex 대화·작업·최종 답변 알림을 만들지 않습니다. 실행 중에도 상태 조회와 다음 Slack 모델 설정이 가능합니다.
- 결과는 명령을 보낸 채널 또는 스레드에 **본인만 보이는 임시 메시지**로 전송합니다. Slack 임시 메시지는 영구 기록이 아니며 실제 표시 여부는 Slack 클라이언트 상태의 영향을 받습니다.
- 모델 설정은 PC의 기존 저널에 저장하고 같은 대화의 이후 Slack 요청에만 적용합니다. VS Code 모델 선택 메뉴나 전역 기본값은 변경하지 않습니다. 실제 Slack 요청을 실행할 때 선택 모델을 다시 확인합니다. 이후 PC에서 직접 작업할 때는 VS Code의 선택을 따릅니다.
- 컨텍스트는 브리지가 관측한 최신 사용량입니다. 브리지 재시작 직후 등 값이 없으면 조회 불가로 표시합니다. 계정 한도도 현재 로그인에서 제공되지 않거나 조회에 실패하면 조회 불가로 표시합니다.
- PC가 쉬고 있으면 다음 조회까지 기본 설정에서 최대 약 60초가 걸릴 수 있습니다. 처리되지 않은 명령은 10분 후 만료됩니다.
- 조회·모델 변경은 연결된 대화에서 사용하며, 채널 밖의 대화나 연결 해제한 PC에는 적용하지 않습니다. 전송 결과가 불확실한 임시 메시지는 자동으로 재전송하지 않습니다.

## 업데이트

Site의 관리 명령 테이블 마이그레이션과 서버, 수신기, 작업 PC 에이전트가 함께 필요합니다. 이전 PC 에이전트는 새 관리 명령을 가져가지 않습니다. 브리지 코드 업데이트 후 현재 작업을 마치고 **Developer: Reload Window**를 실행합니다. 이전 브리지는 설정된 모델을 무시하고 실행하지 않고, 업데이트 안내와 함께 중단합니다.

이미 `/status`, `/model`용 브리지를 설치했다면 알림 제어와 [이모지 액션](slack-actions.md) 업데이트에는 VS Code 창 다시 로드가 필요하지 않습니다.

프로토콜 참고: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Slack 임시 메시지](https://docs.slack.dev/reference/methods/chat.postEphemeral/).
