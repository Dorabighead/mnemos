"""Unified CLI for mnemos."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from mnemos.config import is_cloud_sync_path, load_config
from mnemos.evolution.graph_flow import run_evolution_once
from mnemos.evolution.harvest import harvest_negative_case
from mnemos.graph.exporter import export_graph_html, export_public_wiki
from mnemos.mcp_server import run_mcp_stdio
from mnemos.retrieval.embeddings import OllamaEmbeddingClient
from mnemos.retrieval.search import search_cards
from mnemos.retrieval.tokenizer import HAS_JIEBA
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import gc_expired_drafts, list_drafts
from mnemos.storage.vault import promote_draft_to_vault, scan_vault_and_drafts
from mnemos.web.server import serve_ui


def _print_json(data: object) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="mnemos",
        description="File-native, MCP-first memory and visual knowledge graph hub",
    )
    parser.add_argument("--config", "-c", default=None, help="Path to config.yaml")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor", help="Check local WAL safety, Git protection, jieba, and Ollama")
    sub.add_parser("scan", help="Incremental SHA-256 scan, graph extraction, and Auto-MOC refresh")

    p_recall = sub.add_parser("recall", help="Test two-stage FTS5 + MemRL recall")
    p_recall.add_argument("query", help="Search query")
    p_recall.add_argument("--limit", type=int, default=5)

    p_serve = sub.add_parser("serve", help="Run single-process MCP stdio server")
    p_serve.add_argument("--readonly", action="store_true", help="Disable feedback.* write tools")

    sub.add_parser("drafts", help="List staged drafts in .mnemos-drafts/")

    p_keep = sub.add_parser("keep", help="Promote a draft into vault allowlist + Git commit")
    p_keep.add_argument("card_id", help="Draft card_id to promote")
    p_keep.add_argument("--dry-run", action="store_true", help="Preview without writing")

    p_rate = sub.add_parser("rate", help="Rate a card (+1 or -1) and update MemRL Q-value")
    p_rate.add_argument("card_id")
    p_rate.add_argument("score", choices=["+1", "-1", "1"])

    sub.add_parser("gc", help="Remove expired drafts older than draft_ttl_days")

    p_graph = sub.add_parser("graph", help="Serve or export interactive knowledge graph")
    p_graph.add_argument("--serve", action="store_true", help="Launch local interactive graph UI")
    p_graph.add_argument("--export", default=None, help="Export standalone offline HTML file")
    p_graph.add_argument("--port", type=int, default=None)
    p_graph.add_argument("--no-browser", action="store_true")

    p_ui = sub.add_parser("ui", help="Launch local 127.0.0.1 interactive knowledge graph workbench")
    p_ui.add_argument("--port", type=int, default=None)
    p_ui.add_argument("--no-browser", action="store_true")

    p_evolve = sub.add_parser("evolve", help="Run MemRSI evolution & regression check")
    p_evolve.add_argument("--once", action="store_true", default=True)

    p_export = sub.add_parser("export", help="Export sanitized public wiki with interactive graph")
    p_export.add_argument("--public", action="store_true", required=True)
    p_export.add_argument("--out", required=True, help="Output directory")

    args = parser.parse_args(argv)
    config = load_config(args.config)

    if args.command == "doctor":
        cloud_risk = is_cloud_sync_path(config.state_path)
        db = StateDB(config) if not cloud_risk else None
        report = {
            "vault_root_exists": config.vault_root.exists(),
            "vault_is_git": (config.vault_root / ".git").exists(),
            "state_dir_local_ok": not cloud_risk,
            "sqlite_journal_mode": db.get_journal_mode() if db else "blocked",
            "jieba_available": HAS_JIEBA,
            "ollama_available": OllamaEmbeddingClient(config.embedding).is_available(),
            "allowlist": config.vault.allowlist,
        }
        _print_json(report)
        return 0 if (report["vault_root_exists"] and report["state_dir_local_ok"]) else 1

    db = StateDB(config)

    if args.command == "scan":
        _print_json(scan_vault_and_drafts(config, db))
        return 0

    if args.command == "recall":
        hits = search_cards(config, db, args.query, limit=args.limit)
        _print_json([h.model_dump() for h in hits])
        return 0

    if args.command == "serve":
        run_mcp_stdio(config, db, readonly=args.readonly)
        return 0

    if args.command == "drafts":
        _print_json([d.model_dump() for d in list_drafts(config)])
        return 0

    if args.command == "keep":
        res = promote_draft_to_vault(config, db, args.card_id, dry_run=args.dry_run)
        _print_json(res)
        return 0

    if args.command == "rate":
        reward = 1.0 if args.score in {"+1", "1"} else -1.0
        q_new = db.apply_reward(args.card_id, reward, outcome="cli_rate", evidence=f"cli:{args.score}")
        if reward < 0:
            card = db.get_card(args.card_id)
            if card:
                harvest_negative_case(config, card, evidence=f"cli_rate:{args.score}")
        _print_json({"card_id": args.card_id, "reward": reward, "q_value": q_new})
        return 0

    if args.command == "gc":
        removed = gc_expired_drafts(config)
        scan_vault_and_drafts(config, db)
        _print_json({"removed": removed})
        return 0

    if args.command == "ui":
        serve_ui(config, db, port=args.port, open_browser=not args.no_browser)
        return 0

    if args.command == "graph":
        if args.export:
            out = export_graph_html(config, db, Path(args.export).expanduser().resolve())
            _print_json({"exported_html": str(out)})
            return 0
        serve_ui(config, db, port=args.port, open_browser=not args.no_browser)
        return 0

    if args.command == "evolve":
        _print_json(run_evolution_once(config, db))
        return 0

    if args.command == "export":
        res = export_public_wiki(config, db, Path(args.out).expanduser().resolve())
        _print_json(res)
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
