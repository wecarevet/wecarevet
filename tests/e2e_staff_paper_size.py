#!/usr/bin/env python3
"""staff-a5.html — 서식별 기본 용지(안내문 A5 / 초진차트·신체검사표·약제 확인표 A4) · A5/A4 선택 · 실제 PDF 인쇄 검증.

python3 tests/e2e_staff_paper_size.py   (오프라인 Playwright Chromium · 로컬 서버만 허용)
CHROMIUM_PATH 로 브라우저 실행 파일을 지정할 수 있다.

- 13종 분류: 보호자 안내문 10종 = A5 기본, 초진차트·신체검사표·약제 확인표 3종 = A4 기본
- 서식을 열거나 바꿀 때마다 그 서식의 기본 용지가 자동 적용(버튼 라벨 · @page · 미리보기 비율 · 인쇄 버튼 · 2부 버튼)
- 사용자가 직접 고른 값은 분류별로 기억(localStorage wecare_staff_paper_handout / wecare_staff_paper_form) — 서로 꼬이지 않음
- 기본값으로 열기만 하면 저장하지 않음(환자 입력값·선택 외에는 저장 없음), 옛 wecare_staff_paper 키는 무시·정리
- 13종 전부 기본 용지 PDF 1장(안내문 148×210mm · 서식 210×297mm) · 반대로 바꾼 경우도 PDF 1장 · 내용 넘침 없음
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
PAPER_KEY_OLD = "wecare_staff_paper"
KEY_HANDOUT = "wecare_staff_paper_handout"
KEY_FORM = "wecare_staff_paper_form"
HANDOUT = ["vaccine", "op", "dental", "ear", "eye", "eyechart", "knee", "heart", "nsaid", "chemo"]
FORM = ["first", "exam", "medcheck"]
KEYS = HANDOUT + FORM
DEFAULT = {k: ("A5" if k in HANDOUT else "A4") for k in KEYS}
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

            # ---------- 0) 템플릿 분류 (defaultPaper) ----------
            page.goto(base + "staff-a5.html#vaccine", wait_until="load")
            page.wait_for_timeout(500)
            cls = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('template[data-key]')]
              .map(t => [t.dataset.key, {paper: t.dataset.paper, cat: t.dataset.cat}]))""")
            eq("0-01 템플릿 13종", len(cls), 13)
            eq("0-02 안내문 10종 기본 A5", sorted(k for k, v in cls.items() if v["paper"] == "A5"), sorted(HANDOUT))
            eq("0-03 서식 3종 기본 A4", sorted(k for k, v in cls.items() if v["paper"] == "A4"), sorted(FORM))
            ok("0-04 분류(handout/form) 표시", all(cls[k]["cat"] == ("handout" if k in HANDOUT else "form") for k in KEYS), cls)

            # ---------- 1) 안내문 기본 = A5 ----------
            eq("1-01 안내문 버튼 A5 선택", page.get_attribute("#paperA5", "aria-pressed"), "true")
            eq("1-02 안내문 버튼 A4 미선택", page.get_attribute("#paperA4", "aria-pressed"), "false")
            ok("1-03 안내문 body 클래스 A4 아님", not page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("1-04 안내문 @page A5 portrait", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            eq("1-05 안내문 인쇄 버튼 라벨", page.inner_text("#print"), "A5 인쇄")
            eq("1-06 안내문 버튼 라벨 A5(기본)/A4", (page.inner_text("#paperA5"), page.inner_text("#paperA4")), ("A5 (기본)", "A4"))
            ok("1-07 안내문 2부 버튼 보임", page.is_visible("#double"))
            eq("1-08 안내문 zoom 없음", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1")
            ratio = page.evaluate("() => { const r = document.querySelector('#paper .sheet').getBoundingClientRect(); return r.width / r.height; }")
            ok("1-09 안내문 미리보기 A5 비율", abs(ratio - 148 / 210) < 0.01, ratio)
            eq("1-10 기본으로 열기만 하면 저장 없음", page.evaluate("localStorage.length"), 0)

            # 13종을 기본값으로 열었을 때의 상태
            wrong = []
            for k in KEYS:
                page.evaluate("location.hash = '%s'" % k)
                page.wait_for_timeout(160)
                want = DEFAULT[k]
                got = page.evaluate("""() => ({
                  a4: document.body.classList.contains('paper-a4'),
                  size: document.getElementById('size').textContent,
                  print: document.getElementById('print').textContent,
                  p5: document.getElementById('paperA5').getAttribute('aria-pressed'),
                  p4: document.getElementById('paperA4').getAttribute('aria-pressed'),
                  l5: document.getElementById('paperA5').textContent,
                  l4: document.getElementById('paperA4').textContent,
                  zoom: getComputedStyle(document.querySelector('#paper .sheet')).zoom,
                  dbl: getComputedStyle(document.getElementById('double')).display,
                })""")
                if want == "A5":
                    exp = dict(a4=False, size="@page{size:A5 portrait;margin:0}", print="A5 인쇄", p5="true", p4="false",
                               l5="A5 (기본)", l4="A4", zoom="1", dbl=None)
                else:
                    exp = dict(a4=True, size="@page{size:A4 portrait;margin:0}", print="A4 인쇄", p5="false", p4="true",
                               l5="A5", l4="A4 (기본)", zoom="1.412", dbl="none")
                if got["dbl"] != "none" and exp["dbl"] is None:
                    got["dbl"] = None
                for f, v in exp.items():
                    if got[f] != v:
                        wrong.append("%s:%s=%r(기대 %r)" % (k, f, got[f], v))
            eq("1-11 13종 기본 용지·라벨·@page·인쇄버튼·zoom 자동 적용", wrong, [])
            eq("1-12 기본값으로 13종 도는 동안에도 저장 없음", page.evaluate("localStorage.length"), 0)

            # ---------- 2) 서식 기본 = A4 ----------
            page.evaluate("location.hash = 'first'")
            page.wait_for_timeout(250)
            eq("2-01 초진차트 버튼 A4 선택", page.get_attribute("#paperA4", "aria-pressed"), "true")
            eq("2-02 초진차트 버튼 A5 해제", page.get_attribute("#paperA5", "aria-pressed"), "false")
            ok("2-03 초진차트 body paper-a4 클래스", page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("2-04 초진차트 @page A4 portrait", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("2-05 초진차트 인쇄 버튼 라벨 A4", page.inner_text("#print"), "A4 인쇄")
            eq("2-06 초진차트 버튼 라벨 A5/A4(기본)", (page.inner_text("#paperA5"), page.inner_text("#paperA4")), ("A5", "A4 (기본)"))
            ok("2-07 A4에서 2부 버튼 숨김", not page.is_visible("#double"))
            eq("2-08 서식 A4 확대 zoom", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1.412")
            ratio = page.evaluate("() => { const r = document.querySelector('#paper .sheet').getBoundingClientRect(); return r.width / r.height; }")
            ok("2-09 서식 미리보기 A4 비율", abs(ratio - 210 / 297) < 0.01, ratio)
            dims = page.evaluate("""() => { const p = document.querySelector('#paper').getBoundingClientRect();
              const s = document.querySelector('#paper .sheet').getBoundingClientRect();
              return {pw: p.width, sh: s.height, sw: s.width, ih: innerHeight}; }""")
            ok("2-10 서식 A4 미리보기가 A5보다 큼", dims["sw"] > 700, dims)
            ok("2-11 서식 A4 미리보기 가로 넘침 없음(1440)", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            ratio_mc = None
            page.evaluate("location.hash = 'medcheck'")
            page.wait_for_timeout(220)
            ratio_mc = page.evaluate("() => { const r = document.querySelector('#paper .sheet').getBoundingClientRect(); return {ratio: r.width / r.height, zoom: getComputedStyle(document.querySelector('#paper .sheet')).zoom}; }")
            ok("2-12 약제 확인표도 A4로 확대(zoom 1.412 · A4 비율)", ratio_mc["zoom"] == "1.412" and abs(ratio_mc["ratio"] - 210 / 297) < 0.01, ratio_mc)
            eq("2-13 서식 기본 열기만으로도 저장 없음", page.evaluate("localStorage.length"), 0)

            # ---------- 3) 직접 토글 → 분류별 기억(서로 안 꼬임) ----------
            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(200)
            page.click("#paperA4")
            page.wait_for_timeout(220)
            eq("3-01 안내문에서 A4 선택 @page", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("3-02 안내문 A4 선택 저장(handout 키)", page.evaluate("localStorage.getItem('%s')" % KEY_HANDOUT), "A4")
            ok("3-03 안내문 A4 선택 시 라벨은 기본 표시 유지(기본은 여전히 A5)", page.inner_text("#paperA5") == "A5 (기본)" and page.inner_text("#paperA4") == "A4")
            ok("3-04 서식 키는 아직 없음", page.evaluate("localStorage.getItem('%s') === null" % KEY_FORM))

            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            ok("3-05 새로고침 후 안내문 A4 유지(body)", page.evaluate("document.body.classList.contains('paper-a4')"))
            eq("3-06 새로고침 후 안내문 A4 유지(@page)", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("3-07 새로고침 후 안내문 A4 버튼 선택", page.get_attribute("#paperA4", "aria-pressed"), "true")

            page.evaluate("location.hash = 'first'")
            page.wait_for_timeout(220)
            eq("3-08 초진차트는 기본 A4 그대로(영향 없음)", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            eq("3-09 초진차트 라벨 A4(기본)", page.inner_text("#paperA4"), "A4 (기본)")
            page.click("#paperA5")
            page.wait_for_timeout(220)
            eq("3-10 초진차트를 A5로 바꾸면 @page A5", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            eq("3-11 초진차트 A5 선택 저장(form 키)", page.evaluate("localStorage.getItem('%s')" % KEY_FORM), "A5")
            eq("3-12 안내문 키는 그대로 A4", page.evaluate("localStorage.getItem('%s')" % KEY_HANDOUT), "A4")
            ok("3-13 A5로 바꾼 초진차트 2부 버튼 보임", page.is_visible("#double"))

            page.evaluate("location.hash = 'op'")
            page.wait_for_timeout(200)
            eq("3-14 다른 안내문(수술 후) → 기억된 안내문 A4", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")
            page.evaluate("location.hash = 'exam'")
            page.wait_for_timeout(200)
            eq("3-15 다른 서식(신체검사표) → 기억된 서식 A5", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            eq("3-16 새로고침 후에도 서식 A5 유지", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(200)
            eq("3-17 새로고침 후에도 안내문 A4 유지", page.inner_text("#size"), "@page{size:A4 portrait;margin:0}")

            page.click("#paperA5")
            page.wait_for_timeout(200)
            eq("3-18 안내문 A5로 되돌림 저장", page.evaluate("localStorage.getItem('%s')" % KEY_HANDOUT), "A5")
            eq("3-19 안내문 A5 복귀 zoom", page.evaluate("getComputedStyle(document.querySelector('#paper .sheet')).zoom"), "1")
            ok("3-20 안내문 A5 복귀 시 2부 버튼 다시 보임", page.is_visible("#double"))

            # 옛 전역 키(wecare_staff_paper)는 무시하고 정리
            page.evaluate("localStorage.setItem('%s', 'A4')" % PAPER_KEY_OLD)
            page.evaluate("localStorage.removeItem('%s'); localStorage.removeItem('%s')" % (KEY_HANDOUT, KEY_FORM))
            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            eq("3-21 옛 wecare_staff_paper 키는 정리됨", page.evaluate("localStorage.getItem('%s')" % PAPER_KEY_OLD), None)
            eq("3-22 옛 키가 A4여도 안내문은 기본 A5", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")

            # ---------- 4) 13종 기본 용지 PDF 1장 + 반대로 바꾼 경우 ----------
            bad_long = {"A5": [], "A4": []}
            pdf_res = {"A5": {}, "A4": {}}
            for k in KEYS:
                page.evaluate("localStorage.clear(); location.hash = '%s'" % k)
                page.wait_for_timeout(160)
                want = DEFAULT[k]
                if page.evaluate("tooLong() !== undefined"):
                    bad_long[want].append(k + ":" + str(page.evaluate("() => { const b = tooLong(); return b ? b.tagName + '.' + b.className : ''; }")))
                if page.evaluate("document.documentElement.scrollWidth > innerWidth"):
                    bad_long[want].append(k + ":hscroll")
                out = os.path.join(tmp.name, "default-%s.pdf" % k)
                page.pdf(path=out, prefer_css_page_size=True, print_background=True)
                pdf_res[want][k] = page_mm(out)
            eq("4-01 기본 용지 13종 내용 넘침 없음", bad_long["A5"] + bad_long["A4"], [])
            for mode in ("A5", "A4"):
                want_mm = (148.0, 210.0) if mode == "A5" else (210.0, 297.0)
                bad = []
                for k in KEYS:
                    if DEFAULT[k] != mode:
                        continue
                    n, sizes = pdf_res[mode][k]
                    if n != 1:
                        bad.append("%s:%s페이지" % (k, n))
                    for w, h in sizes:
                        if abs(w - want_mm[0]) > 1.0 or abs(h - want_mm[1]) > 1.0:
                            bad.append("%s:%sx%s" % (k, w, h))
                eq("4-02 기본 %s PDF %d종 모두 1장 · 용지 %sx%smm" % (mode, len(pdf_res[mode]), int(want_mm[0]), int(want_mm[1])), bad, [])

            # 반대로 바꾼 경우: 안내문 → A4, 서식 → A5
            alt = []
            for k, btn, mode, want_mm in (("vaccine", "#paperA4", "A4", (210.0, 297.0)), ("chemo", "#paperA4", "A4", (210.0, 297.0)),
                                          ("first", "#paperA5", "A5", (148.0, 210.0)), ("exam", "#paperA5", "A5", (148.0, 210.0)),
                                          ("medcheck", "#paperA5", "A5", (148.0, 210.0))):
                page.evaluate("localStorage.clear(); location.hash = '%s'" % k)
                page.wait_for_timeout(180)
                page.click(btn)
                page.wait_for_timeout(180)
                if page.evaluate("tooLong() !== undefined"):
                    alt.append(k + ":tooLong")
                out = os.path.join(tmp.name, "alt-%s-%s.pdf" % (k, mode))
                page.pdf(path=out, prefer_css_page_size=True, print_background=True)
                n, sizes = page_mm(out)
                if n != 1:
                    alt.append("%s:%s페이지" % (k, n))
                for w, h in sizes:
                    if abs(w - want_mm[0]) > 1.0 or abs(h - want_mm[1]) > 1.0:
                        alt.append("%s:%sx%s" % (k, w, h))
            eq("4-03 반대로 바꾼 5종도 PDF 1장 · 용지 크기 맞음", alt, [])
            page.evaluate("localStorage.clear()")

            # ---------- 5) A5 2부 인쇄(기존 기능) ----------
            page.evaluate("location.hash = 'vaccine'")
            page.wait_for_timeout(220)
            eq("5-00 2부 테스트 — 안내문 A5 기본", page.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            page.evaluate("window.print = () => {}")
            page.click("#double")
            page.wait_for_timeout(400)
            ok("5-01 2부 버튼 → .double 두 장", page.locator("#paper.double .sheet").count() == 2)
            out2 = os.path.join(tmp.name, "pair.pdf")
            page.pdf(path=out2, prefer_css_page_size=True, print_background=True)
            n, sizes = page_mm(out2)
            ok("5-02 A5 2부 PDF A4 가로 1장", n == 1 and abs(sizes[0][0] - 297) <= 1 and abs(sizes[0][1] - 210) <= 1, (n, sizes))
            page.evaluate("restore()")
            page.wait_for_timeout(150)
            eq("5-03 2부 해제 후 한 장", page.locator("#paper .sheet").count(), 1)

            # ---------- 6) 입력값·환자정보 저장 없음 ----------
            page.evaluate("localStorage.clear()")
            page.evaluate("location.hash = 'first'")
            page.wait_for_timeout(220)
            page.fill("#qOwner", "홍길동")
            page.fill("#qPhone", "010-1234-5678")
            page.fill("#qPet", "콩이")
            page.wait_for_timeout(150)
            storage = page.evaluate("Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]))")
            eq("6-01 localStorage에는 용지 선택만 저장(기본 열기·입력은 저장 안 함)", storage, {})
            eq("6-02 sessionStorage 비어 있음", page.evaluate("sessionStorage.length"), 0)
            page.click("#paperA5")
            page.wait_for_timeout(150)
            storage = page.evaluate("Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]))")
            eq("6-03 토글 후에도 저장은 현재 분류의 용지 선택뿐", storage, {KEY_FORM: "A5"})
            page.evaluate("localStorage.clear()")

            # ---------- 7) 360 모바일 ----------
            m = browser.new_context(viewport={"width": 360, "height": 800})
            m.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
            mp = m.new_page()
            merr = []
            mp.on("pageerror", lambda e: merr.append(str(e)))
            mp.goto(base + "staff-a5.html#vaccine", wait_until="load")
            mp.wait_for_timeout(500)
            ok("7-01 360 안내문 A5 가로 넘침 없음", mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), mp.evaluate("document.documentElement.scrollWidth"))
            mp.evaluate("location.hash = 'first'")
            mp.wait_for_timeout(300)
            ok("7-02 360 서식 기본 A4 가로 넘침 없음", mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), mp.evaluate("document.documentElement.scrollWidth"))
            ok("7-03 360 A4 미리보기 폭이 화면 안에", mp.evaluate("document.querySelector('#stage').getBoundingClientRect().right <= innerWidth + 1"))
            ok("7-04 360 서식 기본 A4 버튼 눌림 표시", mp.get_attribute("#paperA4", "aria-pressed") == "true")
            ok("7-05 360 버튼 라벨 A4(기본)", mp.inner_text("#paperA4") == "A4 (기본)" and mp.inner_text("#paperA5") == "A5")
            mp.click("#paperA5")
            mp.wait_for_timeout(300)
            ok("7-06 360 A5로 바꾸면 가로 넘침 없음", mp.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            eq("7-07 360 A5 전환 @page", mp.inner_text("#size"), "@page{size:A5 portrait;margin:0}")
            mp.evaluate("location.hash = 'op'")
            mp.wait_for_timeout(300)
            ok("7-08 360 다른 안내문은 A5 기본(서식 선택과 무관)", mp.get_attribute("#paperA5", "aria-pressed") == "true")
            eq("7-09 360 콘솔 오류 없음", merr, [])
            m.close()

            eq("8-01 1440 콘솔 오류 없음", errors, [])
            browser.close()
    finally:
        tmp.cleanup()

    print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패:", failed)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
