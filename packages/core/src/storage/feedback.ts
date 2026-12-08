import fs from "node:fs";
import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import { updateMemRLQValue } from "../retrieval/scoring.js";
import type { StateDB } from "../storage/db.js";
import { utcNowIso } from "../storage/markdown.js";

/** DRY single entry point for card rating + automatic MemRSI negative benchmark harvesting. */
export function recordCardFeedback(
  config: MnemosConfig,
  db: StateDB,
  cardId: string,
  reward: number,
  evidence: string,
): { cardId: string; qValue: number; harvested: boolean } {
  const card = db.getCard(cardId);
  if (!card) throw new Error(`Card not found: ${cardId}`);
  const newQ = updateMemRLQValue(card.qValue, reward);
  db.applyCardReward(cardId, newQ, reward, evidence);

  let harvested = false;
  if (reward < 0) {
    const benchDir = path.join(path.resolve(config.state_dir), "benchmarks");
    fs.mkdirSync(benchDir, { recursive: true });
    const line = JSON.stringify({
      caseId: `case-${cardId}-${utcNowIso().slice(0, 10)}`,
      cardId,
      query: card.title,
      expectedAvoid: cardId,
      evidence,
      harvestedAt: utcNowIso(),
    });
    fs.appendFileSync(path.join(benchDir, "cases.jsonl"), `${line}\n`, "utf-8");
    harvested = true;
  }

  return { cardId, qValue: newQ, harvested };
}
