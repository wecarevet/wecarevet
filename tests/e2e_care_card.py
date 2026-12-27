#!/usr/bin/env python3
"""care-card.html 검증 — PC(1440×900) · 모바일(390×844)

프리셋 클릭, 단계 선택, 스마트 약어 변환, 직접 편집, Canvas PNG 실제 생성(픽셀·크기),
PNG 다운로드(파일명), 이미지 클립보드 복사, 카톡 텍스트 복사, 콘솔 오류 0,
가로 넘침 0, 외부 CDN 요청 0, 개인정보(사업자번호·개인 이메일·차종) 미포함을 확인한다.
"""
import base64
import json
import os
import re
import struct
import struct as _st
import sys
import threading
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []


def check(label, cond, extra=""):
    ok = bool(cond)
    (passed if ok else failed).append(label)
    print(("PASS " if ok else "FAIL ") + label + ((" | " + str(extra)) if extra != "" else ""))


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def png_info(data: bytes):
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "PNG signature"
    w, h = struct.unpack(">II", data[16:24])
    return w, h, len(data)


def main():
    httpd, port = serve()
    url = "http://127.0.0.1:%d/care-card.html" % port
    origin = "http://127.0.0.1:%d" % port

    # ── 소스 정적 점검 ──────────────────────────────────────────────
    src = open(os.path.join(ROOT, "care-card.html"), encoding="utf-8").read()
    for token in ["841-18-01967", "jglker4", "카이엔", "cayenne", "Cayenne"]:
        check("소스에 개인정보 없음 — " + token, token not in src)
    check("외부 CDN 링크 없음 (http(s):// 없음)", not re.search(r"https?://", src.replace("http://www.w3.org", "")))
    check("공통 Pretendard 글꼴(fonts/checkup/ui.css) 사용", "fonts/checkup/ui.css" in src)
    check("my.html 에 💌 링크 있음", "care-card.html" in open(os.path.join(ROOT, "my.html"), encoding="utf-8").read())

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])

        for label, vw, vh, mobile in [("PC 1440×900", 1440, 900, False), ("모바일 390×844", 390, 844, True)]:
            print("\n══════ %s ══════" % label)
            ctx = browser.new_context(
                viewport={"width": vw, "height": vh},
                device_scale_factor=1,
                is_mobile=mobile,
                has_touch=mobile,
                accept_downloads=True,
            )
            try:
                ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
            except Exception as e:
                print("grant_permissions:", e)
            pg = ctx.new_page()
            errs, reqs = [], []
            pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
            pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
            pg.on("request", lambda r: reqs.append(r.url))

            pg.goto(url, wait_until="load")
            pg.wait_for_function("window.__careCard && window.__careCard.isLogoDone()")
            pg.wait_for_timeout(1500)

            # 기본 로드
            check("%s — 제목" % label, "카톡 진료 요약 카드" in pg.title(), pg.title())
            check("%s — 폰트 로드(Pretendard)" % label, pg.evaluate("__careCard.isFontReady()"))
            check("%s — 오늘 날짜 기본값(KST)" % label, pg.input_value("#visitDate") == pg.evaluate("__careCard.kstTodayISO()"), pg.input_value("#visitDate"))
            check("%s — 프리셋 5종 렌더" % label, pg.eval_on_selector_all("#presets .preset", "e=>e.length") == 5)
            check("%s — 상태 배지 4종" % label, pg.eval_on_selector_all(".badge", "e=>e.length") == 4)
            check("%s — 캔버스 1080×1350" % label, pg.evaluate("[card.width, card.height]") == [1080, 1350])

            # 가로 넘침 0
            ov = pg.evaluate("""() => ({sw: document.documentElement.scrollWidth, iw: innerWidth,
                bad: Array.from(document.querySelectorAll('body *')).filter(e => {
                    const r = e.getBoundingClientRect();
                    return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1);
                }).slice(0, 5).map(e => e.tagName + '.' + (e.className || e.id))})""")
            check("%s — 가로 넘침 0" % label, ov["sw"] <= ov["iw"] and not ov["bad"], ov)

            # 레이아웃 방향
            lay = pg.evaluate("""() => {
                const f = document.querySelector('.form-col').getBoundingClientRect();
                const p = document.querySelector('.preview-col').getBoundingClientRect();
                return {fTop: Math.round(f.top), fRight: Math.round(f.right), fBottom: Math.round(f.bottom),
                        pTop: Math.round(p.top), pLeft: Math.round(p.left), pW: Math.round(p.width)};
            }""")
            if mobile:
                check("%s — 상단 입력 · 하단 미리보기" % label, lay["pTop"] >= lay["fBottom"] - 1, lay)
            else:
                check("%s — 좌 입력 · 우 미리보기" % label, lay["pLeft"] >= lay["fRight"] - 1 and abs(lay["pTop"] - lay["fTop"]) < 60, lay)

            # 빈 상태 → 그려지긴 했는지(비어있지 않은 픽셀)
            blank = pg.evaluate("""() => {
                const c = document.getElementById('card'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
                let nonBg = 0; for (let i=0;i<d.length;i+=4*97) { if (d[i] > 240 && d[i+1] > 240 && d[i+2] > 240) nonBg++; }
                return nonBg;
            }""")
            check("%s — 초기 카드 렌더(흰 시트 픽셀 존재)" % label, blank > 100, blank)

            # ── 프리셋: 심장 → B2(기본) ──
            pg.fill("#ptName", "초코")
            pg.click('#presets .preset[data-key="heart"]')
            pg.wait_for_timeout(350)
            st = pg.evaluate("""() => ({
                pressed: Array.from(document.querySelectorAll('#stages .stage')).map(e => [e.textContent, e.getAttribute('aria-pressed')]),
                note: document.getElementById('note').value,
                summary: document.getElementById('summary').value,
                figs: Array.from(document.querySelectorAll('#figs .fig')).map(f => [f.querySelector('.fig-l').value, f.querySelector('.fig-v').value]),
                revisit: document.getElementById('revisit').value,
                badge: document.querySelector('.badge[aria-pressed="true"]').dataset.badge,
                pts: document.querySelectorAll('#pointChips .pchip[aria-pressed="true"]').length,
                preset: document.querySelector('#presets .preset[aria-pressed="true"]').dataset.key
            })""")
            check("%s — 심장 프리셋 → B2 기본 선택" % label, st["pressed"] == [["B1", "false"], ["B2", "true"], ["C", "false"]] and st["preset"] == "heart", st["pressed"])
            check("%s — 심장 B2 메모·요약·수치·재진·배지·포인트 채움" % label,
                  ("MMVD B2" in st["note"]) and ("이첨판막" in st["summary"]) and st["figs"][0] == ["LA/Ao", "1.7"]
                  and st["revisit"] == pg.evaluate("__careCard.addMonths(__careCard.kstTodayISO(), 3)")
                  and st["badge"] == "manage" and st["pts"] == 4, st)
            h1 = pg.evaluate("document.getElementById('card').toDataURL().length")
            check("%s — 프리셋 카드 렌더 길이" % label, h1 > 100000, h1)

            # 카톡 텍스트 복사(프리셋 상태: 포인트·재진·수치 모두 있음)
            pg.click("#btnCopyText")
            pg.wait_for_timeout(400)
            preset_clip = pg.evaluate("navigator.clipboard.readText()")
            check("%s — 텍스트 복사: 초코 보호자님 인사" % label, "초코 보호자님" in preset_clip, preset_clip[:50])
            check("%s — 텍스트 복사: 요약·수치·포인트·재진·병원" % label,
                  all(k in preset_clip for k in ["핵심 수치", "집에서 꼭 볼 포인트", "다음 재진", "위케어동물의료센터", "031-994-6346", "이첨판막"]),
                  preset_clip[:160].replace("\n", " / "))
            check("%s — 텍스트 복사: 보호자 호칭 비우면 '초코 보호자님'" % label, preset_clip.startswith("초코 보호자님,"))
            pg.fill("#guardian", "초코 언니")
            pg.wait_for_timeout(150)
            check("%s — 보호자 호칭 입력 → 인사말 반영" % label, pg.evaluate("__careCard.buildKakaoText()").startswith("초코 언니,"))
            pg.fill("#guardian", "")
            pg.wait_for_timeout(150)

            # 단계 변경 B1 → C
            pg.click('#stages .stage[data-stage="B1"]')
            pg.wait_for_timeout(250)
            b1 = pg.evaluate("[document.getElementById('summary').value, document.getElementById('revisit').value, document.querySelector('.badge[aria-pressed=\"true\"]').dataset.badge]")
            check("%s — B1 단계 전환" % label, "B1 단계" in b1[0] and b1[2] == "manage", b1)
            pg.click('#stages .stage[data-stage="C"]')
            pg.wait_for_timeout(250)
            c1 = pg.evaluate("[document.getElementById('summary').value, document.querySelector('.badge[aria-pressed=\"true\"]').dataset.badge]")
            check("%s — C 단계 전환(배지 🟠 집중 관리)" % label, "C 단계" in c1[0] and c1[1] == "focus", c1)

            # 나머지 프리셋 4종 + 신장 단계
            for key, needle in [("hcm", "HCM"), ("kidney", "IRIS"), ("imaging", "심장 초음파"), ("general", "건강검진")]:
                pg.click('#presets .preset[data-key="%s"]' % key)
                pg.wait_for_timeout(220)
                sm = pg.evaluate("document.getElementById('summary').value")
                check("%s — 프리셋 %s 채움" % (label, key), needle in sm, sm[:40])
            pg.click('#presets .preset[data-key="kidney"]')
            pg.wait_for_timeout(200)
            stages = pg.eval_on_selector_all("#stages .stage", "els=>els.map(e=>e.textContent)")
            check("%s — 신장 IRIS 4단계 칩" % label, stages == ["1기", "2기", "3기", "4기"], stages)
            pg.click('#stages .stage[data-stage="4"]')
            pg.wait_for_timeout(250)
            k4 = pg.evaluate("[document.getElementById('summary').value, document.querySelector('.badge[aria-pressed=\"true\"]').dataset.badge]")
            check("%s — IRIS 4기 → 🔴 주의 필요" % label, "4기" in k4[0] and k4[1] == "caution", k4)

            # ── 스마트 약어 변환 ──
            pg.click("#btnReset")
            pg.wait_for_timeout(200)
            pg.fill("#ptName", "초코")
            pg.fill("#note", "MMVD B2, LA/Ao 1.7, 피모벤단 유지, 3개월 뒤 재진")
            pg.click("#btnConvert")
            pg.wait_for_timeout(350)
            cv = pg.evaluate("""() => ({
                summary: document.getElementById('summary').value,
                figs: Array.from(document.querySelectorAll('#figs .fig')).map(f => [f.querySelector('.fig-l').value, f.querySelector('.fig-v').value]),
                revisit: document.getElementById('revisit').value,
                status: document.getElementById('status').textContent
            })""")
            sm = cv["summary"]
            check("%s — 약어 변환: MMVD → 이첨판막 설명" % label, "이첨판막" in sm and "MMVD" in sm)
            check("%s — 약어 변환: LA/Ao → 좌심방 비율 해설 + 수치" % label, "좌심방 크기 비율(LA/Ao)" in sm and "1.7" in sm)
            check("%s — 약어 변환: 피모벤단 해설" % label, "피모벤단" in sm and "심장 수축력" in sm)
            check("%s — 약어 변환: 3개월 뒤 재진" % label, "다음 재진은 3개월 뒤" in sm, sm)
            check("%s — 약어 변환 → 핵심 수치 자동 채움" % label, cv["figs"][0] == ["LA/Ao", "1.7"], cv["figs"])
            check("%s — 약어 변환 → 재진일 자동 계산" % label, cv["revisit"] == pg.evaluate("__careCard.addMonths(__careCard.kstTodayISO(), 3)"), cv["revisit"])
            check("%s — 변환 상태 메시지" % label, "다듬었어요" in cv["status"], cv["status"][:40])

            # 직접 편집 즉시 반영(캔버스 변경)
            before = pg.evaluate("document.getElementById('card').toDataURL()")
            pg.fill("#summary", sm + " 산책은 짧게 해 주세요.")
            pg.wait_for_timeout(250)
            after = pg.evaluate("document.getElementById('card').toDataURL()")
            check("%s — 요약 직접 편집 → 카드 즉시 반영" % label, before != after)

            # ── Canvas PNG 실제 생성 ──
            png = pg.evaluate("""() => {
                const c = document.getElementById('card');
                const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                const colors = new Set(); let dark = 0, light = 0;
                for (let i = 0; i < d.length; i += 4 * 41) {
                    colors.add((d[i] >> 3) + ',' + (d[i + 1] >> 3) + ',' + (d[i + 2] >> 3));
                    const lum = 0.3 * d[i] + 0.6 * d[i + 1] + 0.1 * d[i + 2];
                    if (lum < 90) dark++; if (lum > 220) light++;
                }
                const url = c.toDataURL('image/png');
                return {b64: url.split(',')[1], colors: colors.size, dark, light, dataUrlLen: url.length};
            }""")
            raw = base64.b64decode(png["b64"])
            w, h, size = png_info(raw)
            check("%s — Canvas PNG 유효(시그니처·1080×1350)" % label, (w, h) == (1080, 1350), (w, h))
            check("%s — PNG 용량 충분(>40KB)" % label, size > 40000, size)
            check("%s — 픽셀 다양성(색 ≥ 30종, 어두운/밝은 픽셀 모두)" % label, png["colors"] >= 30 and png["dark"] > 100 and png["light"] > 100,
                  (png["colors"], png["dark"], png["light"]))
            open(os.path.join(SHOTS, "care_card_%dx%d.png" % (vw, vh)), "wb").write(raw)

            # ── PNG 저장(다운로드) ──
            today = pg.evaluate("__careCard.kstTodayISO()").replace("-", "")
            want_name = "초코_위케어_진료요약_%s.png" % today
            with pg.expect_download() as dl_info:
                pg.click("#btnSavePng")
            dl = dl_info.value
            check("%s — PNG 저장 파일명" % label, dl.suggested_filename == want_name, dl.suggested_filename)
            tmp_path = os.path.join(SHOTS, "care_card_dl_%dx%d.png" % (vw, vh))
            dl.save_as(tmp_path)
            dl_raw = open(tmp_path, "rb").read()
            dw, dh, dsize = png_info(dl_raw)
            check("%s — 저장된 PNG 유효·동일 크기" % label, (dw, dh) == (1080, 1350) and dsize > 40000, (dw, dh, dsize))
            check("%s — 저장 PNG = 캔버스 PNG" % label, dl_raw == raw)

            # ── 이미지 복사 ──
            pg.click("#btnCopyImg")
            pg.wait_for_timeout(700)
            msg = pg.evaluate("document.getElementById('status').textContent")
            clip_types = pg.evaluate("""async () => {
                try {
                    const items = await navigator.clipboard.read();
                    const out = [];
                    for (const it of items) out.push(...it.types);
                    return out;
                } catch (e) { return ['ERR:' + e.message]; }
            }""")
            check("%s — 이미지 복사: 클립보드에 image/png" % label, "image/png" in clip_types, clip_types)
            check("%s — 이미지 복사: 상태 안내" % label, "복사" in msg and "붙여넣" in msg, msg[:70])

            # ── 나머지: 포인트 토글 · 빠른 재진 · 로컬 저장 · 초기화 ──
            pg.click('#presets .preset[data-key="heart"]')
            pg.wait_for_timeout(300)
            n_before = pg.eval_on_selector_all('#pointChips .pchip[aria-pressed="true"]', "e=>e.length")
            pg.click('#pointChips .pchip')
            pg.wait_for_timeout(150)
            n_after = pg.eval_on_selector_all('#pointChips .pchip[aria-pressed="true"]', "e=>e.length")
            check("%s — 포인트 칩 토글" % label, n_before == 4 and n_after == 3, (n_before, n_after))

            pg.click('#revisitQuick .qbtn[data-days="14"]')
            pg.wait_for_timeout(150)
            check("%s — 재진 2주 뒤 빠른 선택" % label, pg.input_value("#revisit") == pg.evaluate("__careCard.addDays(__careCard.kstTodayISO(), 14)"), pg.input_value("#revisit"))

            pg.check("#remember")
            pg.wait_for_timeout(450)
            ls = pg.evaluate("localStorage.getItem('wc_care_card_v1')")
            check("%s — '이 기기에만 저장' → localStorage 기록" % label, bool(ls) and "초코" in (ls or ""))
            pg.uncheck("#remember")
            pg.wait_for_timeout(150)
            check("%s — 해제 → localStorage 삭제" % label, pg.evaluate("localStorage.getItem('wc_care_card_v1')") is None)

            pg.click("#btnReset")
            pg.wait_for_timeout(200)
            check("%s — 입력 비우기" % label, pg.input_value("#ptName") == "" and pg.input_value("#summary") == "" and pg.input_value("#note") == "")

            # 긴 글 입력(넘침·오류 없이 축소 렌더)
            pg.fill("#ptName", "아주긴이름테스트초코맥시멈")
            pg.fill("#summary", "아주 긴 요약 문장을 넣어도 카드 안에서 글자 크기가 자동으로 조절되어 넘치지 않아야 합니다. " * 6)
            pg.fill("#customPoints", "\n".join("사용자 지정 포인트 %d번 항목입니다" % i for i in range(1, 9)))
            pg.wait_for_timeout(400)
            long_ok = pg.evaluate("""() => {
                const c = document.getElementById('card');
                const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                // 하단 여백(병원 정보 제외 시트 바깥 밴드)이 배경색인지 확인 → 시트 밖으로 글자가 넘치지 않음
                let bleed = 0;
                const y0 = 1290, y1 = 1330;
                for (let y = y0; y < y1; y += 4) for (let x = 70; x < 1010; x += 7) {
                    const i = (y * c.width + x) * 4;
                    // 병원 정보 텍스트 영역(밝은 회청색) 외의 흰색(카드 시트)이 남아 있으면 넘침
                    if (d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245) bleed++;
                }
                return {bleed, urlLen: c.toDataURL().length};
            }""")
            check("%s — 긴 글도 카드 밖 넘침 없음" % label, long_ok["bleed"] == 0, long_ok)

            pg.screenshot(path=os.path.join(SHOTS, "care_card_ui_%dx%d.png" % (vw, vh)), full_page=True)

            # 콘솔 오류 0 · 외부 요청 0
            check("%s — 콘솔·페이지 오류 0" % label, errs == [], errs[:3])
            ext = [u for u in reqs if not (u.startswith(origin) or u.startswith("data:") or u.startswith("blob:"))]
            check("%s — 외부 CDN/네트워크 요청 0" % label, not ext, ext[:3])

            ctx.close()

        browser.close()
    httpd.shutdown()

    print("\n결과: PASS %d / FAIL %d" % (len(passed), len(failed)))
    if failed:
        print("실패:", failed)
        sys.exit(1)


if __name__ == "__main__":
    main()
