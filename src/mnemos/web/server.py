"""Local 127.0.0.1 HTTP server for the interactive knowledge graph workbench."""

from __future__ import annotations

import json
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from mnemos.config import MnemosConfig
from mnemos.evolution.harvest import harvest_negative_case
from mnemos.graph.query import build_graph
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import discard_draft
from mnemos.storage.vault import promote_draft_to_vault, scan_vault_and_drafts

TEMPLATE_PATH = Path(__file__).resolve().parent / "templates" / "graph_ui.html"


def make_handler(config: MnemosConfig, db: StateDB) -> type[BaseHTTPRequestHandler]:
    class GraphRequestHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, html: str) -> None:
            body = html.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _check_local_origin(self) -> bool:
            origin = self.headers.get("Origin")
            if not origin:
                return True
            parsed = urlparse(origin)
            return parsed.hostname in {"127.0.0.1", "localhost"}

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path in {"/", "/index.html"}:
                self._send_html(TEMPLATE_PATH.read_text(encoding="utf-8"))
                return

            if parsed.path == "/api/stats":
                self._send_json(db.stats())
                return

            if parsed.path == "/api/graph":
                qs = parse_qs(parsed.query)
                center = qs.get("center_id", [None])[0]
                depth = int(qs.get("depth", ["2"])[0])
                inc_sup = qs.get("include_superseded", ["1"])[0] in {"1", "true", "True"}
                inc_drf = qs.get("include_drafts", ["1"])[0] in {"1", "true", "True"}
                as_of = qs.get("as_of", [None])[0]
                payload = build_graph(
                    config,
                    db,
                    center_id=center,
                    depth=depth,
                    include_superseded=inc_sup,
                    include_drafts=inc_drf,
                    as_of=as_of,
                )
                self._send_json(payload.model_dump())
                return

            if parsed.path.startswith("/api/card/"):
                card_id = unquote(parsed.path[len("/api/card/") :])
                card = db.get_card(card_id)
                if not card:
                    self._send_json({"error": "Card not found"}, HTTPStatus.NOT_FOUND)
                    return
                from urllib.parse import quote

                data = card.model_dump()
                data["recalls"] = db.get_card_recalls(card_id)
                data["obsidian_uri"] = (
                    f"obsidian://open?vault={quote(config.vault_root.name)}&file={quote(card.rel_path)}"
                    if card.source_zone == "vault"
                    else None
                )
                self._send_json(data)
                return

            self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:  # noqa: N802
            if not self._check_local_origin():
                self._send_json({"error": "Forbidden Origin"}, HTTPStatus.FORBIDDEN)
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            try:
                body = json.loads(raw or "{}")
            except json.JSONDecodeError:
                self._send_json({"error": "Invalid JSON"}, HTTPStatus.BAD_REQUEST)
                return

            try:
                if self.path == "/api/action/rate":
                    cid = str(body["card_id"])
                    reward = float(body["reward"])
                    q_new = db.apply_reward(cid, reward, outcome="ui_rate", evidence="web_ui")
                    if reward < 0:
                        card = db.get_card(cid)
                        if card:
                            harvest_negative_case(config, card, evidence="ui_rate:-1")
                    self._send_json({"card_id": cid, "q_value": q_new})
                    return

                if self.path == "/api/action/keep":
                    cid = str(body["card_id"])
                    res = promote_draft_to_vault(config, db, cid, dry_run=False)
                    self._send_json(res)
                    return

                if self.path == "/api/action/discard":
                    cid = str(body["card_id"])
                    ok = discard_draft(config, cid)
                    scan_vault_and_drafts(config, db)
                    self._send_json({"discarded": ok, "card_id": cid})
                    return

                if self.path == "/api/action/scan":
                    res = scan_vault_and_drafts(config, db)
                    self._send_json(res)
                    return

                self._send_json({"error": "Unknown action"}, HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    return GraphRequestHandler


def create_server(
    config: MnemosConfig,
    db: StateDB,
    *,
    host: str | None = None,
    port: int | None = None,
) -> ThreadingHTTPServer:
    bind_host = host or config.graph.host or "127.0.0.1"
    if bind_host not in {"127.0.0.1", "localhost"}:
        raise ValueError("For security, mnemos UI only binds to 127.0.0.1 or localhost")
    bind_port = config.graph.port if port is None else port
    return ThreadingHTTPServer((bind_host, bind_port), make_handler(config, db))


def serve_ui(
    config: MnemosConfig,
    db: StateDB,
    *,
    host: str | None = None,
    port: int | None = None,
    open_browser: bool = True,
) -> None:
    server = create_server(config, db, host=host, port=port)
    actual_host, actual_port = server.server_address
    url = f"http://{actual_host}:{actual_port}"
    print(f"mnemos knowledge graph UI running at {url} (Ctrl+C to stop)")
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
