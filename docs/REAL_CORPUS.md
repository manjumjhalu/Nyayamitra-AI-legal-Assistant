# Loading and benchmarking a real legal corpus

NyāyaMitra only answers from documents it has been given. This guide covers getting **authorised** real
judgments into the public repository, cataloguing them, and measuring retrieval and answer quality on them.

## 1. Collect documents you're allowed to use

- Download judgment PDFs **yourself** in a browser from sources whose terms permit it (for example the
  Supreme Court or High Court websites). The court sites refuse automated downloads from this machine,
  and NyāyaMitra deliberately contains no scraper.
- Put them in one folder, e.g. `data\samples\real\` (the folder is gitignored).

## 2. Write a provenance manifest

Create `manifest.csv` in the same folder. `file`, `source` and `license` are required for every file;
the rest is optional (blanks are filled from the extraction suggestions if you pass `--use-suggestions`).

```csv
file,title,court,year,source,source_url,license
sc_2024_bail.pdf,,Supreme Court of India,2024,Supreme Court of India website,https://…,Official publication — see source terms
kar_hc_crlp_812.pdf,,,,High Court of Karnataka website,https://…,Official publication — see source terms
```

Files with no `source` or `license` (in the manifest, or via `--source` / `--license` defaults) are
**skipped, not imported**.

## 3. Import

```powershell
$env:ADMIN_EMAIL="you@chamber.in"; $env:ADMIN_PASSWORD="…"
node scripts\import-public.mjs data\samples\real --use-suggestions
```

- Each file is uploaded to the public repository and processed one at a time: extraction, OCR for scans,
  PII masking, NER, sections, embeddings.
- Re-running is safe. Files already imported (same SHA-256) are reported as `duplicate`, and files that
  failed earlier are re-queued.
- A CSV report lands in `data\logs\import-<timestamp>.csv` (status, type, pages, OCR pages, suggested metadata).
- Add `--approve` to approve everything that processed in one batch. **Without it, documents wait for review**.

## 4. Review and approve (Admin → Approvals)

Each pending document shows suggested **title, court and year**, with the evidence behind each (the heading
line, the "Dated…/Pronounced on…" line, or the case number). Edit anything wrong, tick the ones you've checked,
and click **Approve**. Only approved documents become searchable.

Measured on the synthetic test corpus: court and year suggestions were right 9/10. Titles come from the
caption only; a "X v. Y" that is merely cited in the body is ignored.

## 5. Build a labelled question set (Admin → AI evaluation → Labelled question sets)

For each benchmark document, write 8–20 questions:
- the **page(s)** where the answer is found (open the document in another tab to check);
- a few questions the document **cannot** answer (untick "Answerable"), to test that the assistant declines.

The editor rejects answerable questions without pages and page numbers beyond the document's length.

## 6. Run the benchmark

Pick the set and run **Retrieval** (seconds: Recall@K, Precision@K, MRR) and **Full RAG** (minutes:
groundedness, hallucination rate, citation accuracy, abstention accuracy, latency, GPU memory). Every run is
stored. Compare runs after changing models or settings.

Reference results from the synthetic corpus (6 public documents as distractors):

| Set | Recall@1 | MRR | Hallucination | Citation acc. | Abstention acc. |
|---|---|---|---|---|---|
| kar_bail_2024_labelled (8 q) | 1.00 | 1.00 | 0% | 100% | 100% |

Expect real judgments, which are longer, OCR-noisier and more varied, to score lower. That gap is what
this benchmark is for.
