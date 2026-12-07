# Algorithms & Research Foundations

This document details every retrieval algorithm, knowledge-compilation paper, and boundary decision used in `mnemos`.

---

## 1. Retrieval & Indexing Algorithms (`knowledge_agent`)

### 1.1 Chinese Tokenization + SQLite FTS5 BM25
- **Problem**: SQLite FTS5's built-in `unicode61` tokenizer splits on whitespace and punctuation. Because Chinese text lacks spaces between words, whole sentences are indexed as single tokens, causing severe recall failures.
- **Solution**: Pre-tokenize document titles, tags, and bodies with `jieba.cut_for_search()` at index time, joining tokens with spaces before inserting into the FTS5 virtual table. Queries undergo the identical preprocessing step and are ranked via SQLite's built-in BM25.

### 1.2 Optional Vector Search (`sqlite-vec`) & Reciprocal Rank Fusion (RRF)
- **Vector Backend**: `sqlite-vec` provides an embedded, zero-server $O(n)$ brute-force vector search suitable for personal knowledge bases (hundreds to tens of thousands of chunks).
- **Graceful Degradation**: Because `sqlite-vec` is pre-v1 (`alpha`) software, all vector calls are wrapped in exception/availability guards. If `sqlite-vec` or the local embedding model (e.g., `Qwen3-Embedding-0.6B` or `BGE-M3` via Ollama) is unavailable, `mnemos` transparently falls back to pure `jieba + FTS5`.
- **RRF Fusion**: When both lexical (BM25) and semantic (vector) rankings are available, scores are combined without needing cross-metric calibration:
  $$\text{Score}_{\text{RRF}}(d) = \sum_{r \in \{\text{BM25}, \text{Vec}\}} \frac{1}{k + \text{rank}_r(d)}, \quad k = 60$$

### 1.3 Incremental SHA-256 Scanning
`VaultScanner` walks allowlisted paths, computes content `sha256`, and compares against `DOC_INDEX.sha256`. Unchanged files are skipped; deleted files are pruned; chunk embeddings are cached by `text_sha256` in `EMBED_CACHE` to avoid redundant inference.

---

## 2. Knowledge Compilation & Evolution Papers (`feedback_agent`)

### 2.1 LLM-Wiki (`arXiv:2605.25480`)
- **Paper**: *Retrieval as Reasoning: Self-Evolving Agent-Native Retrieval via LLM-Wiki* (2026).
- **Core Idea**: Treat the LLM as an incremental compiler turning raw sources into interlinked Markdown wiki pages (`index.md`, `log.md`, bidirectional links) plus an **Error Book** that iteratively repairs dangling links and cross-page contradictions.
- **Boundary in `mnemos`**: The paper compiles static encyclopedia-like corpora for multi-hop QA, not noisy conversational logs. `mnemos` borrows the `compiled-wiki` + `index.md` / `log.md` + Error Book pattern while gating inputs with strict acceptance/verification signals.

### 2.2 WiCER (`arXiv:2605.07068`)
- **Paper**: *WiCER: Wiki-memory Compile, Evaluate, Refine Iterative Knowledge Compilation for LLM Wiki Systems* (2026).
- **Core Idea**: Inspired by Counterexample-Guided Abstraction Refinement (**CEGAR**), WiCER detects facts dropped during summarization ("the compilation gap") using source-derived diagnostic QA probes, feeding missed facts back as preservation constraints (recovering ~80% of lost quality in 1–2 iterations).
- **Boundary in `mnemos`**: Reported cost is ~50 minutes and \$1–2 per topic. Therefore, WiCER **must never run on the real-time feedback path**; it is strictly an optional, low-frequency batch audit.

### 2.3 A-MEM (`arXiv:2502.12110`, NeurIPS 2025)
- **Paper**: *A-MEM: Agentic Memory for LLM Agents* (`agiresearch/A-mem`).
- **Core Idea**: Zettelkasten-inspired **Note Construction**, **Dynamic Bidirectional Link Generation**, and **Memory Evolution** (new verified memories refine context/tags on related historical notes).
- **Boundary in `mnemos`**: A-MEM lacks built-in poisoning defenses, so `mnemos` enforces hard-signal gating and `draft` isolation before allowing cross-note evolution in low-frequency maintenance.

### 2.4 Zep / Graphiti (`arXiv:2501.13956`)
- **Paper**: *Zep: A Temporal Knowledge Graph Architecture for Agent Memory*.
- **Core Idea**: **Bitemporal Modeling** separating $T$ (when a fact is valid in reality: `valid_from`, `valid_until`) from $T'$ (when the system recorded it: `recorded_at`), enabling non-destructive updates via `supersedes` chains instead of overwriting history.
- **Boundary in `mnemos`**: `mnemos` adopts the bitemporal Frontmatter model (`recorded_at`, `valid_from`, `valid_until`, `supersedes`) directly on Markdown cards without requiring Neo4j or a heavyweight graph server.

---

## 3. Explicitly Excluded Components (Why Not Included in MVP)

| Component | Reason for Exclusion |
| :--- | :--- |
| **ReAPO** (`Nghi-Dao/ReAPO`) | RLVR sampling & advantage calculation framework built on `verl` for GPU model training—not a prompt/skill reflection tool. |
| **MemRSI** (`arXiv:2611.36706`) | Trains memory-policy models via SFT + SC-GRPO—not a lightweight deterministic gate for local Markdown skills. |
| **ReMe** (`agentscope-ai/ReMe`) | Overlaps heavily with `compiled-wiki` (violating DRY) and lacks native Antigravity integration; only reconsidered if empirical retrieval benchmarks prove a gap. |
