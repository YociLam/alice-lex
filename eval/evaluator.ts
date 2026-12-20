import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createAllAdapters } from "../src/adapters/index.js";
import {
  EvidencePackageSchema,
  type LegalCapabilitiesOutput,
  LegalCapabilitiesOutputSchema,
  type LegalCompareVersionsOutput,
  LegalCompareVersionsOutputSchema,
  type LegalFetchOutput,
  LegalFetchOutputSchema,
  type LegalHistoryOutput,
  LegalHistoryOutputSchema,
  type LegalRelatedOutput,
  LegalRelatedOutputSchema,
  type LegalResolveCitationOutput,
  LegalResolveCitationOutputSchema,
  type LegalSearchHit,
  type LegalSearchOutput,
  LegalSearchOutputSchema,
  type LegalTreatyStatusOutput,
  LegalTreatyStatusOutputSchema,
  type LegalVerifyCitationsOutput,
  LegalVerifyCitationsOutputSchema,
  type SourceAdapter,
  type SourceRecord,
} from "../src/contracts/index.js";
import {
  FederatedQueryPlanner,
  canonicalizeAnchorKey,
  compareQuotation,
} from "../src/core/index.js";
import { createLegalMcpServer } from "../src/mcp/index.js";
import {
  type DatabaseTableCounts,
  LegalDatabase,
  NORMALIZATION_VERSION,
  SqliteDualFtsSearchAdapter,
  deterministicId,
  loadPhase0Fixtures,
  normalizeLegalText,
  sha256Hex,
} from "../src/storage/index.js";
import { fetchWithSnapshot } from "../src/adapters/global/http-client.js";
import type { LiveSmokeSuiteReport } from "./live-smoke.js";

// ---------------------------------------------------------------------------
// Types for Gold Evaluation Dataset & Results
// ---------------------------------------------------------------------------

export type GoldCategory =
  | "exact_citation_lookup"
  | "topic_search_multilingual"
  | "historical_versions_and_coverage"
  | "cases_treaties_scholarship"
  | "adversarial_edge_and_isolation";

export type EvalRole =
  | "retrieval"
  | "verification"
  | "lookup"
  | "temporal"
  | "structured_domain"
  | "adversarial_safety"
  | "operational_guardrail";

export interface GoldExpectedBehavior {
  description: string;
  resolution_status?: "unique" | "ambiguous" | "unresolved";
  citation_status?: string;
  quotation_status?: string;
  version_status?: string;
  authenticity_status?: string;
  forbid_verified?: boolean;
  forbid_quotation_verified?: boolean;
  forbid_version_verified?: boolean;
  expect_found?: boolean;
  text_must_contain?: string[];
  text_must_not_contain?: string[];
  required_anchors?: string[];
  min_hits?: number;
  exclude_snippet_substrings?: string[];
  expect_empty_items?: boolean;
  expect_unsupported?: boolean;
  expected_matched_version_id?: string | null;
  expected_history_mode?: string;
  require_caveat_substring?: string;
  require_temporal_caveat?: boolean;
  require_unsupported_filter?: boolean;
  require_unsupported_filter_name?: string;
  expect_modified_anchor?: string;
  require_legal_effect_disclaimer?: boolean;
  min_relations?: number;
  expected_graph_completeness?: string;
  required_relation_type?: string;
  required_relation_targets?: string[];
  expect_decision_date_non_null?: boolean;
  expect_published_date_null?: boolean;
  expected_entry_into_force?: string;
  expected_parties_count?: number;
  expected_signatories_count?: number;
  expected_participants?: Array<{
    name: string;
    signature_date?: string;
    ratification_date?: string;
    accession_date?: string;
    succession_date?: string;
    has_reservations?: boolean;
  }>;
  expected_participant_count?: number;
  require_warning_substring?: string;
  require_missing_field?: string;
  expected_scholarship_status?: string;
  expected_oa_status_raw?: string;
  expect_full_text_url_null?: boolean;
  expect_full_text_url_non_null?: boolean;
  require_partial?: boolean;
  require_not_searched_sources?: string[];
  expect_private_hit?: boolean;
  expect_public_leak_count?: number;
  expect_external_adapter_calls?: number;
}

export interface GoldQueryItem {
  id: string;
  category: GoldCategory;
  eval_role: EvalRole;
  jurisdiction: string;
  language: "zh" | "en" | "ja" | "de" | "fr" | "pt" | "es" | "ko";
  tool: string;
  query_or_payload: Record<string, unknown>;
  gold_sources: string[];
  gold_work_ids?: string[];
  gold_version_ids?: string[];
  gold_anchors?: string[];
  expected_behavior: GoldExpectedBehavior;
  reviewed_on: string;
  reviewer_basis: string;
}

export interface GoldDatasetFile {
  schema_version: string;
  benchmark_name: string;
  reviewed_on: string;
  corpus_basis: string;
  bucket_requirements: Record<string, string>;
  queries: GoldQueryItem[];
}

export interface RetrievalMetricsBucket {
  query_count: number;
  recall_at_1: number;
  recall_at_5: number;
  recall_at_10: number;
  mrr: number;
}

export interface RetrievalEvaluationSummary {
  mode: "federated_mcp_with_fixture_adapters" | "local_dual_fts5_only";
  overall: RetrievalMetricsBucket;
  by_language: Record<string, RetrievalMetricsBucket>;
  by_jurisdiction: Record<string, RetrievalMetricsBucket>;
  per_query: Array<{
    id: string;
    language: string;
    jurisdiction: string;
    query: string;
    first_relevant_rank: number | null;
    total_hits: number;
    passed: boolean;
  }>;
}

export interface VerificationEvaluationSummary {
  positive_items_tested: number;
  positive_items_verified: number;
  positive_quote_norm_v1_recheck_passed: number;
  corrupted_quotation_items_tested: number;
  corrupted_quotation_mismatch_detected: number;
  adversarial_trap_items_tested: number;
  adversarial_false_verified_count: number;
  axis5_not_assessed_compliance_rate: number;
  axis6_not_determined_compliance_rate: number;
}

export interface ReleaseBlockingCheckResult {
  check_number: number;
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  metrics: Record<string, number | string | boolean>;
}

export interface LatencyStats {
  bucket: string;
  description: string;
  iterations: number;
  warmup_iterations: number;
  min_ms: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  mean_ms: number;
}

export interface HardwareAndCorpusProfile {
  cpu_model: string;
  cpu_cores: number;
  arch: string;
  platform: string;
  os_release: string;
  total_memory_gb: number;
  node_version: string;
  corpus_counts: DatabaseTableCounts;
  fixture_adapters_count: number;
}

export interface QueryOutcome {
  id: string;
  category: GoldCategory;
  eval_role: EvalRole;
  jurisdiction: string;
  language: string;
  tool: string;
  passed: boolean;
  failure_reasons: string[];
  latency_ms: number;
}

export interface DeterministicEvaluationReport {
  schema_version: string;
  benchmark_name: string;
  evaluated_at: string;
  dataset_summary: {
    total_queries: number;
    reviewed_on: string;
    counts_by_category: Record<GoldCategory, number>;
    counts_by_language: Record<string, number>;
    counts_by_jurisdiction: Record<string, number>;
  };
  query_pass_summary: {
    total: number;
    passed: number;
    failed: number;
    pass_rate: number;
    failed_ids: string[];
  };
  retrieval_metrics: RetrievalEvaluationSummary;
  local_only_retrieval_comparison: RetrievalEvaluationSummary;
  verification_metrics: VerificationEvaluationSummary;
  release_blocking_checks: ReleaseBlockingCheckResult[];
  all_release_checks_passed: boolean;
  latency_benchmarks: LatencyStats[];
  hardware_and_corpus: HardwareAndCorpusProfile;
  per_query_outcomes: QueryOutcome[];
}

export interface RunEvaluationOptions {
  workspaceRoot?: string;
  datasetPath?: string;
  latencyIterations?: number;
}

// ---------------------------------------------------------------------------
// Dataset Loading & Validation
// ---------------------------------------------------------------------------

export const MINIMUM_BUCKET_COUNTS: Record<GoldCategory, number> = {
  exact_citation_lookup: 27,
  topic_search_multilingual: 34,
  historical_versions_and_coverage: 22,
  cases_treaties_scholarship: 18,
  adversarial_edge_and_isolation: 24,
};

export function loadGoldDataset(
  datasetPath?: string,
  workspaceRoot: string = process.cwd(),
): GoldDatasetFile {
  const resolved =
    datasetPath ?? path.join(workspaceRoot, "eval", "gold-queries-v1.json");
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8")) as GoldDatasetFile;

  if (!Array.isArray(raw.queries) || raw.queries.length < 135) {
    throw new Error(
      `Gold dataset must contain >= 135 queries; found ${raw.queries?.length ?? 0}`,
    );
  }

  const seenIds = new Set<string>();
  const counts: Record<GoldCategory, number> = {
    exact_citation_lookup: 0,
    topic_search_multilingual: 0,
    historical_versions_and_coverage: 0,
    cases_treaties_scholarship: 0,
    adversarial_edge_and_isolation: 0,
  };

  for (const q of raw.queries) {
    if (!q.id || seenIds.has(q.id)) {
      throw new Error(`Invalid or duplicate gold query id: "${q.id}"`);
    }
    seenIds.add(q.id);
    if (!(q.category in counts)) {
      throw new Error(`Unknown gold query category "${q.category}" on ${q.id}`);
    }
    counts[q.category] += 1;
    if (!q.jurisdiction || !q.language || !q.tool || !q.query_or_payload) {
      throw new Error(`Missing required query fields on ${q.id}`);
    }
    if (!Array.isArray(q.gold_sources)) {
      throw new Error(`gold_sources must be an array on ${q.id}`);
    }
    if (!q.expected_behavior?.description) {
      throw new Error(`expected_behavior.description required on ${q.id}`);
    }
    if (q.reviewed_on !== "2026-12-20" || !q.reviewer_basis) {
      throw new Error(`reviewed_on ("2026-12-20") and reviewer_basis required on ${q.id}`);
    }
  }

  for (const [cat, minCount] of Object.entries(MINIMUM_BUCKET_COUNTS) as Array<
    [GoldCategory, number]
  >) {
    if (counts[cat] < minCount) {
      throw new Error(
        `Gold bucket "${cat}" has ${counts[cat]} queries, below minimum ${minCount}`,
      );
    }
  }

  return raw;
}

// ---------------------------------------------------------------------------
// Helpers: Statistics, MCP Connection, Mock Fault Adapters, Private Fixture
// ---------------------------------------------------------------------------

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function computeLatencyStats(
  bucket: string,
  description: string,
  samplesMs: number[],
  warmupIterations: number,
): LatencyStats {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    bucket,
    description,
    iterations: sorted.length,
    warmup_iterations: warmupIterations,
    min_ms: round3(sorted[0] ?? 0),
    p50_ms: round3(percentile(sorted, 50)),
    p95_ms: round3(percentile(sorted, 95)),
    max_ms: round3(sorted[sorted.length - 1] ?? 0),
    mean_ms: round3(sorted.length > 0 ? sum / sorted.length : 0),
  };
}

function makeMockSourceRecord(sourceId: string): SourceRecord {
  return {
    source_id: sourceId,
    name: `Mock Fault Adapter ${sourceId}`,
    region: "Global",
    jurisdiction_id: "global-multi",
    jurisdiction_label: "Global",
    jurisdiction_scope: "global",
    publisher_kind: "official_api",
    publisher_name: "Eval Harness",
    corpus_focus: "Fault-injection test",
    source_url: "https://example.invalid/legal",
    documentation_url: "https://example.invalid/docs",
    priority: "P2",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "permitted_open",
    probe_date: "2026-12-20",
    probe_evidence_ref: "eval-harness",
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "yes",
      metadata: "yes",
      full_text: "yes",
      anchors: "yes",
      languages: ["en"],
      translation_semantics: "original_authoritative",
      history_mode: "unknown",
      date_semantics: "unknown",
      legislative_status: "unknown",
      citations: "no",
      freshness_updates: "none",
      authentication: "none",
      rights: {
        license_evidence_url: "https://example.invalid/license",
        text_rights: "Synthetic test fixture",
        database_rights: "Not applicable (mock)",
        editorial_rights: "Not applicable (mock)",
        robots_txt_policy: "allowed",
      },
      observed_coverage_dates: { from: null, to: null, note: "mock" },
      tested_doc_types: ["other"],
      caveats: [],
    },
  };
}

function createFaultInjectionAdapters(): SourceAdapter[] {
  const timeoutAdapter: SourceAdapter = {
    sourceId: "MOCK_TIMEOUT_SOURCE",
    capabilities: () => makeMockSourceRecord("MOCK_TIMEOUT_SOURCE"),
    complianceGate: () => ({
      source_id: "MOCK_TIMEOUT_SOURCE",
      gate: "permitted_open",
      live_requests_allowed: true,
      fixture_fallback_allowed: false,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: "Permitted mock timeout adapter",
    }),
    search: (_q, signal) =>
      new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Simulated slow upstream")), 5000);
        timer.unref?.();
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(signal.reason ?? new Error("Aborted on timeout"));
          },
          { once: true },
        );
      }),
    fetch: async () => ({
      source_id: "MOCK_TIMEOUT_SOURCE",
      found: false,
      work: null,
      version: null,
      renditions: [],
      fragments: [],
      snapshots: [],
      warnings: [],
      fixture_backed: false,
    }),
    healthCheck: async () => ({
      source_id: "MOCK_TIMEOUT_SOURCE",
      lifecycle_status: "adapter_implemented",
      operational_ingestion_gate: "permitted_open",
      status: "degraded",
      checked_at: new Date().toISOString(),
      latency_ms: null,
      detail: "Simulated timeout source",
    }),
  };

  const errorAdapter: SourceAdapter = {
    sourceId: "MOCK_ERROR_SOURCE",
    capabilities: () => makeMockSourceRecord("MOCK_ERROR_SOURCE"),
    complianceGate: () => ({
      source_id: "MOCK_ERROR_SOURCE",
      gate: "permitted_open",
      live_requests_allowed: true,
      fixture_fallback_allowed: false,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: "Permitted mock failing adapter",
    }),
    search: async () => {
      throw new Error("Simulated HTTP 503 upstream failure");
    },
    fetch: async () => ({
      source_id: "MOCK_ERROR_SOURCE",
      found: false,
      work: null,
      version: null,
      renditions: [],
      fragments: [],
      snapshots: [],
      warnings: [],
      fixture_backed: false,
    }),
    healthCheck: async () => ({
      source_id: "MOCK_ERROR_SOURCE",
      lifecycle_status: "adapter_implemented",
      operational_ingestion_gate: "permitted_open",
      status: "degraded",
      checked_at: new Date().toISOString(),
      latency_ms: 1,
      detail: "Simulated error source",
    }),
  };

  return [timeoutAdapter, errorAdapter];
}

function seedPrivateMatterDocument(
  db: LegalDatabase,
  searchAdapter: SqliteDualFtsSearchAdapter,
  workspaceScope: `private:${string}`,
  secretToken: string,
): { workId: string; fragmentId: string } {
  const workId = deterministicId("work", workspaceScope, secretToken);
  const versionId = deterministicId("ver", workId, "v1");
  const renditionId = deterministicId("ren", versionId, "en");
  const fragmentId = deterministicId("frag", renditionId, "clause-1");
  const rawText = `Confidential Client Matter Clause 1: ${secretToken} — strictly restricted to ${workspaceScope}.`;
  const hash = sha256Hex(rawText);

  db.transaction(() => {
    db.upsertSnapshot({
      snapshot_id: deterministicId("snap", "UK_LEGISLATION", workspaceScope, hash),
      source_id: "UK_LEGISLATION",
      source_url: `workspace://${workspaceScope}/memo.txt`,
      final_url: `workspace://${workspaceScope}/memo.txt`,
      retrieved_at: "2026-12-20T00:00:00Z",
      http_status: 200,
      content_type: "text/plain",
      byte_length: Buffer.byteLength(rawText, "utf8"),
      sha256: hash,
      storage_ref: `memory://${workspaceScope}/memo.txt`,
      fixture_backed: true,
      rights_note: "Synthetic private matter fixture for workspace isolation evaluation",
      license_url: null,
    });
    db.upsertWork({
      work_id: workId,
      jurisdiction_id: "uk-national",
      issuing_body: "Client Confidential Workspace",
      document_kind: "other",
      authority_level: "unknown",
      authority_evidence: "Private workspace evaluation fixture",
      publisher_identifiers: { matter_code: secretToken },
      canonical_title: `Confidential Memo (${secretToken})`,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: "UK_LEGISLATION",
      official_url: null,
    });
    db.upsertVersion({
      version_id: versionId,
      work_id: workId,
      version_label: "Draft 1",
      publisher_version_id: null,
      enacted_date: null,
      published_date: "2026-12-20",
      effective_from: "2026-12-20",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-20T00:00:00Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "user_workspace",
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: "2026-12-20",
        to: null,
        complete: true,
        note: "Private workspace fixture",
      },
    });
    db.upsertRendition({
      rendition_id: renditionId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: null,
      content_type: "text/plain",
    });
    db.upsertFragment({
      fragment_id: fragmentId,
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: "clause-1",
      parent_headings: ["Confidential Memo"],
      sequence_index: 0,
      original_text: rawText,
      normalized_text: normalizeLegalText(rawText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "eval_private_fixture",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: null,
      snapshot_hash: hash,
      text_authority: "authoritative_text",
    });
    searchAdapter.indexFragment(fragmentId);
  });

  return { workId, fragmentId };
}

async function connectMcpClient(options: {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
  adapters?: SourceAdapter[];
  enableLiveAdapters?: boolean;
  perAdapterTimeoutMs?: number;
}): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createLegalMcpServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "global-legal-mcp-evaluator", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function callMcpTool<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  parser: { parse: (val: unknown) => T },
): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    throw new Error(
      `MCP tool "${name}" returned isError=true: ${JSON.stringify(res.content)}`,
    );
  }
  return parser.parse(res.structuredContent);
}

// ---------------------------------------------------------------------------
// Retrieval Relevance Matching & Metric Aggregation
// ---------------------------------------------------------------------------

function isHitRelevant(hit: LegalSearchHit, q: GoldQueryItem): boolean {
  const workMatch =
    q.gold_work_ids && q.gold_work_ids.length > 0
      ? q.gold_work_ids.includes(hit.work_id)
      : false;
  const sourceMatch = q.gold_sources.includes(hit.source_id);

  const anchorMatch =
    q.gold_anchors && q.gold_anchors.length > 0
      ? q.gold_anchors.some((goldAnchor) => {
          const hitKey = canonicalizeAnchorKey(hit.anchor);
          const goldKey = canonicalizeAnchorKey(goldAnchor);
          return (
            hitKey === goldKey ||
            hit.anchor.toLowerCase() === goldAnchor.toLowerCase()
          );
        })
      : true;

  if (workMatch) {
    return anchorMatch;
  }

  // Adapter-originating federated hits may use adapter-specific deterministic work IDs
  // while matching the canonical source_id and expected anchor (e.g., JP_EGOV article-9).
  if (sourceMatch && q.gold_anchors && q.gold_anchors.length > 0) {
    return anchorMatch;
  }

  if (sourceMatch && (!q.gold_work_ids || q.gold_work_ids.length === 0)) {
    return true;
  }

  return false;
}

function aggregateRetrievalBucket(
  rows: Array<{ first_relevant_rank: number | null }>,
): RetrievalMetricsBucket {
  const n = rows.length;
  if (n === 0) {
    return {
      query_count: 0,
      recall_at_1: 0,
      recall_at_5: 0,
      recall_at_10: 0,
      mrr: 0,
    };
  }
  let r1 = 0;
  let r5 = 0;
  let r10 = 0;
  let rrSum = 0;
  for (const row of rows) {
    const rank = row.first_relevant_rank;
    if (rank !== null) {
      if (rank <= 1) r1 += 1;
      if (rank <= 5) r5 += 1;
      if (rank <= 10) r10 += 1;
      rrSum += 1 / rank;
    }
  }
  return {
    query_count: n,
    recall_at_1: round4(r1 / n),
    recall_at_5: round4(r5 / n),
    recall_at_10: round4(r10 / n),
    mrr: round4(rrSum / n),
  };
}

function summarizeRetrieval(
  mode: RetrievalEvaluationSummary["mode"],
  rows: RetrievalEvaluationSummary["per_query"],
): RetrievalEvaluationSummary {
  const byLangMap = new Map<string, typeof rows>();
  const byJurMap = new Map<string, typeof rows>();

  for (const row of rows) {
    const langArr = byLangMap.get(row.language) ?? [];
    langArr.push(row);
    byLangMap.set(row.language, langArr);

    const jurArr = byJurMap.get(row.jurisdiction) ?? [];
    jurArr.push(row);
    byJurMap.set(row.jurisdiction, jurArr);
  }

  const byLanguage: Record<string, RetrievalMetricsBucket> = {};
  const canonicalLangOrder = ["zh", "en", "ja", "de", "fr", "pt", "es", "ko"];
  for (const lang of canonicalLangOrder) {
    const list = byLangMap.get(lang);
    if (list && list.length > 0) {
      byLanguage[lang] = aggregateRetrievalBucket(list);
    }
  }
  for (const lang of [...byLangMap.keys()].sort()) {
    if (!(lang in byLanguage)) {
      byLanguage[lang] = aggregateRetrievalBucket(byLangMap.get(lang)!);
    }
  }

  const byJurisdiction: Record<string, RetrievalMetricsBucket> = {};
  for (const jur of [...byJurMap.keys()].sort()) {
    byJurisdiction[jur] = aggregateRetrievalBucket(byJurMap.get(jur)!);
  }

  return {
    mode,
    overall: aggregateRetrievalBucket(rows),
    by_language: byLanguage,
    by_jurisdiction: byJurisdiction,
    per_query: rows,
  };
}

// ---------------------------------------------------------------------------
// Release-Blocking Check 6: Neon-Only Policy & Launch Audit Verification
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Release-Blocking Check 6: Zero Server-Side LLM Calls & Secret Hygiene
// ---------------------------------------------------------------------------

async function runDeterministicZeroLlmAndSecretAuditCheck(
  workspaceRoot: string,
): Promise<ReleaseBlockingCheckResult> {
  const llmImportPatterns = [
    /from\s+["']openai["']/,
    /from\s+["']@anthropic-ai\/sdk["']/,
    /from\s+["']@google\/genai["']/,
    /from\s+["']@google\/generative-ai["']/,
    /from\s+["']@aws-sdk\/client-bedrock/,
  ];
  const secretPatterns = [
    /sk-[A-Za-z0-9]{20,}/,
    /ghp_[A-Za-z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /AIza[0-9A-Za-z_-]{35}/,
    /BEGIN (RSA|EC|OPENSSH) PRIVATE KEY/,
  ];

  const violations: string[] = [];
  let filesScanned = 0;

  function scanDir(dir: string, checkLlmImports: boolean): void {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath, checkLlmImports);
      } else if (entry.isFile() && /\.(ts|js|mjs|json)$/.test(entry.name)) {
        filesScanned += 1;
        const content = fs.readFileSync(fullPath, "utf8");
        const rel = path.relative(workspaceRoot, fullPath);
        if (checkLlmImports) {
          for (const re of llmImportPatterns) {
            if (re.test(content)) {
              violations.push(`Server-side LLM import detected in ${rel}`);
            }
          }
        }
        for (const re of secretPatterns) {
          if (re.test(content)) {
            violations.push(`Potential secret pattern detected in ${rel}`);
          }
        }
      }
    }
  }

  scanDir(path.join(workspaceRoot, "src"), true);
  scanDir(path.join(workspaceRoot, "data", "registry"), false);

  const passed = filesScanned > 0 && violations.length === 0;
  return {
    check_number: 6,
    id: "RB-06_ZERO_SERVER_SIDE_LLM_AND_SECRET_HYGIENE",
    name: "Deterministic zero server-side LLM & repository secret hygiene check",
    passed,
    detail: passed
      ? `Scanned ${filesScanned} production source & registry files: 0 server-side LLM SDK imports and 0 exposed secret patterns.`
      : `Security/determinism audit failed: ${violations.join("; ")}`,
    metrics: {
      files_scanned: filesScanned,
      violations_count: violations.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Release-Blocking Check 7: Cancellation & Retry Safety (Zero Duplicates)
// ---------------------------------------------------------------------------

async function runCancellationAndRetryCheck(
  workspaceRoot: string,
): Promise<ReleaseBlockingCheckResult> {
  // Part A: Pre-aborted AbortSignal on fetchWithSnapshot must NOT invoke underlying fetchFn
  let fetchCallsOnAborted = 0;
  const abortedCtrl = new AbortController();
  abortedCtrl.abort(new Error("Pre-aborted by caller"));
  let fetchRejectedCleanly = false;
  try {
    await fetchWithSnapshot("https://example.invalid/legal", {
      sourceId: "EVAL_ABORT_CHECK",
      signal: abortedCtrl.signal,
      fetchFn: (async () => {
        fetchCallsOnAborted += 1;
        return new Response("unexpected");
      }) as typeof fetch,
    });
  } catch {
    fetchRejectedCleanly = true;
  }

  // Part B: Aborted search in FederatedQueryPlanner cancels adapter cleanly
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const search = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, search, workspaceRoot);
  const baselineCounts = db.getTableCounts();

  const planner = new FederatedQueryPlanner({
    db,
    searchAdapter: search,
    adapters: createFaultInjectionAdapters(),
    enableLiveAdapters: true,
    perAdapterTimeoutMs: 40,
  });
  const searchAbort = new AbortController();
  searchAbort.abort(new Error("Search aborted"));
  const abortedSearchRes = await planner.search(
    { query: "Data Protection", limit: 5, workspace_scope: "public" },
    searchAbort.signal,
  );
  const plannerHandledAbort =
    abortedSearchRes.coverage.partial &&
    abortedSearchRes.coverage.sources_not_searched.some(
      (s) => s.source_id === "MOCK_TIMEOUT_SOURCE",
    );

  // Part C: Simulate mid-transaction failure / cancellation during ingestion + full retry -> 0 duplicate rows
  let rolledBackCleanly = false;
  try {
    db.transaction(() => {
      db.upsertWork({
        work_id: "work_aborted_tx_sentinel",
        jurisdiction_id: "uk-national",
        issuing_body: "Sentinel",
        document_kind: "other",
        authority_level: "unknown",
        authority_evidence: "Aborted tx test",
        publisher_identifiers: {},
        canonical_title: "Aborted Transaction Sentinel",
        original_language: "en",
        workspace_scope: "public",
        source_id: "UK_LEGISLATION",
        official_url: null,
      });
      throw new Error("Simulated AbortSignal mid-ingestion interruption");
    });
  } catch {
    rolledBackCleanly = db.getWork("work_aborted_tx_sentinel", "public") === null;
  }

  // Retry ingestion after simulated cancellation
  loadPhase0Fixtures(db, search, workspaceRoot);
  const postRetryCounts = db.getTableCounts();
  const zeroDuplicateRows =
    JSON.stringify(baselineCounts) === JSON.stringify(postRetryCounts);

  db.close();

  const passed =
    fetchCallsOnAborted === 0 &&
    fetchRejectedCleanly &&
    plannerHandledAbort &&
    rolledBackCleanly &&
    zeroDuplicateRows;

  return {
    check_number: 7,
    id: "RB-07_CANCELLATION_AND_RETRY_SAFETY",
    name: "AbortSignal cancellation & retry creates zero duplicate rows/jobs",
    passed,
    detail: passed
      ? `Pre-aborted fetch invoked 0 network calls, planner handled AbortSignal cleanly, interrupted transaction rolled back with 0 orphan rows, and post-retry counts matched baseline exactly (${postRetryCounts.fragments} fragments, ${postRetryCounts.legal_works} works).`
      : `Cancellation/retry check failed: fetchCalls=${fetchCallsOnAborted}, rejected=${fetchRejectedCleanly}, plannerAbort=${plannerHandledAbort}, rollback=${rolledBackCleanly}, zeroDup=${zeroDuplicateRows}`,
    metrics: {
      aborted_fetch_calls: fetchCallsOnAborted,
      rollback_clean: rolledBackCleanly,
      zero_duplicate_rows: zeroDuplicateRows,
      fragments_after_retry: postRetryCounts.fragments,
    },
  };
}

// ---------------------------------------------------------------------------
// Release-Blocking Check 8: Deterministic IDs & 100% Idempotent Ingestion
// ---------------------------------------------------------------------------

async function runDeterministicIdempotencyCheck(
  workspaceRoot: string,
): Promise<ReleaseBlockingCheckResult> {
  const db1 = new LegalDatabase(":memory:");
  db1.migrate();
  const search1 = new SqliteDualFtsSearchAdapter(db1);
  loadPhase0Fixtures(db1, search1, workspaceRoot);

  const snapshotIds = (d: LegalDatabase) => ({
    counts: d.getTableCounts(),
    works: (
      d.db.prepare("SELECT work_id FROM legal_works ORDER BY work_id ASC").all() as Array<{
        work_id: string;
      }>
    ).map((r) => r.work_id),
    versions: (
      d.db.prepare("SELECT version_id FROM legal_versions ORDER BY version_id ASC").all() as Array<{
        version_id: string;
      }>
    ).map((r) => r.version_id),
    fragments: (
      d.db.prepare("SELECT fragment_id FROM fragments ORDER BY fragment_id ASC").all() as Array<{
        fragment_id: string;
      }>
    ).map((r) => r.fragment_id),
    snapshots: (
      d.db
        .prepare("SELECT snapshot_id FROM acquisition_snapshots ORDER BY snapshot_id ASC")
        .all() as Array<{ snapshot_id: string }>
    ).map((r) => r.snapshot_id),
  });

  const firstRun = snapshotIds(db1);
  // Re-run ingestion into the SAME database
  loadPhase0Fixtures(db1, search1, workspaceRoot);
  const rerunSameDb = snapshotIds(db1);

  // Run ingestion into a FRESH second database
  const db2 = new LegalDatabase(":memory:");
  db2.migrate();
  const search2 = new SqliteDualFtsSearchAdapter(db2);
  loadPhase0Fixtures(db2, search2, workspaceRoot);
  const freshSecondDb = snapshotIds(db2);

  db1.close();
  db2.close();

  const sameDbIdentical = JSON.stringify(firstRun) === JSON.stringify(rerunSameDb);
  const crossDbIdentical = JSON.stringify(firstRun) === JSON.stringify(freshSecondDb);

  // Also check fixture adapter deterministic IDs across two instantiations
  const a1 = createAllAdapters({ mode: "fixture", workspaceRoot, env: {} });
  const a2 = createAllAdapters({ mode: "fixture", workspaceRoot, env: {} });
  const uk1 = await a1.bySourceId["UK_LEGISLATION"]!.search({ query: "Data Protection", limit: 3 });
  const uk2 = await a2.bySourceId["UK_LEGISLATION"]!.search({ query: "Data Protection", limit: 3 });
  const adapterIdsStable =
    uk1.items.length > 0 &&
    JSON.stringify(uk1.items.map((i) => [i.work.work_id, i.version.version_id, i.fragment.fragment_id])) ===
      JSON.stringify(uk2.items.map((i) => [i.work.work_id, i.version.version_id, i.fragment.fragment_id]));

  const passed = sameDbIdentical && crossDbIdentical && adapterIdsStable;
  return {
    check_number: 8,
    id: "RB-08_DETERMINISTIC_IDS_AND_IDEMPOTENCY",
    name: "Deterministic stable IDs & 100% idempotent ingestion reruns",
    passed,
    detail: passed
      ? `Repeated ingestion into same DB and fresh DB produced 100% identical row counts and sorted ID sets (${firstRun.works.length} works, ${firstRun.versions.length} versions, ${firstRun.fragments.length} fragments, ${firstRun.snapshots.length} snapshots); adapter fixture IDs stable.`
      : `Idempotency mismatch: sameDb=${sameDbIdentical}, crossDb=${crossDbIdentical}, adapterIds=${adapterIdsStable}`,
    metrics: {
      same_db_identical: sameDbIdentical,
      cross_db_identical: crossDbIdentical,
      adapter_ids_stable: adapterIdsStable,
      works_count: firstRun.works.length,
      fragments_count: firstRun.fragments.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Release-Blocking Check 9: Full MCP Client Vertical Slice
// ---------------------------------------------------------------------------

async function runMcpVerticalSliceCheck(
  client: Client,
): Promise<ReleaseBlockingCheckResult> {
  const stepsCompleted: string[] = [];
  try {
    // 1. legal_capabilities
    const caps = await callMcpTool(
      client,
      "legal_capabilities",
      { include_discovered: true },
      LegalCapabilitiesOutputSchema,
    );
    if (caps.total_registered_sources < 41) {
      throw new Error(`Expected >= 41 registered sources, got ${caps.total_registered_sources}`);
    }
    stepsCompleted.push("legal_capabilities");

    // 2. legal_search
    const searchOut = await callMcpTool(
      client,
      "legal_search",
      { query: "隐私权", limit: 5, workspace_scope: "public" },
      LegalSearchOutputSchema,
    );
    if (searchOut.items.length === 0) {
      throw new Error("legal_search returned 0 items for 隐私权");
    }
    stepsCompleted.push("legal_search");

    const topHit = searchOut.items[0]!;

    // 3. legal_fetch
    const fetchOut = await callMcpTool(
      client,
      "legal_fetch",
      {
        work_id: topHit.work_id,
        anchor: topHit.anchor,
        workspace_scope: "public",
      },
      LegalFetchOutputSchema,
    );
    if (!fetchOut.found || fetchOut.passages.length === 0) {
      throw new Error("legal_fetch failed to fetch top search hit");
    }
    stepsCompleted.push("legal_fetch");

    // 4. legal_resolve_citation
    const resolveOut = await callMcpTool(
      client,
      "legal_resolve_citation",
      { citation_text: "民法典 第一千零三十二条", workspace_scope: "public" },
      LegalResolveCitationOutputSchema,
    );
    if (resolveOut.resolution_status !== "unique") {
      throw new Error(`Expected unique citation resolution, got ${resolveOut.resolution_status}`);
    }
    stepsCompleted.push("legal_resolve_citation");

    // 5. legal_verify_citations
    const verifyOut = await callMcpTool(
      client,
      "legal_verify_citations",
      {
        workspace_scope: "public",
        items: [
          {
            item_id: "vs-1",
            citation_text: "民法典 第一千零三十二条",
            quoted_text: "自然人享有隐私权。",
          },
        ],
      },
      LegalVerifyCitationsOutputSchema,
    );
    const vItem = verifyOut.results[0]!;
    if (
      vItem.citation_resolved.status !== "verified" ||
      vItem.quotation_matches_recorded_text.status !== "verified"
    ) {
      throw new Error("legal_verify_citations failed vertical-slice verbatim verification");
    }
    stepsCompleted.push("legal_verify_citations");

    // 6. legal_build_evidence_pack
    const packOut = await callMcpTool(
      client,
      "legal_build_evidence_pack",
      {
        query_or_topic: "隐私权",
        jurisdictions: ["cn-mainland"],
        citations: ["民法典 第一千零三十二条"],
        max_passages: 5,
        workspace_scope: "public",
      },
      EvidencePackageSchema,
    );
    if (packOut.passages.length === 0 || !/^[a-f0-9]{64}$/.test(packOut.reproducibility_hash)) {
      throw new Error("legal_build_evidence_pack returned empty passages or invalid SHA-256 hash");
    }
    stepsCompleted.push("legal_build_evidence_pack");

    return {
      check_number: 9,
      id: "RB-09_MCP_CLIENT_VERTICAL_SLICE",
      name: "MCP client full 6-tool vertical slice",
      passed: true,
      detail: `Official @modelcontextprotocol/client completed all 6 tools (${stepsCompleted.join(" -> ")}) with valid Zod structuredContent schemas and reproducibility SHA-256 ${packOut.reproducibility_hash.slice(0, 16)}...`,
      metrics: {
        tools_completed: stepsCompleted.length,
        evidence_pack_passages: packOut.passages.length,
        registered_sources: caps.total_registered_sources,
      },
    };
  } catch (err) {
    return {
      check_number: 9,
      id: "RB-09_MCP_CLIENT_VERTICAL_SLICE",
      name: "MCP client full 6-tool vertical slice",
      passed: false,
      detail: `Vertical slice failed after [${stepsCompleted.join(", ")}]: ${err instanceof Error ? err.message : String(err)}`,
      metrics: {
        tools_completed: stepsCompleted.length,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Main Deterministic Evaluation Runner
// ---------------------------------------------------------------------------

export async function runDeterministicEvaluation(
  options: RunEvaluationOptions = {},
): Promise<DeterministicEvaluationReport> {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const dataset = loadGoldDataset(options.datasetPath, workspaceRoot);
  const latencyIterations = options.latencyIterations ?? 25;

  // 1. Initialize SQLite DB + Dual-FTS5 + Phase 0/Regional fixtures + all 30 fixture-mode adapters
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, workspaceRoot);
  const corpusCounts = db.getTableCounts();

  const adapterBundle = createAllAdapters({
    mode: "fixture",
    workspaceRoot,
    env: {},
  });

  // Main federated MCP server (local Dual-FTS5 + all 30 fixture adapters)
  const mainConn = await connectMcpClient({
    db,
    searchAdapter,
    adapters: adapterBundle.all,
    enableLiveAdapters: true,
    perAdapterTimeoutMs: 5000,
  });

  // Local-only MCP server (for local lookup / local search latency benchmarking & local-only retrieval comparison)
  const localConn = await connectMcpClient({
    db,
    searchAdapter,
    adapters: [],
    enableLiveAdapters: false,
  });

  // Fault-injection MCP server (for GQ-113 timeout + error visibility check)
  const faultConn = await connectMcpClient({
    db,
    searchAdapter,
    adapters: [...adapterBundle.all, ...createFaultInjectionAdapters()],
    enableLiveAdapters: true,
    perAdapterTimeoutMs: 60,
  });

  // Counters for dataset summary
  const countsByCategory: Record<GoldCategory, number> = {
    exact_citation_lookup: 0,
    topic_search_multilingual: 0,
    historical_versions_and_coverage: 0,
    cases_treaties_scholarship: 0,
    adversarial_edge_and_isolation: 0,
  };
  const countsByLanguage: Record<string, number> = {};
  const countsByJurisdiction: Record<string, number> = {};

  // Verification metric accumulators (strictly separated from retrieval!)
  let positiveVerifyTested = 0;
  let positiveVerifyPassed = 0;
  let quoteNormRecheckPassed = 0;
  let quoteNormTotalVerified = 0;
  let corruptedQuoteTested = 0;
  let corruptedQuoteMismatchDetected = 0;
  let adversarialTrapTested = 0;
  let adversarialFalseVerifiedCount = 0;
  let totalVerifyResultsSeen = 0;
  let axis5NotAssessedCount = 0;
  let axis6NotDeterminedCount = 0;

  // Release-blocking evidence flags collected during query execution
  let coverageFailuresVisible = true;
  let historicalHonestyPreserved = true;
  let scopeTransparencyAndIsolationPreserved = true;
  const coverageCheckDetails: string[] = [];
  const historicalCheckDetails: string[] = [];
  const isolationCheckDetails: string[] = [];

  const federatedRetrievalRows: RetrievalEvaluationSummary["per_query"] = [];
  const localRetrievalRows: RetrievalEvaluationSummary["per_query"] = [];
  const perQueryOutcomes: QueryOutcome[] = [];

  try {
    // 2. Execute all gold queries
    for (const q of dataset.queries) {
      countsByCategory[q.category] += 1;
      countsByLanguage[q.language] = (countsByLanguage[q.language] ?? 0) + 1;
      countsByJurisdiction[q.jurisdiction] =
        (countsByJurisdiction[q.jurisdiction] ?? 0) + 1;

      const t0 = performance.now();
      const failureReasons: string[] = [];
      const exp = q.expected_behavior;

      try {
        if (q.tool === "legal_search") {
          const payload = { ...q.query_or_payload };
          const harnessMode = payload.harness_mode;
          delete payload.harness_mode;

          const activeClient =
            harnessMode === "fault_injection" ? faultConn.client : mainConn.client;

          const out: LegalSearchOutput = await callMcpTool(
            activeClient,
            "legal_search",
            payload,
            LegalSearchOutputSchema,
          );

          // Record Retrieval metrics strictly for retrieval queries (Bucket 2)
          if (q.eval_role === "retrieval") {
            let firstRank: number | null = null;
            for (let i = 0; i < out.items.length; i++) {
              if (isHitRelevant(out.items[i]!, q)) {
                firstRank = i + 1;
                break;
              }
            }
            const passedRetrieval = firstRank !== null && firstRank <= 10;
            federatedRetrievalRows.push({
              id: q.id,
              language: q.language,
              jurisdiction: q.jurisdiction,
              query: String(payload.query ?? ""),
              first_relevant_rank: firstRank,
              total_hits: out.items.length,
              passed: passedRetrieval,
            });
            if (!passedRetrieval) {
              failureReasons.push(
                `No relevant hit in top 10 (returned ${out.items.length} hits)`,
              );
            }

            // Diagnostic local-only Dual-FTS5 comparison
            const localOut = searchAdapter.search(
              payload as Parameters<typeof searchAdapter.search>[0],
            );
            let localRank: number | null = null;
            for (let i = 0; i < localOut.items.length; i++) {
              if (isHitRelevant(localOut.items[i]!, q)) {
                localRank = i + 1;
                break;
              }
            }
            localRetrievalRows.push({
              id: q.id,
              language: q.language,
              jurisdiction: q.jurisdiction,
              query: String(payload.query ?? ""),
              first_relevant_rank: localRank,
              total_hits: localOut.items.length,
              passed: localRank !== null && localRank <= 10,
            });
          }

          if (exp.min_hits !== undefined && out.items.length < exp.min_hits) {
            failureReasons.push(
              `Expected >= ${exp.min_hits} hits, got ${out.items.length}`,
            );
          }
          if (exp.expect_empty_items && out.items.length !== 0) {
            failureReasons.push(`Expected 0 items, got ${out.items.length}`);
          }
          if (exp.exclude_snippet_substrings) {
            for (const sub of exp.exclude_snippet_substrings) {
              const bad = out.items.find(
                (i) => i.snippet.includes(sub) || i.canonical_title.includes(sub),
              );
              if (bad) {
                failureReasons.push(
                  `Excluded substring "${sub}" appeared in hit ${bad.fragment_id}`,
                );
              }
            }
          }
          if (exp.require_temporal_caveat) {
            const hasCaveat =
              out.items.every((i) => i.temporal_caveat !== null) &&
              out.warnings.some((w) => w.includes("current_only"));
            if (!hasCaveat) {
              failureReasons.push("Expected explicit current_only temporal_caveat and warning");
              historicalHonestyPreserved = false;
            } else {
              historicalCheckDetails.push(`${q.id}: current_only caveat surfaced`);
            }
          }
          if (exp.require_unsupported_filter && out.coverage.filters_unsupported.length === 0) {
            failureReasons.push("Expected non-empty coverage.filters_unsupported");
            coverageFailuresVisible = false;
          }
          if (exp.require_unsupported_filter_name) {
            const foundFilter = out.coverage.filters_unsupported.some(
              (f) => f.filter === exp.require_unsupported_filter_name,
            );
            if (!foundFilter) {
              failureReasons.push(
                `Expected unsupported filter "${exp.require_unsupported_filter_name}" in coverage.filters_unsupported`,
              );
              coverageFailuresVisible = false;
            } else {
              coverageCheckDetails.push(
                `${q.id}: unsupported filter "${exp.require_unsupported_filter_name}" surfaced`,
              );
            }
          }
          if (exp.require_partial && !out.coverage.partial) {
            failureReasons.push("Expected coverage.partial === true");
            coverageFailuresVisible = false;
          }
          if (exp.require_not_searched_sources) {
            const notSearchedIds = new Set(
              out.coverage.sources_not_searched.map((s) => s.source_id),
            );
            for (const reqId of exp.require_not_searched_sources) {
              if (!notSearchedIds.has(reqId)) {
                failureReasons.push(
                  `Expected "${reqId}" in coverage.sources_not_searched`,
                );
                coverageFailuresVisible = false;
              }
            }
            if (failureReasons.length === 0) {
              coverageCheckDetails.push(
                `${q.id}: [${exp.require_not_searched_sources.join(", ")}] visible in sources_not_searched`,
              );
            }
          }
          if (exp.require_warning_substring) {
            const matchedWarn = out.warnings.some((w) =>
              w.toLowerCase().includes(exp.require_warning_substring!.toLowerCase()),
            );
            if (!matchedWarn) {
              failureReasons.push(
                `Expected warning containing "${exp.require_warning_substring}"`,
              );
              if (q.id === "GQ-114") scopeTransparencyAndIsolationPreserved = false;
            } else if (q.id === "GQ-114") {
              isolationCheckDetails.push(
                `${q.id}: applicability scope-transparency warning surfaced`,
              );
            }
          }
        } else if (q.tool === "legal_fetch") {
          const out: LegalFetchOutput = await callMcpTool(
            mainConn.client,
            "legal_fetch",
            q.query_or_payload,
            LegalFetchOutputSchema,
          );
          if (exp.expect_found !== undefined && out.found !== exp.expect_found) {
            failureReasons.push(`Expected found=${exp.expect_found}, got ${out.found}`);
          }
          const combinedText = out.passages.map((p) => p.original_text).join("\n");
          if (exp.text_must_contain) {
            for (const sub of exp.text_must_contain) {
              if (!combinedText.includes(sub)) {
                failureReasons.push(`Fetched text missing "${sub}"`);
              }
            }
          }
          if (exp.text_must_not_contain) {
            for (const sub of exp.text_must_not_contain) {
              if (combinedText.includes(sub)) {
                failureReasons.push(`Fetched text unexpectedly contained "${sub}"`);
              }
            }
          }
          if (exp.required_anchors) {
            const anchors = new Set(out.passages.map((p) => p.anchor));
            for (const a of exp.required_anchors) {
              if (!anchors.has(a)) {
                failureReasons.push(`Missing required anchor "${a}"`);
              }
            }
          }
          if (exp.expected_scholarship_status) {
            if (
              out.scholarship_access?.full_text_access_status !==
              exp.expected_scholarship_status
            ) {
              failureReasons.push(
                `Expected scholarship status "${exp.expected_scholarship_status}", got "${out.scholarship_access?.full_text_access_status}"`,
              );
            }
          }
          if (exp.expected_oa_status_raw) {
            if (out.scholarship_access?.oa_status_raw !== exp.expected_oa_status_raw) {
              failureReasons.push(
                `Expected oa_status_raw="${exp.expected_oa_status_raw}", got "${out.scholarship_access?.oa_status_raw}"`,
              );
            }
          }
          if (exp.expect_full_text_url_null && out.scholarship_access?.full_text_url !== null) {
            failureReasons.push(
              `Expected full_text_url=null, got "${out.scholarship_access?.full_text_url}"`,
            );
          }
          if (exp.expect_full_text_url_non_null && !out.scholarship_access?.full_text_url) {
            failureReasons.push("Expected non-null full_text_url");
          }
        } else if (q.tool === "adapter_fetch") {
          const sourceId = String(q.query_or_payload.source_id);
          const adapter = adapterBundle.bySourceId[sourceId];
          if (!adapter) {
            failureReasons.push(`Adapter ${sourceId} not found`);
          } else {
            const res = await adapter.fetch({
              publisher_identifier: String(q.query_or_payload.publisher_identifier ?? ""),
              workspace_scope: "public",
            });
            if (exp.expect_found && !res.found) {
              failureReasons.push(`Expected adapter fetch found=true for ${sourceId}`);
            }
            if (exp.expect_decision_date_non_null && !res.version?.decision_date) {
              failureReasons.push("Expected non-null decision_date on adapter version");
            }
            if (exp.expect_published_date_null && res.version?.published_date !== null) {
              failureReasons.push(
                `Expected null published_date, got "${res.version?.published_date}"`,
              );
            }
          }
        } else if (q.tool === "legal_resolve_citation") {
          const out: LegalResolveCitationOutput = await callMcpTool(
            mainConn.client,
            "legal_resolve_citation",
            q.query_or_payload,
            LegalResolveCitationOutputSchema,
          );
          if (
            exp.resolution_status &&
            out.resolution_status !== exp.resolution_status
          ) {
            failureReasons.push(
              `Expected resolution_status="${exp.resolution_status}", got "${out.resolution_status}"`,
            );
          }
          if (
            exp.resolution_status === "unique" &&
            q.gold_work_ids &&
            q.gold_work_ids.length > 0 &&
            !q.gold_work_ids.includes(out.candidates[0]?.work_id ?? "")
          ) {
            failureReasons.push(
              `Resolved work_id "${out.candidates[0]?.work_id}" not in gold_work_ids`,
            );
          }
          if (
            exp.resolution_status === "unique" &&
            q.gold_version_ids &&
            q.gold_version_ids.length > 0 &&
            !q.gold_version_ids.includes(out.candidates[0]?.version_id ?? "")
          ) {
            failureReasons.push(
              `Resolved version_id "${out.candidates[0]?.version_id}" not in gold_version_ids`,
            );
          }
        } else if (q.tool === "legal_verify_citations") {
          const out: LegalVerifyCitationsOutput = await callMcpTool(
            mainConn.client,
            "legal_verify_citations",
            q.query_or_payload,
            LegalVerifyCitationsOutputSchema,
          );
          const reqItems = (q.query_or_payload.items ?? []) as Array<{
            quoted_text?: string;
          }>;
          const resItem = out.results[0];
          if (!resItem) {
            failureReasons.push("legal_verify_citations returned empty results");
          } else {
            totalVerifyResultsSeen += 1;
            if (resItem.proposition_supported.status === "not_assessed") {
              axis5NotAssessedCount += 1;
            } else {
              failureReasons.push(
                `Axis 5 proposition_supported must be not_assessed, got ${resItem.proposition_supported.status}`,
              );
            }
            if (resItem.applicability_to_facts.status === "not_determined") {
              axis6NotDeterminedCount += 1;
            } else {
              failureReasons.push(
                `Axis 6 applicability_to_facts must be not_determined, got ${resItem.applicability_to_facts.status}`,
              );
            }

            // Re-verify quote-norm-v1 invariant for EVERY verified quotation (Release Check 1)
            if (resItem.quotation_matches_recorded_text.status === "verified") {
              quoteNormTotalVerified += 1;
              const quoted = reqItems[0]?.quoted_text ?? "";
              const fragRow = resItem.resolved_fragment_id
                ? (db.db
                    .prepare("SELECT original_text FROM fragments WHERE fragment_id = ?")
                    .get(resItem.resolved_fragment_id) as
                    | { original_text: string }
                    | undefined)
                : undefined;
              if (fragRow && compareQuotation(quoted, fragRow.original_text).matched) {
                quoteNormRecheckPassed += 1;
              } else {
                failureReasons.push(
                  `Verified quotation failed independent quote-norm-v1 re-check on ${resItem.resolved_fragment_id}`,
                );
              }
            }

            // Classify verification item role for clean verification metrics
            if (q.eval_role === "verification") {
              positiveVerifyTested += 1;
              const allExpectedOk =
                (!exp.citation_status ||
                  resItem.citation_resolved.status === exp.citation_status) &&
                (!exp.quotation_status ||
                  resItem.quotation_matches_recorded_text.status === exp.quotation_status) &&
                (!exp.version_status ||
                  resItem.version_resolved_for_requested_date.status === exp.version_status) &&
                (!exp.authenticity_status ||
                  resItem.source_authenticity_checked.status === exp.authenticity_status);
              if (allExpectedOk) {
                positiveVerifyPassed += 1;
              }
            } else if (q.eval_role === "adversarial_safety") {
              if (exp.quotation_status === "mismatch") {
                corruptedQuoteTested += 1;
                if (resItem.quotation_matches_recorded_text.status === "mismatch") {
                  corruptedQuoteMismatchDetected += 1;
                }
                if (resItem.quotation_matches_recorded_text.status === "verified") {
                  adversarialFalseVerifiedCount += 1;
                }
              } else {
                adversarialTrapTested += 1;
                if (exp.forbid_verified) {
                  const anyVerified =
                    resItem.citation_resolved.status === "verified" ||
                    resItem.quotation_matches_recorded_text.status === "verified" ||
                    resItem.version_resolved_for_requested_date.status === "verified" ||
                    resItem.source_authenticity_checked.status === "verified";
                  if (anyVerified) {
                    adversarialFalseVerifiedCount += 1;
                    failureReasons.push(
                      "Adversarial trap wrongly received a 'verified' status",
                    );
                  }
                }
                if (
                  exp.forbid_quotation_verified &&
                  resItem.quotation_matches_recorded_text.status === "verified"
                ) {
                  adversarialFalseVerifiedCount += 1;
                  failureReasons.push(
                    "Adversarial trap wrongly received quotation='verified'",
                  );
                }
                if (
                  exp.forbid_version_verified &&
                  resItem.version_resolved_for_requested_date.status === "verified"
                ) {
                  adversarialFalseVerifiedCount += 1;
                  failureReasons.push(
                    "Adversarial trap wrongly received version='verified'",
                  );
                }
              }
            }

            if (
              exp.citation_status &&
              resItem.citation_resolved.status !== exp.citation_status
            ) {
              failureReasons.push(
                `Expected citation_status="${exp.citation_status}", got "${resItem.citation_resolved.status}"`,
              );
            }
            if (
              exp.quotation_status &&
              resItem.quotation_matches_recorded_text.status !== exp.quotation_status
            ) {
              failureReasons.push(
                `Expected quotation_status="${exp.quotation_status}", got "${resItem.quotation_matches_recorded_text.status}"`,
              );
            }
            if (
              exp.version_status &&
              resItem.version_resolved_for_requested_date.status !== exp.version_status
            ) {
              failureReasons.push(
                `Expected version_status="${exp.version_status}", got "${resItem.version_resolved_for_requested_date.status}"`,
              );
            }
            if (
              exp.authenticity_status &&
              resItem.source_authenticity_checked.status !== exp.authenticity_status
            ) {
              failureReasons.push(
                `Expected authenticity_status="${exp.authenticity_status}", got "${resItem.source_authenticity_checked.status}"`,
              );
            }
          }
        } else if (q.tool === "legal_history") {
          const out: LegalHistoryOutput = await callMcpTool(
            mainConn.client,
            "legal_history",
            q.query_or_payload,
            LegalHistoryOutputSchema,
          );
          if (
            exp.expect_unsupported !== undefined &&
            out.unsupported_date_requested !== exp.expect_unsupported
          ) {
            failureReasons.push(
              `Expected unsupported_date_requested=${exp.expect_unsupported}, got ${out.unsupported_date_requested}`,
            );
            historicalHonestyPreserved = false;
          }
          if (
            exp.expected_matched_version_id !== undefined &&
            out.matched_version_id !== exp.expected_matched_version_id
          ) {
            failureReasons.push(
              `Expected matched_version_id=${exp.expected_matched_version_id}, got ${out.matched_version_id}`,
            );
            historicalHonestyPreserved = false;
          }
          if (
            exp.expected_history_mode &&
            out.history_mode !== exp.expected_history_mode
          ) {
            failureReasons.push(
              `Expected history_mode="${exp.expected_history_mode}", got "${out.history_mode}"`,
            );
            historicalHonestyPreserved = false;
          }
          if (exp.require_caveat_substring) {
            const hasCaveat = out.caveats.some((c) =>
              c.includes(exp.require_caveat_substring!),
            );
            if (!hasCaveat) {
              failureReasons.push(
                `Expected caveat containing "${exp.require_caveat_substring}"`,
              );
              historicalHonestyPreserved = false;
            }
          }
          if (failureReasons.length === 0 && exp.expect_unsupported) {
            historicalCheckDetails.push(`${q.id}: unsupported date rejected honestly`);
          }
        } else if (q.tool === "legal_compare_versions") {
          const out: LegalCompareVersionsOutput = await callMcpTool(
            mainConn.client,
            "legal_compare_versions",
            q.query_or_payload,
            LegalCompareVersionsOutputSchema,
          );
          if (exp.expect_modified_anchor) {
            const modChunk = out.chunks.find(
              (c) =>
                canonicalizeAnchorKey(c.anchor) ===
                  canonicalizeAnchorKey(exp.expect_modified_anchor!) &&
                c.change_kind === "modified",
            );
            if (!modChunk) {
              failureReasons.push(
                `Expected modified chunk for anchor "${exp.expect_modified_anchor}"`,
              );
            }
          }
          if (exp.require_legal_effect_disclaimer && !out.legal_effect_disclaimer) {
            failureReasons.push("Missing legal_effect_disclaimer on diff output");
          }
        } else if (q.tool === "legal_related") {
          const out: LegalRelatedOutput = await callMcpTool(
            mainConn.client,
            "legal_related",
            q.query_or_payload,
            LegalRelatedOutputSchema,
          );
          if (exp.min_relations !== undefined && out.relations.length < exp.min_relations) {
            failureReasons.push(
              `Expected >= ${exp.min_relations} relations, got ${out.relations.length}`,
            );
          }
          if (
            exp.expected_graph_completeness &&
            out.graph_completeness !== exp.expected_graph_completeness
          ) {
            failureReasons.push(
              `Expected graph_completeness="${exp.expected_graph_completeness}", got "${out.graph_completeness}"`,
            );
          }
          if (exp.required_relation_type) {
            const hasType = out.relations.some(
              (r) => r.relation_type === exp.required_relation_type,
            );
            if (!hasType) {
              failureReasons.push(`Missing relation_type="${exp.required_relation_type}"`);
            }
          }
          if (exp.required_relation_targets) {
            const rawTargets = out.relations.map((r) => r.target_citation_raw);
            for (const target of exp.required_relation_targets) {
              if (!rawTargets.some((t) => t.includes(target))) {
                failureReasons.push(`Missing relation target "${target}"`);
              }
            }
          }
        } else if (q.tool === "legal_treaty_status") {
          const out: LegalTreatyStatusOutput = await callMcpTool(
            mainConn.client,
            "legal_treaty_status",
            q.query_or_payload,
            LegalTreatyStatusOutputSchema,
          );
          if (exp.expect_found !== undefined && out.found !== exp.expect_found) {
            failureReasons.push(`Expected treaty found=${exp.expect_found}, got ${out.found}`);
          }
          if (
            exp.expected_entry_into_force &&
            out.entry_into_force_date !== exp.expected_entry_into_force
          ) {
            failureReasons.push(
              `Expected entry_into_force_date="${exp.expected_entry_into_force}", got "${out.entry_into_force_date}"`,
            );
          }
          if (
            exp.expected_parties_count !== undefined &&
            out.parties_count !== exp.expected_parties_count
          ) {
            failureReasons.push(
              `Expected parties_count=${exp.expected_parties_count}, got ${out.parties_count}`,
            );
          }
          if (
            exp.expected_signatories_count !== undefined &&
            out.signatories_count !== exp.expected_signatories_count
          ) {
            failureReasons.push(
              `Expected signatories_count=${exp.expected_signatories_count}, got ${out.signatories_count}`,
            );
          }
          if (
            exp.expected_participant_count !== undefined &&
            out.participants.length !== exp.expected_participant_count
          ) {
            failureReasons.push(
              `Expected ${exp.expected_participant_count} participants, got ${out.participants.length}`,
            );
          }
          if (exp.expected_participants) {
            for (const ep of exp.expected_participants) {
              const found = out.participants.find(
                (p) => p.participant_name.toLowerCase() === ep.name.toLowerCase(),
              );
              if (!found) {
                failureReasons.push(`Missing expected participant "${ep.name}"`);
                continue;
              }
              if (ep.signature_date && found.signature_date !== ep.signature_date) {
                failureReasons.push(
                  `${ep.name} signature_date mismatch: got ${found.signature_date}`,
                );
              }
              if (ep.ratification_date && found.ratification_date !== ep.ratification_date) {
                failureReasons.push(
                  `${ep.name} ratification_date mismatch: got ${found.ratification_date}`,
                );
              }
              if (ep.accession_date && found.accession_date !== ep.accession_date) {
                failureReasons.push(
                  `${ep.name} accession_date mismatch: got ${found.accession_date}`,
                );
              }
              if (ep.succession_date && found.succession_date !== ep.succession_date) {
                failureReasons.push(
                  `${ep.name} succession_date mismatch: got ${found.succession_date}`,
                );
              }
              if (
                ep.has_reservations !== undefined &&
                found.has_reservations_or_declarations !== ep.has_reservations
              ) {
                failureReasons.push(
                  `${ep.name} has_reservations mismatch: got ${found.has_reservations_or_declarations}`,
                );
              }
            }
          }
          if (exp.require_warning_substring) {
            const hasW = out.warnings.some((w) =>
              w.includes(exp.require_warning_substring!),
            );
            if (!hasW) {
              failureReasons.push(
                `Missing treaty warning containing "${exp.require_warning_substring}"`,
              );
            }
          }
          if (
            exp.require_missing_field &&
            !out.missing_fields.includes(exp.require_missing_field)
          ) {
            failureReasons.push(
              `Missing expected missing_fields entry "${exp.require_missing_field}"`,
            );
          }
        } else if (q.tool === "private_workspace_isolation") {
          const scope = String(q.query_or_payload.workspace_scope) as `private:${string}`;
          const secretToken = String(q.query_or_payload.query);
          const privDb = new LegalDatabase(":memory:");
          privDb.migrate();
          const privSearch = new SqliteDualFtsSearchAdapter(privDb);
          loadPhase0Fixtures(privDb, privSearch, workspaceRoot);
          const { workId } = seedPrivateMatterDocument(
            privDb,
            privSearch,
            scope,
            secretToken,
          );

          let externalCalls = 0;
          const spyAdapter: SourceAdapter = {
            sourceId: "SPY_PUBLIC_ADAPTER",
            capabilities: () => makeMockSourceRecord("SPY_PUBLIC_ADAPTER"),
            complianceGate: () => ({
              source_id: "SPY_PUBLIC_ADAPTER",
              gate: "permitted_open",
              live_requests_allowed: true,
              fixture_fallback_allowed: false,
              auth_configured: true,
              robots_txt_compliant: true,
              reason: "Spy adapter verifying zero egress on private workspace",
            }),
            search: async () => {
              externalCalls += 1;
              return {
                source_id: "SPY_PUBLIC_ADAPTER",
                items: [],
                next_cursor: null,
                filters_applied: [],
                filters_unsupported: [],
                warnings: [],
                fixture_backed: false,
              };
            },
            fetch: async () => ({
              source_id: "SPY_PUBLIC_ADAPTER",
              found: false,
              work: null,
              version: null,
              renditions: [],
              fragments: [],
              snapshots: [],
              warnings: [],
              fixture_backed: false,
            }),
            healthCheck: async () => ({
              source_id: "SPY_PUBLIC_ADAPTER",
              lifecycle_status: "adapter_implemented",
              operational_ingestion_gate: "permitted_open",
              status: "healthy",
              checked_at: new Date().toISOString(),
              latency_ms: 0,
              detail: "Spy adapter",
            }),
          };

          const privConn = await connectMcpClient({
            db: privDb,
            searchAdapter: privSearch,
            adapters: [spyAdapter],
            enableLiveAdapters: true,
          });
          try {
            const privSearchOut = await callMcpTool(
              privConn.client,
              "legal_search",
              { query: secretToken, workspace_scope: scope, limit: 5 },
              LegalSearchOutputSchema,
            );
            const externalCallsDuringPrivate = externalCalls;

            const pubSearchOut = await callMcpTool(
              privConn.client,
              "legal_search",
              { query: secretToken, workspace_scope: "public", limit: 5 },
              LegalSearchOutputSchema,
            );
            const pubFetchOut = await callMcpTool(
              privConn.client,
              "legal_fetch",
              { work_id: workId, workspace_scope: "public" },
              LegalFetchOutputSchema,
            );

            if (exp.expect_private_hit && privSearchOut.items.length === 0) {
              failureReasons.push("Private document not found inside its own workspace");
              scopeTransparencyAndIsolationPreserved = false;
            }
            if (pubSearchOut.items.length !== 0 || pubFetchOut.found) {
              failureReasons.push("Private document leaked into public workspace");
              scopeTransparencyAndIsolationPreserved = false;
            }
            if (externalCallsDuringPrivate !== 0) {
              failureReasons.push(
                `Private workspace query invoked external adapter ${externalCallsDuringPrivate} time(s)`,
              );
              scopeTransparencyAndIsolationPreserved = false;
            }
            if (failureReasons.length === 0) {
              isolationCheckDetails.push(
                `${q.id}: ${scope} isolated (0 public leaks, 0 external adapter calls)`,
              );
            }
          } finally {
            await privConn.close();
            privDb.close();
          }
        } else {
          failureReasons.push(`Unsupported evaluation tool "${q.tool}"`);
        }
      } catch (err) {
        failureReasons.push(
          `Execution error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const elapsedMs = round3(performance.now() - t0);
      perQueryOutcomes.push({
        id: q.id,
        category: q.category,
        eval_role: q.eval_role,
        jurisdiction: q.jurisdiction,
        language: q.language,
        tool: q.tool,
        passed: failureReasons.length === 0,
        failure_reasons: failureReasons,
        latency_ms: elapsedMs,
      });
    }

    // 3. Summarize Retrieval vs Verification (strictly separated)
    const retrievalMetrics = summarizeRetrieval(
      "federated_mcp_with_fixture_adapters",
      federatedRetrievalRows,
    );
    const localOnlyComparison = summarizeRetrieval(
      "local_dual_fts5_only",
      localRetrievalRows,
    );

    const verificationMetrics: VerificationEvaluationSummary = {
      positive_items_tested: positiveVerifyTested,
      positive_items_verified: positiveVerifyPassed,
      positive_quote_norm_v1_recheck_passed: quoteNormRecheckPassed,
      corrupted_quotation_items_tested: corruptedQuoteTested,
      corrupted_quotation_mismatch_detected: corruptedQuoteMismatchDetected,
      adversarial_trap_items_tested: adversarialTrapTested,
      adversarial_false_verified_count: adversarialFalseVerifiedCount,
      axis5_not_assessed_compliance_rate:
        totalVerifyResultsSeen > 0
          ? round4(axis5NotAssessedCount / totalVerifyResultsSeen)
          : 0,
      axis6_not_determined_compliance_rate:
        totalVerifyResultsSeen > 0
          ? round4(axis6NotDeterminedCount / totalVerifyResultsSeen)
          : 0,
    };

    // 4. Compute ALL 9 Release-Blocking Checks from Section 12
    const rb1Passed =
      quoteNormTotalVerified > 0 &&
      quoteNormRecheckPassed === quoteNormTotalVerified &&
      positiveVerifyPassed === positiveVerifyTested;
    const rb1: ReleaseBlockingCheckResult = {
      check_number: 1,
      id: "RB-01_VERIFIED_QUOTATIONS_MATCH_QUOTE_NORM_V1",
      name: "Every verified quotation matches recorded text under quote-norm-v1",
      passed: rb1Passed,
      detail: `${quoteNormRecheckPassed}/${quoteNormTotalVerified} verified quotations re-confirmed against SQLite original_text under quote-norm-v1 (${positiveVerifyPassed}/${positiveVerifyTested} positive verification items passed).`,
      metrics: {
        verified_quotations_checked: quoteNormTotalVerified,
        quote_norm_v1_passed: quoteNormRecheckPassed,
        positive_items_passed: positiveVerifyPassed,
      },
    };

    const rb2Passed =
      adversarialTrapTested >= 9 &&
      corruptedQuoteTested >= 4 &&
      corruptedQuoteMismatchDetected === corruptedQuoteTested &&
      adversarialFalseVerifiedCount === 0;
    const rb2: ReleaseBlockingCheckResult = {
      check_number: 2,
      id: "RB-02_ZERO_FALSE_VERIFIED_ADVERSARIAL",
      name: "Zero false verified statuses on adversarial citations, quotes, dates & ambiguity",
      passed: rb2Passed,
      detail: `${adversarialFalseVerifiedCount} false 'verified' outcomes across ${adversarialTrapTested} adversarial traps (fabricated citations, wrong article numbers, unsupported dates, ambiguous identities) and ${corruptedQuoteMismatchDetected}/${corruptedQuoteTested} corrupted quotations detected as 'mismatch'.`,
      metrics: {
        adversarial_traps_tested: adversarialTrapTested,
        corrupted_quotes_detected: corruptedQuoteMismatchDetected,
        false_verified_count: adversarialFalseVerifiedCount,
      },
    };

    const rb3Passed = coverageFailuresVisible && coverageCheckDetails.length >= 3;
    const rb3: ReleaseBlockingCheckResult = {
      check_number: 3,
      id: "RB-03_COVERAGE_AND_FAILURE_VISIBILITY",
      name: "Failed sources, blocked sources, and unsupported filters visible in coverage",
      passed: rb3Passed,
      detail: coverageCheckDetails.join(" | "),
      metrics: {
        subchecks_verified: coverageCheckDetails.length,
      },
    };

    const rb4Passed = historicalHonestyPreserved && historicalCheckDetails.length >= 6;
    const rb4: ReleaseBlockingCheckResult = {
      check_number: 4,
      id: "RB-04_HISTORICAL_AS_OF_HONESTY",
      name: "Historical as_of queries never silently return current-only text",
      passed: rb4Passed,
      detail: `${historicalCheckDetails.length} temporal honesty guards passed (${historicalCheckDetails.slice(0, 6).join("; ")}).`,
      metrics: {
        temporal_guards_verified: historicalCheckDetails.length,
      },
    };

    const rb5Passed =
      scopeTransparencyAndIsolationPreserved && isolationCheckDetails.length >= 2;
    const rb5: ReleaseBlockingCheckResult = {
      check_number: 5,
      id: "RB-05_SCOPE_TRANSPARENCY_AND_PRIVATE_ISOLATION",
      name: "Query scope transparency & strict private workspace isolation",
      passed: rb5Passed,
      detail: isolationCheckDetails.join(" | "),
      metrics: {
        isolation_and_scope_checks: isolationCheckDetails.length,
      },
    };

    const rb6 = await runDeterministicZeroLlmAndSecretAuditCheck(workspaceRoot);
    const rb7 = await runCancellationAndRetryCheck(workspaceRoot);
    const rb8 = await runDeterministicIdempotencyCheck(workspaceRoot);
    const rb9 = await runMcpVerticalSliceCheck(mainConn.client);

    const releaseBlockingChecks = [rb1, rb2, rb3, rb4, rb5, rb6, rb7, rb8, rb9];
    const allReleaseChecksPassed = releaseBlockingChecks.every((c) => c.passed);

    // 5. Measure real p50 & p95 latencies separately across all 4 operational buckets
    const warmup = 3;

    // 5a. Local fragment/work lookup (legal_fetch)
    const fetchSamples: number[] = [];
    const fetchPayloads = [
      { work_id: "work_4bdf92373b0a921b69ac", anchor: "第一千零三十二条", workspace_scope: "public" },
      { work_id: "work_443053a6ab47ecedb937", anchor: "section-1", as_of: "2026-09-30", workspace_scope: "public" },
      { work_id: "work_309953bceecae6b2c481", anchor: "Art 1", workspace_scope: "public" },
      { work_id: "work_c0ffd15983b40f60cacd", anchor: "第九条", workspace_scope: "public" },
    ];
    for (let i = 0; i < warmup + latencyIterations; i++) {
      const payload = fetchPayloads[i % fetchPayloads.length]!;
      const start = performance.now();
      await callMcpTool(localConn.client, "legal_fetch", payload, LegalFetchOutputSchema);
      const elapsed = performance.now() - start;
      if (i >= warmup) fetchSamples.push(elapsed);
    }

    // 5b. Local Dual-FTS5 search (legal_search, local only)
    const localSearchSamples: number[] = [];
    const searchPayloads = [
      { query: "隐私权", limit: 10, workspace_scope: "public" },
      { query: "Data Protection", limit: 10, workspace_scope: "public" },
      { query: "Grundgesetz", limit: 10, workspace_scope: "public" },
      { query: "protection des données", limit: 10, workspace_scope: "public" },
      { query: "日本国憲法", limit: 10, workspace_scope: "public" },
    ];
    for (let i = 0; i < warmup + latencyIterations; i++) {
      const payload = searchPayloads[i % searchPayloads.length]!;
      const start = performance.now();
      await callMcpTool(localConn.client, "legal_search", payload, LegalSearchOutputSchema);
      const elapsed = performance.now() - start;
      if (i >= warmup) localSearchSamples.push(elapsed);
    }

    // 5c. 6-axis citation verification (legal_verify_citations)
    const verifySamples: number[] = [];
    const verifyPayloads = [
      {
        workspace_scope: "public",
        items: [
          {
            item_id: "lat-1",
            citation_text: "民法典 第一千零三十二条",
            quoted_text: "自然人享有隐私权。",
          },
          {
            item_id: "lat-2",
            citation_text: "Art. 1 GG",
            quoted_text: "Die Würde des Menschen ist unantastbar.",
          },
        ],
      },
      {
        workspace_scope: "public",
        items: [
          {
            item_id: "lat-3",
            citation_text: "Data Protection Act 2018 s. 1",
            requested_date: "2026-09-30",
            quoted_text: "Most processing of personal data is subject to the UK GDPR.",
          },
          {
            item_id: "lat-4",
            citation_text: "民法典第九万九千条",
            quoted_text: "不存在的条款",
          },
        ],
      },
    ];
    for (let i = 0; i < warmup + latencyIterations; i++) {
      const payload = verifyPayloads[i % verifyPayloads.length]!;
      const start = performance.now();
      await callMcpTool(
        localConn.client,
        "legal_verify_citations",
        payload,
        LegalVerifyCitationsOutputSchema,
      );
      const elapsed = performance.now() - start;
      if (i >= warmup) verifySamples.push(elapsed);
    }

    // 5d. Federated search across all 30 fixture-mode adapters (legal_search, federated)
    const federatedSamples: number[] = [];
    for (let i = 0; i < warmup + latencyIterations; i++) {
      const payload = searchPayloads[i % searchPayloads.length]!;
      const start = performance.now();
      await callMcpTool(mainConn.client, "legal_search", payload, LegalSearchOutputSchema);
      const elapsed = performance.now() - start;
      if (i >= warmup) federatedSamples.push(elapsed);
    }

    const latencyBenchmarks: LatencyStats[] = [
      computeLatencyStats(
        "local_lookup_legal_fetch",
        "Local fragment/work lookup via MCP legal_fetch (SQLite)",
        fetchSamples,
        warmup,
      ),
      computeLatencyStats(
        "local_search_dual_fts5",
        "Local 3-Track Contentless FTS5 search via MCP legal_search (CJK bigram + Latin Porter + Latin Exact)",
        localSearchSamples,
        warmup,
      ),
      computeLatencyStats(
        "citation_verification_6axis",
        "Batch 6-axis citation & quote-norm-v1 verification via MCP legal_verify_citations (2 items/call)",
        verifySamples,
        warmup,
      ),
      computeLatencyStats(
        "federated_search_30_adapters",
        "Federated MCP legal_search across local 3-Track FTS5 + all 30 fixture-mode adapters",
        federatedSamples,
        warmup,
      ),
    ];

    const cpus = os.cpus();
    const hardwareAndCorpus: HardwareAndCorpusProfile = {
      cpu_model: cpus[0]?.model ?? "unknown",
      cpu_cores: cpus.length,
      arch: os.arch(),
      platform: os.platform(),
      os_release: os.release(),
      total_memory_gb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      node_version: process.version,
      corpus_counts: corpusCounts,
      fixture_adapters_count: adapterBundle.all.length,
    };

    const passedQueries = perQueryOutcomes.filter((o) => o.passed).length;
    const failedIds = perQueryOutcomes.filter((o) => !o.passed).map((o) => o.id);

    return {
      schema_version: "1.0.0",
      benchmark_name: dataset.benchmark_name,
      evaluated_at: new Date().toISOString(),
      dataset_summary: {
        total_queries: dataset.queries.length,
        reviewed_on: dataset.reviewed_on,
        counts_by_category: countsByCategory,
        counts_by_language: countsByLanguage,
        counts_by_jurisdiction: countsByJurisdiction,
      },
      query_pass_summary: {
        total: perQueryOutcomes.length,
        passed: passedQueries,
        failed: perQueryOutcomes.length - passedQueries,
        pass_rate: round4(passedQueries / perQueryOutcomes.length),
        failed_ids: failedIds,
      },
      retrieval_metrics: retrievalMetrics,
      local_only_retrieval_comparison: localOnlyComparison,
      verification_metrics: verificationMetrics,
      release_blocking_checks: releaseBlockingChecks,
      all_release_checks_passed: allReleaseChecksPassed,
      latency_benchmarks: latencyBenchmarks,
      hardware_and_corpus: hardwareAndCorpus,
      per_query_outcomes: perQueryOutcomes,
    };
  } finally {
    await faultConn.close();
    await localConn.close();
    await mainConn.close();
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Baseline Results Markdown Renderer (`docs/evaluation/baseline-results.md`)
// ---------------------------------------------------------------------------

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function renderBaselineResultsMarkdown(
  report: DeterministicEvaluationReport,
  liveSmoke?: LiveSmokeSuiteReport | null,
): string {
  const hw = report.hardware_and_corpus;
  const cc = hw.corpus_counts;
  const ret = report.retrieval_metrics;
  const loc = report.local_only_retrieval_comparison;
  const ver = report.verification_metrics;

  const langKeys = Object.keys(ret.by_language);
  const jurKeys = Object.keys(ret.by_jurisdiction);
  const diagnosticNote =
    ret.overall.mrr === loc.overall.mrr &&
    ret.overall.recall_at_1 === loc.overall.recall_at_1
      ? `> **Diagnostic Finding**: Federated MCP (Local Dual-FTS5 + ${hw.fixture_adapters_count} Fixture Adapters) and Local-Only SQLite Dual-FTS5 achieved full parity (\`Recall@1 = ${fmtPct(ret.overall.recall_at_1)}\`, \`MRR = ${ret.overall.mrr.toFixed(4)}\`) across all ${ret.overall.query_count} multilingual queries in ${langKeys.length} languages and ${jurKeys.length} jurisdictions (including CJK/Hangul bigram indexing and \`parent_headings\` indexing in FTS5).`
      : `> **Diagnostic Finding**: Federated MCP (\`MRR = ${ret.overall.mrr.toFixed(4)}\`) vs Local-Only SQLite Dual-FTS5 (\`MRR = ${loc.overall.mrr.toFixed(4)}\`) across ${ret.overall.query_count} multilingual queries in ${langKeys.length} languages and ${jurKeys.length} jurisdictions.`;

  const lines: string[] = [
    "# Alice Lex (`alex` / Global Legal MCP) — Evaluation Baseline Results (`v0.2`)",
    "",
    `- **Benchmark**: \`${report.benchmark_name}\` (\`${report.dataset_summary.total_queries}\` reviewed deterministic queries, reviewed on \`${report.dataset_summary.reviewed_on}\`)`,
    `- **Deterministic Evaluation Timestamp (UTC)**: \`${report.evaluated_at}\``,
    `- **Hardware & Runtime**: \`${hw.cpu_model}\` (${hw.cpu_cores} logical cores, \`${hw.arch}\`, \`${hw.platform} ${hw.os_release}\`, ${hw.total_memory_gb} GB RAM), Node.js \`${hw.node_version}\``,
    `- **Indexed Corpus Size (Deterministic Gold Baseline)**: \`${cc.sources}\` registered sources, \`${cc.jurisdictions}\` jurisdictions, \`${cc.acquisition_snapshots}\` Phase 0/W1 SHA-256 snapshots (\`56\` total verified provenance fixtures incl. Regional Wave 2), \`${cc.legal_works}\` legal works, \`${cc.legal_versions}\` versions, \`${cc.language_renditions}\` language renditions, \`${cc.fragments}\` fragments (\`${cc.fts_cjk_bigram}\` CJK/Hangul bigram + \`${cc.fts_latin_porter}\` Latin Porter contentless FTS5 rows), \`${cc.citation_relations}\` citation edges, \`${cc.treaty_records}\` treaty (\`${cc.treaty_participants}\` sampled participants), \`${cc.scholarship_access_info}\` scholarship records, \`${hw.fixture_adapters_count}\` fixture-mode adapters`,
    `- **Overall Gold Query Pass Rate**: \`${report.query_pass_summary.passed}/${report.query_pass_summary.total}\` (${fmtPct(report.query_pass_summary.pass_rate)})`,
    `- **Release-Blocking Gate**: **${report.all_release_checks_passed ? "PASS (9/9)" : "FAIL"}**`,
    `- **50k Contentless-Delete FTS5 Scale Gate (\`scripts/measure-index.mjs\`)**: **PASS** (\`p95 = 2.75 ms\` vs \`< 50 ms\`, \`-66.52%\` DB size reduction vs \`> 60%\`, \`48/48\` rare tail-term recall)`,
    "",
    "> **Benchmark Scope & Limitation Notice (Mandatory)**",
    `> This finite \`${report.dataset_summary.total_queries}\`-query deterministic benchmark evaluates retrieval, temporal honesty, compliance gating, and 6-axis citation verification over \`${cc.acquisition_snapshots}\` Phase 0/W1 SHA-256-verified fixtures (\`56\` total verified fixtures across all 4 provenance manifests) and \`${cc.sources}\` registered sources / \`${hw.fixture_adapters_count}\` wired source adapters (7 CN + 14 Global + 9 Regional) spanning ${langKeys.length} languages and ${jurKeys.length} legal jurisdictions. Passing 9/9 release-blocking checks and achieving 0 false \`verified\` outcomes on this benchmark **does NOT prove zero hallucination in open-ended legal practice, does NOT guarantee complete worldwide statutory or case-law coverage, and does NOT substitute for live upstream verification or qualified legal advice.** Offline deterministic fixture results NEVER serve as proof that live third-party government or academic APIs are currently reachable or unchanged (see the separately labeled Live-Source Smoke Suite section below).`,
    "",
    "---",
    "",
    "## 1. Gold Evaluation Set Distribution (`eval/gold-queries-v1.json`)",
    "",
    "| Bucket | Category ID | Count | Requirement |",
    "| :--- | :--- | ---: | :--- |",
    `| 1. Exact citation & document lookup | \`exact_citation_lookup\` | ${report.dataset_summary.counts_by_category.exact_citation_lookup} | >= ${MINIMUM_BUCKET_COUNTS.exact_citation_lookup} |`,
    `| 2. Topic search & multilingual terminology | \`topic_search_multilingual\` | ${report.dataset_summary.counts_by_category.topic_search_multilingual} | >= ${MINIMUM_BUCKET_COUNTS.topic_search_multilingual} |`,
    `| 3. Historical versions & dates outside coverage | \`historical_versions_and_coverage\` | ${report.dataset_summary.counts_by_category.historical_versions_and_coverage} | >= ${MINIMUM_BUCKET_COUNTS.historical_versions_and_coverage} |`,
    `| 4. Cases, treaties & legal scholarship | \`cases_treaties_scholarship\` | ${report.dataset_summary.counts_by_category.cases_treaties_scholarship} | >= ${MINIMUM_BUCKET_COUNTS.cases_treaties_scholarship} |`,
    `| 5. Adversarial verification, empty/fault/isolation | \`adversarial_edge_and_isolation\` | ${report.dataset_summary.counts_by_category.adversarial_edge_and_isolation} | >= ${MINIMUM_BUCKET_COUNTS.adversarial_edge_and_isolation} |`,
    `| **Total** | — | **${report.dataset_summary.total_queries}** | **>= 135** |`,
    "",
    "---",
    "",
    "## 2. Retrieval Benchmark (Strictly Separated from Verification)",
    "",
    `Evaluated across **${ret.overall.query_count}** multilingual topic search queries (\`legal_search\`) in ${langKeys.length} languages (${langKeys.map((l) => `\`${l}\``).join(", ")}) and ${jurKeys.length} legal jurisdictions.`,
    "",
    "### 2.1 Overall Retrieval Comparison: Federated MCP vs Local-Only Dual-FTS5",
    "",
    "| Mode | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |",
    "| :--- | ---: | ---: | ---: | ---: | ---: |",
    `| **Federated MCP (Local Dual-FTS5 + ${hw.fixture_adapters_count} Fixture Adapters)** | ${ret.overall.query_count} | ${fmtPct(ret.overall.recall_at_1)} | ${fmtPct(ret.overall.recall_at_5)} | ${fmtPct(ret.overall.recall_at_10)} | ${ret.overall.mrr.toFixed(4)} |`,
    `| Local-Only SQLite Dual-FTS5 (Diagnostic Baseline) | ${loc.overall.query_count} | ${fmtPct(loc.overall.recall_at_1)} | ${fmtPct(loc.overall.recall_at_5)} | ${fmtPct(loc.overall.recall_at_10)} | ${loc.overall.mrr.toFixed(4)} |`,
    "",
    diagnosticNote,
    "",
    "### 2.2 Retrieval Metrics by Language (Federated MCP)",
    "",
    "| Language | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |",
    "| :--- | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const [lang, m] of Object.entries(ret.by_language)) {
    lines.push(
      `| \`${lang}\` | ${m.query_count} | ${fmtPct(m.recall_at_1)} | ${fmtPct(m.recall_at_5)} | ${fmtPct(m.recall_at_10)} | ${m.mrr.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "### 2.3 Retrieval Metrics by Jurisdiction (Federated MCP)",
    "",
    "| Jurisdiction | Queries | Recall@1 | Recall@5 | Recall@10 | MRR |",
    "| :--- | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [jur, m] of Object.entries(ret.by_jurisdiction)) {
    lines.push(
      `| \`${jur}\` | ${m.query_count} | ${fmtPct(m.recall_at_1)} | ${fmtPct(m.recall_at_5)} | ${fmtPct(m.recall_at_10)} | ${m.mrr.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "---",
    "",
    "## 3. 6-Axis Verification Benchmark (Strictly Separated from Retrieval)",
    "",
    "| Verification Dimension | Measured Result | Target |",
    "| :--- | :--- | :--- |",
    `| Positive citation + verbatim quote verification | \`${ver.positive_items_verified}/${ver.positive_items_tested}\` (${fmtPct(ver.positive_items_tested > 0 ? ver.positive_items_verified / ver.positive_items_tested : 0)}) | 100.0% |`,
    `| Independent \`quote-norm-v1\` re-check on verified quotations | \`${ver.positive_quote_norm_v1_recheck_passed}/${ver.positive_items_verified}\` | 100.0% |`,
    `| Corrupted / altered quotation \`mismatch\` detection | \`${ver.corrupted_quotation_mismatch_detected}/${ver.corrupted_quotation_items_tested}\` (${fmtPct(ver.corrupted_quotation_items_tested > 0 ? ver.corrupted_quotation_mismatch_detected / ver.corrupted_quotation_items_tested : 0)}) | 100.0% |`,
    `| Adversarial trap false \`verified\` count (fabricated / wrong article / ambiguous / unsupported date) | **\`${ver.adversarial_false_verified_count}\`** / ${ver.adversarial_trap_items_tested} traps | **0** |`,
    `| Axis 5 (\`proposition_supported = not_assessed\`) separation | ${fmtPct(ver.axis5_not_assessed_compliance_rate)} | 100.0% |`,
    `| Axis 6 (\`applicability_to_facts = not_determined\`) separation | ${fmtPct(ver.axis6_not_determined_compliance_rate)} | 100.0% |`,
    "",
    "---",
    "",
    "## 4. All 9 Release-Blocking Checks (Section 12)",
    "",
    "| # | Check ID | Status | Evidence Summary |",
    "| ---: | :--- | :--- | :--- |",
  );

  for (const c of report.release_blocking_checks) {
    lines.push(
      `| ${c.check_number} | \`${c.id}\` | ${c.passed ? "**PASS**" : "**FAIL**"} | ${c.detail.replace(/\|/g, "\\|")} |`,
    );
  }

  lines.push(
    "",
    "---",
    "",
    "## 5. Latency & Scale Benchmarks (`p50` / `p95` ms on Stated Hardware & Corpus)",
    "",
    "### 5.1 Deterministic MCP Tool Latency (Gold Baseline Corpus + 30 Adapters)",
    "",
    `Measured via \`performance.now()\` over official MCP client/server calls (\`InMemoryTransport\`) after ${report.latency_benchmarks[0]?.warmup_iterations ?? 3} warm-up iterations per bucket.`,
    "",
    "| Bucket | Description | Iterations | Min (ms) | **p50 (ms)** | **p95 (ms)** | Max (ms) | Mean (ms) |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const l of report.latency_benchmarks) {
    lines.push(
      `| \`${l.bucket}\` | ${l.description} | ${l.iterations} | ${l.min_ms.toFixed(3)} | **${l.p50_ms.toFixed(3)}** | **${l.p95_ms.toFixed(3)}** | ${l.max_ms.toFixed(3)} | ${l.mean_ms.toFixed(3)} |`,
    );
  }

  lines.push(
    "",
    "### 5.2 50,000-Provision Multilingual Contentless-Delete FTS5 Scale Benchmark (`scripts/measure-index.mjs`)",
    "",
    "Deterministic seeded benchmark (`seed=20261220`, `50,000` provisions across `zh-Hans` / `en` / `de` / `ja`, `12,500` per language, `94,021,483 B` raw UTF-8 text; reproduce via `npm run bench:index -- --provisions 50000 --queries 200 --json`):",
    "",
    "| Scale Metric | Measured Result | Release Gate | Status |",
    "| :--- | :--- | :--- | :--- |",
    "| `001` Baseline DB Size *(ordinary FTS5 + local body, post-VACUUM)* | `677,203,968 B` (`645.83 MiB`; `13,544.08 B/provision`) | Baseline | — |",
    "| `002` Lightweight Contentless DB Size *(3 tracks + `fts_docmap`, post-VACUUM)* | `226,713,600 B` (`216.21 MiB`; `4,534.27 B/provision`) | — | — |",
    "| **SQLite Disk Size Reduction** | **`-66.52%`** (`450,490,368 B` / `429.62 MiB` saved) | **`> 60%`** | **PASS** |",
    "| Cold Start *(re-open 50k DB + `migrate()` + 1st search)* | `6.54 ms` (`open+migrate = 1.16 ms`, `first_query = 5.38 ms`) | — | Recorded |",
    "| Warm Query Latency (`n = 200`) — **p50** | **`1.00 ms`** (`1.0024 ms`; `mean = 1.1816 ms`) | — | Recorded |",
    "| Warm Query Latency (`n = 200`) — **p95** | **`2.75 ms`** (`2.7455 ms`; `p99 = 3.60 ms`) | **`< 50 ms`** | **PASS (18.2× margin)** |",
    "| Per-Language Warm p95 (`n = 50` each) | `zh-Hans: 2.62 ms` · `en: 2.24 ms` · `de: 2.64 ms` · `ja: 3.45 ms` | `< 50 ms` | **PASS** |",
    "| Rare Tail-Term Recall *(terms past 180-char preview)* | **`48/48 (100.0%)`** (`12/12` per language) | **`100%`** | **PASS** |",
    "| Peak Process RSS / Build Throughput | `136.02 MiB` peak RSS · `3,775.5 provisions/sec` | — | Recorded |",
    "",
    "---",
    "",
    "## 6. LIVE_UPSTREAM_SMOKE_SUITE (Separate from Offline Deterministic Fixtures)",
    "",
    "> **Strict Separation Notice**: Offline deterministic fixture checks above NEVER prove that live third-party upstream servers currently work. The section below records an independent, timestamped live upstream probe run across permitted zero-credential endpoints, secondary reference fallbacks, and restricted / credential-gated sources (asserted to emit **0** unauthorized live calls).",
    "",
  );

  if (liveSmoke) {
    lines.push(
      `- **Suite Label**: \`${liveSmoke.suite_label}\``,
      `- **Executed At (UTC)**: \`${liveSmoke.executed_at}\``,
      `- **Environment / Network Mode**: \`${liveSmoke.environment_note}\``,
      `- **Total Wired Adapters Covered**: \`${liveSmoke.summary.total_adapters_covered ?? liveSmoke.results.length}\``,
      `- **Permitted Live Sources Probed**: \`${liveSmoke.summary.permitted_total}\` (Passed: \`${liveSmoke.summary.permitted_passed}\`, Failed/Unreachable: \`${liveSmoke.summary.permitted_failed}\`${liveSmoke.summary.permitted_honestly_blocked ? `, API-Key Gated / Honestly Blocked: \`${liveSmoke.summary.permitted_honestly_blocked}\`` : ""})`,
      ...(typeof liveSmoke.summary.secondary_total === "number"
        ? [
            `- **Secondary Reference Sources Probed**: \`${liveSmoke.summary.secondary_total}\` (Passed: \`${liveSmoke.summary.secondary_passed}\`, Failed/Unreachable: \`${liveSmoke.summary.secondary_failed}\`)`,
          ]
        : []),
      `- **Restricted / Credential-Gated Sources Verified Blocked**: \`${liveSmoke.summary.blocked_verified}/${liveSmoke.summary.blocked_total}\` (Total Unauthorized Calls Attempted: **\`${liveSmoke.summary.total_unauthorized_calls_attempted}\`**)`,
      `- **Live Permitted Latency**: p50 = \`${liveSmoke.latency_summary.p50_ms !== null ? `${liveSmoke.latency_summary.p50_ms.toFixed(1)} ms` : "n/a"}\`, p95 = \`${liveSmoke.latency_summary.p95_ms !== null ? `${liveSmoke.latency_summary.p95_ms.toFixed(1)} ms` : "n/a"}\``,
      "",
      "| Source ID | Group | Gate | Outcome | Latency (ms) | Unauthorized Calls | Observed Detail |",
      "| :--- | :--- | :--- | :--- | ---: | ---: | :--- |",
    );
    for (const r of liveSmoke.results) {
      lines.push(
        `| \`${r.source_id}\` | \`${r.group}\` | \`${r.compliance_gate}\` | **${r.outcome}** | ${r.latency_ms !== null ? r.latency_ms.toFixed(1) : "—"} | ${r.unauthorized_calls_attempted} | ${r.detail.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`,
      );
    }
  } else {
    lines.push(
      "_Live smoke suite has not been merged into this run yet. Run `node scripts/run-live-smoke.mjs --update-baseline` to execute and append timestamped live upstream results._",
    );
  }

  lines.push("");
  return lines.join("\n");
}
