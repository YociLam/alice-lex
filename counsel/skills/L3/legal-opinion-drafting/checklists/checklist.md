# Fail-Closed Checklist — Legal Opinion Drafting (`L3`)

Every `BLOCK` gate must pass before routing the draft to L4 Red Team and Ethics & QA.

- [ ] **[BLOCK] Mode Explicitly Selected & Maintained:** Draft is strictly Predictive (`office_memo` / `client_advice_letter`) OR Persuasive (`persuasive_brief` / `arbitral_memorial`) — never an incoherent hybrid; persuasive drafts state procedural posture and standard of review up front.
- [ ] **[BLOCK] CREAC Structure & Calibrated Depth Enforced:** Every disputed/dispositive issue follows full CREAC (`comprehensive` depth) with zero `cryptic` logical leaps and explicit probative topic sentences.
- [ ] **[BLOCK] Proactive Counter-Analysis & Adverse Authority Included:** Strongest opposing statutory readings, provisos, and adverse precedents are confronted candidly (candor duties under ABA Rule 3.3 / PRC Lawyer Law Art. 40 / SRA Para 1.4 / CCBE Art. 4.4).
- [ ] **[BLOCK] 100% Project A 6-Axis Verification Executed:** Every cited authority was verified via `legal_verify_citations` (MCP or CLI fallback); `unresolved_or_mismatch === 0` for formal opinions/briefs, and all 6 axes are preserved separately.
- [ ] **[BLOCK] Reproducible Evidence Pack Built:** `legal_build_evidence_pack` executed in `private:matter-<id>` and `reproducibility_hash` + `coverage_gaps` recorded verbatim in the header.
- [ ] **[BLOCK] Zero Anti-Impersonation Violations (G5):** Draft carries `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, zero attorney signatures (`Esq.`, `执业律师`), zero fabricated bar numbers, and zero false human-approval claims.
- [ ] **[BLOCK] Complete G6 Disclosure Header Present:** All 6 required disclosure fields (jurisdictions/traditions, `as_of` date, factual assumptions & missing facts, 6-axis citation counts, ethics profiles checked, open verification items) are non-empty and accurate.
- [ ] **[BLOCK] Red Team + QA + HITL Lock Queued (G4):** Draft is explicitly marked `pending_red_team_and_qa` and locked from external delivery/filing until `L4/legal-opinion-qa` PASS and human `scope_hash` sign-off.
