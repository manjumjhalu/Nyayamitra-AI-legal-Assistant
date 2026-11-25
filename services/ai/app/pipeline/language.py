"""Script-based language detection for English / Kannada legal text.

Unicode script ratios are more reliable than n-gram detectors for short, OCR-noisy, code-mixed
Indian legal text. Kannada block: U+0C80–U+0CFF. Devanagari (Hindi): U+0900–U+097F.
"""
from __future__ import annotations


def script_ratios(text: str) -> dict[str, float]:
    counts = {"kannada": 0, "devanagari": 0, "latin": 0}
    total = 0
    for ch in text:
        o = ord(ch)
        if 0x0C80 <= o <= 0x0CFF:
            counts["kannada"] += 1
        elif 0x0900 <= o <= 0x097F:
            counts["devanagari"] += 1
        elif ch.isascii() and ch.isalpha():
            counts["latin"] += 1
        else:
            continue
        total += 1
    if total == 0:
        return {k: 0.0 for k in counts}
    return {k: v / total for k, v in counts.items()}


def detect_language(text: str) -> str:
    """Returns 'en', 'kn', 'hi', 'mixed' or 'unknown'."""
    r = script_ratios(text)
    if sum(r.values()) == 0:
        return "unknown"
    top = max(r, key=r.get)
    if r[top] < 0.75:
        return "mixed"
    return {"latin": "en", "kannada": "kn", "devanagari": "hi"}[top]
