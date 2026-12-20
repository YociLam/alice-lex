# Global Legal MCP — Static Online Corpus Repository

- **Corpus Release:** `2026.12.20-r1`
- **Corpus Epoch:** `1`
- **Manifest Schema Version:** `1.0.0`
- **Origin ID:** `global-legal-mcp-static`
- **Generated (UTC):** `2026-12-20T00:00:00Z`
- **Manifest SHA-256:** `54cd7eaf44fcb909266ad2229178f5e02f4c0f6cd93606f840ce9e48bb320bda`
- **Ed25519 Signed:** `no (SHA-256 verified)`

## Corpus Summary

| Metric | Value |
| --- | ---: |
| Jurisdictions | 33 |
| Registered Sources | 41 |
| Public Legal Works | 38 |
| Legal Versions | 85 |
| Language Renditions | 65 |
| Indexed Fragments | 1427 |
| Unique Immutable Text Objects | 1407 |
| Lightweight Index Size | 2,329,644 B |
| Total Full-Text Bytes | 389,995 B |

## Directory Layout

```text
corpus-repo/
  manifest.json                            # Signed/SHA-256-pinned active corpus manifest
  index/lightweight-index.json             # Zero-full-body metadata, aliases & FTS sync index
  packs/<jurisdiction_id>.pack.json        # Self-contained offline jurisdiction packs
  objects/sha256/<prefix2>/<sha256>.json   # Immutable pure-text content-addressed objects
  README.md                                # Deployment & verification guide
```

### Content-Addressed Object Invariant

Every object under `objects/sha256/<prefix2>/<content_sha256>.json` stores **pure text only** (`{ content_sha256, byte_length, original_text }`) with zero embedded entity IDs (`fragment_id`, `version_id`, or `work_id`). Distinct statutory versions sharing identical provision text safely share a single immutable content object while the index binds distinct provenance receipts.

## Jurisdiction Packs (20)

| Pack ID | Jurisdiction | Works | Fragments | Pack Bytes | SHA-256 |
| --- | --- | ---: | ---: | ---: | --- |
| `ar-national` | `ar-national` | 1 | 1 | 1,569 B | `0db41eda0358…` |
| `au-commonwealth` | `au-commonwealth` | 1 | 1 | 939 B | `712cf3f98970…` |
| `br-federal` | `br-federal` | 1 | 1 | 1,679 B | `0da6eb3de760…` |
| `ch-federal` | `ch-federal` | 1 | 34 | 20,493 B | `46cb802a1114…` |
| `cl-national` | `cl-national` | 1 | 1 | 2,026 B | `919d9e3968aa…` |
| `cn-mainland` | `cn-mainland` | 8 | 1315 | 1,020,475 B | `6d486ebdb6c4…` |
| `de-federal` | `de-federal` | 1 | 22 | 30,581 B | `4040203067d1…` |
| `eu-union` | `eu-union` | 1 | 3 | 2,814 B | `580e99126e32…` |
| `global-scholarship` | `global-scholarship` | 9 | 9 | 11,280 B | `385084384eb0…` |
| `il-national` | `il-national` | 1 | 1 | 1,037 B | `af4d0e9b48f1…` |
| `in-national` | `in-national` | 1 | 1 | 1,797 B | `89fed77f1970…` |
| `int-icj` | `int-icj` | 1 | 1 | 1,110 B | `062945502431…` |
| `int-un-treaties` | `int-un-treaties` | 1 | 2 | 2,456 B | `dc70e17ed0dd…` |
| `jp-national` | `jp-national` | 2 | 16 | 14,621 B | `5434082a15c3…` |
| `kr-national` | `kr-national` | 1 | 1 | 1,041 B | `1233852a9cf7…` |
| `mx-federal` | `mx-federal` | 1 | 1 | 1,051 B | `b266f17a8fc4…` |
| `ng-national` | `ng-national` | 1 | 6 | 7,799 B | `4ce50da94c5b…` |
| `uk-national` | `uk-national` | 2 | 4 | 4,905 B | `8dea7df277a4…` |
| `us-all` | `us-all` | 1 | 1 | 2,062 B | `62b850d89479…` |
| `us-federal` | `us-federal` | 2 | 6 | 5,274 B | `2f895da07e43…` |

## Static HTTPS Deployment

### 1. GitHub Pages

1. Commit or publish `corpus-repo/` to a `gh-pages` branch or `docs/` folder.
2. Enable GitHub Pages with HTTPS enforced.
3. Point clients to `https://<org>.github.io/<repo>/` via `--corpus-url` or `LEGAL_CORPUS_BASE_URL`.

### 2. Cloudflare R2 (Recommended for Production)

1. Upload immutable objects first with long-lived caching:
   ```sh
   aws s3 sync corpus-repo/objects s3://<bucket>/objects \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=31536000, immutable"
   ```
2. Upload packs and index next, then upload `manifest.json` **last** with short revalidation caching:
   ```sh
   aws s3 sync corpus-repo/packs s3://<bucket>/packs \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=3600"
   aws s3 cp corpus-repo/index/lightweight-index.json s3://<bucket>/index/lightweight-index.json \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=300"
   aws s3 cp corpus-repo/manifest.json s3://<bucket>/manifest.json \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=60, must-revalidate"
   ```
3. Expose the bucket via a custom HTTPS domain and set `LEGAL_CORPUS_BASE_URL=https://corpus.example.org/` (plus `LEGAL_CORPUS_PUBLIC_KEY` when Ed25519 signing is enabled).

### 3. Any Static HTTPS Object Store / Local `file://` Mirror

Any static web server or object store (S3 + CloudFront, GCS, Nginx, Caddy) or local `file:///path/to/corpus-repo/` origin is supported by `OnlineCorpusClient`. Always publish new content objects and packs before atomically swapping `manifest.json` so rolling readers on epoch `R1` continue hydrating pinned hashes without interruption.

## Rebuilding Deterministically

```sh
node --import tsx scripts/export-online-corpus.mjs \
  --out corpus-repo \
  --release 2026.12.20-r1 \
  --epoch 1
```
