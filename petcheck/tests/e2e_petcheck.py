#!/usr/bin/env python3
"""펫체크 E2E 검사 — 390px 모바일 / 1440px 데스크톱.

확인 항목
  · 콘솔 오류 0, 가로 스크롤(오버플로) 0
  · 탭 3개 전환과 각 탭의 핵심 상호작용
  · 랜딩 페이지 2개 이상: 미니 계산기, CTA 링크, FAQ 구조화 데이터
  · 내부 링크가 실제 파일로 연결되는지

실행:  python3 petcheck/tests/e2e_petcheck.py
필요:  playwright(Python) + chromium
"""
import functools
import http.server
import json
import pathlib
import re
import socketserver
import sys
import threading
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve()
PET = HERE.parents[1]          # petcheck/
SERVE = PET.parent             # work/wc/
BASE_PATH = "/petcheck/"

fails = []
checks = 0


def ok(name, cond, extra=""):
    global checks
    checks += 1
    if not cond:
        fails.append(f"{name} {extra}".strip())


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(SERVE))
    handler.log_message = lambda *a, **k: None
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}{BASE_PATH}"


INIT = """
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { window.__copied = s; } } });
"""


def open_page(browser, width, base, path=""):
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.set_default_timeout(6000)
    page.errors = []
    page.on("console", lambda m: page.errors.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page.errors.append("pageerror: " + str(e)))
    page.add_init_script(INIT)
    page.goto(base + path, wait_until="networkidle")
    return page


def overflow(page):
    return page.evaluate("() => ({sw: document.documentElement.scrollWidth, w: innerWidth})")


def no_overflow(page, label, width):
    r = overflow(page)
    ok(f"{label}: 가로 오버플로 없음({width}px)", r["sw"] <= r["w"], r)


def test_app(browser, base, width):
    tag = f"[{width}]"
    page = open_page(browser, width, base)

    ok(f"{tag} title", "펫체크" in page.title())
    ok(f"{tag} 탭 3개", page.locator(".tab").count() == 3)
    no_overflow(page, f"{tag} 독성 탭", width)

    # ── 탭 1: 검색 → 항목 → 양 → 결과 ──
    page.fill("#q", "초콜릿")
    page.wait_for_timeout(150)
    names = page.eval_on_selector_all(".item", "els => els.map(e => e.dataset.item)")
    ok(f"{tag} 검색 결과에 다크초콜릿", "choco-dark" in names, names[:3])
    page.click('[data-item="choco-dark"]')
    page.fill("#wInput", "5")
    page.fill("#amtInput", "40")
    page.wait_for_timeout(250)
    ok(f"{tag} 40g/5kg → 병원 전화 구간", page.get_attribute(".result", "data-level") == "call")
    dose = page.inner_text(".r-dose")
    ok(f"{tag} 44mg/kg 표시", "44" in dose, dose)
    ok(f"{tag} 기준표 표시", "20mg/kg" in page.inner_text(".r-scale"))

    # 복사 버튼
    page.click("#copyResult")
    page.wait_for_timeout(120)
    copied = page.evaluate("() => window.__copied || ''")
    ok(f"{tag} 결과 복사", "펫체크" in copied and "다크초콜릿" in copied, copied[:40])

    # 종 변경 → 고양이도 같은 계산
    page.click('[data-panel="tox"] [data-species="cat"]')
    page.wait_for_timeout(150)
    ok(f"{tag} 고양이로 전환해도 결과 유지", page.locator(".result").count() == 1)

    # 포도 = 섭취량 무관 응급
    page.fill("#q", "포도")
    page.wait_for_timeout(150)
    page.click('[data-item="grape"]')
    page.wait_for_timeout(200)
    ok(f"{tag} 포도 → 즉시 응급", page.get_attribute(".result", "data-level") == "er")

    # 초콜릿 % 계산
    page.fill("#q", "")
    page.click('[data-cat="food"]')
    page.click('[data-item="choco-cocoa-pct"]')
    page.fill("#amtInput", "10")
    page.click('[data-pct="70"]')
    page.wait_for_timeout(200)
    ok(f"{tag} 코코아70% 10g → 경미", page.get_attribute(".result", "data-level") == "watch")

    # ── 탭 2: 트리아지 ──
    page.click('[data-tab="triage"]')
    page.wait_for_timeout(200)
    ok(f"{tag} 트리아지 카드 20개 이상", page.locator(".tcard").count() >= 20)
    no_overflow(page, f"{tag} 응급 탭", width)
    page.click('[data-triage="gdv"]')
    page.wait_for_timeout(250)
    detail = page.inner_text("#triageDetail")
    ok(f"{tag} GDV 상세 노출", "위 확장" in detail and "헛구역질" in detail, detail[:40])
    page.click('[data-sys="uro"]')
    page.wait_for_timeout(150)
    ok(f"{tag} 비뇨기 필터", page.locator(".tcard").count() >= 3)
    ok(f"{tag} 필터 후 FLUTD 카드", page.locator('[data-triage="flutd"]').count() == 1)

    # ── 탭 3: 칼로리 ──
    page.click('[data-tab="cal"]')
    page.wait_for_timeout(200)
    no_overflow(page, f"{tag} 칼로리 탭", width)
    page.click('[data-panel="cal"] [data-species="dog"]')
    page.wait_for_timeout(150)
    page.fill("#calWeight", "10")
    page.wait_for_timeout(200)
    out = page.inner_text("#calOut")
    ok(f"{tag} 10kg DER 630kcal", "630" in out, out[:60])
    ok(f"{tag} 10kg 물 550mL", "550" in out)
    page.select_option("#bcsSel", "8")
    page.wait_for_timeout(200)
    ok(f"{tag} BCS8 → 504kcal", "504" in page.inner_text("#calOut"))
    page.select_option("#bcsSel", "5")
    page.click('[data-cal="goal"][data-val="loss"]')
    page.wait_for_timeout(200)
    ok(f"{tag} 감량 모드 394kcal", "394" in page.inner_text("#calOut"))

    # 가이드 링크 6개
    ok(f"{tag} 가이드 카드 6개", page.locator(".gcard").count() == 6)

    # 내부 링크 존재 확인
    hrefs = page.eval_on_selector_all("a[href]", "els => els.map(a => a.getAttribute('href'))")
    missing = []
    for h in hrefs:
        if not h or h.startswith(("http", "mailto:", "#", "data:")):
            continue
        f = (PET / unquote(urlsplit(h).path)).resolve()
        if not f.is_file():
            missing.append(h)
    ok(f"{tag} 내부 링크 파일 존재", not missing, missing)

    ok(f"{tag} 콘솔 오류 0", not page.errors, page.errors[:3])
    page.close()


def test_landing(browser, base, width, slug, expect_level, cta_item):
    tag = f"[{width}] {slug}"
    page = open_page(browser, width, base, slug)
    ok(f"{tag} h1 있음", page.locator("h1").count() == 1)
    ok(f"{tag} 오버플로 없음", overflow(page)["sw"] <= width)
    ok(f"{tag} FAQ 6개 이상", page.locator(".faq details").count() >= 6)

    # 구조화 데이터
    raw = page.eval_on_selector_all('script[type="application/ld+json"]', "els => els.map(e => e.textContent)")
    ok(f"{tag} JSON-LD 1개", len(raw) == 1, len(raw))
    try:
        data = json.loads(raw[0])
        types = [n.get("@type") for n in data.get("@graph", [])]
        ok(f"{tag} FAQPage 스키마", "FAQPage" in types, types)
        ok(f"{tag} 스키마 질문 수 일치", len(data["@graph"][types.index("FAQPage")]["mainEntity"]) == page.locator(".faq details").count())
    except Exception as exc:  # noqa: BLE001
        ok(f"{tag} JSON-LD 파싱", False, str(exc))

    # 미니 계산기 (양이 필요한 페이지는 입력, 고정 등급은 즉시 결과)
    amount = page.locator("#lsAmt")
    if amount.count():
        amount.fill("40")
        page.wait_for_timeout(200)
    ok(f"{tag} 미니 계산기 결과", page.locator(".mini .result").count() == 1)
    ok(f"{tag} 기대 등급 {expect_level}", page.get_attribute(".mini .result", "data-level") == expect_level,
       page.get_attribute(".mini .result", "data-level"))

    href = page.get_attribute(".cta", "href")
    ok(f"{tag} CTA가 해당 항목으로 연결", cta_item in href, href)

    ok(f"{tag} 콘솔 오류 0", not page.errors, page.errors[:3])
    page.close()


def main():
    httpd, base = serve()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for width in (390, 1440):
                test_app(browser, base, width)
                test_landing(browser, base, width, "dog-chocolate.html", "call", "choco-dark")
                test_landing(browser, base, width, "cat-lily.html", "er", "lily")
                test_landing(browser, base, width, "dog-xylitol.html", "er", "xylitol")
            browser.close()
    finally:
        httpd.shutdown()

    print(f"\n검사 {checks}건 · 실패 {len(fails)}건")
    for f in fails:
        print("  ✗ " + f)
    if fails:
        sys.exit(1)
    print("✅ 펫체크 E2E 전부 통과 (390px · 1440px · 탭 3개 · 랜딩 3개)")


if __name__ == "__main__":
    main()
