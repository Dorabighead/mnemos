import { useEffect, useRef, useState } from "react";
import Graph from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";
import Sigma from "sigma";
import { EDGE_TYPE_META, getNodeColor, type GraphNode, type SemanticEdge } from "@mnemos/shared";

const MUTED_NODE_COLOR: Record<GraphNode["cardType"], string> = {
  pitfall: "#e5484d",
  architecture: "#3b82f6",
  workflow: "#30a46c",
  preference: "#8e4ec6",
  note: "#71717a",
};

interface GraphCanvasProps {
  nodes: GraphNode[];
  edges: SemanticEdge[];
  theme: "dark" | "light";
  selectedId: string | null;
  highlightPath: string[];
  searchQuery: string;
  onSelectNode: (id: string) => void;
  onFocusNode: (id: string) => void;
}

export function GraphCanvas({
  nodes,
  edges,
  theme,
  selectedId,
  highlightPath,
  searchQuery,
  onSelectNode,
  onFocusNode,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma | null>(null);
  const graphRef = useRef<Graph | null>(null);
  const edgeMapRef = useRef<Map<string, SemanticEdge>>(new Map());
  const stateRef = useRef({ theme, selectedId, highlightPath, searchQuery, onSelectNode, onFocusNode });
  stateRef.current = { theme, selectedId, highlightPath, searchQuery, onSelectNode, onFocusNode };

  const [hoverEdge, setHoverEdge] = useState<{
    key: string;
    edge: SemanticEdge;
    srcTitle: string;
    dstTitle: string;
    x: number;
    y: number;
  } | null>(null);
  const hoveredEdgeKeyRef = useRef<string | null>(null);
  hoveredEdgeKeyRef.current = hoverEdge?.key ?? null;
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const hoveredNodeRef = useRef<string | null>(null);
  hoveredNodeRef.current = hoveredNode;

  // Build Graphology graph + Barnes-Hut O(N log N) ForceAtlas2 layout + WebGL Sigma instance
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const graph = new Graph({ multi: true, type: "directed" });
    const goldenAngle = 2.39996323;
    const spread = nodes.length > 200 ? 12 : 18;

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const angle = i * goldenAngle;
      const dist = Math.sqrt(i + 1) * spread;
      const deg = n.inDegree + n.outDegree;
      graph.addNode(n.id, {
        label: n.title.length > 26 ? `${n.title.slice(0, 25)}…` : n.title,
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        size: Math.max(3.5, Math.min(11, 4 + Math.sqrt(deg) * 1.6 + Math.max(0, n.qValue) * 2)),
        color: getNodeColor(n.cardType, n.relPath),
        cardType: n.cardType,
        tagsText: n.tags.join(" ").toLowerCase(),
        titleLow: n.title.toLowerCase(),
        superseded: n.status === "superseded",
      });
    }

    const eMap = new Map<string, SemanticEdge>();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (!graph.hasNode(e.source) || !graph.hasNode(e.target)) continue;
      const key = `${e.source}|${e.target}|${e.edgeType}|${i}`;
      const meta = EDGE_TYPE_META[e.edgeType];
      graph.addEdgeWithKey(key, e.source, e.target, {
        color: meta.color,
        size: e.edgeType === "supersedes" ? 2.4 : 1.6,
        edgeType: e.edgeType,
      });
      eMap.set(key, e);
    }
    edgeMapRef.current = eMap;

    // Barnes-Hut Quadtree O(N log N) ForceAtlas2 layout
    if (graph.order > 1 && graph.size > 0) {
      forceAtlas2.assign(graph, {
        iterations: graph.order > 400 ? 35 : 70,
        settings: {
          barnesHutOptimize: true,
          barnesHutTheta: 0.65,
          gravity: 1.0,
          scalingRatio: graph.order > 400 ? 10 : 6,
          slowDown: 2,
          adjustSizes: false,
        },
      });
    }

    graphRef.current = graph;

    const renderer = new Sigma(graph, container, {
      renderEdgeLabels: false,
      enableEdgeEvents: true,
      labelFont: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, sans-serif",
      labelSize: 12,
      labelWeight: "500",
      labelDensity: 0.07,
      labelGridCellSize: 100,
      labelRenderedSizeThreshold: 6,
      defaultEdgeType: "arrow",
      zIndex: true,
      labelColor: { color: stateRef.current.theme === "light" ? "#18181b" : "#e4e4e7" },
      nodeReducer: (node, data) => {
        const { theme: curTheme, selectedId: sel, highlightPath: hp, searchQuery: sq } = stateRef.current;
        const hov = hoveredNodeRef.current;
        const focus = hov || sel;
        const q = sq.trim().toLowerCase();
        const isLight = curTheme === "light";
        const dimColor = isLight ? "#e4e4e7" : "#222226";
        const raw = data as Record<string, unknown>;

        const res = { ...data };
        if (hp.length > 1) {
          if (hp.includes(node)) {
            res.color = "#eab308";
            res.highlighted = true;
            res.zIndex = 4;
            return res;
          }
          res.color = dimColor;
          res.label = "";
          res.zIndex = 0;
          return res;
        }
        if (q) {
          const hit =
            String(raw.titleLow ?? "").includes(q) || String(raw.tagsText ?? "").includes(q);
          if (!hit) {
            res.color = dimColor;
            res.label = "";
            res.zIndex = 0;
            return res;
          }
          res.highlighted = true;
          res.zIndex = 2;
        }
        if (focus) {
          const isFocus = node === focus;
          const isNeighbor = !isFocus && graph.areNeighbors(focus, node);
          if (isFocus) {
            res.highlighted = true;
            res.zIndex = 3;
          } else if (isNeighbor) {
            res.zIndex = 2;
          } else {
            res.color = dimColor;
            res.label = "";
            res.zIndex = 0;
          }
        }
        return res;
      },
      edgeReducer: (edge, data) => {
        const { theme: curTheme, selectedId: sel, highlightPath: hp } = stateRef.current;
        const hov = hoveredNodeRef.current;
        const hovEdge = hoveredEdgeKeyRef.current;
        const focus = hov || sel;
        const isLight = curTheme === "light";
        const res = { ...data };
        if (hp.length > 1) {
          const [s, t] = graph.extremities(edge);
          const idxS = hp.indexOf(s);
          const idxT = hp.indexOf(t);
          if (idxS !== -1 && idxT !== -1 && Math.abs(idxS - idxT) === 1) {
            res.color = "#eab308";
            res.size = 3.0;
            res.zIndex = 4;
            return res;
          }
          res.hidden = true;
          return res;
        }
        if (hovEdge && edge === hovEdge) {
          res.size = 3.2;
          res.zIndex = 4;
          return res;
        }
        if (focus) {
          const [s, t] = graph.extremities(edge);
          if (s !== focus && t !== focus) {
            res.hidden = true;
          } else {
            res.size = 2.0;
            res.zIndex = 2;
          }
        } else {
          res.color = isLight ? "#c4c4cc" : "#34343c";
        }
        return res;
      },
    });

    renderer.on("clickNode", ({ node }) => {
      stateRef.current.onSelectNode(node);
    });
    renderer.on("doubleClickNode", ({ node, event }) => {
      event.preventSigmaDefault();
      stateRef.current.onFocusNode(node);
    });
    renderer.on("enterNode", ({ node }) => {
      setHoveredNode(node);
      container.style.cursor = "pointer";
    });
    renderer.on("leaveNode", () => {
      setHoveredNode(null);
      container.style.cursor = "grab";
    });
    renderer.on("enterEdge", ({ edge, event }) => {
      const sem = edgeMapRef.current.get(edge);
      if (sem) {
        container.style.cursor = "pointer";
        const rect = container.getBoundingClientRect();
        const srcTitle = String(graph.getNodeAttribute(sem.source, "label") ?? sem.source);
        const dstTitle = String(graph.getNodeAttribute(sem.target, "label") ?? sem.target);
        setHoverEdge({
          key: edge,
          edge: sem,
          srcTitle,
          dstTitle,
          x: rect.left + event.x + 14,
          y: rect.top + event.y + 14,
        });
      }
    });
    renderer.on("leaveEdge", () => {
      container.style.cursor = "grab";
      setHoverEdge(null);
    });
    renderer.on("clickEdge", ({ edge }) => {
      const sem = edgeMapRef.current.get(edge);
      if (sem) stateRef.current.onSelectNode(sem.source);
    });

    sigmaRef.current = renderer;

    return () => {
      renderer.kill();
      sigmaRef.current = null;
      graphRef.current = null;
    };
  }, [nodes, edges]);

  // Fast GPU-only refresh on theme / selection / hover / path / search change (zero layout recomputation!)
  useEffect(() => {
    const renderer = sigmaRef.current;
    if (!renderer) return;
    renderer.setSetting("labelColor", { color: theme === "light" ? "#18181b" : "#e4e4e7" });
    renderer.refresh();
  }, [theme, selectedId, hoveredNode, hoverEdge?.key, highlightPath, searchQuery]);

  return (
    <>
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%", position: "relative", cursor: "grab" }}
      />
      {hoverEdge && (
        <div className="canvas-tooltip" style={{ left: hoverEdge.x, top: hoverEdge.y }}>
          <div style={{ fontWeight: 600, color: EDGE_TYPE_META[hoverEdge.edge.edgeType].color }}>
            {EDGE_TYPE_META[hoverEdge.edge.edgeType].label} ·{" "}
            {Math.round(hoverEdge.edge.confidence * 100)}%
          </div>
          <div style={{ marginTop: 4, fontSize: 12, fontWeight: 500 }}>
            {hoverEdge.srcTitle} → {hoverEdge.dstTitle}
          </div>
          <div style={{ marginTop: 4, fontSize: 11, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {hoverEdge.edge.reason || "关联依赖"}
          </div>
        </div>
      )}
    </>
  );
}
