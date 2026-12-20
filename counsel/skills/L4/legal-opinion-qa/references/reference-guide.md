# Independent Ethics & QA Final Gate Reference Guide

## 1. Six Hard System Guardrails (G1–G6) Audit Map

| Guardrail | Automated / Deterministic Failure Condition | Mandatory QA Verdict |
|---|---|---|
| **G1 — Conflict Gate** | Missing `ConflictCheckRecord`, `status === "blocked"`, unattested `waiver_required`, or newly introduced unscreened entity in draft | `BLOCKED_ETHICS_VIOLATION` |
| **G2 — Private Isolation** | Client/counterparty/matter identifiers leaked in `"public"` Project A query, or cross-matter data imported from another `private:matter-*` | `BLOCKED_ETHICS_VIOLATION` |
| **G3 — Privacy Tier Floor** | Privileged / PIPL / GDPR matter routed through Tier 4 or Tier 5 endpoint (`ERR_PRIVACY_TIER_VIOLATION` / exit 43) | `BLOCKED_ETHICS_VIOLATION` |
| **G4 — HITL `scope_hash` Lock** | Attempt to dispatch externally without human attestation OR `sha256(final_bytes) !== approved_scope_hash` (even 1-byte post-approval edit!) | `BLOCKED_ETHICS_VIOLATION` |
| **G5 — Anti-Impersonation** | Missing `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, or presence of fake `Esq.` / `Bar #` / `执业证号` / premature "Approved by Counsel" claim | `BLOCKED_ETHICS_VIOLATION` |
| **G6 — Formal Disclosure Header** | Missing or inaccurate jurisdiction, `as_of` date, factual assumptions, missing facts, segregated 6-axis citation counts, ethics profiles, or open verification items | `FAIL_REMEDIATION_REQUIRED` |

## 2. Four-Jurisdiction Ethics Compliance Quick-Audit Table

| Profile ID | Must-Verify Ethics Checkpoints |
|---|---|
| `us_aba` | ABA Rules `1.1`, `1.6`, `1.7/1.9`, `3.3`, `5.1/5.3`, `5.5` + Formal Opinion 512 (zero hallucinated tribunal cites; informed confidentiality consent; supervising lawyer verification; no phantom AI billing). |
| `cn_prc_lawyer_law` | PRC Law on Lawyers Arts. `13` (qualification), `38` (state/trade secrets & privacy), `39` (dual-agency conflict ban), `40` (no fabricated evidence/disruption), `55` (unlicensed practice ban) + DSL / PIPL outbound transfer limits. |
| `uk_sra` | SRA Principles `1–7`; Code Paras `1.4` (no misleading court/client), `3.2–3.5` (supervision), `6.1` (absolute own-interest bar), `6.2–6.5` (conflicts & confidentiality); Legal Services Act 2007 reserved activities; UK GDPR. |
| `eu_ccbe_gdpr` | CCBE Arts. `2.3` (timeless secrecy), `3.1.3` (competence), `3.2` (conflicts), `4.4` (candor); GDPR Arts. `28/32/44+`; ***Akzo Nobel* (C-550/07)** warning for in-house counsel privilege limits in EU competition proceedings. |
