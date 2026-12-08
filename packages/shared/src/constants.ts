export const CARD_TYPES = [
  "pitfall",
  "architecture",
  "workflow",
  "preference",
  "note",
] as const;

export const ADMISSIBLE_CARD_TYPES = [
  "pitfall",
  "architecture",
  "workflow",
  "preference",
] as const;

export const EDGE_TYPES = [
  "wikilink",
  "derived_from",
  "solves",
  "causes",
  "depends_on",
  "extends",
  "contradicts",
  "supersedes",
] as const;

export const AI_SEMANTIC_EDGE_TYPES = [
  "solves",
  "causes",
  "depends_on",
  "extends",
  "contradicts",
  "supersedes",
] as const;

export const CARD_TYPE_COLORS: Record<(typeof CARD_TYPES)[number], string> = {
  pitfall: "#ef4444",
  architecture: "#3b82f6",
  workflow: "#10b981",
  preference: "#a855f7",
  note: "#64748b",
};

export const EDGE_TYPE_META: Record<
  (typeof EDGE_TYPES)[number],
  { color: string; label: string; dashed?: boolean; width?: number }
> = {
  wikilink: { color: "#64748b", label: "引用 (wikilink)", width: 1.4 },
  derived_from: { color: "#c084fc", label: "溯源 (derived_from)", dashed: true, width: 1.5 },
  solves: { color: "#10b981", label: "解决 (solves)", width: 2.0 },
  causes: { color: "#ef4444", label: "导致 (causes)", width: 2.0 },
  depends_on: { color: "#3b82f6", label: "依赖 (depends_on)", width: 1.8 },
  extends: { color: "#06b6d4", label: "延伸 (extends)", width: 1.6 },
  contradicts: { color: "#eab308", label: "冲突 (contradicts)", dashed: true, width: 2.4 },
  supersedes: { color: "#f97316", label: "替代 (supersedes)", width: 2.6 },
};

export const CLOUD_SYNC_MARKERS = [
  "onedrive",
  "icloud",
  "dropbox",
  "google drive",
  "googledrive",
  "nutstore",
  "坚果云",
  "baidunetdisk",
  "百度网盘",
] as const;
