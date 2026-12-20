import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared Primitives & Enums
// ---------------------------------------------------------------------------

export const WorkspaceScopeSchema = z
  .string()
  .regex(/^(public|private:[A-Za-z0-9._-]+)$/, {
    message: 'workspace_scope must be "public" or "private:<id>"',
  });
export type WorkspaceScope = z.infer<typeof WorkspaceScopeSchema>;

export const DocumentKindSchema = z.enum([
  "statute",
  "regulation",
  "constitution",
  "judicial_interpretation",
  "case",
  "treaty",
  "scholarship",
  "normative_document",
  "other",
]);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const AuthorityLevelSchema = z.enum([
  "constitutional",
  "primary_legislation",
  "secondary_legislation",
  "judicial_binding_or_guiding",
  "judicial_persuasive",
  "international_treaty",
  "international_adjudication",
  "scholarly_secondary",
  "administrative_guidance",
  "unknown",
]);
export type AuthorityLevel = z.infer<typeof AuthorityLevelSchema>;

export const VersionStatusSchema = z.enum([
  "in_force",
  "amended",
  "repealed",
  "not_yet_in_force",
  "superseded_no_longer_referenced",
  "historical",
  "unknown",
]);
export type VersionStatus = z.infer<typeof VersionStatusSchema>;

export const HistoryModeSchema = z.enum([
  "in_force_timeline",
  "current_only",
  "as_enacted",
  "partial_revisions",
  "point_in_time_uri",
  "metadata_only",
  "unknown",
]);
export type HistoryMode = z.infer<typeof HistoryModeSchema>;

export const SourceHistoryModeSchema = z.enum([
  "in_force_timeline",
  "current_only",
  "as_enacted",
  "partial_revisions",
  "point_in_time_uri",
  "metadata_only",
  "corpus_specific",
  "unknown",
]);
export type SourceHistoryMode = z.infer<typeof SourceHistoryModeSchema>;

export const TemporalGranularitySchema = z.enum([
  "day",
  "month",
  "year",
  "unknown",
]);
export type TemporalGranularity = z.infer<typeof TemporalGranularitySchema>;

export const RenditionKindSchema = z.enum([
  "original_authoritative",
  "official_translation",
  "unofficial_translation",
  "summary_not_authoritative",
]);
export type RenditionKind = z.infer<typeof RenditionKindSchema>;

export const TextAuthoritySchema = z.enum([
  "authoritative_text",
  "publisher_summary",
  "commentary",
  "translation",
  "generated_explanation",
  "secondary_transcription",
]);
export type TextAuthority = z.infer<typeof TextAuthoritySchema>;

export const SourceAuthoritySchema = z.enum([
  "official_publisher",
  "official_compilation",
  "secondary_third_party",
]);
export type SourceAuthority = z.infer<typeof SourceAuthoritySchema>;

export const SourceLifecycleStatusSchema = z.enum([
  "discovered",
  "documentation_reviewed",
  "access_blocked",
  "live_probe_passed",
  "adapter_implemented",
  "fixture_verified",
  "production_observed",
]);
export type SourceLifecycleStatus = z.infer<typeof SourceLifecycleStatusSchema>;

export const OperationalIngestionGateSchema = z.enum([
  "permitted_open",
  "permitted_with_polite_rate_limiting_and_attribution",
  "permitted_with_attribution_and_editorial_rights_separation",
  "permitted_with_api_key",
  "restricted_by_robots_txt",
  "blocked_by_authentication_and_database_copyright",
  "blocked_by_authentication",
  "secondary_reference_only",
  "unverified_pending_probe",
]);
export type OperationalIngestionGate = z.infer<typeof OperationalIngestionGateSchema>;

export const JurisdictionScopeKindSchema = z.enum([
  "national",
  "subnational",
  "supranational",
  "international",
  "institutional",
]);
export type JurisdictionScopeKind = z.infer<typeof JurisdictionScopeKindSchema>;

export const SupportedHistoryRangeSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  complete: z.boolean(),
  note: z.string(),
});
export type SupportedHistoryRange = z.infer<typeof SupportedHistoryRangeSchema>;

export const UncertaintySpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  reason: z.string(),
});
export type UncertaintySpan = z.infer<typeof UncertaintySpanSchema>;

// ---------------------------------------------------------------------------
// Core 6 Canonical Entities
// ---------------------------------------------------------------------------

/** Entity 1: LegalWork */
export const LegalWorkSchema = z.object({
  work_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  issuing_body: z.string().min(1),
  document_kind: DocumentKindSchema,
  authority_level: AuthorityLevelSchema,
  authority_evidence: z.string().min(1),
  publisher_identifiers: z.record(z.string(), z.string()),
  canonical_title: z.string().min(1),
  original_language: z.string().min(1),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  source_id: z.string().min(1),
  official_url: z.string().url().nullable(),
});
export type LegalWork = z.infer<typeof LegalWorkSchema>;

/** Entity 2: LegalVersion (with distinct temporal semantics) */
export const LegalVersionSchema = z.object({
  version_id: z.string().min(1),
  work_id: z.string().min(1),
  version_label: z.string().nullable(),
  publisher_version_id: z.string().nullable(),
  enacted_date: z.string().nullable(),
  published_date: z.string().nullable(),
  effective_from: z.string().nullable(),
  effective_to: z.string().nullable(),
  decision_date: z.string().nullable(),
  observed_at: z.string().min(1),
  temporal_granularity: TemporalGranularitySchema,
  temporal_uncertainty: z.string().nullable(),
  status: VersionStatusSchema,
  status_source: z.string().min(1),
  history_mode: HistoryModeSchema,
  is_latest_in_history: z.boolean(),
  supported_history_range: SupportedHistoryRangeSchema,
});
export type LegalVersion = z.infer<typeof LegalVersionSchema>;

/** Entity 3: LanguageRendition */
export const LanguageRenditionSchema = z.object({
  rendition_id: z.string().min(1),
  version_id: z.string().min(1),
  language: z.string().min(1),
  rendition_kind: RenditionKindSchema,
  source_rendition_id: z.string().nullable(),
  official_url: z.string().url().nullable(),
  content_type: z.string().min(1),
});
export type LanguageRendition = z.infer<typeof LanguageRenditionSchema>;

/** Entity 4: Fragment */
export const FragmentSchema = z.object({
  fragment_id: z.string().min(1),
  rendition_id: z.string().min(1),
  version_id: z.string().min(1),
  work_id: z.string().min(1),
  anchor: z.string().min(1),
  parent_headings: z.array(z.string()),
  sequence_index: z.number().int().nonnegative(),
  original_text: z.string(),
  normalized_text: z.string(),
  normalization_version: z.string().min(1),
  extraction_method: z.string().min(1),
  is_ocr: z.boolean(),
  uncertainty_spans: z.array(UncertaintySpanSchema),
  official_url: z.string().url().nullable(),
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i, "SHA-256 hex required"),
  text_authority: TextAuthoritySchema,
});
export type Fragment = z.infer<typeof FragmentSchema>;

/** Entity 5: AcquisitionSnapshot */
export const AcquisitionSnapshotSchema = z.object({
  snapshot_id: z.string().min(1),
  source_id: z.string().min(1),
  source_url: z.string().min(1),
  final_url: z.string().min(1),
  retrieved_at: z.string().min(1),
  http_status: z.number().int().nullable(),
  content_type: z.string().min(1),
  byte_length: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, "SHA-256 hex required"),
  storage_ref: z.string().min(1),
  fixture_backed: z.boolean(),
  rights_note: z.string().min(1),
  license_url: z.string().nullable(),
});
export type AcquisitionSnapshot = z.infer<typeof AcquisitionSnapshotSchema>;

/** Entity 6a: JurisdictionNode (non-ISO-forced hierarchical model) */
export const JurisdictionNodeSchema = z.object({
  jurisdiction_id: z.string().min(1),
  canonical_name: z.string().min(1),
  scope_kind: JurisdictionScopeKindSchema,
  parent_jurisdiction_id: z.string().nullable(),
  territorial_reach: z.string().min(1),
  historical_names: z.array(z.string()),
  aliases: z.array(z.string()),
  iso_code_optional: z.string().nullable(),
});
export type JurisdictionNode = z.infer<typeof JurisdictionNodeSchema>;

/** Entity 6b: SourceRecord (independent capability dimensions, never collapsed) */
export const SourceRightsSchema = z.object({
  license_evidence_url: z.string().url(),
  text_rights: z.string().min(1),
  database_rights: z.string().min(1),
  editorial_rights: z.string().min(1),
  robots_txt_policy: z.string().min(1),
});
export type SourceRights = z.infer<typeof SourceRightsSchema>;

export const SourceObservedCoverageSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  note: z.string().min(1),
});
export type SourceObservedCoverage = z.infer<typeof SourceObservedCoverageSchema>;

export const SourceCapabilitiesSchema = z.object({
  discovery_doc_review: z.enum(["verified", "partial", "unverified"]),
  live_search: z.string().min(1),
  metadata: z.string().min(1),
  full_text: z.string().min(1),
  anchors: z.string().min(1),
  languages: z.array(z.string().min(1)).min(1),
  translation_semantics: z.string().min(1),
  history_mode: SourceHistoryModeSchema,
  date_semantics: z.string().min(1),
  legislative_status: z.string().min(1),
  citations: z.string().min(1),
  freshness_updates: z.string().min(1),
  authentication: z.string().min(1),
  rights: SourceRightsSchema,
  observed_coverage_dates: SourceObservedCoverageSchema,
  tested_doc_types: z.array(z.string()),
  caveats: z.array(z.string()),
});
export type SourceCapabilities = z.infer<typeof SourceCapabilitiesSchema>;

export const SourceRecordSchema = z.object({
  source_id: z.string().min(1),
  name: z.string().min(1),
  region: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  jurisdiction_label: z.string().min(1),
  jurisdiction_scope: z.enum([
    "national",
    "subnational",
    "supranational",
    "international",
    "institutional",
    "global",
  ]),
  publisher_kind: z.string().min(1),
  publisher_name: z.string().min(1),
  corpus_focus: z.string().min(1),
  source_url: z.string().url(),
  documentation_url: z.string().url(),
  priority: z.enum(["P0", "P1", "P2"]),
  seed_source: z.boolean(),
  lifecycle_status: SourceLifecycleStatusSchema,
  operational_ingestion_gate: OperationalIngestionGateSchema,
  probe_date: z.string().nullable(),
  probe_evidence_ref: z.string().nullable(),
  fixture_refs: z.array(z.string()),
  capabilities: SourceCapabilitiesSchema,
});
export type SourceRecord = z.infer<typeof SourceRecordSchema>;

export const SourceCapabilityMatrixSchema = z.object({
  schema_version: z.string().min(1),
  matrix_id: z.string().min(1),
  generated_utc: z.string().min(1),
  consolidated_from: z.array(z.string().min(1)).min(1),
  honesty_policy: z.string().min(1),
  summary: z.object({
    total_sources: z.number().int().positive(),
    counts_by_lifecycle_status: z.record(z.string(), z.number().int().nonnegative()),
    counts_by_region: z.record(z.string(), z.number().int().nonnegative()),
    counts_by_ingestion_gate: z.record(z.string(), z.number().int().nonnegative()),
  }),
  sources: z.array(SourceRecordSchema).min(1),
});
export type SourceCapabilityMatrix = z.infer<typeof SourceCapabilityMatrixSchema>;

// ---------------------------------------------------------------------------
// Extended Domain Models: Citations, Treaties, Scholarship & Evidence Packs
// ---------------------------------------------------------------------------

export const CitationRelationTypeSchema = z.enum([
  "amends",
  "amended_by",
  "repeals",
  "repealed_by",
  "supersedes",
  "superseded_by",
  "cites",
  "cited_by",
  "implements",
  "implemented_by",
  "interprets",
  "interpreted_by",
  "consolidates",
  "related_document",
]);
export type CitationRelationType = z.infer<typeof CitationRelationTypeSchema>;

export const CitationRelationSchema = z.object({
  relation_id: z.string().min(1),
  source_work_id: z.string().min(1),
  source_fragment_id: z.string().nullable(),
  target_work_id: z.string().nullable(),
  target_fragment_id: z.string().nullable().optional(),
  target_anchor: z.string().nullable().optional(),
  target_citation_raw: z.string().min(1),
  relation_type: CitationRelationTypeSchema,
  relation_provenance: z.string().min(1),
  effective_date: z.string().nullable(),
  confidence: z.enum(["authoritative_explicit", "structured_metadata", "heuristic_parsed"]),
});
export type CitationRelation = z.infer<typeof CitationRelationSchema>;

export const TreatyParticipantStatusSchema = z.object({
  participant_name: z.string().min(1),
  signature_date: z.string().nullable(),
  ratification_date: z.string().nullable(),
  accession_date: z.string().nullable(),
  succession_date: z.string().nullable(),
  action_type_raw: z.string().nullable(),
  entry_into_force_for_participant: z.string().nullable(),
  has_reservations_or_declarations: z.boolean(),
  reservations_or_declarations_excerpt: z.string().nullable(),
});
export type TreatyParticipantStatus = z.infer<typeof TreatyParticipantStatusSchema>;

export const TreatyRecordSchema = z.object({
  treaty_id: z.string().min(1),
  work_id: z.string().min(1),
  depositary: z.string().min(1),
  mtdsg_no: z.string().nullable(),
  registration_number: z.string().nullable(),
  adoption_place_and_date: z.string().nullable(),
  entry_into_force_date: z.string().nullable(),
  entry_into_force_rule: z.string().nullable(),
  signatories_count: z.number().int().nonnegative().nullable(),
  parties_count: z.number().int().nonnegative().nullable(),
  participants: z.array(TreatyParticipantStatusSchema),
  reservations_and_declarations_summary: z.string().nullable(),
  official_url: z.string().url().nullable(),
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  retrieved_at: z.string().min(1),
});
export type TreatyRecord = z.infer<typeof TreatyRecordSchema>;

export const FullTextAccessStatusSchema = z.enum([
  "open_full_text",
  "repository_green_oa",
  "publisher_paywalled_or_restricted",
  "metadata_only",
  "unknown",
]);
export type FullTextAccessStatus = z.infer<typeof FullTextAccessStatusSchema>;

export const ScholarshipAccessInfoSchema = z.object({
  work_id: z.string().min(1),
  doi: z.string().nullable(),
  openalex_id: z.string().nullable(),
  publisher: z.string().nullable(),
  container_title: z.string().nullable(),
  authors: z.array(z.string()),
  publication_date: z.string().nullable(),
  metadata_available: z.boolean(),
  metadata_license: z.string().min(1),
  full_text_access_status: FullTextAccessStatusSchema,
  full_text_url: z.string().url().nullable(),
  full_text_license_url: z.string().nullable(),
  oa_status_raw: z.string().nullable(),
  cited_by_count: z.number().int().nonnegative().nullable(),
  access_notes: z.string().min(1),
});
export type ScholarshipAccessInfo = z.infer<typeof ScholarshipAccessInfoSchema>;

export const EvidencePassageSchema = z.object({
  work_id: z.string().min(1),
  canonical_title: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  source_id: z.string().min(1),
  version_id: z.string().min(1),
  version_status: VersionStatusSchema,
  effective_from: z.string().nullable(),
  effective_to: z.string().nullable(),
  rendition_id: z.string().min(1),
  language: z.string().min(1),
  rendition_kind: RenditionKindSchema,
  fragment_id: z.string().min(1),
  anchor: z.string().min(1),
  text_authority: TextAuthoritySchema,
  source_authority: SourceAuthoritySchema.optional(),
  original_text: z.string(),
  official_url: z.string().url().nullable(),
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  retrieved_at: z.string().min(1),
});
export type EvidencePassage = z.infer<typeof EvidencePassageSchema>;

export const EvidencePackageSchema = z.object({
  package_id: z.string().min(1),
  generated_at: z.string().min(1),
  request_scope: z.object({
    query_or_topic: z.string().min(1),
    jurisdictions: z.array(z.string()),
    as_of: z.string().nullable(),
    workspace_scope: WorkspaceScopeSchema,
  }),
  sources_consulted: z.array(
    z.object({
      source_id: z.string().min(1),
      lifecycle_status: SourceLifecycleStatusSchema,
      operational_ingestion_gate: OperationalIngestionGateSchema,
      fixture_backed: z.boolean(),
      retrieved_at: z.string().nullable(),
    }),
  ),
  passages: z.array(EvidencePassageSchema),
  coverage_gaps: z.array(z.string()),
  failures: z.array(
    z.object({
      source_id: z.string().min(1),
      reason: z.string().min(1),
    }),
  ),
  warnings: z.array(z.string()),
  reproducibility_hash: z.string().regex(/^[a-f0-9]{64}$/i),
});
export type EvidencePackage = z.infer<typeof EvidencePackageSchema>;
