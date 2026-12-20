---
name: legal-opinion-qa
tier: L4
version: 1.0.0
owner_role: ethics_qa
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_verify_citations, legal_build_evidence_pack]
cli_fallback_commands: ["global-legal verify-citations --items-file <final-citations.json> --workspace-scope <scope> --json", "global-legal build-evidence-pack --topic <final_qa_pack> --workspace-scope private:matter-<id> --as-of <YYYY-MM-DD> --json"]
hitl_gate_required: true
reads_practice_profile: true
description: "Execute the independent Ethics & QA unoverridable final veto gate auditing all six hard guardrails (G1-G6), separated 4-jurisdiction ethics compliance, zero fabricated or tampered citations via Project A 6-axis verification, Red Team ledger closure, and HITL scope_hash integrity before external release."
---

# L4 Legal Opinion QA & Independent Ethics Final Veto Gate

## 1. Operational Purpose
Serve as the **last, independent, unoverridable quality and legal-ethics firewall** before any legal opinion, contract redline, executive decision memo, or court/regulator filing exits the virtual law firm for human attorney sign-off or client delivery. Neither `Managing Partner` nor any Practice Group may waive or override an `Ethics & QA` **FAIL** verdict.

## 2. Unoverridable Veto Authority & Three Possible Verdicts
Emit strictly ONE of three deterministic verdicts:
1. **`PASS_READY_FOR_HITL_APPROVAL`:** Every G1–G6 gate, 6-axis citation audit (`unresolved_or_mismatch === 0`), 4-jurisdiction ethics check, Red Team closure check, and CREAC structural check passed. Compute exact `scope_hash = sha256(final_artifact_bytes)` and transition matter to `awaiting_hitl_approval` (or `approved_for_delivery` ONLY for pure internal research where `hitl_gate_required === false`).
2. **`FAIL_REMEDIATION_REQUIRED`:** One or more substantive, evidentiary, citation, Red Team, or G6 disclosure defects remain. Return the artifact to `active_drafting` with exact line/item remediation orders.
3. **`BLOCKED_ETHICS_VIOLATION`:** Hard violation of G1 (unscreened/blocked conflict), G2 (PII egress or cross-matter leak), G3 (`ERR_PRIVACY_TIER_VIOLATION`), G4 (attempt to transmit externally without valid `scope_hash` HITL attestation or post-approval tampering), G5 (lawyer impersonation / fabricated credentials), or crime/fraud boundary. Freeze execution immediately and trigger escalation per `PracticeProfile.escalation_matrix`.

## 3. Seven-Point Independent QA & G1–G6 Audit Protocol

### Audit 1 — Hard Guardrails G1–G3 (Conflict, Isolation & Privacy Floor)
- **G1 (Conflict Clearance):** Verify a current `ConflictCheckRecord` exists for ALL entities appearing in the final draft (including late-discovered affiliates!) with `status === "cleared"` OR `waiver_required` + verified human `reviewer_attestation.waiver_ref`. Missing or stale conflict check → **`BLOCKED_ETHICS_VIOLATION`**.
- **G2 (Workspace Isolation & Zero Public PII Egress):** Confirm all private drafts/exhibits stayed strictly in `workspace_scope = "private:matter-<id>"` and audit logs confirm zero client/counterparty/matter identifiers leaked into Project A `"public"` queries.
- **G3 (Privacy Tier Floor):** Confirm runtime tier honored `PracticeProfile.default_privacy_tier_floor` and matter `privileged: true` constraints (`<= Tier 2` / authorized Tier 3; zero Tier 4–5 exposure for privileged/PIPL/GDPR data). Any floor breach → **`BLOCKED_ETHICS_VIOLATION` (`ERR_PRIVACY_TIER_VIOLATION`)**.

### Audit 2 — Independent 6-Axis Citation Sweep via Project A (MCP + CLI Fallback)
**NEVER trust Blue Team's self-reported citation check!** Independently extract EVERY authority and quotation from the final draft and run Project A `legal_verify_citations` + `legal_build_evidence_pack`:
- **MCP Invocation:**
  1. `legal_verify_citations({ items: [<all_citations_with_verbatim_quotes_and_dates>], workspace_scope: "<scope>" })`
  2. `legal_build_evidence_pack({ query_or_topic: "<qa_pack_slug>", fragment_ids: ["<verified_ids>"], as_of: "<YYYY-MM-DD>", workspace_scope: "private:matter-<id>" })`
- **CLI Fallback (`--json`):**
  ```sh
  global-legal verify-citations --items-file "<final-citations.json>" --workspace-scope "<scope>" --json
  global-legal build-evidence-pack --topic "<qa_pack_slug>" --workspace-scope "private:matter-<id>" --as-of "<YYYY-MM-DD>" --json
  ```
- **Hard Rules:**
  - Verify all **6 axes** separately (zero boolean collapse!).
  - ANY `citation_resolved: unresolved/ambiguous` OR `quotation_matches_recorded_text: mismatch` OR `wiki://` primary authority citation on a formal deliverable → **Automatic Unoverridable `FAIL_REMEDIATION_REQUIRED`** (or `BLOCKED_ETHICS_VIOLATION` if knowingly fabricated).
  - Verify Axes 5 (`proposition_supported`) and 6 (`applicability_to_facts`) carry explicit evidence traces and do not omit disabling statutory provisos.

### Audit 3 — Separated Four-Jurisdiction Ethics Verification
Load ONLY the ethics profiles matching the matter's actual jurisdiction(s) — **NEVER apply US ABA rules blindly to CN/UK/EU matters**, and enforce the **strictest applicable standard** on cross-border matters:
- **`us_aba`:** ABA Rules `1.1`, `1.6`, `1.7/1.9`, `2.1`, `3.3`, `5.1/5.3`, `5.5` + **ABA Formal Opinion 512** (AI supervision, zero hallucinated tribunal authorities, confidentiality consent, reasonable billing notice).
- **`cn_prc_lawyer_law`:** PRC Law on Lawyers Arts. `13`, `38`, `39`, `40`, `55`, ACLA Conduct Rules, Data Security Law & **PIPL** cross-border data transfer restrictions.
- **`uk_sra`:** SRA Principles 1–7, Code Paras `1.4`, `3.2–3.5`, `6.1–6.5`, Legal Services Act 2007 reserved legal activities, UK GDPR.
- **`eu_ccbe_gdpr`:** CCBE Arts. `2.3`, `3.1.3`, `3.2`, `4.4`, GDPR Arts. `28/32/44+`, and explicit ***Akzo Nobel* (C-550/07)** warning whenever EU competition/regulatory work touches in-house counsel communications!

### Audit 4 — Red Team Hash-Chain & Substantive Closure Audit
Inspect the append-only Red Team ledger (`L4/opposing-counsel-review`, `L4/judicial-perspective-review`, `L4/evidence-sufficiency`):
- Verify SHA-256 `row_hash` chain continuity (`prev_hash` → `row_hash`) for tamper detection.
- Confirm every `struck` claim was withdrawn (or explicitly escalated as a non-viable risk, NEVER advocated as valid!).
- Confirm every `needs_fix` finding received a **substantive legal/factual cure** (reject cosmetic prose softening!) and every dispositive `critical_gap` in Model 1 Evidence Matrix is either cured or explicitly flagged as blocking affirmative assertion.

### Audit 5 — Guardrail G5 Anti-Impersonation & Credential Integrity Scan
Scan 100% of the final text deterministically to confirm:
- Mandatory presence of `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`;
- **ZERO** self-identification as a licensed lawyer, law firm, solicitor, barrister, advocate, or `执业律师`;
- **ZERO** fabricated bar numbers, `执业证号`, court admission stamps, or false certifications ("Reviewed & signed by licensed counsel") before actual human HITL sign-off.

### Audit 6 — Guardrail G6 Formal Opinion Disclosure Header & CREAC Integrity Audit
Confirm ALL 6 mandatory disclosure fields are non-empty, accurate, and internally consistent with the body of the draft:
1. Applicable jurisdiction(s) & legal tradition(s);
2. Explicit factual assumptions & `MissingFactsRegister` items affecting conclusions;
3. Research `as_of` date(s);
4. Segregated 6-axis citation verification summary (`total_cited`, `all_deterministic_axes_passed`, `partial_or_caveated`, `unresolved_or_mismatch`);
5. Ethics profiles checked;
6. Concrete open verification items for supervising human licensed counsel.
Confirm CREAC coherence (no `cryptic` leaps, calibrated depth, Predictive vs. Persuasive discipline intact).

### Audit 7 — Guardrail G4 Mandatory HITL `scope_hash` Release Lock
- Compute `scope_hash = sha256(exact_final_artifact_bytes)`.
- For ANY external action (`external_client_delivery`, `counterparty_redline`, `court_or_regulator_filing`, `contract_execution`): lock the matter in `awaiting_hitl_approval` requiring human `approved_by_human_id`, `approved_at`, and exact `scope_hash` match.
- Verify the **1-Byte Tamper Rule**: if ANY byte of the deliverable changes after human approval, `sha256(artifact) !== approval_gate.scope_hash` **automatically invalidates the approval token** and mandates re-running `L4/legal-opinion-qa` + fresh human sign-off!

Emit the formal `EthicsQaCertificate` using `templates/output-template.md` and pass `checklists/checklist.md`.
