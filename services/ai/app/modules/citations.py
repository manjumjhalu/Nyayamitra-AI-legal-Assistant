"""Citation extraction and evidence-based treatment detection for Indian judgments.

Extraction is rule-based (literal spans only): reporter citations (SCC, AIR, INSC, SCR, Cri LJ, Kar LJ,
SCC OnLine) with the case name preceding them, and "X v. Y" case names outside the cause title.

Treatment is read ONLY from the sentence in which the citing judgment mentions the case:
  - an explicit word ("overruled", "distinguished", "followed", "relied upon", ...) gives that
    treatment, together with the quoted sentence as evidence;
  - reliance by counsel ("learned counsel relied on ...") is reported as cited_by_counsel, not as the
    court following it;
  - otherwise the treatment is "referred" (mention only).
Negative treatments (overruled / reversed / modified) are always flagged for manual review. Nothing is
inferred from disagreement or tone."""
from __future__ import annotations

import re
from functools import lru_cache

from ..pipeline import legal_refs
from ..pipeline.ner_client import _COURT_RE, _DATE_RE
from ..rag.analysis import _parse_date

REPORTER_COURT = [
    (re.compile(r"\bSCC\b(?!\s*OnLine)|\bINSC\b|S\.?\s?C\.?\s?R|\bAIR\s*\d{4}\s*SC\b"), "Supreme Court of India"),
    (re.compile(r"SCC\s*OnLine\s*SC\b", re.I), "Supreme Court of India"),
    (re.compile(r"SCC\s*OnLine\s*Kar|AIR\s*\d{4}\s*Kar|ILR\s*\d{4}\s*KAR|Kar\.?\s?L\.?J", re.I), "Karnataka High Court"),
    (re.compile(r"SCC\s*OnLine\s*Del|AIR\s*\d{4}\s*Del", re.I), "Delhi High Court"),
    (re.compile(r"SCC\s*OnLine\s*Bom|AIR\s*\d{4}\s*Bom", re.I), "Bombay High Court"),
    (re.compile(r"SCC\s*OnLine\s*Mad|AIR\s*\d{4}\s*Mad", re.I), "Madras High Court"),
    (re.compile(r"SCC\s*OnLine\s*Cal|AIR\s*\d{4}\s*Cal", re.I), "Calcutta High Court"),
    (re.compile(r"SCC\s*OnLine\s*All|AIR\s*\d{4}\s*All", re.I), "Allahabad High Court"),
    (re.compile(r"SCC\s*OnLine\s*Ker|AIR\s*\d{4}\s*Ker", re.I), "Kerala High Court"),
]

TREATMENTS: list[tuple[str, re.Pattern]] = [
    ("overruled", re.compile(r"\b(?:is|was|stands|been|are|were)?\s*overrul(?:ed|ing)\b|no longer (?:good|holds good) law", re.I)),
    ("reversed", re.compile(r"\breversed\b", re.I)),
    ("modified", re.compile(r"\bmodified\b", re.I)),
    ("distinguished", re.compile(r"\bdistinguish(?:ed|able|ing)\b|\bnot applicable to the facts\b|\bhas no application\b", re.I)),
    ("followed", re.compile(r"\bfollow(?:ed|ing)\b|\brel(?:ied|y|ying) (?:up)?on\b|\bapplied\b|\bplaced reliance\b|\bin terms of\b|\bsquarely applies\b", re.I)),
    ("referred", re.compile(r"\breferred to\b|\bsee\b|\bcf\.|\bobserved in\b|\bheld in\b", re.I)),
]
COUNSEL = re.compile(r"\b(?:learned\s+)?(?:counsel|advocate|senior counsel|A\.?P\.?P|public prosecutor|amicus)\b|\bsubmitted\b|\bcontended\b|\burged\b|\bargued\b", re.I)
NEGATIVE = {"overruled", "reversed", "modified"}
_SENT_BOUND = re.compile(r"(?<=[.;?!])\s+(?=[A-Z(\"'0-9])")


_ABBR = {"v", "vs", "no", "nos", "govt", "ltd", "anr", "ors", "mr", "mrs", "ms", "dr", "sec", "secs", "s", "ss", "i.e", "e.g",
         "viz", "cf", "p", "pp", "para", "paras", "art", "hon'ble", "st", "co", "corpn", "u.p", "m.p", "a.p", "h.p", "j", "jj", "cri", "crl", "etc", "smt", "sri", "shri"}
_BOUNDARY = re.compile(r"[.;?!](?=\s+[A-Z(\"'0-9])|\n\s*\n")


@lru_cache(maxsize=64)
def _boundaries(text: str) -> list[int]:
    out = []
    for m in _BOUNDARY.finditer(text):
        if m.group(0).startswith("."):
            word = re.search(r"([A-Za-z.']+)$", text[max(0, m.start() - 12) : m.start()])
            w = (word.group(1).lower().strip(".") if word else "")
            if w in _ABBR or (len(w) == 1 and w.isalpha()) or re.fullmatch(r"(?:[a-z]\.)+[a-z]", w or "-"):
                continue
        out.append(m.end())
    return out


def _sentence(text: str, start: int, end: int) -> str:
    bs = _boundaries(text)
    a = max([b for b in bs if b <= start], default=0)
    b = min([b for b in bs if b >= end], default=len(text))
    return " ".join(text[a:b].split())[:700]


def treatment_from_sentence(sentence: str) -> dict:
    for t, rx in TREATMENTS:
        m = rx.search(sentence)
        if m:
            if t == "followed" and COUNSEL.search(sentence):
                return {"treatment": "cited_by_counsel", "basis": f"reliance by counsel ('{m.group(0)}' in a submission)",
                        "explicit": True, "needs_review": True}
            return {"treatment": t, "basis": f"explicit phrase '{m.group(0).strip()}'", "explicit": True, "needs_review": t in NEGATIVE}
    if COUNSEL.search(sentence):
        return {"treatment": "cited_by_counsel", "basis": "mentioned in a submission", "explicit": False, "needs_review": False}
    return {"treatment": "referred", "basis": "mention only (no treatment phrase in the sentence)", "explicit": False, "needs_review": False}


def court_from_citation(cite: str) -> str | None:
    for rx, court in REPORTER_COURT:
        if rx.search(cite):
            return court
    return None


def _year(cite: str) -> int | None:
    m = re.search(r"(?:\(|\[|\b)(1[89]\d{2}|20\d{2})(?:\)|\]|\b)", cite)
    return int(m.group(1)) if m else None


_COURT_CAPS = re.compile(r"\bIN THE\s+((?:SUPREME COURT OF INDIA|HIGH COURT OF [A-Z][A-Z .&]{2,60}?(?:\s+AT\s+[A-Z]+)?|COURT OF THE [A-Z][A-Z .,]{3,80}?))\s*(?:\n|$|,)", re.I)
_JUDG_DATE = re.compile(r"(?:date of (?:the )?(?:judgment|order|decision)|pronounced on|decided on|dated)\s*[:\-]?\s*", re.I)


def extract(page_texts: list[dict]) -> dict:
    found: dict[str, dict] = {}
    names_seen: set[str] = set()
    for pt in page_texts:
        page, text = int(pt.get("page") or 0), str(pt.get("text") or "")
        for reporter, rx in legal_refs.CITATION_PATTERNS:
            for m in rx.finditer(text):
                cite = " ".join(m.group(0).split())
                window = text[max(0, m.start() - 200) : m.start()]
                seg = legal_refs._SEGMENT_SPLIT.split(window)[-1]
                n = legal_refs._CASE_NAME_AT_END.search(seg)
                name = " ".join(f"{n.group(1).strip()} v. {n.group(2).strip()}".split()) if n else None
                sent = _sentence(text, m.start(), m.end())
                key = cite.lower()
                if key in found:
                    found[key]["occurrences"].append({"page": page, "sentence": sent, **treatment_from_sentence(sent)})
                    if name and not found[key]["case_name"]:
                        found[key]["case_name"] = name
                    continue
                if name:
                    names_seen.add(name.lower())
                found[key] = {"citation": cite, "reporter": reporter, "case_name": name, "year": _year(cite),
                              "court": court_from_citation(cite), "court_basis": "reporter abbreviation" if court_from_citation(cite) else None,
                              "occurrences": [{"page": page, "sentence": sent, **treatment_from_sentence(sent)}]}
        # case names without a reporter citation (skip the cause title at the top of page 1)
        for m in legal_refs.CASE_NAME_RE.finditer(text):
            if page == 1 and m.start() < 1500:
                continue
            name = " ".join(f"{m.group(1).strip()} v. {m.group(2).strip()}".split())
            if name.lower() in names_seen or len(name) < 8 or len(name) > 160:
                continue
            tail = text[m.end() : m.end() + 80]
            if not re.search(r"\(\s*(?:19|20)\d{2}\s*\)|\[\s*(?:19|20)\d{2}\s*\]|supra|\bAIR\b|\bSCC\b", tail, re.I):
                continue  # require a year or reporter nearby: plain "X v. Y" strings are too often party names
            key = "name:" + name.lower()
            sent = _sentence(text, m.start(), m.end())
            if key in found:
                found[key]["occurrences"].append({"page": page, "sentence": sent, **treatment_from_sentence(sent)})
                continue
            found[key] = {"citation": None, "reporter": None, "case_name": name, "year": _year(tail), "court": None, "court_basis": None,
                          "occurrences": [{"page": page, "sentence": sent, **treatment_from_sentence(sent)}]}

    cites = []
    order = ["overruled", "reversed", "modified", "distinguished", "followed", "cited_by_counsel", "referred"]
    for c in found.values():
        occ = c["occurrences"]
        best = min(occ, key=lambda o: order.index(o["treatment"]))
        c["treatment"] = {k: best[k] for k in ("treatment", "basis", "explicit", "needs_review")} | {"page": best["page"], "sentence": best["sentence"]}
        c["occurrences"] = occ[:10]
        c["count"] = len(occ)
        cites.append(c)

    first = page_texts[0]["text"] if page_texts else ""
    full = "\n\n".join(str(p.get("text") or "") for p in page_texts)
    court = (m.group(0) if (m := _COURT_RE.search(first)) else None)
    if not court:  # cause titles are often in capitals: "IN THE SUPREME COURT OF INDIA", "IN THE HIGH COURT OF KARNATAKA AT BENGALURU"
        m = _COURT_CAPS.search(first[:1500])
        court = " ".join(m.group(1).split()).title().replace(" Of ", " of ").replace(" At ", " at ") if m else None
    jdate = None
    for m in _JUDG_DATE.finditer(full):
        d = _DATE_RE.match(full, m.end())
        if d and (pd := _parse_date(d.group(0))):
            jdate = {"date": pd.date().isoformat(), "raw": d.group(0)}
            break
    return {
        "citations": cites,
        "judgment": {"court": court, "court_basis": "first court name on page 1" if court else None, "date": jdate,
                     "case_numbers": legal_refs.extract_case_numbers(full)[:10]},
        "statutes": legal_refs.summarize_sections(legal_refs.extract_sections(full))[:60],
        "method": "rule-based extraction; treatment from explicit phrases in the citing sentence",
    }
