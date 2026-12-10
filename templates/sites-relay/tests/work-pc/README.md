# 작업 PC 호환성 테스트용 코드

`engine.mjs`와 `polling.mjs`는 공개 패키지의 `skills/notex-install/assets/agent/`에서 가져온 동일한 파일입니다. 템플릿을 별도 Site 프로젝트로 복사해도 수신기 → Relay → PC 동작을 가짜 IPC로 테스트할 수 있도록 포함했습니다.

설치 가능한 PC 실행기는 저장소의 `skills/notex-install`을 사용하세요. 이 폴더에는 실제 Codex를 조작하는 IPC 어댑터나 인증 정보가 없습니다. 저장소 루트의 `node tools/audit.mjs`는 두 복사본이 원본과 같은지도 확인합니다.
