import { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import { buildGraphPayload } from "../graph/query.js";
import { searchCards } from "../retrieval/search.js";
import type { StateDB } from "../storage/db.js";
import { defineAgentTool, type AgentTool } from "./runtime.js";

/** DRY shared read-only toolset used by Weaver, Reflector, Critic, and Distiller agents. */
export function createAgentTools(config: MnemosConfig, db: StateDB): AgentTool[] {
  return [
    defineAgentTool({
      name: "search_cards",
      description: 'Search active vault cards via FTS5 + MemRL. Input: {"query": "...", "limit": 6}',
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(15).default(6),
      }),
      execute: ({ query, limit }) => searchCards(db, query, { limit }),
    }),
    defineAgentTool({
      name: "read_card",
      description: 'Read full body and metadata of a specific card. Input: {"cardId": "..."}',
      inputSchema: z.object({ cardId: z.string().min(1) }),
      execute: ({ cardId }) => {
        const card = db.getCard(cardId);
        if (!card) return { error: `Card not found: ${cardId}` };
        return {
          cardId: card.cardId,
          title: card.title,
          cardType: card.cardType,
          qValue: card.qValue,
          tags: card.tags,
          body: card.body.slice(0, 2000),
          updatedAt: card.updatedAt,
        };
      },
    }),
    defineAgentTool({
      name: "get_neighbors",
      description: 'Get 1-hop graph neighbors and edges of a card. Input: {"cardId": "..."}',
      inputSchema: z.object({ cardId: z.string().min(1) }),
      execute: ({ cardId }) => {
        const sub = buildGraphPayload(config, db, {
          centerId: cardId,
          depth: 1,
          includeSuperseded: true,
          includeDrafts: true,
        });
        return {
          nodes: sub.nodes.map((n) => ({ id: n.id, title: n.title, cardType: n.cardType, qValue: n.qValue })),
          edges: sub.edges,
        };
      },
    }),
    defineAgentTool({
      name: "list_conflicts",
      description: "List all detected `contradicts` edges across the knowledge graph. Input: {}",
      inputSchema: z.object({}).default({}),
      execute: () => db.listEdges(["contradicts"]),
    }),
    defineAgentTool({
      name: "list_low_q_cards",
      description: 'List cards with negative MemRL Q-value (Error Book). Input: {"limit": 10}',
      inputSchema: z.object({ limit: z.number().int().min(1).max(20).default(10) }).default({ limit: 10 }),
      execute: ({ limit }) =>
        db
          .listCards({ sourceZone: "vault", includeSuperseded: false })
          .filter((c) => c.qValue < 0)
          .sort((a, b) => a.qValue - b.qValue)
          .slice(0, limit)
          .map((c) => ({ cardId: c.cardId, title: c.title, cardType: c.cardType, qValue: c.qValue })),
    }),
    defineAgentTool({
      name: "list_topic_clusters",
      description:
        'Cluster active pitfall cards by shared tag/folder to spot repeated mistakes (>= minSize) ready for higher-order rule synthesis. Input: {"minSize": 3}',
      inputSchema: z
        .object({ minSize: z.number().int().min(2).max(10).default(3) })
        .default({ minSize: 3 }),
      execute: ({ minSize }) => {
        const pitfalls = db
          .listCards({ sourceZone: "vault", includeSuperseded: false })
          .filter((c) => c.cardType === "pitfall");
        const buckets = new Map<string, Array<{ cardId: string; title: string; qValue: number }>>();
        for (const c of pitfalls) {
          const keys = c.tags.length > 0 ? c.tags : [c.relPath.split("/").slice(0, -1).join("/") || "general"];
          for (const k of keys) {
            const list = buckets.get(k) ?? [];
            list.push({ cardId: c.cardId, title: c.title, qValue: c.qValue });
            buckets.set(k, list);
          }
        }
        return [...buckets.entries()]
          .filter(([, cards]) => cards.length >= minSize)
          .sort((a, b) => b[1].length - a[1].length)
          .slice(0, 8)
          .map(([topic, cards]) => ({ topic, count: cards.length, cards }));
      },
    }),
    defineAgentTool({
      name: "get_distillation",
      description: "Read the latest accepted abstract personal distillation Markdown. Input: {}",
      inputSchema: z.object({}).default({}),
      execute: () => db.getDistillationPage(1, 1).latest,
    }),
  ];
}
