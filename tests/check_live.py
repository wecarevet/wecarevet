"""라이브(GitHub Pages) 검증 — 콘솔 에러·가로 넘침·핵심 기능"""
import os, pathlib, json
from playwright.sync_api import sync_playwright
LIBS = pathlib.Path('/workspace/work/browserlibs/root')
dirs = sorted({str(x.parent) for x in LIBS.rglob('*.so*')})
if dirs: os.environ['LD_LIBRARY_PATH'] = ':'.join(dirs)
EXE = '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
BASE = 'https://wecarevet.github.io/wecarevet/'

def mk(b, w=390, h=844):
    pg = b.new_page(viewport={'width': w, 'height': h})
    errs = []
    pg.on('console', lambda m: errs.append(m.type + ': ' + m.text[:110]) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)[:110]))
    return pg, errs

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=EXE)

    # 1) LoL 매니저 V35
    pg, errs = mk(b)
    pg.goto(BASE + 'lol-manager.html?v=35'); pg.wait_for_timeout(2500)
    lol = pg.evaluate("""() => ({
      title: document.title,
      booted: typeof b4ItemOrder === 'function',
      order: (typeof b4ItemOrder === 'function') ? (function(){
        try{ createState('T1'); const s=createSeries('GEN',3,'regular',{}); s.meta.pressDone=true; startDraft(s); autoDraftRun();
             D.assign.me=recommendAssign(dMyPicks()); D.assign.opp=aiAssign(dOppPicks(), D.oppId); D.result=evalDraft(); startMatch(D.result);
             const plan=b4ItemPlan('me','MID'), ord=b4ItemOrder('me','MID');
             return plan[ord[0]].kind + '>' + plan[ord[1]].kind; }catch(e){ return 'ERR '+e; }
      })() : 'no',
      gold: (typeof b4PassiveGold === 'function') ? b4PassiveGold(605) : null,
      cloudFn: typeof cloudHealth === 'function'
    })""")
    lol['errs'] = errs
    lol['over'] = pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")
    print('LOL', json.dumps(lol, ensure_ascii=False)[:600])
    pg.close()

    # 2) 주식
    pg, errs = mk(b)
    pg.goto(BASE + 'stocks.html'); pg.wait_for_timeout(1200)
    pg.evaluate("""() => localStorage.setItem('wcv.stocks.v2', JSON.stringify({fav:[],holdings:{'SCHD':{qty:100,avg:30},'AAPL':{qty:10,avg:200}},custom:[],sort:'fav',group:'all',cur:null}))""")
    pg.reload(); pg.wait_for_timeout(1500)
    pg.click('button[data-tab="port"]'); pg.wait_for_timeout(900)
    st = pg.evaluate("""() => { const t=document.getElementById('portTaxBox').innerText;
      return {annual:(t.match(/연 배당 \\(세전\\)\\n?(\\S+)/)||[])[1]||null,
              cg:/양도소득세/.test(t), fin:/금융소득/.test(t), bars:document.querySelectorAll('#portTaxBox .cal .col').length}; }""")
    st['errs'] = errs
    st['over'] = pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")
    print('STOCKS', json.dumps(st, ensure_ascii=False)[:400])
    pg.close()

    # 3) 마듀
    pg, errs = mk(b)
    pg.goto(BASE + 'md-meta.html'); pg.wait_for_timeout(900)
    pg.click('button[data-tab="calc"]'); pg.wait_for_timeout(400)
    pg.click('#dlSample'); pg.wait_for_timeout(700)
    md = pg.evaluate("""() => { const t=document.getElementById('dlResult').innerText;
      return {hint:document.getElementById('dlHint').textContent,
              core:(t.match(/초동 성공률\\n?([0-9.]+%)/)||[])[1]||null,
              traps:(t.match(/패트랩 포착률\\n?([0-9.]+%)/)||[])[1]||null,
              choke:document.querySelectorAll('#chokeBox details').length}; }""")
    md['errs'] = errs
    md['over'] = pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")
    print('MD', json.dumps(md, ensure_ascii=False)[:400])
    pg.close()

    # 4) 런처 · 생활
    for name in ['my.html', 'life.html']:
        pg, errs = mk(b)
        pg.goto(BASE + name); pg.wait_for_timeout(1200)
        info = {'errs': [e for e in errs if 'stocks.json' not in e], 'over': pg.evaluate("() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")}
        if name == 'my.html':
            info['links'] = pg.evaluate("() => Array.from(document.querySelectorAll('a.card')).map(a=>a.getAttribute('href'))")
        else:
            info['tabs'] = pg.evaluate("() => document.querySelectorAll('button[data-tab]').length")
        print(name.upper(), json.dumps(info, ensure_ascii=False)[:600])
        pg.close()
    b.close()
