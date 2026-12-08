import fs from "node:fs";
import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import type { EvalResult, EvaluatorPort } from "../ports/index.js";
import { searchCards } from "../retrieval/search.js";
import type { StateDB } from "../storage/db.js";

interface BenchmarkCase {
  caseId: string;
  query: string;
  expectedAvoid: string;
}

export interface ABComparisonResult {
  passed: boolean;
  baselineRegressions: number;
  candidateRegressions: number;
  improved: number;
  newlyBroken: number;
}

/**
 * MemRSI cross-session regression evaluator with A/B before-vs-after gate:
 * verifies zero newly broken prior cases and non-negative gain.
 */
export class BuiltinMemRSIEvaluator implements EvaluatorPort {
  constructor(
    private readonly config: MnemosConfig,
    private readonly db: StateDB,
  ) {}

  public async evaluate(opts?: { includeDrafts?: boolean }): Promise<EvalResult> {
    const benchFile = path.join(path.resolve(this.config.state_dir), "benchmarks", "cases.jsonl");
    if (!fs.existsSync(benchFile)) {
      return { passed: true, total: 0, regressions: 0, details: [] };
    }
    const cases: BenchmarkCase[] = fs
      .readFileSync(benchFile, "utf-8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as BenchmarkCase);

    let regressions = 0;
    const details: EvalResult["details"] = [];
    for (const c of cases) {
      const hits = searchCards(this.db, c.query, {
        limit: 3,
        includeDrafts: opts?.includeDrafts ?? false,
      });
      const topId = hits[0]?.cardId ?? null;
      const regressed = Boolean(c.expectedAvoid && topId === c.expectedAvoid);
      if (regressed) regressions++;
      details.push({ caseId: c.caseId, topId, regressed });
    }
    return {
      passed: regressions === 0,
      total: cases.length,
      regressions,
      details,
    };
  }

  public static compareAB(before: EvalResult, after: EvalResult): ABComparisonResult {
    const beforeMap = new Map(before.details.map((d) => [d.caseId, d.regressed]));
    let improved = 0;
    let newlyBroken = 0;
    for (const d of after.details) {
      const wasRegressed = beforeMap.get(d.caseId) ?? false;
      if (wasRegressed && !d.regressed) improved++;
      if (!wasRegressed && d.regressed) newlyBroken++;
    }
    return {
      passed: newlyBroken === 0 && after.regressions <= before.regressions,
      baselineRegressions: before.regressions,
      candidateRegressions: after.regressions,
      improved,
      newlyBroken,
    };
  }
}
