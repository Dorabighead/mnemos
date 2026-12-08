#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import {
  StateDB,
  buildGraphPayload,
  createDraft,
  hybridSearchCards,
  listDrafts,
  loadConfig,
  recordCardFeedback,
  scanVaultAndDrafts,
  searchCards,
} from "@mnemos/core";

export type McpToolHandler = (args: any) => Promise<{ content: Array<{ type: "text"; text: string }> }>;

export function buildMcpServer(
  config: MnemosConfig,
  db: StateDB,
  readonly = false,
): { server: McpServer; handlers: Map<string, McpToolHandler> } {
  const server = new McpServer({ name: "mnemos", version: "0.3.0" });
  const handlers = new Map<string, McpToolHandler>();

  const register = (
    name: string,
    description: string,
    shape: Record<string, z.ZodTypeAny>,
    fn: McpToolHandler,
  ) => {
    handlers.set(name, fn);
    server.tool(name, description, shape, fn);
  };

  // ---- knowledge.* (7 read-only tools) ----

  register(
    "knowledge.search",
    "Hybrid retrieval (FTS5 BM25 + optional Ollama vector RRF + MemRL Q-value rerank)",
    {
      query: z.string(),
      cardTypes: z.array(z.string()).optional(),
      limit: z.number().int().min(1).max(20).default(5),
    },
    async ({ query, cardTypes, limit }) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(await hybridSearchCards(db, query, { cardTypes, limit }), null, 2),
        },
      ],
    }),
  );

  register(
    "knowledge.read",
    "Read a knowledge card by cardId (logs recall_events and increments recall_count)",
    { cardId: z.string() },
    async ({ cardId }) => {
      const card = db.getCard(cardId);
      if (card) {
        db.recordRecall(cardId);
      }
      const updated = card ? db.getCard(cardId) : null;
      return {
        content: [{ type: "text", text: JSON.stringify(updated ?? { error: "not_found" }, null, 2) }],
      };
    },
  );

  register(
    "knowledge.related",
    "Return 1-hop related cards and semantic/supersedes edges",
    { cardId: z.string() },
    async ({ cardId }) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(
            buildGraphPayload(config, db, { centerId: cardId, depth: 1, includeSuperseded: true, includeDrafts: true }),
            null,
            2,
          ),
        },
      ],
    }),
  );

  register(
    "knowledge.graph",
    "Return full or N-hop semantic knowledge graph payload",
    {
      centerId: z.string().optional(),
      depth: z.number().int().min(1).max(4).default(2),
      includeDrafts: z.boolean().default(false),
      includeSuperseded: z.boolean().default(false),
      asOf: z.string().optional(),
    },
    async (args) => ({
      content: [{ type: "text", text: JSON.stringify(buildGraphPayload(config, db, args), null, 2) }],
    }),
  );

  register(
    "knowledge.list_recent",
    "List recently updated active vault cards",
    { limit: z.number().int().min(1).max(50).default(10) },
    async ({ limit }) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(db.listCards({ sourceZone: "vault", includeSuperseded: false, limit }), null, 2),
        },
      ],
    }),
  );

  register("knowledge.stats", "Return knowledge base and graph statistics", {}, async () => ({
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            journalMode: db.getJournalMode(),
            readonly,
            graph: buildGraphPayload(config, db, { includeDrafts: true, includeSuperseded: true }).stats,
          },
          null,
          2,
        ),
      },
    ],
  }));

  register(
    "knowledge.get_distillation",
    "Read the user's latest accepted abstract personal distillation Markdown and any pending draft",
    {},
    async () => {
      const page = db.getDistillationPage(1, 1);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { latest: page.latest, pendingDraft: page.pendingDraft, totalVersions: page.total },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ---- feedback.* (6 controlled-write tools) ----

  if (!readonly) {
    register(
      "feedback.check_similar",
      "Mandatory step 1 before proposing: retrieve Top-3 similar cards for Mem0 4-state decision",
      { summary: z.string(), cardType: z.string().optional() },
      async ({ summary, cardType }) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify(
              searchCards(db, summary, { cardTypes: cardType ? [cardType] : undefined, limit: 3 }),
              null,
              2,
            ),
          },
        ],
      }),
    );

    register(
      "feedback.propose_card",
      "Sanitize, A-MAC filter, and stage a proposal card in .mnemos-drafts/",
      {
        action: z.enum(["NOOP", "UPDATE", "SUPERSEDE", "ADD"]),
        cardType: z.enum(["pitfall", "architecture", "workflow", "preference"]),
        title: z.string(),
        body: z.string(),
        provenance: z.string(),
        targetDir: z.string().optional(),
        supersedesId: z.string().optional(),
      },
      async (args) => {
        if (args.action === "NOOP") {
          return { content: [{ type: "text", text: JSON.stringify({ action: "NOOP", skipped: true }) }] };
        }
        const res = createDraft(config, args);
        scanVaultAndDrafts(config, db);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      },
    );

    register(
      "feedback.report_outcome",
      "Apply MemRL reward only if the card was read via knowledge.read within the last 24h",
      {
        cardId: z.string(),
        reward: z.number().min(-1).max(1),
        evidence: z.string().default("mcp"),
      },
      async ({ cardId, reward, evidence }) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify(
              recordCardFeedback(config, db, cardId, reward, evidence, { requireRecentRead: true }),
              null,
              2,
            ),
          },
        ],
      }),
    );

    register("feedback.list_drafts", "List staged drafts and remaining TTL", {}, async () => ({
      content: [{ type: "text", text: JSON.stringify(listDrafts(config), null, 2) }],
    }));

    register("feedback.reflect_errors", "List low-Q cards needing reflection", {}, async () => {
      const lowQ = db
        .listCards({ sourceZone: "vault", includeSuperseded: false })
        .filter((c) => c.qValue < 0)
        .sort((a, b) => a.qValue - b.qValue)
        .slice(0, 10);
      return { content: [{ type: "text", text: JSON.stringify(lowQ, null, 2) }] };
    });

    register(
      "feedback.propose_distillation",
      "Stage a highly abstract personal distillation Markdown draft for user review (never overwrites accepted version directly)",
      {
        trigger: z.string().min(2),
        markdown: z.string().min(10),
      },
      async ({ trigger, markdown }) => {
        const draft = db.appendDistillationVersion({
          status: "draft",
          trigger,
          markdown,
        });
        return { content: [{ type: "text", text: JSON.stringify(draft, null, 2) }] };
      },
    );
  }

  return { server, handlers };
}

export async function startMcpServer(readonly = false): Promise<void> {
  const config = loadConfig();
  const db = new StateDB(config);
  const { server } = buildMcpServer(config, db, readonly);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startMcpServer(process.argv.includes("--readonly"));
}
