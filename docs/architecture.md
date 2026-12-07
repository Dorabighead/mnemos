# 架构设计（Architecture）

`mnemos` 是一个**完全宿主无关（Host-Agnostic）的单仓双 Agent 架构**，面向所有支持 MCP 的 AI 工具与自研 Agent，通过**快路径（实时毫秒级）与慢路径（离线演化与自我强化）分离**实现零锁定长期记忆：

1. **`knowledge_agent`（只读路径）**：显式白名单 SHA-256 增量扫描用户 Vault 与 `compiled-wiki`，维护 `jieba + 加权 FTS5 BM25`（及可选 `sqlite-vec` RRF 降级）索引，暴露只读 **Knowledge MCP**。
2. **`feedback_agent`（受控写路径）**：接收任意 AI 工具经 **Feedback MCP** 提交的结构化经验，执行脱敏、防 ASI06 投毒与防伪造 `draft` 门控，以 Zep 双时态格式原子提交至独立 Git 仓 `compiled-wiki`。
3. **第 4 层（离线演化与自我强化 · Stage 3）**：基于宿主无关的 `Experience Buffer`（`traces.jsonl` + 人工反馈）驱动 `A-MEM` 跨笔记演化、`14 天 Draft TTL` 归档与 `Reflector → PromotionGate`（可选接入 `AgentScope GeneralEvaluator` + 人工审批回滚）。

---

## 1. 完整 5 层系统拓扑图（`flowchart TD`）

```mermaid
flowchart TD
    subgraph L1["第 1 层: 任意 AI Agent 与通用技能层 (Host-Agnostic)"]
        AGENTS["Claude Code / Cursor / Codex / Windsurf / Cline / Antigravity / LangGraph / Custom Agents"]
        SKILLS["Portable Skills: memory-recall & memory-feedback"]
        AGENTS --- SKILLS
    end

    subgraph L2["第 2 层: 统一 MCP 协议与安全网关层"]
        MCP_K["Knowledge MCP (Read-Only | stdio default | Optional 127.0.0.1 HTTP + Origin 403 + Token)"]
        MCP_F["Feedback MCP (Controlled Write | stdio default | Optional 127.0.0.1 HTTP + Origin 403 + Token)"]
    end

    subgraph L3["第 3 层: 双 Agent 实时算法引擎层 (快路径 · 零额外 LLM Key)"]
        subgraph KA["knowledge_agent (只读检索)"]
            K1["SHA-256 Allowlist Scanner + Malformed YAML Fallback"]
            K2["Jieba Pre-Tokenization + Weighted FTS5 BM25"]
            K3["RRF Fusion (SIGIR 2009, k=60) + Optional sqlite-vec Fallback"]
            K1 --> K2 --> K3
        end
        subgraph FA["feedback_agent (受控反哺)"]
            F1["OWASP ASI06: Sanitizer + Anti-Spoofing SignalGate"]
            F2["LLM-Wiki Compiler (arXiv:2605.25480): Cards + index.md + log.md"]
            F3["Zep Bitemporal (arXiv:2501.13956): T/T' Axes + supersedes"]
            F1 --> F2 --> F3
        end
    end

    subgraph L4["第 4 层: 离线演化与自我强化层 (慢路径 · Stage 3)"]
        E_KB["Knowledge Evolution: A-MEM (NeurIPS 2025) + 14d TTL + Error Book + Optional WiCER"]
        E_RL["Self-Evolution: Experience Buffer -> Reflector Skill Diffs -> PromotionGate (Optional AgentScope GeneralEvaluator + Human Approval)"]
    end

    subgraph L5["第 5 层: 共享契约与三区物理隔离存储底座"]
        SSOT["contracts/ Pydantic SSOT"]
        DB["Local Disk .mnemos-state/: state.db (SQLite WAL) + traces.jsonl"]
        VAULT["User Vault (Read-Only Allowlist)"]
        CWIKI["compiled-wiki (Isolated Git Repo + filelock)"]
    end

    AGENTS -->|"MCP"| MCP_K
    AGENTS -->|"MCP"| MCP_F
    MCP_K --> K3
    MCP_F --> F1
    K1 -->|"Read-Only"| VAULT
    K1 -->|"Read-Only"| CWIKI
    K1 <--> DB
    K3 <--> DB
    F1 --> DB
    F3 -->|"Write + git commit"| CWIKI
    F3 --> DB
    DB --> E_KB
    DB --> E_RL
    E_KB --> CWIKI
    E_RL -->|"Human Approved"| SKILLS
    L3 -.-> SSOT
    L4 -.-> SSOT
```

---

## 2. 端到端召回与反哺时序图（`sequenceDiagram`）

```mermaid
sequenceDiagram
    autonumber
    actor User as Developer
    participant AI as Any AI Agent (with Skills)
    participant KM as Knowledge MCP (Read-Only)
    participant FM as Feedback MCP (Controlled Write)
    participant DB as state.db (SQLite WAL)
    participant WIKI as compiled-wiki (Git Repo)

    User->>AI: Ask to fix a bug or design a feature
    AI->>KM: knowledge.search(query, top_k=5)
    KM->>DB: jieba + FTS5 BM25 (+ optional RRF vec)
    DB-->>KM: Active cards and allowlisted vault hits
    KM-->>AI: Top-5 concise snippets (drafts excluded)

    AI->>AI: Implement fix and run tests (exit code 0)
    AI-->>User: Deliver verified result
    User->>AI: Accept or confirm

    AI->>FM: feedback.propose_card(title, summary, body, provenance)
    FM->>FM: Sanitizer (redact secrets and reject raw logs)
    FM->>FM: SignalGate (default draft, verify git commit if provided)
    FM->>DB: Find related active cards for wikilinks and conflicts
    FM->>WIKI: Acquire filelock, write card + index.md + log.md, git commit
    FM->>DB: Upsert doc_index and doc_fts
    FM-->>AI: Return card_id, status, suggested_links, potential_conflicts

    User->>WIKI: mnemos keep card_id (promotes draft to active)
```

---

## 3. 模块解耦与 DRY 类图（`classDiagram`）

```mermaid
classDiagram
    class MountSpec {
        +Path vault_root
        +list~str~ include_globs
        +list~str~ exclude_globs
        +bool readonly = true
        +iter_allowed_files()
    }

    class StateDB {
        +get_kv(key)
        +set_kv(key, val)
        +upsert_doc(CardOrDoc)
        +fts_search(jieba_tokens, limit, include_drafts)
        +vec_search_safe(embedding, limit)
    }

    class KnowledgeAgent {
        -MountSpec mount
        -StateDB db
        +scan_incremental()
        +recall(query, top_k)
        +serve_mcp(transport)
    }

    class FeedbackAgent {
        -StateDB db
        -Path compiled_wiki_repo
        +propose_card(payload) KnowledgeCard
        +confirm_card(card_id, signal) KnowledgeCard
        +supersede_card(old_id, new_payload) KnowledgeCard
        +sweep_expired_drafts(ttl_days=14)
    }

    class SignalGate {
        +verify_git_commit(repo_path, sha) bool
        +classify(provenance) ConfidenceLevel
    }

    class Sanitizer {
        +redact_secrets(text) str
        +validate_untrusted_content(text)
    }

    class Evolver {
        +cluster_failures(traces)
        +propose_skill_diff()
        +evaluate_holdout(diff)
    }

    KnowledgeAgent --> MountSpec
    KnowledgeAgent --> StateDB
    FeedbackAgent --> StateDB
    FeedbackAgent --> SignalGate
    FeedbackAgent --> Sanitizer
    Evolver --> StateDB
```

---

## 4. 卡片生命周期状态机（`stateDiagram-v2`）

```mermaid
stateDiagram-v2
    [*] --> Draft : MCP propose_card (default safe quarantine, 14d TTL)
    [*] --> Active : Opt-in verified local git commit proof
    Draft --> Active : Explicit confirmation (mnemos keep or confirm_card)
    Draft --> Archived : Expired after 14 days without confirmation
    Active --> Superseded : Replaced by newer fact (valid_until + supersedes)
    Superseded --> Archived : Long-unused historical record
    Archived --> [*]
```
