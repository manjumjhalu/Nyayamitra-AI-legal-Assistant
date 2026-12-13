"""BNS–IPC / BNSS–CrPC / BSA–IEA bridge backed by a curated seed table (admin-verifiable)."""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

from ..pipeline.legal_refs import normalize_section

SEED = Path(__file__).with_name("bns_ipc_seed.json")


def _norm(ref: str) -> str:
    m = re.match(r"\s*([A-Za-z.]+)\s*(?:Section|Sec\.?|S\.)?\s*([\dA-Za-z()]+)", ref)
    if not m:
        return ref.strip().upper()
    code = m.group(1).replace(".", "").upper()
    code = {"CRPC": "CrPC", "IPC": "IPC", "BNS": "BNS", "BNSS": "BNSS", "IEA": "IEA", "BSA": "BSA"}.get(code, code)
    return f"{code} {normalize_section(m.group(2))}"


@lru_cache
def seed() -> dict:
    return json.loads(SEED.read_text(encoding="utf-8"))


def lookup(ref: str, overrides: list[dict] | None = None) -> list[dict]:
    """Find mappings for e.g. 'IPC 302', 'Section 438 CrPC', 'BNS 103(1)'. Matches either direction and
    parent sections (BNS 103 matches BNS 103(1))."""
    key = _norm(ref)
    rows = (overrides or []) + seed()["mappings"]
    out, seen = [], set()
    for r in rows:
        old, new = r.get("old"), r.get("new")
        cands = [x for x in (old, new) if x]
        hit = any(c == key or c.split("(")[0] == key or key.split("(")[0] == c.split("(")[0] for c in cands)
        if hit and (old, new) not in seen:
            seen.add((old, new))
            out.append({**r, "direction": "old→new" if old and (old == key or old.split("(")[0] == key.split("(")[0]) else "new→old",
                        "verified": bool(r.get("verified", False))})
    return out


_STOP = {"punishment", "section", "sections", "under", "what", "which", "criminal", "code", "offence", "offences", "india",
          "indian", "with", "from", "about", "explain", "there", "their", "this", "that", "when", "where", "does", "provision",
          "person", "court", "laws", "new", "old", "act", "tell", "give", "into"}


def rows_for_question(question: str, limit: int = 5) -> list[dict]:
    """Bridge rows relevant to a question: rows for every section it names (either code), then rows whose subject
    shares words with it (rarer words weigh more, so 'murder' beats 'evidence')."""
    from ..pipeline.legal_refs import extract_sections  # local import: legal_refs is imported by this module's users

    rows = []
    for ref in extract_sections(question):
        rows += lookup(ref.key())
    words = {w for w in re.findall(r"[a-z]{4,}", question.lower()) if w not in _STOP}
    if words:
        maps = seed()["mappings"]
        subjects = [set(re.findall(r"[a-z]{4,}", (r.get("subject") or "").lower())) for r in maps]
        df = {w: sum(w in s for s in subjects) for w in words}
        scored = [(sum(1 / df[w] for w in words & s), r) for s, r in zip(subjects, maps) if words & s]
        rows += [r for _, r in sorted(scored, key=lambda x: -x[0])]
    out, seen = [], set()
    for r in rows:
        k = (r.get("old"), r.get("new"))
        if k not in seen:
            seen.add(k)
            out.append(r)
    return out[:limit]


def all_mappings(overrides: list[dict] | None = None) -> dict:
    return {"meta": seed()["_meta"], "mappings": (overrides or []) + seed()["mappings"]}
