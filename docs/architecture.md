# Architecture

`mnemos` is designed as a **single repository containing two decoupled agents** sharing a minimal Single Source of Truth (`contracts/` and `store/`):

1. **`knowledge_agent` (Read Path)**: Mounts the user's Markdown vault strictly read-only, scans changes incrementally via SHA-256, builds FTS5 + optional vector indexes in `state.db`, and serves `Knowledge MCP`.
2. **`feedback_agent` (Controlled Write Path)**: Receives structured feedback proposals from any AI tool through `Feedback MCP`, sanitizes inputs, gates transitions from `draft` to `active`, and writes provenance-tracked Markdown cards to an isolated `compiled-wiki` Git repository.

---

## 1. System Topology (`flowchart TD`)

```mermaid
flowchart TD
    subgraph CLIENTS["Universal AI Clients (MCP + Skills)"]
        C_AGY["Antigravity"]
        C_CC["Claude Code"]
        C_CUR["Cursor / Codex / Windsurf"]
        SK["Portable Skills (memory-recall & memory-feedback)"]
    end

    subgraph KA["Part 1: knowledge_agent (Read-Only Path)"]
        KA_MCP["Knowledge MCP (127.0.0.1 + Origin + Token)"]
        KA_SCAN["Scanner + Watcher (Allowlist SHA-256 + Configurable Schedule)"]
        KA_SEARCH["Searcher (jieba FTS5 + Optional sqlite-vec RRF Fallback)"]
        KA_MCP --> KA_SEARCH
        KA_SCAN --> KA_SEARCH
    end

    subgraph FA["Part 2: feedback_agent (Controlled Write Path)"]
        FA_MCP["Feedback MCP (propose_card / confirm_card / supersede_card / log_feedback)"]
        FA_GATE["SignalGate (Hard Signals vs Weak Signals)"]
        FA_SAN["Sanitizer (Secret Redaction + Untrusted Tool Output Isolation)"]
        FA_COMP["WikiCompiler (Zep Bitemporal + draft 14d TTL + Git Commit)"]
        FA_SLOW["Low-Frequency Batch (A-MEM Linking / Optional WiCER / TTL Sweep)"]
        FA_MCP --> FA_SAN --> FA_GATE --> FA_COMP --> FA_SLOW
    end

    subgraph SHARED["Shared Core (DRY SSOT)"]
        SCHEMAS["contracts/ (Card, TaskTrace, MountSpec, SignalTier)"]
        DB["state.db (Local-Disk SQLite WAL, Rebuildable)"]
        JSONL["traces.jsonl (Local-Disk Append-Only Ledger)"]
    end

    subgraph STORAGE["Authoritative Markdown Layer"]
        VAULT["User Vault (Read-Only Allowlist)"]
        CWIKI["compiled-wiki (Isolated Git Repo)"]
    end

    C_AGY <-->|"MCP"| KA_MCP
    C_AGY <-->|"MCP"| FA_MCP
    C_CC <-->|"MCP"| KA_MCP
    C_CC <-->|"MCP"| FA_MCP
    C_CUR <-->|"MCP"| KA_MCP
    C_CUR <-->|"MCP"| FA_MCP

    KA_SCAN -->|"Read-Only"| VAULT
    KA_SCAN -->|"Read-Only"| CWIKI
    KA_SCAN --> DB
    KA_SEARCH --> DB

    FA_GATE --> JSONL
    FA_GATE --> DB
    FA_COMP -->|"Write + git commit"| CWIKI
    FA_SLOW -->|"TTL Archive / Merge"| CWIKI

    KA -.->|"SSOT"| SCHEMAS
    FA -.->|"SSOT"| SCHEMAS
```

---

## 2. Module Decoupling & DRY Class Design (`classDiagram`)

- **No Double Abstraction**: Read paths go directly through `Knowledge MCP`; `StateDB` is implemented directly on SQLite WAL without speculative multi-DB interfaces.
- **Single Parsing Engine**: Frontmatter, `[[Wikilinks]]`, and allowlist glob filtering live once in `MountSpec` / `MarkdownParser`.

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
        +fts_search(jieba_tokens, limit)
        +vec_search_safe(embedding, limit)
    }

    class KnowledgeAgent {
        -MountSpec mount
        -StateDB db
        +scan_incremental()
        +recall(query, top_k)
        +serve_mcp(host, origin_allowlist, token)
    }

    class FeedbackAgent {
        -StateDB db
        -Path compiled_wiki_repo
        +propose_card(payload) Card
        +confirm_card(card_id, signal) Card
        +supersede_card(old_id, new_payload) Card
        +sweep_expired_drafts(ttl_days=14)
    }

    class SignalGate {
        +classify(signal) SignalTier
    }

    class Sanitizer {
        +redact_secrets(text) str
        +strip_untrusted_tool_outputs(text) str
    }

    KnowledgeAgent --> MountSpec
    KnowledgeAgent --> StateDB
    FeedbackAgent --> StateDB
    FeedbackAgent --> SignalGate
    FeedbackAgent --> Sanitizer
```

---

## 3. SQLite Rebuildable Storage Schema (`erDiagram`)

```mermaid
erDiagram
    KV_STATE {
        string key PK
        string value
        datetime updated_at
    }

    DOC_INDEX {
        string doc_path PK
        string source_kind "user_vault | compiled_wiki"
        string sha256
        string title
        string status "draft | active | superseded | archived"
        string tags_json
        string wikilinks_json
        datetime indexed_at
    }

    EMBED_CACHE {
        string text_sha256 PK
        string model
        blob vector
        datetime created_at
    }

    TRACES {
        string trace_id PK
        string source
        float reward_total
        float human_score
        int test_passed
        int accepted
        datetime created_at
    }

    TRACES ||--o{ DOC_INDEX : "provenance_for"
```

---

## 4. Card Lifecycle State Machine (`stateDiagram-v2`)

Every compiled knowledge card starts as `draft` unless backed by a verifiable hard signal, mitigating memory poisoning (OWASP ASI06) and stale assumptions.

```mermaid
stateDiagram-v2
    [*] --> Draft : Weak signal or unverified summary (14d TTL)
    [*] --> Active : Hard signal verified (test=0 / git commit / user confirm)
    Draft --> Active : Explicit confirmation (confirm_card)
    Draft --> Archived : Expired after 14 days without confirmation
    Active --> Superseded : Replaced by newer fact (valid_until + supersedes)
    Superseded --> Archived : Long-unused historical record
    Archived --> [*]
```
