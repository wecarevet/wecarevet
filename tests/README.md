# tests — 검진서 작성기 자동 검사

    python3 tests/e2e_checkup_version.py     # 접속 시 자동 최신버전 갱신 (19항목)
    python3 tests/e2e_checkup_inline_buttons.py
    python3 tests/e2e_checkup_automation.py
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
