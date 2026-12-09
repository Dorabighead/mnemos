import { z } from "zod";
import { AdmissibleCardTypeSchema } from "@mnemos/shared";
import type { AgentRuntime, AgentTool } from "./runtime.js";
import type { TranscriptTurn } from "../ingestion/parsers.js";

const HarvesterOutputSchema = z.object({
  proposals: z
    .array(
      z.object({
        cardType: AdmissibleCardTypeSchema,
        title: z.string().min(3),
        body: z.string().min(20),
        tags: z.array(z.string()).default([]),
        rationale: z.string().default(""),
      }),
    )
    .default([]),
  personalSignals: z.array(z.string().min(4)).default([]),
});

export type HarvesterOutput = z.infer<typeof HarvesterOutputSchema>;

/**
 * HarvesterAgent: extracts two strictly separated lanes from denoised & redacted AI transcripts:
 * - Lane A (`proposals`): durable engineering pitfalls, architecture decisions, workflows -> .mnemos-drafts/
 * - Lane B (`personalSignals`): durable user taste, communication habits, taboos -> DistillerAgent
 */
export async function runHarvesterAgent(
  runtime: AgentRuntime,
  tools: AgentTool[],
  sourceLabel: string,
  turns: TranscriptTurn[],
): Promise<{ output: HarvesterOutput; stepsUsed: number }> {
  if (turns.length === 0) {
    return { output: { proposals: [], personalSignals: [] }, stepsUsed: 0 };
  }

  const transcriptBlock = turns
    .slice(0, 40)
    .map((t, idx) => `[${idx + 1}][${t.role.toUpperCase()}] ${t.text}`)
    .join("\n");

  const { result, stepsUsed } = await runtime.run({
    agentName: "HarvesterAgent",
    tools,
    maxSteps: 4,
    outputSchema: HarvesterOutputSchema,
    systemPrompt:
      "You are HarvesterAgent, a high-signal knowledge extractor for local AI session transcripts. " +
      "Ignore small talk, transient typos, and raw tool noise. " +
      "Use `search_cards` to verify you do NOT duplicate an already recorded card. " +
      "Split findings into TWO lanes: " +
      "(1) `proposals`: reusable engineering pitfall/architecture/workflow/preference cards (max 3, concrete and verified); " +
      "(2) `personalSignals`: concise Chinese signals about the user's durable communication style, aesthetic taste, or engineering taboos (max 3). " +
      "Return empty arrays if the excerpt has no durable value. " +
      'Final result JSON schema: {"proposals":[{"cardType":"pitfall|architecture|workflow|preference","title":"...","body":"...","tags":["..."],"rationale":"..."}],"personalSignals":["..."]}.',
    userPrompt: `Incremental transcript excerpt from ${sourceLabel}:\n\n${transcriptBlock}`,
  });

  return { output: result, stepsUsed };
}
