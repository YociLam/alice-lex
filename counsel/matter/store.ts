import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  enforceConflictGate,
  enforceHitlApprovalGate,
  enforceWorkspaceBoundary,
  extractCanonicalEntityRoot,
  normalizeEntityKey,
  resolveEffectiveEthicsPolicy,
} from "../ethics/gates.js";
import {
  ConflictCheckRecordSchema,
  DeadlineRecordSchema,
  MatterRecordSchema,
  MissingFactRecordSchema,
  PrivateDocumentRecordSchema,
  RedTeamLedgerEntrySchema,
  type BudgetCaps,
  type ComplexityTier,
  type ConflictCheckRecord,
  type ConflictMatch,
  type ConflictSeverity,
  type DeadlineCategory,
  type DeadlineRecord,
  type EthicsProfileId,
  type ExternalTargetAction,
  type HitlApprovalToken,
  type MatterLifecycleState,
  type MatterRecord,
  type MissingFactRecord,
  type OperatingPersona,
  type PracticeGroupId,
  type PrivacyTier,
  type PrivateDocumentRecord,
  type RedTeamLedgerEntry,
  type RedTeamLens,
  type RedTeamSeverity,
  type RedTeamVerdict,
} from "../schemas/index.js";

// ---------------------------------------------------------------------------
// Constants — Dynamic Team Caps & R4 Default Budgets
// ---------------------------------------------------------------------------

export const RED_TEAM_GENESIS_HASH = "0".repeat(64);

export const TIER_MAX_PRACTICE_GROUPS: Readonly<Record<ComplexityTier, number>> = {
  0: 1,
  1: 1,
  2: 3,
  3: 4,
};

export const DEFAULT_TIER_BUDGET_CAPS: Readonly<Record<ComplexityTier, BudgetCaps>> = {
  0: { max_steps: 20, max_red_team_rounds: 1, max_tool_calls: 25 },
  1: { max_steps: 45, max_red_team_rounds: 2, max_tool_calls: 60 },
  2: { max_steps: 90, max_red_team_rounds: 3, max_tool_calls: 140 },
  3: { max_steps: 150, max_red_team_rounds: 3, max_tool_calls: 240 },
};

// ---------------------------------------------------------------------------
// Canonical Deterministic JSON & SHA-256 Helpers
// ---------------------------------------------------------------------------

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) {
        sorted[key] = canonicalizeValue(child);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeRedTeamRowHash(
  entryWithoutHash: Omit<RedTeamLedgerEntry, "row_hash">,
): string {
  const payload = `${entryWithoutHash.prev_hash}\n${canonicalJson(entryWithoutHash)}`;
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// SHA-256 Hash-Chained Red-Team Adversarial Ledger (with Fatal-Blocker Veto)
// ---------------------------------------------------------------------------

export interface AppendRedTeamFindingInput {
  round: number;
  finding_id?: string;
  position_id: string;
  recorded_at?: string;
  lens: RedTeamLens;
  severity: RedTeamSeverity;
  verdict: RedTeamVerdict;
  attack_summary: string;
  adverse_authority_refs: string[];
  hypothetical_stress_test?: string;
  required_substantive_cure: string;
  supersedes_finding_id?: string;
}

export interface RedTeamChainVerification {
  valid: boolean;
  count: number;
  head_hash: string;
  broken_at_index?: number;
  reason?: string;
}

export interface RedTeamLedgerVerdict {
  status: "quiescent_pass" | "needs_substantive_fix" | "blocked_fatal";
  can_proceed: boolean;
  active_findings: number;
  survives_count: number;
  needs_fix_ids: string[];
  struck_ids: string[];
  fatal_blocker_ids: string[];
}

export class RedTeamLedger {
  readonly matter_id: string;
  private readonly entries: RedTeamLedgerEntry[] = [];
  private readonly ledgerFilePath?: string;

  constructor(
    matterId: string,
    options?: { ledgerFilePath?: string; initialEntries?: RedTeamLedgerEntry[] },
  ) {
    this.matter_id = matterId;
    this.ledgerFilePath = options?.ledgerFilePath;

    if (options?.initialEntries) {
      for (const e of options.initialEntries) {
        this.entries.push(RedTeamLedgerEntrySchema.parse(e));
      }
    } else if (this.ledgerFilePath && fs.existsSync(this.ledgerFilePath)) {
      const content = fs.readFileSync(this.ledgerFilePath, "utf8").trim();
      if (content.length > 0) {
        for (const line of content.split("\n")) {
          if (line.trim().length > 0) {
            this.entries.push(
              RedTeamLedgerEntrySchema.parse(JSON.parse(line) as unknown),
            );
          }
        }
      }
    }
  }

  getEntries(): readonly RedTeamLedgerEntry[] {
    return this.entries.map((e) => ({
      ...e,
      adverse_authority_refs: [...e.adverse_authority_refs],
    }));
  }

  getHeadHash(): string {
    const last = this.entries[this.entries.length - 1];
    return last ? last.row_hash : RED_TEAM_GENESIS_HASH;
  }

  appendFinding(input: AppendRedTeamFindingInput): RedTeamLedgerEntry {
    const sequence = this.entries.length;
    const prevHash = this.getHeadHash();
    const findingId =
      input.finding_id ??
      `rt_${this.matter_id}_r${input.round}_${String(sequence + 1).padStart(4, "0")}`;

    const base: Omit<RedTeamLedgerEntry, "row_hash"> = {
      sequence,
      round: input.round,
      finding_id: findingId,
      matter_id: this.matter_id,
      position_id: input.position_id,
      recorded_at: input.recorded_at ?? new Date().toISOString(),
      lens: input.lens,
      severity: input.severity,
      verdict: input.verdict,
      attack_summary: input.attack_summary,
      adverse_authority_refs: [...input.adverse_authority_refs],
      ...(input.hypothetical_stress_test
        ? { hypothetical_stress_test: input.hypothetical_stress_test }
        : {}),
      required_substantive_cure: input.required_substantive_cure,
      ...(input.supersedes_finding_id
        ? { supersedes_finding_id: input.supersedes_finding_id }
        : {}),
      prev_hash: prevHash,
    };

    const row_hash = computeRedTeamRowHash(base);
    const entry = RedTeamLedgerEntrySchema.parse({ ...base, row_hash });
    this.entries.push(entry);

    if (this.ledgerFilePath) {
      fs.mkdirSync(path.dirname(this.ledgerFilePath), { recursive: true });
      fs.appendFileSync(this.ledgerFilePath, `${JSON.stringify(entry)}\n`, "utf8");
    }

    return entry;
  }

  verifyChain(
    overrideEntries?: readonly RedTeamLedgerEntry[],
  ): RedTeamChainVerification {
    const list = overrideEntries ?? this.entries;
    let expectedPrev = RED_TEAM_GENESIS_HASH;

    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      const parsed = RedTeamLedgerEntrySchema.safeParse(entry);
      if (!parsed.success) {
        return {
          valid: false,
          count: list.length,
          head_hash: expectedPrev,
          broken_at_index: i,
          reason: `Schema validation failed at index ${i}: ${parsed.error.message}`,
        };
      }
      if (entry.sequence !== i) {
        return {
          valid: false,
          count: list.length,
          head_hash: expectedPrev,
          broken_at_index: i,
          reason: `Sequence mismatch at index ${i}: expected ${i}, got ${entry.sequence}`,
        };
      }
      if (entry.prev_hash !== expectedPrev) {
        return {
          valid: false,
          count: list.length,
          head_hash: expectedPrev,
          broken_at_index: i,
          reason: `prev_hash mismatch at index ${i}: expected ${expectedPrev}, got ${entry.prev_hash}`,
        };
      }

      const { row_hash, ...withoutHash } = entry;
      const recomputed = computeRedTeamRowHash(withoutHash);
      if (recomputed !== row_hash) {
        return {
          valid: false,
          count: list.length,
          head_hash: expectedPrev,
          broken_at_index: i,
          reason: `row_hash tamper detected at index ${i}: expected ${recomputed}, got ${row_hash}`,
        };
      }
      expectedPrev = row_hash;
    }

    return {
      valid: true,
      count: list.length,
      head_hash: expectedPrev,
    };
  }

  /**
   * Fatal-Blocker Veto (explicitly rejects "majority survives" legal validity voting):
   * ANY single unresolved fatal_blocker or struck finding blocks progression automatically,
   * regardless of how many other positions survive.
   */
  evaluateVerdict(): RedTeamLedgerVerdict {
    const supersededIds = new Set<string>();
    for (const entry of this.entries) {
      if (entry.supersedes_finding_id) {
        supersededIds.add(entry.supersedes_finding_id);
      }
    }

    const active = this.entries.filter(
      (e) => !supersededIds.has(e.finding_id),
    );

    const needsFixIds: string[] = [];
    const struckIds: string[] = [];
    const fatalBlockerIds: string[] = [];
    let survivesCount = 0;

    for (const entry of active) {
      if (entry.severity === "fatal_blocker" && entry.verdict !== "survives") {
        fatalBlockerIds.push(entry.finding_id);
      }
      if (entry.verdict === "struck") {
        struckIds.push(entry.finding_id);
      } else if (entry.verdict === "needs_fix") {
        needsFixIds.push(entry.finding_id);
      } else {
        survivesCount += 1;
      }
    }

    if (fatalBlockerIds.length > 0 || struckIds.length > 0) {
      return {
        status: "blocked_fatal",
        can_proceed: false,
        active_findings: active.length,
        survives_count: survivesCount,
        needs_fix_ids: needsFixIds,
        struck_ids: struckIds,
        fatal_blocker_ids: fatalBlockerIds,
      };
    }

    if (needsFixIds.length > 0) {
      return {
        status: "needs_substantive_fix",
        can_proceed: false,
        active_findings: active.length,
        survives_count: survivesCount,
        needs_fix_ids: needsFixIds,
        struck_ids: struckIds,
        fatal_blocker_ids: fatalBlockerIds,
      };
    }

    return {
      status: "quiescent_pass",
      can_proceed: true,
      active_findings: active.length,
      survives_count: survivesCount,
      needs_fix_ids: needsFixIds,
      struck_ids: struckIds,
      fatal_blocker_ids: fatalBlockerIds,
    };
  }
}

// ---------------------------------------------------------------------------
// Statutory Deadline Helpers (Deterministic UTC Calendar Arithmetic)
// ---------------------------------------------------------------------------

export function computeStatutoryDueDate(
  triggerDateIso: string,
  duration: { years?: number; months?: number; days?: number },
): string {
  const parts = triggerDateIso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid triggerDateIso "${triggerDateIso}", expected YYYY-MM-DD`);
  }
  const [y, m, d] = parts as [number, number, number];
  const targetYear = y + (duration.years ?? 0);
  const targetMonthIndex = m - 1 + (duration.months ?? 0);
  const base = new Date(Date.UTC(targetYear, targetMonthIndex, 1));
  // Clamp day-of-month to end of target month (e.g., Jan 31 + 1 month -> Feb 28/29)
  const lastDayOfTargetMonth = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  const finalDate = new Date(
    Date.UTC(
      base.getUTCFullYear(),
      base.getUTCMonth(),
      clampedDay + (duration.days ?? 0),
    ),
  );
  const yyyy = String(finalDate.getUTCFullYear()).padStart(4, "0");
  const mm = String(finalDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(finalDate.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function daysBetweenIsoDates(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    throw new Error(`Invalid ISO dates: "${fromIso}" / "${toIso}"`);
  }
  return Math.round((toMs - fromMs) / 86_400_000);
}

// ---------------------------------------------------------------------------
// 1:1 private:matter-<id> Matter Store, Conflict Matcher & Deadline Register
// ---------------------------------------------------------------------------

export interface CreateMatterInput {
  matter_id: string;
  title: string;
  persona: OperatingPersona;
  complexity_tier: ComplexityTier;
  jurisdictions: string[];
  active_ethics_profiles: EthicsProfileId[];
  selected_practice_groups: PracticeGroupId[];
  privileged: boolean;
  privacy_tier_floor?: PrivacyTier;
  contains_pipl_important_data?: boolean;
  contains_gdpr_special_category?: boolean;
  contains_state_secrets?: boolean;
  client_entities: string[];
  adverse_entities?: string[];
  related_parties?: string[];
  budget_caps?: Partial<BudgetCaps>;
  created_at?: string;
}

export interface RunConflictCheckInput {
  matter_id: string;
  check_id?: string;
  checked_at?: string;
  own_interest_entities?: readonly string[];
  additional_client_entities?: readonly string[];
  additional_adverse_entities?: readonly string[];
  additional_related_parties?: readonly string[];
}

export interface RegisterDeadlineInput {
  deadline_id?: string;
  title: string;
  category: DeadlineCategory;
  jurisdiction: string;
  governing_authority_ref?: string;
  trigger_event_date: string;
  due_date: string;
  confidence: "verified_statutory" | "estimated_needs_counsel_confirmation";
  malpractice_critical: boolean;
  owner: string;
  notes?: string;
}

export interface AddMissingFactInput {
  fact_id?: string;
  question: string;
  impact_level: "dispositive" | "material" | "contextual";
  affected_elements: string[];
  requested_from: string;
  working_assumption?: string;
  created_at?: string;
}

export interface RegisterPrivateDocumentInput {
  title: string;
  doc_type: PrivateDocumentRecord["doc_type"];
  content: string | Uint8Array;
  evidence_ref?: string;
  ingested_at?: string;
}

export interface TransitionStateOptions {
  as_of_date?: string;
  hitl_target_action?: ExternalTargetAction;
  hitl_artifact?: string | Uint8Array;
  hitl_token?: HitlApprovalToken;
  r5_halt_reason?: string;
}

export class MatterStore {
  private readonly matters = new Map<string, MatterRecord>();
  private readonly ledgers = new Map<string, RedTeamLedger>();
  private readonly privateDocPayloads = new Map<string, Buffer>();
  private readonly affiliateGroups: Array<Set<string>> = [];
  private readonly storageDir?: string;

  constructor(options?: { storageDir?: string }) {
    this.storageDir = options?.storageDir;
  }

  /**
   * Register a corporate group of affiliated entities (parent, subsidiaries, sister companies)
   * so conflict screening flags affiliate overlaps deterministically.
   */
  registerAffiliateGroup(entities: readonly string[]): void {
    const roots = new Set(
      entities
        .map((e) => extractCanonicalEntityRoot(e))
        .filter((r) => r.length > 0),
    );
    if (roots.size < 2) return;
    this.affiliateGroups.push(roots);
  }

  private areEntitiesDirectMatch(a: string, b: string): boolean {
    const normA = normalizeEntityKey(a);
    const normB = normalizeEntityKey(b);
    if (!normA || !normB) return false;
    if (normA === normB) return true;
    const rootA = extractCanonicalEntityRoot(a);
    const rootB = extractCanonicalEntityRoot(b);
    return rootA.length >= 2 && rootA === rootB;
  }

  private areEntitiesAffiliated(a: string, b: string): boolean {
    const rootA = extractCanonicalEntityRoot(a);
    const rootB = extractCanonicalEntityRoot(b);
    if (!rootA || !rootB || rootA === rootB) return false;
    for (const group of this.affiliateGroups) {
      if (group.has(rootA) && group.has(rootB)) {
        return true;
      }
    }
    return false;
  }

  private persistMatter(matter: MatterRecord): void {
    if (!this.storageDir) return;
    const dir = path.join(this.storageDir, matter.matter_id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "matter.json"),
      `${JSON.stringify(matter, null, 2)}\n`,
      "utf8",
    );
  }

  createMatter(input: CreateMatterInput): MatterRecord {
    if (this.matters.has(input.matter_id)) {
      throw new Error(
        `Matter "${input.matter_id}" already exists; 1:1 workspace_scope binding prohibits duplicate matter_id.`,
      );
    }

    const uniqueGroups = [...new Set(input.selected_practice_groups)];
    const maxGroups = TIER_MAX_PRACTICE_GROUPS[input.complexity_tier];
    if (uniqueGroups.length > maxGroups) {
      throw new Error(
        `Anti-swarm-bloat invariant violated: Complexity Tier ${input.complexity_tier} allows at most ${maxGroups} practice group(s), received ${uniqueGroups.length} ([${uniqueGroups.join(", ")}]). NEVER spawn all 10 groups blindly.`,
      );
    }

    const policy = resolveEffectiveEthicsPolicy(input.active_ethics_profiles, {
      persona: input.persona,
    });

    let derivedFloor: PrivacyTier = input.privileged
      ? policy.privileged_matter_max_privacy_tier
      : 3;
    if (
      input.contains_pipl_important_data ||
      input.contains_gdpr_special_category
    ) {
      derivedFloor = Math.min(
        derivedFloor,
        policy.special_protected_data_max_privacy_tier,
      ) as PrivacyTier;
    }
    if (input.contains_state_secrets) {
      derivedFloor = 1;
    }
    if (input.privacy_tier_floor !== undefined) {
      derivedFloor = Math.min(
        derivedFloor,
        input.privacy_tier_floor,
      ) as PrivacyTier;
    }

    const defaults = DEFAULT_TIER_BUDGET_CAPS[input.complexity_tier];
    const now = input.created_at ?? new Date().toISOString();

    const record = MatterRecordSchema.parse({
      matter_id: input.matter_id,
      workspace_scope: `private:matter-${input.matter_id}`,
      title: input.title,
      persona: input.persona,
      complexity_tier: input.complexity_tier,
      state: "intake_pending",
      jurisdictions: input.jurisdictions,
      active_ethics_profiles: [...new Set(input.active_ethics_profiles)],
      selected_practice_groups: uniqueGroups,
      privacy_tier_floor: derivedFloor,
      privileged: input.privileged,
      contains_pipl_important_data: input.contains_pipl_important_data ?? false,
      contains_gdpr_special_category:
        input.contains_gdpr_special_category ?? false,
      contains_state_secrets: input.contains_state_secrets ?? false,
      client_entities: input.client_entities,
      adverse_entities: input.adverse_entities ?? [],
      related_parties: input.related_parties ?? [],
      deadlines: [],
      missing_facts: [],
      private_documents: [],
      red_team_rounds: 0,
      budget_caps: {
        max_steps: input.budget_caps?.max_steps ?? defaults.max_steps,
        max_red_team_rounds:
          input.budget_caps?.max_red_team_rounds ??
          defaults.max_red_team_rounds,
        max_tool_calls:
          input.budget_caps?.max_tool_calls ?? defaults.max_tool_calls,
      },
      created_at: now,
      updated_at: now,
    });

    this.matters.set(record.matter_id, record);
    this.persistMatter(record);
    return record;
  }

  getMatter(matterId: string): MatterRecord {
    const matter = this.matters.get(matterId);
    if (!matter) {
      throw new Error(`Matter "${matterId}" not found.`);
    }
    return matter;
  }

  listMatters(): MatterRecord[] {
    return [...this.matters.values()];
  }

  getRedTeamLedger(matterId: string): RedTeamLedger {
    this.getMatter(matterId);
    let ledger = this.ledgers.get(matterId);
    if (!ledger) {
      const ledgerFilePath = this.storageDir
        ? path.join(this.storageDir, matterId, "red-team-ledger.jsonl")
        : undefined;
      ledger = new RedTeamLedger(matterId, { ledgerFilePath });
      this.ledgers.set(matterId, ledger);
    }
    return ledger;
  }

  runConflictCheck(input: RunConflictCheckInput): ConflictCheckRecord {
    const matter = this.getMatter(input.matter_id);
    const policy = resolveEffectiveEthicsPolicy(matter.active_ethics_profiles, {
      persona: matter.persona,
    });

    const clientEntities = [
      ...new Set([
        ...matter.client_entities,
        ...(input.additional_client_entities ?? []),
      ]),
    ];
    const adverseEntities = [
      ...new Set([
        ...matter.adverse_entities,
        ...(input.additional_adverse_entities ?? []),
      ]),
    ];
    const relatedParties = [
      ...new Set([
        ...matter.related_parties,
        ...(input.additional_related_parties ?? []),
      ]),
    ];

    matter.client_entities = clientEntities;
    matter.adverse_entities = adverseEntities;
    matter.related_parties = relatedParties;

    const matches: ConflictMatch[] = [];
    const primaryRuleRef = policy.profiles
      .flatMap((p) => p.conflict_rules.rule_references)
      .slice(0, 2)
      .join("; ");

    // 1. Same-matter dual representation check (client also listed as adverse!)
    for (const c of clientEntities) {
      for (const adv of adverseEntities) {
        if (this.areEntitiesDirectMatch(c, adv)) {
          matches.push({
            existing_matter_id: matter.matter_id,
            matched_entity: c,
            incoming_entity: adv,
            relationship: "adverse_party",
            severity: "disqualifying",
            rule_reference: primaryRuleRef,
            notes:
              "Same-matter dual representation: entity appears as both client and adverse party.",
          });
        }
      }
    }

    // 2. Own-interest conflict check (e.g., firm/lawyer personal stake -> disqualifying under UK SRA 6.1 / PRC Art 39 / EU CCBE 3.2)
    for (const ownEntity of input.own_interest_entities ?? []) {
      for (const incoming of [
        ...clientEntities,
        ...adverseEntities,
        ...relatedParties,
      ]) {
        if (
          this.areEntitiesDirectMatch(ownEntity, incoming) ||
          this.areEntitiesAffiliated(ownEntity, incoming)
        ) {
          matches.push({
            existing_matter_id: "firm_own_interest_register",
            matched_entity: ownEntity,
            incoming_entity: incoming,
            relationship: "own_interest",
            severity: policy.conflict_rules.own_interest_conflict,
            rule_reference: primaryRuleRef,
            notes: "Firm or supervising counsel own-interest overlap detected.",
          });
        }
      }
    }

    // 3. Cross-matter conflict check against existing active & archived matters
    for (const other of this.matters.values()) {
      if (other.matter_id === matter.matter_id) continue;
      const isFormer = other.state === "closed_archived";

      // Incoming adverse vs. existing client
      for (const existingClient of other.client_entities) {
        for (const incomingAdverse of adverseEntities) {
          if (this.areEntitiesDirectMatch(existingClient, incomingAdverse)) {
            matches.push({
              existing_matter_id: other.matter_id,
              matched_entity: existingClient,
              incoming_entity: incomingAdverse,
              relationship: isFormer ? "former_client" : "current_client",
              severity: isFormer
                ? policy.conflict_rules.former_client_substantially_related
                : policy.conflict_rules.current_client_direct_adversity,
              rule_reference: primaryRuleRef,
              notes: isFormer
                ? "Incoming adverse party matches former client."
                : "Incoming adverse party is directly adverse to an active current client.",
            });
          } else if (
            this.areEntitiesAffiliated(existingClient, incomingAdverse)
          ) {
            matches.push({
              existing_matter_id: other.matter_id,
              matched_entity: existingClient,
              incoming_entity: incomingAdverse,
              relationship: "affiliated_entity",
              severity: policy.conflict_rules.affiliated_entity_default,
              rule_reference: primaryRuleRef,
              notes:
                "Incoming adverse party is affiliated with an existing client corporate group.",
            });
          }
        }
      }

      // Incoming client vs. existing adverse party on an active matter (dual-side adversity)
      if (!isFormer) {
        for (const existingAdverse of other.adverse_entities) {
          for (const incomingClient of clientEntities) {
            if (this.areEntitiesDirectMatch(existingAdverse, incomingClient)) {
              matches.push({
                existing_matter_id: other.matter_id,
                matched_entity: existingAdverse,
                incoming_entity: incomingClient,
                relationship: "adverse_party",
                severity: policy.conflict_rules.current_client_direct_adversity,
                rule_reference: primaryRuleRef,
                notes:
                  "Incoming client is currently an adverse party against an active client in another matter.",
              });
            } else if (
              this.areEntitiesAffiliated(existingAdverse, incomingClient)
            ) {
              matches.push({
                existing_matter_id: other.matter_id,
                matched_entity: existingAdverse,
                incoming_entity: incomingClient,
                relationship: "affiliated_entity",
                severity: policy.conflict_rules.affiliated_entity_default,
                rule_reference: primaryRuleRef,
                notes:
                  "Incoming client is affiliated with an adverse party in an active matter.",
              });
            }
          }
        }
      }
    }

    let status: ConflictCheckRecord["status"] = "cleared";
    if (matches.some((m) => m.severity === "disqualifying")) {
      status = "blocked";
    } else if (matches.some((m) => m.severity === "waivable_with_consent")) {
      status = "waiver_required";
    }

    const [primaryProfile, ...additionalProfiles] = matter.active_ethics_profiles;
    const record = ConflictCheckRecordSchema.parse({
      check_id:
        input.check_id ?? `chk_${crypto.randomBytes(8).toString("hex")}`,
      matter_id: matter.matter_id,
      checked_at: input.checked_at ?? new Date().toISOString(),
      client_entities: clientEntities,
      adverse_entities: adverseEntities,
      related_parties: relatedParties,
      matched_existing_matters: matches,
      status,
      ethics_profile_applied: primaryProfile!,
      ...(additionalProfiles.length > 0
        ? { additional_ethics_profiles_applied: additionalProfiles }
        : {}),
    });

    matter.conflict_check = record;
    if (status === "blocked") {
      matter.state = "conflict_blocked";
    }
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return record;
  }

  recordConflictWaiver(
    matterId: string,
    attestation: {
      reviewer_id: string;
      waiver_ref: string;
      attested_at?: string;
      notes?: string;
    },
  ): ConflictCheckRecord {
    const matter = this.getMatter(matterId);
    if (!matter.conflict_check) {
      throw new Error(`Matter "${matterId}" has no ConflictCheckRecord.`);
    }
    if (matter.conflict_check.status === "blocked") {
      throw new Error(
        `Matter "${matterId}" has a non-waivable disqualifying conflict; waiver cannot override status="blocked".`,
      );
    }
    matter.conflict_check.reviewer_attestation = {
      reviewer_id: attestation.reviewer_id,
      attested_at: attestation.attested_at ?? new Date().toISOString(),
      waiver_ref: attestation.waiver_ref,
      ...(attestation.notes ? { notes: attestation.notes } : {}),
    };
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return matter.conflict_check;
  }

  registerDeadline(
    matterId: string,
    input: RegisterDeadlineInput,
  ): DeadlineRecord {
    const matter = this.getMatter(matterId);
    const entry = DeadlineRecordSchema.parse({
      deadline_id:
        input.deadline_id ?? `dl_${crypto.randomBytes(8).toString("hex")}`,
      matter_id: matterId,
      title: input.title,
      category: input.category,
      jurisdiction: input.jurisdiction,
      ...(input.governing_authority_ref
        ? { governing_authority_ref: input.governing_authority_ref }
        : {}),
      trigger_event_date: input.trigger_event_date,
      due_date: input.due_date,
      confidence: input.confidence,
      malpractice_critical: input.malpractice_critical,
      owner: input.owner,
      status: "open",
      ...(input.notes ? { notes: input.notes } : {}),
    });

    matter.deadlines.push(entry);
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return entry;
  }

  getUrgentDeadlines(
    matterId: string,
    asOfDateIso: string,
    thresholdDays = 30,
  ): Array<{
    deadline: DeadlineRecord;
    days_remaining: number;
    overdue: boolean;
  }> {
    const matter = this.getMatter(matterId);
    return matter.deadlines
      .filter((d) => d.status === "open")
      .map((deadline) => {
        const days_remaining = daysBetweenIsoDates(
          asOfDateIso,
          deadline.due_date,
        );
        return {
          deadline,
          days_remaining,
          overdue: days_remaining < 0,
        };
      })
      .filter((item) => item.days_remaining <= thresholdDays)
      .sort((a, b) => a.days_remaining - b.days_remaining);
  }

  addMissingFact(
    matterId: string,
    input: AddMissingFactInput,
  ): MissingFactRecord {
    const matter = this.getMatter(matterId);
    const fact = MissingFactRecordSchema.parse({
      fact_id: input.fact_id ?? `mf_${crypto.randomBytes(8).toString("hex")}`,
      matter_id: matterId,
      question: input.question,
      impact_level: input.impact_level,
      affected_elements: input.affected_elements,
      requested_from: input.requested_from,
      status: input.working_assumption
        ? "assumed_pending_confirmation"
        : "open",
      ...(input.working_assumption
        ? { working_assumption: input.working_assumption }
        : {}),
      created_at: input.created_at ?? new Date().toISOString(),
    });
    matter.missing_facts.push(fact);
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return fact;
  }

  resolveMissingFact(
    matterId: string,
    factId: string,
    resolution: {
      resolved_value: string;
      resolved_evidence_ref?: string;
      resolved_at?: string;
    },
  ): MissingFactRecord {
    const matter = this.getMatter(matterId);
    const fact = matter.missing_facts.find((f) => f.fact_id === factId);
    if (!fact) {
      throw new Error(
        `MissingFact "${factId}" not found in matter "${matterId}".`,
      );
    }
    fact.status = "resolved";
    fact.resolved_value = resolution.resolved_value;
    if (resolution.resolved_evidence_ref) {
      fact.resolved_evidence_ref = resolution.resolved_evidence_ref;
    }
    fact.resolved_at = resolution.resolved_at ?? new Date().toISOString();
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return fact;
  }

  registerPrivateDocument(
    matterId: string,
    requestedScope: string,
    input: RegisterPrivateDocumentInput,
  ): PrivateDocumentRecord {
    const matter = this.getMatter(matterId);
    const boundary = enforceWorkspaceBoundary({
      matter_id: matterId,
      requested_scope: requestedScope,
      operation: "private_matter_access",
      outbound_network_requested: false,
    });
    if (!boundary.passed) {
      throw new Error(
        boundary.violations[0]?.message ?? "G2 workspace boundary violation",
      );
    }

    const bytes =
      typeof input.content === "string"
        ? Buffer.from(input.content, "utf8")
        : Buffer.from(input.content);
    const evidenceRef =
      input.evidence_ref ?? `ev_${crypto.randomBytes(24).toString("hex")}`;
    const contentSha256 = crypto
      .createHash("sha256")
      .update(bytes)
      .digest("hex");

    const record = PrivateDocumentRecordSchema.parse({
      evidence_ref: evidenceRef,
      matter_id: matterId,
      workspace_scope: matter.workspace_scope,
      title: input.title,
      doc_type: input.doc_type,
      content_sha256: contentSha256,
      ingested_at: input.ingested_at ?? new Date().toISOString(),
    });

    matter.private_documents.push(record);
    this.privateDocPayloads.set(`${matter.workspace_scope}::${evidenceRef}`, bytes);
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return record;
  }

  readPrivateDocument(
    matterId: string,
    requestedScope: string,
    evidenceRef: string,
  ): { record: PrivateDocumentRecord; content: Buffer } {
    const matter = this.getMatter(matterId);
    const boundary = enforceWorkspaceBoundary({
      matter_id: matterId,
      requested_scope: requestedScope,
      operation: "private_matter_access",
      outbound_network_requested: false,
    });
    if (!boundary.passed) {
      throw new Error(
        boundary.violations[0]?.message ?? "G2 workspace boundary violation",
      );
    }
    const record = matter.private_documents.find(
      (d) => d.evidence_ref === evidenceRef,
    );
    const payload = this.privateDocPayloads.get(
      `${matter.workspace_scope}::${evidenceRef}`,
    );
    if (!record || !payload) {
      throw new Error(
        `Private document "${evidenceRef}" not found in isolated scope "${matter.workspace_scope}".`,
      );
    }
    return { record, content: Buffer.from(payload) };
  }

  transitionState(
    matterId: string,
    nextState: MatterLifecycleState,
    options?: TransitionStateOptions,
  ): MatterRecord {
    const matter = this.getMatter(matterId);

    // R5 External Halt / Conflict Discovery can always move to conflict_blocked or active_research
    if (nextState === "conflict_blocked") {
      matter.state = "conflict_blocked";
      matter.updated_at = new Date().toISOString();
      this.persistMatter(matter);
      return matter;
    }

    // G1 Conflict Gate enforced before leaving intake_pending / conflict_blocked into substantive work
    if (
      nextState === "active_research" ||
      nextState === "active_drafting" ||
      nextState === "red_team_review" ||
      nextState === "ethics_qa_gate"
    ) {
      const g1 = enforceConflictGate({
        matter_id: matter.matter_id,
        conflict_check: matter.conflict_check,
        active_ethics_profiles: matter.active_ethics_profiles,
        current_entities: {
          client_entities: matter.client_entities,
          adverse_entities: matter.adverse_entities,
          related_parties: matter.related_parties,
        },
      });
      if (!g1.passed) {
        throw new Error(
          `G1 Conflict Gate blocked transition to "${nextState}": ${g1.violations.map((v) => v.message).join(" | ")}`,
        );
      }
    }

    // Three-Disasters Imminent SoL Guard (<14 days without owner blocks leaving intake)
    if (
      matter.state === "intake_pending" &&
      (nextState === "active_research" || nextState === "active_drafting")
    ) {
      const todayIso =
        options?.as_of_date ?? new Date().toISOString().slice(0, 10);
      const urgent = this.getUrgentDeadlines(matter.matter_id, todayIso, 14);
      const unownedCritical = urgent.filter(
        (u) =>
          u.deadline.malpractice_critical &&
          u.deadline.owner.trim().length === 0,
      );
      if (unownedCritical.length > 0) {
        throw new Error(
          `Intake Three-Disasters block: ${unownedCritical.length} imminent malpractice-critical deadline(s) within 14 days lack an assigned owner.`,
        );
      }
    }

    // R4 Red-Team Round Cap
    if (nextState === "red_team_review") {
      if (matter.red_team_rounds >= matter.budget_caps.max_red_team_rounds) {
        throw new Error(
          `R4 budget_cap_reached: matter "${matter.matter_id}" reached max_red_team_rounds (${matter.budget_caps.max_red_team_rounds}). Escalate remaining fatal risks to supervising counsel.`,
        );
      }
      matter.red_team_rounds += 1;
    }

    // Red-Team Fatal-Blocker Veto before advancing to Ethics & QA
    if (
      matter.state === "red_team_review" &&
      nextState === "ethics_qa_gate"
    ) {
      const ledger = this.getRedTeamLedger(matter.matter_id);
      const chain = ledger.verifyChain();
      if (!chain.valid) {
        throw new Error(
          `Red-Team ledger hash-chain integrity failure: ${chain.reason ?? "tampered ledger"}`,
        );
      }
      const verdict = ledger.evaluateVerdict();
      if (!verdict.can_proceed) {
        throw new Error(
          `Red-Team fatal/needs-fix gate blocked transition to ethics_qa_gate (status="${verdict.status}", fatal=${verdict.fatal_blocker_ids.length}, struck=${verdict.struck_ids.length}, needs_fix=${verdict.needs_fix_ids.length}).`,
        );
      }
    }

    // G4 HITL Approval Gate before approved_for_delivery
    if (nextState === "approved_for_delivery") {
      if (!options?.hitl_target_action || options.hitl_artifact === undefined) {
        throw new Error(
          "G4 HITL Gate requires hitl_target_action, hitl_artifact, and signed HitlApprovalToken to enter approved_for_delivery.",
        );
      }
      const g4 = enforceHitlApprovalGate({
        matter_id: matter.matter_id,
        target_action: options.hitl_target_action,
        artifact: options.hitl_artifact,
        token: options.hitl_token,
      });
      if (!g4.passed) {
        throw new Error(
          `G4 HITL Gate blocked approved_for_delivery: ${g4.violations.map((v) => v.message).join(" | ")}`,
        );
      }
      matter.approval_gate = {
        required: true,
        target_action: options.hitl_target_action,
        token: options.hitl_token,
      };
    }

    matter.state = nextState;
    matter.updated_at = new Date().toISOString();
    this.persistMatter(matter);
    return matter;
  }
}
