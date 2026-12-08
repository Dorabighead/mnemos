/** Pure TypeScript MemRL, RRF, and cosine similarity scoring primitives (zero Python needed). */

export function clip(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** MemRL EMA update: Q_new = 0.8 * Q_old + 0.2 * r */
export function updateMemRLQValue(qOld: number, reward: number): number {
  return Number((0.8 * qOld + 0.2 * reward).toFixed(6));
}

/** MemRL Stage-2 rerank boost clipped to [-30%, +30%] */
export function applyMemRLRerank(stage1Score: number, qValue: number): number {
  const boost = clip(0.3 * qValue, -0.3, 0.3);
  return Number((stage1Score * (1 + boost)).toFixed(6));
}

/** Reciprocal Rank Fusion (SIGIR 2009) */
export function rrfScore(ranks: number[], k = 60): number {
  return ranks.reduce((acc, rank) => acc + 1 / (k + rank), 0);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}
