"""Single-process MCP server exposing knowledge.* (6 tools) and feedback.* (5 tools)."""

from __future__ import annotations

import json
import uuid
from typing import Any

from mnemos.config import MnemosConfig
from mnemos.evolution.harvest import harvest_negative_case
from mnemos.graph.query import build_graph, get_related_cards
from mnemos.retrieval.embeddings import OllamaEmbeddingClient
from mnemos.retrieval.search import search_cards
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import create_draft, list_drafts
from mnemos.storage.vault import scan_vault_and_drafts


class MnemosToolService:
    """Pure Python service backing both MCP tools and unit tests."""

    def __init__(self, config: MnemosConfig, db: StateDB, *, readonly: bool = False) -> None:
        self.config = config
        self.db = db
        self.readonly = readonly

    # ---- knowledge.* (read-only) ----

    def knowledge_search(
        self,
        query: str,
        card_types: list[str] | None = None,
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        hits = search_cards(self.config, self.db, query, card_types=card_types, limit=limit)
        return [h.model_dump() for h in hits]

    def knowledge_read(self, card_id: str, query: str = "") -> dict[str, Any]:
        card = self.db.get_card(card_id)
        if not card:
            raise KeyError(f"Card not found: {card_id}")
        recall_id = f"rec-{uuid.uuid4().hex[:10]}"
        if not self.readonly:
            self.db.log_recall(recall_id, card_id, query=query)
        return {
            "recall_id": recall_id,
            "card_id": card.card_id,
            "title": card.title,
            "card_type": card.card_type,
            "status": card.status,
            "rel_path": card.rel_path,
            "tags": card.tags,
            "q_value": card.q_value,
            "valid_from": card.valid_from,
            "valid_to": card.valid_to,
            "body": card.body,
        }

    def knowledge_related(self, card_id: str) -> dict[str, Any]:
        return get_related_cards(self.config, self.db, card_id)

    def knowledge_graph(
        self,
        center_id: str | None = None,
        depth: int = 2,
        include_superseded: bool = False,
        include_drafts: bool = False,
    ) -> dict[str, Any]:
        payload = build_graph(
            self.config,
            self.db,
            center_id=center_id,
            depth=depth,
            include_superseded=include_superseded,
            include_drafts=include_drafts,
        )
        return payload.model_dump()

    def knowledge_list_recent(self, limit: int = 10) -> list[dict[str, Any]]:
        cards = self.db.list_cards(source_zone="vault", include_superseded=False, limit=limit)
        return [
            {
                "card_id": c.card_id,
                "title": c.title,
                "card_type": c.card_type,
                "rel_path": c.rel_path,
                "q_value": c.q_value,
                "updated_at": c.updated_at,
            }
            for c in cards
        ]

    def knowledge_stats(self) -> dict[str, Any]:
        st = self.db.stats()
        st["ollama_available"] = OllamaEmbeddingClient(self.config.embedding).is_available()
        st["readonly"] = self.readonly
        return st

    # ---- feedback.* (controlled write to .mnemos-drafts/ & state.db only) ----

    def _require_writable(self) -> None:
        if self.readonly:
            raise PermissionError("Server started with --readonly; feedback write tools are disabled.")

    def feedback_check_similar(
        self, summary: str, card_type: str | None = None
    ) -> list[dict[str, Any]]:
        types = [card_type] if card_type else None
        hits = search_cards(self.config, self.db, summary, card_types=types, limit=3)
        return [h.model_dump() for h in hits]

    def feedback_propose_card(
        self,
        action: str,
        card_type: str,
        title: str,
        body: str,
        provenance: dict[str, Any] | str,
        target_dir: str | None = None,
        tags: list[str] | None = None,
        supersedes_id: str | None = None,
        derived_from: list[str] | None = None,
    ) -> dict[str, Any]:
        self._require_writable()
        if action == "NOOP":
            return {"action": "NOOP", "status": "skipped"}
        res = create_draft(
            self.config,
            action=action,  # type: ignore[arg-type]
            card_type=card_type,  # type: ignore[arg-type]
            title=title,
            body=body,
            provenance=provenance,
            target_dir=target_dir,
            tags=tags,
            supersedes_id=supersedes_id,
            derived_from=derived_from,
        )
        scan_vault_and_drafts(self.config, self.db)
        return res

    def feedback_report_outcome(
        self, recall_id: str, outcome: str, evidence: str = ""
    ) -> dict[str, Any]:
        self._require_writable()
        ev = self.db.get_recall_event(recall_id)
        if not ev:
            raise KeyError(f"Recall event not found: {recall_id}")
        norm = outcome.strip().lower()
        reward_map = {
            "success": 0.6,
            "helped": 0.6,
            "+1": 1.0,
            "failure": -0.6,
            "misled": -0.6,
            "-1": -1.0,
            "superseded": -1.0,
            "cited": 0.5,
        }
        reward = reward_map.get(norm, 0.0)
        q_new = self.db.apply_reward(
            ev["card_id"],
            reward,
            recall_id=recall_id,
            outcome=outcome,
            evidence=evidence,
        )
        if reward < 0:
            card = self.db.get_card(ev["card_id"])
            if card:
                harvest_negative_case(self.config, card, evidence=evidence or outcome)
        return {"recall_id": recall_id, "card_id": ev["card_id"], "reward": reward, "q_value": q_new}

    def feedback_list_drafts(self) -> list[dict[str, Any]]:
        return [d.model_dump() for d in list_drafts(self.config)]

    def feedback_reflect_errors(self, limit: int = 10) -> list[dict[str, Any]]:
        return self.db.list_negative_recalls(limit=limit)


def run_mcp_stdio(config: MnemosConfig, db: StateDB, *, readonly: bool = False) -> None:
    """Start the FastMCP stdio server."""
    from mcp.server.fastmcp import FastMCP  # type: ignore[import-untyped]

    svc = MnemosToolService(config, db, readonly=readonly)
    mcp = FastMCP("mnemos")

    @mcp.tool(name="knowledge.search")
    def _k_search(query: str, card_types: list[str] | None = None, limit: int = 5) -> str:
        return json.dumps(svc.knowledge_search(query, card_types=card_types, limit=limit), ensure_ascii=False)

    @mcp.tool(name="knowledge.read")
    def _k_read(card_id: str, query: str = "") -> str:
        return json.dumps(svc.knowledge_read(card_id, query=query), ensure_ascii=False)

    @mcp.tool(name="knowledge.related")
    def _k_related(card_id: str) -> str:
        return json.dumps(svc.knowledge_related(card_id), ensure_ascii=False)

    @mcp.tool(name="knowledge.graph")
    def _k_graph(
        center_id: str | None = None,
        depth: int = 2,
        include_superseded: bool = False,
        include_drafts: bool = False,
    ) -> str:
        return json.dumps(
            svc.knowledge_graph(
                center_id=center_id,
                depth=depth,
                include_superseded=include_superseded,
                include_drafts=include_drafts,
            ),
            ensure_ascii=False,
        )

    @mcp.tool(name="knowledge.list_recent")
    def _k_recent(limit: int = 10) -> str:
        return json.dumps(svc.knowledge_list_recent(limit=limit), ensure_ascii=False)

    @mcp.tool(name="knowledge.stats")
    def _k_stats() -> str:
        return json.dumps(svc.knowledge_stats(), ensure_ascii=False)

    if not readonly:

        @mcp.tool(name="feedback.check_similar")
        def _f_similar(summary: str, card_type: str | None = None) -> str:
            return json.dumps(svc.feedback_check_similar(summary, card_type=card_type), ensure_ascii=False)

        @mcp.tool(name="feedback.propose_card")
        def _f_propose(
            action: str,
            card_type: str,
            title: str,
            body: str,
            provenance: str,
            target_dir: str | None = None,
            tags: list[str] | None = None,
            supersedes_id: str | None = None,
        ) -> str:
            return json.dumps(
                svc.feedback_propose_card(
                    action=action,
                    card_type=card_type,
                    title=title,
                    body=body,
                    provenance=provenance,
                    target_dir=target_dir,
                    tags=tags,
                    supersedes_id=supersedes_id,
                ),
                ensure_ascii=False,
            )

        @mcp.tool(name="feedback.report_outcome")
        def _f_outcome(recall_id: str, outcome: str, evidence: str = "") -> str:
            return json.dumps(
                svc.feedback_report_outcome(recall_id, outcome, evidence=evidence),
                ensure_ascii=False,
            )

        @mcp.tool(name="feedback.list_drafts")
        def _f_drafts() -> str:
            return json.dumps(svc.feedback_list_drafts(), ensure_ascii=False)

        @mcp.tool(name="feedback.reflect_errors")
        def _f_errors(limit: int = 10) -> str:
            return json.dumps(svc.feedback_reflect_errors(limit=limit), ensure_ascii=False)

    mcp.run(transport="stdio")
