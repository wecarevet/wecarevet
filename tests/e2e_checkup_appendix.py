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
 9) BCS 선택(체중 카드 드롭다운 1~9) · 04 소견 정규식 보조 인식 · 강아지/고양이
    BCS 카드·체크표·체중관리 박스 강조 · 저장/복원/초기화 · BCS PDF 렌더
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


def bcs_state(page):
    return page.evaluate("""() => {
        const sel = document.querySelector('[data-k="bcs"]');
        const mineCard = document.querySelector('#appendixPages .bcs-card.mine');
        const badge = mineCard ? mineCard.querySelector('.bcs-mine-badge') : null;
        const rowEls = Array.from(document.querySelectorAll('#appendixPages .bcs-table tbody tr'));
        const rowIdx = rowEls.findIndex(t => t.classList.contains('bcs-mine'));
        const rtMine = Array.from(document.querySelectorAll('#appendixPages .rt-card.mine'));
        const cardEl = document.getElementById('wtCard');
        const pill = document.getElementById('bcsPrint');
        return {
            value: sel ? sel.value : null,
            tag: sel ? sel.tagName : null,
            inWeight: !!(sel && sel.closest('.m') && sel.closest('.m').querySelector('[data-k="wt"]')),
            wide: !!(sel && sel.closest('.m') && sel.closest('.m').classList.contains('m-wide')),
            metrics: document.querySelectorAll('.metrics .m').length,
            oldText: !!document.querySelector('.metrics input[type="text"][data-k="bcs"]'),
            opts: sel ? Array.from(sel.options).map(o => [o.value, o.textContent.trim()]) : [],
            cards: document.querySelectorAll('#appendixPages .bcs-card.mine').length,
            cardName: mineCard ? mineCard.querySelector('.bcs-name').textContent.trim() : '',
            badge: badge ? badge.textContent.trim() : '',
            badgeDisplay: badge ? getComputedStyle(badge).display : 'none',
            row: rowIdx,
            rowRes: rowIdx >= 0 ? rowEls[rowIdx].querySelector('.res').textContent.trim() : '',
            rt: rtMine.map(c => c.classList.contains('lose') ? 'lose' : (c.classList.contains('gain') ? 'gain' : '?')),
            rtBadge: rtMine.length ? rtMine[0].querySelector('.rt-rec-badge').textContent.trim() : '',
            rtBadgeDisplay: rtMine.length ? getComputedStyle(rtMine[0].querySelector('.rt-rec-badge')).display : 'none',
            has: !!(cardEl && cardEl.classList.contains('has-bcs')),
            pill: pill ? pill.textContent : '',
            pillDisplay: pill ? getComputedStyle(pill).display : 'none',
            resolved: window.__wcAppendix.bcs(),
            pages: window.__wcAppendix.count(),
            appendix: window.__wcAppendix.resolved()
        };
    }""")


def set_op(page, text, wait=420):
    page.evaluate("""(txt) => {
        const op = document.querySelector('[data-k="op"]');
        op.innerText = txt;
        op.dispatchEvent(new Event('input', {bubbles: true}));
    }""", text)
    page.wait_for_timeout(wait)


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
            check("기본값 — 상태 배지", st0["badge"], "강아지 5쪽 포함")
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
            check("자동 감지 — 고양이 배지", scat["badge"], "고양이 4쪽 포함")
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
            check("검사지 종 — cat 이면 auto 가 고양이로", [s_lab["resolved"], s_lab["count"], s_lab["badge"]], ["cat", 4, "고양이 4쪽 포함"])
            check_true("검사지 종 — 감지 문구", "검사지 종" in s_lab["how"], s_lab["how"])
            page.evaluate("() => { const s = document.getElementById('labSpecies'); s.value = 'dog'; s.dispatchEvent(new Event('change', { bubbles: true })); }")
            page.wait_for_timeout(350)
            check("검사지 종 — dog 로 되돌리면 다시 강아지", appx_state(page)["resolved"], "dog")

            # ---------- C. 수동 선택 · 도구 메뉴 · 끄기 ----------
            set_breed(page, "코숏")
            page.select_option("#appendixSel", "dog")
            page.wait_for_timeout(400)
            sd = appx_state(page)
            check("수동 dog — 고양이 품종이어도 강아지 5장", [sd["mode"], sd["resolved"], sd["count"], sd["badge"]], ["dog", "dog", 5, "강아지 5쪽 포함"])
            set_breed(page, "말티즈")
            page.select_option("#appendixSel", "cat")
            page.wait_for_timeout(400)
            sc = appx_state(page)
            check("수동 cat — 강아지 품종이어도 고양이 4장", [sc["mode"], sc["resolved"], sc["count"], sc["badge"]], ["cat", "cat", 4, "고양이 4쪽 포함"])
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
            check_true("끄기 — 배지 문구", so["badge"] == "인쇄 미포함", so["badge"])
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
            check("고양이 자동 전환 — 4장 · 배지", [sc2["resolved"], sc2["count"], sc2["badge"]], ["cat", 4, "고양이 4쪽 포함"])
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
            # 미연결 상태에서 임시저장을 누르면 기기에 먼저 저장한 뒤 로그인 안내 창이 바로 뜬다
            page.wait_for_selector("#cloudWrap:not([hidden])", timeout=5000)
            check_true("미연결 임시저장 — 로그인 안내", "이 기기에 저장했어요" in page.inner_text("#cloudMsg"), page.inner_text("#cloudMsg"))
            page.click("#cloudClose")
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

            # ---------- G. BCS 선택 · 소견 파싱 · 부록 강조 ----------
            g0 = bcs_state(page)
            check("BCS 컨트롤 — 체중 카드 안 SELECT (data-k=bcs)", [g0["tag"], g0["inWeight"], g0["wide"], g0["oldText"]], ["SELECT", True, True, False])
            check("BCS 옵션 — 미선택 + 1/9~9/9 10개", [len(g0["opts"]), g0["opts"][0], g0["opts"][1], g0["opts"][-1]],
                  [10, ["", "미선택"], ["1", "1/9 (매우 마름)"], ["9", "9/9 (고도 비만)"]])
            check("BCS 옵션 값 — 1..9", [o[0] for o in g0["opts"][1:]], [str(i) for i in range(1, 10)])
            check("지표 카드 — 체중(2칸)+체온+심박+호흡+혈압 5개 (기존 비만도 카드 통합)", g0["metrics"], 5)

            # 강아지 BCS 7/9 — 과체중 단계
            set_breed(page, "말티즈")
            page.select_option('[data-k="bcs"]', "7")
            page.wait_for_timeout(120)
            s7 = bcs_state(page)
            check("BCS 7/9 강아지 — 과체중 카드 강조 · 우리 아이 (BCS 7/9) 배지",
                  [s7["cards"], s7["cardName"], s7["badge"], s7["badgeDisplay"]],
                  [1, "과체중", "우리 아이 (BCS 7/9)", "inline-flex"])
            check("BCS 7/9 — 갈비뼈 체크표 4행 강조", [s7["row"], s7["rowRes"]], [3, "살이 쪘어요 (BCS 6–7)"])
            check("BCS 7/9 — 체중관리 '살을 빼야 할 때 · 추천 관리' 강조", [s7["rt"], s7["rtBadge"], s7["rtBadgeDisplay"]],
                  [["lose"], "추천 관리", "flex"])
            check("BCS 7/9 — 인쇄용 BCS 7/9 · 화면에서는 숨김", [s7["has"], s7["pill"], s7["pillDisplay"]], [True, "BCS 7/9", "none"])

            # 1~9 전체 매핑
            EXPECT_BCS = {
                "1": (0, "너무 마름", 0, "너무 말랐어요 (BCS 1–2)", ["gain"]),
                "2": (0, "너무 마름", 0, "너무 말랐어요 (BCS 1–2)", ["gain"]),
                "3": (1, "마른 편", 1, "마른 편 (BCS 3)", ["gain"]),
                "4": (2, "이상적", 2, "딱 좋아요 (BCS 4–5)", []),
                "5": (2, "이상적", 2, "딱 좋아요 (BCS 4–5)", []),
                "6": (3, "과체중", 3, "살이 쪘어요 (BCS 6–7)", ["lose"]),
                "7": (3, "과체중", 3, "살이 쪘어요 (BCS 6–7)", ["lose"]),
                "8": (4, "비만", 4, "많이 쪘어요 (BCS 8–9)", ["lose"]),
                "9": (4, "비만", 4, "많이 쪘어요 (BCS 8–9)", ["lose"]),
            }
            bad_map = []
            for v, (ci, name, ri, rowres, rt) in EXPECT_BCS.items():
                page.select_option('[data-k="bcs"]', v)
                page.wait_for_timeout(40)
                st = bcs_state(page)
                card_idx = page.evaluate("() => Array.from(document.querySelectorAll('#appendixPages .bcs-card')).findIndex(c => c.classList.contains('mine'))")
                if not (st["cards"] == 1 and card_idx == ci and st["cardName"] == name and st["badge"] == "우리 아이 (BCS %s/9)" % v
                        and st["row"] == ri and st["rowRes"] == rowres and st["rt"] == rt
                        and st["has"] is True and st["pill"] == "BCS %s/9" % v):
                    bad_map.append(v + ":" + json.dumps([card_idx, st["cardName"], st["badge"], st["row"], st["rowRes"], st["rt"], st["pill"]], ensure_ascii=False))
            check("BCS 1~9 전체 매핑 — 실루엣 카드·체크표·체중관리·인쇄값", bad_map, [])

            page.select_option('[data-k="bcs"]', "")
            page.wait_for_timeout(80)
            sn = bcs_state(page)
            check("BCS 미선택 — 강조 0 · 배지·인쇄값 숨김", [sn["cards"], sn["row"], sn["rt"], sn["has"], sn["pill"], sn["badgeDisplay"], sn["rtBadgeDisplay"]],
                  [0, -1, [], False, "", "none", "none"])

            # 소견 정규식 파싱 (단위)
            parsed = page.evaluate("""() => [
                ['BCS 7/9', 7], ['BCS 6', 6], ['비만도 7/9', 7], ['BCS 3점', 3], ['BCS: 8 / 9', 8], ['bcs 2', 2],
                ['BCS 9/9로 비만 경향', 9], ['BCS 7/9, 이전 BCS 3/9', 7],
                ['BCS 4–5 범위만', 0], ['BCS 10/9', 0], ['BCS 1~2', 0], ['BCS 언급 없음', 0]
            ].map(r => [r[0], window.__wcAppendix.parseBcs(r[0]), r[1]])""")
            check("BCS 소견 정규식 — BCS 7/9·BCS 6·비만도 7/9 인식, 범위(4–5)·10/9 제외",
                  [x[0] for x in parsed if x[1] != x[2]], [])

            # 04 종합소견에 적힌 BCS 보조 인식
            set_op(page, "전반적으로 양호하며 BCS 7/9로 과체중 경향을 보입니다.")
            so = bcs_state(page)
            check("04 소견 'BCS 7/9' — 과체중 카드 보조 강조", [so["resolved"], so["cardName"], so["badge"], so["rt"]],
                  [{"value": 7, "source": "op"}, "과체중", "우리 아이 (BCS 7/9)", ["lose"]])
            check("소견만 인식 — 드롭다운 미선택이면 인쇄 체중카드 배지는 숨김", [so["value"], so["has"], so["pill"]], ["", False, ""])
            set_op(page, "소견란에는 비만도 3/9 로 기재합니다.")
            check("04 소견 '비만도 3/9' — 마른 편 강조", [bcs_state(page)["cardName"], bcs_state(page)["rt"]], ["마른 편", ["gain"]])
            set_op(page, "체중은 BCS 4–5 범위 안에서 유지 중입니다.")
            sd0 = bcs_state(page)
            check("04 소견 'BCS 4–5' 범위는 단일 점수로 오인식하지 않음", [sd0["resolved"]["value"], sd0["cards"]], [0, 0])

            # 드롭다운 선택값이 소견보다 우선
            set_op(page, "소견에는 BCS 7/9 로 적혀 있음")
            page.select_option('[data-k="bcs"]', "3")
            page.wait_for_timeout(80)
            sp = bcs_state(page)
            check("드롭다운 우선 — 소견 BCS 7/9 보다 선택한 3/9", [sp["resolved"], sp["cardName"], sp["badge"], sp["row"], sp["rt"]],
                  [{"value": 3, "source": "select"}, "마른 편", "우리 아이 (BCS 3/9)", 1, ["gain"]])
            set_op(page, "")
            page.select_option('[data-k="bcs"]', "")
            page.wait_for_timeout(80)

            # 고양이 BCS 3/9
            set_breed(page, "코리안숏헤어")
            page.select_option('[data-k="bcs"]', "3")
            page.wait_for_timeout(120)
            c3 = bcs_state(page)
            check("고양이 BCS 3/9 — 4장 · 마른 편 · 우리 아이 (BCS 3/9)",
                  [c3["appendix"], c3["pages"], c3["cards"], c3["cardName"], c3["badge"], c3["badgeDisplay"]],
                  ["cat", 4, 1, "마른 편", "우리 아이 (BCS 3/9)", "inline-flex"])
            check("고양이 BCS 3/9 — 체크표 2행 · '살을 찌워야 할 때 · 추천 관리'", [c3["row"], c3["rowRes"], c3["rt"], c3["rtBadge"], c3["rtBadgeDisplay"]],
                  [1, "마른 편 (BCS 3)", ["gain"], "추천 관리", "flex"])

            # 배지·강조 레이아웃 — 카드 안에 들어가고 이름과 겹치지 않는지
            page.click("#appendixToggle"); page.wait_for_timeout(400)
            fit = page.evaluate("""() => {
                const c = document.querySelector('#appendixPages .bcs-card.mine');
                const b = c.querySelector('.bcs-mine-badge');
                const n = c.querySelector('.bcs-name');
                const cr = c.getBoundingClientRect(), br = b.getBoundingClientRect(), nr = n.getBoundingClientRect();
                const tr = document.querySelector('#appendixPages .bcs-table tr.bcs-mine');
                const tick = tr.querySelector('td.tick span');
                const after = getComputedStyle(tick, '::after').content;
                return {
                    inside: br.left >= cr.left - 1 && br.right <= cr.right + 1 && br.top >= cr.top - 1 && br.bottom <= cr.bottom + 1,
                    noOverlap: br.bottom <= nr.top + 1,
                    tick: after.indexOf('✓') >= 0
                };
            }""")
            check("BCS 배지 — 카드 안 · 이름과 안 겹침 · 체크표 ✓ 표시", [fit["inside"], fit["noOverlap"], fit["tick"]], [True, True, True])
            page.evaluate("() => document.querySelector('#appendixPages .sp-cat[data-appx-page=\"bcs-1\"]').scrollIntoView()")
            page.wait_for_timeout(250)
            page.screenshot(path=os.path.join(SHOTS, "bcs_screen_cat3.png"))
            page.click("#appendixToggle"); page.wait_for_timeout(350)

            # 저장 · 복원 — localStorage / JSON / 임시저장 / 초기화
            set_breed(page, "말티즈")
            page.fill('[data-k="wt"]', "5.4")
            page.select_option('[data-k="bcs"]', "7")
            page.wait_for_timeout(500)
            check("자동저장 — fields.bcs '7'", page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').fields.bcs"), "7")
            page.click("#btnMore"); page.wait_for_timeout(200)
            with page.expect_download() as dl:
                page.click("#btnSaveFile")
            jpath = os.path.join(SHOTS, "checkup_bcs_roundtrip.json")
            dl.value.save_as(jpath)
            payload_b = json.load(open(jpath, encoding="utf-8"))
            check("JSON 내보내기 — fields.bcs '7'", payload_b.get("fields", {}).get("bcs"), "7")
            page.keyboard.press("Escape"); page.wait_for_timeout(200)
            page.select_option('[data-k="bcs"]', "2")
            page.wait_for_timeout(80)
            check("JSON 불러오기 전 — 2/9 너무 마름", bcs_state(page)["cardName"], "너무 마름")
            page.set_input_files("#jsonInput", jpath)
            page.wait_for_timeout(700)
            jr = bcs_state(page)
            check("JSON 불러오기 — bcs '7' 복원 · 과체중 강조", [jr["value"], jr["cardName"], jr["badge"]], ["7", "과체중", "우리 아이 (BCS 7/9)"])

            page.fill('[data-k="pt_name"]', "BCS임시")
            page.select_option('[data-k="bcs"]', "8")
            page.wait_for_timeout(500)
            page.click("#btnTempSave")
            page.wait_for_selector("#cloudWrap:not([hidden])", timeout=5000)
            page.click("#cloudClose"); page.wait_for_timeout(900)
            page.select_option('[data-k="bcs"]', "1"); page.wait_for_timeout(80)
            check("임시저장 뒤 드롭다운 변경 — 1/9", bcs_state(page)["cardName"], "너무 마름")
            page.click("#btnTempList")
            page.wait_for_selector("#tmpList .arc-row", timeout=8000)
            page.wait_for_timeout(500)
            rowb = page.locator("#tmpList .arc-row", has_text="BCS임시").first
            check("임시저장 목록 — 'BCS임시' 행 있음", rowb.count(), 1)
            rowb.locator('button[data-act="load"]').click()
            page.wait_for_timeout(900)
            tr_ = bcs_state(page)
            check("임시저장 불러오기 — bcs '8' 복원 · 비만 강조", [tr_["value"], tr_["cardName"], tr_["badge"]], ["8", "비만", "우리 아이 (BCS 8/9)"])

            page.click("#btnMore"); page.wait_for_timeout(200)
            page.click("#btnReset"); page.wait_for_timeout(900)
            rs = bcs_state(page)
            check("초기화 — bcs '' · 강조 0 · 자동저장도 빈 값",
                  [rs["value"], rs["cards"], rs["row"], rs["rt"], rs["has"], rs["pill"],
                   page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || '{}').fields.bcs")],
                  ["", 0, -1, [], False, "", ""])

            # BCS PDF — 강아지 7/9 · 고양이 3/9 · 미선택
            page.fill('[data-k="pt_name"]', "몽치")
            page.fill('[data-k="wt"]', "5.4")
            set_breed(page, "말티즈")
            page.select_option('[data-k="bcs"]', "7")
            page.wait_for_timeout(400)
            pdf_bd, pages_bd, n_bd, over_bd = print_pdf(page, "bcs_dog7")
            bd_txt = "\n".join(pages_bd)
            print("저장:", pdf_bd, "(%d쪽)" % n_bd)
            check("BCS 강아지 7/9 PDF — 7쪽 · 넘침 0 · 빈 쪽 0", [n_bd, over_bd, all(len(x.strip()) > 150 for x in pages_bd)], [7, [], True])
            check("BCS 강아지 7/9 PDF — 1쪽 체중카드에 BCS 7/9 (선택 옵션 글자는 미포함)",
                  ["BCS 7/9" in pages_bd[0], "1/9 (매우 마름)" in pages_bd[0], "미선택" in pages_bd[0]], [True, False, False])
            bd_compact = re.sub(r"\s+", "", pages_bd[2])
            check("BCS 강아지 7/9 PDF — 3쪽 과체중 카드 우리 아이 (BCS 7/9) · 추천 관리",
                  ["우리아이(BCS7/9)" in bd_compact, pages_bd[2].count("추천 관리") == 1, "과체중" in pages_bd[2], "살을 빼야 할 때" in pages_bd[2]],
                  [True, True, True, True])
            check("BCS 강아지 7/9 PDF — 쪽번호 연속", page_numbers(page), ["%d / 7" % i for i in range(1, 8)])

            set_breed(page, "코리안숏헤어")
            page.select_option('[data-k="bcs"]', "3")
            page.wait_for_timeout(400)
            pdf_bc, pages_bc, n_bc, over_bc = print_pdf(page, "bcs_cat3")
            print("저장:", pdf_bc, "(%d쪽)" % n_bc)
            check("BCS 고양이 3/9 PDF — 6쪽 · 넘침 0 · 빈 쪽 0", [n_bc, over_bc, all(len(x.strip()) > 150 for x in pages_bc)], [6, [], True])
            bc_compact = re.sub(r"\s+", "", pages_bc[2])
            check("BCS 고양이 3/9 PDF — 1쪽 BCS 3/9 · 3쪽 마른 편 우리 아이 (BCS 3/9) · 추천 관리",
                  ["BCS 3/9" in pages_bc[0], "우리아이(BCS3/9)" in bc_compact, pages_bc[2].count("추천 관리") == 1, "마른 편" in pages_bc[2]],
                  [True, True, True, True])
            check("BCS 고양이 3/9 PDF — 쪽번호 연속", page_numbers(page), ["%d / 6" % i for i in range(1, 7)])

            set_breed(page, "말티즈")
            page.select_option('[data-k="bcs"]', "")
            page.wait_for_timeout(400)
            pdf_bn, pages_bn, n_bn, over_bn = print_pdf(page, "bcs_none")
            bn_appx = "\n".join(pages_bn[2:])
            check("BCS 미선택 PDF — 본문에 BCS X/9 없음 · 부록 강조 없음",
                  [n_bn, over_bn, re.findall(r"BCS [1-9]/9", pages_bn[0]), "우리 아이 (BCS" in bn_appx, "추천 관리" in bn_appx],
                  [7, [], [], False, False])

            # 화면 스크린샷 — 체중 카드 + 부록(강아지 BCS 7/9)
            page.fill('[data-k="wt"]', "5.4")
            page.select_option('[data-k="bcs"]', "7")
            page.wait_for_timeout(300)
            page.evaluate("() => window.scrollTo(0, 0)")
            page.screenshot(path=os.path.join(SHOTS, "bcs_screen_weightcard.png"))
            page.click("#appendixToggle"); page.wait_for_timeout(400)
            page.evaluate("() => document.querySelector('#appendixPages .sp-dog[data-appx-page=\"bcs-1\"]').scrollIntoView()")
            page.wait_for_timeout(250)
            page.screenshot(path=os.path.join(SHOTS, "bcs_screen_dog7.png"))
            page.click("#appendixToggle"); page.wait_for_timeout(300)
            page.evaluate("() => window.scrollTo(0, 0)")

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
