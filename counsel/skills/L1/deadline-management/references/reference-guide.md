# Deadline & Limitation Management Reference Guide

## 1. Common Cross-Jurisdiction Clock Traps to Verify via Project A
*(Always verify exact current/as-of verbatim text via Project A `legal_search` + `legal_fetch` + `legal_history` — never rely on memory alone!)*

| Legal System | Trap Category | Why Practitioners Get Burned |
|---|---|---|
| **Mainland China (`cn-mainland`)** | General 3-year civil limitation vs. special periods (`民法典` Arts. 188–199; CISG / international goods 4 years; labor arbitration 1 year; administrative litigation 6 months) | Confusing **limitation (`诉讼时效`)** (interruptible via documented demand) with **exclusion period (`除斥期间`)** (e.g., rescission/revocation cutoffs that CANNOT be interrupted or suspended), or forgetting the 20-year long-stop ceiling. |
| **United States (`us-*`)** | Federal vs. State borrowing statutes, choice-of-law procedural classification, government-tort presentment clocks | A contract choosing Delaware law may still apply the forum state's shorter statute of limitations or borrowing statute; claims against government agencies often require administrative notice within 60–180 days. |
| **United Kingdom (`uk-national`)** | Limitation Act 1980 (simple contract 6y vs. deeds 12y vs. personal injury 3y) & Employment Tribunal 3-month-minus-1-day rule | Missing ACAS Early Conciliation clock stops/starts or treating a standard commercial contract as a deed. |
| **Germany / EU (`de-federal`, `eu-union`)** | Year-end accrual rule (`BGB § 199` *Ultimoverjährung* — 3-year regular period starts at end of the calendar year of knowledge!) vs. GDPR Art. 12 1-month DSAR & Art. 33 72-hour breach clocks | Misapplying year-end accrual to special claim categories (e.g., warranty defects `BGB § 438` running from delivery rather than year-end) or miscounting GDPR calendar months across varying month lengths. |

## 2. Conservative Counting Discipline
1. **Calendar Days vs. Court/Business Days:** Always verify jurisdiction-specific procedural rules (e.g., whether the triggering day is Day 0, whether intermediate weekends count, and how local public holidays affect expiration).
2. **Time Zone Anchor:** Always tie every deadline to the **forum / regulator / governing-contract time zone**, NOT the lawyer's or server's local clock.
3. **Internal Buffer Rule:** For every `malpractice_critical: true` deadline, automatically schedule three advance reminders: **T-30 days** (strategy/evidence check), **T-14 days** (drafting freeze & Red Team), and **T-3 business days** (final HITL sign-off & submission buffer).
