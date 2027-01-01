# tests — 검진서 작성기 자동 검사

    python3 tests/e2e_heart_report.py        # 🫀 심장 보고서 독립 페이지 — 개 MMVD·고양이 HCM/DCM/RCM·동반 진단 칩·사진 OCR·HTML/PDF·모바일 1440/673/360 · 정상 병기 · 임시저장 완료 표시 · 02 확인한 점 직접 편집 · 다음 재진일 개월 버튼 (710항목)
    node tests/heart_report_test.mjs         # 🫀 심장 보고서 계산(TRPG·MINE·ACVIM·고양이 병기·심벽 두께)·동반 진단·문서·단계별 멘트·정상 병기·완료 표시·02 확인한 점 직접 편집·다음 재진일 월 단위·OCR 파서 (904항목)
    python3 tests/e2e_stocks_rebalance.py     # stocks 리밸런싱·배당 캘린더 · PC/모바일 (144항목)
    python3 tests/e2e_checkup_version.py     # 접속 시 자동 최신버전 갱신 (19항목)
    python3 tests/e2e_staff_edit_print.py   # 🖨️ 원내 동의서·A5 안내문·인사 서식·임상 계산기 — 빈칸 입력·문구 수정·초기화·인쇄 CSS (98항목)
    python3 tests/e2e_staff_paper_size.py   # 🖨️ staff-a5 서식별 기본 용지(안내문 A5·초진차트/신체검사표/약제 확인표 A4) — 전환·분류별 기억·미리보기 비율·@page·PDF 1장·360 (72항목)
    python3 tests/e2e_staff_pending_alert.py # 🔔 스태프 메인 발송 대기 알림 — 검진서·심장보고서 고대비 경고 배너·.has-pending 카드·sticky 스트립·배지·탭 제목·30초 폴링·AA 대비·reduced-motion (193항목)
    python3 tests/e2e_guardian_portal.py    # 🐾 마이 위케어(보호자용 앱 guardian.html + 스태프 관리 staff-guardian.html) — 링크+뒤4자리 로그인·5회 잠금·보고서/접종/보험서류·심장보고서 클라우드 가져오기·보안·반응형 (118항목)
    python3 tests/e2e_checkup_inline_buttons.py
    python3 tests/e2e_checkup_automation.py
    python3 tests/e2e_checkup_pdf.py
    python3 tests/e2e_checkup_photo_pdf.py  # 사진 칸 PDF → 내장 사진 낱개 추출 (로고 제외·중복 제거·쪽 전체 폴백·검사 사진·04 블록·끌어다 놓기·90° 회전) (64항목)
    python3 tests/e2e_checkup_cloud.py       # ☁️ 클라우드 임시저장 동기화 (128항목 · Supabase 목킹 · 사진 40장)
    python3 tests/e2e_checkup_drafts_split.py # 저장 목록 — 실제 임시저장과 이 기기 자동저장 백업 분리 (43항목)
    python3 tests/e2e_cloud_share_sync.py    # ☁️ 검진·심장 로그인 공유 · 간단 로그인 창 · 기기 보관 초안 자동 업로드 · 미연결 임시저장 안내 (108항목 · Supabase 목킹)
    python3 tests/e2e_checkup_lab_notes.py   # 🩸 전체 혈액검사 47종·보호자 설명·이상 안내문·ChatGPT 복사·다음 검진일·RETIC(%) (51항목)
    python3 tests/e2e_checkup_legacy_cp.py    # 🧹 05 옛 자동 5줄 자동 정리 · 플러스벳 검사지 날짜 반영 (33항목)
    python3 tests/e2e_checkup_toolbar.py      # 상단 툴바 한 줄·▾ 도구 메뉴·☁️ 배지회 (1440/1280/673/360px · 43항목)
    python3 tests/e2e_checkup_docfit.py       # 📱 모바일·폴드 A4 결과서 화면 폭 맞춤(zoom)·100% 원본 토글·인쇄 100%·#tmpPanel/#arcPanel 글자 잘림 (69항목)
    python3 tests/e2e_checkup_list_speed.py [루트]  # ⚡ 저장 목록 초고속 로딩 벤치마크 — 사진 큰 초안 23건(약 37MB) 목록 열기·필터·검색 ms 측정 (개선 전/후 비교)
    python3 tests/e2e_checkup_appendix.py     # 📎 보호자 안내서 부록(강아지 5장·고양이 4장) 자동 감지·견종 강조·BCS 선택/소견 파싱/카드·체크표·체중관리 강조·인쇄 PDF·내용/오타·저장 (110항목)
    node tests/checkup_logic_test.mjs        # 체중 파서 · 소견 자동작성 회귀
    node tests/checkup_lab_test.mjs          # 혈액검사 사전(설명·높음/낮음)·망상적혈구/감별 % 읽기·안내문·프롬프트·다음 검진일 규칙 (60항목)
    node tests/checkup_meta_test.mjs         # 05 옛 5줄 정리 규칙 · 검사지 머리말 날짜(플러스벳 회색 띠) 해석 (31항목)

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

## 🔔 스태프 발송 대기 알림 강조 — 빨강·주황 경고 배너 · .has-pending 카드 · sticky 스트립 (2026-12-29 · staff-pending.js ?v=20261229-1)

- **배너 `#pendingAlert` 고대비 경고 톤** — 3px `#b91c1c` 테두리 + 빨강→주황 헤더(`#dc2626→#c2410c`) + 흰 글씨, `#fff4ee` 본문. 라이브 점(`.pa-live`)이 깜빡이고, 큰 숫자 배지(`#pendingBigNum`, 28px · 모바일 26px) + `발송 대기 보고서 N건`(22px · 모바일 20px) + 흰 칩 환자명(`#pendingNames`), `열기 →`(`.pa-open`) 44px 빨강 버튼. 1건 이상이면 은은한 테두리 글로우(`paGlow`) 지속, `prefers-reduced-motion: reduce` 면 정지.
- **카드 `.has-pending`** — 발송 대기 종류의 카드(`a[href="checkup.html"]`, `a.heart-report`)에만 `staff-pending.js` 가 토글: 3px `#fdba74` 테두리 + 뜨거운 그라데이션(`#c2410c→#b91c1c→#991b1b`) + 주황 글로우(`cardGlow`). `.pending-badge` 는 `#dc2626`+흰 글씨 14px 800, `6px 14px` 패딩, 흰 링.
- **sticky 스트립 `#pendingSticky`** — `<main>` 머리, `position:sticky; top:59px`(topbar 59px 바로 아래, z 190). `발송 대기 보고서 N건 · 검진 N건 · 심장 N건` + `열기 →`(`#pendingStickyOpen`, 검진 우선·없으면 heart-report). 글자(`#pendingStickyJump`)를 누르면 맨 위로 올라가 배너에 포커스. 0건·로그아웃·실패 시 숨김.
- **유지** — 기존 id/셀렉터·경량 조회·30초 폴링·`new-alert` 펄스+토스트·탭 제목·`@media print` 숨김(배너·배지·스트립). 모든 텍스트 WCAG AA ≥ 4.5:1 (테스트가 계산해 확인).
- **검증** — `python3 tests/e2e_staff_pending_alert.py` (193항목, 360/673/1440 · 대비 · reduced-motion · 인쇄 · 클릭 점프). 스크린샷 `downloads/staff-pending-loud-1440.png`, `staff-pending-loud-360.png` (+ `-scrolled`).

## 🖨️ 원내 접수표·서식 서식별 기본 용지 — 안내문 A5 · 초진차트/신체검사표/약제 확인표 A4 (2027-01-01 · staff-a5 ?v=0101a2)

- **기본값 규칙** — `staff-a5.html` 13종 각각 `data-cat`(handout/form)·`data-paper`(A5/A4) 를 갖는다. **보호자 안내문 10종**(접종 부작용·수술 후·스케일링 후·귀 진료 후·안약 주의사항·안약표·슬개골 수술 후·심장병·소염진통제·항암제)은 **A5 기본**, **원내 서식 3종**(초진차트·신체검사표·약제 확인표)은 **A4 기본**. 서식을 열거나 드롭다운으로 바꿀 때마다 그 서식의 기본 용지가 자동 적용된다.
- **직접 바꾸면 분류별로 기억** — 툴바 `A5` / `A4` 토글을 누르면 현재 서식의 분류 키 `localStorage['wecare_staff_paper_handout']` 또는 `['wecare_staff_paper_form']` 에만 저장 — 안내문을 A4로, 초진차트를 A5로 바꿔도 서로 꼬이지 않는다. 옛 `wecare_staff_paper` 키는 무시하고 지운다. 환자 입력값은 저장하지 않고, 기본값으로 열기만 하면 저장하지 않는다.
- **라벨** — 툴바 버튼은 현재 서식의 기본값에 맞춰 `A5 (기본) / A4` (안내문) 또는 `A5 / A4 (기본)` (서식)로 표시하고, 인쇄 버튼도 `A5 인쇄`/`A4 인쇄`로 바뀐다. A4에서는 `A4에 같은 서류 2부` 숨김(A5에서는 그대로).
- **A4 확대** — A4 선택 시 그 서식(148×210mm · 약제 확인표 147.6×209mm)을 210×297mm 한 장에 꽉 차게 1.412배 확대(`zoom`), 미리보기도 A4 비율, `@page`는 `A4 portrait`.
- **다른 원내 서식** — `staff-consents.html`(동의서 14종)은 이미 `A4 한 장 / A5 두 쪽` 토글(A4 기본), `staff-forms.html`(인사 4종)·`handout.html`·`consent.html`·`discharge.html`·`dose.html`·`cri_calculator.html` 등은 A4 기본(변경 없음). `staff.html` 섹션 제목을 `안내문 A5 · 서식 A4 바로 인쇄`로, 안내 문구·`?v=0101a2` 갱신.
- **검증** — `e2e_staff_paper_size.py` 72 PASS(13종 기본 용지 자동 적용 · 분류별 기억·새로고침 유지 · 13종 기본 PDF 각 1장 148×210 / 210×297mm · 반대로 바꾼 5종 PDF 1장 · 13종 넘침 0 · 1440/360 가로 넘침 0 · 콘솔 오류 0) · `e2e_staff_edit_print.py` 98 · `e2e_staff_safety.py` · `e2e_pretendard_fonts.py` 223 · `e2e_clinic_pages.py` PASS. 캡처 `downloads/staff-a5-default-a4-form.png`, `downloads/staff-a5-default-a5-handout.png`, `downloads/staff-a5-default-a4-medcheck.png`, `downloads/staff-quick-a5-section.png`.

## 🖨️ 원내 동의서·A5 안내문·인사 서식·계산기 — 빈칸 입력 · 문구 수정 · 바로 인쇄/PDF (2026-12-28 · staff-a5/consents ?v=1228a1)

- **공통 UX** — 빈칸은 화면에서 연한 하늘색(#e3f2fd)+점선 밑줄, 인쇄(@media print)에서는 배경·점선·테두리·툴바·빠른입력 바가 모두 사라진다. 값은 화면 메모리에서만 쓰고 저장·전송하지 않는다.
- **staff-consents.html (동의서 14종)** — `✏️ 본문 수정` 토글(안내 문구만 편집 대상 `data-be`, 다시 누르면 해제·수정 유지), `빠른 입력`(보호자명·연락처·반려동물·날짜 → 14종 빈칸·연/월/일·날짜 자동 채움, 직접 고친 칸은 덮어쓰지 않음, `지우기`), 빈칸 148개.
- **staff-a5.html (A5 13종)** — 같은 `✏️ 본문 수정`·`빠른 입력`(초진차트 보호자/연락처/반려동물/날짜·연도, 신체검사표 환자명·검사일). 빈칸 289개 유지, 손 안내문 8종은 본문 수정으로 글자 편집.
- **staff-forms.html (인사 서식 4종)** — 표준 근로계약서 `.name`·`i` 32칸, 연장·파트타임 `_`/공백 날짜칸, 사직서 행/날짜칸 입력칸화 · `✏️ 본문 수정` · `초기화` · `🖨️ 인쇄 / PDF`.
- **cri_calculator.html** — `메모` 입력 → 인쇄 머리말(체중·종·메모·탭·날짜) · `🖨️ 인쇄 / PDF` · 인쇄 CSS(상단·탭·툴바 숨김, 현재 탭만). 계산 공식·검증 로직 무변경.
- handout/discharge/consent/dose 는 이미 빈칸 입력·인쇄/PDF 버튼·인쇄 CSS 가 있어 점검만.
- **staff.html** — A5/동의서 링크 버전 `?v=1228a1`, 인사 서류는 수정 화면으로 직행, 설명에 수정·인쇄 문구 추가.
- **테스트** — `e2e_staff_edit_print.py` 신규 98 PASS · `e2e_staff_safety.py` PASS · `e2e_pretendard_fonts.py` 223 PASS · `e2e_clinic_pages.py` PASS.

## ✅ 검진·심장보고서 완료·발송 완료 목록 분리 · 정상(N) 12개월 자동 멘트 제거 (2026-12-28 · heart-report ?v=20261228-5 · checkup v20261228-1)

- **저장 목록 3단계 워크플로(두 페이지 공통)** — `작성 중` → `완료` → `✅ 완료 · 발송 가능`(발송 대기, 초록 상자) → `발송 완료` → `📨 발송 완료`(차분한 회색·파란 톤, 발송 시각 배지) → `발송 취소` → `완료 취소`(작성 중, `done:false, sent:false`).
  - 완료 칸 안에서는 **발송 대기(미발송)가 항상 위, 발송 완료가 아래** — 섞여도 선생님들이 아직 안 보낸 건을 바로 찾는다. 발송 완료 행은 `is-sent` + `📨 발송 완료` 배지, 버튼 `발송 취소`.
  - 상단 필터 칩: **`전체 N` / `발송 대기 N` / `발송 완료 N` / `작성 중 N`** (검색어와 함께 동작). 검색이 한쪽에만 걸리면 그 구역만 보이고, 완료 0건이면 전체 보기에서 완료 구역을 숨김.
  - **심장보고서** `heart-report.html`·`assets/heart-report/drafts.js`·`editor.css`: `summary` jsonb 의 `done`·`sent`·`sentAt`(DB 스키마 변경 없음), 로컬 IndexedDB 색인 행 `markLocalState(patch)`. `groupDraftRows`·`filterDraftRows`·`draftDoneCounts({all,done,pending,sent,open})`·`draftIsSent`.
  - **검진서** `checkup.html`·`checkup-version.json`: 각 임시저장 행(`!rec.auto`, 로컬·클라우드 전용 줄 모두)에 `완료`/`발송 완료` 버튼, `✅ 완료 · 발송 가능(초록)` → `📝 임시저장 (작성 중)` → `이 기기 자동저장(기본 접힘)` 3단.
    상태는 IndexedDB 레코드와 클라우드 `memo` JSON 최상위 `done/doneAt/sent/sentAt` 에 저장(`cloudStateDoc`, PATCH memo — 본문·사진 그대로, 경량 행은 누른 1건만 내려받음).
    경량 목록 RPC `public.checkup_draft_list(integer)` 에 `done boolean, done_at bigint, sent boolean, sent_at bigint` 추가 — **2026-12-28 16:39 KST 운영 적용 완료**(`migrations/checkup_draft_list_done_20261228.sql`). 옛 RPC(컬럼 없음) 응답이면 기기가 알던 상태를 유지.
  - 완료·발송 완료 상태로 다시 저장해도 유지. `downloads/위케어_건강검진결과서_편집기.html` 사본 갱신.
- **정상(N) 12개월 자동 재검 멘트 제거** — 원장 지시(정상 선택 시 자동 멘트에 12개월이 붙던 것).
  `nextIntervalMonths('N')` → `null`, `STAGE_GUIDE.N`·`CAT_STAGE_GUIDE.N`·`wecare-guide.js` N 의 `recheck:''`.
  N Q&A 답변은 `특별한 증상이나 이상 소견이 없다면 별도 심장 재검은 필요하지 않습니다. 정기 건강검진 때 심장 소리를 확인하거나 …` 로 교체, `everyCheck`·`usualCheck`·`echoPlan`·`interval`·`intervalPrefix` 는 `recheck` 가 없으면 `정기적으로`·빈 값으로 처리해 `마다`·`간격의` 잔여 문구 없음.
  **원장이 `1/3/6/12개월 뒤` 버튼으로 직접 정한 재진일은 정상에서도 그대로 표시**된다.
- **index.html** — ChatGPT Business Hub 소유권 인증 `<meta name="business-profile-verification" content="9776pW81CkKB19kybUMSAIDB0BB8G7WuMnGcUChtSFg">` 추가(기존 태그 유지).
- **테스트** — `heart_report_test.mjs` 939 · `e2e_heart_report.py` 744 · `e2e_heart_device.py` PASS(완료·발송 완료 클라우드 `summary.sent`/`sentAt` 전파·발송 취소 포함) · `e2e_pretendard_fonts.py` 223 ·
  `e2e_checkup_done.py` 신규 103(완료→발송 완료→발송 취소→완료 취소·발송 대기 우선 정렬·필터·검색·새로고침·클라우드 PATCH/RPC·레이아웃) · `e2e_checkup_cloud.py` 128 · `e2e_checkup_cloud_lite.py` 79 · `e2e_checkup_drafts_split.py` 43 · `e2e_checkup_version.py` 19 · `e2e_checkup_docfit.py` 69 · `checkup_logic_test.mjs` 84 · `checkup_cloud_meta_test.mjs` 45.
  캡처: `/workspace/downloads/heart-done-section.png` · `/workspace/downloads/checkup-done-section.png`

## 🫀 심장 보고서 보호자 문구 전수 다듬기 · 다음 재진일 개월 버튼 (2026-12-28 · heart-report ?v=20261228-4)

- **폐고혈압 카드(`trphCard`) 교정** — `아래 표에서 ‘높음’은 … 병이 얼마나 심한지는 알 수 없습니다` 처럼 지칭·중복이 겹치던 문구를
  `폐고혈압이란 무엇인가요? / 심장 오른쪽 판막은 어떤가요?` · `심장에서 폐로 피를 보내는 혈관의 압력이 높아진 상태입니다. 이 압력이 높아지면 심장 오른쪽이 평소보다 더 힘껏 일해야 합니다.` ·
  `초음파에서 평가한 ‘{중간|높음}’은 폐고혈압이 있을 가능성을 나타냅니다. 정확한 상태와 치료 필요 여부는 심장 모양 변화, 수치, 아이 증상을 함께 보고 판단합니다.` 로 정리.
  TRPG 보조 문장(`피가 새는 속도(TR Vmax)나 압력 차이(TRPG) 수치만으로는 폐고혈압이라고 단정할 수 없습니다`)은 가능성 문단이 없을 때만 표시.
- **보호자 문구 전수 점검** — 어색한 지칭·번역투·용어 혼용 정리: 좌심방·좌심실 크기 문단(`…커졌습니다. 이번 검사에서는 커진 것으로 판단합니다` → `…커졌고, 이번에도 기준보다 큰 상태입니다`),
  A 결론(`뚜렷한 징후` → `의심할 만한 소견`), 고양이 C 결론, `임상 증상`→`심부전 증상`, `심장 잡음`→`심잡음`, HCM `심벽 두께`→`심장 근육 두께 (최대)`,
  MINE 각주(`기존 방식` → `심장 수축 기능(FS)까지 포함해 계산`), 고양이 응급 카드의 `혈전색전증 의심`(개구호흡이 섞여 있던 라벨을 `숨이 찰 때` / `혈전색전증 의심`으로 분리),
  위케어 기존 멘트의 붙임 오타(`피해주세요`·`알려주세요`)만 수정(원장님 문체 유지). 비교 그래프 aria-label의 `아래 표` 지칭도 `‘검사일 수치 보기’ 표`로 정리.
- **다음 재진일 월 단위 + 1/3/6/12개월 뒤 버튼** — `04 보호자 안내`에 `1·3·6·12개월 뒤` 칩 + 현재 선택값(`#dueDisplay`) + `날짜`(정확한 날짜) / `월만`(YYYY-MM) 입력 + `지우기`.
  - 기준일은 최근 검사일(`visit.date`, 비었으면 오늘). `2026-12-28` + `3개월 뒤` → `2027-03` · 보고서 콜아웃·카톡 요약 `2027년 3월 (3개월 뒤)`.
  - `월만` 직접 입력은 `2027년 3월`, 예전 초안의 정확한 날짜(`YYYY-MM-DD`)는 `2027.02.28` 그대로(하위 호환). 검사일이 바뀌면 개월 버튼 값도 재계산.
  - 상태 `visit.manualNextDue`(+ `manualNextMonths`). localStorage·IndexedDB·클라우드 `heart_report_drafts` payload·JSON 백업·HTML 저장·카톡 요약 모두 반영.
  - `core.js` `addMonthsYM` · `nextDueInfo` · `validNextDue`(YYYY-MM까지 허용) · `meta.nextDueLabel` 추가. `phGradeFromTrpg() === ''` 등 의학 로직 불변.
- **테스트** — `heart_report_test.mjs` 904 통과(4.11절 57항목 추가) · `e2e_heart_report.py` 710 통과(20절 `check_recheck_months` 신규) ·
  `e2e_pretendard_fonts.py` 223 통과 · `e2e_heart_device.py` 클라우드 다음 재진일 저장·다른 기기 복원 PASS.
  캡처: `/workspace/downloads/heart-copy-ph-fixed.png`(폐고혈압 카드 교정) · `/workspace/downloads/heart-recheck-months.png`(재진일 버튼·표시)

## 🫀 심장 보고서 02 이번 검사에서 확인한 점 직접 편집 (2026-12-28 · heart-report ?v=20261228-3)

- **편집 구역** — `04 보호자 안내` 패널, 병기·동반 진단 아래에 `02 이번 검사에서 확인한 점 문구 편집`(`#verdictEditor`) 추가:
  `요약 한 줄`(`#verdictLead`) · `본문 설명`(`#verdictBody`, 빈 줄로 문단 구분) · `체크(✓) 항목`(`#verdictBullets`, 한 줄에 하나).
  병기 여부(`자동 판정 불가` 포함 `정상`·A~D·HCM)와 무관하게 언제든 수정 가능, `병기별 안내 · 치료 목적 · Q&A 포함`을 꺼도 사용 가능.
- **자동 ↔ 직접 작성** — 빈 칸은 placeholder 로 지금 자동 문구를 보여 주고 보고서에는 자동 문구가 그대로 출력된다.
  `자동 문구 불러와 수정`(`#btnVerdictLoad`)은 빈 칸에 현재 자동 문구를 채워 몇 단어만 고치게 하고(직접 작성한 칸은 유지),
  직접 작성한 칸은 `직접 작성됨` 배지 + `자동 문구로 복원`(칸별) 버튼, 구역 상태 `자동 문구` / `직접 작성 N/3`.
  타이핑 70ms debounce 실시간 미리보기. 직접 입력은 `escapeHtml` 후 줄바꿈만 `<br>`로 바꿔 렌더(XSS 방지).
  `기본 문구 복원`(`#btnGuideReset`)은 02 편집 구역도 함께 비운다.
- **저장·호환** — `state.verdictEdit: { lead, body, bullets }` (옵션 · 기존 초안은 없으면 빈 칸), `core.js` 의 `buildHeartReport({ verdictEdit })` →
  `applyVerdictEdit()` 로 결론(`headline/paragraphs/points`)만 덮어쓰고 `verdictBase` 에 자동 문구를 보관.
  localStorage 자동저장 · IndexedDB/클라우드(`heart_report_drafts` payload) · JSON 백업/복원 · HTML 저장 · 카톡 요약에 모두 반영.
- **테스트** — `heart_report_test.mjs` 841 통과(4.10절 63항목 추가) · `e2e_heart_report.py` 672 통과(19절 `check_verdict_edit` 67항목) ·
  `e2e_pretendard_fonts.py` 223 통과(3-9~3-12) · `e2e_heart_device.py` 클라우드 verdictEdit 저장·다른 기기 복원 PASS.
  캡처: `/workspace/downloads/heart-verdict-edit.png`

## 🫀 심장 보고서 '정상' 병기 추가 · 임시저장 '완료' 표시 (2026-12-28 · heart-report ?v=20261228-2)

- **정상 병기 `N`** — 04 보호자 안내 `최근 회차 병기(#guideStage)` 와 03 회차 카드 병기 선택지 맨 앞에
  `정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)` 추가(수동 선택). 기존 자동 판정(`mmvdStage`·`catStageOf`)은 그대로 둔다 —
  정상 수치여도 예전처럼 자동으로 '정상'이 되지 않는다.
  - 보고서: 초록 판정 카드·배지 `정상`(동반 진단이 있으면 `정상 + 폐고혈압`), 제목에서 `승모판 질환`·`비대성 심근증` 병명 제거,
    `ACVIM A`·위험군 라벨 없음, MMVD 그림·B2 기준표·MINE 표 없음(정상 심장 그림만. TR·삼첨판 부전은 기존처럼 TR 그림·TRPH 카드).
  - 안내문: `쉬운 설명`·`위케어 기존 멘트` 모두 정상 전용 불릿 4 + Q&A 3(다음 정기 검진 12개월). 정상에서는 `심장병 치료의 목적` 대신
    `정상 심장 관리의 목적` 카드(`— 위케어동물의료센터` 서명 유지).
  - 고양이: HCM 예후 안내 토글 자동 숨김·예후 카드 없음, HCM 참고 기준·심근병증 병명 없음, 수면호흡 30회 유지.
  - 파일명 `..._정상.html` / `..._정상+폐고혈압.html`, 카톡 요약 `2026.12.20 · 정상`, 비교표 `정상`(초록), 다음 검사 간격 12개월.
- **임시저장 `완료` 표시** — 저장 목록 각 행 `완료`/`완료 취소` 버튼, 완료 행 초록 배지 `✅ 완료 · 발송 가능` + `is-done` 배경,
  상단 필터 칩 `전체 N` / `완료 N` / `작성 중 N`.
  - 상태는 **기존 `summary` jsonb 의 `done`** 한 필드로만 전달한다(DB 스키마 변경 없음, 기존 초안은 `작성 중`).
    로컬 IndexedDB 는 색인 행만 갱신, 클라우드는 새 `revision` 으로 `summary.done` 갱신(기기 API·직원 RLS 그대로) →
    다른 PC 의 열린 목록에도 자동 반영. 완료된 초안을 다시 저장해도 완료 표시 유지, `sample` 은 로컬에만.
- **테스트** — `heart_report_test.mjs` 778 통과(정상 병기·완료 필터 102항목 추가) · `e2e_heart_report.py` 605 통과(17 정상 · 18 완료) ·
  `e2e_pretendard_fonts.py` 219 통과(3-5~3-8 정상 병기 iframe) · `e2e_heart_device.py` 완료 표시 기기 간 공유·해지 PASS.
  캡처: `/workspace/downloads/heart-normal-editor.png` · `/workspace/downloads/heart-normal-report.png` · `/workspace/downloads/heart-drafts-done-badge.png`

## 🫀 심장초음파 사진 카드 검정 틈 제거 · 서명 '심장진료팀' 제거 (2026-12-28 · heart-report ?v=20261228-1)

- **검정 틈 원인**: CSS Grid 기본 `align-items: stretch` 로 비율이 다른 두 사진(16:9 · 4:3)의 짧은 쪽 `.echo-img` 가 늘어나고,
  카드 배경 `#111` 이 `figcaption` 아래에 검은 띠로 드러났다.
- **수정**: `.echo-img` 배경 `#f3f8fd` + `display:flex; flex-direction:column`, `figcaption` `flex:1` 가운데 정렬.
  두 장일 때는 사진 상자를 `aspect-ratio: 4 / 3` · `object-fit: contain`(잘림 금지, cover 금지)으로 맞춰
  `figcaption` 경계선과 카드 하단이 두 장 모두 나란히 맞는다(16:9 는 상·하 검은 여백 안에 전체가 들어온다).
  한 장(`.echo-imgs.one`)과 420px 이하 1열(화면)에서는 원본 비율 유지 — 인쇄(`@media print`)는 두 장일 때 4:3 상자 그대로, 한 장은 `max-height: 95mm` + contain 유지.
- **서명**: `.phi-sign` 을 `— 위케어동물의료센터` 로 바꿔 `심장진료팀` 문구 제거.
- **테스트**: `heart_report_test.mjs` 9항목 추가(676 통과) · `e2e_heart_report.py` 16절 `check_echo_layout` 18항목(517 통과, 16:9 + 4:3 카드 높이·틈 0px·contain·한 장 원본 비율·서명 확인).
  검증 캡처는 `/workspace/downloads/heart-echo-gap-fixed.png`(1440 미리보기 폭 기준 보고서 화면).

## 🫀 심장 보고서 동반 진단 — 병기 + 폐고혈압 · 삼첨판 부전 (2026-12-27 · heart-report ?v=20261227-3)

- **동반 진단 칩(`#comorbidBox`)** — 04 보호자 안내의 `최근 회차 병기(#guideStage)` 바로 아래.
  기본 후보 `폐고혈압` · `삼첨판 부전` 이 맨 앞, 보조 후보 `심방세동` · `폐수종` 이 뒤.
  직접 입력 칸(`#comorbidInput` + `＋ 추가`, Enter)으로 어떤 진단이든 최대 8개까지 붙이고, 활성 칩의 `×` 로 뺀다.
  선택은 각 회차 `visits[i].comorbidities`(문자열 배열)에 저장된다 — localStorage·IndexedDB 임시저장·클라우드·JSON 에 그대로 포함, 필드 없는 옛 초안은 빈 배열로 시작.
- **기록 연동(`visitComorbidities`)** — `trPresent` 또는 `TR Vmax > 0` → `삼첨판 부전`, 수의사가 고른 PH 가능성 `중간`/`높음` → `폐고혈압`.
  **TRPG 수치만으로 폐고혈압을 붙이지 않는다**(`phGradeFromTrpg` 여전히 `''`). 칩을 누르면 03 회차의 `trPresent`·`phGrade` 도 함께 맞춰지고, `TR Vmax` 가 있으면 삼첨판 부전 칩 해제를 막아 측정값을 지우지 않는다.
- **보고서 표시** — 병기 배지(`heart-stage-chip`)·제목/`<title>`·판정 카드 요약 배지(`heart-comorbid-summary`)·작성기 배지(`pv-stage`)·회차 칩·카톡 문구·파일명(안전 문자)에서 `B2 + 폐고혈압 + 삼첨판 부전` 형식.
  고양이 심근병증은 `HCM B2 + 폐고혈압`, TRPH 카드·`rightHeartText`·TR 그림은 동반 진단과 중복되지 않게 합쳐 보여 준다.
- **테스트** — `heart_report_test.mjs` 4.7절(동반 진단 65항목) · `e2e_heart_report.py` 15절 `check_comorbid`(61항목, 스크린샷은 기본 `/workspace/downloads/심장보고서_동반진단_*.png`).

## 📱 A4 결과서 화면 폭 맞춤 · 경량 목록 photo_count · 패널 글자 잘림 (2026-12-27 · v20261227-4)

- **화면 폭 맞춤**: 900px 미만 화면(360/390/673 등)에서는 `body.doc-fit` + `#doc{zoom:var(--doc-zoom)}` 로
  210mm(≈794px) A4 시트를 좌우 여백 8/14px 을 남기고 화면 폭에 맞춰 축소한다(1440 등 넓은 화면은 늘 100%).
  - 오른쪽 아래 떠 있는 **`#docFitBtn`** — 좁은 화면일 때만 보이고, `100% 원본 보기` ↔ `화면에 맞추기` 를 오간다.
    100% 원본이면 `#doc` 이 `overflow-x:auto` 로 가로 스크롤된다(예전 모바일 덮어쓰기는 `body:not(.doc-fit)` 일 때만 적용).
  - **인쇄/PDF(@media print)** 는 언제나 실제 A4 100% — `zoom:1!important`, `width:210mm!important`, 버튼 숨김.
    (`emulate_media(print)` 를 좁은 뷰포트에서 켠 채 `page.pdf()` 를 부르면 Playwright 레이아웃이 꼬이므로,
     PDF 검사는 화면 상태에서 `page.pdf()` 를 바로 부른다 — `e2e_checkup_docfit.py`)
  - `zoom` 은 `getBoundingClientRect` 에만 영향을 준다(clientHeight/scrollHeight·offsetWidth 는 원래 px).
    화면에서 잰 좌표를 A4 원래 px 로 되돌릴 때만 `docFitScaleNow` 로 나눈다 — `labPageGeom` 의 `firstPx`.
    `layoutAll()` 이 `docFitApply()` 를 먼저 불러 resize 뒤에도 맞춤 배율이 최신이다.
- **경량 목록 사진 장수**: RPC `checkup_draft_list` 에 `photo_count`(memo→payload→photos 배열 길이, 배열이 아니면 0) 추가.
  `cloudParseMeta()` 가 `photoCount` 로 담고 `tempRowNode()` 가 경량 클라우드 줄에도 `사진 N장` 을 보여 준다
  (`photos_skipped` 면 `사진 미포함`, `photo_count` 없는 옛 서버 응답은 `사진은 불러오면 표시` 폴백).
  SQL: `migrations/checkup_draft_list_photo_count_20261227.sql`(DROP/CREATE — SECURITY INVOKER · PUBLIC/anon revoke · authenticated grant).
- **#tmpPanel · #arcPanel 글자 잘림**: `.toolbar{white-space:nowrap}` 상속으로 `#arcPanel` 의 `.arc-empty`·`.arc-cur .n`·`.arc-row .n/.s` 가
  한 줄로 넘쳐 잘리던 문제를 `white-space:normal; overflow-wrap:anywhere` 로 고치고, 모바일에서 행 버튼을 줄바꿈한다
  (360/390/673/1440px 글자 잘림 0건 — `e2e_checkup_docfit.py` 6번 절).

## ☁️ 검진·심장 보고서 로그인 공유와 자동 동기화 (2026-12-27 · v20261227-1)

- **로그인 칸 하나**: `wecare-checkup-cloud-v1`(SHARED, `{url, anonKey, session}`)을 검진서와 심장 보고서가 함께 쓴다.
  심장 보고서에서 로그인해도 SHARED 에 쓰고 예전 단독 칸 `wecare-heart-cloud-v1`(OWN)은 지운다.
  예전 OWN 단독 로그인은 계속 읽고, OWN === `'off'`(심장 보고서만 이 기기에서 연동 끄기)는 그대로 존중한다.
  두 페이지 모두 `storage` 이벤트로 다른 탭의 로그인·토큰 갱신·해제를 이어 받는다.
  토큰 갱신은 Web Locks `wecare-cloud-auth-v1` 안에서 한 번만 — 세션이 들어 있는 칸(SHARED/OWN)에 그대로 쓴다.
- **간단 로그인 창(검진서)**: Supabase 주소·공개(publishable) 키는 기본값이 미리 채워지고 「고급 설정」 details 안에 접혀 있다.
  사용자는 **이메일·비밀번호**만 넣는다(저장된 사용자 지정 주소·키가 있으면 그것을 유지).
- **미연결 임시저장 → 로그인 안내**: 기기에 먼저 저장한 뒤 로그인 창을 바로 띄운다
  (`이 기기에 저장했어요 · 한 번만 로그인하면 PC·폰 저장 목록에 바로 올라가요`). 예시(sample)는 띄우지 않는다.
- **기기 보관 초안 자동 업로드**: 로그인 직후·`cloudSync`·목록 열기·저장 때.
  검진서는 non-auto 이고 클라우드에 없는 초안만(같은 환자·검진일의 더 새 원격은 덮지 않음, in-flight guard, 토스트 `☁️ 기기 보관 N건을 클라우드에 올렸습니다`).
  심장 보고서는 non-sample 만 `upload()` 재사용(확인 후 로컬 삭제, 충돌 시 새 사본 보존).
  단 **기기 승인 계정**(user()가 `heart-device-...`, PR #16/#17)은 승인 전에 이 기기에만 저장해 둔 초안을 자동으로 올리지 않고
  목록의 '병원에 연동'을 누를 때만 공유한다(기기 승인 테스트 `e2e_heart_device.py` 의 프라이버시 기대 유지).
  직원 계정 로그인(심장 보고서 직원 로그인 폼·검진서 로그인 공유 → user()가 직원 UUID)에서만 기존 로컬 초안을 자동으로 올린다.
- **해제**: 심장 보고서 「연동 끄기」는 OWN=`off` → 이 기기 심장 보고서만(공용 로그인 유지 · 「건강검진 로그인 사용」으로 되살림).
  검진서 「연결 해제」는 공용 로그인 해제 → 이 기기 검진서·심장 보고서 모두 미연결(서버 로그아웃 포함).

## 🩸 망상적혈구(RETIC) · 백혈구 감별 % (2026-12-14 · v20261214-9)

- IDEXX ProCyte One 등은 같은 항목을 **절대 수치**와 **비율**로 두 번 찍는다:
  `RETIC 90.8 K/µL (개 10~110 · 고양이 3~50)` / `RETIC% 1.2 % (개 0~1.5 · 고양이 0~0.6)`,
  `NEU 8.2 K/µL` / `NEU% 62.5 %`.
- 사전(`LAB_REFS`)은 `RETIC`(K/µL) · `RETICPCT`(표시명 `RETIC%`) · `NEUPCT`·`LYMPCT`·`MONPCT`·`EOSPCT`·`BASOPCT` 로 나뉘어 있다.
  표·안내문에는 `s`(짧은 표기, 예 `RETIC%`)가 찍히고 저장 코드는 `RETICPCT` 다.
- 파서(`labPctPick`)는 **줄의 단위가 `%`** 이거나 **인쇄된 참고범위가 비율 쪽에 더 가깝거나**(`0-1.5` vs `10-110`),
  단위·범위가 전혀 없을 때 망상적혈구가 2.5 이하이면 비율로 읽는다. `RETIC%`·`%RETIC`·`RETIC-PCT`·`망상적혈구%` 같은
  표기는 별칭으로 바로 `RETICPCT` 가 된다.
- **옛 검진서(자동저장·보관함·파일)의 RETIC 줄은 불러올 때 자동 교정**된다(`labMigrateRow`) — 예전 저장본은 RETIC 단위가 `%`라서
  수치가 2.5 초과면 `RETIC K/µL`, 이하면 `RETIC%` 로 옮겨 다시 판정한다(90.8 → 정상, 0.8 → 정상).
- `tests/checkup_lab_test.mjs`(단위) 와 `tests/e2e_checkup_lab_notes.py`(E2E 9번 절) 가 이 경우들을 본다.

## 🧹 05 보호자 체크사항 옛 자동 5줄 정리 (2026-12-14 · v20261214-7)

- 2026-12-14 이전 판은 혈액검사 이상 수치에서 05 보호자 체크사항을 자동으로 채웠다. 그 자동 입력은 이미 없앴지만
  **그때 저장된 자동저장본·파일·임시저장·보관함에는 5줄이 남아** 새로고침마다 되살아났다.
- `stripLegacyCheckPoints()` 가 불러올 때(`applyPayload`) 5줄만 걷어낸다 — `\n`·`<br>`·`<div>` 어느 모양이든,
  □·- 를 붙였거나 두 줄이 붙은 경우도 지우고, **원장님이 뒤에 말을 더 붙인 줄은 남긴다**.
- 자동저장본에서 지웠으면 `localStorage`도 곧바로 정리된 상태로 덮어쓴다. 옛 줄이 없으면 저장본을 건드리지 않는다.
- `tests/e2e_checkup_legacy_cp.py` 가 자동저장·보관함·파일 불러오기 세 길을 모두 확인한다.

## 📄 플러스벳 「진단 검사 결과」 날짜 (v20261214-7)

- 플러스벳 검사지 PDF는 환자 정보 표 아래 회색 띠에 `2026.12.08 12:15 | Biochemical Analysis … | Catalyst One`
  처럼 날짜를 찍는다. 표가 길면 이 줄이 위쪽 12줄을 넘어가므로 **앞부분 60줄 전체**를 본다.
- 우선순위: ① 날짜+시각(HH:MM)이 있는 줄 ② 위쪽 12줄의 날짜 ③ 수치 표 줄이 아닌 짧은 줄.
  `생년월일` 줄의 날짜는 쓰지 않고, `검사일` 라벨이 있으면 그 값이 먼저다.
- 읽은 날짜는 `2026. 12. 08.`(두 자리) 꼴로 검진일 칸에 들어간다. 검진일이 **비었거나 오늘로 채워져 있으면**
  '빈 칸만' 모드에서도 검사지 날짜로 바꾸고, 다른 날을 직접 적어 둔 칸은 그대로 둔다(덮어쓰기 버튼으로 바꿀 수 있다).

## 상단 툴바 (2026-12-14 · v20261214-7)

- 툴바는 **한 줄(53px)** 이다. `flex-wrap:nowrap` 이고, 바에는 핵심만 둔다:
  📷 플러스벳 캡처 · 🧪 검사지(사진·PDF) · ＋ 사진 추가 · 💾 임시저장 · 📂 목록 · 🖨 인쇄/PDF · ▾ 도구.
- 보조 기능(사진 섹션 ON/OFF · 빠른 소견 · 소견 멘트 · 카톡 안내문 · 파일로 저장/불러오기 · 보관함 · 예시 · 새로 작성)은
  **`▾ 도구` 드롭다운(#morePanel) 안**에 있다 — 버튼 id 는 그대로 두어 핸들러·검사가 그대로 돈다.
- 예전 툴바 아래에 따로 떠 있던 `클라우드 미연결 …` 긴 배너는 없앴다. 상태는 오른쪽 **`☁️ 클라우드` 배지(#syncCloudBtn,
  안에 `#cloudBarText`)** 가 보여 주고, 누르면 연결 설정 창이 열린다. 기기 간 안내 문구는 도구 메뉴 아래에 남겼다(#syncTip).
- 좁은 화면: 900px 이하 — 브랜드·상태 글 숨김, 780px 이하 — 버전 배지 숨김, 620px 이하 — 사진 추가·임시저장·목록을
  바에서 빼고 같은 일을 하는 메뉴 항목(`data-cmd`)을 도구 메뉴에 보여 준다(원래 버튼을 대신 눌러 준다).
- 도구 메뉴는 화면 밖으로 나가지 않게 `translateX` 로 밀어 준다(`morePlace`). 항목을 고르거나 바깥을 누르거나 Esc 면 닫힌다.
- 검사들이 보는 화면: 메뉴 안 버튼을 누르는 검사는 `tb_click()` (automation) 처럼 메뉴를 먼저 열어야 한다.

## 동작 규칙(자세한 것은 checkup.html 머리말 주석):

- `file://` 로 연 로컬 사본에서는 버전 확인을 하지 않는다.
- 이미 입력·클릭을 시작한 화면은 말없이 새로고침하지 않고 툴바 배지를 `v<현재> → v<새것>`(노란색)으로 바꾼다. 누르면 새로 고침.
- 한 세션에서 같은 버전으로는 한 번만 새로고침한다(sessionStorage `checkup_reloaded_v`) — 무한 리로드 방지.
- `checkup-version.json` 이 없거나 오류면 조용히 넘어간다.

## 🩸 혈액검사 표 (2026-12-14 · v20261214-6)

- 검사지에서 읽은 항목은 **기본이 '전체 항목'** 으로 04 표에 들어간다(정상 포함). 이상만 보려면 모달의 판정을 바꾼다.
- 표의 항목명 아래에 `LAB_REFS[].d` 한 줄 설명이 붙고, 모달의 **설명 포함** 체크로 끌 수 있다.
- 표는 A4 한 장을 넘지 않게 **화면에서 잰 행 높이로 조각을 나눈다** (`labFit`/`labFitPlan`). 조각마다 머리행이 다시 찍히고,
  넘칠 때는 한 줄씩 줄여 다시 나눈다 — 46개 항목(설명 포함)도 행이 잘리지 않는다. `tests/e2e_checkup_lab_notes.py` 가 PDF 로 확인한다.
- 표 아래 **이상 소견 · 보호자 안내** 는 참고 범위를 벗어난 항목만 `LAB_REFS[].hi/lo` 로 설명한다. 직접 고칠 수 있고
  **안내문 숨기기** 로 인쇄에서 뺀다. 05 보호자 체크사항에는 절대 넣지 않는다.
- **📋 ChatGPT 설명용 복사** (모달·표 옆) — 환자 정보 + 이상 수치 + 요청 문장을 클립보드로. API 비용 0원(복사만).

## 🖼 사진 칸 PDF → 내장 사진 낱개 추출 (2026-12-20 · v20261220-2)

- PDF 를 넣으면 쪽 전체를 그리지 않고, PDF 안에 실제로 들어 있는 사진(내장 그림)을 `page.getOperatorList()` 의
  그림 그리기 연산(`paintImageXObject`·`paintJpegXObject`·`paintImageXObjectRepeat`·`paintInlineImageXObject` 등)에서 찾아
  `page.objs` / `page.commonObjs` (`g_` 로 시작하는 이름)의 그림 데이터(ImageBitmap 또는 픽셀 배열)를 canvas 에 그려
  일반 사진과 같은 JPEG dataURL 로 만든다(최대 변 1200px, 04 블록은 1100px).
- 거르는 그림: 가로·세로 80px 미만 또는 넓이 10,000px 미만(로고·아이콘·구분선).
- 같은 PDF 안에서 되풀이되는 같은 그림(이름이 같거나 픽셀이 같음)은 한 번만 넣는다.
- 내장 사진이 하나도 없는 쪽(글자·도형만)은 그 쪽만 전체를 그려 넣는다(쪽 전체 폴백).
- 한 PDF 에서 살펴보는 쪽은 40쪽, 꺼내 넣는 사진은 40장까지(v20261220-5 · 예전 30/12) — 넘으면 토스트에 `N쪽은 생략`/`사진 N장은 생략`.
- 사진 카드(검사 사진·04 사진 블록)의 `↻` 버튼을 누르면 그 사진을 canvas 로 90° 시계방향 회전해 JPEG dataURL 로 바꾼다
  (검사 사진은 긴 변 1200px·04 블록은 1100px, 화질 0.82 — `rotateImageSrc`). src 자체를 바꿔 두므로 화면·자동저장·인쇄/PDF·클라우드 저장 모두 회전된 방향이다.
- 완료 안내: `PDF에서 개별 사진 N장을 꺼내 사진 1~N번에 넣었습니다 (PDF 1개 → N장 · …)`, 처리 중 `PDF 사진 꺼내는 중… (n/N쪽)`.
- `tests/e2e_checkup_photo_pdf.py` 가 자산 `checkup_photos_multi.pdf`(1쪽 사진 3장 + 작은 로고·구분선·점그림),
  `checkup_photos_dup.pdf`(되풀이 사진), `checkup_photos_mixed.pdf`(글자·도형 쪽 폴백), `checkup_photos_many.pdf`(44쪽 → 40장 + 4쪽 생략)와 90° 회전(1200×900 → 900×1200·자동저장 반영)을 확인한다.

## 🖨 발행일 자동 — 오늘 날짜(KST) (2026-12-20 · v20261220-4)

- 인쇄·PDF 저장을 실행할 때마다 발행일(`issue_y`·`issue_m`·`issue_d`)을 **오늘 날짜(한국 시간 KST = UTC+9)** 로
  자동으로 채우고 `save()` 로 자동저장에도 반영한다.
- `preparePrint()` 안에서 처리하므로 **🖨 인쇄/PDF 버튼**이든 **Ctrl+P(`beforeprint`)** 든 같은 길로 들어온다.
  (기기 시간대와 상관없이 `Date.now() + 9h` 의 UTC 값으로 계산한다. 월·일은 두 자리 `04` 꼴)
- `tests/e2e_checkup_pdf.py` 가 beforeprint 이벤트·인쇄 버튼 클릭 두 길에서 발행일이 오늘(KST)로 바뀌고
  자동저장에 남으며 인쇄 PDF에도 찍히는지 확인한다.

## 🖨 빈 종합 소견 인쇄 숨김 (2026-12-20 · v20261220-5)

- 04 종합 소견 글(`data-k="op"`)이 비어 있으면(빈 문자열·`<br>`만·공백만) 인쇄/PDF(`@media print`)에서 `#blkAssess > .sec`·`.ruled`
  (04 머리말과 빈 종합소견 칸)만 숨긴다 — 편집 화면에서는 그대로 보이고 입력할 수 있다.
- 글·혈액검사 표·보호자 안내문·사진·설명까지 04에 들어갈 내용이 하나도 없으면 04 블록 자체와 빈 사진·설명 블록(`.pdblk`)을
  인쇄에서 뺀다. 혈액검사 표·사진·설명만 있고 글이 비었으면 그 항목들은 그대로 출력된다.
- `markPrintEmpty()` 가 `#doc` 에 `op-empty`·`assess-empty` 클래스를 붙이고(`layoutFlowCore()`·`save()` 때마다),
  `tests/e2e_checkup_pdf.py`(3c 절)·`tests/e2e_checkup_inline_buttons.py` 가 동작을 확인한다.

## 🖨 인쇄/PDF 기본 파일명 — `{애기이름} 위케어건강검진보고서` (2026-12-20 · v20261220-6)

- 브라우저 인쇄 대화상자의 PDF 파일 이름은 탭 제목(`document.title`)에서 온다. `preparePrint()` 가 환자 이름 칸(`data-k="pt_name"`)을
  읽어 파일명 금지 문자(`\ / : * ? " < > |` · 제어문자)를 걷어낸 뒤(최대 40자, JSON 저장과 같은 `safeName()`),
  `document.title = '{애기이름} 위케어건강검진보고서'` 로 바꾼다. 이름이 비면 `위케어건강검진보고서`.
- 🖨 인쇄/PDF 버튼과 Ctrl+P(`beforeprint`)가 같은 `preparePrint()` 를 지나며, `afterprint` 가 오면 원래 `<title>`
  (`위케어동물의료센터 건강검진 결과안내서 — 작성기`)로 되돌린다. `afterprint` 가 오지 않는 환경을 위해 인쇄 버튼 뒤 1.5초 안전 타이머도 둔다.
- 다른 내보내기(💾 파일로 저장 · 임시저장 내보내기 `.json`)는 원래부터 `건강검진_{이름}_{날짜}.json` 으로 이름이 들어간다.
- `tests/e2e_checkup_pdf.py`(3d 절)가 beforeprint·afterprint·인쇄 버튼·금지 문자·빈 이름·안전 타이머·JSON 파일명을 확인한다.

## 🗓 다음 건강검진 날짜 자동 (2026-12-14)

- 나이 10세 미만 → 검진일 +1년, 10세 이상 → +6개월. 검진일이 없으면 오늘 기준.
- `pt_age`·`pt_date` 가 바뀌면 다시 계산하고, `exam_y/m/d` 를 직접 고치거나 +6개월/+1년 버튼을 누르면 그 값으로 고정한다(`examDateLocked`, 저장본에 함께 남는다).

## ☁️ 클라우드 임시저장 (2026-12-14)

`checkup.html` 은 Supabase 에 임시저장을 함께 올려 진료실 PC·폴드에서 같은 목록을 쓴다.

- 설정: 상단 배너 **☁️ 클라우드 연결** 또는 📂 임시저장 목록 머리의 **☁️ 클라우드 연결** →
  Supabase URL·anon key·이메일·비밀번호 (또는 EMR 설정 JSON 붙여넣기).
- 값은 그 브라우저의 `localStorage['wecare-checkup-cloud-v1']` 에만 저장된다 —
  **공개 저장소(checkup.html 소스)에 URL·키·이메일을 절대 넣지 않는다.**
- 표는 WeCare EMR 과 같은 `attachments`, mime 은 `application/vnd.wecare.checkup-draft+json`.
  본문은 `memo`(JSON), `patient_id`·`data_url` 등은 비운다(EMR 사진함·결과서 목록과 섞이지 않게).
  행 id 는 `ckdraft_<검진일 8자리>_<환자이름|검진일 해시>` — 어느 기기에서 저장해도 같은 행을 덮어쓴다.
- 사진은 올릴 때만 1차 긴 변 800px·화질 0.75 → 2차 640px·0.66 → 3차 480px·0.58 → 4차 380px·0.52 → 5차 320px·0.48 로
  단계별 재압축한다(단계마다 이 기기 원본에서 다시 그림 — 한 번에 4장씩만 디코드해 40장도 메모리가 작게). 그래도 행 본문 상한 2.5MB 를 넘거나 서버가 413 을 주면
  그때만 **사진만 빼고** 글을 올리고 그렇게 알린다. `window.__wcCloud.cap()`·`stages()` 로 상한·단계를 본다.
- 토큰이 만료되면 `auth/v1/token?grant_type=refresh_token` 으로 자동 갱신한다.
- `tests/e2e_checkup_cloud.py` 가 Auth/PostgREST 를 목킹해 연결·저장·다른 기기 복원·삭제·
  갱신·단계별 재압축(사진 12장 640px · 사진 22장 480px · 사진 40장 480px · 사진 40장+긴 글 380px · 사진 40장+더 긴 글 320px) · 5차까지 넘을 때 사진 제외 ·
  40장 초안의 다른 기기 복원 · 413 재전송 · 소스 감사까지 확인한다(실제 Supabase 로는 아무 것도 보내지 않는다).

## 📈 stocks.html — 🎯 리밸런싱 · 📅 배당 캘린더 (2026-12-20)

- `stocks.html` 6번째 탭 `tab-rebal`(`#rebal`). 상태는 `localStorage['wcv.stocks.rebalance.v1']`
  `{fx, cash(만원), mode:'buy'|'both', divTax, rows:[{ticker,name,cur,qty,px,target,yld,dps,cycle,divMode}]}` 에만 저장한다(계좌번호·개인정보 없음).
- 리밸런싱: 평가금액 = 수량×현재가(USD는 환율 환산). **매수만** 모드는 부족분(deficit) 비율로 추가 투자금을 배분하고,
  **매도 포함** 모드는 투자 후 총액×(목표/목표합계)에 맞춰 매수·매도 금액과 주수를 계산한다. 목표 합계가 100%가 아니면 100%로 정규화.
- 배당 캘린더: 종목별 `yld`(연 배당률)와 `dps`(연 주당 배당금)는 서로 자동 환산(가격 있으면 `dps = px×yld/100`).
  주기(`monthly·q1·q2·q3·semi1·semi4·annual12·annual1·none`)의 지급월에 연 배당을 균등 분배. 세율 기본 15.4%(참고).
- 대표 프리셋 8종(SCHD·QQQM·JEPI·JEPQ·TLT·O·458730·458760), `💼 내 보유 종목 불러오기`는 시세 보드(`wcv.stocks.v2`) 보유 종목에서 가져온다.
- 검증: `python3 tests/e2e_stocks_rebalance.py` (PC 1440×900 · 모바일 390×844, 144항목). `tests/check_tabs.py` 탭 목록에 `rebal` 포함.
- `stocks.html` 의 데이터 블록(`/*STOCKS_DATA_START*/…`)만 갱신하는 `scripts/stocks/update_stocks.py` 는 이 영역을 건드리지 않는다.

## 🔔 스태프 메인 발송 대기 알림 — 검진서·심장보고서 (2026-12-28 · staff-pending.js ?v=20261228-1)

- `staff.html`(원내 스태프 허브)이 기존 로그인 세션(`localStorage['wecare-checkup-cloud-v1']` 우선, 없으면 `wecare-heart-cloud-v1`;
  `wecare-heart-cloud-v1 === 'off'` 면 그 기기에서 심장보고서 알림만 끔)을 그대로 써서 발송 대기 보고서를 30초마다 확인한다.
  **새 키·비밀값 없음** · 로그아웃 상태이거나 `is_staff()` 가 아니면 조용히 숨긴다(로그인 팝업 없음).
- **경량 조회만**: 검진서 `POST /rest/v1/rpc/checkup_draft_list {"p_limit":200}` 의 `done && !sent` 행(본문 memo·사진 없음),
  심장보고서 `GET /rest/v1/heart_report_drafts?select=id,revision,summary&order=id.asc&limit=200` 의 `summary.done && !summary.sent` 행(payload 없음).
- **화면**: 합계 1건 이상이면 히어로 맨 위에 앰버 배너(`#pendingAlert`, `발송 대기 보고서 N건` + 환자명 5명까지 `외 N명` 미리보기 + `건강검진 N건 열기 →` · `심장보고서 N건 열기 →`),
  허브 카드의 `[data-pending-badge]` 에 `발송 대기 N`, 탭 제목 `(N) 위케어 스태프 · 위케어동물의료센터`. 0건/로그아웃이면 모두 숨기고 제목 복원.
- **폴링**: 30초 간격(탭이 `document.hidden` 이면 쉼) · `visibilitychange`·`focus`·`online`·`storage` 때 즉시 확인 · `#pendingRefresh`(↻) 수동 확인.
  토큰 만료 임박 시 공용 Web Lock(`wecare-cloud-auth-v1`) 안에서 `refresh_token` 갱신. **수가 새로 늘었을 때만** 배너 `.new-alert` 반짝임 + 조용한 토스트 1회.
- **검증**: `python3 tests/e2e_staff_pending_alert.py` (66항목 · Supabase 목킹 · 가짜 시계로 30초 폴링).
  스크린샷 `/workspace/downloads/staff-pending-alert-1440.png`.

## 🐾 마이 위케어 — 보호자용 앱 1단계 (2026-12-28 · guardian.html · staff-guardian.html)

- **구조**: `guardian.html` + `assets/guardian/guardian.js`·`guardian.css`·`icon-*.png` + `manifest-guardian.webmanifest`(PWA, noindex)
  · 스태프 관리 `staff-guardian.html` + `assets/guardian/staff.js`·`staff.css`·`heart-import.js` · `staff.html` 에 ‘마이 위케어 관리’ 카드 1개 · `robots.txt` 11그룹에 `guardian.html`·`staff-guardian.html`·`manifest-guardian.webmanifest` 차단 추가.
- **인증**: 병원이 발급한 전용 링크(`guardian.html?t=<48자 hex>`) + 등록된 휴대폰 **뒤 4자리** → 30일 세션(기기 `localStorage['wc_guardian_portal_v1']`).
  5회 오입력 시 15분 잠금(서버 `locked_until`), 토큰 불일치/비활성은 같은 일반 오류. `다른 아이 · 로그아웃` 버튼.
  직원 관리는 기존 로그인 세션(`wecare-checkup-cloud-v1`/`wecare-heart-cloud-v1`) + `is_staff()` 확인 뒤에만 열림.
- **Supabase** (`migrations/guardian_portal_20261228.sql` · 운영 적용·검증 완료): 신규 `guardian_pets`·`guardian_sessions`·`guardian_reports`·`guardian_records`·`guardian_docs`
  — 모두 RLS ENABLE + `public.is_staff()` 정책, **anon 테이블 권한 0**. 보호자는 SECURITY DEFINER RPC 5종(`guardian_verify`·`guardian_portal_load`·`guardian_get_report`·`guardian_get_doc`·`guardian_logout`)로만 자기 데이터(소유 `pet_id` 일치)에 닿는다.
  직원 RPC `guardian_staff_create_pet`·`guardian_staff_rotate_token`·`guardian_staff_set_pin`·`guardian_staff_set_active`(authenticated 전용).
  PIN 은 pgcrypto bcrypt, 세션은 sha256 해시만 저장, 파일은 DB base64(최대 10MB · 13.3MB 응답 실서버 확인). `access_token`/`pin_hash` 는 authenticated 에게 SELECT 만(직접 UPDATE 불가).
- **화면**: 보호자 4탭(홈 D-day·최근 보고서/서류 · 보고서 HTML sandbox iframe/PDF 뷰어·다운로드·공유 · 접종·내원 타임라인 · 보험 서류 이미지/PDF 뷰어) / 360·673·1440.
  스태프: 보호자 등록·링크/카톡 안내문 복사·재발급·뒤4자리 변경·비활성화 · 보고서(클라우드 완료 심장보고서는 `heart-import.js` 가 작성기 `core.js` 로 **같은 HTML** 생성 + HTML/PDF 파일 업로드) · 접종·내원 CRUD · 보험 서류 업로드(이미지 최대 2000px 자동 리사이즈 옵션).
  검진서 클라우드 완료 목록은 `checkup.html` 열기 링크 + PDF 저장 후 업로드 안내(작성기에서 단독 HTML 저장 기능이 없어 PDF 경로).
- **검증**: `python3 tests/e2e_guardian_portal.py` (118항목 · Supabase 목킹 · 외부 요청 0 · 보안·반응형·스크린샷).
  스크린샷 `/workspace/downloads/guardian-login-360.png` · `guardian-home-360.png` · `guardian-reports-360.png` · `guardian-docs-360.png` · `staff-guardian-1440.png`.
