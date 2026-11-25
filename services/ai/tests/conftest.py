import os
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
# isolate tests from the real vector store
_tmp = tempfile.mkdtemp(prefix="nm_chroma_test_")
os.environ["CHROMA_DIR"] = _tmp
os.environ.setdefault("INTERNAL_SERVICE_TOKEN", "test-token")
os.environ["NER_SERVICE_URL"] = "http://127.0.0.1:9"  # force rule-based fallback in unit tests

SYNTHETIC_FIR = """FIRST INFORMATION REPORT
(Under Section 173 of the BNSS) — SYNTHETIC TEST FIXTURE, NOT A REAL CASE
FIR No. 112/2024   Police Station: Test Nagar   District: Testpur
Date of report: 14/08/2024
1. Complainant: Ramesh Kumar, phone 9876543210, email ramesh.k@example.com.
2. Offence: Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023.
3. Date and time of occurrence: 13/08/2024 at about 10:30 PM near the bus stand.
4. Brief facts: The complainant states that the accused persons attacked his brother with an iron rod
following a land dispute. The injured was taken to the District Hospital where he was declared dead.
"""

SYNTHETIC_CHARGE_SHEET = """FINAL REPORT / CHARGE SHEET
(Under Section 193 of the BNSS) — SYNTHETIC TEST FIXTURE, NOT A REAL CASE
Police Station: Test Nagar   FIR No. 112/2024   Date: 30/10/2024
Investigating Officer: Inspector A. Rao
Accused No. 1: Suresh, aged 34, charged under Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023.
Accused No. 2: Mahesh, aged 29, charged under Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023.
Evidence collected: iron rod recovered at the instance of Accused No. 1 under a seizure mahazar dated 16/08/2024;
post-mortem report stating death due to head injury; CCTV footage from the bus stand.
List of witnesses: CW-1 complainant Ramesh Kumar; CW-2 eyewitness shopkeeper; CW-3 doctor who conducted the post-mortem.
Investigation findings: the accused assaulted the deceased over a land dispute. No independent witness supports
the presence of Accused No. 2 at the scene; his name appears only in the complainant's statement.
"""

SYNTHETIC_JUDGMENT_PAGES = [
    """IN THE HIGH COURT OF TESTLAND AT TESTPUR
SYNTHETIC TEST FIXTURE — NOT A REAL JUDGMENT
Criminal Petition No. 4521 of 2023
JUDGMENT
1. This petition is filed under Section 482 of Cr.P.C. seeking to quash the proceedings in C.C. No. 77 of 2022
registered for offences punishable under Sections 498-A and 304-B of the Indian Penal Code, 1860.
2. The petitioner contends that the allegations are vague and omnibus and do not disclose the ingredients
of cruelty. Reliance is placed on Arnesh Kumar v. State of Bihar, (2014) 8 SCC 273.""",
    """3. The respondent State contends that the charge sheet discloses specific instances of dowry demand
made soon before the death of the deceased, satisfying the presumption under Section 113B of the Evidence Act.
POINTS FOR CONSIDERATION
4. Whether the proceedings are liable to be quashed under Section 482 of Cr.P.C.?
5. On a careful reading of the charge sheet, specific allegations of harassment for dowry are made against
the petitioner by two independent witnesses. Such disputed questions of fact cannot be decided in a petition
under Section 482 of Cr.P.C.""",
    """ORDER
6. The petition is devoid of merit and is accordingly dismissed. The trial court shall proceed in accordance
with law uninfluenced by any observation made herein. Aadhaar of the deceased 2345 6789 0124 must not be published.""",
]


def make_pdf(pages: list[str]) -> bytes:
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    for text in pages:
        y = 800
        for para in text.split("\n"):
            # simple wrap at ~95 chars
            line = ""
            for w in para.split():
                if len(line) + len(w) > 95:
                    c.drawString(40, y, line)
                    y -= 14
                    line = ""
                line += w + " "
            c.drawString(40, y, line)
            y -= 20
        c.showPage()
    c.save()
    return buf.getvalue()


@pytest.fixture(scope="session")
def judgment_pdf() -> bytes:
    return make_pdf(SYNTHETIC_JUDGMENT_PAGES)


@pytest.fixture(scope="session")
def fir_pdf() -> bytes:
    return make_pdf([SYNTHETIC_FIR])
