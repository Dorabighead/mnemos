import { z } from "zod";
import type { StateDB } from "../storage/db.js";
import type { AgentRuntime, AgentTool } from "./runtime.js";

const DistillerAgentOutputSchema = z.object({
  shouldPropose: z.boolean(),
  trigger: z.string().default("个人原则抽象蒸馏"),
  markdown: z.string().default(""),
});

/**
 * DistillerAgent: autonomously inspects recent feedback & existing distilled principles,
 * and proposes a highly abstract Markdown draft (status='draft') for user review.
 */
export async function runDistillerAgent(
  db: StateDB,
  runtime: AgentRuntime,
  tools: AgentTool[],
  recentSignals: string[],
): Promise<{ proposedVersion: number | null; stepsUsed: number }> {
  if (recentSignals.length === 0) {
    return { proposedVersion: null, stepsUsed: 0 };
  }

  const { result, stepsUsed } = await runtime.run({
    agentName: "DistillerAgent",
    tools,
    maxSteps: 3,
    outputSchema: DistillerAgentOutputSchema,
    systemPrompt:
      "You are DistillerAgent. Read the user's current accepted distillation via `get_distillation`, " +
      "then decide whether the new signals warrant an updated HIGHLY ABSTRACT Chinese Markdown draft. " +
      "Never mention concrete bugs, file paths, or transient tool names — only timeless principles of taste, communication, and engineering. " +
      'Final result JSON schema: {"shouldPropose":true|false,"trigger":"short Chinese summary","markdown":"# 个人原则摘要\\n..."}.',
    userPrompt: `New observed signals from recent sessions:\n${recentSignals.map((s) => `- ${s}`).join("\n")}`,
  });

  if (!result.shouldPropose || result.markdown.trim().length < 15) {
    return { proposedVersion: null, stepsUsed };
  }

  const draft = db.appendDistillationVersion({
    status: "draft",
    trigger: result.trigger,
    markdown: result.markdown,
  });
  return { proposedVersion: draft.version, stepsUsed };
}
