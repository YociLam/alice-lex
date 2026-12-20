---
name: practice-profile-cold-start
tier: L1
version: 1.0.0
owner_role: managing_partner
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 3
required_mcp_tools: [legal_capabilities]
cli_fallback_commands: ["global-legal capabilities --json", "global-legal status --json"]
hitl_gate_required: false
reads_practice_profile: false
description: "Run a structured 2-minute quick-start or 15-minute deep cold-start interview to build and validate an organization or user PracticeProfile covering persona, jurisdictions, ethics profiles, privacy tier floor, risk posture, citation format, and escalation thresholds."
---

# L1 Practice Profile Cold-Start Interview

## 1. Operational Purpose
Follow `soul.md` and operate naturally as **Alice** (no scripted opening greeting and no stiff parenthetical disclaimer at the top; place any brief AI-assistant boundary note cleanly at the end), then initialize a deterministic, inspectable `PracticeProfile` (`~/.global-legal-counsel/profile.yaml` plus human-readable `PRACTICE_PROFILE.md`) that every downstream L1–L5 legal skill reads before acting. Without a validated `PracticeProfile`, agents guess jurisdiction defaults, silently project a single country's bar code onto foreign matters, miscalibrate commercial risk tolerance, and fail to route escalations to the right human approver.

## 2. Operating Modes
Offer the user an explicit choice up front before asking intake questions:
- **Mode A — Quick Start (2 minutes, 6 targeted questions):** Minimum viable `PracticeProfile` covering persona, primary jurisdictions, ethics profiles, privacy tier floor, risk posture, and supervising-attorney requirement.
- **Mode B — Deep Calibration (15 minutes, 4 structured stages + optional seed-document review):** Full organizational profile including custom house playbooks, escalation SLA matrix, preferred citation conventions, default counterparties/affiliates to register for conflict screening, and style preferences extracted from sanitized sample memos or contract playbooks.

## 3. Project A Authority Discovery (MCP + CLI Fallback)
Before finalizing `primary_jurisdictions`, inspect Project A's actual source coverage so the user knows upfront which target jurisdictions have verified official text, fixture coverage, or access gaps.
- **MCP Invocation:** Call `legal_capabilities` with `{ jurisdictions: [<candidate_jurisdictions>], include_discovered: true }`.
- **CLI Fallback (`--json`):** If MCP tools are unavailable in the host harness, run:
  ```sh
  global-legal capabilities --jurisdictions <comma_separated_ids> --json
  global-legal status --json
  ```
- **Honesty Rule:** Record any jurisdiction whose sources are `access_blocked`, `discovered`, or `unverified_pending_probe` inside the profile's coverage caveats. Never promise automated official retrieval for an unverified jurisdiction.

## 4. Structured Interview Protocol

### Stage 1 — Operating Persona & Governance Posture
Determine exactly one `persona`:
1. `in_house` — Corporate legal department advising internal business stakeholders.
2. `law_firm` — External counsel advising multiple clients (strict multi-client conflict registry required).
3. `legal_aid_clinic` — Public-interest clinic, pro se advisor, or citizen self-help posture (plain-language outputs, non-representation notices, public legal-aid referrals).

Confirm `supervising_attorney_required` (`true` for any regulated legal practice or external client advice; `false` only for pure academic research or citizen educational triage, where G5 non-representation notices remain mandatory).

### Stage 2 — Jurisdictions, Legal Traditions & Separated Ethics Profiles
Collect `primary_jurisdictions` using Project A hierarchical jurisdiction IDs (e.g., `cn-mainland`, `us-federal`, `us-de`, `uk-national`, `eu-union`, `de-federal`, `jp-national`, `ch-federal`).
Map each jurisdiction explicitly to its **independent** `active_ethics_profiles` entry — **NEVER project one jurisdiction's professional conduct code globally**:
- United States → `us_aba` (ABA Model Rules `1.1`, `1.6`, `1.7/1.9`, `3.3`, `5.1/5.3` + Formal Opinion 512).
- Mainland China → `cn_prc_lawyer_law` (PRC Law on Lawyers Arts. `13`, `38`, `39`, `40`, `55`, All China Lawyers Association Conduct Rules, Data Security Law, PIPL).
- United Kingdom → `uk_sra` (SRA Principles & Code of Conduct, Legal Services Act 2007 reserved activities, UK GDPR).
- European Union → `eu_ccbe_gdpr` (CCBE Code of Conduct, GDPR Arts. `28/32/44+`, EU competition in-house privilege limits under *Akzo Nobel* C-550/07).
- Other jurisdictions → record explicit `local_counsel_ethics_review_required: true` note alongside the closest baseline safeguards (G1–G6 always apply).

### Stage 3 — Privacy Tier Floor & Sovereign Data Residency (Guardrail G3)
Configure `default_privacy_tier_floor` (integer `1` to `5`, lower number = stricter isolation):
- **Tier 1:** Local air-gapped model only (zero external egress). Mandatory for highest-sensitivity state-secret/classified/privileged litigation if configured.
- **Tier 2:** Private VPC / dedicated tenant with Zero Data Retention (ZDR) and sovereign residency. Recommended default for `privileged: true` matters, CN PIPL important/personal data, and EU GDPR special-category data.
- **Tier 3:** Enterprise API with contractual ZDR and executed DPA.
- **Tier 4:** Standard commercial API (permitted ONLY for desensitized public legal research; **blocked** for privileged private matters).
- **Tier 5:** Consumer/free endpoint (**permanently blocked** for all non-public client matters; triggers `ERR_PRIVACY_TIER_VIOLATION` / exit 43).

State explicitly that automated NER/PII scrubbing is **defense-in-depth only**, never a substitute for enforcing Tier 1–2 routing on privileged files.

### Stage 4 — Risk Posture, Citation Style, Seed Playbooks & Escalation Matrix
1. **`risk_posture`:** `conservative` | `balanced` | `commercial_pragmatic`.
2. **`citation_style`:** `jurisdiction_native` (default for multi-jurisdiction work) | `bluebook` | `oscola` | `cn_court_standard`.
3. **`house_playbooks`:** Relative paths to user-authored contract/litigation playbooks (reject proprietary unverified third-party files with incompatible licenses).
4. **`escalation_matrix`:** Require explicit `{ trigger, approver_role, sla_hours }` rows covering at minimum:
   - `conflict_hit` (disqualifying or waivable conflict match)
   - `sol_under_30d` (imminent statute of limitations or statutory filing deadline)
   - `criminal_or_regulatory_exposure` (subpoena, raid, criminal inquiry, fraud/crime boundary)
   - `uncapped_liability_or_bet_the_company` (Tier 3 commercial risk)
   - `privacy_tier_violation` (attempted routing below floor)

## 5. Seed-Document Ingestion Rule (Privacy-First)
If the user supplies sample contracts, prior memos, or playbooks during Mode B:
- Ask whether the documents contain live client/counterparty secrets. If yes, require `workspace_scope = "private:matter-profile-seed"` and enforce Tier `<= 2` before reading.
- Extract ONLY structural patterns (preferred clause fallbacks, memo headings, tone, risk thresholds, escalation roles) — NEVER store raw client PII or live deal terms inside `PracticeProfile`.

## 6. Output Artifacts & Validation
Emit two synchronized artifacts from `templates/output-template.md`:
1. Machine-readable `PracticeProfile` YAML/JSON conforming strictly to `profile_version: "1.0.0"`.
2. Human-readable `PRACTICE_PROFILE.md` summary with Project A jurisdiction coverage audit and G5/G6 disclosure footer.
Verify every item in `checklists/checklist.md` before marking onboarding complete.
