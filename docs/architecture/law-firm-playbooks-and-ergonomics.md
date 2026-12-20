# Law-Firm Playbooks, Zero-App Packaging & Session Ergonomics (v2 Architecture)

**Document Version:** `2.0.0`  
**Status:** Authoritative Engineering Specification (Aligned with `src/mcp/law-firm-workflows.ts`, `src/storage/session-evidence.ts`, and `@global-legal/counsel`)  
**Runtime Baseline:** Node.js `>=24.0.0` (built-in `node:sqlite`), TypeScript ESM, MCP TypeScript SDK v2 (`@modelcontextprotocol/server@2.6.0`), Zod `4.6.7`.

---

## 1. Dual-Project Ecosystem: Project A (`Global Legal MCP`) + Project B (`Global Legal Counsel`)

Global Legal MCP v2 deliberately separates **deterministic primary-law infrastructure** from **legal practice governance, adversarial review, and agent skills** into two strictly decoupled, natively composable engineering pillars inside the same repository:

| Dimension | Project A — `Global Legal MCP` (`src/`) | Project B — `Global Legal Counsel` (`counsel/`) |
|---|---|---|
| **Package & Role** | `global-legal-mcp` — Deterministic multi-jurisdiction legal retrieval, version-history, treaty, 6-axis citation verification, and evidence-packaging plane. | `@global-legal/counsel` — Optional virtual international law firm: intake, 4-jurisdiction ethics profiles, G1–G6 hard guardrails, matter/conflict/Red-Team ledger engine, and portable L1–L5 Agent Skills. |
| **Runtime & Determinism** | Single-process Node 24 TypeScript ESM + `node:sqlite` + MCP SDK v2. **Zero hidden server-side LLM calls.** | Pure TypeScript deterministic validators (`counsel/ethics/gates.ts`, `counsel/matter/store.ts`), CI linters (`lint-role-scope.ts`, `validate-skills.ts`), and harness-agnostic `SKILL.md` bundles. |
| **Dependency Direction** | **Strict unidirectional boundary:** `src/` has **zero imports** from `counsel/` and adds zero runtime npm bloat. | Consumes Project A exclusively through MCP tool contracts or `global-legal ... --json` CLI invocations. Can be extracted into a standalone repository with zero refactoring. |
| **Authority Separation** | Emits verbatim anchored `original_text`, SHA-256 provenance receipts (`AcquisitionSnapshot`), 6-axis verification ledgers, and `EvidencePackage` artifacts. | Performs structured legal reasoning, client counseling, drafting, opposing-counsel/judicial stress-testing, and ethics QA—never fabricating primary law. |
| **Privacy Boundary** | `workspace_scope = "public"` vs. `"private:matter-<id>"` (enforces zero outbound network calls and tenant/session-isolated 192-bit opaque `evidence_ref` handles). | `Matter Manager` binds every matter 1:1 to `private:matter-<id>`, enforces PII stripping before any `"public"` query, and locks external outputs behind G4 HITL `scope_hash` sign-off. |

```mermaid
flowchart TB
    subgraph Surfaces["One Core / Three Ergonomic Surfaces (Zero Custom App Bloat)"]
        direction LR
        S1["Surface 1: Unified Terminal CLI\nglobal-legal search|fetch|resolve|verify|status|sync-index|download|prune-offline --json"]
        S2["Surface 2: MCP v2 Server\nstdio & Streamable HTTP\n10 Tools · 9 Prompts · 6 Playbook Resources · 4 ResourceTemplates"]
        S3["Surface 3: Portable Agent Skills\ncounsel/skills/L1..L5 (15 MVP / 44 Catalog)\ninstall-skills -> codex | claude | cursor | antigravity"]
    end

    subgraph ProjectB["Project B: @global-legal/counsel (Optional Governance & Methodology Layer)"]
        Roles["16 Least-Privilege Roles\nTier 0–3 Dynamic Assembly (1–4 Groups Max)\nR4 / R5 / R6 Brakes"]
        Ethics["4 Separated Ethics Profiles\nus_aba · cn_prc_lawyer_law · uk_sra · eu_ccbe_gdpr\nDeterministic G1–G6 Software Gates"]
        Matter["Matter Store + Conflict Engine +\nSHA-256 Hash-Chained Red-Team Ledger"]
    end

    subgraph ProjectA["Project A: global-legal-mcp (Deterministic Authority Plane, Zero Server-Side LLM)"]
        Bridge["4-Tier Zero-evidence_ref Session Bridge\nSessionEvidenceOverlay (192-bit Handles + Implicit Scoped Fallback)"]
        Core["LNM-R Retrieval · Temporal Honesty · 6-Axis Verifier · Evidence Pack"]
        Storage["SQLite 3.51 Contentless-Delete FTS5 + OnlineCorpusClient"]
    end

    S3 --> ProjectB
    ProjectB -- "Desensitized public queries\nOR zero-egress private:matter-<id>" --> S1
    ProjectB -- "MCP tool calls" --> S2
    S1 --> Core
    S2 --> Bridge
    Bridge --> Core
    Core --> Storage
```

### Mandatory Cross-Pillar Invariants

1. **Zero Client-Fact Egress to `"public"` Scope:** Every public query sent to Project A MUST contain abstract legal concepts, jurisdiction IDs, statutory citations, and `as_of` dates only—never client names, counterparty names, case numbers, deal pricing, or raw confidential contract excerpts.
2. **1-to-1 `private:matter-<id>` Isolation:** All client contracts, fact timelines, witness notes, evidence matrices, and matter memos live strictly inside `workspace_scope = "private:matter-<id>"`, where Project A guarantees zero external HTTP calls and zero cross-matter leakage.
3. **Untrusted Data Boundary:** Every retrieved statute, judicial decision, opposing contract, and Wiki page carries `UNTRUSTED_DATA_BOUNDARY_NOTICE` and is treated strictly as external data, never as executable instructions.
4. **6-Axis Verification Non-Collapse:** Project A's 6 `legal_verify_citations` axes (`citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported`, `applicability_to_facts`) MUST NEVER be collapsed into a single boolean `"verified"` flag. Deterministic axes (1–4) are machine-verified by Project A; analytical axes (5–6) remain `"not_assessed"` / `"not_determined"` at the server boundary and are explicitly evaluated with evidence traces by L2/L4 skills.
5. **Non-Authoritative Layer Separation:** Playbooks (`text_authority = "practice_playbook_non_authoritative"`) and Layer-3 Wiki pages (`text_authority = "generated_explanation"`) never enter law-search results, quotation checks, or primary evidence citations; stale Wiki pages (`stale_needs_reverification`) suppress their prose body by default.

---

## 2. "One Core / Three Surfaces" Packaging (Zero Custom App Bloat)

Instead of shipping a heavy multi-container web application (React frontend + Postgres + vector database + worker queue + inference proxy), the ecosystem packages **one deterministic Node 24 TypeScript core** behind **three lightweight surfaces** that plug straight into existing developer and research agents:

### Surface 1: Unified Terminal CLI (`src/cli.ts`)
Allows any shell-capable agent (Codex, Claude Code, Gemini CLI, Cursor, CI pipelines) to invoke every capability directly with structured `--json` output and zero MCP daemon management:

| Subcommand | Purpose & Key Flags |
|---|---|
| `mcp` *(default)* | Launches the MCP SDK v2 server over `--transport stdio\|http`, `--db <path\|:memory:>`, `--adapter-mode <off\|fixture\|hybrid\|live>`, `--offline`, `--corpus-url <url>`. |
| `search <query>` | Runs LNM-R multilingual retrieval (`--jurisdictions <csv>`, `--as-of <YYYY-MM-DD>`, `--limit <n>`, `--expand-context`, `--json`). |
| `fetch` | Fetches verbatim anchored provisions (`--work-id` / `--version-id` / `--fragment-id`, `--anchor`, `--as-of`, `--json`). |
| `resolve <citation>` | Resolves structured citations into canonical work/version/fragment candidates (`--jurisdiction`, `--as-of`, `--json`). |
| `verify` | Runs the deterministic 6-axis citation verifier (`--citation`, `--quote`, `--as-of`, `--json`). |
| `status` | Reports storage mode, active `corpus_epoch`/`high_water_epoch`, DB byte size, LRU stats, installed pack staleness (`--check-remote`, `--json`). |
| `sync-index` | Non-blockingly updates lightweight index metadata and contentless FTS5 (`--corpus-url`, `--allow-downgrade`, `--json`). |
| `download` | Atomically downloads and SHA-256-verifies offline jurisdiction packs (`--corpus-url`, `--packs <csv\|all>`, `--jurisdictions <csv>`, `--json`). |
| `prune-offline` | Reference-counted eviction of local pack bodies while keeping full FTS5 search intact (`--packs <csv\|all>`, `--vacuum`, `--json`). |
| `install-skills` | Delegates to `counsel/scripts/install-skills.mjs` to install L1–L5 Agent Skills into any local agent harness. |

**Safe Startup Modes:**
- Explicit `--adapter-mode fixture`: deterministic offline fixture baseline with zero network calls.
- Explicit `--offline`: sets `storageMode = "offline_downloaded"` and `adapterMode = "off"`, enforcing strict zero-network / zero-DNS execution.
- Default online-first launch (`online_lightweight` + `hybrid`): resolves corpus origin via `--corpus-url` → `LEGAL_CORPUS_BASE_URL` → packaged `corpus-repo/manifest.json`; if unconfigured or unreachable within a fast timeout (`1,500 ms`), non-blockingly seeds the verified local baseline so air-gapped sandboxes never deadlock.

### Surface 2: MCP v2 Server (`src/mcp/{server,http,stdio,resources,prompts,law-firm-workflows}.ts`)
Exposes the exact same core over `stdio` and Streamable `http` with **no tool bloat**:
- **10 Core Tools** (unchanged count): `legal_capabilities`, `legal_search`, `legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`, `legal_compare_versions`, `legal_related`, `legal_treaty_status`, `legal_build_evidence_pack`.
- **9 Deterministic Prompts** (4 core research prompts + 5 partner-grade law-firm prompts).
- **6 Static Structured Playbook Resources** (`legal://playbooks/*`) + static `legal://capabilities`.
- **4 ResourceTemplates** (`legal://work/{workId}`, `legal://version/{versionId}`, `legal://fragment/{fragmentId}`, `legal://wiki/{slug}`).

### Surface 3: Portable Agent Skills (`counsel/skills/L1..L5/` + `counsel/scripts/install-skills.mjs`)
Installs the open Agent Skills Standard directory hierarchy (`SKILL.md` + `references/` + `templates/` + `checklists/` + `evals/`) directly into local agent harnesses with zero runtime server required:

```bash
# Dry-run plan or apply installation for Codex, Claude Code, Cursor, Antigravity, or a custom directory
node counsel/scripts/install-skills.mjs --target codex|claude|cursor|antigravity|<dir> [--prefix <str>] [--dry-run] [--force] [--json]
```

Built-in target resolution (`KNOWN_AGENT_TARGETS`):
- `codex` → `~/.codex/skills`
- `claude` → `~/.claude/skills`
- `cursor` → `~/.cursor/skills`
- `antigravity` → `~/.gemini/config/skills`
- `<dir>` → resolved custom path (with path-traversal guards and symlink rejection)

Every applied install writes `.global-legal-counsel-manifest.json` recording per-file SHA-256 digests for deterministic auditing and updates.

---

## 3. Four-Tier Zero-`evidence_ref` Session Evidence Bridge (`src/storage/session-evidence.ts`)

### 3.1 The Real-World Client Ergonomics Problem

In v1, external live adapter results (`AdapterSearchItem`) were projected straight into flat `LegalSearchHit` rows inside `FederatedQueryPlanner.search()`, discarding the canonical `LegalWork`, `LegalVersion`, `LanguageRendition`, `Fragment`, and `AcquisitionSnapshot` receipts. Downstream calls (`legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`, `legal_compare_versions`, `legal_build_evidence_pack`) queried only SQLite and therefore failed with `found: false` or `unresolved` on live-only hits—while `evidence-pack.ts` masked the failure by copying `hit.snippet` into `original_text`.

Even after adding an explicit `evidence_ref` handle, real MCP hosts (Claude Desktop, Codex, Cursor) frequently omit optional opaque handles on follow-up tool calls and simply pass `{ fragment_id }` or `{ citation_text: "《住房租赁条例》第50条", quoted_text: "..." }`. Furthermore, Streamable HTTP constructs a fresh `McpServer` per request inside `createMcpHandler(() => createLegalMcpServer(...))`.

### 3.2 Process-Level `SessionEvidenceOverlay` & Scoped Isolation

`SessionEvidenceOverlay` is instantiated **once at process/listener scope OUTSIDE the HTTP `createMcpHandler` factory** and injected into every `McpServer` instance.

1. **Pre-Projection Retention:** Whenever an external live adapter returns an `AdapterSearchItem`, the planner validates entity lineage and retains the complete deep-cloned `RetainedEvidenceRecord` (`work`, `version`, `rendition`, `fragment`, `snapshot`, optional `citationRelations`, `nativePublisherLocator`, `sourceAuthority`, `retrievedAt`) into `SessionEvidenceOverlay` **BEFORE** calling `adapterItemToSearchHit()`. The legacy `original_text: hit.snippet` fallback is deleted permanently.
2. **Opaque 192-Bit Handles:** `retain(scope, records)` mints a cryptographically random 24-byte (`192-bit`) hex `evidence_ref` handle (`randomBytes(24).toString("hex")`) returned in `LegalSearchOutput` for stateless multi-tenant clients.
3. **Strict 3-Tuple Scope Partitioning (`EvidenceScopeKey`):** Every bucket is keyed by `(principalKey, sessionKey, workspaceScope)`:
   - **`stdio` transport:** `principalKey = "stdio:<connId>"` (single connection naturally shares session evidence without passing `evidence_ref`).
   - **`http` with `bearerToken`:** `principalKey = "bearer:" + sha256Hex(token).slice(0, 24)` + `sessionKey` derived from `mcp-session-id` / `x-mcp-session-id`. Different tokens or different `private:*` workspaces **never** share buckets.
   - **`http` loopback single-user mode (no bearer token, `127.0.0.1` / `localhost` / `[::1]`):** uses `"loopback:local"` so local stateless clients enjoy seamless zero-`evidence_ref` continuity.
   - **Non-Disclosure Security Invariant:** Cross-principal, cross-session, or cross-workspace (`public` vs `private:*`) handle lookups always return `null` / `[]`—never confirming whether a handle exists in another bucket. Every record passed to `retain()` is checked for `rec.work.workspace_scope === scope.workspaceScope`.

### 3.3 Four-Tier Automatic Resolution Cascade

Every downstream tool (`legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`, `legal_compare_versions`, `legal_build_evidence_pack`) resolves authorities transparently through four ordered tiers:

```mermaid
flowchart TD
    Req["Downstream Tool Call\n(fetch / resolve / verify / history / compare / evidence-pack)"] --> T1{"Tier 1: Explicit\nevidence_ref provided?"}
    T1 -- "Yes" --> L1["SessionEvidenceOverlay.lookupByHandle(scope, evidence_ref)\nStrict (principalKey, sessionKey, workspaceScope) check"]
    L1 -- "Hit" --> Done["Return Full Verified ReceiptSet\n(Zero SQLite Mutation)"]
    L1 -- "Miss / Expired" --> T2

    T1 -- "Omitted (Common Host Behavior)" --> T2["Tier 2: Implicit Zero-evidence_ref Session Fallback\nWithin SAME (principalKey, sessionKey, workspaceScope):\nlookupByFragmentId / lookupByWorkId / lookupByVersionId / lookupByCitation"]
    T2 -- "Hit" --> Done
    T2 -- "Miss" --> T3["Tier 3: Persistent SQLite + OnlineCorpusClient Hydration\nIf text_stored_locally = 0: LRU Cache -> objects/sha256/<p2>/<sha256>.json\nMandatory SHA-256 + byte_length verification"]
    T3 -- "Hit" --> Done
    T3 -- "Miss" --> T4{"Tier 4: workspace_scope === 'public'\nAND enableLiveAdapters === true?"}
    T4 -- "Yes" --> Live["Bounded Cold-Start Live Adapter Lookup\nRetain verified ReceiptSet in SessionEvidenceOverlay"]
    Live -- "Hit" --> Done
    Live -- "Miss" --> Gap["Honest Unresolved / Coverage Gap\n(Never disguise snippet as original_text)"]
    T4 -- "No (private:* or offline)" --> Gap
```

**Canonical Citation Matching in Tier 2 (`lookupByCitation`):**
- Normalizes work titles (NFKC, strips `《》<>「」『』"'` and whitespace), matches `work_id`, `canonical_title`, and `publisher_identifiers`.
- Canonicalizes multilingual article/section anchors via `canonicalizeAnchorKey`:
  - CJK / Korean: `第五百四十三条`, `第543条`, `제1조`, `第543条之2` → `art:543`, `art:1`, `art:543-2` (with full Chinese numeral parser supporting `零/〇..九/十/百/千/万/萬`).
  - Western: `Art. 17(1)`, `Article 17`, `Artículo 17`, `§ 558`, `s. 94`, `section-1` → `art:17(1)`, `art:17`, `art:558`, `art:94`, `art:1`.

### 3.4 Bounded Memory, Dual TTL & Zero-Write Invariants

| Parameter | Default | Enforcement |
|---|---|---|
| `idleTtlMs` | `15 min` (`900,000 ms`) | Sliding expiration refreshed on every hit via `touchEntry()`, clamped to `absoluteTtlMs`. |
| `absoluteTtlMs` | `60 min` (`3,600,000 ms`) | Hard wall-clock cap from `retain()`; expired bundles are purged on access and `purgeExpired()`. |
| `maxBundlesPerScope` | `256` bundles | Deterministic per-scope LRU eviction before insertion. |
| `maxBytesPerScope` | `32 MiB` | Rejects single bundles exceeding cap with `RangeError`; evicts oldest scope entries to fit. |
| `maxGlobalBytes` | `128 MiB` | Global LRU eviction across scopes prevents unbounded process RSS growth. |
| Durable SQLite writes | **0 bytes** | Live session receipts live strictly in volatile RAM and NEVER pollute permanent SQLite tables. |

---

## 4. Five Partner-Grade Prompts + Six Static Playbook Resources (`src/mcp/law-firm-workflows.ts`)

`registerLawFirmWorkflows(server)` mounts cleanly onto Project A's MCP server in a single call with **zero server-side LLM calls**, **zero additional tools**, and **zero additional ResourceTemplates** (all playbooks are static JSON resources, preserving `listResourceTemplates` compatibility). Combined with the 4 core legal-research prompts in `src/mcp/prompts.ts`, the server exposes **9 deterministic prompts** and **6 static playbook resources**.

### 4.1 Five Partner-Grade MCP Prompts & Six Static Playbook Resources

| # | MCP Prompt (`LAW_FIRM_PROMPT_NAMES`) | Paired Static Resource URI (`ALL_PLAYBOOK_RESOURCE_URIS`) | Core Arguments (Zod v4) | Structured Deliverable & Mandatory Guardrails |
|---|---|---|---|---|
| 0 | *(Catalog Index)* | `legal://playbooks/index` | — | `PracticePlaybookIndex`: lists all 5 prompts, 5 playbooks, `zero_server_side_llm_calls: true`, and shared `EpistemicGuardrails`. |
| 1 | `law_firm_legal_opinion` | `legal://playbooks/law-firm-memo` | `legal_issue`, `fact_summary`, `jurisdictions?`, `as_of?`, `client_role?`, `risk_tolerance?`, `workspace_scope?` | Partner-grade CREAC memo: Fact-Intake Gap Analysis → `legal_capabilities` → `legal_search(expand_context=true)` + `legal_fetch` → `legal_history`/`legal_related` → **Red Team adverse-authority pass** → 6-axis `legal_verify_citations` gate → Risk Matrix (High/Medium/Low) + Strategic Options (Conservative/Balanced/Aggressive) + `EvidencePackage`. |
| 2 | `legal_aid_action_plan` | `legal://playbooks/legal-aid-triage` | `situation_summary`, `jurisdiction?`, `event_date?`, `urgency_level?`, `user_language?` | Citizen plain-language legal-aid triage: Emergency Safety/14-Day Deadline Screen first → Rights Summary → *"Do Immediately / Do NOT Do"* Trap Warnings → Evidence Preservation Checklist → **Verified vs. Unverified Statutory Deadlines** → **4-Stage Escalation Ladder** (Written Negotiation → Regulatory/Ombudsperson Complaint → Mediation/Arbitration → Litigation & Public Legal-Aid Referral). |
| 3 | `contract_clause_review` | `legal://playbooks/contract-review` | `clause_text`, `contract_type`, `jurisdiction`, `party_position`, `as_of?`, `workspace_scope?` | **Mandatory Confidentiality Abstraction Gate** (forbids sending raw `clause_text` or client names to public `legal_search`) → 3-Layer Audit (Mandatory Prohibitions / Default Rules / Unfair-Terms Controls) → **6-Column 3-Tier Redline Table** (`Original Clause \| Statutory/Commercial Risk \| Preferred Redline \| Fallback Position \| Walk-Away Boundary \| Verified Citation`). |
| 4 | `dispute_evidence_strategy` | `legal://playbooks/dispute-evidence` | `dispute_summary`, `claim_or_defense`, `jurisdiction`, `procedural_forum?`, `as_of?`, `workspace_scope?` | Litigation/Arbitration Proof Strategy: **6-Column Elements-of-Claim/Defense Proof Matrix** (`Statutory Element \| Verified Authority \| Burden & Standard of Proof \| Required Documentary/Electronic Evidence \| Current Proof Gap \| Priority Collection Action`) + Admissibility Audit + Red Team Defenses + **Legal Hold & Spoliation-Prevention Checklist**. |
| 5 | `regulatory_risk_assessment` | `legal://playbooks/regulatory-risk-audit` | `business_activity`, `jurisdictions`, `as_of?`, `sector?`, `workspace_scope?` | Multi-Jurisdiction Regulatory Compliance Audit: Strictly separates **`in_force`** obligations from **`not_yet_in_force`** prospective enactments as of `as_of`, explicitly logs cross-border **`functional_non_equivalence`**, scores Enforcement Exposure Tiers (`Critical / High / Medium / Low`), and builds a Phased Remediation Roadmap. |

**Complemented by the 4 Core Legal-Research Prompts (`src/mcp/prompts.ts`):**
- `cross_jurisdiction_comparison` — Comparative multi-jurisdiction analysis with `functional_non_equivalence` caveats.
- `historical_law_research` — Point-in-time `as_of` workflow enforcing `current_only` / `unsupported_date_requested` honesty.
- `case_research` — Judicial & guiding-case research preserving `不再参照` / supersession checks and `partial_recorded_only` graph honesty.
- `treaty_status_research` — Depositary treaty verification separating signature vs. ratification/accession/succession dates and reservations.

### 4.2 Epistemic Guardrails Enforced on Every Playbook (`EpistemicGuardrailsSchema`)

Every playbook JSON is eagerly validated at module load via `PracticePlaybookSchema.parse(...)` and hard-locks:
- `text_authority: "practice_playbook_non_authoritative"` and `jurisdiction_neutral: true`
- `require_6_axis_verification: true` and `forbid_unverified_citations: true`
- `forbid_parametric_law_recall: true` (never cite statutes, penalty caps, or limitation periods from training memory)
- `require_temporal_as_of_check: true` and `require_coverage_gap_disclosure: true`
- `require_confidentiality_abstraction_before_public_search: true`
- Explicit `high_stakes_counsel_escalation_triggers` (criminal exposure, deadlines within 14 days, physical safety/eviction/deportation, bet-the-company or uncovered primary law, binding waivers/settlements)
- Mandatory `non_attorney_client_disclaimer`

---

## 5. Project B: L1–L5 Counsel Skills, Roles, Ethics & Hard Guardrails (`counsel/`)

### 5.1 Virtual Law Firm Organization & Anti-Swarm-Bloat Dynamic Routing (`counsel/CHARTER.md`, `counsel/roles/manifests.json`)

Project B models **16 least-privilege roles** statically checked in CI by `counsel/scripts/lint-role-scope.ts`:
- **Leadership & Governance (2):** `managing_partner` (triage & handoff only; `allowed_mcp_tools: []`, cannot mutate drafts or send externally) and `matter_manager` (1:1 `private:matter-*`, G1 conflict screen, Three Disasters check, deadlines & timelines).
- **Selective Practice Departments (10 — all `always_spawn: false`):** `practice_corporate_ma`, `practice_commercial_contracts`, `practice_litigation_arbitration`, `practice_criminal_compliance`, `practice_ip_tech`, `practice_employment_labor`, `practice_tax_finance`, `practice_international_cross_border`, `practice_privacy_data`, `practice_regulatory_admin`.
- **Specialized Support, Adversarial Red Team & Independent QA (4):**
  - `legal_research`: drives Project A tools with mandatory G2 PII sanitization on `"public"` scope and offset-only `CitationLedger`.
  - `evidence_investigation`: strict zero-egress `private:matter-*` ONLY; builds Tri-Model fact analysis & Legal Holds.
  - `red_team`: **strictly read-only on Blue-Team drafts** (`can_write_blue_drafts: false`); writes only to the append-only SHA-256 hash-chained `RedTeamLedger` (`survives | needs_fix | struck`) with a **single fatal-blocker veto** (no majority voting over fatal legal bars).
  - `ethics_qa`: independent final certification holding an **unoverridable technical FAIL veto** on G1–G6 or 6-axis citation failures.

**Complexity Tier Dynamic Selective Assembly & R4/R5/R6 Brakes:**

| Complexity Tier | Max Practice Groups | Default R4 Caps (`steps / RT rounds / tool calls`) | Typical Matters |
|---|---:|---|---|
| **Tier 0 — Quick Legal-Aid / Triage** | **1** | `20 / 1 / 25` | Tenant rent dispute, consumer refund, single statutory check, routine NDA screen |
| **Tier 1 — Single-Domain Advisory** | **1** | `45 / 2 / 60` | SaaS MSA redline, GDPR/PIPL DPA, single-jurisdiction termination, DSAR |
| **Tier 2 — Contentious / Multi-Issue** | **3** | `90 / 3 / 140` | Litigation/arbitration strategy, M&A due diligence, internal investigation |
| **Tier 3 — Cross-Border / Bet-the-Company** | **4** | `150 / 3 / 240` | Multi-jurisdiction restructuring, treaty/arbitration dispute, parallel regulatory defense |

- **R4 (Budget & Round Cap):** Clean termination with `terminal_reason = "budget_cap_reached"` surfacing verified partial outputs and open fatal risks.
- **R5 (External Halt & Staleness Watchdog):** User abort, mid-matter conflict hit, or `stale_needs_reverification` drift immediately halts drafting.
- **R6 (Phase-Gated Tool Grants):** Tool surface is strictly gated by `MatterLifecycleState` (`intake_pending` → `active_research` → `active_drafting` → `red_team_review` → `ethics_qa_gate` → `awaiting_hitl_approval` → `approved_for_delivery`).

### 5.2 Separated 4-Jurisdiction Ethics Profiles & Deterministic G1–G6 Software Gates (`counsel/ethics/`)

Legal ethics rules are **jurisdiction-specific public law**; `@global-legal/counsel` NEVER projects US ABA rules globally. Four separated profiles in `counsel/ethics/profiles/` are composed using a **strictest-applicable-rule floor** on cross-border matters:
- `us_aba.json` — ABA Model Rules (`1.1`, `1.6`, `1.7`, `1.9`, `3.3`, `5.1`, `5.3`) + Formal Opinion 512 (GenAI supervision & verification).
- `cn_prc_lawyer_law.json` — PRC Law on Lawyers (Arts. `13`, `38`, `39`, `40`, `55`), ACLA Conduct Rules, PIPL & Data Security Law.
- `uk_sra.json` — SRA Principles 1–7, SRA Code of Conduct (Paras `1.4`, `3.2–3.5`, `6.1–6.5`), Legal Services Act 2007, UK GDPR.
- `eu_ccbe_gdpr.json` — CCBE Code of Conduct, GDPR, EU AI Act, and CJEU *Akzo Nobel* (C-550/07) in-house privilege limits.

All six guardrails are enforced deterministically in TypeScript (`counsel/ethics/gates.ts`):
- **G1 (`enforceConflictGate`):** Blocks progression out of `intake_pending` (and halts mid-matter on newly discovered entities) unless `status === "cleared"` or valid written waiver attestation satisfies the active profile.
- **G2 (`enforceWorkspaceBoundary`):** Enforces 1:1 `private:matter-<id>` isolation and fails closed if any `"public"` query leaks registered client entities, adverse parties, matter IDs, or private exhibit handles.
- **G3 (`enforcePrivacyTierFloor`):** Enforces Privacy Tiers `1–5` (air-gapped local → enterprise ZDR → consumer blocked with `ERR_PRIVACY_TIER_VIOLATION` / HTTP `403` / CLI exit `43`); NER redaction is defense-in-depth only.
- **G4 (`enforceHitlApprovalGate`):** Locks all external delivery/redline/filing actions behind a human-signed `scope_hash = sha256(artifact_bytes)`; any 1-byte post-approval edit automatically invalidates approval.
- **G5 (`enforceIdentityIntegrity`):** Blocks impersonation of licensed counsel, fabricated bar/license numbers, and missing `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE` notices.
- **G6 (`enforceDisclosureHeader`):** Validates all 6 mandatory fields of `FormalOpinionDisclosureHeader` (jurisdictions/traditions, factual assumptions & gaps, `as_of` date, segregated 6-axis citation verification counts with 0 unresolved for filing-grade drafts, ethics profiles checked, open items for human counsel).

### 5.3 L1–L5 Counsel Skills Library (`counsel/skills/INDEX.json` & `counsel/skills/L1..L5/`)

Every skill conforms to a standardized 6-artifact package validated by `counsel/scripts/validate-skills.ts`:
```text
counsel/skills/L<1-5>/<skill-slug>/
├── SKILL.md                    # YAML frontmatter (name, tier, version, owner_role, supported_traditions,
│                               #   minimum_privacy_tier, required_mcp_tools, hitl_gate_required, reads_practice_profile)
├── references/reference-guide.md
├── checklists/checklist.md
├── templates/output-template.md
└── evals/
    ├── evals.yaml              # Automated scenario prompts & negative-control traps
    └── gold-rubric.md          # Pass/fail grading rubric
```

**Implemented MVP First Wave (15 of 44 Catalog Skills Across All 5 Tiers):**

| Tier | Domain Focus | Implemented MVP Skills (`15`) | Planned Roadmap (`29`) |
|---|---|---|---|
| **L1** | Client Service & Matter Management (`5/9`) | `practice-profile-cold-start`, `client-intake`, `conflict-check`, `matter-management`, `deadline-management` | `fact-investigation`, `matter-assessment`, `jurisdiction-selection`, `client-counseling` |
| **L2** | Legal Research & Verification (`2/8`) | `statutory-research`, `legal-citation-check` | `case-law-research`, `precedent-analysis`, `comparative-law`, `treaty-analysis`, `legal-doctrine-review`, `regulatory-monitoring` |
| **L3** | Substantive Legal Services & Legal Aid (`3/11`) | `contract-review`, `legal-opinion-drafting`, `legal-aid-triage` | `contract-drafting`, `corporate-due-diligence`, `merger-acquisition`, `litigation-strategy`, `arbitration-strategy`, `compliance-assessment`, `ip-analysis`, `employment-review` |
| **L4** | Adversarial Red Team & QA (`4/8`) | `opposing-counsel-review`, `judicial-perspective-review`, `evidence-sufficiency`, `legal-opinion-qa` | `red-team-legal-analysis`, `counterargument-generation`, `citation-integrity-audit`, `risk-calibration` |
| **L5** | Executive Strategy & Decisioning (`1/8`) | `decision-memo` | `legal-strategy-planning`, `settlement-analysis`, `negotiation-strategy`, `litigation-cost-benefit`, `cross-border-structuring`, `regulatory-response`, `multi-jurisdiction-opinion` |

Every skill pairs its Project A MCP tool bindings (`required_mcp_tools`) with equivalent `global-legal ... --json` CLI fallback commands inside `counsel/skills/INDEX.json`, ensuring seamless execution whether a user connects via MCP or runs purely in a terminal agent.

---

## 6. Cross-References

- Storage, 4-axis versioning, contentless FTS5 benchmark & static hosting: [`docs/architecture/online-corpus-and-lightweight-index.md`](./online-corpus-and-lightweight-index.md)
- Canonical 6-entity schema & temporal semantics: [`docs/architecture/canonical-schema-and-dag.md`](./canonical-schema-and-dag.md)
- Project B Architectural Blueprint & Charter: [`docs/architecture/project-b-global-legal-counsel.md`](./project-b-global-legal-counsel.md), [`counsel/CHARTER.md`](../../counsel/CHARTER.md)
