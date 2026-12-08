"""Two-stage hybrid retrieval: Stage 1 (FTS5 weighted BM25 + optional Ollama RRF) + Stage 2 (MemRL Q-value rerank)."""

from __future__ import annotations

from mnemos.config import MnemosConfig
from mnemos.models import SearchHit
from mnemos.retrieval.embeddings import OllamaEmbeddingClient, cosine_similarity
from mnemos.retrieval.tokenizer import build_fts5_query
from mnemos.storage.db import StateDB


def _clip(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def _snippet(body: str, max_len: int = 180) -> str:
    compact = " ".join(line.strip() for line in body.splitlines() if line.strip())
    return compact[:max_len] + ("..." if len(compact) > max_len else "")


def search_cards(
    config: MnemosConfig,
    db: StateDB,
    query: str,
    *,
    card_types: list[str] | None = None,
    limit: int = 5,
    include_superseded: bool = False,
    include_drafts: bool = False,
) -> list[SearchHit]:
    """Run Stage 1 FTS5 (+ optional vector RRF) and Stage 2 MemRL Q-value reranking."""
    fts_expr = build_fts5_query(query)
    if not fts_expr:
        return []

    clauses = ["cards_fts MATCH ?"]
    params: list[object] = [fts_expr]
    if not include_superseded:
        clauses.append("c.valid_to IS NULL")
    if not include_drafts:
        clauses.append("c.source_zone = 'vault'")
    if card_types:
        placeholders = ",".join("?" for _ in card_types)
        clauses.append(f"c.card_type IN ({placeholders})")
        params.extend(card_types)

    where = " AND ".join(clauses)
    sql = f"""
        SELECT
            c.card_id, c.title, c.card_type, c.rel_path, c.body,
            c.q_value, c.tags_json, c.status,
            bm25(cards_fts, 0.0, 5.0, 3.0, 1.0) AS raw_bm25
        FROM cards_fts
        JOIN cards c ON c.card_id = cards_fts.card_id
        WHERE {where}
        ORDER BY raw_bm25 ASC
        LIMIT ?
    """
    params.append(max(limit * 4, 20))

    with db.read_conn() as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()

    # Optional vector ranking (RRF) if embeddings exist and Ollama is up
    vec_ranks: dict[str, int] = {}
    vec_scores: dict[str, float] = {}
    all_embeds = db.get_all_embeddings()
    if all_embeds:
        client = OllamaEmbeddingClient(config.embedding)
        q_vec = client.embed(query)
        if q_vec:
            scored_vecs = [
                (cosine_similarity(q_vec, v), cid) for cid, v in all_embeds.items()
            ]
            scored_vecs.sort(reverse=True)
            for rank_idx, (sim, cid) in enumerate(scored_vecs[: max(limit * 4, 20)], start=1):
                if sim > 0.2:
                    vec_ranks[cid] = rank_idx
                    vec_scores[cid] = sim

    import json

    hits: list[SearchHit] = []
    rrf_k = 60.0
    for rank_idx, row in enumerate(rows, start=1):
        cid = row["card_id"]
        # FTS5 bm25() returns negative scores where more negative = better match
        bm25_pos = max(0.01, -float(row["raw_bm25"]))
        stage1_score = (1.0 / (rrf_k + rank_idx)) if vec_ranks else bm25_pos
        if cid in vec_ranks:
            stage1_score += 1.0 / (rrf_k + vec_ranks[cid])

        q_val = float(row["q_value"])
        # MemRL Stage 2 rerank boost clipped to [-30%, +30%]
        boost = _clip(0.3 * q_val, -0.3, 0.3)
        final_score = round(stage1_score * (1.0 + boost), 6)

        hits.append(
            SearchHit(
                card_id=cid,
                title=row["title"],
                card_type=row["card_type"],
                rel_path=row["rel_path"],
                snippet=_snippet(row["body"]),
                bm25_score=round(bm25_pos, 4),
                vec_score=round(vec_scores.get(cid, 0.0), 4),
                q_value=round(q_val, 4),
                final_score=final_score,
                tags=json.loads(row["tags_json"] or "[]"),
                status=row["status"],
            )
        )

    hits.sort(key=lambda h: h.final_score, reverse=True)
    return hits[:limit]
