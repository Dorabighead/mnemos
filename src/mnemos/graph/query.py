"""Knowledge graph builder, N-hop subgraph BFS, and bi-temporal timeline slicing."""

from __future__ import annotations

from collections import deque
from urllib.parse import quote

from mnemos.config import MnemosConfig
from mnemos.models import Card, GraphEdge, GraphNode, GraphPayload
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import list_drafts


def _obsidian_uri(vault_name: str, rel_path: str) -> str:
    return f"obsidian://open?vault={quote(vault_name)}&file={quote(rel_path)}"


def _date_prefix(iso_ts: str | None) -> str:
    if not iso_ts:
        return ""
    return iso_ts[:10]


def build_graph(
    config: MnemosConfig,
    db: StateDB,
    *,
    center_id: str | None = None,
    depth: int = 2,
    include_superseded: bool = True,
    include_drafts: bool = True,
    card_types: list[str] | None = None,
    edge_types: list[str] | None = None,
    min_q: float | None = None,
    as_of: str | None = None,
    public_only: bool = False,
) -> GraphPayload:
    """Build full or N-hop knowledge graph payload ready for UI, MCP, or HTML export."""
    all_cards = db.list_cards(include_superseded=True)
    draft_ttl_map = {d.card_id: d.days_remaining for d in list_drafts(config)}
    vault_name = config.vault_root.name

    # Filter cards
    filtered: dict[str, Card] = {}
    timeline_dates: set[str] = set()
    for c in all_cards:
        d_created = _date_prefix(c.valid_from or c.created_at)
        if d_created:
            timeline_dates.add(d_created)
        if c.valid_to:
            d_end = _date_prefix(c.valid_to)
            if d_end:
                timeline_dates.add(d_end)

        if public_only and (c.visibility != "public" or c.source_zone != "vault"):
            continue
        if not include_drafts and c.source_zone == "draft":
            continue
        if as_of:
            # Bi-temporal snapshot: card must exist by as_of
            c_start = _date_prefix(c.valid_from or c.created_at)
            if c_start and c_start > as_of:
                continue
            if not include_superseded and c.valid_to and _date_prefix(c.valid_to) <= as_of:
                continue
        else:
            if not include_superseded and c.valid_to is not None:
                continue
        if card_types and c.card_type not in card_types:
            continue
        if min_q is not None and c.q_value < min_q:
            continue
        filtered[c.card_id] = c

    all_edges = db.list_edges(edge_types=edge_types)
    valid_edges = [
        e for e in all_edges if e.source in filtered and e.target in filtered
    ]

    # Optional N-hop BFS subgraph around center_id
    if center_id and center_id in filtered:
        adj: dict[str, set[str]] = {cid: set() for cid in filtered}
        for e in valid_edges:
            adj[e.source].add(e.target)
            adj[e.target].add(e.source)
        visited: set[str] = {center_id}
        queue: deque[tuple[str, int]] = deque([(center_id, 0)])
        while queue:
            curr, dist = queue.popleft()
            if dist >= max(1, depth):
                continue
            for nxt in adj.get(curr, ()):
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append((nxt, dist + 1))
        filtered = {cid: c for cid, c in filtered.items() if cid in visited}
        valid_edges = [
            e for e in valid_edges if e.source in filtered and e.target in filtered
        ]

    # Enforce max_nodes cap by prioritizing highest Q-value & recency
    max_nodes = config.graph.max_nodes
    if len(filtered) > max_nodes:
        keep_ids = set(
            c.card_id
            for c in sorted(
                filtered.values(), key=lambda x: (-x.q_value, x.updated_at), reverse=False
            )[:max_nodes]
        )
        filtered = {cid: c for cid, c in filtered.items() if cid in keep_ids}
        valid_edges = [
            e for e in valid_edges if e.source in filtered and e.target in filtered
        ]

    in_deg: dict[str, int] = {cid: 0 for cid in filtered}
    out_deg: dict[str, int] = {cid: 0 for cid in filtered}
    for e in valid_edges:
        out_deg[e.source] = out_deg.get(e.source, 0) + 1
        in_deg[e.target] = in_deg.get(e.target, 0) + 1

    nodes: list[GraphNode] = []
    for cid, c in filtered.items():
        effective_status = c.status
        if as_of and c.valid_to:
            effective_status = "superseded" if _date_prefix(c.valid_to) <= as_of else "active"
        nodes.append(
            GraphNode(
                id=cid,
                title=c.title,
                card_type=c.card_type,
                status=effective_status,
                source_zone=c.source_zone,
                visibility=c.visibility,
                rel_path=c.rel_path,
                q_value=round(c.q_value, 4),
                recall_count=c.recall_count,
                in_degree=in_deg.get(cid, 0),
                out_degree=out_deg.get(cid, 0),
                tags=c.tags,
                valid_from=c.valid_from,
                valid_to=c.valid_to,
                created_at=c.created_at,
                updated_at=c.updated_at,
                days_remaining=draft_ttl_map.get(cid) if c.source_zone == "draft" else None,
                obsidian_uri=_obsidian_uri(vault_name, c.rel_path)
                if c.source_zone == "vault"
                else None,
            )
        )

    edge_type_counts: dict[str, int] = {}
    for e in valid_edges:
        edge_type_counts[e.edge_type] = edge_type_counts.get(e.edge_type, 0) + 1

    type_counts: dict[str, int] = {}
    for n in nodes:
        type_counts[n.card_type] = type_counts.get(n.card_type, 0) + 1

    return GraphPayload(
        nodes=nodes,
        edges=valid_edges,
        stats={
            "node_count": len(nodes),
            "edge_count": len(valid_edges),
            "by_type": type_counts,
            "by_edge_type": edge_type_counts,
            "draft_count": sum(1 for n in nodes if n.source_zone == "draft"),
            "superseded_count": sum(1 for n in nodes if n.status == "superseded"),
        },
        timeline=sorted(timeline_dates),
        vault_name=vault_name,
    )


def get_related_cards(config: MnemosConfig, db: StateDB, card_id: str) -> dict[str, object]:
    """Return direct 1-hop neighbors and Zep supersedes evolution chain for a card."""
    card = db.get_card(card_id)
    if not card:
        raise KeyError(f"Card not found: {card_id}")
    sub = build_graph(
        config,
        db,
        center_id=card_id,
        depth=1,
        include_superseded=True,
        include_drafts=True,
    )
    neighbors = [n.model_dump() for n in sub.nodes if n.id != card_id]
    edges = [e.model_dump() for e in sub.edges]
    evolution_edges = [e for e in edges if e["edge_type"] == "supersedes"]
    return {
        "card_id": card_id,
        "title": card.title,
        "neighbors": neighbors,
        "edges": edges,
        "evolution_chain": evolution_edges,
    }
