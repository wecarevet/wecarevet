#!/usr/bin/env python3
"""재검진 비교 회귀 검사. python3 tests/e2e_checkup_followup.py
실제 작성기를 열되, 환자·검사 자료는 합성하고 클라우드 요청은 로컬에서 가로챈다.
"""
import json
import os
import re

import fitz
from playwright.sync_api import expect, sync_playwright

import e2e_checkup_cloud as cloud
from e2e_checkup_identity import CHART, ROWS, WEIGHT, open_pc, remote

CHART_NO = "000274831"
OLD, NEW = "2024-02-29", "2025-03-01"
NAME = "비교테스트"
DATE = '[data-k="pt_date"]'
TABLE = "#comparePages .ckd-table"
SENTINEL = "과거기록전용문구"


def lab(key, value, unit, picked=True):
    return {"key": key, "unit": unit, "value": value, "pick": picked}


def load_json(page, data):
    page.set_input_files("#jsonInput", {
        "name": "followup.json", "mimeType": "application/json",
        "buffer": json.dumps(data, ensure_ascii=False).encode(),
    })
    expect(page.locator(WEIGHT)).to_have_value(data["fields"]["wt"])


def save(page, day):
    with page.expect_response(lambda r: r.request.method == "POST" and "/attachments" in r.url):
        page.click("#btnTempSave")
    matches = [r["payload"] for r in remote().values() if r["dateKey"] == day]
    assert len(matches) == 1
    return matches[0]


def begin_followup(page):
    data = {
        "v": 2, "name": NAME, "chartNo": CHART_NO, "dateKey": OLD,
        "fields": {"pt_chart": CHART_NO, "pt_date": OLD, "pt_name": NAME,
                   "pt_breed": "푸들", "pt_sex": "중성화 수컷", "wt": "4.2",
                   "temp": "38.7", "op": SENTINEL},
        "labs": [lab("ALT", 82, "U/L"), lab("HCT", 45.5, "%"), lab("BUN", 12, "mg/dL"),
                 lab("CREA", 0.8, "mg/dL"), lab("RBC", 5.2, "10⁶/µL", False),
                 lab("USG", 1.038, "")],
        "photos": [{"title": SENTINEL, "src": "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="}],
        "labNotes": SENTINEL, "pd": [{"desc": SENTINEL, "photos": []}],
    }
    load_json(page, data)
    assert len(save(page, OLD)["photos"]) == 1
    page.click("#btnMore")
    page.click("#btnReset")
    expect(page.locator(CHART)).to_have_value("")
    page.click("#btnTempList")
    page.locator(ROWS).filter(has_text=OLD).locator('[data-act="followup"]').click()
    expect(page.locator(CHART)).to_have_value(CHART_NO)
    expect(page.locator('[data-k="pt_name"]')).to_have_value(NAME)
    expect(page.locator('[data-k="pt_breed"]')).to_have_value("푸들")
    expect(page.locator(WEIGHT)).to_have_value("")
    expect(page.locator('[data-k="temp"]')).to_have_value("")
    expect(page.locator("#doc")).not_to_contain_text(SENTINEL)
    expect(page.locator("#doc .labdoc-table tbody tr")).to_have_count(0)
    expect(page.locator(TABLE)).to_have_count(0)
    page.fill(DATE, NEW)
    page.fill(WEIGHT, "4.5")
    expect(page.locator(TABLE + " tbody tr")).to_have_count(1)
    expect(page.locator(TABLE)).to_contain_text("+0.3")
    for invalid in ("", "2025-02-29", OLD, "2023-12-31"):
        page.fill(DATE, invalid)
        expect(page.locator(TABLE)).to_have_count(0)
    page.fill(DATE, NEW)
    expect(page.locator(TABLE)).to_have_count(1)
    saved = save(page, NEW)
    assert not saved.get("labs") and not saved.get("photos")
    prev = saved["previous"]
    assert prev["chartNo"] == CHART_NO and prev["dateKey"] == OLD and prev["weight"] == 4.2
    assert not set(prev).intersection({"photos", "fields", "previous", "pd", "labNotes"})
    assert SENTINEL not in json.dumps(saved, ensure_ascii=False)
    print("PASS 재검진 시작 · 검사값 분리 · 유효 날짜 · 체중 단독 비교")
    return saved


def compare_labs(page, saved):
    saved["fields"]["wt"] = "4.1"
    saved["labs"] = [
        lab("ALT", 72, "U/L"), lab("HCT", 47.1, "%"),
        lab("BUN", 13, "mg/dL"), lab("BUN", 14, "mg/dL"),  # 중복
        lab("CREA", 81, "µmol/L"),  # 단위 불일치
        lab("RBC", 5.3, "10⁶/µL"),  # 이전 미선택
        lab("USG", 1.046, ""),  # 소변 검사
    ]
    load_json(page, saved)
    expect(page.locator(TABLE + " tbody tr")).to_have_count(3)
    save(page, NEW)
    assert len(remote()) == 2
    prior = next(r for r in remote().values() if r["dateKey"] == OLD)
    assert prior["payload"]["fields"]["op"] == SENTINEL
    page.close()


def check_second_pc(page):
    page.click("#btnTempList")
    page.locator(ROWS).filter(has_text=NEW).locator('[data-act="load"]').click()
    expect(page.locator(WEIGHT)).to_have_value("4.1")
    for selector in ("#ckCompare .ckd-table", TABLE):
        rows = page.locator(selector + " tbody tr")
        expect(rows).to_have_count(3)
        assert rows.locator("td:last-child").all_text_contents() == ["-0.1", "-10", "+1.6 %p"]
        expect(page.locator(selector)).to_contain_text(OLD)
        expect(page.locator(selector)).to_contain_text(NEW)
    with fitz.open(stream=page.pdf(prefer_css_page_size=True, print_background=True), filetype="pdf") as pdf:
        texts = [re.sub(r"\s+", "", p.get_text()) for p in pdf]
        assert all(texts), "빈 인쇄 페이지"
        assert CHART_NO not in "".join(texts) and SENTINEL not in "".join(texts)
        sheets = [s for s in texts if "이전검진과의변화" in s]
        assert len(sheets) == 1 and all(v in sheets[0] for v in (OLD, NEW, "-0.1", "-10", "+1.6%p"))
    page.fill(CHART, CHART_NO.lstrip("0"))
    expect(page.locator(TABLE)).to_have_count(0)
    expect(page.locator("#ckCompare .ckd-table")).to_have_count(0)
    print("PASS 다른 PC 복원 · 단위/중복 제외 · 변화량 · PDF · 환자 변경 차단")


def link_after_capture(page):
    # 오늘 결과를 먼저 입력해도 비교표를 붙일 때 유지되어야 한다.
    page.set_viewport_size({"width": 360, "height": 756})
    page.click("#ckCaptureBtn")
    page.click("#captureTextBtn")
    page.fill("#captureText", f"차트번호 {CHART_NO} 환자명 {NAME} 품종 푸들 체중 4.8kg")
    page.click("#captureParse")
    page.click("#captureApply")
    expect(page.locator(CHART)).to_have_value(CHART_NO)
    page.fill('[data-k="op"]', "이번 소견")
    page.click("#ckHistoryBtn")
    page.locator(ROWS).filter(has_text=OLD).locator('[data-act="followup"]').click()
    expect(page.locator(WEIGHT)).to_have_value("4.8")
    expect(page.locator(TABLE)).to_contain_text("+0.6")
    expect(page.locator('[data-k="op"]')).to_contain_text("이번 소견")
    page.click("#ckDetach")
    expect(page.locator(TABLE)).to_have_count(0)
    page.fill(CHART, CHART_NO.lstrip("0"))
    page.click("#ckHistoryBtn")
    expect(page.locator(ROWS)).to_have_count(0)
    page.fill("#ckDraftSearch", NAME)
    page.locator(ROWS).filter(has_text=OLD).locator('[data-act="followup"]').click()
    expect(page.locator("#ckPrior")).not_to_be_visible()
    expect(page.locator(CHART)).to_have_value(CHART_NO.lstrip("0"))
    print("PASS 모바일 캡처 후 이전 검진 연결 · 이번 소견 보존 · 연결 해제 · 다른 차트 차단")


def main():
    errors = []
    cloud.PORT = 0
    server = cloud.start_server()
    url = "http://127.0.0.1:%d/" % server.server_port
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None,
                                         args=["--no-sandbox"])
            first = open_pc(browser, url, errors, online=True)
            compare_labs(first, begin_followup(first))
            check_second_pc(open_pc(browser, url, errors, online=True))
            link_after_capture(open_pc(browser, url, errors, online=True))
            browser.close()
            assert not errors, errors
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
