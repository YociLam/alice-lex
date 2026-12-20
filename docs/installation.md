# Alice Lex (`alex`) — Installation, Client Setup & Corpus Hosting Guide

**Alice Lex (`alex`)** runs as a single, zero-App Node.js (`>= 24.0.0`) package exposing three surfaces over one deterministic core (**zero server-side LLM calls**, **zero Orca runtime dependency**):

1. **Shell CLI (`alex ... --json`)** — direct terminal subcommands for any agent or script.
2. **MCP v2 Server (`alex mcp --transport stdio|http`)** — standard MCP over `stdio` or Streamable HTTP.
3. **Portable Agent Skills (`alex install-skills --target ...`)** — 15 implemented L1–L5 virtual law-firm Agent Skills (`counsel/skills/`).

---

## 0. Build & Link `alex` Once

```sh
git clone <repo-url> law-mcp
cd law-mcp
npm install
npm run build

# Optional: expose `alex`, `alice-lex`, `global-legal`, and `global-legal-mcp` globally on PATH
npm link
```

Verify the compiled CLI immediately:

```sh
alex --help
# (or without `npm link`: node dist/cli.js --help)
```

### Complete `alex` CLI Subcommand Reference

| Subcommand | Purpose |
| :--- | :--- |
| `alex [mcp] [--transport stdio\|http]` | Start the MCP v2 server (default: `stdio`, `online_lightweight`, `--adapter-mode hybrid`). |
| `alex search <query> [--jurisdictions <csv>] [--as-of <date>] [--limit <n>] [--expand-context] [--json]` | Run LNM-R multilingual legal search with structured coverage reporting. |
| `alex fetch (--work-id\|--version-id\|--fragment-id <id>) [--anchor <a>] [--as-of <date>] [--expand-context] [--json]` | Fetch verbatim anchored statutory passages & SHA-256 receipts. |
| `alex resolve <citation> [--jurisdiction <id>] [--as-of <date>] [--json]` | Conservatively resolve multilingual legal citations while preserving ambiguity. |
| `alex verify --citation <text> [--quote <text>] [--as-of <date>] [--jurisdiction <id>] [--json]` | Execute 6-axis citation & `quote-norm-v1` verification. |
| `alex playbooks [id] [--json]` | List all 5 jurisdiction-neutral practice playbooks or dump a full playbook (`law-firm-memo`, `legal-aid-triage`, `contract-review`, `dispute-evidence`, `regulatory-risk-audit`). |
| `alex skills [list\|validate] [--tier L1..L5] [--source <dir>] [--json]` | List or structurally/compliance-validate all 15 L1–L5 Project B Agent Skills. |
| `alex status [--corpus-url <url>] [--check-remote] [--db <path>] [--offline] [--json]` | Inspect storage mode, `corpus_epoch`, `high_water_epoch`, fragment counts, and pack staleness. |
| `alex sync-index --corpus-url <url> [--db <path>] [--allow-downgrade] [--json]` | Non-blockingly sync lightweight index metadata & 3-track contentless FTS5. |
| `alex download --corpus-url <url> (--packs <csv\|all> \| --jurisdictions <csv>) [--db <path>] [--json]` | Atomically download & SHA-256-verify offline jurisdiction packs into SQLite. |
| `alex prune-offline [--packs <csv\|all>] [--db <path>] [--vacuum] [--json]` | Reference-counted eviction of offline pack bodies while keeping full FTS5 search intact. |
| `alex install-skills --target <codex\|claude\|cursor\|antigravity\|path> [--dry-run] [--force] [--prefix <str>] [--json]` | Install all 15 L1–L5 Agent Skills into a target agent's skills directory. |

Common global flags:
- `--db <path|:memory:>` — SQLite database path (default: `data/local/legal-mcp.db`).
- `--adapter-mode <off|fixture|hybrid|live>` — External source federation mode (`off`: local SQLite only; `fixture`: all 30 adapters offline; `hybrid`: live for permitted open/configured sources + fixture fallback; `live`: live only).
- `--offline` — Strictly zero-network offline mode (`storage_mode=offline_downloaded`, `adapter_mode=off`, blocks all outbound fetch/DNS; rejects contradictory live/sync flags).
- `--corpus-url <url|dir>` — Online corpus base URL (`https://...` or `file://...`) overriding `LEGAL_CORPUS_BASE_URL` and packaged `corpus-repo/`.
- `--corpus-pubkey <pem|path>` — Optional Ed25519 public key PEM (or file path) enforcing cryptographic manifest signature verification.

---

## 1. Client Setup (Codex · Claude · Cursor · Antigravity · Generic Agents)

### 1.1 Codex CLI

Install the 15 L1–L5 Agent Skills into `~/.codex/skills` and register the MCP server:

```sh
alex install-skills --target codex --dry-run
alex install-skills --target codex

codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
# Deterministic offline-fixture alternative:
# codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode fixture
```

Codex can also call `alex search`, `alex verify`, `alex playbooks`, and `alex skills` directly via its shell tool with `--json`.

### 1.2 Claude Code & Claude Desktop

Install Agent Skills into `~/.claude/skills`:

```sh
alex install-skills --target claude
```

**Claude Code CLI:**
```sh
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):
```json
{
  "mcpServers": {
    "alice-lex": {
      "command": "alex",
      "args": [
        "mcp",
        "--transport",
        "stdio",
        "--adapter-mode",
        "hybrid"
      ],
      "env": {
        "LEGAL_CORPUS_BASE_URL": "https://your-corpus-origin.example.org/"
      }
    }
  }
}
```

> Without `npm link`, set `"command": "node"` and put `"/absolute/path/to/law-mcp/dist/cli.js"` as the first item in `"args"`.

### 1.3 Cursor

Install Agent Skills into `~/.cursor/skills`:

```sh
alex install-skills --target cursor
```

Add to `.cursor/mcp.json` (project or `~/.cursor/mcp.json`):
```json
{
  "mcpServers": {
    "alice-lex": {
      "command": "alex",
      "args": [
        "mcp",
        "--transport",
        "stdio",
        "--adapter-mode",
        "hybrid"
      ]
    }
  }
}
```

### 1.4 Antigravity CLI (`agy`)

Install Agent Skills into `~/.gemini/config/skills` and register the MCP server:

```sh
alex install-skills --target antigravity

agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

> **Stdio Hygiene**: `alex mcp --transport stdio` writes all diagnostic logs strictly to `stderr` so JSON-RPC frames on `stdout` stay clean.

### 1.5 Orca & Any Generic Terminal / MCP Agent

**Orca `stdio` config:**
```json
{
  "mcpServers": {
    "alice-lex": {
      "command": "alex",
      "args": ["mcp", "--transport", "stdio", "--adapter-mode", "fixture"]
    }
  }
}
```

**Zero-MCP Generic Terminal Agents** (any shell agent, CI pipeline, or Python/Node script):
Invoke `alex search`, `alex fetch`, `alex resolve`, `alex verify`, `alex playbooks`, and `alex skills` directly with `--json` — no background server or MCP client required.

---

## 2. Static Online Corpus Hosting (`LEGAL_CORPUS_BASE_URL`)

Alice Lex defaults to `online_lightweight` mode: local SQLite stores only metadata, bounded previews, and the 3-track contentless FTS5 index (`-66.52%` disk usage at 50k provisions), while verbatim statutory text hydrates on demand from immutable SHA-256-verified static JSON objects (`objects/sha256/<prefix2>/<sha256>.json`). **No dynamic backend server is needed.**

### 2.1 Export a Reproducible Static Corpus

```sh
npm run export:corpus -- \
  --out corpus-repo \
  --release 2026.12.20-r1 \
  --epoch 1
```

Directory structure produced:
```text
corpus-repo/
├── manifest.json                              # Active release pointer (UPLOAD LAST)
├── index/lightweight-index.json               # Zero-full-body metadata + FTS sync index
├── packs/<jurisdiction_id>.pack.json          # 20 self-contained offline jurisdiction packs
└── objects/sha256/<prefix2>/<sha256>.json     # Pure-text immutable content-addressed objects
```

### 2.2 Option A: GitHub Pages

1. Publish the contents of `corpus-repo/` to a `gh-pages` branch (or `docs/` directory on `main`).
2. Enable **GitHub Pages** with **Enforce HTTPS**.
3. Configure clients via environment variable or CLI flag:
   ```sh
   export LEGAL_CORPUS_BASE_URL="https://<org>.github.io/<repo>/"
   alex status --check-remote --json
   ```

### 2.3 Option B: Cloudflare R2 (Recommended for Production)

Always follow **zero-downtime atomic publish ordering** so rolling readers on epoch `N-1` continue hydrating pinned object hashes without interruption:

1. **Upload immutable `objects/sha256/**` FIRST** (never delete objects still referenced by active/recent epochs):
   ```sh
   aws s3 sync corpus-repo/objects s3://<bucket>/objects \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=31536000, immutable"
   ```
2. **Upload `packs/` and `index/` NEXT**:
   ```sh
   aws s3 sync corpus-repo/packs s3://<bucket>/packs \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=3600"

   aws s3 cp corpus-repo/index/lightweight-index.json s3://<bucket>/index/lightweight-index.json \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=300"
   ```
3. **Upload `manifest.json` LAST** with short revalidation TTL:
   ```sh
   aws s3 cp corpus-repo/manifest.json s3://<bucket>/manifest.json \
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \
     --cache-control "public, max-age=60, must-revalidate"
   ```
4. Expose the bucket via a custom HTTPS domain and point clients at it:
   ```sh
   export LEGAL_CORPUS_BASE_URL="https://corpus.example.org/"
   # Optional: enforce Ed25519 manifest signature verification
   export LEGAL_CORPUS_PUBLIC_KEY="/path/to/corpus-ed25519-pub.pem"
   ```

---

## 3. Offline Packs & Strictly Air-Gapped `--offline` Workflow

```sh
# 1. Sync lightweight index metadata & 3-track contentless FTS5
alex sync-index --corpus-url "$LEGAL_CORPUS_BASE_URL" --json

# 2. Download specific jurisdiction packs atomically (or --packs all)
alex download \
  --corpus-url "$LEGAL_CORPUS_BASE_URL" \
  --packs cn-mainland,uk-national,eu-union,us-federal \
  --json

# 3. Inspect installed pack status, epoch, and staleness
alex status --check-remote --json

# 4. Operate in strictly zero-network air-gapped mode (0 HTTP / 0 DNS)
alex search "Data Protection Act" --jurisdictions uk-national --offline --json
alex mcp --transport stdio --offline

# 5. Reclaim disk space with reference-counted pack eviction (preserves full FTS5 search!)
alex prune-offline --packs eu-union --vacuum --json
```

> Contradictory flags such as `--offline --enable-live-adapters`, `status --offline --check-remote`, or `sync-index --offline` are rejected immediately before any socket or database mutation.

---

## 4. Installing, Listing & Validating Agent Skills (`alex skills` & `alex install-skills`)

```sh
# List all 15 implemented L1–L5 Agent Skills (filterable by --tier L1..L5)
alex skills list
alex skills list --tier L4 --json

# Validate SKILL.md frontmatter, required directories, eval rubrics, and clean-room license compliance
alex skills validate --json

# Preview & install into Codex, Claude, Cursor, Antigravity, or a custom directory
alex install-skills --target codex --dry-run --json
alex install-skills --target claude --prefix alice- --force
alex install-skills --target ~/my-agent/skills
```

Target directory defaults:
- `codex` → `~/.codex/skills`
- `claude` → `~/.claude/skills`
- `cursor` → `~/.cursor/skills`
- `antigravity` → `~/.gemini/config/skills`
- `<path>` → resolved custom path (blocks symlinks & path traversal, writes SHA-256 `.global-legal-counsel-manifest.json`).

---

## 5. Remote Streamable HTTP Deployment

Always bind Node to `127.0.0.1`, require `LEGAL_MCP_HTTP_TOKEN`, and place a TLS reverse proxy (Caddy or Nginx) in front of the process:

```sh
export LEGAL_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
export LEGAL_MCP_ALLOWED_HOSTNAMES="lex.example.com"
alex mcp \
  --transport http \
  --host 127.0.0.1 \
  --port 3333 \
  --allowed-hostnames "lex.example.com" \
  --adapter-mode hybrid
```

Built-in HTTP security controls (`src/mcp/http.ts`):
- **Health endpoint**: `GET /health` returns server status, version, `mcp_path`, and `auth_required` (never echoes secrets).
- **Constant-time Bearer auth**: Rejects unauthenticated `/mcp` requests with `401` via `crypto.timingSafeEqual`.
- **DNS-rebinding defense**: Validates both `Host` and `Origin` headers against loopback + `--allowed-hostnames` / `LEGAL_MCP_ALLOWED_HOSTNAMES`.

**Example Caddyfile:**
```caddyfile
lex.example.com {
    reverse_proxy 127.0.0.1:3333 {
        flush_interval -1
        header_up Host 127.0.0.1:3333
    }
}
```

**Example Nginx location block (SSE streaming safe):**
```nginx
location /mcp {
    proxy_pass http://127.0.0.1:3333/mcp;
    proxy_http_version 1.1;
    proxy_set_header Host 127.0.0.1:3333;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 300s;
}
```

---

## 6. Optional Environment Variables & User-Provided Credentials

All local corpora and **23 zero-credential permitted live adapters** work with **zero API keys**. Optional environment variables unlock credential-gated upstreams, custom corpus origins, and HTTP auth:

| Environment Variable | Unlocks / Configures | Behavior When Unset |
| :--- | :--- | :--- |
| `LEGAL_CORPUS_BASE_URL` | Default static online corpus origin (GitHub Pages / Cloudflare R2 / S3 / `file://`) | Falls back to packaged `corpus-repo/manifest.json` or verified local baseline index. |
| `LEGAL_CORPUS_PUBLIC_KEY` | Ed25519 public key PEM (or file path) for manifest signature verification | Uses mandatory SHA-256 verification (`ed25519_optional`). |
| `GOVINFO_API_KEY` | `US_GOVINFO` (`api.govinfo.gov` REST API) | Runs cleanly on zero-key public `/bulkdata/json` with `bulkdata_only_without_api_key` warning. |
| `COURTLISTENER_API_TOKEN` | `US_COURTLISTENER` (v4 `/search/` endpoint) | Public `/courts/` works; `/search/` stays honestly blocked (0 unauth calls) and visible in `sources_not_searched`. |
| `PISTE_CLIENT_ID` & `PISTE_CLIENT_SECRET` | `FR_LEGIFRANCE` (PISTE OAuth2 API) | Honestly blocked (0 unauth calls); never scrapes Cloudflare HTML. |
| `KR_LAW_OC_KEY` | `KR_MOLEG_KLRI` (Korean MOLEG DRF Open API; `OC=REDACTED` in snapshots) | Honestly blocked in live mode (`kr_drf_api_key_unset`, 0 unauth calls); verified Hangul fixture remains available. |
| `LEGAL_MCP_HTTP_TOKEN` | Streamable HTTP `/mcp` Bearer authentication | Localhost HTTP runs unauthenticated unless set (strongly recommended for all non-ephemeral HTTP runs). |
| `LEGAL_MCP_ALLOWED_HOSTNAMES` | Reverse-proxy `Host`/`Origin` allowlist CSV | Only loopback hostnames (`localhost`, `127.0.0.1`, `[::1]`) are permitted. |

### Secret & Private Matter Security Rules (Mandatory)
- **Never commit secrets** into `package.json`, `README.md`, `claude_desktop_config.json`, or any Git-tracked file; inject exclusively via shell env, macOS Keychain, systemd `EnvironmentFile=` (`0600`), or your MCP host's secret manager.
- **Strict `workspace_scope` Partitioning**: Client documents live exclusively under `"private:matter-<id>"` — zero outbound network egress, tenant/session-isolated 192-bit `evidence_ref` handles, and strictly excluded from all public MCP resources (`legal://work/*`, `legal://fragment/*`, `legal://wiki/*`).
- **Local DB Permissions**: When persisting private matter documents to disk (`--db /path/to/legal-mcp.db`), lock permissions (`chmod 700` on directory; `chmod 600` on `.db`, `.db-wal`, `.db-shm`) and keep DB files outside Git.
