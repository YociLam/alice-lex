# Fail-Closed Checklist — Evidence Sufficiency (`L4`)

Every `BLOCK` gate must pass before an evidentiary record is cleared for opinion drafting, settlement valuation, or litigation filing.

- [ ] **[BLOCK] Strict Private-Scope Zero-Egress Enforced (G2/G3):** All calls used `workspace_scope = "private:matter-<id>"` at `minimum_privacy_tier <= 2` with ZERO private exhibits, custodian names, or facts sent to `"public"` scope.
- [ ] **[BLOCK] Model 1 — Legal Elements Matrix Complete:** Every statutory/contractual element (`构成要件`) maps explicitly to `authority_ref`, `burden_of_proof`, `standard_of_proof`, pinned `evidence_ref` exhibits, `admissibility_risks[]`, and `gap_status`.
- [ ] **[BLOCK] Fail-Closed Dispositive-Gap Gate Enforced:** Any dispositive element marked `critical_gap` or `contradicted` explicitly BLOCKS presenting that claim/defense as proven and requires targeted acquisition, recalibration, or withdrawal.
- [ ] **[BLOCK] Model 2 — Master Verified Chronology Reconciled:** Timestamped episodes reconcile consistently with Model 1; timeline gaps and expected-but-missing records (negative facts) are exported to `MissingFactsRegister`.
- [ ] **[BLOCK] Model 3 — Circumstantial Inference Chains Stress-Tested:** Every material inferential leap documents `fact`, `generalization`, **`especially when`**, and **`except when`** plus 4-factor witness credibility (perception, memory, communication, bias).
- [ ] **[BLOCK] Electronic Authenticity & Privacy Acquisition Risks Audited:** Native metadata, original-carrier preservation, hearsay, privilege, and privacy-compliant collection limits (e.g., EU/CN BYOD/employee-data rules) are explicitly checked.
- [ ] **[BLOCK] Legal Hold Protocol Complete & Calendar-Linked:** Custodians, data sources, auto-delete suspension steps, acknowledgment tracking, and refresh schedule (`L1/deadline-management`) are documented.
- [ ] **[BLOCK] Private Evidence Pack Hash & Disclosure Footer Present (G5/G6):** `legal_build_evidence_pack` `reproducibility_hash`, work-product notice, and open verification items recorded cleanly.
