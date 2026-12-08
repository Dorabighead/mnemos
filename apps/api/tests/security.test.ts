import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MnemosConfig } from "@mnemos/shared";
import { StateDB, scanVaultAndDrafts } from "@mnemos/core";
import { createApiApp } from "../src/index.js";

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-sec-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c1.md"),
    "---\ncard_id: c1\ntitle: 安全测试卡\ncard_type: pitfall\n---\n测试内容。\n",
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
  return createApiApp(config, db, { enableWatcher: false });
}

describe("API security hardening (T01)", () => {
  it("rejects spoofed localhost/127.0.0.1 origins with 403", async () => {
    const app = setupApp();

    const r1 = await app.request("/api/action/rate", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:18765",
        Origin: "http://localhost.evil.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cardId: "c1", reward: 1 }),
    });
    expect(r1.status).toBe(403);

    const r2 = await app.request("/api/action/rate", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:18765",
        Origin: "http://127.0.0.1.evil.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cardId: "c1", reward: 1 }),
    });
    expect(r2.status).toBe(403);
  });

  it("rejects non-JSON POST requests with 415", async () => {
    const app = setupApp();

    const res = await app.request("/api/action/rate", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:18765",
        Origin: "http://localhost:5173",
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({ cardId: "c1", reward: 1 }),
    });
    expect(res.status).toBe(415);
  });

  it("rejects non-local Host header (DNS rebinding) with 403", async () => {
    const app = setupApp();

    const rGet = await app.request("/api/health", {
      headers: { Host: "evil.com" },
    });
    expect(rGet.status).toBe(403);

    const rSse = await app.request("/api/events", {
      headers: { Host: "evil.com:18765" },
    });
    expect(rSse.status).toBe(403);
  });

  it("allows valid local JSON POST requests with 200", async () => {
    const app = setupApp();

    const res = await app.request("/api/action/rate", {
      method: "POST",
      headers: {
        Host: "localhost:18765",
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cardId: "c1", reward: 1 }),
    });
    expect(res.status).toBe(200);
  });
});
