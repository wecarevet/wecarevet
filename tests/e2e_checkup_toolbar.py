#!/usr/bin/env python3
"""상단 툴바 정리 검증 — 1440/1280/673/360px 에서 툴바가 한 줄(≈52~56px)이고 본문이 가려지지 않는지"""
import os, sys, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8911
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)
passed, failed = [], []

def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + str(got) + ("" if ok else " (want " + str(want) + ")"))

def start():
    h = partial(SimpleHTTPRequestHandler, directory=ROOT)
    s = ThreadingHTTPServer(("127.0.0.1", PORT), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s

def main():
    httpd = start()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(args=["--no-sandbox"])
            for w, h in [(1440, 980), (1280, 900), (673, 900), (360, 780)]:
                ctx = b.new_context(viewport={"width": w, "height": h})
                pg = ctx.new_page()
                errs = []
                pg.on("pageerror", lambda e: errs.append(str(e)))
                pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
                pg.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
                pg.wait_for_selector("#btnPrint", timeout=20000)
                pg.wait_for_timeout(500)
                info = pg.evaluate("""() => {
                    const tb = document.getElementById('toolbar');
                    const tbR = tb.getBoundingClientRect();
                    const doc = document.querySelector('.hintbar') || document.querySelector('.page');
                    const dR = doc.getBoundingClientRect();
                    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
                    const btns = Array.from(tb.querySelectorAll('.tb-btn')).filter(vis).map(e => e.id);
                    return {h: Math.round(tbR.height), top: Math.round(tbR.top), bottom: Math.round(tbR.bottom),
                            docTop: Math.round(dR.top), vw: innerWidth,
                            scrollW: document.documentElement.scrollWidth,
                            btns, actionsRight: Math.round(document.querySelector('.tb-actions').getBoundingClientRect().right),
                            statusRight: Math.round(document.getElementById('tbStatus').getBoundingClientRect().right),
                            statusLeft: Math.round(document.getElementById('tbStatus').getBoundingClientRect().left)};
                }""")
                print(w, info)
                check("%dpx — 툴바 한 줄 높이 48~60" % w, 48 <= info["h"] <= 60, True)
                check("%dpx — 본문이 툴바 아래에서 시작" % w, info["docTop"] >= info["bottom"] - 1, True)
                # A4 문서(210mm)는 673px 이하에서 원래 화면보다 넓다 — 여기서는 툴바가 넘치지 않는지 본다
                check("%dpx — 툴바가 화면 밖으로 넘치지 않음" % w,
                      info["actionsRight"] <= info["vw"] + 1 and info["statusRight"] <= info["vw"] + 1, True)
                check("%dpx — 툴바 버튼 3~7개" % w, 3 <= len(info["btns"]) <= 7, True)
                check("%dpx — 콘솔 오류 없음" % w, errs[:2], [])
                # ☁️ 배지 → 클라우드 연결 설정 (예전 툴바 아래 배너를 대신)
                if w >= 673:
                    check("%dpx — ☁️ 배지 보임" % w, pg.is_visible("#syncCloudBtn"), True)
                    pg.click("#syncCloudBtn")
                    pg.wait_for_timeout(300)
                    check("%dpx — ☁️ 배지 → 클라우드 설정" % w, pg.is_visible("#cloudWrap"), True)
                    pg.keyboard.press("Escape")
                    pg.wait_for_timeout(200)
                # 도구 메뉴 열고 닫기
                if w >= 673:
                    pg.click("#btnMore")
                    pg.wait_for_timeout(250)
                    check("%dpx — 도구 메뉴 열림" % w, pg.is_visible("#morePanel"), True)
                    check("%dpx — 메뉴 안 보조 버튼 보임" % w, pg.is_visible("#btnExample"), True)
                    pg.screenshot(path=os.path.join(SHOTS, "checkup_toolbar_%d.png" % w))
                    pg.click("#btnExample")
                    pg.wait_for_timeout(300)
                    check("%dpx — 항목 고르면 메뉴 닫힘" % w, pg.is_visible("#morePanel"), False)
                    check("%dpx — 예시 불러오기 동작(이름 채워짐)" % w, pg.input_value('[data-k="pt_name"]') != "", True)
                    pg.click("#btnMore")
                    pg.wait_for_timeout(200)
                    check("%dpx — 보관함 메뉴에서 열기" % w, (pg.click("#btnArchive"), pg.wait_for_timeout(400), pg.is_visible("#arcList"))[2], True)
                    pg.keyboard.press("Escape")
                else:
                    pg.screenshot(path=os.path.join(SHOTS, "checkup_toolbar_%d.png" % w))
                    # 폰 폭 — 툴바에서 빠진 버튼은 ▾ 도구 메뉴가 부른다
                    pg.click("#btnMore")
                    pg.wait_for_timeout(250)
                    check("%dpx — 좁은 화면용 메뉴 항목 보임" % w,
                          pg.is_visible('.tb-mi[data-cmd="btnTempSave"]') and pg.is_visible('.tb-mi[data-cmd="btnAddPhoto"]'), True)
                    pg.click('.tb-mi[data-cmd="btnTempList"]')
                    pg.wait_for_timeout(400)
                    check("%dpx — 메뉴에서 임시저장 목록 열림" % w, pg.is_visible("#tmpPanel"), True)
                    pg.screenshot(path=os.path.join(SHOTS, "checkup_toolbar_%d_menu.png" % w))
                    pg.keyboard.press("Escape")
                ctx.close()
            b.close()
    finally:
        httpd.shutdown()
    print("\n통과 %d · 실패 %d" % (len(passed), len(failed)))
    if failed: print("실패: " + ", ".join(failed))
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main())
