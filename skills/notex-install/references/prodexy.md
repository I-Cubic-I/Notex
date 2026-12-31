# Windows에서 Prodexy 공용 브리지 사용하기

이 절차는 기본 설치 폴더의 작업 PC 한 대에 적용합니다. Node.js 24 이상, Windows PowerShell 5.1, 안정판 VS Code 기본 프로필과 신뢰할 수 있는 Prodexy Windows 0.5.0 패키지가 필요합니다. Linux Remote SSH에는 적용하지 않습니다. 기존 방식은 전환하기 전까지 유지됩니다.

## 준비와 전환

1. 진행 중인 작업과 알림을 마치고 결과가 불명확한 작업을 확인합니다. 작업 PC 에이전트와 모든 VS Code 창을 정상 종료합니다. 에이전트 잠금이나 저널을 삭제하지 마세요.
2. Prodexy 압축을 풀고 배포처의 SHA-256과 파일 목록을 확인합니다. 이 폴더에서 `node tools/windows.mjs plan`으로 경로와 충돌을 점검합니다. PC 페어링과 Site 설정은 유지합니다. PC 에이전트를 전환하기 전에 이 버전의 Sites 템플릿과 `drizzle/0013_local_reconnect.sql`, `drizzle/0014_connection_revision.sql`을 순서대로 배포합니다. 이미 적용한 마이그레이션은 다시 실행하지 않습니다. 기존 DB의 `devices`에 PC별 재연결 정책을 나타내는 `local_reconnect` 열이 추가됩니다. 기본값은 0이며 Prodexy 에이전트가 등록하거나 상태를 조회할 때 1로 설정합니다. `sessions.connection_revision`은 연결 해제 후 다시 등록한 시점의 설정 버전을 기록합니다.
3. 새 Notex의 `skills/notex-install`에서 아래 명령을 실행합니다. `$package`는 압축을 푼 Prodexy 폴더의 절대 경로입니다. 기존 에이전트를 업데이트할 때만 첫 번째 명령을 사용합니다. 새 PC라면 먼저 일반 설치와 페어링을 마칩니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Upgrade.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Manage.ps1 -Action Prodexy -ProdexyPackage $package
```

업데이트는 기본적으로 이전 공개본 `a867ddf`의 파일 목록을 대조합니다. 다른 배포본은 설치 당시 보관한 신뢰 가능한 `runtime-files.json`을 `-PreviousManifest`로 지정합니다. 현재 설치 파일에서 목록을 새로 만들지 마세요. 설치 파일이 다르거나 알 수 없는 파일이 있으면 중단합니다. 이전 버전은 `agent-before-prodexy` 폴더에 보존합니다. 관리 경로가 바뀌기 전에는 기존 브리지를 계속 사용할 수 있습니다.

Prodexy가 없으면 설치하고 호환 설치가 있으면 재사용합니다. 처음 제품을 등록할 때만 로컬 `watch`, `once`, `mute` 대화의 권한을 같은 트랜잭션에 저장합니다. `off`는 제외합니다. 페어링 정보, 대화 제목, 본문과 저널은 이전하지 않습니다. 제품을 이미 등록한 경우 재실행으로 회수한 권한이 되살아나지 않습니다. 공용 브리지를 사용하는 동안에는 기존 `Bridge` 및 `BridgeDisable` 명령을 실행하지 않습니다.

## 확인과 복구

- 시작 메뉴에서 VS Code를 새로 열고 원래 Codex 대화를 엽니다. Prodexy 패키지에서 `node tools/windows.mjs doctor notex`를 실행합니다. 설치·실행 빌드, 인증과 준비 상태를 확인합니다. Notex의 `Manage.ps1 -Action Doctor`도 실행한 뒤 `-Action Start`로 에이전트를 시작합니다. 진단은 작업을 보내지 않습니다.
- PC에서 직접 시작한 작업과 이 제품이 요청한 작업에는 기존 알림 규칙을 적용합니다. 다른 클라이언트의 결과·질문·첨부는 전송하지 않습니다. 출처를 알 수 없을 때는 보류하고 확인 후 다시 판단합니다. 다른 클라이언트의 작업은 일회성 알림을 소모하지 않습니다.
- `/mute`는 자동 알림만 끕니다. 실행 중인 Slack 작업은 수동 첨부와 완료 보고를 계속 지원합니다. `/off`를 처리하면 Site가 이전 연결에서 진행 중이던 Slack 작업의 완료 보고를 차단합니다. Codex 작업 자체는 계속 실행됩니다. 작업 PC의 원래 Codex 대화에서 다시 연결하세요. PC가 연결 해제를 확인하기 전에 재연결해도 이전 작업의 결과를 전송하지 않습니다. 재연결 응답을 잃으면 작업 PC에서 연결을 다시 요청하세요.
- `List`에서 `repair required`로 표시되면 현재 대화와 Site 등록을 대조합니다. 같은 대화를 계속 사용할 경우 원래 창을 열고 `Manage.ps1 -Action Repair -ConversationId <ID>`를 실행합니다. Site에 등록 요청을 다시 보내지 않고 해당 설치의 미완료 권한만 복구합니다. 연결을 해제하려면 `Off`를 사용합니다.
- 작업 또는 답변 수락 여부는 저장한 ID로 조회합니다. 결과가 불명확하면 원래 대화에서 처리 여부를 확인합니다. 다른 통신 경로로 같은 요청을 재전송하지 않습니다.
- 다른 제품도 사용하는 PC에서 Notex만 제거할 때는 에이전트를 중지한 뒤 `node tools/windows.mjs remove notex`를 실행합니다. 남은 제품의 권한과 공유 실행기는 유지됩니다.
- 이전 브리지로 돌아갈 때는 실행 중인 작업과 에이전트, VS Code를 종료합니다. 다른 제품이 없는지 확인하고 Prodexy 패키지에서 `node tools/windows.mjs rollback`을 실행합니다. 이전 공용 빌드로만 돌아간 경우 활성 상태를 다시 확인합니다. 공용 설치가 비활성화되고 이전 경로가 복구된 뒤에만 `Upgrade.ps1 -RestorePrevious`로 이전 에이전트를 복원합니다. 설치 당시 `-PreviousManifest`를 지정했다면 동일한 목록을 사용합니다.

실제 Slack 도착과 VS Code 대화 기록은 별도의 승인된 시험 대화에서 확인합니다. 자동 시험은 모의 Slack과 App Server를 사용합니다.
