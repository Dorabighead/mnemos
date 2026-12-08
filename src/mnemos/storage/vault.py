"""Vault SSOT scanner, Auto-MOC generator, routed promotion, and filelock Git commits."""

from __future__ import annotations

import hashlib
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml
from filelock import FileLock

from mnemos.config import MnemosConfig, ensure_inside
from mnemos.models import Card, GraphEdge, utc_now_iso
from mnemos.retrieval.tokenizer import tokenize
from mnemos.storage.db import StateDB
from mnemos.storage.drafts import find_draft_file, parse_draft_file

WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]")
INLINE_TAG_RE = re.compile(r"(?<!\w)#([\w\u4e00-\u9fff/-]+)")


def parse_markdown_note(path: Path) -> tuple[dict[str, Any], str]:
    raw = path.read_text(encoding="utf-8")
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) >= 3:
            try:
                meta = yaml.safe_load(parts[1]) or {}
            except yaml.YAMLError:
                meta = {}
            if not isinstance(meta, dict):
                meta = {}
            return meta, parts[2].strip()
    return {}, raw.strip()


def _extract_title(meta: dict[str, Any], body: str, fallback: str) -> str:
    if meta.get("title"):
        return str(meta["title"]).strip()
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            return stripped[2:].strip()
    return fallback


def _stable_card_id(meta: dict[str, Any], rel_path: str) -> str:
    if meta.get("card_id"):
        return str(meta["card_id"]).strip()
    digest = hashlib.sha256(rel_path.encode("utf-8")).hexdigest()[:10]
    return f"card-{digest}"


def _file_mtime_iso(path: Path) -> str:
    ts = path.stat().st_mtime
    return datetime.fromtimestamp(ts, tz=timezone.utc).replace(microsecond=0).isoformat()


def _norm_tags(meta: dict[str, Any], body: str) -> list[str]:
    raw_tags = meta.get("tags") or []
    if isinstance(raw_tags, str):
        raw_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    tags = [str(t).lstrip("#").strip() for t in raw_tags if str(t).strip()]
    for m in INLINE_TAG_RE.findall(body):
        if m not in tags:
            tags.append(m)
    return sorted(set(tags))


def scan_vault_and_drafts(config: MnemosConfig, db: StateDB) -> dict[str, Any]:
    """Scan allowlisted vault dirs + .mnemos-drafts/, extract graph edges, update SQLite & Auto-MOC."""
    vault_root = config.vault_root
    auto_moc_rel = config.vault.auto_moc_file.replace("\\", "/")

    cards: list[Card] = []
    # Lookup maps for resolving [[wikilinks]] -> card_id
    by_stem: dict[str, str] = {}
    by_title: dict[str, str] = {}
    by_rel_no_ext: dict[str, str] = {}
    by_id: set[str] = set()

    # 1. Scan allowlist directories in vault (read-only I/O outside SQLite transaction)
    for rel_dir in config.vault.allowlist:
        target_dir = ensure_inside(vault_root, vault_root / rel_dir)
        if not target_dir.exists():
            continue
        for md in sorted(target_dir.rglob("*.md")):
            rel_path = md.relative_to(vault_root).as_posix()
            if rel_path == auto_moc_rel:
                continue
            meta, body = parse_markdown_note(md)
            content_hash = hashlib.sha256(md.read_bytes()).hexdigest()
            card_id = _stable_card_id(meta, rel_path)
            title = _extract_title(meta, body, md.stem)
            card_type = str(meta.get("card_type", "note")).lower()
            if card_type not in {"pitfall", "architecture", "workflow", "preference", "note"}:
                card_type = "note"
            valid_to = str(meta["valid_to"]) if meta.get("valid_to") else None
            status = "superseded" if valid_to else str(meta.get("status", "active"))
            visibility = "public" if str(meta.get("visibility", "private")).lower() == "public" else "private"
            created_at = str(meta.get("created_at") or meta.get("date") or _file_mtime_iso(md))
            valid_from = str(meta.get("valid_from") or created_at)
            updated_at = str(meta.get("updated_at") or _file_mtime_iso(md))
            supersedes_id = str(meta["supersedes"]) if meta.get("supersedes") else None
            derived_raw = meta.get("derived_from") or []
            if isinstance(derived_raw, str):
                derived_raw = [derived_raw]
            provenance = meta.get("provenance") or {}
            if not isinstance(provenance, dict):
                provenance = {"summary": str(provenance)}

            card = Card(
                card_id=card_id,
                title=title,
                card_type=card_type,  # type: ignore[arg-type]
                status=status,
                visibility=visibility,  # type: ignore[arg-type]
                file_path=str(md),
                rel_path=rel_path,
                content_hash=content_hash,
                body=body,
                tags=_norm_tags(meta, body),
                provenance=provenance,
                valid_from=valid_from,
                valid_to=valid_to,
                supersedes_id=supersedes_id,
                derived_from=[str(x) for x in derived_raw if x],
                created_at=created_at,
                updated_at=updated_at,
                source_zone="vault",
            )
            cards.append(card)
            by_id.add(card_id)
            by_stem[md.stem.lower()] = card_id
            by_title[title.lower()] = card_id
            by_rel_no_ext[rel_path[:-3].lower()] = card_id

    # 2. Scan .mnemos-drafts/
    draft_cards: list[Card] = []
    if config.drafts_path.exists():
        for md in sorted(config.drafts_path.glob("*.md")):
            meta, body = parse_draft_file(md)
            content_hash = hashlib.sha256(md.read_bytes()).hexdigest()
            card_id = str(meta.get("card_id", md.stem))
            title = _extract_title(meta, body, md.stem)
            card_type = str(meta.get("card_type", "pitfall")).lower()
            if card_type not in {"pitfall", "architecture", "workflow", "preference", "note"}:
                card_type = "pitfall"
            created_at = str(meta.get("created_at") or _file_mtime_iso(md))
            derived_raw = meta.get("derived_from") or []
            if isinstance(derived_raw, str):
                derived_raw = [derived_raw]
            prov = meta.get("provenance") or {}
            if not isinstance(prov, dict):
                prov = {"summary": str(prov)}
            dcard = Card(
                card_id=card_id,
                title=title,
                card_type=card_type,  # type: ignore[arg-type]
                status="draft",
                visibility="private",
                file_path=str(md),
                rel_path=f".mnemos-drafts/{md.name}",
                content_hash=content_hash,
                body=body,
                tags=_norm_tags(meta, body),
                provenance=prov,
                valid_from=created_at,
                valid_to=None,
                supersedes_id=str(meta["supersedes"]) if meta.get("supersedes") else None,
                derived_from=[str(x) for x in derived_raw if x],
                created_at=created_at,
                updated_at=_file_mtime_iso(md),
                source_zone="draft",
            )
            draft_cards.append(dcard)
            by_id.add(card_id)
            by_stem[md.stem.lower()] = card_id
            by_title[title.lower()] = card_id

    all_cards = cards + draft_cards

    # 3. Tokenize & extract graph edges OUTSIDE SQLite transaction
    def _resolve_target(ref: str) -> str | None:
        cleaned = ref.strip()
        if cleaned in by_id:
            return cleaned
        low = cleaned.lower()
        if low.endswith(".md"):
            low = low[:-3]
        return by_rel_no_ext.get(low) or by_stem.get(low) or by_title.get(low)

    vault_tokens: list[tuple[Card, str, str, str]] = []
    draft_tokens: list[tuple[Card, str, str, str]] = []
    edges: list[GraphEdge] = []

    for c in all_cards:
        t_tok = tokenize(c.title)
        tag_tok = tokenize(" ".join(c.tags))
        b_tok = tokenize(c.body)
        if c.source_zone == "vault":
            vault_tokens.append((c, t_tok, tag_tok, b_tok))
        else:
            draft_tokens.append((c, t_tok, tag_tok, b_tok))

        # wikilink edges
        for raw_link in WIKILINK_RE.findall(c.body):
            dst = _resolve_target(raw_link)
            if dst and dst != c.card_id:
                edges.append(
                    GraphEdge(
                        source=c.card_id,
                        target=dst,
                        edge_type="wikilink",
                        weight=1.0,
                        label="links",
                        created_at=c.created_at,
                    )
                )

        # supersedes edge (Zep bi-temporal evolution)
        if c.supersedes_id:
            dst = _resolve_target(c.supersedes_id) or (
                c.supersedes_id if c.supersedes_id in by_id else None
            )
            if dst and dst != c.card_id:
                edges.append(
                    GraphEdge(
                        source=c.card_id,
                        target=dst,
                        edge_type="supersedes",
                        weight=1.5,
                        label="supersedes",
                        created_at=c.created_at,
                    )
                )

        # derived_from edges (MemRSI provenance)
        for src_ref in c.derived_from:
            dst = _resolve_target(src_ref)
            if dst and dst != c.card_id:
                edges.append(
                    GraphEdge(
                        source=c.card_id,
                        target=dst,
                        edge_type="derived_from",
                        weight=1.2,
                        label="derived_from",
                        created_at=c.created_at,
                    )
                )

    # 4. Fast batch write inside WAL + BEGIN IMMEDIATE + FileLock
    v_res = db.upsert_cards_batch(vault_tokens, edges, purge_missing_zone="vault")
    d_res = db.upsert_cards_batch(draft_tokens, [], purge_missing_zone="draft")
    db.checkpoint_wal()

    # 5. Refresh Auto-MOC _INDEX.md
    moc_path = generate_auto_moc(config, db)
    return {
        "vault_upserted": v_res["upserted"],
        "vault_removed": v_res["removed"],
        "drafts_indexed": d_res["upserted"],
        "edges_indexed": v_res["edges"],
        "auto_moc": str(moc_path),
    }


def generate_auto_moc(config: MnemosConfig, db: StateDB) -> Path:
    """Generate multi-dimensional Auto-MOC (_INDEX.md) inside vault root."""
    moc_path = ensure_inside(config.vault_root, config.vault_root / config.vault.auto_moc_file)
    cards = db.list_cards(source_zone="vault", include_superseded=False)
    grouped: dict[str, list[Card]] = {}
    for c in cards:
        grouped.setdefault(c.card_type, []).append(c)

    lines = [
        "---",
        "title: mnemos Auto-MOC Index",
        f"updated_at: {utc_now_iso()}",
        "generated_by: mnemos",
        "---",
        "",
        "# 🧠 Knowledge Base Index (Auto-MOC)",
        "",
        f"> Total active vault cards: **{len(cards)}** · Auto-generated by `mnemos scan`.",
        "",
    ]
    order = ["pitfall", "architecture", "workflow", "preference", "note"]
    for ctype in order:
        items = grouped.get(ctype, [])
        if not items:
            continue
        items.sort(key=lambda x: (-x.q_value, x.title.lower()))
        lines.append(f"## {ctype.capitalize()} ({len(items)})")
        lines.append("")
        for c in items:
            rel_no_ext = c.rel_path[:-3] if c.rel_path.endswith(".md") else c.rel_path
            tag_str = " ".join(f"`#{t}`" for t in c.tags[:4])
            lines.append(
                f"- [[{rel_no_ext}|{c.title}]] (`{c.card_id}`, Q={c.q_value:+.2f}) {tag_str}".rstrip()
            )
        lines.append("")

    moc_path.write_text("\n".join(lines), encoding="utf-8")
    return moc_path


def _is_git_repo(root: Path) -> bool:
    return (root / ".git").exists()


def _git_commit_paths(config: MnemosConfig, paths: list[Path], message: str) -> str | None:
    if not _is_git_repo(config.vault_root):
        return None
    lock = FileLock(str(config.git_lock_path), timeout=15)
    with lock:
        rel_args = [str(p.relative_to(config.vault_root)) for p in paths]
        subprocess.run(
            ["git", "-C", str(config.vault_root), "add", "--", *rel_args],
            check=True,
            capture_output=True,
            text=True,
        )
        res = subprocess.run(
            ["git", "-C", str(config.vault_root), "commit", "-m", message],
            check=False,
            capture_output=True,
            text=True,
        )
        if res.returncode == 0:
            sha = subprocess.run(
                ["git", "-C", str(config.vault_root), "rev-parse", "--short", "HEAD"],
                check=False,
                capture_output=True,
                text=True,
            ).stdout.strip()
            return sha or "committed"
        return None


def _mark_card_superseded_in_file(card_file: Path, superseded_by: str) -> None:
    meta, body = parse_markdown_note(card_file)
    meta["status"] = "superseded"
    meta["valid_to"] = utc_now_iso()
    meta["superseded_by"] = superseded_by
    content = (
        "---\n"
        + yaml.safe_dump(meta, allow_unicode=True, sort_keys=False)
        + "---\n\n"
        + body.strip()
        + "\n"
    )
    card_file.write_text(content, encoding="utf-8")


def promote_draft_to_vault(
    config: MnemosConfig,
    db: StateDB,
    card_id: str,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Promote a staged draft into the user's vault allowlist route with Git SSOT commit."""
    draft_path = find_draft_file(config, card_id)
    if not draft_path:
        raise FileNotFoundError(f"Draft not found: {card_id}")

    meta, body = parse_draft_file(draft_path)
    title = str(meta.get("title", draft_path.stem))
    card_type = str(meta.get("card_type", "pitfall"))
    target_dir_rel = str(
        meta.get("target_dir") or config.vault.routing.get(card_type, config.vault.allowlist[0])
    )
    norm_route = target_dir_rel.replace("\\", "/").strip("/")
    if not any(
        norm_route == a.strip("/") or norm_route.startswith(a.strip("/") + "/")
        for a in config.vault.allowlist
    ):
        raise PermissionError(f"Target route '{norm_route}' is outside allowlist")

    target_dir = ensure_inside(config.vault_root, config.vault_root / norm_route)
    slug = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", title.strip().lower()).strip("-")[:48] or "card"
    promoted_id = card_id.replace("draft-", "card-", 1)
    dest_file = ensure_inside(config.vault_root, target_dir / f"{slug}.md")
    if dest_file.exists():
        dest_file = ensure_inside(config.vault_root, target_dir / f"{slug}-{promoted_id[-6:]}.md")

    now = utc_now_iso()
    new_meta: dict[str, Any] = {
        "card_id": promoted_id,
        "title": title,
        "card_type": card_type,
        "status": "active",
        "visibility": meta.get("visibility", "private"),
        "tags": meta.get("tags", [card_type]),
        "provenance": meta.get("provenance", {}),
        "valid_from": now,
        "valid_to": None,
        "created_at": meta.get("created_at", now),
        "updated_at": now,
    }
    supersedes_id = meta.get("supersedes")
    if supersedes_id:
        new_meta["supersedes"] = supersedes_id
    if meta.get("derived_from"):
        new_meta["derived_from"] = meta["derived_from"]

    rendered = (
        "---\n"
        + yaml.safe_dump(new_meta, allow_unicode=True, sort_keys=False)
        + "---\n\n"
        + body.strip()
        + "\n"
    )

    if dry_run:
        return {
            "dry_run": True,
            "draft_id": card_id,
            "promoted_id": promoted_id,
            "dest_path": str(dest_file),
            "preview": rendered,
        }

    # Strict write ordering: Vault file -> Git commit -> Remove draft -> Update SQLite index
    target_dir.mkdir(parents=True, exist_ok=True)
    dest_file.write_text(rendered, encoding="utf-8")
    touched_files = [dest_file]

    if supersedes_id:
        old_card = db.get_card(str(supersedes_id))
        if old_card and old_card.source_zone == "vault":
            old_path = Path(old_card.file_path)
            if old_path.exists():
                _mark_card_superseded_in_file(old_path, promoted_id)
                touched_files.append(old_path)

    commit_sha = _git_commit_paths(
        config,
        touched_files,
        f"mnemos: promote {promoted_id} ({title})",
    )
    draft_path.unlink(missing_ok=True)
    scan_stats = scan_vault_and_drafts(config, db)

    return {
        "dry_run": False,
        "draft_id": card_id,
        "promoted_id": promoted_id,
        "dest_path": str(dest_file),
        "git_commit": commit_sha,
        "scan": scan_stats,
    }
