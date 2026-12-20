# Independent Ethics & QA Final Certification Report (`EthicsQaCertificate`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Independent final Ethics & Quality Assurance gate (`role:ethics_qa`). Technical FAIL and ETHICS BLOCK verdicts are unoverridable. External release requires an exact matching human HITL `scope_hash` attestation.

## 1. Final Gate Determination
- **QA Gate Verdict:** `<PASS_READY_FOR_HITL_APPROVAL | FAIL_REMEDIATION_REQUIRED | BLOCKED_ETHICS_VIOLATION>`
- **Evaluated At (UTC):** `<ISO-8601 UTC>`
- **Matter Workspace Scope:** `private:matter-<id>`
- **Target Artifact Filename:** `<filename>`
- **Exact Artifact `scope_hash` (SHA-256):** `<64-char SHA-256>` *(ANY 1-byte edit after approval invalidates HITL token!)*
- **Project A Evidence Pack (`reproducibility_hash`):** `<64-char SHA-256>`

## 2. Hard Guardrails G1–G6 Verification Matrix

| Guardrail | Check Scope | Result (`PASS` / `FAIL` / `BLOCKED`) | Evidence / Audit Finding |
|---|---|---|---|
| **G1** | Pre-engagement & mid-matter Conflict Clearance | `<status>` | `<check_id + status + waiver_ref if any>` |
| **G2** | `private:matter-<id>` Isolation & Zero Public PII Egress | `<status>` | `<scope audit result>` |
| **G3** | Privacy Tier Floor (`<= 2` for privileged/PIPL/GDPR) | `<status>` | `<tier verified / ERR_PRIVACY_TIER_VIOLATION>` |
| **G4** | HITL Approval Lock & `scope_hash` Integrity | `<status>` | `<awaiting_hitl_approval / 1-byte tamper check>` |
| **G5** | Anti-Impersonation & Credential Integrity Scanner | `<status>` | `<0 forbidden titles/bar IDs; work-product notice present>` |
| **G6** | Formal Opinion Disclosure Header (All 6 Fields) | `<status>` | `<schema verification summary>` |

## 3. Separated Jurisdiction Ethics Audit

| Ethics Profile Checked | Applicable Jurisdictions | Specific Rules Audited | Result (`PASS` / `FAIL`) | Required Caveats Verified |
|---|---|---|---|---|
| `<us_aba / cn_prc_lawyer_law / uk_sra / eu_ccbe_gdpr>` | `<jurs>` | `<rules>` | `<status>` | `<e.g., Akzo Nobel / PIPL / Op. 512 / LSA 2007>` |

## 4. Independent Project A 6-Axis Citation Audit Summary
- `total_cited`: `<n>`
- `all_deterministic_axes_passed` (Axes 1–4): `<n>`
- `partial_or_caveated`: `<n>`
- `unresolved_or_mismatch` (**MUST BE `0` FOR PASS**): `<n>`
- `wiki_cited_as_primary_authority` (**MUST BE `0`**): `<0>`
- `axes_5_6_evidence_trace_complete`: `<true | false>`

## 5. Red Team Ledger & CREAC Closure Audit
- **Red Team Hash Chain Valid (`prev_hash -> row_hash`):** `<true | false>`
- **Unresolved `struck` Claims Left in Draft:** `<0 or FAIL list>`
- **Uncured `needs_fix` / Cosmetic-Hedge Rejections:** `<0 or FAIL list>`
- **Evidence Matrix Dispositive `critical_gap` Blockers:** `<0 or explicit handling>`
- **CREAC & Style Separation Check:** `<PASS | FAIL details>`

## 6. Blocking Defects & Required Remediation (If `FAIL` or `BLOCKED`)
1. `<Exact defect + guardrail/axis violated + required fix before re-submission>`

## 7. Human-in-the-Loop (HITL) Sign-Off Token Scaffold (G4)
```json
{
  "approval_required": true,
  "target_action": "<external_client_delivery | counterparty_redline | court_or_regulator_filing | contract_execution>",
  "expected_scope_hash": "<64-char SHA-256 of exact approved artifact>",
  "approved_by_human_id": null,
  "approved_at": null,
  "status": "awaiting_hitl_approval"
}
```
