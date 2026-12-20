# Online-First Corpus Governance, Contentless FTS5 Lightweight Index & Static Hosting Guide (v2)

**Document Version:** `2.0.0`  
**Status:** Authoritative Engineering Specification (Aligned with `002_v2_online_retrieval_wiki.sql`, `src/contracts/corpus.ts`, `src/storage/online-corpus.ts`, and `scripts/measure-index.mjs`)  
**Runtime Baseline:** Node.js `v24.15.0` (built-in `node:sqlite`, SQLite `3.51.3`, `ENABLE_FTS5`), TypeScript ESM, Zod `4.6.7`.

---

## 1. Architectural Overview: Online-First Lightweight Index + Opt-In Offline Packs

Shipping hundreds of megabytes of verbatim multi-jurisdiction statutory text inside every local installation creates slow installs, bloated SQLite files, and stale local copies. Conversely, pushing search to a remote server breaks local latency budgets (`< 50 ms`), privacy isolation, and offline resilience.

Global Legal MCP v2 solves both problems with an **Online-First Lightweight Index + Content-Addressed Immutable Object Store + Opt-In Offline Pack** architecture backed by SQLite `3.51+` contentless-delete FTS5 (`content='', contentless_delete=1`):

1. **Local Lightweight Index (`online_lightweight`, default):** Stores canonical metadata (`jurisdictions`, `sources`, `acquisition_snapshots`, `legal_works`, `legal_versions`, `language_renditions`, `legal_aliases`), bounded `snippet_preview` (`<= 200` chars), content-addressed pointers (`remote_content_path`, `remote_content_sha256`, `content_byte_length`), and a **full-vocabulary 3-track contentless FTS5 inverted index**—while keeping `fragments.original_text = ''`, `fragments.normalized_text = ''`, and `text_stored_locally = 0`.
2. **On-Demand Verified Text Hydration:** When `legal_fetch`, `legal_verify_citations`, `legal_compare_versions`, or `legal_build_evidence_pack` requires verbatim statutory text for a non-local fragment, `OnlineCorpusClient.hydrateFragmentText()` resolves `local_sqlite → BoundedLruTextCache (256 entries / 16 MiB) → objects/sha256/<prefix2>/<sha256>.json` with **mandatory SHA-256 and UTF-8 byte-length verification** on every read.
3. **Opt-In Atomic Offline Packs (`offline_downloaded`) & Hybrid Cache (`hybrid_cache`):** Users can download jurisdiction packs (`cn-mainland`, `eu-union`, `uk-national`, `--packs all`, etc.) in a single atomic SQLite transaction for strict zero-network `--offline` use, or enable TTL-bounded write-through caching (`hybrid_cache`, public workspace only, default 24 h TTL).

```mermaid
flowchart LR
    subgraph Origin["Static HTTPS / File Origin (GitHub Pages · Cloudflare R2 · AWS S3)"]
        M["manifest.json\n(Replaced Last · max-age=60)"]
        I["index/lightweight-index-e<N>.json\n(Immutable · SHA-256 Verified)"]
        P["packs/<pack_id>-e<N>.pack.json\n(Opt-In Offline Bundles)"]
        O["objects/sha256/<p2>/<sha256>.json\n(Pure Verbatim Text · Immutable 1y Cache)"]
    end

    subgraph Local["Local Node 24 + node:sqlite Client"]
        Client["OnlineCorpusClient\n(4-Axis Version Gate · SHA-256 + Ed25519)"]
        LRU["BoundedLruTextCache\n(256 entries / 16 MiB\nKey: origin + content_sha256)"]
        SQLite[("SQLite 3.51 DB\n001 Immutable + 002 Contentless FTS5\nfts_docmap + corpus_sync_state +\noffline_pack_installs/fragments")]
    end

    M --> Client
    I --> Client
    P --> Client
    Client -- "Atomic BEGIN IMMEDIATE TX" --> SQLite
    O -- "Pinned H1 Fetch\n(Rolling-Update Immune)" --> Client
    Client --> LRU
    LRU --> SQLite
```

### Storage Modes (`StorageModeSchema`)

| Mode | Durable Local Text (`text_stored_locally`) | Network Behavior | Primary Use Case |
|---|---|---|---|
| `online_lightweight` *(default)* | `0` for remote-indexed fragments; `1` for any explicitly installed offline packs | Syncs lightweight index and hydrates verbatim text on demand into RAM `BoundedLruTextCache` (`256` entries / `16 MiB`). | Fast local `< 5 ms` multilingual search with minimal disk footprint (`-66.52%` at 50k provisions). |
| `offline_downloaded` (`--offline`) | `1` for downloaded packs | **Strictly ZERO network / DNS / status checks.** Missing local text raises `CorpusOfflineError` (`CORPUS_OFFLINE_UNAVAILABLE`). | Air-gapped laptops, flights, sovereign/privileged legal environments. |
| `hybrid_cache` | `1` for installed packs + TTL-expiring public fragments (`cache_expires_at`, default 24 h) | Reads local SQLite first; hydrates expired/missing public fragments from origin and writes through to SQLite (public scope only). | Repeated offline-resilient research over hot statutes without downloading entire jurisdictions. |

---

## 2. Four-Axis Version Governance (`src/contracts/corpus.ts`, `src/storage/online-corpus.ts`)

Conflating wire format, release sequence, text bytes, and statutory effective dates breaks either caching, security, or legal accuracy. Global Legal MCP v2 strictly separates **four orthogonal version axes**:

| Axis | Canonical Fields | Enforced Invariants & Error Class |
|---|---|---|
| **1. Reader & Wire Compatibility** | `manifest_schema_version` (`"1.0.0"`, `SUPPORTED_MANIFEST_SCHEMA_MAJOR = 1`), `min_mcp_version` | Semver major mismatch or `clientMcpVersion < min_mcp_version` fails closed **before** mutating SQLite (`CorpusSchemaIncompatibleError` / `CORPUS_SCHEMA_INCOMPATIBLE`). |
| **2. Publication Epoch & Cryptographic Trust** | `origin_id`, `corpus_epoch` (positive monotonic int), `high_water_epoch`, `corpus_release`, `manifest_sha256`, optional `key_id` + Ed25519 `signature` | `manifest_sha256` is always verified over `canonicalJsonStringify(CorpusManifestPayload)` (recursive key-sorted JSON). Same `corpus_epoch` with different `manifest_sha256` raises `CorpusEpochConflictError` (`CORPUS_EPOCH_CONFLICT`, even on read-only `checkForUpdates`). `remote_epoch < high_water_epoch` raises `CorpusDowngradeError` (`CORPUS_DOWNGRADE_REJECTED`) unless explicitly overridden via `allowDowngrade: true`. |
| **3. Content-Addressed Object Identity** | `remote_content_path` (`objects/sha256/<p2>/<sha256>.json`), `remote_content_sha256`, `content_byte_length` | Every object is strictly validated against `ContentAddressedTextObjectSchema` (`{ content_sha256, byte_length, original_text }` `.strict()`). Any byte-length or SHA-256 mismatch invalidates LRU and raises `CorpusIntegrityError` (`CORPUS_INTEGRITY_ERROR`). |
| **4. Legal-Validity Timeline & Provenance** | `legal_versions.version_id`, `effective_from`, `effective_to`, `status`, `history_mode`, `acquisition_snapshots.sha256` (`snapshot_hash`) | Completely independent of publication epoch and object hash: a new `corpus_epoch` may leave a statute's legal version unchanged; conversely, an express repeal notice or commencement date changes legal status even when statutory text bytes are 100% identical. |

### Trust Modes (`CorpusTrustModeSchema`)
- **Mandatory SHA-256 Integrity (always on):** Every `manifest.json`, lightweight index, offline pack, and content-addressed text object is SHA-256-verified in all modes (`file://`, `http://`, `https://`).
- **Configurable Ed25519 Verification:**
  - `ed25519_optional` *(default)*: Verifies Ed25519 signature over canonical manifest payload bytes via Node's built-in `crypto.verify(null, ...)` whenever a public key (`publicKeyPem`) is configured; records `signature_verified: true|false` transparently in `corpus_sync_state`.
  - `ed25519_required`: Hard-fails if `publicKeyPem` or `manifest.signature` is absent or invalid (recommended for production HTTPS origins).
  - `sha256_only`: Skips asymmetric signature checks while retaining full SHA-256 enforcement.

### Security Guards on Origin Resolution (`assertSafeRelativeAssetPath`)
- Only `https:`, `http:`, and `file:` base origins are accepted (`CorpusOriginError` otherwise).
- Every relative asset path in manifests and fragment pointers is checked before and after `decodeURIComponent`: rejects null bytes, backslashes, leading `/`, URI schemes, empty segments, `.` and `..` traversal, cross-origin URL resolution, and `file://` symlink escapes via `fs.realpathSync()`.

---

## 3. Content-Addressed `objects/sha256/` Invariant & Rolling-Update Immunity

### Pure-Text Object Invariant (Zero Entity-ID Contamination)

Every object at `objects/sha256/<prefix2>/<content_sha256>.json` MUST contain **pure text only** (`ContentAddressedTextObjectSchema.strict()`):

```json
{
  "content_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "byte_length": 412,
  "original_text": "第一条 为了规范..."
}
```

**Why entity IDs (`fragment_id`, `version_id`, `work_id`) are strictly forbidden inside `objects/sha256/*`:**
Distinct legal versions (e.g., an unchanged Article 1 across a 2011 and 2026 revision of a statute) or parallel instruments frequently share identical UTF-8 wording and therefore map to the same `content_sha256`. Storing pure text guarantees collision-free deduplication while the signed lightweight index binds each distinct `(work_id, version_id, fragment_id, anchor, snapshot_hash)` to that shared hash.

### Rolling-Update Immunity (`R1 → R2` While Pinned `H1` Hydrates)

Because each local fragment pins its exact immutable `remote_content_path` (`objects/sha256/<p2>/<H1>.json`) and `remote_content_sha256 = H1`:
- When the publisher rolls the static origin forward from release `R1` (`corpus_epoch = 1`) to `R2` (`corpus_epoch = 2`, introducing `H2` for amended provisions), **`objects/sha256/<p2>/<H1>.json` remains untouched on the static origin**.
- Any client still on `R1` continues to hydrate `H1` cleanly with 100% SHA-256 verification and zero mid-session corruption.
- Running `checkForUpdates()` / `status --check-remote` surfaces `update_available: true` and `latest_known_remote_epoch = 2` non-destructively until the operator syncs.

---

## 4. SQLite 3.51 Contentless-Delete 3-Track FTS5 & 50,000-Provision Scale Benchmark

### 4.1 Why `content='', contentless_delete=1` + `fts_docmap` (`002_v2_online_retrieval_wiki.sql`)

Migration `001_initial_schema.sql` remains **byte-for-byte immutable** (preserving `_schema_migrations` checksum verification). Migration `002_v2_online_retrieval_wiki.sql` introduces:

1. **Explicit Stable `fts_docmap` Table:**
   ```sql
   CREATE TABLE IF NOT EXISTS fts_docmap (
     docid INTEGER PRIMARY KEY,
     fragment_id TEXT NOT NULL UNIQUE REFERENCES fragments(fragment_id) ON DELETE CASCADE
   );
   ```
   SQLite tables without an explicit `INTEGER PRIMARY KEY` can silently renumber implicit `rowid` values during `VACUUM` after row deletions, which would corrupt FTS5 `rowid` pointers. Using an explicit `fts_docmap.docid INTEGER PRIMARY KEY` guarantees **permanent DocID stability across `DELETE` + `VACUUM`**.
2. **3-Track Contentless-Delete FTS5 Virtual Tables:**
   - `fts_cjk_bigram` (`content='', contentless_delete=1, tokenize='unicode61'`) — overlapping 2-char CJK/Kana/Hangul bigrams + alphanumeric identifiers.
   - `fts_latin_porter` (`content='', contentless_delete=1, tokenize='porter unicode61'`) — English/European Porter-stemmed recall.
   - `fts_latin_exact` (`content='', contentless_delete=1, tokenize='unicode61'`) — unstemmed exact precision for German compounds (`Mieterhöhung`, `Kündigungsschutz`), French/Spanish inflections, and decimal statutory locators (`45 CFR 164.520`).
3. **Automatic Cleanup Trigger:** `trg_fts_docmap_after_delete` deletes the matching `rowid = OLD.docid` from all 3 contentless FTS5 tables whenever a `fts_docmap` or cascading `fragments` row is deleted.
4. **Full-Vocabulary Recall Without `_content` Duplication:** Unlike ordinary FTS5 tables (which store full duplicate `_content` shadow tables alongside `fragments.original_text` and `fragments.normalized_text`) and unlike lossy 48-token truncation projections (which drop rare tail clauses in long regulations), `content='', contentless_delete=1` stores **zero text content tables** while indexing **100% of every provision's normalized vocabulary**, preserving `bm25()`, contiguous CJK phrases, and exact `DELETE`.

### 4.2 Critical SQLite Query-Planner Invariant (`ANALYZE` & FTS5 `'optimize'`)

When bulk-populating a contentless FTS5 database via `fts_docmap`, executing SQLite's standard build-time finalization sequence:
```sql
INSERT INTO fts_cjk_bigram(fts_cjk_bigram) VALUES('optimize');
INSERT INTO fts_latin_porter(fts_latin_porter) VALUES('optimize');
INSERT INTO fts_latin_exact(fts_latin_exact) VALUES('optimize');
ANALYZE;
VACUUM;
```
populates `sqlite_stat1` so SQLite's query planner drives every search from the FTS5 inverted index (`O(k)`) rather than scanning `legal_works → fragments → fts_docmap → fts` (`O(N)`):

```text
SCAN fts VIRTUAL TABLE INDEX 0:M3
SEARCH dm USING INTEGER PRIMARY KEY (rowid=?)
SEARCH f USING INDEX sqlite_autoindex_fragments_1 (fragment_id=?)
SEARCH w USING INDEX sqlite_autoindex_legal_works_1 (work_id=?)
SEARCH v USING COVERING INDEX sqlite_autoindex_legal_versions_1 (version_id=?)
SEARCH r USING COVERING INDEX sqlite_autoindex_language_renditions_1 (rendition_id=?)
```

Without `ANALYZE;`, an un-analyzed DB can degrade warm p95 by >50× because SQLite probes FTS5 inside a full `fragments` scan. Corpus index builders and bulk sync operations should always run `ANALYZE;` after major bulk loads.

### 4.3 Measured 50,000-Provision Multilingual Benchmark Results (`scripts/measure-index.mjs`)

Reproduce at any time with:
```bash
node --import tsx scripts/measure-index.mjs --provisions 50000 --queries 200 --json
```

**Measured Reference Run (Deterministic `seed=20261220`, 50,000 provisions across `zh-Hans` / `en` / `de` / `ja`, 12,500 per language, 32 statutory works, 94,021,483 B raw UTF-8 text):**

| Metric | Measured Value | Release Gate | Status |
|---|---|---|---|
| **Hardware & Runtime** | Apple M3 Max (16 cores, 131,072 MiB RAM, `darwin/arm64`), Node `v24.15.0`, SQLite `3.51.3` | — | Recorded |
| **`001` Baseline DB Size** *(ordinary FTS5 + local body, post-VACUUM)* | `677,203,968 B` (`645.83 MiB`; `13,544.08 B/provision`) | Baseline | — |
| **`002` Lightweight Contentless DB Size** *(3 tracks + `fts_docmap`, post-VACUUM)* | `226,713,600 B` (`216.21 MiB`; `4,534.27 B/provision`) | — | — |
| **SQLite Disk Size Reduction** | **`66.52%`** (`450,490,368 B` / `429.62 MiB` saved) | **`> 60%`** | **PASS** |
| **Build Throughput (`002` Lightweight)** | `13,243.25 ms` (`3,775.51 provisions/sec`) | — | Recorded |
| **Cold Start** *(re-open persisted 50k DB + `migrate()` + 1st search)* | **`6.5425 ms`** (`open+migrate = 1.1609 ms`, `first_query = 5.3816 ms`) | — | Recorded |
| **Warm Query Latency (`n = 200`) — p50** | **`1.0024 ms`** (`min = 0.1723 ms`, `mean = 1.1816 ms`) | — | Recorded |
| **Warm Query Latency (`n = 200`) — p95** | **`2.7455 ms`** (`p90 = 2.3973 ms`) | **`< 50 ms`** | **PASS (18.2× margin)** |
| **Warm Query Latency (`n = 200`) — p99 / max** | **`3.6045 ms`** / `4.2204 ms` | — | Recorded |
| **Per-Language Warm p95 (`n = 50` each)** | `zh-Hans: 2.6241 ms` · `en: 2.2370 ms` · `de: 2.6369 ms` · `ja: 3.4548 ms` | `< 50 ms` | **PASS** |
| **Rare Tail-Term Recall (past 180-char preview)** | **`48/48 (100.0%)`** (`12/12` each across `zh-Hans`, `en`, `de`, `ja`) | **`100%`** | **PASS** |
| **Peak Process RSS / End Heap** | **`136.02 MiB`** peak RSS (`136.00 MiB` end RSS, `22.58 MiB` heap used) | — | Recorded |

---

## 5. Lifecycle Operations: Sync, Atomic Pack Install, Rollback, `prune-offline` & Staleness

### 5.1 Non-Blocking `sync-index` (`syncLightweightIndex`)
1. Fetches and verifies `manifest.json` (all 4 axes + SHA-256 + Ed25519 policy) and `manifest.index.path` (`byte_length` + `sha256` + `corpus_epoch` equality) **before opening any SQLite write transaction**.
2. Inside one `BEGIN IMMEDIATE` transaction:
   - Upserts parent entities in FK order (`jurisdictions → sources → acquisition_snapshots → legal_works → legal_versions → language_renditions`).
   - Compares each fragment's incoming `remote_content_sha256` and installed pack `work_version_digests`: **preserves unchanged local offline pack text in place** (`text_stored_locally = 1`) so syncing never blocks or wipes valid offline packs.
   - Updates changed/new fragments to pointer-only (`text_stored_locally = 0`, `original_text = ''`) and indexes full vocabulary into all 3 contentless FTS5 tracks via `searchAdapter.indexFragmentWithText()`.
   - Marks affected installed packs `needs_refresh = 1` (non-blocking notice) without aborting the sync.
   - Advances `corpus_sync_state` (`high_water_epoch = max(prev, incoming)`, `generation += 1`) and fires the `onEpochChanged` hook inside the same commit.

### 5.2 Atomic Offline Pack Download (`downloadOfflinePacks`)
1. **Delta Skip:** Compares requested packs against `offline_pack_installs`; skips any pack whose `pack_sha256`, `corpus_epoch`, `needs_refresh = 0`, and local fragment completeness already match.
2. **Pre-Commit Staging & Total Verification:** Downloads and verifies **every** pack's `byte_length`, `sha256`, `corpus_epoch`, **every** embedded content-addressed object (`sha256Hex(UTF8(original_text))` + `byte_length`), and **every** fragment-to-object reference in RAM before mutating SQLite.
3. **Single-Transaction Commit / Full Rollback:** Commits lightweight index (if needed), `offline_pack_installs`, `offline_pack_fragments`, fragment bodies (`text_stored_locally = 1`), and FTS5 updates inside ONE `BEGIN IMMEDIATE` transaction. Any corrupt object or unknown `fragment_id` rolls back the entire installation cleanly—zero half-installed packs.

### 5.3 Anti-Downgrade Protection & Controlled Rollback (`--allow-downgrade`)
- By default, attempting to sync or download a manifest with `corpus_epoch < high_water_epoch` fails immediately with `CorpusDowngradeError`, preventing replay/downgrade attacks against a compromised mirror.
- When an operator intentionally rolls back to a verified historical release, passing `--allow-downgrade` (`{ allowDowngrade: true }`) allows activation while **preserving `high_water_epoch`** (so subsequent default syncs cannot silently downgrade again).
- Every rollback fires `onEpochChanged` with `is_rollback: true` so dependent Layer-3 Wiki pages receive `epoch_rollback_requires_recheck` and are flagged `stale_needs_reverification`.

### 5.4 Reference-Counted `prune-offline` (`pruneOfflinePacks`)
Packs can share statutory provisions (for example, a cross-border or supranational pack referencing works also included in a national pack). `offline_pack_fragments(pack_id, fragment_id, content_sha256)` implements reference-counted ownership:
1. Deletes the selected pack(s) from `offline_pack_installs` (`ON DELETE CASCADE` removes only their membership rows in `offline_pack_fragments`).
2. Checks remaining owners per candidate `fragment_id`:
   - If remaining owner count `=== 0`: blanks `original_text = ''`, `normalized_text = ''`, sets `text_stored_locally = 0`, and clears `cache_expires_at`—**without touching `fts_docmap` or the 3 contentless FTS5 tables**.
   - If remaining owner count `> 0`: preserves local text intact (`fragments_retained_by_other_packs`).
3. With `--vacuum`, executes `PRAGMA wal_checkpoint(TRUNCATE); VACUUM;` to return freed pages to the OS. Full-text search continues at 100% recall, and any pruned fragment re-hydrates transparently from `objects/sha256/` when online.

### 5.5 Pack Staleness & Layer-3 Drift-Linked Wiki Invalidation
- **Pack Staleness (`getCorpusStatus()`):** Each installed pack independently reports:
  ```text
  age_days = (now_ms - Date.parse(downloaded_at)) / 86_400_000
  is_stale = (age_days >= stale_after_days)
          || (latest_known_remote_epoch !== null && pack.corpus_epoch < latest_known_remote_epoch)
  ```
  alongside `needs_refresh` (set when `sync-index` detects content or work-digest changes affecting that pack) and `last_remote_check_at`.
- **Layer-3 Legal Wiki (`legal_wiki_pages` + `legal_wiki_citations`, `src/ops/wiki-dependencies.ts`):**
  - Composite primary key `(workspace_scope, slug)` prevents cross-workspace slug collisions and tenant leakage.
  - Enforces `text_authority = 'generated_explanation'`; `legal://wiki/{slug}` suppresses stale prose by default when `status = 'stale_needs_reverification'`.
  - Pure deterministic evaluator `evaluateWikiInvalidation()` invalidates pages across **9 reason codes**: `snapshot_hash_changed`, `content_sha256_changed`, `fragment_or_work_removed`, `version_status_changed` (catches status-only changes with unchanged text!), `source_gate_changed`, `new_related_authority_added` (e.g., `amends`/`repeals`/`supersedes`/`interprets`/`implements` or inverses), `prospective_commencement_reached` (`effective_from <= current_civil_date`), `watched_domain_new_enactment`, and `epoch_rollback_requires_recheck`.

---

## 6. Static Hosting & Publishing Guide (GitHub Pages · Cloudflare R2 · AWS S3)

Because every index, pack, and text object is plain static JSON with cryptographic SHA-256 verification and optional Ed25519 manifest signatures, **no dynamic backend server is needed** to host a global legal corpus origin.

### 6.1 Canonical Static Origin Directory Layout

```text
corpus-repo/
├── manifest.json                              # Active release pointer (UPLOAD LAST; short TTL)
├── index/
│   └── lightweight-index-e<epoch>.json        # Versioned lightweight index (immutable)
├── packs/
│   └── <pack_id>-e<epoch>.pack.json           # Versioned offline packs (immutable)
└── objects/
    └── sha256/
        └── <prefix2>/
            └── <content_sha256>.json          # Pure-text immutable objects (shared across epochs)
```

### 6.2 Zero-Downtime Atomic Publish Ordering (Mandatory Across All Hosts)

To guarantee rolling-update immunity (`R1 → R2`) with zero broken reads:
1. **Never delete historical `objects/sha256/*`** referenced by any still-supported release window (keep at least 30–90 days of retired objects reachable so `R1` clients finish hydrating `H1`).
2. **Upload immutable assets FIRST:** `objects/sha256/**` → `index/lightweight-index-e<N>.json` → `packs/*-e<N>.pack.json`.
3. **Verify uploaded assets** over the public HTTPS endpoint (byte length + SHA-256 match).
4. **Upload `manifest.json` LAST** (short cache TTL) so clients only see epoch `N` once every referenced file is live globally.

### 6.3 Recommended HTTP Headers

| Path Pattern | `Cache-Control` | `Content-Type` | Notes |
|---|---|---|---|
| `objects/sha256/**` | `public, max-age=31536000, immutable` | `application/json; charset=utf-8` | Content-addressed; bytes never change for a given SHA-256. |
| `index/*-e*.json`, `packs/*-e*.pack.json` | `public, max-age=31536000, immutable` | `application/json; charset=utf-8` | Epoch-suffixed immutable artifacts. |
| `manifest.json` | `public, max-age=60, must-revalidate` | `application/json; charset=utf-8` | Fast propagation of new `corpus_epoch` releases. |

### 6.4 Platform Configuration Recipes

#### Option A: GitHub Pages (Zero-Cost Open Public Corpus)
- Best for community or evaluation corpora under GitHub Pages' 1 GB site / 100 GB monthly soft bandwidth envelope.
- Publish via GitHub Actions (`actions/upload-pages-artifact` + `actions/deploy-pages`) from a dedicated release workflow (never commit bulk `objects/sha256/` payloads to your main code branch).
- Add an empty `.nojekyll` file at the published root so GitHub Pages serves every JSON path verbatim.
- Configure clients with:
  ```bash
  export LEGAL_CORPUS_BASE_URL="https://<org>.github.io/<corpus-repo>/"
  ```

#### Option B: Cloudflare R2 + Custom Domain (Recommended for Production Global Egress)
- **Zero egress fees**, global edge caching, S3-compatible upload API, and exact per-prefix `Cache-Control` headers.
- Create an R2 bucket (e.g. `global-legal-corpus`) with a custom domain (`https://corpus.example.org/`) and public read-only access (or Cloudflare Access for private firm mirrors).
- Upload immutable assets first, then `manifest.json` last using Wrangler or AWS CLI pointed at the R2 S3 endpoint:
  ```bash
  # 1. Immutable objects, versioned index, and packs (1-year immutable cache)
  aws s3 sync ./corpus-repo/objects s3://global-legal-corpus/objects \
    --endpoint-url "https://<ACCOUNT_ID>.r2.cloudflarestorage.com" \
    --content-type "application/json; charset=utf-8" \
    --cache-control "public, max-age=31536000, immutable" \
    --size-only

  aws s3 sync ./corpus-repo/index s3://global-legal-corpus/index \
    --endpoint-url "https://<ACCOUNT_ID>.r2.cloudflarestorage.com" \
    --content-type "application/json; charset=utf-8" \
    --cache-control "public, max-age=31536000, immutable"

  aws s3 sync ./corpus-repo/packs s3://global-legal-corpus/packs \
    --endpoint-url "https://<ACCOUNT_ID>.r2.cloudflarestorage.com" \
    --content-type "application/json; charset=utf-8" \
    --cache-control "public, max-age=31536000, immutable"

  # 2. Root manifest LAST (short revalidation TTL)
  aws s3 cp ./corpus-repo/manifest.json s3://global-legal-corpus/manifest.json \
    --endpoint-url "https://<ACCOUNT_ID>.r2.cloudflarestorage.com" \
    --content-type "application/json; charset=utf-8" \
    --cache-control "public, max-age=60, must-revalidate"
  ```
- Enable CORS `GET`/`HEAD` (`AllowedOrigins: ["*"]`) if browser-hosted tools inspect manifests.

#### Option C: AWS S3 + CloudFront (Enterprise / Sovereign VPC Mirrors)
- Create a private S3 bucket fronted by CloudFront with Origin Access Control (OAC), TLS 1.3, and automatic gzip/Brotli compression on `application/json`.
- Use the exact same two-step `aws s3 sync` (immutable objects/index/packs first) → `aws s3 cp manifest.json` last, followed by a single-path CloudFront invalidation for `/manifest.json` only:
  ```bash
  aws cloudfront create-invalidation \
    --distribution-id <DIST_ID> \
    --paths "/manifest.json"
  ```
- For enterprise private deployments, enable `trustMode: "ed25519_required"` and pin the build pipeline's Ed25519 public key in client configuration (`LEGAL_CORPUS_PUBLIC_KEY`), rotating keys cleanly via `manifest.key_id`.

### 6.5 Client Verification Smoke Check

After deploying to any static host, verify end-to-end integrity and latency with:
```bash
# Sync lightweight index and inspect 4-axis version state & signature verification
global-legal sync-index --corpus-url https://corpus.example.org/ --json
global-legal status --corpus-url https://corpus.example.org/ --check-remote --json

# Optionally materialize offline packs, then test strict zero-egress offline mode
global-legal download --corpus-url https://corpus.example.org/ --packs cn-mainland,eu-union --json
global-legal search "unfair dismissal" --offline --json

# Reclaim disk while preserving 100% FTS5 searchability
global-legal prune-offline --packs eu-union --vacuum --json
```

---

## 7. Cross-References

- Dual-project architecture, zero-App CLI/MCP/Skills surfaces, 4-tier zero-`evidence_ref` bridge & L1–L5 Counsel Skills: [`docs/architecture/law-firm-playbooks-and-ergonomics.md`](./law-firm-playbooks-and-ergonomics.md)
- Canonical 6-entity schema & temporal semantics: [`docs/architecture/canonical-schema-and-dag.md`](./canonical-schema-and-dag.md)
- Scale benchmark implementation & unit tests: [`scripts/measure-index.mjs`](../../scripts/measure-index.mjs), [`tests/index-scale-and-metrics.test.ts`](../../tests/index-scale-and-metrics.test.ts)
- Storage & corpus client implementation: [`src/storage/migrations/002_v2_online_retrieval_wiki.sql`](../../src/storage/migrations/002_v2_online_retrieval_wiki.sql), [`src/storage/online-corpus.ts`](../../src/storage/online-corpus.ts), [`src/storage/search-adapter.ts`](../../src/storage/search-adapter.ts)
