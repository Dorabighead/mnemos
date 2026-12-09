import { useEffect, useMemo, useState } from "react";
import {
  fetchEvolutionRun,
  fetchEvolutionRuns,
  triggerEvolutionRun,
  triggerIngestRun,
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
  const [errorMsg, setErrorMsg] = useState<string>("");

  async function loadRuns(preferRunId?: string) {
    try {
      const list = await fetchEvolutionRuns();
      setRuns(list);
      const targetId = preferRunId ?? selectedRunId ?? list[0]?.runId ?? null;
      setSelectedRunId(targetId);
      if (targetId) {
        setEvents(await fetchEvolutionRun(targetId));
      } else {
        setEvents([]);
      }
    } catch (err) {
      setErrorMsg(`拉取轨迹失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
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
    es.addEventListener("trace_updated", (msg) => {
      try {
        const data = JSON.parse((msg as MessageEvent<string>).data) as { runId?: string };
        void loadRuns(data.runId);
      } catch {
        void loadRuns();
      }
    });
    return () => es.close();
  }, [open]);

  const runStats = useMemo(() => {
    let totalMs = 0;
    let totalTokens = 0;
    for (const ev of events) {
      if (typeof ev.durationMs === "number") totalMs += ev.durationMs;
      if (ev.payload && typeof ev.payload === "object" && "tokenUsage" in ev.payload) {
        const tu = (ev.payload as { tokenUsage?: { totalTokens?: number } }).tokenUsage;
        if (typeof tu?.totalTokens === "number" && tu.totalTokens > totalTokens) {
          totalTokens = tu.totalTokens;
        }
      }
    }
    return { steps: events.length, totalMs, totalTokens };
  }, [events]);

  async function handleSelectRun(runId: string) {
    setSelectedRunId(runId);
    setErrorMsg("");
    try {
      setEvents(await fetchEvolutionRun(runId));
    } catch (err) {
      setErrorMsg(`加载轨迹详情失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleRunNow() {
    setRunning(true);
    setErrorMsg("");
    setNotice("正在调度多智能体自进化...");
    try {
      const res = await triggerEvolutionRun();
      const runId = res.summary?.runId ?? res.runId;
      setNotice(res.mode === "multi_agent" ? "多智能体进化完成" : "已完成确定性扫描与回归巡检（未配置 LLM）");
      await loadRuns(runId);
      onEvolutionFinished?.();
    } catch (err) {
      setErrorMsg(`运行进化失败：${err instanceof Error ? err.message : String(err)}`);
      setNotice("");
    } finally {
      setRunning(false);
    }
  }

  async function handleIngestNow() {
    setRunning(true);
    setErrorMsg("");
    setNotice("正在增量扫描本地 AI 对话记录...");
    try {
      const res = await triggerIngestRun();
      const tokText = res.tokenUsage?.totalTokens ? ` · ${res.tokenUsage.totalTokens} tokens` : "";
      const pausedText = res.stoppedByBudget ? "（触发预算熔断，已保存断点）" : "";
      setNotice(
        `扫描完成：${res.filesProcessed} 文件 · ${res.batchesProcessed} 批 · +${res.draftIds.length} 草稿${tokText}${pausedText}`,
      );
      await loadRuns(res.runId ?? undefined);
      onEvolutionFinished?.();
    } catch (err) {
      setErrorMsg(`对话扫描失败：${err instanceof Error ? err.message : String(err)}`);
      setNotice("");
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
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(980px, 94vw)",
          height: "min(700px, 86vh)",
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
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <strong>多智能体自进化轨迹</strong>
            {events.length > 0 && (
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {runStats.steps} 步
                {runStats.totalMs > 0 ? ` · ${(runStats.totalMs / 1000).toFixed(1)}s` : ""}
                {runStats.totalTokens > 0 ? ` · ${runStats.totalTokens} tokens` : ""}
              </span>
            )}
            {notice && <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{notice}</span>}
          </div>
          <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
            <button className="btn-subtle" disabled={running} onClick={() => void handleIngestNow()}>
              {running ? "执行中..." : "扫描对话"}
            </button>
            <button className="btn-subtle" disabled={running} onClick={() => void handleRunNow()}>
              {running ? "执行中..." : "立即运行进化"}
            </button>
            <button className="btn-subtle" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        {errorMsg && (
          <div
            style={{
              padding: "8px 16px",
              fontSize: 12,
              color: "#f87171",
              borderBottom: "1px solid var(--border-subtle)",
              background: "var(--bg-canvas)",
            }}
          >
            {errorMsg}
          </div>
        )}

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
                暂无运行记录。点击右上角「扫描对话」或「立即运行进化」开始，外部 CLI 运行也会自动同步到此。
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
                      <strong style={{ fontFamily: "monospace", color: "var(--text-primary)" }}>{ev.agent}</strong>
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border-subtle)",
                          fontSize: 11,
                          color: "var(--text-secondary)",
                        }}
                      >
                        {KIND_LABELS[ev.kind]}
                      </span>
                      {ev.toolName && <code style={{ fontSize: 11, color: "var(--text-secondary)" }}>{ev.toolName}</code>}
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
                        color: "var(--text-secondary)",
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
