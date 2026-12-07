# Architecture

`mnemos` is structured as a **single open-source repository containing two decoupled agents** sharing a minimal Single Source of Truth (`contracts/` and `store/`):

1. **`knowledge_agent` (Read Path)**: Mounts the user's Markdown vault strictly read-only, scans changes incrementally via SHA-256, maintains `jieba` + FTS5 (+ optional `sqlite-vec`) indexes in `state.db`, and exposes **Knowledge MCP** (`stdio` default, hardened HTTP optional).
2. **`feedback_agent` (Controlled Write Path)**: Accepts structured card proposals from any AI tool via **Feedback MCP**, runs deterministic sanitization and anti-spoofing signal checks (zero LLM API key required on the core path), and commits bitemporal Markdown cards into an isolated `compiled-wiki` Git repository under a cross-process `filelock`.

---

## 1. System Topology (`flowchart TD`)

```mermaid
flowchart TD
    subgraph CLIENTS["Universal AI Clients (MCP + Portable Skills)"]
        C_AGY["Antigravity"]
        C_CC["Claude Code"]
        C_CUR["Cursor / Codex / Windsurf"]
        SK["Portable Skills (memory-recall & memory-feedback)"]
    end

    subgraph KA["Part 1: knowledge_agent (Read-Only Path)"]
        KA_MCP["Knowledge MCP (stdio primary | 127.0.0.1 HTTP optional)"]
        KA_SCAN["Scanner + Watcher (Allowlist SHA-256 + Configurable Schedule)"]
        KA_SEARCH["Searcher (jieba FTS5 BM25 + Optional sqlite-vec RRF Fallback)"]
        KA_MCP --> KA_SEARCH
        KA_SCAN --> KA_SEARCH
    end

    subgraph FA["Part 2: feedback_agent (Controlled Write Path)"]
        FA_MCP["Feedback MCP (propose_card / confirm_card / supersede_card / log_feedback)"]
        FA_SAN["Sanitizer (Secret Redaction + Untrusted Tool Output Isolation)"]
        FA_GATE["SignalGate (Always draft by default; Local Git Commit Proof / CLI keep)"]
        FA_COMP["WikiCompiler (Zep Bitemporal + Auto Wikilinks + filelock Git Commit)"]
        FA_SLOW["Low-Frequency Maintenance (14d Draft TTL Sweep / A-MEM / Optional WiCER)"]
        FA_MCP --> FA_SAN --> FA_GATE --> FA_COMP --> FA_SLOW
    end

    subgraph SHARED["Shared Core (DRY SSOT)"]
        SCHEMAS["contracts/ (KnowledgeCard, Provenance, SearchHit, MountSpec)"]
        DB["state.db (Local-Disk SQLite WAL + busy_timeout=5000)"]
        JSONL["traces.jsonl (Local-Disk Append-Only Ledger)"]
    end

    subgraph STORAGE["Authoritative Markdown Layer"]
        VAULT["User Vault (Read-Only Allowlist)"]
        CWIKI["compiled-wiki (Isolated Git Repo + index.md + log.md)"]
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

## 2. End-to-End Read & Feedback Sequence (`sequenceDiagram`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Developer
    participant AI as Any AI Tool (with Skills)
    participant KM as Knowledge MCP (Read-Only)
    participant FM as Feedback MCP (Controlled Write)
    participant DB as state.db (SQLite WAL)
    participant WIKI as compiled-wiki (Git Repo)

    User->>AI: Ask to fix a bug or design a feature
    AI->>KM: knowledge.search(query, top_k=5)
    KM->>DB: jieba + FTS5 BM25 (+ optional RRF vec)
    DB-->>KM: Active cards & allowlisted vault hits
    KM-->>AI: Top-5 concise snippets (drafts excluded)

    AI->>AI: Implement fix & run tests (exit code 0)
    AI-->>User: Deliver verified result
    User->>AI: Accept / confirm

    AI->>FM: feedback.propose_card(title, summary, body, provenance)
    FM->>FM: Sanitizer (redact secrets + reject raw logs)
    FM->>FM: SignalGate (default draft; verify git commit if provided)
    FM->>DB: Find related active cards for [[wikilinks]] & conflicts
    FM->>WIKI: Acquire filelock -> write card + index.md + log.md -> git commit
    FM->>DB: Upsert doc_index & doc_fts
    FM-->>AI: Return card_id, status, suggested_links, potential_conflicts

    User->>WIKI: mnemos keep <card_id> (promotes draft -> active)
```

---

## 3. Module Decoupling & DRY Class Design (`classDiagram`)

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

    KnowledgeAgent --> MountSpec
    KnowledgeAgent --> StateDB
    FeedbackAgent --> StateDB
    FeedbackAgent --> SignalGate
    FeedbackAgent --> Sanitizer
```

---

## 4. Card Lifecycle State Machine (`stateDiagram-v2`)

```mermaid
stateDiagram-v2
    [*] --> Draft : MCP propose_card (default safe quarantine, 14d TTL)
    [*] --> Active : Opt-in verified local git commit proof
    Draft --> Active : Explicit confirmation (mnemos keep / confirm_card)
    Draft --> Archived : Expired after 14 days without confirmation
    Active --> Superseded : Replaced by newer fact (valid_until + supersedes)
    Superseded --> Archived : Long-unused historical record
    Archived --> [*]
```
