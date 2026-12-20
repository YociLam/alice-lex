# Matter Management & Lifecycle Reference Guide

## 1. Canonical 9-State Matter Lifecycle Machine

| State | Allowed Transitions | Active R6 Tool Surface | Exit Prerequisite |
|---|---|---|---|
| `intake_pending` | `conflict_blocked`, `active_research` | Intake, Conflict Check, Deadline Register | Valid `ConflictCheckRecord` (`cleared` or attested `waiver_required`) |
| `conflict_blocked` | `closed_archived` (declined) | Declination notice only | Neutral declination issued without leaking other-client secrets |
| `active_research` | `active_drafting`, `conflict_blocked` (R5) | Desensitized `"public"` Project A reads + `"private:matter-<id>"` local reads | Core authorities fetched, `as_of` dates locked, `MissingFactsRegister` populated |
| `active_drafting` | `red_team_review`, `active_research` | Private workspace drafting + `legal_build_evidence_pack` | Complete working draft + Citation Ledger |
| `red_team_review` | `active_drafting` (remediation), `ethics_qa_gate` | Read-only on draft + Project A + append-only `red-team-ledger.jsonl` | All `struck` dropped & `needs_fix` cured (or R4 cap reached with explicit risk escalation) |
| `ethics_qa_gate` | `active_drafting` (FAIL), `awaiting_hitl_approval` (PASS), `approved_for_delivery` (internal-only) | Independent `legal_verify_citations` + G1–G6 validator | Unoverridable `Ethics & QA` PASS certificate |
| `awaiting_hitl_approval` | `approved_for_delivery`, `active_drafting` (edits) | External send/filing tools **LOCKED** | Human attestation signing exact `scope_hash = sha256(artifact)` |
| `approved_for_delivery` | `closed_archived` | Approved artifact delivery only (1-byte change invalidates token!) | Delivery confirmed & archived |
| `closed_archived` | *(terminal)* | Read-only archive retention | Retention & Legal Hold release audit logged |

## 2. Dynamic Selective Practice-Group Selection Matrix

| Matter Archetype | Complexity Tier | Selected Practice Groups (Only!) | Explicitly Excluded |
|---|---|---|---|
| Tenant unilateral rent increase (citizen) | Tier 0 | `commercial_contracts` (inline via `legal-aid-triage`) | All other 9 groups |
| Vendor SaaS MSA + DPA review | Tier 1 | `commercial_contracts`, `privacy_data` (only if DPA included) | Criminal, Tax, M&A, Litigation, Employment, IP (unless bespoke license) |
| Cross-border M&A acquisition | Tier 2–3 | `corporate_ma` (Lead) + `tax_finance` + `employment_labor` + `international_cross_border` | Criminal (unless compliance red flag), Litigation (unless active suit) |
| EU + US + CN regulatory/competition inquiry | Tier 3 | `regulatory_admin` (Lead) + `privacy_data` + `international_cross_border` | M&A, Commercial, IP, Employment, Tax |

## 3. Cross-Team Synthesis Rules
1. **Single Source of Factual Truth:** Never allow two practice groups to rely on contradictory dates or assumed contract terms; resolve conflicts against `FactTimeline` and log remaining uncertainty in `MissingFactsRegister`.
2. **Surface Inter-Group Trade-Offs Explicitly:** When Tax optimization conflicts with Employment classification or Privacy data localization, present the tension transparently in the Matter Briefing rather than smoothing it over.
3. **Preserve Strictest Ethics & Privilege Caveat:** Cross-border matters must prominently display the weakest privilege link (e.g., EU *Akzo Nobel* exclusion of in-house counsel LPP in European Commission antitrust proceedings).
