import { useEffect, useState } from "react";
import {
  fetchEvolutionRun,
  fetchEvolutionRuns,
  triggerEvolutionRun,
  type TraceEventItem,
  type TraceRunMeta,
} from "../api/client.js";

const KIND_LABELS: Record<TraceEventItem["kind"], string> = {
  start: "启动",
  tool_call: "调工具",
  tool_result: "观测",
  gate: "门禁裁判",
  final: "产出结论",
  error: "自愈重试",
};

interface EvolutionTraceModalProps {
  open: boolean;
  onClose: () => void;
  onEvolutionFinished?: () => void;
}

export function EvolutionTraceModal({ open, onClose, onEvolutionFinished }: EvolutionTraceModalProps) {
  const [runs, setRuns] = useState<TraceRunMeta[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<TraceEventItem[]>([]);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string>("");

  async function loadRuns(preferRunId?: string) {
    const list = await fetchEvolutionRuns();
    setRuns(list);
    const targetId = preferRunId ?? selectedRunId ?? list[0]?.runId ?? null;
    setSelectedRunId(targetId);
    if (targetId) {
      setEvents(await fetchEvolutionRun(targetId));
    } else {
      setEvents([]);
    }
  }

  useEffect(() => {
    if (!open) return;
    void loadRuns();
    const es = new EventSource("/api/events");
    es.addEventListener("agent_trace", (msg) => {
      try {
        const ev = JSON.parse((msg as MessageEvent<string>).data) as TraceEventItem;
        setSelectedRunId(ev.runId);
        setEvents((prev) => (prev[0]?.runId === ev.runId ? [...prev, ev] : [ev]));
      } catch {
        // Ignore malformed SSE payload
      }
    });
    return () => es.close();
  }, [open]);

  async function handleSelectRun(runId: string) {
    setSelectedRunId(runId);
    setEvents(await fetchEvolutionRun(runId));
  }

  async function handleRunNow() {
    setRunning(true);
    setNotice("正在调度多智能体自进化...");
    try {
      const res = await triggerEvolutionRun(false);
      const runId = res.summary?.runId ?? res.runId;
      setNotice(res.mode === "multi_agent" ? "多智能体进化完成" : "已完成确定性扫描与回归巡检（未配置 LLM）");
      await loadRuns(runId);
      onEvolutionFinished?.();
    } catch (err) {
      setNotice(`运行失败：${String(err)}`);
    } finally {
      setRunning(false);
    }
  }

  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        background: "rgba(0,0,0,0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(960px, 94vw)",
          height: "min(680px, 86vh)",
          background: "var(--bg-surface)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 10,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <strong>多智能体自进化轨迹</strong>
            {notice && <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{notice}</span>}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-subtle" disabled={running} onClick={() => void handleRunNow()}>
              {running ? "进化中..." : "立即运行进化"}
            </button>
            <button className="btn-subtle" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ flex: 1, display: "grid", gridTemplateColumns: "240px 1fr", minHeight: 0 }}>
          <div
            style={{
              borderRight: "1px solid var(--border-subtle)",
              overflowY: "auto",
              padding: 10,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {runs.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-secondary)", padding: 8 }}>
                暂无运行记录。点击右上角「立即运行进化」开始第一次自进化。
              </div>
            ) : (
              runs.map((r) => (
                <button
                  key={r.runId}
                  className="btn-subtle"
                  style={{
                    textAlign: "left",
                    padding: "8px 10px",
                    borderColor: selectedRunId === r.runId ? "var(--text-primary)" : undefined,
                  }}
                  onClick={() => void handleSelectRun(r.runId)}
                >
                  <div style={{ fontSize: 12, fontFamily: "monospace", fontWeight: 600 }}>{r.runId}</div>
                  <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
                    {r.steps} 步 · {r.updatedAt.slice(0, 16).replace("T", " ")}
                  </div>
                </button>
              ))
            )}
          </div>

          <div style={{ overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            {events.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>选择左侧一次运行以查看详细步骤轨迹。</div>
            ) : (
              events.map((ev, i) => (
                <div
                  key={`${ev.timestamp}-${i}`}
                  style={{
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                    padding: "8px 10px",
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontFamily: "monospace" }}>{ev.agent}</strong>
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border-subtle)",
                          fontSize: 11,
                        }}
                      >
                        {KIND_LABELS[ev.kind]}
                      </span>
                      {ev.toolName && <code style={{ fontSize: 11 }}>{ev.toolName}</code>}
                    </div>
                    <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                      Step {ev.step}
                      {ev.durationMs !== undefined ? ` · ${ev.durationMs}ms` : ""}
                    </span>
                  </div>
                  {ev.thought && (
                    <div style={{ marginTop: 6, color: "var(--text-primary)", lineHeight: 1.5 }}>{ev.thought}</div>
                  )}
                  {ev.payload !== undefined && ev.kind !== "start" && (
                    <pre
                      style={{
                        marginTop: 6,
                        padding: 8,
                        borderRadius: 4,
                        background: "var(--bg-canvas)",
                        overflowX: "auto",
                        fontSize: 11,
                        maxHeight: 160,
                      }}
                    >
                      {JSON.stringify(ev.payload, null, 2)}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
