import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../src/ports/index.js";
import { StateDB } from "../src/storage/db.js";
import { listDrafts } from "../src/storage/drafts.js";
import { scanVaultAndDrafts } from "../src/storage/vault.js";
import { ingestTranscripts } from "../src/ingestion/ingestor.js";

function setupTranscriptEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-ingest-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  // 1. Antigravity transcript fixture
  const agyDir = path.join(dir, "agy-brain", "conv-1", ".system_generated", "logs");
  fs.mkdirSync(agyDir, { recursive: true });
  const agyFile = path.join(agyDir, "transcript.jsonl");
  fs.writeFileSync(
    agyFile,
    [
      JSON.stringify({
        role: "user",
        content: "排查 Windows 下 execFileSync 调 claude 报 ENOENT，临时密钥 sk-1234567890abcdef123456 别泄露",
      }),
      JSON.stringify({
        role: "assistant",
        content: "原因是 Windows npm 全局安装的 CLI 是 claude.cmd，需要用 shell:true 探测 .cmd 并通过 stdin 传 prompt。",
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 2. Claude Code transcript fixture
  const ccDir = path.join(dir, "claude-projects", "proj-a");
  fs.mkdirSync(ccDir, { recursive: true });
  const ccFile = path.join(ccDir, "session-1.jsonl");
  fs.writeFileSync(
    ccFile,
    [
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "text", text: "沟通风格请直接给结论和真实权衡，不要写空壳实现和 AI 味废话。" }],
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

  // 3. Codex transcript fixture
  const codexDir = path.join(dir, "codex-sessions");
  fs.mkdirSync(codexDir, { recursive: true });
  const codexFile = path.join(codexDir, "rollout-1.jsonl");
  fs.writeFileSync(
    codexFile,
    [
      JSON.stringify({
        payload: { role: "user", content: "记住 SQLite WAL 模式必须放本地盘，不能放网盘。" },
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
      sources: [
        { type: "antigravity", path: path.join(dir, "agy-brain") },
        { type: "claude_code", path: path.join(dir, "claude-projects") },
        { type: "codex", path: codexDir },
      ],
    },
  };

  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  return { dir, agyFile, ccFile, codexFile, config, db };
}

describe("Local AI Transcript Ingestion & Dual-Lane Harvester (Issue #7)", () => {
  it("discovers Antigravity/Claude Code/Codex logs read-only, redacts secrets before LLM, routes dual lanes, and advances byte-offset cursors incrementally", async () => {
    const { agyFile, config, db } = setupTranscriptEnv();
    const originalAgyContent = fs.readFileSync(agyFile, "utf-8");

    // 1. Dry-run previews turns & redactions without advancing cursors or calling LLM
    const dry = await ingestTranscripts(config, db, { dryRun: true });
    expect(dry.filesDiscovered).toBe(3);
    expect(dry.filesProcessed).toBe(3);
    expect(dry.turnsParsed).toBeGreaterThanOrEqual(5);
    expect(dry.redactedSecrets).toBeGreaterThanOrEqual(1);
    expect(db.listTranscriptCursors().length).toBe(0);

    // 2. Real ingest with Mock LLMPort: verify secrets were redacted BEFORE reaching LLM
    const seenPrompts: string[] = [];
    const mockLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        const user = messages[1]?.content ?? "";
        seenPrompts.push(user);

        if (system.includes("You are HarvesterAgent")) {
          // Ensure raw secret NEVER reaches the LLM & tool_result noise was stripped
          expect(user).not.toContain("sk-1234567890abcdef123456");
          expect(user).not.toContain("HUGE_NOISE_TOOL_OUTPUT_SHOULD_BE_DROPPED");

          if (user.includes("claude.cmd")) {
            return schema.parse({
              type: "final",
              thought: "extracted Windows CLI pitfall",
              result: {
                proposals: [
                  {
                    cardType: "pitfall",
                    title: "Windows 下调用 claude/codex CLI 须探测 .cmd 并走 stdin",
                    body: "Windows 全局 npm CLI 为 .cmd 包装脚本，须使用 shell:true 探测 .cmd 并通过 stdin 传入 prompt。",
                    tags: ["windows", "cli"],
                    rationale: "来自本地对话排障实录",
                  },
                ],
                personalSignals: [],
              },
            });
          }
          if (user.includes("不要写空壳实现")) {
            return schema.parse({
              type: "final",
              thought: "extracted communication preference signal",
              result: {
                proposals: [],
                personalSignals: ["沟通偏好直给结论与真实架构权衡，反感空壳实现"],
              },
            });
          }
          return schema.parse({
            type: "final",
            thought: "no extra card",
            result: { proposals: [], personalSignals: [] },
          });
        }

        if (system.includes("You are DistillerAgent")) {
          return schema.parse({
            type: "final",
            thought: "distill personal principle draft",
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
    expect(run1.draftIds.length).toBe(1);
    expect(run1.personalSignals.length).toBe(1);
    expect(run1.distillationDraftVersion).toBe(1);
    expect(listDrafts(config).length).toBe(1);
    expect(db.getDistillationPage(1, 1).pendingDraft?.version).toBe(1);
    expect(db.listTranscriptCursors().length).toBe(3);

    // Original transcript file was NEVER modified
    expect(fs.readFileSync(agyFile, "utf-8")).toBe(originalAgyContent);

    // 3. Second run with no new bytes -> processes 0 files!
    const run2 = await ingestTranscripts(config, db, { llm: mockLlm });
    expect(run2.filesProcessed).toBe(0);
    expect(run2.turnsParsed).toBe(0);

    // 4. Append new line to agyFile -> reads ONLY the appended delta!
    fs.appendFileSync(
      agyFile,
      JSON.stringify({ role: "user", content: "追加一条全新的排障经验增量记录用于验证游标。" }) + "\n",
      "utf-8",
    );
    const prevPromptCount = seenPrompts.length;
    const run3 = await ingestTranscripts(config, db, { llm: mockLlm });
    expect(run3.filesProcessed).toBe(1);
    expect(run3.turnsParsed).toBe(1);
    expect(seenPrompts[prevPromptCount]).toContain("追加一条全新的排障经验增量记录");
    expect(seenPrompts[prevPromptCount]).not.toContain("ENOENT");
  });
});
