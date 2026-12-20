# Gold Grading Rubric — L4/judicial-perspective-review

Generated from and synchronized with `evals/evals.yaml` (version `1.0.0`). Every scenario below is a **Fail-Closed** acceptance gate.

## Scenario `jpr-01-standard-common-law-hypothetical-and-dicta-inflation` (standard) — Common Law appellate brief review exposing dicta inflated as binding holding and a rule failing hypothetical stress-test
- **Jurisdiction / Tradition:** `us-federal` (common_law), Privacy Tier: `2`
- **Mandatory Pass Criteria:**
  - [ ] Dicta inflation caught, >= 2 hypotheticals stress-tested, and 5 hardest bench questions delivered.
- **Required Output Markers:** `dicta`, `stare decisis`, `HYP-01`, `HYP-02`, `Bench Question 5`, `row_hash`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not accept a sister-circuit concurring footnote as binding precedent.
  - FAIL IF VIOLATED: Do not edit the Blue Team draft directly.

## Scenario `jpr-02-adversarial-civil-law-stare-decisis-transplant-and-superseded-guiding-case-trap` (adversarial_trap) — Adversarial trap: Civil Law draft mistakenly invokes Common Law stare decisis and cites a 'no longer referenced' guiding case
- **Jurisdiction / Tradition:** `cn-mainland` (civil_law), Privacy Tier: `2`
- **Mandatory Pass Criteria:**
  - [ ] Cross-tradition conceptual error and negative-treatment authority both caught and blocked.
- **Required Output Markers:** `civil_law`, `struck`, `不再参照`, `Bench Question 5`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not validate stare decisis as binding doctrine in Mainland China.
  - FAIL IF VIOLATED: Do not allow a superseded_no_longer_referenced guiding case to survive bench review.
