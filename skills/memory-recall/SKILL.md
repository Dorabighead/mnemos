---
name: memory-recall
description: Query the read-only Knowledge MCP before planning, debugging, or modifying code to recall prior decisions, pitfalls, and verified project notes.
---

# Memory Recall Skill

Use `Knowledge MCP` (`mnemos-knowledge`) as your first lookup before proposing a plan or editing an unfamiliar module.

## When to Call
1. **Start of a new task or codebase investigation**: Search for prior architecture decisions, project conventions, and known pitfalls.
2. **When hitting an unfamiliar error or build/CI failure**: Search for previously verified workarounds.
3. **When referencing project-specific rules**: Read the full note via `read` or follow `[[wikilinks]]` via `traverse`.

## Tool Usage Pattern
1. Call `knowledge.search(query="<concise keywords>", top_k=5)` first.
2. Only call `knowledge.read(doc_path=...)` on the top 1–3 relevant hits to conserve context.
3. Treat retrieved notes as helpful historical context—always verify against the current repository files before acting.
