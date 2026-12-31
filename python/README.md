# Notex SDK

Linux에서 실행하는 작업의 시작, 진행 상황, 완료 또는 실패를 기존 Notex Slack 스레드에 알립니다. 한 번의 실행에 속한 알림은 `Run`으로 묶고, 단일 알림은 `notify`로 보냅니다.

## 설치

Python 3.9 이상과 Node.js 24 이상이 필요합니다. **`notex` CLI는 별도로 설치해야 합니다.** [Linux 작업 PC 설정](https://github.com/I-Cubic-I/Notex/blob/main/docs/setup/04-linux.md)과 [CLI 설치 및 연결 가이드](https://github.com/I-Cubic-I/Notex/blob/main/docs/reference/events.md)를 따르세요.

`pip install notex`는 다른 프로그램을 설치합니다. 이미 `notex` 모듈이 있다면 새 가상환경을 사용하세요. SDK 0.1.1은 기존 Linux CLI 0.1.0과 호환됩니다. 기본 경로는 `~/.local/bin/notex`입니다. 다른 위치의 CLI를 쓰려면 `NOTEX_CLI`에 실행 파일의 절대 경로를 지정하세요.

```sh
"$HOME/.local/bin/notex" --version
python -m pip install notex-sdk
```

## 발송 없이 확인하기

`dry_run=True`로 CLI 호출과 입력 형식을 확인합니다. 대기열에 저장하지 않으며 스레드 연결이나 Slack 도착 여부는 검사하지 않습니다.

```python
from notex import notify

print(notify("파일 확인 완료", target="demo", kind="step", dry_run=True))
```

## 단계별 알림 보내기

실제 발송에는 이벤트 API가 활성화된 Notex Site와 페어링된 Linux 에이전트가 필요합니다. 아래의 `demo`는 예시 별칭입니다. 계속 알림을 켠 대화에 `notex bind`로 원하는 별칭을 연결하고, 별도 터미널이나 서비스에서 `notex worker`를 실행해 두세요.

```python
from notex import Run

run = Run("demo", id="run-001")
run.start("파일 변환 시작")
# 입력 파일을 확인한 뒤
run.step("파일 확인 완료", key="check", progress=(1, 2))
# 변환이 성공하면
run.done("파일 변환 완료", progress=(2, 2))
```

변환을 완료할 수 없으면 `run.failed("파일 변환 실패")`로 실행을 종료하세요. `done`과 `failed` 중 하나만 호출합니다.

- 새 작업에는 새 실행 ID를 쓰세요. `id`를 생략하면 자동 생성되며 `run.id`로 확인할 수 있습니다.
- 감시기가 재시작해 같은 단계를 다시 읽을 때는 같은 실행 ID와 단계 `key`를 사용하세요. 내용까지 같으면 한 건으로 처리합니다. `key`를 생략하면 단계 호출마다 새 키가 생깁니다.
- `queued`는 로컬 저장, `sent`는 Slack 발송 확인을 뜻합니다. `notex status demo --run run-001`로 워커가 마지막으로 확인한 상태를 조회하세요.
- SDK는 기존 PC 인증을 사용합니다. 이벤트 내용은 로컬과 Site에 저장되므로 토큰이나 민감한 로그를 넣지 마세요.
