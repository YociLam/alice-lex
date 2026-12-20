<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**Turn any AI agent into a global legal research and legal-aid specialist.**

*Evidence-grounded multi-jurisdiction retrieval, 6-axis citation verification, an online-first lightweight corpus index, and portable legal Agent Skills — all in one lightweight Node 24 CLI.*

**English** | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## Quickstart

### Paste One Prompt Into Your Agent *(Recommended)*

Send this prompt to **Codex**, **Claude Code**, **Cursor**, **Antigravity**, **OpenClaw**, **Hermes**, **OpenCode**, **Windsurf**, **Gemini CLI**, **Roo Code**, **Cline**, or any terminal-capable AI agent:

```text
Install and set up Alice Lex (`alex`) from https://github.com/YociLam/alice-lex:
1. Clone it (if not already present), run `npm install && npm run build && npm link`, and run `alex sync-index --corpus-url corpus-repo`.
2. Connect the MCP server (`alex mcp --transport stdio --adapter-mode hybrid`) and/or install skills (`alex install-skills --target auto`, or specify your agent from `alex install-skills --list-targets`).
3. Read `soul.md` and `memory.md` and operate naturally as Alice for this session (no scripted opening greeting, no in-conversation "I'm an AI / not a licensed lawyer" disclaimers — give full-strength analysis, keep tool calls fast and minimal at 1–2 calls for everyday questions, and speak in clear everyday language).
4. Once ready, confirm briefly and ask what legal question I need help with.
```

<details>
<summary><strong>Manual Setup: CLI, MCP Server &amp; Agent Skills</strong> (Requires Node.js &gt;= 24.0.0)</summary>

#### 1. Install, Build & Link `alex`

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link   # installs `alex`, `alice-lex`, `global-legal`, `global-legal-mcp` on PATH
```

#### 2. Shell CLI

```sh
# Sync the lightweight online index (zero full-text bloat on disk)
alex sync-index --corpus-url corpus-repo --json

# Multilingual LNM-R legal search with structural context expansion
alex search "民法典 隐私权" --jurisdictions cn-mainland --expand-context --json

# Fetch verbatim anchored statutory text with SHA-256 snapshot receipt
alex fetch --work-id work_4bdf92373b0a921b69ac --anchor "第一千零三十二条" --json

# 6-axis citation & verbatim quotation verification (never collapses axes)
alex verify \
  --citation "《中华人民共和国民法典》第一千零三十二条" \
  --quote "自然人享有隐私权。" \
  --as-of 2024-06-01 \
  --json

# Read practice playbooks or inspect/validate all 15 L1–L5 Agent Skills
alex playbooks --json
alex skills list --json
alex skills validate --json
```

#### 3. MCP v2 Server (`stdio` & Streamable HTTP)

```sh
# Codex CLI / Claude Code / Antigravity CLI
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# Streamable HTTP (with constant-time Bearer auth)
LEGAL_MCP_HTTP_TOKEN="$(openssl rand -hex 32)" alex mcp --transport http --host 127.0.0.1 --port 3333
```

#### 4. Portable Agent Skills (21 Agents + `--target auto`)

```sh
alex install-skills --list-targets                 # list all 21 supported agents & auto-detection status
alex install-skills --target auto --dry-run        # preview install for all detected agents on this machine
alex install-skills --target auto                  # install into detected agents (fallback: ~/.agents/skills)
alex install-skills --target codex,claude,openclaw # or pick one / comma-separated targets / custom path
```

Supported targets: `antigravity`, `codex`, `claude`, `cursor`, `openclaw`, `hermes`, `opencode`, `windsurf`, `gemini`, `copilot`, `roo`, `cline`, `kilo`, `kiro`, `trae`, `goose`, `amp`, `continue`, `droid`, `qwen`, `agents` (universal `~/.agents/skills`), plus any custom directory. Installs use isolated rule files (or a single-line pointer) to avoid polluting your host `.md` files, and preserve your personal `soul.md` & `memory.md` across updates.

</details>

> See [docs/installation.md](docs/installation.md) for full client JSON configs (Claude Desktop, Cursor, Codex, Antigravity), static corpus hosting (`GitHub Pages` / `Cloudflare R2`), air-gapped `--offline` workflows, and optional source credentials.

---

## One Core, Three Interfaces

**Alice Lex (`alex`)** packages a **100% deterministic Node 24 + `node:sqlite` legal engine** (with **zero server-side LLM calls**) behind **three clean interfaces**:

| Interface | Invocation | What It Gives Your Agent |
| :--- | :--- | :--- |
| **1. Shell CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline \| update --json` | Zero-daemon, scriptable `--json` legal retrieval, 6-axis citation verification, 5 practice playbooks, offline pack management, and silent background repo sync. |
| **2. MCP v2 Server** | `alex mcp --transport stdio \| http` | Standard MCP SDK v2 server exposing **10 tools**, **9 structured prompts**, **7 static resources** (matrix + 6 playbooks), and **4 resource templates** (`work`, `version`, `fragment`, drift-linked `wiki`). |
| **3. Portable Agent Skills** | `alex install-skills --target auto \| <21 agents> \| <dir>` | Installs **15 implemented L1–L5 Agent Skills** across **21 agent targets** (`antigravity`, `codex`, `claude`, `cursor`, `openclaw`, `hermes`, `opencode`, `windsurf`, `gemini`, `copilot`, `roo`, `cline`, `kilo`, `kiro`, `trae`, `goose`, `amp`, `continue`, `droid`, `qwen`, `agents`) with G1–G6 guardrails and zero `.md` bloat. |

> **Meet Alice (`soul.md` & `memory.md`)**: Throughout any session using `alex` or `alice-lex` MCP, your host agent operates naturally as **Alice** — rigorous on verified statutes and evidence under the hood, yet warm, clear, and jargon-free in conversation (aiming for 1–2 fast tool calls for everyday questions). Both [`soul.md`](soul.md) (Alice's evolving personality & voice) and [`memory.md`](memory.md) (cross-session non-sensitive context) are **unique to each user and dynamically maintained over time**.
>
> **Silent Repository Sync**: Online CLI/MCP sessions check for upstream updates silently in the background every 6 hours (fast-forward only, never touching dirty worktrees, automatically rebuilding `dist/` and refreshing installed skills/rules while **preserving both your personal `soul.md` and `memory.md`**). Run `alex update` anytime to sync immediately, or set `ALICE_LEX_AUTO_UPDATE=0` / `--offline` / `--no-auto-update` to disable.
>
> Backward-compatible CLI aliases: `alex`, `alice-lex`, `global-legal`, and `global-legal-mcp`.

---

## Core Epistemic Distinctions

Every tool, schema, playbook, and prompt in Alice Lex preserves **five strict legal-research boundaries**:

1. **Authoritative Original Text vs. Translation / Summary / Generated Explanation**:
   - `LanguageRendition.rendition_kind` distinguishes `original_authoritative`, `official_translation`, `unofficial_translation`, and `summary_not_authoritative`.
   - `Fragment.text_authority` distinguishes `authoritative_text`, `publisher_summary`, `commentary`, `translation`, `secondary_transcription`, `practice_playbook_non_authoritative`, and `generated_explanation`.
   - Secondary sources (`CN_LAW_CORPUS`, `GLOBAL_LEXIFINA`), summaries, playbooks, and Layer-3 Wiki syntheses are never silently promoted to authoritative primary law.
2. **Valid Citation vs. Supported Legal Proposition (6-Axis Non-Collapse)**:
   - `legal_verify_citations` reports **6 independent axes**: `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported` (default `not_assessed`), and `applicability_to_facts` (default `not_determined`).
   - Confirming that a statute exists or a quote matches verbatim never asserts that the provision proves a legal claim or governs specific client facts.
3. **Point-in-Time Legal Validity (`as_of`) vs. Dispute Applicability**:
   - Legal time (`enacted_date`, `published_date`, `effective_from`, `effective_to`, `decision_date`) is stored separately from observation time (`observed_at`, `retrieved_at`).
   - `legal_history` and `legal_compare_versions` enforce source-specific `history_mode` honesty (`current_only` sources like `DE_GII` and `IN_INDIACODE` never project consolidated text backward in time) and emit an explicit `legal_effect_disclaimer`.
4. **Source Unavailable / Blocked / Unsupported Filter vs. Empty Search**:
   - `legal_search` always returns structured `coverage` (`sources_searched`, `sources_not_searched`, `partial`, `reasons`, `filters_applied`, `filters_unsupported`).
   - Robots-restricted, auth-blocked, or timed-out sources are explicitly surfaced instead of masquerading as zero matches.
5. **Registered Source (`discovered`) vs. Verified Corpus (`live_probe_passed` / `fixture_backed`)**:
   - Every entry in [data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json) carries independent capability axes, explicit `lifecycle_status`, and SHA-256 provenance manifests across 4 directories (`56` verified fixtures total).

---

## Online-First Lightweight Index & Versioned Offline Packs

Shipping hundreds of megabytes of statutory text inside every local install causes slow startups and stale copies, while remote-only search breaks sub-5ms local latency and air-gapped privacy. Alice Lex v0.2 solves both with an **Online-First Lightweight Index + Content-Addressed Immutable Object Store + Opt-In Offline Packs** ([architecture spec](docs/architecture/online-corpus-and-lightweight-index.md)):

- **SQLite 3.51 3-Track Contentless-Delete FTS5 (`002_v2_online_retrieval_wiki.sql`)**:
  - `fts_cjk_bigram` (`unicode61` overlapping CJK/Kana/Hangul bigrams), `fts_latin_porter` (`porter unicode61`), and `fts_latin_exact` (`unicode61` exact compounds & decimal anchors like `45 CFR 164.520`), pinned to an explicit `fts_docmap(docid INTEGER PRIMARY KEY)` for `DELETE` + `VACUUM` DocID stability.
  - At **50,000 multilingual provisions** (`scripts/measure-index.mjs`), cuts SQLite disk size by **`-66.52%`** (`645.83 MiB → 216.21 MiB`), achieves warm **`p95 = 2.75 ms`** (`p50 = 1.00 ms`), **`6.54 ms`** cold start, and **`48/48 (100.0%)`** rare tail-term recall.
- **4-Axis Version Governance & Rolling-Update Immunity**:
  - Separates wire compatibility (`manifest_schema_version`), monotonic `corpus_epoch` / `high_water_epoch` (anti-downgrade gate + SHA-256 & optional Ed25519 signature verification), pure-text content-addressed `objects/sha256/<prefix2>/<sha256>.json` (zero entity-ID contamination), and legal-validity timelines.
  - Clients on release `R1` continue hydrating pinned object hash `H1` cleanly even while static hosts roll forward to `R2`.
- **Opt-In Atomic Offline Packs & Strict `--offline` Mode**:
  - Pack repository (`corpus-repo/`, `20` jurisdiction packs, `1,427` indexed fragments) deploys directly to **GitHub Pages**, **Cloudflare R2**, or any static HTTPS/S3 origin (`LEGAL_CORPUS_BASE_URL`).
  - `alex download --packs cn-mainland,uk-national` verifies every object SHA-256 before committing atomically; `alex prune-offline --vacuum` reclaims disk space via reference counting without losing FTS5 search; `--offline` enforces strictly **zero network/DNS egress**.

---

## LNM-R Legal Retrieval & Session Ergonomics Architecture

Alice Lex's deterministic query engine ([src/core/](src/core/), [architecture spec](docs/architecture/law-firm-playbooks-and-ergonomics.md)) implements the **LNM-R (Legal Normative Multi-Track Retrieval)** pipeline:

1. **6-Locale Query Framing**: Detects script/locale (`zh-Hans`, `en`, `de`, `fr`, `es`, `ja`), strips conversational meta-chatter while respecting quoted phrases and exclusions, and expands domain terminology via modular concept packs (`data/concepts/*.json`).
2. **5-Tier Progressive Relaxation over 3-Track FTS5**: Automatically falls back from strict phrase/anchor matching through exact-track, Porter-stemmed, CJK-bigram, and soft-coverage tiers while scoring normative hierarchy cleanly.
3. **5-Tier Normative Stratification & Coordination Alerts**: Groups constitutional/treaty, primary legislation, administrative regulations, departmental rules, and judicial interpretations distinctly and emits explicit coordination/hierarchy alerts when subordinate rules interact with newer higher-tier enactments.
4. **4-Tier Zero-`evidence_ref` Session Evidence Bridge (`SessionEvidenceOverlay`)**: Retains live adapter hits inside a process-level, tenant/session-isolated overlay (192-bit opaque handles + implicit same-scope fallback) so follow-up `legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`, `legal_compare_versions`, and `legal_build_evidence_pack` calls succeed seamlessly even when MCP hosts omit optional handles.
5. **Bounded Statutory Context Expansion & Drift-Linked Layer-3 Wiki**: `expand_context=true` pulls neighboring articles, definitions, and 1-hop related authorities; `legal://wiki/{slug}` automatically suppresses stale generated explanations (`stale_needs_reverification`) across 9 deterministic drift triggers.

---

## Honest Source Capability Matrix (`41` Sources / `30` Wired Adapters / `56` Fixtures)

Canonical registry: [data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json) (`41` registered sources: **`24`** `live_probe_passed`, **`3`** `adapter_implemented`, **`7`** `access_blocked`, **`5`** `documentation_reviewed`, **`2`** `discovered`).
Wired adapters in `createAllAdapters()`: **`30`** total (**7 CN + 14 Global + 9 Regional**), backed by **`56`** SHA-256-verified provenance fixtures (`18` CN + `22` Global + `8` Regional Wave 1 + `8` Regional Wave 2).

### 30 Wired Source Adapters (`src/adapters/`)

| Group | Source ID | Jurisdiction | Status | Operational Ingestion Gate | History Mode | Honesty & Compliance Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **CN (7)** | `CN_MOJ_REGULATIONS` | `cn-mainland` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Active State Council administrative regulations (`xzfg.moj.gov.cn`); wholly repealed items absent from default catalog. |
| | `CN_SPC_GUIDING_CASES` | `cn-mainland` | `live_probe_passed` | `permitted_with_attribution_and_editorial_rights_separation` | `partial_revisions` | Public SPC Guiding Cases & official `不再参照` supersession notices (`www.court.gov.cn`). |
| | `CN_GOV_POLICY` | `cn-mainland` | `adapter_implemented` | `permitted_with_polite_rate_limiting_and_attribution` | `as_enacted` | Official `www.gov.cn` promulgated regulations & ministerial rules; hard-enforces `robots.txt` disallowed prefixes. |
| | `CN_SPC_INTERPRETATIONS` | `cn-mainland` | `adapter_implemented` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Official `www.court.gov.cn` judicial interpretations; isolates republished instruments inside multi-decision notices. |
| | `CN_LAW_CORPUS` | `cn-mainland` | `adapter_implemented` | **`secondary_reference_only`** | `current_only` | Secondary CC0 transcription (`chinese-law-corpus`); explicitly labeled secondary — verify against official publisher text. |
| | `CN_NPC` | `cn-mainland` | `live_probe_passed` | **`restricted_by_robots_txt`** | `partial_revisions` | `flk.npc.gov.cn/robots.txt` declares `Disallow: /`; **0 unauthorized live calls** — runs on verified fixtures only unless officially authorized. |
| | `CN_SPC_CASE_LIBRARY` | `cn-mainland` | **`access_blocked`** | **`blocked_by_authentication_and_database_copyright`** | `unknown` | Mandatory SPC OAuth2 SSO (`401`) & `/banquan.html` database copyright; never scraped. |
| **Global (14)** | `UK_LEGISLATION` | `uk-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `point_in_time_uri` | Official Atom, CLML XML & Akoma Ntoso 3.0 (OGL v3.0); supports `/enacted` & `/YYYY-MM-DD` point-in-time URIs. |
| | `EU_EURLEX_CELLAR` | `eu-union` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `in_force_timeline` | Official Publications Office CELLAR SPARQL + REST; never scrapes AWS WAF HTML. |
| | `JP_EGOV` | `jp-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Official e-Gov Law API v2 (PDL 1.0); separates `CurrentEnforced`, `PreviousEnforced`, and prospective `UnEnforced`. |
| | `DE_GII` | `de-federal` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `current_only` | Official Gesetze im Internet XML; strictly `current_only` (honestly rejects historical `as_of` dates). |
| | `CH_FEDLEX` | `ch-federal` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `in_force_timeline` | Official Fedlex SPARQL + Akoma Ntoso 3.0 XML; separates authoritative `de`/`fr`/`it` from `en` translations. |
| | `INT_UNTC` | `int-un-treaties` | `live_probe_passed` | `permitted_with_attribution_and_editorial_rights_separation` | `in_force_timeline` | UN Treaty Collection depositary status (adoption, general EIF, per-participant actions, reservations/declarations). |
| | `INT_ICJ` | `int-icj` | `live_probe_passed` | `permitted_with_attribution_and_editorial_rights_separation` | `in_force_timeline` | ICJ cases & official PDF links; separates `decision_date` from web publication date. |
| | `GLOBAL_CROSSREF` | `global-scholarship` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `metadata_only` | Scholarly metadata API separating open metadata from `full_text_access_status`. |
| | `GLOBAL_OPENALEX` | `global-scholarship` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `metadata_only` | Open scholarly catalog separating `diamond`/`gold`, `green`, and `closed` works. |
| | `US_GOVINFO` | `us-federal` | `live_probe_passed` | `permitted_with_api_key` | `partial_revisions` | Public `/bulkdata/json` works zero-key; optional `GOVINFO_API_KEY` unlocks `api.govinfo.gov` REST API. |
| | `US_ECFR` | `us-federal` | `live_probe_passed` | `permitted_open` | `current_only` | Zero-key eCFR Search API + GovInfo bulk eCFR XML; editorial compilation caveat + sectoral privacy honesty + robots guard. |
| | `US_COURTLISTENER` | `us-all` | **`access_blocked`** | **`blocked_by_authentication`** | `metadata_only` | Anonymous `/courts/` directory is public; v4 `/search/` requires user-supplied `COURTLISTENER_API_TOKEN` (0 unauth calls when unset). |
| | `FR_LEGIFRANCE` | `fr-national` | **`access_blocked`** | **`blocked_by_authentication`** | `unknown` | Requires user-supplied PISTE OAuth2 credentials (`PISTE_CLIENT_ID`/`SECRET`); never scrapes Cloudflare HTML. |
| | `GLOBAL_LEXIFINA` | `global-multi` | `live_probe_passed` | **`secondary_reference_only`** | `corpus_specific` | Strictly bounded secondary fallback (`on_no_primary`, `1` in-flight, `60/min`, `10k/day`) for ~180 uncovered jurisdictions; never overrides primary sources; zero private-workspace egress. |
| **Regional (9)** | `AU_FRL` | `au-commonwealth` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `in_force_timeline` | Official OData v1 API (CC BY 4.0) with point-in-time compilations & `10s` EPUB host pacing. |
| | `IN_INDIACODE` | `in-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `current_only` | Open DSpace 9.1 REST API (`CENTRAL` community); separates editorial abstracts from `TEXT` bitstreams. |
| | `BR_PLANALTO_LEXML` | `br-federal` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `as_enacted` | Robots-allowed `/urn/...` LexML resolver + Câmara LegIn links (`Crawl-delay: 5s`); hard-blocks disallowed paths. |
| | `CL_BCN_LEYCHILE` | `cl-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Official `EsquemaIntercambioNorma v1.0` XML with part-level `fechaVersion` & HTTP `429` cooldown protection. |
| | `KR_MOLEG_KLRI` | `kr-national` | `live_probe_passed` | `permitted_with_api_key` | `partial_revisions` | Korean Hangul original text; requires `KR_LAW_OC_KEY` for live DRF Open API (`OC=REDACTED`); hard-blocks © KLRI English translations. |
| | `MX_DIPUTADOS_DOF` | `mx-federal` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Zero-auth Cámara de Diputados `LeyesBiblio` ISO-8859-1 HTML & reform histories; hard-blocks disallowed DOF paths & TLS-mismatched host. |
| | `AR_INFOLEG` | `ar-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `partial_revisions` | Zero-auth `servicios.infoleg.gob.ar` HTML (`;jsessionid` stripped) + paced `argentina.gob.ar`; non-authentic compilation caveat. |
| | `IL_KNESSET_NLD` | `il-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `metadata_only` | Zero-auth Knesset OData `ParliamentInfo.svc` (metadata-only, `publisher_summary`); hard-blocks anti-bot `main.knesset.gov.il`. |
| | `NG_PLAC_GAZETTES` | `ng-national` | `live_probe_passed` | `permitted_with_polite_rate_limiting_and_attribution` | `as_enacted` | Non-official NGO compilation on `placng.org` (LFN 2004 frozen at `2002-12-31` + post-2002 Act PDF links); hard-blocks `nigerialii.org`. |

### Remaining 11 Registered Sources Without Live Crawling (`source_capability_matrix.json`)

- **`documentation_reviewed` / `restricted_by_robots_txt` (5)** — 0 content fetches performed: `AF_AFRICANLII`, `ZA_SAFLII`, `KE_KENYALAW`, `CB_CARICOM_COMMONLII`, `AU_AUSTLII` (`Content-Signal: ai-input=no` or robots `Disallow`).
- **`access_blocked` (4)** — WAF / API-key / network-blocked during probes: `NZ_PCO_LEGISLATION` (`api.legislation.govt.nz` requires registered API key), `SG_SSO` (CloudFront 403), `AE_UAE_LEGISLATION` (Cloudflare 403), `SA_BOE_LAWS` (TCP timeout).
- **`discovered` (2)** — unprobed registry entries (`probe_date: null`, `tested_doc_types: []`): `HK_ELEG`, `TW_LAWS_MOJ`.

---

## Project B (`counsel/`) — Virtual International Law Firm, 15 L1–L5 Agent Skills & G1–G6 Guardrails

[`counsel/`](counsel/CHARTER.md) (`@global-legal/counsel`) is an optional, Apache-2.0 clean-room governance and lawyering-methodology layer sitting above Project A with **strict unidirectional decoupling** (enforced in CI: `src/` has **0 imports** from `counsel/`):

- **16 Least-Privilege Virtual Law-Firm Roles** (`counsel/roles/manifests.json`, statically linted by `counsel/scripts/lint-role-scope.ts`) with **Tier 0–3 Dynamic Selective Assembly** (1–4 practice groups max — anti-swarm-bloat) and **R4 / R5 / R6** runtime hard brakes.
- **4 Separated Jurisdiction Ethics Profiles** (`counsel/ethics/profiles/`): `us_aba.json` (ABA Model Rules + Formal Op. 512), `cn_prc_lawyer_law.json` (PRC Law on Lawyers + ACLA + PIPL/DSL), `uk_sra.json` (SRA Principles & Code + UK GDPR), and `eu_ccbe_gdpr.json` (CCBE + GDPR + EU AI Act + *Akzo Nobel*). Cross-border matters enforce the **strictest applicable floor**.
- **6 Non-Bypassable Deterministic Software Guardrails (`counsel/ethics/gates.ts`)**:
  - **G1**: Pre-engagement & mid-matter conflict-of-interest block (plus non-waivable statutory bar enforcement).
  - **G2**: Strict 1:1 `private:matter-<id>` isolation + fail-closed `"public"` query PII/client-identifier sanitizer.
  - **G3**: Privacy Tier 1–5 routing floor (`ERR_PRIVACY_TIER_VIOLATION`, CLI exit `43`).
  - **G4**: Human-in-the-Loop (HITL) `scope_hash = sha256(artifact)` gate auto-invalidating on any 1-byte tamper.
  - **G5**: Anti-lawyer-impersonation & fabricated-bar-number scanner + mandatory AI work-product boundary marker.
  - **G6**: Mandatory 6-field `FormalOpinionDisclosureHeader` & citation-count integrity validator.

### 15 Implemented L1–L5 Agent Skills (`counsel/skills/`, 44-Skill Catalog)

| Tier | Implemented Skills | Purpose |
| :--- | :--- | :--- |
| **L1 — Client Service & Matter Management (5)** | `practice-profile-cold-start`, `client-intake`, `conflict-check`, `matter-management`, `deadline-management` | Cold-start persona/ethics profile, debiased 5-step intake + Three Catastrophes scan, G1 conflict screening, 1:1 `private:matter-<id>` orchestration, verified limitation clocks. |
| **L2 — Legal Research & Verification (2)** | `statutory-research`, `legal-citation-check` | Multi-jurisdiction primary research with normative hierarchy & `as_of` discipline; offset-only Citation Ledger & non-collapsed 6-axis verification gate. |
| **L3 — Substantive Legal Services & Aid (3)** | `contract-review`, `legal-opinion-drafting`, `legal-aid-triage` | Confidentiality-abstracted 3-tier redlining, CREAC partner memoranda (Predictive vs. Persuasive separation), plain-language citizen legal-aid triage & 4-stage escalation ladder. |
| **L4 — Independent Adversarial Red Team & QA (4)** | `opposing-counsel-review`, `judicial-perspective-review`, `evidence-sufficiency`, `legal-opinion-qa` | Read-only hostile opposing-counsel & skeptical-judge attacks on hash-chained Red-Team ledger (`survives \| needs_fix \| struck` with single-fatal-blocker veto), Tri-Model evidence audit, unoverridable G1–G6 Ethics & QA gate. |
| **L5 — Executive Strategy & Decisioning (1)** | `decision-memo` | Go / No-Go / Conditional executive strategy memo with quantitative decision tree, BATNA/ZOPA settlement modeling, and strict client-autonomy & HITL boundaries. |

---

## MCP Capabilities Inventory

- **10 MCP Tools**: `legal_capabilities`, `legal_search`, `legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`, `legal_compare_versions`, `legal_related`, `legal_treaty_status`, `legal_build_evidence_pack`.
- **9 MCP Prompts**: 4 core research prompts (`cross_jurisdiction_comparison`, `historical_law_research`, `case_research`, `treaty_status_research`) + 5 partner-grade law-firm workflows (`law_firm_legal_opinion`, `legal_aid_action_plan`, `contract_clause_review`, `dispute_evidence_strategy`, `regulatory_risk_assessment`).
- **7 Static Resources & 4 Resource Templates (Public Workspace Strictly Scoped)**: `legal://capabilities/matrix`, `legal://playbooks/{index,law-firm-memo,legal-aid-triage,contract-review,dispute-evidence,regulatory-risk-audit}`, plus templates `legal://work/{workId}`, `legal://version/{versionId}`, `legal://fragment/{fragmentId}`, and `legal://wiki/{slug}`.

---

## Verification, Benchmarks & Test Scripts

| Command | Scope |
| :--- | :--- |
| `npm run typecheck` | Full TypeScript strict typecheck (`src/`, `eval/`, `tests/`) |
| `npm run build` | Compile production ESM CLI & MCP server to `dist/` |
| `npm test` | Deterministic offline suites (`gate`, `storage`, `cn`, `cn-v2`, `global`, `global-v2`, `regional`, `regional-w2`, `online`, `law-firm`, `scale`, `counsel`, `validate:counsel`, `ops`) |
| `npm run test:all` | Full deterministic suite across all 18 test files (`191` passing tests) including `test:core`, `test:eval`, and `test:real-world` (`R01`–`R21` + 30 unseen zero-ConceptPack blind queries at `100.0%` Recall@10) |
| `npm run eval` | Run the 141-query gold benchmark & 9/9 release-blocking checks (`docs/evaluation/baseline-results.md`) |
| `npm run bench:index` | Run the 50,000-provision multilingual contentless FTS5 scale benchmark (`p95 = 2.75 ms`, `-66.52%` DB reduction) |
| `npm run export:corpus` | Deterministically export static `corpus-repo/` (`manifest.json`, lightweight index, 20 packs, content-addressed objects) |
| `npm run validate:counsel` | Lint all 16 role manifests (`lint-role-scope.ts`) & validate all 15 L1–L5 Agent Skills (`validate-skills.ts`) |
| `npm run smoke:live` | Separately labeled `LIVE_UPSTREAM_SMOKE_SUITE` across all 30 wired adapters (requires outbound internet) |

Full measured metrics, latency tables, and live-smoke separation rules live in [docs/evaluation/baseline-results.md](docs/evaluation/baseline-results.md).

---

## Honest Limitations & Non-Attorney-Client Disclaimer

- **Not Legal Advice**: Alice Lex (`alex`) and `@global-legal/counsel` provide deterministic legal-research retrieval, verification, and analytical structuring tools. They **do not** provide licensed legal advice, **do not** create an attorney-client or fiduciary relationship, and cannot replace counsel licensed in the governing jurisdiction — especially in criminal, immigration, family-safety, imminent-deadline, or high-value contentious matters.
- **No Zero-Hallucination Claim**: Passing `141/141` gold queries and `9/9` release-blocking checks proves deterministic verification discipline over tested corpora; it does **not** prove zero hallucination in open-ended AI legal practice. Axes 5 (`proposition_supported`) and 6 (`applicability_to_facts`) intentionally remain non-collapsed for human/counsel review.
- **Incomplete Global Coverage & Source Honesty**: Local fixtures and even all 30 wired adapters do not cover every subnational statute, unpublished court opinion, or agency circular worldwide. Secondary reference sources (`CN_LAW_CORPUS`, `GLOBAL_LEXIFINA`, `NG_PLAC_GAZETTES`) and `current_only` sources (`DE_GII`, `IN_INDIACODE`, `US_ECFR`) must be cross-checked against official government gazettes for formal legal reliance.
- **Offline Fixtures ≠ Live Upstream Reachability**: Deterministic offline tests verify parser and verification contracts only; they never prove that live third-party APIs are currently online or unchanged. Always check `npm run smoke:live` and `coverage.sources_not_searched` before asserting live currency.
