#!/usr/bin/env python3
"""검진·심장 보고서 ☁️ 자동 동기화 4대 개선 E2E 검증 (2026-12-27).

실행: python3 tests/e2e_cloud_share_sync.py

Supabase Auth/PostgREST 는 Playwright route 로 가짜 서버를 세워 가로챈다(실제 Supabase 에는 아무 것도 보내지 않는다).
환자·보호자 데이터는 전부 합성(가짜)이다. 확인 항목

 A) 검진서 로그인 창 간소화 — 주소·키 기본값이 미리 들어 있고 일반 흐름은 이메일·비밀번호만 (고급 설정은 접힌 details)
 B) 미연결 상태 임시저장 → 기기에 먼저 저장 + 로그인 안내 창이 바로 뜬다 · 로그인하면 방금 저장한 초안이 바로 올라간다
 C) 로그인 직후 기기 보관 초안 자동 업로드 — 클라우드에 없는 non-auto 초안만(자동저장 제외), 같은 원격이 있으면 덮지 않음,
    중복 실행(in-flight guard)에도 한 번만 올림, 목록 열기·새로고침(cloudSync)에도 중복 없음
 D) 심장 보고서에서 로그인 → 공용 칸(wecare-checkup-cloud-v1)에 세션 저장(anonKey 포함) · 예전 단독 칸(OWN) 정리 →
    검진서가 이어 받음(열린 탭은 storage 이벤트로 즉시) · 반대 방향(검진서 로그인 → 심장 보고서)도 이어 받음
 E) 심장 보고서 기기 보관 초안 자동 업로드 — non-sample만(예시 제외), pending 초안 재시도, 중복 없음, 충돌 시 새 사본 보존
 F) 해제 동작 — 심장 보고서 '연동 끄기'(OWN='off')는 심장 보고서만 · 검진서 해제는 공용 로그인 자체를 해제(둘 다 미연결)
 G) 토큰 갱신은 세션이 들어 있는 칸(SHARED)에 안전하게 쓰고 anonKey·url 을 보존
"""
import json
import os
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8917

BASE_URL = "https://jalkyairkabcnkovpgrb.supabase.co"     # 기본값으로 들어 있는 위케어 Supabase 주소
PUBLIC_KEY = "sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN"
EMAIL = "staff@wecare.test"
PW = "fake-pass-2026"
USER_ID = "11111111-2222-3333-4444-555555555555"
CHECKUP_MIME = "application/vnd.wecare.checkup-draft+json"
SHARED = "wecare-checkup-cloud-v1"
OWN = "wecare-heart-cloud-v1"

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


# ── 가짜 Supabase ─────────────────────────────────────────────────────────
ATT = {}        # attachments 행 (검진서 초안) id → row
HR = {}         # heart_report_drafts 행 id → row
LOG = []        # REST 요청 기록
AUTH = []       # Auth 요청 기록
DEVICE_CALLS = []   # 기기 승인 API(관리 사이트) 요청 기록 — 이 시험에서는 승인하지 않는 기기로 응답한다
TOKEN = {"n": 1}
FAIL = {"attachments_post": False, "heart_patch": False}

CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization,apikey,content-type,prefer,x-client-info,x-supabase-api-version",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
}


def reply(route, status, body):
    txt = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
    route.fulfill(status=status, headers=dict(CORS, **{"content-type": "application/json; charset=utf-8"}), body=txt)


def session_body():
    TOKEN["n"] += 1
    return {"access_token": "AT-%d" % TOKEN["n"], "refresh_token": "RT-%d" % TOKEN["n"],
            "token_type": "bearer", "expires_in": 3600, "user": {"id": USER_ID, "email": EMAIL}}


def on_auth(route, request):
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS, body="")
    u = urlparse(request.url)
    q = parse_qs(u.query)
    grant = (q.get("grant_type") or [""])[0]
    if u.path.endswith("/logout"):
        AUTH.append({"grant": "logout", "host": u.netloc, "ok": True})
        return route.fulfill(status=204, headers=CORS, body="")
    if u.path.endswith("/user"):
        # 예전 공용 세션에 user.id 가 없을 때 심장 보고서가 신원을 확인하는 경로
        return reply(route, 200, {"id": USER_ID, "email": EMAIL})
    data = {}
    try:
        data = json.loads(request.post_data or "{}")
    except Exception:
        pass
    if grant == "password":
        ok = data.get("email") == EMAIL and data.get("password") == PW
        AUTH.append({"grant": grant, "host": u.netloc, "ok": ok, "apikey": request.headers.get("apikey", "")})
        if not ok:
            return reply(route, 400, {"error_description": "Invalid login credentials"})
        return reply(route, 200, session_body())
    if grant == "refresh_token":
        ok = str(data.get("refresh_token") or "").startswith("RT-")
        AUTH.append({"grant": grant, "host": u.netloc, "ok": ok})
        if not ok:
            return reply(route, 400, {"error_description": "Invalid Refresh Token"})
        return reply(route, 200, session_body())
    return reply(route, 404, {"msg": "unknown grant"})


def on_rest(route, request):
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS, body="")
    u = urlparse(request.url)
    q = parse_qs(u.query)
    body_txt = request.post_data or ""
    LOG.append({"method": request.method, "host": u.netloc, "path": u.path, "query": u.query,
                "body": body_txt, "auth": request.headers.get("authorization", ""),
                "apikey": request.headers.get("apikey", "")})
    if u.path.endswith("/rpc/is_staff"):
        return reply(route, 200, True)
    if u.path.endswith("/rpc/checkup_draft_list"):
        return reply(route, 200, checkup_draft_meta(ATT, body_txt))
    if u.path.endswith("/attachments"):
        return attachments_rest(route, request, q, body_txt)
    if u.path.endswith("/heart_report_drafts"):
        return heart_rest(route, request, q, body_txt)
    return reply(route, 404, {"message": "unknown table"})


def attachments_rest(route, request, q, body_txt):
    if request.method == "GET":
        idf = (q.get("id") or [""])[0]
        if idf.startswith("eq."):
            one = ATT.get(idf[3:])
            rows = [{k: one.get(k) for k in ("id", "name", "memo", "updated_at", "taken_at")}] if one else []
            return reply(route, 200, rows)
        mime = (q.get("mime") or [""])[0]
        rows = []
        for r in ATT.values():
            if mime.startswith("eq.") and r.get("mime") != mime[3:]:
                continue
            rows.append({k: r.get(k) for k in ("id", "name", "memo", "updated_at", "taken_at")})
        rows.sort(key=lambda r: r.get("updated_at") or "", reverse=True)
        return reply(route, 200, rows)
    if request.method == "POST":
        if FAIL["attachments_post"]:
            return reply(route, 500, {"message": "forced failure"})
        try:
            body = json.loads(body_txt or "[]")
        except Exception:
            return reply(route, 400, {"message": "bad json"})
        rows = body if isinstance(body, list) else [body]
        for r in rows:
            ATT[r["id"]] = r
        return reply(route, 201, rows)
    if request.method == "DELETE":
        idf = (q.get("id") or [""])[0]
        if idf.startswith("eq."):
            ATT.pop(idf[3:], None)
        return route.fulfill(status=204, headers=CORS, body="")
    return reply(route, 200, [])


def checkup_draft_meta(store, body_txt):
    """RPC checkup_draft_list 모사 — 검진서 초안 메타만 돌려준다(본문·사진 없음)."""
    limit = 200
    try:
        b = json.loads(body_txt or "{}")
        if isinstance(b, dict) and b.get("p_limit") is not None:
            limit = int(b.get("p_limit"))
    except Exception:
        pass
    limit = min(max(limit, 1), 200)
    out = []
    for r in store.values():
        if r.get("mime") != CHECKUP_MIME:
            continue
        memo = r.get("memo")
        if not isinstance(memo, str) or not memo.startswith("{"):
            continue
        try:
            d = json.loads(memo)
        except Exception:
            continue
        p = d.get("payload") or {}
        f = p.get("fields") or {}
        chart = f.get("pt_chart")
        if chart is None:
            chart = p.get("chartNo")
        if chart is None:
            chart = p.get("chart")
        at = d.get("at")
        at_ms = at if isinstance(at, int) else (int(at) if isinstance(at, str) and at.isdigit() else None)
        skip = d.get("photosSkipped")
        if skip is None:
            skip = p.get("photosSkipped")
        photos = p.get("photos")
        out.append({
            "id": r.get("id"), "row_name": r.get("name"),
            "draft_name": d.get("name") or "", "age": d.get("age") or "",
            "date_key": d.get("dateKey") or "", "chart_no": str(chart or ""),
            "at_ms": at_ms, "photos_skipped": bool(skip) if skip is not None else False,
            "photo_count": len(photos) if isinstance(photos, list) else 0,
            "updated_at": r.get("updated_at"), "taken_at": r.get("taken_at"),
        })
    out.sort(key=lambda x: x.get("updated_at") or "", reverse=True)
    return out[:limit]


def heart_rest(route, request, q, body_txt):
    if request.method == "GET":
        rows = sorted(HR.values(), key=lambda r: r["id"])
        gt = (q.get("id") or [""])[0]
        if gt.startswith("gt."):
            rows = [r for r in rows if r["id"] > gt[3:]]
        rows = rows[:200]
        return reply(route, 200, [{"id": r["id"], "revision": r["revision"], "summary": r.get("summary")} for r in rows])
    if request.method == "POST":
        try:
            body = json.loads(body_txt or "[]")
        except Exception:
            return reply(route, 400, {"message": "bad json"})
        rows = body if isinstance(body, list) else [body]
        out = []
        for r in rows:
            if r["id"] in HR:
                return reply(route, 409, {"code": "23505", "message": "duplicate key value violates unique constraint"})
            rec = dict(r)
            rec["updated_at"] = "2026-12-27T03:00:00.000000+00:00"
            HR[r["id"]] = rec
            out.append({"id": rec["id"], "revision": rec["revision"]})
        return reply(route, 201, out)
    if request.method == "PATCH":
        if FAIL["heart_patch"]:
            return reply(route, 500, {"message": "forced patch failure"})
        idf = (q.get("id") or [""])[0]
        rev = (q.get("revision") or [""])[0]
        target = HR.get(idf[3:]) if idf.startswith("eq.") else None
        if not target or not rev.startswith("eq.") or target.get("revision") != rev[3:]:
            return reply(route, 200, [])          # 다른 기기가 먼저 고쳐 revision 이 다르다 → 0행(충돌)
        try:
            body = json.loads(body_txt or "{}")
        except Exception:
            return reply(route, 400, {"message": "bad json"})
        target.update(body)
        target["updated_at"] = "2026-12-27T03:10:00.000000+00:00"
        return reply(route, 200, [{"id": target["id"], "revision": target["revision"]}])
    if request.method == "DELETE":
        idf = (q.get("id") or [""])[0]
        rev = (q.get("revision") or [""])[0]
        target = HR.get(idf[3:]) if idf.startswith("eq.") else None
        if target and rev.startswith("eq.") and target.get("revision") == rev[3:]:
            HR.pop(target["id"], None)
            return reply(route, 200, [{"id": target["id"]}])
        return reply(route, 200, [])
    return reply(route, 200, [])


def on_device(route, request):
    """심장보고서 전용 기기 승인 API — 이 시험의 브라우저 기기는 승인하지 않은 상태로 둔다."""
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS, body="")
    DEVICE_CALLS.append(request.headers.get("authorization", "")[:7])
    return reply(route, 403, {"error": "unapproved"})


def wire(page):
    page.route("**/auth/v1/**", on_auth)
    page.route("**/rest/v1/**", on_rest)
    page.route("https://wecare-intelligence.vercel.app/api/auth/heart-device", on_device)


def wait_for(page, fn, timeout=12.0):
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        page.wait_for_timeout(100)
    return fn()


def reset_cloud_state():
    ATT.clear()
    HR.clear()
    LOG.clear()
    AUTH.clear()
    DEVICE_CALLS.clear()
    TOKEN["n"] = 1
    FAIL["attachments_post"] = False
    FAIL["heart_patch"] = False


def att_posts():
    return [r for r in LOG if r["method"] == "POST" and r["path"].endswith("/attachments")]


def heart_posts():
    return [r for r in LOG if r["method"] == "POST" and r["path"].endswith("/heart_report_drafts")]


def heart_patches():
    return [r for r in LOG if r["method"] == "PATCH" and r["path"].endswith("/heart_report_drafts")]


# ── checkup 도우미 ─────────────────────────────────────────────────────────
def goto_checkup(ctx):
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: d.accept())
    wire(page)
    page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
    page.wait_for_selector("#btnPrint", timeout=20000)
    page.wait_for_timeout(300)
    return page, errs


def fill_checkup(page, name, chart, day, op):
    page.fill('[data-k="pt_name"]', name)
    page.fill("#ckChartNo", chart)
    page.fill('[data-k="pt_breed"]', "개 / 포메라니안")
    page.fill('[data-k="pt_age"]', "3살")
    page.fill('[data-k="pt_date"]', day)
    page.fill('[data-k="op"]', op)
    page.wait_for_timeout(150)


def local_checkup(page):
    return page.evaluate("""() => new Promise(r => {
      const q = indexedDB.open('wecare-checkup-temp', 1);
      q.onsuccess = () => { const db = q.result;
        try { const tx = db.transaction('saves', 'readonly'); const g = tx.objectStore('saves').getAll();
          g.onsuccess = () => r(g.result.map(x => ({ id: x.id, name: x.name, auto: !!x.auto, dateKey: x.dateKey })));
        } catch (e) { r([]); }
      };
      q.onerror = () => r([]);
    })""")


def ls_get(page, key):
    return page.evaluate("k => JSON.parse(localStorage.getItem(k) || 'null')", key)


# ── heart-report 도우미 ───────────────────────────────────────────────────
def goto_heart(ctx):
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: d.accept())
    wire(page)
    page.goto("http://127.0.0.1:%d/heart-report.html" % PORT, wait_until="load")
    page.wait_for_selector("#pName", timeout=20000)
    page.wait_for_timeout(400)
    return page, errs


def fill_heart(page, name, chart, la='30.0', guide='합성 안내문'):
    page.fill("#pName", name)
    page.fill("#pChart", chart)
    page.fill("#pAgeText", "8세")
    page.fill("[data-field=date]", "2026-12-27")
    page.fill("[data-field=weight]", "7.0")
    page.fill("[data-field=la]", la)
    page.fill("[data-field=ao]", "15.0")
    page.fill("[data-field=lvidd]", "31.5")
    page.select_option("[data-field=stageOverride]", "B2")
    page.fill("#guideText", guide)
    page.wait_for_timeout(200)


def local_heart(page):
    return page.evaluate("""() => new Promise(r => {
      const q = indexedDB.open('wecare-heart-drafts', 1);
      q.onsuccess = () => { const db = q.result;
        try { const tx = db.transaction('index', 'readonly'); const g = tx.objectStore('index').getAll();
          g.onsuccess = () => r(g.result.map(x => ({ id: x.id, revision: x.revision, name: x.name, sample: !!x.sample,
            pending: x.pending || '', target: x.target || null })));
        } catch (e) { r([]); }
      };
      q.onerror = () => r([]);
    })""")


def close_heart_cloud(page):
    if page.locator("#cloudDialog[open]").count():
        page.click("#cloudDialog [data-close]")


def heart_login(page):
    """심장 보고서의 「기존 직원 계정으로 직접 연결」 직원 로그인 폼으로 로그인한다."""
    page.click("#cloudBadge")
    page.wait_for_selector("#cloudDialog[open]")
    page.click("#cloudDialog [data-staff] > summary")
    page.wait_for_timeout(120)
    page.fill("#cloudDialog [data-staff] [type=email]", EMAIL)
    page.fill("#cloudDialog [data-staff] [type=password]", PW)
    page.click("#cloudDialog [data-staff] form button[type=submit]")


def checkup_login(page):
    page.click("#syncCloudBtn")
    page.wait_for_selector("#cloudWrap:not([hidden])")
    page.fill("#cloudEmail", EMAIL)
    page.fill("#cloudPw", PW)
    page.click("#cloudGo")


# ═══════════════════════════════════════════════════════════════════════════
def flow_a_b_c(browser):
    print("\nA·B·C) 검진서 — 간단 로그인 창 · 미연결 임시저장 안내 · 기기 보관 초안 자동 업로드")
    reset_cloud_state()
    ctx = browser.new_context(viewport={"width": 1440, "height": 1000})
    page, errs = goto_checkup(ctx)

    check("처음 — 저장된 설정 없음", ls_get(page, SHARED), None)
    check("처음 — 미연결", page.evaluate("() => window.__wcCloud.ready()"), False)

    # ── B) 미연결 임시저장 → 기기에 먼저 저장 + 로그인 안내 창 ──
    fill_checkup(page, "합성환자A", "90001", "2026. 12. 27.", "합성 소견 A")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudWrap:not([hidden])", timeout=6000)
    msg = page.inner_text("#cloudMsg")
    check("B1 미연결 임시저장 — 로그인 안내 문구", msg, "이 기기에 저장했어요 · 한 번만 로그인하면 PC·폰 저장 목록에 바로 올라가요")
    loc = local_checkup(page)
    check("B2 기기에 먼저 저장됨", sorted(x["name"] for x in loc), ["합성환자A"])
    check("B3 아직 클라우드 POST 없음", len(att_posts()), 0)
    page.click("#cloudClose")
    page.wait_for_timeout(200)

    fill_checkup(page, "합성환자B", "90002", "2026. 12. 26.", "합성 소견 B")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudWrap:not([hidden])", timeout=6000)
    check("B4 두 번째 저장도 안내 창", "이 기기에 저장했어요" in page.inner_text("#cloudMsg"), True)
    page.click("#cloudClose")
    page.wait_for_timeout(200)

    fill_checkup(page, "합성환자C", "90003", "2026. 12. 25.", "합성 소견 C")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudWrap:not([hidden])", timeout=6000)
    page.click("#cloudClose")
    page.wait_for_timeout(300)
    check("B5 기기 보관 3건", sorted(x["name"] for x in local_checkup(page)), ["합성환자A", "합성환자B", "합성환자C"])

    # 자동저장(auto) 초안 1건과, 클라우드에 이미 더 새 기록이 있는 C 초안을 심는다
    seeded = page.evaluate("""() => new Promise(r => {
      const q = indexedDB.open('wecare-checkup-temp', 1);
      q.onsuccess = () => {
        const db = q.result, tx = db.transaction('saves', 'readwrite'), st = tx.objectStore('saves');
        const g = st.getAll();
        g.onsuccess = () => {
          const recs = g.result;
          const c = recs.find(x => x.name === '합성환자C');
          const auto = JSON.parse(JSON.stringify(c));
          auto.id = 'auto-test-1'; auto.auto = true; auto.name = '자동보관';
          auto.payload.fields.pt_name = '자동보관'; auto.payload.fields.pt_chart = '99999';
          st.put(auto);
          tx.oncomplete = () => r({ c: c.payload, cKey: c.dateKey });
        };
      };
      q.onerror = () => r(null);
    })""")
    check_true("씨앗 — C 초안 payload 읽음", bool(seeded and seeded.get("c")), str(seeded)[:120])
    payload_c = seeded["c"]
    payload_c["fields"]["op"] = "원격 최신 소견"
    remote_c = {
        "id": "ckdraft_20261225_" + "a" * 32, "patient_id": None, "visit_id": None,
        "name": "건강검진 결과안내서 (작성기 임시저장)", "mime": CHECKUP_MIME,
        "data_url": "", "thumb_url": "", "storage_path": "",
        "memo": json.dumps({"kind": "checkup-draft", "v": 1, "app": "wecare-checkup-editor",
                            "name": "합성환자C", "age": "3살", "dateKey": "2026-12-25",
                            "at": int(time.time() * 1000) + 60000, "photosSkipped": True, "payload": payload_c},
                           ensure_ascii=False),
        "taken_at": "2026-12-25T00:00:00", "author": "", "updated_at": "2026-12-27T01:00:00.000Z",
    }
    ATT[remote_c["id"]] = remote_c

    # ── A) 로그인 창 — 기본값 자동 입력, 이메일·비밀번호만 ──
    page.click("#syncCloudBtn")
    page.wait_for_selector("#cloudWrap:not([hidden])")
    check("A1 주소 기본값 자동 입력", page.input_value("#cloudUrl"), BASE_URL)
    check("A2 공개 키 기본값 자동 입력", page.input_value("#cloudKey"), PUBLIC_KEY)
    check("A3 일반 흐름은 이메일·비밀번호만 (주소·키는 접힌 고급 설정)",
          [page.is_visible("#cloudEmail"), page.is_visible("#cloudPw"),
           page.is_visible("#cloudUrl"), page.is_visible("#cloudKey")],
          [True, True, False, False])
    check("A4 창을 열기만 해서는 localStorage 에 쓰지 않음", ls_get(page, SHARED), None)

    page.fill("#cloudEmail", EMAIL)
    page.fill("#cloudPw", PW)
    page.click("#cloudGo")

    check_true("C1 로그인 직후 기기 보관 2건 자동 업로드(POST 2회)", wait_for(page, lambda: len(att_posts()) == 2, 20.0),
               str(len(att_posts())))
    check_true("C2 자동 업로드 토스트", wait_for(page, lambda: "☁️ 기기 보관 2건을 클라우드에 올렸습니다" in page.inner_text("#toast"), 6.0),
               page.inner_text("#toast"))
    page.wait_for_timeout(500)

    check_true("A5 기본 주소로 로그인 요청",
               any(a["grant"] == "password" and a["ok"] and a["host"] == "jalkyairkabcnkovpgrb.supabase.co" for a in AUTH),
               str(AUTH))
    check_true("A6 로그인 요청 apikey = 공개 키 기본값", any(a.get("apikey") == PUBLIC_KEY for a in AUTH if a["grant"] == "password"), "")
    cfg = ls_get(page, SHARED)
    check("A7 공용 칸에 저장된 url", cfg and cfg.get("url"), BASE_URL)
    check("A8 공용 칸에 저장된 anonKey", cfg and cfg.get("anonKey"), PUBLIC_KEY)
    check_true("A9 세션 저장(토큰·직원 이메일)", bool(cfg and cfg["session"]["access_token"].startswith("AT-") and cfg["session"]["user"]["email"] == EMAIL), "")
    check("A10 별도 칸(OWN) 안 만듦", ls_get(page, OWN), None)
    check_true("A11 비밀번호는 저장 안 함", PW not in json.dumps(cfg, ensure_ascii=False), "")

    posts = att_posts()
    ids = sorted(json.loads(p["body"])[0]["id"] for p in posts)
    check_true("C3 올라간 2건은 A(12-27)와 B(12-26)", all(x.startswith("ckdraft_2026122") for x in ids)
               and any("20261227" in x for x in ids) and any("20261226" in x for x in ids), str(ids))
    bodies = [json.loads(p["body"])[0] for p in posts]
    docs = [json.loads(b["memo"]) for b in bodies]
    check("C4 올라간 환자", sorted(d["payload"]["fields"]["pt_name"] for d in docs), ["합성환자A", "합성환자B"])
    check_true("C5 올라간 행도 작성기 초안 mime · 환자 id 없음",
               all(b["mime"] == CHECKUP_MIME and b.get("patient_id") is None for b in bodies), "")
    check_true("C6 자동저장(auto) 초안은 올리지 않음", all("자동보관" not in json.dumps(d, ensure_ascii=False) for d in docs), "")
    check_true("C7 이미 원격이 더 새가 있는 C 는 덮지 않음(원격 보존)",
               "원격 최신 소견" in ATT[remote_c["id"]]["memo"] and remote_c["id"] not in ids, str(ids))
    check_true("C8 로컬 초안은 남아 있음(upload 후 서버본은 로컬에 그대로)",
               len(local_checkup(page)) >= 3, str(local_checkup(page)))

    # ── 중복 방지: 목록 열기(cloudSync) · 새로고침 · 동시 호출 ──
    page.click("#btnTempList")
    page.wait_for_selector("#tmpPanel.open")
    page.wait_for_timeout(900)
    check("C9 목록 열기(cloudSync) — 추가 POST 없음", len(att_posts()), 2)
    labels = page.locator("#tmpPanel .arc-row .n").all_inner_texts()
    check_true("C10 목록에 A·B 클라우드 표시", any("합성환자A" in l for l in labels) and any("합성환자B" in l for l in labels), str(labels))
    page.click("#tmpClose")

    # 동시 호출(in-flight guard): 기기에만 있는 D 초안을 심고 autoUpload 를 두 번 동시에 부른다
    page.evaluate("""() => new Promise(r => {
      const q = indexedDB.open('wecare-checkup-temp', 1);
      q.onsuccess = () => { const db = q.result, tx = db.transaction('saves', 'readwrite'), st = tx.objectStore('saves');
        const g = st.getAll();
        g.onsuccess = () => {
          const a = g.result.find(x => x.name === '합성환자A');
          const d = JSON.parse(JSON.stringify(a));
          d.id = 't-draftD'; d.cloudId = undefined; d.at = Date.now(); d.dateKey = '2026-12-24';
          d.name = '합성환자D'; d.payload.fields.pt_name = '합성환자D'; d.payload.fields.pt_chart = '90004';
          d.payload.fields.pt_date = '2026. 12. 24.'; d.payload.dateKey = '2026-12-24';
          d.payload.fields.op = '합성 소견 D';
          st.put(d);
          tx.oncomplete = () => r(true);
        };
      };
      q.onerror = () => r(false);
    })""")
    page.evaluate("() => { window.__autoRun1 = window.__wcCloud.autoUpload(); window.__autoRun2 = window.__wcCloud.autoUpload(); return true; }")
    check_true("C11 동시 호출 두 번 → D 는 한 번만 올라감(총 3회)", wait_for(page, lambda: len(att_posts()) == 3, 15.0),
               str(len(att_posts())))
    page.wait_for_timeout(900)
    check("C12 in-flight guard — 중복 POST 없음", len(att_posts()), 3)

    # 새로고침(cloudSync)에도 추가 업로드 없음
    page.reload(wait_until="load")
    page.wait_for_selector("#btnPrint", timeout=20000)
    check_true("C13 새로고침 — 로그인 유지", wait_for(page, lambda: page.evaluate("() => window.__wcCloud.ready()"), 8.0), "")
    page.wait_for_timeout(2200)
    check("C14 새로고침(cloudSync) — 추가 POST 없음", len(att_posts()), 3)

    check("검진서 콘솔 오류 0건", errs, [])
    ctx.close()


def flow_d_e_f_g(browser):
    print("\nD·E·F·G) 심장 보고서 로그인 공유 · 기기 보관 초안 자동 업로드 · 해제 동작 · 토큰 갱신")
    reset_cloud_state()
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page_c, errs_c = goto_checkup(ctx)          # 먼저 열어 둔 검진서 탭(미연결)
    check("D0 검진서 탭 처음엔 미연결", page_c.evaluate("() => window.__wcCloud.ready()"), False)

    page, errs = goto_heart(ctx)

    # ── 미연결 상태 임시저장 2건 + 예시 1건 ──
    fill_heart(page, "합성심장1", "77701", "30.0")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudDialog[open]", timeout=6000)
    check("B6 심장 미연결 임시저장 — 로그인 안내 문구", page.inner_text("#cloudDialog p"),
          "이 기기에 저장했어요 · 한 번만 로그인하면 PC·폰 저장 목록에 바로 올라가요")
    check_true("B7 기기에 먼저 저장", wait_for(page, lambda: page.inner_text("#tempCount") == "1", 5.0), page.inner_text("#tempCount"))
    loc = local_heart(page)
    check("B8 로컬에 1건", [x["name"] for x in loc], ["합성심장1"])
    check("B9 아직 서버 POST 없음", len(heart_posts()), 0)
    close_heart_cloud(page)

    fill_heart(page, "합성심장2", "77702", "28.5")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudDialog[open]", timeout=6000)
    close_heart_cloud(page)
    check_true("B10 두 번째 초안 저장", wait_for(page, lambda: page.inner_text("#tempCount") == "2", 5.0), page.inner_text("#tempCount"))

    # 예시 보고서는 sample 로 저장되고 로그인 창을 띄우지 않으며 업로드하지 않는다
    page.evaluate("() => document.querySelector('#btnExample').click()")
    page.wait_for_function("window.__hrApp.getState().sample === true")
    page.wait_for_timeout(200)
    page.click("#btnTempSave")
    page.wait_for_timeout(500)
    check("E1 예시 저장 — 로그인 창 안 뜸", page.locator("#cloudDialog[open]").count(), 0)
    check_true("E2 예시 저장 토스트", "예시는 이 기기에만" in page.inner_text("#toast"), page.inner_text("#toast"))
    check_true("E3 예시 초안 저장됨(sample)", wait_for(page, lambda: page.inner_text("#tempCount") == "3", 5.0), page.inner_text("#tempCount"))
    rows_local = local_heart(page)
    check("E4 로컬 3건 중 예시 1건", sorted((x["name"], x["sample"]) for x in rows_local),
          sorted([("합성심장1", False), ("합성심장2", False), ("예시 환자", True)]))
    # 두 번째 초안은 '다른 계정에서 실패해 pending 이 남은' 상태로 바꿔 둔다 — 로그인하면 같은 계정이 아니어도 이어서 올라가야 한다
    page.evaluate("""() => new Promise(r => {
      const q = indexedDB.open('wecare-heart-drafts', 1);
      q.onsuccess = () => { const db = q.result, tx = db.transaction('index', 'readwrite'), st = tx.objectStore('index');
        const g = st.getAll();
        g.onsuccess = () => { const r2 = g.result.find(x => x.name === '합성심장2'); r2.pending = 'old-account-id'; st.put(r2);
          tx.oncomplete = () => r(true); };
      };
      q.onerror = () => r(false);
    })""")

    # ── 심장 보고서에서 로그인 ──
    heart_login(page)
    check_true("D1 심장 보고서 로그인 성공", wait_for(page, lambda: page.get_attribute("#cloudBadge", "data-ok") == "true", 15.0),
               page.get_attribute("#cloudBadge", "data-ok"))
    check_true("E5 로그인 직후 기기 보관 2건 자동 업로드(예시 제외)", wait_for(page, lambda: len(heart_posts()) == 2, 20.0),
               str(len(heart_posts())))
    check_true("E6 자동 업로드 토스트", wait_for(page, lambda: "☁️ 기기 보관 2건을 클라우드에 올렸습니다" in page.inner_text("#toast"), 6.0),
               page.inner_text("#toast"))
    page.wait_for_timeout(500)

    shared = ls_get(page, SHARED)
    check_true("D2 심장 로그인이 공용 칸(SHARED)에 저장", bool(shared and shared.get("session", {}).get("access_token")), str(shared)[:80])
    check("D3 공용 칸 url", shared and shared.get("url"), BASE_URL)
    check("D4 공용 칸 anonKey = 공개 키", shared and shared.get("anonKey"), PUBLIC_KEY)
    check("D5 예전 단독 칸(OWN) 정리됨", ls_get(page, OWN), None)
    check_true("D6 공용 세션 토큰", bool(shared and shared["session"]["access_token"].startswith("AT-")), "")

    posts = heart_posts()
    bodies = [json.loads(p["body"]) for p in posts]
    ok_posts = all(b.get("id") and b.get("revision") and b.get("summary") and b.get("payload") for b in bodies)
    check_true("E7 업로드 본문 = id·revision·summary·payload", ok_posts, str(bodies)[:100])
    check("E8 올라간 환자(예시 제외)", sorted(b["payload"]["patient"]["name"] for b in bodies), ["합성심장1", "합성심장2"])
    check_true("E9 예시(sample)는 올라가지 않음", all(b["payload"]["patient"]["name"] != "예시 환자" for b in bodies), "")
    check("E10 서버 행 2건", sorted(r["summary"]["name"] for r in HR.values()), ["합성심장1", "합성심장2"])
    check_true("E11 upload 확인 후 로컬 사본 삭제 — 예시 1건만 남음",
               wait_for(page, lambda: [x["name"] for x in local_heart(page)] == ["예시 환자"], 6.0), str(local_heart(page)))
    check("E12 서버 has 2 rows only", len(HR), 2)

    # ── D) 검진서 탭이 storage 이벤트로 로그인을 이어 받는다 ──
    check_true("D7 (열려 있던) 검진서 탭이 로그인을 이어 받음",
               wait_for(page_c, lambda: page_c.evaluate("() => window.__wcCloud.ready()"), 8.0), "")
    check("D8 검진서 탭 이메일", page_c.evaluate("() => window.__wcCloud.email()"), EMAIL)
    check_true("D9 검진서에 공용 키·주소가 그대로 쓰임", page_c.evaluate("() => { const c = window.__wcCloud.state(); return c.url; }") == BASE_URL, "")

    # ── 중복 방지: 목록 열기·새로고침 ──
    page.click("#btnTempList")
    page.wait_for_selector("#draftDialog[open]")
    page.wait_for_timeout(800)
    check("E13 목록 열기 — 추가 POST 없음", len(heart_posts()), 2)
    check_true("E14 목록에 원격 2건 + 예시 1건", page.locator(".draft-row").count() >= 3, str(page.locator(".draft-row").count()))
    page.click("#draftDialog [data-act=close]")

    # ── G) 토큰 갱신은 SHARED 에 안전하게 ──
    before_at = shared["session"]["access_token"]
    page.evaluate("""() => { const c = JSON.parse(localStorage.getItem('wecare-checkup-cloud-v1'));
      c.session.expires_at = 1; localStorage.setItem('wecare-checkup-cloud-v1', JSON.stringify(c)); }""")
    before_refresh = len([a for a in AUTH if a["grant"] == "refresh_token"])
    page.reload(wait_until="load")
    page.wait_for_selector("#pName", timeout=20000)
    check_true("G1 만료된 공용 세션 → refresh_token 으로 갱신",
               wait_for(page, lambda: len([a for a in AUTH if a["grant"] == "refresh_token"]) > before_refresh, 10.0), str(AUTH))
    page.wait_for_timeout(800)
    shared2 = ls_get(page, SHARED)
    check_true("G2 새 토큰을 SHARED 에 저장", shared2["session"]["access_token"] != before_at and shared2["session"]["access_token"].startswith("AT-"), "")
    check("G3 갱신해도 url 보존", shared2.get("url"), BASE_URL)
    check("G4 갱신해도 anonKey 보존", shared2.get("anonKey"), PUBLIC_KEY)
    check("G5 갱신해도 OWN 생기지 않음", ls_get(page, OWN), None)
    check_true("G6 다시 로그인(password)하지 않음",
               len([a for a in AUTH if a["grant"] == "password"]) == 1, str(AUTH))
    check_true("G7 갱신 뒤에도 서버 목록 읽힘", wait_for(page, lambda: page.get_attribute("#cloudBadge", "data-ok") == "true", 10.0), "")

    # ── F) 심장 보고서 '연동 끄기' 는 심장 보고서만 ──
    page.click("#cloudBadge")
    page.wait_for_selector("#cloudDialog[open]")
    check_true("F1 연동 끄기 버튼 보임", page.is_visible("#cloudDialog [data-stop]"), "")
    page.click("#cloudDialog [data-stop]")
    page.wait_for_timeout(400)
    check("F2 OWN = 'off'", page.evaluate("() => localStorage.getItem('wecare-heart-cloud-v1')"), "off")
    check("F3 심장 보고서 미연결", page.get_attribute("#cloudBadge", "data-ok"), "false")
    shared3 = ls_get(page, SHARED)
    check_true("F4 공용 세션은 그대로", bool(shared3 and shared3["session"]["access_token"]), "")
    check("F5 검진서 탭은 그대로 연결됨", page_c.evaluate("() => window.__wcCloud.ready()"), True)
    page.wait_for_timeout(300)
    check("F6 검진서 탭 여전히 연결됨(storage 이벤트 뒤)", page_c.evaluate("() => window.__wcCloud.ready()"), True)

    # 다시 심장 보고서에서 '건강검진 로그인 사용' 으로 되살린다
    page.click("#cloudBadge")
    page.wait_for_selector("#cloudDialog[open]")
    check_true("F7 공용 로그인이 있으면 「건강검진 로그인 사용」 보임", page.is_visible("#cloudDialog [data-reuse]"), "")
    page.click("#cloudDialog [data-reuse]")
    check_true("F8 이어 쓰면 다시 연결됨", wait_for(page, lambda: page.get_attribute("#cloudBadge", "data-ok") == "true", 10.0), "")
    check("F9 OWN 표시 지워짐", ls_get(page, OWN), None)

    # ── F) 검진서 해제 = 공용 로그인 해제(둘 다 미연결) ──
    page_c.click("#syncCloudBtn")
    page_c.wait_for_selector("#cloudWrap:not([hidden])")
    page_c.click("#cloudOff")             # confirm 은 dialog 핸들러가 수락
    page_c.wait_for_timeout(500)
    check("F10 검진서 해제 — ready false", page_c.evaluate("() => window.__wcCloud.ready()"), False)
    shared4 = ls_get(page_c, SHARED)
    check("F11 공용 세션 지움", shared4.get("session"), None)
    check("F12 url·키는 다음 연결을 위해 남김", shared4.get("anonKey"), PUBLIC_KEY)
    check_true("F13 서버 로그아웃 호출됨", wait_for(page_c, lambda: any(a["grant"] == "logout" for a in AUTH), 4.0), str(AUTH))
    check_true("F14 심장 보고서 탭도 함께 미연결", wait_for(page, lambda: page.get_attribute("#cloudBadge", "data-ok") != "true", 6.0),
               page.get_attribute("#cloudBadge", "data-ok"))
    check_true("F15 서버 초안은 지우지 않음", len(HR) == 2, str(len(HR)))
    check("F16 검진서 탭 오류 0건", errs_c, [])
    check("심장 보고서 탭 오류 0건", errs, [])
    ctx.close()


def flow_checkup_to_heart(browser):
    print("\nD') 검진서 로그인 → 심장 보고서가 이어 받고 기기 보관 초안을 올린다 · 충돌 사본 보존")
    reset_cloud_state()
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page_c, errs_c = goto_checkup(ctx)
    page, errs = goto_heart(ctx)

    # 심장 보고서: 미연결 상태에서 초안 1건 저장
    fill_heart(page, "합성심장3", "77703", "29.0")
    page.click("#btnTempSave")
    page.wait_for_selector("#cloudDialog[open]", timeout=6000)
    close_heart_cloud(page)
    check_true("D'0 심장 초안 1건 로컬 저장", wait_for(page, lambda: page.inner_text("#tempCount") == "1", 5.0), page.inner_text("#tempCount"))

    # 검진서에서 로그인(이메일·비밀번호만)
    page_c.click("#syncCloudBtn")
    page_c.wait_for_selector("#cloudWrap:not([hidden])")
    check("D'1 검진서 기본 주소 자동 입력", page_c.input_value("#cloudUrl"), BASE_URL)
    page_c.fill("#cloudEmail", EMAIL)
    page_c.fill("#cloudPw", PW)
    page_c.click("#cloudGo")
    check_true("D'2 검진서 로그인", wait_for(page_c, lambda: page_c.evaluate("() => window.__wcCloud.ready()"), 10.0), "")

    check_true("D'3 심장 보고서 탭이 로그인을 이어 받음(새로고침 없이)",
               wait_for(page, lambda: page.get_attribute("#cloudBadge", "data-ok") == "true", 10.0),
               page.get_attribute("#cloudBadge", "data-ok"))
    check_true("D'4 이어 받자마자 심장 기기 보관 초안 자동 업로드",
               wait_for(page, lambda: len(heart_posts()) == 1, 15.0), str(len(heart_posts())))
    check_true("D'5 심장 업로드 토스트", wait_for(page, lambda: "☁️ 기기 보관 1건을 클라우드에 올렸습니다" in page.inner_text("#toast"), 6.0),
               page.inner_text("#toast"))
    check("D'6 서버에 합성심장3", [r["summary"]["name"] for r in HR.values()], ["합성심장3"])

    # ── 충돌 사본 보존: 로그인 상태 편집 저장이 실패해 로컬에 target 과 함께 남고,
    #    그 사이 다른 기기가 원격 행을 고쳤을 때 → 원격을 덮지 않고 새 사본을 만든다 ──
    fill_heart(page, "합성충돌", "77704", "31.0")
    page.click("#btnTempSave")
    check_true("H1 로그인 상태 저장 → 서버 POST", wait_for(page, lambda: len(heart_posts()) == 2, 10.0), str(len(heart_posts())))
    check_true("H2 로컬에 남지 않음(업로드 확인 후)", wait_for(page, lambda: [x["name"] for x in local_heart(page)] == [], 5.0), str(local_heart(page)))
    row1 = [r for r in HR.values() if r["summary"]["name"] == "합성충돌"][0]
    row1_id = row1["id"]

    # 수정 저장을 일부러 실패시킨다(PATCH 500) → 기기에만 pending 으로 남는다
    FAIL["heart_patch"] = True
    page.fill("[data-field=la]", "32.5")
    page.fill("#phiText", "로컬 수정 안내")
    page.click("#btnTempSave")
    check_true("H3 수정 저장 실패 → 기기에만 보관 안내", wait_for(page, lambda: "이 기기에만 보관" in page.inner_text("#toast"), 8.0),
               page.inner_text("#toast"))
    loc = local_heart(page)
    check("H4 로컬에 pending+target 초안 1건", [(x["name"], bool(x["target"])) for x in loc], [("합성충돌", True)])
    FAIL["heart_patch"] = False

    # 다른 기기가 원격 행을 먼저 고쳤다고 가정
    row1["revision"] = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    remote_summary = dict(row1["summary"]); remote_summary["name"] = "합성충돌"
    row1["summary"] = remote_summary
    row1["payload"]["patient"]["name"] = "합성충돌"
    row1["payload"]["guide"]["common"]["text"] = "다른 기기 최신 안내"
    remote_rev = row1["revision"]

    # 목록을 열면 reconnect → 기기 보관 초안을 올린다: PATCH 는 0행(충돌) → 새 사본 POST
    page.click("#btnTempList")
    page.wait_for_selector("#draftDialog[open]")
    check_true("H5 충돌 → 새 사본으로 보존(POST)", wait_for(page, lambda: len(heart_posts()) == 3, 12.0), str(len(heart_posts())))
    check_true("H6 기기 보관 1건 올림 토스트", wait_for(page, lambda: "기기 보관 1건을 클라우드에 올렸습니다" in page.inner_text("#toast"), 8.0),
               page.inner_text("#toast"))
    page.wait_for_timeout(600)
    check("H7 서버 행 3건(기존 2 + 새 사본)", len(HR), 3)
    check("H8 원격 원본은 다른 기기 최신본 그대로", HR[row1_id]["revision"], remote_rev)
    check_true("H9 원본 payload 유지", HR[row1_id]["payload"]["guide"]["common"]["text"] == "다른 기기 최신 안내", "")
    copy = [r for r in HR.values() if r["id"] != row1_id and r["summary"]["name"] == "합성충돌"]
    check_true("H10 새 사본에 로컬 수정 내용 보존", len(copy) == 1 and copy[0]["payload"]["guide"]["common"]["text"] == "로컬 수정 안내", str(copy)[:120])
    check_true("H11 새 사본 revision 은 로컬 초안 것", copy[0]["revision"] != remote_rev, "")
    check_true("H12 로컬 초안 정리됨(업로드 확인 후)", wait_for(page, lambda: local_heart(page) == [], 5.0), str(local_heart(page)))

    check("검진서 콘솔 오류 0건", errs_c, [])
    check("심장 보고서 콘솔 오류 0건", errs, [])
    ctx.close()


def main():
    httpd = start_server()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])
            flow_a_b_c(browser)
            flow_d_e_f_g(browser)
            flow_checkup_to_heart(browser)
            browser.close()
    finally:
        httpd.shutdown()

    print("\n===== 결과 =====")
    print("통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
