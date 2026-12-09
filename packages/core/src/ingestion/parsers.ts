import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TranscriptSourceSchema, type TranscriptSource } from "@mnemos/shared";
import type { LLMPort } from "../ports/index.js";
import { sanitizeText } from "../storage/drafts.js";

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
  /** Exact byte offset in the source file immediately after this JSONL line. */
  endOffset: number;
}

export interface DiscoveredTranscriptFile {
  filePath: string;
  source: TranscriptSource;
  sourceName: string;
  size: number;
  mtimeMs: number;
}

/**
 * Self-contained plugin contract (kept in core/src/ingestion/ for now;
 * cleanly extractable as a standalone `@mnemos/ingestor` npm package later).
 */
export interface IngestorPlugin {
  name: string;
  discover(sources: TranscriptSource[]): DiscoveredTranscriptFile[];
  readIncremental(
    filePath: string,
    previousOffset: number,
    maxBytes?: number,
  ): { chunk: string; startOffset: number; nextOffset: number; bytesRead: number };
  parse(
    chunk: string,
    startOffset: number,
    source: TranscriptSource,
  ): { turns: TranscriptTurn[]; redactedCount: number };
}

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
}

function matchFilePattern(filePath: string, pattern: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!pat || pat === "*" || pat === "*.jsonl") return base.endsWith(".jsonl");
  const escaped = pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(base);
}

function walkFiles(dir: string, matcher: (fp: string) => boolean, out: string[], depth = 0): void {
  if (depth > 6 || !fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkFiles(full, matcher, out, depth + 1);
    } else if (e.isFile() && matcher(full)) {
      out.push(full);
    }
  }
}

/** Read-only discovery of transcript files using declarative `file_pattern` per source. */
export function discoverTranscriptFiles(sources: TranscriptSource[]): DiscoveredTranscriptFile[] {
  const discovered: DiscoveredTranscriptFile[] = [];
  const seen = new Set<string>();

  for (const rawSrc of sources) {
    const src = TranscriptSourceSchema.parse(rawSrc);
    const sourceName = src.name ?? src.type ?? path.basename(src.path);
    const resolved = expandHomePath(src.path);
    if (!fs.existsSync(resolved)) continue;

    const files: string[] = [];
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      files.push(resolved);
    } else if (stat.isDirectory()) {
      walkFiles(resolved, (fp) => matchFilePattern(fp, src.file_pattern), files);
    }

    for (const fp of files) {
      const norm = path.resolve(fp);
      if (seen.has(norm)) continue;
      seen.add(norm);
      try {
        const fstat = fs.statSync(norm);
        if (fstat.size > 0) {
          discovered.push({
            filePath: norm,
            source: src,
            sourceName,
            size: fstat.size,
            mtimeMs: fstat.mtimeMs,
          });
        }
      } catch {
        // skip unreadable file
      }
    }
  }

  return discovered.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Read strictly the incremental bytes from [startOffset, nextOffset) without mutating the source file. */
export function readIncrementalChunk(
  filePath: string,
  previousOffset: number,
  maxBytes = 256 * 1024,
): { chunk: string; startOffset: number; nextOffset: number; bytesRead: number } {
  const stat = fs.statSync(filePath);
  const startOffset = stat.size < previousOffset ? 0 : previousOffset;
  if (startOffset >= stat.size) {
    return { chunk: "", startOffset: stat.size, nextOffset: stat.size, bytesRead: 0 };
  }
  const toRead = Math.min(stat.size - startOffset, maxBytes);
  const buf = Buffer.alloc(toRead);
  const fd = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(fd, buf, 0, toRead, startOffset);
    let sliceEnd = bytesRead;
    if (startOffset + bytesRead < stat.size) {
      const lastNl = buf.lastIndexOf(0x0a, bytesRead - 1);
      if (lastNl > 0) sliceEnd = lastNl + 1;
    }
    return {
      chunk: buf.subarray(0, sliceEnd).toString("utf-8"),
      startOffset,
      nextOffset: startOffset + sliceEnd,
      bytesRead: sliceEnd,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function getByPath(obj: Record<string, unknown>, dottedPath: string): unknown {
  let cur: unknown = obj;
  for (const seg of dottedPath.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (obj.type === "tool_result" || obj.type === "tool_use" || obj.type === "image") continue;
        if (typeof obj.text === "string") parts.push(obj.text);
        else if (typeof obj.content === "string") parts.push(obj.content);
      }
    }
    return parts.join("\n");
  }
  if (content && typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
  }
  return "";
}

const PURE_FILLER_RE =
  /^(好的|好|行|可以|可|欧克|ok|okay|嗯|嗯嗯|收到|继续|开始|冲|执行|批准|同意|通过|谢谢|感谢|thanks|thx|yes|yep|yeah|y|sure|got it|done|lgtm)[\s。！!.,，~～]*$/i;

/**
 * Smart Head/Tail Truncation (Claude Code / Context Engineering best practice):
 * Preserves the beginning (context/signatures/commands) and end (stack traces/exit codes/fixes),
 * collapsing only the middle boilerplate.
 */
export function headTailTruncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.45);
  const tailLen = Math.floor(maxChars * 0.45);
  const omitted = text.length - headLen - tailLen;
  if (omitted <= 20) return text;
  return `${text.slice(0, headLen)}\n... [omitted ${omitted} chars] ...\n${text.slice(text.length - tailLen)}`;
}

function stripSystemTags(text: string, tags: string[]): string {
  let out = text;
  for (const rawTag of tags) {
    const tag = rawTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    out = out.replace(re, " ");
  }
  return out;
}

/**
 * 100% data-driven, zero-hardcoding JSONL parser + denoiser + local secret redactor.
 * Tracks exact byte `endOffset` per turn so batch consumers never drop turns beyond batch size.
 */
export function parseAndDenoiseTranscript(
  chunk: string,
  startOffset: number,
  rawSource: TranscriptSource,
): { turns: TranscriptTurn[]; redactedCount: number } {
  const source = TranscriptSourceSchema.parse(rawSource);
  const userSet = new Set(source.user_roles.map((r) => r.toLowerCase()));
  const assistantSet = new Set(source.assistant_roles.map((r) => r.toLowerCase()));

  const turns: TranscriptTurn[] = [];
  let redactedCount = 0;
  let bytePos = startOffset;

  // Preserve exact line endings to compute accurate byte offsets
  const segments = chunk.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  for (const segment of segments) {
    bytePos += Buffer.byteLength(segment, "utf-8");
    const line = segment.trim();
    if (!line || !line.startsWith("{")) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    // 1. Skip metadata / injected boilerplate rows
    if (source.skip_if_truthy.some((p) => Boolean(getByPath(obj, p)))) {
      continue;
    }

    // 2. Resolve role via declarative `role_paths`
    let role: "user" | "assistant" | null = null;
    for (const rp of source.role_paths) {
      const val = getByPath(obj, rp);
      if (typeof val !== "string") continue;
      const low = val.toLowerCase();
      if (userSet.has(low)) {
        role = "user";
        break;
      }
      if (assistantSet.has(low)) {
        role = "assistant";
        break;
      }
    }
    if (!role) continue;

    // 3. Resolve content via declarative `content_paths`
    let text = "";
    for (const cp of source.content_paths) {
      const val = getByPath(obj, cp);
      const extracted = extractTextFromContent(val);
      if (extracted.trim().length > 0) {
        text = extracted;
        break;
      }
    }
    if (!text) continue;

    // 4. Strip system-injected XML blocks + smart head/tail truncation for oversized code blocks (> 800 chars)
    const stripped = stripSystemTags(text, source.strip_tags)
      .replace(/```[\s\S]*?```/g, (block) => (block.length > 800 ? headTailTruncate(block, 800) : block))
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    // Preserve short high-value user corrections (e.g. "别自动推送", "不要用 &&");
    // only skip empty turns or exact zero-information acknowledgements.
    if (!stripped || PURE_FILLER_RE.test(stripped)) continue;

    // 5. Local secret redaction BEFORE any LLM sees it
    const { cleaned, warnings } = sanitizeText(stripped);
    if (warnings.length > 0) redactedCount += warnings.length;

    turns.push({
      role,
      text: headTailTruncate(cleaned, 2500),
      endOffset: bytePos,
    });
  }

  return { turns, redactedCount };
}

export const DeclarativeJsonlIngestorPlugin: IngestorPlugin = {
  name: "declarative-jsonl",
  discover: discoverTranscriptFiles,
  readIncremental: readIncrementalChunk,
  parse: parseAndDenoiseTranscript,
};

function redactAndTruncateSample(obj: unknown, depth = 0): unknown {
  if (depth > 4) return "[...]";
  if (typeof obj === "string") {
    const { cleaned } = sanitizeText(obj);
    return cleaned.length > 140 ? `${cleaned.slice(0, 140)}...` : cleaned;
  }
  if (Array.isArray(obj)) {
    return obj.slice(0, 3).map((item) => redactAndTruncateSample(item, depth + 1));
  }
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>).slice(0, 12)) {
      out[k] = redactAndTruncateSample(v, depth + 1);
    }
    return out;
  }
  return obj;
}

/**
 * AI-assisted zero-hardcoding source discovery (`mnemos ingest --discover <dir>`):
 * Samples up to 8 locally redacted JSONL lines from the newest file under `dirPath`
 * and asks the LLM to infer a standard declarative `TranscriptSource` config for any AI client.
 */
export async function inferTranscriptSourceConfig(
  dirPath: string,
  llm?: LLMPort,
): Promise<{ source: TranscriptSource; sampleFile: string | null; inferredByLLM: boolean }> {
  const resolved = expandHomePath(dirPath);
  const files: string[] = [];
  if (fs.existsSync(resolved)) {
    const st = fs.statSync(resolved);
    if (st.isFile()) files.push(resolved);
    else if (st.isDirectory()) walkFiles(resolved, (fp) => fp.toLowerCase().endsWith(".jsonl"), files);
  }

  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  const sampleFile = files[0] ?? null;
  const fallbackName = path.basename(resolved) || "custom-client";
  const detectedPattern =
    sampleFile && path.basename(sampleFile).toLowerCase() === "transcript.jsonl"
      ? "transcript.jsonl"
      : "*.jsonl";

  const defaultSource = TranscriptSourceSchema.parse({
    name: fallbackName,
    path: dirPath,
    file_pattern: detectedPattern,
  });

  if (!sampleFile || !llm) {
    return { source: defaultSource, sampleFile, inferredByLLM: false };
  }

  const { chunk } = readIncrementalChunk(sampleFile, 0, 32 * 1024);
  const samples: unknown[] = [];
  for (const line of chunk.split(/\r?\n/)) {
    if (samples.length >= 8) break;
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      samples.push(redactAndTruncateSample(JSON.parse(t)));
    } catch {
      // skip invalid json line
    }
  }

  if (samples.length === 0) {
    return { source: defaultSource, sampleFile, inferredByLLM: false };
  }

  const inferred = await llm.completeJson(
    [
      {
        role: "system",
        content:
          "You inspect redacted sample JSONL lines from an AI coding tool's local transcript log and output a declarative TranscriptSource JSON config. " +
          "Identify dotted field paths for speaker role (`role_paths`), which string values represent the human user (`user_roles`) vs assistant (`assistant_roles`), " +
          "dotted paths for message text (`content_paths`), boolean metadata flags to skip (`skip_if_truthy`), and XML wrapper tags to strip (`strip_tags`). " +
          'Return STRICT JSON matching: {"name":"...","path":"...","file_pattern":"*.jsonl","role_paths":[...],"user_roles":[...],"assistant_roles":[...],"content_paths":[...],"skip_if_truthy":[...],"strip_tags":[...]}.',
      },
      {
        role: "user",
        content: `Directory: ${dirPath}\nSample file basename: ${path.basename(sampleFile)}\nRedacted sample lines:\n${JSON.stringify(samples, null, 2)}`,
      },
    ],
    TranscriptSourceSchema,
  );

  return {
    source: TranscriptSourceSchema.parse({ ...inferred, path: dirPath }),
    sampleFile,
    inferredByLLM: true,
  };
}
