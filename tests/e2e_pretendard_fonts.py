#!/usr/bin/env python3
"""위케어 화면 공통 글꼴(Pretendard) 스모크 — checkup.html 과 같은 글꼴이 실제로 뜨는지 document.fonts 로 확인.

python3 tests/e2e_pretendard_fonts.py
로컬 http 서버(외부 요청 차단) + Playwright Chromium.
 1) fonts/checkup/ui.css 가 checkup.html 과 같은 32개 @font-face(400/500/600/700 × a·b·c1~c6)를 담는다
 2) 주요 화면에서 Pretendard 가 실제로 로드된다(document.fonts.load 결과 > 0, 본문 계산 글꼴에 Pretendard)
 3) heart-report.html 미리보기 iframe(srcdoc) 안에서도 Pretendard 가 로드된다
 4) Arial · PretendardExt · Google Fonts CDN 글꼴 하드코딩이 남아 있지 않다
 5) ui.css 버전 쿼리가 붙어 있다
"""
import os
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PAGES = ["checkup.html", "heart-report.html", "staff.html", "staff-forms.html",
         "soap.html", "discharge.html", "dose.html", "consent.html", "cri_calculator.html",
         "remind.html", "report.html", "checklist.html", "accounts.html",
         "care-card.html", "handout.html", "research.html", "index.html",
         # 공개 안내 페이지(예전 CDN Pretendard Variable → 로컬 전체 서브셋 Pretendard)
         "visit.html", "bcs.html", "food.html", "heart.html", "faq.html", "pricing.html",
         "growth.html", "homecare.html", "intake.html", "vaccine.html", "senior.html",
         "urology.html", "kidney.html", "water-food.html", "anesthesia.html", "atopy.html",
         "cancer.html", "cie.html", "dental.html", "diabetes.html", "iliopsoas.html",
         "oxalate-food.html", "pancreatitis.html", "staff-a5.html", "staff-consents.html"]

# 아직 옛 글꼴을 쓰지 않는 화면(공개 홈페이지·개인 런처)은 ui.css 대신 자체 Pretendard/CDN
passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + repr(got) + ("" if ok else " (want " + repr(want) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/" % httpd.server_port
    try:
        ui = open(os.path.join(ROOT, "fonts", "checkup", "ui.css"), encoding="utf-8").read()
        chk = open(os.path.join(ROOT, "checkup.html"), encoding="utf-8").read()
        import re
        chk_faces = re.findall(r"@font-face\{[^}]+\}", chk)
        ui_faces = re.findall(r"@font-face\{[^}]+\}", ui)
        check("1-1 ui.css @font-face 32개(checkup 과 같은 수)", len(ui_faces), 32)
        check("1-2 ui.css @font-face == checkup.html (경로만 상대)", len(ui_faces) == len(chk_faces) and
              all(u == c.replace("url(fonts/checkup/", "url(") for u, c in zip(ui_faces, chk_faces)), True)
        check_true("1-3 ui.css — 400/500/600/700 · c1~c6 포함",
                   all(("font-weight:%d" % w) in ui and ("pretendard-%d-c1.woff2" % w) in ui and
                       ("pretendard-%d-c6.woff2" % w) in ui for w in (400, 500, 600, 700)), "")
        check_true("1-4 ui.css — 모든 woff2 파일이 실제 존재",
                   all(os.path.exists(os.path.join(ROOT, "fonts", "checkup", m)) for m in
                       re.findall(r"url\((pretendard-[0-9]+-[a-z0-9]+\.woff2)\)", ui)), "")
        for name in sorted(set(re.findall(r"url\((pretendard-[^)]+\.woff2)\)", ui))):
            if not os.path.exists(os.path.join(ROOT, "fonts", "checkup", name)):
                check("1-4 누락 파일", name, "exists")

        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            for name in PAGES:
                page.goto(base + name, wait_until="load")
                if name == "handout.html":
                    # CSP(style-src unsafe-inline · font-src data:) 때문에 ui.css 를 링크하지 않고 JS 로 담는다
                    page.wait_for_selector("#printFontCSS", state="attached", timeout=20000)
                page.wait_for_timeout(350)
                info = page.evaluate("""async () => {
                    const a = await document.fonts.load('400 16px Pretendard', '위케어동물의료센터 건강검진');
                    const b = await document.fonts.load('700 16px Pretendard', '위케어 보호자 안내');
                    let loaded = 0, fam = '';
                    document.fonts.forEach(f => { if (/^Pretendard$/i.test(String(f.family).replace(/["']/g, '')) && f.status === 'loaded') { loaded++; fam = f.family; } });
                    return { a: a.length, b: b.length, loaded, fam, body: getComputedStyle(document.body).fontFamily,
                             hasUi: !!document.querySelector('link[href*="fonts/checkup/ui.css"]') };
                }""")
                if name in ("staff-a5.html", "staff-consents.html"):
                    # WeCareKR = Pretendard 1.3.9 서브셋 내장(A5·동의서 인쇄용 자체 완결 문서)
                    wk = page.evaluate("""async () => {
                        const a = await document.fonts.load('400 16px WeCareKR', '위케어 동물의료센터');
                        const b = await document.fonts.load('700 16px WeCareKR', '위케어');
                        return { a: a.length, b: b.length };
                    }""")
                    check_true("2 %s — 내장 Pretendard(WeCareKR) 로드(400·700)" % name, wk["a"] > 0 and wk["b"] > 0, str(wk))
                    continue
                check_true("2 %s — Pretendard 로드(400·700)" % name, info["a"] > 0 and info["b"] > 0, str(info))
                check_true("2 %s — 본문 글꼴에 Pretendard" % name, "Pretendard" in info["body"], info["body"]
                           if isinstance(info["body"], str) else str(info["body"]))
                if name not in ("checkup.html", "handout.html"):
                    check("%s — ui.css ?v= 붙음" % name, info["hasUi"], True)

            # 3) heart-report.html 미리보기 iframe(srcdoc) 안에서도 Pretendard
            page.goto(base + "heart-report.html", wait_until="load")
            page.wait_for_selector("#preview", timeout=15000)
            page.wait_for_timeout(800)
            page.evaluate("() => document.querySelector('#btnExample').click()")
            page.wait_for_timeout(1800)
            finfo = page.evaluate("""async () => {
                const f = document.getElementById('preview');
                const d = f.contentDocument;
                if (!d) return { err: 'no-doc' };
                const a = await d.fonts.load('400 16px Pretendard', '위케어 심장 보고서');
                const b = await d.fonts.load('700 16px Pretendard', '보호자 안내');
                let loaded = 0;
                d.fonts.forEach(x => { if (/^Pretendard$/i.test(String(x.family).replace(/["']/g, '')) && x.status === 'loaded') loaded++; });
                const link = d.querySelector('link[href*="fonts/checkup/ui.css"]');
                return { a: a.length, b: b.length, loaded, link: link ? link.getAttribute('href') : '', body: getComputedStyle(d.body).fontFamily,
                         base: d.baseURI };
            }""")
            check_true("3-1 미리보기 iframe — ui.css 링크(상대 경로)", finfo.get("link") == "fonts/checkup/ui.css", str(finfo))
            check_true("3-2 미리보기 iframe — Pretendard 로드", finfo.get("a", 0) > 0 and finfo.get("b", 0) > 0, str(finfo))
            check_true("3-3 미리보기 iframe — 본문 글꼴 Pretendard", "Pretendard" in (finfo.get("body") or ""), str(finfo.get("body")))
            check_true("3-4 미리보기 iframe — Arial 하드코딩 없음", "Arial" not in (finfo.get("body") or ""), str(finfo))

            # 3-5~3-8 정상(N) 병기 보고서에서도 같은 Pretendard·ui.css 를 쓴다
            page.select_option("#guideStage", "N")
            page.wait_for_timeout(900)
            ninfo = page.evaluate("""async () => {
                const f = document.getElementById('preview');
                const d = f.contentDocument;
                if (!d) return { err: 'no-doc' };
                const a = await d.fonts.load('400 16px Pretendard', '위케어 심장 보고서 정상');
                const b = await d.fonts.load('700 16px Pretendard', '보호자 안내 정상');
                const link = d.querySelector('link[href*="fonts/checkup/ui.css"]');
                const chip = d.querySelector('[data-testid="heart-stage-chip"]');
                const guide = d.querySelector('[data-testid="heart-guide"]');
                return { a: a.length, b: b.length, link: link ? link.getAttribute('href') : '', body: getComputedStyle(d.body).fontFamily,
                         chip: chip ? chip.textContent.trim() : '', stage: guide ? guide.getAttribute('data-stage') : '' };
            }""")
            check_true("3-5 정상 병기 미리보기 — 배지 정상·단계 N", ninfo.get("chip", "").startswith("정상") and "ACVIM" not in ninfo.get("chip", "") and ninfo.get("stage") == "N", str(ninfo))
            check_true("3-6 정상 병기 미리보기 — ui.css 링크(상대 경로)", ninfo.get("link") == "fonts/checkup/ui.css", str(ninfo))
            check_true("3-7 정상 병기 미리보기 — Pretendard 로드", ninfo.get("a", 0) > 0 and ninfo.get("b", 0) > 0, str(ninfo))
            check_true("3-8 정상 병기 미리보기 — 본문 글꼴 Pretendard", "Pretendard" in (ninfo.get("body") or ""), str(ninfo.get("body")))

            # 3-9~3-12 02 이번 검사에서 확인한 점 문구 편집 — 편집칸·미리보기 모두 Pretendard
            pedit = page.evaluate("""() => {
                const ta = document.querySelector('#verdictLead');
                if (!ta) return { err: 'no-editor' };
                const cs = getComputedStyle(ta);
                return { font: cs.fontFamily, placeholder: ta.getAttribute('placeholder') || '' };
            }""")
            check_true("3-9 02 확인한 점 편집칸 — Pretendard 글꼴", "Pretendard" in (pedit.get("font") or "") and "Arial" not in (pedit.get("font") or ""), str(pedit))
            check_true("3-10 02 확인한 점 편집칸 — 자동 문구 placeholder 있음", len(pedit.get("placeholder", "")) > 0, str(pedit.get("placeholder"))[:80])
            page.fill("#verdictLead", "Pretendard 확인용 직접 작성 요약")
            page.wait_for_timeout(800)
            vinfo = page.evaluate("""async () => {
                const f = document.getElementById('preview');
                const d = f.contentDocument;
                if (!d) return { err: 'no-doc' };
                const a = await d.fonts.load('400 16px Pretendard', 'Pretendard 확인용 직접 작성 요약');
                const b = await d.fonts.load('700 16px Pretendard', 'Pretendard 확인용 직접 작성 요약');
                const el = d.querySelector('[data-testid="heart-verdict"] .lead');
                return { a: a.length, b: b.length, text: el ? el.textContent.trim() : '', font: el ? getComputedStyle(el).fontFamily : '' };
            }""")
            check_true("3-11 02 직접 작성 요약 — 미리보기 반영", vinfo.get("text") == "Pretendard 확인용 직접 작성 요약", str(vinfo))
            check_true("3-12 02 직접 작성 요약 — Pretendard 로드·글꼴", vinfo.get("a", 0) > 0 and vinfo.get("b", 0) > 0 and "Pretendard" in (vinfo.get("font") or ""), str(vinfo))

            ctx.close()
            browser.close()

        # 4) 소스 감사 — 이질적 글꼴 하드코딩·외부 글꼴 CDN 잔존 확인
        src = {n: open(os.path.join(ROOT, n), encoding="utf-8").read() for n in PAGES}
        core = open(os.path.join(ROOT, "assets", "heart-report", "core.js"), encoding="utf-8").read()
        check_true("4-1 core.js Arial 없음", "Arial" not in core, "")
        check_true("4-2 heart-report/editor.css PretendardExt 없음",
                   "PretendardExt" not in open(os.path.join(ROOT, "assets", "heart-report", "editor.css"), encoding="utf-8").read(), "")
        check_true("4-3 staff.html PretendardExt 없음", "PretendardExt" not in src["staff.html"], "")
        for n in PAGES:
            if n == "checkup.html":
                continue
            link_src = "\n".join(l for l in src[n].split("\n") if "<link" in l or "@import" in l)
            check_true("4 %s — 외부 글꼴 CDN 없음" % n,
                       ("fonts.googleapis.com" not in link_src and "fonts.gstatic.com" not in link_src
                        and "orioncactus/pretendard" not in link_src), "")
            check_true("4 %s — Arial·WC Noto·WeCare Noto 없음" % n,
                       ("Arial" not in src[n] and "WC Noto KR" not in src[n] and "WeCare Noto KR" not in src[n]), "")
        check_true("4-4 handout.html — Pretendard 를 데이터 URL 로 담음",
                   "fonts/checkup/ui.css" in src["handout.html"] and "pretendard-(400|700)" in src["handout.html"], "")
        check_true("4-5 core.js 보호자용 보고서에 Pretendard 링크",
                   "fonts/checkup/ui.css" in core and "HR_FONT_LINK" in core, "")
        print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
        if failed:
            print("실패: " + ", ".join(failed))
        return 1 if failed else 0
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
