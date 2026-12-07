<div align="center">

# 🧠 mnemos

**File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools**

*面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座*

**English** | [简体中文](README_CN.md)

[30s Walkthrough](#how-it-works-in-30-seconds) · [Architecture](#architecture) · [Quick Start](#quick-start) · [MCP Tools](#mcp-tools--cli) · [Security](#security--storage-guarantees) · [Papers](#research-papers-algorithms--standards) · [FAQ](#faq) · [Contributing](#contributing)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

> [!NOTE]
> **Project Stage — Stage 0 (Architecture, Feasibility Audit & Technical Specs Complete)**: All MCP contracts, SQLite DDL, security invariants, and portable `SKILL.md` specifications are finalized. Implementation of `knowledge_agent` (Stage 1) and `feedback_agent` (Stage 2) is next—see the [Roadmap](#roadmap) and [Technical Specification](docs/technical-specification.md).

---

## ✨ Why `mnemos`?

AI coding assistants suffer from **cross-session and cross-tool amnesia**: a pitfall you solved yesterday in Cursor is forgotten today in Antigravity or Claude Code. Existing workarounds either lock your notes into an opaque vector database, force you to reorganize your Obsidian vault, or risk **persistent memory poisoning** (OWASP ASI06 / *MemoryTrap*).

`mnemos` (named after *Mnemosyne*, the Greek goddess of memory) solves this with a local-first, zero-lock-in architecture:

| Dimension | Traditional Vector-Only RAG | IDE-Locked Memory Plugins | GPU RL Memory Frameworks | **`mnemos` (This Project)** |
| :--- | :--- | :--- | :--- | :--- |
| **Source of Truth** | Opaque vector DB | Proprietary IDE state | Model weights / checkpoints | **Plain Markdown + JSONL** (SQLite WAL is rebuildable cache) |
| **Existing Vault** | Chunks & drops wikilinks | Often forces layout changes | N/A | **Zero refactoring** (strict read-only allowlist mount) |
| **Cross-IDE Portability** | Custom glue per client | Single IDE only | Training-time only | **MCP (`stdio` default) + Portable `SKILL.md`** |
| **Extra LLM API Key** | Required for summarization | Often required | GPU cluster required | **Zero LLM API key on core path** (host AI distills, `mnemos` validates deterministically) |
| **Anti-Poisoning (ASI06)** | Vulnerable to indirect injection | Vulnerable to *MemoryTrap* | Research-only | **Anti-spoofing `draft` quarantine (14d TTL) + secret redaction + tool-output isolation** |

---

## ⚡ How It Works in 30 Seconds

1. **Recall before acting**: You open **Antigravity** or **Claude Code** on a task. Guided by `skills/memory-recall/SKILL.md`, the agent calls `knowledge.search` and retrieves active pitfalls and prior decisions from your read-only vault + `compiled-wiki`.
2. **Verify & propose**: You fix a bug and tests pass (`exit code 0`). Guided by `skills/memory-feedback/SKILL.md`, the agent calls `feedback.propose_card(...)` with structured conclusions and `provenance`.
3. **Quarantine & confirm**: `mnemos` scrubs secrets, rejects raw log dumps, auto-suggests `[[wikilinks]]`, and commits a **`draft`** card (14-day TTL) into an isolated `compiled-wiki` Git repo—never touching your original Obsidian vault. You confirm it with `mnemos keep <card_id>`.
4. **Cross-tool payoff**: Tomorrow in **Cursor** or **Codex**, `knowledge.search` immediately recalls that verified card—zero repeated debugging.

---

## 🏗️ Architecture

`mnemos` is a **single repository containing two decoupled agents** sharing one SSOT contract (`contracts/`) and a local-disk SQLite WAL index (`store/`):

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

- **Part 1 — `knowledge_agent` (Read Path)**: Explicit allowlist SHA-256 incremental scanning (local file watcher + configurable cron fallback), `jieba` pre-tokenization + weighted SQLite FTS5 BM25 (`title 5x / tags 3x / body 1x`), optional `sqlite-vec` + RRF ($k=60$) graceful fallback, and read-only **Knowledge MCP**.
- **Part 2 — `feedback_agent` (Controlled Write Path)**: Receives structured card proposals via **Feedback MCP**, runs deterministic secret redaction and untrusted tool-output rejection, enforces anti-spoofing `draft` quarantine, checks local Git commit proofs, and commits Zep-style bitemporal cards to `compiled-wiki` under `filelock`.

<details>
<summary><b>📂 Expand Planned Repository Layout</b></summary>

```text
mnemos/
├── pyproject.toml                       # Python 3.11+, pydantic, mcp, jieba, watchdog, pyyaml, filelock
├── config.example.yaml                  # Pure placeholder template (allowlist + schedule habits)
├── skills/
│   ├── memory-recall/SKILL.md           # Cross-tool recall instructions
│   └── memory-feedback/SKILL.md         # Cross-tool verified feedback instructions
├── docs/
│   ├── technical-specification.md       # Full English Agent Technical Specification
│   ├── technical-specification.zh-CN.md # Full Chinese Agent Technical Specification
│   ├── architecture.md                  # Topology, sequence, DRY class diagram & state machine
│   ├── algorithms-and-papers.md         # BM25/Jieba/RRF, A-MEM, Zep, LLM-Wiki, WiCER & BibTeX
│   └── security-and-mcp.md              # OWASP ASI06, 3-layer MCP hardening & WAL constraints
├── src/mnemos/                          # (Stage 1 & Stage 2 implementation target)
│   ├── contracts/schemas.py             # Pydantic v2 SSOT models
│   ├── store/state_db.py                # SQLite WAL + weighted FTS5 + optional sqlite-vec
│   ├── knowledge_agent/                 # mount, scanner, watcher, search, mcp_server
│   ├── feedback_agent/                  # sanitizer, signal_gate, compiler, maintenance, mcp_server
│   ├── daemon.py                        # Optional background watcher + schedule runner
│   └── cli.py                           # init / scan / recall / serve / inbox / keep / rollback / doctor
└── tests/                               # Mount security, FTS5/CJK, ASI06, MCP hardening & CLI tests
```

</details>

---

## 🚀 Quick Start

> Once Stage 1 lands, `mnemos` runs locally on Python 3.11+ with **zero external databases and zero extra LLM API keys**:

### 1. Install & Initialize

```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos

# Using uv (recommended) or pip
uv sync
# or: pip install -e .

# Optional: enable experimental sqlite-vec hybrid search
# pip install -e ".[vec]"
```

### 2. Configure Allowlist & Build Index

```bash
cp config.example.yaml config.yaml
# Edit config.yaml: set vault_root, include globs, and pure-local state_dir

mnemos doctor          # Verify local-disk WAL safety, allowlist, and tokenizer
mnemos scan            # Run incremental SHA-256 + jieba FTS5 indexing
mnemos recall "fts5"   # Verify instant local retrieval
```

### 3. Connect Your AI Tools (`stdio` Default — Zero Open Ports)

Add `mnemos-knowledge` and `mnemos-feedback` to your tool's MCP configuration and install `skills/memory-recall` + `skills/memory-feedback`:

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

<details>
<summary><b>🔌 Client-Specific Setup Notes (Antigravity / Claude Code / Cursor / Codex)</b></summary>

- **Antigravity**: Add the `mcpServers` block to your MCP config and copy `skills/memory-recall` & `skills/memory-feedback` into `.agents/skills/` (or global `~/.gemini/config/skills/`).
- **Claude Code**: Register via `claude mcp add mnemos-knowledge -- mnemos serve knowledge` and `claude mcp add mnemos-feedback -- mnemos serve feedback`; place the two `SKILL.md` files in `.claude/skills/`.
- **Cursor / Windsurf**: Paste the `mcpServers` JSON into `.cursor/mcp.json` (or global MCP settings) and reference the two skill rules in `.cursor/rules/`.
- **Optional Shared HTTP Mode**: Run `mnemos serve knowledge --http` (strictly `127.0.0.1` + `Origin` header `403` check + `MNEMOS_MCP_TOKEN` Bearer auth).

</details>

<details>
<summary><b>🃏 Example Bitemporal Compiled Card (<code>compiled-wiki/cards/*.md</code>)</b></summary>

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

</details>

---

## 🧰 MCP Tools & CLI

### MCP Tools (10 Total)

| Server | Tool | Description |
| :--- | :--- | :--- |
| **Knowledge MCP** *(Read-Only)* | `knowledge.search` | `jieba` + weighted FTS5 BM25 (+ optional RRF vector) search; excludes `draft`/`superseded`/`archived` by default |
| | `knowledge.read` | Read canonicalized allowlisted note or card (path-traversal & symlink protected) |
| | `knowledge.traverse` | 1–2 hop `[[wikilink]]` graph traversal over `doc_index` |
| | `knowledge.list` | List indexed notes/cards filtered by `source_kind`, `status`, or `tag` |
| | `knowledge.status` | Index counts, last scan timestamp, and vector fallback health |
| **Feedback MCP** *(Controlled Write)* | `feedback.propose_card` | Sanitize & write a new `draft` card to `compiled-wiki`; returns suggested links & potential conflicts |
| | `feedback.confirm_card` | Promote `draft` → `active` with verified local Git proof or explicit user `/keep` confirmation |
| | `feedback.supersede_card` | Non-destructively mark old card `superseded` (`valid_until`) and link new card via `supersedes` |
| | `feedback.list_drafts` | Inspect pending `draft` cards and remaining 14-day TTL |
| | `feedback.log_feedback` | Record redacted human `+1`/`-1` feedback into `traces.jsonl` and `state.db` |

### Core CLI Commands
`mnemos init` · `mnemos scan [--rebuild]` · `mnemos recall "<query>"` · `mnemos serve {knowledge|feedback} [--http]` · `mnemos daemon` · `mnemos inbox` · `mnemos keep <card_id>` · `mnemos rollback <ref>` · `mnemos doctor`

---

## 🔒 Security & Storage Guarantees

| Layer | Location | Authority | In Git? | Cloud Sync? |
| :--- | :--- | :--- | :---: | :---: |
| **User Vault** | User's original folder (read-only allowlist) | Knowledge Truth (Read-Only) | User-managed | User-managed |
| **`compiled-wiki`** | Isolated local Git repository | Knowledge Truth (Controlled Write) | Yes (auto commit) | Yes (via Git only) |
| **`traces.jsonl`** | Pure local disk `.mnemos-state/` | Trace Truth (Append-Only, Redacted) | No | No |
| **`state.db`** | Pure local disk `.mnemos-state/` | Rebuildable Index (SQLite WAL) | No | **Forbidden** (WAL unsafe on network/sync FS) |

- **OWASP ASI06 Defense**: Raw tool outputs are rejected from card bodies; `propose_card` cannot spoof `active` status; unconfirmed `draft` cards auto-archive after 14 days.
- **MCP Hardening**: `stdio` has zero open ports; optional HTTP enforces `127.0.0.1` + `Origin 403` + Bearer Token.

---

## 📖 Research Papers, Algorithms & Standards

Every design choice in `mnemos` is backed by verified literature or official specs—and we explicitly document what was **excluded**:

| Reference | Authors / Source | What `mnemos` Adopts (and Its Engineering Boundary) |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu et al., *NeurIPS 2025* ([agiresearch/A-mem](https://github.com/agiresearch/A-mem)) | Zettelkasten atomic cards, dynamic bidirectional `[[wikilinks]]`, and cross-note evolution—wrapped in our own anti-poisoning gate. |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen et al. ([getzep/graphiti](https://github.com/getzep/graphiti)) | **Bitemporal model** ($T$ validity `valid_from`/`valid_until` vs $T'$ `recorded_at`) and non-destructive `supersedes` chains on Markdown + SQLite without Neo4j. |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming et al. (2026); Karpathy's *LLM Wiki* pattern | Incremental Markdown wiki compilation with `index.md`, append-only `log.md`, and an Error Book—adapted to gated collaboration artifacts. |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | CEGAR-inspired *Compile → Evaluate → Refine* diagnostic probes. Due to ~50 min / \$1–2 per-topic cost, strictly relegated to **opt-in offline batch audits**. |
| **Reciprocal Rank Fusion (RRF)** | Cormack, Clarke & Büttcher, *ACM SIGIR 2009* | Score-free hybrid rank fusion $\sum \frac{1}{k + \text{rank}_r(d)}$ ($k=60$) combining BM25 and optional `sqlite-vec` rankings. |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009); SQLite FTS5 | Application-layer `jieba.cut_for_search()` pre-tokenization fixing SQLite `unicode61`'s zero-recall bug on Chinese text. |
| **OWASP ASI06 (2026)** | OWASP Top 10 for Agentic Applications; Cisco *MemoryTrap* | Drives read-only vault mounting, untrusted tool-output isolation, anti-spoofing `draft` 14-day TTL, and secret redaction. |
| **MCP Spec & SQLite WAL** | [modelcontextprotocol.io](https://modelcontextprotocol.io/specification); [sqlite.org/wal.html](https://www.sqlite.org/wal.html) | `stdio` default; optional HTTP enforces `127.0.0.1` + `Origin 403` + Bearer Token; `state.db` restricted to pure local disk. |

> **Explicitly Excluded in MVP**: **ReAPO** (`Nghi-Dao/ReAPO`, RLVR on `verl`), **MemRSI** (`arXiv:2611.36706`, SFT + SC-GRPO GPU training), **ReMe** (`agentscope-ai/ReMe`, DRY overlap with `compiled-wiki`), and **AgentScope 2.0 / Ray** (unnecessary runtime weight). See [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md) for full details and BibTeX.

---

## ❓ FAQ

<details>
<summary><b>Will <code>mnemos</code> modify or clutter my existing Obsidian vault?</b></summary>
No. Your vault is mounted strictly read-only via an explicit <code>include</code> allowlist. All agent-generated cards go into a separate <code>compiled-wiki</code> Git repository, and SQLite/JSONL state lives in <code>.mnemos-state/</code> outside your vault.
</details>

<details>
<summary><b>Do I need an OpenAI / Anthropic API key to run <code>mnemos</code>?</b></summary>
No. On the core recall and feedback path, the calling AI coding tool (Antigravity / Claude Code / Cursor / Codex) already performs the reasoning and distillation; <code>mnemos</code> performs deterministic validation, redaction, indexing, and Git commits with zero API calls.
</details>

<details>
<summary><b>Why not just use Mem0, Graphiti, or ReMe directly?</b></summary>
Graphiti requires Neo4j/FalkorDB plus external LLM calls; Mem0 centers on vector stores; ReMe overlaps with a user's existing Markdown vault and lacks native Antigravity integration. <code>mnemos</code> keeps plain Markdown as the single source of truth with zero servers required.
</details>

<details>
<summary><b>Does it work on Windows with Chinese Markdown notes?</b></summary>
Yes. Chinese search uses <code>jieba.cut_for_search()</code> pre-tokenization before SQLite FTS5, concurrent processes use <code>filelock</code> + SQLite WAL, and periodic SHA-256 scans back up Windows <code>watchdog</code> if a vault sits on a synced drive.
</details>

---

## 📚 Full Documentation

- **[Technical Specification (English)](docs/technical-specification.md)** | **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)**
- **[Architecture & Engineering Diagrams](docs/architecture.md)**
- **[Algorithms, Papers & BibTeX](docs/algorithms-and-papers.md)**
- **[Security, Storage & Host Integration](docs/security-and-mcp.md)**
- **[Configuration Template](config.example.yaml)**

---

## 🗺️ Roadmap

- [x] **Stage 0 (Design, Feasibility Audit & Specs)**: Dual-agent boundaries, paper citations, anti-spoofing security model, SQLite DDL, and portable `SKILL.md` contracts.
- [ ] **Stage 1 (`knowledge_agent`)**: `MountSpec` allowlist scanner, `jieba` + weighted FTS5 BM25, optional `sqlite-vec` RRF fallback, and Knowledge MCP (`stdio` + optional HTTP).
- [ ] **Stage 2 (`feedback_agent`)**: Feedback MCP (`propose_card` / `confirm_card` / `supersede_card`), `Sanitizer`, `SignalGate`, `filelock` Git commits to `compiled-wiki`, and CLI `inbox` / `keep` / `rollback`.
- [ ] **Stage 3 (Maintenance & Optional Extensions)**: 14-day `draft` TTL sweep, A-MEM cross-note maintenance, optional WiCER offline audit, and optional code-graph integration.

## 🤝 Contributing

Contributions are welcome—especially around retrieval benchmarks, security tests, and cross-IDE skill adapters:
1. Fork the repository and create a feature branch (`git checkout -b feat/your-feature`).
2. Follow the invariants in [`docs/technical-specification.md`](docs/technical-specification.md) and include unit tests.
3. Run `pytest` and `ruff check .` locally, then open a Pull Request.

## 🙏 Acknowledgements

Inspired by the research behind **A-MEM**, **Zep / Graphiti**, **LLM-Wiki**, **WiCER**, **SIGIR 2009 RRF**, **OWASP ASI06**, and the **Model Context Protocol** ecosystem.

## 📄 License

[MIT](LICENSE) © 2026 Dorabighead
