import assert from "node:assert/strict";
import test from "node:test";

// ---------------------------------------------------------------------------
// Strongly-Typed Dynamic Bridge for scripts/measure-index.mjs
// ---------------------------------------------------------------------------

interface LatencyMetrics {
  count: number;
  min_ms: number;
  max_ms: number;
  mean_ms: number;
  stddev_ms: number;
  p50_ms: number;
  p90_ms: number;
  p95_ms: number;
  p99_ms: number;
}

interface LanguageRecallStats {
  tested: number;
  matched: number;
  recall_rate: number;
}

type BenchmarkLanguage = "zh-Hans" | "en" | "de" | "ja";

interface BenchmarkReport {
  benchmark: string;
  generated_at: string;
  config: {
    provisions: number;
    queries: number;
    seed: number;
    languages: BenchmarkLanguage[];
    works_count: number;
    rare_probes_per_language: number;
  };
  hardware: {
    platform: string;
    arch: string;
    os_release: string;
    cpu_model: string;
    cpu_cores: number;
    total_mem_mb: number;
    node_version: string;
    sqlite_version: string;
  };
  storage: {
    raw_full_text_bytes: number;
    baseline_001_db_bytes: number;
    lightweight_002_db_bytes: number;
    saved_bytes: number;
    reduction_pct: number;
    bytes_per_provision_baseline: number;
    bytes_per_provision_lightweight: number;
  };
  build_performance: {
    baseline_001_build_ms: number;
    lightweight_002_build_ms: number;
    lightweight_provisions_per_sec: number;
  };
  cold_start: {
    db_open_and_migrate_ms: number;
    first_query_ms: number;
    total_ms: number;
  };
  warm_latency: LatencyMetrics;
  warm_latency_by_language: Record<BenchmarkLanguage, LatencyMetrics>;
  warm_latency_by_category: {
    rare_tail: LatencyMetrics;
    statutory_compound: LatencyMetrics;
    filtered_temporal: LatencyMetrics;
    section_locator: LatencyMetrics;
  };
  rare_term_recall: {
    total_tested: number;
    total_matched: number;
    recall_rate: number;
    by_language: Record<BenchmarkLanguage, LanguageRecallStats>;
  };
  memory: {
    peak_rss_mb: number;
    end_rss_mb: number;
    end_heap_used_mb: number;
  };
  query_plans: {
    fts_cjk_bigram: string[];
    fts_latin_porter: string[];
    fts_latin_exact: string[];
  };
  delete_vacuum_stability_passed?: boolean;
  thresholds: {
    min_db_size_reduction_pct: number;
    max_warm_p95_ms: number;
    min_rare_term_recall: number;
  };
  meets_thresholds: {
    db_size_reduction_over_60_pct: boolean;
    warm_p95_under_50_ms: boolean;
    rare_term_recall_100_pct: boolean;
    all_passed: boolean;
  };
}

interface BenchmarkOptions {
  provisions?: number;
  queries?: number;
  seed?: number;
  rareProbesPerLanguage?: number;
  verifyDeleteVacuum?: boolean;
}

interface ParsedCliOptions {
  provisions: number;
  queries: number;
  seed: number;
  rareProbesPerLanguage: number;
  verifyDeleteVacuum: boolean;
  json: boolean;
  help: boolean;
}

interface MeasureIndexModule {
  DEFAULT_BENCHMARK_PROVISIONS: number;
  DEFAULT_BENCHMARK_QUERIES: number;
  DEFAULT_BENCHMARK_SEED: number;
  computePercentile(sortedValues: readonly number[], percentile: number): number;
  computeLatencyMetrics(samplesMs: readonly number[]): LatencyMetrics;
  parseCliArgs(argv: readonly string[]): ParsedCliOptions;
  runIndexScaleBenchmark(options?: BenchmarkOptions): Promise<BenchmarkReport>;
}

const measureIndexModuleUrl = new URL(
  "../scripts/measure-index.mjs",
  import.meta.url,
).href;

let cachedModule: MeasureIndexModule | null = null;
async function loadMeasureIndex(): Promise<MeasureIndexModule> {
  if (!cachedModule) {
    cachedModule = (await import(measureIndexModuleUrl)) as MeasureIndexModule;
  }
  return cachedModule;
}

// ---------------------------------------------------------------------------
// 1. Pure Percentile & Latency Metrics Unit Tests
// ---------------------------------------------------------------------------

test("1. computeLatencyMetrics handles empty, single-element, and unsorted inputs without mutating caller data", async () => {
  const { computeLatencyMetrics } = await loadMeasureIndex();

  const empty = computeLatencyMetrics([]);
  assert.deepEqual(empty, {
    count: 0,
    min_ms: 0,
    max_ms: 0,
    mean_ms: 0,
    stddev_ms: 0,
    p50_ms: 0,
    p90_ms: 0,
    p95_ms: 0,
    p99_ms: 0,
  });

  const single = computeLatencyMetrics([7.25]);
  assert.deepEqual(single, {
    count: 1,
    min_ms: 7.25,
    max_ms: 7.25,
    mean_ms: 7.25,
    stddev_ms: 0,
    p50_ms: 7.25,
    p90_ms: 7.25,
    p95_ms: 7.25,
    p99_ms: 7.25,
  });

  const unsorted = [40, 10, 30, 20];
  const snapshot = [...unsorted];
  const metrics = computeLatencyMetrics(unsorted);

  // Input must never be mutated
  assert.deepEqual(unsorted, snapshot);
  assert.equal(metrics.count, 4);
  assert.equal(metrics.min_ms, 10);
  assert.equal(metrics.max_ms, 40);
  assert.equal(metrics.mean_ms, 25);
  assert.equal(metrics.p50_ms, 25);
  assert.equal(metrics.p90_ms, 37);
  assert.equal(metrics.p95_ms, 38.5);
  assert.equal(metrics.p99_ms, 39.7);
});

test("2. computePercentile and computeLatencyMetrics match exact NIST R-7 linear interpolation & handle extreme outliers", async () => {
  const { computePercentile, computeLatencyMetrics } = await loadMeasureIndex();

  // [1, 2, ..., 100]
  const linear100 = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(computePercentile(linear100, 0), 1);
  assert.ok(Math.abs(computePercentile(linear100, 50) - 50.5) < 1e-12);
  assert.ok(Math.abs(computePercentile(linear100, 90) - 90.1) < 1e-12);
  assert.ok(Math.abs(computePercentile(linear100, 95) - 95.05) < 1e-12);
  assert.ok(Math.abs(computePercentile(linear100, 99) - 99.01) < 1e-12);
  assert.equal(computePercentile(linear100, 100), 100);

  const linearMetrics = computeLatencyMetrics(linear100);
  assert.equal(linearMetrics.p50_ms, 50.5);
  assert.equal(linearMetrics.p90_ms, 90.1);
  assert.equal(linearMetrics.p95_ms, 95.05);
  assert.equal(linearMetrics.p99_ms, 99.01);

  // Outlier test: 99 fast samples (1 ms) + 1 extreme GC/disk spike (500 ms)
  const withOutlier = [...Array.from({ length: 99 }, () => 1), 500];
  const outlierMetrics = computeLatencyMetrics(withOutlier);
  assert.equal(outlierMetrics.count, 100);
  assert.equal(outlierMetrics.min_ms, 1);
  assert.equal(outlierMetrics.p50_ms, 1);
  assert.equal(outlierMetrics.p90_ms, 1);
  assert.equal(outlierMetrics.p95_ms, 1);
  assert.equal(outlierMetrics.p99_ms, 5.99);
  assert.equal(outlierMetrics.max_ms, 500);
  assert.equal(outlierMetrics.mean_ms, 5.99);
  assert.ok(outlierMetrics.stddev_ms > 49);
});

test("3. computeLatencyMetrics and computePercentile reject invalid inputs deterministically", async () => {
  const { computeLatencyMetrics, computePercentile } = await loadMeasureIndex();

  assert.throws(
    () => computeLatencyMetrics("not-an-array" as unknown as number[]),
    TypeError,
  );
  assert.throws(() => computeLatencyMetrics([1, Number.NaN, 3]), RangeError);
  assert.throws(
    () => computeLatencyMetrics([1, Number.POSITIVE_INFINITY]),
    RangeError,
  );
  assert.throws(
    () => computeLatencyMetrics([1, Number.NEGATIVE_INFINITY]),
    RangeError,
  );
  assert.throws(() => computeLatencyMetrics([2, -0.01, 5]), RangeError);

  assert.throws(() => computePercentile([1, 2, 3], -1), RangeError);
  assert.throws(() => computePercentile([1, 2, 3], 100.1), RangeError);
  assert.throws(() => computePercentile([1, 2, 3], Number.NaN), RangeError);
  assert.equal(computePercentile([], 95), 0);
});

test("4. parseCliArgs parses default flags, --key=val syntax, and rejects malformed arguments", async () => {
  const {
    parseCliArgs,
    DEFAULT_BENCHMARK_PROVISIONS,
    DEFAULT_BENCHMARK_QUERIES,
    DEFAULT_BENCHMARK_SEED,
  } = await loadMeasureIndex();

  const defaults = parseCliArgs([]);
  assert.equal(defaults.provisions, DEFAULT_BENCHMARK_PROVISIONS);
  assert.equal(defaults.queries, DEFAULT_BENCHMARK_QUERIES);
  assert.equal(defaults.seed, DEFAULT_BENCHMARK_SEED);
  assert.equal(defaults.json, false);
  assert.equal(defaults.verifyDeleteVacuum, false);

  const custom = parseCliArgs([
    "--provisions",
    "2500",
    "--queries=80",
    "--seed=99",
    "--rare-probes",
    "6",
    "--verify-delete-vacuum",
    "--json",
  ]);
  assert.equal(custom.provisions, 2500);
  assert.equal(custom.queries, 80);
  assert.equal(custom.seed, 99);
  assert.equal(custom.rareProbesPerLanguage, 6);
  assert.equal(custom.verifyDeleteVacuum, true);
  assert.equal(custom.json, true);

  assert.throws(() => parseCliArgs(["--provisions", "0"]), /Invalid integer/);
  assert.throws(() => parseCliArgs(["--queries=-10"]), /Invalid integer/);
  assert.throws(() => parseCliArgs(["--unknown-flag"]), /Unknown CLI argument/);
});

// ---------------------------------------------------------------------------
// 2. Bounded Live Scale Benchmark: >60% DB Cut, <50ms Warm p95,
//    100% Multilingual Rare-Term Recall (CJK/EN/DE/JA), Query Plan & VACUUM
// ---------------------------------------------------------------------------

test("5. Live multilingual contentless FTS5 benchmark meets >60% disk reduction, <50ms warm p95, 100% CJK/EN/DE/JA rare recall, and DELETE+VACUUM stability", async () => {
  const { runIndexScaleBenchmark } = await loadMeasureIndex();

  const report = await runIndexScaleBenchmark({
    provisions: 1600,
    queries: 64,
    seed: 20261220,
    rareProbesPerLanguage: 8,
    verifyDeleteVacuum: true,
  });

  // Storage threshold: >60% SQLite disk size reduction vs 001 full-text baseline
  assert.ok(
    report.storage.baseline_001_db_bytes > report.storage.lightweight_002_db_bytes,
    "Lightweight 002 DB must be strictly smaller than 001 baseline DB",
  );
  assert.ok(
    report.storage.reduction_pct > 60,
    `Expected >60% DB disk reduction, got ${report.storage.reduction_pct}%`,
  );
  assert.equal(report.meets_thresholds.db_size_reduction_over_60_pct, true);

  // Warm latency threshold: p95 < 50 ms overall and monotonic quantile ordering
  assert.equal(report.warm_latency.count, 64);
  assert.ok(
    report.warm_latency.p95_ms < 50,
    `Expected warm p95 < 50 ms, got ${report.warm_latency.p95_ms} ms`,
  );
  assert.equal(report.meets_thresholds.warm_p95_under_50_ms, true);
  assert.ok(report.warm_latency.min_ms <= report.warm_latency.p50_ms);
  assert.ok(report.warm_latency.p50_ms <= report.warm_latency.p90_ms);
  assert.ok(report.warm_latency.p90_ms <= report.warm_latency.p95_ms);
  assert.ok(report.warm_latency.p95_ms <= report.warm_latency.p99_ms);
  assert.ok(report.warm_latency.p99_ms <= report.warm_latency.max_ms);

  // Cold start & memory telemetry populated
  assert.ok(report.cold_start.total_ms > 0);
  assert.ok(report.memory.peak_rss_mb > 0);
  assert.ok(report.memory.peak_rss_mb >= report.memory.end_rss_mb);
  assert.match(report.hardware.sqlite_version, /^3\.\d+\.\d+/);

  // 100% rare-term recall across all 4 scripts/languages (CJK/zh-Hans, EN, DE, JA)
  assert.equal(report.rare_term_recall.total_tested, 32);
  assert.equal(report.rare_term_recall.total_matched, 32);
  assert.equal(report.rare_term_recall.recall_rate, 1);
  for (const lang of ["zh-Hans", "en", "de", "ja"] as const) {
    const langRecall = report.rare_term_recall.by_language[lang];
    assert.equal(langRecall.tested, 8, `Expected 8 rare probes for ${lang}`);
    assert.equal(
      langRecall.matched,
      8,
      `Expected 100% rare-term recall for ${lang}, got ${langRecall.matched}/${langRecall.tested}`,
    );
    assert.equal(langRecall.recall_rate, 1);
    assert.ok(
      report.warm_latency_by_language[lang].p95_ms < 50,
      `Expected ${lang} warm p95 < 50 ms, got ${report.warm_latency_by_language[lang].p95_ms} ms`,
    );
  }

  // Optimal FTS5-driven EXPLAIN QUERY PLAN (drives from virtual table first, not fragments scan)
  for (const track of [
    "fts_cjk_bigram",
    "fts_latin_porter",
    "fts_latin_exact",
  ] as const) {
    const firstPlanStep = report.query_plans[track][0] ?? "";
    assert.match(
      firstPlanStep,
      /SCAN fts VIRTUAL TABLE/,
      `Expected ${track} query plan to start with FTS5 virtual table scan, got: ${firstPlanStep}`,
    );
  }

  // DELETE + VACUUM stability via explicit fts_docmap INTEGER PRIMARY KEY + trigger
  assert.equal(report.delete_vacuum_stability_passed, true);
  assert.equal(report.meets_thresholds.all_passed, true);
});

test("6. runIndexScaleBenchmark is byte-deterministic across repeated seeded runs", async () => {
  const { runIndexScaleBenchmark } = await loadMeasureIndex();

  const runA = await runIndexScaleBenchmark({
    provisions: 800,
    queries: 24,
    seed: 1337,
    rareProbesPerLanguage: 4,
  });
  const runB = await runIndexScaleBenchmark({
    provisions: 800,
    queries: 24,
    seed: 1337,
    rareProbesPerLanguage: 4,
  });

  assert.equal(
    runA.storage.raw_full_text_bytes,
    runB.storage.raw_full_text_bytes,
  );
  assert.equal(
    runA.storage.baseline_001_db_bytes,
    runB.storage.baseline_001_db_bytes,
  );
  assert.equal(
    runA.storage.lightweight_002_db_bytes,
    runB.storage.lightweight_002_db_bytes,
  );
  assert.equal(runA.storage.reduction_pct, runB.storage.reduction_pct);
  assert.deepEqual(runA.rare_term_recall, runB.rare_term_recall);
  assert.equal(runA.meets_thresholds.all_passed, true);
  assert.equal(runB.meets_thresholds.all_passed, true);
});
