import crypto from "node:crypto";
import type { MnemosConfig } from "@mnemos/shared";
import { BuiltinMemRSIEvaluator, type ABComparisonResult } from "../evolution/evaluator.js";
import type { EvaluatorPort, LLMPort } from "../ports/index.js";
import type { StateDB } from "../storage/db.js";
import { discardDraft, gcExpiredDrafts } from "../storage/drafts.js";
import { promoteDraftToVault, scanVaultAndDrafts } from "../storage/vault.js";
import { runCriticAgent, type CriticVerdict } from "./critic-agent.js";
import { runDistillerAgent } from "./distiller-agent.js";
import { runReflectorAgent, type ReflectorOutput } from "./reflector-agent.js";
import { AgentRuntime, TraceLogger, type TraceEvent } from "./runtime.js";
import { createAgentTools } from "./tools.js";
import { runWeaverAgent } from "./weaver-agent.js";
import { ingestTranscripts } from "../ingestion/ingestor.js";

export interface EvolutionRunSummary {
  runId: string;
  traceFile: string;
  gcRemoved: string[];
  scan: ReturnType<typeof scanVaultAndDrafts>;
  wovenEdges: number;
  reflectionRounds: number;
  draftIds: string[];
  promotedIds: string[];
  distillationDraftVersion: number | null;
  criticVerdict: CriticVerdict;
  abGate: ABComparisonResult;
  gatePassed: boolean;
}

export function computeProposalFingerprint(title: string, derivedFrom: string[]): string {
  const normTitle = title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
  const normSources = [...new Set(derivedFrom.map((s) => s.trim()))].sort().join(",");
  return crypto.createHash("sha256").update(`${normTitle}|${normSources}`).digest("hex").slice(0, 16);
}

function hasReflectionWork(db: StateDB): boolean {
  if (db.listEdges(["contradicts"]).length > 0) return true;
  const active = db.listCards({ sourceZone: "vault", includeSuperseded: false });
  if (active.some((c) => c.qValue < 0)) return true;
  const buckets = new Map<string, number>();
  for (const c of active) {
    if (c.cardType !== "pitfall") continue;
    const keys = c.tags.length > 0 ? c.tags : [c.relPath.split("/").slice(0, -1).join("/") || "general"];
    for (const k of keys) {
      const next = (buckets.get(k) ?? 0) + 1;
      if (next >= 3) return true;
      buckets.set(k, next);
    }
  }
  return false;
}

/**
 * Multi-Agent Self-Evolution StateGraph Orchestrator:
 * Score/Scan -> WeaverAgent -> [Precheck -> ReflectorAgent <-> CriticAgent Self-Correction Loop]
 * -> Trial-Promote MemRSI Gate -> Repeat-Hit Auto-Promote / Git Gate -> Watermarked DistillerAgent
 */
export async function runMultiAgentEvolution(
  config: MnemosConfig,
  db: StateDB,
  deps: {
    llm: LLMPort;
    evaluator?: EvaluatorPort;
    maxWeaveCards?: number;
    maxCorrectionRounds?: number;
    autoPromote?: boolean;
    recentDistillSignals?: string[];
    onEvent?: (event: TraceEvent) => void;
  },
): Promise<EvolutionRunSummary> {
  const trace = new TraceLogger(config.state_dir, undefined, deps.onEvent);
  const runtime = new AgentRuntime(deps.llm, trace);
  const tools = createAgentTools(config, db);
  const evaluator = deps.evaluator ?? new BuiltinMemRSIEvaluator(config, db);

  // Stage 1: Score, GC, Optional Transcript Ingestion & Baseline Eval (vault-only baseline)
  const baselineEval = await evaluator.evaluate({ includeDrafts: false });
  const gcRemoved = gcExpiredDrafts(config);
  let harvestedSignals: string[] = [];
  if (config.transcripts?.enabled && config.transcripts.sources.length > 0) {
    const ingested = await ingestTranscripts(config, db, {
      llm: deps.llm,
      onEvent: deps.onEvent,
    });
    harvestedSignals = ingested.personalSignals;
  }
  const scan = scanVaultAndDrafts(config, db);

  // Stage 2: WeaverAgent (incremental cursor via woven_at + targetId existence validation)
  let wovenEdges = 0;
  const weaveLimit = deps.maxWeaveCards ?? 3;
  const unwovenCards = db.listUnwovenCards(weaveLimit);
  for (const card of unwovenCards) {
    const { edges, discardedInvalidTargets } = await runWeaverAgent(runtime, tools, card, {
      existsCard: (id) => Boolean(db.getCard(id)),
    });
    if (discardedInvalidTargets > 0) {
      trace.log({
        agent: "WeaverAgent",
        step: 0,
        kind: "gate",
        thought: `Discarded ${discardedInvalidTargets} hallucinated edges with non-existent targetId`,
        payload: { sourceCardId: card.cardId, discardedInvalidTargets },
      });
    }
    wovenEdges += db.upsertEdges(edges);
    db.markCardWoven(card.cardId);
  }

  // Stage 3: Pre-check + ReflectorAgent <-> CriticAgent Self-Correction Loop
  const maxRounds = Math.max(1, deps.maxCorrectionRounds ?? 2);
  let reflectionRounds = 0;
  let criticFeedback: string | undefined;
  let draftIds: string[] = [];
  let acceptedProposals: ReflectorOutput["proposals"] = [];
  let verdict: CriticVerdict = {
    approved: true,
    score: 1,
    regressions: [],
    feedback: "No reflection required.",
  };
  let abGate: ABComparisonResult = {
    passed: true,
    baselineRegressions: baselineEval.regressions,
    candidateRegressions: baselineEval.regressions,
    improved: 0,
    newlyBroken: 0,
  };

  if (!hasReflectionWork(db)) {
    trace.log({
      agent: "Orchestrator",
      step: 0,
      kind: "gate",
      thought: "skipped: nothing to reflect",
    });
  } else {
    for (let round = 1; round <= maxRounds; round++) {
      reflectionRounds = round;
      const reflected = await runReflectorAgent(config, runtime, tools, {
        criticFeedback,
        previousDraftIds: draftIds,
      });
      draftIds = reflected.draftIds;
      acceptedProposals = reflected.proposals;

      // Index newly staged drafts so trial-promote evaluation actually includes them! (T09)
      if (draftIds.length > 0) {
        scanVaultAndDrafts(config, db);
      }

      const afterEval = await evaluator.evaluate({ includeDrafts: true });
      abGate = BuiltinMemRSIEvaluator.compareAB(baselineEval, afterEval);

      const critiqued = await runCriticAgent(runtime, tools, reflected.proposals, abGate.passed);
      verdict = critiqued.verdict;

      trace.log({
        agent: "Orchestrator",
        step: round,
        kind: "gate",
        thought: verdict.approved ? "Critic approved proposals" : "Critic rejected; triggering self-correction",
        payload: {
          round,
          approved: verdict.approved,
          score: verdict.score,
          abPassed: abGate.passed,
          feedback: verdict.feedback,
        },
      });

      if (verdict.approved) break;

      // Rejected: clean up rejected drafts & sync DB before self-correction retry
      for (const badId of draftIds) discardDraft(config, badId);
      if (draftIds.length > 0) scanVaultAndDrafts(config, db);
      draftIds = [];
      acceptedProposals = [];
      criticFeedback = `Round ${round} Critic feedback (score=${verdict.score}): ${verdict.feedback} | Regressions: ${verdict.regressions.join("; ")}`;
    }
  }

  // Stage 4: Git Gate (explicit CLI autoPromote OR server-side repeat approval threshold T16b)
  const gatePassed = abGate.passed && verdict.approved;
  const promotedIds: string[] = [];
  const autoPromoteAfter = config.evolution_service.auto_promote_after ?? 3;

  if (gatePassed && draftIds.length > 0) {
    for (let i = 0; i < draftIds.length; i++) {
      const id = draftIds[i]!;
      const prop = acceptedProposals[i];
      let shouldPromote = Boolean(deps.autoPromote);

      if (!shouldPromote && prop) {
        const fp = computeProposalFingerprint(prop.title, prop.derivedFrom);
        const hitRuns = db.recordProposalHit(fp, trace.runId);
        if (hitRuns.length >= autoPromoteAfter) {
          shouldPromote = true;
          trace.log({
            agent: "Orchestrator",
            step: i + 1,
            kind: "gate",
            thought: `Proposal reached repeat approval threshold (${hitRuns.length}/${autoPromoteAfter}); auto-promoting`,
            payload: { fingerprint: fp, hits: hitRuns.length, runIds: hitRuns, draftId: id },
          });
          db.clearProposalHits(fp);
        }
      }

      if (shouldPromote) {
        const promo = promoteDraftToVault(config, db, id);
        promotedIds.push(promo.promotedId);
      }
    }
  }

  // Stage 5: Watermarked DistillerAgent (T12 + transcript harvested signals)
  let distillationDraftVersion: number | null = null;
  const combinedExplicit = [
    ...(deps.recentDistillSignals ?? []),
    ...harvestedSignals,
  ];
  if (combinedExplicit.length > 0) {
    if (!db.getDistillationPage(1, 1).pendingDraft) {
      const distilled = await runDistillerAgent(db, runtime, tools, combinedExplicit);
      distillationDraftVersion = distilled.proposedVersion;
    }
  } else {
    const pending = db.getDistillationPage(1, 1).pendingDraft;
    if (!pending) {
      const lastWatermark = Number(db.getMeta("distill_watermark") ?? "0");
      const { signals, maxRowId } = db.listFeedbackSignalsSince(lastWatermark, 12);
      if (signals.length >= 3) {
        const distilled = await runDistillerAgent(db, runtime, tools, signals);
        distillationDraftVersion = distilled.proposedVersion;
        if (distilled.proposedVersion !== null) {
          db.setMeta("distill_watermark", String(maxRowId));
        }
      }
    }
  }

  return {
    runId: trace.runId,
    traceFile: trace.filePath,
    gcRemoved,
    scan,
    wovenEdges,
    reflectionRounds,
    draftIds,
    promotedIds,
    distillationDraftVersion,
    criticVerdict: verdict,
    abGate,
    gatePassed,
  };
}
