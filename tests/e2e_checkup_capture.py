#!/usr/bin/env python3
"""검진서 플러스벳 인식과 검사 사진·검사 결과지 붙여넣기 회귀 검사.

실행 예시  CHROMIUM_PATH=/path/to/chromium python3 tests/e2e_checkup_capture.py
Playwright와 Chromium이 필요하다. 가상 환자만 사용하며 외부 요청을 차단한다.
"""
import os
import re
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PANEL = "#ckCapture"
CHART = '#ckChartNo[data-k="pt_chart"]'
PATIENT = '[data-k="pt_name"]'
SYNTHETIC = [
    "차트번호    012345      환자명    나비     동물종    고양이",
    "품종    코리안 숏헤어    성별    FS     체중    4.2 kg",
    "생년월일      2018-01-02   보호자명    예시인",
]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def screenshot_clipboard(page, rows):
    page.evaluate("""async rows => {
      const c = document.createElement('canvas'), ctx = c.getContext('2d');
      c.width = 650; c.height = 130;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#153344'; ctx.font = '16px "Noto Sans CJK KR", Pretendard, sans-serif';
      await document.fonts.load(ctx.font, rows.join(' '));
      rows.forEach((s, i) => ctx.fillText(s, 15, 32 + 38 * i));
      const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
    }""", rows)


def check_form(page, *, name, chart, sex, breed, age, weight):
    expect(page.locator(PANEL)).not_to_be_visible()
    expect(page.locator(PATIENT)).to_have_value(name)
    expect(page.locator(CHART)).to_have_value(chart)
    expect(page.locator('[data-k="pt_sex"]')).to_have_value(sex)
    assert page.input_value('[data-k="pt_breed"]').replace(" ", "") == breed
    assert re.fullmatch(age, page.input_value('[data-k="pt_age"]'))
    expect(page.locator('[data-k="wt"]')).to_have_value(weight)
    expect(page.locator(".capture-original img[src]")).to_have_count(0)
    expect(page.locator("#capture-ownerName")).to_have_value("")
    expect(page.locator("#photoPages .pzone")).to_have_count(1)


def check_text(page):
    page.click("#ckCaptureBtn")
    page.click("#captureTextBtn")
    page.fill("#captureText", "예시인(5533) 010-0000-0000 보리(000742) 종/품종 개/말티즈 "
                              "성별 MN 나이 6세 3개월 체중 5.25kg(체표면적 0.30)")
    page.click("#captureParse")
    expect(page.locator("#capture-chartNo")).to_have_value("000742")
    expect(page.locator(PATIENT)).to_have_value("")
    expect(page.locator(CHART)).to_have_value("")
    page.click("#captureApply")
    check_form(page, name="보리", chart="000742", sex="중성화 수컷", breed="말티즈",
               age=r"6(?:세|년)\s*3개월", weight="5.25")
    print("PASS 플러스벳 상단 텍스트 · 보호자번호 분리 · 환자명과 차트번호 · 성별과 연령 · 체중")


def check_capture(page):
    screenshot_clipboard(page, SYNTHETIC)
    page.click(PATIENT)
    page.keyboard.press("Control+v")
    expect(page.locator(".capture-review")).to_be_visible(timeout=80000)
    expect(page.locator("#capture-name")).to_have_value("나비")
    expect(page.locator("#capture-chartNo")).to_have_value("012345")
    expect(page.locator("#capture-species")).to_have_value("cat")
    expect(page.locator("#capture-sex")).to_have_value("FS")
    expect(page.locator("#capture-weight")).to_have_value("4.2")
    expect(page.locator("#capture-birth")).to_have_value("2018-01-02")
    expect(page.locator(PATIENT)).to_have_value("")
    expect(page.locator(CHART)).to_have_value("")
    page.fill("#capture-weight", "4.57")
    page.fill("#capture-ageText", "8세 5개월")
    page.click("#captureApply")
    check_form(page, name="나비", chart="012345", sex="중성화 암컷", breed="코리안숏헤어",
               age=r"8(?:세|년)\s*5개월", weight="4.57")
    print("PASS 로컬 OCR · 적용 전 보류 · 원본 대조와 정정 · 사진 미첨부")

    # 한글 OCR이 4.2 kg의 kg를 숫자 18로 잘못 읽는 배치다. 판독 결과가 갈리면 비워야 한다.
    screenshot_clipboard(page, SYNTHETIC[:2] + ["나이    8세 5개월        보호자명    예시인"])
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press("Control+v")
    expect(page.locator(".capture-review")).to_be_visible(timeout=80000)
    expect(page.locator("#capturePhoto")).to_be_visible()
    expect(page.locator("#capture-ageText")).to_have_value("8세 5개월")
    assert page.input_value("#capture-weight") in ("4.2", "")
    page.keyboard.press("Escape")
    expect(page.locator('[data-k="wt"]')).to_have_value("4.57")
    expect(page.locator(".capture-original img[src]")).to_have_count(0)
    print("PASS 빈 영역 붙여넣기 · kg 오인식 방지 · 취소 시 기존 체중 유지")


def check_other_targets(page):
    # 가상의 검사 사진. 실제 환자 정보를 첨부하지 않는다.
    screenshot_clipboard(page, ["EXAM IMAGE"])
    page.evaluate("""async () => {
      const [item] = await navigator.clipboard.read();
      const img = await item.getType('image/png');
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([img], 'exam.png', { type: 'image/png' }));
      document.querySelector('#photoPages .pzone').dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }""")
    expect(page.locator("#photoPages .pzone")).to_have_count(0)
    expect(page.locator(PANEL)).not_to_be_visible()
    page.click("#btnLabOcr")
    page.keyboard.press("Control+v")
    expect(page.locator("#labStatus")).not_to_have_text("")
    expect(page.locator(PANEL)).not_to_be_visible()
    print("PASS 기존 검사 사진 경로 및 검사 결과지 OCR 유지")


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % server.server_port
    errors = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None,
                                         args=["--no-sandbox"])
            for scenario in (check_text, check_capture):
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="ko-KR")
                page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/*", lambda route: route.continue_()
                           if route.request.url.startswith(base + "/") else route.abort())
                page.goto(base + "/checkup.html", wait_until="networkidle")
                scenario(page)
                if scenario is check_capture:
                    check_other_targets(page)
                page.close()
            browser.close()
            assert not errors, errors
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
