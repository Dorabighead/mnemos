<div align="center">

# 🧠 mnemos

**面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座**

*File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools*

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

---

## ✨ 为什么需要 `mnemos`？

`mnemos`（取自希腊神话记忆女神 *Mnemosyne*）将你现有的 Markdown / Obsidian 笔记与经过验证的 AI 协作经验整合为**跨工具共享、无数据库锁定、防记忆投毒的本地长期记忆底座**，支持**任何具备 MCP 能力的 AI 工具**（Antigravity、Claude Code、Cursor、Codex、Windsurf）。

| 维度 | 传统纯向量 RAG | 单一 IDE 记忆插件 | GPU 强化学习记忆框架 | **`mnemos`（本项目）** |
| :--- | :--- | :--- | :--- | :--- |
| **数据权威层** | 黑盒向量库 | 私有 IDE 状态 | 模型权重 / GPU 检查点 | **纯 Markdown + JSONL**（SQLite WAL 仅为可重建缓存） |
| **已有知识库** | 切块丢链接 | 常强迫改目录 | 不适用 | **零重构**（显式白名单、绝对只读挂载） |
| **多工具通用性** | 每个工具单独胶水 | 仅限单一 IDE | 仅训练期 | **MCP（默认 `stdio`）+ 通用 `SKILL.md`** |
| **额外 LLM API Key** | 摘要通常需额外配 Key | 通常需要 | 需 GPU 集群 | **核心路径零 LLM API Key**（宿主 AI 提炼，`mnemos` 确定性校验与入库） |
| **防投毒（OWASP ASI06）** | 易受间接提示注入 | 易中 *MemoryTrap* | 仅论文实验 | **防伪造 `draft` 隔离（14 天 TTL）+ 密钥脱敏 + 工具输出隔离** |

---

## 🏗️ 单仓双 Agent 解耦架构

`mnemos` 在单一开源仓库中清晰拆分为**两个职责完全解耦的 Agent**，仅共享一套 SSOT 契约（`contracts/`）与纯本地盘 SQLite WAL 索引（`store/`）：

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
    TOOLS -->|"propose_card / confirm_card / supersede_card"| FA
    KA -->|"只读"| VAULT
    KA -->|"只读"| CWIKI
    KA <--> DB
    FA -->|"draft (14天TTL) -> active + git commit"| CWIKI
    FA <--> DB
```

- **部分 1：`knowledge_agent`（只读路径）**：显式白名单 SHA-256 增量扫描（支持本地监听 + 按个人习惯自定义定时兜底）、`jieba` 预分词 + 加权 SQLite FTS5 BM25（`title 5× / tags 3× / body 1×`）+ 可选 `sqlite-vec` RRF ($k=60$) 优雅降级，以及只读 **Knowledge MCP**。
- **部分 2：`feedback_agent`（受控写路径）**：通过 **Feedback MCP** 接收任意 AI 工具提交的结构化反哺，执行确定性正则脱敏与非信任工具输出拦截，默认全部入 `draft`（防模型伪造硬信号），自动匹配相关 `[[wikilinks]]` 并提示潜在冲突，在 `filelock` 保护下向独立 Git 仓 `compiled-wiki` 提交 Zep 双时态卡片。

---

## 🛠️ 完整 MCP 工具全景表（10 个工具）

| MCP 服务 | 工具名 | 核心能力与边界 |
| :--- | :--- | :--- |
| **Knowledge MCP** *(只读)* | `knowledge.search` | `jieba` + FTS5 BM25（+ 可选 RRF 向量）混合检索；默认排除 `draft`/`superseded`/`archived` |
| | `knowledge.read` | 读取规范化后的白名单笔记或卡片（强拦截 `..` 与符号链接逃逸） |
| | `knowledge.traverse` | 基于 `doc_index` 的 1–2 跳 `[[wikilink]]` 图谱遍历 |
| | `knowledge.list` | 按 `source_kind`、`status`、`tag` 浏览已索引文档与卡片 |
| | `knowledge.status` | 查看索引数量、上次扫描时间及向量检索健康/降级状态 |
| **Feedback MCP** *(受控写)* | `feedback.propose_card` | 脱敏 + 防投毒检查 → 写入 `compiled-wiki`（默认 `draft`）→ 返回建议链接与潜在冲突 |
| | `feedback.confirm_card` | 在独立核验本地 Git 提交或用户显式 `/keep` 确认后，将 `draft` 晋升为 `active` |
| | `feedback.supersede_card` | 非破坏性更新：旧卡片标记 `superseded`（填 `valid_until`），新卡片通过 `supersedes` 关联 |
| | `feedback.list_drafts` | 查看所有待审 `draft` 卡片及剩余 14 天 TTL |
| | `feedback.log_feedback` | 脱敏记录人工 `+1`/`-1` 反馈至 `traces.jsonl` 与 `state.db` |

---

## 🚀 跨工具接入（MCP + 通用 Skills）

### 1. 通用 `mcpServers` 配置（默认 `stdio`，零开放端口、100% 兼容）
在 **Antigravity、Claude Code、Cursor、Codex、Windsurf** 中均可直接使用相同配置：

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

### 2. Agent 端通用 Skills
- **[`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md)**：引导 AI 在规划方案、排障或修改代码前，先调用 `knowledge.search` / `knowledge.read` 召回历史决策与避坑经验。
- **[`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md)**：引导 AI 仅在测试/构建通过（退出码 `0`）、提交代码或用户明确采纳后调用 `feedback.propose_card`，严禁粘贴原始日志。

### 3. 双时态反哺卡片示例（`compiled-wiki/cards/*.md`）

```yaml
---
id: "kb-20261207-a1b2c3"
title: "SQLite FTS5 中文检索必须在应用层先做 jieba 预分词"
status: "active"                           # draft | active | superseded | archived
recorded_at: "2026-12-07T16:00:00+08:00"   # Zep T' 轴（系统记录时间）
valid_from: "2026-12-07"                   # Zep T 轴（客观生效时间）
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

## 📖 引用的核心论文、检索算法与安全规范（References）

`mnemos` 的每一项架构选择都有可查证的学术论文或官方工程规范作为依据，并坦诚列出了**评估后明确剔除**的重型组件：

| 引用来源 | 作者 / 出处 | 在 `mnemos` 中的采纳机制与工程边界 |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu 等, *NeurIPS 2025* ([agiresearch/A-mem](https://github.com/agiresearch/A-mem)) | 借鉴 Zettelkasten 原子卡片、动态双向 `[[wikilinks]]` 关联与跨笔记演化；外层包裹本项目的防投毒门控。 |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen 等 ([getzep/graphiti](https://github.com/getzep/graphiti)) | 采纳**双时态模型**（$T$ 生效轴 `valid_from`/`valid_until` 与 $T'$ 记录轴 `recorded_at`）及非破坏性 `supersedes` 链，直接落盘于纯 Markdown + SQLite，不引入 Neo4j。 |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming 等 (2026)；Karpathy *LLM Wiki* 模式 | 借鉴增量编译 Markdown Wiki、`index.md` 目录、追加写 `log.md` 与 Error Book 自纠错模式，适配至带采纳门控的对话产物反哺。 |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | 受 CEGAR 启发的 *Compile → Evaluate → Refine* 诊断探针循环；鉴于论文实测单主题约 50 分钟 / \$1–2，**严禁放入实时路径**，仅作可选低频离线批处理。 |
| **Reciprocal Rank Fusion (RRF)** | Cormack, Clarke & Büttcher, *ACM SIGIR 2009* | 无量纲倒数排名融合公式 $\sum \frac{1}{k + \text{rank}_r(d)}$（$k=60$），稳健合并 BM25 与可选 `sqlite-vec` 排序。 |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009)；SQLite FTS5 | 应用层 `jieba.cut_for_search()` 空格预分词，彻底解决 SQLite `unicode61` 对中文整句零命中的缺陷。 |
| **OWASP ASI06 (2026)** | OWASP Top 10 for Agentic Applications；Cisco *MemoryTrap* | 指导只读白名单挂载、非信任工具输出隔离、防伪造 `draft` 14 天 TTL 与敏感凭据脱敏。 |
| **MCP 安全规范 & SQLite WAL** | [modelcontextprotocol.io](https://modelcontextprotocol.io/specification)；[sqlite.org/wal.html](https://www.sqlite.org/wal.html) | 默认 `stdio`；可选 HTTP 模式强制 `127.0.0.1` + `Origin 403` + Bearer Token 三件套；`state.db` 严禁放入 OneDrive 等网盘同步目录。 |

> **MVP 明确排除的组件**（详见 [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md)）：**ReAPO**（`Nghi-Dao/ReAPO`，基于 `verl` 的 RLVR 训练框架）、**MemRSI**（`arXiv:2611.36706`，SFT + SC-GRPO 策略训练）、**ReMe**（`agentscope-ai/ReMe`，与 `compiled-wiki` 功能重叠违背 DRY）及 **AgentScope 2.0 / Ray**（对个人单机过重）。

---

## 📚 完整文档导航

- **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)** | **[Technical Specification (English)](docs/technical-specification.md)** — 可行性审计、Pydantic 契约、SQLite WAL + FTS5 完整 DDL、10 个 MCP 工具契约、CLI 命令全集与阶段 0–3 定量验收矩阵。
- **[架构与软件工程图](docs/architecture.md)** — 双 Agent 拓扑图、读写端到端时序图、DRY 类图与卡片生命周期状态机。
- **[算法、论文与 BibTeX 引用](docs/algorithms-and-papers.md)** — 检索公式、四篇核心论文边界、剔除组件说明及 BibTeX 引用块。
- **[安全、存储与宿主集成规范](docs/security-and-mcp.md)** — OWASP ASI06 防护、MCP 安全三件套与 SQLite WAL 纯本地盘约束。
- **[配置模板](config.example.yaml)** — 零隐私占位符模板（含白名单挂载与可定制的 `schedule` 使用习惯）。

---

## 🗺️ 路线图

- [x] **阶段 0（设计、可行性审计与工程规范定稿）**：完成双 Agent 边界、全核实论文引用、防伪造安全模型、SQLite DDL 与通用 `SKILL.md`。
- [ ] **阶段 1（`knowledge_agent`）**：实现 `MountSpec` 白名单扫描、`jieba` + FTS5 BM25、可选 `sqlite-vec` RRF 降级与 Knowledge MCP（`stdio` + 可选 HTTP）。
- [ ] **阶段 2（`feedback_agent`）**：实现 Feedback MCP（`propose_card` / `confirm_card` / `supersede_card`）、`Sanitizer`、`SignalGate`、`filelock` Git 提交至 `compiled-wiki` 与 CLI `inbox` / `keep` / `rollback`。
- [ ] **阶段 3（低频整理与可选扩展）**：14 天 `draft` TTL 自动归档、A-MEM 跨天合并、可选 WiCER 离线质检与按需 CodeGraph 接入。

## 📄 开源协议

[MIT](LICENSE) © 2026 Dorabighead
