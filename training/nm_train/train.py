"""LoRA / QLoRA supervised fine-tuning with TRL, sized for an RTX 4050 (6 GB).

  python -m nm_train.train --config configs/smoke_qwen05b.yaml [--unload-ollama]

Guards:
  * refuses to start while Ollama holds a model in VRAM (pass --unload-ollama to evict it);
  * prompt/completion datasets → loss on the completion only (TRL `completion_only_loss`);
  * gradient checkpointing, batch 1 + accumulation, 4-bit NF4 base weights for QLoRA.
Outputs: training/outputs/<run>/{adapter, checkpoints, train_report.json}
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import yaml

from .common import OUT_DIR, TRAIN_DIR, ollama_loaded_models, read_jsonl, unload_ollama


def load_cfg(path: str) -> dict:
    p = Path(path)
    if not p.is_absolute():
        p = TRAIN_DIR / p
    return yaml.safe_load(p.read_text(encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--unload-ollama", action="store_true")
    a = ap.parse_args()
    cfg = load_cfg(a.config)

    loaded = ollama_loaded_models()
    if loaded:
        if not a.unload_ollama:
            raise SystemExit(f"Ollama has {[m['name'] for m in loaded]} in VRAM. Stop it or pass --unload-ollama.")
        unload_ollama()
        time.sleep(2)

    import torch
    from datasets import Dataset
    from peft import LoraConfig
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    from trl import SFTConfig, SFTTrainer

    if not torch.cuda.is_available():
        raise SystemExit("CUDA GPU required for training")
    data_dir = TRAIN_DIR / cfg["data_dir"]
    cols = ["prompt", "completion"]
    train = Dataset.from_list([{k: r[k] for k in cols} for r in read_jsonl(data_dir / "train.jsonl")])
    val_rows = read_jsonl(data_dir / "val.jsonl")
    val = Dataset.from_list([{k: r[k] for k in cols} for r in val_rows]) if val_rows else None

    run = cfg["run_name"]
    out = OUT_DIR / run
    out.mkdir(parents=True, exist_ok=True)
    tok = AutoTokenizer.from_pretrained(cfg["base_model"])
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    quant = None
    if cfg.get("method", "qlora") == "qlora":
        quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
                                   bnb_4bit_compute_dtype=torch.bfloat16)
    torch.cuda.reset_peak_memory_stats()
    model = AutoModelForCausalLM.from_pretrained(cfg["base_model"], quantization_config=quant, dtype=torch.bfloat16,
                                                 device_map={"": 0}, attn_implementation="sdpa")
    model.config.use_cache = False

    lora = LoraConfig(r=cfg.get("lora_r", 16), lora_alpha=cfg.get("lora_alpha", 32), lora_dropout=cfg.get("lora_dropout", 0.05),
                      target_modules=cfg.get("target_modules", "all-linear"), task_type="CAUSAL_LM")
    steps_per_epoch = max(1, len(train) // (cfg.get("batch_size", 1) * cfg.get("grad_accum", 8)))
    total_steps = cfg.get("max_steps", -1) if cfg.get("max_steps", -1) > 0 else steps_per_epoch * cfg.get("epochs", 1)
    args = SFTConfig(
        output_dir=str(out / "checkpoints"), run_name=run,
        num_train_epochs=cfg.get("epochs", 1), max_steps=cfg.get("max_steps", -1),
        per_device_train_batch_size=cfg.get("batch_size", 1), gradient_accumulation_steps=cfg.get("grad_accum", 8),
        learning_rate=cfg.get("lr", 2e-4), lr_scheduler_type="cosine", warmup_steps=max(1, int(0.05 * total_steps)),  # warmup_ratio was removed in transformers 5
        max_length=cfg.get("max_length", 1024), gradient_checkpointing=True, bf16=True,
        optim="paged_adamw_8bit" if quant else "adamw_torch", logging_steps=cfg.get("logging_steps", 5),
        eval_strategy="epoch" if val is not None else "no", save_strategy="epoch", save_total_limit=2,
        completion_only_loss=True, packing=False, report_to=[], seed=cfg.get("seed", 13),
    )
    trainer = SFTTrainer(model=model, args=args, train_dataset=train, eval_dataset=val, processing_class=tok, peft_config=lora)
    t0 = time.time()
    result = trainer.train()
    metrics = {**result.metrics}
    if val is not None:
        metrics.update(trainer.evaluate())
    adapter_dir = out / "adapter"
    trainer.model.save_pretrained(str(adapter_dir))
    tok.save_pretrained(str(adapter_dir))
    trainable = sum(p.numel() for p in trainer.model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in trainer.model.parameters())
    report = {
        "run": run, "base_model": cfg["base_model"], "method": cfg.get("method", "qlora"), "data_dir": cfg["data_dir"],
        "train_examples": len(train), "val_examples": len(val) if val is not None else 0,
        "trainable_params": trainable, "total_params": total, "trainable_pct": round(100 * trainable / total, 3),
        "metrics": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in metrics.items()},
        "peak_vram_mb": round(torch.cuda.max_memory_allocated() / 2**20), "seconds": round(time.time() - t0, 1),
        "adapter_dir": str(adapter_dir), "config": cfg,
        "log_history": trainer.state.log_history,
    }
    (out / "train_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in ("log_history", "config")}, indent=2))


if __name__ == "__main__":
    main()
