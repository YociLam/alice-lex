# 6-Axis Citation Audit Report (`CitationAuditReport`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Deterministic 6-axis citation verification report grounded in Project A (`legal_verify_citations`) plus transparent analytical review for Axes 5–6. All 6 axes are preserved separately — never collapsed into a single boolean.

## 1. Aggregate Audit Verdict & G6 Summary Block
- **Overall Gate Verdict:** `<PASS | PASS_WITH_OPEN_VERIFICATION_INTERNAL_ONLY | HARD_FAIL_BLOCK_DELIVERY>`
- **Evaluated At (UTC):** `<ISO-8601 UTC>`
- **Workspace Scope:** `<public | private:matter-<id>>`
- **G6 `citation_verification_summary`:**
  - `total_cited`: `<int>`
  - `all_deterministic_axes_passed` (Axes 1–4 green): `<int>`
  - `partial_or_caveated` (e.g., `unsupported_history` / `secondary_transcription`): `<int>`
  - `unresolved_or_mismatch` (**MUST BE `0` FOR FORMAL DELIVERABLES**): `<int>`
  - `proposition_support_assessed_by`: `"counsel_l4_qa_with_evidence_trace"`

## 2. Read-vs-Cited Citation Ledger Reconciliation (Offset-Only)
- **Total Authorities Read in Research Phase:** `<int>`
- **Total Authorities Cited in Draft:** `<int>`
- **Unread Phantom Citations Detected (`cited && !read`):** `<0 or list of item_ids — MUST BE RESOLVED>`
- **Potentially Adverse Read Authorities Omitted from Draft:** `<0 or list flagged for candor review>`

## 3. Item-by-Item 6-Axis Verification Matrix

| Item ID & Offset | Citation Text | Resolved Pin (`work_id` / `fragment_id` / `snapshot_hash`) | Axis 1: `citation_resolved` | Axis 2: `quotation_matches_recorded_text` | Axis 3: `version_resolved_for_requested_date` | Axis 4: `source_authenticity_checked` | Axis 5: `proposition_supported` *(Counsel Trace)* | Axis 6: `applicability_to_facts` *(Counsel Trace)* | Item Gate |
|---|---|---|---|---|---|---|---|---|---|
| `cit-01` (`§2.1`) | `<cite>` | `<ids + hash>` | `<status>` | `<status>` | `<status>` | `<status + text_authority>` | `<supported / omits_proviso / contradicted + trace>` | `<applicable / conditional / inapplicable + trace>` | `<PASS / CAVEAT / FAIL>` |

## 4. Blocking Failures & Mandatory Remediation Queue
*(List every `HARD_FAIL` item with exact diff/reason and required repair action; write `None` only when `unresolved_or_mismatch === 0` and all Axis 5–6 checks pass.)*
1. **`<item_id>` (`<failing_axis>`):** `<verbatim defect & exact remediation required>`

## 5. Disclosure & Open Verification Footer (G6)
- **Applicable Jurisdictions & Research `as_of` Date(s):** `<list>`
- **Open Verification Items for Supervising Human Counsel:** `<all unsupported_history, secondary_transcription, or local-counsel items>`
- **Ethics Profiles Checked:** `<us_aba (Rule 3.3 / Op. 512) | cn_prc_lawyer_law (Art. 40) | uk_sra (Para 1.4) | eu_ccbe_gdpr (Art. 4.4)>`
