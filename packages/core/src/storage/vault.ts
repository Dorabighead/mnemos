import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CARD_TYPES, type Card, type MnemosConfig, type SemanticEdge } from "@mnemos/shared";
import { ensureInside } from "../config/index.js";
import { tokenizeText } from "../retrieval/search.js";
import type { OllamaEmbeddingClient } from "../retrieval/embeddings.js";
import type { StateDB } from "./db.js";
import { findDraftFile } from "./drafts.js";
import { parseMarkdownNote, renderMarkdownNote, slugifyTitle, utcNowIso } from "./markdown.js";

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
const VALID_CARD_TYPES = new Set<string>(CARD_TYPES);

function walkMarkdown(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdown(full));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(full);
    }
  }
  return results.sort();
}

function extractTitle(meta: Record<string, unknown>, body: string, fallback: string): string {
  if (typeof meta.title === "string" && meta.title.trim()) return meta.title.trim();
  for (const line of body.split(/\r?\n/)) {
    if (line.trim().startsWith("# ")) return line.trim().slice(2).trim();
  }
  return fallback;
}

export function scanVaultAndDrafts(
  config: MnemosConfig,
  db: StateDB,
): {
  vaultScanned: number;
  draftsScanned: number;
  changed: number;
  changedIds: string[];
  deleted: string[];
  edgesIndexed: number;
  autoMoc: string;
} {
  const vaultRoot = path.resolve(config.vault.root);
  const autoMocRel = config.vault.auto_moc_file.replace(/\\/g, "/");
  const allCards: Card[] = [];

  const byId = new Set<string>();
  const byStem = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const byRelNoExt = new Map<string, string>();

  let vaultScanned = 0;
  for (const relDir of config.vault.allowlist) {
    const absDir = ensureInside(vaultRoot, path.join(vaultRoot, relDir));
    for (const fp of walkMarkdown(absDir)) {
      const relPath = path.relative(vaultRoot, fp).replace(/\\/g, "/");
      if (relPath === autoMocRel) continue;
      const raw = fs.readFileSync(fp, "utf-8");
      const { meta, body } = parseMarkdownNote(raw);
      const stat = fs.statSync(fp);
      const mtimeIso = stat.mtime.toISOString().replace(/\.\d{3}Z$/, "Z");
      const stem = path.basename(fp, ".md");
      const cardId =
        typeof meta.card_id === "string" && meta.card_id.trim()
          ? meta.card_id.trim()
          : `card-${crypto.createHash("sha256").update(relPath).digest("hex").slice(0, 10)}`;
      const title = extractTitle(meta, body, stem);
      const rawType = String(meta.card_type ?? "note").toLowerCase();
      const cardType = (VALID_CARD_TYPES.has(rawType) ? rawType : "note") as Card["cardType"];
      const validTo = meta.valid_to ? String(meta.valid_to) : null;
      const tags = Array.isArray(meta.tags) ? meta.tags.map(String) : [];

      const card: Card = {
        cardId,
        title,
        cardType,
        status: validTo ? "superseded" : String(meta.status ?? "active"),
        visibility: String(meta.visibility ?? "private") === "public" ? "public" : "private",
        filePath: fp,
        relPath,
        contentHash: crypto.createHash("sha256").update(raw).digest("hex"),
        body,
        tags,
        provenance:
          meta.provenance && typeof meta.provenance === "object"
            ? (meta.provenance as Record<string, unknown>)
            : {},
        qValue: db.getCard(cardId)?.qValue ?? 0,
        recallCount: db.getCard(cardId)?.recallCount ?? 0,
        validFrom: String(meta.valid_from ?? meta.created_at ?? mtimeIso),
        validTo,
        supersedesId: meta.supersedes ? String(meta.supersedes) : null,
        derivedFrom: Array.isArray(meta.derived_from) ? meta.derived_from.map(String) : [],
        createdAt: String(meta.created_at ?? mtimeIso),
        updatedAt: String(meta.updated_at ?? mtimeIso),
        sourceZone: "vault",
      };
      allCards.push(card);
      byId.add(cardId);
      byStem.set(stem.toLowerCase(), cardId);
      byTitle.set(title.toLowerCase(), cardId);
      byRelNoExt.set(relPath.slice(0, -3).toLowerCase(), cardId);
      vaultScanned++;
    }
  }

  let draftsScanned = 0;
  const draftsDir = path.resolve(config.drafts_dir);
  for (const fp of walkMarkdown(draftsDir)) {
    const raw = fs.readFileSync(fp, "utf-8");
    const { meta, body } = parseMarkdownNote(raw);
    const stem = path.basename(fp, ".md");
    const cardId = String(meta.card_id ?? stem);
    const title = extractTitle(meta, body, stem);
    const rawType = String(meta.card_type ?? "pitfall").toLowerCase();
    const cardType = (VALID_CARD_TYPES.has(rawType) ? rawType : "pitfall") as Card["cardType"];
    const now = utcNowIso();
    const card: Card = {
      cardId,
      title,
      cardType,
      status: "draft",
      visibility: "private",
      filePath: fp,
      relPath: `.mnemos-drafts/${path.basename(fp)}`,
      contentHash: crypto.createHash("sha256").update(raw).digest("hex"),
      body,
      tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
      provenance:
        meta.provenance && typeof meta.provenance === "object"
          ? (meta.provenance as Record<string, unknown>)
          : {},
      qValue: 0,
      recallCount: 0,
      validFrom: String(meta.created_at ?? now),
      validTo: null,
      supersedesId: meta.supersedes ? String(meta.supersedes) : null,
      derivedFrom: Array.isArray(meta.derived_from) ? meta.derived_from.map(String) : [],
      createdAt: String(meta.created_at ?? now),
      updatedAt: now,
      sourceZone: "draft",
    };
    allCards.push(card);
    byId.add(cardId);
    byStem.set(stem.toLowerCase(), cardId);
    byTitle.set(title.toLowerCase(), cardId);
    draftsScanned++;
  }

  const resolveRef = (ref: string): string | null => {
    const trimmed = ref.trim();
    if (byId.has(trimmed)) return trimmed;
    const low = trimmed.toLowerCase().replace(/\.md$/, "");
    return byRelNoExt.get(low) ?? byStem.get(low) ?? byTitle.get(low) ?? null;
  };

  const { changed, changedIds } = db.upsertCards(allCards, (c) => ({
    title: tokenizeText(c.title).join(" "),
    tags: tokenizeText(c.tags.join(" ")).join(" "),
    body: tokenizeText(c.body).join(" "),
  }));

  const vaultIds = new Set(allCards.filter((c) => c.sourceZone === "vault").map((c) => c.cardId));
  const draftIds = new Set(allCards.filter((c) => c.sourceZone === "draft").map((c) => c.cardId));
  const deletedVault = db.deleteCardsNotIn(vaultIds, "vault");
  const deletedDrafts = db.deleteCardsNotIn(draftIds, "draft");
  const deleted = [...deletedVault, ...deletedDrafts];

  const edges: SemanticEdge[] = [];
  for (const c of allCards) {
    for (const match of c.body.matchAll(WIKILINK_RE)) {
      const dst = resolveRef(match[1] ?? "");
      if (dst && dst !== c.cardId) {
        edges.push({
          source: c.cardId,
          target: dst,
          edgeType: "wikilink",
          weight: 1.0,
          confidence: 1.0,
          label: "wikilink",
          reason: "显式 [[wikilink]] 引用",
          aiGenerated: false,
          feedbackScore: 0,
          createdAt: c.createdAt,
        });
      }
    }
    if (c.supersedesId) {
      const dst = resolveRef(c.supersedesId);
      if (dst && dst !== c.cardId) {
        edges.push({
          source: c.cardId,
          target: dst,
          edgeType: "supersedes",
          weight: 1.6,
          confidence: 1.0,
          label: "supersedes",
          reason: "双时态演进替代",
          aiGenerated: false,
          feedbackScore: 0,
          createdAt: c.createdAt,
        });
      }
    }
    for (const ref of c.derivedFrom) {
      const dst = resolveRef(ref);
      if (dst && dst !== c.cardId) {
        edges.push({
          source: c.cardId,
          target: dst,
          edgeType: "derived_from",
          weight: 1.2,
          confidence: 1.0,
          label: "derived_from",
          reason: "复盘因果溯源",
          aiGenerated: false,
          feedbackScore: 0,
          createdAt: c.createdAt,
        });
      }
    }
  }

  const edgesIndexed = db.upsertEdges(edges);
  const autoMoc = generateAutoMoc(config, db);
  return { vaultScanned, draftsScanned, changed, changedIds, deleted, edgesIndexed, autoMoc };
}

/** Optional post-scan embedding indexer (T14): embeds only newly changed cards when Ollama is reachable. */
export async function indexEmbeddingsForCards(
  db: StateDB,
  cardIds: string[],
  embedder: Pick<OllamaEmbeddingClient, "isAvailable" | "embed">,
  model = "qwen3-embedding:0.6b",
): Promise<number> {
  if (cardIds.length === 0) return 0;
  try {
    const ok = await embedder.isAvailable();
    if (!ok) return 0;
  } catch {
    return 0;
  }
  const cards = db.getCardsByIds(cardIds);
  let indexed = 0;
  for (const card of cards.values()) {
    const vec = await embedder.embed(`${card.title}\n${card.tags.join(" ")}\n${card.body.slice(0, 1500)}`);
    if (vec && vec.length > 0) {
      db.upsertEmbedding(card.cardId, model, vec);
      indexed += 1;
    }
  }
  return indexed;
}

export function generateAutoMoc(config: MnemosConfig, db: StateDB): string {
  const vaultRoot = path.resolve(config.vault.root);
  const mocPath = ensureInside(vaultRoot, path.join(vaultRoot, config.vault.auto_moc_file));
  const cards = db.listCards({ sourceZone: "vault", includeSuperseded: false });
  const lines = [
    "---",
    "title: mnemos Auto-MOC Index",
    `updated_at: ${utcNowIso()}`,
    "generated_by: mnemos",
    "---",
    "",
    "# 🧠 Knowledge Base Index (Auto-MOC)",
    "",
    `> Active vault cards: **${cards.length}**`,
    "",
  ];
  for (const c of cards.sort((a, b) => b.qValue - a.qValue)) {
    const noExt = c.relPath.replace(/\.md$/, "");
    lines.push(`- [[${noExt}|${c.title}]] (\`${c.cardType}\`, Q=${c.qValue.toFixed(2)})`);
  }
  fs.writeFileSync(mocPath, `${lines.join("\n")}\n`, "utf-8");
  return mocPath;
}

export function promoteDraftToVault(
  config: MnemosConfig,
  db: StateDB,
  cardId: string,
): { promotedId: string; destPath: string; gitCommit: string | null; warnings: string[] } {
  const draftPath = findDraftFile(config, cardId);
  if (!draftPath) throw new Error(`Draft not found: ${cardId}`);
  const { meta, body } = parseMarkdownNote(fs.readFileSync(draftPath, "utf-8"));
  const title = String(meta.title ?? cardId);
  const cardType = String(meta.card_type ?? "pitfall");
  const targetRel = String(
    meta.target_dir ?? config.vault.routing[cardType] ?? config.vault.allowlist[0] ?? "02-Notes",
  );
  const vaultRoot = path.resolve(config.vault.root);
  const destDir = ensureInside(vaultRoot, path.join(vaultRoot, targetRel));
  fs.mkdirSync(destDir, { recursive: true });

  const promotedId = cardId.replace(/^draft-/, "card-");
  const baseSlug = slugifyTitle(title);
  let destPath = ensureInside(destDir, path.join(destDir, `${baseSlug}.md`));
  if (fs.existsSync(destPath)) {
    const suffix = crypto.createHash("sha256").update(promotedId).digest("hex").slice(0, 8);
    destPath = ensureInside(destDir, path.join(destDir, `${baseSlug}-${suffix}.md`));
  }
  const now = utcNowIso();
  const newMeta: Record<string, unknown> = {
    card_id: promotedId,
    title,
    card_type: cardType,
    status: "active",
    visibility: meta.visibility ?? "private",
    tags: meta.tags ?? [cardType],
    provenance: meta.provenance ?? {},
    valid_from: now,
    valid_to: null,
    supersedes: meta.supersedes ?? null,
    derived_from: meta.derived_from ?? [],
    created_at: meta.created_at ?? now,
    updated_at: now,
  };

  fs.writeFileSync(destPath, renderMarkdownNote(newMeta, body), "utf-8");
  const touched = [destPath];

  if (meta.supersedes) {
    const oldCard = db.getCard(String(meta.supersedes));
    if (oldCard && oldCard.sourceZone === "vault" && fs.existsSync(oldCard.filePath)) {
      const parsed = parseMarkdownNote(fs.readFileSync(oldCard.filePath, "utf-8"));
      parsed.meta.status = "superseded";
      parsed.meta.valid_to = now;
      parsed.meta.superseded_by = promotedId;
      fs.writeFileSync(oldCard.filePath, renderMarkdownNote(parsed.meta, parsed.body), "utf-8");
      touched.push(oldCard.filePath);
    }
  }

  const warnings: string[] = [];
  let gitCommit: string | null = null;
  if (fs.existsSync(path.join(vaultRoot, ".git"))) {
    const rels = touched.map((p) => path.relative(vaultRoot, p).replace(/\\/g, "/"));
    const relSet = new Set(rels);
    try {
      const stagedOut = execFileSync("git", ["-C", vaultRoot, "diff", "--cached", "--name-only"], {
        encoding: "utf-8",
      });
      const foreignStaged = stagedOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !relSet.has(s));
      if (foreignStaged.length > 0) {
        warnings.push("foreign_staged_files");
      }
    } catch {
      // Ignore on fresh repos without HEAD
    }
    try {
      execFileSync("git", ["-C", vaultRoot, "add", "--", ...rels], { stdio: "pipe" });
      execFileSync(
        "git",
        ["-C", vaultRoot, "commit", "-m", `mnemos: promote ${promotedId}`, "--", ...rels],
        { stdio: "pipe" },
      );
      gitCommit = execFileSync("git", ["-C", vaultRoot, "rev-parse", "--short", "HEAD"], {
        encoding: "utf-8",
      }).trim();
    } catch (err: unknown) {
      gitCommit = null;
      const stderr =
        err && typeof err === "object" && "stderr" in err && (err as { stderr?: Buffer | string }).stderr
          ? String((err as { stderr?: Buffer | string }).stderr).trim()
          : err instanceof Error
            ? err.message
            : String(err);
      const reason = stderr.split(/\r?\n/)[0]?.slice(0, 160) || "unknown git error";
      warnings.push(`git_commit_failed: ${reason}`);
      console.warn(`[mnemos] git auto-commit failed for ${promotedId}: ${reason}`);
    }
  }

  fs.rmSync(draftPath, { force: true });
  scanVaultAndDrafts(config, db);
  return { promotedId, destPath, gitCommit, warnings };
}
