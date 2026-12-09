import type { z } from "zod";
import type { Card, SemanticEdge } from "@mnemos/shared";

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMUsageStats {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LLMPort {
  completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T>;
  getUsageStats?(): LLMUsageStats;
}

export interface EvalResult {
  passed: boolean;
  total: number;
  regressions: number;
  details: Array<{ caseId: string; topId: string | null; regressed: boolean }>;
}

export interface EvaluatorPort {
  evaluate(opts?: { includeDrafts?: boolean }): Promise<EvalResult>;
}

export interface GraphStorePort {
  getCard(cardId: string): Card | null;
  listCards(opts?: {
    sourceZone?: "vault" | "draft";
    includeSuperseded?: boolean;
    limit?: number;
  }): Card[];
  listEdges(edgeTypes?: string[]): SemanticEdge[];
  upsertEdges(edges: SemanticEdge[]): number;
}
