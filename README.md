# mnemos

> **File-native, MCP-first memory and feedback-driven knowledge engine for all AI coding tools.**

`mnemos` (from *Mnemosyne*) is a lightweight, local-first, open-source knowledge and feedback hub built around **Markdown as the source of truth**, **JSONL for auditable traces**, and **SQLite WAL as a rebuildable index**.

It connects **any MCP-capable AI tool** (Antigravity, Claude Code, Cursor, Codex, Windsurf) to your existing Markdown / Obsidian vault **without modifying or reorganizing your folders**, while compiling verified answers and accepted artifacts into a separate, provenance-tracked `compiled-wiki` repository.

---

## Why `mnemos`?

1. **Zero Vault Lock-In & Zero Refactoring**: Mount your existing Markdown / Obsidian vault **read-only** via an explicit glob allowlist. No forced folder renames, no hidden files injected into your notes.
2. **One Repo, Two Decoupled Agents**:
   - **`knowledge_agent` (Read Path)**: Incremental SHA-256 vault scanner (scheduled or file-watched), `jieba` + SQLite FTS5 BM25 (with optional `sqlite-vec` hybrid RRF fallback), and a hardened read-only **Knowledge MCP** server.
   - **`feedback_agent` (Controlled Write Path)**: Accepts feedback/summaries from *any* AI tool via **Feedback MCP**, enforces OWASP ASI06 anti-poisoning rules (`draft` 14-day TTL + secret redaction + tool-output isolation), and compiles verified knowledge with bitemporal metadata (`recorded_at`, `valid_from`, `supersedes`) into an isolated `compiled-wiki` Git repo.
3. **MCP + Skills First (Cross-Tool Universal)**: Rather than coupling core logic to a single IDE's hooks, `mnemos` pairs standardized **MCP servers** with portable **`SKILL.md`** instructions so every AI assistant knows when to recall prior knowledge and when to propose feedback cards.

---

## Architecture Overview

```text
+-------------------------------------------------------------------+
|  Any AI Tool (Antigravity / Claude Code / Cursor / Codex)         |
|  - Portable Skills: skills/memory-recall & skills/memory-feedback |
+-----------------------------+-------------------------------------+
                              | MCP (127.0.0.1 + Origin + Token)
          +-------------------+-------------------+
          v                                       v
+--------------------+                  +--------------------+
|  knowledge_agent   |                  |   feedback_agent   |
|  (Read-Only Path)  |                  | (Controlled Write) |
| - MountSpec        |                  | - SignalGate       |
| - Scanner/Watcher  |                  | - Sanitizer        |
| - FTS5 + Vec (RRF) |                  | - Bitemporal Wiki  |
+---------+----------+                  +---------+----------+
          |                                       |
          +-------------------+-------------------+
                              v
+-------------------------------------------------------------------+
|  Shared SSOT Core (contracts/ + SQLite WAL state.db)              |
|  - User Vault (Read-Only)  |  compiled-wiki (Isolated Git Repo)   |
|  - traces.jsonl (Local)    |  state.db (Rebuildable Local Disk)   |
+-------------------------------------------------------------------+
```

---

## Documentation

- [Architecture & Engineering Diagrams](docs/architecture.md) — Dual-agent decoupling, DRY class diagram, SQLite ER schema, and card lifecycle state machine.
- [Algorithms & Research Foundations](docs/algorithms-and-papers.md) — Jieba + FTS5 BM25, RRF fusion, LLM-Wiki, WiCER, A-MEM, Zep bitemporal tracking, and why RL training frameworks (ReAPO / MemRSI) are excluded.
- [Security & MCP Specification](docs/security-and-mcp.md) — OWASP ASI06 (MemoryTrap) mitigations, 3-layer MCP hardening, SQLite WAL local-disk constraints, and optional host adapter notes.

## Portable Agent Skills

- [`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md) — Instructs AI tools to query `Knowledge MCP` before planning or modifying code.
- [`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md) — Instructs AI tools to propose `draft` cards via `Feedback MCP` only after verified tests, commits, or explicit user acceptance.

---

## Project Status

> **Stage 0 (Design & Documentation Complete)**: Core architecture, security model, and portable MCP + Skills contracts are documented and ready for Stage 0 local validation and implementation.

## License

[MIT](LICENSE)
