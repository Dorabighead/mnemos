<div align="center">

# 🧠 mnemos

**Host-Agnostic, File-Native, MCP-First Memory & Self-Evolving Knowledge Hub for ALL AI Agents**

*面向所有 AI Agent 的本地文件原生、MCP 优先长期记忆与自我进化知识底座*

[简体中文](README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-8B5CF6.svg)](docs/security-and-mcp.md)
[![Host-Agnostic](https://img.shields.io/badge/Agents-Universal-10B981.svg)](docs/architecture.md)

</div>

> [!NOTE]
> **Current Stage — Stage 0 (Architecture & Specs Finalized)**: Full contracts, SQLite DDL, and security invariants are documented in [docs/technical-specification.md](docs/technical-specification.md); Stage 1 implementation is next.

---

## ✨ What is `mnemos`?

`mnemos` is a **100% host-agnostic, zero-lock-in** local memory and feedback hub. It connects your existing Markdown / Obsidian notes and verified AI coding learnings into one shared memory layer accessible by **Claude Code, Cursor, Codex, Windsurf, Cline, Antigravity, LangGraph, AgentScope, or any custom Agent** via standard **MCP + `SKILL.md`**:

- **Read-Only Vault, Zero Refactoring**: Mount existing Markdown / Obsidian vaults strictly read-only through an explicit allowlist—no folder changes, no stray files.
- **Zero Extra LLM API Key on Core Path**: Your host AI does the reasoning; `mnemos` runs deterministic, millisecond-level search, redaction, anti-poisoning gating, and atomic Git commits.
- **Dual-Agent Decoupling**: `knowledge_agent` handles incremental scanning and hybrid retrieval; `feedback_agent` handles controlled feedback compilation, bitemporal updates, and `draft` (14-day TTL) quarantine.
- **Host-Agnostic Self-Evolution (Stage 3)**: Continuously refines portable `SKILL.md` rules via an experience buffer and human-approved promotion gate.

---

## 🏗️ 5-Layer Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="mnemos 5-layer architecture" width="100%" />
</p>

> Inspired by **A-MEM**, **Zep / Graphiti**, **LLM-Wiki**, **WiCER**, **SIGIR 2009 RRF**, **OWASP ASI06**, and **AgentScope Eval**—see [docs/algorithms-and-papers.md](docs/algorithms-and-papers.md) for detailed boundaries and citations.

---

## 🚀 Quick Start

```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos
uv sync                               # or: pip install -e .
cp config.example.yaml config.yaml
mnemos doctor && mnemos scan && mnemos recall "fts5"
```

Connect any MCP-capable AI agent (`stdio` default, zero open ports):
```json
{
  "mcpServers": {
    "mnemos-knowledge": { "command": "mnemos", "args": ["serve", "knowledge"] },
    "mnemos-feedback":  { "command": "mnemos", "args": ["serve", "feedback"] }
  }
}
```

Add [`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md) and [`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md) to your agent's skills or system prompt.

---

## 🧰 MCP Tools

| Server | Tools | Purpose |
| :--- | :--- | :--- |
| **Knowledge MCP** *(Read-Only)* | `search` / `read` / `traverse` / `list` / `status` | `jieba + FTS5 BM25` (+ optional `sqlite-vec` RRF fallback), canonicalized reads, `[[wikilink]]` traversal |
| **Feedback MCP** *(Controlled Write)* | `propose_card` / `confirm_card` / `supersede_card` / `list_drafts` / `log_feedback` | Secret redaction, ASI06 `draft` gating, bitemporal commits, and human feedback logging |

---

## 📚 Documentation

- [Technical Specification (English)](docs/technical-specification.md) · [完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)
- [Architecture](docs/architecture.md) · [Algorithms & Papers](docs/algorithms-and-papers.md) · [Security & MCP](docs/security-and-mcp.md) · [Config Template](config.example.yaml)

## 📄 License

[MIT](LICENSE) © 2026 Dorabighead
