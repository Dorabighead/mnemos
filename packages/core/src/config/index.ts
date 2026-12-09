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

/**
 * Lightweight zero-dependency .env loader (never overwrites existing process.env keys).
 * Supports comments (#), optional `export ` prefix, and single/double-quoted values.
 */
export function loadDotEnv(dir: string): string[] {
  const envPath = path.join(path.resolve(dir), ".env");
  if (!fs.existsSync(envPath)) return [];
  const raw = fs.readFileSync(envPath, "utf-8").replace(/^\uFEFF/, "");
  const loaded: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cleaned = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = cleaned.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
      loaded.push(key);
    }
  }
  return loaded;
}

export function loadConfig(explicitPath?: string): MnemosConfig {
  const cfgPath = resolveConfigPath(explicitPath);
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Config file not found at '${cfgPath}'. Copy config.example.yaml to config.yaml.`);
  }
  loadDotEnv(path.dirname(cfgPath));
  const raw = YAML.parse(fs.readFileSync(cfgPath, "utf-8")) ?? {};
  const parsed = MnemosConfigSchema.parse(raw);

  const envBaseUrl = process.env.MNEMOS_LLM_BASE_URL?.trim();
  const envModel = process.env.MNEMOS_LLM_MODEL?.trim();
  if (envBaseUrl) parsed.evolution_service.base_url = envBaseUrl;
  if (envModel) parsed.evolution_service.model = envModel;

  return parsed;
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
