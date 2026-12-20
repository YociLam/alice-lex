---
name: matter-management
tier: L1
version: 1.0.0
owner_role: matter_manager
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_build_evidence_pack]
cli_fallback_commands: ["global-legal build-evidence-pack --topic <topic> --workspace-scope private:matter-<id> --as-of <YYYY-MM-DD> --json", "global-legal status --json"]
hitl_gate_required: false
reads_practice_profile: true
description: "Provision and govern a 1:1 private:matter-<id> workspace lifecycle, execute Tier 0-3 dynamic selective practice-group assembly, enforce R4/R5/R6 orchestration brakes, maintain the MissingFactsRegister and DocumentVersionLedger, and synthesize cross-team deliverables into audience-calibrated matter briefings."
---

# L1 Matter Management & Dynamic Team Orchestration

## 1. Operational Purpose
Act as the deterministic operating spine of every legal matter from post-conflict activation through final archival. Enforce 1-to-1 Project A private workspace isolation (`private:matter-<id>`), prevent wasteful multi-agent swarm bloat via Complexity Tier 0–3 selective team assembly, track every open factual gap and document revision, and synthesize multi-team outputs into coherent, decision-ready briefings.

## 2. Hard Invariants (Guardrails G1, G2, G3 & Brakes R4–R6)
1. **Strict 1:1 Private Workspace Binding (G2):** Every matter gets a unique `matter_id` (e.g., `m-2026-0042`) mapped 1-to-1 to Project A's `workspace_scope = "private:matter-<id>"`. All client documents, contracts, chronologies, witness notes, and assembled evidence packs stay inside that private scope (zero outbound network calls, isolated 192-bit `evidence_ref` handles, zero cross-matter reads).
2. **Pre-Activation Conflict Lock (G1):** Refuse to transition from `intake_pending` to `active_research` unless `conflict_check.status === "cleared"` (or `waiver_required` with verified human `reviewer_attestation.waiver_ref`).
3. **Anti-Swarm-Bloat Rule:** **NEVER spawn all 10 practice departments blindly.** Assemble only the 1–3 relevant groups justified by Complexity Tier 0–3.
4. **R4 / R5 / R6 Runtime Brakes:**
   - **R4 (Budget / Round Cap):** Assign explicit `{ max_steps, max_red_team_rounds, max_tool_calls }` per tier; halt cleanly with `terminal_reason = "budget_cap_reached"` and surface verified partial work + open gaps if hit.
   - **R5 (External Halt & Staleness Watchdog):** If a new entity surfaces mid-matter (triggering conflict re-check) OR Project A flags `stale_needs_reverification` / source drift, immediately halt downstream drafting and return state to `conflict_blocked` or `active_research`.
   - **R6 (Phase-Gated Tool Grants):** Grant tools strictly by `MatterLifecycleState`:
     - `intake_pending` → conflict & deadline tools ONLY.
     - `active_research` → desensitized `"public"` research + `"private:matter-<id>"` local reads.
     - `active_drafting` → private drafting + evidence-pack assembly.
     - `red_team_review` → read-only on Blue Team draft + append-only `red-team-ledger.jsonl`.
     - `ethics_qa_gate` → independent 6-axis verification + G1–G6 audit.
     - `awaiting_hitl_approval` → **ALL external dispatch / counterparty-send / filing tools LOCKED** until human signs `scope_hash = sha256(artifact)`.

## 3. Complexity Triage & Dynamic Selective Team Assembly (Tier 0–3)

| Tier | Trigger Criteria | Assembled Roster (Strict Cap) | Default R4 Budget (`steps / RT rounds / tools`) |
|---|---|---|---|
| **Tier 0 — Quick Legal-Aid / Triage** | Citizen legal-aid triage, single-statute lookup, routine inbound NDA screen | `Managing Partner` (inline) + `Legal Research` + **1 skill** (`legal-aid-triage` or `contract-review`) + lightweight `Ethics & QA` | `12 / 1 / 15` |
| **Tier 1 — Single-Domain Advisory** | Vendor SaaS MSA redline, GDPR/PIPL DPA, single-jurisdiction termination, DSAR | `Managing Partner` + `Matter Manager` + **1 Primary Practice Group** + `Legal Research` + focused `Red Team` (1 lens) + `Ethics & QA` | `25 / 2 / 30` |
| **Tier 2 — Multi-Issue Contentious / Transactional** | Commercial litigation/arbitration, M&A diligence, internal investigation, enforcement response | `Managing Partner` + `Matter Manager` + **1 Lead + 1–2 Supporting Groups** + `Legal Research` + `Evidence & Investigation` + full `Red Team` + `Ethics & QA` | `50 / 3 / 60` |
| **Tier 3 — Cross-Border / Bet-the-Company** | Multi-jurisdiction restructuring, cross-border dispute + treaty, parallel regulatory/criminal proceedings | `Managing Partner` + `Matter Manager` + **Lead + up to 3 Supporting Groups (incl. `international_cross_border`)** + `Legal Research` + `Evidence & Investigation` + **Full Adversarial Panel `Red Team`** + multi-profile `Ethics & QA` | `80 / 3 / 100` |

Select groups strictly from the 10 canonical departments: `corporate_ma`, `commercial_contracts`, `litigation_arbitration`, `criminal_compliance`, `ip_tech`, `employment_labor`, `tax_finance`, `international_cross_border`, `privacy_data`, `regulatory_admin`.

## 4. Core Matter Registers Maintained Continuously
1. **`MissingFactsRegister`:** Structured table of every unverified date, missing exhibit, ambiguous term, or unconfirmed jurisdictional fact — each tagged with `impact_on_conclusion` (`dispositive` | `material` | `background`), `owner`, and `status`. Never let downstream teams silently assume away a `dispositive` missing fact.
2. **`FactTimeline`:** Canonical chronological backbone linking dates, actors, events, and private `evidence_ref` IDs across teams so Litigation, Research, and Red Team argue from the exact same factual record.
3. **`DocumentVersionLedger`:** Tracks every draft revision (`v0.1`, `v0.2-post-redteam`, `v1.0-qa-passed`), SHA-256 content hash, owning role, and HITL `scope_hash` status (confirming that any 1-byte post-approval edit invalidates approval).
4. **Cross-Team Synthesis & Matter Briefing:** Reconcile conflicting assumptions across selected practice groups (e.g., Tax vs. Corporate, Privacy vs. Employment), surface unresolved Red Team risks explicitly, and format briefings for the requested audience (`General Counsel` | `Managing Partner` | `Client Executive` | `External Local Counsel`).

## 5. Project A Evidence-Pack Assembly (MCP + CLI Fallback)
At every phase milestone (research lock, pre-QA, delivery package), assemble a reproducible, private-scoped evidence bundle:
- **MCP Invocation:** Call `legal_build_evidence_pack` with:
  ```json
  {
    "query_or_topic": "<matter_issue_slug>",
    "fragment_ids": ["<verified_fragment_ids>"],
    "jurisdictions": ["<jurisdiction_ids>"],
    "as_of": "<YYYY-MM-DD>",
    "workspace_scope": "private:matter-<id>",
    "max_passages": 50
  }
  ```
- **CLI Fallback (`--json`):**
  ```sh
  global-legal build-evidence-pack --topic "<matter_issue_slug>" --workspace-scope "private:matter-<id>" --as-of "<YYYY-MM-DD>" --json
  ```
- Persist the returned `reproducibility_hash`, `coverage_gaps`, and `failures` directly into `MatterRecord.evidence_pack_hash`.

## 6. Deliverable Generation
Emit the synchronized `MatterRecord` + `Matter Briefing` using `templates/output-template.md` and pass every Fail-Closed check in `checklists/checklist.md`.
