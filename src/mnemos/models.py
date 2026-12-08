"""Core Pydantic data models for mnemos."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, Field

CardType = Literal["pitfall", "architecture", "workflow", "preference", "note"]
AdmissibleCardType = Literal["pitfall", "architecture", "workflow", "preference"]
ProposalAction = Literal["NOOP", "UPDATE", "SUPERSEDE", "ADD"]
EdgeType = Literal["wikilink", "supersedes", "derived_from", "semantic"]
Visibility = Literal["private", "public"]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Card(BaseModel):
    card_id: str
    title: str
    card_type: CardType = "note"
    status: str = "active"  # active | superseded | draft
    visibility: Visibility = "private"
    file_path: str
    rel_path: str
    content_hash: str
    body: str
    tags: list[str] = Field(default_factory=list)
    provenance: dict[str, Any] = Field(default_factory=dict)
    q_value: float = 0.0
    recall_count: int = 0
    valid_from: str = Field(default_factory=utc_now_iso)
    valid_to: str | None = None
    supersedes_id: str | None = None
    derived_from: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=utc_now_iso)
    updated_at: str = Field(default_factory=utc_now_iso)
    source_zone: Literal["vault", "draft"] = "vault"


class DraftSummary(BaseModel):
    card_id: str
    action: ProposalAction
    card_type: AdmissibleCardType
    title: str
    target_dir: str
    supersedes_id: str | None = None
    created_at: str
    expires_at: str
    days_remaining: int
    file_path: str


class SearchHit(BaseModel):
    card_id: str
    title: str
    card_type: str
    rel_path: str
    snippet: str
    bm25_score: float
    vec_score: float = 0.0
    q_value: float = 0.0
    final_score: float
    tags: list[str] = Field(default_factory=list)
    status: str = "active"


class GraphNode(BaseModel):
    id: str
    title: str
    card_type: str
    status: str  # active | superseded | draft
    source_zone: str  # vault | draft
    visibility: str = "private"
    rel_path: str
    q_value: float = 0.0
    recall_count: int = 0
    in_degree: int = 0
    out_degree: int = 0
    tags: list[str] = Field(default_factory=list)
    valid_from: str
    valid_to: str | None = None
    created_at: str
    updated_at: str
    days_remaining: int | None = None
    obsidian_uri: str | None = None


class GraphEdge(BaseModel):
    source: str
    target: str
    edge_type: EdgeType
    weight: float = 1.0
    label: str = ""
    created_at: str = ""


class GraphPayload(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    stats: dict[str, Any]
    timeline: list[str]
    vault_name: str = ""
