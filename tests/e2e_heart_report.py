"""위케어 심장 보고서 작성기 — Playwright E2E 검증.

실행: python3 tests/e2e_heart_report.py
 - 로컬 http 서버로 work/wc 를 띄우고 staff.html → heart-report.html 흐름을 검증한다.
 - 실제 환자 정보 없이 합성 초음파 화면(검은 배경 + 노란 글씨)을 /tmp 에 만들어 OCR 자동 입력을 시험한다.
 - 스크린샷: HR_SHOT_DIR (기본 /workspace/browser/heart-report-standalone)
 - 이 환경에서 chromium 라이브러리가 부족하면 LD_LIBRARY_PATH 를 붙인다(README 참고).
"""
import base64
import os
import re
import sys
import json
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOT_DIR = Path(os.environ.get('HR_SHOT_DIR', '/workspace/browser/heart-report-standalone'))
CHROMIUM = os.environ.get(
    'CHROMIUM_PATH',
    '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
)
PORT = int(os.environ.get('HR_PORT', '8935'))
BASE = f'http://127.0.0.1:{PORT}'

checks = 0
failures = []


def check(label, cond, extra=''):
    global checks
    checks += 1
    if not cond:
        failures.append(label + ((' — ' + str(extra)[:300]) if extra else ''))
        print('  FAIL', label, str(extra)[:200])


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def make_synth_echo(path: Path):
    """합성 초음파 화면 — 실제 환자 영상이 아니다 (검은 배경 + 노란 모노스페이스 오버레이)."""
    W, H = 960, 720
    img = Image.new('RGB', (W, H), (8, 8, 10))
    d = ImageDraw.Draw(img)
    f_small = ImageFont.truetype('/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf', 15)
    f_ov = ImageFont.truetype('/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf', 18)
    # 오른쪽 위 장비 표시·스캔 날짜
    d.text((W - 210, 30), 'WECARE AMC', font=f_small, fill=(210, 210, 210))
    d.text((W - 210, 50), '26/11/08', font=f_small, fill=(228, 228, 228))
    d.text((W - 210, 70), '10:32:47 AM', font=f_small, fill=(210, 210, 210))
    d.text((W - 210, 90), 'VET ECHO', font=f_small, fill=(210, 210, 210))
    # 왼쪽 위 노란 오버레이
    YEL = (255, 232, 60)
    d.text((40, 90), '1 AO=11.20 mm', font=f_ov, fill=YEL)
    d.text((40, 114), '2 LA=15.68 mm', font=f_ov, fill=YEL)
    d.text((40, 138), 'LA/AO=1.40', font=f_ov, fill=YEL)
    img.save(path)


def make_synth_wall(path: Path):
    """합성 고양이 심근 두께 화면 — "1 D=7.42 mm" 등 노란 글씨 (실제 환자 영상이 아니다)."""
    W, H = 960, 720
    img = Image.new('RGB', (W, H), (8, 8, 10))
    d = ImageDraw.Draw(img)
    f_ov = ImageFont.truetype('/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf', 18)
    YEL = (255, 232, 60)
    d.text((40, 90), '1 D=7.42 mm', font=f_ov, fill=YEL)
    d.text((40, 114), '2 D=5.81 mm', font=f_ov, fill=YEL)
    d.text((40, 138), '3 D=8.36 mm', font=f_ov, fill=YEL)
    img.save(path)


DEVICE_API = 'https://wecare-intelligence.vercel.app/api/auth/heart-device'


def mock_device(route):
    """심장보고서 전용 기기 승인 API — 시험에서는 승인되지 않은 기기로 가짜 응답한다(외부로 나가지 않게)."""
    if route.request.method == 'OPTIONS':
        return route.fulfill(status=204, headers={'access-control-allow-origin': '*',
                                                  'access-control-allow-headers': 'authorization,content-type',
                                                  'access-control-allow-methods': 'POST,OPTIONS'}, body='')
    return route.fulfill(status=200, content_type='application/json',
                         headers={'access-control-allow-origin': '*'}, body='[{"ok":false}]')


class Watch:
    """콘솔 오류 · 실패 요청 · 외부(비-로컬) 요청 감시"""
    def __init__(self, page):
        self.errors = []
        self.failed = []
        self.external = []
        page.on('console', lambda m: self.errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: self.errors.append('pageerror: ' + str(e)))
        page.on('requestfailed', lambda r: self.failed.append(r.url + ' ' + str(r.failure)))
        # 임시저장 때 로그인/연동 창을 띄우면 기기 승인 코드를 만들고 상태를 묻는다 — 가짜 응답으로 막는다.
        page.route('https://wecare-intelligence.vercel.app/**', mock_device)
        page.on('request', lambda r: self.external.append(r.url) if not r.url.startswith(BASE) and not r.url.startswith('data:') and not r.url.startswith('blob:') and not r.url.startswith(DEVICE_API) else None)

    def clean(self, label, external=True):
        check(f'{label}: 콘솔 오류 0', not self.errors, self.errors[:3])
        check(f'{label}: 실패 요청 0', not self.failed, self.failed[:3])
        if external:
            check(f'{label}: 외부 요청 0', not self.external, self.external[:3])


def frame_of(page):
    return page.frame_locator('#preview')


def second_exam(frame, key):
    """두 회차 비교표에서 지난번과 차이 열을 제외하고 두 번째 검사값을 읽는다."""
    return frame.locator(f'[data-testid=heart-comparison] tr[data-row="{key}"] td').nth(1).inner_text().strip()


def overflow(page):
    return page.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')


def wait_settle(page, ms=260):
    page.wait_for_timeout(ms)


def close_cloud_login(page):
    """미연결 상태에서 임시저장하면 기기에 먼저 저장된 뒤 바로 뜨는 병원 연동 로그인 창을 닫는다."""
    if page.locator('#cloudDialog[open]').count():
        page.click('#cloudDialog [data-close]')


def check_followup(browser):
    print('11) 미입력 항목 숨김 · HTML 저장과 재진 기록')
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    today = page.input_value('[data-field=date]')
    page.fill('#pName', '가상 환자')
    page.fill('#pChart', '0001199')
    page.fill('#pAgeText', '9세')
    page.fill('[data-field=date]', '2024-03-15')
    page.select_option('[data-field=stageOverride]', 'B2')
    page.fill('[data-field=note]', '원내 전용 메모')
    page.fill('[data-field=meds]', '이전 처방')
    fr = frame_of(page)

    def export_html():
        with page.expect_download() as dl:
            page.click('#btnSaveHtml')
        page.wait_for_function("!document.querySelector('#btnTempSave').disabled")
        return dl.value.path().read_text(encoding='utf-8')

    page.uncheck('#keepHistory')
    html = export_html()
    body = fr.locator('body').inner_text()
    check('병기만 입력 시 계측 카드·참고표 없음', not fr.locator('.metrics, .trend, .crit, .mine-tbl').count())
    check('미입력 계측·임의 정상 판정 없음', not any(k in body for k in ('LA/Ao', 'LVIDDn', 'MINE', 'VHS', '미입력', '미측정', '정상(유의한 역류 없음)')), body[:600])
    check('HTML에서 비어 있는 LA·Ao 및 원내 정보 제외', not any(k in html for k in ('data-row="la"', 'data-row="ao"', 'LA/Ao', '0001199', '원내 전용 메모')))
    check('재진 보관 해제 시 자동 보관 안 함', page.inner_text('#tempCount') == '0')
    check('B2 자동 재진일 없음', not page.input_value('#manualNextDue') and '권장일' not in html and '다음 재진일' not in html)
    check('B2 안내 간격은 편집할 수 있는 멘트에만 표시', page.evaluate("window.__hrApp.getModel().meta.months + '개월 뒤'") in page.input_value('#guideText'))
    page.click('#toggleDueDate')
    wait_settle(page, 200)
    check('날짜 입력 열기', page.locator('#dueDateRow').is_visible())
    page.fill('#manualNextDue', '2024-05-07')
    wait_settle(page)
    check('직접 지정한 날짜만 반영', '2024.05.07' in fr.locator('[data-testid=heart-next-due]').inner_text()
          and '개월' not in page.input_value('#guideText'))
    page.click('#clearDue')
    wait_settle(page)
    check('재진일 삭제 유지', not fr.locator('[data-testid=heart-next-due]').count() and not page.input_value('#manualNextDue')
          and page.locator('#dueDateRow').is_hidden())
    page.fill('[data-field=la]', '23')
    wait_settle(page)
    check('LA 단독 입력 시 Ao와 비율 생략', fr.locator('tr[data-row=la]').count() == 1 and not fr.locator('tr[data-row=ao],tr[data-row=laAo]').count() and 'LA/Ao' not in fr.locator('body').inner_text())
    page.fill('[data-field=ao]', '10')
    page.fill('[data-field=weight]', '6.4')
    page.fill('[data-field=lvidd]', '27')
    page.fill('[data-field=vhs]', '11')
    wait_settle(page)
    check('LA·Ao 입력하면 비율 복원', '2.30' in fr.locator('.metrics').inner_text())
    page.fill('#guideText', '직전 검사 전용 안내')
    # 기존 임시저장에서 사진이 첨부된 경우도 확인한다.
    page.wait_for_timeout(450)
    page.evaluate("""() => {
        const state = window.__hrApp.getState();
        state.images = [{id: 'test', dataUrl: document.createElement('canvas').toDataURL(), caption: '이전 사진'}];
        localStorage.setItem('wc_heart_report_v1', JSON.stringify(state));
    }""")
    page.reload(wait_until='networkidle')
    check('초진 사진 복원 및 보관 해제 설정 유지', page.locator('.img-item').count() == 1 and not page.is_checked('#keepHistory'))
    page.check('#keepHistory')
    old = page.evaluate("window.__hrApp.runNow().latest.lviddn")
    export_html()
    export_html()
    check('HTML 반복 저장 시 같은 편집본만 갱신', page.inner_text('#tempCount') == '1')
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    page.fill('#pName', '가상 환자')
    page.fill('#pChart', '1199')
    wait_settle(page)
    check('같은 이름·앞자리 0 다른 차트에는 재진 제안 없음', page.is_hidden('#chartHistory'))
    page.fill('#pChart', '0001199')
    page.click('#chartHistory')
    page.wait_for_selector('[data-act=followup]')
    check('차트번호로 이전 기록 찾기', page.input_value('.draft-search') == '0001199' and page.locator('.draft-row').count() == 1)
    page.set_viewport_size({'width': 360, 'height': 800})
    check('모바일 재진 목록 가로 넘침 없음', page.locator('.draft-list').evaluate('el => el.scrollWidth <= el.clientWidth'))
    page.screenshot(path=str(SHOT_DIR / 'heart-followup-list.png'))
    page.set_viewport_size({'width': 1440, 'height': 900})
    page.once('dialog', lambda d: d.accept())
    page.click('[data-act=followup]')
    page.wait_for_selector('#draftDialog', state='hidden')
    state = page.evaluate('window.__hrApp.getState()')
    new = state['visits'][-1]
    check('재진 중 다른 환자로 수기 전환 차단', not page.is_editable('#pChart') and not page.is_editable('#pName') and page.is_disabled('#pSpecies'))
    check('오늘 회차는 이전 검사와 분리', len(state['visits']) == 2 and new['date'] == today and not any(new[k] for k in ['weight', 'la', 'ao', 'note', 'meds', 'stageOverride']) and not state['images'])
    check('기존 체중 고정 및 직접 입력 나이 초기화', state['visits'][0]['weight'] == '6.4' and not state['patient']['ageText'] and 'weight' not in state['patient'])
    page.click('#historyToggle')
    check('이전 회차 읽기 전용', page.locator('.history [data-field=la]').is_disabled() and page.locator('.history').is_visible())
    page.click('#historyToggle')
    check('미입력 재진에 과거 판정 노출 안 함', page.evaluate('window.__hrApp.getModel().empty') and '직전 검사 전용 안내' not in fr.locator('body').inner_text())
    downloads = []
    page.on('download', lambda d: downloads.append(d.suggested_filename))
    page.click('#btnSaveHtml')
    check('이전 검사 HTML 오발행 방지', not downloads and '재진' in page.inner_text('#toast'))
    current = page.locator('.visit:not(.history)')
    current.locator('[data-field=weight]').fill('7.7')
    current.locator('[data-field=stageOverride]').select_option('B2')
    current.locator('[data-field=date]').fill('2024-03-15')
    wait_settle(page)
    check('이전 회차와 날짜 겹침 방지', page.evaluate('window.__hrApp.getModel().empty'))
    current.locator('[data-field=date]').fill(today)
    wait_settle(page)
    model = page.evaluate('window.__hrApp.getModel()')
    check('날짜별 체중과 검사값 유지', model['meta']['count'] == 2 and model['previous']['lviddn'] == old and not model['latest']['lviddn'] and not model['vhs'])
    check('과거에만 있는 값은 비교표에만 표시', fr.locator('tr[data-row=laAo]').count() == 1 and 'LA/Ao' not in fr.locator('[data-testid=heart-guide]').inner_text() and not fr.locator('.metrics, .trend[data-metric=laAo]').count())
    page.screenshot(path=str(SHOT_DIR / 'heart-followup-editor.png'))
    current.locator('[data-field=la]').fill('22')
    current.locator('[data-field=ao]').fill('10')
    html = export_html()
    check('재진 HTML에 두 회차 및 수치 변화 포함', '심초음파 2회 기록' in html and '2.30' in html and '2.20' in html and '지난번과 차이' in html)
    check('이전 안내·사진·메모·차트번호 노출 없음', not any(k in html for k in ('직전 검사 전용 안내', '이전 사진', '이전 처방', '원내 전용 메모', '0001199')))
    check('재진을 별도 보관', page.inner_text('#tempCount') == '2')
    page.reload(wait_until='networkidle')
    check('새로고침 후 재진 회차 복원', page.evaluate('window.__hrApp.getState().historyCount') == 1 and page.is_visible('#historyToggle'))
    page.click('#btnTempList')
    page.locator('.draft-row').first.locator('[data-act=followup]').click()
    page.wait_for_function("document.querySelector('.draft-note').textContent.includes('오늘 검사')")
    check('당일 중복 생성 방지', page.locator('.draft-row').count() == 2)
    warnings = []
    page.once('dialog', lambda d: (warnings.append(d.message), d.dismiss()))
    page.locator('.draft-row').last.locator('[data-act=followup]').click()
    page.wait_for_function("!document.querySelector('#btnTempSave').disabled")
    check('중간 회차 누락 경고 및 취소', bool(warnings) and '이후 검사 기록' in warnings[0] and page.is_visible('#draftDialog'))
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row').last.locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    check('원본 보존', page.input_value('#guideText') == '직전 검사 전용 안내' and page.locator('.visit').count() == 1 and page.locator('.img-item').count() == 1 and page.is_editable('#pChart'))
    watch.clean('재진')
    ctx.close()

    page = browser.new_page(accept_downloads=True)
    page.add_init_script("Object.defineProperty(window, 'indexedDB', { value: undefined })")
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.select_option('[data-field=stageOverride]', 'B2')
    check('로컬 저장 차단 시에도 HTML 다운로드 가능', 'B2단계' in export_html() and '보관하지 못했습니다' in page.inner_text('#toast'))
    page.close()


def check_visit_weight(browser):
    print('12) 회차별 체중 · 구버전 복원 · 플러스벳 재진')
    page = browser.new_page()
    page.set_default_timeout(6000)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    legacy = dict(v=1, patient=dict(name='나비', chartNo='001015', species='dog', sex='MN', weight='4.8'),
                  visits=[dict(date='2024-04-15', lvidd='25'), dict(date='2024-01-05', weight='4.2', lvidd='25')])
    page.evaluate("s => localStorage.setItem('wc_heart_report_v1', JSON.stringify(s))", legacy)
    page.reload(wait_until='networkidle')

    def weights():
        return page.evaluate("window.__hrApp.getState().visits.map(v => v.weight)")

    check('구버전 복원 시 날짜 기준 마지막 회차만 보완', weights() == ['4.2', '4.8'])
    check('이중 체중 제거', page.evaluate("!('weight' in window.__hrApp.getState().patient)"))
    legacy['visits'][0]['weight'] = '4.9'
    page.once('dialog', lambda d: d.accept())
    page.set_input_files('#jsonInput', dict(name='legacy.json', mimeType='application/json',
                                           buffer=json.dumps(legacy).encode('utf-8')))
    page.wait_for_function("window.__hrApp.getState().visits.at(-1).weight === '4.9'")
    check('JSON 회차 입력값 우선', weights() == ['4.2', '4.9'] and page.evaluate("window.__hrApp.getModel().patient.weight") == 4.9)
    page.click('#btnTempSave')
    page.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')

    def review(weight):
        page.click('#captureTextBtn')
        page.fill('#captureText', f'환자명: 나비 차트번호: 001015 종: 강아지 성별: MN 체중: {weight} kg')
        page.click('#captureParse')

    review('5.16')
    page.click('#captureApply')
    check('체중만 입력한 상태는 검사 결과 미생성', weights() == ['5.16'] and page.evaluate('window.__hrApp.getModel().empty'))
    page.click('#chartHistory')
    page.once('dialog', lambda d: d.accept())
    page.click('[data-act=followup]')
    page.wait_for_selector('#draftDialog', state='hidden')
    check('플러스벳 적용 후 재진 시작 시 새 체중 보존', weights() == ['4.2', '4.9', '5.16'])
    field = page.locator('.visit:not(.history) [data-field=weight]')
    page.locator('.visit:not(.history) [data-field=lvidd]').fill('25')
    first = page.evaluate('window.__hrApp.runNow().allVisits.map(v => v.lviddn)')
    review('5.37')
    page.once('dialog', lambda d: d.dismiss())
    page.click('#captureApply')
    check('기존 체중 변경 취소', weights() == ['4.2', '4.9', '5.16'])
    page.once('dialog', lambda d: d.accept())
    page.click('#captureApply')
    second = page.evaluate('window.__hrApp.runNow().allVisits.map(v => v.lviddn)')
    check('최근 검사만 체중과 보정값 갱신', weights() == ['4.2', '4.9', '5.37'] and first[:-1] == second[:-1] and first[-1] != second[-1])
    field.fill('')
    check('체중 삭제 시 과거 체중으로 자동 보정하지 않음', page.evaluate('!window.__hrApp.runNow().latest.lviddn'))
    page.click('#btnAddVisit')
    check('빈 회차 추가 시 이전 체중 복사 안 함', weights() == ['4.2', '4.9', '', ''])
    watch.clean('회차별 체중')
    page.close()


def check_clipboard(browser, synth, synth_wall):
    print('13) 플러스벳 한 줄 정보 · 심초음파 사진 연속 붙여넣기')
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    # 가상 보호자번호·환자번호와 체중·체표면적을 구분한다.
    banner = ('가상보호자(9900) 010-0000-0000 예시별(007321) + 접수 '
              '종/품종 고양이/샴 성별 CM 나이 8세3개월 체중/체표면적 5.68kg(0.321)')
    page.click('#captureTextBtn')
    page.evaluate('s => navigator.clipboard.writeText(s)', banner)
    page.keyboard.press('Control+v')
    check('텍스트 붙여넣기 유지', page.input_value('#captureText') == banner)
    page.click('#captureParse')
    values = page.evaluate("""Object.fromEntries(Array.from(document.querySelectorAll('[data-capture]'),
        el => [el.dataset.capture, el.value]))""")
    check('플러스벳 상단 바의 8개 항목 분리 및 생년월일 입력란 제거',
          values == dict(name='예시별', chartNo='007321', ownerName='가상보호자', species='cat',
                         breed='샴', sex='MN', ageText='8세 3개월', weight='5.68'))
    page.click('#captureApply')
    check('환자 정보에서 체중만 최근 회차로 자동 반영', page.input_value('[data-field=weight]') == '5.68')
    check('연락처·보호자 번호·체표면적·원본은 보관하지 않음', page.evaluate("""() => {
        const s = window.__hrApp.getState();
        return !s.images.length && !/010-0000-0000|9900|0[.]321/.test(JSON.stringify(s));
    }"""))

    def paste_image(path):
        page.evaluate("""async data => {
            const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
            const blob = new Blob([bytes], {type: 'image/png'});
            await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
        }""", base64.b64encode(path.read_bytes()).decode('ascii'))
        page.keyboard.press('Control+v')

    page.focus('#echoPaste')
    paste_image(synth)
    paste_image(synth_wall)  # 첫 번째 사진의 OCR 완료를 기다리지 않는다.
    page.wait_for_function("""document.querySelectorAll('#imgList .img-item').length === 2 &&
        document.querySelector('#ocrStatus').innerText.includes('인식됨')""", timeout=120000)
    check('연속 붙여넣기 시 두 사진의 계측값 반영', page.input_value('[data-field=la]') == '15.7'
          and page.input_value('[data-field=wall1]') == '7.42' and page.is_hidden('.capture-review'))
    preview = frame_of(page)
    preview.locator('[data-testid=heart-echo-image]').nth(1).wait_for()
    check('보호자 화면에 초음파 사진만 두 장 표시', preview.locator('[data-testid=heart-echo-image]').count() == 2)
    preview.locator('body').click(position={'x': 5, 'y': 10})
    paste_image(synth)
    page.wait_for_function("document.querySelector('#ocrStatus').innerText.includes('최대 2')")
    check('미리보기에서 붙여넣을 때도 2장 제한', page.locator('#imgList .img-item').count() == 2)
    page.locator('[data-img-del]').first.click()
    check('붙여넣은 사진 삭제', page.evaluate('window.__hrApp.getState().images.length') == 1)
    watch.clean('사진 붙여넣기')
    page.close()


def check_ui_polish(browser):
    print('14) 미리보기 ↔ 작성 전환 스크롤 맨 위 · 터치·모바일 사진 안내')
    # ── 작성 ↔ 미리보기 전환 시 스크롤 맨 위 ──
    mctx = browser.new_context(viewport={'width': 673, 'height': 700})
    mp = mctx.new_page()
    mw = Watch(mp)
    mp.goto(BASE + '/heart-report.html', wait_until='networkidle')
    mp.click('#openExample')
    wait_settle(mp, 450)
    mp.locator('#guidePanel').scroll_into_view_if_needed()
    wait_settle(mp, 250)
    y_form = mp.evaluate('window.scrollY')
    check('작성 탭 — 아래로 스크롤해 둠', y_form > 100, y_form)
    mp.click('#tabPreview')
    wait_settle(mp, 450)
    check('작성 → 미리보기 전환 시 스크롤 맨 위', mp.evaluate('window.scrollY') == 0, mp.evaluate('window.scrollY'))
    fr = frame_of(mp)
    fr.locator('html').evaluate('() => window.scrollTo(0, 300)')
    inner = fr.locator('html').evaluate('() => window.scrollY')
    check('미리보기 보고서 — 안쪽 스크롤 내림', inner > 0, inner)
    mp.click('#tabForm')
    wait_settle(mp, 350)
    check('미리보기 → 작성 전환 시 스크롤 맨 위', mp.evaluate('window.scrollY') == 0, mp.evaluate('window.scrollY'))
    mp.locator('#guidePanel').scroll_into_view_if_needed()
    wait_settle(mp, 250)
    check('작성 탭 — 다시 아래로 스크롤함', mp.evaluate('window.scrollY') > 100, mp.evaluate('window.scrollY'))
    mp.click('#tabPreview')
    wait_settle(mp, 450)
    check('다시 미리보기 — 창 스크롤 맨 위', mp.evaluate('window.scrollY') == 0, mp.evaluate('window.scrollY'))
    check('다시 미리보기 — 보고서 안쪽 스크롤도 맨 위',
          fr.locator('html').evaluate('() => window.scrollY') == 0, fr.locator('html').evaluate('() => window.scrollY'))
    # ── 좁은 화면(673) — PC용 Ctrl+V 안내 대신 터치 안내 ──
    mp.click('#tabForm')
    wait_settle(mp, 300)
    check('673px — PC용 Ctrl+V 안내 숨김',
          (not mp.locator('#echoPaste .desk-hint').is_visible()) and 'Ctrl+V' not in mp.inner_text('#echoPaste'))
    check('673px — 터치용 사진 안내 보임',
          mp.locator('#echoPaste .touch-hint').is_visible() and '사진 선택' in mp.inner_text('#echoPaste'))
    check('673px — 플러스벳 캡처도 터치 안내',
          mp.locator('.capture-desc .touch-hint').is_visible() and not mp.locator('.capture-desc .desk-hint').is_visible())
    mw.clean('전환·터치 안내 673')
    mp.close()
    mctx.close()
    # ── 터치 기기 360 — html.touch-ui · 터치 안내 ──
    tctx = browser.new_context(viewport={'width': 360, 'height': 760}, has_touch=True, is_mobile=True)
    tp = tctx.new_page()
    tp.goto(BASE + '/heart-report.html', wait_until='networkidle')
    wait_settle(tp, 350)
    check('터치 기기 360 — html.touch-ui', tp.evaluate("document.documentElement.classList.contains('touch-ui')"))
    check('터치 기기 360 — PC용 Ctrl+V 안내 숨김',
          tp.locator('#echoPaste .desk-hint').is_hidden() and tp.locator('.capture-desc .desk-hint').is_hidden()
          and 'Ctrl+V' not in tp.locator('#echoPaste').inner_text())
    check('터치 기기 360 — 터치 안내 보임',
          tp.locator('#echoPaste .touch-hint').is_visible() and tp.locator('.capture-desc .touch-hint').is_visible())
    check('터치 기기 360 — 사진 선택 버튼 보임', tp.locator('#imgInput').locator('xpath=..').is_visible())
    tp.close()
    tctx.close()
    # ── 데스크톱(1440) — Ctrl+V 안내 유지 ──
    dctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    dp = dctx.new_page()
    dp.goto(BASE + '/heart-report.html', wait_until='networkidle')
    wait_settle(dp, 250)
    check('데스크톱 1440 — Ctrl+V 안내 보임 · 터치 안내 숨김',
          dp.locator('#echoPaste .desk-hint').is_visible() and dp.locator('#echoPaste .touch-hint').is_hidden()
          and not dp.evaluate("document.documentElement.classList.contains('touch-ui')"))
    dp.close()
    dctx.close()


COMORB_SHOTS = Path(os.environ.get('HR_COMORB_SHOT_DIR', '/workspace/downloads'))


def check_comorbid(browser):
    print('15) 동반 진단 — 병기 + 폐고혈압 · 삼첨판 부전 (복합 진단)')
    COMORB_SHOTS.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='wc-heart-comorb-'))

    def fill_report(pg):
        pg.fill('#pName', '복합진단 환자')
        pg.fill('#pOwner', '복합진단 보호자')
        pg.fill('#pBreed', '말티즈')
        pg.select_option('#pSex', 'MN')
        pg.fill('#pAgeText', '8세')
        pg.fill('[data-field=date]', '2026-12-12')
        pg.fill('[data-field=weight]', '7.55')
        pg.fill('[data-field=la]', '30.0')
        pg.fill('[data-field=ao]', '15.0')
        pg.fill('[data-field=lvidd]', '31.5')
        pg.fill('[data-field=lvids]', '10.1')
        pg.fill('[data-field=e]', '0.98')
        pg.fill('[data-field=a]', '0.60')
        pg.select_option('[data-field=murmurGrade]', '4')
        pg.select_option('[data-field=mrGrade]', '중등도')
        wait_settle(pg, 350)

    def chip(pg, label):
        return pg.locator(f'#comorbidChips [data-comorbid="{label}"]')

    # ── 1440: 작성기 칩 선택 → 미리보기·문구·저장 ──
    ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, accept_downloads=True)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 400)
    fill_report(page)
    page.uncheck('#keepHistory')

    labels = [t.replace('×', '').strip() for t in page.locator('#comorbidChips [data-comorbid]').all_inner_texts()]
    check('동반 진단 칩 — 핵심 2개가 맨 앞(폐고혈압·삼첨판 부전)', labels[:2] == ['폐고혈압', '삼첨판 부전'], labels)
    check('동반 진단 칩 — 보조 후보 표시', all(x in labels for x in ('심방세동', '폐수종')), labels)
    check('동반 진단 박스 — 병기 선택 바로 아래', page.evaluate("""() => {
        const g = document.querySelector('[data-testid=guide-stage]').getBoundingClientRect();
        const c = document.querySelector('[data-testid=comorbid-box]').getBoundingClientRect();
        return c.top >= g.bottom - 1 && c.top - g.bottom < 230; }"""))
    check('동반 진단 초기 선택 없음', page.locator('#comorbidChips .comorbid-chip.on').count() == 0
          and page.evaluate('window.__hrApp.getModel().diagnosis') == '')

    chip(page, '폐고혈압').click()
    chip(page, '삼첨판 부전').click()
    wait_settle(page, 400)
    st = page.evaluate('window.__hrApp.getState()')
    check('동반 진단 선택 → 상태 저장(순서 고정)', st['visits'][0]['comorbidities'] == ['폐고혈압', '삼첨판 부전'], st['visits'][0]['comorbidities'])
    check('동반 진단 칩 눌림 상태', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'true'
          and chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'true')
    check('동반 진단 칩 × 표시', '×' in chip(page, '폐고혈압').inner_text() and '×' in chip(page, '삼첨판 부전').inner_text())
    check('작성기 복합 진단 미리보기', page.inner_text('#comorbidPreview') == '보고서 표시 · B2 + 폐고혈압 + 삼첨판 부전', page.inner_text('#comorbidPreview'))
    check('회차 카드 병기 칩에 동반 진단', page.locator('[data-visit-stage]').inner_text().strip() == 'ACVIM B2 + 폐고혈압 + 삼첨판 부전', page.locator('[data-visit-stage]').inner_text())
    check('회차 요약에 동반 진단', '동반 진단 폐고혈압 + 삼첨판 부전' in page.locator('[data-visit-summary]').inner_text())
    check('작성기 배지에 복합 진단', 'ACVIM B2 + 폐고혈압 + 삼첨판 부전' in page.inner_text('#pvBadges'), page.inner_text('#pvBadges'))
    check('단계 안내 정보에 동반 진단', '동반 진단 폐고혈압 + 삼첨판 부전' in page.inner_text('[data-testid=guide-stage-info]'))
    fr = frame_of(page)
    check('보고서 판정 배지 — B2 + 폐고혈압 + 삼첨판 부전', fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == 'B2 + 폐고혈압 + 삼첨판 부전', fr.locator('[data-testid=heart-stage-chip]').inner_text())
    check('보고서 제목 — 복합 진단', fr.locator('h1').inner_text() == '복합진단 환자의 심장 검사 결과 · 승모판 질환 · B2 + 폐고혈압 + 삼첨판 부전', fr.locator('h1').inner_text())
    summary = fr.locator('[data-testid=heart-comorbid-summary]').inner_text()
    check('보고서 판정 카드 — 동반 진단 배지', '동반 진단' in summary and '폐고혈압' in summary and '삼첨판 부전' in summary, summary)
    verdict = fr.locator('[data-testid=heart-verdict]').inner_text()
    check('판정 카드 설명 — 폐고혈압·삼첨판 부전', '폐고혈압이 동반되어 있습니다' in verdict and '삼첨판 역류' in verdict and '삼첨판 부전' in verdict, verdict[:200])
    check('TR 그림·TRPH 카드 표시', fr.locator('[data-testid=heart-figure-tr]').count() == 1 and fr.locator('[data-testid=heart-trph-card]').count() == 1)
    check('TRPH 카드 제목 — 폐고혈압', '폐고혈압이란 무엇인가요?' in fr.locator('[data-testid=heart-trph-card]').inner_text())
    trph_text = fr.locator('[data-testid=heart-trph-card]').inner_text()
    check('TRPH 카드 — 폐고혈압 설명', '폐로 피를 보내는 혈관의 압력이 높아진 상태' in trph_text
          and '평소보다 더 힘껏 일해야' in trph_text, trph_text[:160])

    # 스크린샷 — 1440 작성기(동반 진단 칩 선택)
    page.evaluate("document.querySelector('#comorbidBox').scrollIntoView({block:'center'})")
    wait_settle(page, 2400)
    page.screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_작성기_1440.png'))
    # 스크린샷 — 1440 보호자 미리보기(헤더 + 판정 카드)
    fr.locator('html').evaluate('() => window.scrollTo(0, 0)')
    wait_settle(page, 300)
    page.locator('.preview-card').screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_미리보기_1440.png'))
    fr.locator('[data-testid=heart-verdict]').evaluate('el => el.scrollIntoView({block: "start"})')
    wait_settle(page, 300)
    page.locator('.preview-card').screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_판정카드_1440.png'))
    fr.locator('html').evaluate('() => window.scrollTo(0, 0)')

    # 카톡·문자 복사 문구
    page.click('[data-testid=btn-copy]')
    wait_settle(page, 400)
    copied = page.evaluate('() => navigator.clipboard.readText()')
    check('카톡 문구 — 제목에 복합 진단', '복합진단 환자의 심장 검사 결과 · 승모판 질환 · B2 + 폐고혈압 + 삼첨판 부전' in copied, copied[:200])
    check('카톡 문구 — 단계 줄에 복합 진단', '\n2026.12.12 · B2 + 폐고혈압 + 삼첨판 부전\n' in copied, copied[:200])
    check('카톡 문구 — 폐고혈압·삼첨판 부전 설명', '폐고혈압이 동반되어 있습니다' in copied and '삼첨판 부전이라고도' in copied)

    # HTML 저장 — 파일명·내용
    with page.expect_download(timeout=8000) as dl:
        page.click('[data-testid=btn-save-html]')
    download = dl.value
    fname = download.suggested_filename
    check('복합 진단 HTML 파일명(안전 문자)', fname == '복합진단환자_심장보고서_2026-12-12_B2+폐고혈압+삼첨판부전.html', fname)
    html = download.path().read_text(encoding='utf-8')
    check('저장 HTML — 복합 진단 배지·요약', 'heart-stage-chip' in html and 'B2 + 폐고혈압 + 삼첨판 부전' in html
          and 'heart-comorbid-summary' in html and '<title>복합진단 환자의 심장 검사 결과 · 승모판 질환 · B2 + 폐고혈압 + 삼첨판 부전</title>' in html)
    check('저장 HTML — 외부 리소스 없음(글꼴 link 제외)', not re.search(r'<script[^>]+src=|<img[^>]+src="(?!data:)', html, re.I)
          and 'heart-trph-card' in html and 'heart-figure-tr' in html)

    # localStorage 자동저장 → 새로고침 복원
    page.wait_for_timeout(500)
    stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
    check('localStorage 에 동반 진단 저장', '폐고혈압' in stored and '삼첨판 부전' in stored)
    page.reload(wait_until='networkidle')
    wait_settle(page, 500)
    check('새로고침 후 동반 진단 칩 복원', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'true'
          and chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'true'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')

    # IndexedDB 임시저장 → 새 환자 → 불러오기
    page.click('#btnTempSave')
    page.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    check('새 환자 초기화', page.input_value('#pName') == '' and page.locator('#comorbidChips .comorbid-chip.on').count() == 0)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row').first.locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    wait_settle(page, 450)
    check('임시저장 불러오기 — 동반 진단 복원', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'true'
          and chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'true'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')

    # JSON 저장 → 새 환자 → JSON 불러오기
    with page.expect_download(timeout=8000) as dl2:
        page.click('#extra summary')
        page.click('#btnJsonSave')
    jdl = dl2.value
    jpath = tmp / jdl.suggested_filename
    jdl.save_as(str(jpath))
    jdata = json.loads(jpath.read_text(encoding='utf-8'))
    check('JSON 저장 — 동반 진단 포함', jdata['visits'][0].get('comorbidities') == ['폐고혈압', '삼첨판 부전'], jdata['visits'][0].get('comorbidities'))
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    page.set_input_files('#jsonInput', str(jpath))
    wait_settle(page, 500)
    check('JSON 불러오기 — 동반 진단 복원', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'true'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')

    # 직접 입력(＋ 추가 · Enter) → × 로 빼기
    page.fill('#comorbidInput', '복수')
    page.click('#btnComorbidAdd')
    wait_settle(page, 400)
    check('직접 입력 추가', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전 + 복수'
          and chip(page, '복수').get_attribute('aria-pressed') == 'true')
    check('직접 입력 칩 — 보조 후보 뒤에 붙음', [t.replace('×', '').strip() for t in page.locator('#comorbidChips [data-comorbid]').all_inner_texts()][-1] == '복수')
    chip(page, '복수').click()
    wait_settle(page, 400)
    check('직접 입력 × 로 빼기', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전'
          and page.locator('#comorbidChips [data-comorbid="복수"]').count() == 0)
    page.fill('#comorbidInput', '심방세동')
    page.press('#comorbidInput', 'Enter')
    wait_settle(page, 400)
    check('직접 입력 Enter 추가 — 보조 후보와 같은 항목', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전 + 심방세동'
          and chip(page, '심방세동').get_attribute('aria-pressed') == 'true')
    chip(page, '심방세동').click()
    wait_settle(page, 350)
    check('직접 입력 칩 제거 후 원복', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')

    # 칩 해제·재선택
    chip(page, '폐고혈압').click()
    wait_settle(page, 400)
    check('폐고혈압 해제 → B2 + 삼첨판 부전', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 삼첨판 부전')
    check('폐고혈압 해제 미리보기', fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == 'B2 + 삼첨판 부전')
    chip(page, '폐고혈압').click()
    wait_settle(page, 400)
    check('폐고혈압 재선택', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')
    chip(page, '삼첨판 부전').click()
    wait_settle(page, 400)
    check('삼첨판 부전 해제 → 폐고혈압만', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압'
          and chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'false')
    check('삼첨판 부전 해제 시 TR 기록도 해제', page.locator('[data-field=trPresent]').is_checked() is False)
    chip(page, '폐고혈압').click()
    wait_settle(page, 400)
    check('모두 해제 → 기존 병기 표시', page.evaluate('window.__hrApp.getModel().diagnosis') == ''
          and fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == 'B2단계'
          and fr.locator('[data-testid=heart-comorbid-summary]').count() == 0)

    # 03 기록과의 연동 — TRPG 수치만으로 폐고혈압은 붙지 않는다
    page.locator('[data-field=trPresent]').check()
    wait_settle(page, 400)
    check('trPresent 체크 → 삼첨판 부전 자동 연동', chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'true'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 삼첨판 부전')
    check('trPresent 만으로 폐고혈압은 없음', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'false')
    page.locator('[data-field=trPresent]').uncheck()
    wait_settle(page, 400)
    check('trPresent 해제 → 연동 해제', page.evaluate('window.__hrApp.getModel().diagnosis') == '')
    page.fill('[data-field=trVmax]', '3.4')
    wait_settle(page, 450)
    check('TR Vmax → 삼첨판 부전 연동', page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 삼첨판 부전')
    check('TRPG 46 mmHg 수치만으로 폐고혈압 자동 단정 금지', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'false'
          and '폐고혈압' not in page.evaluate('window.__hrApp.getModel().diagnosis')
          and '폐고혈압' not in fr.locator('[data-testid=heart-stage-chip]').inner_text())
    chip(page, '삼첨판 부전').click()
    wait_settle(page, 300)
    check('TR Vmax 있으면 삼첨판 부전 칩 해제 차단', chip(page, '삼첨판 부전').get_attribute('aria-pressed') == 'true'
          and 'TR Vmax' in page.inner_text('#toast'), page.inner_text('#toast'))
    page.select_option('[data-field=phGrade]', '중간')
    wait_settle(page, 450)
    check('PH 가능성 중간 → 폐고혈압 연동', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'true'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')
    # 폐고혈압 카드 문구 교정 확인용 1440 스크린샷 — 중간/높음 가능성 문단이 있는 카드
    trph_fixed = fr.locator('[data-testid=heart-trph-card]').inner_text()
    check('폐고혈압 카드 — 가능성 문단(중간)', '초음파에서 평가한 ‘중간’은 폐고혈압이 있을 가능성을 나타냅니다' in trph_fixed
          and '정확한 상태와 치료 필요 여부는 심장 모양 변화, 수치, 아이 증상을 함께 보고 판단합니다' in trph_fixed
          and '아래 표에서' not in trph_fixed and '병이 얼마나 심한지는 알 수 없습니다' not in trph_fixed, trph_fixed[:200])
    fr.locator('[data-testid=heart-trph-card]').evaluate('el => { el.scrollIntoView({block: "start"}); el.ownerDocument.defaultView.scrollBy(0, -18); }')
    wait_settle(page, 2400)
    page.screenshot(path=str(COMORB_SHOTS / 'heart-copy-ph-fixed.png'))
    page.select_option('[data-field=phGrade]', '낮음')
    wait_settle(page, 450)
    check('PH 가능성 낮음 → 폐고혈압 해제', chip(page, '폐고혈압').get_attribute('aria-pressed') == 'false'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 삼첨판 부전')
    page.select_option('[data-field=phGrade]', '')
    page.fill('[data-field=trVmax]', '')
    wait_settle(page, 450)
    check('기록 모두 비우면 동반 진단 없음', page.evaluate('window.__hrApp.getModel().diagnosis') == ''
          and page.locator('#comorbidChips .comorbid-chip.on').count() == 0)
    watch.clean('동반 진단 1440')
    ctx.close()

    # ── 360: 작성기 칩 · 미리보기 헤더/판정 카드 · 가로 넘침 없음 ──
    mctx = browser.new_context(viewport={'width': 360, 'height': 800}, has_touch=True, is_mobile=True)
    mp = mctx.new_page()
    mp.set_default_timeout(6000)
    mw = Watch(mp)
    mp.goto(BASE + '/heart-report.html', wait_until='networkidle')
    wait_settle(mp, 400)
    fill_report(mp)
    chip(mp, '폐고혈압').click()
    chip(mp, '삼첨판 부전').click()
    wait_settle(mp, 450)
    check('360 동반 진단 칩 선택', mp.evaluate('window.__hrApp.getModel().diagnosis') == 'B2 + 폐고혈압 + 삼첨판 부전')
    check('360 작성 탭 가로 넘침 없음', overflow(mp) == 0, overflow(mp))
    mp.evaluate("document.querySelector('#comorbidBox').scrollIntoView({block:'center'})")
    wait_settle(mp, 2400)
    mp.screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_작성기_360.png'))
    mp.click('#tabPreview')
    wait_settle(mp, 500)
    mfr = frame_of(mp)
    check('360 미리보기 — 복합 진단 배지', mfr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == 'B2 + 폐고혈압 + 삼첨판 부전')
    check('360 미리보기 가로 넘침 없음', overflow(mp) == 0 and mfr.locator('html').evaluate('el => el.scrollWidth - el.clientWidth') == 0,
          (overflow(mp), mfr.locator('html').evaluate('el => el.scrollWidth - el.clientWidth')))
    mfr.locator('html').evaluate('() => window.scrollTo(0, 0)')
    wait_settle(mp, 300)
    mp.screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_미리보기_360.png'))
    mfr.locator('[data-testid=heart-verdict]').evaluate('el => el.scrollIntoView({block: "start"})')
    wait_settle(mp, 300)
    mp.screenshot(path=str(COMORB_SHOTS / '심장보고서_동반진단_판정카드_360.png'))
    mw.clean('동반 진단 360')
    mctx.close()


def check_echo_layout(browser):
    print('16) 심장초음파 사진 카드 — 검정 틈 없음 · 병원 서명')
    ECHO_SHOTS = Path(os.environ.get('HR_ECHO_SHOT_DIR', '/workspace/browser/heart-report-standalone'))
    ECHO_SHOTS.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 950})
    page = ctx.new_page()
    page.set_default_timeout(6000)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 300)
    page.click('#openExample')
    wait_settle(page, 400)
    # 비율이 다른 두 사진(16:9 · 4:3)을 심는다. 실제 환자 영상이 아니다.
    page.evaluate("""() => {
        const state = window.__hrApp.getState();
        const mk = (w, h, label) => {
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            const x = c.getContext('2d');
            x.fillStyle = '#08080a'; x.fillRect(0, 0, w, h);
            x.fillStyle = '#ffe83c'; x.font = 'bold 30px monospace';
            x.fillText('AO=15.00 mm', 30, 90); x.fillText(label, 30, 140);
            x.fillStyle = '#ff3c3c'; x.fillRect(0, 0, 44, 44);
            x.fillStyle = '#3cc8ff'; x.fillRect(w - 44, 0, 44, 44);
            return c.toDataURL('image/png');
        };
        state.sample = false;
        state.images = [
            { id: 'ratio-16-9', dataUrl: mk(1280, 720, '1280x720 16:9'), caption: '좌심방·대동맥 단면' },
            { id: 'ratio-4-3', dataUrl: mk(960, 720, '960x720 4:3'), caption: '좌심실 M-mode 단축 단면' },
        ];
        localStorage.setItem('wc_heart_report_v1', JSON.stringify(state));
    }""")
    page.reload(wait_until='networkidle')
    fr = frame_of(page)
    fr.locator('[data-testid=heart-echo-image]').nth(1).wait_for()
    wait_settle(page, 400)
    figs = fr.locator('[data-testid=heart-echo-image]')
    imgs = fr.locator('[data-testid=heart-echo-image] img')
    caps = fr.locator('[data-testid=heart-echo-image] figcaption')
    check('비율 다른 사진 2장 표시', figs.count() == 2 and imgs.count() == 2 and caps.count() == 2)
    fb = [figs.nth(i).bounding_box() for i in range(2)]
    ib = [imgs.nth(i).bounding_box() for i in range(2)]
    cb = [caps.nth(i).bounding_box() for i in range(2)]
    check('두 사진 카드 높이 같음(캡션 하단선 정렬)', abs(fb[0]['height'] - fb[1]['height']) <= 1,
          (fb[0]['height'], fb[1]['height']))
    check('사진 상자 높이 같음(16:9 → 4:3 상자, 잘림 없음)', abs(ib[0]['height'] - ib[1]['height']) <= 1,
          (ib[0]['height'], ib[1]['height']))
    check('사진 하단 → 캡션 상단 틈 0px', all(abs(cb[i]['y'] - (ib[i]['y'] + ib[i]['height'])) <= 0.6 for i in range(2)),
          [round(cb[i]['y'] - (ib[i]['y'] + ib[i]['height']), 2) for i in range(2)])
    check('캡션 하단 → 카드 하단 틈 ≤ 1.5px(검정 꼬리 없음)',
          all(abs((fb[i]['y'] + fb[i]['height']) - (cb[i]['y'] + cb[i]['height'])) <= 1.6 for i in range(2)),
          [round((fb[i]['y'] + fb[i]['height']) - (cb[i]['y'] + cb[i]['height']), 2) for i in range(2)])
    check('캡션 경계선 높이 같음', abs(cb[0]['y'] - cb[1]['y']) <= 1, (cb[0]['y'], cb[1]['y']))
    check('카드 배경은 캡션색(검정 아님)', all(figs.nth(i).evaluate('el => getComputedStyle(el).backgroundColor') == 'rgb(243, 248, 253)' for i in range(2)))
    check('사진은 contain(잘림 금지 · cover 아님)', all(imgs.nth(i).evaluate('el => getComputedStyle(el).objectFit') == 'contain' for i in range(2)))
    check('두 장일 때 사진 상자 4:3', abs(ib[0]['width'] / ib[0]['height'] - 4 / 3) < 0.02, round(ib[0]['width'] / ib[0]['height'], 3))
    check('카드 안 검정 틈 없음(픽셀 검사)', page.evaluate("""() => {
        const doc = document.querySelector('#preview').contentDocument;
        const bad = [];
        doc.querySelectorAll('.echo-img').forEach((fig) => {
            const img = fig.querySelector('img').getBoundingClientRect();
            const cap = fig.querySelector('figcaption').getBoundingClientRect();
            const fr = fig.getBoundingClientRect();
            const gap = cap.top - img.bottom, tail = fr.bottom - cap.bottom;
            if (gap > 0.6) bad.push('gap ' + gap);
            if (tail > 1.6) bad.push('tail ' + tail);
        });
        return bad;
    }""") == [])
    check('철학 카드 서명 — 병원명만(심장진료팀 없음)',
          fr.locator('[data-testid=heart-philosophy] .phi-sign').inner_text().strip() == '— 위케어동물의료센터',
          fr.locator('[data-testid=heart-philosophy] .phi-sign').inner_text())
    check('미리보기 전체에 심장진료팀 없음', '심장진료팀' not in fr.locator('body').inner_text())
    fr.locator('.echo-imgs').screenshot(path=str(ECHO_SHOTS / 'heart-echo-gap-pair-1440.png'))
    fr.locator('[data-testid=heart-philosophy]').screenshot(path=str(ECHO_SHOTS / 'heart-phi-sign-1440.png'))
    # 한 장만 남은 경우 — .echo-imgs.one, 원본 비율 유지 (16:9 사진이 남도록 4:3 쪽을 지운다)
    page.locator('[data-img-del]').nth(1).click()
    wait_settle(page, 450)
    check('한 장이면 .echo-imgs.one', fr.locator('.echo-imgs.one [data-testid=heart-echo-image]').count() == 1
          and fr.locator('[data-testid=heart-echo-image]').count() == 1)
    one_img = fr.locator('[data-testid=heart-echo-image] img')
    ob = one_img.bounding_box()
    check('한 장은 원본 비율(4:3 강제 안 함)', ob and abs(ob['width'] / ob['height'] - 16 / 9) < 0.03, ob and round(ob['width'] / ob['height'], 3))
    check('한 장도 사진 → 캡션 틈 0px', fr.locator('.echo-imgs.one').evaluate("""el => {
        const img = el.querySelector('img').getBoundingClientRect();
        const cap = el.querySelector('figcaption').getBoundingClientRect();
        return cap.top - img.bottom; }""") <= 0.6)
    watch.clean('심장초음파 사진 카드')
    ctx.close()


def check_normal(browser):
    print('17) 정상 병기 — 심장병 소견 없음 (개·고양이·동반 진단·저장/불러오기·파일명)')
    out = Path('/workspace/downloads')
    out.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    page = ctx.new_page()
    page.set_default_timeout(7000)
    w = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 400)
    page.uncheck('#keepHistory')

    page.fill('#pName', '정상이')
    page.fill('#pChart', '00077700')
    page.fill('#pOwner', '정상보호자')
    page.fill('#pBreed', '말티즈')
    page.select_option('#pSex', 'MN')
    page.fill('#pAgeText', '6세')
    page.fill('[data-testid=visit-date]', '2026-12-20')
    page.fill('[data-field=weight]', '6.20')
    page.fill('[data-field=la]', '19.0')
    page.fill('[data-field=ao]', '15.0')
    page.fill('[data-field=lvidd]', '24.8')
    page.fill('[data-field=lvids]', '11.2')
    page.fill('[data-field=e]', '0.72')
    page.fill('[data-field=a]', '0.55')
    wait_settle(page, 400)

    opts = [t.strip() for t in page.locator('[data-testid=guide-stage] option').all_inner_texts()]
    check('정상: #guideStage 선택지 맨 앞(자동 판정 다음)',
          opts[0] == '자동 판정 (수치로 계산)' and opts[1] == '정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)', opts[:3])
    vopts = [t.strip() for t in page.locator('[data-testid=visit-stage]').first.locator('option').all_inner_texts()]
    check('정상: 03 회차 병기 선택지에도 정상', vopts[0] == '자동 판정' and vopts[1] == '정상 (이상 소견 없음)', vopts[:3])
    check('정상: 수동 선택 전에는 기존 자동 판정 유지(기준 미해당)', page.evaluate('window.__hrApp.getModel().stage') == '-', page.evaluate('window.__hrApp.getModel().stage'))

    page.select_option('[data-testid=guide-stage]', 'N')
    wait_settle(page, 450)
    fr = frame_of(page)
    check('정상(개): 상태 저장', page.evaluate('window.__hrApp.getState().visits[0].stageOverride') == 'N')
    check('정상(개): 회차 병기 칩 정상 green', page.locator('[data-visit-stage]').inner_text().strip() == '정상'
          and 'green' in (page.locator('[data-visit-stage]').get_attribute('class') or ''), page.locator('[data-visit-stage]').inner_text())
    check('정상(개): 회차 요약 — 병기 정상(수동)', '병기 정상 (수동)' in page.locator('[data-visit-summary]').inner_text(), page.locator('[data-visit-summary]').inner_text())
    pv_stage = page.locator('[data-testid=pv-stage]')
    check('정상(개): 작성기 배지 정상 green', pv_stage.inner_text().strip() == '정상' and 'green' in (pv_stage.get_attribute('class') or ''), page.inner_text('#pvBadges'))
    check('정상(개): 작성기 배지에 ACVIM 없음', 'ACVIM' not in page.inner_text('#pvBadges') and 'B1' not in page.inner_text('#pvBadges'), page.inner_text('#pvBadges'))
    check('정상(개): 미리보기 탭 점 정상', page.inner_text('#tabStageDot').strip() == '정상', page.inner_text('#tabStageDot'))
    gtitle = page.locator('[data-testid=guide-title]').inner_text()
    check('정상(개): 안내 편집기 제목', gtitle.startswith('정상 — ') and '심장 구조와 기능이 정상 범위' in gtitle, gtitle)
    gtext = page.input_value('#guideText')
    check('정상(개): 기본 안내 멘트 — 12개월 자동 일정 없음', '심장 크기와 판막, 수축 기능이 모두 정상 범위' in gtext
          and '정기적으로 심장 소리를 확인' in gtext and '12개월' not in gtext and '적정 체중 유지' in gtext, gtext[:160])
    qa_n = ' '.join(fr.locator('[data-testid=heart-qa]').all_inner_texts())
    check('정상(개): Q&A — 별도 심장 재검 필요 없음 · 12개월 없음',
          '별도 심장 재검은 필요하지 않습니다' in qa_n and '정기 건강검진 때 심장 소리를 확인' in qa_n
          and '새 심잡음이 들리거나 호흡·활동량이 달라지면' in qa_n and '12개월' not in qa_n, qa_n[-160:])
    check('정상(개): 보고서 전체에 12개월 자동 일정 없음', '12개월' not in fr.locator('html').inner_text(),
          fr.locator('html').inner_text()[:120])
    ginfo = page.inner_text('[data-testid=guide-stage-info]')
    check('정상(개): 안내 정보 — 정상 수동 선택', '정상' in ginfo and '수동 선택' in ginfo, ginfo)
    check('정상(개): Q&A 3장', page.locator('#qaList .qa-edit').count() == 3
          and page.locator('[data-qa-q]').first.input_value() == '심장은 완전히 괜찮은 건가요?')
    phi = page.input_value('#phiText')
    check('정상(개): 치료 목적 대신 정상 심장 관리 목적', '지금처럼 건강한 생활' in phi and '심장병이 진행하는 속도' not in phi, phi[:120])

    check('정상(개): 보고서 병기 배지 정상', fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == '정상', fr.locator('[data-testid=heart-stage-chip]').inner_text())
    check('정상(개): 보고서 제목에 병명 없음', fr.locator('h1').inner_text() == '정상이의 심장 검사 결과', fr.locator('h1').inner_text())
    vtext = fr.locator('[data-testid=heart-verdict]').inner_text()
    check('정상(개): 판정 카드 — 정상 범위 요약', '심장 구조와 기능이 정상 범위입니다' in vtext and '심장병을 의심할 소견은 보이지 않았습니다' in vtext, vtext[:120])
    check('정상(개): 판정 카드 green', 'tone-green' in (fr.locator('[data-testid=heart-verdict]').get_attribute('class') or ''))
    check('정상(개): 수치 카드 모두 정상', '확장' not in fr.locator('.metrics').inner_text() and '저하' not in fr.locator('.metrics').inner_text(), fr.locator('.metrics').inner_text())
    check('정상(개): ACVIM·위험군 라벨 없음', 'ACVIM' not in fr.locator('html').inner_text() and '위험군' not in fr.locator('html').inner_text())
    check('정상(개): 정상 심장 그림만 (MMVD 그림 없음)', fr.locator('[data-testid=heart-figure-normal]').count() == 1 and fr.locator('[data-testid=heart-figure-mmvd]').count() == 0)
    check('정상(개): MMVD 기준표·MINE 표 없음', fr.locator('[data-testid=heart-b2-criteria], [data-testid=heart-mine-table]').count() == 0)
    check('정상(개): 단계 안내 data-stage=N · 칩 정상 green', fr.locator('[data-testid=heart-guide]').get_attribute('data-stage') == 'N'
          and fr.locator('[data-testid=heart-guide] .stage-chip').inner_text().strip() == '정상'
          and 'chip-green' in (fr.locator('[data-testid=heart-guide] .stage-chip').get_attribute('class') or ''))
    philo = fr.locator('[data-testid=heart-philosophy]').inner_text()
    check('정상(개): 철학 카드 — 정상 심장 관리 목적·서명 유지', '정상 심장 관리의 목적' in philo and '심장병 치료의 목적' not in philo
          and '— 위케어동물의료센터' in philo and '심장진료팀' not in philo, philo[:80])
    check('정상(개): Q&A 카드 3장', fr.locator('[data-testid=heart-qa]').count() == 3)
    check('정상(개): 자동 재진일 없음', not fr.locator('[data-testid=heart-next-due]').count() and not page.input_value('#manualNextDue'))
    # 자동 일정은 없어도 원장이 직접 고른 '12개월 뒤' 버튼은 그대로 표시된다
    page.click('[data-testid=due-quick-12]')
    wait_settle(page, 350)
    fr = frame_of(page)
    check('정상(개): 직접 고른 12개월 뒤 재진일은 표시', page.inner_text('#dueDisplay').strip() == '2027년 12월 (12개월 뒤)'
          and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 12월 (12개월 뒤)',
          (page.inner_text('#dueDisplay'), fr.locator('[data-testid=heart-next-due]').inner_text()))
    page.click('#clearDue')
    wait_settle(page, 350)
    fr = frame_of(page)
    check('정상(개): 재진일 지우면 다시 자동 일정 없음', not fr.locator('[data-testid=heart-next-due]').count()
          and not page.inner_text('#dueDisplay').strip() and '12개월' not in fr.locator('html').inner_text())
    check('정상(개): 수면호흡 기준 35회 유지', '1분에 35회' in fr.locator('[data-testid=heart-srr]').inner_text())
    check('정상(개): 결과표 단계 행 정상', fr.locator('[data-testid=heart-comparison] tr[data-row=stage] td').first.inner_text().strip() == '정상', fr.locator('[data-testid=heart-comparison] tr[data-row=stage]').inner_text())
    check('정상(개): 결과표에 N단계 없음', 'N단계' not in fr.locator('html').inner_text())
    check('정상(개): 1440 가로 넘침 없음', overflow(page) == 0, overflow(page))

    # 스크린샷 — 작성기(정상 선택 · 안내 편집기)
    page.locator('#guidePanel').scroll_into_view_if_needed()
    wait_settle(page, 350)
    page.screenshot(path=str(out / 'heart-normal-editor.png'))
    # 스크린샷 — 보호자용 보고서(전체 렌더)
    html_now = page.evaluate('window.__hrApp.getHtml()')
    rep = ctx.new_page()
    rep.set_viewport_size({'width': 900, 'height': 1200})
    rep.set_content(html_now.replace('href="fonts/checkup/ui.css"', 'href="' + BASE + '/fonts/checkup/ui.css"'), wait_until='load')
    rep.wait_for_timeout(700)
    rep.screenshot(path=str(out / 'heart-normal-report.png'), full_page=True)
    rep.close()

    # 동반 진단 — 정상 + 폐고혈압
    page.locator('#comorbidChips [data-comorbid="폐고혈압"]').click()
    wait_settle(page, 450)
    fr = frame_of(page)
    check('정상+폐고혈압: 진단 표시', page.evaluate('window.__hrApp.getModel().diagnosis') == '정상 + 폐고혈압', page.evaluate('window.__hrApp.getModel().diagnosis'))
    check('정상+폐고혈압: 작성기 배지', '정상 + 폐고혈압' in page.inner_text('#pvBadges'), page.inner_text('#pvBadges'))
    check('정상+폐고혈압: 회차 칩', page.locator('[data-visit-stage]').inner_text().strip() == '정상 + 폐고혈압', page.locator('[data-visit-stage]').inner_text())
    check('정상+폐고혈압: 보고서 배지', fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == '정상 + 폐고혈압')
    check('정상+폐고혈압: 보고서 제목', fr.locator('h1').inner_text() == '정상이의 심장 검사 결과 · 정상 + 폐고혈압', fr.locator('h1').inner_text())
    check('정상+폐고혈압: 동반 진단 배지', '폐고혈압' in fr.locator('[data-testid=heart-comorbid-summary]').inner_text())
    check('정상+폐고혈압: MMVD 그림 없음 · TRPH 카드 있음', fr.locator('[data-testid=heart-figure-mmvd]').count() == 0 and fr.locator('[data-testid=heart-trph-card]').count() == 1)
    with page.expect_download(timeout=8000) as dlc:
        page.click('[data-testid=btn-save-html]')
    check('정상+폐고혈압: HTML 파일명', dlc.value.suggested_filename == '정상이_심장보고서_2026-12-20_정상+폐고혈압.html', dlc.value.suggested_filename)
    page.click('[data-testid=btn-copy]')
    wait_settle(page, 400)
    copied = page.evaluate('() => navigator.clipboard.readText()')
    check('정상+폐고혈압: 카톡 단계 줄', '\n2026.12.20 · 정상 + 폐고혈압\n' in copied, copied[:140])
    check('정상+폐고혈압: 카톡에 ACVIM·위험군 없음', 'ACVIM' not in copied and '위험군' not in copied, copied[:140])
    page.locator('#comorbidChips [data-comorbid="폐고혈압"]').click()
    wait_settle(page, 450)
    check('정상: 동반 진단 해제 후 정상', page.evaluate('window.__hrApp.getModel().diagnosis') == ''
          and frame_of(page).locator('[data-testid=heart-stage-chip]').inner_text().strip() == '정상')

    # HTML 저장 — 파일명·내용·카톡 문구
    with page.expect_download(timeout=8000) as dl2:
        page.click('[data-testid=btn-save-html]')
    d2 = dl2.value
    check('정상(개): HTML 파일명 ..._정상.html', d2.suggested_filename == '정상이_심장보고서_2026-12-20_정상.html', d2.suggested_filename)
    html = d2.path().read_text(encoding='utf-8')
    check('정상(개): 저장 HTML — 정상 배지·제목', bool(re.search(r'heart-stage-chip"[^>]*>\s*정상\s*<', html))
          and '<title>정상이의 심장 검사 결과</title>' in html, html[:120])
    check('정상(개): 저장 HTML — ACVIM 없음 · 정상 관리 목적', 'ACVIM' not in html and '정상 심장 관리의 목적' in html and '심장병 치료의 목적' not in html)
    check('정상(개): 저장 HTML — 정상 그림만 · MMVD 기준 없음', 'heart-figure-normal' in html and 'heart-figure-mmvd' not in html
          and 'heart-b2-criteria' not in html and 'heart-mine-table' not in html and 'heart-prognosis' not in html)
    check('정상(개): 저장 HTML — 단계 안내 N', 'data-testid="heart-guide" data-stage="N"' in html)
    page.click('[data-testid=btn-copy]')
    wait_settle(page, 400)
    copied = page.evaluate('() => navigator.clipboard.readText()')
    check('정상(개): 카톡 단계 줄', '\n2026.12.20 · 정상\n' in copied, copied[:140])
    check('정상(개): 카톡 요약', '심장 구조와 기능이 정상 범위입니다' in copied and '정기 검진' in copied and 'ACVIM' not in copied)

    # localStorage 자동저장 → 새로고침 복원
    page.wait_for_timeout(500)
    stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
    check('정상(개): localStorage 에 stageOverride N 저장', '"stageOverride":"N"' in stored)
    page.reload(wait_until='networkidle')
    wait_settle(page, 500)
    check('정상(개): 새로고침 후 정상 복원', page.evaluate('window.__hrApp.getModel().stage') == 'N'
          and page.locator('[data-testid=guide-title]').inner_text().startswith('정상 — ')
          and page.input_value('#guideText') == gtext)

    # JSON 백업에도 그대로
    with page.expect_download(timeout=8000) as jdl:
        page.click('#extra summary')
        page.click('#btnJsonSave')
    jdata = json.loads(Path(jdl.value.path()).read_text(encoding='utf-8'))
    check('정상(개): JSON 백업에 stageOverride N', jdata['visits'][0].get('stageOverride') == 'N', jdata['visits'][0].get('stageOverride'))
    page.click('#extra summary')

    # IndexedDB 임시저장 → 새 환자 → 불러오기
    page.click('#btnTempSave')
    page.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row').first.locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    wait_settle(page, 450)
    check('정상(개): 임시저장 불러오기 — 정상·안내문 복원', page.evaluate('window.__hrApp.getModel().stage') == 'N'
          and page.locator('[data-testid=guide-title]').inner_text().startswith('정상 — ')
          and page.input_value('#guideText') == gtext and frame_of(page).locator('[data-testid=heart-stage-chip]').inner_text().strip() == '정상')

    # 고양이 정상
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    page.select_option('#pSpecies', 'cat')
    wait_settle(page, 300)
    page.fill('#pName', '정상냥')
    page.fill('#pChart', '00077701')
    page.fill('[data-field=date]', '2026-12-21')
    page.fill('[data-field=weight]', '4.30')
    page.fill('[data-field=la]', '15.0')
    page.fill('[data-field=ao]', '12.0')
    page.fill('[data-field=lvidd]', '15.5')
    page.fill('[data-field=lvids]', '9.0')
    page.fill('[data-testid=visit-wall1]', '5.1')
    page.fill('[data-testid=visit-wall2]', '4.8')
    wait_settle(page, 450)
    check('고양이: 정상 선택 전 자동 병기는 A(기존 동작 유지)', page.evaluate('window.__hrApp.getModel().stage') == 'A', page.evaluate('window.__hrApp.getModel().stage'))
    check('고양이: 정상 선택 전 HCM 예후 토글 보임', page.locator('#prognosisRow').is_visible())
    copts = [t.strip() for t in page.locator('[data-testid=guide-stage] option').all_inner_texts()]
    check('고양이: 정상 선택지 맨 앞 · HCM 선택지 없음', copts[1] == '정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)' and 'HCM' not in ' '.join(copts), copts[:3])
    page.select_option('[data-testid=guide-stage]', 'N')
    wait_settle(page, 450)
    cfr = frame_of(page)
    check('고양이 정상: 제목 — 심근병증 병명 없음', cfr.locator('h1').inner_text() == '정상냥의 심장 검사 결과', cfr.locator('h1').inner_text())
    check('고양이 정상: 보고서·작성기 배지 정상', cfr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == '정상'
          and page.locator('[data-testid=pv-stage]').inner_text().strip() == '정상' and 'HCM' not in page.inner_text('#pvBadges'))
    check('고양이 정상: HCM 예후 토글 숨김 · 예후 카드 없음', page.locator('#prognosisRow').is_hidden() and cfr.locator('[data-testid=heart-prognosis]').count() == 0)
    check('고양이 정상: HCM 참고 기준 없음 · 정상 그림만', cfr.locator('[data-testid=heart-hcm-criteria]').count() == 0
          and cfr.locator('[data-testid=heart-figure-normal]').count() == 1 and cfr.locator('[data-testid=heart-figure-mmvd]').count() == 0)
    cg = page.input_value('#guideText')
    check('고양이 정상: 기본 안내 멘트 — 12개월 자동 일정 없음', '심근 두께와 좌심방 크기, 수축 기능이 모두 정상 범위' in cg
          and '심근병증을 의심할 소견' in cg and '정기적으로 심장 소리를 확인' in cg and '12개월' not in cg, cg[:160])
    cqa = ' '.join(cfr.locator('[data-testid=heart-qa]').all_inner_texts())
    check('고양이 정상: Q&A — 별도 심장 재검 필요 없음 · 12개월 없음',
          '별도 심장 재검은 필요하지 않습니다' in cqa and '정기 건강검진 때 심장 소리를 확인' in cqa
          and '품종·가족력상 위험이 있거나 변화가 보이면' in cqa and '12개월' not in cqa, cqa[-160:])
    check('고양이 정상: 보고서 전체에 12개월 자동 일정 없음', '12개월' not in cfr.locator('html').inner_text())
    check('고양이 정상: 안내 편집기 제목', page.locator('[data-testid=guide-title]').inner_text().startswith('정상 — '))
    check('고양이 정상: 수면호흡 30회 유지', '1분에 30회' in cfr.locator('[data-testid=heart-srr]').inner_text())
    cphi = page.input_value('#phiText')
    check('고양이 정상: 정상 심장 관리 목적', '지금처럼 건강한 생활' in cphi and '고양이는 아파도 티를 잘 내지 않습니다' in cphi and '심장병이 진행하는 속도' not in cphi, cphi[:120])
    cphilo = cfr.locator('[data-testid=heart-philosophy]').inner_text()
    check('고양이 정상: 철학 카드 — 정상 심장 관리 목적', '정상 심장 관리의 목적' in cphilo and '심장병 치료의 목적' not in cphilo)
    check('고양이 정상: 고양이 인용구 유지', cfr.locator('[data-testid=heart-cat-quote]').count() == 1)
    check('고양이 정상: 심벽 두께 정상 안내', '정상 범위입니다' in cfr.locator('[data-testid=heart-verdict]').inner_text())
    with page.expect_download(timeout=8000) as cdl:
        page.click('[data-testid=btn-save-html]')
    check('고양이 정상: HTML 파일명 ..._정상.html', cdl.value.suggested_filename == '정상냥_심장보고서_2026-12-21_정상.html', cdl.value.suggested_filename)
    page.select_option('[data-testid=guide-stage]', 'B1')
    wait_settle(page, 450)
    check('고양이: 정상에서 다른 병기로 돌아가면 기존 동작 복귀', page.locator('#prognosisRow').is_visible()
          and '비대성 심근증(HCM)' in frame_of(page).locator('h1').inner_text()
          and frame_of(page).locator('[data-testid=heart-guide]').get_attribute('data-stage') == 'B1')
    w.clean('정상 병기')
    ctx.close()


def check_drafts_done(browser):
    print('18) 임시저장 완료·발송 완료 표시 — 완료 → 📨 발송 완료 → 발송 취소 → 완료 취소 · 발송 대기 우선 정렬 · 필터·검색·새로고침')
    out = Path('/workspace/downloads')
    out.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, accept_downloads=True)
    page = ctx.new_page()
    page.set_default_timeout(7000)
    w = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 350)
    page.uncheck('#keepHistory')

    def flat(text):
        return re.sub(r'\s+', ' ', text).strip()

    def flt(key):
        return page.locator(f'.draft-filter[data-filter={key}]')

    def secs():
        return page.locator('.draft-list .draft-section')

    def sec(kind):
        return page.locator(f'.draft-section[data-section={kind}]')

    def sec_head(kind):
        return flat(sec(kind).locator('.draft-section-head').inner_text())

    def chips():
        return [flat(flt(k).inner_text()) for k in ('all', 'pending', 'sent', 'open')]

    def done_names():
        return [t.split(' · ')[0].strip() for t in sec('done').locator('.draft-row strong').all_inner_texts()]

    for name, chart, date in [('완료환자', '00010001', '2026-12-10'), ('작성환자', '00010002', '2026-12-11'), ('발송환자', '00010003', '2026-12-12')]:
        page.fill('#pName', name)
        page.fill('#pChart', chart)
        page.fill('[data-field=date]', date)
        page.fill('[data-field=la]', '20.0')
        page.fill('[data-field=ao]', '14.0')
        page.select_option('#guideStage', 'B1')
        wait_settle(page, 300)
        page.click('#btnTempSave')
        page.wait_for_selector('#cloudDialog[open]')
        close_cloud_login(page)
        wait_settle(page, 400)
    check('완료 표시: 초안 3건 저장', page.inner_text('#tempCount') == '3', page.inner_text('#tempCount'))

    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    wait_settle(page, 350)
    check('완료 표시: 필터 칩 — 전체/발송 대기/발송 완료/작성 중',
          chips() == ['전체 3', '발송 대기 0', '발송 완료 0', '작성 중 3'], chips())
    check('완료 표시: 초기 행 — 완료 버튼 · 배지·발송 버튼 없음', page.locator('.draft-row [data-testid=draft-done]').first.inner_text().strip() == '완료'
          and page.locator('.draft-row [data-testid=draft-done-badge]').count() == 0
          and page.locator('.draft-row [data-testid=draft-sent]').count() == 0)
    check('구역 분리: 완료 0건이면 전체 보기에서 완료 구역 숨김', sec('done').count() == 0 and secs().count() == 1
          and sec('open').get_attribute('data-testid') == 'draft-open-section', secs().count())
    check('구역 분리: 작성 중 머리글 — 📝 작성 중 (3건)', sec_head('open') == '📝 작성 중 (3건)', sec_head('open'))
    check('구역 분리: 작성 중 구역에 세 행', sec('open').locator('.draft-row').count() == 3)

    # 완료 → ✅ 완료 · 발송 가능 (발송 대기)
    page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-done]').click()
    wait_settle(page, 450)
    done_row = page.locator('.draft-row', has_text='작성환자')
    check('완료 표시: 완료 버튼 → 배지 표시', done_row.locator('[data-testid=draft-done-badge]').inner_text().strip() == '✅ 완료 · 발송 가능'
          and 'is-done' in (done_row.get_attribute('class') or ''), done_row.inner_text()[:120])
    check('완료 표시: 완료된 행 — 버튼 라벨 완료 취소 · 발송 완료 버튼', done_row.locator('[data-testid=draft-done]').inner_text().strip() == '완료 취소'
          and done_row.locator('[data-testid=draft-sent]').inner_text().strip() == '발송 완료'
          and done_row.locator('[data-testid=draft-sent-badge]').count() == 0)
    check('완료 표시: 카운트 갱신', chips() == ['전체 3', '발송 대기 1', '발송 완료 0', '작성 중 2'], chips())
    check('완료 표시: 완료 행 배경 구분', done_row.evaluate('el => getComputedStyle(el).backgroundColor') in ('rgb(237, 248, 242)', 'rgb(224, 242, 232)'), done_row.evaluate('el => getComputedStyle(el).backgroundColor'))
    check('구역 분리: 완료 구역이 위 · 작성 중 구역이 아래',
          [secs().nth(i).get_attribute('data-section') for i in range(2)] == ['done', 'open'],
          [secs().nth(i).get_attribute('data-section') for i in range(2)])
    check('구역 분리: 완료 머리글 — ✅ 완료 · 발송 가능 (1건)', sec_head('done') == '✅ 완료 · 발송 가능 (1건)', sec_head('done'))
    head_bg = sec('done').locator('.draft-section-head').evaluate('el => getComputedStyle(el).backgroundColor')
    sec_border = sec('done').evaluate('el => getComputedStyle(el).borderTopColor')
    check('구역 분리: 완료 구역 초록 머리글 · 초록 테두리', head_bg == 'rgb(217, 242, 229)' and sec_border == 'rgb(147, 209, 181)', (head_bg, sec_border))

    # 두 번째 완료 → 모두 발송 대기
    page.locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-done]').click()
    wait_settle(page, 450)
    check('발송 대기 2건 — 모두 ✅ 배지 · 발송 완료 버튼', sec_head('done') == '✅ 완료 · 발송 가능 (2건)'
          and sec('done').locator('[data-testid=draft-done-badge]').count() == 2
          and sec('done').locator('[data-testid=draft-sent]').count() == 2
          and chips() == ['전체 3', '발송 대기 2', '발송 완료 0', '작성 중 1'], chips())

    # 발송 완료 — 발송환자 행에 발송 완료 버튼
    sent_row = page.locator('.draft-row', has_text='발송환자')
    sent_row.locator('[data-testid=draft-sent]').click()
    wait_settle(page, 450)
    sent_row = page.locator('.draft-row', has_text='발송환자')
    check('발송 완료: 📨 발송 완료 배지 · is-sent · data-sent', sent_row.locator('[data-testid=draft-sent-badge]').inner_text().strip().startswith('📨 발송 완료')
          and 'is-sent' in (sent_row.get_attribute('class') or '') and sent_row.get_attribute('data-sent') == 'true'
          and sent_row.locator('[data-testid=draft-done-badge]').count() == 0, sent_row.inner_text()[:140])
    check('발송 완료: 버튼 라벨 발송 취소 · 완료 취소 유지', sent_row.locator('[data-testid=draft-sent]').inner_text().strip() == '발송 취소'
          and sent_row.locator('[data-testid=draft-done]').inner_text().strip() == '완료 취소')
    check('발송 완료: 칩 갱신 — 발송 대기 1 / 발송 완료 1', chips() == ['전체 3', '발송 대기 1', '발송 완료 1', '작성 중 1'], chips())
    check('발송 대기 우선 정렬 — 완료 칸 [작성환자(대기), 발송환자(발송 완료)]', done_names() == ['작성환자', '발송환자'], done_names())
    check('발송 완료 행 배경 — 차분한 회색·파란 톤', sent_row.evaluate('el => getComputedStyle(el).backgroundColor') in ('rgb(241, 244, 248)', 'rgb(229, 236, 244)'),
          sent_row.evaluate('el => getComputedStyle(el).backgroundColor'))
    check('발송 대기 행은 여전히 초록 · 발송 완료 버튼', page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent]').inner_text().strip() == '발송 완료'
          and page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent-badge]').count() == 0)

    # 필터 칩 — 발송 대기 / 발송 완료 / 작성 중 / 전체
    flt('pending').click()
    wait_settle(page, 250)
    check('발송 대기 필터: 완료 구역만 · 작성환자 1건', secs().count() == 1 and sec('done').count() == 1 and page.locator('.draft-row').count() == 1
          and '작성환자' in page.inner_text('.draft-list') and flt('pending').get_attribute('aria-pressed') == 'true')
    flt('sent').click()
    wait_settle(page, 250)
    check('발송 완료 필터: 완료 구역만 · 발송환자 1건', secs().count() == 1 and sec('done').count() == 1 and page.locator('.draft-row').count() == 1
          and '발송환자' in page.inner_text('.draft-list') and flt('sent').get_attribute('aria-pressed') == 'true')
    flt('open').click()
    wait_settle(page, 250)
    check('작성 중 필터: 작성 중 구역만 · 완료환자 1건', secs().count() == 1 and sec('open').count() == 1 and page.locator('.draft-row').count() == 1
          and '완료환자' in page.inner_text('.draft-list'))
    flt('all').click()
    wait_settle(page, 250)
    check('전체 필터: 두 구역 3건 · 완료 (2건) · 작성 중 (1건)', page.locator('.draft-row').count() == 3 and secs().count() == 2
          and sec_head('done') == '✅ 완료 · 발송 가능 (2건)' and sec_head('open') == '📝 작성 중 (1건)')

    # 검색어 — 완료 항목에만 걸리면 완료 구역만, 작성 중에만 걸리면 작성 중 구역만
    page.fill('.draft-search', '발송환자')
    wait_settle(page, 300)
    check('검색(발송 완료만 일치): 완료 구역만 · 머리글 1건', sec('done').count() == 1 and sec('open').count() == 0
          and page.locator('.draft-row').count() == 1 and sec_head('done') == '✅ 완료 · 발송 가능 (1건)', sec_head('done'))
    page.fill('.draft-search', '작성환자')
    wait_settle(page, 300)
    check('검색(발송 대기만 일치): 완료 구역만 · 머리글 1건', sec('done').count() == 1 and sec('open').count() == 0
          and page.locator('.draft-row').count() == 1 and sec_head('done') == '✅ 완료 · 발송 가능 (1건)')
    page.fill('.draft-search', '완료환자')
    wait_settle(page, 300)
    check('검색(작성 중만 일치): 작성 중 구역만 · 머리글 1건', sec('open').count() == 1 and sec('done').count() == 0
          and page.locator('.draft-row').count() == 1 and sec_head('open') == '📝 작성 중 (1건)', sec_head('open'))
    page.fill('.draft-search', '없는환자이름')
    wait_settle(page, 300)
    check('검색(일치 없음): 구역 없이 안내 문구', secs().count() == 0 and page.locator('.draft-empty').inner_text().strip() == '검색 결과가 없습니다.',
          page.inner_text('.draft-list')[:80])
    page.fill('.draft-search', '')
    wait_settle(page, 300)
    check('검색 지우면 두 구역 복귀', secs().count() == 2 and page.locator('.draft-row').count() == 3)

    page.screenshot(path=str(out / 'heart-done-section.png'))
    page.screenshot(path=str(out / 'heart-drafts-done-badge.png'))
    page.click('#draftDialog [data-act=close]')

    # 새로고침 후 유지 (IndexedDB 색인)
    page.reload(wait_until='networkidle')
    wait_settle(page, 450)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    wait_settle(page, 350)
    done_row = page.locator('.draft-row', has_text='작성환자')
    check('완료 표시: 새로고침 후 유지', done_row.locator('[data-testid=draft-done-badge]').count() == 1
          and 'is-done' in (done_row.get_attribute('class') or '') and done_row.locator('[data-testid=draft-done]').inner_text().strip() == '완료 취소')
    check('발송 완료: 새로고침 후 유지 — 📨 발송 완료 배지 · 발송 취소', page.locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-sent-badge]').inner_text().strip().startswith('📨 발송 완료')
          and page.locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-sent]').inner_text().strip() == '발송 취소')
    check('완료·발송 칩 새로고침 후 유지', chips() == ['전체 3', '발송 대기 1', '발송 완료 1', '작성 중 1'], chips())
    check('구역 분리: 새로고침 후에도 완료 구역이 위 · 발송 대기 우선', secs().count() == 2 and done_names() == ['작성환자', '발송환자']
          and sec_head('done') == '✅ 완료 · 발송 가능 (2건)', (sec_head('done'), done_names()))

    # 발송 취소 → 발송 대기로 되돌아감
    sec('done').locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-sent]').click()
    wait_settle(page, 450)
    unsent = page.locator('.draft-row', has_text='발송환자')
    check('발송 취소: 배지 사라지고 ✅ 완료 · 발송 가능 · 버튼 발송 완료', unsent.locator('[data-testid=draft-sent-badge]').count() == 0
          and unsent.locator('[data-testid=draft-done-badge]').inner_text().strip() == '✅ 완료 · 발송 가능'
          and unsent.locator('[data-testid=draft-sent]').inner_text().strip() == '발송 완료'
          and 'is-sent' not in (unsent.get_attribute('class') or ''))
    check('발송 취소: 칩 — 발송 대기 2 / 발송 완료 0', chips() == ['전체 3', '발송 대기 2', '발송 완료 0', '작성 중 1'], chips())

    # 다시 발송 완료 → 발송 대기 아래로 이동
    page.locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-sent]').click()
    wait_settle(page, 450)
    check('다시 발송 완료: 발송 대기 [작성환자] 아래 [발송환자]', done_names() == ['작성환자', '발송환자']
          and chips() == ['전체 3', '발송 대기 1', '발송 완료 1', '작성 중 1'], (done_names(), chips()))

    # 완료 취소 — 발송 대기 행(작성환자)을 작성 중으로
    sec('done').locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-done]').click()
    wait_settle(page, 450)
    undone = page.locator('.draft-row', has_text='작성환자')
    check('완료 취소: 배지 사라짐 · 버튼 완료 · 작성 중 구역으로', undone.locator('[data-testid=draft-done-badge]').count() == 0
          and undone.locator('[data-testid=draft-done]').inner_text().strip() == '완료'
          and sec('open').locator('.draft-row', has_text='작성환자').count() == 1
          and sec_head('done') == '✅ 완료 · 발송 가능 (1건)' and sec_head('open') == '📝 작성 중 (2건)', (sec_head('done'), sec_head('open')))
    check('완료 취소: 칩 — 발송 대기 0 / 발송 완료 1 / 작성 중 2', chips() == ['전체 3', '발송 대기 0', '발송 완료 1', '작성 중 2'], chips())

    # 완료 취소 — 발송 완료 행(발송환자)도 done:false, sent:false 로 작성 중으로
    sec('done').locator('.draft-row', has_text='발송환자').locator('[data-testid=draft-done]').click()
    wait_settle(page, 450)
    check('발송 완료 행 완료 취소: 완료 구역 사라짐 · 작성 중 (3건)', sec('done').count() == 0 and secs().count() == 1
          and sec_head('open') == '📝 작성 중 (3건)' and page.locator('[data-testid=draft-sent-badge]').count() == 0
          and chips() == ['전체 3', '발송 대기 0', '발송 완료 0', '작성 중 3'], chips())

    # 완료 → 발송 완료로 만든 뒤, 다시 저장해도 발송 완료 유지
    page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-done]').click()
    wait_settle(page, 400)
    page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent]').click()
    wait_settle(page, 400)
    check('재저장 준비: 작성환자 발송 완료', page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent-badge]').count() == 1)
    page.click('#draftDialog [data-act=close]')
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    wait_settle(page, 350)
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row', has_text='작성환자').locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    wait_settle(page, 400)
    page.click('#btnTempSave')
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    wait_settle(page, 500)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    wait_settle(page, 350)
    check('완료·발송 표시: 발송 완료된 초안을 다시 저장해도 발송 완료 유지',
          page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent-badge]').count() == 1
          and page.locator('.draft-row', has_text='작성환자').locator('[data-testid=draft-sent]').inner_text().strip() == '발송 취소'
          and page.inner_text('#tempCount') == '3', page.locator('.draft-row', has_text='작성환자').inner_text()[:120])
    check('구역 분리: 다시 저장 뒤에도 완료 구역(발송 완료)에', sec('done').locator('.draft-row', has_text='작성환자').count() == 1
          and sec_head('done') == '✅ 완료 · 발송 가능 (1건)', sec_head('done'))
    page.click('#draftDialog [data-act=close]')
    w.clean('임시저장 완료 표시')
    ctx.close()


def check_verdict_edit(browser):
    print('19) 02 이번 검사에서 확인한 점 문구 직접 편집 — 자동 문구 불러와 수정·실시간 반영·복원·저장')
    out = Path('/workspace/downloads')
    out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='wc-heart-verdict-'))
    ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    page = ctx.new_page()
    page.set_default_timeout(8000)
    w = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 400)
    page.uncheck('#keepHistory')

    # 원장님 스크린샷과 같은 상태 — 자동 판정 불가(′-′) + 동반 진단 폐고혈압 · 삼첨판 부전
    page.fill('#pName', '흑동이')
    page.fill('#pChart', '00055500')
    page.fill('#pBreed', '푸들')
    page.select_option('#pSex', 'F')
    page.fill('#pAgeText', '12세')
    page.fill('[data-testid=visit-date]', '2026-11-03')
    page.fill('[data-field=weight]', '3.50')
    page.fill('[data-field=la]', '16.0')
    page.fill('[data-field=ao]', '13.0')
    page.fill('[data-field=lvidd]', '18.0')
    page.fill('[data-field=lvids]', '9.0')
    page.locator('[data-visit] [data-field=phGrade]').select_option('중간')
    page.locator('[data-visit] [data-field=trPresent]').check()
    wait_settle(page, 500)

    fr = frame_of(page)
    auto = page.evaluate('''() => { const m = window.__hrApp.getModel(); const b = m.verdictBase;
        return { lead: b.headline, body: b.paragraphs.join('\\n\\n'), bullets: b.points.join('\\n') }; }''')
    check('편집: 자동 판정 불가 + 동반 진단 상태', page.evaluate('window.__hrApp.getModel().stage') == '-'
          and page.evaluate('window.__hrApp.getModel().diagnosis') == '폐고혈압 + 삼첨판 부전',
          page.evaluate('window.__hrApp.getModel().diagnosis'))
    check('편집: 구역 보임 — 02 이번 검사에서 확인한 점 문구 편집', page.locator('#verdictEditor').is_visible()
          and '이번 검사에서 확인한 점 문구 편집' in page.inner_text('#verdictEditTitle'))
    check('편집: 초기 요약 placeholder = 자동 요약', page.get_attribute('#verdictLead', 'placeholder') == auto['lead'], auto['lead'][:60])
    check('편집: 초기 본문 placeholder = 자동 본문(빈 줄 문단)', page.get_attribute('#verdictBody', 'placeholder') == auto['body'])
    check('편집: 초기 체크 placeholder = 자동 체크(한 줄 하나)', page.get_attribute('#verdictBullets', 'placeholder') == auto['bullets'])
    check('편집: 초기 입력칸 비어 있음', page.input_value('#verdictLead') == '' and page.input_value('#verdictBody') == '' and page.input_value('#verdictBullets') == '')
    check('편집: 초기 상태 자동 문구 · 배지·복원 버튼 숨김', page.inner_text('#verdictState').strip() == '자동 문구'
          and page.locator('[data-ve-badge=lead]').is_hidden() and page.locator('[data-ve-restore=lead]').is_hidden())
    check('편집: 병기 미선택(자동 판정 불가)에서도 버튼 사용 가능', page.locator('#btnVerdictLoad').is_enabled())
    check('편집: 미리보기 02 자동 요약', fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == auto['lead'])
    auto_paras = auto['body'].split('\n\n')
    auto_points = auto['bullets'].split('\n')
    check('편집: 미리보기 02 자동 본문 문단', [t.strip() for t in fr.locator('[data-testid=heart-verdict] p:not(.lead):not(.submeta)').all_inner_texts()] == auto_paras)
    check('편집: 미리보기 02 자동 체크 항목', [t.strip() for t in fr.locator('[data-testid=heart-verdict] .points li').all_inner_texts()] == auto_points)

    # 병기와 무관하게 언제든 수정 가능 — 정상(N)·A~D·HCM 모두
    stage_opts = page.evaluate("Array.from(document.querySelectorAll('#guideStage option')).map(o => o.value).filter(Boolean)")
    check('편집: 병기 선택지 7종(정상·A~D·HCM)', stage_opts == ['N', 'A', 'B1', 'B2', 'C', 'D', 'HCM'], stage_opts)
    for st in stage_opts:
        page.select_option('#guideStage', st)
        wait_settle(page, 260)
        ph = page.get_attribute('#verdictLead', 'placeholder') or ''
        page.fill('#verdictLead', f'병기 {st} 직접 요약')
        wait_settle(page, 240)
        reflected = fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == f'병기 {st} 직접 요약'
        check(f'편집: 병기 {st} — 수정 가능 · 실시간 반영', bool(ph) and page.locator('#verdictLead').is_editable() and reflected, (st, ph[:20], reflected))
        page.click('[data-ve-restore=lead]')
        wait_settle(page, 200)
        check(f'편집: 병기 {st} — 복원 후 자동 요약', fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip()
              == (page.get_attribute('#verdictLead', 'placeholder') or ''))
    page.select_option('#guideStage', '')
    wait_settle(page, 350)
    check('편집: 병기 자동 판정으로 복귀', page.evaluate('window.__hrApp.getModel().stage') == '-')

    # 자동 문구 불러와 수정 — 지금 자동 문구를 입력칸에 그대로 채운다
    page.click('#btnVerdictLoad')
    wait_settle(page, 300)
    check('편집: 자동 문구 불러와 수정 — 세 칸 모두 자동 문구로 채움',
          page.input_value('#verdictLead') == auto['lead']
          and page.input_value('#verdictBody') == auto['body']
          and page.input_value('#verdictBullets') == auto['bullets'])
    check('편집: 불러온 뒤 직접 작성 배지 · 상태 3/3', page.inner_text('#verdictState').strip() == '직접 작성 3/3'
          and page.locator('[data-ve-badge=lead]').is_visible() and page.locator('[data-ve-restore=bullets]').is_visible())

    # 직접 작성 — 요약(HTML·줄바꿈 포함) · 본문(빈 줄 문단) · 체크(한 줄 하나)
    lead_lines = ['이번 검사에서는 <b>심장</b> 상태를 지켜봐야 합니다.', '보호자와 함께 천천히 확인해 주세요.']
    lead_custom = '\n'.join(lead_lines)
    body_paras = ['첫째 문단입니다. 좌심방은 지켜보겠습니다.', '둘째 문단입니다.']
    body_custom = '\n\n'.join(body_paras)
    bullets_custom = ['첫째 체크 항목', '둘째 체크 항목']
    bullets_custom_text = '\n'.join(bullets_custom)
    page.fill('#verdictLead', lead_custom)
    wait_settle(page, 260)
    lead_html = fr.locator('[data-testid=heart-verdict] .lead').inner_html()
    check('편집: 요약 실시간 반영 — HTML 이스케이프', '&lt;b&gt;심장&lt;/b&gt;' in lead_html and '<b>' not in lead_html, lead_html[:140])
    check('편집: 요약 줄바꿈 → <br>', lead_html.count('<br>') == 1
          and [t.strip() for t in fr.locator('[data-testid=heart-verdict] .lead').inner_text().split('\n')] == lead_lines, lead_html[:160])
    page.fill('#verdictBody', body_custom)
    page.fill('#verdictBullets', bullets_custom_text)
    wait_settle(page, 300)
    vparas = [t.strip() for t in fr.locator('[data-testid=heart-verdict] p:not(.lead):not(.submeta)').all_inner_texts()]
    check('편집: 본문 실시간 반영 — 빈 줄로 두 문단', vparas == body_paras, vparas)
    check('편집: 본문이 자동 문단 대체', auto_paras[0][:18] not in fr.locator('[data-testid=heart-verdict]').inner_text())
    vpoints = [t.strip() for t in fr.locator('[data-testid=heart-verdict] .points li').all_inner_texts()]
    check('편집: 체크 항목 실시간 반영 — 한 줄에 하나', vpoints == bullets_custom, vpoints)
    check('편집: 세 칸 상태 배지 직접 작성 3/3', page.inner_text('#verdictState').strip() == '직접 작성 3/3')

    # 스크린샷 — 편집칸 + 오른쪽 미리보기에 수정 문구가 즉시 반영된 1440 화면
    fr.locator('[data-testid=heart-verdict]').evaluate('el => { el.scrollIntoView({block: "start"}); el.ownerDocument.defaultView.scrollBy(0, -44); }')
    page.locator('#verdictEditor').scroll_into_view_if_needed()
    page.evaluate('() => window.scrollBy(0, -84)')
    page.wait_for_timeout(2600)  # 토스트가 사라진 뒤
    page.screenshot(path=str(out / 'heart-verdict-edit.png'))

    # HTML 저장 · 카톡 요약
    with page.expect_download(timeout=8000) as dl:
        page.click('[data-testid=btn-save-html]')
    html = Path(dl.value.path()).read_text(encoding='utf-8')
    check('편집: HTML 저장 — 직접 요약(이스케이프·줄바꿈) 포함', '&lt;b&gt;심장&lt;/b&gt;' in html and lead_lines[1] in html and '<br>' in html)
    check('편집: HTML 저장 — 직접 본문 두 문단', f'<p>{body_paras[0]}</p>' in html and f'<p>{body_paras[1]}</p>' in html)
    check('편집: HTML 저장 — 직접 체크 두 항목', f'<li>{bullets_custom[0]}</li><li>{bullets_custom[1]}</li>' in html)
    check('편집: HTML 저장 — 자동 문구로 대체 안 됨', auto['lead'] not in html and auto_paras[0] not in html)
    page.click('[data-testid=btn-copy]')
    wait_settle(page, 400)
    copied = page.evaluate('() => navigator.clipboard.readText()')
    check('편집: 카톡 요약 — 직접 문구·체크 반영', lead_lines[0] in copied and body_paras[0] in copied and '• 첫째 체크 항목' in copied, copied[:220])

    # localStorage 자동저장 → 새로고침 복원
    page.wait_for_timeout(500)
    stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
    check('편집: localStorage 에 verdictEdit 저장', '"verdictEdit"' in stored and '보호자와 함께 천천히' in stored and '첫째 체크 항목' in stored)
    page.reload(wait_until='networkidle')
    wait_settle(page, 600)
    fr = frame_of(page)
    check('편집: 새로고침 후 입력칸 복원', page.input_value('#verdictLead') == lead_custom and page.input_value('#verdictBody') == body_custom
          and page.input_value('#verdictBullets') == bullets_custom_text)
    check('편집: 새로고침 후 미리보기 반영 유지', '&lt;b&gt;심장&lt;/b&gt;' in fr.locator('[data-testid=heart-verdict] .lead').inner_html()
          and [t.strip() for t in fr.locator('[data-testid=heart-verdict] p:not(.lead):not(.submeta)').all_inner_texts()] == body_paras
          and [t.strip() for t in fr.locator('[data-testid=heart-verdict] .points li').all_inner_texts()] == bullets_custom)
    check('편집: 새로고침 후 배지 직접 작성 3/3', page.inner_text('#verdictState').strip() == '직접 작성 3/3')

    # JSON 백업 → 새 환자 → JSON 불러오기
    with page.expect_download(timeout=8000) as jdl:
        page.click('#extra summary')
        page.click('#btnJsonSave')
    jpath = tmp / jdl.value.suggested_filename
    jdl.value.save_as(str(jpath))
    jdata = json.loads(jpath.read_text(encoding='utf-8'))
    check('편집: JSON 백업에 verdictEdit', jdata.get('verdictEdit', {}).get('lead') == lead_custom
          and jdata['verdictEdit'].get('body') == body_custom and jdata['verdictEdit'].get('bullets') == bullets_custom_text)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 400)
    check('편집: 새 환자 초기화 — 입력칸 비어 있음 · 자동 문구', page.input_value('#verdictLead') == '' and page.input_value('#verdictBody') == ''
          and page.inner_text('#verdictState').strip() == '자동 문구')
    page.set_input_files('#jsonInput', str(jpath))
    wait_settle(page, 600)
    fr = frame_of(page)
    check('편집: JSON 불러오기 — 직접 문구 복원', page.input_value('#verdictLead') == lead_custom and page.input_value('#verdictBody') == body_custom
          and page.input_value('#verdictBullets') == bullets_custom_text
          and '&lt;b&gt;심장&lt;/b&gt;' in fr.locator('[data-testid=heart-verdict] .lead').inner_html())

    # IndexedDB 임시저장 → 새 환자 → 불러오기
    page.click('#btnTempSave')
    page.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    wait_settle(page, 300)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row').first.locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    wait_settle(page, 500)
    fr = frame_of(page)
    check('편집: 임시저장 불러오기 — 직접 문구 복원', page.input_value('#verdictLead') == lead_custom and page.input_value('#verdictBody') == body_custom
          and page.input_value('#verdictBullets') == bullets_custom_text
          and '&lt;b&gt;심장&lt;/b&gt;' in fr.locator('[data-testid=heart-verdict] .lead').inner_html())

    # 칸별 자동 문구로 복원 — 나머지 칸·미리보기는 유지
    page.locator('#verdictEditor [data-ve-restore=lead]').click()
    wait_settle(page, 320)
    check('편집: 요약 칸만 자동 문구로 복원', page.input_value('#verdictLead') == ''
          and (page.get_attribute('#verdictLead', 'placeholder') or '') == auto['lead']
          and fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == auto['lead'])
    check('편집: 요약 복원 후 나머지 두 칸 유지 · 상태 2/3', page.input_value('#verdictBody') == body_custom
          and page.input_value('#verdictBullets') == bullets_custom_text
          and page.inner_text('#verdictState').strip() == '직접 작성 2/3'
          and page.locator('[data-ve-badge=lead]').is_hidden() and page.locator('[data-ve-badge=body]').is_visible())
    check('편집: 요약 복원 후 미리보기 본문·체크 유지', [t.strip() for t in fr.locator('[data-testid=heart-verdict] p:not(.lead):not(.submeta)').all_inner_texts()] == body_paras
          and [t.strip() for t in fr.locator('[data-testid=heart-verdict] .points li').all_inner_texts()] == bullets_custom)

    # 본문을 비워 두면 자동 문구로 돌아간다
    page.fill('#verdictBody', '')
    wait_settle(page, 320)
    check('편집: 본문을 비우면 자동 문단 유지', page.input_value('#verdictBody') == ''
          and [t.strip() for t in fr.locator('[data-testid=heart-verdict] p:not(.lead):not(.submeta)').all_inner_texts()] == auto_paras)
    check('편집: 본문 비운 뒤 상태 1/3', page.inner_text('#verdictState').strip() == '직접 작성 1/3')

    # 자동 문구 불러와 수정 — 빈 칸만 채우고 직접 작성한 칸은 지킨다
    page.click('#btnVerdictLoad')
    wait_settle(page, 320)
    check('편집: 자동 문구 불러와 수정 — 빈 칸만 채우고 직접 작성 칸 유지',
          page.input_value('#verdictLead') == auto['lead'] and page.input_value('#verdictBody') == auto['body']
          and page.input_value('#verdictBullets') == bullets_custom_text)

    # 병기별 안내를 꺼도 02 카드·편집 구역은 그대로 쓸 수 있다
    page.uncheck('#guideOn')
    wait_settle(page, 380)
    fr = frame_of(page)
    check('편집: 안내 포함 해제 — 02 카드 유지 · 편집 구역 사용 가능', fr.locator('[data-testid=heart-verdict]').count() == 1
          and fr.locator('[data-testid=heart-guide]').count() == 0 and page.locator('#verdictEditor').is_visible()
          and page.locator('#verdictLead').is_editable())
    page.fill('#verdictLead', '안내 꺼진 상태에서도 직접 수정')
    wait_settle(page, 280)
    check('편집: 안내 포함 해제 상태 — 직접 수정 실시간 반영',
          fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == '안내 꺼진 상태에서도 직접 수정')
    page.check('#guideOn')
    wait_settle(page, 380)

    # 기본 문구 복원 — 이 구역도 자동 문구로 깨끗하게 초기화
    page.fill('#verdictBody', '되돌릴 본문입니다.')
    wait_settle(page, 280)
    page.click('[data-testid=btn-guide-reset]')
    wait_settle(page, 420)
    fr = frame_of(page)
    check('편집: 기본 문구 복원 — 02 편집 세 칸 모두 자동 문구로 초기화',
          page.input_value('#verdictLead') == '' and page.input_value('#verdictBody') == '' and page.input_value('#verdictBullets') == ''
          and page.inner_text('#verdictState').strip() == '자동 문구'
          and fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == auto['lead'])
    check('편집: 기본 문구 복원 후 미리보기 자동 체크 항목',
          [t.strip() for t in fr.locator('[data-testid=heart-verdict] .points li').all_inner_texts()] == auto_points)
    check('편집: 기본 문구 복원 후 배지·복원 버튼 모두 숨김', page.locator('[data-ve-badge]').first.is_hidden()
          and page.locator('[data-ve-restore]').first.is_hidden())
    page.wait_for_timeout(550)
    stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
    check('편집: 기본 문구 복원 후 verdictEdit 비움 저장', '"lead":""' in stored and '"body":""' in stored and '"bullets":""' in stored)

    # 병기가 정해진 상태(B1)에서도 기본 문구 복원은 02 편집 구역을 함께 비운다
    page.select_option('#guideStage', 'B1')
    wait_settle(page, 300)
    page.fill('#verdictLead', '병기 있는 상태의 직접 요약')
    wait_settle(page, 260)
    page.click('[data-testid=btn-guide-reset]')
    wait_settle(page, 420)
    fr = frame_of(page)
    check('편집: B1 기본 문구 복원 — 02 편집 세 칸도 자동 문구로 초기화', page.input_value('#verdictLead') == ''
          and page.input_value('#verdictBody') == '' and page.inner_text('#verdictState').strip() == '자동 문구'
          and fr.locator('[data-testid=heart-verdict] .lead').inner_text().strip() == (page.get_attribute('#verdictLead', 'placeholder') or ''))
    page.select_option('#guideStage', '')
    wait_settle(page, 320)

    # 좁은 화면(360) 가로 넘침 없음 · 편집 구역 사용 가능
    check('편집: 1440 가로 넘침 없음', overflow(page) == 0, overflow(page))
    page.set_viewport_size({'width': 360, 'height': 800})
    wait_settle(page, 420)
    page.locator('#verdictEditor').scroll_into_view_if_needed()
    wait_settle(page, 200)
    check('편집: 360 가로 넘침 없음', overflow(page) == 0, overflow(page))
    check('편집: 360 편집 구역 보임 · 입력 가능', page.locator('#verdictEditor').is_visible() and page.locator('#verdictLead').is_editable())
    page.screenshot(path=str(SHOT_DIR / 'heart-verdict-edit-360.png'))
    w.clean('02 확인한 점 편집')
    ctx.close()


def check_recheck_months(browser):
    print('20) 다음 재진일 — 1/3/6/12개월 뒤 버튼 · 월 단위 표시 · 기존 날짜 하위 호환')
    out = Path('/workspace/downloads')
    out.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True, locale='ko-KR')
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    page = ctx.new_page()
    page.set_default_timeout(7000)
    watch = Watch(page)
    page.goto(BASE + '/heart-report.html', wait_until='networkidle')
    page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
    page.reload(wait_until='networkidle')
    wait_settle(page, 400)
    page.uncheck('#keepHistory')

    # 검사일 2026-12-28 · B2 기준 충족 (연도 넘김 확인용)
    page.fill('#pName', '재진이')
    page.fill('#pOwner', '재진보호자')
    page.fill('#pAgeText', '9세')
    page.fill('[data-field=date]', '2026-12-28')
    page.fill('[data-field=weight]', '7.55')
    page.fill('[data-field=la]', '30.0')
    page.fill('[data-field=ao]', '15.0')
    page.fill('[data-field=lvidd]', '31.5')
    page.fill('[data-field=lvids]', '10.1')
    page.fill('[data-field=e]', '0.98')
    page.fill('[data-field=a]', '0.60')
    page.select_option('[data-field=murmurGrade]', '4')
    wait_settle(page, 400)
    fr = frame_of(page)

    check('재진일 버튼 4종 — 1/3/6/12개월 뒤',
          [page.locator(f'[data-testid=due-quick-{n}]').inner_text().strip() for n in (1, 3, 6, 12)]
          == ['1개월 뒤', '3개월 뒤', '6개월 뒤', '12개월 뒤'],
          [page.locator(f'[data-testid=due-quick-{n}]').inner_text() for n in (1, 3, 6, 12)])
    check('재진일 초기 선택 없음', not page.input_value('#manualNextDue') and not page.input_value('#manualNextMonth')
          and not page.inner_text('#dueDisplay').strip() and not fr.locator('[data-testid=heart-next-due]').count())
    check('날짜 입력은 접힘 — 토글로 열기', page.locator('#dueDateRow').is_hidden() and page.locator('#toggleDueDate').is_visible()
          and page.get_attribute('#toggleDueDate', 'aria-expanded') == 'false')
    check('재진일 버튼 한 줄 배치', page.evaluate("""() => {
        const b = Array.from(document.querySelectorAll('.due-chip')).map(x => x.getBoundingClientRect());
        return b.length === 4 && Math.abs(b[0].top - b[3].top) < 2 && b[3].right <= document.querySelector('.due-field').getBoundingClientRect().right + 1; }"""))

    # 3개월 뒤 — 2026-12 + 3 → 2027년 3월 (3개월 뒤)
    page.click('[data-testid=due-quick-3]')
    wait_settle(page, 350)
    check('3개월 뒤 버튼 눌림 표시', page.get_attribute('[data-testid=due-quick-3]', 'aria-pressed') == 'true'
          and page.get_attribute('[data-testid=due-quick-1]', 'aria-pressed') == 'false')
    check('3개월 뒤 표시 — 2027년 3월 (3개월 뒤)', page.inner_text('#dueDisplay').strip() == '2027년 3월 (3개월 뒤)', page.inner_text('#dueDisplay'))
    check('3개월 뒤 월 입력칸 2027-03', page.input_value('#manualNextMonth') == '2027-03' and not page.input_value('#manualNextDue'))
    st = page.evaluate('window.__hrApp.getState()')
    check('3개월 뒤 상태 저장', st['visits'][-1].get('manualNextDue') == '2027-03' and st['visits'][-1].get('manualNextMonths') == '3',
          st['visits'][-1].get('manualNextDue'))
    check('보고서 재진일 콜아웃 — 2027년 3월 (3개월 뒤)', fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 3월 (3개월 뒤)',
          fr.locator('[data-testid=heart-next-due]').inner_text())
    check('보고서 재진일 — 정확한 날짜 표기 없음', not re.search(r'2027\.03\.', fr.locator('[data-testid=heart-verdict]').inner_text()))
    check('모델 nextDue·nextDueLabel', page.evaluate('window.__hrApp.getModel().meta.nextDue') == '2027-03'
          and page.evaluate('window.__hrApp.getModel().meta.nextDueLabel') == '2027년 3월 (3개월 뒤)')
    check('재진일 지정 시 B2 안내 멘트에서 기간 생략', '개월' not in page.input_value('#guideText'), page.input_value('#guideText'))

    # 카톡 요약
    page.click('[data-testid=btn-copy]')
    wait_settle(page, 400)
    copied = page.evaluate('() => navigator.clipboard.readText()')
    check('카톡 요약 — 다음 재진일은 2027년 3월 (3개월 뒤)입니다.', '다음 재진일은 2027년 3월 (3개월 뒤)입니다.' in copied, copied[-120:])

    # 스크린샷 — 04 보호자 안내의 재진일 버튼·현재 선택값 + 보고서 재진일 콜아웃
    fr.locator('[data-testid=heart-next-due]').evaluate('el => el.scrollIntoView({block: "center"})')
    page.locator('#dueQuick').scroll_into_view_if_needed()
    page.evaluate('() => window.scrollBy(0, -150)')
    page.wait_for_timeout(2400)
    page.screenshot(path=str(out / 'heart-recheck-months.png'))

    # 다른 버튼 — 1개월 뒤 → 2027년 1월, 6개월 뒤 → 2027년 6월, 12개월 뒤 → 2027년 12월
    for n, want in [(1, '2027년 1월 (1개월 뒤)'), (6, '2027년 6월 (6개월 뒤)'), (12, '2027년 12월 (12개월 뒤)')]:
        page.click(f'[data-testid=due-quick-{n}]')
        wait_settle(page, 300)
        check(f'{n}개월 뒤 표시', page.inner_text('#dueDisplay').strip() == want
              and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == want,
              (page.inner_text('#dueDisplay'), fr.locator('[data-testid=heart-next-due]').inner_text()))

    # 월만 직접 입력 — (N개월 뒤) 없이 '2027년 5월'
    page.click('#toggleDueDate')
    wait_settle(page, 200)
    check('날짜 입력 펼침', page.locator('#dueDateRow').is_visible()
          and page.get_attribute('#toggleDueDate', 'aria-expanded') == 'true')
    page.fill('#manualNextMonth', '2027-05')
    wait_settle(page, 350)
    check('월 직접 입력 — 2027년 5월', page.inner_text('#dueDisplay').strip() == '2027년 5월'
          and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 5월',
          fr.locator('[data-testid=heart-next-due]').inner_text())
    check('월 직접 입력 — 개월 버튼 눌림 해제', page.locator('.due-chip[aria-pressed=true]').count() == 0)

    # 기존처럼 정확한 날짜 직접 입력 — 그대로 표시(하위 호환)
    page.fill('#manualNextDue', '2027-02-28')
    wait_settle(page, 350)
    check('정확한 날짜 직접 입력 — 2027.02.28', fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027.02.28'
          and page.inner_text('#dueDisplay').strip() == '2027.02.28' and not page.input_value('#manualNextMonth'),
          fr.locator('[data-testid=heart-next-due]').inner_text())
    check('정확한 날짜 — 상태 값 YYYY-MM-DD', page.evaluate('window.__hrApp.getState().visits.at(-1).manualNextDue') == '2027-02-28'
          and page.evaluate('window.__hrApp.getState().visits.at(-1).manualNextMonths') == '')

    # HTML 저장 — 재진일 콜아웃
    with page.expect_download(timeout=8000) as dl:
        page.click('[data-testid=btn-save-html]')
    html = dl.value.path().read_text(encoding='utf-8')
    check('HTML 저장 — 기존 날짜 재진일', 'data-testid="heart-next-due">2027.02.28<' in html)

    # 3개월 뒤로 다시 → localStorage 자동저장 → 새로고침 복원
    page.click('[data-testid=due-quick-3]')
    wait_settle(page, 400)
    page.wait_for_timeout(500)
    stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
    check('localStorage — 재진일 월·개월 저장', '"manualNextDue":"2027-03"' in stored and '"manualNextMonths":"3"' in stored)
    page.reload(wait_until='networkidle')
    wait_settle(page, 500)
    fr = frame_of(page)
    check('새로고침 후 재진일 버튼·표시 복원', page.inner_text('#dueDisplay').strip() == '2027년 3월 (3개월 뒤)'
          and page.get_attribute('[data-testid=due-quick-3]', 'aria-pressed') == 'true'
          and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 3월 (3개월 뒤)',
          (page.inner_text('#dueDisplay'), fr.locator('[data-testid=heart-next-due]').inner_text()))

    # 지우기
    page.click('#clearDue')
    wait_settle(page, 350)
    check('지우기 — 버튼·입력칸·표시 모두 비움', not page.inner_text('#dueDisplay').strip() and not page.input_value('#manualNextDue')
          and not page.input_value('#manualNextMonth') and page.locator('.due-chip[aria-pressed=true]').count() == 0
          and not fr.locator('[data-testid=heart-next-due]').count() and page.locator('#dueDateRow').is_hidden())

    # 기존 저장 초안(YYYY-MM-DD · manualNextMonths 없음) — 그대로 읽힌다
    page.evaluate("""() => {
        const s = window.__hrApp.getState();
        const v = s.visits[s.visits.length - 1];
        v.manualNextDue = '2027-02-28';
        delete v.manualNextMonths;
        localStorage.setItem('wc_heart_report_v1', JSON.stringify(s));
    }""")
    page.reload(wait_until='networkidle')
    wait_settle(page, 500)
    fr = frame_of(page)
    check('구 초안 YYYY-MM-DD 하위 호환', fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027.02.28'
          and page.input_value('#manualNextDue') == '2027-02-28' and page.inner_text('#dueDisplay').strip() == '2027.02.28'
          and page.locator('#dueDateRow').is_visible(),
          fr.locator('[data-testid=heart-next-due]').inner_text())

    # 검사일이 바뀌면 개월 버튼으로 정한 재진일도 함께 따라간다 (2026-12-28 → 2027-01-05, 3개월 뒤 → 2027년 4월)
    page.click('[data-testid=due-quick-3]')
    wait_settle(page, 350)
    page.fill('[data-field=date]', '2027-01-05')
    wait_settle(page, 400)
    check('검사일 변경 → 3개월 뒤 재계산', page.inner_text('#dueDisplay').strip() == '2027년 4월 (3개월 뒤)'
          and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 4월 (3개월 뒤)',
          (page.inner_text('#dueDisplay'), fr.locator('[data-testid=heart-next-due]').inner_text()))

    # 검사일과 같은 달은 표시하지 않는다
    page.click('#clearDue')
    wait_settle(page, 200)
    page.click('#toggleDueDate')
    wait_settle(page, 200)
    page.fill('#manualNextMonth', '2027-01')
    wait_settle(page, 350)
    check('검사일과 같은 달 — 경고·미표시', not fr.locator('[data-testid=heart-next-due]').count()
          and 'warn' in (page.get_attribute('#dueHint', 'class') or ''), page.inner_text('#dueHint'))

    # JSON 백업 → 새 환자 → 불러오기
    page.click('[data-testid=due-quick-6]')
    wait_settle(page, 350)
    with page.expect_download(timeout=8000) as jdl:
        page.click('#extra summary')
        page.click('#btnJsonSave')
    jpath = Path(jdl.value.path())
    jdata = json.loads(jpath.read_text(encoding='utf-8'))
    check('JSON 백업 — 재진일 월·개월', jdata['visits'][-1].get('manualNextDue') == '2027-07'
          and jdata['visits'][-1].get('manualNextMonths') == '6', jdata['visits'][-1].get('manualNextDue'))
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    check('새 환자 — 재진일 비움', not page.inner_text('#dueDisplay').strip())
    page.set_input_files('#jsonInput', str(jpath))
    wait_settle(page, 600)
    fr = frame_of(page)
    check('JSON 불러오기 — 재진일 복원', page.inner_text('#dueDisplay').strip() == '2027년 7월 (6개월 뒤)'
          and fr.locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 7월 (6개월 뒤)')

    # 임시저장 → 새 환자 → 불러오기
    page.click('#btnTempSave')
    page.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
    page.wait_for_selector('#cloudDialog[open]')
    close_cloud_login(page)
    page.once('dialog', lambda d: d.accept())
    page.click('#btnNew')
    wait_settle(page, 350)
    page.click('#btnTempList')
    page.wait_for_selector('.draft-row')
    page.once('dialog', lambda d: d.accept())
    page.locator('.draft-row').first.locator('[data-act=load]').click()
    page.wait_for_selector('#draftDialog', state='hidden')
    wait_settle(page, 500)
    check('임시저장 불러오기 — 재진일 복원', page.inner_text('#dueDisplay').strip() == '2027년 7월 (6개월 뒤)'
          and frame_of(page).locator('[data-testid=heart-next-due]').inner_text().strip() == '2027년 7월 (6개월 뒤)')

    # 360 모바일 — 버튼 줄바꿈·가로 넘침 없음
    page.set_viewport_size({'width': 360, 'height': 800})
    wait_settle(page, 350)
    check('360 재진일 가로 넘침 없음', overflow(page) == 0, overflow(page))
    page.locator('#dueQuick').scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOT_DIR / 'heart-recheck-months-360.png'))
    page.set_viewport_size({'width': 1440, 'height': 1000})

    watch.clean('다음 재진일 월 단위')
    ctx.close()


def run():
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='wc-heart-report-'))
    synth = tmp / 'synth_echo_overlay.png'
    make_synth_echo(synth)
    synth_wall = tmp / 'synth_echo_wall.png'
    make_synth_wall(synth_wall)

    srv = ThreadingHTTPServer(('127.0.0.1', PORT), partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM, args=['--disable-gpu'])

        # ─────────────────────────────────────────────────────
        print('1) staff.html 링크 · 검색')
        ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, accept_downloads=True)
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
        page = ctx.new_page()
        w = Watch(page)
        page.goto(BASE + '/staff.html', wait_until='load')
        wait_settle(page, 500)
        link = page.locator('.primary-tools a[href="heart-report.html"]')
        check('staff: 심장 보고서 링크 있음', link.count() == 1)
        check('staff: 링크 제목', link.count() == 1 and link.locator('b').inner_text().strip() == '심장 보고서')
        check('staff: 링크 보임', link.first.is_visible())
        check('staff: 1440 가로 넘침 없음', overflow(page) == 0, overflow(page))
        page.screenshot(path=str(SHOT_DIR / 'staff-link-1440.png'))
        # 빠른 검색 키워드
        page.fill('#staffSearch', '심초음파')
        wait_settle(page, 200)
        res = page.locator('#staffResults a')
        check('staff: 검색 "심초음파" → 심장 보고서', any('심장 보고서' in res.nth(i).inner_text() for i in range(res.count())))
        page.fill('#staffSearch', 'MINE')
        wait_settle(page, 200)
        res = page.locator('#staffResults a')
        check('staff: 검색 "MINE" → 심장 보고서', any('심장 보고서' in res.nth(i).inner_text() for i in range(res.count())))
        page.fill('#staffSearch', 'MMVD')
        wait_settle(page, 200)
        res = page.locator('#staffResults a')
        check('staff: 검색 "MMVD" → 심장 보고서', any('심장 보고서' in res.nth(i).inner_text() for i in range(res.count())))
        # 클릭하면 heart-report.html 로 이동
        page.locator('#staffResults a', has_text='심장 보고서').first.click()
        page.wait_for_url(re.compile(r'heart-report\.html'), timeout=5000)
        check('staff → heart-report 이동', page.url.endswith('/heart-report.html'))
        wait_settle(page, 500)
        w.clean('staff')

        # ─────────────────────────────────────────────────────
        print('2) 빈 작성기 → 예시 데이터 · 1440 레이아웃')
        page.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
        page.reload(wait_until='load')
        wait_settle(page, 600)
        w2 = Watch(page)
        check('페이지 제목', '심장 보고서 작성기' in page.title())
        check('초기 보고서는 새 환자', page.input_value('#pName') == '' and page.evaluate('window.__hrApp.getModel().empty'))
        check('검사 전에는 판정 없음', frame_of(page).locator('[data-testid=heart-verdict]').count() == 0)
        page.click('#openExample')
        wait_settle(page, 450)
        check('예시 데이터 배지', page.locator('[data-testid=pv-sample]').count() == 1)
        badges = page.inner_text('#pvBadges')
        check('예시: ACVIM B2 배지', 'ACVIM B2' in badges, badges)
        check('예시: MINE 6점 배지', 'MINE 6점 · 중등도' in badges, badges)
        check('예시: TR/PH 배지', 'TR/PH 기록 있음' in badges, badges)
        check('예시: 회차 2개', page.locator('[data-testid=visit-card]').count() == 2)
        check('예시: 단계 안내 기본 B2', page.locator('[data-testid=guide-title]').inner_text().startswith('ACVIM B2'))
        check('예시: Q&A 3장', page.locator('#qaList .qa-edit').count() == 3)
        check('1440 가로 넘침 없음', overflow(page) == 0, overflow(page))
        fr = frame_of(page)
        check('미리보기 제목', '테스트' not in fr.locator('h1').inner_text() and '예시 환자의 심장 검사 결과' in fr.locator('h1').inner_text(), fr.locator('h1').inner_text())
        check('미리보기: 단계 안내 카드', fr.locator('[data-testid=heart-guide]').count() == 1)
        check('미리보기: 철학 카드', fr.locator('[data-testid=heart-philosophy]').count() == 1)
        check('미리보기: Q&A 카드 3장', fr.locator('[data-testid=heart-qa]').count() == 3)
        philosophy = fr.locator('[data-testid=heart-philosophy]').inner_text()
        check('미리보기: 치료 목표와 개인차 안내', '편하게 숨 쉬고' in philosophy and '아이마다' in philosophy and '98%' not in philosophy, philosophy)
        check('미리보기: 개 B2 응급 진료 안내', '잇몸이 파랗게' in fr.locator('[data-testid=heart-monitoring]').inner_text()
              and '기다리지 말고' in fr.locator('[data-testid=heart-monitoring]').inner_text())
        check('미리보기: TRPH 카드', fr.locator('[data-testid=heart-trph-card]').count() == 1)
        check('미리보기: 심장 그림 3종', fr.locator('[data-testid=heart-figure-normal]').count() == 1 and fr.locator('[data-testid=heart-figure-mmvd]').count() == 1 and fr.locator('[data-testid=heart-figure-tr]').count() == 1)
        check('미리보기: 움직이는 혈액(SMIL)', fr.locator('svg.heart-svg animateMotion').count() > 0)
        check('미리보기: 두 번 이상 측정된 기본 그래프', fr.locator('.card.trend').count() == 4, fr.locator('.card.trend').count())
        page.select_option('[data-testid=comparison-metric]', 'weight')
        check('체중 그래프·증감', page.locator('.wc-plot circle').count() == 2 and '+0.25' in page.inner_text('.wc-summary'))
        page.click('#reportCharts summary')
        page.check('[data-report-metric=weight]')
        wait_settle(page)
        check('보호자 체중 그래프 선택', fr.locator('[data-metric=weight] circle').count() == 2)
        page.uncheck('[data-report-metric=weight]')
        page.click('#reportCharts summary')
        check('미리보기: 비교 표', fr.locator('[data-testid=heart-comparison] tr[data-row="laAo"]').count() == 1)
        check('미리보기: MINE 표', fr.locator('[data-testid=heart-mine-table]').count() == 1 and '6점 · 중등도' in fr.locator('html').inner_text())
        foot = fr.locator('[data-testid=heart-clinic-footer]').inner_text()
        check('미리보기 푸터: 병원명·전화·이메일·주소',
              '위케어동물의료센터' in foot and '031-994-6346' in foot and 'wecarevet@naver.com' in foot and '상가동 302,303,303A,304호' in foot, foot[:120])
        page.screenshot(path=str(SHOT_DIR / 'heart-report-1440.png'))
        w2.clean('첫 화면')

        # ─────────────────────────────────────────────────────
        print('3) 새 환자 · 입력 → 계산·미리보기 즉시 반영')
        page.click('#btnNew')
        wait_settle(page, 350)
        check('새 환자: 이름 비움', page.input_value('#pName') == '')
        check('새 환자: 회차 1개', page.locator('[data-testid=visit-card]').count() == 1)
        check('새 환자: 예시 배지 사라짐', page.locator('[data-testid=pv-sample]').count() == 0)
        page.fill('#pName', '테스트 환자')
        page.fill('#pOwner', '테스트 보호자')
        check('체중은 검사 회차 한 곳에서만 입력', page.locator('#pWeight,[data-p=weight]').count() == 0 and page.locator('[data-field=weight]').count() == 1)
        page.fill('#pBreed', '말티즈')
        page.select_option('#pSex', 'MN')
        check('생년월일 입력란 없음', page.locator('#pBirth, [data-p=birth]').count() == 0)
        page.fill('#pAgeText', '7세 7개월')
        v1 = page.locator('[data-testid=visit-card]').nth(0)
        v1.locator('[data-field=date]').fill('2026-09-19')
        v1.locator('[data-field=weight]').fill('7.30')
        v1.locator('[data-field=la]').fill('24.9')
        v1.locator('[data-field=ao]').fill('15.0')
        v1.locator('[data-field=lvidd]').fill('29.6')
        v1.locator('[data-field=lvids]').fill('13.3')
        v1.locator('[data-field=e]').fill('0.75')
        v1.locator('[data-field=a]').fill('0.60')
        v1.locator('[data-field=murmurGrade]').select_option('4')
        v1.locator('[data-field=mrGrade]').select_option('경도')
        wait_settle(page, 300)
        s1 = page.locator('[data-testid=visit-summary]').nth(0).inner_text()
        check('회차1 LA/Ao 1.66', 'LA/Ao 1.66' in s1, s1)
        check('회차1 FS 55%', 'FS 55%' in s1, s1)
        check('회차1 병기 자동 판정 안 함(기준 사이)', 'B1' not in s1 and 'B2' not in s1, s1)
        # 두 번째 회차 추가
        page.click('[data-testid=btn-add-visit]')
        wait_settle(page, 300)
        check('회차 2개 됨', page.locator('[data-testid=visit-card]').count() == 2)
        v2 = page.locator('[data-testid=visit-card]').nth(1)
        v2.locator('[data-field=date]').fill('2026-12-12')
        wait_settle(page, 250)
        v2 = page.locator('[data-testid=visit-card]').nth(1)  # 날짜 정렬로 다시 그림
        v2.locator('[data-field=weight]').fill('7.55')
        v2.locator('[data-field=la]').fill('30.0')
        v2.locator('[data-field=ao]').fill('15.0')
        v2.locator('[data-field=lvidd]').fill('31.5')
        v2.locator('[data-field=lvids]').fill('10.1')
        v2.locator('[data-field=e]').fill('0.98')
        v2.locator('[data-field=a]').fill('0.60')
        v2.locator('[data-field=murmurGrade]').select_option('4')
        v2.locator('[data-field=mrGrade]').select_option('중등도')
        v2.locator('[data-field=trPresent]').check()
        v2.locator('[data-field=trVmax]').fill('3.4')
        v2.locator('[data-field=phGrade]').select_option('낮음')
        wait_settle(page, 350)
        s2 = page.locator('[data-testid=visit-summary]').nth(1).inner_text()
        check('회차2 LA/Ao 2.00', 'LA/Ao 2.00' in s2, s2)
        check('회차2 LVIDDn 1.74', 'LVIDDn 1.74' in s2, s2)
        check('회차2 FS 68%', 'FS 68%' in s2, s2)
        check('회차2 E/A', 'E/A 1.63' in s2, s2)
        check('회차2 TRPG 46 mmHg (4×Vmax²)', 'TRPG 46 mmHg' in s2, s2)
        check('회차2 MINE 6점 중등도', 'MINE 6점 (중등도)' in s2, s2)
        check('회차2 병기 B2 자동', '병기 B2 (자동)' in s2, s2)
        badges = page.inner_text('#pvBadges')
        check('배지: ACVIM B2', 'ACVIM B2' in badges, badges)
        check('배지: MINE 6점', 'MINE 6점 · 중등도' in badges, badges)
        check('배지: TR/PH', 'TR/PH 기록 있음' in badges, badges)
        check('배지: 회차 2회', '심초음파 2회 · 2026.09.19 ~ 2026.12.12' in badges, badges)
        fr = frame_of(page)
        check('미리보기 제목 갱신', '테스트 환자의 심장 검사 결과 · 승모판 질환' in fr.locator('h1').inner_text()
              and fr.locator('h1').inner_text().endswith('B2 + 삼첨판 부전')
              and fr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == 'B2 + 삼첨판 부전', fr.locator('h1').inner_text())
        check('미리보기: TR 삼첨판 그림', fr.locator('[data-testid=heart-figure-tr]').count() == 1)
        check('미리보기: TRPH 카드 있음', fr.locator('[data-testid=heart-trph-card]').count() == 1)
        check('TRPG 한 번만 측정하면 그래프 생략', not fr.locator('.card.trend[data-metric="trpg"]').count())
        v1.locator('[data-field=trVmax]').fill('3')
        wait_settle(page)
        check('두 번째 측정부터 TRPG 그래프 표시', fr.locator('.card.trend[data-metric="trpg"] circle').count() == 2)
        v1.locator('[data-field=trVmax]').fill('')
        wait_settle(page)
        check('미리보기: 비교표 TR Vmax 행', fr.locator('[data-testid=heart-comparison] tr[data-row="trVmax"]').count() == 1)
        check('미리보기: 비교표 열 2개', fr.locator('[data-testid=heart-comparison] thead th').count() == 4, fr.locator('[data-testid=heart-comparison] thead th').count())
        check('미리보기: LA/Ao 그래프 점 2개', fr.locator('.card.trend[data-metric="laAo"] svg circle').count() == 2)
        gtext = page.input_value('[data-testid=guide-text]')
        check('B2 안내 멘트 자동 채움', '피가 일부 거꾸로 흐릅니다' in gtext and '임의로 끊지 마세요' in gtext, gtext)
        answer = fr.locator('[data-testid=heart-qa]').first.inner_text()
        check('B2 약을 쓰는 이유와 복약 주의', '피모벤단' in answer and '늦추' in answer and '병원에 연락' in answer, answer)
        check('B2 안내에는 환자명과 설명만 표시', '테스트 환자' in gtext and not any(k in gtext for k in ('LA/Ao', 'LVIDDn', 'MINE', '{name}')), gtext)
        check('B2 비교표 LA·Ao·비율', [second_exam(fr, k) for k in ('la', 'ao', 'laAo')] == ['30.0 mm', '15.0 mm', '2.00'])
        check('B2 비교표 LVIDDn·심잡음', second_exam(fr, 'lviddn') == '1.74' and second_exam(fr, 'murmurGrade') == '4/6')
        check('B2 양쪽 판막 소견', '승모판' in gtext and '삼첨판 역류' in fr.locator('[data-testid=heart-verdict]').inner_text()
              and second_exam(fr, 'mrGrade') == '중등도' and second_exam(fr, 'trPresent') == '있음')
        # 수치 변경은 비교표와 상단 카드에 반영하고 기본 안내에는 중복하지 않는다.
        v2.locator('[data-field=la]').fill('33.0')
        wait_settle(page, 300)
        check('LA 변경 → 미리보기 제목 유지·LA/Ao 2.20', '승모판 질환' in fr.locator('h1').inner_text()
              and '2.20' in fr.locator('.metrics').inner_text())
        check('LA 변경 → 비교표 갱신', second_exam(fr, 'la') == '33.0 mm' and second_exam(fr, 'laAo') == '2.20')
        v2.locator('[data-field=la]').fill('30.0')
        wait_settle(page, 300)
        check('LA 되돌림 → 비교표 2.00', second_exam(fr, 'laAo') == '2.00' and '2.00' in fr.locator('.metrics').inner_text())
        w2.clean('입력·갱신')

        # ─────────────────────────────────────────────────────
        print('4) 병기 전환 B1 → B2 → C → D → A → HCM')
        expect = {
            'A': dict(recheck='6~12개월', phrase='심장 소리를 확인', q='미리 심장약을 먹여야 하나요?', h1='테스트 환자의 심장 검사 결과'),
            'B1': dict(recheck='3~6개월', phrase='승모판이 꼭 닫히지 않아', q='피가 새는데 약을 먹이지 않아도 되나요?', h1='승모판 질환'),
            'B2': dict(recheck='3개월', phrase='임의로 끊지 마세요', q='지금 잘 지내는데 왜 약이 필요한가요?', h1='승모판 질환'),
            'C': dict(recheck='1~2개월', phrase='이뇨제', q='숨이 편해졌는데 약을 다 먹여야 하나요?', h1='승모판 질환'),
            'D': dict(recheck='수일~수주', phrase='병원과 상의한 뒤에만', q='숨이 가빠지면 집에서 약을 더 먹여도 되나요?', h1='승모판 질환'),
            'HCM': dict(recheck='6개월', phrase='심장 근육이 얼마나 두꺼워졌는지', q='심장약은 언제 필요한가요?', h1='비대성 심근증'),
        }
        seen_texts = set()
        for st in ['B1', 'B2', 'C', 'D', 'A', 'HCM']:
            page.select_option('[data-testid=guide-stage]', st)
            wait_settle(page, 350)
            exp = expect[st]
            info = page.inner_text('[data-testid=guide-stage-info]')
            text = page.input_value('[data-testid=guide-text]')
            q1 = page.locator('[data-qa-q]').first.input_value()
            fr = frame_of(page)
            check(f'병기 {st}: 재검일 자동 지정 없음', '재검 권장' not in info and not page.input_value('#manualNextDue') and not fr.locator('[data-testid=heart-next-due]').count(), info)
            if st != 'D':
                check(f'병기 {st}: 재검 간격은 안내 초안에 표시', exp['recheck'] in text, text)
            check(f'병기 {st}: 안내 멘트 갱신', exp['phrase'] in text, text[:100])
            check(f'병기 {st}: 첫 Q&A 갱신', q1 == exp['q'], q1)
            check(f'병기 {st}: 미리보기 제목', exp['h1'] in fr.locator('h1').inner_text(), fr.locator('h1').inner_text())
            chip = fr.locator('[data-testid=heart-stage-chip]').inner_text().strip()
            # 회차2 에 기록한 삼첨판 역류(TR)가 동반 진단으로 연동되어 병기 옆에 ‘+’로 붙는다.
            want_chip = 'HCM + 삼첨판 부전' if st == 'HCM' else f'{st} + 삼첨판 부전'
            check(f'병기 {st}: 미리보기 병기 표시', chip == want_chip, chip)
            limit = 30 if st in ('B2', 'C', 'D') else 35
            advice = fr.locator('[data-testid=heart-srr]').inner_text()
            check(f'병기 {st}: 수면호흡수 연락 기준', f'1분에 {limit}회' in advice and '평소보다 5회' in advice
                  and advice in fr.locator('[data-testid=heart-verdict]').inner_text(), advice)
            check(f'병기 {st}: 미리보기 단계 카드', fr.locator('[data-testid=heart-guide]').get_attribute('data-stage') == st)
            check(f'병기 {st}: 미리보기 Q&A 첫 질문', exp['q'] in fr.locator('[data-testid=heart-qa]').first.inner_text())
            check(f'병기 {st}: 미리보기 안내 문구', exp['phrase'] in fr.locator('[data-testid=heart-guide]').inner_text())
            seen_texts.add(text)
            check(f'병기 {st}: 회차 카드 병기 선택 동기화', page.locator('[data-testid=visit-card]').last.locator('[data-field=stageOverride]').input_value() == st)
            if st in ('B1', 'C', 'D'):
                page.screenshot(path=str(SHOT_DIR / f'heart-report-stage-{st}-1440.png'))
        check('단계별 안내 문구 6단계 모두 다름', len(seen_texts) == 6)
        # 회차 카드의 병기 select 로도 바꿀 수 있다
        page.locator('[data-testid=visit-card]').last.locator('[data-field=stageOverride]').select_option('B2')
        wait_settle(page, 350)
        check('회차 카드 병기 변경 → 안내 편집기 B2', page.input_value('[data-testid=guide-stage]') == 'B2' and page.locator('[data-testid=guide-title]').inner_text().startswith('ACVIM B2'))

        # ─────────────────────────────────────────────────────
        print('5) 안내 문구 직접 수정 보존 · 기본 멘트 다시 채우기 · 토글')
        page.select_option('[data-testid=guide-stage]', 'B1')
        wait_settle(page, 300)
        emphasis = '.guide-list .guide-emphasis strong'
        original = page.input_value('#guideText')
        check('기본 안내에 개별 강조 없음', frame_of(page).locator(emphasis).count() == 0)
        page.fill('#guideText', '추가 안내 한 줄\n\n' + original + '\n보호자에게 드리는 안내')
        wait_settle(page, 250)
        check('순서와 빈 줄에 관계없이 추가 문장만 강조',
              frame_of(page).locator(emphasis).all_text_contents() == ['추가 안내 한 줄', '보호자에게 드리는 안내'])
        page.fill('[data-testid=guide-text]', '직접 고친 안내 멘트입니다')
        wait_settle(page, 250)
        check('직접 고침 표시', '직접 고친 문구' in page.inner_text('[data-testid=guide-stage-info]'))
        page.locator('[data-testid=visit-card]').last.locator('[data-field=la]').fill('34.0')
        wait_settle(page, 300)
        check('직접 고친 문구는 값 변경에 덮이지 않음', page.input_value('[data-testid=guide-text]') == '직접 고친 안내 멘트입니다')
        check('미리보기에 직접 고친 문구', '직접 고친 안내 멘트입니다' in frame_of(page).locator('[data-testid=heart-guide]').inner_text())
        page.select_option('#guideStyle', 'wecare')
        check('기존 위케어 상세 B1 멘트', 'ACVIM B1 단계의 이첨판 폐쇄부전' in page.input_value('#guideText')
              and '심장병은 완치라는 것보다는 관리' in page.input_value('#phiText'))
        page.fill('#guideText', '위케어 상세 안내 수정본')
        page.select_option('#guideStyle', 'simple')
        check('간편 멘트 복원', page.input_value('#guideText') == '직접 고친 안내 멘트입니다')
        page.select_option('#guideStyle', 'wecare')
        check('상세 멘트 수정본 유지', page.input_value('#guideText') == '위케어 상세 안내 수정본')
        page.select_option('#guideStyle', 'simple')
        # 다른 단계 갔다가 돌아와도 내 수정 유지
        page.select_option('[data-testid=guide-stage]', 'C')
        wait_settle(page, 300)
        page.select_option('[data-testid=guide-stage]', 'B1')
        wait_settle(page, 300)
        check('다른 단계 갔다 돌아와도 내 수정 유지', page.input_value('[data-testid=guide-text]') == '직접 고친 안내 멘트입니다')
        check('문구와 병기 전환 후에도 강조 유지', frame_of(page).locator(emphasis).all_text_contents() == ['직접 고친 안내 멘트입니다'])
        # 기본 멘트 다시 채우기
        page.click('[data-testid=btn-guide-reset]')
        wait_settle(page, 350)
        t_reset = page.input_value('[data-testid=guide-text]')
        check('다시 채우기 → 기본 멘트', '승모판이 꼭 닫히지 않아' in t_reset and '3~6개월' in t_reset, t_reset[:80])
        check('다시 채우기 → 환자명과 현재 검사값 유지', '테스트 환자' in t_reset and second_exam(fr, 'la') == '34.0 mm'
              and second_exam(fr, 'ao') == '15.0 mm' and second_exam(fr, 'laAo') == '2.27', t_reset[:200])
        check('다시 채우기 → 기본 채움 표시', '기본 멘트 자동 채움' in page.inner_text('[data-testid=guide-stage-info]'))
        # Q&A 추가·수정·삭제
        page.click('[data-testid=btn-qa-add]')
        wait_settle(page, 300)
        check('Q&A 카드 추가 → 4개', page.locator('#qaList .qa-edit').count() == 4)
        page.locator('[data-qa-q]').last.fill('추가로 궁금한 점인가요?')
        page.locator('[data-qa-a]').last.fill('추가 답변 첫 줄\n추가 답변 둘째 줄')
        wait_settle(page, 350)
        check('미리보기 Q&A 4장', frame_of(page).locator('[data-testid=heart-qa]').count() == 4)
        check('기본 문구 복원 후 Q&A만 편집하면 관리 안내 강조 없음', frame_of(page).locator(emphasis).count() == 0)
        check('미리보기 추가 질문 표시', '추가로 궁금한 점인가요?' in frame_of(page).locator('[data-testid=heart-qa]').last.inner_text())
        page.locator('[data-qa-del]').last.click()
        wait_settle(page, 350)
        check('Q&A 카드 삭제 → 3개', page.locator('#qaList .qa-edit').count() == 3 and frame_of(page).locator('[data-testid=heart-qa]').count() == 3)
        # 토글 OFF
        page.uncheck('[data-testid=guide-on]')
        wait_settle(page, 350)
        fr = frame_of(page)
        check('토글 OFF → 단계 안내·철학·Q&A 모두 빠짐', fr.locator('[data-testid=heart-guide]').count() == 0 and fr.locator('[data-testid=heart-philosophy]').count() == 0 and fr.locator('[data-testid=heart-qa]').count() == 0)
        page.check('[data-testid=guide-on]')
        wait_settle(page, 350)
        fr = frame_of(page)
        check('토글 ON → 다시 표시', fr.locator('[data-testid=heart-guide]').count() == 1 and fr.locator('[data-testid=heart-qa]').count() == 3)
        # B2 로 되돌리고 LA 복원
        page.select_option('[data-testid=guide-stage]', 'B2')
        wait_settle(page, 250)
        page.locator('[data-testid=visit-card]').last.locator('[data-field=la]').fill('30.0')
        wait_settle(page, 350)
        check('B2 복귀', 'ACVIM B2' in page.inner_text('#pvBadges'))

        # ─────────────────────────────────────────────────────
        print('6) 초음파 사진 OCR 자동 입력 (합성 이미지)')
        page.set_input_files('[data-testid=img-input]', str(synth))
        page.wait_for_function("() => /인식됨|찾지 못했어요|처리하지 못했습니다/.test(document.querySelector('[data-testid=ocr-status]').innerText)", timeout=120000)
        wait_settle(page, 400)
        status = page.inner_text('[data-testid=ocr-status]')
        check('OCR: 상태 "인식됨"', '인식됨' in status, status)
        check('OCR: Ao 11.2mm', 'Ao 11.2mm' in status, status)
        check('OCR: LA 15.7mm', 'LA 15.7mm' in status, status)
        check('OCR: LA/Ao 1.40', 'LA/Ao 1.40' in status, status)
        last = page.locator('[data-testid=visit-card]').last
        check('OCR: LA 자동 입력', last.locator('[data-field=la]').input_value() == '15.7', last.locator('[data-field=la]').input_value())
        check('OCR: Ao 자동 입력', last.locator('[data-field=ao]').input_value() == '11.2', last.locator('[data-field=ao]').input_value())
        check('OCR: 사진 검사일이 기존 날짜보다 우선', last.locator('[data-field=date]').input_value() == '2026-11-08', last.locator('[data-field=date]').input_value())
        check('OCR: 사진의 날짜(26/11/08 → 2026.11.08)를 읽어 안내', '2026.11.08' in status and '자동 입력' in status, status)
        check('OCR: 사진 목록 1장', page.locator('#imgList .img-item').count() == 1)
        check('OCR: 입력칸은 잠기지 않음(직접 고침 가능)', last.locator('[data-field=la]').is_editable())
        check('OCR: 미리보기에 사진 1장 내장', frame_of(page).locator('[data-testid=heart-echo-image]').count() == 1)
        src_attr = frame_of(page).locator('[data-testid=heart-echo-image] img').get_attribute('src') or ''
        check('OCR: 사진은 data URL 내장', src_attr.startswith('data:image/jpeg;base64,'))
        check('OCR: 안내 문구(브라우저 안에서만)', '이 기기 브라우저 안에서만' in page.inner_text('[data-testid=ocr-privacy]'))
        page.screenshot(path=str(SHOT_DIR / 'heart-report-ocr-1440.png'))
        # 설명 입력 → 미리보기 figcaption
        page.fill('[data-img-cap]', '좌심방·대동맥 단면')
        wait_settle(page, 300)
        check('사진 설명 캡션', frame_of(page).locator('[data-testid=heart-echo-image] figcaption').inner_text() == '좌심방·대동맥 단면')
        # OCR 값이 바뀌었으니 보고서 값 복원 (B2 유지)
        last = page.locator('[data-testid=visit-card]').last
        last.locator('[data-field=date]').fill('2026-12-12')
        wait_settle(page, 250)
        last = page.locator('[data-testid=visit-card]').last
        last.locator('[data-field=la]').fill('30.0')
        last.locator('[data-field=ao]').fill('15.0')
        wait_settle(page, 350)
        check('값 복원 후에도 사진 유지', frame_of(page).locator('[data-testid=heart-echo-image]').count() == 1)
        check('값 복원 후 B2', 'ACVIM B2' in page.inner_text('#pvBadges'))
        w2.clean('OCR')

        # ─────────────────────────────────────────────────────
        print('7) HTML 저장 · 인쇄/PDF · 문구 복사 · 임시저장 · JSON')
        with page.expect_download(timeout=8000) as dl:
            page.click('[data-testid=btn-save-html]')
        download = dl.value
        fname = download.suggested_filename
        check('HTML 파일명 규칙', fname == '테스트환자_심장보고서_2026-12-12_B2+삼첨판부전.html', fname)
        html_path = tmp / fname
        download.save_as(str(html_path))
        html = html_path.read_text(encoding='utf-8')
        check('저장 HTML: DOCTYPE·lang', html.startswith('<!DOCTYPE html>') and '<html lang="ko">' in html)
        check('저장 HTML: 단계 안내·Q&A·철학 포함', 'data-testid="heart-guide"' in html and 'data-testid="heart-qa"' in html and 'data-testid="heart-philosophy"' in html)
        check('저장 HTML: 사진 data URL 내장', 'data-testid="heart-echo-image"' in html and '<img src="data:image/jpeg;base64,' in html)
        font_link = '<link rel="stylesheet" href="https://wecarevet.github.io/wecarevet/fonts/checkup/ui.css">'
        clean_html = html.replace(font_link, '')   # 단독 저장본이 어디서 열려도 Pretendard 를 쓰도록 두는 글꼴 stylesheet 하나만 예외
        check('저장 HTML: Pretendard 글꼴 link', font_link in html)
        check('저장 HTML: 외부 리소스 없음(글꼴 link 외)', not re.search(r'<script[^>]+src=|<link[^>]+href=|<img[^>]+src="(?!data:)', clean_html, re.I) and 'http://' not in clean_html and 'https://' not in clean_html, re.findall(r'https?://\S{0,60}', clean_html)[:3])
        check('저장 HTML: A4 인쇄 스타일', '@page { size: A4' in html and '@media print' in html)
        check('저장 HTML: 푸터 연락처', 'wecarevet@naver.com' in html and '031-994-6346' in html)
        # 인쇄 버튼 → iframe print 호출 여부
        page.evaluate("() => { const f = document.getElementById('preview'); f.contentWindow.print = () => { window.__printed = (window.__printed || 0) + 1; }; }")
        page.click('[data-testid=btn-print]')
        wait_settle(page, 200)
        check('인쇄 버튼 → 미리보기(보고서) print() 호출', page.evaluate('() => window.__printed || 0') == 1)
        # 저장한 HTML 을 브라우저 인쇄 → A4 PDF 여러 쪽, 가로 넘침 없음
        phtml = browser.new_page(viewport={'width': 794, 'height': 1123})
        phtml.goto(html_path.as_uri())
        wait_settle(phtml, 300)
        check('저장 HTML 420/794 폭 가로 넘침 없음', phtml.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth') == 0)
        pdf_bytes = phtml.pdf(format='A4', print_background=True)
        pages = len(re.findall(rb'/Type\s*/Page[^s]', pdf_bytes))
        check('A4 PDF 생성(2쪽 이상)', pages >= 2, pages)
        check('인쇄용 css: 사진·Q&A 깨짐 방지', '.echo-img { break-inside: avoid; }' in html or 'break-inside: avoid' in html)
        phtml.close()
        # 문구 복사
        page.click('[data-testid=btn-copy]')
        wait_settle(page, 400)
        copied = page.evaluate('() => navigator.clipboard.readText()')
        check('복사 문구: 병원·이름', '위케어동물의료센터' in copied and '테스트 환자의 심장 검사 결과' in copied, copied[:80])
        check('복사 문구: 병기·심장 크기 변화·자동 재진일 없음', 'B2 + 삼첨판 부전' in copied and '좌심방' in copied
              and '지난번보다 커졌고' in copied and '2027.03.12' not in copied and '재진일' not in copied, copied)
        check('복사 문구: 전문 약어 없이 응급 진료 설명', '응급 진료' in copied and not any(k in copied for k in ('LA/Ao', 'LVIDDn', 'MINE')), copied)
        check('복사 toast', '복사' in page.inner_text('#toast'))
        # 임시저장 → 새로고침 후 유지
        page.wait_for_timeout(500)
        stored = page.evaluate("() => localStorage.getItem('wc_heart_report_v1') || ''")
        check('localStorage 임시저장', '테스트 환자' in stored and len(stored) > 2000)
        page.reload(wait_until='load')
        wait_settle(page, 600)
        check('새로고침 후 환자명 유지', page.input_value('#pName') == '테스트 환자')
        check('새로고침 후 회차 2개 유지', page.locator('[data-testid=visit-card]').count() == 2)
        check('새로고침 후 B2·MINE 유지', 'ACVIM B2' in page.inner_text('#pvBadges') and 'MINE 6점' in page.inner_text('#pvBadges'))
        check('새로고침 후 사진 1장 유지', page.locator('#imgList .img-item').count() == 1 and frame_of(page).locator('[data-testid=heart-echo-image]').count() == 1)
        check('새로고침 후 직접 고친 Q&A 유지? (기본 B2 3장)', page.locator('#qaList .qa-edit').count() == 3)
        # JSON 저장
        with page.expect_download(timeout=8000) as dl2:
            page.click('#extra summary')
            page.click('#btnJsonSave')
        jdl = dl2.value
        jpath = tmp / jdl.suggested_filename
        jdl.save_as(str(jpath))
        jdata = json.loads(jpath.read_text(encoding='utf-8'))
        check('JSON 저장: 환자·회차·사진 포함', jdata.get('v') == 1 and jdata['patient']['name'] == '테스트 환자' and len(jdata['visits']) == 2 and len(jdata['images']) == 1)
        # 새 환자(확인 대화상자 수락) → 비워짐
        page.once('dialog', lambda d: d.accept())
        page.click('#btnNew')
        wait_settle(page, 400)
        check('새 환자 → 비워짐', page.input_value('#pName') == '' and page.locator('[data-testid=visit-card]').count() == 1 and page.locator('#imgList .img-item').count() == 0)
        # JSON 불러오기 → 복원
        page.set_input_files('#jsonInput', str(jpath))
        wait_settle(page, 600)
        check('JSON 불러오기 → 환자·회차·사진 복원', page.input_value('#pName') == '테스트 환자' and page.locator('[data-testid=visit-card]').count() == 2 and page.locator('#imgList .img-item').count() == 1)
        check('JSON 불러오기 → B2 미리보기', 'ACVIM B2' in page.inner_text('#pvBadges'))
        w2.clean('출력·저장')
        page.close()
        ctx.close()

        # ─────────────────────────────────────────────────────
        print('8) 모바일(673 · 360) 탭·레이아웃')
        for width, height in [(673, 800), (360, 800)]:
            mctx = browser.new_context(viewport={'width': width, 'height': height})
            mp = mctx.new_page()
            mw = Watch(mp)
            mp.goto(BASE + '/heart-report.html', wait_until='load')
            wait_settle(mp, 500)
            check(f'{width}: 가로 넘침 없음(작성 탭)', overflow(mp) == 0, overflow(mp))
            check(f'{width}: 탭 보임', mp.locator('.tabs').is_visible() and mp.locator('#tabForm').is_visible() and mp.locator('#tabPreview').is_visible())
            check(f'{width}: 작성 탭에서 폼 보임·미리보기 숨김', mp.locator('#paneForm').is_visible() and not mp.locator('#panePreview').is_visible())
            mp.click('#openExample')
            mp.click('#tabPreview')
            wait_settle(mp, 450)
            check(f'{width}: 미리보기 탭 전환', mp.locator('#panePreview').is_visible() and not mp.locator('#paneForm').is_visible())
            check(f'{width}: 미리보기 iframe 보임', mp.locator('#preview').is_visible())
            fr = frame_of(mp)
            check(f'{width}: 미리보기 제목', '예시 환자의 심장 검사 결과' in fr.locator('h1').inner_text())
            check(f'{width}: 가로 넘침 없음(미리보기 탭)', overflow(mp) == 0, overflow(mp))
            if width == 360:
                mp.screenshot(path=str(SHOT_DIR / 'heart-report-preview-360.png'))
            else:
                mp.screenshot(path=str(SHOT_DIR / 'heart-report-preview-673.png'))
            # 작성 탭으로 돌아가 단계 전환·사진 섹션 넘침 확인
            mp.click('#tabForm')
            wait_settle(mp, 350)
            mp.select_option('[data-testid=guide-stage]', 'B1')
            wait_settle(mp, 300)
            check(f'{width}: 단계 전환 후 넘침 없음', overflow(mp) == 0, overflow(mp))
            if width == 360:
                mp.screenshot(path=str(SHOT_DIR / 'heart-report-form-360.png'), full_page=False)
                mp.locator('#guidePanel').scroll_into_view_if_needed()
                wait_settle(mp, 250)
                mp.screenshot(path=str(SHOT_DIR / 'heart-report-guide-360.png'))
            # 숨긴 iframe은 Chromium에서 뷰포트 폭이 0이다. 실제 미리보기 탭에서 확인한다.
            mp.click('#tabPreview')
            fr.locator('html').evaluate('el => { if (!el.clientWidth) throw Error("미리보기 폭 없음"); }')
            inner_over = fr.locator('html').evaluate('el => el.scrollWidth - el.clientWidth')
            check(f'{width}: 보고서 내부 가로 넘침 없음', inner_over == 0, inner_over)
            mw.clean(f'모바일 {width}')
            mp.close()
            mctx.close()

        # ─────────────────────────────────────────────────────
        print('9) 고양이(HCM) 모드 · 심벽 두께 · 예후 카드 · 두 번째 사진(두께) OCR')
        cctx = browser.new_context(viewport={'width': 1440, 'height': 950})
        cp = cctx.new_page()
        cw = Watch(cp)
        cp.goto(BASE + '/heart-report.html', wait_until='load')
        cp.evaluate('() => localStorage.removeItem("wc_heart_report_v1")')
        cp.reload(wait_until='load')
        wait_settle(cp, 500)
        cp.click('#btnNew')
        wait_settle(cp, 350)
        check('고양이: 기본은 개 모드(질환 칸 숨김)', cp.locator('#rowDisease').is_hidden())
        cp.select_option('[data-testid=p-species]', 'cat')
        wait_settle(cp, 400)
        check('고양이: 심근병증 유형 칸 보임', cp.locator('#rowDisease').is_visible())
        check('고양이: 기본 유형 HCM', cp.input_value('[data-testid=p-disease]') == 'HCM')
        check('고양이: 심벽 두께 칸 생김', cp.locator('[data-testid=visit-wall1]').count() == 1 and cp.locator('[data-testid=visit-wall4]').count() == 1)
        check('고양이: 개 전용 VHS·NT-proBNP 칸 숨김', cp.locator('[data-field=vhs]').count() == 0 and cp.locator('[data-field=ntProBnp]').count() == 0)
        check('고양이: 병기 선택지에 HCM 없음', 'HCM' not in cp.locator('[data-testid=visit-stage]').first.inner_text())
        check('고양이: 예후 카드 토글 보임', cp.locator('#prognosisRow').is_visible())
        cp.fill('#pName', '고양이 환자')
        cp.fill('#pOwner', '고양이 보호자')
        cp.fill('#pBreed', '코리안숏헤어')
        cp.select_option('#pSex', 'FS')
        cp.fill('#pAgeText', '6세 6개월')
        cv1 = cp.locator('[data-testid=visit-card]').nth(0)
        cv1.locator('[data-field=date]').fill('2026-08-10')
        cv1.locator('[data-field=weight]').fill('4.10')
        cv1.locator('[data-field=la]').fill('15.6')
        cv1.locator('[data-field=ao]').fill('12.0')
        cv1.locator('[data-field=lvidd]').fill('15.6')
        cv1.locator('[data-field=lvids]').fill('8.8')
        cv1.locator('[data-field=e]').fill('0.72')
        cv1.locator('[data-field=murmurGrade]').select_option('2')
        cv1.locator('[data-testid=visit-wall1]').fill('6.1')
        cv1.locator('[data-testid=visit-wall2]').fill('5.7')
        cv1.locator('[data-testid=visit-wall3]').fill('6.0')
        wait_settle(cp, 350)
        cs1 = cp.locator('[data-testid=visit-summary]').nth(0).inner_text()
        check('고양이 회차1: LA/Ao 1.30', 'LA/Ao 1.30' in cs1, cs1)
        check('고양이 회차1: 심벽 최대 6.1 mm 비대 의심', '심벽 최대 6.1 mm' in cs1 and '비대 의심' in cs1, cs1)
        check('고양이 회차1: 정상 범위 비율에 해당하는 B1 안내', '좌심방 크기는 정상 범위' in cp.locator('[data-testid=guide-title]').inner_text())
        check('고양이 회차1: HCM B1 자동', '병기 B1 (자동)' in cs1 and 'HCM B1' in cp.locator('[data-testid=visit-card]').nth(0).inner_text(), cs1)
        check('고양이 회차1: LVIDDn·MINE 없음', 'LVIDDn' not in cs1 and 'MINE' not in cs1, cs1)
        check('고양이 회차1: 배지 HCM B1', 'HCM B1' in cp.inner_text('#pvBadges') and 'MINE' not in cp.inner_text('#pvBadges'), cp.inner_text('#pvBadges'))
        cp.click('[data-testid=btn-add-visit]')
        wait_settle(cp, 300)
        cv2 = cp.locator('[data-testid=visit-card]').nth(1)
        cv2.locator('[data-field=date]').fill('2026-11-20')
        wait_settle(cp, 300)
        cv2 = cp.locator('[data-testid=visit-card]').nth(1)
        cv2.locator('[data-field=weight]').fill('4.20')
        cv2.locator('[data-field=la]').fill('21.0')
        cv2.locator('[data-field=ao]').fill('12.0')
        cv2.locator('[data-field=lvidd]').fill('16.0')
        cv2.locator('[data-field=lvids]').fill('9.0')
        cv2.locator('[data-field=e]').fill('0.82')
        cv2.locator('[data-field=a]').fill('0.60')
        cv2.locator('[data-field=murmurGrade]').select_option('3')
        cv2.locator('[data-testid=visit-wall1]').fill('7.4')
        cv2.locator('[data-testid=visit-wall2]').fill('5.8')
        cv2.locator('[data-testid=visit-wall3]').fill('8.4')
        wait_settle(cp, 450)
        cs2 = cp.locator('[data-testid=visit-summary]').nth(1).inner_text()
        check('고양이 회차2: LA/Ao 1.75', 'LA/Ao 1.75' in cs2, cs2)
        check('고양이 회차2: 심벽 최대 8.4 mm 고위험군', '심벽 최대 8.4 mm' in cs2 and '고위험군' in cs2, cs2)
        check('고양이 회차2: HCM B2 자동', '병기 B2 (자동)' in cs2, cs2)
        cb = cp.inner_text('#pvBadges')
        check('고양이 배지: HCM B2 · 2회 · MINE 없음', 'HCM B2' in cb and '심초음파 2회 · 2026.08.10 ~ 2026.11.20' in cb and 'MINE' not in cb, cb)
        cfr = frame_of(cp)
        check('고양이 제목', cfr.locator('h1').inner_text() == '고양이 환자의 심장 검사 결과 · 비대성 심근증(HCM)', cfr.locator('h1').inner_text())
        check('고양이: 첫머리 인용구 카드', cfr.locator('[data-testid=heart-cat-quote]').count() == 1 and 'Charles Dickens' in cfr.locator('[data-testid=heart-cat-quote]').inner_text() and 'What greater gift than the love of a cat' in cfr.locator('[data-testid=heart-cat-quote]').inner_text() and '고양이의 사랑보다 더 큰 선물이 있을까' in cfr.locator('[data-testid=heart-cat-quote]').inner_text())
        check('고양이: 수면호흡수 30회', '1분에 30회' in cfr.locator('[data-testid=heart-srr]').inner_text(), cfr.locator('[data-testid=heart-srr]').inner_text())
        cmon = cfr.locator('[data-testid=heart-monitoring]').inner_text()
        check('고양이: 개구호흡·뒷다리 마비·찬 발은 응급', all(k in cmon for k in ('입을 벌리고', '뒷다리를 못 쓰', '발이 차가워', '바로 응급 진료')), cmon)
        check('고양이: 개 응급 문구 없음(잇몸)', '잇몸' not in cmon)
        cguide = cfr.locator('[data-testid=heart-guide]')
        check('고양이: 단계 안내 카드 HCM B2', cguide.get_attribute('data-stage') == 'B2'
              and '혈전을 예방하는 약이 필요할 수 있습니다' in cguide.inner_text() and '좌심방이 커진' in cguide.inner_text())
        check('고양이: 안내 편집기 제목 HCM B2', cp.locator('[data-testid=guide-title]').inner_text().startswith('HCM B2') and '좌심방이 커졌습니다' in cp.locator('[data-testid=guide-title]').inner_text(), cp.locator('[data-testid=guide-title]').inner_text())
        check('고양이: 간격은 멘트에만 표시', '3개월' in cp.input_value('#guideText') and '재검 권장' not in cp.inner_text('#guideStageInfo'))
        check('고양이 최대 두께 그래프', cfr.locator('[data-metric=wallMax] circle').count() == 2)
        cp.select_option('[data-testid=comparison-metric]', 'wall2')
        check('고양이 D2 원래 위치 추적', cp.locator('.wc-plot circle').count() == 2)
        cg = cp.input_value('[data-testid=guide-text]')
        check('고양이: 안내 멘트 HCM 설명', '비대성 심근증은 심장 근육이 두꺼워지는 병입니다' in cg, cg[:80])
        check('고양이: 안내에 수치 중복 없음', '고양이 환자' in cg and 'LA/Ao' not in cg and '8.4 mm' not in cg, cg)
        check('고양이: 비교표 LA·Ao·비율·최대 심벽 두께', [second_exam(cfr, k) for k in ('la', 'ao', 'laAo', 'wallMax')]
              == ['21.0 mm', '12.0 mm', '1.75', '8.4 mm'])
        check('고양이: Q&A 첫 질문', cp.locator('[data-qa-q]').first.input_value() == '잘 먹고 잘 노는데 왜 약을 쓰나요?')
        cq = cp.locator('[data-qa-a]').nth(1).input_value()
        check('고양이: Q&A 수면호흡수 30회·혈전 의심 시 응급', all(k in cq for k in ('30회를 넘는 일이 반복', '뒷다리를 못 쓰', '발이 차가워', '응급')), cq)
        chcm = cfr.locator('[data-testid=heart-hcm-criteria]').inner_text()
        check('고양이: 참고 기준 카드 제목', '비대성 심근증(HCM) 참고 기준' in cfr.locator('html').inner_text())
        check('고양이: 심장 근육 두께·판정·측정값', '심장 근육 두께 (최대)' in chcm and '8.4 mm' in chcm and '고위험군' in chcm and '7.4 · 5.8 · 8.4 mm' in chcm, chcm[:160])
        check('고양이: 비교표 심벽 두께 행 있음 · LVIDDn·MINE 행 없음', cfr.locator('[data-testid=heart-comparison] tr[data-row="wallMax"]').count() == 1 and cfr.locator('[data-testid=heart-comparison] tr[data-row="lviddn"]').count() == 0 and cfr.locator('[data-testid=heart-comparison] tr[data-row="mine"]').count() == 0)
        check('고양이: MINE·B2 기준표·MMVD 그림 없음', cfr.locator('[data-testid=heart-mine-table]').count() == 0 and cfr.locator('[data-testid=heart-b2-criteria]').count() == 0 and cfr.locator('[data-testid=heart-figure-mmvd]').count() == 0 and cfr.locator('[data-testid=heart-figure-normal]').count() == 1)
        check('고양이: 예후 카드 기본 켜짐', cfr.locator('[data-testid=heart-prognosis]').count() == 1)
        cprog = cfr.locator('[data-testid=heart-prognosis]').inner_text()
        check('예후 카드: 1,008마리 · 5.1년 · 5년 남았다 아님', '1,008마리' in cprog and '약 5.1년' in cprog and '5년이 남았다' in cprog and '의미가 아닙니다' in cprog)
        check('예후 카드: 심부전 후 3개월~1년 6개월', '약 3개월에서 1년 6개월' in cprog)
        check('예후 카드: B1 지속 기간 표(3–4년 Murphy · 2–5년 Payne · 5.5–6.0 · MYBPC3)', '약 3–4년' in cprog and 'Murphy et al., 2017' in cprog and '2–5년' in cprog and 'Payne et al., 2015' in cprog and '5.5–6.0 mm' in cprog and 'MYBPC3' in cprog)
        check('예후 카드: 마무리 문구', '수명은 심장벽 두께 하나만으로 정해지지 않습니다' in cprog and '변화 속도를 함께 봅니다' in cprog)
        check('고양이 1440 가로 넘침 없음', overflow(cp) == 0, overflow(cp))
        cp.screenshot(path=str(SHOT_DIR / 'cat-hcm-1440.png'))
        cp.uncheck('[data-testid=prognosis-on]')
        wait_settle(cp, 350)
        check('예후 카드 토글 OFF → 빠짐', frame_of(cp).locator('[data-testid=heart-prognosis]').count() == 0)
        cp.check('[data-testid=prognosis-on]')
        wait_settle(cp, 350)
        check('예후 카드 토글 ON → 다시 표시', frame_of(cp).locator('[data-testid=heart-prognosis]').count() == 1)
        # 고양이 단계 전환 B1 → C → D → A → B2
        cexp = {
            'A': ('6~12개월', '정기 검사로 심장에 변화'),
            'B1': ('3~6개월', '심장에 변화가 있지만'),
            'B2': ('3개월', '증상이 없어도 주의'),
            'C': ('1~2개월', '이전에 증상을 겪었습니다'),
            'D': ('수일~수주', '증상을 조절하기 어려워'),
        }
        for st in ['B1', 'C', 'D', 'A', 'B2']:
            cp.select_option('#guideStage', st)
            wait_settle(cp, 350)
            cfr = frame_of(cp)
            info = cp.inner_text('[data-testid=guide-stage-info]')
            gtitle = cp.locator('[data-testid=guide-title]').inner_text()
            if st == 'B1':
                check('고양이 회차2: 수동 B1 선택 시 LA/Ao 1.75를 정상으로 표기하지 않음', '정상' not in gtitle)
            check(f'고양이 {st}: 재진일 미지정', '재검 권장' not in info and not cp.input_value('#manualNextDue'), info)
            if st != 'D':
                check(f'고양이 {st}: 편집 가능한 재검 멘트', cexp[st][0] in cp.input_value('#guideText'))
            check(f'고양이 {st}: 편집기 제목', gtitle.startswith(f'HCM {st}') and cexp[st][1] in gtitle, gtitle)
            expected_title = '고양이 환자의 심장 검사 결과' + ('' if st == 'A' else ' · 비대성 심근증(HCM)')
            check(f'고양이 {st}: 미리보기 제목', expected_title == cfr.locator('h1').inner_text(), cfr.locator('h1').inner_text())
            check(f'고양이 {st}: 미리보기 병기 표시', cfr.locator('[data-testid=heart-stage-chip]').inner_text().strip() == f'HCM {st}단계')
            check(f'고양이 {st}: 미리보기 단계 카드', cfr.locator('[data-testid=heart-guide]').get_attribute('data-stage') == st)
            check(f'고양이 {st}: 수면호흡수 30회 유지', '1분에 30회' in cfr.locator('[data-testid=heart-srr]').inner_text())
            if st == 'B2':
                cp.locator('#guidePanel').scroll_into_view_if_needed()
                wait_settle(cp, 250)
                cp.screenshot(path=str(SHOT_DIR / 'cat-hcm-guide-1440.png'))
        # DCM · RCM 전환
        cp.select_option('[data-testid=p-disease]', 'DCM')
        wait_settle(cp, 450)
        cfr = frame_of(cp)
        check('DCM: 제목', '확장형 심근병증(DCM)' in cfr.locator('h1').inner_text() and 'B2' in cfr.locator('[data-testid=heart-stage-chip]').inner_text(), cfr.locator('h1').inner_text())
        check('DCM: 안내 멘트 설명', '심장이 수축하는 힘이 약해지는' in cp.input_value('[data-testid=guide-text]') and cp.locator('[data-testid=guide-title]').inner_text().startswith('DCM B2'))
        check('DCM: 참고 기준 제목', '확장형 심근병증(DCM) 참고 기준' in cfr.locator('html').inner_text())
        check('DCM: HCM 예후 카드 없음 · 토글 숨김', cfr.locator('[data-testid=heart-prognosis]').count() == 0 and cp.locator('#prognosisRow').is_hidden())
        cp.select_option('[data-testid=p-disease]', 'RCM')
        wait_settle(cp, 450)
        cfr = frame_of(cp)
        check('RCM: 제목', '제한형 심근병증(RCM)' in cfr.locator('h1').inner_text() and 'B2' in cfr.locator('[data-testid=heart-stage-chip]').inner_text(), cfr.locator('h1').inner_text())
        check('RCM: 안내 멘트 설명', '심장 근육이 잘 늘어나지 않아' in cp.input_value('[data-testid=guide-text]') and cp.locator('[data-testid=guide-title]').inner_text().startswith('RCM B2'))
        cp.select_option('[data-testid=p-disease]', 'HCM')
        wait_settle(cp, 450)
        check('HCM 복귀 → 예후 카드·토글 복귀', frame_of(cp).locator('[data-testid=heart-prognosis]').count() == 1 and cp.locator('#prognosisRow').is_visible())
        # 두 번째 사진: 심근 두께(단축면) OCR — "1 D=7.42 mm / 2 D=5.81 mm / 3 D=8.36 mm"
        cp.set_input_files('[data-testid=img-input]', str(synth_wall))
        cp.wait_for_function("() => /인식됨|찾지 못했어요|처리하지 못했습니다/.test(document.querySelector('[data-testid=ocr-status]').innerText)", timeout=120000)
        wait_settle(cp, 450)
        wstatus = cp.inner_text('[data-testid=ocr-status]')
        check('두께 OCR: 인식됨', '인식됨' in wstatus and '심벽 7.4·5.8·8.4mm' in wstatus, wstatus[:140])
        check('두께 OCR: 고위험군 안내', '심벽 두께 최대 8.4 mm' in wstatus and '> 8.0 mm 고위험군' in wstatus, wstatus)
        clast = cp.locator('[data-testid=visit-card]').nth(1)
        check('두께 OCR: D1=7.42', clast.locator('[data-testid=visit-wall1]').input_value() == '7.42', clast.locator('[data-testid=visit-wall1]').input_value())
        check('두께 OCR: D2=5.81', clast.locator('[data-testid=visit-wall2]').input_value() == '5.81')
        check('두께 OCR: D3=8.36', clast.locator('[data-testid=visit-wall3]').input_value() == '8.36')
        check('두께 OCR: 날짜·LA 는 건드리지 않음', clast.locator('[data-field=date]').input_value() == '2026-11-20' and clast.locator('[data-field=la]').input_value() == '21.0')
        check('두께 OCR: 판정 고위험군 · 병기 B2 유지', '10.0' not in cs2 and '심벽 최대 8.4 mm' in cp.locator('[data-testid=visit-summary]').nth(1).inner_text() and 'HCM B2' in cp.inner_text('#pvBadges'))
        check('두께 OCR: 미리보기 사진 1장 내장', frame_of(cp).locator('[data-testid=heart-echo-image]').count() == 1)
        cp.screenshot(path=str(SHOT_DIR / 'cat-hcm-ocr-1440.png'))
        cw.clean('고양이 1440')
        # 고양이 360 미리보기
        cp.set_viewport_size({'width': 360, 'height': 800})
        wait_settle(cp, 400)
        cp.click('#tabPreview')
        wait_settle(cp, 500)
        check('고양이 360: 가로 넘침 없음', overflow(cp) == 0, overflow(cp))
        check('고양이 360: 미리보기 제목', '비대성 심근증(HCM)' in frame_of(cp).locator('h1').inner_text() and 'B2' in frame_of(cp).locator('[data-testid=heart-stage-chip]').inner_text())
        cp.screenshot(path=str(SHOT_DIR / 'cat-hcm-preview-360.png'))
        inner_over = frame_of(cp).locator('html').evaluate('el => el.scrollWidth - el.clientWidth')
        check('고양이 360: 보고서 내부 가로 넘침 없음', inner_over == 0, inner_over)
        cp.click('#tabForm')
        wait_settle(cp, 400)
        check('고양이 360: 작성 탭 가로 넘침 없음', overflow(cp) == 0, overflow(cp))
        cw.clean('고양이 360')
        cp.close()
        cctx.close()

        # 이미지의 개인정보, 편집 상태, 보호자용 출력은 서로 분리되어야 한다.
        print('10) 플러스벳 붙여넣기와 환자별 임시저장')
        dc = browser.new_context(viewport={'width': 1280, 'height': 850})
        dc.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
        dp = dc.new_page()
        dw = Watch(dp)
        dp.goto(BASE + '/heart-report.html', wait_until='networkidle')
        dp.evaluate("""async () => {
          const c = document.createElement('canvas'), ctx = c.getContext('2d');
          c.width = 650; c.height = 130;
          ctx.fillStyle = 'white'; ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = '#153344'; ctx.font = '16px "Noto Sans CJK KR", Pretendard, sans-serif';
          ['차트번호    012345      환자명    나비     동물종    고양이',
           '품종    코리안 숏헤어    성별    FS     체중    4.2 kg',
           '생년월일      2018-01-02   보호자명    예시인']
            .forEach((s, i) => ctx.fillText(s, 15, 32 + 38 * i));
          const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
          await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
        }""")
        dp.keyboard.press('Control+v')
        dp.wait_for_selector('.capture-review', timeout=80000)
        check('캡처 인식 후 확인 전 보류', dp.input_value('#pName') == '' and dp.input_value('#capture-name') == '나비')
        check('차트번호 앞자리 0 및 고양이 인식', dp.input_value('#capture-chartNo') == '012345' and dp.input_value('#capture-species') == 'cat')
        check('체중 소수점 인식', dp.input_value('#capture-weight') == '4.2')
        check('캡처 검토창에 생년월일 항목 없음', dp.locator('[data-capture=birth]').count() == 0)
        dp.fill('#capture-weight', '4.57')
        dp.click('#captureApply')
        check('캡처에서 직접 수정한 값 적용', dp.input_value('[data-field=weight]') == '4.57' and dp.input_value('#pName') == '나비')
        check('캡처 원본 제거', dp.locator('.capture-original img[src]').count() == 0 and dp.evaluate('window.__hrApp.getState().images.length') == 0)
        dp.fill('[data-field=wall1]', '6.9')
        dp.select_option('#guideStage', 'B1')
        dp.fill('#guideText', '직접 작성한 안내')
        dp.keyboard.press('Control+s')
        dp.wait_for_function("document.querySelector('#tempCount').textContent === '1'")
        wait_settle(dp, 500)
        # 미연결 상태 임시저장 → 기기에 먼저 저장되고 로그인 안내 창이 바로 뜬다
        dp.wait_for_selector('#cloudDialog[open]')
        check('미연결 임시저장 — 로그인 안내 창', '이 기기에 저장했어요' in dp.inner_text('#cloudDialog p'), dp.inner_text('#cloudDialog p'))
        check('보호자 문서에 차트번호 미노출', dp.evaluate('!window.__hrApp.getHtml().includes("012345")'))
        dp.reload(wait_until='load')
        dp.click('#btnTempSave')
        dp.wait_for_function("!document.querySelector('#btnTempSave').disabled")
        check('새로고침 후 같은 초안 갱신', dp.inner_text('#tempCount') == '1')
        dp.wait_for_selector('#cloudDialog[open]')
        close_cloud_login(dp)
        dp.fill('[data-field=date]', '2026-10-24')
        dp.fill('#pBreed', '코리안숏헤어')
        dp.fill('[data-field=wall1]', '6.8')
        dp.click('#btnTempSave')
        dp.wait_for_selector('#cloudDialog[open]')
        close_cloud_login(dp)
        check('같은 초안의 검사일·품종·수치 수정 후 한 건 유지', dp.inner_text('#tempCount') == '1')
        dp.click('#captureTextBtn')
        dp.fill('#captureText', '환자명: 나비 차트번호: 3388 종: 강아지 성별: MN 체중: 5.16 kg')
        dp.click('#captureParse')
        dp.once('dialog', lambda d: d.dismiss())
        dp.click('#captureApply')
        check('동명이환 전환 취소', dp.input_value('#pChart') == '012345' and dp.input_value('[data-field=weight]') == '4.57')
        dp.once('dialog', lambda d: d.accept())
        dp.click('#captureApply')
        check('다른 차트번호로 전환 시 이전 검사 분리', dp.input_value('#pChart') == '3388' and dp.input_value('[data-field=weight]') == '5.16' and dp.evaluate('!window.__hrApp.getState().visits[0].wall1'))
        dp.click('#btnTempSave')
        dp.wait_for_function("document.querySelector('#tempCount').textContent === '2'")
        dp.wait_for_selector('#cloudDialog[open]')
        close_cloud_login(dp)
        dp.click('#btnTempList')
        dp.wait_for_selector('.draft-row')
        check('동명이환 별도 보관', dp.locator('.draft-row').count() == 2)
        dp.fill('.draft-search', '012345')
        check('차트번호 검색', dp.locator('.draft-row').count() == 1)
        dp.once('dialog', lambda d: d.accept())
        dp.click('[data-act=load]')
        dp.wait_for_selector('#draftDialog', state='hidden')
        check('초안에 보관된 검사와 안내문 복원', dp.input_value('#guideText') == '직접 작성한 안내' and dp.input_value('[data-field=wall1]') == '6.8' and dp.input_value('[data-field=date]') == '2026-10-24')
        dw.clean('플러스벳 및 임시저장')
        dc.close()

        check_followup(browser)
        check_visit_weight(browser)
        check_clipboard(browser, synth, synth_wall)
        check_ui_polish(browser)
        check_comorbid(browser)
        check_echo_layout(browser)
        check_normal(browser)
        check_drafts_done(browser)
        check_verdict_edit(browser)
        check_recheck_months(browser)
        browser.close()
    srv.shutdown()

    print(f'\n{"FAILED" if failures else "PASS"} — {checks} checks, {len(failures)} failed')
    if failures:
        for f in failures:
            print(' -', f)
        sys.exit(1)
    print('스크린샷:', SHOT_DIR)


if __name__ == '__main__':
    run()
