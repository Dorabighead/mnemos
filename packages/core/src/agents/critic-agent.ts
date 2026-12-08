import { z } from "zod";
import { CRITIC_MIN_SCORE } from "@mnemos/shared";
import type { AgentRuntime, AgentTool } from "./runtime.js";
import type { ReflectorOutput } from "./reflector-agent.js";

const CriticVerdictSchema = z.object({
  approved: z.boolean(),
  score: z.number().min(0).max(1),
  regressions: z.array(z.string()).default([]),
  feedback: z.string(),
});

export type CriticVerdict = z.infer<typeof CriticVerdictSchema>;

/**
 * CriticAgent: adversarial MemRSI LLM-as-a-Judge reviewer.
 * Verifies proposals against existing cards & regression rules; can reject with concrete feedback
 * to trigger ReflectorAgent self-correction.
 */
export async function runCriticAgent(
  runtime: AgentRuntime,
  tools: AgentTool[],
  proposals: ReflectorOutput["proposals"],
  deterministicAbPassed: boolean,
): Promise<{ verdict: CriticVerdict; stepsUsed: number }> {
  if (!deterministicAbPassed) {
    return {
      verdict: {
        approved: false,
        score: 0,
        regressions: ["Deterministic MemRSI A/B benchmark detected a regression."],
        feedback: "Deterministic MemRSI regression check failed; revise proposals to avoid demoting valid answers.",
      },
      stepsUsed: 0,
    };
  }

  if (proposals.length === 0) {
    return {
      verdict: {
        approved: true,
        score: 1,
        regressions: [],
        feedback: "No new proposals to judge; baseline remains healthy.",
      },
      stepsUsed: 0,
    };
  }

  const { result, stepsUsed } = await runtime.run({
    agentName: "CriticAgent",
    tools,
    maxSteps: 4,
    outputSchema: CriticVerdictSchema,
    systemPrompt:
      "You are CriticAgent, a strict MemRSI regression judge. " +
      "Verify each proposal using `read_card` or `search_cards` to ensure: " +
      "(1) It genuinely resolves a conflict or synthesizes reusable engineering knowledge, " +
      "(2) It introduces NO contradictions or regressions against active high-Q cards, " +
      "(3) It contains no vague filler or secrets. " +
      'Final result JSON schema: {"approved":true|false,"score":0.0-1.0,"regressions":["..."],"feedback":"concrete Chinese critique or approval note"}.',
    userPrompt: `Evaluate these ReflectorAgent proposals:\n${JSON.stringify(proposals, null, 2)}`,
  });

  const enforcedApproved = Boolean(result.approved && result.score >= CRITIC_MIN_SCORE);
  const verdict: CriticVerdict = {
    ...result,
    approved: enforcedApproved,
    feedback:
      result.approved && !enforcedApproved
        ? `Critic score (${result.score}) below minimum threshold (${CRITIC_MIN_SCORE}): ${result.feedback}`
        : result.feedback,
  };
  return { verdict, stepsUsed };
}
