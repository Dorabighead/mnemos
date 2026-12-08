import fs from "node:fs";
import path from "node:path";
import type { MnemosConfig } from "@mnemos/shared";
import { buildGraphPayload } from "./query.js";
import type { StateDB } from "../storage/db.js";
import { sanitizeText } from "../storage/drafts.js";

function escapeInlineJson(obj: unknown): string {
  return JSON.stringify(obj).replace(/<\//g, "<\\/");
}

/**
 * Export a standalone single-file offline HTML knowledge graph.
 * Strictly filters to `visibility === "public"` vault cards and re-sanitizes all text.
 */
export function exportGraphHtml(
  config: MnemosConfig,
  db: StateDB,
  outFile: string,
): { outFile: string; nodeCount: number; edgeCount: number } {
  const absOut = path.resolve(outFile);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const publicCards = db
    .listCards({ sourceZone: "vault", includeSuperseded: false })
    .filter((c) => c.visibility === "public");
  const pubIds = new Set(publicCards.map((c) => c.cardId));
  const bodyById = new Map(
    publicCards.map((c) => [c.cardId, sanitizeText(c.body).cleaned.slice(0, 1200)]),
  );

  const fullGraph = buildGraphPayload(config, db, {
    includeDrafts: false,
    includeSuperseded: false,
  });

  const nodes = fullGraph.nodes
    .filter((n) => pubIds.has(n.id))
    .map((n) => ({
      id: n.id,
      title: sanitizeText(n.title).cleaned,
      cardType: n.cardType,
      tags: n.tags,
      qValue: n.qValue,
      snippet: bodyById.get(n.id) ?? "",
    }));

  const edges = fullGraph.edges
    .filter((e) => pubIds.has(e.source) && pubIds.has(e.target))
    .map((e) => ({
      source: e.source,
      target: e.target,
      edgeType: e.edgeType,
      reason: sanitizeText(e.reason).cleaned,
    }));

  const payload = { nodes, edges };
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>mnemos Offline Knowledge Graph</title>
<style>
  body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#f7f7f5;color:#18181b;display:grid;grid-template-columns:300px 1fr;height:100vh}
  aside{border-right:1px solid #e4e4e7;padding:16px;overflow:auto;background:#fff}
  main{padding:20px;overflow:auto}
  input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #d4d4d8;border-radius:6px;margin-bottom:12px}
  .item{padding:8px;border:1px solid #e4e4e7;border-radius:6px;margin-bottom:8px;cursor:pointer}
  .item:hover{background:#f4f4f5}
  .meta{font-size:12px;color:#71717a}
  pre{white-space:pre-wrap;background:#fff;border:1px solid #e4e4e7;padding:14px;border-radius:6px}
</style>
</head>
<body>
<aside>
  <h3 style="margin:0 0 8px">mnemos 公开图谱</h3>
  <div class="meta" style="margin-bottom:12px">${nodes.length} 节点 · ${edges.length} 关联</div>
  <input id="q" placeholder="搜索公开节点..." />
  <div id="list"></div>
</aside>
<main id="detail"><p class="meta">选择左侧节点查看详情与关联关系。</p></main>
<script id="mnemos-graph-data" type="application/json">${escapeInlineJson(payload)}</script>
<script>
const data = JSON.parse(document.getElementById("mnemos-graph-data").textContent || "{}");
const listEl = document.getElementById("list");
const detailEl = document.getElementById("detail");
const qEl = document.getElementById("q");
const byId = new Map((data.nodes || []).map((n) => [n.id, n]));
function renderList(filter) {
  const f = (filter || "").toLowerCase();
  listEl.innerHTML = "";
  for (const n of data.nodes || []) {
    if (f && !n.title.toLowerCase().includes(f) && !(n.tags || []).join(" ").toLowerCase().includes(f)) continue;
    const d = document.createElement("div");
    d.className = "item";
    d.innerHTML = "<div><strong>" + n.title + "</strong></div><div class='meta'>" + n.cardType + " · Q=" + n.qValue.toFixed(2) + "</div>";
    d.onclick = () => showDetail(n);
    listEl.appendChild(d);
  }
}
function showDetail(n) {
  const rels = (data.edges || []).filter((e) => e.source === n.id || e.target === n.id);
  const relHtml = rels.map((e) => {
    const other = byId.get(e.source === n.id ? e.target : e.source);
    return "<li><code>" + e.edgeType + "</code> " + (other ? other.title : e.target) + (e.reason ? " — " + e.reason : "") + "</li>";
  }).join("");
  detailEl.innerHTML = "<h2>" + n.title + "</h2><p class='meta'>" + n.cardType + " · " + (n.tags || []).join(", ") + "</p><pre>" + (n.snippet || "") + "</pre><h4>关联 (" + rels.length + ")</h4><ul>" + relHtml + "</ul>";
}
qEl.addEventListener("input", () => renderList(qEl.value));
renderList("");
</script>
</body>
</html>`;

  fs.writeFileSync(absOut, html, "utf-8");
  return { outFile: absOut, nodeCount: nodes.length, edgeCount: edges.length };
}
