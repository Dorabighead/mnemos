"""EvaluatorPort protocol & built-in MemRSI cross-session regression evaluator."""

from __future__ import annotations

from typing import Any, Protocol

from mnemos.config import MnemosConfig
from mnemos.evolution.harvest import load_benchmark_cases
from mnemos.retrieval.search import search_cards
from mnemos.storage.db import StateDB


class EvaluatorPort(Protocol):
    def evaluate(self, config: MnemosConfig, db: StateDB) -> dict[str, Any]: ...


class BuiltinEvaluator:
    """Checks that harvested negative/superseded cards do not rank #1 on regression queries."""

    def evaluate(self, config: MnemosConfig, db: StateDB) -> dict[str, Any]:
        cases = load_benchmark_cases(config)
        if not cases:
            return {"passed": True, "total": 0, "regressions": 0, "details": []}
        regressions = 0
        details: list[dict[str, Any]] = []
        for case in cases:
            query = str(case.get("query", ""))
            avoid = str(case.get("expected_avoid", ""))
            hits = search_cards(config, db, query, limit=3)
            top_id = hits[0].card_id if hits else None
            regressed = bool(avoid and top_id == avoid)
            if regressed:
                regressions += 1
            details.append({"case_id": case.get("case_id"), "top_id": top_id, "regressed": regressed})
        return {
            "passed": regressions == 0,
            "total": len(cases),
            "regressions": regressions,
            "details": details,
        }


def get_evaluator(config: MnemosConfig) -> EvaluatorPort:
    # Optional AgentScope GeneralEvaluator adapter can be plugged in here
    return BuiltinEvaluator()
