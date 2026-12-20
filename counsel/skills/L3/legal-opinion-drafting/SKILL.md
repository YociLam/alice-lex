---
name: legal-opinion-drafting
tier: L3
version: 1.0.0
owner_role: practice_group
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_fetch, legal_verify_citations, legal_build_evidence_pack]
cli_fallback_commands: ["global-legal fetch --work-id <work_id> --fragment-id <fragment_id> --as-of <YYYY-MM-DD> --json", "global-legal verify-citations --items-file <citations.json> --workspace-scope <scope> --json", "global-legal build-evidence-pack --topic <topic> --workspace-scope private:matter-<id> --as-of <YYYY-MM-DD> --json"]
hitl_gate_required: true
reads_practice_profile: true
description: "Draft structured legal memoranda, client advice letters, and persuasive brief sections using the CREAC paradigm with strict Predictive vs. Persuasive dual-style separation, calibrated proof depth, proactive counter-analysis, verified Project A evidence packs, and mandatory Formal Opinion Disclosure Headers."
---

# L3 Legal Opinion, Office Memorandum & Persuasive Brief Drafting

## 1. Operational Purpose
Produce publication-grade, authoritative legal writing that separates **objective predictive evaluation** (office legal memoranda, internal legal opinions, client advice letters) from **persuasive advocacy** (motions, trial/appellate brief sections, arbitral memorials), anchored end-to-end in Project A verified primary law, reproducible evidence packs, and structured CREAC analysis.

## 2. Dual-Style Architecture (Choose Explicitly — Never Blur Styles!)

| Dimension | Mode A — Predictive Writing (`office_memo` / `client_advice_letter`) | Mode B — Persuasive Advocacy (`persuasive_brief` / `arbitral_memorial`) |
|---|---|---|
| **Primary Audience & Goal** | Supervising partner, GC, or client seeking an **unbiased, candid forecast** of legal rights, risks, and probable outcomes. | Judge, panel, or arbitrator needing a **compelling, legally disciplined reason** to rule for the client within procedural bounds. |
| **Tone & Headings** | Neutral, balanced, analytical headings ("Whether the landlord's mid-lease rent increase breaches Art. 543"). | Affirmative, thesis-driven point headings ("Because the lease contains no adjustment clause, the unilateral rent demand is void under Art. 543"). |
| **Procedural Posture & Standard of Review** | Summarized as baseline context affecting prediction. | **Mandatory upfront framing** — every argument explicitly calibrated to the exact motion posture (dismissal, summary judgment, appeal, interim relief) and standard of review (*de novo*, abuse of discretion, substantial evidence, statutory review). |
| **Adverse Authority & Weaknesses** | Candidly weighed to calibrate outcome probabilities and surface fatal blockers. | **Mandatory proactive preemption & candor** (ABA Rule 3.3 / SRA Para 1.4 / CCBE Art. 4.4 / PRC Lawyer Law Art. 40): confront controlling adverse authority directly, distinguish on facts/rules/policy, and neutralize opposing arguments before the opponent raises them. |

## 3. Core Analytical Engine: The CREAC Paradigm
For EVERY distinct legal issue or sub-issue, structure the Discussion strictly in **CREAC** order (for multi-element rules, apply an Umbrella CREAC for the overall claim followed by nested sub-CREACs for each disputed element):
1. **C — Conclusion:** State the direct, unambiguous legal answer up front (with calibrated confidence/risk posture in predictive mode, or requested ruling in persuasive mode).
2. **R — Governing Rule:** State the synthesized governing legal rule cleanly as `(Trigger Elements) → (Legal Consequence) − (Exceptions / Provisos / Defenses)`, citing only Project A verified primary authorities (`text_authority = "authoritative_text"` preferred).
3. **E — Rule Proof (Explanation):** Prove *why* the rule means what you say using verified statutory text, hierarchical context, legislative purpose, and synthesized precedent (distinguishing binding holdings from dicta in Common Law, or statutory text + supreme judicial interpretations/guiding cases in Civil Law). **NEVER cite unverified `wiki://` pages or fabricated cases.**
4. **A — Rule Application & Counter-Analysis Preemption:**
   - Apply each element systematically to **determinative case facts** pinned to private `evidence_ref` exhibits (never merely recite facts disconnected from rule elements).
   - State the strongest opposing argument fairly (steel-manning, never straw-manning!) and address it rigorously with facts, statutory provisos, and policy/social propositions.
   - Surface every missing dispositive fact directly from `MissingFactsRegister`.
5. **C — Restated Conclusion:** Close with a crisp synthesis tying the element back to the umbrella legal issue.

### Calibrated Analytical Depth Rule
Assign depth explicitly to every issue and **FORBID `cryptic` leaps** (conclusions asserted without rule proof or factual linkage):
- **`conclusory`:** Allowed ONLY for undisputed, stipulated, or threshold elements (1–2 sentences + verified cite).
- **`substantiating`:** Standard depth for moderately clear elements (compact CREAC + key verified statute/case).
- **`comprehensive`:** Mandatory for every disputed, dispositive, or novel issue (full multi-authority Rule Proof, explicit analogizing/distinguishing, statutory proviso check, and steel-manned counter-analysis).

## 4. Mandatory Project A Verification & Evidence-Pack Workflow (MCP + CLI Fallback)
1. **Verify Verbatim Passages (`legal_fetch`):** Re-fetch every quoted passage before drafting to guarantee exact wording and check adjacent provisos.
2. **Run Pre-QA 6-Axis Verification (`legal_verify_citations`):** Verify 100% of draft citations across all 6 axes (never collapsing into one boolean; zero `unresolved` or `mismatch` items tolerated!).
3. **Assemble Reproducible Evidence Pack (`legal_build_evidence_pack`):**
   - **MCP Invocation:**
     ```json
     {
       "query_or_topic": "<opinion_topic_slug>",
       "fragment_ids": ["<all_cited_fragment_ids>"],
       "jurisdictions": ["<jurisdiction_ids>"],
       "as_of": "<YYYY-MM-DD>",
       "workspace_scope": "private:matter-<id>",
       "max_passages": 50
     }
     ```
   - **CLI Fallback (`--json`):**
     ```sh
     global-legal fetch --work-id "<work_id>" --fragment-id "<fragment_id>" --as-of "<YYYY-MM-DD>" --json
     global-legal verify-citations --items-file "<draft-citations.json>" --workspace-scope "private:matter-<id>" --json
     global-legal build-evidence-pack --topic "<opinion_topic_slug>" --workspace-scope "private:matter-<id>" --as-of "<YYYY-MM-DD>" --json
     ```
   - Embed the returned `reproducibility_hash`, `coverage_gaps`, and 6-axis citation counts verbatim inside the **G6 Formal Opinion Disclosure Header**.

## 5. Mandatory Ethics, Anti-Impersonation & Pipeline Handoff (G4, G5, G6)
- **G5 Anti-Impersonation:** NEVER sign as a licensed attorney (`Esq.`, `Solicitor`, `执业律师`), NEVER fabricate a bar registration number or `执业证号`, and NEVER claim human attorney review has already occurred before HITL sign-off.
- **Mandatory Post-Draft Pipeline:** Every substantive draft MUST route sequentially to:
  1. `L4/opposing-counsel-review` + `L4/judicial-perspective-review` (independent Red Team attack),
  2. `L4/evidence-sufficiency` (if factual/evidentiary claims are disputed),
  3. `L4/legal-opinion-qa` (independent Ethics & QA final veto gate + G4 HITL `scope_hash` lock).

Draft strictly using `templates/output-template.md` and pass `checklists/checklist.md`.
