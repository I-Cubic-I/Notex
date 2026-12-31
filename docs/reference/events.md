# Python과 CLI로 Slack 스레드에 알림 보내기

Linux 작업 PC의 학습·분석·빌드 프로그램에서 기존 Notex 스레드에 답글을 남깁니다. 현재 버전은 Slack 전송을 지원합니다. 해당 대화의 계속 알림을 유지하고 이벤트를 보내는 프로그램과 발송 워커를 실행해 두면 VS Code를 닫아도 후속 알림을 받을 수 있습니다. Codex 작업을 시작하거나 일회성 알림을 소비하지 않습니다.

## 준비

- 운영자는 이 버전의 [Site 템플릿](../../templates/sites-relay)과 DB 마이그레이션을 먼저 적용하세요. 이 템플릿의 이벤트 마이그레이션은 `0015_external_events.sql`입니다. 기존 배포가 다른 번호 체계를 쓰면 해당 배포 소스의 마이그레이션만 사용하세요. 이전 버전에서 업데이트할 때는 아직 적용되지 않은 선행 마이그레이션도 순서대로 확인합니다.
- [Linux 작업 PC](../setup/04-linux.md)에 Node.js 24 이상과 페어링된 Notex 에이전트가 있어야 합니다. 이미 연결된 경우 기존 PC 인증과 Slack 수신기를 재사용합니다. Prodexy, 추가 Slack 권한, 새 서비스 토큰은 필요 없습니다.
- 원격 Linux에서 페어링한 사용자로 실행하세요. CLI 설치는 에이전트 폴더·기존 세션·VS Code 설정을 바꾸지 않습니다. 명령은 이 버전의 저장소 루트 기준입니다.

## 1. CLI 설치와 미리보기

```sh
node tools/audit.mjs
node events/install.mjs
"$HOME/.local/bin/notex" --version
```

기존 에이전트를 별도 위치에 설치했다면 `node events/install.mjs --install-root /절대/설치/경로`로 지정합니다. 새 파일은 해당 폴더의 `events/`와 `~/.local/bin/notex`에 설치됩니다. 같은 버전 재설치는 기존 파일을 확인하고 재사용합니다. 다른 `notex` 명령이나 다른 버전이 있으면 덮어쓰지 않고 중단합니다.

설치 결과가 `pathReady: false`이면 현재 셸에서 `export PATH="$HOME/.local/bin:$PATH"`를 실행하거나 아래 명령에 절대 경로를 씁니다. 새 SSH 접속에도 적용하려면 로그인 환경의 PATH를 확인하세요.

```sh
notex send demo "파일 확인 완료" --kind step --progress 1/3 --dry-run
```

`--dry-run`은 입력값을 검증하고 전송할 이벤트 내용을 JSON으로 보여 줍니다. 인증·스레드·Slack 도착 여부를 검사하지 않으며 대기열에도 쓰지 않습니다. 설치 전에는 Node.js 24 이상에서 `node events/cli.mjs send demo "파일 확인 완료" --kind step --dry-run`으로 미리 볼 수 있습니다.

## 2. 대화와 별칭 연결

대상 Codex 대화에서 `$notex-connect`로 계속 알림을 켜고 Slack에 스레드 첫 메시지가 생길 때까지 기다립니다. 이미 연결돼 있으면 다시 등록할 필요가 없습니다. 원격 터미널에서 정확한 대화 ID를 확인해 한 번 연결하세요. 아래의 `demo`는 원하는 이름으로 바꿔 쓰는 예시 별칭입니다.

```sh
notex targets
notex bind demo --conversation "대화-ID" --mention milestones
```

`대화-ID` 자리에 `notex targets`에서 확인한 `conversationId`를 넣습니다. 해당 대화의 Codex 실행 환경에서는 `notex bind demo --current`를 써도 됩니다. 이때 현재 ID는 `CODEX_THREAD_ID`에서 읽습니다. 응답의 PC와 대화 제목을 확인하세요. 별칭은 첫 글자를 문자 또는 숫자로 시작하며 이후 점, 밑줄, 하이픈을 포함해 64자까지 사용할 수 있습니다.

| `--mention` | 본인을 멘션하는 시점 |
| --- | --- |
| `milestones` (기본) | 단계 완료, 전체 완료, 최종 실패 |
| `result` | 전체 완료, 최종 실패 |
| `failure` | 최종 실패 |
| `none` | 멘션 없이 기록 |

멘션 여부와 관계없이 모든 이벤트를 답글로 보냅니다. 시작, 일반 정보, 경고는 본인을 멘션하지 않습니다. Slack 알림 설정에 따라 기기 푸시는 달라질 수 있습니다.

## 3. 워커 시작

터미널에서 `notex worker`를 실행해 두면 저장된 알림을 전송하고 처리 결과를 갱신합니다. 터미널 종료 뒤에도 보내려면 학습 프로세스, 감시기와 워커가 각각 계속 실행되어야 합니다. 사용자 systemd를 운영하는 서버에서는 다음 예시를 사용할 수 있습니다.

```sh
mkdir -p "$HOME/.config/systemd/user"
cp -n events/notex-events.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now notex-events.service
systemctl --user status notex-events.service
```

이 서비스는 기본 CLI 경로를 사용합니다. 기존 동명 유닛이 있으면 먼저 내용을 확인하세요. 로그아웃과 함께 사용자 서비스가 종료되는 환경이라면 서버의 작업 스케줄러나 관리자와 합의한 지속 실행 방법을 사용합니다. 설치기가 서비스나 로그인 설정을 자동으로 바꾸지 않습니다. 서비스 중지는 `systemctl --user disable --now notex-events.service`입니다.

## 4. 이벤트 보내기

아래 명령은 실제 연결된 스레드에 답글을 보냅니다. 예시에서 `run-001`은 한 번의 작업 실행을 가리킵니다. 작업을 다시 시작할 때는 새 ID를 지정하세요.

```sh
notex send demo "파일 변환 시작" --run run-001 --kind start
notex send demo "파일 확인 완료" --run run-001 --kind step --key check --progress 1/3
notex send demo "변환 완료" --run run-001 --kind step --key convert --progress 2/3 --detail "모든 파일을 변환했습니다."
notex send demo "파일 저장 완료" --run run-001 --kind done --progress 3/3 --detail "결과 파일을 저장했습니다."
notex status demo --run run-001
```

Slack 답글은 예를 들어 **@나 ✅ demo · 2/3 변환 완료**, 상세 정보, `run-001 · worker-01` 순으로 표시됩니다. 직접 입력한 멘션 문법은 일반 텍스트로 처리합니다. 서버가 설정된 본인만 멘션합니다. 🗑️ 반응은 해당 답글만 삭제합니다.

## 5. Python에서 사용하기

Python 3.9 이상을 사용합니다. 배포명은 `notex-sdk`, import와 CLI 이름은 `notex`입니다. **`pip install notex`는 다른 프로그램을 설치합니다.** 학습용 가상환경에서 아래 검사를 실행하세요. 이미 설치된 다른 패키지가 `notex`를 제공한다면 별도 환경을 사용합니다.

```sh
python python/check_install.py
```

검사가 통과하면 [notex-sdk](https://pypi.org/project/notex-sdk/)를 설치합니다. SDK 0.1.1은 별도로 설치한 Linux CLI 0.1.0과 호환됩니다. 이 버전의 CLI는 다시 설치할 필요가 없습니다.

```sh
python -m pip install "notex-sdk==0.1.1"
```

PyPI를 사용하지 않는 환경에서는 배포 파일에 포함된 휠을 설치할 수 있습니다. 휠 경로는 실제 파일 위치로 바꿉니다.

```sh
python -m pip install --no-index --no-deps ../notex_sdk-0.1.1-py3-none-any.whl
```

휠이 없으면 소스를 복사해 설치할 수 있습니다. 빌드 결과가 공개 파일 검사에 섞이지 않게 별도 디렉터리를 사용합니다.

```sh
build_dir=$(mktemp -d) && cp -R python "$build_dir/" && python -m pip install "$build_dir/python"
```

SDK는 기본적으로 `~/.local/bin/notex`를 확인하고 호출합니다. 다른 위치에 신뢰하는 CLI 0.1.0이 있다면 환경 변수 `NOTEX_CLI`에 절대 경로를 지정하세요. SDK가 별도로 Slack 토큰을 읽거나 CLI를 설치하지 않습니다.

```python
from notex import Run, notify

# 처음에는 dry_run=True로 형식만 확인합니다.
receipt = notify("빌드 완료", target="demo", kind="done", dry_run=True)
print(receipt)

# 아래는 실제 발송 예시입니다. 각 단계가 끝났을 때 해당 메서드를 호출합니다.
run = Run("demo", id="run-002")
run.start("파일 변환 시작")
run.step("파일 확인 완료", key="check", progress=(1, 3))
run.info("중간 결과 저장", key="save")
run.warning("파일 읽기 재시도 중", key="retry-1")
run.step("변환 완료", key="convert", progress=(2, 3))
run.done("파일 저장 완료", progress=(3, 3), detail="결과 파일을 저장했습니다.")
```

변환을 완료할 수 없으면 해당 단계 완료와 그 뒤의 성공 호출을 생략하고 `run.failed("파일 변환 실패", progress=(2, 3), detail="지원하지 않는 파일 형식")`를 호출합니다. 재시도할 수 있는 문제에는 `warning`을 씁니다. 호출자가 제공한 제목·상세만 전송하므로 민감한 로그나 인증 정보를 넣지 마세요.

### ID, 키, 진행 표시

- `Run("demo")`는 인스턴스마다 실행 ID를 한 번 생성합니다. `run.id`로 확인합니다. 단독 `notify`와 CLI `send`는 실행 ID가 없으면 호출마다 새 ID를 만듭니다. `kind` 기본값은 `info`입니다.
- `key`를 생략한 중간 이벤트는 호출마다 새 키를 갖습니다. 대기열 자체의 재전송에는 같은 키를 씁니다. 감시기가 재시작해 같은 로그를 읽을 수 있다면 **실행 ID와 단계 키를 모두 고정**합니다. 같은 ID·키·내용은 한 건으로 처리합니다. 같은 키로 내용을 바꾸면 충돌합니다.
- `start`와 `finish`는 예약 키입니다. `done`과 `failed`는 같은 종료 키를 사용합니다. 종료 후 새 단계는 거절됩니다. 실행 ID와 사용자 키는 ASCII 영숫자로 시작하고 점, 밑줄, 하이픈을 포함해 최대 128자입니다.
- `progress`는 표시용이며 생략할 수 있습니다. 현재 단계와 전체 단계 수는 양의 정수이고 전자가 후자보다 클 수 없습니다. 제목은 한 줄 100자, 상세는 줄바꿈 포함 800자까지입니다.
- 자동 감시기는 실제 완료 신호를 확인한 뒤 호출하고, 로컬 저장에 성공한 후에만 로그 위치를 갱신하세요. 유효하지 않은 Python 인수는 예외를 일으킵니다. CLI 실행·저장 오류는 경고와 `ok=False` 결과로 알립니다.

## 전송 확인과 연결 해제

`queued`는 로컬 저장을 확인한 상태입니다. `notex status demo --run run-001`는 워커가 마지막으로 확인한 상태를 보여 줍니다. 워커를 계속 실행하세요. `notex worker --once`는 현재 처리할 수 있는 항목을 한 차례만 처리하며, 예약된 다음 재시도나 수신 확인까지 기다리지 않습니다.

| 상태 | 의미와 조치 |
| --- | --- |
| `queued` | 로컬 전송 대기. 워커, 연결 상태와 오류 코드를 확인합니다. |
| `pending`, `sending` | Site 접수 또는 Slack 전송 중입니다. 전송 제한이 풀리면 워커가 다시 확인합니다. |
| `sent` | Slack이 해당 스레드의 메시지 발송을 확인했습니다. |
| `uncertain` | 전송 결과를 확인하지 못했습니다. 자동 재발송하지 않으므로 해당 스레드를 먼저 확인합니다. |
| `failed` | 전송 거절입니다. 학습의 실패를 알리는 이벤트 종류 `failed`와 구분하세요. |
| `cancelled` | 이전 등록이나 연결이 해제된 대상입니다. |

`notex unbind demo`는 해당 별칭의 미발송 알림을 취소합니다. Codex 대화와 학습 프로세스는 유지합니다. 음소거, 연결 해제, 등록 키 변경 시에는 이전 바인딩을 재사용할 수 없습니다. `notex targets`에서 `rebind_required`가 보이면 계속 알림 상태를 확인하고 다시 연결하세요. 별칭의 대화나 멘션 정책을 바꾸면 새 실행 ID를 사용하세요. 기존 실행을 다른 대상으로 넘기지 않습니다.

이벤트 본문은 Linux의 사용자 전용 `.agent-local/events.sqlite`와 Site DB에 남습니다. Slack 답글 삭제가 로컬 이력이나 서버의 중복 처리 기록을 삭제하지는 않습니다.
