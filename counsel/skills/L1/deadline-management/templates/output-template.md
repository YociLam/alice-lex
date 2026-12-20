# Matter Deadline Register (`DeadlineEntry[]`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Deadline calculations are preliminary governance aids. All statutory limitation, court filing, regulatory, and contractual notice dates MUST be independently verified and calendared by supervising licensed counsel in the governing jurisdiction.

## 1. Machine-Readable Deadline Entries

```json
[
  {
    "deadline_id": "dl-<matter_id>-01",
    "matter_id": "<matter_id>",
    "category": "<statute_of_limitations | court_filing | regulatory_response | contract_renewal | dsar_clock | legal_hold_refresh>",
    "jurisdiction": "<jurisdiction_id>",
    "governing_authority_ref": "<Project A work_id / fragment_id or null>",
    "trigger_event_date": "<YYYY-MM-DD>",
    "due_date": "<YYYY-MM-DD>",
    "timezone": "<IANA Timezone of Forum/Regulator>",
    "confidence": "<verified_statutory | estimated_needs_counsel_confirmation>",
    "malpractice_critical": true,
    "owner": "<Named Human Counsel / Role>",
    "status": "<open | satisfied | extended | missed_escalated>"
  }
]
```

## 2. Human-Readable Deadline Control Table

| ID | Category | Jurisdiction & Time Zone | Trigger Event & Accrual Rule | Governing Authority (`work_id` / `fragment_id` / `as_of`) | Conservative Due Date | Nature (`Limitation` vs `Non-Extendable Repose`) | Confidence | Alert Status | Internal Buffers (`T-30 / T-14 / T-3`) |
|---|---|---|---|---|---|---|---|---|---|
| `dl-01` | `<cat>` | `<jur / tz>` | `<date + basis>` | `<ref or GAP>` | `<YYYY-MM-DD>` | `<type>` | `<verified/estimated>` | `<OK / RED_ALERT / POTENTIALLY_TIME_BARRED>` | `<dates>` |

## 3. Tolling, Suspension, Interruption & Transitional Amendments Analysis
- **Historical Amendments (`legal_history` check):** `<effective date changes between trigger date and today>`
- **Potential Tolling / Interruption Grounds (Fact-Dependent):** `<e.g., documented demand notice, written acknowledgment, statutory stay — flag missing evidence>`
- **Non-Extendable Cutoffs Warning:** `<explicit list of exclusion/repose/jurisdictional deadlines that CANNOT be extended by party agreement>`

## 4. Formal Disclosure Header (G6)
- **Applicable Jurisdictions & Legal Traditions:** `<list>`
- **Research `as_of` Date(s):** `<YYYY-MM-DD>`
- **Factual Assumptions & Missing Dates:** `<exact accrual, service, or contract-clause facts still unverified>`
- **Project A Coverage Gaps / Local Court Rules Not in Corpus:** `<sources_not_searched, local holiday calendars, court standing orders>`
- **Ethics Profiles Checked:** `<profiles>`
- **HITL Approval Status:** `pending_attorney_approval` (Supervising licensed counsel MUST verify before relying on any filing or notice date)
