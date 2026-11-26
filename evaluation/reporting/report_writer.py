"""Report generation: JSON (raw), Excel (matrix + details + human rating sheet), HTML dashboard (self-contained,
inline SVG charts, works offline), PDF (college project review). Values that could not be measured are written
as NOT EVALUATED / N/A, never as zero."""
from __future__ import annotations

import html
import json
import math
from datetime import datetime
from pathlib import Path

NE, NA = "NOT EVALUATED", "N/A"
GOLD, IVORY, GRAPHITE, OBSIDIAN = "#D4B77C", "#F3EEE3", "#16171B", "#0B0B0D"
STATUS_COLOUR = {"WORKING": "#7FB59A", "PARTIAL": "#D9A35A", "FAILED": "#D27A6C", "NOT INSTALLED": "#8A857B", "NOT EVALUATED": "#8A857B"}
MATRIX_COLS = [("model", "Model"), ("status", "Status"), ("quality", "Accuracy / Quality"), ("precision", "Precision"),
               ("recall", "Recall"), ("f1", "F1"), ("latency_ms", "Latency (ms)")]


def _num(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not (isinstance(v, float) and math.isnan(v)) else None


def _fmt(v) -> str:
    if v is None:
        return NE
    if isinstance(v, float):
        return f"{v:.3f}" if v < 10 else f"{v:,.0f}"
    if isinstance(v, int):
        return f"{v:,}"
    return str(v)


def _fmt_lat(v) -> str:
    return (f"{v:,.1f}" if v < 10 else f"{v:,.0f}") if _num(v) is not None else _fmt(v)


def matrix_rows(results: list[dict]) -> list[dict]:
    rows = []
    for r in results:
        if r["key"] == "hardware":
            continue
        m = r["matrix"]
        rows.append({"model": r["name"], "role": r["role"], "status": r["status"], **{k: m.get(k, NE) for k in ("quality", "precision", "recall", "f1", "latency_ms")}})
    return rows


def summary(results: list[dict]) -> dict:
    comps = [r for r in results if r["key"] != "hardware"]
    lats = [_num(r["matrix"].get("latency_ms")) for r in comps]
    lats = [x for x in lats if x is not None]
    peak = None
    for r in comps:
        g = (r.get("details") or {}).get("gpu") or {}
        if g.get("peak_vram_mb"):
            peak = max(peak or 0, g["peak_vram_mb"])
    hw = next((r for r in results if r["key"] == "hardware"), {})
    return {"total": len(comps), "working": sum(r["status"] == "WORKING" for r in comps), "partial": sum(r["status"] == "PARTIAL" for r in comps),
            "failed": sum(r["status"] == "FAILED" for r in comps), "missing": sum(r["status"] == "NOT INSTALLED" for r in comps),
            "not_evaluated": sum(r["status"] == "NOT EVALUATED" for r in comps),
            "avg_latency_ms": round(sum(lats) / len(lats), 1) if lats else None, "gpu_peak_vram_mb": peak,
            "gpu_total_mb": ((hw.get("details") or {}).get("gpu") or {}).get("vram_total_mb"),
            "errors": sum(len(r["errors"]) for r in comps)}


# ------------------------------------------------------------------ JSON
def write_json(run: dict, out: Path) -> Path:
    p = out / "evaluation_results.json"
    p.write_text(json.dumps(run, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    hist = out / "history"
    hist.mkdir(exist_ok=True)
    (hist / f"evaluation_{run['started'].replace(':', '').replace('-', '')[:15]}.json").write_text(json.dumps(run, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
    return p


# ------------------------------------------------------------------ Excel
def write_excel(run: dict, out: Path) -> Path:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    head_fill, head_font = PatternFill("solid", fgColor="1C1D22"), Font(bold=True, color="D4B77C")
    thin = Border(*(Side(style="thin", color="2A2B31"),) * 4)

    def sheet(ws, header: list[str], rows: list[list], widths: list[int] | None = None):
        ws.append(header)
        for c in ws[1]:
            c.fill, c.font, c.alignment = head_fill, head_font, Alignment(wrap_text=True, vertical="center")
        for row in rows:
            ws.append([v if isinstance(v, (int, float)) and not isinstance(v, bool) else (str(v) if v is not None else NE) for v in row])
        for row in ws.iter_rows(min_row=2):
            for c in row:
                c.alignment, c.border = Alignment(wrap_text=True, vertical="top"), thin
        for i, w in enumerate(widths or [], 1):
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"

    ws = wb.active
    ws.title = "Evaluation matrix"
    sheet(ws, [h for _, h in MATRIX_COLS] + ["Role"], [[r[k] for k, _ in MATRIX_COLS] + [r["role"]] for r in matrix_rows(run["results"])],
          [26, 16, 34, 12, 12, 12, 14, 40])
    for row in ws.iter_rows(min_row=2):
        col = STATUS_COLOUR.get(row[1].value, "8A857B").lstrip("#")
        row[1].fill = PatternFill("solid", fgColor=col)
        row[1].font = Font(bold=True, color="0B0B0D")
    s = run["summary"]
    ws2 = wb.create_sheet("Summary")
    sheet(ws2, ["Item", "Value"], [["Project", "NyāyaMitra 2.0 — AI Legal Assistant"], ["Evaluation date", run["started"]], ["Mode", run["mode"]],
                                    ["Duration (s)", run["duration_s"]], ["Components evaluated", s["total"]], ["Working", s["working"]],
                                    ["Partial", s["partial"]], ["Failed", s["failed"]], ["Not installed", s["missing"]],
                                    ["Average latency (ms)", s["avg_latency_ms"]], ["Peak GPU VRAM (MB)", s["gpu_peak_vram_mb"]]], [30, 50])
    ws3 = wb.create_sheet("All metrics")
    rows = []
    for r in run["results"]:
        for k, m in r["metrics"].items():
            rows.append([r["name"], r["status"], k, m["value"], m["unit"], m["note"]])
    sheet(ws3, ["Component", "Status", "Metric", "Value", "Unit", "Note"], rows, [24, 14, 34, 18, 12, 70])
    hw = next((r for r in run["results"] if r["key"] == "hardware"), None)
    if hw:
        ws4 = wb.create_sheet("Hardware")
        flat = []
        for k, v in hw["details"].items():
            flat.append([k, json.dumps(v) if isinstance(v, (dict, list)) else v])
        sheet(ws4, ["Property", "Value"], flat, [26, 90])
    # LLM answers + human rating sheet
    llm_rows, rate_rows = [], []
    for r in run["results"]:
        for a in (r.get("details") or {}).get("answers", []):
            llm_rows.append([r["name"], a.get("id"), a.get("category"), a.get("question"), a.get("answer", a.get("error")), a.get("latency_ms"),
                             a.get("tokens_per_s"), a.get("fact_score"), a.get("reference")])
            rate_rows.append([r["name"], a.get("id"), a.get("question"), a.get("answer", ""), "", ""])
    if llm_rows:
        sheet(wb.create_sheet("LLM answers"), ["Model", "Q", "Category", "Question", "Answer", "Latency ms", "Tok/s", "Fact score", "Reference"],
              llm_rows, [16, 6, 16, 50, 80, 11, 9, 10, 40])
        sheet(wb.create_sheet("LLM rating sheet"), ["Model", "Q", "Question", "Answer", "Relevance (1-5, human)", "Reviewer comment"],
              rate_rows, [16, 6, 50, 80, 18, 40])
    for r in run["results"]:
        d = r.get("details") or {}
        if r["key"] == "opennyai_ner" and d.get("per_label"):
            sheet(wb.create_sheet("NER per label"), ["Label", "Precision", "Recall", "F1", "TP", "FP", "FN"],
                  [[k, v["precision"], v["recall"], v["f1"], v["tp"], v["fp"], v["fn"]] for k, v in d["per_label"].items()], [16, 11, 11, 11, 8, 8, 8])
        if r["key"] == "paddleocr" and d.get("samples"):
            sheet(wb.create_sheet("OCR samples"), ["Sample", "Type", "CER", "WER", "Completeness", "Latency ms", "Confidence"],
                  [[s.get("id"), s.get("sample", s.get("skipped", s.get("error"))), s.get("cer"), s.get("wer"), s.get("completeness"), s.get("latency_ms"), s.get("confidence")] for s in d["samples"]],
                  [8, 50, 10, 10, 13, 11, 11])
        if r["key"] == "inlegalbert" and d.get("per_class"):
            sheet(wb.create_sheet("InLegalBERT probe"), ["Class", "Precision", "Recall", "F1", "Support"],
                  [[k, v["precision"], v["recall"], v["f1"], v["support"]] for k, v in d["per_class"].items()], [20, 11, 11, 11, 9])
    p = out / "evaluation_matrix.xlsx"
    wb.save(p)
    return p


# ------------------------------------------------------------------ SVG charts
def _bar_chart(title: str, labels: list[str], series: list[tuple[str, list, str]], vmax: float | None = None, log: bool = False,
               unit: str = "", width: int = 560) -> str:
    rows = len(labels)
    if not rows:
        return ""
    bar_h, gap, left, top = 14, 10, 170, 34
    group_h = bar_h * len(series) + gap
    height = top + rows * group_h + 34
    vals = [v for _, vs, _ in series for v in vs if _num(v) is not None]
    vmax = vmax or (max(vals) if vals else 1) or 1
    scale = (lambda v: math.log10(max(v, 1)) / math.log10(max(vmax, 10))) if log else (lambda v: v / vmax)
    plot_w = width - left - 70
    out = [f'<svg viewBox="0 0 {width} {height}" class="chart" role="img" aria-label="{html.escape(title)}">',
           f'<text x="0" y="16" class="ct">{html.escape(title)}</text>']
    for i, lab in enumerate(labels):
        y0 = top + i * group_h
        out.append(f'<text x="{left - 10}" y="{y0 + group_h / 2}" text-anchor="end" class="cl">{html.escape(lab[:26])}</text>')
        for j, (_, vs, colour) in enumerate(series):
            v = vs[i]
            y = y0 + j * bar_h
            if _num(v) is None:
                out.append(f'<text x="{left + 4}" y="{y + bar_h - 3}" class="cn">{html.escape(str(v or NE))}</text>')
                continue
            w = max(2, scale(v) * plot_w)
            txt = f"{v:,.0f}{unit}" if (log or v >= 10) else f"{v:.2f}{unit}"
            out.append(f'<rect x="{left}" y="{y + 1}" width="{w:.1f}" height="{bar_h - 3}" rx="3" fill="{colour}"/>'
                       f'<text x="{left + w + 6}" y="{y + bar_h - 3}" class="cv">{txt}</text>')
    lx = left
    for name, _, colour in series:
        out.append(f'<rect x="{lx}" y="{height - 16}" width="10" height="10" rx="2" fill="{colour}"/><text x="{lx + 14}" y="{height - 7}" class="cl">{html.escape(name)}</text>')
        lx += 14 + 7 * len(name) + 20
    if log:
        out.append(f'<text x="{width}" y="{height - 7}" text-anchor="end" class="cn">log scale</text>')
    out.append("</svg>")
    return "".join(out)


def _charts(run: dict) -> list[str]:
    res = {r["key"]: r for r in run["results"]}
    comps = [r for r in run["results"] if r["key"] != "hardware" and _num(r["matrix"].get("latency_ms")) is not None]
    charts = [_bar_chart("Inference latency per component (ms)", [r["name"] for r in comps],
                         [("avg latency", [r["matrix"]["latency_ms"] for r in comps], GOLD)], log=True, unit=" ms")]
    q_labels, p1, r5, mrr = [], [], [], []
    for key, label, src in (("inlegal_sbert", "InLegal-SBERT", None), ("chromadb", "ChromaDB (real judgments)", "production"), ("chromadb", "ChromaDB (temp DB)", "temporary_db")):
        r = res.get(key)
        if not r:
            continue
        d = r["details"].get(src, {}) if src else {k: v["value"] for k, v in r["metrics"].items()}
        if src is None:
            d = {"precision_at_1": r["metrics"].get("precision_at_1", {}).get("value"), "recall_at_5": r["metrics"].get("recall_at_5", {}).get("value"),
                 "mrr": r["metrics"].get("mrr", {}).get("value")}
        if d.get("mrr") is None:
            continue
        q_labels.append(label), p1.append(d.get("precision_at_1")), r5.append(d.get("recall_at_5")), mrr.append(d.get("mrr"))
    if q_labels:
        charts.append(_bar_chart("Retrieval quality", q_labels, [("Precision@1", p1, GOLD), ("Recall@5", r5, "#8FB8A8"), ("MRR", mrr, "#B79AD6")], vmax=1))
    ner = res.get("opennyai_ner")
    if ner and ner["details"].get("per_category"):
        pc = ner["details"]["per_category"]
        charts.append(_bar_chart("OpenNyAI NER F1 by entity category (lenient)", list(pc.keys()), [("F1", [v["f1"] for v in pc.values()], GOLD)], vmax=1))
    ocr = res.get("paddleocr")
    if ocr:
        smp = [s for s in ocr["details"].get("samples", []) if _num(s.get("cer")) is not None]
        if smp:
            charts.append(_bar_chart("PaddleOCR error rates per sample (lower is better)", [f"{s['id']}: {s['sample'][:20]}" for s in smp],
                                     [("CER", [s["cer"] for s in smp], GOLD), ("WER", [s["wer"] for s in smp], "#D27A6C")], vmax=max(0.2, max(s["wer"] for s in smp))))
    llms = [r for r in run["results"] if r["key"].startswith("llm_") and r["status"] in ("WORKING", "PARTIAL")]
    if llms:
        charts.append(_bar_chart("LLM throughput and factual correctness", [r["name"] for r in llms],
                                 [("tokens/s", [r["metrics"]["tokens_per_second"]["value"] for r in llms], GOLD)], unit=" tok/s"))
        charts.append(_bar_chart("LLM factual correctness & consistency (0-1)", [r["name"] for r in llms],
                                 [("facts", [r["metrics"]["factual_correctness"]["value"] for r in llms], GOLD),
                                  ("consistency", [r["metrics"]["response_consistency"]["value"] for r in llms], "#8FB8A8")], vmax=1))
    return [c for c in charts if c]


# ------------------------------------------------------------------ HTML
def write_html(run: dict, out: Path) -> Path:
    s = run["summary"]
    e = html.escape
    hw = next((r for r in run["results"] if r["key"] == "hardware"), {"details": {}})
    hd = hw.get("details", {})
    g = hd.get("gpu") or {}

    def card(label, value, sub=""):
        cls = "sv svs" if str(value) == NE else "sv"
        return f'<div class="stat"><div class="sl">{e(label)}</div><div class="{cls}">{e(str(value))}</div><div class="ss">{e(sub)}</div></div>'

    def badge(st):
        return f'<span class="badge" style="background:{STATUS_COLOUR.get(st, "#8A857B")}">{e(st)}</span>'

    mrows = "".join(f"<tr><td><b>{e(r['model'])}</b><div class='dim'>{e(r['role'])}</div></td><td>{badge(r['status'])}</td>"
                    + "".join(f"<td class='{'ne' if str(r[k]) in (NE, NA) else ''}'>{e(_fmt_lat(r[k]) if k == 'latency_ms' else _fmt(r[k]))}</td>" for k in ("quality", "precision", "recall", "f1", "latency_ms")) + "</tr>"
                    for r in matrix_rows(run["results"]))
    cards = []
    for r in run["results"]:
        if r["key"] == "hardware":
            continue
        mets = "".join(f"<tr><td>{e(k.replace('_', ' '))}</td><td class='{'ne' if str(m['value']) in (NE, NA) else 'v'}'>{e(_fmt(m['value']))} <span class='dim'>{e(m['unit'])}</span></td><td class='dim'>{e(m['note'])}</td></tr>"
                       for k, m in r["metrics"].items())
        errs = "".join(f"<li>{e(x)}</li>" for x in r["errors"])
        notes = "".join(f"<li>{e(x)}</li>" for x in r["notes"])
        cards.append(f"""<section class="card"><div class="ch"><div><div class="eyebrow">{e(r['role'])}</div><h3>{e(r['name'])}</h3>
<div class="dim mono">{e(r['model'])}</div></div>{badge(r['status'])}</div>
{f'<table class="mt">{mets}</table>' if mets else ''}
{f'<div class="notes"><b>Notes</b><ul>{notes}</ul></div>' if notes else ''}
{f'<div class="errs"><b>Errors</b><ul>{errs}</ul></div>' if errs else ''}
<div class="dim small">evaluated in {r['seconds']:.1f} s · {e(r['location'])}</div></section>""")
    charts = "".join(f'<div class="panel">{c}</div>' for c in _charts(run))
    llm = next((r for r in run["results"] if r["key"].startswith("llm_") and r["details"].get("answers")), None)
    answers = ""
    for r in run["results"]:
        for a in (r.get("details") or {}).get("answers", [])[:10]:
            if "answer" in a:
                answers += f"<tr><td class='mono'>{e(r['name'])}</td><td>{e(a['question'][:160])}</td><td>{e(a['answer'][:420])}</td><td>{a['fact_score']:.2f}</td><td>{a['latency_ms']:,}</td></tr>"
    doc = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NyāyaMitra 2.0 — AI Model Evaluation</title>
<style>
:root{{--gold:{GOLD};--ivory:{IVORY};--graphite:{GRAPHITE};--ob:{OBSIDIAN};--mist:#A39D91;--dim:#6E6A62;--edge:#2A2B31}}
*{{box-sizing:border-box}} body{{margin:0;background:radial-gradient(1200px 600px at 85% -10%,rgba(212,183,124,.08),transparent 60%),var(--ob);color:var(--ivory);font:14px/1.5 "Segoe UI",system-ui,sans-serif}}
.wrap{{max-width:1320px;margin:0 auto;padding:32px 20px 60px}} h1{{font:600 38px Georgia,serif;margin:4px 0}} h2{{font:600 24px Georgia,serif;margin:36px 0 12px}} h3{{font:600 20px Georgia,serif;margin:2px 0}}
.eyebrow{{font:11px Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--gold)}} .dim{{color:var(--mist)}} .small{{font-size:12px}} .mono{{font-family:Consolas,monospace;font-size:12px}}
.stats{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:20px}}
.stat,.card,.panel{{background:linear-gradient(180deg,rgba(28,29,34,.85),rgba(20,21,24,.85));border:1px solid rgba(255,255,255,.06);border-radius:16px;box-shadow:0 30px 80px -30px rgba(0,0,0,.8)}}
.stat{{padding:16px}} .sl{{font:11px Consolas,monospace;letter-spacing:.15em;text-transform:uppercase;color:var(--mist)}} .sv{{font:600 30px Georgia,serif;margin-top:6px}} .ss{{color:var(--dim);font-size:12px}} .svs{{font-size:17px;color:var(--mist);padding:8px 0}}
table{{width:100%;border-collapse:collapse}} th,td{{text-align:left;padding:9px 10px;border-bottom:1px solid rgba(255,255,255,.06);vertical-align:top}}
th{{font:11px Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--gold)}} .matrix{{background:rgba(20,21,24,.85);border-radius:16px;overflow-x:auto;border:1px solid rgba(255,255,255,.06)}} .card{{min-width:0}} .mt{{table-layout:fixed;word-break:break-word}}
.ne{{color:var(--dim);font-style:italic}} .v{{color:var(--ivory)}} .badge{{display:inline-block;padding:2px 10px;border-radius:999px;color:#0B0B0D;font:600 11px Segoe UI;white-space:nowrap}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(520px,100%),1fr));gap:16px}} .card{{padding:18px}} .ch{{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:10px}}
.mt td{{padding:6px 8px;font-size:13px}} .notes,.errs{{margin-top:10px;font-size:12.5px}} .errs{{color:#D27A6C}} ul{{margin:4px 0 0 18px;padding:0}}
.panel{{padding:16px}} .chart{{width:100%;height:auto}} .ct{{fill:var(--ivory);font:600 14px Georgia,serif}} .cl{{fill:var(--mist);font:11px Segoe UI}} .cv{{fill:var(--ivory);font:11px Consolas}} .cn{{fill:var(--dim);font:italic 11px Segoe UI}}
.charts{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(460px,100%),1fr));gap:16px}}
@media(max-width:600px){{.grid,.charts{{grid-template-columns:1fr}} h1{{font-size:28px}}}}
</style></head><body><div class="wrap">
<div class="eyebrow">NyāyaMitra 2.0 · AI model evaluation · {e(run['mode'].upper())} MODE</div>
<h1>Model Evaluation Dashboard</h1>
<div class="dim">Run {e(run['started'])} · {run['duration_s']:.0f} s · {e(hd.get('os', ''))} · {e(g.get('name', 'no NVIDIA GPU'))} {e(str(g.get('vram_total_mb', '')))} MB · RAM {e(str(hd.get('ram_total_gb', '?')))} GB</div>
<div class="stats">{card('Components evaluated', s['total'])}{card('Working', s['working'], f"{s['partial']} partial")}{card('Failed', s['failed'])}
{card('Not installed', s['missing'])}{card('Avg inference latency', _fmt(s['avg_latency_ms']) + ' ms', 'mean of component latencies')}
{card('Peak GPU memory', (_fmt(s['gpu_peak_vram_mb']) + ' MB') if s['gpu_peak_vram_mb'] else NE, f"of {s['gpu_total_mb']} MB" if s['gpu_total_mb'] else '')}</div>
<h2>Evaluation matrix</h2>
<div class="matrix"><table><tr>{''.join(f'<th>{h}</th>' for _, h in MATRIX_COLS)}</tr>{mrows}</table></div>
<p class="dim small">Metrics are reported per model type and never merged into one combined “accuracy”. NOT EVALUATED means no valid ground truth or measurement was available; it is never shown as zero.</p>
<h2>Performance charts</h2><div class="charts">{charts}</div>
<h2>Model-by-model results</h2><div class="grid">{''.join(cards)}</div>
{f'<h2>LLM answers (benchmark)</h2><div class="matrix"><table><tr><th>Model</th><th>Question</th><th>Answer</th><th>Facts</th><th>ms</th></tr>{answers}</table></div>' if answers else ''}
<h2>Final summary</h2><div class="panel"><p>{e(run['conclusion'])}</p></div>
<p class="dim small">Raw data: evaluation_results.json · Excel: evaluation_matrix.xlsx · PDF: evaluation_report.pdf · Log: logs/evaluation.log</p>
</div></body></html>"""
    p = out / "evaluation_dashboard.html"
    p.write_text(doc, encoding="utf-8")
    return p


# ------------------------------------------------------------------ PDF
def write_pdf(run: dict, out: Path) -> Path:
    from reportlab.graphics.charts.barcharts import HorizontalBarChart
    from reportlab.graphics.shapes import Drawing, String
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    gold, dark = colors.HexColor("#A8874B"), colors.HexColor("#16171B")
    ss = getSampleStyleSheet()
    # Unicode TrueType fonts (the built-in PDF fonts have no glyph for "ā" in NyāyaMitra)
    body, bold, serif = "Helvetica", "Helvetica-Bold", "Times-Bold"
    try:
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont

        fd = Path("C:/Windows/Fonts")
        if (fd / "arial.ttf").exists() and (fd / "arialbd.ttf").exists():
            pdfmetrics.registerFont(TTFont("NM-Body", str(fd / "arial.ttf")))
            pdfmetrics.registerFont(TTFont("NM-Bold", str(fd / "arialbd.ttf")))
            pdfmetrics.registerFontFamily("NM-Body", normal="NM-Body", bold="NM-Bold", italic="NM-Body", boldItalic="NM-Bold")
            body, bold = "NM-Body", "NM-Bold"
            if (fd / "georgiab.ttf").exists():
                pdfmetrics.registerFont(TTFont("NM-Serif", str(fd / "georgiab.ttf")))
                serif = "NM-Serif"
            else:
                serif = bold
    except Exception:
        pass
    if body == "Helvetica":  # fall back to plain ASCII rather than printing a missing-glyph box
        run = json.loads(json.dumps(run, ensure_ascii=False).replace("ā", "a").replace("Ā", "A"))
    H1 = ParagraphStyle("H1", parent=ss["Title"], fontName=serif, fontSize=24, textColor=dark, spaceAfter=6)
    H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName=serif, fontSize=15, textColor=dark, spaceBefore=12, spaceAfter=6)
    H3 = ParagraphStyle("H3", parent=ss["Heading3"], fontName=serif, fontSize=12, textColor=gold, spaceBefore=8, spaceAfter=3)
    B = ParagraphStyle("B", parent=ss["BodyText"], fontName=body, fontSize=9.5, leading=13)
    S = ParagraphStyle("S", parent=B, fontSize=8, leading=10, textColor=colors.HexColor("#555555"))
    C = ParagraphStyle("C", parent=B, fontSize=8, leading=10)
    CM = ParagraphStyle("CM", parent=B, fontSize=7, leading=9)
    e = html.escape

    def tbl(data, widths, head=True, zebra=True, style=None):
        C_ = style or C
        t = Table([[Paragraph(e(_fmt(c)) if not isinstance(c, Paragraph) else c, C_) if not isinstance(c, Paragraph) else c for c in row] for row in data],
                  colWidths=widths, repeatRows=1 if head else 0)
        st = [("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CCCCCC")), ("VALIGN", (0, 0), (-1, -1), "TOP")]
        if head:
            st += [("BACKGROUND", (0, 0), (-1, 0), dark), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)]
        t.setStyle(TableStyle(st))
        if head:
            for i in range(len(data[0])):
                t._cellvalues[0][i] = Paragraph(f"<font color='white'><b>{e(str(data[0][i]))}</b></font>", C_)
        return t

    s = run["summary"]
    hw = next((r for r in run["results"] if r["key"] == "hardware"), {"details": {}})
    hd, g = hw["details"], hw["details"].get("gpu") or {}
    story = [Paragraph("NyāyaMitra 2.0", H1), Paragraph("AI Model Evaluation Report — Indian Legal Intelligence Platform", H3),
             Paragraph(f"Evaluation date and time: <b>{e(run['started'])}</b> · mode: <b>{e(run['mode'].upper())}</b> · duration {run['duration_s']:.0f} s", B), Spacer(1, 8),
             Paragraph("Executive summary", H2),
             Paragraph(f"{s['total']} AI components were evaluated on the local development machine: <b>{s['working']} working</b>, {s['partial']} partially working, "
                       f"{s['failed']} failed and {s['missing']} not installed. All figures below are actual measurements from this run; where no valid ground truth "
                       f"exists the value is reported as NOT EVALUATED rather than estimated.", B),
             Paragraph("1. Hardware configuration", H2),
             tbl([["Property", "Value"], ["Operating system", hd.get("os")], ["CPU", f"{hd.get('cpu', '?')} ({hd.get('cpu_cores', '?')} cores / {hd.get('cpu_threads', '?')} threads)"],
                  ["System RAM", f"{hd.get('ram_total_gb', '?')} GB ({hd.get('ram_used_pct', '?')}% in use at start)"],
                  ["GPU", f"{g.get('name', 'not detected')} — {g.get('vram_total_mb', '?')} MB VRAM, driver {g.get('driver', '?')}"],
                  ["Python / PyTorch", f"{hd.get('python')} / {hd.get('torch')} (CUDA available: {hd.get('cuda_available')}, runtime {hd.get('cuda_runtime')})"],
                  ["Ollama", f"{hd.get('ollama_version') or 'not running'}; models: {', '.join(hd.get('ollama_models', []) or []) or '-'}"]], [4 * cm, 13 * cm]),
             Paragraph("2. AI models evaluated", H2),
             tbl([["Component", "Model / checkpoint", "Role", "Status"]] + [[r["name"], r["model"], r["role"], r["status"]] for r in run["results"] if r["key"] != "hardware"],
                 [3.2 * cm, 6.3 * cm, 5 * cm, 2.5 * cm]),
             Paragraph("3. Evaluation methodology", H2)]
    for m in run["methodology"]:
        story.append(Paragraph(f"• {e(m)}", B))
    story += [Paragraph("4. Evaluation matrix", H2),
              tbl([[h for _, h in MATRIX_COLS]] + [[_fmt_lat(r[k]) if k == "latency_ms" else r[k] for k, _ in MATRIX_COLS] for r in matrix_rows(run["results"])],
                  [3.0 * cm, 2.2 * cm, 3.6 * cm, 2.0 * cm, 2.0 * cm, 2.0 * cm, 2.2 * cm], style=CM),
              Paragraph("Precision/recall for retrieval components are Precision@1 / Recall@5; NER uses lenient entity matching. Metrics of different model types are not combined.", S)]
    comps = [r for r in run["results"] if r["key"] != "hardware" and _num(r["matrix"].get("latency_ms")) is not None]
    if comps:
        d = Drawing(17 * cm, 1.0 * cm * len(comps) + 50)
        ch = HorizontalBarChart()
        ch.x, ch.y, ch.width, ch.height = 120, 20, 330, 0.9 * cm * len(comps)
        ch.data = [[math.log10(max(1, r["matrix"]["latency_ms"])) for r in comps]]
        ch.categoryAxis.categoryNames = [r["name"][:22] for r in comps]
        ch.valueAxis.valueMin, ch.valueAxis.valueMax = 0, max(ch.data[0]) + 0.5
        ch.valueAxis.labelTextFormat = lambda v: f"{10 ** v:,.0f}"
        ch.bars[0].fillColor = gold
        ch.categoryAxis.labels.fontSize = ch.valueAxis.labels.fontSize = 7
        d.add(ch)
        d.add(String(120, 1.0 * cm * len(comps) + 36, "Latency per component (ms, log scale)", fontName=bold, fontSize=9))
        story += [Spacer(1, 6), d]
    story += [PageBreak(), Paragraph("5. Detailed results per model", H2)]
    for r in run["results"]:
        if r["key"] == "hardware":
            continue
        block = [Paragraph(f"{e(r['name'])} — {e(r['status'])}", H3), Paragraph(f"<i>{e(r['model'])}</i>", S)]
        if r["metrics"]:
            block.append(tbl([["Metric", "Value", "Note"]] + [[k.replace("_", " "), f"{_fmt(m['value'])} {m['unit']}".strip(), m["note"]] for k, m in r["metrics"].items()],
                             [5 * cm, 3.6 * cm, 8.4 * cm]))
        for n in r["notes"]:
            block.append(Paragraph(f"Note: {e(n)}", S))
        for x in r["errors"]:
            block.append(Paragraph(f"<font color='#B04A3A'>Error: {e(x)}</font>", S))
        story.append(KeepTogether(block[:3]))
        story += block[3:]
    story += [Paragraph("6. Performance analysis", H2)] + [Paragraph(f"• {e(x)}", B) for x in run["analysis"]]
    story += [Paragraph("7. Limitations", H2)] + [Paragraph(f"• {e(x)}", B) for x in run["limitations"]]
    story += [Paragraph("8. Conclusion", H2), Paragraph(e(run["conclusion"]), B), Spacer(1, 10),
              Paragraph("Generated automatically by evaluation/run_evaluation.py. Raw data: reports/evaluation_results.json.", S)]

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont(body, 7.5)
        canvas.setFillColor(colors.HexColor("#777777"))
        canvas.drawString(2 * cm, 1.2 * cm, f"NyāyaMitra 2.0 — AI Model Evaluation — {run['started']}")
        canvas.drawRightString(A4[0] - 2 * cm, 1.2 * cm, f"Page {doc.page}")
        canvas.restoreState()

    p = out / "evaluation_report.pdf"
    SimpleDocTemplate(str(p), pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm, topMargin=1.8 * cm, bottomMargin=2 * cm,
                      title="NyāyaMitra 2.0 — AI Model Evaluation Report").build(story, onFirstPage=footer, onLaterPages=footer)
    return p
