# Security, Storage & Host Integration

`mnemos` enforces explicit threat boundaries so multiple AI coding tools can share your knowledge base and propose feedback safely.

---

## 1. OWASP ASI06 (Memory & Context Poisoning) Mitigations

In the **OWASP Top 10 for Agentic Applications 2026**, **ASI06** documents persistent memory poisoning (exemplified by Cisco's *MemoryTrap* research, where a single indirect prompt injection inside an untrusted repository poisons persistent agent memory across sessions and restarts).

`mnemos` defends against ASI06 with five concrete controls:

1. **Zero-Write User Vault**: `knowledge_agent` exposes no write tools for the user's vault. Indexing uses an explicit **allowlist** (`mount.include`), keeping sensitive folders (certificates, credentials, private records) completely unindexed.
2. **Untrusted Tool-Output Isolation**: Raw web scrapes, terminal dumps, and external file bodies are treated as untrusted data and rejected if pasted verbatim into card proposals.
3. **Anti-Spoofing Two-Tier Signal Gating**:
   - `feedback.propose_card` **always** writes `status="draft"` by default—an AI model cannot self-certify a card as `active` by setting a boolean flag.
   - Promotion to `active` requires either out-of-band human confirmation (`mnemos keep <card_id>`) or an independently verified local Git commit (`git rev-parse --verify <sha>^{commit}` inside `allowed_repo_roots`, opt-in via config).
4. **Draft Quarantine & 14-Day TTL**: `knowledge.search` excludes `draft` cards by default (`include_drafts=False`). Unconfirmed drafts expire into `archived` after 14 days.
5. **Secret Redaction**: Before writing `traces.jsonl` or `compiled-wiki`, `Sanitizer` scrubs API keys, Bearer/JWT tokens, PEM private keys, emails, and phone numbers (`[REDACTED:<TYPE>]`).

---

## 2. MCP Transport & 3-Layer Hardening

### 2.1 Primary Transport: `stdio` (Recommended Default)
- Zero open network ports → completely immune to browser-based DNS rebinding.
- Supported natively by Antigravity, Claude Code, Cursor, Codex, and Windsurf.
- Concurrent `stdio` processes safely share `state.db` via SQLite `WAL + busy_timeout=5000` and serialize `compiled-wiki` Git commits via `.mnemos-state/wiki.lock` (`filelock`).

### 2.2 Optional Shared Transport: Streamable HTTP
Per the [Model Context Protocol Specification](https://modelcontextprotocol.io/specification), loopback binding alone is insufficient for HTTP MCP servers. When `--http` is enabled, `mnemos` enforces all three requirements simultaneously:
1. **Loopback-Only Binding**: Strictly `127.0.0.1` (`0.0.0.0` causes immediate startup failure).
2. **Strict `Origin` Header Validation**: Every HTTP request is validated against `mcp.allowed_origins`; mismatches return **`403 Forbidden`** (prevents DNS rebinding).
3. **Bearer Token Authentication**: Missing or invalid `Authorization: Bearer <token>` headers return **`401 Unauthorized`**.
4. **Path Traversal & Symlink Defense**: Canonicalize every requested path with `Path.resolve(strict=True)` and reject escapes outside allowlisted roots.

---

## 3. SQLite WAL & File Watcher Constraints

- **Pure Local Disk Required for `state.db` & `traces.jsonl`**: Per [SQLite WAL documentation](https://www.sqlite.org/wal.html), WAL relies on shared-memory primitives on a single host and **cannot work safely on network filesystems** or real-time cloud-sync folders (OneDrive, Dropbox, Google Drive). `mnemos doctor` checks and warns if `state_dir` appears cloud-synced.
- **Git-Only Sync for `compiled-wiki`**: Only the isolated `compiled-wiki` repository syncs via standard Git push/pull.
- **Windows File Watcher Fallback**: `watchdog` (`ReadDirectoryChangesW`) works well on local NTFS drives but can drop events on network shares or WSL2 `/mnt/*` mounts; therefore `scan_cron` provides a configurable periodic SHA-256 fallback.

---

## 4. MCP + Portable Skills vs. Optional Host Adapters

- **Universal Core**: Any MCP-capable AI tool connects to `Knowledge MCP` + `Feedback MCP` and loads [`skills/memory-recall/SKILL.md`](../skills/memory-recall/SKILL.md) and [`skills/memory-feedback/SKILL.md`](../skills/memory-feedback/SKILL.md).
- **Optional Host Adapters**: Hosts with lifecycle hooks (e.g., Antigravity's synchronous `SessionStart` / `PreInvocation` / `PostToolUse` / `Stop` hooks, which block the main loop) may optionally wire thin `< 20ms` command wrappers that enqueue events to the background daemon without ever running heavy work synchronously.
