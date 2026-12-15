"""Offline browser regression checks for the public clinic and guardian pages.

Run with python tests/e2e_clinic_pages.py. CHROMIUM_PATH can specify the browser.
External resources (including webfonts) are blocked, so the test verifies each
element's CSS font stack rather than the availability of the font CDN.
"""
import os
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from e2e_homepage import HOME, ROOT, local


PAGES = {
    name + ".html" for name in """
    index anesthesia atopy cancer cie dental diabetes heart iliopsoas kidney
    pancreatitis senior urology bcs food growth homecare vaccine water-food
    faq intake pricing visit
    """.split()
}


def check(page, name, width):
    mobile = width <= 820
    collapsed = width <= 980
    page.set_viewport_size({"width": width, "height": 844})
    page.goto(HOME + name)
    body = "body.wc-home" if name == "index.html" else "body.wc-detail"
    assert page.is_visible(body), "missing page theme"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "horizontal overflow"
    assert page.evaluate("""() => {
        const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
        return new Set(ids).size === ids.length;
    }"""), "duplicate IDs"
    assert page.locator("h1").is_visible() and page.inner_text("h1").strip(), "heading not visible"
    assert page.is_visible("main:visible, .main:visible, .sec:visible, .sect:visible"), "missing content"
    assert page.is_visible(".topbar .site-head .nav-book"), "booking shortcut missing"
    if name != "index.html":
        assert page.locator(".wc-service").count() == 2, "contact links missing"
        assert page.is_visible(".wc-service") == (not mobile), "contact links breakpoint"
        assert page.locator(".hero").evaluate("el=>el.id==='main'"), "skip link destination"
    assert page.is_visible("#wcStatus"), "clinic status missing"
    assert page.locator("#wcBar").count() == 1 and page.is_visible("#wcBar") == mobile, "action bar"
    assert page.locator("#wcBar a").count() == 3, "missing contact shortcuts"
    for selector in ("body", "h1", ".site-head .nav-book"):
        first = page.eval_on_selector(selector, "el=>getComputedStyle(el).fontFamily.split(',')[0]")
        assert "Pretendard" in first, f"{selector} uses {first}"

    assert page.is_visible(".menu-open") == collapsed, "menu breakpoint"
    if collapsed:
        assert not page.is_visible("#siteMenu"), "menu already expanded"
        page.click(".menu-open")
        assert page.get_attribute(".menu-open", "aria-expanded") == "true"
    assert page.is_visible("#siteMenu"), "navigation not visible"
    link = page.locator("#siteMenu").get_by_role("link", name="진료 안내", exact=True)
    assert link.is_visible(), "missing care link"
    assert link.evaluate("a => a.href") in (HOME + "#core", HOME + "index.html#core"), "care link"
    if collapsed:
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "expanded menu overflow"
        page.keyboard.press("Escape")
        assert not page.is_visible("#siteMenu"), "menu did not close"

    page.click(".site-head .nav-book")
    assert page.is_visible("#booking[open]"), "booking dialog did not open"
    assert page.eval_on_selector("#booking", """el => {
        const box = el.getBoundingClientRect();
        return box.left >= -1 && box.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth;
    }"""), "booking dialog overflow"
    assert page.inner_text("#bookingText").strip(), "empty inquiry"
    page.click("#bookClose")
    assert not page.is_visible("#booking"), "booking dialog did not close"
    assert page.url == HOME + name and len(page.context.pages) == 1, "unexpected navigation"


def run(browser):
    expected = PAGES | {f.name for f in ROOT.glob("*.html") if "wecare-ui.js" in f.read_text()}
    page = browser.new_page(reduced_motion="reduce")
    page.set_default_timeout(3500)
    failures = []
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def serve(route):
        url = urlsplit(route.request.url)
        if url.netloc != "localhost":
            return route.abort()
        try:
            file = local(url.path)
        except AssertionError:
            errors.append("missing local resource " + url.path)
            return route.abort()
        route.fulfill(path=file)

    page.route("**/*", serve)
    for name in sorted(expected):
        for width in (320, 390, 768, 900, 1024, 1280):
            errors.clear()
            try:
                check(page, name, width)
            except Exception as exc:
                errors.append(str(exc) or repr(exc))
            if errors:
                failures.append(f"{name} at {width}px: " + " | ".join(errors))
    assert not failures, "\n" + "\n".join(failures)
    print(f"PASS {len(expected)} pages at 320, 390, 768, 900, 1024 and 1280px")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        run(chromium)
        chromium.close()
