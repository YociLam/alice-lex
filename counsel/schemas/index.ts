import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared Primitives & Constants
// ---------------------------------------------------------------------------

export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
export const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
export const MATTER_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
export const PRIVATE_MATTER_SCOPE_REGEX =
  /^private:matter-[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export const WORK_PRODUCT_NOTICE =
  "DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE" as const;

export const PROJECT_A_MCP_TOOLS = [
  "legal_capabilities",
  "legal_search",
  "legal_fetch",
  "legal_resolve_citation",
  "legal_verify_citations",
  "legal_history",
  "legal_compare_versions",
  "legal_related",
  "legal_treaty_status",
  "legal_build_evidence_pack",
] as const;

export const ProjectAMcpToolSchema = z.enum(PROJECT_A_MCP_TOOLS);
export type ProjectAMcpTool = z.infer<typeof ProjectAMcpToolSchema>;

export const PRACTICE_GROUP_IDS = [
  "corporate_ma",
  "commercial_contracts",
  "litigation_arbitration",
  "criminal_compliance",
  "ip_tech",
  "employment_labor",
  "tax_finance",
  "international_cross_border",
  "privacy_data",
  "regulatory_admin",
] as const;

export const PracticeGroupIdSchema = z.enum(PRACTICE_GROUP_IDS);
export type PracticeGroupId = z.infer<typeof PracticeGroupIdSchema>;

export const FIRM_ROLE_IDS = [
  "managing_partner",
  "matter_manager",
  "practice_corporate_ma",
  "practice_commercial_contracts",
  "practice_litigation_arbitration",
  "practice_criminal_compliance",
  "practice_ip_tech",
  "practice_employment_labor",
  "practice_tax_finance",
  "practice_international_cross_border",
  "practice_privacy_data",
  "practice_regulatory_admin",
  "legal_research",
  "evidence_investigation",
  "red_team",
  "ethics_qa",
] as const;

export const FirmRoleIdSchema = z.enum(FIRM_ROLE_IDS);
export type FirmRoleId = z.infer<typeof FirmRoleIdSchema>;

export const OperatingPersonaSchema = z.enum([
  "in_house",
  "law_firm",
  "legal_aid_clinic",
]);
export type OperatingPersona = z.infer<typeof OperatingPersonaSchema>;

export const LegalTraditionSchema = z.enum([
  "common_law",
  "civil_law",
  "mixed",
  "international_treaty",
]);
export type LegalTradition = z.infer<typeof LegalTraditionSchema>;

export const ETHICS_PROFILE_IDS = [
  "us_aba",
  "cn_prc_lawyer_law",
  "uk_sra",
  "eu_ccbe_gdpr",
] as const;

export const EthicsProfileIdSchema = z.enum(ETHICS_PROFILE_IDS);
export type EthicsProfileId = z.infer<typeof EthicsProfileIdSchema>;

/**
 * Privacy Tiers (1 = strictest air-gapped local model; 5 = consumer/free public endpoint).
 * Lower numeric value means stricter privacy controls.
 */
export const PrivacyTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export type PrivacyTier = z.infer<typeof PrivacyTierSchema>;

export const ComplexityTierSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
export type ComplexityTier = z.infer<typeof ComplexityTierSchema>;

export const MatterLifecycleStateSchema = z.enum([
  "intake_pending",
  "conflict_blocked",
  "active_research",
  "active_drafting",
  "red_team_review",
  "ethics_qa_gate",
  "awaiting_hitl_approval",
  "approved_for_delivery",
  "closed_archived",
]);
export type MatterLifecycleState = z.infer<typeof MatterLifecycleStateSchema>;

export const ExternalTargetActionSchema = z.enum([
  "external_client_delivery",
  "counterparty_redline",
  "demand_letter_dispatch",
  "court_or_regulator_filing",
  "contract_execution",
]);
export type ExternalTargetAction = z.infer<typeof ExternalTargetActionSchema>;

export const WorkspaceScopePatternSchema = z.enum([
  "public",
  "private:matter-*",
]);
export type WorkspaceScopePattern = z.infer<typeof WorkspaceScopePatternSchema>;

// ---------------------------------------------------------------------------
// 1. PracticeProfile
// ---------------------------------------------------------------------------

export const EscalationRuleSchema = z.object({
  trigger: z.string().min(1),
  approver_role: z.string().min(1),
  sla_hours: z.number().int().positive(),
});
export type EscalationRule = z.infer<typeof EscalationRuleSchema>;

export const PracticeProfileSchema = z.object({
  profile_version: z.literal("1.0.0"),
  persona: OperatingPersonaSchema,
  organization_name: z.string().min(1),
  primary_jurisdictions: z.array(z.string().min(1)).min(1),
  active_ethics_profiles: z.array(EthicsProfileIdSchema).min(1),
  default_privacy_tier_floor: PrivacyTierSchema,
  risk_posture: z.enum(["conservative", "balanced", "commercial_pragmatic"]),
  citation_style: z.enum([
    "jurisdiction_native",
    "bluebook",
    "oscola",
    "cn_court_standard",
  ]),
  escalation_matrix: z.array(EscalationRuleSchema),
  house_playbooks: z.array(z.string().min(1)),
  supervising_attorney_required: z.boolean(),
});
export type PracticeProfile = z.infer<typeof PracticeProfileSchema>;

// ---------------------------------------------------------------------------
// 2. RoleScopeManifest & Registry
// ---------------------------------------------------------------------------

export const RoleCategorySchema = z.enum([
  "governance",
  "practice_group",
  "support_research",
  "support_evidence",
  "adversarial_red_team",
  "independent_qa",
]);
export type RoleCategory = z.infer<typeof RoleCategorySchema>;

export const RoleScopeManifestSchema = z.object({
  role_id: FirmRoleIdSchema,
  display_name: z.string().min(1),
  category: RoleCategorySchema,
  practice_group: PracticeGroupIdSchema.optional(),
  always_spawn: z.boolean(),
  default_config_enabled: z.boolean(),
  allowed_lifecycle_states: z.array(MatterLifecycleStateSchema).min(1),
  allowed_workspace_scopes: z.array(WorkspaceScopePatternSchema),
  allowed_mcp_tools: z.array(z.string().min(1)),
  allowed_internal_actions: z.array(z.string().min(1)).min(1),
  permissions: z.object({
    can_emit_handoff: z.boolean(),
    can_read_blue_drafts: z.boolean(),
    can_write_blue_drafts: z.boolean(),
    can_modify_client_files: z.boolean(),
    can_append_red_team_ledger: z.boolean(),
    can_write_citation_ledger: z.boolean(),
    allow_public_network_egress: z.boolean(),
    requires_public_query_sanitization: z.boolean(),
    can_send_external: z.boolean(),
    hitl_required_for_external_effects: z.boolean(),
    can_override_ethics_qa: z.boolean(),
    can_bypass_conflict_check: z.boolean(),
    holds_unoverridable_fail_veto: z.boolean(),
  }),
  forbidden_actions: z.array(z.string().min(1)).min(1),
});
export type RoleScopeManifest = z.infer<typeof RoleScopeManifestSchema>;

export const RoleScopeRegistrySchema = z.object({
  schema_version: z.literal("1.0.0"),
  description: z.string().min(1),
  roles: z.array(RoleScopeManifestSchema).min(1),
});
export type RoleScopeRegistry = z.infer<typeof RoleScopeRegistrySchema>;

// ---------------------------------------------------------------------------
// 3. ConflictCheckRecord
// ---------------------------------------------------------------------------

export const ConflictRelationshipSchema = z.enum([
  "current_client",
  "former_client",
  "adverse_party",
  "affiliated_entity",
  "own_interest",
]);
export type ConflictRelationship = z.infer<typeof ConflictRelationshipSchema>;

export const ConflictSeveritySchema = z.enum([
  "disqualifying",
  "waivable_with_consent",
  "informational",
]);
export type ConflictSeverity = z.infer<typeof ConflictSeveritySchema>;

export const ConflictMatchSchema = z.object({
  existing_matter_id: z.string().min(1),
  matched_entity: z.string().min(1),
  incoming_entity: z.string().min(1),
  relationship: ConflictRelationshipSchema,
  severity: ConflictSeveritySchema,
  rule_reference: z.string().min(1),
  notes: z.string().optional(),
});
export type ConflictMatch = z.infer<typeof ConflictMatchSchema>;

export const ConflictReviewerAttestationSchema = z.object({
  reviewer_id: z.string().min(1),
  attested_at: z.string().regex(ISO_DATETIME_REGEX, {
    message: "attested_at must be an ISO-8601 UTC timestamp",
  }),
  waiver_ref: z.string().min(1).optional(),
  notes: z.string().optional(),
});
export type ConflictReviewerAttestation = z.infer<
  typeof ConflictReviewerAttestationSchema
>;

export const ConflictCheckRecordSchema = z.object({
  check_id: z.string().min(1),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  checked_at: z.string().regex(ISO_DATETIME_REGEX, {
    message: "checked_at must be an ISO-8601 UTC timestamp",
  }),
  client_entities: z.array(z.string().min(1)).min(1),
  adverse_entities: z.array(z.string().min(1)),
  related_parties: z.array(z.string().min(1)),
  matched_existing_matters: z.array(ConflictMatchSchema),
  status: z.enum(["cleared", "waiver_required", "blocked"]),
  ethics_profile_applied: EthicsProfileIdSchema,
  additional_ethics_profiles_applied: z.array(EthicsProfileIdSchema).optional(),
  reviewer_attestation: ConflictReviewerAttestationSchema.optional(),
});
export type ConflictCheckRecord = z.infer<typeof ConflictCheckRecordSchema>;

// ---------------------------------------------------------------------------
// 4. DeadlineRecord (aliased as DeadlineEntry for blueprint parity)
// ---------------------------------------------------------------------------

export const DeadlineCategorySchema = z.enum([
  "statute_of_limitations",
  "court_filing",
  "regulatory_response",
  "contract_renewal",
  "dsar_clock",
  "legal_hold_refresh",
]);
export type DeadlineCategory = z.infer<typeof DeadlineCategorySchema>;

export const DeadlineRecordSchema = z.object({
  deadline_id: z.string().min(1),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  title: z.string().min(1),
  category: DeadlineCategorySchema,
  jurisdiction: z.string().min(1),
  governing_authority_ref: z.string().min(1).optional(),
  trigger_event_date: z.string().regex(ISO_DATE_REGEX, {
    message: "trigger_event_date must be YYYY-MM-DD",
  }),
  due_date: z.string().regex(ISO_DATE_REGEX, {
    message: "due_date must be YYYY-MM-DD",
  }),
  confidence: z.enum([
    "verified_statutory",
    "estimated_needs_counsel_confirmation",
  ]),
  malpractice_critical: z.boolean(),
  owner: z.string(),
  status: z.enum(["open", "satisfied", "extended", "missed_escalated"]),
  notes: z.string().optional(),
});
export type DeadlineRecord = z.infer<typeof DeadlineRecordSchema>;
export const DeadlineEntrySchema = DeadlineRecordSchema;
export type DeadlineEntry = DeadlineRecord;

// ---------------------------------------------------------------------------
// 5. MissingFactRecord
// ---------------------------------------------------------------------------

export const MissingFactRecordSchema = z.object({
  fact_id: z.string().min(1),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  question: z.string().min(1),
  impact_level: z.enum(["dispositive", "material", "contextual"]),
  affected_elements: z.array(z.string().min(1)).min(1),
  requested_from: z.string().min(1),
  status: z.enum(["open", "assumed_pending_confirmation", "resolved"]),
  working_assumption: z.string().optional(),
  resolved_value: z.string().optional(),
  resolved_evidence_ref: z.string().optional(),
  created_at: z.string().regex(ISO_DATETIME_REGEX),
  resolved_at: z.string().regex(ISO_DATETIME_REGEX).optional(),
});
export type MissingFactRecord = z.infer<typeof MissingFactRecordSchema>;

// ---------------------------------------------------------------------------
// 6. EvidenceMatrixRow (Companion Fact/Burden/Evidence Contract)
// ---------------------------------------------------------------------------

export const EvidenceMatrixRowSchema = z.object({
  element_id: z.string().min(1),
  claim_or_defense: z.string().min(1),
  statutory_or_doctrinal_element: z.string().min(1),
  authority_ref: z.string().min(1),
  burden_of_proof: z.enum(["client", "opposing_party", "shared_shifting"]),
  standard_of_proof: z.enum([
    "preponderance",
    "clear_and_convincing",
    "beyond_reasonable_doubt",
    "high_probability_cn",
    "administrative_record",
  ]),
  factual_proposition: z.string().min(1),
  supporting_exhibits: z.array(
    z.object({
      evidence_ref: z.string().min(1),
      exhibit_type: z.enum([
        "documentary",
        "electronic",
        "testimonial",
        "expert",
        "public_record",
      ]),
      admissibility_risks: z.array(z.string()),
      credibility_notes: z.string(),
    }),
  ),
  inference_chain: z
    .object({
      fact: z.string().min(1),
      generalization: z.string().min(1),
      especially_when: z.string().min(1),
      except_when: z.string().min(1),
    })
    .optional(),
  gap_status: z.enum([
    "sufficient",
    "corroboration_needed",
    "critical_gap",
    "contradicted",
  ]),
});
export type EvidenceMatrixRow = z.infer<typeof EvidenceMatrixRowSchema>;

// ---------------------------------------------------------------------------
// 7. RedTeamLedgerEntry (SHA-256 Hash-Chained Adversarial Ledger)
// ---------------------------------------------------------------------------

export const RedTeamLensSchema = z.enum([
  "opposing_counsel",
  "judicial_skeptic",
  "exception_proviso_hunter",
  "failure_mode",
]);
export type RedTeamLens = z.infer<typeof RedTeamLensSchema>;

export const RedTeamSeveritySchema = z.enum([
  "fatal_blocker",
  "major_vulnerability",
  "moderate_risk",
  "minor_polish",
]);
export type RedTeamSeverity = z.infer<typeof RedTeamSeveritySchema>;

export const RedTeamVerdictSchema = z.enum([
  "survives",
  "needs_fix",
  "struck",
]);
export type RedTeamVerdict = z.infer<typeof RedTeamVerdictSchema>;

export const RedTeamLedgerEntrySchema = z.object({
  sequence: z.number().int().nonnegative(),
  round: z.number().int().positive(),
  finding_id: z.string().min(1),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  position_id: z.string().min(1),
  recorded_at: z.string().regex(ISO_DATETIME_REGEX),
  lens: RedTeamLensSchema,
  severity: RedTeamSeveritySchema,
  verdict: RedTeamVerdictSchema,
  attack_summary: z.string().min(1),
  adverse_authority_refs: z.array(z.string().min(1)),
  hypothetical_stress_test: z.string().min(1).optional(),
  required_substantive_cure: z.string().min(1),
  supersedes_finding_id: z.string().min(1).optional(),
  prev_hash: z.string().regex(SHA256_HEX_REGEX),
  row_hash: z.string().regex(SHA256_HEX_REGEX),
});
export type RedTeamLedgerEntry = z.infer<typeof RedTeamLedgerEntrySchema>;

// ---------------------------------------------------------------------------
// 8. HitlApprovalToken (G4 Exact Artifact Scope-Hash Approval)
// ---------------------------------------------------------------------------

export const HitlApprovalTokenSchema = z.object({
  token_id: z.string().min(1),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  target_action: ExternalTargetActionSchema,
  artifact_label: z.string().min(1),
  approved_by_human_id: z.string().min(1),
  approved_by_role: z.string().min(1),
  approved_at: z.string().regex(ISO_DATETIME_REGEX),
  expires_at: z.string().regex(ISO_DATETIME_REGEX).optional(),
  scope_hash: z.string().regex(SHA256_HEX_REGEX, {
    message: "scope_hash must be a 64-character lowercase SHA-256 hex digest",
  }),
  notes: z.string().optional(),
});
export type HitlApprovalToken = z.infer<typeof HitlApprovalTokenSchema>;

// ---------------------------------------------------------------------------
// 9. FormalOpinionDisclosureHeader (G6 Mandatory Disclosure Contract)
// ---------------------------------------------------------------------------

export const CitationVerificationSummarySchema = z
  .object({
    total_cited: z.number().int().nonnegative(),
    all_deterministic_axes_passed: z.number().int().nonnegative(),
    partial_or_caveated: z.number().int().nonnegative(),
    unresolved_or_mismatch: z.number().int().nonnegative(),
    proposition_support_assessed_by: z.literal(
      "counsel_l4_qa_with_evidence_trace",
    ),
  })
  .refine(
    (v) =>
      v.all_deterministic_axes_passed +
        v.partial_or_caveated +
        v.unresolved_or_mismatch ===
      v.total_cited,
    {
      message:
        "citation_verification_summary axis counts must sum exactly to total_cited",
    },
  );
export type CitationVerificationSummary = z.infer<
  typeof CitationVerificationSummarySchema
>;

export const FormalOpinionDisclosureHeaderSchema = z.object({
  work_product_notice: z.literal(WORK_PRODUCT_NOTICE),
  applicable_jurisdictions: z.array(z.string().min(1)).min(1),
  legal_traditions: z.array(LegalTraditionSchema).min(1),
  research_as_of_date: z.string().regex(ISO_DATE_REGEX, {
    message: "research_as_of_date must be YYYY-MM-DD",
  }),
  factual_assumptions: z.array(z.string().min(1)).min(1),
  missing_facts_affecting_conclusion: z.array(z.string().min(1)),
  citation_verification_summary: CitationVerificationSummarySchema,
  open_verification_items: z.array(z.string().min(1)),
  hitl_approval_status: z.enum([
    "not_required_internal_research",
    "pending_attorney_approval",
    "approved_by_licensed_counsel",
  ]),
  ethics_profiles_checked: z.array(EthicsProfileIdSchema).min(1),
});
export type FormalOpinionDisclosureHeader = z.infer<
  typeof FormalOpinionDisclosureHeaderSchema
>;

// ---------------------------------------------------------------------------
// 10. MatterRecord
// ---------------------------------------------------------------------------

export const BudgetCapsSchema = z.object({
  max_steps: z.number().int().positive(),
  max_red_team_rounds: z.number().int().positive(),
  max_tool_calls: z.number().int().positive(),
});
export type BudgetCaps = z.infer<typeof BudgetCapsSchema>;

export const MatterApprovalGateSchema = z.object({
  required: z.boolean(),
  target_action: ExternalTargetActionSchema,
  token: HitlApprovalTokenSchema.optional(),
});
export type MatterApprovalGate = z.infer<typeof MatterApprovalGateSchema>;

export const PrivateDocumentRecordSchema = z.object({
  evidence_ref: z.string().regex(/^ev_[a-f0-9]{48}$/, {
    message: "evidence_ref must be a 192-bit opaque handle (ev_<48 hex chars>)",
  }),
  matter_id: z.string().regex(MATTER_ID_REGEX),
  workspace_scope: z.string().regex(PRIVATE_MATTER_SCOPE_REGEX),
  title: z.string().min(1),
  doc_type: z.enum([
    "contract",
    "correspondence",
    "pleading",
    "interview_note",
    "exhibit",
    "internal_memo",
    "legal_hold",
  ]),
  content_sha256: z.string().regex(SHA256_HEX_REGEX),
  ingested_at: z.string().regex(ISO_DATETIME_REGEX),
});
export type PrivateDocumentRecord = z.infer<typeof PrivateDocumentRecordSchema>;

export const MatterRecordSchema = z
  .object({
    matter_id: z.string().regex(MATTER_ID_REGEX),
    workspace_scope: z.string().regex(PRIVATE_MATTER_SCOPE_REGEX),
    title: z.string().min(1),
    persona: OperatingPersonaSchema,
    complexity_tier: ComplexityTierSchema,
    state: MatterLifecycleStateSchema,
    jurisdictions: z.array(z.string().min(1)).min(1),
    active_ethics_profiles: z.array(EthicsProfileIdSchema).min(1),
    selected_practice_groups: z.array(PracticeGroupIdSchema).min(1).max(4),
    privacy_tier_floor: PrivacyTierSchema,
    privileged: z.boolean(),
    contains_pipl_important_data: z.boolean().default(false),
    contains_gdpr_special_category: z.boolean().default(false),
    contains_state_secrets: z.boolean().default(false),
    client_entities: z.array(z.string().min(1)).min(1),
    adverse_entities: z.array(z.string().min(1)),
    related_parties: z.array(z.string().min(1)),
    conflict_check: ConflictCheckRecordSchema.optional(),
    deadlines: z.array(DeadlineRecordSchema),
    missing_facts: z.array(MissingFactRecordSchema),
    private_documents: z.array(PrivateDocumentRecordSchema),
    evidence_pack_hash: z.string().regex(SHA256_HEX_REGEX).optional(),
    red_team_rounds: z.number().int().nonnegative(),
    budget_caps: BudgetCapsSchema,
    approval_gate: MatterApprovalGateSchema.optional(),
    created_at: z.string().regex(ISO_DATETIME_REGEX),
    updated_at: z.string().regex(ISO_DATETIME_REGEX),
  })
  .refine(
    (m) => m.workspace_scope === `private:matter-${m.matter_id}`,
    {
      message:
        'workspace_scope must strictly equal "private:matter-<matter_id>" (1:1 isolation invariant)',
    },
  );
export type MatterRecord = z.infer<typeof MatterRecordSchema>;

// ---------------------------------------------------------------------------
// 11. EthicsProfile (4 Strictly Separated Jurisdiction Profiles)
// ---------------------------------------------------------------------------

export const EthicsAuthorityCitationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  provisions: z.array(z.string().min(1)).min(1),
  summary: z.string().min(1),
});
export type EthicsAuthorityCitation = z.infer<
  typeof EthicsAuthorityCitationSchema
>;

export const EthicsProfileSchema = z.object({
  schema_version: z.literal("1.0.0"),
  profile_id: EthicsProfileIdSchema,
  display_name: z.string().min(1),
  applies_globally: z.literal(false),
  jurisdiction_codes: z.array(z.string().min(1)).min(1),
  legal_tradition: LegalTraditionSchema,
  primary_authorities: z.array(EthicsAuthorityCitationSchema).min(1),
  competence_and_ai_supervision: z.object({
    independent_verification_required: z.literal(true),
    supervising_licensed_counsel_required_for_external_advice: z.literal(true),
    rules: z.array(z.string().min(1)).min(1),
  }),
  confidentiality_and_data_sovereignty: z.object({
    privileged_matter_max_privacy_tier: PrivacyTierSchema,
    special_protected_data_max_privacy_tier: PrivacyTierSchema,
    informed_consent_required_for_non_zdr_ai: z.boolean(),
    cross_border_transfer_restricted: z.boolean(),
    cross_border_transfer_rules: z.array(z.string().min(1)),
    rules: z.array(z.string().min(1)).min(1),
  }),
  conflict_rules: z.object({
    same_matter_dual_representation: z.literal("disqualifying"),
    own_interest_conflict: z.enum(["disqualifying", "waivable_with_consent"]),
    current_client_direct_adversity: z.enum([
      "disqualifying",
      "waivable_with_consent",
    ]),
    former_client_substantially_related: z.enum([
      "disqualifying",
      "waivable_with_consent",
    ]),
    affiliated_entity_default: z.enum([
      "disqualifying",
      "waivable_with_consent",
      "informational",
    ]),
    written_informed_consent_required_for_waiver: z.literal(true),
    rule_references: z.array(z.string().min(1)).min(1),
  }),
  candor_and_filing_rules: z.object({
    zero_fabricated_authorities: z.literal(true),
    zero_unresolved_citations_for_filing: z.literal(true),
    fee_transparency_rules: z.array(z.string().min(1)).min(1),
    rule_references: z.array(z.string().min(1)).min(1),
  }),
  unauthorized_practice_and_identity: z.object({
    reserved_activities_notice: z.string().min(1),
    prohibited_credential_claims: z.array(z.string().min(1)).min(1),
    rule_references: z.array(z.string().min(1)).min(1),
  }),
  special_privilege_boundaries: z.array(
    z.object({
      id: z.string().min(1),
      authority: z.string().min(1),
      applies_when: z.string().min(1),
      warning: z.string().min(1),
    }),
  ),
});
export type EthicsProfile = z.infer<typeof EthicsProfileSchema>;

// ---------------------------------------------------------------------------
// 12. Agent Skill Frontmatter Schema (for validate-skills.ts)
// ---------------------------------------------------------------------------

export const SkillTierSchema = z.enum(["L1", "L2", "L3", "L4", "L5"]);
export type SkillTier = z.infer<typeof SkillTierSchema>;

export const SkillOwnerRoleSchema = z.union([
  FirmRoleIdSchema,
  z.literal("practice_group"),
]);
export type SkillOwnerRole = z.infer<typeof SkillOwnerRoleSchema>;

export const SkillFrontmatterSchema = z.object({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: "Skill name must be kebab-case",
  }),
  tier: SkillTierSchema,
  version: z.string().regex(/^\d+\.\d+\.\d+$/, {
    message: "Skill version must be semver (e.g. 1.0.0)",
  }),
  description: z.string().min(1).optional(),
  owner_role: SkillOwnerRoleSchema,
  supported_traditions: z.array(LegalTraditionSchema).min(1),
  minimum_privacy_tier: PrivacyTierSchema,
  required_mcp_tools: z.array(ProjectAMcpToolSchema),
  hitl_gate_required: z.boolean(),
  reads_practice_profile: z.boolean(),
});
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;
