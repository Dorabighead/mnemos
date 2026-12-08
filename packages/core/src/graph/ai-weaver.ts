import {
  AIWeaveOutputSchema,
  type Card,
  type SemanticEdge,
} from "@mnemos/shared";
import type { LLMPort } from "../ports/index.js";
import { utcNowIso } from "../storage/markdown.js";

/**
 * Decoupled AI Semantic Graph Weaver:
 * Depends ONLY on LLMPort + read-only Card data (zero file I/O, zero HTTP server coupling).
 */
export async function weaveSemanticEdges(
  llm: LLMPort,
  sourceCard: Card,
  candidates: Card[],
  minConfidence = 0.65,
): Promise<SemanticEdge[]> {
  const validCandidates = candidates.filter((c) => c.cardId !== sourceCard.cardId).slice(0, 8);
  if (validCandidates.length === 0) return [];

  const candidateSummaries = validCandidates
    .map(
      (c) =>
        `- id: ${c.cardId}\n  title: ${c.title}\n  type: ${c.cardType}\n  summary: ${c.body.slice(0, 260).replace(/\s+/g, " ")}`,
    )
    .join("\n");

  const output = await llm.completeJson(
    [
      {
        role: "system",
        content:
          "You are a knowledge graph architect. Identify genuine semantic relationships from the source card to candidate cards. " +
          "Allowed edgeType values: solves, causes, depends_on, extends, contradicts, supersedes. " +
          'Return strict JSON: {"relations": [{"targetId": "...", "edgeType": "...", "confidence": 0.0-1.0, "reason": "one concise sentence in Chinese"}]}. ' +
          "Only include high-signal relations.",
      },
      {
        role: "user",
        content: `Source Card:\nid: ${sourceCard.cardId}\ntitle: ${sourceCard.title}\ntype: ${sourceCard.cardType}\nbody: ${sourceCard.body.slice(0, 800)}\n\nCandidate Cards:\n${candidateSummaries}`,
      },
    ],
    AIWeaveOutputSchema,
  );

  const validIds = new Set(validCandidates.map((c) => c.cardId));
  const now = utcNowIso();

  return output.relations
    .filter((r) => validIds.has(r.targetId) && r.confidence >= minConfidence)
    .map((r) => ({
      source: sourceCard.cardId,
      target: r.targetId,
      edgeType: r.edgeType,
      weight: Number((1 + r.confidence).toFixed(2)),
      confidence: r.confidence,
      label: r.edgeType,
      reason: r.reason,
      aiGenerated: true,
      feedbackScore: 0,
      createdAt: now,
    }));
}
