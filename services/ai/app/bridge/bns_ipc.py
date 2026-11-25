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


def all_mappings(overrides: list[dict] | None = None) -> dict:
    return {"meta": seed()["_meta"], "mappings": (overrides or []) + seed()["mappings"]}
