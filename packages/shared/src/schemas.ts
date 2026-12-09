import { z } from "zod";
import {
  ADMISSIBLE_CARD_TYPES,
  AI_SEMANTIC_EDGE_TYPES,
  CARD_TYPES,
  EDGE_TYPES,
} from "./constants.js";

export const CardTypeSchema = z.enum(CARD_TYPES);
export const AdmissibleCardTypeSchema = z.enum(ADMISSIBLE_CARD_TYPES);
export const EdgeTypeSchema = z.enum(EDGE_TYPES);
export const AISemanticEdgeTypeSchema = z.enum(AI_SEMANTIC_EDGE_TYPES);
export const VisibilitySchema = z.enum(["private", "public"]);
export const SourceZoneSchema = z.enum(["vault", "draft"]);
export const ProposalActionSchema = z.enum(["NOOP", "UPDATE", "SUPERSEDE", "ADD"]);

export const CardSchema = z.object({
  cardId: z.string(),
  title: z.string(),
  cardType: CardTypeSchema.default("note"),
  status: z.string().default("active"),
  visibility: VisibilitySchema.default("private"),
  filePath: z.string(),
  relPath: z.string(),
  contentHash: z.string(),
  body: z.string(),
  tags: z.array(z.string()).default([]),
  provenance: z.record(z.unknown()).default({}),
  qValue: z.number().default(0),
  recallCount: z.number().int().default(0),
  validFrom: z.string(),
  validTo: z.string().nullable().default(null),
  supersedesId: z.string().nullable().default(null),
  derivedFrom: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  sourceZone: SourceZoneSchema.default("vault"),
});

export const SemanticEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  edgeType: EdgeTypeSchema,
  weight: z.number().default(1.0),
  confidence: z.number().min(0).max(1).default(1.0),
  label: z.string().default(""),
  reason: z.string().default(""),
  aiGenerated: z.boolean().default(false),
  feedbackScore: z.number().default(0),
  createdAt: z.string().default(""),
});

export const GraphNodeSchema = z.object({
  id: z.string(),
  title: z.string(),
  cardType: CardTypeSchema,
  status: z.string(),
  sourceZone: SourceZoneSchema,
  visibility: VisibilitySchema,
  relPath: z.string(),
  qValue: z.number(),
  recallCount: z.number().int(),
  inDegree: z.number().int(),
  outDegree: z.number().int(),
  tags: z.array(z.string()),
  validFrom: z.string(),
  validTo: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  obsidianUri: z.string().nullable(),
});

export const GraphPayloadSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  edges: z.array(SemanticEdgeSchema),
  stats: z.object({
    nodeCount: z.number().int(),
    edgeCount: z.number().int(),
    byType: z.record(z.number().int()),
    byEdgeType: z.record(z.number().int()),
    draftCount: z.number().int(),
    supersededCount: z.number().int(),
    aiEdgeCount: z.number().int(),
  }),
  timeline: z.array(z.string()),
  vaultName: z.string(),
});

export const SearchHitSchema = z.object({
  cardId: z.string(),
  title: z.string(),
  cardType: CardTypeSchema,
  relPath: z.string(),
  snippet: z.string(),
  bm25Score: z.number(),
  vecScore: z.number().default(0),
  qValue: z.number(),
  finalScore: z.number(),
  tags: z.array(z.string()),
  status: z.string(),
});

export const AIWeaveRelationSchema = z.object({
  targetId: z.string(),
  edgeType: AISemanticEdgeTypeSchema,
  confidence: z.number().min(0).max(1),
  reason: z.string().min(4),
});

export const AIWeaveOutputSchema = z.object({
  relations: z.array(AIWeaveRelationSchema),
});

export const DEFAULT_ROLE_PATHS = [
  "source",
  "role",
  "message.role",
  "payload.role",
  "type",
  "author",
] as const;

export const DEFAULT_USER_ROLES = [
  "user",
  "human",
  "USER_EXPLICIT",
  "USER_INPUT",
] as const;

export const DEFAULT_ASSISTANT_ROLES = [
  "assistant",
  "model",
  "ai",
  "MODEL",
] as const;

export const DEFAULT_CONTENT_PATHS = [
  "content",
  "text",
  "message.content",
  "payload.content",
  "payload.text",
  "parts",
] as const;

export const DEFAULT_SKIP_IF_TRUTHY = ["isMeta"] as const;

export const DEFAULT_STRIP_TAGS = [
  "environment_context",
  "system-reminder",
  "SYSTEM_MESSAGE",
  "CONTEXT_SUMMARY",
] as const;

export const TranscriptSourceSchema = z.object({
  name: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  path: z.string().min(1),
  file_pattern: z.string().default("*.jsonl"),
  role_paths: z.array(z.string()).default([...DEFAULT_ROLE_PATHS]),
  user_roles: z.array(z.string()).default([...DEFAULT_USER_ROLES]),
  assistant_roles: z.array(z.string()).default([...DEFAULT_ASSISTANT_ROLES]),
  content_paths: z.array(z.string()).default([...DEFAULT_CONTENT_PATHS]),
  skip_if_truthy: z.array(z.string()).default([...DEFAULT_SKIP_IF_TRUTHY]),
  strip_tags: z.array(z.string()).default([...DEFAULT_STRIP_TAGS]),
});

export const TranscriptsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  max_sessions_per_run: z.number().int().min(0).nullable().default(5),
  turns_per_batch: z.number().int().min(5).max(100).default(40),
  max_tokens_per_run: z.number().int().min(0).default(0),
  max_llm_calls: z.number().int().min(0).default(0),
  sources: z.array(TranscriptSourceSchema).default([]),
});

export const MnemosConfigSchema = z.object({
  vault: z.object({
    root: z.string(),
    allowlist: z.array(z.string()).default(["01-Projects", "02-Notes"]),
    auto_moc_file: z.string().default("_INDEX.md"),
    routing: z
      .record(z.string())
      .default({
        pitfall: "02-Notes/Troubleshooting",
        architecture: "01-Projects/Architecture",
        workflow: "02-Notes/Workflows",
        preference: "02-Notes/Preferences",
      }),
  }),
  drafts_dir: z.string(),
  draft_ttl_days: z.number().int().default(14),
  state_dir: z.string(),
  graph: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().default(18765),
      max_nodes: z.number().int().default(2000),
    })
    .default({}),
  evolution_service: z
    .object({
      executor: z.enum(["api", "cli_agent"]).default("api"),
      base_url: z.string().default("https://api.deepseek.com/v1"),
      model: z.string().default("deepseek-chat"),
      api_key: z.string().optional(),
      api_key_env: z.string().default("MNEMOS_LLM_API_KEY"),
      evaluator: z.string().default("builtin"),
      auto_promote_after: z.number().int().min(2).default(3),
    })
    .default({}),
  transcripts: TranscriptsConfigSchema.optional(),
});

export const TraitCategorySchema = z.enum(["chat_style", "taste", "workflow", "taboo"]);

export const PersonalTraitSchema = z.object({
  traitId: z.string(),
  category: TraitCategorySchema,
  content: z.string().min(2),
  confidence: z.number().min(0).max(1).default(0.8),
  evidenceCount: z.number().int().min(1).default(1),
  source: z.string().default("manual"),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const DistillationVersionSchema = z.object({
  version: z.number().int().min(1),
  status: z.enum(["draft", "accepted", "discarded"]).default("accepted"),
  trigger: z.string(),
  markdown: z.string(),
  createdAt: z.string(),
});

export const DistillationPageSchema = z.object({
  latest: DistillationVersionSchema.nullable(),
  pendingDraft: DistillationVersionSchema.nullable(),
  items: z.array(DistillationVersionSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(1),
});

export type TraitCategory = z.infer<typeof TraitCategorySchema>;
export type PersonalTrait = z.infer<typeof PersonalTraitSchema>;
export type DistillationVersion = z.infer<typeof DistillationVersionSchema>;
export type DistillationPage = z.infer<typeof DistillationPageSchema>;
export type CardType = z.infer<typeof CardTypeSchema>;
export type AdmissibleCardType = z.infer<typeof AdmissibleCardTypeSchema>;
export type EdgeType = z.infer<typeof EdgeTypeSchema>;
export type AISemanticEdgeType = z.infer<typeof AISemanticEdgeTypeSchema>;
export type Card = z.infer<typeof CardSchema>;
export type SemanticEdge = z.infer<typeof SemanticEdgeSchema>;
export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphPayload = z.infer<typeof GraphPayloadSchema>;
export type SearchHit = z.infer<typeof SearchHitSchema>;
export type AIWeaveOutput = z.infer<typeof AIWeaveOutputSchema>;
export type TranscriptSource = z.infer<typeof TranscriptSourceSchema>;
export type TranscriptsConfig = z.infer<typeof TranscriptsConfigSchema>;
export type MnemosConfig = z.infer<typeof MnemosConfigSchema>;
