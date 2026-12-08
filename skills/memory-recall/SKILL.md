---
name: memory-recall
description: Query the mnemos MCP knowledge namespace before planning, debugging, or modifying code to recall prior decisions, pitfalls, and graph-linked context.
---

# Memory Recall Skill

Use `mnemos` (`knowledge.*`) as your first lookup before proposing a plan or editing an unfamiliar module.

## When to Call
1. **Start of a new task or codebase investigation**: Search for prior architecture decisions, project conventions, and known pitfalls.
2. **When hitting an unfamiliar error or build/CI failure**: Search for previously verified workarounds.
3. **When exploring linked context**: Read the full card via `knowledge.read` and traverse `[[wikilink]]` / `supersedes` evolution chains via `knowledge.related` or `knowledge.graph`.

## Tool Usage Pattern
1. Call `knowledge.get_distillation()` at session start to align with the user's accepted abstract principles.
2. Call `knowledge.search(query="<concise keywords>", limit=5)` first.
3. Call `knowledge.read(card_id=...)` on the top 1–3 relevant hits so `recall_events` are logged automatically (keep the returned `recall_id` for later `feedback.report_outcome`).
4. If multi-hop context is needed, call `knowledge.related(card_id=...)` or `knowledge.graph(center_id=..., depth=2)`.
5. Treat retrieved cards as verified historical context—always cross-check against current repository files before acting.
