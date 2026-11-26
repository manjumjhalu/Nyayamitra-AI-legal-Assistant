"""Legal document comparison.

Three layers, kept strictly apart in the output:
  1. TEXTUAL (deterministic): paragraphs are aligned with InLegal-SBERT similarity + difflib lexical
     ratio, then classified added / removed / modified / unchanged, with word-level changes.
  2. ENTITY (deterministic): dates, legal sections, case numbers and person names (OpenNyAI NER) found
     in only one document, each with page references.
  3. AI-INFERRED (LLM): potential factual contradictions between aligned passages and an explanation of
     why the real differences may matter. These are labelled as AI inferences and are grounded by IDs:
     the LLM can only comment on differences we computed; points referring to unknown IDs are dropped.
"""
from __future__ import annotations

import difflib
import re
import time

import numpy as np

from ..models import embedder
from ..pipeline import legal_refs
from ..pipeline.ner_client import _DATE_RE, extract_entities
from ..rag.analysis import _parse_date
from .common import llm_json, paragraphs, token_overlap

PERSON_LABELS = {"PETITIONER", "RESPONDENT", "JUDGE", "LAWYER", "WITNESS", "OTHER_PERSON", "PERSON", "ACCUSED", "COMPLAINANT"}
NEG = re.compile(r"\b(not|no|never|denied|didn't|did not|was not|were not|nor|neither|absent|without)\b", re.I)
OMISSION = re.compile(r"(does not mention|do not mention|not mentioned|omits?|no mention|is silent|does not refer|absent from)", re.I)
NUM = re.compile(r"\b\d[\d,./:-]*\b")


def _norm(s: str) -> str:
    return " ".join(s.lower().split())


def _ratio(a: str, b: str) -> float:
    sm = difflib.SequenceMatcher(None, a.split(), b.split(), autojunk=False)
    return sm.ratio()


def _word_changes(a: str, b: str, cap: int = 25) -> list[dict]:
    aw, bw = a.split(), b.split()
    out = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, aw, bw, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        out.append({"op": op, "from": " ".join(aw[i1:i2]), "to": " ".join(bw[j1:j2])})
        if len(out) >= cap:
            break
    return out


def _page_of(offsets: list[tuple[int, int]], pos: int) -> int:
    page = offsets[0][1] if offsets else 1
    for start, p in offsets:
        if start > pos:
            break
        page = p
    return page


def _joined(page_texts: list[dict]) -> tuple[str, list[tuple[int, int]]]:
    parts, offsets, pos = [], [], 0
    for pt in page_texts:
        t = str(pt.get("text") or "")
        offsets.append((pos, int(pt.get("page") or 0)))
        parts.append(t)
        pos += len(t) + 2
    return "\n\n".join(parts), offsets


async def _entities(page_texts: list[dict], use_ner: bool) -> tuple[dict[str, dict[str, set]], str]:
    text, offsets = _joined(page_texts)
    ents: dict[str, dict[str, set]] = {"dates": {}, "sections": {}, "case_numbers": {}, "names": {}}
    for m in _DATE_RE.finditer(text):
        d = _parse_date(m.group(0))
        if d and 1900 <= d.year <= 2100:
            ents["dates"].setdefault(d.date().isoformat(), set()).add(_page_of(offsets, m.start()))
    for r in legal_refs.extract_sections(text):
        ents["sections"].setdefault(r.key(), set()).add(_page_of(offsets, r.start))
    for m in legal_refs.CASE_NO_RE.finditer(text):
        ents["case_numbers"].setdefault(" ".join(m.group(0).split()), set()).add(_page_of(offsets, m.start()))
    engine = "not run"
    if use_ner and text.strip():
        res = await extract_entities(text[:400_000])
        engine = res["engine"] + (" (fallback: no person names)" if res.get("fallback") else "")
        for e in res["entities"]:
            if e.get("label") in PERSON_LABELS:
                name = " ".join(str(e["text"]).split()).strip(" ,.;:")
                if len(name) >= 3 and not name.startswith("["):  # skip PII-masked placeholders
                    ents["names"].setdefault(name.title(), set()).add(_page_of(offsets, int(e.get("start") or 0)))
    return ents, engine


def _entity_diff(a: dict[str, set], b: dict[str, set]) -> dict:
    ka, kb = set(a), set(b)
    return {
        "only_in_a": [{"value": v, "pages": sorted(a[v])} for v in sorted(ka - kb)],
        "only_in_b": [{"value": v, "pages": sorted(b[v])} for v in sorted(kb - ka)],
        "common": len(ka & kb),
    }


def _contradiction_signals(a: str, b: str) -> list[str]:
    sig = []
    na, nb = set(NUM.findall(a)), set(NUM.findall(b))
    if na != nb and (na or nb):
        sig.append("numbers/dates differ")
    if bool(NEG.search(a)) != bool(NEG.search(b)):
        sig.append("negation present in only one version")
    sa = {r.key() for r in legal_refs.extract_sections(a)}
    sb = {r.key() for r in legal_refs.extract_sections(b)}
    if sa != sb and (sa or sb):
        sig.append("legal sections differ")
    return sig


CONTRA_SYSTEM = """You compare two passages from two Indian legal documents (A and B) about the same matter.
Decide whether they make CONFLICTING factual assertions (different dates, times, places, amounts, persons,
sequence of events, sections, or one affirms what the other denies). Rewording, added detail, or information that
appears in only one passage (an omission) is NOT a conflict: both passages must state something incompatible about the same fact.
Base your answer only on the two passages. Respond with JSON:
{"relation": "contradiction" | "consistent" | "unclear", "aspect": "date|time|place|amount|person|sequence|section|other|none",
 "a_says": "exact words from passage A about the disputed fact", "b_says": "exact words from passage B about the same fact",
 "explanation": "one or two sentences"}"""

CHECK_SYSTEM = """You check a claimed contradiction between two statements taken from two legal documents about the same case.
Different documents often record DIFFERENT events (e.g. the date an FIR was registered and the date a charge sheet was filed,
or the date of an incident and the date of a seizure). That is not a contradiction.
Answer whether BOTH statements could be true at the same time. Respond with JSON: {"both_can_be_true": true | false, "reason": "one sentence"}"""

EXPLAIN_SYSTEM = """You are assisting an Indian advocate. You receive a list of differences that were computed
mechanically between Document A and Document B; each has an ID. Explain the most important differences and why each
may matter legally (e.g. limitation, identity of accused, applicable offence, credibility of a witness, sequence of events).
Use ONLY the listed differences. Do not invent facts. Every point must cite one or more of the given IDs.
Respond with JSON: {"points": [{"ids": ["D1"], "difference": "...", "why_it_matters": "..."}], "overall": "2-3 sentence neutral summary"}"""


async def compare(doc_a: dict, doc_b: dict, use_ner: bool = True, use_llm: bool = True, max_paragraphs: int = 1500) -> dict:
    t0 = time.perf_counter()
    timings: dict[str, int] = {}
    pa = paragraphs(doc_a["page_texts"])[:max_paragraphs]
    pb = paragraphs(doc_b["page_texts"])[:max_paragraphs]
    if not pa or not pb:
        raise ValueError("one of the documents has no extractable text")

    t = time.perf_counter()
    ea = np.asarray(embedder.embed([p["text"] for p in pa]), dtype=np.float32)
    eb = np.asarray(embedder.embed([p["text"] for p in pb]), dtype=np.float32)
    S = ea @ eb.T
    timings["embedding_ms"] = int((time.perf_counter() - t) * 1000)

    # candidate pairs: top-3 semantic neighbours each way, scored by max(semantic, lexical)
    t = time.perf_counter()
    na = [_norm(p["text"]) for p in pa]
    nb = [_norm(p["text"]) for p in pb]
    cand: dict[tuple[int, int], tuple[float, float]] = {}
    k = min(3, len(pb))
    for i in range(len(pa)):
        for j in np.argsort(-S[i])[:k]:
            cand[(i, int(j))] = (float(S[i, j]), 0.0)
    k2 = min(3, len(pa))
    for j in range(len(pb)):
        for i in np.argsort(-S[:, j])[:k2]:
            cand[(int(i), j)] = (float(S[i, j]), 0.0)
    for (i, j), (s, _) in list(cand.items()):
        cand[(i, j)] = (s, _ratio(na[i], nb[j]))
    used_a, used_b, pairs = set(), set(), []
    for (i, j), (s, r) in sorted(cand.items(), key=lambda kv: -max(kv[1][0], kv[1][1])):
        if i in used_a or j in used_b:
            continue
        if r >= 0.6 or s >= 0.80:
            used_a.add(i)
            used_b.add(j)
            pairs.append((i, j, s, r))
    timings["alignment_ms"] = int((time.perf_counter() - t) * 1000)

    unchanged, modified, similar = [], [], []
    for i, j, s, r in sorted(pairs):
        item = {"a": {"page": pa[i]["page"], "text": pa[i]["text"]}, "b": {"page": pb[j]["page"], "text": pb[j]["text"]},
                "semantic_similarity": round(s, 3), "lexical_ratio": round(r, 3)}
        if r >= 0.97:
            unchanged.append(item)
        elif r >= 0.6:
            modified.append({**item, "changes": _word_changes(pa[i]["text"], pb[j]["text"])})
        else:
            similar.append(item)
    removed = [{"page": pa[i]["page"], "text": pa[i]["text"], "nearest_similarity": round(float(S[i].max()), 3)}
               for i in range(len(pa)) if i not in used_a]
    added = [{"page": pb[j]["page"], "text": pb[j]["text"], "nearest_similarity": round(float(S[:, j].max()), 3)}
             for j in range(len(pb)) if j not in used_b]

    repeated = []
    for label, E, P in (("a", ea, pa), ("b", eb, pb)):
        if len(P) > 1:
            SS = E @ E.T
            np.fill_diagonal(SS, 0)
            ii, jj = np.where(np.triu(SS) >= 0.97)
            for i, j in list(zip(ii.tolist(), jj.tolist()))[:15]:
                if len(P[i]["text"]) >= 80:
                    repeated.append({"document": label, "first": {"page": P[i]["page"], "text": P[i]["text"]},
                                     "repeat": {"page": P[j]["page"], "text": P[j]["text"]}, "similarity": round(float(SS[i, j]), 3)})

    t = time.perf_counter()
    ents_a, eng_a = await _entities(doc_a["page_texts"], use_ner)
    ents_b, eng_b = await _entities(doc_b["page_texts"], use_ner)
    entity_diffs = {k: _entity_diff(ents_a[k], ents_b[k]) for k in ents_a}
    timings["entities_ms"] = int((time.perf_counter() - t) * 1000)

    # ---- AI-inferred layer
    contradictions, explanation, llm_meta = [], None, []
    if use_llm:
        t = time.perf_counter()
        scored = []
        for item in modified + similar:
            sig = _contradiction_signals(item["a"]["text"], item["b"]["text"])
            if sig and item["semantic_similarity"] >= 0.8:
                scored.append((item["semantic_similarity"] + 0.05 * len(sig), item, sig))
        for _, item, sig in sorted(scored, key=lambda x: -x[0])[:6]:
            data, meta = await llm_json(CONTRA_SYSTEM, f"PASSAGE A (p.{item['a']['page']}):\n{item['a']['text'][:1500]}\n\n"
                                                       f"PASSAGE B (p.{item['b']['page']}):\n{item['b']['text'][:1500]}", max_tokens=300)
            llm_meta.append(meta)
            rel = (data or {}).get("relation") if isinstance(data, dict) else None
            expl = str((data or {}).get("explanation") or "") if isinstance(data, dict) else ""
            if rel in ("contradiction", "unclear") and OMISSION.search(expl) and not re.search(r"whereas.*(states?|says?|records?)", expl, re.I):
                rel = None  # the model described a missing detail, not an incompatible statement
            if rel in ("contradiction", "unclear"):
                a_says, b_says = str(data.get("a_says") or ""), str(data.get("b_says") or "")
                # grounding: both quoted statements must actually be in the passages
                if token_overlap(a_says, item["a"]["text"]) < 0.8 or token_overlap(b_says, item["b"]["text"]) < 0.8:
                    continue
                chk, cmeta = await llm_json(CHECK_SYSTEM, f"Statement from A: {a_says[:600]}\nStatement from B: {b_says[:600]}", max_tokens=120)
                llm_meta.append(cmeta)
                if not isinstance(chk, dict) or chk.get("both_can_be_true") is not False:
                    continue  # second check found the statements compatible (or could not decide): not reported
                contradictions.append({"a": item["a"], "b": item["b"], "relation": rel, "aspect": data.get("aspect"),
                                       "a_says": a_says[:600], "b_says": b_says[:600], "check": str(chk.get("reason") or "")[:400],
                                       "explanation": str(data.get("explanation") or "")[:600], "signals": sig, "ai_inferred": True})

        ids: dict[str, dict] = {}
        lines = []
        n = 0
        for cat, d in entity_diffs.items():
            for side, key in (("A", "only_in_a"), ("B", "only_in_b")):
                for v in d[key][:12]:
                    n += 1
                    iid = f"D{n}"
                    ids[iid] = {"kind": f"{cat} only in {side}", "pages": {side.lower(): v["pages"]}}
                    lines.append(f"{iid}: {cat[:-1] if cat.endswith('s') else cat} '{v['value']}' appears only in Document {side} (p. {', '.join(map(str, v['pages'][:5]))})")
        for m, item in enumerate(modified[:12], 1):
            iid = f"M{m}"
            ids[iid] = {"kind": "modified passage", "pages": {"a": [item["a"]["page"]], "b": [item["b"]["page"]]}}
            ch = "; ".join(f"'{c['from']}' -> '{c['to']}'" for c in item["changes"][:6])
            lines.append(f"{iid}: passage A p.{item['a']['page']} vs B p.{item['b']['page']} changed: {ch}"[:500])
        for x, c in enumerate(contradictions, 1):
            iid = f"X{x}"
            ids[iid] = {"kind": "potential contradiction (AI-inferred)", "pages": {"a": [c["a"]["page"]], "b": [c["b"]["page"]]}}
            lines.append(f"{iid}: possible conflict ({c['aspect']}): {c['explanation']}"[:500])
        for side, lst in (("A", removed[:6]), ("B", added[:6])):
            for q, item in enumerate(lst, 1):
                iid = f"{'R' if side == 'A' else 'N'}{q}"
                ids[iid] = {"kind": "paragraph only in " + side, "pages": {side.lower(): [item["page"]]}}
                lines.append(f"{iid}: paragraph only in Document {side} (p.{item['page']}): {item['text'][:220]}")
        if lines:
            prompt = (f"Document A: {doc_a.get('title', 'A')}\nDocument B: {doc_b.get('title', 'B')}\n\nDIFFERENCES:\n" + "\n".join(lines)[:9000])
            data, meta = await llm_json(EXPLAIN_SYSTEM, prompt, max_tokens=1100)
            llm_meta.append(meta)
            if isinstance(data, dict):
                pts = []
                for p in data.get("points", []) if isinstance(data.get("points"), list) else []:
                    if not isinstance(p, dict):
                        continue
                    valid = [i for i in p.get("ids", []) if i in ids]
                    if not valid:
                        continue  # ungrounded point
                    pts.append({"ids": valid, "difference": str(p.get("difference") or "")[:600],
                                "why_it_matters": str(p.get("why_it_matters") or "")[:800],
                                "sources": [ids[i] for i in valid]})
                explanation = {"points": pts, "overall": str(data.get("overall") or "")[:1200], "ai_generated": True,
                               "dropped_ungrounded": len(data.get("points", []) or []) - len(pts)}
        timings["llm_ms"] = int((time.perf_counter() - t) * 1000)

    timings["total_ms"] = int((time.perf_counter() - t0) * 1000)
    return {
        "stats": {"paragraphs_a": len(pa), "paragraphs_b": len(pb), "unchanged": len(unchanged), "modified": len(modified),
                  "similar": len(similar), "added": len(added), "removed": len(removed), "repeated": len(repeated),
                  "potential_contradictions": len(contradictions)},
        "modified": modified[:300], "similar": similar[:300], "added": added[:300], "removed": removed[:300],
        "unchanged_sample": unchanged[:20], "repeated": repeated, "entity_diffs": entity_diffs,
        "contradictions": contradictions, "explanation": explanation,
        "engines": {"embedding": "InLegal-SBERT", "ner_a": eng_a, "ner_b": eng_b, "llm": [m.get("model") for m in llm_meta if m.get("model")][:1] or None,
                    "llm_errors": [m["error"] for m in llm_meta if m.get("error")]},
        "thresholds": {"modified_lexical_ratio": 0.6, "unchanged_lexical_ratio": 0.97, "semantic_match": 0.80, "repeat": 0.97},
        "timings": timings,
    }
