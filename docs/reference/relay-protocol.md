# 구조와 인증 규약

이 문서는 템플릿 수정자를 위한 안내입니다. 처음 설치할 때는 [설치 순서](../setup/README.md)를 사용하세요. 실제 요청·응답의 기준은 [Relay 서버](../../templates/sites-relay/relay/server.mjs), [수신기](../../templates/sites-relay/receiver/engine.mjs), [공개 PC 엔진](../../skills/notex-install/assets/agent/engine.mjs)입니다.

## 인증 경계

| 경로 | 필요한 인증 |
| --- | --- |
| `/api/relay/identity` | Site 플랫폼이 전달한 로그인 상태. 서비스 토큰에는 방문자 ID가 없음 |
| `/api/relay/admin/*` | 플랫폼 로그인 ID와 `NOTEX_ADMIN_USER_ID` 일치. 쓰기는 same-origin 검사도 통과 |
| `/api/relay/receiver/enroll` | Site 서비스 인증 + 미사용 수신기 연결 코드 |
| `/api/relay/device/enroll` | Site 서비스 인증 + 미사용 PC 연결 코드 |
| 나머지 `/api/relay/receiver/*` | Site 서비스 인증 + 유효한 Receiver Token |
| 나머지 `/api/relay/device/*` | Site 서비스 인증 + 유효한 Device Token |

서비스 인증은 `OAI-Sites-Authorization: Bearer <site-token>`, 개별 인증은 `Authorization: Bearer <receiver-or-device-token>`입니다. 플랫폼이 제공하는 사용자 헤더를 외부에서 임의로 신뢰하는 별도 공개 서버에 그대로 배포하면 안 됩니다. 이 템플릿은 Sites의 인증 경계를 전제로 합니다.

연결 코드는 역할별 10분·일회용이며 서버에는 해시를 저장합니다. 등록 성공 응답의 `token`은 클라이언트에서 암호화 보관하고 서버에는 해시만 남깁니다. 수신기 토큰으로 PC API를 호출하거나 다른 PC의 작업을 완료할 수 없습니다.

## 작업 PC API

아래 경로는 모두 `/api/relay/device/` 아래의 JSON POST입니다.

| 경로 | 요청 주요 필드 | 응답·역할 |
| --- | --- | --- |
| `enroll` | `code` | 201, `{id,name,token}` |
| `sessions` | `conversationId,title,mode` | `{id,conversationId,mode,rootTs}`. 동일 PC·대화는 기존 세션 재사용 |
| `poll` | `{}` | `{jobs,sessions,pollAfterMs,hasPendingDeliveries}`. 대기 작업을 원자적으로 claim |
| `questions` | `sequence,items[{sessionId,registrationKey,known,requests}]` | 최신 공개 질문 상태. 알 수 없는 상태는 기존 질문을 종료하지 않음 |
| `answer` | `id,claimToken,result,turnId?` | 부분 답 저장·최종 전달·실패·불확실 상태 확인 |
| `job` | `id,claimToken,state,turnId?,error?` | 실행 상태 갱신. PC·claim·turn 소유권 확인 |
| [`events`](events.md) | `action`과 바인딩 또는 이벤트 식별자 | 외부 프로그램의 답글. Codex 작업이나 완료를 생성하지 않음 |
| `completions` | `sessionId,turnId,text,jobId?,claimToken?,request?` | 완료·전송 등록. 같은 세션·turn은 중복 처리 방지 |
| `attachments` | `action,sessionId,turnId,registrationKey,jobId?,claimToken?,file?,id?` | `begin` 업로드 주소 발급, `complete` 같은 스레드에 공유, `status` 읽기 전용 복구 |
| `channel` | `channelId` | 해당 PC의 불확실한 채널 생성 결과만 검증하여 복구 |
| `activity` | `sequence,items` | 작업 중 임시 상태. 세션별 최신 관측으로 교체하며 완료 보고서와 분리 |
| `diagnostics` | `version,sequence,code,transport,extensionVersion,runningVersions,agentVersion` | PC 호환성 진단. 인증된 PC의 최신 증가 번호만 저장 |

조회 세션의 ID 필드는 `id`, `conversation_id`입니다. 작업에는 `id`, `session_id`, `prompt`, `state`, `claim_token`, `turn_id` 등이 포함됩니다. 클라이언트가 보내는 camelCase와 응답의 snake_case를 임의로 통일하지 마세요.

세션 모드는 `watch`, `once`, `mute`, `off`입니다. `once`의 자동 완료 알림이 소비되면 서버에서 `mute`로 바뀝니다. 로컬 등록 파일만 보고 아직 알림이 대기 중이라고 판단하지 않습니다. `mute`는 자동 알림만 억제하고 명시적인 Slack 후속 요청에는 응답합니다.

`sessions` 등록은 새로운 `registrationKey`를 반환하고 `poll`은 이를 `registration_key`로 제공합니다. `modeRevision`/`mode_revision`은 알림 모드 변경 순서를 나타내며, PC는 더 새로운 값만 이미 등록된 대화에 반영합니다. 선택적인 `pinnedTurnId`로 일회성 대상을 고정하며 서버의 `once_turn_id`와 PC 저널에도 첫 대상이 보존됩니다. 이전 등록의 늦은 상태 갱신은 새 등록에 적용하지 않습니다.

`activity.items`는 최대 100개이며 각각 `sessionId,registrationKey,status`와 표시할 경우 `turnId,source`를 보냅니다. `source=job`은 수락한 Slack 작업의 `jobId,claimToken`도 필요합니다. `status=''`는 해제이며 채널과 스레드는 서버가 등록에서 찾습니다. `sequence`는 PC 저널에 먼저 저장하는 증가 번호로, 늦게 도착한 관측이 최신 상태를 덮어쓰지 못하게 합니다. 문자열은 이스케이프 후 최대 50자로 제한하고 전체 진행 기록은 전송하지 않습니다. [작업 중 표시](activity-status.md)를 참고하세요.

에이전트는 **로컬에서도 등록된 정확한 대화**만 실행합니다. IPC 호출 전에 저널을 기록하고, 전송 여부가 불확실한 작업은 `uncertain`으로 남깁니다. 서버 재전송이나 프로그램 재시작을 이유로 같은 프롬프트를 자동 실행하지 않습니다. 후속 실행은 원래 대화와 확인된 turn ID에 묶입니다.

## 외부 이벤트 API

`POST /api/relay/device/events`는 기존 작업 PC 인증으로 호출합니다. `bind`는 `sessionId,registrationKey,alias,mention?`을 받아 준비된 `watch` 스레드에 `bindingId`를 부여합니다. Slack 채널과 사용자 ID는 서버가 결정합니다. `unbind`는 해당 PC의 `bindingId`를 해제합니다.

`emit`은 `bindingId,runId,key,kind,title,occurredAt`과 선택 항목 `detail,progress`를 받습니다. 발생 시각은 UTC ISO 8601 형식으로 끝에 `Z`를 붙입니다. `progress`는 양의 정수 두 개를 담은 배열입니다. 사용자 입력에서 생략한 실행 ID와 이벤트 키는 클라이언트가 저장 전에 결정합니다. `status`는 `bindingId,runId,key`로 한 건을 조회합니다. `emit`과 `status`는 `ok,runId,key,state`와 해당할 경우 `duplicate,error`를 반환합니다.

같은 세션·실행·키의 재요청은 발생 시각을 제외한 내용이 같을 때만 기존 영수증을 반환합니다. 다른 내용은 충돌로 처리합니다. 시작과 종료 키는 각각 `start`와 `finish`입니다. 서버는 발송 직전까지 등록과 스레드 소유권을 확인합니다. `external_events`에서 처리하고 Slack이 확인한 답글만 일반 `deliveries`에 이미 발송된 `notice`로 남깁니다. Slack 전송이 불확실하면 자동 재시도를 중단합니다.

## 질문 식별과 답변 중복 방지

비동기 요청의 `item-N`은 Codex 스냅샷을 다시 읽을 때 바뀔 수 있습니다. 해당 형식에 한해 대화 등록·턴·원래 질문 인덱스·문구·선택지·직접 입력 허용 여부를 기준으로 동일 질문을 판별합니다. 실제 호출 ID와 RPC ID는 기존처럼 정확히 비교합니다. 서버는 기존 배포에서 저장한 질문도 같은 기준으로 찾아 재사용하고, 제출·불확실 상태의 질문을 새 ID로 재등록하지 않습니다. 답하기 전 항목 ID만 바뀌었다면 기존 카드를 유지하고 현재 전달 ID를 갱신합니다.

PC는 실제 Codex 전달 전에 `questionClaims`를 로컬 저널에 기록합니다. 새 카드나 재시작을 통한 두 번째 전달을 차단하며, 전달 결과가 불확실하면 자동 재전송하지 않습니다. 문구와 선택지가 일치하는 최신 질문의 전달 ID만 사용할 수 있습니다. 명확히 전달되지 않은 실패만 다시 답할 수 있습니다.

## PC 호환성 진단

`device_diagnostics`는 PC별 최신 보고서와 서버 수신 시각을 저장합니다. 보고서는 위 7개 필드만 허용하며 오류 원문·경로·토큰·대화 내용은 받지 않습니다. `sequence`는 전송 전에 로컬에 저장하고 더 높은 번호만 반영합니다. 중복·역순 전송은 마지막 확인 시각도 갱신하지 않습니다. 관리자가 보는 스냅샷에 `diagnostic_json`, `diagnostic_checked_at`을 제공합니다.

실행기는 첫 메시지, 마지막 메시지 이후 7일 이상 유휴 후의 새 메시지, 메시지 처리 중 실제 Codex 통신 오류에서만 검사합니다. `diagnostic-state.json`에 마지막 사용 시각·검사 결과·재시도 여부와 최근 메시지 식별자를 보관하며 메시지 본문은 넣지 않습니다. 주기 검사·시작 시 검사·파일 감시는 없습니다. 중복 전송은 유휴 시각을 갱신하지 않습니다. 진단 실패나 업로드 실패는 작업 조회를 중단하지 않습니다. Site는 과거 검사 결과와 확인 시각을 표시하며, 기본 연결이 지금도 정상이라고 단정하지 않습니다. 브리지 코드 지문은 PC 안에서만 비교하며 Site에 보내지 않습니다. [진단 안내](pc-diagnostics.md)를 참고하세요.

## 첨부 파일 전송

`attachments` 테이블은 세션·턴·파일 순서별로 발급과 공유 상태를 보관합니다. 파일 메타데이터는 이름·크기·SHA-256뿐이며 로컬 경로와 파일 바이트는 보내지 않습니다. Site는 등록 키·PC·모드·정확한 작업 turn/claim을 확인하고 채널·스레드를 직접 결정합니다. 파일당 20 MiB, 턴당 10개입니다.

PC는 로컬 사본의 해시를 검증하고 전송 의도를 먼저 기록한 뒤 `files.slack.com/upload/`의 HTTPS 주소로만 바이트를 보냅니다. 이 요청에는 Site·PC·Slack 인증 헤더를 넣지 않습니다. Site가 공유 의도를 DB에 확정한 뒤 Slack 완료 API를 한 번 호출하고 `files.info`에서 정확한 파일·봇·채널·스레드를 대조합니다. 불확실한 공유는 읽기 전용으로 확인하며 자동 공유 재요청을 하지 않습니다. 확인된 파일 메시지는 탐색 대상에 포함합니다. 상세 동작은 [파일 첨부](attachments.md)를 참고하세요.

## 스레드 탐색

`thread_navigation`에는 스레드별 최신 본인 멘션 시각, 이동 대상, 검증 시각과 재시도 정보를 저장합니다. Site는 같은 스레드의 전송이 확인된 답글 중 삭제되지 않은 메시지와 멘션을 비교합니다. [맨 아래로](thread-navigation.md) 링크와 관리 버튼은 한 번에 갱신해 서로 덮어쓰지 않도록 합니다.

## 수신기 API와 ACK

`/api/relay/receiver/enroll`은 `{code}`를 받아 `{id,name,token}`을 반환합니다. 등록 이후 `heartbeat`는 `{connected,pending,failed}`를 받아 `{ok,policy,statusText}`를 반환합니다. `policy`에는 `teamId`, `ownerUserId`, `channelId`, `botUserId`, `command`, 선택적인 `channelIds`가 있습니다.

수신기는 `interactive` 유형의 `block_actions`에서 소유자의 관리 버튼과 모델 선택만 처리합니다. 허용된 식별자와 선택값만 SQLite에 저장한 뒤 ACK합니다. 메시지 본문, `response_url`, `trigger_id`, 토큰은 저장하지 않습니다. Site는 채널·스레드·버튼 버전 또는 모델 메뉴의 소유자·유효 시간·대화 등록 정보를 다시 확인합니다. 클릭은 관리 명령으로 처리하며 Codex 작업을 시작하지 않습니다.

수신기는 Slack Socket Mode의 `events_api`를 받고 허용된 사용자의 `app_mention`과 `reaction_added`를 정규화합니다. 반응은 Site에 저장된 정확한 채널·봇 메시지와 다시 대조합니다. 이벤트를 로컬 SQLite inbox에 확정 저장한 후 Slack envelope에 ACK합니다. 저장이 실패하면 ACK하지 않습니다. `event` API로 전달한 응답을 잃더라도 Site는 `event_id`로 중복 실행을 막습니다.

새 PC 채널이 heartbeat 사이에 생길 수 있으므로 수신기는 채널 캐시만으로 소유자의 멘션을 폐기하지 않습니다. Site가 등록된 **채널 + 스레드 + 사용자 + 워크스페이스**를 다시 확인합니다. 슬래시 명령은 허용된 사용자·채널에서 상태만 반환하며 임의 작업 명령을 실행하지 않습니다.

## 채널과 전송

PC 등록 후 채널 생성은 별도로 진행되어 등록 토큰 응답을 방해하지 않습니다. 채널 준비, 사용자 초대, 대화 루트 메시지, 결과 메시지 순서를 지킵니다. 채널 이름 충돌 시 다른 채널을 임의로 가져오지 않습니다. 생성·전송 결과가 불확실하면 중복 실행을 막기 위해 자동 재시도하지 않으며, 명확한 rate limit만 지연 후 재시도합니다.

완료 등록 시 [서식 변환기](../../templates/sites-relay/relay/report.mjs)가 답변을 분할합니다. `deliveries.text`에는 알림·접근성용 대체 텍스트를, `blocks_json`에는 해당 조각의 Slack 서식 블록을 저장합니다. `completions.delivery_batch`로 같은 완료 요청의 동시 재시도가 서로 다른 조각을 추가하지 못하게 합니다. 완료 중복 방지와 모든 조각 저장은 하나의 트랜잭션으로 처리하고, 전송 시에는 다시 렌더링하지 않습니다. `blocks_json`이 없는 이전 대기열 행은 기존 텍스트로 전송합니다. 사용자에게 보이는 규칙은 [메시지 포매팅](message-formatting.md)에 있습니다.

Worker의 `fetch` 바인딩을 보존하고 Slack 요청은 리다이렉트를 따라가지 않습니다. 채널 조회 API의 HTTP 형식도 변경하지 마세요. [Worker 회귀 테스트](../../templates/sites-relay/tests/worker-fetch.test.mjs)가 이 경로를 검사합니다.

테스트용 PC 엔진 파일은 설치 패키지와 동일합니다. 공개 감사 도구가 동일성을 확인하므로 에이전트 변경 시 테스트용 복사본도 함께 검토해야 합니다.

## 이모지 액션과 진행 기록

`reactions`는 Slack 이벤트를 중복 제거하고, `shortcuts`는 봇 자신의 반응 추가·제거를 재개합니다. `deliveries.completion_id`가 보고서와 정확한 완료를 연결하며 `completions.reply_event_id`는 각 제안당 한 번의 🆗 후속 요청을 보장합니다. 최종 답변의 들여쓰기 없는 마지막 줄에 `<!-- notex:confirm -->`가 있으면 `confirmation_requested=1`과 태그를 뺀 `answer_text`를 완료와 같은 트랜잭션으로 저장합니다. 태그는 포매팅·분할 전에 제거합니다. 코드 블록·인용·인라인 예시는 메타데이터로 처리하지 않으며 태그만 있는 빈 본문은 거절합니다. 자연어 패턴을 추측하지 않고 사용자 요청에서는 태그를 읽지 않습니다. 마지막 보고서 조각만 표시·실행 대상이며 이미 저장된 완료의 플래그와 원문은 재시도로 바꾸지 않습니다. 예전 ⭕/❌ 이벤트는 무시하고 봇 자신의 반응만 제거합니다.

같은 세션 안에서 완료 보고서는 `completion_id`, 펼친 진행 기록은 `control_id`로 묶습니다. 미전송 조각까지 포함해 마지막 조각을 판별하므로 전송 도중에 중간 메시지에 관리 반응이 붙지 않습니다. 🗑️는 전송을 확인한 조각을 앞에서부터 하나씩 삭제합니다. 조각별 `deleted_at`과 이벤트 상태를 함께 저장하고 다음 조각을 지우기 전에 연결 권한을 다시 확인합니다.

새 완료가 생겨도 이전 미실행 제안의 `shortcuts.desired=1`을 유지합니다. 🆗 클릭은 정확한 완료 원문을 인용하며, `answer_text`가 없는 이전 데이터는 저장된 전체 보고서 조각으로 보완합니다. 다른 완료의 원문을 대신 쓰지 않습니다. 삭제·미전송 조각, 20,000자를 넘는 인용 요청은 실행하지 않습니다. 완료 소비와 작업 삽입은 한 트랜잭션이며, 다른 활성 작업이 있으면 소비하지 않습니다. 연결 등록 키·PC 철회·메시지 상태를 다시 확인합니다.

## 메시지 링크 인용

일반 멘션은 중복 이벤트·활성 작업 확인 후, 최대 4개의 메시지 링크를 `auth.test`와 `reactions.get`으로 해석합니다. 고정 Slack API 주소만 GET으로 호출하고 리다이렉트와 128 KiB를 넘는 응답을 거절합니다. 워크스페이스·봇 ID·채널·실제 메시지의 스레드와 시각을 검증하며 URL의 `cid`, `thread_ts`와 충돌하는 중복 쿼리도 거절합니다. 원문 안의 링크는 재귀 조회하지 않습니다.

사용자 지시와 JSON 인용을 합친 프롬프트는 최대 20,000자이며 잘라서 실행하지 않습니다. 조회 실패는 `rejected` 작업과 안내를 함께 저장해 같은 이벤트의 재시도가 나중에 갑자기 실행되지 않게 합니다. 성공한 프롬프트도 첫 삽입 이후 고정합니다. 조회 중 연결 해제·재등록·PC 철회가 일어나면 마지막 DB 조건에서 막습니다. 완료 보고서의 참고 링크 표시는 선택적이므로 조회 실패 시 검증되지 않은 링크 표시만 생략합니다. [사용 안내](message-references.md)를 참고하세요.

`poll`의 `controlsVersion: 2`는 `progress` 조회도 지원합니다. 관리 명령에는 `turn_id`, `registration_key`가 포함되고 `control` 결과는 `{id,claimToken,progress}`를 받습니다. PC는 공개 진행 기록의 허용 필드만 읽어 최대 약 20,000 JSON 문자로 줄이며, 생략 시 `truncated`를 표시합니다. Site는 대상 PC·세션·등록·작업·원본 메시지를 확인해 각 조각을 원자적으로 저장합니다. 연결 해제·원본 삭제·재등록 뒤의 미전송 진행 기록은 게시하지 않습니다. 이전 `controlsVersion: 1` PC는 이 조회를 가져가지 않습니다.
