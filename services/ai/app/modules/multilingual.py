"""Multilingual legal research (English, Kannada, Hindi).

The retrieval model (InLegal-SBERT) is English-only, so non-English queries are translated to English for
retrieval and the translation is SHOWN to the user (never silent). Legal references are protected: section and
article numbers, statute abbreviations and case numbers must survive translation unchanged, otherwise the
translation is flagged. Legal terms are kept in English in brackets where a translation could change meaning.
Summaries in Kannada/Hindi are produced from the source text with the English summary alongside, both citing pages.
"""
from __future__ import annotations

import os
import re

from ..config import get_settings
from ..pipeline import legal_refs
from ..rag.llm import get_llm
from .common import llm_json

LANGS = {"en": "English", "kn": "Kannada", "hi": "Hindi"}
_KN = re.compile(r"[ಀ-೿]")
_HI = re.compile(r"[ऀ-ॿ]")
_REF = re.compile(r"\b\d{1,4}(?:\s?\(\s?[0-9a-z]{1,3}\s?\))*[A-Z]?\b")


def detect(text: str) -> dict:
    kn, hi = len(_KN.findall(text)), len(_HI.findall(text))
    letters = max(1, sum(ch.isalpha() for ch in text))
    if kn / letters > 0.2:
        return {"language": "kn", "basis": "Kannada script"}
    if hi / letters > 0.2:
        return {"language": "hi", "basis": "Devanagari script (Hindi assumed)"}
    return {"language": "en", "basis": "Latin script"}


def _model() -> str:
    # qwen3.5 is the installed model with the broadest Indian-language coverage; configurable
    return os.environ.get("MULTILINGUAL_MODEL", get_settings().llm_fallback_model)


def _protected(text: str) -> set[str]:
    refs = {m.group(0).replace(" ", "") for m in _REF.finditer(text)}
    refs |= {r.statute for r in legal_refs.extract_sections(text)}
    return refs


TRANSLATE_SYSTEM = """You translate Indian legal search queries into English for a legal search engine.
Rules: keep every number, section/article number, statute abbreviation (IPC, BNS, CrPC, BNSS, IEA, BSA) and case number EXACTLY as written.
Use the standard English legal term (e.g. anticipatory bail, quashing, cognisable offence). Do not add facts or explanations.
Respond with JSON: {"english": "...", "legal_terms": [{"source": "term in the original language", "english": "legal term"}]}"""


async def translate_query(text: str) -> dict:
    lang = detect(text)
    if lang["language"] == "en":
        return {"language": "en", "basis": lang["basis"], "english": text, "translated": False, "warnings": []}
    data, meta = await llm_json(TRANSLATE_SYSTEM, f"Query ({LANGS[lang['language']]}): {text}", max_tokens=300, model=_model())
    english = str((data or {}).get("english") or "").strip() if isinstance(data, dict) else ""
    warnings = []
    if not english:
        return {"language": lang["language"], "basis": lang["basis"], "english": None, "translated": False,
                "warnings": [f"translation failed: {meta.get('error', 'no output')}"], "llm": meta}
    missing = sorted(_protected(text) - _protected(english))
    if missing:
        warnings.append(f"legal references not preserved in translation: {', '.join(missing)} — edit the English query before relying on results")
    return {"language": lang["language"], "basis": lang["basis"], "english": english, "translated": True,
            "legal_terms": (data or {}).get("legal_terms", []) if isinstance(data, dict) else [], "warnings": warnings,
            "llm": {k: v for k, v in meta.items() if k != "text"}}


SUMMARY_SYSTEM = """You summarise an Indian legal document for an advocate. Use ONLY the provided text, tagged by page like <<p.3>>.
Keep case names, section numbers, statute names and court names exactly as in the source. Do not add facts.
Answer in EXACTLY this format, with these three headings and nothing before or after:
### {lang_upper}
(5-8 short points written in {lang}; after each legal term in {lang} give the original English term in brackets; end each point with the page like (p.3))
### ENGLISH
(the same points in English, each ending with its page)
### PAGES
(comma-separated page numbers you cited)"""


def _sections(text: str, lang_upper: str) -> dict:
    out, cur = {}, None
    for line in text.splitlines():
        m = re.match(r"^\s*#{2,4}\s*([A-Z]+)\s*$", line.strip())
        if m:
            cur = m.group(1)
            out[cur] = []
            continue
        if cur:
            out[cur].append(line)
    get = lambda k: "\n".join(out.get(k, [])).strip()  # noqa: E731
    pages = [int(p) for p in re.findall(r"\d+", get("PAGES"))]
    return {"summary": get(lang_upper), "english": get("ENGLISH"), "pages_cited": pages}


async def summarize(page_texts: list[dict], language: str, title: str = "", budget_chars: int = 9000) -> dict:
    if language not in LANGS:
        raise ValueError("language must be en, kn or hi")
    parts, used = [], 0
    for pt in page_texts:
        t = " ".join(str(pt.get("text") or "").split())
        if not t:
            continue
        chunk = t[: max(400, (budget_chars - used))]
        parts.append(f"<<p.{pt.get('page')}>> {chunk}")
        used += len(chunk)
        if used >= budget_chars:
            break
    if not parts:
        raise ValueError("document has no text")
    lang_upper = LANGS[language].upper()
    try:
        out = await get_llm(_model()).chat([{"role": "system", "content": SUMMARY_SYSTEM.format(lang=LANGS[language], lang_upper=lang_upper)},
                                            {"role": "user", "content": f"Document: {title}\n\n" + "\n\n".join(parts)}], max_tokens=1400, temperature=0.1)
    except Exception as exc:
        return {"language": language, "summary": None, "english": None, "warnings": [f"summary failed: {type(exc).__name__}: {exc}"[:300]]}
    meta = {k: v for k, v in out.items() if k != "text"}
    data = _sections(out["text"], lang_upper)
    if not data["summary"]:
        return {"language": language, "summary": None, "english": data["english"] or None, "warnings": ["summary failed: the model did not return the requested sections"], "llm": meta}
    if language != "en" and not (_KN if language == "kn" else _HI).search(data["summary"]):
        return {"language": language, "summary": None, "english": data["english"] or None, "warnings": [f"the model did not write {LANGS[language]}; no regional summary is shown"], "llm": meta}
    src_refs = _protected(" ".join(str(p.get("text") or "") for p in page_texts))
    out_refs = _protected(str(data.get("summary", "")))
    invented = sorted(r for r in out_refs - src_refs if not r.isdigit() or len(r) > 2)
    pages_avail = {int(p.get("page") or 0) for p in page_texts}
    bad_pages = [p for p in data.get("pages_cited", []) if isinstance(p, int) and p not in pages_avail]
    warnings = []
    if invented:
        warnings.append(f"summary mentions references not found in the document: {', '.join(invented[:8])}")
    if bad_pages:
        warnings.append(f"summary cites pages that do not exist: {bad_pages}")
    coverage = f"first {used} characters of the document" if used >= budget_chars else "the whole document text"
    return {"language": language, "summary": str(data["summary"]), "english": str(data.get("english") or ""), "pages_cited": data.get("pages_cited", []),
            "coverage": coverage, "warnings": warnings, "llm": {k: v for k, v in meta.items() if k != "text"},
            "note": "Machine-generated summary in a regional language; legal terms keep the English original in brackets. Verify against the source pages."}
