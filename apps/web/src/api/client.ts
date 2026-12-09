import type {
  Card,
  DistillationPage,
  DistillationVersion,
  GraphPayload,
  PersonalTrait,
  TraitCategory,
} from "@mnemos/shared";

export async function fetchGraph(): Promise<GraphPayload> {
  const res = await fetch("/api/graph?includeDrafts=1&includeSuperseded=1");
  if (!res.ok) throw new Error(`Failed to fetch graph: ${res.status}`);
  return (await res.json()) as GraphPayload;
}

export async function fetchCard(cardId: string): Promise<Card> {
  const res = await fetch(`/api/card/${encodeURIComponent(cardId)}`);
  if (!res.ok) throw new Error(`Failed to fetch card: ${res.status}`);
  return (await res.json()) as Card;
}

export async function triggerAIWeave(cardId?: string): Promise<{ wovenCards: number; addedEdges: number }> {
  const res = await fetch("/api/action/weave", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cardId ? { cardId } : {}),
  });
  if (!res.ok) throw new Error(`AI weave failed: ${res.status}`);
  return (await res.json()) as { wovenCards: number; addedEdges: number };
}

export async function keepDraft(cardId: string): Promise<{ promotedId: string }> {
  const res = await fetch("/api/action/keep", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId }),
  });
  if (!res.ok) throw new Error(`Keep draft failed: ${res.status}`);
  return (await res.json()) as { promotedId: string };
}

async function assertOk(res: Response, action: string): Promise<void> {
  if (res.ok) return;
  let detail = `${res.status}`;
  try {
    const text = await res.text();
    if (text) {
      const parsed = JSON.parse(text) as { error?: string };
      detail = parsed.error ? `${res.status} ${parsed.error}` : `${res.status} ${text.slice(0, 120)}`;
    }
  } catch {
    // keep status code
  }
  throw new Error(`${action} failed: ${detail}`);
}

export async function discardDraftApi(cardId: string): Promise<void> {
  const res = await fetch("/api/action/discard", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId }),
  });
  await assertOk(res, "Discard draft");
}

export async function fetchShortestPath(from: string, to: string): Promise<string[]> {
  const res = await fetch(
    `/api/graph/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { path: string[] };
  return data.path;
}

export async function rateCard(cardId: string, reward: number): Promise<void> {
  const res = await fetch("/api/action/rate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId, reward }),
  });
  await assertOk(res, "Rate card");
}

export async function fetchDistillations(page = 1, pageSize = 1): Promise<DistillationPage> {
  const res = await fetch(`/api/profile/distillations?page=${page}&pageSize=${pageSize}`);
  if (!res.ok) throw new Error(`Failed to fetch distillations: ${res.status}`);
  return (await res.json()) as DistillationPage;
}

export async function proposeDistillation(signal: string): Promise<DistillationVersion> {
  const res = await fetch("/api/profile/distillations/propose", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signal }),
  });
  if (!res.ok) throw new Error(`Failed to propose distillation: ${res.status}`);
  return (await res.json()) as DistillationVersion;
}

export async function acceptDistillation(
  version: number,
  markdown?: string,
): Promise<DistillationVersion> {
  const res = await fetch(`/api/profile/distillations/${version}/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(markdown !== undefined ? { markdown } : {}),
  });
  if (!res.ok) throw new Error(`Failed to accept distillation: ${res.status}`);
  return (await res.json()) as DistillationVersion;
}

export async function discardDistillation(version: number): Promise<void> {
  const res = await fetch(`/api/profile/distillations/${version}/discard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await assertOk(res, "Discard distillation");
}

export async function fetchPersonalTraits(): Promise<PersonalTrait[]> {
  const res = await fetch("/api/profile/traits");
  if (!res.ok) throw new Error(`Failed to fetch traits: ${res.status}`);
  const data = (await res.json()) as { traits: PersonalTrait[] };
  return data.traits;
}

export async function addPersonalTrait(category: TraitCategory, content: string): Promise<PersonalTrait> {
  const res = await fetch("/api/profile/traits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category, content }),
  });
  if (!res.ok) throw new Error(`Failed to add trait: ${res.status}`);
  return (await res.json()) as PersonalTrait;
}

export async function reinforcePersonalTrait(traitId: string): Promise<void> {
  const res = await fetch(`/api/profile/traits/${encodeURIComponent(traitId)}/reinforce`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await assertOk(res, "Reinforce trait");
}

export async function deletePersonalTrait(traitId: string): Promise<void> {
  const res = await fetch(`/api/profile/traits/${encodeURIComponent(traitId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  });
  await assertOk(res, "Delete trait");
}

export async function sendEdgeFeedback(
  source: string,
  target: string,
  edgeType: string,
  delta: number,
): Promise<void> {
  const res = await fetch("/api/action/edge-feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, target, edgeType, delta }),
  });
  await assertOk(res, "Edge feedback");
}

export interface TraceRunMeta {
  runId: string;
  updatedAt: string;
  steps: number;
}

export interface TraceEventItem {
  runId: string;
  timestamp: string;
  agent: string;
  step: number;
  kind: "start" | "tool_call" | "tool_result" | "final" | "error" | "gate";
  thought?: string;
  toolName?: string;
  durationMs?: number;
  payload?: unknown;
}

export async function fetchEvolutionRuns(): Promise<TraceRunMeta[]> {
  const res = await fetch("/api/evolution/runs");
  if (!res.ok) return [];
  const data = (await res.json()) as { runs: TraceRunMeta[] };
  return data.runs;
}

export async function fetchEvolutionRun(runId: string): Promise<TraceEventItem[]> {
  const res = await fetch(`/api/evolution/runs/${encodeURIComponent(runId)}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { events: TraceEventItem[] };
  return data.events;
}

export async function triggerEvolutionRun(): Promise<{ mode: string; runId?: string; summary?: { runId?: string } }> {
  const res = await fetch("/api/evolution/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  await assertOk(res, "Evolution run");
  return (await res.json()) as { mode: string; runId?: string; summary?: { runId?: string } };
}

export async function triggerIngestRun(): Promise<{
  runId: string | null;
  filesProcessed: number;
  batchesProcessed: number;
  draftIds: string[];
  stoppedByBudget?: boolean;
  tokenUsage?: { totalTokens: number; calls: number };
}> {
  const res = await fetch("/api/ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  await assertOk(res, "Transcript ingest");
  return (await res.json()) as {
    runId: string | null;
    filesProcessed: number;
    batchesProcessed: number;
    draftIds: string[];
    stoppedByBudget?: boolean;
    tokenUsage?: { totalTokens: number; calls: number };
  };
}
