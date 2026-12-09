import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Card,
  DistillationPage,
  DistillationVersion,
  MnemosConfig,
  PersonalTrait,
  SemanticEdge,
  TraitCategory,
} from "@mnemos/shared";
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
  source_zone TEXT NOT NULL DEFAULT 'vault',
  woven_at TEXT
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

CREATE TABLE IF NOT EXISTS embeddings (
  card_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  vec_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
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

CREATE TABLE IF NOT EXISTS personal_traits (
  trait_id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.85,
  evidence_count INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS distillation_versions (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'accepted',
  trigger_text TEXT NOT NULL,
  markdown TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposal_hits (
  fingerprint TEXT NOT NULL,
  run_id TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  PRIMARY KEY (fingerprint, run_id)
);

CREATE TABLE IF NOT EXISTS transcript_cursors (
  file_path TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  byte_offset INTEGER NOT NULL DEFAULT 0,
  file_mtime_ms INTEGER NOT NULL DEFAULT 0,
  last_ingested_at TEXT NOT NULL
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
  public hasFts5 = false;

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

  private static isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      return code === "EPERM";
    }
  }

  private tryReclaimStaleLock(staleMs = 60_000): boolean {
    try {
      const raw = fs.readFileSync(this.lockPath, "utf-8").trim();
      const parsed = JSON.parse(raw) as { pid?: number; ts?: number };
      const pidDead = typeof parsed.pid === "number" ? !StateDB.isPidAlive(parsed.pid) : true;
      const tooOld = typeof parsed.ts === "number" ? Date.now() - parsed.ts > staleMs : true;
      if (pidDead || tooOld) {
        fs.rmSync(this.lockPath, { force: true });
        return true;
      }
      return false;
    } catch {
      try {
        const stat = fs.statSync(this.lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.rmSync(this.lockPath, { force: true });
          return true;
        }
      } catch {
        return true;
      }
      return false;
    }
  }

  private withFileLock<T>(fn: () => T, timeoutMs = 10_000): T {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        const fd = fs.openSync(this.lockPath, "wx");
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), "utf-8");
          return fn();
        } finally {
          fs.closeSync(fd);
          fs.rmSync(this.lockPath, { force: true });
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EEXIST") {
          if (this.tryReclaimStaleLock()) {
            continue;
          }
          if (Date.now() < deadline) {
            sleepSync(25);
            continue;
          }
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
        db.exec("ALTER TABLE cards ADD COLUMN woven_at TEXT;");
      } catch {
        // Column already exists on upgraded databases
      }
      try {
        db.exec(
          "CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(card_id UNINDEXED, title_tok, tags_tok, body_tok);",
        );
        this.hasFts5 = true;
      } catch {
        db.exec(
          "CREATE TABLE IF NOT EXISTS cards_fts (card_id TEXT PRIMARY KEY, title_tok TEXT, tags_tok TEXT, body_tok TEXT);",
        );
        this.hasFts5 = false;
      }
    });
  }

  public searchFts5(
    matchExpr: string,
    limit = 20,
  ): Array<{ cardId: string; bm25Score: number }> {
    if (!this.hasFts5 || !matchExpr.trim()) return [];
    return this.readOnly((db) => {
      try {
        const rows = db
          .prepare(
            `SELECT card_id, bm25(cards_fts, 0.0, 5.0, 3.0, 1.0) AS raw_bm25
             FROM cards_fts
             WHERE cards_fts MATCH ?
             ORDER BY raw_bm25 ASC
             LIMIT ?`,
          )
          .all(matchExpr, Math.floor(limit)) as Array<{ card_id: string; raw_bm25: number }>;
        return rows.map((r) => ({
          cardId: String(r.card_id),
          bm25Score: Math.max(0.01, -Number(r.raw_bm25 ?? 0)),
        }));
      } catch {
        return [];
      }
    });
  }

  public upsertEmbedding(cardId: string, model: string, vec: number[]): void {
    const now = utcNowIso();
    this.writeTx((db) => {
      db.prepare(
        "INSERT OR REPLACE INTO embeddings (card_id, model, vec_json, updated_at) VALUES (?, ?, ?, ?)",
      ).run(cardId, model, JSON.stringify(vec), now);
    });
  }

  public getAllEmbeddings(): Map<string, number[]> {
    return this.readOnly((db) => {
      const rows = db.prepare("SELECT card_id, vec_json FROM embeddings").all() as Array<{
        card_id: string;
        vec_json: string;
      }>;
      return new Map(rows.map((r) => [String(r.card_id), JSON.parse(String(r.vec_json)) as number[]]));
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
      return row && row.card_id != null ? StateDB.rowToCard(row) : null;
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

  public listPersonalTraits(): PersonalTrait[] {
    return this.readOnly((db) => {
      const rows = db
        .prepare("SELECT * FROM personal_traits ORDER BY evidence_count DESC, updated_at DESC")
        .all() as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        traitId: String(r.trait_id),
        category: String(r.category) as TraitCategory,
        content: String(r.content),
        confidence: Number(r.confidence ?? 0.85),
        evidenceCount: Number(r.evidence_count ?? 1),
        source: String(r.source ?? "manual"),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
    });
  }

  public upsertPersonalTrait(input: {
    traitId?: string;
    category: TraitCategory;
    content: string;
    confidence?: number;
    source?: string;
  }): PersonalTrait {
    const now = utcNowIso();
    const id = input.traitId ?? `trait-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return this.writeTx((db) => {
      const existing = db
        .prepare("SELECT * FROM personal_traits WHERE trait_id = ?")
        .get(id) as Record<string, unknown> | undefined;
      if (existing) {
        const nextCount = Number(existing.evidence_count ?? 1) + 1;
        db.prepare(
          "UPDATE personal_traits SET content = ?, category = ?, evidence_count = ?, updated_at = ? WHERE trait_id = ?",
        ).run(input.content, input.category, nextCount, now, id);
        return {
          traitId: id,
          category: input.category,
          content: input.content,
          confidence: Math.min(1, Number(existing.confidence ?? 0.85) + 0.05),
          evidenceCount: nextCount,
          source: String(existing.source ?? "manual"),
          createdAt: String(existing.created_at),
          updatedAt: now,
        };
      }
      db.prepare(
        `INSERT INTO personal_traits (trait_id, category, content, confidence, evidence_count, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(id, input.category, input.content, input.confidence ?? 0.85, input.source ?? "manual", now, now);
      return {
        traitId: id,
        category: input.category,
        content: input.content,
        confidence: input.confidence ?? 0.85,
        evidenceCount: 1,
        source: input.source ?? "manual",
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  public reinforcePersonalTrait(traitId: string): void {
    const now = utcNowIso();
    this.writeTx((db) => {
      db.prepare(
        "UPDATE personal_traits SET evidence_count = evidence_count + 1, confidence = MIN(1.0, confidence + 0.05), updated_at = ? WHERE trait_id = ?",
      ).run(now, traitId);
    });
  }

  public deletePersonalTrait(traitId: string): void {
    this.writeTx((db) => {
      db.prepare("DELETE FROM personal_traits WHERE trait_id = ?").run(traitId);
    });
  }

  private static rowToDistillation(r: Record<string, unknown>): DistillationVersion {
    return {
      version: Number(r.version),
      status: String(r.status ?? "accepted") as DistillationVersion["status"],
      trigger: String(r.trigger_text ?? ""),
      markdown: String(r.markdown ?? ""),
      createdAt: String(r.created_at ?? ""),
    };
  }

  public appendDistillationVersion(input: {
    trigger: string;
    markdown: string;
    status?: "draft" | "accepted";
    createdAt?: string;
  }): DistillationVersion {
    const now = input.createdAt ?? utcNowIso();
    const status = input.status ?? "draft";
    return this.writeTx((db) => {
      if (status === "draft") {
        db.prepare("UPDATE distillation_versions SET status = 'discarded' WHERE status = 'draft'").run();
      }
      const info = db
        .prepare(
          `INSERT INTO distillation_versions (status, trigger_text, markdown, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(status, input.trigger, input.markdown, now);
      return {
        version: Number(info.lastInsertRowid),
        status,
        trigger: input.trigger,
        markdown: input.markdown,
        createdAt: now,
      };
    });
  }

  public acceptDistillationDraft(version: number, editedMarkdown?: string): DistillationVersion {
    const now = utcNowIso();
    return this.writeTx((db) => {
      const row = db
        .prepare("SELECT * FROM distillation_versions WHERE version = ?")
        .get(version) as Record<string, unknown> | undefined;
      if (!row) throw new Error(`Distillation draft not found: v${version}`);
      const finalMd = editedMarkdown !== undefined ? editedMarkdown : String(row.markdown ?? "");
      db.prepare(
        "UPDATE distillation_versions SET status = 'accepted', markdown = ?, created_at = ? WHERE version = ?",
      ).run(finalMd, now, version);
      return {
        version,
        status: "accepted",
        trigger: String(row.trigger_text ?? ""),
        markdown: finalMd,
        createdAt: now,
      };
    });
  }

  public discardDistillationDraft(version: number): void {
    this.writeTx((db) => {
      db.prepare("UPDATE distillation_versions SET status = 'discarded' WHERE version = ?").run(
        version,
      );
    });
  }

  public getDistillationPage(page = 1, pageSize = 1): DistillationPage {
    return this.readOnly((db) => {
      const safePage = Math.max(1, Math.floor(page));
      const safeSize = Math.max(1, Math.min(20, Math.floor(pageSize)));
      const totalRow = db
        .prepare("SELECT COUNT(*) as cnt FROM distillation_versions WHERE status = 'accepted'")
        .get() as { cnt: number };
      const total = Number(totalRow?.cnt ?? 0);
      const totalPages = Math.max(1, Math.ceil(total / safeSize));
      const latestRow = db
        .prepare(
          "SELECT * FROM distillation_versions WHERE status = 'accepted' ORDER BY version DESC LIMIT 1",
        )
        .get() as Record<string, unknown> | undefined;
      const draftRow = db
        .prepare(
          "SELECT * FROM distillation_versions WHERE status = 'draft' ORDER BY version DESC LIMIT 1",
        )
        .get() as Record<string, unknown> | undefined;
      const offset = (safePage - 1) * safeSize;
      const rows = db
        .prepare(
          "SELECT * FROM distillation_versions WHERE status = 'accepted' ORDER BY version DESC LIMIT ? OFFSET ?",
        )
        .all(safeSize, offset) as Array<Record<string, unknown>>;
      return {
        latest: latestRow && latestRow.version != null ? StateDB.rowToDistillation(latestRow) : null,
        pendingDraft: draftRow && draftRow.version != null ? StateDB.rowToDistillation(draftRow) : null,
        items: rows.map((r) => StateDB.rowToDistillation(r)),
        page: safePage,
        pageSize: safeSize,
        total,
        totalPages,
      };
    });
  }

  /** Return active vault cards that have never been woven or were updated after their last weave. */
  public listUnwovenCards(limit = 5): Card[] {
    return this.readOnly((db) => {
      const rows = db
        .prepare(
          `SELECT * FROM cards
           WHERE source_zone = 'vault'
             AND valid_to IS NULL
             AND (woven_at IS NULL OR updated_at > woven_at)
           ORDER BY (woven_at IS NOT NULL) ASC, updated_at DESC
           LIMIT ?`,
        )
        .all(Math.max(1, Math.floor(limit))) as Array<Record<string, unknown>>;
      return rows.map((r) => StateDB.rowToCard(r));
    });
  }

  /** Advance the incremental semantic weaving cursor for a card. */
  public markCardWoven(cardId: string): void {
    const now = utcNowIso();
    this.writeTx((db) => {
      db.prepare("UPDATE cards SET woven_at = ? WHERE card_id = ?").run(now, cardId);
    });
  }

  /** Harvest recent human feedback & rating evidence from recall_events for DistillerAgent. */
  public listRecentFeedbackSignals(limit = 8): string[] {
    return this.readOnly((db) => {
      const rows = db
        .prepare(
          `SELECT r.reward, r.evidence, c.title
           FROM recall_events r
           LEFT JOIN cards c ON c.card_id = r.card_id
           WHERE r.evidence IS NOT NULL AND TRIM(r.evidence) != ''
           ORDER BY COALESCE(r.resolved_at, r.recalled_at) DESC
           LIMIT ?`,
        )
        .all(Math.max(1, Math.floor(limit))) as Array<{
        reward: number | null;
        evidence: string;
        title: string | null;
      }>;
      return rows.map((r) => {
        const sign = Number(r.reward ?? 0) >= 0 ? "+1" : "-1";
        return `[${sign}] ${r.title ?? "unknown"}: ${String(r.evidence)}`;
      });
    });
  }

  /** Record a card read event in recall_events and increment cards.recall_count. */
  public recordRecall(cardId: string, query = ""): string {
    const now = utcNowIso();
    const recallId = `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.writeTx((db) => {
      db.prepare(
        `INSERT INTO recall_events (recall_id, card_id, query, recalled_at)
         VALUES (?, ?, ?, ?)`,
      ).run(recallId, cardId, query, now);
      db.prepare("UPDATE cards SET recall_count = recall_count + 1 WHERE card_id = ?").run(cardId);
    });
    return recallId;
  }

  /** Check whether a card has been read via knowledge.read within the last N hours. */
  public hasRecentRecall(cardId: string, hours = 24): boolean {
    const cutoff = new Date(Date.now() - hours * 3_600_000).toISOString();
    return this.readOnly((db) => {
      const row = db
        .prepare(
          `SELECT 1 AS hit FROM recall_events
           WHERE card_id = ? AND outcome IS NULL AND recalled_at >= ?
           LIMIT 1`,
        )
        .get(cardId, cutoff) as { hit?: number } | undefined;
      return Boolean(row && row.hit === 1);
    });
  }

  /** Batch incremental upsert in a single transaction; skips cards whose content_hash & source_zone are unchanged. */
  public upsertCards(
    cards: Card[],
    tokensFn: (card: Card) => { title: string; tags: string; body: string },
  ): { changed: number; changedIds: string[] } {
    if (cards.length === 0) return { changed: 0, changedIds: [] };
    return this.writeTx((db) => {
      const existingRows = db
        .prepare("SELECT card_id, content_hash, source_zone, rel_path, status, valid_to FROM cards")
        .all() as Array<{
        card_id: string;
        content_hash: string;
        source_zone: string;
        rel_path: string;
        status: string;
        valid_to: string | null;
      }>;
      const existingMap = new Map(existingRows.map((r) => [String(r.card_id), r]));

      const upsertStmt = db.prepare(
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
      );
      const delFts = db.prepare("DELETE FROM cards_fts WHERE card_id = ?");
      const insFts = db.prepare(
        "INSERT INTO cards_fts (card_id, title_tok, tags_tok, body_tok) VALUES (?, ?, ?, ?)",
      );

      const changedIds: string[] = [];
      for (const card of cards) {
        const prev = existingMap.get(card.cardId);
        if (
          prev &&
          prev.content_hash === card.contentHash &&
          prev.source_zone === card.sourceZone &&
          prev.rel_path === card.relPath &&
          prev.status === card.status &&
          (prev.valid_to ?? null) === (card.validTo ?? null)
        ) {
          continue;
        }
        upsertStmt.run(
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
        const toks = tokensFn(card);
        delFts.run(card.cardId);
        insFts.run(card.cardId, toks.title, toks.tags, toks.body);
        changedIds.push(card.cardId);
      }
      return { changed: changedIds.length, changedIds };
    });
  }

  /** Remove ghost cards (plus FTS, embeddings, and incident edges) whose files no longer exist on disk. */
  public deleteCardsNotIn(keepIds: Set<string>, sourceZone: "vault" | "draft"): string[] {
    return this.writeTx((db) => {
      const rows = db
        .prepare("SELECT card_id FROM cards WHERE source_zone = ?")
        .all(sourceZone) as Array<{ card_id: string }>;
      const toDelete = rows.map((r) => String(r.card_id)).filter((id) => !keepIds.has(id));
      if (toDelete.length === 0) return [];

      const delCard = db.prepare("DELETE FROM cards WHERE card_id = ?");
      const delFts = db.prepare("DELETE FROM cards_fts WHERE card_id = ?");
      const delEmb = db.prepare("DELETE FROM embeddings WHERE card_id = ?");
      const delEdges = db.prepare("DELETE FROM graph_edges WHERE src_id = ? OR dst_id = ?");

      for (const id of toDelete) {
        delCard.run(id);
        delFts.run(id);
        delEmb.run(id);
        delEdges.run(id, id);
      }
      return toDelete;
    });
  }

  /** Batch-fetch cards by IDs in a single read connection (T18). */
  public getCardsByIds(cardIds: string[]): Map<string, Card> {
    if (cardIds.length === 0) return new Map();
    const unique = [...new Set(cardIds)];
    return this.readOnly((db) => {
      const placeholders = unique.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT * FROM cards WHERE card_id IN (${placeholders})`)
        .all(...unique) as Array<Record<string, unknown>>;
      const map = new Map<string, Card>();
      for (const r of rows) {
        const c = StateDB.rowToCard(r);
        map.set(c.cardId, c);
      }
      return map;
    });
  }

  public getMeta(key: string): string | null {
    return this.readOnly((db) => {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
        | { value?: string | null }
        | undefined;
      return row && row.value != null ? String(row.value) : null;
    });
  }

  public setMeta(key: string, value: string): void {
    this.writeTx((db) => {
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
    });
  }

  /** Harvest feedback signals strictly newer than lastRowId for watermarked Distiller triggering (T12). */
  public listFeedbackSignalsSince(
    lastRowId: number,
    limit = 12,
  ): { signals: string[]; maxRowId: number } {
    return this.readOnly((db) => {
      const rows = db
        .prepare(
          `SELECT r.rowid AS rid, r.reward, r.evidence, c.title
           FROM recall_events r
           LEFT JOIN cards c ON c.card_id = r.card_id
           WHERE r.rowid > ? AND r.evidence IS NOT NULL AND TRIM(r.evidence) != ''
           ORDER BY r.rowid ASC
           LIMIT ?`,
        )
        .all(Math.floor(lastRowId), Math.max(1, Math.floor(limit))) as Array<{
        rid: number;
        reward: number | null;
        evidence: string;
        title: string | null;
      }>;
      let maxRowId = lastRowId;
      const signals = rows.map((r) => {
        if (Number(r.rid) > maxRowId) maxRowId = Number(r.rid);
        const sign = Number(r.reward ?? 0) >= 0 ? "+1" : "-1";
        return `[${sign}] ${r.title ?? "unknown"}: ${String(r.evidence)}`;
      });
      return { signals, maxRowId };
    });
  }

  /** Record a Critic+Gate-approved proposal hit for repeat auto-promotion (T16b). */
  public recordProposalHit(fingerprint: string, runId: string): string[] {
    const now = utcNowIso();
    return this.writeTx((db) => {
      db.prepare(
        `INSERT OR IGNORE INTO proposal_hits (fingerprint, run_id, approved_at)
         VALUES (?, ?, ?)`,
      ).run(fingerprint, runId, now);
      const rows = db
        .prepare("SELECT run_id FROM proposal_hits WHERE fingerprint = ? ORDER BY approved_at ASC")
        .all(fingerprint) as Array<{ run_id: string }>;
      return rows.map((r) => String(r.run_id));
    });
  }

  public clearProposalHits(fingerprint: string): void {
    this.writeTx((db) => {
      db.prepare("DELETE FROM proposal_hits WHERE fingerprint = ?").run(fingerprint);
    });
  }

  public getTranscriptCursor(
    filePath: string,
  ): { filePath: string; sourceType: string; byteOffset: number; fileMtimeMs: number; lastIngestedAt: string } | null {
    const norm = path.resolve(filePath);
    return this.readOnly((db) => {
      const row = db
        .prepare("SELECT * FROM transcript_cursors WHERE file_path = ?")
        .get(norm) as Record<string, unknown> | undefined;
      if (!row || row.file_path == null) return null;
      return {
        filePath: String(row.file_path),
        sourceType: String(row.source_type),
        byteOffset: Number(row.byte_offset ?? 0),
        fileMtimeMs: Number(row.file_mtime_ms ?? 0),
        lastIngestedAt: String(row.last_ingested_at ?? ""),
      };
    });
  }

  public upsertTranscriptCursor(
    filePath: string,
    sourceType: string,
    byteOffset: number,
    fileMtimeMs: number,
  ): void {
    const norm = path.resolve(filePath);
    const now = utcNowIso();
    this.writeTx((db) => {
      db.prepare(
        `INSERT OR REPLACE INTO transcript_cursors (file_path, source_type, byte_offset, file_mtime_ms, last_ingested_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(norm, sourceType, Math.max(0, Math.floor(byteOffset)), Math.floor(fileMtimeMs), now);
    });
  }

  public listTranscriptCursors(): Array<{
    filePath: string;
    sourceType: string;
    byteOffset: number;
    fileMtimeMs: number;
    lastIngestedAt: string;
  }> {
    return this.readOnly((db) => {
      const rows = db
        .prepare("SELECT * FROM transcript_cursors ORDER BY last_ingested_at DESC")
        .all() as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        filePath: String(row.file_path),
        sourceType: String(row.source_type),
        byteOffset: Number(row.byte_offset ?? 0),
        fileMtimeMs: Number(row.file_mtime_ms ?? 0),
        lastIngestedAt: String(row.last_ingested_at ?? ""),
      }));
    });
  }
}
