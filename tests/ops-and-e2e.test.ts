import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createAllAdapters } from "../src/adapters/index.js";
import {
  type AdapterSearchItem,
  EvidencePackageSchema,
  LegalCapabilitiesOutputSchema,
  LegalCompareVersionsOutputSchema,
  LegalFetchOutputSchema,
  LegalHistoryOutputSchema,
  LegalResolveCitationOutputSchema,
  LegalSearchOutputSchema,
  LegalTreatyStatusOutputSchema,
  LegalVerifyCitationsOutputSchema,
} from "../src/contracts/index.js";
import { createLegalMcpServer, startHttpServer } from "../src/mcp/index.js";
import {
  BoundedExecutor,
  DriftDetector,
  InFlightDeduplicator,
  IngestionDuplicateError,
  ResumableIngestionRunner,
} from "../src/ops/index.js";
import {
  LegalDatabase,
  SqliteDualFtsSearchAdapter,
  loadPhase0Fixtures,
  sha256Hex,
} from "../src/storage/index.js";

const WORKSPACE_ROOT = process.cwd();
const COMPILED_CLI_PATH = path.join(WORKSPACE_ROOT, "dist/cli.js");

function createFreshDb(): {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
} {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  return { db, searchAdapter };
}

function createSeededDb(): {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
} {
  const { db, searchAdapter } = createFreshDb();
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);
  return { db, searchAdapter };
}

function makeSyntheticItems(
  baseItem: AdapterSearchItem,
  count: number,
  prefix: string,
): AdapterSearchItem[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const text = `${baseItem.fragment.original_text} [batch-${prefix}-item-${n}]`;
    const snapHash = sha256Hex(text);
    const workId = `work_${prefix}_${n}`;
    const versionId = `ver_${prefix}_${n}`;
    const renditionId = `ren_${prefix}_${n}`;
    const fragmentId = `frag_${prefix}_${n}`;
    const snapshotId = `snap_${prefix}_${n}`;
    return {
      ...baseItem,
      work: {
        ...baseItem.work,
        work_id: workId,
        canonical_title: `${baseItem.work.canonical_title} (${prefix}-${n})`,
      },
      version: {
        ...baseItem.version,
        version_id: versionId,
        work_id: workId,
      },
      rendition: {
        ...baseItem.rendition,
        rendition_id: renditionId,
        version_id: versionId,
      },
      fragment: {
        ...baseItem.fragment,
        fragment_id: fragmentId,
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: `Article ${n}`,
        sequence_index: idx,
        original_text: text,
        normalized_text: text.toLowerCase(),
        snapshot_hash: snapHash,
      },
      snapshot: {
        ...baseItem.snapshot,
        snapshot_id: snapshotId,
        sha256: snapHash,
        byte_length: Buffer.byteLength(text, "utf8"),
        storage_ref: `ops/test/${prefix}_${n}.txt`,
      },
    };
  });
}

function isSandboxLoopbackError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EPERM" || code === "EACCES") return true;
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const causeCode = (cause as NodeJS.ErrnoException).code;
    if (causeCode === "EPERM" || causeCode === "EACCES") return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. ResumableIngestionRunner Tests
// ---------------------------------------------------------------------------

test("1a. ResumableIngestionRunner ingests idempotently with zero duplicate rows across re-runs", async () => {
  const { db, searchAdapter } = createFreshDb();
  const adapters = createAllAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  });
  const moj = adapters.cn.moj;
  const runner = new ResumableIngestionRunner(db, searchAdapter);

  try {
    const searchRes = await moj.search({ query: "戒毒条例", limit: 10 });
    assert.ok(searchRes.items.length >= 1, "Expected MOJ fixture search hits");

    const run1 = await runner.ingest({
      adapter: moj,
      mode: "fixture",
      jobId: "job_moj_idempotent_1",
      items: searchRes.items,
      pageSize: 2,
    });

    assert.equal(run1.code, "COMPLETED");
    assert.equal(run1.job.status, "completed");
    assert.equal(run1.skipped, false);
    assert.equal(run1.cancelled, false);
    assert.equal(run1.persisted_this_run, searchRes.items.length);

    const countsAfterRun1 = db.getTableCounts();
    assert.ok(countsAfterRun1.legal_works >= 1);
    assert.ok(countsAfterRun1.legal_versions >= 1);
    assert.ok(countsAfterRun1.fragments >= 1);

    // Re-ingest exact same items under a new job ID — row counts MUST remain identical
    const run2 = await runner.ingest({
      adapter: moj,
      mode: "fixture",
      jobId: "job_moj_idempotent_2",
      items: searchRes.items,
      pageSize: 2,
    });

    assert.equal(run2.code, "COMPLETED");
    assert.equal(run2.job.status, "completed");

    const countsAfterRun2 = db.getTableCounts();
    assert.deepEqual(countsAfterRun2, countsAfterRun1, "Re-ingestion must create 0 duplicate rows");
  } finally {
    db.close();
  }
});

test("1b. ResumableIngestionRunner blocks concurrent duplicate jobs for the same source_id", async () => {
  const { db, searchAdapter } = createFreshDb();
  const adapters = createAllAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  });
  const moj = adapters.cn.moj;
  const runner = new ResumableIngestionRunner(db, searchAdapter);

  try {
    const sample = (await moj.search({ query: "戒毒条例", limit: 2 })).items;
    assert.ok(sample.length >= 1);

    let releaseFirstPage!: () => void;
    const firstPageGate = new Promise<void>((resolve) => {
      releaseFirstPage = resolve;
    });
    let page1Entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      page1Entered = resolve;
    });

    const job1Promise = runner.ingest({
      adapter: moj,
      mode: "fixture",
      jobId: "job_moj_concurrent_1",
      fetchPage: async (cursor) => {
        if (!cursor) {
          page1Entered();
          await firstPageGate;
          return { items: sample.slice(0, 1), nextCursor: null };
        }
        return { items: [], nextCursor: null };
      },
    });

    await enteredPromise;
    assert.equal(runner.isSourceRunning(moj.sourceId), true);

    await assert.rejects(
      () =>
        runner.ingest({
          adapter: moj,
          mode: "fixture",
          jobId: "job_moj_concurrent_2",
          items: sample,
        }),
      (err: unknown) => {
        assert.ok(err instanceof IngestionDuplicateError);
        assert.equal(err.code, "IN_FLIGHT_DUPLICATE_BLOCKED");
        assert.equal(err.sourceId, moj.sourceId);
        return true;
      },
    );

    releaseFirstPage();
    const res1 = await job1Promise;
    assert.equal(res1.code, "COMPLETED");
    assert.equal(runner.isSourceRunning(moj.sourceId), false);
  } finally {
    db.close();
  }
});

test("1c. ResumableIngestionRunner cancels cleanly on AbortSignal and resumes from checkpoint with 0 duplicates", async () => {
  const { db, searchAdapter } = createFreshDb();
  const adapters = createAllAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  });
  const uk = adapters.global.UK_LEGISLATION;
  const runner = new ResumableIngestionRunner(db, searchAdapter);

  try {
    const baseHits = (await uk.search({ query: "Data Protection", limit: 1 })).items;
    assert.ok(baseHits[0], "Expected at least one UK fixture hit");

    const syntheticBatch = makeSyntheticItems(baseHits[0], 6, "resume_uk");
    const abortController = new AbortController();

    const cancelledRun = await runner.ingest({
      adapter: uk,
      mode: "fixture",
      jobId: "job_uk_resumable",
      items: syntheticBatch,
      pageSize: 2,
      signal: abortController.signal,
      onItemCommitted: (_item, processedCount) => {
        if (processedCount === 3) {
          abortController.abort(new Error("Simulated operator pause at item 3"));
        }
      },
    });

    assert.equal(cancelledRun.code, "CANCELLED");
    assert.equal(cancelledRun.cancelled, true);
    assert.equal(cancelledRun.job.status, "cancelled");
    assert.equal(cancelledRun.job.processed_items, 3);
    assert.equal(cancelledRun.job.cursor, "3");
    assert.equal(db.getTableCounts().fragments, 3);

    // Resume from SQLite checkpoint
    const resumedRun = await runner.ingest({
      adapter: uk,
      mode: "fixture",
      resumeJobId: "job_uk_resumable",
      items: syntheticBatch,
      pageSize: 2,
    });

    assert.equal(resumedRun.code, "COMPLETED");
    assert.equal(resumedRun.cancelled, false);
    assert.equal(resumedRun.job.status, "completed");
    assert.equal(resumedRun.job.processed_items, 6);
    assert.equal(resumedRun.persisted_this_run, 3);
    assert.equal(resumedRun.job.cursor, null);

    const finalCounts = db.getTableCounts();
    assert.equal(finalCounts.legal_works, 6);
    assert.equal(finalCounts.legal_versions, 6);
    assert.equal(finalCounts.fragments, 6);
    assert.equal(finalCounts.acquisition_snapshots, 6);

    // Verify checkpoint persisted in ops_ingestion_checkpoints
    const storedJob = runner.getJob("job_uk_resumable");
    assert.ok(storedJob);
    assert.equal(storedJob.status, "completed");
    assert.equal(storedJob.processed_items, 6);
  } finally {
    db.close();
  }
});

test("1d. ResumableIngestionRunner enforces adapter complianceGate() in live mode (CN_NPC, CN_SPC_CASE_LIBRARY, unconfigured US_COURTLISTENER & FR_LEGIFRANCE)", async () => {
  const { db, searchAdapter } = createFreshDb();
  const adapters = createAllAdapters({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  });
  const runner = new ResumableIngestionRunner(db, searchAdapter);

  try {
    const gatedAdapters = [
      { adapter: adapters.cn.npc, expectedGate: "restricted_by_robots_txt" },
      {
        adapter: adapters.cn.spcCaseLibrary,
        expectedGate: "blocked_by_authentication_and_database_copyright",
      },
      {
        adapter: adapters.global.US_COURTLISTENER,
        expectedGate: "blocked_by_authentication",
      },
      {
        adapter: adapters.global.FR_LEGIFRANCE,
        expectedGate: "blocked_by_authentication",
      },
    ];

    for (const { adapter, expectedGate } of gatedAdapters) {
      const res = await runner.ingest({
        adapter,
        mode: "live",
        queries: [{ query: "test", limit: 3 }],
      });

      assert.equal(res.code, "COMPLIANCE_GATE_SKIPPED");
      assert.equal(res.skipped, true);
      assert.equal(res.job.status, "skipped");
      assert.equal(res.persisted_this_run, 0);
      assert.equal(res.compliance_gate.gate, expectedGate);
      assert.ok(
        res.skipped_reason && res.skipped_reason.includes(expectedGate),
        `Expected skipped_reason to reference ${expectedGate}`,
      );

      const persisted = runner.getJob(res.job.job_id);
      assert.ok(persisted);
      assert.equal(persisted.status, "skipped");
      assert.equal(persisted.skipped_reason, res.skipped_reason);
    }

    assert.equal(db.getTableCounts().fragments, 0, "Blocked live ingestion must not write fragments");
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 2. DriftDetector Tests
// ---------------------------------------------------------------------------

test("2. DriftDetector reports zero false positives on unmodified corpus and catches content, gate, baseline, and provenance drift", () => {
  const { db } = createSeededDb();
  const detector = new DriftDetector(db);

  try {
    const baseline = detector.recordBaseline();
    assert.equal(baseline.snapshots_recorded, 48);
    assert.equal(baseline.works_recorded, 30);
    assert.equal(baseline.sources_recorded, 41);

    // 2a. Clean full audit (snapshots + works + sources + all 4 CN/Global/Regional/Regional-W2 PROVENANCE.json)
    const allManifestPaths = [
      path.join(WORKSPACE_ROOT, "data/fixtures/cn/PROVENANCE.json"),
      path.join(WORKSPACE_ROOT, "data/fixtures/global/PROVENANCE.json"),
      path.join(WORKSPACE_ROOT, "data/fixtures/regional/PROVENANCE.json"),
      path.join(WORKSPACE_ROOT, "data/fixtures/regional-wave2/PROVENANCE.json"),
    ];
    const cleanReport = detector.runFullAudit({
      workspaceRoot: WORKSPACE_ROOT,
      manifestPaths: allManifestPaths,
    });
    assert.equal(cleanReport.status, "clean");
    assert.equal(cleanReport.alerts.length, 0);
    assert.equal(cleanReport.counts_by_classification.content_changed, 0);
    assert.equal(cleanReport.counts_by_classification.missing_baseline, 0);
    assert.equal(cleanReport.counts_by_classification.provenance_mismatch, 0);
    assert.equal(cleanReport.counts_by_classification.gate_changed, 0);
    assert.equal(
      cleanReport.counts_by_classification.unchanged,
      cleanReport.total_checked,
    );
    // Explicitly verify all 56 provenance fixtures across CN (18) + Global (22) + Regional W1 (8) + Regional W2 (8)
    const provAllReport = detector.verifyProvenanceManifests({
      workspaceRoot: WORKSPACE_ROOT,
      manifestPaths: allManifestPaths,
    });
    assert.equal(provAllReport.status, "clean");
    assert.equal(provAllReport.total_checked, 56);
    assert.equal(provAllReport.counts_by_classification.unchanged, 56);

    // 2b. Simulated snapshot hash change + missing baseline + source gate change
    const allSources = db.getSources();
    const mutatedSources = allSources.map((s) =>
      s.source_id === "CN_NPC"
        ? { ...s, operational_ingestion_gate: "permitted_open" as const }
        : s,
    );

    const existingSnapRow = db.db
      .prepare("SELECT * FROM acquisition_snapshots ORDER BY snapshot_id ASC LIMIT 1")
      .get() as Record<string, unknown>;
    const mutatedSnapshot = {
      snapshot_id: String(existingSnapRow.snapshot_id),
      source_id: String(existingSnapRow.source_id),
      source_url: String(existingSnapRow.source_url),
      final_url: String(existingSnapRow.final_url),
      retrieved_at: String(existingSnapRow.retrieved_at),
      http_status: 200,
      content_type: String(existingSnapRow.content_type),
      byte_length: Number(existingSnapRow.byte_length) + 7,
      sha256: "f".repeat(64),
      storage_ref: String(existingSnapRow.storage_ref),
      fixture_backed: true,
      rights_note: String(existingSnapRow.rights_note),
      license_url: null,
    };
    const untrackedSnapshot = {
      ...mutatedSnapshot,
      snapshot_id: "snap_untracked_new",
      storage_ref: "data/fixtures/untracked_new.json",
      sha256: "a".repeat(64),
    };

    const driftReport = detector.detectSnapshotDrift({
      snapshots: [mutatedSnapshot, untrackedSnapshot],
      sources: mutatedSources,
    });
    assert.equal(driftReport.status, "drift_detected");
    assert.equal(driftReport.counts_by_classification.content_changed, 1);
    assert.equal(driftReport.counts_by_classification.missing_baseline, 1);
    assert.equal(driftReport.counts_by_classification.gate_changed, 1);
    assert.ok(driftReport.alerts.some((a) => a.includes("[content_changed]")));
    assert.ok(driftReport.alerts.some((a) => a.includes("[missing_baseline]")));
    assert.ok(driftReport.alerts.some((a) => a.includes("[gate_changed]") && a.includes("CN_NPC")));

    // 2c. Provenance manifest mismatch in an isolated temp workspace
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "legal-mcp-drift-"));
    try {
      const fixtureFile = path.join(tempRoot, "sample.txt");
      fs.writeFileSync(fixtureFile, "altered legal text bytes", "utf8");
      const manifestFile = path.join(tempRoot, "PROVENANCE.json");
      fs.writeFileSync(
        manifestFile,
        JSON.stringify({
          fixtures: [
            {
              fixture_id: "tampered_sample",
              source_id: "UK_LEGISLATION",
              file_path: "sample.txt",
              byte_length: 24,
              sha256: "0".repeat(64),
            },
          ],
        }),
        "utf8",
      );

      const provReport = detector.verifyProvenanceManifests({
        workspaceRoot: tempRoot,
        manifestPaths: [manifestFile],
      });
      assert.equal(provReport.status, "drift_detected");
      assert.equal(provReport.counts_by_classification.provenance_mismatch, 1);
      assert.ok(
        provReport.alerts[0]?.includes("[provenance_mismatch]") &&
          provReport.alerts[0]?.includes("tampered_sample"),
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. InFlightDeduplicator & BoundedExecutor Tests
// ---------------------------------------------------------------------------

test("3a. InFlightDeduplicator coalesces 5 identical concurrent calls into 1 underlying execution and isolates partial aborts", async () => {
  const dedup = new InFlightDeduplicator<string, string>();
  let underlyingCalls = 0;

  let releaseCall!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseCall = resolve;
  });

  const task = async () => {
    underlyingCalls += 1;
    await gate;
    return `payload_${underlyingCalls}`;
  };

  const abortedCaller = new AbortController();
  const p1 = dedup.run("fetch:civil-code:1032", task);
  const p2 = dedup.run("fetch:civil-code:1032", task, abortedCaller.signal);
  const p3 = dedup.run("fetch:civil-code:1032", task);
  const p4 = dedup.run("fetch:civil-code:1032", task);
  const p5 = dedup.run("fetch:civil-code:1032", task);

  assert.equal(dedup.inFlightCount(), 1);

  // Abort one caller — the remaining 4 callers must still resolve cleanly
  abortedCaller.abort(new Error("caller 2 cancelled"));
  await assert.rejects(() => p2, /caller 2 cancelled/);

  releaseCall();
  const results = await Promise.all([p1, p3, p4, p5]);
  assert.deepEqual(results, ["payload_1", "payload_1", "payload_1", "payload_1"]);
  assert.equal(underlyingCalls, 1);
  assert.equal(dedup.inFlightCount(), 0);

  const metricsAfterCoalesce = dedup.getMetrics();
  assert.equal(metricsAfterCoalesce.started, 1);
  assert.equal(metricsAfterCoalesce.deduplicated, 4);
  assert.equal(metricsAfterCoalesce.succeeded, 1);
  assert.equal(metricsAfterCoalesce.cancelled, 1);

  // After settle, next call executes fresh
  const fresh = await dedup.run("fetch:civil-code:1032", async () => {
    underlyingCalls += 1;
    return `payload_${underlyingCalls}`;
  });
  assert.equal(fresh, "payload_2");
  assert.equal(underlyingCalls, 2);
});

test("3b. BoundedExecutor enforces maxConcurrency=2, honors queued AbortSignal, and records telemetry", async () => {
  const executor = new BoundedExecutor({
    maxConcurrency: 2,
    deduplicateByKey: true,
  });

  let active = 0;
  let maxObservedActive = 0;

  const jobs = Array.from({ length: 8 }, (_, i) => i);
  const out = await executor.map(jobs, async (item) => {
    active += 1;
    maxObservedActive = Math.max(maxObservedActive, active);
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    return item * 10;
  });

  assert.deepEqual(out, [0, 10, 20, 30, 40, 50, 60, 70]);
  assert.ok(
    maxObservedActive <= 2 && maxObservedActive >= 1,
    `Expected maxObservedActive in [1, 2], got ${maxObservedActive}`,
  );

  // Test queued AbortSignal cancellation while both slots are occupied
  let releaseBlockers!: () => void;
  const blocker = new Promise<void>((resolve) => {
    releaseBlockers = resolve;
  });

  const b1 = executor.execute(async () => {
    await blocker;
    return "b1";
  });
  const b2 = executor.execute(async () => {
    await blocker;
    return "b2";
  });

  const queuedAbort = new AbortController();
  const queuedTask = executor.execute(
    async () => "should_not_run",
    { signal: queuedAbort.signal },
  );
  queuedAbort.abort(new Error("queued waiter cancelled"));

  await assert.rejects(() => queuedTask, /queued waiter cancelled/);
  releaseBlockers();
  assert.deepEqual(await Promise.all([b1, b2]), ["b1", "b2"]);

  const metrics = executor.getMetrics();
  assert.equal(metrics.max_concurrency, 2);
  assert.equal(metrics.started, 10);
  assert.equal(metrics.succeeded, 10);
  assert.equal(metrics.cancelled, 1);
  assert.equal(metrics.failed, 0);
  assert.equal(metrics.active, 0);
  assert.equal(metrics.queued, 0);
});

// ---------------------------------------------------------------------------
// 4. Full Clean-Client E2E Vertical Slice over Real MCP v2 stdio (dist/cli.js + 30 adapters)
// ---------------------------------------------------------------------------

test("4. Clean-client E2E vertical slice over compiled dist/cli.js stdio with all 30 adapters wired", async () => {
  assert.ok(
    fs.existsSync(COMPILED_CLI_PATH),
    `Compiled CLI not found at ${COMPILED_CLI_PATH}; run "npm run build" first.`,
  );

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      COMPILED_CLI_PATH,
      "--transport",
      "stdio",
      "--db",
      ":memory:",
      "--adapter-mode",
      "fixture",
    ],
    cwd: WORKSPACE_ROOT,
    stderr: "pipe",
  });

  const client = new Client({
    name: "clean-client-stdio-e2e",
    version: "1.0.0",
  });

  try {
    await client.connect(transport);

    // Confirm all 10 tools registered
    const toolsList = await client.listTools();
    assert.equal(toolsList.tools.length, 10);

    // 4.1 legal_capabilities — confirms 41 registered sources + honest CN/global/regional gates
    const capRes = await client.callTool({
      name: "legal_capabilities",
      arguments: { include_discovered: true },
    });
    assert.equal(capRes.isError, undefined);
    const cap = LegalCapabilitiesOutputSchema.parse(capRes.structuredContent);
    assert.equal(cap.total_registered_sources, 41);
    assert.equal(cap.counts_by_lifecycle_status.live_probe_passed, 24);
    assert.equal(cap.counts_by_lifecycle_status.adapter_implemented, 3);
    assert.equal(cap.counts_by_lifecycle_status.access_blocked, 7);
    assert.equal(cap.counts_by_lifecycle_status.documentation_reviewed, 5);
    assert.equal(cap.counts_by_lifecycle_status.discovered, 2);

    const cnNpc = cap.returned_sources.find((s) => s.source_id === "CN_NPC");
    assert.equal(cnNpc?.operational_ingestion_gate, "restricted_by_robots_txt");
    const cnSpc = cap.returned_sources.find((s) => s.source_id === "CN_SPC_CASE_LIBRARY");
    assert.equal(cnSpc?.lifecycle_status, "access_blocked");
    const auFrl = cap.returned_sources.find((s) => s.source_id === "AU_FRL");
    assert.equal(auFrl?.lifecycle_status, "live_probe_passed");
    const africanlii = cap.returned_sources.find((s) => s.source_id === "AF_AFRICANLII");
    assert.equal(africanlii?.lifecycle_status, "documentation_reviewed");
    assert.equal(africanlii?.operational_ingestion_gate, "restricted_by_robots_txt");
    const nzPco = cap.returned_sources.find((s) => s.source_id === "NZ_PCO_LEGISLATION");
    assert.equal(nzPco?.lifecycle_status, "access_blocked");
    assert.equal(nzPco?.operational_ingestion_gate, "permitted_with_api_key");

    // 4.2 legal_search — Chinese + English + federated coverage reporting
    const cnSearchRes = await client.callTool({
      name: "legal_search",
      arguments: {
        query: "民法典 隐私权",
        jurisdictions: ["cn-mainland"],
        limit: 10,
      },
    });
    const cnSearch = LegalSearchOutputSchema.parse(cnSearchRes.structuredContent);
    assert.ok(cnSearch.items.length >= 1, "Expected Chinese search hits for 民法典 隐私权");
    const art1032Hit = cnSearch.items.find((h) => h.anchor === "第一千零三十二条");
    assert.ok(art1032Hit, "Expected Civil Code Art. 1032 hit");
    assert.ok(
      cnSearch.coverage.sources_searched.length >= 2,
      "Expected federated adapters to participate in search coverage",
    );
    assert.ok(
      cnSearch.coverage.sources_not_searched.some(
        (s) => s.source_id === "CN_SPC_CASE_LIBRARY",
      ),
      "Expected blocked CN_SPC_CASE_LIBRARY reported honestly in sources_not_searched",
    );

    const enSearchRes = await client.callTool({
      name: "legal_search",
      arguments: {
        query: "Data Protection",
        jurisdictions: ["uk-national", "eu-union"],
        limit: 10,
      },
    });
    const enSearch = LegalSearchOutputSchema.parse(enSearchRes.structuredContent);
    assert.ok(enSearch.items.length >= 1, "Expected English search hits for Data Protection");
    assert.ok(
      enSearch.items.some((h) => h.source_id === "UK_LEGISLATION"),
      "Expected UK_LEGISLATION hit in federated English search",
    );

    // 4.3 legal_fetch — original passage with anchor & official URL
    const fetchRes = await client.callTool({
      name: "legal_fetch",
      arguments: { fragment_id: art1032Hit.fragment_id },
    });
    const fetched = LegalFetchOutputSchema.parse(fetchRes.structuredContent);
    assert.equal(fetched.found, true);
    assert.equal(fetched.passages.length, 1);
    assert.equal(fetched.passages[0]!.anchor, "第一千零三十二条");
    assert.ok(fetched.passages[0]!.original_text.includes("自然人享有隐私权"));
    assert.ok(fetched.passages[0]!.official_url?.startsWith("https://"));
    assert.match(fetched.passages[0]!.snapshot_hash, /^[a-f0-9]{64}$/);

    // 4.4 legal_resolve_citation — unique Civil Code + ambiguous 戒毒条例 第四条
    const uniqueRes = await client.callTool({
      name: "legal_resolve_citation",
      arguments: { citation_text: "《中华人民共和国民法典》第一千零三十二条" },
    });
    const uniqueResolved = LegalResolveCitationOutputSchema.parse(uniqueRes.structuredContent);
    assert.equal(uniqueResolved.resolution_status, "unique");
    assert.equal(uniqueResolved.candidates[0]!.anchor, "第一千零三十二条");

    const ambigRes = await client.callTool({
      name: "legal_resolve_citation",
      arguments: { citation_text: "戒毒条例 第四条" },
    });
    const ambigResolved = LegalResolveCitationOutputSchema.parse(ambigRes.structuredContent);
    assert.equal(ambigResolved.resolution_status, "ambiguous");
    assert.ok(ambigResolved.candidates.length >= 2);
    const jieduWorkId = ambigResolved.candidates[0]!.work_id;

    // 4.5 legal_verify_citations — real verbatim quote + fabricated citation + 6-axis separation
    const verifyRes = await client.callTool({
      name: "legal_verify_citations",
      arguments: {
        items: [
          {
            item_id: "real_quote",
            citation_text: "《中华人民共和国民法典》第一千零三十二条",
            quoted_text: "自然人享有隐私权。",
          },
          {
            item_id: "fake_cite",
            citation_text: "《虚构的宇宙数据法》第九百九十九条",
            quoted_text: "任何组织不得在火星存储数据。",
          },
        ],
      },
    });
    const verified = LegalVerifyCitationsOutputSchema.parse(verifyRes.structuredContent);
    const realItem = verified.results.find((r) => r.item_id === "real_quote")!;
    const fakeItem = verified.results.find((r) => r.item_id === "fake_cite")!;

    assert.equal(realItem.citation_resolved.status, "verified");
    assert.equal(realItem.quotation_matches_recorded_text.status, "verified");
    assert.equal(realItem.proposition_supported.status, "not_assessed");
    assert.equal(realItem.applicability_to_facts.status, "not_determined");

    assert.equal(fakeItem.citation_resolved.status, "unresolved");
    assert.equal(fakeItem.proposition_supported.status, "not_assessed");
    assert.equal(fakeItem.applicability_to_facts.status, "not_determined");

    // 4.6 legal_history & legal_compare_versions — 戒毒条例 2011 vs 2026
    const histRes = await client.callTool({
      name: "legal_history",
      arguments: { work_id: jieduWorkId, requested_date: "2015-01-01" },
    });
    const history = LegalHistoryOutputSchema.parse(histRes.structuredContent);
    assert.equal(history.versions.length, 3);
    const v2011 = history.versions.find((v) => v.publisher_version_id === "1146");
    const v2026 = history.versions.find((v) => v.publisher_version_id === "1852");
    assert.ok(v2011 && v2026, "Expected 2011 (LawID 1146) and 2026 (LawID 1852) versions");

    const cmpRes = await client.callTool({
      name: "legal_compare_versions",
      arguments: {
        work_id: jieduWorkId,
        base_version_id: v2011.version_id,
        target_version_id: v2026.version_id,
      },
    });
    const compared = LegalCompareVersionsOutputSchema.parse(cmpRes.structuredContent);
    assert.ok(compared.chunks.length >= 1);
    assert.ok(compared.chunks.some((c) => c.change_kind === "modified"));
    assert.ok(compared.legal_effect_disclaimer.length > 10);

    // 4.7 legal_treaty_status — VCLT 1969 XXIII-1
    const treatyRes = await client.callTool({
      name: "legal_treaty_status",
      arguments: {
        treaty_query_or_id: "XXIII-1",
        include_reservations: true,
      },
    });
    const treaty = LegalTreatyStatusOutputSchema.parse(treatyRes.structuredContent);
    assert.equal(treaty.found, true);
    assert.equal(treaty.mtdsg_no, "XXIII-1");
    assert.ok(treaty.participants.length >= 1);
    assert.ok(treaty.fields_retrieved.length >= 3);

    // 4.8 legal_build_evidence_pack — reproducible package with SHA-256 hashes & disclaimers
    const packRes = await client.callTool({
      name: "legal_build_evidence_pack",
      arguments: {
        query_or_topic: "隐私权保护",
        jurisdictions: ["cn-mainland"],
        fragment_ids: [art1032Hit.fragment_id],
        include_search_hits: false,
      },
    });
    const pack = EvidencePackageSchema.parse(packRes.structuredContent);
    assert.match(pack.reproducibility_hash, /^[a-f0-9]{64}$/);
    assert.equal(pack.passages.length, 1);
    assert.equal(pack.passages[0]!.fragment_id, art1032Hit.fragment_id);
    assert.ok(pack.warnings.length >= 1);

    // 4.9 resources/list, 4 resource templates & prompts/list (9 prompts: 4 core + 5 law-firm)
    const resourcesList = await client.listResources();
    assert.ok(
      resourcesList.resources.some((r) => r.uri === "legal://capabilities/matrix"),
      "Expected static resource legal://capabilities/matrix",
    );
    assert.ok(
      resourcesList.resources.some((r) => r.uri === "legal://playbooks/index"),
      "Expected static resource legal://playbooks/index",
    );
    const templatesList = await client.listResourceTemplates();
    assert.equal(templatesList.resourceTemplates.length, 4);

    const matrixRead = await client.readResource({
      uri: "legal://capabilities/matrix",
    });
    const matrixJson = JSON.parse(
      (matrixRead.contents[0] as { text: string }).text,
    ) as { total_sources: number };
    assert.equal(matrixJson.total_sources, 41);

    const promptsList = await client.listPrompts();
    assert.equal(promptsList.prompts.length, 9);
    assert.deepEqual(
      promptsList.prompts.map((p) => p.name).sort(),
      [
        "case_research",
        "contract_clause_review",
        "cross_jurisdiction_comparison",
        "dispute_evidence_strategy",
        "historical_law_research",
        "law_firm_legal_opinion",
        "legal_aid_action_plan",
        "regulatory_risk_assessment",
        "treaty_status_research",
      ],
    );
  } finally {
    await client.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Streamable HTTP E2E Check (Real Loopback TCP + Sandbox Web-Standard Fallback)
// ---------------------------------------------------------------------------

test("5. Streamable HTTP E2E with all 30 adapters wired (real loopback HTTP when permitted, Web Standard handler fallback in socket-restricted sandbox)", async () => {
  const { db, searchAdapter } = createSeededDb();
  const adapters = createAllAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  }).all;
  assert.equal(adapters.length, 30);

  const serverOptions = {
    db,
    searchAdapter,
    adapters,
    enableLiveAdapters: true,
  };

  const runClientVerification = async (client: Client) => {
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 10);

    const capRes = await client.callTool({
      name: "legal_capabilities",
      arguments: { include_discovered: true },
    });
    const cap = LegalCapabilitiesOutputSchema.parse(capRes.structuredContent);
    assert.equal(cap.total_registered_sources, 41);

    const searchRes = await client.callTool({
      name: "legal_search",
      arguments: {
        query: "Data Protection",
        jurisdictions: ["uk-national"],
        limit: 5,
      },
    });
    const searchOut = LegalSearchOutputSchema.parse(searchRes.structuredContent);
    assert.ok(searchOut.items.length >= 1);
    assert.ok(searchOut.coverage.sources_searched.includes("UK_LEGISLATION"));

    const treatyRes = await client.callTool({
      name: "legal_treaty_status",
      arguments: { treaty_query_or_id: "VCLT 1969" },
    });
    const treatyOut = LegalTreatyStatusOutputSchema.parse(treatyRes.structuredContent);
    assert.equal(treatyOut.found, true);
    assert.equal(treatyOut.mtdsg_no, "XXIII-1");
  };

  try {
    const bearerSecret = "ops-e2e-streamable-http-token";
    let loopbackVerified = false;
    let httpHandle: Awaited<ReturnType<typeof startHttpServer>> | null = null;

    try {
      httpHandle = await startHttpServer({
        ...serverOptions,
        host: "127.0.0.1",
        port: 0,
        bearerToken: bearerSecret,
      });

      const healthRes = await fetch(httpHandle.healthUrl);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as {
        status: string;
        auth_required: boolean;
      };
      assert.equal(health.status, "ok");
      assert.equal(health.auth_required, true);

      const unauthRes = await fetch(httpHandle.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(unauthRes.status, 401);

      const client = new Client({
        name: "clean-client-http-loopback-e2e",
        version: "1.0.0",
      });
      const transport = new StreamableHTTPClientTransport(new URL(httpHandle.url), {
        requestInit: {
          headers: {
            authorization: `Bearer ${bearerSecret}`,
          },
        },
      });
      try {
        await client.connect(transport);
        await runClientVerification(client);
        loopbackVerified = true;
      } finally {
        await client.close();
      }
    } catch (err) {
      if (!isSandboxLoopbackError(err)) {
        throw err;
      }
    } finally {
      if (httpHandle) {
        await httpHandle.close();
      }
    }

    if (!loopbackVerified) {
      // Sandbox-safe fallback: drives real StreamableHTTPClientTransport directly into
      // real Web Standard createMcpHandler Request/Response without TCP loopback connect.
      const mcpHandler = createMcpHandler(() => createLegalMcpServer(serverOptions));
      const client = new Client({
        name: "clean-client-http-webstandard-e2e",
        version: "1.0.0",
      });
      const transport = new StreamableHTTPClientTransport(
        new URL("http://127.0.0.1:3333/mcp"),
        {
          fetch: async (input, init) => {
            const req = input instanceof Request ? input : new Request(input, init);
            return mcpHandler.fetch(req);
          },
        },
      );
      try {
        await client.connect(transport);
        await runClientVerification(client);
      } finally {
        await client.close();
        await mcpHandler.close();
      }
    }
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Out-of-Repo Working Directory Clean-Client Regression Test (F-01 from T080)
// ---------------------------------------------------------------------------

test("6. Clean-client stdio launch succeeds from outside repo root (os.tmpdir() cwd regression for F-01)", async () => {
  assert.ok(
    fs.existsSync(COMPILED_CLI_PATH),
    `Compiled CLI not found at ${COMPILED_CLI_PATH}; run "npm run build" first.`,
  );

  const externalCwd = fs.mkdtempSync(path.join(os.tmpdir(), "law-mcp-ext-cwd-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      COMPILED_CLI_PATH,
      "--transport",
      "stdio",
      "--db",
      ":memory:",
      "--adapter-mode",
      "fixture",
    ],
    cwd: externalCwd,
    stderr: "pipe",
  });

  const client = new Client({
    name: "clean-client-external-cwd-e2e",
    version: "1.0.0",
  });

  try {
    await client.connect(transport);

    const capRes = await client.callTool({
      name: "legal_capabilities",
      arguments: { include_discovered: true },
    });
    assert.equal(capRes.isError, undefined);
    const cap = LegalCapabilitiesOutputSchema.parse(capRes.structuredContent);
    assert.equal(cap.total_registered_sources, 41);

    const searchRes = await client.callTool({
      name: "legal_search",
      arguments: { query: "民法典 隐私权", limit: 5 },
    });
    assert.equal(searchRes.isError, undefined);
    const searchOut = LegalSearchOutputSchema.parse(searchRes.structuredContent);
    assert.ok(searchOut.items.length >= 1);
  } finally {
    await client.close();
    fs.rmSync(externalCwd, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Alice Lex (alex) Compiled CLI Direct Surface: playbooks, skills & install-skills
// ---------------------------------------------------------------------------

test("7. Compiled dist/cli.js exposes Alice Lex (alex) playbooks, skills list/validate, and install-skills --dry-run with zero MCP server needed", () => {
  assert.ok(
    fs.existsSync(COMPILED_CLI_PATH),
    `Compiled CLI not found at ${COMPILED_CLI_PATH}; run "npm run build" first.`,
  );

  // 7a. playbooks index + specific playbook
  const playbooksRaw = execFileSync(
    process.execPath,
    [COMPILED_CLI_PATH, "playbooks", "--json"],
    { encoding: "utf8", cwd: WORKSPACE_ROOT },
  );
  const playbooksIndex = JSON.parse(playbooksRaw) as {
    total_playbooks: number;
    playbooks: Array<{ playbook_id: string }>;
  };
  assert.equal(playbooksIndex.total_playbooks, 5);
  assert.equal(playbooksIndex.playbooks.length, 5);

  const singleRaw = execFileSync(
    process.execPath,
    [COMPILED_CLI_PATH, "playbooks", "law-firm-memo", "--json"],
    { encoding: "utf8", cwd: WORKSPACE_ROOT },
  );
  const singlePlaybook = JSON.parse(singleRaw) as {
    playbook_id: string;
    prompt_name: string;
  };
  assert.equal(singlePlaybook.playbook_id, "law-firm-memo");
  assert.equal(singlePlaybook.prompt_name, "law_firm_legal_opinion");

  // 7b. skills list + skills validate across all 15 L1-L5 Project B skills
  const skillsListRaw = execFileSync(
    process.execPath,
    [COMPILED_CLI_PATH, "skills", "list", "--json"],
    { encoding: "utf8", cwd: WORKSPACE_ROOT },
  );
  const skillsList = JSON.parse(skillsListRaw) as {
    total_skills: number;
    roadmap_total: number;
    by_tier: Record<string, number>;
  };
  assert.equal(skillsList.total_skills, 15);
  assert.equal(skillsList.roadmap_total, 44);
  assert.deepEqual(skillsList.by_tier, { L1: 5, L2: 2, L3: 3, L4: 4, L5: 1 });

  const skillsValRaw = execFileSync(
    process.execPath,
    [COMPILED_CLI_PATH, "skills", "validate", "--json"],
    { encoding: "utf8", cwd: WORKSPACE_ROOT },
  );
  const skillsVal = JSON.parse(skillsValRaw) as {
    passed: boolean;
    skills_checked: number;
    valid_skills: number;
    issues: unknown[];
  };
  assert.equal(skillsVal.passed, true);
  assert.equal(skillsVal.skills_checked, 15);
  assert.equal(skillsVal.valid_skills, 15);
  assert.equal(skillsVal.issues.length, 0);

  // 7c. install-skills --target codex --dry-run --json
  const installDryRaw = execFileSync(
    process.execPath,
    [
      COMPILED_CLI_PATH,
      "install-skills",
      "--target",
      "codex",
      "--dry-run",
      "--json",
    ],
    { encoding: "utf8", cwd: WORKSPACE_ROOT },
  );
  const installDry = JSON.parse(installDryRaw) as {
    mode: string;
    target_kind: string;
    discovered_count: number;
    installed_count: number;
  };
  assert.equal(installDry.mode, "dry_run");
  assert.equal(installDry.target_kind, "codex");
  assert.equal(installDry.discovered_count, 15);
  assert.equal(installDry.installed_count, 0);
});
