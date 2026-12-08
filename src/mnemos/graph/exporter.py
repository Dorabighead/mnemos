"""Standalone offline HTML graph exporter & sanitized public wiki exporter."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from mnemos.config import MnemosConfig
from mnemos.graph.query import build_graph
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import sanitize_text

TEMPLATE_PATH = Path(__file__).resolve().parent.parent / "web" / "templates" / "graph_ui.html"


def _load_template() -> str:
    return TEMPLATE_PATH.read_text(encoding="utf-8")


def export_graph_html(
    config: MnemosConfig,
    db: StateDB,
    out_file: Path,
    *,
    public_only: bool = False,
) -> Path:
    """Export a zero-server, self-contained interactive HTML knowledge graph."""
    payload = build_graph(
        config,
        db,
        include_superseded=True,
        include_drafts=not public_only,
        public_only=public_only,
    )
    # Attach sanitized bodies for offline side-drawer preview
    card_details: dict[str, dict[str, Any]] = {}
    for node in payload.nodes:
        card = db.get_card(node.id)
        if not card:
            continue
        clean_body, _ = sanitize_text(card.body)
        card_details[node.id] = {
            "card_id": card.card_id,
            "title": card.title,
            "card_type": card.card_type,
            "status": card.status,
            "rel_path": card.rel_path,
            "q_value": card.q_value,
            "tags": card.tags,
            "body": clean_body,
            "valid_from": card.valid_from,
            "valid_to": card.valid_to,
            "supersedes_id": card.supersedes_id,
            "obsidian_uri": None if public_only else node.obsidian_uri,
        }

    embedded = {
        "mode": "static",
        "public_only": public_only,
        "graph": payload.model_dump(),
        "cards": card_details,
    }
    html = _load_template().replace(
        "/*__MNEMOS_STATIC_DATA__*/null",
        json.dumps(embedded, ensure_ascii=False).replace("</", "<\\/"),
    )
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(html, encoding="utf-8")
    return out_file


def export_public_wiki(
    config: MnemosConfig,
    db: StateDB,
    out_dir: Path,
) -> dict[str, Any]:
    """Export visibility=public notes (re-sanitized) + interactive graph index.html."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cards = [
        c
        for c in db.list_cards(source_zone="vault", include_superseded=False)
        if c.visibility == "public"
    ]
    exported_files: list[str] = []
    for c in cards:
        clean_title, _ = sanitize_text(c.title)
        clean_body, _ = sanitize_text(c.body)
        dest = out_dir / "notes" / c.rel_path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(f"# {clean_title}\n\n{clean_body}\n", encoding="utf-8")
        exported_files.append(str(dest))

    graph_html = export_graph_html(config, db, out_dir / "index.html", public_only=True)
    return {
        "out_dir": str(out_dir),
        "exported_notes": len(exported_files),
        "graph_index": str(graph_html),
    }
