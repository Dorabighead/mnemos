import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import { runDistillerAgent } from "../agents/distiller-agent.js";
import { runHarvesterAgent } from "../agents/harvester-agent.js";
import { AgentRuntime, TraceLogger, type TraceEvent } from "../agents/runtime.js";
import { createAgentTools } from "../agents/tools.js";
import type { LLMPort, LLMUsageStats } from "../ports/index.js";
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

export type IngestProgressEvent =
  | { kind: "start"; discovered: number; pending: number; target: number; dryRun: boolean }
  | {
      kind: "batch_start";
      fileIndex: number;
      totalFiles: number;
      label: string;
      batchIndex: number;
      totalBatches: number;
    }
  | { kind: "draft"; cardId: string; cardType: string; title: string }
  | { kind: "signal"; text: string }
  | {
      kind: "batch_done";
      fileIndex: number;
      totalFiles: number;
      label: string;
      batchIndex: number;
      totalBatches: number;
      draftsTotal: number;
      signalsTotal: number;
      totalTokens: number;
    }
  | { kind: "budget_stop"; reason: string; totalTokens: number }
  | {
      kind: "done";
      filesProcessed: number;
      totalFiles: number;
      draftsTotal: number;
      signalsTotal: number;
      totalTokens: number;
      stoppedByBudget: boolean;
    };

export interface IngestSummary {
  runId: string | null;
  dryRun: boolean;
  filesDiscovered: number;
  filesPending: number;
  filesProcessed: number;
  turnsParsed: number;
  batchesProcessed: number;
  redactedSecrets: number;
  draftIds: string[];
  personalSignals: string[];
  distillationDraftVersion: number | null;
  tokenUsage: LLMUsageStats;
  stoppedByBudget: boolean;
}

function diffUsage(base: LLMUsageStats, cur: LLMUsageStats): LLMUsageStats {
  return {
    calls: Math.max(0, cur.calls - base.calls),
    promptTokens: Math.max(0, cur.promptTokens - base.promptTokens),
    completionTokens: Math.max(0, cur.completionTokens - base.completionTokens),
    totalTokens: Math.max(0, cur.totalTokens - base.totalTokens),
  };
}

/**
 * Incremental, read-only local AI transcript ingestion with streaming batch cursors,
 * live progress callbacks, and optional Token/LLM-call budget circuit-breakers.
 */
export async function ingestTranscripts(
  config: MnemosConfig,
  db: StateDB,
  opts?: {
    llm?: LLMPort;
    dryRun?: boolean;
    maxSessions?: number | null;
    maxCharsPerBatch?: number;
    maxTokensPerRun?: number;
    maxLlmCalls?: number;
    plugin?: IngestorPlugin;
    onEvent?: (event: TraceEvent) => void;
    onProgress?: (message: string) => void;
    onProgressEvent?: (event: IngestProgressEvent) => void;
  },
): Promise<IngestSummary> {
  const tCfg = config.transcripts;
  const sources = tCfg?.sources ?? [];
  const dryRun = Boolean(opts?.dryRun);
  const rawLimit = opts?.maxSessions !== undefined ? opts.maxSessions : (tCfg?.max_sessions_per_run ?? 5);
  const maxSessions = rawLimit === null || rawLimit <= 0 ? Number.POSITIVE_INFINITY : rawLimit;
  const batchSize = Math.max(1, tCfg?.turns_per_batch ?? 40);
  const maxTokens = opts?.maxTokensPerRun ?? tCfg?.max_tokens_per_run ?? 0;
  const maxCalls = opts?.maxLlmCalls ?? tCfg?.max_llm_calls ?? 0;
  const plugin = opts?.plugin ?? DeclarativeJsonlIngestorPlugin;

  const discovered = plugin.discover(sources);
  const pendingFiles = discovered.filter((file) => {
    const cursor = db.getTranscriptCursor(file.filePath);
    const prevOffset = cursor?.byteOffset ?? 0;
    return !(file.size === prevOffset && Math.floor(file.mtimeMs) <= (cursor?.fileMtimeMs ?? 0));
  });
  const targetTotal = Math.min(pendingFiles.length, maxSessions);

  const resolvedTarget = Number.isFinite(targetTotal) ? targetTotal : pendingFiles.length;
  opts?.onProgress?.(
    `[mnemos ingest] discovered=${discovered.length} pending=${pendingFiles.length} target=${resolvedTarget}${dryRun ? " (dry-run)" : ""}`,
  );
  opts?.onProgressEvent?.({
    kind: "start",
    discovered: discovered.length,
    pending: pendingFiles.length,
    target: resolvedTarget,
    dryRun,
  });

  let filesProcessed = 0;
  let turnsParsed = 0;
  let batchesProcessed = 0;
  let redactedSecrets = 0;
  let stoppedByBudget = false;
  const draftIds: string[] = [];
  const personalSignals: string[] = [];

  const zeroUsage: LLMUsageStats = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const baseUsage: LLMUsageStats = opts?.llm?.getUsageStats ? opts.llm.getUsageStats() : { ...zeroUsage };
  let fallbackCalls = 0;

  const getCurrentUsage = (): LLMUsageStats => {
    if (opts?.llm?.getUsageStats) {
      return diffUsage(baseUsage, opts.llm.getUsageStats());
    }
    return { calls: fallbackCalls, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  };

  const isBudgetExceeded = (): string | null => {
    const u = getCurrentUsage();
    if (maxTokens > 0 && u.totalTokens >= maxTokens) {
      return `token budget reached (${u.totalTokens}/${maxTokens})`;
    }
    if (maxCalls > 0 && u.calls >= maxCalls) {
      return `LLM call budget reached (${u.calls}/${maxCalls})`;
    }
    return null;
  };

  let trace: TraceLogger | null = null;
  let runtime: AgentRuntime | null = null;
  const tools = createAgentTools(config, db);

  if (opts?.llm && !dryRun) {
    trace = new TraceLogger(config.state_dir, undefined, opts.onEvent);
    runtime = new AgentRuntime(opts.llm, trace);
  }

  for (const file of pendingFiles) {
    if (filesProcessed >= maxSessions) break;
    const budgetMsg = isBudgetExceeded();
    if (budgetMsg) {
      stoppedByBudget = true;
      opts?.onProgress?.(`[mnemos ingest] paused cleanly: ${budgetMsg} (cursor saved)`);
      opts?.onProgressEvent?.({
        kind: "budget_stop",
        reason: budgetMsg,
        totalTokens: getCurrentUsage().totalTokens,
      });
      trace?.log({
        agent: "Ingestor",
        step: batchesProcessed,
        kind: "gate",
        thought: `Stopped cleanly by budget guard: ${budgetMsg}`,
        payload: { tokenUsage: getCurrentUsage() },
      });
      break;
    }

    const cursor = db.getTranscriptCursor(file.filePath);
    const prevOffset = cursor?.byteOffset ?? 0;
    const { chunk, startOffset, nextOffset, bytesRead } = plugin.readIncremental(
      file.filePath,
      prevOffset,
    );
    if (bytesRead === 0) continue;

    const { turns, redactedCount } = plugin.parse(chunk, startOffset, file.source);
    turnsParsed += turns.length;
    redactedSecrets += redactedCount;
    filesProcessed += 1;

    const label = `${file.sourceName}:${path.basename(file.filePath)}`;
    if (dryRun) {
      opts?.onProgress?.(
        `[${filesProcessed}/${targetTotal}] ${label} -> ${turns.length} turns, ${redactedCount} redacted`,
      );
      continue;
    }

    let fileCompleted = true;
    if (runtime && turns.length > 0) {
      const batches = chunkTurnsByBudget(turns, batchSize, opts?.maxCharsPerBatch ?? 24_000);
      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const innerBudget = isBudgetExceeded();
        if (innerBudget) {
          stoppedByBudget = true;
          fileCompleted = false;
          opts?.onProgress?.(
            `[${filesProcessed}/${targetTotal}] ${label} paused at batch ${bIdx + 1}/${batches.length}: ${innerBudget}`,
          );
          opts?.onProgressEvent?.({
            kind: "budget_stop",
            reason: innerBudget,
            totalTokens: getCurrentUsage().totalTokens,
          });
          trace?.log({
            agent: "Ingestor",
            step: batchesProcessed,
            kind: "gate",
            thought: `Stopped cleanly by budget guard: ${innerBudget}`,
            payload: { file: label, batch: bIdx + 1, totalBatches: batches.length, tokenUsage: getCurrentUsage() },
          });
          break;
        }

        const batch = batches[bIdx]!;
        opts?.onProgressEvent?.({
          kind: "batch_start",
          fileIndex: filesProcessed,
          totalFiles: resolvedTarget,
          label,
          batchIndex: bIdx + 1,
          totalBatches: batches.length,
        });
        const { output, stepsUsed } = await runHarvesterAgent(runtime, tools, label, batch);
        fallbackCalls += stepsUsed;
        batchesProcessed += 1;

        let batchDrafts = 0;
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
            batchDrafts += 1;
            opts?.onProgressEvent?.({
              kind: "draft",
              cardId: created.cardId,
              cardType: prop.cardType,
              title: prop.title,
            });
          } catch {
            // A-MAC rejected a low-quality proposal; safely skip
          }
        }

        for (const sig of output.personalSignals) {
          if (!personalSignals.includes(sig)) {
            personalSignals.push(sig);
            opts?.onProgressEvent?.({ kind: "signal", text: sig });
          }
        }

        const batchEndOffset = batch[batch.length - 1]?.endOffset ?? nextOffset;
        db.upsertTranscriptCursor(file.filePath, file.sourceName, batchEndOffset, file.mtimeMs);
        const u = getCurrentUsage();
        opts?.onProgress?.(
          `[${filesProcessed}/${targetTotal}] ${label} (batch ${bIdx + 1}/${batches.length}) -> +${batchDrafts} drafts, ${u.totalTokens} tokens`,
        );
        opts?.onProgressEvent?.({
          kind: "batch_done",
          fileIndex: filesProcessed,
          totalFiles: resolvedTarget,
          label,
          batchIndex: bIdx + 1,
          totalBatches: batches.length,
          draftsTotal: draftIds.length,
          signalsTotal: personalSignals.length,
          totalTokens: u.totalTokens,
        });
      }
    }

    if (fileCompleted) {
      db.upsertTranscriptCursor(file.filePath, file.sourceName, nextOffset, file.mtimeMs);
    }
    if (stoppedByBudget) break;
  }

  if (draftIds.length > 0) {
    scanVaultAndDrafts(config, db);
  }

  let distillationDraftVersion: number | null = null;
  if (
    runtime &&
    !stoppedByBudget &&
    personalSignals.length > 0 &&
    !db.getDistillationPage(1, 1).pendingDraft
  ) {
    const distilled = await runDistillerAgent(db, runtime, tools, personalSignals);
    fallbackCalls += distilled.stepsUsed;
    distillationDraftVersion = distilled.proposedVersion;
  }

  const finalUsage = getCurrentUsage();
  opts?.onProgressEvent?.({
    kind: "done",
    filesProcessed,
    totalFiles: resolvedTarget,
    draftsTotal: draftIds.length,
    signalsTotal: personalSignals.length,
    totalTokens: finalUsage.totalTokens,
    stoppedByBudget,
  });
  trace?.log({
    agent: "Ingestor",
    step: batchesProcessed,
    kind: "final",
    thought: `Ingest finished: files=${filesProcessed}/${targetTotal}, batches=${batchesProcessed}, drafts=${draftIds.length}, tokens=${finalUsage.totalTokens}${stoppedByBudget ? " (paused by budget)" : ""}`,
    payload: {
      filesProcessed,
      turnsParsed,
      batchesProcessed,
      drafts: draftIds.length,
      tokenUsage: finalUsage,
      stoppedByBudget,
    },
  });

  return {
    runId: trace?.runId ?? null,
    dryRun,
    filesDiscovered: discovered.length,
    filesPending: pendingFiles.length,
    filesProcessed,
    turnsParsed,
    batchesProcessed,
    redactedSecrets,
    draftIds,
    personalSignals,
    distillationDraftVersion,
    tokenUsage: finalUsage,
    stoppedByBudget,
  };
}
