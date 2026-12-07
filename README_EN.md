<div align="center">

# 🧠 mnemos

**Host-Agnostic, File-Native, MCP-First Memory & Self-Evolving Knowledge Hub for ALL AI Agents**

*面向所有 AI Agent 的本地文件原生、MCP 优先长期记忆与自我进化知识底座*

[简体中文](README.md) | **English**

[Core Concepts](#1-two-questions-answered-in-30-seconds) · [5-Layer Architecture](#2-complete-5-layer-architecture-all-papers--self-evolution) · [Live JSON Example](#3-end-to-end-json-walkthrough) · [Quick Start](#4-quick-start-works-with-any-ai-agent) · [MCP Tools](#5-mcp-tools--cli) · [Papers & Citations](#7-research-papers-algorithms--standards) · [FAQ](#8-faq)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Host-Agnostic](https://img.shields.io/badge/Agents-Universal_MCP_%2B_Skills-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

> [!NOTE]
> **Current Stage — Stage 0 (Architecture, Feasibility Audit & Specs Complete)**: All MCP contracts, SQLite WAL + FTS5 DDL, OWASP ASI06 defenses, and portable `SKILL.md` specs are finalized. Implementation proceeds from Stage 1 (`knowledge_agent`) per the [Technical Specification](docs/technical-specification.md).

---

## 1. Two Questions Answered in 30 Seconds

`mnemos` (from *Mnemosyne*, the Greek goddess of memory) is a **100% host-agnostic**, local-first memory and self-evolution hub. Whether you use **Claude Code, Cursor, Codex, Windsurf, Cline, Antigravity**, or custom agents built on **LangGraph, AgentScope, CrewAI, or plain Python/TypeScript**, every agent shares the same memory layer over standard MCP.

### Are the "two agents" two extra paid LLM APIs?
**No—zero LLM API key is required on the core read/write path.**
- Your existing host AI agent already performs reasoning and distillation.
- `mnemos`'s two local agents are **deterministic MCP servers**:
  - **`knowledge_agent` (Read Path)**: Incremental SHA-256 scanning, `jieba` + weighted FTS5 BM25 / optional RRF vector search.
  - **`feedback_agent` (Controlled Write Path)**: Deterministic secret redaction, anti-poisoning gating, wikilink suggestion, bitemporal Markdown compilation, and atomic Git commits.
- An external/local LLM is only needed if you opt into **Stage 3 offline batch jobs** (such as WiCER diagnostic probes).

### What lives on disk? Will it touch my Obsidian vault?
**Strict 3-zone physical isolation—your original vault is 100% read-only:**

```text
Your Local Disk
├── 1. User Vault (e.g. Obsidian)          ──▶ [Read-Only] Allowlist globs only; zero writes ever
├── 2. compiled-wiki/ (Isolated Git Repo)  ──▶ [Controlled Write] cards/*.md, index.md, log.md (Git-synced)
└── 3. .mnemos-state/ (Pure Local Disk)    ──▶ [Runtime State] traces.jsonl (truth) + state.db (SQLite WAL cache)
```

---

## 2. Complete 5-Layer Architecture (All Papers & Self-Evolution)

`mnemos` separates **fast-path millisecond operations** from **slow-path offline evolution & self-reinforcement**, placing every cited paper in its exact operational layer:

```mermaid
flowchart TD
    subgraph L1["Layer 1: Universal AI Agents & Portable Skills (Host-Agnostic)"]
        AGENTS["Claude Code / Cursor / Codex / Windsurf / Cline / Antigravity / LangGraph / Custom Agents"]
        SKILLS["Portable Skills: skills/memory-recall & skills/memory-feedback (or System Prompts)"]
        AGENTS --- SKILLS
    end

    subgraph L2["Layer 2: Unified MCP Protocol & Security Gateway"]
        MCP_K["Knowledge MCP (Read-Only | stdio default | Optional 127.0.0.1 HTTP + Origin 403 + Token)"]
        MCP_F["Feedback MCP (Controlled Write | stdio default | Optional 127.0.0.1 HTTP + Origin 403 + Token)"]
    end

    subgraph L3["Layer 3: Dual-Agent Real-Time Algorithm Engine (Fast Path, Zero Extra LLM Key)"]
        subgraph KA["Left: knowledge_agent (Read & Retrieval)"]
            K1["SHA-256 Allowlist Incremental Scanner + Malformed YAML Fallback"]
            K2["Jieba Pre-Tokenization + Weighted Okapi BM25 (SQLite FTS5: 5x/3x/1x)"]
            K3["Reciprocal Rank Fusion (SIGIR 2009, k=60) + Optional sqlite-vec Fallback"]
            K1 --> K2 --> K3
        end
        subgraph FA["Right: feedback_agent (Controlled Feedback & Compilation)"]
            F1["OWASP ASI06 Defense: Sanitizer + Anti-Spoofing SignalGate (default draft)"]
            F2["LLM-Wiki Compiler (arXiv:2605.25480): Atomic Cards + index.md + log.md"]
            F3["Zep Bitemporal Model (arXiv:2501.13956): T/T' Axes + Non-Destructive supersedes"]
            F1 --> F2 --> F3
        end
    end

    subgraph L4["Layer 4: Offline Evolution & Self-Reinforcement (Slow Path, Stage 3)"]
        E_KB["Knowledge Evolution: A-MEM Linking (NeurIPS 2025) + 14d Draft TTL + Error Book + Optional WiCER"]
        E_RL["Host-Agnostic Self-Evolution: Experience Buffer (traces + R) -> Reflector Skill Diffs -> PromotionGate (Holdout + Optional AgentScope GeneralEvaluator + Human Approval)"]
    end

    subgraph L5["Layer 5: Shared SSOT Contracts & 3-Zone Isolated Storage"]
        SSOT["contracts/ Pydantic SSOT (KnowledgeCard / Provenance / SearchHit / MountSpec)"]
        DB["Local Disk .mnemos-state/: state.db (Rebuildable SQLite WAL) + traces.jsonl (Trace Truth)"]
        VAULT["User Vault (Read-Only Allowlist Markdown)"]
        CWIKI["compiled-wiki (Isolated Git Repo + filelock Serialized Commits)"]
    end

    AGENTS -->|"search / read / traverse"| MCP_K
    AGENTS -->|"propose_card / confirm_card / supersede_card / log_feedback"| MCP_F
    MCP_K --> K3
    MCP_F --> F1

    K1 -->|"Read-Only"| VAULT
    K1 -->|"Read-Only"| CWIKI
    K1 <--> DB
    K3 <--> DB

    F1 -->|"Traces & Feedback"| DB
    F3 -->|"Write + git commit"| CWIKI
    F3 -->|"Instant Index Update"| DB

    DB --> E_KB
    DB --> E_RL
    E_KB -->|"Archive / Merge"| CWIKI
    E_RL -->|"Human-Approved Update"| SKILLS

    L3 -.->|"Shared Schemas"| SSOT
    L4 -.->|"Shared Schemas"| SSOT
```

---

## 3. End-to-End JSON Walkthrough

1. **Any Agent recalls before acting (`knowledge.search`)**:
```json
// Request
{ "tool": "knowledge.search", "args": { "query": "SQLite FTS5 Chinese zero recall", "top_k": 3 } }

// Response (active cards & allowlisted vault notes only; drafts excluded by default)
{
  "hits": [
    {
      "doc_path": "wiki:/cards/kb-20261207-a1b2c3.md",
      "source_kind": "compiled_wiki",
      "card_id": "kb-20261207-a1b2c3",
      "title": "SQLite FTS5 requires jieba pre-tokenization for Chinese recall",
      "status": "active",
      "score": 0.0327
    }
  ]
}
```

2. **After tests pass, the Agent proposes a card (`feedback.propose_card`)**:
   - `mnemos` scrubs secrets, rejects raw terminal dumps, saves a **`draft`** card in `compiled-wiki/cards/kb-20261207-a1b2c3.md`, and returns `suggested_links` and `potential_conflicts`.
3. **Human confirms (`mnemos keep kb-20261207-a1b2c3`)**:
   - Transitions `draft` → `active`, commits to `compiled-wiki`, updates `state.db`, and makes the card immediately recallable from **any other AI tool**.

---

## 4. Quick Start (Works with Any AI Agent)

```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos
uv sync                 # or: pip install -e .
cp config.example.yaml config.yaml
mnemos doctor && mnemos scan && mnemos recall "fts5"
```

Universal `mcpServers` config (`stdio` default, zero open ports):
```json
{
  "mcpServers": {
    "mnemos-knowledge": { "command": "mnemos", "args": ["serve", "knowledge"] },
    "mnemos-feedback":  { "command": "mnemos", "args": ["serve", "feedback"] }
  }
}
```

---

## 5. MCP Tools & CLI

- **Knowledge MCP (Read-Only)**: `knowledge.search`, `knowledge.read`, `knowledge.traverse`, `knowledge.list`, `knowledge.status`
- **Feedback MCP (Controlled Write)**: `feedback.propose_card`, `feedback.confirm_card`, `feedback.supersede_card`, `feedback.list_drafts`, `feedback.log_feedback`
- **CLI**: `mnemos init` · `mnemos scan [--rebuild]` · `mnemos recall` · `mnemos serve` · `mnemos daemon` · `mnemos inbox` · `mnemos keep` · `mnemos rollback` · `mnemos doctor`

---

## 6. Security & Storage Guarantees

- **OWASP ASI06**: Read-only allowlist vault, untrusted tool-output rejection, anti-spoofing `draft` (14-day TTL), and regex secret redaction.
- **MCP Hardening**: `stdio` has zero open ports; optional `--http` enforces `127.0.0.1` + `Origin 403` + Bearer Token.
- **Local-Disk WAL**: `state.db` and `traces.jsonl` stay on pure local disk (never OneDrive/Dropbox); `compiled-wiki` commits are serialized with `filelock`.

---

## 7. Research Papers, Algorithms & Standards

| Reference | Source | Adopted Layer & Engineering Boundary |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu et al., *NeurIPS 2025* | Layer 4: Zettelkasten atomic cards, dynamic `[[wikilinks]]`, cross-note evolution (gated by ASI06 controls). |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen et al. | Layer 3: Bitemporal $T/T'$ frontmatter + non-destructive `supersedes` on Markdown + SQLite (no Neo4j). |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming et al. (2026) | Layer 3/4: Incremental `compiled-wiki`, `index.md`, `log.md`, and Error Book. |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | Layer 4 opt-in batch only: CEGAR diagnostic probes (~50 min / \$1–2 per topic; never on real-time path). |
| **RRF** (*ACM SIGIR 2009*) | Cormack, Clarke & Büttcher | Layer 3: Score-free hybrid rank fusion ($k=60$) combining BM25 and optional `sqlite-vec`. |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009) | Layer 3: Application-layer `jieba.cut_for_search()` pre-tokenization for Chinese FTS5 recall. |
| **OWASP ASI06 (2026)** | OWASP Agentic Top 10 / *MemoryTrap* | Layer 3: Anti-poisoning quarantine, tool-output isolation, and secret redaction. |
| **AgentScope Eval** | [agentscope-ai/agentscope](https://github.com/agentscope-ai/agentscope) | Layer 4 Stage 3 optional plugin: `GeneralEvaluator` for holdout replay in `PromotionGate`. |

> Full rationale for excluded GPU RL frameworks (**ReAPO**, **MemRSI**) and **ReMe**, plus BibTeX entries, are in [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md).

---

## 8. FAQ & Full Documentation

- **[Technical Specification (English)](docs/technical-specification.md)** | **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)**
- **[Architecture Diagrams](docs/architecture.md)** · **[Algorithms & BibTeX](docs/algorithms-and-papers.md)** · **[Security & MCP](docs/security-and-mcp.md)** · **[Config Template](config.example.yaml)**

## 📄 License

[MIT](LICENSE) © 2026 Dorabighead
