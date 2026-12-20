#!/usr/bin/env python3
"""검진서 작성기(checkup.html) — 사진 칸(PDF → 내장 사진 낱개 추출) E2E 검증.

실행: python3 tests/e2e_checkup_photo_pdf.py
필요: playwright(python) + chromium, pymupdf(fitz), Pillow, tests/assets/*.pdf (없으면 make_photo_pdfs.py 로 만든다)

검사 항목
 1) 사진 파일 선택 칸(#fileInput·#fileInput2)이 PDF를 받는다 (accept), 빈 칸 안내에 PDF 안내
 2) 1쪽에 사진 3장(서로 다른 크기) + 작은 로고(60x60) · 구분선(400x32) · 점그림(96x96) 이 든 PDF
    → 쪽 전체 1장이 아니라 개별 사진 3장만(작은 그림 제외) 크기·순서 그대로 사진 카드 3장에 들어간다
    · 처리 중 'PDF 사진 꺼내는 중…' 안내, 완료 안내 'PDF에서 개별 사진 3장을 꺼내'
 3) 인쇄(PDF) 출력에도 꺼낸 사진 3장이 그대로 들어간다
 4) 일반 사진(.png) 업로드 호환
 5) 04 종합소견 '사진·설명' 블록(#fileInput2) — 개별 사진 3장(최대 변 1100px 로 줄여서)
 6) 끌어다 놓기(drop)로 PDF를 넣어도 개별 사진으로 꺼내진다
 7) 3쪽 PDF(쪽마다 사진 1장) → 사진 3장 (쪽마다 다른 그림)
 8) 같은 사진이 두 쪽에 되풀이되는 PDF → 겹치는 사진은 한 번만 (3장 + '겹치는 사진 1장은 한 번만')
 9) 글자·도형만 있는 쪽은 쪽 전체를 그림으로 폴백 (1쪽 폴백 + 1쪽 개별 사진)
10) 34쪽 PDF(쪽마다 다른 그림) → 최대 30쪽(사진 30장)까지 넣고 ‘4쪽은 생략’ 안내
11) 콘솔 오류 없음
"""
import base64
import json
import os
import subprocess
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import fitz
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8896
SHOTS = os.path.join(ROOT, "tests", "shots")
ASSETS = os.path.join(ROOT, "tests", "assets")
PHOTO_PDF = os.path.join(ASSETS, "checkup_photos.pdf")
MANY_PDF = os.path.join(ASSETS, "checkup_photos_many.pdf")
MULTI_PDF = os.path.join(ASSETS, "checkup_photos_multi.pdf")
DUP_PDF = os.path.join(ASSETS, "checkup_photos_dup.pdf")
MIXED_PDF = os.path.join(ASSETS, "checkup_photos_mixed.pdf")
SAMPLE_PNG = os.path.join(ASSETS, "photo_sample.png")
ALL_ASSETS = (PHOTO_PDF, MANY_PDF, MULTI_PDF, DUP_PDF, MIXED_PDF, SAMPLE_PNG)
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + " → " + json.dumps(got, ensure_ascii=False)
          + ("" if ok else " (want " + json.dumps(want, ensure_ascii=False) + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + detail + "]") if detail and not cond else ""), bool(cond), True)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    handler = partial(QuietHandler, directory=ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def ensure_assets():
    if all(os.path.exists(p) for p in ALL_ASSETS):
        return True
    return subprocess.call([sys.executable, os.path.join(ASSETS, "make_photo_pdfs.py")]) == 0


def photo_imgs(page, scope="#photoPages"):
    return page.evaluate(
        """(scope) => Array.from(document.querySelectorAll(scope + ' img')).map(im => ({
            src: im.getAttribute('src') || '',
            len: (im.getAttribute('src') || '').length,
            w: im.naturalWidth, h: im.naturalHeight,
            visible: !!(im.offsetWidth || im.offsetHeight)
        }))""", scope)


def wait_count(page, selector, n, timeout=90000):
    end = time.time() + timeout / 1000.0
    last = 0
    while time.time() < end:
        last = page.locator(selector).count()
        if last >= n:
            return last
        page.wait_for_timeout(120)
    return last


def toast_text(page):
    return page.evaluate("() => (document.querySelector('#toast') || {}).textContent || ''")


def saved_state(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem('wecare-checkup-editor-v1') || 'null')")


def dims(imgs):
    return [[i["w"], i["h"]] for i in imgs]


def reload_clean(page, base):
    page.goto(base, wait_until="load")
    page.wait_for_selector("#btnAddPhoto", timeout=20000)
    page.evaluate("() => { try{ localStorage.clear(); }catch(e){} }")
    page.reload(wait_until="load")
    page.wait_for_selector("#btnAddPhoto", timeout=20000)
    page.evaluate("() => { try{ localStorage.clear(); }catch(e){} }")


def main():
    if not ensure_assets():
        print("테스트 자산을 만들지 못했습니다")
        return 1
    httpd = start_server()
    base = "http://127.0.0.1:%d/checkup.html" % PORT
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--no-sandbox"])
            errors = []
            ctx = browser.new_context(viewport={"width": 1440, "height": 950})
            page = ctx.new_page()
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            reload_clean(page, base)

            # ---------- 1) 파일 선택 칸 — PDF 허용 ----------
            check("#fileInput accept PDF", page.get_attribute("#fileInput", "accept"), "image/*,.pdf,application/pdf")
            check("#fileInput2 accept PDF", page.get_attribute("#fileInput2", "accept"), "image/*,.pdf,application/pdf")
            zone = page.inner_text("#photoPages .pzone")
            check_true("빈 사진 칸 안내에 PDF 안내", "PDF" in zone and "낱개" in zone, zone)

            # ---------- 2) 한 쪽에 사진 3장 + 작은 로고·구분선·점그림 → 개별 사진 3장만 ----------
            page.set_input_files("#fileInput", MULTI_PDF)
            toast0 = toast_text(page)
            check_true("처리 중 안내 — PDF 사진 꺼내는 중", "PDF 사진 꺼내는 중" in toast0, toast0)
            n = wait_count(page, "#photoPages .pcard-img img", 3, 90000)
            page.wait_for_timeout(200)
            check("1쪽 PDF(사진 3장) → 사진 카드 3장 (쪽 전체 1장 아님)", n, 3)
            imgs = photo_imgs(page)
            check("개별 사진 3장 크기·순서 (1200x900 → 1000x750 → 800x600)",
                  dims(imgs), [[1200, 900], [1000, 750], [800, 600]])
            check_true("개별 사진 3장 모두 JPEG dataURL",
                       len(imgs) == 3 and all(i["src"].startswith("data:image/jpeg;base64,") for i in imgs),
                       str([i["src"][:30] for i in imgs]))
            check_true("개별 사진 3장 모두 화면에 보임", all(i["visible"] and i["w"] > 0 for i in imgs),
                       str([(i["w"], i["h"], i["visible"]) for i in imgs]))
            check_true("작은 로고·구분선·점그림은 빠짐 (3장 모두 다른 그림)",
                       len(set(i["src"] for i in imgs)) == 3, str([i["len"] for i in imgs]))
            check_true("사진 용량 적정 (각 10KB~1.2MB)",
                       all(10000 < i["len"] < 1600000 for i in imgs), str([i["len"] for i in imgs]))
            st = saved_state(page)
            check("자동저장 — 사진 3장", len((st or {}).get("photos", [])), 3)
            check_true("자동저장 — data:image 사진 형식",
                       all(str(ph.get("src", "")).startswith("data:image/jpeg;") for ph in (st or {}).get("photos", [])),
                       str([str(ph.get("src", ""))[:30] for ph in (st or {}).get("photos", [])]))
            toast1 = toast_text(page)
            check_true("완료 안내 — PDF에서 개별 사진 3장을 꺼내", "PDF에서 개별 사진 3장을 꺼내" in toast1, toast1)
            check_true("완료 안내 — PDF 1개 → 3장", "PDF 1개 → 3장" in toast1, toast1)
            page.screenshot(path=os.path.join(SHOTS, "checkup_photo_pdf_photos.png"), full_page=False)

            # ---------- 3) 인쇄(PDF)에도 사진 3장 ----------
            page.emulate_media(media="print")
            pdf_bytes = page.pdf(format="A4", print_background=True)
            page.emulate_media(media="screen")
            tmp_pdf = os.path.join(SHOTS, "checkup_photo_pdf_print.pdf")
            with open(tmp_pdf, "wb") as f:
                f.write(pdf_bytes)
            doc = fitz.open(tmp_pdf)
            embedded = sum(len(pg.get_images(full=True)) for pg in doc)
            doc.close()
            check_true("인쇄 PDF — 사진 3장 포함", embedded >= 3, str(embedded))

            # ---------- 4) 일반 사진 호환 ----------
            page.set_input_files("#fileInput", SAMPLE_PNG)
            n2 = wait_count(page, "#photoPages .pcard-img img", 4, 30000)
            check("일반 PNG → 사진 4장", n2, 4)
            imgs2 = photo_imgs(page)
            last = imgs2[-1] if imgs2 else {}
            check_true("일반 PNG — JPEG 변환·표시", last.get("src", "").startswith("data:image/jpeg;") and last.get("w", 0) == 400,
                       str((last.get("src", "")[:30], last.get("w"), last.get("h"))))

            # ---------- 5) 사진·설명 블록 (#fileInput2) ----------
            page.click("#btnAddPd")
            page.wait_for_selector(".pdblk", timeout=5000)
            page.click('.pdblk [data-act="addimg"]')
            page.set_input_files("#fileInput2", MULTI_PDF)
            toast_pd = toast_text(page)
            check_true("블록 처리 중 안내 — PDF 사진 꺼내는 중", "PDF 사진 꺼내는 중" in toast_pd or "쪽)" in toast_pd, toast_pd)
            n3 = wait_count(page, ".pdblk .pdshot img", 3, 90000)
            page.wait_for_timeout(200)
            check("블록 — 1쪽 PDF(사진 3장) → 사진 3장", n3, 3)
            pimgs = photo_imgs(page, ".pdblk")
            check_true("블록 사진 3장 JPEG dataURL·표시",
                       len(pimgs) == 3 and all(i["src"].startswith("data:image/jpeg;") and i["w"] > 0 for i in pimgs),
                       str([(i["src"][:24], i["w"], i["h"]) for i in pimgs]))
            check("블록 사진 크기 — 최대 변 1100px 로 줄여서",
                  dims(pimgs), [[1100, 825], [1000, 750], [800, 600]])
            st2 = saved_state(page)
            pd0 = ((st2 or {}).get("pd") or [{}])[0]
            check("자동저장 — 블록 사진 3장", len(pd0.get("photos", [])), 3)
            toast_pd2 = toast_text(page)
            check_true("블록 완료 안내 — PDF에서 개별 사진 3장을 꺼내 넣었습니다",
                       "PDF에서 개별 사진 3장을 꺼내 넣었습니다" in toast_pd2, toast_pd2)
            # 블록에도 일반 사진 호환
            page.click('.pdblk [data-act="addimg"]')
            page.set_input_files("#fileInput2", SAMPLE_PNG)
            n4 = wait_count(page, ".pdblk .pdshot img", 4, 30000)
            check("블록 — 일반 PNG 추가 → 4장", n4, 4)
            page.screenshot(path=os.path.join(SHOTS, "checkup_photo_pdf_block.png"), full_page=False)

            # ---------- 6) 3쪽 PDF — 쪽마다 사진 1장 → 3장 ----------
            reload_clean(page, base)
            page.set_input_files("#fileInput", PHOTO_PDF)
            n5 = wait_count(page, "#photoPages .pcard-img img", 3, 90000)
            page.wait_for_timeout(200)
            check("3쪽 PDF(쪽마다 사진 1장) → 사진 3장", n5, 3)
            imgs5 = photo_imgs(page)
            check("3쪽 PDF — 크기 1200x900 (쪽 전체 그리기 아님)",
                  dims(imgs5), [[1200, 900], [1200, 900], [1200, 900]])
            check_true("3쪽 PDF — 쪽마다 다른 그림", len(set(i["src"] for i in imgs5)) == 3, str([i["len"] for i in imgs5]))
            toast5 = toast_text(page)
            check_true("3쪽 PDF 완료 안내 — 개별 사진 3장", "PDF에서 개별 사진 3장을 꺼내" in toast5, toast5)

            # ---------- 7) 같은 사진이 되풀이되는 PDF → 중복 제거 ----------
            reload_clean(page, base)
            page.set_input_files("#fileInput", DUP_PDF)
            n6 = wait_count(page, "#photoPages .pcard-img img", 3, 90000)
            page.wait_for_timeout(200)
            check("되풀이 사진 PDF → 사진 3장 (겹치는 귀 사진 1장 제외)", n6, 3)
            imgs6 = photo_imgs(page)
            check("되풀이 사진 PDF — 크기 1200x900 (로고 60x60 제외)",
                  dims(imgs6), [[1200, 900], [1200, 900], [1200, 900]])
            check_true("되풀이 사진 PDF — 모두 다른 그림", len(set(i["src"] for i in imgs6)) == 3, str([i["len"] for i in imgs6]))
            toast6 = toast_text(page)
            check_true("중복 안내 — 겹치는 사진 1장은 한 번만", "겹치는 사진 1장은 한 번만" in toast6, toast6)

            # ---------- 8) 글자·도형만 있는 쪽은 쪽 전체로 폴백 ----------
            reload_clean(page, base)
            page.set_input_files("#fileInput", MIXED_PDF)
            n7 = wait_count(page, "#photoPages .pcard-img img", 2, 90000)
            page.wait_for_timeout(200)
            check("글자·도형 쪽 + 사진 쪽 → 사진 2장", n7, 2)
            imgs7 = photo_imgs(page)
            check("1쪽은 쪽 전체 그리기(848x1200), 2쪽은 개별 사진(1200x900)",
                  dims(imgs7), [[848, 1200], [1200, 900]])
            toast7 = toast_text(page)
            check_true("폴백 안내 — 그림 없는 1쪽은 쪽 전체로", "그림 없는 1쪽은 쪽 전체로" in toast7, toast7)
            check_true("폴백 안내 — 개별 사진 1장", "PDF에서 개별 사진 1장을 꺼내" in toast7, toast7)

            # ---------- 9) 34쪽 PDF — 30쪽(사진 30장)까지 + 생략 안내 ----------
            reload_clean(page, base)
            page.set_input_files("#fileInput", MANY_PDF)
            n8 = wait_count(page, "#photoPages .pcard-img img", 30, 180000)
            page.wait_for_timeout(300)
            check("34쪽 PDF → 30장까지만", n8, 30)
            toast_many = toast_text(page)
            check_true("생략 안내 — 4쪽은 생략", "4쪽은 생략" in toast_many, toast_many)
            check_true("34쪽 PDF — 개별 사진 30장", "PDF에서 개별 사진 30장을 꺼내" in toast_many, toast_many)
            cnt_toast = page.evaluate("() => document.querySelectorAll('#photoPages .pcard-img').length")
            check("생략 뒤 카드 수 그대로 30장", cnt_toast, 30)
            imgs8 = photo_imgs(page)
            check_true("34쪽 PDF — 30장 모두 다른 그림", len(set(i["src"] for i in imgs8)) == 30,
                       str(len(set(i["src"] for i in imgs8))))
            st8 = saved_state(page)
            check("34쪽 PDF — 자동저장 사진 30장", len((st8 or {}).get("photos", [])), 30)
            ctx.close()

            # ---------- 10) 끌어다 놓기(drop)로 PDF ----------
            ctx2 = browser.new_context(viewport={"width": 1440, "height": 950})
            page2 = ctx2.new_page()
            page2.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page2.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            reload_clean(page2, base)
            b64 = base64.b64encode(open(MULTI_PDF, "rb").read()).decode()
            page2.evaluate("""(b64) => {
                const bin = atob(b64);
                const arr = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                const file = new File([arr], 'drop_photos.pdf', { type: 'application/pdf' });
                const dt = new DataTransfer();
                dt.items.add(file);
                window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
            }""", b64)
            n9 = wait_count(page2, "#photoPages .pcard-img img", 3, 90000)
            page2.wait_for_timeout(200)
            check("끌어다 놓기 PDF → 개별 사진 3장", n9, 3)
            drop_imgs = photo_imgs(page2)
            check("끌어다 놓기 — 개별 사진 크기 그대로",
                  dims(drop_imgs), [[1200, 900], [1000, 750], [800, 600]])
            check_true("끌어다 놓기 — JPEG dataURL 표시",
                       len(drop_imgs) == 3 and all(i["src"].startswith("data:image/jpeg;") and i["w"] > 0 for i in drop_imgs),
                       str([(i["src"][:24], i["w"]) for i in drop_imgs]))
            ctx2.close()

            errs = [e for e in errors if "favicon" not in e.lower()]
            check("콘솔 오류 없음", errs, [])
            browser.close()
    finally:
        httpd.shutdown()

    print("\nSUMMARY: %d pass / %d fail" % (len(passed), len(failed)))
    if failed:
        print("FAILED: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
