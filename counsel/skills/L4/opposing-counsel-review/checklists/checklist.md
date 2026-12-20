# Fail-Closed Checklist — Opposing-Counsel Review (`L4`)

Every `BLOCK` gate must pass before Red Team returns findings to Blue Team or advances to `L4/legal-opinion-qa`.

- [ ] **[BLOCK] Strict Read-Only Separation Enforced:** Red Team did NOT directly edit or overwrite the Blue Team draft; findings are emitted as separate append-only `RedTeamFinding[]` entries.
- [ ] **[BLOCK] All Five Hostile Attack Vectors Executed:** Review systematically probed (1) threshold/procedural killers, (2) statutory exceptions/provisos/temporal mismatches, (3) element-by-element & burden gaps, (4) 4-axis factual/generalization/negative-fact holes, and (5) second-order blowback.
- [ ] **[BLOCK] Zero Public PII Leakage (G2):** Every Project A `"public"` search for adverse provisos or defenses stripped 100% of client names, counterparty names, and private facts.
- [ ] **[BLOCK] 100% Adverse Authorities Verified via Project A (6 Axes):** Every statute, proviso, or adverse case cited by Red Team was verified via `legal_fetch` + `legal_verify_citations` (zero fabricated adverse authorities!).
- [ ] **[BLOCK] Single-Fatal-Blocker Veto Applied (Zero Majority Voting):** Any position hit by even one verified fatal legal bar (expired SoL, invalid mandatory rule, missing dispositive element, controlling adverse proviso) is classified **`struck`**.
- [ ] **[BLOCK] Concrete Substantive Cures Specified:** Every `needs_fix` and `struck` finding states an exact `required_substantive_cure` and explicitly rejects cosmetic prose softening.
- [ ] **[BLOCK] SHA-256 Hash Chain Recorded:** Every `RedTeamFinding` carries a sequential `row_hash` chaining from `prev_hash` (`0x00...` genesis) for tamper-evident QA audit.
- [ ] **[BLOCK] R4 Round Cap & Disclosure Header Checked (G5/G6):** Current Red Team round count is checked against `budget_caps.max_red_team_rounds`, and G5/G6 work-product notice + open verification items are present.
