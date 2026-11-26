"""InLegalBERT (law-ai/InLegalBERT): an ENCODER, evaluated as one (no generative metrics).

1. Load + tokenisation + embedding smoke test (shape, finiteness, determinism).
2. Masked-language-model cloze test with the pre-trained MLM head (top-1 / top-5 accuracy) on legal sentences.
3. Document-type classification via a LINEAR PROBE: logistic regression on frozen mean-pooled embeddings,
   leave-one-out cross-validation on a small labelled dataset -> accuracy, macro precision / recall / F1.
   (The checkpoint has no fine-tuned classification head; the probe measures how linearly separable legal
   document types are in its representation space.)
"""
from __future__ import annotations

import time
from pathlib import Path

from metrics.metric_calculator import NOT_EVALUATED, latency_stats

from .common import Result, load_dataset, rss_mb, say

MODEL_ID = "law-ai/InLegalBERT"


def _cached() -> Path | None:
    p = Path.home() / ".cache" / "huggingface" / "hub" / "models--law-ai--InLegalBERT"
    return p if p.exists() else None


def evaluate(mode: str) -> Result:
    r = Result(key="inlegalbert", name="InLegalBERT", role="Indian legal language understanding (encoder)", model=MODEL_ID)
    loc = _cached()
    if not loc:
        r.status = "NOT INSTALLED"
        r.notes.append("law-ai/InLegalBERT is not in the local Hugging Face cache; not downloaded during evaluation.")
        return r
    r.location = str(loc)
    import numpy as np
    import torch
    from transformers import AutoModelForMaskedLM, AutoTokenizer

    rss0 = rss_mb()
    t0 = time.perf_counter()
    try:
        tok = AutoTokenizer.from_pretrained(MODEL_ID)
        mlm = AutoModelForMaskedLM.from_pretrained(MODEL_ID)
        mlm.eval()
    except Exception as e:
        r.status = "FAILED"
        r.error(f"load failed: {e}")
        return r
    load_ms = (time.perf_counter() - t0) * 1000
    r.metric("load_time_ms", round(load_ms), "ms")
    r.details["parameters_millions"] = round(sum(p.numel() for p in mlm.parameters()) / 1e6, 1)
    encoder = mlm.base_model  # BertModel without the MLM head

    def embed(texts: list[str]) -> tuple[np.ndarray, float]:
        t = time.perf_counter()
        with torch.no_grad():
            b = tok(texts, padding=True, truncation=True, max_length=256, return_tensors="pt")
            h = encoder(**b).last_hidden_state
            m = b["attention_mask"].unsqueeze(-1).float()
            v = (h * m).sum(1) / m.sum(1).clamp(min=1e-9)
        return v.numpy(), (time.perf_counter() - t) * 1000

    # 1. smoke test
    sample = "The petitioner seeks anticipatory bail under Section 438 of the Code of Criminal Procedure."
    ids = tok(sample)["input_ids"]
    r.details["tokenisation_example"] = {"text": sample, "tokens": tok.convert_ids_to_tokens(ids)[:24], "n_tokens": len(ids)}
    v1, _ = embed([sample])
    v2, _ = embed([sample])
    smoke_ok = v1.shape == (1, 768) and bool(np.isfinite(v1).all()) and bool(np.allclose(v1, v2, atol=1e-5))
    r.metric("embedding_dimension", int(v1.shape[1]), "")
    r.metric("smoke_test", "PASS" if smoke_ok else "FAIL", "", "768-d, finite, deterministic")
    if not smoke_ok:
        r.error("embedding smoke test failed")

    # 2. MLM cloze
    ds = load_dataset("legal_classification")
    top1 = top5 = 0
    cloze_rows = []
    for it in ds["fill_mask"]["items"]:
        text = it["text"].replace("[MASK]", tok.mask_token)
        with torch.no_grad():
            b = tok(text, return_tensors="pt")
            logits = mlm(**b).logits
        pos = (b["input_ids"][0] == tok.mask_token_id).nonzero()[0].item()
        pred = [tok.decode([i]).strip() for i in logits[0, pos].topk(5).indices.tolist()]
        top1 += pred[0].lower() == it["answer"]
        top5 += it["answer"] in [p.lower() for p in pred]
        cloze_rows.append({"text": it["text"], "answer": it["answer"], "top5": pred, "correct_top1": pred[0].lower() == it["answer"]})
    n_cloze = len(ds["fill_mask"]["items"])
    r.metric("mlm_top1_accuracy", round(top1 / n_cloze, 3), "0-1", f"{top1}/{n_cloze} masked legal words predicted exactly")
    r.metric("mlm_top5_accuracy", round(top5 / n_cloze, 3), "0-1", f"{top5}/{n_cloze} in top 5")
    say(f"      MLM cloze: top-1 {top1}/{n_cloze}, top-5 {top5}/{n_cloze}", "dim")

    # 3. linear probe (LOOCV)
    items = ds["items"]
    texts, labels = [i["text"] for i in items], [i["label"] for i in items]
    X, emb_ms = embed(texts)
    per_text_ms = emb_ms / len(texts)
    lat = []
    for t in texts[:10]:
        _, ms = embed([t])
        lat.append(ms)
    try:
        from sklearn.linear_model import LogisticRegression
        from sklearn.metrics import accuracy_score, confusion_matrix, precision_recall_fscore_support
        from sklearn.model_selection import LeaveOneOut, cross_val_predict
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler

        clf = make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000, C=0.5))
        pred = cross_val_predict(clf, X, labels, cv=LeaveOneOut())
        acc = accuracy_score(labels, pred)
        p, rc, f, _ = precision_recall_fscore_support(labels, pred, average="macro", zero_division=0)
        per = precision_recall_fscore_support(labels, pred, labels=ds["labels"], zero_division=0)
        r.metric("classification_accuracy", round(acc, 3), "0-1", f"linear probe, leave-one-out CV, {len(items)} labelled examples, {len(ds['labels'])} classes")
        r.metric("classification_precision_macro", round(p, 3), "0-1")
        r.metric("classification_recall_macro", round(rc, 3), "0-1")
        r.metric("classification_f1_macro", round(f, 3), "0-1")
        r.details["per_class"] = {lab: {"precision": round(per[0][i], 3), "recall": round(per[1][i], 3), "f1": round(per[2][i], 3), "support": int(per[3][i])}
                                  for i, lab in enumerate(ds["labels"])}
        r.details["confusion_matrix"] = {"labels": ds["labels"], "matrix": confusion_matrix(labels, pred, labels=ds["labels"]).tolist()}
        r.matrix.update({"quality": f"probe acc {acc:.0%}", "precision": round(p, 3), "recall": round(rc, 3), "f1": round(f, 3)})
        say(f"      linear probe (LOOCV): accuracy {acc:.2f}, macro F1 {f:.2f}", "dim")
    except Exception as e:
        r.error(f"linear probe failed: {e}")
        r.metric("classification_accuracy", NOT_EVALUATED, "", str(e)[:120])
    st = latency_stats(lat)
    r.metric("inference_latency_ms", st.get("avg_ms"), "ms", "single text, CPU, mean of 10")
    r.metric("batch_latency_per_text_ms", round(per_text_ms, 1), "ms", f"batch of {len(texts)}")
    r.metric("process_memory_delta_mb", round(rss_mb() - rss0, 1), "MB", "RSS increase after loading the model")
    r.matrix["latency_ms"] = st.get("avg_ms", NOT_EVALUATED)
    r.details.update({"cloze": cloze_rows, "device": "cpu", "dataset_provenance": ds["provenance"]})
    r.status = "WORKING" if smoke_ok else "PARTIAL"
    del mlm, encoder
    return r
