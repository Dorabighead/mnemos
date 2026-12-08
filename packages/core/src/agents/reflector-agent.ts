import { z } from "zod";
import { AdmissibleCardTypeSchema, type MnemosConfig } from "@mnemos/shared";
import { createDraft } from "../storage/drafts.js";
import type { AgentRuntime, AgentTool } from "./runtime.js";

const ReflectorOutputSchema = z.object({
  proposals: z.array(
    z.object({
      action: z.enum(["ADD", "SUPERSEDE", "UPDATE"]),
      cardType: AdmissibleCardTypeSchema,
      title: z.string().min(3),
      body: z.string().min(20),
      supersedesId: z.string().nullable().default(null),
      derivedFrom: z.array(z.string()).default([]),
      rationale: z.string().default(""),
    }),
  ),
});

export type ReflectorOutput = z.infer<typeof ReflectorOutputSchema>;

/**
 * ReflectorAgent: investigates conflicts (`contradicts`) & Error Book low-Q cards,
 * synthesizes conflict resolutions or higher-order rules, and supports Critic-guided self-correction.
 */
export async function runReflectorAgent(
  config: MnemosConfig,
  runtime: AgentRuntime,
  tools: AgentTool[],
  opts?: { criticFeedback?: string; previousDraftIds?: string[] },
): Promise<{ draftIds: string[]; proposals: ReflectorOutput["proposals"]; stepsUsed: number }> {
  const feedbackBlock = opts?.criticFeedback
    ? `\n\nPREVIOUS ROUND REJECTED BY CRITIC. You MUST fix these issues:\n${opts.criticFeedback}`
    : "";

  const { result, stepsUsed } = await runtime.run({
    agentName: "ReflectorAgent",
    tools,
    maxSteps: 5,
    outputSchema: ReflectorOutputSchema,
    systemPrompt:
      "You are ReflectorAgent, responsible for self-healing a developer knowledge base. " +
      "Inspect `list_conflicts`, `list_low_q_cards`, and `list_topic_clusters` (repeated pitfalls >=3 on the same topic), read relevant cards via `read_card`, and synthesize concise, actionable conflict resolutions or higher-order architecture/workflow rules. " +
      'Final result JSON schema: {"proposals":[{"action":"SUPERSEDE|ADD|UPDATE","cardType":"pitfall|architecture|workflow|preference","title":"...","body":"...","supersedesId":null|"...","derivedFrom":["..."],"rationale":"..."}]}. ' +
      "Return empty proposals array if no real conflict, low-Q error, or repeated pitfall cluster needs fixing.",
    userPrompt:
      `Investigate current conflicts and low-Q cards, then propose verified improvements.${feedbackBlock}`,
  });

  const draftIds: string[] = [];
  for (const prop of result.proposals.slice(0, 3)) {
    const created = createDraft(config, {
      action: prop.action,
      cardType: prop.cardType,
      title: prop.title,
      body: prop.body,
      provenance: {
        source: "reflector_agent",
        rationale: prop.rationale,
        selfCorrected: Boolean(opts?.criticFeedback),
      },
      supersedesId: prop.supersedesId,
      derivedFrom: prop.derivedFrom,
    });
    draftIds.push(created.cardId);
  }

  return { draftIds, proposals: result.proposals, stepsUsed };
}
