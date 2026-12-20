# Fail-Closed Checklist — Contract Review (`L3`)

Every `BLOCK` item must pass before the redline matrix leaves drafting for Red Team, QA, and HITL approval.

- [ ] **[BLOCK] Conflict Check & Private Workspace Confirmed (G1/G2):** Contract lives strictly in `workspace_scope = "private:matter-<id>"` at `minimum_privacy_tier <= 2` after conflict clearance.
- [ ] **[BLOCK] Zero Counterparty/Client Leakage to Public Search (G2):** Every Project A `"public"` query for mandatory statutory audits was 100% stripped of party names, product names, prices, and confidential contract excerpts.
- [ ] **[BLOCK] Operative Text & Amendment Lineage Verified:** Every reviewed issue cites exact section/clause numbers and verbatim quoted operative text (including reconstructed Base + Amendments 1..N lineage if amended).
- [ ] **[BLOCK] Mandatory Statutory Prohibition Audit Completed:** Governing-law mandatory limits (invalid standard clauses, non-excludable liability, disguised non-competes, mandatory DPA terms) were verified via Project A (`legal_search` + `legal_fetch` + 6-axis `legal_verify_citations`), never asserted from memory.
- [ ] **[BLOCK] 3-Tier Preferred / Fallback / Walk-Away Matrix Complete:** Every `YELLOW` and `RED` issue provides crisp deontic replacement language for Preferred, Fallback, and explicit Walk-Away escalation trigger aligned with `PracticeProfile`.
- [ ] **[BLOCK] Contractual Clocks Exported to `L1/deadline-management`:** Auto-renewal cancel-by windows, cure periods, notice deadlines, and breach-reporting clocks are explicitly extracted and registered.
- [ ] **[BLOCK] G4 HITL Lock Enforced:** External transmission of redlines or signature-ready drafts is locked in `awaiting_hitl_approval` pending supervising human counsel `scope_hash` sign-off.
- [ ] **[BLOCK] G5/G6 Disclosure Header Present:** Output includes `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`, governing law, `as_of` date, 6-axis citation summary, and open verification items.
