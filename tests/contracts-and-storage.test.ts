import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import {
  MCP_TOOL_SCHEMAS,
  SourceCapabilityMatrixSchema,
  type SourceRecord,
} from "../src/contracts/index.js";
import {
  LegalDatabase,
  NORMALIZATION_VERSION,
  SqliteDualFtsSearchAdapter,
  compileDualFtsQuery,
  deterministicId,
  loadPhase0Fixtures,
  normalizeLegalText,
  sha256Hex,
  tokenizeCjkBigrams,
} from "../src/storage/index.js";

const WORKSPACE_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// 1. Unified Source Capability Matrix Schema Validation
// ---------------------------------------------------------------------------

test("1. Unified source capability matrix validates cleanly with >=37 sources and honest lifecycle gates", () => {
  const matrixPath = path.join(
    WORKSPACE_ROOT,
    "data/registry/source_capability_matrix.json",
  );
  const raw = JSON.parse(fs.readFileSync(matrixPath, "utf8")) as unknown;
  const matrix = SourceCapabilityMatrixSchema.parse(raw);

  assert.ok(
    matrix.sources.length >= 37,
    `Expected >=37 sources, got ${matrix.sources.length}`,
  );
  assert.equal(matrix.summary.total_sources, matrix.sources.length);

  const byId = new Map<string, SourceRecord>(
    matrix.sources.map((s) => [s.source_id, s]),
  );

  // CN SPC split: rmfyalk (access_blocked) vs public court.gov.cn Guiding Cases (live_probe_passed)
  const spcCaseLib = byId.get("CN_SPC_CASE_LIBRARY");
  const spcGuiding = byId.get("CN_SPC_GUIDING_CASES");
  assert.ok(spcCaseLib, "CN_SPC_CASE_LIBRARY must exist");
  assert.ok(spcGuiding, "CN_SPC_GUIDING_CASES must exist");
  assert.equal(spcCaseLib.lifecycle_status, "access_blocked");
  assert.equal(
    spcCaseLib.operational_ingestion_gate,
    "blocked_by_authentication_and_database_copyright",
  );
  assert.equal(spcGuiding.lifecycle_status, "live_probe_passed");
  assert.equal(
    spcGuiding.source_url,
    "https://www.court.gov.cn/shenpan/gengduo/77.html",
  );

  // CN NPC robots.txt restriction gate
  const cnNpc = byId.get("CN_NPC");
  assert.ok(cnNpc);
  assert.equal(cnNpc.lifecycle_status, "live_probe_passed");
  assert.equal(cnNpc.operational_ingestion_gate, "restricted_by_robots_txt");

  // CN MOJ permitted with polite rate limiting & attribution
  const cnMoj = byId.get("CN_MOJ_REGULATIONS");
  assert.ok(cnMoj);
  assert.equal(cnMoj.lifecycle_status, "live_probe_passed");
  assert.equal(
    cnMoj.operational_ingestion_gate,
    "permitted_with_polite_rate_limiting_and_attribution",
  );

  // GLOBAL_LEXIFINA secondary reference only
  const lexifina = byId.get("GLOBAL_LEXIFINA");
  assert.ok(lexifina);
  assert.equal(lexifina.lifecycle_status, "live_probe_passed");
  assert.equal(lexifina.operational_ingestion_gate, "secondary_reference_only");

  // Blocked global sources
  assert.equal(byId.get("US_COURTLISTENER")?.lifecycle_status, "access_blocked");
  assert.equal(byId.get("FR_LEGIFRANCE")?.lifecycle_status, "access_blocked");

  // T100 / T115 Regional promotions (10 probed regional sources, probe_date=2026-12-20)
  const expectedPromotedLive: Array<[string, string, number]> = [
    ["AU_FRL", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["IN_INDIACODE", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["BR_PLANALTO_LEXML", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["CL_BCN_LEYCHILE", "permitted_with_polite_rate_limiting_and_attribution", 1],
    ["KR_MOLEG_KLRI", "permitted_with_api_key", 1],
  ];
  for (const [id, gate, minFixtures] of expectedPromotedLive) {
    const rec = byId.get(id);
    assert.ok(rec, `${id} must exist`);
    assert.equal(rec.lifecycle_status, "live_probe_passed", `${id} must be live_probe_passed`);
    assert.equal(rec.operational_ingestion_gate, gate, `${id} gate mismatch`);
    assert.equal(rec.probe_date, "2026-12-20", `${id} probe_date must be 2026-12-20`);
    assert.equal(rec.probe_evidence_ref, "data/probes/regional-probes.json");
    assert.equal(rec.fixture_refs.length, minFixtures, `${id} fixture_refs count mismatch`);
  }

  for (const id of ["AF_AFRICANLII", "KE_KENYALAW"]) {
    const rec = byId.get(id);
    assert.ok(rec, `${id} must exist`);
    assert.equal(rec.lifecycle_status, "documentation_reviewed");
    assert.equal(rec.operational_ingestion_gate, "restricted_by_robots_txt");
    assert.equal(rec.probe_date, "2026-12-20");
    assert.equal(rec.probe_evidence_ref, "data/probes/regional-probes.json");
    assert.deepEqual(rec.fixture_refs, []);
  }

  const expectedRegionalBlocked: Array<[string, string]> = [
    ["NZ_PCO_LEGISLATION", "permitted_with_api_key"],
    ["SG_SSO", "unverified_pending_probe"],
    ["AE_UAE_LEGISLATION", "unverified_pending_probe"],
  ];
  for (const [id, gate] of expectedRegionalBlocked) {
    const rec = byId.get(id);
    assert.ok(rec, `${id} must exist`);
    assert.equal(rec.lifecycle_status, "access_blocked");
    assert.equal(rec.operational_ingestion_gate, gate);
    assert.equal(rec.probe_date, "2026-12-20");
    assert.equal(rec.probe_evidence_ref, "data/probes/regional-probes.json");
    assert.deepEqual(rec.fixture_refs, []);
  }

  // T120 Regional Wave 2 promotions (8 probed regional sources, probe_date=2026-12-20)
  const expectedWave2Live: Array<[string, string, number]> = [
    ["MX_DIPUTADOS_DOF", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["AR_INFOLEG", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["IL_KNESSET_NLD", "permitted_with_polite_rate_limiting_and_attribution", 2],
    ["NG_PLAC_GAZETTES", "permitted_with_polite_rate_limiting_and_attribution", 2],
  ];
  for (const [id, gate, minFixtures] of expectedWave2Live) {
    const rec = byId.get(id);
    assert.ok(rec, `${id} must exist`);
    assert.equal(rec.lifecycle_status, "live_probe_passed", `${id} must be live_probe_passed`);
    assert.equal(rec.operational_ingestion_gate, gate, `${id} gate mismatch`);
    assert.equal(rec.probe_date, "2026-12-20", `${id} probe_date must be 2026-12-20`);
    assert.equal(rec.probe_evidence_ref, "data/probes/regional-wave2-probes.json");
    assert.equal(rec.fixture_refs.length, minFixtures, `${id} fixture_refs count mismatch`);
    assert.ok(
      rec.fixture_refs.every((f) => f.startsWith("data/fixtures/regional-wave2/")),
      `${id} fixture_refs must point into data/fixtures/regional-wave2/`,
    );
  }

  for (const id of ["ZA_SAFLII", "AU_AUSTLII", "CB_CARICOM_COMMONLII"]) {
    const rec = byId.get(id);
    assert.ok(rec, `${id} must exist`);
    assert.equal(rec.lifecycle_status, "documentation_reviewed");
    assert.equal(rec.operational_ingestion_gate, "restricted_by_robots_txt");
    assert.equal(rec.probe_date, "2026-12-20");
    assert.equal(rec.probe_evidence_ref, "data/probes/regional-wave2-probes.json");
    assert.deepEqual(rec.fixture_refs, []);
  }

  const saBoe = byId.get("SA_BOE_LAWS");
  assert.ok(saBoe, "SA_BOE_LAWS must exist");
  assert.equal(saBoe.lifecycle_status, "access_blocked");
  assert.equal(saBoe.operational_ingestion_gate, "unverified_pending_probe");
  assert.equal(saBoe.probe_date, "2026-12-20");
  assert.equal(saBoe.probe_evidence_ref, "data/probes/regional-wave2-probes.json");
  assert.deepEqual(saBoe.fixture_refs, []);

  // 4 new Wave-1/v2 canonical sources (US_ECFR, CN_GOV_POLICY, CN_SPC_INTERPRETATIONS, CN_LAW_CORPUS)
  assert.equal(matrix.sources.length, 41);
  assert.equal(byId.get("US_ECFR")?.lifecycle_status, "live_probe_passed");
  assert.equal(byId.get("US_ECFR")?.operational_ingestion_gate, "permitted_open");
  assert.equal(byId.get("CN_GOV_POLICY")?.lifecycle_status, "adapter_implemented");
  assert.equal(
    byId.get("CN_GOV_POLICY")?.operational_ingestion_gate,
    "permitted_with_polite_rate_limiting_and_attribution",
  );
  assert.equal(byId.get("CN_SPC_INTERPRETATIONS")?.lifecycle_status, "adapter_implemented");
  assert.equal(
    byId.get("CN_SPC_INTERPRETATIONS")?.operational_ingestion_gate,
    "permitted_with_polite_rate_limiting_and_attribution",
  );
  assert.equal(byId.get("CN_LAW_CORPUS")?.lifecycle_status, "adapter_implemented");
  assert.equal(byId.get("CN_LAW_CORPUS")?.operational_ingestion_gate, "secondary_reference_only");

  // Remaining 2 unprobed regional discovered entries strictly keep probe_date=null,
  // tested_doc_types=[], and operational_ingestion_gate=unverified_pending_probe
  const discovered = matrix.sources.filter(
    (s) => s.lifecycle_status === "discovered",
  );
  assert.equal(discovered.length, 2);
  for (const s of discovered) {
    assert.equal(s.probe_date, null, `${s.source_id} must have probe_date=null`);
    assert.deepEqual(
      s.capabilities.tested_doc_types,
      [],
      `${s.source_id} must have tested_doc_types=[]`,
    );
    assert.equal(
      s.operational_ingestion_gate,
      "unverified_pending_probe",
      `${s.source_id} must remain unverified_pending_probe`,
    );
  }

  // Verify exact summary counts match actual entries (lifecycle + ingestion gates)
  const actualByLifecycle: Record<string, number> = {};
  const actualByGate: Record<string, number> = {};
  for (const s of matrix.sources) {
    actualByLifecycle[s.lifecycle_status] =
      (actualByLifecycle[s.lifecycle_status] ?? 0) + 1;
    actualByGate[s.operational_ingestion_gate] =
      (actualByGate[s.operational_ingestion_gate] ?? 0) + 1;
  }
  assert.deepEqual(actualByLifecycle, {
    live_probe_passed: 24,
    adapter_implemented: 3,
    access_blocked: 7,
    documentation_reviewed: 5,
    discovered: 2,
  });
  assert.deepEqual(actualByLifecycle, matrix.summary.counts_by_lifecycle_status);
  assert.deepEqual(actualByGate, matrix.summary.counts_by_ingestion_gate);
});

// ---------------------------------------------------------------------------
// 2. Idempotent Migrations & Double-Run Deterministic Fixture Ingestion
// ---------------------------------------------------------------------------

test("2. Migrations and double-run Phase 0 fixture ingestion are 100% idempotent with SHA-256 verification", () => {
  const db = new LegalDatabase(":memory:");
  try {
    const firstMig = db.migrate();
    assert.equal(firstMig.length, 2);
    assert.equal(firstMig[0]?.version, "001");
    assert.equal(firstMig[1]?.version, "002");

    // Second migrate() call applies zero new migrations
    const secondMig = db.migrate();
    assert.equal(secondMig.length, 0);
    assert.equal(db.getAppliedMigrations().length, 2);

    const search = new SqliteDualFtsSearchAdapter(db);
    const run1 = loadPhase0Fixtures(db, search, WORKSPACE_ROOT);
    assert.equal(run1.verified_fixtures, 48); // 18 CN + 22 Global + 8 Regional fixtures
    assert.equal(run1.sources_loaded, 41);
    assert.equal(run1.counts.acquisition_snapshots, 48);
    assert.equal(run1.counts.legal_works, 30); // 25 Phase 0 + 5 Regional works
    assert.equal(run1.counts.legal_versions, 77); // 70 Phase 0 + 7 Regional versions (incl. 3 AU OData)
    assert.equal(run1.counts.fragments, 137); // 132 Phase 0 + 5 Regional provision fragments
    assert.equal(run1.counts.fts_cjk_bigram, run1.counts.fragments);
    assert.equal(run1.counts.fts_latin_porter, run1.counts.fragments);

    // Verify AU_FRL Privacy Act 1988 ingested 3 OData versions (Compilation 105 + 2 scheduled 2027)
    const auWorkId = deterministicId("work", "AU_FRL", "C2004A03712");
    const auVersions = db.getVersionsByWork(auWorkId);
    assert.equal(auVersions.length, 3);
    assert.ok(auVersions.some((v) => v.publisher_version_id === "C2026C00555" && v.status === "in_force"));
    assert.equal(
      auVersions.filter((v) => v.status === "not_yet_in_force").length,
      2,
    );

    const workIdsAfterRun1 = (
      db.db
        .prepare("SELECT work_id FROM legal_works ORDER BY work_id ASC")
        .all() as Array<{ work_id: string }>
    ).map((r) => r.work_id);
    const fragIdsAfterRun1 = (
      db.db
        .prepare("SELECT fragment_id FROM fragments ORDER BY fragment_id ASC")
        .all() as Array<{ fragment_id: string }>
    ).map((r) => r.fragment_id);

    // Re-ingest exact same fixtures a second time
    const run2 = loadPhase0Fixtures(db, search, WORKSPACE_ROOT);
    assert.deepEqual(run2.counts, run1.counts);

    const workIdsAfterRun2 = (
      db.db
        .prepare("SELECT work_id FROM legal_works ORDER BY work_id ASC")
        .all() as Array<{ work_id: string }>
    ).map((r) => r.work_id);
    const fragIdsAfterRun2 = (
      db.db
        .prepare("SELECT fragment_id FROM fragments ORDER BY fragment_id ASC")
        .all() as Array<{ fragment_id: string }>
    ).map((r) => r.fragment_id);

    assert.deepEqual(workIdsAfterRun2, workIdsAfterRun1);
    assert.deepEqual(fragIdsAfterRun2, fragIdsAfterRun1);

    // Verify UNTC VCLT treaty record & participants ingested
    const vcltWorkId = deterministicId("work", "INT_UNTC", "XXIII-1");
    const treaty = db.getTreatyRecordByWorkId(vcltWorkId);
    assert.ok(treaty);
    assert.equal(treaty.signatories_count, 45);
    assert.equal(treaty.parties_count, 119);
    assert.equal(treaty.participants.length, 20);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Dual-Track FTS5 Retrieval: CJK (2-char & 3-char), JA, DE, EN, Booleans,
//    and Contiguous Phrase Precision (Zero Cross-Sentence False Positives)
// ---------------------------------------------------------------------------

test("3. Dual-track FTS5 retrieves CJK 2-char/3-char, JA, DE, EN, Booleans, and prevents CJK bigram false positives", () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadPhase0Fixtures(db, search, WORKSPACE_ROOT);

    // Tokenizer sanity
    assert.equal(tokenizeCjkBigrams("民法典"), "民法 法典");
    assert.equal(tokenizeCjkBigrams("合同"), "合同");
    assert.equal(compileDualFtsQuery("民法典").matchExpression, '"民法 法典"');

    // 2-char Chinese: 合同 (from verified raw_civil_code_20200528.docx Art. 463/464)
    const zhContract = search.search({ query: "合同", workspace_scope: "public", limit: 10 });
    assert.ok(zhContract.items.length >= 2, "Expected >=2 hits for 2-char Chinese '合同'");
    assert.ok(
      zhContract.items.some(
        (h) => h.canonical_title === "中华人民共和国民法典" && h.anchor === "第四百六十三条",
      ),
    );

    // 3-char Chinese: 民法典, 戒毒条例, 隐私权
    const zhCivilCode = search.search({ query: "民法典", workspace_scope: "public", limit: 20 });
    assert.ok(zhCivilCode.items.length >= 10);
    assert.ok(zhCivilCode.items.every((h) => h.source_id === "CN_NPC"));

    const zhJiedu = search.search({ query: "戒毒条例", workspace_scope: "public", limit: 20 });
    assert.ok(zhJiedu.items.length >= 6);
    assert.ok(zhJiedu.items.some((h) => h.source_id === "CN_MOJ_REGULATIONS"));

    const zhPrivacy = search.search({ query: "隐私权", workspace_scope: "public", limit: 10 });
    assert.ok(zhPrivacy.items.length >= 1);
    assert.ok(
      zhPrivacy.items.some((h) => h.anchor === "第一千零三十二条"),
      "Expected Civil Code Art. 1032 for '隐私权'",
    );

    // Japanese: 日本国憲法 & 民法
    const jpConst = search.search({
      query: "日本国憲法",
      jurisdictions: ["jp-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(jpConst.items.length >= 5);
    assert.ok(jpConst.items.every((h) => h.source_id === "JP_EGOV"));

    const jpCivil = search.search({
      query: "民法",
      jurisdictions: ["jp-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(jpCivil.items.some((h) => h.canonical_title === "民法"));

    // German: Grundgesetz & Menschenwürde
    const deGg = search.search({ query: "Grundgesetz", workspace_scope: "public", limit: 10 });
    assert.ok(deGg.items.length >= 1);
    assert.ok(deGg.items.some((h) => h.source_id === "DE_GII"));

    const deDignity = search.search({ query: "Menschenwürde", workspace_scope: "public", limit: 10 });
    assert.ok(deDignity.items.length >= 1);
    assert.ok(deDignity.items.some((h) => h.source_id === "CH_FEDLEX"));

    // English: Data Protection, Vienna Convention, Corfu Channel
    const enDpa = search.search({ query: '"Data Protection"', workspace_scope: "public", limit: 10 });
    assert.ok(enDpa.items.some((h) => h.source_id === "UK_LEGISLATION"));
    assert.ok(enDpa.items.some((h) => h.source_id === "EU_EURLEX_CELLAR"));

    const enVclt = search.search({ query: '"Vienna Convention"', workspace_scope: "public", limit: 10 });
    assert.ok(enVclt.items.some((h) => h.source_id === "INT_UNTC"));

    const enCorfu = search.search({ query: '"Corfu Channel"', workspace_scope: "public", limit: 10 });
    assert.ok(enCorfu.items.some((h) => h.source_id === "INT_ICJ"));

    // Boolean & exclusion queries
    const boolExclude = search.search({
      query: '"Data Protection" -European',
      workspace_scope: "public",
      limit: 20,
    });
    assert.ok(boolExclude.items.length >= 1);
    assert.ok(
      boolExclude.items.every((h) => !h.snippet.includes("European")),
      "Exclusion -European must filter out hits containing European",
    );

    const boolOr = search.search({
      query: '"Corfu Channel" OR "Vienna Convention"',
      workspace_scope: "public",
      limit: 20,
    });
    assert.ok(boolOr.items.some((h) => h.source_id === "INT_ICJ"));
    assert.ok(boolOr.items.some((h) => h.source_id === "INT_UNTC"));

    // Contiguous CJK phrase precision check: insert decoy with separated 民法 ... 法典
    const decoyWorkId = deterministicId("work", "test-decoy", "cjk-phrase");
    const decoyVerId = deterministicId("ver", decoyWorkId, "v1");
    const decoyRenId = deterministicId("ren", decoyVerId, "zh-Hans");
    const decoyFragId = deterministicId("frag", decoyRenId, "decoy-1");
    const decoyHash = sha256Hex("decoy-snapshot");
    db.upsertWork({
      work_id: decoyWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "Test Decoy",
      document_kind: "other",
      authority_level: "unknown",
      authority_evidence: "Unit test decoy for contiguous bigram precision",
      publisher_identifiers: {},
      canonical_title: "测试文档",
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_NPC",
      official_url: null,
    });
    db.upsertVersion({
      version_id: decoyVerId,
      work_id: decoyWorkId,
      version_label: "v1",
      publisher_version_id: null,
      enacted_date: null,
      published_date: "2026-01-01",
      effective_from: "2026-01-01",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T00:00:00Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "test",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: { from: "2026-01-01", to: null, complete: true, note: "test" },
    });
    db.upsertRendition({
      rendition_id: decoyRenId,
      version_id: decoyVerId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: null,
      content_type: "text/plain",
    });
    const decoyText = "该民法原则同样适用于其他重要法典编纂工作。";
    db.upsertFragment({
      fragment_id: decoyFragId,
      rendition_id: decoyRenId,
      version_id: decoyVerId,
      work_id: decoyWorkId,
      anchor: "decoy-1",
      parent_headings: [],
      sequence_index: 1,
      original_text: decoyText,
      normalized_text: normalizeLegalText(decoyText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "unit_test_decoy",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: null,
      snapshot_hash: decoyHash,
      text_authority: "commentary",
    });
    search.indexFragment(decoyFragId);

    const precisionRes = search.search({ query: "民法典", workspace_scope: "public", limit: 50 });
    assert.ok(
      precisionRes.items.every((h) => h.fragment_id !== decoyFragId),
      "Contiguous bigram phrase '民法 法典' MUST NOT match decoy with separated '民法' and '法典'",
    );

    // Regional multilingual Dual-FTS5 retrieval across all 5 T100 passing jurisdictions:
    // 1. South Korea (Hangul bigram track): 개인정보
    assert.equal(tokenizeCjkBigrams("개인정보"), "개인 인정 정보");
    assert.equal(compileDualFtsQuery("개인정보").track, "cjk_bigram");
    const krPipa = search.search({
      query: "개인정보",
      jurisdictions: ["kr-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(krPipa.items.length >= 1, "Expected Korean Hangul bigram hit for '개인정보'");
    assert.equal(krPipa.items[0]?.source_id, "KR_MOLEG_KLRI");
    assert.equal(krPipa.items[0]?.canonical_title, "개인정보 보호법");
    assert.equal(krPipa.items[0]?.anchor, "제1조");

    // 2. Brazil (Portuguese Latin Porter track): dados pessoais
    const brLgpd = search.search({
      query: '"dados pessoais"',
      jurisdictions: ["br-federal"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(brLgpd.items.length >= 1, "Expected Portuguese hit for 'dados pessoais'");
    assert.equal(brLgpd.items[0]?.source_id, "BR_PLANALTO_LEXML");
    assert.equal(brLgpd.items[0]?.anchor, "Art. 1º-2º");

    // 3. Chile (Spanish Latin Porter track): dignidad & Constitución
    const clDignidad = search.search({
      query: "dignidad",
      jurisdictions: ["cl-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(clDignidad.items.length >= 1, "Expected Spanish hit for 'dignidad'");
    assert.equal(clDignidad.items[0]?.source_id, "CL_BCN_LEYCHILE");
    assert.equal(clDignidad.items[0]?.anchor, "Artículo 1");

    const clConst = search.search({
      query: "Constitución",
      jurisdictions: ["cl-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(clConst.items.length >= 1, "Expected Spanish hit for 'Constitución'");
    assert.equal(clConst.items[0]?.source_id, "CL_BCN_LEYCHILE");

    // 4. Australia (English): Privacy Act
    const auPrivacy = search.search({
      query: '"Privacy Act"',
      jurisdictions: ["au-commonwealth"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(auPrivacy.items.length >= 1, "Expected Australian hit for 'Privacy Act'");
    assert.equal(auPrivacy.items[0]?.source_id, "AU_FRL");
    assert.equal(auPrivacy.items[0]?.canonical_title, "Privacy Act 1988");
    assert.equal(auPrivacy.items[0]?.anchor, "s 1-2");

    // 5. India (English): Information Technology Act
    const inItAct = search.search({
      query: '"Information Technology Act"',
      jurisdictions: ["in-national"],
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(inItAct.items.length >= 1, "Expected Indian hit for 'Information Technology Act'");
    assert.equal(inItAct.items[0]?.source_id, "IN_INDIACODE");
    assert.equal(inItAct.items[0]?.canonical_title, "The Information Technology Act, 2000");
    assert.equal(inItAct.items[0]?.anchor, "s 1");
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Historical as_of Queries: 《戒毒条例》 2011 vs 2018 vs 2026,
//    UK DPA 2018 2018-05-25 vs revised, and DE_GII current_only warning
// ---------------------------------------------------------------------------

test("4. Historical as_of queries distinguish versions accurately and warn on current_only sources", () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadPhase0Fixtures(db, search, WORKSPACE_ROOT);

    // 《戒毒条例》 Article 4 evolution across 2011 / 2018 / 2026
    const jd2015 = search.search({
      query: "戒毒医疗机构设置规划",
      sources: ["CN_MOJ_REGULATIONS"],
      as_of: "2015-01-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(jd2015.items.length, 1);
    assert.equal(jd2015.items[0]?.effective_from, "2011-06-26");
    assert.ok(jd2015.items[0]?.snippet.includes("卫生行政和药品监督管理部门"));

    const jd2020 = search.search({
      query: "戒毒医疗机构设置规划",
      sources: ["CN_MOJ_REGULATIONS"],
      as_of: "2020-01-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(jd2020.items.length, 1);
    assert.equal(jd2020.items[0]?.effective_from, "2018-09-18");
    assert.ok(jd2020.items[0]?.snippet.includes("负责药品监督管理的部门"));

    const jd2026 = search.search({
      query: "明确戒毒医疗机构设置管理要求",
      sources: ["CN_MOJ_REGULATIONS"],
      as_of: "2026-12-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(jd2026.items.length, 1);
    assert.equal(jd2026.items[0]?.effective_from, "2026-10-29");
    assert.equal(jd2026.items[0]?.version_status, "in_force");

    // 2026 wording must NOT appear as_of 2020-01-01
    const jd2026In2020 = search.search({
      query: "明确戒毒医疗机构设置管理要求",
      sources: ["CN_MOJ_REGULATIONS"],
      as_of: "2020-01-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(jd2026In2020.items.length, 0);

    // UK DPA 2018 s.1: 2018-05-25 PIT vs 2026 revised
    const dpaPit = search.search({
      query: '"processing of personal data"',
      sources: ["UK_LEGISLATION"],
      as_of: "2018-05-25",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(dpaPit.items.length, 1);
    assert.equal(dpaPit.items[0]?.effective_from, "2018-05-25");
    assert.equal(dpaPit.items[0]?.version_status, "historical");
    const pitTextRow = db.db
      .prepare("SELECT original_text FROM fragments WHERE fragment_id = ?")
      .get(dpaPit.items[0]!.fragment_id) as { original_text: string };
    assert.ok(pitTextRow.original_text.includes("Information Commissioner"));
    assert.ok(!pitTextRow.original_text.includes("UK GDPR"));

    const dpaRevised = search.search({
      query: '"processing of personal data"',
      sources: ["UK_LEGISLATION"],
      as_of: "2026-11-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.equal(dpaRevised.items.length, 1);
    assert.equal(dpaRevised.items[0]?.effective_from, "2026-09-30");
    assert.equal(dpaRevised.items[0]?.version_status, "in_force");
    const revTextRow = db.db
      .prepare("SELECT original_text FROM fragments WHERE fragment_id = ?")
      .get(dpaRevised.items[0]!.fragment_id) as { original_text: string };
    assert.ok(revTextRow.original_text.includes("UK GDPR"));
    assert.ok(revTextRow.original_text.includes("Information Commission."));

    // DE_GII current_only warning on historical as_of query
    const deHistorical = search.search({
      query: "Grundgesetz",
      sources: ["DE_GII"],
      as_of: "2010-01-01",
      workspace_scope: "public",
      limit: 10,
    });
    assert.ok(deHistorical.items.length >= 1);
    assert.equal(deHistorical.items[0]?.history_mode, "current_only");
    assert.ok(
      deHistorical.items[0]?.temporal_caveat?.includes("current_only"),
      "DE_GII hit must include explicit current_only temporal_caveat",
    );
    assert.equal(deHistorical.coverage.partial, true);
    assert.ok(
      deHistorical.warnings.some((w) => w.includes("DE_GII") && w.includes("current_only")),
    );
    assert.ok(
      deHistorical.coverage.filters_unsupported.some((f) => f.filter === "as_of:DE_GII"),
    );
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Private Workspace Isolation
// ---------------------------------------------------------------------------

test("5. Private workspace fragments (private:case-001) NEVER leak into public searches", () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadPhase0Fixtures(db, search, WORKSPACE_ROOT);

    const privWorkId = deterministicId("work", "private:case-001", "memo-1");
    const privVerId = deterministicId("ver", privWorkId, "v1");
    const privRenId = deterministicId("ren", privVerId, "en");
    const privFragId = deterministicId("frag", privRenId, "clause-1");
    const privHash = sha256Hex("confidential-case-001-memo");

    db.upsertWork({
      work_id: privWorkId,
      jurisdiction_id: "us-federal",
      issuing_body: "Internal Counsel",
      document_kind: "other",
      authority_level: "unknown",
      authority_evidence: "Private workspace document",
      publisher_identifiers: { matter: "case-001" },
      canonical_title: "Confidential Settlement Memo ZXQ991",
      original_language: "en",
      workspace_scope: "private:case-001",
      source_id: "US_GOVINFO",
      official_url: null,
    });
    db.upsertVersion({
      version_id: privVerId,
      work_id: privWorkId,
      version_label: "draft-1",
      publisher_version_id: null,
      enacted_date: null,
      published_date: "2026-12-19",
      effective_from: "2026-12-19",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:40:00Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "private_upload",
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: { from: "2026-12-19", to: null, complete: true, note: "private" },
    });
    db.upsertRendition({
      rendition_id: privRenId,
      version_id: privVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: null,
      content_type: "text/plain",
    });
    const privText =
      "Confidential settlement memo ZXQ991 regarding private arbitration strategy and 机密合同条款.";
    db.upsertFragment({
      fragment_id: privFragId,
      rendition_id: privRenId,
      version_id: privVerId,
      work_id: privWorkId,
      anchor: "clause-1",
      parent_headings: ["Privileged"],
      sequence_index: 1,
      original_text: privText,
      normalized_text: normalizeLegalText(privText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "private_workspace_test",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: null,
      snapshot_hash: privHash,
      text_authority: "commentary",
    });
    search.indexFragment(privFragId);

    // Public search MUST NOT return private fragment (both Latin and CJK tracks)
    const pubLatin = search.search({ query: "ZXQ991", workspace_scope: "public", limit: 10 });
    assert.equal(pubLatin.items.length, 0);

    const pubCjk = search.search({ query: "机密合同", workspace_scope: "public", limit: 10 });
    assert.equal(pubCjk.items.length, 0);

    // Explicit private:case-001 search finds it cleanly
    const privRes = search.search({
      query: "ZXQ991",
      workspace_scope: "private:case-001",
      limit: 10,
    });
    assert.equal(privRes.items.length, 1);
    assert.equal(privRes.items[0]?.fragment_id, privFragId);

    // Different private workspace MUST NOT see private:case-001 either
    const otherPriv = search.search({
      query: "ZXQ991",
      workspace_scope: "private:case-999",
      limit: 10,
    });
    assert.equal(otherPriv.items.length, 0);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Filter Transparency
// ---------------------------------------------------------------------------

test("6. Unsupported filters are surfaced in coverage.filters_unsupported and NEVER silently dropped", () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadPhase0Fixtures(db, search, WORKSPACE_ROOT);

    const res = search.search({
      query: "Data Protection",
      languages: ["en"],
      workspace_scope: "public",
      extra_filters: {
        dissenting_judge: "Lord Sumption",
        min_citations: 50,
      },
      limit: 10,
    });

    assert.ok(res.coverage.filters_applied.includes("languages"));
    assert.equal(res.coverage.partial, true);
    const unsupportedNames = res.coverage.filters_unsupported.map((f) => f.filter);
    assert.ok(unsupportedNames.includes("dissenting_judge"));
    assert.ok(unsupportedNames.includes("min_citations"));
    assert.ok(res.warnings.some((w) => w.includes("dissenting_judge")));
    assert.ok(res.warnings.some((w) => w.includes("min_citations")));
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 7. All 10 MCP Tool Zod Input/Output Schemas + MCP SDK v2 Interop
// ---------------------------------------------------------------------------

test("7. All 10 MCP tool Zod v4 input/output schemas validate sample payloads and MCP SDK v2 instantiates cleanly", () => {
  assert.equal(Object.keys(MCP_TOOL_SCHEMAS).length, 10);

  // Verify @modelcontextprotocol/server v2 instantiates under Node 24 + TS 7.1.2
  const mcpServer = new McpServer({
    name: "global-legal-mcp-contract-check",
    version: "0.1.0",
  });
  assert.ok(mcpServer);

  const sampleHash = "a".repeat(64);
  const now = "2026-12-19T16:50:00Z";

  // 1. legal_capabilities
  MCP_TOOL_SCHEMAS.legal_capabilities.input.parse({ regions: ["Asia"], include_discovered: true });
  MCP_TOOL_SCHEMAS.legal_capabilities.output.parse({
    schema_version: "1.0.0",
    evaluated_at: now,
    total_registered_sources: 37,
    returned_sources: [],
    counts_by_lifecycle_status: {
      live_probe_passed: 19,
      access_blocked: 6,
      documentation_reviewed: 2,
      discovered: 10,
    },
    warnings: [],
  });

  // 2. legal_search
  MCP_TOOL_SCHEMAS.legal_search.input.parse({ query: "民法典", jurisdictions: ["cn-mainland"] });
  MCP_TOOL_SCHEMAS.legal_search.output.parse({
    request_scope: {
      query: "民法典",
      jurisdictions: ["cn-mainland"],
      document_kinds: [],
      as_of: null,
      languages: [],
      sources: [],
      authority_types: [],
      workspace_scope: "public",
    },
    items: [],
    coverage: {
      sources_searched: ["CN_NPC"],
      sources_not_searched: [],
      partial: false,
      reasons: [],
      filters_applied: ["workspace_scope", "jurisdictions"],
      filters_unsupported: [],
    },
    freshness: {
      evaluated_at: now,
      oldest_snapshot_at: null,
      newest_snapshot_at: null,
      contains_fixture_backed_data: true,
    },
    next_cursor: null,
    warnings: [],
  });

  // 3. legal_fetch
  MCP_TOOL_SCHEMAS.legal_fetch.input.parse({ work_id: "work_123", anchor: "第一条" });
  MCP_TOOL_SCHEMAS.legal_fetch.output.parse({
    found: false,
    work: null,
    version: null,
    passages: [],
    warnings: [],
  });

  // 4. legal_resolve_citation (preserves ambiguity)
  MCP_TOOL_SCHEMAS.legal_resolve_citation.input.parse({ citation_text: "Civil Code Art. 1" });
  const ambig = MCP_TOOL_SCHEMAS.legal_resolve_citation.output.parse({
    citation_text: "Civil Code Art. 1",
    normalized_citation: "civil-code:art-1",
    resolution_status: "ambiguous",
    candidates: [
      {
        work_id: "work_cn",
        version_id: "ver_cn",
        fragment_id: "frag_cn",
        canonical_title: "中华人民共和国民法典",
        jurisdiction_id: "cn-mainland",
        anchor: "第一条",
        official_url: "https://flk.npc.gov.cn/detail?id=ff808081729d1efe01729d50b5c500bf",
        match_reason: "Matches Civil Code in cn-mainland",
        confidence_score: 0.72,
      },
      {
        work_id: "work_jp",
        version_id: "ver_jp",
        fragment_id: null,
        canonical_title: "民法",
        jurisdiction_id: "jp-national",
        anchor: null,
        official_url: "https://laws.e-gov.go.jp/api/2/law_revisions/129AC0000000089",
        match_reason: "Matches Civil Code in jp-national",
        confidence_score: 0.68,
      },
    ],
    warnings: ["Multiple jurisdictions match 'Civil Code Art. 1'; specify jurisdiction_hint."],
  });
  assert.equal(ambig.resolution_status, "ambiguous");

  // 5. legal_verify_citations (strict 6-axis separation + defaults)
  MCP_TOOL_SCHEMAS.legal_verify_citations.input.parse({
    items: [
      {
        item_id: "c1",
        citation_text: "中华人民共和国民法典 第一千零三十二条",
        quoted_text: "自然人享有隐私权。",
        requested_date: "2026-12-01",
      },
    ],
  });
  const verified = MCP_TOOL_SCHEMAS.legal_verify_citations.output.parse({
    evaluated_at: now,
    results: [
      {
        item_id: "c1",
        citation_text: "中华人民共和国民法典 第一千零三十二条",
        resolved_work_id: "work_civil",
        resolved_version_id: "ver_civil",
        resolved_fragment_id: "frag_1032",
        official_url: "https://flk.npc.gov.cn/detail?id=ff808081729d1efe01729d50b5c500bf",
        snapshot_hash: sampleHash,
        citation_resolved: { status: "verified", detail: "Unique match to Art. 1032" },
        quotation_matches_recorded_text: { status: "verified", detail: "Exact substring match" },
        version_resolved_for_requested_date: { status: "verified", detail: "In force since 2021-01-01" },
        source_authenticity_checked: { status: "verified", detail: "SHA-256 fixture verified" },
        // Omit proposition_supported & applicability_to_facts to verify safe defaults!
        warnings: [],
      },
    ],
    warnings: [],
  });
  assert.equal(verified.results[0]?.proposition_supported.status, "not_assessed");
  assert.equal(verified.results[0]?.applicability_to_facts.status, "not_determined");

  // 6. legal_history
  MCP_TOOL_SCHEMAS.legal_history.input.parse({ work_id: "work_jiedu", requested_date: "2010-01-01" });
  MCP_TOOL_SCHEMAS.legal_history.output.parse({
    work_id: "work_jiedu",
    canonical_title: "戒毒条例",
    source_id: "CN_MOJ_REGULATIONS",
    history_mode: "in_force_timeline",
    supported_range: { from: "2011-06-26", to: null, complete: true, note: "3 versions" },
    unsupported_date_requested: true,
    requested_date: "2010-01-01",
    matched_version_id: null,
    versions: [],
    caveats: ["Requested date 2010-01-01 precedes original promulgation 2011-06-26."],
  });

  // 7. legal_compare_versions (mandatory legal_effect_disclaimer)
  const sampleVersion = {
    version_id: "ver_1",
    work_id: "work_jiedu",
    version_label: "2018",
    publisher_version_id: "324",
    enacted_date: "2018-09-18",
    published_date: "2018-09-18",
    effective_from: "2018-09-18",
    effective_to: "2026-10-28",
    decision_date: null,
    observed_at: now,
    temporal_granularity: "day" as const,
    temporal_uncertainty: null,
    status: "amended" as const,
    status_source: "CN_MOJ_REGULATIONS",
    history_mode: "in_force_timeline" as const,
    is_latest_in_history: false,
    supported_history_range: { from: "2011-06-26", to: null, complete: true, note: "3 versions" },
  };
  MCP_TOOL_SCHEMAS.legal_compare_versions.input.parse({
    work_id: "work_jiedu",
    base_version_id: "ver_1",
    target_version_id: "ver_2",
  });
  MCP_TOOL_SCHEMAS.legal_compare_versions.output.parse({
    work_id: "work_jiedu",
    base_version: sampleVersion,
    target_version: { ...sampleVersion, version_id: "ver_2", status: "in_force", is_latest_in_history: true },
    chunks: [
      {
        anchor: "第四条",
        change_kind: "modified",
        base_version_id: "ver_1",
        base_snapshot_hash: sampleHash,
        base_text: "制定戒毒医疗机构设置规划",
        target_version_id: "ver_2",
        target_snapshot_hash: sampleHash,
        target_text: "在医疗机构设置规划中明确戒毒医疗机构设置管理要求",
      },
    ],
    legal_effect_disclaimer:
      "Textual diff reports wording changes between recorded snapshots only and does not equate to legal effect or transitional applicability.",
    warnings: [],
  });

  // 8. legal_related
  MCP_TOOL_SCHEMAS.legal_related.input.parse({ work_id: "work_notice_119" });
  MCP_TOOL_SCHEMAS.legal_related.output.parse({
    work_id: "work_notice_119",
    relations: [
      {
        relation_id: "rel_1",
        source_work_id: "work_notice_119",
        source_fragment_id: null,
        target_work_id: null,
        target_citation_raw: "指导性案例123号",
        relation_type: "supersedes",
        relation_provenance: "法〔2026〕119号",
        effective_date: "2026-08-15",
        confidence: "authoritative_explicit",
      },
    ],
    graph_completeness: "partial_recorded_only",
    relation_provenance: "CN_SPC_GUIDING_CASES official notice text",
    warnings: [],
  });

  // 9. legal_treaty_status
  MCP_TOOL_SCHEMAS.legal_treaty_status.input.parse({
    treaty_query_or_id: "XXIII-1",
    participants: ["Argentina", "Algeria"],
  });
  MCP_TOOL_SCHEMAS.legal_treaty_status.output.parse({
    found: true,
    treaty_id: "treaty_vclt",
    work_id: "work_vclt",
    canonical_title: "Vienna Convention on the Law of Treaties (1969)",
    depositary: "Secretary-General of the United Nations",
    mtdsg_no: "XXIII-1",
    registration_number: "27 January 1980, No. 18232",
    adoption_place_and_date: "Vienna, 23 May 1969",
    entry_into_force_date: "1980-01-27",
    entry_into_force_rule: "27 January 1980, in accordance with article 84(1).",
    signatories_count: 45,
    parties_count: 119,
    participants: [],
    reservations_and_declarations_summary: "Declarations and Reservations present",
    official_url: "https://treaties.un.org/Pages/ViewDetailsIII.aspx?src=TREATY&mtdsg_no=XXIII-1&chapter=23&Temp=mtdsg3&clang=_en",
    snapshot_hash: sampleHash,
    retrieved_at: now,
    fields_retrieved: ["depositary", "mtdsg_no", "signatories_count", "parties_count"],
    missing_fields: ["entry_into_force_for_participant"],
    warnings: [],
  });

  // 10. legal_build_evidence_pack
  MCP_TOOL_SCHEMAS.legal_build_evidence_pack.input.parse({
    query_or_topic: "Data Protection",
    jurisdictions: ["uk-national", "eu-union"],
  });
  MCP_TOOL_SCHEMAS.legal_build_evidence_pack.output.parse({
    package_id: "pack_001",
    generated_at: now,
    request_scope: {
      query_or_topic: "Data Protection",
      jurisdictions: ["uk-national", "eu-union"],
      as_of: null,
      workspace_scope: "public",
    },
    sources_consulted: [
      {
        source_id: "UK_LEGISLATION",
        lifecycle_status: "live_probe_passed",
        operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
        fixture_backed: true,
        retrieved_at: now,
      },
    ],
    passages: [],
    coverage_gaps: ["US_COURTLISTENER access_blocked (HTTP 401)"],
    failures: [],
    warnings: [],
    reproducibility_hash: sampleHash,
  });
});
