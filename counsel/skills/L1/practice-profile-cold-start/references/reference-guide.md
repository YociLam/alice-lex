# Practice Profile Cold-Start Reference Guide

## 1. Persona Default Profiles

| Field | `in_house` | `law_firm` | `legal_aid_clinic` |
|---|---|---|---|
| **Primary Stakeholders** | General Counsel, Business Units, Board | External Clients, Supervising Partners | Unrepresented Individuals, Clinic Supervisors |
| **Default `default_privacy_tier_floor`** | `2` (VPC/Private ZDR) | `2` (or `1` for sensitive disputes) | `2` for personal intake, `3` for anonymous public lookup |
| **Default `risk_posture`** | `commercial_pragmatic` or `balanced` | `balanced` or `conservative` | `conservative` (protective of vulnerable party) |
| **Conflict Registry Scope** | Intra-group entities, subsidiaries, key vendors, board affiliates | Current clients, former clients, adverse parties, affiliated groups | Adverse party & opposing-clinic representation checks |
| **Mandatory External Delivery Gate** | G4 HITL sign-off by internal counsel | G4 HITL sign-off by licensed supervising attorney | Prominent non-representation notice + referral to licensed free legal aid |

## 2. Jurisdiction-to-Ethics Profile Mapping

| Jurisdiction IDs | Required Ethics Profile | Key Non-Negotiable Constraints |
|---|---|---|
| `us-federal`, `us-*` | `us_aba` | ABA Rules 1.1, 1.6, 1.7, 1.9, 3.3, 5.1, 5.3 + ABA Formal Opinion 512 (informed client consent for non-ZDR AI, verification of all outputs, candor to tribunal, reasonable fees). |
| `cn-mainland` | `cn_prc_lawyer_law` | PRC Law on Lawyers Arts. 13, 38, 39, 40, 55; strict ban on unlicensed practice; state/trade secret & privacy duty; ban on dual representation; PIPL/DSL cross-border transfer restrictions. |
| `uk-national`, `uk-*` | `uk_sra` | SRA Principles 1–7; Code Paras 1.4 (no misleading), 3.2–3.5 (supervision), 6.1–6.5 (absolute bar on own-interest conflict + confidentiality); Legal Services Act 2007 reserved activities; UK GDPR. |
| `eu-union`, `de-federal`, `fr-national`, etc. | `eu_ccbe_gdpr` | CCBE Arts. 2.3 (timeless professional secrecy), 3.1.3, 3.2, 4.4; GDPR Arts. 28, 32, 44–49; *Akzo Nobel* (C-550/07) in-house counsel LPP exclusion in EU competition investigations. |

## 3. Privacy Tier Reference Scale

| Tier | Infrastructure Class | Allowed Workloads | Blocked Workloads |
|---|---|---|---|
| **1** | Local air-gapped runtime (zero egress) | All matters including state secrets, criminal defense, ultra-sensitive M&A | None |
| **2** | Private VPC / dedicated ZDR tenant in compliant region | Privileged client matters, CN PIPL / EU GDPR personal data, contract redlines | Air-gap-mandated matters |
| **3** | Enterprise API with signed DPA & ZDR | Non-sensitive commercial research, anonymized triage, enterprise-approved reviews | Air-gap / strict sovereign-residency matters |
| **4** | Standard commercial API | Desensitized public statutory research ONLY | **ALL** `privileged: true` private matters (`ERR_PRIVACY_TIER_VIOLATION`) |
| **5** | Free / consumer / training-enabled endpoint | Public educational queries with zero client data | **ALL** client, matter, or non-public work (`ERR_PRIVACY_TIER_VIOLATION` / exit 43) |
