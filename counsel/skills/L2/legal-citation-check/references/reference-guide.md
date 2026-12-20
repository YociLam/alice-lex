# 6-Axis Legal Citation Verification Reference Guide

## 1. Status Enum Interpretation Table (Project A `VerificationAxisResult`)

| Project A Status | Deterministic Meaning | Required Counsel Action |
|---|---|---|
| `verified` | Check passed against exact recorded bytes/metadata | Proceed to next axis; record `snapshot_hash` and `official_url`. |
| `mismatch` | Verbatim quote differs from authoritative `original_text` (even minor word/character alteration or omitted qualifier) | **HARD FAIL.** Reject quote; re-fetch verbatim text via `legal_fetch` and repair draft before delivery. |
| `ambiguous` | Multiple works/versions/fragments matched raw citation string | Disambiguate explicitly via `legal_resolve_citation` + `legal_fetch`; pin exact canonical `work_id` + `version_id` + `anchor`. |
| `unresolved` | Citation does not exist in verified corpus/live source (possible hallucination or coverage gap) | **HARD FAIL** for formal filings; never fabricate or substitute an adjacent provision; verify via official publisher or remove citation. |
| `unsupported_history` | Source is `current_only` or lacks timeline coverage for `requested_date` | Cannot certify historical version automatically; log in G6 `open_verification_items` for human licensed counsel check. |
| `not_provided` | Optional input (e.g., `quoted_text` or `requested_date`) was omitted by caller | Confirm whether quote/date was required; supply `requested_date` on all time-sensitive legal rules! |
| `not_assessed` | Expected Project A return on Axis 5 (`proposition_supported`) | Counsel L2/L4 MUST evaluate manually against full fetched passage + provisos and write explicit evidence trace. |
| `not_determined` | Expected Project A return on Axis 6 (`applicability_to_facts`) | Counsel L2/L4 MUST evaluate against matter facts, scope limits, and `MissingFactsRegister` with caveats. |

## 2. Common Subtle Citation Failure Modes Caught by 6-Axis Verification
1. **Silent Modifier Deletion:** Quoting `"出租人不得单方面提高租金水平"` while dropping `"随意"` from MOHURD Order 6 Art. 9(2) → Axis 2 catches `mismatch` immediately.
2. **Prospective / Repealed Version Drift:** Citing a 2025 regulation as governing a 2024 dispute without checking `effective_from` → Axis 3 catches temporal mismatch (`not_yet_in_force` on `requested_date`).
3. **Summary Masquerading as Statute:** Quoting a `publisher_summary` or `wiki://` explanation as primary statutory language → Axis 4 (`text_authority` check) catches non-authoritative source.
4. **Proviso Truncation ("Cherry-Picking"):** Quoting sentence 1 accurately (Axes 1–4 green!) while omitting sentence 2 (`"provided, however, that..."` / `"但……除外"`) that defeats the client's claim → Axis 5 catches `overstated_omits_proviso`!
5. **Cross-Jurisdiction False Analogy:** Citing a verified Delaware rule to govern a California employee non-compete → Axes 1–5 may be green while Axis 6 catches `inapplicable_to_facts`!

## 3. Offset-Only Citation Ledger Privacy Rule
Store ONLY `{ ledger_id, draft_section_offset, citation_text, work_id, version_id, fragment_id, snapshot_hash, read_status, six_axis_verdict }` in audit logs — never dump confidential client narratives into public verification requests.
