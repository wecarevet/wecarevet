#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 05 옛 자동 5줄 자동 정리 · 플러스벳 검사지 날짜 반영 E2E (20261214-7)

실행: python3 tests/e2e_checkup_legacy_cp.py
필요: playwright(python) + chromium

근거 캡처
 · attachments/2026-12-14/115346-4328d2e5… — 보호자가 집에서 체크해야 될 부분에 옛 5줄이 그대로
 · attachments/2026-12-14/115348-be46cd80… — 플러스벳 「진단 검사 결과」
   (`2026.12.08 12:15 | Biochemical Analysis … | Catalyst One`)

검사 항목
 A) 옛 자동저장본(\\n·<br>·<div> 어느 모양이든)에 남은 5줄은 페이지를 열면 사라지고,
    원장님이 직접 쓴 다른 줄은 남으며, localStorage 자동저장본도 곧바로 정리된다
 B) 옛 5줄만 있던 저장본은 05 칸이 빈 칸이 된다 (빈 칸이면 인쇄에 아무것도 남지 않는다)
 C) 옛 줄이 없는 저장본은 건드리지 않는다 (불필요한 덮어쓰기 없음)
 D) 보관함(📁)에서 옛 저장본을 불러와도 5줄이 지워진다
 E) 💾 파일로 받아 둔 옛 JSON을 📂 파일 불러오기로 열어도 5줄이 지워진다
 F) 플러스벳 검사지(환자 표가 20줄을 넘어도) 날짜 2026. 12. 08. 를 읽어 검진일에 넣는다
    — 비어 있거나 오늘로 채워진 칸은 바꾸고, 다른 날을 직접 적어 둔 칸은 '빈 칸만' 모드에서 그대로 둔다
"""
import json
import os
import sys
import threading
from datetime import date
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8907
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)
KEY = "wecare-checkup-editor-v1"
ARCHIVE_KEY = "wecare-checkup-editor-archive-v1"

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
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


LEGACY = [
    "구토·설사 여부와 음수량 관찰, 전해질 재검사",
    "음수량과 배뇨 횟수 관찰, 2~4주 후 신장 수치 재검사",
    "간 수치 상승 항목 — 2~4주 후 재검사, 처방약·식이 변화 확인",
    "잇몸·결막 색과 활력 관찰, 빈혈 진행 여부 재검사",
    "멍·출혈 여부 관찰, 필요 시 혈소판 재검사",
]
USER_LINE = "수면 중 호흡수(분당 30회 미만) 체크"

# 플러스벳 「진단 검사 결과」 실제 캡처(115348) — PDF 글자 추출처럼 칸마다 줄이 갈라진 모양
PLUSVET_SPLIT = "\n".join([
    "진단 검사 결과", "위케어 동물 의료센터",
    "경기 고양시 일산동구 위시티4로 46", "031-994-6346",
    "보호자 성함", "최미옥", "동물명", "곰순이",
    "동물 등록 번호", "92", "축종/품종", "개/말티즈",
    "연락처", "010-5275-6114", "나이", "11Y 8M",
    "주소", "경기 고양시 일산동구 위시티4로 46", "성별", "중성화 암컷",
    "2026.12.08 12:15 Biochemical Analysis (Biochemical Analysis) Catalyst One",
    "SDMA 11 µg/dL 0-14",
    "2026.12.08 12:14 Serum Analysis (Serum Analysis) PT10V",
    "Cl 107 mEq/L 107-122",
    "K 3.8 mEq/L 3.2-5.5",
    "Na 151 mEq/L 138-158",
])


def payload(cp_html, name="곰순이", pk=None):
    """옛 판이 저장해 둔 자동저장본 모양 (d:1 → 칩 기본값 마이그레이션 없음)"""
    return {
        "v": 2, "app": "wecare-checkup-editor", "savedAt": "2026-12-14T09:00:00.000Z",
        "name": name, "dateRaw": "2026. 12. 08.", "dateKey": "2026-12-08",
        "fields": {"pt_name": name, "pt_date": "2026. 12. 08.", "check_points": cp_html},
        "photoVisible": True, "labs": [], "d": 1, "pd": [], "pk": pk,
    }


def cp_of(page):
    return page.evaluate("() => document.querySelector('[data-k=\"check_points\"]').innerText")


def cp_html_of(page):
    return page.evaluate("() => document.querySelector('[data-k=\"check_points\"]').innerHTML")


def stored_cp(page):
    return page.evaluate("k => { try { const d = JSON.parse(localStorage.getItem(k) || 'null'); "
                         "return d && d.fields ? (d.fields.check_points === undefined ? null : d.fields.check_points) : undefined; } "
                         "catch (e) { return 'parse-error'; } }", KEY)


def seed(page, data=None, raw=None):
    """localStorage 자동저장본을 옛 모양으로 바꾼 뒤 페이지를 다시 연다"""
    page.evaluate("""([k, v]) => { localStorage.setItem(k, v); }""",
                  [KEY, raw if raw is not None else json.dumps(data, ensure_ascii=False)])
    page.reload(wait_until="load")
    page.wait_for_selector("#btnPrint", timeout=20000)
    # 새 문서는 빈 상태로 열리고 이전 자동저장본은 임시저장 목록에 보관된다.
    page.wait_for_function("k=>!localStorage.getItem(k)",arg=KEY,timeout=5000)
    assert not cp_of(page).strip()
    page.click("#btnTempList")
    # 기기 자동저장은 실제 임시저장과 분리된 접힌 영역에 있다 — 펼쳐 놓고 불러온다.
    page.wait_for_selector("#tmpAutoBox:not([hidden])", timeout=8000)
    if not page.eval_on_selector("#tmpAutoBox", "el => el.open"):
        page.click("#tmpAutoSum")
    page.locator("#tmpAutoBox[open] [data-tmp^='auto-'] [data-act=load]").first.click()
    page.wait_for_timeout(250)


def run(p):
    browser = p.chromium.launch(args=["--no-sandbox"])
    errors = []
    ctx = browser.new_context(viewport={"width": 1440, "height": 980})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" else None)
    page.on("dialog", lambda d: d.accept())
    page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
    page.wait_for_selector("#btnPrint", timeout=20000)

    # ================= A) 옛 자동저장본 — \\n =================
    seed(page, payload("\n".join(LEGACY)))
    check_true("A1 화면 — 5줄이 사라짐", "구토·설사" not in cp_of(page) and "혈소판" not in cp_of(page), cp_of(page))
    check("A1 화면 — 빈 칸", cp_of(page).strip(), "")
    check("A1 저장본 — 5줄 없음", any(x in str(stored_cp(page)) for x in LEGACY), False)

    # ================= A) 쓴 줄은 남긴다 (<br> 모양) =================
    seed(page, payload(USER_LINE + "<br>" + LEGACY[0] + "<br>" + LEGACY[3] + "<br>식욕 변화 관찰"))
    check("A2 화면 — 쓴 줄만 남음", cp_of(page).strip().split("\n"), [USER_LINE, "식욕 변화 관찰"])
    check("A2 저장본 — 옛 줄 없음", [x for x in LEGACY if x in str(stored_cp(page))], [])
    check_true("A2 저장본 — 쓴 줄은 남음", USER_LINE in str(stored_cp(page)) and "식욕 변화 관찰" in str(stored_cp(page)))

    # ================= A) <div> 모양 (크롬 plaintext-only) =================
    div_html = "".join("<div>%s</div>" % x for x in [LEGACY[1], "<br>", "보호자님이 직접 쓴 줄", LEGACY[4]])
    seed(page, payload(div_html))
    check("A3 화면 — 쓴 줄만 남음", cp_of(page).strip(), "보호자님이 직접 쓴 줄")
    check("A3 저장본 — 옛 줄 없음", [x for x in LEGACY if x in str(stored_cp(page))], [])

    # ================= A) 5줄이 한 줄에 붙은 경우 =================
    seed(page, payload(LEGACY[0] + " " + LEGACY[1]))
    check("A4 화면 — 붙은 줄도 지움", cp_of(page).strip(), "")

    # ================= B) 05 칸이 비면 인쇄에도 빈 자리만 =================
    page.screenshot(path=os.path.join(SHOTS, "checkup_legacy_cp_cleared.png"))
    check_true("B 인쇄 — 05 칸에 옛 글 없음",
               page.evaluate("() => !/구토·설사|혈소판 재검사/.test(document.body.innerText)"))

    # ================= C) 옛 줄이 없으면 저장본을 건드리지 않는다 =================
    clean_raw = json.dumps(payload(USER_LINE), ensure_ascii=False)
    seed(page, raw=clean_raw)
    check("C 화면 — 그대로", cp_of(page).strip(), USER_LINE)
    check("C 복원한 체크사항 원문 유지", stored_cp(page), USER_LINE)

    # ================= D) 보관함에서 불러오기 =================
    rec = {"id": "a1", "name": "곰순이", "dateRaw": "2026. 12. 08.", "dateKey": "2026-12-08",
           "at": 1765670400000, "payload": payload("\n".join(LEGACY + [USER_LINE]))}
    page.evaluate("([k, v]) => localStorage.setItem(k, v)", [ARCHIVE_KEY, json.dumps([rec], ensure_ascii=False)])
    page.evaluate("() => localStorage.removeItem('%s')" % KEY)
    page.reload(wait_until="load")
    page.wait_for_selector("#btnPrint", timeout=20000)
    page.click("#btnMore")                 # 보관함은 ▾ 도구 메뉴 안에 있다
    page.wait_for_timeout(200)
    page.click("#btnArchive")
    page.wait_for_selector("#arcList .arc-row", timeout=5000)
    page.click("#arcList .arc-row [data-act='load']")
    page.wait_for_timeout(800)
    check("D 보관함 — 불러오면 옛 줄 사라짐", cp_of(page).strip(), USER_LINE)
    check("D 보관함 — 저장본에도 없음", [x for x in LEGACY if x in str(stored_cp(page))], [])

    # ================= E) 💾 파일 불러오기 =================
    fpath = os.path.join(ROOT, "tests", "_tmp_legacy_checkup.json")
    with open(fpath, "w", encoding="utf-8") as f:
        json.dump(payload("<br>".join(LEGACY) + "<br>" + USER_LINE, name="보리"), f, ensure_ascii=False)
    try:
        page.set_input_files("#jsonInput", fpath)
        page.wait_for_timeout(1200)
        check("E 파일 — 불러오면 옛 줄 사라짐", cp_of(page).strip(), USER_LINE)
        check("E 파일 — 저장본에도 없음", [x for x in LEGACY if x in str(stored_cp(page))], [])
    finally:
        if os.path.exists(fpath):
            os.remove(fpath)

    # ================= F) 플러스벳 검사지 날짜 =================
    page.evaluate("() => { localStorage.clear(); sessionStorage.clear(); }")
    page.reload(wait_until="load")
    page.wait_for_selector("#btnLabOcr", timeout=20000)
    page.wait_for_timeout(400)
    check("F 시작 — 검진일 빈 칸", page.input_value('[data-k="pt_date"]'), "")

    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.evaluate("t => window.__wcLab.render(t)", PLUSVET_SPLIT)
    page.wait_for_timeout(600)
    meta = page.evaluate("() => window.__wcLab.meta()")
    check("F 파서 — 날짜", meta["date"], "2026. 12. 08.")
    check("F 파서 — 날짜키", meta["dateKey"], "2026-12-08")
    check("F 파서 — 동물명", meta["patient"], "곰순이")
    check("F 파서 — 보호자", meta["guardian"], "최미옥")
    check("F 파서 — 나이", meta["age"], "11세 8개월")
    check_true("F 모달 배지 — 날짜 보임", "2026. 12. 08." in page.inner_text("#labPatTxt"), page.inner_text("#labPatTxt"))
    check("F 모달 — 빈 칸만 기본", page.is_visible("#labPatMode"), False)
    page.screenshot(path=os.path.join(SHOTS, "checkup_legacy_cp_lab_date.png"))

    page.click("#labApply")
    page.wait_for_timeout(1200)
    check("F 빈 칸 → 검사지 날짜", page.input_value('[data-k="pt_date"]'), "2026. 12. 08.")
    check("F 환자명도 채움", page.input_value('[data-k="pt_name"]'), "곰순이")
    check("F 05 칸은 그대로 비어 있음", cp_of(page).strip(), "")

    # 오늘 날짜로 채워져 있던 칸 → 검사지 날짜로
    today = date.today()
    today_txt = "%d. %02d. %02d." % (today.year, today.month, today.day)
    page.fill('[data-k="pt_date"]', today_txt)
    page.wait_for_timeout(200)
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.evaluate("t => window.__wcLab.render(t)", PLUSVET_SPLIT)
    page.wait_for_timeout(500)
    check("F 오늘 날짜 — 덮어쓰기 안내 없음", page.is_visible("#labPatMode"), False)
    page.click("#labApply")
    page.wait_for_timeout(1200)
    check("F 오늘 날짜 → 검사지 날짜", page.input_value('[data-k="pt_date"]'), "2026. 12. 08.")

    # 다른 날을 직접 적어 둔 칸 → '빈 칸만' 모드에서는 그대로
    page.fill('[data-k="pt_date"]', "2026. 11. 30.")
    page.wait_for_timeout(200)
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.evaluate("t => window.__wcLab.render(t)", PLUSVET_SPLIT)
    page.wait_for_timeout(500)
    check_true("F 직접 적은 날 — 덮어쓰기 버튼 보임", page.is_visible("#labPatMode"))
    page.click("#labApply")
    page.wait_for_timeout(1200)
    check("F 직접 적은 날 — 빈 칸만 모드에서 유지", page.input_value('[data-k="pt_date"]'), "2026. 11. 30.")

    # 덮어쓰기 모드면 검사지 날짜로
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.evaluate("t => window.__wcLab.render(t)", PLUSVET_SPLIT)
    page.wait_for_timeout(400)
    page.click("#labPatMode")
    page.wait_for_timeout(150)
    page.click("#labApply")
    page.wait_for_timeout(1200)
    check("F 덮어쓰기 모드 → 검사지 날짜", page.input_value('[data-k="pt_date"]'), "2026. 12. 08.")

    # ================= 콘솔 오류 =================
    check("콘솔 오류 없음", errors[:3], [])
    browser.close()


def main():
    httpd = start_server()
    try:
        with sync_playwright() as p:
            run(p)
    finally:
        httpd.shutdown()
    print("\n통과 %d · 실패 %d" % (len(passed), len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
