import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ADMISSIBLE_CARD_TYPES,
  type AdmissibleCardType,
  type MnemosConfig,
} from "@mnemos/shared";
import { ensureInside } from "../config/index.js";
import { parseMarkdownNote, renderMarkdownNote, slugifyTitle, utcNowIso } from "./markdown.js";

const ALLOWED_SET = new Set<string>(ADMISSIBLE_CARD_TYPES);

const SECRET_RULES: Array<[RegExp, string, string]> = [
  [/sk-[A-Za-z0-9_-]{16,}/g, "[REDACTED_API_KEY]", "redacted:[REDACTED_API_KEY]"],
  [/ghp_[A-Za-z0-9]{20,}/g, "[REDACTED_GITHUB_TOKEN]", "redacted:[REDACTED_GITHUB_TOKEN]"],
  [/AKIA[0-9A-Z]{16}/g, "[REDACTED_AWS_KEY]", "redacted:[REDACTED_AWS_KEY]"],
  [/(bearer\s+)[A-Za-z0-9._-]{20,}/gi, "$1[REDACTED_TOKEN]", "redacted:[REDACTED_TOKEN]"],
  [
    /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
    "redacted:[REDACTED_PRIVATE_KEY]",
  ],
  [
    /\b(password|passwd|secret|token|api[_-]?key)(\s*[:=]\s*)\S+/gi,
    "$1$2[REDACTED_SECRET]",
    "redacted:[REDACTED_SECRET]",
  ],
  [
    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    "[REDACTED_JWT]",
    "redacted:[REDACTED_JWT]",
  ],
  [
    /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi,
    "$1[REDACTED_CREDENTIALS]@",
    "redacted:[REDACTED_CREDENTIALS]",
  ],
];

const INJECTION_RULES: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/gi,
  /disregard\s+system\s+prompt/gi,
  /<\s*system\s*>/gi,
];

export function sanitizeText(input: string): { cleaned: string; warnings: string[] } {
  let cleaned = input;
  const warnings: string[] = [];
  for (const [re, repl, label] of SECRET_RULES) {
    const fresh = new RegExp(re.source, re.flags);
    const next = cleaned.replace(fresh, repl);
    if (next !== cleaned) {
      cleaned = next;
      warnings.push(label);
    }
  }
  for (const re of INJECTION_RULES) {
    const fresh = new RegExp(re.source, re.flags);
    const next = cleaned.replace(fresh, "[NEUTRALIZED_DIRECTIVE]");
    if (next !== cleaned) {
      cleaned = next;
      warnings.push("neutralized:prompt_injection");
    }
  }
  return { cleaned, warnings };
}

export function validateAmac(
  cardType: string,
  title: string,
  body: string,
  provenance: unknown,
): { ok: boolean; reason: string } {
  if (!ALLOWED_SET.has(cardType)) {
    return { ok: false, reason: `Rejected by A-MAC: invalid cardType '${cardType}'` };
  }
  if (title.trim().length < 3) {
    return { ok: false, reason: "Rejected by A-MAC: title too short (<3 chars)" };
  }
  if (body.trim().length < 15) {
    return { ok: false, reason: "Rejected by A-MAC: body too short (<15 chars)" };
  }
  if (!provenance || (typeof provenance === "string" && provenance.trim().length < 3)) {
    return { ok: false, reason: "Rejected by A-MAC: concrete provenance required" };
  }
  return { ok: true, reason: "ok" };
}

export interface DraftSummary {
  cardId: string;
  action: string;
  cardType: AdmissibleCardType;
  title: string;
  targetDir: string;
  supersedesId: string | null;
  createdAt: string;
  expiresAt: string;
  daysRemaining: number;
  filePath: string;
}

export function createDraft(
  config: MnemosConfig,
  input: {
    action: "NOOP" | "UPDATE" | "SUPERSEDE" | "ADD";
    cardType: AdmissibleCardType;
    title: string;
    body: string;
    provenance: Record<string, unknown> | string;
    targetDir?: string;
    tags?: string[];
    supersedesId?: string | null;
    derivedFrom?: string[];
    visibility?: "private" | "public";
  },
): { cardId: string; filePath: string; targetDir: string; expiresAt: string; warnings: string[] } {
  const check = validateAmac(input.cardType, input.title, input.body, input.provenance);
  if (!check.ok) throw new Error(check.reason);

  const { cleaned: cleanTitle, warnings: wt } = sanitizeText(input.title);
  const { cleaned: cleanBody, warnings: wb } = sanitizeText(input.body);

  const now = new Date();
  const expires = new Date(now.getTime() + config.draft_ttl_days * 86_400_000);
  const hash = crypto
    .createHash("sha256")
    .update(`${cleanTitle}|${now.toISOString()}`)
    .digest("hex")
    .slice(0, 8);
  const cardId = `draft-${input.cardType.slice(0, 3)}-${hash}`;

  const routed = (
    input.targetDir ||
    config.vault.routing[input.cardType] ||
    config.vault.allowlist[0] ||
    "02-Notes"
  )
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");

  const allowed = config.vault.allowlist.some((prefix) => {
    const cleanP = prefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    return routed === cleanP || routed.startsWith(`${cleanP}/`);
  });
  if (!allowed) {
    throw new Error(`targetDir '${routed}' is outside vault.allowlist`);
  }

  const draftsDir = path.resolve(config.drafts_dir);
  fs.mkdirSync(draftsDir, { recursive: true });
  const filePath = ensureInside(
    draftsDir,
    path.join(draftsDir, `${cardId}-${slugifyTitle(cleanTitle)}.md`),
  );

  const prov =
    typeof input.provenance === "string" ? { summary: input.provenance } : input.provenance;
  const meta: Record<string, unknown> = {
    card_id: cardId,
    title: cleanTitle,
    card_type: input.cardType,
    action: input.action,
    status: "draft",
    visibility: input.visibility ?? "private",
    target_dir: routed,
    tags: [...new Set([...(input.tags ?? []), input.cardType])].sort(),
    provenance: prov,
    valid_from: now.toISOString(),
    valid_to: null,
    supersedes: input.supersedesId ?? null,
    derived_from: input.derivedFrom ?? [],
    created_at: now.toISOString(),
    expires_at: expires.toISOString(),
  };

  fs.writeFileSync(filePath, renderMarkdownNote(meta, `# ${cleanTitle}\n\n${cleanBody}`), "utf-8");

  return {
    cardId,
    filePath,
    targetDir: routed,
    expiresAt: expires.toISOString(),
    warnings: [...wt, ...wb],
  };
}

export function listDrafts(config: MnemosConfig): DraftSummary[] {
  const draftsDir = path.resolve(config.drafts_dir);
  if (!fs.existsSync(draftsDir)) return [];
  const nowMs = Date.now();
  const out: DraftSummary[] = [];
  for (const name of fs.readdirSync(draftsDir).sort()) {
    if (!name.endsWith(".md")) continue;
    const fp = path.join(draftsDir, name);
    const { meta } = parseMarkdownNote(fs.readFileSync(fp, "utf-8"));
    const expStr = String(meta.expires_at ?? utcNowIso());
    const expMs = Date.parse(expStr);
    const daysRemaining = Number.isNaN(expMs)
      ? config.draft_ttl_days
      : Math.max(0, Math.floor((expMs - nowMs) / 86_400_000));
    out.push({
      cardId: String(meta.card_id ?? name.slice(0, -3)),
      action: String(meta.action ?? "ADD"),
      cardType: (String(meta.card_type ?? "pitfall") as AdmissibleCardType),
      title: String(meta.title ?? name.slice(0, -3)),
      targetDir: String(meta.target_dir ?? ""),
      supersedesId: meta.supersedes ? String(meta.supersedes) : null,
      createdAt: String(meta.created_at ?? utcNowIso()),
      expiresAt: expStr,
      daysRemaining,
      filePath: fp,
    });
  }
  return out;
}

export function findDraftFile(config: MnemosConfig, cardId: string): string | null {
  const draftsDir = path.resolve(config.drafts_dir);
  if (!fs.existsSync(draftsDir)) return null;
  for (const name of fs.readdirSync(draftsDir)) {
    if (!name.endsWith(".md")) continue;
    const fp = path.join(draftsDir, name);
    const { meta } = parseMarkdownNote(fs.readFileSync(fp, "utf-8"));
    if (String(meta.card_id ?? "") === cardId || name.startsWith(cardId)) return fp;
  }
  return null;
}

export function discardDraft(config: MnemosConfig, cardId: string): boolean {
  const fp = findDraftFile(config, cardId);
  if (fp && fs.existsSync(fp)) {
    fs.rmSync(fp, { force: true });
    return true;
  }
  return false;
}

export function gcExpiredDrafts(config: MnemosConfig): string[] {
  const draftsDir = path.resolve(config.drafts_dir);
  if (!fs.existsSync(draftsDir)) return [];
  const nowMs = Date.now();
  const removed: string[] = [];
  for (const name of fs.readdirSync(draftsDir)) {
    if (!name.endsWith(".md")) continue;
    const fp = path.join(draftsDir, name);
    const { meta } = parseMarkdownNote(fs.readFileSync(fp, "utf-8"));
    const expMs = Date.parse(String(meta.expires_at ?? ""));
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      fs.rmSync(fp, { force: true });
      removed.push(String(meta.card_id ?? name.slice(0, -3)));
    }
  }
  return removed;
}
