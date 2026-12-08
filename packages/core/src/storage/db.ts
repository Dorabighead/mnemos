import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Card, MnemosConfig, SemanticEdge } from "@mnemos/shared";
import { ensureLocalStateDir } from "../config/index.js";
import type { GraphStorePort } from "../ports/index.js";
import { utcNowIso } from "./markdown.js";

const SCHEMA_SQL = `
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

CREATE TABLE IF NOT EXISTS graph_edges (
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 1.0,
  label TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  ai_generated INTEGER NOT NULL DEFAULT 0,
  feedback_score REAL NOT NULL DEFAULT 0.0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (src_id, dst_id, edge_type)
);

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
`;

function sleepSync(ms: number): void {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

/**
 * 5-layer deadlock-proof SQLite WAL store (Node 22 native node:sqlite):
 * 1. WAL mode + synchronous=NORMAL
 * 2. Explicit BEGIN IMMEDIATE + busy_timeout=5000
 * 3. Cross-process exclusive lockfile serialization
 * 4. Short-lived transactions (all I/O & LLM calls happen outside writeTx)
 * 5. Pure local disk check via ensureLocalStateDir
 */
export class StateDB implements GraphStorePort {
  public readonly dbPath: string;
  public readonly lockPath: string;

  constructor(private readonly config: MnemosConfig) {
    const dirs = ensureLocalStateDir(config);
    this.dbPath = dirs.dbPath;
    this.lockPath = dirs.lockPath;
    this.initSchema();
  }

  private openConn(): DatabaseSync {
    const db = new DatabaseSync(this.dbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    return db;
  }

  private withFileLock<T>(fn: () => T, timeoutMs = 10_000): T {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        const fd = fs.openSync(this.lockPath, "wx");
        try {
          return fn();
        } finally {
          fs.closeSync(fd);
          fs.rmSync(this.lockPath, { force: true });
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EEXIST" && Date.now() < deadline) {
          sleepSync(25);
          continue;
        }
        throw err;
      }
    }
  }

  public writeTx<T>(fn: (db: DatabaseSync) => T): T {
    return this.withFileLock(() => {
      const db = this.openConn();
      try {
        db.exec("BEGIN IMMEDIATE;");
        try {
          const result = fn(db);
          db.exec("COMMIT;");
          return result;
        } catch (err) {
          db.exec("ROLLBACK;");
          throw err;
        }
      } finally {
        db.close();
      }
    });
  }

  public readOnly<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.openConn();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  public initSchema(): void {
    this.writeTx((db) => {
      db.exec(SCHEMA_SQL);
      try {
        db.exec(
          "CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(card_id UNINDEXED, title_tok, tags_tok, body_tok);",
        );
      } catch {
        db.exec(
          "CREATE TABLE IF NOT EXISTS cards_fts (card_id TEXT PRIMARY KEY, title_tok TEXT, tags_tok TEXT, body_tok TEXT);",
        );
      }
    });
  }

  public getJournalMode(): string {
    return this.readOnly((db) => {
      const row = db.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
      return row?.journal_mode ?? "unknown";
    });
  }

  private static rowToCard(row: Record<string, unknown>): Card {
    return {
      cardId: String(row.card_id),
      title: String(row.title),
      cardType: String(row.card_type) as Card["cardType"],
      status: String(row.status),
      visibility: String(row.visibility) as Card["visibility"],
      filePath: String(row.file_path),
      relPath: String(row.rel_path),
      contentHash: String(row.content_hash),
      body: String(row.body),
      tags: JSON.parse(String(row.tags_json || "[]")),
      provenance: JSON.parse(String(row.provenance_json || "{}")),
      qValue: Number(row.q_value ?? 0),
      recallCount: Number(row.recall_count ?? 0),
      validFrom: String(row.valid_from),
      validTo: row.valid_to ? String(row.valid_to) : null,
      supersedesId: row.supersedes_id ? String(row.supersedes_id) : null,
      derivedFrom: JSON.parse(String(row.derived_from_json || "[]")),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      sourceZone: String(row.source_zone) as Card["sourceZone"],
    };
  }

  public upsertCard(card: Card, tokens?: { title: string; tags: string; body: string }): void {
    this.writeTx((db) => {
      db.prepare(
        `INSERT INTO cards (
          card_id, title, card_type, status, visibility, file_path, rel_path,
          content_hash, body, tags_json, provenance_json, q_value, recall_count,
          valid_from, valid_to, supersedes_id, derived_from_json,
          created_at, updated_at, source_zone
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(card_id) DO UPDATE SET
          title=excluded.title, card_type=excluded.card_type, status=excluded.status,
          visibility=excluded.visibility, file_path=excluded.file_path, rel_path=excluded.rel_path,
          content_hash=excluded.content_hash, body=excluded.body, tags_json=excluded.tags_json,
          provenance_json=excluded.provenance_json, valid_from=excluded.valid_from,
          valid_to=excluded.valid_to, supersedes_id=excluded.supersedes_id,
          derived_from_json=excluded.derived_from_json, updated_at=excluded.updated_at,
          source_zone=excluded.source_zone`,
      ).run(
        card.cardId,
        card.title,
        card.cardType,
        card.status,
        card.visibility,
        card.filePath,
        card.relPath,
        card.contentHash,
        card.body,
        JSON.stringify(card.tags),
        JSON.stringify(card.provenance),
        card.qValue,
        card.recallCount,
        card.validFrom,
        card.validTo,
        card.supersedesId,
        JSON.stringify(card.derivedFrom),
        card.createdAt,
        card.updatedAt,
        card.sourceZone,
      );

      db.prepare("DELETE FROM cards_fts WHERE card_id = ?").run(card.cardId);
      db.prepare(
        "INSERT INTO cards_fts (card_id, title_tok, tags_tok, body_tok) VALUES (?, ?, ?, ?)",
      ).run(
        card.cardId,
        tokens?.title ?? card.title,
        tokens?.tags ?? card.tags.join(" "),
        tokens?.body ?? card.body,
      );
    });
  }

  public getCard(cardId: string): Card | null {
    return this.readOnly((db) => {
      const row = db.prepare("SELECT * FROM cards WHERE card_id = ?").get(cardId) as
        | Record<string, unknown>
        | undefined;
      return row ? StateDB.rowToCard(row) : null;
    });
  }

  public listCards(opts?: {
    sourceZone?: "vault" | "draft";
    includeSuperseded?: boolean;
    limit?: number;
  }): Card[] {
    return this.readOnly((db) => {
      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (opts?.sourceZone) {
        clauses.push("source_zone = ?");
        params.push(opts.sourceZone);
      }
      if (!opts?.includeSuperseded) {
        clauses.push("valid_to IS NULL");
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const limitSql = opts?.limit ? `LIMIT ${Math.floor(opts.limit)}` : "";
      const rows = db
        .prepare(`SELECT * FROM cards ${where} ORDER BY updated_at DESC ${limitSql}`)
        .all(...params) as Array<Record<string, unknown>>;
      return rows.map((r) => StateDB.rowToCard(r));
    });
  }

  public upsertEdges(edges: SemanticEdge[]): number {
    const now = utcNowIso();
    return this.writeTx((db) => {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO graph_edges (
          src_id, dst_id, edge_type, weight, confidence, label, reason,
          ai_generated, feedback_score, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let count = 0;
      for (const e of edges) {
        if (e.source === e.target) continue;
        stmt.run(
          e.source,
          e.target,
          e.edgeType,
          e.weight,
          e.confidence,
          e.label,
          e.reason,
          e.aiGenerated ? 1 : 0,
          e.feedbackScore,
          e.createdAt || now,
        );
        count++;
      }
      return count;
    });
  }

  public listEdges(edgeTypes?: string[]): SemanticEdge[] {
    return this.readOnly((db) => {
      let rows: Array<Record<string, unknown>>;
      if (edgeTypes && edgeTypes.length > 0) {
        const placeholders = edgeTypes.map(() => "?").join(",");
        rows = db
          .prepare(`SELECT * FROM graph_edges WHERE edge_type IN (${placeholders})`)
          .all(...edgeTypes) as Array<Record<string, unknown>>;
      } else {
        rows = db.prepare("SELECT * FROM graph_edges").all() as Array<Record<string, unknown>>;
      }
      return rows.map((r) => ({
        source: String(r.src_id),
        target: String(r.dst_id),
        edgeType: String(r.edge_type) as SemanticEdge["edgeType"],
        weight: Number(r.weight ?? 1),
        confidence: Number(r.confidence ?? 1),
        label: String(r.label ?? ""),
        reason: String(r.reason ?? ""),
        aiGenerated: Boolean(r.ai_generated),
        feedbackScore: Number(r.feedback_score ?? 0),
        createdAt: String(r.created_at ?? ""),
      }));
    });
  }

  public applyCardReward(cardId: string, newQ: number, reward: number, evidence: string): void {
    const now = utcNowIso();
    this.writeTx((db) => {
      db.prepare("UPDATE cards SET q_value = ?, updated_at = ? WHERE card_id = ?").run(
        newQ,
        now,
        cardId,
      );
      db.prepare(
        `INSERT INTO recall_events (recall_id, card_id, query, recalled_at, outcome, reward, evidence, resolved_at)
         VALUES (?, ?, '', ?, 'feedback', ?, ?, ?)`,
      ).run(`fb-${Date.now()}`, cardId, now, reward, evidence, now);
    });
  }

  public applyEdgeFeedback(
    source: string,
    target: string,
    edgeType: string,
    delta: number,
  ): { deleted: boolean } {
    return this.writeTx((db) => {
      if (delta < 0) {
        db.prepare(
          "DELETE FROM graph_edges WHERE src_id = ? AND dst_id = ? AND edge_type = ?",
        ).run(source, target, edgeType);
        return { deleted: true };
      }
      db.prepare(
        "UPDATE graph_edges SET feedback_score = feedback_score + ? WHERE src_id = ? AND dst_id = ? AND edge_type = ?",
      ).run(delta, source, target, edgeType);
      return { deleted: false };
    });
  }
}
