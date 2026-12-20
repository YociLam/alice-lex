# Fail-Closed Checklist — Statutory Research (`L2`)

All `BLOCK` items must pass before an `AuthorityBrief` is handed off to L3 drafting or L4 Red Team review.

- [ ] **[BLOCK] Zero Client-Fact Egress (G2):** Every `legal_search` / `legal_fetch` call on `workspace_scope: "public"` was stripped of client names, counterparty names, matter IDs, and confidential transaction details.
- [ ] **[BLOCK] Source Capabilities Audited:** `legal_capabilities` (or CLI fallback) was executed and every `access_blocked`, `discovered`, or `sources_not_searched` gap is explicitly disclosed.
- [ ] **[BLOCK] Full Verbatim Provisions Fetched:** Every cited rule was retrieved via `legal_fetch` (`original_text`), NEVER quoted from a truncated search snippet or `publisher_summary`; `text_authority` and `rendition_kind` are explicitly recorded.
- [ ] **[BLOCK] Point-in-Time `as_of` Verified Honestly:** `legal_history` checked for every key statute; `current_only` or `unsupported_date_requested: true` sources are NEVER represented as verified historical law.
- [ ] **[BLOCK] Normative Hierarchy & Rule Anatomy Complete:** Provisions are stratified by `authority_level` and decomposed into `(Trigger Elements) -> (Legal Consequence) - (Exceptions / Provisos / Carve-outs)`.
- [ ] **[BLOCK] `coordination_review` Honesty Preserved:** No implied repeal was fabricated from statutory silence; overlapping newer/older instruments carry explicit `coordination_review` flags and exact verbatim qualifiers.
- [ ] **[BLOCK] Zero `wiki://` Primary Authority Citations:** No `wiki://{slug}` resource or `generated_explanation` text is cited as primary authority; any `stale_needs_reverification` warning is surfaced.
- [ ] **[BLOCK] Citation Ledger Ready & Handoff Queued:** Every read and cited authority is logged with `{ work_id, version_id, fragment_id, snapshot_hash }` and queued for `L2/legal-citation-check` 6-axis verification.
