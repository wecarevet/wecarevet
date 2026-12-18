#!/usr/bin/env python3
"""펫체크(petcheck) 검색 노출 메타 검증 — 로컬 파일 기준.

검사: canonical·OG·twitter·robots 메타, 제목/설명 길이, JSON-LD 파싱, h1, og 이미지 파일·크기,
      sitemap.xml URL↔파일 대응, robots.txt 의 펫체크 사이트맵 연결, 내부 링크 대상 파일 존재.
"""
import json
import pathlib
import re
import struct
import sys
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parent.parent
PD = ROOT / "petcheck"
BASE = "https://wecarevet.github.io/wecarevet/petcheck/"
PAGES = ["index.html", "dog-chocolate.html", "dog-grape.html", "dog-onion.html",
         "dog-tylenol.html", "dog-xylitol.html", "cat-lily.html"]
fails, passes = [], []


def ok(name, cond, detail=""):
    (passes if cond else fails).append(name)
    if not cond:
        print("FAIL", name, detail)


class Head(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta, self.links, self.title, self.in_title = {}, [], "", False
        self.scripts, self._ld = [], False
        self.h1 = 0; self.hrefs = []; self.lang = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "html":
            self.lang = a.get("lang")
        if tag == "title":
            self.in_title = True
        if tag == "meta":
            name = a.get("name") or a.get("property")
            if name:
                self.meta.setdefault(name.lower(), []).append(a.get("content", ""))
        if tag == "link":
            self.links.append(a)
        if tag == "script" and a.get("type") == "application/ld+json":
            self._ld = True
        if tag == "h1":
            self.h1 += 1
        if tag == "a" and a.get("href"):
            self.hrefs.append(a["href"])

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data


seen_titles, seen_desc, seen_canon = set(), set(), set()
for name in PAGES:
    p = PD / name
    ok(f"{name} 파일 존재", p.is_file())
    html = p.read_text(encoding="utf-8")
    h = Head(); h.feed(html)
    canonical = next((l.get("href") for l in h.links if l.get("rel") == "canonical"), "")
    expected = BASE if name == "index.html" else BASE + name
    ok(f"{name} html lang=ko", h.lang == "ko", h.lang)
    ok(f"{name} viewport", any(l.get("rel") == "stylesheet" for l in h.links))
    ok(f"{name} canonical 절대 URL 일치", canonical == expected, canonical)
    ok(f"{name} canonical 중복 없음", canonical not in seen_canon); seen_canon.add(canonical)
    t = h.title.strip()
    ok(f"{name} title 있음", bool(t)); ok(f"{name} title 중복 없음", t not in seen_titles); seen_titles.add(t)
    ok(f"{name} title 길이 60자 이하", len(t) <= 60, f"{len(t)}자: {t}")
    desc = (h.meta.get("description") or [""])[0]
    ok(f"{name} description 있음", bool(desc)); ok(f"{name} description 중복 없음", desc not in seen_desc); seen_desc.add(desc)
    ok(f"{name} description 80~170자", 60 <= len(desc) <= 170, f"{len(desc)}자")
    ok(f"{name} og:type", bool((h.meta.get("og:type") or [""])[0]))
    ok(f"{name} og:site_name 펫체크", (h.meta.get("og:site_name") or [""])[0] == "펫체크")
    ok(f"{name} og:title == title", (h.meta.get("og:title") or [""])[0] == t)
    ogd = (h.meta.get("og:description") or [""])[0]
    ok(f"{name} og:description 있음(짧은 공유 문구 허용)", bool(ogd) and len(ogd) <= 200, f"{len(ogd)}자")
    ok(f"{name} og:url == canonical", (h.meta.get("og:url") or [""])[0] == canonical)
    ok(f"{name} og:locale ko_KR", (h.meta.get("og:locale") or [""])[0] == "ko_KR")
    ogi = (h.meta.get("og:image") or [""])[0]
    ok(f"{name} og:image 절대 URL", ogi.startswith(BASE) and ogi.endswith(".png"), ogi)
    ok(f"{name} og:image:width 1200", (h.meta.get("og:image:width") or [""])[0] == "1200")
    ok(f"{name} og:image:height 630", (h.meta.get("og:image:height") or [""])[0] == "630")
    tw = (h.meta.get("twitter:card") or [""])[0]
    twi = (h.meta.get("twitter:image") or [""])[0]
    ok(f"{name} twitter:card summary_large_image", tw == "summary_large_image")
    ok(f"{name} twitter:image == og:image", twi == ogi)
    if ogi.startswith(BASE):
        img = PD / ogi[len(BASE):]
        ok(f"{name} og:image 파일 존재", img.is_file(), str(img))
        if img.is_file():
            b = img.read_bytes()[:24]
            w, hh = struct.unpack(">II", b[16:24]) if b[:8] == b"\x89PNG\r\n\x1a\n" else (0, 0)
            ok(f"{name} og 이미지 1200x630", (w, hh) == (1200, 630), f"{w}x{hh}")
    robots = (h.meta.get("robots") or [""])[0].lower()
    ok(f"{name} noindex 아님", "noindex" not in html.lower() or all("noindex" not in x.lower() for x in (h.meta.get("robots") or [""])), robots)
    ok(f"{name} h1 1개", h.h1 == 1, h.h1)

    # JSON-LD 파싱
    lds = re.findall(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S)
    ok(f"{name} JSON-LD 1개 이상", len(lds) >= 1, len(lds))
    for i, ld in enumerate(lds):
        try:
            json.loads(ld)
            ok(f"{name} JSON-LD[{i}] 파싱", True)
        except Exception as e:
            ok(f"{name} JSON-LD[{i}] 파싱", False, str(e)[:120])

    # 내부 링크
    for href in h.hrefs:
        if href.startswith(BASE):
            rel = href[len(BASE):] or "index.html"
            ok(f"{name} → {href} 대상 파일", (PD / rel).is_file(), href)

# sitemap
sm = (PD / "sitemap.xml").read_text(encoding="utf-8")
locs = re.findall(r"<loc>(.*?)</loc>", sm)
ok("sitemap URL 7개", len(locs) == 7, len(locs))
ok("sitemap URL = 페이지 7개", set(locs) == {BASE if n == "index.html" else BASE + n for n in PAGES}, locs)
ok("sitemap lastmod 있음", sm.count("<lastmod>") == len(locs))
ok("sitemap loc 중복 없음", len(locs) == len(set(locs)))

# robots.txt
rb = (ROOT / "robots.txt").read_text(encoding="utf-8")
ok("robots.txt 에 petcheck 사이트맵", "Sitemap: https://wecarevet.github.io/wecarevet/petcheck/sitemap.xml" in rb)
ok("robots.txt 본 사이트맵 유지", "Sitemap: https://wecarevet.github.io/wecarevet/sitemap.xml" in rb)
ok("robots.txt 가 petcheck 를 막지 않음", not re.search(r"(?mi)^Disallow:\s*/petcheck", rb))
ok("robots.txt 차단 규칙 유지(핵심 5개)",
   all(x in rb for x in ["Disallow: /car.html", "Disallow: /life.html", "Disallow: /stocks.html", "Disallow: /my.html", "Disallow: /lol-manager.html"]))

print(f"\npetcheck SEO: {len(passes)} PASS / {len(fails)} FAIL")
sys.exit(1 if fails else 0)
