#!/usr/bin/env python3
"""staff-a5.html — A5(기본) / A4 용지 선택 토글 · 미리보기 · 실제 PDF 인쇄 검증.

python3 tests/e2e_staff_paper_size.py   (오프라인 Playwright Chromium · 로컬 서버만 허용)
CHROMIUM_PATH 로 브라우저 실행 파일을 지정할 수 있다.

- 기본값 A5 유지(버튼·@page·미리보기 비율·2부 인쇄)
- A4 선택 시 @page A4 portrait, 미리보기 A4 비율·확대(zoom 1.412), 2부 버튼 숨김, 인쇄 버튼 라벨 변경
- 선택값 localStorage 기억(새로고침 후 유지), 입력값·환자정보는 저장하지 않음
- 13종 전부 A5 PDF 1장(148×210mm) · A4 PDF 1장(210×297mm) · 내용 넘침 없음
- 1440·360 가로 넘침 0 · 콘솔 오류 0
"""
import os
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import pypdf
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAPER_KEY = "wecare_staff_paper"
KEYS = ["vaccine", "op", "dental", "ear", "eye", "eyechart", "knee", "heart", "nsaid", "chemo", "first", "exam", "medcheck"]
passed, failed = [], []


def ok(label, cond, detail=""):
    (passed if cond else failed).append(label)
    print(("PASS " if cond else "FAIL ") + label + ((" [" + str(detail) + "]") if detail and not cond else ""))
    return cond


def eq(label, got, want):
    return ok(label + (" → " + repr(got) if got == want else " → " + repr(got) + " (want " + repr(want) + ")"), got == want)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def page_mm(path):
    r = pypdf.PdfReader(path)
    out = []
    for pg in r.pages:
        out.append((round(float(pg.mediabox.width) * 25.4 / 72, 1), round(float(pg.mediabox.height) * 25.4 / 72, 1)))
    return len(r.pages), out


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/" % httpd.server_port
    tmp = tempfile.TemporaryDirectory()
    try:
        with sync_playwright() as pl:
            browser = pl.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None, args=["--no-sandbox", "--disable-gpu"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
            page = ctx.new_page()
            page.set_default_timeout(8000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept())

            # ---------- 1) 기본 A5 ----------
            page.goto(base + "staff-a5.html#first", wait_until="load")
            page.wait_for_timeout(500)
            eq("1-01 기본 버튼 A5 선택", page.get_attribute("#paperA5", "aria-pressed"), "true")
            eq("1-02 기본 버튼 A4 미선택", page.get_attribute("#paperA4", "aria-pressed"), "false")
            ok("1-03 기본 body 클래스 A4 아님", not page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("1-04 기본 @page A5 portrait", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            eq("1-05 기본 인쇄 버튼 라벨", page.inner_text("#print"), "A5 인쇄")
            ok("1-06 기본 2부 버튼 보임", page.is_visible("#double"))
            eq("1-07 기본 zoom 없음", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1")
            ratio = page.evaluate("() => { const r = document.querySelector('#paper .sheet').getBoundingClientRect(); return r.width / r.height; }")
            ok("1-08 기본 미리보기 A5 비율", abs(ratio - 148 / 210) < 0.01, ratio)

            # ---------- 2) A4 선택 ----------
            page.click("#paperA4")
            page.wait_for_timeout(250)
            eq("2-01 A4 버튼 선택", page.get_attribute("#paperA4", "aria-pressed"), "true")
            eq("2-02 A5 버튼 해제", page.get_attribute("#paperA5", "aria-pressed"), "false")
            ok("2-03 body paper-a4 클래스", page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("2-04 @page A4 portrait", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("2-05 인쇄 버튼 라벨 A4", page.inner_text("#print"), "A4 인쇄")
            ok("2-06 A4에서 2부 버튼 숨김", not page.is_visible("#double"))
            eq("2-07 A4 확대 zoom", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1.412")
            ratio = page.evaluate("() => { const r = document.querySelector('#paper .sheet').getBoundingClientRect(); return r.width / r.height; }")
            ok("2-08 A4 미리보기 A4 비율", abs(ratio - 210 / 297) < 0.01, ratio)
            dims = page.evaluate("""() => { const p = document.querySelector('#paper').getBoundingClientRect();
              const s = document.querySelector('#paper .sheet').getBoundingClientRect();
              return {pw: p.width, sh: s.height, sw: s.width, ih: innerHeight}; }""")
            ok("2-09 A4 미리보기가 A5보다 큼", dims["sw"] > 700, dims)
            ok("2-10 A4 미리보기 가로 넘침 없음(1440)", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            eq("2-11 A4 선택 저장", page.evaluate("localStorage.getItem('%s')" % PAPER_KEY), "A4")

            # 새로고침 후 유지
            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            ok("2-12 새로고침 후 A4 유지(body)", page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("2-13 새로고침 후 A4 유지(@page)", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("2-14 새로고침 후 A4 버튼 선택", page.get_attribute("#paperA4", "aria-pressed"), "true")

            # A5로 되돌리면 즉시 A5
            page.click("#paperA5")
            page.wait_for_timeout(250)
            eq("2-15 A5 복귀 @page", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            eq("2-16 A5 복귀 저장", page.evaluate("localStorage.getItem('%s')" % PAPER_KEY), "A5")
            eq("2-17 A5 복귀 zoom", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1")
            ok("2-18 A5 복귀 시 2부 버튼 다시 보임", page.is_visible("#double"))

            # ---------- 3) 13종 A5 / A4 미리보기·PDF ----------
            bad_long = {"A5": [], "A4": []}
            pdf_res = {"A5": {}, "A4": {}}
            for mode, btn in (("A5", "#paperA5"), ("A4", "#paperA4")):
                page.click(btn)
                page.wait_for_timeout(150)
                for k in KEYS:
                    page.evaluate("location.hash = '%s'" % k)
                    page.wait_for_timeout(180)
                    if page.evaluate("tooLong() !== undefined"):
                        bad_long[mode].append(k + ":" + str(page.evaluate("() => { const b = tooLong(); return b ? b.tagName + '.' + b.className : ''; }")))
                    if page.evaluate("document.documentElement.scrollWidth > innerWidth"):
                        bad_long[mode].append(k + ":hscroll")
                    out = os.path.join(tmp.name, "%s-%s.pdf" % (mode, k))
                    page.pdf(path=out, prefer_css_page_size=True, print_background=True)
                    pdf_res[mode][k] = page_mm(out)
            eq("3-01 A5 13종 내용 넘침 없음", bad_long["A5"], [])
            eq("3-02 A4 13종 내용 넘침 없음", bad_long["A4"], [])
            for mode in ("A5", "A4"):
                want_mm = (148.0, 210.0) if mode == "A5" else (210.0, 297.0)
                bad = []
                for k in KEYS:
                    n, sizes = pdf_res[mode][k]
                    if n != 1:
                        bad.append("%s:%s페이지" % (k, n))
                    for w, h in sizes:
                        if abs(w - want_mm[0]) > 1.0 or abs(h - want_mm[1]) > 1.0:
                            bad.append("%s:%sx%s" % (k, w, h))
                eq("3-03 %s PDF 13종 모두 1장 · 용지 %sx%smm" % (mode, int(want_mm[0]), int(want_mm[1])), bad, [])

            # ---------- 4) A5 2부 인쇄(기존 기능) ----------
            page.click("#paperA5")
            page.wait_for_timeout(150)
            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(200)
            page.evaluate("window.print = () => {}")
            page.click("#double")
            page.wait_for_timeout(400)
            ok("4-01 2부 버튼 → .double 두 장", page.locator("#paper.double .sheet").count() == 2)
            out2 = os.path.join(tmp.name, "pair.pdf")
            page.pdf(path=out2, prefer_css_page_size=True, print_background=True)
            n, sizes = page_mm(out2)
            ok("4-02 A5 2부 PDF A4 가로 1장", n == 1 and abs(sizes[0][0] - 297) <= 1 and abs(sizes[0][1] - 210) <= 1, (n, sizes))
            page.evaluate("restore()")
            page.wait_for_timeout(150)
            eq("4-03 2부 해제 후 한 장", page.locator("#paper .sheet").count(), 1)

            # ---------- 5) 입력값·환자정보 저장 없음 ----------
            page.fill("#qOwner", "홍길동")
            page.fill("#qPhone", "010-1234-5678")
            page.fill("#qPet", "콩이")
            page.wait_for_timeout(150)
            storage = page.evaluate("Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]))")
            eq("5-01 localStorage에는 용지 선택만 저장", storage, {PAPER_KEY: "A5"})
            eq("5-02 sessionStorage 비어 있음", page.evaluate("sessionStorage.length"), 0)

            # ---------- 6) 360 모바일 ----------
            m = browser.new_context(viewport={"width": 360, "height": 800})
            m.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
            mp = m.new_page()
            merr = []
            mp.on("pageerror", lambda e: merr.append(str(e)))
            mp.goto(base + "staff-a5.html#first", wait_until="load")
            mp.wait_for_timeout(500)
            ok("6-01 360 A5 가로 넘침 없음", mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), mp.evaluate("document.documentElement.scrollWidth"))
            mp.click("#paperA4")
            mp.wait_for_timeout(300)
            ok("6-02 360 A4 가로 넘침 없음", mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), mp.evaluate("document.documentElement.scrollWidth"))
            ok("6-03 360 A4 미리보기 폭이 화면 안에", mp.evaluate("document.querySelector('#stage').getBoundingClientRect().right <= innerWidth + 1"))
            ok("6-04 360 A4 버튼 누름 표시", mp.get_attribute("#paperA4", "aria-pressed") == "true")
            eq("6-05 360 콘솔 오류 없음", merr, [])
            m.close()

            eq("7-01 1440 콘솔 오류 없음", errors, [])
            browser.close()
    finally:
        tmp.cleanup()

    print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패:", failed)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
