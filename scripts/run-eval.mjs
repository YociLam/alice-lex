#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    json: false,
    writeReport: false,
    reportPath: path.join(WORKSPACE_ROOT, "docs", "evaluation", "baseline-results.md"),
    liveSmokeJson: null,
    iterations: 25,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--write-report") {
      opts.writeReport = true;
    } else if (arg === "--report-path" && argv[i + 1]) {
      opts.reportPath = path.resolve(argv[++i]);
    } else if (arg === "--live-smoke-json" && argv[i + 1]) {
      opts.liveSmokeJson = path.resolve(argv[++i]);
    } else if (arg === "--iterations" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 5) opts.iterations = n;
    }
  }
  return opts;
}

const unregister = register();
try {
  const opts = parseArgs(process.argv.slice(2));
  const { runDeterministicEvaluation, renderBaselineResultsMarkdown } = await import(
    "../eval/evaluator.ts"
  );

  const report = await runDeterministicEvaluation({
    workspaceRoot: WORKSPACE_ROOT,
    latencyIterations: opts.iterations,
  });

  if (opts.writeReport) {
    let liveSmoke = null;
    if (opts.liveSmokeJson && fs.existsSync(opts.liveSmokeJson)) {
      liveSmoke = JSON.parse(fs.readFileSync(opts.liveSmokeJson, "utf8"));
    }

    let markdown = renderBaselineResultsMarkdown(report, liveSmoke);

    // If no --live-smoke-json was provided but an existing baseline file already has
    // a populated timestamped Section 6, preserve that live smoke section verbatim.
    if (!liveSmoke && fs.existsSync(opts.reportPath)) {
      const existing = fs.readFileSync(opts.reportPath, "utf8");
      const marker = "## 6. LIVE_UPSTREAM_SMOKE_SUITE";
      const existingIdx = existing.indexOf(marker);
      const newIdx = markdown.indexOf(marker);
      if (
        existingIdx >= 0 &&
        newIdx >= 0 &&
        !existing.slice(existingIdx).includes("Live smoke suite has not been merged")
      ) {
        markdown = `${markdown.slice(0, newIdx)}${existing.slice(existingIdx)}`;
      }
    }

    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(opts.reportPath, markdown, "utf8");
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const ret = report.retrieval_metrics.overall;
    const ver = report.verification_metrics;
    console.log("================================================================");
    console.log(`Global Legal MCP — Deterministic Evaluation (${report.benchmark_name})`);
    console.log("================================================================");
    console.log(
      `Queries: ${report.query_pass_summary.passed}/${report.query_pass_summary.total} passed (${(report.query_pass_summary.pass_rate * 100).toFixed(1)}%)`,
    );
    if (report.query_pass_summary.failed_ids.length > 0) {
      console.log(`Failed query IDs: ${report.query_pass_summary.failed_ids.join(", ")}`);
    }
    console.log(
      `Retrieval (Federated, n=${ret.query_count}): Recall@1=${(ret.recall_at_1 * 100).toFixed(1)}%, Recall@5=${(ret.recall_at_5 * 100).toFixed(1)}%, Recall@10=${(ret.recall_at_10 * 100).toFixed(1)}%, MRR=${ret.mrr.toFixed(4)}`,
    );
    console.log(
      `Verification: positive=${ver.positive_items_verified}/${ver.positive_items_tested}, corrupted_mismatch=${ver.corrupted_quotation_mismatch_detected}/${ver.corrupted_quotation_items_tested}, adversarial_false_verified=${ver.adversarial_false_verified_count}`,
    );
    console.log("\nRelease-Blocking Checks (Section 12):");
    for (const c of report.release_blocking_checks) {
      console.log(`  [${c.passed ? "PASS" : "FAIL"}] #${c.check_number} ${c.id}: ${c.detail}`);
    }
    console.log("\nLatency Benchmarks (ms):");
    for (const l of report.latency_benchmarks) {
      console.log(
        `  - ${l.bucket}: p50=${l.p50_ms.toFixed(3)}ms | p95=${l.p95_ms.toFixed(3)}ms | min=${l.min_ms.toFixed(3)}ms | max=${l.max_ms.toFixed(3)}ms (n=${l.iterations})`,
      );
    }
    if (opts.writeReport) {
      console.log(`\nWrote baseline report to: ${opts.reportPath}`);
    }
  }

  if (!report.all_release_checks_passed) {
    console.error("\nRELEASE-BLOCKING GATE FAILED: one or more Section 12 checks did not pass.");
    process.exitCode = 1;
  }
} finally {
  unregister();
}
