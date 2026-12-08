import type { Card, GraphPayload } from "@mnemos/shared";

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

export async function rateCard(cardId: string, reward: number): Promise<void> {
  await fetch("/api/action/rate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId, reward }),
  });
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
