# Notex Relay Site·수신기 템플릿

개인 운영 정보가 없는 배포용 소스입니다. [전체 설치 가이드](../../docs/setup/README.md)에서 시작하세요. 자신의 계정으로 새 Site와 Slack 앱을 만들며 기존 운영자의 주소·토큰·DB는 사용하지 않습니다.

| 경로 | 역할 |
| --- | --- |
| `app/` | 관리자 로그인, PC·수신기 연결, 채널·작업 상태 화면 |
| `relay/`, `worker/` | 인증·등록·대기열·Slack 전송 API |
| `db/`, `drizzle/` | 스키마와 데이터가 없는 DB 마이그레이션 |
| `receiver/` | Windows Socket Mode 수신기 |
| `tests/` | 가짜 Slack·IPC를 사용하는 회귀 테스트 |
| `.env.example` | 빈 서버 설정 예시 |
| `.openai/hosting.json` | D1 `DB` 바인딩. Site ID는 생성 후 설정 |

이 디렉터리를 별도 작업 폴더로 복사하거나 Sites 스킬의 `--template-source` 절차로 가져오세요. 새 `project_id`를 설정한 뒤 테스트·빌드를 확인하고 소유자 전용으로 배포합니다. Public 전환이나 외부 웹훅 등록은 필요하지 않습니다.

Node.js 24 이상을 사용합니다. 독립적인 Windows 로컬 검증 명령은 다음과 같습니다.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

Windows의 수신기 보안 입력·암호화 검증은 `npm.cmd run test:pairing`으로 실행합니다. 모든 테스트는 가짜 자격 증명을 사용하고 실제 Slack이나 운영 Site에 연결하지 않습니다. 배포는 [Site 안내](../../docs/setup/02-sites.md)의 Sites 워크플로를 사용합니다. 빌드만으로 호스팅이나 인증 설정이 생성되지는 않습니다.

수신기에는 npm 의존성 설치가 필요하지 않습니다. [수신기 안내](receiver/README.md)를 보세요. 작업 PC 에이전트는 저장소 루트의 `skills/notex-install`을 통해 설치합니다. `tests/work-pc`는 호환성 테스트용 코드입니다.

환경 설정을 채운 파일, `.receiver-local`, 빌드 출력, 로그, 개인 프로젝트 ID가 설정된 별도 프로젝트를 공개 원본에 덮어쓰지 마세요. 테스트 데이터의 `TTEST`, `UTEST` 등은 실제 Slack 계정이 아닙니다.
