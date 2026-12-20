# Primary Statutory Research Brief (`AuthorityBrief`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Primary legal research synthesis grounded in Project A deterministic retrieval. Subject to independent 6-axis citation verification (`L2/legal-citation-check`), adversarial review (`L4`), and supervising counsel review.

## 1. Formal Research Disclosure Header (G6)
- **Applicable Jurisdiction(s) & Legal Tradition(s):** `<jurisdiction_ids + tradition>`
- **Target Evaluation Date (`as_of`):** `<YYYY-MM-DD>` (Event Date: `<YYYY-MM-DD or N/A>`)
- **Desensitized Query Scope:** `workspace_scope = "public"` (Zero client PII transmitted)
- **Project A Coverage Envelope (`sources_searched` / `sources_not_searched` / `partial`):** `<verbatim summary>`
- **Factual Assumptions & Missing Facts Affecting Applicability:** `<explicit list>`
- **Ethics Profiles Checked:** `<profiles>`
- **Open Verification Items for Supervising Counsel:** `<items>`

## 2. Normative Authority Hierarchy (Stratified — Never Flattened)

### Stratum A — Constitutional & Primary Legislation
| Authority (`work_id` / `fragment_id`) | Title & Anchor | `effective_from..to` & `history_mode` | `text_authority` & `rendition_kind` | `snapshot_hash` (prefix) | Role in Issue |
|---|---|---|---|---|---|
| `<ids>` | `<title + art>` | `<dates + mode>` | `<authority + kind>` | `<hash>` | `<primary rule / scope / exception>` |

### Stratum B — Administrative Regulations & Departmental Rules
*(Same schema; explicitly annotate any `coordination_review` or `potential_conflict` status.)*

### Stratum C — Judicial Interpretations, Binding/Guiding Cases & Secondary Leads
*(Strictly segregate binding/guiding authorities from persuasive cases and `scholarly_secondary`.)*

## 3. Rule Anatomy & Five-Lens Statutory Interpretation
For each governing rule:
- **Verbatim Governing Text (`original_text`):** `> "<exact verified quote>"` (`<official_url>`)
- **Rule Structure:**
  - *Trigger / Scope Elements:* `<elements>`
  - *Legal Consequence / Remedy:* `<consequence>`
  - *Exceptions / Provisos / Affirmative Defenses:* `<provisos — explicitly note if none found in fetched neighborhood>`
- **Five-Lens Interpretation Notes:**
  1. *Plain Text (Authoritative Language):* `<key operative words & qualifiers retained>`
  2. *Statutory Structure & Context:* `<book/chapter, defined terms, neighboring articles>`
  3. *Interpretive Canons:* `<lex specialis / lex posterior / anti-surplusage>`
  4. *Comparative & `functional_non_equivalence` Notes:* `<cross-border warnings if applicable>`
  5. *Legislative History & Version Diff (`legal_history` / `legal_compare_versions`):* `<amendments + textual-diff-only disclaimer>`

## 4. Inter-Instrument Coordination & Conflict Ledger (`legal_related`)
| Instrument A | Instrument B | Relation (`amends` / `repeals` / `coordination_review` / `potential_conflict`) | `graph_completeness` | Required Verification Action |
|---|---|---|---|---|
| `<A>` | `<B>` | `<status>` | `<completeness>` | `<action>` |

## 5. Offset-Only Citation Ledger (Handoff to `L2/legal-citation-check`)
```json
[
  {
    "ledger_id": "cit-01",
    "work_id": "<work_id>",
    "version_id": "<version_id>",
    "fragment_id": "<fragment_id>",
    "anchor": "<anchor>",
    "snapshot_hash": "<64-char sha256>",
    "requested_date": "<YYYY-MM-DD>",
    "status_in_brief": "<read_only | cited_in_analysis>"
  }
]
```
