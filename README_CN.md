<div align="center">

# 🧠 mnemos

**面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座**

*File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools*

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Status: Stage 0](https://img.shields.io/badge/Status-Design_%26_Docs-orange.svg)](#路线图)

</div>

---

## ✨ 什么是 `mnemos`？

`mnemos`（取自希腊神话记忆女神 *Mnemosyne*）是一个轻量、本地优先的开源记忆与知识反哺中枢。它把你现有的 Markdown / Obsidian 笔记与经过验证的 AI 协作经验整合为统一的长期记忆层，让**任何支持 MCP 的 AI 工具**（Antigravity、Claude Code、Cursor、Codex、Windsurf）都能开箱共用。

与传统的黑盒向量 RAG 或强绑定单一 IDE 的 Hook 插件不同，`mnemos` 坚持三条核心原则：

1. **Markdown 与 JSONL 为权威，SQLite 只是可重建缓存**：笔记始终保持纯 `.md` + YAML Frontmatter + `[[Wikilinks]]`，`state.db` 随时可删可重建，绝无数据库锁定。
2. **现有知识库零重构**：通过**显式白名单**（`include` globs）以**严格只读**方式挂载你现有的 Obsidian / Markdown 仓库，不改目录结构、不往原库写入任何工程垃圾。
3. **MCP + 通用 Skills 优先（跨工具通用）**：核心读写能力全部通过安全加固的 **MCP Server** 暴露，并配套可移植的 **`SKILL.md`**，不依赖特定宿主的私有 Hook 也能在所有 AI 工具中稳定工作。

---

## 🏗️ 单仓双 Agent 解耦架构

`mnemos` 在同一仓库内拆分为两个职责完全解耦的 Agent，仅共享一套 SSOT 数据契约（`contracts/`）与纯本地盘 SQLite WAL 存储（`store/`）：

```mermaid
flowchart LR
    TOOLS["任意 AI 工具 (Antigravity / Claude Code / Cursor / Codex)"]
    SK["通用 Skills (memory-recall & memory-feedback)"]
    KA["knowledge_agent (只读 MCP)"]
    FA["feedback_agent (受控写 MCP)"]
    VAULT["用户原 Vault (只读白名单)"]
    CWIKI["compiled-wiki (独立 Git 仓)"]
    DB["state.db (纯本地 SQLite WAL + FTS5/Vec)"]

    TOOLS --- SK
    TOOLS -->|"search / read / traverse"| KA
    TOOLS -->|"propose_card / confirm_card"| FA
    KA -->|"只读"| VAULT
    KA -->|"只读"| CWIKI
    KA <--> DB
    FA -->|"draft (14天TTL) -> active"| CWIKI
    FA <--> DB
```

| 模块 | 核心职责 | 存储与权限边界 |
| :--- | :--- | :--- |
| **`knowledge_agent`（知识库 Agent）** | 增量 SHA-256 扫描（可按个人习惯配定时/本地监听）、`jieba` + SQLite FTS5 BM25（可选 `sqlite-vec` 混合 RRF 降级）、只读 **Knowledge MCP** | 只读挂载用户 Vault 与 `compiled-wiki`；仅写入可重建的 `state.db` 索引 |
| **`feedback_agent`（自动反哺 Agent）** | 正则脱敏、非信任工具输出隔离（防 OWASP ASI06）、硬/弱信号门控、Zep 双时态编译（`recorded_at`、`valid_from`、`supersedes`）、受控 **Feedback MCP** | 在纯本地写入 `traces.jsonl` 与 `state.db`；将 `draft`/`active` 卡片提交至独立 Git 仓 `compiled-wiki` |

---

## 🚀 Skills + MCP 如何协同工作？

为了不靠模型“自觉”想起查库或反哺，`mnemos` 内置两份跨平台通用技能：

- **[`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md)**：约束 AI 在规划方案、排障或修改不熟悉模块前，先调用 `knowledge.search` / `knowledge.read` 召回历史决策与避坑经验。
- **[`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md)**：约束 AI 仅在测试/构建通过（退出码 `0`）、提交代码或用户明确采纳后，才调用 `feedback.propose_card` 生成 `draft` 卡片（14 天 TTL，硬信号校验或人工 `/keep` 后转正为 `active`）。

---

## 🔒 安全与工程硬约束

- **OWASP ASI06（MemoryTrap）防投毒**：网页/终端等外部工具输出不得整段进入卡片正文；未验证内容一律进 `draft` 并在 14 天后自动归档过期。
- **MCP 三件套安全防护**：强制仅监听 `127.0.0.1` + HTTP `Origin` 白名单校验（防 DNS rebinding，非法返回 `403`）+ 本地 Bearer Token 鉴权。
- **SQLite WAL 禁入网盘**：`state.db` 与 `traces.jsonl` 必须位于纯本地磁盘（禁止放入 OneDrive/Dropbox 等同步目录）；仅 `compiled-wiki` 通过独立 Git 仓库同步。

---

## 📚 详细文档

- [架构与软件工程图](docs/architecture.md) — 双 Agent 拓扑、DRY 类图、SQLite ER 图与卡片生命周期状态机。
- [算法与研究论文依据](docs/algorithms-and-papers.md) — `jieba` + FTS5 BM25、RRF 融合、LLM-Wiki、WiCER、A-MEM、Zep 双时态及剔除 RL 框架的原因。
- [安全、存储与宿主集成规范](docs/security-and-mcp.md) — OWASP ASI06 防护、MCP 三件套与 SQLite WAL 约束。
- [配置模板](config.example.yaml) — 零隐私占位符模板（含白名单挂载与可定制的 `schedule` 使用习惯配置）。

---

## 🗺️ 路线图

- [x] **阶段 0（设计与规范定稿）**：完成双 Agent 边界、安全模型、论文核实与 MCP + Skills 契约文档。
- [ ] **阶段 1（`knowledge_agent`）**：实现 `MountSpec` 白名单扫描、`jieba` + FTS5 检索、可选 `sqlite-vec` 降级与加固版只读 MCP。
- [ ] **阶段 2（`feedback_agent`）**：实现 Feedback MCP（`propose_card` / `confirm_card` / `supersede_card`）、脱敏、14 天 `draft` TTL 与 `compiled-wiki` Git 提交。
- [ ] **阶段 3（低频整理与可选代码图谱）**：A-MEM 跨天合并、可选 WiCER 慢路径批处理与按需 CodeGraph 接入。

## 📄 开源协议

[MIT](LICENSE) © 2026 Dorabighead
