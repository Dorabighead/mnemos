import { z } from "zod";
import type { LLMPort } from "../ports/index.js";

const DistillOutputSchema = z.object({
  trigger: z.string().min(2),
  markdown: z.string().min(10),
});

/**
 * Decoupled Personal Distillation synthesizer via LLMPort.
 * Enforces high-level abstract principles (no concrete tool names or one-off bug details).
 */
export async function distillMarkdownWithLLM(
  llm: LLMPort,
  currentMarkdown: string,
  newSignal: string,
): Promise<{ trigger: string; markdown: string }> {
  return llm.completeJson(
    [
      {
        role: "system",
        content:
          "You distill a user's long-term personal principles into a concise Chinese Markdown document. " +
          "Rules: (1) Stay HIGHLY ABSTRACT — extract timeless principles of taste, communication, engineering, and decision-making; " +
          "NEVER mention one-off bugs, specific file paths, or transient tool names. " +
          "(2) Merge the new signal into the existing document without growing it endlessly; keep it under 8 concise bullet points. " +
          'Return strict JSON: {"trigger": "short Chinese summary of this distillation round", "markdown": "# 个人原则摘要\\n..."}.',
      },
      {
        role: "user",
        content: `Current distilled Markdown:\n${currentMarkdown || "(empty)"}\n\nNew observed signal:\n${newSignal}`,
      },
    ],
    DistillOutputSchema,
  );
}
