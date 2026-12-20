# Fail-Closed Checklist — Deadline Management (`L1`)

Every `BLOCK` gate must pass before any statutory or contractual deadline is entered as relied-upon in the matter register.

- [ ] **[BLOCK] Zero Memory-Only Calculation:** Project A `legal_search` + `legal_fetch` + `legal_history` (or CLI `--json` equivalents) were invoked with desensitized public queries for the target jurisdiction and `as_of` event date.
- [ ] **[BLOCK] Zero Public PII Leakage (G2):** No client name, counterparty name, case number, or confidential narrative was included in any `"public"` Project A search query.
- [ ] **[BLOCK] Conservative Earliest Accrual Computed:** Where accrual date is disputed (occurrence vs. discovery), the **earliest conservative expiration date** is recorded as the primary warning clock.
- [ ] **[BLOCK] Prescription vs. Non-Extendable Repose Distinguished:** Output explicitly distinguishes interruptible/tollable limitation periods from non-extendable statutory exclusion/repose/jurisdictional deadlines.
- [ ] **[BLOCK] Confidence Explicitly Labelled:** Every `DeadlineEntry` carries `verified_statutory` (with exact `governing_authority_ref` + `snapshot_hash`) OR `estimated_needs_counsel_confirmation` (when coverage is partial/blocked/local-court-dependent).
- [ ] **[BLOCK] Malpractice-Critical Escalations Fired:** Every deadline `<= 30 days` (or potentially expired) carries `RED_ALERT_DEADLINE` / `POTENTIALLY_TIME_BARRED` and an assigned human owner; deadlines `<= 14 days` lock silent continuation without human acknowledgment.
- [ ] **[BLOCK] Time Zone & Counting Basis Stated:** Jurisdiction time zone, calendar vs. business-day rule, and weekend/holiday caveat are explicitly noted.
- [ ] **[BLOCK] HITL Sign-Off Required (G4/G6):** Formal reliance, filing schedules, or tolling waivers carry `hitl_gate_required: true`, `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, and complete G6 disclosure footer.
