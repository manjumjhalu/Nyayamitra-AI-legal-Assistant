"""Unit tests for the advanced modules. Fixtures are synthetic and labelled as such. LLM steps are
switched off here (deterministic); live LLM behaviour is covered by the API integration run."""
import asyncio
import io
import zipfile

from app.modules import citations, compare, reports, timeline_ai
from app.modules.common import paragraphs

FIR_PAGES = [{"page": 1, "text": (
    "SYNTHETIC TEST FIXTURE. FIR No. 112/2024 was registered at Test Nagar police station on 14/08/2024.\n\n"
    "The occurrence took place on 13 August 2024 at about 10:30 PM near the bus stand.\n\n"
    "The accused Suresh was arrested on 16.08.2024 and remanded to judicial custody.")},
    {"page": 2, "text": "The charge sheet was filed on 30/10/2024 under Section 103(1) of the Bharatiya Nyaya Sanhita, 2023."}]


def test_paragraphs_keep_pages():
    ps = paragraphs(FIR_PAGES)
    assert [p["page"] for p in ps] == [1, 1, 1, 2]
    assert ps[-1]["idx"] == 3


def test_timeline_dates_come_from_text_only():
    out = asyncio.run(timeline_ai.extract(FIR_PAGES, "FIR", "fir", use_llm=False))
    dates = [e["date"] for e in out["events"]]
    assert dates == sorted(dates)
    assert {"2024-08-13", "2024-08-14", "2024-08-16", "2024-10-30"} <= set(dates)
    by_date = {e["date"]: e for e in out["events"]}
    assert by_date["2024-10-30"]["type"] == "charge_sheet"
    assert by_date["2024-08-16"]["type"] == "arrest"
    assert all(e["page"] in (1, 2) and e["excerpt"] for e in out["events"])
    # without the LLM nothing is marked as high-confidence verified
    assert all(e["needs_verification"] for e in out["events"])


def test_ambiguous_dates_are_flagged():
    flags = timeline_ai._date_flags("05/06/24", "2024-06-05")
    assert any("ambiguous" in f for f in flags) and "two-digit year" in flags
    assert timeline_ai._date_flags("25/06/2024", "2024-06-25") == []


def test_citation_extraction_and_treatment():
    pages = [{"page": 1, "text": "IN THE HIGH COURT OF KARNATAKA AT BENGALURU\nSYNTHETIC FIXTURE\n" + "x " * 800},
             {"page": 2, "text": ("Learned counsel for the petitioner relied upon Arnesh Kumar v. State of Bihar, (2014) 8 SCC 273. "
                                  "We have followed the principle laid down in Lalita Kumari v. Govt. of U.P., (2014) 2 SCC 1. "
                                  "The decision in Foo v. Bar, AIR 1990 Kar 12 is distinguished on facts. "
                                  "Date of judgment: 12/03/2024.")}]
    out = citations.extract(pages)
    by = {c["citation"]: c for c in out["citations"]}
    assert by["(2014) 8 SCC 273"]["treatment"]["treatment"] == "cited_by_counsel"
    assert by["(2014) 2 SCC 1"]["treatment"]["treatment"] == "followed"
    assert by["AIR 1990 Kar 12"]["treatment"]["treatment"] == "distinguished"
    assert by["AIR 1990 Kar 12"]["court"] == "Karnataka High Court"
    assert by["(2014) 8 SCC 273"]["court"] == "Supreme Court of India" and by["(2014) 8 SCC 273"]["year"] == 2014
    assert by["(2014) 8 SCC 273"]["case_name"] == "Arnesh Kumar v. State of Bihar"
    assert out["judgment"]["date"]["date"] == "2024-03-12"


def test_overruled_requires_explicit_word_and_review():
    t = citations.treatment_from_sentence("The view taken in X v. Y is overruled.")
    assert t["treatment"] == "overruled" and t["needs_review"]
    t2 = citations.treatment_from_sentence("We respectfully disagree with the reasoning in X v. Y.")
    assert t2["treatment"] == "referred" and not t2["explicit"]


def test_compare_detects_textual_and_entity_differences():
    a = [{"page": 1, "text": ("SYNTHETIC. The occurrence took place on 13/08/2024 at about 10:30 PM near the bus stand in Test Nagar.\n\n"
                              "The accused attacked the deceased with an iron rod following a land dispute between the families.\n\n"
                              "The complainant registered the case under Section 103(1) of the Bharatiya Nyaya Sanhita, 2023.")}]
    b = [{"page": 1, "text": ("SYNTHETIC. The occurrence took place on 14/08/2024 at about 11:30 PM near the bus stand in Test Nagar.\n\n"
                              "The accused attacked the deceased with an iron rod following a land dispute between the families.\n\n"
                              "A witness stated that the shop shutters were already closed when the police arrived at the spot.")}]
    out = asyncio.run(compare.compare({"title": "A", "page_texts": a}, {"title": "B", "page_texts": b}, use_ner=False, use_llm=False))
    st = out["stats"]
    assert st["unchanged"] == 1 and st["modified"] == 1
    assert st["added"] >= 1 and st["removed"] >= 1
    ch = out["modified"][0]["changes"]
    assert any("13/08/2024" in c["from"] and "14/08/2024" in c["to"] for c in ch)
    dd = out["entity_diffs"]["dates"]
    assert dd["only_in_a"][0]["value"] == "2024-08-13" and dd["only_in_b"][0]["value"] == "2024-08-14"
    assert out["entity_diffs"]["sections"]["only_in_a"][0]["value"] == "BNS 103(1)"
    assert out["contradictions"] == [] and out["explanation"] is None  # AI layer off: nothing invented


def test_report_pdf_and_docx():
    secs = [{"heading": "Summary", "paragraphs": ["NyāyaMitra test"], "table": {"columns": ["a", "b"], "rows": [["1", "2"]]}}]
    pdf = reports.render("T", "S", secs, "pdf")
    assert pdf[:5] == b"%PDF-"
    docx = reports.render("T", "S", secs, "docx")
    with zipfile.ZipFile(io.BytesIO(docx)) as z:
        assert "word/document.xml" in z.namelist()
        assert "NyāyaMitra test" in z.read("word/document.xml").decode("utf-8")


def test_judicial_grounding_and_allegation_relabelling():
    from app.modules import judicial
    smap = {"S1": {"tag": "S1", "document_id": "d1", "title": "FIR", "doc_type": "fir", "page_start": 1, "page_end": 1,
                   "text": "SYNTHETIC. The accused Suresh attacked the deceased with an iron rod near the bus stand. FIR registered on 14/08/2024."},
            "S2": {"tag": "S2", "document_id": "d2", "title": "Order", "doc_type": "order", "page_start": 2, "page_end": 2,
                   "text": "The court granted interim bail to the applicant on 20/09/2024."}}
    # a "fact" sourced only from an FIR is an allegation
    x = judicial._ground_item({"text": "The accused Suresh attacked the deceased with an iron rod", "kind": "record_fact", "sources": ["S1"]}, smap)
    assert x["kind"] == "allegation" and x["support"] == "verified" and x["note"]
    # procedural record from the FIR stays a record fact
    y = judicial._ground_item({"text": "FIR registered on 14/08/2024", "kind": "record_fact", "sources": ["S1"]}, smap)
    assert y["kind"] == "record_fact"
    # court record
    z = judicial._ground_item({"text": "The court granted interim bail to the applicant", "kind": "court_finding", "sources": ["S2"]}, smap)
    assert z["support"] == "verified" and z["sources"][0]["page_start"] == 2
    # invented statement / unknown source tags are marked unsupported, not hidden
    u = judicial._ground_item({"text": "The accused confessed before the magistrate", "kind": "record_fact", "sources": ["S9"]}, smap)
    assert u["support"] == "unsupported" and u["sources"] == []
    # framed as allegation
    w = judicial._ground_item({"text": "It is alleged that interim bail was granted", "kind": "record_fact", "sources": ["S2"]}, smap)
    assert w["kind"] == "allegation"


def test_anonymize_structured_and_custom_terms_with_consistent_placeholders():
    from app.modules import anonymize
    pages = [{"page": 1, "text": "SYNTHETIC. Complainant Ramesh Kumar, phone 9876543210, email ramesh.k@example.com, residing at No. 12, 4th Cross, Gandhi Nagar, Bengaluru 560009. Ramesh Kumar called again."},
             {"page": 2, "text": "Witness Suresh saw it. Contact 9876543210. The shop was Sri Balaji Stores."}]
    out = asyncio.run(anonymize.anonymize(pages, custom_terms=["Sri Balaji Stores", "Ramesh Kumar"], use_ner=False))
    t1, t2 = out["pages"][0]["text"], out["pages"][1]["text"]
    assert "9876543210" not in t1 + t2 and "[PHONE_REDACTED]" in t1 and "[PHONE_REDACTED]" in t2
    assert "ramesh.k@example.com" not in t1 and "[EMAIL_REDACTED]" in t1
    assert "560009" not in t1 and "[ADDRESS_1]" in t1
    assert t1.count("[CONFIDENTIAL_1]") == 2  # same value -> same placeholder
    assert "[CONFIDENTIAL_2]" in t2 and "Balaji" not in t2
    assert out["residual_identifiers"] == []
    # reviewer keeps a value: it is no longer masked
    kept = asyncio.run(anonymize.anonymize(pages, custom_terms=["Sri Balaji Stores"], keep_values=["Sri Balaji Stores"], use_ner=False))
    assert "Sri Balaji Stores" in kept["pages"][1]["text"]
    assert pages[0]["text"].startswith("SYNTHETIC. Complainant Ramesh Kumar")  # input untouched


def test_language_detection():
    from app.modules import multilingual
    assert multilingual.detect("ನಿರೀಕ್ಷಣಾ ಜಾಮೀನು ಸೆಕ್ಷನ್ 438")["language"] == "kn"
    assert multilingual.detect("अग्रिम जमानत धारा 438")["language"] == "hi"
    assert multilingual.detect("anticipatory bail section 438")["language"] == "en"
