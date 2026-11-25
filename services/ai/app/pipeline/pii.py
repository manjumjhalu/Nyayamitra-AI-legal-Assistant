"""PII detection and masking for Indian legal documents.

Hard identifiers (Aadhaar, PAN, phone, e-mail, bank account, IFSC, passport, vehicle registration,
UPI IDs) are always masked in the indexed text. Person names can additionally be masked
(`mask_names=True`) using NER spans. That matters for victims of sexual offences, where
disclosing identity is prohibited (Sec. 228A IPC / Sec. 72 BNS; Sec. 23 POCSO).
The original text is kept separately under access control; only masked text goes into
vector indexes, LLM prompts and logs.
"""
from __future__ import annotations

import re
from dataclasses import dataclass


def _verhoeff_ok(num: str) -> bool:
    d = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
        [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
        [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
        [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
    ]
    p = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
        [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
        [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
    ]
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = d[c][p[i % 8][int(ch)]]
    return c == 0


@dataclass
class PiiSpan:
    kind: str
    start: int
    end: int
    value: str


# (kind, regex, validator) — order matters: longer / more specific first
_PATTERNS: list[tuple[str, re.Pattern, object]] = [
    ("EMAIL", re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), None),
    ("UPI", re.compile(r"\b[\w.-]{2,}@(?:ok\w+|ybl|paytm|upi|ibl|axl|apl)\b", re.I), None),
    (
        "AADHAAR",
        re.compile(r"(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)"),
        lambda v: _verhoeff_ok(re.sub(r"\D", "", v)),
    ),
    ("PAN", re.compile(r"\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b"), None),
    ("IFSC", re.compile(r"\b[A-Z]{4}0[A-Z0-9]{6}\b"), None),
    (
        "BANK_ACCOUNT",
        re.compile(r"(?i:(?:a/?c|account)\s*(?:no\.?|number)?\s*[:.\-]?\s*)(\d{9,18})"),
        None,
    ),
    ("PASSPORT", re.compile(r"(?i:passport\s*(?:no\.?|number)?\s*[:.\-]?\s*)([A-Z][0-9]{7})"), None),
    ("VEHICLE", re.compile(r"\b[A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{1,3}[\s-]?\d{4}\b"), None),
    ("PHONE", re.compile(r"(?<![\d/])(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\d/])"), None),
]

NAME_LABELS_DEFAULT = {"OTHER_PERSON", "WITNESS"}


def detect_pii(text: str) -> list[PiiSpan]:
    spans: list[PiiSpan] = []
    taken: list[tuple[int, int]] = []
    for kind, rx, validate in _PATTERNS:
        for m in rx.finditer(text):
            g = 1 if m.lastindex else 0
            s, e = m.span(g)
            if any(not (e <= a or s >= b) for a, b in taken):
                continue
            val = m.group(g)
            if validate and not validate(val):
                continue
            taken.append((s, e))
            spans.append(PiiSpan(kind, s, e, val))
    return sorted(spans, key=lambda x: x.start)


def mask_text(
    text: str,
    entities: list[dict] | None = None,
    mask_names: bool = False,
    name_labels: set[str] | None = None,
) -> tuple[str, list[dict]]:
    """Returns (masked_text, findings). Findings never contain the raw value, only kind + offsets
    + a short redacted preview, so they are safe to store in MongoDB and logs."""
    spans = detect_pii(text)
    if mask_names and entities:
        labels = name_labels or NAME_LABELS_DEFAULT
        for ent in entities:
            if ent.get("label") in labels:
                s, e = ent["start"], ent["end"]
                if not any(not (e <= p.start or s >= p.end) for p in spans):
                    spans.append(PiiSpan("PERSON", s, e, text[s:e]))
        spans.sort(key=lambda x: x.start)
    out, last, findings = [], 0, []
    for sp in spans:
        out.append(text[last : sp.start])
        out.append(f"[{sp.kind}]")
        last = sp.end
        v = sp.value
        preview = (v[:1] + "*" * max(0, len(v) - 3) + v[-2:]) if len(v) > 4 else "****"
        findings.append({"kind": sp.kind, "start": sp.start, "end": sp.end, "preview": preview})
    out.append(text[last:])
    return "".join(out), findings
