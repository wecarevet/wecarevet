"""Offline regression checks for the report editor, run with python tests/e2e_checkup_phrases.py."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH') or None)
        t = browser.new_page(viewport={'width':1280, 'height':850})
        t.set_default_timeout(5000)
        errors = []
        t.on('pageerror',lambda e: errors.append(str(e)))
        t.on('dialog',lambda dialog: dialog.accept())
        t.route('http*/**',lambda route:route.abort())
        t.goto((ROOT/'checkup.html').as_uri())
        op = t.locator('[data-k=op]')
        check = t.locator('[data-k=check_points]')
        search = t.locator('#phraseQuery')
        row = t.locator('.wc-phrase')
        t.click('#btnPhrases')
        print('문구 수', row.count())
        assert row.count() >= 110
        search.fill('치석 1단계')
        t.locator('.wc-star').first.click()
        row.first.click()
        search.fill('슬개골 좌')
        row.first.click()
        t.click('#phrasePicked')
        assert row.count()==2
        t.click('#phraseApply')
        assert '치석' in op.inner_text() and '좌측' in op.inner_text() and not check.inner_text().strip()
        old=op.inner_text()
        assert old.index("치석") < old.index("좌측")
        t.click('#phraseUndo')
        assert not op.inner_text().strip()
        t.click("#btnAsmAuto")
        t.fill("#assessmentPreview","첫 초안")
        t.click("#assessmentAppend")
        assert op.inner_text()=="첫 초안"
        t.click("#btnAsmUndo")
        assert not op.inner_text().strip()
        t.keyboard.press('Control+/')
        t.click('#phraseFav')
        assert row.count()==1
        row.first.click()
        t.click('#phraseApply')
        op.fill(old)
        t.click('#phraseUndo')
        assert op.inner_text()==old
        t.click('#btnPhrases')
        search.fill('치석 1단계')
        row.first.click()
        t.click('#phraseApply')
        assert '이미' in t.inner_text('#phraseCount') and op.inner_text()==old
        t.click('#phraseClose')
        t.click('#btnAsmAuto')
        t.click('#assessmentCancel')
        assert op.inner_text()==old
        t.click('#btnAsmAuto')
        t.fill('#assessmentPreview','작성 초안')
        t.click('#assessmentAppend')
        assert op.inner_text()==old+'\n\n작성 초안'
        t.click('#btnAsmUndo')
        assert op.inner_text()==old
        t.click('#btnAsmAuto')
        t.fill('#assessmentPreview','교체 초안')
        t.click('#assessmentReplace')
        assert op.inner_text()=='교체 초안'
        op.fill('수정된 글')
        t.click('#btnAsmUndo')
        assert op.inner_text()=='수정된 글'
        t.evaluate("""() => window.__wcLab.applyDoc({fields:{pt_name:'새 환자',op:'새 소견'}})""")
        assert t.locator('#phraseUndo').is_hidden() and t.locator('#btnAsmUndo').is_hidden()
        assert op.inner_text()=='새 소견' and not check.inner_text().strip()
        msg=t.evaluate("""() => __wcLab.kakao({op:Array.from({length:15},(_,i)=>'소견'+i).join('\\n'),chk:Array.from({length:14},(_,i)=>'안내'+i).join('\\n')})""")
        assert '소견14' in msg and '안내13' in msg
        t.click('#btnPhrases')
        t.click('#phraseFav')
        assert row.count()==1
        for width in [1280,390,360]:
            t.set_viewport_size({'width':width,'height':800})
            assert t.evaluate("() => {let e=document.querySelector('#phraseDialog');return e.scrollWidth<=e.clientWidth&&e.getBoundingClientRect().right<=innerWidth+1}")
            if os.getenv('SHOTS'):
                t.screenshot(path='/tmp/phrase'+str(width)+'.png')
        t.emulate_media(media='print')
        assert t.locator('#phraseDialog').is_hidden()
        t.emulate_media(media='screen')
        t.keyboard.press('Escape')
        assert t.locator('#phraseDialog').is_hidden()
        assert not errors,errors
        browser.close()
        print('PASS')


if __name__=='__main__':
    run()
