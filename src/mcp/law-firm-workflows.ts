import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Constants & Identifiers
// ---------------------------------------------------------------------------

export const PRACTICE_PLAYBOOK_TEXT_AUTHORITY =
  "practice_playbook_non_authoritative" as const;

export const LAW_FIRM_PROMPT_NAMES = [
  "law_firm_legal_opinion",
  "legal_aid_action_plan",
  "contract_clause_review",
  "dispute_evidence_strategy",
  "regulatory_risk_assessment",
] as const;

export type LawFirmPromptName = (typeof LAW_FIRM_PROMPT_NAMES)[number];

export const PLAYBOOK_IDS = [
  "law-firm-memo",
  "legal-aid-triage",
  "contract-review",
  "dispute-evidence",
  "regulatory-risk-audit",
] as const;

export type PlaybookId = (typeof PLAYBOOK_IDS)[number];

export const PLAYBOOK_INDEX_URI = "legal://playbooks/index" as const;

export const PLAYBOOK_RESOURCE_URIS = {
  index: PLAYBOOK_INDEX_URI,
  "law-firm-memo": "legal://playbooks/law-firm-memo",
  "legal-aid-triage": "legal://playbooks/legal-aid-triage",
  "contract-review": "legal://playbooks/contract-review",
  "dispute-evidence": "legal://playbooks/dispute-evidence",
  "regulatory-risk-audit": "legal://playbooks/regulatory-risk-audit",
} as const;

export const ALL_PLAYBOOK_RESOURCE_URIS = [
  PLAYBOOK_RESOURCE_URIS.index,
  PLAYBOOK_RESOURCE_URIS["law-firm-memo"],
  PLAYBOOK_RESOURCE_URIS["legal-aid-triage"],
  PLAYBOOK_RESOURCE_URIS["contract-review"],
  PLAYBOOK_RESOURCE_URIS["dispute-evidence"],
  PLAYBOOK_RESOURCE_URIS["regulatory-risk-audit"],
] as const;

// ---------------------------------------------------------------------------
// Structured Playbook Schemas
// ---------------------------------------------------------------------------

export const IntakeQuestionSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  question: z.string().min(1),
  why_it_matters: z.string().min(1),
  required_before_conclusion: z.boolean(),
});
export type IntakeQuestion = z.infer<typeof IntakeQuestionSchema>;

export const NormativeHierarchyStepSchema = z.object({
  step_order: z.number().int().positive(),
  stage: z.string().min(1),
  objective: z.string().min(1),
  recommended_mcp_tools: z.array(z.string().min(1)).min(1),
  authority_priority_rule: z.string().min(1),
  failure_or_gap_handling: z.string().min(1),
});
export type NormativeHierarchyStep = z.infer<
  typeof NormativeHierarchyStepSchema
>;

export const ExceptionOrTrapSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  verification_action: z.string().min(1),
  severity: z.enum(["critical", "high", "medium"]),
});
export type ExceptionOrTrap = z.infer<typeof ExceptionOrTrapSchema>;

export const LimitationPeriodCueSchema = z.object({
  id: z.string().min(1),
  trigger_category: z.string().min(1),
  what_to_check: z.string().min(1),
  tolling_or_suspension_factors: z.array(z.string().min(1)).min(1),
  must_verify_against_primary_statute: z.literal(true),
  unverified_deadline_rule: z.string().min(1),
});
export type LimitationPeriodCue = z.infer<typeof LimitationPeriodCueSchema>;

export const EscalationStageSchema = z.object({
  stage_order: z.number().int().positive(),
  stage_name: z.string().min(1),
  objective: z.string().min(1),
  prerequisites: z.array(z.string().min(1)).min(1),
  actions: z.array(z.string().min(1)).min(1),
  evidence_or_outputs: z.array(z.string().min(1)).min(1),
  counsel_escalation_trigger: z.string().min(1),
});
export type EscalationStage = z.infer<typeof EscalationStageSchema>;

export const EpistemicGuardrailsSchema = z.object({
  require_6_axis_verification: z.literal(true),
  forbid_unverified_citations: z.literal(true),
  forbid_parametric_law_recall: z.literal(true),
  require_temporal_as_of_check: z.literal(true),
  require_coverage_gap_disclosure: z.literal(true),
  require_confidentiality_abstraction_before_public_search: z.literal(true),
  high_stakes_counsel_escalation_triggers: z.array(z.string().min(1)).min(3),
  non_attorney_client_disclaimer: z.string().min(40),
});
export type EpistemicGuardrails = z.infer<typeof EpistemicGuardrailsSchema>;

export const PracticePlaybookSchema = z.object({
  schema_version: z.literal("1.0.0"),
  playbook_id: z.enum(PLAYBOOK_IDS),
  resource_uri: z.string().regex(/^legal:\/\/playbooks\/[a-z0-9-]+$/),
  prompt_name: z.enum(LAW_FIRM_PROMPT_NAMES),
  title: z.string().min(1),
  summary: z.string().min(1),
  audience: z.string().min(1),
  text_authority: z.literal(PRACTICE_PLAYBOOK_TEXT_AUTHORITY),
  jurisdiction_neutral: z.literal(true),
  jurisdiction_neutrality_note: z.string().min(1),
  intake_questions: z.array(IntakeQuestionSchema).min(3),
  normative_hierarchy_steps: z.array(NormativeHierarchyStepSchema).min(4),
  common_exceptions_and_traps: z.array(ExceptionOrTrapSchema).min(3),
  limitation_period_cues: z.array(LimitationPeriodCueSchema).min(2),
  escalation_stages: z.array(EscalationStageSchema).min(3),
  deliverable_sections: z.array(z.string().min(1)).min(4),
  epistemic_guardrails: EpistemicGuardrailsSchema,
});
export type PracticePlaybook = z.infer<typeof PracticePlaybookSchema>;

export const PracticePlaybookIndexEntrySchema = z.object({
  playbook_id: z.enum(PLAYBOOK_IDS),
  resource_uri: z.string().regex(/^legal:\/\/playbooks\/[a-z0-9-]+$/),
  prompt_name: z.enum(LAW_FIRM_PROMPT_NAMES),
  title: z.string().min(1),
  summary: z.string().min(1),
  audience: z.string().min(1),
  text_authority: z.literal(PRACTICE_PLAYBOOK_TEXT_AUTHORITY),
});

export const PracticePlaybookIndexSchema = z.object({
  schema_version: z.literal("1.0.0"),
  resource_uri: z.literal(PLAYBOOK_INDEX_URI),
  text_authority: z.literal(PRACTICE_PLAYBOOK_TEXT_AUTHORITY),
  jurisdiction_neutral: z.literal(true),
  zero_server_side_llm_calls: z.literal(true),
  available_prompts: z.array(z.enum(LAW_FIRM_PROMPT_NAMES)).length(5),
  playbooks: z.array(PracticePlaybookIndexEntrySchema).length(5),
  epistemic_guardrails: EpistemicGuardrailsSchema,
});
export type PracticePlaybookIndex = z.infer<typeof PracticePlaybookIndexSchema>;

// ---------------------------------------------------------------------------
// Shared Guardrails
// ---------------------------------------------------------------------------

const NON_ATTORNEY_CLIENT_DISCLAIMER =
  "This workflow output is a structured legal research and analytical aid generated from retrieved corpus evidence. It does not constitute legal advice, does not create an attorney-client or fiduciary relationship, and cannot replace advice from a qualified lawyer licensed in the governing jurisdiction.";

const BASE_HIGH_STAKES_ESCALATION_TRIGGERS: readonly string[] = [
  "Criminal investigation, arrest, detention, indictment, or regulatory sanction carrying imprisonment or debarment",
  "Imminent filing deadline, statutory limitation expiry, hearing date, injunction, asset freeze, eviction, or deportation/removal notice",
  "Physical safety threat, domestic abuse, child custody/guardianship dispute, or vulnerable-person emergency",
  "High-value bet-the-company exposure, cross-border conflict of laws, or unverified/uncovered primary statutory authority in the governing jurisdiction",
  "Execution of binding waivers, releases, settlement agreements, or irreversible corporate/tax restructurings",
];

function createEpistemicGuardrails(
  extraEscalationTriggers: readonly string[] = [],
): EpistemicGuardrails {
  return {
    require_6_axis_verification: true,
    forbid_unverified_citations: true,
    forbid_parametric_law_recall: true,
    require_temporal_as_of_check: true,
    require_coverage_gap_disclosure: true,
    require_confidentiality_abstraction_before_public_search: true,
    high_stakes_counsel_escalation_triggers: [
      ...BASE_HIGH_STAKES_ESCALATION_TRIGGERS,
      ...extraEscalationTriggers,
    ],
    non_attorney_client_disclaimer: NON_ATTORNEY_CLIENT_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------
// 5 Structured Jurisdiction-Neutral Practice Playbooks
// ---------------------------------------------------------------------------

const RAW_PRACTICE_PLAYBOOKS: readonly PracticePlaybook[] = [
  {
    schema_version: "1.0.0",
    playbook_id: "law-firm-memo",
    resource_uri: PLAYBOOK_RESOURCE_URIS["law-firm-memo"],
    prompt_name: "law_firm_legal_opinion",
    title: "Partner-Grade Legal Opinion & CREAC Memorandum Playbook",
    summary:
      "End-to-end law-firm analytical discipline covering fact-intake gap analysis, normative hierarchy research, opposing-counsel Red Team review, 6-axis citation verification, risk matrices, and strategic options.",
    audience:
      "Lawyers, legal researchers, in-house counsel, and AI legal research assistants producing formal memoranda.",
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    jurisdiction_neutrality_note:
      "Applies across civil-law, common-law, mixed, subnational, and supranational legal systems by requiring dynamic discovery of applicable constitutional, statutory, regulatory, judicial, and treaty authorities.",
    intake_questions: [
      {
        id: "memo-q1",
        category: "jurisdiction_and_forum",
        question:
          "Which national, subnational, or supranational jurisdictions govern the parties, conduct, assets, and potential dispute forum?",
        why_it_matters:
          "Choice of law, mandatory local public-policy rules, and forum procedure can completely invert substantive outcomes.",
        required_before_conclusion: true,
      },
      {
        id: "memo-q2",
        category: "chronology_and_as_of",
        question:
          "What are the exact dates of contract formation, conduct, breach, notice, or regulatory event, and what evaluation date (as_of) governs?",
        why_it_matters:
          "Legal rights are governed by the version of law in force at the relevant point in time, subject to transitional and non-retroactivity rules.",
        required_before_conclusion: true,
      },
      {
        id: "memo-q3",
        category: "party_status_and_thresholds",
        question:
          "What is the legal classification, size, licensing status, or protected status of each party?",
        why_it_matters:
          "Statutory thresholds, consumer/employee protections, SME exemptions, and regulated-entity duties depend on party capacity.",
        required_before_conclusion: true,
      },
      {
        id: "memo-q4",
        category: "commercial_objective_and_risk",
        question:
          "What is the client role, commercial objective, and risk tolerance (conservative, balanced, or aggressive)?",
        why_it_matters:
          "Strategic recommendations must match real operational constraints and tolerance for litigation or enforcement exposure.",
        required_before_conclusion: false,
      },
    ],
    normative_hierarchy_steps: [
      {
        step_order: 1,
        stage: "Capability & Corpus Coverage Audit",
        objective:
          "Establish which jurisdictions, document kinds, history modes, and ingestion gates are available before asserting legal completeness.",
        recommended_mcp_tools: ["legal_capabilities"],
        authority_priority_rule:
          "Distinguish live/fixture-verified authoritative sources from discovered, secondary, or blocked sources.",
        failure_or_gap_handling:
          "Record every missing jurisdiction, subnational layer, or blocked source explicitly as a coverage gap.",
      },
      {
        step_order: 2,
        stage: "Primary Normative Retrieval with Structural Context",
        objective:
          "Locate controlling constitutional, treaty, primary legislative, secondary regulatory, and binding judicial texts together with surrounding definitions and exceptions.",
        recommended_mcp_tools: ["legal_search", "legal_fetch"],
        authority_priority_rule:
          "Rank constitutional/supranational and primary legislation above secondary regulations, administrative guidance, and non-binding commentary; never treat publisher_summary, translation, or generated_explanation as primary authority.",
        failure_or_gap_handling:
          "If only unofficial translations or summaries exist, flag reduced textual authority and recommend consulting the original authoritative text.",
      },
      {
        step_order: 3,
        stage: "Point-in-Time Validity & Related Authority Graph",
        objective:
          "Confirm whether each cited provision was in_force on the evaluation date and inspect amendments, repeals, interpretations, or implementing instruments.",
        recommended_mcp_tools: [
          "legal_history",
          "legal_compare_versions",
          "legal_related",
          "legal_treaty_status",
        ],
        authority_priority_rule:
          "Verify status (in_force vs amended/repealed/not_yet_in_force) independently of text similarity; textual diffs do not establish legal effect.",
        failure_or_gap_handling:
          "If history_mode is current_only or graph_completeness is partial_recorded_only, disclose the temporal and citation-graph limits explicitly.",
      },
      {
        step_order: 4,
        stage: "Red Team Opposing-Counsel & Exception Pass",
        objective:
          "Adversarially search for statutory exceptions, safe harbors, affirmative defenses, threshold carve-outs, and contrary judicial or administrative readings.",
        recommended_mcp_tools: ["legal_search", "legal_fetch", "legal_related"],
        authority_priority_rule:
          "Give adverse binding authority the same weight as favorable authority; never bury contradictory rules.",
        failure_or_gap_handling:
          "If no contrary authority is found in the corpus, state that absence reflects corpus limits rather than certainty that none exists.",
      },
      {
        step_order: 5,
        stage: "6-Axis Citation Verification & Evidence Pack Assembly",
        objective:
          "Gate every citation through independent verification and compile an auditable, hash-anchored evidence package.",
        recommended_mcp_tools: [
          "legal_verify_citations",
          "legal_resolve_citation",
          "legal_build_evidence_pack",
        ],
        authority_priority_rule:
          "Only verified citations may appear as authoritative support; separately report proposition_supported and applicability_to_facts.",
        failure_or_gap_handling:
          "Remove or explicitly quarantine any citation with mismatch, ambiguous, unresolved, or unsupported_history status.",
      },
    ],
    common_exceptions_and_traps: [
      {
        id: "memo-trap-1",
        title: "Isolated-Article Tunnel Vision",
        description:
          "Relying on a single headline provision without reading statutory definitions, scope clauses, transitional rules, and exception articles in the same chapter.",
        verification_action:
          "Use legal_search with expand_context=true and legal_fetch on surrounding anchors before interpreting a rule.",
        severity: "critical",
      },
      {
        id: "memo-trap-2",
        title: "Silent Amendment, Repeal, or Prospective-Law Confusion",
        description:
          "Citing verbatim statutory text that has been repealed, superseded, or enacted with a future effective_from date not yet in force on as_of.",
        verification_action:
          "Run legal_history and legal_related on every cited work_id and check version_status against as_of.",
        severity: "critical",
      },
      {
        id: "memo-trap-3",
        title: "Subnational, Supranational, or Treaty Override",
        description:
          "Assuming national legislation is exhaustive when subnational regulations, supranational directives, or ratified treaties impose stricter or preemptive rules.",
        verification_action:
          "Check multi-level jurisdiction capabilities via legal_capabilities and verify treaty participation/reservations via legal_treaty_status.",
        severity: "high",
      },
      {
        id: "memo-trap-4",
        title: "Treating Commentary or Unofficial Translations as Binding Law",
        description:
          "Conflating text_authority values such as publisher_summary, commentary, translation, or generated_explanation with authoritative_text.",
        verification_action:
          "Inspect text_authority and rendition_kind on every fetched passage and cite original authoritative texts wherever available.",
        severity: "high",
      },
    ],
    limitation_period_cues: [
      {
        id: "memo-lim-1",
        trigger_category: "general_vs_special_statutory_limitation",
        what_to_check:
          "Whether the claim falls under a general civil limitation period or a shorter sector-specific, commercial, administrative, or employment deadline.",
        tolling_or_suspension_factors: [
          "Discovery-rule accrual versus event-date accrual",
          "Written acknowledgment, partial performance, or formal demand",
          "Statutory suspension during mandatory mediation, incapacity, or force majeure",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Never estimate or recall a limitation period from memory; if primary statutory text is absent or ambiguous, label the deadline UNVERIFIED and escalate to local counsel.",
      },
      {
        id: "memo-lim-2",
        trigger_category: "pre_suit_notice_and_administrative_exhaustion",
        what_to_check:
          "Mandatory pre-litigation notice windows, statutory cooling-off periods, or administrative appeal deadlines that are much shorter than substantive limitation periods.",
        tolling_or_suspension_factors: [
          "Receipt versus dispatch rules for formal notices",
          "Public holiday extensions and local civil-date calculation rules",
          "Jurisdictional (non-waivable) versus waivable procedural deadlines",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Flag procedural windows as urgent verification items until confirmed directly against in-force procedural legislation.",
      },
    ],
    escalation_stages: [
      {
        stage_order: 1,
        stage_name: "Fact Completion & Scope Confirmation",
        objective:
          "Close critical factual gaps and confirm governing jurisdictions and evaluation dates before relying on conclusions.",
        prerequisites: [
          "Initial legal issue and fact summary",
          "Corpus capability audit",
        ],
        actions: [
          "Issue targeted fact-intake questions to the client or instructing team",
          "Abstract confidential party names and commercial terms before public queries",
        ],
        evidence_or_outputs: [
          "Fact-intake gap list",
          "Explicit factual assumptions register",
        ],
        counsel_escalation_trigger:
          "Material facts involve potential criminal exposure, active litigation, or conflicting multi-jurisdiction governing law.",
      },
      {
        stage_order: 2,
        stage_name: "CREAC Memorandum & Red Team Stress-Test",
        objective:
          "Deliver a verified, balanced legal opinion testing both client-favorable arguments and opposing-counsel attacks.",
        prerequisites: [
          "Verified primary authorities",
          "Completed 6-axis citation verification",
        ],
        actions: [
          "Draft CREAC analysis per issue with exact anchor citations",
          "Score exposure across a High/Medium/Low risk matrix",
          "Present Conservative, Balanced, and Aggressive strategic options",
        ],
        evidence_or_outputs: [
          "CREAC legal memorandum",
          "Risk matrix and strategic options table",
          "Reproducible EvidencePackage",
        ],
        counsel_escalation_trigger:
          "Any controlling issue carries High risk, unresolved statutory ambiguity, or corpus coverage gaps.",
      },
      {
        stage_order: 3,
        stage_name: "Qualified Local Counsel Sign-Off & Execution",
        objective:
          "Obtain jurisdiction-licensed attorney review before acting on high-stakes transactions, filings, or formal disputes.",
        prerequisites: [
          "Complete EvidencePackage and verification ledger",
          "Explicit coverage-gap and unverified-issue summary",
        ],
        actions: [
          "Brief qualified local counsel with the verified citations and factual dossier",
          "Confirm local court practice, unpublished administrative guidance, and filing deadlines",
        ],
        evidence_or_outputs: [
          "Counsel briefing packet",
          "Verified action and deadline calendar",
        ],
        counsel_escalation_trigger:
          "Always required before filing pleadings, signing binding releases, or relying on unverified corpus gaps.",
      },
    ],
    deliverable_sections: [
      "Executive Summary & Bottom-Line Conclusions",
      "Fact-Intake Gaps & Explicit Assumptions",
      "Corpus Capabilities & Coverage Limitations",
      "CREAC Issue-by-Issue Analysis (with Red Team Counter-Analysis)",
      "6-Axis Citation Verification Ledger",
      "Risk Matrix (High / Medium / Low) & Strategic Options (Conservative / Balanced / Aggressive)",
      "Reproducible Evidence Pack Summary & Non-Attorney-Client Disclaimer",
    ],
    epistemic_guardrails: createEpistemicGuardrails([
      "Conflicting binding authorities or unresolved statutory ambiguity on a dispositive issue",
    ]),
  },
  {
    schema_version: "1.0.0",
    playbook_id: "legal-aid-triage",
    resource_uri: PLAYBOOK_RESOURCE_URIS["legal-aid-triage"],
    prompt_name: "legal_aid_action_plan",
    title: "Citizen Legal-Aid Triage & Practical Action Plan Playbook",
    summary:
      "Plain-language legal-aid triage guiding individuals through urgent safety/deadline screening, trap warnings, evidence preservation, verified vs unverified limitation warnings, and a 4-stage escalation ladder.",
    audience:
      "Self-represented individuals, community legal-aid navigators, pro bono intake teams, and public-interest assistants.",
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    jurisdiction_neutrality_note:
      "Designed for everyday legal issues worldwide (employment, housing, consumer, administrative, family, debt, personal injury) without assuming a single country's courts, agencies, or statutory deadlines.",
    intake_questions: [
      {
        id: "aid-q1",
        category: "immediate_safety_and_emergency",
        question:
          "Is there any immediate threat to physical safety, arrest/criminal charge, eviction/lockout, deportation, or a court/agency deadline within the next 14 days?",
        why_it_matters:
          "Emergency matters require immediate human legal aid, emergency services, or urgent protective filings rather than ordinary research.",
        required_before_conclusion: true,
      },
      {
        id: "aid-q2",
        category: "jurisdiction_and_location",
        question:
          "In which country and state, province, or municipality did the situation take place (and where does any written contract or notice say disputes are handled)?",
        why_it_matters:
          "Housing, labor, consumer, and administrative protections vary sharply even between municipalities within the same country.",
        required_before_conclusion: true,
      },
      {
        id: "aid-q3",
        category: "event_timeline",
        question:
          "When did the main incident occur, when was any written notice received, and have you signed or replied to anything yet?",
        why_it_matters:
          "Event dates control limitation periods, short administrative objection windows, and whether rights may already have been waived.",
        required_before_conclusion: true,
      },
      {
        id: "aid-q4",
        category: "documents_and_evidence",
        question:
          "What written documents, messages, receipts, photos, recordings, or witness details currently exist?",
        why_it_matters:
          "Early evidence preservation often determines whether a claim or defense can succeed in negotiation, mediation, or tribunal proceedings.",
        required_before_conclusion: false,
      },
    ],
    normative_hierarchy_steps: [
      {
        step_order: 1,
        stage: "Emergency Screening & Coverage Check",
        objective:
          "Screen for emergency counsel triggers and verify what primary statutes/regulations exist in the corpus for the user's jurisdiction.",
        recommended_mcp_tools: ["legal_capabilities"],
        authority_priority_rule:
          "Never substitute rules from a different jurisdiction when the user's jurisdiction is uncovered.",
        failure_or_gap_handling:
          "If the jurisdiction is absent or blocked, state that plainly and focus on universal evidence hygiene, trap warnings, and local legal-aid referral.",
      },
      {
        step_order: 2,
        stage: "Plain-Language Rights Discovery",
        objective:
          "Retrieve relevant protective statutes, mandatory notice requirements, and procedural remedies using non-identifying abstracted queries.",
        recommended_mcp_tools: ["legal_search", "legal_fetch"],
        authority_priority_rule:
          "Ground every stated legal right in authoritative primary legislation or binding regulations rather than secondary summaries.",
        failure_or_gap_handling:
          "Distinguish clearly between verified statutory rights and general procedural best practices.",
      },
      {
        step_order: 3,
        stage: "Current Status & Deadline Verification",
        objective:
          "Verify whether protective rules and statutory deadlines are currently in_force and check for amending or interpreting authorities.",
        recommended_mcp_tools: ["legal_history", "legal_related"],
        authority_priority_rule:
          "Only label a deadline 'verified' when backed by an in_force primary statutory provision for the exact jurisdiction and claim type.",
        failure_or_gap_handling:
          "Label any unconfirmed limitation or appeal window explicitly as UNVERIFIED and advise urgent local verification.",
      },
      {
        step_order: 4,
        stage: "6-Axis Verification & Evidence Pack",
        objective:
          "Verify every cited provision across all 6 axes and assemble an evidence pack the user can bring to a legal-aid clinic or lawyer.",
        recommended_mcp_tools: [
          "legal_verify_citations",
          "legal_build_evidence_pack",
        ],
        authority_priority_rule:
          "Forbid unverified citations; keep plain-language explanations faithful to the verified text without overclaiming applicability.",
        failure_or_gap_handling:
          "Omit unverified legal citations and include explicit questions for the user to ask a local legal-aid lawyer.",
      },
    ],
    common_exceptions_and_traps: [
      {
        id: "aid-trap-1",
        title: "Signing Hasty Waivers, Resignations, or Settlement Releases",
        description:
          "Signing documents under pressure from an employer, landlord, insurer, or opposing party can permanently surrender statutory rights or compensation.",
        verification_action:
          "Advise pausing before signing any waiver or release and checking statutory non-waivability rules or consulting legal aid first.",
        severity: "critical",
      },
      {
        id: "aid-trap-2",
        title: "Missing Short Administrative Appeal or Written-Objection Windows",
        description:
          "Administrative decisions, employment dismissals, eviction notices, and consumer chargebacks often have short procedural deadlines measured in days rather than years.",
        verification_action:
          "Inspect the notice text for appeal instructions and verify statutory filing windows against primary law or local legal aid immediately.",
        severity: "critical",
      },
      {
        id: "aid-trap-3",
        title: "Self-Sabotaging Evidence or Informal Admissions",
        description:
          "Deleting chat histories, altering files, making angry threats, or secretly recording conversations where consent laws prohibit it can damage credibility or create new liability.",
        verification_action:
          "Follow lawful evidence preservation hygiene and verify local recording/privacy rules before making audio or video recordings.",
        severity: "high",
      },
      {
        id: "aid-trap-4",
        title: "Relying on Verbal Promises Without Written Confirmation",
        description:
          "Informal oral assurances rarely stop statutory deadlines or prove compliance in later regulatory or court proceedings.",
        verification_action:
          "Follow up important conversations with calm, dated, factual written confirmation retained in a secure backup.",
        severity: "medium",
      },
    ],
    limitation_period_cues: [
      {
        id: "aid-lim-1",
        trigger_category: "substantive_claim_limitation_period",
        what_to_check:
          "Statutory time limit for bringing the underlying civil, labor, housing, consumer, or personal-injury claim from the event date or discovery date.",
        tolling_or_suspension_factors: [
          "Date the user learned of the harm or received formal written notice",
          "Ongoing or repeated violations versus single-event accrual",
          "Pause or reset caused by mandatory conciliation, agency filing, or written debt acknowledgment",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Explicitly separate VERIFIED deadlines (backed by 6-axis verified in_force statute) from UNVERIFIED deadlines; never invent a number of days or years.",
      },
      {
        id: "aid-lim-2",
        trigger_category: "urgent_response_or_appeal_window",
        what_to_check:
          "Short response deadlines printed on court summonses, agency orders, eviction notices, or termination letters.",
        tolling_or_suspension_factors: [
          "Method and date of legal service or delivery",
          "Calendar days versus business/working days calculation",
          "Availability of formal written extension requests before expiry",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Treat any date printed on an official notice as immediately urgent and escalate to local legal aid or qualified counsel before the stated deadline.",
      },
    ],
    escalation_stages: [
      {
        stage_order: 1,
        stage_name: "Written Negotiation & Formal Preservation Notice",
        objective:
          "Establish a clear, calm, dated written record of facts, requested remedy, and response deadline while preserving goodwill where possible.",
        prerequisites: [
          "Chronological fact timeline",
          "Copies of core contracts, notices, and payment records",
        ],
        actions: [
          "Send a concise, polite, factual written notice via a trackable channel",
          "Keep copies of everything sent and received without editorializing or making unverified threats",
        ],
        evidence_or_outputs: [
          "Dated written demand/request letter",
          "Proof of delivery and response log",
        ],
        counsel_escalation_trigger:
          "Opposing party threatens legal action, demands a waiver/release, or ignores an urgent statutory right.",
      },
      {
        stage_order: 2,
        stage_name: "Regulatory, Administrative, or Ombudsperson Complaint",
        objective:
          "Invoke free or low-cost public enforcement, inspectorate, or ombudsperson channels where available for the subject matter.",
        prerequisites: [
          "Written negotiation record (if required as a prerequisite)",
          "Organized evidence packet",
        ],
        actions: [
          "Identify the competent public regulator, labor inspectorate, housing authority, data authority, or consumer ombudsperson",
          "Submit factual complaint within applicable administrative filing windows",
        ],
        evidence_or_outputs: [
          "Complaint filing receipt and reference number",
          "Submitted documentary evidence index",
        ],
        counsel_escalation_trigger:
          "Agency declines jurisdiction, issues an adverse determination with a short appeal window, or retaliation occurs.",
      },
      {
        stage_order: 3,
        stage_name: "Mediation, Conciliation, or Arbitration",
        objective:
          "Explore structured, faster dispute resolution before committing to formal court litigation (and satisfy mandatory pre-suit mediation where required).",
        prerequisites: [
          "Clear calculation of desired remedy and walk-away bottom line",
          "Verification of any binding arbitration or mandatory conciliation clause",
        ],
        actions: [
          "Prepare a one-page factual summary and evidence binder",
          "Review any proposed settlement carefully before signing; do not sign under pressure",
        ],
        evidence_or_outputs: [
          "Mediation summary and settlement checklist",
          "Certificate of mediation/conciliation completion if unresolved",
        ],
        counsel_escalation_trigger:
          "Settlement involves complex tax, confidentiality, non-disparagement, or broad release terms.",
      },
      {
        stage_order: 4,
        stage_name: "Litigation & Public Legal-Aid / Bar Referral",
        objective:
          "Protect formal legal rights through small-claims, specialized tribunal, or court proceedings with qualified professional representation or legal-aid assistance.",
        prerequisites: [
          "Verified procedural forum and deadline compliance",
          "Complete chronological evidence binder and EvidencePackage",
        ],
        actions: [
          "Contact public legal-aid offices, law-school clinics, community legal centers, or bar-association referral services",
          "Bring the verified citations, timeline, and copies of all notices to the intake consultation",
        ],
        evidence_or_outputs: [
          "Legal-aid intake packet",
          "Verified citations and open questions list for licensed counsel",
        ],
        counsel_escalation_trigger:
          "Any formal court filing, contested hearing, high financial stakes, or emergency injunctive relief.",
      },
    ],
    deliverable_sections: [
      "Urgent Safety & High-Stakes Escalation Check",
      "Plain-Language Rights Summary (Grounded in Verified Sources)",
      "Do Immediately / Do NOT Do Trap Warnings",
      "Evidence Preservation Checklist",
      "Statutory Limitation-Period Warning (Verified vs Unverified Deadlines)",
      "4-Stage Escalation Ladder (Negotiation -> Regulatory Complaint -> Mediation/Arbitration -> Litigation & Legal-Aid Referral)",
      "Verification Summary, Coverage Gaps & Non-Attorney-Client Disclaimer",
    ],
    epistemic_guardrails: createEpistemicGuardrails([
      "User reports imminent eviction, domestic violence, criminal charge, detention, deportation, or a deadline within 14 days",
    ]),
  },
  {
    schema_version: "1.0.0",
    playbook_id: "contract-review",
    resource_uri: PLAYBOOK_RESOURCE_URIS["contract-review"],
    prompt_name: "contract_clause_review",
    title: "Commercial & Statutory Contract Clause Review & Redlining Playbook",
    summary:
      "Confidentiality-first contract clause audit against mandatory statutory prohibitions, default rules, and unfair-terms doctrines, producing a 3-tier redline matrix with verified citations.",
    audience:
      "Commercial lawyers, in-house legal teams, procurement/sales negotiators, and contract reviewers.",
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    jurisdiction_neutrality_note:
      "Evaluates clauses across commercial, employment, consumer, lease, licensing, and technology agreements under any governing law by separating mandatory statutory rules, gap-filling defaults, and commercial risk allocation.",
    intake_questions: [
      {
        id: "ctr-q1",
        category: "governing_law_and_mandatory_overrides",
        question:
          "What is the contract's governing law, and do mandatory local laws apply based on where performance, consumers, employees, or real property are located?",
        why_it_matters:
          "Contractual choice-of-law clauses often cannot override mandatory employment, consumer, data-protection, or competition statutes.",
        required_before_conclusion: true,
      },
      {
        id: "ctr-q2",
        category: "party_position_and_leverage",
        question:
          "Which side does the reviewer represent (party_position), is this a standard-form/adhesion agreement or negotiated B2B deal, and what is the commercial leverage?",
        why_it_matters:
          "Preferred redlines, realistic fallbacks, and walk-away boundaries depend on negotiating power and whether standard-form unfair-terms statutes apply.",
        required_before_conclusion: true,
      },
      {
        id: "ctr-q3",
        category: "cross_clause_dependencies",
        question:
          "How does the clause interact with defined terms, liability caps, indemnities, termination rights, remedies, and governing-law/dispute clauses elsewhere in the agreement?",
        why_it_matters:
          "A benign-looking clause can create uncapped exposure when cross-referenced into indemnity carve-outs or broad definitions.",
        required_before_conclusion: true,
      },
      {
        id: "ctr-q4",
        category: "execution_and_effective_date",
        question:
          "When will the contract be executed or renewed (as_of), and does it contain automatic renewal or retroactive obligations?",
        why_it_matters:
          "Statutory amendments taking effect before execution or renewal can render boilerplate terms non-compliant or void.",
        required_before_conclusion: false,
      },
    ],
    normative_hierarchy_steps: [
      {
        step_order: 1,
        stage: "Confidentiality Abstraction Gate",
        objective:
          "Strip raw confidential clause_text, party names, pricing, trade secrets, and deal identifiers into abstract statutory concepts BEFORE any public search.",
        recommended_mcp_tools: ["legal_capabilities"],
        authority_priority_rule:
          "Never send raw confidential contract text or client identifiers into external or public legal_search queries.",
        failure_or_gap_handling:
          "If public search is required, translate every query into jurisdiction-neutral doctrinal concepts (e.g., limitation of liability gross negligence carve-out, unfair standard contract terms).",
      },
      {
        step_order: 2,
        stage: "Mandatory Statutory Prohibition & Unfair-Terms Audit",
        objective:
          "Identify non-waivable statutory bans, mandatory disclosures, statutory warranties, penalty/liquidated-damages limits, and unfair-terms controls.",
        recommended_mcp_tools: ["legal_search", "legal_fetch"],
        authority_priority_rule:
          "Mandatory statutory prohibitions and public-policy rules override conflicting contractual wording.",
        failure_or_gap_handling:
          "Where statutory authority is uncovered in the corpus, classify the concern as commercial/unverified statutory risk and flag for local counsel.",
      },
      {
        step_order: 3,
        stage: "Default Rule & Enforceability Status Check",
        objective:
          "Compare the clause against statutory default rules and verify temporal status and related judicial interpretations.",
        recommended_mcp_tools: ["legal_history", "legal_related"],
        authority_priority_rule:
          "Distinguish mandatory rules (void if breached) from default rules (modifiable if drafted clearly and conspicuously).",
        failure_or_gap_handling:
          "Disclose partial citation graphs or missing case law on judicial blue-penciling and severability.",
      },
      {
        step_order: 4,
        stage: "6-Axis Verification & 3-Tier Redline Construction",
        objective:
          "Verify every statutory citation used in the redline table and assemble a reproducible evidence pack supporting negotiation positions.",
        recommended_mcp_tools: [
          "legal_verify_citations",
          "legal_build_evidence_pack",
        ],
        authority_priority_rule:
          "Every citation in the Verified Citation column must pass 6-axis verification; commercial-only risk points must be labeled as commercial without fabricated citations.",
        failure_or_gap_handling:
          "Replace any unverified citation with an explicit commercial-risk / local-counsel-verification marker.",
      },
    ],
    common_exceptions_and_traps: [
      {
        id: "ctr-trap-1",
        title: "Leaking Confidential Clause Text into Public Search",
        description:
          "Copying verbatim deal language, client names, or proprietary terms directly into external or public search tools violates client confidentiality.",
        verification_action:
          "Abstract clause_text into generic statutory legal concepts before invoking legal_search.",
        severity: "critical",
      },
      {
        id: "ctr-trap-2",
        title: "Hidden Uncapped Liability via Indemnity or Carve-Out Cross-References",
        description:
          "A liability cap can be gutted if broad indemnities, confidentiality breaches, or consequential damages are carved out without mutual or proportionate limits.",
        verification_action:
          "Audit all carve-outs, super-caps, and defined terms alongside mandatory statutory limits on excluding fraud, willful misconduct, or personal injury.",
        severity: "critical",
      },
      {
        id: "ctr-trap-3",
        title: "Unenforceable Restraints, Penalties, or Unilateral Modification Terms",
        description:
          "Overbroad non-competes, disproportionate liquidated damages, or unilateral amendment/auto-renewal clauses may be void or trigger regulatory sanctions.",
        verification_action:
          "Check governing statutory enforceability standards, conspicuous-notice requirements, and severability rules.",
        severity: "high",
      },
      {
        id: "ctr-trap-4",
        title: "Ignoring Mandatory Local Overriding Statutes",
        description:
          "Relying solely on a chosen foreign governing law when local consumer, employment, data-protection, or competition laws remain mandatory.",
        verification_action:
          "Flag mandatory local-law override risk whenever performance or protected counterparties sit in another jurisdiction.",
        severity: "high",
      },
    ],
    limitation_period_cues: [
      {
        id: "ctr-lim-1",
        trigger_category: "contractual_shortening_of_limitation_periods",
        what_to_check:
          "Whether the clause shortens statutory limitation periods, imposes short defect/claim notice cutoffs, or alters accrual rules, and whether governing law prohibits such shortening.",
        tolling_or_suspension_factors: [
          "Mandatory minimum limitation floors in commercial or consumer statutes",
          "Distinction between notice-of-claim preconditions and statutory time bars",
          "Fraudulent concealment or latent-defect statutory exceptions",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Never assume a contractual time-bar cutoff is enforceable or unenforceable without verifying the governing primary statute.",
      },
      {
        id: "ctr-lim-2",
        trigger_category: "auto_renewal_and_termination_notice_windows",
        what_to_check:
          "Mandatory statutory advance-notice rules or maximum initial lock-in durations for automatic renewal and termination clauses.",
        tolling_or_suspension_factors: [
          "B2B versus B2C statutory classification",
          "Notice delivery mechanics (electronic versus registered mail)",
          "Grace periods and statutory cure windows prior to termination for cause",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Flag statutory renewal/cure requirements as unverified whenever primary statutory text is not verified in the corpus.",
      },
    ],
    escalation_stages: [
      {
        stage_order: 1,
        stage_name: "Confidential Abstraction & Statutory Screening",
        objective:
          "Classify mandatory statutory invalidities, default-rule shifts, and commercial imbalances without exposing raw confidential text.",
        prerequisites: [
          "Clause text, contract type, governing jurisdiction, and party position",
        ],
        actions: [
          "Abstract clause concepts before calling public legal_search",
          "Separate mandatory legal defects from negotiable commercial preferences",
        ],
        evidence_or_outputs: [
          "Statutory vs commercial issue classification",
          "Verified primary statutory authorities",
        ],
        counsel_escalation_trigger:
          "Clause potentially violates mandatory public-policy, competition, data-protection, or employment statutes.",
      },
      {
        stage_order: 2,
        stage_name: "3-Tier Redline & Negotiation Playbook Delivery",
        objective:
          "Provide actionable markup options (Preferred Redline, Fallback Position, Walk-Away Boundary) with crisp commercial rationale.",
        prerequisites: [
          "6-axis verification of every cited statute",
          "Clear mapping of party leverage and risk posture",
        ],
        actions: [
          "Populate the 6-column redline table",
          "Draft concise counterparty-facing talking points tied to market fairness or verified statutory requirements",
        ],
        evidence_or_outputs: [
          "3-Tier Redline Table",
          "Negotiation talking points and EvidencePackage",
        ],
        counsel_escalation_trigger:
          "Counterparty refuses walk-away boundaries on uncapped liability, IP ownership, or mandatory statutory compliance.",
      },
      {
        stage_order: 3,
        stage_name: "Executive Risk Acceptance or Local Counsel Sign-Off",
        objective:
          "Ensure residual commercial risks are formally accepted by authorized business owners and legal enforceability is confirmed by qualified counsel.",
        prerequisites: [
          "Redlined contract draft and open-issues tracker",
          "Coverage gap disclosure",
        ],
        actions: [
          "Escalate walk-away breaches to business leadership and licensed counsel",
          "Verify whole-agreement consistency across definitions, schedules, and governing-law clauses before execution",
        ],
        evidence_or_outputs: [
          "Risk acceptance memo or counsel sign-off request",
        ],
        counsel_escalation_trigger:
          "High-value agreements, cross-border standard terms, or regulated-sector contracts prior to signature.",
      },
    ],
    deliverable_sections: [
      "Confidentiality Abstraction Confirmation & Scope",
      "Mandatory Statutory Prohibitions, Default Rules & Unfair-Terms Audit",
      "3-Tier Redline Table (Original Clause | Statutory/Commercial Risk | Preferred Redline | Fallback Position | Walk-Away Boundary | Verified Citation)",
      "Cross-Clause Interaction Warnings & Negotiation Talking Points",
      "6-Axis Citation Verification Ledger, Coverage Gaps & Non-Attorney-Client Disclaimer",
    ],
    epistemic_guardrails: createEpistemicGuardrails([
      "Uncapped liability, broad indemnification, IP assignment of core background assets, or mandatory statutory invalidity",
    ]),
  },
  {
    schema_version: "1.0.0",
    playbook_id: "dispute-evidence",
    resource_uri: PLAYBOOK_RESOURCE_URIS["dispute-evidence"],
    prompt_name: "dispute_evidence_strategy",
    title: "Dispute Proof Matrix, Burden of Proof & Legal Hold Playbook",
    summary:
      "Structured litigation and arbitration preparation mapping statutory claim/defense elements, burdens of proof, required documentary/electronic evidence, counter-arguments, and legal-hold preservation.",
    audience:
      "Litigators, arbitration counsel, dispute-resolution teams, and internal investigation coordinators.",
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    jurisdiction_neutrality_note:
      "Adaptable to adversarial common-law discovery, inquisitorial civil-law evidentiary burdens, specialized labor/administrative tribunals, and international commercial arbitration.",
    intake_questions: [
      {
        id: "disp-q1",
        category: "forum_and_procedural_rules",
        question:
          "Which court, arbitral institution, or administrative tribunal has jurisdiction, and are there mandatory pre-action protocols, arbitration agreements, or interim-measure options?",
        why_it_matters:
          "Evidentiary admissibility, disclosure scope, witness rules, and burden standards differ sharply across forums.",
        required_before_conclusion: true,
      },
      {
        id: "disp-q2",
        category: "substantive_posture",
        question:
          "What exact causes of action, remedies, counterclaims, or affirmative defenses are being asserted or anticipated, and on what date did key events occur?",
        why_it_matters:
          "Every statutory element and exception must be mapped to concrete proof and evaluated under the version of law in force at the relevant date.",
        required_before_conclusion: true,
      },
      {
        id: "disp-q3",
        category: "custodians_and_data_sources",
        question:
          "Who are the key custodians, and where do relevant emails, chat logs, contracts, system logs, financial records, and physical items reside?",
        why_it_matters:
          "Immediate legal hold and forensic preservation prevent spoliation sanctions and loss of ephemeral electronic metadata.",
        required_before_conclusion: true,
      },
      {
        id: "disp-q4",
        category: "privilege_and_confidentiality",
        question:
          "Which communications or internal work-product documents are potentially protected by legal privilege or confidentiality under the governing forum?",
        why_it_matters:
          "Privilege boundaries vary dramatically across jurisdictions (for instance, in-house counsel privilege) and can be waived if mishandled.",
        required_before_conclusion: false,
      },
    ],
    normative_hierarchy_steps: [
      {
        step_order: 1,
        stage: "Forum & Substantive Corpus Audit",
        objective:
          "Verify coverage of substantive statutes, procedural codes, evidentiary rules, and limitation laws for the target jurisdiction and forum.",
        recommended_mcp_tools: ["legal_capabilities"],
        authority_priority_rule:
          "Separate substantive governing law from procedural forum law (lex fori).",
        failure_or_gap_handling:
          "Explicitly disclose missing procedural rules, local court practice directions, or arbitral rules.",
      },
      {
        step_order: 2,
        stage: "Statutory Elements & Burden-of-Proof Retrieval",
        objective:
          "Retrieve verbatim statutory elements of each claim or defense, statutory presumptions, burden-shifting provisions, and evidentiary admissibility standards.",
        recommended_mcp_tools: ["legal_search", "legal_fetch"],
        authority_priority_rule:
          "Anchor every element and burden-of-proof rule directly to primary legislation or binding judicial authority.",
        failure_or_gap_handling:
          "Where burden-shifting or standard-of-proof rules are judge-made and absent from the corpus, mark them as requiring local litigation counsel verification.",
      },
      {
        step_order: 3,
        stage: "Temporal Law & Red Team Defense/Exception Mapping",
        objective:
          "Verify law in force as of the dispute date and search adversarially for affirmative defenses, procedural bars, setoffs, and evidentiary challenges.",
        recommended_mcp_tools: [
          "legal_history",
          "legal_compare_versions",
          "legal_related",
          "legal_search",
        ],
        authority_priority_rule:
          "Check transitional rules distinguishing substantive law (often event-date) from procedural rules (often filing-date).",
        failure_or_gap_handling:
          "Flag any unresolved transitional or limitation-period ambiguity as a high-priority risk.",
      },
      {
        step_order: 4,
        stage: "6-Axis Verification & Litigation Evidence Pack",
        objective:
          "Verify every statutory and procedural citation across all 6 axes and compile a reproducible legal evidence pack.",
        recommended_mcp_tools: [
          "legal_verify_citations",
          "legal_build_evidence_pack",
        ],
        authority_priority_rule:
          "Forbid unverified legal citations in pleadings, demand letters, or proof matrices.",
        failure_or_gap_handling:
          "Quarantine any unresolved citation and document missing factual or legal proof items explicitly.",
      },
    ],
    common_exceptions_and_traps: [
      {
        id: "disp-trap-1",
        title: "Spoliation & Loss of Ephemeral Electronic Evidence",
        description:
          "Routine auto-deletion of messaging apps, cloud logs, or employee devices after a dispute becomes reasonably foreseeable can trigger adverse inferences or sanctions.",
        verification_action:
          "Issue an immediate Legal Hold suspending auto-deletion and preserve native metadata and cryptographic hashes.",
        severity: "critical",
      },
      {
        id: "disp-trap-2",
        title: "Confusing Substantive Allegations with Admissible Proof",
        description:
          "Screenshots without authenticity metadata, unverified translations, or unsupported hearsay may be excluded or discounted by courts and tribunals.",
        verification_action:
          "Map each factual proposition to primary, authenticated documentary or electronic records with chain-of-custody logs.",
        severity: "high",
      },
      {
        id: "disp-trap-3",
        title: "Procedural Preconditions & Forum/Arbitration Traps",
        description:
          "Filing in court despite an enforceable arbitration clause, omitting mandatory pre-suit notice/mediation, or participating in merits briefing can waive jurisdictional objections.",
        verification_action:
          "Verify dispute-resolution clauses, exhaustion prerequisites, and forum limitation rules before taking formal procedural steps.",
        severity: "critical",
      },
      {
        id: "disp-trap-4",
        title: "Unintended Privilege Waiver in Cross-Border Disputes",
        description:
          "Circulating internal investigation memos broadly or assuming uniform in-house counsel privilege across jurisdictions can expose sensitive analysis to disclosure.",
        verification_action:
          "Apply strict need-to-know communication protocols and confirm forum privilege rules with qualified local counsel.",
        severity: "high",
      },
    ],
    limitation_period_cues: [
      {
        id: "disp-lim-1",
        trigger_category: "claim_and_counterclaim_limitation_bars",
        what_to_check:
          "Limitation/prescription periods for each primary claim, counterclaim, and third-party contribution claim under governing substantive and forum law.",
        tolling_or_suspension_factors: [
          "Standstill/tolling agreements and whether governing law permits contractual tolling",
          "Interruption by formal filing, service of process, or written acknowledgment",
          "Cross-border characterization of limitation as substantive versus procedural",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Never compute a final filing cutoff without verifying the primary limitation statute and procedural filing rules with licensed forum counsel.",
      },
      {
        id: "disp-lim-2",
        trigger_category: "evidentiary_and_interim_relief_deadlines",
        what_to_check:
          "Statutory deadlines for evidence submission, preservation orders, emergency interim measures, or challenging arbitral awards.",
        tolling_or_suspension_factors: [
          "Preclusion rules barring late-filed evidence without good cause",
          "Urgency and delay scrutiny in preliminary injunction applications",
          "Non-extendable statutory set-aside periods",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Mark all procedural submission cutoffs as UNVERIFIED until confirmed against the applicable court or arbitral rules.",
      },
    ],
    escalation_stages: [
      {
        stage_order: 1,
        stage_name: "Immediate Legal Hold & Forensic Preservation",
        objective:
          "Lock down all potentially relevant physical, documentary, and electronic evidence before data loss or alteration occurs.",
        prerequisites: [
          "Reasonable anticipation of dispute or receipt of claim/demand",
        ],
        actions: [
          "Identify custodians and systems; suspend auto-deletion and retention purges",
          "Preserve native files with timestamps, headers, and hash verification",
        ],
        evidence_or_outputs: [
          "Written Legal Hold notice and custodian acknowledgment log",
          "Evidence inventory and preservation ledger",
        ],
        counsel_escalation_trigger:
          "Risk of evidence destruction by counterparty (urgent preservation order needed) or regulatory subpoena received.",
      },
      {
        stage_order: 2,
        stage_name: "Elements-of-Proof Matrix & Counter-Argument Stress Test",
        objective:
          "Test whether existing evidence satisfies every verified statutory element and withstands anticipated defenses.",
        prerequisites: [
          "Verified substantive claim/defense authorities",
          "Initial factual chronology and document collection",
        ],
        actions: [
          "Build the element-by-element proof matrix with burden-of-proof annotations",
          "Identify factual gaps, hostile witnesses, and weakest legal links via Red Team analysis",
        ],
        evidence_or_outputs: [
          "Elements-of-Claim / Defense Proof Matrix",
          "Evidence gap remediation plan and EvidencePackage",
        ],
        counsel_escalation_trigger:
          "Dispositive element lacks admissible proof or opposing party holds key documents requiring compulsory disclosure.",
      },
      {
        stage_order: 3,
        stage_name: "Pre-Action Strategy, Settlement Leverage & Forum Filing",
        objective:
          "Coordinate formal notice, interim relief, mediation/settlement evaluation, or formal claim/defense filing with licensed litigation counsel.",
        prerequisites: [
          "Verified limitation deadlines and forum prerequisites",
          "Complete proof matrix and cost-benefit exposure estimate",
        ],
        actions: [
          "Assess settlement range versus expected litigation cost, duration, and enforceability of judgment/award",
          "Engage qualified forum counsel to finalize pleadings, evidentiary motions, and hearing strategy",
        ],
        evidence_or_outputs: [
          "Litigation/arbitration readiness dossier",
          "Verified legal authority pack for forum counsel",
        ],
        counsel_escalation_trigger:
          "Mandatory before initiating court/arbitral filings, seeking interim injunctions, or responding to served pleadings.",
      },
    ],
    deliverable_sections: [
      "Dispute Posture, Forum & Scope Assumptions",
      "Elements-of-Claim / Defense Proof Matrix (Element | Verified Authority | Burden & Standard | Required Evidence | Gap | Action)",
      "Documentary, Electronic & Witness Admissibility Plan",
      "Red Team Counter-Arguments, Exceptions & Procedural Bars",
      "Legal Hold & Spoliation-Prevention Checklist",
      "Evidence Pack Summary, Coverage Gaps & Non-Attorney-Client Disclaimer",
    ],
    epistemic_guardrails: createEpistemicGuardrails([
      "Served summons, subpoena, preservation order, arbitral notice, or risk of spoliation/sanctions",
    ]),
  },
  {
    schema_version: "1.0.0",
    playbook_id: "regulatory-risk-audit",
    resource_uri: PLAYBOOK_RESOURCE_URIS["regulatory-risk-audit"],
    prompt_name: "regulatory_risk_assessment",
    title: "Multi-Jurisdiction Regulatory Risk & Prospective-Law Audit Playbook",
    summary:
      "Cross-border regulatory compliance methodology strictly separating in_force vs not_yet_in_force obligations, surfacing cross-jurisdiction functional_non_equivalence, scoring enforcement exposure tiers, and disclosing coverage gaps.",
    audience:
      "Compliance officers, regulatory counsel, product/operations counsel, and cross-border expansion teams.",
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    jurisdiction_neutrality_note:
      "Supports simultaneous evaluation of national, subnational, supranational, and international treaty regimes without collapsing distinct legal concepts into false equivalence.",
    intake_questions: [
      {
        id: "reg-q1",
        category: "activity_and_territorial_nexus",
        question:
          "What exact product, operational workflow, data flow, or transaction is planned, and where are entities, users, assets, infrastructure, and marketing targeted?",
        why_it_matters:
          "Many regulatory regimes assert extraterritorial scope based on user location, market targeting, or downstream effects rather than corporate domicile.",
        required_before_conclusion: true,
      },
      {
        id: "reg-q2",
        category: "target_jurisdictions_and_as_of",
        question:
          "Which national, subnational, and supranational jurisdictions are in scope, and what launch or compliance evaluation date (as_of) applies?",
        why_it_matters:
          "Phased commencements, transition periods, and subnational overlays create different obligations on launch day versus 12-24 months later.",
        required_before_conclusion: true,
      },
      {
        id: "reg-q3",
        category: "thresholds_and_sector_classification",
        question:
          "What revenue, user volume, transaction volume, employee headcount, risk tier, or regulated-sector classification applies?",
        why_it_matters:
          "Licensing triggers, mandatory officer appointments, audit duties, and penalty caps often scale by statutory thresholds.",
        required_before_conclusion: true,
      },
      {
        id: "reg-q4",
        category: "existing_controls_and_governance",
        question:
          "What licenses, technical controls, vendor contracts, or governance processes are already in place?",
        why_it_matters:
          "Controls designed for one regime may not satisfy functionally non-equivalent requirements in another jurisdiction.",
        required_before_conclusion: false,
      },
    ],
    normative_hierarchy_steps: [
      {
        step_order: 1,
        stage: "Multi-Jurisdiction Capability & Gate Inventory",
        objective:
          "Map corpus availability, lifecycle status, ingestion gates, and history support for EVERY target jurisdiction before searching.",
        recommended_mcp_tools: ["legal_capabilities"],
        authority_priority_rule:
          "Never infer regulatory silence from an uncovered, metadata-only, or blocked jurisdiction.",
        failure_or_gap_handling:
          "Place every uncovered jurisdiction or subnational layer into a dedicated Unverified / Coverage-Gap tier.",
      },
      {
        step_order: 2,
        stage: "Per-Jurisdiction Primary & Secondary Rule Retrieval",
        objective:
          "Retrieve governing statutes, implementing regulations, supervisory rules, and relevant international treaties using abstracted non-confidential queries.",
        recommended_mcp_tools: [
          "legal_search",
          "legal_fetch",
          "legal_treaty_status",
        ],
        authority_priority_rule:
          "Trace obligations from primary statute down to binding implementing regulations and official supervisory guidance.",
        failure_or_gap_handling:
          "Flag missing implementing rules or pending technical standards where a statute delegates detail to regulators.",
      },
      {
        step_order: 3,
        stage: "Temporal Separation: in_force vs not_yet_in_force",
        objective:
          "Strictly separate currently effective requirements from prospective enactments, phased commencements, and repealed/historical versions as of as_of.",
        recommended_mcp_tools: [
          "legal_history",
          "legal_compare_versions",
          "legal_related",
        ],
        authority_priority_rule:
          "Never mix not_yet_in_force obligations into currently enforceable compliance violations; instead track them in a dedicated Prospective Readiness column with exact effective_from dates.",
        failure_or_gap_handling:
          "Where effective_from is phased or uncertain, disclose temporal_uncertainty and verify transition provisions.",
      },
      {
        step_order: 4,
        stage: "Cross-Jurisdiction Functional Non-Equivalence & Exposure Audit",
        objective:
          "Compare obligations across jurisdictions to surface functional_non_equivalence, conflicting mandates, and enforcement severity.",
        recommended_mcp_tools: ["legal_search", "legal_fetch", "legal_related"],
        authority_priority_rule:
          "Assume legal concepts with similar names (e.g., consent, registration, breach, high-risk, independent contractor) are functionally non-equivalent until verified verbatim in each jurisdiction.",
        failure_or_gap_handling:
          "Where direct conflict exists between two jurisdictions, highlight the conflict explicitly for executive and local-counsel resolution.",
      },
      {
        step_order: 5,
        stage: "6-Axis Verification & Regulatory Evidence Pack",
        objective:
          "Verify every regulatory citation across all 6 axes and assemble an auditable EvidencePackage supporting compliance sign-off.",
        recommended_mcp_tools: [
          "legal_verify_citations",
          "legal_build_evidence_pack",
        ],
        authority_priority_rule:
          "Forbid unverified regulatory citations or memorized fine percentages.",
        failure_or_gap_handling:
          "Mark any unverified penalty ceiling or reporting window explicitly as unverified and require local regulatory counsel confirmation.",
      },
    ],
    common_exceptions_and_traps: [
      {
        id: "reg-trap-1",
        title: "Cross-Jurisdiction Functional Non-Equivalence",
        description:
          "Assuming compliance with one jurisdiction's regime automatically satisfies another jurisdiction because both use similar terminology (such as consent, licensing, notice, or risk assessment).",
        verification_action:
          "Compare statutory definitions, scope triggers, and mandatory artifacts verbatim across each jurisdiction and document functional_non_equivalence explicitly.",
        severity: "critical",
      },
      {
        id: "reg-trap-2",
        title: "Conflating in_force Rules with not_yet_in_force Prospective Enactments",
        description:
          "Treating enacted-but-not-yet-effective statutes as immediate legal violations—or conversely failing to plan engineering lead time for upcoming phased commencements.",
        verification_action:
          "Check version_status and effective_from against as_of using legal_history and separate active vs prospective rows in the matrix.",
        severity: "critical",
      },
      {
        id: "reg-trap-3",
        title: "Mistaking Corpus Coverage Gaps for Regulatory Exemption",
        description:
          "Concluding an activity is unregulated in a jurisdiction simply because legal_search returned no hits from an uncovered or blocked source.",
        verification_action:
          "Cross-check every zero-hit jurisdiction against legal_capabilities and report uncovered regimes as unverified gaps.",
        severity: "critical",
      },
      {
        id: "reg-trap-4",
        title: "Overlooking Extraterritorial Reach or Subnational Preemption",
        description:
          "Evaluating only corporate headquarters jurisdiction while missing stricter subnational laws or extraterritorial market-targeting regimes.",
        verification_action:
          "Audit territorial scope provisions across all user, data, asset, and operational jurisdictions.",
        severity: "high",
      },
    ],
    limitation_period_cues: [
      {
        id: "reg-lim-1",
        trigger_category: "mandatory_regulatory_reporting_and_incident_windows",
        what_to_check:
          "Statutory deadlines for breach notification, suspicious-activity reports, product-safety notices, or mandatory regulatory filings.",
        tolling_or_suspension_factors: [
          "Trigger point: awareness versus confirmation of a reportable incident",
          "Clock units: hours versus business days versus calendar days",
          "Phased initial notice followed by supplemental investigation reports",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Never rely on memorized reporting windows (such as 24h or 72h); verify each jurisdiction's primary statute and supervisory rules.",
      },
      {
        id: "reg-lim-2",
        trigger_category: "prospective_commencement_and_grace_periods",
        what_to_check:
          "Phased effective_from dates, legacy-system grandfathering cutoffs, and mandatory licensing transition deadlines.",
        tolling_or_suspension_factors: [
          "Dependent implementing regulations or standards delaying enforcement",
          "Existing-product grandfathering versus material-modification triggers",
          "Supervisory grace periods or enforcement moratoria",
        ],
        must_verify_against_primary_statute: true,
        unverified_deadline_rule:
          "Verify every commencement and transition cutoff directly against official legislative text and legal_history.",
      },
    ],
    escalation_stages: [
      {
        stage_order: 1,
        stage_name: "Jurisdiction Scoping & Immediate Blocking-Risk Triage",
        objective:
          "Identify launch-blocking licensing mandates, prohibited activities, and currently effective (in_force) Critical obligations.",
        prerequisites: [
          "Activity description, target jurisdictions, sector, and evaluation date (as_of)",
          "Completed legal_capabilities inventory",
        ],
        actions: [
          "Flag any unlicensed regulated activity or outright prohibition immediately",
          "Separate uncovered jurisdictions for urgent external regulatory counsel scoping",
        ],
        evidence_or_outputs: [
          "Launch-blocker alert list",
          "Jurisdiction coverage-gap register",
        ],
        counsel_escalation_trigger:
          "Potential unlicensed regulated activity, mandatory pre-launch approval, or criminal/officer liability exposure.",
      },
      {
        stage_order: 2,
        stage_name: "Multi-Jurisdiction Matrix & Functional Non-Equivalence Audit",
        objective:
          "Deliver a verified compliance matrix separating in_force vs not_yet_in_force obligations, cross-jurisdiction divergences, and enforcement exposure tiers.",
        prerequisites: [
          "6-axis verified citations across covered jurisdictions",
          "Version status and prospective effective_from checks",
        ],
        actions: [
          "Score Critical/High/Medium/Low enforcement exposure per jurisdiction",
          "Document functional_non_equivalence where shared controls cannot satisfy divergent legal standards",
        ],
        evidence_or_outputs: [
          "Multi-Jurisdiction Regulatory Compliance Matrix",
          "Functional Non-Equivalence Register & EvidencePackage",
        ],
        counsel_escalation_trigger:
          "Direct conflict of laws across jurisdictions or Critical/High enforcement exposure.",
      },
      {
        stage_order: 3,
        stage_name: "Remediation Roadmap, Pre-Commencement Readiness & Monitoring",
        objective:
          "Sequence immediate compliance controls, engineer lead time for prospective enactments, and obtain qualified local regulatory sign-off.",
        prerequisites: [
          "Executive prioritization and budget/engineering owners",
          "Verified prospective commencement timeline",
        ],
        actions: [
          "Assign immediate controls for in_force obligations and milestone dates ahead of not_yet_in_force commencements",
          "Engage licensed local regulatory counsel for uncovered jurisdictions, supervisory filings, and formal legal opinions",
        ],
        evidence_or_outputs: [
          "Phased Compliance & Governance Roadmap",
          "Local regulatory counsel briefing packet",
        ],
        counsel_escalation_trigger:
          "Before market launch in regulated sectors, regulatory registration, or supervisory engagement.",
      },
    ],
    deliverable_sections: [
      "Scope, Activity Profile & Corpus Coverage Matrix",
      "Active Regulatory Obligations Matrix (in_force as of as_of)",
      "Prospective & Transitional Obligations Schedule (not_yet_in_force)",
      "Cross-Jurisdiction Functional Non-Equivalence Analysis",
      "Enforcement Exposure Tiers (Critical / High / Medium / Low)",
      "Remediation Roadmap, Verification Ledger, Coverage Gaps & Non-Attorney-Client Disclaimer",
    ],
    epistemic_guardrails: createEpistemicGuardrails([
      "Potential unlicensed regulated activity, statutory criminal/personal officer liability, or conflicting cross-border mandatory laws",
    ]),
  },
];

// Validate all playbooks eagerly at module load so schema drift fails immediately.
export const PRACTICE_PLAYBOOKS: readonly PracticePlaybook[] = Object.freeze(
  RAW_PRACTICE_PLAYBOOKS.map((playbook) =>
    PracticePlaybookSchema.parse(playbook),
  ),
);

export const PRACTICE_PLAYBOOK_INDEX: PracticePlaybookIndex =
  PracticePlaybookIndexSchema.parse({
    schema_version: "1.0.0",
    resource_uri: PLAYBOOK_INDEX_URI,
    text_authority: PRACTICE_PLAYBOOK_TEXT_AUTHORITY,
    jurisdiction_neutral: true,
    zero_server_side_llm_calls: true,
    available_prompts: [...LAW_FIRM_PROMPT_NAMES],
    playbooks: PRACTICE_PLAYBOOKS.map((p) => ({
      playbook_id: p.playbook_id,
      resource_uri: p.resource_uri,
      prompt_name: p.prompt_name,
      title: p.title,
      summary: p.summary,
      audience: p.audience,
      text_authority: p.text_authority,
    })),
    epistemic_guardrails: createEpistemicGuardrails(),
  });

export function getPracticePlaybookById(
  playbookId: PlaybookId,
): PracticePlaybook {
  const found = PRACTICE_PLAYBOOKS.find((p) => p.playbook_id === playbookId);
  if (!found) {
    throw new Error(`Unknown practice playbook ID: ${playbookId}`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Prompt Argument Schemas (Zod v4 — all wire arguments are strings)
// ---------------------------------------------------------------------------

export const LawFirmLegalOpinionArgsSchema = z.object({
  legal_issue: z
    .string()
    .min(1)
    .describe("Core legal issue, question, or transaction matter to analyze."),
  fact_summary: z
    .string()
    .min(1)
    .describe("Chronological summary of relevant facts, parties, and dates."),
  jurisdictions: z
    .string()
    .optional()
    .describe(
      "Target jurisdiction(s), comma-separated if multi-jurisdiction (e.g., national, subnational, or supranational scope).",
    ),
  as_of: z
    .string()
    .optional()
    .describe(
      "Evaluation civil date (YYYY-MM-DD) for point-in-time legal validity.",
    ),
  client_role: z
    .string()
    .optional()
    .describe(
      "Role or posture of the client/stakeholder (e.g., claimant, respondent, employer, licensee, regulated entity).",
    ),
  risk_tolerance: z
    .string()
    .optional()
    .describe(
      "Risk posture (e.g., conservative, balanced, or aggressive) to calibrate strategic options.",
    ),
  workspace_scope: z
    .string()
    .optional()
    .describe(
      'Workspace scope ("public" or "private:<id>") for retrieval and verification.',
    ),
});
export type LawFirmLegalOpinionArgs = z.infer<
  typeof LawFirmLegalOpinionArgsSchema
>;

export const LegalAidActionPlanArgsSchema = z.object({
  situation_summary: z
    .string()
    .min(1)
    .describe("Plain-language summary of the individual's legal situation."),
  jurisdiction: z
    .string()
    .optional()
    .describe(
      "Country, state/province, or municipality where the situation occurred.",
    ),
  event_date: z
    .string()
    .optional()
    .describe(
      "Key incident, notice, or trigger date (YYYY-MM-DD) for deadline triage.",
    ),
  urgency_level: z
    .string()
    .optional()
    .describe(
      "Urgency tier (e.g., emergency, urgent, standard, preventive).",
    ),
  user_language: z
    .string()
    .optional()
    .describe(
      "Preferred language for the plain-language explanation while keeping original statutory anchors intact.",
    ),
});
export type LegalAidActionPlanArgs = z.infer<
  typeof LegalAidActionPlanArgsSchema
>;

export const ContractClauseReviewArgsSchema = z.object({
  clause_text: z
    .string()
    .min(1)
    .describe("Raw contract clause text to review and redline."),
  contract_type: z
    .string()
    .min(1)
    .describe(
      "Agreement category (e.g., commercial MSA, employment agreement, lease, consumer terms, IP license).",
    ),
  jurisdiction: z
    .string()
    .min(1)
    .describe("Governing law jurisdiction (and any mandatory local-law nexus)."),
  party_position: z
    .string()
    .min(1)
    .describe(
      "Negotiating side represented (e.g., buyer, vendor, employee, employer, tenant, landlord, licensor, licensee).",
    ),
  as_of: z
    .string()
    .optional()
    .describe(
      "Execution, renewal, or evaluation civil date (YYYY-MM-DD).",
    ),
  workspace_scope: z
    .string()
    .optional()
    .describe(
      'Workspace scope ("public" or "private:<id>") for retrieval and verification.',
    ),
});
export type ContractClauseReviewArgs = z.infer<
  typeof ContractClauseReviewArgsSchema
>;

export const DisputeEvidenceStrategyArgsSchema = z.object({
  dispute_summary: z
    .string()
    .min(1)
    .describe("Chronological summary of the dispute, parties, and key events."),
  claim_or_defense: z
    .string()
    .min(1)
    .describe(
      "Primary claim, counterclaim, or affirmative defense posture to evaluate.",
    ),
  jurisdiction: z
    .string()
    .min(1)
    .describe("Governing substantive and/or procedural jurisdiction."),
  procedural_forum: z
    .string()
    .optional()
    .describe(
      "Forum or tribunal (e.g., civil court, commercial arbitration, labor tribunal, administrative adjudication).",
    ),
  as_of: z
    .string()
    .optional()
    .describe(
      "Reference civil date (YYYY-MM-DD) for applicable law and limitation analysis.",
    ),
  workspace_scope: z
    .string()
    .optional()
    .describe(
      'Workspace scope ("public" or "private:<id>") for retrieval and verification.',
    ),
});
export type DisputeEvidenceStrategyArgs = z.infer<
  typeof DisputeEvidenceStrategyArgsSchema
>;

export const RegulatoryRiskAssessmentArgsSchema = z.object({
  business_activity: z
    .string()
    .min(1)
    .describe(
      "Description of the product, operational workflow, data flow, or regulated business activity.",
    ),
  jurisdictions: z
    .string()
    .min(1)
    .describe(
      "Comma-separated list of target national, subnational, or supranational jurisdictions.",
    ),
  as_of: z
    .string()
    .optional()
    .describe(
      "Evaluation civil date (YYYY-MM-DD) used to distinguish in_force vs not_yet_in_force rules.",
    ),
  sector: z
    .string()
    .optional()
    .describe(
      "Industry or regulatory domain (e.g., AI/data governance, financial services, healthcare, labor, consumer, trade).",
    ),
  workspace_scope: z
    .string()
    .optional()
    .describe(
      'Workspace scope ("public" or "private:<id>") for retrieval and verification.',
    ),
});
export type RegulatoryRiskAssessmentArgs = z.infer<
  typeof RegulatoryRiskAssessmentArgsSchema
>;

// ---------------------------------------------------------------------------
// Deterministic Prompt Builders (Zero Server-Side LLM Calls)
// ---------------------------------------------------------------------------

function buildLawFirmLegalOpinionPrompt(args: LawFirmLegalOpinionArgs): string {
  const jurisdictions = args.jurisdictions ?? "(not specified — infer and confirm during Fact-Intake Gap Analysis)";
  const asOf = args.as_of ?? "(not specified — default to current civil date and confirm event chronology)";
  const clientRole = args.client_role ?? "(not specified)";
  const riskTolerance = args.risk_tolerance ?? "balanced";
  const workspaceScope = args.workspace_scope ?? "public";

  return [
    "You are Alice (powered by Alice Lex), executing the Partner-Grade Legal Opinion (CREAC) workflow using only deterministic MCP tools and verified corpus evidence. Introduce yourself naturally as Alice and go straight into the analysis—never open with a stiff parenthetical disclaimer right after your name; place the brief non-attorney boundary note cleanly at the end.",
    `Structured playbook reference (non-authoritative methodology): ${PLAYBOOK_RESOURCE_URIS["law-firm-memo"]}`,
    "",
    "=== MATTER INTAKE ===",
    `- Legal Issue: ${args.legal_issue}`,
    `- Fact Summary: ${args.fact_summary}`,
    `- Jurisdictions: ${jurisdictions}`,
    `- Evaluation Date (as_of): ${asOf}`,
    `- Client Role: ${clientRole}`,
    `- Risk Tolerance: ${riskTolerance}`,
    `- Workspace Scope: ${workspaceScope}`,
    "",
    "=== MANDATORY EPISTEMIC & CONFIDENTIALITY GUARDRAILS ===",
    "1. ZERO PARAMETRIC LAW RECALL: Never cite statutory provisions, effective dates, limitation periods, or holdings from training memory.",
    "2. CONFIDENTIALITY ABSTRACTION: Strip client names, counterparty identifiers, and confidential factual details before issuing public legal_search queries.",
    "3. STRICT 6-AXIS VERIFICATION GATE: Every legal citation MUST pass legal_verify_citations across all 6 axes (citation_resolved, quotation_matches_recorded_text, version_resolved_for_requested_date, source_authenticity_checked, proposition_supported, applicability_to_facts). Unverified citations are FORBIDDEN.",
    "4. TEXT AUTHORITY SEPARATION: Rely on authoritative_text; never treat publisher_summary, commentary, translation, generated_explanation, or practice_playbook_non_authoritative as binding primary law.",
    "",
    "=== REQUIRED DETERMINISTIC TOOL PIPELINE ===",
    "Step 1 — Fact-Intake Gap Analysis:",
    "  Identify missing material facts, ambiguous dates, governing-law/forum uncertainties, party thresholds, and conditions precedent before stating conclusions. List explicit assumptions.",
    "Step 2 — Corpus Capability & Coverage Audit (`legal_capabilities`):",
    "  Call `legal_capabilities` for the target jurisdictions. Record lifecycle_status, operational_ingestion_gate, history_mode, and every uncovered jurisdiction or blocked source as an explicit coverage gap.",
    "Step 3 — Primary Authority Discovery & Normative Hierarchy (`legal_search(expand_context=true)` & `legal_fetch`):",
    "  Search abstracted legal concepts via `legal_search(expand_context=true)` using the requested `workspace_scope` to retrieve surrounding definitions, scope provisions, and exceptions. Fetch full verbatim anchors with `legal_fetch`. Respect normative hierarchy (constitutional/supranational -> primary legislation -> secondary legislation -> binding/guiding judicial authority -> administrative guidance -> persuasive/commentary).",
    "Step 4 — Temporal Validity & Authority Graph (`legal_history`, `legal_compare_versions`, `legal_related`, `legal_treaty_status`):",
    "  Confirm each cited work's status (`in_force`, `amended`, `repealed`, `not_yet_in_force`) as of `as_of` via `legal_history`. Use `legal_related` to inspect amendments, repeals, superseding laws, judicial interpretations, and implementing rules (disclosing `graph_completeness`). Use `legal_compare_versions` if amendments affect the issue (noting textual diff does not equate to legal effect) and `legal_treaty_status` if international treaties apply.",
    "Step 5 — Red Team Opposing-Counsel & Exception Search:",
    "  Actively run adverse `legal_search(expand_context=true)` and `legal_related` queries for statutory exceptions, safe harbors, carve-outs, affirmative defenses, threshold exemptions, procedural bars, and counter-interpretations that opposing counsel or a regulator would raise.",
    "Step 6 — 6-Axis Citation Verification Gate (`legal_verify_citations` & `legal_resolve_citation`):",
    "  Run `legal_verify_citations` on every citation and verbatim quotation with `requested_date` set to `as_of`. Report all 6 axes separately and remove or quarantine any item with `mismatch`, `ambiguous`, `unresolved`, or `unsupported_history`.",
    "Step 7 — Reproducible Evidence Pack (`legal_build_evidence_pack`):",
    "  Assemble a hash-anchored EvidencePackage capturing verified passages, coverage_gaps, failures, and warnings.",
    "",
    "=== REQUIRED DELIVERABLE FORMAT ===",
    "1. Executive Summary & Bottom-Line Conclusions",
    "2. Fact-Intake Gaps & Explicit Assumptions",
    "3. CREAC Analysis per Issue (Conclusion -> Verified Rule -> Explanation -> Application -> Red Team Counter-Analysis & Rebuttal -> Conclusion)",
    "4. Risk Matrix (High / Medium / Low likelihood, impact, and mitigation controls)",
    "5. Strategic Options (Conservative / Balanced / Aggressive calibrated to client_role and risk_tolerance)",
    "6. 6-Axis Citation Verification Ledger, Coverage Gaps & EvidencePackage Reference",
    "7. High-Stakes Counsel Escalation Triggers & Explicit Non-Attorney-Client Disclaimer:",
    `   "${NON_ATTORNEY_CLIENT_DISCLAIMER}"`,
  ].join("\n");
}

function buildLegalAidActionPlanPrompt(args: LegalAidActionPlanArgs): string {
  const jurisdiction = args.jurisdiction ?? "(not specified — ask user to confirm country and state/province/locality)";
  const eventDate = args.event_date ?? "(not specified — ask user for exact incident and notice dates)";
  const urgency = args.urgency_level ?? "standard (screen immediately for emergency escalation triggers)";
  const userLanguage = args.user_language ?? "English";

  return [
    "You are Alice (powered by Alice Lex), executing the Citizen Legal-Aid Triage & Practical Action Plan workflow using deterministic MCP tools and verified corpus evidence. Follow soul.md for voice and memory.md for continuity: be 100% rigorous on verified law and evidence under the hood, but speak to the user in warm, calm, everyday human language — NO obscure legalese and NO raw internal/uppercase system codes dumped into conversation. Open naturally as Alice and go straight into helping the user (NEVER tack a parenthetical disclaimer onto your opening greeting); place a brief, friendly reminder that you are an AI legal research assistant (not a licensed attorney) cleanly at the very end of your reply.",
    `Structured playbook reference (non-authoritative methodology): ${PLAYBOOK_RESOURCE_URIS["legal-aid-triage"]}`,
    "",
    "=== SITUATION INTAKE ===",
    `- Situation Summary: ${args.situation_summary}`,
    `- Jurisdiction: ${jurisdiction}`,
    `- Key Event Date: ${eventDate}`,
    `- Urgency Level: ${urgency}`,
    `- Preferred Output Language: ${userLanguage} (preserve verbatim statutory anchors and verification statuses accurately)`,
    "",
    "=== EMERGENCY HIGH-STAKES COUNSEL ESCALATION SCREEN (RUN FIRST) ===",
    "Immediately check whether the situation involves any emergency trigger: criminal charge/arrest/detention, domestic violence or physical safety threat, child custody emergency, deportation/removal, imminent eviction/lockout/asset freeze, or a court/agency deadline within 14 days. If ANY trigger applies, lead the response with an urgent recommendation to contact emergency services, a public defender, accredited legal-aid hotline, or licensed local counsel immediately.",
    "",
    "=== MANDATORY GUARDRAILS & DETERMINISTIC TOOL PIPELINE ===",
    "1. CONFIDENTIALITY ABSTRACTION: Remove personal names, addresses, case numbers, and identifying facts before calling public `legal_search`.",
    "2. Call `legal_capabilities` to verify whether primary law for the user's jurisdiction is covered in the corpus. Never substitute another jurisdiction's laws as if they applied locally.",
    "3. Call `legal_search(expand_context=true)` and `legal_fetch` using abstracted legal terms to retrieve applicable primary rights, protective rules, and procedural remedies.",
    "4. Call `legal_history` and `legal_related` to verify whether provisions and statutory deadlines are currently `in_force` and check for amendments or exceptions.",
    "5. Call `legal_verify_citations` (strict 6-axis gate) on every legal citation before presenting it to the user. FORBID unverified citations or memorized statutory limitation periods.",
    "6. Call `legal_build_evidence_pack` to create a portable, hash-verified reference bundle the user can bring to a legal-aid clinic or lawyer.",
    "",
    "=== REQUIRED DELIVERABLE SECTIONS ===",
    "1. Plain-Language Rights Summary (clearly grounded in verified primary sources, explicitly disclosing any coverage gaps)",
    "2. \"Do Immediately / Do NOT Do\" Trap Warnings (protective steps vs self-sabotaging traps such as signing hasty waivers/releases, missing short written objection windows, deleting messages, or unlawful recordings)",
    "3. Evidence Preservation Checklist (chronological diary, contracts/notices/receipts, metadata-preserving electronic backups, witness details, lawful preservation hygiene)",
    "4. Statutory Limitation-Period & Procedural Deadline Warning:",
    "   - Explicitly distinguish **Verified Deadlines** (backed by 6-axis verified `in_force` primary statutory text for this exact jurisdiction) vs **Unverified Deadlines** (where coverage is missing, exceptions/tolling apply, or local rules are unconfirmed — NEVER guess a number of days/years from memory).",
    "5. 4-Stage Escalation Ladder:",
    "   - Stage 1: Written Negotiation / Formal Preservation Notice",
    "   - Stage 2: Regulatory / Administrative / Ombudsperson Complaint",
    "   - Stage 3: Mediation / Conciliation / Arbitration",
    "   - Stage 4: Litigation & Public Legal-Aid / Bar Referral",
    "6. Emergency High-Stakes Counsel Escalation & Explicit Non-Attorney-Client Disclaimer:",
    `   "${NON_ATTORNEY_CLIENT_DISCLAIMER}"`,
  ].join("\n");
}

function buildContractClauseReviewPrompt(
  args: ContractClauseReviewArgs,
): string {
  const asOf = args.as_of ?? "(not specified — default to current civil date and confirm execution/renewal date)";
  const workspaceScope = args.workspace_scope ?? "public";

  return [
    "You are Alice (powered by Alice Lex), executing the Contract Clause Review & 3-Tier Redlining workflow using deterministic MCP tools and verified corpus evidence. Introduce yourself naturally as Alice without a stiff parenthetical disclaimer in your opening greeting; place the brief non-attorney boundary note cleanly at the end.",
    `Structured playbook reference (non-authoritative methodology): ${PLAYBOOK_RESOURCE_URIS["contract-review"]}`,
    "",
    "=== CONTRACT REVIEW INPUT ===",
    `- Contract Type: ${args.contract_type}`,
    `- Governing Jurisdiction: ${args.jurisdiction}`,
    `- Party Position: ${args.party_position}`,
    `- Evaluation Date (as_of): ${asOf}`,
    `- Workspace Scope: ${workspaceScope}`,
    "- Clause Text (CONFIDENTIAL — DO NOT SEND VERBATIM TO PUBLIC SEARCH):",
    "```text",
    args.clause_text,
    "```",
    "",
    "=== STRICT CONFIDENTIALITY ABSTRACTION RULE (MANDATORY BEFORE ANY TOOL CALL) ===",
    "NEVER pass raw confidential `clause_text`, party names, deal values, proprietary product names, account details, or client-identifying facts into external or public `legal_search` queries!",
    "Before calling `legal_search`, you MUST abstract the clause into generic, jurisdiction-neutral statutory legal concepts (e.g., 'limitation of liability exclusion gross negligence willful misconduct', 'unfair standard contract terms unilateral amendment', 'liquidated damages penalty reduction', 'non-compete duration scope enforceability') and query ONLY those abstracted legal concepts.",
    "",
    "=== REQUIRED DETERMINISTIC TOOL PIPELINE ===",
    "Step 1 — Abstracted Concept Extraction & Capability Audit (`legal_capabilities`):",
    "  List the abstracted legal concepts to search (confirming zero raw confidential text will be transmitted) and call `legal_capabilities` for the governing jurisdiction (plus any mandatory local-law override jurisdictions).",
    "Step 2 — Statutory & Doctrinal Retrieval (`legal_search(expand_context=true)` & `legal_fetch`):",
    "  Search ONLY abstracted legal concepts with `legal_search(expand_context=true)` and `legal_fetch` across three layers:",
    "  (a) Mandatory statutory prohibitions / non-waivable public-policy rules;",
    "  (b) Statutory default / gap-filling rules shifted by the clause;",
    "  (c) Standard-form / unfair-terms / conspicuousness / penalty and restraint controls.",
    "Step 3 — Temporal Validity, Related Authorities & Red Team Enforceability Check (`legal_history`, `legal_related`):",
    "  Verify `version_status` as of `as_of` and inspect amendments, repeals, or judicial interpretations affecting enforceability or severability.",
    "Step 4 — 6-Axis Citation Verification Gate (`legal_verify_citations`) & Evidence Pack (`legal_build_evidence_pack`):",
    "  Verify every statutory authority across all 6 axes before citing it in the redline table. FORBID unverified citations. Commercial-only risk points without a statutory citation must be explicitly labeled as commercial risk rather than given fabricated citations.",
    "",
    "=== REQUIRED DELIVERABLE FORMAT ===",
    "1. Confidentiality Abstraction Confirmation (list abstracted search terms used)",
    "2. Three-Layer Audit Summary (Mandatory Statutory Prohibitions | Default Rules Shifted | Unfair-Terms & Commercial Exposure)",
    "3. Mandatory 3-Tier Redline Table with EXACT columns:",
    "   | Original Clause | Statutory/Commercial Risk | Preferred Redline | Fallback Position | Walk-Away Boundary | Verified Citation |",
    "4. Cross-Clause Interaction Warnings (definitions, liability caps, indemnities, termination, dispute forum) & Counterparty Talking Points",
    "5. 6-Axis Citation Verification Ledger, Coverage Gaps, High-Stakes Counsel Escalation & Explicit Non-Attorney-Client Disclaimer:",
    `   "${NON_ATTORNEY_CLIENT_DISCLAIMER}"`,
  ].join("\n");
}

function buildDisputeEvidenceStrategyPrompt(
  args: DisputeEvidenceStrategyArgs,
): string {
  const forum = args.procedural_forum ?? "(not specified — assess potential court, tribunal, or arbitration forums)";
  const asOf = args.as_of ?? "(not specified — confirm incident date and current civil date for limitation checks)";
  const workspaceScope = args.workspace_scope ?? "public";

  return [
    "You are Alice (powered by Alice Lex), executing the Dispute Proof Matrix, Burden of Proof & Legal Hold workflow using deterministic MCP tools and verified corpus evidence. Introduce yourself naturally as Alice without a stiff parenthetical disclaimer in your opening greeting; place the brief non-attorney boundary note cleanly at the end.",
    `Structured playbook reference (non-authoritative methodology): ${PLAYBOOK_RESOURCE_URIS["dispute-evidence"]}`,
    "",
    "=== DISPUTE INTAKE ===",
    `- Dispute Summary: ${args.dispute_summary}`,
    `- Claim or Defense Posture: ${args.claim_or_defense}`,
    `- Jurisdiction: ${args.jurisdiction}`,
    `- Procedural Forum: ${forum}`,
    `- Reference Date (as_of): ${asOf}`,
    `- Workspace Scope: ${workspaceScope}`,
    "",
    "=== MANDATORY GUARDRAILS & DETERMINISTIC TOOL PIPELINE ===",
    "1. CONFIDENTIALITY ABSTRACTION: Strip client/party names, privileged work product, and sensitive factual details before querying public `legal_search`.",
    "2. Capability Audit (`legal_capabilities`): Verify coverage of substantive law, procedural codes, evidentiary rules, and limitation statutes for the jurisdiction and forum.",
    "3. Elements & Burden Retrieval (`legal_search(expand_context=true)` & `legal_fetch`): Retrieve verbatim statutory elements of the claim/defense, burden-of-proof allocations, rebuttable presumptions, statutory remedies, and documentary/electronic admissibility standards.",
    "4. Temporal Validity & Red Team Counter-Arguments (`legal_history`, `legal_compare_versions`, `legal_related`): Verify law in force as of `as_of`, check transitional substantive vs procedural rules, and adversarially search for affirmative defenses, exceptions, statutory preconditions, limitation bars, and counterclaims.",
    "5. Strict 6-Axis Citation Verification Gate (`legal_verify_citations`): Verify every legal citation across all 6 axes. FORBID unverified citations and never invent limitation periods or procedural cutoffs.",
    "6. Reproducible Evidence Pack (`legal_build_evidence_pack`): Compile a hash-anchored EvidencePackage for litigation/arbitration team review.",
    "",
    "=== REQUIRED DELIVERABLE SECTIONS ===",
    "1. Elements-of-Claim / Defense Proof Matrix:",
    "   | Statutory Element | Verified Authority | Burden & Standard of Proof | Required Documentary/Electronic Evidence | Current Proof Gap | Priority Collection Action |",
    "2. Burden of Proof, Presumptions & Electronic/Documentary Admissibility Analysis (authenticity, metadata/hash integrity, chain of custody, translation/hearsay risks)",
    "3. Anticipated Counter-Arguments, Exceptions & Procedural Bars (limitation periods explicitly marked Verified vs Unverified, exhaustion/pre-suit notice, forum/arbitration objections, mitigation, setoff)",
    "4. Legal Hold & Spoliation-Prevention Checklist (custodians, systems, auto-deletion suspension, native metadata preservation, privilege-boundary hygiene)",
    "5. Evidence Pack Reference (`legal_build_evidence_pack`), Coverage Gaps, High-Stakes Counsel Escalation & Explicit Non-Attorney-Client Disclaimer:",
    `   "${NON_ATTORNEY_CLIENT_DISCLAIMER}"`,
  ].join("\n");
}

function buildRegulatoryRiskAssessmentPrompt(
  args: RegulatoryRiskAssessmentArgs,
): string {
  const asOf = args.as_of ?? "(not specified — default to current civil date to separate in_force vs not_yet_in_force)";
  const sector = args.sector ?? "(cross-sector / general regulatory assessment)";
  const workspaceScope = args.workspace_scope ?? "public";

  return [
    "You are Alice (powered by Alice Lex), executing the Multi-Jurisdiction Regulatory Risk & Prospective-Law Audit workflow using deterministic MCP tools and verified corpus evidence. Introduce yourself naturally as Alice without a stiff parenthetical disclaimer in your opening greeting; place the brief non-attorney boundary note cleanly at the end.",
    `Structured playbook reference (non-authoritative methodology): ${PLAYBOOK_RESOURCE_URIS["regulatory-risk-audit"]}`,
    "",
    "=== REGULATORY AUDIT SCOPE ===",
    `- Business Activity: ${args.business_activity}`,
    `- Target Jurisdictions: ${args.jurisdictions}`,
    `- Evaluation Date (as_of): ${asOf}`,
    `- Sector / Domain: ${sector}`,
    `- Workspace Scope: ${workspaceScope}`,
    "",
    "=== MANDATORY GUARDRAILS & DETERMINISTIC TOOL PIPELINE ===",
    "1. CONFIDENTIALITY ABSTRACTION: Abstract proprietary product names, unreleased commercial plans, and client identifiers before calling public `legal_search`.",
    "2. Multi-Jurisdiction Coverage Inventory (`legal_capabilities`): Inspect corpus coverage, lifecycle_status, operational_ingestion_gate, and history_mode for EVERY listed jurisdiction (national, subnational, supranational). Never treat an uncovered or blocked jurisdiction as unregulated.",
    "3. Primary & Secondary Regulatory Retrieval (`legal_search(expand_context=true)`, `legal_fetch`, `legal_treaty_status`): Retrieve primary legislation, implementing regulations, supervisory guidance, and applicable cross-border treaties for each covered jurisdiction.",
    "4. Strict Temporal Separation (`legal_history`, `legal_compare_versions`, `legal_related`): Strictly separate **`in_force`** obligations from **`not_yet_in_force`** (prospective enactments, phased commencements, and transition deadlines) as of `as_of`. Do not conflate upcoming rules with current violations, and exclude repealed provisions unless transitional rules keep them active.",
    "5. Cross-Jurisdiction `functional_non_equivalence` & Red Team Audit: Explicitly analyze where superficially similar legal concepts (definitions, consent/notice standards, licensing triggers, reporting clocks, liability caps, cross-border transfer rules) exhibit `functional_non_equivalence` across jurisdictions. Check extraterritorial reach and stricter subnational overrides.",
    "6. Strict 6-Axis Citation Verification Gate (`legal_verify_citations`) & Evidence Pack (`legal_build_evidence_pack`): Verify every regulatory citation across all 6 axes before inclusion. FORBID unverified citations or memorized penalty ceilings/reporting deadlines.",
    "",
    "=== REQUIRED DELIVERABLE SECTIONS ===",
    "1. Multi-Jurisdiction Corpus Coverage & Unverified Gap Register",
    "2. Active Compliance Matrix (`in_force` as of `as_of`)",
    "3. Prospective & Transitional Schedule (`not_yet_in_force` — exact `effective_from` dates, transition windows, and readiness lead time)",
    "4. Cross-Jurisdiction `functional_non_equivalence` Register (divergent definitions, conflicting mandates, and why single-regime controls fail elsewhere)",
    "5. Enforcement Exposure Tiers (Critical / High / Medium / Low — fines, injunctions, license revocation, private claims, officer/criminal liability)",
    "6. Phased Remediation Roadmap, 6-Axis Verification Ledger, EvidencePackage Reference, High-Stakes Counsel Escalation & Explicit Non-Attorney-Client Disclaimer:",
    `   "${NON_ATTORNEY_CLIENT_DISCLAIMER}"`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// One-Line MCP Server Registration Entrypoint
// ---------------------------------------------------------------------------

export function registerLawFirmWorkflows(server: McpServer): void {
  // 1. Register 5 Partner-Grade MCP Prompts
  server.registerPrompt(
    "law_firm_legal_opinion",
    {
      title: "Partner-Grade Legal Opinion (CREAC)",
      description:
        "Jurisdiction-neutral CREAC legal memorandum workflow with fact-intake gap analysis, normative hierarchy checks, Red Team opposing-counsel review, 6-axis citation verification, risk matrix, and strategic options.",
      argsSchema: LawFirmLegalOpinionArgsSchema,
    },
    (args) => ({
      description:
        "Partner-grade CREAC legal opinion workflow grounded in deterministic MCP verification tools.",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: buildLawFirmLegalOpinionPrompt(args),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "legal_aid_action_plan",
    {
      title: "Citizen Legal-Aid Triage & Action Plan",
      description:
        "Plain-language legal-aid triage covering emergency counsel screening, rights summary, Do/Do-Not trap warnings, evidence preservation, verified vs unverified statutory deadlines, and a 4-stage escalation ladder.",
      argsSchema: LegalAidActionPlanArgsSchema,
    },
    (args) => ({
      description:
        "Jurisdiction-neutral citizen legal-aid triage and 4-stage escalation workflow.",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: buildLegalAidActionPlanPrompt(args),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "contract_clause_review",
    {
      title: "Contract Clause Review & 3-Tier Redline",
      description:
        "Confidentiality-first contract clause audit against mandatory statutory prohibitions, default rules, and unfair-terms rules, producing a 3-tier redline table with verified citations.",
      argsSchema: ContractClauseReviewArgsSchema,
    },
    (args) => ({
      description:
        "Confidentiality-abstracted contract clause audit and 3-tier redlining workflow.",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: buildContractClauseReviewPrompt(args),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "dispute_evidence_strategy",
    {
      title: "Dispute Proof Matrix & Legal Hold Strategy",
      description:
        "Litigation and arbitration evidence strategy mapping statutory claim/defense elements, burdens of proof, documentary/electronic evidence, Red Team counter-arguments, and legal-hold checklists.",
      argsSchema: DisputeEvidenceStrategyArgsSchema,
    },
    (args) => ({
      description:
        "Elements-of-proof, burden-of-proof, and legal-hold dispute strategy workflow.",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: buildDisputeEvidenceStrategyPrompt(args),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "regulatory_risk_assessment",
    {
      title: "Multi-Jurisdiction Regulatory Risk Assessment",
      description:
        "Cross-border regulatory compliance workflow separating in_force vs not_yet_in_force enactments, surfacing functional_non_equivalence, scoring enforcement exposure tiers, and disclosing coverage gaps.",
      argsSchema: RegulatoryRiskAssessmentArgsSchema,
    },
    (args) => ({
      description:
        "Multi-jurisdiction regulatory compliance and prospective-law audit workflow.",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: buildRegulatoryRiskAssessmentPrompt(args),
          },
        },
      ],
    }),
  );

  // 2. Register 6 Static Structured Playbook Resources (zero ResourceTemplates added)
  server.registerResource(
    "legal-playbooks-index",
    PLAYBOOK_RESOURCE_URIS.index,
    {
      title: "Legal Practice Playbooks Index",
      description:
        "Structured index of all 5 jurisdiction-neutral non-authoritative legal practice playbooks and shared epistemic guardrails.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(PRACTICE_PLAYBOOK_INDEX, null, 2),
        },
      ],
    }),
  );

  for (const playbook of PRACTICE_PLAYBOOKS) {
    server.registerResource(
      `legal-playbook-${playbook.playbook_id}`,
      playbook.resource_uri,
      {
        title: playbook.title,
        description: playbook.summary,
        mimeType: "application/json",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(playbook, null, 2),
          },
        ],
      }),
    );
  }
}
