"""Generative LLM evaluation through Ollama: every installed Qwen3/Qwen3.5 model, plus the configured
production LLM as a baseline. Nothing is downloaded; models that are not installed are reported as such.

Metrics: availability, inference success rate, latency (min/avg/max), tokens/s (Ollama eval_count/eval_duration),
VRAM + GPU utilisation during generation (nvidia-smi sampling), Ollama resident memory, response consistency
(mean pairwise InLegal-SBERT cosine of repeated answers at temperature 0.7), factual correctness against
verified reference facts (automatic keyword check), and RAG citation correctness through the AI service.
Human-rated relevance is NOT EVALUATED unless datasets/human_ratings.json exists.
"""
from __future__ import annotations

import json
import time

from metrics.metric_calculator import NOT_EVALUATED, NA, fact_score, latency_stats, mean

from .common import DATASETS, GpuSampler, Result, env, http_json, load_dataset, port_open, say, select

TARGET_QWEN = ["qwen3:4b", "qwen3.5:4b", "qwen3:8b", "qwen3.5:8b"]


def _chat(url: str, model: str, prompt: str, temperature: float, num_predict: int, seed: int = 7) -> dict:
    body = {"model": model, "stream": False, "keep_alive": "2m",
            "messages": [{"role": "system", "content": "You are an Indian legal assistant. Answer accurately and concisely."},
                         {"role": "user", "content": prompt}],
            "options": {"temperature": temperature, "num_ctx": 4096, "num_predict": num_predict, "seed": seed}}
    if model.startswith("qwen3"):
        body["think"] = False  # thinking tokens would dominate latency and the answer budget
    t0 = time.perf_counter()
    out = http_json(f"{url}/api/chat", body, timeout=600)
    wall = (time.perf_counter() - t0) * 1000
    ec, ed = out.get("eval_count") or 0, out.get("eval_duration") or 0
    return {"text": (out.get("message") or {}).get("content", "").strip(), "latency_ms": wall,
            "tokens": ec, "tokens_per_s": (ec / (ed / 1e9)) if ed else None, "load_ms": (out.get("load_duration") or 0) / 1e6}


def _consistency(texts: list[str]) -> float | None:
    if len(texts) < 2:
        return None
    from . import sbert_evaluator

    import numpy as np

    m = sbert_evaluator.load_model()
    v = np.array(m.encode(texts, normalize_embeddings=True))
    sims = [float(v[i] @ v[j]) for i in range(len(v)) for j in range(i + 1, len(v))]
    return sum(sims) / len(sims)


def _evaluate_model(url: str, model: str, role: str, mode: str, ds: dict) -> Result:
    key = "llm_" + model.replace(":", "_").replace(".", "_")
    r = Result(key=key, name=model, role=role, model=model, location="Ollama (local, GGUF Q4_K_M)")
    items = select(ds["items"], ds.get("quick_ids"), mode)
    lat, tps, rows, scores = [], [], [], []
    ok = 0
    # warm-up so the first measured latency is not a cold model load
    try:
        w = _chat(url, model, "Reply with the single word: ready", 0, 5)
        r.details["cold_load_ms"] = round(w["load_ms"], 0)
    except Exception as e:
        r.status = "FAILED"
        r.error(f"model failed to load/respond: {e}")
        return r
    with GpuSampler() as gpu:
        for it in items:
            try:
                o = _chat(url, model, it["question"], 0.1, 320)
                if len(o["text"]) < 5:
                    raise RuntimeError("empty answer")
                ok += 1
                lat.append(o["latency_ms"])
                if o["tokens_per_s"]:
                    tps.append(o["tokens_per_s"])
                s, hits = fact_score(o["text"], it["facts"])
                scores.append(s)
                rows.append({"id": it["id"], "category": it["category"], "question": it["question"], "answer": o["text"],
                             "latency_ms": round(o["latency_ms"]), "tokens": o["tokens"], "tokens_per_s": round(o["tokens_per_s"] or 0, 1),
                             "fact_score": round(s, 3), "facts_found": hits, "facts": it["facts"], "reference": it["source"]})
                say(f"      {it['id']}: {o['latency_ms']/1000:5.1f}s  {o['tokens_per_s'] or 0:5.1f} tok/s  facts {sum(hits)}/{len(hits)}", "dim")
            except Exception as e:
                rows.append({"id": it["id"], "question": it["question"], "error": str(e)})
                r.error(f"{it['id']}: {e}")
        # consistency: same question several times with sampling enabled
        cq = next((i for i in ds["items"] if i["id"] == ds.get("consistency_question")), None)
        reps = 3 if mode == "quick" else 5
        cons_texts = []
        if cq:
            for rep in range(reps):
                try:
                    cons_texts.append(_chat(url, model, cq["question"], 0.7, 120, seed=1000 + rep)["text"])  # distinct seeds: real sampling variation
                except Exception as e:
                    r.error(f"consistency run: {e}")
    try:
        ps = http_json(f"{url}/api/ps", timeout=5).get("models", [])
        mine = next((m for m in ps if m["name"] == model), None)
        if mine:
            r.details["ollama_resident_mb"] = round(mine.get("size", 0) / 2**20)
            r.details["ollama_vram_mb"] = round(mine.get("size_vram", 0) / 2**20)
            r.details["gpu_offload_pct"] = round(100 * mine.get("size_vram", 0) / max(1, mine.get("size", 1)), 1)
    except Exception:
        pass
    n = len(items)
    st = latency_stats(lat)
    cons = None
    try:
        cons = _consistency(cons_texts)
    except Exception as e:
        r.error(f"consistency scoring failed: {e}")
    fact = mean(scores)
    r.metric("inference_success_rate", round(ok / n, 3) if n else None, "", f"{ok}/{n} questions answered")
    r.metric("latency_avg_ms", st.get("avg_ms"), "ms")
    r.metric("latency_min_ms", st.get("min_ms"), "ms")
    r.metric("latency_max_ms", st.get("max_ms"), "ms")
    r.metric("tokens_per_second", round(mean(tps), 1) if tps else None, "tok/s", "Ollama eval_count / eval_duration")
    r.metric("factual_correctness", round(fact, 3) if fact is not None else None, "0-1",
             "share of verified reference facts present in the answer (automatic keyword check, not a human rating)")
    r.metric("response_consistency", round(cons, 3) if cons is not None else None, "cosine",
             f"mean pairwise InLegal-SBERT similarity of {len(cons_texts)} answers to the same question at temperature 0.7")
    gs = gpu.summary()
    r.metric("gpu_peak_vram_mb", gs.get("peak_vram_mb"), "MB", "whole GPU, sampled during generation")
    r.metric("gpu_avg_utilisation_pct", gs.get("avg_util_pct"), "%")
    r.metric("ollama_memory_mb", r.details.get("ollama_resident_mb"), "MB", f"{r.details.get('gpu_offload_pct', '?')}% on GPU")
    ratings = DATASETS / "human_ratings.json"
    if ratings.exists():
        hr = json.loads(ratings.read_text(encoding="utf-8")).get(model, {})
        vals = [v for v in hr.values() if isinstance(v, (int, float))]
        r.metric("human_rated_relevance", round(sum(vals) / len(vals), 2) if vals else None, "1-5", f"{len(vals)} human ratings")
    else:
        r.metric("human_rated_relevance", NOT_EVALUATED, "", "requires a human reviewer: fill the 'LLM rating sheet' in the Excel report and save as datasets/human_ratings.json")
    r.details.update({"answers": rows, "consistency_answers": cons_texts, "latency": st, "gpu": gs})
    if cons_texts and len(set(cons_texts)) == 1:
        r.notes.append(f"All {len(cons_texts)} consistency answers were word-for-word identical even with different sampling seeds at temperature 0.7 "
                       "(the model is highly confident on this short factual question), so consistency is exactly 1.0.")
    r.matrix = {"quality": f"facts {fact:.0%}" if fact is not None else NOT_EVALUATED, "precision": NA, "recall": NA, "f1": NA,
                "latency_ms": st.get("avg_ms", NOT_EVALUATED)}
    r.status = "WORKING" if ok == n else ("PARTIAL" if ok else "FAILED")
    return r


DECLINE_PHRASES = ("cannot provide", "can't provide", "not mentioned in the provided sources", "do not contain sufficient information",
                   "does not contain", "not available in the", "no information", "unable to answer", "cannot answer", "not found in the")


def _rag(mode: str) -> dict:
    """RAG citation correctness through the running AI service, on real judgments in the public knowledge base."""
    e = env()
    if not port_open(8000):
        return {"status": NOT_EVALUATED, "reason": "AI service not running (start-nyayamitra.bat starts it)"}
    ds = load_dataset("retrieval_ground_truth")
    items = [i for i in select(ds["items"], ds.get("quick_ids"), mode) if i.get("split", "test") == "test"]
    out, correct, answerable, abst_ok, unans, flag_refused, false_decline = [], 0, 0, 0, 0, 0, 0
    for it in items:
        try:
            ans = http_json("http://127.0.0.1:8000/query", {"question": it["query"], "scope": {"include_public": True, "include_private": False}},
                            {"x-internal-token": e.get("INTERNAL_SERVICE_TOKEN", "")}, timeout=600)
            v = ans["verification"]
            cited = {ans["sources"][i - 1].get("source_url") for i in v.get("cited_sources", []) if 0 < i <= len(ans["sources"])}
            rel = set(it["relevant_urls"])
            if rel:
                answerable += 1
                ok = bool(cited & rel)
                correct += ok
                # sufficiency guard error: an answerable question that the pipeline declined
                false_decline += bool(v.get("refused")) or (any(p in ans["answer"].lower() for p in DECLINE_PHRASES) and not cited)
            else:
                unans += 1
                declined = any(p in ans["answer"].lower() for p in DECLINE_PHRASES)
                ok = bool(v.get("refused")) or (declined and not cited)
                abst_ok += ok
                flag_refused += bool(v.get("refused"))
            out.append({"id": it["id"], "query": it["query"], "expected": it["case"], "cited_urls": sorted(x for x in cited if x),
                        "correct": ok, "groundedness": v.get("groundedness"), "warnings": v.get("warnings"), "answer": ans["answer"][:600],
                        "latency_ms": (ans.get("llm") or {}).get("latency_ms")})
        except Exception as ex:
            out.append({"id": it["id"], "error": str(ex)})
    return {"status": "EVALUATED", "citation_accuracy": round(correct / answerable, 3) if answerable else None,
            "abstention_accuracy": round(abst_ok / unans, 3) if unans else None, "pipeline_refused_flag": f"{flag_refused}/{unans}", "incorrectly_declined_answerable": round(false_decline / answerable, 3) if answerable else None, "split": "test", "answerable": answerable, "unanswerable": unans, "rows": out,
            "note": "Citation correct = at least one cited source is the expected real judgment (by Indian Kanoon URL). Abstention correct = the pipeline refused, or the answer explicitly declines and cites nothing. Uses the production LLM configured in .env."}


def evaluate(mode: str) -> list[Result]:
    e = env()
    url = e.get("OLLAMA_URL", "http://127.0.0.1:11434")
    ds = load_dataset("legal_questions")
    results: list[Result] = []
    if not port_open(11434):
        for m in ("qwen3.5:4b", "qwen3:8b"):
            r = Result(key="llm_" + m.replace(":", "_").replace(".", "_"), name=m, role="Legal chatbot LLM", model=m, status="NOT EVALUATED")
            r.error("Ollama is not running on port 11434")
            results.append(r)
        return results
    installed = [m["name"] for m in http_json(f"{url}/api/tags", timeout=10).get("models", [])]
    qwens = [m for m in installed if m.split(":")[0] in ("qwen3", "qwen3.5")]
    for m in qwens:
        say(f"   LLM {m} (Qwen, installed)")
        results.append(_evaluate_model(url, m, "Legal chatbot LLM (Qwen)", mode, ds))
    # report requested-but-missing sizes explicitly
    for size in ("4b", "8b"):
        if not any(q.endswith(":" + size) for q in qwens):
            r = Result(key=f"llm_qwen_{size}", name=f"Qwen3 {size.upper()}", role="Legal chatbot LLM (Qwen)", model=f"qwen3:{size}", status="NOT INSTALLED")
            r.notes.append(f"No Qwen3/Qwen3.5 {size.upper()} model is installed in Ollama (installed: {', '.join(installed)}). Not downloaded during evaluation.")
            results.append(r)
    prod = e.get("LLM_MODEL", "llama3.1:latest")
    if prod in installed and prod not in qwens:
        say(f"   LLM {prod} (production model configured in .env, baseline)")
        pr = _evaluate_model(url, prod, "Production LLM (baseline)", mode, ds)
        say("   RAG citation correctness (production pipeline, real judgments)")
        pr.details["rag"] = _rag(mode)
        rag = pr.details["rag"]
        pr.metric("rag_citation_accuracy", rag.get("citation_accuracy", NOT_EVALUATED), "0-1", rag.get("note", rag.get("reason", "")))
        pr.metric("rag_incorrectly_declined_answerable", rag.get("incorrectly_declined_answerable", NOT_EVALUATED), "0-1", "answerable test questions the sufficiency guard declined (lower is better)")
        pr.metric("rag_abstention_accuracy", rag.get("abstention_accuracy", NOT_EVALUATED), "0-1", f"unanswerable question declined (answer level); pipeline refused flag set {rag.get('pipeline_refused_flag', '?')}")
        results.append(pr)
    # free VRAM: unload Qwen so the production model can load on demand again
    for m in qwens:
        try:
            http_json(f"{url}/api/generate", {"model": m, "keep_alive": 0}, timeout=30)
        except Exception:
            pass
    return results
