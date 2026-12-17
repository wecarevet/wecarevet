#!/usr/bin/env python3
"""펫체크 OG 이미지(1200×630) 생성 — SNS·메신저 공유 카드.

실행: python3 petcheck/tools/build_og.py
결과: petcheck/og.png, og-chocolate.png, og-grape.png, og-xylitol.png,
      og-onion.png, og-tylenol.png, og-lily.png
"""
import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[1]
FONT = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf"
FONT_B = FONT  # 굵게는 stroke로 흉내
W, H = 1200, 630

CARDS = [
    ("og.png", "먹은 양으로 위험도를,\n증상으로 응급도를", "초콜릿·포도·자일리톨·양파·타이레놀·백합 53개 항목"),
    ("og-chocolate.png", "강아지 초콜릿 중독", "종류와 양으로 위험 구간을 계산합니다"),
    ("og-grape.png", "강아지 포도·건포도", "한 알도 안전하다고 볼 수 없습니다"),
    ("og-xylitol.png", "강아지 자일리톨", "0.1g/kg 저혈당 · 0.5g/kg 긴급 간손상"),
    ("og-onion.png", "강아지 양파·마늘", "3~5일 뒤에 빈혈이 나타납니다"),
    ("og-tylenol.png", "강아지 타이레놀", "사람 해열제는 반려동물에게 독입니다"),
    ("og-lily.png", "고양이 백합", "꽃가루만 묻어도 응급입니다"),
]


def gradient():
    img = Image.new("RGB", (W, H), "#0b2b47")
    d = ImageDraw.Draw(img)
    for x in range(W):
        t = x / W
        # 왼쪽 네이비 → 오른쪽 딥틸
        r = int(10 + 6 * t)
        g = int(38 + 74 * t)
        b = int(66 + 42 * t)
        d.line([(x, 0), (x, H)], fill=(r, g, b))
    # 부드러운 원형 하이라이트
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse([820, -260, 1500, 420], fill=(127, 224, 205, 26))
    img = Image.alpha_composite(img.convert("RGBA"), glow).convert("RGB")
    return img


def paw(d, cx, cy, s, color):
    # 발바닥 + 발가락 4개
    d.ellipse([cx - s * 0.62, cy - s * 0.05, cx + s * 0.62, cy + s * 0.72], fill=color)
    for dx, dy, r in ((-0.62, -0.52, 0.27), (-0.21, -0.72, 0.25), (0.21, -0.72, 0.25), (0.62, -0.52, 0.27)):
        d.ellipse([cx + s * (dx - r), cy + s * (dy - r), cx + s * (dx + r), cy + s * (dy + r)], fill=color)


def build(name, title, sub):
    img = gradient()
    d = ImageDraw.Draw(img)
    f_brand = ImageFont.truetype(FONT_B, 42)
    f_title = ImageFont.truetype(FONT_B, 66 if "\n" in title else 76)
    f_sub = ImageFont.truetype(FONT, 30)
    f_tag = ImageFont.truetype(FONT_B, 22)

    def bold_text(xy, text, font, fill, w=1):
        # stroke_width는 CJK에서 마지막 글자가 사각형으로 깨지는 버그가 있어 오프셋으로 굵게 만든다
        x, y = xy
        for dx, dy in ((0, 0), (w, 0), (-w, 0), (0, w), (0, -w), (w, w), (-w, -w), (w, -w), (-w, w)):
            d.text((x + dx, y + dy), text, font=font, fill=fill)

    paw(d, 100, 96, 30, (127, 224, 205))
    bold_text((152, 72), "펫체크", f_brand, (255, 255, 255), 1)
    brand_w = d.textlength("펫체크", font=f_brand)
    d.text((152 + brand_w + 14, 88), "PETCHECK", font=f_tag, fill=(160, 200, 220))

    y = 208
    for line in title.split("\n"):
        bold_text((100, y), line, f_title, (255, 255, 255), 1)
        y += int(f_title.size * 1.3)

    d.text((100, y + 18), sub, font=f_sub, fill=(196, 219, 232))

    d.line([(100, H - 118), (100 + 74, H - 118)], fill=(127, 224, 205), width=5)
    d.text((100, H - 92), "수의사 검수 기준 · MSD · ASPCA", font=f_tag, fill=(150, 186, 205))
    d.text((W - 100 - d.textlength("wecarevet.github.io/wecarevet/petcheck", font=f_tag), H - 92),
           "wecarevet.github.io/wecarevet/petcheck", font=f_tag, fill=(150, 186, 205))

    out = ROOT / name
    img.save(out, "PNG", optimize=True)
    print("wrote", name, out.stat().st_size, "bytes")


if __name__ == "__main__":
    for name, title, sub in CARDS:
        build(name, title, sub)
