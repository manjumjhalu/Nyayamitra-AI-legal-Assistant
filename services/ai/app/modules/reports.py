"""Generic report export (PDF via reportlab, DOCX via python-docx) used by document comparison,
citation verification, timelines and evidence custody reports. Content is supplied by the caller;
this module only lays it out."""
from __future__ import annotations

import io
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape


def _fonts():
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    fd = Path("C:/Windows/Fonts")
    try:
        if (fd / "arial.ttf").exists() and (fd / "arialbd.ttf").exists():
            if "NM-Body" not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont("NM-Body", str(fd / "arial.ttf")))
                pdfmetrics.registerFont(TTFont("NM-Bold", str(fd / "arialbd.ttf")))
                from reportlab.lib.fonts import addMapping

                addMapping("NM-Body", 0, 0, "NM-Body")
                addMapping("NM-Body", 1, 0, "NM-Bold")
                addMapping("NM-Body", 0, 1, "NM-Body")
                addMapping("NM-Body", 1, 1, "NM-Bold")
            return "NM-Body", "NM-Bold"
    except Exception:
        pass
    return "Helvetica", "Helvetica-Bold"


def to_pdf(title: str, subtitle: str, sections: list[dict], footer: str) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    body, bold = _fonts()
    ss = getSampleStyleSheet()
    H1 = ParagraphStyle("H1", parent=ss["Title"], fontName=bold, fontSize=18, textColor=colors.HexColor("#3b2f17"), alignment=0)
    H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontName=bold, fontSize=12.5, textColor=colors.HexColor("#8a6a2e"), spaceBefore=10)
    B = ParagraphStyle("B", parent=ss["BodyText"], fontName=body, fontSize=9.5, leading=13)
    C = ParagraphStyle("C", parent=B, fontSize=7.8, leading=10)
    S = ParagraphStyle("S", parent=B, fontSize=8.5, textColor=colors.HexColor("#555555"))
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=1.6 * cm, rightMargin=1.6 * cm, topMargin=1.5 * cm, bottomMargin=1.6 * cm,
                            title=title, author="NyayaMitra 2.0")
    flow = [Paragraph(escape(title), H1), Paragraph(escape(subtitle), S), Spacer(1, 8)]
    for sec in sections:
        if sec.get("heading"):
            flow.append(Paragraph(escape(sec["heading"]), H2))
        for p in sec.get("paragraphs", []) or []:
            flow.append(Paragraph(escape(str(p)), B))
            flow.append(Spacer(1, 3))
        for bl in sec.get("bullets", []) or []:
            flow.append(Paragraph("• " + escape(str(bl)), B))
        tbl = sec.get("table")
        if tbl and tbl.get("rows"):
            cols = tbl["columns"]
            data = [[Paragraph(f"<b>{escape(str(c))}</b>", C) for c in cols]]
            data += [[Paragraph(escape(str(v if v is not None else "—"))[:1500], C) for v in r] for r in tbl["rows"][:400]]
            width = A4[0] - 3.2 * cm
            ws = tbl.get("widths")
            colw = [width * w / sum(ws) for w in ws] if ws else [width / len(cols)] * len(cols)
            t = Table(data, colWidths=colw, repeatRows=1)
            t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#efe6d2")), ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#c9b88f")),
                                   ("VALIGN", (0, 0), (-1, -1), "TOP"), ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#faf7f0")])]))
            flow += [Spacer(1, 4), t, Spacer(1, 6)]

    def foot(canvas, d):
        canvas.saveState()
        canvas.setFont(body, 7.5)
        canvas.setFillColor(colors.HexColor("#777777"))
        canvas.drawString(1.6 * cm, 1.0 * cm, footer[:150])
        canvas.drawRightString(A4[0] - 1.6 * cm, 1.0 * cm, f"Page {d.page}")
        canvas.restoreState()

    doc.build(flow, onFirstPage=foot, onLaterPages=foot)
    return buf.getvalue()


def to_docx(title: str, subtitle: str, sections: list[dict], footer: str) -> bytes:
    from docx import Document
    from docx.shared import Pt, RGBColor

    d = Document()
    st = d.styles["Normal"]
    st.font.name = "Arial"
    st.font.size = Pt(10)
    h = d.add_heading(title, level=0)
    for r in h.runs:
        r.font.color.rgb = RGBColor(0x3B, 0x2F, 0x17)
    d.add_paragraph(subtitle).runs[0].italic = True
    for sec in sections:
        if sec.get("heading"):
            d.add_heading(sec["heading"], level=1)
        for p in sec.get("paragraphs", []) or []:
            d.add_paragraph(str(p))
        for bl in sec.get("bullets", []) or []:
            d.add_paragraph(str(bl), style="List Bullet")
        tbl = sec.get("table")
        if tbl and tbl.get("rows"):
            t = d.add_table(rows=1, cols=len(tbl["columns"]))
            t.style = "Light Grid Accent 1"
            for i, c in enumerate(tbl["columns"]):
                t.rows[0].cells[i].text = str(c)
            for row in tbl["rows"][:400]:
                cells = t.add_row().cells
                for i, v in enumerate(row):
                    cells[i].text = str(v if v is not None else "—")[:1500]
    sect = d.sections[0]
    sect.footer.paragraphs[0].text = footer
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def render(title: str, subtitle: str, sections: list[dict], fmt: str, footer: str = "") -> bytes:
    footer = footer or f"NyāyaMitra 2.0 · generated {datetime.now().strftime('%d %b %Y %H:%M')} · decision support, verify against sources"
    return to_pdf(title, subtitle, sections, footer) if fmt == "pdf" else to_docx(title, subtitle, sections, footer)
