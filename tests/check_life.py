"""life.html 세무·차량 D-day 상호작용 검증"""
import json, os, pathlib
from playwright.sync_api import sync_playwright
LIBS = pathlib.Path('/workspace/work/browserlibs/root')
dirs = sorted({str(x.parent) for x in LIBS.rglob('*.so*')})
if dirs: os.environ['LD_LIBRARY_PATH'] = ':'.join(dirs)
EXE = '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
URL = 'file:///workspace/work/wc/life.html'

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=EXE)
    pg = b.new_page(viewport={'width': 390, 'height': 844})
    errs = []
    pg.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.goto(URL); pg.wait_for_timeout(700)

    # 세무: 매출 3억, 경비 항목 1억, 기납부 100만
    pg.fill('#rev', '300000000')
    pg.fill('#interim', '1000000')
    pg.evaluate("""() => { const e=document.getElementById('rev'); e.dispatchEvent(new Event('input',{bubbles:true}));
                            const i=document.getElementById('interim'); i.dispatchEvent(new Event('input',{bubbles:true})); }""")
    pg.wait_for_timeout(400)
    tax = pg.evaluate("""() => ({
        biz: document.getElementById('rBiz').textContent,
        taxable: document.getElementById('rTaxable').textContent,
        gross: document.getElementById('rGross').textContent,
        all: document.getElementById('rAll').textContent,
        paid: document.getElementById('rPaid') ? document.getElementById('rPaid').textContent : null,
        diff: document.getElementById('rDiff') ? document.getElementById('rDiff').textContent : null,
        note: document.getElementById('rDiffNote') ? document.getElementById('rDiffNote').textContent : null,
        bracket: document.getElementById('rBracket').textContent
    })""")

    # 차량 탭: 보험 만기 + 정비 기록
    pg.click('button[data-tab="car"]'); pg.wait_for_timeout(400)
    pg.fill('#carInsDue', '2026-12-30')
    pg.fill('#odo', '25000')
    pg.evaluate("""() => { ['carInsDue','odo'].forEach(id=>{const e=document.getElementById(id); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));}); }""")
    pg.wait_for_timeout(500)
    car = pg.evaluate("""() => {
        const box = document.getElementById('carDday');
        return {rows: box.children.length, text: box.innerText.slice(0, 260), badge: document.getElementById('carInsBadge').textContent};
    }""")
    # localStorage 저장 확인 (새로고침 후 유지)
    pg.reload(); pg.wait_for_timeout(700)
    kept = pg.evaluate("""() => ({rev: document.getElementById('rev').value, interim: document.getElementById('interim').value})""")
    # 정비 기록을 넣은 상태(엔진오일 20,000km/2025-06-01) → D-day 계산 확인
    pg.evaluate("""() => {
      const raw = JSON.parse(localStorage.getItem('wecare.life.v2'));
      raw.car.maint = {oil: {km: 20000, d: '2025-06-01'}, tire: {km: 23000, d: '2026-06-01'}};
      raw.car.odo = 25000; raw.car.insDue = '2026-12-30';
      localStorage.setItem('wecare.life.v2', JSON.stringify(raw));
    }""")
    pg.reload(); pg.wait_for_timeout(700)
    pg.click('button[data-tab="car"]'); pg.wait_for_timeout(500)
    maint = pg.evaluate("""() => { const b=document.getElementById('carDday'); return {rows: b.children.length, text: b.innerText.slice(0,300)}; }""")
    print(json.dumps({'errs': errs, 'over': pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth-document.documentElement.clientWidth)"),
                      'tax': tax, 'car': car, 'kept': kept, 'maint': maint}, ensure_ascii=False)[:1400])
    b.close()
