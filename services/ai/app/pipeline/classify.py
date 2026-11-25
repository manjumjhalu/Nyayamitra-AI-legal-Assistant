"""Legal document classification (v1): weighted structural cues fused with InLegal-SBERT prototype
similarity. Returns calibrated-ish scores plus the evidence behind them, so the label is explainable.
A supervised classifier can replace this once a labelled dataset exists (see training/)."""
from __future__ import annotations

import re
from functools import lru_cache

import numpy as np

from ..models import embedder

LABELS = ["fir", "charge_sheet", "judgment", "bail_application", "petition", "legal_notice", "order", "other"]

CUES: dict[str, list[tuple[str, float]]] = {
    "fir": [
        (r"FIRST\s+INFORMATION\s+REPORT", 4.0),
        (r"(?:under|u/s)\s+(?:section\s+)?154\s+(?:of\s+)?(?:the\s+)?Cr\.?P\.?C", 3.0),
        (r"(?:under|u/s)\s+(?:section\s+)?173\s+(?:of\s+)?(?:the\s+)?BNSS", 2.0),
        (r"\bF\.?I\.?R\.?\s*No\b", 1.5),
        (r"Police\s+Station|P\.S\.", 1.0),
        (r"Complainant|Informant", 1.0),
        (r"ಪ್ರಥಮ\s+ವರ್ತಮಾನ\s+ವರದಿ", 4.0),
    ],
    "charge_sheet": [
        (r"CHARGE\s*-?\s*SHEET|FINAL\s+REPORT", 4.0),
        (r"(?:section\s+)?173\s*\(\s*2\s*\)\s*(?:of\s+)?(?:the\s+)?Cr\.?P\.?C", 3.0),
        (r"(?:section\s+)?193\s+(?:of\s+)?(?:the\s+)?BNSS", 2.0),
        (r"List\s+of\s+Witnesses|Charge\s+sheet\s+witness|CW-?\d", 1.5),
        (r"Investigating\s+Officer", 1.0),
    ],
    "judgment": [
        (r"^\s*J\s?U\s?D\s?G\s?E?\s?M\s?E\s?N\s?T\s*$", 4.0),
        (r"IN\s+THE\s+(?:SUPREME|HIGH)\s+COURT", 2.0),
        (r"CORAM|HON'?BLE\s+(?:MR\.|MRS\.|MS\.)?\s*JUSTICE", 1.5),
        (r"(?:appeal|petition)\s+is\s+(?:hereby\s+)?(?:allowed|dismissed|disposed)", 2.5),
        (r"REPORTABLE|NON-REPORTABLE", 2.0),
        (r"Points?\s+for\s+(?:consideration|determination)", 1.5),
    ],
    "bail_application": [
        (r"BAIL\s+APPLICATION|APPLICATION\s+FOR\s+(?:REGULAR\s+|ANTICIPATORY\s+)?BAIL", 4.0),
        (r"anticipatory\s+bail", 2.0),
        (r"(?:section\s+)?(?:437|438|439)\s+(?:of\s+)?(?:the\s+)?Cr\.?P\.?C", 2.0),
        (r"(?:section\s+)?(?:480|482|483)\s+(?:of\s+)?(?:the\s+)?BNSS", 2.0),
        (r"enlarge(?:d)?\s+(?:the\s+)?(?:petitioner|accused|applicant)\s+on\s+bail", 2.0),
    ],
    "petition": [
        (r"WRIT\s+PETITION|CRIMINAL\s+PETITION|CIVIL\s+PETITION|SPECIAL\s+LEAVE\s+PETITION", 3.5),
        (r"Article\s+(?:226|227|32|136)\s+of\s+the\s+Constitution", 2.5),
        (r"(?:section\s+)?482\s+(?:of\s+)?(?:the\s+)?Cr\.?P\.?C|section\s+528\s+(?:of\s+)?(?:the\s+)?BNSS", 2.0),
        (r"\bPRAYER\b|most\s+respectfully\s+(?:submitted|prayed)", 1.5),
        (r"\bPetitioner\b", 0.5),
    ],
    "legal_notice": [
        (r"LEGAL\s+NOTICE|NOTICE\s+UNDER\s+SECTION", 4.0),
        (r"under\s+instructions\s+(?:from|of)\s+my\s+client", 3.0),
        (r"(?:within|in)\s+\d+\s+days\s+(?:from|of)\s+(?:the\s+)?receipt", 2.0),
        (r"section\s+138\s+of\s+the\s+N(?:egotiable)?\.?\s?I(?:nstruments)?\.?\s+Act", 1.0),
    ],
    "order": [
        (r"^\s*O\s?R\s?D\s?E\s?R\s*$|DAILY\s+ORDER|INTERIM\s+ORDER", 3.0),
        (r"List\s+(?:the\s+matter|after)|Issue\s+notice|Call\s+on", 2.0),
    ],
}

PROTOTYPES = {
    "fir": "First Information Report lodged at the police station by the complainant describing the offence, accused and place of occurrence.",
    "charge_sheet": "Final report and charge sheet filed by the investigating officer after investigation with list of witnesses and documents.",
    "judgment": "Judgment of the court discussing facts, arguments, points for consideration, analysis of evidence and the final decision.",
    "bail_application": "Application seeking regular or anticipatory bail for the accused, praying that the petitioner be enlarged on bail.",
    "petition": "Petition filed before the High Court under Article 226 or Section 482 praying for quashing or issuance of a writ.",
    "legal_notice": "Legal notice issued by an advocate on instructions of a client demanding payment or action within a stipulated period.",
    "order": "Short interim or daily order of the court listing the matter, issuing notice or granting adjournment.",
    "other": "Miscellaneous legal correspondence, affidavit or supporting document.",
}

_COMPILED = {k: [(re.compile(p, re.I | re.M), w) for p, w in v] for k, v in CUES.items()}


@lru_cache
def _proto_matrix() -> np.ndarray:
    return np.array(embedder.embed([PROTOTYPES[l] for l in LABELS]), dtype=np.float32)


def classify(text: str, sample_embedding: list[float] | None = None) -> dict:
    head = text[:6000]
    tail = text[-3000:] if len(text) > 9000 else ""
    sample = head + "\n" + tail
    rule_scores = {l: 0.0 for l in LABELS}
    evidence: dict[str, list[str]] = {}
    for label, cues in _COMPILED.items():
        for rx, w in cues:
            m = rx.search(sample)
            if m:
                rule_scores[label] += w
                evidence.setdefault(label, []).append(" ".join(m.group(0).split())[:60])
    vec = np.array(sample_embedding if sample_embedding is not None else embedder.embed_query(head[:2000]), dtype=np.float32)
    sims = _proto_matrix() @ vec
    emb = {l: float(s) for l, s in zip(LABELS, sims)}
    # fuse: rules dominate when present, embeddings break ties / handle unseen formats
    rmax = max(rule_scores.values()) or 1.0
    fused = {l: 0.65 * (rule_scores[l] / rmax if rmax else 0) + 0.35 * ((emb[l] + 1) / 2) for l in LABELS}
    if max(rule_scores.values()) == 0:
        fused = {l: (emb[l] + 1) / 2 for l in LABELS}
    e = np.exp(np.array(list(fused.values())) * 8)
    probs = e / e.sum()
    ranked = sorted(zip(LABELS, probs.tolist()), key=lambda x: -x[1])
    label, conf = ranked[0]
    return {
        "label": label,
        "confidence": round(conf, 3),
        "ranking": [{"label": l, "score": round(p, 3)} for l, p in ranked[:4]],
        "evidence": evidence.get(label, []),
        "method": "rules+inlegal-sbert-prototypes-v1",
    }
