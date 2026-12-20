# Contract Review & 3-Tier Redline Package

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Internal commercial-contract review work product. **LOCKED UNDER GUARDRAIL G4:** Do NOT transmit redlines, comments, or execution versions externally until Ethics & QA passes and supervising human counsel signs `scope_hash`.

## 1. Formal Disclosure Header (G6)
- **Matter Scope:** `private:matter-<id>` (Privacy Tier `<= 2`)
- **Review Mode:** `<nda_triage | msa_vendor | dpa_privacy | amendment_tracer>`
- **Overall Risk Triage Grade:** `<GREEN | YELLOW | RED>`
- **Governing Law & Forum Stated in Contract:** `<jurisdiction_id + forum/arbitration seat>`
- **Statutory Audit `as_of` Date:** `<YYYY-MM-DD>`
- **6-Axis Citation Summary (Statutory Prohibition Checks):** `total_cited=<n>, axes_1_4_passed=<n>, partial_or_caveated=<n>, unresolved_or_mismatch=<0>`
- **Ethics Profiles Checked:** `<profiles>`
- **Missing Facts / Unreviewed Exhibits (e.g., Missing Order Form / Security Annex / SLA):** `<list>`
- **HITL Approval Status:** `pending_attorney_approval` (`scope_hash` required before external send)

## 2. Document Suite & Amendment Lineage Table *(Required for `amendment_tracer` & Multi-Document Deals)*

| Doc # | Document Title | Effective Date | Precedence Rank | Superseded Clauses | SHA-256 Digest |
|---|---|---|---|---|---|
| `D-01` | `<Base Agreement>` | `<YYYY-MM-DD>` | `<rank>` | `<none>` | `<sha256>` |

## 3. Mandatory Statutory Prohibition & Enforceability Audit

| Clause Ref | Verbatim Suspect Text (Internal Private Scope) | Governing Statute Verified via Project A (`work_id` / `fragment_id` / `snapshot_hash`) | Statutory Risk (`void_mandatory` / `unenforceable_standard_term` / `missing_mandatory_clause`) | Required Legal Remediation |
|---|---|---|---|---|
| `§ X.Y` | `"<exact quote>"` | `<verified citation>` | `<risk>` | `<remediation>` |

## 4. Three-Tier Commercial Redline Matrix (`Preferred / Fallback / Walk-Away`)

| Issue ID | Clause Ref | Risk Tier (`RED`/`YELLOW`) | Issue Summary & Commercial Impact | Tier 1: Preferred Redline (Deontic Draft) | Tier 2: Fallback Compromise + Business Rationale | Tier 3: Walk-Away / Escalation Trigger (`PracticeProfile`) |
|---|---|---|---|---|---|---|
| `CR-01` | `§ X.Y` | `RED` | `<impact>` | `<exact replacement text>` | `<compromise text + talking point>` | `<hard limit + approver role>` |

## 5. Extracted Contract Clocks (Handed Off to `L1/deadline-management`)
- **Term & Auto-Renewal Opt-Out Cutoff:** `<date + notice days + section ref>`
- **Breach / Cure / SLA Credit Notice Windows:** `<windows>`
- **Security Incident / Data Breach Reporting Clock:** `<hours + section ref>`

## 6. Open Verification Items & Pre-Signature Checklist
1. `<Confirm business sign-off on commercial pricing/SLA exhibits>`
2. `<Local-counsel confirmation for non-covered jurisdictions or mandatory statutory overrides>`
3. `<Queue L4/opposing-counsel-review + L4/legal-opinion-qa before HITL scope_hash approval>`
