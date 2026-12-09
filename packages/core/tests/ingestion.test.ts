import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { TranscriptSourceSchema, type MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../src/ports/index.js";
import { StateDB } from "../src/storage/db.js";
import { listDrafts } from "../src/storage/drafts.js";
import { scanVaultAndDrafts } from "../src/storage/vault.js";
import {
  headTailTruncate,
  inferTranscriptSourceConfig,
  parseAndDenoiseTranscript,
} from "../src/ingestion/parsers.js";
import { chunkTurnsByBudget, ingestTranscripts } from "../src/ingestion/ingestor.js";

function setupTranscriptEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-ingest-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  // 1. Real Antigravity transcript format: type="USER_INPUT"+source="USER_EXPLICIT" & type="GENERIC"+source="MODEL"
  const agyDir = path.join(dir, "agy-brain", "conv-1", ".system_generated", "logs");
  fs.mkdirSync(agyDir, { recursive: true });
  const agyFile = path.join(agyDir, "transcript.jsonl");
  fs.writeFileSync(
    agyFile,
    [
      JSON.stringify({
        type: "USER_INPUT",
        source: "USER_EXPLICIT",
        content: "排查 Windows 下 execFileSync 调 claude 报 ENOENT，密钥 sk-1234567890abcdef123456 别泄露",
      }),
      JSON.stringify({
        type: "GENERIC",
        source: "MODEL",
        content: "原因是 Windows npm 全局安装的是 claude.cmd，需要用 shell:true 探测 .cmd 并通过 stdin 传 prompt。",
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 2. Claude Code / Codex format with isMeta noise & <environment_context> system tag injection
  const ccDir = path.join(dir, "claude-projects", "proj-a");
  fs.mkdirSync(ccDir, { recursive: true });
  const ccFile = path.join(ccDir, "session-1.jsonl");
  fs.writeFileSync(
    ccFile,
    [
      JSON.stringify({
        isMeta: true,
        type: "user",
        message: { role: "user", content: "META_ROW_MUST_BE_SKIPPED_COMPLETELY" },
      }),
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "<environment_context>CWD=/secret/path OS=win32</environment_context> 沟通风格请直接给结论和真实权衡，不要写空壳实现。",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_result", content: "HUGE_NOISE_TOOL_OUTPUT_SHOULD_BE_DROPPED" },
            { type: "text", text: "收到，保持直给结论与真实架构权衡。" },
          ],
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 3. Unknown custom client ("workbuddy") with completely custom JSON schema — zero code changes needed!
  const wbDir = path.join(dir, "workbuddy-logs");
  fs.mkdirSync(wbDir, { recursive: true });
  const wbFile = path.join(wbDir, "chat-01.jsonl");
  fs.writeFileSync(
    wbFile,
    [
      JSON.stringify({
        speaker: "me",
        body: { markdown: "WorkBuddy 记录：记住所有 SQLite WAL 状态库必须放本地盘，不能放网盘。" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  const config: MnemosConfig = {
    vault: {
      root: vault,
      allowlist: ["02-Notes"],
      auto_moc_file: "_INDEX.md",
      routing: {
        pitfall: "02-Notes/Troubleshooting",
        architecture: "02-Notes/Troubleshooting",
        workflow: "02-Notes/Troubleshooting",
        preference: "02-Notes/Troubleshooting",
      },
    },
    drafts_dir: path.join(dir, ".mnemos-drafts"),
    draft_ttl_days: 14,
    state_dir: path.join(dir, ".mnemos-state"),
    graph: { host: "127.0.0.1", port: 18765, max_nodes: 2000 },
    evolution_service: {
      executor: "api",
      base_url: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      api_key_env: "MNEMOS_LLM_API_KEY",
      evaluator: "builtin",
      auto_promote_after: 3,
    },
    transcripts: {
      enabled: true,
      max_sessions_per_run: 5,
      turns_per_batch: 40,
      max_tokens_per_run: 0,
      max_llm_calls: 0,
      sources: [
        TranscriptSourceSchema.parse({
          name: "antigravity",
          path: path.join(dir, "agy-brain"),
          file_pattern: "transcript.jsonl",
        }),
        TranscriptSourceSchema.parse({
          name: "claude_code",
          path: path.join(dir, "claude-projects"),
          file_pattern: "*.jsonl",
        }),
        TranscriptSourceSchema.parse({
          name: "workbuddy",
          path: wbDir,
          file_pattern: "*.jsonl",
          role_paths: ["speaker"],
          user_roles: ["me"],
          assistant_roles: ["bot"],
          content_paths: ["body.markdown"],
        }),
      ],
    },
  };

  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  return { dir, agyFile, ccFile, wbDir, wbFile, config, db };
}

describe("Declarative Transcript Ingestor, Batch Cursor & AI --discover (Issue #9)", () => {
  it("parses real Antigravity USER_EXPLICIT/MODEL, custom WorkBuddy schema, strips isMeta & <environment_context>, redacts secrets, and advances cursors", async () => {
    const { agyFile, config, db } = setupTranscriptEnv();
    const originalAgyContent = fs.readFileSync(agyFile, "utf-8");

    const dry = await ingestTranscripts(config, db, { dryRun: true });
    expect(dry.filesDiscovered).toBe(3);
    expect(dry.filesProcessed).toBe(3);
    expect(dry.turnsParsed).toBe(5); // 2 agy + 2 cc (1 isMeta skipped) + 1 workbuddy
    expect(dry.redactedSecrets).toBeGreaterThanOrEqual(1);
    expect(db.listTranscriptCursors().length).toBe(0);

    const seenPrompts: string[] = [];
    const mockLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        const user = messages[1]?.content ?? "";
        seenPrompts.push(user);

        if (system.includes("You are HarvesterAgent")) {
          // Verify secrets, isMeta, tool_result, and <environment_context> NEVER reach LLM
          expect(user).not.toContain("sk-1234567890abcdef123456");
          expect(user).not.toContain("META_ROW_MUST_BE_SKIPPED_COMPLETELY");
          expect(user).not.toContain("environment_context");
          expect(user).not.toContain("CWD=/secret/path");
          expect(user).not.toContain("HUGE_NOISE_TOOL_OUTPUT_SHOULD_BE_DROPPED");

          if (user.includes("claude.cmd")) {
            return schema.parse({
              type: "final",
              thought: "extracted Antigravity pitfall",
              result: {
                proposals: [
                  {
                    cardType: "pitfall",
                    title: "Windows 下调用 claude/codex CLI 须探测 .cmd 并走 stdin",
                    body: "Windows 全局 npm CLI 为 .cmd 包装脚本，须使用 shell:true 探测 .cmd 并通过 stdin 传入 prompt。",
                    tags: ["windows", "cli"],
                    rationale: "来自真实 Antigravity 会话",
                  },
                ],
                personalSignals: [],
              },
            });
          }
          if (user.includes("不要写空壳实现")) {
            return schema.parse({
              type: "final",
              thought: "extracted preference signal",
              result: {
                proposals: [],
                personalSignals: ["沟通偏好直给结论与真实架构权衡，反感空壳实现"],
              },
            });
          }
          return schema.parse({
            type: "final",
            thought: "none",
            result: { proposals: [], personalSignals: [] },
          });
        }

        if (system.includes("You are DistillerAgent")) {
          return schema.parse({
            type: "final",
            thought: "distill draft",
            result: {
              shouldPropose: true,
              trigger: "对话记录自动提炼个人原则",
              markdown: "# 个人原则摘要\n- 沟通直给结论与真实权衡，拒绝空壳实现。\n",
            },
          });
        }

        throw new Error(`Unexpected LLM call: ${system.slice(0, 60)}`);
      },
    };

    const run1 = await ingestTranscripts(config, db, { llm: mockLlm });
    expect(run1.filesProcessed).toBe(3);
    expect(run1.turnsParsed).toBe(5);
    expect(run1.draftIds.length).toBe(1);
    expect(run1.distillationDraftVersion).toBe(1);
    expect(listDrafts(config).length).toBe(1);
    expect(fs.readFileSync(agyFile, "utf-8")).toBe(originalAgyContent);

    // Confirm custom workbuddy content was actually parsed and sent to HarvesterAgent
    expect(seenPrompts.some((p) => p.includes("WorkBuddy 记录"))).toBe(true);

    // Second run with no new bytes -> 0 files processed
    const run2 = await ingestTranscripts(config, db, { llm: mockLlm });
    expect(run2.filesProcessed).toBe(0);
  });

  it("processes >40 turns across multiple batches without ever dropping turn 41+", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-batch-test-"));
    const vault = path.join(dir, "vault");
    fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

    const logDir = path.join(dir, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const lines: string[] = [];
    for (let i = 1; i <= 85; i++) {
      lines.push(
        JSON.stringify({
          role: i % 2 === 1 ? "user" : "assistant",
          content: `TURN_MARKER_${i}_CONTENT_FOR_BATCH_VERIFICATION`,
        }),
      );
    }
    fs.writeFileSync(path.join(logDir, "long.jsonl"), `${lines.join("\n")}\n`, "utf-8");

    const config: MnemosConfig = {
      vault: {
        root: vault,
        allowlist: ["02-Notes"],
        auto_moc_file: "_INDEX.md",
        routing: { pitfall: "02-Notes/Troubleshooting" },
      },
      drafts_dir: path.join(dir, ".mnemos-drafts"),
      draft_ttl_days: 14,
      state_dir: path.join(dir, ".mnemos-state"),
      graph: { host: "127.0.0.1", port: 18765, max_nodes: 2000 },
      evolution_service: {
        executor: "api",
        base_url: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        api_key_env: "MNEMOS_LLM_API_KEY",
        evaluator: "builtin",
        auto_promote_after: 3,
      },
      transcripts: {
        enabled: true,
        max_sessions_per_run: 5,
        turns_per_batch: 40,
        max_tokens_per_run: 0,
        max_llm_calls: 0,
        sources: [TranscriptSourceSchema.parse({ name: "long", path: logDir })],
      },
    };
    const db = new StateDB(config);

    const harvestedBatches: string[] = [];
    const batchLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        harvestedBatches.push(messages[1]?.content ?? "");
        return schema.parse({ type: "final", thought: "ok", result: { proposals: [], personalSignals: [] } });
      },
    };

    const summary = await ingestTranscripts(config, db, { llm: batchLlm });
    expect(summary.turnsParsed).toBe(85);
    expect(summary.batchesProcessed).toBe(3); // 40 + 40 + 5
    expect(harvestedBatches[0]).toContain("TURN_MARKER_1_");
    expect(harvestedBatches[1]).toContain("TURN_MARKER_41_");
    expect(harvestedBatches[2]).toContain("TURN_MARKER_85_");
  });

  it("infers declarative TranscriptSource config for unknown client via AI --discover (redacting sample secrets first)", async () => {
    const { wbDir } = setupTranscriptEnv();
    let sampleSeen = "";
    const discoverLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        sampleSeen = messages[1]?.content ?? "";
        return schema.parse({
          name: "workbuddy",
          path: wbDir,
          file_pattern: "*.jsonl",
          role_paths: ["speaker"],
          user_roles: ["me"],
          assistant_roles: ["bot"],
          content_paths: ["body.markdown"],
          skip_if_truthy: ["isMeta"],
          strip_tags: ["environment_context"],
        });
      },
    };

    const res = await inferTranscriptSourceConfig(wbDir, discoverLlm);
    expect(res.inferredByLLM).toBe(true);
    expect(sampleSeen).toContain("speaker");
    expect(res.source.role_paths).toEqual(["speaker"]);
    expect(res.source.content_paths).toEqual(["body.markdown"]);
  });

  it("preserves short user corrections, skips pure filler, head/tail truncates long code blocks, and splits batches by char budget (Issue #11)", () => {
    const bigMiddle = "x".repeat(1200);
    const chunk = [
      JSON.stringify({ role: "user", content: "好的" }),
      JSON.stringify({ role: "user", content: "ok!" }),
      JSON.stringify({ role: "user", content: "别自动推送" }),
      JSON.stringify({ role: "user", content: "不要用 &&" }),
      JSON.stringify({
        role: "assistant",
        content: `\`\`\`ts\nfunction criticalInit() {\n${bigMiddle}\nthrow new Error("EACCES_TAIL_ROOT_CAUSE");\n}\n\`\`\``,
      }),
    ].join("\n") + "\n";

    const src = TranscriptSourceSchema.parse({ name: "test", path: "/tmp" });
    const { turns } = parseAndDenoiseTranscript(chunk, 0, src);

    // Pure filler ("好的", "ok!") skipped; short corrections ("别自动推送", "不要用 &&") preserved!
    expect(turns.length).toBe(3);
    expect(turns[0]?.text).toBe("别自动推送");
    expect(turns[1]?.text).toBe("不要用 &&");

    // Long code block keeps BOTH head signature and tail root cause
    expect(turns[2]?.text).toContain("function criticalInit()");
    expect(turns[2]?.text).toContain("EACCES_TAIL_ROOT_CAUSE");
    expect(turns[2]?.text).toContain("[omitted ");

    // headTailTruncate sanity + char-budget batching
    expect(headTailTruncate("short", 100)).toBe("short");
    const batches = chunkTurnsByBudget(turns, 40, 120);
    expect(batches.length).toBeGreaterThanOrEqual(2);
    expect(batches.reduce((sum, b) => sum + b.length, 0)).toBe(turns.length);
  });

  it("supports unlimited max_sessions_per_run=0, emits live progress, and pauses cleanly with saved cursor on token/call budget limit (Issue #13)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-budget-test-"));
    const vault = path.join(dir, "vault");
    fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });
    const logDir = path.join(dir, "logs");
    fs.mkdirSync(logDir, { recursive: true });

    for (let i = 1; i <= 3; i++) {
      fs.writeFileSync(
        path.join(logDir, `s${i}.jsonl`),
        JSON.stringify({ role: "user", content: `Session ${i} durable pitfall note about WAL` }) + "\n",
        "utf-8",
      );
    }

    const config: MnemosConfig = {
      vault: {
        root: vault,
        allowlist: ["02-Notes"],
        auto_moc_file: "_INDEX.md",
        routing: { pitfall: "02-Notes/Troubleshooting" },
      },
      drafts_dir: path.join(dir, ".mnemos-drafts"),
      draft_ttl_days: 14,
      state_dir: path.join(dir, ".mnemos-state"),
      graph: { host: "127.0.0.1", port: 18765, max_nodes: 2000 },
      evolution_service: {
        executor: "api",
        base_url: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        api_key_env: "MNEMOS_LLM_API_KEY",
        evaluator: "builtin",
        auto_promote_after: 3,
      },
      transcripts: {
        enabled: true,
        max_sessions_per_run: 0, // unlimited!
        turns_per_batch: 40,
        max_tokens_per_run: 1000,
        max_llm_calls: 0,
        sources: [TranscriptSourceSchema.parse({ name: "budget", path: logDir })],
      },
    };
    const db = new StateDB(config);

    let callCount = 0;
    const meteredLlm: LLMPort = {
      async completeJson<T>(_messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        callCount += 1;
        return schema.parse({ type: "final", thought: "ok", result: { proposals: [], personalSignals: [] } });
      },
      getUsageStats() {
        return {
          calls: callCount,
          promptTokens: callCount * 400,
          completionTokens: callCount * 200,
          totalTokens: callCount * 600,
        };
      },
    };

    const progressLines: string[] = [];
    // Run 1: after 2 calls = 1200 tokens >= 1000 budget -> stops cleanly after 2 files!
    const r1 = await ingestTranscripts(config, db, {
      llm: meteredLlm,
      onProgress: (m) => progressLines.push(m),
    });
    expect(r1.stoppedByBudget).toBe(true);
    expect(r1.filesProcessed).toBe(2);
    expect(r1.tokenUsage.totalTokens).toBe(1200);
    expect(progressLines.some((l) => l.includes("pending=3"))).toBe(true);
    expect(progressLines.some((l) => l.includes("paused cleanly"))).toBe(true);

    // Run 2: resumes from saved cursor and finishes the remaining 1 file!
    const r2 = await ingestTranscripts(config, db, { llm: meteredLlm });
    expect(r2.stoppedByBudget).toBe(false);
    expect(r2.filesPending).toBe(1);
    expect(r2.filesProcessed).toBe(1);
  });
});
