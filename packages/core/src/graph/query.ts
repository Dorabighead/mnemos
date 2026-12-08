import path from "node:path";
import type { GraphNode, GraphPayload, MnemosConfig, SemanticEdge } from "@mnemos/shared";
import type { GraphStorePort } from "../ports/index.js";

export function buildGraphPayload(
  config: MnemosConfig,
  store: GraphStorePort,
  opts?: {
    centerId?: string;
    depth?: number;
    includeSuperseded?: boolean;
    includeDrafts?: boolean;
    asOf?: string;
  },
): GraphPayload {
  const allCards = store.listCards({ includeSuperseded: true });
  const vaultName = path.basename(path.resolve(config.vault.root));
  const timelineSet = new Set<string>();

  const cardMap = new Map(
    allCards
      .filter((c) => {
        if (c.validFrom) timelineSet.add(c.validFrom.slice(0, 10));
        if (c.validTo) timelineSet.add(c.validTo.slice(0, 10));
        if (!opts?.includeDrafts && c.sourceZone === "draft") return false;
        if (opts?.asOf) {
          if (c.validFrom.slice(0, 10) > opts.asOf) return false;
          if (!opts.includeSuperseded && c.validTo && c.validTo.slice(0, 10) <= opts.asOf) {
            return false;
          }
        } else if (!opts?.includeSuperseded && c.validTo) {
          return false;
        }
        return true;
      })
      .map((c) => [c.cardId, c]),
  );

  let edges = store
    .listEdges()
    .filter((e) => cardMap.has(e.source) && cardMap.has(e.target));

  if (opts?.centerId && cardMap.has(opts.centerId)) {
    const maxDepth = Math.max(1, opts.depth ?? 2);
    const adj = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!adj.has(e.source)) adj.set(e.source, new Set());
      if (!adj.has(e.target)) adj.set(e.target, new Set());
      adj.get(e.source)!.add(e.target);
      adj.get(e.target)!.add(e.source);
    }
    const visited = new Set<string>([opts.centerId]);
    const queue: Array<[string, number]> = [[opts.centerId, 0]];
    while (queue.length > 0) {
      const [curr, d] = queue.shift()!;
      if (d >= maxDepth) continue;
      for (const nxt of adj.get(curr) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push([nxt, d + 1]);
        }
      }
    }
    for (const id of [...cardMap.keys()]) {
      if (!visited.has(id)) cardMap.delete(id);
    }
    edges = edges.filter((e) => cardMap.has(e.source) && cardMap.has(e.target));
  }

  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of edges) {
    outDeg.set(e.source, (outDeg.get(e.source) ?? 0) + 1);
    inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
  }

  const byType: Record<string, number> = {};
  const byEdgeType: Record<string, number> = {};
  for (const e of edges) {
    byEdgeType[e.edgeType] = (byEdgeType[e.edgeType] ?? 0) + 1;
  }

  const nodes: GraphNode[] = [...cardMap.values()].map((c) => {
    byType[c.cardType] = (byType[c.cardType] ?? 0) + 1;
    return {
      id: c.cardId,
      title: c.title,
      cardType: c.cardType,
      status: c.validTo ? "superseded" : c.status,
      sourceZone: c.sourceZone,
      visibility: c.visibility,
      relPath: c.relPath,
      qValue: c.qValue,
      recallCount: c.recallCount,
      inDegree: inDeg.get(c.cardId) ?? 0,
      outDegree: outDeg.get(c.cardId) ?? 0,
      tags: c.tags,
      validFrom: c.validFrom,
      validTo: c.validTo,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      obsidianUri:
        c.sourceZone === "vault"
          ? `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(c.relPath)}`
          : null,
    };
  });

  return {
    nodes,
    edges,
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      byType,
      byEdgeType,
      draftCount: nodes.filter((n) => n.sourceZone === "draft").length,
      supersededCount: nodes.filter((n) => n.status === "superseded").length,
      aiEdgeCount: edges.filter((e) => e.aiGenerated).length,
    },
    timeline: [...timelineSet].sort(),
    vaultName,
  };
}

/** BFS shortest path between two knowledge nodes (A -> B -> C). */
export function findShortestPath(
  edges: SemanticEdge[],
  startId: string,
  endId: string,
): string[] {
  if (startId === endId) return [startId];
  const adj = new Map<string, Set<string>>();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, new Set());
    if (!adj.has(e.target)) adj.set(e.target, new Set());
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }
  const visited = new Set<string>([startId]);
  const parent = new Map<string, string>();
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const nxt of adj.get(curr) ?? []) {
      if (visited.has(nxt)) continue;
      visited.add(nxt);
      parent.set(nxt, curr);
      if (nxt === endId) {
        const pathOut: string[] = [endId];
        let p: string | undefined = endId;
        while (p && parent.has(p)) {
          p = parent.get(p);
          if (p) pathOut.push(p);
        }
        return pathOut.reverse();
      }
      queue.push(nxt);
    }
  }
  return [];
}
