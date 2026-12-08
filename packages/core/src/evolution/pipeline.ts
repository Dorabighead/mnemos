import type { MnemosConfig } from "@mnemos/shared";
import { weaveSemanticEdges } from "../graph/ai-weaver.js";
import type { EvaluatorPort, LLMPort } from "../ports/index.js";
import { searchCards } from "../retrieval/search.js";
import type { StateDB } from "../storage/db.js";
import { gcExpiredDrafts } from "../storage/drafts.js";
import { promoteDraftToVault, scanVaultAndDrafts } from "../storage/vault.js";
import { BuiltinMemRSIEvaluator, type ABComparisonResult } from "./evaluator.js";
import { reflectConflicts } from "./reflector.js";
import { runMultiAgentEvolution } from "../agents/orchestrator.js";

/**
 * 4-Node Self-Evolution State Flow:
 * 1. Score & GC -> 2. AI Semantic Weave -> 3. Conflict Reflector -> 4. MemRSI A/B Eval & Git Gate
 */
export async function runEvolutionOnce(
  config: MnemosConfig,
  db: StateDB,
  deps?: {
    llm?: LLMPort;
    evaluator?: EvaluatorPort;
    maxWeaveCards?: number;
    autoPromote?: boolean;
  },
): Promise<{
  gcRemoved: string[];
  scan: ReturnType<typeof scanVaultAndDrafts>;
  wovenEdges: number;
  conflictDrafts: string[];
  promotedDrafts: string[];
  abGate: ABComparisonResult;
  gatePassed: boolean;
}> {
  const evaluator = deps?.evaluator ?? new BuiltinMemRSIEvaluator(config, db);
  const baselineEval = await evaluator.evaluate();

  // Node 1: Score & GC + Incremental Scan
  const gcRemoved = gcExpiredDrafts(config);
  const scan = scanVaultAndDrafts(config, db);

  // Node 2: AI Semantic Weave (FTS5 pre-filter Top-8 relevant candidates per card to save tokens & boost accuracy)
  let wovenEdges = 0;
  let conflictDrafts: string[] = [];
  if (deps?.llm) {
    const activeCards = db.listCards({ sourceZone: "vault", includeSuperseded: false });
    const cardById = new Map(activeCards.map((c) => [c.cardId, c]));
    const limit = deps.maxWeaveCards ?? 5;
    for (const card of activeCards.slice(0, limit)) {
      const ftsHits = searchCards(db, `${card.title} ${card.tags.join(" ")} ${card.body.slice(0, 160)}`, {
        limit: 9,
      });
      const candidates = ftsHits
        .map((h) => cardById.get(h.cardId))
        .filter((c): c is NonNullable<typeof c> => Boolean(c && c.cardId !== card.cardId))
        .slice(0, 8);
      const fallbackCandidates =
        candidates.length > 0
          ? candidates
          : activeCards.filter((c) => c.cardId !== card.cardId).slice(0, 8);
      const edges = await weaveSemanticEdges(deps.llm, card, fallbackCandidates);
      wovenEdges += db.upsertEdges(edges);
    }

    // Node 3: Conflict Reflector
    const conflicts = db.listEdges(["contradicts"]);
    if (conflicts.length > 0) {
      const byId = new Map(activeCards.map((c) => [c.cardId, c]));
      conflictDrafts = await reflectConflicts(config, deps.llm, byId, conflicts);
    }
  }

  // Node 4: MemRSI A/B Regression Gate & Optional Auto-Promote to Vault (Git SSOT)
  const afterEval = await evaluator.evaluate();
  const abGate = BuiltinMemRSIEvaluator.compareAB(baselineEval, afterEval);

  const promotedDrafts: string[] = [];
  if (abGate.passed && deps?.autoPromote && conflictDrafts.length > 0) {
    for (const draftId of conflictDrafts) {
      const res = promoteDraftToVault(config, db, draftId);
      promotedDrafts.push(res.promotedId);
    }
  }

  return {
    gcRemoved,
    scan,
    wovenEdges,
    conflictDrafts,
    promotedDrafts,
    abGate,
    gatePassed: abGate.passed,
  };
}

/** Background periodic evolution daemon (`mnemos evolve --daemon`). */
export function startEvolutionDaemon(
  config: MnemosConfig,
  db: StateDB,
  opts?: { intervalMinutes?: number; llm?: LLMPort; autoPromote?: boolean },
): { stop: () => void } {
  const intervalMs = Math.max(1, opts?.intervalMinutes ?? 60) * 60_000;
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (opts?.llm) {
        const res = await runMultiAgentEvolution(config, db, {
          llm: opts.llm,
          autoPromote: opts.autoPromote,
        });
        console.log(
          `[mnemos-daemon] ${new Date().toISOString()} run=${res.runId} scanned=${res.scan.vaultScanned} woven=${res.wovenEdges} rounds=${res.reflectionRounds} gatePassed=${res.gatePassed}`,
        );
      } else {
        const res = await runEvolutionOnce(config, db, {
          autoPromote: opts?.autoPromote,
        });
        console.log(
          `[mnemos-daemon] ${new Date().toISOString()} scanned=${res.scan.vaultScanned} woven=${res.wovenEdges} gatePassed=${res.gatePassed}`,
        );
      }
    } catch (err) {
      console.error("[mnemos-daemon] evolution tick failed:", err);
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  return {
    stop: () => clearInterval(timer),
  };
}
