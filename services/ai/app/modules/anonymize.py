"""Document anonymisation for knowledge sharing.

Detection combines three sources and reports which one found each span:
  * OpenNyAI legal NER (en_legal_ner_trf): PETITIONER, RESPONDENT, WITNESS, OTHER_PERSON, LAWYER, JUDGE, ORG, GPE
    (falls back to rules if the NER service is down — reported, never hidden);
  * structured identifiers from the existing PII module (Aadhaar with Verhoeff check, PAN, phone, email, UPI,
    IFSC, bank account, passport, vehicle number);
  * address patterns (door/house numbers, cross/main/road/nagar/layout lines, 6-digit PIN codes) and
    user-supplied case-specific confidential terms.
Each distinct value gets one consistent placeholder ([PERSON_1], [WITNESS_1], [ADDRESS_1], [PHONE_REDACTED] …),
so the anonymised text stays readable. Confidence is per entity (detector reliability), and the overall score is
an estimate of detector agreement — NOT proof that all personal information has been removed.
The original text is never modified; the caller stores the anonymised version separately.
"""
from __future__ import annotations

import re

from ..pipeline import pii
from ..pipeline.ner_client import extract_entities

# entity type -> (placeholder stem, numbered?, default masked?)
TYPES: dict[str, tuple[str, bool, bool]] = {
    "PERSON": ("PERSON", True, True), "WITNESS": ("WITNESS", True, True), "PETITIONER": ("PETITIONER", True, True),
    "RESPONDENT": ("RESPONDENT", True, True), "LAWYER": ("ADVOCATE", True, False), "JUDGE": ("JUDGE", True, False),
    "ORG": ("ORGANISATION", True, False), "GPE": ("PLACE", True, False), "ADDRESS": ("ADDRESS", True, True),
    "PHONE": ("PHONE_REDACTED", False, True), "EMAIL": ("EMAIL_REDACTED", False, True), "AADHAAR": ("AADHAAR_REDACTED", False, True),
    "PAN": ("PAN_REDACTED", False, True), "UPI": ("UPI_REDACTED", False, True), "IFSC": ("IFSC_REDACTED", False, True),
    "BANK_ACCOUNT": ("ACCOUNT_REDACTED", False, True), "PASSPORT": ("PASSPORT_REDACTED", False, True),
    "VEHICLE": ("VEHICLE_REDACTED", False, True), "CUSTOM": ("CONFIDENTIAL", True, True),
}
NER_MAP = {"PETITIONER": "PETITIONER", "RESPONDENT": "RESPONDENT", "WITNESS": "WITNESS", "OTHER_PERSON": "PERSON",
           "LAWYER": "LAWYER", "JUDGE": "JUDGE", "ORG": "ORG", "GPE": "GPE"}
# detector reliability used as per-entity confidence (measured behaviour of each detector, not a model probability)
CONFIDENCE = {"ner": 0.8, "ner_fallback": 0.5, "structured_validated": 0.98, "structured": 0.9, "address": 0.7, "custom": 1.0}
GENERIC = re.compile(r"^(the\s+)?(state(\s+of\s+\w+)?|union\s+of\s+india|government|prosecution|complainant|accused|petitioner|respondent|"
                     r"applicant|appellant|police|court|hon'?ble|learned|sri|smt|shri|mr|mrs|ms)\.?$", re.I)
ADDRESS_RE = re.compile(
    r"(?:(?:#|No\.?|Door\s*No\.?|H\.?\s?No\.?|House\s*No\.?|Flat\s*No\.?|Plot\s*No\.?)\s*[\w/-]{1,10},?\s*)"
    r"(?:[A-Z0-9][\w.'-]*\s){0,6}?(?:Cross|Main|Road|Rd\.?|Street|St\.?|Nagar|Layout|Colony|Extension|Block|Sector|Lane|Marg|Halli|Pura|Puram|Village)\b"
    r"(?:[,\s]+[A-Z][\w.'-]*){0,4}(?:[,\s-]+\d{6})?", re.I)
PIN_RE = re.compile(r"(?<!\d)(?:PIN|Pin\s*code|Pincode)?\s*[:\-]?\s*\b[1-9]\d{2}\s?\d{3}\b(?!\d)")


def _norm(v: str) -> str:
    return " ".join(v.lower().replace(".", " ").split())


def _spans(text: str, ner: dict, custom_terms: list[str]) -> list[dict]:
    spans: list[dict] = []
    fallback = bool(ner.get("fallback"))
    for e in ner.get("entities", []):
        t = NER_MAP.get(e.get("label"))
        if not t:
            continue
        val = text[e["start"]:e["end"]]
        if len(val.strip()) < 3 or GENERIC.match(val.strip()) or val.strip().startswith("["):
            continue
        spans.append({"start": e["start"], "end": e["end"], "type": t, "text": val, "source": "ner_fallback" if fallback else "ner"})
    for f in pii.detect_pii(text):
        kind = f.kind if f.kind in TYPES else "PERSON"
        validated = kind == "AADHAAR"
        spans.append({"start": f.start, "end": f.end, "type": kind, "text": text[f.start:f.end], "source": "structured_validated" if validated else "structured"})
    for m in ADDRESS_RE.finditer(text):
        spans.append({"start": m.start(), "end": m.end(), "type": "ADDRESS", "text": m.group(0), "source": "address"})
    for term in custom_terms:
        term = term.strip()
        if len(term) < 2:
            continue
        for m in re.finditer(re.escape(term), text, re.I):
            spans.append({"start": m.start(), "end": m.end(), "type": "CUSTOM", "text": m.group(0), "source": "custom"})
    # resolve overlaps: prefer custom > structured > address > NER, then the longer span
    rank = {"custom": 0, "structured_validated": 1, "structured": 1, "address": 2, "ner": 3, "ner_fallback": 3}
    spans.sort(key=lambda s: (s["start"], rank[s["source"]], -(s["end"] - s["start"])))
    out: list[dict] = []
    for s in spans:
        if out and s["start"] < out[-1]["end"]:
            prev = out[-1]
            if rank[s["source"]] < rank[prev["source"]] or (rank[s["source"]] == rank[prev["source"]] and s["end"] - s["start"] > prev["end"] - prev["start"]):
                out[-1] = s
            continue
        out.append(s)
    return out


async def anonymize(page_texts: list[dict], mask_types: list[str] | None = None, custom_terms: list[str] | None = None,
                    keep_values: list[str] | None = None, extra_values: list[dict] | None = None, use_ner: bool = True) -> dict:
    """page_texts: [{page, text}] (original text). mask_types: entity types to mask (defaults from TYPES).
    keep_values: values the reviewer marked "do not mask"; extra_values: [{text, type}] the reviewer added."""
    mask = set(mask_types) if mask_types is not None else {k for k, (_, _, d) in TYPES.items() if d}
    keep = {_norm(v) for v in (keep_values or [])}
    customs = list(custom_terms or []) + [x["text"] for x in (extra_values or []) if x.get("text")]
    extra_type = {_norm(x["text"]): x.get("type", "CUSTOM") for x in (extra_values or []) if x.get("text")}
    placeholders: dict[tuple[str, str], str] = {}
    counters: dict[str, int] = {}
    entities: dict[tuple[str, str], dict] = {}
    pages_out, engine = [], "not run"

    def ph(etype: str, value: str) -> str:
        stem, numbered, _ = TYPES.get(etype, ("CONFIDENTIAL", True, True))
        key = (stem, _norm(value))
        if key not in placeholders:
            if numbered:
                counters[stem] = counters.get(stem, 0) + 1
                placeholders[key] = f"[{stem}_{counters[stem]}]"
            else:
                placeholders[key] = f"[{stem}]"
        return placeholders[key]

    for pt in page_texts:
        text = str(pt.get("text") or "")
        page = int(pt.get("page") or 1)
        ner = await extract_entities(text) if (use_ner and text.strip()) else {"entities": [], "fallback": False, "engine": "not run"}
        if use_ner and text.strip():
            engine = ner.get("engine", engine) + (" (rule fallback — person names may be missed)" if ner.get("fallback") else "")
        spans = _spans(text, ner, customs)
        buf, last = [], 0
        for s in spans:
            etype = extra_type.get(_norm(s["text"]), s["type"]) if s["source"] == "custom" else s["type"]
            key = (etype, _norm(s["text"]))
            masked = etype in mask and _norm(s["text"]) not in keep
            e = entities.setdefault(key, {"type": etype, "text": " ".join(s["text"].split()), "source": s["source"],
                                          "confidence": CONFIDENCE[s["source"]], "occurrences": [], "masked": masked})
            e["occurrences"].append({"page": page, "start": s["start"], "end": s["end"]})
            if masked:
                rep = ph(etype, s["text"])
                e["placeholder"] = rep
                buf.append(text[last:s["start"]])
                buf.append(rep)
                last = s["end"]
        buf.append(text[last:])
        pages_out.append({"page": page, "text": "".join(buf)})

    ents = sorted(entities.values(), key=lambda e: (e["type"], e["text"].lower()))
    masked = [e for e in ents if e["masked"]]
    # residual check: structured identifiers still present in the output would be a failure
    residual = [{"page": p["page"], "kind": f.kind, "text": p["text"][f.start:f.end]} for p in pages_out for f in pii.detect_pii(p["text"])]
    score = round(sum(e["confidence"] for e in masked) / len(masked), 3) if masked else None
    return {
        "pages": pages_out, "entities": ents,
        "summary": {"detected": len(ents), "masked": len(masked), "kept": len(ents) - len(masked),
                    "by_type": {t: sum(1 for e in masked if e["type"] == t) for t in sorted({e["type"] for e in masked})}},
        "masking_confidence": score, "residual_identifiers": residual, "ner_engine": engine,
        "types": {k: {"placeholder": v[0], "default_masked": v[2]} for k, v in TYPES.items()},
        "warning": "The confidence score reflects detector reliability only. Automated anonymisation can miss personal information "
                   "(unusual names, nicknames, relationships, descriptions that identify a person). A human must review before sharing.",
    }
