---
name: conflict-check
tier: L1
version: 1.0.0
owner_role: matter_manager
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: []
cli_fallback_commands: ["global-legal status --json"]
hitl_gate_required: true
reads_practice_profile: true
description: "Run deterministic pre-engagement and mid-matter conflict-of-interest screening across current clients, former clients, adverse parties, and corporate affiliates under separated US/CN/UK/EU ethics profiles, enforcing Guardrail G1 and mandatory written waiver attestation gates."
---

# L1 Conflict-of-Interest Check & Waiver Gate (Guardrail G1)

## 1. Operational Purpose
Prevent disqualifying representation, dual-agency violations, confidential-information contamination, and regulatory malpractice by running a mandatory, Fail-Closed conflict screen **before** any matter transitions from `intake_pending` to `active_research` or `active_drafting`, and **immediately re-running** whenever a new entity, subsidiary, UBO, guarantor, or opposing counsel surfaces mid-matter.

## 2. Hard Governance Invariants (Guardrail G1 & G2)
1. **Fail-Closed State Transition:** A matter CANNOT leave `intake_pending` unless a valid `ConflictCheckRecord` exists with:
   - `status: "cleared"`, **OR**
   - `status: "waiver_required"` accompanied by a verified human `reviewer_attestation` containing `reviewer_id`, `attested_at`, and non-empty written `waiver_ref`.
2. **Strict Zero External Egress:** Conflict registries contain confidential client lists, unannounced M&A targets, and adverse counterparties. **NEVER send entity lists to Project A `"public"` search or external web APIs.** Screen strictly against the local private matter registry (`counsel/matter/store.ts` or operator-authorized private conflict database) at `minimum_privacy_tier <= 2`.
3. **Strictest-Rule Cross-Border Stacking:** Load the exact `EthicsProfile` matching every governing jurisdiction in `PracticeProfile` + the matter. Where multiple jurisdictions apply, apply the **strictest disqualifying bar** (never default to US ABA rules for CN/UK/EU matters).

## 3. Four-Step Conflict Screening Protocol

### Step 1 — Entity Normalization & Corporate-Tree Expansion
Normalize all names from `IntakePacket` or new matter disclosures into three explicit buckets:
1. `client_entities`: Engaging client, legal name variants, DBAs, prior names, individual principals/directors.
2. `adverse_entities`: Directly opposing parties, counterparties, complainants, regulators (where relevant), opposing law firms.
3. `related_parties`: Parent companies, wholly/majority-owned subsidiaries, joint ventures, ultimate beneficial owners (UBOs), guarantors, co-defendants, key material witnesses, insurers.

Apply deterministic normalization (case folding, corporate suffix stripping such as `LLC`, `Inc.`, `GmbH`, `Ltd.`, `股份有限公司`, `有限公司`, whitespace/punctuation cleanup, bilingual transliteration aliases where recorded in the registry) so `Acme BioLabs, LLC` matches `ACME BIOLABS INC` or `艾克米生物科技有限公司`.

### Step 2 — Local Registry Matching Across Four Relationship Classes
Compare normalized names against every open and closed matter in the local private matter store, classifying every match into one of four relationship types:
1. `current_client`: Entity is an active client on another open matter.
2. `former_client`: Entity was represented on a closed matter (check substantial relationship + confidential information possession).
3. `adverse_party`: Entity is currently adverse to an existing client (or was previously adverse in a related dispute).
4. `affiliated_entity`: Entity belongs to the same corporate group or shares controlling principals/guarantors with a current or former client/adverse party.

### Step 3 — Jurisdiction-Specific Ethics Severity Classification
Evaluate every hit strictly under the active jurisdiction ethics profile(s) (see `references/reference-guide.md`):
- **`us_aba`:**
  - `Model Rule 1.7(a)` (Direct adversity to a current client or material limitation): `disqualifying` unless legally waivable under `1.7(b)` (reasonable belief in competent diligent representation, not prohibited by law, NOT asserting a claim by one client against another in the same litigation/tribunal, and informed written consent from each affected client).
  - `Model Rule 1.9` (Former client in the same or substantially related matter where interests are materially adverse, or use of former client's confidential info): `waivable_with_consent` (informed written consent required) or `disqualifying` if consent refused/impermissible.
- **`cn_prc_lawyer_law`:**
  - `PRC Law on Lawyers Art. 39` & All China Lawyers Association `Rules of Practice Conduct Arts. 50–54`: **Absolute prohibition** on representing both sides of the same litigation/arbitration or handling matters with direct conflict of interest involving the lawyer or close relatives (`disqualifying` — non-waivable). Adverse representation against a current/former client in related matters requires strict statutory/association conflict review and written consent only where permitted.
- **`uk_sra`:**
  - `SRA Code Para 6.1` (**Own-interest conflict**): **Absolute bar** — NEVER waivable (`disqualifying`).
  - `SRA Code Para 6.2` (Client-to-client conflict or significant risk thereof): `disqualifying` unless narrow `substantially common interest` or `competing for the same objective` exceptions strictly apply WITH informed written consent, effective information barriers, and reasonableness check.
- **`eu_ccbe_gdpr`:**
  - `CCBE Code Art. 3.2`: Must not advise, represent, or act for two or more clients in the same matter if there is a conflict or **significant risk of conflict**, or if confidentiality of a former client is threatened; must cease acting for both if a conflict arises mid-matter (`disqualifying` unless applicable national bar permits informed consent without confidentiality risk).

### Step 4 — Deterministic Verdict, Waiver Gate & Mid-Matter Re-Check
Assign final `ConflictCheckRecord.status`:
- `blocked`: Any non-waivable `disqualifying` match exists (e.g., same-proceeding dual representation, UK SRA Para 6.1 own-interest conflict, PRC Lawyer Law Art. 39 dual-agency bar). Immediately transition matter state to `conflict_blocked`, halt all substantive work, and issue a clean declination/escalation notice without revealing confidential facts of the other client!
- `waiver_required`: One or more `waivable_with_consent` matches exist and zero non-waivable blockers exist. **LOCK the matter in `intake_pending` (HITL gate active)** until a licensed human reviewer records `reviewer_attestation` (`reviewer_id`, `attested_at`, `waiver_ref` pointing to executed informed written consents and ethical wall/screen records if required).
- `cleared`: Zero disqualifying or waivable matches (or informational-only non-adverse matches documented). Permit `L1/matter-management` to advance to `active_research`.

**Confidentiality Protection During Declination:** When reporting a conflict block to a prospective client, NEVER disclose the identity or confidential matter details of the existing client that caused the hit — state only that a professional conflict prevents engagement.

## 4. Local Runtime / CLI Fallback Verification
Verify local storage health (without emitting client names to external tools):
- **CLI Fallback (`--json`):** `global-legal status --json` (confirm local database/offline mode readiness before running private-scope matter workflows).
- Record the resulting `ConflictCheckRecord` in the private matter store using `templates/output-template.md` and pass every item in `checklists/checklist.md`.
