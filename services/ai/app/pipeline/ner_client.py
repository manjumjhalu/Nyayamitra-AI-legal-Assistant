"""Client for the OpenNyAI legal NER microservice (services/ner), with a transparent rule-based
fallback when that service is unavailable. The result always says which engine produced it."""
from __future__ import annotations

import re

import httpx

from ..config import get_settings
from . import legal_refs

_COURT_RE = re.compile(
    r"\b(?:Supreme\s+Court\s+of\s+India|High\s+Court\s+of\s+(?:Judicature\s+(?:at|for)\s+)?[A-Z][a-z]+(?:\s+(?:and|&)\s+[A-Z][a-z]+)?(?:\s+at\s+[A-Z][a-z]+)?|"
    r"[A-Z][a-z]+\s+High\s+Court|Court\s+of\s+(?:the\s+)?(?:[A-Z][A-Za-z.]*\s){0,6}(?:Judge|Magistrate)(?:,\s*[A-Z][a-z]+)?|"
    r"(?:Principal\s+)?(?:District\s+and\s+)?Sessions\s+(?:Court|Judge)(?:,\s*[A-Z][a-z]+)?)"
)
_DATE_RE = re.compile(
    r"\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*,?\s+\d{4}|"
    r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b"
)
_JUDGE_RE = re.compile(r"\b(?:HON'?BLE\s+)?(?:MR\.|MRS\.|MS\.|DR\.)?\s*JUSTICE\s+((?:[A-Z][A-Z.]*\s?){1,5})", re.I)


def _rule_based(text: str) -> list[dict]:
    ents: list[dict] = []
    for m in _COURT_RE.finditer(text):
        ents.append({"label": "COURT", "text": m.group(0), "start": m.start(), "end": m.end()})
    for m in _DATE_RE.finditer(text):
        ents.append({"label": "DATE", "text": m.group(0), "start": m.start(), "end": m.end()})
    for m in _JUDGE_RE.finditer(text):
        ents.append({"label": "JUDGE", "text": m.group(1).strip(), "start": m.start(1), "end": m.end(1)})
    for r in legal_refs.extract_sections(text):
        ents.append({"label": "PROVISION", "text": r.raw, "start": r.start, "end": r.end})
    for c in legal_refs.CASE_NO_RE.finditer(text):
        ents.append({"label": "CASE_NUMBER", "text": c.group(0), "start": c.start(), "end": c.end()})
    # dedupe identical spans
    seen, out = set(), []
    for e in sorted(ents, key=lambda e: (e["start"], -e["end"])):
        k = (e["label"], e["start"], e["end"])
        if k not in seen:
            seen.add(k)
            out.append(e)
    return out


async def ner_health() -> dict:
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=3) as c:
            r = await c.get(f"{s.ner_service_url}/health")
            return r.json() if r.status_code == 200 else {"ok": False}
    except Exception:
        return {"ok": False}


async def extract_entities(text: str) -> dict:
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=s.ner_timeout_s) as c:
            r = await c.post(
                f"{s.ner_service_url}/ner",
                json={"text": text},
                headers={"x-internal-token": s.internal_service_token},
            )
            r.raise_for_status()
            data = r.json()
            return {"engine": data.get("model", "opennyai"), "entities": data["entities"], "fallback": False}
    except Exception as exc:  # service down / model not installed
        return {"engine": "rules-v1", "entities": _rule_based(text), "fallback": True, "error": str(exc)[:200]}


def group_entities(entities: list[dict]) -> dict[str, list[dict]]:
    grouped: dict[str, dict[str, dict]] = {}
    for e in entities:
        norm = " ".join(e["text"].split()).strip(" ,.;:")
        if not norm:
            continue
        bucket = grouped.setdefault(e["label"], {})
        key = norm.lower()
        if key in bucket:
            bucket[key]["count"] += 1
        else:
            bucket[key] = {"text": norm, "count": 1, "first_offset": e["start"]}
    return {lab: sorted(v.values(), key=lambda d: d["first_offset"]) for lab, v in grouped.items()}
