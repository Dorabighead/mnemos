import { useEffect, useState } from "react";
import {
  CARD_TYPE_COLORS,
  EDGE_TYPE_META,
  type Card,
  type EdgeType,
  type GraphPayload,
} from "@mnemos/shared";
import { fetchCard, fetchGraph, rateCard, sendEdgeFeedback, triggerAIWeave } from "./api/client.js";

export function App() {
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [selected, setSelected] = useState<Card | null>(null);
  const [activeEdges, setActiveEdges] = useState<Set<EdgeType>>(
    () => new Set(Object.keys(EDGE_TYPE_META) as EdgeType[]),
  );
  const [status, setStatus] = useState<string>("就绪");

  async function reload() {
    try {
      setStatus("加载图谱中...");
      const data = await fetchGraph();
      setGraph(data);
      setStatus(`已加载 ${data.stats.nodeCount} 节点 / ${data.stats.edgeCount} 条关系边`);
    } catch (err) {
      setStatus(`后端未连接 (${String(err)}) — 请先启动 pnpm dev:api`);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  async function handleSelect(cardId: string) {
    const detail = await fetchCard(cardId);
    setSelected(detail);
  }

  async function handleWeave() {
    setStatus("AI 正在阅读卡片并织网...");
    try {
      const res = await triggerAIWeave(selected?.cardId);
      setStatus(`AI 织网完成：分析 ${res.wovenCards} 张卡，新增 ${res.addedEdges} 条语义边`);
      await reload();
    } catch (err) {
      setStatus(`AI 织网失败: ${String(err)}`);
    }
  }

  const visibleEdges = (graph?.edges ?? []).filter((e) => activeEdges.has(e.edgeType));

  return (
    <div style={{ display: "grid", gridTemplateColumns: "280px 1fr 360px", height: "100vh" }}>
      <aside style={{ background: "#111827", borderRight: "1px solid #273244", padding: 16, overflowY: "auto" }}>
        <h1 style={{ margin: "0 0 8px", fontSize: 18 }}>🧠 mnemos Graph</h1>
        <div style={{ fontSize: 12, color: "#9ca3af", marginBottom: 14 }}>{status}</div>

        <button
          onClick={() => void handleWeave()}
          style={{
            width: "100%",
            padding: "8px 12px",
            background: "#0284c7",
            color: "#fff",
            border: "none",
            borderRadius: 8,
            cursor: "pointer",
            marginBottom: 16,
          }}
        >
          ✨ AI 语义织网进化
        </button>

        <div style={{ fontSize: 11, color: "#9ca3af", marginBottom: 8 }}>关系边过滤 (6 类 AI 语义边)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {(Object.keys(EDGE_TYPE_META) as EdgeType[]).map((et) => {
            const meta = EDGE_TYPE_META[et];
            const on = activeEdges.has(et);
            return (
              <button
                key={et}
                onClick={() => {
                  const next = new Set(activeEdges);
                  if (on) next.delete(et);
                  else next.add(et);
                  setActiveEdges(next);
                }}
                style={{
                  fontSize: 11,
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: `1px solid ${meta.color}`,
                  background: on ? "#1f2937" : "transparent",
                  color: "#e5e7eb",
                  opacity: on ? 1 : 0.4,
                  cursor: "pointer",
                }}
              >
                {meta.label}
              </button>
            );
          })}
        </div>
      </aside>

      <main style={{ padding: 20, overflowY: "auto" }}>
        <h2 style={{ marginTop: 0, fontSize: 15, color: "#9ca3af" }}>
          知识节点与 AI 语义关联（共 {graph?.nodes.length ?? 0} 节点 / {visibleEdges.length} 条连线）
        </h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
          {(graph?.nodes ?? []).map((n) => (
            <div
              key={n.id}
              onClick={() => void handleSelect(n.id)}
              style={{
                background: "#111827",
                border: `1px solid ${selected?.cardId === n.id ? "#38bdf8" : "#273244"}`,
                borderLeft: `4px solid ${CARD_TYPE_COLORS[n.cardType]}`,
                borderRadius: 8,
                padding: 12,
                cursor: "pointer",
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>{n.title}</div>
              <div style={{ fontSize: 11, color: "#9ca3af" }}>
                {n.cardType} · Q={n.qValue.toFixed(2)} · 入度 {n.inDegree} / 出度 {n.outDegree}
              </div>
            </div>
          ))}
        </div>

        <h3 style={{ marginTop: 24, fontSize: 14, color: "#9ca3af" }}>语义关联连线（含 AI 推理理由）</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {visibleEdges.map((e) => (
            <div
              key={`${e.source}-${e.target}-${e.edgeType}`}
              style={{
                background: "#111827",
                border: "1px solid #273244",
                borderRadius: 8,
                padding: 10,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <span style={{ color: EDGE_TYPE_META[e.edgeType].color, fontWeight: 600 }}>
                  [{e.edgeType}]
                </span>{" "}
                <code>{e.source}</code> → <code>{e.target}</code>
                {e.reason && <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 4 }}>{e.reason}</div>}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => void sendEdgeFeedback(e.source, e.target, e.edgeType, 1).then(reload)}>
                  👍
                </button>
                <button onClick={() => void sendEdgeFeedback(e.source, e.target, e.edgeType, -1).then(reload)}>
                  👎
                </button>
              </div>
            </div>
          ))}
        </div>
      </main>

      <aside style={{ background: "#111827", borderLeft: "1px solid #273244", padding: 16, overflowY: "auto" }}>
        {selected ? (
          <>
            <h2 style={{ marginTop: 0, fontSize: 16 }}>{selected.title}</h2>
            <div style={{ fontSize: 12, color: "#9ca3af", marginBottom: 12 }}>
              {selected.cardType} · {selected.status} · Q={selected.qValue.toFixed(2)}
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button onClick={() => void rateCard(selected.cardId, 1).then(reload)}>👍 +1 管用</button>
              <button onClick={() => void rateCard(selected.cardId, -1).then(reload)}>👎 -1 纠偏</button>
            </div>
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6 }}>{selected.body}</pre>
          </>
        ) : (
          <div style={{ color: "#9ca3af", fontSize: 13 }}>点击任意知识节点查看原文与演进详情</div>
        )}
      </aside>
    </div>
  );
}
