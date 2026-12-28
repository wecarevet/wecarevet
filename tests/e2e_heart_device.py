"""Run directly. Uses only local JS/HTML, two isolated profiles and in-memory fakes."""
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import re
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect


SITE = Path(__file__).resolve().parents[1]
DEVICE = "https://wecare-intelligence.vercel.app/api/auth/heart-device"
DB = "https://jalkyairkabcnkovpgrb.supabase.co"
SHARED = "wecare-checkup-cloud-v1"
STAFF_ID = "00000000-0000-4000-8000-000000000099"
TOKEN = "mock-checkup-access"
PATIENT = "기기 연동 테스트"
CHART = "00045327"


class QuietFiles(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class FakeHospital:
    def __init__(self, origin):
        self.origin = origin
        self.approved = set()
        self.rows = {}
        self.calls = []
        self.errors = []

    def intercept(self, route, label):
        request = route.request
        url = request.url
        if url.startswith(self.origin + "/"):
            if url == self.origin + "/bootstrap":
                return route.fulfill(content_type="text/html", body="<title>Empty</title>")
            return route.continue_()
        if url != DEVICE and not url.startswith(DB + "/"):
            if request.resource_type in ("fetch", "xhr", "script"):
                self.errors.append("Unexpected remote " + request.resource_type)
            return route.abort()
        headers = {"access-control-allow-origin": self.origin,
                   "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
                   "access-control-allow-headers": "authorization,apikey,content-type,prefer",
                   "cache-control": "no-store"}
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers, body="")
        try:
            auth = request.headers.get("authorization", "")
            if url == DEVICE:
                assert request.method == "POST", "Wrong device request method"
                assert re.fullmatch("Bearer [a-f0-9]{64}", auth), "Missing or invalid secret"
                public_id = sha256(auth[7:].encode()).hexdigest()[:32]
                body = request.post_data_json
                action, data = body["action"], body["data"]
                assert isinstance(data, dict)
                assert request.headers["content-type"].split(";")[0] == "application/json"
                self.calls.append((label, action, public_id))
                if public_id not in self.approved:
                    assert action in ("list", "status"), "Sent patient data before approval"
                    assert PATIENT not in str(body) and CHART not in str(body)
                    return route.fulfill(status=403, headers=headers, json={"error":"unapproved"})
                result = self.device(action, data)
            else:
                assert auth == "Bearer " + TOKEN, "Wrong Supabase credential"
                path = urlsplit(url).path
                self.calls.append((label, path, "staff"))
                if path == "/auth/v1/user":
                    assert request.method == "GET"
                    result = {"id": STAFF_ID, "email": "mock@example.invalid"}
                elif path == "/rest/v1/rpc/is_staff":
                    assert request.method == "POST"
                    result = True
                elif path == "/rest/v1/heart_report_drafts":
                    assert request.method == "GET"
                    result = self.device("list", {})
                else:
                    raise AssertionError("Unexpected Supabase endpoint")
            route.fulfill(status=200, headers=headers, json=result)
        except Exception as err:
            self.errors.append(f"{type(err).__name__}: {err}")
            route.fulfill(status=500, headers=headers, json={"error": "test failure"})

    def device(self, action, data):
        if action == "status":
            return [{"ok": True}]
        if action == "list":
            return [{k: row[k] for k in ("id", "revision", "summary")} for row in self.rows.values()]
        key = data["id"]
        if action in ("insert", "update"):
            assert isinstance(data["summary"]["visitIds"], list)
            assert isinstance(data["payload"]["visits"], list)
            assert len(data["payload"]["images"]) <= 2 and not data["payload"].get("sample")
        if action == "insert":
            assert key not in self.rows
            assert data["summary"]["chartNo"] == data["payload"]["patient"]["chartNo"]
            self.rows[key] = data
        elif action == "get":
            row = self.rows[key]
            assert row["revision"] == data["revision"]
            return [{"payload": row["payload"]}]
        elif action == "update":
            assert self.rows[key]["revision"] == data["previous"]
            self.rows[key] = data
        elif action == "delete":
            assert self.rows[key]["revision"] == data["revision"]
            del self.rows[key]
        else:
            raise AssertionError("Unexpected device action")
        return [{"id": key}]

    def opened(self, browser, label, legacy=False):
        profile = browser.new_context(service_workers="block", viewport={"width":1440,"height":970})
        profile.route("**/*", lambda route: self.intercept(route, label))
        page = profile.new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda err: self.errors.append(f"{label}: {err}"))
        page.on("dialog", lambda d: d.accept())
        if legacy:
            page.goto(self.origin + "/bootstrap")
            page.evaluate("""config => localStorage.setItem('wecare-checkup-cloud-v1',
                          JSON.stringify(config))""",
                          {"url": DB, "anonKey": "mock-anon", "session": {
                              "access_token": TOKEN, "refresh_token": "mock-refresh",
                              "expires_at": 2399999999, "user": {}}})
        page.goto(self.origin + "/heart-report.html")
        page.wait_for_selector("#draftDialog .draft-list", state="attached")
        return page

    def actions(self, label):
        return [action for pc, action, _ in self.calls if pc == label]


def connected(page):
    expect(page.locator("#cloudBadge")).to_have_attribute("data-ok", "true", timeout=10000)
    expect(page.locator("#cloudBadge")).to_have_text("☁️ 클라우드 연결됨")
    close_cloud(page)


def close_cloud(page):
    if page.locator("#cloudDialog").is_visible():
        page.click("#cloudDialog [data-close]")
    expect(page.locator("#cloudDialog")).not_to_be_visible()


def approval_id(page):
    page.click("#cloudBadge")
    dialog = page.locator("#cloudDialog")
    expect(dialog).to_be_visible()
    assert dialog.locator("input[type=email]:visible,input[type=password]:visible").count() == 0
    code = dialog.locator("[data-code]")
    expect(code).to_be_visible()
    page.wait_for_function("""() => { const e=document.querySelector('#cloudDialog [data-code]');
        return (e.value || e.textContent || '').replace(/[^0-9a-f]/ig,'').length===32; }""")
    raw = code.evaluate("e=>e.value || e.textContent")
    assert not re.search(r"[0-9a-fA-F]{64}", dialog.inner_text())
    return re.sub(r"[^0-9a-f]", "", raw.lower())


def check(browser, hospital):
    first = hospital.opened(browser, "first")
    first_id = approval_id(first)
    close_cloud(first)
    first.reload()
    assert approval_id(first) == first_id, "Unapproved code changed after reload"
    hospital.approved.add(first_id)
    connected(first)  # Poll automatically, no button click.
    assert ("first", "list", first_id) in hospital.calls
    print("PASS · approval via displayed ID and polling")

    first.reload()
    connected(first)
    first.fill("#pName", PATIENT)
    first.fill("#pChart", CHART)
    first.click("#btnTempSave")
    expect(first.locator("#tempCount")).to_have_text("1")
    expect(first.locator("#btnTempSave")).to_be_enabled()
    assert ("first", "insert", first_id) in hospital.calls and len(hospital.rows) == 1
    row = next(iter(hospital.rows.values()))
    assert row["payload"]["patient"]["name"] == PATIENT
    first.click("#btnTempList")
    expect(first.locator(".draft-row[data-source=cloud]")).to_contain_text(PATIENT)
    first.click('#draftDialog [data-act="close"]')
    print("PASS · approved browser auto-reconnect and upload")

    second = hospital.opened(browser, "second")
    second_id = approval_id(second)
    assert second_id != first_id
    close_cloud(second)
    second.click("#btnTempList")
    expect(second.locator(".draft-empty")).to_be_visible()
    expect(second.locator("#draftDialog")).not_to_contain_text(PATIENT)
    expect(second.locator("#tempCount")).to_have_text("0")
    assert "get" not in hospital.actions("second")
    second.click('#draftDialog [data-act="close"]')
    print("PASS · second unapproved browser isolated from saved draft")

    assert approval_id(second) == second_id
    hospital.approved.add(second_id)
    second.click("#cloudDialog [data-check]")
    connected(second)
    expect(second.locator("#tempCount")).to_have_text("1")
    second.click("#btnTempList")
    shared = second.locator(".draft-row[data-source=cloud]")
    expect(shared).to_contain_text(PATIENT)
    shared.locator('[data-act="load"]').click()
    expect(second.locator("#pName")).to_have_value(PATIENT)
    expect(second.locator("#pChart")).to_have_value(CHART)
    assert ("second", "get", second_id) in hospital.calls
    print("PASS · second approved browser reads same draft via manual check")

    second.fill("#pAgeText", "4세")
    second.click("#btnTempSave")
    expect(second.locator("#btnTempSave")).to_be_enabled()
    assert ("second", "update", second_id) in hospital.calls
    assert len(hospital.rows) == 1
    assert next(iter(hospital.rows.values()))["payload"]["patient"]["ageText"] == "4세"
    print("PASS · second device updates original draft with matching revision")

    second.click("#cloudBadge")
    second.click("#cloudDialog [data-stop]")
    close_cloud(second)
    expect(second.locator("#tempCount")).to_have_text("0")
    before = len(hospital.actions("second"))
    second.reload()
    second.click("#btnTempList")
    expect(second.locator(".draft-empty")).to_be_visible()
    expect(second.locator("#cloudBadge")).not_to_have_attribute("data-ok", "true")
    assert len(hospital.actions("second")) == before, "Off switch ignored on reload"
    assert len(hospital.rows) == 1
    print("PASS · explicit off persists without deleting shared data")

    health = hospital.opened(browser, "health", legacy=True)
    connected(health)
    expect(health.locator("#tempCount")).to_have_text("1")
    paths = hospital.actions("health")
    user, staff, drafts = "/auth/v1/user", "/rest/v1/rpc/is_staff", "/rest/v1/heart_report_drafts"
    assert paths.index(user) < paths.index(staff) < paths.index(drafts), paths
    assert "insert" not in paths and "get" not in paths
    print("PASS · legacy checkup session missing user.id restored and staff verified")

    first.reload()
    connected(first)
    first.click("#btnTempList")
    shared = first.locator(".draft-row[data-source=cloud]")
    expect(shared).to_contain_text("4세")
    shared.locator('[data-act="delete"]').click()
    expect(first.locator(".draft-empty")).to_be_visible()
    assert ("first", "delete", first_id) in hospital.calls and not hospital.rows
    print("PASS · first device sees updates and deletes matching revision in test data")

    # An owner can approve on a different PC after the original dialog was closed.
    # Keep the first PC's list open and verify that a new shared row appears there.
    late = hospital.opened(browser, "late")
    late_code = approval_id(late)
    close_cloud(late)
    hospital.approved.add(late_code)
    late.fill("#pName", PATIENT)
    late.fill("#pChart", CHART)
    late.click("#btnTempSave")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    assert ("late", "insert", late_code) in hospital.calls
    assert len(hospital.rows) == 1
    connected(late)
    print("PASS · late device approval recovered before saving without reload")
    first.bring_to_front()
    expect(first.locator(".draft-row[data-source=cloud]")).to_contain_text(PATIENT, timeout=12000)
    expect(first.locator(".draft-note")).to_contain_text("클라우드 1건")
    expect(first.locator('[data-act="delete"]')).to_have_text("클라우드에서 삭제")
    late.fill("#pAgeText", "7세")
    late.click("#btnTempSave")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    expect(first.locator(".draft-row[data-source=cloud]")).to_contain_text("7세", timeout=13000)
    expect(first.locator("#pAgeText")).not_to_have_value("7세")
    print("PASS · open list updates automatically without changing editor content")

    isolated = hospital.opened(browser, "isolated")
    isolated_code = approval_id(isolated)
    close_cloud(isolated)
    isolated.fill("#pName", PATIENT)
    isolated.click("#btnTempSave")
    expect(isolated.locator("#btnTempSave")).to_be_enabled()
    assert "insert" not in hospital.actions("isolated")
    hospital.approved.add(isolated_code)
    isolated.click("#btnTempList")
    expect(isolated.locator(".draft-note")).to_contain_text("이 기기에만 1건")
    expect(isolated.locator(".draft-row[data-source=cloud]")).to_have_count(1)
    expect(isolated.locator(".draft-row[data-source=local]")).to_have_count(1)
    assert "insert" not in hospital.actions("isolated")
    print("PASS · late approval on list open keeps earlier local-only records private")

    # 완료 표시 — 원장 작성 완료 → 직원 발송 가능 (summary.done · 새 revision · 스키마 변경 없음)
    late.bring_to_front()
    if not late.locator("#draftDialog").evaluate("d => d.open"):
        late.click("#btnTempList")
    cloud_row = late.locator(".draft-row[data-source=cloud]")
    expect(cloud_row).to_have_count(1)
    expect(cloud_row.locator("[data-testid=draft-done]")).to_have_text("완료")
    expect(cloud_row.locator("[data-testid=draft-done-badge]")).to_have_count(0)
    expect(cloud_row.locator("[data-testid=draft-sent-badge]")).to_have_count(0)
    expect(late.locator(".draft-filter[data-filter=pending]")).to_contain_text("발송 대기 0")
    expect(late.locator(".draft-filter[data-filter=sent]")).to_contain_text("발송 완료 0")
    done_updates = sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update")
    cloud_row.locator("[data-testid=draft-done]").click()
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_text("✅ 완료 · 발송 가능", timeout=8000)
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done]")).to_have_text("완료 취소")
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]")).to_have_text("발송 완료")
    expect(late.locator(".draft-filter[data-filter=pending]")).to_contain_text("발송 대기 1")
    expect(late.locator(".draft-filter[data-filter=sent]")).to_contain_text("발송 완료 0")
    expect(late.locator(".draft-filter[data-filter=open]")).to_contain_text("작성 중 0")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    assert sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update") == done_updates + 1, hospital.calls
    assert sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "get") >= 1
    stored = next(iter(hospital.rows.values()))
    assert stored["summary"]["done"] is True and stored["payload"]["patient"]["name"] == PATIENT
    print("PASS · 완료 표시가 클라우드 summary.done 으로 저장된다")

    # 다른 기기(열린 목록)에 자동 반영 — 발송하는 직원이 한눈에 본다
    first.bring_to_front()
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_text("✅ 완료 · 발송 가능", timeout=13000)
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-done]")).to_have_text("완료 취소")
    print("PASS · 다른 기기의 열린 목록에 완료 배지가 자동 반영")

    # 발송 완료 — 완료 칸 안에서만: late 기기에서 발송 완료 → 클라우드 summary.sent·sentAt → first 기기 열린 목록에도 자동 반영
    late.bring_to_front()
    sent_updates = sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update")
    late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]").click()
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent-badge]")).to_contain_text("📨 발송 완료", timeout=8000)
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]")).to_have_text("발송 취소")
    expect(late.locator(".draft-row[data-source=cloud]")).to_have_class(re.compile(r"\bis-sent\b"))
    expect(late.locator(".draft-filter[data-filter=pending]")).to_contain_text("발송 대기 0")
    expect(late.locator(".draft-filter[data-filter=sent]")).to_contain_text("발송 완료 1")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    assert sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update") == sent_updates + 1, hospital.calls
    stored = next(iter(hospital.rows.values()))
    assert stored["summary"].get("done") is True and stored["summary"].get("sent") is True
    assert isinstance(stored["summary"].get("sentAt"), int) and stored["summary"]["sentAt"] > 0, stored["summary"]
    print("PASS · 발송 완료가 클라우드 summary.sent·sentAt 으로 저장된다")

    first.bring_to_front()
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-sent-badge]")).to_contain_text("📨 발송 완료", timeout=13000)
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]")).to_have_text("발송 취소")
    print("PASS · 다른 기기의 열린 목록에 발송 완료 배지가 자동 반영")

    # 발송 취소 — 다시 발송 대기로 (다른 기기에도 반영)
    late.bring_to_front()
    unsent_updates = sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update")
    late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]").click()
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent-badge]")).to_have_count(0, timeout=8000)
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_text("✅ 완료 · 발송 가능")
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-sent]")).to_have_text("발송 완료")
    expect(late.locator(".draft-filter[data-filter=pending]")).to_contain_text("발송 대기 1")
    expect(late.locator(".draft-filter[data-filter=sent]")).to_contain_text("발송 완료 0")
    # 화면은 누른 순간 먼저 바뀌고, 서버 저장(update)이 끝나면 저장 버튼이 다시 풀린다
    expect(late.locator("#btnTempSave")).to_be_enabled()
    assert sum(1 for pc, op, _ in hospital.calls if pc == "late" and op == "update") == unsent_updates + 1, hospital.calls
    stored = next(iter(hospital.rows.values()))
    assert stored["summary"].get("done") is True and stored["summary"].get("sent") is False, stored["summary"]
    first.bring_to_front()
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-sent-badge]")).to_have_count(0, timeout=13000)
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_text("✅ 완료 · 발송 가능")
    print("PASS · 발송 취소가 클라우드·다른 기기에 반영")

    # 필터 칩으로 발송 대기·발송 완료만 추리기
    late.bring_to_front()
    late.click(".draft-filter[data-filter=pending]")
    expect(late.locator(".draft-row[data-source=cloud]")).to_have_count(1)
    late.click(".draft-filter[data-filter=open]")
    expect(late.locator(".draft-row")).to_have_count(0)
    expect(late.locator(".draft-empty")).to_contain_text("작성 중인 보고서가 없습니다")
    late.click(".draft-filter[data-filter=all]")
    expect(late.locator(".draft-row[data-source=cloud]")).to_have_count(1)
    print("PASS · 발송 대기/발송 완료/작성 중 필터 칩")

    # 새로고침·재접속 후에도 클라우드에서 유지
    late.reload()
    connected(late)
    late.click("#btnTempList")
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_text("✅ 완료 · 발송 가능")
    print("PASS · 완료 표시가 새로고침 후에도 유지")

    # 완료 취소 — 다른 기기에서도 풀린다
    late.locator(".draft-row[data-source=cloud] [data-testid=draft-done]").click()
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_count(0, timeout=8000)
    expect(late.locator(".draft-row[data-source=cloud] [data-testid=draft-done]")).to_have_text("완료")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    stored = next(iter(hospital.rows.values()))
    assert stored["summary"].get("done") is False and stored["summary"].get("sent") is False, stored["summary"]
    first.bring_to_front()
    expect(first.locator(".draft-row[data-source=cloud] [data-testid=draft-done-badge]")).to_have_count(0, timeout=13000)
    print("PASS · 완료 취소가 클라우드·다른 기기에 반영")
    late.click('#draftDialog [data-act="close"]')

    # 02 이번 검사에서 확인한 점 직접 수정 — 클라우드 초안 payload 에 실려 다른 기기에서도 복원된다
    late.fill("#verdictLead", "클라우드 직접 요약")
    late.fill("#verdictBody", "클라우드 첫 문단\n\n클라우드 둘째 문단")
    late.fill("#verdictBullets", "클라우드 체크 하나\n클라우드 체크 둘")
    late.click("#btnTempSave")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    stored = next(iter(hospital.rows.values()))
    ve = stored["payload"].get("verdictEdit") or {}
    assert ve.get("lead") == "클라우드 직접 요약" and ve.get("body") == "클라우드 첫 문단\n\n클라우드 둘째 문단" and ve.get("bullets") == "클라우드 체크 하나\n클라우드 체크 둘", ve
    assert stored["payload"]["patient"]["name"] == PATIENT
    print("PASS · 02 확인한 점 직접 수정이 클라우드 초안 payload.verdictEdit 으로 저장된다")

    first.bring_to_front()
    # 목록을 닫았다 다시 열어 최신 revision(방금 저장된 verdictEdit 포함)을 받아 온 뒤 불러온다
    if first.locator("#draftDialog").evaluate("d => d.open"):
        first.click('#draftDialog [data-act="close"]')
    list_before = sum(1 for pc, op, _ in hospital.calls if pc == "first" and op == "list")
    first.click("#btnTempList")
    for _ in range(60):
        if sum(1 for pc, op, _ in hospital.calls if pc == "first" and op == "list") > list_before:
            break
        first.wait_for_timeout(100)
    first.wait_for_timeout(300)
    expect(first.locator(".draft-row[data-source=cloud]")).to_have_count(1)
    first.locator(".draft-row[data-source=cloud] [data-act=load]").click()
    first.wait_for_selector("#draftDialog", state="hidden")
    expect(first.locator("#verdictLead")).to_have_value("클라우드 직접 요약")
    expect(first.locator("#verdictBody")).to_have_value("클라우드 첫 문단\n\n클라우드 둘째 문단")
    expect(first.locator("#verdictBullets")).to_have_value("클라우드 체크 하나\n클라우드 체크 둘")
    expect(first.locator("[data-ve-badge=lead]")).to_be_visible()
    print("PASS · 다른 기기에서 02 확인한 점 직접 수정이 그대로 복원된다")

    # 다음 재진일 — 1/3/6/12개월 뒤 버튼(월 단위)이 클라우드 초안 payload 에 실려 다른 기기에서도 복원된다
    late.bring_to_front()
    late.click("[data-testid=due-quick-3]")
    late.wait_for_timeout(400)
    due_text = late.inner_text("#dueDisplay").strip()
    assert re.fullmatch(r"\d{4}년 \d{1,2}월 \(3개월 뒤\)", due_text), due_text
    late.click("#btnTempSave")
    expect(late.locator("#btnTempSave")).to_be_enabled()
    stored = next(iter(hospital.rows.values()))
    last_visit = stored["payload"]["visits"][-1]
    assert last_visit.get("manualNextMonths") == "3" and re.fullmatch(r"\d{4}-\d{2}", last_visit.get("manualNextDue") or ""), last_visit
    print("PASS · 다음 재진일 월·개월이 클라우드 초안 payload 에 저장된다")

    first.bring_to_front()
    if first.locator("#draftDialog").evaluate("d => d.open"):
        first.click('#draftDialog [data-act="close"]')
    list_before = sum(1 for pc, op, _ in hospital.calls if pc == "first" and op == "list")
    first.click("#btnTempList")
    for _ in range(60):
        if sum(1 for pc, op, _ in hospital.calls if pc == "first" and op == "list") > list_before:
            break
        first.wait_for_timeout(100)
    first.wait_for_timeout(300)
    first.locator(".draft-row[data-source=cloud] [data-act=load]").click()
    first.wait_for_selector("#draftDialog", state="hidden")
    expect(first.locator("#dueDisplay")).to_have_text(due_text)
    expect(first.locator("[data-testid=due-quick-3]")).to_have_attribute("aria-pressed", "true")
    due_state = first.evaluate("window.__hrApp.getState().visits.at(-1)")
    assert due_state.get("manualNextMonths") == "3" and re.fullmatch(r"\d{4}-\d{2}", due_state.get("manualNextDue") or ""), due_state
    print("PASS · 다른 기기에서 다음 재진일(개월 뒤)이 그대로 복원된다")


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietFiles, directory=str(SITE))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        hospital = FakeHospital(f"http://127.0.0.1:{server.server_port}")
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH", "/usr/bin/chromium"), headless=True,
                    args=["--no-sandbox", "--disable-background-networking",
                          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
                try:
                    check(browser, hospital)
                    assert not hospital.errors, hospital.errors
                except Exception:
                    print("Mock actions:", [(pc, op) for pc, op, _ in hospital.calls])
                    print("Errors:", hospital.errors)
                    raise
                finally:
                    browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
