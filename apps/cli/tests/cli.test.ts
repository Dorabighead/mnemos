import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MnemosConfig } from "@mnemos/shared";
import { runCli } from "../src/index.js";
import { createIngestTui, formatDuration, formatProgressBar } from "../src/tui.js";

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

  it("renders ASCII banner, scrolling draft/signal details, in-place progress bar, and summary in TTY mode (Issue #15)", () => {
    const { config } = createCliTestConfig();
    expect(formatDuration(102_000)).toBe("01:42");
    const bar = formatProgressBar({
      completed: 26,
      total: 140,
      elapsedMs: 102_000,
      totalTokens: 80_127,
      draftsTotal: 4,
    });
    expect(bar).toContain("18.6%");
    expect(bar).toContain("(26/140)");
    expect(bar).toContain("80,127 tokens");
    expect(bar).toContain("草稿 +4");

    let out = "";
    const fakeStream = {
      isTTY: true,
      write: (chunk: string) => {
        out += chunk;
      },
    };
    const tui = createIngestTui(config, fakeStream);
    tui.onEvent({ kind: "start", discovered: 10, pending: 4, target: 4, dryRun: false });
    tui.onEvent({ kind: "batch_start", fileIndex: 1, totalFiles: 4, label: "antigravity:transcript.jsonl", batchIndex: 1, totalBatches: 2 });
    tui.onEvent({ kind: "draft", cardId: "draft-pit-8a3f1c", cardType: "pitfall", title: "Windows .cmd 需加 shell" });
    tui.onEvent({ kind: "signal", text: "希望界面有明确进度条与产出明细" });
    tui.onEvent({ kind: "batch_done", fileIndex: 1, totalFiles: 4, label: "antigravity:transcript.jsonl", batchIndex: 1, totalBatches: 2, draftsTotal: 1, signalsTotal: 1, totalTokens: 1200 });
    tui.renderSummary({
      runId: "run-1",
      dryRun: false,
      filesDiscovered: 10,
      filesPending: 4,
      filesProcessed: 4,
      turnsParsed: 12,
      batchesProcessed: 2,
      redactedSecrets: 0,
      draftIds: ["draft-pit-8a3f1c"],
      personalSignals: ["希望界面有明确进度条与产出明细"],
      distillationDraftVersion: null,
      tokenUsage: { calls: 2, promptTokens: 900, completionTokens: 300, totalTokens: 1200 },
      stoppedByBudget: false,
    });

    expect(out).toContain("Local-first AI Memory & Knowledge Hub");
    expect(out).toContain("draft-pit-8a3f1c");
    expect(out).toContain("Windows .cmd 需加 shell");
    expect(out).toContain("希望界面有明确进度条与产出明细");
    expect(out).toContain("扫描完成");
    expect(out).toContain("mnemos drafts");
  });
});
