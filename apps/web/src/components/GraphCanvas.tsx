import { useEffect, useRef, useState } from "react";
import { EDGE_TYPE_META, type GraphNode, type SemanticEdge } from "@mnemos/shared";

const MUTED_NODE_COLOR: Record<GraphNode["cardType"], string> = {
  pitfall: "#e5484d",
  architecture: "#3b82f6",
  workflow: "#30a46c",
  preference: "#8e4ec6",
  note: "#71717a",
};

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

interface GraphCanvasProps {
  nodes: GraphNode[];
  edges: SemanticEdge[];
  theme: "dark" | "light";
  selectedId: string | null;
  searchQuery: string;
  onSelectNode: (id: string) => void;
  onFocusNode: (id: string) => void;
}

export function GraphCanvas({
  nodes,
  edges,
  theme,
  selectedId,
  searchQuery,
  onSelectNode,
  onFocusNode,
}: GraphCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simRef = useRef<SimNode[]>([]);
  const camRef = useRef({ x: 0, y: 0, zoom: 1 });
  const coolingRef = useRef({ activeFrames: 180 });
  const dragRef = useRef<{ node: SimNode | null; panning: boolean; lx: number; ly: number }>({
    node: null,
    panning: false,
    lx: 0,
    ly: 0,
  });
  const [hoverEdge, setHoverEdge] = useState<{ edge: SemanticEdge; x: number; y: number } | null>(
    null,
  );

  // Wake simulation smoothly when data or interaction changes
  const wake = (frames = 140) => {
    coolingRef.current.activeFrames = Math.max(coolingRef.current.activeFrames, frames);
  };

  useEffect(() => {
    const prev = new Map(simRef.current.map((n) => [n.id, n]));
    const rect = canvasRef.current?.getBoundingClientRect();
    const cx = (rect?.width || 680) / 2;
    const cy = (rect?.height || 580) / 2;
    simRef.current = nodes.map((n, idx) => {
      const old = prev.get(n.id);
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
      const dist = 145 + (idx % 2) * 35;
      return {
        ...n,
        radius: Math.max(6, Math.min(13, 7 + n.inDegree * 1.4 + Math.max(0, n.qValue) * 4)),
        x: old?.x ?? cx + Math.cos(angle) * dist,
        y: old?.y ?? cy + Math.sin(angle) * dist,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
      };
    });
    wake(180);
  }, [nodes]);

  useEffect(() => {
    wake(90);
  }, [edges, theme, selectedId, searchQuery]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let pulseT = 0;
    const isLight = theme === "light";
    const q = searchQuery.trim().toLowerCase();

    const drawFrame = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const tw = Math.max(1, Math.floor(rect.width * dpr));
      const th = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== tw || canvas.height !== th) {
        const prevW = canvas.width / dpr;
        canvas.width = tw;
        canvas.height = th;
        if (prevW > 0 && Math.abs(rect.width - prevW) > 10) {
          const dxShift = (rect.width - prevW) / 2;
          for (const n of simRef.current) n.x += dxShift;
        }
        wake(60);
      }

      const simNodes = simRef.current;
      const nodeMap = new Map(simNodes.map((n) => [n.id, n]));

      // Auto-cooling physics: stops O(N^2) work once settled -> 0% idle CPU!
      if (coolingRef.current.activeFrames > 0 || dragRef.current.node) {
        const cx = rect.width / 2;
        const cy = rect.height / 2;
        let energy = 0;
        for (let i = 0; i < simNodes.length; i++) {
          const a = simNodes[i]!;
          a.vx += (cx - a.x) * 0.0014;
          a.vy += (cy - a.y) * 0.0014;
          for (let j = i + 1; j < simNodes.length; j++) {
            const b = simNodes[j]!;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d2 = dx * dx + dy * dy + 0.01;
            if (d2 > 220000) continue;
            const d = Math.sqrt(d2);
            const f = 4200 / d2;
            a.vx -= (dx / d) * f;
            a.vy -= (dy / d) * f;
            b.vx += (dx / d) * f;
            b.vy += (dy / d) * f;
          }
        }
        for (const e of edges) {
          const s = nodeMap.get(e.source);
          const t = nodeMap.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const f = (d - 190) * 0.015;
          s.vx += (dx / d) * f;
          s.vy += (dy / d) * f;
          t.vx -= (dx / d) * f;
          t.vy -= (dy / d) * f;
        }
        for (const n of simNodes) {
          if (dragRef.current.node === n) {
            n.vx = 0;
            n.vy = 0;
            continue;
          }
          n.vx *= 0.82;
          n.vy *= 0.82;
          n.x += n.vx;
          n.y += n.vy;
          energy += Math.abs(n.vx) + Math.abs(n.vy);
        }
        if (energy < 0.08 && !dragRef.current.node) {
          coolingRef.current.activeFrames = 0;
        } else {
          coolingRef.current.activeFrames = Math.max(0, coolingRef.current.activeFrames - 1);
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const cam = camRef.current;
      ctx.save();
      ctx.translate(cam.x, cam.y);
      ctx.scale(cam.zoom, cam.zoom);

      pulseT = (pulseT + 0.012) % 1;

      for (const e of edges) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) continue;
        const meta = EDGE_TYPE_META[e.edgeType];
        const isRel = !selectedId || e.source === selectedId || e.target === selectedId;

        ctx.save();
        ctx.strokeStyle = isRel ? meta.color : isLight ? "#d4d4d8" : "#27272a";
        ctx.lineWidth = isRel ? 1.4 : 1;
        ctx.globalAlpha = isRel ? 0.88 : 0.5;
        if (meta.dashed) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.stroke();

        // Arrowhead
        const angle = Math.atan2(t.y - s.y, t.x - s.x);
        const ax = t.x - Math.cos(angle) * (t.radius + 5);
        const ay = t.y - Math.sin(angle) * (t.radius + 5);
        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - 6 * Math.cos(angle - 0.35), ay - 6 * Math.sin(angle - 0.35));
        ctx.lineTo(ax - 6 * Math.cos(angle + 0.35), ay - 6 * Math.sin(angle + 0.35));
        ctx.closePath();
        ctx.fill();

        // Subtle directional micro-pulse ONLY on selected node's edges
        if (selectedId && isRel) {
          const px = s.x + (t.x - s.x) * pulseT;
          const py = s.y + (t.y - s.y) * pulseT;
          ctx.beginPath();
          ctx.arc(px, py, 2.3, 0, Math.PI * 2);
          ctx.fillStyle = meta.color;
          ctx.fill();
        }

        if (isRel) {
          const mx = (s.x + t.x) / 2;
          const my = (s.y + t.y) / 2;
          ctx.font = "11px Inter, system-ui, sans-serif";
          const twLbl = ctx.measureText(meta.label).width + 10;
          ctx.fillStyle = isLight ? "#ffffff" : "#111113";
          ctx.fillRect(mx - twLbl / 2, my - 9, twLbl, 17);
          ctx.strokeStyle = isLight ? "#d4d4d8" : "#27272a";
          ctx.lineWidth = 1;
          ctx.strokeRect(mx - twLbl / 2, my - 9, twLbl, 17);
          ctx.fillStyle = isLight ? "#52525b" : "#a1a1aa";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(meta.label, mx, my);
        }
        ctx.restore();
      }

      for (const n of simNodes) {
        const match =
          !q ||
          n.title.toLowerCase().includes(q) ||
          n.tags.some((tg) => tg.toLowerCase().includes(q));
        const isSel = n.id === selectedId;
        const col = MUTED_NODE_COLOR[n.cardType];

        ctx.save();
        ctx.globalAlpha = (n.status === "superseded" ? 0.38 : 1) * (match ? 1 : 0.2);

        if (isSel) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 4, 0, Math.PI * 2);
          ctx.strokeStyle = isLight ? "#18181b" : "#f4f4f5";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();

        ctx.fillStyle = isSel ? (isLight ? "#09090b" : "#fafafa") : isLight ? "#3f3f46" : "#a1a1aa";
        ctx.font = `${isSel ? "600" : "400"} 12px Inter, system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const lbl = n.title.length > 22 ? `${n.title.slice(0, 21)}…` : n.title;
        ctx.fillText(lbl, n.x, n.y + n.radius + 8);
        ctx.restore();
      }

      ctx.restore();

      // Only schedule next frame if physics active, dragging, or selected pulse running
      if (coolingRef.current.activeFrames > 0 || dragRef.current.node || selectedId) {
        rafId = requestAnimationFrame(drawFrame);
      } else {
        rafId = 0;
      }
    };

    const kick = () => {
      if (!rafId) rafId = requestAnimationFrame(drawFrame);
    };
    kick();

    const onResize = () => {
      wake(30);
      kick();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
    };
  }, [edges, theme, selectedId, searchQuery]);

  function toWorld(sx: number, sy: number) {
    const cam = camRef.current;
    return { x: (sx - cam.x) / cam.zoom, y: (sy - cam.y) / cam.zoom };
  }

  function findNodeAt(sx: number, sy: number): SimNode | null {
    const p = toWorld(sx, sy);
    for (let i = simRef.current.length - 1; i >= 0; i--) {
      const n = simRef.current[i]!;
      if ((p.x - n.x) ** 2 + (p.y - n.y) ** 2 <= (n.radius + 8) ** 2) return n;
    }
    return null;
  }

  function findEdgeAt(sx: number, sy: number): SemanticEdge | null {
    const p = toWorld(sx, sy);
    const map = new Map(simRef.current.map((n) => [n.id, n]));
    for (const e of edges) {
      const s = map.get(e.source);
      const t = map.get(e.target);
      if (!s || !t) continue;
      const mx = (s.x + t.x) / 2;
      const my = (s.y + t.y) / 2;
      if ((p.x - mx) ** 2 + (p.y - my) ** 2 <= 400) return e;
    }
    return null;
  }

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
        onMouseDown={(ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          const sx = ev.clientX - rect.left;
          const sy = ev.clientY - rect.top;
          const hit = findNodeAt(sx, sy);
          dragRef.current = { node: hit, panning: !hit, lx: sx, ly: sy };
          wake(60);
          if (hit) onSelectNode(hit.id);
        }}
        onMouseMove={(ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          const sx = ev.clientX - rect.left;
          const sy = ev.clientY - rect.top;
          if (dragRef.current.node) {
            const w = toWorld(sx, sy);
            dragRef.current.node.x = w.x;
            dragRef.current.node.y = w.y;
            wake(40);
          } else if (dragRef.current.panning) {
            camRef.current.x += sx - dragRef.current.lx;
            camRef.current.y += sy - dragRef.current.ly;
            dragRef.current.lx = sx;
            dragRef.current.ly = sy;
            wake(20);
          } else {
            const edge = findEdgeAt(sx, sy);
            setHoverEdge(edge ? { edge, x: ev.clientX + 12, y: ev.clientY + 12 } : null);
          }
        }}
        onMouseUp={() => {
          dragRef.current.node = null;
          dragRef.current.panning = false;
        }}
        onDoubleClick={(ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          const hit = findNodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
          if (hit) onFocusNode(hit.id);
        }}
        onWheel={(ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          const sx = ev.clientX - rect.left;
          const sy = ev.clientY - rect.top;
          const factor = ev.deltaY < 0 ? 1.1 : 0.9;
          const cam = camRef.current;
          const nextZoom = Math.max(0.35, Math.min(3, cam.zoom * factor));
          cam.x = sx - ((sx - cam.x) / cam.zoom) * nextZoom;
          cam.y = sy - ((sy - cam.y) / cam.zoom) * nextZoom;
          cam.zoom = nextZoom;
          wake(20);
        }}
      />
      {hoverEdge && (
        <div className="canvas-tooltip" style={{ left: hoverEdge.x, top: hoverEdge.y }}>
          <div style={{ fontWeight: 600, color: EDGE_TYPE_META[hoverEdge.edge.edgeType].color }}>
            {EDGE_TYPE_META[hoverEdge.edge.edgeType].label} · {Math.round(hoverEdge.edge.confidence * 100)}%
          </div>
          <div style={{ marginTop: 4, lineHeight: 1.5 }}>{hoverEdge.edge.reason || "关联边"}</div>
        </div>
      )}
    </>
  );
}
