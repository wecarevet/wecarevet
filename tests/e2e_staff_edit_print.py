#!/usr/bin/env python3
"""원내 동의서·A5 안내문·인사 서식·임상 계산기 — 그 자리에서 빈칸 입력 · 본문 수정 · 바로 인쇄/PDF.

python3 tests/e2e_staff_edit_print.py   (오프라인 Playwright Chromium · 로컬 서버만 허용)
CHROMIUM_PATH 로 브라우저 실행 파일을 지정할 수 있다.

 1) staff-consents.html — 14종 · 빈칸 148개 입력칸 · 빠른 입력(보호자/연락처/반려동물/날짜) ·
    직접 고친 칸 보존 · ✏️ 본문 수정 토글 · ↺ 초기화 · 인쇄 CSS(툴바·빠른입력 숨김, 빈칸 배경/테두리 제거) · 저장 없음
 2) staff-a5.html — 13종(빈칸 289개) · 손 안내문은 본문 수정으로 글자 편집 · 빠른 입력(초진차트·신체검사표) · 초기화 · 인쇄 CSS
 3) staff-forms.html — 인사 서식 4종 빈칸 입력 · 본문 수정 · 초기화 · 인쇄 CSS
 4) cri_calculator.html — 🖨️ 인쇄 / PDF 버튼 · 메모 입력 → 인쇄 머리말 반영 · 인쇄 CSS · 기존 계산 결과 불변
 5) handout / discharge / consent / dose — 인쇄 버튼·인쇄 CSS·입력칸 스모크
"""
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + repr(got) + ("" if ok else " (want " + repr(want) + ")"))
    return ok


def ok(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/" % httpd.server_port
    try:
        with sync_playwright() as pl:
            browser = pl.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None,
                                         args=["--no-sandbox", "--disable-gpu"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
            page = ctx.new_page()
            page.set_default_timeout(6000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept())

            # ================= 1) 진료 동의서 14종 =================
            page.goto(base + "staff-consents.html#op", wait_until="load")
            page.wait_for_timeout(450)
            check("1-01 동의서 템플릿 14종", page.locator("template[data-key]").count(), 14)
            blanks = page.evaluate("""async () => {
              const out = {};
              for (const t of document.querySelectorAll('template[data-key]')) {
                location.hash = t.dataset.key;
                await new Promise(r => setTimeout(r, 90));
                out[t.dataset.key] = document.querySelectorAll('#paper [contenteditable]:not([data-be])').length;
              }
              return out;
            }""")
            check("1-02 동의서 템플릿 종류 수", len(blanks), 14)
            ok("1-03 14종 모두 빈칸 입력칸 보유(최소 8개)", all(v >= 8 for v in blanks.values()), str(blanks))
            check("1-04 동의서 빈칸 총계", sum(blanks.values()), 148)

            page.evaluate("location.hash = 'op'")
            page.wait_for_timeout(200)
            style = page.evaluate("""() => { const e = document.querySelector('#paper .blank'); if (!e) return null;
              const cs = getComputedStyle(e); return {bg: cs.backgroundColor, img: cs.backgroundImage, cur: cs.cursor}; }""")
            ok("1-05 화면 빈칸 — 연한 하늘색 배경", style and style["bg"] == "rgb(227, 242, 253)", str(style))
            ok("1-06 화면 빈칸 — 점선 밑줄", style and "repeating-linear-gradient" in style["img"], str(style))

            page.evaluate("""() => { const e = document.querySelector('#paper .blank[aria-label="보호자 성명"]'); e.focus(); }""")
            page.keyboard.type("김보호")
            ok("1-07 빈칸에 직접 타이핑 입력", "김보호" in page.inner_text('#paper .blank[aria-label="보호자 성명"]'),
               page.inner_text('#paper .blank[aria-label="보호자 성명"]'))

            # 빠른 입력 (깨끗한 서식에서)
            page.goto(base + "staff-consents.html?fresh=1#op", wait_until="load")
            page.wait_for_timeout(400)
            page.fill("#qOwner", "홍길동")
            page.fill("#qPhone", "010-1234-5678")
            page.fill("#qPet", "콩이")
            page.fill("#qDate", "2026-12-28")
            page.wait_for_timeout(200)
            filled = page.evaluate("""() => [...document.querySelectorAll('#paper .blank, #paper .stars')]
              .map(e => [e.getAttribute('aria-label'), e.textContent]).filter(x => x[1].trim())""")
            fmap = {k: v for k, v in filled}
            check("1-08 빠른 입력 — 보호자 성명", fmap.get("보호자 성명"), "홍길동")
            check("1-09 빠른 입력 — 연락처", fmap.get("연락처"), "010-1234-5678")
            check("1-10 빠른 입력 — 반려동물 이름", fmap.get("반려동물 이름"), "콩이")
            check("1-11 빠른 입력 — 서명 날짜", fmap.get("날짜"), "2026년 12월 28일")
            check("1-12 빠른 입력 — 날짜 빈칸 없음(한 줄 서식)", page.locator('#paper .blank[aria-label="연도"]').count(), 0)
            page.evaluate("location.hash = 'anesthesia'")
            page.wait_for_timeout(250)
            dates = page.evaluate("""() => ['연도','월','일'].map(l => document.querySelector('#paper .blank[aria-label="' + l + '"]').textContent)""")
            check("1-13 빠른 입력 — 연/월/일 빈칸 채움", dates, ["2026", "12", "28"])

            # 직접 고친 칸은 빠른 입력이 덮어쓰지 않는다
            page.evaluate("""() => { const e = [...document.querySelectorAll('#paper .blank')].find(x => x.getAttribute('aria-label') === '반려동물 이름');
              e.textContent = '직접이름'; e.dispatchEvent(new Event('input', {bubbles: true})); }""")
            page.fill("#qPet", "다른이름")
            page.wait_for_timeout(120)
            check("1-14 직접 고친 빈칸은 빠른 입력이 덮어쓰지 않음",
                  page.evaluate("""() => [...document.querySelectorAll('#paper .blank')].find(x => x.getAttribute('aria-label') === '반려동물 이름').textContent"""),
                  "직접이름")
            page.fill("#qOwner", "박보호")
            page.wait_for_timeout(120)
            check("1-15 안 고친 빈칸은 빠른 입력으로 갱신",
                  page.evaluate("""() => document.querySelector('#paper .blank[aria-label="보호자 성명"]').textContent"""), "박보호")
            page.click("#qClear")
            page.wait_for_timeout(120)
            check("1-16 지우기 — 빠른 입력칸 비움", page.input_value("#qOwner"), "")
            check("1-17 지우기 — 빠른 입력으로 채운 빈칸만 비움",
                  page.evaluate("""() => ({owner: document.querySelector('#paper .blank[aria-label="보호자 성명"]').textContent,
                    pet: document.querySelector('#paper .blank[aria-label="반려동물 이름"]').textContent})"""),
                  {"owner": "", "pet": "직접이름"})
            check("1-18 입력값 저장 없음(localStorage·sessionStorage 0)", page.evaluate("localStorage.length + sessionStorage.length"), 0)

            # 본문 수정 토글
            page.goto(base + "staff-consents.html#op", wait_until="load")
            page.wait_for_timeout(400)
            check("1-19 본문 수정 버튼 초기 상태", page.get_attribute("#edit", "aria-pressed"), "false")
            page.click("#edit")
            page.wait_for_timeout(150)
            check("1-20 본문 수정 켜짐 표시", page.get_attribute("#edit", "aria-pressed"), "true")
            be = page.evaluate("document.querySelectorAll('#paper [data-be]').length")
            ok("1-21 본문 수정 — 편집 대상 문구 표시(20개 이상)", be >= 20, str(be))
            check("1-22 본문 수정 — 제목이 편집 가능",
                  page.evaluate("document.querySelector('#paper h1').getAttribute('contenteditable')"), "plaintext-only")
            page.evaluate("""() => { const h = document.querySelector('#paper h1'); h.focus();
              const r = document.createRange(); r.selectNodeContents(h);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r); }""")
            page.keyboard.type("수술 동의서(수정)")
            check("1-23 본문 문구 직접 고침", page.inner_text("#paper h1"), "수술 동의서(수정)")
            page.click("#edit")
            page.wait_for_timeout(150)
            check("1-24 본문 수정 꺼짐 — 편집 대상 해제", page.evaluate("document.querySelectorAll('#paper [data-be]').length"), 0)
            check("1-25 본문 수정 꺼짐 — 고친 문구는 유지", page.inner_text("#paper h1"), "수술 동의서(수정)")
            check("1-26 본문 수정 꺼짐 — 빈칸 입력은 유지", page.evaluate("document.querySelectorAll('#paper [contenteditable]').length"), 17)

            # 14종 전부 본문 수정 켠 상태에서 용지 넘침 없음
            page.click("#edit")
            page.wait_for_timeout(120)
            page.click("#clear")
            page.wait_for_timeout(150)
            check("1-27 초기화 — 원본 문구 복원", page.inner_text("#paper h1"), "수술등중대진료 동의서")
            ok("1-28 초기화 — 본문 수정 모드 유지", page.evaluate("document.querySelectorAll('#paper [data-be]').length") >= 20)
            over = page.evaluate("""async () => {
              const out = [];
              for (const t of document.querySelectorAll('template[data-key]')) {
                location.hash = t.dataset.key;
                await new Promise(r => setTimeout(r, 100));
                const bad = tooLong();
                if (bad) out.push(t.dataset.key + ':' + bad.tagName + '.' + bad.className);
              }
              return out;
            }""")
            check("1-29 14종 본문 수정 상태에서 용지 넘침 없음", over, [])

            # 인쇄 CSS
            page.emulate_media(media="print")
            page.wait_for_timeout(120)
            ok("1-30 인쇄 — 상단 툴바 숨김", not page.is_visible(".appbar"))
            ok("1-31 인쇄 — 빠른 입력 바 숨김", not page.is_visible(".qfill"))
            ok("1-32 인쇄 — 안내 문구·사이드 숨김", not page.is_visible(".hint") and not page.is_visible(".side"))
            pinfo = page.evaluate("""() => { const e = document.querySelector('#paper [contenteditable]:not([data-be])');
              const cs = getComputedStyle(e);
              const b = document.querySelector('#paper [data-be]'); const bs = getComputedStyle(b);
              return {bg: cs.backgroundColor, img: cs.backgroundImage, out: cs.outlineStyle, beBg: bs.backgroundColor, beOut: bs.outlineStyle}; }""")
            ok("1-33 인쇄 — 빈칸 배경·점선 사라짐", pinfo["bg"] == "rgba(0, 0, 0, 0)" and pinfo["img"] == "none", str(pinfo))
            ok("1-34 인쇄 — 편집 테두리·배경 사라짐", pinfo["out"] == "none" and pinfo["beBg"] == "rgba(0, 0, 0, 0)" and pinfo["beOut"] == "none", str(pinfo))
            page.emulate_media(media="screen")
            check("1-35 동의서 콘솔 오류 없음", errors, [])

            # ================= 2) A5 안내문·양식 13종 =================
            page.goto(base + "staff-a5.html", wait_until="load")
            page.wait_for_timeout(450)
            check("2-01 A5 템플릿 13종", page.locator("template[data-key]").count(), 13)
            ablanks = page.evaluate("""async () => {
              const out = {};
              for (const t of document.querySelectorAll('template[data-key]')) {
                location.hash = t.dataset.key;
                await new Promise(r => setTimeout(r, 90));
                out[t.dataset.key] = document.querySelectorAll('#paper [contenteditable]:not([data-be])').length;
              }
              return out;
            }""")
            check("2-02 A5 템플릿 종류 수", len(ablanks), 13)
            check("2-03 A5 빈칸 총계(기존 289 유지)", sum(ablanks.values()), 289)
            check("2-04 A5 — 신체검사표 빈칸 23", ablanks.get("exam"), 23)
            check("2-05 A5 — 초진차트 빈칸 38", ablanks.get("first"), 38)
            check("2-06 A5 — 손 안내문(접종 부작용)은 빈칸 0", ablanks.get("vaccine"), 0)

            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(250)
            check("2-07 A5 본문 수정 전 — 손 안내문 편집 대상 0", page.evaluate("document.querySelectorAll('#paper [data-be]').length"), 0)
            page.click("#edit")
            page.wait_for_timeout(150)
            check("2-08 A5 본문 수정 켜짐", page.get_attribute("#edit", "aria-pressed"), "true")
            av = page.evaluate("document.querySelectorAll('#paper [data-be]').length")
            ok("2-09 A5 손 안내문 — 본문 수정 대상 표시(10개 이상)", av >= 10, str(av))
            page.evaluate("""() => { const h = document.querySelector('#paper .a5-title'); h.focus();
              const r = document.createRange(); r.selectNodeContents(h);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r); }""")
            page.keyboard.type("백신 접종 후 주의사항")
            check("2-10 A5 손 안내문 제목 직접 고침", page.inner_text("#paper .a5-title"), "백신 접종 후 주의사항")

            aover = page.evaluate("""async () => {
              const out = [];
              for (const t of document.querySelectorAll('template[data-key]')) {
                location.hash = t.dataset.key;
                await new Promise(r => setTimeout(r, 110));
                const bad = tooLong();
                if (bad) out.push(t.dataset.key + ':' + bad.tagName + '.' + bad.className);
              }
              return out;
            }""")
            check("2-11 A5 13종 본문 수정 상태에서 용지 넘침 없음", aover, [])

            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(200)
            page.click("#empty")
            page.wait_for_timeout(200)
            check("2-12 A5 초기화 — 원본 제목 복원", page.inner_text("#paper .a5-title"), "백신 접종 후 관찰이 필요한 부작용")
            ok("2-13 A5 초기화 — 본문 수정 모드 유지", page.evaluate("document.querySelectorAll('#paper [data-be]').length") >= 10)
            page.click("#edit")
            page.wait_for_timeout(120)
            check("2-14 A5 본문 수정 꺼짐 — 편집 대상 해제", page.evaluate("document.querySelectorAll('#paper [data-be]').length"), 0)

            # A5 빠른 입력
            page.goto(base + "staff-a5.html#first", wait_until="load")
            page.wait_for_timeout(400)
            page.fill("#qOwner", "홍길동")
            page.fill("#qPhone", "010-1234-5678")
            page.fill("#qPet", "콩이")
            page.fill("#qDate", "2027-01-05")
            page.wait_for_timeout(200)
            first = page.evaluate("""() => ({
              vals: [...document.querySelectorAll('#paper .blank')].map(e => e.textContent.trim()).filter(Boolean),
              date: document.querySelector('#paper .a5-date').textContent.replace(/\\s+/g, '')
            })""")
            check("2-15 A5 초진차트 빠른 입력 — 보호자/연락처/반려동물", first["vals"][:3], ["홍길동", "010-1234-5678", "콩이"])
            ok("2-16 A5 초진차트 빠른 입력 — 날짜(연도·월·일)", first["date"].startswith("2027") and ".1.5." in first["date"], first["date"])
            page.evaluate("location.hash = 'exam'")
            page.wait_for_timeout(250)
            exam = page.evaluate("""() => Object.fromEntries(['환자명','검사 연도','검사 월','검사 일']
              .map(l => [l, document.querySelector('#paper [aria-label="' + l + '"]').textContent]))""")
            check("2-17 A5 신체검사표 빠른 입력 — 환자명·검사일", exam, {"환자명": "콩이", "검사 연도": "2027", "검사 월": "1", "검사 일": "5"})
            check("2-18 A5 입력값 저장 없음", page.evaluate("localStorage.length + sessionStorage.length"), 0)

            page.emulate_media(media="print")
            page.wait_for_timeout(100)
            ok("2-19 A5 인쇄 — 툴바 숨김", not page.is_visible(".toolbar"))
            aprint = page.evaluate("""() => { const e = document.querySelector('#paper [contenteditable]'); const cs = getComputedStyle(e);
              return {bg: cs.backgroundColor, img: cs.backgroundImage, out: cs.outlineStyle}; }""")
            ok("2-20 A5 인쇄 — 빈칸 배경·테두리 사라짐", aprint["bg"] == "rgba(0, 0, 0, 0)" and aprint["img"] == "none" and aprint["out"] == "none", str(aprint))
            page.emulate_media(media="screen")
            check("2-21 A5 콘솔 오류 없음", errors, [])

            # ================= 3) 인사 서식 4종 =================
            page.goto(base + "staff-forms.html", wait_until="load")
            page.wait_for_timeout(400)
            check("3-01 인사 서식 템플릿 4종", page.locator("template").count(), 4)
            fblanks = page.evaluate("""async () => {
              const out = {};
              for (const k of ['standard', 'renew', 'part', 'resign']) {
                location.hash = k;
                await new Promise(r => setTimeout(r, 120));
                out[k] = document.querySelectorAll('main [contenteditable]').length;
              }
              return out;
            }""")
            check("3-02 표준 근로계약서 빈칸 입력칸", fblanks.get("standard"), 32)
            ok("3-03 연장·파트타임·사직서 모두 빈칸 입력칸(10개 이상)",
               all(fblanks.get(k, 0) >= 10 for k in ("renew", "part", "resign")), str(fblanks))

            page.evaluate("location.hash = 'standard'")
            page.wait_for_timeout(200)
            page.evaluate("""() => { const e = document.querySelector('main .contract .name'); e.focus(); }""")
            page.keyboard.type("김인사")
            check("3-04 계약서 빈칸에 직접 입력", page.inner_text("main .contract .name"), "김인사")
            page.evaluate("document.activeElement.blur()")
            style = page.evaluate("""() => { const cs = getComputedStyle(document.querySelector('main .contract .name'));
              return {bg: cs.backgroundColor, img: cs.backgroundImage}; }""")
            ok("3-05 화면 빈칸 — 연한 하늘색·점선", style["bg"] == "rgb(227, 242, 253)" and "repeating-linear-gradient" in style["img"], str(style))

            page.click("#edit")
            page.wait_for_timeout(150)
            check("3-06 인사 서식 본문 수정 켜짐", page.get_attribute("#edit", "aria-pressed"), "true")
            fbe = page.evaluate("document.querySelectorAll('main [data-be]').length")
            ok("3-07 인사 서식 본문 수정 대상 표시(20개 이상)", fbe >= 20, str(fbe))
            page.evaluate("""() => { const h = document.querySelector('main h1'); h.focus();
              const r = document.createRange(); r.selectNodeContents(h);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r); }""")
            page.keyboard.type("근로계약서")
            check("3-08 인사 서식 제목 직접 고침", page.inner_text("main h1"), "근로계약서")
            page.click("#clear")
            page.wait_for_timeout(200)
            check("3-09 초기화 — 원본 제목·빈칸 복원", [page.inner_text("main h1"), page.inner_text("main .contract .name")], ["표준 근로계약서", ""])
            ok("3-10 초기화 — 본문 수정 모드 유지", page.evaluate("document.querySelectorAll('main [data-be]').length") >= 20)
            page.click("#edit")
            page.wait_for_timeout(120)
            check("3-11 본문 수정 꺼짐 — 편집 대상 해제", page.evaluate("document.querySelectorAll('main [data-be]').length"), 0)

            page.evaluate("location.hash = 'renew'")
            page.wait_for_timeout(200)
            check("3-12 연장 계약서 밑줄 빈칸 생성", page.locator("main .wblank").count(), 38)
            page.evaluate("""() => { const e = document.querySelector('main .wblank'); e.focus(); }""")
            page.keyboard.type("홍길동")
            check("3-13 연장 계약서 빈칸 입력", page.inner_text("main .wblank"), "홍길동")

            page.emulate_media(media="print")
            page.wait_for_timeout(100)
            ok("3-14 인사 서식 인쇄 — 상단 바 숨김", not page.is_visible("nav"))
            fprint = page.evaluate("""() => { const e = document.querySelector('main [contenteditable]'); const cs = getComputedStyle(e);
              return {bg: cs.backgroundColor, img: cs.backgroundImage, out: cs.outlineStyle}; }""")
            ok("3-15 인사 서식 인쇄 — 빈칸 배경·점선 사라짐", fprint["bg"] == "rgba(0, 0, 0, 0)" and fprint["img"] == "none" and fprint["out"] == "none", str(fprint))
            page.emulate_media(media="screen")
            check("3-16 인사 서식 콘솔 오류 없음", errors, [])

            # ================= 4) 원내 임상 계산기 =================
            page.goto(base + "cri_calculator.html", wait_until="load")
            page.wait_for_timeout(400)
            check("4-01 계산 결과 불변 — Dobutamine (10 kg)", page.inner_text("#dobu-result"),
                  "수액 47.60 ml에 Dobutamine 2.40 ml을 넣고 5.00 ml/hr로 투여")
            check("4-02 계산 결과 불변 — 유지 수액 (10 kg)", page.inner_text("#maintDay"), "600 mL/day")
            check("4-03 계산 결과 불변 — 총 수액 속도", page.inner_text("#totalHr"), "45.8 mL/hr")
            ok("4-04 인쇄 / PDF 버튼 있음", page.is_visible("#printCalc") and "인쇄" in page.inner_text("#printCalc") and "PDF" in page.inner_text("#printCalc"),
               page.inner_text("#printCalc"))
            ok("4-05 메모 입력칸 있음", page.locator("#ptNote").is_visible())
            page.fill("#weight", "5")
            page.wait_for_timeout(100)
            check("4-06 체중 변경 시 계산 그대로 동작(5 kg)", page.inner_text("#dobu-result"),
                  "수액 48.80 ml에 Dobutamine 1.20 ml을 넣고 5.00 ml/hr로 투여")
            page.fill("#ptNote", "환자 테스트 · CVD")
            page.wait_for_timeout(100)
            check("4-07 메모 → 인쇄 머리말 반영", page.inner_text("#printMeta"), "체중 5 kg · 개 · 환자 테스트 · CVD")
            page.evaluate("window.__printCalls = 0; window.print = () => { window.__printCalls++; }; true")
            page.click("#printCalc")
            page.wait_for_timeout(100)
            check("4-08 인쇄 버튼 → window.print() 호출", page.evaluate("window.__printCalls"), 1)
            page.click('.tab[data-tab="fluid"]')
            page.wait_for_timeout(100)
            page.evaluate("window.dispatchEvent(new Event('beforeprint'))")
            ok("4-09 인쇄 탭 이름 갱신", "수액" in page.inner_text("#printTab"), page.inner_text("#printTab"))
            page.emulate_media(media="print")
            page.wait_for_timeout(100)
            ok("4-10 인쇄 — 상단 바·탭·툴바 숨김",
               not page.is_visible(".topbar") and not page.is_visible(".toolbar") and not page.is_visible(".tabbar-wrap"))
            ok("4-11 인쇄 — 머리말 표시", page.is_visible("#printHead"))
            ok("4-12 인쇄 — 현재 탭만 표시", page.is_visible("#pane-fluid") and not page.is_visible("#pane-cri"))
            page.emulate_media(media="screen")
            check("4-13 계산기 콘솔 오류 없음", errors, [])

            # ================= 5) 기존 안내문·계산기 스모크 =================
            smoke = {
                "handout.html": (".topbar,header", ["인쇄", "PDF"]),
                "discharge.html": (".topbar", ["인쇄"]),
                "consent.html": (".topbar", ["인쇄"]),
                "dose.html": (".topbar", ["인쇄"]),
            }
            for name, (top, labels) in smoke.items():
                page.goto(base + name, wait_until="load")
                page.wait_for_timeout(350)
                btns = page.evaluate("""() => [...document.querySelectorAll('button')].filter(b => {
                  const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(b => b.textContent.trim())""")
                ok("5 %s — 인쇄/PDF 버튼" % name, all(any(l in t for t in btns) for l in labels), str(btns[:12]))
                fields = page.evaluate("""() => [...document.querySelectorAll('input:not([type=hidden]),textarea')].filter(e => {
                  const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length""")
                ok("5 %s — 빈칸 입력칸" % name, fields > 0, str(fields))
                page.emulate_media(media="print")
                page.wait_for_timeout(80)
                ok("5 %s — 인쇄 시 상단 바 숨김" % name, not page.is_visible(top.split(",")[0]))
                page.emulate_media(media="screen")
            check("5-99 공개/기존 페이지 콘솔 오류 없음", errors, [])

            browser.close()
        print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
        if failed:
            print("실패: " + ", ".join(failed))
        return 1 if failed else 0
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
