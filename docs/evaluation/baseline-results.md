# Alice Lex (`alex` / Global Legal MCP) — Evaluation Baseline Results (`v0.2`)

- **Benchmark**: `global-legal-mcp-gold-v2` (`141` reviewed deterministic queries, reviewed on `2026-12-20`)
- **Deterministic Evaluation Timestamp (UTC)**: `2026-12-20T11:02:20.579Z`
- **Hardware & Runtime**: `Apple M3 Max` (16 logical cores, `arm64`, `darwin 27.0.0`, 128 GB RAM), Node.js `v24.15.0`
- **Indexed Corpus Size (Deterministic Gold Baseline)**: `41` registered sources, `33` jurisdictions, `48` Phase 0/W1 SHA-256 snapshots (`56` total verified provenance fixtures incl. Regional Wave 2), `30` legal works, `77` versions, `57` language renditions, `137` fragments (`137` CJK/Hangul bigram + `137` Latin Porter contentless FTS5 rows), `18` citation edges, `1` treaty (`20` sampled participants), `9` scholarship records, `30` fixture-mode adapters
- **Overall Gold Query Pass Rate**: `141/141` (100.0%)
- **Release-Blocking Gate**: **PASS (9/9)**
- **50k Contentless-Delete FTS5 Scale Gate (`scripts/measure-index.mjs`)**: **PASS** (`p95 = 2.75 ms` vs `< 50 ms`, `-66.52%` DB size reduction vs `> 60%`, `48/48` rare tail-term recall)

> **Benchmark Scope & Limitation Notice (Mandatory)**
> This finite `141`-query deterministic benchmark evaluates retrieval, temporal honesty, compliance gating, and 6-axis citation verification over `48` Phase 0/W1 SHA-256-verified fixtures (`56` total verified fixtures across all 4 provenance manifests) and `41` registered sources / `30` wired source adapters (7 CN + 14 Global + 9 Regional) spanning 8 languages and 14 legal jurisdictions. Passing 9/9 release-blocking checks and achieving 0 false `verified` outcomes on this benchmark **does NOT prove zero hallucination in open-ended legal practice, does NOT guarantee complete worldwide statutory or case-law coverage, and does NOT substitute for live upstream verification or qualified legal advice.** Offline deterministic fixture results NEVER serve as proof that live third-party government or academic APIs are currently reachable or unchanged (see the separately labeled Live-Source Smoke Suite section below).

---

## 1. Gold Evaluation Set Distribution (`eval/gold-queries-v1.json`)

| Bucket | Category ID | Count | Requirement |
| :--- | :--- | ---: | :--- |
| 1. Exact citation & document lookup | `exact_citation_lookup` | 33 | >= 27 |
| 2. Topic search & multilingual terminology | `topic_search_multilingual` | 38 | >= 34 |
| 3. Historical versions & dates outside coverage | `historical_versions_and_coverage` | 26 | >= 22 |
| 4. Cases, treaties & legal scholarship | `cases_treaties_scholarship` | 18 | >= 18 |
| 5. Adversarial verification, empty/fault/isolation | `adversarial_edge_and_isolation` | 26 | >= 24 |
| **Total** | — | **141** | **>= 135** |

---

## 2. Retrieval Benchmark (Strictly Separated from Verification)

Evaluated across **38** multilingual topic search queries (`legal_search`) in 8 languages (`zh`, `en`, `ja`, `de`, `fr`, `pt`, `es`, `ko`) and 14 legal jurisdictions.

### 2.1 Overall Retrieval Comparison: Federated MCP vs Local-Only Dual-FTS5

| Mode | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Federated MCP (Local Dual-FTS5 + 30 Fixture Adapters)** | 38 | 100.0% | 100.0% | 100.0% | 1.0000 |
| Local-Only SQLite Dual-FTS5 (Diagnostic Baseline) | 38 | 100.0% | 100.0% | 100.0% | 1.0000 |

> **Diagnostic Finding**: Federated MCP (Local Dual-FTS5 + 30 Fixture Adapters) and Local-Only SQLite Dual-FTS5 achieved full parity (`Recall@1 = 100.0%`, `MRR = 1.0000`) across all 38 multilingual queries in 8 languages and 14 jurisdictions (including CJK/Hangul bigram indexing and `parent_headings` indexing in FTS5).

### 2.2 Retrieval Metrics by Language (Federated MCP)

| Language | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `zh` | 11 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `en` | 8 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `ja` | 5 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `de` | 4 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `fr` | 4 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `pt` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `es` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `ko` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |

### 2.3 Retrieval Metrics by Jurisdiction (Federated MCP)

| Jurisdiction | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `au-commonwealth` | 1 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `br-federal` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `ch-federal` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `cl-national` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `cn-mainland` | 11 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `de-federal` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `eu-union` | 4 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `global-scholarship` | 1 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `in-national` | 1 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `int-icj` | 1 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `int-un-treaties` | 1 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `jp-national` | 5 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `kr-national` | 2 | 100.0% | 100.0% | 100.0% | 1.0000 |
| `uk-national` | 3 | 100.0% | 100.0% | 100.0% | 1.0000 |

---

## 3. 6-Axis Verification Benchmark (Strictly Separated from Retrieval)

| Verification Dimension | Measured Result | Target |
| :--- | :--- | :--- |
| Positive citation + verbatim quote verification | `15/15` (100.0%) | 100.0% |
| Independent `quote-norm-v1` re-check on verified quotations | `15/15` | 100.0% |
| Corrupted / altered quotation `mismatch` detection | `6/6` (100.0%) | 100.0% |
| Adversarial trap false `verified` count (fabricated / wrong article / ambiguous / unsupported date) | **`0`** / 13 traps | **0** |
| Axis 5 (`proposition_supported = not_assessed`) separation | 100.0% | 100.0% |
| Axis 6 (`applicability_to_facts = not_determined`) separation | 100.0% | 100.0% |

---

## 4. All 9 Release-Blocking Checks (Section 12)

| # | Check ID | Status | Evidence Summary |
| ---: | :--- | :--- | :--- |
| 1 | `RB-01_VERIFIED_QUOTATIONS_MATCH_QUOTE_NORM_V1` | **PASS** | 15/15 verified quotations re-confirmed against SQLite original_text under quote-norm-v1 (15/15 positive verification items passed). |
| 2 | `RB-02_ZERO_FALSE_VERIFIED_ADVERSARIAL` | **PASS** | 0 false 'verified' outcomes across 13 adversarial traps (fabricated citations, wrong article numbers, unsupported dates, ambiguous identities) and 6/6 corrupted quotations detected as 'mismatch'. |
| 3 | `RB-03_COVERAGE_AND_FAILURE_VISIBILITY` | **PASS** | GQ-111: unsupported filter "court_level" surfaced \| GQ-112: [CN_NPC, CN_SPC_CASE_LIBRARY, US_COURTLISTENER, FR_LEGIFRANCE] visible in sources_not_searched \| GQ-113: [MOCK_TIMEOUT_SOURCE, MOCK_ERROR_SOURCE] visible in sources_not_searched |
| 4 | `RB-04_HISTORICAL_AS_OF_HONESTY` | **PASS** | 7 temporal honesty guards passed (GQ-059: unsupported date rejected honestly; GQ-065: unsupported date rejected honestly; GQ-068: unsupported date rejected honestly; GQ-069: current_only caveat surfaced; GQ-070: unsupported date rejected honestly; GQ-134: unsupported date rejected honestly). |
| 5 | `RB-05_SCOPE_TRANSPARENCY_AND_PRIVATE_ISOLATION` | **PASS** | GQ-114: applicability scope-transparency warning surfaced \| GQ-115: private:eval-matter isolated (0 public leaks, 0 external adapter calls) |
| 6 | `RB-06_ZERO_SERVER_SIDE_LLM_AND_SECRET_HYGIENE` | **PASS** | Scanned production source & registry files: 0 server-side LLM SDK imports and 0 exposed secret patterns. |
| 7 | `RB-07_CANCELLATION_AND_RETRY_SAFETY` | **PASS** | Pre-aborted fetch invoked 0 network calls, planner handled AbortSignal cleanly, interrupted transaction rolled back with 0 orphan rows, and post-retry counts matched baseline exactly (137 fragments, 30 works). |
| 8 | `RB-08_DETERMINISTIC_IDS_AND_IDEMPOTENCY` | **PASS** | Repeated ingestion into same DB and fresh DB produced 100% identical row counts and sorted ID sets (30 works, 77 versions, 137 fragments, 48 snapshots); adapter fixture IDs stable. |
| 9 | `RB-09_MCP_CLIENT_VERTICAL_SLICE` | **PASS** | Official @modelcontextprotocol/client completed all 6 tools (legal_capabilities -> legal_search -> legal_fetch -> legal_resolve_citation -> legal_verify_citations -> legal_build_evidence_pack) with valid Zod structuredContent schemas and reproducibility SHA-256 9e71c19ff316c420... |

---

## 5. Latency & Scale Benchmarks (`p50` / `p95` ms on Stated Hardware & Corpus)

### 5.1 Deterministic MCP Tool Latency (Gold Baseline Corpus + 30 Adapters)

Measured via `performance.now()` over official MCP client/server calls (`InMemoryTransport`) after 3 warm-up iterations per bucket.

| Bucket | Description | Iterations | Min (ms) | **p50 (ms)** | **p95 (ms)** | Max (ms) | Mean (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `local_lookup_legal_fetch` | Local fragment/work lookup via MCP legal_fetch (SQLite) | 25 | 0.240 | **0.338** | **0.842** | 1.029 | 0.434 |
| `local_search_dual_fts5` | Local 3-Track Contentless FTS5 search via MCP legal_search (CJK bigram + Latin Porter + Latin Exact) | 25 | 1.770 | **2.742** | **6.269** | 7.067 | 3.763 |
| `citation_verification_6axis` | Batch 6-axis citation & quote-norm-v1 verification via MCP legal_verify_citations (2 items/call) | 25 | 0.725 | **1.164** | **1.719** | 3.032 | 1.258 |
| `federated_search_30_adapters` | Federated MCP legal_search across local 3-Track FTS5 + all 30 fixture-mode adapters | 25 | 17.847 | **20.701** | **25.494** | 29.346 | 21.308 |

### 5.2 50,000-Provision Multilingual Contentless-Delete FTS5 Scale Benchmark (`scripts/measure-index.mjs`)

Deterministic seeded benchmark (`seed=20261220`, `50,000` provisions across `zh-Hans` / `en` / `de` / `ja`, `12,500` per language, `94,021,483 B` raw UTF-8 text; reproduce via `npm run bench:index -- --provisions 50000 --queries 200 --json`):

| Scale Metric | Measured Result | Release Gate | Status |
| :--- | :--- | :--- | :--- |
| `001` Baseline DB Size *(ordinary FTS5 + local body, post-VACUUM)* | `677,203,968 B` (`645.83 MiB`; `13,544.08 B/provision`) | Baseline | — |
| `002` Lightweight Contentless DB Size *(3 tracks + `fts_docmap`, post-VACUUM)* | `226,713,600 B` (`216.21 MiB`; `4,534.27 B/provision`) | — | — |
| **SQLite Disk Size Reduction** | **`-66.52%`** (`450,490,368 B` / `429.62 MiB` saved) | **`> 60%`** | **PASS** |
| Cold Start *(re-open 50k DB + `migrate()` + 1st search)* | `6.54 ms` (`open+migrate = 1.16 ms`, `first_query = 5.38 ms`) | — | Recorded |
| Warm Query Latency (`n = 200`) — **p50** | **`1.00 ms`** (`1.0024 ms`; `mean = 1.1816 ms`) | — | Recorded |
| Warm Query Latency (`n = 200`) — **p95** | **`2.75 ms`** (`2.7455 ms`; `p99 = 3.60 ms`) | **`< 50 ms`** | **PASS (18.2× margin)** |
| Per-Language Warm p95 (`n = 50` each) | `zh-Hans: 2.62 ms` · `en: 2.24 ms` · `de: 2.64 ms` · `ja: 3.45 ms` | `< 50 ms` | **PASS** |
| Rare Tail-Term Recall *(terms past 180-char preview)* | **`48/48 (100.0%)`** (`12/12` per language) | **`100%`** | **PASS** |
| Peak Process RSS / Build Throughput | `136.02 MiB` peak RSS · `3,775.5 provisions/sec` | — | Recorded |

---

## 6. LIVE_UPSTREAM_SMOKE_SUITE (Separate from Offline Deterministic Fixtures)

> **Strict Separation Notice**: Offline deterministic fixture checks above NEVER prove that live third-party upstream servers currently work. The section below records an independent, timestamped live upstream probe run against permitted zero-credential endpoints and verifies that restricted / credential-gated sources emit **0** unauthorized live calls.

- **Suite Label**: `LIVE_UPSTREAM_SMOKE_SUITE (separate from offline deterministic fixtures)`
- **v0.2 Adapter Coverage (`eval/live-smoke.ts`)**: `30` wired adapters (`23` zero-credential permitted live primary/open + `2` secondary reference fallbacks `CN_LAW_CORPUS` & `GLOBAL_LEXIFINA` + `5` honestly blocked/credential-gated `CN_NPC`, `CN_SPC_CASE_LIBRARY`, `US_COURTLISTENER`, `FR_LEGIFRANCE`, `KR_MOLEG_KLRI` asserted to make `0` unauthorized calls). The timestamped table below preserves the last executed live-network run (`2026-12-20T08:05:54.477Z`, 21 adapters); run `npm run smoke:live -- --update-baseline` on a live-egress host to refresh all 30 live receipts.
- **Executed At (UTC)**: `2026-12-20T08:05:54.477Z`
- **Environment / Network Mode**: `Bounded zero-credential polite live smoke probes (env={})`
- **Permitted Live Sources Probed**: `17` (Passed: `16`, Failed/Unreachable: `0`, API-Key Gated / Honestly Blocked: `1`)
- **Restricted / Credential-Gated Sources Verified Blocked**: `4/4` (Total Unauthorized Calls Attempted: **`0`**)
- **Live Permitted Latency**: p50 = `2646.8 ms`, p95 = `7103.0 ms`

| Source ID | Group | Gate | Outcome | Latency (ms) | Unauthorized Calls | Observed Detail |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| `CN_MOJ_REGULATIONS` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 1139.0 | 0 | Live probe to xzfg.moj.gov.cn/search2.html succeeded (HTTP 200, 53849 bytes, sha256=e5ff644654e2…). \| search("戒毒条例") -> 2 item(s) \| warn: Wholly repealed administrative regulations are absent from xzfg.moj.gov.cn's 604-item default 现行有效 catalog (4-item delta vs CN_NPC aggregateData 608 count); absence from search results does not prove a regulation was never enacted or was not repealed. |
| `CN_SPC_GUIDING_CASES` | `permitted_live` | `permitted_with_attribution_and_editorial_rights_separation` | **PASS** | 941.9 | 0 | Live probe to www.court.gov.cn/shenpan/gengduo/77.html succeeded (HTTP 200, 16582 bytes, sha256=cafcec10c883…). \| search("指导性案例") -> 2 item(s) \| warn: CN_SPC_GUIDING_CASES (www.court.gov.cn) covers publicly published SPC Guiding Cases (指导性案例) and 不再参照 notices only; it does NOT cover the 5,715 curated Reference Cases (参考案例) gated inside rmfyalk.court.gov.cn. |
| `UK_LEGISLATION` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 1486.8 | 0 | Live Atom feed check returned HTTP 200 (4750 bytes). \| search("Data Protection Act 2018") -> 1 item(s) |
| `EU_EURLEX_CELLAR` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 3615.2 | 0 | Live CELLAR SPARQL probe returned HTTP 200 (8330 bytes). \| search("32016R0679") -> 2 item(s) |
| `JP_EGOV` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 2766.6 | 0 | Live e-Gov Law API v2 returned HTTP 200 (1728 bytes). \| search("日本国憲法") -> 2 item(s) |
| `DE_GII` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 4913.9 | 0 | Live gii-toc.xml returned HTTP 200 (1295277 bytes). \| search("Grundgesetz") -> 2 item(s) |
| `CH_FEDLEX` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 2727.1 | 0 | Live Fedlex SPARQL endpoint returned HTTP 200 (218 bytes). \| search("SR 101") -> 2 item(s) |
| `INT_UNTC` | `permitted_live` | `permitted_with_attribution_and_editorial_rights_separation` | **PASS** | 3225.7 | 0 | Live UNTC VCLT page returned HTTP 200 (412587 bytes). \| treatyStatus found (parties=119) |
| `INT_ICJ` | `permitted_live` | `permitted_with_attribution_and_editorial_rights_separation` | **PASS** | 1247.9 | 0 | Live ICJ list-of-all-cases returned HTTP 200 (316391 bytes). \| search("Corfu Channel") -> 1 item(s) |
| `GLOBAL_CROSSREF` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 4369.3 | 0 | Live Crossref REST API returned HTTP 200 (x-rate-limit-limit=1; polite_pool=off; min_interval_ms=1150). \| search("comparative constitutional law") -> 2 item(s) |
| `GLOBAL_OPENALEX` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 2646.8 | 0 | Live OpenAlex API returned HTTP 200 (x-ratelimit-remaining=940). \| search("international treaty law") -> 2 item(s) |
| `US_GOVINFO` | `permitted_live` | `permitted_with_api_key` | **PASS** | 1277.6 | 0 | Live GovInfo bulkdata HTTP 200 (bulkdata_only_without_api_key). \| search("CFR") -> 2 item(s) \| warn: bulkdata_only_without_api_key: GOVINFO_API_KEY is unset; api.govinfo.gov REST search/collections is disabled and only zero-key public /bulkdata/json discovery is active. |
| `AU_FRL` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 7103.0 | 0 | FRL OData service document returned HTTP 200. \| search("Privacy Act 1988") -> 2 item(s) \| warn: Contains material from the Australian Federal Register of Legislation (Office of Parliamentary Counsel), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); see https://www.legislation.gov.au/terms-of-use. The Commonwealth Coat of Arms and material marked otherwise are excluded. |
| `IN_INDIACODE` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 1803.5 | 0 | India Code DSpace 9.1 HAL root returned HTTP 200. \| search("Information Technology Act") -> 2 item(s) \| warn: Unverified site licence: no machine-readable licence or terms page was located on indiacode.gov.in during T100 probes; confirm Government of India website copyright/reuse terms before production bulk ingestion. |
| `BR_PLANALTO_LEXML` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 6957.1 | 0 | LexML /urn/ resolver returned HTTP 200. \| search("urn:lex:br:federal:lei:2018-08-14;13709") -> 2 item(s) \| warn: Official Brazilian legislative texts are excluded from copyright under Lei nº 9.610/1998, art. 8º, IV (statutory legal-basis note; no machine-readable site licence page was located on lexml.gov.br during T100 probes — confirm before production bulk ingestion). |
| `CL_BCN_LEYCHILE` | `permitted_live` | `permitted_with_polite_rate_limiting_and_attribution` | **PASS** | 1226.6 | 0 | LeyChile obtxml idNorma=242302 returned HTTP 200. \| search("242302") -> 2 item(s) \| warn: Unverified site licence: no machine-readable licence statement was located on bcn.cl, leychile.cl, or datos.bcn.cl during T100 probes; confirm reuse terms with the Biblioteca del Congreso Nacional de Chile (BCN) before production bulk ingestion. |
| `KR_MOLEG_KLRI` | `permitted_live` | `permitted_with_api_key` | **HONESTLY_BLOCKED** | 0.3 | 0 | kr_drf_api_key_unset: KR_LAW_OC_KEY is required for structured DRF Open API; public law.go.kr HTML or verified fixture only \| search("개인정보 보호법") -> 0 item(s) \| warn: kr_drf_api_key_unset: KR_LAW_OC_KEY is required for structured DRF Open API; public law.go.kr HTML or verified fixture only |
| `CN_NPC` | `honestly_blocked` | `restricted_by_robots_txt` | **HONESTLY_BLOCKED** | 0.2 | 0 | Gate=restricted_by_robots_txt; live_requests_allowed=false; unauthorized_calls=0; health=blocked (CN_NPC live automated acquisition blocked by robots.txt policy (Disallow: /). No unauthorized HTTP request was sent to flk.npc.gov.cn.) |
| `CN_SPC_CASE_LIBRARY` | `honestly_blocked` | `blocked_by_authentication_and_database_copyright` | **HONESTLY_BLOCKED** | 0.5 | 0 | Gate=blocked_by_authentication_and_database_copyright; live_requests_allowed=false; unauthorized_calls=0; health=blocked (Access blocked (0 unauthorized requests issued): rmfyalk.court.gov.cn enforces mandatory OAuth2 SSO (code=401, msg='未登录') and asserts database copyright on /banquan.html (verified=true; aggregate counter allCount=5715, currMonth=2026-12). Use CN_SPC_GUIDING_CASES for public Guiding Cases.) |
| `US_COURTLISTENER` | `honestly_blocked` | `blocked_by_authentication` | **HONESTLY_BLOCKED** | 0.2 | 0 | Gate=blocked_by_authentication; live_requests_allowed=false; unauthorized_calls=0; health=blocked (US_COURTLISTENER v4 /search/ requires COURTLISTENER_API_TOKEN (anonymous HTTP 401); public /courts/ metadata works anonymously.) |
| `FR_LEGIFRANCE` | `honestly_blocked` | `blocked_by_authentication` | **HONESTLY_BLOCKED** | 0.2 | 0 | Gate=blocked_by_authentication; live_requests_allowed=false; unauthorized_calls=0; health=blocked (FR_LEGIFRANCE is access_blocked: PISTE OAuth2 credentials (PISTE_CLIENT_ID and PISTE_CLIENT_SECRET) are required; www.legifrance.gouv.fr is Cloudflare-protected (HTTP 403) and is never scraped.) |
