<div align="center">

# 🧠 mnemos

**File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools**

*面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座*

**English** | [简体中文](README_CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Status: Stage 0](https://img.shields.io/badge/Status-Design_%26_Docs-orange.svg)](#roadmap)

</div>

---

## ✨ What is `mnemos`?

`mnemos` (named after *Mnemosyne*, the Greek goddess of memory) turns your existing Markdown / Obsidian notes and verified AI coding sessions into a **shared, zero-lock-in memory layer** accessible from **any MCP-capable AI tool** (Antigravity, Claude Code, Cursor, Codex, Windsurf).

Unlike opaque vector-only RAG pipelines or IDE-locked hook plugins, `mnemos` is built on three core principles:

1. **Markdown & JSONL as Truth, SQLite as Cache**: Your notes stay plain `.md` files with YAML frontmatter and `[[wikilinks]]`. SQLite WAL (`state.db`) is strictly a rebuildable index—never a lock-in silo.
2. **Zero Vault Refactoring**: Mount your existing Obsidian / Markdown vault **strictly read-only** via an explicit allowlist (`include` globs). Your folders stay untouched.
3. **MCP + Portable Skills First**: Core read/write capabilities are exposed via hardened **MCP servers** and paired with portable **`SKILL.md`** instructions—working uniformly across every AI tool without requiring host-specific hooks.

---

## 🏗️ Single-Repo, Dual-Agent Architecture

`mnemos` separates **reading your vault** from **compiling new learnings** into two decoupled agents sharing a single SSOT schema (`contracts/`) and local SQLite WAL store (`store/`):

```mermaid
flowchart LR
    TOOLS["Any AI Tool (Antigravity / Claude Code / Cursor / Codex)"]
    SK["Portable Skills (memory-recall & memory-feedback)"]
    KA["knowledge_agent (Read-Only MCP)"]
    FA["feedback_agent (Controlled Write MCP)"]
    VAULT["User Vault (Read-Only Allowlist)"]
    CWIKI["compiled-wiki (Isolated Git Repo)"]
    DB["state.db (Local SQLite WAL + FTS5/Vec)"]

    TOOLS --- SK
    TOOLS -->|"search / read / traverse"| KA
    TOOLS -->|"propose_card / confirm_card"| FA
    KA -->|"Read-Only"| VAULT
    KA -->|"Read-Only"| CWIKI
    KA <--> DB
    FA -->|"draft (14d TTL) -> active"| CWIKI
    FA <--> DB
```

| Part | Responsibility | Storage & Permissions |
| :--- | :--- | :--- |
| **`knowledge_agent`** | Incremental SHA-256 scanning (scheduled or file-watched), `jieba` + SQLite FTS5 BM25 (with optional `sqlite-vec` RRF fallback), and read-only **Knowledge MCP** | Reads allowlisted User Vault + `compiled-wiki`; writes only rebuildable index in `state.db` |
| **`feedback_agent`** | Secret redaction, untrusted tool-output isolation (OWASP ASI06), hard/weak signal gating, bitemporal compilation (`recorded_at`, `valid_from`, `supersedes`), and **Feedback MCP** | Writes `traces.jsonl` + `state.db` locally; commits `draft`/`active` cards to isolated `compiled-wiki` Git repo |

---

## 🚀 How Portable Skills + MCP Work Together

Instead of relying on an AI model to "remember" to check memory, `mnemos` ships two portable skills:

- **[`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md)**: Guides any AI tool to call `knowledge.search` / `knowledge.read` *before* planning or modifying unfamiliar code.
- **[`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md)**: Guides any AI tool to call `feedback.propose_card` *only* after verified signals (tests/builds passing with exit code `0`, commits/PRs, or explicit user acceptance), creating a `draft` card (14-day TTL) that promotes to `active` upon hard-signal verification or `/keep`.

---

## 🔒 Security & Engineering Guarantees

- **OWASP ASI06 (MemoryTrap) Defense**: Raw tool outputs are never copied verbatim into cards; unverified proposals enter `draft` with automatic 14-day expiration.
- **3-Layer MCP Hardening**: Loopback-only (`127.0.0.1`), strict HTTP `Origin` validation (`403` on mismatch against DNS rebinding), and local Bearer token authentication.
- **SQLite WAL Safety**: `state.db` and `traces.jsonl` are restricted to pure local disks (never cloud-synced folders like OneDrive/Dropbox); only `compiled-wiki` syncs via Git.

---

## 📚 Documentation

- [Architecture & Engineering Diagrams](docs/architecture.md) — System topology, DRY class design, SQLite ER schema, and card lifecycle state machine.
- [Algorithms & Research Foundations](docs/algorithms-and-papers.md) — `jieba` + FTS5 BM25, RRF hybrid fusion, LLM-Wiki, WiCER, A-MEM, Zep bitemporal tracking, and excluded RL frameworks.
- [Security, Storage & Host Integration](docs/security-and-mcp.md) — OWASP ASI06 mitigations, 3-layer MCP hardening, and WAL constraints.
- [Configuration Template](config.example.yaml) — Pure placeholder configuration with allowlist mounting and customizable `schedule` habits.

---

## 🗺️ Roadmap

- [x] **Stage 0 (Design & Specs)**: Verified architecture, dual-agent boundaries, security model, and portable `SKILL.md` contracts.
- [ ] **Stage 1 (`knowledge_agent`)**: `MountSpec` allowlist scanner, `jieba` + FTS5 search, optional `sqlite-vec` fallback, and hardened Knowledge MCP.
- [ ] **Stage 2 (`feedback_agent`)**: Feedback MCP (`propose_card` / `confirm_card` / `supersede_card`), secret redaction, `draft` TTL sweep, and `compiled-wiki` Git commits.
- [ ] **Stage 3 (Maintenance & Optional CodeGraph)**: Low-frequency A-MEM linking, optional WiCER batch audit, and optional code-graph integration.

## 📄 License

[MIT](LICENSE) © 2026 Dorabighead
