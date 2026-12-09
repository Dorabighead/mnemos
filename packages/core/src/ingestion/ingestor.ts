import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import { runDistillerAgent } from "../agents/distiller-agent.js";
import { runHarvesterAgent } from "../agents/harvester-agent.js";
import { AgentRuntime, TraceLogger, type TraceEvent } from "../agents/runtime.js";
import { createAgentTools } from "../agents/tools.js";
import type { LLMPort } from "../ports/index.js";
import type { StateDB } from "../storage/db.js";
import { createDraft } from "../storage/drafts.js";
import { scanVaultAndDrafts } from "../storage/vault.js";
import {
  DeclarativeJsonlIngestorPlugin,
  type IngestorPlugin,
  type TranscriptTurn,
} from "./parsers.js";

/** Split turns into batches bounded by BOTH maxTurns and maxChars (never dropping a turn). */
export function chunkTurnsByBudget(
  turns: TranscriptTurn[],
  maxTurns: number,
  maxChars = 24_000,
): TranscriptTurn[][] {
  const batches: TranscriptTurn[][] = [];
  let current: TranscriptTurn[] = [];
  let currentChars = 0;

  for (const t of turns) {
    const tLen = t.text.length + 24;
    if (current.length > 0 && (current.length >= maxTurns || currentChars + tLen > maxChars)) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(t);
    currentChars += tLen;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export interface IngestSummary {
  runId: string | null;
  dryRun: boolean;
  filesDiscovered: number;
  filesProcessed: number;
  turnsParsed: number;
  batchesProcessed: number;
  redactedSecrets: number;
  draftIds: string[];
  personalSignals: string[];
  distillationDraftVersion: number | null;
}

/**
 * Incremental, read-only local AI transcript ingestion with streaming batch cursors:
 * 1. Discovers configured sources via pluggable `IngestorPlugin` (default: declarative JSONL)
 * 2. Reads incremental bytes since `transcript_cursors.byte_offset`
 * 3. Denoises system tags & redacts secrets locally BEFORE any LLM sees it
 * 4. Processes ALL parsed turns in `turns_per_batch` (default 40) batches, advancing byte_offset per batch
 *    so long conversations (>40 turns) are NEVER silently dropped and crashes are resumable
 * 5. Routes technical findings into `.mnemos-drafts/` and personal signals into `DistillerAgent`
 */
export async function ingestTranscripts(
  config: MnemosConfig,
  db: StateDB,
  opts?: {
    llm?: LLMPort;
    dryRun?: boolean;
    maxSessions?: number;
    maxCharsPerBatch?: number;
    plugin?: IngestorPlugin;
    onEvent?: (event: TraceEvent) => void;
  },
): Promise<IngestSummary> {
  const tCfg = config.transcripts;
  const sources = tCfg?.sources ?? [];
  const dryRun = Boolean(opts?.dryRun);
  const maxSessions = opts?.maxSessions ?? tCfg?.max_sessions_per_run ?? 5;
  const batchSize = Math.max(1, tCfg?.turns_per_batch ?? 40);
  const plugin = opts?.plugin ?? DeclarativeJsonlIngestorPlugin;

  const discovered = plugin.discover(sources);
  let filesProcessed = 0;
  let turnsParsed = 0;
  let batchesProcessed = 0;
  let redactedSecrets = 0;
  const draftIds: string[] = [];
  const personalSignals: string[] = [];

  let trace: TraceLogger | null = null;
  let runtime: AgentRuntime | null = null;
  const tools = createAgentTools(config, db);

  if (opts?.llm && !dryRun) {
    trace = new TraceLogger(config.state_dir, undefined, opts.onEvent);
    runtime = new AgentRuntime(opts.llm, trace);
  }

  for (const file of discovered) {
    if (filesProcessed >= maxSessions) break;
    const cursor = db.getTranscriptCursor(file.filePath);
    const prevOffset = cursor?.byteOffset ?? 0;
    if (file.size === prevOffset && file.mtimeMs <= (cursor?.fileMtimeMs ?? 0)) {
      continue;
    }

    const { chunk, startOffset, nextOffset, bytesRead } = plugin.readIncremental(
      file.filePath,
      prevOffset,
    );
    if (bytesRead === 0) continue;

    const { turns, redactedCount } = plugin.parse(chunk, startOffset, file.source);
    turnsParsed += turns.length;
    redactedSecrets += redactedCount;
    filesProcessed += 1;

    if (dryRun) continue;

    if (runtime && turns.length > 0) {
      const label = `${file.sourceName}:${path.basename(file.filePath)}`;
      const batches = chunkTurnsByBudget(turns, batchSize, opts?.maxCharsPerBatch ?? 24_000);
      for (const batch of batches) {
        const { output } = await runHarvesterAgent(runtime, tools, label, batch);
        batchesProcessed += 1;

        for (const prop of output.proposals.slice(0, 3)) {
          try {
            const created = createDraft(config, {
              action: "ADD",
              cardType: prop.cardType,
              title: prop.title,
              body: prop.body,
              tags: prop.tags,
              provenance: {
                source: "transcript_harvester",
                client: file.sourceName,
                rationale: prop.rationale,
              },
            });
            draftIds.push(created.cardId);
          } catch {
            // A-MAC rejected a low-quality proposal; safely skip
          }
        }

        for (const sig of output.personalSignals) {
          if (!personalSignals.includes(sig)) personalSignals.push(sig);
        }

        // Advance cursor immediately after each completed batch (resumable, zero dropped turns)
        const batchEndOffset = batch[batch.length - 1]?.endOffset ?? nextOffset;
        db.upsertTranscriptCursor(file.filePath, file.sourceName, batchEndOffset, file.mtimeMs);
      }
    }

    // Advance past any trailing non-turn/noise lines in the read chunk
    db.upsertTranscriptCursor(file.filePath, file.sourceName, nextOffset, file.mtimeMs);
  }

  if (draftIds.length > 0) {
    scanVaultAndDrafts(config, db);
  }

  // Lane B: Feed harvested personal signals into DistillerAgent (never overwrites an active pending draft)
  let distillationDraftVersion: number | null = null;
  if (runtime && personalSignals.length > 0 && !db.getDistillationPage(1, 1).pendingDraft) {
    const distilled = await runDistillerAgent(db, runtime, tools, personalSignals);
    distillationDraftVersion = distilled.proposedVersion;
  }

  return {
    runId: trace?.runId ?? null,
    dryRun,
    filesDiscovered: discovered.length,
    filesProcessed,
    turnsParsed,
    batchesProcessed,
    redactedSecrets,
    draftIds,
    personalSignals,
    distillationDraftVersion,
  };
}
