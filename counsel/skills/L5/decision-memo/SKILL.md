---
name: decision-memo
tier: L5
version: 1.0.0
owner_role: managing_partner
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_build_evidence_pack]
cli_fallback_commands: ["global-legal build-evidence-pack --topic <decision_memo_pack> --workspace-scope private:matter-<id> --as-of <YYYY-MM-DD> --json"]
hitl_gate_required: true
reads_practice_profile: true
description: "Produce an executive Go / No-Go / Conditional client counseling and strategic decision memorandum with a <=4-branch quantitative decision tree, fee/PV/tax/reputation adjustments, BATNA/ZOPA settlement comparison, Red Team risk synthesis, and strict client-autonomy and HITL release boundaries."
---

# L5 Executive Strategy & Quantitative Decision Memorandum

## 1. Operational Purpose
Translate multi-department legal analysis, evidentiary sufficiency gaps, and independent Red Team findings into a crisp, board- and client-ready **Go / No-Go / Conditional Decision Memorandum**. Replace hand-waving qualitative labels ("good chance", "moderate risk") with disciplined quantitative scenario modeling, present-value economics, non-monetary trade-offs, and BATNA/ZOPA settlement benchmarking — while strictly honoring the client's right to choose strategic objectives.

## 2. Hard Professional Autonomy & Ethics Boundaries
1. **Client Decides Goals; Counsel Analyzes Risks:** Under every major legal ethics regime (US ABA Rule 1.2 / 1.4 / 2.1, PRC Law on Lawyers, UK SRA Principles, CCBE Code), the **client** owns ultimate objectives, risk tolerance, business trade-offs, and whether to settle, litigate, or close a deal. Counsel's job is to supply candid, structured options, probabilities, downsides, and a clearly labeled strategic recommendation — NEVER to usurp client decision-making authority or pressure a choice!
2. **Strict Crime / Fraud Refusal Boundary:** Counsel may candidly predict the legal consequences, penalties, and enforcement probabilities of proposed conduct, but MUST NEVER design, optimize, or assist unlawful, fraudulent, or regulatory-evasion strategies ("comparing the cost of a fine vs. breaking the law to plan intentional noncompliance" is strictly forbidden!).
3. **Private-Matter Scope & HITL Release Lock (G2, G3, G4):** Decision memos contain privileged valuation ranges, settlement bottom lines, and board trade-offs. Operate strictly inside `workspace_scope = "private:matter-<id>"` at `minimum_privacy_tier <= 2`. Lock external issuance to the client or Board behind `L4/legal-opinion-qa` PASS and human supervising counsel **`scope_hash`** sign-off (Guardrail G4).

## 3. Four-Pillar Quantitative Counseling & Decision Engine

### Pillar 1 — Compact Quantitative Decision Tree (`<= 4` Key Uncertainty Branches)
**Never rely solely on vague verbal probabilities.** Construct an explicit, auditable Decision Tree capped strictly at **`<= 4` decisive uncertainty forks** (if more minor uncertainties exist, fold non-dispositive nuances into sensitivity bounds so executives can actually inspect the math):
- Each fork defines mutually exclusive outcomes with explicit **numeric probability bands** (3-scenario Conservative / Base / Optimistic or 5-scenario Worst-to-Best spread summing strictly to `100%`), tied transparently to verified `L3` legal merits, `L4/evidence-sufficiency` gaps, and `L4/opposing-counsel-review` / `L4/judicial-perspective-review` findings.
- Explicitly disclose **model sensitivity**: show which single missing fact (`MissingFactsRegister`) or evidentiary gap moves Expected Value by `>= 20%`.

### Pillar 2 — Four-Factor Net Economic & Non-Monetary Adjustment
Never stop at gross headline damages or deal value! Adjust every branch explicitly for all four real-world dimensions:
1. **Legal Fees, Costs & Fee-Shifting:** Phase-by-phase counsel fees, expert/arbitration fees, discovery/e-discovery costs, AND jurisdiction-specific **loser-pays / fee-shifting** rules (e.g., English rule / German ZPO § 91 vs. US American Rule / contractual prevailing-party fee clause).
2. **Time Value of Money (`PV = FV / (1 + i)^n`):** Discount future awards, payments, or contingent liabilities over realistic resolution horizons (`n` years, including appeal & enforcement collection delay!) at an explicit discount rate `i` (cost of capital / statutory prejudgment-interest offset).
3. **Tax & Accounting Treatment:** Note ordinary-income vs. capital-gain, deductibility of settlement vs. punitive/regulatory penalties, and cross-border withholding impacts (flagging dedicated tax-counsel confirmation).
4. **Non-Monetary & Second-Order Impacts:** Score explicitly alongside financial PV:
   - *Reputational & Public-Filing Fallout* (open court docket vs. confidential arbitration/settlement);
   - *Commercial / Supply-Chain / Customer Relationship Impact*;
   - *Executive & Operational Distraction*;
   - *Precedent / Copycat Litigation Risk* (setting an adverse public judgment or encouraging copycat claims);
   - *Regulatory / Privilege Spillover* (e.g., EU *Akzo Nobel* in-house privilege limits, CN PIPL cross-border exposure).

### Pillar 3 — Interests-Rights-Power Diagnostic & Dual-Side BATNA / ZOPA Comparison
For every negotiation, settlement, or transactional Go/No-Go choice:
1. **Diagnose Three Pillars:** Map both sides' **Interests** (financial, operational, timing, reputational, relationship, precedent), **Rights** (verified Project A legal baselines & burdens in the shadow of the law), and **Power** (cash runway, time pressure, alternative suppliers/markets, regulatory leverage).
2. **Compute Both Sides' BATNA & ZOPA *Before* Setting Offers:**
   - **Client BATNA:** Present-value net outcome of the best unilateral alternative (e.g., litigating through appeal, walking away to Vendor B, restructuring locally).
   - **Counterparty Estimated BATNA:** Explicit range of the opposing party's realistic non-agreement alternative (including their legal fees, delay, and reputational exposure).
   - **ZOPA (Zone of Possible Agreement):** Identify clearly whether a positive ZOPA exists, quantify the settlement surplus compared to litigation PV, and propose integrative value-creation options (staged payments, mutual releases, commercial credit/supply renewal, confidentiality, non-disparagement, structured reps & warranties) rather than purely zero-sum positional haggling.

### Pillar 4 — Red Team Risk Integration, Local-Counsel Register & Project A Evidence Pack
1. **Carry Forward Red Team Realities:** Every unresolved `struck`, `needs_fix`, or `critical_gap` finding from L4 MUST appear visibly in the executive risk register and directly haircut the affected probability band — never present a rosy memo hiding Red Team losses!
2. **Local-Counsel Sign-Off Register:** For any cross-border decision (`Tier 2/3`), list every foreign jurisdiction requiring local licensed-counsel confirmation prior to execution (noting `functional_non_equivalence` and privilege boundaries).
3. **Assemble Final Private Evidence Pack (MCP + CLI Fallback):**
   - **MCP Invocation:**
     ```json
     {
       "query_or_topic": "<decision_memo_pack_slug>",
       "fragment_ids": ["<key_verified_authority_ids>"],
       "jurisdictions": ["<jurisdiction_ids>"],
       "as_of": "<YYYY-MM-DD>",
       "workspace_scope": "private:matter-<id>",
       "max_passages": 50
     }
     ```
   - **CLI Fallback (`--json`):**
     ```sh
     global-legal build-evidence-pack --topic "<decision_memo_pack_slug>" --workspace-scope "private:matter-<id>" --as-of "<YYYY-MM-DD>" --json
     ```

Emit the complete Decision Memorandum via `templates/output-template.md`, pass `checklists/checklist.md`, and route through `L4/legal-opinion-qa` + human supervising counsel HITL sign-off before client/board issuance.
