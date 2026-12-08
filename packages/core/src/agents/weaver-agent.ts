import { AIWeaveOutputSchema, type Card, type SemanticEdge } from "@mnemos/shared";
import { utcNowIso } from "../storage/markdown.js";
import type { AgentRuntime, AgentTool } from "./runtime.js";

/**
 * WeaverAgent: multi-step semantic graph weaver.
 * Can autonomously call search_cards / read_card / get_neighbors to verify evidence
 * before emitting 6-type directed semantic edges.
 */
export async function runWeaverAgent(
  runtime: AgentRuntime,
  tools: AgentTool[],
  sourceCard: Card,
  opts?: { minConfidence?: number; existsCard?: (cardId: string) => boolean },
): Promise<{ edges: SemanticEdge[]; discardedInvalidTargets: number; stepsUsed: number }> {
  const minConfidence = opts?.minConfidence ?? 0.65;
  const { result, stepsUsed } = await runtime.run({
    agentName: "WeaverAgent",
    tools,
    maxSteps: 4,
    outputSchema: AIWeaveOutputSchema,
    systemPrompt:
      "You are WeaverAgent, a semantic knowledge graph architect. " +
      "Use `search_cards`, `read_card`, and `get_neighbors` to find genuinely related cards and verify evidence before linking. " +
      "Allowed edgeType: solves, causes, depends_on, extends, contradicts, supersedes. " +
      'Final result JSON schema: {"relations":[{"targetId":"...","edgeType":"...","confidence":0.0-1.0,"reason":"concise Chinese reason"}]}.',
    userPrompt: [
      `Target card to weave into the knowledge graph:`,
      `cardId: ${sourceCard.cardId}`,
      `title: ${sourceCard.title}`,
      `cardType: ${sourceCard.cardType}`,
      `tags: ${sourceCard.tags.join(", ")}`,
      `body: ${sourceCard.body.slice(0, 900)}`,
    ].join("\n"),
  });

  const now = utcNowIso();
  let discardedInvalidTargets = 0;
  const edges: SemanticEdge[] = [];
  for (const r of result.relations) {
    if (r.targetId === sourceCard.cardId || r.confidence < minConfidence) continue;
    if (opts?.existsCard && !opts.existsCard(r.targetId)) {
      discardedInvalidTargets += 1;
      continue;
    }
    edges.push({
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
    });
  }

  return { edges, discardedInvalidTargets, stepsUsed };
}
