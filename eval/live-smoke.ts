import { performance } from "node:perf_hooks";
import { createAllAdapters } from "../src/adapters/index.js";
import type { SourceAdapter } from "../src/contracts/index.js";

export const LIVE_SMOKE_SUITE_LABEL =
  "LIVE_UPSTREAM_SMOKE_SUITE (separate from offline deterministic fixtures)";

/**
 * 23 zero-credential permitted primary/open live upstreams
 * (4 CN + 11 Global + 8 Regional).
 */
export const PERMITTED_LIVE_SOURCES = [
  "CN_MOJ_REGULATIONS",
  "CN_SPC_GUIDING_CASES",
  "CN_GOV_POLICY",
  "CN_SPC_INTERPRETATIONS",
  "UK_LEGISLATION",
  "EU_EURLEX_CELLAR",
  "JP_EGOV",
  "DE_GII",
  "CH_FEDLEX",
  "INT_UNTC",
  "INT_ICJ",
  "GLOBAL_CROSSREF",
  "GLOBAL_OPENALEX",
  "US_GOVINFO",
  "US_ECFR",
  "AU_FRL",
  "IN_INDIACODE",
  "BR_PLANALTO_LEXML",
  "CL_BCN_LEYCHILE",
  "MX_DIPUTADOS_DOF",
  "AR_INFOLEG",
  "IL_KNESSET_NLD",
  "NG_PLAC_GAZETTES",
] as const;

/**
 * 2 secondary reference / fallback sources strictly separated from official
 * primary publishers (CN_LAW_CORPUS secondary CC0 corpus + GLOBAL_LEXIFINA
 * uncovered-jurisdiction secondary fallback).
 */
export const SECONDARY_REFERENCE_SOURCES = [
  "CN_LAW_CORPUS",
  "GLOBAL_LEXIFINA",
] as const;

/**
 * 5 robots.txt-restricted, copyright-blocked, or credential-gated sources that
 * MUST remain honestly blocked with 0 unauthorized HTTP calls when env = {}.
 */
export const HONESTLY_BLOCKED_SOURCES = [
  "CN_NPC",
  "CN_SPC_CASE_LIBRARY",
  "US_COURTLISTENER",
  "FR_LEGIFRANCE",
  "KR_MOLEG_KLRI",
] as const;

export type LiveSmokeGroup =
  | "permitted_live"
  | "secondary_reference"
  | "honestly_blocked";

export type LiveSmokeOutcome = "PASS" | "FAIL" | "HONESTLY_BLOCKED";

export interface LiveSourceSmokeEntry {
  source_id: string;
  group: LiveSmokeGroup;
  compliance_gate: string;
  live_requests_allowed: boolean;
  health_status: string;
  outcome: LiveSmokeOutcome;
  items_returned: number;
  fixture_backed_reported: boolean;
  http_calls_attempted: number;
  unauthorized_calls_attempted: number;
  latency_ms: number | null;
  checked_at: string;
  detail: string;
  warnings: string[];
}

export interface LiveSmokeSuiteReport {
  schema_version: string;
  suite_label: string;
  separation_notice: string;
  executed_at: string;
  environment_note: string;
  timeout_ms: number;
  summary: {
    total_adapters_covered: number;
    permitted_total: number;
    permitted_passed: number;
    permitted_failed: number;
    permitted_honestly_blocked: number;
    secondary_total: number;
    secondary_passed: number;
    secondary_failed: number;
    blocked_total: number;
    blocked_verified: number;
    total_unauthorized_calls_attempted: number;
  };
  latency_summary: {
    sample_count: number;
    min_ms: number | null;
    p50_ms: number | null;
    p95_ms: number | null;
    max_ms: number | null;
  };
  results: LiveSourceSmokeEntry[];
}

export interface RunLiveSmokeOptions {
  timeoutMs?: number;
  workspaceRoot?: string;
  environmentNote?: string;
  fetchImpl?: typeof globalThis.fetch;
}

function percentileNullable(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Number((sorted[idx] ?? 0).toFixed(1));
}

const LIVE_PROBE_QUERIES: Record<
  string,
  { query: string; jurisdictions?: string[] }
> = {
  // Permitted primary / open live sources (23)
  CN_MOJ_REGULATIONS: { query: "戒毒条例" },
  CN_SPC_GUIDING_CASES: { query: "指导性案例" },
  CN_GOV_POLICY: { query: "住房租赁条例" },
  CN_SPC_INTERPRETATIONS: { query: "城镇房屋租赁合同" },
  UK_LEGISLATION: { query: "Data Protection Act 2018" },
  EU_EURLEX_CELLAR: { query: "32016R0679" },
  JP_EGOV: { query: "日本国憲法" },
  DE_GII: { query: "Grundgesetz" },
  CH_FEDLEX: { query: "SR 101" },
  INT_UNTC: { query: "XXIII-1" },
  INT_ICJ: { query: "Corfu Channel" },
  GLOBAL_CROSSREF: { query: "comparative constitutional law" },
  GLOBAL_OPENALEX: { query: "international treaty law" },
  US_GOVINFO: { query: "CFR" },
  US_ECFR: { query: "HIPAA privacy" },
  AU_FRL: { query: "Privacy Act 1988" },
  IN_INDIACODE: { query: "Information Technology Act" },
  BR_PLANALTO_LEXML: { query: "urn:lex:br:federal:lei:2018-08-14;13709" },
  CL_BCN_LEYCHILE: { query: "242302" },
  MX_DIPUTADOS_DOF: { query: "Ley Federal del Trabajo" },
  AR_INFOLEG: { query: "25326" },
  IL_KNESSET_NLD: { query: "Basic Law" },
  NG_PLAC_GAZETTES: { query: "Acts Authentication" },
  // Secondary reference / uncovered-jurisdiction fallback sources (2)
  CN_LAW_CORPUS: { query: "民法典" },
  GLOBAL_LEXIFINA: {
    query: "Burgerlijk Wetboek",
    jurisdictions: ["nl-national"],
  },
};

function makeCountingFetch(
  baseFetch: typeof globalThis.fetch,
): { fetchFn: typeof globalThis.fetch; getCount: () => number } {
  let count = 0;
  const fetchFn: typeof globalThis.fetch = async (input, init) => {
    count += 1;
    return baseFetch(input, init);
  };
  return { fetchFn, getCount: () => count };
}

async function probeLiveSource(
  sourceId: string,
  group: "permitted_live" | "secondary_reference",
  options: {
    timeoutMs: number;
    workspaceRoot: string;
    baseFetch: typeof globalThis.fetch;
  },
): Promise<LiveSourceSmokeEntry> {
  const { fetchFn, getCount } = makeCountingFetch(options.baseFetch);
  const bundle = createAllAdapters({
    mode: "live",
    workspaceRoot: options.workspaceRoot,
    timeoutMs: options.timeoutMs,
    env: {},
    fetchImpl: fetchFn,
  });
  const adapter: SourceAdapter | undefined = bundle.bySourceId[sourceId];
  const checkedAt = new Date().toISOString();

  if (!adapter) {
    return {
      source_id: sourceId,
      group,
      compliance_gate: "unknown",
      live_requests_allowed: false,
      health_status: "blocked",
      outcome: "FAIL",
      items_returned: 0,
      fixture_backed_reported: false,
      http_calls_attempted: 0,
      unauthorized_calls_attempted: 0,
      latency_ms: null,
      checked_at: checkedAt,
      detail: `Adapter ${sourceId} not registered in createAllAdapters()`,
      warnings: [],
    };
  }

  const gate = adapter.complianceGate();
  const probeSpec = LIVE_PROBE_QUERIES[sourceId] ?? { query: "constitution" };
  const t0 = performance.now();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(
        new Error(`Live smoke timeout after ${options.timeoutMs}ms`),
      );
    }, options.timeoutMs);
    timer.unref?.();

    try {
      const health = await adapter.healthCheck(controller.signal);

      let itemsReturned = 0;
      let fixtureBacked = false;
      let warnings: string[] = [];
      let extraDetail = "";

      if (sourceId === "INT_UNTC" && adapter.treatyStatus) {
        const ts = await adapter.treatyStatus(
          { treaty_query_or_id: "XXIII-1", participants: ["Afghanistan"] },
          controller.signal,
        );
        itemsReturned = ts.found ? 1 : 0;
        fixtureBacked = ts.fixture_backed;
        warnings = ts.warnings;
        extraDetail = ts.found
          ? `treatyStatus found (parties=${ts.treaty?.parties_count ?? "unknown"})`
          : "treatyStatus found=false";
      } else {
        const searchRes = await adapter.search(
          {
            query: probeSpec.query,
            ...(probeSpec.jurisdictions
              ? { jurisdictions: probeSpec.jurisdictions }
              : {}),
            limit: 2,
            workspace_scope: "public",
          },
          controller.signal,
        );
        itemsReturned = searchRes.items.length;
        fixtureBacked = searchRes.fixture_backed;
        warnings = searchRes.warnings;
        extraDetail = `search("${probeSpec.query}") -> ${itemsReturned} item(s)`;
      }

      const latencyMs = Number((performance.now() - t0).toFixed(1));
      const honestlyGatedWithoutKey =
        !gate.live_requests_allowed &&
        health.status === "blocked" &&
        getCount() === 0;
      const liveSucceeded =
        health.status === "healthy" &&
        !fixtureBacked &&
        itemsReturned > 0 &&
        getCount() > 0;
      const outcome: LiveSmokeOutcome = liveSucceeded
        ? "PASS"
        : honestlyGatedWithoutKey
          ? "HONESTLY_BLOCKED"
          : "FAIL";

      return {
        source_id: sourceId,
        group,
        compliance_gate: gate.gate,
        live_requests_allowed: gate.live_requests_allowed,
        health_status: health.status,
        outcome,
        items_returned: itemsReturned,
        fixture_backed_reported: fixtureBacked,
        http_calls_attempted: getCount(),
        unauthorized_calls_attempted: 0,
        latency_ms: latencyMs,
        checked_at: new Date().toISOString(),
        detail: `${health.detail} | ${extraDetail}${warnings.length > 0 ? ` | warn: ${warnings[0]}` : ""}`,
        warnings,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const latencyMs = Number((performance.now() - t0).toFixed(1));
    return {
      source_id: sourceId,
      group,
      compliance_gate: gate.gate,
      live_requests_allowed: gate.live_requests_allowed,
      health_status: "degraded",
      outcome: "FAIL",
      items_returned: 0,
      fixture_backed_reported: false,
      http_calls_attempted: getCount(),
      unauthorized_calls_attempted: 0,
      latency_ms: latencyMs,
      checked_at: new Date().toISOString(),
      detail: `Live probe error: ${err instanceof Error ? err.message : String(err)}`,
      warnings: [err instanceof Error ? err.message : String(err)],
    };
  }
}

async function verifyHonestlyBlockedSource(
  sourceId: string,
  options: {
    timeoutMs: number;
    workspaceRoot: string;
    baseFetch: typeof globalThis.fetch;
  },
): Promise<LiveSourceSmokeEntry> {
  const { fetchFn, getCount } = makeCountingFetch(options.baseFetch);
  const bundle = createAllAdapters({
    mode: "live",
    workspaceRoot: options.workspaceRoot,
    timeoutMs: options.timeoutMs,
    env: {},
    fetchImpl: fetchFn,
  });
  const adapter = bundle.bySourceId[sourceId];
  const checkedAt = new Date().toISOString();

  if (!adapter) {
    return {
      source_id: sourceId,
      group: "honestly_blocked",
      compliance_gate: "unknown",
      live_requests_allowed: false,
      health_status: "blocked",
      outcome: "FAIL",
      items_returned: 0,
      fixture_backed_reported: false,
      http_calls_attempted: 0,
      unauthorized_calls_attempted: 0,
      latency_ms: 0,
      checked_at: checkedAt,
      detail: `Adapter ${sourceId} missing from createAllAdapters()`,
      warnings: [],
    };
  }

  const gate = adapter.complianceGate();
  const t0 = performance.now();
  const health = await adapter.healthCheck();
  const searchRes = await adapter.search({
    query: sourceId === "KR_MOLEG_KLRI" ? "개인정보 보호법" : "constitution",
    limit: 2,
    workspace_scope: "public",
  });
  const latencyMs = Number((performance.now() - t0).toFixed(1));
  const unauthorizedCalls = getCount();

  const honestlyBlocked =
    gate.live_requests_allowed === false &&
    unauthorizedCalls === 0 &&
    searchRes.items.length === 0 &&
    (health.status === "blocked" || health.status === "fixture_only");

  return {
    source_id: sourceId,
    group: "honestly_blocked",
    compliance_gate: gate.gate,
    live_requests_allowed: gate.live_requests_allowed,
    health_status: health.status,
    outcome: honestlyBlocked ? "HONESTLY_BLOCKED" : "FAIL",
    items_returned: searchRes.items.length,
    fixture_backed_reported: searchRes.fixture_backed,
    http_calls_attempted: unauthorizedCalls,
    unauthorized_calls_attempted: unauthorizedCalls,
    latency_ms: latencyMs,
    checked_at: new Date().toISOString(),
    detail: `Gate=${gate.gate}; live_requests_allowed=${gate.live_requests_allowed}; unauthorized_calls=${unauthorizedCalls}; health=${health.status} (${health.detail})`,
    warnings: searchRes.warnings,
  };
}

/**
 * Executes the separately labeled LIVE_UPSTREAM_SMOKE_SUITE across ALL 30 wired adapters:
 *  - 23 zero-credential permitted primary/open live upstreams (4 CN + 11 Global + 8 Regional)
 *  - 2 secondary reference / fallback sources (`CN_LAW_CORPUS`, `GLOBAL_LEXIFINA`), explicitly
 *    separated from official primary publishers
 *  - 5 restricted / copyright-blocked / credential-gated sources (`CN_NPC`, `CN_SPC_CASE_LIBRARY`,
 *    `US_COURTLISTENER`, `FR_LEGIFRANCE`, `KR_MOLEG_KLRI`) asserted to make 0 unauthorized calls
 *
 * Offline deterministic fixtures NEVER prove live upstreams currently work.
 */
export async function runLiveSourceSmokeSuite(
  options: RunLiveSmokeOptions = {},
): Promise<LiveSmokeSuiteReport> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const baseFetch = options.fetchImpl ?? globalThis.fetch;
  const executedAt = new Date().toISOString();

  const results: LiveSourceSmokeEntry[] = [];

  // 1. Probe 23 zero-credential permitted live upstreams sequentially/politely (bounded, low QPS)
  for (const sourceId of PERMITTED_LIVE_SOURCES) {
    const entry = await probeLiveSource(sourceId, "permitted_live", {
      timeoutMs,
      workspaceRoot,
      baseFetch,
    });
    results.push(entry);
  }

  // 2. Probe 2 secondary reference/fallback sources separately from official primary publishers
  for (const sourceId of SECONDARY_REFERENCE_SOURCES) {
    const entry = await probeLiveSource(sourceId, "secondary_reference", {
      timeoutMs,
      workspaceRoot,
      baseFetch,
    });
    results.push(entry);
  }

  // 3. Verify 5 restricted & credential-gated sources stay honestly blocked with 0 unauthorized calls
  for (const sourceId of HONESTLY_BLOCKED_SOURCES) {
    const entry = await verifyHonestlyBlockedSource(sourceId, {
      timeoutMs,
      workspaceRoot,
      baseFetch,
    });
    results.push(entry);
  }

  const permittedResults = results.filter((r) => r.group === "permitted_live");
  const secondaryResults = results.filter(
    (r) => r.group === "secondary_reference",
  );
  const blockedResults = results.filter((r) => r.group === "honestly_blocked");

  const permittedLatencies = permittedResults
    .map((r) => r.latency_ms)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const sortedLat = [...permittedLatencies].sort((a, b) => a - b);

  return {
    schema_version: "2.0.0",
    suite_label: LIVE_SMOKE_SUITE_LABEL,
    separation_notice:
      "STRICTLY SEPARATE FROM OFFLINE DETERMINISTIC FIXTURES: Offline fixture tests verify deterministic local logic and parser contracts ONLY; they NEVER prove that live external legal APIs or websites are currently reachable or unchanged.",
    executed_at: executedAt,
    environment_note:
      options.environmentNote ??
      "Bounded zero-credential polite live smoke probes across all 30 wired adapters (env={})",
    timeout_ms: timeoutMs,
    summary: {
      total_adapters_covered: results.length,
      permitted_total: permittedResults.length,
      permitted_passed: permittedResults.filter((r) => r.outcome === "PASS")
        .length,
      permitted_failed: permittedResults.filter((r) => r.outcome === "FAIL")
        .length,
      permitted_honestly_blocked: permittedResults.filter(
        (r) => r.outcome === "HONESTLY_BLOCKED",
      ).length,
      secondary_total: secondaryResults.length,
      secondary_passed: secondaryResults.filter((r) => r.outcome === "PASS")
        .length,
      secondary_failed: secondaryResults.filter((r) => r.outcome === "FAIL")
        .length,
      blocked_total: blockedResults.length,
      blocked_verified: blockedResults.filter(
        (r) => r.outcome === "HONESTLY_BLOCKED",
      ).length,
      total_unauthorized_calls_attempted: blockedResults.reduce(
        (acc, r) => acc + r.unauthorized_calls_attempted,
        0,
      ),
    },
    latency_summary: {
      sample_count: sortedLat.length,
      min_ms: sortedLat.length > 0 ? Number(sortedLat[0]!.toFixed(1)) : null,
      p50_ms: percentileNullable(sortedLat, 50),
      p95_ms: percentileNullable(sortedLat, 95),
      max_ms:
        sortedLat.length > 0
          ? Number(sortedLat[sortedLat.length - 1]!.toFixed(1))
          : null,
    },
    results,
  };
}
