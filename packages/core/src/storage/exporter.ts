import fs from "node:fs";
import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import { buildGraphPayload } from "../graph/query.js";
import type { StateDB } from "./db.js";
import { sanitizeText } from "./drafts.js";

/**
 * Export visibility=public vault cards (re-sanitized) + public graph.json + clean index.html.
 */
export function exportPublicWiki(
  config: MnemosConfig,
  db: StateDB,
  outDir: string,
): { outDir: string; exportedNotes: number; graphJson: string; indexHtml: string } {
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const publicCards = db
    .listCards({ sourceZone: "vault", includeSuperseded: false })
    .filter((c) => c.visibility === "public");

  const itemsHtml: string[] = [];
  for (const c of publicCards) {
    const { cleaned: cleanTitle } = sanitizeText(c.title);
    const { cleaned: cleanBody } = sanitizeText(c.body);
    const dest = path.join(absOut, "notes", c.relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, `# ${cleanTitle}\n\n${cleanBody}\n`, "utf-8");
    itemsHtml.push(
      `<li><a href="./notes/${c.relPath}">${cleanTitle}</a> <span>(${c.cardType})</span></li>`,
    );
  }

  const fullGraph = buildGraphPayload(config, db, {
    includeDrafts: false,
    includeSuperseded: false,
  });
  const pubIds = new Set(publicCards.map((c) => c.cardId));
  const pubGraph = {
    ...fullGraph,
    nodes: fullGraph.nodes
      .filter((n) => pubIds.has(n.id))
      .map((n) => ({ ...n, obsidianUri: null })),
    edges: fullGraph.edges.filter((e) => pubIds.has(e.source) && pubIds.has(e.target)),
  };

  const graphJson = path.join(absOut, "graph.json");
  fs.writeFileSync(graphJson, JSON.stringify(pubGraph, null, 2), "utf-8");

  const indexHtml = path.join(absOut, "index.html");
  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>mnemos Public Knowledge Base</title>
<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:48px auto;padding:0 20px;line-height:1.7;color:#18181b;background:#f6f5f1}a{color:#18181b;font-weight:500}span{color:#71717a;font-size:12px}</style>
</head><body><h1>mnemos Public Knowledge Base</h1><p>已导出 ${publicCards.length} 篇公开脱敏知识卡片。</p><ul>${itemsHtml.join("")}</ul></body></html>`;
  fs.writeFileSync(indexHtml, html, "utf-8");

  return { outDir: absOut, exportedNotes: publicCards.length, graphJson, indexHtml };
}
