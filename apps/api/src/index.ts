import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  OpenAICompatibleClient,
  StateDB,
  TraceLogger,
  buildGraphPayload,
  createLLMClient,
  discardDraft,
  distillMarkdownWithLLM,
  ensureInside,
  findShortestPath,
  ingestTranscripts,
  listTraceRuns,
  loadConfig,
  promoteDraftToVault,
  readTraceRun,
  recordCardFeedback,
  resolveLLMApiKey,
  runEvolutionOnce,
  runMultiAgentEvolution,
  scanVaultAndDrafts,
  startTraceWatcher,
  startVaultWatcher,
  weaveSemanticEdges,
} from "@mnemos/core";
import type { MnemosConfig, TraitCategory } from "@mnemos/shared";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function isLocalOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function isLocalHostHeader(host: string | undefined, requestUrl: string): boolean {
  if (host) {
    try {
      const u = new URL(`http://${host}`);
      return LOCAL_HOSTS.has(u.hostname);
    } catch {
      return false;
    }
  }
  try {
    return LOCAL_HOSTS.has(new URL(requestUrl).hostname);
  } catch {
    return false;
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export function resolveDefaultWebDistDir(): string | null {
  const candidates = [
    path.resolve(import.meta.dirname, "..", "..", "web", "dist"),
    path.resolve(process.cwd(), "apps", "web", "dist"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return null;
}

export function createApiApp(
  config: MnemosConfig,
  db: StateDB,
  opts?: { enableWatcher?: boolean; webDistDir?: string | null },
): Hono {
  const app = new Hono();
  const sseListeners = new Set<(event: string, data: string) => void>();

  const broadcast = (event: string, payload: unknown) => {
    const serialized = JSON.stringify(payload);
    for (const emit of sseListeners) {
      try {
        emit(event, serialized);
      } catch {
        // ignore broken client
      }
    }
  };

  if (opts?.enableWatcher) {
    startVaultWatcher(config, db, (stats) => {
      broadcast("graph_updated", stats);
    });
    startTraceWatcher(config.state_dir, (runId) => {
      broadcast("trace_updated", { runId });
    });
  }

  // Strict Host check (anti DNS rebinding) + Origin & Content-Type CSRF guard on /api/*
  app.use("/api/*", async (c, next) => {
    const host = c.req.header("host");
    if (!isLocalHostHeader(host, c.req.url)) {
      return c.json({ error: "Forbidden host" }, 403);
    }
    const method = c.req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const origin = c.req.header("origin");
      if (origin && !isLocalOrigin(origin)) {
        return c.json({ error: "Forbidden origin" }, 403);
      }
      const ct = c.req.header("content-type") ?? "";
      if (!ct.toLowerCase().startsWith("application/json")) {
        return c.json({ error: "Unsupported Media Type: application/json required" }, 415);
      }
    }
    await next();
  });

  app.use(
    "/api/*",
    cors({
      origin: (origin) => {
        if (!origin) return "";
        return isLocalOrigin(origin) ? origin : "";
      },
    }),
  );

  app.get("/api/health", (c) =>
    c.json({ ok: true, journalMode: db.getJournalMode(), service: "mnemos-api" }),
  );

  app.get("/api/evolution/runs", (c) => {
    const limit = Number(c.req.query("limit") ?? "20");
    return c.json({ runs: listTraceRuns(config.state_dir, limit) });
  });

  app.get("/api/evolution/runs/:id", (c) => {
    const events = readTraceRun(config.state_dir, c.req.param("id"));
    return c.json({ runId: c.req.param("id"), events });
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const emit = (event: string, data: string) => {
        void stream.writeSSE({ event, data });
      };
      sseListeners.add(emit);
      await stream.writeSSE({ event: "connected", data: JSON.stringify({ ok: true }) });
      const keepAlive = setInterval(() => {
        void stream.writeSSE({ event: "ping", data: "1" });
      }, 25_000);
      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(keepAlive);
          sseListeners.delete(emit);
          resolve();
        });
      });
    }),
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

  app.get("/api/profile/traits", (c) => {
    let traits = db.listPersonalTraits();
    if (traits.length === 0) {
      db.upsertPersonalTrait({
        traitId: "trait-taste-no-slop",
        category: "taste",
        content: "反感 AI 味暗黑风（拒绝蓝黑底、霓虹发光与毛玻璃），偏好纯中性克制极简界面",
        source: "distilled",
      });
      db.upsertPersonalTrait({
        traitId: "trait-eng-dry",
        category: "workflow",
        content: "代码架构坚持严格解耦（Port/Adapter）与 DRY 单一真相源，优先全栈 TypeScript",
        source: "distilled",
      });
      db.upsertPersonalTrait({
        traitId: "trait-chat-direct",
        category: "chat_style",
        content: "沟通喜欢直给结论与真实架构权衡，反感敷衍和空壳实现",
        source: "distilled",
      });
      traits = db.listPersonalTraits();
    }
    return c.json({ traits });
  });

  app.post("/api/profile/traits", async (c) => {
    const body = (await c.req.json()) as {
      category: TraitCategory;
      content: string;
      source?: string;
    };
    const trait = db.upsertPersonalTrait({
      category: body.category,
      content: body.content.trim(),
      source: body.source ?? "manual",
    });
    return c.json(trait);
  });

  app.post("/api/profile/traits/:id/reinforce", (c) => {
    db.reinforcePersonalTrait(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.delete("/api/profile/traits/:id", (c) => {
    db.deletePersonalTrait(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.get("/api/profile/distillations", (c) => {
    const page = Number(c.req.query("page") ?? "1");
    const pageSize = Number(c.req.query("pageSize") ?? "1");
    return c.json(db.getDistillationPage(page, pageSize));
  });

  app.post("/api/profile/distillations/propose", async (c) => {
    const body = (await c.req.json()) as { signal: string };
    const signal = body.signal.trim();
    if (signal.length < 2) return c.json({ error: "Signal too short" }, 400);

    const prev = db.getDistillationPage(1, 1).latest;
    const baseMd = prev?.markdown ?? "";
    const resolvedKey = resolveLLMApiKey(config.evolution_service);

    if (resolvedKey) {
      const llm = new OpenAICompatibleClient(config.evolution_service, resolvedKey);
      const distilled = await distillMarkdownWithLLM(llm, baseMd, signal);
      const draft = db.appendDistillationVersion({
        status: "draft",
        trigger: `AI 蒸馏提议 · ${distilled.trigger}`,
        markdown: distilled.markdown,
      });
      return c.json(draft);
    }

    const fallbackMd = baseMd
      ? `${baseMd.trim()}\n- ${signal}`
      : `# 个人原则摘要\n\n- ${signal}`;
    const draft = db.appendDistillationVersion({
      status: "draft",
      trigger: "待评审 · 新原则草稿",
      markdown: fallbackMd,
    });
    return c.json(draft);
  });

  app.post("/api/profile/distillations/:version/accept", async (c) => {
    const version = Number(c.req.param("version"));
    const body = (await c.req.json().catch(() => ({}))) as { markdown?: string };
    const accepted = db.acceptDistillationDraft(version, body.markdown);
    return c.json(accepted);
  });

  app.post("/api/profile/distillations/:version/discard", (c) => {
    const version = Number(c.req.param("version"));
    db.discardDistillationDraft(version);
    return c.json({ ok: true });
  });

  app.post("/api/evolution/run", async (c) => {
    const llm = createLLMClient(config);

    if (llm) {
      const summary = await runMultiAgentEvolution(config, db, {
        llm,
        autoPromote: false,
        onEvent: (ev) => broadcast("agent_trace", ev),
      });
      broadcast("graph_updated", { action: "evolve", runId: summary.runId });
      return c.json({ mode: "multi_agent", summary });
    }

    const trace = new TraceLogger(config.state_dir);
    trace.log({
      agent: "Orchestrator",
      step: 0,
      kind: "start",
      thought: "未检测到 LLM API Key 或本地 CLI，降级执行确定性扫描、GC 与 MemRSI 回归体检",
    });
    const summary = await runEvolutionOnce(config, db, { autoPromote: false });
    trace.log({
      agent: "Orchestrator",
      step: 1,
      kind: "final",
      thought: `确定性巡检完成：扫描 ${summary.scan.vaultScanned} 张卡，回收 ${summary.gcRemoved.length} 份过期草稿，门禁 ${summary.gatePassed ? "通过" : "未通过"}`,
      payload: summary,
    });
    broadcast("graph_updated", { action: "evolve", runId: trace.runId });
    return c.json({ mode: "deterministic", runId: trace.runId, summary });
  });

  app.post("/api/ingest", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean; maxSessions?: number };
    const dryRun = Boolean(body.dryRun);
    const llm = dryRun ? undefined : createLLMClient(config);
    const summary = await ingestTranscripts(config, db, {
      llm,
      dryRun,
      maxSessions: body.maxSessions,
      onEvent: (ev) => broadcast("agent_trace", ev),
    });
    if (summary.draftIds.length > 0) {
      broadcast("graph_updated", { action: "ingest", draftIds: summary.draftIds });
    }
    return c.json(summary);
  });

  app.post("/api/action/keep", async (c) => {
    const body = (await c.req.json()) as { cardId: string };
    const res = promoteDraftToVault(config, db, body.cardId);
    broadcast("graph_updated", { action: "keep", cardId: res.promotedId });
    return c.json(res);
  });

  app.post("/api/action/discard", async (c) => {
    const body = (await c.req.json()) as { cardId: string };
    const discarded = discardDraft(config, body.cardId);
    const scan = scanVaultAndDrafts(config, db);
    broadcast("graph_updated", { action: "discard", cardId: body.cardId });
    return c.json({ discarded, scan });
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

  // Host built frontend static assets (apps/web/dist) so `mnemos ui` works standalone without Vite
  const webDist = opts?.webDistDir === undefined ? resolveDefaultWebDistDir() : opts.webDistDir;
  if (webDist && fs.existsSync(path.join(webDist, "index.html"))) {
    const resolvedRoot = path.resolve(webDist);
    const indexPath = path.join(resolvedRoot, "index.html");
    app.get("*", (c) => {
      if (c.req.path.startsWith("/api/")) {
        return c.json({ error: "Not found" }, 404);
      }
      const reqRel = c.req.path.replace(/^\/+/, "");
      let target = indexPath;
      if (reqRel && !reqRel.includes("..")) {
        try {
          const candidate = ensureInside(resolvedRoot, path.join(resolvedRoot, reqRel));
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            target = candidate;
          }
        } catch {
          return c.text("Forbidden", 403);
        }
      } else if (reqRel.includes("..")) {
        return c.text("Forbidden", 403);
      }
      const ext = path.extname(target).toLowerCase();
      const mime = MIME_TYPES[ext] ?? "application/octet-stream";
      const data = fs.readFileSync(target);
      return c.body(data, 200, { "Content-Type": mime });
    });
  }

  return app;
}

export function startApiServer(
  config: MnemosConfig,
  db: StateDB,
  enableWatcher = true,
): { port: number; url: string; uiHosted: boolean } {
  const webDist = resolveDefaultWebDistDir();
  const app = createApiApp(config, db, { enableWatcher, webDistDir: webDist });
  const port = config.graph.port;
  const url = `http://127.0.0.1:${port}`;
  const uiHosted = Boolean(webDist);
  console.log(
    `mnemos-api listening on ${url} (watcher + SSE ${enableWatcher ? "enabled" : "disabled"}, web UI ${uiHosted ? "hosted" : "not built — run pnpm build or pnpm dev"})`,
  );
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
  return { port, url, uiHosted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const db = new StateDB(config);
  startApiServer(config, db, true);
}
