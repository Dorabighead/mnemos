import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("SKILL.md integrity (T07)", () => {
  const rootDir = path.resolve(import.meta.dirname, "..", "..", "..");
  const skillFiles = [
    path.join(rootDir, "skills", "memory-recall", "SKILL.md"),
    path.join(rootDir, "skills", "memory-feedback", "SKILL.md"),
  ];

  it("contains valid UTF-8 with no garbled characters and matches real MCP parameter names", () => {
    for (const fp of skillFiles) {
      const content = fs.readFileSync(fp, "utf-8");
      expect(content.startsWith("\uFEFF")).toBe(false);
      expect(content).not.toContain("\uFFFD");
      expect(content).not.toContain("鈥");
      expect(content).not.toContain("recall_id");
      expect(content).not.toContain("card_id");
    }
    const feedbackDoc = fs.readFileSync(skillFiles[1]!, "utf-8");
    expect(feedbackDoc).toContain("cardId");
    expect(feedbackDoc).toContain("knowledge.read");
  });
});
