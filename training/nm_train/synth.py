"""Generates a project-owned SYNTHETIC curated set for the provision-extraction task.

Sentences mimic common Indian drafting styles (FIR columns, charge sheets, bail orders) with randomly
chosen real section numbers. Labels are NOT written here: prepare.py recomputes them with the same
deterministic extractor used in production, so the data can never disagree with the labeller.
Provenance: source="nyayamitra-synthetic-template-generator", license="project-owned (generated)".

  python -m nm_train.synth --n 400
"""
from __future__ import annotations

import argparse
import json
import random

from .common import DATA_DIR

ACTS = {
    "IPC": (["Indian Penal Code, 1860", "IPC", "I.P.C.", "Penal Code"], ["302", "307", "34", "120-B", "323", "324", "354", "376", "379", "392", "406", "420", "498-A", "304-B", "506", "147", "148", "149"]),
    "BNS": (["Bharatiya Nyaya Sanhita, 2023", "BNS"], ["103(1)", "109", "3(5)", "61(2)", "115(2)", "118(1)", "74", "64", "303(2)", "309(4)", "316(2)", "318(4)", "85", "80", "351(2)"]),
    "CrPC": (["Code of Criminal Procedure, 1973", "Cr.P.C.", "CrPC"], ["438", "437", "439", "482", "154", "161", "164", "173", "41", "125", "313"]),
    "BNSS": (["Bharatiya Nagarik Suraksha Sanhita, 2023", "BNSS"], ["482", "480", "483", "528", "173", "180", "183", "193", "35", "144"]),
    "NDPS": (["NDPS Act", "Narcotic Drugs and Psychotropic Substances Act, 1985"], ["20(b)", "21", "22", "29", "37"]),
}
STARTS = ["The accused is alleged to have committed offences", "A case was registered", "The petitioner seeks bail in the case registered",
          "The charge sheet was filed against the accused", "Cognizance was taken of the offences", "The FIR records offences"]
FACTS = ["following a land dispute between the parties.", "after the complainant lodged a report at the police station.",
         "on the basis of the statement of the injured witness.", "after recovery of the seized articles.", "",
         "The investigation is stated to be complete.", "The accused has been in custody since the date of arrest."]
NO_REF = ["The witness stated that she saw the accused near the shop at about 9 PM.", "The learned counsel for the respondent sought time to file objections.",
          "The matter is listed for further hearing after four weeks.", "The complainant identified the accused in the test identification parade.",
          "The seized mobile phone was sent for forensic examination.", "No independent witness supports the presence of the second accused."]


def fmt_refs(rnd: random.Random) -> str:
    code = rnd.choice(list(ACTS))
    names, secs = ACTS[code]
    picked = rnd.sample(secs, k=rnd.randint(1, min(3, len(secs))))
    name = rnd.choice(names)
    style = rnd.randint(0, 4)
    if style == 0:
        return f"under Section{'s' if len(picked) > 1 else ''} {', '.join(picked[:-1]) + ' and ' + picked[-1] if len(picked) > 1 else picked[0]} of the {name}"
    if style == 1:
        return f"u/s {', '.join(picked)} {name}"
    if style == 2:
        return f"punishable under " + " and ".join(f"Section {s}" for s in picked) + f" of the {name}"
    if style == 3 and len(picked) >= 2:
        return f"under Sections {picked[0]} r/w {picked[1]} of the {name}"
    return f"under Section {picked[0]} {name}"


def make(n: int, seed: int = 7) -> list[dict]:
    rnd = random.Random(seed)
    rows = []
    for i in range(n):
        if rnd.random() < 0.2:
            text = " ".join(rnd.sample(NO_REF, k=2))
        else:
            parts = [rnd.choice(STARTS), fmt_refs(rnd)]
            if rnd.random() < 0.35:
                parts.append("and also " + fmt_refs(rnd))
            text = " ".join(parts) + " " + rnd.choice(FACTS)
        rows.append({"task": "provisions", "prompt": " ".join(text.split()), "completion": "(recomputed by prepare.py)",
                     "source": "nyayamitra-synthetic-template-generator", "license": "project-owned (generated)"})
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=400)
    a = ap.parse_args()
    out = DATA_DIR / "curated" / "synthetic_provisions.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    rows = make(a.n)
    out.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
    print(f"wrote {len(rows)} rows -> {out}")


if __name__ == "__main__":
    main()
