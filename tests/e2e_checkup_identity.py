#!/usr/bin/env python3
"""동일한 이름과 검진일의 임시저장 분리, 다른 PC 동기화 및 보호자용 PDF 회귀 검사.

python3 tests/e2e_checkup_identity.py (Playwright Chromium, Pillow, PyMuPDF)
CHROMIUM_PATH로 설치된 브라우저를 지정할 수 있다. 외부 통신은 차단한다.
"""
import json
import os
import re

import fitz
from playwright.sync_api import expect, sync_playwright

import e2e_checkup_cloud as cloud

NAME, DAY = "보리", "2026-12-14"
A, B = "000731842", "731842"
CHART = '#ckChartNo[data-k="pt_chart"]'
WEIGHT = '[data-k="wt"]'
ROWS = "#tmpList .arc-row"
# 구버전의 이름과 검진일로 만들어진 실제 형식의 ID. pt_chart, 초안 식별자가 없다.
OLD_ID = "ckdraft_20261214_e0c166e4"
LEGACY = {
    "kind": "checkup-draft", "v": 1, "name": NAME, "dateKey": DAY, "at": 1797206400000,
    "payload": {"v": 2, "name": NAME, "dateKey": DAY,
                "fields": {"pt_name": NAME, "pt_date": DAY, "wt": "3.1"}},
}


def open_pc(browser, url, errors, online=False):
    page = browser.new_page(viewport={"width": 1536, "height": 1000})
    page.set_default_timeout(6000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    cloud.wire(page)
    if online:
        config = {"url": cloud.URL, "anonKey": cloud.ANON,
                  "session": {"access_token": "AT-1", "refresh_token": "RT-1",
                              "expires_at": 4102444800, "user": {"email": cloud.EMAIL}}}
        page.add_init_script("localStorage.setItem('wecare-checkup-cloud-v1', JSON.stringify("
                             + json.dumps(config) + "));")
    page.goto(url + "checkup.html")
    expect(page.locator(CHART)).to_be_visible()
    assert page.evaluate("window.__wcCloud.ready()") == online
    return page


def local_drafts(page, seed=None):
    return page.evaluate("""seed => new Promise((resolve, reject) => {
        const req = indexedDB.open('wecare-checkup-temp', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('saves', seed ? 'readwrite' : 'readonly');
            const store = tx.objectStore('saves');
            if (seed) store.put(seed);
            const rows = store.getAll();
            tx.oncomplete = () => { db.close(); resolve(rows.result.filter(r => !r.auto)); };
            tx.onabort = () => reject(tx.error);
        };
    })""", seed)


def values(drafts):
    fields = []
    for draft in drafts:
        assert draft["dateKey"] == DAY
        fields.append(draft["payload"]["fields"])
    assert all(f["pt_name"] == NAME for f in fields)
    return sorted((f.get("pt_chart", ""), f["wt"]) for f in fields)


def remote():
    return {k: json.loads(v["memo"]) for k, v in cloud.STORE.items()}


def save(page, weight):
    page.fill(WEIGHT, weight)
    if page.evaluate("window.__wcCloud.ready()"):
        with page.expect_response(lambda r: r.request.method == "POST" and "/attachments" in r.url):
            page.click("#btnTempSave")
    else:
        page.click("#btnTempSave")
        # 미연결 상태 임시저장 → 기기에 먼저 저장되고 로그인 안내 창이 뜬다
        page.wait_for_selector("#cloudWrap:not([hidden])", timeout=5000)
        page.click("#cloudClose")
        page.wait_for_timeout(150)
    assert cloud.wait_for(page, lambda: any(w == weight for _, w in values(local_drafts(page))))


def populate(page):
    for chart, weight in [(A, "4.1"), (B, "5.1"), ("", "6.1"), ("", "7.1")]:
        page.click("#btnMore")
        page.click("#btnReset")
        expect(page.locator(CHART)).to_have_value("")
        page.fill('[data-k="pt_name"]', NAME)
        page.fill('[data-k="pt_date"]', DAY)
        page.fill(CHART, chart)
        save(page, weight)
    save(page, "7.2")  # 같은 폼에서 재저장은 한 건
    expected = sorted([("", "3.1"), (A, "4.1"), (B, "5.1"), ("", "6.1"), ("", "7.2")])
    if page.evaluate("window.__wcCloud.ready()"):
        stored = values(remote().values())
        assert stored == expected, stored
        assert remote()[OLD_ID] == LEGACY
        expected.remove(("", "3.1"))  # 구버전 기록은 서버에만 있음
    stored = values(local_drafts(page))
    assert stored == expected, stored


def chart_row(page, chart):
    return page.locator(ROWS).filter(has_text=re.compile(r"(?<!\d)" + chart + r"(?!\d)"))


def id_row(page, draft_id):
    # 클라우드 전용 항목은 로컬 ID와 구분하기 위한 접두사가 붙는다.
    return page.locator(f'{ROWS}[data-tmp$="{draft_id}"]')


def check_pdf(page):
    with fitz.open(stream=page.pdf(prefer_css_page_size=True), filetype="pdf") as pdf:
        text = re.sub(r"\s+", "", "".join(p.get_text() for p in pdf))
        assert NAME in text, "보호자용 PDF 환자명 누락"
        assert A not in text and B not in text, "보호자용 PDF에 차트번호 노출"


def check_pc(page, online):
    page.click("#btnTempList")
    expect(page.locator(ROWS)).to_have_count(5)
    chart_row(page, A).locator('[data-act="load"]').click()
    expect(page.locator(CHART)).to_have_value(A)
    expect(page.locator(WEIGHT)).to_have_value("4.1")
    if online:
        check_pdf(page)
        before = remote()
        target = next(k for k, d in before.items() if d["payload"]["fields"].get("pt_chart") == A)
        del before[target]
    save(page, "4.2")
    page.click("#btnTempList")
    expect(page.locator(ROWS)).to_have_count(5)
    if online:
        assert remote()[target]["payload"]["fields"]["wt"] == "4.2"
    chart_row(page, A).locator('[data-act="delete"]').click()
    expect(page.locator(ROWS)).to_have_count(4)
    if online:
        assert len(cloud.delete_calls()) == 1 and remote() == before
    else:
        assert values(local_drafts(page)) == sorted([(B, "5.1"), ("", "3.1"), ("", "6.1"), ("", "7.2")])
    chart_row(page, B).locator('[data-act="load"]').click()
    expect(page.locator(CHART)).to_have_value(B)
    expect(page.locator(WEIGHT)).to_have_value("5.1")
    if online:
        page.click("#ckHistoryBtn")
        expect(page.locator(ROWS)).to_have_count(1)
        chart_row(page, B).locator('[data-act="followup"]').click()
        expect(page.locator("#ckPrior")).to_be_visible()
        expect(page.locator(CHART)).to_have_value(B)
        expect(page.locator(WEIGHT)).to_have_value("")
        today = page.evaluate("new Date(Date.now()+9*3600000).toISOString().slice(0,10)")
        assert re.sub(r"\D", "", page.input_value('[data-k="pt_date"]')) == today.replace("-", "")
        check_pdf(page)
    # 구버전 항목에는 pt_chart 키 자체가 없어도 직전에 열었던 차트번호가 남으면 안 된다.
    page.click("#btnTempList")
    legacy_id = OLD_ID if online else "t-old"
    id_row(page, legacy_id).locator('[data-act="load"]').click()
    expect(page.locator(WEIGHT)).to_have_value("3.1")
    expect(page.locator(CHART)).to_have_value("")

    # 차트 없는 두 신규 항목 중 하나만 삭제해도 나머지와 구버전 항목은 그대로 남아야 한다.
    page.click("#btnTempList")
    remaining = remote() if online else {d["id"]: d for d in local_drafts(page)}
    selected = next(k for k, d in remaining.items() if d["payload"]["fields"]["wt"] == "6.1")
    del remaining[selected]
    id_row(page, selected).locator('[data-act="delete"]').click()
    expect(page.locator(ROWS)).to_have_count(3)
    if online:
        assert len(cloud.delete_calls()) == 2 and remote() == remaining
    else:
        assert {d["id"]: d for d in local_drafts(page)} == remaining
    page.close()


def main():
    errors = []
    cloud.PORT = 0
    server = cloud.start_server()
    url = "http://127.0.0.1:%d/" % server.server_port
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None,
                                         args=["--no-sandbox"])
            local = open_pc(browser, url, errors)
            local_drafts(local, dict(LEGACY, id="t-old"))
            populate(local)
            check_pc(local, online=False)
            assert not cloud.REST_LOG
            print("PASS 기기 저장 · 앞자리 0 구분 · 차트 없는 기존 항목 보존 · 선택 삭제")

            cloud.STORE[OLD_ID] = {"id": OLD_ID, "mime": "application/vnd.wecare.checkup-draft+json",
                                   "memo": json.dumps(LEGACY), "updated_at": "2026-12-14T00:00:00Z"}
            first = open_pc(browser, url, errors, online=True)
            populate(first)
            first.close()
            check_pc(open_pc(browser, url, errors, online=True), online=True)
            browser.close()
            assert not errors, errors
            print("PASS 다른 PC 불러오기 · 갱신 · 선택 삭제 · 보호자용 PDF 차트번호 제외")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
