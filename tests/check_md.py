"""md-meta · my · life · lol-manager 상호작용 검증 (Playwright, file://)"""
import json, os, sys, pathlib
from playwright.sync_api import sync_playwright

LIBS = pathlib.Path('/workspace/work/browserlibs/root')
dirs = sorted({str(x.parent) for x in LIBS.rglob('*.so*')}) if LIBS.exists() else []
if dirs: os.environ['LD_LIBRARY_PATH'] = ':'.join(dirs)
EXE = '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
ROOT = pathlib.Path('/workspace/work/wc')

def new(b, w=390, h=844):
    pg = b.new_page(viewport={'width': w, 'height': h})
    errs = []
    pg.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    return pg, errs

def over(pg):
    return pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=EXE)
    mode = sys.argv[1] if len(sys.argv) > 1 else 'all'

    if mode in ('all', 'md'):
        pg, errs = new(b)
        pg.goto('file://' + str(ROOT / 'md-meta.html')); pg.wait_for_timeout(700)
        pg.click('button[data-tab="calc"]'); pg.wait_for_timeout(400)
        pg.click('#dlSample'); pg.wait_for_timeout(600)
        info = pg.evaluate("""() => {
          const box=document.getElementById('dlResult');
          const t=box.innerText;
          return {rows: box.querySelectorAll('[data-dl-tag]').length/5,
                  hint: document.getElementById('dlHint').textContent,
                  has5: t.includes('선공 5장'), has6: t.includes('후공 6장'),
                  core: (t.match(/초동 성공률\\n?([0-9.]+%)/)||[])[1] || null,
                  traps: (t.match(/패트랩 포착률\\n?([0-9.]+%)/)||[])[1] || null,
                  dead: (t.match(/호감패 말림률\\n?([0-9.]+%)/)||[])[1] || null,
                  real: (t.match(/실질 초동 성공\\n?([0-9.]+%)/)||[])[1] || null,
                  choke: document.querySelectorAll('#chokeBox details').length,
                  text: t.slice(0,300)};
        }""")
        # 태그 변경 → 확률 재계산
        before = pg.evaluate("() => (document.getElementById('dlResult').innerText.match(/초동 성공률\\n?([0-9.]+%)/)||[])[1]||null")
        pg.click('#dlResult [data-dl-tag="0"][data-v="0"]'); pg.wait_for_timeout(300)
        after = pg.evaluate("() => (document.getElementById('dlResult').innerText.match(/초동 성공률\\n?([0-9.]+%)/)||[])[1]||null")
        # 붙여넣기 형식 여러 종류
        parsed = pg.evaluate("""() => {
          const el=document.getElementById('dlText');
          el.value = '증식의 G 3장\\n멀챠미 푸와로스 x2\\n1 이펙트 뷰러\\n드롤 & 로크 버드 2';
          document.getElementById('dlRun').click();
          const t=document.getElementById('dlResult').innerText;
          return {hint: document.getElementById('dlHint').textContent,
                  idx: (t.match(/메인 (\\d+)장/)||[])[1],
                  core: (t.match(/초동 (\\d+)/)||[])[1]};
        }""")
        print('MD', json.dumps({'errs': errs, 'over': over(pg), 'sample': info, 'tagChange': [before, after], 'formats': parsed}, ensure_ascii=False)[:1500])
        pg.close()

    b.close()
