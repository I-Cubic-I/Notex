# 파일·이미지 첨부

Notex에 연결된 대화의 최종 답변에 있는 로컬 Markdown 파일·이미지 링크를 같은 Slack 스레드의 실제 첨부 파일로 전송합니다. `watch`·`once` 완료 알림과 명시적인 Slack 후속 작업에 적용합니다.

## 자동 첨부

`[보고서](./output/report.pdf)` 또는 `![그림](./output/chart.png)`처럼 최종 답변에 링크를 넣습니다. 상대 경로는 그 Codex 턴의 작업 폴더를 기준으로 해석합니다. 절대 경로, 공백을 감싼 `<경로>`, `file:` URL도 지원합니다. `:12`, `#L12` 같은 줄 번호는 제거하고 파일 전체를 보냅니다.

웹 링크와 코드 예시 안의 링크는 첨부하지 않습니다. 같은 파일을 여러 번 언급해도 한 번만 전송합니다. 이미지는 Slack의 파일 미리보기를 사용하고, 답변 안의 링크는 Slack 파일 링크로 바꿉니다. 별도 이미지 블록을 추가하지 않습니다.

## Slack에만 보낼 파일 등록

최종 답변에 로컬 링크를 넣지 않으려면 작업 중 다음 명령으로 파일을 등록합니다. 연결된 정확한 대화에서 실행하세요.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<skill-root>\notex-install\scripts\Manage.ps1' -Action Attach -ConversationId $env:CODEX_THREAD_ID -FilePath 'C:\work\output\report.pdf'
```

진행 중인 턴을 확인할 수 없으면 정확히 확인한 `-TurnId`가 필요합니다. 이미 알림을 보냈거나 첨부 구성이 확정된 턴에는 추가하지 않습니다. 등록은 파일 내용의 로컬 사본을 만드는 작업이며, 그 턴의 완료 알림이 처리될 때 전송합니다. 등록 성공만으로 Slack 전송 완료를 의미하지 않습니다. 사용자 지정 설치 경로에는 같은 `-InstallRoot`를 전달하세요.

## 제한과 복구

- 파일당 20 MiB, 턴당 최대 10개입니다. 디렉터리·빈 파일·네트워크 공유 경로는 지원하지 않습니다.
- Notex 인증·캐시 폴더, `.codex`, `.local`, `.env` 파일, `secrets.xml`은 첨부하지 않습니다. 일반 문서의 내용까지 민감정보 검사하는 기능은 아니므로 보낼 파일을 확인하세요.
- 등록한 파일은 등록 시점의 내용, 자동 첨부 파일은 완료 처리 시점의 내용을 보냅니다. 전송 확인 후 로컬 사본을 정리하며 복구용 상태 기록은 남깁니다.
- 파일 실패는 완료 답변에 표시합니다. 전송 결과가 불확실하면 중복 업로드·공유를 자동 반복하지 않습니다. Slack 스레드를 확인한 뒤 필요하면 새 턴에서 다시 요청하세요.
- 이번 기능은 **작업 PC → Slack** 방향입니다. Slack에 올린 파일을 PC로 내려받아 Codex 입력에 연결하는 기능은 포함하지 않습니다.

## 구성과 업데이트

Slack Bot Token에 `files:write`, `files:read`가 필요합니다. 새 설치의 [manifest](../../templates/sites-relay/slack-app-manifest.json)에 포함되어 있습니다. 기존 앱에 권한을 추가했다면 **Reinstall to Workspace**로 적용하세요.

Site와 DB 마이그레이션을 먼저 배포하고 작업 PC 에이전트 및 세 Notex 스킬을 업데이트합니다. PC 연결·로컬 저널은 보존합니다. Socket Mode 수신기와 VS Code 브리지는 변경하지 않습니다.

Site가 [업로드 주소 발급](https://docs.slack.dev/reference/methods/files.getUploadURLExternal/)을 요청하면 PC가 Slack의 제한된 업로드 주소로 파일 바이트를 직접 보냅니다. Site가 [공유 완료](https://docs.slack.dev/reference/methods/files.completeUploadExternal/)를 처리하고 [파일 조회](https://docs.slack.dev/reference/methods/files.info/)로 정확한 스레드의 공유를 확인합니다. PC에 Slack Bot Token을 주지 않으며 Site에 파일 바이트를 저장하지 않습니다.
