# Judicial Perspective & Bench-Skepticism Report (`RedTeamReport — Judicial Lens`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Independent skeptical-bench simulation (strictly read-only on Blue Team draft). Surface every limiting-principle flaw, authority-inflation risk, and procedural vulnerability before filing or client delivery.

## 1. Forum, Tradition & Posture Framing
- **Matter Workspace Scope:** `private:matter-<id>` (Privacy Tier `<= 2`)
- **Forum & Legal Tradition:** `<court/tribunal> | <common_law | civil_law | mixed | international_treaty>`
- **Procedural Posture & Standard of Review Audited:** `<posture + standard>`
- **Target Draft & SHA-256:** `<artifact> (<sha256>)`
- **Bench Verdict Summary:** `struck = <n> | needs_fix = <n> | survives = <n>`

## 2. Authority Weight Audit (Binding vs. Persuasive & Tradition Fidelity)
| Position ID | Authority Cited by Blue Team | Actual Force Under Governing Tradition (`binding_statute` / `binding_holding` / `dicta` / `quasi_binding_interpretation` / `persuasive_only` / `negative_treatment`) | Authority Inflation Risk | Verdict |
|---|---|---|---|---|
| `<P1>` | `<citation>` | `<force>` | `<none / moderate / fatal>` | `<survives / needs_fix / struck>` |

## 3. Reasoning-from-Hypotheticals Stress Tests
| Test ID | Target Rule / Proposition | Concrete Adversarial Hypothetical (Slippery Slope / Role Reversal / Absurdity) | Does Draft Supply a Principled Limiting Boundary? | Required Substantive Cure |
|---|---|---|---|---|
| `HYP-01` | `<rule>` | `<edge-case scenario>` | `<Yes / No — breaks down because...>` | `<exact limiting principle / statutory anchor needed>` |
| `HYP-02` | `<rule>` | `<edge-case scenario>` | `<Yes / No>` | `<cure>` |

## 4. Doctrinal vs. Social Propositions, Equities & Overruling Risk
- **Doctrinal Strength vs. Underlying Social Propositions (Fairness / Policy / Workability):** `<candid bench analysis>`
- **Judicial Realism / "Smell Test" Vulnerability:** `<equitable off-ramps a skeptical judge might reach for>`
- **Overruling / Regulatory Reform & Reliance Stability Assessment:** `<evaluation>`

## 5. The Five Hardest Bench Questions
1. **Bench Question 1:** `"<sharp judicial question>"`
   - *Underlying Judicial Anxiety:* `<why the bench cares>`
   - *Trap Answer to Avoid:* `<bad concession>`
   - *Required Preemptive Draft Cure:* `<what Blue Team must add>`
2. **Bench Question 2:** `"<question>"` *(same 3 sub-bullets)*
3. **Bench Question 3:** `"<question>"` *(same 3 sub-bullets)*
4. **Bench Question 4:** `"<question>"` *(same 3 sub-bullets)*
5. **Bench Question 5:** `"<question>"` *(same 3 sub-bullets)*

## 6. Hash-Chained Bench Findings (`RedTeamFinding[]`)
```json
[
  {
    "finding_id": "rt-jp-01",
    "position_id": "<P1>",
    "lens": "judicial_skeptic",
    "severity": "<fatal_blocker | major_vulnerability | moderate_risk | minor_polish>",
    "verdict": "<struck | needs_fix | survives>",
    "attack_summary": "<bench skepticism critique>",
    "adverse_authority_refs": ["<Project A verified ref>"],
    "hypothetical_stress_test": "<concrete hypothetical test>",
    "required_substantive_cure": "<substantive doctrinal/limiting-principle cure>",
    "prev_hash": "<prev_64_hex>",
    "row_hash": "<sha256_64_hex>"
  }
]
```

## 7. Disclosure & Verification Block (G6)
- **Applicable Jurisdictions & `as_of` Date:** `<list + date>`
- **6-Axis Citation Summary (Bench Authorities):** `total_cited=<n>, axes_1_4_passed=<n>, partial_or_caveated=<n>, unresolved_or_mismatch=<0>`
- **Ethics Profiles Checked:** `<profiles>`
- **Open Verification Items for Supervising Counsel:** `<items>`
