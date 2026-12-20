# Executive Strategic Decision Memorandum (`DecisionMemo`)

---
## MANDATORY FORMAL DISCLOSURE HEADER (GUARDRAILS G4, G5 & G6)
- **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
- **Matter Workspace Scope:** `private:matter-<id>` (Privacy Tier `<= 2`, Privileged & Confidential — check local in-house privilege limits such as EU *Akzo Nobel* before broad distribution!)
- **Applicable Jurisdiction(s) & Legal Tradition(s):** `<jurisdiction_ids + traditions>`
- **Research & Valuation `as_of` Date:** `<YYYY-MM-DD>`
- **Project A Private Evidence Pack (`reproducibility_hash`):** `<64-char SHA-256>`
- **6-Axis Citation Summary (Underlying Legal Basis):** `total_cited=<n>, axes_1_4_passed=<n>, partial_or_caveated=<n>, unresolved_or_mismatch=<0>`
- **Key Factual Assumptions & Missing Facts Moving Expected Value (`>= 20%` sensitivity):** `<numbered list>`
- **Ethics Profiles Checked:** `<us_aba | cn_prc_lawyer_law | uk_sra | eu_ccbe_gdpr>`
- **Open Verification Items & Local-Counsel Sign-Off Required:** `<list>`
- **HITL Approval Status:** `pending_attorney_approval` *(LOCKED — requires `L4/legal-opinion-qa` PASS + human `scope_hash` sign-off before external client/board release)*
---

## 1. Executive Summary & Decision Options (Client Retains Final Decision Authority)
- **Decision Prompt:** `<exact strategic choice facing the Client / General Counsel / Board>`
- **Options Framed:**
  - **Option A (`Go` / Pursue / Litigate):** `<concise summary + Net PV range>`
  - **Option B (`Conditional` / Structured Settlement / Mitigated Structure):** `<concise summary + Net PV range>`
  - **Option C (`No-Go` / Walk Away / De-risk):** `<concise summary + Net PV range>`
- **Counsel's Recommended Option (Subject to Client Objectives & Risk Tolerance):** `<Option X + 3-bullet rationale — explicit confirmation that client decides ultimate goals>`

## 2. Quantitative Decision Tree (`<= 4` Key Uncertainty Branches)
- **Discount Rate (`i`):** `<e.g., 10% p.a.>` | **Resolution Horizon (`n`):** `<e.g., 2.5 years>` | **Fee-Shifting Regime:** `<American Rule / Loser-Pays / Contractual>`

| Branch Path (Max 4 Uncertainty Forks) | Fork Probabilities (Multiplying to Branch `p`) | Gross Outcome (`FV`) | Collectability & Tax Note | Discounted PV (`PV = FV/(1+i)^n`) | Legal / Expert / Fee-Shifting Cost PV | Net Branch PV | Weighted EV (`p × Net PV`) |
|---|---|---|---|---|---|---|---|
| `B1` (Best Case) | `<e.g., 0.70 × 0.40 = 28%>` | `<amount>` | `<note>` | `<PV>` | `<cost PV>` | `<net>` | `<weighted>` |
| `B2` (Base Case) | `<p%>` | `<amount>` | `<note>` | `<PV>` | `<cost PV>` | `<net>` | `<weighted>` |
| `B3` (Partial / Narrow) | `<p%>` | `<amount>` | `<note>` | `<PV>` | `<cost PV>` | `<net>` | `<weighted>` |
| `B4` (Worst Case / Adverse) | `<p%>` | `<amount>` | `<note>` | `<PV>` | `<cost PV>` | `<net>` | `<weighted>` |
| **TOTAL (Probabilities = 100%)** | **`100%`** | — | — | — | — | — | **`<Total Net EV>`** |

### Sensitivity & Non-Monetary Impact Matrix
- **Top Dispositive Swings (`MissingFactsRegister`):** `<how flipping Fact X shifts Net EV>`
- **Non-Monetary Scorecards:**

| Option | Reputational / Public-Docket Impact | Commercial Relationship Impact | Management Distraction | Precedent / Copycat Risk | Regulatory / Privilege Spillover |
|---|---|---|---|---|---|
| `Option A` | `<Low/Med/High + note>` | `<note>` | `<note>` | `<note>` | `<note>` |
| `Option B` | `<note>` | `<note>` | `<note>` | `<note>` | `<note>` |
| `Option C` | `<note>` | `<note>` | `<note>` | `<note>` | `<note>` |

## 3. Interests-Rights-Power Diagnostic & BATNA / ZOPA Settlement Comparison
- **Client Interests / Rights / Power:** `<concise synthesis>`
- **Counterparty Estimated Interests / Rights / Power:** `<concise synthesis>`
- **Client BATNA (Net PV):** `<amount + key non-monetary anchor>`
- **Estimated Counterparty BATNA (Net PV):** `<range>`
- **Estimated ZOPA & Integrative Value-Creation Levers:** `<exact settlement band + non-cash trades: payment staging, confidentiality, commercial renewal, mutual releases, representations & warranties>`

## 4. Red Team & Evidentiary Risk Carry-Forward
*(Transparently carry forward EVERY unresolved L4 `struck`, `needs_fix`, or `critical_gap` risk so leadership decides with eyes open.)*
1. `<L4 Finding ID + Impact on Probability Band + Mitigation Step>`

## 5. Multi-Jurisdiction Local-Counsel Sign-Off Register *(Required for Cross-Border Decisions)*
| Jurisdiction | Local Legal Issue / `functional_non_equivalence` Risk | Privilege / Data-Transfer Caveat | Licensed Local Counsel Sign-Off Status |
|---|---|---|---|
| `<jur>` | `<issue>` | `<e.g., Akzo Nobel / PIPL>` | `REQUIRED_BEFORE_EXECUTION` |

## 6. Action Plan Upon Client Decision
- **If Client Approves Option `<X>`:** `<sequenced 30-day execution checklist + owners + deadline anchors from L1/deadline-management>`
- **Human Sign-Off Line:** `[UNSIGNED AI-ASSISTED STRATEGIC DRAFT — REQUIRES L4 ETHICS & QA PASS + SUPERVISING COUNSEL HITL APPROVAL BEFORE RELEASE]`
