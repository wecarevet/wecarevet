#!/usr/bin/env python3
"""검진서 작성기(checkup.html) 저장 목록 — 완료 · 발송 완료 표시 · ✅ 완료 · 발송 가능 / 📝 임시저장 (작성 중) 분리 검사.

python3 tests/e2e_checkup_done.py
Playwright Chromium, 로컬 http 서버, Supabase 는 가짜 서버(e2e_checkup_cloud)로 가로챈다.

확인 항목
 A) 이 기기(미연결) — 완료 → ✅ 완료 · 발송 가능(초록) 별도 구역, 그 안에서 발송 완료 → 📨 발송 완료(is-sent·배지·발송 취소),
    발송 대기 항상 위 / 발송 완료 아래, 발송 취소 → 발송 대기, 완료 취소 → 작성 중(done·sent 모두 해제),
    필터 칩 전체/발송 대기/발송 완료/작성 중, 검색어, 자동저장 행에는 완료·발송 버튼 없음, 새로고침 유지,
    완료·발송 완료 초안 다시 저장해도 유지, 스크린샷 checkup-done-section.png
 B) 클라우드 — 다른 기기의 완료·발송 완료가 경량 RPC(done·done_at·sent·sent_at)로 바로 보이고,
    완료/발송 완료/발송 취소/완료 취소가 PATCH memo(done·doneAt·sent·sentAt)로 반영,
    다른 기기의 열린 목록도 '지금 동기화'로 이동, 옛 RPC(컬럼 없음)에서도 이 기기가 아는 상태 유지,
    완료·발송 완료된 클라우드 초안을 다시 저장해도 유지
 C) 360 / 673 / 1440px 에서 패널·구역 머리글·행 가로 넘침·글 잘림 없음
"""
import json
import time

from playwright.sync_api import sync_playwright

import e2e_checkup_cloud as cloud

ROWS = "#tmpList .arc-row"
AUTO_ROWS = "#tmpAutoList .arc-row"
NAME = '[data-k="pt_name"]'
DONE_SEC = "[data-testid=checkup-done-section]"
OPEN_SEC = "[data-testid=checkup-open-section]"

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


def flat(text):
    return " ".join((text or "").split())


def draft_local(rid, name, age, day, chart, weight, at, auto=False, done=None, done_at=None, sent=None, sent_at=None):
    payload = {"v": 2, "name": name, "dateKey": day,
               "fields": {"pt_name": name, "pt_chart": chart, "pt_date": day, "wt": weight}}
    rec = {"id": rid, "name": name, "age": age, "dateKey": day, "at": at, "payload": payload}
    if auto:
        rec["auto"] = True
    if done is not None:
        rec["done"] = bool(done)
        rec["doneAt"] = done_at if done_at is not None else at
    if sent is not None:
        rec["sent"] = bool(sent)
        rec["sentAt"] = sent_at if sent_at is not None else at
    return rec


def make_remote(rid, name, age, day, chart, weight, at, updated, done=False, done_at=0, sent=False, sent_at=0):
    fields = {"pt_name": name, "pt_date": day, "wt": weight}
    if chart:
        fields["pt_chart"] = chart
    payload = {"v": 2, "name": name, "dateKey": day, "fields": fields}
    memo = {"kind": "checkup-draft", "v": 1, "app": "wecare-checkup-editor", "name": name, "age": age,
            "dateKey": day, "at": at, "photosSkipped": False, "done": bool(done), "doneAt": done_at,
            "sent": bool(sent), "sentAt": sent_at, "payload": payload}
    return {"id": rid, "patient_id": None, "visit_id": None,
            "name": "건강검진 결과안내서 (작성기 임시저장)", "mime": cloud.CLOUD_MIME,
            "data_url": "", "thumb_url": "", "storage_path": "",
            "memo": json.dumps(memo, ensure_ascii=False), "taken_at": day + "T00:00:00",
            "author": "", "updated_at": updated}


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


def local_rows(page):
    return page.evaluate("""() => new Promise(resolve => {
        const req = indexedDB.open('wecare-checkup-temp', 1);
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('saves', 'readonly');
            const g = tx.objectStore('saves').getAll();
            tx.oncomplete = () => { db.close(); resolve(g.result.map(r => ({ id: r.id, done: r.done === true, doneAt: r.doneAt || 0, sent: r.sent === true, sentAt: r.sentAt || 0, name: r.name }))); };
        };
        req.onerror = () => resolve([]);
    })""")


def open_page(browser, url, width=1440, height=1000, signed_in=True):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("dialog", lambda d: d.accept())
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    cloud.wire(page)
    if signed_in:
        config = {"url": cloud.URL, "anonKey": cloud.ANON,
                  "session": {"access_token": "AT-1", "refresh_token": "RT-1",
                              "expires_at": 4102444800, "user": {"email": cloud.EMAIL}}}
        page.add_init_script("localStorage.setItem('wecare-checkup-cloud-v1', JSON.stringify("
                             + json.dumps(config) + "));")
    page.goto(url + "checkup.html")
    page.wait_for_selector("#btnPrint", timeout=20000)
    if signed_in:
        assert page.evaluate("window.__wcCloud.ready()") is True
    return page, errors


def wait_listed(page, count=None, timeout=15.0):
    def ok():
        if not page.evaluate("window.__wcCloud.ready() && window.__wcCloud.listOk()"):
            return False
        return count is None or len(page.evaluate("() => window.__wcCloud.rows()")) == count
    return cloud.wait_for(page, ok, timeout)


def open_list(page, count=None):
    if not page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
        page.eval_on_selector("#btnTempList", "el => el.click()")
    page.wait_for_selector("#tmpPanel.open")
    if count is not None:
        page.wait_for_function("n => document.querySelectorAll('#tmpList .arc-row').length === n", arg=count,
                               timeout=8000)
    page.wait_for_timeout(150)


def sec_heads(page):
    return [flat(t) for t in page.locator(".ck-sec .ck-sec-head").all_inner_texts()]


def sec_kinds(page):
    return page.evaluate("() => Array.from(document.querySelectorAll('#tmpList .ck-sec')).map(s => s.getAttribute('data-section'))")


def _name(t):
    return flat(t).replace("☁️", "").strip().split(" · ")[0]


def done_names(page):
    return [_name(t) for t in page.locator(DONE_SEC + " .arc-row .n").all_inner_texts()]


def open_names(page):
    return [_name(t) for t in page.locator(OPEN_SEC + " .arc-row .n").all_inner_texts()]


def chip(page, key):
    return flat(page.inner_text(f".ck-filter[data-filter={key}]"))


def chips(page):
    return [chip(page, k) for k in ("all", "pending", "sent", "open")]


def memo_of(rid):
    row = cloud.STORE.get(rid)
    return json.loads(row["memo"]) if row else {}


def patches():
    return [r for r in cloud.REST_LOG if r["method"] == "PATCH"]


def one_gets(rid):
    return [r for r in cloud.REST_LOG if r["method"] == "GET" and r["path"].endswith("/attachments")
            and ("id=eq." + rid) in r["query"]]


def layout_probe(page):
    return page.evaluate("""() => {
        const pr10 = n => Math.round(n * 10) / 10;
        const p = document.getElementById('tmpPanel');
        const pr = p.getBoundingClientRect();
        let worst = 0;
        const clipped = [];
        for (const el of p.querySelectorAll('.ck-sec, .ck-sec-head, .ck-sec-title, .ck-sec-count, .arc-row, .arc-row .n, .arc-row .s, .arc-empty, .tmp-io button, .ck-filter')) {
            const r = el.getBoundingClientRect();
            if (r.width > 0) worst = Math.max(worst, r.right - pr.right);
            if (el.scrollWidth > el.clientWidth + 1) clipped.push((el.className || '') + ':' + (el.textContent || '').trim().slice(0, 16));
        }
        return { vw: innerWidth, left: pr10(pr.left), right: pr10(pr.right), scrollW: p.scrollWidth,
                 clientW: p.clientWidth, worst: pr10(worst), clipped: clipped.slice(0, 6) };
    }""")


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
    errors_all = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            T = int(time.time() * 1000)

            # ══════════ A. 이 기기(미연결) — 완료 · 발송 완료 워크플로 ══════════
            page, errs = open_page(browser, url, 1440, 1000, signed_in=False)
            errors_all += errs
            seed_local(page, [
                draft_local("t-open-1", "작성환자검진", "5살", "2026-12-20", "10001", "5.1", T - 30000),
                draft_local("t-done-1", "완료환자검진", "6살", "2026-12-21", "10002", "6.2", T - 20000),
                draft_local("t-sent-1", "발송환자검진", "7살", "2026-12-19", "10003", "7.3", T - 10000),
                draft_local("auto-1", "자동백업검진", "8살", "2026-12-18", "20001", "8.4", T - 40000, auto=True),
            ])
            page.reload(wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_function("document.getElementById('tempCount').textContent === '3'", timeout=8000)
            check("A1 #tempCount — 실제 임시저장 3건(자동저장 제외)", page.inner_text("#tempCount"), "3")

            open_list(page, 3)
            check("A2 초기 — 완료 0건이면 완료 구역 없이 작성 중 구역 하나", sec_kinds(page), ["open"])
            check("A3 초기 작성 중 머리글", sec_heads(page), ["📝 임시저장 (작성 중) (3건)"])
            check("A4 필터 칩 초기 — 전체 3 / 발송 대기 0 / 발송 완료 0 / 작성 중 3",
                  chips(page), ["전체 3", "발송 대기 0", "발송 완료 0", "작성 중 3"])
            check("A5 자동저장 행에는 완료·발송 버튼 없음",
                  [page.locator(AUTO_ROWS + " [data-testid=checkup-done]").count(),
                   page.locator(AUTO_ROWS + " [data-testid=checkup-sent]").count()], [0, 0])
            check("A6 임시저장 행에는 완료 버튼(완료)만 · 발송 버튼 없음",
                  [page.locator(ROWS + " [data-testid=checkup-done]").first.inner_text().strip(),
                   page.locator(ROWS + " [data-testid=checkup-sent]").count()], ["완료", 0])
            check("A7 초기 배지 없음", page.locator("[data-testid=checkup-done-badge], [data-testid=checkup-sent-badge]").count(), 0)

            # 1) 완료 → ✅ 완료 · 발송 가능 (발송 대기)
            row = page.locator(ROWS, has_text="완료환자검진")
            row.locator("[data-testid=checkup-done]").click()
            page.wait_for_selector(DONE_SEC, timeout=6000)
            page.wait_for_timeout(200)

            check("A8 완료 클릭 → 두 구역 분리 · 완료 구역이 위", sec_kinds(page), ["done", "open"])
            check("A9 완료 머리글 — ✅ 완료 · 발송 가능 (1건)", sec_heads(page),
                  ["✅ 완료 · 발송 가능 (1건)", "📝 임시저장 (작성 중) (2건)"])
            check("A10 완료 구역에 완료환자검진만 · 작성 중 구역에 나머지",
                  [done_names(page), open_names(page)],
                  [["완료환자검진"], ["발송환자검진", "작성환자검진"]], )
            done_row = page.locator(ROWS, has_text="완료환자검진")
            check("A11 완료 행 배지 · 완료 취소 · 발송 완료 버튼",
                  [done_row.locator("[data-testid=checkup-done-badge]").inner_text().strip(),
                   done_row.locator("[data-testid=checkup-done]").inner_text().strip(),
                   done_row.locator("[data-testid=checkup-sent]").inner_text().strip(),
                   done_row.locator("[data-testid=checkup-sent-badge]").count()],
                  ["✅ 완료 · 발송 가능", "완료 취소", "발송 완료", 0])
            check("A12 완료 행 class is-done · data-done=true · data-sent=false",
                  ["is-done" in (done_row.get_attribute("class") or ""), "is-sent" in (done_row.get_attribute("class") or ""),
                   done_row.get_attribute("data-done"), done_row.get_attribute("data-sent")], [True, False, "true", "false"])
            head_bg = page.locator(".ck-sec-done .ck-sec-head").evaluate("el => getComputedStyle(el).backgroundColor")
            sec_border = page.locator(DONE_SEC).evaluate("el => getComputedStyle(el).borderTopColor")
            check("A13 완료 구역 초록 머리글 · 초록 테두리", [head_bg, sec_border], ["rgb(214, 241, 227)", "rgb(142, 208, 179)"])
            check("A14 칩 갱신 — 발송 대기 1 / 발송 완료 0 / 작성 중 2",
                  chips(page), ["전체 3", "발송 대기 1", "발송 완료 0", "작성 중 2"])
            check("A15 #tempCount 그대로 3(완료+작성 중 합계)", page.inner_text("#tempCount"), "3")
            loc = next((x for x in local_rows(page) if x["id"] == "t-done-1"), {})
            check_true("A16 이 기기 IndexedDB 레코드 done·doneAt 저장 · sent false",
                       loc.get("done") is True and loc.get("doneAt", 0) > 0 and loc.get("sent") is False, str(loc))

            # 2) 발송환자검진도 완료 → 둘 다 발송 대기
            page.locator(ROWS, has_text="발송환자검진").locator("[data-testid=checkup-done]").click()
            page.wait_for_timeout(300)
            check("A17 발송 대기 2건 — 모두 ✅ 배지 · 발송 완료 버튼",
                  [sec_heads(page), page.locator(DONE_SEC + " [data-testid=checkup-done-badge]").count(),
                   page.locator(DONE_SEC + " [data-testid=checkup-sent]").count(), chips(page)],
                  [["✅ 완료 · 발송 가능 (2건)", "📝 임시저장 (작성 중) (1건)"], 2, 2,
                   ["전체 3", "발송 대기 2", "발송 완료 0", "작성 중 1"]], )

            # 3) 발송 완료 — 완료 칸 안의 발송 완료 버튼
            sent_row = page.locator(DONE_SEC + " .arc-row", has_text="발송환자검진")
            sent_row.locator("[data-testid=checkup-sent]").click()
            page.wait_for_selector("[data-testid=checkup-sent-badge]", timeout=6000)
            page.wait_for_timeout(200)
            sent_row = page.locator(ROWS, has_text="발송환자검진")
            check("A18 발송 완료: 📨 발송 완료 배지 · is-sent · data-sent=true",
                  [sent_row.locator("[data-testid=checkup-sent-badge]").inner_text().strip().startswith("📨 발송 완료"),
                   "is-sent" in (sent_row.get_attribute("class") or ""), sent_row.get_attribute("data-sent"),
                   sent_row.get_attribute("data-done"), sent_row.locator("[data-testid=checkup-done-badge]").count()],
                  [True, True, "true", "true", 0])
            check("A19 발송 완료: 버튼 발송 취소 · 완료 취소 유지",
                  [sent_row.locator("[data-testid=checkup-sent]").inner_text().strip(),
                   sent_row.locator("[data-testid=checkup-done]").inner_text().strip()], ["발송 취소", "완료 취소"])
            check("A20 발송 완료: 칩 — 발송 대기 1 / 발송 완료 1",
                  chips(page), ["전체 3", "발송 대기 1", "발송 완료 1", "작성 중 1"])
            check("A21 발송 대기 우선 정렬 — [완료환자검진(대기), 발송환자검진(발송 완료)]",
                  done_names(page), ["완료환자검진", "발송환자검진"])
            check("A22 발송 완료 행 배경 — 차분한 회색·파란 톤",
                  sent_row.evaluate("el => getComputedStyle(el).backgroundColor"), "rgb(241, 245, 249)")
            pending_row = page.locator(ROWS, has_text="완료환자검진")
            check("A23 발송 대기 행은 여전히 ✅ 배지 · 발송 완료 버튼",
                  [pending_row.locator("[data-testid=checkup-done-badge]").inner_text().strip(),
                   pending_row.locator("[data-testid=checkup-sent]").inner_text().strip(),
                   pending_row.locator("[data-testid=checkup-sent-badge]").count()], ["✅ 완료 · 발송 가능", "발송 완료", 0])
            loc = next((x for x in local_rows(page) if x["id"] == "t-sent-1"), {})
            check_true("A24 이 기기 IndexedDB 레코드 sent·sentAt 저장", loc.get("sent") is True and loc.get("sentAt", 0) > 0 and loc.get("done") is True, str(loc))

            # 필터 칩
            page.click(".ck-filter[data-filter=pending]")
            page.wait_for_timeout(200)
            check("A25 발송 대기 필터 — 완료 구역만 · 완료환자검진 1건",
                  [sec_kinds(page), done_names(page), page.locator(ROWS).count(),
                   page.locator(".ck-filter[data-filter=pending]").get_attribute("aria-pressed")],
                  [["done"], ["완료환자검진"], 1, "true"])
            page.click(".ck-filter[data-filter=sent]")
            page.wait_for_timeout(200)
            check("A26 발송 완료 필터 — 완료 구역만 · 발송환자검진 1건",
                  [sec_kinds(page), done_names(page), page.locator(ROWS).count()],
                  [["done"], ["발송환자검진"], 1])
            page.click(".ck-filter[data-filter=open]")
            page.wait_for_timeout(200)
            check("A27 작성 중 필터 — 작성 중 구역만 · 작성환자검진 1건",
                  [sec_kinds(page), open_names(page), page.locator(ROWS).count()],
                  [["open"], ["작성환자검진"], 1])
            page.click(".ck-filter[data-filter=all]")
            page.wait_for_timeout(200)
            check("A28 전체 필터 — 두 구역 3건", [sec_kinds(page), page.locator(ROWS).count()], [["done", "open"], 3])

            # 검색어 — 발송 완료만 / 발송 대기만 / 작성 중만 / 없음 / 자동저장
            page.fill("#ckDraftSearch", "발송환자")
            page.wait_for_timeout(250)
            check("A29 검색(발송 완료만 일치) — 완료 구역만 · 머리글 1건", [sec_kinds(page), sec_heads(page),
                  page.locator(ROWS).count()], [["done"], ["✅ 완료 · 발송 가능 (1건)"], 1])
            check("A30 검색 중에도 칩 개수는 전체 기준 유지", chips(page), ["전체 3", "발송 대기 1", "발송 완료 1", "작성 중 1"])
            page.fill("#ckDraftSearch", "완료환자")
            page.wait_for_timeout(250)
            check("A31 검색(발송 대기만 일치) — 완료 구역만 · 머리글 1건", [sec_kinds(page), sec_heads(page),
                  page.locator(ROWS).count()], [["done"], ["✅ 완료 · 발송 가능 (1건)"], 1])
            page.fill("#ckDraftSearch", "작성환자")
            page.wait_for_timeout(250)
            check("A32 검색(작성 중만 일치) — 작성 중 구역만 · 머리글 1건", [sec_kinds(page), sec_heads(page)],
                  [["open"], ["📝 임시저장 (작성 중) (1건)"]])
            page.fill("#ckDraftSearch", "없는이름")
            page.wait_for_timeout(250)
            check("A33 검색(일치 없음) — 구역 없이 안내", [sec_kinds(page),
                  "일치하는 기록이 없습니다" in page.inner_text("#tmpList .arc-empty")], [[], True])
            page.fill("#ckDraftSearch", "자동백업")
            page.wait_for_timeout(250)
            check_true("A34 검색(자동저장만 일치) — 자동저장 영역 펼침 · 안내",
                       page.eval_on_selector("#tmpAutoBox", "el => el.open") is True
                       and "이 기기 자동저장에서 1건" in page.inner_text("#tmpList .arc-empty")
                       and page.locator(AUTO_ROWS).first.is_visible(),
                       page.inner_text("#tmpList .arc-empty"))
            page.fill("#ckDraftSearch", "")
            page.wait_for_timeout(300)
            check("A35 검색 지우면 두 구역 복귀", [sec_kinds(page), page.locator(ROWS).count()], [["done", "open"], 3])

            # 스크린샷 — 완료(발송 대기 + 발송 완료) / 작성 중 분리 목록
            page.screenshot(path="/workspace/downloads/checkup-done-section.png")

            # 새로고침 유지
            page.reload(wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_function("document.getElementById('tempCount').textContent === '3'", timeout=8000)
            open_list(page, 3)
            check("A36 새로고침 후 유지 — 완료 구역이 위 · 발송 대기 우선", [sec_kinds(page), sec_heads(page), done_names(page)],
                  [["done", "open"], ["✅ 완료 · 발송 가능 (2건)", "📝 임시저장 (작성 중) (1건)"], ["완료환자검진", "발송환자검진"]])
            check("A37 새로고침 후 발송 완료 배지·버튼 유지",
                  [page.locator(ROWS, has_text="발송환자검진").locator("[data-testid=checkup-sent-badge]").count(),
                   page.locator(ROWS, has_text="발송환자검진").locator("[data-testid=checkup-sent]").inner_text().strip()],
                  [1, "발송 취소"])

            # 발송 취소 → 발송 대기
            page.locator(DONE_SEC + " .arc-row", has_text="발송환자검진").locator("[data-testid=checkup-sent]").click()
            page.wait_for_timeout(300)
            unsent = page.locator(ROWS, has_text="발송환자검진")
            check("A38 발송 취소 — ✅ 배지 회귀 · 버튼 발송 완료 · is-sent 해제",
                  [unsent.locator("[data-testid=checkup-sent-badge]").count(),
                   unsent.locator("[data-testid=checkup-done-badge]").inner_text().strip(),
                   unsent.locator("[data-testid=checkup-sent]").inner_text().strip(),
                   "is-sent" in (unsent.get_attribute("class") or "")],
                  [0, "✅ 완료 · 발송 가능", "발송 완료", False])
            check("A39 발송 취소 — 칩 발송 대기 2 / 발송 완료 0", chips(page), ["전체 3", "발송 대기 2", "발송 완료 0", "작성 중 1"])

            # 다시 발송 완료 → 발송 대기 아래로
            page.locator(ROWS, has_text="발송환자검진").locator("[data-testid=checkup-sent]").click()
            page.wait_for_selector("[data-testid=checkup-sent-badge]", timeout=6000)
            page.wait_for_timeout(200)
            check("A40 다시 발송 완료 — 발송 대기 [완료환자검진] 아래 [발송환자검진]",
                  [done_names(page), chips(page)],
                  [["완료환자검진", "발송환자검진"], ["전체 3", "발송 대기 1", "발송 완료 1", "작성 중 1"]])

            # 완료 취소 — 발송 대기 행(완료환자검진)을 작성 중으로
            page.locator(DONE_SEC + " .arc-row", has_text="완료환자검진").locator("[data-testid=checkup-done]").click()
            page.wait_for_timeout(300)
            check("A41 완료 취소 — 작성 중 구역으로 · 완료 (1건 발송 완료만)",
                  [sec_kinds(page), sec_heads(page), done_names(page), open_names(page)],
                  [["done", "open"], ["✅ 완료 · 발송 가능 (1건)", "📝 임시저장 (작성 중) (2건)"], ["발송환자검진"], ["완료환자검진", "작성환자검진"]], )
            check("A42 완료 취소 칩 — 발송 대기 0 / 발송 완료 1 / 작성 중 2", chips(page),
                  ["전체 3", "발송 대기 0", "발송 완료 1", "작성 중 2"])

            # 완료 취소 — 발송 완료 행(발송환자검진)도 done:false, sent:false 로 작성 중으로
            page.locator(DONE_SEC + " .arc-row", has_text="발송환자검진").locator("[data-testid=checkup-done]").click()
            page.wait_for_timeout(300)
            check("A43 발송 완료 행 완료 취소 — 완료 구역 사라짐 · 작성 중 (3건) · 배지 0",
                  [sec_kinds(page), sec_heads(page), page.locator("[data-testid=checkup-done-badge], [data-testid=checkup-sent-badge]").count(), chips(page)],
                  [["open"], ["📝 임시저장 (작성 중) (3건)"], 0, ["전체 3", "발송 대기 0", "발송 완료 0", "작성 중 3"]])
            loc = next((x for x in local_rows(page) if x["id"] == "t-sent-1"), {})
            check_true("A44 완료 취소로 IndexedDB done·sent 모두 해제", loc.get("done") is False and loc.get("sent") is False, str(loc))

            # 완료 → 발송 완료로 만든 뒤, 다시 저장해도 발송 완료 유지
            page.locator(ROWS, has_text="완료환자검진").locator("[data-testid=checkup-done]").click()
            page.wait_for_timeout(250)
            page.locator(DONE_SEC + " .arc-row", has_text="완료환자검진").locator("[data-testid=checkup-sent]").click()
            page.wait_for_selector("[data-testid=checkup-sent-badge]", timeout=6000)
            page.wait_for_timeout(200)
            check("A45 재저장 준비 — 완료환자검진 발송 완료", [done_names(page), chips(page)],
                  [["완료환자검진"], ["전체 3", "발송 대기 0", "발송 완료 1", "작성 중 2"]])
            page.locator(ROWS, has_text="완료환자검진").locator('[data-act="load"]').click()
            page.wait_for_function("document.getElementById('tmpPanel').classList.contains('open') === false", timeout=6000)
            page.wait_for_timeout(300)
            check("A46 완료된 초안 불러오기 — 환자명", page.input_value(NAME), "완료환자검진")
            page.click("#btnTempSave")
            page.wait_for_timeout(700)
            if page.is_visible("#cloudWrap"):
                page.click("#cloudClose")
                page.wait_for_timeout(150)
            open_list(page, 3)
            check("A47 완료·발송 완료된 초안을 다시 저장해도 발송 완료 유지",
                  [sec_heads(page), done_names(page),
                   page.locator(ROWS, has_text="완료환자검진").locator("[data-testid=checkup-sent-badge]").count(),
                   page.locator(ROWS, has_text="완료환자검진").locator("[data-testid=checkup-sent]").inner_text().strip()],
                  [["✅ 완료 · 발송 가능 (1건)", "📝 임시저장 (작성 중) (2건)"], ["완료환자검진"], 1, "발송 취소"])
            page.click("#tmpClose")
            page.close()

            # ══════════ B. 클라우드 — 완료·발송 완료 공유(RPC done·done_at·sent·sent_at + PATCH memo) ══════════
            cloud.STORE.clear()
            cloud.REST_LOG.clear()
            R1 = "ckdraft_20261218_" + "a" * 32
            R2 = "ckdraft_20261219_" + "b" * 32
            R3 = "ckdraft_20261220_" + "c" * 32
            cloud.STORE[R1] = make_remote(R1, "클라우드작성", "3살", "2026-12-18", "50001", "6.5", T - 1000,
                                          "2026-12-27T01:00:00.000Z", done=False, done_at=0, sent=False, sent_at=0)
            cloud.STORE[R2] = make_remote(R2, "클라우드완료", "4살", "2026-12-19", "50002", "5.5", T - 2000,
                                          "2026-12-27T01:01:00.000Z", done=True, done_at=T - 500, sent=False, sent_at=0)
            cloud.STORE[R3] = make_remote(R3, "클라우드발송", "5살", "2026-12-20", "50003", "4.5", T - 3000,
                                          "2026-12-27T01:02:00.000Z", done=True, done_at=T - 1500, sent=True, sent_at=T - 900)

            a, ea = open_page(browser, url, 1440, 1000, signed_in=True)
            errors_all += ea
            check_true("B0 기기A 클라우드 목록 3건", wait_listed(a, 3), str(a.evaluate("() => window.__wcCloud.state()")))
            open_list(a, 3)
            check("B1 경량 RPC 의 done·sent 로 완료 구역 분리(발송 대기 위 · 발송 완료 아래)",
                  [sec_kinds(a), sec_heads(a), done_names(a)],
                  [["done", "open"], ["✅ 완료 · 발송 가능 (2건)", "📝 임시저장 (작성 중) (1건)"], ["클라우드완료", "클라우드발송"]])
            check_true("B2 완료 구역 — 클라우드완료(✅ 배지) · 클라우드발송(📨 발송 완료 배지)",
                       a.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-done-badge]").count() == 1
                       and a.locator(DONE_SEC + " .arc-row", has_text="#50003").locator("[data-testid=checkup-sent-badge]").count() == 1
                       and "클라우드작성" in a.locator(OPEN_SEC).inner_text())
            check("B3 기기A 칩 — 전체 3 / 발송 대기 1 / 발송 완료 1 / 작성 중 1",
                  chips(a), ["전체 3", "발송 대기 1", "발송 완료 1", "작성 중 1"])

            # 기기A — 클라우드 전용 행(본문 없음)을 완료로 → 1건만 내려받아 memo PATCH
            n_get_before = len(one_gets(R1))
            a.locator(ROWS, has_text="#50001").locator("[data-testid=checkup-done]").click()
            check_true("B4 클라우드 완료 — PATCH memo done=true · sent=false",
                       cloud.wait_for(a, lambda: memo_of(R1).get("done") is True and memo_of(R1).get("sent") is False, 12.0),
                       str(memo_of(R1))[:140])
            a.wait_for_timeout(500)
            ps = patches()
            check("B5 PATCH 1회 · 그 행 id", [len(ps), "id=eq." + R1 in (ps[0]["query"] if ps else "")], [1, True])
            pbody = json.loads(ps[0]["body"]) if ps else {}
            pdoc = json.loads(pbody.get("memo", "{}"))
            check_true("B6 PATCH memo — done·doneAt 저장 · sent false · 본문 유지",
                       pdoc.get("done") is True and isinstance(pdoc.get("doneAt"), int) and pdoc.get("doneAt", 0) > 0
                       and pdoc.get("sent") is False and pdoc.get("sentAt", 0) == 0
                       and (pdoc.get("payload") or {}).get("fields", {}).get("pt_name") == "클라우드작성",
                       str(pdoc)[:180])
            check("B7 본문은 그 행 1건만 GET", len(one_gets(R1)) - n_get_before, 1)
            check("B8 기기A UI — 완료 (3건) 구역 하나 · 발송 대기 2건이 위",
                  [sec_kinds(a), sec_heads(a), done_names(a)],
                  [["done"], ["✅ 완료 · 발송 가능 (3건)"], ["클라우드작성", "클라우드완료", "클라우드발송"]])
            check("B9 기기A UI — 칩 발송 대기 2 / 발송 완료 1 / 작성 중 0",
                  chips(a), ["전체 3", "발송 대기 2", "발송 완료 1", "작성 중 0"])
            check_true("B10 기기A 안내 — 다른 기기에도 반영", "다른 기기에도 반영" in a.inner_text("#toast"), a.inner_text("#toast"))

            # 기기B(다른 브라우저) — RPC 만으로 완료·발송 완료가 바로 보인다
            b, eb = open_page(browser, url, 1280, 1000, signed_in=True)
            errors_all += eb
            check_true("B11 기기B 목록 3건", wait_listed(b, 3), str(b.evaluate("() => window.__wcCloud.state()")))
            open_list(b, 3)
            check("B12 기기B — 완료 (3건) · 발송 대기 2 · 발송 완료 1", [sec_kinds(b), sec_heads(b), done_names(b)],
                  [["done"], ["✅ 완료 · 발송 가능 (3건)"], ["클라우드작성", "클라우드완료", "클라우드발송"]])
            check_true("B13 기기B 완료 구역 배지 — 발송 대기 2(✅) · 발송 완료 1(📨)",
                       b.locator(DONE_SEC + " [data-testid=checkup-done-badge]").count() == 2
                       and b.locator(DONE_SEC + " [data-testid=checkup-sent-badge]").count() == 1
                       and b.locator(DONE_SEC + " .arc-row", has_text="#50003").locator("[data-testid=checkup-sent]").inner_text().strip() == "발송 취소")
            check("B14 기기B 칩 — 발송 대기 2 / 발송 완료 1", chips(b), ["전체 3", "발송 대기 2", "발송 완료 1", "작성 중 0"])

            # 기기B — 클라우드작성 발송 완료 → PATCH memo sent=true·sentAt
            a_done_at = memo_of(R1).get("doneAt", 0)
            b.locator(DONE_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-sent]").click()
            check_true("B15 기기B 발송 완료 — PATCH memo sent=true",
                       cloud.wait_for(b, lambda: memo_of(R1).get("sent") is True, 12.0), str(memo_of(R1))[:160])
            b.wait_for_timeout(400)
            sb = memo_of(R1)
            check_true("B15b 발송 완료 memo — done 유지 · sentAt 정수 · doneAt 유지",
                       sb.get("done") is True and isinstance(sb.get("sentAt"), int) and sb.get("sentAt", 0) > 0
                       and sb.get("doneAt") == a_done_at, str(sb)[:160])
            check("B16 기기B UI — 발송 대기 [클라우드완료] · 발송 완료 [클라우드작성, 클라우드발송]",
                  [done_names(b), chips(b)],
                  [["클라우드완료", "클라우드작성", "클라우드발송"], ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]])

            # 기기B — 발송 취소 → 다시 발송 대기
            b.locator(DONE_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-sent]").click()
            check_true("B17 기기B 발송 취소 — PATCH memo sent=false",
                       cloud.wait_for(b, lambda: memo_of(R1).get("sent") is False and memo_of(R1).get("done") is True, 12.0),
                       str(memo_of(R1))[:140])
            b.wait_for_timeout(400)
            check("B18 기기B UI — 발송 대기 [클라우드작성, 클라우드완료] · 발송 완료 [클라우드발송]",
                  [done_names(b), chips(b)],
                  [["클라우드작성", "클라우드완료", "클라우드발송"], ["전체 3", "발송 대기 2", "발송 완료 1", "작성 중 0"]])
            loc = next((x for x in local_rows(b) if x["id"] == "t-nothing"), {})
            check("B18b 기기B 클라우드 전용 행은 로컬 레코드 없음", loc, {})

            # 기기B — 발송 완료 행(클라우드작성)을 완료 취소 → done:false, sent:false 로 작성 중
            b.locator(DONE_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-done]").click()
            check_true("B19 기기B 완료 취소 — PATCH memo done=false · sent=false",
                       cloud.wait_for(b, lambda: memo_of(R1).get("done") is False and memo_of(R1).get("sent") is False, 12.0),
                       str(memo_of(R1))[:140])
            b.wait_for_timeout(400)
            check("B20 기기B UI — 완료 (2건) / 작성 중 (1건 클라우드작성)",
                  [sec_kinds(b), sec_heads(b), done_names(b), open_names(b)],
                  [["done", "open"], ["✅ 완료 · 발송 가능 (2건)", "📝 임시저장 (작성 중) (1건)"], ["클라우드완료", "클라우드발송"], ["클라우드작성"]])
            check("B21 기기B 작성 중으로 간 행 — 배지 없음 · 완료 버튼", [
                b.locator(OPEN_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-done-badge], [data-testid=checkup-sent-badge]").count(),
                b.locator(OPEN_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-done]").inner_text().strip(),
                b.locator(OPEN_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-sent]").count()], [0, "완료", 0])

            # 기기B — 다시 완료 → 클라우드완료도 발송 완료 → 새로고침 유지
            b.locator(OPEN_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-done]").click()
            check_true("B22 기기B 다시 완료 — PATCH done=true", cloud.wait_for(b, lambda: memo_of(R1).get("done") is True, 12.0))
            b.wait_for_timeout(300)
            b.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent]").click()
            check_true("B23 기기B 클라우드완료 발송 완료 — PATCH sent=true", cloud.wait_for(b, lambda: memo_of(R2).get("sent") is True, 12.0))
            b.wait_for_timeout(400)
            check("B24 기기B — 발송 대기 [클라우드작성] · 발송 완료 [클라우드완료, 클라우드발송]", [done_names(b), chips(b)],
                  [["클라우드작성", "클라우드완료", "클라우드발송"], ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]])
            b.reload(wait_until="load")
            b.wait_for_selector("#btnPrint", timeout=20000)
            check_true("B25 기기B 새로고침 뒤 목록 3건", wait_listed(b, 3))
            open_list(b, 3)
            check("B26 기기B 새로고침 후에도 완료·발송 완료 유지(RPC)",
                  [sec_kinds(b), sec_heads(b), done_names(b), chips(b)],
                  [["done"], ["✅ 완료 · 발송 가능 (3건)"], ["클라우드작성", "클라우드완료", "클라우드발송"], ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]])

            # 기기A — 열린 목록에서 '지금 동기화' → 완료·발송 완료가 넘어온다
            a.click("#tmpCloudSync")
            check_true("B27 기기A 동기화 — 발송 대기 1 / 발송 완료 2 · 발송 대기 위",
                       cloud.wait_for(a, lambda: chips(a) == ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]
                                      and done_names(a) == ["클라우드작성", "클라우드완료", "클라우드발송"], 10.0),
                       (chips(a), done_names(a)))
            check("B28 기기A — 동기화 뒤 배지 (클라우드완료 발송 완료)", [
                a.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent-badge]").count(),
                a.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent]").inner_text().strip()], [1, "발송 취소"])

            # 옛 RPC(done·sent 컬럼 없음) — 이 기기가 아는 완료·발송 표시 유지
            cloud.RPC_OLD["on"] = True
            n_rpc = len([r for r in cloud.REST_LOG if r["path"].endswith("/rpc/checkup_draft_list")])
            a.click("#tmpCloudSync")
            check_true("B29 옛 RPC 로도 동기화 호출", cloud.wait_for(a, lambda: len(
                [r for r in cloud.REST_LOG if r["path"].endswith("/rpc/checkup_draft_list")]) > n_rpc, 8.0))
            a.wait_for_timeout(500)
            check("B30 옛 RPC(컬럼 없음) — 완료·발송 표시 유지 · 발송 대기 위",
                  [sec_heads(a), done_names(a), chips(a)],
                  [["✅ 완료 · 발송 가능 (3건)"], ["클라우드작성", "클라우드완료", "클라우드발송"], ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]])
            # 옛 RPC 상태에서 발송 취소 → 이 기기·클라우드에 반영
            a.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent]").click()
            check_true("B31 옛 RPC 상태 발송 취소 — PATCH sent=false", cloud.wait_for(a, lambda: memo_of(R2).get("sent") is False, 12.0),
                       str(memo_of(R2))[:120])
            a.wait_for_timeout(400)
            check("B32 옛 RPC 상태 발송 취소 — 발송 대기 2 / 발송 완료 1", [done_names(a), chips(a)],
                  [["클라우드작성", "클라우드완료", "클라우드발송"], ["전체 3", "발송 대기 2", "발송 완료 1", "작성 중 0"]])
            # 다시 발송 완료
            a.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent]").click()
            check_true("B33 다시 발송 완료 — PATCH sent=true", cloud.wait_for(a, lambda: memo_of(R2).get("sent") is True, 12.0))
            a.wait_for_timeout(400)
            check("B34 다시 발송 완료 — 발송 대기 1 / 발송 완료 2", chips(a), ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"])
            cloud.RPC_OLD["on"] = False

            # 기기B — 발송 완료된 클라우드 초안을 불러와 다시 저장해도 발송 완료 유지
            b.click("#tmpCloudSync")
            check_true("B35 기기B 동기화 — 발송 완료에 클라우드완료", cloud.wait_for(b, lambda: chips(b) == ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"], 10.0),
                       chips(b))
            b.locator(DONE_SEC + " .arc-row", has_text="#50002").locator('[data-act="load"]').click()
            b.wait_for_function("document.getElementById('tmpPanel').classList.contains('open') === false", timeout=6000)
            b.wait_for_timeout(400)
            check("B36 클라우드 발송 완료 초안 불러오기 — 환자명", b.input_value(NAME), "클라우드완료")
            n_post = len([r for r in cloud.REST_LOG if r["method"] == "POST" and r["path"].endswith("/attachments")])
            b.click("#btnTempSave")
            check_true("B37 다시 저장 — 클라우드 POST", cloud.wait_for(b, lambda: len(
                [r for r in cloud.REST_LOG if r["method"] == "POST" and r["path"].endswith("/attachments")]) > n_post, 12.0))
            b.wait_for_timeout(700)
            check("B38 다시 저장해도 클라우드 memo done·sent 유지", [memo_of(R2).get("done"), memo_of(R2).get("sent")], [True, True])
            open_list(b, None)
            b.wait_for_function("document.querySelectorAll('#tmpList .arc-row').length >= 3", timeout=8000)
            b.wait_for_timeout(200)
            check("B39 기기B 다시 저장 뒤에도 발송 완료 배지 · 발송 취소 버튼",
                  [b.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent-badge]").count(),
                   b.locator(DONE_SEC + " .arc-row", has_text="#50002").locator("[data-testid=checkup-sent]").inner_text().strip(),
                   chips(b)], [1, "발송 취소", ["전체 3", "발송 대기 1", "발송 완료 2", "작성 중 0"]])

            # ══════════ C. 360 / 673 / 1440px 레이아웃 (완료 구역 발송 대기+발송 완료 + 작성 중 구역) ══════════
            a.locator(DONE_SEC + " .arc-row", has_text="#50001").locator("[data-testid=checkup-done]").click()
            a.wait_for_timeout(400)
            check("C0 레이아웃 준비 — 완료(발송 완료 2) + 작성 중 1", [sec_kinds(a), chips(a)],
                  [["done", "open"], ["전체 3", "발송 대기 0", "발송 완료 2", "작성 중 1"]])
            for w, h in [(360, 780), (673, 900), (1440, 1000)]:
                a.set_viewport_size({"width": w, "height": h})
                a.wait_for_timeout(200)
                if a.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
                    a.keyboard.press("Escape")
                    a.wait_for_function("!document.getElementById('tmpPanel').classList.contains('open')")
                open_list(a, 3)
                a.wait_for_timeout(150)
                info = layout_probe(a)
                check_true("%dpx — #tmpPanel 화면 안" % w, info["left"] >= -1 and info["right"] <= info["vw"] + 1, str(info))
                check_true("%dpx — #tmpPanel 가로 넘침 없음" % w, info["scrollW"] <= info["clientW"] + 1, str(info))
                check_true("%dpx — 구역·행이 패널 밖으로 넘치지 않음" % w, info["worst"] <= 1.5, str(info))
                check("%dpx — 글 잘림 0건" % w, info["clipped"], [])

            real = [e for e in errors_all if "Failed to load resource" not in e and "503" not in e]
            check("콘솔·페이지 오류 없음", real[:3], [])

            a.close()
            b.close()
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
