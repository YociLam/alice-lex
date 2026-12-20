# Practice Profile Deliverable Template (`PRACTICE_PROFILE.md`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> This profile configures AI-assisted legal workflow governance. It does not constitute legal advice or establish an attorney-client relationship. Supervising licensed counsel remains responsible for jurisdiction compliance and external sign-off.

## 1. Machine-Readable Profile (`profile.yaml`)

```yaml
profile_version: "1.0.0"
persona: "<in_house | law_firm | legal_aid_clinic>"
organization_name: "<Organization or Practice Name>"
primary_jurisdictions:
  - "<jurisdiction_id_1>"
active_ethics_profiles:
  - "<us_aba | cn_prc_lawyer_law | uk_sra | eu_ccbe_gdpr>"
default_privacy_tier_floor: 2
risk_posture: "<conservative | balanced | commercial_pragmatic>"
citation_style: "<jurisdiction_native | bluebook | oscola | cn_court_standard>"
supervising_attorney_required: true
house_playbooks:
  - "<relative/path/to/playbook.md>"
escalation_matrix:
  - trigger: "conflict_hit"
    approver_role: "<Ethics Partner / General Counsel>"
    sla_hours: 4
  - trigger: "sol_under_30d"
    approver_role: "<Litigation Lead / Supervising Attorney>"
    sla_hours: 2
  - trigger: "criminal_or_regulatory_exposure"
    approver_role: "<General Counsel / Managing Partner>"
    sla_hours: 1
  - trigger: "privacy_tier_violation"
    approver_role: "<Data Protection Officer / Security Lead>"
    sla_hours: 1
```

## 2. Project A Coverage Audit (`legal_capabilities`)

| Jurisdiction ID | Registered Sources | Live / Fixture Verified | Blocked / Unverified Caveats |
|---|---|---|---|
| `<jurisdiction_id>` | `<count>` | `<source_ids>` | `<caveats or None>` |

## 3. Governance & Operational Summary
- **Ethics Profiles Active:** `<list + cross-border strictest-rule note>`
- **Privacy Floor & Sovereignty Notes:** `<Tier floor + PIPL/GDPR/Akzo Nobel reminders where applicable>`
- **Citation & Drafting Conventions:** `<style, language defaults, preferred memo format>`
- **Seed-Document Structural Takeaways (Zero PII):** `<sanitized preferences only>`

## 4. Disclosure & Open Verification Block (G6)
- **Generated / Verified At:** `<ISO-8601 UTC>`
- **Local Counsel Ethics Rules Requiring Manual Confirmation:** `<jurisdictions outside the 4 built-in profiles, or None>`
- **HITL Status:** `not_required_internal_research` (internal configuration — review by supervising counsel recommended before production matter activation)
