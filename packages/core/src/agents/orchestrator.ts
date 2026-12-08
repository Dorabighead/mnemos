import type { MnemosConfig } from "@mnemos/shared";
import { BuiltinMemRSIEvaluator, type ABComparisonResult } from "../evolution/evaluator.js";
import type { EvaluatorPort, LLMPort } from "../ports/index.js";
import type { StateDB } from "../storage/db.js";
import { discardDraft, gcExpiredDrafts } from "../storage/drafts.js";
import { promoteDraftToVault, scanVaultAndDrafts } from "../storage/vault.js";
import { runCriticAgent, type CriticVerdict } from "./critic-agent.js";
import { runDistillerAgent } from "./distiller-agent.js";
import { runReflectorAgent } from "./reflector-agent.js";
import { AgentRuntime, TraceLogger, type TraceEvent } from "./runtime.js";
import { createAgentTools } from "./tools.js";
import { runWeaverAgent } from "./weaver-agent.js";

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

/**
 * Multi-Agent Self-Evolution StateGraph Orchestrator:
 * Score/Scan -> WeaverAgent -> [ReflectorAgent <-> CriticAgent Self-Correction Loop (max 2 rounds)]
 * -> Git Gate -> DistillerAgent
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

  // Stage 1: Score, GC & Baseline Eval
  const baselineEval = await evaluator.evaluate();
  const gcRemoved = gcExpiredDrafts(config);
  const scan = scanVaultAndDrafts(config, db);

  // Stage 2: WeaverAgent (incremental cursor via woven_at — never stalls on first N cards)
  let wovenEdges = 0;
  const weaveLimit = deps.maxWeaveCards ?? 3;
  const unwovenCards = db.listUnwovenCards(weaveLimit);
  for (const card of unwovenCards) {
    const { edges } = await runWeaverAgent(runtime, tools, card);
    wovenEdges += db.upsertEdges(edges);
    db.markCardWoven(card.cardId);
  }

  // Stage 3: ReflectorAgent <-> CriticAgent Self-Correction Loop
  const maxRounds = Math.max(1, deps.maxCorrectionRounds ?? 2);
  let reflectionRounds = 0;
  let criticFeedback: string | undefined;
  let draftIds: string[] = [];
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

  for (let round = 1; round <= maxRounds; round++) {
    reflectionRounds = round;
    const reflected = await runReflectorAgent(config, runtime, tools, {
      criticFeedback,
      previousDraftIds: draftIds,
    });
    draftIds = reflected.draftIds;

    const afterEval = await evaluator.evaluate();
    abGate = BuiltinMemRSIEvaluator.compareAB(baselineEval, afterEval);

    const critiqued = await runCriticAgent(runtime, tools, reflected.proposals, abGate.passed);
    verdict = critiqued.verdict;

    trace.log({
      agent: "Orchestrator",
      step: round,
      kind: "gate",
      thought: verdict.approved ? "Critic approved proposals" : "Critic rejected; triggering self-correction",
      payload: { round, approved: verdict.approved, score: verdict.score, feedback: verdict.feedback },
    });

    if (verdict.approved) break;

    // Rejected: clean up rejected drafts before self-correction retry
    for (const badId of draftIds) discardDraft(config, badId);
    draftIds = [];
    criticFeedback = `Round ${round} Critic feedback (score=${verdict.score}): ${verdict.feedback} | Regressions: ${verdict.regressions.join("; ")}`;
  }

  // Stage 4: Git Gate (promote approved drafts when autoPromote=true)
  const gatePassed = abGate.passed && verdict.approved;
  const promotedIds: string[] = [];
  if (gatePassed && deps.autoPromote && draftIds.length > 0) {
    for (const id of draftIds) {
      const promo = promoteDraftToVault(config, db, id);
      promotedIds.push(promo.promotedId);
    }
  }

  // Stage 5: DistillerAgent (explicit signals OR auto-harvested from recall_events feedback)
  let distillationDraftVersion: number | null = null;
  const signals =
    deps.recentDistillSignals && deps.recentDistillSignals.length > 0
      ? deps.recentDistillSignals
      : db.listRecentFeedbackSignals(6);
  if (signals.length > 0) {
    const distilled = await runDistillerAgent(db, runtime, tools, signals);
    distillationDraftVersion = distilled.proposedVersion;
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
