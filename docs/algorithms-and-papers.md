# Algorithms & Research Foundations

This document details every retrieval algorithm, academic paper, industry standard, and exclusion rationale behind `mnemos`.

---

## 1. Retrieval & Indexing Algorithms (`knowledge_agent`)

### 1.1 Okapi BM25 + Jieba CJK Pre-Tokenization over SQLite FTS5
- **Reference**: Stephen Robertson & Hugo Zaragoza, *"The Probabilistic Relevance Framework: BM25 and Beyond"*, Foundations and Trends in Information Retrieval (2009).
- **Problem**: SQLite FTS5's built-in `unicode61` tokenizer segments text on Unicode whitespace and punctuation. Because Chinese has no word-separating spaces, entire sentences collapse into single tokens, causing zero-hit searches on real CJK notes.
- **Implementation**:
  1. At index time, apply `jieba.cut_for_search()` to `title`, `tags`, and `body`, joining tokens with spaces before writing into standalone virtual table `doc_fts(doc_path UNINDEXED, title_tokens, tags_tokens, body_tokens, tokenize='unicode61')`.
  2. At query time, tokenize the query identically and rank using SQLite's built-in weighted BM25: `bm25(doc_fts, 0.0, 5.0, 3.0, 1.0)` (weighting titles 5×, tags 3×, body 1×).

### 1.2 Reciprocal Rank Fusion (RRF) & Optional `sqlite-vec`
- **Reference**: Gordon V. Cormack, Charles L. A. Clarke, and Stefan Büttcher, *"Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods"*, **ACM SIGIR 2009**.
- **Formula**: Combines heterogeneous rankings purely by ordinal rank—requiring no score normalization across BM25 and cosine distance:
  $$\text{Score}_{\text{RRF}}(d) = \sum_{r \in \{\text{BM25}, \text{Vec}\}} \frac{1}{k + \text{rank}_r(d)}, \quad k = 60$$
- **Vector Backend & Safety Guard**: Optional semantic search uses [`sqlite-vec`](https://github.com/asg017/sqlite-vec) (brute-force $O(n)$, well-suited under 100k vectors) with local embeddings (`Qwen3-Embedding-0.6B` or `BGE-M3` via Ollama). Because `sqlite-vec` is pre-v1 (`alpha`), all vector calls are isolated in `try/except` guards that fall back transparently to `jieba + FTS5`.

### 1.3 Incremental Content-Addressed Scanning (SHA-256)
`VaultScanner` hashes each allowlisted Markdown file (`sha256`) and compares it against `doc_index.sha256`. Unchanged files incur zero re-parsing; embeddings are deduplicated in `embed_cache(text_sha256, model)`.

---

## 2. Knowledge Compilation & Evolution Papers (`feedback_agent`)

### 2.1 A-MEM — Agentic Memory via Zettelkasten Linking & Evolution
- **Citation**: Wujiang Xu et al. (Rutgers University), *"A-MEM: Agentic Memory for LLM Agents"*, **NeurIPS 2025**, [arXiv:2502.12110](https://arxiv.org/abs/2502.12110), Code: [agiresearch/A-mem](https://github.com/agiresearch/A-mem).
- **Adopted Mechanism**: Atomic note cards with structured tags/descriptions, dynamic bidirectional `[[wikilinks]]` to related historical notes, and cross-note evolution during maintenance.
- **Engineering Boundary**: A-MEM lacks built-in poisoning defenses; `mnemos` enforces `Sanitizer` + `SignalGate` + `draft` isolation before allowing any card into active recall or linking.

### 2.2 Zep / Graphiti — Bitemporal Knowledge Tracking
- **Citation**: Preston Rasmussen et al. (Zep AI), *"Zep: A Temporal Knowledge Graph Architecture for Agent Memory"*, [arXiv:2501.13956](https://arxiv.org/abs/2501.13956), Code: [getzep/graphiti](https://github.com/getzep/graphiti).
- **Adopted Mechanism**: Dual-axis **bitemporal tracking** separating event validity time $T$ (`valid_from`, `valid_until`) from system ingestion time $T'$ (`recorded_at`), combined with non-destructive `supersedes` chains instead of overwriting history.
- **Engineering Boundary**: `mnemos` adopts the bitemporal data model directly in Markdown YAML frontmatter + SQLite metadata without requiring Neo4j or a graph server.

### 2.3 LLM-Wiki — Incremental Markdown Compilation & Error Book
- **Citation**: Haoliang Ming et al., *"Retrieval as Reasoning: Self-Evolving Agent-Native Retrieval via LLM-Wiki"*, [arXiv:2605.25480](https://arxiv.org/abs/2605.25480) (May 2026); building on Andrej Karpathy's *LLM Wiki* pattern.
- **Adopted Mechanism**: Compiling verified learnings into interlinked Markdown cards accompanied by `index.md` (catalog), `log.md` (append-only audit trail), and an **Error Book** for repairing broken links or contradictions.
- **Engineering Boundary**: Original paper targets static corpora rather than live noisy chats; `mnemos` restricts compilation strictly to accepted/verified outputs.

### 2.4 WiCER — CEGAR-Inspired Compile–Evaluate–Refine
- **Citation**: Juan M. Huerta, *"WiCER: Wiki-memory Compile, Evaluate, Refine Iterative Knowledge Compilation for LLM Wiki Systems"*, [arXiv:2605.07068](https://arxiv.org/abs/2605.07068) (May 2026).
- **Adopted Mechanism**: Diagnostic QA probes detect facts dropped during summarization ("compilation gap") and feed missed constraints back into recompilation (~80% quality recovery in 1–2 iterations).
- **Engineering Boundary**: Reported cost is ~50 minutes and \$1–2 per topic. In `mnemos`, WiCER is strictly prohibited on the real-time path and reserved for opt-in, low-frequency offline batch audits.

---

## 3. Explicitly Evaluated & Excluded Components (MVP)

| Component | Source | Why Excluded from `mnemos` MVP |
| :--- | :--- | :--- |
| **ReAPO** | [Nghi-Dao/ReAPO](https://github.com/Nghi-Dao/ReAPO) | RLVR retry-aware sampling & advantage computation built on `verl` for GPU model training—not a local prompt/skill optimizer. |
| **MemRSI** | `arXiv:2611.36706` | Trains memory-policy models via SFT + SC-GRPO—not a deterministic local gate for Markdown knowledge cards. |
| **ReMe** | [agentscope-ai/ReMe](https://github.com/agentscope-ai/ReMe) | Functional overlap with `compiled-wiki` (violates DRY) and lacks official Antigravity integration; reconsidered only if empirical recall benchmarks justify it. |
| **AgentScope 2.0 / Ray** | [agentscope-ai/agentscope](https://github.com/agentscope-ai/agentscope) | Full multi-agent orchestration framework; unnecessary overhead for a lightweight, local-first MCP hub serving existing IDEs. |

---

## 4. BibTeX References

```bibtex
@inproceedings{cormack2009rrf,
  title     = {Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods},
  author    = {Cormack, Gordon V. and Clarke, Charles L. A. and B{\"u}ttcher, Stefan},
  booktitle = {Proceedings of the 32nd International ACM SIGIR Conference},
  year      = {2009}
}

@inproceedings{xu2025amem,
  title     = {A-MEM: Agentic Memory for LLM Agents},
  author    = {Xu, Wujiang and others},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  year      = {2025},
  eprint    = {2502.12110},
  archivePrefix = {arXiv}
}

@article{rasmussen2025zep,
  title     = {Zep: A Temporal Knowledge Graph Architecture for Agent Memory},
  author    = {Rasmussen, Preston and others},
  year      = {2025},
  eprint    = {2501.13956},
  archivePrefix = {arXiv}
}

@article{ming2026llmwiki,
  title     = {Retrieval as Reasoning: Self-Evolving Agent-Native Retrieval via LLM-Wiki},
  author    = {Ming, Haoliang and others},
  year      = {2026},
  eprint    = {2605.25480},
  archivePrefix = {arXiv}
}

@article{huerta2026wicer,
  title     = {WiCER: Wiki-memory Compile, Evaluate, Refine Iterative Knowledge Compilation for LLM Wiki Systems},
  author    = {Huerta, Juan M.},
  year      = {2026},
  eprint    = {2605.07068},
  archivePrefix = {arXiv}
}
```
