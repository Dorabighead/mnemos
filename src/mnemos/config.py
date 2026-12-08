"""Configuration loading and path sandbox validation."""

from __future__ import annotations

import os
from pathlib import Path

import yaml
from pydantic import BaseModel, Field

CLOUD_SYNC_MARKERS = (
    "onedrive",
    "icloud",
    "dropbox",
    "google drive",
    "googledrive",
    "nutstore",
    "坚果云",
    "baidunetdisk",
    "百度网盘",
)


class VaultConfig(BaseModel):
    root: str
    allowlist: list[str] = Field(default_factory=lambda: ["01-Projects", "02-Notes"])
    auto_moc_file: str = "_INDEX.md"
    routing: dict[str, str] = Field(
        default_factory=lambda: {
            "pitfall": "02-Notes/Troubleshooting",
            "architecture": "01-Projects/Architecture",
            "workflow": "02-Notes/Workflows",
            "preference": "02-Notes/Preferences",
        }
    )


class EmbeddingConfig(BaseModel):
    provider: str = "ollama"
    base_url: str = "http://127.0.0.1:11434"
    model: str = "qwen3-embedding:0.6b"
    timeout_sec: float = 2.0


class GraphConfig(BaseModel):
    host: str = "127.0.0.1"
    port: int = 8765
    semantic_threshold: float = 0.78
    max_semantic_edges_per_node: int = 3
    max_nodes: int = 2000


class EvolutionConfig(BaseModel):
    executor: str = "api"  # api | cli_agent
    base_url: str = "https://api.deepseek.com/v1"
    model: str = "deepseek-chat"
    api_key_env: str = "MNEMOS_LLM_API_KEY"
    evaluator: str = "builtin"  # builtin | agentscope


class MnemosConfig(BaseModel):
    vault: VaultConfig
    drafts_dir: str
    draft_ttl_days: int = 14
    state_dir: str
    embedding: EmbeddingConfig = Field(default_factory=EmbeddingConfig)
    graph: GraphConfig = Field(default_factory=GraphConfig)
    evolution_service: EvolutionConfig = Field(default_factory=EvolutionConfig)

    @property
    def vault_root(self) -> Path:
        return Path(self.vault.root).expanduser().resolve()

    @property
    def drafts_path(self) -> Path:
        return Path(self.drafts_dir).expanduser().resolve()

    @property
    def state_path(self) -> Path:
        return Path(self.state_dir).expanduser().resolve()

    @property
    def db_path(self) -> Path:
        return self.state_path / "state.db"

    @property
    def write_lock_path(self) -> Path:
        return self.state_path / "write.lock"

    @property
    def git_lock_path(self) -> Path:
        return self.state_path / "git.lock"

    @property
    def benchmarks_path(self) -> Path:
        return self.state_path / "benchmarks" / "cases.jsonl"

    def ensure_local_state_dir(self) -> None:
        if is_cloud_sync_path(self.state_path):
            raise ValueError(
                f"state_dir '{self.state_path}' appears to be inside a cloud-sync folder. "
                "SQLite WAL must reside on a pure local disk to avoid lock corruption."
            )
        self.state_path.mkdir(parents=True, exist_ok=True)
        self.drafts_path.mkdir(parents=True, exist_ok=True)


def is_cloud_sync_path(path: Path | str) -> bool:
    lowered = str(path).lower()
    return any(marker in lowered for marker in CLOUD_SYNC_MARKERS)


def ensure_inside(base: Path, target: Path) -> Path:
    resolved_base = base.expanduser().resolve()
    resolved_target = target.expanduser().resolve()
    try:
        resolved_target.relative_to(resolved_base)
    except ValueError as exc:
        raise PermissionError(
            f"Sandbox violation: '{resolved_target}' escapes '{resolved_base}'"
        ) from exc
    return resolved_target


def resolve_config_path(explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    env_path = os.environ.get("MNEMOS_CONFIG")
    if env_path:
        return Path(env_path).expanduser().resolve()
    return (Path.cwd() / "config.yaml").resolve()


def load_config(path: str | Path | None = None) -> MnemosConfig:
    cfg_path = resolve_config_path(str(path) if path else None)
    if not cfg_path.exists():
        raise FileNotFoundError(
            f"Config file not found at '{cfg_path}'. Copy config.example.yaml to config.yaml first."
        )
    raw = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    return MnemosConfig.model_validate(raw)
