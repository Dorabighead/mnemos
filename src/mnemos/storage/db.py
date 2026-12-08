"""5-layer deadlock-proof SQLite WAL storage engine for mnemos."""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from filelock import FileLock

from mnemos.config import MnemosConfig
from mnemos.models import Card, GraphEdge, utc_now_iso

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS cards (
    card_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    card_type TEXT NOT NULL DEFAULT 'note',
    status TEXT NOT NULL DEFAULT 'active',
    visibility TEXT NOT NULL DEFAULT 'private',
    file_path TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    body TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    provenance_json TEXT NOT NULL DEFAULT '{}',
    q_value REAL NOT NULL DEFAULT 0.0,
    recall_count INTEGER NOT NULL DEFAULT 0,
    valid_from TEXT NOT NULL,
    valid_to TEXT,
    supersedes_id TEXT,
    derived_from_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_zone TEXT NOT NULL DEFAULT 'vault'
);

CREATE INDEX IF NOT EXISTS idx_cards_type_status ON cards(card_type, status);
CREATE INDEX IF NOT EXISTS idx_cards_rel_path ON cards(rel_path);
CREATE INDEX IF NOT EXISTS idx_cards_zone ON cards(source_zone);

CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(
    card_id UNINDEXED,
    title_tok,
    tags_tok,
    body_tok
);

CREATE TABLE IF NOT EXISTS embeddings (
    card_id TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    vec_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS graph_edges (
    src_id TEXT NOT NULL,
    dst_id TEXT NOT NULL,
    edge_type TEXT NOT NULL,
    weight REAL NOT NULL DEFAULT 1.0,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (src_id, dst_id, edge_type)
);

CREATE INDEX IF NOT EXISTS idx_edges_src ON graph_edges(src_id);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON graph_edges(dst_id);
CREATE INDEX IF NOT EXISTS idx_edges_type ON graph_edges(edge_type);

CREATE TABLE IF NOT EXISTS recall_events (
    recall_id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    query TEXT NOT NULL DEFAULT '',
    recalled_at TEXT NOT NULL,
    outcome TEXT,
    reward REAL,
    evidence TEXT,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_recall_card ON recall_events(card_id);
"""


class StateDB:
    """Thread- and multi-process-safe SQLite WAL state database.

    Deadlock prevention guarantees:
    1. WAL mode + synchronous=NORMAL: readers never block writers and vice versa.
    2. isolation_level=None + explicit BEGIN IMMEDIATE + busy_timeout=5000:
       eliminates DEFERRED read->write lock-upgrade deadlocks.
    3. Cross-process FileLock serializes all write transactions across serve/ui/cli/evolve.
    4. Short-lived read connections prevent long-running read snapshots from blocking checkpoints.
    5. Exponential backoff retry handles rare transient OS-level contention.
    """

    def __init__(self, config: MnemosConfig) -> None:
        self.config = config
        self.config.ensure_local_state_dir()
        self.db_path: Path = config.db_path
        self.lock_path: Path = config.write_lock_path
        self.init_schema()

    def _connect(self, *, readonly: bool = False) -> sqlite3.Connection:
        if readonly and self.db_path.exists():
            uri = f"file:{self.db_path.as_posix()}?mode=ro"
            conn = sqlite3.connect(uri, uri=True, timeout=5.0, isolation_level=None)
        else:
            conn = sqlite3.connect(str(self.db_path), timeout=5.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 5000;")
        if not readonly:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    @contextmanager
    def read_conn(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect(readonly=True)
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def write_tx(self, retries: int = 3) -> Iterator[sqlite3.Connection]:
        """Acquire cross-process FileLock and run an explicit BEGIN IMMEDIATE transaction."""
        lock = FileLock(str(self.lock_path), timeout=15)
        with lock:
            last_err: Exception | None = None
            for attempt in range(retries):
                conn = self._connect(readonly=False)
                try:
                    conn.execute("BEGIN IMMEDIATE;")
                    try:
                        yield conn
                        conn.execute("COMMIT;")
                        return
                    except Exception:
                        conn.execute("ROLLBACK;")
                        raise
                except sqlite3.OperationalError as exc:
                    msg = str(exc).lower()
                    if ("locked" in msg or "busy" in msg) and attempt < retries - 1:
                        last_err = exc
                        time.sleep(0.05 * (2**attempt))
                        continue
                    raise
                finally:
                    conn.close()
            if last_err:
                raise last_err

    def init_schema(self) -> None:
        with self.write_tx() as conn:
            for stmt in SCHEMA_SQL.strip().split(";"):
                sql = stmt.strip()
                if sql:
                    conn.execute(sql + ";")

    def checkpoint_wal(self) -> tuple[int, int, int]:
        lock = FileLock(str(self.lock_path), timeout=15)
        with lock:
            conn = self._connect(readonly=False)
            try:
                row = conn.execute("PRAGMA wal_checkpoint(TRUNCATE);").fetchone()
                return (int(row[0]), int(row[1]), int(row[2])) if row else (0, 0, 0)
            finally:
                conn.close()

    def get_journal_mode(self) -> str:
        with self.read_conn() as conn:
            row = conn.execute("PRAGMA journal_mode;").fetchone()
            return str(row[0]) if row else "unknown"

    # ---- Card CRUD ----

    @staticmethod
    def _row_to_card(row: sqlite3.Row) -> Card:
        return Card(
            card_id=row["card_id"],
            title=row["title"],
            card_type=row["card_type"],
            status=row["status"],
            visibility=row["visibility"],
            file_path=row["file_path"],
            rel_path=row["rel_path"],
            content_hash=row["content_hash"],
            body=row["body"],
            tags=json.loads(row["tags_json"] or "[]"),
            provenance=json.loads(row["provenance_json"] or "{}"),
            q_value=float(row["q_value"]),
            recall_count=int(row["recall_count"]),
            valid_from=row["valid_from"],
            valid_to=row["valid_to"],
            supersedes_id=row["supersedes_id"],
            derived_from=json.loads(row["derived_from_json"] or "[]"),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            source_zone=row["source_zone"],
        )

    def upsert_cards_batch(
        self,
        cards_with_tokens: list[tuple[Card, str, str, str]],
        edges: list[GraphEdge],
        *,
        purge_missing_zone: str | None = None,
    ) -> dict[str, int]:
        """Batch upsert cards, FTS5 tokens, and graph edges inside one short transaction."""
        now = utc_now_iso()
        with self.write_tx() as conn:
            existing_q: dict[str, tuple[float, int]] = {}
            for r in conn.execute("SELECT card_id, q_value, recall_count FROM cards").fetchall():
                existing_q[r["card_id"]] = (float(r["q_value"]), int(r["recall_count"]))

            seen_ids: set[str] = set()
            upserted = 0
            for card, title_tok, tags_tok, body_tok in cards_with_tokens:
                seen_ids.add(card.card_id)
                q_val, r_cnt = existing_q.get(card.card_id, (card.q_value, card.recall_count))
                conn.execute(
                    """
                    INSERT INTO cards (
                        card_id, title, card_type, status, visibility, file_path, rel_path,
                        content_hash, body, tags_json, provenance_json, q_value, recall_count,
                        valid_from, valid_to, supersedes_id, derived_from_json,
                        created_at, updated_at, source_zone
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(card_id) DO UPDATE SET
                        title=excluded.title,
                        card_type=excluded.card_type,
                        status=excluded.status,
                        visibility=excluded.visibility,
                        file_path=excluded.file_path,
                        rel_path=excluded.rel_path,
                        content_hash=excluded.content_hash,
                        body=excluded.body,
                        tags_json=excluded.tags_json,
                        provenance_json=excluded.provenance_json,
                        valid_from=excluded.valid_from,
                        valid_to=excluded.valid_to,
                        supersedes_id=excluded.supersedes_id,
                        derived_from_json=excluded.derived_from_json,
                        updated_at=excluded.updated_at,
                        source_zone=excluded.source_zone
                    """,
                    (
                        card.card_id,
                        card.title,
                        card.card_type,
                        card.status,
                        card.visibility,
                        card.file_path,
                        card.rel_path,
                        card.content_hash,
                        card.body,
                        json.dumps(card.tags, ensure_ascii=False),
                        json.dumps(card.provenance, ensure_ascii=False),
                        q_val,
                        r_cnt,
                        card.valid_from,
                        card.valid_to,
                        card.supersedes_id,
                        json.dumps(card.derived_from, ensure_ascii=False),
                        card.created_at,
                        card.updated_at or now,
                        card.source_zone,
                    ),
                )
                conn.execute("DELETE FROM cards_fts WHERE card_id = ?", (card.card_id,))
                conn.execute(
                    "INSERT INTO cards_fts (card_id, title_tok, tags_tok, body_tok) VALUES (?, ?, ?, ?)",
                    (card.card_id, title_tok, tags_tok, body_tok),
                )
                upserted += 1

            removed = 0
            if purge_missing_zone:
                old_rows = conn.execute(
                    "SELECT card_id FROM cards WHERE source_zone = ?", (purge_missing_zone,)
                ).fetchall()
                for row in old_rows:
                    cid = row["card_id"]
                    if cid not in seen_ids:
                        conn.execute("DELETE FROM cards WHERE card_id = ?", (cid,))
                        conn.execute("DELETE FROM cards_fts WHERE card_id = ?", (cid,))
                        conn.execute("DELETE FROM embeddings WHERE card_id = ?", (cid,))
                        conn.execute(
                            "DELETE FROM graph_edges WHERE src_id = ? OR dst_id = ?", (cid, cid)
                        )
                        removed += 1

            # Replace non-semantic edges for updated sources
            if seen_ids:
                placeholders = ",".join("?" for _ in seen_ids)
                conn.execute(
                    f"DELETE FROM graph_edges WHERE src_id IN ({placeholders}) AND edge_type != 'semantic'",
                    tuple(seen_ids),
                )

            edge_count = 0
            for edge in edges:
                if edge.source == edge.target:
                    continue
                conn.execute(
                    """
                    INSERT OR REPLACE INTO graph_edges (src_id, dst_id, edge_type, weight, label, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        edge.source,
                        edge.target,
                        edge.edge_type,
                        float(edge.weight),
                        edge.label,
                        edge.created_at or now,
                    ),
                )
                edge_count += 1

        return {"upserted": upserted, "removed": removed, "edges": edge_count}

    def replace_semantic_edges(self, edges: list[GraphEdge]) -> int:
        now = utc_now_iso()
        with self.write_tx() as conn:
            conn.execute("DELETE FROM graph_edges WHERE edge_type = 'semantic'")
            for e in edges:
                if e.source == e.target:
                    continue
                conn.execute(
                    """
                    INSERT OR REPLACE INTO graph_edges (src_id, dst_id, edge_type, weight, label, created_at)
                    VALUES (?, ?, 'semantic', ?, ?, ?)
                    """,
                    (e.source, e.target, float(e.weight), e.label, e.created_at or now),
                )
        return len(edges)

    def upsert_embedding(self, card_id: str, model: str, vec: list[float]) -> None:
        with self.write_tx() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO embeddings (card_id, model, vec_json, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (card_id, model, json.dumps(vec), utc_now_iso()),
            )

    def get_all_embeddings(self) -> dict[str, list[float]]:
        with self.read_conn() as conn:
            rows = conn.execute("SELECT card_id, vec_json FROM embeddings").fetchall()
            return {r["card_id"]: json.loads(r["vec_json"]) for r in rows}

    def get_card(self, card_id: str) -> Card | None:
        with self.read_conn() as conn:
            row = conn.execute("SELECT * FROM cards WHERE card_id = ?", (card_id,)).fetchone()
            return self._row_to_card(row) if row else None

    def list_cards(
        self,
        *,
        source_zone: str | None = None,
        include_superseded: bool = False,
        card_types: list[str] | None = None,
        limit: int | None = None,
    ) -> list[Card]:
        clauses: list[str] = []
        params: list[Any] = []
        if source_zone:
            clauses.append("source_zone = ?")
            params.append(source_zone)
        if not include_superseded:
            clauses.append("valid_to IS NULL")
        if card_types:
            placeholders = ",".join("?" for _ in card_types)
            clauses.append(f"card_type IN ({placeholders})")
            params.extend(card_types)
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        lim = f"LIMIT {int(limit)}" if limit else ""
        sql = f"SELECT * FROM cards {where} ORDER BY updated_at DESC {lim}"
        with self.read_conn() as conn:
            rows = conn.execute(sql, tuple(params)).fetchall()
            return [self._row_to_card(r) for r in rows]

    def list_edges(self, edge_types: list[str] | None = None) -> list[GraphEdge]:
        if edge_types:
            placeholders = ",".join("?" for _ in edge_types)
            sql = f"SELECT * FROM graph_edges WHERE edge_type IN ({placeholders})"
            params: tuple[Any, ...] = tuple(edge_types)
        else:
            sql = "SELECT * FROM graph_edges"
            params = ()
        with self.read_conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [
                GraphEdge(
                    source=r["src_id"],
                    target=r["dst_id"],
                    edge_type=r["edge_type"],
                    weight=float(r["weight"]),
                    label=r["label"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]

    def log_recall(self, recall_id: str, card_id: str, query: str = "") -> None:
        now = utc_now_iso()
        with self.write_tx() as conn:
            conn.execute(
                """
                INSERT INTO recall_events (recall_id, card_id, query, recalled_at)
                VALUES (?, ?, ?, ?)
                """,
                (recall_id, card_id, query, now),
            )
            conn.execute(
                "UPDATE cards SET recall_count = recall_count + 1 WHERE card_id = ?",
                (card_id,),
            )

    def apply_reward(
        self,
        card_id: str,
        reward: float,
        *,
        recall_id: str | None = None,
        outcome: str = "manual",
        evidence: str = "",
    ) -> float:
        """Apply MemRL EMA Q-value update: Q_new = 0.8 * Q_old + 0.2 * r."""
        now = utc_now_iso()
        with self.write_tx() as conn:
            row = conn.execute("SELECT q_value FROM cards WHERE card_id = ?", (card_id,)).fetchone()
            if not row:
                raise KeyError(f"Card not found: {card_id}")
            q_old = float(row["q_value"])
            q_new = round(0.8 * q_old + 0.2 * float(reward), 6)
            conn.execute(
                "UPDATE cards SET q_value = ?, updated_at = ? WHERE card_id = ?",
                (q_new, now, card_id),
            )
            if recall_id:
                conn.execute(
                    """
                    UPDATE recall_events
                    SET outcome = ?, reward = ?, evidence = ?, resolved_at = ?
                    WHERE recall_id = ?
                    """,
                    (outcome, float(reward), evidence, now, recall_id),
                )
            else:
                synthetic_id = f"rate-{int(time.time() * 1000)}"
                conn.execute(
                    """
                    INSERT INTO recall_events
                        (recall_id, card_id, query, recalled_at, outcome, reward, evidence, resolved_at)
                    VALUES (?, ?, '', ?, ?, ?, ?, ?)
                    """,
                    (synthetic_id, card_id, now, outcome, float(reward), evidence, now),
                )
            return q_new

    def get_recall_event(self, recall_id: str) -> dict[str, Any] | None:
        with self.read_conn() as conn:
            row = conn.execute(
                "SELECT * FROM recall_events WHERE recall_id = ?", (recall_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_negative_recalls(self, limit: int = 10) -> list[dict[str, Any]]:
        with self.read_conn() as conn:
            rows = conn.execute(
                """
                SELECT r.*, c.title, c.card_type, c.q_value
                FROM recall_events r
                LEFT JOIN cards c ON r.card_id = c.card_id
                WHERE r.reward IS NOT NULL AND r.reward < 0
                ORDER BY r.resolved_at DESC
                LIMIT ?
                """,
                (int(limit),),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_card_recalls(self, card_id: str, limit: int = 10) -> list[dict[str, Any]]:
        with self.read_conn() as conn:
            rows = conn.execute(
                """
                SELECT * FROM recall_events
                WHERE card_id = ?
                ORDER BY recalled_at DESC
                LIMIT ?
                """,
                (card_id, int(limit)),
            ).fetchall()
            return [dict(r) for r in rows]

    def stats(self) -> dict[str, Any]:
        with self.read_conn() as conn:
            total = conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]
            vault_active = conn.execute(
                "SELECT COUNT(*) FROM cards WHERE source_zone='vault' AND valid_to IS NULL"
            ).fetchone()[0]
            superseded = conn.execute(
                "SELECT COUNT(*) FROM cards WHERE valid_to IS NOT NULL"
            ).fetchone()[0]
            drafts = conn.execute(
                "SELECT COUNT(*) FROM cards WHERE source_zone='draft'"
            ).fetchone()[0]
            edges = conn.execute("SELECT COUNT(*) FROM graph_edges").fetchone()[0]
            embeds = conn.execute("SELECT COUNT(*) FROM embeddings").fetchone()[0]
            recalls = conn.execute("SELECT COUNT(*) FROM recall_events").fetchone()[0]
            by_type_rows = conn.execute(
                "SELECT card_type, COUNT(*) as cnt FROM cards GROUP BY card_type"
            ).fetchall()
            return {
                "total_cards": int(total),
                "vault_active": int(vault_active),
                "superseded": int(superseded),
                "drafts": int(drafts),
                "edges": int(edges),
                "embeddings": int(embeds),
                "recall_events": int(recalls),
                "by_type": {r["card_type"]: int(r["cnt"]) for r in by_type_rows},
                "journal_mode": self.get_journal_mode(),
            }
