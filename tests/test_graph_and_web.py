"""Tests for knowledge graph extraction, bi-temporal slicing, HTML export, and local Web API."""

from __future__ import annotations

import json
import threading
import urllib.request
from pathlib import Path

from mnemos.config import MnemosConfig, VaultConfig
from mnemos.graph.exporter import export_graph_html, export_public_wiki
from mnemos.graph.query import build_graph
from mnemos.storage.db import StateDB
from mnemos.storage.vault import scan_vault_and_drafts
from mnemos.web.server import create_server


def _seed_graph_vault(tmp_path: Path) -> tuple[MnemosConfig, StateDB]:
    vault = tmp_path / "vault"
    (vault / "01-Projects" / "Architecture").mkdir(parents=True)
    (vault / "02-Notes" / "Troubleshooting").mkdir(parents=True)

    (vault / "01-Projects" / "Architecture" / "mcp-core.md").write_text(
        "---\n"
        "card_id: card-mcp\n"
        "title: 单进程 MCP 架构\n"
        "card_type: architecture\n"
        "visibility: public\n"
        "valid_from: '2026-12-01T00:00:00+00:00'\n"
        "---\n\n"
        "参考踩坑记录 [[wal-pitfall]]。\n",
        encoding="utf-8",
    )
    (vault / "02-Notes" / "Troubleshooting" / "wal-pitfall.md").write_text(
        "---\n"
        "card_id: card-wal\n"
        "title: WAL 锁避坑\n"
        "card_type: pitfall\n"
        "visibility: public\n"
        "valid_from: '2026-12-03T00:00:00+00:00'\n"
        "---\n\n"
        "使用 BEGIN IMMEDIATE。\n",
        encoding="utf-8",
    )
    (vault / "02-Notes" / "Troubleshooting" / "private-secret.md").write_text(
        "---\n"
        "card_id: card-priv\n"
        "title: 私有调试笔记\n"
        "card_type: pitfall\n"
        "visibility: private\n"
        "valid_from: '2026-12-05T00:00:00+00:00'\n"
        "---\n\n"
        "内部记录，关联 [[mcp-core]]。\n",
        encoding="utf-8",
    )

    cfg = MnemosConfig(
        vault=VaultConfig(root=str(vault)),
        drafts_dir=str(tmp_path / ".mnemos-drafts"),
        state_dir=str(tmp_path / ".mnemos-state"),
    )
    db = StateDB(cfg)
    scan_vault_and_drafts(cfg, db)
    return cfg, db


def test_graph_query_timeline_and_exports(tmp_path: Path) -> None:
    cfg, db = _seed_graph_vault(tmp_path)

    full = build_graph(cfg, db)
    assert full.stats["node_count"] == 3
    assert full.stats["edge_count"] == 2
    assert full.timeline == ["2026-12-01", "2026-12-03", "2026-12-05"]

    # Bi-temporal snapshot as_of 2026-12-02 should only include card-mcp
    snap = build_graph(cfg, db, as_of="2026-12-02")
    assert [n.id for n in snap.nodes] == ["card-mcp"]

    # Standalone HTML export
    out_html = export_graph_html(cfg, db, tmp_path / "graph.html")
    html_text = out_html.read_text(encoding="utf-8")
    assert "card-mcp" in html_text
    assert "<canvas id=\"graphCanvas\">" in html_text

    # Public wiki export excludes private card
    pub = export_public_wiki(cfg, db, tmp_path / "public-wiki")
    assert pub["exported_notes"] == 2
    pub_html = (tmp_path / "public-wiki" / "index.html").read_text(encoding="utf-8")
    assert "card-priv" not in pub_html
    assert "card-mcp" in pub_html


def test_local_web_api_and_origin_guard(tmp_path: Path) -> None:
    cfg, db = _seed_graph_vault(tmp_path)
    server = create_server(cfg, db, host="127.0.0.1", port=0)
    _, port = server.server_address
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/graph") as resp:
            data = json.loads(resp.read().decode("utf-8"))
            assert data["stats"]["node_count"] == 3
            assert data["stats"]["edge_count"] == 2

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/card/card-mcp") as resp:
            card = json.loads(resp.read().decode("utf-8"))
            assert card["title"] == "单进程 MCP 架构"

        # Rate action via POST
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/action/rate",
            data=json.dumps({"card_id": "card-mcp", "reward": 1.0}).encode("utf-8"),
            headers={"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            rated = json.loads(resp.read().decode("utf-8"))
            assert rated["q_value"] > 0
    finally:
        server.shutdown()
        server.server_close()
