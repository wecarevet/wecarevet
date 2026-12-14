#!/usr/bin/env python3
"""검사지 PDF 지원 테스트용 PDF 2건을 만든다.

- lab_text.pdf : 글자(PDF 텍스트)가 살아 있는 결과지 — IDEXX VetConnect PLUS 유사 표
                 (한 줄에 두 항목이 붙는 두 칸 표 + 칸 사이가 넓어 줄이 갈라지는 표)
- lab_scan.pdf : 위 지면을 그림으로 구워 글자층이 없는 스캔본

실행: python3 tests/assets/make_lab_pdfs.py
필요: pymupdf(fitz)
"""
import os

import fitz

HERE = os.path.dirname(os.path.abspath(__file__))
TEXT_PDF = os.path.join(HERE, "lab_text.pdf")
SCAN_PDF = os.path.join(HERE, "lab_scan.pdf")

# (이름, 결과, 단위, 참고범위) — 왼쪽 칸
CHEM = [
    ("ALT (GPT)", "142", "U/L", "10 - 125"),
    ("ALKP", "320", "U/L", "23 - 212"),
    ("BUN", "38", "mg/dL", "7 - 27"),
    ("CREA", "1.2", "mg/dL", "0.5 - 1.8"),
    ("GLU", "96", "mg/dL", "74 - 143"),
    ("SDMA", "15", "ug/dL", "0 - 14"),
    ("TP", "6.8", "g/dL", "5.2 - 8.2"),
    ("ALB", "3.1", "g/dL", "2.3 - 4.0"),
]
CBC_L = [("WBC", "12.4", "10^3/uL", "6.0 - 17.0"), ("PLT", "310", "10^3/uL", "200 - 500")]
CBC_R = [("HCT", "44.0", "%", "37 - 55"), ("HGB", "15.2", "g/dL", "12.0 - 18.0")]
REF = [("T4", "2.1", "ug/dL", "1.0 - 4.0"), ("LIP", "320", "U/L", "0 - 200"), ("CRP", "4.2", "mg/L", "0 - 10")]


def build_text_page(doc):
    page = doc.new_page()  # A4 595 x 842
    page.insert_text((40, 56), "IDEXX VetConnect PLUS", fontsize=15, fontname="hebo")
    # 머리말 — 환자·보호자·종·품종·성별·나이·검사일 (검사지에서 환자정보를 함께 읽는지 검증용)
    page.insert_text((40, 76), "Patient: RUI        Owner: LEE SEHEE        Species: Canine",
                     fontsize=8, fontname="helv")
    page.insert_text((40, 90), "Breed: POMERANIAN    Sex: CM    Age: 7 years    Collected: 2026-12-14",
                     fontsize=8, fontname="helv")
    page.insert_text((40, 100), "CHEMISTRY", fontsize=9, fontname="hebo")
    page.insert_text((200, 100), "Result", fontsize=8, fontname="helv")
    page.insert_text((280, 100), "Reference Range", fontsize=8, fontname="helv")

    y = 118
    for name, val, unit, ref in CHEM:
        page.insert_text((50, y), name, fontsize=9, fontname="helv")
        page.insert_text((200, y), val, fontsize=9, fontname="helv")
        page.insert_text((240, y), unit, fontsize=9, fontname="helv")
        page.insert_text((320, y), ref, fontsize=9, fontname="helv")
        y += 18

    # 두 칸 표 — 한 줄에 두 항목이 같이 잡힌다
    y += 14
    page.insert_text((40, y), "HEMATOLOGY", fontsize=9, fontname="hebo")
    page.insert_text((330, y), "HEMATOLOGY (cont.)", fontsize=9, fontname="hebo")
    y += 16
    for i in range(2):
        ln, lv, lu, lr = CBC_L[i]
        rn, rv, ru, rr = CBC_R[i]
        page.insert_text((50, y), ln, fontsize=9, fontname="helv")
        page.insert_text((150, y), lv, fontsize=9, fontname="helv")
        page.insert_text((185, y), lu, fontsize=9, fontname="helv")
        page.insert_text((250, y), lr, fontsize=9, fontname="helv")
        page.insert_text((330, y), rn, fontsize=9, fontname="helv")
        page.insert_text((430, y), rv, fontsize=9, fontname="helv")
        page.insert_text((465, y), ru, fontsize=9, fontname="helv")
        page.insert_text((520, y), rr, fontsize=9, fontname="helv")
        y += 18

    # 칸 사이가 아주 넓은 표 — 항목명과 수치가 다른 줄로 갈라진다
    y += 14
    page.insert_text((40, y), "REFERENCE LABORATORY", fontsize=9, fontname="hebo")
    y += 16
    for name, val, unit, ref in REF:
        page.insert_text((50, y), name, fontsize=9, fontname="helv")
        page.insert_text((380, y), val, fontsize=9, fontname="helv")
        page.insert_text((410, y), unit, fontsize=9, fontname="helv")
        page.insert_text((470, y), ref, fontsize=9, fontname="helv")
        y += 20

    page.insert_text((40, 800), "Printed: 2026-12-14 10:22    Page 1 of 1", fontsize=7, fontname="helv")
    return page


def main():
    doc = fitz.open()
    build_text_page(doc)
    doc.save(TEXT_PDF, deflate=True)
    doc.close()

    # 지면을 그림으로 구워 글자층이 없는 스캔본을 만든다
    src = fitz.open(TEXT_PDF)
    scan = fitz.open()
    for page in src:
        pix = page.get_pixmap(dpi=200)
        out = scan.new_page(width=page.rect.width, height=page.rect.height)
        out.insert_image(page.rect, pixmap=pix)
    scan.save(SCAN_PDF, deflate=True)
    scan.close()
    src.close()

    for path in (TEXT_PDF, SCAN_PDF):
        print("%s  %d bytes" % (os.path.basename(path), os.path.getsize(path)))


if __name__ == "__main__":
    main()
