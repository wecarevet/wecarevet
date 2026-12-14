# tests — 검진서 작성기 자동 검사

    python3 tests/e2e_checkup_version.py     # 접속 시 자동 최신버전 갱신 (19항목)
    python3 tests/e2e_checkup_inline_buttons.py
    python3 tests/e2e_checkup_automation.py
    python3 tests/e2e_checkup_pdf.py
    python3 tests/e2e_checkup_cloud.py       # ☁️ 클라우드 임시저장 동기화 (68항목 · Supabase 목킹)
    node tests/checkup_logic_test.mjs        # 체중 파서 · 소견 자동작성 회귀

Playwright(Python) + chromium 이 필요하고, 검사 파일이 작업 폴더를 http 로 직접 띄운다.
이 환경에서 chromium 이 라이브러리를 못 찾을 때는 `LD_LIBRARY_PATH=/workspace/debs/root/usr/lib/x86_64-linux-gnu:/workspace/debs/root/lib/x86_64-linux-gnu` 를 붙인다.

## checkup.html 을 고칠 때 — 버전 올리기 (필수)

`checkup.html` 은 접속하면 `checkup-version.json` 을 읽어, 배포본이 더 새로우면
`checkup.html?v=<버전>` 으로 한 번만 다시 받아 온다. 그래서 **내용을 고친 배포에는 버전을 반드시 함께 올린다.**

1. `checkup.html` 머리말의 `window.CHECKUP_BUILD_VERSION = 'YYYYMMDD-N'` 을 올린다.
2. `checkup-version.json` 의 `version` 을 **같은 값**으로, `updatedAt`·`note` 를 갱신한다.
3. `python3 tests/e2e_checkup_version.py` 로 두 값이 같은지 확인한다(1번 검사가 대조한다).
4. `downloads/위케어_건강검진결과서_편집기.html` 사본도 같이 복사한다.

버전을 올리지 않으면 브라우저·CDN 캐시(최대 10분)에 남은 옛 화면을 원장님이 계속 보게 된다.

동작 규칙(자세한 것은 checkup.html 머리말 주석):

- `file://` 로 연 로컬 사본에서는 버전 확인을 하지 않는다.
- 이미 입력·클릭을 시작한 화면은 말없이 새로고침하지 않고 툴바 배지를 `v<현재> → v<새것>`(노란색)으로 바꾼다. 누르면 새로 고침.
- 한 세션에서 같은 버전으로는 한 번만 새로고침한다(sessionStorage `checkup_reloaded_v`) — 무한 리로드 방지.
- `checkup-version.json` 이 없거나 오류면 조용히 넘어간다.

## ☁️ 클라우드 임시저장 (2026-12-14)

`checkup.html` 은 Supabase 에 임시저장을 함께 올려 진료실 PC·폴드에서 같은 목록을 쓴다.

- 설정: 상단 배너 **☁️ 클라우드 연결** 또는 📂 임시저장 목록 머리의 **☁️ 클라우드 연결** →
  Supabase URL·anon key·이메일·비밀번호 (또는 EMR 설정 JSON 붙여넣기).
- 값은 그 브라우저의 `localStorage['wecare-checkup-cloud-v1']` 에만 저장된다 —
  **공개 저장소(checkup.html 소스)에 URL·키·이메일을 절대 넣지 않는다.**
- 표는 WeCare EMR 과 같은 `attachments`, mime 은 `application/vnd.wecare.checkup-draft+json`.
  본문은 `memo`(JSON), `patient_id`·`data_url` 등은 비운다(EMR 사진함·결과서 목록과 섞이지 않게).
  행 id 는 `ckdraft_<검진일 8자리>_<환자이름|검진일 해시>` — 어느 기기에서 저장해도 같은 행을 덮어쓴다.
- 본문이 6MB 를 넘거나 서버가 413 을 주면 **사진만 빼고** 글을 올리고 그렇게 알린다.
- 토큰이 만료되면 `auth/v1/token?grant_type=refresh_token` 으로 자동 갱신한다.
- `tests/e2e_checkup_cloud.py` 가 Auth/PostgREST 를 목킹해 연결·저장·다른 기기 복원·삭제·
  갱신·413 재전송·소스 감사까지 확인한다(실제 Supabase 로는 아무 것도 보내지 않는다).
