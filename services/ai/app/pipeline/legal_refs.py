"""Statute / section extraction and case-citation extraction for Indian legal text.

Handles common drafting styles found in FIRs, charge sheets and judgments, e.g.
  "u/s 302, 307 r/w 34 IPC", "Sections 498-A and 304-B of the Indian Penal Code, 1860",
  "Section 438 of Cr.P.C.", "Section 103(1) of the Bharatiya Nyaya Sanhita, 2023",
  "Article 21 of the Constitution", "(2014) 8 SCC 273", "AIR 1978 SC 597", "2024 INSC 123".
Everything returned is a literal span from the input text — nothing is inferred.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass

# canonical code -> (display name, alias regex)
STATUTES: dict[str, tuple[str, str]] = {
    "IPC": ("Indian Penal Code, 1860", r"I\.?\s?P\.?\s?C\.?|Indian\s+Penal\s+Code(?:,?\s*1860)?|Penal\s+Code"),
    "BNS": ("Bharatiya Nyaya Sanhita, 2023", r"B\.?\s?N\.?\s?S\.?(?!S)|Bharatiya\s+Nyaya\s+Sanhita(?:,?\s*2023)?"),
    "CrPC": (
        "Code of Criminal Procedure, 1973",
        r"Cr\.?\s?P\.?\s?C\.?|Code\s+of\s+Criminal\s+Procedure(?:,?\s*1973)?|Criminal\s+Procedure\s+Code",
    ),
    "BNSS": (
        "Bharatiya Nagarik Suraksha Sanhita, 2023",
        r"B\.?\s?N\.?\s?S\.?\s?S\.?|Bharatiya\s+Nagarik\s+Suraksha\s+Sanhita(?:,?\s*2023)?",
    ),
    "IEA": ("Indian Evidence Act, 1872", r"(?:Indian\s+)?Evidence\s+Act(?:,?\s*1872)?|I\.?E\.?A\.?"),
    "BSA": ("Bharatiya Sakshya Adhiniyam, 2023", r"Bharatiya\s+Sakshya\s+Adhiniyam(?:,?\s*2023)?|B\.?S\.?A\.?"),
    "CPC": ("Code of Civil Procedure, 1908", r"C\.?\s?P\.?\s?C\.?|Code\s+of\s+Civil\s+Procedure(?:,?\s*1908)?"),
    "NDPS": (
        "Narcotic Drugs and Psychotropic Substances Act, 1985",
        r"N\.?D\.?P\.?S\.?(?:\s+Act)?|Narcotic\s+Drugs\s+and\s+Psychotropic\s+Substances\s+Act(?:,?\s*1985)?",
    ),
    "POCSO": (
        "Protection of Children from Sexual Offences Act, 2012",
        r"POCSO(?:\s+Act)?|Protection\s+of\s+Children\s+from\s+Sexual\s+Offences\s+Act(?:,?\s*2012)?",
    ),
    "NI": ("Negotiable Instruments Act, 1881", r"N\.?\s?I\.?\s+Act|Negotiable\s+Instruments\s+Act(?:,?\s*1881)?"),
    "SCST": (
        "Scheduled Castes and Scheduled Tribes (Prevention of Atrocities) Act, 1989",
        r"S\.?C\.?\s*/?\s*S\.?T\.?\s*\(?P(?:\.|revention)?\s*(?:of\s*)?A(?:\.|trocities)?\)?\s*Act|SC/ST\s+Act|Scheduled\s+Castes\s+and\s+(?:the\s+)?Scheduled\s+Tribes\s+\(Prevention\s+of\s+Atrocities\)\s+Act(?:,?\s*1989)?",
    ),
    "DPA": ("Dowry Prohibition Act, 1961", r"(?:D\.?P\.?\s+Act)|Dowry\s+Prohibition\s+Act(?:,?\s*1961)?"),
    "ARMS": ("Arms Act, 1959", r"Arms\s+Act(?:,?\s*1959)?"),
    "ITA": ("Information Technology Act, 2000", r"I\.?T\.?\s+Act|Information\s+Technology\s+Act(?:,?\s*2000)?"),
    "MVA": ("Motor Vehicles Act, 1988", r"M\.?V\.?\s+Act|Motor\s+Vehicles\s+Act(?:,?\s*1988)?"),
    "PCA": ("Prevention of Corruption Act, 1988", r"P\.?C\.?\s+Act|Prevention\s+of\s+Corruption\s+Act(?:,?\s*1988)?"),
    "DV": (
        "Protection of Women from Domestic Violence Act, 2005",
        r"D\.?V\.?\s+Act|Protection\s+of\s+Women\s+from\s+Domestic\s+Violence\s+Act(?:,?\s*2005)?",
    ),
    "KPA": ("Karnataka Police Act, 1963", r"Karnataka\s+Police\s+Act(?:,?\s*1963)?|K\.?P\.?\s+Act"),
}

_SEC_TOKEN = r"\d{1,4}(?:\s?-?\s?(?-i:[A-Z]{1,2})(?![A-Za-z]))?(?:\s?\(\s?[0-9a-zA-Z]{1,4}\s?\))*"
_SEC_LIST = rf"{_SEC_TOKEN}(?:\s*(?:,|/|&|and|r/w|read\s+with|r\.w\.|to)\s*(?:(?:Sections?|Secs?\.?|S\.)\s*)?{_SEC_TOKEN})*"
_SEC_PREFIX = r"(?:Sections?|Secs?\.?|Ss\.|S\.|u/s\.?|U/S\.?|u/ss\.?|under\s+sections?)"
_STATUTE_ALT = "|".join(f"(?P<{code}>{rx})" for code, (_, rx) in STATUTES.items())

SECTION_RE = re.compile(
    rf"{_SEC_PREFIX}\s*(?P<secs>{_SEC_LIST})\s*(?:of\s+(?:the\s+)?)?(?:{_STATUTE_ALT})",
    re.IGNORECASE,
)
# "302 IPC" style without prefix (common in FIR tables)
BARE_RE = re.compile(
    rf"\b(?P<secs>\d{{2,3}}(?:\s?-?[A-Z](?![A-Za-z]))?(?:\s*(?:,|/|&)\s*\d{{2,3}}(?:\s?-?[A-Z](?![A-Za-z]))?)*)\s+(?:{_STATUTE_ALT})\b"
)
ARTICLE_RE = re.compile(
    r"\bArt(?:icle|s?\.)s?\s*(?P<arts>\d{1,3}[A-Z]?(?:\s?\(\s?\d+\s?\))?(?:\s*(?:,|and|&)\s*\d{1,3}[A-Z]?(?:\s?\(\s?\d+\s?\))?)*)\s+of\s+the\s+Constitution",
    re.IGNORECASE,
)
_TOKEN_RE = re.compile(_SEC_TOKEN)

CITATION_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("SCC", re.compile(r"\(\d{4}\)\s*\d{1,3}\s*SCC\s*(?:\(Cri\)\s*)?\d{1,4}")),
    ("SCC OnLine", re.compile(r"\d{4}\s*SCC\s*OnLine\s*[A-Za-z]{2,5}\s*\d{1,6}")),
    ("AIR", re.compile(r"AIR\s*\d{4}\s*(?:SC|[A-Z][A-Za-z]{1,10})\s*\d{1,5}")),
    ("INSC", re.compile(r"\d{4}\s*INSC\s*\d{1,5}")),
    ("SCR", re.compile(r"\[\d{4}\]\s*\d{1,3}\s*S\.?\s?C\.?\s?R\.?\s*\d{1,5}")),
    ("CriLJ", re.compile(r"\d{4}\s*Cri\.?\s?L\.?\s?J\.?\s*\d{1,5}")),
    ("KarLJ", re.compile(r"(?:ILR\s*\d{4}\s*KAR\s*\d{1,5})|(?:\d{4}\s*\(\d\)\s*Kar\.?\s?L\.?J\.?\s*\d{1,5})", re.I)),
]
CASE_NAME_RE = re.compile(
    r"\b((?:[A-Z][A-Za-z.&'\-]+\s){1,6}?)(?:v\.|vs\.?|versus|V/s\.?)\s+((?:State|Union|[A-Z][A-Za-z.&'\-]+)(?:\s(?:of\s)?[A-Z][A-Za-z.&'\-]+){0,6})"
)
_SEGMENT_SPLIT = re.compile(r"(?<!\bv)(?<!\bvs)(?<!\bNo)(?<!\bAnr)(?<!\bOrs)[.;:]\s+|\b[Ss]ee\b|\b[Ii]n\b|\band\b(?=\s+[A-Z][a-z]+\s+(?:v\.|vs))")
_CASE_NAME_AT_END = re.compile(CASE_NAME_RE.pattern + r"\s*[,(\[]?\s*$")
CASE_NO_RE = re.compile(
    r"\b(?:Crl\.?\s?A|Crl\.?\s?P|Crl\.?\s?R\.?P|W\.?P|W\.?P\.?\(C\)|SLP\s?\((?:Crl|C)\)|Criminal\s+Appeal|Civil\s+Appeal|Writ\s+Petition|Criminal\s+Petition|Bail\s+Application|C\.?C|S\.?C|O\.?S|R\.?F\.?A|M\.?F\.?A)\.?\s*(?:No\.?|Nos\.?)\s*\d{1,6}(?:\s*(?:/|of)\s*\d{4})",
    re.IGNORECASE,
)
FIR_NO_RE = re.compile(r"\b(?:FIR|Crime)\s*(?:No\.?|Number)\s*[:\-]?\s*(\d{1,5}\s*/\s*\d{2,4})", re.IGNORECASE)


@dataclass
class SectionRef:
    statute: str
    statute_name: str
    section: str
    raw: str
    start: int
    end: int

    def key(self) -> str:
        return f"{self.statute} {self.section}"


def normalize_section(tok: str) -> str:
    t = re.sub(r"\s+", "", tok).replace("-", "")
    return t.upper() if re.fullmatch(r"\d+[a-zA-Z]{1,2}", t) else re.sub(r"^(\d+)([a-z]{1,2})", lambda m: m.group(1) + m.group(2).upper(), t)


def _statute_from_match(m: re.Match) -> str | None:
    for code in STATUTES:
        if m.groupdict().get(code):
            return code
    return None


def _split_secs(secs: str) -> list[str]:
    out = []
    for t in _TOKEN_RE.findall(secs):
        n = normalize_section(t)
        if n and n not in out:
            out.append(n)
    return out


def extract_sections(text: str) -> list[SectionRef]:
    refs: list[SectionRef] = []
    seen_spans: list[tuple[int, int]] = []
    for rx in (SECTION_RE, BARE_RE):
        for m in rx.finditer(text):
            if any(a <= m.start() < b for a, b in seen_spans):
                continue
            code = _statute_from_match(m)
            if not code:
                continue
            seen_spans.append((m.start(), m.end()))
            for sec in _split_secs(m.group("secs")):
                refs.append(SectionRef(code, STATUTES[code][0], sec, m.group(0), m.start(), m.end()))
    for m in ARTICLE_RE.finditer(text):
        for art in _split_secs(m.group("arts")):
            refs.append(SectionRef("CONST", "Constitution of India", f"Art. {art}", m.group(0), m.start(), m.end()))
    return refs


def summarize_sections(refs: list[SectionRef]) -> list[dict]:
    agg: dict[str, dict] = {}
    for r in refs:
        k = r.key()
        if k not in agg:
            agg[k] = {"statute": r.statute, "statute_name": r.statute_name, "section": r.section, "count": 0, "examples": []}
        agg[k]["count"] += 1
        if len(agg[k]["examples"]) < 2 and r.raw not in agg[k]["examples"]:
            agg[k]["examples"].append(r.raw)
    return sorted(agg.values(), key=lambda d: -d["count"])


def extract_citations(text: str) -> list[dict]:
    found: dict[str, dict] = {}
    for reporter, rx in CITATION_PATTERNS:
        for m in rx.finditer(text):
            cite = " ".join(m.group(0).split())
            if cite in found:
                found[cite]["count"] += 1
                continue
            # look back up to 160 chars for a "X v. Y" case name on the same logical line
            window = text[max(0, m.start() - 160) : m.start()]
            segment = _SEGMENT_SPLIT.split(window)[-1]
            n = _CASE_NAME_AT_END.search(segment)
            case_name = " ".join(f"{n.group(1).strip()} v. {n.group(2).strip()}".split()) if n else None
            found[cite] = {"citation": cite, "reporter": reporter, "case_name": case_name, "count": 1, "offset": m.start()}
    return sorted(found.values(), key=lambda d: d["offset"])


def extract_case_numbers(text: str) -> list[str]:
    out: list[str] = []
    for m in CASE_NO_RE.finditer(text):
        v = " ".join(m.group(0).split())
        if v not in out:
            out.append(v)
    for m in FIR_NO_RE.finditer(text):
        v = "FIR No. " + re.sub(r"\s+", "", m.group(1))
        if v not in out:
            out.append(v)
    return out


def refs_to_dicts(refs: list[SectionRef]) -> list[dict]:
    return [asdict(r) for r in refs]
