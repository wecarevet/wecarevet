#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 보호자 안내서 부록(강아지 5장 · 고양이 4장) E2E 검증.

실행: python3 tests/e2e_checkup_appendix.py
필요: playwright(python) + chromium, pymupdf(fitz)

검사 항목
 1) 기본값 auto — 빈 품종이면 강아지 안내서 5장, 화면에서는 접힘 · 인쇄/PDF 에는 포함 · 쪽수 7쪽
 2) 자동 감지 — 고양이 품종 키워드 17종 / 검사지 종(cat) → 고양이 4장, 강아지 품종 12종 → 카드 강조
 3) 수동 선택(강아지·고양이·끄기) · 도구 메뉴 · 툴바 선택 · 상태 배지 · 미리보기 접기/펼치기
 4) 강아지 PDF 내용(BCS·견종 12·치아/양치·금기 음식 8·혈액/안과/요검사·Contact) 및 오타 교정
 5) 고양이 PDF 내용(BCS 지방간 경고·식물 9·고양이 혈액검사·FLUTD/신장·Contact) 및 CRP/cPL 비포함
 6) 지면 넘침 0 · 빈 쪽 0 · 쪽번호 연속 · Contact 정보 일치
 7) appentixMode 저장 — 자동저장(localStorage) · JSON 내보내기/불러오기 · 임시저장 불러오기 · 새로 작성
 8) PDF 와 각 쪽 렌더 이미지는 tests/shots/appendix/ 에 저장된다.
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
PORT = 8908
SHOTS = os.path.join(ROOT, "tests", "shots", "appendix")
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


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start_server():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def appx_state(page):
    return page.evaluate("""() => ({
        mode: window.__wcAppendix.mode(),
        resolved: window.__wcAppendix.resolved(),
        count: window.__wcAppendix.count(),
        sel: document.getElementById('appendixSel').value,
        selSm: document.getElementById('appendixSelSm').value,
        badge: document.getElementById('appendixBadge').textContent.trim(),
        how: document.getElementById('appendixHow').textContent.trim(),
        open: window.__wcAppendix.isOpen(),
        docOff: document.getElementById('doc').classList.contains('appendix-off'),
        pagesWrapOpen: document.getElementById('appendixPages').classList.contains('open'),
        toggleHidden: document.getElementById('appendixToggle').hidden,
        toggleText: document.getElementById('appendixToggle').textContent.trim(),
        toggleExpanded: document.getElementById('appendixToggle').getAttribute('aria-expanded')
    })""")


def appx_overflow(page):
    return page.evaluate("""() => {
        const out = [];
        document.querySelectorAll('#appendixPages .page.appx-page').forEach(function (pg) {
            const id = pg.getAttribute('data-appx-page');
            const body = pg.querySelector('.apx-body');
            if (!body) { out.push('nobody:' + id); return; }
            if (body.scrollHeight > body.clientHeight + 1) out.push('body:' + id + ':' + body.scrollHeight + '>' + body.clientHeight);
            if (pg.scrollHeight > pg.clientHeight + 1) out.push('page:' + id);
            const pr = body.getBoundingClientRect();
            body.querySelectorAll(':scope > *').forEach(function (el, i) {
                const r = el.getBoundingClientRect();
                if (r.bottom > pr.bottom + 1) out.push('child:' + id + ':' + i + ':' + el.className);
            });
        });
        return out;
    }""")


def page_numbers(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('#doc .page:not(.empty) .pgno')).map(function (n) { return n.textContent.trim(); })""")


def appx_text(page):
    return page.evaluate("""() => document.getElementById('appendixPages').textContent""")


def print_pdf(page, tag):
    page.emulate_media(media="print")
    page.wait_for_timeout(400)
    over = appx_overflow(page)
    data = page.pdf(format="A4", print_background=True)
    page.emulate_media(media="screen")
    page.wait_for_timeout(200)
    pdf_path = os.path.join(SHOTS, "checkup_appendix_%s.pdf" % tag)
    with open(pdf_path, "wb") as f:
        f.write(data)
    doc = fitz.open(pdf_path)
    pages = []
    for i in range(doc.page_count):
        pages.append(doc[i].get_text())
        doc[i].get_pixmap(dpi=110).save(os.path.join(SHOTS, "appendix_%s_p%d.png" % (tag, i + 1)))
    n = doc.page_count
    doc.close()
    return pdf_path, pages, n, over


def set_breed(page, value):
    page.fill('[data-k="pt_breed"]', value)
    page.wait_for_timeout(320)


def main():
    httpd = start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 980})
            page = ctx.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.on("dialog", lambda d: d.accept())
            page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_timeout(1000)

            # ---------- A. 구조 · 기본값 ----------
            check("부록 영역 — #doc 마지막 자식", page.evaluate(
                "() => { const d = document.getElementById('doc'); return d.lastElementChild && d.lastElementChild.id; }"), "appendixPages")
            check_true("#photoPages 다음에 #appendixPages", page.evaluate(
                "() => { const p = document.getElementById('photoPages'); return p.nextElementSibling && p.nextElementSibling.id === 'appendixPages'; }"))
            st0 = appx_state(page)
            check("기본값 — auto · 품종 없음이면 강아지", [st0["mode"], st0["sel"], st0["resolved"], st0["count"]], ["auto", "auto", "dog", 5])
            check("기본값 — 상태 배지", st0["badge"], "🐶 강아지 안내서 5p 포함")
            check_true("기본값 — 상태 설명이 자동", "자동" in st0["how"], st0["how"])
            check("기본값 — 화면에서는 접힘", [st0["open"], st0["pagesWrapOpen"], st0["toggleText"]], [False, False, "미리보기 펼치기 ▾"])
            check("기본값 — 화면에서 부록 숨김", page.is_visible("#appendixPages .appx-page"), False)

            opts = page.evaluate("() => Array.from(document.querySelectorAll('#appendixSel option')).map(o => [o.value, o.textContent.trim()])")
            check("툴바 선택 — 옵션 4개", [o[0] for o in opts], ["auto", "dog", "cat", "off"])
            check_true("툴바 선택 — 툴바에 보임", page.is_visible("#appendixSel"))
            check_true("툴바 라벨 — 📎 보호자 안내서", page.is_visible(".tb-appx-lbl") and "보호자 안내서" in page.inner_text(".tb-appx-lbl"),
                       page.inner_text(".tb-appx-lbl") if page.is_visible(".tb-appx-lbl") else "hidden")
            check("도구 메뉴 — 부록 항목 4개", page.evaluate(
                "() => Array.from(document.querySelectorAll('#morePanel [data-appx]')).map(b => b.getAttribute('data-appx'))"), ["auto", "dog", "cat", "off"])
            page.screenshot(path=os.path.join(SHOTS, "appendix_screen_bar.png"))

            # 미리보기 펼치기/접기
            page.click("#appendixToggle")
            page.wait_for_timeout(500)
            st1 = appx_state(page)
            check("미리보기 펼치기 — open · aria · 문구", [st1["open"], st1["pagesWrapOpen"], st1["toggleExpanded"], st1["toggleText"]],
                  [True, True, "true", "미리보기 접기 ▴"])
            check("미리보기 펼치기 — 부록 첫 장 보임", page.is_visible("#appendixPages .appx-page"), True)
            page.evaluate("() => document.getElementById('appendixPages').scrollIntoView()")
            page.wait_for_timeout(250)
            page.screenshot(path=os.path.join(SHOTS, "appendix_screen_preview_dog.png"))
            page.click("#appendixToggle")
            page.wait_for_timeout(350)
            check("미리보기 접기 — 다시 숨김", appx_state(page)["open"], False)
            check("미리보기 접기 — 부록 숨김", page.is_visible("#appendixPages .appx-page"), False)
            page.evaluate("() => window.scrollTo(0, 0)")

            # ---------- B. 자동 감지 ----------
            CAT_WORDS = ["코숏", "코리안숏헤어", "러시안블루", "페르시안", "브리티시숏헤어", "스코티시폴드",
                         "아메리칸숏헤어", "샴", "노르웨이숲", "랙돌", "벵갈", "먼치킨", "스핑크스",
                         "터키시앙고라", "아비시니안", "고양이", "cat", "냥"]
            bad_cat = []
            for kw in CAT_WORDS:
                set_breed(page, kw)
                s = appx_state(page)
                if s["resolved"] != "cat" or s["count"] != 4:
                    bad_cat.append(kw + ":" + s["resolved"] + ":" + str(s["count"]))
            check("자동 감지 — 고양이 품종 키워드 %d종 → 고양이 4장" % len(CAT_WORDS), bad_cat, [])
            scat = appx_state(page)
            check("자동 감지 — 고양이 배지", scat["badge"], "🐱 고양이 안내서 4p 포함")
            check_true("자동 감지 — 품종 이름으로 감지 표시", "품종" in scat["how"] and "고양이 감지" in scat["how"], scat["how"])

            DOG_BREEDS = [("말티즈", "말티즈"), ("포메라니안", "포메라니안"), ("푸들", "푸들"), ("비숑 프리제", "비숑 프리제"),
                          ("닥스훈트", "닥스훈트"), ("시츄", "시츄"), ("불독", "불독"),
                          ("이탈리안 그레이하운드", "이탈리안 그레이하운드"), ("골든리트리버", "골든리트리버"),
                          ("허스키", "허스키"), ("보더콜리", "보더콜리"), ("시바견", "시바견")]
            bad_dog = []
            for input_v, expect in DOG_BREEDS:
                set_breed(page, input_v)
                info = page.evaluate("""() => ({
                    st: window.__wcAppendix.resolved(),
                    mine: Array.from(document.querySelectorAll('#appendixPages .breed-card.mine .breed-name')).map(e => e.textContent.trim()),
                    badgeVis: (() => { const b = document.querySelector('#appendixPages .breed-card.mine .mine-badge'); return !!b && getComputedStyle(b).display !== 'none'; })()
                })""")
                if info["st"] != "dog" or info["mine"] != [expect] or not info["badgeVis"]:
                    bad_dog.append(input_v + ":" + json.dumps(info, ensure_ascii=False))
            check("자동 감지 — 강아지 품종 12종 카드 강조 + '우리 아이 품종' 배지", bad_dog, [])
            set_breed(page, "개 / Pomeranian")
            check("자동 감지 — 검사지 표기 '개 / Pomeranian' → 포메라니안 강조", page.evaluate(
                "() => Array.from(document.querySelectorAll('#appendixPages .breed-card.mine .breed-name')).map(e => e.textContent.trim())"), ["포메라니안"])
            set_breed(page, "믹스견")
            check("자동 감지 — 품종 카드에 없으면 강조 0", page.evaluate(
                "() => document.querySelectorAll('#appendixPages .breed-card.mine').length"), 0)

            # 검사지 종(labSpecies) === cat
            set_breed(page, "말티즈")
            check("검사지 종 — 평소 dog", appx_state(page)["resolved"], "dog")
            page.evaluate("() => { const s = document.getElementById('labSpecies'); s.value = 'cat'; s.dispatchEvent(new Event('change', { bubbles: true })); }")
            page.wait_for_timeout(350)
            s_lab = appx_state(page)
            check("검사지 종 — cat 이면 auto 가 고양이로", [s_lab["resolved"], s_lab["count"], s_lab["badge"]], ["cat", 4, "🐱 고양이 안내서 4p 포함"])
            check_true("검사지 종 — 감지 문구", "검사지 종" in s_lab["how"], s_lab["how"])
            page.evaluate("() => { const s = document.getElementById('labSpecies'); s.value = 'dog'; s.dispatchEvent(new Event('change', { bubbles: true })); }")
            page.wait_for_timeout(350)
            check("검사지 종 — dog 로 되돌리면 다시 강아지", appx_state(page)["resolved"], "dog")

            # ---------- C. 수동 선택 · 도구 메뉴 · 끄기 ----------
            set_breed(page, "코숏")
            page.select_option("#appendixSel", "dog")
            page.wait_for_timeout(400)
            sd = appx_state(page)
            check("수동 dog — 고양이 품종이어도 강아지 5장", [sd["mode"], sd["resolved"], sd["count"], sd["badge"]], ["dog", "dog", 5, "🐶 강아지 안내서 5p 포함"])
            set_breed(page, "말티즈")
            page.select_option("#appendixSel", "cat")
            page.wait_for_timeout(400)
            sc = appx_state(page)
            check("수동 cat — 강아지 품종이어도 고양이 4장", [sc["mode"], sc["resolved"], sc["count"], sc["badge"]], ["cat", "cat", 4, "🐱 고양이 안내서 4p 포함"])
            check("선택 컨트롤 동기화 — 툴바·좁은화면", [sc["sel"], sc["selSm"]], ["cat", "cat"])
            page.select_option("#appendixSel", "auto")
            page.wait_for_timeout(400)
            check("auto 복귀 — 강아지 말티즈 감지", [appx_state(page)["resolved"], appx_state(page)["count"]], ["dog", 5])

            page.click("#btnMore")
            page.wait_for_timeout(250)
            page.click('#morePanel [data-appx="cat"]')
            page.wait_for_timeout(400)
            sm = appx_state(page)
            check("도구 메뉴 — 고양이 선택 · 메뉴 닫힘", [sm["mode"], sm["resolved"], page.is_visible("#morePanel")], ["cat", "cat", False])
            page.click("#btnMore"); page.wait_for_timeout(200)
            check("도구 메뉴 — 현재 선택 표시(on)", page.evaluate(
                "() => Array.from(document.querySelectorAll('#morePanel [data-appx].on')).map(b => b.getAttribute('data-appx'))"), ["cat"])
            page.keyboard.press("Escape")

            page.select_option("#appendixSel", "off")
            page.wait_for_timeout(400)
            so = appx_state(page)
            check("끄기 — 페이지 0 · appendix-off · toggle 숨김", [so["resolved"], so["count"], so["docOff"], so["toggleHidden"], so["open"]],
                  ["off", 0, True, True, False])
            check_true("끄기 — 배지 문구", "끄기" in so["badge"] and "미포함" in so["badge"], so["badge"])
            check("끄기 — 화면 부록 없음", page.evaluate("() => document.querySelectorAll('#appendixPages .page').length"), 0)
            pdf_off, pages_off, n_off, over_off = print_pdf(page, "off")
            off_txt = "\n".join(pages_off)
            check("끄기 — 인쇄 PDF 에 부록 미포함 (본문만)", [n_off, "APPENDIX" in off_txt, "Body Condition Score" in off_txt], [2, False, False])
            check("끄기 — 지면 넘침 없음", over_off, [])
            page.select_option("#appendixSel", "auto")
            page.wait_for_timeout(400)
            check("끄기 뒤 auto 복귀", [appx_state(page)["resolved"], appx_state(page)["count"]], ["dog", 5])

            # ---------- D. 강아지 인쇄 PDF ----------
            page.fill('[data-k="pt_name"]', "몽치")
            set_breed(page, "말티즈")
            page.wait_for_timeout(300)
            check("강아지 인쇄 전 — 화면은 접힘", appx_state(page)["open"], False)
            pdf_dog, pages_dog, n_dog, over_dog = print_pdf(page, "dog")
            dog_txt = "\n".join(pages_dog)
            dog_appx_txt = "\n".join(pages_dog[2:])
            print("저장:", pdf_dog, "(%d쪽)" % n_dog)
            check("강아지 PDF — 본문 2쪽 + 부록 5쪽 = 7쪽", n_dog, 7)
            check("강아지 PDF — 빈 쪽 없음", [len(p.strip()) > 150 for p in pages_dog], [True] * 7)
            check_true("강아지 PDF — 3쪽부터 부록 시작", "Body Condition Score" in pages_dog[2] and "부록 · BCS" in pages_dog[2], pages_dog[2][:80])
            check_true("강아지 PDF — 3~7쪽 모두 강아지 보호자 안내서", all("강아지 보호자 안내서" in pages_dog[i] for i in range(2, 7)))
            check("강아지 PDF — 부록 지면 넘침 0", over_dog, [])
            check("강아지 PDF — 쪽번호 연속", page_numbers(page), ["%d / 7" % i for i in range(1, 8)])

            dog_need = [
                "Body Condition Score", "너무 마름", "마른 편", "이상적", "과체중", "비만", "체지방",
                "보호자 자가 체크", "살을 빼야 할 때", "살을 찌워야 할 때", "2주에 한 번 체중",
                "견종별 자주 보이는 주의 질환", "우리 아이 품종",
                "말티즈", "포메라니안", "푸들", "비숑 프리제", "닥스훈트", "시츄", "불독",
                "이탈리안 그레이하운드", "골든리트리버", "허스키", "보더콜리", "시바견", "MDR1 유전자 변이", "알로페시아 X",
                "치태", "0–24시간", "치석", "3일~1주", "치은염", "2주 내외", "치주질환",
                "7일 양치 적응 코스", "30초 양치 루틴", "바깥 위쪽", "안쪽·맞물림면", "사람용 치약은 금지", "1년에 한 번 치과 검진",
                "강아지에게 주면 안 되는 음식 8가지", "자일리톨", "포도·건포도", "초콜릿", "양파·파·마늘",
                "익힌 뼈", "과일 씨앗·핵과류", "술·알코올", "카페인 음료", "구토를 억지로 유도하지 말고",
                "CBC · 완전혈구검사", "HCT", "Hb", "MCHC", "WBC", "PLT", "RBC·감별",
                "혈청 화학 검사", "ALT", "ALKP", "AST", "GGT", "TBIL", "BUN", "CREA", "PHOS",
                "TP", "ALB", "GLOB", "GLU", "CHOL", "TG", "Aminotransferase", "Alkaline Phosphatase", "Triglyceride",
                "강아지 특화 바이오마커", "CRP", "cPL", "SDMA", "proBNP", "D-dimer",
                "전해질·혈액가스 검사", "Na · Cl", "iCa", "pH", "반려동물",
                "고양이는 CRP·cPL 대신 SAA·fPL을 사용해요",
                "안과 검사", "안압 검사", "눈물량 검사", "10~20 mmHg", "요검사", "요비중", "요단백", "요 스틱", "요 현미경 검사",
                "031-994-6346", "wecarevet@naver.com", "위시티4로 46", "상가동 302, 303, 303A, 304호",
            ]
            dog_compact = re.sub(r"\s+", "", dog_appx_txt)
            miss_dog = [x for x in dog_need if x not in dog_appx_txt and re.sub(r"\s+", "", x) not in dog_compact]
            check("강아지 PDF — 필수 내용 %d항목 모두 포함" % len(dog_need), miss_dog, [])
            bad_typos = ["환축", "Aminotrnasferase", "Triglycederide", "Alkaline Aminotransferase", "위퀘양",
                         "할생", "학인", "확일", "만졌떄", "알러지", "혈괴", "loss of appetit e", "cPL/"]
            found_typos = [x for x in bad_typos if x in dog_appx_txt]
            check("강아지 PDF — 원본 오타·오표기 없음", found_typos, [])

            dom_dog = page.evaluate("""() => ({
                bcs: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="bcs-1"] .bcs-card').length,
                breed: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="breed-2"] .breed-card').length,
                mine: Array.from(document.querySelectorAll('#appendixPages .breed-card.mine .breed-name')).map(e => e.textContent.trim()),
                foods: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="dental-3"] .food-card').length,
                days: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="dental-3"] .day-step').length,
                teeth: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="dental-3"] .dt-step').length,
                bio: Array.from(document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="lab-A4"] .bio-k')).map(e => e.textContent.trim()),
                elec: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="lab-A4"] .elec-card').length,
                eye: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="eye-A5"] .eye-card').length,
                urine: document.querySelectorAll('#appendixPages .sp-dog[data-appx-page="eye-A5"] .urine-card').length,
                contact: document.querySelector('#appendixPages .sp-dog[data-appx-page="eye-A5"] .contact-card').textContent.replace(/\\s+/g, ' ')
            })""")
            check("강아지 DOM — BCS 5단계 · 견종 12 · 치아 4단계/7일 · 음식 8", [dom_dog["bcs"], dom_dog["breed"], dom_dog["teeth"], dom_dog["days"], dom_dog["foods"]], [5, 12, 4, 7, 8])
            check("강아지 DOM — 말티즈 카드만 강조", dom_dog["mine"], ["말티즈"])
            check("강아지 DOM — 바이오마커 5종(개 전용)", dom_dog["bio"], ["CRP", "cPL", "SDMA", "proBNP", "D-dimer"])
            check("강아지 DOM — 전해질 4 · 안과 2 · 요검사 4", [dom_dog["elec"], dom_dog["eye"], dom_dog["urine"]], [4, 2, 4])
            check_true("강아지 DOM — Contact 모든 항목", all(x in dom_dog["contact"] for x in [
                "031-994-6346", "wecarevet@naver.com", "경기도 고양시 일산동구 위시티4로 46", "상가동 302, 303, 303A, 304호"]), dom_dog["contact"][:160])

            # ---------- E. 고양이 인쇄 PDF ----------
            set_breed(page, "코리안숏헤어")
            sc2 = appx_state(page)
            check("고양이 자동 전환 — 4장 · 배지", [sc2["resolved"], sc2["count"], sc2["badge"]], ["cat", 4, "🐱 고양이 안내서 4p 포함"])
            pdf_cat, pages_cat, n_cat, over_cat = print_pdf(page, "cat")
            cat_txt = "\n".join(pages_cat)
            cat_appx_txt = "\n".join(pages_cat[2:])
            print("저장:", pdf_cat, "(%d쪽)" % n_cat)
            check("고양이 PDF — 본문 2쪽 + 부록 4쪽 = 6쪽", n_cat, 6)
            check("고양이 PDF — 빈 쪽 없음", [len(p.strip()) > 150 for p in pages_cat], [True] * 6)
            check_true("고양이 PDF — 3쪽부터 부록 시작", "Body Condition Score" in pages_cat[2] and "고양이 보호자 안내서" in pages_cat[2], pages_cat[2][:80])
            check_true("고양이 PDF — 3~6쪽 모두 고양이 보호자 안내서", all("고양이 보호자 안내서" in pages_cat[i] for i in range(2, 6)))
            check("고양이 PDF — 부록 지면 넘침 0", over_cat, [])
            check("고양이 PDF — 쪽번호 연속", page_numbers(page), ["%d / 6" % i for i in range(1, 7)])

            cat_need = [
                "Body Condition Score", "너무 마름", "마른 편", "이상적", "과체중", "비만", "원시 주머니",
                "지방간", "간 지질증", "굶기는 감량은 절대 금지", "0.5~1%", "보호자 자가 체크",
                "살을 빼야 할 때", "살을 찌워야 할 때", "만성 신장병", "갑상선 항진증",
                "고양이가 절대 조심해야 할 식물 9종",
                "백합과 식물", "최고 위험 · 1순위", "디펜바키아", "소철", "알로에", "협죽도", "국화", "진달래",
                "잉글리시 아이비", "산세비리아",
                "아세트아미노펜", "타이레놀", "에센셜오일", "디퓨저", "구토 유도는 하지 마세요", "식물을 들이기 전 체크리스트",
                "혈액검사 항목 안내", "고양이 맞춤", "CBC · 완전혈구검사", "HCT", "Hb", "MCHC", "WBC", "PLT", "망상적혈구",
                "ALT", "ALKP", "반감기", "스테로이드에 잘 반응하지 않아요", "AST", "GGT", "TBIL", "빌리루빈뇨",
                "BUN", "CREA", "PHOS", "TP", "ALB", "GLOB", "GLU", "스트레스성 고혈당", "CHOL", "TG",
                "고양이 특화 바이오마커", "SAA", "fPL", "SDMA", "proBNP", "D-dimer",
                "개 CRP·cPL은 고양이 검사에 포함되지 않아요", "반려동물",
                "전해질·혈액가스 검사", "Na · Cl", "K", "iCa", "pH",
                "안과 검사", "안압 검사", "눈물량 검사", "FLUTD", "하부요로기", "만성 신장병(CKD)",
                "요도 폐쇄", "24~48시간", "요검사", "요비중", "요단백", "0.4 이하", "요 스틱", "요 현미경 검사",
                "031-994-6346", "wecarevet@naver.com", "위시티4로 46", "상가동 302, 303, 303A, 304호",
            ]
            cat_compact = re.sub(r"\s+", "", cat_appx_txt)
            miss_cat = [x for x in cat_need if x not in cat_appx_txt and re.sub(r"\s+", "", x) not in cat_compact]
            check("고양이 PDF — 필수 내용 %d항목 모두 포함" % len(cat_need), miss_cat, [])
            found_cat_typos = [x for x in bad_typos if x in cat_appx_txt]
            check("고양이 PDF — 원본 오타·오표기 없음", found_cat_typos, [])

            dom_cat = page.evaluate("""() => ({
                bcs: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="bcs-1"] .bcs-card').length,
                warn: !!document.querySelector('#appendixPages .sp-cat[data-appx-page="bcs-1"] .bcs-warn'),
                plants: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="plants-2"] .plant-card').length,
                lily: (() => { const e = document.querySelector('#appendixPages .sp-cat[data-appx-page="plants-2"] .plant-card'); return e ? e.className : ''; })(),
                bio: Array.from(document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="lab-B3"] .bio-k')).map(e => e.textContent.trim()),
                cbc: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="lab-B3"] .cbc-tile').length,
                elec: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="lab-B3"] .elec-card').length,
                eye: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="eye-B4"] .eye-card').length,
                urine: document.querySelectorAll('#appendixPages .sp-cat[data-appx-page="eye-B4"] .urine-card').length,
                flutd: !!document.querySelector('#appendixPages .sp-cat[data-appx-page="eye-B4"] .flutd-box'),
                contact: document.querySelector('#appendixPages .sp-cat[data-appx-page="eye-B4"] .contact-card').textContent.replace(/\\s+/g, ' ')
            })""")
            check("고양이 DOM — BCS 5단계 + 지방간 경고", [dom_cat["bcs"], dom_cat["warn"]], [5, True])
            check("고양이 DOM — 식물 9종 · 백합 1순위 danger", [dom_cat["plants"], "danger" in dom_cat["lily"]], [9, True])
            check("고양이 DOM — 바이오마커는 SAA·fPL·SDMA·proBNP·D-dimer (CRP·cPL 없음)", dom_cat["bio"], ["SAA", "fPL", "SDMA", "proBNP", "D-dimer"])
            check("고양이 DOM — CBC 6 · 전해질 4 · 안과 2 · 요검사 4 · FLUTD 박스", [dom_cat["cbc"], dom_cat["elec"], dom_cat["eye"], dom_cat["urine"], dom_cat["flutd"]], [6, 4, 2, 4, True])
            check_true("고양이 DOM — Contact 모든 항목", all(x in dom_cat["contact"] for x in [
                "031-994-6346", "wecarevet@naver.com", "경기도 고양시 일산동구 위시티4로 46", "상가동 302, 303, 303A, 304호"]), dom_cat["contact"][:160])

            # 고양이 미리보기 화면 스크린샷
            page.evaluate("() => { window.__wcAppendix.setMode('cat', true); }")
            page.click("#appendixToggle"); page.wait_for_timeout(500)
            page.evaluate("() => document.getElementById('appendixPages').scrollIntoView()")
            page.wait_for_timeout(250)
            page.screenshot(path=os.path.join(SHOTS, "appendix_screen_preview_cat.png"))
            page.click("#appendixToggle"); page.wait_for_timeout(300)
            page.evaluate("() => window.scrollTo(0, 0)")

            # ---------- F. 저장 · 불러오기 ----------
            set_breed(page, "말티즈")
            page.select_option("#appendixSel", "cat")
            page.wait_for_timeout(500)
            saved_mode = page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').appendixMode")
            check("자동저장 — appendixMode 'cat'", saved_mode, "cat")

            page.click("#btnMore"); page.wait_for_timeout(200)
            with page.expect_download() as dl:
                page.click("#btnSaveFile")
            jpath = os.path.join(SHOTS, "checkup_appendix_roundtrip.json")
            dl.value.save_as(jpath)
            payload = json.load(open(jpath, encoding="utf-8"))
            check("JSON 내보내기 — appendixMode 'cat'", payload.get("appendixMode"), "cat")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)

            page.select_option("#appendixSel", "dog")
            page.wait_for_timeout(400)
            check("JSON 불러오기 전 — 수동 dog", appx_state(page)["resolved"], "dog")
            page.set_input_files("#jsonInput", jpath)
            page.wait_for_timeout(700)
            sr = appx_state(page)
            check("JSON 불러오기 — appendixMode 'cat' 복원 · 4장", [sr["mode"], sr["sel"], sr["resolved"], sr["count"]], ["cat", "cat", "cat", 4])

            # 임시저장 → 모드 바꿈 → 불러오기
            page.fill('[data-k="pt_name"]', "부록임시")
            page.select_option("#appendixSel", "cat")
            page.wait_for_timeout(500)
            page.click("#btnTempSave")
            page.wait_for_timeout(900)
            page.select_option("#appendixSel", "dog")
            page.wait_for_timeout(400)
            check("임시저장 뒤 모드 변경", appx_state(page)["mode"], "dog")
            page.click("#btnTempList")
            page.wait_for_selector("#tmpList .arc-row", timeout=8000)
            page.wait_for_timeout(500)
            row = page.locator("#tmpList .arc-row", has_text="부록임시").first
            check("임시저장 목록 — '부록임시' 행 보임", row.count(), 1)
            row.locator('button[data-act="load"]').click()
            page.wait_for_timeout(900)
            st_tmp = appx_state(page)
            check("임시저장 불러오기 — appendixMode 'cat' 복원 · 4장", [st_tmp["mode"], st_tmp["sel"], st_tmp["resolved"], st_tmp["count"]], ["cat", "cat", "cat", 4])

            # 새로 작성 → auto 복귀
            page.click("#btnMore"); page.wait_for_timeout(200)
            page.click("#btnReset")
            page.wait_for_timeout(900)
            st_reset = appx_state(page)
            check("새로 작성 — appendixMode auto · 강아지 5장 복귀", [st_reset["mode"], st_reset["sel"], st_reset["resolved"], st_reset["count"]], ["auto", "auto", "dog", 5])
            check("새로 작성 — 자동저장도 auto", page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').appendixMode"), "auto")

            real_errors = [e for e in errors if "favicon" not in e.lower() and "Failed to load resource" not in e]
            check("콘솔 오류 없음", real_errors[:3], [])

            ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    print("\n통과 %d · 실패 %d" % (len(passed), len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
