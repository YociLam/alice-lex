---
name: deadline-management
tier: L1
version: 1.0.0
owner_role: matter_manager
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_search, legal_fetch, legal_history]
cli_fallback_commands: ["global-legal search --query <desensitized_limitation_terms> --jurisdictions <ids> --as-of <YYYY-MM-DD> --workspace-scope public --json", "global-legal fetch --work-id <work_id> --fragment-id <fragment_id> --json", "global-legal history --work-id <work_id> --requested-date <YYYY-MM-DD> --json"]
hitl_gate_required: true
reads_practice_profile: true
description: "Calculate, verify, register, and monitor statutes of limitations, court filing deadlines, regulatory/DSAR clocks, contract renewal windows, and legal-hold refreshes using jurisdiction-verified Project A authority lookup and fail-closed malpractice-critical escalation."
---

# L1 Deadline & Limitation Management

## 1. Operational Purpose
Eliminate the single highest-severity legal malpractice failure mode: missed statutes of limitations, blown procedural response deadlines, lapsed contractual notice windows, and overdue regulatory/DSAR statutory clocks. **NEVER guess or compute a limitation period from memory alone** — verify the governing statutory rule for the exact jurisdiction, cause of action, and event date (`as_of`) through Project A, and flag every unverified or fact-dependent date explicitly for licensed counsel confirmation.

## 2. Six Tracked Deadline Categories (`DeadlineEntry.category`)
1. `statute_of_limitations`: Substantive limitation / prescription periods (`诉讼时效`, `Verjährung`, limitation of actions, labor arbitration periods, administrative appeal periods) AND statutory repose / exclusion periods (`除斥期间`, non-extendable cutoffs).
2. `court_filing`: Answers, appeals, motions, discovery cutoffs, arbitral response notices, enforcement deadlines.
3. `regulatory_response`: Agency subpoenas, dawn-raid production windows, breach notification clocks (e.g., GDPR 72-hour supervisory notification, sector breach timelines).
4. `dsar_clock`: Data-subject access/deletion statutory response windows (e.g., GDPR Art. 12 one-month + complexity extension rules, CCPA/CPRA 45-day clock, PIPL Arts. 45–50 timely response requirements).
5. `contract_renewal`: Auto-renewal opt-out / cancel-by dates, cure periods, warranty claim cutoffs, contractual notice-of-breach windows.
6. `legal_hold_refresh`: Custodian acknowledgment follow-ups and periodic hold re-certification clocks.

## 3. Jurisdiction-Verified Lookup Protocol (MCP + CLI Fallback)

### Step 1 — Strip Client Secrets Before Public Query (Guardrail G2)
Before invoking Project A on `workspace_scope: "public"`, strip ALL client names, counterparty names, matter IDs, and factual specifics. Pass ONLY abstract statutory concepts, jurisdiction IDs, and `as_of` dates (e.g., `"statute of limitations civil claims accrual"` or `"民法典 诉讼时效 期间 起算 中断"`).

### Step 2 — Retrieve & Pin Governing Statutory Text (Point-in-Time `as_of`)
- **MCP Invocation:**
  1. Call `legal_search` with `{ query: "<desensitized_statute_terms>", jurisdictions: ["<id>"], as_of: "<event_or_accrual_date>", workspace_scope: "public" }`.
  2. Call `legal_fetch` on candidate `work_id` / `fragment_id` to inspect verbatim statutory text — checking BOTH the general rule AND special shorter/longer rules (e.g., international sale of goods, labor disputes, tort vs. contract, government defendants, contractual shortening bars).
  3. Call `legal_history` with `{ work_id: "<work_id>", requested_date: "<event_date>" }` to check whether the limitation period was amended between the event date and today (transitional rules frequently alter running clocks!).
- **CLI Fallback (`--json`):**
  ```sh
  global-legal search --query "<desensitized_limitation_terms>" --jurisdictions "<id>" --as-of "<YYYY-MM-DD>" --workspace-scope public --json
  global-legal fetch --work-id "<work_id>" --fragment-id "<fragment_id>" --as-of "<YYYY-MM-DD>" --workspace-scope public --json
  global-legal history --work-id "<work_id>" --requested-date "<YYYY-MM-DD>" --json
  ```

### Step 3 — Separate Four Legal-Clock Variables (Never Conflate!)
For every computed deadline, explicitly document:
1. **Trigger / Accrual Event (`trigger_event_date`):** Occurrence date vs. discovery date (`知道或者应当知道` / discovery rule) vs. service/receipt date. **Always calculate the EARLIEST conservative date** as the primary malpractice-protective deadline if accrual is disputed!
2. **Base Statutory or Contractual Period:** Exact length + calendar vs. business-day vs. court-day counting rule + jurisdiction local time zone & public-holiday/weekend rollover rule.
3. **Tolling / Suspension / Interruption / Extension Factors:** Distinguish **prescription / limitation** (often subject to suspension `中止` or interruption `中断` / tolling) from **repose / exclusion periods** (`除斥期间` / jurisdictional appeal deadlines, which CANNOT be tolled or extended!).
4. **Verification Confidence (`DeadlineEntry.confidence`):**
   - `verified_statutory`: Exact verbatim statutory provision retrieved via Project A for the matching jurisdiction and `as_of` date, with zero unresolved local court-rule ambiguity.
   - `estimated_needs_counsel_confirmation`: Project A source is `access_blocked`, `current_only`, local court rules/holiday calendars are not in corpus, or accrual/tolling depends on disputed facts. **MUST prominently trigger human licensed-counsel verification.**

## 4. Malpractice-Critical Escalation Ladder & HITL Gate
Mark `malpractice_critical: true` on ALL statutes of limitations, court/arbitral filing cutoffs, statutory repose dates, regulatory breach clocks, and high-value contract cancel-by deadlines.
- **`<= 30 days` remaining (or already potentially expired):** Emit `RED_ALERT_DEADLINE` immediately; notify escalation approver per `PracticeProfile.escalation_matrix` (`sol_under_30d`, SLA `<= 2h`).
- **`<= 14 days` remaining:** **Fail-Closed Gate** — Matter Manager CANNOT proceed quietly without a named human owner acknowledging receipt and action plan.
- **Potentially Expired Limitation (`due_date < today`):** Flag `POTENTIALLY_TIME_BARRED` immediately; forbid drafting a complaint pretending the claim is timely; analyze only verified tolling/interruption/revival exceptions if factually supported, and escalate immediately to supervising counsel + `L4/opposing-counsel-review`.
- **HITL Requirement (`hitl_gate_required: true`):** Any reliance on a computed filing deadline, tolling agreement, extension stipulation, or waiver of a contractual/statutory clock requires explicit licensed human counsel sign-off before execution or client communication.

## 5. Output & Checklist Verification
Emit `DeadlineEntry[]` and the human-readable `DeadlineRegister` using `templates/output-template.md`, and pass every check in `checklists/checklist.md`.
