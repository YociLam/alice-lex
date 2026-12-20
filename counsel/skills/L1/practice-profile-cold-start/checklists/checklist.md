# Fail-Closed Checklist — Practice Profile Cold-Start (`L1`)

Every gate below must be checked before emitting a finalized `PracticeProfile`. Any unchecked `BLOCK` item prevents profile activation.

- [ ] **[BLOCK] Mode Selected Explicitly:** User chose either 2-minute Quick Start or 15-minute Deep Calibration (never silently assumed defaults).
- [ ] **[BLOCK] Persona Validated:** `persona` is strictly one of `in_house`, `law_firm`, or `legal_aid_clinic`.
- [ ] **[BLOCK] Jurisdictions Verified Against Project A:** `legal_capabilities` (or `global-legal capabilities --json`) was executed and source coverage gaps (`access_blocked`, `discovered`, `unverified_pending_probe`) are recorded verbatim in the profile summary.
- [ ] **[BLOCK] Multi-Jurisdiction Ethics Separation:** `active_ethics_profiles` matches every declared jurisdiction without projecting `us_aba` onto non-US jurisdictions; non-covered jurisdictions carry an explicit `local_counsel_ethics_review_required` flag.
- [ ] **[BLOCK] Privacy Tier Floor Enforced (G3):** `default_privacy_tier_floor` is `<= 3` for enterprise work and `<= 2` (or `1`) for `privileged: true`, CN PIPL, or EU GDPR matters; Tier 5 is explicitly marked blocked.
- [ ] **[BLOCK] Escalation Matrix Complete:** Contains explicit `trigger`, `approver_role`, and numeric `sla_hours` entries for at least `conflict_hit`, `sol_under_30d`, `criminal_or_regulatory_exposure`, and `privacy_tier_violation`.
- [ ] **[BLOCK] Zero Seed-Document PII Leakage:** No raw client names, counterparty names, personal ID numbers, or confidential deal amounts from seed documents were written into `PracticeProfile`.
- [ ] **[BLOCK] Schema & Disclosure Check (G5/G6):** Output conforms to `profile_version: "1.0.0"`, includes `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, and confirms human counsel owns supervising sign-off.
