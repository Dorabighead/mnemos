#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { MnemosConfig } from "@mnemos/shared";
import {
  OllamaEmbeddingClient,
  StateDB,
  createLLMClient,
  exportGraphHtml,
  exportPublicWiki,
  gcExpiredDrafts,
  hybridSearchCards,
  inferTranscriptSourceConfig,
  ingestTranscripts,
  isCloudSyncPath,
  listDrafts,
  loadConfig,
  promoteDraftToVault,
  recordCardFeedback,
  runEvolutionOnce,
  runMultiAgentEvolution,
  scanVaultAndDrafts,
  startEvolutionDaemon,
} from "@mnemos/core";
import { startApiServer } from "@mnemos/api";
import { startMcpServer } from "@mnemos/mcp";
import { createIngestTui } from "./tui.js";

export interface CliDeps {
  loadConfig?: () => MnemosConfig;
  startMcp?: (readonly: boolean) => Promise<void>;
  startUi?: (config: MnemosConfig, db: StateDB) => { port: number; url: string; uiHosted?: boolean };
}

export async function runCli(argv: string[], deps?: CliDeps): Promise<unknown> {
  const [cmd = "help", ...rest] = argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    const help = [
      "mnemos CLI (TypeScript Monorepo)",
      "Commands:",
      "  doctor                                              环境体检（本地盘 WAL / Git / Ollama）",
      "  scan                                                增量扫描 Vault & 草稿并刷新 _INDEX.md",
      "  recall <query>                                      混合检索（FTS5 + Ollama RRF + MemRL）",
      "  drafts                                              查看暂存草稿与剩余 TTL",
      "  keep <cardId>                                       按路由合入原 Vault 并 Git 提交",
      "  rate <cardId> <+1|-1>                               MemRL 打分（负分自动收割回归用例）",
      "  gc                                                  清理过期草稿",
      "  serve [--readonly]                                  启动单进程 stdio MCP 服务",
      "  ui                                                  启动本地 API 与知识图谱工作台入口",
      "  graph --export <file>                               导出单文件离线脱敏知识图谱 HTML",
      "  ingest [--dry-run] [--limit 0] [--discover <dir>] [--json]  只读增量扫描对话记录 / AI 自动推导配置",
      "  evolve [--once] [--daemon] [--interval 60] [--auto-promote]  执行或定时守护多智能体自进化",
      "  export --public --out <dir>                         脱敏导出公开知识库与图谱 JSON",
    ].join("\n");
    return { help };
  }

  if (cmd === "serve") {
    const readonly = rest.includes("--readonly");
    if (deps?.startMcp) {
      await deps.startMcp(readonly);
    } else {
      await startMcpServer(readonly);
    }
    return { command: "serve", readonly };
  }

  const config = (deps?.loadConfig ?? loadConfig)();

  if (cmd === "doctor") {
    const cloudRisk = isCloudSyncPath(config.state_dir);
    const db = cloudRisk ? null : new StateDB(config);
    const ollamaOk = await new OllamaEmbeddingClient().isAvailable();
    return {
      vaultRootExists: fs.existsSync(path.resolve(config.vault.root)),
      vaultIsGit: fs.existsSync(path.join(path.resolve(config.vault.root), ".git")),
      stateDirLocalOk: !cloudRisk,
      sqliteJournalMode: db?.getJournalMode() ?? "blocked",
      fts5Available: db?.hasFts5 ?? false,
      ollamaAvailable: ollamaOk,
      evolutionExecutor: config.evolution_service.executor,
      model: config.evolution_service.model,
    };
  }

  const db = new StateDB(config);

  if (cmd === "ui") {
    const srv = deps?.startUi ? deps.startUi(config, db) : startApiServer(config, db, true);
    return {
      command: "ui",
      apiUrl: srv.url,
      uiHosted: Boolean(srv.uiHosted),
      webHint: srv.uiHosted
        ? `Open ${srv.url} directly in your browser`
        : `Web dist not built yet. Run \`pnpm build\` then \`mnemos ui\`, or use \`pnpm dev\` (http://127.0.0.1:5173)`,
    };
  }

  if (cmd === "scan") {
    return scanVaultAndDrafts(config, db);
  }
  if (cmd === "recall") {
    return await hybridSearchCards(db, rest.join(" "));
  }
  if (cmd === "drafts") {
    return listDrafts(config);
  }
  if (cmd === "keep" && rest[0]) {
    return promoteDraftToVault(config, db, rest[0]);
  }
  if (cmd === "rate" && rest[0] && rest[1]) {
    const reward = rest[1] === "+1" || rest[1] === "1" ? 1.0 : -1.0;
    return recordCardFeedback(config, db, rest[0], reward, `cli:${rest[1]}`);
  }
  if (cmd === "gc") {
    return { removed: gcExpiredDrafts(config) };
  }
  if (cmd === "graph") {
    const expIdx = rest.indexOf("--export");
    const outFile = expIdx >= 0 ? rest[expIdx + 1] : undefined;
    if (!outFile) throw new Error("Usage: mnemos graph --export <file.html>");
    return exportGraphHtml(config, db, outFile);
  }
  if (cmd === "ingest") {
    const discIdx = rest.indexOf("--discover");
    if (discIdx >= 0) {
      const targetDir = rest[discIdx + 1];
      if (!targetDir) throw new Error("Usage: mnemos ingest --discover <dir>");
      const llm = createLLMClient(config);
      return await inferTranscriptSourceConfig(targetDir, llm);
    }
    const dryRun = rest.includes("--dry-run");
    const wantJson = rest.includes("--json");
    const limitIdx = rest.indexOf("--limit");
    const maxSessions = limitIdx >= 0 ? Number(rest[limitIdx + 1] ?? "0") : undefined;
    const llm = dryRun ? undefined : createLLMClient(config);
    const useTui = Boolean(process.stdout.isTTY) && !wantJson && !deps?.loadConfig;

    if (useTui) {
      const tui = createIngestTui(config);
      const summary = await ingestTranscripts(config, db, {
        llm,
        dryRun,
        maxSessions,
        onProgressEvent: (ev) => tui.onEvent(ev),
      });
      tui.renderSummary(summary);
      return { _rendered: true };
    }

    return await ingestTranscripts(config, db, {
      llm,
      dryRun,
      maxSessions,
      onProgress: (msg) => console.error(msg),
    });
  }
  if (cmd === "evolve") {
    const llm = createLLMClient(config);
    const autoPromote = rest.includes("--auto-promote");
    if (rest.includes("--daemon") && !rest.includes("--once")) {
      const idx = rest.indexOf("--interval");
      const intervalMinutes = idx >= 0 ? Number(rest[idx + 1] ?? "60") : 60;
      startEvolutionDaemon(config, db, { intervalMinutes, llm, autoPromote });
      return { command: "evolve", mode: "daemon", intervalMinutes };
    }
    if (llm) {
      return await runMultiAgentEvolution(config, db, { llm, autoPromote });
    }
    return await runEvolutionOnce(config, db, { llm, autoPromote });
  }
  if (cmd === "export") {
    const outIdx = rest.indexOf("--out");
    const outDir = outIdx >= 0 ? rest[outIdx + 1] : "./public-wiki";
    if (!outDir) throw new Error("Missing --out <dir>");
    return exportPublicWiki(config, db, outDir);
  }

  throw new Error(`Unknown command: ${cmd}`);
}

async function main(): Promise<void> {
  try {
    const result = await runCli(process.argv.slice(2));
    if (result && typeof result === "object" && "_rendered" in result) {
      return;
    }
    if (result && typeof result === "object" && "help" in result) {
      console.log((result as { help: string }).help);
    } else if (result !== undefined) {
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
