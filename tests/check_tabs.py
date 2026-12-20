"""모든 탭 클릭 스모크 — 콘솔 에러·가로 넘침 확인 (stocks · md-meta · life)"""
import os, pathlib, json
from playwright.sync_api import sync_playwright
LIBS = pathlib.Path('/workspace/work/browserlibs/root')
dirs = sorted({str(x.parent) for x in LIBS.rglob('*.so*')})
if dirs: os.environ['LD_LIBRARY_PATH'] = ':'.join(dirs)
EXE = '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
ROOT = pathlib.Path('/workspace/work/wc')

CASES = {
    'stocks.html': ['board', 'port', 'etf', 'backtest', 'fire', 'rebal'],
    'md-meta.html': ['tier', 'decks', 'calc', 'ban', 'news', 'memo'],
    'life.html': ['tax', 'car', 'life'],
}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=EXE)
    for f, tabs in CASES.items():
        for (w, h) in [(360, 780), (1440, 900)]:
            pg = b.new_page(viewport={'width': w, 'height': h})
            errs = []
            pg.on('console', lambda m: errs.append(m.type + ': ' + m.text[:120]) if m.type == 'error' else None)
            pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)[:120]))
            pg.goto('file://' + str(ROOT / f)); pg.wait_for_timeout(800)
            res = {}
            for t in tabs:
                sel = f'button[data-tab="{t}"]'
                if pg.query_selector(sel):
                    pg.click(sel); pg.wait_for_timeout(450)
                    res[t] = pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")
            print(f, f'{w}x{h}', 'over=', res, 'errs=', errs[:3])
            pg.close()
    b.close()
