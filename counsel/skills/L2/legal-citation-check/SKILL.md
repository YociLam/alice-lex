---
name: legal-citation-check
tier: L2
version: 1.0.0
owner_role: legal_research
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 3
required_mcp_tools: [legal_resolve_citation, legal_verify_citations, legal_fetch, legal_history]
cli_fallback_commands: ["global-legal resolve-citation --citation <citation_text> --jurisdiction <id> --as-of <YYYY-MM-DD> --json", "global-legal verify-citations --items-file <citations.json> --workspace-scope <scope> --json", "global-legal fetch --work-id <work_id> --fragment-id <fragment_id> --json", "global-legal history --work-id <work_id> --requested-date <YYYY-MM-DD> --json"]
hitl_gate_required: false
reads_practice_profile: true
description: "Reconcile read-versus-cited authorities via an offset-only Citation Ledger and execute Project A's mandatory 6-axis legal_verify_citations gate without ever collapsing the 6 independent axes into a single boolean, blocking fabricated citations, tampered quotes, and temporal mismatches."
---

# L2 Legal Citation Verification & Ledger Reconciliation

## 1. Operational Purpose
Act as the deterministic anti-hallucination and quotation-integrity engine for every legal draft, brief, contract audit, and advisory memorandum. Guarantee that **100% of cited authorities** were actually retrieved, resolved to canonical Project A identifiers, checked verbatim against authoritative text, matched to the legally relevant `as_of` date, and transparently assessed across all six independent verification axes.

## 2. Cardinal Non-Collapse Invariant (Six Axes MUST Stay Separate!)
Project A's `legal_verify_citations` reports **six independent axes** on every cited item. **NEVER collapse these six axes into a single `"verified: true/false"` boolean badge!**

| Axis # | Project A Field Name | Evaluated By | What It Proves (and What It Does NOT Prove) |
|---|---|---|---|
| **1** | `citation_resolved` | Project A (Deterministic) | The citation uniquely resolves to a canonical `(work_id, version_id, fragment_id)` — NOT `ambiguous` or `unresolved`. |
| **2** | `quotation_matches_recorded_text` | Project A (Deterministic) | Every quoted character matches verbatim `original_text` (even a 1–2 character/word alteration triggers `mismatch`!). |
| **3** | `version_resolved_for_requested_date` | Project A (Deterministic) | A verified legal version covers the requested `as_of` date (flags `unsupported_history` if source is `current_only` or out of range). |
| **4** | `source_authenticity_checked` | Project A (Deterministic) | Provenance receipt (`source_id`, `official_url`, `snapshot_hash`, `text_authority`) is verified (distinguishes `authoritative_text` from `secondary_transcription` or `publisher_summary`). |
| **5** | `proposition_supported` | Counsel L2/L4 Analytical Review (Project A returns `not_assessed`) | Whether the verified passage actually supports the legal proposition claimed in the draft *without omitting qualifying provisos or misstating polarity*. |
| **6** | `applicability_to_facts` | Counsel L2/L4 Analytical Review (Project A returns `not_determined`) | Whether the verified rule legally applies to the specific facts, jurisdiction, posture, and exceptions of the current matter. |

## 3. Four-Stage Verification Workflow (MCP + CLI Fallback)

### Stage 1 — Extract & Reconcile the Offset-Only `CitationLedger` (`Read vs. Cited`)
1. Parse every authority reference, pinpoint anchor, verbatim quotation, and proposition claim from the working draft (recording document character/section offsets ONLY — never duplicating raw client PII into public audit logs).
2. Reconcile the **Cited Set** against the research turn's **Read Set** (from `L2/statutory-research` / `legal_fetch` history):
   - Any citation appearing in the draft that was **NEVER read** via Project A → flag immediately as **`UNREAD_PHANTOM_CITATION`** (mandatory resolution + full `legal_fetch` required before continuing; if unresolvable → **HARD FAIL**).
   - Any read authority that contradicts the draft's position yet was silently omitted → flag as **`OMITTED_ADVERSE_AUTHORITY`** for `L4/opposing-counsel-review` & `L3/legal-opinion-drafting` candor review (e.g., ABA Rule 3.3 / SRA Para 1.4 / CCBE Art. 4.4 / PRC Lawyer Law Art. 40).

### Stage 2 — Canonical Resolution (`legal_resolve_citation`)
For any citation lacking a pinned `(work_id, version_id, fragment_id)`:
- **MCP:** `legal_resolve_citation({ citation_text: "<raw_cite>", jurisdiction_hint: "<id>", as_of: "<YYYY-MM-DD>", workspace_scope: "<scope>" })`
- **CLI Fallback:** `global-legal resolve-citation --citation "<raw_cite>" --jurisdiction "<id>" --as-of "<YYYY-MM-DD>" --json`
- Handle `resolution_status`:
  - `unique`: Pin candidate IDs.
  - `ambiguous`: Inspect every candidate via `legal_fetch` and resolve explicitly (NEVER pick candidate `[0]` blindly!).
  - `unresolved`: Mark `UNRESOLVED_CITATION` — NEVER substitute a nearby article number or invent an official URL.

### Stage 3 — Batch Deterministic 6-Axis Gate (`legal_verify_citations`)
Submit every cited authority (in batches up to 50 items per call) with exact `quoted_text`, `requested_date`, `jurisdiction_hint`, and `proposition_claim`:
- **MCP:**
  ```json
  {
    "items": [
      {
        "item_id": "cit-01",
        "citation_text": "<exact_citation>",
        "quoted_text": "<verbatim_quote_if_quoted>",
        "requested_date": "<YYYY-MM-DD>",
        "jurisdiction_hint": "<jurisdiction_id>",
        "proposition_claim": "<exact_claim_in_draft>"
      }
    ],
    "workspace_scope": "<public_or_private_scope>"
  }
  ```
- **CLI Fallback:**
  ```sh
  global-legal verify-citations --items-file "<citations.json>" --workspace-scope "<scope>" --json
  ```
- Always inspect `results[i]` across all 6 axes individually. Never discard `warnings[]`.

### Stage 4 — Analytical Axes 5 & 6 + Negative-Treatment Audit
For every item passing deterministic Axes 1–4:
1. **Verify Negative Treatment & Temporal Status:** Confirm via `legal_fetch` + `legal_history` that `version_status` is NOT `repealed`, `superseded_no_longer_referenced` (`不再参照`), or `not_yet_in_force` on the event date (unless expressly cited as historical or prospective law).
2. **Assess Axis 5 (`proposition_supported`):** Re-read the full fetched `original_text` (plus sibling provisos/definitions) against `proposition_claim`. Classify strictly as `supported_with_trace` | `overstated_omits_proviso` | `contradicted_by_text` | `insufficient_context`.
3. **Assess Axis 6 (`applicability_to_facts`):** Check territorial scope, actor definitions, statutory exceptions, and `MissingFactsRegister`. Classify strictly as `applicable_subject_to_stated_assumptions` | `conditional_on_missing_facts` | `inapplicable_to_facts` | `requires_local_counsel_judgment`.

## 4. Fail-Closed Gate Verdict Rules
- **HARD FAIL (`BLOCK_DELIVERY`):** Triggered automatically if ANY citation in a formal opinion, contract redline, or court/regulator filing has:
  - `citation_resolved.status` in `["unresolved", "ambiguous"]`, OR
  - `quotation_matches_recorded_text.status === "mismatch"`, OR
  - `proposition_supported === "contradicted_by_text"`, OR
  - `source_authenticity_checked` reveals a fabricated/non-existent source or `wiki://` cited as primary authority.
- **CAVEATED PASS (`PASS_WITH_OPEN_VERIFICATION`):** Permitted ONLY for internal research memos (NOT court filings!) when Axes 1–2 pass cleanly, Axis 3 reports `unsupported_history` due to `current_only` publisher limitations, and the gap is surfaced verbatim in the G6 Formal Opinion Disclosure Header's `open_verification_items`.

Emit the complete `CitationAuditReport` using `templates/output-template.md` and pass `checklists/checklist.md`.
