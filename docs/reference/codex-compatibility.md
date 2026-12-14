# Codex 확장 호환성과 로컬 브리지

Linux Remote SSH에는 Unix 소켓 브리지와 Linux 설치 도우미를 제공합니다. 아래 Windows 절차 대신 [Linux 안내](../setup/04-linux.md)를 사용합니다. Linux 런타임 테스트와 실제 원격 Codex·Slack 왕복 검증은 구분하며, x64 컨테이너 테스트만으로 모든 Linux 배포판이나 arm64 동작을 확인했다고 표시하지 않습니다.

연결된 PC의 경고 아이콘과 버전·조치 안내는 [Site 호환성 진단](pc-diagnostics.md)에서 확인합니다. 진단 대기와 오래된 결과는 정상 연결로 취급하지 않습니다.

기존 Notex 어댑터는 VS Code Codex 확장의 내부 `codex-ipc` named pipe를 사용했습니다. 설치된 `26.1201.41126`에서는 이 경로가 제거되어 버전 허용 목록만 바꾸어도 연결되지 않습니다. 이제 선택적으로 **VS Code가 사용하는 동일한 Codex App Server의 표준 입출력**을 중계하는 로컬 브리지를 제공합니다.

## 유지되는 사용 흐름

1. VS Code 대화에서 `$notex` 또는 `$notex-connect`를 사용하면 PC 채널에 그 대화의 Slack 스레드가 만들어집니다.
2. 스레드 안의 봇 멘션은 로컬에 등록된 정확한 대화 ID로 전달됩니다.
3. 그 대화를 소유한 VS Code 프로세스에서 후속 작업을 실행하고 같은 Slack 스레드로 결과를 보냅니다.

브리지는 새 대화 생성·복제·별도 프로세스 재개를 제공하지 않습니다. PC 채널의 일반 메시지로 새 대화를 만드는 기능도 포함하지 않습니다. 여러 프로세스가 같은 대화를 소유하면 자동 선택하지 않고 중단합니다.

## 설치와 원복

[Windows 작업 PC](../setup/04-work-pc.md)에서 `Manage.ps1 -Action Bridge`를 실행합니다. Notex는 사용자 PATH 끝에 전용 폴더를 추가하고 VS Code의 **개발용 설정** `chatgpt.cliExecutable`에 `"codex"`를 지정합니다. 현재 작업을 마친 뒤 모든 VS Code 창을 닫고 시작 메뉴에서 다시 열어 `Doctor`로 확인하세요. [Linux 작업 PC](../setup/04-linux.md)는 원격 사용자의 `~/.local/bin/codex`를 사용합니다.

이 설정은 [VS Code 전체에 적용](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration)되므로 Remote SSH에서도 같은 이름을 사용합니다. 실제 실행 파일은 Codex가 실행되는 PC에서 찾습니다. 확인한 확장은 자식 프로세스의 PATH 끝에 자체 실행 파일 폴더를 추가합니다. 따라서 Notex나 다른 Codex 명령이 없는 PC에서는 확장에 포함된 Codex가 실행됩니다. 일반 터미널의 PATH에 Codex가 등록된다는 보장은 없습니다.

다른 Codex 실행 파일이 먼저 검색되면 그 버전이 선택될 수 있습니다. 설치 도우미는 충돌을 발견하면 중단합니다. [App Server 표준 입출력](https://learn.chatgpt.com/docs/app-server)과 별개로 확장의 실행 방식은 향후 변경될 수 있습니다.

Windows에서 원복하려면 `Manage.ps1 -Action BridgeDisable`을 실행하고 VS Code를 완전히 종료한 뒤 다시 엽니다. Notex가 추가한 PATH 항목만 제거하고 설정을 기본값(`null`)으로 복원합니다. 원래 값이 `"codex"`였다면 유지합니다. PC 등록·저널·Site 인증은 보존됩니다. 접속용 PC에서 이 설정을 해제하면 원격 브리지에도 연결되지 않을 수 있습니다.

## 다른 PC에서 Codex가 열리지 않을 때

1. VS Code 명령 팔레트의 **Preferences: Open User Settings (JSON)**에서 `chatgpt.cliExecutable`을 확인합니다. Remote SSH 문제라면 접속용 PC의 사용자 설정을 확인합니다.
2. 이 PC에 없는 예전 Notex 경로가 [설정 동기화](https://code.visualstudio.com/docs/configure/settings-sync#_exclude-settings-and-extensions)로 복사됐다면 해당 설정만 삭제합니다. 이 PC에서 기존 Notex 브리지를 사용 중이라면 최신 브리지 설정으로 전환합니다.
3. 작업을 마친 뒤 VS Code를 완전히 종료하고 다시 엽니다. 설치 도우미는 설정 동기화 제외 목록을 변경하지 않습니다. 다른 PC에서 별도의 실행 경로를 지정해야 한다면 해당 PC에서만 동기화 제외 여부를 확인하세요.

## 통신과 실행 범위

- Windows 계정 전용 로컬 폴더에 암호화한 자격 증명을 저장하고, 이를 확인하는 named pipe를 사용합니다. 외부 HTTP 포트를 열지 않습니다. `.bridge-local`은 Git에 포함하지 않습니다.
- VS Code의 초기화·일반 메시지·승인 요청은 그대로 통과시킵니다. Notex의 내부 조회 결과는 VS Code 응답과 구분합니다. 상태 조회에는 대화 본문·추론·개인 경로를 반환하지 않습니다.
- 후속 요청은 원래 대화에 마지막으로 적용된 모델·실행 권한·도구 설정을 사용합니다. 아직 보내지 않은 작성창의 변경 사항은 적용되지 않았을 수 있습니다. 필요한 승인은 VS Code에서 처리합니다.
- `/model`로 지정한 경우 그 대화의 Slack 요청에만 모델·추론 강도를 명시합니다. 실행 권한·작업 위치·도구 설정은 변경하지 않습니다. 관리 조회는 `turn/start`를 호출하지 않습니다. [관리 명령 안내](slack-commands.md)를 확인하세요.
- 이미 작업 중이거나 연결이 끊겼다면 실행하지 않습니다. 전송 후 결과가 불확실한 요청은 자동 재전송하지 않습니다. 실행 여부를 확인한 뒤 사용자가 다음 행동을 정합니다.

## 검증 범위

확장 `26.1201.41126`에서 실제 번들 실행 파일을 사용한 **초기화·인증된 로컬 연결·빈 대화 목록 조회·정상 종료**를 확인했습니다. 자동 테스트는 원래 대화 ID 전달, 승인 메시지 전달, 중복 실행 차단, 여러 창의 소유권 판별, 연결 해제와 불확실한 전송, 설정 보존을 검사합니다. 실제 Slack 요청이 열린 VS Code 대화에서 실행되는 왕복 검증은 별도입니다. `Doctor` 통과만으로 그 왕복이 완료됐다고 표시하지 않습니다.

| 진단 코드 | 확인할 것 |
| --- | --- |
| `IPC_TRANSPORT_UNAVAILABLE` | 구형 통신 경로 제거. 로컬 브리지 설정 필요 |
| `IPC_BRIDGE_NOT_RUNNING` | 활성화된 VS Code 브리지 없음. 설정과 창 다시 로드 확인 |
| `IPC_VERSION_MISMATCH` | 구형 어댑터에서 검증하지 않은 확장 버전 |
| `IPC_EXTENSION_MISMATCH` | 설치 기록·manifest·확장 소스 확인 실패 |
| `IPC_EXTENSION_AMBIGUOUS` | 활성 설치 또는 대화 소유 프로세스가 하나로 확인되지 않음 |
| `IPC_NO_OWNER` | 원래 대화가 해당 VS Code 프로세스에 로드되지 않음 |
| `IPC_BUSY` | 원래 대화에서 작업 또는 요청 전송이 진행 중 |
| `IPC_OUTCOME_UNKNOWN` | 전송 후 실행 확인 실패. 자동 재시도하지 않음 |
