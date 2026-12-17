"""로컬 페이지 검증 — 콘솔 에러 · 가로 넘침 · 핵심 인터랙션 (Playwright, file://)

사용: python3 check_pages.py stocks [md-meta] [my] [life] [lol]
"""
import json, os, sys, pathlib
from playwright.sync_api import sync_playwright

# 번들 라이브러리 (libnspr4 등 시스템 미설치분)
_LIBS = pathlib.Path('/workspace/work/browserlibs/root')
_dirs = sorted({str(x.parent) for x in _LIBS.rglob('*.so*')}) if _LIBS.exists() else []
if _dirs: os.environ['LD_LIBRARY_PATH'] = ':'.join(_dirs)

ROOT = pathlib.Path('/workspace/work/wc')
VIEWPORTS = [(390, 844), (1440, 900)]
targets = sys.argv[1:] or ['stocks']

def run(page, name, out):
    errs = []
    page.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type in ('error',) else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    url = 'file://' + str(ROOT / name)
    page.goto(url)
    page.wait_for_timeout(1200)
    out['console'] = errs
    out['overflow'] = page.evaluate("() => { const d=document.documentElement; return {sw:d.scrollWidth, cw:d.clientWidth, over: Math.max(0, d.scrollWidth-d.clientWidth)}; }")
    return page

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell')
    for name in [n if n.endswith('.html') else n + '.html' for n in targets]:
        for (w, h) in VIEWPORTS:
            pg = b.new_page(viewport={'width': w, 'height': h})
            out = {}
            try:
                run(pg, name, out)
                extra = {}
                if name == 'stocks.html':
                    # 보유 종목 주입 후 포트폴리오 탭 → 배당/세금 계산 확인
                    pg.evaluate("""() => {
                      const S = {fav:[], holdings:{'SCHD':{qty:100, avg:30}, 'AAPL':{qty:10, avg:200}, '360750':{qty:50, avg:18000}},
                                 custom:[], sort:'fav', group:'all', cur:null};
                      localStorage.setItem('wcv.stocks.v2', JSON.stringify(S));
                    }""")
                    pg.reload(); pg.wait_for_timeout(900)
                    pg.click('[data-tab="port"]'); pg.wait_for_timeout(700)
                    extra = pg.evaluate("""() => {
                      const box = document.getElementById('portTaxBox');
                      const txt = box ? box.innerText : '';
                      return {hasBox: !!box, len: txt.length,
                              annual: /연 배당/.test(txt), monthly: (txt.match(/월/g)||[]).length,
                              cg: /양도소득세/.test(txt), fin: /금융소득/.test(txt),
                              tiles: box ? box.querySelectorAll('.mtile').length : 0,
                              bars: box ? box.querySelectorAll('.cal .col').length : 0,
                              rows: box ? box.querySelectorAll('tbody tr').length : 0};
                    }""")
                    # 입력값 localStorage 저장 확인
                    pg.fill('#cgRealized', '500'); pg.fill('#finInterest', '120'); pg.wait_for_timeout(300)
                    extra['saved'] = pg.evaluate("() => localStorage.getItem('wcv.stocks.tax.v1')")
                    extra['after'] = pg.evaluate("() => document.getElementById('portTaxBox').innerText.slice(0,400)")
                out['extra'] = extra
            except Exception as e:
                out['fatal'] = str(e)
            print('===', name, f'{w}x{h}', json.dumps(out, ensure_ascii=False)[:1400])
            pg.close()
    b.close()
