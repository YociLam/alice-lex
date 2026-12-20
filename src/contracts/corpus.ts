import { z } from "zod";
import {
  AcquisitionSnapshotSchema,
  CitationRelationSchema,
  JurisdictionNodeSchema,
  LanguageRenditionSchema,
  LegalVersionSchema,
  LegalWorkSchema,
  ScholarshipAccessInfoSchema,
  SourceRecordSchema,
  TextAuthoritySchema,
  TreatyRecordSchema,
  UncertaintySpanSchema,
  VersionStatusSchema,
  WorkspaceScopeSchema,
} from "./entities.js";

// ---------------------------------------------------------------------------
// Corpus Governance Constants & Shared Primitives
// ---------------------------------------------------------------------------

export const CURRENT_MANIFEST_SCHEMA_VERSION = "1.0.0" as const;
export const SUPPORTED_MANIFEST_SCHEMA_MAJOR = 1 as const;

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, "SHA-256 hex digest (64 hex chars) required");
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;

export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, "Semver string required");

export const StorageModeSchema = z.enum([
  "online_lightweight",
  "offline_downloaded",
  "hybrid_cache",
]);
export type StorageMode = z.infer<typeof StorageModeSchema>;

export const CorpusTrustModeSchema = z.enum([
  "ed25519_optional",
  "ed25519_required",
  "sha256_only",
]);
export type CorpusTrustMode = z.infer<typeof CorpusTrustModeSchema>;

// ---------------------------------------------------------------------------
// Manifest, Index, Pack & Content-Addressed Object Wire Schemas
// ---------------------------------------------------------------------------

export const CorpusFileRefSchema = z.object({
  path: z.string().min(1),
  sha256: Sha256HexSchema,
  byte_length: z.number().int().nonnegative(),
});
export type CorpusFileRef = z.infer<typeof CorpusFileRefSchema>;

export const CorpusPackRefSchema = CorpusFileRefSchema.extend({
  pack_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  source_ids: z.array(z.string().min(1)),
  works_count: z.number().int().nonnegative(),
  fragments_count: z.number().int().nonnegative(),
  work_version_digests: z.record(z.string(), Sha256HexSchema).default({}),
  stale_after_days: z.number().int().positive().default(30),
});
export type CorpusPackRef = z.infer<typeof CorpusPackRefSchema>;

export const CorpusStatsSchema = z.object({
  jurisdictions: z.number().int().nonnegative(),
  sources: z.number().int().nonnegative(),
  works: z.number().int().nonnegative(),
  versions: z.number().int().nonnegative(),
  renditions: z.number().int().nonnegative(),
  fragments: z.number().int().nonnegative(),
  total_full_text_bytes: z.number().int().nonnegative(),
  lightweight_index_bytes: z.number().int().nonnegative().optional(),
  objects_count: z.number().int().nonnegative().optional(),
});
export type CorpusStats = z.infer<typeof CorpusStatsSchema>;

/**
 * Canonical unsigned payload hashed for `manifest_sha256` and signed with Ed25519.
 */
export const CorpusManifestPayloadSchema = z.object({
  manifest_schema_version: SemverSchema,
  min_mcp_version: SemverSchema,
  corpus_release: z.string().min(1),
  corpus_epoch: z.number().int().positive(),
  generated_utc: z.string().min(1),
  origin_id: z.string().min(1),
  key_id: z.string().min(1).optional(),
  index: CorpusFileRefSchema,
  packs: z.array(CorpusPackRefSchema),
  stats: CorpusStatsSchema,
});
export type CorpusManifestPayload = z.infer<typeof CorpusManifestPayloadSchema>;

export const CorpusManifestSchema = CorpusManifestPayloadSchema.extend({
  manifest_sha256: Sha256HexSchema,
  signature: z.string().min(1).optional(),
});
export type CorpusManifest = z.infer<typeof CorpusManifestSchema>;

/**
 * Content-addressed immutable text object stored at
 * `objects/sha256/<prefix2>/<content_sha256>.json`.
 *
 * STRICT INVARIANT (T129A P0-3): PURE TEXT ONLY.
 * NEVER embed fragment_id, version_id, or work_id inside a shared content-addressed
 * object because distinct statutory versions/works may share identical provision wording.
 */
export const ContentAddressedTextObjectSchema = z
  .object({
    content_sha256: Sha256HexSchema,
    byte_length: z.number().int().nonnegative(),
    original_text: z.string(),
  })
  .strict();
export type ContentAddressedTextObject = z.infer<typeof ContentAddressedTextObjectSchema>;

export const LegalAliasEntrySchema = z.object({
  alias_norm: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  work_id: z.string().min(1),
  alias_kind: z.string().min(1),
});
export type LegalAliasEntry = z.infer<typeof LegalAliasEntrySchema>;

export const LightweightFragmentEntrySchema = z.object({
  fragment_id: z.string().min(1),
  rendition_id: z.string().min(1),
  version_id: z.string().min(1),
  work_id: z.string().min(1),
  anchor: z.string().min(1),
  parent_headings: z.array(z.string()).default([]),
  sequence_index: z.number().int().nonnegative(),
  normalization_version: z.string().min(1),
  extraction_method: z.string().min(1),
  is_ocr: z.boolean().default(false),
  uncertainty_spans: z.array(UncertaintySpanSchema).default([]),
  official_url: z.string().url().nullable(),
  snapshot_hash: Sha256HexSchema,
  text_authority: TextAuthoritySchema,
  remote_content_path: z.string().min(1),
  remote_content_sha256: Sha256HexSchema,
  content_byte_length: z.number().int().nonnegative(),
  snippet_preview: z.string(),
  contextual_prefix: z.string().default(""),
  concept_tags: z.array(z.string()).default([]),
  /**
   * Transient full normalized text provided during index sync so contentless FTS5
   * indexes 100% of provision vocabulary while storing zero verbatim body in SQLite.
   */
  fts_index_text: z.string().optional(),
});
export type LightweightFragmentEntry = z.infer<typeof LightweightFragmentEntrySchema>;

export const LightweightIndexPayloadSchema = z.object({
  manifest_schema_version: SemverSchema.default(CURRENT_MANIFEST_SCHEMA_VERSION),
  corpus_release: z.string().min(1),
  corpus_epoch: z.number().int().positive(),
  generated_utc: z.string().min(1),
  jurisdictions: z.array(JurisdictionNodeSchema),
  sources: z.array(SourceRecordSchema),
  acquisition_snapshots: z.array(AcquisitionSnapshotSchema),
  legal_works: z.array(LegalWorkSchema),
  legal_versions: z.array(LegalVersionSchema),
  language_renditions: z.array(LanguageRenditionSchema),
  fragments: z.array(LightweightFragmentEntrySchema),
  citation_relations: z.array(CitationRelationSchema).default([]),
  treaty_records: z.array(TreatyRecordSchema).default([]),
  scholarship_access_info: z.array(ScholarshipAccessInfoSchema).default([]),
  legal_aliases: z.array(LegalAliasEntrySchema).default([]),
});
export type LightweightIndexPayload = z.infer<typeof LightweightIndexPayloadSchema>;

export const OfflinePackFragmentRefSchema = z.object({
  fragment_id: z.string().min(1),
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  rendition_id: z.string().min(1),
  snapshot_hash: Sha256HexSchema,
  content_sha256: Sha256HexSchema,
});
export type OfflinePackFragmentRef = z.infer<typeof OfflinePackFragmentRefSchema>;

export const OfflinePackPayloadSchema = z.object({
  pack_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  source_ids: z.array(z.string().min(1)),
  corpus_release: z.string().min(1),
  corpus_epoch: z.number().int().positive(),
  work_version_digests: z.record(z.string(), Sha256HexSchema).default({}),
  fragments: z.array(OfflinePackFragmentRefSchema),
  objects: z.record(Sha256HexSchema, ContentAddressedTextObjectSchema),
});
export type OfflinePackPayload = z.infer<typeof OfflinePackPayloadSchema>;

// ---------------------------------------------------------------------------
// Corpus Runtime Status & LRU Cache Metrics
// ---------------------------------------------------------------------------

export const InstalledPackStatusSchema = z.object({
  pack_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  source_ids: z.array(z.string().min(1)),
  corpus_release: z.string().min(1),
  corpus_epoch: z.number().int().positive(),
  pack_sha256: Sha256HexSchema,
  byte_length: z.number().int().nonnegative(),
  works_count: z.number().int().nonnegative(),
  fragments_count: z.number().int().nonnegative(),
  downloaded_at: z.string().min(1),
  stale_after_days: z.number().int().positive(),
  age_days: z.number().nonnegative(),
  is_stale: z.boolean(),
  needs_refresh: z.boolean(),
});
export type InstalledPackStatus = z.infer<typeof InstalledPackStatusSchema>;

export const LruCacheStatsSchema = z.object({
  entries: z.number().int().nonnegative(),
  max_entries: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  max_bytes: z.number().int().positive(),
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  evictions: z.number().int().nonnegative(),
});
export type LruCacheStats = z.infer<typeof LruCacheStatsSchema>;

export const CorpusStatusSchema = z.object({
  storage_mode: StorageModeSchema,
  corpus_base_url: z.string().nullable(),
  origin_id: z.string().nullable(),
  manifest_schema_version: z.string().nullable(),
  corpus_release: z.string().nullable(),
  corpus_epoch: z.number().int().nonnegative(),
  high_water_epoch: z.number().int().nonnegative(),
  manifest_sha256: Sha256HexSchema.nullable(),
  index_sha256: Sha256HexSchema.nullable(),
  signature_verified: z.boolean(),
  last_synced_at: z.string().nullable(),
  last_remote_check_at: z.string().nullable(),
  latest_known_remote_release: z.string().nullable(),
  latest_known_remote_epoch: z.number().int().nonnegative().nullable(),
  update_available: z.boolean(),
  generation: z.number().int().nonnegative(),
  db_byte_size: z.number().int().nonnegative().nullable(),
  total_fragments: z.number().int().nonnegative(),
  local_text_fragments: z.number().int().nonnegative(),
  remote_only_fragments: z.number().int().nonnegative(),
  installed_packs: z.array(InstalledPackStatusSchema),
  lru_cache: LruCacheStatsSchema,
});
export type CorpusStatus = z.infer<typeof CorpusStatusSchema>;

// ---------------------------------------------------------------------------
// Layer-3 Drift-Linked Legal Wiki Schemas (Composite PK: workspace_scope, slug)
// ---------------------------------------------------------------------------

export const WikiPageKindSchema = z.enum([
  "topic_memo",
  "case_note",
  "jurisdiction_guide",
  "practice_playbook",
  "matter_memo",
]);
export type WikiPageKind = z.infer<typeof WikiPageKindSchema>;

export const WikiPageStatusSchema = z.enum([
  "fresh",
  "stale_needs_reverification",
]);
export type WikiPageStatus = z.infer<typeof WikiPageStatusSchema>;

export const WikiClaimTypeSchema = z.enum([
  "statutory_quote",
  "doctrinal_summary",
  "procedural_step",
  "limitation_deadline",
  "conflict_note",
]);
export type WikiClaimType = z.infer<typeof WikiClaimTypeSchema>;

export const WikiCitationSchema = z.object({
  workspace_scope: WorkspaceScopeSchema.default("public"),
  page_slug: z.string().min(1),
  claim_id: z.string().min(1),
  claim_type: WikiClaimTypeSchema.default("doctrinal_summary"),
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  fragment_id: z.string().min(1),
  anchored_snapshot_hash: Sha256HexSchema,
  anchored_content_sha256: Sha256HexSchema.nullable(),
  anchored_version_status: VersionStatusSchema,
  note: z.string().nullable().default(null),
});
export type WikiCitation = z.infer<typeof WikiCitationSchema>;

export const WikiPageSchema = z.object({
  workspace_scope: WorkspaceScopeSchema.default("public"),
  slug: z.string().min(1),
  title: z.string().min(1),
  page_kind: WikiPageKindSchema.default("topic_memo"),
  jurisdictions: z.array(z.string()).default([]),
  topic_tags: z.array(z.string()).default([]),
  watched_jurisdictions: z.array(z.string()).default([]),
  watched_topics: z.array(z.string()).default([]),
  valid_as_of_date: z.string().nullable().default(null),
  markdown_body: z.string(),
  text_authority: z.literal("generated_explanation").default("generated_explanation"),
  status: WikiPageStatusSchema.default("fresh"),
  staleness_reason: z.string().nullable().default(null),
  verified_epoch: z.number().int().nonnegative().default(0),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  verified_at: z.string().nullable().default(null),
  citations: z.array(WikiCitationSchema).optional(),
});
export type WikiPage = z.infer<typeof WikiPageSchema>;
