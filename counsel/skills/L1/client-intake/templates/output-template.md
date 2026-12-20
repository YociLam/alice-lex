# Client Intake Packet (`IntakePacket`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> This intake summary organizes raw facts for supervising counsel and downstream conflict/deadline screening. It is not legal advice and does not create an attorney-client relationship.

## 1. Matter Metadata & Scope
- **Provisional Matter ID:** `private:matter-<id>` (Status: `intake_pending`)
- **Intake Date (UTC):** `<YYYY-MM-DDTHH:MM:SSZ>`
- **Candidate Jurisdiction(s):** `<jurisdiction_ids or UNRESOLVED_NEEDS_CONFIRMATION>`
- **Legal Tradition(s):** `<common_law | civil_law | mixed | international_treaty>`
- **Privacy Tier Applied:** `<1 | 2>` (`privileged: true`)

## 2. Entities Extracted for Mandatory Conflict Screen (G1)
- **Client Entities:** `<legal names, DBAs, individuals>`
- **Adverse / Counterparty Entities:** `<legal names, individuals, opposing counsel if known>`
- **Related Parties / Affiliates / Custodians:** `<parents, subsidiaries, guarantors, witnesses>`

## 3. Raw Chronological Fact Record (First-Hand vs. Unverified)

| Date / Window | Actor(s) | Raw Fact / Event (Uncoached) | Source / Record Type | Evidentiary Status (`first_hand` / `documentary` / `second_hand` / `unverified`) |
|---|---|---|---|---|
| `<YYYY-MM-DD>` | `<actor>` | `<raw observation>` | `<contract / email / verbal>` | `<status>` |

## 4. Client Objectives, Constraints & Adverse Facts
- **Primary Goals (Ranked):** `<1, 2, 3>`
- **Commercial / Reputational / Budget Constraints:** `<constraints>`
- **Known Adverse Facts / Counter-Narrative:** `<facts that cut against client>`

## 5. Cognitive-Bias Defense Log
- **Availability Check:** `<baseline documents requested>`
- **Anchoring Check:** `<user legal labels/figures separated from raw facts>`
- **Confirmation-Bias Check:** `<disconfirming questions asked>`
- **Satisficing Check:** `<adjacent legal issues flagged>`
- **Overconfidence Check:** `<items routed to MissingFactsRegister>`

## 6. Mandatory "Three Catastrophes" Scan Result
1. **Conflict of Interest Status:** `PENDING_MANDATORY_CONFLICT_CHECK` (Handoff → `L1/conflict-check`)
2. **Imminent Deadline / Statute of Limitations Alert:** `<NONE_IDENTIFIED | IMMINENT_DEADLINE_ALERT — details>` (Handoff → `L1/deadline-management`)
3. **Emergency Protective Action & Preservation:** `<NONE | LEGAL_HOLD_URGENT | IMMEDIATE_COUNSEL_ESCALATION>`

### Immediate "Do / Do NOT Do" Restraint List
- **DO IMMEDIATELY:** Preserve all originals, messages, metadata, and logs; suspend auto-deletion; gather missing documents listed below.
- **DO NOT DO:** Do not delete, alter, or backdate records; do not sign waivers or admissions before counsel review; do not contact represented opposing parties or coach non-party witnesses (note civil-law restrictions if applicable).

## 7. Missing Facts Register (Initial)
1. `<Missing fact / unreviewed document 1>`
2. `<Missing fact / unreviewed document 2>`

## 8. Disclosure Header (G6)
- **Applicable Jurisdictions:** `<list or pending confirmation>`
- **Research `as_of` Date:** `N/A — Intake Phase (Zero Legal Research Performed Yet)`
- **Citation Verification Summary:** `0 cited (facts-before-law discipline enforced)`
- **Ethics Profiles Pending Check:** `<profiles from PracticeProfile>`
- **Open Verification Items for Supervising Counsel:** `<conflict clearance, urgent deadlines, privilege scope>`
