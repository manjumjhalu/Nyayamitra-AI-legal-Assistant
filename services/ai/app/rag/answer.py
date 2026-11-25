"""Grounded legal question answering (RAG) with citation validation and groundedness scoring."""
from __future__ import annotations

import re
from collections.abc import AsyncIterator

from ..config import get_settings
from ..pipeline import legal_refs
from .llm import approx_tokens, get_llm
from .retriever import Scope, filter_relevant, retrieve

SYSTEM_PROMPT = """You are NyayaMitra, a legal research assistant for Indian advocates and judges.
STRICT RULES:
1. Answer ONLY from the numbered SOURCES provided. Do not use outside knowledge for facts, sections, case names or holdings.
2. After every factual sentence, cite the supporting source(s) like [S1] or [S2][S4].
3. Never invent judgments, citations, section numbers, dates, names or court decisions. If a section or case is not in the SOURCES, do not mention it.
4. If the SOURCES do not contain enough information for the question (or for part of it), say exactly: "The available sources do not contain sufficient information to answer this." for that part, and answer the parts the SOURCES do support.
5. Be precise and concise. Use short paragraphs or bullet points. Quote short phrases verbatim when wording matters.
6. Personal identifiers appear masked like [PHONE] or [AADHAAR]; never try to guess them.
7. This is decision support, not legal advice or a judicial decision."""

NO_EVIDENCE = ("The available sources do not contain sufficient information to answer this. "
               "No sufficiently relevant passages were found in the documents in scope. "
               "Try rephrasing, widening the search scope, or uploading the relevant document.")


def _source_label(i: int, hit: dict) -> str:
    m = hit["meta"]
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


def build_messages(question: str, context: str, history: list[dict] | None, n_sources: int = 0) -> list[dict]:
    valid = "[S1]" if n_sources == 1 else f"[S1] to [S{n_sources}]"
    user = (f"SOURCES:\n{context}\n\n---\nQUESTION: {question}\n\n"
            f"Answer using only the SOURCES above, citing {valid} after each claim. There are exactly {n_sources} "
            "source(s); never cite a number that is not listed. If the sources do not answer the question, say so.")
    return [{"role": "system", "content": SYSTEM_PROMPT}, *_history_messages(history), {"role": "user", "content": user}]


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
_CONVERSATIONAL_VERIFICATION = {"groundedness": None, "cited_sources": [], "invalid_citations": [], "unsupported_sections": [],
                                "unsupported_citations": [], "refused": False, "partial_refusal": False, "warnings": [],
                                "confidence": "conversational"}

HELP_TEXT = (
    "I answer questions **only from the documents in this conversation's scope**, and every statement cites its "
    "source page like [S1]. Ask something specific about the record, for example:\n"
    "- What are the allegations against accused no. 2, and on which pages?\n"
    "- Which sections of the BNS / IPC are invoked, and what are the corresponding old/new provisions?\n"
    "- What did the court hold on the question of bail, and why?\n"
    "- Summarise the prosecution's evidence against the petitioner.\n"
    "If the documents don't contain the answer, I'll say so rather than guess."
)


def small_talk(question: str) -> str | None:
    """Greetings, thanks and 'what can you do' messages carry no legal question, so retrieval would only
    produce a confusing 'no evidence' reply. Answer them with usage guidance instead (no legal content)."""
    q = " ".join(question.strip().split())
    if len(q.split()) > 6 or re.search(r"\d|section|ipc|bns|crpc|bnss|bail|fir|court|case|accused", q, re.I):
        return None
    if _GREETING.match(q):
        return "Hello! " + HELP_TEXT
    if _HELP.match(q):
        return HELP_TEXT
    if _THANKS.match(q):
        return "You're welcome. Ask another question about the record whenever you're ready."
    return None


async def answer(question: str, scope: Scope, history: list[dict] | None = None, model: str | None = None) -> dict:
    reply = small_talk(question)
    if reply:
        return {"answer": reply, "sources": [], "verification": _CONVERSATIONAL_VERIFICATION, "diagnostics": {}, "llm": None}
    prep = prepare(question, scope)
    sources = [_source_payload(i + 1, h) for i, h in enumerate(prep["hits"])]
    if not prep["hits"]:
        return {"answer": NO_EVIDENCE, "sources": [], "verification": verify_answer(NO_EVIDENCE, []),
                "diagnostics": prep["diagnostics"], "llm": None}
    llm = get_llm(model)
    out = await llm.chat(build_messages(question, prep["context"], history, len(prep["hits"])))
    text = out.pop("text").strip()
    return {"answer": text, "sources": sources, "verification": verify_answer(text, prep["hits"]),
            "diagnostics": prep["diagnostics"], "llm": out}


async def answer_stream(question: str, scope: Scope, history: list[dict] | None = None,
                        model: str | None = None) -> AsyncIterator[dict]:
    reply = small_talk(question)
    if reply:
        yield {"type": "sources", "sources": [], "diagnostics": {}}
        yield {"type": "token", "text": reply}
        yield {"type": "verification", "verification": _CONVERSATIONAL_VERIFICATION}
        yield {"type": "done", "model": None}
        return
    prep = prepare(question, scope)
    sources = [_source_payload(i + 1, h) for i, h in enumerate(prep["hits"])]
    yield {"type": "sources", "sources": sources, "diagnostics": prep["diagnostics"]}
    if not prep["hits"]:
        yield {"type": "token", "text": NO_EVIDENCE}
        yield {"type": "verification", "verification": verify_answer(NO_EVIDENCE, [])}
        yield {"type": "done", "model": None}
        return
    buf = []
    done_evt = None
    async for evt in get_llm(model).stream(build_messages(question, prep["context"], history, len(prep["hits"]))):
        if evt["type"] == "token":
            buf.append(evt["text"])
            yield evt
        else:
            done_evt = evt
    yield {"type": "verification", "verification": verify_answer("".join(buf), prep["hits"])}
    yield done_evt or {"type": "done"}
