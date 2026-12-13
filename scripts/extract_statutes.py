"""Extract the bare-act text of every central Act in force (plus the repealed IPC and Indian Evidence Act, which old
judgments cite) from open-india-law (CC BY 4.0, Vaquill; text from India Code,
Legislative Department, Ministry of Law and Justice) into data/statutes/statutes.jsonl, one passage per row.

Run with a Python that has pyarrow (training/.venv):  training\\.venv\\Scripts\\python -I scripts\\extract_statutes.py
Then index with:  services\\ai\\.venv\\Scripts\\python -I scripts\\import_statutes.py   (AI service stopped)
"""
import json, os, re, sys

import pyarrow.parquet as pq

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SRC = os.path.join(ROOT, "data", "open-india-law", "in_central_legislation.parquet")
OUT = os.path.join(ROOT, "data", "statutes", "statutes.jsonl")

ACTS = {  # act_id -> (short name, full name, year, in force)
    "IND_central_20062": ("BNS", "Bharatiya Nyaya Sanhita, 2023", 2023, True),
    "IND_central_20099": ("BNSS", "Bharatiya Nagarik Suraksha Sanhita, 2023", 2023, True),
    "IND_central_20063": ("BSA", "Bharatiya Sakshya Adhiniyam, 2023", 2023, True),
    "IND_REP_659_1860": ("IPC", "Indian Penal Code, 1860", 1860, False),
    "IND_REP_971_1872": ("IEA", "Indian Evidence Act, 1872", 1872, False),
}
REPLACED_BY = {"IPC": "BNS", "IEA": "BSA"}
HEAD = re.compile(r"\|\s*Section\s+([\w().-]+)\s*:\s*(.*?)\s{2,}")


def clean(t: str) -> str:
    t = t.replace("**", "").replace("## ", "")
    t = re.sub(r"\(\s*_([^_()]+)_\s*\)", r"(\1)", t)
    t = re.sub(r"_([^_\n]+)_", r"\1", t)
    t = re.sub(r"[ \t]+", " ", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def main():
    cols = ["act_id", "chunk_id", "title", "chapter", "section_number", "text", "source_url", "act_status", "year"]
    df = pq.read_table(SRC, columns=cols).to_pandas()
    df = df[df.act_id.isin(ACTS) | (df.act_status == "in_force")]
    print("acts", df.act_id.nunique(), "rows", len(df))
    skipped = 0
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    n = 0
    with open(OUT, "w", encoding="utf-8") as f:
        for r in df.itertuples():
            if r.act_id in ACTS:
                short, full, year, in_force = ACTS[r.act_id]
            else:
                full = re.sub(r"^The\s+", "", str(r.title)).strip()
                year = int(r.year) if r.year == r.year and r.year else None
                short, in_force = r.act_id, True
            raw = r.text or ""
            m = HEAD.search(raw)
            sec = (r.section_number or (m.group(1) if m else "")).strip()
            heading = clean((m.group(2) if m else "").replace("*", ""))
            if re.match(r"^\(?\s*see", heading, re.I) or "FORM No" in heading[:60]:
                skipped += 1  # schedule forms mis-filed as a section (the "(_See section ...) FORM" chunks)
                continue
            heading = re.split(r"\s+\.\s*|\.?\s*-{2}|\.\s*-\s*|\s*—|\[", heading)[0].strip(" .-")[:90]
            body = clean(raw[m.end():] if m else raw)
            if len(body.split()) < 5:
                continue
            if "proposed to enact" in body:  # Bill preamble / statement of objects mis-filed as a section
                continue
            status = "in force" if in_force else f"repealed; replaced by the {REPLACED_BY[short]} from 1 July 2024"
            label = f"{short} {year}" if r.act_id in ACTS else full
            title = f"{label}, Section {sec}" + (f" — {heading}" if heading else "")
            # "Section 103 of the Bharatiya Nyaya Sanhita, 2023" is the form the citation verifier recognises
            header = f"Section {sec} of the {full}" + (f": {heading}" if heading else "") + f" ({status})"
            cm = re.search(r"Chapter\s+([IVXLC]+[A-Z]?)\s*:\s*([^|\n]+)", raw[: m.start()] if m else raw[:400])
            chapter = ""
            if cm:
                chapter = f"Chapter {cm.group(1)}: " + clean(cm.group(2).replace("*", "")).strip(" #").title()
            elif r.chapter:
                ch = clean(str(r.chapter))
                chapter = f"Chapter {ch}" if re.fullmatch(r"[IVXLC]+[A-Z]?", ch) else ch
            if chapter:
                header += f". {chapter}"
            f.write(json.dumps({
                "id": f"statute|{r.chunk_id}", "text": f"{header}\n{body}",
                "meta": {"doc_id": f"statute-{short}-{year}" if r.act_id in ACTS else f"statute-{r.act_id}", "title": title, "repo": "public", "doc_type": "statute",
                         "act": short, "act_name": full, "section": f"Section {sec}", "section_no": sec, "heading": heading, "chapter": chapter,
                         "in_force": in_force, "year": year, "approved": True, "source_url": r.source_url,
                         "source": "India Code (via open-india-law, CC BY 4.0)"},
            }, ensure_ascii=False) + "\n")
            n += 1
    print(f"wrote {n} passages to {OUT} (skipped {skipped} schedule forms)")


if __name__ == "__main__":
    main()
