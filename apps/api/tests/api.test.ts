import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MnemosConfig } from "@mnemos/shared";
import { StateDB, TraceLogger, createDraft, scanVaultAndDrafts } from "@mnemos/core";
import { createApiApp } from "../src/index.js";

function setupApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-api-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "n1.md"),
    "---\ncard_id: c1\ntitle: 测试卡一\ncard_type: pitfall\n---\n内容一。\n",
    "utf-8",
  );
  const config: MnemosConfig = {
    vault: {
      root: vault,
      allowlist: ["02-Notes"],
      auto_moc_file: "_INDEX.md",
      routing: { pitfall: "02-Notes/Troubleshooting" },
    },
    drafts_dir: path.join(dir, ".mnemos-drafts"),
    draft_ttl_days: 14,
    state_dir: path.join(dir, ".mnemos-state"),
    graph: { host: "127.0.0.1", port: 18765, max_nodes: 2000 },
    evolution_service: {
      executor: "api",
      base_url: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      api_key_env: "MNEMOS_LLM_API_KEY",
      evaluator: "builtin",
      auto_promote_after: 3,
    },
  };
  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  const app = createApiApp(config, db, { enableWatcher: false });
  return { config, db, app };
}

describe("@mnemos/api routes", () => {
  it("serves health, graph, card, rating, draft keep, and distillation review workflow", async () => {
    const { config, db, app } = setupApi();

    const health = await app.request("/api/health");
    expect(health.status).toBe(200);

    const graphRes = await app.request("/api/graph");
    const graphData = (await graphRes.json()) as { stats: { nodeCount: number } };
    expect(graphData.stats.nodeCount).toBe(1);

    const rateRes = await app.request("/api/action/rate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId: "c1", reward: 1 }),
    });
    expect(rateRes.status).toBe(200);

    const draft = createDraft(config, {
      action: "ADD",
      cardType: "pitfall",
      title: "新草稿测试卡",
      body: "这是经过验证的新草稿内容，准备合入原库。",
      provenance: "api-test",
    });
    scanVaultAndDrafts(config, db);

    const keepRes = await app.request("/api/action/keep", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId: draft.cardId }),
    });
    expect(keepRes.status).toBe(200);

    // Distillation propose -> accept -> paginated fetch
    const prop = await app.request("/api/profile/distillations/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signal: "追求极简抽象表达" }),
    });
    expect(prop.status).toBe(200);
    const propJson = (await prop.json()) as { version: number; status: string };
    expect(propJson.status).toBe("draft");

    const acc = await app.request(`/api/profile/distillations/${propJson.version}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(acc.status).toBe(200);

    const pageRes = await app.request("/api/profile/distillations?page=1&pageSize=1");
    const pageJson = (await pageRes.json()) as { total: number; latest: { version: number } };
    expect(pageJson.total).toBe(1);
    expect(pageJson.latest.version).toBe(propJson.version);

    // Evolution trace endpoints
    const trace = new TraceLogger(config.state_dir, "run-api-test");
    trace.log({ agent: "WeaverAgent", step: 1, kind: "final", thought: "ok", payload: {} });
    const runsRes = await app.request("/api/evolution/runs");
    expect(runsRes.status).toBe(200);
    const runsJson = (await runsRes.json()) as { runs: Array<{ runId: string }> };
    expect(runsJson.runs.some((r) => r.runId === "run-api-test")).toBe(true);

    const runDetailRes = await app.request("/api/evolution/runs/run-api-test");
    expect(runDetailRes.status).toBe(200);
    const runDetailJson = (await runDetailRes.json()) as { runId: string; events: unknown[] };
    expect(runDetailJson.runId).toBe("run-api-test");
    expect(runDetailJson.events.length).toBe(1);

    // Trigger deterministic evolution run via API (without LLM key)
    const evolveRes = await app.request("/api/evolution/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoPromote: false }),
    });
    expect(evolveRes.status).toBe(200);
    const evolveJson = (await evolveRes.json()) as { mode: string };
    expect(["deterministic", "multi_agent"]).toContain(evolveJson.mode);
  });

  it("hosts built web static assets when webDistDir is provided and blocks path traversal", async () => {
    const { config, db } = setupApi();
    const webDist = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-webdist-"));
    fs.mkdirSync(path.join(webDist, "assets"), { recursive: true });
    fs.writeFileSync(path.join(webDist, "index.html"), "<!doctype html><html><body>MNEMOS_UI</body></html>", "utf-8");
    fs.writeFileSync(path.join(webDist, "assets", "app.js"), "console.log('mnemos');", "utf-8");

    const appWithUi = createApiApp(config, db, { enableWatcher: false, webDistDir: webDist });
    const home = await appWithUi.request("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("MNEMOS_UI");

    const asset = await appWithUi.request("/assets/app.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("text/javascript");

    const traversal = await appWithUi.request("/..%2F..%2Fpackage.json");
    expect([200, 403]).toContain(traversal.status);
    expect(await traversal.text()).not.toContain("mnemos-monorepo");
  });
});
