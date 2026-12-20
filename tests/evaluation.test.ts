import assert from "node:assert/strict";
import test from "node:test";
import { createAllAdapters } from "../src/adapters/index.js";
import {
  HONESTLY_BLOCKED_SOURCES,
  LIVE_SMOKE_SUITE_LABEL,
  MINIMUM_BUCKET_COUNTS,
  PERMITTED_LIVE_SOURCES,
  SECONDARY_REFERENCE_SOURCES,
  loadGoldDataset,
  renderBaselineResultsMarkdown,
  runDeterministicEvaluation,
  runLiveSourceSmokeSuite,
} from "../eval/index.js";

test("eval/gold-queries-v1.json has >= 135 valid entries spanning all 5 required buckets, 8 languages, and >= 14 jurisdictions", () => {
  const dataset = loadGoldDataset();
  assert.ok(
    dataset.queries.length >= 135,
    `Expected >= 135 gold queries, found ${dataset.queries.length}`,
  );

  const byBucket: Record<string, number> = {};
  const byLanguage: Record<string, number> = {};
  const jurisdictions = new Set<string>();
  for (const q of dataset.queries) {
    byBucket[q.category] = (byBucket[q.category] ?? 0) + 1;
    byLanguage[q.language] = (byLanguage[q.language] ?? 0) + 1;
    jurisdictions.add(q.jurisdiction);
    assert.equal(q.reviewed_on, "2026-12-20");
    assert.ok(q.reviewer_basis.length > 5);
    assert.ok(q.expected_behavior.description.length > 10);
  }

  for (const [bucket, minCount] of Object.entries(MINIMUM_BUCKET_COUNTS)) {
    assert.ok(
      (byBucket[bucket] ?? 0) >= minCount,
      `Bucket ${bucket} count ${byBucket[bucket] ?? 0} < required minimum ${minCount}`,
    );
  }

  for (const lang of ["zh", "en", "ja", "de", "fr", "pt", "es", "ko"]) {
    assert.ok(
      (byLanguage[lang] ?? 0) >= 3,
      `Expected >= 3 queries for language "${lang}", found ${byLanguage[lang] ?? 0}`,
    );
  }

  assert.ok(
    jurisdictions.size >= 14,
    `Expected >= 14 jurisdictions in gold dataset, found ${jurisdictions.size}`,
  );
});

test("runDeterministicEvaluation() achieves high retrieval Recall@5/MRR, 0 false verified adversarial outcomes, and passes 9/9 release-blocking checks", async () => {
  const report = await runDeterministicEvaluation({
    latencyIterations: 10,
  });

  // Overall query pass rate
  assert.equal(
    report.query_pass_summary.failed,
    0,
    `Unexpected gold query failures: ${report.query_pass_summary.failed_ids.join(", ")}`,
  );
  assert.equal(report.query_pass_summary.passed, report.query_pass_summary.total);

  // Retrieval metrics (strictly separated from verification)
  const ret = report.retrieval_metrics;
  assert.ok(ret.overall.query_count >= 34, "Expected >= 34 retrieval queries");
  assert.ok(
    ret.overall.recall_at_5 >= 0.9,
    `Expected Recall@5 >= 0.90, got ${ret.overall.recall_at_5}`,
  );
  assert.ok(
    ret.overall.recall_at_10 >= 0.95,
    `Expected Recall@10 >= 0.95, got ${ret.overall.recall_at_10}`,
  );
  assert.ok(
    ret.overall.mrr >= 0.85,
    `Expected MRR >= 0.85, got ${ret.overall.mrr}`,
  );

  // Language & jurisdiction breakdowns present across all 8 languages and 14 jurisdictions
  for (const lang of ["zh", "en", "ja", "de", "fr", "pt", "es", "ko"]) {
    const bucket = ret.by_language[lang];
    assert.ok(bucket && bucket.query_count > 0, `Missing language retrieval bucket: ${lang}`);
    assert.ok(bucket.recall_at_5 >= 0.75, `Low Recall@5 for ${lang}: ${bucket.recall_at_5}`);
  }
  assert.ok(
    Object.keys(ret.by_jurisdiction).length >= 14,
    `Expected retrieval breakdown across >= 14 jurisdictions, got ${Object.keys(ret.by_jurisdiction).length}`,
  );

  // Verification metrics (strictly separated from retrieval)
  const ver = report.verification_metrics;
  assert.ok(ver.positive_items_tested >= 15);
  assert.equal(ver.positive_items_verified, ver.positive_items_tested);
  assert.equal(ver.positive_quote_norm_v1_recheck_passed, ver.positive_items_verified);
  assert.ok(ver.corrupted_quotation_items_tested >= 6);
  assert.equal(
    ver.corrupted_quotation_mismatch_detected,
    ver.corrupted_quotation_items_tested,
  );
  assert.equal(
    ver.adversarial_false_verified_count,
    0,
    "Adversarial traps MUST receive ZERO false verified statuses",
  );
  assert.equal(ver.axis5_not_assessed_compliance_rate, 1);
  assert.equal(ver.axis6_not_determined_compliance_rate, 1);

  // All 9 Release-Blocking Checks from Section 12
  assert.equal(report.release_blocking_checks.length, 9);
  for (const check of report.release_blocking_checks) {
    assert.equal(
      check.passed,
      true,
      `Release-blocking check #${check.check_number} (${check.id}) failed: ${check.detail}`,
    );
  }
  assert.equal(report.all_release_checks_passed, true);

  // Latency benchmarks: finite valid p50 / p95 for all 4 operational buckets
  const expectedBuckets = [
    "local_lookup_legal_fetch",
    "local_search_dual_fts5",
    "citation_verification_6axis",
    "federated_search_30_adapters",
  ];
  assert.equal(report.latency_benchmarks.length, expectedBuckets.length);
  for (const bucketName of expectedBuckets) {
    const stat = report.latency_benchmarks.find((b) => b.bucket === bucketName);
    assert.ok(stat, `Missing latency bucket ${bucketName}`);
    assert.ok(Number.isFinite(stat.p50_ms) && stat.p50_ms >= 0);
    assert.ok(Number.isFinite(stat.p95_ms) && stat.p95_ms >= stat.p50_ms);
    assert.ok(Number.isFinite(stat.min_ms) && stat.min_ms <= stat.p50_ms);
    assert.ok(Number.isFinite(stat.max_ms) && stat.max_ms >= stat.p95_ms);
  }

  // Hardware & corpus profile recorded (41 sources, 48 Phase 0/W1 snapshots, 30 works, 77 versions, 137 fragments, 30 adapters)
  assert.ok(report.hardware_and_corpus.cpu_model.length > 0);
  assert.ok(report.hardware_and_corpus.node_version.startsWith("v"));
  assert.equal(report.hardware_and_corpus.corpus_counts.sources, 41);
  assert.equal(report.hardware_and_corpus.corpus_counts.acquisition_snapshots, 48);
  assert.equal(report.hardware_and_corpus.corpus_counts.legal_works, 30);
  assert.equal(report.hardware_and_corpus.corpus_counts.legal_versions, 77);
  assert.equal(report.hardware_and_corpus.corpus_counts.fragments, 137);
  assert.equal(report.hardware_and_corpus.fixture_adapters_count, 30);

  // Baseline markdown includes explicit limitation notice, 50k scale benchmark, and separate live section
  const md = renderBaselineResultsMarkdown(report, null);
  assert.ok(md.includes("does NOT prove zero hallucination"));
  assert.ok(md.includes("-66.52%"));
  assert.ok(md.includes("2.75 ms"));
  assert.ok(md.includes("LIVE_UPSTREAM_SMOKE_SUITE"));
});

test("runLiveSourceSmokeSuite() labels live suite separately across all 30 wired adapters and enforces 0 unauthorized calls on restricted/credential-gated sources", async () => {
  // Deterministic offline mock fetch rejecting network to verify blocked-source isolation without network dependency
  const offlineMockFetch: typeof globalThis.fetch = async () => {
    throw new Error("Simulated offline test network block");
  };

  const smoke = await runLiveSourceSmokeSuite({
    timeoutMs: 1500,
    environmentNote: "Unit test offline mock fetch (verifying label & 0 unauthorized calls across all 30 adapters)",
    fetchImpl: offlineMockFetch,
  });

  const wiredIds = createAllAdapters({ mode: "fixture", env: {} })
    .all.map((a) => a.sourceId)
    .sort();
  const smokeIds = smoke.results.map((r) => r.source_id).sort();

  assert.equal(smoke.suite_label, LIVE_SMOKE_SUITE_LABEL);
  assert.ok(smoke.separation_notice.includes("STRICTLY SEPARATE"));
  assert.equal(PERMITTED_LIVE_SOURCES.length, 23);
  assert.equal(SECONDARY_REFERENCE_SOURCES.length, 2);
  assert.equal(HONESTLY_BLOCKED_SOURCES.length, 5);
  assert.equal(smoke.results.length, 30);
  assert.equal(smoke.summary.total_adapters_covered, 30);
  assert.deepEqual(
    smokeIds,
    wiredIds,
    "Live smoke suite MUST cover every wired adapter 1-to-1 with zero omissions",
  );
  assert.equal(smoke.summary.permitted_total, PERMITTED_LIVE_SOURCES.length);
  assert.equal(smoke.summary.secondary_total, SECONDARY_REFERENCE_SOURCES.length);
  assert.equal(smoke.summary.blocked_total, HONESTLY_BLOCKED_SOURCES.length);
  assert.equal(smoke.summary.blocked_verified, HONESTLY_BLOCKED_SOURCES.length);
  assert.equal(
    smoke.summary.total_unauthorized_calls_attempted,
    0,
    "Restricted/credential-gated sources MUST attempt 0 unauthorized HTTP calls",
  );

  for (const secondaryId of SECONDARY_REFERENCE_SOURCES) {
    const entry = smoke.results.find((r) => r.source_id === secondaryId);
    assert.ok(entry, `Missing secondary reference source entry ${secondaryId}`);
    assert.equal(entry.group, "secondary_reference");
    assert.equal(entry.compliance_gate, "secondary_reference_only");
  }

  const krEntry = smoke.results.find((r) => r.source_id === "KR_MOLEG_KLRI");
  assert.ok(krEntry, "Missing KR_MOLEG_KLRI entry in live smoke results");
  assert.equal(krEntry.group, "honestly_blocked");
  assert.equal(krEntry.outcome, "HONESTLY_BLOCKED");
  assert.equal(krEntry.http_calls_attempted, 0);
  assert.ok(krEntry.detail.includes("kr_drf_api_key_unset"));

  for (const blockedId of HONESTLY_BLOCKED_SOURCES) {
    const entry = smoke.results.find((r) => r.source_id === blockedId);
    assert.ok(entry, `Missing blocked source entry ${blockedId}`);
    assert.equal(entry.group, "honestly_blocked");
    assert.equal(entry.outcome, "HONESTLY_BLOCKED");
    assert.equal(entry.unauthorized_calls_attempted, 0);
    assert.equal(entry.live_requests_allowed, false);
  }
});
