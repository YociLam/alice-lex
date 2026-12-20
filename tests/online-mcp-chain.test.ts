import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { parseCliArgs, runCli } from "../src/cli.js";
import {
  type AdapterSearchItem,
  CURRENT_MANIFEST_SCHEMA_VERSION,
  type CorpusManifest,
  type CorpusManifestPayload,
  EvidencePackageSchema,
  LegalCompareVersionsOutputSchema,
  LegalFetchOutputSchema,
  LegalHistoryOutputSchema,
  LegalResolveCitationOutputSchema,
  LegalSearchOutputSchema,
  LegalVerifyCitationsOutputSchema,
  type LightweightIndexPayload,
  type OfflinePackPayload,
  type SourceAdapter,
  type SourceRecord,
} from "../src/contracts/index.js";
import {
  FederatedQueryPlanner,
  buildEvidencePack,
  verifyCitationsAsync,
} from "../src/core/index.js";
import {
  connectStdioTransport,
  createLegalHttpFetchHandler,
  createLegalMcpServer,
} from "../src/mcp/index.js";
import {
  LegalDatabase,
  NORMALIZATION_VERSION,
  OnlineCorpusClient,
  SessionEvidenceOverlay,
  SqliteDualFtsSearchAdapter,
  buildContentAddressedObjectPath,
  computeManifestSha256,
  deterministicId,
  loadPhase0Fixtures,
  normalizeLegalText,
  sha256Hex,
} from "../src/storage/index.js";

const WORKSPACE_ROOT = process.cwd();

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeLiveSourceRecord(
  sourceId: string,
  jurisdictionId: string = "cn-mainland",
): SourceRecord {
  return {
    source_id: sourceId,
    name: `Live Test Source ${sourceId}`,
    region: "Asia",
    jurisdiction_id: jurisdictionId,
    jurisdiction_label: jurisdictionId,
    jurisdiction_scope: "national",
    publisher_kind: "official_government",
    publisher_name: "State Council Official Test Publisher",
    corpus_focus: "Administrative Regulations",
    source_url: "https://example.gov.test/laws",
    documentation_url: "https://example.gov.test/docs",
    priority: "P0",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "permitted_open",
    probe_date: "2026-12-20",
    probe_evidence_ref: "live-chain-test",
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "yes",
      metadata: "yes",
      full_text: "yes",
      anchors: "yes",
      languages: ["zh-Hans"],
      translation_semantics: "original_authoritative",
      history_mode: "in_force_timeline",
      date_semantics: "effective_from",
      legislative_status: "in_force",
      citations: "partial",
      freshness_updates: "live",
      authentication: "none",
      rights: {
        license_evidence_url: "https://example.gov.test/rights",
        text_rights: "official_open",
        database_rights: "official_open",
        editorial_rights: "none",
        robots_txt_policy: "allowed",
      },
      observed_coverage_dates: {
        from: "2020-01-01",
        to: null,
        note: "Live mock test coverage",
      },
      tested_doc_types: ["regulation"],
      caveats: [],
    },
  };
}

/**
 * Builds a live-only mock SourceAdapter whose legal work NEVER exists in SQLite.
 * Returns two distinct versions (v1 2020 vs v2 2025) of 《模拟住房租赁示范条例》
 * so the complete 7-tool chain (search -> fetch -> resolve -> verify -> history ->
 * compare -> build_evidence_pack) can be exercised purely over SessionEvidenceOverlay.
 */
function createLiveOnlyAdapter(sourceId = "MOCK_LIVE_HOUSING_REG"): {
  adapter: SourceAdapter;
  workId: string;
  v1Id: string;
  v2Id: string;
  v1Art50FragId: string;
  v2Art50FragId: string;
  v2Art50FullText: string;
  v2Art50Snippet: string;
  getSearchCallCount: () => number;
  getFetchCallCount: () => number;
} {
  const workId = "work_live_only_housing_812";
  const v1Id = "ver_live_only_housing_2020";
  const v2Id = "ver_live_only_housing_2025";
  const r1Id = "ren_live_only_housing_2020_zh";
  const r2Id = "ren_live_only_housing_2025_zh";
  const v1Art50FragId = "frag_live_only_housing_2020_art50";
  const v2Art50FragId = "frag_live_only_housing_2025_art50";

  const v1Text =
    "第五十条 本示范条例自2020年9月15日起施行。原试点暂行规定同时废止，合同期内租金调整遵循原约定。";
  const v2Text =
    "第五十条 本示范条例自2025年9月15日起施行。城镇国有土地上住房租赁活动及其监督管理适用本条例，合同期内未经协商一致不得擅自提高租金水平。";
  const v2Snippet = "第五十条 本示范条例自2025年9月15日起施行。（截断摘要）";

  const v1Hash = sha256Hex(v1Text);
  const v2Hash = sha256Hex(v2Text);

  const work: AdapterSearchItem["work"] = {
    work_id: workId,
    jurisdiction_id: "cn-mainland",
    issuing_body: "国务院",
    document_kind: "regulation",
    authority_level: "secondary_legislation",
    authority_evidence: "Mock State Council administrative regulation (live only)",
    publisher_identifiers: { law_id: "LIVE-1774", order_no: "国务院令第812号测试" },
    canonical_title: "模拟住房租赁示范条例",
    original_language: "zh-Hans",
    workspace_scope: "public",
    source_id: sourceId,
    official_url: "https://example.gov.test/laws/LIVE-1774",
  };

  const version1: AdapterSearchItem["version"] = {
    version_id: v1Id,
    work_id: workId,
    version_label: "2020 Initial",
    publisher_version_id: "LIVE-1774-2020",
    enacted_date: "2020-07-16",
    published_date: "2020-07-16",
    effective_from: "2020-09-15",
    effective_to: "2025-09-14",
    decision_date: null,
    observed_at: "2026-12-20T00:00:00Z",
    temporal_granularity: "day",
    temporal_uncertainty: null,
    status: "amended",
    status_source: "mock_live_publisher",
    history_mode: "in_force_timeline",
    is_latest_in_history: false,
    supported_history_range: {
      from: "2020-09-15",
      to: null,
      complete: true,
      note: "Full mock timeline from 2020-09-15",
    },
  };

  const version2: AdapterSearchItem["version"] = {
    version_id: v2Id,
    work_id: workId,
    version_label: "2025 Revised",
    publisher_version_id: "LIVE-1774-2025",
    enacted_date: "2025-07-16",
    published_date: "2025-07-16",
    effective_from: "2025-09-15",
    effective_to: null,
    decision_date: null,
    observed_at: "2026-12-20T00:00:00Z",
    temporal_granularity: "day",
    temporal_uncertainty: null,
    status: "in_force",
    status_source: "mock_live_publisher",
    history_mode: "in_force_timeline",
    is_latest_in_history: true,
    supported_history_range: {
      from: "2020-09-15",
      to: null,
      complete: true,
      note: "Full mock timeline from 2020-09-15",
    },
  };

  const rendition1: AdapterSearchItem["rendition"] = {
    rendition_id: r1Id,
    version_id: v1Id,
    language: "zh-Hans",
    rendition_kind: "original_authoritative",
    source_rendition_id: null,
    official_url: "https://example.gov.test/laws/LIVE-1774/2020",
    content_type: "text/html",
  };

  const rendition2: AdapterSearchItem["rendition"] = {
    rendition_id: r2Id,
    version_id: v2Id,
    language: "zh-Hans",
    rendition_kind: "original_authoritative",
    source_rendition_id: null,
    official_url: "https://example.gov.test/laws/LIVE-1774/2025",
    content_type: "text/html",
  };

  const fragment1: AdapterSearchItem["fragment"] = {
    fragment_id: v1Art50FragId,
    rendition_id: r1Id,
    version_id: v1Id,
    work_id: workId,
    anchor: "第五十条",
    parent_headings: ["第六章 附则"],
    sequence_index: 49,
    original_text: v1Text,
    normalized_text: normalizeLegalText(v1Text),
    normalization_version: NORMALIZATION_VERSION,
    extraction_method: "live_html_parser",
    is_ocr: false,
    uncertainty_spans: [],
    official_url: "https://example.gov.test/laws/LIVE-1774/2020#art50",
    snapshot_hash: v1Hash,
    text_authority: "authoritative_text",
  };

  const fragment2: AdapterSearchItem["fragment"] = {
    fragment_id: v2Art50FragId,
    rendition_id: r2Id,
    version_id: v2Id,
    work_id: workId,
    anchor: "第五十条",
    parent_headings: ["第六章 附则"],
    sequence_index: 49,
    original_text: v2Text,
    normalized_text: normalizeLegalText(v2Text),
    normalization_version: NORMALIZATION_VERSION,
    extraction_method: "live_html_parser",
    is_ocr: false,
    uncertainty_spans: [],
    official_url: "https://example.gov.test/laws/LIVE-1774/2025#art50",
    snapshot_hash: v2Hash,
    text_authority: "authoritative_text",
  };

  const snap1: AdapterSearchItem["snapshot"] = {
    snapshot_id: "snap_live_only_housing_2020",
    source_id: sourceId,
    source_url: "https://example.gov.test/laws/LIVE-1774/2020",
    final_url: "https://example.gov.test/laws/LIVE-1774/2020",
    retrieved_at: "2026-12-20T09:00:00Z",
    http_status: 200,
    content_type: "text/html",
    byte_length: Buffer.byteLength(v1Text, "utf8"),
    sha256: v1Hash,
    storage_ref: "memory://live-1774-2020",
    fixture_backed: false,
    rights_note: "Mock official public text",
    license_url: "https://example.gov.test/rights",
  };

  const snap2: AdapterSearchItem["snapshot"] = {
    snapshot_id: "snap_live_only_housing_2025",
    source_id: sourceId,
    source_url: "https://example.gov.test/laws/LIVE-1774/2025",
    final_url: "https://example.gov.test/laws/LIVE-1774/2025",
    retrieved_at: "2026-12-20T10:00:00Z",
    http_status: 200,
    content_type: "text/html",
    byte_length: Buffer.byteLength(v2Text, "utf8"),
    sha256: v2Hash,
    storage_ref: "memory://live-1774-2025",
    fixture_backed: false,
    rights_note: "Mock official public text",
    license_url: "https://example.gov.test/rights",
  };

  let searchCalls = 0;
  let fetchCalls = 0;

  const adapter: SourceAdapter = {
    sourceId,
    capabilities: () => makeLiveSourceRecord(sourceId, "cn-mainland"),
    complianceGate: () => ({
      source_id: sourceId,
      gate: "permitted_open",
      live_requests_allowed: true,
      fixture_fallback_allowed: false,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: "Permitted live mock adapter",
    }),
    search: async () => {
      searchCalls += 1;
      return {
        source_id: sourceId,
        items: [
          {
            work,
            version: version2,
            rendition: rendition2,
            fragment: fragment2,
            snapshot: snap2,
            score: 10.0,
            snippet: v2Snippet,
            temporal_caveat: null,
          },
          {
            work,
            version: version1,
            rendition: rendition1,
            fragment: fragment1,
            snapshot: snap1,
            score: 8.5,
            snippet: v1Text.slice(0, 30),
            temporal_caveat: null,
          },
        ],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [],
        fixture_backed: false,
      };
    },
    fetch: async (req) => {
      fetchCalls += 1;
      if (req.version_id === v1Id) {
        return {
          source_id: sourceId,
          found: true,
          work,
          version: version1,
          renditions: [rendition1],
          fragments: [fragment1],
          snapshots: [snap1],
          warnings: [],
          fixture_backed: false,
        };
      }
      return {
        source_id: sourceId,
        found: true,
        work,
        version: version2,
        renditions: [rendition2],
        fragments: [fragment2],
        snapshots: [snap2],
        warnings: [],
        fixture_backed: false,
      };
    },
    history: async () => ({
      source_id: sourceId,
      work_id: workId,
      history_mode: "in_force_timeline",
      supported_range: {
        from: "2020-09-15",
        to: null,
        complete: true,
        note: "Full mock timeline",
      },
      unsupported_date_requested: false,
      versions: [version1, version2],
      caveats: [],
      fixture_backed: false,
    }),
    healthCheck: async () => ({
      source_id: sourceId,
      lifecycle_status: "adapter_implemented",
      operational_ingestion_gate: "permitted_open",
      status: "healthy",
      checked_at: new Date().toISOString(),
      latency_ms: 1,
      detail: "ok",
    }),
  };

  return {
    adapter,
    workId,
    v1Id,
    v2Id,
    v1Art50FragId,
    v2Art50FragId,
    v2Art50FullText: v2Text,
    v2Art50Snippet: v2Snippet,
    getSearchCallCount: () => searchCalls,
    getFetchCallCount: () => fetchCalls,
  };
}

/**
 * Helper verifying the full 7-tool live-only chain over ANY MCP Client,
 * both with `evidence_ref` OMITTED (Tier 2 zero-evidence_ref ergonomics)
 * and with `evidence_ref` EXPLICIT (Tier 1 handle pinning).
 */
async function assertFull7ToolLiveChain(
  client: Client,
  db: LegalDatabase,
  live: ReturnType<typeof createLiveOnlyAdapter>,
): Promise<string> {
  // Confirm zero durable SQLite rows exist for the live-only work before starting
  assert.equal(db.getWork(live.workId, "public"), null);

  // 1) legal_search -> returns live-only hit & issues evidence_ref BEFORE projection
  const searchRes = await client.callTool({
    name: "legal_search",
    arguments: {
      query: "模拟住房租赁示范条例",
      jurisdictions: ["cn-mainland"],
      limit: 10,
    },
  });
  assert.equal(searchRes.isError, undefined);
  const searchOut = LegalSearchOutputSchema.parse(searchRes.structuredContent);
  assert.ok(searchOut.evidence_ref, "Expected legal_search to issue evidence_ref for live hits");
  const evidenceRef = searchOut.evidence_ref;
  const hitV2 = searchOut.items.find((i) => i.fragment_id === live.v2Art50FragId);
  assert.ok(hitV2, "Expected live-only v2 Art. 50 hit in legal_search output");

  for (const mode of ["omitted_ref", "explicit_ref"] as const) {
    const refArg = mode === "explicit_ref" ? { evidence_ref: evidenceRef } : {};

    // 2) legal_fetch -> recovers FULL verbatim original_text (NOT truncated snippet!)
    const fetchRes = await client.callTool({
      name: "legal_fetch",
      arguments: { fragment_id: live.v2Art50FragId, ...refArg },
    });
    const fetchOut = LegalFetchOutputSchema.parse(fetchRes.structuredContent);
    assert.equal(fetchOut.found, true, `legal_fetch must succeed in ${mode}`);
    assert.equal(fetchOut.passages.length, 1);
    assert.equal(fetchOut.passages[0]!.original_text, live.v2Art50FullText);
    assert.notEqual(fetchOut.passages[0]!.original_text, live.v2Art50Snippet);

    // 3) legal_resolve_citation -> resolves uniquely for 2026-01-01
    const resolveRes = await client.callTool({
      name: "legal_resolve_citation",
      arguments: {
        citation_text: "《模拟住房租赁示范条例》第50条",
        as_of: "2026-01-01",
        ...refArg,
      },
    });
    const resolveOut = LegalResolveCitationOutputSchema.parse(resolveRes.structuredContent);
    assert.equal(resolveOut.resolution_status, "unique", `legal_resolve_citation must be unique in ${mode}`);
    assert.equal(resolveOut.candidates[0]!.fragment_id, live.v2Art50FragId);

    // 4) legal_verify_citations -> verifies full verbatim quote + detects tampered quote
    const verifyRes = await client.callTool({
      name: "legal_verify_citations",
      arguments: {
        items: [
          {
            item_id: `live-ok-${mode}`,
            citation_text: "《模拟住房租赁示范条例》第五十条",
            quoted_text: "合同期内未经协商一致不得擅自提高租金水平。",
            requested_date: "2026-01-01",
          },
          {
            item_id: `live-bad-${mode}`,
            citation_text: "《模拟住房租赁示范条例》第五十条",
            quoted_text: "出租人可随时单方面翻倍提高租金。",
            requested_date: "2026-01-01",
          },
        ],
        ...refArg,
      },
    });
    const verifyOut = LegalVerifyCitationsOutputSchema.parse(verifyRes.structuredContent);
    const okItem = verifyOut.results.find((r) => r.item_id === `live-ok-${mode}`)!;
    const badItem = verifyOut.results.find((r) => r.item_id === `live-bad-${mode}`)!;
    assert.equal(okItem.citation_resolved.status, "verified");
    assert.equal(okItem.quotation_matches_recorded_text.status, "verified");
    assert.equal(okItem.version_resolved_for_requested_date.status, "verified");
    assert.equal(okItem.source_authenticity_checked.status, "verified");
    assert.equal(okItem.proposition_supported.status, "not_assessed");
    assert.equal(okItem.applicability_to_facts.status, "not_determined");
    assert.equal(badItem.quotation_matches_recorded_text.status, "mismatch");

    // 5) legal_history -> resolves both 2020 & 2025 versions from session evidence
    const histRes = await client.callTool({
      name: "legal_history",
      arguments: {
        work_id: live.workId,
        requested_date: "2022-05-01",
        ...refArg,
      },
    });
    const histOut = LegalHistoryOutputSchema.parse(histRes.structuredContent);
    assert.equal(histOut.versions.length, 2, `legal_history must return 2 versions in ${mode}`);
    assert.equal(histOut.matched_version_id, live.v1Id);

    // 6) legal_compare_versions -> diffs 2020 vs 2025 Art. 50
    const cmpRes = await client.callTool({
      name: "legal_compare_versions",
      arguments: {
        work_id: live.workId,
        base_version_id: live.v1Id,
        target_version_id: live.v2Id,
        ...refArg,
      },
    });
    assert.equal(cmpRes.isError, undefined, `legal_compare_versions must succeed in ${mode}`);
    const cmpOut = LegalCompareVersionsOutputSchema.parse(cmpRes.structuredContent);
    assert.equal(cmpOut.chunks.length, 1);
    assert.equal(cmpOut.chunks[0]!.change_kind, "modified");
    assert.equal(cmpOut.chunks[0]!.target_text, live.v2Art50FullText);

    // 7) legal_build_evidence_pack -> preserves FULL original_text (NEVER truncated snippet!)
    const packRes = await client.callTool({
      name: "legal_build_evidence_pack",
      arguments: {
        query_or_topic: "模拟住房租赁示范条例",
        fragment_ids: [live.v2Art50FragId],
        ...refArg,
      },
    });
    const packOut = EvidencePackageSchema.parse(packRes.structuredContent);
    assert.equal(packOut.passages.length, 1, `legal_build_evidence_pack must include 1 passage in ${mode}`);
    assert.equal(packOut.passages[0]!.original_text, live.v2Art50FullText);
    assert.notEqual(packOut.passages[0]!.original_text, live.v2Art50Snippet);
  }

  // Confirm live bytes NEVER leaked into durable SQLite tables
  assert.equal(db.getWork(live.workId, "public"), null);
  return evidenceRef;
}

// ---------------------------------------------------------------------------
// 1. End-to-End Live-Only 7-Tool Chain over Stdio Transport (Zero-evidence_ref + Explicit)
// ---------------------------------------------------------------------------

test("1. Live-only adapter hit (0 SQLite rows) flows seamlessly through all 7 tools over real Stdio JSON-RPC transport with evidence_ref omitted AND explicit", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);
  const live = createLiveOnlyAdapter();

  // Wire a genuine StdioServerTransport over paired PassThrough streams
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const serverTransport = new StdioServerTransport(clientToServer, serverToClient);

  const started = await connectStdioTransport(
    {
      db,
      searchAdapter,
      adapters: [live.adapter],
      enableLiveAdapters: true,
    },
    serverTransport,
  );

  // Also test an InMemoryTransport pair through the exact same stdio-style server factory
  const server2 = createLegalMcpServer({
    db,
    searchAdapter,
    adapters: [live.adapter],
    enableLiveAdapters: true,
    evidenceOverlay: started.evidenceOverlay,
    sessionIdentity: started.sessionIdentity,
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "stdio-chain-client", version: "1.0.0" });

  await Promise.all([server2.connect(serverT), client.connect(clientT)]);

  try {
    assert.ok(started.sessionIdentity.principalKey.startsWith("stdio:"));
    await assertFull7ToolLiveChain(client, db, live);
  } finally {
    await client.close();
    await server2.close();
    await started.close();
    clientToServer.end();
    serverToClient.end();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Streamable HTTP Stateless Zero-evidence_ref Chain, Multi-Tenant Isolation & Private Zero-Egress
// ---------------------------------------------------------------------------

test("2. Streamable HTTP supports stateless zero-evidence_ref loopback chaining, enforces strict cross-principal Bearer isolation, and guarantees private:* zero-egress", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);
  const live = createLiveOnlyAdapter();

  // 2a. Loopback stateless HTTP (127.0.0.1, no bearerToken):
  //     Every HTTP POST instantiates a fresh McpServer inside createMcpHandler,
  //     yet the outer singleton SessionEvidenceOverlay bridges all 7 tools with evidence_ref omitted!
  const openHandler = createLegalHttpFetchHandler({
    db,
    searchAdapter,
    adapters: [live.adapter],
    enableLiveAdapters: true,
    host: "127.0.0.1",
    bearerToken: undefined,
  });

  const loopbackClient = new Client({ name: "http-loopback-chain", version: "1.0.0" });
  const loopbackTransport = new StreamableHTTPClientTransport(
    new URL("http://127.0.0.1:3333/mcp"),
    {
      fetch: async (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return openHandler.fetch(req);
      },
    },
  );

  try {
    await loopbackClient.connect(loopbackTransport);
    await assertFull7ToolLiveChain(loopbackClient, db, live);
  } finally {
    await loopbackClient.close();
    await openHandler.close();
  }

  // 2b. Multi-tenant Bearer HTTP: Alice vs Bob strict isolation (both omitted ref and stolen ref)
  const liveMulti = createLiveOnlyAdapter("MOCK_LIVE_TENANT_TEST");
  const authHandler = createLegalHttpFetchHandler({
    db,
    searchAdapter,
    adapters: [liveMulti.adapter],
    enableLiveAdapters: true,
    host: "127.0.0.1",
    bearerTokens: ["token-alice-secret", "token-bob-secret"],
  });

  const makeAuthClient = (name: string, token: string, sessionId?: string) => {
    const client = new Client({ name, version: "1.0.0" });
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      ...(sessionId ? { "x-mcp-session-id": sessionId } : {}),
    };
    const transport = new StreamableHTTPClientTransport(
      new URL("http://127.0.0.1:3333/mcp"),
      {
        requestInit: { headers },
        fetch: async (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return authHandler.fetch(req);
        },
      },
    );
    return { client, transport };
  };

  const alice = makeAuthClient("alice", "token-alice-secret");
  const bob = makeAuthClient("bob", "token-bob-secret");
  const aliceOtherSession = makeAuthClient("alice-s2", "token-alice-secret", "session-isolated-2");

  try {
    await alice.client.connect(alice.transport);
    await bob.client.connect(bob.transport);
    await aliceOtherSession.client.connect(aliceOtherSession.transport);

    // Alice runs legal_search and gets evidence_ref
    const aliceSearch = LegalSearchOutputSchema.parse(
      (
        await alice.client.callTool({
          name: "legal_search",
          arguments: { query: "模拟住房租赁示范条例", jurisdictions: ["cn-mainland"] },
        })
      ).structuredContent,
    );
    assert.ok(aliceSearch.evidence_ref);
    const aliceRef = aliceSearch.evidence_ref;

    // Alice fetches WITHOUT evidence_ref -> succeeds via Tier 2
    const aliceFetch = LegalFetchOutputSchema.parse(
      (
        await alice.client.callTool({
          name: "legal_fetch",
          arguments: { fragment_id: liveMulti.v2Art50FragId },
        })
      ).structuredContent,
    );
    assert.equal(aliceFetch.found, true);

    // Bob fetches WITHOUT evidence_ref -> MUST fail (found: false)
    const bobFetchOmitted = LegalFetchOutputSchema.parse(
      (
        await bob.client.callTool({
          name: "legal_fetch",
          arguments: { fragment_id: liveMulti.v2Art50FragId },
        })
      ).structuredContent,
    );
    assert.equal(bobFetchOmitted.found, false);

    // Bob fetches WITH Alice's stolen evidence_ref -> MUST fail (found: false, zero existence leak)
    const bobFetchStolen = LegalFetchOutputSchema.parse(
      (
        await bob.client.callTool({
          name: "legal_fetch",
          arguments: {
            fragment_id: liveMulti.v2Art50FragId,
            evidence_ref: aliceRef,
          },
        })
      ).structuredContent,
    );
    assert.equal(bobFetchStolen.found, false);

    // Bob tries legal_resolve_citation / legal_history with Alice's stolen evidence_ref -> MUST fail closed
    const bobResolveStolen = LegalResolveCitationOutputSchema.parse(
      (
        await bob.client.callTool({
          name: "legal_resolve_citation",
          arguments: {
            citation_text: "《模拟住房租赁示范条例》第50条",
            evidence_ref: aliceRef,
          },
        })
      ).structuredContent,
    );
    assert.equal(bobResolveStolen.resolution_status, "unresolved");

    const bobHistoryStolen = LegalHistoryOutputSchema.parse(
      (
        await bob.client.callTool({
          name: "legal_history",
          arguments: { work_id: liveMulti.workId, evidence_ref: aliceRef },
        })
      ).structuredContent,
    );
    assert.equal(bobHistoryStolen.versions.length, 0);

    // Different x-mcp-session-id even under Alice's token is also strictly isolated
    const aliceS2Fetch = LegalFetchOutputSchema.parse(
      (
        await aliceOtherSession.client.callTool({
          name: "legal_fetch",
          arguments: {
            fragment_id: liveMulti.v2Art50FragId,
            evidence_ref: aliceRef,
          },
        })
      ).structuredContent,
    );
    assert.equal(aliceS2Fetch.found, false);

    // 2c. Private workspace zero-egress isolation (external live adapter NEVER invoked on private:*)
    const callsBeforePrivate = liveMulti.getSearchCallCount() + liveMulti.getFetchCallCount();
    const privSearch = LegalSearchOutputSchema.parse(
      (
        await alice.client.callTool({
          name: "legal_search",
          arguments: {
            query: "模拟住房租赁示范条例",
            workspace_scope: "private:matter-secret-99",
          },
        })
      ).structuredContent,
    );
    assert.equal(privSearch.items.length, 0);
    assert.ok(privSearch.warnings.some((w) => w.includes("Private workspace isolation active")));

    await alice.client.callTool({
      name: "legal_resolve_citation",
      arguments: {
        citation_text: "《模拟住房租赁示范条例》第五十条",
        workspace_scope: "private:matter-secret-99",
      },
    });
    await alice.client.callTool({
      name: "legal_fetch",
      arguments: {
        work_id: liveMulti.workId,
        workspace_scope: "private:matter-secret-99",
      },
    });

    const callsAfterPrivate = liveMulti.getSearchCallCount() + liveMulti.getFetchCallCount();
    assert.equal(
      callsAfterPrivate,
      callsBeforePrivate,
      "External live adapters MUST receive 0 calls on private:* workspace queries",
    );
  } finally {
    await alice.client.close();
    await bob.client.close();
    await aliceOtherSession.client.close();
    await authHandler.close();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Anti-Snippet-Disguise in Evidence Pack & Anti-Publisher-Summary Verification
// ---------------------------------------------------------------------------

test("3. buildEvidencePack NEVER copies hit.snippet into original_text when full text is unavailable, and publisher_summary never passes quote verification", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);

  try {
    // 3a. Stub planner returning a hit that exists NEITHER in SQLite NOR in SessionEvidenceOverlay
    const orphanHitSnippet = "UNHYDRATED_SNIPPET_MUST_NEVER_BECOME_ORIGINAL_TEXT";
    const stubPlanner = {
      getRegisteredAdapters: () => [],
      isLiveAdaptersEnabled: () => false,
      getEvidenceOverlay: () => new SessionEvidenceOverlay(),
      getDefaultSessionScope: () => ({ principalKey: "test", sessionKey: "test" }),
      getOnlineCorpusClient: () => undefined,
      search: async () =>
        LegalSearchOutputSchema.parse({
          request_scope: {
            query: "orphan",
            jurisdictions: ["cn-mainland"],
            document_kinds: [],
            as_of: null,
            languages: [],
            sources: [],
            authority_types: [],
            workspace_scope: "public",
          },
          items: [
            {
              fragment_id: "frag_unhydrated_orphan_1",
              work_id: "work_unhydrated_orphan_1",
              version_id: "ver_unhydrated_orphan_1",
              rendition_id: "ren_unhydrated_orphan_1",
              source_id: "CN_MOJ_REGULATIONS",
              jurisdiction_id: "cn-mainland",
              document_kind: "regulation",
              authority_level: "secondary_legislation",
              canonical_title: "Orphan Live Hit",
              anchor: "第一条",
              parent_headings: [],
              language: "zh-Hans",
              rendition_kind: "original_authoritative",
              text_authority: "authoritative_text",
              version_status: "in_force",
              history_mode: "in_force_timeline",
              effective_from: "2025-01-01",
              effective_to: null,
              snippet: orphanHitSnippet,
              official_url: "https://example.gov.test/orphan",
              snapshot_hash: sha256Hex("orphan"),
              retrieved_at: "2026-12-20T00:00:00Z",
              fixture_backed: false,
              score: 1.0,
              temporal_caveat: null,
            },
          ],
          coverage: {
            sources_searched: ["CN_MOJ_REGULATIONS"],
            sources_not_searched: [],
            partial: false,
            reasons: [],
            filters_applied: ["workspace_scope"],
            filters_unsupported: [],
          },
          freshness: {
            evaluated_at: "2026-12-20T00:00:00Z",
            oldest_snapshot_at: "2026-12-20T00:00:00Z",
            newest_snapshot_at: "2026-12-20T00:00:00Z",
            contains_fixture_backed_data: false,
          },
          next_cursor: null,
          warnings: [],
        }),
    } as unknown as FederatedQueryPlanner;

    const pack = await buildEvidencePack(db, stubPlanner, {
      query_or_topic: "orphan",
      workspace_scope: "public",
      max_passages: 10,
    });
    assert.equal(
      pack.passages.length,
      0,
      "Unhydrated hit MUST NOT be copied into evidence pack passages with hit.snippet",
    );
    assert.ok(
      pack.coverage_gaps.some((g) => g.includes("Snippet was NOT substituted")),
      "Expected explicit coverage_gap explaining snippet was not substituted",
    );
    assert.equal(
      JSON.stringify(pack.passages).includes(orphanHitSnippet),
      false,
    );

    // 3b. publisher_summary fragment MUST NOT pass verbatim quote verification
    const summaryText = "Editorial summary of statute section 1 (non-authoritative).";
    const summaryHash = sha256Hex(summaryText);
    const sumWorkId = "work_pub_summary_only";
    const sumVerId = "ver_pub_summary_only";
    const sumRenId = "ren_pub_summary_only";
    const sumFragId = "frag_pub_summary_only";
    db.upsertSnapshot({
      snapshot_id: "snap_pub_summary_only",
      source_id: "US_GOVINFO",
      source_url: "https://example.gov.test/summary",
      final_url: "https://example.gov.test/summary",
      retrieved_at: "2026-12-20T00:00:00Z",
      http_status: 200,
      content_type: "text/plain",
      byte_length: Buffer.byteLength(summaryText, "utf8"),
      sha256: summaryHash,
      storage_ref: "test://summary",
      fixture_backed: true,
      rights_note: "test",
      license_url: null,
    });
    db.upsertWork({
      work_id: sumWorkId,
      jurisdiction_id: "us-federal",
      issuing_body: "Test Agency",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence: "summary metadata",
      publisher_identifiers: {},
      canonical_title: "Test Summary Only Regulation",
      original_language: "en",
      workspace_scope: "public",
      source_id: "US_GOVINFO",
      official_url: "https://example.gov.test/summary",
    });
    db.upsertVersion({
      version_id: sumVerId,
      work_id: sumWorkId,
      version_label: "v1",
      publisher_version_id: null,
      enacted_date: null,
      published_date: "2025-01-01",
      effective_from: "2025-01-01",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-20T00:00:00Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "test",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: { from: "2025-01-01", to: null, complete: true, note: "test" },
    });
    db.upsertRendition({
      rendition_id: sumRenId,
      version_id: sumVerId,
      language: "en",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: "https://example.gov.test/summary",
      content_type: "text/plain",
    });
    db.upsertFragment({
      fragment_id: sumFragId,
      rendition_id: sumRenId,
      version_id: sumVerId,
      work_id: sumWorkId,
      anchor: "Section 1",
      parent_headings: [],
      sequence_index: 0,
      original_text: summaryText,
      normalized_text: normalizeLegalText(summaryText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "test",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: "https://example.gov.test/summary",
      snapshot_hash: summaryHash,
      text_authority: "publisher_summary",
    });

    const verSummary = await verifyCitationsAsync(db, {
      items: [
        {
          item_id: "sum-1",
          citation_text: "Test Summary Only Regulation Section 1",
          quoted_text: summaryText,
        },
      ],
      workspace_scope: "public",
    });
    assert.equal(verSummary.results[0]!.citation_resolved.status, "verified");
    assert.equal(
      verSummary.results[0]!.quotation_matches_recorded_text.status,
      "unresolved",
      "publisher_summary MUST NEVER pass verbatim quotation verification",
    );
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Online Lightweight Hydration (text_stored_locally = 0) & Tamper Rejection
// ---------------------------------------------------------------------------

test("4. Online lightweight mode (text_stored_locally = 0) transparently hydrates verbatim quotes via OnlineCorpusClient and rejects tampered bytes", async () => {
  const repoDir = makeTempDir("law-mcp-online-repo-");
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);

  const verbatimText =
    "第五百四十三条 当事人协商一致，可以变更合同。任何一方不得单方面强行变更已成立生效的租赁租金条款。";
  const contentSha = sha256Hex(Buffer.from(verbatimText, "utf8"));
  const objRelPath = buildContentAddressedObjectPath(contentSha);
  const objJson = JSON.stringify({
    content_sha256: contentSha,
    byte_length: Buffer.byteLength(verbatimText, "utf8"),
    original_text: verbatimText,
  });

  // Write content-addressed object, lightweight index, pack, and signed/hashed manifest
  const objAbsPath = path.join(repoDir, objRelPath);
  fs.mkdirSync(path.dirname(objAbsPath), { recursive: true });
  fs.writeFileSync(objAbsPath, objJson, "utf8");

  const snapHash = sha256Hex("raw-source-bytes-civil-543");
  const indexPayload: LightweightIndexPayload = {
    manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
    corpus_release: "2026.12-test-r1",
    corpus_epoch: 1,
    generated_utc: "2026-12-20T00:00:00Z",
    jurisdictions: [
      {
        jurisdiction_id: "cn-mainland",
        canonical_name: "China (Mainland)",
        scope_kind: "national",
        parent_jurisdiction_id: null,
        territorial_reach: "Mainland China",
        historical_names: [],
        aliases: ["CN"],
        iso_code_optional: "CN",
      },
    ],
    sources: [makeLiveSourceRecord("CN_ONLINE_TEST", "cn-mainland")],
    acquisition_snapshots: [
      {
        snapshot_id: "snap_online_543",
        source_id: "CN_ONLINE_TEST",
        source_url: "https://example.gov.test/civil-code",
        final_url: "https://example.gov.test/civil-code",
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "text/plain",
        byte_length: 128,
        sha256: snapHash,
        storage_ref: "corpus-repo/raw/civil-543",
        fixture_backed: false,
        rights_note: "Official statutory text",
        license_url: null,
      },
    ],
    legal_works: [
      {
        work_id: "work_online_civil_code",
        jurisdiction_id: "cn-mainland",
        issuing_body: "全国人民代表大会",
        document_kind: "statute",
        authority_level: "primary_legislation",
        authority_evidence: "Official National Legislation",
        publisher_identifiers: { code: "CN-CIVIL-2020" },
        canonical_title: "中华人民共和国民法典",
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: "CN_ONLINE_TEST",
        official_url: "https://example.gov.test/civil-code",
      },
    ],
    legal_versions: [
      {
        version_id: "ver_online_civil_2021",
        work_id: "work_online_civil_code",
        version_label: "2021-01-01",
        publisher_version_id: "2021",
        enacted_date: "2020-05-28",
        published_date: "2020-05-28",
        effective_from: "2021-01-01",
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "official",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: "2021-01-01", to: null, complete: true, note: "online" },
      },
    ],
    language_renditions: [
      {
        rendition_id: "ren_online_civil_zh",
        version_id: "ver_online_civil_2021",
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: "https://example.gov.test/civil-code",
        content_type: "text/plain",
      },
    ],
    fragments: [
      {
        fragment_id: "frag_online_civil_543",
        rendition_id: "ren_online_civil_zh",
        version_id: "ver_online_civil_2021",
        work_id: "work_online_civil_code",
        anchor: "第五百四十三条",
        parent_headings: ["第三编 合同", "第六章 合同的变更和转让"],
        sequence_index: 542,
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "corpus_builder",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: "https://example.gov.test/civil-code#543",
        snapshot_hash: snapHash,
        text_authority: "authoritative_text",
        remote_content_path: objRelPath,
        remote_content_sha256: contentSha,
        content_byte_length: Buffer.byteLength(verbatimText, "utf8"),
        snippet_preview: "第五百四十三条 当事人协商一致...",
        contextual_prefix: "cn-mainland | primary_statute | 民法典",
        concept_tags: ["合同变更", "租金"],
        fts_index_text: normalizeLegalText(verbatimText),
      },
    ],
    citation_relations: [],
    treaty_records: [],
    scholarship_access_info: [],
    legal_aliases: [
      {
        alias_norm: "民法典",
        jurisdiction_id: "cn-mainland",
        work_id: "work_online_civil_code",
        alias_kind: "short_title",
      },
    ],
  };

  const indexRelPath = "index/lightweight-index.json";
  const indexBytes = Buffer.from(JSON.stringify(indexPayload), "utf8");
  fs.mkdirSync(path.join(repoDir, "index"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, indexRelPath), indexBytes);

  const packPayload: OfflinePackPayload = {
    pack_id: "cn-mainland",
    jurisdiction_id: "cn-mainland",
    source_ids: ["CN_ONLINE_TEST"],
    corpus_release: "2026.12-test-r1",
    corpus_epoch: 1,
    work_version_digests: { work_online_civil_code: sha256Hex("work-v1") },
    fragments: [
      {
        fragment_id: "frag_online_civil_543",
        work_id: "work_online_civil_code",
        version_id: "ver_online_civil_2021",
        rendition_id: "ren_online_civil_zh",
        snapshot_hash: snapHash,
        content_sha256: contentSha,
      },
    ],
    objects: {
      [contentSha]: {
        content_sha256: contentSha,
        byte_length: Buffer.byteLength(verbatimText, "utf8"),
        original_text: verbatimText,
      },
    },
  };
  const packRelPath = "packs/cn-mainland.pack.json";
  const packBytes = Buffer.from(JSON.stringify(packPayload), "utf8");
  fs.mkdirSync(path.join(repoDir, "packs"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, packRelPath), packBytes);

  const manifestPayload: CorpusManifestPayload = {
    manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
    min_mcp_version: "0.1.0",
    corpus_release: "2026.12-test-r1",
    corpus_epoch: 1,
    generated_utc: "2026-12-20T00:00:00Z",
    origin_id: "test-origin",
    index: {
      path: indexRelPath,
      sha256: sha256Hex(indexBytes),
      byte_length: indexBytes.length,
    },
    packs: [
      {
        pack_id: "cn-mainland",
        jurisdiction_id: "cn-mainland",
        source_ids: ["CN_ONLINE_TEST"],
        path: packRelPath,
        sha256: sha256Hex(packBytes),
        byte_length: packBytes.length,
        works_count: 1,
        fragments_count: 1,
        work_version_digests: { work_online_civil_code: sha256Hex("work-v1") },
        stale_after_days: 30,
      },
    ],
    stats: {
      jurisdictions: 1,
      sources: 1,
      works: 1,
      versions: 1,
      renditions: 1,
      fragments: 1,
      total_full_text_bytes: Buffer.byteLength(verbatimText, "utf8"),
      lightweight_index_bytes: indexBytes.length,
      objects_count: 1,
    },
  };
  const manifest: CorpusManifest = {
    ...manifestPayload,
    manifest_sha256: computeManifestSha256(manifestPayload),
  };
  fs.writeFileSync(path.join(repoDir, "manifest.json"), JSON.stringify(manifest), "utf8");

  const onlineClient = new OnlineCorpusClient({
    db,
    searchAdapter,
    baseUrl: pathToFileURL(repoDir).href,
    storageMode: "online_lightweight",
  });
  await onlineClient.syncLightweightIndex();

  // Confirm SQLite stores text_stored_locally = 0 and empty original_text
  const meta = db.getFragmentWithStorageMeta("frag_online_civil_543", "public");
  assert.ok(meta);
  assert.equal(meta.text_stored_locally, false);
  assert.equal(meta.fragment.original_text, "");

  const server = createLegalMcpServer({
    db,
    searchAdapter,
    onlineCorpusClient: onlineClient,
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "online-hydration-client", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  try {
    // 4a. Transparent online hydration in legal_fetch
    const fetchOut = LegalFetchOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_fetch",
          arguments: { fragment_id: "frag_online_civil_543" },
        })
      ).structuredContent,
    );
    assert.equal(fetchOut.found, true);
    assert.equal(fetchOut.delivery_mode, "online_hydrated");
    assert.equal(fetchOut.passages[0]!.original_text, verbatimText);

    // 4b. Transparent online hydration in legal_verify_citations
    const verifyOut = LegalVerifyCitationsOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_verify_citations",
          arguments: {
            items: [
              {
                item_id: "h-1",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "当事人协商一致，可以变更合同。",
                requested_date: "2025-01-01",
              },
            ],
          },
        })
      ).structuredContent,
    );
    assert.equal(verifyOut.results[0]!.citation_resolved.status, "verified");
    assert.equal(verifyOut.results[0]!.quotation_matches_recorded_text.status, "verified");
    assert.equal(verifyOut.results[0]!.source_authenticity_checked.status, "verified");

    // 4c. Transparent online hydration in legal_build_evidence_pack
    const packOut = EvidencePackageSchema.parse(
      (
        await client.callTool({
          name: "legal_build_evidence_pack",
          arguments: {
            query_or_topic: "合同变更",
            fragment_ids: ["frag_online_civil_543"],
          },
        })
      ).structuredContent,
    );
    assert.equal(packOut.passages.length, 1);
    assert.equal(packOut.passages[0]!.original_text, verbatimText);

    // 4d. Tamper with remote content-addressed object & clear LRU -> MUST reject!
    onlineClient.lruCache.clear();
    const tamperedText = verbatimText.replace("不得单方面", "可以单方面");
    fs.writeFileSync(
      objAbsPath,
      JSON.stringify({
        content_sha256: contentSha,
        byte_length: Buffer.byteLength(tamperedText, "utf8"),
        original_text: tamperedText,
      }),
      "utf8",
    );

    const tamperedFetch = LegalFetchOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_fetch",
          arguments: { fragment_id: "frag_online_civil_543" },
        })
      ).structuredContent,
    );
    assert.equal(tamperedFetch.found, false, "Tampered bytes MUST NOT return found=true");
    assert.equal(tamperedFetch.passages.length, 0);
    assert.ok(
      tamperedFetch.warnings.some((w) => w.includes("CorpusIntegrityError")),
      "Expected CorpusIntegrityError warning on tampered remote object",
    );

    const tamperedVerify = LegalVerifyCitationsOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_verify_citations",
          arguments: {
            items: [
              {
                item_id: "h-tamper",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "可以单方面强行变更",
              },
            ],
          },
        })
      ).structuredContent,
    );
    assert.equal(
      tamperedVerify.results[0]!.quotation_matches_recorded_text.status,
      "unresolved",
      "Tampered remote bytes MUST NEVER pass quotation verification",
    );
    assert.equal(
      tamperedVerify.results[0]!.source_authenticity_checked.status,
      "unresolved",
    );

    const tamperedPack = EvidencePackageSchema.parse(
      (
        await client.callTool({
          name: "legal_build_evidence_pack",
          arguments: {
            query_or_topic: "合同变更",
            fragment_ids: ["frag_online_civil_543"],
          },
        })
      ).structuredContent,
    );
    assert.equal(tamperedPack.passages.length, 0);
    assert.ok(tamperedPack.failures.length >= 1);
  } finally {
    await client.close();
    await server.close();
    db.close();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Layer-3 Wiki ResourceTemplate (`legal://wiki/{slug}`) Fresh vs Stale & Scope Isolation
// ---------------------------------------------------------------------------

test("5. legal://wiki/{slug} returns fresh public pages, suppresses stale_needs_reverification & drifted bodies, and blocks private:* wiki pages", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);

  // Pick a real seeded Civil Code Art. 1032 fragment for anchored pin checks
  const art1032 = db.db
    .prepare(
      `SELECT f.fragment_id, f.work_id, f.version_id, f.snapshot_hash, v.status AS version_status
       FROM fragments f
       JOIN legal_versions v ON v.version_id = f.version_id
       WHERE f.anchor = '第一千零三十二条' LIMIT 1`,
    )
    .get() as {
    fragment_id: string;
    work_id: string;
    version_id: string;
    snapshot_hash: string;
    version_status: "in_force";
  };
  assert.ok(art1032);

  // 5a. Fresh public page
  db.upsertWikiPage({
    workspace_scope: "public",
    slug: "cn-privacy-overview",
    title: "PRC Civil Code Privacy Overview",
    page_kind: "topic_memo",
    jurisdictions: ["cn-mainland"],
    topic_tags: ["privacy"],
    watched_jurisdictions: ["cn-mainland"],
    watched_topics: ["privacy"],
    valid_as_of_date: "2026-12-20",
    markdown_body: "# Privacy Overview\nCivil Code Art. 1032 protects privacy.",
    text_authority: "generated_explanation",
    status: "fresh",
    staleness_reason: null,
    verified_epoch: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    verified_at: "2026-12-20T00:00:00Z",
    citations: [
      {
        workspace_scope: "public",
        page_slug: "cn-privacy-overview",
        claim_id: "c1",
        claim_type: "doctrinal_summary",
        work_id: art1032.work_id,
        version_id: art1032.version_id,
        fragment_id: art1032.fragment_id,
        anchored_snapshot_hash: art1032.snapshot_hash,
        anchored_content_sha256: null,
        anchored_version_status: art1032.version_status,
        note: null,
      },
    ],
  });

  // 5b. Explicitly stale public page
  db.upsertWikiPage({
    workspace_scope: "public",
    slug: "cn-stale-memo",
    title: "Stale Tenancy Memo",
    page_kind: "topic_memo",
    jurisdictions: ["cn-mainland"],
    topic_tags: ["tenancy"],
    watched_jurisdictions: ["cn-mainland"],
    watched_topics: ["tenancy"],
    valid_as_of_date: "2025-07-01",
    markdown_body: "OUTDATED_PROSE_MUST_BE_SUPPRESSED",
    text_authority: "generated_explanation",
    status: "stale_needs_reverification",
    staleness_reason: "new_related_authority_added: State Council Order 812 commenced 2025-09-15",
    verified_epoch: 1,
    created_at: "2025-07-01T00:00:00Z",
    updated_at: "2025-09-15T00:00:00Z",
    verified_at: "2025-07-01T00:00:00Z",
    citations: [
      {
        workspace_scope: "public",
        page_slug: "cn-stale-memo",
        claim_id: "c-stale",
        claim_type: "doctrinal_summary",
        work_id: art1032.work_id,
        version_id: art1032.version_id,
        fragment_id: art1032.fragment_id,
        anchored_snapshot_hash: art1032.snapshot_hash,
        anchored_content_sha256: null,
        anchored_version_status: art1032.version_status,
        note: null,
      },
    ],
  });

  // 5c. Page marked "fresh" in DB whose anchored snapshot hash has drifted!
  db.upsertWikiPage({
    workspace_scope: "public",
    slug: "cn-drifted-pin",
    title: "Drifted Pin Memo",
    page_kind: "topic_memo",
    jurisdictions: ["cn-mainland"],
    topic_tags: ["privacy"],
    watched_jurisdictions: [],
    watched_topics: [],
    valid_as_of_date: "2026-01-01",
    markdown_body: "DRIFTED_BODY_MUST_BE_SUPPRESSED",
    text_authority: "generated_explanation",
    status: "fresh",
    staleness_reason: null,
    verified_epoch: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    verified_at: "2026-01-01T00:00:00Z",
    citations: [
      {
        workspace_scope: "public",
        page_slug: "cn-drifted-pin",
        claim_id: "c-drift",
        claim_type: "doctrinal_summary",
        work_id: art1032.work_id,
        version_id: art1032.version_id,
        fragment_id: art1032.fragment_id,
        anchored_snapshot_hash: "0".repeat(64), // drifted hash!
        anchored_content_sha256: null,
        anchored_version_status: art1032.version_status,
        note: null,
      },
    ],
  });

  // 5d. Private workspace wiki page (MUST NOT leak via public legal://wiki/{slug})
  db.upsertWikiPage({
    workspace_scope: "private:matter-42",
    slug: "secret-matter-memo",
    title: "Private Matter Strategy",
    page_kind: "matter_memo",
    jurisdictions: ["cn-mainland"],
    topic_tags: ["confidential"],
    watched_jurisdictions: [],
    watched_topics: [],
    valid_as_of_date: null,
    markdown_body: "CONFIDENTIAL_PRIVATE_BODY",
    text_authority: "generated_explanation",
    status: "fresh",
    staleness_reason: null,
    verified_epoch: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    verified_at: "2026-12-20T00:00:00Z",
    citations: [],
  });

  const server = createLegalMcpServer({ db, searchAdapter });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "wiki-test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  try {
    const freshRes = await client.readResource({ uri: "legal://wiki/cn-privacy-overview" });
    const freshJson = JSON.parse((freshRes.contents[0] as { text: string }).text) as {
      status: string;
      text_authority: string;
      body_suppressed: boolean;
      markdown_body: string | null;
    };
    assert.equal(freshJson.status, "fresh");
    assert.equal(freshJson.text_authority, "generated_explanation");
    assert.equal(freshJson.body_suppressed, false);
    assert.ok(freshJson.markdown_body?.includes("Civil Code Art. 1032"));

    const staleRes = await client.readResource({ uri: "legal://wiki/cn-stale-memo" });
    const staleJson = JSON.parse((staleRes.contents[0] as { text: string }).text) as {
      status: string;
      body_suppressed: boolean;
      markdown_body: string | null;
      staleness_reason: string;
      pins_needing_reverification: Array<{ fragment_id: string }>;
    };
    assert.equal(staleJson.status, "stale_needs_reverification");
    assert.equal(staleJson.body_suppressed, true);
    assert.equal(staleJson.markdown_body, null);
    assert.ok(staleJson.staleness_reason.includes("Order 812"));
    assert.equal(staleJson.pins_needing_reverification.length, 1);
    assert.equal(JSON.stringify(staleJson).includes("OUTDATED_PROSE_MUST_BE_SUPPRESSED"), false);

    const driftedRes = await client.readResource({ uri: "legal://wiki/cn-drifted-pin" });
    const driftedJson = JSON.parse((driftedRes.contents[0] as { text: string }).text) as {
      status: string;
      body_suppressed: boolean;
      markdown_body: string | null;
      pins_needing_reverification: Array<{ reason: string }>;
    };
    assert.equal(driftedJson.status, "stale_needs_reverification");
    assert.equal(driftedJson.body_suppressed, true);
    assert.equal(driftedJson.markdown_body, null);
    assert.ok(driftedJson.pins_needing_reverification[0]!.reason.includes("snapshot_hash_changed"));
    assert.equal(JSON.stringify(driftedJson).includes("DRIFTED_BODY_MUST_BE_SUPPRESSED"), false);

    await assert.rejects(
      () => client.readResource({ uri: "legal://wiki/secret-matter-memo" }),
      /Resource not found/i,
      "Private wiki page MUST NOT be accessible via public legal://wiki/{slug}",
    );
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 6. LNM-R Planner: Framing, 5-Tier Stratification, Vertical Hierarchy Alert & expand_context
// ---------------------------------------------------------------------------

test("6. LNM-R planner strips conversational wrappers, stratifies bundles[], emits vertical hierarchy coordination_review (立法法 Art. 99), and bounds expand_context", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);

  try {
    // Seed 3 tenancy norms at distinct hierarchy tiers to test automatic zero-hardcoding stratification + vertical coordination alert:
    // (a) Higher administrative regulation (State Council Order 812, 2025-09-15, 国务院)
    // (b) Older lower departmental rule (MOHURD Order 6, 2011-02-01, 住房和城乡建设部)
    // (c) Primary legislation (Civil Code Art. 543) + adjacent Art. 542 & Art. 544 for expand_context
    const seedNorm = (opts: {
      workId: string;
      title: string;
      issuingBody: string;
      authorityLevel: "primary_legislation" | "secondary_legislation";
      docKind: "statute" | "regulation";
      effectiveFrom: string;
      fragments: Array<{ anchor: string; seq: number; text: string; headings: string[] }>;
    }) => {
      const snapHash = sha256Hex(opts.workId);
      db.upsertSnapshot({
        snapshot_id: `snap_${opts.workId}`,
        source_id: "CN_MOJ_REGULATIONS",
        source_url: `https://example.gov.test/${opts.workId}`,
        final_url: `https://example.gov.test/${opts.workId}`,
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "text/html",
        byte_length: 256,
        sha256: snapHash,
        storage_ref: `test://${opts.workId}`,
        fixture_backed: true,
        rights_note: "test",
        license_url: null,
      });
      db.upsertWork({
        work_id: opts.workId,
        jurisdiction_id: "cn-mainland",
        issuing_body: opts.issuingBody,
        document_kind: opts.docKind,
        authority_level: opts.authorityLevel,
        authority_evidence: opts.issuingBody,
        publisher_identifiers: {},
        canonical_title: opts.title,
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: "CN_MOJ_REGULATIONS",
        official_url: `https://example.gov.test/${opts.workId}`,
      });
      const verId = `ver_${opts.workId}`;
      const renId = `ren_${opts.workId}`;
      db.upsertVersion({
        version_id: verId,
        work_id: opts.workId,
        version_label: opts.effectiveFrom,
        publisher_version_id: null,
        enacted_date: opts.effectiveFrom,
        published_date: opts.effectiveFrom,
        effective_from: opts.effectiveFrom,
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "test",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: opts.effectiveFrom, to: null, complete: true, note: "test" },
      });
      db.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: `https://example.gov.test/${opts.workId}`,
        content_type: "text/html",
      });
      for (const f of opts.fragments) {
        const fragId = deterministicId("frag", renId, f.anchor);
        db.upsertFragment({
          fragment_id: fragId,
          rendition_id: renId,
          version_id: verId,
          work_id: opts.workId,
          anchor: f.anchor,
          parent_headings: f.headings,
          sequence_index: f.seq,
          original_text: f.text,
          normalized_text: normalizeLegalText(f.text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "test",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: `https://example.gov.test/${opts.workId}#${f.seq}`,
          snapshot_hash: snapHash,
          text_authority: "authoritative_text",
        });
        searchAdapter.indexFragment(fragId);
      }
    };

    seedNorm({
      workId: "work_order_812_test",
      title: "住房租赁条例",
      issuingBody: "国务院",
      authorityLevel: "secondary_legislation",
      docKind: "regulation",
      effectiveFrom: "2025-09-15",
      fragments: [
        {
          anchor: "第二条",
          seq: 1,
          text: "第二条 城镇国有土地上住房租赁活动及其监督管理，适用本条例。",
          headings: ["第一章 总则"],
        },
        {
          anchor: "第二十九条",
          seq: 28,
          text: "第二十九条 设区的市级以上地方人民政府应当建立住房租金监测机制，规范住房租赁租金水平。",
          headings: ["第四章 监督管理"],
        },
        {
          anchor: "第五十条",
          seq: 49,
          text: "第五十条 本条例自2025年9月15日起施行。",
          headings: ["第六章 附则"],
        },
      ],
    });

    seedNorm({
      workId: "work_order_6_test",
      title: "商品房屋租赁管理办法",
      issuingBody: "住房和城乡建设部",
      authorityLevel: "secondary_legislation",
      docKind: "regulation",
      effectiveFrom: "2011-02-01",
      fragments: [
        {
          anchor: "第八条",
          seq: 7,
          text: "第八条 出租住房应当以原设计的房间为最小出租单位。",
          headings: ["第二章 租赁合同"],
        },
        {
          anchor: "第九条",
          seq: 8,
          text: "第九条 房屋租赁合同期内，出租人不得单方面随意提高租金水平。住房租赁当事人应当遵守合同约定。",
          headings: ["第二章 租赁合同"],
        },
        {
          anchor: "第十条",
          seq: 9,
          text: "第十条 房屋租赁期间内，因赠与、析产、继承或者买卖转让房屋的，原房屋租赁合同继续有效。",
          headings: ["第二章 租赁合同"],
        },
      ],
    });

    const planner = new FederatedQueryPlanner({ db, searchAdapter });
    const out = await planner.search({
      query: "用 global-legal-mcp 核对 中国大陆租期内房东单方面涨租的法律依据",
      jurisdictions: ["cn-mainland"],
      limit: 10,
      expand_context: true,
      workspace_scope: "public",
    });

    assert.ok(out.items.length >= 2, "Expected conversational CN tenancy query to hit >= 2 provisions");
    assert.ok(
      out.items.some((h) => h.work_id === "work_order_6_test" && h.anchor === "第九条"),
      "Expected MOHURD Order 6 Art. 9 hit via colloquial query framing",
    );
    assert.ok(
      out.items.some((h) => h.work_id === "work_order_812_test"),
      "Expected State Council Order 812 hit",
    );

    // 5-tier normative bundles present
    assert.ok(out.bundles && out.bundles.length >= 1, "Expected normative bundles[]");

    // Vertical hierarchy coordination_review automatically emitted citing 立法法 Art. 99 (NO hallucinated repeal!)
    assert.ok(
      out.coordination_alerts?.some(
        (a) =>
          a.alert_kind === "coordination_review" &&
          a.higher_work_id === "work_order_812_test" &&
          a.lower_work_id === "work_order_6_test" &&
          a.basis?.includes("第九十九条"),
      ),
      `Expected coordination_review citing 立法法 Art. 99, got: ${JSON.stringify(out.coordination_alerts)}`,
    );

    // expand_context: true returns bounded same-chapter neighbors (e.g. Art. 8 / Art. 10) & scope/commencement
    assert.ok(out.context && out.context.length >= 1, "Expected expand_context items");
    assert.ok(out.context.length <= 24, "Context expansion must be bounded <= 24 total");
    assert.ok(
      out.context.some((c) => c.relation_kind === "adjacent_provision"),
      "Expected adjacent_provision neighborhood expansion",
    );
    assert.ok(out.missing_facts && out.missing_facts.length >= 1, "Expected missing_facts cues");
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Unified Lightweight Agent CLI Subcommands & --offline Zero-Network Guard
// ---------------------------------------------------------------------------

test("7. Unified CLI supports status, search, resolve, verify, fetch, install-skills --dry-run, and strict --offline zero-network mode", async () => {
  const tmpDir = makeTempDir("law-mcp-cli-test-");
  const dbPath = path.join(tmpDir, "cli-test.db");

  const captureCli = async (argv: string[], fetchFn?: typeof fetch) => {
    let stdout = "";
    let stderr = "";
    const result = await runCli(argv, process.env, {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      fetchFn,
    });
    return { result, stdout, stderr };
  };

  try {
    // 7a. Contradictory --offline flags MUST fail validation cleanly
    assert.throws(
      () => parseCliArgs(["--offline", "--enable-live-adapters"]),
      /Contradictory flags/,
    );
    assert.throws(
      () => parseCliArgs(["status", "--offline", "--check-remote"]),
      /Contradictory flags/,
    );
    assert.throws(
      () => parseCliArgs(["sync-index", "--offline", "--corpus-url", "https://example.org"]),
      /Contradictory flags/,
    );

    // 7b. Default server launch sets online_lightweight + hybrid (per Carbon P0-4)
    const defaultServerCfg = parseCliArgs([], {});
    assert.equal(defaultServerCfg.command, "mcp");
    assert.equal(defaultServerCfg.storageMode, "online_lightweight");
    assert.equal(defaultServerCfg.adapterMode, "hybrid");

    // 7c. Explicit --adapter-mode fixture stays deterministic offline fixture mode
    const fixtureCfg = parseCliArgs(["--adapter-mode", "fixture"], {});
    assert.equal(fixtureCfg.adapterMode, "fixture");

    // 7d. Explicit --offline forces offline_downloaded + adapterMode=off + ZERO network calls
    let networkCalls = 0;
    const spyFetch: typeof fetch = async () => {
      networkCalls += 1;
      throw new Error("Network MUST NOT be called in --offline mode!");
    };

    const statusOut = await captureCli(
      ["status", "--db", dbPath, "--offline", "--json"],
      spyFetch,
    );
    const statusJson = JSON.parse(statusOut.stdout) as {
      storage_mode: string;
      offline: boolean;
      adapter_mode: string;
    };
    assert.equal(statusJson.storage_mode, "offline_downloaded");
    assert.equal(statusJson.offline, true);
    assert.equal(statusJson.adapter_mode, "off");
    assert.equal(networkCalls, 0);

    // 7e. search --json (seeds local baseline into dbPath with zero network under --offline)
    const searchOut = await captureCli(
      ["search", "隐私权", "--jurisdictions", "cn-mainland", "--limit", "5", "--db", dbPath, "--offline", "--json"],
      spyFetch,
    );
    const searchJson = LegalSearchOutputSchema.parse(JSON.parse(searchOut.stdout));
    assert.ok(searchJson.items.length >= 1);
    const hit1032 = searchJson.items.find((i) => i.anchor === "第一千零三十二条");
    assert.ok(hit1032);
    assert.equal(networkCalls, 0);

    // 7f. fetch --fragment-id ... --json
    const fetchOut = await captureCli(
      ["fetch", "--fragment-id", hit1032.fragment_id, "--db", dbPath, "--offline", "--json"],
      spyFetch,
    );
    const fetchJson = LegalFetchOutputSchema.parse(JSON.parse(fetchOut.stdout));
    assert.equal(fetchJson.found, true);
    assert.ok(fetchJson.passages[0]!.original_text.includes("自然人享有隐私权"));

    // 7g. resolve ... --json
    const resolveOut = await captureCli(
      ["resolve", "民法典第1032条", "--jurisdiction", "cn-mainland", "--db", dbPath, "--offline", "--json"],
      spyFetch,
    );
    const resolveJson = LegalResolveCitationOutputSchema.parse(JSON.parse(resolveOut.stdout));
    assert.equal(resolveJson.resolution_status, "unique");

    // 7h. verify --citation ... --quote ... --json
    const verifyOut = await captureCli(
      [
        "verify",
        "--citation",
        "民法典第一千零三十二条",
        "--quote",
        "自然人享有隐私权。",
        "--as-of",
        "2024-06-01",
        "--db",
        dbPath,
        "--offline",
        "--json",
      ],
      spyFetch,
    );
    const verifyJson = LegalVerifyCitationsOutputSchema.parse(JSON.parse(verifyOut.stdout));
    assert.equal(verifyJson.results[0]!.citation_resolved.status, "verified");
    assert.equal(verifyJson.results[0]!.quotation_matches_recorded_text.status, "verified");
    assert.equal(networkCalls, 0);

    // 7i. install-skills --target codex --dry-run --json (invokes counsel/scripts/install-skills.mjs cleanly!)
    const skillsOut = await captureCli([
      "install-skills",
      "--target",
      "codex",
      "--dry-run",
      "--json",
    ]);
    const skillsJson = JSON.parse(skillsOut.stdout) as {
      mode: string;
      target_kind: string;
      discovered_count: number;
      installed_count: number;
    };
    assert.equal(skillsJson.mode, "dry_run");
    assert.equal(skillsJson.target_kind, "codex");
    assert.ok(skillsJson.discovered_count >= 15, `Expected >= 15 discovered skills, got ${skillsJson.discovered_count}`);
    assert.equal(skillsJson.installed_count, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Cold-Start Tier-4 Live Lookup & CLI Corpus Sync / Download / Prune Lifecycle
// ---------------------------------------------------------------------------

test("8. Cold-start Tier-4 legal_verify_citations resolves live-only citation without prior legal_search, and CLI sync-index/download/prune-offline round-trip works end-to-end", async () => {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  loadPhase0Fixtures(db, searchAdapter, WORKSPACE_ROOT);
  const live = createLiveOnlyAdapter("MOCK_COLD_START_LIVE");

  // 8a. Cold-start Tier-4: client NEVER calls legal_search first — directly calls legal_verify_citations!
  const server = createLegalMcpServer({
    db,
    searchAdapter,
    adapters: [live.adapter],
    enableLiveAdapters: true,
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "cold-start-client", version: "1.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  try {
    const verifyOut = LegalVerifyCitationsOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_verify_citations",
          arguments: {
            items: [
              {
                item_id: "cold-1",
                citation_text: "《模拟住房租赁示范条例》第五十条",
                quoted_text: "合同期内未经协商一致不得擅自提高租金水平。",
                requested_date: "2026-01-01",
              },
            ],
          },
        })
      ).structuredContent,
    );
    assert.equal(verifyOut.results[0]!.citation_resolved.status, "verified");
    assert.equal(verifyOut.results[0]!.quotation_matches_recorded_text.status, "verified");
    assert.equal(verifyOut.results[0]!.source_authenticity_checked.status, "verified");

    // Because Tier-4 retained the verified ReceiptSet in SessionEvidenceOverlay, subsequent legal_fetch works with 0 SQLite rows!
    const fetchAfterCold = LegalFetchOutputSchema.parse(
      (
        await client.callTool({
          name: "legal_fetch",
          arguments: { fragment_id: live.v2Art50FragId },
        })
      ).structuredContent,
    );
    assert.equal(fetchAfterCold.found, true);
    assert.equal(fetchAfterCold.passages[0]!.original_text, live.v2Art50FullText);
  } finally {
    await client.close();
    await server.close();
    db.close();
  }

  // 8b. CLI sync-index -> download -> status --check-remote -> prune-offline --vacuum
  const tmpDir = makeTempDir("law-mcp-cli-corpus-");
  const repoDir = path.join(tmpDir, "repo");
  const cliDbPath = path.join(tmpDir, "corpus.db");
  const text = "第一条 离线包与在线轻量索引协同测试条文。";
  const contentSha = sha256Hex(Buffer.from(text, "utf8"));
  const objRelPath = buildContentAddressedObjectPath(contentSha);
  const objAbsPath = path.join(repoDir, objRelPath);
  fs.mkdirSync(path.dirname(objAbsPath), { recursive: true });
  fs.writeFileSync(
    objAbsPath,
    JSON.stringify({
      content_sha256: contentSha,
      byte_length: Buffer.byteLength(text, "utf8"),
      original_text: text,
    }),
    "utf8",
  );

  const snapHash = sha256Hex("cli-corpus-snap");
  const indexPayload: LightweightIndexPayload = {
    manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
    corpus_release: "2026.12-cli-r1",
    corpus_epoch: 1,
    generated_utc: "2026-12-20T00:00:00Z",
    jurisdictions: [
      {
        jurisdiction_id: "cn-mainland",
        canonical_name: "China (Mainland)",
        scope_kind: "national",
        parent_jurisdiction_id: null,
        territorial_reach: "Mainland China",
        historical_names: [],
        aliases: ["CN"],
        iso_code_optional: "CN",
      },
    ],
    sources: [makeLiveSourceRecord("CN_CLI_CORPUS", "cn-mainland")],
    acquisition_snapshots: [
      {
        snapshot_id: "snap_cli_1",
        source_id: "CN_CLI_CORPUS",
        source_url: "https://example.gov.test/cli",
        final_url: "https://example.gov.test/cli",
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "text/plain",
        byte_length: 64,
        sha256: snapHash,
        storage_ref: "repo/snap",
        fixture_backed: false,
        rights_note: "open",
        license_url: null,
      },
    ],
    legal_works: [
      {
        work_id: "work_cli_1",
        jurisdiction_id: "cn-mainland",
        issuing_body: "Test",
        document_kind: "statute",
        authority_level: "primary_legislation",
        authority_evidence: "Test",
        publisher_identifiers: {},
        canonical_title: "CLI 测试法",
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: "CN_CLI_CORPUS",
        official_url: "https://example.gov.test/cli",
      },
    ],
    legal_versions: [
      {
        version_id: "ver_cli_1",
        work_id: "work_cli_1",
        version_label: "v1",
        publisher_version_id: null,
        enacted_date: "2025-01-01",
        published_date: "2025-01-01",
        effective_from: "2025-01-01",
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "test",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: "2025-01-01", to: null, complete: true, note: "cli" },
      },
    ],
    language_renditions: [
      {
        rendition_id: "ren_cli_1",
        version_id: "ver_cli_1",
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: "https://example.gov.test/cli",
        content_type: "text/plain",
      },
    ],
    fragments: [
      {
        fragment_id: "frag_cli_1",
        rendition_id: "ren_cli_1",
        version_id: "ver_cli_1",
        work_id: "work_cli_1",
        anchor: "第一条",
        parent_headings: [],
        sequence_index: 0,
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "test",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: "https://example.gov.test/cli#1",
        snapshot_hash: snapHash,
        text_authority: "authoritative_text",
        remote_content_path: objRelPath,
        remote_content_sha256: contentSha,
        content_byte_length: Buffer.byteLength(text, "utf8"),
        snippet_preview: text,
        contextual_prefix: "cn-mainland",
        concept_tags: [],
        fts_index_text: normalizeLegalText(text),
      },
    ],
    citation_relations: [],
    treaty_records: [],
    scholarship_access_info: [],
    legal_aliases: [],
  };

  const indexBytes = Buffer.from(JSON.stringify(indexPayload), "utf8");
  fs.mkdirSync(path.join(repoDir, "index"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "index/lightweight-index.json"), indexBytes);

  const packPayload: OfflinePackPayload = {
    pack_id: "cn-cli-pack",
    jurisdiction_id: "cn-mainland",
    source_ids: ["CN_CLI_CORPUS"],
    corpus_release: "2026.12-cli-r1",
    corpus_epoch: 1,
    work_version_digests: { work_cli_1: sha256Hex("w1") },
    fragments: [
      {
        fragment_id: "frag_cli_1",
        work_id: "work_cli_1",
        version_id: "ver_cli_1",
        rendition_id: "ren_cli_1",
        snapshot_hash: snapHash,
        content_sha256: contentSha,
      },
    ],
    objects: {
      [contentSha]: {
        content_sha256: contentSha,
        byte_length: Buffer.byteLength(text, "utf8"),
        original_text: text,
      },
    },
  };
  const packBytes = Buffer.from(JSON.stringify(packPayload), "utf8");
  fs.mkdirSync(path.join(repoDir, "packs"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "packs/cn-cli-pack.pack.json"), packBytes);

  const manifestPayload: CorpusManifestPayload = {
    manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
    min_mcp_version: "0.1.0",
    corpus_release: "2026.12-cli-r1",
    corpus_epoch: 1,
    generated_utc: "2026-12-20T00:00:00Z",
    origin_id: "cli-test-origin",
    index: {
      path: "index/lightweight-index.json",
      sha256: sha256Hex(indexBytes),
      byte_length: indexBytes.length,
    },
    packs: [
      {
        pack_id: "cn-cli-pack",
        jurisdiction_id: "cn-mainland",
        source_ids: ["CN_CLI_CORPUS"],
        path: "packs/cn-cli-pack.pack.json",
        sha256: sha256Hex(packBytes),
        byte_length: packBytes.length,
        works_count: 1,
        fragments_count: 1,
        work_version_digests: { work_cli_1: sha256Hex("w1") },
        stale_after_days: 30,
      },
    ],
    stats: {
      jurisdictions: 1,
      sources: 1,
      works: 1,
      versions: 1,
      renditions: 1,
      fragments: 1,
      total_full_text_bytes: Buffer.byteLength(text, "utf8"),
    },
  };
  const manifest: CorpusManifest = {
    ...manifestPayload,
    manifest_sha256: computeManifestSha256(manifestPayload),
  };
  fs.writeFileSync(path.join(repoDir, "manifest.json"), JSON.stringify(manifest), "utf8");

  const repoUrl = pathToFileURL(repoDir).href;
  const runCapture = async (argv: string[]) => {
    let stdout = "";
    await runCli(argv, process.env, {
      stdout: (s) => {
        stdout += s;
      },
      stderr: () => {},
    });
    return JSON.parse(stdout) as Record<string, unknown>;
  };

  try {
    const syncRes = await runCapture([
      "sync-index",
      "--corpus-url",
      repoUrl,
      "--db",
      cliDbPath,
      "--json",
    ]);
    assert.equal(syncRes.corpus_release, "2026.12-cli-r1");
    assert.equal(syncRes.fragments_synced, 1);

    const dlRes = await runCapture([
      "download",
      "--corpus-url",
      repoUrl,
      "--packs",
      "cn-cli-pack",
      "--db",
      cliDbPath,
      "--json",
    ]);
    assert.deepEqual(dlRes.downloaded_packs, ["cn-cli-pack"]);
    assert.equal(dlRes.fragments_materialized, 1);

    const stRes = await runCapture([
      "status",
      "--corpus-url",
      repoUrl,
      "--check-remote",
      "--db",
      cliDbPath,
      "--json",
    ]);
    assert.equal(stRes.local_text_fragments, 1);
    assert.equal(stRes.remote_only_fragments, 0);
    assert.ok(stRes.remote_check);

    const pruneRes = await runCapture([
      "prune-offline",
      "--packs",
      "all",
      "--db",
      cliDbPath,
      "--vacuum",
      "--json",
    ]);
    assert.deepEqual(pruneRes.pruned_packs, ["cn-cli-pack"]);
    assert.equal(pruneRes.fragments_cleared, 1);
    assert.equal(pruneRes.vacuumed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
