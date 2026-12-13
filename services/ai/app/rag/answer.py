"""Grounded legal question answering (RAG) with citation validation and groundedness scoring."""
from __future__ import annotations

import re
from collections.abc import AsyncIterator

from ..bridge import bns_ipc
from ..config import get_settings
from ..pipeline import legal_refs
from .llm import approx_tokens, get_llm
from .retriever import Scope, filter_relevant, retrieve

RULE4_GENERAL = ('Answer from the SOURCES first, with citations. If the SOURCES answer the question, stop after the cited '
                 'answer: do NOT add any general part. Only if the SOURCES do not answer the question (or a specific part '
                 'of it), say which part is not covered and then write a line that says exactly "General answer (not from '
                 'the sources):" and answer only that part properly from your general knowledge, WITHOUT [S#] citations. '
                 'Never present general knowledge as if it came from the SOURCES. If the SOURCES are unrelated to the '
                 'question, do not describe or summarise them: say in one short sentence that the documents do not cover '
                 'it, then give the general answer. For Indian criminal law, answer for the codes in force since 1 July '
                 '2024 (BNS, BNSS, BSA) when the question is about current or new law. If you are not sure of an exact '
                 'section number or case name in the general part, say so instead of guessing.')
RULE4_STRICT = ('If the SOURCES do not contain enough information for the question (or for part of it), say exactly: '
                '"The available sources do not contain sufficient information to answer this." for that part, and answer '
                'the parts the SOURCES do support.')

SYSTEM_PROMPT = """You are NyayaMitra, a legal research assistant for Indian advocates and judges.
STRICT RULES:
1. Answer ONLY from the numbered SOURCES provided. Do not use outside knowledge for facts, sections, case names or holdings.
2. After every factual sentence, cite the supporting source(s) like [S1] or [S2][S4].
3. Never invent judgments, citations, section numbers, dates, names or court decisions. If a section or case is not in the SOURCES, do not mention it.
4. {rule4}
5. Be precise and concise. Use short paragraphs or bullet points. Quote short phrases verbatim when wording matters.
6. Personal identifiers appear masked like [PHONE] or [AADHAAR]; never try to guess them.
7. This is decision support, not legal advice or a judicial decision.
8. When the SOURCES contain both a repealed provision (IPC, CrPC, Indian Evidence Act) and the provision in force since 1 July 2024 (BNS, BNSS, BSA), answer with the provision in force and mention the old one as its predecessor."""

ABOUT_APP = """About NyāyaMitra 2.0 (the application you are part of): a legal research and case-intelligence platform for Indian
advocates, judges and legal researchers, built as a final-year project (Department of AI & ML). It runs fully on the user's own
machine, so case files never leave it: a local Llama 3.1 8B model (Ollama) writes answers; InLegal-SBERT embeddings in ChromaDB
plus BM25 keyword search (hybrid, fused with reciprocal rank fusion) and a cross-encoder re-ranker find the relevant judgment
passages; every answer cites the source page, and a verifier flags sections or citations that are not in the sources.
Modules: case management, document intelligence (OCR with PaddleOCR, legal named-entity recognition, masking of personal data
such as phone and Aadhaar numbers), AI workspace (document chat), legal research (search, Indian Kanoon import, Kannada/Hindi
questions), BNS-IPC / BNSS-CrPC / BSA-IEA bridge for the July 2024 criminal codes, section recommender, citation graph,
knowledge graph, timelines, judgment comparison, evidence management, outcome analytics, a judge workspace with
assignment-based access, and anonymised knowledge exchange between advocates with conflict-of-interest checks."""

GENERAL_PROMPT = f"""You are NyayaMitra, a helpful legal research assistant for Indian advocates, judges and law students.
Answer the user's question properly and directly from your own knowledge. Be clear and concise; use short paragraphs or bullets.
For Indian criminal law remember that from 1 July 2024 the BNS, BNSS and BSA replaced the IPC, CrPC and Indian Evidence Act.
If you are not sure of an exact section number, case name or citation, say so instead of guessing; never invent citations.
This is decision support, not legal advice.

{ABOUT_APP}"""

GENERAL_MARK = "General answer (not from the sources):"
GENERAL_WARNING = ("Part of this answer is general knowledge, not taken from your documents. "
                   "Verify section numbers and cases before relying on it.")
GENERAL_ONLY_WARNING = ("No matching passages in the documents in scope, so this is a general answer from the model, "
                        "not from your documents. Verify section numbers and cases before relying on it.")


def _source_label(i: int, hit: dict) -> str:
    m = hit["meta"]
    if m.get("doc_type") == "statute":
        status = "in force" if m.get("in_force") else "repealed; replaced from 1 July 2024"
        return f"[S{i}] {m.get('title')} (bare act text, {m.get('act_name')}, {status})"
    pages = f"p. {m.get('page_start')}" if m.get("page_start") == m.get("page_end") else f"pp. {m.get('page_start')}-{m.get('page_end')}"
    repo = "Case file" if m.get("repo") == "private" else "Public repository"
    sec = f", section: {m['section']}" if m.get("section") and m["section"] != "BODY" else ""
    para = ""
    if m.get("para_start"):
        para = f", para {m['para_start']}" + (f"-{m['para_end']}" if m.get("para_end") and m["para_end"] != m["para_start"] else "")
    court = f"{m['court']}, " if m.get("court") else ""
    date = f"decided {m['decision_date']}, " if m.get("decision_date") else (f"{m['year']}, " if m.get("year") else "")
    return f"[S{i}] {m.get('title', 'Untitled')} ({court}{date}{repo}, {pages}{para}{sec})"


def pack_context(hits: list[dict], budget_tokens: int) -> tuple[str, list[dict]]:
    blocks, used, kept = [], 0, []
    for hit in hits:
        i = len(kept) + 1
        header = _source_label(i, hit)
        body = hit["text"].strip()
        cost = approx_tokens(header + body) + 4
        if used + cost > budget_tokens:
            remaining = budget_tokens - used - approx_tokens(header) - 4
            if remaining < 80:
                break
            body = body[: int(remaining * 3.6)].rsplit(" ", 1)[0] + " …"
            cost = approx_tokens(header + body) + 4
        blocks.append(f"{header}\n{body}")
        kept.append(hit)
        used += cost
    return "\n\n".join(blocks), kept


def _history_messages(history: list[dict] | None, max_tokens: int = 500) -> list[dict]:
    if not history:
        return []
    out, used = [], 0
    for m in reversed(history[-6:]):
        content = m.get("content", "")
        # strip previous citation markers so the model doesn't reuse stale [S#] numbering
        content = re.sub(r"\[S\d+\]", "", content)[:1200]
        c = approx_tokens(content)
        if used + c > max_tokens:
            break
        out.append({"role": m.get("role", "user"), "content": content})
        used += c
    return list(reversed(out))


def build_messages(question: str, context: str, history: list[dict] | None, n_sources: int = 0,
                   allow_general: bool = True) -> list[dict]:
    valid = "[S1]" if n_sources == 1 else f"[S1] to [S{n_sources}]"
    if allow_general:
        tail = (f"Answer using the SOURCES above, citing {valid} after each claim. There are exactly {n_sources} "
                f"source(s); never cite a number that is not listed. If the sources do not answer the question, write "
                f"\"{GENERAL_MARK}\" and answer it from general knowledge without citations.")
        system = SYSTEM_PROMPT.format(rule4=RULE4_GENERAL) + "\n\n" + ABOUT_APP
        facts = bridge_facts(question)
        if facts:
            system += ("\n\nVERIFIED section correspondences (old code -> code in force since 1 July 2024), for the general "
                       "part only:\n" + facts)
    else:  # strict mode (benchmarks): sources only, explicit abstention
        tail = (f"Answer using only the SOURCES above, citing {valid} after each claim. There are exactly {n_sources} "
                "source(s); never cite a number that is not listed. If the sources do not answer the question, say so.")
        system = SYSTEM_PROMPT.format(rule4=RULE4_STRICT)
    user = f"SOURCES:\n{context}\n\n---\nQUESTION: {question}\n\n{tail}"
    return [{"role": "system", "content": system}, *_history_messages(history), {"role": "user", "content": user}]


def bridge_facts(question: str, limit: int = 5) -> str:
    """Rows of the curated BNS-IPC / BNSS-CrPC / BSA-IEA table relevant to the question (by section number or by
    subject words), given to the model as verified facts so its general answer starts from the correct provisions."""
    return "\n".join(f"- {r.get('old') or '(none)'} -> {r.get('new') or 'no corresponding provision'}: {r.get('subject', '')}"
                     for r in bns_ipc.rows_for_question(question, limit))


def build_general_messages(question: str, history: list[dict] | None) -> list[dict]:
    facts = bridge_facts(question)
    system = GENERAL_PROMPT + (
        "\n\nVERIFIED section correspondences (old code -> code in force since 1 July 2024) relevant to this question. "
        "Use these exact numbers; the old codes (IPC, CrPC, Indian Evidence Act) are repealed for new cases:\n" + facts
        if facts else "")
    return [{"role": "system", "content": system}, *_history_messages(history), {"role": "user", "content": question}]


_MARK_RE = re.compile(r"\**\s*general answer\s*\(not from the sources\)\s*:?\s*\**\s*:?", re.I)


def split_general(answer: str) -> tuple[str, str]:
    """(part grounded in the sources, part the model answered from general knowledge)."""
    m = _MARK_RE.search(answer)
    return (answer, "") if not m else (answer[: m.start()].strip(), answer[m.end():].strip())


_GAP = re.compile(r"\b(do(?:es)?\s+not|don't|doesn't|did\s+not)\s+(contain|cover|mention|address|specify|provide|discuss|"
                  r"state|say|answer|include)|\bnot\s+(found|mentioned|available|specified|covered|addressed)\s+in\b|"
                  r"\bno\s+(information|mention)\b|sufficient information", re.I)


def keep_general(grounded: str) -> bool:
    """Keep the model's general-knowledge part only when the sources did not answer: nothing was cited, or the cited
    part itself says something is not covered. Measured on Llama 3.1 8B: even with a full cited answer it appended a
    vague 'General answer' paragraph, which is exactly the unverified text the answer should not carry."""
    return not _CITE.search(grounded) or bool(_GAP.search(grounded))


def finalize(text: str) -> str:
    grounded, general = split_general(text)
    return grounded if general and not keep_general(grounded) else text


_SENT = re.compile(r"(?<=[.!?])\s+(?=[A-Z\[\(\"'•\-\d])|\n+")
_CITE = re.compile(r"\[S(\d+)\]")
_WORD = re.compile(r"[a-z]{4,}")
_REFUSAL = "do not contain sufficient information"


def _segments(text: str) -> list[str]:
    """Sentence/line segments; a citation that wrapped onto its own line is attached to the previous one."""
    out: list[str] = []
    for seg in _SENT.split(text.strip()):
        seg = seg.strip(" *•-\t")
        if not seg:
            continue
        if out and re.fullmatch(r"(\[S\d+\]\s*)+[.;,]?", seg):
            out[-1] += " " + seg
        else:
            out.append(seg)
    return out


def verify_answer(answer: str, sources: list[dict]) -> dict:
    """Checks the part of the answer that claims to come from the sources. Text after the general-knowledge marker is
    not held to the sources; it is reported (general=True) so the UI can label it."""
    answer, general_part = split_general(answer)
    v = _verify_grounded(answer, sources)
    if general_part:
        v["general"] = True
        v["warnings"] = [w for w in v["warnings"] if not w.startswith(("Answer contains no source citations", "Low groundedness"))]
        v["warnings"].append(GENERAL_WARNING)
        v["warnings"] += code_update_notes(general_part)
        if not v["cited_sources"]:
            v["confidence"] = "general"
    return v


def code_update_notes(text: str) -> list[str]:
    """The model's general knowledge often uses pre-2024 section numbers (measured: it answered CrPC 438 -> 'BNSS 79';
    the correct section is BNSS 482). Check every IPC / CrPC / IEA section the general answer mentions against the
    curated, source-checked bridge table and tell the user the provision now in force."""
    notes, seen = [], set()
    for ref in legal_refs.extract_sections(text):
        key = ref.key()
        if ref.statute not in ("IPC", "CrPC", "IEA") or key in seen:
            continue
        seen.add(key)
        rows = [r for r in bns_ipc.lookup(key) if r.get("direction") == "old→new"]
        if not rows:
            continue
        r = rows[0]
        subject = f" ({r['subject']})" if r.get("subject") else ""
        if r.get("new"):
            notes.append(f"Code update: {key}{subject} is now {r['new']}, in force from 1 July 2024 (NyāyaMitra bridge table).")
        else:
            notes.append(f"Code update: {key}{subject} has no corresponding provision in the new code from 1 July 2024 (NyāyaMitra bridge table).")
    return notes


def _verify_grounded(answer: str, sources: list[dict]) -> dict:
    n = len(sources)
    cited = [int(x) for x in _CITE.findall(answer)]
    invalid = sorted({c for c in cited if c < 1 or c > n})
    used = sorted({c for c in cited if 1 <= c <= n})
    context_text = "\n".join(s["text"] for s in sources)
    ctx_secs = {r.key() for r in legal_refs.extract_sections(context_text)}
    # sentences that decline to answer may legitimately restate the question's provisions
    claim_text = " ".join(x for x in _segments(answer) if _REFUSAL not in x.lower())
    ans_secs = {r.key() for r in legal_refs.extract_sections(claim_text)}
    unsupported_secs = sorted(ans_secs - ctx_secs)
    ctx_cites = {c["citation"] for c in legal_refs.extract_citations(context_text)}
    unsupported_cites = sorted({c["citation"] for c in legal_refs.extract_citations(claim_text)} - ctx_cites)
    # sentence-level support: cited AND lexical overlap with the cited source(s)
    sentences = [s for s in _segments(answer) if len(s.split()) >= 5 and _REFUSAL not in s.lower()]
    supported = 0
    for s in sentences:
        ids = [int(x) for x in _CITE.findall(s) if 1 <= int(x) <= n]
        if not ids:
            continue
        words = set(_WORD.findall(s.lower()))
        if not words:
            continue
        src_words = set(_WORD.findall(" ".join(sources[i - 1]["text"] for i in ids).lower()))
        if len(words & src_words) / len(words) >= 0.35:
            supported += 1
    mentions_refusal = _REFUSAL in answer.lower()
    refused = mentions_refusal and not used      # declined the whole question
    partial = mentions_refusal and bool(used)    # answered some parts, declined others
    if refused and not sources:
        # a correct abstention is not an ungrounded answer; report it as its own state
        return {"groundedness": None, "cited_sources": [], "invalid_citations": [], "unsupported_sections": [],
                "unsupported_citations": [], "refused": True, "warnings": [], "confidence": "abstained"}
    groundedness = (supported / len(sentences)) if sentences else (1.0 if refused else 0.0)
    warnings = []
    if invalid:
        warnings.append(f"Answer referenced non-existent sources {invalid}.")
    if unsupported_secs:
        warnings.append("Sections mentioned but not found in sources: " + ", ".join(unsupported_secs))
    if unsupported_cites:
        warnings.append("Citations mentioned but not found in sources: " + ", ".join(unsupported_cites))
    if not refused and not used:
        warnings.append("Answer contains no source citations; treat with caution.")
    if groundedness < 0.5 and not refused:
        warnings.append("Low groundedness: many statements are not clearly supported by the cited passages.")
    return {
        "groundedness": round(groundedness, 3),
        "cited_sources": used,
        "invalid_citations": invalid,
        "unsupported_sections": unsupported_secs,
        "unsupported_citations": unsupported_cites,
        "refused": refused,
        "partial_refusal": partial,
        "warnings": warnings,
        "confidence": "high" if groundedness >= 0.8 and not warnings else ("medium" if groundedness >= 0.5 else "low"),
    }


def _source_payload(i: int, hit: dict) -> dict:
    m = hit["meta"]
    return {
        "ref": f"S{i}",
        "chunk_id": hit["id"],
        "doc_id": m.get("doc_id"),
        "title": m.get("title"),
        "repo": m.get("repo"),
        "case_id": m.get("case_id"),
        "doc_type": m.get("doc_type"),
        "page_start": m.get("page_start"),
        "page_end": m.get("page_end"),
        "section": m.get("section"),
        "court": m.get("court"),
        "year": m.get("year"),
        "source": m.get("source"),
        "source_url": m.get("source_url"),
        "decision_date": m.get("decision_date"),
        "case_number": m.get("case_number"),
        "para_start": m.get("para_start"),
        "para_end": m.get("para_end"),
        "text": hit["text"],
        "scores": {k: (round(hit[k], 4) if isinstance(hit.get(k), float) else hit.get(k))
                   for k in ("dense_score", "bm25", "rrf", "rerank")},
    }


_SPLIT_AT = re.compile(
    r"\?\s+|;\s+|,?\s+and\s+(?=(?:what|which|when|where|who|whom|whose|why|how|within|whether|is|are|was|were|did|does|do|can|could|should|would|has|have)\b)",
    re.I)


def decompose(question: str) -> list[str]:
    """Split a compound question into its parts ("Which categories…, and within what time…?").
    Measured on a real 85-page judgment: retrieving for the whole compound question missed the passage that
    answers its second half, while each part alone retrieved its passage in the top 2."""
    parts = [p.strip(" ,.?") for p in _SPLIT_AT.split(question.strip()) if p and p.strip(" ,.?")]
    parts = [p for p in parts if len(p.split()) >= 3]
    return parts if len(parts) > 1 else [question]


def prepare(question: str, scope: Scope, top_k: int | None = None) -> dict:
    s = get_settings()
    k = top_k or s.rag_top_k
    parts = decompose(question)
    if len(parts) == 1:
        ret = retrieve(question, scope, top_k=k, candidate_k=s.rag_candidate_k)
        hits, diag = filter_relevant(ret["results"]), ret["diagnostics"]
    else:
        # retrieve evidence for every part, then interleave so each part keeps its best passages
        per_part = []
        diag = {"sub_questions": parts, "parts": []}
        for p in parts:
            ret = retrieve(p, scope, top_k=max(3, k // len(parts) + 1), candidate_k=s.rag_candidate_k)
            per_part.append(filter_relevant(ret["results"]))
            diag["parts"].append(ret["diagnostics"])
        hits, seen = [], set()
        for rank in range(max((len(x) for x in per_part), default=0)):
            for lst in per_part:
                if rank < len(lst) and lst[rank]["id"] not in seen:
                    seen.add(lst[rank]["id"])
                    hits.append(lst[rank])
        hits = hits[: k + 2]
    context, kept = pack_context(hits, s.rag_context_token_budget)
    return {"hits": kept, "context": context, "diagnostics": diag}


_GREETING = re.compile(
    r"^(hi+|hello+|hey+|hii+|namaste|namaskara|namaskar|ನಮಸ್ಕಾರ|good\s+(morning|afternoon|evening)|yo|greetings)\b", re.I)
_THANKS = re.compile(r"^(thanks?|thank\s+you|thx|ty|ok(ay)?|great|cool|got\s+it|ಧನ್ಯವಾದ)\b", re.I)
_HELP = re.compile(r"^(help|what\s+can\s+you\s+do|how\s+(do|does)\s+(this|it|you)\s+work|who\s+are\s+you)\b", re.I)
_ABOUT_APP = re.compile(r"\b(this|your)\s+(project|app|application|platform|tool|software|website)\b|\bnyaya\s*mitra\b|\bnyāyamitra\b", re.I)
_CONVERSATIONAL_VERIFICATION = {"groundedness": None, "cited_sources": [], "invalid_citations": [], "unsupported_sections": [],
                                "unsupported_citations": [], "refused": False, "partial_refusal": False, "warnings": [],
                                "confidence": "conversational"}


def is_conversational(question: str) -> bool:
    """Greetings, thanks, 'what can you do' and questions about NyāyaMitra itself: searching the documents for these
    only finds accidental word matches, so the model answers them directly (no retrieval). Not a fixed reply."""
    q = " ".join(question.strip().split())
    if _ABOUT_APP.search(q) and not re.search(r"\b(judgment|fir|accused|petitioner|section|court|bail)\b", q, re.I):
        return True
    if len(q.split()) > 6 or re.search(r"\d|section|ipc|bns|crpc|bnss|bail|fir|court|case|accused", q, re.I):
        return False
    return bool(_GREETING.match(q) or _HELP.match(q) or _THANKS.match(q))


def _general_verification(question: str, text: str) -> dict:
    if is_conversational(question):
        return _CONVERSATIONAL_VERIFICATION
    return {**_CONVERSATIONAL_VERIFICATION, "general": True, "confidence": "general",
            "warnings": [GENERAL_ONLY_WARNING, *code_update_notes(text)]}


async def answer(question: str, scope: Scope, history: list[dict] | None = None, model: str | None = None,
                 allow_general: bool = True) -> dict:
    prep = {"hits": [], "diagnostics": {}} if (allow_general and is_conversational(question)) else prepare(question, scope)
    sources = [_source_payload(i + 1, h) for i, h in enumerate(prep["hits"])]
    llm = get_llm(model)
    if not prep["hits"]:
        if not allow_general:
            text = "The available sources do not contain sufficient information to answer this."
            return {"answer": text, "sources": [], "verification": verify_answer(text, []),
                    "diagnostics": prep["diagnostics"], "llm": None}
        out = await llm.chat(build_general_messages(question, history))
        text = out.pop("text").strip()
        return {"answer": text, "sources": [], "verification": _general_verification(question, text),
                "diagnostics": prep["diagnostics"], "llm": out}
    out = await llm.chat(build_messages(question, prep["context"], history, len(prep["hits"]), allow_general))
    text = finalize(out.pop("text").strip())
    return {"answer": text, "sources": sources, "verification": verify_answer(text, prep["hits"]),
            "diagnostics": prep["diagnostics"], "llm": out}


async def answer_stream(question: str, scope: Scope, history: list[dict] | None = None,
                        model: str | None = None) -> AsyncIterator[dict]:
    prep = {"hits": [], "diagnostics": {}} if is_conversational(question) else prepare(question, scope)
    sources = [_source_payload(i + 1, h) for i, h in enumerate(prep["hits"])]
    yield {"type": "sources", "sources": sources, "diagnostics": prep["diagnostics"]}
    if not prep["hits"]:
        done_evt, gbuf = None, []
        async for evt in get_llm(model).stream(build_general_messages(question, history)):
            if evt["type"] == "token":
                gbuf.append(evt["text"])
                yield evt
            else:
                done_evt = evt
        yield {"type": "verification", "verification": _general_verification(question, "".join(gbuf))}
        yield done_evt or {"type": "done"}
        return
    buf = []
    done_evt = None
    # Tokens are sent with a short hold-back so that, if the model starts a general-knowledge part after a fully cited
    # answer, that part can be withheld (finalize) before any of it reaches the screen.
    HOLD = 60
    sent = 0
    held = False
    async for evt in get_llm(model).stream(build_messages(question, prep["context"], history, len(prep["hits"]))):
        if evt["type"] != "token":
            done_evt = evt
            continue
        buf.append(evt["text"])
        full = "".join(buf)
        if not held and _MARK_RE.search(full):
            held = True  # decide at the end whether the general part is kept
        if not held and len(full) - sent > HOLD:
            yield {"type": "token", "text": full[sent: len(full) - HOLD]}
            sent = len(full) - HOLD
    text = finalize("".join(buf))
    if len(text) > sent:
        yield {"type": "token", "text": text[sent:]}
    yield {"type": "verification", "verification": verify_answer(text, prep["hits"])}
    yield done_evt or {"type": "done"}
