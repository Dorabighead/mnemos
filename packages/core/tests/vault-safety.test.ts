import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MnemosConfigSchema, type MnemosConfig } from "@mnemos/shared";
import { StateDB } from "../src/storage/db.js";
import { createDraft, sanitizeText } from "../src/storage/drafts.js";
import { promoteDraftToVault, scanVaultAndDrafts } from "../src/storage/vault.js";

function setupGitVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-safety-test-"));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "02-Notes", "Troubleshooting"), { recursive: true });

  execFileSync("git", ["init"], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: vault, stdio: "ignore" });

  const existingPath = path.join(vault, "02-Notes", "Troubleshooting", "sqlite-wal-fix.md");
  fs.writeFileSync(
    existingPath,
    "---\ncard_id: card-existing\ntitle: sqlite-wal-fix\ncard_type: pitfall\n---\nORIGINAL_CONTENT_DO_NOT_OVERWRITE\n",
    "utf-8",
  );
  execFileSync("git", ["add", "."], { cwd: vault, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: vault, stdio: "ignore" });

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
  return { dir, vault, existingPath, config, db };
}

describe("Vault safety & secret redaction (T02-T04)", () => {
  it("T02: does not overwrite an existing note with the same slug on promote", () => {
    const { existingPath, config, db } = setupGitVault();
    const draft = createDraft(config, {
      action: "ADD",
      cardType: "pitfall",
      title: "sqlite-wal-fix",
      body: "New distinct pitfall content that must NOT overwrite the existing note.",
      provenance: "test-t02",
    });

    const promo = promoteDraftToVault(config, db, draft.cardId);
    expect(promo.destPath).not.toBe(existingPath);
    expect(fs.readFileSync(existingPath, "utf-8")).toContain("ORIGINAL_CONTENT_DO_NOT_OVERWRITE");
    expect(fs.existsSync(promo.destPath)).toBe(true);
    expect(fs.readFileSync(promo.destPath, "utf-8")).toContain(promo.promotedId);
  });

  it("T03: commits only touched paths and preserves foreign staged files with warning", () => {
    const { vault, config, db } = setupGitVault();
    const foreignFile = path.join(vault, "02-Notes", "unrelated-wip.md");
    fs.writeFileSync(foreignFile, "# WIP unrelated\n", "utf-8");
    execFileSync("git", ["add", "02-Notes/unrelated-wip.md"], { cwd: vault, stdio: "ignore" });

    const draft = createDraft(config, {
      action: "ADD",
      cardType: "pitfall",
      title: "distinct-new-pitfall",
      body: "Scoped git commit should never include unrelated staged files.",
      provenance: "test-t03",
    });

    const promo = promoteDraftToVault(config, db, draft.cardId) as {
      promotedId: string;
      destPath: string;
      gitCommit: string | null;
      warnings?: string[];
    };

    expect(promo.gitCommit).toBeTruthy();
    expect(promo.warnings).toContain("foreign_staged_files");

    // Verify unrelated-wip.md is STILL staged (not committed!)
    const stillStaged = execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: vault,
      encoding: "utf-8",
    });
    expect(stillStaged).toContain("unrelated-wip.md");

    // Verify latest commit only contains the promoted note
    const committedFiles = execFileSync("git", ["show", "--name-only", "--pretty=format:", "HEAD"], {
      cwd: vault,
      encoding: "utf-8",
    });
    expect(committedFiles).not.toContain("unrelated-wip.md");
    expect(committedFiles).toContain("distinct-new-pitfall.md");
  });

  it("T04: redacts password/token kv pairs, JWTs, and DB connection strings without false positives", () => {
    // 1. Key-value secrets (2 positive + 1 negative)
    const kv1 = sanitizeText("DB password=MySuperSecret123! in env");
    expect(kv1.cleaned).toContain("password=[REDACTED_SECRET]");
    expect(kv1.cleaned).not.toContain("MySuperSecret123!");

    const kv2 = sanitizeText("api_key: live_998877665544332211");
    expect(kv2.cleaned).toContain("api_key: [REDACTED_SECRET]");
    expect(kv2.cleaned).not.toContain("live_998877665544332211");

    const kvNeg = sanitizeText("Use password hashing with argon2 in auth service.");
    expect(kvNeg.cleaned).toBe("Use password hashing with argon2 in auth service.");

    // 2. JWT (2 positive + 1 negative)
    const jwt1 = sanitizeText("header eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U end");
    expect(jwt1.cleaned).toContain("[REDACTED_JWT]");
    expect(jwt1.cleaned).not.toContain("eyJhbGciOiJIUzI1Ni");

    const jwt2 = sanitizeText("eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJhdXRoMCJ9.sig_part_here_123");
    expect(jwt2.cleaned).toContain("[REDACTED_JWT]");

    const jwtNeg = sanitizeText("We validate JWT tokens using jsonwebtoken v9.");
    expect(jwtNeg.cleaned).toBe("We validate JWT tokens using jsonwebtoken v9.");

    // 3. Connection strings (2 positive + 1 negative)
    const db1 = sanitizeText("postgres://admin:p4ssw0rd@db.internal:5432/prod");
    expect(db1.cleaned).toContain("[REDACTED_CREDENTIALS]@");
    expect(db1.cleaned).not.toContain("p4ssw0rd");

    const db2 = sanitizeText("mongodb+srv://root:topsecret@cluster0.example.net/app");
    expect(db2.cleaned).toContain("[REDACTED_CREDENTIALS]@");
    expect(db2.cleaned).not.toContain("topsecret");

    const dbNeg = sanitizeText("Docs available at https://example.com/guide/postgres");
    expect(dbNeg.cleaned).toBe("Docs available at https://example.com/guide/postgres");
  });

  it("uses unified default port 18765 and surfaces git commit failure in warnings", () => {
    const parsed = MnemosConfigSchema.parse({
      vault: { root: "/tmp/v" },
      drafts_dir: "/tmp/d",
      state_dir: "/tmp/s",
    });
    expect(parsed.graph.port).toBe(18765);

    const { vault, config, db } = setupGitVault();
    // Simulate a locked .git/index.lock so git add/commit fails deterministically
    fs.writeFileSync(path.join(vault, ".git", "index.lock"), "locked", "utf-8");

    const draft = createDraft(config, {
      action: "ADD",
      cardType: "pitfall",
      title: "git-lock-warning-test",
      body: "Verify that git auto-commit failure is surfaced in warnings instead of silently swallowed.",
      provenance: "test-git-warn",
    });
    const promo = promoteDraftToVault(config, db, draft.cardId);
    expect(promo.gitCommit).toBeNull();
    expect(promo.warnings.some((w) => w.startsWith("git_commit_failed:"))).toBe(true);
  });
});
