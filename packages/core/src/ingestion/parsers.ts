import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TranscriptSource, TranscriptSourceType } from "@mnemos/shared";
import { sanitizeText } from "../storage/drafts.js";

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
}

export interface DiscoveredTranscriptFile {
  filePath: string;
  sourceType: TranscriptSourceType;
  size: number;
  mtimeMs: number;
}

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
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

/** Read-only discovery of transcript JSONL files across configured client sources. */
export function discoverTranscriptFiles(sources: TranscriptSource[]): DiscoveredTranscriptFile[] {
  const discovered: DiscoveredTranscriptFile[] = [];
  const seen = new Set<string>();

  for (const src of sources) {
    const resolved = expandHomePath(src.path);
    if (!fs.existsSync(resolved)) continue;
    const files: string[] = [];
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      files.push(resolved);
    } else if (stat.isDirectory()) {
      const matcher = (fp: string): boolean => {
        const lower = fp.replace(/\\/g, "/").toLowerCase();
        if (src.type === "antigravity") {
          return lower.endsWith("/transcript.jsonl");
        }
        return lower.endsWith(".jsonl");
      };
      walkFiles(resolved, matcher, files);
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
            sourceType: src.type,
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

/** Read strictly the incremental bytes from [byteOffset, fileSize) without mutating the source file. */
export function readIncrementalChunk(
  filePath: string,
  previousOffset: number,
  maxBytes = 256 * 1024,
): { chunk: string; nextOffset: number; bytesRead: number } {
  const stat = fs.statSync(filePath);
  const startOffset = stat.size < previousOffset ? 0 : previousOffset;
  if (startOffset >= stat.size) {
    return { chunk: "", nextOffset: stat.size, bytesRead: 0 };
  }
  const toRead = Math.min(stat.size - startOffset, maxBytes);
  const buf = Buffer.alloc(toRead);
  const fd = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(fd, buf, 0, toRead, startOffset);
    // Align to last newline if we hit maxBytes mid-line
    let sliceEnd = bytesRead;
    if (startOffset + bytesRead < stat.size) {
      const lastNl = buf.lastIndexOf(0x0a, bytesRead - 1);
      if (lastNl > 0) sliceEnd = lastNl + 1;
    }
    return {
      chunk: buf.subarray(0, sliceEnd).toString("utf-8"),
      nextOffset: startOffset + sliceEnd,
      bytesRead: sliceEnd,
    };
  } finally {
    fs.closeSync(fd);
  }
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
        // Skip raw tool_use / tool_result noise blocks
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

function normalizeRole(raw: unknown): "user" | "assistant" | null {
  if (typeof raw !== "string") return null;
  const low = raw.toLowerCase();
  if (low === "user" || low === "human") return "user";
  if (low === "assistant" || low === "model" || low === "ai") return "assistant";
  return null;
}

/**
 * Parse raw JSONL lines according to client format, strip verbose tool output,
 * truncate oversized code dumps, and run local secret redaction BEFORE any LLM sees it.
 */
export function parseAndDenoiseTranscript(
  chunk: string,
  sourceType: TranscriptSourceType,
): { turns: TranscriptTurn[]; redactedCount: number } {
  const turns: TranscriptTurn[] = [];
  let redactedCount = 0;

  for (const rawLine of chunk.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    let role: "user" | "assistant" | null = null;
    let text = "";

    if (sourceType === "claude_code") {
      role = normalizeRole(obj.type ?? (obj.message as Record<string, unknown> | undefined)?.role);
      const msg = obj.message as Record<string, unknown> | undefined;
      text = extractTextFromContent(msg?.content ?? obj.content ?? obj.text);
    } else if (sourceType === "codex") {
      const payload = (obj.payload as Record<string, unknown> | undefined) ?? obj;
      role = normalizeRole(payload.role ?? obj.role ?? obj.type);
      text = extractTextFromContent(payload.content ?? payload.text ?? obj.content ?? obj.text);
    } else if (sourceType === "antigravity") {
      role = normalizeRole(obj.role ?? obj.author ?? obj.type);
      text = extractTextFromContent(obj.content ?? obj.text ?? obj.message ?? obj.parts);
    } else {
      role = normalizeRole(obj.role ?? obj.type);
      text = extractTextFromContent(obj.content ?? obj.text);
    }

    if (!role) continue;
    // Strip large fenced code blocks (> 600 chars) to save tokens and suppress log dumps
    const denoised = text
      .replace(/```[\s\S]*?```/g, (block) => (block.length > 600 ? "[CODE_BLOCK_OMITTED]" : block))
      .replace(/\s+/g, " ")
      .trim();

    if (denoised.length < 12) continue;

    const { cleaned, warnings } = sanitizeText(denoised);
    if (warnings.length > 0) redactedCount += warnings.length;

    turns.push({
      role,
      text: cleaned.length > 1000 ? `${cleaned.slice(0, 1000)}...` : cleaned,
    });
  }

  return { turns, redactedCount };
}
