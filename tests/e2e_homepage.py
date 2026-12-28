"""Homepage checks with local files and a simulated KST clock. No external traffic."""
import os
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HOME = "http://localhost/wecarevet/"


def local(path):
    file = (ROOT / unquote(path.removeprefix("/wecarevet/") or "index.html")).resolve()
    assert ROOT in file.parents and file.is_file(), path
    return file


def run(browser):
    page = browser.new_page(timezone_id="America/Los_Angeles", reduced_motion="reduce")
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def serve(route):
        url = urlsplit(route.request.url)
        if url.netloc != "localhost":
            return route.abort()
        return route.fulfill(path=local(url.path))

    page.route("**/*", serve)
    page.add_init_script("""Date.now = () => Date.parse("2026-12-15T09:30:00+09:00");
       Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>window.copied=s}})""")
    page.goto(HOME)
    assert page.locator("#wcStatus").get_attribute("data-state") == "soon"
    assert page.locator('.welcome .timetable #wcStatus').count() == 1
    assert page.locator('.welcome img').count() == 0
    assert page.locator('#doctor #vpPhoto').count() == 1
    assert page.evaluate("""() => {
        const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
        return new Set(ids).size === ids.length;
    }""")
    for href in page.eval_on_selector_all("a[href]", "links=>links.map(a=>a.href)"):
        url = urlsplit(href)
        if url.netloc == "localhost":
            file = local(url.path)
            if url.fragment:
                assert f'id="{url.fragment}"' in file.read_text(), href

    for width in (1440, 1280, 1101, 1024, 981, 980, 850, 820, 768, 661, 590, 430, 390, 360, 320):
        page.set_viewport_size({"width": width, "height": 780})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert page.is_visible(".timetable .way-link")
        assert page.eval_on_selector(".welcome h1", """node =>
            node.clientHeight <= 2 * parseFloat(getComputedStyle(node).lineHeight) + 1
        """), width
        assert page.is_visible(".visit-row") == (width > 820)
        assert page.is_visible("#wcBar") == (width <= 820)
        assert page.is_visible(".menu-open") == (width <= 980)

    page.click(".menu-open")
    assert page.is_visible("#siteMenu") and page.is_visible('#siteMenu a[href="pricing.html"]')
    page.keyboard.press("Escape")
    assert not page.is_visible("#siteMenu")
    assert page.locator(".menu-open").evaluate("btn=>btn===document.activeElement")

    cases = [(2, 599, "soon"), (2, 600, "open"), (2, 780, "break"), (2, 840, "open"),
             (2, 1179, "open"), (2, 1180, "cutoff"), (2, 1200, "closed"),
             (3, 660, "closed"), (5, 780, "open"), (5, 839, "open"),
             (5, 939, "open"), (5, 940, "cutoff"), (5, 960, "closed")]
    for dow, minute, state in cases:
        assert page.evaluate("([dow,min])=>WCUI.statusFor({dow,min}).state", [dow, minute]) == state

    page.click(".nav-book")
    assert page.is_visible("#booking")
    assert page.eval_on_selector("#booking", "el=>el.scrollWidth <= el.clientWidth")
    assert page.get_attribute("#date", "min") == "2026-12-15"
    for day, warning in (("14", "오늘"), ("16", "정기휴무")):
        page.fill("#date", "2026-12-" + day)
        assert page.is_disabled("#copyRequest") and warning in page.inner_text("#calendarNote")
        assert not page.inner_text("#bookingText")
    page.fill("#date", "2026-12-17")
    assert "13:00–14:00" in page.inner_text("#calendarNote")
    page.fill("#date", "2026-12-18")
    assert "점심시간 없이" in page.inner_text("#calendarNote")
    assert "13:00–14:00" not in page.inner_text("#calendarNote")
    page.select_option("#reason", label="심장초음파")
    page.select_option("#slot", "오후")
    assert "15:40" in page.inner_text("#calendarNote")
    page.click("#copyRequest")
    assert "심장초음파" in page.evaluate("window.copied")
    assert "2026-12-18 오후" in page.evaluate("window.copied")
    assert page.url == HOME and len(page.context.pages) == 1

    def clock(stamp):
        page.evaluate("s=>{Date.now=()=>Date.parse(s+'+09:00')}", "2026-12-" + stamp)
        page.dispatch_event("#date", "input")

    clock("18T15:40:00")
    assert page.is_disabled("#copyRequest")
    clock("18T13:00:00")
    assert page.is_enabled("#copyRequest")
    page.select_option("#slot", "오전")
    assert page.is_disabled("#copyRequest")
    page.click("#bookClose")
    page.set_viewport_size({"width": 1280, "height": 800})
    page.click(".visit-row [data-book]")
    assert not page.input_value("#date") and page.input_value("#reason") == "일반 진료"
    page.keyboard.press("Escape")
    page.click('a[href="#ask"]')
    assert page.evaluate("document.activeElement.id") == "askInput"
    page.click('.ask-chip[data-q="강아지 기침"]')
    assert page.is_visible("#askAnswer .ans-title")
    page.click('#guides [data-filter="circ"]')
    assert page.locator("#guides .dcard:visible").count() == 3
    page.click("#tab-papers")
    assert page.is_visible("#panel-papers")
    page.set_viewport_size({"width": 320, "height": 700})
    page.route("**/wecare-ui.js*", lambda route: route.abort())
    page.reload()
    assert page.is_visible(".visit-row .phone") and page.is_visible(".visit-row .white")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        run(chromium)
        chromium.close()
    print("Homepage checks passed")
