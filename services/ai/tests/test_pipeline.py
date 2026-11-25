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
