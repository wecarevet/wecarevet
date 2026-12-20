#!/usr/bin/env python3
"""검진서 사진 칸(PDF → 사진) 테스트용 PDF·그림을 만든다.

- checkup_photos.pdf      : 눈 · 귀 · 치아 사진이 들어 있는 3쪽 PDF (각 쪽에 큼직한 그림 + 머리글)
- checkup_photos_many.pdf : 14쪽 PDF — 한 PDF 에서 사진으로 바꾸는 최대 쪽 수(12)와 생략 안내 확인용
- photo_sample.png        : 일반 사진 파일 호환 확인용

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
    jpg = os.path.join(tmpdir, "ear.jpg")
    doc = fitz.open()
    for i in range(14):
        page = doc.new_page(width=595, height=842)
        page.insert_text((40, 40), "PHOTO %d / 14" % (i + 1), fontsize=12, fontname="hebo")
        page.insert_image(fitz.Rect(40, 70, 555, 450), filename=jpg)
    doc.save(MANY_PDF, deflate=True)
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
    make_sample_png()
    for path in (PHOTO_PDF, MANY_PDF, SAMPLE_PNG):
        print("%s  %d bytes" % (os.path.basename(path), os.path.getsize(path)))


if __name__ == "__main__":
    main()
