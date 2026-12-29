#!/usr/bin/env python3
"""스태프 메인 허브(staff.html) 발송 대기 알림 — 검진서·심장보고서 완료(발송 대기) 배너·카드 배지·탭 제목·30초 폴링·고대비 강조.

python3 tests/e2e_staff_pending_alert.py
로컬 http 서버 + Playwright Chromium. Supabase 는 가짜 서버로 가로챈다(실제 외부 요청 없음).

확인 항목
 1) 검진 2건(done & !sent) + 심장 1건(done & !sent) + 발송 완료 1건 + 작성 중 1건
    → 배너 합계 3건(검진 2 · 심장 1), 큰 숫자 배지 3, 환자명 미리보기(발송 완료·작성 중 이름은 제외), 카드 배지(2, 1), 탭 제목 (3)
    → 경량 조회만: 검진 RPC checkup_draft_list(p_limit 200) · 심장 select=id,revision,summary (payload·memo 없음)
    → 고대비 경고 톤: 배너 3px 빨간 테두리·빨강/주황 헤더·22px 제목·라이브 점·지속 펄스, 44px 열기 버튼, 카드 .has-pending(3px)
    → 스크롤 따라오는 sticky 스트립(#pendingSticky) — 총건수·종류별·열기 링크
    → 모든 텍스트 WCAG AA 대비 ≥ 4.5:1
 2) 30초 폴링에서 0건으로 바뀌면 배너·배지·sticky 숨김, .has-pending 제거, 탭 제목 복원
 3) 폴링에서 대기 건수가 1 → 2 로 늘면 new-alert 강조 + 토스트 1회 (같은 수가 유지되면 다시 울리지 않음)
 4) 로그아웃 상태(토큰 없음) → 콘솔 오류 0 · 알림 숨김 · Supabase 요청 0
 5) API 실패(500) → 페이지 정상 동작(검색 OK) · pageerror 0 · 콘솔 오류 폭발 없음 · 알림 숨김
 6) 360 / 673 / 1440 가로 넘침 0 · 이름 7건은 5명 + '외 2명' · 스크린샷 downloads/staff-pending-alert-1440.png
 7) 심장만 발송 대기 → 심장 카드만 .has-pending · sticky 열기 링크 heart-report.html
 8) 스크롤 고정(sticky top = topbar bottom 59px, 겹침 0) · 스트립 클릭 → 맨 위 배너로 · 인쇄 숨김 · prefers-reduced-motion 펄스 중지
 9) 강조 스크린샷 downloads/staff-pending-loud-1440.png / staff-pending-loud-360.png
"""
import json
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright, expect


ROOT = Path(__file__).resolve().parents[1]
DOWNLOADS = Path(__file__).resolve().parents[3] / "downloads"
DB = "https://jalkyairkabcnkovpgrb.supabase.co"
SUPA_HOST = "jalkyairkabcnkovpgrb.supabase.co"
PUBLISH_KEY = "sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN"
SHARED = "wecare-checkup-cloud-v1"
STAFF_ID = "00000000-0000-4000-8000-000000000077"
TOKEN = "mock-staff-access"
TITLE = "위케어 스태프 · 위케어동물의료센터"

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + str(detail) + "]") if detail and not cond else ""), bool(cond), True)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def checkup_row(rid, name, done, sent, at, updated):
    return {"id": rid, "row_name": name, "draft_name": name, "age": "4세", "date_key": "2026-12-28",
            "chart_no": "0001", "at_ms": at, "photos_skipped": False, "updated_at": updated,
            "taken_at": updated, "photo_count": 3, "done": done,
            "done_at": at if done else None, "sent": sent, "sent_at": at if sent else None}


def heart_row(n, name, done, sent, at):
    rid = "%08d-1111-4111-8111-111111111111" % n
    return {"id": rid, "revision": "%08d-2222-4222-8222-222222222222" % n,
            "summary": {"name": name, "chartNo": "0002", "owner": "", "birth": "2021-01-01", "age": "5세",
                        "sex": "M", "species": "dog", "breed": "", "date": "2026-12-28",
                        "visitIds": ["v-%d" % n], "historyCount": 1, "photos": 2, "at": at,
                        "sample": False, "done": done, "sent": sent, "sentAt": at if sent else 0}}


class FakeSupabase:
    def __init__(self, origin):
        self.origin = origin
        self.checkup = []
        self.heart = []
        self.fail_checkup = False
        self.fail_heart = False
        self.calls = []
        self.bad = []

    def headers(self):
        return {
            "access-control-allow-origin": self.origin,
            "access-control-allow-headers": "authorization,apikey,content-type,prefer,x-client-info,x-supabase-api-version",
            "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        }

    def reply(self, route, status, body):
        route.fulfill(status=status, headers=self.headers(), body=json.dumps(body, ensure_ascii=False))

    def intercept(self, route):
        req = route.request
        url = req.url
        if url.startswith(self.origin + "/"):
            return route.continue_()
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.netloc != SUPA_HOST:
            self.bad.append("unexpected host " + url)
            return route.abort()
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=self.headers(), body="")
        path, query, body = parts.path, parts.query, req.post_data or ""
        self.calls.append({"method": req.method, "path": path, "query": query, "body": body,
                           "auth": req.headers.get("authorization", ""), "apikey": req.headers.get("apikey", "")})
        if req.headers.get("apikey", "") != PUBLISH_KEY:
            self.bad.append("apikey " + req.headers.get("apikey", ""))
        if path == "/rest/v1/rpc/is_staff":
            if req.headers.get("authorization", "") != "Bearer " + TOKEN:
                return self.reply(route, 401, {"message": "bad token"})
            return self.reply(route, 200, True)
        if path == "/rest/v1/rpc/checkup_draft_list":
            try:
                data = json.loads(body or "{}")
            except Exception:
                data = {}
            if req.method != "POST" or data.get("p_limit") != 200:
                self.bad.append("checkup RPC " + body)
            if "memo" in query or "payload" in query or "photos" in query:
                self.bad.append("checkup heavy query " + query)
            if self.fail_checkup:
                return self.reply(route, 500, {"message": "forced failure"})
            return self.reply(route, 200, self.checkup)
        if path == "/rest/v1/heart_report_drafts":
            if req.method != "GET":
                self.bad.append("heart method " + req.method)
            q = parse_qs(query)
            if (q.get("select") or [""])[0] != "id,revision,summary":
                self.bad.append("heart select " + query)
            if "payload" in query or "memo" in query:
                self.bad.append("heart heavy query " + query)
            if self.fail_heart:
                return self.reply(route, 500, {"message": "forced failure"})
            return self.reply(route, 200, self.heart)
        if path == "/rest/v1/checklist_daily":
            return self.reply(route, 200, [])
        if path in ("/rest/v1/staff", "/auth/v1/user"):
            return self.reply(route, 200, [] if path.startswith("/rest/") else {"id": STAFF_ID})
        if path == "/auth/v1/token":
            return self.reply(route, 400, {"error_description": "not used"})
        self.bad.append("unexpected path " + path)
        return self.reply(route, 404, {"message": "unknown"})

    def count(self, path):
        return sum(1 for c in self.calls if c["path"] == path)


def session_script():
    cfg = {"url": DB, "anonKey": "mock-anon", "session": {
        "access_token": TOKEN, "refresh_token": "mock-refresh", "expires_at": 2399999999,
        "user": {"id": STAFF_ID, "email": "mock@example.invalid"}}}
    return "try{localStorage.setItem('%s', %s);}catch(e){}" % (SHARED, json.dumps(json.dumps(cfg)))


def open_page(browser, fake, *, session=True, clock=False, width=1440, height=920):
    ctx = browser.new_context(viewport={"width": width, "height": height}, service_workers="block")
    ctx.route("**/*", fake.intercept)
    ctx.route_web_socket("wss://" + SUPA_HOST + "/**", lambda ws: None)
    if session:
        ctx.add_init_script(session_script())
    page = ctx.new_page()
    page.set_default_timeout(8000)
    logs = []
    page.on("pageerror", lambda err: logs.append(("pageerror", str(err))))
    page.on("console", lambda msg: logs.append(("console-error", msg.text)) if msg.type == "error" else None)
    page.on("dialog", lambda dialog: (logs.append(("dialog", dialog.message)), dialog.dismiss()))
    if clock:
        page.clock.install()
    page.goto(fake.origin + "/staff.html", wait_until="load")
    return ctx, page, logs


def script_errors(logs):
    """브라우저가 자동으로 남기는 네트워크 상태 로그(Failed to load resource)가 아닌 콘솔 오류."""
    return [text for kind, text in logs if kind == "console-error" and not text.startswith("Failed to load resource")]


def page_errors(logs):
    return [text for kind, text in logs if kind == "pageerror"]


def wait_for(page, predicate, timeout=4.0):
    # page.wait_for_timeout 으로 Playwright 이벤트 루프를 돌려야 가짜 서버의 route 핸들러가 실행된다.
    end = time.time() + timeout
    while time.time() < end:
        if predicate():
            return True
        page.wait_for_timeout(100)
    return predicate()


def rgb(hex_color):
    h = hex_color.lstrip("#")
    return [int(h[i:i + 2], 16) for i in (0, 2, 4)]


def luminance(c):
    def lin(v):
        v = v / 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])


def contrast(a, b):
    la, lb = luminance(a), luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


# 배경 그라데이션은 가장 밝은 끝(대비가 가장 낮아지는 끝)까지 모두 검사한다.
BANNER_HEADER_BG = ["#dc2626", "#c2410c"]
CARD_BG = ["#c2410c", "#b91c1c", "#991b1b"]
STICKY_BG = ["#991b1b", "#b91c1c", "#a12a10"]
CONTRAST_PAIRS = [
    ("배너 제목", "#pendingTotal", "color", BANNER_HEADER_BG),
    ("배너 환자명 칩", ".pa-names", "color", ["#ffffff"]),
    ("배너 종류 라벨", ".pa-kind-label", "color", ["#ffffff"]),
    ("배너 검진 건수", "#pendingCheckupCount", "color", ["#ffffff"]),
    ("배너 심장 건수", "#pendingHeartCount", "color", ["#ffffff"]),
    ("배너 열기 버튼", ".pa-open", "color", ["#b91c1c"]),
    ("배너 큰 숫자", "#pendingBigNum", "color", ["#ffffff"]),
    ("배너 새로고침", ".pa-refresh", "color", ["#ffffff"]),
    ("카드 검진 배지", '[data-pending-badge="checkup"]', "color", ["#dc2626"]),
    ("카드 심장 배지", '[data-pending-badge="heart"]', "color", ["#dc2626"]),
    ("검진 카드 제목", '.primary-tools a[href="checkup.html"] b', "color", CARD_BG),
    ("검진 카드 설명", '.primary-tools a[href="checkup.html"] small', "color", CARD_BG),
    ("심장 카드 제목", ".primary-tools a.heart-report b", "color", CARD_BG),
    ("심장 카드 설명", ".primary-tools a.heart-report small", "color", CARD_BG),
    ("sticky 총건수", "#pendingStickyTotal", "color", STICKY_BG),
    ("sticky 종류별", "#pendingStickyDetail", "color", STICKY_BG),
    ("sticky 열기 버튼", ".ps-open", "color", ["#ffffff"]),
]


def check_contrast(page):
    def parse(c):
        return [int(float(x)) for x in c.replace("rgb(", "").replace(")", "").split(",")[:3]]
    for label, sel, prop, bgs in CONTRAST_PAIRS:
        got = page.evaluate("""([sel, prop]) => { const e = document.querySelector(sel);
            if (!e) return null; const c = getComputedStyle(e); const r = e.getBoundingClientRect();
            return { v: c[prop], w: r.width, h: r.height }; }""", [sel, prop])
        if not got:
            check(label + " 대비 요소 보임", False, True)
            continue
        # display:none 인 요소(예: 모바일에서 숨는 카드 설명)도 선언된 색은 계산할 수 있으므로 그대로 검사한다.
        fg = parse(got["v"])
        worst = min(contrast(fg, rgb(bg)) for bg in bgs)
        check_true(label + " WCAG AA 대비 ≥ 4.5", worst >= 4.5, "%.2f %s" % (worst, got["v"]))


def loud_checks(page, width):
    """고대비 경고 강조 — 배너·카드 .has-pending·배지·sticky 스트립."""
    banner_css = page.eval_on_selector("#pendingAlert", """el => { const c = getComputedStyle(el); return {
        border: c.borderTopWidth, borderColor: c.borderTopColor, bg: c.backgroundColor,
        shadow: c.boxShadow, anim: c.animationName, pos: c.position }; }""")
    check("%d 배너 3px 테두리" % width, banner_css["border"], "3px")
    check("%d 배너 빨강 테두리(#b91c1c)" % width, banner_css["borderColor"], "rgb(185, 28, 28)")
    check("%d 배너 경고 배경(#fff4ee — 연노랑 탈피)" % width, banner_css["bg"], "rgb(255, 244, 238)")
    check_true("%d 배너 그림자" % width, "px" in banner_css["shadow"] and banner_css["shadow"] != "none", banner_css["shadow"])
    check_true("%d 배너 지속 글로우 펄스" % width, "paGlow" in banner_css["anim"], banner_css["anim"])

    head_css = page.eval_on_selector("#pendingAlert .pa-top", "el => { const c = getComputedStyle(el); return [c.backgroundImage, c.color]; }")
    check_true("%d 헤더 빨강~주황 그라데이션" % width, "rgb(220, 38, 38)" in head_css[0] and "rgb(194, 65, 12)" in head_css[0], head_css[0])
    check("%d 헤더 글씨 흰색" % width, head_css[1], "rgb(255, 255, 255)")

    live = page.eval_on_selector(".pa-live", "el => { const c = getComputedStyle(el); const a = getComputedStyle(el, '::after'); return [c.width, c.height, c.borderRadius, a.animationName, a.borderTopColor]; }")
    check_true("%d 라이브 점 원형 + 깜빡임 펄스" % width, live[0] == "14px" and live[2] == "50%" and live[3] == "paLive" and live[4] == "rgb(255, 255, 255)", str(live))

    big = page.eval_on_selector("#pendingBigNum", "el => { const c = getComputedStyle(el); return [el.textContent, c.fontSize, c.fontWeight, c.color]; }")
    check("%d 큰 숫자 값" % width, big[0], "3")
    check_true("%d 큰 숫자 24~28px 굵게" % width, 24 <= float(big[1].replace("px", "")) <= 28 and int(big[2]) >= 800, str(big))
    check("%d 큰 숫자 흰 배지 위 빨강" % width, big[3], "rgb(185, 28, 28)")

    tot = page.eval_on_selector("#pendingTotal", "el => { const c = getComputedStyle(el); return [c.fontSize, c.fontWeight]; }")
    tot_px = float(tot[0].replace("px", ""))
    check_true("%d 제목 %s 굵게(데스크톱 22 / 모바일 20)" % (width, tot[0]),
               int(tot[1]) >= 800 and (19 <= tot_px <= 20 if width <= 520 else 22 <= tot_px <= 24), str(tot))

    names = page.eval_on_selector("#pendingNames", "el => { const c = getComputedStyle(el); return [c.backgroundColor, c.color, c.fontWeight]; }")
    check_true("%d 환자명 흰 칩 + 진한 빨강 글씨" % width, names[0] == "rgb(255, 255, 255)" and names[1] == "rgb(127, 29, 29)" and int(names[2]) >= 700, str(names))

    opens = page.eval_on_selector_all(".pa-open", "els => els.map(a => { const r = a.getBoundingClientRect(); const c = getComputedStyle(a); return [Math.round(r.height), parseFloat(c.minHeight), c.fontSize, c.fontWeight, c.backgroundColor, c.color]; })")
    check_true("%d 열기 버튼 44px 이상 · 굵은 흰 글씨 · 빨강 배경" % width,
               len(opens) == 2 and all(o[0] >= 44 and o[1] >= 44 and int(o[3]) >= 800 and o[4] == "rgb(185, 28, 28)" and o[5] == "rgb(255, 255, 255)" for o in opens), str(opens))

    # 카드 .has-pending — 발송 대기가 있는 두 카드에만
    cards = page.evaluate("""() => [...document.querySelectorAll('.primary-tools>a')].map(a => {
        const c = getComputedStyle(a); return [a.getAttribute('href'), a.classList.contains('has-pending'), c.borderTopWidth, c.borderTopColor, c.backgroundImage, c.animationName]; })""")
    pending_cards = [c for c in cards if c[1]]
    check_true("%d .has-pending 정확히 검진·심장 두 카드" % width, sorted(c[0] for c in pending_cards) == ["checkup.html", "heart-report.html"], str([c[0] for c in pending_cards]))
    check_true("%d .has-pending 카드 3px 주황 테두리 + 뜨거운 그라데이션 + 글로우" % width,
               all(c[2] == "3px" and c[3] == "rgb(253, 186, 116)" and "linear-gradient" in c[4] and "rgb(194, 65, 12)" in c[4] and "cardGlow" in c[5] for c in pending_cards),
               str(pending_cards))
    plain = [c for c in cards if not c[1]]
    check_true("%d 대기 없는 카드는 그대로(1px 테두리 유지)" % width, len(plain) >= 2 and all(c[2] == "1px" for c in plain), str([(c[0], c[2]) for c in plain]))

    badges = page.eval_on_selector_all("[data-pending-badge]", """els => els.map(b => { const c = getComputedStyle(b); const r = b.getBoundingClientRect(); return [b.textContent, c.fontSize, c.fontWeight, c.backgroundColor, c.color, c.paddingTop + ' ' + c.paddingLeft, Math.round(r.height), c.borderRadius]; })""")
    check_true("%d 카드 배지 고대비 빨강+흰 글씨 14px 800 넉넉한 패딩" % width,
               len(badges) == 2 and all(b[1] == "14px" and int(b[2]) >= 800 and b[3] == "rgb(220, 38, 38)" and b[4] == "rgb(255, 255, 255)" and b[5] == "6px 14px" and b[6] >= 28 and b[7] == "999px" for b in badges), str(badges))
    check("%d 배지 문구" % width, sorted(b[0] for b in badges), ["발송 대기 1", "발송 대기 2"])

    # sticky 스트립
    st = page.eval_on_selector("#pendingSticky", """el => { const c = getComputedStyle(el); const r = el.getBoundingClientRect(); return {
        hidden: el.hidden, pos: c.position, top: c.top, z: c.zIndex, bg: c.backgroundImage, total: document.getElementById('pendingStickyTotal').textContent,
        detail: document.getElementById('pendingStickyDetail').textContent, open: document.getElementById('pendingStickyOpen').getAttribute('href'),
        w: r.width, h: r.height, overflow: el.scrollWidth - el.clientWidth }; }""")
    check("%d sticky 표시" % width, st["hidden"], False)
    check("%d sticky position:sticky · top 59px(topbar 아래) · z 190" % width, [st["pos"], st["top"], st["z"]], ["sticky", "59px", "190"])
    check("%d sticky 총건수" % width, st["total"], "발송 대기 보고서 3건")
    check("%d sticky 종류별" % width, st["detail"], "검진 2건 · 심장 1건")
    check("%d sticky 열기 링크(검진 우선)" % width, st["open"], "checkup.html")
    check("%d sticky 가로 넘침 0" % width, st["overflow"], 0)
    check_true("%d sticky 빨강 스트립 배경" % width, "rgb(153, 27, 27)" in st["bg"] and "rgb(185, 28, 28)" in st["bg"], st["bg"])
    check_contrast(page)


def pending_three(fake):
    fake.checkup = [
        checkup_row("c1", "뽀삐", True, False, 1766898000000, "2026-12-28T08:00:00Z"),
        checkup_row("c2", "초코", True, False, 1766897000000, "2026-12-28T07:50:00Z"),
        checkup_row("c3", "몽이", True, True, 1766896000000, "2026-12-28T07:40:00Z"),      # 이미 발송 완료
        checkup_row("c4", "콩이", False, False, 1766895000000, "2026-12-28T07:30:00Z"),    # 작성 중
    ]
    fake.heart = [
        heart_row(11, "보리", True, False, 1766899000000),    # 발송 대기
        heart_row(12, "두부", True, True, 1766894000000),     # 이미 발송 완료
        heart_row(13, "루루", False, False, 1766893000000),   # 작성 중
    ]


def scenario_main(browser, origin):
    print("\n1) 검진 2 + 심장 1 발송 대기 → 배너·미리보기·카드 배지·탭 제목 / 2) 0건 폴링")
    fake = FakeSupabase(origin)
    pending_three(fake)
    ctx, page, logs = open_page(browser, fake, clock=True)
    banner = page.locator("#pendingAlert")
    expect(banner).to_be_visible()
    check("배너 합계 3건", page.inner_text("#pendingTotal").strip(), "발송 대기 보고서 3건")
    names = page.inner_text("#pendingNames").strip()
    check("환자명 미리보기(발송 완료·작성 중 제외)", names, "뽀삐 · 초코 · 보리")
    check_true("미리보기에 발송 완료·작성 중 이름 없음", not any(n in names for n in ("몽이", "콩이", "두부", "루루")), names)
    kind_checkup = page.locator('#pendingAlert [data-pending-kind="checkup"]')
    kind_heart = page.locator('#pendingAlert [data-pending-kind="heart"]')
    check_true("배너 검진 2건", kind_checkup.is_visible() and "건강검진" in kind_checkup.inner_text()
               and page.inner_text("#pendingCheckupCount").strip() == "2건", kind_checkup.inner_text())
    check_true("배너 심장 1건", kind_heart.is_visible() and "심장보고서" in kind_heart.inner_text()
               and page.inner_text("#pendingHeartCount").strip() == "1건", kind_heart.inner_text())
    open_links = page.eval_on_selector_all("#pendingAlert a.pa-open", "els => els.map(a => a.getAttribute('href'))")
    check("열기 직통 버튼", open_links, ["checkup.html", "heart-report.html"])
    check_true("열기 버튼 보임", page.locator('#pendingAlert a.pa-open[href="checkup.html"]').is_visible()
               and page.locator('#pendingAlert a.pa-open[href="heart-report.html"]').is_visible())
    b_checkup = page.locator('.primary-tools a[href="checkup.html"] [data-pending-badge="checkup"]')
    b_heart = page.locator('.primary-tools a[href="heart-report.html"] [data-pending-badge="heart"]')
    check_true("카드 배지 — 건강검진 발송 대기 2", b_checkup.is_visible() and b_checkup.inner_text().strip() == "발송 대기 2",
               b_checkup.inner_text() if b_checkup.count() else "missing")
    check_true("카드 배지 — 심장보고서 발송 대기 1", b_heart.is_visible() and b_heart.inner_text().strip() == "발송 대기 1",
               b_heart.inner_text() if b_heart.count() else "missing")
    title = page.title()
    check_true("탭 제목 (3)", title == "(3) " + TITLE, title)
    loud_checks(page, 1440)

    rpc = [c for c in fake.calls if c["path"] == "/rest/v1/rpc/checkup_draft_list"]
    hr = [c for c in fake.calls if c["path"] == "/rest/v1/heart_report_drafts"]
    check_true("검진 RPC 경량 조회(p_limit 200)", bool(rpc) and json.loads(rpc[0]["body"]) == {"p_limit": 200},
               rpc[0]["body"] if rpc else "no RPC call")
    check_true("심장 목록 경량 조회(select=id,revision,summary · payload 없음)",
               bool(hr) and "select=id,revision,summary" in hr[0]["query"] and "payload" not in hr[0]["query"]
               and "memo" not in hr[0]["query"], hr[0]["query"] if hr else "no heart call")
    check("가짜 서버 계약 위반 없음", fake.bad, [])
    check("1) pageerror 없음", page_errors(logs), [])
    check("1) 콘솔 오류 없음", script_errors(logs), [])
    check("1) 팝업/다이얼로그 없음", [k for k, _ in logs if k == "dialog"], [])

    # 2) 폴링에서 모두 발송 완료로 바뀌면 0건 → 배너·배지 숨김, 제목 복원
    fake.checkup = [checkup_row("c3", "몽이", True, True, 1766896000000, "2026-12-28T07:40:00Z")]
    fake.heart = [heart_row(12, "두부", True, True, 1766894000000)]
    before = fake.count("/rest/v1/rpc/checkup_draft_list")
    page.clock.fast_forward(30000)
    expect(banner).to_be_hidden()
    check_true("30초 폴링이 다시 조회함", fake.count("/rest/v1/rpc/checkup_draft_list") > before)
    check("0건 — 배너 숨김", banner.is_visible(), False)
    check("0건 — 카드 배지 숨김", [b_checkup.is_visible(), b_heart.is_visible()], [False, False])
    check("0건 — .has-pending 제거", page.locator(".primary-tools>a.has-pending").count(), 0)
    check("0건 — sticky 숨김", page.locator("#pendingSticky").is_visible(), False)
    check("0건 — 큰 숫자 0", page.inner_text("#pendingBigNum"), "0")
    check("0건 — 탭 제목 복원", page.title(), TITLE)
    check("2) pageerror 없음", page_errors(logs), [])
    ctx.close()


def scenario_increase(browser, origin):
    print("\n3) 폴링에서 1 → 2 로 늘면 new-alert 강조 + 토스트 1회")
    fake = FakeSupabase(origin)
    fake.checkup = [checkup_row("c1", "뽀삐", True, False, 1766898000000, "2026-12-28T08:00:00Z")]
    fake.heart = [heart_row(11, "보리", False, False, 1766899000000)]
    ctx, page, logs = open_page(browser, fake, clock=True)
    banner = page.locator("#pendingAlert")
    expect(banner).to_be_visible()
    check("처음엔 1건", page.inner_text("#pendingTotal").strip(), "발송 대기 보고서 1건")
    check_true("첫 조회에는 강조 없음", "new-alert" not in (banner.get_attribute("class") or ""),
               banner.get_attribute("class"))
    check_true("첫 조회에는 토스트 없음", "show" not in (page.get_attribute("#toast", "class") or ""))

    fake.checkup.append(checkup_row("c2", "초코", True, False, 1766897000000, "2026-12-28T07:50:00Z"))
    before = fake.count("/rest/v1/rpc/checkup_draft_list")
    page.clock.fast_forward(30000)
    page.wait_for_function("() => document.getElementById('pendingTotal').textContent === '발송 대기 보고서 2건'")
    check_true("폴링 뒤 2건", fake.count("/rest/v1/rpc/checkup_draft_list") > before)
    check("배지 2", page.locator('[data-pending-badge="checkup"]').inner_text().strip(), "발송 대기 2")
    check("탭 제목 (2)", page.title(), "(2) " + TITLE)
    check("큰 숫자 2", page.inner_text("#pendingBigNum"), "2")
    check("sticky 총건수 2건", page.inner_text("#pendingStickyTotal"), "발송 대기 보고서 2건")
    check("sticky 종류별 — 검진만", page.inner_text("#pendingStickyDetail"), "검진 2건")
    check_true("new-alert 강조 클래스", "new-alert" in (banner.get_attribute("class") or ""), banner.get_attribute("class"))
    check_true("토스트 표시", "show" in (page.get_attribute("#toast", "class") or "")
               and "2건" in page.inner_text("#toast") and "늘었" in page.inner_text("#toast"), page.inner_text("#toast"))

    # 같은 수가 유지되는 다음 폴링에서는 다시 울리지 않는다
    before = fake.count("/rest/v1/rpc/checkup_draft_list")
    page.clock.fast_forward(30000)
    check_true("다음 폴링 조회됨", wait_for(page, lambda: fake.count("/rest/v1/rpc/checkup_draft_list") > before))
    page.wait_for_timeout(300)
    check_true("같은 수 유지 → 강조 사라짐", "new-alert" not in (banner.get_attribute("class") or ""), banner.get_attribute("class"))
    check_true("같은 수 유지 → 토스트 숨김", "show" not in (page.get_attribute("#toast", "class") or ""),
               page.get_attribute("#toast", "class"))
    check_true("토스트 숨김 뒤 문구만 남음", "2건" in page.text_content("#toast"), page.text_content("#toast"))
    check("3) pageerror 없음", page_errors(logs), [])
    ctx.close()


def scenario_logged_out(browser, origin):
    print("\n4) 로그아웃 상태(토큰 없음)")
    fake = FakeSupabase(origin)
    pending_three(fake)
    ctx, page, logs = open_page(browser, fake, session=False)
    page.wait_for_timeout(900)
    check("알림 숨김", page.locator("#pendingAlert").is_visible(), False)
    check("카드 배지 숨김", page.locator("[data-pending-badge]:visible").count(), 0)
    check("로그아웃 — sticky 숨김", page.locator("#pendingSticky").is_visible(), False)
    check("로그아웃 — .has-pending 없음", page.locator(".has-pending").count(), 0)
    check("탭 제목 원래대로", page.title(), TITLE)
    check("Supabase 요청 0", fake.calls, [])
    check("pageerror 0", page_errors(logs), [])
    check("콘솔 오류 0", script_errors(logs), [])
    check("팝업/다이얼로그 0", [k for k, _ in logs if k == "dialog"], [])
    check_true("페이지 본문 정상", page.locator("h1").is_visible() and "위케어" in page.inner_text("h1"))
    ctx.close()


def scenario_failure(browser, origin):
    print("\n5) API 실패(500)")
    fake = FakeSupabase(origin)
    pending_three(fake)
    fake.fail_checkup = fake.fail_heart = True
    ctx, page, logs = open_page(browser, fake)
    expect(page.locator("#staffSearch")).to_be_visible()
    wait_for(page, lambda: fake.count("/rest/v1/heart_report_drafts") >= 1 and fake.count("/rest/v1/rpc/checkup_draft_list") >= 1)
    page.wait_for_timeout(500)
    check("500 — 알림 숨김", page.locator("#pendingAlert").is_visible(), False)
    check("500 — 카드 배지 숨김", page.locator("[data-pending-badge]:visible").count(), 0)
    check("500 — sticky 숨김", page.locator("#pendingSticky").is_visible(), False)
    check("500 — .has-pending 없음", page.locator(".has-pending").count(), 0)
    check("500 — 탭 제목 원래대로", page.title(), TITLE)
    check("pageerror 0", page_errors(logs), [])
    check("스크립트 콘솔 오류 0", script_errors(logs), [])
    check("팝업/다이얼로그 0", [k for k, _ in logs if k == "dialog"], [])
    page.fill("#staffSearch", "심초음파")
    results = page.locator("#staffResults a")
    check_true("검색 정상 동작", results.count() >= 1 and "심장 보고서" in results.first.inner_text(),
               results.first.inner_text() if results.count() else "no result")
    check("가짜 서버 계약 위반 없음", fake.bad, [])
    ctx.close()


def scenario_widths(browser, origin):
    print("\n6) 360 / 673 / 1440 가로 넘침 0 · 이름 미리보기 상한 · 스크린샷")
    for width in (360, 673, 1440):
        fake = FakeSupabase(origin)
        pending_three(fake)
        ctx, page, logs = open_page(browser, fake, width=width, height=920)
        expect(page.locator("#pendingAlert")).to_be_visible()
        expect(page.locator('#pendingAlert a.pa-open[href="heart-report.html"]')).to_be_visible()
        sw = page.evaluate("document.documentElement.scrollWidth")
        iw = page.evaluate("window.innerWidth")
        check("%d 가로 넘침 0" % width, sw <= iw, True)
        box = page.eval_on_selector("#pendingAlert", "el => { const r = el.getBoundingClientRect(); return [r.left, r.right]; }")
        check_true("%d 배너가 화면 안" % width, box[0] >= -1 and box[1] <= iw + 1, str(box))
        badge_ok = page.evaluate("""() => [...document.querySelectorAll('[data-pending-badge]')].every(b => {
            const r = b.getBoundingClientRect(); return b.hidden || (r.left >= -1 && r.right <= innerWidth + 1); })""")
        check_true("%d 카드 배지 화면 안" % width, badge_ok)
        st_box = page.eval_on_selector("#pendingSticky", "el => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.top]; }")
        check_true("%d sticky 화면 안(가로)" % width, st_box[0] >= -1 and st_box[1] <= iw + 1, str(st_box))
        card_ok = page.evaluate("""() => [...document.querySelectorAll('.has-pending')].every(a => {
            const r = a.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; })""")
        check_true("%d 강조 카드 화면 안" % width, card_ok)
        check("%d 콘솔 오류 없음" % width, script_errors(logs), [])
        if width == 1440:
            DOWNLOADS.mkdir(parents=True, exist_ok=True)
            shot = DOWNLOADS / "staff-pending-alert-1440.png"
            page.screenshot(path=str(shot))
            check_true("스크린샷 저장", shot.is_file() and shot.stat().st_size > 10000, str(shot))
            print("   screenshot:", shot)
        if width == 360:
            # 이름 7건 → 앞 5명 + '외 2명', 넘침 없음
            fake.checkup = [checkup_row("L%d" % i, "아주긴이름견%d호" % i, True, False, 1766898000000 + i, "2026-12-28T08:00:00Z")
                            for i in range(7)]
            fake.heart = []
            page.click("#pendingRefresh")
            page.wait_for_function("() => document.getElementById('pendingTotal').textContent === '발송 대기 보고서 7건'")
            preview = page.inner_text("#pendingNames").strip()
            check_true("이름 7건 → 5명 + 외 2명", preview.endswith("외 2명") and preview.count(" · ") == 4, preview)
            check_true("긴 이름도 넘침 없음",
                       page.evaluate("document.documentElement.scrollWidth") <= page.evaluate("window.innerWidth"))
            check("새로고침 뒤 pageerror 없음", page_errors(logs), [])
        ctx.close()


def scenario_heart_only(browser, origin):
    print("\n7) 심장보고서만 발송 대기 → 심장 카드만 .has-pending · sticky 링크 heart-report")
    fake = FakeSupabase(origin)
    fake.checkup = [checkup_row("c3", "몽이", True, True, 1766896000000, "2026-12-28T07:40:00Z")]  # 발송 완료
    fake.heart = [heart_row(11, "보리", True, False, 1766899000000)]
    ctx, page, logs = open_page(browser, fake)
    expect(page.locator("#pendingAlert")).to_be_visible()
    check("심장만 — 총 1건", page.inner_text("#pendingTotal"), "발송 대기 보고서 1건")
    check("심장만 — 큰 숫자 1", page.inner_text("#pendingBigNum"), "1")
    check_true("심장만 — 심장 카드만 .has-pending", page.evaluate("""() => [...document.querySelectorAll('.primary-tools>a.has-pending')].map(a => a.getAttribute('href'))""") == ["heart-report.html"])
    check("심장만 — 검진 배지 숨김", page.locator('[data-pending-badge="checkup"]').is_visible(), False)
    check_true("심장만 — 검진 배지 남지 않음", page.inner_text('[data-pending-badge="checkup"]') == "" if page.locator('[data-pending-badge="checkup"]').count() else True)
    check("심장만 — sticky 종류별", page.inner_text("#pendingStickyDetail"), "심장 1건")
    check("심장만 — sticky 열기 → heart-report.html", page.get_attribute("#pendingStickyOpen", "href"), "heart-report.html")
    check_true("심장만 — 검진 종류 행 숨김", page.locator('#pendingAlert [data-pending-kind="checkup"]').is_hidden())
    check("심장만 — console 오류 없음", script_errors(logs), [])
    ctx.close()


def scenario_sticky(browser, origin):
    print("\n8) 스크롤 고정 sticky · 클릭 점프 · 인쇄 숨김 · reduced-motion · 강조 스크린샷")
    fake = FakeSupabase(origin)
    pending_three(fake)
    ctx, page, logs = open_page(browser, fake, width=1440, height=920)
    expect(page.locator("#pendingAlert")).to_be_visible()
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    shot = DOWNLOADS / "staff-pending-loud-1440.png"
    page.screenshot(path=str(shot))
    check_true("데스크톱 강조 스크린샷 저장", shot.is_file() and shot.stat().st_size > 10000, str(shot))

    page.evaluate("window.scrollTo({ top: 1400, behavior: 'instant' })")
    page.wait_for_timeout(250)
    geo = page.evaluate("""() => { const t = document.querySelector('.topbar').getBoundingClientRect();
        const s = document.querySelector('#pendingSticky').getBoundingClientRect();
        const b = document.querySelector('#pendingAlert').getBoundingClientRect();
        return { topbarBottom: t.bottom, stickyTop: s.top, stickyBottom: s.bottom, bannerBottom: b.bottom, scrollY: scrollY, vh: innerHeight }; }""")
    check_true("스크롤 1400 — 배너는 화면 밖", geo["scrollY"] > 1000 and geo["bannerBottom"] < 0, str(geo))
    check("스티키 top = topbar bottom(59)", round(geo["stickyTop"]), 59)
    check_true("스티키가 topbar와 겹치지 않고 화면 안", geo["stickyTop"] >= geo["topbarBottom"] - 0.5 and geo["stickyBottom"] < geo["vh"], str(geo))
    check_true("스크롤 중에도 sticky 텍스트 보임", page.locator("#pendingStickyTotal").is_visible() and "3건" in page.inner_text("#pendingStickyTotal"))
    sticky_shot = DOWNLOADS / "staff-pending-loud-1440-scrolled.png"
    page.screenshot(path=str(sticky_shot))

    page.click("#pendingStickyJump")
    jumped = wait_for(page, lambda: page.evaluate("window.scrollY") == 0, timeout=3.0)
    check_true("sticky 글자 클릭 → 맨 위로 이동", jumped, page.evaluate("window.scrollY"))
    check_true("맨 위 — 배너 다시 보임", page.locator("#pendingAlert").is_visible() and page.eval_on_selector("#pendingAlert", "el => el.getBoundingClientRect().top") >= 59)
    check_true("배너로 포커스 이동", page.evaluate("document.activeElement && document.activeElement.id") == "pendingAlert", page.evaluate("document.activeElement && document.activeElement.id"))

    page.emulate_media(media="print")
    check_true("인쇄 — 배너·배지·sticky 숨김",
               page.locator("#pendingAlert").is_hidden() and page.locator("#pendingSticky").is_hidden()
               and page.locator('[data-pending-badge="checkup"]').is_hidden())
    page.emulate_media(media="screen")
    check("8) pageerror 없음", page_errors(logs), [])
    check("8) 콘솔 오류 없음", script_errors(logs), [])
    ctx.close()

    # 모바일 360 강조 스크린샷
    fake = FakeSupabase(origin)
    pending_three(fake)
    ctx, page, logs = open_page(browser, fake, width=360, height=780)
    expect(page.locator("#pendingAlert")).to_be_visible()
    shot360 = DOWNLOADS / "staff-pending-loud-360.png"
    page.screenshot(path=str(shot360))
    check_true("모바일 강조 스크린샷 저장", shot360.is_file() and shot360.stat().st_size > 10000, str(shot360))
    loud_checks(page, 360)
    page.evaluate("window.scrollTo({ top: 1300, behavior: 'instant' })")
    page.wait_for_timeout(250)
    geo = page.evaluate("""() => { const t = document.querySelector('.topbar').getBoundingClientRect();
        const s = document.querySelector('#pendingSticky').getBoundingClientRect();
        return { topbarBottom: t.bottom, stickyTop: s.top, stickyBottom: s.bottom, vh: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth }; }""")
    check("360 스크롤 — 스티키 top 59", round(geo["stickyTop"]), 59)
    check_true("360 스크롤 — 스티키 겹침 0 · 가로 넘침 0", geo["stickyTop"] >= geo["topbarBottom"] - 0.5 and geo["stickyBottom"] < geo["vh"] and geo["sw"] <= geo["iw"], str(geo))
    page.screenshot(path=str(DOWNLOADS / "staff-pending-loud-360-scrolled.png"))
    check("360 pageerror 없음", page_errors(logs), [])
    ctx.close()

    # prefers-reduced-motion: reduce → 지속 펄스 정지
    fake = FakeSupabase(origin)
    pending_three(fake)
    ctx = browser.new_context(viewport={"width": 1440, "height": 920}, service_workers="block", reduced_motion="reduce")
    ctx.route("**/*", fake.intercept)
    ctx.route_web_socket("wss://" + SUPA_HOST + "/**", lambda ws: None)
    ctx.add_init_script(session_script())
    page = ctx.new_page()
    page.goto(fake.origin + "/staff.html", wait_until="load")
    expect(page.locator("#pendingAlert")).to_be_visible()
    anim = page.evaluate("""() => {
        const a = getComputedStyle(document.getElementById('pendingAlert')).animationName;
        const b = getComputedStyle(document.querySelector('.primary-tools>a.has-pending')).animationName;
        const c = getComputedStyle(document.querySelector('.pa-live'), '::after');
        const d = getComputedStyle(document.querySelector('.ps-live')).animationName;
        return [a, b, c.animationName, d]; }""")
    check("reduced-motion — 배너·카드·라이브점·sticky 점 펄스 정지", anim, ["none", "none", "none", "none"])
    ctx.close()


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    origin = "http://127.0.0.1:%d" % httpd.server_port
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            scenario_main(browser, origin)
            scenario_increase(browser, origin)
            scenario_logged_out(browser, origin)
            scenario_failure(browser, origin)
            scenario_widths(browser, origin)
            scenario_heart_only(browser, origin)
            scenario_sticky(browser, origin)
            browser.close()
    finally:
        httpd.shutdown()
    print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + " | ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
