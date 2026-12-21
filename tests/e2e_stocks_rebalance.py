#!/usr/bin/env python3
"""stocks.html 리밸런싱 · 배당 캘린더 검증 — PC(1440×900) · 모바일(390×844)

- 기존 탭(시세 보드·내 포트폴리오·ETF 비교·백테스트·FIRE) 보존 확인 (시세 78종목·ETF 59종·차트)
- 🎯 목표 비중 리밸런싱: 종목 추가 → 수량·현재가·목표 비중·환율·추가 투자금 입력,
  매수만 모드(부족분 비례 배분) vs 매도 포함 모드(정확히 목표 비중) 추천 금액·주수 계산 확인
- 📅 월별 배당 캘린더: 배당률(↔주당 배당금 자동 환산)·배당 주기, 12개월 막대 차트,
  월별 합계표(세전·세후·종목별), 연간 합계·세후 월평균, 세율 변경 반응, ETF 프리셋·보유 종목 불러오기
- 🎯 목표 비중 프리셋 ⚖️ 밸런스 성장형(지수 40 · 우량개별주 20 · 배당 15 · 단기채/현금 25) —
  VOO 24 · QQQM 14 · QLD 1 · SOXX 1 · 우량개별주 20 · SCHD 10 · JEPQ 5 · SGOV 25(합계 100%),
  보유 수량 유지·목표만 교체, 보유 개별주가 있으면 우량개별주 20% 균등 배분, 없으면 「우량개별주」 입력 칸
- localStorage(wcv.stocks.rebalance.v1) 새로고침 유지 · 계좌번호 등 개인정보 미저장
- 가로 넘침 0 · 콘솔/페이지 오류 0
"""
import json
import os
import pathlib
import re
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# 번들 라이브러리 (libnspr4 등 시스템 미설치분) — 없으면 무시
_lib_dirs = []
for _base in ("/workspace/work/browserlibs/root", "/workspace/debs/root"):
    _p = pathlib.Path(_base)
    if _p.exists():
        _lib_dirs += sorted({str(x.parent) for x in _p.rglob("*.so*")})
if _lib_dirs:
    _cur = os.environ.get("LD_LIBRARY_PATH", "")
    os.environ["LD_LIBRARY_PATH"] = ":".join(_lib_dirs + ([_cur] if _cur else []))

from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)
KEY = "wcv.stocks.rebalance.v1"

passed, failed = [], []


def check(label, cond, extra=""):
    ok = bool(cond)
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + ((" | " + str(extra)) if extra != "" else ""))


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def count(pg, sel):
    return pg.eval_on_selector_all(sel, "e => e.length")


def overflow(pg, scope):
    return pg.evaluate(
        """(scope) => {
          const vw = innerWidth, de = document.documentElement;
          const scrolls = el => {
            for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
              const cs = getComputedStyle(p);
              if (/(auto|scroll|hidden)/.test(cs.overflowX)) return true;
            }
            return false;
          };
          const bad = Array.from(document.querySelectorAll(scope + ' *')).filter(e => {
            const r = e.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) return false;
            return (r.right > vw + 1 || r.left < -1) && !scrolls(e);
          }).slice(0, 6).map(e => e.tagName + '.' + (typeof e.className === 'string' ? e.className : '') + '#' + e.id);
          return {sw: de.scrollWidth, cw: de.clientWidth, vw: vw, bad: bad};
        }""",
        scope,
    )


def rb_rows(pg):
    return pg.evaluate(
        """() => Array.from(document.querySelectorAll('#rbRows .rb-row')).map(el => ({
          tick: el.querySelector('.rb-tick').value,
          cur: el.querySelector('.rb-cur').value,
          qty: el.querySelector('.rb-qty').value,
          px: el.querySelector('.rb-px').value,
          tgt: +el.querySelector('.rb-tgt').value || 0
        }))"""
    )


def main():
    # ── 정적 소스 점검 ────────────────────────────────────────────────
    src = open(os.path.join(ROOT, "stocks.html"), encoding="utf-8").read()
    check("소스 — tab-rebal 섹션 존재", 'id="tab-rebal"' in src)
    check("소스 — 리밸런싱 탭 버튼 존재", 'data-tab="rebal"' in src)
    check("소스 — localStorage 키 " + KEY, KEY in src)
    check("소스 — 개인정보(사업자번호·이메일) 없음", "841-18-01967" not in src and "jglker4" not in src)
    check("소스 — 외부 CDN 링크 없음", not re.search(r"https?://", src.replace("http://www.w3.org", "")))
    my = open(os.path.join(ROOT, "my.html"), encoding="utf-8").read()
    check("my.html — 리밸런싱·배당 바로가기 링크", "stocks.html#rebal" in my)
    check("소스 — ⚖️ 밸런스 성장형 목표 비중 프리셋 존재",
          "밸런스 성장형" in src and "balance-growth" in src and "rbAllocPresets" in src)
    check("소스 — 계좌번호·실명·실제 총평가액 없음",
          all(x not in src for x in ("182-01-013100", "5억 8,270", "582,700,000", "박성수", "빅성수")))

    httpd, port = serve()
    url = "http://127.0.0.1:%d/stocks.html" % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])

        for label, vw, vh, mobile in [("PC 1440×900", 1440, 900, False), ("모바일 390×844", 390, 844, True)]:
            print("\n══════ %s ══════" % label)
            ctx = browser.new_context(
                viewport={"width": vw, "height": vh},
                device_scale_factor=1,
                is_mobile=mobile,
                has_touch=mobile,
            )
            pg = ctx.new_page()
            errs = []
            pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
            pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)

            pg.goto(url + "#rebal", wait_until="load")
            pg.wait_for_function("window.STOCKS_REBAL && window.STOCKS_BOARD && window.ETF_API")
            pg.wait_for_timeout(700)

            # 1) 새 탭 + 기존 탭 보존
            check(label + " — 리밸런싱 탭 활성", pg.evaluate("document.querySelector('#hubTabs .tab[data-tab=rebal]').classList.contains('on')"))
            check(label + " — tab-rebal 표시", pg.evaluate("!document.getElementById('tab-rebal').classList.contains('hide')"))
            tabs = pg.eval_on_selector_all("#hubTabs .tab", "e => e.map(x => x.dataset.tab)")
            check(label + " — 탭 6개 (기존 5 + 리밸런싱)", tabs == ["board", "port", "etf", "backtest", "fire", "rebal"], tabs)
            check(label + " — 시세 보드 78종목 렌더 유지", count(pg, "#list .item") == 78, count(pg, "#list .item"))
            check(label + " — ETF 비교 59종 렌더 유지", count(pg, "#etfGrid .etf") == 59 and pg.inner_text("#nEtf") == "59", count(pg, "#etfGrid .etf"))

            # 기존 탭 동작 스모크
            pg.click('#hubTabs .tab[data-tab="backtest"]')
            pg.wait_for_timeout(500)
            check(label + " — 백테스트 탭 결과 유지", count(pg, "#kpis .kpi") >= 4 and count(pg, "#yearTable tbody tr") >= 1, count(pg, "#kpis .kpi"))
            pg.click('#hubTabs .tab[data-tab="fire"]')
            pg.wait_for_timeout(500)
            check(label + " — FIRE 탭 차트(기존 배당 캘린더 포함) 유지", count(pg, "#calChart .col") == 12 and count(pg, "#fireKpis .mtile") >= 1, count(pg, "#calChart .col"))
            pg.click('#hubTabs .tab[data-tab="port"]')
            pg.wait_for_timeout(350)
            check(label + " — 내 포트폴리오 탭 유지", pg.query_selector("#portSummary") is not None and pg.query_selector("#holdList") is not None)
            pg.click('#hubTabs .tab[data-tab="rebal"]')
            pg.wait_for_timeout(450)
            check(label + " — 리밸런싱 탭 복귀", pg.evaluate("!document.getElementById('tab-rebal').classList.contains('hide')"))

            # 2) 첫 방문(샘플 상태)
            check(label + " — 샘플 포트폴리오 3종목", count(pg, "#rbRows .rb-row") == 3, count(pg, "#rbRows .rb-row"))
            check(label + " — 프리셋 8종 (SCHD·QQQM·JEPI·JEPQ·TLT·O·458730·458760)",
                  pg.eval_on_selector_all("#dcPresets .chip", "e => e.map(x => x.dataset.p)") == ["SCHD", "QQQM", "JEPI", "JEPQ", "TLT", "O", "458730", "458760"])
            check(label + " — 샘플 배당 차트 12개월", count(pg, "#dcChart .col") == 12)
            check(label + " — 샘플 월별 합계표 12행 + 합계", count(pg, "#dcMonthTable tbody tr") == 12 and count(pg, "#dcMonthTable tfoot tr") == 1)

            # 3) 비우고 결정론적 포트폴리오 입력
            pg.click("#rbClear")
            pg.wait_for_timeout(200)
            check(label + " — 비우기 후 행 0 · 빈 결과 안내", count(pg, "#rbRows .rb-row") == 0 and "포트폴리오가 비어 있습니다" in pg.inner_text("#rbResults"))
            pg.click("#rbAdd")
            pg.click("#rbAdd")
            pg.wait_for_timeout(200)
            check(label + " — 종목 추가 2행", count(pg, "#rbRows .rb-row") == 2)

            r0 = '#rbRows .rb-row[data-i="0"]'
            r1 = '#rbRows .rb-row[data-i="1"]'
            pg.fill(r0 + " .rb-tick", "테스트배당")
            pg.press(r0 + " .rb-tick", "Tab")
            pg.select_option(r0 + " .rb-cur", "KRW")
            pg.fill(r0 + " .rb-qty", "100")
            pg.fill(r0 + " .rb-px", "10000")
            pg.fill(r0 + " .rb-tgt", "50")

            pg.fill(r1 + " .rb-tick", "QQQM")
            pg.press(r1 + " .rb-tick", "Tab")
            pg.wait_for_timeout(250)
            check(label + " — 티커 QQQM 입력 시 통화·현재가 자동 채움",
                  pg.input_value(r1 + " .rb-cur") == "USD" and pg.input_value(r1 + " .rb-px") == "279.05",
                  (pg.input_value(r1 + " .rb-cur"), pg.input_value(r1 + " .rb-px")))
            pg.fill(r1 + " .rb-px", "200")
            pg.fill(r1 + " .rb-qty", "10")
            pg.fill(r1 + " .rb-tgt", "50")

            pg.fill("#rbFx", "1400")
            pg.fill("#rbCash", "140")
            pg.select_option("#rbMode", "buy")
            pg.wait_for_timeout(300)

            # 4) 매수만 모드: 현재 3,800,000원 · +1,400,000원 → 5,200,000원 / 50:50
            #    테스트배당(현재 100만, 부족 160만)에 추가 자금 전액 → 1,400,000원 = 140주
            kb = pg.inner_text("#rbKpis")
            check(label + " — 매수만: 현재 평가금액 ₩3,800,000", "₩3,800,000" in kb, kb[:120])
            check(label + " — 매수만: 투자 후 총액 ₩5,200,000", "₩5,200,000" in kb)
            check(label + " — 매수만: 매수 합계 ₩1,400,000", "매수 합계" in kb and "₩1,400,000" in kb)
            check(label + " — 매수만: 매도 합계 없음", "매도 합계" in kb and "없음" in kb)
            res0 = pg.inner_text('#rbResults .rb-res[data-i="0"]')
            res1 = pg.inner_text('#rbResults .rb-res[data-i="1"]')
            check(label + " — 매수만: 테스트배당 매수 ₩1,400,000 · 140주", "매수 ₩1,400,000 · 140주" in res0, res0[:160])
            check(label + " — 매수만: 테스트배당 현재 26.3% → 목표 50.0%", "현재 26.3%" in res0 and "목표 50.0%" in res0)
            check(label + " — 매수만: QQQM은 매수 없음(목표 초과 ₩200,000)", "매수 없음 · 목표 초과 ₩200,000" in res1, res1[:160])
            check(label + " — 매수만: QQQM 현재 73.7%", "현재 73.7%" in res1)

            # 5) 매도 포함 모드: 테스트배당 +1,600,000(160주) / QQQM -200,000(0.71주)
            pg.select_option("#rbMode", "both")
            pg.wait_for_timeout(300)
            res0 = pg.inner_text('#rbResults .rb-res[data-i="0"]')
            res1 = pg.inner_text('#rbResults .rb-res[data-i="1"]')
            kb = pg.inner_text("#rbKpis")
            check(label + " — 매도 포함: 테스트배당 매수 ₩1,600,000 · 160주", "매수 ₩1,600,000 · 160주" in res0, res0[:160])
            check(label + " — 매도 포함: QQQM 매도 ₩200,000 · 0.71주", "매도 ₩200,000 · 0.71주" in res1, res1[:160])
            check(label + " — 매도 포함: KPI 매수 ₩1,600,000 / 매도 ₩200,000", "₩1,600,000" in kb and "₩200,000" in kb)
            check(label + " — 매도 포함: 모드 설명 갱신", "매도 포함 모드" in pg.inner_text("#rbModeNote"))
            check(label + " — 목표 비중 합계 100% 표시", "목표 비중 합계 100%" in pg.inner_text("#rbSumHint"), pg.inner_text("#rbSumHint"))

            ov = overflow(pg, "#tab-rebal")
            check(label + " — 리밸런싱 결과 가로 넘침 0", ov["sw"] <= ov["cw"] and not ov["bad"], ov)

            # 6) localStorage 저장 + 새로고침 유지
            raw = pg.evaluate("() => localStorage.getItem('%s')" % KEY)
            saved = json.loads(raw) if raw else {}
            check(label + " — localStorage 저장(키 " + KEY + ")", bool(raw) and len(saved.get("rows", [])) == 2)
            check(label + " — 저장값 검증(mode both·cash 140·fx 1400)",
                  saved.get("mode") == "both" and saved.get("cash") == 140 and abs(saved.get("fx", 0) - 1400) < 1e-9)
            dump = json.dumps(saved, ensure_ascii=False)
            check(label + " — 계좌번호·비밀번호류 필드 없음", not re.search(r"account|acct|계좌|password|비밀번호", dump, re.I))

            pg.reload(wait_until="load")
            pg.wait_for_function("window.STOCKS_REBAL")
            pg.wait_for_timeout(600)
            check(label + " — 새로고침 후 리밸런싱 탭 유지", pg.evaluate("!document.getElementById('tab-rebal').classList.contains('hide')"))
            check(label + " — 새로고침 후 입력값 유지 (mode·cash·fx)",
                  pg.input_value("#rbMode") == "both" and pg.input_value("#rbCash") == "140" and pg.input_value("#rbFx") == "1400",
                  (pg.input_value("#rbMode"), pg.input_value("#rbCash"), pg.input_value("#rbFx")))
            check(label + " — 새로고침 후 종목 2행·값 유지",
                  count(pg, "#rbRows .rb-row") == 2
                  and pg.input_value(r1 + " .rb-qty") == "10" and pg.input_value(r1 + " .rb-px") == "200"
                  and pg.input_value(r1 + " .rb-tgt") == "50" and pg.input_value(r0 + " .rb-px") == "10000",
                  (pg.input_value(r1 + " .rb-qty"), pg.input_value(r1 + " .rb-px"), pg.input_value(r1 + " .rb-tgt")))
            check(label + " — 새로고침 후 계산 결과 유지", "매수 ₩1,600,000 · 160주" in pg.inner_text('#rbResults .rb-res[data-i="0"]'))

            # 7) 배당 캘린더 설정: 테스트배당 4% 분기(1·4·7·10), QQQM 1% 월배당
            check(label + " — 종목별 배당 설정 2행", count(pg, "#dcSettings .dc-set") == 2, count(pg, "#dcSettings .dc-set"))
            s0 = '#dcSettings .dc-set[data-i="0"]'
            s1 = '#dcSettings .dc-set[data-i="1"]'
            pg.fill(s0 + " .dc-yld", "4")
            pg.select_option(s0 + " .dc-cycle", "q1")
            pg.wait_for_timeout(200)
            check(label + " — 배당률 4% → 주당 배당금 자동 환산 ₩400", pg.input_value(s0 + " .dc-dps") == "400", pg.input_value(s0 + " .dc-dps"))
            pg.fill(s1 + " .dc-yld", "1")
            pg.select_option(s1 + " .dc-cycle", "monthly")
            pg.wait_for_timeout(250)
            check(label + " — 배당률 1% → 주당 배당금 $2 자동 환산", pg.input_value(s1 + " .dc-dps") == "2", pg.input_value(s1 + " .dc-dps"))

            # 연 68,000원 = 테스트배당 40,000(1·4·7·10월 10,000씩) + QQQM 28,000(매월 2,333.33)
            # 세후 15.4% → 57,528원 · 월평균 4,794원 · 가장 큰 달 1월 12,333원
            dk = pg.inner_text("#dcKpis")
            check(label + " — 연간 예상 배당금(세전) ₩68,000", "₩68,000" in dk, dk[:140])
            check(label + " — 세후 연 배당 ₩57,528", "₩57,528" in dk)
            check(label + " — 세후 월평균 ₩4,794", "₩4,794" in dk)
            check(label + " — 가장 큰 달 1월 ₩12,333", "1월" in dk and "₩12,333" in dk, dk[-120:])
            check(label + " — 12개월 막대 차트 12개", count(pg, "#dcChart .col .bar") == 12)
            bars = pg.evaluate("() => Array.from(document.querySelectorAll('#dcChart .col .bar')).map(b => parseFloat(b.style.height))")
            check(label + " — 막대 12개 모두 > 0 · 1월이 가장 높음", len(bars) == 12 and all(h > 0 for h in bars) and bars[0] > bars[1], bars[:4])
            check(label + " — 월별 합계표 12행 + 합계행", count(pg, "#dcMonthTable tbody tr") == 12 and count(pg, "#dcMonthTable tfoot tr") == 1)
            m1 = pg.inner_text("#dcMonthTable tbody tr:nth-child(1)")
            m2 = pg.inner_text("#dcMonthTable tbody tr:nth-child(2)")
            check(label + " — 1월 합계 ₩12,333 · 세후 ₩10,434", "1월" in m1 and "₩12,333" in m1 and "₩10,434" in m1, m1)
            check(label + " — 1월 상세: 테스트배당 ₩10,000 + QQQM ₩2,333", "테스트배당 ₩10,000" in m1 and "QQQM ₩2,333" in m1, m1)
            check(label + " — 2월: QQQM만 ₩2,333 (테스트배당 없음)", "2월" in m2 and "₩2,333" in m2 and "QQQM" in m2 and "테스트배당" not in m2, m2)
            tf = pg.inner_text("#dcMonthTable tfoot")
            check(label + " — 합계행 세전 ₩68,000 · 세후 ₩57,528", "₩68,000" in tf and "₩57,528" in tf, tf)
            check(label + " — 종목별 연간 배당 카드 2개", count(pg, "#dcStockList .dc-stock") == 2)
            sl0 = pg.inner_text('#dcStockList .dc-stock[data-i="0"]')
            sl1 = pg.inner_text('#dcStockList .dc-stock[data-i="1"]')
            check(label + " — 테스트배당: 1·4·7·10월 · 연 ₩40,000", "1·4·7·10월" in sl0 and "₩40,000" in sl0, sl0[:120])
            check(label + " — QQQM: 매월 · 연 ₩28,000", "매월" in sl1 and "₩28,000" in sl1, sl1[:120])
            check(label + " — 배당월 마크: 테스트배당 4개 · QQQM 12개",
                  count(pg, '#dcStockList .dc-stock[data-i="0"] .mbs i.on') == 4 and count(pg, '#dcStockList .dc-stock[data-i="1"] .mbs i.on') == 12,
                  (count(pg, '#dcStockList .dc-stock[data-i="0"] .mbs i.on'), count(pg, '#dcStockList .dc-stock[data-i="1"] .mbs i.on')))

            # 세율 변경 반응 (0% → 세후 = 세전)
            pg.fill("#dcTax", "0")
            pg.wait_for_timeout(200)
            dk0 = pg.inner_text("#dcKpis")
            check(label + " — 세율 0% → 세후 연 배당 = ₩68,000", dk0.count("₩68,000") >= 2, dk0[:140])
            pg.fill("#dcTax", "15.4")
            pg.wait_for_timeout(200)
            check(label + " — 세율 15.4% 복원 → 세후 ₩57,528", "₩57,528" in pg.inner_text("#dcKpis"))

            pg.screenshot(path=os.path.join(SHOTS, "e2e_stocks_rebalance_%s.png" % ("mobile" if mobile else "pc")), full_page=True)

            # 8) 새로고침 후 배당 설정도 유지
            pg.reload(wait_until="load")
            pg.wait_for_function("window.STOCKS_REBAL")
            pg.wait_for_timeout(500)
            check(label + " — 새로고침 후 배당 설정 유지 (4% · q1 / 1% · monthly)",
                  pg.input_value(s0 + " .dc-yld") == "4" and pg.input_value(s0 + " .dc-cycle") == "q1"
                  and pg.input_value(s1 + " .dc-yld") == "1" and pg.input_value(s1 + " .dc-cycle") == "monthly",
                  (pg.input_value(s0 + " .dc-yld"), pg.input_value(s0 + " .dc-cycle"), pg.input_value(s1 + " .dc-yld"), pg.input_value(s1 + " .dc-cycle")))
            check(label + " — 새로고침 후 배당 합계 유지 ₩68,000", "₩68,000" in pg.inner_text("#dcKpis"))

            # 9) ETF 프리셋: SCHD 원클릭 채움 → 분기(3·6·9·12) · 배당률 · live 현재가
            pg.click('#dcPresets .chip[data-p="SCHD"]')
            pg.wait_for_timeout(300)
            check(label + " — SCHD 프리셋: 종목 3행 추가", count(pg, "#rbRows .rb-row") == 3 and pg.input_value('#rbRows .rb-row[data-i="2"] .rb-tick') == "SCHD")
            sp = '#dcSettings .dc-set[data-i="2"]'
            yld_v = float(pg.input_value(sp + " .dc-yld") or 0)
            check(label + " — SCHD 프리셋: 배당 주기 q3 · 배당률·현재가 채움",
                  pg.input_value(sp + " .dc-cycle") == "q3" and yld_v > 2.5
                  and pg.input_value('#rbRows .rb-row[data-i="2"] .rb-px') != "" and pg.input_value('#rbRows .rb-row[data-i="2"] .rb-cur') == "USD",
                  (yld_v, pg.input_value(sp + " .dc-cycle"), pg.input_value('#rbRows .rb-row[data-i="2"] .rb-px')))
            check(label + " — SCHD 프리셋 칩 활성 표시", pg.evaluate("document.querySelector('#dcPresets .chip[data-p=SCHD]').classList.contains('on')"))
            pg.click('#rbRows .rb-row[data-i="2"] .rb-del')
            pg.wait_for_timeout(200)
            check(label + " — 종목 삭제 → 2행 · 프리셋 비활성",
                  count(pg, "#rbRows .rb-row") == 2 and not pg.evaluate("document.querySelector('#dcPresets .chip[data-p=SCHD]').classList.contains('on')"))

            # 10) 내 보유 종목 불러오기 (시세 보드 wcv.stocks.v2 보유 종목에서)
            pg.evaluate("""() => {
              localStorage.setItem('wcv.stocks.v2', JSON.stringify({
                fav: ['SCHD', 'AAPL'], holdings: {SCHD: {qty: 100, avg: 30}, AAPL: {qty: 10, avg: 200}},
                custom: [], sort: 'fav', group: 'all', cur: null
              }));
            }""")
            pg.reload(wait_until="load")
            pg.wait_for_function("window.STOCKS_REBAL && window.STOCKS_BOARD")
            pg.wait_for_timeout(500)
            pg.click("#rbImport")
            pg.wait_for_timeout(400)
            ticks = pg.eval_on_selector_all("#rbRows .rb-row .rb-tick", "e => e.map(x => x.value)")
            tgts = pg.eval_on_selector_all("#rbRows .rb-row .rb-tgt", "e => e.map(x => +x.value)")
            check(label + " — 보유 종목 불러오기: SCHD·AAPL 2종목", sorted(ticks) == ["AAPL", "SCHD"], ticks)
            check(label + " — 불러오기 목표 비중 합계 100%", abs(sum(tgts) - 100) < 1e-6, tgts)
            check(label + " — 불러오기 안내 문구", "불러왔습니다" in pg.inner_text("#rbMsg"))
            check(label + " — 불러오기 후 배당 설정에 종목 표시", count(pg, "#dcSettings .dc-set") == 2)

            # 11) ⚖️ 밸런스 성장형 목표 비중 프리셋 (지수 40 · 개별주 20 · 배당 15 · 단기채 25)
            check(label + " — 목표 비중 프리셋 칩 1개(밸런스 성장형)",
                  pg.eval_on_selector_all("#rbAllocPresets .chip", "e => e.map(x => x.dataset.a)") == ["balance-growth"]
                  and "밸런스 성장형" in pg.inner_text("#rbAllocPresets"))
            alnote = pg.inner_text("#rbAllocNote")
            check(label + " — 프리셋 안내에 지수 40 · 우량개별주 20 · 배당 15 · 단기채 25 비율 표기",
                  all(x in alnote for x in ("지수 40%", "우량개별주 20%", "배당 15%", "단기채·현금 25%")), alnote[:160])
            check(label + " — 적용 전 프리셋 비활성",
                  not pg.evaluate("document.querySelector('#rbAllocPresets .chip').classList.contains('on')"))

            # 보유 종목(SCHD 100 · AAPL 10) 불러온 상태에서 적용 → 수량·시세 유지, 목표만 교체
            pg.click('#rbAllocPresets .chip[data-a="balance-growth"]')
            pg.wait_for_timeout(500)
            rr = rb_rows(pg)
            by_t = {r["tick"]: r for r in rr}
            want = {"VOO": 24, "QQQM": 14, "QLD": 1, "SOXX": 1, "SCHD": 10, "JEPQ": 5, "SGOV": 25, "AAPL": 20}
            check(label + " — 프리셋 적용: 지수 3 + 개별주 AAPL + 배당 2 + 단기채 SGOV 8종",
                  set(by_t) == set(want) and len(rr) == 8, sorted(by_t))
            check(label + " — 프리셋 적용: 목표 24/14/1/1/10/5/25 + 개별주 20 (합계 100%)",
                  all(abs(by_t.get(t, {}).get("tgt", -1) - v) < 1e-6 for t, v in want.items())
                  and abs(sum(r["tgt"] for r in rr) - 100) < 1e-6, [(r["tick"], r["tgt"]) for r in rr])
            check(label + " — 프리셋 적용: 합계 힌트 100%", "목표 비중 합계 100%" in pg.inner_text("#rbSumHint"), pg.inner_text("#rbSumHint"))
            check(label + " — 프리셋 적용: 기존 보유 수량 유지(SCHD 100 · AAPL 10)",
                  by_t["SCHD"]["qty"] == "100" and by_t["AAPL"]["qty"] == "10",
                  (by_t["SCHD"]["qty"], by_t["AAPL"]["qty"]))
            check(label + " — 프리셋 적용: 새 종목 현재가 자동 채움(VOO 670.7 · QQQM 279.05 · QLD 77.1)",
                  abs(float(by_t["VOO"]["px"] or 0) - 670.7) < 1e-6
                  and abs(float(by_t["QQQM"]["px"] or 0) - 279.05) < 1e-6
                  and abs(float(by_t["QLD"]["px"] or 0) - 77.1) < 1e-6
                  and by_t["VOO"]["cur"] == "USD" and by_t["SGOV"]["cur"] == "USD",
                  (by_t["VOO"]["px"], by_t["QQQM"]["px"], by_t["QLD"]["px"], by_t["SGOV"]["cur"]))
            check(label + " — 프리셋 적용: 보유 개별주 1종에 우량개별주 20% 배분 · 「우량개별주」 칸 없음",
                  "우량개별주" not in by_t and "개별주 1종" in pg.inner_text("#rbMsg"), pg.inner_text("#rbMsg")[:200])
            check(label + " — 프리셋 적용: 칩 활성 표시",
                  pg.evaluate("document.querySelector('#rbAllocPresets .chip').classList.contains('on')"))
            check(label + " — 프리셋 적용: 배당 설정 8종 · SGOV 월배당",
                  count(pg, "#dcSettings .dc-set") == 8
                  and pg.evaluate("""() => {
                    const s = Array.from(document.querySelectorAll('#dcSettings .dc-set'))
                      .find(e => e.querySelector('b').textContent.startsWith('SGOV'));
                    return !!s && s.querySelector('.dc-cycle').value === 'monthly' && s.querySelector('.dc-yld').value !== '';
                  }"""))

            # 비우고 프리셋 → 개별주가 없으면 「우량개별주」 20% 입력 칸으로 남김
            pg.click("#rbClear")
            pg.wait_for_timeout(200)
            pg.click('#rbAllocPresets .chip[data-a="balance-growth"]')
            pg.wait_for_timeout(400)
            rr2 = rb_rows(pg)
            by2 = {r["tick"]: r for r in rr2}
            want2 = {"VOO": 24, "QQQM": 14, "QLD": 1, "SOXX": 1, "우량개별주": 20, "SCHD": 10, "JEPQ": 5, "SGOV": 25}
            check(label + " — 빈 포트폴리오 + 프리셋: 「우량개별주」 입력 칸 포함 8종",
                  set(by2) == set(want2) and len(rr2) == 8, sorted(by2))
            check(label + " — 빈 포트폴리오 + 프리셋: 목표 비중 합계 100%",
                  all(abs(by2.get(t, {}).get("tgt", -1) - v) < 1e-6 for t, v in want2.items())
                  and abs(sum(r["tgt"] for r in rr2) - 100) < 1e-6, [(r["tick"], r["tgt"]) for r in rr2])
            bi = [r["tick"] for r in rr2].index("우량개별주")
            check(label + " — 「우량개별주」 행 라벨 표시",
                  "우량개별주 · 핵심 우량주 직접 입력" in pg.inner_text('#rbRows .rb-row[data-i="%d"] .rb-nm' % bi),
                  pg.inner_text('#rbRows .rb-row[data-i="%d"] .rb-nm' % bi))
            pg.screenshot(path=os.path.join(SHOTS, "e2e_stocks_rebalance_preset_%s.png" % ("mobile" if mobile else "pc")), full_page=True)

            # 새로고침 유지 · 직접 수정 시 비활성 · 재적용 복원
            pg.reload(wait_until="load")
            pg.wait_for_function("window.STOCKS_REBAL")
            pg.wait_for_timeout(500)
            rr3 = rb_rows(pg)
            check(label + " — 새로고침 후 프리셋 종목 8종·목표 비중 유지",
                  len(rr3) == 8 and {r["tick"]: r["tgt"] for r in rr3} == want2,
                  [(r["tick"], r["tgt"]) for r in rr3])
            check(label + " — 새로고침 후 프리셋 칩 활성 유지",
                  pg.evaluate("document.querySelector('#rbAllocPresets .chip').classList.contains('on')"))
            pg.fill('#rbRows .rb-row[data-i="0"] .rb-tgt', "20")
            pg.wait_for_timeout(250)
            check(label + " — 목표 비중 직접 수정 시 프리셋 칩 비활성",
                  not pg.evaluate("document.querySelector('#rbAllocPresets .chip').classList.contains('on')"))
            pg.click('#rbAllocPresets .chip[data-a="balance-growth"]')
            pg.wait_for_timeout(350)
            rr4 = rb_rows(pg)
            check(label + " — 프리셋 재적용 → 합계 100%·8종 복원",
                  len(rr4) == 8 and abs(sum(r["tgt"] for r in rr4) - 100) < 1e-6
                  and {r["tick"]: r["tgt"] for r in rr4} == want2,
                  [(r["tick"], r["tgt"]) for r in rr4])

            # 12) 최종 넘침·오류
            ov = overflow(pg, "#tab-rebal")
            check(label + " — 최종 가로 넘침 0 (문서·리밸런싱 탭)", ov["sw"] <= ov["cw"] and not ov["bad"], ov)
            check(label + " — 콘솔·페이지 오류 0", len(errs) == 0, errs[:4])
            ctx.close()

        browser.close()
    httpd.shutdown()

    print("\n결과: %d 통과 / %d 실패" % (len(passed), len(failed)))
    if failed:
        print("실패 목록:")
        for f in failed:
            print("  - " + f)
        sys.exit(1)


if __name__ == "__main__":
    main()
