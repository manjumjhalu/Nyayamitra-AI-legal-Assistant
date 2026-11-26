"""Metric implementations used by every evaluator. Pure functions, no model dependencies."""
from __future__ import annotations

import math
import re
import statistics

NOT_EVALUATED = "NOT EVALUATED"
NA = "N/A"


def _lev(a: list | str, b: list | str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def normalise_text(t: str) -> str:
    return " ".join(t.replace(" ", " ").split())


def cer(reference: str, hypothesis: str) -> float:
    """Character Error Rate = edit distance / reference length (whitespace-normalised)."""
    r, h = normalise_text(reference), normalise_text(hypothesis)
    return _lev(r, h) / max(1, len(r))


def wer(reference: str, hypothesis: str) -> float:
    """Word Error Rate = word-level edit distance / number of reference words."""
    r, h = normalise_text(reference).split(), normalise_text(hypothesis).split()
    return _lev(r, h) / max(1, len(r))


def completeness(reference: str, hypothesis: str) -> float:
    """Share of reference words (multiset) that appear in the OCR output."""
    from collections import Counter

    rw = Counter(w.lower() for w in normalise_text(reference).split())
    hw = Counter(w.lower() for w in normalise_text(hypothesis).split())
    return sum(min(c, hw[w]) for w, c in rw.items()) / max(1, sum(rw.values()))


def precision_at_k(ranked: list, relevant: set, k: int) -> float:
    return sum(1 for x in ranked[:k] if x in relevant) / k


def recall_at_k(ranked: list, relevant: set, k: int) -> float:
    return sum(1 for x in set(ranked[:k]) if x in relevant) / max(1, len(relevant))


def reciprocal_rank(ranked: list, relevant: set) -> float:
    for i, x in enumerate(ranked, 1):
        if x in relevant:
            return 1.0 / i
    return 0.0


def ndcg_at_k(ranked: list, relevant: set, k: int) -> float:
    """Binary-relevance nDCG@k (each relevant item counted once)."""
    import math

    seen, dcg = set(), 0.0
    for i, x in enumerate(ranked[:k], 1):
        if x in relevant and x not in seen:
            seen.add(x)
            dcg += 1.0 / math.log2(i + 1)
    ideal = sum(1.0 / math.log2(i + 1) for i in range(1, min(len(relevant), k) + 1))
    return dcg / ideal if ideal else 0.0


def hit_at_k(ranked: list, relevant: set, k: int) -> float:
    return 1.0 if any(x in relevant for x in ranked[:k]) else 0.0


def mean(xs: list[float]) -> float | None:
    xs = [x for x in xs if x is not None and not (isinstance(x, float) and math.isnan(x))]
    return sum(xs) / len(xs) if xs else None


def latency_stats(ms: list[float]) -> dict:
    if not ms:
        return {"count": 0}
    s = sorted(ms)
    return {"count": len(s), "avg_ms": round(sum(s) / len(s), 1), "min_ms": round(s[0], 1), "max_ms": round(s[-1], 1),
            "median_ms": round(statistics.median(s), 1), "p95_ms": round(s[min(len(s) - 1, int(round(0.95 * (len(s) - 1))))], 1)}


def prf(tp: int, fp: int, fn: int) -> dict:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return {"precision": round(p, 4), "recall": round(r, 4), "f1": round(f, 4), "tp": tp, "fp": fp, "fn": fn}


def _norm_span(s: str) -> str:
    return re.sub(r"[\s.,;:]+", " ", s.lower()).strip()


def entity_match(gold: list[tuple[str, str]], pred: list[tuple[str, str]], text: str, mode: str = "strict") -> tuple[int, int, int, list]:
    """Entity-level matching. strict = same label + same normalised span; lenient = same label + overlapping span.
    Each gold entity can be matched at most once."""
    def spans(ents):
        out = []
        for t, lab in ents:
            i = text.find(t)
            out.append((t, lab, i, i + len(t) if i >= 0 else -1))
        return out

    g, p = spans(gold), spans(pred)
    used, tp, details = set(), 0, []
    for pt, pl, ps, pe in p:
        hit = None
        for gi, (gt, gl, gs, ge) in enumerate(g):
            if gi in used or gl != pl:
                continue
            if mode == "strict" and _norm_span(gt) == _norm_span(pt):
                hit = gi
                break
            if mode == "lenient" and ps >= 0 and gs >= 0 and ps < ge and gs < pe:
                hit = gi
                break
        if hit is not None:
            used.add(hit)
            tp += 1
            details.append(("TP", pt, pl))
        else:
            details.append(("FP", pt, pl))
    for gi, (gt, gl, *_rest) in enumerate(g):
        if gi not in used:
            details.append(("FN", gt, gl))
    return tp, len(p) - tp, len(g) - tp, details


def fact_score(answer: str, facts: list[list[str]]) -> tuple[float, list[bool]]:
    """Share of required reference facts present. Each fact is a list of acceptable variants (case-insensitive substring)."""
    a = answer.lower()
    hits = [any(v.lower() in a for v in group) for group in facts]
    return (sum(hits) / len(hits) if hits else 0.0), hits


def fmt(v, digits: int = 3):
    """Format a metric for tables: numbers rounded, strings (NOT EVALUATED / N/A) passed through."""
    if v is None:
        return NOT_EVALUATED
    if isinstance(v, float):
        return round(v, digits)
    return v
