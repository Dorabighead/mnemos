# Security, Storage & Host Integration

`mnemos` is designed around explicit threat boundaries so multiple AI tools can read your knowledge base and propose feedback safely.

---

## 1. OWASP ASI06 (Memory & Context Poisoning) Mitigations

In the OWASP *Top 10 for Agentic Applications 2026*, **ASI06** highlights persistent memory poisoning (e.g., *MemoryTrap*, where indirect prompt injection in an untrusted repository poisons persistent agent memory or hooks across sessions).

`mnemos` enforces four structural defenses:

1. **Read-Only User Vault**: `knowledge_agent` never exposes write tools for the user's original vault. Mounting uses an explicit **allowlist** (`include` globs), keeping sensitive directories (certificates, transcripts, credentials) unindexed.
2. **Untrusted Tool-Output Isolation**: Raw outputs from web pages, external files, or terminal logs are treated as untrusted data and are **never** copied verbatim into compiled card bodies.
3. **Two-Tier Signal Gating (`draft` TTL)**:
   - **Hard Signals** (exit code `0` on verified test/build commands, `git commit`, or explicit user `/keep` confirmation) → eligible for `active`.
   - **Weak Signals** (model self-assessment or unconfirmed summaries) → written only as `draft` in `compiled-wiki`, excluded from default recall, and **automatically archived after 14 days** if unconfirmed.
4. **Secret Redaction**: Regex-based scrubbing removes API keys, tokens, emails, and phone numbers before writing `traces.jsonl` or `compiled-wiki` cards.

---

## 2. MCP Server Hardening (3-Layer Defense)

Per the official Model Context Protocol specification, binding to localhost alone is insufficient against browser-based DNS rebinding or unauthorized local processes. Both `Knowledge MCP` and `Feedback MCP` enforce all three controls:

1. **Loopback Binding**: Listen strictly on `127.0.0.1` (reject `0.0.0.0` in config validation).
2. **Origin Validation**: Validate the HTTP `Origin` header on every request against an explicit allowlist; return `403 Forbidden` on mismatch.
3. **Bearer Token Auth**: Require a locally generated random token (stored in local config outside Git) on every MCP call.
4. **Path Traversal Guard**: Canonicalize all paths and reject `..` escapes or symlinks pointing outside allowlisted roots.

---

## 3. SQLite WAL & File Watcher Constraints

- **No Network / Cloud-Sync Filesystems for `state.db`**: SQLite WAL mode relies on shared-memory primitives on a single host and **is not supported on network filesystems** or cloud-synced folders (OneDrive, Dropbox, etc.).
  - `state.db` and `traces.jsonl` **must** live on a pure local disk outside cloud-sync directories.
  - Only `compiled-wiki` is synced/backed up via its own Git repository.
- **File Watching vs. Scheduled Scans**: On Windows, `watchdog` (`ReadDirectoryChangesW`) works reliably on local NTFS paths but can drop events on network shares or cloud-synced folders. Therefore, `mnemos` pairs optional file watching with a configurable scheduled incremental SHA-256 scan (`scan_cron`).

---

## 4. MCP-First + Optional Host Adapters

- **Universal Path (All AI Tools)**: Any AI tool uses `Knowledge MCP` + `Feedback MCP` guided by `skills/memory-recall/SKILL.md` and `skills/memory-feedback/SKILL.md`.
- **Optional Host Adapters**: Tools with native lifecycle hooks (such as Antigravity's `SessionStart`, `PreInvocation`, `PostToolUse`, `Stop`) may optionally add thin `< 20ms` command wrappers that enqueue events to the background daemon without blocking the synchronous hook loop.
