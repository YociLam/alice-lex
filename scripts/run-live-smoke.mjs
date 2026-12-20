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
    strictLive: false,
    timeoutMs: 12000,
    writeJsonPath: null,
    updateBaseline: false,
    reportPath: path.join(WORKSPACE_ROOT, "docs", "evaluation", "baseline-results.md"),
    environmentNote: "Bounded zero-credential polite live smoke probes (env={})",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--strict-live") {
      opts.strictLive = true;
    } else if (arg === "--timeout" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 1000) opts.timeoutMs = n;
    } else if (arg === "--write-json" && argv[i + 1]) {
      opts.writeJsonPath = path.resolve(argv[++i]);
    } else if (arg === "--update-baseline") {
      opts.updateBaseline = true;
    } else if (arg === "--report-path" && argv[i + 1]) {
      opts.reportPath = path.resolve(argv[++i]);
    } else if (arg === "--env-note" && argv[i + 1]) {
      opts.environmentNote = argv[++i];
    }
  }
  return opts;
}

const unregister = register();
try {
  const opts = parseArgs(process.argv.slice(2));
  const { runLiveSourceSmokeSuite } = await import("../eval/live-smoke.ts");

  const smokeReport = await runLiveSourceSmokeSuite({
    timeoutMs: opts.timeoutMs,
    workspaceRoot: WORKSPACE_ROOT,
    environmentNote: opts.environmentNote,
  });

  if (opts.writeJsonPath) {
    fs.mkdirSync(path.dirname(opts.writeJsonPath), { recursive: true });
    fs.writeFileSync(opts.writeJsonPath, JSON.stringify(smokeReport, null, 2), "utf8");
  }

  if (opts.updateBaseline) {
    const { runDeterministicEvaluation, renderBaselineResultsMarkdown } = await import(
      "../eval/evaluator.ts"
    );
    const evalReport = await runDeterministicEvaluation({
      workspaceRoot: WORKSPACE_ROOT,
    });
    const markdown = renderBaselineResultsMarkdown(evalReport, smokeReport);
    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(opts.reportPath, markdown, "utf8");
  }

  if (opts.json) {
    console.log(JSON.stringify(smokeReport, null, 2));
  } else {
    console.log("================================================================");
    console.log(smokeReport.suite_label);
    console.log("================================================================");
    console.log(`Executed at (UTC): ${smokeReport.executed_at}`);
    console.log(`Notice: ${smokeReport.separation_notice}`);
    console.log(
      `Permitted live sources: ${smokeReport.summary.permitted_passed}/${smokeReport.summary.permitted_total} passed (${smokeReport.summary.permitted_failed} failed/unreachable)`,
    );
    console.log(
      `Restricted/credential-gated sources: ${smokeReport.summary.blocked_verified}/${smokeReport.summary.blocked_total} honestly blocked (unauthorized calls attempted: ${smokeReport.summary.total_unauthorized_calls_attempted})`,
    );
    console.log(
      `Live permitted latency: p50=${smokeReport.latency_summary.p50_ms ?? "n/a"}ms | p95=${smokeReport.latency_summary.p95_ms ?? "n/a"}ms`,
    );
    console.log("\nPer-source outcomes:");
    for (const r of smokeReport.results) {
      console.log(
        `  [${r.outcome.padEnd(16)}] ${r.source_id.padEnd(22)} (${r.group}) | latency=${r.latency_ms ?? "—"}ms | unauth=${r.unauthorized_calls_attempted} | ${r.detail}`,
      );
    }
    if (opts.updateBaseline) {
      console.log(`\nUpdated baseline report with live smoke results: ${opts.reportPath}`);
    }
  }

  // Always fail if any restricted/credential-gated source attempted an unauthorized call
  if (
    smokeReport.summary.total_unauthorized_calls_attempted > 0 ||
    smokeReport.summary.blocked_verified < smokeReport.summary.blocked_total
  ) {
    console.error("COMPLIANCE FAILURE: blocked source attempted unauthorized live request!");
    process.exitCode = 1;
  } else if (opts.strictLive && smokeReport.summary.permitted_failed > 0) {
    console.error("STRICT LIVE SMOKE FAILURE: one or more permitted live upstreams failed.");
    process.exitCode = 1;
  }
} finally {
  unregister();
}
