import { useEffect, useState } from "react";
import type { DistillationPage } from "@mnemos/shared";
import {
  acceptDistillation,
  discardDistillation,
  fetchDistillations,
  proposeDistillation,
} from "../api/client.js";

function MarkdownView({ content }: { content: string }) {
  const renderInline = (text: string) => {
    const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return parts.map((part, idx) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={idx}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code key={idx} className="md-code">
            {part.slice(1, -1)}
          </code>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  };

  return (
    <div className="md-doc">
      {content.split(/\r?\n/).map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} style={{ height: 6 }} />;
        if (t.startsWith("# ")) return <h1 key={i} className="md-h1">{renderInline(t.slice(2))}</h1>;
        if (t.startsWith("## ")) return <h2 key={i} className="md-h2">{renderInline(t.slice(3))}</h2>;
        if (t.startsWith("> ")) return <blockquote key={i} className="md-quote">{renderInline(t.slice(2))}</blockquote>;
        if (t.startsWith("- ")) return <div key={i} className="md-li">• {renderInline(t.slice(2))}</div>;
        return <p key={i} className="md-p">{renderInline(t)}</p>;
      })}
    </div>
  );
}

export function PersonalDistillPanel() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"latest" | "review" | "history">("latest");
  const [data, setData] = useState<DistillationPage | null>(null);
  const [page, setPage] = useState(1);
  const [signal, setSignal] = useState("");
  const [editingDraft, setEditingDraft] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [saving, setSaving] = useState(false);

  async function load(targetPage = page) {
    try {
      const res = await fetchDistillations(targetPage, 1);
      setData(res);
      if (res.pendingDraft) {
        setDraftText(res.pendingDraft.markdown);
      }
    } catch {
      // ignore if offline
    }
  }

  useEffect(() => {
    void load(page);
  }, [page, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function handlePropose(ev: React.FormEvent) {
    ev.preventDefault();
    if (signal.trim().length < 2) return;
    setSaving(true);
    try {
      await proposeDistillation(signal.trim());
      setSignal("");
      setEditingDraft(false);
      await load(1);
      setTab("review");
    } finally {
      setSaving(false);
    }
  }

  async function handleAccept() {
    if (!data?.pendingDraft) return;
    setSaving(true);
    try {
      await acceptDistillation(data.pendingDraft.version, editingDraft ? draftText : undefined);
      setEditingDraft(false);
      setPage(1);
      await load(1);
      setTab("latest");
    } finally {
      setSaving(false);
    }
  }

  async function handleDiscard() {
    if (!data?.pendingDraft) return;
    setSaving(true);
    try {
      await discardDistillation(data.pendingDraft.version);
      setEditingDraft(false);
      await load(page);
      setTab("latest");
    } finally {
      setSaving(false);
    }
  }

  const latest = data?.latest ?? null;
  const pending = data?.pendingDraft ?? null;
  const currentHistory = data?.items[0] ?? null;

  return (
    <div className="distill-sidebar-anchor">
      <button className="distill-rail-btn" onClick={() => setOpen(true)}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span className="distill-fab-dot" style={{ background: pending ? "#eab308" : "#30a46c" }} />
          <span>个人蒸馏</span>
        </span>
        <span className="distill-fab-count">
          {pending ? "待评审" : latest ? `v${latest.version}` : "—"}
        </span>
      </button>

      {open && (
        <div className="distill-backdrop" onClick={() => setOpen(false)}>
          <section className="distill-modal" onClick={(ev) => ev.stopPropagation()}>
            <div className="distill-head">
              <div>
                <div className="distill-title">
                  个人蒸馏 {latest ? `· 当前 v${latest.version}` : ""}
                </div>
                <div className="distill-sub">
                  高维抽象原则档案 · 新蒸馏先评审再采纳
                </div>
              </div>
              <button className="btn-subtle" onClick={() => setOpen(false)}>
                关闭 (Esc)
              </button>
            </div>

            <div className="distill-tabs">
              <button
                className={`distill-tab ${tab === "latest" ? "active" : ""}`}
                onClick={() => setTab("latest")}
              >
                当前终稿 {latest ? `(v${latest.version})` : ""}
              </button>
              <button
                className={`distill-tab ${tab === "review" ? "active" : ""}`}
                onClick={() => setTab("review")}
              >
                待评审草稿 {pending ? "●" : "(0)"}
              </button>
              <button
                className={`distill-tab ${tab === "history" ? "active" : ""}`}
                onClick={() => setTab("history")}
              >
                迭代历程 ({data?.total ?? 0})
              </button>
            </div>

            {tab === "latest" && (
              <div className="distill-list">
                {latest ? (
                  <>
                    <div className="distill-meta-bar">
                      <span>{latest.trigger}</span>
                      <span>{latest.createdAt.slice(0, 10)}</span>
                    </div>
                    <MarkdownView content={latest.markdown} />
                  </>
                ) : (
                  <div className="distill-sub">暂无已采纳终稿</div>
                )}
              </div>
            )}

            {tab === "review" && (
              <div className="distill-list">
                {pending ? (
                  <>
                    <div className="distill-meta-bar">
                      <span>{pending.trigger}</span>
                      <button
                        className="btn-subtle"
                        onClick={() => setEditingDraft((v) => !v)}
                      >
                        {editingDraft ? "预览 Markdown" : "微调文案"}
                      </button>
                    </div>
                    {editingDraft ? (
                      <textarea
                        className="distill-textarea"
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                      />
                    ) : (
                      <MarkdownView content={draftText} />
                    )}
                    <div className="distill-review-bar">
                      <button className="btn-solid" disabled={saving} onClick={() => void handleAccept()}>
                        采纳并升为新终稿
                      </button>
                      <button className="btn-subtle" disabled={saving} onClick={() => void handleDiscard()}>
                        丢弃此草稿
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="distill-sub">当前没有待评审的蒸馏草稿。可在下方输入新信号生成待审提议。</div>
                )}
              </div>
            )}

            {tab === "history" && (
              <>
                <div className="distill-list">
                  {currentHistory ? (
                    <>
                      <div className="distill-meta-bar">
                        <span>
                          <span className="distill-ver-badge">v{currentHistory.version}</span>{" "}
                          {currentHistory.trigger}
                        </span>
                        <span>{currentHistory.createdAt.slice(0, 10)}</span>
                      </div>
                      <MarkdownView content={currentHistory.markdown} />
                    </>
                  ) : (
                    <div className="distill-sub">暂无历史版本</div>
                  )}
                </div>

                {data && (
                  <div className="distill-pager">
                    <button
                      className="btn-subtle"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </button>
                    <span className="distill-page-info">
                      第 {data.page} / {data.totalPages} 页
                    </span>
                    <button
                      className="btn-subtle"
                      disabled={page >= data.totalPages}
                      onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                    >
                      下一页
                    </button>
                  </div>
                )}
              </>
            )}

            <form className="distill-form" onSubmit={(ev) => void handlePropose(ev)}>
              <input
                className="distill-input"
                value={signal}
                onChange={(e) => setSignal(e.target.value)}
                placeholder="输入新提炼原则，先生成待评审草稿..."
              />
              <button className="btn-solid" type="submit" disabled={saving || signal.trim().length < 2}>
                {saving ? "生成中" : "生成待审草稿"}
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
