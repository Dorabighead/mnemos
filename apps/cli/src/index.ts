import fs from "node:fs";
import path from "node:path";
import { StateDB, isCloudSyncPath, loadConfig } from "@mnemos/core";

const cmd = process.argv[2] ?? "help";

if (cmd === "doctor") {
  const config = loadConfig();
  const cloudRisk = isCloudSyncPath(config.state_dir);
  const db = cloudRisk ? null : new StateDB(config);
  console.log(
    JSON.stringify(
      {
        vaultRootExists: fs.existsSync(path.resolve(config.vault.root)),
        stateDirLocalOk: !cloudRisk,
        sqliteJournalMode: db?.getJournalMode() ?? "blocked",
        evolutionExecutor: config.evolution_service.executor,
        model: config.evolution_service.model,
      },
      null,
      2,
    ),
  );
} else {
  console.log("mnemos CLI (TS Monorepo) — commands: doctor | use `pnpm dev:api` & `pnpm dev:web`");
}
