import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MnemosConfig } from "@mnemos/shared";
import { runCli } from "../src/index.js";

function createCliTestConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-cli-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "pub.md"),
    "---\ncard_id: c-pub\ntitle: Public SQLite Guide\ncard_type: architecture\nvisibility: public\n---\nPublic architecture note.\n",
    "utf-8",
  );
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "priv.md"),
    "---\ncard_id: c-priv\ntitle: TOP_SECRET_INTERNAL_NOTE\ncard_type: pitfall\nvisibility: private\n---\nPrivate secret note.\n",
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
  return { dir, config };
}

describe("@mnemos/cli dispatch & offline graph export (T05)", () => {
  it("dispatches serve, ui, scan, evolve --once, and graph --export without leaking private notes", async () => {
    const { dir, config } = createCliTestConfig();

    let servedReadonly: boolean | null = null;
    const serveRes = (await runCli(["serve", "--readonly"], {
      startMcp: async (ro) => {
        servedReadonly = ro;
      },
    })) as { command: string; readonly: boolean };
    expect(serveRes.command).toBe("serve");
    expect(servedReadonly).toBe(true);

    const uiRes = (await runCli(["ui"], {
      loadConfig: () => config,
      startUi: () => ({ port: 18765, url: "http://127.0.0.1:18765" }),
    })) as { command: string; apiUrl: string };
    expect(uiRes.command).toBe("ui");
    expect(uiRes.apiUrl).toBe("http://127.0.0.1:18765");

    const scanRes = (await runCli(["scan"], { loadConfig: () => config })) as { vaultScanned: number };
    expect(scanRes.vaultScanned).toBe(2);

    const htmlOut = path.join(dir, "offline-graph.html");
    const graphRes = (await runCli(["graph", "--export", htmlOut], {
      loadConfig: () => config,
    })) as { nodeCount: number };
    expect(graphRes.nodeCount).toBe(1);
    const html = fs.readFileSync(htmlOut, "utf-8");
    expect(html).toContain("Public SQLite Guide");
    expect(html).not.toContain("TOP_SECRET_INTERNAL_NOTE");

    const evolveRes = (await runCli(["evolve", "--once"], { loadConfig: () => config })) as {
      gatePassed: boolean;
    };
    expect(evolveRes.gatePassed).toBe(true);
  });
});
