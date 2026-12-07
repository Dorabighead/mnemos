# `mnemos` 完整 Agent 技术方案与工程实现规范

[English Version](technical-specification.md) | **简体中文**

本文档是 `mnemos` 的**工程落地总规范（Technical Specification）**，旨在让开发者或 AI 编程助手（如 Antigravity / Claude Code / Cursor / Codex）能够无歧义地逐模块实现、测试并交付整套系统。

---

## 1. 可行性审计结论与五大工程避坑修正

在进入实现前，我们对方案做了逐项工程可行性核验，结论为**完全可行（Python 3.11+ 本地单机零外部服务即可跑通 Stage 1 & Stage 2）**，并提前修正了 5 个落地陷阱：

| # | 潜在落地陷阱 | 可行性修正方案（已固化进本规范） |
| :--- | :--- | :--- |
| 1 | **MCP 传输协议兼容差异**：部分客户端仅支持 `stdio`，且 HTTP 模式需维护守护进程与端口 | **以 `stdio` 作为默认主传输**（零开放端口、天然免疫浏览器 DNS Rebinding、100% 兼容全部 MCP 客户端），多进程并发由 SQLite `WAL + busy_timeout=5000` + `filelock` 保证；`Streamable HTTP`（`127.0.0.1` + `Origin 403` + Bearer Token）作为可选共享守护模式 |
| 2 | **反哺编译是否强依赖外部 LLM API Key**：若 `mnemos` 内部必须调 LLM 才能生成卡片，开源用户需额外交费与配 Key | **核心实时路径零 LLM API Key**：调用 `feedback.propose_card` 的宿主 AI 本身就是 LLM，由 `skills/memory-feedback/SKILL.md` 引导宿主提炼结构化字段；`feedback_agent` 内核做 **100% 确定性、毫秒级** 校验、脱敏、硬信号核验、自动关联 `[[wikilinks]]` 与 Git 提交。外部 LLM 仅在可选离线批处理（如 WiCER 探针）时启用 |
| 3 | **防伪造硬信号（Anti-Spoofing）**：若允许模型传 `is_hard_signal=true`，被提示注入的模型可直接造假绕过 `draft` | `feedback.propose_card` **永远默认写入 `draft`**；除非本地 `mnemos` 通过只读 `git -C <repo> rev-parse --verify <sha>^{commit}` 独立核验真实提交（且用户显式开启 `auto_activate_on_verified_commit`），或用户通过带外 CLI `mnemos keep <id>` / 显式 `/keep` 确认 |
| 4 | **真实 Vault 中损坏的 YAML 与 FTS5 中文失效**：手写 Markdown 常含不规范 Frontmatter，且 SQLite `unicode61` 无法切分中文 | Frontmatter 解析强制 `yaml.safe_load` 并捕获 `YAMLError` 降级保留正文索引；使用独立 FTS5 虚表 `doc_fts` + `jieba.cut_for_search()` 预分词 + `bm25(doc_fts, 0.0, 5.0, 3.0, 1.0)` 列加权 |
| 5 | **多进程并发写 `compiled-wiki` Git 竞争与网盘损坏 WAL** | `state.db` 与 `traces.jsonl` 强制位于纯本地磁盘（启动自检告警）；写 `compiled-wiki` 与 `git commit` 全程包裹 `filelock`（`.mnemos-state/wiki.lock`） |

---

## 2. 系统不变量（Design Invariants）

所有代码实现与单元测试必须严格守护以下 6 条不变量：

1. **原库绝对只读（Zero-Write Vault Invariant）**：`mnemos` 任何模块不得对 `mount.vault_root` 执行创建、修改、重命名或删除操作（单元测试通过目录内容哈希前后一致验证）。
2. **白名单最小暴露（Allowlist-Only）**：仅匹配 `mount.include` 且不在 `mount.exclude` 中的文件会被索引；拒绝路径穿越（`..`）与指向白名单外的符号链接。
3. **存储权威分离**：用户 Vault（只读）与 `compiled-wiki`（独立 Git 仓）为知识权威；`traces.jsonl` 为轨迹权威；`state.db` 为可整体删除并重建的派生索引。
4. **默认不召回未确认草稿**：`knowledge.search` 默认只检索 `user_vault` 与 `compiled_wiki` 中 `status == "active"` 的卡片（`include_drafts=False`）。
5. **非破坏性双时态演进**：冲突事实通过 `supersede_card` 将旧卡片标记 `status="superseded"` 并填入 `valid_until`，绝不直接删除历史文件。
6. **优雅降级（Graceful Degradation）**：`sqlite-vec` 或本地 Embedding 服务不可用时，检索自动捕获异常并无缝退回 `jieba + FTS5 BM25`，绝不崩溃。

---

## 3. 共享契约层（`src/mnemos/contracts/schemas.py` — DRY SSOT）

所有模型采用 `Pydantic v2` 定义，同时驱动配置校验、SQLite 序列化与 MCP Tool 入参/出参 Schema：

```python
from datetime import datetime
from enum import Enum
from pathlib import Path
from pydantic import BaseModel, Field, ConfigDict


class CardStatus(str, Enum):
    DRAFT = "draft"
    ACTIVE = "active"
    SUPERSEDED = "superseded"
    ARCHIVED = "archived"


class ConfidenceLevel(str, Enum):
    WEAK = "weak"            # 未经硬信号核验的弱信号提案
    VERIFIED = "verified"    # 经本地硬信号（如真实 git commit）独立核验
    CONFIRMED = "confirmed"  # 经用户显式 /keep 或 CLI mnemos keep 确认


class Provenance(BaseModel):
    model_config = ConfigDict(extra="ignore")
    trace_id: str | None = None
    acceptance_signal: str = Field(
        description="test_passed | git_commit | user_keep | semantic_weak"
    )
    repo_path: str | None = None
    commit_sha: str | None = None
    source_artifacts: list[str] = Field(default_factory=list)
    verified_commands: list[str] = Field(default_factory=list)


class KnowledgeCard(BaseModel):
    id: str                         # 格式: kb-YYYYMMDD-<6位短随机/序号>
    title: str = Field(min_length=3, max_length=160)
    summary: str = Field(min_length=10, max_length=600)
    body: str = Field(min_length=10, max_length=8000)
    status: CardStatus = CardStatus.DRAFT
    recorded_at: datetime           # Zep T' 轴：系统记录时间
    valid_from: str                 # Zep T 轴：事实生效日期 (YYYY-MM-DD)
    valid_until: str | None = None
    supersedes: str | None = None   # 被本卡片取代的旧卡片 id
    confidence: ConfidenceLevel = ConfidenceLevel.WEAK
    provenance: Provenance
    tags: list[str] = Field(default_factory=list)
    wikilinks: list[str] = Field(default_factory=list)


class SearchHit(BaseModel):
    doc_path: str
    source_kind: str                # user_vault | compiled_wiki
    card_id: str | None = None
    title: str
    status: str
    score: float
    snippet: str
    tags: list[str] = Field(default_factory=list)
    wikilinks: list[str] = Field(default_factory=list)
```

---

## 4. 存储层设计（`src/mnemos/store/state_db.py`）

### 4.1 SQLite 初始化 Pragma（纯本地盘强制检查）

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

### 4.2 完整 DDL（所有表均可在删库后由 Vault + `compiled-wiki` + `traces.jsonl` 重建）

```sql
-- 1. 轻量 KV 状态表（采集游标、上次扫描时间、Schema 版本，替代独立 KV 库）
CREATE TABLE IF NOT EXISTS kv_state (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

-- 2. 文档与卡片元数据索引
CREATE TABLE IF NOT EXISTS doc_index (
    doc_path        TEXT PRIMARY KEY,          -- 规范化相对路径，前缀 vault:/ 或 wiki:/
    source_kind     TEXT NOT NULL,             -- 'user_vault' | 'compiled_wiki'
    card_id         TEXT,                      -- 仅 compiled_wiki 有值
    sha256          TEXT NOT NULL,
    title           TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'active',
    recorded_at     TEXT,
    valid_from      TEXT,
    valid_until     TEXT,
    supersedes      TEXT,
    tags_json       TEXT NOT NULL DEFAULT '[]',
    wikilinks_json  TEXT NOT NULL DEFAULT '[]',
    indexed_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_doc_status ON doc_index(status, source_kind);
CREATE INDEX IF NOT EXISTS idx_doc_card_id ON doc_index(card_id);

-- 3. 独立 FTS5 虚表（写入前由 jieba.cut_for_search() 空格预分词）
CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(
    doc_path UNINDEXED,
    title_tokens,
    tags_tokens,
    body_tokens,
    tokenize = 'unicode61'
);

-- 4. 向量嵌入缓存（按分块文本 SHA-256 复用，避免重复计算）
CREATE TABLE IF NOT EXISTS embed_cache (
    text_sha256 TEXT NOT NULL,
    model       TEXT NOT NULL,
    dims        INTEGER NOT NULL,
    vector      BLOB NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (text_sha256, model)
);

-- 5. 轨迹与反馈索引（权威源为本地 traces.jsonl，此表可重建）
CREATE TABLE IF NOT EXISTS traces (
    trace_id        TEXT PRIMARY KEY,
    source          TEXT NOT NULL,             -- mcp | antigravity | claude_code | cli
    human_score     REAL,                      -- +1 / -1 / NULL
    test_passed     INTEGER,                   -- 1 / 0 / NULL
    accepted        INTEGER NOT NULL DEFAULT 0,
    related_card_id TEXT,
    created_at      TEXT NOT NULL
);
```

---

## 5. 部分 1：知识库 Agent（`knowledge_agent`）详细实现

### 5.1 路径白名单与安全规范化（`mount.py`）
1. 解析 `vault_root.resolve(strict=True)`；
2. 枚举匹配 `include` Glob 的 `.md` 文件并剔除 `exclude`；
3. 对每个候选文件执行 `file_path.resolve(strict=True)`，校验 `resolved.is_relative_to(vault_root_resolved)`，拒绝任何通过符号链接或 `..` 逃逸出白名单根目录的路径。

### 5.2 增量扫描算法（`scanner.py`）
1. 分别遍历 `user_vault`（只读）与 `compiled_wiki`（只读视图）；
2. 计算文件 UTF-8 字节的 `sha256`，对比 `doc_index.sha256`：
   - 哈希一致 → 跳过（零 I/O 写入）；
   - 新增或变更 → `yaml.safe_load` 解析 Frontmatter（异常降级为空 dict 并记 warning）、正则提取 `[[target]]` / `[[target|alias]]`、用 `jieba.cut_for_search` 生成 `title_tokens / tags_tokens / body_tokens`、在同一 SQLite 事务内 upsert `doc_index` 与 `doc_fts`；
   - 磁盘已删除 → 从 `doc_index` 与 `doc_fts` 删除对应记录。

### 5.3 混合检索与降级流水线（`search.py`）
1. **词法检索（必选基线）**：对查询串执行 `jieba.cut_for_search(query)`，构造 FTS5 安全查询（转义特殊操作符），用 `bm25(doc_fts, 0.0, 5.0, 3.0, 1.0)` 排序，按 `status` 过滤（默认 `include_drafts=False` 排除 `draft`、`superseded` 与 `archived`）。
2. **向量检索（可选增强）**：仅当 `search.vector_enabled=true` 时，在 `try/except` 内调用本地向量检索；若扩展未安装、段错误前参数校验失败或 Ollama 超时，记录 warning 并直接返回步骤 1 结果。
3. **RRF 融合**：同时具备两路排序时，按公式 $\text{Score}_{\text{RRF}}(d) = \sum_r \frac{1}{k + \text{rank}_r(d)}$（$k=60$）合并 Top-N 返回。

### 5.4 `Knowledge MCP` 5 个只读工具契约（`knowledge_agent/mcp_server.py`）

| 工具名 | 核心入参 | 返回摘要 | 约束 |
| :--- | :--- | :--- | :--- |
| `knowledge.search` | `query: str`, `top_k: int = 5`, `source_kind?: str`, `tags?: list[str]`, `include_drafts: bool = False` | `list[SearchHit]`（含截断摘要 snippet） | 纯只读；默认不返回 `draft`/`superseded`/`archived` |
| `knowledge.read` | `doc_path: str`, `max_chars: int = 12000` | `{doc_path, metadata, content, truncated}` | 强校验路径在允许根内，防止路径穿越 |
| `knowledge.traverse` | `doc_path: str`, `depth: int = 1`（上限 2） | `{center, outgoing: [...], incoming: [...]}` | 基于 `doc_index.wikilinks_json` 做 1–2 跳图遍历 |
| `knowledge.list` | `source_kind?: str`, `status?: str`, `tag?: str`, `limit: int = 50` | `list[{doc_path, title, status, tags, indexed_at}]` | 浏览目录与卡片清单 |
| `knowledge.status` | 无 | `{vault_docs, active_cards, draft_cards, last_scan_at, vector_active}` | 健康检查与索引统计 |

---

## 6. 部分 2：自动反哺 Agent（`feedback_agent`）详细实现

### 6.1 清洗器与防 ASI06 投毒（`sanitizer.py`）
所有通过 `Feedback MCP` 传入的文本在入库前必须经过两道清洗：
1. **敏感凭据脱敏**：正则替换 OpenAI/GitHub/AWS/Bearer/JWT/私钥块/邮箱/手机号为 `[REDACTED:<TYPE>]`。
2. **非信任工具输出隔离与指令注入拦截**：
   - 拒绝包含明显原始终端长日志/整段 HTML 抓取/典型提示注入指令（如 `"ignore previous instructions"`, `"overwrite hooks.json"`）的正文，返回明确校验错误；
   - 强制限制 `summary <= 600` 字符、`body <= 8000` 字符，逼迫调用方提交提纯后的原子结论而非原始日志转储。

### 6.2 信号门控与独立核验（`signal_gate.py`）
- **铁律**：`propose_card` 默认一律产出 `status = "draft"`、`confidence = "weak"`；
- **硬信号独立核验**：若入参提供了 `provenance.repo_path`（必须在 `feedback.allowed_repo_roots` 内）与 `provenance.commit_sha`，`SignalGate` 在本地执行只读 `git -C <repo_path> rev-parse --verify <sha>^{commit}`：
  - 核验通过 → 标记 `confidence = "verified"`；仅当配置 `auto_activate_on_verified_commit: true` 时可直接 `active`，否则仍进 `draft` 等确认。
  - 核验失败 → 降级为 `weak` 并记告警。

### 6.3 编译、双时态冲突检测与 Git 原子提交（`compiler.py`）
1. 写入前自动对 `title + summary` 跑一次 `knowledge_agent` 检索，找出最相关的 Top-3 `active` 卡片，自动填入建议 `wikilinks` 并在返回值中附带 `potential_conflicts` 提示调用方；
2. 渲染标准 YAML Frontmatter + Markdown 文件写入 `<compiled_wiki_repo>/cards/<id>.md`；
3. 更新 `<compiled_wiki_repo>/index.md` 与追加 `<compiled_wiki_repo>/log.md`；
4. 在 `filelock`（`.mnemos-state/wiki.lock`）保护下执行 `git add` + `git commit -m "mnemos(<status>): <id> <title>"`；
5. 同步增量刷新 `state.db` 中该卡片的 `doc_index` 与 `doc_fts`（秒级可查）。

### 6.4 `Feedback MCP` 5 个受控写工具契约（`feedback_agent/mcp_server.py`）

| 工具名 | 核心入参 | 行为与安全边界 |
| :--- | :--- | :--- |
| `feedback.propose_card` | `title`, `summary`, `body`, `tags`, `provenance` | 脱敏 + 防投毒检查 → 写入 `compiled-wiki`（默认 `draft`）→ 返回 `{card_id, status, suggested_links, potential_conflicts}` |
| `feedback.confirm_card` | `card_id`, `acceptance_signal` | 将 `draft` 转为 `active` 并提交 Git；仅在带有效硬信号核验或显式 `user_keep` 确认时放行 |
| `feedback.supersede_card` | `old_card_id`, `new_card_payload` | 原子创建新卡片并设 `supersedes=old_card_id`，同时将旧卡片标记 `status="superseded"` 与 `valid_until=today` |
| `feedback.list_drafts` | `limit: int = 20` | 列出所有待确认 `draft` 卡片及剩余 TTL 天数 |
| `feedback.log_feedback` | `score: int` (`+1`/`-1`), `note: str`, `card_id?: str`, `trace_id?: str` | 脱敏后追加 `traces.jsonl` 并更新 `traces` 表，作为后续维护与评测最高权重信号 |

---

## 7. CLI 命令全集与守护进程（`cli.py` & `daemon.py`）

```text
mnemos init [--vault PATH]            # 生成本地 config.yaml（无 Vault 时建示例库）
mnemos scan [--rebuild]               # 立即执行 SHA-256 增量扫描（--rebuild 删库重建）
mnemos recall "<query>" [--top 5]     # 终端快速检索测试
mnemos serve knowledge [--http]       # 启动 Knowledge MCP（默认 stdio，--http 启三件套加固 HTTP）
mnemos serve feedback [--http]        # 启动 Feedback MCP（默认 stdio）
mnemos daemon                         # 可选后台进程：本地 Watcher + 按 config.yaml 定时扫描与 14 天 TTL 归档
mnemos inbox                          # 查看所有待审 draft 卡片
mnemos keep <card_id>                 # 带外人工批准 draft -> active
mnemos rollback <git_commit_or_tag>   # 回滚 compiled-wiki 指定变更
mnemos doctor                         # 体检：检查 WAL 本地盘、白名单、Origin/Token、jieba 与 sqlite-vec 状态
```

---

## 8. 完整工程目录与测试验收矩阵

### 8.1 源码目录树
```text
mnemos/
├── pyproject.toml
├── config.example.yaml
├── skills/
│   ├── memory-recall/SKILL.md
│   └── memory-feedback/SKILL.md
├── docs/
│   ├── technical-specification.md
│   ├── technical-specification.zh-CN.md
│   ├── architecture.md
│   ├── algorithms-and-papers.md
│   └── security-and-mcp.md
├── src/mnemos/
│   ├── contracts/schemas.py
│   ├── config.py
│   ├── store/state_db.py
│   ├── knowledge_agent/
│   │   ├── mount.py
│   │   ├── scanner.py
│   │   ├── watcher.py
│   │   ├── search.py
│   │   └── mcp_server.py
│   ├── feedback_agent/
│   │   ├── sanitizer.py
│   │   ├── signal_gate.py
│   │   ├── compiler.py
│   │   ├── maintenance.py
│   │   └── mcp_server.py
│   ├── daemon.py
│   └── cli.py
└── tests/
    ├── test_mount_security.py        # 白名单、路径穿越、符号链接逃逸、原库哈希零改动
    ├── test_scanner_and_fts.py       # SHA-256 增量、损坏 YAML 降级、jieba 中文召回、RRF 降级
    ├── test_feedback_asi06.py        # 脱敏、注入拦截、draft 默认隔离、14 天 TTL、双时态 supersede
    ├── test_mcp_hardening.py         # stdio 端到端、HTTP Origin 403、Bearer 401、并发 WAL + filelock
    └── test_cli_workflow.py          # init -> scan -> propose -> inbox -> keep -> recall -> rollback
```

### 8.2 分阶段定量验收标准

| 阶段 | 交付范围 | 必须通过的定量验收指标 |
| :--- | :--- | :--- |
| **Stage 0** | 契约 + 本地基线实测 | 30 条真实中文查询 `jieba + FTS5` 基线 Top-5 命中率实测报告；Vault 副本扫描前后 SHA-256 树零差异 |
| **Stage 1** | `knowledge_agent` + CLI | `mnemos scan` 增量二次扫描 < 500ms；`knowledge.search` p95 ≤ 200ms（FTS5）；`test_mount_security` & `test_scanner_and_fts` 100% 通过 |
| **Stage 2** | `feedback_agent` + 双 MCP | `propose_card` 强制入 `draft` 且默认不可被 `search` 召回；`mnemos keep` 后 1s 内可检索；`supersede_card` 正确关闭旧卡片；并发写入零 `database is locked` |
| **Stage 3** | 低频维护 + 可选增强 | 14 天 `draft` 自动归档测试通过；可选 `sqlite-vec` 异常降级无报错；可选 HTTP MCP 通过 Origin 403 / Token 401 自动化测试 |
