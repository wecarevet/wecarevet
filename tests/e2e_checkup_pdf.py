#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 검사지 PDF(글자 PDF·스캔 PDF) E2E 검증.

실행: python3 tests/e2e_checkup_pdf.py [--no-ocr]
필요: playwright(python) + chromium, pymupdf, tests/assets/lab_text.pdf·lab_scan.pdf
     (없으면 tests/assets/make_lab_pdfs.py 로 만든다)
검사 항목
 1) 글자 PDF 업로드 → pdf.js 글자 추출 → 15개 항목 판정 → 환자 기본정보(이름·품종·성별·나이·검사일)까지 함께 채움 → 04·05 반영
 2) 스캔 PDF 업로드 → 캔버스 렌더 + Tesseract OCR → 항목 판정 → 04·05 반영
 3) 인쇄물(PDF)에 '면허' 표시가 남지 않음
 3b) 발행일 자동 — 인쇄/PDF 저장 직전(beforeprint·🖨 인쇄 버튼)에 발행일이 오늘 날짜(KST)로
     바뀌고 자동저장에 반영되며 인쇄 PDF에도 오늘 발행일이 찍힌다
 3c) 빈 종합 소견 숨김 — 종합 소견 글(data-k="op")이 비어 있으면 인쇄/PDF에서 04 종합 소견 머리말·빈 칸을
     숨기고(편집 화면 입력 칸은 그대로) 혈액검사 표·사진·설명이 남아 있으면 그대로 출력 ·
     글·표·안내문·사진·설명이 모두 비면 04 자체를 인쇄에서 뺀다 · 글이 있으면 정상 출력
 3d) 인쇄/PDF 기본 파일명 — 환자 이름을 넣고 beforeprint(또는 🖨 인쇄 버튼) 때 document.title 이
     '{애기이름} 위케어건강검진보고서' 로 바뀌고(금지 문자 제거 · 빈 이름이면 '위케어건강검진보고서'),
     afterprint(또는 안전 타이머) 뒤에는 원래 <title> 로 복구된다 · JSON 저장 파일명에도 이름이 들어간다
 4) 내려받은 편집기(로컬 파일, file://)에서도 PDF 인식이 도는지
 5) 이미 입력된 칸이 있으면 검사지 값 대신 빈 칸만 채우고, '덮어쓰기'를 고르면 바뀐다
"""
import json
import os
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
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


def doc_rows(page):
    """04 종합소견 아래에 들어간 혈액검사 표"""
    return page.evaluate("""() => {
        return Array.from(document.querySelectorAll('#labDocTable tr[data-labdoc-key]')).map(tr => {
            const tds = tr.querySelectorAll('td');
            return {
                key: tds[0] ? tds[0].querySelector('b').textContent : '',
                value: tds[1] ? tds[1].textContent.trim() : '',
                unit: tds[2] ? tds[2].textContent.trim() : '',
                ref: tds[3] ? tds[3].textContent.trim() : '',
                st: tds[4] ? tds[4].textContent.trim() : ''
            };
        });
    }""")


def by_key(rows, k):
    for r in rows:
        if r["key"] == k:
            return r
    return {}


def patient_fields(page):
    return page.evaluate("""() => {
        const out = {};
        ['pt_name','pt_breed','pt_sex','pt_age','pt_date'].forEach(k => {
            const el = document.querySelector('[data-k="' + k + '"]');
            out[k] = el ? el.value : null;
        });
        return out;
    }""")


LAB_TEXT = ("IDEXX VetConnect PLUS\n"
            "Patient: RUI        Owner: LEE SEHEE        Species: Canine\n"
            "Breed: POMERANIAN    Sex: CM    Age: 7 years    Collected: 2026-12-14\n"
            "ALT (GPT) 142 U/L 10 - 125\nBUN 38 mg/dL 7 - 27")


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

    # ---------- 환자 기본정보 함께 읽기 ----------
    check("환자정보 — 배지 보임", page.is_visible("#labPat"), True)
    check("환자정보 — 배지 내용(이름·보호자·종/품종·성별·나이·검사일)", page.inner_text("#labPatTxt"),
          "RUI · 보호자 LEE SEHEE · 개/Pomeranian · CM · 7세 · 2026. 12. 14.")
    check("환자정보 — 종 선택이 검사지 기준(개)으로", page.eval_on_selector("#labSpecies", "e => e.value"), "dog")
    check("환자정보 — 체크되어 있음", page.is_checked("#labPatChk"), True)
    check("환자정보 — 겹치는 칸 없음", page.inner_text("#labPatNote"), "")
    check("환자정보 — 넣기 전에는 비어 있음", patient_fields(page)["pt_name"], "")
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_pdf_text.png"))

    # 04·05 반영
    page.click("#labApply")
    page.wait_for_timeout(600)
    op = page.evaluate("() => (document.querySelector('[data-k=\"op\"]') || {}).innerText || ''")
    cp = page.evaluate("() => (document.querySelector('[data-k=\"check_points\"]') || {}).innerText || ''")
    # 2026-12-14 #23366 — 04에는 줄글 대신 검사지 모달과 같은 표를 넣는다
    check_true("글자 PDF — 04 줄글 블록 없음", "[혈액검사 주요 소견]" not in op and "혈액검사 요약:" not in op, op[:120])
    check("글자 PDF — 04 혈액검사 표 보임", page.is_visible("#labDoc"), True)
    drows = doc_rows(page)
    check_true("글자 PDF — 표 머리말", "항목" in page.inner_text("#labDocTable") and "참고 범위" in page.inner_text("#labDocTable"), page.inner_text("#labDocTable")[:80])
    # 20261214-6 — 판정 기본값이 '전체 항목'이라 정상까지 15개가 모두 04 표에 들어간다
    check("글자 PDF — 표 행 수(전체 15항목)", len(drows), 15)
    check_true("글자 PDF — 정상 항목도 표에", any(r.get("st") == "정상" for r in drows), str(drows[:2]))
    check("글자 PDF — 표 ALT 142 · 참고 범위 · 판정",
          [by_key(drows, "ALT").get("value"), by_key(drows, "ALT").get("unit"),
           by_key(drows, "ALT").get("ref"), by_key(drows, "ALT").get("st")],
          ["142", "U/L", "10–100", "▲ 높음"])
    check("글자 PDF — 표 BUN 높음", by_key(drows, "BUN").get("st"), "▲ 높음")
    check("글자 PDF — 05 보호자 체크사항은 비워 둔다", cp.strip(), "")
    check("글자 PDF — 환자 기본정보 한 번에 반영", patient_fields(page), {
        "pt_name": "RUI", "pt_breed": "개 / Pomeranian", "pt_sex": "중성화 수컷",
        "pt_age": "7세", "pt_date": "2026. 12. 14."})
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_pdf_applied.png"))

    # ---------- 5) 이미 입력된 값이 있을 때 ----------
    page.fill("[data-k=\"pt_name\"]", "몽치")
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible", timeout=5000)
    page.evaluate("t => window.__wcLab.render(t)", LAB_TEXT)
    page.wait_for_timeout(400)
    check("겹치는 칸 — 안내 문구", page.inner_text("#labPatNote"), "이미 입력된 1칸은 그대로 둡니다")
    check("겹치는 칸 — 덮어쓰기 버튼 보임", page.is_visible("#labPatMode"), True)
    page.click("#labApply")
    page.wait_for_timeout(700)
    check("겹치는 칸 — 기본은 빈 칸만(이름 유지)", patient_fields(page)["pt_name"], "몽치")
    check_true("겹치는 칸 — 안내에 유지 표시", "그대로" in page.evaluate(
        "() => (document.querySelector('#labStatus') || {}).textContent || ''"),
        page.inner_text("#labStatus"))
    check("다시 넣어도 표는 하나 (ALT 한 줄)", [r["key"] for r in doc_rows(page)].count("ALT"), 1)
    check_true("05 는 그대로 비어 있음", page.evaluate(
        "() => (document.querySelector('[data-k=\"check_points\"]') || {}).innerText || ''").strip() == "")

    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible", timeout=5000)
    page.evaluate("t => window.__wcLab.render(t)", LAB_TEXT)
    page.wait_for_timeout(300)
    page.click("#labPatMode")
    page.wait_for_timeout(150)
    check("덮어쓰기 — 안내 문구 바뀜", page.inner_text("#labPatNote"), "이미 입력된 1칸도 검사지 값으로 바꿉니다")
    page.click("#labApply")
    page.wait_for_timeout(700)
    check("덮어쓰기 — 이름이 검사지 값으로", patient_fields(page)["pt_name"], "RUI")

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

    # ---------- 3b) 발행일 — 인쇄·PDF 저장 직전에 오늘 날짜(KST)로 자동 ----------
    def issue_vals():
        return page.evaluate("() => ['issue_y','issue_m','issue_d'].map(k => { const el = document.querySelector('[data-k=\"' + k + '\"]'); return el ? el.value : null; })")

    def kst_today():
        t = datetime.now(timezone(timedelta(hours=9)))
        return [t.strftime("%Y"), t.strftime("%m"), t.strftime("%d")]

    exp_a = kst_today()
    page.fill('[data-k="issue_y"]', "2020")
    page.fill('[data-k="issue_m"]', "01")
    page.fill('[data-k="issue_d"]', "02")
    check("발행일 — 인쇄 전에는 입력한 날짜 그대로", issue_vals(), ["2020", "01", "02"])
    page.evaluate("() => window.dispatchEvent(new Event('beforeprint'))")
    page.wait_for_timeout(200)
    got_bp = issue_vals()
    exp_b = kst_today()
    check_true("발행일 — beforeprint(Ctrl+P) 때 오늘(KST)로", got_bp == exp_a or got_bp == exp_b,
               "got=%s exp=%s/%s" % (got_bp, exp_a, exp_b))
    saved_bp = page.evaluate("() => (JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').fields) || {}")
    check("발행일 — 자동저장에도 오늘(KST) 반영",
          [saved_bp.get("issue_y"), saved_bp.get("issue_m"), saved_bp.get("issue_d")], got_bp)

    page.fill('[data-k="issue_y"]', "2019")
    page.fill('[data-k="issue_m"]', "07")
    page.fill('[data-k="issue_d"]', "09")
    page.evaluate("() => { window.__printed = 0; window.print = function(){ window.__printed++; }; }")
    def _accept_dialog(d):
        d.accept()
    page.on("dialog", _accept_dialog)
    page.click("#btnPrint")
    page.wait_for_timeout(350)
    page.remove_listener("dialog", _accept_dialog)
    got_btn = issue_vals()
    exp_c = kst_today()
    check_true("발행일 — 🖨 인쇄 버튼 클릭 때 오늘(KST)로", got_btn == exp_b or got_btn == exp_c,
               "got=%s exp=%s/%s" % (got_btn, exp_b, exp_c))
    check("인쇄 버튼 — window.print 호출", page.evaluate("() => window.__printed"), 1)
    saved_btn = page.evaluate("() => (JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').fields) || {}")
    check("발행일 — 버튼 인쇄 뒤 자동저장에도 오늘(KST)",
          [saved_btn.get("issue_y"), saved_btn.get("issue_m"), saved_btn.get("issue_d")], got_btn)

    page.emulate_media(media="print")
    pdf_bytes2 = page.pdf(format="A4", print_background=True)
    page.emulate_media(media="screen")
    tmp_pdf2 = os.path.join(SHOTS, "checkup_print_issue_today.pdf")
    with open(tmp_pdf2, "wb") as f:
        f.write(pdf_bytes2)
    doc2 = fitz.open(tmp_pdf2)
    printed2 = "\n".join(pg.get_text() for pg in doc2)
    doc2.close()

    def date_in(txt, ymd):
        pat = r"%s\s*년\s*0*%d\s*월\s*0*%d\s*일" % (ymd[0], int(ymd[1]), int(ymd[2]))
        return bool(re.search(pat, txt))

    check_true("인쇄 PDF — 오늘(KST) 발행일이 찍힘",
               any(date_in(printed2, d) for d in (exp_a, exp_b, got_btn, exp_c)),
               printed2[-200:].replace("\n", " | "))

    # ---------- 3c) 빈 종합 소견 — 인쇄/PDF에서 빈 칸·빈 04 숨김 ----------
    def print_pdf_text(tag):
        page.emulate_media(media="print")
        bts = page.pdf(format="A4", print_background=True)
        page.emulate_media(media="screen")
        fp = os.path.join(SHOTS, "checkup_print_%s.pdf" % tag)
        with open(fp, "wb") as f:
            f.write(bts)
        d = fitz.open(fp)
        txt = "\n".join(x.get_text() for x in d)
        n = d.page_count
        d.close()
        return n, txt

    def doc_classes():
        return page.evaluate("() => document.querySelector('#doc').className")

    # 지금 상태: 혈액검사 표 있음 · 종합 소견 글은 비어 있음
    check("빈 종합 소견 — 편집 화면 입력 칸은 그대로 보임", page.is_visible("#blkAssess .ruled"), True)
    cls_lab = doc_classes()
    check_true("빈 종합 소견 — op-empty 표시 · 혈액검사 표가 있어 assess-empty 아님",
               "op-empty" in cls_lab and "assess-empty" not in cls_lab, cls_lab)
    n_lab, txt_lab = print_pdf_text("empty_op_with_lab")
    check_true("빈 종합 소견 인쇄 — 종합 소견 머리말·빈 칸 감춤",
               "종합 소견" not in txt_lab and "ASSESSMENT" not in txt_lab.replace(" ", ""),
               txt_lab[:160].replace("\n", " | "))
    check_true("빈 종합 소견 인쇄 — 혈액검사 표는 그대로 출력",
               "혈액검사 결과" in txt_lab and "ALT" in txt_lab, txt_lab[:160].replace("\n", " | "))

    # 종합 소견 글을 쓰면 머리말과 글이 정상 출력된다
    page.fill('[data-k="op"]', "전반적으로 양호하며 특이 소견은 없습니다.")
    page.wait_for_timeout(400)
    cls_fill = doc_classes()
    check_true("종합 소견 글 작성 — op-empty 해제", "op-empty" not in cls_fill, cls_fill)
    n_fill, txt_fill = print_pdf_text("op_filled")
    check_true("종합 소견 글 있음 인쇄 — 머리말·글이 정상 출력",
               "종합 소견" in txt_fill and "전반적으로 양호하며 특이 소견은 없습니다" in txt_fill,
               txt_fill[:160].replace("\n", " | "))
    check_true("종합 소견 글 있음 인쇄 — 혈액검사 표도 그대로", "혈액검사 결과" in txt_fill and "ALT" in txt_fill, "")

    # 다시 비우고 혈액검사 표까지 비우면 04 전체가 비어 04 자체를 인쇄에서 뺀다
    page.fill('[data-k="op"]', "")
    page.wait_for_timeout(400)
    check_true("종합 소견 다시 비움 — op-empty", "op-empty" in doc_classes(), doc_classes())
    page.once("dialog", lambda d: d.accept())
    page.click("#labDocClear")
    page.wait_for_timeout(500)
    cls_empty = doc_classes()
    check_true("04 전체 빔 — assess-empty 표시", "assess-empty" in cls_empty, cls_empty)
    check("04 전체 빔 — 편집 화면 04 블록은 그대로 보임", page.is_visible("#blkAssess .sec"), True)
    n_emp, txt_emp = print_pdf_text("assess_empty")
    check_true("04 전체 빔 인쇄 — 종합 소견·04 머리말 없음",
               "종합 소견" not in txt_emp and "ASSESSMENT" not in txt_emp.replace(" ", ""),
               txt_emp[:160].replace("\n", " | "))
    check_true("04 전체 빔 인쇄 — 혈액검사 표 없음", "혈액검사 결과" not in txt_emp, "")
    check_true("04 전체 빔 인쇄 — 05 다음 일정·서명은 그대로",
               "05" in txt_emp and "다음 내원 일정" in txt_emp and "수의사" in txt_emp,
               txt_emp[:160].replace("\n", " | "))
    n_appx = page.evaluate("() => document.querySelectorAll('#appendixPages .page.appx-page').length")
    check_true("04 전체 빔 인쇄 — 빈 04 쪽 때문에 쪽수가 늘지 않음 (본문 %d쪽 + 부록 %d쪽)" % (n_emp - n_appx, n_appx),
               n_emp - n_appx <= 2, str(n_emp))

    # beforeprint(인쇄 준비)을 지나도 편집 화면은 그대로 — 빈 종합소견 숨김은 인쇄(@media print)에서만
    page.evaluate("() => window.dispatchEvent(new Event('beforeprint'))")
    page.wait_for_timeout(200)
    check("beforeprint — 편집 화면 04 입력 칸은 그대로 보임", page.is_visible("#blkAssess .ruled"), True)
    check_true("beforeprint — assess-empty 표시 유지", "assess-empty" in doc_classes(), doc_classes())
    n_bp, txt_bp = print_pdf_text("assess_empty_after_beforeprint")
    check_true("beforeprint 뒤 인쇄 — 빈 04 여전히 숨김",
               "종합 소견" not in txt_bp and "ASSESSMENT" not in txt_bp.replace(" ", ""),
               txt_bp[:160].replace("\n", " | "))

    # ---------- 3d) 인쇄/PDF 기본 파일명 — '{애기이름} 위케어건강검진보고서' ----------
    ORIG_TITLE = "위케어동물의료센터 건강검진 결과안내서 — 작성기"
    # 3b·3c 에서 beforeprint 를 쏴 둔 상태 → afterprint 로 원래 제목이 돌아오는지부터 본다
    page.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — 탭 제목 원래대로 복구", page.title(), ORIG_TITLE)

    page.fill('[data-k="pt_name"]', "몽치")
    page.evaluate("() => window.dispatchEvent(new Event('beforeprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — beforeprint 때 '{애기이름} 위케어건강검진보고서'",
          page.title(), "몽치 위케어건강검진보고서")
    page.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — afterprint 뒤 원래 제목 복구", page.title(), ORIG_TITLE)

    page.fill('[data-k="pt_name"]', '초코\\/콩:이*?"<>|')
    page.evaluate("() => window.dispatchEvent(new Event('beforeprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — 금지 문자(\\ / : * ? \" < > |)만 걷어냄",
          page.title(), "초코콩이 위케어건강검진보고서")
    page.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    page.wait_for_timeout(100)

    page.fill('[data-k="pt_name"]', "   ")
    page.evaluate("() => window.dispatchEvent(new Event('beforeprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — 빈 이름이면 '위케어건강검진보고서'", page.title(), "위케어건강검진보고서")
    page.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — 빈 이름 뒤에도 원래 제목 복구", page.title(), ORIG_TITLE)

    # 🖨 인쇄 버튼 경로 — preparePrint 가 제목을 바꾸고 window.print 를 부른다
    page.fill('[data-k="pt_name"]', "몽치")
    page.evaluate("() => { window.__printed = 0; window.print = function(){ window.__printed++; }; }")
    page.on("dialog", _accept_dialog)
    page.click("#btnPrint")
    page.wait_for_timeout(300)
    check("PDF 파일명 — 🖨 인쇄 버튼 클릭 때 제목 변경", page.title(), "몽치 위케어건강검진보고서")
    check("PDF 파일명 — 인쇄 버튼이 window.print 호출", page.evaluate("() => window.__printed"), 1)
    page.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    page.wait_for_timeout(100)
    check("PDF 파일명 — 인쇄 대화상자가 닫히면(afterprint) 원래 제목 복구", page.title(), ORIG_TITLE)

    # afterprint 가 오지 않는 환경 — 안전 타이머(1.5초)로 제목을 되돌린다
    page.click("#btnPrint")
    page.wait_for_timeout(300)
    check("PDF 파일명 — 안전 타이머 전에는 제목 유지", page.title(), "몽치 위케어건강검진보고서")
    page.remove_listener("dialog", _accept_dialog)
    page.wait_for_timeout(1600)
    check("PDF 파일명 — afterprint 없이도 안전 타이머로 제목 복구", page.title(), ORIG_TITLE)

    # 다른 내보내기(JSON 파일 저장) — 파일명에 애기 이름이 들어간다
    page.click("#btnMore")
    page.wait_for_timeout(200)
    with page.expect_download() as dl:
        page.click("#btnSaveFile")
    jname = dl.value.suggested_filename
    page.keyboard.press("Escape")
    check_true("다른 내보내기 — JSON 파일명에도 애기 이름",
               jname.startswith("건강검진_몽치_") and jname.endswith(".json"), jname)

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
        check_true("스캔 PDF — 04 혈액검사 표 반영", page.is_visible("#labDoc") and len(doc_rows(page)) >= 3,
                   str([r["key"] for r in doc_rows(page)]))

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
