import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { CLOUD_SYNC_MARKERS, MnemosConfigSchema, type MnemosConfig } from "@mnemos/shared";

export function isCloudSyncPath(targetPath: string): boolean {
  const lowered = targetPath.toLowerCase();
  return CLOUD_SYNC_MARKERS.some((marker) => lowered.includes(marker));
}

export function ensureInside(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Sandbox violation: '${resolvedTarget}' escapes '${resolvedBase}'`);
  }
  return resolvedTarget;
}

export function resolveConfigPath(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  if (process.env.MNEMOS_CONFIG) return path.resolve(process.env.MNEMOS_CONFIG);
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, "config.yaml");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(process.cwd(), "config.yaml");
}

export function loadConfig(explicitPath?: string): MnemosConfig {
  const cfgPath = resolveConfigPath(explicitPath);
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Config file not found at '${cfgPath}'. Copy config.example.yaml to config.yaml.`);
  }
  const raw = YAML.parse(fs.readFileSync(cfgPath, "utf-8")) ?? {};
  return MnemosConfigSchema.parse(raw);
}

export function ensureLocalStateDir(config: MnemosConfig): {
  stateDir: string;
  draftsDir: string;
  dbPath: string;
  lockPath: string;
} {
  const stateDir = path.resolve(config.state_dir);
  const draftsDir = path.resolve(config.drafts_dir);
  if (isCloudSyncPath(stateDir)) {
    throw new Error(
      `state_dir '${stateDir}' is inside a cloud-sync folder. SQLite WAL must reside on a pure local disk.`,
    );
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });
  return {
    stateDir,
    draftsDir,
    dbPath: path.join(stateDir, "state.db"),
    lockPath: path.join(stateDir, "write.lock"),
  };
}
