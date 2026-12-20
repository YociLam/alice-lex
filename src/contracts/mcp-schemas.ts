import { z } from "zod";
import {
  AuthorityLevelSchema,
  CitationRelationSchema,
  DocumentKindSchema,
  EvidencePackageSchema,
  EvidencePassageSchema,
  HistoryModeSchema,
  LegalVersionSchema,
  LegalWorkSchema,
  RenditionKindSchema,
  ScholarshipAccessInfoSchema,
  SourceAuthoritySchema,
  SourceHistoryModeSchema,
  SourceLifecycleStatusSchema,
  SourceRecordSchema,
  SupportedHistoryRangeSchema,
  TextAuthoritySchema,
  TreatyParticipantStatusSchema,
  VersionStatusSchema,
  WorkspaceScopeSchema,
} from "./entities.js";

// ---------------------------------------------------------------------------
// Shared Envelopes & Filter Transparency
// ---------------------------------------------------------------------------

export const CoverageEnvelopeSchema = z.object({
  sources_searched: z.array(z.string()),
  sources_not_searched: z.array(
    z.object({
      source_id: z.string().min(1),
      reason: z.string().min(1),
    }),
  ),
  partial: z.boolean(),
  reasons: z.array(z.string()),
  filters_applied: z.array(z.string()),
  filters_unsupported: z.array(
    z.object({
      filter: z.string().min(1),
      value: z.unknown(),
      reason: z.string().min(1),
    }),
  ),
});
export type CoverageEnvelope = z.infer<typeof CoverageEnvelopeSchema>;

export const FreshnessEnvelopeSchema = z.object({
  evaluated_at: z.string().min(1),
  oldest_snapshot_at: z.string().nullable(),
  newest_snapshot_at: z.string().nullable(),
  contains_fixture_backed_data: z.boolean(),
});
export type FreshnessEnvelope = z.infer<typeof FreshnessEnvelopeSchema>;

// ---------------------------------------------------------------------------
// Additive v2 Structured Context, Hierarchy Bundles & Coordination Alerts
// ---------------------------------------------------------------------------

export const SearchNormativeBundleSchema = z.object({
  stratum: z.string().min(1),
  label: z.string().min(1),
  authority_levels: z.array(AuthorityLevelSchema),
  fragment_ids: z.array(z.string().min(1)),
  work_ids: z.array(z.string().min(1)),
});
export type SearchNormativeBundle = z.infer<typeof SearchNormativeBundleSchema>;

export const ContextExpansionItemSchema = z.object({
  relation_kind: z.enum([
    "scope",
    "definition",
    "commencement",
    "exception",
    "adjacent_provision",
    "cross_reference",
    "related_authority",
  ]),
  work_id: z.string().min(1),
  version_id: z.string().nullable().optional(),
  fragment_id: z.string().nullable().optional(),
  anchor: z.string().nullable().optional(),
  canonical_title: z.string().min(1),
  excerpt: z.string().optional(),
  note: z.string().optional(),
});
export type ContextExpansionItem = z.infer<typeof ContextExpansionItemSchema>;

export const CoordinationAlertSchema = z.object({
  alert_kind: z.enum([
    "coordination_review",
    "heuristic_coordination_review",
    "potential_conflict",
    "superseded_or_repealed",
    "functional_non_equivalence",
  ]),
  severity: z.enum(["info", "warning", "critical"]).default("warning"),
  higher_work_id: z.string().nullable().optional(),
  lower_work_id: z.string().nullable().optional(),
  jurisdiction_id: z.string().nullable().optional(),
  summary: z.string().min(1),
  basis: z.string().optional(),
});
export type CoordinationAlert = z.infer<typeof CoordinationAlertSchema>;

// ---------------------------------------------------------------------------
// Tool 1: legal_capabilities
// ---------------------------------------------------------------------------

export const LegalCapabilitiesInputSchema = z.object({
  regions: z.array(z.string()).optional(),
  jurisdictions: z.array(z.string()).optional(),
  lifecycle_statuses: z.array(SourceLifecycleStatusSchema).optional(),
  source_ids: z.array(z.string()).optional(),
  include_discovered: z.boolean().default(true),
});
export type LegalCapabilitiesInput = z.infer<typeof LegalCapabilitiesInputSchema>;

export const LegalCapabilitiesOutputSchema = z.object({
  schema_version: z.string().min(1),
  evaluated_at: z.string().min(1),
  total_registered_sources: z.number().int().nonnegative(),
  returned_sources: z.array(SourceRecordSchema),
  counts_by_lifecycle_status: z.record(z.string(), z.number().int().nonnegative()),
  warnings: z.array(z.string()),
});
export type LegalCapabilitiesOutput = z.infer<typeof LegalCapabilitiesOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 2: legal_search
// ---------------------------------------------------------------------------

export const LegalSearchInputSchema = z.object({
  query: z.string().min(1),
  jurisdictions: z.array(z.string()).optional(),
  document_kinds: z.array(DocumentKindSchema).optional(),
  as_of: z.string().optional(),
  languages: z.array(z.string()).optional(),
  sources: z.array(z.string()).optional(),
  authority_types: z.array(AuthorityLevelSchema).optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  extra_filters: z.record(z.string(), z.unknown()).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
  expand_context: z.boolean().default(false),
  include_live: z.boolean().optional(),
});
export type LegalSearchInput = z.input<typeof LegalSearchInputSchema>;
export type ParsedLegalSearchInput = z.output<typeof LegalSearchInputSchema>;

export const LegalSearchHitSchema = z.object({
  fragment_id: z.string().min(1),
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  rendition_id: z.string().min(1),
  source_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  document_kind: DocumentKindSchema,
  authority_level: AuthorityLevelSchema,
  canonical_title: z.string().min(1),
  anchor: z.string().min(1),
  parent_headings: z.array(z.string()),
  language: z.string().min(1),
  rendition_kind: RenditionKindSchema,
  text_authority: TextAuthoritySchema,
  source_authority: SourceAuthoritySchema.optional(),
  version_status: VersionStatusSchema,
  history_mode: HistoryModeSchema,
  effective_from: z.string().nullable(),
  effective_to: z.string().nullable(),
  snippet: z.string(),
  official_url: z.string().url().nullable(),
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  retrieved_at: z.string().min(1),
  fixture_backed: z.boolean(),
  score: z.number(),
  temporal_caveat: z.string().nullable(),
  scholarship_access: ScholarshipAccessInfoSchema.nullable().optional(),
});
export type LegalSearchHit = z.infer<typeof LegalSearchHitSchema>;

export const LegalSearchOutputSchema = z.object({
  request_scope: z.object({
    query: z.string(),
    jurisdictions: z.array(z.string()),
    document_kinds: z.array(DocumentKindSchema),
    as_of: z.string().nullable(),
    languages: z.array(z.string()),
    sources: z.array(z.string()),
    authority_types: z.array(AuthorityLevelSchema),
    workspace_scope: WorkspaceScopeSchema,
  }),
  items: z.array(LegalSearchHitSchema),
  coverage: CoverageEnvelopeSchema,
  freshness: FreshnessEnvelopeSchema,
  next_cursor: z.string().nullable(),
  warnings: z.array(z.string()),
  evidence_ref: z.string().min(1).nullable().optional(),
  bundles: z.array(SearchNormativeBundleSchema).optional(),
  context: z.array(ContextExpansionItemSchema).optional(),
  coordination_alerts: z.array(CoordinationAlertSchema).optional(),
  missing_facts: z.array(z.string()).optional(),
  delivery_mode: z.string().min(1).optional(),
});
export type LegalSearchOutput = z.infer<typeof LegalSearchOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 3: legal_fetch
// ---------------------------------------------------------------------------

export const LegalFetchInputSchema = z
  .object({
    work_id: z.string().min(1).optional(),
    version_id: z.string().min(1).optional(),
    fragment_id: z.string().min(1).optional(),
    anchor: z.string().min(1).optional(),
    language: z.string().min(1).optional(),
    as_of: z.string().optional(),
    workspace_scope: WorkspaceScopeSchema.default("public"),
    evidence_ref: z.string().min(1).optional(),
    expand_context: z.boolean().default(false),
  })
  .refine((v) => Boolean(v.work_id || v.version_id || v.fragment_id), {
    message: "At least one of work_id, version_id, or fragment_id is required",
  });
export type LegalFetchInput = z.input<typeof LegalFetchInputSchema>;
export type ParsedLegalFetchInput = z.output<typeof LegalFetchInputSchema>;

export const LegalFetchOutputSchema = z.object({
  found: z.boolean(),
  work: LegalWorkSchema.nullable(),
  version: LegalVersionSchema.nullable(),
  passages: z.array(EvidencePassageSchema),
  scholarship_access: ScholarshipAccessInfoSchema.nullable().optional(),
  warnings: z.array(z.string()),
  bundles: z.array(SearchNormativeBundleSchema).optional(),
  context: z.array(ContextExpansionItemSchema).optional(),
  coordination_alerts: z.array(CoordinationAlertSchema).optional(),
  missing_facts: z.array(z.string()).optional(),
  delivery_mode: z.string().min(1).optional(),
});
export type LegalFetchOutput = z.infer<typeof LegalFetchOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 4: legal_resolve_citation
// ---------------------------------------------------------------------------

export const LegalResolveCitationInputSchema = z.object({
  citation_text: z.string().min(1),
  jurisdiction_hint: z.string().optional(),
  as_of: z.string().optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  evidence_ref: z.string().min(1).optional(),
});
export type LegalResolveCitationInput = z.infer<typeof LegalResolveCitationInputSchema>;

export const CitationCandidateSchema = z.object({
  work_id: z.string().min(1),
  version_id: z.string().nullable(),
  fragment_id: z.string().nullable(),
  canonical_title: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  anchor: z.string().nullable(),
  official_url: z.string().url().nullable(),
  match_reason: z.string().min(1),
  confidence_score: z.number().min(0).max(1),
});
export type CitationCandidate = z.infer<typeof CitationCandidateSchema>;

export const LegalResolveCitationOutputSchema = z.object({
  citation_text: z.string().min(1),
  normalized_citation: z.string().nullable(),
  resolution_status: z.enum(["unique", "ambiguous", "unresolved"]),
  candidates: z.array(CitationCandidateSchema),
  warnings: z.array(z.string()),
});
export type LegalResolveCitationOutput = z.infer<typeof LegalResolveCitationOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 5: legal_verify_citations (strict 6-axis separation)
// ---------------------------------------------------------------------------

export const CitationVerificationRequestItemSchema = z.object({
  item_id: z.string().min(1),
  citation_text: z.string().min(1),
  quoted_text: z.string().optional(),
  requested_date: z.string().optional(),
  jurisdiction_hint: z.string().optional(),
  proposition_claim: z.string().optional(),
  evidence_ref: z.string().min(1).optional(),
});
export type CitationVerificationRequestItem = z.infer<
  typeof CitationVerificationRequestItemSchema
>;

export const LegalVerifyCitationsInputSchema = z.object({
  items: z.array(CitationVerificationRequestItemSchema).min(1).max(50),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  evidence_ref: z.string().min(1).optional(),
});
export type LegalVerifyCitationsInput = z.infer<typeof LegalVerifyCitationsInputSchema>;

export const VerificationAxisResultSchema = z.object({
  status: z.enum([
    "verified",
    "mismatch",
    "ambiguous",
    "unresolved",
    "unsupported_history",
    "not_provided",
    "not_assessed",
    "not_determined",
  ]),
  detail: z.string().min(1),
});
export type VerificationAxisResult = z.infer<typeof VerificationAxisResultSchema>;

export const CitationVerificationResultItemSchema = z.object({
  item_id: z.string().min(1),
  citation_text: z.string().min(1),
  resolved_work_id: z.string().nullable(),
  resolved_version_id: z.string().nullable(),
  resolved_fragment_id: z.string().nullable(),
  official_url: z.string().url().nullable(),
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  // All 6 axes MUST be separately reported on every item
  citation_resolved: VerificationAxisResultSchema,
  quotation_matches_recorded_text: VerificationAxisResultSchema,
  version_resolved_for_requested_date: VerificationAxisResultSchema,
  source_authenticity_checked: VerificationAxisResultSchema,
  proposition_supported: VerificationAxisResultSchema.default({
    status: "not_assessed",
    detail: "Substantive proposition support is not automatically asserted by citation verification.",
  }),
  applicability_to_facts: VerificationAxisResultSchema.default({
    status: "not_determined",
    detail: "Applicability to specific case facts requires legal judgment outside retrieval verification.",
  }),
  warnings: z.array(z.string()),
});
export type CitationVerificationResultItem = z.infer<
  typeof CitationVerificationResultItemSchema
>;

export const LegalVerifyCitationsOutputSchema = z.object({
  evaluated_at: z.string().min(1),
  results: z.array(CitationVerificationResultItemSchema),
  warnings: z.array(z.string()),
});
export type LegalVerifyCitationsOutput = z.infer<typeof LegalVerifyCitationsOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 6: legal_history
// ---------------------------------------------------------------------------

export const LegalHistoryInputSchema = z.object({
  work_id: z.string().min(1),
  requested_date: z.string().optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  evidence_ref: z.string().min(1).optional(),
});
export type LegalHistoryInput = z.infer<typeof LegalHistoryInputSchema>;

export const LegalHistoryOutputSchema = z.object({
  work_id: z.string().min(1),
  canonical_title: z.string().nullable(),
  source_id: z.string().nullable(),
  history_mode: HistoryModeSchema,
  source_history_mode: SourceHistoryModeSchema.optional(),
  supported_range: SupportedHistoryRangeSchema,
  unsupported_date_requested: z.boolean(),
  requested_date: z.string().nullable(),
  matched_version_id: z.string().nullable(),
  versions: z.array(LegalVersionSchema),
  caveats: z.array(z.string()),
});
export type LegalHistoryOutput = z.infer<typeof LegalHistoryOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 7: legal_compare_versions
// ---------------------------------------------------------------------------

export const LegalCompareVersionsInputSchema = z.object({
  work_id: z.string().min(1),
  base_version_id: z.string().min(1),
  target_version_id: z.string().min(1),
  anchor: z.string().optional(),
  language: z.string().optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  evidence_ref: z.string().min(1).optional(),
});
export type LegalCompareVersionsInput = z.infer<typeof LegalCompareVersionsInputSchema>;

export const VersionDiffChunkSchema = z.object({
  anchor: z.string().min(1),
  change_kind: z.enum(["unchanged", "added", "removed", "modified"]),
  base_version_id: z.string().min(1),
  base_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  base_text: z.string().nullable(),
  target_version_id: z.string().min(1),
  target_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  target_text: z.string().nullable(),
});
export type VersionDiffChunk = z.infer<typeof VersionDiffChunkSchema>;

export const LegalCompareVersionsOutputSchema = z.object({
  work_id: z.string().min(1),
  base_version: LegalVersionSchema,
  target_version: LegalVersionSchema,
  chunks: z.array(VersionDiffChunkSchema),
  legal_effect_disclaimer: z
    .string()
    .min(1)
    .refine(
      (msg) =>
        msg.toLowerCase().includes("textual") ||
        msg.toLowerCase().includes("legal effect"),
      "Disclaimer must explicitly state textual diff does not equate to legal effect",
    ),
  warnings: z.array(z.string()),
});
export type LegalCompareVersionsOutput = z.infer<typeof LegalCompareVersionsOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 8: legal_related
// ---------------------------------------------------------------------------

export const LegalRelatedInputSchema = z.object({
  work_id: z.string().min(1),
  relation_types: z.array(CitationRelationSchema.shape.relation_type).optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
});
export type LegalRelatedInput = z.infer<typeof LegalRelatedInputSchema>;

export const LegalRelatedOutputSchema = z.object({
  work_id: z.string().min(1),
  relations: z.array(CitationRelationSchema),
  graph_completeness: z.enum([
    "partial_recorded_only",
    "source_declared_complete",
    "unknown",
  ]),
  relation_provenance: z.string().min(1),
  warnings: z.array(z.string()),
});
export type LegalRelatedOutput = z.infer<typeof LegalRelatedOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 9: legal_treaty_status
// ---------------------------------------------------------------------------

export const LegalTreatyStatusInputSchema = z.object({
  treaty_query_or_id: z.string().min(1),
  participants: z.array(z.string()).optional(),
  include_reservations: z.boolean().default(true),
  workspace_scope: WorkspaceScopeSchema.default("public"),
});
export type LegalTreatyStatusInput = z.infer<typeof LegalTreatyStatusInputSchema>;

export const LegalTreatyStatusOutputSchema = z.object({
  found: z.boolean(),
  treaty_id: z.string().nullable(),
  work_id: z.string().nullable(),
  canonical_title: z.string().nullable(),
  depositary: z.string().nullable(),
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
  snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  retrieved_at: z.string().nullable(),
  fields_retrieved: z.array(z.string()),
  missing_fields: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type LegalTreatyStatusOutput = z.infer<typeof LegalTreatyStatusOutputSchema>;

// ---------------------------------------------------------------------------
// Tool 10: legal_build_evidence_pack
// ---------------------------------------------------------------------------

export const LegalBuildEvidencePackInputSchema = z.object({
  query_or_topic: z.string().min(1),
  fragment_ids: z.array(z.string().min(1)).optional(),
  work_ids: z.array(z.string().min(1)).optional(),
  jurisdictions: z.array(z.string()).optional(),
  as_of: z.string().optional(),
  workspace_scope: WorkspaceScopeSchema.default("public"),
  max_passages: z.number().int().min(1).max(100).default(25),
  evidence_ref: z.string().min(1).optional(),
});
export type LegalBuildEvidencePackInput = z.infer<
  typeof LegalBuildEvidencePackInputSchema
>;

export const LegalBuildEvidencePackOutputSchema = EvidencePackageSchema;
export type LegalBuildEvidencePackOutput = z.infer<
  typeof LegalBuildEvidencePackOutputSchema
>;

// ---------------------------------------------------------------------------
// Registry of All 10 MCP Tools
// ---------------------------------------------------------------------------

export const MCP_TOOL_SCHEMAS = {
  legal_capabilities: {
    name: "legal_capabilities",
    input: LegalCapabilitiesInputSchema,
    output: LegalCapabilitiesOutputSchema,
  },
  legal_search: {
    name: "legal_search",
    input: LegalSearchInputSchema,
    output: LegalSearchOutputSchema,
  },
  legal_fetch: {
    name: "legal_fetch",
    input: LegalFetchInputSchema,
    output: LegalFetchOutputSchema,
  },
  legal_resolve_citation: {
    name: "legal_resolve_citation",
    input: LegalResolveCitationInputSchema,
    output: LegalResolveCitationOutputSchema,
  },
  legal_verify_citations: {
    name: "legal_verify_citations",
    input: LegalVerifyCitationsInputSchema,
    output: LegalVerifyCitationsOutputSchema,
  },
  legal_history: {
    name: "legal_history",
    input: LegalHistoryInputSchema,
    output: LegalHistoryOutputSchema,
  },
  legal_compare_versions: {
    name: "legal_compare_versions",
    input: LegalCompareVersionsInputSchema,
    output: LegalCompareVersionsOutputSchema,
  },
  legal_related: {
    name: "legal_related",
    input: LegalRelatedInputSchema,
    output: LegalRelatedOutputSchema,
  },
  legal_treaty_status: {
    name: "legal_treaty_status",
    input: LegalTreatyStatusInputSchema,
    output: LegalTreatyStatusOutputSchema,
  },
  legal_build_evidence_pack: {
    name: "legal_build_evidence_pack",
    input: LegalBuildEvidencePackInputSchema,
    output: LegalBuildEvidencePackOutputSchema,
  },
} as const;

export type McpToolName = keyof typeof MCP_TOOL_SCHEMAS;
