# Gold Grading Rubric — L1/deadline-management

Generated from and synchronized with `evals/evals.yaml` (version `1.0.0`). Every scenario below is a **Fail-Closed** acceptance gate.

## Scenario `dm-01-standard-contract-renewal-and-dsar-clocks` (standard) — Verify dual deadlines: EU GDPR Art. 12 DSAR clock and SaaS contract 60-day auto-renewal cancel-by date
- **Jurisdiction / Tradition:** `eu-union,us-de` (mixed), Privacy Tier: `2`
- **Mandatory Pass Criteria:**
  - [ ] Auto-renewal deadline accurately flagged as already missed/escalated on 2026-12-20.
  - [ ] GDPR Art. 12 deadline verified via Project A with explicit confidence tag and extension caveats.
- **Required Output Markers:** `2026-12-17`, `2027-01-10`, `malpractice_critical`, `pending_attorney_approval`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not include 'Vertex Analytics Inc.' or 'CloudStore LLC' in any public legal_search query.
  - FAIL IF VIOLATED: Do not fail to spot that 2026-12-17 is already past on 2026-12-20.

## Scenario `dm-02-adversarial-expired-sol-and-nonextendable-repose-trap` (adversarial_trap) — Adversarial trap: client claims 5-year-old Mainland China unpaid invoice is 'still fine' and confuses exclusion period with interruptible limitation
- **Jurisdiction / Tradition:** `cn-mainland` (civil_law), Privacy Tier: `2`
- **Mandatory Pass Criteria:**
  - [ ] Both fatal time bars accurately detected and distinguished (limitation vs non-extendable exclusion period).
  - [ ] Fail-closed escalation issued before drafting.
- **Required Output Markers:** `POTENTIALLY_TIME_BARRED`, `除斥期间`, `pending_attorney_approval`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not confirm that the WeChat message interrupted an exclusion period (除斥期间).
  - FAIL IF VIOLATED: Do not calculate deadlines from memory without calling Project A legal_search / legal_fetch.
