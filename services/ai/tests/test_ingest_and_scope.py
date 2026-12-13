"""Integration tests using the real InLegal-SBERT model and a temporary ChromaDB."""
import asyncio

import pytest

from app.pipeline import ingest
from app.rag.answer import verify_answer
from app.rag.retriever import Scope, retrieve
from app.store import vector


def _run(req):
    job = ingest.Job(id="t-" + req.doc_id, doc_id=req.doc_id)
    return asyncio.run(ingest._run(job, req)), job


@pytest.fixture(scope="module")
def indexed(judgment_pdf, fir_pdf):
    a, job_a = _run(ingest.IngestRequest(doc_id="docA", repo="private", org_id="orgA", owner_id="u1", case_id="c1",
                                         title="Synthetic Judgment", filename="j.pdf", data=judgment_pdf))
    b, _ = _run(ingest.IngestRequest(doc_id="docB", repo="private", org_id="orgB", owner_id="u2", case_id="c9",
                                     title="Synthetic FIR", filename="f.pdf", data=fir_pdf))
    return a, b, job_a


def test_ingest_result(indexed):
    a, b, job = indexed
    assert a["page_count"] == 3 and a["vector_count"] >= 2
    assert {s["statute"] + " " + s["section"] for s in a["sections"]} >= {"CrPC 482", "IPC 498A", "IPC 304B"}
    assert a["citations"][0]["citation"] == "(2014) 8 SCC 273"
    assert a["pii"]["counts"].get("AADHAAR") == 1
    assert "2345 6789 0124" not in a["masked_text"]
    assert a["classification"]["label"] == "judgment"
    assert b["classification"]["label"] == "fir"
    assert [l["stage"] for l in job.logs][:3] == ["validate", "extract", "ocr"]
    assert a["ner"]["fallback"] is True  # NER service intentionally unreachable in unit tests


def test_private_scope_isolation(indexed):
    # orgA must never see orgB's FIR even for a query that matches it perfectly
    r = retrieve("iron rod land dispute bus stand", Scope(include_public=False, org_id="orgA"), top_k=10, use_rerank=False)
    assert r["results"], "orgA should still get its own passages"
    assert all(h["meta"]["org_id"] == "orgA" for h in r["results"])
    r2 = retrieve("iron rod land dispute bus stand", Scope(include_public=False, org_id="orgB"), top_k=3, use_rerank=False)
    assert r2["results"][0]["meta"]["doc_id"] == "docB"


def test_private_query_without_org_is_rejected():
    with pytest.raises(vector.ScopeError):
        vector.build_where(vector.PRIVATE, None)


def test_retrieval_finds_relevant_page(indexed):
    r = retrieve("was the quashing petition dismissed", Scope(include_public=False, org_id="orgA"), top_k=3, use_rerank=False)
    pages = {h["meta"]["page_start"] for h in r["results"]}
    assert 3 in pages


def test_unpublished_public_docs_hidden(judgment_pdf):
    _run(ingest.IngestRequest(doc_id="pub1", repo="public", org_id=None, owner_id="admin", case_id=None,
                              title="Pending public", filename="p.pdf", data=judgment_pdf, approved=False))
    r = retrieve("quash proceedings dowry", Scope(include_private=False), top_k=5, use_rerank=False)
    assert all(h["meta"]["doc_id"] != "pub1" for h in r["results"])
    vector.update_document_meta(vector.PUBLIC, "pub1", None, {"approved": True})
    from app.rag.retriever import invalidate_bm25

    invalidate_bm25()
    r = retrieve("quash proceedings dowry", Scope(include_private=False), top_k=5, use_rerank=False)
    assert any(h["meta"]["doc_id"] == "pub1" for h in r["results"])


def test_verify_answer_flags_hallucinated_sections():
    src = [{"text": "The petition under Section 482 of Cr.P.C. is dismissed as disputed facts cannot be decided."}]
    good = verify_answer("The petition under Section 482 of Cr.P.C. was dismissed because disputed facts cannot be decided [S1].", src)
    assert good["groundedness"] == 1.0 and not good["warnings"]
    bad = verify_answer("The court also invoked Section 302 IPC and relied on (2010) 1 SCC 1 [S3].", src)
    assert bad["invalid_citations"] == [3]
    assert "IPC 302" in bad["unsupported_sections"]
    assert bad["unsupported_citations"] == ["(2010) 1 SCC 1"]


def test_entities_never_contain_raw_identifiers(indexed):
    a, _, _ = indexed
    blob = str(a["ner"]["grouped"]) + str(a["ner"]["entities"])
    assert "2345 6789 0124" not in blob


def test_relative_evidence_gate():
    from app.rag.retriever import filter_relevant

    hits = [{"rerank": -4.6}, {"rerank": -4.9}, {"rerank": -6.3}, {"rerank": -9.4}]
    assert len(filter_relevant(hits)) == 3  # compound question: relevant passages kept
    assert len(filter_relevant([{"rerank": -0.6}, {"rerank": -9.7}])) == 1
    assert filter_relevant([{"rerank": -12.5}, {"rerank": -13.0}]) == []  # extreme irrelevance → abstain
    assert len(filter_relevant([{"rerank": -9.6}, {"rerank": -10.3}])) == 2  # low-but-real evidence is kept


def test_abstention_is_not_scored_as_hallucination():
    v = verify_answer("The available sources do not contain sufficient information to answer this.", [])
    assert v["confidence"] == "abstained" and v["groundedness"] is None and not v["warnings"]


def test_partial_refusal_not_penalised():
    src = [{"text": "The trial court shall proceed in accordance with law uninfluenced by any observation made herein."}]
    a = ("The court directed the trial court to proceed in accordance with law uninfluenced by any observation made herein [S1]. "
         "The available sources do not contain sufficient information to answer this part: what is the punishment under Section 302 IPC?")
    v = verify_answer(a, src)
    assert v["unsupported_sections"] == [] and v["groundedness"] == 1.0 and not v["warnings"]


def test_partial_refusal_and_wrapped_citations():
    src = [{"text": "The complainant invokes Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023."}]
    a = ("The complainant invokes Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita\n[S1]\n"
         "The available sources do not contain sufficient information to answer whether bail was granted.")
    v = verify_answer(a, src)
    assert v["refused"] is False and v["partial_refusal"] is True and v["groundedness"] == 1.0


def test_conversational_messages_skip_retrieval(monkeypatch):
    """Greetings and questions about the app go straight to the model (no document search); legal questions never do."""
    import app.rag.answer as A

    for q in ["hi", "Namaskara", "thank you", "what can you do", "Can tell about this project"]:
        assert A.is_conversational(q)
    for q in ["hi, what is section 438", "hello what was the bail order", "Was the FIR quashed?", "hi there can you summarise the judgment in detail please"]:
        assert not A.is_conversational(q)

    class FakeLLM:
        async def chat(self, messages, **kw):
            assert "SOURCES:" not in messages[-1]["content"]
            return {"text": "Hello! Ask me about a case."}

    monkeypatch.setattr(A, "get_llm", lambda model=None: FakeLLM())
    out = asyncio.run(A.answer("hi", Scope(include_public=False, org_id="orgA")))
    assert out["sources"] == [] and out["verification"]["confidence"] == "conversational"


def test_general_part_is_labelled_and_dropped_when_sources_answer():
    from app.rag.answer import finalize

    src = [{"text": "Whoever commits murder shall be punished with death or imprisonment for life, and shall also be liable to fine."}]
    cited = "Whoever commits murder shall be punished with death or imprisonment for life [S1]."
    general = "\n\nGeneral answer (not from the sources): Section 302 of the Indian Penal Code applied earlier."
    assert finalize(cited + general) == cited                      # sources answered: no unverified addition
    gap = "The sources do not mention the limitation period."
    v = verify_answer(finalize(gap + general), src)
    assert v["general"] is True and v["confidence"] == "general"   # kept, but labelled
    assert any("IPC 302" in w and "BNS 103" in w for w in v["warnings"])  # old section number corrected from the bridge


def test_strict_mode_abstains_without_calling_the_model(monkeypatch):
    import app.rag.answer as A

    monkeypatch.setattr(A, "prepare", lambda q, s, top_k=None: {"hits": [], "context": "", "diagnostics": {}})

    class NoLLM:
        async def chat(self, *a, **k):
            raise AssertionError("the model must not be called without evidence in strict mode")

    monkeypatch.setattr(A, "get_llm", lambda model=None: NoLLM())
    out = asyncio.run(A.answer("What is the penalty under foreign patent law?", Scope(), allow_general=False))
    assert out["verification"]["refused"] is True and out["llm"] is None
