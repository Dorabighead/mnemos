import type { MnemosConfig } from "@mnemos/shared";
import type { IngestProgressEvent, IngestSummary } from "@mnemos/core";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const MAGENTA = "\x1b[35m";
const CLEAR_LINE = "\r\x1b[2K";

const BANNER = [
  " __  __ _   _ _____ __  __  ___  ____  ",
  "|  \\/  | \\ | | ____|  \\/  |/ _ \\/ ___| ",
  "| |\\/| |  \\| |  _| | |\\/| | | | \\___ \\ ",
  "| |  | | |\\  | |___| |  | | |_| |___) |",
  "|_|  |_|_| \\_|_____|_|  |_|\\___/|____/ ",
].join("\n");

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const sec = String(totalSec % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

export function formatProgressBar(opts: {
  completed: number;
  total: number;
  elapsedMs: number;
  totalTokens: number;
  draftsTotal: number;
  width?: number;
}): string {
  const width = opts.width ?? 22;
  const safeTotal = Math.max(1, opts.total);
  const ratio = Math.max(0, Math.min(1, opts.completed / safeTotal));
  const filled = Math.round(ratio * width);
  const bar = `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
  const pct = (ratio * 100).toFixed(1).padStart(5, " ");
  const tokStr = opts.totalTokens.toLocaleString("en-US");
  return `总进度 [${bar}] ${pct}% (${opts.completed}/${opts.total}) | ${formatDuration(opts.elapsedMs)} | ${tokStr} tokens | 草稿 +${opts.draftsTotal}`;
}

export interface WritableLike {
  write: (chunk: string) => unknown;
  isTTY?: boolean;
}

/**
 * Zero-dependency interactive terminal UI for `mnemos ingest`:
 * - Brand ASCII banner + live config metadata header
 * - Scrolling per-draft & per-signal detail lines
 * - In-place bottom progress bar (`\r\x1b[2K`)
 * - Actionable completion summary
 */
export function createIngestTui(
  config: MnemosConfig,
  stream: WritableLike = process.stdout,
): {
  onEvent: (ev: IngestProgressEvent) => void;
  renderSummary: (summary: IngestSummary) => void;
} {
  const startedAt = Date.now();
  const isTty = Boolean(stream.isTTY);
  const c = (code: string, text: string) => (isTty ? `${code}${text}${RESET}` : text);

  let hasBar = false;
  let lastProgress = {
    completed: 0,
    total: 0,
    totalTokens: 0,
    draftsTotal: 0,
  };

  const clearBar = () => {
    if (isTty && hasBar) {
      stream.write(CLEAR_LINE);
      hasBar = false;
    }
  };

  const drawBar = () => {
    if (!isTty || lastProgress.total <= 0) return;
    const line = formatProgressBar({
      completed: lastProgress.completed,
      total: lastProgress.total,
      elapsedMs: Date.now() - startedAt,
      totalTokens: lastProgress.totalTokens,
      draftsTotal: lastProgress.draftsTotal,
    });
    stream.write(`${CLEAR_LINE}${c(DIM, line)}`);
    hasBar = true;
  };

  const printLine = (line: string) => {
    clearBar();
    stream.write(`${line}\n`);
    drawBar();
  };

  const budgetParts: string[] = [];
  if (config.transcripts?.max_tokens_per_run) {
    budgetParts.push(`${config.transcripts.max_tokens_per_run.toLocaleString("en-US")} tokens`);
  }
  if (config.transcripts?.max_llm_calls) {
    budgetParts.push(`${config.transcripts.max_llm_calls} calls`);
  }
  const budgetLabel = budgetParts.length > 0 ? budgetParts.join(" / ") : "不限";

  return {
    onEvent(ev: IngestProgressEvent) {
      if (ev.kind === "start") {
        lastProgress.total = ev.target;
        stream.write(`\n${c(BOLD, BANNER)}\n`);
        stream.write(`${c(DIM, "Local-first AI Memory & Knowledge Hub  v0.3.0")}\n\n`);
        stream.write(
          `模式: ${c(CYAN, ev.dryRun ? "对话增量预览 (dry-run)" : "增量对话提炼 (ingest)")}   模型: ${c(BOLD, config.evolution_service.model)}\n`,
        );
        stream.write(
          `范围: ${ev.discovered} 个会话 (待处理 ${ev.pending}，本次上限 ${ev.target})   预算: ${budgetLabel}\n`,
        );
        stream.write(`${c(DIM, "─".repeat(68))}\n`);
        drawBar();
        return;
      }

      if (ev.kind === "batch_start") {
        printLine(
          `${c(DIM, `[${ev.fileIndex}/${ev.totalFiles}]`)} ${ev.label} ${c(DIM, `(batch ${ev.batchIndex}/${ev.totalBatches})`)}`,
        );
        return;
      }

      if (ev.kind === "draft") {
        const tag = `[${ev.cardType}]`.padEnd(14, " ");
        printLine(`  ${c(GREEN, "+")} ${c(CYAN, tag)} ${c(DIM, ev.cardId)} "${ev.title}"`);
        return;
      }

      if (ev.kind === "signal") {
        const tag = "[signal]".padEnd(14, " ");
        printLine(`  ${c(MAGENTA, "+")} ${c(MAGENTA, tag)} 个人原则: "${ev.text}"`);
        return;
      }

      if (ev.kind === "batch_done") {
        lastProgress = {
          completed: ev.fileIndex,
          total: ev.totalFiles,
          totalTokens: ev.totalTokens,
          draftsTotal: ev.draftsTotal,
        };
        drawBar();
        return;
      }

      if (ev.kind === "budget_stop") {
        printLine(`  ${c(YELLOW, "!")} 触发预算熔断，已安全保存断点：${ev.reason}`);
      }
    },

    renderSummary(summary: IngestSummary) {
      clearBar();
      const elapsed = formatDuration(Date.now() - startedAt);
      const tokStr = summary.tokenUsage.totalTokens.toLocaleString("en-US");
      const statusIcon = summary.stoppedByBudget ? c(YELLOW, "⏸ 预算熔断暂停") : c(GREEN, "✓ 扫描完成");

      stream.write(`\n${c(DIM, "─".repeat(68))}\n`);
      stream.write(
        `${statusIcon}   耗时 ${elapsed}  |  会话 ${summary.filesProcessed}/${summary.filesPending}  |  累计 ${tokStr} tokens\n`,
      );
      stream.write(
        `${c(GREEN, "✓")} 本次产出   草稿 +${summary.draftIds.length} 份 (.mnemos-drafts/)  |  个人原则信号 +${summary.personalSignals.length} 条\n`,
      );
      stream.write(`\n${c(DIM, "下一步:")}\n`);
      stream.write(`  · 运行 \`mnemos drafts\` 查看草稿详情\n`);
      stream.write(
        `  · 运行 \`mnemos ui\` 打开可视化知识图谱 (http://127.0.0.1:${config.graph.port})\n\n`,
      );
    },
  };
}
