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
import { listTraceRuns, readTraceRun } from "../src/agents/runtime.js";
import { runMultiAgentEvolution } from "../src/agents/orchestrator.js";
import { recordCardFeedback } from "../src/index.js";

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-agents-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c-bug.md"),
    [
      "---",
      "card_id: c-bug",
      "title: SQLite 并发写入报 SQLITE_BUSY 锁冲突",
      "card_type: pitfall",
      "tags: [sqlite, concurrency]",
      "---",
      "多进程同时写入 SQLite 默认 journal 模式会触发锁冲突。",
      "",
    ].join("\n"),
    "utf-8",
  );

  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c-fix.md"),
    [
      "---",
      "card_id: c-fix",
      "title: 开启 WAL 模式与 busy_timeout 消除 SQLite 死锁",
      "card_type: architecture",
      "tags: [sqlite, wal]",
      "---",
      "启用 PRAGMA journal_mode=WAL 并使用 BEGIN IMMEDIATE 写事务。",
      "",
    ].join("\n"),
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
  };

  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  return { config, db };
}

describe("Multi-Agent Self-Evolution Harness", () => {
  it("runs multi-step tool calls, Critic rejection -> Reflector self-correction, Git Gate, Distiller, and JSONL Trace", async () => {
    const { config, db } = createTestEnv();
    // Seed a negative rating so Reflector pre-check (T16) sees real work;
    // clear auto-harvested benchmark so this test deterministically exercises LLM Critic rejection -> self-correction.
    recordCardFeedback(config, db, "c-bug", -1, "lock conflict recurred");
    fs.rmSync(path.join(config.state_dir, "benchmarks"), { recursive: true, force: true });

    let reflectorRound = 0;
    let criticRound = 0;
    let sawCriticFeedbackInReflector = false;

    const scriptedLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        const user = messages[1]?.content ?? "";
        const hasObservation = messages.some((m) => m.role === "user" && m.content.startsWith("Observation from "));

        // 1. WeaverAgent
        if (system.includes("You are WeaverAgent")) {
          if (user.includes("cardId: c-bug") && !hasObservation) {
            return schema.parse({
              type: "tool_call",
              thought: "先搜索与 WAL 相关的修复卡片再决定连边",
              toolName: "search_cards",
              toolInput: { query: "WAL", limit: 5 },
            });
          }
          if (user.includes("cardId: c-bug") && hasObservation) {
            return schema.parse({
              type: "final",
              thought: "已通过工具核实 c-fix 可直接解决 c-bug",
              result: {
                relations: [
                  {
                    targetId: "c-fix",
                    edgeType: "solves",
                    confidence: 0.92,
                    reason: "WAL 与 BEGIN IMMEDIATE 直接解决 SQLite 并发锁冲突",
                  },
                ],
              },
            });
          }
          return schema.parse({
            type: "final",
            thought: "无需新增连边",
            result: { relations: [] },
          });
        }

        // 2. ReflectorAgent (Round 1 -> rejected, Round 2 -> self-corrected)
        if (system.includes("You are ReflectorAgent")) {
          if (!hasObservation) {
            reflectorRound += 1;
            if (user.includes("PREVIOUS ROUND REJECTED BY CRITIC") && user.includes("busy_timeout")) {
              sawCriticFeedbackInReflector = true;
            }
            return schema.parse({
              type: "tool_call",
              thought: "检查当前低分卡列表",
              toolName: "list_low_q_cards",
              toolInput: { limit: 5 },
            });
          }
          if (reflectorRound === 1) {
            return schema.parse({
              type: "final",
              thought: "输出第一版泛化草稿（缺少具体参数，将被 Critic 驳回）",
              result: {
                proposals: [
                  {
                    action: "ADD",
                    cardType: "pitfall",
                    title: "SQLite 并发问题初稿",
                    body: "多进程写入数据库容易锁死，建议开启并发优化配置。",
                    supersedesId: null,
                    derivedFrom: ["c-bug"],
                    rationale: "初版草稿",
                  },
                ],
              },
            });
          }
          return schema.parse({
            type: "final",
            thought: "根据 Critic 反馈补充 WAL、busy_timeout 与 BEGIN IMMEDIATE 规范",
            result: {
              proposals: [
                {
                  action: "ADD",
                  cardType: "pitfall",
                  title: "SQLite 并发锁冲突排查与 WAL 规范",
                  body: "所有本地 SQLite 状态库必须开启 PRAGMA journal_mode=WAL、busy_timeout=5000ms，并使用 BEGIN IMMEDIATE 写事务防止多进程死锁。",
                  supersedesId: null,
                  derivedFrom: ["c-bug", "c-fix"],
                  rationale: "结合 Critic 驳回意见完成自纠偏",
                },
              ],
            },
          });
        }

        // 3. CriticAgent (Round 1 rejects, Round 2 approves)
        if (system.includes("You are CriticAgent")) {
          if (!hasObservation) {
            criticRound += 1;
            return schema.parse({
              type: "tool_call",
              thought: "读取原卡核验提案是否引入回归或过于空泛",
              toolName: "read_card",
              toolInput: { cardId: "c-bug" },
            });
          }
          if (criticRound === 1) {
            return schema.parse({
              type: "final",
              thought: "提案缺少具体参数，打回重写",
              result: {
                approved: false,
                score: 0.35,
                regressions: ["缺少 busy_timeout 与事务模式细节"],
                feedback: "请补充 SQLite busy_timeout 与 BEGIN IMMEDIATE 的具体配置，不要写空泛建议。",
              },
            });
          }
          return schema.parse({
            type: "final",
            thought: "二轮修订具体可执行，无回归风险，批准合入",
            result: {
              approved: true,
              score: 0.96,
              regressions: [],
              feedback: "修订后方案清晰具体，符合工程规范。",
            },
          });
        }

        // 4. DistillerAgent
        if (system.includes("You are DistillerAgent")) {
          if (!hasObservation) {
            return schema.parse({
              type: "tool_call",
              thought: "先读取用户现有的抽象原则",
              toolName: "get_distillation",
              toolInput: {},
            });
          }
          return schema.parse({
            type: "final",
            thought: "生成高抽象度个人原则草稿",
            result: {
              shouldPropose: true,
              trigger: "多智能体自进化原则提炼",
              markdown: "# 个人原则摘要\n- 系统演进必须具备闭环校验与可回溯轨迹。\n- 宁可打回重写，不向知识库写入空泛噪音。\n",
            },
          });
        }

        throw new Error(`Unexpected LLM call: ${system.slice(0, 80)}`);
      },
    };

    const summary = await runMultiAgentEvolution(config, db, {
      llm: scriptedLlm,
      maxWeaveCards: 2,
      maxCorrectionRounds: 2,
      autoPromote: true,
      recentDistillSignals: ["坚持严格质量门禁与可回溯轨迹"],
    });

    // 1. WeaverAgent woven semantic edge
    expect(summary.wovenEdges).toBe(1);
    const edges = db.listEdges();
    expect(edges.some((e) => e.source === "c-bug" && e.target === "c-fix" && e.edgeType === "solves")).toBe(true);

    // 2. Critic -> Reflector self-correction loop verified
    expect(summary.reflectionRounds).toBe(2);
    expect(sawCriticFeedbackInReflector).toBe(true);
    expect(summary.criticVerdict.approved).toBe(true);
    expect(summary.gatePassed).toBe(true);

    // 3. Round 1 bad draft was discarded and Round 2 draft was promoted
    expect(summary.promotedIds.length).toBe(1);
    expect(listDrafts(config).length).toBe(0);
    const promoted = db.getCard(summary.promotedIds[0]!);
    expect(promoted?.title).toContain("WAL 规范");

    // 4. DistillerAgent staged a draft (status='draft', awaiting user review)
    expect(summary.distillationDraftVersion).toBe(1);
    const distillPage = db.getDistillationPage(1, 1);
    expect(distillPage.pendingDraft?.version).toBe(1);
    expect(distillPage.pendingDraft?.status).toBe("draft");

    // 5. Trace JSONL persisted and readable
    expect(fs.existsSync(summary.traceFile)).toBe(true);
    const runs = listTraceRuns(config.state_dir);
    expect(runs.some((r) => r.runId === summary.runId)).toBe(true);
    const events = readTraceRun(config.state_dir, summary.runId);
    expect(events.some((e) => e.agent === "WeaverAgent" && e.kind === "tool_call" && e.toolName === "search_cards")).toBe(true);
    expect(events.some((e) => e.agent === "CriticAgent" && e.kind === "tool_call" && e.toolName === "read_card")).toBe(true);
    expect(events.some((e) => e.agent === "Orchestrator" && e.kind === "gate")).toBe(true);
    expect(events.some((e) => e.agent === "DistillerAgent" && e.kind === "final")).toBe(true);
  });

  it("advances woven_at cursor incrementally, self-repairs malformed LLM JSON, clusters repeated pitfalls, and auto-harvests feedback signals", async () => {
    const { config, db } = createTestEnv();

    // Seed 2 more pitfall cards with shared tag 'sqlite' so total sqlite pitfalls = 3 (c-bug + p2 + p3)
    const vaultDir = path.join(config.vault.root, "02-Notes", "Troubleshooting");
    fs.writeFileSync(
      path.join(vaultDir, "p2.md"),
      "---\ncard_id: p2\ntitle: SQLite 事务超时\ncard_type: pitfall\ntags: [sqlite]\n---\n长事务阻塞写锁。\n",
      "utf-8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "p3.md"),
      "---\ncard_id: p3\ntitle: SQLite 放云盘损坏\ncard_type: pitfall\ntags: [sqlite]\n---\nWAL 放网盘会导致损坏。\n",
      "utf-8",
    );
    scanVaultAndDrafts(config, db);

    // Record 3 human feedback signals so watermarked DistillerAgent triggers automatically (T12)
    recordCardFeedback(config, db, "c-bug", 1.0, "必须有可观测轨迹与自动游标");
    recordCardFeedback(config, db, "c-fix", 1.0, "架构坚持极简解耦");
    recordCardFeedback(config, db, "p2", -1.0, "不要写空泛建议");

    const wovenCardIds: string[] = [];
    let injectedMalformedOnce = false;
    let sawTopicClusterTool = false;

    const llm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        const user = messages[1]?.content ?? "";
        const hasObs = messages.some((m) => m.role === "user" && m.content.startsWith("Observation from "));

        if (system.includes("You are WeaverAgent")) {
          const match = /cardId: ([^\n]+)/.exec(user);
          if (match?.[1] && !wovenCardIds.includes(match[1])) {
            wovenCardIds.push(match[1]);
          }
          // Inject one malformed response to verify AgentRuntime self-repair retry
          if (!injectedMalformedOnce) {
            injectedMalformedOnce = true;
            throw new Error("Simulated malformed JSON from LLM");
          }
          return schema.parse({ type: "final", thought: "done", result: { relations: [] } });
        }

        if (system.includes("You are ReflectorAgent")) {
          if (!hasObs) {
            return schema.parse({
              type: "tool_call",
              thought: "检查高频踩坑聚类",
              toolName: "list_topic_clusters",
              toolInput: { minSize: 3 },
            });
          }
          const obsMsg = messages.find((m) => m.content.startsWith("Observation from list_topic_clusters"));
          if (obsMsg && obsMsg.content.includes("sqlite")) {
            sawTopicClusterTool = true;
          }
          return schema.parse({ type: "final", thought: "no draft needed", result: { proposals: [] } });
        }

        if (system.includes("You are DistillerAgent")) {
          return schema.parse({
            type: "final",
            thought: "自动采集反馈并产出蒸馏草稿",
            result: {
              shouldPropose: true,
              trigger: "自动采集反馈信号",
              markdown: "# 个人原则摘要\n- 状态与游标必须持久化且可自愈。\n",
            },
          });
        }

        throw new Error(`Unexpected prompt: ${system.slice(0, 60)}`);
      },
    };

    // Run 1: weaves first 2 unwoven cards
    const run1 = await runMultiAgentEvolution(config, db, { llm, maxWeaveCards: 2 });
    expect(wovenCardIds.length).toBe(2);
    expect(sawTopicClusterTool).toBe(true);
    expect(run1.distillationDraftVersion).toBe(1);

    // Run 2: must weave the REMAINING 2 cards (not repeat the first 2!)
    const firstTwo = new Set(wovenCardIds);
    await runMultiAgentEvolution(config, db, { llm, maxWeaveCards: 2 });
    expect(wovenCardIds.length).toBe(4);
    expect(wovenCardIds.slice(2).every((id) => !firstTwo.has(id))).toBe(true);

    // Run 3: all 4 cards are now woven -> WeaverAgent does 0 redundant LLM calls
    await runMultiAgentEvolution(config, db, { llm, maxWeaveCards: 2 });
    expect(wovenCardIds.length).toBe(4);
  });

  it("T09, T12, T15, T16, T16b: filters hallucinated targetIds, skips Reflector when clean, guards Distiller watermark, enforces trial-promote gate, and auto-promotes repeat proposals after 3 runs", async () => {
    const { config, db } = createTestEnv();

    // Part A (T15 + T16): Clean vault -> Weaver hallucinated targetId dropped; Reflector skipped (0 LLM calls)
    let reflectorCalls = 0;
    const cleanLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        if (system.includes("You are WeaverAgent")) {
          return schema.parse({
            type: "final",
            thought: "emit hallucinated target",
            result: {
              relations: [
                {
                  targetId: "non-existent-ghost-id",
                  edgeType: "solves",
                  confidence: 0.99,
                  reason: "hallucinated edge",
                },
              ],
            },
          });
        }
        if (system.includes("You are ReflectorAgent")) {
          reflectorCalls += 1;
          return schema.parse({ type: "final", thought: "none", result: { proposals: [] } });
        }
        throw new Error(`Unexpected LLM call: ${system.slice(0, 60)}`);
      },
    };

    const cleanRun = await runMultiAgentEvolution(config, db, { llm: cleanLlm, maxWeaveCards: 2 });
    expect(cleanRun.wovenEdges).toBe(0);
    expect(reflectorCalls).toBe(0);
    expect(cleanRun.distillationDraftVersion).toBeNull();

    // Part B (T16b): Repeat proposal approved across 3 distinct runs -> auto-promotes on run 3!
    // Mark c-bug low-Q so Reflector pre-check triggers
    recordCardFeedback(config, db, "c-bug", -1, "trigger reflector");
    // Remove benchmark file so Part B tests pure repeat-promotion threshold
    fs.rmSync(path.join(config.state_dir, "benchmarks"), { recursive: true, force: true });

    const repeatLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        if (system.includes("You are WeaverAgent")) {
          return schema.parse({ type: "final", thought: "no new edges", result: { relations: [] } });
        }
        if (system.includes("You are ReflectorAgent")) {
          return schema.parse({
            type: "final",
            thought: "propose stable WAL rule",
            result: {
              proposals: [
                {
                  action: "ADD",
                  cardType: "architecture",
                  title: "SQLite WAL 统一写入规范",
                  body: "所有本地 SQLite 数据库统一开启 WAL 模式与 BEGIN IMMEDIATE 写事务，严禁放云盘。",
                  supersedesId: null,
                  derivedFrom: ["c-bug", "c-fix"],
                  rationale: "多次独立运行均建议沉淀",
                },
              ],
            },
          });
        }
        if (system.includes("You are CriticAgent")) {
          return schema.parse({
            type: "final",
            thought: "high quality proposal",
            result: { approved: true, score: 0.9, regressions: [], feedback: "ok" },
          });
        }
        throw new Error(`Unexpected LLM call: ${system.slice(0, 60)}`);
      },
    };

    const r1 = await runMultiAgentEvolution(config, db, { llm: repeatLlm, autoPromote: false });
    expect(r1.promotedIds.length).toBe(0);
    const r2 = await runMultiAgentEvolution(config, db, { llm: repeatLlm, autoPromote: false });
    expect(r2.promotedIds.length).toBe(0);
    const r3 = await runMultiAgentEvolution(config, db, { llm: repeatLlm, autoPromote: false });
    expect(r3.promotedIds.length).toBe(1);

    // Part C (T09): Critic score below 0.7 threshold is rejected even if approved=true
    const lowScoreLlm: LLMPort = {
      async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
        const system = messages[0]?.content ?? "";
        if (system.includes("You are WeaverAgent")) {
          return schema.parse({ type: "final", thought: "skip newly promoted card", result: { relations: [] } });
        }
        if (system.includes("You are ReflectorAgent")) {
          return schema.parse({
            type: "final",
            thought: "propose weak rule",
            result: {
              proposals: [
                {
                  action: "ADD",
                  cardType: "pitfall",
                  title: "弱质量提案测试",
                  body: "这是一个测试低分拦截门禁的提案正文内容。",
                  supersedesId: null,
                  derivedFrom: ["c-bug"],
                  rationale: "test",
                },
              ],
            },
          });
        }
        if (system.includes("You are CriticAgent")) {
          return schema.parse({
            type: "final",
            thought: "marginal score",
            result: { approved: true, score: 0.55, regressions: [], feedback: "borderline" },
          });
        }
        throw new Error(`Unexpected LLM call: ${system.slice(0, 60)}`);
      },
    };

    const rLow = await runMultiAgentEvolution(config, db, {
      llm: lowScoreLlm,
      maxCorrectionRounds: 1,
      autoPromote: true,
    });
    expect(rLow.criticVerdict.approved).toBe(false);
    expect(rLow.gatePassed).toBe(false);
    expect(rLow.promotedIds.length).toBe(0);
  });
});
