<div align="center">

# 🧠 mnemos

**面向所有 AI Agent 的本地文件原生、MCP 优先长期记忆与自我进化知识底座**

*Host-Agnostic, File-Native, MCP-First Memory & Self-Evolving Knowledge Hub for ALL AI Agents*

**简体中文** | [English](README_EN.md)

[核心原理](#一30-秒讲透两个核心疑问) · [5 层架构](#二完整-5-层架构图含全部论文算法与自我强化闭环) · [真实调用示例](#三端到端真实调用示例json-输入输出与磁盘变化) · [快速上手](#四快速上手支持任意-ai-agent) · [MCP 工具](#五mcp-工具与-cli-速查) · [论文与算法引用](#七引用的核心论文算法与安全规范) · [FAQ](#八常见问题-faq)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-blue.svg)](pyproject.toml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP_(stdio_%7C_HTTP)-8B5CF6.svg)](docs/security-and-mcp.md)
[![Host-Agnostic](https://img.shields.io/badge/Agents-Universal_MCP_%2B_Skills-10B981.svg)](docs/architecture.md)
[![Security: OWASP ASI06](https://img.shields.io/badge/Security-OWASP_ASI06_Aware-EF4444.svg)](docs/security-and-mcp.md)

</div>

> [!NOTE]
> **当前里程碑 — Stage 0（架构、可行性审计与完整技术规范已定稿）**：全部 MCP 契约、SQLite WAL + FTS5 DDL、防投毒安全模型与通用 `SKILL.md` 已冻结，即将按 [完整 Agent 技术方案](docs/technical-specification.zh-CN.md) 推进 Stage 1–3 编码实现。

---

## 一、30 秒讲透两个核心疑问

`mnemos`（取自希腊神话记忆女神 *Mnemosyne*）是一个**完全宿主无关（Host-Agnostic）**的本地记忆与知识进化引擎。无论你用 **Claude Code、Cursor、Codex、Windsurf、Cline、Antigravity**，还是 **LangGraph、AgentScope、CrewAI 或自研 Python/TS Agent**，只要支持 MCP 协议，就能共享同一套长期记忆与反哺闭环。

### 1. “双 Agent”是两个额外烧钱的大模型吗？
**不是！核心读写路径零 LLM API Key、零额外 Token 费用。**
- 思考、总结、写代码由你正在使用的**宿主 AI Agent** 完成；
- `mnemos` 里的两个本地 Agent 是**确定性的 MCP 服务端**：
  - **`knowledge_agent`（只读路径）**：增量扫描 Markdown、做 `jieba` 分词与加权 BM25 / RRF 检索，毫秒级返回结果；
  - **`feedback_agent`（受控写路径）**：接收任意 AI 通过 MCP 提交的结构化经验，做确定性正则脱敏、防投毒校验、相似卡片匹配、双时态卡片编译与 Git 原子提交。
- 只有在 **Stage 3 可选离线批处理**（如 WiCER 诊断探针）时，才按需配置离线模型。

### 2. 磁盘上到底有哪 3 个区域？会不会把我的 Obsidian 库搞乱？
**物理三区完全隔离，你的原知识库绝对只读、零重构**：

```text
你的本地磁盘
├── 1. 原知识库 Vault（如 Obsidian）      ──▶ [绝对只读] 仅按白名单 glob 扫描，绝不写入任何文件
├── 2. compiled-wiki/（独立 Git 仓库）    ──▶ [受控可写] 存放反哺卡片 cards/*.md、index.md、log.md（可 Git 同步）
└── 3. .mnemos-state/（纯本地盘，禁网盘）  ──▶ [运行态]   traces.jsonl（权威轨迹）+ state.db（SQLite WAL 可重建索引）
```

---

## 二、完整 5 层架构图（含全部论文算法与自我强化闭环）

`mnemos` 坚持 **快路径（实时毫秒级）与慢路径（离线演化与自我强化）严格分离**，每一篇引用论文和核心算法都有明确的工程落点：

```mermaid
flowchart TD
    subgraph L1["第 1 层: 任意 AI Agent 与通用技能层 (彻底去宿主化)"]
        AGENTS["Claude Code / Cursor / Codex / Windsurf / Cline / Antigravity / LangGraph / 自研 Agent"]
        SKILLS["通用技能包: skills/memory-recall & skills/memory-feedback (或系统提示词)"]
        AGENTS --- SKILLS
    end

    subgraph L2["第 2 层: 统一 MCP 协议与安全网关层"]
        MCP_K["Knowledge MCP (只读 | 默认 stdio 零端口 | 可选 127.0.0.1 HTTP + Origin 403 + Token)"]
        MCP_F["Feedback MCP (受控写 | 默认 stdio 零端口 | 可选 127.0.0.1 HTTP + Origin 403 + Token)"]
    end

    subgraph L3["第 3 层: 双 Agent 实时算法引擎层 (快路径 · 零额外 LLM API Key)"]
        subgraph KA["左支: knowledge_agent (读与检索算法)"]
            K1["SHA-256 白名单增量扫描 + 损坏 YAML 容错"]
            K2["Jieba 预分词 + 加权 Okapi BM25 (SQLite FTS5: 5x/3x/1x)"]
            K3["RRF 倒数排名融合 (SIGIR 2009, k=60) + 可选 sqlite-vec 优雅降级"]
            K1 --> K2 --> K3
        end
        subgraph FA["右支: feedback_agent (反哺与编译算法)"]
            F1["OWASP ASI06 防护: Sanitizer 脱敏隔离 + SignalGate 防伪造默认入 draft"]
            F2["LLM-Wiki 增量编译 (arXiv:2605.25480): 原子卡片 + index.md + log.md"]
            F3["Zep 双时态演进 (arXiv:2501.13956): T/T' 轴 + supersedes 非破坏更新"]
            F1 --> F2 --> F3
        end
    end

    subgraph L4["第 4 层: 低频离线演化与自我强化层 (慢路径批处理 · Stage 3)"]
        E_KB["知识演化线: A-MEM 双向链接演化 (NeurIPS 2025) + 14天 Draft TTL + Error Book + 可选 WiCER 探针"]
        E_RL["自我强化线 (宿主无关): Experience Buffer (traces + R) -> Reflector 候选 Skill diff -> PromotionGate (留出集 + 可选 AgentScope GeneralEvaluator + 人工审批回滚)"]
    end

    subgraph L5["第 5 层: 共享契约与三区物理隔离存储底座 (DRY SSOT)"]
        SSOT["contracts/ Pydantic SSOT (KnowledgeCard / Provenance / SearchHit / MountSpec)"]
        DB["纯本地盘 .mnemos-state/: state.db (SQLite WAL 可重建) + traces.jsonl (权威轨迹)"]
        VAULT["用户原 Vault (只读白名单 Markdown)"]
        CWIKI["compiled-wiki (独立 Git 仓 + filelock 串行提交)"]
    end

    AGENTS -->|"search / read / traverse"| MCP_K
    AGENTS -->|"propose_card / confirm_card / supersede_card / log_feedback"| MCP_F
    MCP_K --> K3
    MCP_F --> F1

    K1 -->|"只读"| VAULT
    K1 -->|"只读"| CWIKI
    K1 <--> DB
    K3 <--> DB

    F1 -->|"轨迹与反馈"| DB
    F3 -->|"写入 + git commit"| CWIKI
    F3 -->|"秒级刷新索引"| DB

    DB --> E_KB
    DB --> E_RL
    E_KB -->|"归档/合并"| CWIKI
    E_RL -->|"人工批准后更新"| SKILLS

    L3 -.->|"复用同一契约"| SSOT
    L4 -.->|"复用同一契约"| SSOT
```

### 为什么不直接用纯向量 RAG / 单 IDE 插件 / 重型 RL 框架？

| 维度 | 传统纯向量 RAG | 单一 IDE 记忆插件 | GPU RL 训练框架 | **`mnemos`（本项目）** |
| :--- | :--- | :--- | :--- | :--- |
| **数据权威层** | 黑盒向量库 | 私有 IDE 状态 | 模型权重 / 检查点 | **纯 Markdown + JSONL**（SQLite WAL 仅为可重建缓存） |
| **已有知识库** | 切块丢双链 | 常强迫改目录 | 不适用 | **零重构**（显式白名单、绝对只读挂载） |
| **跨 Agent 通用性** | 每个工具写胶水 | 仅限单一 IDE | 仅训练期 | **所有支持 MCP 的工具与自研 Agent 通用** |
| **额外 LLM API Key** | 通常需要 | 通常需要 | 需 GPU 集群 | **核心读写路径零 API Key** |
| **防投毒（ASI06）** | 易受间接注入 | 易中 *MemoryTrap* | 仅论文实验 | **防伪造 `draft` 14 天 TTL + 脱敏 + 工具输出隔离** |

---

## 三、端到端真实调用示例（JSON 输入输出与磁盘变化）

下面看一次完整的跨工具闭环（比如今天在 **Cursor** 排完坑，明天在 **Claude Code** 或 **自研 Agent** 直接避坑）：

### 步骤 1：任意 Agent 动工前召回（`knowledge.search`）
```json
// 请求
{ "tool": "knowledge.search", "args": { "query": "SQLite FTS5 中文零命中", "top_k": 3 } }

// 返回（默认只返回原库白名单笔记 + active 卡片，绝不混入未确认 draft）
{
  "hits": [
    {
      "doc_path": "wiki:/cards/kb-20261207-a1b2c3.md",
      "source_kind": "compiled_wiki",
      "card_id": "kb-20261207-a1b2c3",
      "title": "SQLite FTS5 中文检索必须先做 jieba 预分词",
      "status": "active",
      "score": 0.0327,
      "snippet": "FTS5 内置 unicode61 无法切分无空格中文，入库与查询前均需 jieba.cut_for_search()..."
    }
  ]
}
```

### 步骤 2：测试通过后反哺沉淀（`feedback.propose_card`）
```json
// 请求（由宿主 AI 提炼结构化结论，严禁粘贴原始终端日志）
{
  "tool": "feedback.propose_card",
  "args": {
    "title": "SQLite FTS5 中文检索必须先做 jieba 预分词",
    "summary": "unicode61 会把整句中文当成单一词元；在应用层用 jieba 空格预分词后再写入 FTS5 即可恢复召回。",
    "body": "在写入 doc_fts 前对 title/tags/body 调用 jieba.cut_for_search()，并用 bm25(doc_fts, 0.0, 5.0, 3.0, 1.0) 加权。",
    "tags": ["sqlite", "fts5", "chinese-nlp"],
    "provenance": {
      "acceptance_signal": "test_passed",
      "verified_commands": ["pytest tests/test_scanner_and_fts.py"]
    }
  }
}

// 返回（防伪造：默认写入 draft 并自动给出关联 [[wikilinks]] 与潜在冲突卡片）
{
  "card_id": "kb-20261207-a1b2c3",
  "status": "draft",
  "file": "compiled-wiki/cards/kb-20261207-a1b2c3.md",
  "suggested_links": ["[[kb-20261201-sqlite-wal]]"],
  "potential_conflicts": []
}
```

### 步骤 3：人工确认转正（`mnemos keep`）
在终端运行 `mnemos keep kb-20261207-a1b2c3`：卡片 Frontmatter 中的 `status` 由 `draft` 变为 `active`、`confidence` 变为 `confirmed`，自动提交到 `compiled-wiki` Git 仓并刷新 `state.db`。**下一秒，任何其他 AI Agent 即可通过 `knowledge.search` 召回该经验。**

<details>
<summary><b>🃏 展开查看落盘的双时态卡片完整内容（<code>compiled-wiki/cards/kb-20261207-a1b2c3.md</code>）</b></summary>

```yaml
---
id: "kb-20261207-a1b2c3"
title: "SQLite FTS5 中文检索必须先做 jieba 预分词"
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

## 四、快速上手（支持任意 AI Agent）

### 1. 安装与初始化（Python 3.11+，零外部数据库）
```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos
uv sync                # 或: pip install -e .
# 可选：启用实验性 sqlite-vec 混合向量检索 -> pip install -e ".[vec]"
# 可选：Stage 3 启用 AgentScope GeneralEvaluator -> pip install -e ".[eval]"

cp config.example.yaml config.yaml
# 编辑 config.yaml：填写 vault_root、include 白名单与纯本地磁盘 state_dir

mnemos doctor          # 体检：检查 WAL 本地盘安全性、白名单与 jieba 分词器
mnemos scan            # SHA-256 增量扫描并构建 FTS5 索引
mnemos recall "fts5"   # 终端快速验证检索
```

### 2. 任意 AI Agent 通用 MCP 接入（默认 `stdio`，零开放端口）
```json
{
  "mcpServers": {
    "mnemos-knowledge": { "command": "mnemos", "args": ["serve", "knowledge"] },
    "mnemos-feedback":  { "command": "mnemos", "args": ["serve", "feedback"] }
  }
}
```

<details>
<summary><b>🔌 各主流 AI 工具与自研 Agent 接入方式</b></summary>

- **Claude Code**：`claude mcp add mnemos-knowledge -- mnemos serve knowledge`（`feedback` 同理）；将 `skills/` 放入 `.claude/skills/`。
- **Cursor / Windsurf / Cline**：将 `mcpServers` 放入 `.cursor/mcp.json` 或客户端 MCP 设置；把两份 `SKILL.md` 加入 Rules。
- **Antigravity / Codex / OpenCode**：加入全局或工作区 MCP 配置，将两份 `SKILL.md` 放入对应 Skills 目录。
- **LangGraph / AgentScope / 自研 Python 或 TS Agent**：直接通过标准 MCP Client SDK 连接 `mnemos serve knowledge/feedback`（`stdio` 或 `--http`），并将两份 `SKILL.md` 拼入系统提示词即可。

</details>

<details>
<summary><b>📂 展开查看仓库源码目录规划</b></summary>

```text
mnemos/
├── pyproject.toml                       # Python 3.11+, pydantic, mcp, jieba, watchdog, pyyaml, filelock
├── config.example.yaml                  # 纯占位符模板（白名单 + 可定制 schedule 习惯）
├── skills/
│   ├── memory-recall/SKILL.md           # 通用召回技能
│   └── memory-feedback/SKILL.md         # 通用已验证反哺技能
├── docs/
│   ├── technical-specification.zh-CN.md # 完整中文 Agent 技术方案与实现规范
│   ├── technical-specification.md       # 完整英文 Technical Specification
│   ├── architecture.md                  # 5 层拓扑、端到端时序、DRY 类图与状态机
│   ├── algorithms-and-papers.md         # 算法公式、论文边界、剔除项说明与 BibTeX
│   └── security-and-mcp.md              # OWASP ASI06、MCP 三件套与 WAL 纯本地盘约束
├── src/mnemos/                          # Stage 1–3 实现代码目录
│   ├── contracts/schemas.py             # Pydantic v2 SSOT 数据契约
│   ├── store/state_db.py                # SQLite WAL + 加权 FTS5 + 可选 sqlite-vec
│   ├── knowledge_agent/                 # mount, scanner, watcher, search, mcp_server
│   ├── feedback_agent/                  # sanitizer, signal_gate, compiler, maintenance, mcp_server
│   ├── evolver/                         # Stage 3: Experience Buffer, Reflector, PromotionGate
│   ├── daemon.py                        # 可选后台 Watcher + 可定制调度
│   └── cli.py                           # init / scan / recall / serve / inbox / keep / rollback / doctor
└── tests/                               # 白名单安全、FTS5 中文、ASI06、MCP 加固与 CLI 测试
```

</details>

---

## 五、MCP 工具与 CLI 速查

| MCP 服务 | 工具名 | 核心能力与安全边界 |
| :--- | :--- | :--- |
| **Knowledge MCP** *(只读)* | `knowledge.search` | `jieba` + 加权 FTS5 BM25（+ 可选 RRF 向量）检索；默认排除 `draft`/`superseded`/`archived` |
| | `knowledge.read` | 读取白名单原文或卡片（强拦截 `..` 与符号链接逃逸） |
| | `knowledge.traverse` | 基于 `doc_index` 的 1–2 跳 `[[wikilink]]` 图谱遍历 |
| | `knowledge.list` | 按 `source_kind`、`status`、`tag` 列出索引清单 |
| | `knowledge.status` | 索引计数、上次扫描时间与向量降级健康状态 |
| **Feedback MCP** *(受控写)* | `feedback.propose_card` | 脱敏 + 防投毒检查 → 写入 `compiled-wiki`（默认 `draft`）→ 返回建议链接与潜在冲突 |
| | `feedback.confirm_card` | 经本地 Git 核验或用户显式确认后将 `draft` 晋升为 `active` |
| | `feedback.supersede_card` | 非破坏性更新：旧卡片标 `superseded`（填 `valid_until`），新卡片填 `supersedes` |
| | `feedback.list_drafts` | 查看待审 `draft` 卡片及剩余 14 天 TTL |
| | `feedback.log_feedback` | 脱敏记录人工 `+1`/`-1` 反馈至 `traces.jsonl` 与 `state.db`（喂给 Stage 3 自我强化） |

**核心 CLI**：`mnemos init` · `mnemos scan [--rebuild]` · `mnemos recall "<query>"` · `mnemos serve {knowledge|feedback} [--http]` · `mnemos daemon` · `mnemos inbox` · `mnemos keep <card_id>` · `mnemos rollback <ref>` · `mnemos doctor`

---

## 六、安全与存储硬约束

- **OWASP ASI06（MemoryTrap）防护**：原 Vault 绝对只读白名单；非信任工具输出禁止整段入卡片；`propose_card` 防伪造默认入 `draft`（14 天 TTL 自动归档）；全量正则脱敏密钥与隐私。
- **MCP 三件套防护**：默认 `stdio` 零开放端口；可选 `--http` 强制 `127.0.0.1` + `Origin` 403 校验（防 DNS rebinding）+ Bearer Token 鉴权。
- **SQLite WAL 纯本地盘约束**：`state.db` 与 `traces.jsonl` 严禁放入 OneDrive / Dropbox 等网盘同步目录；仅独立 Git 仓 `compiled-wiki` 参与同步，且并发提交受 `filelock` 保护。

---

## 七、引用的核心论文、算法与安全规范

| 引用来源 | 作者 / 出处 | 在 `mnemos` 中的精准落点与边界 |
| :--- | :--- | :--- |
| **A-MEM** ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Wujiang Xu 等, *NeurIPS 2025* ([agiresearch/A-mem](https://github.com/agiresearch/A-mem)) | 第 4 层知识演化：Zettelkasten 原子卡片、动态双向 `[[wikilinks]]` 与跨笔记演化，外层叠加 ASI06 门控。 |
| **Zep / Graphiti** ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Preston Rasmussen 等 ([getzep/graphiti](https://github.com/getzep/graphiti)) | 第 3 层编译：**双时态模型**（$T$ `valid_from/valid_until` + $T'$ `recorded_at`）与 `supersedes` 非破坏链，纯 Markdown 实现，不引 Neo4j。 |
| **LLM-Wiki** ([arXiv:2605.25480](https://arxiv.org/abs/2605.25480)) | Haoliang Ming 等 (2026)；Karpathy *LLM Wiki* | 第 3/4 层：`compiled-wiki` 增量编译 + `index.md` + `log.md` + Error Book 自纠错。 |
| **WiCER** ([arXiv:2605.07068](https://arxiv.org/abs/2605.07068)) | Juan M. Huerta (2026) | 第 4 层可选离线质检：CEGAR 诊断探针循环（因论文实测约 50 分钟 / \$1–2，严禁进快路径）。 |
| **RRF** (*ACM SIGIR 2009*) | Cormack, Clarke & Büttcher | 第 3 层检索：无量纲倒数排名融合 $\sum \frac{1}{k + \text{rank}_r(d)}$（$k=60$）合并 BM25 与可选 `sqlite-vec`。 |
| **Okapi BM25 + Jieba** | Robertson & Zaragoza (2009)；SQLite FTS5 | 第 3 层检索：应用层 `jieba.cut_for_search()` 预分词解决 SQLite `unicode61` 中文零命中缺陷。 |
| **OWASP ASI06 (2026)** | OWASP Agentic Top 10；Cisco *MemoryTrap* | 第 3 层安全门控：指导只读白名单、工具输出隔离、`draft` 14 天 TTL 与脱敏。 |
| **AgentScope Eval** | [agentscope-ai/agentscope](https://github.com/agentscope-ai/agentscope) | 第 4 层 Stage 3 可选评测插件：复用 `GeneralEvaluator` 对候选 `SKILL.md` 做留出集回放（不引入重型主运行时）。 |

> **实事求是声明（明确剔除/仅作灵感参考）**：**ReAPO**（`Nghi-Dao/ReAPO`，`verl` RLVR）与 **MemRSI**（`arXiv:2611.36706`，SFT+SC-GRPO）为 GPU 模型训练框架，第 4 层仅借鉴其“反思 → 基准回放门控”思想自研轻量 `Reflector + PromotionGate`；**ReMe**（`agentscope-ai/ReMe`）与 `compiled-wiki` 功能重叠已剔除。完整 BibTeX 见 [`docs/algorithms-and-papers.md`](docs/algorithms-and-papers.md)。

---

## 八、常见问题 (FAQ)

<details>
<summary><b>1. 这个项目只给 Antigravity 用，还是所有 Agent 都能用？</b></summary>
面向<b>所有 AI Agent 通用</b>。核心能力全部通过标准 MCP 协议与通用 <code>SKILL.md</code> 暴露，Claude Code、Cursor、Codex、Windsurf、Cline、Antigravity、LangGraph、AgentScope 或自研脚本均可无缝接入，零宿主锁定。
</details>

<details>
<summary><b>2. 会修改或污染我现有的 Obsidian 知识库吗？</b></summary>
绝对不会。原 Vault 严格只读白名单挂载；反哺卡片写入独立的 <code>compiled-wiki</code> Git 仓库，SQLite/JSONL 存放在库外纯本地盘 <code>.mnemos-state/</code>。
</details>

<details>
<summary><b>3. 自我强化闭环会不会擅自改坏我的核心提示词或规则？</b></summary>
不会。第 4 层 <code>Reflector</code> 只生成候选 diff 进暂存区，必须通过留出集无回归验证且经<b>人工批准</b>才合入并打 Git Tag（支持一键回滚）；且受保护规则（如 <code>protected_skills</code>）禁止任何候选修改。
</details>

<details>
<summary><b>4. 定时扫描与实时监听可以按个人习惯关掉或改频率吗？</b></summary>
可以。<code>config.yaml</code> 的 <code>schedule</code> 块支持自由切换本地 Watcher、自定义 <code>scan_cron</code> / <code>maintenance_cron</code>，或留空改为纯手动执行。
</details>

---

## 📚 完整文档与路线图

- **[完整 Agent 技术方案（简体中文）](docs/technical-specification.zh-CN.md)** | **[Technical Specification (English)](docs/technical-specification.md)**
- **[架构与软件工程图](docs/architecture.md)** · **[算法、论文与 BibTeX](docs/algorithms-and-papers.md)** · **[安全与 MCP 规范](docs/security-and-mcp.md)** · **[配置模板](config.example.yaml)**

- [x] **Stage 0（设计、可行性审计与规范定稿）**：5 层双 Agent 架构、全核实论文引用、SQLite DDL、防投毒安全模型与通用 Skills。
- [ ] **Stage 1（`knowledge_agent`）**：白名单扫描、`jieba` + 加权 FTS5 BM25、可选 `sqlite-vec` RRF 降级与 Knowledge MCP。
- [ ] **Stage 2（`feedback_agent`）**：Feedback MCP、`Sanitizer`、`SignalGate`、`filelock` Git 提交与 CLI `inbox / keep / rollback`。
- [ ] **Stage 3（离线演化与自我强化）**：14 天 TTL 归档、A-MEM 跨笔记演化、`Experience Buffer -> Reflector -> PromotionGate`（可选 `AgentScope GeneralEvaluator`）与可选 WiCER 批处理。

## 🤝 参与贡献 & 📄 开源协议

欢迎提交 Issue / PR（Fork → 分支 → 遵循 [`docs/technical-specification.zh-CN.md`](docs/technical-specification.zh-CN.md) 6 条不变量并附单测 → `pytest` & `ruff` → PR）。本项目基于 **[MIT License](LICENSE)** 开源 © 2026 Dorabighead。
