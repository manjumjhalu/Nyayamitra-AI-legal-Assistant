from app.pipeline import legal_refs, pii
from app.pipeline.chunking import chunk_paragraphs
from app.pipeline.extract import extract_pdf
from app.pipeline.language import detect_language


def test_extract_preserves_pages(judgment_pdf):
    ex = extract_pdf(judgment_pdf)
    assert ex.page_count == 3
    assert [p.page for p in ex.pages] == [1, 2, 3]
    assert "Criminal Petition No. 4521 of 2023" in ex.pages[0].text
    assert "dismissed" in ex.pages[2].text
    assert all(p.method == "text" for p in ex.pages)


def test_sections_and_citations():
    t = "u/s 302, 307 r/w 34 IPC; Section 438 of Cr.P.C.; Section 103(1) of the Bharatiya Nyaya Sanhita, 2023; Section 302 of IPC"
    keys = {r.key() for r in legal_refs.extract_sections(t)}
    assert {"IPC 302", "IPC 307", "IPC 34", "CrPC 438", "BNS 103(1)"} <= keys
    assert not any("OF" in k for k in keys)
    c = legal_refs.extract_citations("Arnesh Kumar v. State of Bihar, (2014) 8 SCC 273")
    assert c[0]["citation"] == "(2014) 8 SCC 273" and c[0]["case_name"] == "Arnesh Kumar v. State of Bihar"


def test_bnss_not_confused_with_bns():
    keys = {r.key() for r in legal_refs.extract_sections("Section 482 of the BNSS and Section 64 BNS")}
    assert "BNSS 482" in keys and "BNS 64" in keys and "BNS 482" not in keys


def test_pii_masking():
    text = "Call 9876543210 or mail a.b@example.com. Aadhaar 2345 6789 0124. PAN ABCPE1234F. Crl.P. 4521/2023"
    masked, findings = pii.mask_text(text)
    kinds = {f["kind"] for f in findings}
    assert {"PHONE", "EMAIL", "AADHAAR", "PAN"} <= kinds
    assert "9876543210" not in masked and "ABCPE1234F" not in masked
    assert "4521/2023" in masked  # case numbers must survive
    assert all("9876543210" not in f["preview"] for f in findings)


def test_aadhaar_checksum_rejects_random_numbers():
    masked, findings = pii.mask_text("Amount 2345 6789 0123 paid")
    assert not any(f["kind"] == "AADHAAR" for f in findings)


def test_language_detection():
    assert detect_language("The petition is dismissed.") == "en"
    assert detect_language("ಅರ್ಜಿಯನ್ನು ವಜಾಗೊಳಿಸಲಾಗಿದೆ") == "kn"


def test_chunking_keeps_pages_and_sections(judgment_pdf):
    ex = extract_pdf(judgment_pdf)
    paras = [p for page in ex.pages for p in page.paragraphs]
    chunks = chunk_paragraphs(paras)
    assert chunks
    assert chunks[0].page_start == 1
    assert any(c.section.startswith("ORDER") and c.page_start == 3 for c in chunks)
    assert any("POINTS FOR CONSIDERATION" in c.section for c in chunks)


def test_repeated_section_word_in_list():
    t = "Offence: Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023; Sections 323, Sec. 324 and S. 506 IPC"
    keys = {r.key() for r in legal_refs.extract_sections(t)}
    assert {"BNS 103(1)", "BNS 3(5)", "IPC 323", "IPC 324", "IPC 506"} <= keys


def test_analysis_grounding_fills_pages_and_flags_inventions():
    from app.rag.analysis import _ground

    chunks = {"documents": ["Evidence: iron rod recovered under seizure mahazar.", "Post-mortem report states death due to head injury."],
              "metadatas": [{"page_start": 1, "page_end": 1}, {"page_start": 2, "page_end": 2}]}
    data = {"evidence": [{"item": "post-mortem report stating death due to head injury", "pages": None},
                         {"item": "DNA report matching the accused's blood group", "pages": [9]}]}
    st = _ground(data, chunks, [0, 1])
    assert data["evidence"][0]["pages"] == [2] and data["evidence"][0]["verified"] is True
    assert data["evidence"][1]["verified"] is False
    assert st == {"items": 2, "verified": 1}


def test_metadata_suggestions():
    from app.pipeline.metadata import suggest

    text = ("IN THE HIGH COURT OF KARNATAKA AT BENGALURU\nCriminal Petition No. 4521 of 2023\nBetween Ramesh Kumar v. State of Karnataka\n"
            "... the petition is dismissed.\nDATED THIS 14TH DAY OF MARCH, 2024\n")
    s = suggest(text, {}, ["Criminal Petition No. 4521 of 2023"])
    assert s["court"]["value"] == "High Court of Karnataka at Bengaluru"
    assert s["year"]["value"] == 2024 and "decision date" in s["year"]["basis"]
    assert s["title"]["value"] == "Ramesh Kumar v. State of Karnataka"
    s2 = suggest("Order sheet", {}, ["Crl.A. No. 12 of 2019"])
    assert s2["year"]["value"] == 2019 and "filing year" in s2["year"]["basis"] and s2["court"] is None


def test_title_ignores_cited_precedents_and_court_keeps_city():
    from app.pipeline.metadata import suggest

    text = ("IN THE HIGH COURT OF DELHI AT NEW DELHI\nCrl.M.C. No. 3301 of 2021\nJUDGMENT\n"
            "1. The petitioner seeks quashing of the FIR.\n3. Relying on Gian Singh v. State of Punjab, (2012) 10 SCC 303, it is submitted...")
    s = suggest(text, {}, ["Crl.M.C. No. 3301 of 2021"])
    assert s["title"]["value"] == "Crl.M.C. No. 3301 of 2021"
    assert s["court"]["value"] == "High Court of Delhi at New Delhi"
    s2 = suggest("IN THE COURT OF THE PRINCIPAL SESSIONS JUDGE, MYSURU\nCriminal Misc. No. 45 of 2020\n", {}, [])
    assert s2["court"]["value"] == "Court of the Principal Sessions Judge, Mysuru"


def test_html_render_is_stamped_and_sanitized():
    import pymupdf

    from app.pipeline.render import html_to_pdf, html_to_text

    html = ("<h2>X vs State on 1 Jan 2024</h2><script>alert(1)</script><p>1. The petition under Section 438 Cr.P.C. is allowed.</p>"
            + "<p>Paragraph text. </p>" * 120 + '<a href="/doc/1/">Linked case</a><img src="x.png">')
    pdf, n = html_to_pdf(html, "Source: Indian Kanoon https://indiankanoon.org/doc/1/", "Text rendering; page numbers refer to this rendering")
    d = pymupdf.open(stream=pdf, filetype="pdf")
    assert n == d.page_count and n >= 2
    t1 = d[0].get_text()
    assert "Source: Indian Kanoon" in t1 and "page 1 of" in t1 and "alert(1)" not in t1 and "Section 438" in t1
    txt = html_to_text(html)
    assert "alert" not in txt and "Linked case" in txt and txt.startswith("X vs State")


def test_court_copy_inside_aspnet_form_textarea_is_kept():
    from app.pipeline.render import html_to_pdf_checked

    body = "IN THE SUPREME COURT OF INDIA\nCRIMINAL APPEAL NO. 1277 OF 2014\n" + ("The appellant apprehends arrest under Section 498A IPC.\n" * 80)
    html = f'<html><head><title>imgs</title><script>x()</script></head><body><form action="imgst.aspx"><input type="hidden" value="z"><textarea>{body}</textarea></form></body></html>'
    pdf, n, chk = html_to_pdf_checked(html, "hdr", "ftr")
    assert chk["source_chars"] > 3000 and chk["rendered_chars"] > 0.8 * chk["source_chars"], chk


def test_compound_questions_are_decomposed():
    from app.rag.answer import decompose

    q = "Into which categories did the Court classify offences for the purpose of bail, and within what time should bail applications be decided?"
    assert decompose(q) == ["Into which categories did the Court classify offences for the purpose of bail",
                            "within what time should bail applications be decided"]
    assert decompose("Was the petition under Section 482 allowed or dismissed?") == ["Was the petition under Section 482 allowed or dismissed?"]
    assert decompose("What are the facts and circumstances of the case?") == ["What are the facts and circumstances of the case?"]
    assert len(decompose("What did the court direct the trial court to do? Also, what is the punishment under Section 302 IPC?")) == 2
