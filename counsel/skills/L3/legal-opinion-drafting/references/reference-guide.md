# Legal Opinion & Brief Drafting Reference Guide

## 1. Predictive vs. Persuasive Drafting Structural Checkpoints

| Section | Predictive Office Memorandum | Persuasive Motion / Appellate Brief |
|---|---|---|
| **Header & Disclosure** | Mandatory G6 `FormalOpinionDisclosureHeader` + G5 Work-Product Notice | Mandatory G6 `FormalOpinionDisclosureHeader` (internal review cover sheet prior to attorney court formatting) + G5 Notice |
| **Question / Issue Statement** | Objective Under-Does-When framing incorporating governing law and legally significant facts | Persuasive, subtly framed issue statement highlighting favorable determinative facts without distortion |
| **Short Answer / Summary of Argument** | Candid conclusion + calibrated probability/risk rationale + dispositive missing facts | Crisp thesis roadmap previewing every point heading and requested relief |
| **Statement of Facts** | Neutral chronological statement separating verified `evidence_ref` facts from disputed/missing facts | Ethically faithful, theme-organized narrative anchored to record cites (never omitting material unfavorable record facts!) |
| **Discussion / Argument** | CREAC with balanced weight on adverse authority & risks | CREAC with argumentative point headings, explicit procedural posture & standard of review, and proactive adverse-authority preemption |

## 2. Adapting CREAC Across Legal Traditions
- **Common Law (`us-*`, `uk-*`):** Rule Proof synthesizes controlling statutory text plus vertical/horizontal *stare decisis* holdings (distinguishing binding *ratio decidendi* from non-binding *obiter dicta*); Rule Application systematically analogizes favorable precedents and distinguishes adverse ones on facts, rules, or underlying social propositions.
- **Civil Law (`cn-mainland`, `de-federal`, `fr-national`, `jp-national`):** Rule Proof anchors primarily in canonical statutory code text, systematic code placement (`体系解释`), legislative purpose, and supreme judicial interpretations / guiding cases (clearly marked as quasi-binding or persuasive rather than Common-Law *stare decisis*); Rule Application maps each statutory element (`构成要件` / *Tatbestandsmerkmale*) cleanly to proven case facts and checks exceptions/provisos (`但书`).
- **Cross-Border / Treaty Matters:** Present separate jurisdiction-stratified CREAC blocks linked by an explicit conflict-of-laws bridge and `functional_non_equivalence` warnings.

## 3. Probative Topic Sentences & Quotation Hygiene
- Every analytical paragraph begins with a **probative topic sentence** stating a legal conclusion or analytical step — NEVER a dry case-name dump ("In *Smith v. Jones*, the court held...").
- Quote primary text ONLY when the exact statutory or contractual wording is operative; verify every single quoted word via `legal_verify_citations` Axis 2 (`quotation_matches_recorded_text = verified`).
