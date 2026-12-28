#!/usr/bin/env python3
"""검진서 저장 목록 — 실제 임시저장과 '이 기기 자동저장' 백업 분리 검사.

python3 tests/e2e_checkup_drafts_split.py
Playwright Chromium, 로컬 http 서버, Supabase 는 가짜 서버로 가로챈다.
확인 항목
 1) 직접 저장(로컬) + 클라우드 + rec.auto 행이 있어도 두 영역으로 나뉜다
    — 실제 임시저장은 #tmpList, 자동저장은 접힌 <details id="tmpAutoBox"> (기본 접힘)
 2) #tempCount 는 실제 임시저장(로컬+클라우드)만 센다 — rec.auto 제외
 3) 자동저장 영역을 펼치면 불러오기·삭제가 그대로 동작한다
 4) 검색어가 자동저장 항목과 맞으면 자동저장 영역이 저절로 펼쳐진다
 5) 360 / 673 / 1440px 에서 패널 안에 가로 넘침·글 잘림이 없다
"""
import json
import os
import time

from playwright.sync_api import sync_playwright

import e2e_checkup_cloud as cloud

CHART = '#ckChartNo[data-k="pt_chart"]'
WEIGHT = '[data-k="wt"]'
NAME = '[data-k="pt_name"]'
SAVED = "#tmpList .arc-row"
AUTO = "#tmpAutoList .arc-row"

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


def draft(rid, name, age, day, chart, weight, at, auto=False):
    payload = {"v": 2, "name": name, "dateKey": day,
               "fields": {"pt_name": name, "pt_chart": chart, "pt_date": day, "wt": weight}}
    rec = {"id": rid, "name": name, "age": age, "dateKey": day, "at": at, "payload": payload}
    if auto:
        rec["auto"] = True
    return rec


def now_ms():
    return int(time.time() * 1000)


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
            tx.oncomplete = () => { db.close(); resolve(g.result.map(r => ({ id: r.id, auto: !!r.auto, name: r.name }))); };
        };
        req.onerror = () => resolve([]);
    })""")


def make_remote(rid, name, age, day, chart, weight, at, done=None, done_at=None, sent=None, sent_at=None):
    payload = {"v": 2, "name": name, "dateKey": day,
               "fields": {"pt_name": name, "pt_chart": chart, "pt_date": day, "wt": weight}}
    memo = {"kind": "checkup-draft", "v": 1, "app": "wecare-checkup-editor", "name": name, "age": age,
            "dateKey": day, "at": at, "payload": payload}
    if done is not None:
        memo["done"] = bool(done)
        memo["doneAt"] = done_at if done_at is not None else at
    if sent is not None:
        memo["sent"] = bool(sent)
        memo["sentAt"] = sent_at if sent_at is not None else at
    return {"id": rid, "name": "건강검진 결과안내서 (작성기 임시저장)",
            "mime": cloud.CLOUD_MIME if hasattr(cloud, "CLOUD_MIME") else "application/vnd.wecare.checkup-draft+json",
            "data_url": "", "thumb_url": "", "storage_path": "",
            "memo": json.dumps(memo, ensure_ascii=False),
            "taken_at": day + "T00:00:00", "author": "", "updated_at": "2026-12-27T01:00:00.000Z"}


def open_page(browser, url, width, height):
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


def open_list(page):
    if not page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
        page.eval_on_selector("#btnTempList", "el => el.click()")
    page.wait_for_selector("#tmpPanel.open")
    page.wait_for_selector("#tmpList .arc-row", timeout=8000)


def layout_probe(page):
    return page.evaluate("""() => {
        const pr10 = n => Math.round(n * 10) / 10;
        const p = document.getElementById('tmpPanel');
        const pr = p.getBoundingClientRect();
        const sum = document.getElementById('tmpAutoSum');
        const sr = sum.getBoundingClientRect();
        let worst = 0;
        for (const el of p.querySelectorAll('#tmpAutoSum, .arc-row, .arc-empty, .tmp-io button')) {
            const r = el.getBoundingClientRect();
            if (r.width > 0) worst = Math.max(worst, r.right - pr.right);
        }
        return { vw: innerWidth, left: pr10(pr.left), right: pr10(pr.right), scrollW: p.scrollWidth,
                 clientW: p.clientWidth, worst: pr10(worst), sumScroll: sum.scrollWidth, sumClient: sum.clientWidth,
                 sumVisible: sr.width > 0 && sr.height > 0 };
    }""")


def main():
    cloud.PORT = 0
    cloud.STORE.clear()
    cloud.REST_LOG.clear()
    cloud.AUTH_LOG.clear()
    cloud.RPC_MODE["fail"] = 0
    cloud.RPC_OLD["on"] = False
    server = cloud.start_server()
    url = "http://127.0.0.1:%d/" % server.server_port
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--no-sandbox"])
            page, errors = open_page(browser, url, 1440, 1000)
            T = now_ms()
            rows = [
                draft("t-manual-1", "수동환자", "3살", "2026-12-20", "10001", "4.0", T - 10000),
                draft("auto-seed-1", "자동백업환자", "5살", "2026-12-19", "20002", "5.0", T - 30000, auto=True),
                draft("auto-seed-2", "자동백업둘", "6살", "2026-12-18", "20003", "6.0", T - 40000, auto=True),
            ]
            seed_local(page, rows)
            cloud.STORE["ckdraft_20261218_" + "a" * 32] = make_remote(
                "ckdraft_20261218_" + "a" * 32, "클라우드환자", "4살", "2026-12-18", "30003", "6.5", T - 20000)
            page.reload()
            page.wait_for_selector("#btnPrint", timeout=20000)
            page.wait_for_function("window.__wcCloud && window.__wcCloud.ready()")
            open_list(page)
            page.wait_for_function("document.querySelectorAll('#tmpList .arc-row').length === 2", timeout=8000)

            # 1) 두 영역 분리 + 자동저장은 기본 접힘
            saved_labels = page.locator(SAVED + " .n").all_inner_texts()
            check("실제 임시저장 2건(로컬+클라우드)만 #tmpList 에", len(saved_labels), 2)
            check_true("수동·클라우드 항목이 실제 임시저장에", any("수동환자" in x for x in saved_labels)
                       and any("클라우드환자" in x for x in saved_labels), str(saved_labels))
            check_true("실제 임시저장에 자동저장 이름이 섞이지 않음",
                       all("자동백업" not in x for x in saved_labels), str(saved_labels))
            check_true("실제 임시저장에 [이 기기 자동저장] 접두사 없음",
                       "이 기기 자동저장" not in page.inner_text("#tmpList"), page.inner_text("#tmpList")[:120])
            check("자동저장 details 노출", page.locator("#tmpAutoBox").is_hidden(), False)
            check("자동저장 details 기본 접힘", page.eval_on_selector("#tmpAutoBox", "el => el.open"), False)
            check("자동저장 요약 문구", page.inner_text("#tmpAutoSum"), "이 기기 자동저장 (2건) · 이 브라우저 백업")
            check("자동저장 행은 DOM 에 2건", page.locator(AUTO).count(), 2)
            check("자동저장 행은 접힌 동안 보이지 않음", page.locator(AUTO).first.is_visible(), False)

            # 2) #tempCount 는 실제 임시저장만 센다
            check("#tempCount — 자동저장 제외(2)", page.inner_text("#tempCount"), "2")

            # 4) 검색어가 자동저장 항목과 맞히면 자동저장 영역이 저절로 펼쳐진다
            page.fill("#ckDraftSearch", "자동백업")
            page.wait_for_function("document.getElementById('tmpAutoBox').open === true")
            page.wait_for_timeout(120)
            check("자동저장 검색 — 영역 자동 펼침", page.eval_on_selector("#tmpAutoBox", "el => el.open"), True)
            check("자동저장 검색 — 매칭 행 보임", page.locator(AUTO).first.is_visible(), True)
            check("자동저장 검색 — 실제 임시저장 0건 표시", page.locator(SAVED).count(), 0)
            empty_txt = page.inner_text("#tmpList .arc-empty")
            check_true("자동저장 검색 — 빈 목록 안내가 정확", "임시저장한 검진서 중에는 일치하는 기록이 없습니다" in empty_txt
                       and "이 기기 자동저장에서 2건" in empty_txt, empty_txt)
            check("자동저장 검색 중 #tempCount 유지(2)", page.inner_text("#tempCount"), "2")

            page.fill("#ckDraftSearch", "수동")
            page.wait_for_function("document.querySelectorAll('#tmpList .arc-row').length === 1")
            check("임시저장만 매칭 — 자동저장 영역 숨김", page.locator("#tmpAutoBox").is_hidden(), True)
            check("임시저장만 매칭 — 행 1건", page.locator(SAVED).count(), 1)

            page.fill("#ckDraftSearch", "")
            page.wait_for_function("document.getElementById('tmpAutoBox').hidden === false")
            page.wait_for_timeout(120)
            check("검색 지우면 자동저장 다시 기본 접힘", page.eval_on_selector("#tmpAutoBox", "el => el.open"), False)

            # 3) 펼쳐서 불러오기·삭제
            page.click("#tmpAutoSum")
            page.wait_for_function("document.getElementById('tmpAutoBox').open === true")
            check("펼침 — 자동저장 행 보임", page.locator(AUTO).first.is_visible(), True)
            check("펼침 — 자동저장 행 2건", page.locator(AUTO).count(), 2)
            page.locator(AUTO, has_text="자동백업환자").locator('button[data-act="load"]').click()
            page.wait_for_function("document.getElementById('tmpPanel').classList.contains('open') === false")
            check("자동저장 불러오기 — 환자명", page.input_value(NAME), "자동백업환자")
            check("자동저장 불러오기 — 체중", page.input_value(WEIGHT), "5.0")
            check("자동저장 불러온 뒤 #tempCount 그대로(2)", page.inner_text("#tempCount"), "2")

            open_list(page)
            page.wait_for_function("document.querySelectorAll('#tmpList .arc-row').length === 2")
            check("다시 연 목록 — 자동저장 기본 접힘", page.eval_on_selector("#tmpAutoBox", "el => el.open"), False)
            check("다시 연 목록 — 자동저장 여전히 2건", page.locator(AUTO).count(), 2)
            page.click("#tmpAutoSum")
            page.wait_for_function("document.getElementById('tmpAutoBox').open === true")
            page.locator(AUTO, has_text="자동백업둘").locator('button[data-act="delete"]').click()
            page.wait_for_function("document.querySelectorAll('#tmpAutoList .arc-row').length === 1", timeout=6000)
            check("자동저장 삭제 — 남은 자동저장 1건", page.locator(AUTO).count(), 1)
            check("자동저장 삭제 — 요약 갱신", page.inner_text("#tmpAutoSum"), "이 기기 자동저장 (1건) · 이 브라우저 백업")
            check("자동저장 삭제 — #tempCount 그대로(2)", page.inner_text("#tempCount"), "2")
            check("자동저장 삭제 — 실제 임시저장 2건 유지", page.locator(SAVED).count(), 2)
            left = local_rows(page)
            check_true("자동저장 삭제 — IndexedDB 에서도 제거",
                       [x["id"] for x in left if x["auto"]] == ["auto-seed-1"], str(left))

            # 5) 360 / 673 / 1440px 가로 넘침·글 잘림 없음 (자동저장 펼친 상태)
            for w, h in [(360, 780), (673, 900), (1440, 1000)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(150)
                if page.eval_on_selector("#tmpPanel", "el => el.classList.contains('open')"):
                    page.keyboard.press("Escape")
                    page.wait_for_function("!document.getElementById('tmpPanel').classList.contains('open')")
                open_list(page)
                page.wait_for_function("document.querySelectorAll('#tmpList .arc-row').length === 2")
                page.click("#tmpAutoSum")
                page.wait_for_function("document.getElementById('tmpAutoBox').open === true")
                page.wait_for_timeout(120)
                info = layout_probe(page)
                check_true("%dpx — 패널이 화면 안" % w, info["left"] >= -1 and info["right"] <= info["vw"] + 1, str(info))
                check_true("%dpx — 패널 가로 넘침 없음" % w, info["scrollW"] <= info["clientW"] + 1, str(info))
                check_true("%dpx — 행이 패널 밖으로 넘치지 않음" % w, info["worst"] <= 1.5, str(info))
                check_true("%dpx — 자동저장 요약 글 잘림 없음" % w,
                           info["sumVisible"] and info["sumScroll"] <= info["sumClient"] + 1, str(info))

            check("콘솔·페이지 오류 없음", errors[:3], [])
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
