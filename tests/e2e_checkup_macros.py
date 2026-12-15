"""Run offline with python tests/e2e_checkup_macros.py and a Playwright Chromium."""
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def check(page):
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('dialog', lambda dialog: dialog.accept())
    page.route('http*/**', lambda route: route.abort())
    page.goto((ROOT / 'checkup.html').as_uri())

    op = page.locator('[data-k=op]')
    care = page.locator('[data-k=check_points]')
    dialog = page.locator('#macroDialog')
    output = page.locator('#macroOutput')
    search = page.locator('#macroSearch')
    apply = page.locator('#macroApply')
    undo = page.locator('#macroUndo')

    def choose(code):
        page.locator(f'#macroChoices button[data-code="{code}"]').click()

    def preview(code, part='op'):
        return page.locator(f'#macroPreview [data-code="{code}"] textarea[data-part="{part}"]')

    def report():
        return (op.inner_text().strip(), care.inner_text().strip())

    # Selection, replacement of mutually exclusive findings and cancellation.
    initial = ('작성 중인 종합 소견', '기존 보호자 안내')
    op.fill(initial[0])
    care.fill(initial[1])
    page.click('#btnMacros')
    expect(output).to_have_value('op')
    choose('담소')
    expect(preview('담소')).to_be_visible()
    choose('담소')
    expect(preview('담소')).to_be_hidden()
    choose('담소')
    choose('담다')
    expect(preview('담소')).to_be_hidden()
    expect(preview('담다')).to_be_visible()
    page.click('#macroClose')
    assert report() == initial

    # Each entry point targets its own field. Repeating a macro is idempotent.
    for button, mode, index in [('#btnMacros', 'op', 0), ('#btnCareMacros', 'care', 1)]:
        page.click(button)
        expect(output).to_have_value(mode)
        choose('치경')
        text = preview('치경', mode).input_value().strip()
        assert text
        apply.click()
        expect(dialog).to_be_hidden()
        added = report()
        assert added[index].startswith(initial[index]) and text in added[index]
        assert added[1-index] == initial[1-index]
        page.click(button)
        choose('치경')
        if apply.is_enabled():
            apply.click()
        assert report() == added
        if dialog.is_visible():
            page.click('#macroClose')
        undo.click()
        assert report() == initial

    # Batch entry, user edits and the order of the chosen codes in both sections.
    page.keyboard.press('Control+Period')
    expect(dialog).to_be_visible()
    output.select_option('both')
    search.fill('담소 치경')
    search.press('Enter')
    edits = ('직접 고친 소견', '직접 고친 관리 문구')
    following = []
    for part, edit in zip(('op', 'care'), edits):
        preview('담소', part).fill(edit)
        text = preview('치경', part).input_value().strip()
        assert text
        following.append(text)

    for width in (390, 1280):
        page.set_viewport_size({'width': width, 'height': 820})
        assert dialog.evaluate("""dialog => {
            const box = dialog.getBoundingClientRect();
            return box.left >= -1 && box.right <= innerWidth + 1 &&
              box.top >= -1 && box.bottom <= innerHeight + 1 &&
              dialog.scrollWidth <= dialog.clientWidth + 1;
        }"""), width
    page.emulate_media(media='print')
    expect(dialog).to_be_hidden()
    page.emulate_media(media='screen')
    expect(dialog).to_be_visible()
    assert report() == initial
    search.focus()
    page.keyboard.press('Control+Enter')
    expect(dialog).to_be_hidden()
    for current, original, edit, tail in zip(report(), initial, edits, following):
        assert current.startswith(original)
        assert current.index(edit) < current.index(tail)
    undo.click()
    assert report() == initial

    # Only shortcut codes are pinned. Edits, including patient details, stay local to the draft.
    page.click('#btnMacros')
    choose('담소')
    preview('담소').fill('임시 편집 내용')
    page.click('#macroStore')
    assert page.evaluate("localStorage.getItem('wc.checkup.macro-codes.v1')") == '["담소"]'
    page.click('#macroClose')
    page.click('#btnMacros')
    page.click('#macroLoad')
    assert '임시 편집 내용' not in preview('담소').input_value()
    output.select_option('both')
    preview('담소', 'care').fill('매우 긴 문장입니다. ' * 500)
    apply.click()
    assert dialog.is_visible() and '인쇄' in page.inner_text('#macroNotice')
    page.click('#macroClose')
    assert report() == initial

    # Undo may not discard a clinician's subsequent changes.
    page.click('#btnMacros')
    choose('담소')
    assert edits[0] not in preview('담소').input_value()
    apply.click()
    op.fill('삽입 후 직접 작성한 소견')
    if undo.is_visible() and undo.is_enabled():
        undo.click()
    assert report() == ('삽입 후 직접 작성한 소견', initial[1])

    # Loading a different record must drop both pending drafts and undo state.
    page.click('#btnCareMacros')
    choose('치경')
    apply.click()
    expect(undo).to_be_visible()
    page.click('#btnMacros')
    choose('담소')
    preview('담소').fill('다른 문서에 남으면 안 되는 초안')
    page.evaluate("""() => window.__wcLab.applyDoc({
        fields: {pt_name:'테스트', op:'새 소견', check_points:'새 안내'}
    })""")
    expect(dialog).to_be_hidden()
    expect(undo).to_be_hidden()
    page.click('#btnMacros')
    expect(preview('담소')).to_be_hidden()
    choose('담소')
    assert '다른 문서' not in preview('담소').input_value()
    page.keyboard.press('Escape')
    assert report() == ('새 소견', '새 안내')
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH') or None)
        check(browser.new_page(viewport={'width': 1280, 'height': 850}))
        browser.close()
    print('PASS')
