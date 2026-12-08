import type { SearchHit } from "@mnemos/shared";
import type { StateDB } from "../storage/db.js";
import { OllamaEmbeddingClient } from "./embeddings.js";
import { applyMemRLRerank, cosineSimilarity, rrfScore } from "./scoring.js";

/** Bilingual tokenizer (Latin words + CJK bigrams for FTS5 indexing & querying). */
export function tokenizeText(text: string): string[] {
  const chunks = text.toLowerCase().match(/[\w\u4e00-\u9fff]+/g) ?? [];
  const out: string[] = [];
  for (const chunk of chunks) {
    out.push(chunk);
    if (/^[\u4e00-\u9fff]+$/.test(chunk) && chunk.length > 2) {
      for (let i = 0; i < chunk.length - 1; i++) {
        out.push(chunk.slice(i, i + 2));
      }
    }
  }
  return [...new Set(out)];
}

export function buildFts5MatchExpr(query: string): string {
  const tokens = tokenizeText(query).slice(0, 12);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

/**
 * Synchronous Stage 1 (SQLite FTS5 BM25 or token-weighted fallback) + Stage 2 (MemRL Q-value rerank).
 */
export function searchCards(
  db: StateDB,
  query: string,
  opts?: { cardTypes?: string[]; limit?: number; includeDrafts?: boolean },
): SearchHit[] {
  const qTokens = tokenizeText(query);
  if (qTokens.length === 0) return [];

  // Stage 1A: Try native SQLite FTS5 weighted BM25 (title 5x / tags 3x / body 1x)
  // Batch-fetch only matched card IDs instead of loading the entire Vault body into memory (T18).
  const ftsHits = db.hasFts5
    ? db.searchFts5(buildFts5MatchExpr(query), Math.max((opts?.limit ?? 5) * 4, 20))
    : [];

  const stage1Map = new Map<string, number>();
  let cardById: Map<string, ReturnType<StateDB["listCards"]>[number]>;

  if (ftsHits.length > 0) {
    const fetched = db.getCardsByIds(ftsHits.map((h) => h.cardId));
    cardById = new Map();
    for (const [id, c] of fetched.entries()) {
      if (c.validTo) continue;
      if (!opts?.includeDrafts && c.sourceZone !== "vault") continue;
      cardById.set(id, c);
    }
    for (const fh of ftsHits) {
      if (cardById.has(fh.cardId)) stage1Map.set(fh.cardId, fh.bm25Score);
    }
  } else {
    const cards = db.listCards({
      sourceZone: opts?.includeDrafts ? undefined : "vault",
      includeSuperseded: false,
    });
    cardById = new Map(cards.map((c) => [c.cardId, c]));
    for (const c of cards) {
      const titleLow = c.title.toLowerCase();
      const tagsLow = c.tags.join(" ").toLowerCase();
      const bodyLow = c.body.toLowerCase();
      let rawScore = 0;
      for (const tok of qTokens) {
        if (titleLow.includes(tok)) rawScore += 5;
        if (tagsLow.includes(tok)) rawScore += 3;
        if (bodyLow.includes(tok)) rawScore += 1;
      }
      if (rawScore > 0) stage1Map.set(c.cardId, rawScore);
    }
  }

  const hits: SearchHit[] = [];
  for (const [cardId, bm25Score] of stage1Map.entries()) {
    const c = cardById.get(cardId);
    if (!c) continue;
    if (opts?.cardTypes && opts.cardTypes.length > 0 && !opts.cardTypes.includes(c.cardType)) {
      continue;
    }
    const finalScore = applyMemRLRerank(bm25Score, c.qValue);
    const compact = c.body.replace(/\s+/g, " ").trim();
    hits.push({
      cardId: c.cardId,
      title: c.title,
      cardType: c.cardType,
      relPath: c.relPath,
      snippet: compact.length > 180 ? `${compact.slice(0, 180)}...` : compact,
      bm25Score: Number(bm25Score.toFixed(4)),
      vecScore: 0,
      qValue: c.qValue,
      finalScore,
      tags: c.tags,
      status: c.status,
    });
  }

  hits.sort((a, b) => b.finalScore - a.finalScore);
  return hits.slice(0, opts?.limit ?? 5);
}

/**
 * Full Hybrid Search: Stage 1 (FTS5 BM25 + Ollama Vector RRF Fusion) + Stage 2 (MemRL Q-value rerank).
 */
export async function hybridSearchCards(
  db: StateDB,
  query: string,
  opts?: {
    cardTypes?: string[];
    limit?: number;
    includeDrafts?: boolean;
    ollama?: OllamaEmbeddingClient;
  },
): Promise<SearchHit[]> {
  const baseHits = searchCards(db, query, { ...opts, limit: Math.max((opts?.limit ?? 5) * 4, 20) });
  const embeds = db.getAllEmbeddings();
  const ollama = opts?.ollama ?? new OllamaEmbeddingClient();
  if (embeds.size === 0) return baseHits.slice(0, opts?.limit ?? 5);

  const qVec = await ollama.embed(query);
  if (!qVec) return baseHits.slice(0, opts?.limit ?? 5);

  const vecScored: Array<{ cardId: string; sim: number }> = [];
  for (const [cid, vec] of embeds.entries()) {
    const sim = cosineSimilarity(qVec, vec);
    if (sim > 0.25) vecScored.push({ cardId: cid, sim });
  }
  vecScored.sort((a, b) => b.sim - a.sim);

  const ftsRank = new Map(baseHits.map((h, i) => [h.cardId, i + 1]));
  const vecRank = new Map(vecScored.map((v, i) => [v.cardId, i + 1]));
  const vecSimMap = new Map(vecScored.map((v) => [v.cardId, v.sim]));
  const candidateIds = new Set([...ftsRank.keys(), ...vecRank.keys()]);

  const candidateCards = db.getCardsByIds([...candidateIds]);
  const fused: SearchHit[] = [];
  for (const cid of candidateIds) {
    const c = candidateCards.get(cid);
    if (!c || c.validTo) continue;
    if (!opts?.includeDrafts && c.sourceZone === "draft") continue;
    if (opts?.cardTypes && opts.cardTypes.length > 0 && !opts.cardTypes.includes(c.cardType)) {
      continue;
    }
    const ranks: number[] = [];
    if (ftsRank.has(cid)) ranks.push(ftsRank.get(cid)!);
    if (vecRank.has(cid)) ranks.push(vecRank.get(cid)!);
    const stage1 = rrfScore(ranks);
    const finalScore = applyMemRLRerank(stage1, c.qValue);
    const compact = c.body.replace(/\s+/g, " ").trim();
    fused.push({
      cardId: c.cardId,
      title: c.title,
      cardType: c.cardType,
      relPath: c.relPath,
      snippet: compact.length > 180 ? `${compact.slice(0, 180)}...` : compact,
      bm25Score: baseHits.find((h) => h.cardId === cid)?.bm25Score ?? 0,
      vecScore: Number((vecSimMap.get(cid) ?? 0).toFixed(4)),
      qValue: c.qValue,
      finalScore,
      tags: c.tags,
      status: c.status,
    });
  }

  fused.sort((a, b) => b.finalScore - a.finalScore);
  return fused.slice(0, opts?.limit ?? 5);
}
