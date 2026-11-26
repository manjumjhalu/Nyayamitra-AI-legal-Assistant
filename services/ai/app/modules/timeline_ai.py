"""AI-assisted case timeline extraction.

Dates are NEVER produced by the LLM. Step 1 finds every explicit date in the document text with its
sentence and page (rule-based, existing `analysis.timeline`). Step 2 asks the configured LLM only to
classify each numbered candidate (event type + short title). Anything uncertain — ambiguous day/month,
two-digit year, implausible year, LLM/keyword disagreement, low confidence — is flagged for human
verification. The advocate confirms every event before it reaches the case timeline."""
from __future__ import annotations

import re
from datetime import date

from ..rag.analysis import timeline as rule_timeline
from .citations import _sentence
from .common import llm_json, token_overlap

EVENT_TYPES = ["fir", "filing", "investigation", "arrest", "charge_sheet", "hearing", "interim_order", "judgment", "incident", "other"]

KEYWORDS: list[tuple[str, re.Pattern]] = [
    ("fir", re.compile(r"\bF\.?I\.?R\b|first information report|crime no", re.I)),
    ("charge_sheet", re.compile(r"charge[\s-]?sheet|final report|report under section 173|section 193 of (the )?bnss", re.I)),
    ("arrest", re.compile(r"\barrest(ed)?\b|taken into custody|remanded", re.I)),
    ("judgment", re.compile(r"\bjudgment\b|\bconvicted\b|\bacquitted\b|pronounced|\bdisposed of\b", re.I)),
    ("interim_order", re.compile(r"interim (order|relief|bail)|\bstay(ed)?\b|ad[\s-]interim|bail (was )?granted|order dated", re.I)),
    ("hearing", re.compile(r"\bhearing\b|\badjourn|listed (on|for)|posted (to|for)|next date", re.I)),
    ("filing", re.compile(r"\bfiled\b|\bpresented\b|\binstituted\b|petition (was )?filed|registered as", re.I)),
    ("investigation", re.compile(r"investigat|spot mahazar|panchnama|seized|recovered|post[\s-]?mortem|statement (was )?recorded|inquest", re.I)),
    ("incident", re.compile(r"\boccurr|incident|alleged(ly)?|assault|offence (was )?committed", re.I)),
]

SYSTEM = """You label dated events found in an Indian legal document (FIR, charge sheet, judgment, order).
You receive numbered candidates; each has a date already extracted from the text and the sentence containing it.
For EACH candidate return: id (unchanged), type, title, confidence.
type must be one of: fir, filing, investigation, arrest, charge_sheet, hearing, interim_order, judgment, incident, other, not_an_event
(not_an_event = the date is incidental, e.g. a date of birth, a statute year, or the date of ANOTHER case cited as precedent
such as "X v. State decided on 10.8.2009").
title: at most 12 words, using words from the sentence. Never add facts, names or dates that are not in the sentence.
confidence: high, medium or low.
Respond with JSON: {"events": [{"id": "c1", "type": "...", "title": "...", "confidence": "..."}]}"""


def _keyword_type(sentence: str) -> str | None:
    for t, rx in KEYWORDS:
        if rx.search(sentence):
            return t
    return None


def _date_flags(raw: str, iso: str) -> list[str]:
    flags = []
    m = re.match(r"\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})", raw)
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), m.group(3)
        if d <= 12 and mo <= 12 and d != mo:
            flags.append("day/month order ambiguous (read as DD/MM)")
        if len(y) == 2:
            flags.append("two-digit year")
    y = int(iso[:4])
    if y > date.today().year + 1:
        flags.append("date lies in the future")
    if y < 1950:
        flags.append("unusually old date")
    return flags


async def extract(page_texts: list[dict], doc_title: str = "", doc_type: str = "", use_llm: bool = True,
                  max_candidates: int = 80) -> dict:
    cands = rule_timeline(page_texts)
    # rebuild each excerpt with the abbreviation-aware splitter ("U.P.", "v.", "No." and dotted dates no longer cut sentences)
    by_page = {int(p.get("page") or 0): str(p.get("text") or "") for p in page_texts}
    for c in cands:
        text = by_page.get(c["page"], "")
        anchor = text.find(c["event"][:40]) if c["event"] else -1
        pos = text.find(c["raw"], max(0, anchor)) if anchor != -1 else text.find(c["raw"])
        if pos != -1:
            sent = _sentence(text, pos, pos + len(c["raw"]))
            if len(sent) > 400:  # very long sentence: keep a window centred on the date so the excerpt always shows it
                k = max(0, sent.find(c["raw"]))
                sent = ("…" if k > 200 else "") + sent[max(0, k - 200): k + 200].strip() + "…"
            c["event"] = sent
    seen_ex: set[tuple] = set()
    cands = [c for c in cands if not ((c["date"], c["event"][:120]) in seen_ex or seen_ex.add((c["date"], c["event"][:120])))]
    total_found = len(cands)
    cands = cands[:max_candidates]
    for i, c in enumerate(cands, 1):
        c["id"] = f"c{i}"
    labels: dict[str, dict] = {}
    llm_meta: list[dict] = []
    if use_llm and cands:
        for start in range(0, len(cands), 20):
            batch = cands[start : start + 20]
            listing = "\n".join(f'{c["id"]} | date {c["date"]} | p.{c["page"]} | {c["event"][:280]}' for c in batch)
            prompt = (f"Document: {doc_title or 'untitled'} (type: {doc_type or 'unknown'})\n\nCANDIDATES:\n{listing}\n\n"
                      "Label every candidate.")
            data, meta = await llm_json(SYSTEM, prompt, max_tokens=1200)
            llm_meta.append(meta)
            for e in (data or {}).get("events", []) if isinstance(data, dict) else []:
                if isinstance(e, dict) and e.get("id") in {c["id"] for c in batch}:
                    labels[e["id"]] = e
    events = []
    for c in cands:
        reasons = _date_flags(c["raw"], c["date"])
        kw = _keyword_type(c["event"])
        lab = labels.get(c["id"])
        if lab:
            etype = lab.get("type") if lab.get("type") in EVENT_TYPES + ["not_an_event"] else "other"
            title = str(lab.get("title") or "").strip()[:160]
            conf = lab.get("confidence") if lab.get("confidence") in ("high", "medium", "low") else "low"
            method = "llm+rules"
            if title and token_overlap(title, c["event"]) < 0.5:
                reasons.append("AI title uses words not found in the source sentence")
                title = c["event"][:120]
            if kw and etype not in (kw, "not_an_event", "other") and conf != "high":
                reasons.append(f"AI type '{etype}' differs from keyword cue '{kw}'")
            if conf == "low":
                reasons.append("low AI confidence")
        else:
            etype, title, conf, method = (kw or "other"), c["event"][:120], ("medium" if kw else "low"), "rules"
            if use_llm:
                reasons.append("AI labelling unavailable for this candidate; keyword rule used")
        if etype == "not_an_event":
            continue
        events.append({
            "candidate_id": c["id"], "date": c["date"], "date_text": c["raw"], "page": c["page"], "excerpt": c["event"],
            "type": etype, "title": title or c["event"][:120], "confidence": conf, "method": method,
            "needs_verification": bool(reasons) or conf != "high", "reasons": reasons,
        })
    return {
        "events": events,
        "candidates_found": total_found,
        "candidates_considered": len(cands),
        "dropped_as_not_event": len(cands) - len(events),
        "llm": llm_meta,
        "method": "rule-based date extraction + LLM event labelling" if use_llm else "rule-based date extraction + keyword labelling",
        "note": "Dates come only from the document text. Verify every event against the cited page before saving.",
    }
