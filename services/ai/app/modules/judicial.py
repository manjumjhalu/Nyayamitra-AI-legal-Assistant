"""Judge Workspace AI: case brief, argument analysis, page summaries and drafting assistance.

Retrieval-augmented and source-bound:
  * Only the chunks of the documents the Node API authorised (org_id + doc_ids of ONE case) are read from
    the private ChromaDB collection; nothing else can enter a prompt.
  * Every excerpt is tagged [S#] with its document and pages; every AI statement must cite [S#] tags.
  * Each statement is then checked against the cited excerpts (word overlap); unsupported statements are
    marked, not hidden. Statements are classified as record facts, allegations, arguments, court findings or
    AI observations; a "fact" sourced only from an FIR / charge sheet / petition is downgraded to an
    allegation unless it is a procedural record (e.g. a filing date).
  * Drafting help never writes findings, analysis conclusions or directions: those sections get a neutral
    scaffold with placeholders for the judge.
"""
from __future__ import annotations

import re

import numpy as np

from ..config import get_settings
from ..models import embedder
from ..pipeline import legal_refs
from ..rag.analysis import timeline as rule_timeline
from ..rag.llm import approx_tokens
from ..store import vector
from .citations import extract as extract_citations
from .common import llm_json, token_overlap

KINDS = ["record_fact", "allegation", "argument", "court_finding", "ai_observation"]
PARTY_DOC_TYPES = {"fir", "charge_sheet", "complaint", "bail_application", "petition", "written_statement", "legal_notice"}
PROCEDURAL = re.compile(r"\b(registered|filed|lodged|submitted|dated|listed|adjourned|arrested on|remanded|issued|served|posted|instituted|numbered)\b", re.I)
ALLEGATION_CUES = re.compile(r"\b(alleg\w*|according to the (complainant|prosecution|informant)|it is (stated|claimed|contended)|claims? that|accused of)\b", re.I)

BASE_RULES = """You assist an Indian judge. Use ONLY the numbered SOURCES (case-file excerpts). Never use outside knowledge.
Every item must cite one or more source tags like ["S2"]. If the sources do not support something, leave it out.
Classify every item with "kind":
  record_fact   = a matter recorded in the court record itself (orders, judgment, filing/listing dates)
  allegation    = something a party, complainant or police document ALLEGES (FIR, complaint, charge sheet, petition)
  argument      = a submission/contention made by counsel or a party
  court_finding = a finding or holding recorded by a court
  ai_observation= your own neutral observation (e.g. a gap or point needing examination); never a conclusion on guilt, credibility, admissibility or outcome
Never present an allegation as an established fact. Never say which party should succeed.
Respond with a single JSON object only."""


def _case_chunks(org_id: str, docs: list[dict]) -> dict:
    ids = [d["doc_id"] for d in docs]
    got = vector.get_scoped(vector.PRIVATE, vector.build_where(vector.PRIVATE, org_id, doc_ids=ids), include_embeddings=True)
    if not got["ids"]:
        raise LookupError("none of the authorised documents are indexed yet")
    meta = {d["doc_id"]: d for d in docs}
    order = sorted(range(len(got["ids"])), key=lambda i: (ids.index(got["metadatas"][i]["doc_id"]) if got["metadatas"][i]["doc_id"] in ids else 99,
                                                          got["metadatas"][i].get("chunk_index", 0)))
    out = {k: [got[k][i] for i in order] for k in ("ids", "documents", "metadatas", "embeddings")}
    out["doc"] = [meta.get(m["doc_id"], {}) for m in out["metadatas"]]
    return out


def _pick(chunks: dict, intents: list[str], budget: int) -> list[int]:
    """Top chunks for the intents within the token budget, keeping at least the opening chunk of each document."""
    E = np.asarray(chunks["embeddings"], dtype=np.float32)
    Q = np.asarray(embedder.embed(intents), dtype=np.float32)
    sims = (E @ Q.T).max(axis=1)
    firsts = []
    seen = set()
    for i, m in enumerate(chunks["metadatas"]):
        if m["doc_id"] not in seen:
            seen.add(m["doc_id"]); firsts.append(i)
    chosen, used = [], 0
    for i in firsts + [int(j) for j in np.argsort(-sims)]:
        if i in chosen:
            continue
        cost = approx_tokens(chunks["documents"][i]) + 16
        if used + cost > budget:
            continue
        chosen.append(i); used += cost
    return sorted(chosen)


def _sources(chunks: dict, idx: list[int]) -> tuple[str, dict[str, dict]]:
    parts, smap = [], {}
    for n, i in enumerate(idx, 1):
        m, d = chunks["metadatas"][i], chunks["doc"][i]
        pages = f"p.{m['page_start']}" if m["page_start"] == m["page_end"] else f"pp.{m['page_start']}-{m['page_end']}"
        tag = f"S{n}"
        smap[tag] = {"tag": tag, "document_id": m["doc_id"], "title": d.get("title") or m.get("title"), "doc_type": d.get("doc_type") or m.get("doc_type"),
                     "page_start": m["page_start"], "page_end": m["page_end"], "text": chunks["documents"][i]}
        parts.append(f"[{tag}] {smap[tag]['title']} ({smap[tag]['doc_type'] or 'document'}, {pages})\n{chunks['documents'][i]}")
    return "\n\n".join(parts), smap


def _ground_item(item: dict, smap: dict) -> dict:
    text = " ".join(str(item.get(k) or "") for k in ("text", "name", "role", "provision", "context", "question")).strip()
    tags = [t for t in (item.get("sources") or []) if isinstance(t, str) and t in smap]
    kind = item.get("kind") if item.get("kind") in KINDS else "ai_observation"
    src_text = " ".join(smap[t]["text"] for t in tags)
    overlap = token_overlap(text, src_text) if tags else 0.0
    if kind == "ai_observation":
        support = "observation" if tags else "unsupported"
    else:
        support = "verified" if overlap >= 0.5 else "weak" if overlap >= 0.3 else "unsupported"
    note = None
    if kind == "record_fact" and tags and all((smap[t]["doc_type"] or "") in PARTY_DOC_TYPES for t in tags) and not PROCEDURAL.search(text):
        kind, note = "allegation", "relabelled: sourced only from a party/police document, so it is an allegation, not an established fact"
    if kind == "record_fact" and ALLEGATION_CUES.search(text):
        kind, note = "allegation", "relabelled: the statement is framed as an allegation"
    out = {k: v for k, v in item.items() if k not in ("sources", "kind")}
    out.update(kind=kind, support=support, overlap=round(overlap, 2), note=note,
               sources=[{k: smap[t][k] for k in ("tag", "document_id", "title", "doc_type", "page_start", "page_end")} for t in tags])
    return out


def _ground_list(items, smap) -> list[dict]:
    return [_ground_item(x, smap) for x in (items if isinstance(items, list) else []) if isinstance(x, dict)]


async def _call(chunks: dict, intents: list[str], task: str, schema: str, max_tokens: int = 1100) -> tuple[dict | None, dict, dict]:
    s = get_settings()
    budget = s.llm_num_ctx - 900 - max_tokens - approx_tokens(task + schema)
    idx = _pick(chunks, intents, max(600, budget))
    ctx, smap = _sources(chunks, idx)
    data, meta = await llm_json(BASE_RULES, f"SOURCES:\n{ctx}\n\n---\nTASK: {task}\nJSON shape:\n{schema}", max_tokens=max_tokens)
    meta["sources_used"] = len(idx)
    return data, meta, smap


def _dates(chunks: dict) -> list[dict]:
    out = []
    for i, txt in enumerate(chunks["documents"]):
        m, d = chunks["metadatas"][i], chunks["doc"][i]
        for e in rule_timeline([{"page": m["page_start"], "text": txt}]):
            out.append({**e, "document_id": m["doc_id"], "title": d.get("title"), "doc_type": d.get("doc_type")})
    seen, uniq = set(), []
    for e in sorted(out, key=lambda e: e["date"]):
        k = (e["date"], e["event"][:80])
        if k not in seen:
            seen.add(k); uniq.append(e)
    return uniq[:120]


def _provisions(chunks: dict) -> list[dict]:
    agg: dict[str, dict] = {}
    for i, txt in enumerate(chunks["documents"]):
        m, d = chunks["metadatas"][i], chunks["doc"][i]
        for r in legal_refs.extract_sections(txt):
            a = agg.setdefault(r.key(), {"provision": r.key(), "statute": r.statute_name, "occurrences": []})
            if len(a["occurrences"]) < 6:
                a["occurrences"].append({"document_id": m["doc_id"], "title": d.get("title"), "page": m["page_start"], "raw": r.raw})
    return sorted(agg.values(), key=lambda a: -len(a["occurrences"]))


async def case_brief(org_id: str, docs: list[dict], case_meta: dict) -> dict:
    chunks = _case_chunks(org_id, docs)
    llm_meta, sections = [], {}
    header = f"Case: {case_meta.get('title')} | {case_meta.get('case_number') or ''} | {case_meta.get('court') or ''} | type {case_meta.get('case_type') or ''}"

    data, meta, smap = await _call(chunks, ["facts of the case and background", "procedural history filing hearings orders", "parties petitioner respondent accused complainant"],
        f"{header}\nSummarise the case: a short neutral summary, background, procedural history, and the parties with their roles.",
        '{"summary":[{"text":"...","kind":"...","sources":["S1"]}],"background":[...],"procedural_history":[...],"parties":[{"name":"...","role":"...","kind":"record_fact","sources":["S1"]}]}')
    llm_meta.append(meta)
    d = data or {}
    for k in ("summary", "background", "procedural_history", "parties"):
        sections[k] = _ground_list(d.get(k), smap)

    data, meta, smap = await _call(chunks, ["legal issues and questions of law for decision", "offences charged and statutory provisions invoked"],
        f"{header}\nIdentify the legal issues that arise (as neutral questions) and the statutory provisions relied on, with context.",
        '{"legal_issues":[{"text":"Whether ...","kind":"ai_observation","sources":["S1"]}],"provisions":[{"provision":"BNS 103(1)","context":"...","kind":"allegation","sources":["S2"]}]}')
    llm_meta.append(meta)
    d = data or {}
    sections["legal_issues"] = _ground_list(d.get("legal_issues"), smap)
    sections["provisions_in_context"] = _ground_list(d.get("provisions"), smap)

    data, meta, smap = await _call(chunks, ["submissions and arguments of the prosecution petitioner complainant", "submissions and arguments of the defence accused respondent"],
        f"{header}\nList the key arguments of each side as stated in the sources (kind = argument). Use the sides' names as in the record.",
        '{"side_a_label":"Prosecution / Petitioner","side_b_label":"Defence / Respondent","side_a":[{"text":"...","kind":"argument","sources":["S1"]}],"side_b":[...]}')
    llm_meta.append(meta)
    d = data or {}
    sections["arguments"] = {"side_a_label": str(d.get("side_a_label") or "Side A")[:80], "side_b_label": str(d.get("side_b_label") or "Side B")[:80],
                             "side_a": _ground_list(d.get("side_a"), smap), "side_b": _ground_list(d.get("side_b"), smap)}

    data, meta, smap = await _call(chunks, ["evidence witnesses statements seized recovered documents", "forensic medical post-mortem report expert"],
        f"{header}\nList the evidence referred to in the sources (what it is, who produced it), and neutral questions that may need judicial examination (kind = ai_observation).",
        '{"evidence_references":[{"text":"...","kind":"allegation","sources":["S1"]}],"questions_for_examination":[{"text":"...","kind":"ai_observation","sources":["S1"]}]}')
    llm_meta.append(meta)
    d = data or {}
    sections["evidence_references"] = _ground_list(d.get("evidence_references"), smap)
    sections["questions_for_examination"] = _ground_list(d.get("questions_for_examination"), smap)

    sections["important_dates"] = _dates(chunks)
    sections["provisions"] = _provisions(chunks)
    all_items = [x for k, v in sections.items() if isinstance(v, list) for x in v if isinstance(x, dict) and "support" in x] + \
                sections["arguments"]["side_a"] + sections["arguments"]["side_b"]
    return {
        "sections": sections,
        "grounding": {"items": len(all_items), "verified": sum(x["support"] == "verified" for x in all_items),
                      "weak": sum(x["support"] == "weak" for x in all_items), "unsupported": sum(x["support"] == "unsupported" for x in all_items),
                      "relabelled": sum(1 for x in all_items if x.get("note"))},
        "coverage": {"chunks_total": len(chunks["ids"]), "documents": len({m["doc_id"] for m in chunks["metadatas"]})},
        "llm": llm_meta,
        "disclaimer": "AI-generated from the authorised case documents only. Verify every statement against the cited page. Not a finding of fact or law.",
    }


async def argument_analysis(org_id: str, docs: list[dict], case_meta: dict) -> dict:
    chunks = _case_chunks(org_id, docs)
    s = get_settings()
    data, meta, smap = await _call(chunks, ["submissions of the prosecution petitioner complainant counsel contended", "submissions of the defence accused respondent counsel argued",
                                            "precedents relied upon by counsel"],
        f"Case: {case_meta.get('title')}\nExtract each side's legal arguments exactly as submitted (kind = argument). For each, set needs_clarification true and give a neutral question if the argument is unclear, unsupported by the record cited, or depends on facts not yet established.",
        '{"side_a_label":"Prosecution / Petitioner","side_b_label":"Defence / Respondent","side_a":[{"text":"...","kind":"argument","sources":["S1"],"needs_clarification":false,"clarification_question":null}],"side_b":[...]}',
        max_tokens=1300)
    d = data or {}
    sides = {}
    for key in ("side_a", "side_b"):
        items = _ground_list(d.get(key), smap)
        for it in items:
            src_text = " ".join(smap[s_["tag"]]["text"] for s_ in it["sources"])
            it["provisions"] = sorted({r.key() for r in legal_refs.extract_sections(src_text + " " + it.get("text", ""))})
            it["precedents"] = [{"citation": c["citation"], "case_name": c["case_name"]} for c in extract_citations([{"page": 1, "text": src_text}])["citations"]][:6]
        sides[key] = items
    pairs = []
    a, b = sides["side_a"], sides["side_b"]
    if a and b:
        Ea = np.asarray(embedder.embed([x.get("text", "") for x in a]), dtype=np.float32)
        Eb = np.asarray(embedder.embed([x.get("text", "") for x in b]), dtype=np.float32)
        S = Ea @ Eb.T
        for i in range(len(a)):
            j = int(S[i].argmax())
            if S[i, j] >= 0.55:
                pairs.append({"side_a_index": i, "side_b_index": j, "similarity": round(float(S[i, j]), 3)})
    return {
        "side_a_label": str(d.get("side_a_label") or "Side A")[:80], "side_b_label": str(d.get("side_b_label") or "Side B")[:80],
        "side_a": a, "side_b": b, "competing_propositions": pairs,
        "method": "LLM extraction from authorised case documents, checked against cited excerpts; provisions and precedents are literal matches in the cited text; competing propositions paired by InLegal-SBERT similarity (≥ 0.55)",
        "llm": meta, "model_context": s.llm_num_ctx,
        "disclaimer": "Arguments are presented as submitted. NyāyaMitra does not assess their merit or indicate which party should succeed.",
    }


async def page_summary(text: str, page: int, title: str) -> dict:
    if len(text.strip()) < 40:
        return {"points": [], "note": "This page has too little text to summarise (it may be blank or an image without OCR text)."}
    data, meta = await llm_json(BASE_RULES.replace("SOURCES (case-file excerpts)", "PAGE text"),
                                f"PAGE {page} of \"{title}\":\n[S1]\n{text[:9000]}\n\n---\nTASK: Summarise this page in 3-6 points, each citing [\"S1\"].\n"
                                '{"points":[{"text":"...","kind":"...","sources":["S1"]}]}', max_tokens=600)
    smap = {"S1": {"tag": "S1", "document_id": None, "title": title, "doc_type": None, "page_start": page, "page_end": page, "text": text}}
    pts = _ground_list((data or {}).get("points"), smap)
    return {"points": pts, "llm": meta, "disclaimer": "AI summary of this page only; verify against the page."}


SECTION_INTENTS = {
    "case_details": ["case number court parties cause title"], "background": ["facts of the case background"],
    "procedural_history": ["procedural history filing orders hearings dates"], "issues": ["legal issues questions for determination"],
    "submissions": ["submissions arguments of counsel for both sides"], "evidence_considered": ["evidence witnesses documents exhibits relied on"],
    "legal_provisions": ["statutory provisions sections invoked"], "analysis": ["legal issues and the material relevant to each"],
    "findings": ["legal issues"], "conclusion": ["relief prayed directions sought"],
}
JUDGE_ONLY = {"analysis", "findings", "conclusion"}


async def draft_section(section: str, kind: str, org_id: str, docs: list[dict], case_meta: dict, instructions: str = "",
                        verified_citations: list[dict] | None = None) -> dict:
    chunks = _case_chunks(org_id, docs)
    citations = "\n".join(f"- {c.get('caseName') or ''} {c.get('citation') or ''} ({c.get('court') or ''}, {c.get('date') or ''})" for c in (verified_citations or [])[:15])
    if section in JUDGE_ONLY:
        task = (f"Prepare a NEUTRAL SCAFFOLD for the '{section}' section of a draft {kind}. Do NOT decide anything, do NOT state findings, do NOT "
                "propose an outcome or directions. For each legal issue, write a heading, list the relevant material with source tags, and insert "
                "the placeholder [JUDGE'S ANALYSIS / FINDING] (or [JUDGE'S DIRECTIONS] for the conclusion).")
    else:
        task = (f"Draft the '{section.replace('_', ' ')}' section of a draft {kind} in formal Indian court style, using only the sources, citing [S#] after each "
                "sentence. Where a needed fact is missing, insert a placeholder in square brackets such as [DATE OF ARREST].")
    if citations:
        task += f"\nVerified citations that may be referred to (only if relevant):\n{citations}"
    if instructions:
        task += f"\nJudge's instructions: {instructions[:1500]}"
    s = get_settings()
    budget = s.llm_num_ctx - 900 - 900 - approx_tokens(task)
    idx = _pick(chunks, SECTION_INTENTS.get(section, [section]), max(600, budget))
    ctx, smap = _sources(chunks, idx)
    from ..rag.llm import get_llm  # plain text output for drafting
    sys_prompt = BASE_RULES.split("Classify every item")[0] + "Write plain text (no JSON). This is a draft for the judge to review, edit and approve."
    out = await get_llm().chat([{"role": "system", "content": sys_prompt}, {"role": "user", "content": f"SOURCES:\n{ctx}\n\n---\nTASK: {task}"}],
                               max_tokens=900, temperature=0.2)
    text = out.pop("text")
    # normalise source-tag variants the model sometimes writes: (S2), (S2, S3), [S2, S3]
    text = re.sub(r"[\(\[]\s*(S\d+(?:\s*[,;]\s*S\d+)*)\s*[\)\]]", lambda m: "".join(f"[{t.strip()}]" for t in re.split(r"[,;]", m.group(1))), text)
    used = sorted(set(re.findall(r"\[(S\d+)\]", text)), key=lambda t: int(t[1:]))
    unknown = [t for t in used if t not in smap]
    for t in used:
        if t in smap:
            m = smap[t]
            pg = f"p.{m['page_start']}" if m["page_start"] == m["page_end"] else f"pp.{m['page_start']}-{m['page_end']}"
            text = text.replace(f"[{t}]", f"({m['title']}, {pg})")
    for t in unknown:
        text = text.replace(f"[{t}]", "[UNVERIFIED REFERENCE]")
    placeholders = sorted(set(re.findall(r"\[[A-Z][A-Z0-9 '/_\-]{2,60}\]", text)))
    return {"section": section, "text": text.strip(), "sources": [{k: smap[t][k] for k in ("document_id", "title", "page_start", "page_end")} for t in used if t in smap],
            "placeholders": placeholders, "unverified_references": len(unknown), "judge_only_section": section in JUDGE_ONLY, "llm": out,
            "disclaimer": "AI drafting assistance. The judge must review, edit and approve; NyāyaMitra never signs or issues orders."}
