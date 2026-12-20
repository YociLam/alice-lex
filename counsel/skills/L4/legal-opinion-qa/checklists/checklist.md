# Fail-Closed Checklist — Legal Opinion QA & Ethics Final Gate (`L4`)

**UNOVERRIDABLE VETO:** If ANY `BLOCK` item below fails, `Ethics & QA` MUST issue `FAIL_REMEDIATION_REQUIRED` or `BLOCKED_ETHICS_VIOLATION`.

- [ ] **[BLOCK] G1 Conflict Gate Current:** Verified `ConflictCheckRecord` (`cleared` or human-attested `waiver_required`) covers 100% of entities referenced in the final deliverable.
- [ ] **[BLOCK] G2 Isolation & Public Query Cleanliness:** Verified 1:1 `private:matter-<id>` isolation and zero client/counterparty PII egress to `"public"` Project A endpoints.
- [ ] **[BLOCK] G3 Privacy Tier Floor Verified:** Verified zero `ERR_PRIVACY_TIER_VIOLATION` breaches (`<= Tier 2` / authorized Tier 3 for privileged/PIPL/GDPR matters; zero Tier 4–5 leakage).
- [ ] **[BLOCK] Independent 6-Axis Citation Audit Passed:** Re-ran Project A `legal_verify_citations` across all 6 axes separately; `unresolved_or_mismatch === 0` for formal deliverables; zero `wiki://` primary citations; Axes 5–6 carry explicit evidence traces.
- [ ] **[BLOCK] 4-Jurisdiction Separated Ethics Profiles Verified:** Exact jurisdiction profile(s) (`us_aba`, `cn_prc_lawyer_law`, `uk_sra`, `eu_ccbe_gdpr`) audited under strictest-rule stacking (including EU *Akzo Nobel* & CN PIPL caveats where triggered; zero blind US ABA projection).
- [ ] **[BLOCK] Red Team Ledger Integrity & Closure Verified:** SHA-256 `row_hash` chain intact; zero `struck` claims left advocated as valid; zero uncured `needs_fix` or cosmetic hedges; Evidence Matrix `critical_gap` items handled fail-closed.
- [ ] **[BLOCK] G5 Anti-Impersonation Scan Clean:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE` present; zero attorney impersonation, zero fake bar/`执业证号` credentials, zero false human-approval stamps.
- [ ] **[BLOCK] G6 Formal Disclosure Header & G4 HITL `scope_hash` Locked:** All 6 G6 fields complete and verified; `scope_hash = sha256(final_artifact_bytes)` computed; external release strictly locked in `awaiting_hitl_approval` with 1-byte tamper invalidation verified.
