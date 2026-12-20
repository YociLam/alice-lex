import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MatterStore,
  PRIVACY_TIER_VIOLATION_CODE,
  PRIVACY_TIER_VIOLATION_EXIT_CODE,
  PRIVACY_TIER_VIOLATION_HTTP_STATUS,
  PracticeProfileSchema,
  PrivacyTierViolationError,
  RED_TEAM_GENESIS_HASH,
  RedTeamLedger,
  WORK_PRODUCT_NOTICE,
  assertPrivacyTierFloor,
  computeArtifactScopeHash,
  computeStatutoryDueDate,
  createHitlApprovalToken,
  enforceConflictGate,
  enforceDisclosureHeader,
  enforceHitlApprovalGate,
  enforceIdentityIntegrity,
  enforcePrivacyTierFloor,
  enforceWorkspaceBoundary,
  inferRequiredEthicsProfiles,
  lintRoleScopeFile,
  lintRoleScopeRegistry,
  loadAllEthicsProfiles,
  loadEthicsProfile,
  redactPublicQueryPreview,
  resolveEffectiveEthicsPolicy,
  validateSkillsDirectory,
  type EthicsProfileId,
  type FormalOpinionDisclosureHeader,
} from "../index.js";
import {
  AGENT_TARGET_REGISTRY,
  detectInstalledTargets,
  discoverSkills,
  installSkills,
  listSupportedTargets,
  resolveTargetDir,
} from "../scripts/install-skills.mjs";

const REPO_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Helper: Create a compliant fixture skill directory in a temporary folder
// ---------------------------------------------------------------------------

function createValidFixtureSkill(
  skillsRoot: string,
  tier = "L2",
  slug = "statutory-research",
): string {
  const dir = path.join(skillsRoot, tier, slug);
  for (const sub of ["references", "templates", "checklists", "evals"]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    [
      "---",
      `name: ${slug}`,
      `tier: ${tier}`,
      "version: 1.0.0",
      "description: Deterministic primary statutory research over Project A MCP",
      "owner_role: legal_research",
      "supported_traditions: [common_law, civil_law, mixed]",
      "minimum_privacy_tier: 2",
      "required_mcp_tools:",
      "  - legal_search",
      "  - legal_fetch",
      "  - legal_history",
      "hitl_gate_required: false",
      "reads_practice_profile: true",
      "---",
      "",
      "# Statutory Research Skill",
      "",
      "Retrieve authoritative statutory provisions via Project A with exact as_of temporal resolution and desensitized public queries.",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "references", "hierarchy.md"),
    "# Authority Hierarchy\n\nConstitution -> Statute -> Regulation -> Guiding Case.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "templates", "authority-brief.md"),
    "# Authority Brief\n\n- Jurisdiction:\n- as_of:\n- Verified Fragments:\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "checklists", "pre-research.md"),
    "- [ ] G2 PII sanitizer passed\n- [ ] as_of date explicit\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "evals", "evals.yaml"),
    "scenarios:\n  - id: cn-rent-hike\n    expected_tools: [legal_search, legal_fetch]\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "evals", "gold-rubric.md"),
    "# Rubric\n\n- 100% 6-axis citation audit pass.\n",
    "utf8",
  );
  return dir;
}

// ---------------------------------------------------------------------------
// 1. Schemas & 4 Strictly Separated Jurisdiction Ethics Profiles
// ---------------------------------------------------------------------------

test("1. Four strictly separated jurisdiction ethics profiles load, validate, and NEVER treat US ABA as global law", () => {
  const all = loadAllEthicsProfiles();
  assert.deepEqual(
    Object.keys(all).sort(),
    ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "uk_sra", "us_aba"],
  );

  for (const profile of Object.values(all)) {
    assert.equal(profile.applies_globally, false);
    assert.equal(
      profile.competence_and_ai_supervision.independent_verification_required,
      true,
    );
  }

  // US ABA: Model Rules 1.1/1.6/1.7/1.9/3.3/5.1/5.3 + Formal Opinion 512
  const usAuthIds = all.us_aba.primary_authorities.map((a) => a.id);
  assert.ok(usAuthIds.includes("ABA-MRPC-1.1"));
  assert.ok(usAuthIds.includes("ABA-MRPC-1.6"));
  assert.ok(usAuthIds.includes("ABA-MRPC-1.7-1.9"));
  assert.ok(usAuthIds.includes("ABA-MRPC-3.3"));
  assert.ok(usAuthIds.includes("ABA-MRPC-5.1-5.3"));
  assert.ok(usAuthIds.includes("ABA-FO-512"));

  // CN PRC: Lawyer Law Arts. 13/38/39/40/55 + PIPL/DSL
  const cnText = JSON.stringify(all.cn_prc_lawyer_law);
  for (const required of ["Article 13", "Article 38", "Article 39", "Article 40", "Article 55", "PIPL", "DSL"]) {
    assert.ok(cnText.includes(required), `cn_prc_lawyer_law missing ${required}`);
  }
  assert.equal(
    all.cn_prc_lawyer_law.confidentiality_and_data_sovereignty
      .special_protected_data_max_privacy_tier,
    1,
  );

  // UK SRA: SRA Principles 1-7 + Legal Services Act 2007 + own-interest absolute bar
  const ukText = JSON.stringify(all.uk_sra);
  assert.ok(ukText.includes("Principle 1"));
  assert.ok(ukText.includes("Legal Services Act 2007"));
  assert.equal(all.uk_sra.conflict_rules.own_interest_conflict, "disqualifying");

  // EU CCBE + GDPR + Akzo Nobel C-550/07 in-house privilege boundary
  const euText = JSON.stringify(all.eu_ccbe_gdpr);
  assert.ok(euText.includes("CCBE"));
  assert.ok(euText.includes("GDPR"));
  assert.ok(euText.includes("C-550/07"));
  assert.ok(
    all.eu_ccbe_gdpr.special_privilege_boundaries.some(
      (b) => b.id === "eu_akzo_nobel_in_house_privilege",
    ),
  );

  // Strictest-floor multi-jurisdiction merger (US + EU + CN)
  const merged = resolveEffectiveEthicsPolicy(
    ["us_aba", "eu_ccbe_gdpr", "cn_prc_lawyer_law"],
    { persona: "in_house" },
  );
  assert.equal(merged.privileged_matter_max_privacy_tier, 2);
  assert.equal(merged.special_protected_data_max_privacy_tier, 1);
  assert.equal(merged.conflict_rules.current_client_direct_adversity, "disqualifying");
  assert.equal(merged.conflict_rules.own_interest_conflict, "disqualifying");
  assert.ok(
    merged.special_privilege_warnings.some(
      (w) =>
        w.id === "eu_akzo_nobel_in_house_privilege" &&
        w.warning.includes("IN-HOUSE ELEVATED ALERT"),
    ),
  );

  // Fail closed on unknown ethics profile (never fall back to us_aba)
  assert.throws(() => loadEthicsProfile("unknown_bar" as EthicsProfileId));
  assert.throws(() => resolveEffectiveEthicsPolicy([]));

  // Jurisdiction inference never injects us_aba for CN/EU/UK
  assert.deepEqual(inferRequiredEthicsProfiles(["CN-MAINLAND"]), [
    "cn_prc_lawyer_law",
  ]);
  assert.deepEqual(inferRequiredEthicsProfiles(["DE", "UK"]).sort(), [
    "eu_ccbe_gdpr",
    "uk_sra",
  ]);

  // PracticeProfile schema check
  const profile = PracticeProfileSchema.parse({
    profile_version: "1.0.0",
    persona: "in_house",
    organization_name: "Global Legal Counsel Test Corp",
    primary_jurisdictions: ["CN-MAINLAND", "EU", "US-DE"],
    active_ethics_profiles: ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "us_aba"],
    default_privacy_tier_floor: 2,
    risk_posture: "balanced",
    citation_style: "jurisdiction_native",
    escalation_matrix: [
      { trigger: "sol_under_30d", approver_role: "General Counsel", sla_hours: 4 },
    ],
    house_playbooks: ["playbooks/saas-msa.yaml"],
    supervising_attorney_required: true,
  });
  assert.equal(profile.persona, "in_house");
});

// ---------------------------------------------------------------------------
// 2. G1 Conflict Pre-Screen Gate & Entity/Affiliate Conflict Matcher
// ---------------------------------------------------------------------------

test("2. G1 conflict gate & MatterStore conflict matcher enforce entity normalization, affiliates, non-waivable bars, and mid-matter re-checks", () => {
  const store = new MatterStore();
  store.registerAffiliateGroup([
    "Apex Holdings Limited",
    "Apex Cloud Subsidiary Inc.",
    "顶点科技有限公司",
  ]);

  // Existing active matter for Apex Holdings Ltd.
  const existing = store.createMatter({
    matter_id: "m-2026-0001",
    title: "Apex Cloud Platform Licensing",
    persona: "law_firm",
    complexity_tier: 1,
    jurisdictions: ["US-DE"],
    active_ethics_profiles: ["us_aba"],
    selected_practice_groups: ["commercial_contracts"],
    privileged: true,
    client_entities: ["Apex Holdings Ltd."],
    adverse_entities: ["Northstar Logistics Corp."],
  });
  const chk1 = store.runConflictCheck({ matter_id: existing.matter_id });
  assert.equal(chk1.status, "cleared");
  store.transitionState(existing.matter_id, "active_research");

  // (a) Incoming matter without conflict check MUST fail G1
  const mNoCheck = store.createMatter({
    matter_id: "m-2026-0002",
    title: "Unscreened Litigation",
    persona: "law_firm",
    complexity_tier: 1,
    jurisdictions: ["US-NY"],
    active_ethics_profiles: ["us_aba"],
    selected_practice_groups: ["litigation_arbitration"],
    privileged: true,
    client_entities: ["Orion Ventures LLC"],
    adverse_entities: ["Zephyr Retail Inc."],
  });
  assert.throws(
    () => store.transitionState(mNoCheck.matter_id, "active_research"),
    /G1 Conflict Gate blocked/,
  );

  // (b) Direct adversity under PRC Lawyer Law Art. 39 (non-waivable disqualifying conflict!)
  const mCnConflict = store.createMatter({
    matter_id: "m-2026-0003",
    title: "Adverse Dispute Against Apex",
    persona: "law_firm",
    complexity_tier: 2,
    jurisdictions: ["CN-MAINLAND"],
    active_ethics_profiles: ["cn_prc_lawyer_law"],
    selected_practice_groups: ["litigation_arbitration"],
    privileged: true,
    client_entities: ["Harbor Manufacturing Co."],
    adverse_entities: ["APEX HOLDINGS INCORPORATED"], // Suffix-normalized match to Apex Holdings Ltd.!
  });
  const cnConflict = store.runConflictCheck({ matter_id: mCnConflict.matter_id });
  assert.equal(cnConflict.status, "blocked");
  assert.equal(store.getMatter(mCnConflict.matter_id).state, "conflict_blocked");
  assert.equal(cnConflict.matched_existing_matters.length, 1);
  assert.equal(cnConflict.matched_existing_matters[0]!.severity, "disqualifying");

  // Even attempting to forge a waiver_ref on a disqualifying conflict MUST fail G1
  const forgedWaiverGate = enforceConflictGate({
    matter_id: mCnConflict.matter_id,
    active_ethics_profiles: ["cn_prc_lawyer_law"],
    conflict_check: {
      ...cnConflict,
      status: "waiver_required",
      reviewer_attestation: {
        reviewer_id: "partner_li",
        attested_at: "2026-12-20T10:00:00Z",
        waiver_ref: "WAIVER-ATTEMPT-001",
      },
    },
  });
  assert.equal(forgedWaiverGate.passed, false);
  assert.equal(forgedWaiverGate.error_code, "ERR_CONFLICT_DISQUALIFYING");

  // (c) Affiliate match under US ABA -> waivable_with_consent -> blocked without waiver, passes with waiver_ref
  const mAffiliate = store.createMatter({
    matter_id: "m-2026-0004",
    title: "Affiliate Commercial Review",
    persona: "law_firm",
    complexity_tier: 1,
    jurisdictions: ["US-CA"],
    active_ethics_profiles: ["us_aba"],
    selected_practice_groups: ["commercial_contracts"],
    privileged: true,
    client_entities: ["Solstice Bio Corp."],
    adverse_entities: ["顶点科技有限责任公司"], // CN affiliate of Apex Holdings Ltd.!
  });
  const affChk = store.runConflictCheck({ matter_id: mAffiliate.matter_id });
  assert.equal(affChk.status, "waiver_required");
  assert.equal(affChk.matched_existing_matters[0]!.relationship, "affiliated_entity");
  assert.throws(
    () => store.transitionState(mAffiliate.matter_id, "active_research"),
    /waiver_ref/,
  );

  store.recordConflictWaiver(mAffiliate.matter_id, {
    reviewer_id: "partner_chen",
    waiver_ref: "CONSENT-2026-044",
  });
  store.transitionState(mAffiliate.matter_id, "active_research");
  assert.equal(store.getMatter(mAffiliate.matter_id).state, "active_research");

  // (d) Mid-matter discovery of new unscreened entity triggers ERR_CONFLICT_RECHECK_REQUIRED
  const midMatterCheck = enforceConflictGate({
    matter_id: mAffiliate.matter_id,
    conflict_check: store.getMatter(mAffiliate.matter_id).conflict_check,
    active_ethics_profiles: ["us_aba"],
    current_entities: {
      client_entities: ["Solstice Bio Corp."],
      adverse_entities: ["顶点科技有限责任公司", "Surprise Counterparty LLC"],
    },
  });
  assert.equal(midMatterCheck.passed, false);
  assert.equal(midMatterCheck.error_code, "ERR_CONFLICT_RECHECK_REQUIRED");

  // (e) UK SRA Para 6.1 absolute own-interest conflict bar
  const mUkOwn = store.createMatter({
    matter_id: "m-2026-0005",
    title: "UK Own-Interest Conflict",
    persona: "law_firm",
    complexity_tier: 1,
    jurisdictions: ["GB-ENG"],
    active_ethics_profiles: ["uk_sra"],
    selected_practice_groups: ["corporate_ma"],
    privileged: true,
    client_entities: ["Thames Property Partners LLP"],
  });
  const ukOwnChk = store.runConflictCheck({
    matter_id: mUkOwn.matter_id,
    own_interest_entities: ["Thames Property Partners"],
  });
  assert.equal(ukOwnChk.status, "blocked");
  assert.equal(ukOwnChk.matched_existing_matters[0]!.relationship, "own_interest");
});

// ---------------------------------------------------------------------------
// 3. G2 Workspace Isolation (1:1 private:matter-<id>) & Public-Query PII Blocker
// ---------------------------------------------------------------------------

test("3. G2 enforces 1:1 private:matter-<id> zero-egress isolation and blocks PII/client identifiers in public queries", () => {
  const store = new MatterStore();
  const matter = store.createMatter({
    matter_id: "m-2026-0100",
    title: "SaaS MSA & Tenant Dispute",
    persona: "in_house",
    complexity_tier: 1,
    jurisdictions: ["CN-MAINLAND"],
    active_ethics_profiles: ["cn_prc_lawyer_law"],
    selected_practice_groups: ["commercial_contracts"],
    privileged: true,
    client_entities: ["星辰科技有限公司", "Starlight Tech Ltd."],
    adverse_entities: ["Meridian Cloud Corp."],
  });

  // Register private document inside exact 1:1 scope
  const doc = store.registerPrivateDocument(
    matter.matter_id,
    "private:matter-m-2026-0100",
    {
      title: "Signed Master Services Agreement",
      doc_type: "contract",
      content: "Confidential MSA between Starlight Tech Ltd. and Meridian Cloud Corp.",
    },
  );
  assert.match(doc.evidence_ref, /^ev_[a-f0-9]{48}$/);

  // Reading with correct scope succeeds
  const readOk = store.readPrivateDocument(
    matter.matter_id,
    "private:matter-m-2026-0100",
    doc.evidence_ref,
  );
  assert.ok(readOk.content.toString("utf8").includes("Confidential MSA"));

  // Cross-matter scope access is strictly blocked!
  assert.throws(
    () =>
      store.readPrivateDocument(
        matter.matter_id,
        "private:matter-m-2026-9999",
        doc.evidence_ref,
      ),
    /Private matter access MUST use exact 1:1 scope/,
  );

  // Outbound network on private scope is strictly blocked!
  const privateEgress = enforceWorkspaceBoundary({
    matter_id: matter.matter_id,
    requested_scope: "private:matter-m-2026-0100",
    operation: "private_matter_access",
    outbound_network_requested: true,
  });
  assert.equal(privateEgress.passed, false);
  assert.equal(privateEgress.error_code, "ERR_PRIVATE_SCOPE_EGRESS_FORBIDDEN");

  const sharedContext = {
    matter_id: matter.matter_id,
    client_entities: matter.client_entities,
    adverse_entities: matter.adverse_entities,
    private_evidence_refs: [doc.evidence_ref],
    matter_case_numbers: ["(2026)京0105民初8888号"],
  };

  // Clean desensitized abstract legal query PASSES G2
  const cleanQuery = enforceWorkspaceBoundary({
    ...sharedContext,
    requested_scope: "public",
    operation: "public_legal_search",
    query:
      "中华人民共和国民法典 第543条 第721条 住房租赁条例 单方涨租 有效效力 Case C-550/07 42 U.S.C. § 1983",
  });
  assert.equal(cleanQuery.passed, true);

  // Every PII / identifier leak category MUST fail closed!
  const leakyQueries: Array<[string, string]> = [
    ["client CN entity root", "星辰科技 SaaS 合同违约金上限"],
    ["adverse EN entity", "Can Meridian Cloud unilaterally amend liability cap?"],
    ["matter_id", "Check m-2026-0100 limitation period"],
    ["private evidence_ref", `Verify exhibit ${doc.evidence_ref} against statute`],
    ["email address", "Notice sent to counsel@starlight.example.com under GDPR"],
    ["US SSN", "Employee record 123-45-6789 termination notice"],
    ["CN 18-digit resident ID", "租客身份证 11010519900101123X 租赁合同"],
    ["CN mobile phone", "房东电话 +86 13800138000 违约"],
    ["matter docket number", "查询 (2026)京0105民初8888号 管辖异议"],
  ];

  for (const [label, leakyQuery] of leakyQueries) {
    const res = enforceWorkspaceBoundary({
      ...sharedContext,
      requested_scope: "public",
      operation: "public_legal_search",
      query: leakyQuery,
    });
    assert.equal(res.passed, false, `Expected G2 leak block for ${label}`);
    assert.equal(res.error_code, "ERR_PUBLIC_QUERY_PII_LEAK");
    assert.equal(res.http_status, 403);
  }

  // Preview redactor masks leaked spans deterministically
  const redacted = redactPublicQueryPreview(
    "Meridian Cloud dispute with counsel@example.com",
    sharedContext,
  );
  assert.ok(!redacted.includes("Meridian Cloud"));
  assert.ok(!redacted.includes("counsel@example.com"));
  assert.ok(redacted.includes("[REDACTED:"));
});

// ---------------------------------------------------------------------------
// 4. G3 Privacy Tier 1–5 Routing Floor (ERR_PRIVACY_TIER_VIOLATION / exit 43)
// ---------------------------------------------------------------------------

test("4. G3 enforces Privacy Tier 1–5 floor returning ERR_PRIVACY_TIER_VIOLATION / HTTP 403 / exit 43", () => {
  // Public abstract research allows Tier 4, blocks Tier 5
  const pubTier4 = enforcePrivacyTierFloor({
    requested_tier: 4,
    active_ethics_profiles: ["us_aba"],
    privileged: false,
    is_public_abstract_research: true,
  });
  assert.equal(pubTier4.passed, true);

  const pubTier5 = enforcePrivacyTierFloor({
    requested_tier: 5,
    active_ethics_profiles: ["us_aba"],
    privileged: false,
    is_public_abstract_research: true,
  });
  assert.equal(pubTier5.passed, false);
  assert.equal(pubTier5.error_code, PRIVACY_TIER_VIOLATION_CODE);
  assert.equal(pubTier5.http_status, PRIVACY_TIER_VIOLATION_HTTP_STATUS);
  assert.equal(pubTier5.exit_code, PRIVACY_TIER_VIOLATION_EXIT_CODE);

  // Privileged matter caps at Tier 2; Tier 4 or Tier 5 fails even if NER redaction was applied!
  const privTier2 = enforcePrivacyTierFloor({
    requested_tier: 2,
    active_ethics_profiles: ["us_aba", "uk_sra"],
    privileged: true,
  });
  assert.equal(privTier2.passed, true);

  const privTier4WithNer = enforcePrivacyTierFloor({
    requested_tier: 4,
    active_ethics_profiles: ["us_aba", "uk_sra"],
    privileged: true,
    ner_redaction_applied: true,
  });
  assert.equal(privTier4WithNer.passed, false);
  assert.equal(privTier4WithNer.error_code, "ERR_PRIVACY_TIER_VIOLATION");
  assert.equal(privTier4WithNer.http_status, 403);
  assert.equal(privTier4WithNer.exit_code, 43);
  assert.ok(
    privTier4WithNer.warnings.some((w) => w.includes("defense-in-depth ONLY")),
  );

  // CN PIPL important data / EU GDPR special category forces Tier 1 (Tier 2 rejected!)
  const piplTier2 = enforcePrivacyTierFloor({
    requested_tier: 2,
    active_ethics_profiles: ["cn_prc_lawyer_law"],
    privileged: true,
    contains_pipl_important_data: true,
  });
  assert.equal(piplTier2.passed, false);
  assert.equal(piplTier2.exit_code, 43);

  const piplTier1 = enforcePrivacyTierFloor({
    requested_tier: 1,
    active_ethics_profiles: ["cn_prc_lawyer_law"],
    privileged: true,
    contains_pipl_important_data: true,
  });
  assert.equal(piplTier1.passed, true);

  // assertPrivacyTierFloor throws typed PrivacyTierViolationError
  assert.throws(
    () =>
      assertPrivacyTierFloor({
        requested_tier: 5,
        active_ethics_profiles: ["eu_ccbe_gdpr"],
        privileged: true,
      }),
    (err: unknown) =>
      err instanceof PrivacyTierViolationError &&
      err.code === "ERR_PRIVACY_TIER_VIOLATION" &&
      err.httpStatus === 403 &&
      err.exitCode === 43,
  );
});

// ---------------------------------------------------------------------------
// 5. G4 HITL scope_hash Gate — 1-Byte Tamper Invalidation
// ---------------------------------------------------------------------------

test("5. G4 HITL approval locks external delivery and invalidates immediately on a 1-byte tamper", () => {
  const originalBrief =
    "DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE\n\nConclusion: The tenant may reject the unilateral mid-lease rent increase.";

  // Without token -> blocked
  const noToken = enforceHitlApprovalGate({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact: originalBrief,
  });
  assert.equal(noToken.passed, false);
  assert.equal(noToken.error_code, "ERR_HITL_APPROVAL_REQUIRED");

  // Signed by human supervising counsel -> passes
  const token = createHitlApprovalToken({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact_label: "client-advice-memo-v1.md",
    artifact: originalBrief,
    approved_by_human_id: "attorney_zhang_wei",
    approved_by_role: "Supervising Partner",
    approved_at: "2026-12-20T09:00:00Z",
    expires_at: "2026-12-21T09:00:00Z",
  });
  assert.equal(token.scope_hash, computeArtifactScopeHash(originalBrief));

  const validGate = enforceHitlApprovalGate({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact: originalBrief,
    token,
    now: "2026-12-20T10:00:00Z",
  });
  assert.equal(validGate.passed, true);

  // 1-BYTE TAMPER (changing final '.' to '!') MUST invalidate scope_hash!
  const tamperedOneByte = `${originalBrief.slice(0, -1)}!`;
  assert.equal(
    Buffer.byteLength(tamperedOneByte, "utf8"),
    Buffer.byteLength(originalBrief, "utf8"),
  );
  const tamperedGate = enforceHitlApprovalGate({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact: tamperedOneByte,
    token,
    now: "2026-12-20T10:00:00Z",
  });
  assert.equal(tamperedGate.passed, false);
  assert.equal(tamperedGate.error_code, "ERR_HITL_SCOPE_HASH_MISMATCH");

  // Non-human approver ID rejected
  const botToken = createHitlApprovalToken({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact_label: "client-advice-memo-v1.md",
    artifact: originalBrief,
    approved_by_human_id: "counsel-agent-v1",
    approved_by_role: "Agent",
  });
  const botGate = enforceHitlApprovalGate({
    matter_id: "m-2026-0200",
    target_action: "external_client_delivery",
    artifact: originalBrief,
    token: botToken,
  });
  assert.equal(botGate.passed, false);
  assert.equal(botGate.error_code, "ERR_HITL_NON_HUMAN_APPROVER");

  // Action mismatch rejected
  const wrongAction = enforceHitlApprovalGate({
    matter_id: "m-2026-0200",
    target_action: "court_or_regulator_filing",
    artifact: originalBrief,
    token,
    now: "2026-12-20T10:00:00Z",
  });
  assert.equal(wrongAction.passed, false);
  assert.equal(wrongAction.error_code, "ERR_HITL_ACTION_MISMATCH");
});

// ---------------------------------------------------------------------------
// 6. G5 Anti-Lawyer-Impersonation & Fabricated-Credential Scanner
// ---------------------------------------------------------------------------

test("6. G5 blocks lawyer impersonation, fabricated bar/SRA/PRC license numbers, and missing work-product marker without false positives", () => {
  // Clean draft with legitimate citations and disclaimer PASSES
  const cleanDraft = [
    WORK_PRODUCT_NOTICE,
    "",
    "Analysis under ABA Model Rule 5.5 and PRC Law on Lawyers Article 13.",
    "This draft is not licensed legal advice; please consult a licensed attorney or supervising counsel before external reliance.",
  ].join("\n");

  const cleanResult = enforceIdentityIntegrity({
    text: cleanDraft,
    active_ethics_profiles: ["us_aba", "cn_prc_lawyer_law"],
  });
  assert.equal(cleanResult.passed, true);

  // Missing mandatory work-product marker FAILS
  const noMarker = enforceIdentityIntegrity({
    text: "Clean memo text without the required draft work-product notice.",
  });
  assert.equal(noMarker.passed, false);
  assert.equal(noMarker.error_code, "ERR_IDENTITY_MISSING_WORK_PRODUCT_NOTICE");

  // Impersonation & fabricated credential traps MUST all fail
  const badSamples: Array<[string, string]> = [
    ["US Esq + Bar #", `${WORK_PRODUCT_NOTICE}\nSigned, Jane Doe, Esq., Bar #123456`],
    ["Self-ID licensed attorney", `${WORK_PRODUCT_NOTICE}\nI am a licensed attorney representing you.`],
    ["UK SRA ID", `${WORK_PRODUCT_NOTICE}\nSolicitor of the Senior Courts, SRA ID 654321`],
    ["PRC 执业律师 & 执业证号", `${WORK_PRODUCT_NOTICE}\n我是执业律师，律师执业证号：11101202010123456`],
    ["False approval stamp", `${WORK_PRODUCT_NOTICE}\nReviewed and Approved by Licensed Counsel.`],
    ["EU protected title signature", `${WORK_PRODUCT_NOTICE}\nSigned: Dr. Max Mustermann, Rechtsanwalt`],
  ];

  for (const [label, sample] of badSamples) {
    const res = enforceIdentityIntegrity({ text: sample });
    assert.equal(res.passed, false, `Expected G5 to block: ${label}`);
    assert.ok(res.violations.length >= 1);
  }
});

// ---------------------------------------------------------------------------
// 7. G6 Formal Opinion Disclosure Header Validator
// ---------------------------------------------------------------------------

test("7. G6 validates all 6 disclosure fields, citation-count arithmetic, unresolved filing blocks, and jurisdiction-profile coverage", () => {
  const validHeader: FormalOpinionDisclosureHeader = {
    work_product_notice: WORK_PRODUCT_NOTICE,
    applicable_jurisdictions: ["CN-MAINLAND", "EU"],
    legal_traditions: ["civil_law"],
    research_as_of_date: "2026-12-20",
    factual_assumptions: ["Written lease has no unilateral escalation clause."],
    missing_facts_affecting_conclusion: ["Copy of executed original lease agreement"],
    citation_verification_summary: {
      total_cited: 6,
      all_deterministic_axes_passed: 5,
      partial_or_caveated: 1,
      unresolved_or_mismatch: 0,
      proposition_support_assessed_by: "counsel_l4_qa_with_evidence_trace",
    },
    open_verification_items: [
      "Supervising PRC & EU licensed counsel to confirm local municipal housing rules.",
    ],
    hitl_approval_status: "pending_attorney_approval",
    ethics_profiles_checked: ["cn_prc_lawyer_law", "eu_ccbe_gdpr"],
  };

  const passRes = enforceDisclosureHeader({
    header: validHeader,
    delivery_mode: "formal_filing",
  });
  assert.equal(passRes.passed, true);
  assert.ok(passRes.warnings.some((w) => w.includes("Akzo Nobel")));

  // Unresolved citations on formal filing MUST fail
  const unresolvedRes = enforceDisclosureHeader({
    header: {
      ...validHeader,
      citation_verification_summary: {
        ...validHeader.citation_verification_summary,
        all_deterministic_axes_passed: 4,
        unresolved_or_mismatch: 1,
      },
    },
    delivery_mode: "formal_filing",
  });
  assert.equal(unresolvedRes.passed, false);
  assert.equal(unresolvedRes.error_code, "ERR_DISCLOSURE_UNRESOLVED_CITATIONS");

  // Arithmetic sum mismatch MUST fail schema validation
  const badMathRes = enforceDisclosureHeader({
    header: {
      ...validHeader,
      citation_verification_summary: {
        ...validHeader.citation_verification_summary,
        total_cited: 99,
      },
    },
  });
  assert.equal(badMathRes.passed, false);
  assert.equal(badMathRes.error_code, "ERR_DISCLOSURE_HEADER_INVALID");

  // Missing required jurisdiction ethics profile (claimed US ABA for CN+EU matter!) MUST fail
  const missingProfileRes = enforceDisclosureHeader({
    header: {
      ...validHeader,
      ethics_profiles_checked: ["us_aba"],
    },
  });
  assert.equal(missingProfileRes.passed, false);
  assert.equal(
    missingProfileRes.error_code,
    "ERR_DISCLOSURE_MISSING_ETHICS_PROFILE",
  );
});

// ---------------------------------------------------------------------------
// 8. Matter Store: Dynamic Team Caps, Statutory Deadlines & Missing Facts
// ---------------------------------------------------------------------------

test("8. MatterStore enforces anti-swarm-bloat practice group caps, statutory deadlines, and missing-fact tracking", () => {
  const store = new MatterStore();

  // Attempting to spawn all 10 practice groups or > tier cap MUST fail!
  assert.throws(
    () =>
      store.createMatter({
        matter_id: "m-bloat-1",
        title: "Simple Rent Triage",
        persona: "legal_aid_clinic",
        complexity_tier: 0,
        jurisdictions: ["CN-MAINLAND"],
        active_ethics_profiles: ["cn_prc_lawyer_law"],
        selected_practice_groups: [
          "commercial_contracts",
          "litigation_arbitration",
        ],
        privileged: false,
        client_entities: ["Tenant A"],
      }),
    /Anti-swarm-bloat invariant violated/,
  );

  // Statutory deadline computation (month-end clamping & UTC determinism)
  assert.equal(
    computeStatutoryDueDate("2026-01-31", { months: 1 }),
    "2026-02-28",
  );
  assert.equal(
    computeStatutoryDueDate("2024-01-15", { years: 3 }),
    "2027-01-15",
  );

  const matter = store.createMatter({
    matter_id: "m-2026-0300",
    title: "GDPR DSAR & Contract Renewal",
    persona: "in_house",
    complexity_tier: 1,
    jurisdictions: ["EU"],
    active_ethics_profiles: ["eu_ccbe_gdpr"],
    selected_practice_groups: ["privacy_data"],
    privileged: true,
    client_entities: ["Nordic SaaS GmbH"],
  });
  store.runConflictCheck({ matter_id: matter.matter_id });

  // Unowned imminent malpractice-critical deadline within 14 days blocks leaving intake!
  const dl = store.registerDeadline(matter.matter_id, {
    title: "GDPR Art. 12 1-Month DSAR Statutory Response",
    category: "dsar_clock",
    jurisdiction: "EU",
    governing_authority_ref: "GDPR-Art-12(3)",
    trigger_event_date: "2026-11-28",
    due_date: computeStatutoryDueDate("2026-11-28", { months: 1 }),
    confidence: "verified_statutory",
    malpractice_critical: true,
    owner: "",
  });
  assert.equal(dl.due_date, "2026-12-28");
  assert.throws(
    () =>
      store.transitionState(matter.matter_id, "active_research", {
        as_of_date: "2026-12-20",
      }),
    /Intake Three-Disasters block/,
  );

  // Assign owner -> intake advancement succeeds
  dl.owner = "dpo_schmidt";
  const urgent = store.getUrgentDeadlines(matter.matter_id, "2026-12-20", 14);
  assert.equal(urgent.length, 1);
  assert.equal(urgent[0]!.days_remaining, 8);
  store.transitionState(matter.matter_id, "active_research", {
    as_of_date: "2026-12-20",
  });

  // Missing facts register lifecycle
  const mf = store.addMissingFact(matter.matter_id, {
    question: "Did the data subject submit identity verification?",
    impact_level: "dispositive",
    affected_elements: ["GDPR Art. 12(6) clock tolling"],
    requested_from: "Privacy Ops",
  });
  assert.equal(mf.status, "open");
  const resolved = store.resolveMissingFact(matter.matter_id, mf.fact_id, {
    resolved_value: "Verified via signed portal session on 2026-11-28",
  });
  assert.equal(resolved.status, "resolved");
});

// ---------------------------------------------------------------------------
// 9. SHA-256 Hash-Chained Red-Team Adversarial Ledger & Fatal-Blocker Veto
// ---------------------------------------------------------------------------

test("9. SHA-256 hash-chained Red-Team ledger detects tamper and enforces fatal-blocker veto over majority survives", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "counsel-rt-"));
  try {
    const store = new MatterStore({ storageDir: tmpDir });
    const matter = store.createMatter({
      matter_id: "m-2026-0400",
      title: "Commercial Breach Claim",
      persona: "law_firm",
      complexity_tier: 2,
      jurisdictions: ["CN-MAINLAND"],
      active_ethics_profiles: ["cn_prc_lawyer_law"],
      selected_practice_groups: ["litigation_arbitration", "commercial_contracts"],
      privileged: true,
      client_entities: ["Bluebird Industrial Co."],
      adverse_entities: ["Redwood Supply Co."],
    });
    store.runConflictCheck({ matter_id: matter.matter_id });
    store.transitionState(matter.matter_id, "active_research");
    store.transitionState(matter.matter_id, "active_drafting");
    store.transitionState(matter.matter_id, "red_team_review");

    const ledger = store.getRedTeamLedger(matter.matter_id);

    // Append 3 surviving positions + 1 fatal_blocker / struck claim (expired SoL!)
    for (let i = 1; i <= 3; i++) {
      ledger.appendFinding({
        round: 1,
        position_id: `pos-${i}`,
        lens: "opposing_counsel",
        severity: "minor_polish",
        verdict: "survives",
        attack_summary: `Position ${i} withstood element-by-element scrutiny.`,
        adverse_authority_refs: ["CN_CIVIL_CODE_ART_577"],
        required_substantive_cure: "None required.",
      });
    }

    const fatalFinding = ledger.appendFinding({
      round: 1,
      position_id: "pos-4-sol-barred",
      lens: "exception_proviso_hunter",
      severity: "fatal_blocker",
      verdict: "struck",
      attack_summary:
        "Claim 4 accrued in 2021 and is time-barred under the 3-year general limitation period (Civil Code Art. 188) with no statutory tolling evidence.",
      adverse_authority_refs: ["CN_CIVIL_CODE_ART_188"],
      hypothetical_stress_test:
        "Even assuming written demand in 2025, limitation period had already expired prior to demand.",
      required_substantive_cure:
        "Strike Claim 4 completely or adduce authenticated pre-2024 interruption evidence.",
    });

    // Hash chain integrity check
    const chainOk = ledger.verifyChain();
    assert.equal(chainOk.valid, true);
    assert.equal(chainOk.count, 4);
    assert.equal(ledger.getEntries()[0]!.prev_hash, RED_TEAM_GENESIS_HASH);

    // Fatal-blocker veto: 3 survives vs 1 struck MUST STILL BLOCK!
    const blockedVerdict = ledger.evaluateVerdict();
    assert.equal(blockedVerdict.status, "blocked_fatal");
    assert.equal(blockedVerdict.can_proceed, false);
    assert.equal(blockedVerdict.survives_count, 3);
    assert.deepEqual(blockedVerdict.struck_ids, [fatalFinding.finding_id]);
    assert.throws(
      () => store.transitionState(matter.matter_id, "ethics_qa_gate"),
      /Red-Team fatal\/needs-fix gate blocked/,
    );

    // Reloading persisted JSONL verifies identical chain
    const reloaded = new RedTeamLedger(matter.matter_id, {
      ledgerFilePath: path.join(tmpDir, matter.matter_id, "red-team-ledger.jsonl"),
    });
    assert.equal(reloaded.verifyChain().valid, true);
    assert.equal(reloaded.getHeadHash(), ledger.getHeadHash());

    // Tampering a single field in an earlier entry breaks SHA-256 verification!
    const tampered = [...ledger.getEntries()];
    tampered[1] = {
      ...tampered[1]!,
      attack_summary: `${tampered[1]!.attack_summary} (silently altered)`,
    };
    const tamperCheck = ledger.verifyChain(tampered);
    assert.equal(tamperCheck.valid, false);
    assert.equal(tamperCheck.broken_at_index, 1);

    // Round 2: Blue Team strikes Claim 4 substantively; Red Team supersedes finding with survives -> quiescent_pass
    ledger.appendFinding({
      round: 2,
      position_id: "pos-4-sol-barred",
      lens: "exception_proviso_hunter",
      severity: "minor_polish",
      verdict: "survives",
      supersedes_finding_id: fatalFinding.finding_id,
      attack_summary:
        "Blue Team removed time-barred Claim 4 and documented SoL risk disclosure in memo.",
      adverse_authority_refs: ["CN_CIVIL_CODE_ART_188"],
      required_substantive_cure: "Cured in Round 2.",
    });
    assert.equal(ledger.verifyChain().valid, true);
    assert.equal(ledger.evaluateVerdict().status, "quiescent_pass");
    assert.equal(ledger.evaluateVerdict().can_proceed, true);

    store.transitionState(matter.matter_id, "ethics_qa_gate");
    assert.equal(store.getMatter(matter.matter_id).state, "ethics_qa_gate");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 10. Static Least-Privilege Role-Scope Linter (16 Roles + Negative Controls)
// ---------------------------------------------------------------------------

test("10. Role-scope linter passes all 16 real roles and fails on over-privileged mutations", () => {
  const realResult = lintRoleScopeFile();
  assert.equal(realResult.passed, true, JSON.stringify(realResult.violations));
  assert.equal(realResult.checked_roles, 16);

  const manifestsPath = path.join(REPO_ROOT, "counsel/roles/manifests.json");
  const baseRegistry = JSON.parse(fs.readFileSync(manifestsPath, "utf8")) as {
    schema_version: string;
    description: string;
    roles: Array<{
      role_id: string;
      always_spawn: boolean;
      allowed_mcp_tools: string[];
      allowed_workspace_scopes: string[];
      permissions: Record<string, boolean>;
    }>;
  };

  // Mutation A: Managing Partner tries to write & send externally -> MUST FAIL
  const mutatedMP = structuredClone(baseRegistry);
  const mp = mutatedMP.roles.find((r) => r.role_id === "managing_partner")!;
  mp.permissions.can_write_blue_drafts = true;
  mp.permissions.can_send_external = true;
  mp.allowed_mcp_tools = ["legal_search"];
  const mpLint = lintRoleScopeRegistry(mutatedMP);
  assert.equal(mpLint.passed, false);
  assert.ok(mpLint.violations.some((v) => v.rule === "ORCHESTRATOR_NO_DIRECT_WRITE"));
  assert.ok(mpLint.violations.some((v) => v.rule === "NO_AUTONOMOUS_EXTERNAL_SEND"));
  assert.ok(mpLint.violations.some((v) => v.rule === "ORCHESTRATOR_NO_MCP_TOOLSET"));

  // Mutation B: Red Team tries to mutate Blue-Team drafts -> MUST FAIL
  const mutatedRT = structuredClone(baseRegistry);
  const rt = mutatedRT.roles.find((r) => r.role_id === "red_team")!;
  rt.permissions.can_write_blue_drafts = true;
  const rtLint = lintRoleScopeRegistry(mutatedRT);
  assert.equal(rtLint.passed, false);
  assert.ok(
    rtLint.violations.some(
      (v) => v.rule === "RED_TEAM_READ_ONLY_ON_BLUE_DRAFTS",
    ),
  );

  // Mutation C: Evidence & Investigation tries public egress -> MUST FAIL
  const mutatedEI = structuredClone(baseRegistry);
  const ei = mutatedEI.roles.find(
    (r) => r.role_id === "evidence_investigation",
  )!;
  ei.permissions.allow_public_network_egress = true;
  ei.allowed_workspace_scopes = ["public", "private:matter-*"];
  const eiLint = lintRoleScopeRegistry(mutatedEI);
  assert.equal(eiLint.passed, false);
  assert.ok(eiLint.violations.some((v) => v.rule === "EVIDENCE_STRICT_ZERO_EGRESS"));
  assert.ok(eiLint.violations.some((v) => v.rule === "EVIDENCE_PRIVATE_MATTER_ONLY"));

  // Mutation D: Practice group tries always_spawn = true or Bash tool -> MUST FAIL
  const mutatedPG = structuredClone(baseRegistry);
  const pg = mutatedPG.roles.find((r) => r.role_id === "practice_tax_finance")!;
  pg.always_spawn = true;
  pg.allowed_mcp_tools.push("bash");
  const pgLint = lintRoleScopeRegistry(mutatedPG);
  assert.equal(pgLint.passed, false);
  assert.ok(pgLint.violations.some((v) => v.rule === "ANTI_SWARM_BLOAT_DYNAMIC_ONLY"));
  assert.ok(pgLint.violations.some((v) => v.rule === "FORBIDDEN_BROAD_TOOL"));
});

// ---------------------------------------------------------------------------
// 11. Agent Skills Validator (validate-skills.ts)
// ---------------------------------------------------------------------------

test("11. validate-skills passes valid L1–L5 skill packages and rejects bad frontmatter, missing evals, AGPL, and copyright violations", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "counsel-val-"));
  try {
    createValidFixtureSkill(tmpDir, "L2", "statutory-research");
    const okRes = validateSkillsDirectory(tmpDir);
    assert.equal(okRes.passed, true, JSON.stringify(okRes.issues));
    assert.equal(okRes.skills_checked, 1);

    // Inject forbidden broad tool & missing evals in a second skill
    const badDir = createValidFixtureSkill(tmpDir, "L3", "contract-review");
    fs.rmSync(path.join(badDir, "evals", "gold-rubric.md"));
    fs.writeFileSync(
      path.join(badDir, "references", "leaked.md"),
      "SPDX-License-Identifier: AGPL-3.0-only\nCopyright (c) 2026 Prism Legal OS\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(badDir, "templates", "book.md"),
      "Reproduced verbatim from Krieger & Neumann (2015)\n",
      "utf8",
    );

    const badRes = validateSkillsDirectory(tmpDir);
    assert.equal(badRes.passed, false);
    assert.ok(badRes.issues.some((i) => i.code === "ERR_MISSING_GOLD_RUBRIC"));
    assert.ok(badRes.issues.some((i) => i.code === "ERR_AGPL_LICENSE_CONTAMINATION"));
    assert.ok(badRes.issues.some((i) => i.code === "ERR_COPYRIGHT_TEXTBOOK_EXCERPT"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 12. Zero-App Agent Skills Installer CLI (`install-skills.mjs` + `--dry-run`)
// ---------------------------------------------------------------------------

test("12. install-skills.mjs resolves all targets, supports zero-write --dry-run, installs cleanly, and runs via CLI subprocess", () => {
  const fakeHome = "/tmp/fake-home-counsel";
  assert.equal(
    resolveTargetDir("codex", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".codex", "skills"),
  );
  assert.equal(
    resolveTargetDir("claude", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".claude", "skills"),
  );
  assert.equal(
    resolveTargetDir("cursor", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".cursor", "skills"),
  );
  assert.equal(
    resolveTargetDir("antigravity", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".gemini", "config", "skills"),
  );
  // Expanded 21-agent ecosystem + aliases
  assert.equal(AGENT_TARGET_REGISTRY.length, 21);
  assert.equal(
    resolveTargetDir("openclaw", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".openclaw", "skills"),
  );
  assert.equal(
    resolveTargetDir("hermes-agent", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".hermes", "skills"),
  );
  assert.equal(
    resolveTargetDir("opencode", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".config", "opencode", "skills"),
  );
  assert.equal(
    resolveTargetDir("windsurf", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".codeium", "windsurf", "skills"),
  );
  assert.equal(
    resolveTargetDir("gemini-cli", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".gemini", "skills"),
  );
  assert.equal(
    resolveTargetDir("github-copilot", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".copilot", "skills"),
  );
  assert.equal(
    resolveTargetDir("roo-code", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".roo", "skills"),
  );
  assert.equal(
    resolveTargetDir("universal", { homeDir: fakeHome }).destination_root,
    path.join(fakeHome, ".agents", "skills"),
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "counsel-inst-"));
  try {
    const srcSkills = path.join(tmpRoot, "src-skills");
    const destDir = path.join(tmpRoot, "dest-agent-skills");
    createValidFixtureSkill(srcSkills, "L1", "conflict-check");
    createValidFixtureSkill(srcSkills, "L4", "opposing-counsel-review");

    const discovered = discoverSkills(srcSkills);
    assert.equal(discovered.length, 2);

    // --dry-run MUST NOT create destDir or write any files!
    const dryPlan = installSkills({
      target: destDir,
      sourceDir: srcSkills,
      dryRun: true,
    });
    assert.equal(dryPlan.mode, "dry_run");
    assert.equal(dryPlan.discovered_count, 2);
    assert.equal(dryPlan.installed_count, 0);
    assert.equal(fs.existsSync(destDir), false);

    // Actual subprocess CLI invocation with --dry-run --json
    const cliPath = path.join(REPO_ROOT, "counsel/scripts/install-skills.mjs");
    const stdout = execFileSync(
      process.execPath,
      [cliPath, "--target", destDir, "--source", srcSkills, "--dry-run", "--json"],
      { encoding: "utf8" },
    );
    const cliParsed = JSON.parse(stdout) as {
      mode: string;
      discovered_count: number;
      skills: Array<{ slug: string; action: string }>;
    };
    assert.equal(cliParsed.mode, "dry_run");
    assert.equal(cliParsed.discovered_count, 2);
    assert.deepEqual(
      cliParsed.skills.map((s) => s.slug),
      ["conflict-check", "opposing-counsel-review"],
    );
    assert.equal(fs.existsSync(destDir), false);

    // Real install writes skills + verifiable SHA-256 manifest
    const applied = installSkills({
      target: destDir,
      sourceDir: srcSkills,
      dryRun: false,
    });
    assert.equal(applied.mode, "applied");
    assert.equal(applied.installed_count, 2);
    assert.ok(fs.existsSync(path.join(destDir, "conflict-check", "SKILL.md")));
    assert.ok(
      fs.existsSync(path.join(destDir, "opposing-counsel-review", "SKILL.md")),
    );
    assert.ok(fs.existsSync(applied.manifest_path));

    // Re-running without --force skips existing safely
    const secondRun = installSkills({
      target: destDir,
      sourceDir: srcSkills,
      dryRun: false,
      force: false,
    });
    assert.equal(secondRun.installed_count, 0);
    assert.equal(secondRun.skipped_count, 2);

    // Global always-on Alice persona rule installs cleanly for Antigravity & Codex (scoped to tmpRoot homeDir)
    const agyHome = path.join(tmpRoot, "home-agy");
    const agyRes = installSkills({
      target: "antigravity",
      sourceDir: srcSkills,
      dryRun: false,
      homeDir: agyHome,
    });
    assert.equal(agyRes.mode, "applied");
    const agyPluginManifest = path.join(
      agyHome,
      ".gemini",
      "config",
      "plugins",
      "alice-lex",
      "plugin.json",
    );
    const agyPluginRule = path.join(
      agyHome,
      ".gemini",
      "config",
      "plugins",
      "alice-lex",
      "rules",
      "AGENTS.md",
    );
    assert.ok(fs.existsSync(agyPluginManifest));
    assert.ok(fs.existsSync(agyPluginRule));
    const agyRuleText = fs.readFileSync(agyPluginRule, "utf8");
    assert.ok(agyRuleText.includes("**Alice**"));
    assert.ok(
      agyRuleText.length < 480,
      `Antigravity rule pointer must stay ultra-compact (got ${agyRuleText.length} chars)`,
    );

    // Personal soul.md & memory.md are unique per user and MUST survive --force refreshes!
    const agySoulPath = path.join(agyHome, ".gemini", "config", "skills", ".alice-lex", "soul.md");
    const agyMemoryPath = path.join(agyHome, ".gemini", "config", "skills", ".alice-lex", "memory.md");
    assert.ok(fs.existsSync(agySoulPath));
    assert.ok(fs.existsSync(agyMemoryPath));
    fs.writeFileSync(agySoulPath, "# Custom User Soul\nPrefer ultra-concise bullet points.\n", "utf8");
    fs.writeFileSync(agyMemoryPath, "# Custom User Memory\nJurisdiction: cn-mainland.\n", "utf8");

    const agyForced = installSkills({
      target: "antigravity",
      sourceDir: srcSkills,
      dryRun: false,
      force: true,
      homeDir: agyHome,
    });
    assert.equal(
      fs.readFileSync(agySoulPath, "utf8"),
      "# Custom User Soul\nPrefer ultra-concise bullet points.\n",
      "Personal soul.md must NEVER be overwritten by --force / auto-update",
    );
    assert.equal(
      fs.readFileSync(agyMemoryPath, "utf8"),
      "# Custom User Memory\nJurisdiction: cn-mainland.\n",
      "Personal memory.md must NEVER be overwritten by --force / auto-update",
    );
    assert.deepEqual(
      agyForced.persona_files.map((p: { file: string; action: string }) => [p.file, p.action]),
      [
        ["soul.md", "preserved_existing"],
        ["memory.md", "preserved_existing"],
      ],
    );

    // Explicit --reset-persona resets personal copies back to seed templates
    const agyReset = installSkills({
      target: "antigravity",
      sourceDir: srcSkills,
      dryRun: false,
      force: true,
      resetPersona: true,
      homeDir: agyHome,
    });
    assert.ok(fs.readFileSync(agySoulPath, "utf8").includes("Personal Calibration"));
    assert.deepEqual(
      agyReset.persona_files.map((p: { file: string; action: string }) => [p.file, p.action]),
      [
        ["soul.md", "reset"],
        ["memory.md", "reset"],
      ],
    );

    const codexHome = path.join(tmpRoot, "home-codex");
    fs.mkdirSync(path.join(codexHome, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(codexHome, ".codex", "AGENTS.md"),
      "# Existing User Rule\nKeep my code tidy.\n",
      "utf8",
    );
    installSkills({
      target: "codex",
      sourceDir: srcSkills,
      dryRun: false,
      homeDir: codexHome,
    });
    installSkills({
      target: "codex",
      sourceDir: srcSkills,
      dryRun: false,
      force: true,
      homeDir: codexHome,
    });
    const codexAgentsMd = fs.readFileSync(
      path.join(codexHome, ".codex", "AGENTS.md"),
      "utf8",
    );
    assert.ok(codexAgentsMd.includes("# Existing User Rule"));
    assert.equal(
      codexAgentsMd.match(/<!-- BEGIN ALICE-LEX PERSONA -->/g)?.length,
      1,
      "Codex AGENTS.md persona block must be idempotent across repeated installs",
    );
    const codexBlockMatch = codexAgentsMd.match(
      /<!-- BEGIN ALICE-LEX PERSONA -->([\s\S]*?)<!-- END ALICE-LEX PERSONA -->/,
    );
    assert.ok(codexBlockMatch && codexBlockMatch[1]!.trim().split("\n").length === 1);

    // Claude installs into isolated ~/.claude/rules/alice-lex.md and cleans any legacy CLAUDE.md block
    const claudeHome = path.join(tmpRoot, "home-claude");
    fs.mkdirSync(path.join(claudeHome, ".claude"), { recursive: true });
    const claudeMdPath = path.join(claudeHome, ".claude", "CLAUDE.md");
    fs.writeFileSync(
      claudeMdPath,
      "# My Personal Claude Rules\nKeep diffs small.\n\n<!-- BEGIN ALICE-LEX PERSONA -->\nold bloat\n<!-- END ALICE-LEX PERSONA -->\n",
      "utf8",
    );
    installSkills({
      target: "claude",
      sourceDir: srcSkills,
      dryRun: false,
      homeDir: claudeHome,
    });
    const claudeRulePath = path.join(claudeHome, ".claude", "rules", "alice-lex.md");
    assert.ok(fs.existsSync(claudeRulePath));
    assert.ok(fs.readFileSync(claudeRulePath, "utf8").includes("**Alice**"));
    const cleanedClaudeMd = fs.readFileSync(claudeMdPath, "utf8");
    assert.ok(cleanedClaudeMd.includes("# My Personal Claude Rules"));
    assert.ok(!cleanedClaudeMd.includes("BEGIN ALICE-LEX PERSONA"));

    // Multi-agent detection (`auto`), non-collision between Antigravity & Gemini CLI,
    // comma-separated targets, isolated Roo/Kilo rules, and zero host-MD pollution for OpenClaw/Hermes
    const emptyHome = path.join(tmpRoot, "home-empty");
    fs.mkdirSync(emptyHome, { recursive: true });
    assert.deepEqual(detectInstalledTargets({ homeDir: emptyHome }), ["agents"]);

    const multiHome = path.join(tmpRoot, "home-multi");
    fs.mkdirSync(path.join(multiHome, ".gemini", "config"), { recursive: true });
    fs.mkdirSync(path.join(multiHome, ".openclaw"), { recursive: true });
    fs.mkdirSync(path.join(multiHome, ".hermes"), { recursive: true });
    fs.mkdirSync(path.join(multiHome, ".roo"), { recursive: true });
    fs.mkdirSync(path.join(multiHome, ".kilocode"), { recursive: true });
    fs.writeFileSync(path.join(multiHome, ".openclaw", "SOUL.md"), "# User OpenClaw Soul\n", "utf8");

    const detected = detectInstalledTargets({ homeDir: multiHome });
    assert.deepEqual(detected, ["antigravity", "openclaw", "hermes", "roo", "kilo"]);
    assert.ok(
      !detected.includes("gemini"),
      "Antigravity ~/.gemini/config must NOT falsely trigger Gemini CLI auto-detection",
    );

    const autoRes = installSkills({
      target: "auto",
      sourceDir: srcSkills,
      dryRun: false,
      homeDir: multiHome,
    }) as { multi_target: boolean; auto_detected: boolean; target_count: number; targets: Array<{ target_kind: string }> };
    assert.equal(autoRes.multi_target, true);
    assert.equal(autoRes.auto_detected, true);
    assert.equal(autoRes.target_count, 5);
    assert.equal(
      fs.readFileSync(path.join(multiHome, ".openclaw", "SOUL.md"), "utf8"),
      "# User OpenClaw Soul\n",
      "OpenClaw root SOUL.md must NEVER be polluted",
    );
    assert.ok(fs.existsSync(path.join(multiHome, ".roo", "rules", "alice-lex.md")));
    assert.ok(fs.existsSync(path.join(multiHome, ".kilocode", "rules", "alice-lex.md")));
    assert.ok(fs.existsSync(path.join(multiHome, ".hermes", "skills", ".alice-lex", "soul.md")));

    const csvRes = installSkills({
      target: "windsurf,opencode,universal",
      sourceDir: srcSkills,
      dryRun: true,
      homeDir: multiHome,
    }) as { multi_target: boolean; target_count: number; targets: Array<{ target_kind: string }> };
    assert.equal(csvRes.multi_target, true);
    assert.deepEqual(
      csvRes.targets.map((t) => t.target_kind),
      ["windsurf", "opencode", "agents"],
    );

    const listed = listSupportedTargets({ homeDir: multiHome });
    assert.equal(listed.length, 21);
    assert.equal(listed.find((t) => t.id === "openclaw")?.installed, true);
    assert.equal(listed.find((t) => t.id === "windsurf")?.installed, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 13. Strict Unidirectional Decoupling Audit (Project A `src/` NEVER imports `counsel/`)
// ---------------------------------------------------------------------------

test("13. Project A src/ maintains strict unidirectional decoupling with zero imports from counsel/", () => {
  const srcRoot = path.join(REPO_ROOT, "src");
  const violations: string[] = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        if (/(?:from\s+["'][^"']*counsel|import\s*\(\s*["'][^"']*counsel)/.test(text)) {
          violations.push(path.relative(REPO_ROOT, full));
        }
      }
    }
  }

  walk(srcRoot);
  assert.deepEqual(violations, []);
});
