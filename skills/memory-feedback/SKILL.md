---
name: memory-feedback
description: Propose verified learnings, pitfalls, architectural decisions, and workflows to mnemos feedback.* with mandatory 2-step deduplication and outcome reporting.
---

# Memory Feedback Skill

Use `mnemos` (`feedback.*`) to stage verified, reusable knowledge in `.mnemos-drafts/` without ever directly overwriting the user's original vault.

## Strict Rules (Anti-Poisoning)
1. **Only propose A-MAC eligible knowledge**: Only record reusable `pitfall`, `architecture`, `workflow`, or `preference` cards with concrete `provenance` (verified commands, commit/PR, or explicit user confirmation). Never store raw chatter or secrets.
2. **Mandatory 2-Step Deduplication (Mem0)**:
   - Always call `feedback.check_similar(summary=..., card_type=...)` first;
   - Inspect the returned Top-3 existing cards and choose `NOOP`, `UPDATE`, `SUPERSEDE`, or `ADD`;
   - Then call `feedback.propose_card(action=..., card_type=..., title=..., body=..., provenance=..., target_dir=..., supersedes_id=...)`.
3. **Staging Isolation**: All proposals land in `.mnemos-drafts/` with a 14-day TTL and only enter the vault after `mnemos keep` or passing the MemRSI regression gate.
4. **Causal Outcome Reporting**: When a card read via `knowledge.read` clearly helped (`+1` / `success`) or misled (`-1` / `failure`), call `feedback.report_outcome(recall_id=..., outcome=..., evidence=...)`.
5. **Personal Distillation (Host-Agent Zero-Key Path)**: When conversation reveals a durable user preference, aesthetic stance, or collaboration principle, call `knowledge.get_distillation()` first, synthesize a **highly abstract** Markdown update (never concrete bug/tool trivia), and submit it via `feedback.propose_distillation(trigger=..., markdown=...)` so the user can review and accept/discard it in the UI.
