"""OpenNyAI Legal NER (en_legal_ner_trf) against hand-annotated ground truth.

Inference path: the running NER microservice (port 8010) or, if it is down, the model's own isolated
Python 3.10 environment (services/ner/.venv) in a subprocess. The rule-based fallback used by the app is
never counted as the model.
Metrics: entity-level precision / recall / F1 (strict and lenient), per label and per coarse category, latency.
"""
from __future__ import annotations

import json
import subprocess
import time

from metrics.metric_calculator import NOT_EVALUATED, entity_match, latency_stats, prf

from .common import ROOT, Result, env, http_json, load_dataset, port_open, say, select

NER_PY = ROOT / "services" / "ner" / ".venv" / "Scripts" / "python.exe"
SUBPROC = r"""
import json, sys, time, spacy
nlp = spacy.load("en_legal_ner_trf")
texts = json.loads(sys.stdin.read())
out = []
for t in texts:
    t0 = time.perf_counter(); d = nlp(t); ms = (time.perf_counter() - t0) * 1000
    out.append({"ms": ms, "entities": [[e.text, e.label_] for e in d.ents]})
print(json.dumps({"labels": list(nlp.get_pipe("ner").labels), "results": out}))
"""


def _via_service(texts: list[str]) -> tuple[list, list]:
    tok = env().get("INTERNAL_SERVICE_TOKEN", "")
    res, lat = [], []
    for t in texts:
        t0 = time.perf_counter()
        out = http_json("http://127.0.0.1:8010/ner", {"text": t}, {"x-internal-token": tok}, timeout=300)
        lat.append((time.perf_counter() - t0) * 1000)
        res.append([[e["text"], e["label"]] for e in out["entities"]])
    return res, lat


def _via_subprocess(texts: list[str]) -> tuple[list, list, list]:
    p = subprocess.run([str(NER_PY), "-c", SUBPROC], input=json.dumps(texts), capture_output=True, text=True, timeout=900, encoding="utf-8")
    if p.returncode != 0:
        raise RuntimeError(p.stderr.strip().splitlines()[-1] if p.stderr.strip() else f"exit {p.returncode}")
    d = json.loads(p.stdout.strip().splitlines()[-1])
    return [x["entities"] for x in d["results"]], [x["ms"] for x in d["results"]], d["labels"]


def evaluate(mode: str) -> Result:
    r = Result(key="opennyai_ner", name="OpenNyAI Legal NER", role="Legal named entity recognition", model="opennyaiorg/en_legal_ner_trf (spaCy 3.2, roberta-base)")
    ds = load_dataset("ner_ground_truth")
    items = select(ds["items"], ds.get("quick_ids"), mode)
    texts = [i["text"] for i in items]
    labels = None
    try:
        if port_open(8010):
            r.location = "NER microservice http://127.0.0.1:8010"
            preds, lat = _via_service(texts)
            try:
                labels = http_json("http://127.0.0.1:8010/health", timeout=5).get("model")
            except Exception:
                pass
        elif NER_PY.exists():
            r.location = str(NER_PY.parent.parent)
            say("      NER service not running: loading the model in its own Python 3.10 environment", "dim")
            preds, lat, labels = _via_subprocess(texts)
        else:
            r.status = "NOT INSTALLED"
            r.notes.append("Neither the NER service nor services/ner/.venv is available.")
            return r
    except Exception as e:
        r.status = "FAILED"
        r.error(f"NER inference failed: {e}")
        return r

    tot = {"strict": [0, 0, 0], "lenient": [0, 0, 0]}
    per_label: dict[str, list[int]] = {}
    coarse_of = {fine: coarse for coarse, fines in ds["coarse_map"].items() for fine in fines}
    per_coarse: dict[str, list[int]] = {}
    rows = []
    for it, pred in zip(items, preds):
        gold = [tuple(e) for e in it["entities"]]
        pred_t = [tuple(e) for e in pred]
        for mode_ in ("strict", "lenient"):
            tp, fp, fn, det = entity_match(gold, pred_t, it["text"], mode_)
            for k, v in enumerate((tp, fp, fn)):
                tot[mode_][k] += v
            if mode_ == "lenient":
                for kind, txt, lab in det:
                    for bucket, key in ((per_label, lab), (per_coarse, coarse_of.get(lab, "OTHER"))):
                        b = bucket.setdefault(key, [0, 0, 0])
                        b[{"TP": 0, "FP": 1, "FN": 2}[kind]] += 1
                rows.append({"id": it["id"], "text": it["text"], "gold": it["entities"], "predicted": pred,
                             "matches": [{"result": k, "text": t, "label": l} for k, t, l in det]})
    strict, lenient = prf(*tot["strict"]), prf(*tot["lenient"])
    st = latency_stats(lat)
    r.metric("entity_precision_strict", strict["precision"], "0-1", "same label and exact span")
    r.metric("entity_recall_strict", strict["recall"], "0-1")
    r.metric("entity_f1_strict", strict["f1"], "0-1")
    r.metric("entity_precision_lenient", lenient["precision"], "0-1", "same label and overlapping span")
    r.metric("entity_recall_lenient", lenient["recall"], "0-1")
    r.metric("entity_f1_lenient", lenient["f1"], "0-1")
    r.metric("extraction_success_rate", round(sum(1 for p in preds if p) / len(preds), 3), "0-1", "sentences with at least one entity")
    r.metric("inference_latency_ms", st.get("avg_ms"), "ms", f"per sentence ({'service, includes HTTP' if 'http' in r.location else 'in-process'})")
    r.details.update({"per_label": {k: prf(*v) for k, v in sorted(per_label.items())}, "per_category": {k: prf(*v) for k, v in sorted(per_coarse.items())},
                      "sentences": rows, "gold_entities": tot["strict"][0] + tot["strict"][2], "model_labels": labels,
                      "dataset_provenance": ds["provenance"]})
    r.matrix = {"quality": f"F1 {lenient['f1']:.2f} (lenient) / {strict['f1']:.2f} (strict)", "precision": lenient["precision"],
                "recall": lenient["recall"], "f1": lenient["f1"], "latency_ms": st.get("avg_ms", NOT_EVALUATED)}
    r.notes.append("Matrix shows lenient (overlap) scores; strict exact-span scores are in the details.")
    say(f"      lenient P {lenient['precision']:.2f} R {lenient['recall']:.2f} F1 {lenient['f1']:.2f} | strict F1 {strict['f1']:.2f}", "dim")
    r.status = "WORKING"
    return r
