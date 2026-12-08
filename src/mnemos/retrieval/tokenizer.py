"""Chinese/English tokenizer for SQLite FTS5 using jieba with zero-crash fallback."""

from __future__ import annotations

import re

try:
    import jieba  # type: ignore[import-untyped]

    jieba.setLogLevel(60)
    HAS_JIEBA = True
except Exception:
    jieba = None
    HAS_JIEBA = False

TOKEN_CLEAN_RE = re.compile(r"[\w\u4e00-\u9fff]+", re.UNICODE)
CJK_RE = re.compile(r"[\u4e00-\u9fff]+")


def tokenize(text: str) -> str:
    """Return space-separated tokens suitable for SQLite FTS5 indexing."""
    if not text:
        return ""
    tokens: list[str] = []
    if HAS_JIEBA and jieba is not None:
        for tok in jieba.cut_for_search(text):
            cleaned = tok.strip().lower()
            if cleaned and TOKEN_CLEAN_RE.fullmatch(cleaned):
                tokens.append(cleaned)
    else:
        for chunk in TOKEN_CLEAN_RE.findall(text.lower()):
            tokens.append(chunk)
            if CJK_RE.fullmatch(chunk) and len(chunk) > 2:
                for i in range(len(chunk) - 1):
                    tokens.append(chunk[i : i + 2])
    return " ".join(tokens)


def build_fts5_query(raw_query: str) -> str:
    """Convert raw user query into a safe FTS5 MATCH expression."""
    toks = [t for t in tokenize(raw_query).split() if t]
    if not toks:
        return ""
    unique = list(dict.fromkeys(toks))[:12]
    # Escape quotes and join with OR for high recall, ranked by BM25
    escaped = ['"' + t.replace('"', "") + '"' for t in unique]
    return " OR ".join(escaped)
