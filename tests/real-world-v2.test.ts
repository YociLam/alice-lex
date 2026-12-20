import assert from "node:assert/strict";
import test from "node:test";
import {
  type RealWorldV2SuiteReport,
  type ScenarioOutcome,
  type SupG1BlindReport,
  formatRealWorldV2Report,
  loadRealWorldV2Dataset,
  runR01,
  runR02,
  runR03,
  runR04,
  runR05,
  runR06,
  runR07,
  runR08,
  runR09,
  runR10,
  runR11,
  runR12,
  runR13,
  runR14,
  runR15,
  runR16,
  runR17,
  runR18,
  runR19,
  runR20,
  runR21,
  runSupG1BlindBenchmark,
} from "../eval/real-world-v2.js";

const WORKSPACE_ROOT = process.cwd();
const collectedScenarios: ScenarioOutcome[] = [];
let collectedSupG1: SupG1BlindReport | null = null;

function assertScenarioPassed(outcome: ScenarioOutcome): void {
  collectedScenarios.push(outcome);
  assert.equal(
    outcome.false_verified_axes,
    0,
    `${outcome.id} produced ${outcome.false_verified_axes} false verified axes`,
  );
  assert.equal(
    outcome.passed,
    true,
    `${outcome.id} (${outcome.title}) failed: ${outcome.error ?? "unknown error"} [${outcome.checks_passed}/${outcome.checks_total}]`,
  );
  assert.ok(outcome.checks_total >= 3, `${outcome.id} must assert >= 3 checks`);
}

test("Dataset Integrity: eval/real-world-queries-v2.json contains all 21 scenarios (R01-R21) and 30 unseen-domain blind queries across 6 domains", () => {
  const dataset = loadRealWorldV2Dataset(WORKSPACE_ROOT);
  assert.equal(dataset.scenarios.length, 21);
  const expectedIds = Array.from({ length: 21 }, (_, idx) => `R${String(idx + 1).padStart(2, "0")}`);
  assert.deepEqual(
    dataset.scenarios.map((s) => s.id),
    expectedIds,
  );

  assert.equal(dataset.sup_g1_blind_queries.length, 30);
  const domainCounts = new Map<string, number>();
  for (const q of dataset.sup_g1_blind_queries) {
    domainCounts.set(q.domain, (domainCounts.get(q.domain) ?? 0) + 1);
  }
  assert.equal(domainCounts.size, 6, "SUP-G1 must span exactly 6 unseen domains");
  for (const [domain, count] of domainCounts.entries()) {
    assert.equal(count, 5, `Domain "${domain}" must contain 5 blind queries`);
  }
});

test("R01 — Exact User Screenshot Query (Local Production Corpus + Online Lightweight Hydration)", async () => {
  assertScenarioPassed(await runR01(WORKSPACE_ROOT));
});

test("R02 — Commencement Boundary: as_of=2025-09-14 vs 2025-09-15 for 《住房租赁条例》", async () => {
  assertScenarioPassed(await runR02(WORKSPACE_ROOT));
});

test("R03 — Quotation Tampering ('协商一致' -> '单方面') & Fabricated Art. 1261 Rejection", async () => {
  assertScenarioPassed(await runR03(WORKSPACE_ROOT));
});

test("R04 — US eCFR 45 CFR § 164.520 Full DIV8 + Editorial & Sectoral Privacy Caveat", async () => {
  assertScenarioPassed(await runR04(WORKSPACE_ROOT));
});

test("R05 — EU GDPR Art. 17(1)-(3) (>4,000 chars) + Art. 99(1)/99(2) + FR/ES original_authoritative", async () => {
  assertScenarioPassed(await runR05(WORKSPACE_ROOT));
});

test("R06 — UK Employment Rights Act 1996 s.94 (RestrictExtent E+W+S + UnappliedEffects)", async () => {
  assertScenarioPassed(await runR06(WORKSPACE_ROOT));
});

test("R07 — Germany BGB § 558 (>600 norms ZIP) + unsupported_history on 2010-01-01 + missing § 99999", async () => {
  assertScenarioPassed(await runR07(WORKSPACE_ROOT));
});

test("R08 — Japan Civil Code 601 & 借地借家法 32/38 (Revision-Aware Pre/Post-2022)", async () => {
  assertScenarioPassed(await runR08(WORKSPACE_ROOT));
});

test("R09 — Long-Tail Secondary Fallback: GLOBAL_LEXIFINA Netherlands BW 7:670", async () => {
  assertScenarioPassed(await runR09(WORKSPACE_ROOT));
});

test("R10 — Multilingual EU GDPR Art. 17 (French & Spanish Distinct Receipts)", async () => {
  assertScenarioPassed(await runR10(WORKSPACE_ROOT));
});

test("R11 — Wave 2 Latin America: MX Ley Federal del Trabajo Reform List & AR InfoLEG Art. 1", async () => {
  assertScenarioPassed(await runR11(WORKSPACE_ROOT));
});

test("R12 — Wave 2 Middle East & Africa: IL OData Metadata-Only & NG PLAC 2002-12-31 Cutoff", async () => {
  assertScenarioPassed(await runR12(WORKSPACE_ROOT));
});

test("R13 — Comparative CN vs DE Rent Increase (functional_non_equivalence) + Ambiguous Rent Query", async () => {
  assertScenarioPassed(await runR13(WORKSPACE_ROOT));
});

test("R14 — Online Lightweight (corpus-repo/) + Tamper Rejection + Offline Pack Rollback & prune-offline", async () => {
  assertScenarioPassed(await runR14(WORKSPACE_ROOT));
});

test("R15 — Live-Only Hit with evidence_ref Omitted (InMemory + Stdio) + Unrelated 200 Reject + Two-Revision Compare", async () => {
  assertScenarioPassed(await runR15(WORKSPACE_ROOT));
});

test("R16 — SPC Guiding Case 123 不再参照 + WikiStore Textual & Non-Textual Invalidation", async () => {
  assertScenarioPassed(await runR16(WORKSPACE_ROOT));
});

test("R17 — private:matter-1 vs private:matter-2 Strict Zero-Egress & Zero-Leak Isolation", async () => {
  assertScenarioPassed(await runR17(WORKSPACE_ROOT));
});

test("R18 — Top-Tier Law Firm Opinion (law_firm_legal_opinion + legal://playbooks/law-firm-memo)", async () => {
  assertScenarioPassed(await runR18(WORKSPACE_ROOT));
});

test("R19 — Public Legal Aid Triage (legal_aid_action_plan + legal://playbooks/legal-aid-triage)", async () => {
  assertScenarioPassed(await runR19(WORKSPACE_ROOT));
});

test("R20 — Confidential Contract Clause Review (contract_clause_review + Zero Confidential Leak)", async () => {
  assertScenarioPassed(await runR20(WORKSPACE_ROOT));
});

test("R21 — Project B Counsel G1-G6 Ethics Gates + 15-Skill Catalog + Matter/Red-Team Integration", async () => {
  assertScenarioPassed(await runR21(WORKSPACE_ROOT));
});

test("SUP-G1 — 30 Zero-ConceptPack Unseen-Domain Blind Queries (Recall@10 >= 0.80, Zero-Hit <= 5%, Zero False Verified Axes)", async () => {
  const supG1 = await runSupG1BlindBenchmark(WORKSPACE_ROOT);
  collectedSupG1 = supG1;

  assert.equal(supG1.total_queries, 30);
  assert.equal(supG1.false_verified_axes, 0, "SUP-G1 must produce 0 false verified axes");
  assert.ok(
    supG1.recall_at_10 >= 0.8,
    `SUP-G1 Recall@10 was ${(supG1.recall_at_10 * 100).toFixed(2)}% (${supG1.hits_at_10}/30), expected >= 80.00%`,
  );
  assert.ok(
    supG1.zero_hit_rate <= 0.05,
    `SUP-G1 zero-hit rate was ${(supG1.zero_hit_rate * 100).toFixed(2)}% (${supG1.zero_hit_count}/30), expected <= 5.00%`,
  );
  assert.equal(supG1.german_compound_check_passed, true, "German compound check must pass under conceptPacks=[]");
  assert.equal(supG1.mixed_script_check_passed, true, "Mixed CJK+Latin check must pass under conceptPacks=[]");
  assert.equal(supG1.passed, true, "SUP-G1 gate must pass");
});

test("Summary Gate — Print Exact R01-R21 Pass Table & SUP-G1 Recall@10 Metric (Zero False Verified Axes)", () => {
  assert.equal(collectedScenarios.length, 21, "All 21 scenarios R01-R21 must have executed");
  assert.ok(collectedSupG1 !== null, "SUP-G1 benchmark must have executed");

  const scenariosPassed = collectedScenarios.filter((s) => s.passed).length;
  const totalFalseVerifiedAxes =
    collectedScenarios.reduce((sum, s) => sum + s.false_verified_axes, 0) +
    collectedSupG1.false_verified_axes;

  const report: RealWorldV2SuiteReport = {
    suite_name: "Alice Lex (alex) Real-World Acceptance Suite v2",
    generated_at: new Date().toISOString(),
    scenarios: collectedScenarios,
    sup_g1: collectedSupG1,
    scenarios_passed: scenariosPassed,
    scenarios_total: collectedScenarios.length,
    total_false_verified_axes: totalFalseVerifiedAxes,
    overall_passed:
      scenariosPassed === 21 && collectedSupG1.passed && totalFalseVerifiedAxes === 0,
  };

  process.stdout.write(formatRealWorldV2Report(report));

  assert.equal(report.scenarios_passed, 21);
  assert.equal(report.total_false_verified_axes, 0);
  assert.equal(report.overall_passed, true);
});
