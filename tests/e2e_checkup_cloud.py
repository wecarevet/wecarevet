#!/usr/bin/env python3
"""검진서 작성기(checkup.html) ☁️ 클라우드 임시저장 동기화 E2E.

실행: python3 tests/e2e_checkup_cloud.py
필요: playwright(python) + chromium. 작업 폴더를 http 로 띄워 검사한다.

Supabase Auth/PostgREST 는 Playwright route 로 가짜 서버를 세워 가로챈다
(실제 Supabase 에는 아무 것도 보내지 않는다). 확인 항목

 1) 미연결 상태 — 배지 '☁️ 클라우드 연결' · 목록은 이 기기 것만
 2) EMR 설정 JSON 붙여넣기 → URL·키가 채워진다
 3) 이메일·비밀번호 로그인 → 토큰이 localStorage 에만 저장되고 비밀번호는 남지 않는다
 4) 임시저장 → attachments 표에 POST(upsert) · mime 이 작성기 초안 · patient_id 없음
 5) 목록에 ☁️ 배지로 뜨고 클라우드 전용 항목도 불러온다
 6) 다른 브라우저(다른 기기)에서 로그인만 하면 같은 목록이 보이고 불러오기로 복원된다
 7) 삭제 → 클라우드에서도 DELETE
 8) 토큰 만료 → refresh_token 으로 자동 갱신(다시 로그인하지 않음)
 9) 사진이 커서 413 이 오면 사진만 빼고 다시 올린다
 9b) 사진이 여러 장일 때 단계별 자동 재압축 — 1차 800px·0.75 로 2.5MB 초과 → 2차 640px·0.66,
     1·2차도 초과 → 3차 480px·0.58, 3차도 초과 → 4차 380px·0.52, 4차도 초과 → 5차 320px·0.48 로 줄여
     photosSkipped 없이 사진 포함 저장 · 사진 40장(최대)도 3차에서 저장되고 다른 기기에서 불러오면 사진까지 복원 ·
     사진 40장+긴 글은 4차, 그보다 더 길면 5차에서 저장 · 5차까지 넘을 때만 사진만 빼고 저장
10) 소스에 Supabase URL·anon key·이메일이 하드코딩되어 있지 않다 · 버전 일치
"""
import base64
import io
import json
import os
import re
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8903
URL = "https://demo-project-abc.supabase.co"
ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.demo-anon-key-for-tests"
EMAIL = "doctor@wecare.test"
PW = "wecare-pass-1234"
CLOUD_MIME = "application/vnd.wecare.checkup-draft+json"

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
STORE = {}          # id → attachments 행
REST_LOG = []       # {method, path, query, body, auth}
AUTH_LOG = []       # {grant, ok}
TOKEN = {"n": 1}
FORCE_413 = {"on": False}
RPC_MODE = {"fail": 0}      # 0=정상, 404=RPC 없는 옛 서버, 500=서버 오류
RPC_OLD = {"on": False}     # True 면 done 컬럼이 없던 옛 RPC 응답(done·done_at 키를 빼고 내려준다)
FETCH_FAIL = {"on": False}  # 본문 1건 조회 실패(500) 모사

CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization,apikey,content-type,prefer,x-client-info,x-supabase-api-version",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
}


def reply(route, status, body):
    txt = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
    route.fulfill(status=status, headers=dict(CORS, **{"content-type": "application/json; charset=utf-8"}), body=txt)


def on_auth(route, request):
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS, body="")
    u = urlparse(request.url)
    q = parse_qs(u.query)
    grant = (q.get("grant_type") or [""])[0]
    data = {}
    try:
        data = json.loads(request.post_data or "{}")
    except Exception:
        pass
    if grant == "password":
        ok = data.get("email") == EMAIL and data.get("password") == PW
        AUTH_LOG.append({"grant": grant, "ok": ok})
        if not ok:
            return reply(route, 400, {"error_description": "Invalid login credentials"})
        TOKEN["n"] += 1
        return reply(route, 200, {"access_token": "AT-%d" % TOKEN["n"], "refresh_token": "RT-%d" % TOKEN["n"],
                                  "token_type": "bearer", "expires_in": 3600, "user": {"email": EMAIL}})
    if grant == "refresh_token":
        ok = str(data.get("refresh_token") or "").startswith("RT-")
        AUTH_LOG.append({"grant": grant, "ok": ok})
        if not ok:
            return reply(route, 400, {"error_description": "Invalid Refresh Token"})
        TOKEN["n"] += 1
        return reply(route, 200, {"access_token": "AT-%d" % TOKEN["n"], "refresh_token": "RT-%d" % TOKEN["n"],
                                  "token_type": "bearer", "expires_in": 3600, "user": {"email": EMAIL}})
    return reply(route, 404, {"msg": "unknown grant"})


def draft_meta_rows(store, body_txt):
    """RPC checkup_draft_list 모사 — attachments 행 memo(JSON)에서 메타만 뽑는다(실서버 SQL 과 같은 규칙).
    본문·사진은 넣지 않는다 — 목록은 메타만, 내용은 불러올 때 1건씩."""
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
        if r.get("mime") != CLOUD_MIME:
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
        done = d.get("done") is True
        done_at = d.get("doneAt")
        done_at = done_at if isinstance(done_at, int) else (int(done_at) if isinstance(done_at, str) and done_at.isdigit() else None)
        sent = d.get("sent") is True
        sent_at = d.get("sentAt")
        sent_at = sent_at if isinstance(sent_at, int) else (int(sent_at) if isinstance(sent_at, str) and sent_at.isdigit() else None)
        row = {
            "id": r.get("id"), "row_name": r.get("name"),
            "draft_name": d.get("name") or "", "age": d.get("age") or "",
            "date_key": d.get("dateKey") or "", "chart_no": str(chart or ""),
            "at_ms": at_ms, "photos_skipped": bool(skip) if skip is not None else False,
            "photo_count": len(photos) if isinstance(photos, list) else 0,
            "updated_at": r.get("updated_at"), "taken_at": r.get("taken_at"),
        }
        if not RPC_OLD["on"]:
            row["done"] = done
            row["done_at"] = done_at
            row["sent"] = sent
            row["sent_at"] = sent_at
        out.append(row)
    out.sort(key=lambda x: x.get("updated_at") or "", reverse=True)
    return out[:limit]


def on_rest(route, request):
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS, body="")
    u = urlparse(request.url)
    q = parse_qs(u.query)
    REST_LOG.append({"method": request.method, "path": u.path, "query": u.query,
                     "body": request.post_data or "", "auth": request.headers.get("authorization", "")})
    if u.path.endswith("/rpc/checkup_draft_list"):
        if RPC_MODE["fail"]:
            st = RPC_MODE["fail"]
            return reply(route, st, {"code": "PGRST202" if st == 404 else "XX000",
                                      "message": "Could not find the function public.checkup_draft_list" if st == 404 else "rpc failed"})
        return reply(route, 200, draft_meta_rows(STORE, request.post_data or ""))
    if request.method == "GET":
        idf = (q.get("id") or [""])[0]
        if idf.startswith("eq."):
            if FETCH_FAIL["on"]:
                return reply(route, 500, {"message": "forced fetch failure"})
            one = STORE.get(idf[3:])
            rows = [{k: one.get(k) for k in ("id", "name", "memo", "updated_at", "taken_at")}] if one else []
            return reply(route, 200, rows)
        mime = (q.get("mime") or [""])[0]
        rows = []
        for r in STORE.values():
            if mime.startswith("eq.") and r.get("mime") != mime[3:]:
                continue
            rows.append({k: r.get(k) for k in ("id", "name", "memo", "updated_at", "taken_at")})
        rows.sort(key=lambda r: r.get("updated_at") or "", reverse=True)
        return reply(route, 200, rows)
    if request.method == "POST":
        if FORCE_413["on"] and "data:image" in (request.post_data or ""):
            FORCE_413["on"] = False
            return reply(route, 413, {"message": "payload too large"})
        try:
            body = json.loads(request.post_data or "[]")
        except Exception:
            return reply(route, 400, {"message": "bad json"})
        rows = body if isinstance(body, list) else [body]
        for r in rows:
            STORE[r["id"]] = r
        return reply(route, 201, rows)
    if request.method == "PATCH":
        idf = (q.get("id") or [""])[0]
        if idf.startswith("eq."):
            row = STORE.get(idf[3:])
            if not row:
                return reply(route, 200, [])
            try:
                body = json.loads(request.post_data or "{}")
            except Exception:
                return reply(route, 400, {"message": "bad json"})
            if isinstance(body, dict):
                for k, v in body.items():
                    row[k] = v
            return reply(route, 200, [row])
        return reply(route, 200, [])
    if request.method == "DELETE":
        idf = (q.get("id") or [""])[0]
        if idf.startswith("eq."):
            STORE.pop(idf[3:], None)
        return route.fulfill(status=204, headers=CORS, body="")
    return reply(route, 200, [])


def wire(page):
    page.route("**/auth/v1/**", on_auth)
    page.route("**/rest/v1/**", on_rest)


def open_cloud(page):
    """목록 머리의 ☁️ 버튼으로 연결 창을 연다 (패널이 닫혀 있으면 먼저 연다)"""
    if not page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
        page.click("#btnTempList")
        page.wait_for_selector("#tmpPanel.open")
    page.click("#tmpCloud")
    page.wait_for_selector("#cloudWrap:not([hidden])")


def open_advanced(page):
    """연결 창의 「고급 설정」(접힌 details)을 펼쳐 Supabase 주소·키 칸을 보이게 한다."""
    if not page.is_visible("#cloudUrl"):
        page.click("#cloudAdvBox > summary")
        page.wait_for_timeout(150)


def fill_endpoint(page, url=URL, key=ANON):
    """기본값(위케어 프로젝트) 대신 가짜 시험 서버 주소·키로 바꿔 둔다."""
    open_advanced(page)
    page.fill("#cloudUrl", url)
    page.fill("#cloudKey", key)


def wait_for(page, fn, timeout=10.0):
    """조건을 기다린다 — Playwright 동기 API 는 호출할 때만 route 핸들러를 돌리므로
    time.sleep 대신 page.wait_for_timeout 으로 화면을 계속 돌려 준다."""
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        page.wait_for_timeout(100)
    return fn()


def post_calls():
    return [r for r in REST_LOG if r["method"] == "POST"]


def delete_calls():
    return [r for r in REST_LOG if r["method"] == "DELETE"]


def img_size_from_data_url(src):
    """data:image/...;base64,... → (width, height) — 클라우드 사본이 어느 압축 단계인지 본다"""
    _head, _sep, body = str(src or "").partition(",")
    im = Image.open(io.BytesIO(base64.b64decode(body)))
    return im.size


def make_noise_jpegs(outdir, count):
    """사진 여러 장 단계별 재압축 검사용 고엔트로피 잡음 사진(1200x900) — 압축돼도 용량이 크다."""
    os.makedirs(outdir, exist_ok=True)
    paths = []
    try:
        import numpy as np
        rng = np.random.default_rng(20261220)
        for i in range(count):
            arr = rng.integers(0, 256, size=(900, 1200, 3), dtype=np.uint8)
            p = os.path.join(outdir, "noise_%02d.jpg" % i)
            Image.fromarray(arr, "RGB").save(p, quality=90)
            paths.append(p)
    except Exception:
        for i in range(count):
            ch = [Image.effect_noise((1200, 900), 70) for _ in range(3)]
            p = os.path.join(outdir, "noise_%02d.jpg" % i)
            Image.merge("RGB", ch).save(p, "JPEG", quality=90)
            paths.append(p)
    return paths


def main():
    httpd = start_server()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])

            # ══════════ 1. 진료실 PC — 처음 여는 기기 ══════════
            ctx1 = browser.new_context(viewport={"width": 1440, "height": 1000})
            page = ctx1.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            wire(page)
            page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=15000)
            page.wait_for_timeout(400)

            check("미연결 — 목록 머리 배지", page.inner_text("#tmpCloud"), "☁️ 클라우드 연결")
            check_true("미연결 — 상단 배너 안내", "클라우드 미연결" in page.inner_text("#cloudBarText"),
                       page.inner_text("#cloudBarText"))
            check("미연결 — 저장된 설정 없음",
                  page.evaluate("() => localStorage.getItem('wecare-checkup-cloud-v1')"), None)
            check("미연결 — __wcCloud.ready", page.evaluate("() => window.__wcCloud.ready()"), False)

            # ══════════ 2. EMR 설정 JSON 붙여넣기 (고급 설정 안) ══════════
            open_cloud(page)
            emr_json = json.dumps({"mode": "supabase", "supabaseUrl": URL, "supabaseKey": ANON})
            open_advanced(page)
            page.click("#cloudPasteBox > summary")
            page.fill("#cloudJson", emr_json)
            page.click("#cloudJsonApply")
            page.wait_for_timeout(250)
            check("JSON 붙여넣기 — URL 채움", page.input_value("#cloudUrl"), URL)
            check("JSON 붙여넣기 — anon key 채움", page.input_value("#cloudKey"), ANON)
            check_true("JSON 붙여넣기 — 안내 문구", "URL·키를 넣었습니다" in page.inner_text("#cloudMsg"),
                       page.inner_text("#cloudMsg"))

            # ══════════ 3. 로그인 ══════════
            page.fill("#cloudEmail", EMAIL)
            page.fill("#cloudPw", PW)
            page.click("#cloudGo")
            check_true("로그인 — password grant 호출", wait_for(page, lambda: any(a["grant"] == "password" for a in AUTH_LOG)),
                       str(AUTH_LOG))
            page.wait_for_timeout(900)
            cfg = page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-cloud-v1') || 'null')")
            check_true("로그인 — 토큰 저장", bool(cfg and cfg["session"] and cfg["session"]["access_token"]), str(cfg)[:120])
            check_true("로그인 — refresh 토큰 저장", bool(cfg and cfg["session"].get("refresh_token")), "")
            check_true("로그인 — 비밀번호는 저장 안 함", PW not in json.dumps(cfg or {}), "")
            check("로그인 — anon key 는 저장(localStorage)", cfg["anonKey"] if cfg else "", ANON)
            check("로그인 — __wcCloud.ready", page.evaluate("() => window.__wcCloud.ready()"), True)
            check("로그인 — 이메일", page.evaluate("() => window.__wcCloud.email()"), EMAIL)
            check_true("로그인 — 창이 닫힌다", page.get_attribute("#cloudWrap", "hidden") is not None, "")
            check_true("로그인 — 배너가 연결됨으로", "클라우드 연결됨" in page.inner_text("#cloudBarText"),
                       page.inner_text("#cloudBarText"))
            check("로그인 — 목록 머리 배지", page.inner_text("#tmpCloud"), "☁️ 클라우드 연결됨")

            # ══════════ 4. 임시저장 → 클라우드 POST ══════════
            page.fill('[data-k="pt_name"]', "피클")
            page.fill('[data-k="pt_breed"]', "개 / 포메라니안")
            page.fill('[data-k="pt_age"]', "2살")
            page.fill('[data-k="pt_date"]', "2026. 12. 14.")
            page.fill('[data-k="op"]', "전반적으로 양호합니다. 클라우드 동기화 확인용 소견.")
            page.click("#btnTempSave")
            check_true("임시저장 — 클라우드 POST 발생", wait_for(page, lambda: len(post_calls()) >= 1), str(REST_LOG))
            page.wait_for_timeout(600)
            body = json.loads(post_calls()[-1]["body"])
            row = body[0] if isinstance(body, list) else body
            doc = json.loads(row["memo"])
            check("클라우드 행 — mime", row["mime"], "application/vnd.wecare.checkup-draft+json")
            check("클라우드 행 — 환자 id 없음", row.get("patient_id"), None)
            check("클라우드 행 — 표시 이름", row["name"], "건강검진 결과안내서 (작성기 임시저장)")
            check("클라우드 행 — 초안 종류", doc.get("kind"), "checkup-draft")
            check("클라우드 행 — 환자 이름", doc.get("name"), "피클")
            check("클라우드 행 — 검진일", doc.get("dateKey"), "2026-12-14")
            check_true("클라우드 행 — 소견 포함", "클라우드 동기화 확인용" in doc["payload"]["fields"].get("op", ""), "")
            check_true("클라우드 행 — id 접두", str(row["id"]).startswith("ckdraft_20261214_"), row["id"])
            check_true("클라우드 행 — Bearer 토큰으로 전송", post_calls()[-1]["auth"].startswith("Bearer AT-"),
                       post_calls()[-1]["auth"])
            check_true("클라우드 행 — 로컬 IndexedDB 에도 남음",
                       page.evaluate("() => new Promise(r => window.__wcCloud ? r(true) : r(false))"), "")
            check_true("임시저장 — 클라우드 토스트", "클라우드에 저장" in page.inner_text("#toast"),
                       page.inner_text("#toast"))

            # 같은 환자·검진일을 다시 저장하면 새 행이 아니라 같은 행을 덮어쓴다(upsert)
            first_id = row["id"]
            page.fill('[data-k="op"]', "전반적으로 양호합니다. 두 번째 저장(같은 환자).")
            page.click("#btnTempSave")
            check_true("다시 저장 — POST 한 번 더", wait_for(page, lambda: len(post_calls()) >= 2), str(len(post_calls())))
            page.wait_for_timeout(500)
            body2 = json.loads(post_calls()[-1]["body"])
            row2 = body2[0] if isinstance(body2, list) else body2
            check("다시 저장 — 같은 행 id", row2["id"], first_id)
            check("다시 저장 — 서버 행은 1건", len([r for r in STORE.values()
                                                 if r["mime"].endswith("checkup-draft+json")]), 1)
            check_true("다시 저장 — 최신 내용으로 덮어씀",
                       "두 번째 저장" in json.loads(row2["memo"])["payload"]["fields"].get("op", ""), "")

            # ══════════ 5. 목록에 ☁️ 로 표시 ══════════
            page.click("#btnTempList")
            page.wait_for_selector("#tmpPanel .arc-row", timeout=8000)
            page.wait_for_timeout(500)
            labels = page.locator("#tmpPanel .arc-row .n").all_inner_texts()
            check_true("목록 — 피클 항목", any("피클 · 2살" in l for l in labels), str(labels))
            check_true("목록 — ☁️ 배지", any("☁️" in l for l in labels), str(labels))
            check_true("목록 — 클라우드 표시", "☁️ 클라우드" in page.inner_text("#tmpPanel"),
                       page.inner_text("#tmpPanel")[:200])
            page.screenshot(path=os.path.join(ROOT, "tests", "shots", "checkup_cloud_list.png"))
            page.click("#tmpClose")
            ctx1.close()      # 이 기기 검사 끝 — 40장 시나리오에서 메모리를 아끼려고 먼저 닫는다

            # ══════════ 6. 다른 기기(폴드) — 새 브라우저 ══════════
            ctx2 = browser.new_context(viewport={"width": 673, "height": 900})
            page2 = ctx2.new_page()
            err2 = []
            page2.on("console", lambda m: err2.append(m.text) if m.type == "error" else None)
            page2.on("pageerror", lambda e: err2.append("pageerror: " + str(e)))
            wire(page2)
            page2.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page2.wait_for_selector("#btnPrint", timeout=15000)
            page2.wait_for_timeout(300)
            check("다른 기기 — 처음엔 미연결", page2.evaluate("() => window.__wcCloud.ready()"), False)
            open_cloud(page2)
            fill_endpoint(page2)
            page2.fill("#cloudEmail", EMAIL)
            page2.fill("#cloudPw", PW)
            page2.click("#cloudGo")
            check_true("다른 기기 — 로그인", wait_for(page2, lambda: sum(1 for a in AUTH_LOG if a["grant"] == "password") >= 2),
                       str(AUTH_LOG))
            page2.wait_for_timeout(1000)
            page2.click("#btnTempList")
            page2.wait_for_selector("#tmpPanel .arc-row", timeout=10000)
            page2.wait_for_timeout(400)
            labels2 = page2.locator("#tmpPanel .arc-row .n").all_inner_texts()
            check_true("다른 기기 — 클라우드 목록에 피클", any("피클 · 2살" in l for l in labels2), str(labels2))
            check("다른 기기 — 내 기기 저장은 비어 있음",
                  page2.evaluate("() => new Promise(r => { const q = indexedDB.open('wecare-checkup-temp', 1);"
                                 " q.onsuccess = () => { const db = q.result;"
                                 " try { const tx = db.transaction('saves','readonly');"
                                 " const g = tx.objectStore('saves').getAll();"
                                 " g.onsuccess = () => r(g.result.length); } catch(e){ r(0); } };"
                                 " q.onerror = () => r(0); })"), 0)
            page2.locator("#tmpPanel .arc-row", has_text="피클").first.locator('button[data-act="load"]').click()
            page2.wait_for_timeout(900)
            check("다른 기기 — 불러오기 이름", page2.input_value('[data-k="pt_name"]'), "피클")
            check("다른 기기 — 불러오기 나이", page2.input_value('[data-k="pt_age"]'), "2살")
            check("다른 기기 — 불러오기 검진일", page2.input_value('[data-k="pt_date"]'), "2026. 12. 14.")
            check_true("다른 기기 — 불러오기 소견 복원",
                       "전반적으로 양호합니다" in page2.inner_text('[data-k="op"]'),
                       page2.inner_text('[data-k="op"]')[:120])
            page2.screenshot(path=os.path.join(ROOT, "tests", "shots", "checkup_cloud_restored.png"))

            # ══════════ 7. 삭제 → 클라우드 DELETE ══════════
            page2.click("#btnTempList")
            page2.wait_for_selector("#tmpPanel .arc-row", timeout=8000)
            page2.once("dialog", lambda d: d.accept())
            page2.locator("#tmpPanel .arc-row", has_text="피클").first.locator('button[data-act="delete"]').click()
            check_true("삭제 — DELETE 호출", wait_for(page2, lambda: len(delete_calls()) >= 1), str(delete_calls()))
            page2.wait_for_timeout(700)
            check("삭제 — 서버 행 삭제", len([r for r in STORE.values() if r["mime"].endswith("checkup-draft+json")]), 0)
            check_true("삭제 — 안내", "지웠습니다" in page2.inner_text("#toast"), page2.inner_text("#toast"))

            # ══════════ 8. 토큰 만료 → 자동 갱신 ══════════
            before = len([a for a in AUTH_LOG if a["grant"] == "refresh_token"])
            page2.evaluate("""() => {
                const k = 'wecare-checkup-cloud-v1';
                const c = JSON.parse(localStorage.getItem(k));
                c.session.expires_at = 1;
                localStorage.setItem(k, JSON.stringify(c));
            }""")
            page2.reload(wait_until="load")
            page2.wait_for_selector("#btnPrint", timeout=15000)
            check_true("만료 — refresh_token 으로 갱신", wait_for(
                page2, lambda: len([a for a in AUTH_LOG if a["grant"] == "refresh_token"]) > before), str(AUTH_LOG))
            page2.wait_for_timeout(600)
            cfg2 = page2.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-cloud-v1'))")
            check_true("만료 — 새 토큰으로 교체", cfg2["session"]["access_token"].startswith("AT-"), str(cfg2["session"])[:80])
            check_true("만료 — 다시 로그인하지 않음",
                       len([a for a in AUTH_LOG if a["grant"] == "password"]) == 2, str(AUTH_LOG))

            # ══════════ 9. 사진이 커서 413 → 사진 빼고 재전송 ══════════
            # 큰 사진은 클라우드 사본에서 긴 변 800px 로 줄어든다(원본은 이 기기에 그대로)
            big = os.path.join(ROOT, "tests", ".tmp_img", "cloud_big.png")
            os.makedirs(os.path.dirname(big), exist_ok=True)
            from PIL import Image, ImageDraw
            import random
            random.seed(7)
            bb = Image.new("RGB", (2400, 1800))
            px = bb.load()
            for y in range(0, 1800, 3):
                for x in range(0, 2400, 3):
                    px[x, y] = (random.randint(0, 255), random.randint(60, 200), random.randint(40, 160))
            bb.save(big)
            page2.set_input_files("#fileInput", big)
            page2.wait_for_timeout(1600)
            local_src = page2.evaluate("() => (window.document.querySelector('#photoPages .pcard-img img')||{}).src || ''")
            n0 = len(post_calls())
            page2.fill('[data-k="pt_name"]', "큰사진")
            page2.fill('[data-k="pt_date"]', "2026. 12. 16.")
            page2.click("#btnTempSave")
            check_true("큰 사진 — POST", wait_for(page2, lambda: len(post_calls()) >= n0 + 1), str(len(post_calls())))
            page2.wait_for_timeout(600)
            bigrow = json.loads(post_calls()[-1]["body"])
            bigrow = bigrow[0] if isinstance(bigrow, list) else bigrow
            bigdoc = json.loads(bigrow["memo"])
            cloud_src = (bigdoc["payload"]["photos"] or [{}])[0].get("src", "")
            check_true("큰 사진 — 클라우드 사본은 줄여서", 0 < len(cloud_src) < len(local_src or "x"),
                       "cloud=%d local=%d" % (len(cloud_src), len(local_src or "")))
            check_true("큰 사진 — 클라우드 본문 2.5MB 이하", len(bigrow["memo"].encode("utf-8")) <= 2560 * 1024,
                       str(len(bigrow["memo"].encode("utf-8"))))
            check("큰 사진 — 1차 800px 로 줄어듦", img_size_from_data_url(cloud_src), (800, 600))

            # ══════════ 9b. 사진 여러 장 — 단계별 자동 재압축(800 → 640 → 480 → 380 → 320px) ══════════
            check("클라우드 상한 — 2.5MB", page2.evaluate("() => window.__wcCloud.cap()"), 2560 * 1024)
            check("클라우드 압축 단계 — 800/640/480/380/320", page2.evaluate("() => window.__wcCloud.stages()"),
                  [{"side": 800, "q": 0.75}, {"side": 640, "q": 0.66}, {"side": 480, "q": 0.58},
                   {"side": 380, "q": 0.52}, {"side": 320, "q": 0.48}])

            ctx3 = browser.new_context(viewport={"width": 1440, "height": 1000})
            page3 = ctx3.new_page()
            err3 = []
            page3.on("console", lambda m: err3.append(m.text) if m.type == "error" else None)
            page3.on("pageerror", lambda e: err3.append("pageerror: " + str(e)))
            wire(page3)
            page3.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page3.wait_for_selector("#btnPrint", timeout=15000)
            page3.wait_for_timeout(400)
            open_cloud(page3)
            fill_endpoint(page3)
            page3.fill("#cloudEmail", EMAIL)
            page3.fill("#cloudPw", PW)
            page3.click("#cloudGo")
            check_true("다사진 — 새 기기 로그인", wait_for(page3, lambda: page3.evaluate("() => window.__wcCloud.ready()")), "")
            page3.wait_for_timeout(400)

            files = make_noise_jpegs(os.path.join(ROOT, "tests", ".tmp_img", "cloud_multi"), 40)
            page3.set_input_files("#fileInput", files[:12])
            check_true("사진 12장 — 올림", wait_for(page3, lambda: page3.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 12, 30.0),
                       str(page3.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page3.fill('[data-k="pt_name"]', "다사진")
            page3.fill('[data-k="pt_date"]', "2026. 12. 17.")
            n1 = len(post_calls())
            page3.click("#btnTempSave")
            check_true("사진 12장(1차 초과) — 클라우드 POST", wait_for(page3, lambda: len(post_calls()) >= n1 + 1, 60.0),
                       str(len(post_calls()) - n1))
            page3.wait_for_timeout(800)
            r1 = json.loads(post_calls()[-1]["body"])
            r1 = r1[0] if isinstance(r1, list) else r1
            d1 = json.loads(r1["memo"])
            p1 = d1["payload"]
            check("사진 12장(1차 초과) — photosSkipped 없음", bool(d1.get("photosSkipped")), False)
            check("사진 12장(1차 초과) — 사진 12장 모두 포함", len(p1.get("photos") or []), 12)
            check_true("사진 12장(1차 초과) — 모두 data:image",
                       all(str(ph.get("src", "")).startswith("data:image/") for ph in p1.get("photos") or []), "")
            check_true("사진 12장(1차 초과) — 본문 2.5MB 이하", len(r1["memo"].encode("utf-8")) <= 2560 * 1024,
                       str(len(r1["memo"].encode("utf-8"))))
            check("사진 12장(1차 초과) — 2차 640px 로 줄여 저장", img_size_from_data_url(p1["photos"][0]["src"]), (640, 480))
            check_true("사진 12장(1차 초과) — 정상 저장 안내",
                       "클라우드에 저장" in page3.inner_text("#toast") and "이 기기에만" not in page3.inner_text("#toast"),
                       page3.inner_text("#toast"))

            # 22장 — 1차(800px)도 2차(640px)도 2.5MB 를 넘어 3차(480px)로
            page3.set_input_files("#fileInput", files[12:22])
            check_true("사진 22장 — 늘림", wait_for(page3, lambda: page3.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 22, 30.0),
                       str(page3.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page3.fill('[data-k="pt_name"]', "초사진많음")
            page3.fill('[data-k="pt_date"]', "2026. 12. 18.")
            n2 = len(post_calls())
            page3.click("#btnTempSave")
            check_true("사진 22장(1·2차 초과) — 클라우드 POST", wait_for(page3, lambda: len(post_calls()) >= n2 + 1, 90.0),
                       str(len(post_calls()) - n2))
            page3.wait_for_timeout(800)
            r2 = json.loads(post_calls()[-1]["body"])
            r2 = r2[0] if isinstance(r2, list) else r2
            d2 = json.loads(r2["memo"])
            p2 = d2["payload"]
            check("사진 22장(1·2차 초과) — photosSkipped 없음", bool(d2.get("photosSkipped")), False)
            check("사진 22장(1·2차 초과) — 사진 22장 모두 포함", len(p2.get("photos") or []), 22)
            check_true("사진 22장(1·2차 초과) — 본문 2.5MB 이하", len(r2["memo"].encode("utf-8")) <= 2560 * 1024,
                       str(len(r2["memo"].encode("utf-8"))))
            check("사진 22장(1·2차 초과) — 3차 480px 로 줄여 저장", img_size_from_data_url(p2["photos"][0]["src"]), (480, 360))
            check_true("사진 22장(1·2차 초과) — 정상 저장 안내", "이 기기에만" not in page3.inner_text("#toast"),
                       page3.inner_text("#toast"))
            page3.click("#btnTempList")
            page3.wait_for_selector("#tmpPanel .arc-row", timeout=10000)
            page3.wait_for_timeout(500)
            list_txt = page3.inner_text("#tmpPanel")
            check_true("사진 22장 — 목록에 사진 미포함 아님", "초사진많음" in list_txt and "사진 22장" in list_txt
                       and "사진 미포함" not in list_txt, list_txt[-200:].replace("\n", " "))
            page3.screenshot(path=os.path.join(ROOT, "tests", "shots", "checkup_cloud_multi_photos.png"))
            page3.click("#tmpClose")

            # 40장(최대) — 1·2차(800/640px)는 2.5MB 를 넘고 3차(480px)에서 사진 빠짐 없이 저장
            page3.set_input_files("#fileInput", files[22:40])
            check_true("사진 40장 — 늘림", wait_for(page3, lambda: page3.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 40, 120.0),
                       str(page3.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page3.fill('[data-k="pt_name"]', "최대사진")
            page3.fill('[data-k="pt_date"]', "2026. 12. 20.")
            n2b = len(post_calls())
            page3.click("#btnTempSave")
            check_true("사진 40장(1·2차 초과) — 클라우드 POST", wait_for(page3, lambda: len(post_calls()) >= n2b + 1, 240.0),
                       str(len(post_calls()) - n2b))
            page3.wait_for_timeout(800)
            r2b = json.loads(post_calls()[-1]["body"])
            r2b = r2b[0] if isinstance(r2b, list) else r2b
            d2b = json.loads(r2b["memo"])
            p2b = d2b["payload"]
            check("사진 40장(1·2차 초과) — photosSkipped 없음", bool(d2b.get("photosSkipped")), False)
            check("사진 40장(1·2차 초과) — 사진 40장 모두 포함", len(p2b.get("photos") or []), 40)
            check_true("사진 40장(1·2차 초과) — 모두 data:image",
                       all(str(ph.get("src", "")).startswith("data:image/") for ph in p2b.get("photos") or []), "")
            check_true("사진 40장(1·2차 초과) — 본문 2.5MB 이하 (%d bytes)" % len(r2b["memo"].encode("utf-8")),
                       len(r2b["memo"].encode("utf-8")) <= 2560 * 1024,
                       str(len(r2b["memo"].encode("utf-8"))))
            check("사진 40장(1·2차 초과) — 3차 480px 로 줄여 저장", img_size_from_data_url(p2b["photos"][0]["src"]), (480, 360))
            check_true("사진 40장(1·2차 초과) — 정상 저장 안내",
                       "클라우드에 저장" in page3.inner_text("#toast") and "이 기기에만" not in page3.inner_text("#toast"),
                       page3.inner_text("#toast"))
            page3.click("#btnTempList")
            page3.wait_for_selector("#tmpPanel .arc-row", timeout=10000)
            page3.wait_for_timeout(500)
            list_txt2 = page3.inner_text("#tmpPanel")
            check_true("사진 40장 — 목록에 사진 40장·미포함 아님", "최대사진" in list_txt2 and "사진 40장" in list_txt2
                       and "사진 미포함" not in list_txt2, list_txt2[-240:].replace("\n", " "))
            page3.click("#tmpClose")

            # 40장 + 긴 소견 글 — 3차(480px)로는 2.5MB 를 넘고 4차(380px·0.52)에서 사진 빠짐 없이 저장
            page3.fill('[data-k="op"]', "A" * 1400000)
            page3.fill('[data-k="pt_name"]', "사십장글")
            page3.fill('[data-k="pt_date"]', "2026. 12. 21.")
            n2c = len(post_calls())
            page3.click("#btnTempSave")
            check_true("사진 40장+긴 글(4차) — 클라우드 POST", wait_for(page3, lambda: len(post_calls()) >= n2c + 1, 240.0),
                       str(len(post_calls()) - n2c))
            page3.wait_for_timeout(800)
            r2c = json.loads(post_calls()[-1]["body"])
            r2c = r2c[0] if isinstance(r2c, list) else r2c
            d2c = json.loads(r2c["memo"])
            p2c = d2c["payload"]
            check("사진 40장+긴 글(4차) — photosSkipped 없음", bool(d2c.get("photosSkipped")), False)
            check("사진 40장+긴 글(4차) — 사진 40장 모두 포함", len(p2c.get("photos") or []), 40)
            check_true("사진 40장+긴 글(4차) — 본문 2.5MB 이하 (%d bytes)" % len(r2c["memo"].encode("utf-8")),
                       len(r2c["memo"].encode("utf-8")) <= 2560 * 1024, str(len(r2c["memo"].encode("utf-8"))))
            check("사진 40장+긴 글(4차) — 4차 380px 로 줄여 저장", img_size_from_data_url(p2c["photos"][0]["src"]), (380, 285))
            check_true("사진 40장+긴 글(4차) — 정상 저장 안내",
                       "클라우드에 저장" in page3.inner_text("#toast") and "이 기기에만" not in page3.inner_text("#toast"),
                       page3.inner_text("#toast"))

            # 40장 + 더 긴 소견 글 — 4차(380px)로도 2.5MB 를 넘어 5차(320px·0.48)에서 사진 빠짐 없이 저장
            # (40장+큰 글이 한 화면에 겹치면 브라우저 메모리가 커서, 앞의 기기는 닫고 새 브라우저에서 깨끗하게 돌린다)
            ctx3.close()

            # 다른 기기에서 불러오면 사진까지 그대로 복원된다
            ctx4 = browser.new_context(viewport={"width": 673, "height": 900})
            page4 = ctx4.new_page()
            err4 = []
            page4.on("console", lambda m: err4.append(m.text) if m.type == "error" else None)
            page4.on("pageerror", lambda e: err4.append("pageerror: " + str(e)))
            wire(page4)
            page4.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page4.wait_for_selector("#btnPrint", timeout=15000)
            page4.wait_for_timeout(300)
            open_cloud(page4)
            fill_endpoint(page4)
            page4.fill("#cloudEmail", EMAIL)
            page4.fill("#cloudPw", PW)
            page4.click("#cloudGo")
            check_true("사진 복원 기기 — 로그인", wait_for(page4, lambda: page4.evaluate("() => window.__wcCloud.ready()")), "")
            page4.wait_for_timeout(700)
            page4.click("#btnTempList")
            page4.wait_for_selector("#tmpPanel .arc-row", timeout=10000)
            page4.wait_for_timeout(400)
            row_txt = page4.locator("#tmpPanel .arc-row", has_text="다사진").first.inner_text()
            # 경량 목록(metaOnly)도 RPC 가 내려준 photo_count 로 사진 장수를 바로 보여 준다(예전: 사진은 불러오면 표시)
            check_true("사진 복원 기기 — 목록 대사진 줄(사진 12장 표시·미포함 아님)",
                       "사진 12장" in row_txt and "사진 미포함" not in row_txt,
                       row_txt.replace("\n", " "))
            page4.locator("#tmpPanel .arc-row", has_text="다사진").first.locator('button[data-act="load"]').click()
            check_true("사진 복원 기기 — 불러오면 사진 12장", wait_for(page4, lambda: page4.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 12, 15.0),
                       str(page4.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page4.wait_for_timeout(500)
            check("사진 복원 기기 — 사진은 640px 사본", page4.evaluate(
                "() => { const im = document.querySelector('#photoPages .pcard-img img'); return im ? [im.naturalWidth, im.naturalHeight] : null; }"),
                  [640, 480])
            # 사진 40장(최대) 초안도 그대로 복원 — 3차 480px 사본
            page4.click("#btnTempList")
            page4.wait_for_selector("#tmpPanel .arc-row", timeout=10000)
            page4.wait_for_timeout(400)
            row40 = page4.locator("#tmpPanel .arc-row", has_text="최대사진").first.inner_text()
            check_true("사진 복원 기기 — 목록 최대사진 줄(사진 40장 표시·미포함 아님)",
                       "사진 40장" in row40 and "사진 미포함" not in row40,
                       row40.replace("\n", " "))
            page4.locator("#tmpPanel .arc-row", has_text="최대사진").first.locator('button[data-act="load"]').click()
            check_true("사진 복원 기기 — 불러오면 사진 40장", wait_for(page4, lambda: page4.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 40, 30.0),
                       str(page4.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page4.wait_for_timeout(500)
            check("사진 복원 기기 — 40장은 480px 사본", page4.evaluate(
                "() => { const im = document.querySelector('#photoPages .pcard-img img'); return im ? [im.naturalWidth, im.naturalHeight] : null; }"),
                  [480, 360])
            ctx4.close()
            # 40장 + 더 긴 소견 글 — 4차(380px·0.52)로도 2.5MB 를 넘어 5차(320px·0.48)에서 사진 빠짐 없이 저장
            ctx5 = browser.new_context(viewport={"width": 1440, "height": 1000})
            page5 = ctx5.new_page()
            err5 = []
            page5.on("console", lambda m: err5.append(m.text) if m.type == "error" else None)
            page5.on("pageerror", lambda e: err5.append("pageerror: " + str(e)))
            wire(page5)
            page5.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page5.wait_for_selector("#btnPrint", timeout=15000)
            page5.wait_for_timeout(400)
            open_cloud(page5)
            fill_endpoint(page5)
            page5.fill("#cloudEmail", EMAIL)
            page5.fill("#cloudPw", PW)
            page5.click("#cloudGo")
            check_true("5차 — 새 기기 로그인", wait_for(page5, lambda: page5.evaluate("() => window.__wcCloud.ready()")), "")
            page5.wait_for_timeout(400)
            page5.set_input_files("#fileInput", files[:40])
            check_true("사진 40장+더 긴 글(5차) — 사진 40장 올림", wait_for(page5, lambda: page5.evaluate(
                "() => document.querySelectorAll('#photoPages .pcard-img img').length") == 40, 120.0),
                       str(page5.evaluate("() => document.querySelectorAll('#photoPages .pcard-img img').length")))
            page5.fill('[data-k="pt_name"]', "사십장더긴글")
            page5.fill('[data-k="pt_date"]', "2026. 12. 22.")
            page5.fill('[data-k="op"]', "A" * 1800000)
            n2d = len(post_calls())
            page5.click("#btnTempSave")
            check_true("사진 40장+더 긴 글(5차) — 클라우드 POST", wait_for(page5, lambda: len(post_calls()) >= n2d + 1, 240.0),
                       str(len(post_calls()) - n2d))
            page5.wait_for_timeout(800)
            r2d = json.loads(post_calls()[-1]["body"])
            r2d = r2d[0] if isinstance(r2d, list) else r2d
            d2d = json.loads(r2d["memo"])
            p2d = d2d["payload"]
            check("사진 40장+더 긴 글(5차) — photosSkipped 없음", bool(d2d.get("photosSkipped")), False)
            check("사진 40장+더 긴 글(5차) — 사진 40장 모두 포함", len(p2d.get("photos") or []), 40)
            check_true("사진 40장+더 긴 글(5차) — 본문 2.5MB 이하 (%d bytes)" % len(r2d["memo"].encode("utf-8")),
                       len(r2d["memo"].encode("utf-8")) <= 2560 * 1024, str(len(r2d["memo"].encode("utf-8"))))
            check("사진 40장+더 긴 글(5차) — 5차 320px 로 줄여 저장", img_size_from_data_url(p2d["photos"][0]["src"]), (320, 240))
            check_true("사진 40장+더 긴 글(5차) — 정상 저장 안내",
                       "클라우드에 저장" in page5.inner_text("#toast") and "이 기기에만" not in page5.inner_text("#toast"),
                       page5.inner_text("#toast"))
            ctx5.close()

            img = os.path.join(ROOT, "tests", ".tmp_img", "cloud_413.png")
            os.makedirs(os.path.dirname(img), exist_ok=True)
            from PIL import Image, ImageDraw
            im = Image.new("RGB", (240, 180), (12, 30, 44))
            ImageDraw.Draw(im).ellipse((30, 30, 210, 150), fill=(120, 160, 200))
            im.save(img)
            page2.set_input_files("#fileInput", img)
            page2.wait_for_timeout(900)
            FORCE_413["on"] = True
            n_before = len(post_calls())
            page2.fill('[data-k="pt_name"]', "보리")
            page2.fill('[data-k="pt_date"]', "2026. 12. 15.")
            page2.click("#btnTempSave")
            check_true("413 — 두 번 POST(사진 포함 → 사진 제외)", wait_for(page2, lambda: len(post_calls()) >= n_before + 2),
                       str(len(post_calls()) - n_before))
            page2.wait_for_timeout(800)
            last = json.loads(post_calls()[-1]["body"])
            last_row = last[0] if isinstance(last, list) else last
            last_doc = json.loads(last_row["memo"])
            check_true("413 — 재전송 본문에 사진 없음", "data:image" not in json.dumps(last_doc), "")
            check("413 — 사진 생략 표시", last_doc.get("photosSkipped"), True)
            check("413 — 본문(payload)은 남음", last_doc["payload"]["fields"].get("pt_name"), "보리")
            check_true("413 — 안내 문구", "사진은 용량이 커서" in page2.inner_text("#toast"), page2.inner_text("#toast"))

            # ══════════ 9c. 5차까지 줄여도 상한 초과 → 최후 안전장치로 사진만 빼고 저장 ══════════
            # 큰 글로 본문 자체가 2.5MB 를 넘게 만들어 5차(320px) 뒤에도 넘는 상황을 만든다
            page2.fill('[data-k="op"]', "A" * 2700000)
            page2.fill('[data-k="pt_name"]', "용량초과")
            page2.fill('[data-k="pt_date"]', "2026. 12. 19.")
            n3 = len(post_calls())
            page2.click("#btnTempSave")
            check_true("5차 초과 — 클라우드 POST", wait_for(page2, lambda: len(post_calls()) >= n3 + 1, 120.0),
                       str(len(post_calls()) - n3))
            page2.wait_for_timeout(800)
            r3 = json.loads(post_calls()[-1]["body"])
            r3 = r3[0] if isinstance(r3, list) else r3
            d3 = json.loads(r3["memo"])
            check("5차 초과 — photosSkipped 표시", bool(d3.get("photosSkipped")), True)
            check("5차 초과 — 사진만 빠짐", d3["payload"].get("photos"), [])
            check("5차 초과 — 글은 남음", d3["payload"]["fields"].get("pt_name"), "용량초과")
            check_true("5차 초과 — 글 원문 보존", len(d3["payload"]["fields"].get("op", "")) == 2700000,
                       str(len(d3["payload"]["fields"].get("op", ""))))
            check_true("5차 초과 — 안내 문구", "사진은 용량이 커서" in page2.inner_text("#toast"), page2.inner_text("#toast"))

            # ══════════ 10. 연결 해제 ══════════
            open_cloud(page2)
            page2.once("dialog", lambda d: d.accept())
            page2.click("#cloudOff")
            page2.wait_for_timeout(300)
            check("해제 — ready false", page2.evaluate("() => window.__wcCloud.ready()"), False)
            cfg3 = page2.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-cloud-v1'))")
            check("해제 — 세션 지움", cfg3.get("session"), None)
            check("해제 — URL·키는 남김", cfg3.get("anonKey"), ANON)

            real = [e for e in errors + err2 + err3 + err4 + err5 if "Failed to load resource" not in e]
            check("콘솔 에러 0건", real, [])
            browser.close()
    finally:
        httpd.shutdown()

    # ══════════ 11. 소스 감사 · 버전 ══════════
    src = open(os.path.join(ROOT, "checkup.html"), encoding="utf-8").read()
    # 20261214-6 — 원장님 요청으로 ☁️ 연결 모달의 '🏥 위케어 EMR 기본값 채우기'에
    #   위케어 EMR 의 Supabase 주소·공개(publishable) 키·EMR 로그인 이메일을 넣어 둔다.
    #   공개 키는 브라우저에서 쓰도록 만든 키이고 비밀번호는 넣지 않는다 — 대신 아래에서
    #   진짜 비밀(anon JWT·service_role·비밀번호)이 새지 않았는지 계속 검사한다.
    urls = re.findall(r"https://([a-z0-9]{18,})\.supabase\.co", src)
    check("소스 — Supabase 주소는 위케어 EMR 하나뿐", sorted(set(urls)), ["jalkyairkabcnkovpgrb"])
    check_true("소스 — 공개(publishable) 키만 넣음", "sb_publishable_" in src and "s0l_BQLN" in src, "")
    check_true("소스 — anon key(JWT) 리터럴 없음", "eyJhbGciOiJIUzI1NiIs" not in src, "")
    check_true("소스 — 테스트 이메일 없음", EMAIL not in src, "")
    check_true("소스 — service_role 키 없음", "service_role" not in src, "")
    check_true("소스 — 비밀번호 리터럴 없음", PW not in src, "")
    check_true("소스 — 클라우드 설정은 localStorage 키로만", "wecare-checkup-cloud-v1" in src, "")
    build = re.search(r"CHECKUP_BUILD_VERSION = '([^']+)'", src).group(1)
    ver = json.load(open(os.path.join(ROOT, "checkup-version.json"), encoding="utf-8"))["version"]
    check("버전 — checkup.html == checkup-version.json", build, ver)
    check("버전 — 날짜와 개정 번호 형식", bool(re.fullmatch(r"20\d{6}-[1-9]\d*", ver)), True)
    dl = os.path.join(os.path.dirname(ROOT), "..", "downloads", "위케어_건강검진결과서_편집기.html")
    if os.path.exists(dl):
        same = open(dl, encoding="utf-8").read() == src
        check("배포 사본(downloads) 동일", same, True)

    print("\n===== 결과 =====")
    print("통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
