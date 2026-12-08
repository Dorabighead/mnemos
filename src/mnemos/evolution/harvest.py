"""Auto-Harvest negative feedback into .mnemos-state/benchmarks/cases.jsonl."""

from __future__ import annotations

import json
from typing import Any

from mnemos.config import MnemosConfig
from mnemos.models import Card, utc_now_iso


def harvest_negative_case(
    config: MnemosConfig,
    card: Card,
    *,
    evidence: str = "",
) -> dict[str, Any]:
    """Append a regression test case whenever a card is rated negative or superseded."""
    bench_path = config.benchmarks_path
    bench_path.parent.mkdir(parents=True, exist_ok=True)
    case = {
        "case_id": f"case-{card.card_id}-{utc_now_iso()[:10]}",
        "card_id": card.card_id,
        "query": card.title,
        "card_type": card.card_type,
        "expected_avoid": card.card_id,
        "evidence": evidence,
        "harvested_at": utc_now_iso(),
    }
    with bench_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(case, ensure_ascii=False) + "\n")
    return case


def load_benchmark_cases(config: MnemosConfig) -> list[dict[str, Any]]:
    bench_path = config.benchmarks_path
    if not bench_path.exists():
        return []
    cases: list[dict[str, Any]] = []
    for line in bench_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            cases.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return cases
