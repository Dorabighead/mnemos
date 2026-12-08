"""4-node MemRSI evolution state flow: Score -> Reflect -> Harness Eval -> Git Gate."""

from __future__ import annotations

from typing import Any

from mnemos.config import MnemosConfig
from mnemos.evolution.evaluator import get_evaluator
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import gc_expired_drafts, list_drafts
from mnemos.storage.vault import scan_vault_and_drafts


def run_evolution_once(config: MnemosConfig, db: StateDB) -> dict[str, Any]:
    """Execute one full Score -> Reflect -> Harness Eval -> Git Gate pass."""
    # Node 1: Score & GC expired drafts
    gc_removed = gc_expired_drafts(config)
    scan_res = scan_vault_and_drafts(config, db)

    # Node 2: Reflect (summarize negative recalls & pending drafts)
    neg_recalls = db.list_negative_recalls(limit=10)
    pending_drafts = list_drafts(config)

    # Node 3: Harness Eval (MemRSI regression check)
    evaluator = get_evaluator(config)
    eval_res = evaluator.evaluate(config, db)

    # Node 4: Git Gate (only report ready-to-promote drafts if regression gate passes)
    gate_passed = bool(eval_res.get("passed", True))

    return {
        "score_stage": {"gc_removed": gc_removed, "scan": scan_res},
        "reflect_stage": {
            "negative_recalls": len(neg_recalls),
            "pending_drafts": len(pending_drafts),
        },
        "eval_stage": eval_res,
        "git_gate": {
            "passed": gate_passed,
            "executor": config.evolution_service.executor,
            "evaluator": config.evolution_service.evaluator,
        },
    }
