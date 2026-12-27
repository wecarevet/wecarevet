#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 모바일·폴드 A4 결과서 화면 폭 맞춤 + 저장 목록/보관함 패널 글자 잘림 검사 (20261227-4).

실행: python3 tests/e2e_checkup_docfit.py
Playwright Chromium + 로컬 http 서버.

확인 항목
 1) 360 / 390 / 673px — A4(210mm≈794px) 시트가 화면 폭에 맞춰 축소(body.doc-fit, #doc zoom)되어
    좌우 잘림·가로 스크롤 없이 한 화면에 들어온다. 1440px 은 원래대로 100%.
 2) 좁은 화면의 토글 버튼(#docFitBtn) — '100% 원본 보기' ↔ '화면에 맞추기', 100%는 실제 794px + 가로 스크롤.
 3) 인쇄/PDF(@media print)에서는 화면 맞춤 상태여도 언제나 실제 A4 100%(zoom 1 · 794px) — PDF 도 A4 크기.
 4) 화면 맞춤 상태에서도 혈액검사 47항목 표의 A4 조각 나눔이 PC(1440)와 같다(labPageGeom 좌표 되돌림).
 5) #tmpPanel · #arcPanel — 360/390/673/1440px 에서 글자 잘림·가로 넘침 0건.
"""
import json
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = "/workspace/work/wc"
PORT = 8971
BASE = "http://127.0.0.1:%d" % PORT

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start():
    s = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=ROOT))
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


GEOM = """() => {
  const d = document.getElementById('doc'), pg = document.querySelector('#doc .page');
  const dr = d.getBoundingClientRect(), pr = pg.getBoundingClientRect();
  const btn = document.getElementById('docFitBtn');
  const br = btn.getBoundingClientRect();
  return {
    vw: innerWidth, clientW: document.documentElement.clientWidth,
    docLeft: Math.round(dr.left), docRight: Math.round(dr.right), docW: Math.round(dr.width),
    pageW: Math.round(pr.width), pageLeft: Math.round(pr.left), pageRight: Math.round(pr.right),
    scrollW: document.documentElement.scrollWidth, docScrollW: d.scrollWidth, docClientW: d.clientWidth,
    bodyClass: document.body.className, zoom: parseFloat(getComputedStyle(d).zoom) || 1,
    btnHidden: btn.hidden, btnText: (btn.querySelector('.df-lbl') || {}).textContent || '',
    btnBox: [Math.round(br.width), Math.round(br.height)],
  };
}"""

SEED = """rows => new Promise((resolve, reject) => {
  const req = indexedDB.open('wecare-checkup-temp', 1);
  req.onsuccess = () => { const db = req.result; const tx = db.transaction('saves', 'readwrite');
    const st = tx.objectStore('saves'); rows.forEach(r => st.put(r));
    tx.oncomplete = () => { db.close(); resolve(true); }; };
  req.onerror = () => reject(req.error);
})"""

PANEL_PROBE = """(sel) => {
  const p = document.querySelector(sel);
  if (!p) return null;
  const pr = p.getBoundingClientRect();
  const cs = getComputedStyle(p);
  const innerRight = pr.right - parseFloat(cs.paddingRight || 0);
  const bad = [];
  p.querySelectorAll('*').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const st = getComputedStyle(el);
    const hasText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
    const overflow = el.scrollWidth > el.clientWidth + 1;
    const offRight = r.right > innerRight + 1;
    if ((hasText && (overflow || offRight)) || offRight) {
      bad.push({cls: String(el.className), txt: (el.textContent || '').trim().slice(0, 26),
                sw: el.scrollWidth, cw: el.clientWidth, right: Math.round(r.right), innerRight: Math.round(innerRight),
                ws: st.whiteSpace, to: st.textOverflow});
    }
  });
  return {left: Math.round(pr.left), right: Math.round(pr.right), sw: p.scrollWidth, cw: p.clientWidth,
          vw: innerWidth, n: bad.length, bad: bad.slice(0, 8)};
}"""

LAB_TEXT = r"""() => {
  const refs = window.__wcLab.refs();
  const vals = {BUN:29.2, CREA:1.2, SDMA:11, GLU:96, ALT:137, AST:32, ALP:118, GGT:4, TBIL:0.3, TP:6.4,
    ALB:3.1, GLOB:3.0, CA:9.8, PHOS:4.2, NA:152, K:4.4, CL:107, TCO2:21, TCHO:210, TG:88, CRP:3, LIP:42,
    AMY:640, FRU:280, T4:2.1, LAC:1.1, NH3:22, WBC:12.4, RBC:6.9, HGB:15.2, HCT:44, MCV:59, MCH:21.4,
    MCHC:37.3, RDW:16, RETIC:90.8, RETICPCT:0.8, NEU:8.2, LYM:2.4, MON:0.6, EOS:0.5, BASO:0.05, PLT:546, MPV:10.2,
    CCRP:2, FSAA:1.2, USG:1.028};
  const lines = ['VetConnect PLUS',
    'Patient: RUI   Owner: LEE SEHEE   Species: Canine   Breed: POMERANIAN   Sex: CM   Age: 7 years   Collected: 2026-12-14'];
  Object.keys(refs).forEach(k => {
    if (vals[k] === undefined) return;
    const r = refs[k];
    lines.push(k + ' ' + vals[k] + (r.u ? ' ' + r.u : '') + ' 참고 ' + r.dog[0] + ' - ' + r.dog[1]);
  });
  return lines.join('\n');
}"""


def main():
    httpd = start()
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 950})
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" else None)
            page.on("dialog", lambda d: d.accept())
            page.goto(BASE + "/checkup.html", wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_timeout(400)

            # ── 1) 1440 — 원래대로 100%, 토글 버튼 숨김 ──────────────────
            g = page.evaluate(GEOM)
            check("1440 — 화면 맞춤 클래스 없음", "doc-fit" in g["bodyClass"], False)
            check("1440 — A4 시트 794px", g["pageW"], 794)
            check("1440 — zoom 1", g["zoom"], 1)
            check("1440 — 토글 버튼 숨김", g["btnHidden"], True)

            # ── 2) 좁은 화면 — 화면 폭 맞춤 ─────────────────────────────
            for w, h in [(360, 780), (390, 844), (673, 900)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(450)
                g = page.evaluate(GEOM)
                check_true("%dpx — 화면 맞춤 모드" % w, "doc-fit" in g["bodyClass"].split() and g["zoom"] < 1, str(g))
                check_true("%dpx — A4 시트가 화면 안에 들어옴" % w,
                           g["pageLeft"] >= 0 and g["pageRight"] <= g["clientW"] and abs(g["pageRight"] - (g["clientW"] - g["pageLeft"])) <= 2,
                           str(g))
                check_true("%dpx — 문서 가로 스크롤 없음" % w,
                           g["scrollW"] <= g["clientW"] + 1 and g["docScrollW"] <= g["docClientW"] + 1, str(g))
                check_true("%dpx — 시트 폭이 화면 폭에 맞춰 축소" % w,
                           g["clientW"] - 40 <= g["pageW"] <= g["clientW"] - 8, str(g))
                check("%dpx — 토글 버튼 보임 · 상단 글자" % w,
                      [g["btnHidden"], g["btnText"], g["btnBox"][0] > 60], [False, "100% 원본 보기", True])

            # ── 3) 100% 원본 보기 ↔ 화면 맞춤 토글 (360) ─────────────────
            page.set_viewport_size({"width": 360, "height": 780})
            page.wait_for_timeout(400)
            page.click("#docFitBtn")
            page.wait_for_timeout(350)
            g = page.evaluate(GEOM)
            check("토글 → 100% 원본 — doc-fit 해제", "doc-fit" in g["bodyClass"].split(), False)
            check("토글 → 100% 원본 — A4 시트 794px", g["pageW"], 794)
            check("토글 → 100% 원본 — zoom 1", g["zoom"], 1)
            check_true("토글 → 100% 원본 — 문서 안에서 가로로 넘겨 봄", g["docScrollW"] > g["docClientW"] + 100, str(g))
            check("토글 → 100% 원본 — 버튼 글자", g["btnText"], "화면에 맞추기")
            page.click("#docFitBtn")
            page.wait_for_timeout(350)
            g = page.evaluate(GEOM)
            check_true("다시 토글 → 화면 맞춤", "doc-fit" in g["bodyClass"].split() and g["pageRight"] <= g["clientW"], str(g))
            check("다시 토글 → 버튼 글자", g["btnText"], "100% 원본 보기")

            # ── 4) 인쇄/PDF 는 언제나 실제 A4 100% ───────────────────────
            # PDF 는 print 미디어를 자동으로 쓴다 — 화면 맞춤 상태에서 바로 찍어 본다
            pdf_fit = page.pdf(format="A4", print_background=True)
            try:
                import fitz
                doc = fitz.open(stream=pdf_fit, filetype="pdf")
                w_pt, h_pt = doc[0].rect.width, doc[0].rect.height
                doc.close()
                check_true("PDF — 화면 맞춤 상태에서도 A4 크기(595×842pt)",
                           abs(w_pt - 595.3) <= 2 and abs(h_pt - 841.9) <= 2, "%s×%s" % (w_pt, h_pt))
            except ImportError:
                print("  (pymupdf 없음 — PDF 크기 검사 생략)")

            # ── 5) 화면 맞춤 상태에서도 혈액검사 47항목 조각 나눔 = PC ───
            # PC(1440)에서 기준 조각 수를 먼저 잰다
            page.set_viewport_size({"width": 1440, "height": 950})
            page.wait_for_timeout(450)
            page.fill('[data-k="pt_name"]', "합성환자")
            page.fill('[data-k="pt_date"]', "2026. 12. 14.")
            page.wait_for_timeout(300)
            text = page.evaluate(LAB_TEXT)
            page.click("#btnLabOcr")
            page.wait_for_selector("#labWrap", state="visible")
            page.evaluate("t => window.__wcLab.render(t)", text)
            page.wait_for_timeout(400)
            page.click("#labApply")
            page.wait_for_timeout(2000)
            pc_chunks = page.evaluate("() => window.__wcLab.chunks()")
            pc_rows = page.evaluate("() => window.__wcLab.rows().length")
            check("검사 47항목 입력", pc_rows, 47)
            check_true("PC — 표가 여러 A4 조각으로 나뉨", len(pc_chunks) >= 2 and sum(pc_chunks) == 47, str(pc_chunks))
            pdf_pc = page.pdf(format="A4", print_background=True)

            page.set_viewport_size({"width": 360, "height": 780})
            page.wait_for_timeout(700)
            g = page.evaluate(GEOM)
            check_true("검사 표가 있는 상태 360 — 화면 맞춤 유지", "doc-fit" in g["bodyClass"].split() and g["zoom"] < 1, str(g))
            zoom_chunks = page.evaluate("() => window.__wcLab.chunks()")
            check_true("360 화면 맞춤 — 47항목 표 조각 합계 47(여러 조각)",
                       len(zoom_chunks) >= 2 and sum(zoom_chunks) == 47, str(zoom_chunks))
            over = page.evaluate("""() => Array.from(document.querySelectorAll('.flowpage .vbody'))
                .filter(b => b.scrollHeight > b.clientHeight + 2).length""")
            check("360 화면 맞춤 — 페이지 넘침 0", over, 0)

            # 화면 맞춤 상태에서 PDF — A4 100% 로 찍히고 47항목 모두 들어감(PC PDF 와 같은 쪽 수)
            pdf_360 = page.pdf(format="A4", print_background=True)
            try:
                import fitz
                keys = ['BUN', 'CREA', 'SDMA', 'GLU', 'ALT', 'AST', 'ALP', 'GGT', 'TBIL', 'TP', 'ALB', 'GLOB', 'CA',
                        'PHOS', 'NA', 'K', 'CL', 'TCO2', 'TCHO', 'TG', 'CRP', 'LIP', 'AMY', 'FRU', 'T4', 'LAC',
                        'NH3', 'WBC', 'RBC', 'HGB', 'HCT', 'MCV', 'MCH', 'MCHC', 'RDW', 'RETIC', 'NEU', 'LYM',
                        'MON', 'EOS', 'BASO', 'PLT', 'MPV', 'CCRP', 'FSAA', 'USG']
                res = []
                for bts in (pdf_pc, pdf_360):
                    d = fitz.open(stream=bts, filetype='pdf')
                    j = "\n".join(d[i].get_text() for i in range(d.page_count))
                    miss = [k for k in keys if k not in j]
                    res.append((d.page_count, miss, d[0].rect.width, d[0].rect.height))
                    d.close()
                check("PC PDF — 47항목 모두 인쇄", res[0][1], [])
                check("360 화면 맞춤 PDF — 47항목 모두 인쇄(유실 0)", res[1][1], [])
                check("360 화면 맞춤 PDF — PC 와 같은 쪽 수 · A4 크기",
                      [res[1][0], round(res[1][2]), round(res[1][3])],
                      [res[0][0], round(res[0][2]), round(res[0][3])])
            except ImportError:
                print("  (pymupdf 없음 — PDF 검사 생략)")

            # ── 6) #tmpPanel · #arcPanel 글자 잘림·가로 넘침 0건 ──────────
            T = int(time.time() * 1000)
            rows = [
                {"id": "docfit-1", "name": "합성환자 매우 긴 이름 테스트용", "age": "3살", "dateKey": "2026-12-20", "at": T - 1000,
                 "payload": {"v": 2, "name": "합성환자 매우 긴 이름 테스트용", "dateKey": "2026-12-20",
                             "fields": {"pt_name": "합성환자 매우 긴 이름 테스트용", "pt_chart": "10001",
                                        "pt_date": "2026-12-20", "wt": "4.0"}, "photos": []}},
                {"id": "docfit-auto", "auto": True, "name": "자동백업환자", "age": "5살", "dateKey": "2026-12-19", "at": T - 3000,
                 "payload": {"v": 2, "name": "자동백업환자", "dateKey": "2026-12-19",
                             "fields": {"pt_name": "자동백업환자", "pt_chart": "20002",
                                        "pt_date": "2026-12-19", "wt": "5.0"}, "photos": []}},
            ]
            page.evaluate(SEED, rows)
            page.evaluate("""(row) => localStorage.setItem('wecare-checkup-editor-archive-v1', JSON.stringify([row]))""",
                          {"id": "docfit-arc", "name": "보관함 매우 긴 이름 테스트용 환자", "dateKey": "2026-12-18", "at": T - 5000,
                           "payload": {"v": 2, "name": "보관함 매우 긴 이름 테스트용 환자", "dateKey": "2026-12-18",
                                       "fields": {"pt_name": "보관함 매우 긴 이름 테스트용 환자", "pt_chart": "30003",
                                                  "pt_date": "2026-12-18", "wt": "6.0"}, "photos": []}})
            page.reload(wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_timeout(700)
            for w, h in [(360, 780), (390, 844), (673, 900), (1440, 950)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(400)
                if page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(120)
                page.evaluate("""() => { const b = document.querySelector('#btnTempList');
                    if (b && b.offsetParent) b.click(); else document.querySelector('.tb-mi[data-cmd="btnTempList"]').click(); }""")
                page.wait_for_selector("#tmpPanel.open")
                page.wait_for_selector("#tmpList .arc-row", timeout=8000)
                if page.is_visible("#tmpAutoSum"):
                    page.click("#tmpAutoSum")
                    page.wait_for_timeout(200)
                page.wait_for_timeout(150)
                r = page.evaluate(PANEL_PROBE, "#tmpPanel")
                check_true("%dpx #tmpPanel — 화면 안" % w, r["left"] >= 0 and r["right"] <= r["vw"] + 1, str(r))
                check_true("%dpx #tmpPanel — 가로 넘침 0" % w, r["sw"] <= r["cw"] + 1, str(r))
                check("%dpx #tmpPanel — 글자 잘림 0건" % w, r["n"], 0)
                page.keyboard.press("Escape")
                page.wait_for_timeout(150)

                page.click("#btnMore")
                page.wait_for_timeout(200)
                page.click("#btnArchive")
                page.wait_for_timeout(350)
                page.evaluate("""() => { const m = document.getElementById('morePanel');
                    if (m) m.classList.remove('open'); document.getElementById('btnMore').setAttribute('aria-expanded', 'false'); }""")
                page.wait_for_timeout(200)
                r = page.evaluate(PANEL_PROBE, "#arcPanel")
                check_true("%dpx #arcPanel — 화면 안" % w, r["left"] >= 0 and r["right"] <= r["vw"] + 1, str(r))
                check_true("%dpx #arcPanel — 가로 넘침 0" % w, r["sw"] <= r["cw"] + 1, str(r))
                check("%dpx #arcPanel — 글자 잘림 0건" % w, r["n"], 0)
                ws = page.evaluate("""() => { const el = document.querySelector('#arcPanel .arc-row .n');
                    return el ? getComputedStyle(el).whiteSpace : 'none'; }""")
                check("%dpx #arcPanel — 이름 줄 줄바꿈(nowrap 아님)" % w, ws, "normal")
                page.evaluate("() => document.getElementById('arcClose').click()")
                page.wait_for_timeout(150)

            # ── 7) 인쇄 매체(@media print) — 별도 페이지에서 확인 ─────────
            # (페이지 하나에서 print 매체를 흉내 내면 Playwright 가 그 뒤 pdf() 레이아웃을 꼬이게 한다)
            pc2 = ctx.new_page()
            pc2.goto(BASE + "/checkup.html", wait_until="load")
            pc2.wait_for_selector("#btnPrint", timeout=20000)
            pc2.set_viewport_size({"width": 360, "height": 780})
            pc2.wait_for_timeout(500)
            g = pc2.evaluate(GEOM)
            check_true("인쇄 확인용 — 360 화면 맞춤", "doc-fit" in g["bodyClass"].split() and g["zoom"] < 1, str(g))
            pc2.emulate_media(media="print")
            pc2.wait_for_timeout(250)
            g = pc2.evaluate(GEOM)
            check("인쇄 매체 — zoom 1 로 돌아감", g["zoom"], 1)
            check("인쇄 매체 — A4 시트 794px", g["pageW"], 794)
            check("인쇄 매체 — 토글 버튼 숨김", g["btnHidden"] or g["btnBox"][0] == 0, True)
            pc2.emulate_media(media="screen")
            pc2.wait_for_timeout(300)
            g = pc2.evaluate(GEOM)
            check_true("화면으로 돌아오면 다시 화면 맞춤", "doc-fit" in g["bodyClass"].split() and g["zoom"] < 1, str(g))
            pc2.close()

            check("콘솔·페이지 오류 없음", errors[:3], [])
            browser.close()
    finally:
        httpd.shutdown()

    print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
