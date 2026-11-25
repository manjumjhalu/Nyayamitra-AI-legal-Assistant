"""Document-level LLM analysis: summaries and type-specific structured analysis (FIR, charge sheet,
judgment), plus a rule-based case timeline and grounded draft assistance.

Long documents never go to the LLM whole: we pick representative chunks (opening, operative portion,
and the chunks most similar to the analysis intent) that fit the context budget, and every output
field must cite the page tags we provide."""
from __future__ import annotations

import json
import re
from datetime import datetime

import numpy as np

from ..config import get_settings
from ..models import embedder
from ..pipeline.ner_client import _DATE_RE
from ..store import vector
from .llm import approx_tokens, get_llm

INTENTS = {
    "summary": "facts of the case, issues, arguments, findings, decision and relief",
    "fir": "complainant, accused, date time and place of occurrence, offence narrative, sections invoked, police station",
    "charge_sheet": "accused persons, offences charged, evidence collected, witnesses, investigation findings",
    "judgment": "issues framed, arguments of both sides, reasoning, precedents relied on, final decision and directions",
}

SCHEMAS = {
    "summary": {
        "title": "short descriptive title",
        "summary": "120-200 word neutral summary",
        "key_points": [{"point": "...", "pages": [1]}],
        "parties": [{"name": "...", "role": "..."}],
        "outcome_or_status": "decision / current status if stated, else null",
    },
    "fir": {
        "fir_number": "...", "police_station": "...", "date_of_report": "...",
        "date_time_of_occurrence": "...", "place_of_occurrence": "...",
        "complainant": "...", "accused": [{"name": "...", "details": "..."}],
        "sections_invoked": ["IPC 302", "..."], "narrative_summary": "...",
        "key_facts": [{"fact": "...", "pages": [1]}],
        "gaps_or_inconsistencies": [{"issue": "...", "pages": [1]}],
    },
    "charge_sheet": {
        "case_reference": "...", "investigating_officer": "...", "accused": [{"name": "...", "charges": ["..."]}],
        "sections_charged": ["..."], "evidence": [{"item": "...", "pages": [1]}],
        "witnesses": [{"name_or_id": "...", "role": "...", "pages": [1]}],
        "investigation_findings": "...", "weaknesses_for_defence": [{"issue": "...", "pages": [1]}],
    },
    "judgment": {
        "court": "...", "case_number": "...", "date_of_judgment": "...", "bench": ["..."],
        "parties": {"appellant_or_petitioner": "...", "respondent": "..."},
        "issues": [{"issue": "...", "pages": [1]}], "petitioner_arguments": ["..."], "respondent_arguments": ["..."],
        "reasoning": [{"point": "...", "pages": [1]}], "precedents_relied": [{"case": "...", "pages": [1]}],
        "decision": "...", "directions": ["..."], "statutes_applied": ["..."],
    },
}

SYSTEM = """You are a meticulous Indian legal analyst. Extract information ONLY from the provided document excerpts.
Each excerpt is tagged with its page numbers like <<p.3>> or <<pp.3-4>>. Put page numbers in every "pages" field.
If a field is not stated in the excerpts, use null (or an empty list). Never guess names, dates, sections or outcomes.
Respond with a single valid JSON object matching the requested schema and nothing else."""


def _doc_chunks(doc_id: str, repo: str, org_id: str | None) -> dict:
    coll = vector.PUBLIC if repo == "public" else vector.PRIVATE
    got = vector.get_scoped(coll, vector.build_where(coll, org_id, doc_ids=[doc_id]), include_embeddings=True)
    if not got["ids"]:
        raise LookupError("document not indexed or not in scope")
    order = sorted(range(len(got["ids"])), key=lambda i: got["metadatas"][i].get("chunk_index", 0))
    return {k: [got[k][i] for i in order] for k in ("ids", "documents", "metadatas", "embeddings")}


def _select(chunks: dict, intent: str, budget: int) -> list[int]:
    n = len(chunks["ids"])
    must = list(dict.fromkeys([0, 1, n - 2, n - 1]))
    must = [i for i in must if 0 <= i < n]
    q = np.array(embedder.embed_query(intent))
    sims = np.array(chunks["embeddings"]) @ q
    ranked = [int(i) for i in np.argsort(-sims)]
    chosen, used = [], 0
    for i in must + ranked:
        if i in chosen:
            continue
        cost = approx_tokens(chunks["documents"][i]) + 8
        if used + cost > budget:
            continue
        chosen.append(i)
        used += cost
    return sorted(chosen)


def _excerpts(chunks: dict, idx: list[int]) -> str:
    parts = []
    for i in idx:
        m = chunks["metadatas"][i]
        tag = f"<<p.{m['page_start']}>>" if m["page_start"] == m["page_end"] else f"<<pp.{m['page_start']}-{m['page_end']}>>"
        parts.append(f"{tag}\n{chunks['documents'][i]}")
    return "\n\n".join(parts)


def _parse_json(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            return json.loads(m.group(0))
        raise


_TOK = re.compile(r"[a-z0-9]{3,}")


def _ground(data, chunks: dict, idx: list[int]):
    """Post-check every item that carries a "pages" field: find the excerpt with the highest token
    overlap, overwrite pages with that excerpt's real page range, and mark the item verified only if
    most of its words actually occur in the source. Catches both missing and invented page numbers."""
    excerpts = [(set(_TOK.findall(chunks["documents"][i].lower())), chunks["metadatas"][i]) for i in idx]
    stats = {"items": 0, "verified": 0}

    def text_of(d: dict) -> str:
        return " ".join(str(v) for k, v in d.items() if k not in ("pages", "verified") and isinstance(v, (str, int, float)))

    def walk(o):
        if isinstance(o, list):
            for x in o:
                walk(x)
        elif isinstance(o, dict):
            if "pages" in o:
                toks = set(_TOK.findall(text_of(o).lower()))
                if toks:
                    best, meta = max(((len(toks & ex) / len(toks), m) for ex, m in excerpts), key=lambda t: t[0], default=(0, None))
                    stats["items"] += 1
                    o["verified"] = best >= 0.6
                    stats["verified"] += int(o["verified"])
                    if meta is not None and best >= 0.3:
                        o["pages"] = list(range(meta["page_start"], meta["page_end"] + 1))
            for k, v in o.items():
                if k != "pages":
                    walk(v)

    walk(data)
    return stats


async def analyze(doc_id: str, repo: str, org_id: str | None, kind: str, model: str | None = None) -> dict:
    if kind not in SCHEMAS:
        raise ValueError(f"kind must be one of {list(SCHEMAS)}")
    s = get_settings()
    chunks = _doc_chunks(doc_id, repo, org_id)
    budget = s.llm_num_ctx - 1200 - approx_tokens(json.dumps(SCHEMAS[kind]))  # leave room for the JSON answer
    idx = _select(chunks, INTENTS[kind], budget)
    prompt = (f"DOCUMENT EXCERPTS ({len(idx)} of {len(chunks['ids'])} passages):\n\n{_excerpts(chunks, idx)}\n\n---\n"
              f"Task: produce a {kind.replace('_', ' ')} analysis.\nJSON schema (example shape):\n"
              f"{json.dumps(SCHEMAS[kind], indent=1)}")
    out = await get_llm(model).chat([{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
                                    max_tokens=1100, temperature=0.1, json_mode=True)
    try:
        data = _parse_json(out["text"])
        parse_ok = True
    except Exception:
        data, parse_ok = {"raw": out["text"]}, False
    grounding = _ground(data, chunks, idx) if parse_ok else None
    return {
        "grounding": grounding,
        "kind": kind,
        "data": data,
        "parse_ok": parse_ok,
        "coverage": {"passages_used": len(idx), "passages_total": len(chunks["ids"]),
                     "pages_used": sorted({p for i in idx for p in range(chunks["metadatas"][i]["page_start"], chunks["metadatas"][i]["page_end"] + 1)})},
        "llm": {k: v for k, v in out.items() if k != "text"},
        "disclaimer": "AI-generated from selected excerpts; verify against the original document.",
    }


_MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def _parse_date(s: str) -> datetime | None:
    s2 = s.lower().replace(",", " ").replace("day of", " ")
    m = re.match(r"(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})", s2)
    try:
        if m:
            d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
            y = y + 2000 if y < 50 else (y + 1900 if y < 100 else y)
            return datetime(y, mo, d)  # Indian documents use DD/MM/YYYY
        m = re.match(r"(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\s+(\d{4})", s2)
        if m:
            return datetime(int(m.group(3)), _MONTHS[m.group(2)], int(m.group(1)))
        m = re.match(r"([a-z]{3})[a-z]*\s+(\d{1,2})\s+(\d{4})", s2)
        if m:
            return datetime(int(m.group(3)), _MONTHS[m.group(1)], int(m.group(2)))
    except (ValueError, KeyError):
        return None
    return None


def timeline(page_texts: list[dict]) -> list[dict]:
    """Rule-based: every explicit date with its sentence and page, sorted chronologically."""
    events: dict[tuple, dict] = {}
    for pt in page_texts:
        text = pt["text"]
        for m in _DATE_RE.finditer(text):
            dt = _parse_date(m.group(0))
            if not dt or not (1900 <= dt.year <= 2100):
                continue
            a = max(text.rfind(".", 0, m.start()), text.rfind("\n", 0, m.start())) + 1
            b_candidates = [x for x in (text.find(".", m.end()), text.find("\n", m.end())) if x != -1]
            b = min(b_candidates) if b_candidates else len(text)
            sentence = " ".join(text[a : b + 1].split())[:300]
            key = (dt.date(), sentence[:80])
            if key not in events:
                events[key] = {"date": dt.date().isoformat(), "raw": m.group(0), "event": sentence, "page": pt["page"]}
    return sorted(events.values(), key=lambda e: e["date"])


DRAFT_SYSTEM = """You are an experienced Indian litigation drafting assistant. Produce a professional first draft
in standard Indian court format. Use ONLY facts from the CASE MATERIAL; where a fact is missing, insert a clear
placeholder like [DATE OF ARREST] instead of inventing it. Cite legal provisions only if they appear in the
CASE MATERIAL or the user's instructions. End with a note listing the placeholders that the advocate must fill.
This is a draft for professional review, not final legal advice."""


async def draft(kind: str, instructions: str, context: str, model: str | None = None) -> dict:
    prompt = (f"DRAFT TYPE: {kind}\n\nADVOCATE INSTRUCTIONS:\n{instructions}\n\nCASE MATERIAL (excerpts with page tags):\n"
              f"{context or '(none provided)'}")
    out = await get_llm(model).chat([{"role": "system", "content": DRAFT_SYSTEM}, {"role": "user", "content": prompt}],
                                    max_tokens=1400, temperature=0.2)
    text = out.pop("text")
    pii_tags = {"[EMAIL]", "[UPI]", "[AADHAAR]", "[PAN]", "[IFSC]", "[BANK_ACCOUNT]", "[PASSPORT]", "[VEHICLE]", "[PHONE]", "[PERSON]"}
    placeholders = sorted(set(re.findall(r"\[[A-Z][A-Z0-9 /_\-]{2,40}\]", text)) - pii_tags)
    return {"draft": text, "llm": out, "placeholders": placeholders}
