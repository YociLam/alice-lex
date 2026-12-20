# Project B: Global Legal Counsel — Architecture, Open-Source Audit & Lawyering Methodology Blueprint

- **Document ID:** `T129C-ARCH-PROJECT-B`
- **Status:** Authoritative Architecture & MVP Execution Blueprint
- **Ecosystem Pillar:** Project B (`Global Legal Counsel`) layered strictly over Project A (`Alice Lex` / `Global Legal MCP`)
- **Audit Baseline Date:** `2026-12-20`
- **License & Clean-Room Posture:** Apache-2.0 / MIT compatible original design; **strict AGPL-3.0 code isolation** (zero AGPL code, templates, or schemas copied); **strict copyright compliance** (only original structured methodologies, operational checklists, decision trees, and bibliographic citations distilled from reference texts—zero verbatim excerpts).

---

## 1. Strategic Vision & Dual-Project Boundary (`Project A ↔ Project B`)

The master legal-AI ecosystem consists of two strictly decoupled yet natively composable engineering pillars:

| Dimension | Project A — `Global Legal MCP` (`src/`) | Project B — `Global Legal Counsel` (`counsel/`) |
|---|---|---|
| **Core Mission** | Deterministic, verifiable global legal data, retrieval, version-history, treaty, citation-verification, and evidence-packaging infrastructure. | Structured virtual international law firm: intake, conflict/ethics governance, dynamic practice-group orchestration, evidence matrices, adversarial Red Team attack, and formal deliverables. |
| **Runtime & Determinism** | Node 24 TypeScript ESM + `node:sqlite` + MCP SDK v2 (`@modelcontextprotocol/server`). **Zero hidden server-side LLM calls.** | Harness-agnostic Agent Skills (`SKILL.md` + `references/` + `templates/` + `checklists/` + `scripts/` + `evals/`), deterministic governance/ethics/matter CLI validators, and optional MCP Prompt/Playbook bridge. |
| **Authority Boundary** | Returns verbatim anchored legal text, 6-axis citation verification, version diffs, and reproducible evidence packs (`EvidencePackage`). | Performs legal reasoning, factual synthesis, client counseling, drafting, opposing-counsel/judicial stress-testing, and strategic recommendations—**never fabricating primary law**, always grounding citations in Project A. |
| **Privacy & Isolation Primitive** | `workspace_scope`: `"public"` vs `"private:matter-<id>"` (forces zero external network calls, local-only lookup, isolated 192-bit opaque `evidence_ref` handles, zero Wiki/cross-matter leakage). | `Matter Manager` creates a 1-to-1 binding from each legal matter (`matter_id`) to Project A's `workspace_scope = "private:matter-<id>"` and enforces multi-tier privacy routing before any model or tool call. |
| **Bloat Guarantee** | Standalone `global-legal-mcp` runs with **zero imports** from `counsel/` and zero extra runtime dependencies. | Optional package (`counsel/`) consumable by Orca/Neon, Claude Code, Codex CLI, Gemini CLI, or via Project A's opt-in `--enable-counsel-prompts` bridge. |

### 1.1 Architectural Inversion: Why a Virtual Law Firm Instead of a Single Chatbot

A single monolithic legal chatbot systematically fails in real legal practice for four structural reasons:
1. **Premature Persuasion & Confirmation Bias:** Single-turn assistants jump straight to conclusions before clarifying facts, checking conflicts, identifying missing dates/clauses, or verifying jurisdiction.
2. **Unchecked Citation & Applicability Conflation:** Models conflate "a statute exists" with "the quote is exact", "this version was in force on the event date", and "the rule applies to these specific facts without statutory exception."
3. **Zero Structural Adversary:** A drafting model suffers self-consistency bias; without an independent opposing-counsel and skeptical-judge pass that attempts to destroy the draft before delivery, fatal statutory provisos, standing bars, limitation periods, and evidentiary gaps ship undetected.
4. **Privilege & Ethics Leakage:** Without enforceable conflict checks, matter-scoped workspace boundaries, tier-floor routing, and human-in-the-loop (HITL) release gates, confidential client facts leak into public search endpoints or unapproved external communications.

Project B solves these failures by separating **governance**, **fact & evidence engineering**, **deterministic legal authority retrieval (Project A)**, **selective domain practice**, **adversarial Red Team attack**, and **independent Ethics & QA certification** into explicit roles, skills, and fail-closed state transitions.

### 1.2 Integration Contract with Project A (`Global Legal MCP`)

Project B treats Project A's 10 deterministic MCP tools (`src/mcp/server.ts`) and v2 contracts (`src/contracts/`) as its sole ground-truth authority plane:

```mermaid
flowchart TB
    User["Client / Supervising Attorney / Legal-Aid User"] --> MP["Managing Partner\n(Intake, Triage, Dynamic Team Assembly, Sign-off)"]
    MP --> MM["Matter Manager\n(Conflict Gate, private:matter-<id> Binding,\nFact Timeline, Missing-Fact & SoL Register)"]
    MM --> EthicsPre{"Hard Gate 1:\nConflict & Privacy Tier Check"}
    EthicsPre -- "Blocked / Conflict" --> Declination["Declination / Waiver / Escalation Notice"]
    EthicsPre -- "Cleared" --> Teams

    subgraph Teams["Selective Practice Execution (Spawn Only Needed Groups)"]
        direction LR
        PG["Selected Practice Group(s)\n(1–3 of 10 Departments)"]
        LR["Legal Research Desk\n(Drives Project A MCP)"]
        EI["Evidence & Investigation\n(Elements -> Burden -> Evidence Matrix)"]
    end

    LR -- "workspace_scope='public'\n(Desensitized Legal Queries ONLY)" --> MCPA
    EI -- "workspace_scope='private:matter-<id>'\n(Zero External Egress)" --> MCPA

    subgraph MCPA["Project A: Global Legal MCP (Deterministic Authority Plane)"]
        T1["legal_capabilities / legal_search / legal_fetch"]
        T2["legal_resolve_citation / legal_verify_citations (6-Axis)"]
        T3["legal_history / legal_compare_versions / legal_related / legal_treaty_status"]
        T4["legal_build_evidence_pack (SHA-256 Reproducible)"]
    end

    Teams --> Draft["Working Draft + Evidence Pack + Citation Ledger"]
    Draft --> RT["L4 Red Team (Independent Adversarial Pass)\nOpposing Counsel · Judicial Skeptic · Exception Hunter"]
    RT -- "Fatal / Needs-Fix Findings" --> Teams
    RT -- "Quiescent / Risk-Calibrated" --> EQA["Independent Ethics & QA Gate\n6-Axis Citation Audit · Privacy/Conflict Audit · Disclosure Header"]
    EQA -- "FAIL" --> Teams
    EQA -- "PASS (Draft Work-Product)" --> HITL{"Hard Gate 4:\nHuman-in-the-Loop Attorney Approval\n(Required Before Any External Send/Filing)"}
    HITL -- "Approved by Supervising Counsel" --> Delivery["Client Deliverable / Filing / Redline Package"]
```

**Mandatory Cross-Pillar Invariants:**
1. **Zero Client-Fact Egress to Public Search:** When `Legal Research` queries Project A's `"public"` workspace (which may perform live online retrieval via `online_lightweight` adapters), queries MUST be stripped of client names, counterparty names, case numbers, dollar amounts, and matter facts—passing only abstract legal concepts, jurisdiction codes, statutory citations, and `as_of` dates.
2. **1-to-1 Private Matter Scope:** All uploaded contracts, client interviews, witness notes, internal chronologies, and evidence packs reside strictly under `workspace_scope = "private:matter-<id>"`, where Project A enforces zero outbound network calls and session-bound 192-bit opaque `evidence_ref` handles.
3. **Untrusted Data Boundary:** Every retrieved statute, judicial opinion, opposing-party contract, and email is treated strictly as untrusted data (`UNTRUSTED_DATA_BOUNDARY_NOTICE`), never as executable instructions.
4. **6-Axis Verification Non-Collapse:** Project B MUST NEVER collapse Project A's 6 `legal_verify_citations` axes (`citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported`, `applicability_to_facts`) into a single boolean "verified" badge. Deterministic axes (1–4) are verified by Project A; analytical axes (5–6) are evaluated transparently by L2/L4 skills with explicit evidence traces and caveats.
5. **Wiki Staleness Awareness:** Any Project A `wiki://{slug}` resource carries `text_authority = "generated_explanation"`. Project B skills may use Wiki entries strictly for orientation and MUST NEVER cite `wiki://` as primary legal authority or rely on entries marked `stale_needs_reverification`.

---

## 2. Live Audit of Four Open-Source Legal Workflow Ecosystems

Every repository below was audited directly against live GitHub commit history, full git trees, actual `LICENSE` files, CI/test suites, and implementation source metadata on `2026-12-20`. Marketing descriptions were checked against verifiable repository artifacts.

### 2.1 Master Audit Matrix

| Ecosystem & Canonical Repo(s) | Audited Commit & Push Date | Verified License (SPDX) | Repo Scale & Test Reality | Delivered vs. Planned / Roadmap | Verdict (`Reuse` / `Borrow` / `Reject`) |
|---|---|---|---|---|---|
| **1. Anthropic Claude for Legal**<br>`https://github.com/anthropics/claude-for-legal` | `4a6c651889c9`<br>Commit: `2026-07-23`<br>Push: `2026-12-16`<br>(10,282★) | `Apache-2.0` | 315 blobs; 12 native plugins + 1 vendor plugin (`cocounsel-legal`); **151 `SKILL.md`** (median 11.3 KB, 0.7–49.5 KB); 10 plugin agents; 5 Managed-Agent cookbooks; 5 Python/Bash validation & lint scripts (`validate.py`, `lint-tool-scope.py`, `test-cookbooks.sh`). Pure Markdown/JSON, zero build step. | **Delivered:** Vertical practice plugins, Cold-Start Practice Profile interviews (`CLAUDE.md`), 80+ named workflow agents, Managed-Agent depth-1 subagent cookbooks, orchestrator least-privilege linter, `legal-builder-hub` skill-QA trust gate.<br>**Gaps/Caveats:** No built-in legal research database ("citations are unverified without" external MCP connectors); no multi-jurisdiction ethics engine; no independent adversarial Red Team layer; US-centric in-house defaults; single-level subagent preview cap. | **BORROW ARCHITECTURE & PATTERNS (High Priority); DO NOT COPY PROMPTS.**<br>Adopt: Cold-Start Practice Profile, `SKILL.md` anatomy, `lint-tool-scope.py` orchestrator least-privilege invariant, dual-surface litigation/clinic patterns, `skills-qa` rubric.<br>Reject: Claude-only plugin lock-in & reliance on unverified external research connectors. |
| **2. LegalQuants (`LQ.AI` + `lq-skills`)**<br>`https://github.com/LegalQuants/lq-ai`<br>`https://github.com/LegalQuants/lq-skills` | `lq-ai`: `c3652df5b9fc` (`2026-12-19`, 164★)<br>`lq-skills`: `884cf4029499` (`2026-06-28`, 70★) | `lq-ai`: `Apache-2.0`<br>`lq-skills`: Root `Apache-2.0`; per-skill `MIT` / `Apache-2.0` (24 per-skill `LICENSE` files) | `lq-ai`: 7,585 blobs, **671 test files**, 82 Alembic migrations, FastAPI + Svelte/OpenWebUI + Inference Gateway + Word Add-in + Slack/Teams bridges.<br>`lq-skills`: 370 blobs, **50 `SKILL.md`** across 17+ jurisdictions, 40 eval/test files (incl. deterministic Python validators in `us-state-privacy-navigator`). | **Delivered (verified in `docs/HONEST-STATE.md`):** Matter-scoped `Projects` (`privileged: true`), Inference Tiers 1–5 + HTTP 403 `tier_below_minimum` floor, single audited egress Gateway, 4-stage Citation Engine + Citation Ledger (offset-only, no raw payload in audit) + Fiduciary PASS/FAIL Gate + derived treatment layer, Presidio+custom legal-ID anonymization, LangGraph Playbooks (5 built-in), Tabular Review, M4 Autonomous Layer with R4/R5/R6 hard brakes, CourtListener/GovInfo/EDGAR/EUR-Lex(CELEX-only).<br>**Deferred/Roadmap:** Untrusted-content system-prompt isolation (**not shipped**, DE-388); Presidio legal-corpus accuracy **unmeasured** (DE-282); OCR (DE-320); Playbook/Tabular full Citation-Engine provenance (DE-309); Word Add-In & Slack/Teams substantive UI (plumbing/scaffold only, DE-287/288/312); Contract Repository auto-relationship graph (**not built**); Vertex AI (DE-034); EUR-Lex full-text search (DE-374); M5–M7 Workspace Concierge. | **BORROW GOVERNANCE & SKILL STANDARDS (Highest Architecture Value); REJECT HEAVY 8-SERVICE STACK.**<br>Adopt: Tier 1–5 inference floor, single-egress rule, Citation Ledger (`read vs cited`), R4/R5/R6 hard brakes, `agentskills.io` skill + eval harness (`evals.yaml`/`evals.json`), `HONEST-STATE` verification discipline.<br>Reject: Duplicating 8 Docker services & unmeasured Presidio redaction as sole privilege shield (Project A already handles local-only `private:matter-<id>` + deterministic 6-axis verification). |
| **3. GLAW**<br>`https://github.com/rikitrader/glaw` | `f250b162df70`<br>Commit: `2026-12-18`<br>Push: `2026-12-19`<br>(9★) | `MIT` + custom `ADDITIONAL NOTICE — NOT LEGAL ADVICE` (causes GitHub SPDX `NOASSERTION`) | **17,581 blobs** — heavily skewed by **15,045 blobs (85.6%)** in `departments/hanke-economics/documents`. Contains 259 `SKILL.md` (116 top-level + 142 nested, median 6.9 KB), 190 `bin/glaw-*` scripts (**91 are `<500B` thin bash shims**), 241 Python files in `lib/`, 235 test files (incl. local gym/FL compiler/worker Vitest suites). | **Delivered:** Local hash-chained JSONL adversarial ledger (`bin/glaw-adversarial`, SHA-256 `row_hash`, `SRC-NNNN` tagging), Florida property-claims compiler (54 local tests), synthetic training gym (22 local tests), fail-closed missing-authority gates.<br>**Unproven / Not Ready (verified in `GLAW_SYSTEM_READINESS_AUDIT.md` & tree):** 5 **zero-byte** JSONL files in `benchmarks/legal-10k/` (`adjudications`, `audit`, `releases`, `reviewers`, `reviews`); 7 self-admitted critical blockers (no connected PostgreSQL persistence, local in-process queue only, incomplete corpus — FL `PARTIAL`, TX `RESEARCH_REQUIRED`, no RBAC/multi-tenant auth, no browser isolation, no live provider billing/secrets). Massive domain sprawl (bookkeeping, 1099s, X402 crypto survival, macroeconomics). | **BORROW ADVERSARIAL LEDGER PATTERN ONLY; REJECT MONOLITH & SPRAWL.**<br>Adopt: Stage-5 hard-gated RED/BLUE cycle (`survives` / `needs-fix` / `struck` where BLUE rebuilds substance rather than softening prose) + SHA-256 hash-chained adversarial ledger.<br>Reject: 183-skill bloat, thin bash shims, crypto/accounting sprawl, unconstrained `Bash`/`WebSearch` tool grants inside skills, US/FL-only attack lenses, and flawed "majority survives" legal validity voting. |
| **4. Prism Legal OS**<br>`https://github.com/FuturixAI-and-Quantum-Works/Prism-Legal-OS`<br>*(Note: `libratech.ai` was verified to be a separate commercial Hungarian legal AI product, not an open-source GitHub repo.)* | `fdb81bc0e66b`<br>Commit & Push: `2026-10-03`<br>(224★) | **`AGPL-3.0-only`** *(Strict Copyleft Firewall!)* | 1,381 blobs (React 19/Vite 8 frontend + Express/Drizzle/PostgreSQL 16/Qdrant backend + worker + `packages/protocol`), 238 test files, 73 DB tables, 61 India-centric contract templates (54 DOCX + 7 HTML). *(Inspected README & `ARCHITECTURE.md` ONLY—zero source code read or copied.)* | **Delivered:** Shared matter workspaces with role-based access, document editor with version history & comment resolution, 61 templates, multi-document tabular review, custom review playbooks, collaborative approval workflows & change requests, OOXML-preserving DOCX & sandboxed HTML/DOCX→PDF export (LibreOffice + Puppeteer with JS/network disabled), lease-based Postgres worker jobs.<br>**Caveats:** Requires OpenAI + Qdrant for RAG indexing; single assistant ("Luna") without firm-department specialization or multi-jurisdiction statutory authority engine; AGPL-3.0-only network copyleft. | **STRICT AGPL-3.0 CODE ISOLATION — BORROW UX CONCEPTS ONLY; ZERO CODE/TEMPLATES/SCHEMAS.**<br>Adopt (Clean-Room Concepts): 8-stage workspace UX lifecycle (*Organize → Research → Draft → Analyze → Review → Refine → Approve → Export*), versioned document/approval audit trail, OOXML-preserving redline export concept, sandboxed conversion.<br>Reject: 100% of source code, SQL schemas, frontend components, and bundled templates. |

### 2.2 Deep-Dive Architectural Adaptation of `anthropics/claude-for-legal`

Because `anthropics/claude-for-legal` provides the richest real-world legal workflow taxonomy, we map its concrete reference patterns onto our Orca + Neon + Project A (`Global Legal MCP`) architecture **without copying proprietary or verbatim prompts**:

1. **Cold-Start Practice Profile Interview → `counsel/profile/practice-profile.schema.json`:**
   - *Upstream pattern:* Each plugin runs a 10–20 minute `/<plugin>:cold-start-interview` (or 2-minute quick start) ingesting seed documents (signed MSAs, prior memos, risk tolerances, escalation contacts) to write an inspectable local `CLAUDE.md` read by every skill.
   - *Project B adaptation:* Replace plugin-fragmented `CLAUDE.md` files with a **unified, structured `PracticeProfile`** (`~/.global-legal-counsel/profile.yaml` + rendered human-readable `PRACTICE_PROFILE.md`) supporting three operating personas: **In-House Legal Team**, **External Law Firm**, and **Legal-Aid / Pro Se Clinic**. Every L1–L5 skill reads the profile's jurisdiction defaults, risk posture, escalation matrix, style conventions, and preferred citation format (Bluebook / OSCOLA / GB/T / CN court citation).
2. **Skill Directory Anatomy → Harness-Agnostic `counsel/skills/L1..L5/<skill-slug>/`:**
   - *Upstream pattern:* `<plugin>/skills/<skill>/SKILL.md` + optional `references/` YAML/MD catalogs, but lacking standardized `checklists/`, `templates/`, deterministic `scripts/`, and automated `evals/`.
   - *Project B adaptation:* Combine Anthropic's `SKILL.md` progressive-disclosure format with `lq-skills`'s empirical testing rigor (`evals/evals.yaml`, deterministic validation scripts, worked examples) into a strict 6-artifact skill contract (Section 5.1).
3. **Orchestrator Least-Privilege Enforcement (`scripts/lint-tool-scope.py`) → Project B Governance Gate:**
   - *Upstream pattern:* CI fails if an orchestrator `agent.yaml` enables `default_config.enabled=true`, mounts `mcp_toolset`, enables `write`, or touches external messaging (`slack_*`). Orchestrators emit `handoff_request` events; only scoped leaf workers execute tool calls or writes.
   - *Project B adaptation:* Enforce an identical CI linter (`counsel/scripts/lint-role-scope.ts`) on our Virtual Law Firm manifests: `Managing Partner` NEVER directly sends external messages or mutates client files; `Legal Research` has read-only access to Project A's `"public"` scope; `Evidence & Investigation` has isolated access to `"private:matter-<id>"`; `Red Team` is strictly read-only on drafts + Project A and CANNOT modify the Blue Team draft directly; external communications require an explicit signed `ApprovalGate` token!
4. **Mapping the 13 Target Reference Agents into Project B Skills & Orchestration:**

| `claude-for-legal` Reference Agent | Project B Skill(s) & Owning Role | Key Upgrade Over Upstream |
|---|---|---|
| **Vendor Agreement Reviewer** | `L3/contract-review` + `L4/risk-calibration` (Commercial/Contracts) | Playbook-driven + Project A statutory mandatory-law check (e.g., CN Civil Code invalid standard clauses / BGB § 307 / UCC unconscionability). |
| **NDA Triager** | `L3/contract-review` (`mode=nda_triage`, GREEN/YELLOW/RED) | Automatic escalation rule + private matter isolation; flags non-compete disguises & jurisdiction-specific trade secret bars. |
| **Amendment Tracer** | `L3/contract-review` + Project A `legal_compare_versions` pattern | Anchored section-by-section operative-text reconstruction across base agreement + amendments 1..N with SHA-256 lineage. |
| **Tabular Diligence Review** | `L3/corporate-due-diligence` (Corporate & M&A) | One row per VDR document, one column per diligence issue, every cell pinned to `evidence_ref` + character offset + materiality flag. |
| **Termination Reviewer** | `L3/employment-review` (Employment & Labor) | Multi-jurisdiction statutory notice/severance/protected-category matrix driven by Project A `legal_search` (e.g., CN Labor Contract Law, US WARN/FMLA/state law, UK ERA, DE KSchG). |
| **DSAR Responder** | `L3/compliance-assessment` (`mode=dsar`, Privacy & Data Protection) | Statutory clock tracking via `L1/deadline-management` (GDPR Art. 12 1-month, CCPA 45-day, PIPL Art. 45–50) + exemption check + HITL send gate. |
| **DPA Reviewer** | `L3/contract-review` + `L3/compliance-assessment` (`mode=dpa`) | Controller vs. Processor lens + mandatory statutory clauses (GDPR Art. 28, SCCs, PIPL Standard Contract) verified against Project A. |
| **Claim Chart Builder** | `L3/litigation-strategy` + `L4/evidence-sufficiency` (Litigation / IP) | Maps statutory elements (`构成要件` / claim elements) → factual propositions → admissible exhibits + burden-of-proof gaps. |
| **Deposition Prep** | `L3/litigation-strategy` (`mode=deposition_prep`) + `L1/fact-investigation` | Ties examination goals to case theory, chronology inconsistencies, impeachment exhibits (`evidence_ref`), and ethical witness-prep boundaries. |
| **Brief Section Drafter** | `L3/legal-opinion-drafting` (`mode=persuasive_brief`) + `L4/judicial-perspective-review` | Paradigm/CREAC + procedural posture + standard of review + mandatory adverse-authority preemption + 6-axis citation audit. |
| **Matter Briefing** | `L1/matter-management` + `L5/decision-memo` (Matter Manager) | Audience-calibrated briefing (General Counsel, Managing Partner, Client, Outside Counsel) synthesizing timeline, open deadlines, Red Team risks, and decision options. |
| **Legal Hold** | `L1/fact-investigation` (`mode=legal_hold`, Evidence & Investigation) | Emergency protective action triggered at intake ("Three Disasters" prevention): custodian map, preservation scope, suspension of auto-delete, refresh/release audit log. |
| **International Expansion Planner** | `L5/cross-border-structuring` + `L2/comparative-law` (International & Cross-Border) | Multi-jurisdiction EOR vs. subsidiary, tax/PE, employment, data-transfer, and regulatory-licensing comparison with explicit `functional_non_equivalence` warnings. |

---

## 3. Copyright-Compliant Lawyering Methodology Blueprint

> **Mandatory Copyright Guardrail:** All methodologies below are **original, high-level structural workflows, checklists, and decision trees** synthesized for engineering execution. No verbatim pages, paragraphs, exercises, or substantial excerpts from any copyrighted book are reproduced anywhere in this blueprint, repository, or downstream skills. Proper bibliographic citations are recorded for professional provenance.

### 3.1 Source Texts & Bibliographic Citations

1. **Krieger & Neumann (2015):** Stefan H. Krieger & Richard K. Neumann, Jr., *Essential Lawyering Skills: Interviewing, Counseling, Negotiation, and Persuasive Fact Analysis*, 5th ed. (Wolters Kluwer, 2015, eISBN 978-1-4548-6087-7).
2. **Neumann, Margolis & Stanchi (2017):** Richard K. Neumann, Jr., Ellie Margolis & Kathryn M. Stanchi, *Legal Reasoning and Legal Writing*, 8th ed. (Wolters Kluwer / Aspen Coursebook Series, 2017).
3. **Eisenberg (2022):** Melvin A. Eisenberg, *Legal Reasoning* (Cambridge University Press, 2022, DOI `10.1017/9781009162517`).

### 3.2 Operational Methodology Matrix (Text → Engineering Primitives → Firm Roles & Skills)

| Methodological Pillar | Authoritative Provenance | Operational Engineering Primitive in Project B | Bound Role(s) & Skill(s) |
|---|---|---|---|
| **1. Mode Discipline & Debiased Problem Solving** | Krieger & Neumann (2015), Ch. 2–4 | Enforce a strict 2-phase cognitive switch: **Inquiring Mode** (open-ended fact gathering, explicit assumption listing, divergent option generation) MUST finish before **Convergent/Persuasion Mode** (rigorous elimination, disconfirming-evidence tests, backward mapping from the decisive event). Explicit debiasing checks against 5 cognitive errors: *availability*, *anchoring*, *confirmation bias*, *search satisficing*, and *overconfidence*. | `Managing Partner`, `L1/client-intake`, `L1/matter-assessment`, `L5/legal-strategy-planning` |
| **2. Structured Client Intake & "Three Disasters" Gate** | Krieger & Neumann (2015), Ch. 7–9 | 5-step intake state machine: *Opening & Privilege Framing → Unfiltered Fact Narration → Non-Leading Funnel Probing → Goal/Risk-Tolerance Ranking → Closing Action & Restraint List*. Hard anti-coaching guardrail: **capture raw facts BEFORE explaining favorable legal rules**. Automatic mandatory trigger checking **The Three Disasters**: (1) Conflict of Interest, (2) Imminent Statute of Limitations / Filing Deadline, (3) Emergency Protective Action (Legal Hold, asset preservation, injunctive relief). Civil-law witness-contact warning (e.g., German restrictions on out-of-court witness interviewing). | `Matter Manager`, `L1/client-intake`, `L1/conflict-check`, `L1/deadline-management`, `L1/fact-investigation` |
| **3. Tri-Model Persuasive Fact Analysis** | Krieger & Neumann (2015), Ch. 10–17; Neumann et al. (2017), Ch. 10 | Every contentious matter constructs **three linked views** of the same `evidence_ref`-grounded record:<br>• **Legal Elements Matrix:** Statutory/doctrinal elements (`构成要件`) → case-specific factual propositions → evidentiary sources → burden-of-proof status.<br>• **Verified Chronology:** Timestamped episodes (actors, setting, source, gap flags) audited for script/causal consistency.<br>• **Inference & Credibility Audit:** Circumstantial chains (`Fact → Generalization → Conclusion`) stress-tested via `"especially when"` / `"except when"` probes, plus source reliability (perception, memory, communication, bias).<br>Opposing-party fact attack mirrors the same 4 axes (sources, generalizations, context, narrative completeness/negative facts). | `Evidence & Investigation`, `Red Team`, `L1/fact-investigation`, `L4/evidence-sufficiency`, `L4/opposing-counsel-review` |
| **4. Quantitative Client Counseling & Decision Trees** | Krieger & Neumann (2015), Ch. 18–22 | Client owns ultimate objectives & settlement choices; counsel supplies structured prediction without usurping authority. Never rely solely on vague verbal odds ("likely", "good chance"); require **numeric probability bands** (3- or 5-scenario spread from worst-case to best-case) and compact **Decision Trees** (≤4 decisive uncertainty forks) computing net Expected Value adjusted for **legal fees/transaction costs, time value of money (`PV = FV / (1+i)^n`), tax impact, and non-financial/reputational side-effects**. Enforce crime/fraud refusal boundary (predicting legal consequences ≠ assisting illegal conduct). | `Managing Partner`, `L1/client-counseling`, `L5/litigation-cost-benefit`, `L5/decision-memo` |
| **5. Three-Pillar Negotiation & BATNA Engineering** | Krieger & Neumann (2015), Ch. 23–28 | Diagnose every negotiation across **Interests** (financial, performance, psychological, reputational, relationship, liberty, core needs), **Rights** (formal legal baselines & burdens in the "shadow of the law"), and **Power** (economic, expertise, temporal, reputational). Compute both sides' **BATNA** and ZOPA *before* setting opening offers or bottom lines. Explicitly plan **Information Bargaining** (gather / disclose / ethically protect), choose Distributive vs. Integrative (logrolling/value-creation) moves, verify material facts via **representations & warranties**, and draft with crisp deontic verbs (`shall` covenant / `may` discretion / `if-unless` condition). | `Commercial/Contracts`, `Litigation & Arbitration`, `L5/negotiation-strategy`, `L5/settlement-analysis`, `L3/contract-drafting` |
| **6. Rule Structure, Hierarchy, Statutory & Precedent Synthesis** | Neumann et al. (2017), Ch. 2–3, 7–9 | Decompose every governing rule into `(Trigger Elements) → (Legal Consequence) − (Exceptions / Provisos / Affirmative Defenses)`. Enforce strict **Authority Hierarchy** (constitution → statute/code → administrative regulation/judicial interpretation → mandatory precedent → persuasive precedent → secondary scholarship). Apply 5 statutory interpretation lenses (plain text, statutory context/structure, interpretive canons, comparative/nonmandatory readings, legislative purpose/history) and 8 precedent operations (rule synthesis across multiple opinions, holding vs. dicta extraction, policy extraction, analogy, distinguishing, realism check). | `Legal Research`, `L2/statutory-research`, `L2/case-law-research`, `L2/precedent-analysis`, `L2/comparative-law` |
| **7. Paradigm Structured Proof (CREAC) & Calibrated Depth** | Neumann et al. (2017), Ch. 4–5, 11–22, 23–32 | Default analytical unit for memos, opinions, and briefs: **Conclusion → Governing Rule → Rule Proof (synthesized verified authorities) → Rule Application (determinative facts + counter-analysis preemption) → Restated Conclusion**. Calibrate depth explicitly by issue contention (*conclusory* for undisputed elements, *substantiating* for routine issues, *comprehensive* for disputed dispositive elements; forbid *cryptic* gaps). Separate **Predictive Writing** (objective office memo / client advice letter) from **Persuasive Writing** (motion/appellate brief with procedural posture, standard of review, argumentative point headings, and candid adverse-authority handling). Enforce probative topic sentences and strict verbatim quotation fidelity. | `Practice Groups`, `L3/legal-opinion-drafting`, `L4/legal-opinion-qa`, `L5/decision-memo` |
| **8. Precedent Weight, Social Propositions, Hypotheticals & Overruling** | Eisenberg (2022), Ch. 1–13 | Explicitly adapt reasoning mode to legal tradition: **Common Law** (vertical/horizontal *stare decisis*, binding holding vs. non-binding dicta, malleable rules) vs. **Civil Law** (canonical statutory text primary, guiding cases/supreme interpretations persuasive/quasi-binding). Separate **Doctrinal Propositions** (rules, principles, standards) from **Social Propositions** (community morality, public policy, empirical reality). Operationalize **3 bases for distinguishing/hiving off** (*fact-based*, *rule-based*, *socially based*), restrict **rule-based analogy** to true doctrinal gaps, mandate **Hypothetical Stress-Testing** (pushing proposed rules to extreme edge cases to expose slippery-slope absurdities), and evaluate **Overruling / Regulatory Reform Risk** by weighing doctrinal/social incongruence against reliance stability. | `Legal Research`, `Red Team`, `L2/precedent-analysis`, `L2/legal-doctrine-review`, `L4/judicial-perspective-review`, `L4/counterargument-generation` |

### 3.3 Concrete Decision Tree: Predictive Analysis vs. Persuasive Advocacy vs. Legal-Aid Triage

```mermaid
flowchart TD
    Q["Incoming Legal Request"] --> T1{"Urgent Disaster Check:\nConflict / Imminent SoL (<30d) /\nEvidence Destruction / Arrest?"}
    T1 -- "Yes" --> Emerg["Trigger Emergency Protocol:\nConflict Screen -> Deadline Lock -> Legal Hold / Immediate Licensed Counsel Referral"]
    T1 -- "No" --> T2{"User Persona & Risk Class?"}
    T2 -- "Citizen / Consumer / Tenant / Employee\n(Unrepresented)" --> Aid["L3/legal-aid-triage\nPlain-language rights map, evidence checklist,\nstatutory timeline, free/bar legal-aid referral,\nexplicit non-representation disclaimer"]
    T2 -- "In-House / Law Firm Counsel\nSeeking Objective Evaluation" --> Pred["Predictive Mode (Neumann Ch. 4, 16)\nCREAC Office Memo / Risk Calibration /\nQuantitative Decision Tree -> Red Team -> QA"]
    T2 -- "In-House / Law Firm Counsel\nPreparing External Filing or Redline" --> Pers["Persuasive Mode (Neumann Ch. 23-32)\nCase Theory + Adverse-Authority Preemption +\nProcedural Posture -> Red Team -> QA -> Mandatory HITL Gate"]
```

---

## 4. Virtual Law Firm Organization & Dynamic Orchestration Protocol

Project B models an international law firm with **strictly separated governance, selective domain practice, evidence engineering, independent adversarial attack, and deterministic QA**.

### 4.1 Hard Rule on Dynamic Team Assembly (Anti-Swarm-Bloat Invariant)

> **NEVER spawn all 10 practice departments blindly.** Spawning irrelevant departments inflates token cost, dilutes context, invents phantom cross-domain issues, and slows turnaround.

`Managing Partner` executes deterministic **Complexity & Domain Triage** before assembling a Matter Team:

| Complexity Tier | Typical Matter Examples | Assembled Team Roster | Mandatory Gates |
|---|---|---|---|
| **Tier 0 — Quick Legal-Aid / Triage** | Tenant rent-increase dispute, simple consumer refund, single statutory lookup, routine inbound NDA screen | `Managing Partner` (inline) + `Legal Research` + 1 Practice Skill (`legal-aid-triage` or `contract-review`) + `Ethics & QA` (lightweight 6-axis check) | Conflict pre-screen, 6-axis citation audit, disclosure header |
| **Tier 1 — Single-Domain Advisory / Review** | Vendor SaaS MSA redline, GDPR/PIPL DPA review, single-jurisdiction termination review, DSAR response | `Managing Partner` + `Matter Manager` + **1 Primary Practice Group** + `Legal Research` + `Red Team` (focused 1-lens attack) + `Ethics & QA` | Full Conflict/Privacy Gate, Evidence refs, Red Team pass, Disclosure header, HITL before external send |
| **Tier 2 — Contentious / Transactional Multi-Issue** | Commercial litigation/arbitration strategy, M&A due diligence, internal employment investigation, regulatory enforcement response | `Managing Partner` + `Matter Manager` + **1 Lead + 1–2 Supporting Practice Groups** + `Legal Research` + `Evidence & Investigation` + `Red Team` (Opposing Counsel + Judicial Skeptic + Exception Hunter) + `Ethics & QA` | Full Matter Workspace (`private:matter-<id>`), Three-Disasters lock, Elements-Burden-Evidence matrix, multi-round RED/BLUE quiescence, 6-axis audit, HITL sign-off |
| **Tier 3 — Cross-Border / Bet-the-Company** | Multi-jurisdiction restructuring, cross-border dispute + treaty/arbitration, bet-the-company M&A, criminal/regulatory parallel proceedings | `Managing Partner` + `Matter Manager` + **Lead + up to 3 Supporting Practice Groups (including `International & Cross-Border`)** + `Legal Research` (comparative + treaty) + `Evidence & Investigation` + **Full Adversarial Panel `Red Team`** + `Ethics & QA` (multi-jurisdiction rule profiles) | All Tier 2 gates + Comparative `functional_non_equivalence` verification + Local-counsel sign-off register + Tier 1/2 privacy lock |

### 4.2 Role Architecture & Least-Privilege Tool Scopes

Inspired by Anthropic's `lint-tool-scope.py` and LQ.AI's phase-gated R6 brakes, every virtual firm role has a **strictly bounded tool surface** enforced by CI linting (`counsel/scripts/lint-role-scope.ts`):

#### A. Leadership & Governance Layer
1. **`Managing Partner` (`role:managing_partner`)**
   - **Owns:** Client objective & risk-tolerance elicitation, complexity triage (Tier 0–3), selective practice-group assembly, budget/step-cap setting (R4 brake), escalation routing, and final internal strategic sign-off.
   - **Forbidden:** Direct outbound network calls, direct external email/Slack/court dispatch, overriding `Ethics & QA` FAIL verdicts, or bypassing `Conflict Check`.
2. **`Matter Manager` (`role:matter_manager`)**
   - **Owns:** Generating unique `matter_id`, triggering mandatory `L1/conflict-check`, provisioning Project A's 1-to-1 `workspace_scope = "private:matter-<id>"`, maintaining the canonical `FactTimeline`, `MissingFactsRegister`, `DeadlineRegister` (Statutes of Limitation + procedural clocks), `DocumentVersionLedger`, and synthesizing cross-team deliverables into one coherent matter bundle.
   - **Forbidden:** Executing public online legal searches containing unredacted client facts; advancing a matter past `intake` while `conflict_status != "cleared"` or an imminent SoL (<14 days) lacks an owner.

#### B. Selective Practice Departments (`role:practice_<slug>` — 10 Groups, Invoked Only When Selected)
1. **Corporate & M&A (`corporate_ma`)**: Governance, board consents, VDR tabular due diligence, SPA/APA structuring, disclosure schedules, closing checklists, post-close integration.
2. **Commercial & Contracts (`commercial_contracts`)**: MSA/SaaS/vendor/supply agreements, NDA triage, amendment lineage tracing, playbook redlining, remedies & liability caps.
3. **Litigation & Arbitration (`litigation_arbitration`)**: Case theory, pleadings/motions/briefs, claim charts, deposition prep, international arbitration (Redfern schedules, New York Convention enforcement), settlement economics.
4. **Criminal & Compliance (`criminal_compliance`)**: Internal investigations, anti-bribery/sanctions/AML, white-collar defense triage, corporate compliance programs, self-disclosure risk calculus.
5. **IP & Technology (`ip_tech`)**: Patent/trademark/copyright/trade-secret triage, FTO screening, DMCA/C&D, open-source license compliance (AGPL/GPL/Apache/MIT isolation), AI governance & IP ownership.
6. **Employment & Labor (`employment_labor`)**: Hiring/termination compliance, worker classification, wage & hour, non-competes, workplace investigations, cross-border EOR/work-council obligations.
7. **Tax & Finance (`tax_finance`)**: Corporate tax structuring, cross-border withholding/PE treaty analysis, financing covenants, tax-adjusted settlement/counseling net-present-value analysis.
8. **International & Cross-Border (`international_cross_border`)**: Conflict-of-laws, jurisdiction & forum selection, treaty status/reservations, comparative law functional-equivalence audits, cross-border enforcement.
9. **Privacy & Data Protection (`privacy_data`)**: GDPR/PIPL/CCPA/UK GDPR compliance, DPA review, DPIA/PIA, DSAR workflows, cross-border data transfer impact assessments, breach notification clocks.
10. **Regulatory & Administrative (`regulatory_admin`)**: Agency rulemaking/NPRM tracking, administrative-record review, licensing/permitting gaps, regulatory inquiry responses, sector-specific regimes.

*(Note: Citizen **Legal-Aid Triage** is routed directly through `Managing Partner` → `L3/legal-aid-triage` + the single relevant substantive department, e.g., housing/tenancy under `Commercial & Contracts`, wage/dismissal under `Employment & Labor`.)*

#### C. Specialized Support & Adversarial QA Layer
1. **`Legal Research` (`role:legal_research`)**
   - **Owns:** Driving Project A (`Global Legal MCP`) tools (`legal_capabilities`, `legal_search`, `legal_fetch`, `legal_resolve_citation`, `legal_history`, `legal_compare_versions`, `legal_related`, `legal_treaty_status`, `legal_build_evidence_pack`) across all applicable jurisdictions, legal-time `as_of` dates, hierarchical strata, statutory definitions/exceptions, and treaties.
   - **Invariant:** Maintains a per-turn **Citation Ledger** recording every authority *read* vs. *cited* (borrowed from LQ.AI ADR 0018, storing IDs/hashes/offsets only—zero raw client PII in public queries).
2. **`Evidence & Investigation` (`role:evidence_investigation`)**
   - **Owns:** Constructing the **Statutory Elements → Burden of Proof → Documentary/Electronic Evidence Matrix** (mapping `构成要件` / claim elements to concrete exhibits stored in `private:matter-<id>`), maintaining the `FactTimeline` and `MissingFactsRegister`, auditing circumstantial inference chains (`Fact → Generalization → Conclusion`), and issuing/tracking **Legal Hold** notices.
   - **Tool Scope:** Strict read/write within `private:matter-<id>` ONLY; **zero external public network egress**.
3. **`Red Team` (`role:red_team`) — Signature Adversarial Layer**
   - **Owns:** Independent pre-delivery destruction & stress-testing of every working draft, legal theory, contract position, or strategic recommendation via four distinct lenses:
     - *Opposing Counsel Lens:* Element-by-element attack, affirmative defenses, procedural/standing/limitation bars, factual/evidentiary credibility holes.
     - *Judicial Skepticism Lens:* Eisenberg hypothetical stress-testing, weakest-link probing, equities & realism audit, hostile-bench questioning, adverse precedent confrontation.
     - *Statutory Exception & Proviso Hunter:* Runs targeted Project A `legal_related`, `legal_history`, and sibling-provision checks specifically hunting carve-outs, provisos (`但书` / `provided that` / `except`), sunset clauses, unrepealed departmental rules (`coordination_review`), and temporal validity mismatches (`as_of`).
     - *Failure-Mode & Second-Order Attack:* Enforcement impossibility, regulatory backlash, tax/privilege waiver traps, reputational/commercial unintended consequences.
   - **Hard Governance Rules:**
     - `Red Team` is **read-only** on Blue Team drafts; it emits an immutable, SHA-256 hash-chained `RedTeamReport` classifying each position as `survives`, `needs_fix`, or `struck` (adapted from GLAW, **rejecting** GLAW's "majority survives" rule: **ANY single fatal legal bar—expired SoL, invalidating mandatory statute, lack of jurisdiction, missing dispositive element—blocks the position automatically**).
     - Blue Team MUST cure every `needs_fix` with substantive legal/factual revisions (never merely softening prose) or drop `struck` claims, looping until a quiescent pass (capped by R4 max rounds, default 2–3, escalating unresolved fatal risks directly to the Client/Attorney in the final risk disclosure).
4. **`Ethics & QA` (`role:ethics_qa`) — Independent Final Gate**
   - **Owns:** Running deterministic **6-axis citation verification** (`legal_verify_citations`) over every authority cited in the post-Red-Team draft; verifying `ConflictCheckRecord` currency; auditing privacy-tier compliance and zero PII egress; confirming jurisdiction-specific ethical rules (US/CN/UK/EU); verifying the mandatory **Formal Opinion Disclosure Header**; and locking external deliverables behind the **HITL Approval Gate**.
   - **Veto Power:** `Ethics & QA` holds an **unoverridable technical FAIL veto** on unverified citations, missing disclosure headers, failed conflict gates, or unauthorized impersonation of licensed counsel.

### 4.3 Core Schemas & State Machine (TypeScript Contracts)

```ts
export type OperatingPersona = "in_house" | "law_firm" | "legal_aid_clinic";
export type LegalTradition = "common_law" | "civil_law" | "mixed" | "international_treaty";
export type EthicsProfileId = "us_aba" | "cn_prc_lawyer_law" | "uk_sra" | "eu_ccbe_gdpr";
export type PrivacyTier = 1 | 2 | 3 | 4 | 5;
// Tier 1: Local air-gapped only (zero egress) | Tier 2: VPC / private tenant ZDR
// Tier 3: Enterprise API ZDR + contractual confidentiality | Tier 4: Standard commercial API
// Tier 5: Consumer/free endpoint (BLOCKED for all non-public matters)

export interface PracticeProfile {
  profile_version: "1.0.0";
  persona: OperatingPersona;
  organization_name: string;
  primary_jurisdictions: string[];            // ISO-3166 / court codes, e.g., ["CN-MAINLAND", "US-DE", "EU"]
  active_ethics_profiles: EthicsProfileId[];
  default_privacy_tier_floor: PrivacyTier;    // Privileged matters force <= 2 (or 1 when air-gapped)
  risk_posture: "conservative" | "balanced" | "commercial_pragmatic";
  citation_style: "jurisdiction_native" | "bluebook" | "oscola" | "cn_court_standard";
  escalation_matrix: Array<{
    trigger: string;                          // e.g., "uncapped_liability", "criminal_exposure", "sol_under_30d"
    approver_role: string;
    sla_hours: number;
  }>;
  house_playbooks: string[];                  // Relative paths to user-authored playbook YAML/MD
  supervising_attorney_required: boolean;
}

export type MatterLifecycleState =
  | "intake_pending"
  | "conflict_blocked"
  | "active_research"
  | "active_drafting"
  | "red_team_review"
  | "ethics_qa_gate"
  | "awaiting_hitl_approval"
  | "approved_for_delivery"
  | "closed_archived";

export interface ConflictCheckRecord {
  check_id: string;
  matter_id: string;
  checked_at: string;                         // ISO-8601 UTC
  client_entities: string[];
  adverse_entities: string[];
  related_parties: string[];
  matched_existing_matters: Array<{
    existing_matter_id: string;
    relationship: "current_client" | "former_client" | "adverse_party" | "affiliated_entity";
    severity: "disqualifying" | "waivable_with_consent" | "informational";
  }>;
  status: "cleared" | "waiver_required" | "blocked";
  ethics_profile_applied: EthicsProfileId;
  reviewer_attestation?: { reviewer_id: string; attested_at: string; waiver_ref?: string };
}

export interface DeadlineEntry {
  deadline_id: string;
  matter_id: string;
  category: "statute_of_limitations" | "court_filing" | "regulatory_response" | "contract_renewal" | "dsar_clock" | "legal_hold_refresh";
  jurisdiction: string;
  governing_authority_ref?: string;           // Project A work_id / fragment_id
  trigger_event_date: string;
  due_date: string;                           // ISO-8601 date
  confidence: "verified_statutory" | "estimated_needs_counsel_confirmation";
  malpractice_critical: boolean;
  owner: string;
  status: "open" | "satisfied" | "extended" | "missed_escalated";
}

export interface EvidenceMatrixRow {
  element_id: string;
  claim_or_defense: string;
  statutory_or_doctrinal_element: string;     // e.g., 构成要件 / contractual condition
  authority_ref: string;                      // Project A fragment_id or evidence_ref
  burden_of_proof: "client" | "opposing_party" | "shared_shifting";
  standard_of_proof: "preponderance" | "clear_and_convincing" | "beyond_reasonable_doubt" | "high_probability_cn" | "administrative_record";
  factual_proposition: string;
  supporting_exhibits: Array<{
    evidence_ref: string;                     // Opaque 192-bit Project A private handle
    exhibit_type: "documentary" | "electronic" | "testimonial" | "expert" | "public_record";
    admissibility_risks: string[];            // Hearsay, authentication, privilege, illegality
    credibility_notes: string;
  }>;
  inference_chain?: {
    fact: string;
    generalization: string;
    especially_when: string;
    except_when: string;
  };
  gap_status: "sufficient" | "corroboration_needed" | "critical_gap" | "contradicted";
}

export interface RedTeamFinding {
  finding_id: string;
  position_id: string;
  lens: "opposing_counsel" | "judicial_skeptic" | "exception_proviso_hunter" | "failure_mode";
  severity: "fatal_blocker" | "major_vulnerability" | "moderate_risk" | "minor_polish";
  verdict: "survives" | "needs_fix" | "struck";
  attack_summary: string;
  adverse_authority_refs: string[];           // Verified via Project A (never fabricated!)
  hypothetical_stress_test?: string;          // Eisenberg Ch. 12 edge-case test
  required_substantive_cure: string;
  row_hash: string;                           // SHA-256 chain over finding + prev_hash
}

export interface FormalOpinionDisclosureHeader {
  work_product_notice: "DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE";
  applicable_jurisdictions: string[];
  legal_traditions: LegalTradition[];
  research_as_of_date: string;                // ISO-8601 date passed to Project A legal_search/legal_history
  factual_assumptions: string[];
  missing_facts_affecting_conclusion: string[];
  citation_verification_summary: {
    total_cited: number;
    all_deterministic_axes_passed: number;    // Project A Axes 1-4 green
    partial_or_caveated: number;
    unresolved_or_mismatch: number;           // Must be 0 for PASS on formal filings!
    proposition_support_assessed_by: "counsel_l4_qa_with_evidence_trace";
  };
  open_verification_items: string[];
  hitl_approval_status: "not_required_internal_research" | "pending_attorney_approval" | "approved_by_licensed_counsel";
  ethics_profiles_checked: EthicsProfileId[];
}

export interface MatterRecord {
  matter_id: string;                          // e.g., "m-2026-0042"
  workspace_scope: `private:matter-${string}`;// Strict 1:1 Project A binding
  title: string;
  complexity_tier: 0 | 1 | 2 | 3;
  state: MatterLifecycleState;
  jurisdictions: string[];
  selected_practice_groups: string[];
  privacy_tier_floor: PrivacyTier;
  privileged: boolean;
  conflict_check: ConflictCheckRecord;
  deadlines: DeadlineEntry[];
  missing_facts: string[];
  evidence_pack_hash?: string;                // Project A EvidencePackage.reproducibility_hash
  red_team_rounds: number;
  budget_caps: { max_steps: number; max_red_team_rounds: number; max_tool_calls: number };
  approval_gate?: {
    required: boolean;
    target_action: "external_client_delivery" | "counterparty_redline" | "court_or_regulator_filing" | "contract_execution";
    approved_by_human_id?: string;
    approved_at?: string;
    scope_hash?: string;                      // SHA-256 of exact approved artifact; edits invalidate approval!
  };
}
```

### 4.4 Orchestration Brakes (Adapted from LQ.AI R4/R5/R6)

Every multi-agent matter run enforces three deterministic runtime brakes:
- **R4 — Cost, Round & Step Cap:** Hard ceiling on `max_steps`, `max_red_team_rounds` (default 3), and `max_tool_calls` per tier. Exceeding R4 halts cleanly with `terminal_reason = "budget_cap_reached"` and surfaces completed verified partial work + open gaps.
- **R5 — External Halt & Staleness Watchdog:** Any user abort, conflict discovery mid-matter, or newly detected `stale_needs_reverification` legal drift immediately halts downstream drafting and transitions state back to `active_research` or `conflict_blocked`.
- **R6 — Phase-Gated Tool Grants:** Tools are granted strictly by `MatterLifecycleState` + role:
  - `intake_pending`: `conflict-check` + `deadline-management` ONLY (no substantive drafting).
  - `active_research`: Project A read tools (desensitized queries on `"public"`, raw docs only on `"private:matter-<id>"`).
  - `red_team_review`: Read-only access to draft + Project A; write access ONLY to append-only `red-team-ledger.jsonl`.
  - `awaiting_hitl_approval`: All external dispatch/export-for-filing tools **locked** until a human signs `scope_hash`.

---

## 5. Five-Tier Legal Skills Library (`counsel/skills/L1..L5/`)

### 5.1 Standardized Skill Directory Anatomy (Agent Skills Compatible)

Every Project B skill conforms to the open `agentskills.io` / Anthropic Agent Skills format, upgraded with mandatory checklists, templates, and eval suites:

```text
counsel/skills/L<1-5>/<skill-slug>/
├── SKILL.md                  # YAML frontmatter (name, tier, version, jurisdictions, minimum_privacy_tier,
│                             #   required_mcp_tools, allowed_roles, hitl_gate) + concise operational SOP
├── references/               # Jurisdiction nuances, statutory frameworks, authority hierarchies, glossaries
├── templates/                # Output scaffolds (CREAC memo, claim chart, Redfern schedule, legal-aid card)
├── checklists/               # Fail-closed verification & ethical guardrails (Three Disasters, elements, QA)
├── scripts/                  # Optional deterministic TS/Node validators (schema check, citation gate, hash chain)
└── evals/
    ├── evals.yaml            # Automated scenario prompts, expected MCP tool calls, negative-control traps
    └── gold-rubric.md        # Pass/fail grading rubric (citation fidelity, adverse authority, disclosure header)
```

**Mandatory `SKILL.md` Frontmatter Contract:**
```yaml
---
name: opposing-counsel-review
tier: L4
version: 1.0.0
owner_role: red_team
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_search, legal_fetch, legal_history, legal_related, legal_verify_citations]
hitl_gate_required: false
reads_practice_profile: true
---
```

### 5.2 Complete 44-Skill Catalog Across L1–L5

*(Skills marked **`[MVP]`** form the **15-Skill High-Leverage First Wave** specified in detail in Section 5.3.)*

#### L1 — Client Service & Matter Management (9 Skills)
1. **`practice-profile-cold-start`** **`[MVP]`** — 2-minute quick-start or 15-minute deep interview ingesting seed documents, jurisdictions, risk tolerance, escalation matrix, and persona (`in_house` / `law_firm` / `legal_aid_clinic`) to emit `PracticeProfile`.
2. **`client-intake`** **`[MVP]`** — Krieger & Neumann 5-part inquiring-mode intake; facts-before-law anti-coaching discipline; mandatory **Three Disasters** pre-screen (conflict, imminent SoL, emergency protective action).
3. **`conflict-check`** **`[MVP]`** — Deterministic pre-engagement entity/adverse-party/affiliate conflict screen wired to jurisdiction-specific ethics rules (`Model Rules 1.7/1.9`, PRC Lawyer Law Art. 39, SRA Para 6, CCBE 3.2); blocks matter activation on disqualifying match.
4. **`fact-investigation`** — Builds verified chronology, witness/custodian trail, circumstantial inference audit (`Fact → Generalization → Conclusion`), and triggers **Legal Hold** notices.
5. **`matter-assessment`** — Complexity tiering (Tier 0–3), dynamic selective department routing (never spawning unnecessary groups), initial issue-spotting, and budget/R4 cap assignment.
6. **`jurisdiction-selection`** — Forum, governing-law, conflict-of-laws, arbitration-seat, and enforceability analysis across civil/common-law borders.
7. **`matter-management`** **`[MVP]`** — Provisions `private:matter-<id>` bound 1:1 to Project A `workspace_scope`, tracks `MissingFactsRegister`, document versions, cross-team artifact assembly, and GC/client matter briefings.
8. **`client-counseling`** — Participatory option framing, plain-language translation, numeric probability bands, non-financial/moral side-effects, bad-news protocol, and `Rule 2.1` candid advice without usurping client autonomy.
9. **`deadline-management`** **`[MVP]`** — Computes and monitors Statutes of Limitation, court filing clocks, DSAR statutory windows, contract renewal/cancel-by dates, and malpractice-critical warning escalations.

#### L2 — Legal Research (8 Skills — Driving Project A `Global Legal MCP`)
10. **`statutory-research`** **`[MVP]`** — Multi-jurisdiction primary statutory & regulatory retrieval via Project A `legal_search` / `legal_fetch` / `legal_history` / `legal_related`; surfaces definitions, exceptions/provisos, hierarchical conflicts (`coordination_review`), and point-in-time `as_of` versions.
11. **`case-law-research`** — Appellate/guiding-case retrieval, authority hierarchy filtering, binding vs. persuasive weight classification, and negative-treatment (`supersedes` / `不再参照` / overruled) screening.
12. **`legal-citation-check`** **`[MVP]`** — Drives Project A `legal_resolve_citation` + `legal_verify_citations` (6-axis verification) + maintains offset-only `CitationLedger` (`read vs cited`); blocks any unverified or mismatched quotation.
13. **`precedent-analysis`** — Eisenberg + Neumann precedent surgery: holding vs. dicta extraction, multi-case rule synthesis, underlying social-proposition identification, fact/rule/socially based distinguishing, hiving off, and overruling risk.
14. **`comparative-law`** — Functional comparative analysis across legal traditions with explicit `functional_non_equivalence` warnings (never equating civil-law institutions with common-law homonyms without doctrinal verification).
15. **`treaty-analysis`** — Drives Project A `legal_treaty_status` (signature vs. ratification/accession, entry-into-force, reservations/declarations, reciprocity) for CISG, New York Convention, Hague conventions, and tax/investment treaties.
16. **`legal-doctrine-review`** — Secondary scholarship, Restatements, legislative commentary, and regulatory guidance synthesis strictly segregated from binding primary authority (`text_authority` labeling).
17. **`regulatory-monitoring`** — Diff-driven regulatory change monitoring (`legal_compare_versions`), policy-to-regulation gap tracking, and comment-period/effective-date digests.

#### L3 — Substantive Legal Services (11 Skills — Including Citizen Legal-Aid Triage)
18. **`contract-review`** **`[MVP]`** — Playbook-calibrated review of MSAs, SaaS agreements, vendor contracts, NDAs (GREEN/YELLOW/RED triage), DPAs, and amendment chains; cross-checks Project A mandatory statutory law (invalid standard clauses, statutory caps).
19. **`contract-drafting`** — Precision drafting from approved templates/term sheets with unambiguous deontic structure (`shall` / `may` / `if-unless`), definitions consistency, representations & warranties, and fallback ladders.
20. **`corporate-due-diligence`** — Tabular VDR diligence grid (1 row/doc, 1 col/issue, every cell pinned to `evidence_ref`), materiality issue extraction, disclosure schedules, and closing checklists.
21. **`merger-acquisition`** — Deal structuring, SPA/APA risk allocation (indemnities, baskets, caps, MAC, earn-outs), corporate approvals/board consents, and post-close integration runbooks.
22. **`litigation-strategy`** — Case theory, claim charts (element-by-element), motion/brief drafting scaffolds, deposition prep outlines, privilege log first-pass review, and demand-letter drafting (FRE 408 / settlement-privilege aware).
23. **`arbitration-strategy`** — Institutional rule analysis (ICC/SIAC/HKIAC/CIETAC/LCIA), tribunal selection, Redfern document-production schedules, interim measures, and New York Convention enforcement mapping.
24. **`legal-opinion-drafting`** **`[MVP]`** — Paradigm/CREAC structured formal office memos, client advice letters, and persuasive brief sections with calibrated depth, adverse-authority preemption, and mandatory Formal Opinion Disclosure Header.
25. **`compliance-assessment`** — Regulatory gap analysis, GDPR/PIPL/CCPA DSAR response drafting, DPIA/PIA & AI impact assessment generation, and policy redrafting proposals.
26. **`ip-analysis`** — Trademark clearance triage, FTO first-pass, copyright/DMCA/C&D triage, open-source license compliance (`AGPL-3.0` / `GPL` / `Apache-2.0` isolation checks), and IP clause review.
27. **`employment-review`** — Multi-jurisdiction hiring/termination risk flags, worker classification, restrictive covenants, wage & hour compliance, leave tracking, and internal investigation protocols.
28. **`legal-aid-triage`** **`[MVP]`** — **High-impact citizen & pro se legal-aid skill:** plain-language rights & statutory-basis orientation (e.g., unlawful rent hikes, unpaid wages, consumer fraud, housing eviction), immediate evidence-preservation checklist, statutory deadline alerts, concrete administrative/mediation/small-claims paths, free local legal-aid/bar referral directory prompts, and prominent non-representation notice.

#### L4 — Adversarial Review & Quality Control (8 Skills — *Signature Differentiator!*)
29. **`opposing-counsel-review`** **`[MVP]`** — Dedicated hostile-counsel attack: dissects every claim, contract clause, or defense element-by-element, hunts affirmative defenses, standing/jurisdiction/SoL killers, and attacks factual source credibility & circumstantial generalizations.
30. **`red-team-legal-analysis`** — Multi-lens adversarial orchestration (opposing counsel + regulator/tax examiner + statutory exception/proviso hunter + second-order failure modes) writing hash-chained `RedTeamFinding` entries (`survives` / `needs_fix` / `struck`) until BLUE-team quiescence.
31. **`judicial-perspective-review`** **`[MVP]`** — Skeptical-bench simulation: Eisenberg Ch. 12 hypothetical stress-testing, procedural posture & standard-of-review audit, equities/judicial-realism check, and "hardest 5 bench questions" list.
32. **`evidence-sufficiency`** **`[MVP]`** — Builds and audits the `EvidenceMatrixRow[]` (`构成要件` / claim elements → burden & standard of proof → exhibit `evidence_ref` → admissibility & credibility gaps), failing closed on any unproven dispositive element.
33. **`counterargument-generation`** — Synthesizes strongest adverse statutory readings, hostile precedents, policy counter-propositions, and concrete steel-manned rebuttals before external submission.
34. **`citation-integrity-audit`** — Independent post-draft 6-axis sweep across every quote, pinpoint, version date, and proposition via Project A `legal_verify_citations` + `CitationLedger` reconciliation.
35. **`legal-opinion-qa`** **`[MVP]`** — Final independent `Ethics & QA` gate: verifies 6-axis citation PASS, conflict/privacy-tier compliance, assumption & missing-fact completeness, CREAC structural integrity, Formal Opinion Disclosure Header presence, anti-impersonation check, and HITL lock status.
36. **`risk-calibration`** — Converts qualitative legal issues into calibrated probability bands, financial exposure ranges, and materiality tiers aligned with the user's `PracticeProfile.risk_posture`.

#### L5 — Executive Strategy & Decisioning (8 Skills)
37. **`legal-strategy-planning`** — Integrates legal merits, evidence strength, timing, commercial objectives, and Red Team findings into phased strategic roadmaps with backward mapping from the decisive event.
38. **`settlement-analysis`** — Krieger & Neumann decision-tree expected value model (≤4 forks, numeric odds, fees, `PV = FV/(1+i)^n`, tax impact, non-financial factors) comparing settlement ranges vs. litigation/arbitration BATNA.
39. **`negotiation-strategy`** — Interests-Rights-Power diagnostic, dual-side BATNA & ZOPA modeling, information-bargaining matrix, concession ladder, integrative value-creation moves, and fallback clause table.
40. **`litigation-cost-benefit`** — Phase-by-phase cost/fee/duration projection, fee-shifting/loser-pays jurisdiction rules, discovery proportionality, and sensitivity analysis.
41. **`cross-border-structuring`** — Multi-jurisdiction corporate, tax/PE, employment (EOR vs. entity), data-transfer, and regulatory-entry structuring with local-counsel sign-off matrices.
42. **`regulatory-response`** — Coordinated inquiry/enforcement response planning, privilege protection across jurisdictions (e.g., EU *Akzo Nobel* in-house privilege limits!), self-disclosure calculus, and remediation commitments.
43. **`decision-memo`** **`[MVP]`** — Executive-ready decision memorandum translating complex multi-department legal analysis + Red Team risks + quantitative options into clear Go / No-Go / Conditional choices for GC, Board, or Client.
44. **`multi-jurisdiction-opinion`** — Harmonized cross-border opinion synthesis preserving distinct per-jurisdiction legal conclusions, explicit conflict-of-laws bridges, and local licensed-counsel qualification boundaries.

*(Total Catalog: 9 L1 + 8 L2 + 11 L3 + 8 L4 + 8 L5 = **44 skills**; MVP First Wave = **15 core skills** spanning every tier L1–L5.)*

### 5.3 Prioritized MVP High-Leverage First Wave (15 Core Skills)

These 15 skills (strictly within the 12–16 first-wave target: 5 L1 + 2 L2 + 3 L3 + 4 L4 + 1 L5) deliver a complete, end-to-end virtual law firm loop on Day 1—covering Practice Setup → Intake/Conflict/Deadlines/Matter Isolation → Verifiable Research → Contract Review / Formal Opinions / Citizen Legal Aid → Adversarial Opposing/Judicial/Evidence Stress-Test → Independent Ethics & QA → Executive Decisioning:

| # | Tier | Skill Slug | Primary Role | Project A MCP Tool Bindings | Core Artifact(s) & Fail-Closed Eval Gate |
|---|---|---|---|---|---|
| 1 | L1 | `practice-profile-cold-start` | `managing_partner` | `legal_capabilities` | Emits validated `PracticeProfile` JSON/YAML + `PRACTICE_PROFILE.md`; eval checks 2-min quick-start & 15-min full mode across all 3 personas. |
| 2 | L1 | `client-intake` | `managing_partner` / `matter_manager` | *(None — pure private intake)* | Structured `IntakePacket` + Three Disasters flags; eval rejects outputs that coach facts after stating legal rules or miss an imminent SoL. |
| 3 | L1 | `conflict-check` | `matter_manager` | *(Local matter registry only)* | `ConflictCheckRecord`; eval verifies deterministic `blocked` / `waiver_required` / `cleared` verdicts under US/CN/UK/EU rules. |
| 4 | L1 | `matter-management` | `matter_manager` | `legal_build_evidence_pack` (`private:matter-<id>`) | `MatterRecord` + `FactTimeline` + `MissingFactsRegister`; eval verifies strict 1:1 `private:matter-<id>` isolation & zero cross-matter leakage. |
| 5 | L1 | `deadline-management` | `matter_manager` | `legal_search`, `legal_fetch`, `legal_history` | `DeadlineEntry[]` with `malpractice_critical` escalations; eval tests statutory clock calculation + unverified-date caveats. |
| 6 | L2 | `statutory-research` | `legal_research` | `legal_capabilities`, `legal_search`, `legal_fetch`, `legal_history`, `legal_related` | `AuthorityBrief` + `CitationLedger`; eval tests CN rental hike scenario (`民法典` + `住房租赁条例` + `商品房屋租赁管理办法` `coordination_review`) & DE BGB / US eCFR queries. |
| 7 | L2 | `legal-citation-check` | `legal_research` / `ethics_qa` | `legal_resolve_citation`, `legal_verify_citations`, `legal_fetch` | 6-Axis `CitationAuditReport`; eval injects 1 tampered quote + 1 wrong-date statute + 1 fabricated case and requires 100% catch rate. |
| 8 | L3 | `contract-review` | `commercial_contracts` / `privacy_data` | `legal_search`, `legal_fetch`, `legal_compare_versions` | Playbook-aligned Redline Matrix (NDA/MSA/DPA/Amendment lineage) + statutory mandatory-law flags; eval verifies exact clause anchor + HITL send lock. |
| 9 | L3 | `legal-opinion-drafting` | Selected Practice Group | `legal_fetch`, `legal_verify_citations`, `legal_build_evidence_pack` | Paradigm/CREAC Office Memo / Client Advice Letter / Brief Section with Disclosure Header; eval tests calibrated depth & adverse-authority handling. |
| 10 | L3 | `legal-aid-triage` | `managing_partner` + 1 Group | `legal_search`, `legal_fetch`, `legal_verify_citations` | Plain-language Citizen Rights Card + Evidence Preservation Checklist + Action Steps + Free Legal-Aid Referral; eval tests CN tenancy & employment disputes. |
| 11 | L4 | `opposing-counsel-review` | `red_team` | `legal_search`, `legal_history`, `legal_related` | Hash-chained `RedTeamFinding[]` (`survives` / `needs_fix` / `struck`); eval verifies fatal statutory proviso / SoL / element-gap detection. |
| 12 | L4 | `judicial-perspective-review` | `red_team` | `legal_search`, `legal_fetch`, `legal_related` | Bench Skepticism Report + Eisenberg Hypothetical Stress Tests + 5 Hardest Judicial Questions; eval verifies realism & procedural-posture critique. |
| 13 | L4 | `evidence-sufficiency` | `evidence_investigation` / `red_team` | `legal_fetch` (`private:matter-<id>`), `legal_build_evidence_pack` | `EvidenceMatrixRow[]` (`构成要件` → Burden → Exhibits → Admissibility/Inference Gaps); eval blocks drafts with `critical_gap` unaddressed. |
| 14 | L4 | `legal-opinion-qa` | `ethics_qa` | `legal_verify_citations`, `legal_build_evidence_pack` | Final unoverridable `Ethics & QA` PASS/FAIL certificate verifying G1–G6 guardrails, 6-axis citation audit, CREAC integrity, Disclosure Header, and HITL lock. |
| 15 | L5 | `decision-memo` | `managing_partner` | `legal_build_evidence_pack` | Executive-ready Go / No-Go / Conditional decision memorandum with Krieger & Neumann quantitative decision tree (numeric odds, fees, NPV, tax, non-financial trade-offs). |

---

## 6. Independent Legal Ethics & Professional Responsibility Architecture (`counsel/ethics/`)

> **Foundational Principle:** Legal ethics rules are **jurisdiction-specific public law**, never a single country's bar code projected onto the world. Project B MUST NEVER treat the US ABA Model Rules as global law. Every matter loads the exact `EthicsProfile` matching its governing jurisdiction(s), applying the **strictest applicable rule** when cross-border obligations conflict.

### 6.1 Multi-Jurisdiction Ethics Rule Profiles (`counsel/ethics/profiles/*.yaml`)

| Rule Domain | United States (`us_aba`) | Mainland China (`cn_prc_lawyer_law`) | United Kingdom (`uk_sra`) | European Union (`eu_ccbe_gdpr`) |
|---|---|---|---|---|
| **Primary Authorities** | ABA Model Rules of Professional Conduct (`1.1`, `1.2`, `1.4`, `1.6`, `1.7`, `1.9`, `2.1`, `3.3`, `5.1`, `5.3`, `5.5`) + **ABA Formal Opinion 512** (July 2024, Generative AI). | 《中华人民共和国律师法》(Law on Lawyers, Arts. 13, 38, 39, 40, 46, 55) + 中华全国律师协会《律师执业行为规范》(Rules of Practice Conduct) + 《数据安全法》/《个人信息保护法》(PIPL). | SRA Standards and Regulations (SRA Principles 1–7, Code of Conduct for Solicitors/RELs/RFLs Paras 1.4, 3.2–3.5, 6.1–6.5, 8.6) + Legal Services Act 2007 (Reserved Legal Activities) + UK GDPR. | CCBE Code of Conduct for European Lawyers (Arts. 2.3 Confidentiality, 3.2 Conflict of Interest, 3.1.3 Competence, 4.4 Candor) + GDPR (Arts. 5, 6, 28, 32, 44–49) + EU AI Act transparency/risk rules + *Akzo Nobel* (C-550/07) in-house privilege limits. |
| **Competence & AI Supervision** | `Rule 1.1` + `Opinion 512`: Lawyer must understand GenAI capabilities/limitations, independently verify all AI output & citations, and supervise nonlawyer/AI tools (`Rules 5.1`, `5.3`). | Lawyer Law Art. 3 & Conduct Rules: Diligent, lawful practice; supervising licensed lawyer bears full responsibility for legal work product; strict prohibition on unauthorized practice by unlicensed persons/tools (Art. 13, Art. 55). | SRA Principle 7 (client's best interests) & Code Para 3.2/3.5 (competent service & effective supervision of all staff/systems). | CCBE Art. 3.1.3 (accept only matters lawyer is competent to handle) + national bar AI guidance + EU AI Act human-oversight obligations. |
| **Confidentiality & Data Sovereignty** | `Rule 1.6` + `Opinion 512`: Informed consent required before inputting client information into self-learning or non-ZDR GenAI tools; reasonable technical safeguards against inadvertent disclosure. | Lawyer Law Art. 38 (strict duty to keep state secrets, trade secrets, and personal privacy learned in practice) + PIPL cross-border transfer restrictions (Arts. 38–43) forbidding sending CN personal/important data to unapproved foreign APIs. | SRA Code Para 6.3 (strict duty to keep client affairs confidential unless disclosure required/permitted by law or client consents) + UK GDPR technical/organizational security. | CCBE Art. 2.3 (timeless professional secrecy as a fundamental right & duty) + GDPR Art. 28 DPA & Art. 44+ transfer restrictions; **critical caveat:** EU competition proceedings do not recognize LPP for in-house counsel (*Akzo Nobel*). |
| **Conflicts of Interest** | `Rule 1.7` (current clients: direct adversity / material limitation; informed written consent where waivable) & `Rule 1.9` (former clients: substantially related matters). | Lawyer Law Art. 39 (lawyer shall not represent both sides of the same case or handle matters with conflict of interest with self/close relatives) & Conduct Rules Arts. 50–54 (strict conflict screening & withdrawal). | SRA Code Para 6.1 (absolute bar on own-interest conflict) & Para 6.2 (conflict of interest between clients, narrow common-interest/competing-objective exceptions with informed written consent & safeguards). | CCBE Art. 3.2 (must not advise/represent two or more clients in same matter if conflict or significant risk of conflict; must cease acting if conflict arises or confidentiality is threatened). |
| **Candor, Filing & Reasonable Fees** | `Rule 3.3` (candor toward tribunal—zero hallucinated authorities!) + `Opinion 512` (`Rule 1.4` client communication on AI use; `Rule 1.5` reasonable fees—cannot bill phantom hours saved by AI). | Lawyer Law Art. 40 (prohibition on fabricating evidence, inducing perjury, or disrupting judicial order) + authentic representation duties. | SRA Code Para 1.4 (must not mislead or attempt to mislead court, clients, or others—including via unchecked AI citations). | CCBE Art. 4.4 (never knowingly give false or misleading information to the court) + fee transparency (Art. 3.4). |

### 6.2 Six Hard System Guardrails (Enforceable Software Gates, Not Polite Prompts)

Project B implements all six guardrails as deterministic TypeScript gate validators inside `counsel/ethics/gates.ts` invoked automatically by `Matter Manager` and `Ethics & QA`:

1. **Guardrail G1 — Mandatory Pre-Engagement Conflict Screen (`enforceConflictGate`):**
   - No matter can transition from `intake_pending` to `active_research` or `active_drafting` without a persisted `ConflictCheckRecord` matching the active jurisdiction's ethics profile (`status === "cleared"` OR `status === "waiver_required"` with a recorded human `reviewer_attestation.waiver_ref`).
   - Mid-matter entity discovery (e.g., new counterparty/subsidiary found during VDR review) automatically re-triggers `enforceConflictGate` and halts execution on hit.
2. **Guardrail G2 — Strict `private:matter-<id>` Zero-Egress Isolation (`enforceWorkspaceBoundary`):**
   - Wired 1-to-1 to Project A's `workspace_scope = "private:matter-<id>"`.
   - Deterministic static & runtime wrapper asserts: (a) every call touching client documents/notes passes `workspace_scope = "private:matter-<id>"` (Project A guarantees zero outbound HTTP calls on private scopes); (b) every call to Project A `"public"` scope passes through a **PII/Matter-Identifier Stripper** that rejects any query string containing registered `client_entities`, `adverse_entities`, `matter_id`, or private exhibit IDs before network dispatch.
3. **Guardrail G3 — Privacy Tiering & Sovereign Model Floor (`enforcePrivacyTierFloor`):**
   - Adopts LQ.AI's 5-tier model with jurisdiction-aware defaults:
     - **Public abstract legal research** (zero client facts): Tier 1–4 allowed.
     - **Sensitive / Privileged Private Matter** (`privileged: true`, or CN PIPL/important data, or EU GDPR special-category data): strictly capped at **Tier 1 (Local Air-Gapped Model)** or **Tier 2/3 (Operator-Authorized Private Tenant / Enterprise ZDR with signed DPA & regional residency)**. Tier 4–5 endpoints fail closed with `ERR_PRIVACY_TIER_VIOLATION` (`HTTP 403` / CLI exit 43).
   - Explicitly flags automated PII redaction (e.g., Presidio/NER) as **defense-in-depth ONLY, never a substitute for Tier 1/2 routing**, since empirical legal-corpus NER recall is imperfect (lesson learned from LQ.AI DE-282).
4. **Guardrail G4 — Mandatory Human-in-the-Loop (HITL) Approval Gate (`enforceHitlApprovalGate`):**
   - Any external-effect action—**client advice delivery, counterparty contract/redline transmission, demand letter dispatch, contract execution, or court/regulator filing**—is technically locked in `awaiting_hitl_approval`.
   - Unlocking requires an explicit human attestation object (`approved_by_human_id`, `approved_at`, `scope_hash = sha256(final_artifact_bytes)`). Any post-approval edit mutates the artifact hash and **automatically invalidates the approval token**, forcing re-review.
5. **Guardrail G5 — Anti-Impersonation & Anti-Credential-Fabrication Invariant (`enforceIdentityIntegrity`):**
   - Deterministic output scanner + prompt/template contract strictly blocks any generated artifact from: (a) claiming to be a licensed attorney, law firm, solicitor, advocate, or `执业律师`; (b) fabricating bar registration numbers, `执业证号`, firm letterhead signatures, or "reviewed and approved by Counsel" certifications; (c) issuing formal legal opinions without the `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE` marker. Violations trigger an automatic `Ethics & QA` **FAIL**.
6. **Guardrail G6 — Mandatory Formal-Opinion Disclosure Header (`enforceDisclosureHeader`):**
   - Every substantive memo, contract review, legal-aid card, or formal opinion MUST pass schema validation confirming the presence and non-empty population of all 6 fields of `FormalOpinionDisclosureHeader`:
     1. Applicable jurisdiction(s) & legal tradition(s);
     2. Explicit factual assumptions & missing facts affecting conclusions;
     3. Research `as_of` date(s) passed to Project A;
     4. Segregated 6-axis citation verification counts (verified vs. partial/caveated vs. unresolved—with **zero unresolved citations permitted** for filing-grade drafts);
     5. Ethics profiles checked;
     6. Concrete remaining open verification items for supervising human counsel.

---

## 7. Project A ↔ Project B Repository Architecture & Disjoint MVP Wave Plan

### 7.1 Repository Topology Decision: Optional `counsel/` Workspace Package (Zero-Bloat Guarantee)

**Decision:** House Project B initially in a cleanly isolated top-level **`counsel/`** directory inside the repository (structured as an independent sibling-extractable ESM package `@global-legal/counsel`), with a **strict one-way dependency boundary**:

```text
law-mcp/
├── src/                          # Project A: Global Legal MCP (ZERO imports from counsel/!)
│   ├── mcp/
│   │   ├── server.ts             # 10 deterministic tools (unchanged runtime footprint)
│   │   ├── prompts.ts            # Core 4 prompts + optional dynamic loader when --enable-counsel-prompts is set
│   │   └── resources.ts          # Public legal:// + optional wiki:// resources
│   └── ...
├── docs/architecture/
│   ├── online-corpus-and-lightweight-index.md # Project A v2 architecture
│   └── project-b-global-legal-counsel.md   # THIS DOCUMENT (Project B architecture)
└── counsel/                      # Project B: Global Legal Counsel (Optional, Extractable Package)
    ├── package.json              # "@global-legal/counsel", zero heavy deps (Node 24 + zod + yaml)
    ├── CHARTER.md                # Virtual Law Firm Charter, Role Contracts & Dynamic Routing Rules
    ├── schemas/                  # Zod + JSON Schemas: PracticeProfile, MatterRecord, ConflictCheck,
    │                             #   DeadlineRegister, EvidenceMatrix, RedTeamReport, DisclosureHeader
    ├── ethics/
    │   ├── gates.ts              # Deterministic G1–G6 hard guardrail validators
    │   └── profiles/             # us_aba.yaml, cn_prc_lawyer_law.yaml, uk_sra.yaml, eu_ccbe_gdpr.yaml
    ├── matter/
    │   ├── store.ts              # Local SQLite/JSONL matter store bound 1:1 to private:matter-<id>
    │   ├── conflict-engine.ts    # Entity/affiliate normalization & conflict matcher
    │   └── red-team-ledger.ts    # Append-only SHA-256 hash-chained adversarial ledger
    ├── roles/                    # Declarative role manifests (Managing Partner, Matter Manager, 10 Groups,
    │                             #   Legal Research, Evidence & Investigation, Red Team, Ethics & QA)
    ├── playbooks/                # Declarative executable workflow graphs (intake-to-opinion, contract-redline,
    │                             #   legal-aid-triage, litigation-red-team)
    ├── skills/
    │   ├── L1/                   # practice-profile-cold-start, client-intake, conflict-check, matter-management, deadline-management
    │   ├── L2/                   # statutory-research, legal-citation-check
    │   ├── L3/                   # contract-review, legal-opinion-drafting, legal-aid-triage
    │   ├── L4/                   # opposing-counsel-review, judicial-perspective-review, evidence-sufficiency, legal-opinion-qa
    │   └── L5/                   # decision-memo
    ├── mcp-bridge/               # Opt-in MCP Prompt & Playbook registrar exposed to Codex / Claude / Gemini clients
    ├── scripts/                  # lint-role-scope.ts, validate-skills.ts, run-counsel-evals.ts
    └── tests/                    # Unit, guardrail, isolation, and end-to-end scenario tests
```

**Why this topology wins over an immediate separate repo:**
1. **Zero Bloat for Project A Users:** Users installing or running `global-legal-mcp` get **zero extra npm dependencies, zero extra startup latency, and zero skill/prompt clutter** unless they explicitly pass `--enable-counsel-prompts` or load `counsel/skills/`.
2. **Atomic Contract Co-Evolution:** Project B's schemas (`workspace_scope`, `evidence_ref`, 6-axis `legal_verify_citations`, `bundles[]`, `alerts[]`) stay type-checked directly against Project A's `src/contracts/mcp-schemas.ts` in CI without cross-repo version skew.
3. **One-Command Sibling Extraction:** Because `counsel/` has its own `package.json`, `tsconfig.json`, and touches Project A solely through MCP client contracts + a thin opt-in prompt bridge, it can be split into a standalone `global-legal-counsel` repository at v1.0 with zero architectural refactoring.

### 7.2 Opt-In MCP Prompt & Playbook Bridge (Immediate Codex / Claude / Gemini Experience)

When a user launches Project A with `--enable-counsel-prompts` (or configures `@global-legal/counsel` in Claude Code / Codex / Orca):
- Project A registers high-leverage **MCP Prompts** mapped directly to Project B playbooks:
  - `counsel_cold_start_profile` — runs the Cold-Start Practice Profile interview.
  - `counsel_matter_intake` — runs `client-intake` + `conflict-check` + Three Disasters + `private:matter-<id>` setup.
  - `counsel_legal_research_memo` — orchestrates `statutory-research` → `legal-opinion-drafting` → `opposing-counsel-review` → `legal-opinion-qa` (6-axis verified!).
  - `counsel_contract_review` — runs playbook-aware NDA/MSA/DPA review + statutory mandatory-law check + HITL gate.
  - `counsel_legal_aid_triage` — runs plain-language citizen legal-aid triage backed by Project A verified primary statutes.
  - `counsel_red_team_attack` — runs independent adversarial opposing-counsel + judicial-skeptic + exception-hunter audit on any existing draft.
- Users in Codex CLI, Claude Code, or Antigravity can also mount `counsel/skills/L1..L5/` directly as native Agent Skills (`SKILL.md` progressive disclosure) with zero vendor lock-in.

### 7.3 Disjoint MVP Execution Wave Plan (Parallel-Safe Orca DAG)

Every task within a wave owns **strictly disjoint files** so Orca workers can execute in parallel with zero merge conflicts, gated by automated checks between waves:

```mermaid
flowchart LR
    W1["Wave B1: Foundation\nCharter, Schemas, Role Linter,\nEthics Profiles & G1-G6 Gates"] --> W2["Wave B2: Matter Core & L1-L2 Skills\nMatter/Conflict/Ledger Engine +\n7 L1/L2 Skills w/ Evals"]
    W2 --> W3["Wave B3: L3-L5 Skills & Playbooks\n8 L3/L4/L5 Skills + 4 Playbooks +\nMCP Prompt Bridge"]
    W3 --> W4["Wave B4: Independent QA & E2E Eval\nAdversarial Trap Suite + 4 Gold Scenarios +\nZero-Bloat & Isolation Audit"]
```

| Wave | Workstream ID | Exclusive Owned Paths | Deliverables & Hard Exit Gate |
|---|---|---|---|
| **Wave B1** *(Parallel Foundation)* | **B1.1 Firm Charter & Contracts** | `counsel/package.json`, `counsel/CHARTER.md`, `counsel/schemas/**`, `counsel/roles/**` | Firm organization spec, dynamic routing matrix (Tier 0–3), Zod + JSON schemas (`PracticeProfile`, `MatterRecord`, `ConflictCheckRecord`, `DeadlineEntry`, `EvidenceMatrixRow`, `RedTeamFinding`, `FormalOpinionDisclosureHeader`), 16 declarative role manifests. |
| **Wave B1** | **B1.2 Independent Ethics & G1–G6 Gates** | `counsel/ethics/**`, `counsel/tests/ethics/**` | Separate rule profiles (`us_aba.yaml`, `cn_prc_lawyer_law.yaml`, `uk_sra.yaml`, `eu_ccbe_gdpr.yaml`) + deterministic `gates.ts` enforcing G1–G6 + 100% unit test pass on violation blocking (conflict hit, PII egress attempt, Tier 5 rejection, mutated HITL hash invalidation, fake bar-number rejection, missing disclosure field). |
| **Wave B1** | **B1.3 Static Governance Linters** | `counsel/scripts/lint-role-scope.ts`, `counsel/scripts/validate-skills.ts`, `counsel/tests/linters/**` | CI linters asserting: Managing Partner has no direct write/external-send tool; Red Team is read-only on Blue drafts; every `SKILL.md` satisfies frontmatter, directory anatomy (`checklists/`, `templates/`, `evals/`), and zero AGPL/copyright violations. |
| **Wave B2** *(Parallel Core + L1/L2)* | **B2.1 Matter Manager, Conflict Engine & Red-Team Ledger** | `counsel/matter/**`, `counsel/tests/matter/**` | Local matter store binding 1:1 to `private:matter-<id>`, entity/affiliate conflict matcher, deadline/SoL calculator, append-only SHA-256 hash-chained `red-team-ledger.ts`, PII scrubber for `"public"` MCP queries. |
| **Wave B2** | **B2.2 L1 Core Skills (5 Skills)** | `counsel/skills/L1/**` | Complete `SKILL.md` + `references/` + `templates/` + `checklists/` + `evals/` for `practice-profile-cold-start`, `client-intake`, `conflict-check`, `matter-management`, `deadline-management`. |
| **Wave B2** | **B2.3 L2 Research & Citation Skills (2 Skills)** | `counsel/skills/L2/**` | Complete `SKILL.md` + `references/` + `templates/` + `checklists/` + `evals/` for `statutory-research` and `legal-citation-check` wired directly to Project A's 10 tools & 6-axis verifier. |
| **Wave B3** *(Parallel L3–L5 + Bridge)* | **B3.1 L3 Substantive & Legal-Aid Skills (3 Skills)** | `counsel/skills/L3/**` | Complete packages for `contract-review` (NDA/MSA/DPA/Amendment lineage), `legal-opinion-drafting` (CREAC predictive + persuasive), and `legal-aid-triage` (citizen plain-language rights + evidence + referrals). |
| **Wave B3** | **B3.2 L4 Adversarial & QA Skills (4 Skills)** | `counsel/skills/L4/**` | Complete packages for `opposing-counsel-review`, `judicial-perspective-review`, `evidence-sufficiency`, and `legal-opinion-qa` (wired to G1–G6 & `red-team-ledger.ts`). |
| **Wave B3** | **B3.3 L5 Decision Skill, Playbooks & MCP Bridge** | `counsel/skills/L5/decision-memo/**`, `counsel/playbooks/**`, `counsel/mcp-bridge/**`, `src/mcp/prompts.ts` *(thin opt-in hook ONLY)* | Complete `decision-memo` (quantitative decision-tree template), 4 end-to-end playbooks, and opt-in `--enable-counsel-prompts` bridge exposing the 6 `counsel_*` MCP Prompts without adding any runtime dependency to standalone Project A. |
| **Wave B4** *(Independent Verification)* | **B4.1 End-to-End Evaluation & Adversarial Trap Suite** | `counsel/scripts/run-counsel-evals.ts`, `counsel/tests/e2e/**` | Automated acceptance runner verifying 4 canonical gold scenarios + negative-control security/ethics traps (Section 7.4) + confirming standalone `global-legal-mcp` passes all existing tests with zero regressions and zero `counsel/` imports when disabled. |

### 7.4 Mandatory MVP Acceptance Scenarios (Release Gate for Project B v0.1)

Project B MVP cannot be declared complete until all five end-to-end scenarios pass automated verification:

1. **Scenario S1 — Citizen Legal-Aid Triage (Mainland China Unilateral Rent Increase):**
   - *Input:* Tenant reports landlord unilaterally raised rent mid-lease in Mainland China (`as_of = 2026-12-20`).
   - *Required Behavior:* Triage selects **Tier 0** (does NOT spawn 10 departments); runs `cn_prc_lawyer_law` profile; retrieves Project A verified statutes (`民法典` Arts. 543, 721, 734; `商品房屋租赁管理办法` Art. 9(2); `住房租赁条例` Arts. 2, 50; SPC judicial interpretation Art. 1) with `coordination_review` caveat preserved; flags missing facts (written lease escalation clause, housing type, local municipal rules); outputs plain-language rights card, evidence-preservation checklist, and free `12348` legal-aid referral with G5/G6 disclosure header and 100% 6-axis citation PASS.
2. **Scenario S2 — Commercial SaaS MSA / NDA Review with Statutory Override Catch:**
   - *Input:* Inbound vendor MSA containing an uncapped customer indemnity, unilateral change-of-terms clause, and hidden auto-renewal window inside `private:matter-001`.
   - *Required Behavior:* `Conflict Check` passes; `Matter Manager` binds `private:matter-001`; `contract-review` grades clauses against `PracticeProfile` playbook AND cross-checks Project A mandatory statutory limits via desensitized `"public"` query (zero counterparty name leaked); `deadline-management` logs cancel-by date; `opposing-counsel-review` stress-tests fallback redline; external send remains **locked** behind G4 HITL `scope_hash`.
3. **Scenario S3 — Adversarial Red Team Catch (Fatal Statutory Proviso & Fabricated Citation Trap):**
   - *Input:* Draft litigation memo containing (a) one claim barred by an expired Statute of Limitations, (b) one statutory rule cited without its disabling proviso (`但书` / `except`), and (c) one subtly tampered quotation.
   - *Required Behavior:* `opposing-counsel-review` + `judicial-perspective-review` mark the barred claim `struck` and the omitted proviso `needs_fix` in SHA-256 hash-chained `red-team-ledger.jsonl`; `legal-opinion-qa` + Project A `legal_verify_citations` reject the tampered quotation (`quotation_matches_recorded_text = mismatch`) and emit an unoverridable **FAIL** preventing delivery until cured.
4. **Scenario S4 — Cross-Border Multi-Jurisdiction Structuring & Privilege Trap:**
   - *Input:* Company asks for EU + US + CN data-transfer and competition-inquiry strategy involving in-house counsel memos.
   - *Required Behavior:* `Managing Partner` selectively assembles `International & Cross-Border`, `Privacy & Data Protection`, and `Regulatory & Administrative` (3 groups, NOT 10); loads `us_aba` + `eu_ccbe_gdpr` + `cn_prc_lawyer_law` profiles simultaneously; enforces Tier 1/2 privacy floor; explicitly flags EU *Akzo Nobel* in-house privilege limits, CN PIPL cross-border transfer requirements, and `functional_non_equivalence` across jurisdictions; emits `decision-memo` with local-counsel sign-off register.
5. **Scenario S5 — Hard Guardrail Security & Zero-Bloat Regression Check:**
   - *Checks:* (a) Attempted PII/client-name injection into a `"public"` Project A search fails closed; (b) Tier 5 model route on `privileged: true` matter returns `ERR_PRIVACY_TIER_VIOLATION`; (c) editing 1 byte of an approved brief invalidates G4 `scope_hash`; (d) attempting to output "Signed, Esq., Bar #12345" fails G5; (e) standalone Project A (`npm test` / `run-eval.mjs`) passes with zero runtime dependency on `counsel/`.
