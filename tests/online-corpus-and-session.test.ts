import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  type AcquisitionSnapshot,
  ContentAddressedTextObjectSchema,
  type CorpusManifest,
  type CorpusManifestPayload,
  type Fragment,
  type JurisdictionNode,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type LightweightIndexPayload,
  MCP_TOOL_SCHEMAS,
  type OfflinePackPayload,
  RenditionKindSchema,
  SourceAuthoritySchema,
  type SourceRecord,
  TextAuthoritySchema,
  WikiPageSchema,
} from "../src/contracts/index.js";
import {
  BoundedLruTextCache,
  CorpusDowngradeError,
  CorpusEpochConflictError,
  CorpusIntegrityError,
  CorpusOfflineError,
  CorpusOriginError,
  CorpusSchemaIncompatibleError,
  LegalDatabase,
  NORMALIZATION_VERSION,
  OnlineCorpusClient,
  type RetainedEvidenceRecord,
  SessionEvidenceOverlay,
  SqliteDualFtsSearchAdapter,
  buildContentAddressedObjectPath,
  computeManifestSha256,
  deterministicId,
  normalizeLegalText,
  sha256Hex,
  signCorpusManifest,
} from "../src/storage/index.js";

// ---------------------------------------------------------------------------
// Shared Synthetic Fixture Helpers
// ---------------------------------------------------------------------------

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleJurisdictions(): JurisdictionNode[] {
  return [
    {
      jurisdiction_id: "cn-mainland",
      canonical_name: "China (Mainland)",
      scope_kind: "national",
      parent_jurisdiction_id: null,
      territorial_reach: "People's Republic of China (Mainland)",
      historical_names: [],
      aliases: ["CN"],
      iso_code_optional: "CN",
    },
    {
      jurisdiction_id: "de-federal",
      canonical_name: "Germany (Federal)",
      scope_kind: "national",
      parent_jurisdiction_id: null,
      territorial_reach: "Federal Republic of Germany",
      historical_names: [],
      aliases: ["DE"],
      iso_code_optional: "DE",
    },
    {
      jurisdiction_id: "us-federal",
      canonical_name: "United States (Federal)",
      scope_kind: "national",
      parent_jurisdiction_id: null,
      territorial_reach: "United States of America",
      historical_names: [],
      aliases: ["US"],
      iso_code_optional: "US",
    },
  ];
}

function makeSampleSource(
  sourceId: string,
  jurisdictionId: string,
  name: string,
): SourceRecord {
  return {
    source_id: sourceId,
    name,
    region: jurisdictionId === "cn-mainland" ? "Asia" : "Global",
    jurisdiction_id: jurisdictionId,
    jurisdiction_label: jurisdictionId,
    jurisdiction_scope: "national",
    publisher_kind: "official_government",
    publisher_name: name,
    corpus_focus: "Legislation",
    source_url: "https://example.org/law",
    documentation_url: "https://example.org/docs",
    priority: "P0",
    seed_source: true,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_open",
    probe_date: "2026-12-20",
    probe_evidence_ref: null,
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "yes",
      metadata: "yes",
      full_text: "yes",
      anchors: "provision",
      languages: ["zh-Hans", "de", "en"],
      translation_semantics: "original",
      history_mode: "in_force_timeline",
      date_semantics: "effective_from",
      legislative_status: "official",
      citations: "structured",
      freshness_updates: "periodic",
      authentication: "none",
      rights: {
        license_evidence_url: "https://example.org/license",
        text_rights: "public_domain",
        database_rights: "open",
        editorial_rights: "none",
        robots_txt_policy: "permitted",
      },
      observed_coverage_dates: { from: "2000-01-01", to: null, note: "synthetic test" },
      tested_doc_types: ["statute"],
      caveats: [],
    },
  };
}

interface SyntheticProvisionInput {
  fragmentId: string;
  workId: string;
  versionId: string;
  renditionId: string;
  sourceId: string;
  jurisdictionId: string;
  language: string;
  title: string;
  anchor: string;
  sequenceIndex: number;
  text: string;
  snapshotId: string;
  snapshotHash: string;
  contextualPrefix?: string;
  conceptTags?: string[];
}

function writeCorpusRelease(params: {
  repoDir: string;
  epoch: number;
  release: string;
  originId: string;
  provisions: SyntheticProvisionInput[];
  packAssignments: Array<{
    packId: string;
    jurisdictionId: string;
    sourceIds: string[];
    fragmentIds: string[];
    staleAfterDays?: number;
  }>;
  privateKeyPem?: string;
  keyId?: string;
  manifestSchemaVersion?: string;
  minMcpVersion?: string;
}): {
  manifest: CorpusManifest;
  indexPayload: LightweightIndexPayload;
  packs: Map<string, OfflinePackPayload>;
} {
  const {
    repoDir,
    epoch,
    release,
    originId,
    provisions,
    packAssignments,
    privateKeyPem,
    keyId,
    manifestSchemaVersion = "1.0.0",
    minMcpVersion = "0.1.0",
  } = params;

  fs.mkdirSync(path.join(repoDir, "index"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "packs"), { recursive: true });

  const jurisdictions = makeSampleJurisdictions();
  const sources = [
    makeSampleSource("TEST_CN", "cn-mainland", "Test CN Official"),
    makeSampleSource("TEST_DE", "de-federal", "Test DE Official"),
    makeSampleSource("TEST_US", "us-federal", "Test US Official"),
  ];

  const snapshotsMap = new Map<string, AcquisitionSnapshot>();
  const worksMap = new Map<string, LegalWork>();
  const versionsMap = new Map<string, LegalVersion>();
  const renditionsMap = new Map<string, LanguageRendition>();
  const objectMap = new Map<
    string,
    { content_sha256: string; byte_length: number; original_text: string }
  >();
  let totalFullTextBytes = 0;

  const lightweightFragments: LightweightIndexPayload["fragments"] = [];

  for (const p of provisions) {
    if (!snapshotsMap.has(p.snapshotId)) {
      snapshotsMap.set(p.snapshotId, {
        snapshot_id: p.snapshotId,
        source_id: p.sourceId,
        source_url: `https://example.org/raw/${p.snapshotId}`,
        final_url: `https://example.org/raw/${p.snapshotId}`,
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "application/json",
        byte_length: Buffer.byteLength(p.text, "utf8"),
        sha256: p.snapshotHash,
        storage_ref: `raw/${p.snapshotId}.json`,
        fixture_backed: false,
        rights_note: "Open test corpus",
        license_url: "https://example.org/license",
      });
    }
    if (!worksMap.has(p.workId)) {
      worksMap.set(p.workId, {
        work_id: p.workId,
        jurisdiction_id: p.jurisdictionId,
        issuing_body: "Test Legislature",
        document_kind: "statute",
        authority_level: "primary_legislation",
        authority_evidence: "Test statutory work",
        publisher_identifiers: { code: p.workId },
        canonical_title: p.title,
        original_language: p.language,
        workspace_scope: "public",
        source_id: p.sourceId,
        official_url: `https://example.org/work/${p.workId}`,
      });
    }
    if (!versionsMap.has(p.versionId)) {
      versionsMap.set(p.versionId, {
        version_id: p.versionId,
        work_id: p.workId,
        version_label: `v${epoch}`,
        publisher_version_id: `rev-${epoch}`,
        enacted_date: "2020-05-28",
        published_date: "2020-05-28",
        effective_from: "2021-01-01",
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: p.sourceId,
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: {
          from: "2021-01-01",
          to: null,
          complete: true,
          note: "test timeline",
        },
      });
    }
    if (!renditionsMap.has(p.renditionId)) {
      renditionsMap.set(p.renditionId, {
        rendition_id: p.renditionId,
        version_id: p.versionId,
        language: p.language,
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: `https://example.org/ren/${p.renditionId}`,
        content_type: "text/plain",
      });
    }

    const textBytes = Buffer.from(p.text, "utf8");
    const contentSha = sha256Hex(textBytes);
    totalFullTextBytes += textBytes.length;

    const objPath = buildContentAddressedObjectPath(contentSha);
    const objFullPath = path.join(repoDir, objPath);
    fs.mkdirSync(path.dirname(objFullPath), { recursive: true });
    const pureObj = {
      content_sha256: contentSha,
      byte_length: textBytes.length,
      original_text: p.text,
    };
    objectMap.set(contentSha, pureObj);
    // Keep existing immutable objects untouched if already present on disk
    if (!fs.existsSync(objFullPath)) {
      fs.writeFileSync(objFullPath, JSON.stringify(pureObj), "utf8");
    }

    lightweightFragments.push({
      fragment_id: p.fragmentId,
      rendition_id: p.renditionId,
      version_id: p.versionId,
      work_id: p.workId,
      anchor: p.anchor,
      parent_headings: [],
      sequence_index: p.sequenceIndex,
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "synthetic_v2_builder",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: `https://example.org/frag/${p.fragmentId}`,
      snapshot_hash: p.snapshotHash,
      text_authority: "authoritative_text",
      remote_content_path: objPath,
      remote_content_sha256: contentSha,
      content_byte_length: textBytes.length,
      snippet_preview: p.text.slice(0, 180),
      contextual_prefix: p.contextualPrefix ?? "",
      concept_tags: p.conceptTags ?? [],
      fts_index_text: normalizeLegalText(p.text),
    });
  }

  const indexPayload: LightweightIndexPayload = {
    manifest_schema_version: manifestSchemaVersion,
    corpus_release: release,
    corpus_epoch: epoch,
    generated_utc: "2026-12-20T00:00:00Z",
    jurisdictions,
    sources,
    acquisition_snapshots: [...snapshotsMap.values()],
    legal_works: [...worksMap.values()],
    legal_versions: [...versionsMap.values()],
    language_renditions: [...renditionsMap.values()],
    fragments: lightweightFragments,
    citation_relations: [],
    treaty_records: [],
    scholarship_access_info: [],
    legal_aliases: [],
  };

  const indexRelPath = `index/lightweight-index-e${epoch}.json`;
  const indexBytes = Buffer.from(JSON.stringify(indexPayload), "utf8");
  fs.writeFileSync(path.join(repoDir, indexRelPath), indexBytes);

  const fragById = new Map(lightweightFragments.map((f) => [f.fragment_id, f]));
  const packRefs: CorpusManifestPayload["packs"] = [];
  const packsOut = new Map<string, OfflinePackPayload>();

  for (const assign of packAssignments) {
    const packFrags: OfflinePackPayload["fragments"] = [];
    const packObjects: OfflinePackPayload["objects"] = {};
    const workDigestsInput = new Map<string, string[]>();

    for (const fid of assign.fragmentIds) {
      const lf = fragById.get(fid);
      assert.ok(lf, `Missing fragment ${fid} for pack ${assign.packId}`);
      const obj = objectMap.get(lf.remote_content_sha256);
      assert.ok(obj);
      packFrags.push({
        fragment_id: lf.fragment_id,
        work_id: lf.work_id,
        version_id: lf.version_id,
        rendition_id: lf.rendition_id,
        snapshot_hash: lf.snapshot_hash,
        content_sha256: lf.remote_content_sha256,
      });
      packObjects[lf.remote_content_sha256] = obj;
      const arr = workDigestsInput.get(lf.work_id) ?? [];
      arr.push(`${lf.fragment_id}:${lf.remote_content_sha256}`);
      workDigestsInput.set(lf.work_id, arr);
    }

    const workVersionDigests: Record<string, string> = {};
    for (const [wid, parts] of workDigestsInput) {
      workVersionDigests[wid] = sha256Hex(parts.sort().join("|"));
    }

    const packPayload: OfflinePackPayload = {
      pack_id: assign.packId,
      jurisdiction_id: assign.jurisdictionId,
      source_ids: assign.sourceIds,
      corpus_release: release,
      corpus_epoch: epoch,
      work_version_digests: workVersionDigests,
      fragments: packFrags,
      objects: packObjects,
    };

    const packRelPath = `packs/${assign.packId}-e${epoch}.pack.json`;
    const packBytes = Buffer.from(JSON.stringify(packPayload), "utf8");
    fs.writeFileSync(path.join(repoDir, packRelPath), packBytes);

    packsOut.set(assign.packId, packPayload);
    packRefs.push({
      pack_id: assign.packId,
      jurisdiction_id: assign.jurisdictionId,
      source_ids: assign.sourceIds,
      path: packRelPath,
      sha256: sha256Hex(packBytes),
      byte_length: packBytes.length,
      works_count: workDigestsInput.size,
      fragments_count: packFrags.length,
      work_version_digests: workVersionDigests,
      stale_after_days: assign.staleAfterDays ?? 30,
    });
  }

  const manifestPayload: CorpusManifestPayload = {
    manifest_schema_version: manifestSchemaVersion,
    min_mcp_version: minMcpVersion,
    corpus_release: release,
    corpus_epoch: epoch,
    generated_utc: "2026-12-20T00:00:00Z",
    origin_id: originId,
    ...(keyId ? { key_id: keyId } : {}),
    index: {
      path: indexRelPath,
      sha256: sha256Hex(indexBytes),
      byte_length: indexBytes.length,
    },
    packs: packRefs,
    stats: {
      jurisdictions: jurisdictions.length,
      sources: sources.length,
      works: worksMap.size,
      versions: versionsMap.size,
      renditions: renditionsMap.size,
      fragments: lightweightFragments.length,
      total_full_text_bytes: totalFullTextBytes,
      lightweight_index_bytes: indexBytes.length,
      objects_count: objectMap.size,
    },
  };

  let manifest: CorpusManifest;
  if (privateKeyPem) {
    const { manifest_sha256, signature } = signCorpusManifest(
      manifestPayload,
      privateKeyPem,
    );
    manifest = { ...manifestPayload, manifest_sha256, signature };
  } else {
    manifest = {
      ...manifestPayload,
      manifest_sha256: computeManifestSha256(manifestPayload),
    };
  }

  fs.writeFileSync(
    path.join(repoDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );

  return { manifest, indexPayload, packs: packsOut };
}

// ---------------------------------------------------------------------------
// 1. Contentless FTS5 + fts_docmap: >60% DB Size Cut, 100% Exact/Rare Recall,
//    and Zero DocID Corruption Across DELETE + VACUUM
// ---------------------------------------------------------------------------

test("1. Contentless FTS5 + fts_docmap cuts SQLite size >60% on 1,200 provisions, preserves 100% recall, and survives DELETE + VACUUM", () => {
  const tmpDir = makeTempDir("law-mcp-fts-size-");
  const baselineDbPath = path.join(tmpDir, "baseline-ordinary-fts.db");
  const lightDbPath = path.join(tmpDir, "v2-contentless-lightweight.db");

  const TOTAL_PROVISIONS = 1200;
  const jurisdictions = makeSampleJurisdictions();
  const sources = [
    makeSampleSource("TEST_CN", "cn-mainland", "Test CN Official"),
    makeSampleSource("TEST_DE", "de-federal", "Test DE Official"),
    makeSampleSource("TEST_US", "us-federal", "Test US Official"),
  ];

  // Build 1,200 realistic multi-paragraph provisions (400 CJK + 400 English + 400 German)
  // with long statutory text (~1.8 KB each) AND unique rare tail terms embedded near the END
  // to prove 100% full-vocabulary recall (impossible with lossy 48-word truncation).
  const corpus: Array<{
    fragId: string;
    workId: string;
    versionId: string;
    renditionId: string;
    jurisdictionId: string;
    sourceId: string;
    language: string;
    title: string;
    anchor: string;
    text: string;
    rareQuery: string;
  }> = [];

  const cnPad =
    "当事人应当按照约定全面履行自己的义务。当事人应当遵循诚信原则，根据合同的性质、目的和交易习惯履行通知、协助、保密等义务。出租人应当按照约定将租赁物交付承租人，并在租赁期限内保持租赁物符合约定的用途。承租人应当按照约定的方法使用租赁物。对租赁物的使用方法没有约定或者约定不明确，依据本法第五百一十条的规定仍不能确定的，应当根据租赁物的性质使用。承租人按照约定的方法或者根据租赁物的性质使用租赁物，致使租赁物受到损耗的，不承担赔偿责任。".repeat(
      3,
    );
  const enPad =
    "A covered entity must provide an individual with a clear and plain-language notice of the uses and disclosures of protected health information that may be made by the covered entity, and of the individual's rights and the covered entity's legal duties with respect to protected health information, including procedural safeguards, retention periods, accountability records, administrative remedies, and statutory exemptions applicable across regulated data processing activities. ".repeat(
      4,
    );
  const dePad =
    "Der Vermieter kann die Zustimmung zu einer Erhöhung der Miete bis zur ortsüblichen Vergleichsmiete verlangen, wenn die Miete in dem Zeitpunkt, zu dem die Erhöhung eintreten soll, seit fünfzehn Monaten unverändert ist. Das Mieterhöhungsverlangen kann frühestens ein Jahr nach der letzten Mieterhöhung geltend gemacht werden. Die Grundsätze der Verhältnismäßigkeit, der Schriftform und der gesetzlichen Überlegungsfrist bleiben unberührt. ".repeat(
      4,
    );

  for (let i = 0; i < TOTAL_PROVISIONS; i++) {
    const bucket = i % 3;
    const idx = i + 1;
    if (bucket === 0) {
      const rareCn = `稀缺条款甲${idx}号提存抗辩`;
      corpus.push({
        fragId: `frag_cn_${idx}`,
        workId: "work_cn_code",
        versionId: "ver_cn_v1",
        renditionId: "ren_cn_zh",
        jurisdictionId: "cn-mainland",
        sourceId: "TEST_CN",
        language: "zh-Hans",
        title: "中华人民共和国民法典合成基准",
        anchor: `第${idx}条`,
        text: `第${idx}条 ${cnPad} 本条末尾特别规定：${rareCn}，且未经双方协商一致不得单方面变更。`,
        rareQuery: rareCn,
      });
    } else if (bucket === 1) {
      const rareEn = `quorumexemption${idx}x`;
      corpus.push({
        fragId: `frag_us_${idx}`,
        workId: "work_us_cfr",
        versionId: "ver_us_v1",
        renditionId: "ren_us_en",
        jurisdictionId: "us-federal",
        sourceId: "TEST_US",
        language: "en",
        title: "Code of Federal Regulations Synthetic Privacy Benchmark",
        anchor: `45 CFR 164.${idx}`,
        text: `Section 164.${idx} ${enPad} Tail statutory exception identifier: ${rareEn} under 45 CFR 164.520.`,
        rareQuery: rareEn,
      });
    } else {
      const rareDe = `Sonderkündigungsschutz${idx}BGB`;
      corpus.push({
        fragId: `frag_de_${idx}`,
        workId: "work_de_bgb",
        versionId: "ver_de_v1",
        renditionId: "ren_de_de",
        jurisdictionId: "de-federal",
        sourceId: "TEST_DE",
        language: "de",
        title: "Bürgerliches Gesetzbuch Synthetischer Maßstab",
        anchor: `§ ${idx}`,
        text: `§ ${idx} ${dePad} Besondere Schutzvorschrift: Menschenwürde, Kündigungsschutz, Mieterhöhung und ${rareDe}.`,
        rareQuery: rareDe,
      });
    }
  }

  // --- A. Build 001 Ordinary FTS5 Full-Text Baseline DB ---
  const baselineDb = new LegalDatabase(baselineDbPath);
  const v1Sql = fs.readFileSync(
    path.join(process.cwd(), "src/storage/migrations/001_initial_schema.sql"),
    "utf8",
  );
  try {
    baselineDb.db.exec(v1Sql);
    baselineDb.transaction(() => {
      for (const j of jurisdictions) baselineDb.upsertJurisdiction(j);
      for (const s of sources) baselineDb.upsertSource(s);
      for (const [wid, jid, sid, lang, title] of [
        ["work_cn_code", "cn-mainland", "TEST_CN", "zh-Hans", "中华人民共和国民法典合成基准"],
        ["work_us_cfr", "us-federal", "TEST_US", "en", "Code of Federal Regulations Synthetic Privacy Benchmark"],
        ["work_de_bgb", "de-federal", "TEST_DE", "de", "Bürgerliches Gesetzbuch Synthetischer Maßstab"],
      ] as const) {
        baselineDb.upsertWork({
          work_id: wid,
          jurisdiction_id: jid,
          issuing_body: "Test",
          document_kind: "statute",
          authority_level: "primary_legislation",
          authority_evidence: "synthetic",
          publisher_identifiers: {},
          canonical_title: title,
          original_language: lang,
          workspace_scope: "public",
          source_id: sid,
          official_url: null,
        });
        const vid = wid === "work_cn_code" ? "ver_cn_v1" : wid === "work_us_cfr" ? "ver_us_v1" : "ver_de_v1";
        const rid = wid === "work_cn_code" ? "ren_cn_zh" : wid === "work_us_cfr" ? "ren_us_en" : "ren_de_de";
        baselineDb.upsertVersion({
          version_id: vid,
          work_id: wid,
          version_label: "v1",
          publisher_version_id: null,
          enacted_date: null,
          published_date: "2021-01-01",
          effective_from: "2021-01-01",
          effective_to: null,
          decision_date: null,
          observed_at: "2026-12-20T00:00:00Z",
          temporal_granularity: "day",
          temporal_uncertainty: null,
          status: "in_force",
          status_source: sid,
          history_mode: "in_force_timeline",
          is_latest_in_history: true,
          supported_history_range: { from: "2021-01-01", to: null, complete: true, note: "test" },
        });
        baselineDb.upsertRendition({
          rendition_id: rid,
          version_id: vid,
          language: lang,
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: null,
          content_type: "text/plain",
        });
      }

      const insFrag = baselineDb.db.prepare(
        `INSERT INTO fragments (
          fragment_id, rendition_id, version_id, work_id, anchor,
          parent_headings_json, sequence_index, original_text, normalized_text,
          normalization_version, extraction_method, is_ocr, uncertainty_spans_json,
          official_url, snapshot_hash, text_authority
        ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 'synthetic', 0, '[]', NULL, ?, 'authoritative_text')`,
      );
      const insCjk = baselineDb.db.prepare(
        `INSERT INTO fts_cjk_bigram (fragment_id, work_id, version_id, workspace_scope, title_bigrams, anchor_bigrams, body_bigrams)
         VALUES (?, ?, ?, 'public', ?, ?, ?)`,
      );
      const insLat = baselineDb.db.prepare(
        `INSERT INTO fts_latin_porter (fragment_id, work_id, version_id, workspace_scope, title_text, anchor_text, body_text)
         VALUES (?, ?, ?, 'public', ?, ?, ?)`,
      );

      for (let i = 0; i < corpus.length; i++) {
        const item = corpus[i]!;
        const norm = normalizeLegalText(item.text);
        const hash = sha256Hex(item.text);
        insFrag.run(
          item.fragId,
          item.renditionId,
          item.versionId,
          item.workId,
          item.anchor,
          i + 1,
          item.text,
          norm,
          NORMALIZATION_VERSION,
          hash,
        );
        insCjk.run(item.fragId, item.workId, item.versionId, item.title, item.anchor, norm);
        insLat.run(item.fragId, item.workId, item.versionId, item.title, item.anchor, norm);
      }
    });
    baselineDb.vacuum();
  } finally {
    baselineDb.close();
  }

  // --- B. Build v2 Contentless FTS5 + fts_docmap Lightweight DB ---
  const lightDb = new LegalDatabase(lightDbPath);
  try {
    lightDb.migrate();
    const search = new SqliteDualFtsSearchAdapter(lightDb);

    lightDb.transaction(() => {
      for (const j of jurisdictions) lightDb.upsertJurisdiction(j);
      for (const s of sources) lightDb.upsertSource(s);
      for (const [wid, jid, sid, lang, title] of [
        ["work_cn_code", "cn-mainland", "TEST_CN", "zh-Hans", "中华人民共和国民法典合成基准"],
        ["work_us_cfr", "us-federal", "TEST_US", "en", "Code of Federal Regulations Synthetic Privacy Benchmark"],
        ["work_de_bgb", "de-federal", "TEST_DE", "de", "Bürgerliches Gesetzbuch Synthetischer Maßstab"],
      ] as const) {
        lightDb.upsertWork({
          work_id: wid,
          jurisdiction_id: jid,
          issuing_body: "Test",
          document_kind: "statute",
          authority_level: "primary_legislation",
          authority_evidence: "synthetic",
          publisher_identifiers: {},
          canonical_title: title,
          original_language: lang,
          workspace_scope: "public",
          source_id: sid,
          official_url: null,
        });
        const vid = wid === "work_cn_code" ? "ver_cn_v1" : wid === "work_us_cfr" ? "ver_us_v1" : "ver_de_v1";
        const rid = wid === "work_cn_code" ? "ren_cn_zh" : wid === "work_us_cfr" ? "ren_us_en" : "ren_de_de";
        lightDb.upsertVersion({
          version_id: vid,
          work_id: wid,
          version_label: "v1",
          publisher_version_id: null,
          enacted_date: null,
          published_date: "2021-01-01",
          effective_from: "2021-01-01",
          effective_to: null,
          decision_date: null,
          observed_at: "2026-12-20T00:00:00Z",
          temporal_granularity: "day",
          temporal_uncertainty: null,
          status: "in_force",
          status_source: sid,
          history_mode: "in_force_timeline",
          is_latest_in_history: true,
          supported_history_range: { from: "2021-01-01", to: null, complete: true, note: "test" },
        });
        lightDb.upsertRendition({
          rendition_id: rid,
          version_id: vid,
          language: lang,
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: null,
          content_type: "text/plain",
        });
      }

      for (let i = 0; i < corpus.length; i++) {
        const item = corpus[i]!;
        const contentSha = sha256Hex(Buffer.from(item.text, "utf8"));
        lightDb.upsertFragment(
          {
            fragment_id: item.fragId,
            rendition_id: item.renditionId,
            version_id: item.versionId,
            work_id: item.workId,
            anchor: item.anchor,
            parent_headings: [],
            sequence_index: i + 1,
            original_text: "",
            normalized_text: "",
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "synthetic_lightweight",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: null,
            snapshot_hash: contentSha,
            text_authority: "authoritative_text",
          },
          {
            text_stored_locally: false,
            remote_content_path: buildContentAddressedObjectPath(contentSha),
            remote_content_sha256: contentSha,
            content_byte_length: Buffer.byteLength(item.text, "utf8"),
            snippet_preview: item.text.slice(0, 180),
            contextual_prefix: item.title,
            concept_tags: [item.jurisdictionId],
          },
        );
        search.indexFragmentWithText(item.fragId, normalizeLegalText(item.text));
      }
    });

    lightDb.vacuum();

    const baselineSize = fs.statSync(baselineDbPath).size;
    const lightSize = fs.statSync(lightDbPath).size;
    const reductionPct = ((baselineSize - lightSize) / baselineSize) * 100;

    // Report exact measured numbers to test log
    console.log(
      `[DB Size Benchmark] 1,200 provisions: baseline=${baselineSize} bytes, contentless_v2=${lightSize} bytes, reduction=${reductionPct.toFixed(2)}%`,
    );
    assert.ok(
      reductionPct > 60,
      `Expected >60% DB size reduction, got ${reductionPct.toFixed(2)}% (${lightSize} vs ${baselineSize})`,
    );

    // Verify 100% rare-tail-term recall across CJK, English, and German exact terms
    const probeIndices = [0, 1, 2, 149, 150, 151, 597, 598, 599, 1197, 1198, 1199];
    for (const idx of probeIndices) {
      const target = corpus[idx]!;
      const res = search.search({
        query: target.rareQuery,
        workspace_scope: "public",
        limit: 5,
      });
      assert.equal(
        res.items.length,
        1,
        `Expected exact hit for rare tail term "${target.rareQuery}" (${target.fragId})`,
      );
      assert.equal(res.items[0]?.fragment_id, target.fragId);
      assert.ok(
        res.items[0]!.snippet.length > 0 && res.items[0]!.snippet.length <= 200,
        "Lightweight hit must return bounded snippet_preview",
      );
    }

    // Verify German exact track & dotted decimal section identifiers
    const deExact = search.search({
      query: "Kündigungsschutz Mieterhöhung",
      jurisdictions: ["de-federal"],
      workspace_scope: "public",
      limit: 5,
    });
    assert.equal(deExact.items.length, 5);
    assert.ok(deExact.items.every((h) => h.jurisdiction_id === "de-federal"));

    const decimalSearch = search.search({
      query: "164.520",
      jurisdictions: ["us-federal"],
      workspace_scope: "public",
      limit: 5,
    });
    assert.equal(decimalSearch.items.length, 5);

    // Verify DELETE (400 fragments) + VACUUM causes ZERO docid corruption across all 3 FTS tables
    const deletedIds = new Set<string>();
    lightDb.transaction(() => {
      const delStmt = lightDb.db.prepare("DELETE FROM fragments WHERE fragment_id = ?");
      for (let i = 0; i < 400; i++) {
        const fid = corpus[i]!.fragId;
        deletedIds.add(fid);
        delStmt.run(fid);
      }
    });
    lightDb.vacuum();

    const postCounts = lightDb.getTableCounts();
    assert.equal(postCounts.fragments, TOTAL_PROVISIONS - 400);
    assert.equal(postCounts.fts_cjk_bigram, TOTAL_PROVISIONS - 400);
    assert.equal(postCounts.fts_latin_porter, TOTAL_PROVISIONS - 400);
    assert.equal(postCounts.fts_latin_exact, TOTAL_PROVISIONS - 400);

    // Deleted fragments must NOT be returned
    for (const idx of [0, 1, 2, 199, 399]) {
      const target = corpus[idx]!;
      const res = search.search({ query: target.rareQuery, workspace_scope: "public", limit: 5 });
      assert.equal(
        res.items.length,
        0,
        `Deleted fragment ${target.fragId} must not appear after DELETE + VACUUM`,
      );
    }

    // Surviving fragments must map to exact original fragment_id with ZERO docid drift
    for (const idx of [400, 401, 402, 777, 1197, 1198, 1199]) {
      const target = corpus[idx]!;
      const res = search.search({ query: target.rareQuery, workspace_scope: "public", limit: 5 });
      assert.equal(res.items.length, 1);
      assert.equal(
        res.items[0]?.fragment_id,
        target.fragId,
        `DocID mapping drifted after DELETE + VACUUM for ${target.fragId}`,
      );
    }
  } finally {
    lightDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Orthogonal Authority Contracts, Additive Optional MCP Fields & Composite Wiki PK
// ---------------------------------------------------------------------------

test("2. Contracts enforce orthogonal authority, pure-text object strictness, additive MCP fields, and composite Wiki PK isolation", () => {
  // RenditionKindSchema unchanged (must NOT include secondary_transcription)
  assert.throws(() => RenditionKindSchema.parse("secondary_transcription"));
  assert.equal(RenditionKindSchema.parse("original_authoritative"), "original_authoritative");

  // TextAuthoritySchema extended with secondary_transcription
  assert.equal(TextAuthoritySchema.parse("secondary_transcription"), "secondary_transcription");

  // SourceAuthoritySchema orthogonal enum
  assert.equal(SourceAuthoritySchema.parse("official_publisher"), "official_publisher");
  assert.equal(SourceAuthoritySchema.parse("official_compilation"), "official_compilation");
  assert.equal(SourceAuthoritySchema.parse("secondary_third_party"), "secondary_third_party");

  // Pure-text content-addressed object MUST reject embedded fragment_id / version_id
  const validSha = sha256Hex("Article 1 text");
  const validObj = ContentAddressedTextObjectSchema.parse({
    content_sha256: validSha,
    byte_length: Buffer.byteLength("Article 1 text", "utf8"),
    original_text: "Article 1 text",
  });
  assert.equal(validObj.original_text, "Article 1 text");
  assert.throws(() =>
    ContentAddressedTextObjectSchema.parse({
      content_sha256: validSha,
      byte_length: 14,
      original_text: "Article 1 text",
      fragment_id: "frag_1",
    }),
  );
  assert.throws(() =>
    ContentAddressedTextObjectSchema.parse({
      content_sha256: validSha,
      byte_length: 14,
      original_text: "Article 1 text",
      version_id: "ver_1",
    }),
  );

  // Additive optional MCP fields (100% backward compatible)
  const parsedSearchIn = MCP_TOOL_SCHEMAS.legal_search.input.parse({ query: "privacy" });
  assert.equal(parsedSearchIn.expand_context, false);
  const parsedFetchIn = MCP_TOOL_SCHEMAS.legal_fetch.input.parse({
    work_id: "w1",
    evidence_ref: "a".repeat(48),
  });
  assert.equal(parsedFetchIn.expand_context, false);
  assert.equal(parsedFetchIn.evidence_ref, "a".repeat(48));

  MCP_TOOL_SCHEMAS.legal_resolve_citation.input.parse({
    citation_text: "Art. 17 GDPR",
    evidence_ref: "b".repeat(48),
  });
  MCP_TOOL_SCHEMAS.legal_verify_citations.input.parse({
    evidence_ref: "c".repeat(48),
    items: [
      {
        item_id: "i1",
        citation_text: "Art. 17 GDPR",
        evidence_ref: "d".repeat(48),
      },
    ],
  });
  MCP_TOOL_SCHEMAS.legal_history.input.parse({ work_id: "w1", evidence_ref: "e".repeat(48) });
  MCP_TOOL_SCHEMAS.legal_compare_versions.input.parse({
    work_id: "w1",
    base_version_id: "v1",
    target_version_id: "v2",
    evidence_ref: "f".repeat(48),
  });
  MCP_TOOL_SCHEMAS.legal_build_evidence_pack.input.parse({
    query_or_topic: "rent increase",
    evidence_ref: "1".repeat(48),
  });

  // Composite Wiki PK (workspace_scope, slug) prevents cross-workspace collisions
  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const basePage = {
      slug: "rent-increase-memo",
      title: "Public Rent Memo",
      page_kind: "topic_memo" as const,
      jurisdictions: ["cn-mainland"],
      topic_tags: ["housing"],
      watched_jurisdictions: ["cn-mainland"],
      watched_topics: ["housing"],
      valid_as_of_date: "2026-12-20",
      markdown_body: "# Public analysis",
      text_authority: "generated_explanation" as const,
      status: "fresh" as const,
      staleness_reason: null,
      verified_epoch: 1,
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
      verified_at: "2026-12-20T00:00:00Z",
      citations: [
        {
          workspace_scope: "public" as const,
          page_slug: "rent-increase-memo",
          claim_id: "claim-1",
          claim_type: "statutory_quote" as const,
          work_id: "work_1",
          version_id: "ver_1",
          fragment_id: "frag_1",
          anchored_snapshot_hash: sha256Hex("snap-1"),
          anchored_content_sha256: sha256Hex("text-1"),
          anchored_version_status: "in_force" as const,
          note: null,
        },
      ],
    };

    db.upsertWikiPage(WikiPageSchema.parse({ ...basePage, workspace_scope: "public" }));
    db.upsertWikiPage(
      WikiPageSchema.parse({
        ...basePage,
        workspace_scope: "private:matter-1",
        title: "Matter 1 Private Memo",
        page_kind: "matter_memo",
        markdown_body: "# Confidential Matter 1",
      }),
    );
    db.upsertWikiPage(
      WikiPageSchema.parse({
        ...basePage,
        workspace_scope: "private:matter-2",
        title: "Matter 2 Private Memo",
        page_kind: "matter_memo",
        markdown_body: "# Confidential Matter 2",
      }),
    );

    assert.equal(db.getWikiPage("public", "rent-increase-memo")?.title, "Public Rent Memo");
    assert.equal(
      db.getWikiPage("private:matter-1", "rent-increase-memo")?.title,
      "Matter 1 Private Memo",
    );
    assert.equal(
      db.getWikiPage("private:matter-2", "rent-increase-memo")?.title,
      "Matter 2 Private Memo",
    );
    assert.equal(db.getWikiPage("private:matter-3", "rent-increase-memo"), null);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Online Fetch + SHA-256 Tamper Rejection + Optional/Required Ed25519 + LRU Eviction
// ---------------------------------------------------------------------------

test("3. OnlineCorpusClient verifies SHA-256 & optional/required Ed25519, rejects tampering/traversal, and enforces LRU eviction", async () => {
  const tmpDir = makeTempDir("law-mcp-online-trust-");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const text1 = "Article 543: Parties may modify a contract upon consensus through consultation.";
  const text2 = "Article 721: The lessee shall pay rent within the agreed time limit.";
  const text3 = "Article 734: Upon expiration of lease term, lessee shall return the leased property.";

  const provisions: SyntheticProvisionInput[] = [
    {
      fragmentId: "frag_543",
      workId: "work_civil",
      versionId: "ver_civil_1",
      renditionId: "ren_civil_en",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Civil Code Test",
      anchor: "Art. 543",
      sequenceIndex: 1,
      text: text1,
      snapshotId: "snap_civil",
      snapshotHash: sha256Hex("snap_civil"),
    },
    {
      fragmentId: "frag_721",
      workId: "work_civil",
      versionId: "ver_civil_1",
      renditionId: "ren_civil_en",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Civil Code Test",
      anchor: "Art. 721",
      sequenceIndex: 2,
      text: text2,
      snapshotId: "snap_civil",
      snapshotHash: sha256Hex("snap_civil"),
    },
    {
      fragmentId: "frag_734",
      workId: "work_civil",
      versionId: "ver_civil_1",
      renditionId: "ren_civil_en",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Civil Code Test",
      anchor: "Art. 734",
      sequenceIndex: 3,
      text: text3,
      snapshotId: "snap_civil",
      snapshotHash: sha256Hex("snap_civil"),
    },
  ];

  const { manifest } = writeCorpusRelease({
    repoDir: tmpDir,
    epoch: 1,
    release: "2026.12.20-r1",
    originId: "test-origin",
    provisions,
    packAssignments: [
      {
        packId: "pack-cn",
        jurisdictionId: "cn-mainland",
        sourceIds: ["TEST_CN"],
        fragmentIds: ["frag_543", "frag_721", "frag_734"],
      },
    ],
    privateKeyPem: privPem,
    keyId: "key-2026-01",
  });

  // Mock https:// fetchFn backed by tmpDir so we test BOTH https:// and file:// origins
  const mockHttpsFetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const rel = url.pathname.replace(/^\/corpus\//, "");
    const abs = path.join(tmpDir, rel);
    if (!fs.existsSync(abs)) {
      return new Response("Not Found", { status: 404 });
    }
    const buf = fs.readFileSync(abs);
    return new Response(buf, { status: 200 });
  };

  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);

    // 3a. ed25519_required succeeds with valid public key over https://
    const strictClient = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: "https://corpus.example.org/corpus/",
      trustMode: "ed25519_required",
      publicKeyPem: pubPem,
      fetchFn: mockHttpsFetch,
      lruMaxEntries: 2, // tiny LRU to test deterministic eviction
      lruMaxBytes: 1024,
    });

    const syncRes = await strictClient.syncLightweightIndex();
    assert.equal(syncRes.signature_verified, true);
    assert.equal(syncRes.fragments_synced, 3);
    assert.equal(syncRes.corpus_epoch, 1);

    // Path traversal & cross-origin rejection
    await assert.rejects(
      () => strictClient.fetchAssetBytes("../etc/passwd"),
      CorpusOriginError,
    );
    await assert.rejects(
      () => strictClient.fetchAssetBytes("%2e%2e/manifest.json"),
      CorpusOriginError,
    );
    await assert.rejects(
      () => strictClient.fetchAssetBytes("https://evil.example.org/obj.json"),
      CorpusOriginError,
    );

    // Hydrate frag_543 & frag_721 -> fill 2-entry LRU; hit frag_543 to make it MRU
    const h1 = await strictClient.hydrateFragmentText("frag_543");
    assert.equal(h1?.original_text, text1);
    assert.equal(h1?.source, "remote_object");

    const h2 = await strictClient.hydrateFragmentText("frag_721");
    assert.equal(h2?.original_text, text2);
    assert.equal(h2?.source, "remote_object");

    // Cache hit refreshes frag_543 to MRU (making frag_721 LRU victim)
    const h1Cached = await strictClient.hydrateFragmentText("frag_543");
    assert.equal(h1Cached?.source, "lru_cache");

    // Hydrating frag_734 evicts frag_721 (oldest), keeps frag_543
    const h3 = await strictClient.hydrateFragmentText("frag_734");
    assert.equal(h3?.source, "remote_object");
    const lruStats = strictClient.lruCache.getStats();
    assert.equal(lruStats.entries, 2);
    assert.equal(lruStats.hits, 1);
    assert.equal(lruStats.evictions, 1);

    // Verify frag_543 is STILL cached while frag_721 was evicted (must re-fetch)
    assert.equal((await strictClient.hydrateFragmentText("frag_543"))?.source, "lru_cache");
    assert.equal((await strictClient.hydrateFragmentText("frag_721"))?.source, "remote_object");

    // 3b. Standalone BoundedLruTextCache byte ceiling eviction
    const tinyByteCache = new BoundedLruTextCache({ maxEntries: 10, maxBytes: 15 });
    tinyByteCache.set("k1", "1234567890", sha256Hex("1234567890")); // 10 bytes
    tinyByteCache.set("k2", "abcdefghij", sha256Hex("abcdefghij")); // 10 bytes -> evicts k1
    assert.equal(tinyByteCache.get("k1"), undefined);
    assert.equal(tinyByteCache.get("k2")?.text, "abcdefghij");
    assert.equal(tinyByteCache.getStats().evictions, 1);

    // 3c. Remote content-addressed object tamper -> CorpusIntegrityError (never returned or cached!)
    const obj3Sha = sha256Hex(Buffer.from(text3, "utf8"));
    const obj3Path = path.join(tmpDir, buildContentAddressedObjectPath(obj3Sha));
    const originalObj3 = fs.readFileSync(obj3Path, "utf8");
    strictClient.lruCache.clear();
    fs.writeFileSync(
      obj3Path,
      JSON.stringify({
        content_sha256: obj3Sha,
        byte_length: Buffer.byteLength(text3, "utf8"),
        original_text: text3.replace("return", "RETAIN"), // 1-word silent tamper!
      }),
      "utf8",
    );
    await assert.rejects(
      () => strictClient.hydrateFragmentText("frag_734"),
      CorpusIntegrityError,
    );
    assert.equal(
      strictClient.lruCache.getStats().entries,
      0,
      "Tampered text must NEVER enter LRU cache",
    );
    assert.equal(
      db.getFragmentWithStorageMeta("frag_734")?.text_stored_locally,
      false,
      "Tampered text must NEVER persist to SQLite",
    );
    // Restore object
    fs.writeFileSync(obj3Path, originalObj3, "utf8");

    // 3d. ed25519_required rejects forged key / unsigned manifest; ed25519_optional works without key
    const { publicKey: wrongPub } = generateKeyPairSync("ed25519");
    const wrongPubPem = wrongPub.export({ type: "spki", format: "pem" }).toString();
    const wrongKeyClient = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: pathToFileURL(tmpDir).href,
      trustMode: "ed25519_required",
      publicKeyPem: wrongPubPem,
    });
    await assert.rejects(
      () => wrongKeyClient.fetchAndVerifyManifest(),
      CorpusIntegrityError,
    );

    // Strip signature from manifest -> ed25519_required rejects, ed25519_optional (no key) accepts via SHA-256
    const unsignedManifest: CorpusManifest = { ...manifest };
    delete unsignedManifest.signature;
    fs.writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify(unsignedManifest),
      "utf8",
    );

    const reqNoSigClient = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: pathToFileURL(tmpDir).href,
      trustMode: "ed25519_required",
      publicKeyPem: pubPem,
    });
    await assert.rejects(
      () => reqNoSigClient.fetchAndVerifyManifest(),
      CorpusIntegrityError,
    );

    const optNoKeyClient = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: pathToFileURL(tmpDir).href,
      trustMode: "ed25519_optional",
    });
    const verifiedUnsigned = await optNoKeyClient.fetchAndVerifyManifest();
    assert.equal(verifiedUnsigned.signatureVerified, false);
    assert.equal(verifiedUnsigned.manifest.corpus_epoch, 1);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. 4-Axis Version Governance: Rolling Update R1->R2 + H1 Immunity + Conflict +
//    Anti-Downgrade + allowDowngrade + Schema Major 2.0.0 + Atomic Wiki Invalidation
// ---------------------------------------------------------------------------

test("4. 4-axis governance handles R1->R2 rolling updates, H1 immunity, epoch conflicts, anti-downgrade, schema 2.0.0, and atomic Wiki invalidation", async () => {
  const tmpDir = makeTempDir("law-mcp-4axis-");
  const h1UnchangedText = "Article 1: Unchanged statutory baseline provision.";
  const h1AmendedText = "Article 2: Original 2021 rent regulation wording (H1).";
  const h2AmendedText = "Article 2: Amended 2026 rent regulation wording (H2).";

  const makeProvisions = (art2Text: string): SyntheticProvisionInput[] => [
    {
      fragmentId: "frag_unchanged",
      workId: "work_unchanged",
      versionId: "ver_unchanged_1",
      renditionId: "ren_unchanged_en",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Unchanged Statute",
      anchor: "Art. 1",
      sequenceIndex: 1,
      text: h1UnchangedText,
      snapshotId: "snap_u1",
      snapshotHash: sha256Hex("snap_u1"),
    },
    {
      fragmentId: "frag_amended",
      workId: "work_amended",
      versionId: "ver_amended_1",
      renditionId: "ren_amended_en",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Amended Rent Regulation",
      anchor: "Art. 2",
      sequenceIndex: 1,
      text: art2Text,
      snapshotId: "snap_a",
      snapshotHash: sha256Hex(art2Text),
    },
  ];

  // Publish R1 (epoch 1)
  const r1 = writeCorpusRelease({
    repoDir: tmpDir,
    epoch: 1,
    release: "2026.12.01-r1",
    originId: "origin-main",
    provisions: makeProvisions(h1AmendedText),
    packAssignments: [
      {
        packId: "pack-cn-main",
        jurisdictionId: "cn-mainland",
        sourceIds: ["TEST_CN"],
        fragmentIds: ["frag_unchanged", "frag_amended"],
      },
    ],
  });
  const r1ManifestBackup = fs.readFileSync(path.join(tmpDir, "manifest.json"), "utf8");

  const db = new LegalDatabase(":memory:");
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    let epochCallbackCount = 0;

    const client = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: pathToFileURL(tmpDir).href,
      onEpochChanged: (ev) => {
        epochCallbackCount += 1;
        // Atomically invalidate any Wiki page anchored to a changed fragment inside same SQLite TX
        for (const fid of ev.changedFragmentIds) {
          db.db
            .prepare(
              `UPDATE legal_wiki_pages
               SET status = 'stale_needs_reverification',
                   staleness_reason = ?
               WHERE EXISTS (
                 SELECT 1 FROM legal_wiki_citations c
                 WHERE c.workspace_scope = legal_wiki_pages.workspace_scope
                   AND c.page_slug = legal_wiki_pages.slug
                   AND c.fragment_id = ?
               )`,
            )
            .run(`epoch_${ev.newEpoch}_fragment_changed:${fid}`, fid);
        }
      },
    });

    // Sync R1 lightweight index + install pack-cn-main
    await client.syncLightweightIndex();
    await client.downloadOfflinePacks({ packs: ["pack-cn-main"] });

    // Create a fresh Wiki page anchored to frag_amended (H1)
    db.upsertWikiPage({
      workspace_scope: "public",
      slug: "rent-regulation-guide",
      title: "Rent Regulation Guide",
      page_kind: "topic_memo",
      jurisdictions: ["cn-mainland"],
      topic_tags: ["rent"],
      watched_jurisdictions: ["cn-mainland"],
      watched_topics: ["rent"],
      valid_as_of_date: "2026-12-01",
      markdown_body: "# Guide anchored to H1",
      text_authority: "generated_explanation",
      status: "fresh",
      staleness_reason: null,
      verified_epoch: 1,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      verified_at: "2026-12-01T00:00:00Z",
      citations: [
        {
          workspace_scope: "public",
          page_slug: "rent-regulation-guide",
          claim_id: "c1",
          claim_type: "statutory_quote",
          work_id: "work_amended",
          version_id: "ver_amended_1",
          fragment_id: "frag_amended",
          anchored_snapshot_hash: sha256Hex(h1AmendedText),
          anchored_content_sha256: sha256Hex(Buffer.from(h1AmendedText, "utf8")),
          anchored_version_status: "in_force",
          note: null,
        },
      ],
    });

    // Prune frag_amended locally by clearing text on a second online-only client to test H1 rolling-update immunity
    const r1ClientDb = new LegalDatabase(":memory:");
    r1ClientDb.migrate();
    const r1ClientSearch = new SqliteDualFtsSearchAdapter(r1ClientDb);
    const r1OnlineClient = new OnlineCorpusClient({
      db: r1ClientDb,
      searchAdapter: r1ClientSearch,
      baseUrl: pathToFileURL(tmpDir).href,
    });
    await r1OnlineClient.syncLightweightIndex();

    // Advance remote repo from R1 -> R2 (keeping H1 immutable object on disk!)
    const r2 = writeCorpusRelease({
      repoDir: tmpDir,
      epoch: 2,
      release: "2026.12.20-r2",
      originId: "origin-main",
      provisions: makeProvisions(h2AmendedText),
      packAssignments: [
        {
          packId: "pack-cn-main",
          jurisdictionId: "cn-mainland",
          sourceIds: ["TEST_CN"],
          fragmentIds: ["frag_unchanged", "frag_amended"],
        },
      ],
    });

    // Rolling-update immunity: R1 client STILL hydrates pinned H1 even though remote manifest is now R2!
    const hydratedH1 = await r1OnlineClient.hydrateFragmentText("frag_amended");
    assert.equal(hydratedH1?.original_text, h1AmendedText);
    assert.equal(hydratedH1?.source, "remote_object");

    // checkForUpdates() detects updateAvailable: true without breaking R1
    const updateInfo = await r1OnlineClient.checkForUpdates();
    assert.equal(updateInfo.updateAvailable, true);
    assert.equal(updateInfo.currentEpoch, 1);
    assert.equal(updateInfo.remoteEpoch, 2);
    assert.equal(updateInfo.remoteRelease, "2026.12.20-r2");
    r1ClientDb.close();

    // Main client (which has pack-cn-main installed) runs NON-BLOCKING syncLightweightIndex to R2:
    const r2Sync = await client.syncLightweightIndex();
    assert.equal(r2Sync.corpus_epoch, 2);
    assert.equal(r2Sync.preserved_local_fragments, 1); // frag_unchanged preserved locally!
    assert.equal(r2Sync.changed_fragments, 1); // frag_amended pointer updated to H2!
    assert.deepEqual(r2Sync.packs_marked_needs_refresh, ["pack-cn-main"]);
    assert.ok(epochCallbackCount >= 2);

    // Unchanged work STILL has local text, changed work switched to text_stored_locally = 0 (points to H2)
    assert.equal(db.getFragmentWithStorageMeta("frag_unchanged")?.text_stored_locally, true);
    assert.equal(db.getFragmentWithStorageMeta("frag_amended")?.text_stored_locally, false);
    const hydratedH2 = await client.hydrateFragmentText("frag_amended");
    assert.equal(hydratedH2?.original_text, h2AmendedText);

    // Status reflects needs_refresh = true and is_stale = true (pack epoch 1 < remote epoch 2)
    const st = client.getCorpusStatus();
    assert.equal(st.installed_packs[0]?.needs_refresh, true);
    assert.equal(st.installed_packs[0]?.is_stale, true);

    // Wiki page was atomically invalidated in the same SQLite transaction!
    const wikiAfter = db.getWikiPage("public", "rent-regulation-guide");
    assert.equal(wikiAfter?.status, "stale_needs_reverification");
    assert.ok(wikiAfter?.staleness_reason?.includes("epoch_2_fragment_changed:frag_amended"));

    // Same-epoch conflict: mutate R2 manifest payload while keeping corpus_epoch = 2
    const conflictingPayload: CorpusManifestPayload = {
      ...r2.manifest,
      corpus_release: "2026.12.20-r2-equivocated",
    };
    const conflictingManifest: CorpusManifest = {
      ...conflictingPayload,
      manifest_sha256: computeManifestSha256(conflictingPayload),
    };
    fs.writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify(conflictingManifest),
      "utf8",
    );
    await assert.rejects(
      () => client.syncLightweightIndex(),
      CorpusEpochConflictError,
    );
    await assert.rejects(
      () => client.checkForUpdates(),
      CorpusEpochConflictError,
    );

    // Anti-downgrade guard: restore R1 manifest (epoch 1 < high_water_epoch 2)
    fs.writeFileSync(path.join(tmpDir, "manifest.json"), r1ManifestBackup, "utf8");
    await assert.rejects(
      () => client.syncLightweightIndex(),
      CorpusDowngradeError,
    );

    // Explicit allowDowngrade succeeds AND preserves high_water_epoch = 2
    const downgradeRes = await client.syncLightweightIndex({ allowDowngrade: true });
    assert.equal(downgradeRes.corpus_epoch, 1);
    assert.equal(downgradeRes.high_water_epoch, 2);
    assert.equal(client.getCorpusStatus().high_water_epoch, 2);

    // Axis 1: manifest_schema_version = "2.0.0" rejected with CorpusSchemaIncompatibleError
    const v2Payload: CorpusManifestPayload = {
      ...r1.manifest,
      manifest_schema_version: "2.0.0",
      corpus_epoch: 3,
    };
    const v2Manifest: CorpusManifest = {
      ...v2Payload,
      manifest_sha256: computeManifestSha256(v2Payload),
    };
    fs.writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify(v2Manifest),
      "utf8",
    );
    await assert.rejects(
      () => client.syncLightweightIndex(),
      CorpusSchemaIncompatibleError,
    );
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Atomic Offline Pack Download + Byte-Identical Rollback + Delta Skip +
//    Multi-Pack Shared-Fragment pruneOfflinePacks + Staleness + Offline Mode
// ---------------------------------------------------------------------------

test("5. Offline packs: atomic corruption rollback (DB byte-identical), delta skip, shared-fragment prune, staleness, and offline mode", async () => {
  const tmpDir = makeTempDir("law-mcp-packs-");
  const repoDir = path.join(tmpDir, "repo");
  const dbPath = path.join(tmpDir, "corpus.db");
  fs.mkdirSync(repoDir, { recursive: true });

  const provisions: SyntheticProvisionInput[] = [
    {
      fragmentId: "frag_a_only",
      workId: "work_a",
      versionId: "ver_a",
      renditionId: "ren_a",
      sourceId: "TEST_CN",
      jurisdictionId: "cn-mainland",
      language: "en",
      title: "Jurisdiction A Exclusive Act",
      anchor: "Art. 10",
      sequenceIndex: 1,
      text: "Article 10 Exclusive Provision Alphabeta99 for Pack A.",
      snapshotId: "snap_a",
      snapshotHash: sha256Hex("snap_a"),
    },
    {
      fragmentId: "frag_shared",
      workId: "work_shared",
      versionId: "ver_shared",
      renditionId: "ren_shared",
      sourceId: "TEST_US",
      jurisdictionId: "us-federal",
      language: "en",
      title: "Shared Treaty Framework",
      anchor: "Art. 1",
      sequenceIndex: 1,
      text: "Article 1 Shared Cross-Pack Provision Gammadelta88.",
      snapshotId: "snap_s",
      snapshotHash: sha256Hex("snap_s"),
    },
    {
      fragmentId: "frag_b_only",
      workId: "work_b",
      versionId: "ver_b",
      renditionId: "ren_b",
      sourceId: "TEST_DE",
      jurisdictionId: "de-federal",
      language: "de",
      title: "Jurisdiction B Gesetz",
      anchor: "§ 20",
      sequenceIndex: 1,
      text: "Paragraph 20 Exklusive Vorschrift Epsilonzeta77 für Paket B.",
      snapshotId: "snap_b",
      snapshotHash: sha256Hex("snap_b"),
    },
  ];

  const { manifest } = writeCorpusRelease({
    repoDir,
    epoch: 1,
    release: "2026.12.20-packs-r1",
    originId: "origin-packs",
    provisions,
    packAssignments: [
      {
        packId: "pack-a",
        jurisdictionId: "cn-mainland",
        sourceIds: ["TEST_CN", "TEST_US"],
        fragmentIds: ["frag_a_only", "frag_shared"],
        staleAfterDays: 30,
      },
      {
        packId: "pack-b",
        jurisdictionId: "de-federal",
        sourceIds: ["TEST_DE", "TEST_US"],
        fragmentIds: ["frag_shared", "frag_b_only"],
        staleAfterDays: 30,
      },
    ],
  });

  let nowMs = Date.parse("2026-12-20T00:00:00Z");
  const db = new LegalDatabase(dbPath);
  try {
    db.migrate();
    const search = new SqliteDualFtsSearchAdapter(db);
    const client = new OnlineCorpusClient({
      db,
      searchAdapter: search,
      baseUrl: pathToFileURL(repoDir).href,
      clock: () => new Date(nowMs),
    });

    await client.syncLightweightIndex();
    // Checkpoint WAL & snapshot exact DB file SHA-256 BEFORE corrupt download attempt
    db.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    const dbBytesBefore = fs.readFileSync(dbPath);
    const dbHashBefore = sha256Hex(dbBytesBefore);

    // Corrupt pack-b on disk while leaving pack-a valid -> atomic staging MUST reject BEFORE any SQLite write!
    const packBRef = manifest.packs.find((p) => p.pack_id === "pack-b")!;
    const packBFullPath = path.join(repoDir, packBRef.path);
    const validPackBBytes = fs.readFileSync(packBFullPath);
    const tamperedPackB = Buffer.from(validPackBBytes);
    tamperedPackB[tamperedPackB.length - 5] = (tamperedPackB[tamperedPackB.length - 5]! + 1) % 256;
    fs.writeFileSync(packBFullPath, tamperedPackB);

    await assert.rejects(
      () => client.downloadOfflinePacks({ packs: ["pack-a", "pack-b"] }),
      CorpusIntegrityError,
    );

    db.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    const dbBytesAfterCorrupt = fs.readFileSync(dbPath);
    assert.equal(
      sha256Hex(dbBytesAfterCorrupt),
      dbHashBefore,
      "Corrupt pack download must leave SQLite DB 100% byte-identical!",
    );
    assert.equal(db.getInstalledOfflinePacks().length, 0);

    // Restore valid pack-b and download pack-b by jurisdictions filter first, then download all (delta-skip pack-b!)
    fs.writeFileSync(packBFullPath, validPackBBytes);
    const dlByJur = await client.downloadOfflinePacks({ jurisdictions: ["de-federal"] });
    assert.deepEqual(dlByJur.downloaded_packs, ["pack-b"]);
    assert.deepEqual(dlByJur.skipped_packs, []);

    const dlAll = await client.downloadOfflinePacks({ packs: "all" });
    assert.deepEqual(dlAll.downloaded_packs, ["pack-a"]);
    assert.deepEqual(dlAll.skipped_packs, ["pack-b"]);

    // Re-running identical download delta-skips BOTH packs with 0 bytes transferred
    const dl2 = await client.downloadOfflinePacks({ packs: ["pack-a", "pack-b"] });
    assert.deepEqual(dl2.downloaded_packs, []);
    assert.deepEqual(dl2.skipped_packs, ["pack-a", "pack-b"]);
    assert.equal(dl2.total_bytes_downloaded, 0);

    // Prune ONLY pack-a (with VACUUM) -> frag_a_only cleared, frag_shared RETAINED by pack-b!
    const pruneRes = client.pruneOfflinePacks({ packs: ["pack-a"], vacuum: true });
    assert.deepEqual(pruneRes.pruned_packs, ["pack-a"]);
    assert.equal(pruneRes.fragments_cleared, 1); // frag_a_only
    assert.equal(pruneRes.fragments_retained_by_other_packs, 1); // frag_shared!
    assert.equal(pruneRes.vacuumed, true);

    assert.equal(db.getFragmentWithStorageMeta("frag_a_only")?.text_stored_locally, false);
    assert.equal(db.getFragmentWithStorageMeta("frag_a_only")?.fragment.original_text, "");
    assert.equal(db.getFragmentWithStorageMeta("frag_shared")?.text_stored_locally, true);
    assert.ok(
      db.getFragmentWithStorageMeta("frag_shared")?.fragment.original_text.includes("Gammadelta88"),
    );
    assert.equal(db.getFragmentWithStorageMeta("frag_b_only")?.text_stored_locally, true);

    // Contentless FTS5 STILL searches pruned frag_a_only cleanly!
    const searchPruned = search.search({
      query: "Alphabeta99",
      workspace_scope: "public",
      limit: 5,
    });
    assert.equal(searchPruned.items.length, 1);
    assert.equal(searchPruned.items[0]?.fragment_id, "frag_a_only");

    // Offline mode: installed fragments hydrate locally with zero network; pruned fragment throws CorpusOfflineError
    client.setStorageMode("offline_downloaded");
    const offlineShared = await client.hydrateFragmentText("frag_shared");
    assert.equal(offlineShared?.source, "local_sqlite");
    await assert.rejects(
      () => client.hydrateFragmentText("frag_a_only"),
      CorpusOfflineError,
    );
    await assert.rejects(() => client.checkForUpdates(), CorpusOfflineError);

    // Staleness check: fresh at day 0, stale after 31 days (> stale_after_days = 30)
    assert.equal(client.getCorpusStatus().installed_packs[0]?.is_stale, false);
    nowMs += 31 * 24 * 60 * 60 * 1000;
    const staleStatus = client.getCorpusStatus();
    assert.equal(staleStatus.installed_packs.length, 1);
    assert.equal(staleStatus.installed_packs[0]?.pack_id, "pack-b");
    assert.equal(staleStatus.installed_packs[0]?.is_stale, true);
    assert.ok((staleStatus.installed_packs[0]?.age_days ?? 0) >= 31);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. SessionEvidenceOverlay: Explicit evidence_ref, Zero-evidence_ref Fallback,
//    Strict Cross-Principal / private:* Isolation, and TTL / LRU Expiry
// ---------------------------------------------------------------------------

test("6. SessionEvidenceOverlay supports explicit evidence_ref, implicit zero-ref fallback, strict tenant/private isolation, and TTL/LRU eviction", () => {
  let nowMs = 1_700_000_000_000;
  const overlay = new SessionEvidenceOverlay({
    idleTtlMs: 15 * 60 * 1000, // 15m
    absoluteTtlMs: 60 * 60 * 1000, // 60m
    maxBundlesPerScope: 3,
    maxBytesPerScope: 1024 * 1024,
    maxGlobalBytes: 2 * 1024 * 1024,
    clock: () => nowMs,
  });

  const makeRecord = (
    idSuffix: string,
    workspaceScope: "public" | `private:${string}`,
    title: string,
    anchor: string,
    text: string,
  ): RetainedEvidenceRecord => {
    const workId = deterministicId("work", workspaceScope, idSuffix);
    const versionId = deterministicId("ver", workId, "v1");
    const renditionId = deterministicId("ren", versionId, "zh-Hans");
    const fragmentId = deterministicId("frag", renditionId, anchor);
    const snapHash = sha256Hex(`${workspaceScope}:${idSuffix}:${text}`);
    return {
      work: {
        work_id: workId,
        jurisdiction_id: "cn-mainland",
        issuing_body: "State Council",
        document_kind: "regulation",
        authority_level: "secondary_legislation",
        authority_evidence: "Live session capture",
        publisher_identifiers: { LawID: `LawID=${idSuffix}` },
        canonical_title: title,
        original_language: "zh-Hans",
        workspace_scope: workspaceScope,
        source_id: "CN_MOJ_REGULATIONS",
        official_url: `https://xzfg.moj.gov.cn/front/law/detail?LawID=${idSuffix}`,
      },
      version: {
        version_id: versionId,
        work_id: workId,
        version_label: "2025",
        publisher_version_id: idSuffix,
        enacted_date: "2025-07-16",
        published_date: "2025-07-21",
        effective_from: "2025-09-15",
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "CN_MOJ_REGULATIONS",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: "2025-09-15", to: null, complete: true, note: "live" },
      },
      rendition: {
        rendition_id: renditionId,
        version_id: versionId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: `https://xzfg.moj.gov.cn/front/law/detail?LawID=${idSuffix}`,
        content_type: "text/html",
      },
      fragment: {
        fragment_id: fragmentId,
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor,
        parent_headings: ["附则"],
        sequence_index: 50,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "live_moj_detail",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: `https://xzfg.moj.gov.cn/front/law/detail?LawID=${idSuffix}`,
        snapshot_hash: snapHash,
        text_authority: "authoritative_text",
      },
      snapshot: {
        snapshot_id: deterministicId("snap", idSuffix),
        source_id: "CN_MOJ_REGULATIONS",
        source_url: `https://xzfg.moj.gov.cn/front/law/detail?LawID=${idSuffix}`,
        final_url: `https://xzfg.moj.gov.cn/front/law/detail?LawID=${idSuffix}`,
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "text/html",
        byte_length: Buffer.byteLength(text, "utf8"),
        sha256: snapHash,
        storage_ref: "memory:session-overlay",
        fixture_backed: false,
        rights_note: "Session-only live capture",
        license_url: null,
      },
      citationRelations: [],
      nativePublisherLocator: `LawID=${idSuffix}`,
      sourceAuthority: "official_publisher",
    };
  };

  const scopeA = {
    principalKey: "bearer:aaa111",
    sessionKey: "sess-1",
    workspaceScope: "public" as const,
  };
  const scopeB = {
    principalKey: "bearer:bbb222",
    sessionKey: "sess-1",
    workspaceScope: "public" as const,
  };
  const scopePriv1 = {
    principalKey: "bearer:aaa111",
    sessionKey: "sess-1",
    workspaceScope: "private:matter-1" as const,
  };
  const scopePriv2 = {
    principalKey: "bearer:aaa111",
    sessionKey: "sess-1",
    workspaceScope: "private:matter-2" as const,
  };

  const recPublic = makeRecord(
    "1774",
    "public",
    "住房租赁条例",
    "第五十条",
    "第五十条 本条例自2025年9月15日起施行。",
  );
  const recPriv1 = makeRecord(
    "priv1",
    "private:matter-1",
    "Confidential Lease Dispute Addendum",
    "Clause 4",
    "Confidential matter-1 settlement cap $500,000.",
  );

  // Scope/work mismatch on retain() must throw
  assert.throws(() => overlay.retain(scopeA, [recPriv1]));

  const refA = overlay.retain(scopeA, [recPublic], { queryContext: "住房租赁条例" });
  const refPriv1 = overlay.retain(scopePriv1, [recPriv1]);

  // 192-bit random hex handle (48 hex chars)
  assert.match(refA, /^[a-f0-9]{48}$/);
  assert.match(refPriv1, /^[a-f0-9]{48}$/);
  assert.notEqual(refA, refPriv1);

  // Tier 1: Explicit handle succeeds in same scope, returns null across principals / sessions / workspaces
  const bundleA = overlay.lookupByHandle(scopeA, refA);
  assert.equal(bundleA?.records.length, 1);
  assert.equal(bundleA?.records[0]?.nativePublisherLocator, "LawID=1774");
  assert.equal(overlay.lookupByHandle(scopeB, refA), null);
  assert.equal(
    overlay.lookupByHandle({ ...scopeA, sessionKey: "sess-other" }, refA),
    null,
  );
  assert.equal(overlay.lookupByHandle(scopePriv1, refA), null);
  assert.equal(overlay.lookupByHandle(scopeA, refPriv1), null);
  assert.equal(overlay.lookupByHandle(scopePriv2, refPriv1), null);

  // Tier 2: Zero-evidence_ref automatic fallback works for SAME scope, isolated from others
  const byFrag = overlay.lookupByFragmentId(scopeA, recPublic.fragment.fragment_id);
  assert.equal(byFrag?.fragment.original_text, recPublic.fragment.original_text);
  assert.equal(overlay.lookupByFragmentId(scopeB, recPublic.fragment.fragment_id), null);
  assert.equal(overlay.lookupByFragmentId(scopeA, recPriv1.fragment.fragment_id), null);
  assert.equal(overlay.lookupByFragmentId(scopePriv2, recPriv1.fragment.fragment_id), null);
  assert.equal(
    overlay.lookupByFragmentId(scopePriv1, recPriv1.fragment.fragment_id)?.fragment.anchor,
    "Clause 4",
  );

  assert.equal(overlay.lookupByWorkId(scopeA, recPublic.work.work_id).length, 1);
  assert.equal(overlay.lookupByWorkId(scopeB, recPublic.work.work_id).length, 0);
  assert.equal(overlay.lookupByVersionId(scopeA, recPublic.version.version_id).length, 1);

  // Citation lookup matches Arabic numeral "第50条" against stored Chinese numeral "第五十条"
  const byCiteArabic = overlay.lookupByCitation(scopeA, "《住房租赁条例》", "第50条");
  assert.equal(byCiteArabic.length, 1);
  assert.equal(byCiteArabic[0]?.fragment.fragment_id, recPublic.fragment.fragment_id);
  assert.equal(overlay.lookupByCitation(scopeB, "《住房租赁条例》", "第50条").length, 0);

  // Per-scope LRU eviction (maxBundlesPerScope = 3)
  const r2 = overlay.retain(scopeA, [makeRecord("2001", "public", "Statute Two", "Art. 1", "Text 2")]);
  const r3 = overlay.retain(scopeA, [makeRecord("2002", "public", "Statute Three", "Art. 1", "Text 3")]);
  // Touch refA so r2 becomes oldest LRU victim
  assert.ok(overlay.lookupByHandle(scopeA, refA));
  const r4 = overlay.retain(scopeA, [makeRecord("2003", "public", "Statute Four", "Art. 1", "Text 4")]);
  assert.equal(overlay.lookupByHandle(scopeA, r2), null, "Oldest LRU bundle r2 must be evicted");
  assert.ok(overlay.lookupByHandle(scopeA, refA), "Touched bundle refA must survive LRU eviction");
  assert.ok(overlay.lookupByHandle(scopeA, r3));
  assert.ok(overlay.lookupByHandle(scopeA, r4));

  // Idle TTL expiry (15m) vs Absolute TTL expiry (60m)
  nowMs += 10 * 60 * 1000; // +10m: touch refA -> slides idle expiry
  assert.ok(overlay.lookupByHandle(scopeA, refA));
  nowMs += 10 * 60 * 1000; // +20m total: refPriv1 (untouched for 20m > 15m idle) expires; refA survives!
  assert.equal(overlay.lookupByHandle(scopePriv1, refPriv1), null);
  assert.ok(overlay.lookupByHandle(scopeA, refA));

  // Keep touching refA every 10m until absolute 60m hard cap is reached -> MUST expire at 60m!
  for (let step = 0; step < 3; step++) {
    nowMs += 10 * 60 * 1000; // 30m, 40m, 50m
    assert.ok(overlay.lookupByHandle(scopeA, refA));
  }
  nowMs += 11 * 60 * 1000; // 61m > 60m absolute TTL
  assert.equal(
    overlay.lookupByHandle(scopeA, refA),
    null,
    "Bundle must expire at absoluteTtlMs even if accessed continuously",
  );
  assert.ok(overlay.getStats().expirations >= 2);
});
