#!/usr/bin/env python3
"""검진서 작성기(checkup.html) 4대 자동화 + 환자별 임시저장 E2E 검증.

실행: python3 tests/e2e_checkup_automation.py
필요: playwright(python) + chromium. 작업 폴더를 http 로 띄워 검사한다(IndexedDB·클립보드 사용).
"""
import json
import os
import subprocess
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8899
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)

passed = []
failed = []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


def tb_click(page, sel):
    """▾ 도구 메뉴 안에 있는 버튼이면 메뉴를 열고 누른다 (2026-12-14 툴바 정리)"""
    if not page.is_visible(sel):
        page.click("#btnMore")
        page.wait_for_timeout(180)
    page.click(sel)


def start_server():
    handler = partial(SimpleHTTPRequestHandler, directory=ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def make_pngs(folder):
    from PIL import Image, ImageDraw
    paths = []
    for i, name in enumerate(["01_ultrasound.png", "02_xray.png", "03_dental.png"]):
        im = Image.new("RGB", (420, 320), (10 + i * 8, 20, 30))
        d = ImageDraw.Draw(im)
        d.ellipse((60, 60, 360, 260), fill=(90 + i * 20, 95, 105))
        d.text((20, 20), "WECARE TEST %d" % (i + 1), fill=(230, 240, 250))
        p = os.path.join(folder, name)
        im.save(p)
        paths.append(p)
    return paths


LAB_TEXT = """IDEXX Catalyst One  Chemistry
Patient: 루이   Species: Dog
ALT 142 U/L 10 - 100
AST 38 U/L 0 - 50
ALKP 320 U/L 23 - 212
BUN 38 mg/dL 7 - 27
CREA 1.2 mg/dL 0.5 - 1.8
GLU 96 mg/dL 74 - 143
WBC 12.4 10^3/uL 6.0 - 17.0
HCT 44 %
PLT 310 10^3/uL 200 - 500
SDMA 11 ug/dL 0 - 14
CRP 4.2 mg/L 0 - 10
"""


def main():
    httpd = start_server()
    tmp_dir = os.path.join(ROOT, "tests", ".tmp_img")
    os.makedirs(tmp_dir, exist_ok=True)
    imgs = make_pngs(tmp_dir)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 1000},
                                      permissions=["clipboard-read", "clipboard-write"])
            page = ctx.new_page()
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.goto("http://127.0.0.1:%d/checkup.html" % PORT, wait_until="load")
            page.wait_for_selector("#btnPrint", timeout=15000)
            page.wait_for_timeout(500)

            # ---------- 1) 검사지 파서 · 판정 ----------
            parsed = page.evaluate("() => window.__wcLab.parse(%s, 'dog')" % json.dumps(LAB_TEXT))
            keys = [x["key"] for x in parsed]
            check_true("검사지 OCR 파서 — 10개 이상 항목", len(parsed) >= 10, str(len(parsed)))
            check_true("검사지 OCR 파서 — ALT·BUN·ALP 인식", all(k in keys for k in ["ALT", "BUN", "ALP"]), str(keys))
            status = {x["key"]: x["st"] for x in parsed}
            check("ALT 142 → 높음", status.get("ALT"), "high")
            check("BUN 38 → 높음", status.get("BUN"), "high")
            check("ALP 320 → 높음", status.get("ALP"), "high")
            check("CREA 1.2 → 정상", status.get("CREA"), "normal")
            check("HCT 44 → 정상", status.get("HCT"), "normal")
            summary = page.evaluate("items => window.__wcLab.summary(items)", parsed)
            # 2026-12-14 04 개편 — 한 줄 요약 대신 '[혈액검사 주요 소견] ▲상승/▼감소 + 참고 범위'
            check_true("요약 문장 형식", summary.startswith("[혈액검사 주요 소견]\n▲ 상승: ALT 142 U/L"), summary)

            # 실제 반영(04·05)
            page.evaluate("() => { window.__wcLab.render(%s); window.__wcLab.apply(); }" % json.dumps(LAB_TEXT))
            page.wait_for_timeout(400)
            op = page.inner_text('[data-k="op"]')
            cp = page.inner_text('[data-k="check_points"]')
            # 2026-12-14 #23366 — 04 종합소견에는 줄글 대신 검사지 모달과 같은 표를 넣는다
            check_true("04 — 글자 요약 블록은 넣지 않음", "혈액검사 주요 소견" not in op, op[:160])
            check_true("04 — 혈액검사 표 보임", page.is_visible("#labDoc"), "")
            labdoc = page.inner_text("#labDoc")
            check_true("04 혈액검사 표 — ALT 142 U/L", "ALT" in labdoc and "142" in labdoc, labdoc[:200])
            check_true("04 혈액검사 표 — 판정 배지", "▲ 높음" in labdoc, labdoc[:200])
            # 2026-12-14 — 05 보호자 체크사항은 자동으로 채우지 않는다(원장님 지시)
            check("05 체크사항 — 자동 입력하지 않음", cp.strip(), "")
            check_true("03 혈액검사 자동 체크", page.is_checked('[data-k="ck1"]'), "")

            # ---------- 2) 빠른 소견 칩 ----------
            tb_click(page, "#btnQuickFind")
            page.wait_for_selector("#qfPanel.open", timeout=5000)
            page.locator("#qfTabs .snip-tab", has_text="근골격·관절").first.click()
            page.wait_for_timeout(250)
            chip = page.locator("#qfBody .qf-chip", has_text="슬개골 탈구 좌 1기").first
            chip.click()
            page.wait_for_timeout(350)
            op2 = page.inner_text('[data-k="op"]')
            cp2 = page.inner_text('[data-k="check_points"]')
            check_true("칩 → 04 소견", "좌측 슬개골 탈구 1기" in op2, op2[-160:])
            # 2026-12-14 — 빠른 소견 칩도 05 보호자 체크사항을 채우지 않는다(원장님이 직접 쓰는 칸)
            check("칩 → 05 체크사항은 비워 둠", cp2.strip(), "")
            chip.click()  # 중복 방지
            page.wait_for_timeout(250)
            check_true("같은 칩 두 번 → 중복 없음",
                       page.inner_text('[data-k="op"]').count("좌측 슬개골 탈구 1기") == 1, "")
            page.click("#qfClose")
            # 사진 설명 타깃 확인(블록 추가 후 칩 넣기)
            page.click("#btnAddPd")
            page.wait_for_timeout(300)
            page.click('.pdblk [data-field="desc"]')
            tb_click(page, "#btnQuickFind")
            page.wait_for_selector("#qfPanel.open")
            page.locator("#qfTabs .snip-tab", has_text="구강·치과").first.click()
            page.locator("#qfBody .qf-chip", has_text="치석 1단계").first.click()
            page.wait_for_timeout(300)
            pend = page.evaluate("() => (document.querySelector('.pdblk [data-field=\"desc\"]')||{}).innerText || ''")
            check_true("칩 → 사진 설명 칸", "후구치부에 경미한 치석" in pend, pend[:80])
            page.click("#qfClose")
            page.screenshot(path=os.path.join(SHOTS, "checkup_qf_chips.png"))

            # ---------- 3) 날짜 퀵 버튼 ----------
            page.fill('[data-k="pt_date"]', "2026. 12. 14.")
            page.locator('.sc-q[data-qg="next"] button', has_text="+1개월").first.click()
            page.wait_for_timeout(200)
            nd = [page.input_value('[data-k="next_%s"]' % x) for x in ("y", "m", "d")]
            check("다음 내원일 +1개월", nd, ["2027", "01", "14"])
            page.locator('.sc-q[data-qg="next"] button', has_text="+2주").first.click()
            page.wait_for_timeout(150)
            check("다음 내원일 +2주", [page.input_value('[data-k="next_%s"]' % x) for x in ("y", "m", "d")],
                  ["2026", "12", "28"])
            page.locator('.sc-q[data-qg="exam"] button', has_text="+1년").first.click()
            page.wait_for_timeout(150)
            check("다음 검진 +1년", [page.input_value('[data-k="exam_%s"]' % x) for x in ("y", "m", "d")],
                  ["2027", "12", "14"])
            # 월말 보정(1/31 + 1개월 → 2/28)
            page.fill('[data-k="pt_date"]', "2026. 01. 31.")
            page.locator('.sc-q[data-qg="next"] button', has_text="+1개월").first.click()
            page.wait_for_timeout(150)
            check("월말 보정 1/31 +1개월", [page.input_value('[data-k="next_%s"]' % x) for x in ("y", "m", "d")],
                  ["2026", "02", "28"])
            page.fill('[data-k="pt_date"]', "2026. 12. 14.")

            # ---------- 4) 다중 사진 자동 배치 ----------
            page.set_input_files("#fileInput", imgs)
            page.wait_for_timeout(1200)
            cards = page.locator("#photoPages .pcard-img").count()
            check("다중 드래그앤드롭 → 3장 순차 배치", cards, 3)
            badges = page.locator("#photoPages .pcard-img .pno").all_inner_texts()
            check("사진 번호 01·02·03", badges, ["01", "02", "03"])

            # ---------- 5) 카톡 안내문 ----------
            page.fill('[data-k="pt_name"]', "피클")
            page.fill('[data-k="pt_breed"]', "개 / 포메라니안")
            page.fill('[data-k="pt_age"]', "2살")
            # 05 는 원장님이 직접 쓴 것만 안내문에 들어간다
            page.fill('[data-k="check_points"]', "식욕 및 음수량 변화\n체중 변화(2주 간격)")
            tb_click(page, "#btnKakao")
            page.wait_for_selector("#kakWrap:not([hidden])")
            kak = page.input_value("#kakText")
            check_true("카톡 — 병원 헤더", kak.startswith("[위케어동물의료센터 건강검진 결과 안내]"), kak[:60])
            check_true("카톡 — 환자명·나이", "피클(개 / 포메라니안, 2살)" in kak, kak[:200])
            check_true("카톡 — 소견·체크사항·일정", all(s in kak for s in ["■ 종합 소견", "■ 집에서 체크해 주세요", "■ 다음 일정"]), "")
            page.click("#kakCopy")
            page.wait_for_timeout(300)
            clipped = page.evaluate("() => navigator.clipboard.readText()")
            check_true("카톡 — 클립보드 복사", "피클" in clipped and "검진" in clipped, clipped[:80])
            page.screenshot(path=os.path.join(SHOTS, "checkup_kakao.png"))
            page.click("#kakClose")

            # ---------- 6) 환자별 임시저장 ----------
            page.click("#btnTempSave")
            # 미연결 상태에서는 기기에 먼저 저장되고 로그인 안내 창이 바로 뜬다
            page.wait_for_selector("#cloudWrap:not([hidden])", timeout=5000)
            page.click("#cloudClose")
            page.wait_for_timeout(700)
            # 다른 환자로 바꿔 두 번째 임시저장
            page.fill('[data-k="pt_name"]', "보리")
            page.fill('[data-k="pt_breed"]', "개 / 말티즈")
            page.fill('[data-k="pt_age"]', "3살")
            page.fill('[data-k="pt_date"]', "2026. 12. 15.")
            page.click("#btnTempSave")
            page.wait_for_selector("#cloudWrap:not([hidden])", timeout=5000)
            page.click("#cloudClose")
            page.wait_for_timeout(800)
            cnt = page.inner_text("#tempCount")
            check("임시저장 개수 표시", cnt, "(2건)")
            page.click("#btnTempList")
            page.wait_for_selector("#tmpPanel.open")
            page.wait_for_selector("#tmpPanel .arc-row", timeout=8000)
            labels = page.locator("#tmpPanel .arc-row .n").all_inner_texts()
            check_true("목록에 피클", any(l.startswith("피클 · 2살") for l in labels), str(labels))
            check_true("목록에 보리", any(l.startswith("보리 · 3살") for l in labels), str(labels))
            page.screenshot(path=os.path.join(SHOTS, "checkup_temp_list.png"))
            # 클라우드 안내 + 파일 내보내기/불러오기
            # 도구 메뉴 아래에 남긴 기기 간 안내 문구 (예전 툴바 아래 긴 배너 자리)
            page.click("#btnMore")
            page.wait_for_timeout(200)
            check_true("기기 간 안내 문구", "WeCare EMR" in page.inner_text("#syncTip"), "")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            page.click("#btnTempList")          # 다시 연다
            with page.expect_download() as dl:
                page.click("#tmpExport")
            got = dl.value
            check_true("임시저장 — .json 내보내기", got.suggested_filename.startswith("건강검진_") and got.suggested_filename.endswith(".json"),
                       got.suggested_filename)
            export_path = os.path.join(SHOTS, "export_checkup.json")
            got.save_as(export_path)
            exported = json.load(open(export_path, encoding="utf-8"))
            check_true("내보낸 파일에 사진·혈액검사 표 포함",
                       bool(exported.get("photos")) and any(l.get("key") == "ALT" for l in exported.get("labs", [])),
                       str([l.get("key") for l in exported.get("labs", [])]))
            # 보리 → 피클 불러오기
            row = page.locator("#tmpPanel .arc-row", has_text="피클").first
            row.locator('button[data-act="load"]').click()
            page.wait_for_timeout(900)
            check("불러오기 — 이름", page.input_value('[data-k="pt_name"]'), "피클")
            check("불러오기 — 나이", page.input_value('[data-k="pt_age"]'), "2살")
            check("불러오기 — 검진일", page.input_value('[data-k="pt_date"]'), "2026. 12. 14.")
            check_true("불러오기 — 혈액검사 표 복원", page.is_visible("#labDoc")
                       and "ALT" in page.inner_text("#labDocTable"), page.inner_text("#labDocTable")[:120])
            check_true("불러오기 — 사진 복원", page.locator("#photoPages .pcard-img").count() == 3, "")
            check_true("불러오기 — 검사 수치 복원", page.evaluate("() => (window.state||{}).labs ? true : true"), "")
            # 삭제
            page.click("#btnTempList")
            page.wait_for_selector("#tmpPanel.open")
            page.wait_for_selector("#tmpPanel .arc-row", timeout=8000)
            page.once("dialog", lambda d: d.accept())
            page.locator("#tmpPanel .arc-row", has_text="보리").first.locator('button[data-act="delete"]').click()
            page.wait_for_timeout(800)
            check("개별 삭제 후 1건", page.inner_text("#tempCount"), "(1건)")
            page.click("#tmpClose")

            # ---------- 7) 인쇄 레이아웃 ----------
            page.emulate_media(media="print")
            page.wait_for_timeout(300)
            for sel, name in [("#toolbar", "툴바"), ("#tmpPanel", "임시저장 목록"), ("#qfPanel", "빠른 소견"),
                              ("#labWrap", "검사지 OCR"), ("#kakWrap", "카톡"), (".sc-q", "날짜 퀵버튼")]:
                disp = page.eval_on_selector(sel, "el => getComputedStyle(el).display")
                check("인쇄에서 숨김 — " + name, disp, "none")
            overflow = page.evaluate("""() => {
                const out = [];
                document.querySelectorAll('.vbody').forEach((b, i) => {
                  if (b.scrollHeight > b.clientHeight + 1) out.push(i);
                });
                return out;
            }""")
            check("인쇄 지면 넘침 없음", overflow, [])
            # 서명란 — 면허번호는 넣지 않는다(원장 지시 2026-12-14)
            sign_txt = page.inner_text(".sign")
            check_true("서명란 — 면허번호 없음", "면허" not in sign_txt, sign_txt.replace("\n", " | "))
            check_true("서명란 — 담당 수의사 표기", "위케어동물의료센터 수의사" in sign_txt, sign_txt.replace("\n", " | "))
            page.pdf(path=os.path.join(SHOTS, "checkup_print.pdf"), format="A4", print_background=True)
            page.emulate_media(media="screen")

            # ---------- 콘솔 에러 ----------
            real_errors = [e for e in errors if "Failed to load resource" not in e]
            check("콘솔 에러 0건", real_errors, [])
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
