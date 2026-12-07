<div align="center">

# 🧠 mnemos

**面向所有 AI 编程工具的本地文件原生、MCP 优先记忆与对话反哺知识底座**

*File-Native, MCP-First Memory & Feedback-Driven Knowledge Hub for All AI Coding Tools*

[English](README.md) | **简体中文**

[30 秒看懂](#30-秒看懂工作流) · [架构设计](#单仓双-agent-架构) · [快速上手](#快速上手) · [MCP 工具](#mcp-工具与-cli) · [安全边界](#安全与存储硬约束) · [论文引用](#引用的核心论文算法与安全规范) · [FAQ](#常见问题-faq) · [参与贡献](#参与贡献)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Architecture: Dual-Agent](https://img.shields.io/badge/Architecture-Dual--Agent-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

> [!NOTE]
> **当前阶段 — Stage 0（架构、工程可行性审计与完整技术规范已定稿）**：全部 MCP 契约、SQLite DDL、安全不变量与通用 `SKILL.md` 已冻结，即将按规范进入 Stage 1（`knowledge_agent`）与 Stage 2（`feedback_agent`）编码实现。详见 [路线图](#路线图) 与 [完整 Agent 技术方案](docs/technical-specification.zh-CN.md)。

---

## ✨ 为什么需要 `mnemos`？

主流 AI 编程工具普遍存在**跨会话、跨工具失忆症**：昨天在 Cursor 里排完的坑，今天换到 Antigravity 或 Claude Code 照样再踩一遍。而现有方案要么把笔记锁进黑盒向量库、要么强迫你重构 Obsidian 目录、要么容易遭受**持久化记忆投毒**（OWASP ASI06 / *MemoryTrap*）。

`mnemos`（取自希腊神话记忆女神 *Mnemosyne*）用本地优先、零锁定的架构彻底解决这些问题：

| 维度 | 传统纯向量 RAG | 单一 IDE 记忆插件 | GPU 强化学习记忆框架 | **`mnemos`（本项目）** |
| :--- | :--- | :--- | :--- | :--- |
| **数据权威层** | 黑盒向量库 | 私有 IDE 状态 | 模型权重 / 检查点 | **纯 Markdown + JSONL**（SQLite WAL 仅为可重建缓存） |
| **已有知识库** | 切块丢双链 | 常强迫改目录 | 不适用 | **零重构**（显式白名单、严格只读挂载） |
| **多工具通用性** | 每个工具单独胶水 | 仅限单一 IDE | 仅训练期 | **MCP（默认 `stdio`）+ 通用 `SKILL.md`** |
| **额外 LLM API Key** | 摘要通常需额外配 Key | 通常需要 | 需 GPU 集群 | **核心路径零 LLM API Key**（宿主 AI 提炼，`mnemos` 确定性校验与入库） |
| **防投毒（ASI06）** | 易受间接提示注入 | 易中 *MemoryTrap* | 仅论文实验 | **防伪造 `draft` 隔离（14 天 TTL）+ 密钥脱敏 + 工具输出隔离** |

---

## ⚡ 30 秒看懂工作流

1. **动工前先召回**：你在 **Antigravity** 或 **Claude Code** 里接手任务，Agent 按 `skills/memory-recall/SKILL.md` 先调 `knowledge.search`，从只读原 Vault + `compiled-wiki` 召回相关历史决策与避坑经验。
2. **验证后再反哺**：修完 Bug 且测试通过（退出码 `0`）后，Agent 按 `skills/memory-feedback/SKILL.md` 调用 `feedback.propose_card(...)`，提交结构化结论与 `provenance` 溯源。
3. **隔离审查与转正**：`mnemos` 自动脱敏、拦截原始日志转储、匹配建议 `[[wikilinks]]`，以 **`draft`** 状态（14 天 TTL）提交至独立 Git 仓 `compiled-wiki`——**绝不触碰你的原 Obsidian 库**。你通过 `mnemos keep <card_id>` 一键确认转正。
4. **跨工具复利**：次日在 **Cursor** 或 **Codex** 遇到同类问题，`knowledge.search` 秒级召回，告别重复排障。

---

## 🏗️ 单仓双 Agent 架构

`mnemos` 在同一开源仓库中拆分为**两个职责完全解耦的 Agent**，仅共享一套 SSOT 契约（`contracts/`）与纯本地盘 SQLite WAL 存储（`store/`）：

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

- **部分 1：`knowledge_agent`（只读路径）**：显式白名单 SHA-256 增量扫描（本地文件监听 + 可定制 Cron 兜底）、`jieba` 预分词 + 加权 SQLite FTS5 BM25（`title 5× / tags 3× / body 1×`）、可选 `sqlite-vec` + RRF ($k=60$) 优雅降级，以及只读 **Knowledge MCP**。
- **部分 2：`feedback_agent`（受控写路径）**：经 **Feedback MCP** 接收任意 AI 工具提交的结构化提案，执行确定性正则脱敏与非信任工具输出拦截，默认全部入 `draft`（防伪造硬信号），支持本地 Git 提交独立核验，并在 `filelock` 保护下向独立 `compiled-wiki` Git 仓提交 Zep 双时态卡片。

<details>
<summary><b>📂 展开查看完整源码目录规划</b></summary>

```text
mnemos/
├── pyproject.toml                       # Python 3.11+, pydantic, mcp, jieba, watchdog, pyyaml, filelock
├── config.example.yaml                  # 纯占位符模板（白名单挂载 + 可定制 schedule 习惯）
├── skills/
│   ├── memory-recall/SKILL.md           # 跨工具召回技能
│   └── memory-feedback/SKILL.md         # 跨工具已验证反哺技能
├── docs/
│   ├── technical-specification.zh-CN.md # 完整中文 Agent 技术方案与实现规范
│   ├── technical-specification.md       # 完整英文 Technical Specification
│   ├── architecture.md                  # 拓扑图、读写时序图、DRY 类图与状态机
│   ├── algorithms-and-papers.md         # BM25/Jieba/RRF、A-MEM、Zep、LLM-Wiki、WiCER 与 BibTeX
│   └── security-and-mcp.md              # OWASP ASI06、MCP 三件套加固与 WAL 约束
├── src/mnemos/                          # （Stage 1 & Stage 2 编码实现目录）
│   ├── contracts/schemas.py             # Pydantic v2 SSOT 数据契约
│   ├── store/state_db.py                # SQLite WAL + 加权 FTS5 + 可选 sqlite-vec
│   ├── knowledge_agent/                 # mount, scanner, watcher, search, mcp_server
│   ├── feedback_agent/                  # sanitizer, signal_gate, compiler, maintenance, mcp_server
│   ├── daemon.py                        # 可选后台守护进程（Watcher + 定时扫描/归档）
│   └── cli.py                           # init / scan / recall / serve / inbox / keep / rollback / doctor
└── tests/                               # 白名单安全、FTS5 中文、ASI06 防投毒、MCP 加固与 CLI 测试
```

</details>

---

## 🚀 快速上手

> Stage 1 落地后，仅需 Python 3.11+，**无需外部数据库、无需额外配置 LLM API Key** 即可本地运行：

### 1. 安装依赖

```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos

# 推荐使用 uv，或使用 pip
uv sync
# 或: pip install -e .

# 可选：安装实验性 sqlite-vec 混合检索增强
# pip install -e ".[vec]"
```

### 2. 配置白名单并构建索引

```bash
cp config.example.yaml config.yaml
# 编辑 config.yaml：填写你的 vault_root、include 白名单与纯本地磁盘 state_dir

mnemos doctor          # 体检：检查 WAL 本地盘安全性、白名单与分词器状态
mnemos scan            # 执行 SHA-256 增量扫描与 jieba FTS5 索引
mnemos recall "fts5"   # 验证本地毫秒级检索
```

### 3. 接入你的 AI 工具（默认 `stdio`，零开放端口）

将 `mnemos-knowledge` 与 `mnemos-feedback` 加入 AI 工具的 MCP 配置，并加载 `skills/memory-recall` 与 `skills/memory-feedback`：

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
<summary><b>🔌 各主流 AI 工具接入指引（Antigravity / Claude Code / Cursor / Codex）</b></summary>

- **Antigravity**：在 MCP 配置中加入上方 `mcpServers`，并将 `skills/memory-recall` 与 `skills/memory-feedback` 放入 `.agents/skills/`（或全局 `~/.gemini/config/skills/`）。
- **Claude Code**：运行 `claude mcp add mnemos-knowledge -- mnemos serve knowledge` 与 `claude mcp add mnemos-feedback -- mnemos serve feedback`，并将两份 `SKILL.md` 放入 `.claude/skills/`。
- **Cursor / Windsurf**：将 `mcpServers` 写入 `.cursor/mcp.json`（或全局 MCP 设置），并在 `.cursor/rules/` 中引用两份技能规则。
- **可选共享 HTTP 模式**：运行 `mnemos serve knowledge --http`（强制 `127.0.0.1` + `Origin` 403 校验 + `MNEMOS_MCP_TOKEN` 鉴权）。

</details>

<details>
<summary><b>🃏 双时态反哺卡片示例（<code>compiled-wiki/cards/*.md</code>）</b></summary>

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

</details>

---

## 🧰 MCP 工具与 CLI

### 完整 MCP 工具表（共 10 个）

| MCP 服务 | 工具名 | 核心能力与安全边界 |
| :--- | :--- | :--- |
| **Knowledge MCP** *(只读)* | `knowledge.search` | `jieba` + 加权 FTS5 BM25（+ 可选 RRF 向量）检索；默认排除 `draft`/`superseded`/`archived` |
| | `knowledge.read` | 读取规范化后的白名单笔记或卡片（强拦截 `..` 与符号链接逃逸） |
| | `knowledge.traverse` | 基于 `doc_index` 的 1–2 跳 `[[wikilink]]` 图谱遍历 |
| | `knowledge.list` | 按 `source_kind`、`status`、`tag` 浏览已索引文档与卡片 |
| | `knowledge.status` | 查看索引数量、上次扫描时间及向量检索健康/降级状态 |
| **Feedback MCP** *(受控写)* | `feedback.propose_card` | 脱敏 + 防投毒检查 → 写入 `compiled-wiki`（默认 `draft`）→ 返回建议链接与潜在冲突 |
| | `feedback.confirm_card` | 经本地 Git 核验或用户显式 `/keep` 确认后，将 `draft` 晋升为 `active` |
| | `feedback.supersede_card` | 非破坏性更新：旧卡片标记 `superseded`（填 `valid_until`），新卡片通过 `supersedes` 关联 |
| | `feedback.list_drafts` | 查看所有待审 `draft` 卡片及剩余 14 天 TTL |
| | `feedback.log_feedback` | 脱敏记录人工 `+1`/`-1` 反馈至 `traces.jsonl` 与 `state.db` |

### 常用 CLI 命令
`mnemos init` · `mnemos scan [--rebuild]` · `mnemos recall "<query>"` · `mnemos serve {knowledge|feedback} [--http]` · `mnemos daemon` · `mnemos inbox` · `mnemos keep <card_id>` · `mnemos rollback <ref>` · `mnemos doctor`

---

## 🔒 安全与存储硬约束

| 存储层 | 物理位置 | 权威性 | 是否入 Git | 允许网盘同步 |
| :--- | :--- | :--- | :---: | :---: |
| **用户 Vault** | 用户原目录（只读白名单） | 知识权威（只读） | 用户自管 | 用户自管 |
| **`compiled-wiki`** | 独立本地 Git 仓库 | 知识权威（受控写） | 是（自动 commit） | 是（仅通过 Git） |
| **`traces.jsonl`** | 纯本地盘 `.mnemos-state/` | 轨迹权威（追加、脱敏） | 否 | 否 |
| **`state.db`** | 纯本地盘 `.mnemos-state/` | 可重建索引（SQLite WAL） | 否 | **禁止**（WAL 不支持网盘） |

- **OWASP ASI06 防护**：拒绝原始工具输出整段入卡片；`propose_card` 不可伪造 `active`；未确认 `draft` 14 天自动归档。
- **MCP 安全加固**：默认 `stdio` 零开放端口；可选 HTTP 强制 `127.0.0.1` + `Origin 403` + Bearer Token 三件套。

---

## 📖 引用的核心论文、算法与安全规范

`mnemos` 的每一项架构决策均基于可查证的学术论文与官方规范，并透明记录了**评估后明确排除**的重型组件：

| 引用来源 | 作者 / 出处 | 在 `mnemos` 中的采纳机制与工程边界 |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu 等, *NeurIPS 2025* ([agiresearch/A-mem](https://github.com/agiresearch/A-mem)) | 借鉴 Zettelkasten 原子卡片、动态双向 `[[wikilinks]]` 与跨笔记演化，外层叠加防投毒门控。 |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen 等 ([getzep/graphiti](https://github.com/getzep/graphiti)) | 采纳**双时态模型**（$T$ 生效轴 `valid_from`/`valid_until` 与 $T'$ 记录轴 `recorded_at`）及非破坏性 `supersedes` 链，落盘于 Markdown + SQLite 而非 Neo4j。 |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming 等 (2026)；Karpathy *LLM Wiki* 模式 | 借鉴增量编译 Markdown Wiki、`index.md` 目录、追加写 `log.md` 与 Error Book 机制，适配至带门控的对话反哺。 |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | 受 CEGAR 启发的 *Compile → Evaluate → Refine* 诊断探针；因论文实测约 50 分钟 / \$1–2，**严禁进入实时路径**，仅作可选低频离线批处理。 |
| **Reciprocal Rank Fusion (RRF)** | Cormack, Clarke & Büttcher, *ACM SIGIR 2009* | 无量纲倒数排名融合公式 $\sum \frac{1}{k + \text{rank}_r(d)}$（$k=60$），稳健融合 BM25 与可选 `sqlite-vec` 排序。 |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009)；SQLite FTS5 | 应用层 `jieba.cut_for_search()` 预分词，解决 SQLite `unicode61` 对中文整句零命中的缺陷。 |
| **OWASP ASI06 (2026)** | OWASP Top 10 for Agentic Applications；Cisco *MemoryTrap* | 指导只读白名单、非信任工具输出隔离、防伪造 `draft` 14 天 TTL 与敏感凭据脱敏。 |
| **MCP 规范 & SQLite WAL** | [modelcontextprotocol.io](https://modelcontextprotocol.io/specification)；[sqlite.org/wal.html](https://www.sqlite.org/wal.html) | 默认 `stdio`；可选 HTTP 强制三件套加固；`state.db` 严禁放入网盘同步目录。 |

> **MVP 明确排除的组件**：**ReAPO**（`Nghi-Dao/ReAPO`，基于 `verl` 的 RLVR 训练）、**MemRSI**（`arXiv:2611.36706`，SFT + SC-GRPO 策略训练）、**ReMe**（`agentscope-ai/ReMe`，与 `compiled-wiki` 功能重叠违背 DRY）及 **AgentScope 2.0 / Ray**。详见 [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md)（含完整 BibTeX）。

---

## ❓ 常见问题 (FAQ)

<details>
<summary><b><code>mnemos</code> 会修改或污染我现有的 Obsidian 知识库吗？</b></summary>
绝对不会。你的原 Vault 通过显式 <code>include</code> 白名单以严格只读方式挂载；所有 Agent 反哺卡片写入独立的 <code>compiled-wiki</code> Git 仓库，SQLite 与 JSONL 运行态存放在库外的 <code>.mnemos-state/</code>。
</details>

<details>
<summary><b>运行 <code>mnemos</code> 需要额外配置 OpenAI / Anthropic API Key 吗？</b></summary>
不需要。核心召回与反哺路径上，调用 MCP 的宿主 AI 工具本身就是大模型；<code>mnemos</code> 内核仅做确定性脱敏、校验、索引与 Git 提交，零额外 Token 费用。
</details>

<details>
<summary><b>为什么不直接用 Mem0、Graphiti 或 ReMe？</b></summary>
Graphiti 需部署 Neo4j/FalkorDB 并依赖外部 LLM；Mem0 以向量库为核心；ReMe 与用户已有 Markdown 库重叠且无原生 Antigravity 支持。<code>mnemos</code> 坚持纯 Markdown 单一权威与零外部服务依赖。
</details>

<details>
<summary><b>支持 Windows 和中文 Markdown 笔记吗？</b></summary>
完全支持。中文检索在写入 FTS5 前统一经 <code>jieba.cut_for_search()</code> 预分词；多进程并发通过 <code>filelock</code> + SQLite WAL 保证安全；Windows 监听配合可配置 Cron 增量扫描兜底。
</details>

---

## 📚 完整文档导航

- **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)** | **[Technical Specification (English)](docs/technical-specification.md)**
- **[架构与软件工程图](docs/architecture.md)**
- **[算法、论文与 BibTeX 引用](docs/algorithms-and-papers.md)**
- **[安全、存储与宿主集成规范](docs/security-and-mcp.md)**
- **[配置模板](config.example.yaml)**

---

## 🗺️ 路线图

- [x] **阶段 0（设计、可行性审计与工程规范定稿）**：双 Agent 边界、全核实论文引用、防伪造安全模型、SQLite DDL 与通用 `SKILL.md`。
- [ ] **阶段 1（`knowledge_agent`）**：`MountSpec` 白名单扫描、`jieba` + 加权 FTS5 BM25、可选 `sqlite-vec` RRF 降级与 Knowledge MCP（`stdio` + 可选 HTTP）。
- [ ] **阶段 2（`feedback_agent`）**：Feedback MCP（`propose_card` / `confirm_card` / `supersede_card`）、`Sanitizer`、`SignalGate`、`filelock` Git 提交至 `compiled-wiki` 与 CLI `inbox` / `keep` / `rollback`。
- [ ] **阶段 3（低频维护与可选扩展）**：14 天 `draft` TTL 自动归档、A-MEM 跨天合并、可选 WiCER 离线质检与按需 CodeGraph 接入。

## 🤝 参与贡献

欢迎提交 Issue 与 Pull Request，尤其欢迎检索评测集、安全防投毒测试与更多 AI 客户端技能适配：
1. Fork 本仓库并创建功能分支（`git checkout -b feat/your-feature`）。
2. 遵循 [`docs/technical-specification.zh-CN.md`](docs/technical-specification.zh-CN.md) 中的 6 条系统不变量并补充单元测试。
3. 本地通过 `pytest` 与 `ruff check .` 后提交 Pull Request。

## 🙏 致谢

本项目在架构与方法论上受益于 **A-MEM**、**Zep / Graphiti**、**LLM-Wiki**、**WiCER**、**SIGIR 2009 RRF**、**OWASP ASI06** 以及 **Model Context Protocol** 开源生态。

## 📄 开源协议

[MIT](LICENSE) © 2026 Dorabighead
