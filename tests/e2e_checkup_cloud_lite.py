#!/usr/bin/env python3
"""검진서 작성기(checkup.html) ☁️ 초경량 클라우드 목록·본문 지연 로드 E2E.

python3 tests/e2e_checkup_cloud_lite.py
Playwright Chromium + 로컬 http 서버, Supabase 는 가짜 서버(e2e_checkup_cloud)로 가로챈다.

확인 항목
 1) 목록은 POST /rest/v1/rpc/checkup_draft_list {p_limit:200} 만으로 받는다 —
    GET /attachments?mime=eq… (본문 46MB 통째) 요청이 0건, cloudRows 는 metaOnly(본문 없음) 3건
 2) 경량 행 표시 — 이름·나이·검진일·차트번호, 사진은 서버 photo_count 로 '사진 N장' 표시
 3) 불러오기 — 누른 1건만 GET /attachments?id=eq.<id>&limit=1 로 내려받아 복원
 4) 재검진 — 경량 행에서 눌러도 1건만 내려받아 이전 검진 연결
 5) 파일(JSON) 저장 — 경량 행에서 눌러도 1건 내려받아 내보내기
 6) 목록 조회 실패(500) → cloudListOk=false · 기기 보관 초안 자동 업로드 0건(중복 재업로드 차단)
    이후 목록 조회가 성공하면 그때 기기 보관 1건을 올린다
 7) 이미 클라우드에 있는 초안(draftKey 행 id 해시 일치)은 자동 업로드하지 않는다
 8) RPC 없는 옛 서버(404) → 옛 조회로 안전 폴백(목록 그대로 보임)
 9) 본문 1건 조회 실패 → 안내 토스트, 화면은 그대로
10) 소스에 환자 정보·비밀번호 없음 (e2e_checkup_cloud 소스 감사에서 함께 확인)
"""
import hashlib
import json
import os
import time

from playwright.sync_api import sync_playwright

import e2e_checkup_cloud as cloud

MIME = cloud.CLOUD_MIME
ROWS = "#tmpList .arc-row"
NAME = '[data-k="pt_name"]'
WEIGHT = '[data-k="wt"]'
CHART = '#ckChartNo[data-k="pt_chart"]'

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


def draft_id(day, identity):
    """cloudDraftIdSync 와 같은 값 — 'ckdraft_' + 날짜 + '_' + SHA-256(identity JSON) 앞 32 hex."""
    js = json.dumps(identity, ensure_ascii=False, separators=(",", ":"))
    return "ckdraft_" + day.replace("-", "") + "_" + hashlib.sha256(js.encode("utf-8")).hexdigest()[:32]


def make_remote(rid, name, age, day, chart, weight, at, updated, draft_key=None, photos=0, done=None, done_at=None, sent=None, sent_at=None):
    fields = {"pt_name": name, "pt_date": day, "wt": weight}
    if chart:
        fields["pt_chart"] = chart
    payload = {"v": 2, "name": name, "dateKey": day, "fields": fields}
    if photos:
        payload["photos"] = [{"id": "ph%d" % i, "src": "data:image/png;base64,AA"} for i in range(photos)]
    if draft_key:
        payload["draftKey"] = draft_key
    memo = {"kind": "checkup-draft", "v": 1, "app": "wecare-checkup-editor", "name": name, "age": age,
            "dateKey": day, "at": at, "photosSkipped": False, "payload": payload}
    if done is not None:
        memo["done"] = bool(done)
        memo["doneAt"] = done_at if done_at is not None else at
    if sent is not None:
        memo["sent"] = bool(sent)
        memo["sentAt"] = sent_at if sent_at is not None else at
    return {"id": rid, "patient_id": None, "visit_id": None,
            "name": "건강검진 결과안내서 (작성기 임시저장)", "mime": MIME,
            "data_url": "", "thumb_url": "", "storage_path": "",
            "memo": json.dumps(memo, ensure_ascii=False), "taken_at": day + "T00:00:00",
            "author": "", "updated_at": updated}


def draft_local(rid, name, age, day, chart, weight, at, draft_key=None):
    fields = {"pt_name": name, "pt_date": day, "wt": weight}
    if chart:
        fields["pt_chart"] = chart
    payload = {"v": 2, "name": name, "dateKey": day, "fields": fields}
    if draft_key:
        payload["draftKey"] = draft_key
    return {"id": rid, "name": name, "age": age, "dateKey": day, "at": at, "payload": payload}


def seed_local(page, rows):
    return page.evaluate("""rows => new Promise((resolve, reject) => {
        const req = indexedDB.open('wecare-checkup-temp', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('saves', 'readwrite');
            const store = tx.objectStore('saves');
            rows.forEach(r => store.put(r));
            tx.oncomplete = () => { db.close(); resolve(true); };
            tx.onabort = () => reject(tx.error);
        };
    })""", rows)


def open_page(browser, url, width=1440, height=1000):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("dialog", lambda d: d.accept())
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    cloud.wire(page)
    config = {"url": cloud.URL, "anonKey": cloud.ANON,
              "session": {"access_token": "AT-1", "refresh_token": "RT-1",
                          "expires_at": 4102444800, "user": {"email": cloud.EMAIL}}}
    page.add_init_script("localStorage.setItem('wecare-checkup-cloud-v1', JSON.stringify("
                         + json.dumps(config) + "));")
    page.goto(url + "checkup.html")
    page.wait_for_selector("#btnPrint", timeout=20000)
    assert page.evaluate("window.__wcCloud.ready()") is True
    return page, errors


def wait_listed(page, count=None, timeout=15.0):
    end = time.time() + timeout
    while time.time() < end:
        st = page.evaluate("() => window.__wcCloud.state()")
        if st.get("listOk") and (count is None or len(page.evaluate("() => window.__wcCloud.rows()")) == count):
            return True
        page.wait_for_timeout(100)
    return False


def open_list(page, count=None):
    if not page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
        page.eval_on_selector("#btnTempList", "el => el.click()")
    page.wait_for_selector("#tmpPanel.open")
    if count is not None:
        page.wait_for_function("n => document.querySelectorAll('#tmpList .arc-row').length === n", arg=count,
                               timeout=8000)
    page.wait_for_timeout(150)


def rest_since(n):
    return cloud.REST_LOG[n:]


def rpc_calls(logs):
    return [r for r in logs if r["path"].endswith("/rpc/checkup_draft_list")]


def full_list_gets(logs):
    """본문 통째 다운로드(옛 목록 조회: mime=eq… 또는 id 없는 GET)"""
    return [r for r in logs if r["method"] == "GET" and r["path"].endswith("/attachments")
            and "id=eq." not in r["query"]]


def one_gets(logs):
    return [r for r in logs if r["method"] == "GET" and r["path"].endswith("/attachments")
            and "id=eq." in r["query"]]


def att_posts(logs):
    return [r for r in logs if r["method"] == "POST" and r["path"].endswith("/attachments")]


def main():
    cloud.PORT = 0
    cloud.STORE.clear()
    cloud.REST_LOG.clear()
    cloud.AUTH_LOG.clear()
    cloud.RPC_MODE["fail"] = 0
    cloud.RPC_OLD["on"] = False
    cloud.FETCH_FAIL["on"] = False
    server = cloud.start_server()
    url = "http://127.0.0.1:%d/" % server.server_port
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            R1 = "ckdraft_20261218_" + "a" * 32
            DK = "b" * 32
            R2 = draft_id("2026-12-19", ["draft", DK, "", "합성초안", "2026-12-19"])
            R3 = "ckdraft_20261220_" + "c" * 32
            R4 = "ckdraft_20261217_" + "d" * 32
            T = 1798300000000
            cloud.STORE[R1] = make_remote(R1, "합성차트", "3살", "2026-12-18", "50001", "6.5", T - 1000,
                                          "2026-12-27T01:00:00.000Z", photos=3)
            cloud.STORE[R2] = make_remote(R2, "합성초안", "4살", "2026-12-19", "", "5.5", T - 2000,
                                          "2026-12-27T01:01:00.000Z", draft_key=DK)
            cloud.STORE[R3] = make_remote(R3, "합성예전", "5살", "2026-12-20", "", "7.5", T - 3000,
                                          "2026-12-27T01:02:00.000Z")
            cloud.STORE[R4] = make_remote(R4, "합성재검", "6살", "2026-12-17", "50002", "8.5", T - 4000,
                                          "2026-12-27T01:03:00.000Z")

            # ═══════ 1~3. 경량 목록 + 지연 로드(불러오기) ═══════
            page, errors = open_page(browser, url)
            check_true("1-0 목록 조회 성공(listOk)", wait_listed(page, 4), str(page.evaluate("() => window.__wcCloud.state()")))
            logs = rest_since(0)
            rpcs = rpc_calls(logs)
            check("1-1 RPC 1회 호출", len(rpcs), 1)
            check("1-2 RPC 경로", rpcs[0]["path"] if rpcs else "", "/rest/v1/rpc/checkup_draft_list")
            check("1-3 RPC 본문 p_limit 200", json.loads(rpcs[0]["body"]) if rpcs else None, {"p_limit": 200})
            check_true("1-4 RPC Bearer 토큰", bool(rpcs) and rpcs[0]["auth"].startswith("Bearer AT-"), "")
            check("1-5 목록 조회에 본문 통째 GET 없음", len(full_list_gets(logs)), 0)
            rows = page.evaluate("() => window.__wcCloud.rows().map(r => ({id:r.id, metaOnly:r.metaOnly, payload:r.payload, name:r.name, chartNo:r.chartNo, dateKey:r.dateKey, photosSkipped:r.photosSkipped}))")
            check("1-6 클라우드 행 4건", len(rows), 4)
            check_true("1-7 모두 metaOnly · 본문 없음", all(r["metaOnly"] and r["payload"] is None for r in rows), str(rows)[:200])
            by_id = {r["id"]: r for r in rows}
            check("1-8 경량 메타 — 이름·차트·검진일",
                  [by_id[R1]["name"], by_id[R1]["chartNo"], by_id[R1]["dateKey"]],
                  ["합성차트", "50001", "2026-12-18"])
            check("1-9 경량 메타 — 번호 없는 행", [by_id[R3]["name"], by_id[R3]["chartNo"]], ["합성예전", ""])

            open_list(page, 4)
            row_txt = page.locator(ROWS, has_text="합성차트").first.inner_text()
            check_true("2-1 목록 — 이름·나이·차트번호·검진일", all(s in row_txt for s in
                       ["합성차트", "3살", "#50001", "검진일 2026-12-18"]), row_txt.replace("\n", " "))
            check_true("2-2 목록 — 경량 클라우드 줄도 서버 photo_count 로 사진 3장 표시", "사진 3장" in row_txt, row_txt.replace("\n", " "))
            check_true("2-2b 목록 — 사진 0장인 클라우드 줄(사진 0장)",
                       "사진 0장" in page.locator(ROWS, has_text="합성예전").first.inner_text(),
                       page.locator(ROWS, has_text="합성예전").first.inner_text().replace("\n", " "))
            check_true("2-3 목록 — 재검진 버튼(차트번호 있는 행)", page.locator(ROWS, has_text="합성차트").first.locator('button[data-act="followup"]').count() == 1, "")
            check_true("2-4 목록 — 번호 없는 행은 재검진 버튼 없음", page.locator(ROWS, has_text="합성예전").first.locator('button[data-act="followup"]').count() == 0, "")

            n0 = len(cloud.REST_LOG)
            page.locator(ROWS, has_text="합성차트").first.locator('button[data-act="load"]').click()
            check_true("3-1 불러오기 — 1건만 GET", cloud.wait_for(page, lambda: len(one_gets(rest_since(n0))) == 1), str([r["query"] for r in one_gets(rest_since(n0))]))
            g = one_gets(rest_since(n0))[0]
            check_true("3-2 그 행 id 만 요청", ("id=eq." + R1) in g["query"] and "limit=1" in g["query"], g["query"])
            check_true("3-3 본문 통째 GET 없음", len(full_list_gets(rest_since(n0))) == 0, "")
            page.wait_for_function("document.getElementById('tmpPanel').classList.contains('open') === false", timeout=6000)
            page.wait_for_timeout(300)
            check("3-4 불러오기 — 환자명", page.input_value(NAME), "합성차트")
            check("3-5 불러오기 — 체중", page.input_value(WEIGHT), "6.5")
            check("3-6 불러오기 — 차트번호", page.input_value(CHART), "50001")
            check("3-7 불러온 행은 캐시에 본문 채움", page.evaluate(
                "id => { const r = window.__wcCloud.rows().find(x => x.id === id); return !!(r && r.payload && r.metaOnly === false); }", R1), True)
            check_true("3-8 불러오기 안내", "합성차트" in page.inner_text("#toast") and "불러왔습니다" in page.inner_text("#toast"),
                       page.inner_text("#toast"))
            check("3-9 불러오기까지 POST 없음", len(att_posts(rest_since(0))), 0)

            # ═══════ 5. 파일(JSON) 저장 — 경량 행에서도 1건만 내려받는다 ═══════
            open_list(page, 4)
            n1 = len(cloud.REST_LOG)
            with page.expect_download(timeout=8000) as dl:
                page.locator(ROWS, has_text="합성초안").first.locator('button[data-act="export"]').click()
            check_true("5-1 파일 저장 — 1건만 GET", cloud.wait_for(page, lambda: len(one_gets(rest_since(n1))) == 1), str(one_gets(rest_since(n1))))
            check_true("5-2 그 행 id 만 요청", ("id=eq." + R2) in one_gets(rest_since(n1))[0]["query"], "")
            dpath = dl.value.path()
            data = json.load(open(dpath, encoding="utf-8"))
            check("5-3 내보낸 JSON — 환자명·체중", [data["fields"]["pt_name"], data["fields"]["wt"]], ["합성초안", "5.5"])
            check_true("5-4 내보낸 파일 이름", "건강검진_합성초안_2026-12-19.json" in dl.value.suggested_filename, dl.value.suggested_filename)
            page.click("#tmpClose")
            page.wait_for_timeout(150)
            ctx_errors = list(errors)
            page.close()

            # ═══════ 4. 재검진 — 경량 행에서 눌러도 1건만 내려받는다 ═══════
            page, errors2 = open_page(browser, url)
            check_true("4-0 새 기기 목록", wait_listed(page, 4), "")
            open_list(page, 4)
            n2 = len(cloud.REST_LOG)
            page.locator(ROWS, has_text="합성재검").first.locator('button[data-act="followup"]').click()
            check_true("4-1 재검진 — 1건만 GET", cloud.wait_for(page, lambda: len(one_gets(rest_since(n2))) == 1), str(one_gets(rest_since(n2))))
            check_true("4-2 그 행 id 만 요청", ("id=eq." + R4) in one_gets(rest_since(n2))[0]["query"], "")
            page.wait_for_timeout(500)
            check("4-3 재검진 — 차트번호 적용", page.input_value(CHART), "50002")
            check("4-4 재검진 — 환자명 적용", page.input_value(NAME), "합성재검")
            check_true("4-5 재검진 — 이전 검진 연결 표시", page.locator("#ckPrior").is_visible(), "")
            check("4-6 재검진 — 이번 검사 체중 비움", page.input_value(WEIGHT), "")
            check("4-7 재검진 — POST 없음", len(att_posts(rest_since(n0))), 0)
            page.close()

            # ═══════ 6. 목록 조회 실패 → 자동 업로드 0건 ═══════
            cloud.RPC_MODE["fail"] = 500
            page, errors3 = open_page(browser, url)
            # 기기 보관 초안 1건(클라우드에 없는 새 환자)을 심는다
            seed_local(page, [draft_local("t-new-local", "합성신규", "2살", "2026-12-22", "70001", "4.0", T - 5000,
                                          draft_key="e" * 32)])
            page.wait_for_timeout(600)
            check_true("6-2 조회 실패 — 오류 문구", cloud.wait_for(page, lambda: page.evaluate("() => window.__wcCloud.state().err") != ""),
                       str(page.evaluate("() => window.__wcCloud.state()")))
            check("6-1b 조회 실패 — listOk false", page.evaluate("() => window.__wcCloud.listOk()"), False)
            n3 = len(cloud.REST_LOG)
            r = page.evaluate("() => window.__wcCloud.autoUpload()")
            check("6-3 조회 실패 상태 autoUpload 0건", r, 0)
            page.wait_for_timeout(500)
            check("6-4 조회 실패 상태 POST 없음", len(att_posts(rest_since(n3))), 0)
            # 로그인 중 임시저장(직접 저장)은 이 기기에 남고 클라우드 POST 1회는 정상
            page.fill(NAME, "합성직접")
            page.fill('[data-k="pt_date"]', "2026. 12. 23.")
            page.click("#btnTempSave")
            check_true("6-6 직접 저장 — 클라우드 POST 1회", cloud.wait_for(page, lambda: len(att_posts(rest_since(n3))) == 1), str(len(att_posts(rest_since(n3)))))
            page.wait_for_timeout(600)
            check("6-7 직접 저장 뒤에도 자동 업로드 0건(신규 초안만)", len(att_posts(rest_since(n3))), 1)

            # ═══════ 6b. 목록이 성공하면 그때 기기 보관 1건을 올린다 ═══════
            cloud.RPC_MODE["fail"] = 0
            n4 = len(cloud.REST_LOG)
            page.evaluate("() => document.querySelector('#tmpCloudSync').click()")
            check_true("6-8 조회 성공 후 기기 보관 1건 업로드", cloud.wait_for(page, lambda: len(att_posts(rest_since(n4))) == 1, 12.0),
                       str([json.loads(p["body"])[0]["memo"][:60] for p in att_posts(rest_since(n4))]))
            page.wait_for_timeout(500)
            posted = att_posts(rest_since(n4))
            check_true("6-9 올라간 초안은 합성신규", bool(posted) and "합성신규" in posted[0]["body"], "")
            check_true("6-10 올라간 행 id 형식", bool(posted) and json.loads(posted[0]["body"])[0]["id"].startswith("ckdraft_20261222_"), "")
            check("6-11 기기 보관 초안은 다시 안 올림(추가 POST 0)", len(att_posts(rest_since(n4))), 1)
            page.evaluate("() => window.__wcCloud.autoUpload()")
            page.wait_for_timeout(500)
            check("6-12 다시 autoUpload 해도 추가 POST 0", len(att_posts(rest_since(n4))), 1)
            page.close()

            # ═══════ 7. 이미 클라우드에 있는 초안(draftKey 행)은 자동 업로드 안 함 ═══════
            page, errors4 = open_page(browser, url)
            check_true("7-0 목록(합성직접·합성신규 추가 후 6건)", wait_listed(page, 6), str(len(page.evaluate("() => window.__wcCloud.rows()"))))
            seed_local(page, [draft_local("t-dup-local", "합성초안", "4살", "2026-12-19", "", "5.5", T - 2000, draft_key=DK)])
            n5 = len(cloud.REST_LOG)
            check("7-1 같은 기록 — 결정적 행 id 일치", page.evaluate(
                "() => { const r = { id:'t-dup-local', name:'합성초안', age:'4살', dateKey:'2026-12-19', at:" + str(T - 2000) + ", payload:{v:2, draftKey:'" + DK + "', name:'합성초안', dateKey:'2026-12-19', fields:{pt_name:'합성초안', pt_date:'2026-12-19'}}}; return window.__wcCloud.draftId(r); }"), R2)
            r2 = page.evaluate("() => window.__wcCloud.autoUpload()")
            page.wait_for_timeout(500)
            check("7-2 이미 클라우드에 있는 초안 autoUpload 0건", r2, 0)
            check("7-3 POST 없음", len(att_posts(rest_since(n5))), 0)
            open_list(page, 6)
            labels = page.locator(ROWS + " .n").all_inner_texts()
            check("7-4 목록에 합성초안은 한 줄만(중복 없음)", sum(1 for l in labels if "합성초안" in l), 1)
            check("7-5 목록 행 6건", len(labels), 6)
            page.close()

            # ═══════ 9. 본문 1건 조회 실패 → 안내, 화면 유지 ═══════
            page, errors5 = open_page(browser, url)
            check_true("9-0 목록", wait_listed(page, 6), "")
            open_list(page, 6)
            cloud.FETCH_FAIL["on"] = True
            page.locator(ROWS, has_text="합성차트").first.locator('button[data-act="load"]').click()
            check_true("9-1 실패 안내 토스트", cloud.wait_for(page, lambda: "불러오지 못했습니다" in page.inner_text("#toast")), page.inner_text("#toast"))
            page.wait_for_timeout(200)
            check("9-2 불러오지 않음(화면 그대로)", page.input_value(NAME), "")
            check_true("9-3 목록 패널 유지", page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"), "")
            page.click("#tmpClose")
            cloud.FETCH_FAIL["on"] = False
            page.close()

            # ═══════ 8. RPC 404(옛 서버) → 옛 조회 폴백 ═══════
            before_store = dict(cloud.STORE)
            cloud.RPC_MODE["fail"] = 404
            n6 = len(cloud.REST_LOG)
            page, errors6 = open_page(browser, url)
            check_true("8-1 404 — 폴백으로 목록 성공", wait_listed(page, 6), str(page.evaluate("() => window.__wcCloud.state()")))
            logs6 = rest_since(n6)
            check_true("8-2 폴백 — 옛 조회 GET 1회", len(full_list_gets(logs6)) == 1, str(len(full_list_gets(logs6))))
            check_true("8-3 폴백 행은 전체 payload 포함",
                       page.evaluate("() => window.__wcCloud.rows().every(r => r.payload && !r.metaOnly)"), "")
            open_list(page, 6)
            check_true("8-4 폴백 목록 표시", page.locator(ROWS).count() == 6, str(page.locator(ROWS).count()))
            page.locator(ROWS, has_text="합성차트").first.locator('button[data-act="load"]').click()
            page.wait_for_timeout(600)
            check("8-5 폴백 목록에서 불러오기(추가 GET 없이 캐시)", page.input_value(NAME), "합성차트")
            check("8-6 404 폴백에서도 서버 변경 없음", sorted(cloud.STORE.keys()), sorted(before_store.keys()))
            page.close()
            cloud.RPC_MODE["fail"] = 0

            # ═══════ 10. 번호 없음(차트번호 미입력) 로컬+클라우드 중복 1줄 병합 ═══════
            cloud.STORE.clear()
            BASE = 1798310460000            # 분 경계(base % 60000 == 0)
            L1, L2 = "t-num-1", "t-num-2"
            C = {k: "ckdraft_20261224_" + ch * 32 for k, ch in
                 (("exact", "1"), ("minute", "2"), ("diffmin", "3"), ("diffday", "4"), ("diffname", "5"))}
            cloud.STORE[C["exact"]] = make_remote(C["exact"], "합성정확", "3살", "2026-12-24", "", "9.1", BASE + 1000,
                                                  "2026-12-27T02:00:00.000Z")
            cloud.STORE[C["minute"]] = make_remote(C["minute"], "합성같은분", "4살", "2026-12-24", "", "9.2", BASE + 30000,
                                                   "2026-12-27T02:01:00.000Z")
            cloud.STORE[C["diffmin"]] = make_remote(C["diffmin"], "합성다른분", "5살", "2026-12-24", "", "9.3", BASE - 30000,
                                                    "2026-12-27T02:02:00.000Z")
            cloud.STORE[C["diffday"]] = make_remote(C["diffday"], "합성다른날", "6살", "2026-12-23", "", "9.4", BASE + 1000,
                                                    "2026-12-27T02:03:00.000Z")
            cloud.STORE[C["diffname"]] = make_remote(C["diffname"], "합성클라우드", "7살", "2026-12-24", "", "9.5", BASE + 5000,
                                                     "2026-12-27T02:04:00.000Z")
            page, errors7 = open_page(browser, url)
            seed_local(page, [
                draft_local(L1, "합성정확", "3살", "2026-12-24", "", "4.4", BASE + 1000, draft_key="1" * 32),
                draft_local(L2, "합성같은분", "4살", "2026-12-24", "", "4.5", BASE + 2000, draft_key="2" * 32),
                draft_local("t-num-3", "합성다른분", "5살", "2026-12-24", "", "4.6", BASE + 2000, draft_key="3" * 32),
                draft_local("t-num-4", "합성다른날", "6살", "2026-12-24", "", "4.7", BASE + 1000, draft_key="4" * 32),
                draft_local("t-num-5", "합성로컬", "7살", "2026-12-24", "", "4.8", BASE + 5000, draft_key="5" * 32),
                draft_local("t-num-6", "합성업로드", "8살", "2026-12-26", "", "4.9", BASE + 7000, draft_key="6" * 32),
            ])
            n7 = len(cloud.REST_LOG)
            page.reload()
            page.wait_for_selector("#btnPrint", timeout=20000)
            check_true("10-0 목록 수신(listOk)", wait_listed(page), str(page.evaluate("() => window.__wcCloud.state()")))
            check_true("10-1 번호 없음 같은 이름·검진일·시각 → 1줄(#tempCount 9)", cloud.wait_for(page, lambda: page.evaluate(
                "() => document.getElementById('tempCount') && document.getElementById('tempCount').textContent === '9'")), page.inner_text("#tempCount"))
            open_list(page, 9)
            labels = page.locator(ROWS + " .n").all_inner_texts()
            check("10-2 합성정확 1줄 병합", sum(1 for l in labels if "합성정확" in l), 1)
            check("10-3 합성같은분 1줄 병합(같은 분)", sum(1 for l in labels if "합성같은분" in l), 1)
            check("10-4 합성다른분 2줄 유지(다른 분)", sum(1 for l in labels if "합성다른분" in l), 2)
            check("10-5 합성다른날 2줄 유지(다른 검진일)", sum(1 for l in labels if "합성다른날" in l), 2)
            check("10-6 합성로컬/합성클라우드 2줄 유지(다른 이름)",
                  sum(1 for l in labels if ("합성로컬" in l) or ("합성클라우드" in l)), 2)
            check("10-7 합성업로드 1줄", sum(1 for l in labels if "합성업로드" in l), 1)
            check("10-8 #tempCount = 9줄", page.inner_text("#tempCount"), "9")
            row_exact = page.locator(ROWS, has_text="합성정확").first.inner_text()
            check_true("10-9 병합된 줄에 ☁️ 배지 보존", "☁️" in row_exact and "클라우드" in row_exact, row_exact.replace("\n", " "))
            check_true("10-10 병합된 줄에 로컬 사진 정보 유지(이름·나이·검진일)",
                       all(s in row_exact for s in ["합성정확", "3살", "번호 없음", "검진일 2026-12-24"]), row_exact.replace("\n", " "))
            # 중복 업로드 방지 — 정확 일치·같은 분 일치 차트번호 없는 로컬 초안은 재업로드하지 않는다
            page.wait_for_timeout(1200)
            posts10 = att_posts(rest_since(n7))
            posted_names = [json.loads(p["body"])[0]["memo"] for p in posts10]
            check_true("10-11 중복 차트번호 없음 초안 재업로드 없음(합성정확·합성같은분 안 올라감)",
                       all(("합성정확" not in m) and ("합성같은분" not in m) for m in posted_names),
                       str([n["payload"]["fields"]["pt_name"] if isinstance(n, dict) else n[:20] for n in posted_names]))
            check("10-12 서버 변경 없음(중복 행 0)", sorted(cloud.STORE.keys()) == sorted(list(C.values()) + [json.loads(p["body"])[0]["id"] for p in posts10]), True)
            # 병합된 줄은 로컬 payload 로 바로 불러온다(추가 GET 없음)
            n8 = len(cloud.REST_LOG)
            page.locator(ROWS, has_text="합성정확").first.locator('button[data-act="load"]').click()
            page.wait_for_function("document.getElementById('tmpPanel').classList.contains('open') === false", timeout=6000)
            page.wait_for_timeout(300)
            check("10-13 병합 줄 → 로컬 payload 로 바로 불러오기", [page.input_value(NAME), page.input_value(WEIGHT)], ["합성정확", "4.4"])
            check("10-14 그 때 추가 GET 없음", len(one_gets(rest_since(n8))), 0)
            page.close()

            real = [e for e in ctx_errors + errors2 + errors3 + errors4 + errors5 + errors6 + errors7
                    if "Failed to load resource" not in e and "503" not in e and "500" not in e]
            check("콘솔·페이지 오류 없음", real[:3], [])
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    print("\n통과 %d / %d" % (len(passed), len(passed) + len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
