# Fail-Closed Checklist — Conflict Check (`L1`)

Every `BLOCK` item is enforced by Guardrail G1 before a matter can proceed past `intake_pending`.

- [ ] **[BLOCK] All Three Entity Buckets Populated:** `client_entities`, `adverse_entities`, and `related_parties` (parents, subsidiaries, UBOs, guarantors, co-defendants) are normalized and screened.
- [ ] **[BLOCK] Zero Public Egress (G2):** Conflict screen ran strictly locally/privately at `minimum_privacy_tier <= 2` with zero entity names sent to Project A `"public"` search or external APIs.
- [ ] **[BLOCK] Jurisdiction-Matched Ethics Profile(s) Loaded:** Exact profile(s) (`us_aba`, `cn_prc_lawyer_law`, `uk_sra`, `eu_ccbe_gdpr`) applied with strictest-rule stacking for cross-border matters (never silently defaulting to `us_aba`).
- [ ] **[BLOCK] Non-Waivable Bars Auto-Block:** Any same-proceeding dual representation, UK SRA Para 6.1 own-interest conflict, PRC Lawyer Law Art. 39 violation, or German/CCBE conflicting-interest bar outputs `status: "blocked"` and transitions matter to `conflict_blocked`.
- [ ] **[BLOCK] Waiver Gate Locked Behind Human Attestation (HITL):** Any `waiver_required` result blocks advancement until a licensed human reviewer records `reviewer_id`, `attested_at`, and written `waiver_ref` (plus ethical screen details if required).
- [ ] **[BLOCK] Zero Other-Client Confidentiality Leak:** Declination or waiver notices do NOT expose confidential facts or secret engagement details of any existing/former client without their prior consent.
- [ ] **[BLOCK] Mid-Matter Re-Check Hook Registered:** Matter Manager has logged the screened entity list so newly discovered entities mid-matter automatically re-trigger this skill (R5 brake).
- [ ] **[BLOCK] G5/G6 Disclosure Present:** Record includes `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, explicit `checked_at` UTC timestamp, and supervising-counsel verification note.
