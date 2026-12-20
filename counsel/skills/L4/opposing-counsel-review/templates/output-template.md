# Independent Opposing-Counsel Adversarial Report (`RedTeamReport`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Independent hostile opposing-counsel stress-test (strictly read-only on Blue Team draft). Blue Team MUST substantively cure all `needs_fix` findings and withdraw or explicitly escalate all `struck` positions before `L4/legal-opinion-qa`.

## 1. Review Metadata & Gate Verdict
- **Matter Workspace Scope:** `private:matter-<id>` (Privacy Tier `<= 2`)
- **Target Blue Team Artifact & SHA-256:** `<artifact_name> (<sha256>)`
- **Red Team Round:** `<round_n> of <max_red_team_rounds>` (R4 Cap)
- **Applicable Jurisdiction(s) & `as_of` Date:** `<jurisdiction_ids> | <YYYY-MM-DD>`
- **Summary Counts:** `struck = <n> | needs_fix = <n> | survives = <n>`
- **Overall Adversarial Gate:** `<BLOCKED_FATAL_STRUCK | REMEDIATION_REQUIRED_NEEDS_FIX | QUIESCENT_READY_FOR_QA>`

## 2. Immutable Hash-Chained Findings (`RedTeamFinding[]`)

```json
[
  {
    "finding_id": "rt-oc-01",
    "position_id": "<Blue Team section/claim ID>",
    "lens": "opposing_counsel",
    "severity": "<fatal_blocker | major_vulnerability | moderate_risk | minor_polish>",
    "verdict": "<struck | needs_fix | survives>",
    "attack_summary": "<hostile opposing-counsel attack across elements, provisos, facts, or threshold bars>",
    "adverse_authority_refs": ["<Project A verified work_id/fragment_id/snapshot_hash>"],
    "required_substantive_cure": "<exact legal/factual cure required — cosmetic hedging rejected>",
    "prev_hash": "0000000000000000000000000000000000000000000000000000000000000000",
    "row_hash": "<64-char SHA-256>"
  }
]
```

## 3. Five-Vector Attack Breakdown

### A. Threshold & Procedural Killers (SoL / Standing / Jurisdiction / Forum / Conditions Precedent)
- `<findings>`

### B. Omitted Statutory Exceptions, Provisos (`但书` / `except`) & Temporal Mismatches
- `<findings pinned to verified Project A passages>`

### C. Element-by-Element & Burden-of-Proof Gaps
- `<findings>`

### D. Four-Axis Fact & Generalization Dismantling (Sources / `except when` / Context / Negative Facts)
- `<findings>`

### E. Second-Order Blowback (Counterclaims / Fee-Shifting / Privilege Waiver / Regulatory Exposure)
- `<findings>`

## 4. Mandatory Disclosure & Verification Block (G6)
- **Desensitized Public Search Confirmation (G2):** Zero client/counterparty identifiers sent to Project A `"public"` scope.
- **6-Axis Citation Summary (Adverse Authorities Cited by Red Team):** `total_cited=<n>, axes_1_4_passed=<n>, partial_or_caveated=<n>, unresolved_or_mismatch=<0>`
- **Ethics Profiles Checked:** `<profiles>`
- **Open Verification Items & Unresolved Risks Escalated to Supervising Counsel:** `<items>`
