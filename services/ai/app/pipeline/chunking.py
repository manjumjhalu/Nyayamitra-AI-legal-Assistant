"""Section- and paragraph-aware chunking that never loses page numbers.

Paragraphs (with their page) are grouped into chunks of ~chunk_target_words. A new chunk is forced at
detected section headings (JUDGMENT, ORDER, FACTS, POINTS FOR CONSIDERATION, numbered paragraphs
after a heading, etc.). Over-long paragraphs are split with LangChain's recursive splitter. Each chunk
carries page_start / page_end / section / paragraph numbers for citations.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass

from langchain_text_splitters import RecursiveCharacterTextSplitter

from ..config import get_settings
from .extract import Paragraph

HEADING_RE = re.compile(
    r"^(?:J\s?U\s?D\s?G\s?(?:E\s?)?M\s?E\s?N\s?T|ORDER|O\s?R\s?D\s?E\s?R|FACTS(?:\s+OF\s+THE\s+CASE)?|BRIEF\s+FACTS|"
    r"PRAYER|GROUNDS|POINTS?\s+FOR\s+(?:CONSIDERATION|DETERMINATION)|ISSUES?|ANALYSIS|DISCUSSION|"
    r"FINDINGS?|REASONS?|CONCLUSION|ARGUMENTS?|SUBMISSIONS?|COMMON\s+ORDER|CHARGE|"
    r"FIRST\s+INFORMATION\s+REPORT|FINAL\s+REPORT|STATEMENT\s+OF\s+(?:OBJECTS|WITNESS)|"
    r"ಆದೇಶ|ತೀರ್ಪು)\b[\s:.\-]*$",
    re.IGNORECASE,
)
PARA_NUM_RE = re.compile(r"^\(?(\d{1,3})[.)]\s+")


@dataclass
class Chunk:
    index: int
    text: str
    page_start: int
    page_end: int
    section: str
    para_start: int | None
    para_end: int | None
    word_count: int

    def to_dict(self) -> dict:
        return asdict(self)


def _is_heading(text: str) -> bool:
    t = text.strip()
    if len(t) > 80:
        return False
    if HEADING_RE.match(t):
        return True
    letters = [c for c in t if c.isalpha()]
    return 3 <= len(letters) <= 60 and all(c.isupper() for c in letters) and len(t.split()) <= 8


def chunk_paragraphs(paragraphs: list[Paragraph]) -> list[Chunk]:
    s = get_settings()
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=s.chunk_max_words * 6, chunk_overlap=120, separators=["\n\n", "\n", ". ", "; ", ", ", " "]
    )
    # expand over-long paragraphs
    units: list[tuple[int, str]] = []
    for p in paragraphs:
        if len(p.text.split()) > s.chunk_max_words:
            units.extend((p.page, piece) for piece in splitter.split_text(p.text))
        else:
            units.append((p.page, p.text))

    chunks: list[Chunk] = []
    buf: list[tuple[int, str, int | None]] = []
    section = "BODY"
    words = 0

    def flush():
        nonlocal buf, words
        if not buf:
            return
        text = "\n".join(t for _, t, _ in buf).strip()
        if len(text) < 25:  # skip noise like lone page numbers
            buf, words = [], 0
            return
        paras = [n for _, _, n in buf if n is not None]
        chunks.append(
            Chunk(
                index=len(chunks),
                text=text,
                page_start=buf[0][0],
                page_end=buf[-1][0],
                section=section,
                para_start=min(paras) if paras else None,
                para_end=max(paras) if paras else None,
                word_count=len(text.split()),
            )
        )
        # one-paragraph overlap keeps context across chunk boundaries
        last = buf[-1]
        buf = [last] if len(last[1].split()) < s.chunk_target_words // 3 else []
        words = sum(len(t.split()) for _, t, _ in buf)

    for page, text in units:
        if _is_heading(text):
            flush()
            buf, words = [], 0
            section = " ".join(text.split()).upper()[:60]
            continue
        m = PARA_NUM_RE.match(text)
        pnum = int(m.group(1)) if m else None
        w = len(text.split())
        if words + w > s.chunk_max_words or (words >= s.chunk_target_words and pnum is not None):
            flush()
        buf.append((page, text, pnum))
        words += w
    flush()
    # drop a trailing overlap-only duplicate
    for i, c in enumerate(chunks):
        c.index = i
    return chunks
