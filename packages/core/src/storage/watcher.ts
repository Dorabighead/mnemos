import fs from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import type { MnemosConfig } from "@mnemos/shared";
import type { StateDB } from "./db.js";
import { scanVaultAndDrafts } from "./vault.js";

/**
 * Real-time Vault & Drafts file watcher using chokidar with 400ms debounce.
 * Automatically re-indexes SQLite WAL & emits onUpdated for SSE live frontend refresh.
 */
export function startVaultWatcher(
  config: MnemosConfig,
  db: StateDB,
  onUpdated?: (stats: ReturnType<typeof scanVaultAndDrafts>) => void,
): { close: () => Promise<void> } {
  const vaultRoot = path.resolve(config.vault.root);
  const watchPaths = [
    ...config.vault.allowlist.map((d) => path.join(vaultRoot, d)),
    path.resolve(config.drafts_dir),
  ];

  let timer: NodeJS.Timeout | null = null;
  const triggerRescan = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const stats = scanVaultAndDrafts(config, db);
        onUpdated?.(stats);
      } catch (err) {
        console.error("[mnemos-watcher] incremental rescan failed:", err);
      }
    }, 400);
  };

  const watcher: FSWatcher = chokidar.watch(watchPaths, {
    ignoreInitial: true,
    ignored: (fp) => fp.includes(".git") || fp.endsWith(config.vault.auto_moc_file),
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
  });

  watcher.on("add", (fp) => {
    if (fp.endsWith(".md")) triggerRescan();
  });
  watcher.on("change", (fp) => {
    if (fp.endsWith(".md")) triggerRescan();
  });
  watcher.on("unlink", (fp) => {
    if (fp.endsWith(".md")) triggerRescan();
  });

  return {
    close: async () => {
      if (timer) clearTimeout(timer);
      await watcher.close();
    },
  };
}

/**
 * Watch `.mnemos-state/traces/` so external CLI runs (`mnemos ingest` / `mnemos evolve`)
 * trigger live SSE `trace_updated` events in the Web EvolutionTraceModal.
 */
export function startTraceWatcher(
  stateDir: string,
  onUpdated: (runId: string) => void,
): { close: () => Promise<void> } {
  const traceDir = path.join(path.resolve(stateDir), "traces");
  fs.mkdirSync(traceDir, { recursive: true });

  let timer: NodeJS.Timeout | null = null;
  let lastRunId = "";
  const emit = (fp: string) => {
    if (!fp.endsWith(".jsonl")) return;
    lastRunId = path.basename(fp, ".jsonl");
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastRunId) onUpdated(lastRunId);
    }, 300);
  };

  const watcher: FSWatcher = chokidar.watch(traceDir, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
  });
  watcher.on("add", emit);
  watcher.on("change", emit);

  return {
    close: async () => {
      if (timer) clearTimeout(timer);
      await watcher.close();
    },
  };
}
