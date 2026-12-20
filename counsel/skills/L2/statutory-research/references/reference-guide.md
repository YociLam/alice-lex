# Statutory Research Reference Guide

## 1. Normative Hierarchy Schedules by Legal System
*(Compare instruments strictly within the same jurisdiction and institutional branch — never let a generic numeric weight override domestic constitutional/legislation law.)*

| Rank | Mainland China (`cn-mainland`, Legislation Law) | United States (`us-federal`) | European Union (`eu-union`) | Germany (`de-federal`) | United Kingdom (`uk-national`) |
|---|---|---|---|---|---|
| **1** | Constitution (`宪法`) | U.S. Constitution | EU Treaties (TEU/TFEU/Charter) | Grundgesetz (Basic Law) | Acts of Parliament (UKPGA — parliamentary sovereignty) |
| **2** | National Laws / Codes (`法律`, NPC / NPCSC) | Federal Statutes (U.S.C.) & Ratified Treaties | EU Regulations (directly applicable) & Directives | Federal Codes & Statutes (`Bundesgesetze`, e.g., BGB) | Secondary Legislation (Statutory Instruments — UKSI) |
| **3** | Administrative Regulations (`行政法规`, State Council) | Federal Agency Regulations (C.F.R. / eCFR) | Delegated & Implementing Acts | Statutory Ordinances (`Rechtsverordnungen`) | Binding Appellate Precedent (UKSC / EWCA) |
| **4** | Departmental Rules (`部门规章`) & Local Regulations (`地方性法规`) | Binding Federal Appellate Precedent (SCOTUS / Circuit) | CJEU Judgments (authoritative EU law interpretation) | Federal Court Decisions (BVerfG binding; BGH persuasive/leading) | Persuasive Case Law & Agency Guidance |
| **5** | Judicial Interpretations (`司法解释`, SPC / SPP) & Guiding Cases (`指导性案例`) | Agency Guidance & Persuasive Precedent | Commission Guidance / EDPB Guidelines | Administrative Directives (`Verwaltungsvorschriften`) | Commentary & Scholarship |

## 2. `coordination_review` vs. Express Repeal Decision Matrix

| Observed Relationship Between Newer Higher Rule (A) and Older Lower Rule (B) | Correct Legal Classification | Prohibited Error |
|---|---|---|
| A contains an express clause stating "Rule B is hereby repealed / abolished" | `repeals` (verified express repeal as of A's effective date) | Ignoring transitional saving clauses in A |
| A directly contradicts B on the identical scope, actor, and conduct | `potential_conflict` (flag hierarchy rule + verify official validity/cleanup) | Silently dropping B without noting the conflict or transition period |
| A regulates the broader sector generally, does NOT mention repealing B, and B adds a compatible specific prohibition (e.g., PRC Order 812 vs. MOHURD Order 6 Art. 9(2)) | **`coordination_review`** (present both rules in distinct hierarchy strata + preserve verbatim qualifiers + require dated official status check) | **Fabricating an implied repeal** or claiming B is invalid without express authority |

## 3. Temporal `history_mode` Integrity Rules
- `in_force_timeline` / `point_in_time_uri`: Can verify a past `as_of` date IF AND ONLY IF `as_of` lies within `supported_history_range` and the version's `[effective_from, effective_to]` covers that date.
- `current_only`: **CANNOT** prove what the law said on a historical date; label explicitly as current observation only (`retrieved_at`).
- `as_enacted`: Proves enacted wording on enactment date ONLY; does not prove whether later amendments occurred.
- `partial_revisions` / `metadata_only` / `unknown`: Must carry an explicit historical-verification caveat and open verification item.
