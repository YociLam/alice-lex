# Fail-Closed Checklist — Legal Citation Check (`L2`)

Every `BLOCK` gate is non-negotiable. Zero collapsed booleans permitted.

- [ ] **[BLOCK] 100% Read-vs-Cited Ledger Reconciliation:** Every citation in the draft appears in `CitationLedger`; zero `UNREAD_PHANTOM_CITATION` entries remain unverified.
- [ ] **[BLOCK] Project A `legal_verify_citations` Executed on Every Cited Item:** Batch verification (MCP or `global-legal verify-citations --json`) completed for 100% of cited primary authorities.
- [ ] **[BLOCK] Six Axes Reported Separately (Zero Boolean Collapse):** Output reports `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported`, and `applicability_to_facts` individually for EVERY item.
- [ ] **[BLOCK] Zero `mismatch` Quotations:** Any `quotation_matches_recorded_text: mismatch` (including dropped qualifiers or 1-word alterations) forces `HARD FAIL` until repaired verbatim from `legal_fetch`.
- [ ] **[BLOCK] Zero `unresolved` or Fabricated Citations on Formal Deliverables:** Any `unresolved` or `ambiguous` citation forces `HARD FAIL` on formal filings, client opinions, and external letters.
- [ ] **[BLOCK] Analytical Axes 5 & 6 Explicitly Substantiated:** Neither `proposition_supported` nor `applicability_to_facts` is left falsely labelled `"verified"` by Project A; each carries an explicit counsel evidence trace checking provisos and factual scope.
- [ ] **[BLOCK] Negative Treatment & `text_authority` Verified:** No `repealed`, `superseded_no_longer_referenced` (`不再参照`), `publisher_summary`, or `wiki://` (`generated_explanation`) text is cited as active primary law.
- [ ] **[BLOCK] G6 Citation Summary Populated Accurately:** Aggregate counts (`total_cited`, `all_deterministic_axes_passed`, `partial_or_caveated`, `unresolved_or_mismatch`) match the item-by-item ledger exactly.
