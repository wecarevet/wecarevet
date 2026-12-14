#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 접속 시 자동 최신버전 갱신 검증.

실행: python3 tests/e2e_checkup_version.py
필요: playwright(python) + chromium. 작업 폴더를 http 로 띄워 검사한다.
      checkup-version.json 은 검사 중에만 메모리에서 바꿔 가며 내려준다(실제 파일은 건드리지 않는다).

검사 항목
 1) checkup.html 의 CHECKUP_BUILD_VERSION 과 checkup-version.json 의 version 이 같다
 2) 서버 버전 == 화면 버전 → 새로고침 0회 · 배지 v<버전>
 3) 서버 버전이 더 새로움 → ?v=<버전> 으로 딱 1회만 갱신(무한 리로드 없음)
 4) 한 번 갱신한 세션에서는 다시 갱신하지 않고 배지로 알린다
 5) 작성 중(입력·클릭이 먼저 일어남)에는 말없이 새로고침하지 않고 배지로 알린다
 6) checkup-version.json 이 없거나 오류 → 조용히 넘어가고 새로고침 없음
 7) file:// 로 연 로컬 사본 → 요청·새로고침 없음
 8) 인쇄 화면에서 배지가 나오지 않는다
"""
import json
import os
import re
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8901

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


# ── 검사 중에만 바뀌는 서버 상태 ───────────────────────────────────────────
STATE = {"version": None, "fail": False, "delay": 0.0}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = urlparse(self.path).path
        if path.endswith("/checkup-version.json") or path.endswith("checkup-version.json"):
            if STATE["delay"]:
                time.sleep(STATE["delay"])
            if STATE["fail"]:
                self.send_response(500)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.end_headers()
                self.wfile.write(b"error")
                return
            body = json.dumps({"version": STATE["version"], "updatedAt": "2026-12-14T15:45:00+09:00"},
                              ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def start_server():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Handler, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def build_version():
    with open(os.path.join(ROOT, "checkup.html"), encoding="utf-8") as f:
        m = re.search(r"CHECKUP_BUILD_VERSION\s*=\s*'([^']+)'", f.read())
    return m.group(1) if m else None


def loads_of(page, url_mark="/checkup.html"):
    """이 페이지에서 checkup.html 문서를 실제로 받아 간 횟수."""
    return [u for u in page.context._loads if url_mark in u]


class LoadTracker:
    """페이지 이동(new document) 마다 기록 — 자동 새로고침이 몇 번 일어났는지 센다."""

    def __init__(self, page):
        self.loads = []
        self.page = page
        page.context._loads = self.loads
        page.on("request", self._on_request)

    def _on_request(self, req):
        if req.resource_type != "document":
            return
        if self.page.context.pages and req.frame != self.page.main_frame:
            return
        self.loads.append(req.url)


def wait(ms):
    time.sleep(ms / 1000.0)


def main():
    with open(os.path.join(ROOT, "checkup-version.json"), encoding="utf-8") as f:
        jver = json.load(f)["version"]
    bver = build_version()
    check("1. BUILD == version.json (배포 시 함께 올라간다)", bver, jver)

    base = "http://127.0.0.1:%d/checkup.html" % PORT
    httpd = start_server()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ── 2) 서버 == 화면 ─────────────────────────────────────────────
            STATE.update(version=jver, fail=False, delay=0)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            tr = LoadTracker(page)
            page.goto(base, wait_until="load")
            page.wait_for_timeout(1500)
            check("2-1. 최신일 때 새로고침 0회", len(tr.loads), 1)
            check("2-2. 배지 v<빌드>", page.inner_text("#tbVer"), "v" + bver)
            check("2-3. 배지가 화면에 보임", page.is_visible("#tbVer"), True)
            check("2-4. sessionStorage 갱신기록 없음",
                  page.evaluate("sessionStorage.getItem('checkup_reloaded_v')"), None)
            ctx.close()

            # ── 3) 서버가 더 새로움 → 1회만 ────────────────────────────────
            newer = "20991231-9"
            STATE.update(version=newer, fail=False, delay=0)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            tr = LoadTracker(page)
            page.goto(base, wait_until="load")
            page.wait_for_timeout(2500)
            check("3-1. 새 버전이면 문서 2회 로드(처음 1 + 자동 갱신 1)", len(tr.loads), 2)
            check_true("3-2. 두 번째 주소에 ?v=<새버전>", len(tr.loads) == 2 and tr.loads[1].endswith("?v=" + newer),
                       str(tr.loads))
            page.wait_for_timeout(2000)
            check("3-3. 기다려도 더 돌지 않는다(무한 리로드 없음)", len(tr.loads), 2)
            check("3-4. 이미 한 번 갱신 → 배지로 알림", page.inner_text("#tbVer"), "v%s → v%s" % (bver, newer))
            check("3-5. sessionStorage 에 갱신한 버전 기록",
                  page.evaluate("sessionStorage.getItem('checkup_reloaded_v')"), newer)
            ctx.close()

            # ── 4) 같은 세션에서 다시 열기 ────────────────────────────────
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.goto(base, wait_until="load")
            page.wait_for_timeout(600)
            page.evaluate("sessionStorage.setItem('checkup_reloaded_v','%s')" % newer)
            tr = LoadTracker(page)
            page.goto(base, wait_until="load")
            page.wait_for_timeout(2000)
            check("4. 갱신 기록이 남은 세션에서는 자동 갱신 안 함", len(tr.loads), 1)
            ctx.close()

            # ── 5) 작성 중이면 건드리지 않는다 ────────────────────────────
            STATE.update(version=newer, fail=False, delay=0.8)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            tr = LoadTracker(page)
            page.goto(base, wait_until="domcontentloaded")
            page.click("#btnPrint", no_wait_after=True)   # 버전 확인이 끝나기 전에 사용자가 먼저 손댐
            page.wait_for_timeout(3000)
            check("5-1. 작성 중에는 새로고침 0회", len(tr.loads), 1)
            check("5-2. 대신 배지로 새 버전 알림", page.inner_text("#tbVer"), "v%s → v%s" % (bver, newer))
            STATE.update(delay=0)
            ctx.close()

            # ── 6) 버전 파일 오류 ─────────────────────────────────────────
            STATE.update(version=jver, fail=True, delay=0)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            tr = LoadTracker(page)
            page.goto(base, wait_until="load")
            page.wait_for_timeout(1500)
            check("6-1. 버전 파일 오류 → 새로고침 없음", len(tr.loads), 1)
            check("6-2. 화면은 그대로 뜬다", page.inner_text("#tbVer"), "v" + bver)
            STATE.update(fail=False)
            ctx.close()

            # ── 7) file:// 로컬 사본 ─────────────────────────────────────
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            tr = LoadTracker(page)
            page.goto("file://" + os.path.join(ROOT, "checkup.html"), wait_until="load")
            page.wait_for_timeout(1200)
            check("7. file:// 에서는 새로고침 없음", len(tr.loads), 1)
            check("7-2. 배지는 그대로 보인다", page.inner_text("#tbVer"), "v" + bver)
            ctx.close()

            # ── 8) 인쇄에서는 배지 숨김 ──────────────────────────────────
            STATE.update(version=jver, fail=False, delay=0)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.goto(base, wait_until="load")
            page.wait_for_timeout(800)
            page.emulate_media(media="print")
            check("8-1. 인쇄에서 툴바(배지) 숨김", page.is_visible("#tbVer"), False)
            page.emulate_media(media="screen")
            check("8-2. 화면에서는 다시 보임", page.is_visible("#tbVer"), True)
            ctx.close()

            browser.close()
    finally:
        httpd.shutdown()

    print("\n통과 %d · 실패 %d" % (len(passed), len(failed)))
    if failed:
        print("실패: " + ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
