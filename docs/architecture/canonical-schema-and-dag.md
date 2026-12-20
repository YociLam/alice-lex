# Global Legal MCP — Canonical Schema, Temporal Semantics, Search Boundary & Task DAG

**Version**: `1.0.0` (Task T020)  
**Runtime Baseline**: Node.js `v24.15.0` (built-in `node:sqlite`, SQLite `3.51.3`, `ENABLE_FTS5`), TypeScript `7.1.2`, MCP TypeScript SDK v2 (`@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/node@2.1.3`), `zod@4.6.7`.

---

## 1. Canonical 6-Entity Data Model (`src/contracts/entities.ts`)

Every legal text, metadata record, and provenance receipt is normalized into six orthogonal entities so that work identity, historical versioning, language authority, provision anchors, acquisition snapshots, and jurisdiction/source governance are never conflated.

```mermaid
erDiagram
    JURISDICTIONS ||--o{ JURISDICTIONS : "parent_jurisdiction_id"
    JURISDICTIONS ||--o{ LEGAL_WORKS : "jurisdiction_id"
    SOURCES ||--o{ ACQUISITION_SNAPSHOTS : "source_id"
    SOURCES ||--o{ LEGAL_WORKS : "source_id"
    LEGAL_WORKS ||--o{ LEGAL_VERSIONS : "work_id"
    LEGAL_VERSIONS ||--o{ LANGUAGE_RENDITIONS : "version_id"
    LANGUAGE_RENDITIONS ||--o{ FRAGMENTS : "rendition_id"
    LEGAL_WORKS ||--o{ CITATION_RELATIONS : "source_work_id"
    LEGAL_WORKS ||--o| TREATY_RECORDS : "work_id"
    TREATY_RECORDS ||--o{ TREATY_PARTICIPANTS : "treaty_id"
    LEGAL_WORKS ||--o| SCHOLARSHIP_ACCESS_INFO : "work_id"
    FRAGMENTS ||--|| FTS_CJK_BIGRAM : "fragment_id"
    FRAGMENTS ||--|| FTS_LATIN_PORTER : "fragment_id"
```

### Core Entities
1. **`LegalWork`**: Stable deterministic `work_id` (`SHA-256` derived), `jurisdiction_id`, `issuing_body`, `document_kind` (`statute | regulation | constitution | judicial_interpretation | case | treaty | scholarship | normative_document | other`), `authority_level`, `authority_evidence`, `publisher_identifiers` (`bbbs`, `law_id`, `celex`, `eli`, `doknr`, `ukpga`, `mtdsg_no`, `doi`, etc.), `canonical_title`, `original_language`, and `workspace_scope` (`"public"` or `"private:<id>"`).
2. **`LegalVersion`**: Stable `version_id` attached to a `work_id`, separating all legal date axes, legislative `status` (`in_force | amended | repealed | not_yet_in_force | superseded_no_longer_referenced | historical | unknown`), `status_source`, `history_mode`, `is_latest_in_history`, and `supported_history_range`.
3. **`LanguageRendition`**: Separates language expressions (`zh-Hans`, `en`, `fr`, `de`, `ja`, `it`, `rm`) and explicitly distinguishes `rendition_kind`: `original_authoritative`, `official_translation`, `unofficial_translation`, or `summary_not_authoritative`.
4. **`Fragment`**: Provision- or passage-level unit carrying `anchor` (`第一条`, `section-1`, `Art 1`, `裁判要点-1`), `parent_headings[]`, `sequence_index`, verbatim `original_text`, `normalized_text` (`norm-v1`), `extraction_method`, `is_ocr`, `uncertainty_spans[]`, `official_url`, `snapshot_hash` (SHA-256), and `text_authority` (`authoritative_text | publisher_summary | commentary | translation | generated_explanation`).
5. **`AcquisitionSnapshot`**: Verifiable HTTP/fixture receipt (`snapshot_id`, `source_id`, `source_url`, `final_url`, `retrieved_at`, `http_status`, `content_type`, `byte_length`, `sha256`, `storage_ref`, `fixture_backed`, `rights_note`, `license_url`).
6. **`SourceRecord` & `JurisdictionNode`**:
   - `JurisdictionNode` models `national`, `subnational`, `supranational`, `international`, and `institutional` scopes with explicit parent hierarchy, territorial reach, historical names, and aliases — **never forcing supranational/international scopes (EU, UNTC, ICJ, CARICOM, AfricanLII) into ISO country codes**.
   - `SourceRecord` (consolidated in [`data/registry/source_capability_matrix.json`](../../data/registry/source_capability_matrix.json), 37 sources) tracks independent capability dimensions and separates `text_rights`, `database_rights`, `editorial_rights`, and `robots_txt_policy` alongside honest `lifecycle_status` and `operational_ingestion_gate`.

### Extended Domain Entities
- **`CitationRelation`**: Typed legal links (`amends`, `repeals`, `supersedes`, `cites`, `implements`, `interprets`, `consolidates`, `related_document`) with explicit `relation_provenance` and `confidence`.
- **`TreatyRecord` & `TreatyParticipantStatus`**: Explicitly separates treaty adoption, general entry into force, UN registration, and per-participant signature vs ratification vs accession vs succession dates, plus declarations/reservations.
- **`ScholarshipAccessInfo`**: Explicitly separates `metadata_available` (e.g. CC0 Crossref/OpenAlex bibliographic metadata) from `full_text_access_status` (`open_full_text | repository_green_oa | publisher_paywalled_or_restricted | metadata_only | unknown`).
- **`EvidencePackage`**: Reproducible bundle (`package_id`, `request_scope`, `sources_consulted`, `passages`, `coverage_gaps`, `failures`, `warnings`, `reproducibility_hash`).

---

## 2. Dual-Axis Temporal Semantics & Honesty Contract

Legal retrieval frequently fails when systems collapse legislative dates into a single timestamp or pretend current consolidated text was in force on a historical date. Our schema enforces two orthogonal temporal axes:

1. **Legal-Validity Axis (Instrument Lifecycle)**:
   - `enacted_date` (adoption / Royal Assent / 通过日期)
   - `published_date` (promulgation / gazette / `gbrq` 公布日期)
   - `effective_from` & `effective_to` (in-force window / `sxrq` 施行日期 / `RestrictStartDate`..`RestrictEndDate`)
   - `decision_date` (judicial judgment/ruling date / 裁判日期)
   - `temporal_granularity` (`day | month | year | unknown`) & `temporal_uncertainty`
2. **Observation & Archive-Capability Axis (Source Provenance)**:
   - `observed_at` (when the source snapshot was retrieved)
   - `history_mode`: `in_force_timeline | point_in_time_uri | partial_revisions | as_enacted | current_only | metadata_only | unknown`
   - `supported_history_range`: `{ from, to, complete, note }`

### Query-Time `as_of` Semantics
- **`in_force_timeline` / `point_in_time_uri` / `partial_revisions` / `as_enacted`**: Match ONLY versions whose `[effective_from, effective_to]` interval covers `as_of` (e.g., `《戒毒条例》` `2015-01-01` → `LawID=1146` [2011]; `2020-01-01` → `LawID=324` [2018]; `2026-12-01` → `LawID=1852` [2026]; UK DPA 2018 `2018-05-25` → point-in-time GDPR text vs `2026-11-01` → revised UK GDPR text).
- **`current_only`** (e.g., `DE_GII` Grundgesetz): **Never silently returned as verified for `as_of`**. Every returned hit carries an explicit `temporal_caveat`, top-level `warnings[]` entry, `coverage.partial = true`, and `coverage.filters_unsupported` entry (`as_of:DE_GII`).
- **`metadata_only`** (e.g., Crossref/OpenAlex): Filtered against publication date and tagged with a caveat clarifying bibliographic dates are not legislative effective dates.

---

## 3. `SearchAdapter` Boundary & Dual-Track FTS5 Architecture (`src/storage/`)

```mermaid
flowchart LR
    Q["LegalSearchInput (query + filters + workspace_scope)"] --> R{"Contains CJK / Kana / Hangul?"}
    R -- "Yes" --> CJK["Compile CJK overlapping-bigram contiguous phrases + Latin tokens"]
    R -- "No" --> LAT["Compile Porter-stemmed Latin phrases + Boolean AND/OR/NOT"]
    CJK --> T1[("fts_cjk_bigram (unicode61)")]
    LAT --> T2[("fts_latin_porter (porter unicode61)")]
    T1 --> J["Relational Join + Strict workspace_scope + Temporal as_of Filter"]
    T2 --> J
    J --> RF["BM25 × Statutory Authority Hierarchy Weighting"]
    RF --> ENV["LegalSearchOutput (items + coverage + filters_applied/unsupported + freshness + warnings)"]
```

- **Storage-Agnostic Interface (`SearchAdapter`)**: Abstracts `indexFragment`, `removeFragment`, `reindexAll`, `search`, and `healthCheck` behind `src/storage/search-adapter.ts` so Phase 2+ hybrid/vector or external full-text engines can plug in without modifying MCP tool contracts.
- **Dual-Track FTS5**:
  1. `fts_cjk_bigram` (`tokenize='unicode61'`): Application-layer overlapping bigrams (`tokenizeCjkBigrams`) for CJK/Kana/Hangul runs ≥ 2 chars, single chars preserved for length-1 runs, plus lowercased alphanumeric/identifier tokens across `title_bigrams` (canonical title + publisher identifiers), `anchor_bigrams` (fragment anchor + `parent_headings`), and `body_bigrams`. Contiguous FTS5 phrase compilation (`"民法 法典"`) delivers 100% recall on 2-char legal terms (`合同`, `民法`) and chapter headings (`戦争の放棄`) while eliminating cross-sentence false positives.
  2. `fts_latin_porter` (`tokenize='porter unicode61'`): Morphological stemming and diacritic folding across `title_text`, `anchor_text` (fragment anchor + `parent_headings`), and `body_text` for English, German, French, Italian, and international citations (`Data Protection`, `Menschenwürde`, `Vienna Convention`, `Corfu Channel`).
- **Statutory Hierarchy Weighting & Cross-Source Calibration**: `constitutional (1.35) > primary_legislation (1.25) > international_treaty (1.20) > secondary_legislation (1.10) > judicial_binding_or_guiding / international_adjudication (1.05) > judicial_persuasive (0.95) > administrative_guidance (0.90) > scholarly_secondary (0.85)`. External adapter hits in `src/core/planner.ts` are calibrated onto a bounded, query-relevance-, authority-, and version-status-weighted scale compatible with local Dual-FTS5 BM25 scores, and boolean `-term`/`NOT` exclusions are enforced uniformly across external hits.
- **Workspace Scope Isolation**: Every query enforces `WHERE w.workspace_scope = ?`. Default `"public"` searches are strictly isolated from `"private:<id>"` works.
- **Filter Transparency**: Supported filters are enumerated in `coverage.filters_applied`; any unsupported filter (via `extra_filters` or `current_only` `as_of` constraint) is explicitly surfaced in `coverage.filters_unsupported` and `warnings[]`.

---

## 4. Phase 1–3 Task DAG & Module Ownership

```mermaid
flowchart TD
    T000["T000–T001: Neon Policy Gate & Runtime"] --> T010["T010: Reuse & Stack Audit"]
    T000 --> T011["T011: CN Official Source Probes"]
    T000 --> T012["T012: Global Multi-Jurisdiction Probes"]

    T010 --> T020["T020 (Done): Canonical Contracts, Unified Matrix & Dual-FTS5 Storage"]
    T011 --> T020
    T012 --> T020

    T020 --> T030["T030 (Done): MCP v2 Server, 10 Tools, 4 Resources, 4 Prompts & 6-Axis Verifier"]
    T020 --> T040["T040 (Done): CN SourceAdapters (MOJ, SPC Guiding, NPC Fixture/Gate, SPC Case Library Stub)"]
    T020 --> T050["T050 (Done): Global SourceAdapters (UK, EU CELLAR, JP, DE, CH, UNTC, ICJ, Crossref/OpenAlex, US GovInfo, Auth Stubs)"]

    T030 --> T060["T060 (Done): 115-Query Gold Evaluation, 9 Release-Blocking Gates & Live Smoke Suite"]
    T040 --> T060
    T050 --> T060

    T030 --> T070["T070 (Done): Ops Reliability, Drift Detection, Clean-Client Packaging & E2E"]
    T040 --> T070
    T050 --> T070

    T060 --> T080["T080 (Done): Independent Adversarial Review & Audit"]
    T070 --> T080
    T080 --> T090["T090 (Done): Parent-Heading FTS5, Federated Score Calibration, Allowed Hostnames & Full-Repo Typecheck"]
    T090 --> P2["Phase 2–3: Authenticated Adapters, Live Adapter Hardening & Regional Expansion (20 discovered sources)"]
```

### Module Ownership Map

| Task | Owned Directories / Files | Primary Deliverable |
|---|---|---|
| **T020** | `package.json`, `tsconfig.json`, `data/registry/source_capability_matrix.json`, `src/contracts/*`, `src/storage/*`, `docs/architecture/canonical-schema-and-dag.md`, `tests/contracts-and-storage.test.ts` | Canonical Zod v4 / TS contracts, 37-source unified matrix, idempotent `node:sqlite` + Dual-FTS5 storage, SHA-256-verified Phase 0 fixture loader |
| **T030** | `src/core/*` (`citations.ts`, `evidence-pack.ts`, `planner.ts`, `temporal.ts`, `verification.ts`), `src/mcp/*` (`server.ts`, `stdio.ts`, `http.ts`, `resources.ts`, `prompts.ts`), `src/cli.ts`, `tests/mcp-core.test.ts` | `@modelcontextprotocol/server@2.6.0` stdio + Streamable HTTP server implementing all 10 MCP tools, 4 resources/templates, 4 prompts, federated planner, and 6-axis citation verifier |
| **T040** | `src/adapters/cn/*` (`cn-moj-adapter.ts`, `cn-npc-adapter.ts`, `cn-spc-adapter.ts`, `index.ts`), `tests/adapters-cn.test.ts` | `SourceAdapter` implementations for `CN_MOJ_REGULATIONS`, `CN_SPC_GUIDING_CASES`, compliance-gated `CN_NPC` (fixture-only unless authorized), and explicit blocked stub for `CN_SPC_CASE_LIBRARY` |
| **T050** | `src/adapters/global/*`, `src/adapters/index.ts`, `tests/adapters-global.test.ts` | `SourceAdapter` implementations for `UK_LEGISLATION`, `EU_EURLEX_CELLAR`, `JP_EGOV`, `DE_GII`, `CH_FEDLEX`, `INT_UNTC`, `INT_ICJ`, `GLOBAL_CROSSREF`, `GLOBAL_OPENALEX`, `US_GOVINFO`, plus auth-gated stubs for `US_COURTLISTENER` & `FR_LEGIFRANCE` |
| **T060** | `eval/*` (`evaluator.ts`, `gold-queries-v1.json`, `live-smoke.ts`, `index.ts`), `scripts/run-eval.mjs`, `scripts/run-live-smoke.mjs`, `docs/evaluation/baseline-results.md`, `tests/evaluation.test.ts`, `reports/T060-evaluation.md` | 115-query gold benchmark, multilingual retrieval & 6-axis verification evaluation, 9 release-blocking gates, and separately labeled live upstream smoke suite |
| **T070** | `src/ops/*` (`concurrency.ts`, `drift-detector.ts`, `ingestion-runner.ts`, `index.ts`), `tests/ops-and-e2e.test.ts`, `docs/installation.md`, `README.md`, `reports/T070-ops-and-packaging.md` | Resumable idempotent ingestion runner, snapshot/gate/provenance drift detector, bounded concurrency & in-flight deduplication, clean-client packaging & E2E verification |
| **T080–T090** | `tsconfig.typecheck.json`, `reports/T080-independent-review.md`, `reports/T090-core-calibration.md` (plus targeted calibration in `src/storage/search-adapter.ts`, `src/core/planner.ts`, `src/mcp/http.ts`, `src/cli.ts`, `tests/mcp-core.test.ts`) | Independent adversarial audit, parent-heading Dual-FTS5 indexing, cross-source federated score calibration, `--allowed-hostnames` / `LEGAL_MCP_ALLOWED_HOSTNAMES`, sandbox-safe HTTP tests, and full-repo strict typecheck |
