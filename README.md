<div align="center">

# 🧠 mnemos

**面向所有 AI Agent 的本地文件原生、MCP 优先长期记忆与自我进化知识底座**

*Host-Agnostic, File-Native, MCP-First Memory & Self-Evolving Knowledge Hub for ALL AI Agents*

**简体中文** | [English](README_EN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-8B5CF6.svg)](docs/security-and-mcp.md)
[![Host-Agnostic](https://img.shields.io/badge/Agents-Universal-10B981.svg)](docs/architecture.md)

</div>

> [!NOTE]
> **当前处于 Stage 0（架构与工程规范已定稿）**：完整契约、SQLite DDL 与安全规范见 [docs/technical-specification.zh-CN.md](docs/technical-specification.zh-CN.md)，即将进入 Stage 1 编码实现。

---

## ✨ 这是什么项目？

`mnemos` 是一个**完全宿主无关、零数据库锁定**的本地记忆与知识反哺中枢。它把你现有的 Markdown / Obsidian 笔记与经过验证的 AI 协作经验整合为统一的长期记忆层，让 **Claude Code、Cursor、Codex、Windsurf、Cline、Antigravity、LangGraph、AgentScope 或任意自研 Agent** 都能通过标准 **MCP + `SKILL.md`** 共用同一份记忆：

- **原知识库绝对只读、零重构**：通过白名单挂载你现有的 Markdown / Obsidian 笔记，不改目录、不写脏文件。
- **核心读写零额外 LLM API Key**：思考与总结由你的宿主 AI 完成，`mnemos` 内核只做毫秒级的确定性检索、脱敏、防投毒门控与 Git 原子提交。
- **双 Agent 解耦**：`knowledge_agent` 专注只读增量扫描与混合检索；`feedback_agent` 专注受控反哺编译、双时态演进与防投毒隔离（默认写入 `draft`，14 天 TTL，核验或 `mnemos keep` 后转 `active`）。
- **持续自我强化（Stage 3）**：通过宿主无关的经验轨迹池与人工审批门控，持续沉淀并优化通用 `SKILL.md`。

---

## 🏗️ 整体 5 层架构

<p align="center">
  <img src="docs/assets/architecture.svg" alt="mnemos 5-layer architecture" width="100%" />
</p>

> 算法与机制参考自 **A-MEM**、**Zep / Graphiti**、**LLM-Wiki**、**WiCER**、**SIGIR 2009 RRF**、**OWASP ASI06** 与 **AgentScope Eval**，详细选型边界与论文出处见 [docs/algorithms-and-papers.md](docs/algorithms-and-papers.md)。

---

## 🚀 快速上手

### 1. 安装与索引构建
```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos
uv sync                               # 或: pip install -e .
cp config.example.yaml config.yaml    # 填写你的白名单 vault_root 与纯本地 state_dir

mnemos doctor                         # 校验 WAL 纯本地盘、白名单与 jieba 分词
mnemos scan                           # SHA-256 增量扫描并构建 FTS5 索引
mnemos recall "fts5"                  # 终端验证召回
```

### 2. 任意 AI Agent 接入 MCP（默认 `stdio`，零开放端口）
```json
{
  "mcpServers": {
    "mnemos-knowledge": { "command": "mnemos", "args": ["serve", "knowledge"] },
    "mnemos-feedback":  { "command": "mnemos", "args": ["serve", "feedback"] }
  }
}
```

将 [`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md) 与 [`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md) 放入你的 AI 工具技能目录（或系统提示词），即可实现“**动工前先召回 → 验证通过后反哺 `draft` → `mnemos keep` 转正共享**”的跨工具闭环。

---

## 🧰 MCP 工具一览

| MCP 服务 | 工具 | 作用 |
| :--- | :--- | :--- |
| **Knowledge MCP** *(只读)* | `search` / `read` / `traverse` / `list` / `status` | `jieba + FTS5 BM25`（可选 `sqlite-vec` RRF 降级）检索、读取原文与 `[[wikilink]]` 跳转 |
| **Feedback MCP** *(受控写)* | `propose_card` / `confirm_card` / `supersede_card` / `list_drafts` / `log_feedback` | 脱敏与防 ASI06 门控、双时态卡片提交、非破坏性覆盖与人工反馈记录 |

---

## 📚 详细文档

- [完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md) · [Technical Specification (English)](docs/technical-specification.md)
- [架构与软件工程图](docs/architecture.md) · [算法与论文参考](docs/algorithms-and-papers.md) · [安全与 MCP 规范](docs/security-and-mcp.md) · [配置模板](config.example.yaml)

## 📄 开源协议

[MIT](LICENSE) © 2026 Dorabighead
