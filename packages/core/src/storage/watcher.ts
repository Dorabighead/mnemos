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
