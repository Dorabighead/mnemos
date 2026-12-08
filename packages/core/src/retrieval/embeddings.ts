import type { SemanticEdge } from "@mnemos/shared";
import { utcNowIso } from "../storage/markdown.js";
import { cosineSimilarity } from "./scoring.js";

export interface EmbeddingClientConfig {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

/** Optional local Ollama embedding client (silently degrades to pure FTS5 when unavailable). */
export class OllamaEmbeddingClient {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(cfg?: EmbeddingClientConfig) {
    this.baseUrl = (cfg?.baseUrl ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
    this.model = cfg?.model ?? "qwen3-embedding:0.6b";
    this.timeoutMs = cfg?.timeoutMs ?? 2000;
  }

  public async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async embed(text: string): Promise<number[] | null> {
    try {
      const res = await fetch(`${this.baseUrl}/api/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, prompt: text.slice(0, 4000) }),
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 5000)),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { embedding?: unknown };
      if (Array.isArray(data.embedding) && data.embedding.length > 0) {
        return data.embedding.map(Number);
      }
      return null;
    } catch {
      return null;
    }
  }
}

export function computeSemanticSimilarityEdges(
  embeddings: Map<string, number[]>,
  threshold = 0.78,
  maxPerNode = 3,
): SemanticEdge[] {
  const ids = [...embeddings.keys()];
  const now = utcNowIso();
  const seen = new Set<string>();
  const edges: SemanticEdge[] = [];

  for (let i = 0; i < ids.length; i++) {
    const src = ids[i]!;
    const vSrc = embeddings.get(src)!;
    const scored: Array<{ sim: number; dst: string }> = [];
    for (let j = 0; j < ids.length; j++) {
      if (i === j) continue;
      const dst = ids[j]!;
      const sim = cosineSimilarity(vSrc, embeddings.get(dst)!);
      if (sim >= threshold) scored.push({ sim, dst });
    }
    scored.sort((a, b) => b.sim - a.sim);
    for (const item of scored.slice(0, maxPerNode)) {
      const key = src < item.dst ? `${src}|${item.dst}` : `${item.dst}|${src}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        source: src,
        target: item.dst,
        edgeType: "extends",
        weight: Number(item.sim.toFixed(3)),
        confidence: Number(item.sim.toFixed(3)),
        label: "extends",
        reason: `向量语义近邻 (cosine ${item.sim.toFixed(2)})`,
        aiGenerated: true,
        feedbackScore: 0,
        createdAt: now,
      });
    }
  }
  return edges;
}
