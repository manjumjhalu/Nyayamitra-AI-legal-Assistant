"""HTML → PDF rendering for documents that arrive as HTML (e.g. Indian Kanoon text, or court copies
published as HTML). The rendered PDF goes through the normal ingestion pipeline. Every page is
stamped with provenance, and with a note that page numbers refer to this rendering, not the
court's original pagination, so page citations stay honest."""
from __future__ import annotations

import html as htmllib
import io
import re

import pymupdf

_DROP = re.compile(r"<(script|style|iframe|object|embed|noscript|head)\b.*?</\1\s*>", re.I | re.S)
# Some court sites (old ASP.NET pages) put the whole judgment inside <form><textarea>…</textarea></form>:
# unwrap forms and turn textareas into preformatted text instead of discarding them.
_FORM_TAG = re.compile(r"</?form\b[^>]*>", re.I)
_INPUT = re.compile(r"<(input|button|select)\b[^>]*>", re.I)
_TEXTAREA = re.compile(r"<textarea\b[^>]*>(.*?)</textarea\s*>", re.I | re.S)
_IMG = re.compile(r"<img\b[^>]*>", re.I)
_LINK_OPEN = re.compile(r"<a\b[^>]*>", re.I)
CSS = """
body { font-family: serif; font-size: 11pt; line-height: 1.35; }
h1, h2 { font-size: 14pt; } h3 { font-size: 11pt; font-style: italic; }
pre { font-family: monospace; font-size: 9pt; white-space: pre-wrap; }
blockquote { margin-left: 18pt; }
"""


def sanitize(html: str) -> str:
    html = _DROP.sub("", html)
    html = _TEXTAREA.sub(lambda m: "<pre>" + m.group(1) + "</pre>", html)
    html = _FORM_TAG.sub("", html)
    html = _INPUT.sub("", html)
    html = _IMG.sub("", html)
    html = _LINK_OPEN.sub("", html).replace("</a>", "")  # keep link text, drop navigation targets
    return html


def html_to_pdf(html: str, header: str, footer_note: str) -> tuple[bytes, int]:
    pdf, n, _ = html_to_pdf_checked(html, header, footer_note)
    return pdf, n


def html_to_pdf_checked(html: str, header: str, footer_note: str) -> tuple[bytes, int, dict]:
    """Like html_to_pdf, but also reports how much of the source text survived rendering, so callers can
    reject renderings that silently lost the content."""
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    story = pymupdf.Story(html=sanitize(html), user_css=CSS)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (54, 64, -54, -58)
    more = True
    while more:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
    writer.close()
    doc = pymupdf.open(stream=buf.getvalue(), filetype="pdf")
    n = doc.page_count
    for i, page in enumerate(doc, 1):
        page.insert_text((54, 38), header[:150], fontsize=7.5, color=(0.35, 0.35, 0.35))
        page.insert_text((54, mediabox.height - 30), f"{footer_note}  ·  page {i} of {n}"[:170], fontsize=7.5, color=(0.35, 0.35, 0.35))
    stamp = len(header[:150]) + len(footer_note) + 20
    rendered_chars = max(0, sum(len(p.get_text()) for p in doc) - n * stamp)
    out = doc.tobytes(garbage=3, deflate=True)
    doc.close()
    return out, n, {"source_chars": len(html_to_text(html)), "rendered_chars": rendered_chars}


def html_to_text(html: str, limit: int = 200_000) -> str:
    t = sanitize(html)
    t = re.sub(r"<(br|/p|/div|/h\d|/li|/tr|/pre|/blockquote)\b[^>]*>", "\n", t, flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    t = htmllib.unescape(t)
    t = re.sub(r"[ \t ]+", " ", t)
    return re.sub(r"\n\s*\n\s*\n+", "\n\n", t).strip()[:limit]
