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
  pitfall: "#e5484d",
  architecture: "#3b82f6",
  workflow: "#30a46c",
  preference: "#8e4ec6",
  note: "#71717a",
};

const FOLDER_PALETTE = [
  "#3b82f6", // blue
  "#30a46c", // emerald
  "#f97316", // orange
  "#8e4ec6", // purple
  "#06b6d4", // cyan
  "#e5484d", // rose
  "#eab308", // amber
  "#ec4899", // pink
  "#14b8a6", // teal
  "#6366f1", // indigo
  "#84cc16", // lime
  "#f43f5e", // crimson
] as const;

/** DRY single source for deterministic node coloring: explicit cardType color, or fixed 12-color palette by top-level folder/path. */
export function getNodeColor(cardType: (typeof CARD_TYPES)[number], relPath: string): string {
  if (cardType !== "note") return CARD_TYPE_COLORS[cardType];
  const parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
  const key = parts.length > 1 ? parts[0]! : (parts[0] ?? "default");
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return FOLDER_PALETTE[hash % FOLDER_PALETTE.length] ?? FOLDER_PALETTE[0];
}

export const CARD_TYPE_LABELS: Record<(typeof CARD_TYPES)[number], string> = {
  pitfall: "踩坑",
  architecture: "架构",
  workflow: "工作流",
  preference: "偏好",
  note: "笔记",
};

export const EDGE_TYPE_META: Record<
  (typeof EDGE_TYPES)[number],
  { color: string; label: string; dashed?: boolean; width?: number }
> = {
  wikilink: { color: "#64748b", label: "引用", width: 1.4 },
  derived_from: { color: "#c084fc", label: "溯源", dashed: true, width: 1.5 },
  solves: { color: "#10b981", label: "解决", width: 2.0 },
  causes: { color: "#ef4444", label: "导致", width: 2.0 },
  depends_on: { color: "#3b82f6", label: "依赖", width: 1.8 },
  extends: { color: "#06b6d4", label: "延伸", width: 1.6 },
  contradicts: { color: "#eab308", label: "冲突", dashed: true, width: 2.4 },
  supersedes: { color: "#f97316", label: "替代", width: 2.6 },
};

export const CRITIC_MIN_SCORE = 0.7;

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
