"""Optional local Ollama embedding client with graceful fallback to pure FTS5."""

from __future__ import annotations

import json
import math
import urllib.error
import urllib.request

from mnemos.config import EmbeddingConfig
from mnemos.models import GraphEdge, utc_now_iso


class OllamaEmbeddingClient:
    def __init__(self, cfg: EmbeddingConfig) -> None:
        self.cfg = cfg

    def is_available(self) -> bool:
        if self.cfg.provider != "ollama":
            return False
        url = f"{self.cfg.base_url.rstrip('/')}/api/tags"
        req = urllib.request.Request(url, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=self.cfg.timeout_sec) as resp:
                return resp.status == 200
        except Exception:
            return False

    def embed(self, text: str) -> list[float] | None:
        if self.cfg.provider != "ollama":
            return None
        url = f"{self.cfg.base_url.rstrip('/')}/api/embeddings"
        payload = json.dumps({"model": self.cfg.model, "prompt": text[:4000]}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=max(self.cfg.timeout_sec, 5.0)) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                vec = data.get("embedding")
                if isinstance(vec, list) and vec:
                    return [float(x) for x in vec]
        except Exception:
            return None
        return None


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


def compute_semantic_edges(
    embeddings: dict[str, list[float]],
    *,
    threshold: float = 0.78,
    max_per_node: int = 3,
) -> list[GraphEdge]:
    """Compute top-k cosine similarity semantic edges above threshold."""
    ids = list(embeddings.keys())
    now = utc_now_iso()
    edges: list[GraphEdge] = []
    seen_pairs: set[tuple[str, str]] = set()
    for i, src in enumerate(ids):
        scored: list[tuple[float, str]] = []
        v_src = embeddings[src]
        for j, dst in enumerate(ids):
            if i == j:
                continue
            sim = cosine_similarity(v_src, embeddings[dst])
            if sim >= threshold:
                scored.append((sim, dst))
        scored.sort(reverse=True)
        for sim, dst in scored[:max_per_node]:
            pair = (min(src, dst), max(src, dst))
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)
            edges.append(
                GraphEdge(
                    source=src,
                    target=dst,
                    edge_type="semantic",
                    weight=round(sim, 3),
                    label=f"sim {sim:.2f}",
                    created_at=now,
                )
            )
    return edges
