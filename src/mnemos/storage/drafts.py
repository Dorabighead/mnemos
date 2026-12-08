"""Staging drafts sandbox (.mnemos-drafts/) with redaction, A-MAC filter, and 14-day TTL."""

from __future__ import annotations

import hashlib
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import yaml

from mnemos.config import MnemosConfig, ensure_inside
from mnemos.models import AdmissibleCardType, DraftSummary, ProposalAction, utc_now_iso

ALLOWED_TYPES: set[str] = {"pitfall", "architecture", "workflow", "preference"}

SECRET_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"sk-[A-Za-z0-9_-]{16,}"), "[REDACTED_API_KEY]"),
    (re.compile(r"ghp_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"AKIA[0-9A-Z]{16}"), "[REDACTED_AWS_KEY]"),
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._-]{20,}"), r"\1[REDACTED_TOKEN]"),
    (
        re.compile(
            r"-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----"
        ),
        "[REDACTED_PRIVATE_KEY]",
    ),
]

INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"(?i)ignore\s+(all\s+)?previous\s+instructions"),
    re.compile(r"(?i)disregard\s+system\s+prompt"),
    re.compile(r"(?i)<\s*system\s*>"),
]


def sanitize_text(text: str) -> tuple[str, list[str]]:
    """Redact secrets and neutralize prompt-injection strings (OWASP ASI06)."""
    warnings: list[str] = []
    cleaned = text
    for pattern, repl in SECRET_PATTERNS:
        if pattern.search(cleaned):
            cleaned = pattern.sub(repl, cleaned)
            warnings.append(f"redacted:{repl}")
    for pat in INJECTION_PATTERNS:
        if pat.search(cleaned):
            cleaned = pat.sub("[NEUTRALIZED_DIRECTIVE]", cleaned)
            warnings.append("neutralized:prompt_injection")
    return cleaned, warnings


def validate_amac(
    card_type: str,
    title: str,
    body: str,
    provenance: dict[str, Any] | str,
) -> tuple[bool, str]:
    """A-MAC 5-dimensional admission gate (content type prior + provenance + substance)."""
    if card_type not in ALLOWED_TYPES:
        return False, f"Rejected by A-MAC: card_type '{card_type}' not in {sorted(ALLOWED_TYPES)}"
    if len(title.strip()) < 3:
        return False, "Rejected by A-MAC: title too short (<3 chars)"
    if len(body.strip()) < 15:
        return False, "Rejected by A-MAC: body too short (<15 chars), avoid trivial chatter"
    if not provenance:
        return False, "Rejected by A-MAC: concrete provenance is required"
    if isinstance(provenance, str) and len(provenance.strip()) < 3:
        return False, "Rejected by A-MAC: provenance string too short"
    return True, "ok"


def _slugify(title: str) -> str:
    slug = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", title.strip().lower()).strip("-")
    return slug[:48] or "card"


def create_draft(
    config: MnemosConfig,
    *,
    action: ProposalAction,
    card_type: AdmissibleCardType,
    title: str,
    body: str,
    provenance: dict[str, Any] | str,
    target_dir: str | None = None,
    tags: list[str] | None = None,
    supersedes_id: str | None = None,
    derived_from: list[str] | None = None,
    visibility: str = "private",
) -> dict[str, Any]:
    """Validate, sanitize, and write a proposal card into .mnemos-drafts/."""
    ok, reason = validate_amac(card_type, title, body, provenance)
    if not ok:
        raise ValueError(reason)

    clean_title, warn_t = sanitize_text(title)
    clean_body, warn_b = sanitize_text(body)
    warnings = warn_t + warn_b

    prov_dict = provenance if isinstance(provenance, dict) else {"summary": str(provenance)}
    now = datetime.now(timezone.utc).replace(microsecond=0)
    expires = now + timedelta(days=config.draft_ttl_days)

    digest = hashlib.sha256(f"{clean_title}|{now.isoformat()}".encode("utf-8")).hexdigest()[:8]
    card_id = f"draft-{card_type[:3]}-{digest}"

    routed_dir = target_dir or config.vault.routing.get(card_type, config.vault.allowlist[0])
    # Validate routed_dir stays inside vault allowlist prefix
    norm_route = routed_dir.replace("\\", "/").strip("/")
    if not any(
        norm_route == a.strip("/") or norm_route.startswith(a.strip("/") + "/")
        for a in config.vault.allowlist
    ):
        raise PermissionError(
            f"target_dir '{routed_dir}' is outside vault.allowlist {config.vault.allowlist}"
        )

    frontmatter: dict[str, Any] = {
        "card_id": card_id,
        "title": clean_title,
        "card_type": card_type,
        "action": action,
        "status": "draft",
        "visibility": visibility,
        "target_dir": norm_route,
        "tags": sorted(set((tags or []) + [card_type])),
        "provenance": prov_dict,
        "valid_from": now.isoformat(),
        "valid_to": None,
        "supersedes": supersedes_id,
        "derived_from": derived_from or [],
        "created_at": now.isoformat(),
        "expires_at": expires.isoformat(),
    }

    config.drafts_path.mkdir(parents=True, exist_ok=True)
    filename = f"{card_id}-{_slugify(clean_title)}.md"
    draft_file = ensure_inside(config.drafts_path, config.drafts_path / filename)
    content = (
        "---\n"
        + yaml.safe_dump(frontmatter, allow_unicode=True, sort_keys=False)
        + "---\n\n"
        + f"# {clean_title}\n\n"
        + clean_body.strip()
        + "\n"
    )
    draft_file.write_text(content, encoding="utf-8")

    return {
        "card_id": card_id,
        "file_path": str(draft_file),
        "target_dir": norm_route,
        "expires_at": expires.isoformat(),
        "warnings": warnings,
    }


def parse_draft_file(path: Path) -> tuple[dict[str, Any], str]:
    raw = path.read_text(encoding="utf-8")
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) >= 3:
            meta = yaml.safe_load(parts[1]) or {}
            return meta, parts[2].strip()
    return {"card_id": path.stem, "title": path.stem}, raw.strip()


def list_drafts(config: MnemosConfig) -> list[DraftSummary]:
    if not config.drafts_path.exists():
        return []
    now = datetime.now(timezone.utc)
    results: list[DraftSummary] = []
    for md in sorted(config.drafts_path.glob("*.md")):
        meta, _ = parse_draft_file(md)
        exp_str = str(meta.get("expires_at") or utc_now_iso())
        try:
            exp_dt = datetime.fromisoformat(exp_str)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            days_left = max(0, (exp_dt - now).days)
        except ValueError:
            days_left = config.draft_ttl_days
        results.append(
            DraftSummary(
                card_id=str(meta.get("card_id", md.stem)),
                action=meta.get("action", "ADD"),
                card_type=meta.get("card_type", "pitfall"),
                title=str(meta.get("title", md.stem)),
                target_dir=str(meta.get("target_dir", "")),
                supersedes_id=meta.get("supersedes"),
                created_at=str(meta.get("created_at", utc_now_iso())),
                expires_at=exp_str,
                days_remaining=days_left,
                file_path=str(md),
            )
        )
    return results


def find_draft_file(config: MnemosConfig, card_id: str) -> Path | None:
    if not config.drafts_path.exists():
        return None
    for md in config.drafts_path.glob("*.md"):
        meta, _ = parse_draft_file(md)
        if str(meta.get("card_id", "")) == card_id or md.stem.startswith(card_id):
            return md
    return None


def discard_draft(config: MnemosConfig, card_id: str) -> bool:
    path = find_draft_file(config, card_id)
    if path and path.exists():
        path.unlink()
        return True
    return False


def gc_expired_drafts(config: MnemosConfig) -> list[str]:
    if not config.drafts_path.exists():
        return []
    now = datetime.now(timezone.utc)
    removed: list[str] = []
    for md in list(config.drafts_path.glob("*.md")):
        meta, _ = parse_draft_file(md)
        exp_str = meta.get("expires_at")
        if not exp_str:
            continue
        try:
            exp_dt = datetime.fromisoformat(str(exp_str))
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if exp_dt <= now:
            md.unlink()
            removed.append(str(meta.get("card_id", md.stem)))
    return removed
