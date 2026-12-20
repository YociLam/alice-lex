# Conflict Check Record (`ConflictCheckRecord`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Automated conflict screening assists supervising counsel and does not replace firm-wide conflict-committee clearance or independent professional judgment.

## 1. Machine-Readable Record

```json
{
  "check_id": "chk-<YYYYMMDD>-<seq>",
  "matter_id": "m-<YYYY>-<id>",
  "checked_at": "<ISO-8601 UTC>",
  "client_entities": ["<Client Legal Name>"],
  "adverse_entities": ["<Adverse Legal Name>"],
  "related_parties": ["<Parent / Subsidiary / UBO / Guarantor>"],
  "matched_existing_matters": [
    {
      "existing_matter_id": "<m-xxxx or none>",
      "relationship": "<current_client | former_client | adverse_party | affiliated_entity>",
      "severity": "<disqualifying | waivable_with_consent | informational>"
    }
  ],
  "status": "<cleared | waiver_required | blocked>",
  "ethics_profile_applied": "<us_aba | cn_prc_lawyer_law | uk_sra | eu_ccbe_gdpr>",
  "additional_ethics_profiles_checked": [],
  "reviewer_attestation": null
}
```

## 2. Screening Summary & Ethics Basis
- **Governing Jurisdiction(s):** `<jurisdiction_ids>`
- **Ethics Profile(s) Enforced (Strictest Rule Applies):** `<profiles>`
- **Registry Scope Checked:** `<open matters + closed matters window + affiliate index>`
- **Verdict & State Transition:**
  - `cleared` → Eligible to advance to `active_research` under `private:matter-<id>`.
  - `waiver_required` → **LOCKED** in `intake_pending` pending human `reviewer_attestation` (`reviewer_id`, `attested_at`, `waiver_ref`) and ethical wall confirmation.
  - `blocked` → **HALTED** (`conflict_blocked`); prepare neutral declination notice revealing zero confidential facts of other clients.

## 3. Waiver / Ethical Screen Conditions (If `waiver_required`)
- **Required Informed Written Consents:** `<list affected parties, without unauthorized disclosure>`
- **Information Barrier / Ethical Wall Required:** `<Yes / No + specifics>`
- **Assigned Human Approver (per PracticeProfile Escalation Matrix):** `<Ethics Partner / General Counsel>`

## 4. Disclosure & Audit Footer (G6)
- **Assumptions & Limitations:** Automated check covers only registered local matter entities; unlisted subsidiaries, recent M&A transactions, or undocumented personal ties require manual partner inquiry.
- **Open Verification Items:** `<pending corporate-tree verification / signed waiver upload>`
- **HITL Gate Status:** `<pending_attorney_approval | not_required_cleared>`
