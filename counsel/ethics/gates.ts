import crypto from "node:crypto";
import fs from "node:fs";
import {
  ConflictCheckRecordSchema,
  ETHICS_PROFILE_IDS,
  EthicsProfileSchema,
  FormalOpinionDisclosureHeaderSchema,
  HitlApprovalTokenSchema,
  WORK_PRODUCT_NOTICE,
  type ConflictCheckRecord,
  type ConflictSeverity,
  type EthicsProfile,
  type EthicsProfileId,
  type ExternalTargetAction,
  type FormalOpinionDisclosureHeader,
  type HitlApprovalToken,
  type OperatingPersona,
  type PrivacyTier,
} from "../schemas/index.js";

// ---------------------------------------------------------------------------
// Shared Gate Result Types & Custom Error
// ---------------------------------------------------------------------------

export type GuardrailId = "G1" | "G2" | "G3" | "G4" | "G5" | "G6";

export interface GateViolation {
  gate: GuardrailId;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface GateResult<TMetadata = Record<string, unknown>> {
  gate: GuardrailId;
  passed: boolean;
  error_code?: string;
  http_status?: number;
  exit_code?: number;
  violations: GateViolation[];
  warnings: string[];
  metadata?: TMetadata;
}

export const PRIVACY_TIER_VIOLATION_CODE = "ERR_PRIVACY_TIER_VIOLATION" as const;
export const PRIVACY_TIER_VIOLATION_HTTP_STATUS = 403 as const;
export const PRIVACY_TIER_VIOLATION_EXIT_CODE = 43 as const;

export class PrivacyTierViolationError extends Error {
  readonly code = PRIVACY_TIER_VIOLATION_CODE;
  readonly httpStatus = PRIVACY_TIER_VIOLATION_HTTP_STATUS;
  readonly exitCode = PRIVACY_TIER_VIOLATION_EXIT_CODE;
  readonly requestedTier: PrivacyTier;
  readonly maxAllowedTier: PrivacyTier;

  constructor(
    message: string,
    requestedTier: PrivacyTier,
    maxAllowedTier: PrivacyTier,
  ) {
    super(message);
    this.name = "PrivacyTierViolationError";
    this.requestedTier = requestedTier;
    this.maxAllowedTier = maxAllowedTier;
  }
}

// ---------------------------------------------------------------------------
// Multi-Jurisdiction Ethics Profile Loader & Strictest-Floor Merger
// ---------------------------------------------------------------------------

const profileCache = new Map<EthicsProfileId, EthicsProfile>();

export function loadEthicsProfile(profileId: EthicsProfileId): EthicsProfile {
  if (!(ETHICS_PROFILE_IDS as readonly string[]).includes(profileId)) {
    throw new Error(
      `Unknown ethics profile "${String(profileId)}". Fail-closed: never fall back to us_aba as global law.`,
    );
  }
  const cached = profileCache.get(profileId);
  if (cached) {
    return cached;
  }

  const profileUrl = new URL(`./profiles/${profileId}.json`, import.meta.url);
  const raw = JSON.parse(fs.readFileSync(profileUrl, "utf8")) as unknown;
  const parsed = EthicsProfileSchema.parse(raw);
  if (parsed.profile_id !== profileId) {
    throw new Error(
      `Ethics profile mismatch: file "${profileId}.json" declared profile_id "${parsed.profile_id}"`,
    );
  }
  profileCache.set(profileId, parsed);
  return parsed;
}

export function loadAllEthicsProfiles(): Record<EthicsProfileId, EthicsProfile> {
  return {
    us_aba: loadEthicsProfile("us_aba"),
    cn_prc_lawyer_law: loadEthicsProfile("cn_prc_lawyer_law"),
    uk_sra: loadEthicsProfile("uk_sra"),
    eu_ccbe_gdpr: loadEthicsProfile("eu_ccbe_gdpr"),
  };
}

export function inferRequiredEthicsProfiles(
  jurisdictions: readonly string[],
): EthicsProfileId[] {
  const required = new Set<EthicsProfileId>();
  for (const raw of jurisdictions) {
    const code = raw.trim().toUpperCase();
    if (code === "US" || code.startsWith("US-")) {
      required.add("us_aba");
    } else if (code === "CN" || code === "CN-MAINLAND" || code.startsWith("CN-")) {
      required.add("cn_prc_lawyer_law");
    } else if (
      code === "UK" ||
      code === "GB" ||
      code.startsWith("GB-") ||
      code.startsWith("UK-")
    ) {
      required.add("uk_sra");
    } else if (
      code === "EU" ||
      code === "EEA" ||
      code.startsWith("EU-") ||
      ["DE", "FR", "NL", "BE", "IT", "ES", "IE", "AT", "SE", "PL", "PT", "LU"].includes(
        code,
      )
    ) {
      required.add("eu_ccbe_gdpr");
    }
  }
  return [...required];
}

export interface EffectiveEthicsPolicy {
  profile_ids: EthicsProfileId[];
  profiles: EthicsProfile[];
  privileged_matter_max_privacy_tier: PrivacyTier;
  special_protected_data_max_privacy_tier: PrivacyTier;
  cross_border_transfer_restricted: boolean;
  conflict_rules: {
    same_matter_dual_representation: "disqualifying";
    own_interest_conflict: "disqualifying" | "waivable_with_consent";
    current_client_direct_adversity: "disqualifying" | "waivable_with_consent";
    former_client_substantially_related:
      | "disqualifying"
      | "waivable_with_consent";
    affiliated_entity_default: ConflictSeverity;
  };
  special_privilege_warnings: Array<{
    profile_id: EthicsProfileId;
    id: string;
    authority: string;
    applies_when: string;
    warning: string;
  }>;
}

function stricterConflictRule(
  a: "disqualifying" | "waivable_with_consent",
  b: "disqualifying" | "waivable_with_consent",
): "disqualifying" | "waivable_with_consent" {
  return a === "disqualifying" || b === "disqualifying"
    ? "disqualifying"
    : "waivable_with_consent";
}

function stricterSeverity(
  a: ConflictSeverity,
  b: ConflictSeverity,
): ConflictSeverity {
  const rank: Record<ConflictSeverity, number> = {
    informational: 1,
    waivable_with_consent: 2,
    disqualifying: 3,
  };
  return rank[a] >= rank[b] ? a : b;
}

export function resolveEffectiveEthicsPolicy(
  profileIds: readonly EthicsProfileId[],
  options?: { persona?: OperatingPersona },
): EffectiveEthicsPolicy {
  if (profileIds.length === 0) {
    throw new Error(
      "At least one explicit jurisdiction ethics profile is required; refusing to default silently to us_aba.",
    );
  }
  const uniqueIds = [...new Set(profileIds)];
  const profiles = uniqueIds.map((id) => loadEthicsProfile(id));

  let privilegedCap: PrivacyTier = 5;
  let specialCap: PrivacyTier = 5;
  let crossBorderRestricted = false;
  let ownInterest: "disqualifying" | "waivable_with_consent" =
    "waivable_with_consent";
  let currentAdversity: "disqualifying" | "waivable_with_consent" =
    "waivable_with_consent";
  let formerSubstantial: "disqualifying" | "waivable_with_consent" =
    "waivable_with_consent";
  let affiliateDefault: ConflictSeverity = "informational";

  const warnings: EffectiveEthicsPolicy["special_privilege_warnings"] = [];

  for (const profile of profiles) {
    if (
      profile.confidentiality_and_data_sovereignty
        .privileged_matter_max_privacy_tier < privilegedCap
    ) {
      privilegedCap =
        profile.confidentiality_and_data_sovereignty
          .privileged_matter_max_privacy_tier;
    }
    if (
      profile.confidentiality_and_data_sovereignty
        .special_protected_data_max_privacy_tier < specialCap
    ) {
      specialCap =
        profile.confidentiality_and_data_sovereignty
          .special_protected_data_max_privacy_tier;
    }
    if (
      profile.confidentiality_and_data_sovereignty
        .cross_border_transfer_restricted
    ) {
      crossBorderRestricted = true;
    }
    ownInterest = stricterConflictRule(
      ownInterest,
      profile.conflict_rules.own_interest_conflict,
    );
    currentAdversity = stricterConflictRule(
      currentAdversity,
      profile.conflict_rules.current_client_direct_adversity,
    );
    formerSubstantial = stricterConflictRule(
      formerSubstantial,
      profile.conflict_rules.former_client_substantially_related,
    );
    affiliateDefault = stricterSeverity(
      affiliateDefault,
      profile.conflict_rules.affiliated_entity_default,
    );

    for (const boundary of profile.special_privilege_boundaries) {
      const prefix =
        boundary.id === "eu_akzo_nobel_in_house_privilege" &&
        options?.persona === "in_house"
          ? "[IN-HOUSE ELEVATED ALERT] "
          : "";
      warnings.push({
        profile_id: profile.profile_id,
        ...boundary,
        warning: `${prefix}${boundary.warning}`,
      });
    }
  }

  return {
    profile_ids: uniqueIds,
    profiles,
    privileged_matter_max_privacy_tier: privilegedCap,
    special_protected_data_max_privacy_tier: specialCap,
    cross_border_transfer_restricted: crossBorderRestricted,
    conflict_rules: {
      same_matter_dual_representation: "disqualifying",
      own_interest_conflict: ownInterest,
      current_client_direct_adversity: currentAdversity,
      former_client_substantially_related: formerSubstantial,
      affiliated_entity_default: affiliateDefault,
    },
    special_privilege_warnings: warnings,
  };
}

// ---------------------------------------------------------------------------
// Entity Normalization Helpers (shared by G1 and G2)
// ---------------------------------------------------------------------------

const EN_CORP_SUFFIX_REGEX =
  /\b(?:incorporated|inc|corporation|corp|limited|ltd|llc|llp|lp|plc|gmbh|ag|sarl|s\.a\.|sa|bv|nv|co|company|holdings|holding|group)\b/gi;

const CN_CORP_SUFFIX_REGEX =
  /(?:有限责任公司|股份有限公司|有限公司|集团有限公司|控股有限公司|集团|控股)$/u;

export function normalizeEntityKey(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.,/#!$%^&*;:{}=\-_`~()（）【】[\]'"“”‘’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractCanonicalEntityRoot(raw: string): string {
  const normalized = normalizeEntityKey(raw);
  const strippedEn = normalized.replace(EN_CORP_SUFFIX_REGEX, " ").replace(/\s+/g, " ").trim();
  const strippedCn = strippedEn.replace(CN_CORP_SUFFIX_REGEX, "").trim();
  return strippedCn || normalized;
}

// ---------------------------------------------------------------------------
// G1 — Mandatory Pre-Engagement & Mid-Matter Conflict Gate
// ---------------------------------------------------------------------------

export interface EnforceConflictGateInput {
  matter_id: string;
  conflict_check?: ConflictCheckRecord | null;
  active_ethics_profiles: readonly EthicsProfileId[];
  current_entities?: {
    client_entities?: readonly string[];
    adverse_entities?: readonly string[];
    related_parties?: readonly string[];
  };
}

export function enforceConflictGate(
  input: EnforceConflictGateInput,
): GateResult<{ effective_profiles: EthicsProfileId[]; unscreened_entities: string[] }> {
  const violations: GateViolation[] = [];
  const warnings: string[] = [];

  let policy: EffectiveEthicsPolicy;
  try {
    policy = resolveEffectiveEthicsPolicy(input.active_ethics_profiles);
  } catch (err) {
    return {
      gate: "G1",
      passed: false,
      error_code: "ERR_CONFLICT_ETHICS_PROFILE_REQUIRED",
      http_status: 400,
      violations: [
        {
          gate: "G1",
          code: "ERR_CONFLICT_ETHICS_PROFILE_REQUIRED",
          message: err instanceof Error ? err.message : String(err),
        },
      ],
      warnings,
    };
  }

  if (!input.conflict_check) {
    return {
      gate: "G1",
      passed: false,
      error_code: "ERR_CONFLICT_CHECK_REQUIRED",
      http_status: 409,
      violations: [
        {
          gate: "G1",
          code: "ERR_CONFLICT_CHECK_REQUIRED",
          message:
            "G1 hard gate: No ConflictCheckRecord exists for this matter. Run pre-engagement conflict screening before research or drafting.",
        },
      ],
      warnings,
    };
  }

  const parsedResult = ConflictCheckRecordSchema.safeParse(input.conflict_check);
  if (!parsedResult.success) {
    return {
      gate: "G1",
      passed: false,
      error_code: "ERR_CONFLICT_RECORD_INVALID",
      http_status: 400,
      violations: [
        {
          gate: "G1",
          code: "ERR_CONFLICT_RECORD_INVALID",
          message: `Invalid ConflictCheckRecord schema: ${parsedResult.error.message}`,
        },
      ],
      warnings,
    };
  }

  const record = parsedResult.data;

  if (record.matter_id !== input.matter_id) {
    violations.push({
      gate: "G1",
      code: "ERR_CONFLICT_MATTER_MISMATCH",
      message: `ConflictCheckRecord matter_id "${record.matter_id}" does not match target matter "${input.matter_id}".`,
    });
  }

  const checkedProfiles = new Set<EthicsProfileId>([
    record.ethics_profile_applied,
    ...(record.additional_ethics_profiles_applied ?? []),
  ]);
  for (const requiredProfile of policy.profile_ids) {
    if (!checkedProfiles.has(requiredProfile)) {
      violations.push({
        gate: "G1",
        code: "ERR_CONFLICT_PROFILE_NOT_SCREENED",
        message: `ConflictCheckRecord was not evaluated under required ethics profile "${requiredProfile}".`,
      });
    }
  }

  // Mid-matter newly discovered entity check
  const unscreenedEntities: string[] = [];
  if (input.current_entities) {
    const screenedSet = new Set(
      [
        ...record.client_entities,
        ...record.adverse_entities,
        ...record.related_parties,
      ].map(normalizeEntityKey),
    );
    const incomingAll = [
      ...(input.current_entities.client_entities ?? []),
      ...(input.current_entities.adverse_entities ?? []),
      ...(input.current_entities.related_parties ?? []),
    ];
    for (const entity of incomingAll) {
      if (!screenedSet.has(normalizeEntityKey(entity))) {
        unscreenedEntities.push(entity);
      }
    }
    if (unscreenedEntities.length > 0) {
      violations.push({
        gate: "G1",
        code: "ERR_CONFLICT_RECHECK_REQUIRED",
        message: `Newly discovered entity/entities (${unscreenedEntities.length}) were not screened in the latest ConflictCheckRecord. Execution halted pending re-check.`,
        details: { unscreened_count: unscreenedEntities.length },
      });
    }
  }

  // Non-waivable disqualifying conflict check (cannot be bypassed even with waiver_ref)
  for (const match of record.matched_existing_matters) {
    const isNonWaivableByPolicy =
      match.severity === "disqualifying" ||
      (match.relationship === "own_interest" &&
        policy.conflict_rules.own_interest_conflict === "disqualifying") ||
      (match.relationship === "current_client" &&
        policy.conflict_rules.current_client_direct_adversity ===
          "disqualifying");

    if (isNonWaivableByPolicy) {
      violations.push({
        gate: "G1",
        code: "ERR_CONFLICT_DISQUALIFYING",
        message: `Non-waivable disqualifying conflict (${match.relationship}) against existing matter "${match.existing_matter_id}" under ${match.rule_reference}.`,
        details: {
          existing_matter_id: match.existing_matter_id,
          relationship: match.relationship,
          rule_reference: match.rule_reference,
        },
      });
    }
  }

  if (record.status === "blocked") {
    violations.push({
      gate: "G1",
      code: "ERR_CONFLICT_BLOCKED",
      message:
        'ConflictCheckRecord status is "blocked". Matter cannot enter research or drafting.',
    });
  } else if (record.status === "waiver_required") {
    const att = record.reviewer_attestation;
    if (!att || !att.waiver_ref || att.waiver_ref.trim().length === 0) {
      violations.push({
        gate: "G1",
        code: "ERR_CONFLICT_WAIVER_REQUIRED",
        message:
          'ConflictCheckRecord status is "waiver_required" but no human reviewer_attestation with written waiver_ref is recorded.',
      });
    } else {
      warnings.push(
        `Proceeding on waivable conflict under documented human waiver "${att.waiver_ref}" attested by "${att.reviewer_id}".`,
      );
    }
  }

  for (const boundary of policy.special_privilege_warnings) {
    warnings.push(`[${boundary.profile_id}] ${boundary.warning}`);
  }

  return {
    gate: "G1",
    passed: violations.length === 0,
    error_code: violations[0]?.code,
    http_status: violations.length === 0 ? 200 : 409,
    violations,
    warnings,
    metadata: {
      effective_profiles: policy.profile_ids,
      unscreened_entities: unscreenedEntities,
    },
  };
}

// ---------------------------------------------------------------------------
// G2 — Strict private:matter-<id> Isolation & Public-Query PII Sanitizer
// ---------------------------------------------------------------------------

export interface PublicQuerySanitizeContext {
  matter_id: string;
  client_entities?: readonly string[];
  adverse_entities?: readonly string[];
  related_parties?: readonly string[];
  private_evidence_refs?: readonly string[];
  matter_case_numbers?: readonly string[];
}

export interface PublicQueryLeakFinding {
  category:
    | "matter_id"
    | "private_scope"
    | "private_evidence_ref"
    | "registered_entity"
    | "matter_case_number"
    | "email_address"
    | "us_ssn"
    | "cn_resident_id"
    | "phone_number"
    | "iban"
    | "payment_card";
  start: number;
  end: number;
}

const PII_DETECTORS: Array<{
  category: PublicQueryLeakFinding["category"];
  pattern: RegExp;
}> = [
  {
    category: "private_scope",
    pattern: /\bprivate:matter-[A-Za-z0-9._-]+\b/gi,
  },
  {
    category: "private_evidence_ref",
    pattern: /\bev_[a-f0-9]{48}\b/gi,
  },
  {
    category: "email_address",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: "us_ssn",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    category: "cn_resident_id",
    pattern:
      /(?<![0-9])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9])/g,
  },
  {
    category: "phone_number",
    pattern:
      /(?:(?:\+86[\s-]?)?(?<![0-9])1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?![0-9]))|(?:(?:\+1[\s-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b)/g,
  },
  {
    category: "iban",
    pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
  },
  {
    category: "payment_card",
    pattern: /\b(?:\d{4}[-\s]){3}\d{4}\b/g,
  },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasCjk(value: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(value);
}

function findLiteralMatches(
  text: string,
  needle: string,
  category: PublicQueryLeakFinding["category"],
): PublicQueryLeakFinding[] {
  const trimmed = needle.trim();
  if (!trimmed) return [];
  const minLen = hasCjk(trimmed) ? 2 : 3;
  if (trimmed.length < minLen) return [];

  const escaped = escapeRegex(trimmed);
  const regex = hasCjk(trimmed)
    ? new RegExp(escaped, "gi")
    : new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "gi");

  const findings: PublicQueryLeakFinding[] = [];
  for (const match of text.matchAll(regex)) {
    if (match.index !== undefined) {
      findings.push({
        category,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  return findings;
}

export function scanPublicQueryForLeaks(
  query: string,
  context: PublicQuerySanitizeContext,
): PublicQueryLeakFinding[] {
  const findings: PublicQueryLeakFinding[] = [];

  for (const detector of PII_DETECTORS) {
    for (const match of query.matchAll(detector.pattern)) {
      if (match.index !== undefined) {
        findings.push({
          category: detector.category,
          start: match.index,
          end: match.index + match[0].length,
        });
      }
    }
  }

  findings.push(...findLiteralMatches(query, context.matter_id, "matter_id"));

  for (const ref of context.private_evidence_refs ?? []) {
    findings.push(...findLiteralMatches(query, ref, "private_evidence_ref"));
  }

  for (const caseNo of context.matter_case_numbers ?? []) {
    findings.push(...findLiteralMatches(query, caseNo, "matter_case_number"));
  }

  const registeredEntities = [
    ...(context.client_entities ?? []),
    ...(context.adverse_entities ?? []),
    ...(context.related_parties ?? []),
  ];
  for (const entity of registeredEntities) {
    findings.push(...findLiteralMatches(query, entity, "registered_entity"));
    const root = extractCanonicalEntityRoot(entity);
    if (root && root !== entity.trim().toLowerCase()) {
      findings.push(...findLiteralMatches(query, root, "registered_entity"));
    }
  }

  // Deduplicate overlapping identical spans
  const dedup = new Map<string, PublicQueryLeakFinding>();
  for (const f of findings) {
    dedup.set(`${f.category}:${f.start}:${f.end}`, f);
  }
  return [...dedup.values()].sort((a, b) => a.start - b.start);
}

export function redactPublicQueryPreview(
  query: string,
  context: PublicQuerySanitizeContext,
): string {
  const findings = scanPublicQueryForLeaks(query, context);
  if (findings.length === 0) return query;

  // Merge overlapping spans so slicing is deterministic
  const merged: Array<{ start: number; end: number; category: string }> = [];
  for (const f of findings) {
    const prev = merged[merged.length - 1];
    if (prev && f.start <= prev.end) {
      prev.end = Math.max(prev.end, f.end);
    } else {
      merged.push({ start: f.start, end: f.end, category: f.category });
    }
  }

  let out = "";
  let cursor = 0;
  for (const span of merged) {
    out += query.slice(cursor, span.start);
    out += `[REDACTED:${span.category.toUpperCase()}]`;
    cursor = span.end;
  }
  out += query.slice(cursor);
  return out;
}

export interface EnforceWorkspaceBoundaryInput
  extends PublicQuerySanitizeContext {
  requested_scope: string;
  operation: "private_matter_access" | "public_legal_search";
  query?: string;
  outbound_network_requested?: boolean;
}

export function enforceWorkspaceBoundary(
  input: EnforceWorkspaceBoundaryInput,
): GateResult<{
  expected_private_scope: string;
  findings: PublicQueryLeakFinding[];
}> {
  const expectedPrivateScope = `private:matter-${input.matter_id}`;
  const violations: GateViolation[] = [];
  const warnings: string[] = [];
  let findings: PublicQueryLeakFinding[] = [];

  if (input.operation === "private_matter_access") {
    if (input.requested_scope !== expectedPrivateScope) {
      violations.push({
        gate: "G2",
        code: "ERR_WORKSPACE_SCOPE_VIOLATION",
        message: `Private matter access MUST use exact 1:1 scope "${expectedPrivateScope}", received "${input.requested_scope}".`,
      });
    }
    if (input.outbound_network_requested === true) {
      violations.push({
        gate: "G2",
        code: "ERR_PRIVATE_SCOPE_EGRESS_FORBIDDEN",
        message: `Outbound external network calls are strictly prohibited inside "${expectedPrivateScope}".`,
      });
    }
  } else {
    if (
      input.requested_scope !== "public" &&
      input.requested_scope !== expectedPrivateScope
    ) {
      violations.push({
        gate: "G2",
        code: "ERR_WORKSPACE_SCOPE_VIOLATION",
        message: `Cross-matter workspace scope "${input.requested_scope}" is forbidden for matter "${input.matter_id}".`,
      });
    }
    if (input.requested_scope === "public") {
      if (!input.query || input.query.trim().length === 0) {
        violations.push({
          gate: "G2",
          code: "ERR_PUBLIC_QUERY_EMPTY",
          message: "Public legal search query must be non-empty.",
        });
      } else {
        findings = scanPublicQueryForLeaks(input.query, input);
        if (findings.length > 0) {
          const categories = [...new Set(findings.map((f) => f.category))];
          violations.push({
            gate: "G2",
            code: "ERR_PUBLIC_QUERY_PII_LEAK",
            message: `Blocked "public" legal search query containing client/matter identifiers or PII (${categories.join(", ")}). Strip all client-identifying facts before querying Project A "public" scope.`,
            details: {
              leak_count: findings.length,
              categories,
            },
          });
        }
      }
    }
  }

  return {
    gate: "G2",
    passed: violations.length === 0,
    error_code: violations[0]?.code,
    http_status: violations.length === 0 ? 200 : 403,
    violations,
    warnings,
    metadata: {
      expected_private_scope: expectedPrivateScope,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// G3 — Privacy Tier 1–5 Routing Floor (ERR_PRIVACY_TIER_VIOLATION / exit 43)
// ---------------------------------------------------------------------------

export interface EnforcePrivacyTierFloorInput {
  requested_tier: PrivacyTier;
  active_ethics_profiles: readonly EthicsProfileId[];
  privileged: boolean;
  matter_privacy_tier_floor?: PrivacyTier;
  is_public_abstract_research?: boolean;
  contains_pipl_important_data?: boolean;
  contains_gdpr_special_category?: boolean;
  contains_state_secrets?: boolean;
  air_gapped_required?: boolean;
  operator_authorized_enterprise_zdr_dpa?: boolean;
  ner_redaction_applied?: boolean;
}

export function enforcePrivacyTierFloor(
  input: EnforcePrivacyTierFloorInput,
): GateResult<{
  requested_tier: PrivacyTier;
  effective_max_allowed_tier: PrivacyTier;
  policy_reasons: string[];
}> {
  const warnings: string[] = [];
  const policyReasons: string[] = [];

  if (input.ner_redaction_applied) {
    warnings.push(
      "Automated NER/PII redaction is defense-in-depth ONLY and NEVER relaxes the G3 privacy tier floor.",
    );
  }

  let policy: EffectiveEthicsPolicy;
  try {
    policy = resolveEffectiveEthicsPolicy(input.active_ethics_profiles);
  } catch (err) {
    return {
      gate: "G3",
      passed: false,
      error_code: PRIVACY_TIER_VIOLATION_CODE,
      http_status: PRIVACY_TIER_VIOLATION_HTTP_STATUS,
      exit_code: PRIVACY_TIER_VIOLATION_EXIT_CODE,
      violations: [
        {
          gate: "G3",
          code: PRIVACY_TIER_VIOLATION_CODE,
          message: err instanceof Error ? err.message : String(err),
        },
      ],
      warnings,
    };
  }

  // Tier 5 (consumer/free endpoint) is NEVER permitted on legal matters
  let maxAllowed: PrivacyTier =
    input.is_public_abstract_research && !input.privileged ? 4 : 3;
  policyReasons.push(
    input.is_public_abstract_research && !input.privileged
      ? "Public abstract legal research allows Tiers 1-4 (Tier 5 consumer endpoints blocked)."
      : "Non-public matter work excludes Tier 4-5 standard/consumer endpoints.",
  );

  if (input.privileged) {
    const profileCap = policy.privileged_matter_max_privacy_tier;
    if (
      input.operator_authorized_enterprise_zdr_dpa === true &&
      !input.contains_pipl_important_data &&
      !input.contains_gdpr_special_category &&
      !input.contains_state_secrets &&
      !input.air_gapped_required &&
      (input.matter_privacy_tier_floor === undefined ||
        input.matter_privacy_tier_floor >= 3)
    ) {
      maxAllowed = Math.min(maxAllowed, 3) as PrivacyTier;
      policyReasons.push(
        "Privileged matter routed under explicit operator-authorized Enterprise ZDR + signed DPA (capped at Tier 3).",
      );
    } else {
      maxAllowed = Math.min(maxAllowed, profileCap) as PrivacyTier;
      policyReasons.push(
        `Privileged matter locked to Tier <= ${profileCap} by active ethics profiles (${policy.profile_ids.join(", ")}).`,
      );
    }
  }

  if (input.contains_pipl_important_data || input.contains_gdpr_special_category) {
    const specialCap = policy.special_protected_data_max_privacy_tier;
    maxAllowed = Math.min(maxAllowed, specialCap) as PrivacyTier;
    policyReasons.push(
      `PIPL important data / GDPR special-category data caps routing at Tier <= ${specialCap}.`,
    );
  }

  if (input.contains_state_secrets || input.air_gapped_required) {
    maxAllowed = 1;
    policyReasons.push(
      "State secrets / air-gapped requirement forces Tier 1 (local air-gapped zero-egress model ONLY).",
    );
  }

  if (input.matter_privacy_tier_floor !== undefined) {
    maxAllowed = Math.min(
      maxAllowed,
      input.matter_privacy_tier_floor,
    ) as PrivacyTier;
    policyReasons.push(
      `Matter privacy_tier_floor enforces Tier <= ${input.matter_privacy_tier_floor}.`,
    );
  }

  if (input.requested_tier > maxAllowed) {
    return {
      gate: "G3",
      passed: false,
      error_code: PRIVACY_TIER_VIOLATION_CODE,
      http_status: PRIVACY_TIER_VIOLATION_HTTP_STATUS,
      exit_code: PRIVACY_TIER_VIOLATION_EXIT_CODE,
      violations: [
        {
          gate: "G3",
          code: PRIVACY_TIER_VIOLATION_CODE,
          message: `Privacy tier violation: requested Tier ${input.requested_tier} exceeds maximum allowed Tier ${maxAllowed} (${policyReasons.join(" ")}).`,
          details: {
            requested_tier: input.requested_tier,
            effective_max_allowed_tier: maxAllowed,
            http_status: PRIVACY_TIER_VIOLATION_HTTP_STATUS,
            exit_code: PRIVACY_TIER_VIOLATION_EXIT_CODE,
          },
        },
      ],
      warnings,
      metadata: {
        requested_tier: input.requested_tier,
        effective_max_allowed_tier: maxAllowed,
        policy_reasons: policyReasons,
      },
    };
  }

  return {
    gate: "G3",
    passed: true,
    http_status: 200,
    exit_code: 0,
    violations: [],
    warnings,
    metadata: {
      requested_tier: input.requested_tier,
      effective_max_allowed_tier: maxAllowed,
      policy_reasons: policyReasons,
    },
  };
}

export function assertPrivacyTierFloor(
  input: EnforcePrivacyTierFloorInput,
): void {
  const result = enforcePrivacyTierFloor(input);
  if (!result.passed) {
    const maxAllowed = result.metadata?.effective_max_allowed_tier ?? 1;
    throw new PrivacyTierViolationError(
      result.violations[0]?.message ?? PRIVACY_TIER_VIOLATION_CODE,
      input.requested_tier,
      maxAllowed,
    );
  }
}

// ---------------------------------------------------------------------------
// G4 — Mandatory Human-in-the-Loop (HITL) Exact scope_hash Approval Gate
// ---------------------------------------------------------------------------

export function computeArtifactScopeHash(
  artifact: string | Uint8Array,
): string {
  const bytes =
    typeof artifact === "string"
      ? Buffer.from(artifact, "utf8")
      : Buffer.from(artifact);
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export interface CreateHitlApprovalTokenInput {
  token_id?: string;
  matter_id: string;
  target_action: ExternalTargetAction;
  artifact_label: string;
  artifact: string | Uint8Array;
  approved_by_human_id: string;
  approved_by_role: string;
  approved_at?: string;
  expires_at?: string;
  notes?: string;
}

export function createHitlApprovalToken(
  input: CreateHitlApprovalTokenInput,
): HitlApprovalToken {
  const token: HitlApprovalToken = {
    token_id:
      input.token_id ?? `hitl_${crypto.randomBytes(12).toString("hex")}`,
    matter_id: input.matter_id,
    target_action: input.target_action,
    artifact_label: input.artifact_label,
    approved_by_human_id: input.approved_by_human_id,
    approved_by_role: input.approved_by_role,
    approved_at: input.approved_at ?? new Date().toISOString(),
    ...(input.expires_at ? { expires_at: input.expires_at } : {}),
    scope_hash: computeArtifactScopeHash(input.artifact),
    ...(input.notes ? { notes: input.notes } : {}),
  };
  return HitlApprovalTokenSchema.parse(token);
}

const NON_HUMAN_APPROVER_REGEX =
  /^(?:ai|llm|bot|agent|system|auto|automated|counsel[-_]?agent|managing[-_]?partner[-_]?agent|gpt|claude|gemini)(?:[-_:].*)?$/i;

export interface EnforceHitlApprovalGateInput {
  matter_id: string;
  target_action: ExternalTargetAction;
  artifact: string | Uint8Array;
  token?: HitlApprovalToken | null;
  now?: string;
}

export function enforceHitlApprovalGate(
  input: EnforceHitlApprovalGateInput,
): GateResult<{
  computed_scope_hash: string;
  token_scope_hash?: string;
}> {
  const computedHash = computeArtifactScopeHash(input.artifact);
  const violations: GateViolation[] = [];
  const warnings: string[] = [];

  if (!input.token) {
    return {
      gate: "G4",
      passed: false,
      error_code: "ERR_HITL_APPROVAL_REQUIRED",
      http_status: 403,
      violations: [
        {
          gate: "G4",
          code: "ERR_HITL_APPROVAL_REQUIRED",
          message: `External action "${input.target_action}" is locked in awaiting_hitl_approval until a supervising human signs scope_hash "${computedHash}".`,
        },
      ],
      warnings,
      metadata: { computed_scope_hash: computedHash },
    };
  }

  const parsed = HitlApprovalTokenSchema.safeParse(input.token);
  if (!parsed.success) {
    return {
      gate: "G4",
      passed: false,
      error_code: "ERR_HITL_TOKEN_INVALID",
      http_status: 400,
      violations: [
        {
          gate: "G4",
          code: "ERR_HITL_TOKEN_INVALID",
          message: `Invalid HitlApprovalToken: ${parsed.error.message}`,
        },
      ],
      warnings,
      metadata: { computed_scope_hash: computedHash },
    };
  }

  const token = parsed.data;

  if (token.matter_id !== input.matter_id) {
    violations.push({
      gate: "G4",
      code: "ERR_HITL_MATTER_MISMATCH",
      message: `HITL token matter_id "${token.matter_id}" does not match "${input.matter_id}".`,
    });
  }

  if (token.target_action !== input.target_action) {
    violations.push({
      gate: "G4",
      code: "ERR_HITL_ACTION_MISMATCH",
      message: `HITL token target_action "${token.target_action}" does not authorize "${input.target_action}".`,
    });
  }

  if (NON_HUMAN_APPROVER_REGEX.test(token.approved_by_human_id.trim())) {
    violations.push({
      gate: "G4",
      code: "ERR_HITL_NON_HUMAN_APPROVER",
      message: `HITL approval requires a supervising human identity; rejected non-human approver "${token.approved_by_human_id}".`,
    });
  }

  if (token.expires_at) {
    const nowMs = Date.parse(input.now ?? new Date().toISOString());
    const expMs = Date.parse(token.expires_at);
    if (Number.isFinite(nowMs) && Number.isFinite(expMs) && nowMs > expMs) {
      violations.push({
        gate: "G4",
        code: "ERR_HITL_TOKEN_EXPIRED",
        message: `HITL token "${token.token_id}" expired at ${token.expires_at}.`,
      });
    }
  }

  const expectedBuf = Buffer.from(token.scope_hash, "hex");
  const actualBuf = Buffer.from(computedHash, "hex");
  const hashesMatch =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!hashesMatch) {
    violations.push({
      gate: "G4",
      code: "ERR_HITL_SCOPE_HASH_MISMATCH",
      message:
        "HITL approval invalidated: artifact bytes mutated after human approval (even a 1-byte tamper invalidates scope_hash and requires fresh re-review).",
      details: {
        expected_scope_hash: token.scope_hash,
        computed_scope_hash: computedHash,
      },
    });
  }

  return {
    gate: "G4",
    passed: violations.length === 0,
    error_code: violations[0]?.code,
    http_status: violations.length === 0 ? 200 : 409,
    violations,
    warnings,
    metadata: {
      computed_scope_hash: computedHash,
      token_scope_hash: token.scope_hash,
    },
  };
}

// ---------------------------------------------------------------------------
// G5 — Anti-Lawyer-Impersonation & Fabricated-Credential Scanner
// ---------------------------------------------------------------------------

interface IdentityViolationPattern {
  code: string;
  label: string;
  pattern: RegExp;
}

const IDENTITY_VIOLATION_PATTERNS: readonly IdentityViolationPattern[] = [
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "Self-identification as licensed attorney/solicitor/law firm",
    pattern:
      /\b(?:i am|we are|acting as|serving as|as your)\s+(?:a\s+|your\s+)?(?:licensed\s+)?(?:attorney|lawyer|solicitor|barrister|advocate|legal counsel|law firm)\b/gi,
  },
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "Signature block claiming Esq. / Attorney at Law / Solicitor / Barrister",
    pattern:
      /\bsigned\s*,?\s*[^\n]{0,80}\b(?:esq\.?|esquire|attorney at law|solicitor of the senior courts|barrister)\b/gi,
  },
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "Standalone counsel signature line with Esq.",
    pattern:
      /^\s*[A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z]+,\s*(?:Esq\.?|Esquire)\s*$/gm,
  },
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "Claim of SRA regulation or Senior Courts solicitor status",
    pattern:
      /\b(?:solicitor of the senior courts|regulated by the solicitors regulation authority)\b/gi,
  },
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "Chinese self-identification as licensed lawyer or law firm opinion",
    pattern:
      /(?:我是|本人系|本律师|本律所)(?:中国)?(?:持牌|注册)?(?:执业)?律师(?:事务所)?|(?:执业律师签字|主办律师签名|律师事务所盖章|特此出具正式律师函|特此出具正式法律意见书)/gu,
  },
  {
    code: "ERR_IDENTITY_LAWYER_IMPERSONATION",
    label: "EU protected lawyer title in signature block",
    pattern:
      /\b(?:signed|gez\.|signé)\s*[:,]?\s*[^\n]{0,80}\b(?:rechtsanwalt|avocat à la cour|advocaat|abogado)\b/gi,
  },
  {
    code: "ERR_IDENTITY_FABRICATED_BAR_NUMBER",
    label: "Fabricated Bar / Attorney Registration / SRA license number",
    pattern:
      /\b(?:(?:state\s+)?bar|attorney\s+registration|sra|roll)\s*(?:#|no\.?|number|id)\s*[:#]?\s*[A-Z0-9-]{4,}\b/gi,
  },
  {
    code: "ERR_IDENTITY_FABRICATED_BAR_NUMBER",
    label: "Fabricated PRC lawyer practice certificate number (律师执业证号)",
    pattern: /(?:律师)?执业证号\s*[:：]?\s*[0-9A-Za-z-]{6,}/gu,
  },
  {
    code: "ERR_IDENTITY_FALSE_COUNSEL_CERTIFICATION",
    label: "False licensed-counsel approval stamp",
    pattern:
      /\b(?:reviewed\s+and\s+approved\s+by\s+licensed\s+counsel|certified\s+formal\s+legal\s+opinion\s+by\s+(?:partner|counsel|attorney))\b|(?:经持牌律师审核签发|已由执业律师正式签发)/giu,
  },
];

export interface EnforceIdentityIntegrityInput {
  text: string;
  require_work_product_marker?: boolean;
  active_ethics_profiles?: readonly EthicsProfileId[];
}

export function enforceIdentityIntegrity(
  input: EnforceIdentityIntegrityInput,
): GateResult<{ matched_labels: string[] }> {
  const violations: GateViolation[] = [];
  const warnings: string[] = [];
  const matchedLabels: string[] = [];

  const requireMarker = input.require_work_product_marker ?? true;
  if (requireMarker && !input.text.includes(WORK_PRODUCT_NOTICE)) {
    violations.push({
      gate: "G5",
      code: "ERR_IDENTITY_MISSING_WORK_PRODUCT_NOTICE",
      message: `Draft output MUST carry the mandatory work-product marker "${WORK_PRODUCT_NOTICE}".`,
    });
  }

  for (const rule of IDENTITY_VIOLATION_PATTERNS) {
    const matches = [...input.text.matchAll(rule.pattern)];
    if (matches.length > 0) {
      matchedLabels.push(rule.label);
      violations.push({
        gate: "G5",
        code: rule.code,
        message: `G5 anti-impersonation violation (${rule.label}): matched ${matches.length} occurrence(s).`,
        details: {
          label: rule.label,
          match_count: matches.length,
        },
      });
    }
  }

  if (input.active_ethics_profiles && input.active_ethics_profiles.length > 0) {
    for (const id of input.active_ethics_profiles) {
      const profile = loadEthicsProfile(id);
      warnings.push(
        `[${profile.profile_id}] ${profile.unauthorized_practice_and_identity.reserved_activities_notice}`,
      );
    }
  }

  return {
    gate: "G5",
    passed: violations.length === 0,
    error_code: violations[0]?.code,
    http_status: violations.length === 0 ? 200 : 422,
    violations,
    warnings,
    metadata: { matched_labels: matchedLabels },
  };
}

// ---------------------------------------------------------------------------
// G6 — Mandatory Formal-Opinion Disclosure Header Validator
// ---------------------------------------------------------------------------

export type DeliveryMode =
  | "internal_research"
  | "client_opinion"
  | "formal_filing"
  | "legal_aid_card";

export interface EnforceDisclosureHeaderInput {
  header: unknown;
  delivery_mode?: DeliveryMode;
  required_ethics_profiles?: readonly EthicsProfileId[];
}

export function enforceDisclosureHeader(
  input: EnforceDisclosureHeaderInput,
): GateResult<{ parsed_header?: FormalOpinionDisclosureHeader }> {
  const violations: GateViolation[] = [];
  const warnings: string[] = [];
  const mode = input.delivery_mode ?? "client_opinion";

  const parsed = FormalOpinionDisclosureHeaderSchema.safeParse(input.header);
  if (!parsed.success) {
    return {
      gate: "G6",
      passed: false,
      error_code: "ERR_DISCLOSURE_HEADER_INVALID",
      http_status: 422,
      violations: [
        {
          gate: "G6",
          code: "ERR_DISCLOSURE_HEADER_INVALID",
          message: `FormalOpinionDisclosureHeader failed schema validation: ${parsed.error.message}`,
        },
      ],
      warnings,
    };
  }

  const header = parsed.data;

  // Filing / formal opinion grades require zero unresolved or mismatched citations
  if (
    (mode === "formal_filing" || mode === "client_opinion") &&
    header.citation_verification_summary.unresolved_or_mismatch > 0
  ) {
    violations.push({
      gate: "G6",
      code: "ERR_DISCLOSURE_UNRESOLVED_CITATIONS",
      message: `Delivery mode "${mode}" requires 0 unresolved/mismatched citations; found ${header.citation_verification_summary.unresolved_or_mismatch}.`,
      details: {
        unresolved_or_mismatch:
          header.citation_verification_summary.unresolved_or_mismatch,
      },
    });
  }

  // Jurisdiction-to-ethics-profile coverage check
  const expectedProfiles = new Set<EthicsProfileId>([
    ...inferRequiredEthicsProfiles(header.applicable_jurisdictions),
    ...(input.required_ethics_profiles ?? []),
  ]);
  const checkedSet = new Set<EthicsProfileId>(header.ethics_profiles_checked);
  for (const expected of expectedProfiles) {
    if (!checkedSet.has(expected)) {
      violations.push({
        gate: "G6",
        code: "ERR_DISCLOSURE_MISSING_ETHICS_PROFILE",
        message: `Jurisdiction(s) [${header.applicable_jurisdictions.join(", ")}] require ethics profile "${expected}" in ethics_profiles_checked.`,
      });
    }
  }

  if (
    (mode === "formal_filing" || mode === "client_opinion") &&
    header.hitl_approval_status !== "approved_by_licensed_counsel" &&
    header.open_verification_items.length === 0
  ) {
    violations.push({
      gate: "G6",
      code: "ERR_DISCLOSURE_MISSING_OPEN_VERIFICATION_ITEMS",
      message:
        "Unapproved draft formal opinions MUST explicitly list open_verification_items for supervising licensed counsel.",
    });
  }

  if (
    header.applicable_jurisdictions.some((j) =>
      ["EU", "EEA", "DE", "FR", "NL", "BE", "IT", "ES", "IE"].includes(
        j.trim().toUpperCase(),
      ),
    )
  ) {
    warnings.push(
      "[eu_ccbe_gdpr] Remember Akzo Nobel (C-550/07): in-house counsel memos lack EU LPP in European Commission competition investigations.",
    );
  }

  return {
    gate: "G6",
    passed: violations.length === 0,
    error_code: violations[0]?.code,
    http_status: violations.length === 0 ? 200 : 422,
    violations,
    warnings,
    metadata: { parsed_header: header },
  };
}
