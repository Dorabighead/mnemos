import { useEffect, useMemo, useState } from "react";
import {
  CARD_TYPE_LABELS,
  EDGE_TYPE_META,
  type Card,
  type EdgeType,
  type GraphPayload,
} from "@mnemos/shared";
import {
  discardDraftApi,
  fetchCard,
  fetchGraph,
  fetchShortestPath,
  keepDraft,
  rateCard,
  sendEdgeFeedback,
} from "./api/client.js";
import { EvolutionTraceModal } from "./components/EvolutionTraceModal.js";
import { GraphCanvas } from "./components/GraphCanvas.js";
import { KnowledgeTree } from "./components/KnowledgeTree.js";
import { PersonalDistillPanel } from "./components/PersonalDistillPanel.js";
import "./styles.css";

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem("mnemos-theme") === "light" ? "light" : "dark",
  );
  const [leftOpen, setLeftOpen] = useState<boolean>(true);
  const [traceOpen, setTraceOpen] = useState<boolean>(false);
  const [showIsolated, setShowIsolated] = useState<boolean>(false);
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [selected, setSelected] = useState<Card | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [pathStartId, setPathStartId] = useState<string | null>(null);
  const [highlightPath, setHighlightPath] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [asOfIndex, setAsOfIndex] = useState<number>(-1);
  const [activeEdges, setActiveEdges] = useState<Set<EdgeType>>(
    () => new Set(Object.keys(EDGE_TYPE_META) as EdgeType[]),
  );
  const [status, setStatus] = useState<string>("加载中");

  async function reload(centerId?: string | null, asOf?: string) {
    try {
      const params = new URLSearchParams({ includeDrafts: "1", includeSuperseded: "1" });
      if (centerId) {
        params.set("centerId", centerId);
        params.set("depth", "2");
      }
      if (asOf) params.set("asOf", asOf);
      const data =
        centerId || asOf
          ? ((await (await fetch(`/api/graph?${params.toString()}`)).json()) as GraphPayload)
          : await fetchGraph();
      setGraph(data);
      const validIds = new Set(data.nodes.map((n) => n.id));
      setSelected((prev) => (prev && validIds.has(prev.cardId) ? prev : null));
      setFocusId((prev) => (prev && validIds.has(prev) ? prev : null));
      setPathStartId((prev) => (prev && validIds.has(prev) ? prev : null));
      setHighlightPath((prev) => (prev.length > 0 && prev.every((id) => validIds.has(id)) ? prev : []));
      if (asOfIndex === -1 && data.timeline.length > 0) {
        setAsOfIndex(data.timeline.length);
      }
      setStatus(`${data.stats.nodeCount} 节点 · ${data.stats.edgeCount} 关联`);
    } catch (err) {
      setStatus(`离线 (${String(err)})`);
    }
  }

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("mnemos-theme", theme);
  }, [theme]);

  useEffect(() => {
    const timeline = graph?.timeline ?? [];
    const asOf = asOfIndex >= 0 && asOfIndex < timeline.length ? timeline[asOfIndex] : undefined;
    void reload(focusId, asOf);
  }, [focusId, asOfIndex]);

  // Subscribe to backend SSE for live graph updates when Vault files change
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("graph_updated", () => {
      void reload(focusId);
    });
    return () => es.close();
  }, [focusId]);

  const titleById = useMemo(
    () => new Map((graph?.nodes ?? []).map((n) => [n.id, n.title])),
    [graph],
  );

  async function handleSelect(cardId: string) {
    const detail = await fetchCard(cardId);
    setSelected(detail);
  }

  const visibleEdges = useMemo(
    () => (graph?.edges ?? []).filter((e) => activeEdges.has(e.edgeType)),
    [graph, activeEdges],
  );
  const canvasNodes = useMemo(() => {
    const all = graph?.nodes ?? [];
    if (showIsolated || all.length <= 50) return all;
    const connected = new Set<string>();
    for (const e of visibleEdges) {
      connected.add(e.source);
      connected.add(e.target);
    }
    return all.filter((n) => connected.has(n.id));
  }, [graph, visibleEdges, showIsolated]);
  const timeline = graph?.timeline ?? [];
  const timelineLabel =
    asOfIndex >= 0 && asOfIndex < timeline.length ? timeline[asOfIndex] : "最新";

  return (
    <div className="app-shell">
      <header className="top-nav">
        <div className="nav-left">
          <button
            className="btn-subtle"
            onClick={() => setLeftOpen((v) => !v)}
            title={leftOpen ? "收缩左侧栏" : "展开左侧栏"}
          >
            {leftOpen ? "收起侧栏" : "展开侧栏"}
          </button>
          <span className="wordmark">mnemos</span>
          <span className="nav-divider" />
          <span className="nav-meta">{status}</span>
          {focusId && (
            <button className="btn-subtle" onClick={() => setFocusId(null)}>
              退出聚焦
            </button>
          )}
          {(pathStartId || highlightPath.length > 0) && (
            <button
              className="btn-subtle"
              onClick={() => {
                setPathStartId(null);
                setHighlightPath([]);
              }}
            >
              清除寻路 {highlightPath.length > 1 ? `(${highlightPath.length} 步)` : ""}
            </button>
          )}
        </div>
        <div className="nav-right">
          <input
            className="search-box"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索节点或标签..."
          />
          <button className="btn-subtle" onClick={() => setTraceOpen(true)}>
            进化追踪
          </button>
          <button
            className="btn-subtle"
            onClick={() => setShowIsolated((v) => !v)}
          >
            {showIsolated ? "仅看已关联" : "显示孤立点"}
          </button>
          <button
            className="btn-subtle"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? "白天模式" : "夜间模式"}
          </button>
        </div>
      </header>

      <div
        className={`workspace ${leftOpen ? "" : "no-left"} ${selected ? "" : "no-inspector"}`}
      >
        {leftOpen && (
          <aside className="left-rail">
            <div className="rail-section">
              <div className="section-label">
                <span>关系过滤</span>
                <span>{visibleEdges.length} 条</span>
              </div>
              <div className="filter-list">
                {(Object.keys(EDGE_TYPE_META) as EdgeType[]).map((et) => {
                  const meta = EDGE_TYPE_META[et];
                  const on = activeEdges.has(et);
                  return (
                    <button
                      key={et}
                      className={`filter-btn ${on ? "" : "off"}`}
                      onClick={() => {
                        const next = new Set(activeEdges);
                        if (on) next.delete(et);
                        else next.add(et);
                        setActiveEdges(next);
                      }}
                    >
                      <span className="type-dot" style={{ background: meta.color }} />
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rail-section grow">
              <div className="section-label">
                <span>知识目录</span>
                <span>{graph?.nodes.length ?? 0}</span>
              </div>
              <KnowledgeTree
                nodes={graph?.nodes ?? []}
                selectedId={selected?.cardId ?? null}
                onSelectNode={(id) => void handleSelect(id)}
              />
            </div>

            <div className="rail-footer">
              <PersonalDistillPanel />
            </div>
          </aside>
        )}

        <main className="canvas-pane">
          <GraphCanvas
            nodes={canvasNodes}
            edges={visibleEdges}
            theme={theme}
            selectedId={selected?.cardId ?? null}
            highlightPath={highlightPath}
            searchQuery={searchQuery}
            onSelectNode={(id) => void handleSelect(id)}
            onFocusNode={(id) => setFocusId(id)}
          />
          {timeline.length > 0 && (
            <div className="timeline-strip">
              <span>演化时间轴</span>
              <input
                type="range"
                min={0}
                max={timeline.length}
                value={asOfIndex < 0 ? timeline.length : asOfIndex}
                onChange={(e) => setAsOfIndex(Number(e.target.value))}
              />
              <span style={{ color: "var(--text)", fontFamily: "ui-monospace, monospace" }}>{timelineLabel}</span>
            </div>
          )}
        </main>

        {selected && (
          <aside className="right-inspector">
            <div className="ins-block">
              <div className="ins-head">
                <h2 className="ins-title">{selected.title}</h2>
                <button className="btn-subtle" onClick={() => setSelected(null)}>
                  关闭
                </button>
              </div>
              <div className="ins-meta">
                <span>{CARD_TYPE_LABELS[selected.cardType]}</span>
                <span>效用 {selected.qValue >= 0 ? "+" : ""}{selected.qValue.toFixed(2)}</span>
                <span>{selected.status === "active" ? "有效" : selected.status === "superseded" ? "已替代" : "草稿"}</span>
              </div>
              <div className="ins-actions">
                {selected.sourceZone === "draft" ? (
                  <>
                    <button
                      className="btn-solid"
                      onClick={() =>
                        void keepDraft(selected.cardId).then(() => {
                          setSelected(null);
                          return reload(focusId);
                        })
                      }
                    >
                      合入原库
                    </button>
                    <button
                      className="btn-subtle"
                      onClick={() =>
                        void discardDraftApi(selected.cardId).then(() => {
                          setSelected(null);
                          return reload(focusId);
                        })
                      }
                    >
                      丢弃草稿
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="btn-subtle"
                      onClick={() =>
                        void rateCard(selected.cardId, 1)
                          .then(() => handleSelect(selected.cardId))
                          .then(() => reload(focusId))
                      }
                    >
                      赞同 +1
                    </button>
                    <button
                      className="btn-subtle"
                      onClick={() =>
                        void rateCard(selected.cardId, -1)
                          .then(() => handleSelect(selected.cardId))
                          .then(() => reload(focusId))
                      }
                    >
                      纠偏 -1
                    </button>
                  </>
                )}
                <button className="btn-subtle" onClick={() => setFocusId(selected.cardId)}>
                  聚焦 2 跳
                </button>
              </div>
              <div style={{ marginTop: 6 }}>
                {!pathStartId || pathStartId === selected.cardId ? (
                  <button
                    className="btn-subtle"
                    style={{ width: "100%" }}
                    onClick={() => {
                      setPathStartId(selected.cardId);
                      setHighlightPath([]);
                    }}
                  >
                    {pathStartId === selected.cardId ? "已设为寻路起点（请点终点）" : "设为寻路起点 (A → B)"}
                  </button>
                ) : (
                  <button
                    className="btn-solid"
                    style={{ width: "100%" }}
                    onClick={() =>
                      void fetchShortestPath(pathStartId, selected.cardId).then((p) => {
                        setHighlightPath(p);
                        if (p.length === 0) setStatus("两节点间暂无连通路径");
                      })
                    }
                  >
                    高亮至此节点的最短路径
                  </button>
                )}
              </div>
            </div>

            <div className="ins-block">
              <div className="section-label">正文内容</div>
              <div className="ins-prose">{selected.body}</div>
            </div>

            <div className="ins-block">
              <div className="section-label">关联关系</div>
              {visibleEdges
                .filter((e) => e.source === selected.cardId || e.target === selected.cardId)
                .map((e) => {
                  const otherId = e.source === selected.cardId ? e.target : e.source;
                  const otherTitle = titleById.get(otherId) ?? otherId;
                  return (
                    <div key={`${e.source}-${e.target}-${e.edgeType}`} className="edge-row">
                      <div className="edge-head">
                        <span style={{ color: EDGE_TYPE_META[e.edgeType].color, fontWeight: 500 }}>
                          {EDGE_TYPE_META[e.edgeType].label}
                        </span>
                        <span className="edge-link" onClick={() => void handleSelect(otherId)}>
                          {otherTitle}
                        </span>
                      </div>
                      {e.reason && <div className="edge-reason">{e.reason}</div>}
                      <div className="edge-ops">
                        <button
                          className="btn-subtle"
                          onClick={() =>
                            void sendEdgeFeedback(e.source, e.target, e.edgeType, 1).then(() => reload(focusId))
                          }
                        >
                          准确
                        </button>
                        <button
                          className="btn-subtle"
                          onClick={() =>
                            void sendEdgeFeedback(e.source, e.target, e.edgeType, -1).then(() => reload(focusId))
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </aside>
        )}
      </div>
      <EvolutionTraceModal
        open={traceOpen}
        onClose={() => setTraceOpen(false)}
        onEvolutionFinished={() => void reload(focusId)}
      />
    </div>
  );
}
