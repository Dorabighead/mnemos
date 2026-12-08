import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  StateDB,
  buildGraphPayload,
  loadConfig,
  recordCardFeedback,
} from "@mnemos/core";

export async function startMcpServer(readonly = false): Promise<void> {
  const config = loadConfig();
  const db = new StateDB(config);
  const server = new McpServer({ name: "mnemos", version: "0.3.0" });

  server.tool(
    "knowledge.graph",
    "Return full or N-hop semantic knowledge graph payload",
    {
      centerId: z.string().optional(),
      depth: z.number().int().min(1).max(4).default(2),
      includeDrafts: z.boolean().default(false),
      includeSuperseded: z.boolean().default(false),
    },
    async (args) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(buildGraphPayload(config, db, args), null, 2),
        },
      ],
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

  if (!readonly) {
    server.tool(
      "feedback.report_outcome",
      "Apply MemRL reward and auto-harvest negative feedback",
      {
        cardId: z.string(),
        reward: z.number().min(-1).max(1),
        evidence: z.string().default("mcp"),
      },
      async ({ cardId, reward, evidence }) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify(recordCardFeedback(config, db, cardId, reward, evidence), null, 2),
          },
        ],
      }),
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const readonly = process.argv.includes("--readonly");
  void startMcpServer(readonly);
}
