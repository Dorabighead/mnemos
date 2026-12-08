import { z } from "zod";
import type { Card, MnemosConfig, SemanticEdge } from "@mnemos/shared";
import type { LLMPort } from "../ports/index.js";
import { createDraft } from "../storage/drafts.js";

const ConflictResolutionSchema = z.object({
  title: z.string().min(3),
  body: z.string().min(20),
  supersedesId: z.string(),
});

/**
 * Decoupled AI Reflector:
 * When AI weaving detects `contradicts` edges, synthesize a resolution draft to supersede the stale card.
 */
export async function reflectConflicts(
  config: MnemosConfig,
  llm: LLMPort,
  cardsById: Map<string, Card>,
  conflictEdges: SemanticEdge[],
): Promise<string[]> {
  const createdDraftIds: string[] = [];
  for (const edge of conflictEdges.slice(0, 3)) {
    const src = cardsById.get(edge.source);
    const dst = cardsById.get(edge.target);
    if (!src || !dst) continue;

    const resolved = await llm.completeJson(
      [
        {
          role: "system",
          content:
            "Two knowledge cards contradict each other. Synthesize a clear, unified resolution card that supersedes the older/weaker one. " +
            'Return strict JSON: {"title": "...", "body": "markdown body referencing both", "supersedesId": "<older_card_id>"}.',
        },
        {
          role: "user",
          content:
            `Conflict reason: ${edge.reason}\n\n` +
            `Card A (${src.cardId}, updated ${src.updatedAt}): ${src.title}\n${src.body.slice(0, 600)}\n\n` +
            `Card B (${dst.cardId}, updated ${dst.updatedAt}): ${dst.title}\n${dst.body.slice(0, 600)}`,
        },
      ],
      ConflictResolutionSchema,
    );

    const draft = createDraft(config, {
      action: "SUPERSEDE",
      cardType: src.cardType === "note" ? "architecture" : src.cardType,
      title: resolved.title,
      body: resolved.body,
      provenance: {
        source: "ai_reflector",
        conflictEdge: `${edge.source}->${edge.target}`,
        reason: edge.reason,
      },
      supersedesId: resolved.supersedesId,
      derivedFrom: [src.cardId, dst.cardId],
    });
    createdDraftIds.push(draft.cardId);
  }
  return createdDraftIds;
}
