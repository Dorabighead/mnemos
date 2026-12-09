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
  discoverTranscriptFiles,
  parseAndDenoiseTranscript,
  readIncrementalChunk,
} from "./parsers.js";

export interface IngestSummary {
  runId: string | null;
  dryRun: boolean;
  filesDiscovered: number;
  filesProcessed: number;
  turnsParsed: number;
  redactedSecrets: number;
  draftIds: string[];
  personalSignals: string[];
  distillationDraftVersion: number | null;
}

/**
 * Incremental, read-only local AI transcript ingestion:
 * 1. Discovers configured client logs (Antigravity / Claude Code / Codex / JSONL)
 * 2. Reads only incremental bytes since `transcript_cursors.byte_offset`
 * 3. Denoises & redacts secrets locally BEFORE calling HarvesterAgent
 * 4. Routes technical findings into `.mnemos-drafts/` and personal signals into `DistillerAgent`
 */
export async function ingestTranscripts(
  config: MnemosConfig,
  db: StateDB,
  opts?: {
    llm?: LLMPort;
    dryRun?: boolean;
    maxSessions?: number;
    onEvent?: (event: TraceEvent) => void;
  },
): Promise<IngestSummary> {
  const tCfg = config.transcripts;
  const sources = tCfg?.sources ?? [];
  const dryRun = Boolean(opts?.dryRun);
  const maxSessions = opts?.maxSessions ?? tCfg?.max_sessions_per_run ?? 5;

  const discovered = discoverTranscriptFiles(sources);
  let filesProcessed = 0;
  let turnsParsed = 0;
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

    const { chunk, nextOffset, bytesRead } = readIncrementalChunk(file.filePath, prevOffset);
    if (bytesRead === 0) continue;

    const { turns, redactedCount } = parseAndDenoiseTranscript(chunk, file.sourceType);
    turnsParsed += turns.length;
    redactedSecrets += redactedCount;
    filesProcessed += 1;

    if (dryRun) continue;

    if (runtime && turns.length > 0) {
      const label = `${file.sourceType}:${path.basename(file.filePath)}`;
      const { output } = await runHarvesterAgent(runtime, tools, label, turns);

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
              client: file.sourceType,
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
    }

    db.upsertTranscriptCursor(file.filePath, file.sourceType, nextOffset, file.mtimeMs);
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
    redactedSecrets,
    draftIds,
    personalSignals,
    distillationDraftVersion,
  };
}
