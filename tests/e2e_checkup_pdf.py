#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 검사지 PDF(글자 PDF·스캔 PDF) E2E 검증.

실행: python3 tests/e2e_checkup_pdf.py [--no-ocr]
필요: playwright(python) + chromium, pymupdf, tests/assets/lab_text.pdf·lab_scan.pdf
     (없으면 tests/assets/make_lab_pdfs.py 로 만든다)
검사 항목
 1) 글자 PDF 업로드 → pdf.js 글자 추출 → 15개 항목 판정 → 04·05 반영
 2) 스캔 PDF 업로드 → 캔버스 렌더 + Tesseract OCR → 항목 판정 → 04·05 반영
 3) 인쇄물(PDF)에 '면허' 표시가 남지 않음
 4) 내려받은 편집기(로컬 파일, file://)에서도 PDF 인식이 도는지
"""
import json
import os
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import fitz
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8897
SHOTS = os.path.join(ROOT, "tests", "shots")
ASSETS = os.path.join(ROOT, "tests", "assets")
TEXT_PDF = os.path.join(ASSETS, "lab_text.pdf")
SCAN_PDF = os.path.join(ASSETS, "lab_scan.pdf")
LOCAL_HTML = "/workspace/downloads/위케어_건강검진결과서_편집기.html"
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []
DO_OCR = "--no-ocr" not in sys.argv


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


def ensure_assets():
    if os.path.exists(TEXT_PDF) and os.path.exists(SCAN_PDF):
        return True
    import subprocess
    return subprocess.call([sys.executable, os.path.join(ASSETS, "make_lab_pdfs.py")]) == 0


def table_rows(page):
    return page.evaluate("""() => {
        const rows = Array.from(document.querySelectorAll('#labWrapList table tr[data-li]'));
        return rows.map(tr => {
            const tds = tr.querySelectorAll('td');
            return {
                key: tds[1] ? tds[1].querySelector('b').textContent : '',
                value: tds[2] && tds[2].querySelector('input') ? tds[2].querySelector('input').value : '',
                unit: tds[3] ? tds[3].textContent.trim() : '',
                st: tds[5] ? tds[5].textContent.trim() : ''
            };
        });
    }""")


def by_key(rows, k):
    for r in rows:
        if r["key"] == k:
            return r
    return {}


def upload_and_wait(page, path, min_rows=3, timeout=60000):
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible", timeout=5000)
    page.set_input_files("#labFile", path)
    end = time.time() + timeout / 1000.0
    rows = []
    while time.time() < end:
        rows = table_rows(page)
        if len(rows) >= min_rows:
            break
        status = page.evaluate("() => (document.querySelector('#labStatus') || {}).textContent || ''")
        if "실패" in status or "찾지 못했" in status:
            break
        page.wait_for_timeout(400)
    return rows, page.evaluate("() => (document.querySelector('#labStatus') || {}).textContent || ''")


def run(playwright, mobile=False):
    browser = playwright.chromium.launch(args=["--no-sandbox"])
    errors = []
    ctx = browser.new_context(viewport={"width": 1440, "height": 950})
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
    page.wait_for_selector("#btnLabOcr", timeout=20000)

    # ---------- 화면 문구 ----------
    label = page.inner_text("#btnLabOcr")
    check_true("상단 버튼 — 사진·PDF 표기", "사진·PDF" in label, label)
    check("파일 선택 — PDF 허용", page.get_attribute("#labFile", "accept"), "image/*,.pdf,application/pdf")

    # ---------- 1) 글자 PDF ----------
    rows, status = upload_and_wait(page, TEXT_PDF, min_rows=10, timeout=120000)
    check("글자 PDF — 15개 항목", len(rows), 15)
    check("글자 PDF — ALT 142 높음", [by_key(rows, "ALT").get("value"), by_key(rows, "ALT").get("st")], ["142", "▲ 높음"])
    check("글자 PDF — ALP 320 높음", by_key(rows, "ALP").get("st"), "▲ 높음")
    check("글자 PDF — BUN 38 높음", by_key(rows, "BUN").get("st"), "▲ 높음")
    check("글자 PDF — SDMA 15 높음", by_key(rows, "SDMA").get("st"), "▲ 높음")
    check("글자 PDF — LIP 320 높음", by_key(rows, "LIP").get("st"), "▲ 높음")
    check("글자 PDF — CREA 1.2 정상", by_key(rows, "CREA").get("st"), "정상")
    check("글자 PDF — PLT 310 정상", [by_key(rows, "PLT").get("value"), by_key(rows, "PLT").get("st")], ["310", "정상"])
    check_true("글자 PDF — 상태 문구", "개 항목" in status, status)
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_pdf_text.png"))

    # 04·05 반영
    page.click("#labApply")
    page.wait_for_timeout(600)
    op = page.evaluate("() => (document.querySelector('[data-k=\"op\"]') || {}).innerText || ''")
    cp = page.evaluate("() => (document.querySelector('[data-k=\"check_points\"]') || {}).innerText || ''")
    check_true("글자 PDF — 04 요약 반영", op.startswith("혈액검사 요약: ALT 142 U/L (▲)"), op[:80])
    check_true("글자 PDF — 05 간 항목", "간 수치 상승 항목" in cp, cp[:80])
    check_true("글자 PDF — 05 신장 항목", "음수량과 배뇨 횟수" in cp, cp[:120])
    check_true("글자 PDF — 05 췌장(리파제) 항목", "구토·복통" in cp, cp[:160])
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_pdf_applied.png"))

    # ---------- 3) 인쇄물 — 면허번호 없음 ----------
    page.emulate_media(media="print")
    sign = page.evaluate("() => (document.querySelector('.sign') || {}).innerText || ''")
    check_true("서명란 — 면허번호 없음", "면허" not in sign, sign.replace("\n", " | "))
    check_true("서명란 — 담당 수의사만", "위케어동물의료센터 수의사" in sign, sign.replace("\n", " | "))
    pdf_bytes = page.pdf(format="A4", print_background=True)
    page.emulate_media(media="screen")
    tmp_pdf = os.path.join(SHOTS, "checkup_print_no_license.pdf")
    with open(tmp_pdf, "wb") as f:
        f.write(pdf_bytes)
    doc = fitz.open(tmp_pdf)
    printed = "\n".join(p.get_text() for p in doc)
    doc.close()
    check_true("인쇄 PDF — 면허 문구 없음", "면허" not in printed, printed[:120].replace("\n", " "))
    check_true("인쇄 PDF — 서명 줄 있음", "수의사" in printed, printed[:120].replace("\n", " "))

    # ---------- 2) 스캔 PDF ----------
    if DO_OCR:
        page.reload(wait_until="load")
        page.wait_for_selector("#btnLabOcr", timeout=20000)
        rows2, status2 = upload_and_wait(page, SCAN_PDF, min_rows=5, timeout=300000)
        check_true("스캔 PDF — 항목 5개 이상", len(rows2) >= 5, str([r["key"] for r in rows2]))
        keys2 = [r["key"] for r in rows2]
        check_true("스캔 PDF — ALT·BUN 인식", "ALT" in keys2 and "BUN" in keys2, str(keys2))
        check_true("스캔 PDF — ALT 높음", by_key(rows2, "ALT").get("st") == "▲ 높음", str(by_key(rows2, "ALT")))
        check_true("스캔 PDF — 스캔본 안내", "스캔본" in status2, status2)
        page.screenshot(path=os.path.join(SHOTS, "checkup_lab_pdf_scan.png"))
        page.click("#labApply")
        page.wait_for_timeout(600)
        op2 = page.evaluate("() => (document.querySelector('[data-k=\"op\"]') || {}).innerText || ''")
        check_true("스캔 PDF — 04 요약 반영", op2.startswith("혈액검사 요약:"), op2[:80])

    check("콘솔 오류 없음", [e for e in errors if "favicon" not in e.lower()], [])
    ctx.close()
    browser.close()


def run_local_file(playwright):
    """내려받은 편집기(로컬 파일)에서도 PDF 글자 추출이 도는지 — 엔진은 CDN, 파일은 PC 안"""
    browser = playwright.chromium.launch(args=["--no-sandbox", "--allow-file-access-from-files"])
    ctx = browser.new_context(viewport={"width": 1440, "height": 950})
    page = ctx.new_page()
    page.goto("file://" + LOCAL_HTML, wait_until="load")
    page.wait_for_selector("#btnLabOcr", timeout=20000)
    page.click("#btnLabOcr")
    page.set_input_files("#labFile", TEXT_PDF)
    end = time.time() + 120
    rows = []
    while time.time() < end:
        rows = table_rows(page)
        if len(rows) >= 10:
            break
        page.wait_for_timeout(400)
    check("로컬 파일 — 글자 PDF 15개 항목", len(rows), 15)
    check("로컬 파일 — ALT 높음", by_key(rows, "ALT").get("st"), "▲ 높음")
    ctx.close()
    browser.close()


def main():
    if not ensure_assets():
        print("테스트 PDF를 만들지 못했습니다")
        return 1
    httpd = start_server()
    try:
        with sync_playwright() as p:
            run(p)
            if os.path.exists(LOCAL_HTML):
                run_local_file(p)
            else:
                print("SKIP 로컬 파일 검사 — downloads 사본 없음")
    finally:
        httpd.shutdown()
    print("\nSUMMARY: %d pass / %d fail" % (len(passed), len(failed)))
    if failed:
        print("FAILED: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
