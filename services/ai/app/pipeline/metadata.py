"""Suggested catalogue metadata (court, year, case title) for repository approval.

Suggestions are pre-fills for an administrator, never applied automatically, and each carries the
evidence it was derived from so the reviewer can judge it.
"""
from __future__ import annotations

import re

from . import legal_refs

_COURT_HINT = re.compile(
    r"\bIN\s+THE\s+((?:SUPREME\s+COURT\s+OF\s+INDIA)|(?:HIGH\s+COURT\s+OF\s+[A-Z][A-Za-z .&]+?)|(?:COURT\s+OF\s+THE\s+[A-Z][A-Za-z .,]+?))(?:\s+AT\s+([A-Z][A-Za-z]+))?\s*(?:\n|$|,)",
    re.IGNORECASE,
)
_JUDGMENT_DATE = re.compile(
    r"(?:Dated\s+this|DATED|DATE\s+OF\s+(?:JUDGMENT|ORDER|DECISION)|PRONOUNCED\s+ON|DECIDED\s+ON)\s*[:\-]?\s*"
    r"(\d{1,2}(?:st|nd|rd|th)?(?:\s+day\s+of)?[\s./-]+(?:\d{1,2}|[A-Za-z]{3,9})[\s.,/-]+(\d{4}))",
    re.IGNORECASE,
)
_YEAR_IN_CASE_NO = re.compile(r"(?:of|/)\s*((?:19|20)\d{2})\b")
_ANY_YEAR = re.compile(r"\b((?:19|20)\d{2})\b")


def _title_case(s: str) -> str:
    small = {"of", "and", "at", "the", "for", "in"}
    words = " ".join(s.split()).split(" ")
    return " ".join(w.lower() if i and w.lower() in small else w.capitalize() for i, w in enumerate(words))


def suggest_court(text: str, grouped: dict) -> dict | None:
    head = text[:3000]
    m = _COURT_HINT.search(head)
    if m:
        # use the whole heading line so suffixes like ", Mysuru" or "AT BENGALURU" are kept
        line_start = head.rfind("\n", 0, m.start()) + 1
        line_end = head.find("\n", m.start())
        line = head[line_start: line_end if line_end != -1 else len(head)]
        court = re.sub(r"^\s*IN\s+THE\s+", "", line, flags=re.IGNORECASE).strip(" ,.:")
        court = re.sub(r"\s+AT\s+", " at ", _title_case(court))
        return {"value": court, "basis": f"heading: “{' '.join(line.split())[:80]}”"}
    courts = grouped.get("COURT") or []
    if courts:
        c = max(courts[:5], key=lambda e: e["count"])
        return {"value": _title_case(c["text"]), "basis": f"most frequent COURT entity near the start ({c['count']}×)"}
    return None


def suggest_year(text: str, case_numbers: list[str]) -> dict | None:
    m = None
    for m in _JUDGMENT_DATE.finditer(text):
        pass  # the last explicit judgment/order date is usually the decision date
    if m:
        y = int(m.group(2))
        if 1900 <= y <= 2100:
            return {"value": y, "basis": f"decision date: “{' '.join(m.group(0).split())[:60]}”"}
    for cn in case_numbers:
        ym = _YEAR_IN_CASE_NO.search(cn)
        if ym:
            return {"value": int(ym.group(1)), "basis": f"year of case number “{cn}” (filing year; decision may be later)"}
    years = [int(y) for y in _ANY_YEAR.findall(text[:4000]) if 1950 <= int(y) <= 2100]
    if years:
        return {"value": max(years), "basis": "latest year mentioned on the first pages (weak evidence)"}
    return None


def suggest_title(text: str, grouped: dict, case_numbers: list[str]) -> dict | None:
    # Only the caption counts: a "X v. Y" deeper in the text, or one followed by a reporter citation,
    # is a cited precedent (e.g. "Gian Singh v. State of Punjab, (2012) 10 SCC 303"), not this case.
    head = text[:700]
    para1 = re.search(r"\n\s*1\.\s", head)
    if para1:
        head = head[: para1.start()]
    m = None
    for cand in legal_refs.CASE_NAME_RE.finditer(head):
        tail = text[cand.end(): cand.end() + 80]
        if not any(rx.search(tail) for _, rx in legal_refs.CITATION_PATTERNS):
            m = cand
            break
    if m:
        name = " ".join(f"{m.group(1).strip()} v. {m.group(2).strip()}".split())
        name = re.sub(r"^(?:Between|In\s+the\s+matter\s+of|In\s+Re|And|In)\s+", "", name, flags=re.IGNORECASE)
        if 8 <= len(name) <= 140:
            return {"value": name, "basis": "case name on the first page"}
    pet, resp = grouped.get("PETITIONER") or [], grouped.get("RESPONDENT") or []
    if pet and resp:
        return {"value": f"{_title_case(pet[0]['text'])} v. {_title_case(resp[0]['text'])}", "basis": "PETITIONER / RESPONDENT entities"}
    if case_numbers:
        return {"value": case_numbers[0], "basis": "first case number"}
    return None


def suggest(text: str, grouped: dict, case_numbers: list[str]) -> dict:
    return {
        "court": suggest_court(text, grouped),
        "year": suggest_year(text, case_numbers),
        "title": suggest_title(text, grouped, case_numbers),
    }
