import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  OpenAICompatibleClient,
  StateDB,
  buildGraphPayload,
  findShortestPath,
  loadConfig,
  recordCardFeedback,
  weaveSemanticEdges,
} from "@mnemos/core";
import type { MnemosConfig } from "@mnemos/shared";

export function createApiApp(config: MnemosConfig, db: StateDB): Hono {
  const app = new Hono();

  app.use(
    "/api/*",
    cors({
      origin: (origin) =>
        !origin || origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost")
          ? origin || "*"
          : "",
    }),
  );

  app.get("/api/health", (c) =>
    c.json({ ok: true, journalMode: db.getJournalMode(), service: "mnemos-api" }),
  );

  app.get("/api/graph", (c) => {
    const centerId = c.req.query("centerId") || undefined;
    const depth = c.req.query("depth") ? Number(c.req.query("depth")) : 2;
    const asOf = c.req.query("asOf") || undefined;
    const includeDrafts = c.req.query("includeDrafts") !== "0";
    const includeSuperseded = c.req.query("includeSuperseded") !== "0";
    const payload = buildGraphPayload(config, db, {
      centerId,
      depth,
      asOf,
      includeDrafts,
      includeSuperseded,
    });
    return c.json(payload);
  });

  app.get("/api/graph/path", (c) => {
    const from = c.req.query("from") ?? "";
    const to = c.req.query("to") ?? "";
    const pathIds = findShortestPath(db.listEdges(), from, to);
    return c.json({ from, to, path: pathIds });
  });

  app.get("/api/card/:id", (c) => {
    const card = db.getCard(c.req.param("id"));
    if (!card) return c.json({ error: "Card not found" }, 404);
    return c.json(card);
  });

  app.post("/api/action/rate", async (c) => {
    const body = (await c.req.json()) as { cardId: string; reward: number; evidence?: string };
    const res = recordCardFeedback(
      config,
      db,
      body.cardId,
      Number(body.reward),
      body.evidence ?? "web_ui",
    );
    return c.json(res);
  });

  app.post("/api/action/edge-feedback", async (c) => {
    const body = (await c.req.json()) as {
      source: string;
      target: string;
      edgeType: string;
      delta: number;
    };
    const res = db.applyEdgeFeedback(body.source, body.target, body.edgeType, Number(body.delta));
    return c.json(res);
  });

  app.post("/api/action/weave", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { cardId?: string };
    const llm = new OpenAICompatibleClient(config.evolution_service);
    const allCards = db.listCards({ includeSuperseded: false });
    const targets = body.cardId
      ? allCards.filter((x) => x.cardId === body.cardId)
      : allCards.slice(0, 5);
    let added = 0;
    for (const card of targets) {
      const edges = await weaveSemanticEdges(llm, card, allCards);
      added += db.upsertEdges(edges);
    }
    return c.json({ wovenCards: targets.length, addedEdges: added });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const config = loadConfig();
  const db = new StateDB(config);
  const app = createApiApp(config, db);
  const port = config.graph.port;
  console.log(`mnemos-api listening on http://127.0.0.1:${port}`);
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
}
