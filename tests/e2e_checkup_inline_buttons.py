"""검진서 실측 확인 및 검사지 불러오기 버튼을 PC, 휴대폰과 인쇄 화면에서 확인한다."""
import json
import os
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import fitz
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8896
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


def start_server():
    handler = partial(SimpleHTTPRequestHandler, directory=ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def tap_center(page, sel, tries=8):
    """좁은 화면에서도 실제로 그 버튼 위를 누른다 — 툴바·안내 띠에 가리지 않을 때까지 스크롤."""
    hit = None
    for _ in range(tries):
        page.evaluate("""sel => {
            const el = document.querySelector(sel);
            el.scrollIntoView({block:'center', inline:'center'});
            const r = el.getBoundingClientRect();
            window.scrollBy(r.left + r.width / 2 - innerWidth / 2,
                            r.top + r.height / 2 - innerHeight * 0.45);
        }""", sel)
        page.wait_for_timeout(250)
        box = page.locator(sel).bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        hit = page.evaluate("""([x, y]) => {
            const e = document.elementFromPoint(x, y);
            if (!e) return null;
            return {id: e.id || '', cls: String(e.className || ''), tag: e.tagName};
        }""", [cx, cy])
        if hit and (hit["id"] in ("confirmVitals", "ckLabLoad") or "pcard-tools" in hit["cls"]):
            page.touchscreen.tap(cx, cy)
            return True, hit
        page.evaluate("window.scrollBy(0, 90)")
    return False, hit


def main():
    httpd = start_server()
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])

            # ---------- PC 1440 ----------
            ctx = browser.new_context(viewport={"width": 1440, "height": 1100})
            page = ctx.new_page()
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=15000)
            page.wait_for_timeout(600)

            check_true("PC — 실측 확인 버튼 보임", page.is_visible("#confirmVitals"))
            check_true("PC — 03 헤더 불러오기 버튼 보임", page.is_visible("#ckLabLoad"))

            check_true("PC — 가로 스크롤 없음", page.evaluate("document.documentElement.scrollWidth <= innerWidth+1"))

            # 03 헤더 — 버튼들이 헤더 상자 안에 들어오는지
            hdr = page.evaluate("""() => {
                const sec = document.querySelector('#ckLabLoad').closest('.sec').getBoundingClientRect();
                const btns = [...document.querySelectorAll('#ckLabLoad, #ckPresetPremium, #ckPresetCardio, #ckPresetNone')]
                    .map(b => b.getBoundingClientRect());
                const side = document.querySelector('#ckLabLoad').closest('.sec').querySelector('.sec-side');
                const rule = document.querySelector('#ckLabLoad').closest('.sec').querySelector('.sec-rule');
                return {secR: sec.right, secH: sec.height, maxR: Math.max(...btns.map(b => b.right)),
                        minL: Math.min(...btns.map(b => b.left)),
                        minT: Math.min(...btns.map(b => b.top)), maxB: Math.max(...btns.map(b => b.bottom)),
                        secT: sec.top, secB: sec.bottom, rule: rule.getBoundingClientRect().width,
                        side: !!side, sideR: side ? side.getBoundingClientRect().right : null,
                        btnsShrink: btns.map(b => [Math.round(b.width), Math.round(b.height)])};
            }""")
            check_true("03 헤더 — 버튼이 헤더 오른쪽 안에 들어옴", hdr["maxR"] <= hdr["secR"] + 1, str(hdr))
            check_true("03 헤더 — 한 줄 높이 유지(줄바꿈 없음)", hdr["secH"] <= 40, str(hdr))
            check_true("03 헤더 — 버튼 글자 잘림 없음(높이 12px 이상)",
                       all(b[0] > 30 and b[1] >= 12 for b in hdr["btnsShrink"]), str(hdr["btnsShrink"]))
            check_true("03 헤더 — 구분선이 남아 있음(≥20px)", hdr["rule"] >= 20, str(hdr))
            check_true("03 헤더 — 안내문과 버튼이 겹치지 않음", hdr["sideR"] < hdr["minL"], str(hdr))

            page.screenshot(path=os.path.join(SHOTS, "inline_pc_card.png"), clip={"x": 150, "y": 0,
                                                                                "width": 1150, "height": 560})
            page.locator("#ckLabLoad").scroll_into_view_if_needed()
            page.wait_for_timeout(250)
            sec_box = page.locator("#ckLabLoad").locator("xpath=ancestor::div[contains(@class,'sec')][1]").bounding_box()
            page.screenshot(path=os.path.join(SHOTS, "inline_pc_sec03.png"),
                            clip={"x": max(sec_box["x"] - 20, 0), "y": max(sec_box["y"] - 20, 0),
                                  "width": sec_box["width"] + 40, "height": sec_box["height"] + 60})

            page.click("#confirmVitals")
            check("기본 수치 적용",page.input_value('[data-k=temp]'),"39")
            page.fill('[data-k=temp]',"38.6")
            page.click("#confirmVitals")
            check("실측 수치 보존",page.input_value('[data-k=temp]'),"38.6")

            # 클릭 → 검사지 OCR 창
            page.click("#ckLabLoad")
            page.wait_for_timeout(400)
            check("03 버튼 → 검사지 OCR 창 열림", page.eval_on_selector("#labWrap", "el => el.hidden"), False)
            page.screenshot(path=os.path.join(SHOTS, "inline_pc_lab_modal.png"))
            page.click("#labClose")
            page.wait_for_timeout(300)
            check("검사지 OCR 창 닫힘", page.eval_on_selector("#labWrap", "el => el.hidden"), True)

            # 검사지 반영이 여전히 도는지(버튼 경로와 무관한 회귀 확인)
            page.evaluate("() => { window.__wcLab.render(%s); window.__wcLab.apply(); }" % json.dumps(
                "ALT 142 U/L 10 - 100\nBUN 38 mg/dL 7 - 27\n"))
            page.wait_for_timeout(400)
            # 2026-12-14 #23366 — 04 에는 줄글 대신 혈액검사 표가 들어간다
            check_true("검사지 반영 — 04 혈액검사 표", page.is_visible("#labDoc")
                       and "ALT" in page.inner_text("#labDocTable"))
            check_true("검사지 반영 — 05 는 비어 있음",
                       page.inner_text('[data-k="check_points"]').strip() == "")

            # ---------- 인쇄 ----------
            page.emulate_media(media="print")
            page.wait_for_timeout(300)
            check("인쇄에서 숨김 — 실측 확인 버튼",
                  page.eval_on_selector("#confirmVitals", "el => getComputedStyle(el).display"), "none")
            check("인쇄에서 숨김 — 03 헤더 불러오기 줄",
                  page.eval_on_selector("#ckLabLoad", "el => el.getClientRects().length"), 0)
            drawn = page.evaluate("""() => ['#confirmVitals', '#ckLabLoad']
                .filter(s => document.querySelector(s).getClientRects().length > 0)""")
            check("인쇄 — 두 버튼 실제로 그려지지 않음", drawn, [])
            overflow = page.evaluate("""() => {
                const out = [];
                document.querySelectorAll('.vbody').forEach((b, i) => {
                  if (b.scrollHeight > b.clientHeight + 1) out.push(i);
                });
                document.querySelectorAll('.page').forEach((pg, i) => {
                  if (pg.scrollHeight > pg.clientHeight + 1) out.push('page' + i);
                });
                return out;
            }""")
            check("인쇄 지면 넘침 없음", overflow, [])
            pdf_path = os.path.join(SHOTS, "checkup_inline_print.pdf")
            page.pdf(path=pdf_path, format="A4", print_background=True)
            doc = fitz.open(pdf_path)
            txt_print = "\n".join(p.get_text() for p in doc)
            # v20261220-5 — 종합 소견 글이 비면 인쇄에서 빈 종합 소견 칸을 숨긴다.
            # 그래서 04 혈액검사 표 + '이상 소견 · 보호자 안내'가 한 쪽(2쪽)에 들어간다
            # 20261221-1 — 검진 결과안내서 뒤에 보호자 안내서 부록(자동=강아지 5쪽)이 이어 붙는다
            appx = page.evaluate("() => document.querySelectorAll('#appendixPages .page.appx-page').length")
            check("인쇄 쪽수 (본문 A4 2쪽 + 보호자 안내서 부록 %d쪽)" % appx, doc.page_count - appx, 2)
            check_true("인쇄 — 빈 종합 소견 칸 없음", "종합 소견" not in txt_print,
                       txt_print[:120].replace("\n", " | "))
            check_true("인쇄 — 혈액검사 표·보호자 안내문은 그대로",
                       "혈액검사 결과" in txt_print and "ALT" in txt_print and "보호자 안내" in txt_print, "")
            doc.close()
            # 안내문을 숨기면 예전처럼 2쪽으로 돌아온다
            page.emulate_media(media="screen")
            page.wait_for_timeout(300)
            page.click("#labNoteToggle")
            page.wait_for_timeout(600)
            page.emulate_media(media="print")
            page.wait_for_timeout(300)
            pdf2 = os.path.join(SHOTS, "checkup_inline_print_note_off.pdf")
            page.pdf(path=pdf2, format="A4", print_background=True)
            doc2 = fitz.open(pdf2)
            check("안내문 숨기면 본문 A4 2쪽", doc2.page_count - appx, 2)
            doc2.close()
            page.emulate_media(media="screen")
            page.wait_for_timeout(300)
            page.click("#labNoteToggle")
            page.wait_for_timeout(400)

            real_errors = [e for e in errors if "Failed to load resource" not in e]
            check("콘솔 에러 0건", real_errors, [])
            ctx.close()

            # ---------- 모바일 360 (좁은 폰) ----------
            # 20261227-4 부터 360px 에서는 A4(210mm) 결과서가 화면 폭에 맞춰 축소(body.doc-fit)된다.
            #  그래서 버튼의 화면 표시 크기는 zoom 만큼 작아지지만, A4 원본 레이아웃 높이(offsetHeight)는
            #  그대로 30px 이고 화면 안에 들어온다. 좌표 탭은 접혀서 확인이 어려우므로 JS 클릭으로 핸들러를 본다.
            mctx = browser.new_context(viewport={"width": 360, "height": 800}, is_mobile=True,
                                       has_touch=True, device_scale_factor=2)
            mpage = mctx.new_page()
            merrors = []
            mpage.on("pageerror", lambda e: merrors.append(str(e)))
            mpage.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            mpage.wait_for_selector("#btnPrint", timeout=15000)
            mpage.wait_for_timeout(600)
            check_true("360 — 실측 확인 버튼 존재·보임", mpage.is_visible("#confirmVitals"))
            check_true("360 — 03 버튼 존재·보임", mpage.is_visible("#ckLabLoad"))
            check_true("360 — A4 결과서가 화면 폭에 맞춰 축소(가로 넘침 없음)",
                       mpage.evaluate("""() => document.body.classList.contains('doc-fit') &&
                           document.documentElement.scrollWidth <= innerWidth + 1"""))
            sizing = mpage.evaluate("""() => ['#confirmVitals', '#ckLabLoad'].map(s => {
                const el = document.querySelector(s), r = el.getBoundingClientRect();
                return [Math.round(el.offsetWidth), Math.round(el.offsetHeight), Math.round(r.left), Math.round(r.right)];
            })""")
            check_true("360 — 두 버튼 A4 레이아웃 높이 16px 이상(축소 전 원본 기준)",
                       all(h >= 16 for _, h, _, _ in sizing), str(sizing))
            check_true("360 — 두 버튼이 화면 안에 있음", all(0 <= l and r <= 360 + 1 for _, _, l, r in sizing), str(sizing))
            mpage.screenshot(path=os.path.join(SHOTS, "inline_m_360_card.png"), full_page=False)
            mpage.evaluate("() => document.querySelector('#confirmVitals').click()")
            mpage.wait_for_timeout(400)
            check("360 — 실측 확인", mpage.input_value('[data-k=bp]'), "125")
            mpage.evaluate("() => document.querySelector('#ckLabLoad').click()")
            mpage.wait_for_timeout(400)
            check("360 — 03 버튼 클릭 → 검사지 창", mpage.eval_on_selector("#labWrap", "el => el.hidden"), False)
            mpage.screenshot(path=os.path.join(SHOTS, "inline_m_360_lab.png"))
            mpage.keyboard.press("Escape")
            mpage.wait_for_timeout(300)
            check("360 JS 오류 없음", merrors, [])
            mctx.close()

            # ---------- 폴드 펼침(673px · 원장 기기) — 실제 손가락 탭 ----------
            fctx = browser.new_context(viewport={"width": 673, "height": 900}, is_mobile=True,
                                       has_touch=True, device_scale_factor=2)
            fpage = fctx.new_page()
            ferrors = []
            fpage.on("pageerror", lambda e: ferrors.append(str(e)))
            fpage.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            fpage.wait_for_selector("#btnPrint", timeout=15000)
            fpage.wait_for_timeout(600)
            ok1, hit1 = tap_center(fpage, "#confirmVitals")
            fpage.wait_for_timeout(500)
            check_true("폴드 — 실측 확인 버튼 탭 지점 확보", ok1, str(hit1))
            check("폴드 — 실측 확인", fpage.input_value('[data-k=temp]'), "39")
            ok2, hit2 = tap_center(fpage, "#ckLabLoad")
            fpage.wait_for_timeout(500)
            check_true("폴드 — 03 버튼 탭 지점 확보", ok2, str(hit2))
            check("폴드 — 03 버튼 탭 → 검사지 창", fpage.eval_on_selector("#labWrap", "el => el.hidden"), False)
            fpage.screenshot(path=os.path.join(SHOTS, "inline_fold_lab.png"))
            fpage.keyboard.press("Escape")
            fpage.wait_for_timeout(300)
            check("폴드 JS 오류 없음", ferrors, [])
            fctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    print("\n===== 결과 =====")
    print("통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
