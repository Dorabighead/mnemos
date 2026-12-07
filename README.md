<div align="center">

# 🧠 mnemos

**File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools**

*面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座*

**English** | [简体中文](README_CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

---

## ✨ Why `mnemos`?

`mnemos` (from *Mnemosyne*, the Greek goddess of memory) turns your existing Markdown / Obsidian vault and verified AI coding sessions into a **shared, zero-lock-in, poisoning-resistant memory hub** accessible from **any MCP-capable AI tool** (Antigravity, Claude Code, Cursor, Codex, Windsurf).

| Dimension | Traditional Vector-Only RAG | IDE-Locked Memory Plugins | GPU RL Memory Frameworks | **`mnemos` (This Project)** |
| :--- | :--- | :--- | :--- | :--- |
| **Source of Truth** | Opaque vector DB | Proprietary IDE store | Model weights / GPU checkpoints | **Plain Markdown + JSONL** (SQLite WAL is rebuildable cache) |
| **Existing Vault** | Chunks & loses links | Often forces layout | N/A | **Zero refactoring** (strict read-only allowlist mount) |
| **Cross-IDE Portability** | Custom glue per tool | Single IDE only | Training-time only | **MCP (`stdio` default) + Portable `SKILL.md`** |
| **Extra LLM API Key** | Required for summaries | Often required | GPU cluster required | **Zero LLM API key on core path** (host AI distills, `mnemos` validates deterministically) |
| **Anti-Poisoning (ASI06)** | Vulnerable to indirect injection | Vulnerable to *MemoryTrap* | Research-only | **Anti-spoofing `draft` quarantine (14d TTL) + secret redaction + tool-output isolation** |

---

## 🏗️ Single-Repo, Dual-Agent Architecture

`mnemos` separates **reading your vault** from **compiling new learnings** into two decoupled agents sharing a single SSOT contract (`contracts/`) and local-disk SQLite WAL index (`store/`):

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
    TOOLS -->|"propose_card / confirm_card / supersede_card"| FA
    KA -->|"Read-Only"| VAULT
    KA -->|"Read-Only"| CWIKI
    KA <--> DB
    FA -->|"draft (14d TTL) -> active + git commit"| CWIKI
    FA <--> DB
```

- **Part 1 — `knowledge_agent` (Read Path)**: Allowlist SHA-256 incremental scanning (local watcher + configurable schedule), `jieba` + weighted SQLite FTS5 BM25 (`title 5x / tags 3x / body 1x`) with optional `sqlite-vec` + RRF ($k=60$) graceful fallback, and read-only **Knowledge MCP**.
- **Part 2 — `feedback_agent` (Controlled Write Path)**: Accepts structured feedback from any AI tool via **Feedback MCP**, runs deterministic secret redaction and untrusted tool-output rejection, defaults all proposals to `draft` (anti-spoofing), suggests `[[wikilinks]]` and detects conflicts, and commits Zep-style bitemporal Markdown cards to an isolated `compiled-wiki` Git repo under `filelock`.

---

## 🛠️ Complete MCP Tool Catalog (10 Tools)

| Server | Tool | Description |
| :--- | :--- | :--- |
| **Knowledge MCP** *(Read-Only)* | `knowledge.search` | `jieba` + FTS5 BM25 (+ optional RRF vector) search; excludes `draft`/`superseded`/`archived` by default |
| | `knowledge.read` | Read canonicalized allowlisted note or card (path-traversal & symlink protected) |
| | `knowledge.traverse` | 1–2 hop `[[wikilink]]` graph traversal over `doc_index` |
| | `knowledge.list` | List indexed notes/cards filtered by `source_kind`, `status`, or `tag` |
| | `knowledge.status` | Index counts, last scan timestamp, and vector fallback health |
| **Feedback MCP** *(Controlled Write)* | `feedback.propose_card` | Sanitize & write a new `draft` card to `compiled-wiki`; returns suggested links & potential conflicts |
| | `feedback.confirm_card` | Promote `draft` → `active` with verified local Git proof or explicit user `/keep` confirmation |
| | `feedback.supersede_card` | Non-destructively mark old card `superseded` (`valid_until`) and link new card via `supersedes` |
| | `feedback.list_drafts` | Inspect pending `draft` cards and remaining 14-day TTL |
| | `feedback.log_feedback` | Record redacted human `+1`/`-1` feedback into `traces.jsonl` and `state.db` |

---

## 🚀 Cross-Tool Integration (MCP + Portable Skills)

### 1. Universal `mcpServers` Configuration (`stdio` Default — Zero Open Ports)
Works identically across **Antigravity, Claude Code, Cursor, Codex, and Windsurf**:

```json
{
  "mcpServers": {
    "mnemos-knowledge": {
      "command": "mnemos",
      "args": ["serve", "knowledge"]
    },
    "mnemos-feedback": {
      "command": "mnemos",
      "args": ["serve", "feedback"]
    }
  }
}
```

### 2. Portable Skills (Agent-Side Orchestration)
- **[`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md)**: Instructs any AI tool to call `knowledge.search` / `knowledge.read` before planning or debugging.
- **[`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md)**: Instructs any AI tool to call `feedback.propose_card` only after verified tests, commits, or explicit user acceptance—never pasting raw untrusted tool dumps.

### 3. Bitemporal Compiled Card Example (`compiled-wiki/cards/*.md`)

```yaml
---
id: "kb-20261207-a1b2c3"
title: "SQLite FTS5 requires jieba pre-tokenization for Chinese recall"
status: "active"                           # draft | active | superseded | archived
recorded_at: "2026-12-07T16:00:00+08:00"   # Zep T' axis (ingestion time)
valid_from: "2026-12-07"                   # Zep T axis (reality validity)
valid_until: null
supersedes: null
confidence: "confirmed"                    # weak | verified | confirmed
provenance:
  acceptance_signal: "user_keep"
  verified_commands: ["pytest tests/test_scanner_and_fts.py"]
tags: ["sqlite", "fts5", "chinese-nlp"]
---
```

---

## 📖 Research Papers, Algorithms & Standards Cited

Every design decision in `mnemos` is grounded in verified papers and engineering specifications—and we explicitly document what was **evaluated and excluded** to keep the system honest and lightweight:

| Reference | Authors / Source | What `mnemos` Adopts (and Its Engineering Boundary) |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu et al., *NeurIPS 2025* ([agiresearch/A-mem](https://github.com/agiresearch/A-mem)) | Zettelkasten atomic cards, dynamic bidirectional `[[wikilinks]]`, and cross-note memory evolution—wrapped in our own anti-poisoning gate. |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen et al. ([getzep/graphiti](https://github.com/getzep/graphiti)) | **Bitemporal model** ($T$ validity `valid_from`/`valid_until` vs $T'$ `recorded_at`) and non-destructive `supersedes` chains, implemented on plain Markdown + SQLite without Neo4j. |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming et al. (2026); Karpathy's *LLM Wiki* pattern | Incremental Markdown wiki compilation with `index.md`, append-only `log.md`, and an Error Book—adapted from static corpora to gated collaboration artifacts. |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | CEGAR-inspired *Compile → Evaluate → Refine* diagnostic probes. Because reported cost is ~50 min / \$1–2 per topic, strictly relegated to **opt-in offline batch audits**. |
| **Reciprocal Rank Fusion (RRF)** | Cormack, Clarke & Büttcher, *ACM SIGIR 2009* | Score-free hybrid rank fusion $\sum \frac{1}{k + \text{rank}_r(d)}$ ($k=60$) combining BM25 and optional `sqlite-vec` rankings. |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009); SQLite FTS5 | Application-layer `jieba.cut_for_search()` pre-tokenization solving SQLite `unicode61`'s zero-recall bug on Chinese text. |
| **OWASP ASI06 (2026)** | OWASP Top 10 for Agentic Applications; Cisco *MemoryTrap* | Threat model driving read-only vault mounting, untrusted tool-output isolation, anti-spoofing `draft` 14-day TTL, and secret redaction. |
| **MCP Security Spec & SQLite WAL** | [modelcontextprotocol.io](https://modelcontextprotocol.io/specification); [sqlite.org/wal.html](https://www.sqlite.org/wal.html) | `stdio` default; optional HTTP enforces `127.0.0.1` + `Origin 403` + Bearer Token; `state.db` restricted to pure local disk (no OneDrive/network shares). |

> **Explicitly Excluded in MVP** (details in [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md)): **ReAPO** (`Nghi-Dao/ReAPO`, RLVR on `verl`), **MemRSI** (`arXiv:2611.36706`, SFT + SC-GRPO GPU training), **ReMe** (`agentscope-ai/ReMe`, DRY overlap with `compiled-wiki`), and **AgentScope 2.0 / Ray** (heavyweight runtime overhead).

---

## 📚 Full Documentation

- **[Technical Specification (English)](docs/technical-specification.md)** | **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)** — Feasibility audit, Pydantic schemas, SQLite WAL + FTS5 DDL, MCP tool contracts, CLI commands, and Stage 0–3 acceptance gates.
- **[Architecture & Engineering Diagrams](docs/architecture.md)** — Dual-agent topology, end-to-end sequence diagram, DRY class diagram, and card lifecycle state machine.
- **[Algorithms, Papers & BibTeX](docs/algorithms-and-papers.md)** — Deep dive into BM25/Jieba/RRF, A-MEM, Zep, LLM-Wiki, WiCER, exclusion rationale, and BibTeX entries.
- **[Security, Storage & Host Integration](docs/security-and-mcp.md)** — OWASP ASI06 defenses, 3-layer MCP hardening, and local-disk WAL guarantees.
- **[Configuration Template](config.example.yaml)** — Zero-privacy placeholder config with allowlist mounting and customizable `schedule` habits.

---

## 🗺️ Roadmap

- [x] **Stage 0 (Design, Feasibility Audit & Specs)**: Verified architecture, dual-agent boundaries, paper citations, anti-spoofing security model, and portable `SKILL.md` contracts.
- [ ] **Stage 1 (`knowledge_agent`)**: `MountSpec` allowlist scanner, `jieba` + FTS5 BM25, optional `sqlite-vec` RRF fallback, and Knowledge MCP (`stdio` + optional HTTP).
- [ ] **Stage 2 (`feedback_agent`)**: Feedback MCP (`propose_card` / `confirm_card` / `supersede_card`), `Sanitizer`, `SignalGate`, `filelock` Git commits to `compiled-wiki`, and CLI `inbox` / `keep` / `rollback`.
- [ ] **Stage 3 (Maintenance & Optional Extensions)**: 14-day `draft` TTL sweep, A-MEM cross-note maintenance, optional WiCER batch audit, and optional code-graph integration.

## 📄 License

[MIT](LICENSE) © 2026 Dorabighead
