import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MnemosConfig } from "@mnemos/shared";
import { StateDB, scanVaultAndDrafts } from "@mnemos/core";
import { buildMcpServer } from "../src/index.js";

function setupMcp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-mcp-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, "02-Notes", "Troubleshooting", "c1.md"),
    "---\ncard_id: c1\ntitle: MCP 因果归因测试卡\ncard_type: pitfall\n---\n用于验证先 read 后 report_outcome。\n",
    "utf-8",
  );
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
  };
  const db = new StateDB(config);
  scanVaultAndDrafts(config, db);
  const { handlers } = buildMcpServer(config, db, false);
  return { config, db, handlers };
}

describe("@mnemos/mcp causal feedback (T06)", () => {
  it("ignores report_outcome if card was not recently read, then applies after knowledge.read", async () => {
    const { db, handlers } = setupMcp();

    const reportTool = handlers.get("feedback.report_outcome")!;
    const readTool = handlers.get("knowledge.read")!;

    // 1. Report before reading -> applied: false, Q unchanged
    const r1Raw = await reportTool({ cardId: "c1", reward: 1, evidence: "blind report" });
    const r1 = JSON.parse(r1Raw.content[0]!.text) as { applied: boolean; reason?: string; qValue: number };
    expect(r1.applied).toBe(false);
    expect(r1.reason).toBe("card_not_recently_read");
    expect(db.getCard("c1")?.qValue).toBe(0);
    expect(db.getCard("c1")?.recallCount).toBe(0);

    // 2. Call knowledge.read -> increments recall_count & logs recall_events
    const readRaw = await readTool({ cardId: "c1" });
    const readCard = JSON.parse(readRaw.content[0]!.text) as { cardId: string; recallCount: number };
    expect(readCard.cardId).toBe("c1");
    expect(readCard.recallCount).toBe(1);
    expect(db.getCard("c1")?.recallCount).toBe(1);

    // 3. Report after reading -> applied: true, Q updated
    const r2Raw = await reportTool({ cardId: "c1", reward: 1, evidence: "helped fix bug" });
    const r2 = JSON.parse(r2Raw.content[0]!.text) as { applied: boolean; qValue: number };
    expect(r2.applied).toBe(true);
    expect(r2.qValue).toBeGreaterThan(0);
    expect(db.getCard("c1")?.qValue).toBeGreaterThan(0);
  });
});
