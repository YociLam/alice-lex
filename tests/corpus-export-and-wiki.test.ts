import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  ContentAddressedTextObjectSchema,
  CorpusManifestSchema,
  LightweightIndexPayloadSchema,
  OfflinePackPayloadSchema,
  SourceCapabilityMatrixSchema,
} from "../src/contracts/index.js";
import {
  GLOBAL_LEXIFINA_DEFAULT_MANIFEST_URL,
  GLOBAL_LEXIFINA_DEFAULT_MCP_URL,
  GLOBAL_LEXIFINA_PRIVATE_SCOPE_WARNING,
  GLOBAL_LEXIFINA_SECONDARY_WARNING,
  GlobalLexifinaAdapter,
  createAllAdapters,
} from "../src/adapters/index.js";
import {
  DriftDetector,
  WikiAuthorityError,
  WikiQuoteVerificationError,
  WikiStore,
} from "../src/ops/index.js";
import {
  LegalDatabase,
  OnlineCorpusClient,
  SqliteDualFtsSearchAdapter,
  deterministicId,
  loadPhase0Fixtures,
  loadVerifiedProductionCorpus,
  sha256Hex,
} from "../src/storage/index.js";
// @ts-expect-error ESM script module with runtime exports
import { exportOnlineCorpus } from "../scripts/export-online-corpus.mjs";

const WORKSPACE_ROOT = process.cwd();

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function collectFilesRecursively(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursively(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out.sort();
}

// ---------------------------------------------------------------------------
// 1. Unified 41-Source Matrix & 30-Adapter Factory
// ---------------------------------------------------------------------------

test("1. Unified 41-source capability matrix and 30-adapter factory wire 7 CN + 14 Global + 9 Regional adapters cleanly", () => {
  const matrixRaw = JSON.parse(
    fs.readFileSync(
      path.join(WORKSPACE_ROOT, "data/registry/source_capability_matrix.json"),
      "utf8",
    ),
  ) as unknown;
  const matrix = SourceCapabilityMatrixSchema.parse(matrixRaw);
  assert.equal(matrix.sources.length, 41);
  assert.equal(matrix.summary.total_sources, 41);

  const matrixIds = new Set(matrix.sources.map((s) => s.source_id));

  const adapters = createAllAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    env: {},
  });

  assert.equal(adapters.cn.all.length, 7);
  assert.equal(adapters.global.all.length, 14);
  assert.equal(adapters.regional.all.length, 9);
  assert.equal(adapters.all.length, 30);

  const uniqueSourceIds = new Set(adapters.all.map((a) => a.sourceId));
  assert.equal(uniqueSourceIds.size, 30);

  for (const sourceId of uniqueSourceIds) {
    assert.ok(
      matrixIds.has(sourceId),
      `Adapter sourceId "${sourceId}" must exist in 41-source capability matrix`,
    );
    assert.equal(adapters.bySourceId[sourceId]?.sourceId, sourceId);
  }
});

// ---------------------------------------------------------------------------
// 2. Phase 0 Preservation & Production Corpus Completeness
// ---------------------------------------------------------------------------

test("2. loadPhase0Fixtures preserves exact 30/77/137 baseline while loadVerifiedProductionCorpus loads all 1,260 Civil Code articles, tenancy norms, Wave 2 regional & US eCFR", () => {
  // Verify Phase 0 gold regression baseline is 100% intact
  const db0 = new LegalDatabase(":memory:");
  try {
    db0.migrate();
    const s0 = new SqliteDualFtsSearchAdapter(db0);
    const r0 = loadPhase0Fixtures(db0, s0, WORKSPACE_ROOT);
    assert.equal(r0.verified_fixtures, 48);
    assert.equal(r0.sources_loaded, 41);
    assert.equal(r0.counts.legal_works, 30);
    assert.equal(r0.counts.legal_versions, 77);
    assert.equal(r0.counts.fragments, 137);
    assert.equal(r0.counts.acquisition_snapshots, 48);
  } finally {
    db0.close();
  }

  // Verify Production Corpus loader completeness
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    const prod = loadVerifiedProductionCorpus(db, search, WORKSPACE_ROOT);

    assert.equal(prod.civil_code_articles, 1260);
    assert.equal(prod.regional_wave2_fixtures, 8);
    assert.equal(prod.verified_fixtures, 56);
    assert.ok(prod.aliases_loaded >= 25);

    // Confirm all 1,260 Civil Code articles with structured contextual_prefix
    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", "中华人民共和国民法典");
    const civilCountRow = db.db
      .prepare("SELECT COUNT(*) AS c FROM fragments WHERE work_id = ?")
      .get(civilWorkId) as { c: number };
    assert.equal(Number(civilCountRow.c), 1260);

    const art543 = db.db
      .prepare(
        "SELECT anchor, original_text, contextual_prefix FROM fragments WHERE work_id = ? AND anchor = ?",
      )
      .get(civilWorkId, "第五百四十三条") as
      | { anchor: string; original_text: string; contextual_prefix: string }
      | undefined;
    assert.ok(art543, "Civil Code Art. 543 must be loaded");
    assert.ok(art543.original_text.includes("当事人协商一致，可以变更合同"));
    assert.ok(
      art543.contextual_prefix.startsWith(
        "cn-mainland | primary_legislation | 中华人民共和国民法典 |",
      ),
    );
    assert.ok(art543.contextual_prefix.endsWith("| in_force@2021-01-01..-"));

    // Confirm State Council Order 812 (Arts. 2, 6, 9, 29, 49, 50)
    const order812WorkId = deterministicId("work", "CN_GOV_POLICY", "住房租赁条例");
    const order812Anchors = (
      db.db
        .prepare("SELECT anchor FROM fragments WHERE work_id = ?")
        .all(order812WorkId) as Array<{ anchor: string }>
    ).map((r) => r.anchor);
    for (const req of ["第二条", "第六条", "第九条", "第二十九条", "第四十九条", "第五十条"]) {
      assert.ok(order812Anchors.includes(req), `Order 812 missing ${req}`);
    }

    // Confirm MOHURD Order 6 (Arts. 2, 7, 9(2) retaining 随意, 25–27)
    const order6WorkId = deterministicId("work", "CN_GOV_POLICY", "商品房屋租赁管理办法");
    const order6Art9 = db.db
      .prepare("SELECT original_text FROM fragments WHERE work_id = ? AND anchor = '第九条'")
      .get(order6WorkId) as { original_text: string } | undefined;
    assert.ok(order6Art9, "Order 6 Art. 9 must be loaded");
    assert.ok(
      order6Art9.original_text.includes("不得单方面随意提高租金水平"),
      "Order 6 Art. 9(2) must retain exact wording including 随意",
    );
    const order6Anchors = (
      db.db
        .prepare("SELECT anchor FROM fragments WHERE work_id = ?")
        .all(order6WorkId) as Array<{ anchor: string }>
    ).map((r) => r.anchor);
    for (const req of ["第二条", "第七条", "第九条", "第二十五条", "第二十六条", "第二十七条"]) {
      assert.ok(order6Anchors.includes(req), `Order 6 missing ${req}`);
    }

    // Confirm SPC Urban Housing Lease Interpretation 法释〔2020〕17号 (Arts. 1, 2, 3, 5, 16)
    const spcLeaseWorkId = deterministicId(
      "work",
      "CN_SPC_INTERPRETATIONS",
      "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释",
    );
    const spcAnchors = (
      db.db
        .prepare("SELECT anchor FROM fragments WHERE work_id = ?")
        .all(spcLeaseWorkId) as Array<{ anchor: string }>
    ).map((r) => r.anchor);
    for (const req of ["第一条", "第二条", "第三条", "第五条", "第十六条"]) {
      assert.ok(spcAnchors.includes(req), `SPC urban lease interpretation missing ${req}`);
    }

    // Confirm US_ECFR 45 CFR § 164.520 & Wave 2 regional works (MX, AR, IL, NG)
    for (const sourceId of [
      "US_ECFR",
      "MX_DIPUTADOS_DOF",
      "AR_INFOLEG",
      "IL_KNESSET_NLD",
      "NG_PLAC_GAZETTES",
    ]) {
      const row = db.db
        .prepare("SELECT COUNT(*) AS c FROM legal_works WHERE source_id = ?")
        .get(sourceId) as { c: number };
      assert.ok(Number(row.c) >= 1, `Expected production work for ${sourceId}`);
    }

    // Confirm citation_relations (Order 812 <-> Order 6 coordination_review & SPC <-> Civil Code)
    const coordRel = db.db
      .prepare(
        `SELECT relation_type, relation_provenance
         FROM citation_relations
         WHERE source_work_id = ? AND target_work_id = ?`,
      )
      .get(order812WorkId, order6WorkId) as
      | { relation_type: string; relation_provenance: string }
      | undefined;
    assert.ok(coordRel);
    assert.equal(coordRel.relation_type, "related_document");
    assert.ok(coordRel.relation_provenance.includes("coordination_review"));

    const interpRel = db.db
      .prepare(
        `SELECT relation_type
         FROM citation_relations
         WHERE source_work_id = ? AND target_work_id = ?`,
      )
      .get(spcLeaseWorkId, civilWorkId) as { relation_type: string } | undefined;
    assert.equal(interpRel?.relation_type, "interprets");

    // Confirm legal_aliases instant lookup
    assert.equal(db.lookupLegalAliases("民法典", "cn-mainland")[0]?.work_id, civilWorkId);
    assert.equal(db.lookupLegalAliases("civil code", "cn-mainland")[0]?.work_id, civilWorkId);
    assert.equal(db.lookupLegalAliases("住房租赁条例", "cn-mainland")[0]?.work_id, order812WorkId);
    assert.equal(
      db.lookupLegalAliases("45 cfr 164.520", "us-federal")[0]?.work_id,
      deterministicId("work", "US_ECFR", "45 CFR 164.520"),
    );
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Deterministic Export, Pure-Text Objects & Optional Ed25519 Signing
// ---------------------------------------------------------------------------

test("3. export-online-corpus.mjs produces 100% deterministic output, zero-full-body index, pure-text objects, and valid Ed25519 signatures", async () => {
  const tmp1 = makeTempDir("corpus-det-1-");
  const tmp2 = makeTempDir("corpus-det-2-");
  const tmpSigned = makeTempDir("corpus-signed-");

  try {
    const res1 = exportOnlineCorpus({
      workspaceRoot: WORKSPACE_ROOT,
      outDir: tmp1,
      corpusRelease: "2026.12.20-r1",
      corpusEpoch: 1,
      generatedUtc: "2026-12-20T00:00:00Z",
    });
    const res2 = exportOnlineCorpus({
      workspaceRoot: WORKSPACE_ROOT,
      outDir: tmp2,
      corpusRelease: "2026.12.20-r1",
      corpusEpoch: 1,
      generatedUtc: "2026-12-20T00:00:00Z",
    });

    // Determinism: exact identical hashes & file trees across repeated runs
    assert.equal(res1.manifest.manifest_sha256, res2.manifest.manifest_sha256);
    assert.equal(res1.manifest.index.sha256, res2.manifest.index.sha256);
    assert.deepEqual(
      res1.manifest.packs.map((p: { pack_id: string; sha256: string }) => [p.pack_id, p.sha256]),
      res2.manifest.packs.map((p: { pack_id: string; sha256: string }) => [p.pack_id, p.sha256]),
    );

    const files1 = collectFilesRecursively(tmp1).map((f) => path.relative(tmp1, f));
    const files2 = collectFilesRecursively(tmp2).map((f) => path.relative(tmp2, f));
    assert.deepEqual(files1, files2);
    for (const rel of files1) {
      const h1 = sha256Hex(fs.readFileSync(path.join(tmp1, rel)));
      const h2 = sha256Hex(fs.readFileSync(path.join(tmp2, rel)));
      assert.equal(h1, h2, `Export file "${rel}" must be byte-for-byte deterministic`);
    }

    // Verify lightweight-index.json has ZERO original_text / normalized_text keys
    const rawIndex = JSON.parse(
      fs.readFileSync(path.join(tmp1, "index/lightweight-index.json"), "utf8"),
    ) as { fragments: Array<Record<string, unknown>> };
    const validatedIndex = LightweightIndexPayloadSchema.parse(rawIndex);
    assert.ok(validatedIndex.fragments.length >= 1400);
    for (const frag of rawIndex.fragments) {
      assert.equal("original_text" in frag, false, "lightweight-index must NOT store original_text");
      assert.equal(
        "normalized_text" in frag,
        false,
        "lightweight-index must NOT store normalized_text",
      );
    }

    // Verify EVERY object under objects/sha256/** is strictly pure text ONLY
    const objectFiles = collectFilesRecursively(path.join(tmp1, "objects/sha256"));
    assert.equal(objectFiles.length, res1.manifest.stats.objects_count);
    assert.ok(
      objectFiles.length < validatedIndex.fragments.length,
      "Content-addressed objects should deduplicate identical provisions across versions",
    );
    for (const objFile of objectFiles) {
      const parsed = JSON.parse(fs.readFileSync(objFile, "utf8")) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(parsed).sort(),
        ["byte_length", "content_sha256", "original_text"],
        `Content-addressed object ${objFile} must contain ONLY pure-text keys`,
      );
      const valid = ContentAddressedTextObjectSchema.parse(parsed);
      assert.equal(
        sha256Hex(Buffer.from(valid.original_text, "utf8")),
        valid.content_sha256,
      );
      assert.equal(Buffer.byteLength(valid.original_text, "utf8"), valid.byte_length);
    }

    // Verify optional Ed25519 signing works seamlessly with OnlineCorpusClient (ed25519_required)
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const keyFile = path.join(tmpSigned, "test-ed25519.pem");
    fs.writeFileSync(keyFile, privPem, "utf8");
    const signedOutDir = path.join(tmpSigned, "repo");

    const signedRes = exportOnlineCorpus({
      workspaceRoot: WORKSPACE_ROOT,
      outDir: signedOutDir,
      corpusRelease: "2026.12.20-r1",
      corpusEpoch: 1,
      signingKeyFile: keyFile,
      keyId: "test-key-v1",
    });
    assert.ok(signedRes.manifest.signature);

    const verifyDb = new LegalDatabase(":memory:");
    try {
      verifyDb.migrate();
      const search = new SqliteDualFtsSearchAdapter(verifyDb);
      const client = new OnlineCorpusClient({
        db: verifyDb,
        searchAdapter: search,
        baseUrl: `${pathToFileURL(signedOutDir).href}/`,
        trustMode: "ed25519_required",
        publicKeyPem: pubPem,
      });
      const synced = await client.syncLightweightIndex();
      assert.equal(synced.signature_verified, true);
      assert.equal(synced.fragments_synced, signedRes.manifest.stats.fragments);
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
    fs.rmSync(tmp2, { recursive: true, force: true });
    fs.rmSync(tmpSigned, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. OnlineCorpusClient Against Real Exported `corpus-repo/`
// ---------------------------------------------------------------------------

test("4. OnlineCorpusClient syncLightweightIndex, hydrateFragmentText & downloadOfflinePacks work end-to-end against real exported corpus-repo/", async () => {
  const repoDir = path.join(WORKSPACE_ROOT, "corpus-repo");
  assert.ok(fs.existsSync(path.join(repoDir, "manifest.json")), "corpus-repo/manifest.json must exist");
  assert.ok(
    fs.existsSync(path.join(repoDir, "index/lightweight-index.json")),
    "corpus-repo/index/lightweight-index.json must exist",
  );
  assert.ok(fs.existsSync(path.join(repoDir, "README.md")), "corpus-repo/README.md must exist");

  const manifest = CorpusManifestSchema.parse(
    JSON.parse(fs.readFileSync(path.join(repoDir, "manifest.json"), "utf8")),
  );
  assert.equal(manifest.manifest_schema_version, "1.0.0");
  assert.ok(manifest.packs.length >= 15);

  // Spot-validate cn-mainland pack schema
  const cnPack = OfflinePackPayloadSchema.parse(
    JSON.parse(fs.readFileSync(path.join(repoDir, "packs/cn-mainland.pack.json"), "utf8")),
  );
  assert.equal(cnPack.pack_id, "cn-mainland");
  assert.ok(cnPack.fragments.length >= 1290);

  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    const client = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: `${pathToFileURL(repoDir).href}/`,
      storageMode: "online_lightweight",
    });

    // 4a. Sync lightweight index (zero local full bodies)
    const syncRes = await client.syncLightweightIndex();
    assert.equal(syncRes.corpus_epoch, manifest.corpus_epoch);
    assert.equal(syncRes.fragments_synced, manifest.stats.fragments);

    const statusAfterSync = client.getCorpusStatus();
    assert.equal(statusAfterSync.local_text_fragments, 0);
    assert.equal(statusAfterSync.remote_only_fragments, manifest.stats.fragments);

    // 4b. Search Civil Code Art. 543, Order 6 Art. 9 (随意), US eCFR § 164.520 (inmate), AR Ley 25.326
    const hit543 = search.search({
      query: "变更合同",
      jurisdictions: ["cn-mainland"],
      limit: 5,
    });
    assert.ok(hit543.items.some((h) => h.anchor === "第五百四十三条"));

    const hitOrder6 = search.search({
      query: "单方面随意提高租金",
      jurisdictions: ["cn-mainland"],
      limit: 5,
    });
    assert.ok(hitOrder6.items.some((h) => h.canonical_title === "商品房屋租赁管理办法"));

    const hitEcfr = search.search({
      query: "inmate correctional institution",
      jurisdictions: ["us-federal"],
      limit: 5,
    });
    assert.ok(
      hitEcfr.items.some((h) => h.source_id === "US_ECFR"),
      "Contentless FTS5 must recall tail term 'inmate' from US_ECFR 45 CFR § 164.520(a)(3)",
    );

    const hitAr = search.search({
      query: "datos personales",
      jurisdictions: ["ar-national"],
      limit: 5,
    });
    assert.ok(hitAr.items.some((h) => h.source_id === "AR_INFOLEG"));

    // 4c. On-demand hydration from content-addressed objects + LRU hit
    const fragId = hit543.items.find((h) => h.anchor === "第五百四十三条")!.fragment_id;
    const h1 = await client.hydrateFragmentText(fragId);
    assert.ok(h1);
    assert.equal(h1.source, "remote_object");
    assert.ok(h1.original_text.includes("当事人协商一致，可以变更合同"));

    const h2 = await client.hydrateFragmentText(fragId);
    assert.ok(h2);
    assert.equal(h2.source, "lru_cache");
    assert.equal(h2.original_text, h1.original_text);

    // 4d. Download offline packs & verify strict zero-network offline hydration
    const dl = await client.downloadOfflinePacks({ packs: ["cn-mainland", "us-federal"] });
    assert.deepEqual(dl.downloaded_packs.sort(), ["cn-mainland", "us-federal"]);
    assert.ok(dl.fragments_materialized >= 1300);

    client.setStorageMode("offline_downloaded");
    const offlineHydrated = await client.hydrateFragmentText(fragId);
    assert.ok(offlineHydrated);
    assert.equal(offlineHydrated.source, "local_sqlite");
    assert.ok(offlineHydrated.original_text.includes("当事人协商一致，可以变更合同"));
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Upgraded DriftDetector: 56 Provenance Fixtures + Status-Only & Relation Drift
// ---------------------------------------------------------------------------

test("5. DriftDetector verifies all 56 default provenance fixtures and catches pure status-only & citation-relation drift", () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadVerifiedProductionCorpus(db, search, WORKSPACE_ROOT);

    const detector = new DriftDetector(db);
    detector.recordBaseline();

    // 5a. Default provenance verification audits 18 CN + 22 Global + 8 Regional + 8 Wave-2 = 56 fixtures
    const provReport = detector.verifyProvenanceManifests({
      workspaceRoot: WORKSPACE_ROOT,
    });
    assert.equal(provReport.status, "clean", provReport.alerts.join("; "));
    assert.equal(provReport.total_checked, 56);
    assert.equal(provReport.counts_by_classification.unchanged, 56);
    assert.equal(provReport.counts_by_classification.provenance_mismatch, 0);

    // 5b. Pure status-only change (Guiding Case 279 -> superseded_no_longer_referenced, zero text change!)
    const gcWorkId = deterministicId("work", "CN_SPC_GUIDING_CASES", "指导性案例279号");
    const gcVerRow = db.db
      .prepare("SELECT version_id FROM legal_versions WHERE work_id = ?")
      .get(gcWorkId) as { version_id: string };
    db.db
      .prepare(
        "UPDATE legal_versions SET status = 'superseded_no_longer_referenced' WHERE version_id = ?",
      )
      .run(gcVerRow.version_id);

    const statusDrift = detector.detectSnapshotDrift();
    assert.equal(statusDrift.status, "drift_detected");
    const gcDriftEntry = statusDrift.entries.find(
      (e) => e.entity_kind === "work" && e.entity_id === gcWorkId,
    );
    assert.equal(
      gcDriftEntry?.classification,
      "content_changed",
      "DriftDetector must catch pure version status change (不再参照) even when fragment bytes are unchanged",
    );

    // Re-baseline cleanly, then test pure citation_relations addition with zero fragment edits
    detector.recordBaseline();
    const cleanAfterRebaseline = detector.detectSnapshotDrift();
    assert.equal(cleanAfterRebaseline.status, "clean");

    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", "中华人民共和国民法典");
    db.upsertCitationRelation({
      relation_id: "rel_test_supersession_edge",
      source_work_id: gcWorkId,
      source_fragment_id: null,
      target_work_id: civilWorkId,
      target_citation_raw: "Test amending edge",
      relation_type: "amends",
      relation_provenance: "unit_test_relation_drift",
      effective_date: "2026-12-20",
      confidence: "authoritative_explicit",
    });

    const relDrift = detector.detectSnapshotDrift();
    assert.equal(relDrift.status, "drift_detected");
    assert.equal(
      relDrift.entries.find((e) => e.entity_kind === "work" && e.entity_id === civilWorkId)
        ?.classification,
      "content_changed",
      "DriftDetector must catch newly added citation_relations edges on target work",
    );
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 6. WikiStore: Quote Verification, Isolation, Stale Suppression & All 7 Triggers
// ---------------------------------------------------------------------------

test("6. WikiStore enforces generated_explanation authority, compareQuotation verification, workspace isolation, stale body suppression & all 7 invalidation triggers", async () => {
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    loadVerifiedProductionCorpus(db, search, WORKSPACE_ROOT);

    const detector = new DriftDetector(db);
    const wiki = new WikiStore(db, {
      clock: () => new Date("2026-12-20T12:00:00Z"),
    });

    const order6WorkId = deterministicId("work", "CN_GOV_POLICY", "商品房屋租赁管理办法");
    const order6Art9Row = db.db
      .prepare(
        "SELECT fragment_id, version_id, work_id, original_text, snapshot_hash FROM fragments WHERE work_id = ? AND anchor = '第九条'",
      )
      .get(order6WorkId) as {
      fragment_id: string;
      version_id: string;
      work_id: string;
      original_text: string;
      snapshot_hash: string;
    };

    const gcWorkId = deterministicId("work", "CN_SPC_GUIDING_CASES", "指导性案例279号");
    const gcHoldingRow = db.db
      .prepare(
        "SELECT fragment_id, version_id, work_id, original_text, snapshot_hash FROM fragments WHERE work_id = ? AND anchor = '裁判要点-1'",
      )
      .get(gcWorkId) as {
      fragment_id: string;
      version_id: string;
      work_id: string;
      original_text: string;
      snapshot_hash: string;
    };

    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", "中华人民共和国民法典");
    const civilArt543Row = db.db
      .prepare(
        "SELECT fragment_id, version_id, work_id, original_text, snapshot_hash FROM fragments WHERE work_id = ? AND anchor = '第五百四十三条'",
      )
      .get(civilWorkId) as {
      fragment_id: string;
      version_id: string;
      work_id: string;
      original_text: string;
      snapshot_hash: string;
    };

    // 6a. Reject non-generated_explanation authority
    assert.throws(
      () =>
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "bad-authority",
          title: "Bad Authority",
          markdown_body: "Should fail",
          text_authority: "authoritative_text",
        }),
      WikiAuthorityError,
    );

    // 6b. Reject tampered statutory_quote (omitting "随意" from Order 6 Art. 9!) — zero rows persisted
    assert.throws(
      () =>
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "tampered-rent-memo",
          title: "Tampered Quote Test",
          markdown_body: "Claims landlord can never raise rent.",
          citations: [
            {
              claim_id: "c-tampered",
              claim_type: "statutory_quote",
              work_id: order6Art9Row.work_id,
              version_id: order6Art9Row.version_id,
              fragment_id: order6Art9Row.fragment_id,
              quoted_text: "房屋租赁合同期内，出租人不得单方面提高租金水平。",
            },
          ],
        }),
      WikiQuoteVerificationError,
    );
    assert.equal(wiki.getPage("public", "tampered-rent-memo"), null);

    // 6c. Accept verified verbatim statutory_quote passing compareQuotation()
    const savedRentPage = wiki.upsertPage({
      workspace_scope: "public",
      slug: "cn-rent-increase-memo",
      title: "China Mainland Mid-Lease Rent Increase Analysis",
      jurisdictions: ["cn-mainland"],
      topic_tags: ["housing_lease", "rent"],
      watched_jurisdictions: ["cn-mainland"],
      watched_topics: ["housing_lease", "rent"],
      valid_as_of_date: "2026-12-20",
      verified_epoch: 1,
      markdown_body: "# Rent Increase Memo\nVerified against Civil Code Art. 543 and Order 6 Art. 9.",
      citations: [
        {
          claim_id: "c-order6-art9",
          claim_type: "statutory_quote",
          work_id: order6Art9Row.work_id,
          version_id: order6Art9Row.version_id,
          fragment_id: order6Art9Row.fragment_id,
          quoted_text: "房屋租赁合同期内，出租人不得单方面随意提高租金水平。",
        },
        {
          claim_id: "c-civil-543",
          claim_type: "statutory_quote",
          work_id: civilArt543Row.work_id,
          version_id: civilArt543Row.version_id,
          fragment_id: civilArt543Row.fragment_id,
          quoted_text: "当事人协商一致，可以变更合同。",
        },
      ],
    });
    assert.equal(savedRentPage.text_authority, "generated_explanation");
    assert.equal(savedRentPage.status, "fresh");
    assert.equal(savedRentPage.citations?.length, 2);

    // 6d. Composite (workspace_scope, slug) isolation: identical slug in two private matters
    wiki.upsertPage({
      workspace_scope: "private:matter-1",
      slug: "rent-analysis",
      title: "Matter 1 Confidential Memo",
      page_kind: "matter_memo",
      markdown_body: "Confidential Matter 1 strategy",
    });
    wiki.upsertPage({
      workspace_scope: "private:matter-2",
      slug: "rent-analysis",
      title: "Matter 2 Confidential Memo",
      page_kind: "matter_memo",
      markdown_body: "Confidential Matter 2 strategy",
    });
    assert.equal(
      wiki.getPage("private:matter-1", "rent-analysis")?.page.markdown_body,
      "Confidential Matter 1 strategy",
    );
    assert.equal(
      wiki.getPage("private:matter-2", "rent-analysis")?.page.markdown_body,
      "Confidential Matter 2 strategy",
    );
    assert.equal(wiki.getPage("public", "rent-analysis"), null);

    // 6e. Trigger 3 (version_status_changed) via DriftDetector -> WikiStore.applyDriftReport()
    wiki.upsertPage({
      workspace_scope: "public",
      slug: "guiding-case-279-note",
      title: "SPC Guiding Case 279 Note",
      page_kind: "case_note",
      jurisdictions: ["cn-mainland"],
      topic_tags: ["copyright"],
      verified_epoch: 1,
      markdown_body: "Guiding Case 279 active analysis body.",
      citations: [
        {
          claim_id: "c-gc-279",
          claim_type: "doctrinal_summary",
          work_id: gcHoldingRow.work_id,
          version_id: gcHoldingRow.version_id,
          fragment_id: gcHoldingRow.fragment_id,
        },
      ],
    });

    detector.recordBaseline();
    db.db
      .prepare(
        "UPDATE legal_versions SET status = 'superseded_no_longer_referenced' WHERE version_id = ?",
      )
      .run(gcHoldingRow.version_id);

    const drift3 = detector.detectSnapshotDrift();
    const inv3 = wiki.applyDriftReport(drift3, "2026-12-20");
    assert.ok(inv3.invalidated_pages >= 1);
    const gcDecision = inv3.decisions.find((d) => d.slug === "guiding-case-279-note");
    assert.equal(gcDecision?.should_invalidate, true);
    assert.ok(gcDecision?.reasons.some((r) => r.code === "version_status_changed"));

    // Verify default stale body suppression + explicit includeStaleBody override
    const staleRead = wiki.getPage("public", "guiding-case-279-note");
    assert.ok(staleRead);
    assert.equal(staleRead.page.status, "stale_needs_reverification");
    assert.equal(staleRead.body_suppressed, true);
    assert.equal(staleRead.page.markdown_body, "");
    assert.ok(staleRead.stale_reason?.includes("version_status_changed"));
    assert.equal(staleRead.anchored_pins.length, 1);

    const staleWithBody = wiki.getPage("public", "guiding-case-279-note", {
      includeStaleBody: true,
    });
    assert.equal(staleWithBody?.body_suppressed, false);
    assert.equal(staleWithBody?.page.markdown_body, "Guiding Case 279 active analysis body.");

    // 6f. Trigger 5 (new_related_authority_added) via DriftDetector -> applyDriftReport()
    detector.recordBaseline();
    db.upsertCitationRelation({
      relation_id: "rel_new_amendment_on_order6",
      source_work_id: civilWorkId,
      source_fragment_id: null,
      target_work_id: order6WorkId,
      target_citation_raw: "Hypothetical amendment edge on Order 6",
      relation_type: "amends",
      relation_provenance: "test_new_related_authority",
      effective_date: "2026-12-20",
      confidence: "authoritative_explicit",
    });
    const drift5 = detector.detectSnapshotDrift();
    const inv5 = wiki.applyDriftReport(drift5, "2026-12-20");
    const rentDecision5 = inv5.decisions.find((d) => d.slug === "cn-rent-increase-memo");
    assert.equal(rentDecision5?.should_invalidate, true);
    assert.ok(rentDecision5?.reasons.some((r) => r.code === "new_related_authority_added"));

    // 6g. Trigger 4 (source_gate_changed) via DriftDetector -> applyDriftReport()
    wiki.upsertPage({
      workspace_scope: "public",
      slug: "gate-sensitive-memo",
      title: "Gate Sensitive Memo",
      verified_epoch: 1,
      markdown_body: "Relies on CN_GOV_POLICY",
      citations: [
        {
          claim_id: "c-gate",
          claim_type: "doctrinal_summary",
          work_id: order6Art9Row.work_id,
          version_id: order6Art9Row.version_id,
          fragment_id: order6Art9Row.fragment_id,
        },
      ],
    });
    detector.recordBaseline();
    const mutatedSources = db.getSources().map((s) =>
      s.source_id === "CN_GOV_POLICY"
        ? { ...s, operational_ingestion_gate: "restricted_by_robots_txt" as const }
        : s,
    );
    const drift4 = detector.detectSnapshotDrift({ sources: mutatedSources });
    const inv4 = wiki.applyDriftReport(drift4, "2026-12-20");
    const gateDecision = inv4.decisions.find((d) => d.slug === "gate-sensitive-memo");
    assert.equal(gateDecision?.should_invalidate, true);
    assert.ok(gateDecision?.reasons.some((r) => r.code === "source_gate_changed"));

    // 6h. Trigger 6 (prospective_commencement_reached) via applyDriftReport() with civil date >= 2027-01-01
    //     AU_FRL Privacy Act 1988 already has two scheduled not_yet_in_force versions starting 2027-01-01 & 2027-12-02!
    const auWorkId = deterministicId("work", "AU_FRL", "C2004A03712");
    const auFragRow = db.db
      .prepare("SELECT fragment_id, version_id, work_id FROM fragments WHERE work_id = ? LIMIT 1")
      .get(auWorkId) as { fragment_id: string; version_id: string; work_id: string };
    wiki.upsertPage({
      workspace_scope: "public",
      slug: "au-privacy-memo",
      title: "Australia Privacy Act 1988 Memo",
      jurisdictions: ["au-commonwealth"],
      topic_tags: ["privacy"],
      valid_as_of_date: "2026-12-20",
      verified_epoch: 1,
      markdown_body: "Australia Privacy Act memo verified before 2027-01-01.",
      citations: [
        {
          claim_id: "c-au-1",
          claim_type: "doctrinal_summary",
          work_id: auFragRow.work_id,
          version_id: auFragRow.version_id,
          fragment_id: auFragRow.fragment_id,
        },
      ],
    });
    detector.recordBaseline();
    const cleanBefore2027 = wiki.applyDriftReport(detector.detectSnapshotDrift(), "2026-12-31");
    assert.equal(
      cleanBefore2027.decisions.find((d) => d.slug === "au-privacy-memo")?.should_invalidate,
      false,
    );
    const crossed2027 = wiki.applyDriftReport(detector.detectSnapshotDrift(), "2027-01-01");
    const auDecision = crossed2027.decisions.find((d) => d.slug === "au-privacy-memo");
    assert.equal(auDecision?.should_invalidate, true);
    assert.ok(auDecision?.reasons.some((r) => r.code === "prospective_commencement_reached"));

    // 6i. Triggers 1, 2, 7 (content/snapshot change, fragment removal, watched domain new enactment, epoch rollback)
    //     wired directly to applyEpochChange()
    wiki.upsertPage({
      workspace_scope: "public",
      slug: "epoch-watched-memo",
      title: "Epoch & Watched Domain Memo",
      jurisdictions: ["cn-mainland"],
      topic_tags: ["housing_lease"],
      watched_jurisdictions: ["cn-mainland"],
      watched_topics: ["housing_lease"],
      verified_epoch: 2,
      markdown_body: "Verified at epoch 2",
      citations: [
        {
          claim_id: "c-epoch-1",
          claim_type: "doctrinal_summary",
          work_id: civilArt543Row.work_id,
          version_id: civilArt543Row.version_id,
          fragment_id: civilArt543Row.fragment_id,
        },
      ],
    });

    // Trigger 7a (watched_domain_new_enactment) + Trigger 7b (epoch_rollback_requires_recheck)
    const epochInv = wiki.applyEpochChange(
      {
        previousEpoch: 2,
        newEpoch: 1,
        newRelease: "2026.12.20-rollback",
        changedWorkIds: [],
        changedFragmentIds: [civilArt543Row.fragment_id],
        removedFragmentIds: [],
        syncedAt: "2026-12-20T13:00:00Z",
      },
      {
        newEnactments: [
          {
            work_id: "work_new_housing_act_2026",
            jurisdiction_id: "cn-mainland",
            topic_tags: ["housing_lease"],
            authority_level: "primary_legislation",
          },
        ],
      },
    );
    const epDecision = epochInv.decisions.find((d) => d.slug === "epoch-watched-memo");
    assert.equal(epDecision?.should_invalidate, true);
    assert.ok(epDecision?.reasons.some((r) => r.code === "snapshot_hash_changed"));
    assert.ok(epDecision?.reasons.some((r) => r.code === "watched_domain_new_enactment"));
    assert.ok(epDecision?.reasons.some((r) => r.code === "epoch_rollback_requires_recheck"));

    // Trigger 2 (fragment_or_work_removed)
    wiki.upsertPage({
      workspace_scope: "public",
      slug: "removal-watch-memo",
      title: "Removal Watch Memo",
      verified_epoch: 1,
      markdown_body: "Tracks removal",
      citations: [
        {
          claim_id: "c-rm-1",
          claim_type: "doctrinal_summary",
          work_id: civilArt543Row.work_id,
          version_id: civilArt543Row.version_id,
          fragment_id: civilArt543Row.fragment_id,
        },
      ],
    });
    const rmInv = wiki.applyEpochChange({
      previousEpoch: 1,
      newEpoch: 2,
      newRelease: "2026.12.21-r2",
      changedWorkIds: [civilArt543Row.work_id],
      changedFragmentIds: [],
      removedFragmentIds: [civilArt543Row.fragment_id],
      syncedAt: "2026-12-21T00:00:00Z",
    });
    assert.ok(
      rmInv.decisions
        .find((d) => d.slug === "removal-watch-memo")
        ?.reasons.some((r) => r.code === "fragment_or_work_removed"),
    );
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Live Wiring: OnlineCorpusClient.onEpochChanged -> WikiStore inside Transaction
// ---------------------------------------------------------------------------

test("7. OnlineCorpusClient.onEpochChanged atomically invalidates WikiStore pages inside syncLightweightIndex transaction", async () => {
  const repoDir = makeTempDir("corpus-wiki-hook-");
  const db = new LegalDatabase(":memory:");
  try {
    // Export epoch 1 from real production corpus
    exportOnlineCorpus({
      workspaceRoot: WORKSPACE_ROOT,
      outDir: repoDir,
      corpusRelease: "2026.12.20-r1",
      corpusEpoch: 1,
    });

    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    const wiki = new WikiStore(db);
    const client = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: `${pathToFileURL(repoDir).href}/`,
      onEpochChanged: wiki.createOnlineCorpusEpochHook(),
    });

    await client.syncLightweightIndex();

    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", "中华人民共和国民法典");
    const frag543 = db.db
      .prepare(
        "SELECT fragment_id, version_id, work_id, snapshot_hash, remote_content_sha256 FROM fragments WHERE work_id = ? AND anchor = '第五百四十三条'",
      )
      .get(civilWorkId) as {
      fragment_id: string;
      version_id: string;
      work_id: string;
      snapshot_hash: string;
      remote_content_sha256: string;
    };

    wiki.upsertPage({
      workspace_scope: "public",
      slug: "online-hook-memo",
      title: "Online Corpus Hook Memo",
      verified_epoch: 1,
      markdown_body: "Fresh memo anchored at epoch 1.",
      citations: [
        {
          claim_id: "c-543",
          claim_type: "doctrinal_summary",
          work_id: frag543.work_id,
          version_id: frag543.version_id,
          fragment_id: frag543.fragment_id,
          anchored_snapshot_hash: frag543.snapshot_hash,
          anchored_content_sha256: frag543.remote_content_sha256,
        },
      ],
    });
    assert.equal(wiki.getPage("public", "online-hook-memo")?.page.status, "fresh");

    // Mutate Civil Code Art. 543 in a fresh epoch 2 corpus build & re-sync
    const prodDb2 = new LegalDatabase(":memory:");
    try {
      prodDb2.migrate();
      const s2 = new SqliteDualFtsSearchAdapter(prodDb2);
      loadVerifiedProductionCorpus(prodDb2, s2, WORKSPACE_ROOT);
      prodDb2.db
        .prepare("UPDATE fragments SET original_text = ? WHERE fragment_id = ?")
        .run("第五百四十三条　当事人协商一致，可以变更合同。（模拟修订版测试）", frag543.fragment_id);

      exportOnlineCorpus({
        workspaceRoot: WORKSPACE_ROOT,
        outDir: repoDir,
        corpusRelease: "2026.12.21-r2",
        corpusEpoch: 2,
        db: prodDb2,
      });
    } finally {
      prodDb2.close();
    }

    const sync2 = await client.syncLightweightIndex();
    assert.equal(sync2.corpus_epoch, 2);
    assert.ok(sync2.changed_fragments >= 1);

    // Wiki page MUST now be atomically invalidated and body-suppressed!
    const afterEpoch2 = wiki.getPage("public", "online-hook-memo");
    assert.ok(afterEpoch2);
    assert.equal(afterEpoch2.page.status, "stale_needs_reverification");
    assert.equal(afterEpoch2.body_suppressed, true);
    assert.equal(afterEpoch2.page.markdown_body, "");
    assert.ok(afterEpoch2.stale_reason?.includes("content_sha256_changed"));
  } finally {
    db.close();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. GlobalLexifinaAdapter: Offline Fixture, Secondary Labels, Privacy & Rate Limits
// ---------------------------------------------------------------------------

test("8. GlobalLexifinaAdapter enforces zero-private-egress, offline fixture mode, secondary authority labels, primary precedence & strict rate limits (1 in-flight, 60/min, 10,000/day)", async () => {
  // 8a. Fixture mode: deterministic Netherlands BW 7:670 lookup with ZERO outbound network calls
  let fixtureFetchCalls = 0;
  const fixtureAdapter = new GlobalLexifinaAdapter({
    mode: "fixture",
    fetchImpl: async () => {
      fixtureFetchCalls++;
      throw new Error("MUST NEVER CALL NETWORK IN FIXTURE MODE");
    },
  });

  const fxSearch = await fixtureAdapter.search({
    query: "BW 7:670 opzegverbod",
    jurisdictions: ["nl-national"],
  });
  assert.equal(fixtureFetchCalls, 0);
  assert.equal(fxSearch.fixture_backed, true);
  assert.equal(fxSearch.items.length, 1);
  assert.equal(fxSearch.items[0]?.fragment.text_authority, "secondary_transcription");
  assert.equal(
    fxSearch.items[0]?.work.publisher_identifiers.source_authority,
    "secondary_third_party",
  );
  assert.equal(
    fxSearch.items[0]?.work.official_url,
    "https://wetten.overheid.nl/BWBR0005290",
  );
  assert.ok(fxSearch.warnings.includes(GLOBAL_LEXIFINA_SECONDARY_WARNING));

  // Historical as_of lookup in fixture mode distinguishes 2015 WWZ vs 2020 WAB
  const fx2016 = await fixtureAdapter.fetch({
    publisher_identifier: "nl/bw-7:670",
    as_of: "2016-06-01",
  });
  assert.equal(fx2016.found, true);
  assert.equal(fx2016.version?.effective_from, "2015-07-01");
  assert.equal(fx2016.fragments[0]?.text_authority, "secondary_transcription");
  assert.equal(fixtureFetchCalls, 0);

  // 8b. Strict zero-private-egress guard in LIVE mode (0 outbound calls!)
  let privateFetchCalls = 0;
  const livePrivateGuard = new GlobalLexifinaAdapter({
    mode: "live",
    fetchImpl: async () => {
      privateFetchCalls++;
      throw new Error("MUST NEVER SEND PRIVATE WORKSPACE DATA TO LEXIFINA");
    },
  });
  const privSearch = await livePrivateGuard.search({
    query: "confidential merger dispute",
    jurisdictions: ["nl-national"],
    workspace_scope: "private:matter-007",
  });
  assert.equal(privSearch.items.length, 0);
  assert.ok(privSearch.warnings.includes(GLOBAL_LEXIFINA_PRIVATE_SCOPE_WARNING));
  const privFetch = await livePrivateGuard.fetch({
    publisher_identifier: "nl/bw-7:670",
    workspace_scope: "private:matter-007",
  });
  assert.equal(privFetch.found, false);
  assert.equal(privateFetchCalls, 0);

  // 8c. Primary-jurisdiction precedence guard (fallback_secondary: "on_no_primary")
  const primarySkip = await livePrivateGuard.search({
    query: "Civil Code",
    jurisdictions: ["cn-mainland", "us-federal"],
  });
  assert.equal(primarySkip.items.length, 0);
  assert.equal(privateFetchCalls, 0);
  assert.ok(primarySkip.warnings.some((w) => w.includes("covered by primary official adapters")));

  // 8d. Strict maxInFlight = 1 concurrency cap
  let releaseFirstFetch!: () => void;
  let concurrentCalls = 0;
  const concurrencyAdapter = new GlobalLexifinaAdapter({
    mode: "live",
    baseUrl: GLOBAL_LEXIFINA_DEFAULT_MCP_URL,
    fetchImpl: async (_input, init) => {
      concurrentCalls++;
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
      if (body.method === "tools/list") {
        await new Promise<void>((resolve) => {
          releaseFirstFetch = resolve;
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: { tools: [{ name: "search_law" }, { name: "read_law" }] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "2",
          result: {
            items: [
              {
                title: "Swedish Companies Act",
                jurisdiction_id: "se-national",
                citation_id: "se/abl-1:1",
                anchor: "1 kap. 1 §",
                language: "sv",
                text: "Denna lag innehåller bestämmelser om aktiebolag.",
                official_url: "https://www.riksdagen.se/sv/dokument-och-lagar/",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const firstPromise = concurrencyAdapter.search({
    query: "aktiebolag",
    jurisdictions: ["se-national"],
  });
  // Second concurrent call while first is in flight MUST be immediately rejected as rate_limited
  const secondResult = await concurrencyAdapter.search({
    query: "aktiebolag",
    jurisdictions: ["se-national"],
  });
  assert.equal(secondResult.items.length, 0);
  assert.ok(secondResult.warnings.some((w) => w.includes("rate_limited") && w.includes("maxInFlight=1")));
  assert.equal(concurrentCalls, 1);

  releaseFirstFetch();
  const firstResult = await firstPromise;
  assert.equal(firstResult.items.length, 1);
  assert.equal(firstResult.items[0]?.fragment.text_authority, "secondary_transcription");
  assert.equal(
    firstResult.items[0]?.work.publisher_identifiers.source_authority,
    "secondary_third_party",
  );
  assert.ok(firstResult.warnings.includes(GLOBAL_LEXIFINA_SECONDARY_WARNING));

  // 8e. Strict per-minute (<= 60 req/min) & daily (<= 10,000 req/day) rate-limit caps with injectable clock
  let nowMs = Date.parse("2026-12-20T10:00:00Z");
  let manifestNetworkCalls = 0;
  const rateLimitAdapter = new GlobalLexifinaAdapter({
    mode: "live",
    transportKind: "manifest",
    manifestUrl: GLOBAL_LEXIFINA_DEFAULT_MANIFEST_URL,
    clock: () => nowMs,
    fetchImpl: async () => {
      manifestNetworkCalls++;
      return new Response(
        JSON.stringify({
          corpora: [
            {
              id: "se-law",
              jurisdiction_id: "se-national",
              title: "Swedish Code of Statutes",
              official_url: "https://www.riksdagen.se/",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  // 60 requests within the same minute succeed
  for (let i = 0; i < 60; i++) {
    const r = await rateLimitAdapter.fetchManifest();
    assert.equal(r.entries.length, 1);
  }
  assert.equal(manifestNetworkCalls, 60);
  assert.equal(rateLimitAdapter.getRateLimitState().requestsInLastMinute, 60);
  assert.equal(rateLimitAdapter.getRateLimitState().maxPerMinute, 60);
  assert.equal(rateLimitAdapter.getRateLimitState().maxPerDay, 10_000);

  // 61st request within the same 60s window MUST return honest rate_limited without hitting fetch
  const blocked61 = await rateLimitAdapter.fetchManifest();
  assert.equal(blocked61.entries.length, 0);
  assert.ok(blocked61.warnings.some((w) => w.includes("rate_limited") && w.includes("60/60")));
  assert.equal(manifestNetworkCalls, 60);

  // Advancing injectable clock by 60,001 ms opens a fresh minute window cleanly
  nowMs += 60_001;
  const afterWindow = await rateLimitAdapter.fetchManifest();
  assert.equal(afterWindow.entries.length, 1);
  assert.equal(manifestNetworkCalls, 61);

  // Verify daily cap enforcement (using configurable lower bound <= 10,000)
  let dailyClock = Date.parse("2026-12-20T12:00:00Z");
  const dailyCapped = new GlobalLexifinaAdapter({
    mode: "live",
    transportKind: "manifest",
    clock: () => dailyClock,
    maxPerMinute: 10,
    maxPerDay: 3,
    fetchImpl: async () =>
      new Response(JSON.stringify({ corpora: [{ id: "ie-law", title: "Irish Statute Book" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  for (let i = 0; i < 3; i++) {
    const ok = await dailyCapped.fetchManifest();
    assert.equal(ok.entries.length, 1);
    dailyClock += 61_000;
  }
  const dayBlocked = await dailyCapped.fetchManifest();
  assert.equal(dayBlocked.entries.length, 0);
  assert.ok(dayBlocked.warnings.some((w) => w.includes("rate_limited") && w.includes("3/3")));
});
