import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Card, MnemosConfig } from "@mnemos/shared";
import {
  StateDB,
  applyMemRLRerank,
  buildGraphPayload,
  distillMarkdownWithLLM,
  findShortestPath,
  isCloudSyncPath,
  recordCardFeedback,
  rrfScore,
  updateMemRLQValue,
  weaveSemanticEdges,
  type LLMPort,
} from "../src/index.js";

function makeTempConfig(): MnemosConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-ts-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(vault, { recursive: true });
  return {
    vault: {
      root: vault,
      allowlist: ["01-Projects", "02-Notes"],
      auto_moc_file: "_INDEX.md",
      routing: { pitfall: "02-Notes/Troubleshooting" },
    },
    drafts_dir: path.join(dir, ".mnemos-drafts"),
    draft_ttl_days: 14,
    state_dir: path.join(dir, ".mnemos-state"),
    graph: { host: "127.0.0.1", port: 8765, max_nodes: 2000 },
    evolution_service: {
      executor: "api",
      base_url: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      api_key_env: "MNEMOS_LLM_API_KEY",
      evaluator: "builtin",
      auto_promote_after: 3,
    },
  };
}

function makeCard(id: string, title: string, cardType: Card["cardType"] = "pitfall"): Card {
  const now = "2026-12-08T00:00:00Z";
  return {
    cardId: id,
    title,
    cardType,
    status: "active",
    visibility: "public",
    filePath: `/vault/${id}.md`,
    relPath: `02-Notes/${id}.md`,
    contentHash: "abc",
    body: `${title} body content`,
    tags: [cardType],
    provenance: {},
    qValue: 0,
    recallCount: 0,
    validFrom: now,
    validTo: null,
    supersedesId: null,
    derivedFrom: [],
    createdAt: now,
    updatedAt: now,
    sourceZone: "vault",
  };
}

describe("@mnemos/core", () => {
  it("detects cloud sync paths and initializes WAL SQLite", () => {
    expect(isCloudSyncPath("C:/Users/me/OneDrive/.mnemos-state")).toBe(true);
    const cfg = makeTempConfig();
    const db = new StateDB(cfg);
    expect(db.getJournalMode().toLowerCase()).toBe("wal");
  });

  it("computes MemRL Q-value and RRF scores accurately", () => {
    const q1 = updateMemRLQValue(0, 1.0);
    expect(q1).toBe(0.2);
    expect(applyMemRLRerank(10, 1.0)).toBe(13);
    expect(rrfScore([1, 2])).toBeCloseTo(1 / 61 + 1 / 62, 6);
  });

  it("weaves AI semantic edges via LLMPort, finds shortest path, and harvests feedback", async () => {
    const cfg = makeTempConfig();
    const db = new StateDB(cfg);
    const c1 = makeCard("c1", "SQLite 写锁冲突");
    const c2 = makeCard("c2", "WAL + BEGIN IMMEDIATE 规范", "architecture");
    const c3 = makeCard("c3", "前端图谱实时推送", "workflow");
    db.upsertCard(c1);
    db.upsertCard(c2);
    db.upsertCard(c3);

    const mockLlm: LLMPort = {
      async completeJson(_messages, schema) {
        return schema.parse({
          relations: [
            {
              targetId: "c1",
              edgeType: "solves",
              confidence: 0.92,
              reason: "WAL 与 BEGIN IMMEDIATE 直接解决了多线程写锁死锁",
            },
          ],
        });
      },
    };

    const aiEdges = await weaveSemanticEdges(mockLlm, c2, [c1, c3]);
    expect(aiEdges).toHaveLength(1);
    expect(aiEdges[0]?.edgeType).toBe("solves");
    db.upsertEdges(aiEdges);
    db.upsertEdges([
      {
        source: "c2",
        target: "c3",
        edgeType: "depends_on",
        weight: 1.5,
        confidence: 0.9,
        label: "depends_on",
        reason: "前端依赖后端 WAL 并发读",
        aiGenerated: true,
        feedbackScore: 0,
        createdAt: "2026-12-08T00:00:00Z",
      },
    ]);

    const graph = buildGraphPayload(cfg, db, { includeDrafts: true, includeSuperseded: true });
    expect(graph.stats.nodeCount).toBe(3);
    expect(graph.stats.aiEdgeCount).toBe(2);
    expect(findShortestPath(graph.edges, "c1", "c3")).toEqual(["c1", "c2", "c3"]);

    const fb = recordCardFeedback(cfg, db, "c1", -1.0, "outdated");
    expect(fb.harvested).toBe(true);
    expect(fb.qValue).toBe(-0.2);
  });

  it("supports abstract distillation draft -> review -> accept and paginated history", async () => {
    const cfg = makeTempConfig();
    const db = new StateDB(cfg);
    const mockLlm: LLMPort = {
      async completeJson(_messages, schema) {
        return schema.parse({
          trigger: "抽象原则更新",
          markdown: "# 个人原则摘要\n\n- **结构克制**：追求简洁高内聚。\n- **审美纯粹**：排斥冗余装饰。",
        });
      },
    };
    const res = await distillMarkdownWithLLM(mockLlm, "", "喜欢极简克制");
    const draft = db.appendDistillationVersion({
      status: "draft",
      trigger: res.trigger,
      markdown: res.markdown,
    });
    expect(draft.status).toBe("draft");
    expect(db.getDistillationPage(1, 1).latest).toBeNull();
    expect(db.getDistillationPage(1, 1).pendingDraft?.version).toBe(draft.version);

    db.acceptDistillationDraft(draft.version);
    const page = db.getDistillationPage(1, 1);
    expect(page.latest?.version).toBe(draft.version);
    expect(page.pendingDraft).toBeNull();
    expect(page.total).toBe(1);
  });
});
