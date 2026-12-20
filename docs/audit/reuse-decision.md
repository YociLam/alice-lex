# Reuse & Technical Stack Feasibility Audit (T010)

**Audit Date**: `2026-12-20` (UTC probes captured `2026-12-19T16:27Z–16:35Z`)  
**Host Verified**: macOS `arm64`, Node.js `v24.15.0` (bundled SQLite `3.51.3` via `node:sqlite`), npm `11.12.1`, system SQLite CLI `3.54.0`  
**Raw Probe Evidence**: [`data/probes/reuse-probe-evidence.json`](../../data/probes/reuse-probe-evidence.json)

---

## 1. Executive Decision Matrix

| Component / Target | Observed Version / Pin | Audit Verdict | Phase 1 Role |
|---|---|---|---|
| `lexifina/global-law` (top-level repo & tools) | Commit `33b94aeb3280` (`2026-12-19`), CC0-1.0 | **Selective pattern & design reuse only** | Reuse architectural patterns (distinct `in_force`/`enacted`/`published` dates, mandatory `caveats`, official-URL citation contracts, repeal-notice detection). Do **not** clone full submodules or adopt as primary runtime. |
| `lexifina/china-law` (`china/national/acts`) | Commit `f8e74e179f93` (`2026-12-19`), ~956 MB, collection paused `2026-11-21` | **Reject as primary; build independent CN connectors** | Do **not** proxy or ingest directly as authoritative CN source (collection paused, third-party mirror provenance for `flk.npc.gov.cn`, 27 unrecognized commit kinds misread as statutes, broken citation/number lookup and hierarchy ranking). |
| `lexifina/united-kingdom-law` (`united-kingdom/uk/legislation`) | Commit `8aa2ead9c483` (`2026-12-10`), ~242 MB | **Independent connector (`legislation.gov.uk` OpenAPI/XML)** | Build direct `legislation.gov.uk` connector; Lexifina's UK corpus is stale (`2026-10-28`), holds current-only text for 4,375 Acts despite `history: "in-force"`, lacks citation rules, and adds CC BY 4.0 attribution obligations on top of OGL v3.0. |
| `lexifina/germany-law` (`germany/bund/acts`) | Commit `e792bbe6f9ec` (`2026-12-19`), ~13.8 GB | **Independent connector (`gesetze-im-internet.de` XML) + optional secondary historical reference** | Build direct GII XML connector for current federal statutes (explicitly marking historical limits). Reject cloning the 13.8 GB / 6.7M-commit repo; optionally consult hosted Lexifina MCP only as a clearly labelled secondary historical-diff reference with strict disclaimers. |
| `lexifina/japan-law` (`japan/national/acts`) | Commit `b4469f0c4b0a` (`2026-12-10`), ~523 MB | **Independent connector (`laws.e-gov.go.jp` API v2 + bulk XML)** | Build direct e-Gov Law API v2 connector; Lexifina's hosted JP server currently drops 92 already-in-force amendments due to `mishiko` future-branch drift and adds derivative PDL 1.0 attribution chains. |
| GovInfo Official MCP Preview (`https://api.govinfo.gov/mcp`) | `govinfo-mcp-server@1.0.0` (Public Preview MVP) | **Reject as primary backend; build direct GovInfo REST + Bulk XML connector** | Direct REST API (`api.govinfo.gov`) + USLM Bulk Data (`/bulkdata`) is primary. Public Preview MCP exposes only 2 tools (`searchGovInfo`, `describePackageOrGranule`), requires the same `api.data.gov` key, and lacks `/collections`, `/published`, `/related`, and structured XML parsing. |
| `@ansvar/chinese-law-mcp` | `3.0.0` (published `2026-02-25`, deprecated `2026-05-02`) | **Reject completely** | Deprecated on npm, 74.07 MB static SQLite tarball, legacy `@modelcontextprotocol/sdk@^1.25.3`, native `better-sqlite3` dependency. |
| MCP TypeScript SDK | **v2**: `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/node@2.1.3` | **Adopt v2 (`2.6.0`)** | v2 is the official stable line implementing MCP `2026-07-28` with native stdio, Streamable HTTP (`createMcpHandler`), `outputSchema`, and `structuredContent`. v1 (`@modelcontextprotocol/sdk@1.32.3`) exits its 6-month maintenance window ~`2027-01-27`. |
| Local SQLite & Full-Text Search | Built-in `node:sqlite` (`DatabaseSync`, SQLite `3.51.3`, `ENABLE_FTS5`) | **Adopt `node:sqlite` + Dual-Track FTS5 (`SearchAdapter`)** | Reject `better-sqlite3@13.2.0` in Phase 1 (zero native C++ compilation risk). Pair `unicode61` + application-layer CJK overlapping-bigram shadow column (using contiguous FTS5 phrase queries) with `porter unicode61` for European/ASCII stemming. |

---

## 2. Audit 1 — `lexifina/global-law` Infrastructure & Corpus Sample

### 2.1 Top-Level Repository & Catalog Profile
- **Repository**: `https://github.com/lexifina/global-law` (default branch `main`, HEAD commit `33b94aeb328044bd6373e9f85c8308a78fa55648`, committed `2026-12-19T07:47:58Z`, 2,558 stars).
- **Scale & Architecture**: 1,118 git-submodule corpora (`432` national, `686` subnational) indexed by a 1.76 MB `manifest.json` and `.gitmodules` (184.9 KB). Local execution uses Python 3.9+ and raw `git` commands (`tools/law.py`, `tools/mcp_server.py`).
- **Observed History Modes (`manifest.json`, `N = 1,118`)**:
  - `in-force`: `745` (66.6%)
  - `as-enacted`: `219` (19.6%)
  - `current-only`: `129` (11.5%)
  - `metadata-only`: `12` (1.1%)
  - `undeclared`: `7` (0.6%)
  - `replayed`: `6` (0.5%)
- **Observed Freshness (`data/freshness.json`, `as_of: 2026-12-19`)**:
  - Overall (`1,118` corpora): `49` `current` (4.4%), `538` `pending-change` (48.1%), `484` `stale` (43.3%), `47` `unverified` (4.2%). Only **0.5%** (`6`) verified in the last 7 days and **21.9%** (`245`) in the last 30 days.
  - National level (`432` corpora): only **`5` `current` (1.2%)**, `193` `pending-change`, `188` `stale`, `46` `unverified`; only **1.4%** verified within 7 days (its own national freshness threshold).
- **Hosted MCP Endpoint (`https://global-law.lexifina.com/mcp`)**:
  - Streamable HTTP, no authentication, refreshed at 03:00 and 15:00 UTC.
  - Operational limits: `60` tool calls/minute, `10,000`/day per IP, `1` concurrent call, `95 s` server timeout (`120 s` local).
  - Live probe (`initialize`, `tools/list`, `read_law`, `find_provision`, `search_law`, `resolve_citations`) returned HTTP `200` in `436–1,476 ms` (`serverInfo: global-law@1.1.1`). However, the hosted deployment served only `972` of `991` loaded corpora (`19` unserved) vs `1,118` declared in `main`, confirming deployment lag and partial coverage.

### 2.2 Per-Corpus Empirical Evaluation (Mainland China + UK, Germany, Japan)

| Criterion | China (`china/national/acts`) | UK (`united-kingdom/uk/legislation`) | Germany (`germany/bund/acts`) | Japan (`japan/national/acts`) |
|---|---|---|---|---|
| **Submodule Repo & Pin** | `lexifina/china-law`, `f8e74e17` (`2026-12-19`), `979,057 KB` (~956 MB) | `lexifina/united-kingdom-law`, `8aa2ead9` (`2026-12-10`), `248,117 KB` (~242 MB) | `lexifina/germany-law`, `e792bbe6` (`2026-12-19`), `14,508,243 KB` (~13.8 GB) | `lexifina/japan-law`, `b4469f0c` (`2026-12-10`), `536,064 KB` (~523 MB) |
| **Original-Source Fidelity & Publisher Links** | Mixed. Constitution/NPC laws link to `www.npc.gov.cn` gazette PDFs, **but `flk.npc.gov.cn` is NOT fetched directly** due to its `robots.txt` automated-collection ban; since `2026-11-20` Word files & metadata come from third-party mirrors (`lawtext/law-flk-vol1/2`, `twang2218`, `chengzi_h`, `just-laws`). `rmfyalk.court.gov.cn` and `wenshu.court.gov.cn` are excluded. | High fidelity for included texts. Direct XML from `legislation.gov.uk`; `read_law` emits point-in-time provision URLs (`.../ukpga/2018/12/section/8/2026-01-01`). | High for current GII XML, indirect for 2019–2026 history (QuantLaw daily GitHub archive of `gesetze-im-internet.de`) and 1949–2019 Grundgesetz (`c3e/grundgesetz-dev` DocPatch). Publisher links show **today's text only** (`gesetze-im-internet.de/gg/art_1.html`). | High fidelity from official Digital Agency e-Gov bulk XML + Law API v2 (`laws.e-gov.go.jp`). Links point to whole-act API XML (`law_data/...xml`), not HTML article anchors. Japanese only (ruby stripped, no English translations). |
| **History Mode, Date Range & Update Lag** | Declared `in-force` (`1982-12-04` to `2026-11-01` in manifest; repo paused at `2026-11-21` with 173,430 commits). Freshness: **`stale`** (`last_verified: 2026-10-28`). Manifest drifts badly from repo (`acts: 173` vs 474 law versions + regulations + local rules + cases in repo). | Derived `in-force` (`1801-06-20` to `2026-11-03`), **but misleading**: `corpus.json` admits 4,375 Acts hold **current text only** (wholly repealed Acts excluded); only 9 EHC provisions, 26 SIs, and 2 backfilled Acts have point-in-time history. Freshness: **`stale`** (`last_verified: 2026-10-28`). | Derived `in-force` (`1949-05-24` Grundgesetz; `2019-06-10` to `2026-10-28`/`2026-12-18` federal acts). Freshness says `current` (`2026-12-18`), **yet 5,281 of 6,163 acts (85.7%) remain `unverified`** and latest check raised `verify-differ` & `audit-disagrees` flags. | Declared `in-force` (`1872-11-09` to `2026-11-02`; 8,982–9,004 current laws; 5,505 with revision history mostly post-2017, ~3,493 current-only). Freshness: **`stale`** (`last_verified: 2026-11-06`). **Critical live defect**: `mishiko` future branch is behind `main`, leaving **92 already-in-force changes** (incl. `2026-11-02` APPI amendment) unread on hosted MCP. |
| **Exact Date Semantics** | `In-force:` trailer (`enacted` recorded separately, `published` often `null`). 184 guiding cases lacked git-readable `In-force:` until `Redates:` patches on `2026-12-19` assigned `Issued` day as `In-force`. 530 treaties dated by signature/ratification pending effective date; 2,133 local regulations held for missing dates. | `In-force:` trailer (`Enacted`/`Made` secondary). First commit of each instrument conflates Royal Assent/making date into `In-force:` (`baseline_note`). Backfilled history uses `Kind: correction` + `Corrects:` overlays. Live `read_law` misattributed `last_change.law` on DPA 2018 s.8 to base Act instead of amending SI. | **`In-Kraft` is NOT guaranteed legal effective date** for non-GG federal statutes: `corpus.json` states it is the day Gesetze im Internet **published/observed** the change (`Beobachtet` baseline), corrected only where footnotes yield `In-Kraft-laut-Fussnote`. Pre-1970 git commit timestamps are synthetic `1970-01-01`. 20,367 Niedersachsen commits required `Redates:` patches on `2026-12-19`. | `In-force:` trailer (施行日), `Kind: expiry` for e-Gov `Expire` status, promulgated-but-unenforced versions isolated on `mishiko` branch. Pre-2017 first revisions are publisher baseline snapshots, not enactment versions. |
| **Citation Resolution & Search Quality** | **Poor**. Live `resolve_citations` completely missed `中华人民共和国民法典 第一千零三十二条`. Live `find_provision("民法典 1032")` failed (`no file of it is 1032`) despite `法律/民法典/第1032条.md` existing. Live `search_law("隐私权")` ranked a county HR bureau trial rule above the Civil Code. Live `read_law` emitted 27 unrecognized `Kind:` values misclassified as statutes. | **Mixed**. `find_provision("Data Protection Act 2018 section 8")` succeeded (`442 ms`), **but `resolve_citations` missed it completely** because `corpus.json` declares no citation rule (`warnings: ["corpus.json has no citation rule"]`). | **Broken for BGB**. Live `resolve_citations("§ 823 Abs. 1 BGB")` mapped to `germany/bund/acts/bgb/0823.md` and returned **`not in the record at any date`** (citation rule only covers `grundgesetz/artikel/`). Live `search_law("Kaufvertrag")` ranked Bundestag Drucksachen & BGH/OLG rulings ahead of BGB § 433. | **Adequate pattern, noisy ranking**. `corpus.json` has strong kanji numeral rules (`十六条の二`, lookaround guards), but `find_provision("第九条")` returned 1910 tariff appendix tables ahead of Constitution Art. 9 (`477 ms`). |
| **Corpus-Specific Licensing (Distinct from Top-Level CC0)** | Lexifina metadata: CC0-1.0. Official PRC texts rely on **PRC Copyright Law Art. 5** (not protected by copyright; editorial matter & mandatory national standards excluded; CPC Party regulations noted as uncertain under Art. 5). **Mixed third-party provenance**: `lawtext/law-flk-vol1/2` (no stated license), `twang2218` (Apache-2.0), `chengzi_h` (CC0), `just-laws` (**MIT** notice required), plus 64 government sites carrying copy/mirror reservations. | **Three distinct licenses (NOT CC0)**: (1) Legislation text: **Crown & database right under OGL v3.0** (requires attribution + non-endorsement notice); (2) Git history arrangement & commit messages: **CC BY 4.0** (© Lexifina); (3) `tools/ukhistory.py`: **MIT**. | Lexifina metadata: CC0-1.0. Official German statutory texts cite **§ 5 Abs. 1–2 UrhG** (exempt from copyright; must not be altered and must attribute source; editorial headnotes/annotations stripped). | Lexifina metadata: CC0-1.0. Official Japanese texts under **PDL 1.0 (Public Data License 1.0, Digital Agency)** — requires explicit source attribution **and** derivative-modification disclosure (`を加工して作成`). |
| **Latency, Partial Results & Resource Cost** | Hosted `read_law` `1,452 ms`, `search_law` `1,191 ms` (truncated to 40 of 325 provisions). Local clone requires ~956 MB disk & 173k commits. | Hosted `read_law` `436 ms`, `find_provision` `442 ms`. Local clone ~242 MB. | Hosted `read_law` `437 ms`, `search_law` `898 ms` (indexed on hosted; truncated to 40 of 4,458). **Local clone is prohibitive (~13.8 GB, 6.7M commits, 6.1M files)**: native `git grep` times out/truncates without building a custom local search index. | Hosted `read_law` `444 ms`, `find_provision` `477 ms`. Local clone ~523 MB. |

*Additional manifest anomalies observed*: `european-union/union/acts` (`44,798` acts, `stale` since `2026-11-03`) reports a corrupted sentinel `history_from: "1001-01-01"`; `united-states/federal/usc` (`stale` since `2026-11-10`) triggers the manifest warning `"corpus.json has no citation rule"` despite carrying an auxiliary citation block, and mixes OCR'd 1926–1988 Library of Congress scans with GovInfo annual editions.

### 2.3 `lexifina/global-law` Reuse Recommendation
1. **Do NOT use `lexifina/global-law` (hosted or cloned) as a primary production backend** for Mainland China, UK, Germany, Japan, US, or EU. Staleness (only 1.2% of national corpora `current`), paused China collection, third-party mirror chains for `flk.npc.gov.cn`, `mishiko` branch loss of 92 active Japanese laws, UK current-only mislabeling, broken cross-jurisdiction citation resolution, and multi-gigabyte git storage make it unsuitable as a source of truth.
2. **Adopt selective CC0 design/code patterns** into Global Legal MCP's own canonical schema and tool contracts:
   - Explicit separation of `in_force_date`, `enacted_date`, `published_date`, `observed_date`, and `history_mode` (`in-force` | `current-only` | `as-enacted` | `replayed` | `metadata-only`).
   - Mandatory per-response `caveats[]` and `cite.official_url` pointing strictly to authoritative publishers (never mirroring repositories).
   - Conservative repeal-notice detection heuristics and CJK/kanji article-number regex patterns (adapted into our own normalized citation parser, fixing the Arabic-to-Chinese numeral failure observed in Lexifina).
3. **Optional Phase 2+ Secondary Historical Adapter (Strictly Scoped)**: If historical word-level `blame`/`diff` is requested for jurisdictions whose official portals lack point-in-time archives (e.g., Germany post-2019 GII), an opt-in, rate-limited secondary adapter to `https://global-law.lexifina.com/mcp` may be considered **only** with explicit `source_authority: "secondary_third_party"` labeling, freshness timestamps, and corpus-specific license attribution (OGL v3.0 / CC BY 4.0 / PDL 1.0 / § 5 UrhG). Never invoke it for Mainland China without independent official-source verification.

---

## 3. Audit 2 — GovInfo Official MCP Preview & APIs

### 3.1 Inspected Sources & Live Probes
- **Developer Hub**: `https://www.govinfo.gov/developers` (HTTP `200`, `61,870` bytes).
- **Official MCP Docs**: `https://github.com/usgpo/api/blob/main/docs/mcp.md` (HTTP `200`, `3,152` bytes) and `usgpo/api/README.md` (HTTP `200`).
- **Official MCP Endpoint**: `https://api.govinfo.gov/mcp`.
  - Unauthenticated `POST initialize`: HTTP **`401`** (`1,079 ms`), `{"error": {"code": "API_KEY_MISSING", "message": "No api_key was supplied. Get one at https://www.govinfo.gov/api-signup"}}`.
  - Documented public `DEMO_KEY` (`x-api-key: DEMO_KEY`):
    - `POST initialize`: HTTP **`200`** (`1,146 ms`), `serverInfo: {"name": "govinfo-mcp-server", "version": "1.0.0"}`, `protocolVersion: "2025-03-26"`, stateless (`mcp-session-id: null`).
    - `POST tools/list`: HTTP **`200`** (`300 ms`), exposing **exactly 2 tools**:
      1. `searchGovInfo`: takes `userQuery`, `pageSize` (typed as `string`), `offsetMark`, `sortField` (`relevancy | dateIssued | dateIngested | lastModified`), `sortOrder`, and `timePhrase` (restricted to relative phrases: `today`, `yesterday`, `this week`, `last week`, `this month`, `last month`).
      2. `describePackageOrGranule`: takes `accessId` only; returns package/granule metadata summary, rendition links (HTML/PDF/XML/ZIP, MODS/PREMIS), and optional excerpt.
- **Direct REST API Live Probe**:
  - `GET https://api.govinfo.gov/collections?api_key=DEMO_KEY`: HTTP **`200`** (`2,252 ms`), returning **42 official collections**, including `USCODE` (`1,561` packages, `2,036,143` granules), `CFR` (`6,683` packages, `7,872,999` granules), `FR` (`22,870` packages, `1,017,557` granules), `PLAW` (`6,053` packages), `STATUTE` (`138` packages, `117,217` granules), `BILLS` (`293,419` packages), `BILLSTATUS` (`174,709` packages), `COMPS` (`2,743` packages), `USCOURTS` (`2,198,268` packages, `4,685,442` granules), and `USREPORTS` (`586` packages, `37,092` granules).
  - OpenAPI spec at `https://api.govinfo.gov/docs/api.json` returned HTTP `200` (`49,499` bytes).
- **Authentication & Quotas**: Both GovInfo REST API and GovInfo MCP require the same `api.data.gov` API key (`x-api-key` header or `api_key` query param). Documented default rate limits: `36,000` req/hour, `1,200` req/min, `40` req/sec.

### 3.2 Stability Limits & Reuse Decision
- **Preview Limitations**: GovInfo MCP is explicitly labeled **Public Preview (MVP)** to gather developer feedback, with no SLA or schema-stability guarantee. Its 2-tool surface omits critical legal-research primitives already available in the stable REST API: `/collections` incremental sync (`lastModifiedStartDate`), `/published` date-range queries (`dateIssued` vs `lastModified`), `/related` legislative cross-references (Bill ↔ Public Law ↔ Statutes at Large ↔ US Code ↔ CFR/FR via RIN), direct USLM XML/HTML/PDF rendition retrieval, and structured granule enumeration. Furthermore, `searchGovInfo` embeds prompt-engineering instructions tailored to conversational LLMs rather than deterministic backend pipelines.
- **Decision**: **Build a direct `US_GOVINFO` connector against the stable GovInfo REST API (`api.govinfo.gov`) + Bulk Data XML (`/bulkdata`, USLM)** as the primary US federal statutory backend. Do **not** wrap `https://api.govinfo.gov/mcp` as a production dependency; monitor `usgpo/api` issues for GA maturity only.

---

## 4. Audit 3 — Deprecated Package Lead (`@ansvar/chinese-law-mcp`)

- **Inspection Method**: Read-only `npm view @ansvar/chinese-law-mcp --json` (not installed).
- **Observed Metadata**:
  - Latest version: `3.0.0` (published `2026-02-25T18:55:51Z`, last modified `2026-05-02T05:46:04Z`, `gitHead: 6697aab9353a4a10c167da41bb88cdc784160095`, license `Apache-2.0`).
  - **Official Deprecation Field**:
    > `"Ansvar MCP servers are now distributed as source from github.com/Ansvar-Systems/chinese-law-mcp under Apache 2.0. Self-hosting instructions: see the repo README. Hosted gateway: ansvar.eu"`
  - **Technical Red Flags**:
    1. **Deprecated & unmaintained on npm** since May 2026.
    2. **Bloated static snapshot**: `unpackedSize: 74,067,731` bytes (~74.07 MB) shipping a frozen prebuilt SQLite database inside the npm package, violating live provenance and freshness requirements.
    3. **Legacy stack**: pinned to `@modelcontextprotocol/sdk@^1.25.3` (v1), `@ansvar/mcp-sqlite@^1.0.3`, and native `better-sqlite3@^12.6.2`.
- **Decision**: **Strictly reject** `@ansvar/chinese-law-mcp` as a production or development dependency.

---

## 5. Audit 4 — TypeScript MCP SDK & Local Storage/Search Stack (Node v24.15.0)

### 5.1 Official MCP TypeScript SDK (`v1` vs `v2`)
Live npm registry queries (`2026-12-19T16:30Z–16:34Z`) and official `modelcontextprotocol/typescript-sdk` documentation verify that **v2 is the current stable release line**:

| Package | Latest Stable | Published | Node Engine | License | Role & Key Exports |
|---|---|---|---|---|---|
| `@modelcontextprotocol/sdk` (v1) | `1.32.3` | `2026-12-17` | `>=18` | MIT | **Legacy maintenance branch**. Official README states v1 receives fixes for ≥6 months after v2 GA (`2026-07-27`), meaning support expires ~`2027-01-27`. Heavy bundled deps (`express`, `hono`, `ajv`, `cors`). |
| `@modelcontextprotocol/server` (v2) | **`2.6.0`** | `2026-12-17` | `>=20` | Apache-2.0 | **Recommended primary server SDK** (MCP `2026-07-28` spec). Exports `.`, `./stdio` (`StdioServerTransport`), `./ext/tasks`, `./validators/ajv`. First-class **`createMcpHandler`** (Web Standard Streamable HTTP), **`outputSchema`**, and **`structuredContent`** via Standard Schema (`zod/v4`). |
| `@modelcontextprotocol/client` (v2) | **`2.6.0`** | `2026-12-17` | `>=20` | Apache-2.0 | **Recommended client SDK** for integration/contract tests and optional upstream MCP adapters. |
| `@modelcontextprotocol/node` (v2) | **`2.1.3`** | `2026-12-17` | `>=20` | Apache-2.0 | Thin Node.js `IncomingMessage`/`ServerResponse` Streamable HTTP adapter (`hono` + `@hono/node-server`). |
| `@modelcontextprotocol/core` (v2) | `2.6.0` | `2026-12-17` | `>=20` | Apache-2.0 | Shared protocol types & schemas (pulled automatically by `server`/`client`). |
| `zod` | **`4.6.7`** | `2026-10-12` | any | MIT | Required by MCP v2 (`zod: ^4.2.0`); import via `zod/v4` or `zod`. |
| `typescript` / `tsx` | `7.1.2` / `4.23.16` | `2026-12-17` / `2026-12-12` | `>=16.20` / `>=18` | Apache-2.0 / MIT | **Important TS ≥6/7 gotcha** (per `@modelcontextprotocol/server` README): explicitly set `"types": ["node"]` in `tsconfig.json` `compilerOptions` because TS ≥6.0 no longer auto-includes `@types/*` and published `.d.mts` references `Buffer`. |

### 5.2 Local SQLite (`node:sqlite` vs `better-sqlite3`) & FTS5 CJK Benchmark
Verified directly on this host (`Node.js v24.15.0`, `darwin-arm64`):
- **Built-in `node:sqlite` (`DatabaseSync`)**: Ships SQLite **`3.51.3`** with compile options `ENABLE_FTS5`, `ENABLE_FTS3`, `ENABLE_RTREE`, `ENABLE_MATH_FUNCTIONS`, `THREADSAFE=1`. **Zero native compilation, zero `node-gyp`, zero ABI mismatch risk.**
- **`better-sqlite3@13.2.0`**: Requires `node-addon-api@^8.0.0` and platform-specific native binaries (`./darwin-arm64`, etc.). Adds supply-chain and cross-platform native build risk with no compelling Phase 1 advantage over built-in `node:sqlite` for read-heavy local corpus indexing and caching.
- **Empirical Multilingual & CJK FTS5 Probe** (9 test queries across Chinese, Japanese, English, and German legal provisions):

| FTS5 Tokenizer / Strategy | Supported on Node 24 | Exact Pass | `民法典` (3-char ZH) | `合同` (2-char ZH) | `隐私权` (3-char ZH) | `個人情報` (4-char JA) | `GDPR` / `Article 6` / `Kaufvertrag` | Key Finding |
|---|---|---|---|---|---|---|---|---|
| `unicode61` | Yes | **4 / 9** | FAIL (0) | FAIL (0) | FAIL (0) | FAIL (0) | PASS | Treats continuous unspaced CJK clauses as single giant tokens; unusable for ZH/JA. |
| `porter unicode61` | Yes | **4 / 9** | FAIL (0) | FAIL (0) | FAIL (0) | FAIL (0) | PASS (+ English stemming) | Correctly stems `process` → `processing` and `contracts` → `contract`, but 0% CJK recall. |
| `trigram` | Yes | **8 / 9** | PASS | **FAIL (0)** | PASS | PASS | PASS | **Fails on all 2-character CJK legal terms** (`合同`, `侵权`, `刑法`, `婚姻`, `诉讼`) because trigram strictly requires ≥3 characters. |
| `unicode61` + CJK overlapping-bigram shadow column | Yes | **9 / 9** | PASS | **PASS** | PASS | PASS | PASS | 100% recall across 2-char & 3+-char CJK + Latin/ASCII. |

- **Contiguous Phrase Precision Check**: Verified against a decoy document containing `民法` and `法典` separated across a sentence (`该民法原则同样适用于其他重要法典编纂工作`):
  - `AND` query (`"民法" AND "法典"`) produced a **false positive** on the decoy.
  - **Contiguous FTS5 bigram phrase query (`"民法 法典"`)** matched **only** the true Civil Code provision (`true-civil-code`), eliminating cross-sentence false positives while preserving 2-character recall (`"合同"`).
- **Micro-Benchmark (2,000 bilingual legal provisions in memory)**:
  - Bulk transaction insert + CJK bigram FTS5 indexing: **`39.59 ms`** (~50,500 docs/sec).
  - Top-20 CJK query (`隐私权`): **`0.119 ms`**.

### 5.3 Recommended Pinned Phase 1 Stack & Search-Adapter Boundary
- **Exact Pinned Dependencies** (`package.json` for Phase 1):
  - Runtime: Node.js `24.15.0` (`engines.node: ">=24.0.0"`)
  - `dependencies`:
    - `"@modelcontextprotocol/server": "2.6.0"`
    - `"@modelcontextprotocol/client": "2.6.0"`
    - `"@modelcontextprotocol/node": "2.1.3"`
    - `"zod": "4.6.7"`
  - `devDependencies`:
    - `"typescript": "7.1.2"`
    - `"tsx": "4.23.16"`
    - `"@types/node": "^24.0.0"` (pin exact patch version when initializing `package-lock.json`)
  - Testing: Built-in `node:test` + `node:assert/strict` (zero extra test-runner dependency required).
  - Storage: Built-in `node:sqlite` (`DatabaseSync`, WAL mode + `PRAGMA foreign_keys = ON`).
- **Phase 1 `SearchAdapter` Boundary**:
  - Define a storage-agnostic `SearchAdapter` interface (`indexProvision`, `removeProvision`, `search`, `healthCheck`) behind `src/storage/search-adapter.ts` so Phase 2+ can swap or layer hybrid/vector or external full-text engines without changing MCP tool contracts.
  - Implement `SqliteDualFtsSearchAdapter` for Phase 1 using two synchronized FTS5 tables (or dual indexed columns) inside `node:sqlite`:
    1. **`fts_cjk_bigram`** (`tokenize="unicode61"`): populated with overlapping CJK bigrams (unigrams preserved for 1-char CJK runs) plus lowercased alphanumeric/section tokens (`§`, `art`, `1032`); queries compile each contiguous CJK run of length ≥2 into an **FTS5 contiguous phrase** (`"民法 法典"`), guaranteeing both 2-char CJK recall and exact phrase ordering.
    2. **`fts_latin_porter`** (`tokenize="porter unicode61"`): populated with original normalized text for English/European morphological stemming (`processing` ↔ `process`, `contracts` ↔ `contract`) and exact citation tokens (`Article 6`, `GDPR`, `§ 433`).
  - Rank fusion combines BM25 scores with **statutory hierarchy weighting** (Constitution > National Statutes > Administrative Regulations / Judicial Interpretations > Departmental / Local Rules > Cases) so county normative notices never outrank national codes (directly fixing the defect observed in `lexifina/china-law`).
