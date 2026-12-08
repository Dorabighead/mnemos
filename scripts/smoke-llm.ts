import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import {
  OpenAICompatibleClient,
  StateDB,
  readTraceRun,
  recordCardFeedback,
  runMultiAgentEvolution,
  scanVaultAndDrafts,
} from "@mnemos/core";

async function main(): Promise<void> {
  const apiKey = process.env.MNEMOS_LLM_API_KEY;
  if (!apiKey) {
    console.log(
      [
        "[mnemos smoke:llm] MNEMOS_LLM_API_KEY is not set.",
        "Usage (PowerShell):",
        '  $env:MNEMOS_LLM_API_KEY="sk-..."',
        '  $env:MNEMOS_LLM_BASE_URL="https://api.deepseek.com/v1"  # optional',
        '  $env:MNEMOS_LLM_MODEL="deepseek-chat"                    # optional',
        "  pnpm smoke:llm",
      ].join("\n"),
    );
    process.exit(2);
  }

  const baseUrl = process.env.MNEMOS_LLM_BASE_URL || "https://api.deepseek.com/v1";
  const model = process.env.MNEMOS_LLM_MODEL || "deepseek-chat";

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-smoke-llm-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  execFileSync("git", ["init"], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "smoke@mnemos.local"], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "mnemos-smoke"], { cwd: vault, stdio: "ignore" });

  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c1.md"),
    "---\ncard_id: smoke-1\ntitle: SQLite 默认 DELETE 日志模式多进程锁冲突\ncard_type: pitfall\ntags: [sqlite]\n---\n建议关闭并发写入，直接单线程串行。\n",
    "utf-8",
  );
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c2.md"),
    "---\ncard_id: smoke-2\ntitle: SQLite 启用 WAL 模式与 BEGIN IMMEDIATE 支持并发读\ncard_type: architecture\ntags: [sqlite]\n---\n启用 PRAGMA journal_mode=WAL 和 busy_timeout=5000 即可高并发读写，无需关闭并发。\n",
    "utf-8",
  );
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c3.md"),
    "---\ncard_id: smoke-3\ntitle: SQLite 状态库切勿放入网盘同步目录\ncard_type: pitfall\ntags: [sqlite]\n---\nWAL 附属文件被云盘覆盖会导致数据库损坏。\n",
    "utf-8",
  );
  execFileSync("git", ["add", "."], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "seed smoke vault"], { cwd: vault, stdio: "ignore" });

  const config: MnemosConfig = {
    vault: {
      root: vault,
      allowlist: ["02-Notes"],
      auto_moc_file: "_INDEX.md",
      routing: {
        pitfall: "02-Notes/Troubleshooting",
        architecture: "02-Notes/Troubleshooting",
      },
    },
    drafts_dir: path.join(dir, ".mnemos-drafts"),
    draft_ttl_days: 14,
    state_dir: path.join(dir, ".mnemos-state"),
    graph: { host: "127.0.0.1", port: 18765, max_nodes: 2000 },
    evolution_service: {
      executor: "api",
      base_url: baseUrl,
      model,
      api_key_env: "MNEMOS_LLM_API_KEY",
      evaluator: "builtin",
      auto_promote_after: 3,
    },
  };

  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  recordCardFeedback(config, db, "smoke-1", -1, "旧结论与 WAL 规范冲突");

  const llm = new OpenAICompatibleClient(config.evolution_service, apiKey);
  const summary = await runMultiAgentEvolution(config, db, {
    llm,
    maxWeaveCards: 3,
    maxCorrectionRounds: 2,
    autoPromote: false,
  });

  const events = readTraceRun(config.state_dir, summary.runId);
  const byAgent = new Map<string, { steps: number; durationMs: number; selfRepairs: number }>();
  for (const ev of events) {
    const stat = byAgent.get(ev.agent) ?? { steps: 0, durationMs: 0, selfRepairs: 0 };
    if (ev.kind === "tool_call" || ev.kind === "final") stat.steps += 1;
    if (ev.durationMs) stat.durationMs += ev.durationMs;
    if (ev.kind === "error") stat.selfRepairs += 1;
    byAgent.set(ev.agent, stat);
  }

  console.log(
    JSON.stringify(
      {
        runId: summary.runId,
        traceFile: summary.traceFile,
        wovenEdges: summary.wovenEdges,
        reflectionRounds: summary.reflectionRounds,
        draftIds: summary.draftIds,
        criticVerdict: summary.criticVerdict,
        gatePassed: summary.gatePassed,
        agentStats: Object.fromEntries(byAgent.entries()),
      },
      null,
      2,
    ),
  );
  process.exit(summary.gatePassed ? 0 : 1);
}

main().catch((err) => {
  console.error("[mnemos smoke:llm] failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
