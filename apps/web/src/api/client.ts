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

export async function discardDraftApi(cardId: string): Promise<void> {
  await fetch("/api/action/discard", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId }),
  });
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
  await fetch("/api/action/rate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId, reward }),
  });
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
  await fetch(`/api/profile/distillations/${version}/discard`, { method: "POST" });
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
  await fetch(`/api/profile/traits/${encodeURIComponent(traitId)}/reinforce`, { method: "POST" });
}

export async function deletePersonalTrait(traitId: string): Promise<void> {
  await fetch(`/api/profile/traits/${encodeURIComponent(traitId)}`, { method: "DELETE" });
}

export async function sendEdgeFeedback(
  source: string,
  target: string,
  edgeType: string,
  delta: number,
): Promise<void> {
  await fetch("/api/action/edge-feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, target, edgeType, delta }),
  });
}
