import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  StateDB,
  buildGraphPayload,
  createDraft,
  listDrafts,
  loadConfig,
  recordCardFeedback,
  scanVaultAndDrafts,
  searchCards,
} from "@mnemos/core";

export async function startMcpServer(readonly = false): Promise<void> {
  const config = loadConfig();
  const db = new StateDB(config);
  const server = new McpServer({ name: "mnemos", version: "0.3.0" });

  // ---- knowledge.* (6 read-only tools) ----

  server.tool(
    "knowledge.search",
    "Two-stage retrieval (weighted token match + MemRL Q-value rerank)",
    {
      query: z.string(),
      cardTypes: z.array(z.string()).optional(),
      limit: z.number().int().min(1).max(20).default(5),
    },
    async ({ query, cardTypes, limit }) => ({
      content: [{ type: "text", text: JSON.stringify(searchCards(db, query, { cardTypes, limit }), null, 2) }],
    }),
  );

  server.tool(
    "knowledge.read",
    "Read a knowledge card by cardId",
    { cardId: z.string() },
    async ({ cardId }) => {
      const card = db.getCard(cardId);
      return {
        content: [{ type: "text", text: JSON.stringify(card ?? { error: "not_found" }, null, 2) }],
      };
    },
  );

  server.tool(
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

  server.tool(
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

  server.tool(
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

  server.tool("knowledge.stats", "Return knowledge base and graph statistics", {}, async () => ({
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

  server.tool(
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

  // ---- feedback.* (5 controlled-write tools) ----

  if (!readonly) {
    server.tool(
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

    server.tool(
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

    server.tool(
      "feedback.report_outcome",
      "Apply MemRL reward and auto-harvest negative feedback",
      {
        cardId: z.string(),
        reward: z.number().min(-1).max(1),
        evidence: z.string().default("mcp"),
      },
      async ({ cardId, reward, evidence }) => ({
        content: [{ type: "text", text: JSON.stringify(recordCardFeedback(config, db, cardId, reward, evidence), null, 2) }],
      }),
    );

    server.tool("feedback.list_drafts", "List staged drafts and remaining TTL", {}, async () => ({
      content: [{ type: "text", text: JSON.stringify(listDrafts(config), null, 2) }],
    }));

    server.tool("feedback.reflect_errors", "List low-Q cards needing reflection", {}, async () => {
      const lowQ = db
        .listCards({ sourceZone: "vault", includeSuperseded: false })
        .filter((c) => c.qValue < 0)
        .sort((a, b) => a.qValue - b.qValue)
        .slice(0, 10);
      return { content: [{ type: "text", text: JSON.stringify(lowQ, null, 2) }] };
    });

    server.tool(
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

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startMcpServer(process.argv.includes("--readonly"));
}
