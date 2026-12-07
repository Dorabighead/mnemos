# `mnemos` Agent Technical Specification

**English** | [简体中文](technical-specification.zh-CN.md)

This document is the implementation-ready engineering specification for `mnemos`. It defines exact contracts, SQLite DDL, security invariants, dual-agent workflows, MCP tool schemas, CLI commands, and quantitative acceptance gates so any developer or coding agent can implement the system unambiguously.

---

## 1. Feasibility Audit & Key Engineering Decisions

Before implementation, every design assumption was audited for single-machine, cross-IDE feasibility (Python 3.11+, zero external servers required for Stage 1 & Stage 2). Five critical traps were resolved upfront:

| # | Implementation Trap | Concrete Mitigation Built Into This Spec |
| :--- | :--- | :--- |
| 1 | **MCP Transport Compatibility**: Not all MCP clients support Streamable HTTP cleanly, and HTTP requires port/daemon lifecycle management | **`stdio` is the primary transport** (zero open ports, immune to browser DNS rebinding, 100% client compatibility). Concurrent `stdio` processes share SQLite via `WAL + busy_timeout=5000` and serialize `compiled-wiki` Git commits via `filelock`. `Streamable HTTP` (`127.0.0.1` + `Origin 403` + Bearer token) is optional |
| 2 | **Hidden LLM API Key Dependency**: Requiring an internal LLM key inside `mnemos` forces extra cost and config even though the calling IDE is already an LLM | **Zero LLM API key required on the core path**: Guided by `skills/memory-feedback/SKILL.md`, the calling AI agent distills structured card fields and invokes `feedback.propose_card`. `feedback_agent` executes **100% deterministic, millisecond-level** validation, redaction, hard-signal verification, wikilink suggestion, and Git commits. Optional offline LLMs are reserved solely for opt-in batch audits (e.g., WiCER) |
| 3 | **Hard-Signal Spoofing**: Accepting an unverified `is_hard_signal=true` flag from a model allows prompt-injected agents to bypass `draft` | `feedback.propose_card` **always writes `status="draft"`** unless `mnemos` independently verifies a real local commit (`git -C <repo> rev-parse --verify <sha>^{commit}` within `allowed_repo_roots`, gated by opt-in config) or receives out-of-band confirmation via `mnemos keep <id>` |
| 4 | **Malformed Obsidian YAML & FTS5 CJK Failure**: Real vaults contain broken frontmatter, and SQLite `unicode61` fails on Chinese | Parse frontmatter via `yaml.safe_load`, catching `YAMLError` to fall back gracefully while still indexing Markdown body text; use a standalone weighted FTS5 table (`doc_fts`) pre-tokenized via `jieba.cut_for_search()` |
| 5 | **Concurrent Git Commits & Cloud-Synced WAL Corruption** | Require `state.db` and `traces.jsonl` on a pure local disk (checked by `mnemos doctor`); guard all `compiled-wiki` writes + `git commit` with `.mnemos-state/wiki.lock` (`filelock`) |

---

## 2. System Invariants

Every implementation PR and test suite must preserve these six invariants:

1. **Zero-Write User Vault**: No code path in `mnemos` may create, modify, rename, or delete files inside `mount.vault_root`.
2. **Allowlist-Only Exposure**: Only files matching `mount.include` and not matching `mount.exclude` are indexed; `..` traversal and symlinks escaping `vault_root` are rejected.
3. **Authoritative Separation**: User Vault (read-only) and `compiled-wiki` (isolated Git repo) are the knowledge truth; `traces.jsonl` is the trace truth; `state.db` is strictly a rebuildable cache.
4. **Draft Isolation by Default**: `knowledge.search` defaults to `include_drafts=False`, returning only `user_vault` notes and `active` cards.
5. **Non-Destructive Bitemporal History**: Conflicting facts transition older cards to `status="superseded"` with `valid_until` populated—never hard-deleted.
6. **Graceful Vector Fallback**: Failures in `sqlite-vec` or Ollama embeddings degrade transparently to `jieba + FTS5 BM25`.

---

## 3. Shared Contracts (`src/mnemos/contracts/schemas.py` — DRY SSOT)

All schemas are defined once using `Pydantic v2`:
- **`CardStatus`**: `draft | active | superseded | archived`
- **`ConfidenceLevel`**: `weak | verified | confirmed`
- **`Provenance`**: `trace_id`, `acceptance_signal` (`test_passed | git_commit | user_keep | semantic_weak`), `repo_path`, `commit_sha`, `source_artifacts`, `verified_commands`
- **`KnowledgeCard`**: `id` (`kb-YYYYMMDD-<6hex>`), `title` (3–160 chars), `summary` (10–600 chars), `body` (10–8000 chars), `status`, `recorded_at` ($T'$ axis), `valid_from` ($T$ axis), `valid_until`, `supersedes`, `confidence`, `provenance`, `tags`, `wikilinks`
- **`SearchHit`**: `doc_path`, `source_kind`, `card_id`, `title`, `status`, `score`, `snippet`, `tags`, `wikilinks`

---

## 4. Storage Layer (`src/mnemos/store/state_db.py`)

Initialized with:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

Core tables (all rebuildable via `mnemos scan --rebuild`):
- `kv_state(key PK, value, updated_at)` — cursors, timestamps, schema version (eliminates external KV databases).
- `doc_index(doc_path PK, source_kind, card_id, sha256, title, status, recorded_at, valid_from, valid_until, supersedes, tags_json, wikilinks_json, indexed_at)` — metadata & link graph.
- `doc_fts USING fts5(doc_path UNINDEXED, title_tokens, tags_tokens, body_tokens, tokenize='unicode61')` — standalone FTS5 table populated with `jieba.cut_for_search()` tokens and ranked via `bm25(doc_fts, 0.0, 5.0, 3.0, 1.0)`.
- `embed_cache(text_sha256, model, dims, vector, created_at, PRIMARY KEY(text_sha256, model))` — content-addressed embedding cache.
- `traces(trace_id PK, source, human_score, test_passed, accepted, related_card_id, created_at)` — indexed view over `traces.jsonl`.

---

## 5. Part 1: `knowledge_agent` (Read Path)

1. **`mount.py`**: Resolves `vault_root`, filters via `include`/`exclude` globs, enforces `resolved.is_relative_to(vault_root)` against symlink/traversal escapes.
2. **`scanner.py`**: Computes `sha256` per file; skips unchanged files; parses YAML via `yaml.safe_load` (fault-tolerant on syntax errors); extracts `[[wikilinks]]`; updates `doc_index` & `doc_fts` atomically; prunes deleted files.
3. **`search.py`**: Runs `jieba`-tokenized FTS5 BM25; optionally fuses `sqlite-vec` results via RRF ($k=60$) inside a strict `try/except` fallback guard.
4. **Knowledge MCP Tools** (`knowledge_agent/mcp_server.py`):
   - `knowledge.search(query, top_k=5, source_kind?, tags?, include_drafts=False)`
   - `knowledge.read(doc_path, max_chars=12000)`
   - `knowledge.traverse(doc_path, depth=1)` (max depth 2)
   - `knowledge.list(source_kind?, status?, tag?, limit=50)`
   - `knowledge.status()`

---

## 6. Part 2: `feedback_agent` (Controlled Write Path)

1. **`sanitizer.py`**: Redacts API keys, tokens, PEM blocks, emails, and phone numbers; rejects raw tool-output dumps and prompt-injection payloads; enforces strict length limits.
2. **`signal_gate.py`**: Defaults every MCP proposal to `draft` (`weak`); independently verifies local Git commits via read-only `git rev-parse --verify` when `repo_path` is allowlisted.
3. **`compiler.py`**: Runs similarity search against existing `active` cards to attach suggested `wikilinks` and return `potential_conflicts`; writes `<compiled_wiki_repo>/cards/<id>.md`, updates `index.md` and `log.md`, commits under `filelock`, and immediately refreshes `state.db`.
4. **Feedback MCP Tools** (`feedback_agent/mcp_server.py`):
   - `feedback.propose_card(title, summary, body, tags, provenance)`
   - `feedback.confirm_card(card_id, acceptance_signal)`
   - `feedback.supersede_card(old_card_id, new_card_payload)`
   - `feedback.list_drafts(limit=20)`
   - `feedback.log_feedback(score, note, card_id?, trace_id?)`

---

## 7. CLI & Quantitative Acceptance Matrix

### CLI Commands
`mnemos init` | `mnemos scan [--rebuild]` | `mnemos recall "<query>"` | `mnemos serve {knowledge|feedback} [--http]` | `mnemos daemon` | `mnemos inbox` | `mnemos keep <card_id>` | `mnemos rollback <ref>` | `mnemos doctor`

### Acceptance Gates
- **Stage 0**: Baseline Recall@5 measured across 30 real bilingual queries; zero-diff vault directory hash verified on a copy.
- **Stage 1**: Incremental re-scan < 500ms; FTS5 `knowledge.search` p95 ≤ 200ms; path-traversal & symlink escape tests 100% passing.
- **Stage 2**: `propose_card` isolated to `draft`; `mnemos keep` searchable within 1s; `supersede_card` preserves historical chain; concurrent `stdio` stress test zero `database is locked`.
- **Stage 3**: 14-day `draft` TTL sweep verified; `sqlite-vec` failure fallback verified; HTTP MCP Origin `403` and Bearer `401` tests passing.
