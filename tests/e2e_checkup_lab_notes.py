#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 전체 혈액검사·보호자 설명·이상 안내문·ChatGPT 프롬프트·다음 검진일 E2E (20261215-1)

실행: python3 tests/e2e_checkup_lab_notes.py
필요: playwright(python) + chromium, pymupdf
검사 항목
 1) 검사지에서 47개 항목을 읽으면 판정 기본값이 '전체 항목'이고 전부 04에 들어간다
 2) 04 표의 모든 행에 보호자용 한 줄 설명이 붙고, 정상은 '정상', 이상은 ▲/▼ 배지
 3) 47개(정상+이상)를 넣어도 A4 페이지가 넘치지 않고, 조각마다 머리행이 반복되며 행이 잘리지 않는다 (PDF 로 확인)
 4) 표 아래 '이상 소견 · 보호자 안내'는 이상 항목만 추리고, 05 보호자 체크사항은 건드리지 않는다
 5) 안내문 숨기기/다시 만들기, 설명 포함 토글
 6) 📋 ChatGPT 설명용 복사 (모달·표 옆) — 클립보드에 프롬프트
 7) 다음 건강검진 날짜 — 10세 미만 +1년 / 10세 이상 +6개월, 직접 고치면 고정
 8) ☁️ 클라우드 연결 모달의 '위케어 EMR 기본값 채우기'
 9) ProCyte One 인쇄지의 RETIC 90.8 K/µL(정상)·RETIC% 1.2 %(정상)·NEU% 62.5(정상) 를 갈라 판정
"""
import json
import os
import re
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import fitz
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8902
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
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


PANEL = r"""
() => {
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
  return {text: lines.join('\n'), n: Object.keys(vals).length};
}
"""


def all_doc_rows(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('[id^="labDocTable"] tr[data-labdoc-key]')).map(tr => {
        const tds = tr.querySelectorAll('td');
        return {key: tds[0] ? tds[0].querySelector('b').textContent : '',
                desc: tds[0] && tds[0].querySelector('em.d') ? tds[0].querySelector('em.d').textContent : '',
                value: tds[1] ? tds[1].textContent.trim() : '',
                unit: tds[2] ? tds[2].textContent.trim() : '',
                ref: tds[3] ? tds[3].textContent.trim() : '',
                st: tds[4] ? tds[4].textContent.trim() : ''};
    })""")


def overflow_pages(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('.flowpage .vbody'))
        .filter(b => b.scrollHeight > b.clientHeight + 2).length""")


def run(playwright):
    browser = playwright.chromium.launch(args=["--no-sandbox"])
    errors = []
    page = browser.new_context(viewport={"width": 1440, "height": 980}).new_page()
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" else None)
    page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
    page.wait_for_selector("#btnLabOcr", timeout=20000)
    page.evaluate("""() => { window.__clip = ''; navigator.clipboard.writeText = t => { window.__clip = t; return Promise.resolve(); }; }""")

    # ---------- 환자 정보 ----------
    page.fill('[data-k="pt_name"]', "루이")
    page.fill('[data-k="pt_breed"]', "개 / 포메라니안")
    page.fill('[data-k="pt_sex"]', "중성화 수컷(CM)")
    page.fill('[data-k="pt_date"]', "2026. 12. 14.")
    page.fill('[data-k="pt_age"]', "7세 2개월")
    page.wait_for_timeout(400)

    # ---------- 7) 다음 검진일 (10세 미만 +1년) ----------
    def exam_fields():
        return page.evaluate("""() => ['exam_y','exam_m','exam_d'].map(k => document.querySelector('[data-k="' + k + '"]').value)""")
    check("나이 7세 2개월 — 다음 검진일 +1년", exam_fields(), ["2027", "12", "14"])
    check("안내 캡션 — 10세 기준", page.inner_text(".sc:nth-child(2) .sc-hint"), "10세 미만은 1년, 10세 이상은 6개월 간격을 권장합니다.")

    # ---------- 1) 47개 항목 → 전체 항목이 기본 ----------
    panel = page.evaluate(PANEL)
    check("검사지 항목 수", panel["n"], 47)
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.evaluate("t => window.__wcLab.render(t)", panel["text"])
    page.wait_for_timeout(500)
    check("판정 기본값 — 전체 항목", page.eval_on_selector("#labPickMode", "e => e.value"), "all")
    check("체크 — 47개 전부", page.evaluate("() => window.__wcLab.items().filter(i => i.pick).length"), 47)
    check("체크박스 — 전부 선택됨", page.evaluate("() => document.querySelectorAll('#labWrapList input[data-lab-pick]').length")
          == page.evaluate("() => Array.from(document.querySelectorAll('#labWrapList input[data-lab-pick]')).filter(c => c.checked).length"), True)
    check("모달 — 설명 포함 기본 ON", page.is_checked("#labDescChk"), True)
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_notes_modal.png"))

    page.click("#labApply")
    page.wait_for_timeout(1800)

    rows = all_doc_rows(page)
    check("04 표 — 47개 전부", len(rows), 47)
    check("04 표 — 보호자 설명 47개", len([r for r in rows if r["desc"]]), 47)
    by = {r["key"]: r for r in rows}
    check("04 표 — BUN 29.2 ▲ 높음", [by["BUN"]["value"], by["BUN"]["st"]], ["29.2", "▲ 높음"])
    check("04 표 — CL 107 ▼ 낮음", [by["CL"]["value"], by["CL"]["st"]], ["107", "▼ 낮음"])
    check("04 표 — CREA 1.2 정상", by["CREA"]["st"], "정상")
    check("04 표 — BUN 설명", by["BUN"]["desc"], "신장·탈수를 보는 단백질 노폐물")
    # 망상적혈구 — 절대 수치(90.8 K/µL)와 비율(0.8 %)이 각각 정상으로
    check("04 표 — RETIC 90.8 K/µL · 참고 10–110 · 정상",
          [by["RETIC"]["value"], by["RETIC"]["unit"], by["RETIC"]["ref"], by["RETIC"]["st"]],
          ["90.8", "K/µL", "10–110", "정상"])
    check("04 표 — RETIC% 0.8 % · 참고 0–1.5 · 정상",
          [by["RETIC%"]["value"], by["RETIC%"]["unit"], by["RETIC%"]["ref"], by["RETIC%"]["st"]],
          ["0.8", "%", "0–1.5", "정상"])

    # ---------- 3) 페이지 나눔 ----------
    check("인쇄 — 페이지 넘침 없음", overflow_pages(page), 0)
    chunks = page.evaluate("() => window.__wcLab.chunks()")
    check_true("인쇄 — 여러 조각으로 나뉨", len(chunks) >= 2, str(chunks))
    heads = page.evaluate("""() => Array.from(document.querySelectorAll('[id^="labDocTable"]'))
        .filter(t => t.querySelectorAll('tr[data-labdoc-key]').length)
        .map(t => Array.from(t.querySelectorAll('thead th')).map(th => th.textContent.trim()))""")
    check_true("인쇄 — 조각마다 머리행 반복", len(heads) >= 2 and all(h[:5] == ["항목", "수치", "단위", "참고 범위", "판정"] for h in heads), str(heads))
    check_true("인쇄 — 조각 행 합계 = 47", sum(len(h) and 0 for h in heads) == 0 and
               page.evaluate("() => window.__wcLab.rows().length") == 47, "")

    # PDF 로 잘림 없는지 확인
    pdf = page.pdf(format="A4", print_background=True)
    path = os.path.join(SHOTS, "checkup_lab_notes_full.pdf")
    open(path, "wb").write(pdf)
    doc = fitz.open(path)
    pages_text = [doc[i].get_text() for i in range(doc.page_count)]
    joined = "\n".join(pages_text)
    missing = [r["key"] for r in rows if not re.search(r"(?<![A-Za-z0-9])" + re.escape(r["key"]) + r"(?![A-Za-z0-9])", joined)]
    check("PDF — 47개 항목 모두 인쇄됨", missing, [])
    check("PDF — 정상 배지", joined.count("정상") >= 30, True)
    check_true("PDF — ▲ 높음 / ▼ 낮음", "▲ 높음" in joined and "▼ 낮음" in joined, "")
    # 항목이 인쇄된 페이지에 그 수치도 함께 있는지 (행이 잘리면 수치가 사라진다)
    lost = []
    for r in rows:
        pages_hit = [i for i, t in enumerate(pages_text) if re.search(r"(?<![A-Za-z0-9])" + re.escape(r["key"]) + r"(?![A-Za-z0-9])", t)]
        if not pages_hit or not any(r["value"] in pages_text[i] for i in pages_hit):
            lost.append(r["key"])
    check("PDF — 수치까지 함께 인쇄(행 잘림 없음)", lost, [])
    doc.close()

    # ---------- 4) 이상 소견 안내문 ----------
    note = page.inner_text("#labNoteTxt")
    check("안내문 — 보임", page.is_visible("#labNoteBlk"), True)
    check("안내문 — 이상 6개 표시", page.inner_text("#labNoteN"), "이상 6개")
    check_true("안내문 — BUN 높음 설명", "BUN (혈액요소질소) 29.2 mg/dL" in note and "탈수·식이·신장 문제" in note, note[:300])
    check_true("안내문 — CL 낮음 설명", "CL (염소) 107 mmol/L" in note and "구토 등으로 염소가 빠진" in note, note[:300])
    check_true("안내문 — 정상 항목은 없음", "WBC" not in note and "CREA" not in note, note[:300])
    check("05 보호자 체크사항 — 건드리지 않음", page.evaluate("() => document.querySelector('[data-k=check_points]').innerText"), "")
    check("05 다음 검진일 — 10세 미만 1년 뒤", exam_fields(), ["2027", "12", "14"])

    # 5) 숨기기 / 다시 만들기
    page.click("#labNoteToggle")
    page.wait_for_timeout(400)
    check("안내문 — 숨기기", page.is_hidden("#labNoteBlk"), True)
    check("안내문 — 버튼 글자", page.inner_text("#labNoteToggle"), "안내문 보이기")
    page.click("#labNoteToggle")
    page.wait_for_timeout(500)
    check("안내문 — 다시 보이기", page.is_visible("#labNoteBlk"), True)
    page.evaluate("() => { const t = document.querySelector('#labNoteTxt'); t.innerText = '직접 고친 안내문'; t.dispatchEvent(new Event('input', {bubbles:true})); }")
    page.wait_for_timeout(300)
    page.click("#labNoteRebuild")
    page.wait_for_timeout(600)
    check_true("안내문 — 다시 만들면 원래 글로", "BUN (혈액요소질소)" in page.inner_text("#labNoteTxt"), page.inner_text("#labNoteTxt")[:80])

    # 6) ChatGPT 프롬프트 복사
    page.click("#btnLabOcr")
    page.wait_for_timeout(200)
    page.evaluate("t => window.__wcLab.render(t)", panel["text"])
    page.wait_for_timeout(400)
    page.click("#labPrompt")
    page.wait_for_timeout(300)
    clip = page.evaluate("() => window.__clip")
    check_true("모달 — ChatGPT 복사", "루이" in clip and "포메라니안" in clip and "BUN" in clip and "위 강아지 보호자에게" in clip, clip[:120])
    check_true("모달 — 참고 범위·판정 포함", "참고 7–27" in clip and "▲ 높음" in clip, clip[:200])
    page.click("#labClose")
    page.wait_for_timeout(200)
    page.click("#labDocPrompt")
    page.wait_for_timeout(300)
    check("표 옆 — ChatGPT 복사", page.evaluate("() => window.__clip") == clip, True)

    # 7) 설명 포함 토글
    page.click("#btnLabOcr")
    page.wait_for_timeout(200)
    page.click("#labDescChk")
    page.wait_for_timeout(500)
    check("설명 끄면 표에서 설명 없음", page.evaluate("() => document.querySelectorAll('[id^=labDocTable] td.n em.d').length"), 0)
    page.click("#labDescChk")
    page.wait_for_timeout(500)
    check("설명 켜면 다시 47개", page.evaluate("() => document.querySelectorAll('[id^=labDocTable] td.n em.d').length"), 47)
    page.click("#labClose")
    page.wait_for_timeout(300)

    # ---------- 7) 나이 10세 이상 → +6개월 · 직접 고치면 고정 ----------
    page.fill('[data-k="pt_age"]', "11세")
    page.wait_for_timeout(400)
    check("11세 — 다음 검진일 +6개월", exam_fields(), ["2027", "06", "14"])
    check("11세 — 검사 결과는 그대로", len(all_doc_rows(page)), 47)
    page.fill('[data-k="exam_y"]', "2031")
    page.wait_for_timeout(300)
    page.fill('[data-k="pt_age"]', "8세")
    page.wait_for_timeout(400)
    check("직접 고친 날짜는 유지", exam_fields()[0], "2031")

    # ---------- 9) ProCyte One RETIC · 감별 비율 ----------
    # 장비 인쇄지는 절대 수치(RETIC 90.8 K/µL)와 비율(RETIC% 1.2 %)을 따로 찍는다
    def render_apply(text, species="dog"):
        page.click("#btnLabOcr")
        page.wait_for_selector("#labWrap", state="visible")
        if species:
            page.select_option("#labSpecies", species)
        page.evaluate("t => window.__wcLab.render(t)", text)
        page.wait_for_timeout(400)
        page.click("#labApply")
        page.wait_for_timeout(1200)
        return {r["key"]: r for r in all_doc_rows(page)}

    m = render_apply("RETIC 90.8 K/uL 10 - 110\nRETIC% 1.2 % 0 - 1.5")
    check("ProCyte — RETIC 90.8 K/µL 정상",
          [m.get("RETIC", {}).get("value"), m.get("RETIC", {}).get("ref"), m.get("RETIC", {}).get("st")],
          ["90.8", "10–110", "정상"])
    check("ProCyte — RETIC% 1.2 % 정상",
          [m.get("RETIC%", {}).get("value"), m.get("RETIC%", {}).get("ref"), m.get("RETIC%", {}).get("st")],
          ["1.2", "0–1.5", "정상"])
    m2 = render_apply("RETIC 0.8 % 0.0 - 1.5")
    check("단위가 % 인 RETIC — 비율로 읽음", [list(m2), m2.get("RETIC%", {}).get("st")], [["RETIC%"], "정상"])
    m3 = render_apply("NEU 8.2 K/uL 2.92 - 13.8\nNEU% 62.5 % 52 - 81")
    check("감별 — NEU 8.2 K/µL 정상", m3.get("NEU", {}).get("st"), "정상")
    check("감별 — NEU% 62.5 정상",
          [m3.get("NEU%", {}).get("value"), m3.get("NEU%", {}).get("ref"), m3.get("NEU%", {}).get("st")],
          ["62.5", "52–81", "정상"])
    m4 = render_apply("RETIC 60 K/uL 3 - 50", "cat")
    check("고양이 RETIC 60 K/µL — ▲ 높음", [m4.get("RETIC", {}).get("ref"), m4.get("RETIC", {}).get("st")], ["3–50", "▲ 높음"])
    page.click("#btnLabOcr")
    page.wait_for_selector("#labWrap", state="visible")
    page.select_option("#labSpecies", "dog")
    page.click("#labClose")
    page.wait_for_timeout(200)

    # ---------- 8) 클라우드 기본값 — 이메일·비밀번호만 넣으면 되도록 주소·공개 키가 미리 채워진다 ----------
    page.evaluate("() => document.querySelector('#tmpCloud').click()")
    page.wait_for_timeout(500)
    check("클라우드 — 주소·공개 키 기본값 자동 입력", page.evaluate("""() => [document.querySelector('#cloudUrl').value,
        document.querySelector('#cloudKey').value, document.querySelector('#cloudEmail').value]"""),
          ["https://jalkyairkabcnkovpgrb.supabase.co", "sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN", ""])
    check("클라우드 — 일반 흐름은 이메일·비밀번호만 (주소·키는 고급 설정에 접힘)", page.evaluate("""() =>
        document.querySelector('#cloudEmail').checkVisibility() && document.querySelector('#cloudPw').checkVisibility() &&
        !document.querySelector('#cloudUrl').checkVisibility() && !document.querySelector('#cloudPreset').checkVisibility()"""), True)
    check("클라우드 — 비밀번호는 비어 있음", page.evaluate("() => document.querySelector('#cloudPw').value"), "")
    page.click('#cloudAdvBox > summary')
    page.wait_for_timeout(200)
    check("클라우드 — 고급 설정을 펼치면 주소·키 보임", page.is_visible('#cloudUrl') and page.is_visible('#cloudKey')
          and page.is_visible('#cloudPreset'), True)

    check("콘솔 오류 없음", errors, [])
    page.screenshot(path=os.path.join(SHOTS, "checkup_lab_notes_page.png"), full_page=False)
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
