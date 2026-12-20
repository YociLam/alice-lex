---
name: judicial-perspective-review
tier: L4
version: 1.0.0
owner_role: red_team
supported_traditions: [common_law, civil_law, mixed, international_treaty]
minimum_privacy_tier: 2
required_mcp_tools: [legal_search, legal_fetch, legal_related, legal_verify_citations]
cli_fallback_commands: ["global-legal search --query <desensitized_precedent_or_doctrine_terms> --jurisdictions <ids> --as-of <YYYY-MM-DD> --workspace-scope public --json", "global-legal fetch --work-id <work_id> --fragment-id <fragment_id> --json", "global-legal related --work-id <work_id> --json", "global-legal verify-citations --items-file <bench-citations.json> --workspace-scope public --json"]
hitl_gate_required: false
reads_practice_profile: true
description: "Run an independent skeptical-judge bench review applying Reasoning-from-Hypotheticals edge-case stress testing, Common Law vs. Civil Law binding-versus-persuasive authority auditing, doctrinal-vs-social-proposition checks, procedural posture scrutiny, and the 5 Hardest Bench Questions."
---

# L4 Judicial Perspective & Bench-Skepticism Review (Independent Red Team)

## 1. Operational Purpose
Evaluate any legal brief, memorandum, regulatory submission, or arbitral memorial from the chair of a **skeptical, overworked, institutionally minded judge or arbitral tribunal**. Opposing counsel wants to win for the adversary; a judge asks: *"If I adopt the rule you are asking me to announce today, will it break the next hundred cases, violate higher authority, exceed my procedural standard of review, or produce an unjust/unworkable institutional result?"*

## 2. Hard Governance Invariants
1. **Strict Read-Only Separation:** `Red Team` (`role:red_team`) NEVER mutates the Blue Team draft directly; outputs append-only SHA-256 hash-chained `RedTeamFinding[]` (`lens: "judicial_skeptic"`, `verdict: "survives" | "needs_fix" | "struck"`).
2. **Zero Client-Fact Leakage to Public Search (Guardrail G2):** Desensitize ALL queries to Project A `"public"` scope (`legal_search`, `legal_fetch`, `legal_related`, `legal_verify_citations`).
3. **Explicit Legal-Tradition Switching (NEVER Confuse Common Law & Civil Law!):** Select the governing adjudicative lens matching the forum's legal tradition before auditing authority weight:
   - **Common Law (`common_law`):** Enforce vertical and horizontal *stare decisis*; sharply separate binding *holding* (*ratio decidendi*) from non-binding *dicta* (*obiter dicta*); audit the 3 legitimate bases for distinguishing or hiving off an exception (*fact-based*, *rule-based*, *socially based*); restrict rule-based analogy strictly to genuine doctrinal gaps; evaluate overruling risk by weighing doctrinal/social incongruence against reliance stability.
   - **Civil Law (`civil_law`):** Anchor strictly in canonical statutory text, systematic code structure (`体系一致性`), legislative purpose, and supreme judicial interpretations / guiding cases (clearly distinguishing quasi-binding / referential force such as PRC SPC Judicial Interpretations & Guiding Cases or German BGH leading lines from Common-Law formal *stare decisis*); check negative treatment (`不再参照` / amended statutory text).
   - **Mixed / International Arbitration (`mixed` / `international_treaty`):** Audit governing-law hierarchy, treaty interpretation rules (VCLT Arts. 31–32 ordinary meaning, context, object & purpose), mandatory public-policy limits (`ordre public` / New York Convention Art. V(2)(b)), and explicit **`functional_non_equivalence`** warnings where counsel improperly transplants concepts across legal families.

## 3. Five-Part Skeptical Bench Protocol

### Part 1 — Procedural Posture, Jurisdiction & Standard-of-Review Audit
- Does the Blue Team draft ask the court to do something **procedurally forbidden** at this stage (e.g., asking a judge to weigh disputed witness credibility on a motion to dismiss / summary judgment, or seeking *de novo* factual re-evaluation under an abuse-of-discretion or manifest-error appellate standard)?
- Verify whether the requested remedy is within the tribunal's competence and whether jurisdictional/exhaustion prerequisites are proven.

### Part 2 — Authority Hierarchy & Binding vs. Persuasive Audit (MCP + CLI Fallback)
Verify every authority relied upon by Blue Team using Project A:
- **MCP Invocation (Desensitized Public Queries):**
  1. `legal_search` + `legal_fetch` — verify whether a cited case passage is actually a binding holding or mere non-binding *dicta*, and whether a cited foreign/lower-court opinion is merely persuasive.
  2. `legal_related` — check for intervening amendments, supreme judicial interpretations, `coordination_review` overlaps, or `superseded_no_longer_referenced` (`不再参照`) notices!
  3. `legal_verify_citations` — 6-axis verify every authority referenced in the bench report.
- **CLI Fallback (`--json`):**
  ```sh
  global-legal search --query "<abstract_doctrine_or_precedent_terms>" --jurisdictions "<id>" --as-of "<YYYY-MM-DD>" --workspace-scope public --json
  global-legal fetch --work-id "<work_id>" --fragment-id "<fragment_id>" --json
  global-legal related --work-id "<work_id>" --json
  global-legal verify-citations --items-file "<bench-citations.json>" --workspace-scope public --json
  ```
- Flag any **Authority Inflation** immediately (`needs_fix` or `struck`): treating dicta as binding holding, presenting persuasive sister-jurisdiction cases as controlling law, citing `scholarly_secondary` or `wiki://` commentary to override statutory text, or misapplying Common-Law *stare decisis* rhetoric in a Civil-Law code court.

### Part 3 — Reasoning-from-Hypotheticals Stress Testing (Mandatory!)
For every proposed rule interpretation, statutory construction, or carve-out advanced by Blue Team, construct **at least two concrete adversarial hypotheticals** pushing the proposed rule to its logical boundary:
1. **The Slippery-Slope / Floodgates Hypothetical:** "If this court adopts Counsel's interpretation here, what prevents a bad-faith actor in [concrete edge-case scenario] from exploiting the exact same rule to defeat the statute's core purpose?"
2. **The Absurdity / Limiting-Principle Hypothetical:** "Change ONE material fact (e.g., notice timing, consumer vs. sophisticated merchant, minor vs. material breach): does Counsel's proposed bright-line rule still produce a defensible result, and what principled limiting boundary separates this case from that extreme?"

If Blue Team's proposed rule cannot supply a principled, text-grounded **limiting principle** surviving both hypotheticals → emit `needs_fix` (or `struck` if the proposed rule collapses into statutory absurdity).

### Part 4 — Doctrinal Propositions vs. Social Propositions & Judicial Realism Audit
- Separate **Doctrinal Propositions** (statutory texts, formal rules, binding precedents) from underlying **Social Propositions** (community fairness/morality, economic/institutional policy, empirical workability, reliance interests).
- Audit **Equities & Realism ("The Smell Test"):** Does the client's position look technically clever yet substantively opportunistic or unfair? Where formal text and institutional equities collide, predict candidly how a skeptical judge will look for an equitable off-ramp (narrow construction, good-faith duty `诚实信用` / `Treu und Glauben`, waiver, damages limitation) and force Blue Team to address the fairness narrative proactively!
- Assess **Overruling / Reform Risk:** Flag where Blue Team relies on an aging precedent or rule whose underlying social/economic justification has eroded sharply against reliance stability.

### Part 5 — The "5 Hardest Bench Questions"
Produce exactly **5 sharp, unscripted oral-argument / judicial-inquiry questions** targeting the draft's weakest links — each paired with:
1. *Why the judge is asking this* (underlying doctrinal, institutional, or factual anxiety),
2. *Fatal trap answer to avoid* (concession or overreach that loses the bench), and
3. *Disciplined model pivot / required draft cure* (what Blue Team must build into the written text *before* filing so the judge never has to guess).

Emit the complete Bench Skepticism Report using `templates/output-template.md` and pass `checklists/checklist.md`.
