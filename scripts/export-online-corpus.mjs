#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CURRENT_MANIFEST_SCHEMA_VERSION,
  ContentAddressedTextObjectSchema,
  CorpusManifestPayloadSchema,
  CorpusManifestSchema,
  LightweightIndexPayloadSchema,
  OfflinePackPayloadSchema,
} from "../src/contracts/index.js";
import {
  LegalDatabase,
  SqliteDualFtsSearchAdapter,
  buildContentAddressedObjectPath,
  canonicalJsonStringify,
  computeManifestSha256,
  loadVerifiedProductionCorpus,
  normalizeLegalText,
  sha256Hex,
  signCorpusManifest,
} from "../src/storage/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WORKSPACE_ROOT = path.resolve(__dirname, "..");

/**
 * Builds a compact normalized search-index token string for provisions longer than
 * `snippet_preview` (180 chars) so contentless FTS5 indexes 100% of rare tail terms
 * and CJK bigrams without embedding verbatim formatted full bodies in lightweight-index.json.
 */
function buildCompactFtsIndexText(normalizedText) {
  const segments = normalizedText
    .split(/[。；;!?！？\r\n]+/)
    .map((seg) =>
      seg
        .replace(/[，,、：:（）()【】《》“”"'「」『』]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase(),
    )
    .filter((seg) => seg.length > 0);

  const seen = new Set();
  const unique = [];
  for (const seg of segments) {
    if (!seen.has(seg)) {
      seen.add(seg);
      unique.push(seg);
    }
  }
  return unique.join(" ");
}

/**
 * Deterministic topological sort for self-referencing FK tables (parents before children;
 * ties broken lexicographically by primary key for 100% reproducible output).
 */
function topoSortByParent(rows, getId, getParentId) {
  const byId = new Map(rows.map((r) => [getId(r), r]));
  const depthMemo = new Map();

  const depthOf = (id, visiting = new Set()) => {
    if (depthMemo.has(id)) return depthMemo.get(id);
    if (visiting.has(id)) return 0;
    const row = byId.get(id);
    if (!row) return 0;
    const parentId = getParentId(row);
    if (!parentId || !byId.has(parentId)) {
      depthMemo.set(id, 0);
      return 0;
    }
    visiting.add(id);
    const d = 1 + depthOf(parentId, visiting);
    visiting.delete(id);
    depthMemo.set(id, d);
    return d;
  };

  return [...rows].sort((a, b) => {
    const da = depthOf(getId(a));
    const db = depthOf(getId(b));
    if (da !== db) return da - db;
    return getId(a).localeCompare(getId(b));
  });
}

function queryPublicRows(db) {
  const jurisdictions = topoSortByParent(
    db.db
      .prepare("SELECT * FROM jurisdictions ORDER BY jurisdiction_id ASC")
      .all()
      .map((r) => ({
        jurisdiction_id: String(r.jurisdiction_id),
        canonical_name: String(r.canonical_name),
        scope_kind: String(r.scope_kind),
        parent_jurisdiction_id: r.parent_jurisdiction_id
          ? String(r.parent_jurisdiction_id)
          : null,
        territorial_reach: String(r.territorial_reach),
        historical_names: JSON.parse(String(r.historical_names_json)),
        aliases: JSON.parse(String(r.aliases_json)),
        iso_code_optional: r.iso_code_optional ? String(r.iso_code_optional) : null,
      })),
    (r) => r.jurisdiction_id,
    (r) => r.parent_jurisdiction_id,
  );

  const sources = db.getSources();

  const acquisitionSnapshots = db.db
    .prepare("SELECT * FROM acquisition_snapshots ORDER BY snapshot_id ASC")
    .all()
    .map((r) => ({
      snapshot_id: String(r.snapshot_id),
      source_id: String(r.source_id),
      source_url: String(r.source_url),
      final_url: String(r.final_url),
      retrieved_at: String(r.retrieved_at),
      http_status:
        r.http_status !== null && r.http_status !== undefined
          ? Number(r.http_status)
          : null,
      content_type: String(r.content_type),
      byte_length: Number(r.byte_length),
      sha256: String(r.sha256),
      storage_ref: String(r.storage_ref),
      fixture_backed: r.fixture_backed === 1,
      rights_note: String(r.rights_note),
      license_url: r.license_url ? String(r.license_url) : null,
    }));

  const legalWorks = db.db
    .prepare(
      "SELECT * FROM legal_works WHERE workspace_scope = 'public' ORDER BY work_id ASC",
    )
    .all()
    .map((r) => ({
      work_id: String(r.work_id),
      jurisdiction_id: String(r.jurisdiction_id),
      issuing_body: String(r.issuing_body),
      document_kind: String(r.document_kind),
      authority_level: String(r.authority_level),
      authority_evidence: String(r.authority_evidence),
      publisher_identifiers: JSON.parse(String(r.publisher_identifiers_json)),
      canonical_title: String(r.canonical_title),
      original_language: String(r.original_language),
      workspace_scope: "public",
      source_id: String(r.source_id),
      official_url: r.official_url ? String(r.official_url) : null,
    }));

  const publicWorkIds = new Set(legalWorks.map((w) => w.work_id));

  const legalVersions = db.db
    .prepare(
      `SELECT v.*
       FROM legal_versions v
       JOIN legal_works w ON w.work_id = v.work_id
       WHERE w.workspace_scope = 'public'
       ORDER BY v.version_id ASC`,
    )
    .all()
    .map((r) => ({
      version_id: String(r.version_id),
      work_id: String(r.work_id),
      version_label: r.version_label ? String(r.version_label) : null,
      publisher_version_id: r.publisher_version_id
        ? String(r.publisher_version_id)
        : null,
      enacted_date: r.enacted_date ? String(r.enacted_date) : null,
      published_date: r.published_date ? String(r.published_date) : null,
      effective_from: r.effective_from ? String(r.effective_from) : null,
      effective_to: r.effective_to ? String(r.effective_to) : null,
      decision_date: r.decision_date ? String(r.decision_date) : null,
      observed_at: String(r.observed_at),
      temporal_granularity: String(r.temporal_granularity),
      temporal_uncertainty: r.temporal_uncertainty
        ? String(r.temporal_uncertainty)
        : null,
      status: String(r.status),
      status_source: String(r.status_source),
      history_mode: String(r.history_mode),
      is_latest_in_history: r.is_latest_in_history === 1,
      supported_history_range: JSON.parse(String(r.supported_history_range_json)),
    }));

  const languageRenditions = topoSortByParent(
    db.db
      .prepare(
        `SELECT r.*
         FROM language_renditions r
         JOIN legal_versions v ON v.version_id = r.version_id
         JOIN legal_works w ON w.work_id = v.work_id
         WHERE w.workspace_scope = 'public'
         ORDER BY r.rendition_id ASC`,
      )
      .all()
      .map((r) => ({
        rendition_id: String(r.rendition_id),
        version_id: String(r.version_id),
        language: String(r.language),
        rendition_kind: String(r.rendition_kind),
        source_rendition_id: r.source_rendition_id
          ? String(r.source_rendition_id)
          : null,
        official_url: r.official_url ? String(r.official_url) : null,
        content_type: String(r.content_type),
      })),
    (r) => r.rendition_id,
    (r) => r.source_rendition_id,
  );

  const fragments = db.db
    .prepare(
      `SELECT f.*, w.jurisdiction_id, w.source_id
       FROM fragments f
       JOIN legal_works w ON w.work_id = f.work_id
       WHERE w.workspace_scope = 'public'
       ORDER BY f.fragment_id ASC`,
    )
    .all()
    .map((r) => ({
      fragment_id: String(r.fragment_id),
      rendition_id: String(r.rendition_id),
      version_id: String(r.version_id),
      work_id: String(r.work_id),
      jurisdiction_id: String(r.jurisdiction_id),
      source_id: String(r.source_id),
      anchor: String(r.anchor),
      parent_headings: JSON.parse(String(r.parent_headings_json)),
      sequence_index: Number(r.sequence_index),
      original_text: String(r.original_text),
      normalized_text: String(r.normalized_text),
      normalization_version: String(r.normalization_version),
      extraction_method: String(r.extraction_method),
      is_ocr: r.is_ocr === 1,
      uncertainty_spans: JSON.parse(String(r.uncertainty_spans_json)),
      official_url: r.official_url ? String(r.official_url) : null,
      snapshot_hash: String(r.snapshot_hash),
      text_authority: String(r.text_authority),
      snippet_preview: r.snippet_preview ? String(r.snippet_preview) : null,
      contextual_prefix: String(r.contextual_prefix ?? ""),
      concept_tags: JSON.parse(String(r.concept_tags_json ?? "[]")),
    }));

  const citationRelations = db.db
    .prepare("SELECT * FROM citation_relations ORDER BY relation_id ASC")
    .all()
    .filter((r) => publicWorkIds.has(String(r.source_work_id)))
    .map((r) => ({
      relation_id: String(r.relation_id),
      source_work_id: String(r.source_work_id),
      source_fragment_id: r.source_fragment_id ? String(r.source_fragment_id) : null,
      target_work_id: r.target_work_id ? String(r.target_work_id) : null,
      target_fragment_id: r.target_fragment_id ? String(r.target_fragment_id) : null,
      target_anchor: r.target_anchor ? String(r.target_anchor) : null,
      target_citation_raw: String(r.target_citation_raw),
      relation_type: String(r.relation_type),
      relation_provenance: String(r.relation_provenance),
      effective_date: r.effective_date ? String(r.effective_date) : null,
      confidence: String(r.confidence),
    }));

  const treatyRecords = legalWorks
    .map((w) => db.getTreatyRecordByWorkId(w.work_id, "public"))
    .filter((t) => t !== null)
    .sort((a, b) => a.treaty_id.localeCompare(b.treaty_id));

  const scholarshipAccessInfo = legalWorks
    .map((w) => db.getScholarshipAccessInfo(w.work_id, "public"))
    .filter((s) => s !== null)
    .sort((a, b) => a.work_id.localeCompare(b.work_id));

  const legalAliases = db.db
    .prepare(
      `SELECT a.alias_norm, a.jurisdiction_id, a.work_id, a.alias_kind
       FROM legal_aliases a
       JOIN legal_works w ON w.work_id = a.work_id
       WHERE w.workspace_scope = 'public'
       ORDER BY a.alias_norm ASC, a.jurisdiction_id ASC, a.work_id ASC`,
    )
    .all()
    .map((r) => ({
      alias_norm: String(r.alias_norm),
      jurisdiction_id: String(r.jurisdiction_id),
      work_id: String(r.work_id),
      alias_kind: String(r.alias_kind),
    }));

  return {
    jurisdictions,
    sources,
    acquisitionSnapshots,
    legalWorks,
    legalVersions,
    languageRenditions,
    fragments,
    citationRelations,
    treatyRecords,
    scholarshipAccessInfo,
    legalAliases,
  };
}

function renderCorpusReadme(summary) {
  const packRows = summary.manifest.packs
    .map(
      (p) =>
        `| \`${p.pack_id}\` | \`${p.jurisdiction_id}\` | ${p.works_count} | ${p.fragments_count} | ${p.byte_length.toLocaleString("en-US")} B | \`${p.sha256.slice(0, 12)}…\` |`,
    )
    .join("\n");

  return `# Global Legal MCP — Static Online Corpus Repository

- **Corpus Release:** \`${summary.manifest.corpus_release}\`
- **Corpus Epoch:** \`${summary.manifest.corpus_epoch}\`
- **Manifest Schema Version:** \`${summary.manifest.manifest_schema_version}\`
- **Origin ID:** \`${summary.manifest.origin_id}\`
- **Generated (UTC):** \`${summary.manifest.generated_utc}\`
- **Manifest SHA-256:** \`${summary.manifest.manifest_sha256}\`
- **Ed25519 Signed:** \`${summary.manifest.signature ? "yes" : "no (SHA-256 verified)"}\`

## Corpus Summary

| Metric | Value |
| --- | ---: |
| Jurisdictions | ${summary.manifest.stats.jurisdictions} |
| Registered Sources | ${summary.manifest.stats.sources} |
| Public Legal Works | ${summary.manifest.stats.works} |
| Legal Versions | ${summary.manifest.stats.versions} |
| Language Renditions | ${summary.manifest.stats.renditions} |
| Indexed Fragments | ${summary.manifest.stats.fragments} |
| Unique Immutable Text Objects | ${summary.manifest.stats.objects_count} |
| Lightweight Index Size | ${(summary.manifest.stats.lightweight_index_bytes ?? 0).toLocaleString("en-US")} B |
| Total Full-Text Bytes | ${summary.manifest.stats.total_full_text_bytes.toLocaleString("en-US")} B |

## Directory Layout

\`\`\`text
corpus-repo/
  manifest.json                            # Signed/SHA-256-pinned active corpus manifest
  index/lightweight-index.json             # Zero-full-body metadata, aliases & FTS sync index
  packs/<jurisdiction_id>.pack.json        # Self-contained offline jurisdiction packs
  objects/sha256/<prefix2>/<sha256>.json   # Immutable pure-text content-addressed objects
  README.md                                # Deployment & verification guide
\`\`\`

### Content-Addressed Object Invariant

Every object under \`objects/sha256/<prefix2>/<content_sha256>.json\` stores **pure text only** (\`{ content_sha256, byte_length, original_text }\`) with zero embedded entity IDs (\`fragment_id\`, \`version_id\`, or \`work_id\`). Distinct statutory versions sharing identical provision text safely share a single immutable content object while the index binds distinct provenance receipts.

## Jurisdiction Packs (${summary.manifest.packs.length})

| Pack ID | Jurisdiction | Works | Fragments | Pack Bytes | SHA-256 |
| --- | --- | ---: | ---: | ---: | --- |
${packRows}

## Static HTTPS Deployment

### 1. GitHub Pages

1. Commit or publish \`corpus-repo/\` to a \`gh-pages\` branch or \`docs/\` folder.
2. Enable GitHub Pages with HTTPS enforced.
3. Point clients to \`https://<org>.github.io/<repo>/\` via \`--corpus-url\` or \`LEGAL_CORPUS_BASE_URL\`.

### 2. Cloudflare R2 (Recommended for Production)

1. Upload immutable objects first with long-lived caching:
   \`\`\`sh
   aws s3 sync corpus-repo/objects s3://<bucket>/objects \\
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \\
     --cache-control "public, max-age=31536000, immutable"
   \`\`\`
2. Upload packs and index next, then upload \`manifest.json\` **last** with short revalidation caching:
   \`\`\`sh
   aws s3 sync corpus-repo/packs s3://<bucket>/packs \\
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \\
     --cache-control "public, max-age=3600"
   aws s3 cp corpus-repo/index/lightweight-index.json s3://<bucket>/index/lightweight-index.json \\
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \\
     --cache-control "public, max-age=300"
   aws s3 cp corpus-repo/manifest.json s3://<bucket>/manifest.json \\
     --endpoint-url https://<account_id>.r2.cloudflarestorage.com \\
     --cache-control "public, max-age=60, must-revalidate"
   \`\`\`
3. Expose the bucket via a custom HTTPS domain and set \`LEGAL_CORPUS_BASE_URL=https://corpus.example.org/\` (plus \`LEGAL_CORPUS_PUBLIC_KEY\` when Ed25519 signing is enabled).

### 3. Any Static HTTPS Object Store / Local \`file://\` Mirror

Any static web server or object store (S3 + CloudFront, GCS, Nginx, Caddy) or local \`file:///path/to/corpus-repo/\` origin is supported by \`OnlineCorpusClient\`. Always publish new content objects and packs before atomically swapping \`manifest.json\` so rolling readers on epoch \`R1\` continue hydrating pinned hashes without interruption.

## Rebuilding Deterministically

\`\`\`sh
node --import tsx scripts/export-online-corpus.mjs \\
  --out corpus-repo \\
  --release ${summary.manifest.corpus_release} \\
  --epoch ${summary.manifest.corpus_epoch}
\`\`\`
`;
}

/**
 * Deterministically exports the verified public production corpus into a static
 * `corpus-repo/` directory compatible with `OnlineCorpusClient`.
 */
export function exportOnlineCorpus(options = {}) {
  const workspaceRoot = path.resolve(
    options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT,
  );
  const outDir = path.resolve(workspaceRoot, options.outDir ?? "corpus-repo");
  const corpusRelease = options.corpusRelease ?? "2026.12.20-r1";
  const corpusEpoch = Number(options.corpusEpoch ?? 1);
  if (!Number.isInteger(corpusEpoch) || corpusEpoch <= 0) {
    throw new Error(`--epoch must be a positive integer (got "${options.corpusEpoch}")`);
  }
  const generatedUtc = options.generatedUtc ?? "2026-12-20T00:00:00Z";
  const originId = options.originId ?? "global-legal-mcp-static";
  const minMcpVersion = options.minMcpVersion ?? "0.1.0";
  const keyId = options.keyId ?? (options.signingKeyFile || options.signingKeyPem ? "ed25519-primary" : undefined);

  let signingKeyPem = options.signingKeyPem ?? null;
  if (!signingKeyPem && options.signingKeyFile) {
    const keyPath = path.resolve(workspaceRoot, options.signingKeyFile);
    signingKeyPem = fs.readFileSync(keyPath, "utf8");
  }

  // Build in-memory verified production database (or use caller-provided DB)
  let ownedDb = null;
  const db =
    options.db ??
    (() => {
      const mem = new LegalDatabase(":memory:");
      mem.migrate();
      const search = new SqliteDualFtsSearchAdapter(mem);
      loadVerifiedProductionCorpus(mem, search, workspaceRoot);
      ownedDb = mem;
      return mem;
    })();

  try {
    const rows = queryPublicRows(db);

    // Cleanly recreate output subdirectories so stale artifacts never accumulate
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, "index"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "packs"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "objects", "sha256"), { recursive: true });

    // Build version & relation lookup maps for deterministic work_version_digests
    const versionById = new Map(rows.legalVersions.map((v) => [v.version_id, v]));
    const relationsByWork = new Map();
    for (const rel of rows.citationRelations) {
      const edgeStr = `${rel.relation_id}|${rel.source_work_id}|${rel.target_work_id ?? ""}|${rel.relation_type}|${rel.effective_date ?? ""}`;
      for (const wid of [rel.source_work_id, rel.target_work_id].filter(Boolean)) {
        const list = relationsByWork.get(wid) ?? [];
        list.push(edgeStr);
        relationsByWork.set(wid, list);
      }
    }

    // 1. Export immutable content-addressed pure-text objects & build lightweight fragment entries
    const objectsBySha = new Map();
    const lightweightFragments = [];
    const fragmentsByJurisdiction = new Map();
    let totalFullTextBytes = 0;
    let totalObjectFilesBytes = 0;

    for (const frag of rows.fragments) {
      const textBytes = Buffer.from(frag.original_text, "utf8");
      const contentSha = sha256Hex(textBytes);
      const byteLength = textBytes.byteLength;
      totalFullTextBytes += byteLength;

      const remotePath = buildContentAddressedObjectPath(contentSha);
      if (!objectsBySha.has(contentSha)) {
        const pureObj = ContentAddressedTextObjectSchema.parse({
          content_sha256: contentSha,
          byte_length: byteLength,
          original_text: frag.original_text,
        });
        objectsBySha.set(contentSha, pureObj);
        const objAbsPath = path.join(outDir, remotePath);
        fs.mkdirSync(path.dirname(objAbsPath), { recursive: true });
        const objBytes = Buffer.from(canonicalJsonStringify(pureObj), "utf8");
        fs.writeFileSync(objAbsPath, objBytes);
        totalObjectFilesBytes += objBytes.byteLength;
      }

      const normalized = frag.normalized_text || normalizeLegalText(frag.original_text);
      const snippetPreview = (frag.snippet_preview || normalized).slice(0, 180);

      const lwEntry = {
        fragment_id: frag.fragment_id,
        rendition_id: frag.rendition_id,
        version_id: frag.version_id,
        work_id: frag.work_id,
        anchor: frag.anchor,
        parent_headings: frag.parent_headings,
        sequence_index: frag.sequence_index,
        normalization_version: frag.normalization_version,
        extraction_method: frag.extraction_method,
        is_ocr: frag.is_ocr,
        uncertainty_spans: frag.uncertainty_spans,
        official_url: frag.official_url,
        snapshot_hash: frag.snapshot_hash,
        text_authority: frag.text_authority,
        remote_content_path: remotePath,
        remote_content_sha256: contentSha,
        content_byte_length: byteLength,
        snippet_preview: snippetPreview,
        contextual_prefix: frag.contextual_prefix,
        concept_tags: frag.concept_tags,
        ...(normalized.length > 180
          ? { fts_index_text: buildCompactFtsIndexText(normalized) }
          : {}),
      };
      lightweightFragments.push(lwEntry);

      const jList = fragmentsByJurisdiction.get(frag.jurisdiction_id) ?? [];
      jList.push({
        frag,
        contentSha,
        version: versionById.get(frag.version_id),
      });
      fragmentsByJurisdiction.set(frag.jurisdiction_id, jList);
    }

    // 2. Write index/lightweight-index.json (zero full bodies)
    const indexPayload = LightweightIndexPayloadSchema.parse({
      manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
      corpus_release: corpusRelease,
      corpus_epoch: corpusEpoch,
      generated_utc: generatedUtc,
      jurisdictions: rows.jurisdictions,
      sources: rows.sources,
      acquisition_snapshots: rows.acquisitionSnapshots,
      legal_works: rows.legalWorks,
      legal_versions: rows.legalVersions,
      language_renditions: rows.languageRenditions,
      fragments: lightweightFragments,
      citation_relations: rows.citationRelations,
      treaty_records: rows.treatyRecords,
      scholarship_access_info: rows.scholarshipAccessInfo,
      legal_aliases: rows.legalAliases,
    });

    const indexRelPath = "index/lightweight-index.json";
    const indexBytes = Buffer.from(canonicalJsonStringify(indexPayload), "utf8");
    const indexSha = sha256Hex(indexBytes);
    fs.writeFileSync(path.join(outDir, indexRelPath), indexBytes);

    // 3. Write per-jurisdiction offline packs: packs/<jurisdiction_id>.pack.json
    const sortedJurisdictions = [...fragmentsByJurisdiction.keys()].sort();
    const packRefs = [];
    let totalPackFilesBytes = 0;

    for (const jurisdictionId of sortedJurisdictions) {
      const entries = fragmentsByJurisdiction.get(jurisdictionId);
      const sourceIdsSet = new Set();
      const workPartsMap = new Map();
      const packFragments = [];
      const packObjects = {};

      for (const { frag, contentSha, version } of entries) {
        sourceIdsSet.add(frag.source_id);
        packFragments.push({
          fragment_id: frag.fragment_id,
          work_id: frag.work_id,
          version_id: frag.version_id,
          rendition_id: frag.rendition_id,
          snapshot_hash: frag.snapshot_hash,
          content_sha256: contentSha,
        });
        packObjects[contentSha] = objectsBySha.get(contentSha);

        const parts = workPartsMap.get(frag.work_id) ?? [];
        parts.push(
          `${frag.version_id}|${version?.status ?? "unknown"}|${version?.effective_from ?? ""}|${version?.effective_to ?? ""}|${frag.fragment_id}|${frag.anchor}|${frag.snapshot_hash}|${contentSha}`,
        );
        workPartsMap.set(frag.work_id, parts);
      }

      const workVersionDigests = {};
      for (const wid of [...workPartsMap.keys()].sort()) {
        const fragParts = workPartsMap.get(wid).sort();
        const relParts = (relationsByWork.get(wid) ?? []).sort();
        workVersionDigests[wid] = sha256Hex(
          [...fragParts, "---relations---", ...relParts].join("\n"),
        );
      }

      const sourceIds = [...sourceIdsSet].sort();
      const packPayload = OfflinePackPayloadSchema.parse({
        pack_id: jurisdictionId,
        jurisdiction_id: jurisdictionId,
        source_ids: sourceIds,
        corpus_release: corpusRelease,
        corpus_epoch: corpusEpoch,
        work_version_digests: workVersionDigests,
        fragments: packFragments,
        objects: packObjects,
      });

      const packRelPath = `packs/${jurisdictionId}.pack.json`;
      const packBytes = Buffer.from(canonicalJsonStringify(packPayload), "utf8");
      const packSha = sha256Hex(packBytes);
      fs.writeFileSync(path.join(outDir, packRelPath), packBytes);
      totalPackFilesBytes += packBytes.byteLength;

      packRefs.push({
        pack_id: jurisdictionId,
        jurisdiction_id: jurisdictionId,
        source_ids: sourceIds,
        path: packRelPath,
        sha256: packSha,
        byte_length: packBytes.byteLength,
        works_count: Object.keys(workVersionDigests).length,
        fragments_count: packFragments.length,
        work_version_digests: workVersionDigests,
        stale_after_days: 30,
      });
    }

    // 4. Assemble, hash, optionally sign, and write manifest.json
    const manifestPayload = CorpusManifestPayloadSchema.parse({
      manifest_schema_version: CURRENT_MANIFEST_SCHEMA_VERSION,
      min_mcp_version: minMcpVersion,
      corpus_release: corpusRelease,
      corpus_epoch: corpusEpoch,
      generated_utc: generatedUtc,
      origin_id: originId,
      ...(keyId ? { key_id: keyId } : {}),
      index: {
        path: indexRelPath,
        sha256: indexSha,
        byte_length: indexBytes.byteLength,
      },
      packs: packRefs,
      stats: {
        jurisdictions: rows.jurisdictions.length,
        sources: rows.sources.length,
        works: rows.legalWorks.length,
        versions: rows.legalVersions.length,
        renditions: rows.languageRenditions.length,
        fragments: lightweightFragments.length,
        total_full_text_bytes: totalFullTextBytes,
        lightweight_index_bytes: indexBytes.byteLength,
        objects_count: objectsBySha.size,
      },
    });

    let manifestSha256;
    let signature;
    if (signingKeyPem) {
      const signed = signCorpusManifest(manifestPayload, signingKeyPem);
      manifestSha256 = signed.manifest_sha256;
      signature = signed.signature;
    } else {
      manifestSha256 = computeManifestSha256(manifestPayload);
    }

    const manifest = CorpusManifestSchema.parse({
      ...manifestPayload,
      manifest_sha256: manifestSha256,
      ...(signature ? { signature } : {}),
    });

    const manifestBytes = Buffer.from(
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    fs.writeFileSync(path.join(outDir, "manifest.json"), manifestBytes);

    // 5. Write corpus-repo/README.md
    const summary = {
      outDir,
      manifest,
      sizes: {
        manifest_bytes: manifestBytes.byteLength,
        lightweight_index_bytes: indexBytes.byteLength,
        packs_bytes: totalPackFilesBytes,
        objects_bytes: totalObjectFilesBytes,
        packs_count: packRefs.length,
        objects_count: objectsBySha.size,
      },
    };
    const readmeText = renderCorpusReadme(summary);
    const readmeBytes = Buffer.from(readmeText, "utf8");
    fs.writeFileSync(path.join(outDir, "README.md"), readmeBytes);
    summary.sizes.readme_bytes = readmeBytes.byteLength;
    summary.sizes.total_bytes =
      manifestBytes.byteLength +
      indexBytes.byteLength +
      totalPackFilesBytes +
      totalObjectFilesBytes +
      readmeBytes.byteLength;

    return summary;
  } finally {
    if (ownedDb) {
      ownedDb.close();
    }
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--out" && next) {
      opts.outDir = next;
      i++;
    } else if (arg === "--release" && next) {
      opts.corpusRelease = next;
      i++;
    } else if (arg === "--epoch" && next) {
      opts.corpusEpoch = Number.parseInt(next, 10);
      i++;
    } else if (arg === "--signing-key-file" && next) {
      opts.signingKeyFile = next;
      i++;
    } else if (arg === "--origin-id" && next) {
      opts.originId = next;
      i++;
    } else if (arg === "--key-id" && next) {
      opts.keyId = next;
      i++;
    } else if (arg === "--generated-utc" && next) {
      opts.generatedUtc = next;
      i++;
    } else if (arg === "--min-mcp-version" && next) {
      opts.minMcpVersion = next;
      i++;
    } else if (arg === "--workspace-root" && next) {
      opts.workspaceRoot = next;
      i++;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node --import tsx scripts/export-online-corpus.mjs [--out corpus-repo] [--release 2026.12.20-r1] [--epoch 1] [--signing-key-file <pem>] [--origin-id <id>] [--key-id <id>] [--generated-utc <iso>]",
      );
      process.exit(0);
    }
  }
  return opts;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = exportOnlineCorpus(opts);
  console.log(
    JSON.stringify(
      {
        out_dir: path.relative(DEFAULT_WORKSPACE_ROOT, result.outDir) || ".",
        corpus_release: result.manifest.corpus_release,
        corpus_epoch: result.manifest.corpus_epoch,
        manifest_schema_version: result.manifest.manifest_schema_version,
        manifest_sha256: result.manifest.manifest_sha256,
        signed: Boolean(result.manifest.signature),
        stats: result.manifest.stats,
        sizes: result.sizes,
      },
      null,
      2,
    ),
  );
}
