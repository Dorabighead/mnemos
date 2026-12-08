import fs from "node:fs";
import path from "node:path";
import {
  OllamaEmbeddingClient,
  StateDB,
  createLLMClient,
  exportPublicWiki,
  gcExpiredDrafts,
  hybridSearchCards,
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

async function main(): Promise<void> {
  const [, , cmd = "help", ...rest] = process.argv;
  if (cmd === "help" || cmd === "--help") {
    console.log(
      [
        "mnemos CLI (TypeScript Monorepo)",
        "Commands:",
        "  doctor                                    环境体检（本地盘 WAL / Git / Ollama）",
        "  scan                                      增量扫描 Vault & 草稿并刷新 _INDEX.md",
        "  recall <query>                            混合检索（FTS5 + Ollama RRF + MemRL）",
        "  drafts                                    查看暂存草稿与剩余 TTL",
        "  keep <cardId>                             按路由合入原 Vault 并 Git 提交",
        "  rate <cardId> <+1|-1>                     MemRL 打分（负分自动收割回归用例）",
        "  gc                                        清理过期草稿",
        "  evolve [--daemon] [--interval 60] [--auto-promote]  执行或定时守护自我进化",
        "  export --public --out <dir>               脱敏导出公开知识库与图谱 JSON",
      ].join("\n"),
    );
    return;
  }

  const config = loadConfig();

  if (cmd === "doctor") {
    const cloudRisk = isCloudSyncPath(config.state_dir);
    const db = cloudRisk ? null : new StateDB(config);
    const ollamaOk = await new OllamaEmbeddingClient().isAvailable();
    console.log(
      JSON.stringify(
        {
          vaultRootExists: fs.existsSync(path.resolve(config.vault.root)),
          vaultIsGit: fs.existsSync(path.join(path.resolve(config.vault.root), ".git")),
          stateDirLocalOk: !cloudRisk,
          sqliteJournalMode: db?.getJournalMode() ?? "blocked",
          fts5Available: db?.hasFts5 ?? false,
          ollamaAvailable: ollamaOk,
          evolutionExecutor: config.evolution_service.executor,
          model: config.evolution_service.model,
        },
        null,
        2,
      ),
    );
    return;
  }

  const db = new StateDB(config);

  if (cmd === "scan") {
    console.log(JSON.stringify(scanVaultAndDrafts(config, db), null, 2));
  } else if (cmd === "recall") {
    console.log(JSON.stringify(await hybridSearchCards(db, rest.join(" ")), null, 2));
  } else if (cmd === "drafts") {
    console.log(JSON.stringify(listDrafts(config), null, 2));
  } else if (cmd === "keep" && rest[0]) {
    console.log(JSON.stringify(promoteDraftToVault(config, db, rest[0]), null, 2));
  } else if (cmd === "rate" && rest[0] && rest[1]) {
    const reward = rest[1] === "+1" || rest[1] === "1" ? 1.0 : -1.0;
    console.log(
      JSON.stringify(recordCardFeedback(config, db, rest[0], reward, `cli:${rest[1]}`), null, 2),
    );
  } else if (cmd === "gc") {
    console.log(JSON.stringify({ removed: gcExpiredDrafts(config) }, null, 2));
  } else if (cmd === "evolve") {
    const llm = createLLMClient(config);
    const autoPromote = rest.includes("--auto-promote");
    if (rest.includes("--daemon")) {
      const idx = rest.indexOf("--interval");
      const intervalMinutes = idx >= 0 ? Number(rest[idx + 1] ?? "60") : 60;
      console.log(`mnemos evolution daemon started (every ${intervalMinutes} min, Ctrl+C to stop)`);
      startEvolutionDaemon(config, db, { intervalMinutes, llm, autoPromote });
      return;
    }
    if (llm) {
      console.log(
        JSON.stringify(await runMultiAgentEvolution(config, db, { llm, autoPromote }), null, 2),
      );
    } else {
      console.log(JSON.stringify(await runEvolutionOnce(config, db, { llm, autoPromote }), null, 2));
    }
  } else if (cmd === "export") {
    const outIdx = rest.indexOf("--out");
    const outDir = outIdx >= 0 ? rest[outIdx + 1] : "./public-wiki";
    if (!outDir) throw new Error("Missing --out <dir>");
    console.log(JSON.stringify(exportPublicWiki(config, db, outDir), null, 2));
  } else {
    console.error(`Unknown command: ${cmd}`);
    process.exit(1);
  }
}

void main();
