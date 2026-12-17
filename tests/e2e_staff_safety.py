"""Synthetic records only. Run with Playwright Chromium and no external requests."""
import os
from pathlib import Path
from urllib.parse import urlsplit, unquote
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]


def local(route):
    url = urlsplit(route.request.url)
    path = (root / unquote(url.path.lstrip('/'))).resolve()
    if url.netloc == 'localhost' and route.request.method == 'GET' and root in path.parents and path.is_file():
        return route.fulfill(path=str(path))
    route.abort()


with sync_playwright() as pl:
    browser = pl.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'), args=['--disable-gpu'])
    t = browser.new_page(viewport={'width': 390, 'height': 844})
    t.route('**/*', local)
    errors = []
    t.on('pageerror', lambda err: errors.append(str(err)))
    t.set_default_timeout(4500)
    t.goto('http://localhost/dose.html')
    assert t.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not t.input_value('#pWeight')
    t.fill('#pName', 'TEST-A')
    t.fill('#pWeight', '5')
    t.click('#addRxBtn')
    assert t.inner_text('#shWeight') == '5 kg'
    for key, new, old in [('pWeight','10','5'), ('pId','123',''), ('pName','TEST-B','TEST-A')]:
        t.fill('#'+key, new)
        assert t.is_visible('#sheetAlert')
        t.click('#addRxBtn')
        assert t.locator('#rxBody .nm:not(:empty)').count() == 1
        assert t.inner_text('#shName') == 'TEST-A'
        t.emulate_media(media='print')
        assert not t.is_visible('#sheet')
        t.emulate_media(media='screen')
        t.fill('#'+key, old)
        assert not t.is_visible('#sheetAlert')
    t.once('dialog', lambda d: d.accept('TEST'))
    t.click('#customBtn')
    for k in ['doseUse', 'concVal', 'freqSel']:
        assert t.input_value('#'+k) == ''
    t.once('dialog', lambda d: d.accept())
    t.click('#clearRxBtn')
    assert not t.locator('#rxBody .nm:not(:empty)').count()
    t.goto('http://localhost/checkup.html', wait_until='domcontentloaded')
    assert t.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not t.input_value('[data-k=temp]') and not t.input_value('[data-k=bp]')
    assert not t.locator('.chips input:checked').count()
    t.click('#confirmVitals')
    assert t.input_value('[data-k=temp]') == '39' and t.input_value('[data-k=bp]') == '125'
    t.fill('[data-k=temp]', '36')
    t.fill('[data-k=bp]', '80')
    t.click('#confirmVitals')
    assert t.input_value('[data-k=temp]') == '36'
    assert not t.locator('[data-group=temp] input:checked').count()
    t.click('#btnAsmAuto')
    text = t.input_value('#assessmentPreview')
    assert text.count('낮습니다') == 2 and '양호' not in text and '고혈압' not in text, text
    t.click("#assessmentCancel")
    t.evaluate("() => {window.__wcLab.render('USG 1.032'); window.__wcLab.apply()}")
    assert t.is_checked("[data-k=ck2]") and not t.is_checked("[data-k=ck1]")
    assert not errors, errors
    browser.close()
    print('Staff safety checks passed')

with sync_playwright() as pl:
    browser = pl.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'), args=['--disable-gpu'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    ctx.route('**/*', local)
    ctx.set_default_timeout(6500)
    page = ctx.new_page()
    for name in ['soap','discharge','remind']:
        page.goto('http://localhost/' + name + '.html')
        button = page.locator('#handoutPdf')
        if name == 'soap':
            page.fill('#pName', 'TESTPET')
            page.fill('#soapOut', 'INTERNAL_PRIVATE')
            page.fill('#kakaoOut', 'OWNER_TEXT')
        elif name == 'discharge':
            page.fill('#petName', 'TESTPET')
            page.fill('#medNote', 'OWNER_TEXT')
        else:
            button = page.locator('[data-pdf]:visible').first
            page.fill('#vPet', 'TESTPET')
            page.locator('[id^=ta-]:visible').first.fill('OWNER_TEXT')
            page.fill('#vPet', 'DIFFERENT')
            assert button.is_disabled()
            page.fill('#vPet', 'TESTPET')
        with ctx.expect_page() as opened:
            button.click()
        draft = opened.value
        draft.wait_for_function("document.querySelector('#body')?.value.includes('OWNER_TEXT')")
        assert draft.input_value('#pet') == 'TESTPET'
        assert 'INTERNAL_PRIVATE' not in draft.input_value('#body')
        assert draft.url == 'http://localhost/handout.html'
        assert draft.evaluate('window.opener === null')
        draft.reload()
        assert not draft.input_value('#body')
        draft.close()
    browser.close()
    print('Owner handout transfer passed')
