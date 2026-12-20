#!/usr/bin/env python3
"""검진서 사진 칸(PDF → 사진) 테스트용 PDF·그림을 만든다.

- checkup_photos.pdf       : 눈 · 귀 · 치아 사진이 들어 있는 3쪽 PDF (쪽마다 큼직한 그림 1장 + 머리글)
- checkup_photos_many.pdf  : 44쪽 PDF — 쪽마다 다른 그림. 한 PDF 에서 다루는 최대 쪽 수(40)와 생략 안내 확인용
- checkup_photos_multi.pdf : 1쪽에 서로 다른 사진 3장 + 작은 로고(60x60) + 가는 구분선(400x32) + 작은 점그림(96x96)
                             → 내장 사진을 낱개로 꺼내되 작은 그림은 거르는지 확인용
- checkup_photos_dup.pdf   : 2쪽에 같은 그림(귀)이 되풀이되는 PDF (로고 포함) → 중복 제거 확인용
- checkup_photos_mixed.pdf : 1쪽은 글자·도형만(내장 사진 0장), 2쪽은 사진 1장 → 쪽 전체 그리기 폴백 확인용
- photo_sample.png         : 일반 사진 파일 호환 확인용

실행: python3 tests/assets/make_photo_pdfs.py
필요: pymupdf(fitz), Pillow(PIL)
"""
import os
import tempfile

import fitz
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTO_PDF = os.path.join(HERE, "checkup_photos.pdf")
MANY_PDF = os.path.join(HERE, "checkup_photos_many.pdf")
MULTI_PDF = os.path.join(HERE, "checkup_photos_multi.pdf")
DUP_PDF = os.path.join(HERE, "checkup_photos_dup.pdf")
MIXED_PDF = os.path.join(HERE, "checkup_photos_mixed.pdf")
SAMPLE_PNG = os.path.join(HERE, "photo_sample.png")


def draw_eye(path):
    """눈 사진 흉내 — 흰 눈동자·갈색 홍채·검은 동공."""
    w, h = 1200, 900
    im = Image.new("RGB", (w, h), (238, 214, 205))
    d = ImageDraw.Draw(im)
    # 눈꺼풀 테두리
    d.ellipse((150, 140, 1050, 760), fill=(250, 248, 245), outline=(120, 85, 78), width=14)
    # 홍채와 동공
    d.ellipse((390, 250, 810, 670), fill=(126, 82, 44), outline=(70, 42, 22), width=8)
    d.ellipse((505, 365, 695, 555), fill=(16, 16, 18))
    d.ellipse((560, 320, 625, 385), fill=(245, 245, 245))
    # 혈관 느낌의 붉은 선
    for i in range(4):
        d.line((200 + i * 28, 450, 330 + i * 18, 380 + i * 45), fill=(196, 80, 80), width=5)
    im.save(path, "JPEG", quality=88)


def draw_ear(path):
    """귀 사진 흉내 — 연한 분홍 바탕에 외이도 모양."""
    w, h = 1200, 900
    im = Image.new("RGB", (w, h), (240, 222, 214))
    d = ImageDraw.Draw(im)
    d.ellipse((330, 60, 870, 840), fill=(236, 170, 158), outline=(150, 92, 82), width=16)
    d.ellipse((470, 200, 760, 720), fill=(196, 112, 106), outline=(120, 62, 58), width=10)
    d.ellipse((555, 360, 690, 610), fill=(70, 40, 38))
    im.save(path, "JPEG", quality=88)


def draw_teeth(path):
    """치아 사진 흉내 — 잇몸과 윗니·아랫니."""
    w, h = 1200, 900
    im = Image.new("RGB", (w, h), (236, 196, 196))
    d = ImageDraw.Draw(im)
    d.rectangle((120, 430, 1080, 470), fill=(140, 60, 66))     # 입 가운데 어두운 선
    d.rectangle((120, 250, 1080, 430), fill=(232, 150, 152))   # 윗 잇몸
    d.rectangle((120, 470, 1080, 650), fill=(228, 142, 144))   # 아래 잇몸
    for i in range(6):
        x = 170 + i * 148
        d.rounded_rectangle((x, 290, x + 124, 440), radius=26, fill=(252, 250, 242), outline=(196, 186, 170), width=5)
        d.rounded_rectangle((x, 460, x + 124, 610), radius=26, fill=(250, 248, 240), outline=(196, 186, 170), width=5)
    im.save(path, "JPEG", quality=88)


def draw_variant(path, i):
    """쪽마다 다른 사진 흉내 — 바탕색·동그라미 위치·점 개수가 쪽마다 다르다."""
    w, h = 1200, 900
    base = ((i * 53) % 255, (90 + i * 37) % 255, (170 + i * 29) % 255)
    im = Image.new("RGB", (w, h), base)
    d = ImageDraw.Draw(im)
    cx = 240 + (i % 5) * 180
    cy = 220 + (i % 4) * 150
    d.ellipse((cx - 150, cy - 150, cx + 150, cy + 150), fill=(255, 255, 255), outline=(20, 20, 20), width=12)
    bx = 60 + (i * 47) % 700
    d.rectangle((bx, 660, bx + 260, 840), fill=(30, 30, 30 + i * 12))
    for k in range(i % 7 + 1):
        d.ellipse((960 + k * 30, 60, 980 + k * 30, 80), fill=(255, 255, 255))
    im.save(path, "JPEG", quality=88)


def draw_logo(path, size=60):
    """작은 병원 로고 흉내 — 60x60 이라 내장 사진 추출에서 걸러져야 한다."""
    im = Image.new("RGB", (size, size), (40, 90, 160))
    d = ImageDraw.Draw(im)
    d.ellipse((8, 8, size - 8, size - 8), fill=(255, 255, 255))
    d.rectangle((size // 2 - 4, 16, size // 2 + 4, size - 16), fill=(200, 40, 40))
    im.save(path, "PNG")


def draw_divider(path, w=400, h=32):
    """가는 구분선 그림 — 높이 32 라 걸러져야 한다."""
    im = Image.new("RGB", (w, h), (30, 110, 60))
    d = ImageDraw.Draw(im)
    d.rectangle((0, h // 3, w, 2 * h // 3), fill=(255, 255, 255))
    im.save(path, "PNG")


def draw_dot(path, size=96):
    """가로·세로는 80 이상이지만 넓이가 10,000 미만(96x96=9,216)인 작은 그림 — 걸러져야 한다."""
    im = Image.new("RGB", (size, size), (250, 220, 40))
    d = ImageDraw.Draw(im)
    d.ellipse((10, 10, size - 10, size - 10), fill=(20, 20, 20))
    im.save(path, "PNG")


def build_photo_pdf(tmpdir):
    imgs = [("Oculus / Eye", "eye.jpg", draw_eye), ("Auris / Ear", "ear.jpg", draw_ear),
            ("Dentes / Teeth", "teeth.jpg", draw_teeth)]
    doc = fitz.open()
    for idx, (title, name, fn) in enumerate(imgs, 1):
        jpg = os.path.join(tmpdir, name)
        fn(jpg)
        page = doc.new_page(width=595, height=842)
        page.insert_text((40, 40), "WECARE HEALTH CHECKUP - PHOTO", fontsize=11, fontname="hebo")
        page.insert_text((40, 62), title, fontsize=18, fontname="hebo")
        page.insert_image(fitz.Rect(40, 86, 555, 472), filename=jpg)
        page.insert_text((40, 810), "Page %d of 3" % idx, fontsize=8, fontname="helv")
    doc.save(PHOTO_PDF, deflate=True)
    doc.close()


def build_many_pdf(tmpdir):
    total = 44
    doc = fitz.open()
    for i in range(total):
        jpg = os.path.join(tmpdir, "variant_%02d.jpg" % i)
        draw_variant(jpg, i)
        page = doc.new_page(width=595, height=842)
        page.insert_text((40, 40), "PHOTO %d / %d" % (i + 1, total), fontsize=12, fontname="hebo")
        page.insert_image(fitz.Rect(40, 70, 555, 450), filename=jpg)
    doc.save(MANY_PDF, deflate=True)
    doc.close()


def build_multi_pdf(tmpdir):
    """1쪽에 사진 3장(서로 다른 크기) + 작은 로고 · 구분선 · 점그림."""
    eye = os.path.join(tmpdir, "m_eye.jpg"); draw_eye(eye)                 # 1200x900
    ear0 = os.path.join(tmpdir, "m_ear0.jpg"); draw_ear(ear0)
    teeth0 = os.path.join(tmpdir, "m_teeth0.jpg"); draw_teeth(teeth0)
    ear = os.path.join(tmpdir, "m_ear.jpg")
    Image.open(ear0).resize((1000, 750), Image.LANCZOS).save(ear, "JPEG", quality=88)
    teeth = os.path.join(tmpdir, "m_teeth.jpg")
    Image.open(teeth0).resize((800, 600), Image.LANCZOS).save(teeth, "JPEG", quality=88)
    logo = os.path.join(tmpdir, "m_logo.png"); draw_logo(logo)
    divider = os.path.join(tmpdir, "m_divider.png"); draw_divider(divider)
    dot = os.path.join(tmpdir, "m_dot.png"); draw_dot(dot)

    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((40, 40), "WECARE HEALTH CHECKUP - PHOTO SHEET", fontsize=11, fontname="hebo")
    page.insert_text((40, 64), "Eye / Ear / Teeth - 3 photos on one page", fontsize=14, fontname="hebo")
    page.insert_image(fitz.Rect(40, 90, 280, 270), filename=eye)         # 1) 1200x900
    page.insert_image(fitz.Rect(305, 90, 545, 270), filename=ear)        # 2) 1000x750
    page.insert_image(fitz.Rect(40, 296, 280, 476), filename=teeth)      # 3) 800x600
    page.insert_image(fitz.Rect(505, 28, 565, 88), filename=logo)        # 작은 로고 60x60 — 제외
    page.insert_image(fitz.Rect(40, 520, 440, 552), filename=divider)    # 가는 구분선 400x32 — 제외
    page.insert_image(fitz.Rect(300, 500, 396, 596), filename=dot)       # 96x96 (9,216) — 제외
    page.insert_text((40, 810), "Page 1 of 1", fontsize=8, fontname="helv")
    doc.save(MULTI_PDF, deflate=True)
    doc.close()


def build_dup_pdf(tmpdir):
    """2쪽에 같은 사진(귀)이 되풀이되고 로고가 매 쪽 들어가는 PDF."""
    eye = os.path.join(tmpdir, "d_eye.jpg"); draw_eye(eye)
    ear = os.path.join(tmpdir, "d_ear.jpg"); draw_ear(ear)
    teeth = os.path.join(tmpdir, "d_teeth.jpg"); draw_teeth(teeth)
    logo = os.path.join(tmpdir, "d_logo.png"); draw_logo(logo)

    doc = fitz.open()
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((40, 40), "PAGE 1 - EYE + EAR", fontsize=12, fontname="hebo")
    p1.insert_image(fitz.Rect(40, 70, 290, 258), filename=eye)
    p1.insert_image(fitz.Rect(305, 70, 555, 258), filename=ear)
    p1.insert_image(fitz.Rect(505, 28, 565, 88), filename=logo)
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((40, 40), "PAGE 2 - EAR AGAIN + TEETH", fontsize=12, fontname="hebo")
    p2.insert_image(fitz.Rect(40, 70, 290, 258), filename=ear)
    p2.insert_image(fitz.Rect(305, 70, 555, 258), filename=teeth)
    p2.insert_image(fitz.Rect(505, 28, 565, 88), filename=logo)
    doc.save(DUP_PDF, deflate=True)
    doc.close()


def build_mixed_pdf(tmpdir):
    """1쪽은 글자·도형만(내장 사진 없음), 2쪽은 사진 1장 + 로고."""
    teeth = os.path.join(tmpdir, "x_teeth.jpg"); draw_teeth(teeth)
    logo = os.path.join(tmpdir, "x_logo.png"); draw_logo(logo)

    doc = fitz.open()
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((40, 40), "LAB SUMMARY - TEXT AND VECTOR ONLY", fontsize=11, fontname="hebo")
    p1.draw_rect(fitz.Rect(40, 80, 555, 300), color=(0.2, 0.4, 0.8), width=3)
    p1.draw_line(fitz.Point(60, 120), fitz.Point(520, 120), color=(0.8, 0.2, 0.2), width=4)
    p1.draw_circle(fitz.Point(300, 200), 40, color=(0.1, 0.6, 0.2), width=4)
    p1.insert_text((60, 330), "This page has no embedded images.", fontsize=12, fontname="helv")
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((40, 40), "TEETH PHOTO - ONE EMBEDDED PHOTO", fontsize=11, fontname="hebo")
    p2.insert_image(fitz.Rect(40, 80, 555, 466), filename=teeth)
    p2.insert_image(fitz.Rect(505, 28, 565, 88), filename=logo)
    doc.save(MIXED_PDF, deflate=True)
    doc.close()


def make_sample_png():
    im = Image.new("RGB", (400, 300), (30, 90, 160))
    d = ImageDraw.Draw(im)
    d.rectangle((40, 40, 360, 260), outline=(255, 255, 255), width=8)
    d.text((150, 135), "PHOTO", fill=(255, 255, 255))
    im.save(SAMPLE_PNG, "PNG")


def main():
    with tempfile.TemporaryDirectory() as td:
        build_photo_pdf(td)
        build_many_pdf(td)
        build_multi_pdf(td)
        build_dup_pdf(td)
        build_mixed_pdf(td)
    make_sample_png()
    for path in (PHOTO_PDF, MANY_PDF, MULTI_PDF, DUP_PDF, MIXED_PDF, SAMPLE_PNG):
        print("%s  %d bytes" % (os.path.basename(path), os.path.getsize(path)))


if __name__ == "__main__":
    main()
