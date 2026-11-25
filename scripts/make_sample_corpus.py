"""Generates a SYNTHETIC test corpus for the bulk importer (not real judgments).

  services\\ai\\.venv\\Scripts\\python scripts\\make_sample_corpus.py data\\samples\\corpus

Covers: several multi-page judgments (different courts, years and subjects), one image-only scanned
PDF (exercises OCR), one exact duplicate, and one file whose manifest row has no licence (must be skipped).
"""
from __future__ import annotations

import csv
import io
import shutil
import sys
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFont

FONT = "C:/Windows/Fonts/arial.ttf"
DOCS = [
    ("hc_kar_bail_2024.pdf", "IN THE HIGH COURT OF KARNATAKA AT BENGALURU", "Criminal Petition No. 812 of 2024", 2024,
     ["1. This petition is filed under Section 482 of the Bharatiya Nagarik Suraksha Sanhita, 2023 seeking anticipatory bail in a case registered for offences punishable under Section 318(4) and Section 316(2) of the Bharatiya Nyaya Sanhita, 2023.",
      "2. The petitioner contends that the dispute is purely civil in nature arising out of a failed business transaction and that he has cooperated with the investigation.",
      "3. The prosecution opposes the petition stating that the petitioner is likely to tamper with documentary evidence relating to the bank transfers.",
      "4. Having regard to the nature of the accusation, the petitioner's clean antecedents and the documentary nature of the evidence, custodial interrogation is not necessary.",
      "ORDER", "5. The petition is allowed. The petitioner shall be released on bail in the event of arrest on executing a personal bond for Rs. 1,00,000 with two sureties. The petitioner shall appear before the investigating officer every Monday.",
      "DATED THIS 9TH DAY OF JULY, 2024"]),
    ("hc_del_quash_2022.pdf", "IN THE HIGH COURT OF DELHI AT NEW DELHI", "Crl.M.C. No. 3301 of 2021", 2022,
     ["1. The petitioner seeks quashing of FIR No. 77/2020 registered under Sections 498-A and 406 of the Indian Penal Code, 1860 on the basis of a settlement between the parties.",
      "2. The complainant wife, present in person, confirms that the disputes have been amicably settled before the Mediation Centre and that she has received the full settlement amount.",
      "3. Relying on Gian Singh v. State of Punjab, (2012) 10 SCC 303, it is submitted that matrimonial offences which are predominantly private in nature may be quashed on settlement.",
      "4. In view of the settlement and the principles laid down in Gian Singh, continuation of the proceedings would be an abuse of the process of the court.",
      "ORDER", "5. FIR No. 77/2020 and all proceedings emanating therefrom are quashed. The petition is allowed.",
      "Date of Judgment: 14.03.2022"]),
    ("hc_bom_ndps_2023.pdf", "IN THE HIGH COURT OF BOMBAY AT MUMBAI", "Criminal Bail Application No. 2207 of 2023", 2023,
     ["1. The applicant seeks regular bail in a case registered under Section 20(b) and Section 29 of the NDPS Act for alleged possession of commercial quantity of ganja.",
      "2. Learned counsel argues that there was non-compliance with Section 50 of the NDPS Act as the applicant was not informed of his right to be searched before a Magistrate.",
      "3. The prosecution submits that the recovery was from a vehicle and not from the person of the applicant, so Section 50 does not apply.",
      "4. Since the quantity is commercial, the rigours of Section 37 of the NDPS Act apply and the court must be satisfied that the applicant is not guilty of the offence.",
      "ORDER", "5. The court is not satisfied on the twin conditions under Section 37. The bail application is rejected.",
      "PRONOUNCED ON: 21 November 2023"]),
    ("sc_arrest_2021.pdf", "IN THE SUPREME COURT OF INDIA", "Criminal Appeal No. 1105 of 2021", 2021,
     ["1. This appeal raises the question whether an accused must be arrested before a charge sheet is filed under Section 170 of the Code of Criminal Procedure, 1973.",
      "2. The appellant had joined the investigation and was never arrested during the investigation, yet the trial court insisted on his custody before accepting the charge sheet.",
      "3. Personal liberty under Article 21 of the Constitution is an important aspect of our constitutional mandate; arrest is not to be made routinely merely because it is lawful.",
      "4. The word 'custody' in Section 170 does not contemplate either police or judicial custody but merely the presentation of the accused before the court.",
      "ORDER", "5. The appeal is allowed. Trial courts shall not insist on the arrest of an accused as a prerequisite for accepting the charge sheet.",
      "Dated: 16.08.2021"]),
]


def text_pdf(header: str, case_no: str, paras: list[str]) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    y = 800

    def line(t, bold=False):
        nonlocal y
        if y < 70:
            c.showPage()
            y = 800
        c.setFont("Helvetica-Bold" if bold else "Helvetica", 11)
        c.drawString(50, y, t)
        y -= 16

    line(header, True)
    line("SYNTHETIC TEST DOCUMENT - NOT A REAL JUDGMENT")
    line(case_no, True)
    y -= 6
    line("JUDGMENT", True)
    for p in paras:
        words, cur = p.split(), ""
        for w in words:
            if len(cur) + len(w) > 92:
                line(cur)
                cur = ""
            cur += w + " "
        line(cur, bold=p.isupper())
        y -= 10
        if p.startswith("3."):  # force a page break mid-document so page attribution is tested
            c.showPage()
            y = 800
    c.save()
    return buf.getvalue()


def scanned_pdf(header: str, lines: list[str]) -> bytes:
    img = Image.new("RGB", (1654, 2339), "white")
    d = ImageDraw.Draw(img)
    f, fb = ImageFont.truetype(FONT, 30), ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 32)
    d.text((110, 120), header, fill="black", font=fb)
    for i, l in enumerate(lines):
        d.text((110, 220 + i * 70), l, fill="black", font=f)
    png = io.BytesIO()
    img.save(png, format="PNG")
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_image(page.rect, stream=png.getvalue())
    return doc.tobytes()


def main(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for fname, header, case_no, year, paras in DOCS:
        (out / fname).write_bytes(text_pdf(header, case_no, paras))
        rows.append({"file": fname, "title": "", "court": "", "year": "", "source": "synthetic corpus generator (scripts/make_sample_corpus.py)",
                     "source_url": "", "license": "project-owned synthetic test data"})
    (out / "scanned_order_2020.pdf").write_bytes(scanned_pdf("IN THE COURT OF THE PRINCIPAL SESSIONS JUDGE, MYSURU", [
        "SYNTHETIC SCANNED TEST ORDER", "Criminal Misc. No. 45 of 2020", "The accused is charged under Section 302 and Section 34 of the IPC.",
        "The application for bail under Section 439 of Cr.P.C. is rejected.", "Dated: 05.02.2020"]))
    rows.append({"file": "scanned_order_2020.pdf", "title": "", "court": "Court of the Principal Sessions Judge, Mysuru", "year": "2020",
                 "source": "synthetic corpus generator (scripts/make_sample_corpus.py)", "source_url": "", "license": "project-owned synthetic test data"})
    shutil.copy(out / DOCS[0][0], out / "duplicate_copy_of_kar_bail.pdf")
    rows.append({**rows[0], "file": "duplicate_copy_of_kar_bail.pdf"})
    (out / "no_license_notice.pdf").write_bytes(text_pdf("LEGAL NOTICE", "Ref: LN/12/2024", ["Under instructions from my client, you are called upon to pay the dues within 15 days."]))
    rows.append({"file": "no_license_notice.pdf", "title": "", "court": "", "year": "", "source": "unknown", "source_url": "", "license": ""})
    with (out / "manifest.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    print(f"wrote {len(rows)} files + manifest.csv to {out}")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "data/samples/corpus"))
