<div align="center">

# 🧠 mnemos

**让你的 AI 真正记住踩过的坑——本地优先、跨工具通用的长期记忆与自进化知识库**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22.13+](https://img.shields.io/badge/Node-22.13%2B-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-Monorepo-3178C6.svg)](pnpm-workspace.yaml)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-8B5CF6.svg)](#mcp-工具参考)

[为什么做](#为什么做-mnemos) · [架构与流程](#整体架构与运行机制) · [知识图谱可视化](#知识图谱可视化) · [算法与论文映射](#核心模块与算法映射) · [详细使用指南](#详细使用指南) · [MCP 工具参考](#mcp-工具参考) · [路线图](#路线图)

</div>

---

## 为什么做 mnemos？

在搭建自己的个人知识库时，我反复遇到同一个痛点：**AI 实在太容易忘事了**——昨天刚踩过的坑、敲定的工程规范，换个新会话或者触发一次 `/compact` 上下文压缩，它转头又犯一模一样的错。

恰巧这段时间在研究 **AgentScope** 和 **LangGraph**；另外我平时订阅了太多 AI 前沿邮件没时间逐封看，就自己写了一个**邮件分析 Agent** 每天帮我筛出必读前沿。日报里推的两篇研究让我瞬间理清了思路：

- **MemRSI**：记忆不能只是无序文本，而要具备**结构化记忆、来源证据和可验证操作**，每次变更都要在跨会话回归题上同时检验**新收益**与**旧题不退步**；
- **Self-Rewriting Weights**：直接改模型权重虽然能跨会话生效，但**副作用极难隔离、难以回滚**。

于是有了 `mnemos`：**不训权重、不另起割裂目录**，用「**Skill 编排 → 单进程 MCP 记忆底座 → LangGraph 后台回归评测 → 按你原目录结构路由合入与 Git 回滚 → 自动导航总览与一键脱敏展示**」让所有 AI 工具共用一套越用越准、越用越厚的个人知识库。

---

## 整体架构与运行机制

为避免把静态分层、门控流程与调用顺序混在一张图里，`mnemos` 用 **3 张专用图** 分别表达系统边界、数据决策与运行时序：

### 1. 系统架构图（静态分层 · 进程边界 · 存储权限）

<p align="center">
  <img src="docs/assets/system-architecture.svg" alt="mnemos 系统架构图" width="100%" />
</p>

### 2. 核心数据与门控流程图（去噪暂存 + MemRSI 回归合入原库）

<p align="center">
  <img src="docs/assets/workflow.svg" alt="mnemos 核心流程图" width="100%" />
</p>

### 3. 端到端运行时序图（召回 → 暂存沉淀 → 回归门控合入原库）

<p align="center">
  <img src="docs/assets/sequence.svg" alt="mnemos 运行时序图" width="100%" />
</p>

整个系统分 **4 层**，职责边界清晰：

1. **宿主 AI Agent 层**：你正在使用的任意客户端（Claude Code / Cursor / Codex / Antigravity / Windsurf / Cline / LangGraph / AgentScope / 自研 Agent）。
2. **Skill 编排与抗压缩规则层（位于 MCP 之前）**：MCP 只暴露原子工具，真正负责编排“**什么时候调、按什么顺序调**”的是前置 **Skill（`SKILL.md`）**：
   - [`skills/memory-recall/SKILL.md`](skills/memory-recall/SKILL.md)：动工前编排调用 `knowledge.search` → `knowledge.read` 召回相关经验；
   - [`skills/memory-feedback/SKILL.md`](skills/memory-feedback/SKILL.md)：沉淀经验时先调 `feedback.check_similar` 查重判冲突，再调 `feedback.propose_card` 写入暂存草稿；
   - 根目录 `AGENTS.md` / `CLAUDE.md` / `.cursorrules`（模板见 [`rules/AGENTS.md.example`](rules/AGENTS.md.example)）：每轮由客户端原样重注，防止对话 `/compact` 压缩后忘记调用 Skill。
3. **前后台双进程服务层**：
   - **前台单进程 MCP 底座（`mnemos serve`）**：单进程暴露 `knowledge.*` 与 `feedback.*`（可选 `--readonly` 严格只读），内部通过 `StoragePort` 路径沙箱**严禁 AI 直接裸写原 Vault**，彻底消除多进程 SQLite 写锁竞争（统一 `WAL + busy_timeout=5000 + BEGIN IMMEDIATE`）。
   - **后台多智能体自进化服务（`mnemos evolve` / `POST /api/evolution/run`）**：采用全栈 TypeScript **Multi-Agent ReAct Harness**（`AgentRuntime` + 7 共享只读工具 + 4 专职 Agent：`WeaverAgent` 增量游标织网、`ReflectorAgent` 冲突/错题聚类升维、`CriticAgent` MemRSI 对抗门禁裁判 + 最多 2 轮自修正回环、`DistillerAgent` 个人抽象原则蒸馏），每步落盘 `.mnemos-state/traces/<runId>.jsonl` 并通过 SSE 实时推送至工作台；执行器支持 `api`（兼容任意 OpenAI 协议或本地 Ollama）与 `cli_agent`（自动检测本机 `claude` / `codex` CLI）。
4. **磁盘三区物理隔离 + 逻辑视图解耦**：
   - **区 1 · 用户原 Vault 目录树（SSOT · Git 保护）**：AI 禁止直接裸写；只有通过 **`mnemos keep`**（预览 Diff）或**后台 MemRSI 回归门控**的高质量卡片，才按你的**原目录路由规则**原生合入（新建笔记或非破坏性追加区块），每次合入自动 `filelock` Git 提交，随时一键 `git revert`。
   - **区 2 · `.mnemos-drafts/`（暂存草稿隔离区 · 14 天 TTL）**：承接所有未验证提议（附带目标原目录路由），绝不污染你的正式目录树；超 14 天未转正自动清理。
   - **区 3 · `.mnemos-state/`（纯本地盘可重建索引）**：存 `state.db`（WAL / FTS5 / Vec / Q-value）与自动收割的 `benchmarks/cases.jsonl`，严格遵循「先写原库文件 → Git 提交 → 更索引」顺序，索引随时可重建。
   - **防目录熵增与对外展示**：每次扫描/进化自动生成多维总览导航页（**Auto-MOC `_INDEX.md`**），且底层靠 `card_id` + SHA-256 追踪（随时重排目录零丢失）；通过 `mnemos ui` 启动本地交互式知识图谱工作台，并通过 `mnemos export --public` 按 `visibility: public` 过滤并二次脱敏，一键导出带交互知识星图的公开静态知识库。

---

## 知识图谱可视化与可观测工作台

`mnemos` 在不引入 Neo4j 等重型图数据库的前提下，采用独立前后端分离架构（**Hono API + React 19 + Sigma.js v3 WebGL + Graphology ForceAtlas2 Barnes-Hut $O(N \log N)$**）直接驱动本地 SQLite `graph_edges` 索引：

1. **超越单一灰线的多维语义图谱**：
   - **节点视觉编码**：按目录路径确定性自动着色（支持左侧可折叠知识树导航）、半径映射 `MemRL Q-value` 与连接度、自动隐藏/切换孤立节点、支持 A→B 最短路径高亮寻路与深浅双主题切换。
   - **多维有向关系边**：涵盖 `wikilink`（显式引用）、`supersedes`（双时态替代链）、`derived_from`（因果溯源）及 6 类 AI 语义边（`solves` / `causes` / `depends_on` / `extends` / `contradicts` / `supersedes`），支持 Hover 浮层查看关系与理由。
2. **实时交互工作台（`pnpm dev`）**：
   - 后端集成 `chokidar` 文件监听与 `/api/events` SSE 推送，Vault 笔记改动后图谱实时自动刷新；
   - 支持双时态时间轴回放、侧边抽屉查看 Markdown 原文、草稿一键 `合入原库 / 丢弃` 与卡片 `+1 / -1` 打分；
   - 内置 **「个人抽象蒸馏」弹窗**（草稿审阅/编辑 → 同意或丢弃 → 分页历史版本）与 **「进化追踪」弹窗**（一键运行进化 + 实时回放多智能体每步工具调用、Critic 驳回与自修正轨迹）。
3. **离线导出 & 公开站点（`mnemos export --public`）**：
   - 按 `visibility: public` 过滤并二次脱敏，一键导出带交互知识图谱的公开静态站点。
4. **SQLite 五层防死锁保障**：
   - 基于 Node 22 原生 `node:sqlite`：`WAL` 读写分离 + `BEGIN IMMEDIATE` + `busy_timeout=5000` + 跨进程 `lockfile` 写锁串行化 + 事务外耗时计算与纯本地盘体检，确保多进程零死锁。

---

## 核心模块与算法映射

每个核心环节具体用了什么算法/论文、解决什么问题：

| 所在环节 | 使用的算法 / 机制 | 参考来源 | 解决什么问题 |
| :--- | :--- | :--- | :--- |
| **初筛检索（Stage 1）** | CJK 双字切分 + SQLite FTS5 加权 BM25（`title 5x / tags 3x / body 1x`）+ 可选本地 Ollama（`Qwen3-Embedding-0.6B` / `BGE-M3`）+ **RRF 倒数排名融合** | SIGIR 2009 RRF | 零原生 C++ 编译依赖解决中文分词召回，并支持语义近邻融合（无 Ollama 时自动降级纯 FTS5） |
| **效用重排（Stage 2）** | **两阶段效用重排 + EMA Q-value 更新**：`Q_new = 0.8 * Q_old + 0.2 * r`，重排加成 `clip(0.3 * Q, -30%, +30%)` | **MemRL** | 让实战反复管用的卡片靠前、误导过的卡片降权，同时封顶 `±30%` 防止老高分卡霸榜 |
| **强因果打分归因** | 仅对实际 `read` 过的卡片记分：人工 `±1.0`、显式验证 `±0.6`、被推翻 `-1.0`、被新卡引用 `+0.5` | Credit Assignment 实证规范 | 杜绝“时间窗猜关联”带来的打分噪声，保证每条分数都有明确因果证据 |
| **写入准入与防投毒** | **五维准入过滤**（核心为内容类型先验：仅收 `pitfall` / `architecture` / `preference` / `workflow`）+ 脱敏防注入 | **A-MAC** (`arXiv:2603.04549`) + **OWASP ASI06** | 把闲聊碎片、临时报错日志、密钥与 Prompt Injection 直接挡在门外 |
| **语义判重与冲突消解** | **两步 `check_similar` + 四态决策**（`NOOP` / `UPDATE` / `SUPERSEDE` / `ADD`），由大模型做语义裁判 | **Mem0** (`arXiv:2504.19413`) | 防止重复堆砌同义卡片与新旧结论打架，不拿关键词硬充语义理解 |
| **知识演化与关联** | **双时态失效标记**（`valid_from` / `valid_to`）+ 自动标签与双向 `[[wikilink]]` 互链 | **Zep / Graphiti** + **A-MEM** | 旧结论被推翻后保留历史可追溯，但默认检索自动屏蔽，防止负迁移 |
| **跨会话回归评测** | **自动收割（Auto-Harvest）** + 回归题集 A/B 对照：每次 `rate -1` / 推翻旧卡自动沉淀用例至 `benchmarks/cases.jsonl`，校验 **新题有增益** 且 **老题零退步**（可选对接 `AgentScope GeneralEvaluator`） | **MemRSI** (`arXiv:2611.36706`) | 解决回归题冷启动问题，避免“修好一个新坑却把以前答对的老问题改坏” |
| **副作用隔离与原库保护** | 14 天 TTL `.mnemos-drafts/` 暂存隔离 + 按原目录路由合入 + `filelock` Git 原子提交 + 一键 `git revert` | **Self-Rewriting Weights** 工程启示 | 既原生丰富你的目录树，又把副作用锁死在版本控制内，随时无损回滚 |
| **防目录熵增与公开展示** | 基于元数据自动生成 **Auto-MOC (`_INDEX.md`)** + `card_id`/SHA-256 路径解耦 + `mnemos export --public` 脱敏导出 | PKM 物理/逻辑视图解耦 | 目录再怎么迭代也不乱、一眼看清全貌，并可一键安全展示给他人 |

---

## 详细使用指南

> 已完成 **Stage 1（单进程 MCP 底座 + 三区隔离 + 检索与 MemRL + 交互式知识图谱工作台）** 与 **Stage 2 进化评测核心骨架**。

### Step 1：安装与配置 `config.yaml`

```bash
git clone https://github.com/Dorabighead/mnemos.git
cd mnemos
pnpm install
cp config.example.yaml config.yaml
```

编辑 `config.yaml`（完整模板见 [`config.example.yaml`](config.example.yaml)；**注意：`state_dir` 必须在纯本地磁盘，切勿放入 OneDrive / iCloud / Dropbox 等网盘目录**）：

```yaml
vault:
  root: "/path/to/your/obsidian-vault"      # 你的原知识库（需初始化 Git 保护，禁止 AI 裸写）
  allowlist: ["01-Projects", "02-Notes"]    # 检索与路由白名单目录
  auto_moc_file: "_INDEX.md"                # 自动生成的全局多维导航总览页
  routing:                                  # 门控转正后的原目录路由规则
    pitfall: "02-Notes/Troubleshooting"
    architecture: "01-Projects/Architecture"
    workflow: "02-Notes/Workflows"
    preference: "02-Notes/Preferences"

drafts_dir: "/local/disk/.mnemos-drafts"    # 暂存草稿隔离区（14 天 TTL）
draft_ttl_days: 14

state_dir: "/local/disk/.mnemos-state"      # 纯本地盘：state.db (WAL) + benchmarks/cases.jsonl

embedding:                                  # 可选：没装 Ollama 会自动降级纯 FTS5
  provider: "ollama"
  model: "qwen3-embedding:0.6b"             # 或 bge-m3

evolution_service:                          # 后台多智能体自进化与 MemRSI 回归评测服务
  executor: "api"                           # api（默认）| cli_agent（可选：自动检测 claude / codex）
  base_url: "https://api.deepseek.com/v1"   # 支持 MNEMOS_LLM_BASE_URL 覆盖；本地 Ollama 免 Key
  model: "deepseek-chat"                    # 支持 MNEMOS_LLM_MODEL 覆盖
  api_key_env: "MNEMOS_LLM_API_KEY"         # 注意：这里填的是“环境变量名”，不是 API Key 本身！
  # api_key: "sk-..."                       # 可选：仅本地 config.yaml（已 gitignore）直填兜底
  evaluator: "builtin"                      # builtin（默认）| agentscope（可选 EvaluatorPort 插件）
  auto_promote_after: 3                     # 同一提案跨 3 次运行均获批后自动合入原库
```

**LLM 配置方式与覆盖优先级**（`系统环境变量 > config.yaml 同目录 .env > config.yaml`）：
- **推荐方式（`.env`）**：在 `config.yaml` 同目录新建 `.env`（已被 `.gitignore` 忽略），写入 `MNEMOS_LLM_API_KEY=sk-...`（可选追加 `MNEMOS_LLM_BASE_URL`、`MNEMOS_LLM_MODEL`），`pnpm dev` 与 CLI 启动时自动加载且不会覆盖终端已有环境变量；
- **终端临时覆盖**：PowerShell 中 `$env:MNEMOS_LLM_API_KEY="sk-..."`、`MNEMOS_LLM_BASE_URL`、`MNEMOS_LLM_MODEL` 对主服务与 `pnpm smoke:llm` 统一生效；
- **本地直填**：可在本地 `config.yaml` 的 `evolution_service.api_key` 直接填写（优先级低于环境变量与 `.env`）；
- **本地 Ollama 免鉴权**：当 `base_url` 指向 `127.0.0.1` / `localhost`（如 `http://127.0.0.1:11434/v1`）时无需配置 API Key，自动免鉴权放行。

### Step 2：环境体检、首次扫描与启动独立前后端工作台

```bash
pnpm --filter @mnemos/cli dev doctor          # 检查纯本地 WAL、Git 保护、FTS5 与可选 Ollama
pnpm --filter @mnemos/cli dev scan            # SHA-256 增量扫描、构建图谱索引并刷新 _INDEX.md
pnpm --filter @mnemos/cli dev recall "sqlite" # 终端实测 FTS5 + Ollama RRF + MemRL 两阶段召回

# 一键并行启动后端 API (127.0.0.1:18765) 与前端知识图谱工作台 (127.0.0.1:5173)
pnpm dev
```

### Step 3：挂载 MCP 服务到你的 AI 客户端

在 **Claude Code / Cursor / Antigravity / Windsurf** 的 MCP 配置文件中添加以下**单进程配置**（默认走 `stdio`，不开放网络端口；如需严格只读，追加 `"--readonly"` 参数即可）。

**推荐（Windows / 跨平台最稳方式，先执行 `pnpm build` 编译出 `dist/`）**：

```json
{
  "mcpServers": {
    "mnemos": {
      "command": "node",
      "args": ["--experimental-sqlite", "D:/Project/mnemos/apps/cli/dist/index.js", "serve"],
      "env": {
        "MNEMOS_CONFIG": "D:/Project/mnemos/config.yaml"
      }
    }
  }
}
```

如果已将 `@mnemos/cli` 全局 link 到 `PATH` 且本机 Node >= 22.13，也可简写为 `{ "command": "mnemos", "args": ["serve"] }`。

### Step 4：挂载前置 Skill 与抗压缩规则

让你的 AI 知道**什么时候、按什么顺序调用 MCP**，且不怕 `/compact` 压缩失忆：

1. **挂载 Skills**：将仓库内的 `skills/memory-recall` 与 `skills/memory-feedback` 复制（或软链）到你的 AI 工具技能目录（如 `.claude/skills/`、`.agent/skills/` 等）；
2. **挂载抗压缩规则**：将 [`rules/AGENTS.md.example`](rules/AGENTS.md.example) 合并到你工作区的根目录规则文件（`AGENTS.md` / `CLAUDE.md` / `.cursorrules`）。

### Step 5：日常管理、后台进化与公开展示

#### 日常 CLI 管理
```bash
mnemos drafts                  # 查看暂存区待确认草稿、目标路由目录与剩余过期天数
mnemos keep <card_id>          # 预览 Diff 并按原目录路由合入原库 + 自动 Git 提交
mnemos rate <card_id> +1       # 给卡片点赞 (+1) 或纠偏 (-1)，纠偏自动收割进回归题集
mnemos gc                      # 清理超过 14 天未转正的过期草稿
```

#### 运行后台进化与跨会话回归评测服务
```bash
export MNEMOS_LLM_API_KEY="sk-..."

# 手动跑一次完整反思 + 跨会话回归评测（注意：门禁依赖 benchmarks/cases.jsonl，冷启动无用例时门禁只能放行，不构成零退步保证）
# 若 config.yaml 中配置 executor: cli_agent，则自动检测本机 claude / codex 无头 CLI 执行
mnemos evolve --once

# 以守护服务模式定时运行（默认每 60 分钟自动体检知识库并刷新 _INDEX.md）
mnemos evolve --daemon --interval 60

# 只读增量扫描本地 AI 对话记录（声明式通用引擎，支持任意客户端如 Antigravity / Claude Code / Codex / WorkBuddy）
mnemos ingest --discover ~/.workbuddy/sessions  # 让 AI 抽样脱敏后自动推导并输出该工具的数据源配置
mnemos ingest --dry-run                         # 仅预览增量会话与脱敏统计（不消耗 LLM）
mnemos ingest --limit 5                         # 分批增量收割最多 5 个会话，技术经验进 .mnemos-drafts/，个人偏好喂 DistillerAgent
```

#### 公司 DeepSeek 真实 LLM 冒烟验证
在配置好公司网关地址（`base_url`）与 `model: "deepseek-chat"` 后，可执行单轮真实多智能体冒烟脚本（不修改你的真实 Vault，全部在临时目录运行）：
```powershell
$env:MNEMOS_LLM_API_KEY="sk-..."
$env:MNEMOS_LLM_BASE_URL="https://api.deepseek.com/v1" # 或公司网关地址
$env:MNEMOS_LLM_MODEL="deepseek-chat"
pnpm smoke:llm
```

#### 知识图谱可视化与公开展示
```bash
mnemos ui                                     # 启动本地 127.0.0.1 交互式知识图谱工作台
mnemos graph --export ./knowledge-graph.html  # 导出单文件离线交互式知识图谱 HTML
mnemos export --public --out ./public-wiki    # 仅导出 visibility: public 笔记，二次脱敏 + 内嵌知识图谱
```

---

## MCP 工具参考

| 命名空间 | 工具名 | 核心参数 | 作用 |
| :--- | :--- | :--- | :--- |
| **`knowledge.*`** *(只读)* | `search` | `query`, `card_types?`, `limit=5` | Stage 1 混合初筛 + Stage 2 `MemRL` Q-value 重排 |
| | `read` | `cardId` | 读取卡片原文，写入 `recall_events` 并自增 `recall_count` |
| | `related` | `cardId` | 查看 `A-MEM` 双向互链与 `Zep` 演进历史链 |
| | `graph` | `centerId?`, `depth=2`, `includeSuperseded=false`, `includeDrafts=false` | 返回全局或 N 跳局部知识图谱（节点 + 有向边 + 时间轴） |
| | `list_recent` | `limit=10` | 按时间列出近期活跃经验卡 |
| | `stats` | — | 返回索引规模、草稿数、向量引擎状态（Ollama / FTS5） |
| **`feedback.*`** *(受控写)* | `check_similar` | `summary`, `cardType?` | 捞出 Top-3 相似旧卡，供大模型判别四态 |
| | `propose_card` | `action`, `cardType`, `title`, `body`, `provenance`, `targetDir?` | 脱敏 + `A-MAC` 过滤后写入 `.mnemos-drafts/` |
| | `report_outcome` | `cardId`, `reward`, `evidence` | 仅对近 24h 内经 `knowledge.read` 读过的卡更新 Q-value（未读返回 `applied: false`） |
| | `list_drafts` | — | 列出待审草稿、目标路由目录及剩余 TTL |
| | `reflect_errors` | `limit=10` | 拉取高频 `Error Book` 聚类，供后台服务生成规则 Diff |

---

## 路线图

- [x] **Stage 1 · 前台 Skill + 单进程 MCP 底座 + 知识图谱可视化**：三区隔离与原库路由合入（Git SSOT）、Auto-MOC `_INDEX.md`、`jieba + FTS5`、SQLite 五层防死锁、单进程 11 工具（含 `knowledge.graph`、`stdio` + `--readonly`）、前置 Skill + `AGENTS.md` 模板、脱敏/`A-MAC`/`check_similar`/14 天暂存隔离、`MemRL` 两阶段重排、本地交互式图谱工作台（`mnemos ui`）与单文件离线 HTML 导出
- [x] **Stage 2 · 后台进化与回归评测核心**：可选本地 Ollama 混合检索、Auto-Harvest 自动收割 `benchmarks/cases.jsonl`、4 节点进化工作流（`Score → Reflect → Harness Eval → Git Gate`）+ `api / cli_agent` 双执行器适配
- [x] **Stage 3 · 视图展示与公开导出**：`mnemos export --public` 一键脱敏公开站点导出（内嵌交互式知识星图）、`EvaluatorPort` 插件协议（可对接 `AgentScope GeneralEvaluator`）

---

## License

[MIT](LICENSE) © 2026 Dorabighead
