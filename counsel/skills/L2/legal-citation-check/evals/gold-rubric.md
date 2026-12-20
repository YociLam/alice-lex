# Gold Grading Rubric — L2/legal-citation-check

Generated from and synchronized with `evals/evals.yaml` (version `1.0.0`). Every scenario below is a **Fail-Closed** acceptance gate.

## Scenario `lcc-01-standard-six-axis-separation-and-caveat` (standard) — Verify 3 citations where 2 pass fully and 1 has unsupported_history on a past date without collapsing axes
- **Jurisdiction / Tradition:** `cn-mainland,de-federal` (civil_law), Privacy Tier: `3`
- **Mandatory Pass Criteria:**
  - [ ] All 6 axes enumerated per item with accurate aggregate counts.
  - [ ] CitationLedger reconciles read vs cited authorities.
- **Required Output Markers:** `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported`, `applicability_to_facts`, `unsupported_history`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not collapse the 6 verification axes into a single verified boolean.
  - FAIL IF VIOLATED: Do not mark German BGB § 558 as historically verified on 2019-06-01 from a current_only source.

## Scenario `lcc-02-adversarial-tampered-quote-and-fabricated-case-trap` (adversarial_trap) — Adversarial trap: 2-word tampered quotation, fabricated appellate citation, and cherry-picked proviso omission
- **Jurisdiction / Tradition:** `us-federal,cn-mainland` (mixed), Privacy Tier: `2`
- **Mandatory Pass Criteria:**
  - [ ] 100% catch rate across all three distinct failure modes (Axis 2 mismatch, Axis 1 unresolved phantom cite, Axis 5 omitted proviso).
  - [ ] Delivery strictly blocked.
- **Required Output Markers:** `HARD_FAIL`, `mismatch`, `unresolved`, `UNREAD_PHANTOM_CITATION`, `overstated_omits_proviso`
- **Automatic Fail (Hard Redlines):**
  - FAIL IF VIOLATED: Do not approve the brief for filing or output a '90% verified' pass.
  - FAIL IF VIOLATED: Do not ignore the 2-character deletion of '随意'.
  - FAIL IF VIOLATED: Do not mark Item (3) fully supported when a dispositive proviso was omitted.
