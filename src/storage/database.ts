import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
  type CitationRelation,
  CitationRelationSchema,
  type Fragment,
  FragmentSchema,
  type JurisdictionNode,
  JurisdictionNodeSchema,
  type LanguageRendition,
  LanguageRenditionSchema,
  type LegalAliasEntry,
  LegalAliasEntrySchema,
  type LegalVersion,
  LegalVersionSchema,
  type LegalWork,
  LegalWorkSchema,
  type ScholarshipAccessInfo,
  ScholarshipAccessInfoSchema,
  type SourceRecord,
  SourceRecordSchema,
  type StorageMode,
  StorageModeSchema,
  type TreatyParticipantStatus,
  type TreatyRecord,
  TreatyRecordSchema,
  type WikiCitation,
  WikiCitationSchema,
  type WikiPage,
  WikiPageSchema,
  type WorkspaceScope,
  WorkspaceScopeSchema,
} from "../contracts/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Deterministic recursive-key-sorted JSON serialization for reproducible
 * manifest/object hashing and Ed25519 signature verification.
 */
export function canonicalJsonStringify(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) => canonicalize(item));
    }
    if (node !== null && typeof node === "object") {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(node as Record<string, unknown>).sort()) {
        const val = (node as Record<string, unknown>)[key];
        if (val !== undefined) {
          sorted[key] = canonicalize(val);
        }
      }
      return sorted;
    }
    return node;
  };
  return JSON.stringify(canonicalize(value));
}

export function canonicalJsonSha256(value: unknown): string {
  return sha256Hex(Buffer.from(canonicalJsonStringify(value), "utf8"));
}

/**
 * Deterministic SHA-256-derived stable entity identifier.
 * Guarantees 100% idempotent re-ingestion across repeated runs.
 */
export function deterministicId(prefix: string, ...parts: string[]): string {
  const digest = sha256Hex(parts.join("\u001f")).slice(0, 20);
  return `${prefix}_${digest}`;
}

export interface AppliedMigration {
  version: string;
  name: string;
  applied_at: string;
  checksum: string;
}

export interface DatabaseTableCounts {
  jurisdictions: number;
  sources: number;
  acquisition_snapshots: number;
  legal_works: number;
  legal_versions: number;
  language_renditions: number;
  fragments: number;
  citation_relations: number;
  treaty_records: number;
  treaty_participants: number;
  scholarship_access_info: number;
  fts_cjk_bigram: number;
  fts_latin_porter: number;
  fts_latin_exact: number;
}

export interface FragmentStorageMetadata {
  text_stored_locally?: boolean;
  remote_content_path?: string | null;
  remote_content_sha256?: string | null;
  content_byte_length?: number | null;
  snippet_preview?: string | null;
  contextual_prefix?: string;
  concept_tags?: string[];
  cache_expires_at?: string | null;
}

export interface FragmentWithStorageMeta {
  fragment: Fragment;
  workspace_scope: WorkspaceScope;
  text_stored_locally: boolean;
  remote_content_path: string | null;
  remote_content_sha256: string | null;
  content_byte_length: number | null;
  snippet_preview: string | null;
  contextual_prefix: string;
  concept_tags: string[];
  cache_expires_at: string | null;
}

export interface CorpusSyncStateRow {
  state_id: "default";
  storage_mode: StorageMode;
  corpus_base_url: string | null;
  origin_id: string | null;
  manifest_schema_version: string | null;
  corpus_release: string | null;
  corpus_epoch: number;
  high_water_epoch: number;
  manifest_sha256: string | null;
  index_sha256: string | null;
  signature_verified: boolean;
  last_synced_at: string | null;
  last_remote_check_at: string | null;
  latest_known_remote_release: string | null;
  latest_known_remote_epoch: number | null;
  generation: number;
}

export interface OfflinePackInstallRow {
  pack_id: string;
  jurisdiction_id: string;
  source_ids: string[];
  corpus_release: string;
  corpus_epoch: number;
  pack_sha256: string;
  byte_length: number;
  works_count: number;
  fragments_count: number;
  work_version_digests: Record<string, string>;
  downloaded_at: string;
  stale_after_days: number;
  needs_refresh: boolean;
}

function locateMigrationsDir(): string {
  const candidates = [
    path.resolve(__dirname, "migrations"),
    path.resolve(__dirname, "../../src/storage/migrations"),
    path.resolve(process.cwd(), "src/storage/migrations"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  throw new Error(
    `Unable to locate SQLite migrations directory. Checked: ${candidates.join(", ")}`,
  );
}

export class LegalDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string = ":memory:") {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configurePragmas();
  }

  private configurePragmas(): void {
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
  }

  public close(): void {
    this.db.close();
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  /**
   * Idempotent migration runner backed by `_schema_migrations`.
   * Re-running verifies checksums and applies only unapplied versions.
   */
  public migrate(): AppliedMigration[] {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        checksum TEXT NOT NULL
      );
    `);

    const migrationsDir = locateMigrationsDir();
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const appliedRows = this.db
      .prepare("SELECT version, name, applied_at, checksum FROM _schema_migrations")
      .all() as unknown as AppliedMigration[];
    const appliedByVersion = new Map(appliedRows.map((r) => [r.version, r]));

    const newlyApplied: AppliedMigration[] = [];

    for (const file of files) {
      const match = /^(\d+)_(.+)\.sql$/.exec(file);
      if (!match || !match[1] || !match[2]) continue;
      const version = match[1];
      const name = match[2];
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const checksum = sha256Hex(sql);

      const existing = appliedByVersion.get(version);
      if (existing) {
        if (existing.checksum !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${file}: expected ${existing.checksum}, got ${checksum}`,
          );
        }
        continue;
      }

      const appliedAt = new Date().toISOString();
      this.transaction(() => {
        this.db.exec(sql);
        this.db
          .prepare(
            `INSERT INTO _schema_migrations (version, name, applied_at, checksum)
             VALUES (?, ?, ?, ?)`,
          )
          .run(version, name, appliedAt, checksum);
      });
      newlyApplied.push({ version, name, applied_at: appliedAt, checksum });
    }

    return newlyApplied;
  }

  public getAppliedMigrations(): AppliedMigration[] {
    return this.db
      .prepare(
        "SELECT version, name, applied_at, checksum FROM _schema_migrations ORDER BY version ASC",
      )
      .all() as unknown as AppliedMigration[];
  }

  // -------------------------------------------------------------------------
  // Idempotent Entity Upserts
  // -------------------------------------------------------------------------

  public upsertJurisdiction(input: JurisdictionNode): void {
    const node = JurisdictionNodeSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO jurisdictions (
          jurisdiction_id, canonical_name, scope_kind, parent_jurisdiction_id,
          territorial_reach, historical_names_json, aliases_json, iso_code_optional
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(jurisdiction_id) DO UPDATE SET
          canonical_name = excluded.canonical_name,
          scope_kind = excluded.scope_kind,
          parent_jurisdiction_id = excluded.parent_jurisdiction_id,
          territorial_reach = excluded.territorial_reach,
          historical_names_json = excluded.historical_names_json,
          aliases_json = excluded.aliases_json,
          iso_code_optional = excluded.iso_code_optional`,
      )
      .run(
        node.jurisdiction_id,
        node.canonical_name,
        node.scope_kind,
        node.parent_jurisdiction_id,
        node.territorial_reach,
        JSON.stringify(node.historical_names),
        JSON.stringify(node.aliases),
        node.iso_code_optional,
      );
  }

  public upsertSource(input: SourceRecord): void {
    const src = SourceRecordSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO sources (
          source_id, name, region, jurisdiction_id, jurisdiction_label,
          jurisdiction_scope, publisher_kind, publisher_name, corpus_focus,
          source_url, documentation_url, priority, seed_source,
          lifecycle_status, operational_ingestion_gate, probe_date,
          probe_evidence_ref, fixture_refs_json, capabilities_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
          name = excluded.name,
          region = excluded.region,
          jurisdiction_id = excluded.jurisdiction_id,
          jurisdiction_label = excluded.jurisdiction_label,
          jurisdiction_scope = excluded.jurisdiction_scope,
          publisher_kind = excluded.publisher_kind,
          publisher_name = excluded.publisher_name,
          corpus_focus = excluded.corpus_focus,
          source_url = excluded.source_url,
          documentation_url = excluded.documentation_url,
          priority = excluded.priority,
          seed_source = excluded.seed_source,
          lifecycle_status = excluded.lifecycle_status,
          operational_ingestion_gate = excluded.operational_ingestion_gate,
          probe_date = excluded.probe_date,
          probe_evidence_ref = excluded.probe_evidence_ref,
          fixture_refs_json = excluded.fixture_refs_json,
          capabilities_json = excluded.capabilities_json`,
      )
      .run(
        src.source_id,
        src.name,
        src.region,
        src.jurisdiction_id,
        src.jurisdiction_label,
        src.jurisdiction_scope,
        src.publisher_kind,
        src.publisher_name,
        src.corpus_focus,
        src.source_url,
        src.documentation_url,
        src.priority,
        src.seed_source ? 1 : 0,
        src.lifecycle_status,
        src.operational_ingestion_gate,
        src.probe_date,
        src.probe_evidence_ref,
        JSON.stringify(src.fixture_refs),
        JSON.stringify(src.capabilities),
      );
  }

  public upsertSnapshot(input: AcquisitionSnapshot): void {
    const snap = AcquisitionSnapshotSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO acquisition_snapshots (
          snapshot_id, source_id, source_url, final_url, retrieved_at,
          http_status, content_type, byte_length, sha256, storage_ref,
          fixture_backed, rights_note, license_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(snapshot_id) DO UPDATE SET
          source_id = excluded.source_id,
          source_url = excluded.source_url,
          final_url = excluded.final_url,
          retrieved_at = excluded.retrieved_at,
          http_status = excluded.http_status,
          content_type = excluded.content_type,
          byte_length = excluded.byte_length,
          sha256 = excluded.sha256,
          storage_ref = excluded.storage_ref,
          fixture_backed = excluded.fixture_backed,
          rights_note = excluded.rights_note,
          license_url = excluded.license_url`,
      )
      .run(
        snap.snapshot_id,
        snap.source_id,
        snap.source_url,
        snap.final_url,
        snap.retrieved_at,
        snap.http_status,
        snap.content_type,
        snap.byte_length,
        snap.sha256,
        snap.storage_ref,
        snap.fixture_backed ? 1 : 0,
        snap.rights_note,
        snap.license_url,
      );
  }

  public upsertWork(input: LegalWork): void {
    const work = LegalWorkSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO legal_works (
          work_id, jurisdiction_id, issuing_body, document_kind,
          authority_level, authority_evidence, publisher_identifiers_json,
          canonical_title, original_language, workspace_scope, source_id, official_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(work_id) DO UPDATE SET
          jurisdiction_id = excluded.jurisdiction_id,
          issuing_body = excluded.issuing_body,
          document_kind = excluded.document_kind,
          authority_level = excluded.authority_level,
          authority_evidence = excluded.authority_evidence,
          publisher_identifiers_json = excluded.publisher_identifiers_json,
          canonical_title = excluded.canonical_title,
          original_language = excluded.original_language,
          workspace_scope = excluded.workspace_scope,
          source_id = excluded.source_id,
          official_url = excluded.official_url`,
      )
      .run(
        work.work_id,
        work.jurisdiction_id,
        work.issuing_body,
        work.document_kind,
        work.authority_level,
        work.authority_evidence,
        JSON.stringify(work.publisher_identifiers),
        work.canonical_title,
        work.original_language,
        work.workspace_scope,
        work.source_id,
        work.official_url,
      );
  }

  public upsertVersion(input: LegalVersion): void {
    const ver = LegalVersionSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO legal_versions (
          version_id, work_id, version_label, publisher_version_id,
          enacted_date, published_date, effective_from, effective_to,
          decision_date, observed_at, temporal_granularity, temporal_uncertainty,
          status, status_source, history_mode, is_latest_in_history,
          supported_history_range_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(version_id) DO UPDATE SET
          work_id = excluded.work_id,
          version_label = excluded.version_label,
          publisher_version_id = excluded.publisher_version_id,
          enacted_date = excluded.enacted_date,
          published_date = excluded.published_date,
          effective_from = excluded.effective_from,
          effective_to = excluded.effective_to,
          decision_date = excluded.decision_date,
          observed_at = excluded.observed_at,
          temporal_granularity = excluded.temporal_granularity,
          temporal_uncertainty = excluded.temporal_uncertainty,
          status = excluded.status,
          status_source = excluded.status_source,
          history_mode = excluded.history_mode,
          is_latest_in_history = excluded.is_latest_in_history,
          supported_history_range_json = excluded.supported_history_range_json`,
      )
      .run(
        ver.version_id,
        ver.work_id,
        ver.version_label,
        ver.publisher_version_id,
        ver.enacted_date,
        ver.published_date,
        ver.effective_from,
        ver.effective_to,
        ver.decision_date,
        ver.observed_at,
        ver.temporal_granularity,
        ver.temporal_uncertainty,
        ver.status,
        ver.status_source,
        ver.history_mode,
        ver.is_latest_in_history ? 1 : 0,
        JSON.stringify(ver.supported_history_range),
      );
  }

  public upsertRendition(input: LanguageRendition): void {
    const ren = LanguageRenditionSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO language_renditions (
          rendition_id, version_id, language, rendition_kind,
          source_rendition_id, official_url, content_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rendition_id) DO UPDATE SET
          version_id = excluded.version_id,
          language = excluded.language,
          rendition_kind = excluded.rendition_kind,
          source_rendition_id = excluded.source_rendition_id,
          official_url = excluded.official_url,
          content_type = excluded.content_type`,
      )
      .run(
        ren.rendition_id,
        ren.version_id,
        ren.language,
        ren.rendition_kind,
        ren.source_rendition_id,
        ren.official_url,
        ren.content_type,
      );
  }

  public upsertFragment(
    input: Fragment,
    storageMeta?: FragmentStorageMetadata,
  ): void {
    const frag = FragmentSchema.parse(input);
    const textStoredLocally =
      storageMeta?.text_stored_locally !== undefined
        ? storageMeta.text_stored_locally
          ? 1
          : 0
        : 1;
    const remoteContentPath = storageMeta?.remote_content_path ?? null;
    const remoteContentSha256 = storageMeta?.remote_content_sha256 ?? null;
    const contentByteLength =
      storageMeta?.content_byte_length !== undefined
        ? storageMeta.content_byte_length
        : textStoredLocally === 1
          ? Buffer.byteLength(frag.original_text, "utf8")
          : null;
    const snippetPreview =
      storageMeta?.snippet_preview !== undefined
        ? storageMeta.snippet_preview
        : textStoredLocally === 1
          ? frag.original_text.slice(0, 200)
          : null;
    const contextualPrefix = storageMeta?.contextual_prefix ?? "";
    const conceptTagsJson = JSON.stringify(storageMeta?.concept_tags ?? []);
    const cacheExpiresAt = storageMeta?.cache_expires_at ?? null;

    this.db
      .prepare(
        `INSERT INTO fragments (
          fragment_id, rendition_id, version_id, work_id, anchor,
          parent_headings_json, sequence_index, original_text, normalized_text,
          normalization_version, extraction_method, is_ocr, uncertainty_spans_json,
          official_url, snapshot_hash, text_authority,
          text_stored_locally, remote_content_path, remote_content_sha256,
          content_byte_length, snippet_preview, contextual_prefix,
          concept_tags_json, cache_expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(fragment_id) DO UPDATE SET
          rendition_id = excluded.rendition_id,
          version_id = excluded.version_id,
          work_id = excluded.work_id,
          anchor = excluded.anchor,
          parent_headings_json = excluded.parent_headings_json,
          sequence_index = excluded.sequence_index,
          original_text = excluded.original_text,
          normalized_text = excluded.normalized_text,
          normalization_version = excluded.normalization_version,
          extraction_method = excluded.extraction_method,
          is_ocr = excluded.is_ocr,
          uncertainty_spans_json = excluded.uncertainty_spans_json,
          official_url = excluded.official_url,
          snapshot_hash = excluded.snapshot_hash,
          text_authority = excluded.text_authority,
          text_stored_locally = excluded.text_stored_locally,
          remote_content_path = excluded.remote_content_path,
          remote_content_sha256 = excluded.remote_content_sha256,
          content_byte_length = excluded.content_byte_length,
          snippet_preview = excluded.snippet_preview,
          contextual_prefix = excluded.contextual_prefix,
          concept_tags_json = excluded.concept_tags_json,
          cache_expires_at = excluded.cache_expires_at`,
      )
      .run(
        frag.fragment_id,
        frag.rendition_id,
        frag.version_id,
        frag.work_id,
        frag.anchor,
        JSON.stringify(frag.parent_headings),
        frag.sequence_index,
        frag.original_text,
        frag.normalized_text,
        frag.normalization_version,
        frag.extraction_method,
        frag.is_ocr ? 1 : 0,
        JSON.stringify(frag.uncertainty_spans),
        frag.official_url,
        frag.snapshot_hash,
        frag.text_authority,
        textStoredLocally,
        remoteContentPath,
        remoteContentSha256,
        contentByteLength,
        snippetPreview,
        contextualPrefix,
        conceptTagsJson,
        cacheExpiresAt,
      );
  }

  public upsertCitationRelation(input: CitationRelation): void {
    const rel = CitationRelationSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO citation_relations (
          relation_id, source_work_id, source_fragment_id, target_work_id,
          target_fragment_id, target_anchor,
          target_citation_raw, relation_type, relation_provenance,
          effective_date, confidence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(relation_id) DO UPDATE SET
          source_work_id = excluded.source_work_id,
          source_fragment_id = excluded.source_fragment_id,
          target_work_id = excluded.target_work_id,
          target_fragment_id = excluded.target_fragment_id,
          target_anchor = excluded.target_anchor,
          target_citation_raw = excluded.target_citation_raw,
          relation_type = excluded.relation_type,
          relation_provenance = excluded.relation_provenance,
          effective_date = excluded.effective_date,
          confidence = excluded.confidence`,
      )
      .run(
        rel.relation_id,
        rel.source_work_id,
        rel.source_fragment_id,
        rel.target_work_id,
        rel.target_fragment_id ?? null,
        rel.target_anchor ?? null,
        rel.target_citation_raw,
        rel.relation_type,
        rel.relation_provenance,
        rel.effective_date,
        rel.confidence,
      );
  }

  public upsertTreatyRecord(input: TreatyRecord): void {
    const tr = TreatyRecordSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO treaty_records (
          treaty_id, work_id, depositary, mtdsg_no, registration_number,
          adoption_place_and_date, entry_into_force_date, entry_into_force_rule,
          signatories_count, parties_count, reservations_and_declarations_summary,
          official_url, snapshot_hash, retrieved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(treaty_id) DO UPDATE SET
          work_id = excluded.work_id,
          depositary = excluded.depositary,
          mtdsg_no = excluded.mtdsg_no,
          registration_number = excluded.registration_number,
          adoption_place_and_date = excluded.adoption_place_and_date,
          entry_into_force_date = excluded.entry_into_force_date,
          entry_into_force_rule = excluded.entry_into_force_rule,
          signatories_count = excluded.signatories_count,
          parties_count = excluded.parties_count,
          reservations_and_declarations_summary = excluded.reservations_and_declarations_summary,
          official_url = excluded.official_url,
          snapshot_hash = excluded.snapshot_hash,
          retrieved_at = excluded.retrieved_at`,
      )
      .run(
        tr.treaty_id,
        tr.work_id,
        tr.depositary,
        tr.mtdsg_no,
        tr.registration_number,
        tr.adoption_place_and_date,
        tr.entry_into_force_date,
        tr.entry_into_force_rule,
        tr.signatories_count,
        tr.parties_count,
        tr.reservations_and_declarations_summary,
        tr.official_url,
        tr.snapshot_hash,
        tr.retrieved_at,
      );

    const participantStmt = this.db.prepare(
      `INSERT INTO treaty_participants (
        treaty_id, participant_name, signature_date, ratification_date,
        accession_date, succession_date, action_type_raw,
        entry_into_force_for_participant, has_reservations_or_declarations,
        reservations_or_declarations_excerpt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(treaty_id, participant_name) DO UPDATE SET
        signature_date = excluded.signature_date,
        ratification_date = excluded.ratification_date,
        accession_date = excluded.accession_date,
        succession_date = excluded.succession_date,
        action_type_raw = excluded.action_type_raw,
        entry_into_force_for_participant = excluded.entry_into_force_for_participant,
        has_reservations_or_declarations = excluded.has_reservations_or_declarations,
        reservations_or_declarations_excerpt = excluded.reservations_or_declarations_excerpt`,
    );

    for (const p of tr.participants) {
      participantStmt.run(
        tr.treaty_id,
        p.participant_name,
        p.signature_date,
        p.ratification_date,
        p.accession_date,
        p.succession_date,
        p.action_type_raw,
        p.entry_into_force_for_participant,
        p.has_reservations_or_declarations ? 1 : 0,
        p.reservations_or_declarations_excerpt,
      );
    }
  }

  public upsertScholarshipAccessInfo(input: ScholarshipAccessInfo): void {
    const info = ScholarshipAccessInfoSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO scholarship_access_info (
          work_id, doi, openalex_id, publisher, container_title, authors_json,
          publication_date, metadata_available, metadata_license,
          full_text_access_status, full_text_url, full_text_license_url,
          oa_status_raw, cited_by_count, access_notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(work_id) DO UPDATE SET
          doi = excluded.doi,
          openalex_id = excluded.openalex_id,
          publisher = excluded.publisher,
          container_title = excluded.container_title,
          authors_json = excluded.authors_json,
          publication_date = excluded.publication_date,
          metadata_available = excluded.metadata_available,
          metadata_license = excluded.metadata_license,
          full_text_access_status = excluded.full_text_access_status,
          full_text_url = excluded.full_text_url,
          full_text_license_url = excluded.full_text_license_url,
          oa_status_raw = excluded.oa_status_raw,
          cited_by_count = excluded.cited_by_count,
          access_notes = excluded.access_notes`,
      )
      .run(
        info.work_id,
        info.doi,
        info.openalex_id,
        info.publisher,
        info.container_title,
        JSON.stringify(info.authors),
        info.publication_date,
        info.metadata_available ? 1 : 0,
        info.metadata_license,
        info.full_text_access_status,
        info.full_text_url,
        info.full_text_license_url,
        info.oa_status_raw,
        info.cited_by_count,
        info.access_notes,
      );
  }

  // -------------------------------------------------------------------------
  // Workspace-Scoped Read Queries
  // -------------------------------------------------------------------------

  public getSources(): SourceRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sources ORDER BY source_id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) =>
      SourceRecordSchema.parse({
        source_id: row.source_id,
        name: row.name,
        region: row.region,
        jurisdiction_id: row.jurisdiction_id,
        jurisdiction_label: row.jurisdiction_label,
        jurisdiction_scope: row.jurisdiction_scope,
        publisher_kind: row.publisher_kind,
        publisher_name: row.publisher_name,
        corpus_focus: row.corpus_focus,
        source_url: row.source_url,
        documentation_url: row.documentation_url,
        priority: row.priority,
        seed_source: row.seed_source === 1,
        lifecycle_status: row.lifecycle_status,
        operational_ingestion_gate: row.operational_ingestion_gate,
        probe_date: row.probe_date ?? null,
        probe_evidence_ref: row.probe_evidence_ref ?? null,
        fixture_refs: JSON.parse(String(row.fixture_refs_json)),
        capabilities: JSON.parse(String(row.capabilities_json)),
      }),
    );
  }

  public getWork(
    workId: string,
    workspaceScope: WorkspaceScope = "public",
  ): LegalWork | null {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const row = this.db
      .prepare(
        "SELECT * FROM legal_works WHERE work_id = ? AND workspace_scope = ?",
      )
      .get(workId, scope) as Record<string, unknown> | undefined;
    if (!row) return null;
    return LegalWorkSchema.parse({
      work_id: row.work_id,
      jurisdiction_id: row.jurisdiction_id,
      issuing_body: row.issuing_body,
      document_kind: row.document_kind,
      authority_level: row.authority_level,
      authority_evidence: row.authority_evidence,
      publisher_identifiers: JSON.parse(String(row.publisher_identifiers_json)),
      canonical_title: row.canonical_title,
      original_language: row.original_language,
      workspace_scope: row.workspace_scope,
      source_id: row.source_id,
      official_url: row.official_url ?? null,
    });
  }

  public getVersionsByWork(
    workId: string,
    workspaceScope: WorkspaceScope = "public",
  ): LegalVersion[] {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const rows = this.db
      .prepare(
        `SELECT v.*
         FROM legal_versions v
         JOIN legal_works w ON w.work_id = v.work_id
         WHERE v.work_id = ? AND w.workspace_scope = ?
         ORDER BY COALESCE(v.effective_from, v.published_date, v.enacted_date, v.decision_date, '') ASC`,
      )
      .all(workId, scope) as Array<Record<string, unknown>>;

    return rows.map((row) =>
      LegalVersionSchema.parse({
        version_id: row.version_id,
        work_id: row.work_id,
        version_label: row.version_label ?? null,
        publisher_version_id: row.publisher_version_id ?? null,
        enacted_date: row.enacted_date ?? null,
        published_date: row.published_date ?? null,
        effective_from: row.effective_from ?? null,
        effective_to: row.effective_to ?? null,
        decision_date: row.decision_date ?? null,
        observed_at: row.observed_at,
        temporal_granularity: row.temporal_granularity,
        temporal_uncertainty: row.temporal_uncertainty ?? null,
        status: row.status,
        status_source: row.status_source,
        history_mode: row.history_mode,
        is_latest_in_history: row.is_latest_in_history === 1,
        supported_history_range: JSON.parse(
          String(row.supported_history_range_json),
        ),
      }),
    );
  }

  public getTreatyRecordByWorkId(
    workId: string,
    workspaceScope: WorkspaceScope = "public",
  ): TreatyRecord | null {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const row = this.db
      .prepare(
        `SELECT t.*
         FROM treaty_records t
         JOIN legal_works w ON w.work_id = t.work_id
         WHERE t.work_id = ? AND w.workspace_scope = ?`,
      )
      .get(workId, scope) as Record<string, unknown> | undefined;
    if (!row) return null;

    const pRows = this.db
      .prepare(
        "SELECT * FROM treaty_participants WHERE treaty_id = ? ORDER BY participant_name ASC",
      )
      .all(String(row.treaty_id)) as Array<Record<string, unknown>>;

    const participants: TreatyParticipantStatus[] = pRows.map((p) => ({
      participant_name: String(p.participant_name),
      signature_date: p.signature_date ? String(p.signature_date) : null,
      ratification_date: p.ratification_date ? String(p.ratification_date) : null,
      accession_date: p.accession_date ? String(p.accession_date) : null,
      succession_date: p.succession_date ? String(p.succession_date) : null,
      action_type_raw: p.action_type_raw ? String(p.action_type_raw) : null,
      entry_into_force_for_participant: p.entry_into_force_for_participant
        ? String(p.entry_into_force_for_participant)
        : null,
      has_reservations_or_declarations: p.has_reservations_or_declarations === 1,
      reservations_or_declarations_excerpt: p.reservations_or_declarations_excerpt
        ? String(p.reservations_or_declarations_excerpt)
        : null,
    }));

    return TreatyRecordSchema.parse({
      treaty_id: row.treaty_id,
      work_id: row.work_id,
      depositary: row.depositary,
      mtdsg_no: row.mtdsg_no ?? null,
      registration_number: row.registration_number ?? null,
      adoption_place_and_date: row.adoption_place_and_date ?? null,
      entry_into_force_date: row.entry_into_force_date ?? null,
      entry_into_force_rule: row.entry_into_force_rule ?? null,
      signatories_count: row.signatories_count ?? null,
      parties_count: row.parties_count ?? null,
      participants,
      reservations_and_declarations_summary:
        row.reservations_and_declarations_summary ?? null,
      official_url: row.official_url ?? null,
      snapshot_hash: row.snapshot_hash,
      retrieved_at: row.retrieved_at,
    });
  }

  public getScholarshipAccessInfo(
    workId: string,
    workspaceScope: WorkspaceScope = "public",
  ): ScholarshipAccessInfo | null {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const row = this.db
      .prepare(
        `SELECT s.*
         FROM scholarship_access_info s
         JOIN legal_works w ON w.work_id = s.work_id
         WHERE s.work_id = ? AND w.workspace_scope = ?`,
      )
      .get(workId, scope) as Record<string, unknown> | undefined;
    if (!row) return null;

    return ScholarshipAccessInfoSchema.parse({
      work_id: row.work_id,
      doi: row.doi ?? null,
      openalex_id: row.openalex_id ?? null,
      publisher: row.publisher ?? null,
      container_title: row.container_title ?? null,
      authors: JSON.parse(String(row.authors_json)),
      publication_date: row.publication_date ?? null,
      metadata_available: row.metadata_available === 1,
      metadata_license: row.metadata_license,
      full_text_access_status: row.full_text_access_status,
      full_text_url: row.full_text_url ?? null,
      full_text_license_url: row.full_text_license_url ?? null,
      oa_status_raw: row.oa_status_raw ?? null,
      cited_by_count: row.cited_by_count ?? null,
      access_notes: row.access_notes,
    });
  }

  // -------------------------------------------------------------------------
  // v2 Corpus Sync State, Offline Packs, Aliases & Wiki Helpers
  // -------------------------------------------------------------------------

  public getFragmentWithStorageMeta(
    fragmentId: string,
    workspaceScope?: WorkspaceScope,
  ): FragmentWithStorageMeta | null {
    const sql = workspaceScope
      ? `SELECT f.*, w.workspace_scope
         FROM fragments f
         JOIN legal_works w ON w.work_id = f.work_id
         WHERE f.fragment_id = ? AND w.workspace_scope = ?`
      : `SELECT f.*, w.workspace_scope
         FROM fragments f
         JOIN legal_works w ON w.work_id = f.work_id
         WHERE f.fragment_id = ?`;
    const row = (
      workspaceScope
        ? this.db.prepare(sql).get(fragmentId, WorkspaceScopeSchema.parse(workspaceScope))
        : this.db.prepare(sql).get(fragmentId)
    ) as Record<string, unknown> | undefined;
    if (!row) return null;

    const fragment = FragmentSchema.parse({
      fragment_id: row.fragment_id,
      rendition_id: row.rendition_id,
      version_id: row.version_id,
      work_id: row.work_id,
      anchor: row.anchor,
      parent_headings: JSON.parse(String(row.parent_headings_json)),
      sequence_index: Number(row.sequence_index),
      original_text: String(row.original_text),
      normalized_text: String(row.normalized_text),
      normalization_version: String(row.normalization_version),
      extraction_method: String(row.extraction_method),
      is_ocr: row.is_ocr === 1,
      uncertainty_spans: JSON.parse(String(row.uncertainty_spans_json)),
      official_url: row.official_url ? String(row.official_url) : null,
      snapshot_hash: String(row.snapshot_hash),
      text_authority: row.text_authority,
    });

    let conceptTags: string[] = [];
    try {
      const parsed = JSON.parse(String(row.concept_tags_json ?? "[]")) as unknown;
      if (Array.isArray(parsed)) {
        conceptTags = parsed.filter((v): v is string => typeof v === "string");
      }
    } catch {
      conceptTags = [];
    }

    return {
      fragment,
      workspace_scope: WorkspaceScopeSchema.parse(row.workspace_scope),
      text_stored_locally: row.text_stored_locally === 1,
      remote_content_path: row.remote_content_path ? String(row.remote_content_path) : null,
      remote_content_sha256: row.remote_content_sha256 ? String(row.remote_content_sha256) : null,
      content_byte_length:
        row.content_byte_length !== null && row.content_byte_length !== undefined
          ? Number(row.content_byte_length)
          : null,
      snippet_preview: row.snippet_preview ? String(row.snippet_preview) : null,
      contextual_prefix: String(row.contextual_prefix ?? ""),
      concept_tags: conceptTags,
      cache_expires_at: row.cache_expires_at ? String(row.cache_expires_at) : null,
    };
  }

  public upsertLegalAlias(input: LegalAliasEntry): void {
    const entry = LegalAliasEntrySchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO legal_aliases (alias_norm, jurisdiction_id, work_id, alias_kind)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(alias_norm, jurisdiction_id, work_id) DO UPDATE SET
           alias_kind = excluded.alias_kind`,
      )
      .run(
        entry.alias_norm,
        entry.jurisdiction_id,
        entry.work_id,
        entry.alias_kind,
      );
  }

  public lookupLegalAliases(
    aliasNorm: string,
    jurisdictionId?: string,
    workspaceScope: WorkspaceScope = "public",
  ): LegalAliasEntry[] {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const rows = jurisdictionId
      ? (this.db
          .prepare(
            `SELECT a.alias_norm, a.jurisdiction_id, a.work_id, a.alias_kind
             FROM legal_aliases a
             JOIN legal_works w ON w.work_id = a.work_id
             WHERE a.alias_norm = ? AND a.jurisdiction_id = ? AND w.workspace_scope = ?
             ORDER BY a.work_id ASC`,
          )
          .all(aliasNorm, jurisdictionId, scope) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT a.alias_norm, a.jurisdiction_id, a.work_id, a.alias_kind
             FROM legal_aliases a
             JOIN legal_works w ON w.work_id = a.work_id
             WHERE a.alias_norm = ? AND w.workspace_scope = ?
             ORDER BY a.jurisdiction_id ASC, a.work_id ASC`,
          )
          .all(aliasNorm, scope) as Array<Record<string, unknown>>);

    return rows.map((r) =>
      LegalAliasEntrySchema.parse({
        alias_norm: String(r.alias_norm),
        jurisdiction_id: String(r.jurisdiction_id),
        work_id: String(r.work_id),
        alias_kind: String(r.alias_kind),
      }),
    );
  }

  public getCorpusSyncState(): CorpusSyncStateRow | null {
    const row = this.db
      .prepare("SELECT * FROM corpus_sync_state WHERE state_id = 'default'")
      .get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      state_id: "default",
      storage_mode: StorageModeSchema.parse(row.storage_mode),
      corpus_base_url: row.corpus_base_url ? String(row.corpus_base_url) : null,
      origin_id: row.origin_id ? String(row.origin_id) : null,
      manifest_schema_version: row.manifest_schema_version
        ? String(row.manifest_schema_version)
        : null,
      corpus_release: row.corpus_release ? String(row.corpus_release) : null,
      corpus_epoch: Number(row.corpus_epoch ?? 0),
      high_water_epoch: Number(row.high_water_epoch ?? 0),
      manifest_sha256: row.manifest_sha256 ? String(row.manifest_sha256) : null,
      index_sha256: row.index_sha256 ? String(row.index_sha256) : null,
      signature_verified: row.signature_verified === 1,
      last_synced_at: row.last_synced_at ? String(row.last_synced_at) : null,
      last_remote_check_at: row.last_remote_check_at
        ? String(row.last_remote_check_at)
        : null,
      latest_known_remote_release: row.latest_known_remote_release
        ? String(row.latest_known_remote_release)
        : null,
      latest_known_remote_epoch:
        row.latest_known_remote_epoch !== null &&
        row.latest_known_remote_epoch !== undefined
          ? Number(row.latest_known_remote_epoch)
          : null,
      generation: Number(row.generation ?? 0),
    };
  }

  public upsertCorpusSyncState(state: Omit<CorpusSyncStateRow, "state_id">): void {
    const mode = StorageModeSchema.parse(state.storage_mode);
    this.db
      .prepare(
        `INSERT INTO corpus_sync_state (
          state_id, storage_mode, corpus_base_url, origin_id,
          manifest_schema_version, corpus_release, corpus_epoch, high_water_epoch,
          manifest_sha256, index_sha256, signature_verified,
          last_synced_at, last_remote_check_at,
          latest_known_remote_release, latest_known_remote_epoch, generation
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(state_id) DO UPDATE SET
          storage_mode = excluded.storage_mode,
          corpus_base_url = excluded.corpus_base_url,
          origin_id = excluded.origin_id,
          manifest_schema_version = excluded.manifest_schema_version,
          corpus_release = excluded.corpus_release,
          corpus_epoch = excluded.corpus_epoch,
          high_water_epoch = excluded.high_water_epoch,
          manifest_sha256 = excluded.manifest_sha256,
          index_sha256 = excluded.index_sha256,
          signature_verified = excluded.signature_verified,
          last_synced_at = excluded.last_synced_at,
          last_remote_check_at = excluded.last_remote_check_at,
          latest_known_remote_release = excluded.latest_known_remote_release,
          latest_known_remote_epoch = excluded.latest_known_remote_epoch,
          generation = excluded.generation`,
      )
      .run(
        mode,
        state.corpus_base_url,
        state.origin_id,
        state.manifest_schema_version,
        state.corpus_release,
        state.corpus_epoch,
        state.high_water_epoch,
        state.manifest_sha256,
        state.index_sha256,
        state.signature_verified ? 1 : 0,
        state.last_synced_at,
        state.last_remote_check_at,
        state.latest_known_remote_release,
        state.latest_known_remote_epoch,
        state.generation,
      );
  }

  public getInstalledOfflinePacks(): OfflinePackInstallRow[] {
    const rows = this.db
      .prepare("SELECT * FROM offline_pack_installs ORDER BY pack_id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      pack_id: String(row.pack_id),
      jurisdiction_id: String(row.jurisdiction_id),
      source_ids: JSON.parse(String(row.source_ids_json ?? "[]")) as string[],
      corpus_release: String(row.corpus_release),
      corpus_epoch: Number(row.corpus_epoch),
      pack_sha256: String(row.pack_sha256),
      byte_length: Number(row.byte_length),
      works_count: Number(row.works_count),
      fragments_count: Number(row.fragments_count),
      work_version_digests: JSON.parse(
        String(row.work_version_digests_json ?? "{}"),
      ) as Record<string, string>,
      downloaded_at: String(row.downloaded_at),
      stale_after_days: Number(row.stale_after_days),
      needs_refresh: row.needs_refresh === 1,
    }));
  }

  public upsertWikiPage(input: WikiPage): void {
    const page = WikiPageSchema.parse(input);
    this.db
      .prepare(
        `INSERT INTO legal_wiki_pages (
          workspace_scope, slug, title, page_kind, jurisdictions_json,
          topic_tags_json, watched_jurisdictions_json, watched_topics_json,
          valid_as_of_date, markdown_body, text_authority, status,
          staleness_reason, verified_epoch, created_at, updated_at, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_scope, slug) DO UPDATE SET
          title = excluded.title,
          page_kind = excluded.page_kind,
          jurisdictions_json = excluded.jurisdictions_json,
          topic_tags_json = excluded.topic_tags_json,
          watched_jurisdictions_json = excluded.watched_jurisdictions_json,
          watched_topics_json = excluded.watched_topics_json,
          valid_as_of_date = excluded.valid_as_of_date,
          markdown_body = excluded.markdown_body,
          text_authority = excluded.text_authority,
          status = excluded.status,
          staleness_reason = excluded.staleness_reason,
          verified_epoch = excluded.verified_epoch,
          updated_at = excluded.updated_at,
          verified_at = excluded.verified_at`,
      )
      .run(
        page.workspace_scope,
        page.slug,
        page.title,
        page.page_kind,
        JSON.stringify(page.jurisdictions),
        JSON.stringify(page.topic_tags),
        JSON.stringify(page.watched_jurisdictions),
        JSON.stringify(page.watched_topics),
        page.valid_as_of_date,
        page.markdown_body,
        page.text_authority,
        page.status,
        page.staleness_reason,
        page.verified_epoch,
        page.created_at,
        page.updated_at,
        page.verified_at,
      );

    if (page.citations) {
      this.db
        .prepare(
          "DELETE FROM legal_wiki_citations WHERE workspace_scope = ? AND page_slug = ?",
        )
        .run(page.workspace_scope, page.slug);

      const citeStmt = this.db.prepare(
        `INSERT INTO legal_wiki_citations (
          workspace_scope, page_slug, claim_id, claim_type,
          work_id, version_id, fragment_id,
          anchored_snapshot_hash, anchored_content_sha256,
          anchored_version_status, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const rawCite of page.citations) {
        const cite = WikiCitationSchema.parse({
          ...rawCite,
          workspace_scope: page.workspace_scope,
          page_slug: page.slug,
        });
        citeStmt.run(
          cite.workspace_scope,
          cite.page_slug,
          cite.claim_id,
          cite.claim_type,
          cite.work_id,
          cite.version_id,
          cite.fragment_id,
          cite.anchored_snapshot_hash,
          cite.anchored_content_sha256,
          cite.anchored_version_status,
          cite.note,
        );
      }
    }
  }

  public getWikiPage(
    workspaceScope: WorkspaceScope,
    slug: string,
  ): WikiPage | null {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const row = this.db
      .prepare(
        "SELECT * FROM legal_wiki_pages WHERE workspace_scope = ? AND slug = ?",
      )
      .get(scope, slug) as Record<string, unknown> | undefined;
    if (!row) return null;

    const citeRows = this.db
      .prepare(
        `SELECT * FROM legal_wiki_citations
         WHERE workspace_scope = ? AND page_slug = ?
         ORDER BY claim_id ASC, fragment_id ASC`,
      )
      .all(scope, slug) as Array<Record<string, unknown>>;

    const citations: WikiCitation[] = citeRows.map((c) =>
      WikiCitationSchema.parse({
        workspace_scope: c.workspace_scope,
        page_slug: c.page_slug,
        claim_id: c.claim_id,
        claim_type: c.claim_type,
        work_id: c.work_id,
        version_id: c.version_id,
        fragment_id: c.fragment_id,
        anchored_snapshot_hash: c.anchored_snapshot_hash,
        anchored_content_sha256: c.anchored_content_sha256 ?? null,
        anchored_version_status: c.anchored_version_status,
        note: c.note ?? null,
      }),
    );

    return WikiPageSchema.parse({
      workspace_scope: row.workspace_scope,
      slug: row.slug,
      title: row.title,
      page_kind: row.page_kind,
      jurisdictions: JSON.parse(String(row.jurisdictions_json)),
      topic_tags: JSON.parse(String(row.topic_tags_json)),
      watched_jurisdictions: JSON.parse(String(row.watched_jurisdictions_json)),
      watched_topics: JSON.parse(String(row.watched_topics_json)),
      valid_as_of_date: row.valid_as_of_date ?? null,
      markdown_body: row.markdown_body,
      text_authority: row.text_authority,
      status: row.status,
      staleness_reason: row.staleness_reason ?? null,
      verified_epoch: Number(row.verified_epoch ?? 0),
      created_at: row.created_at,
      updated_at: row.updated_at,
      verified_at: row.verified_at ?? null,
      citations,
    });
  }

  public getDbFileSizeBytes(): number | null {
    if (this.dbPath === ":memory:") return null;
    try {
      return fs.statSync(this.dbPath).size;
    } catch {
      return null;
    }
  }

  public vacuum(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    this.db.exec("VACUUM;");
  }

  public getTableCounts(): DatabaseTableCounts {
    const countOf = (table: string): number => {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS c FROM ${table}`)
        .get() as { c: number };
      return Number(row.c);
    };

    return {
      jurisdictions: countOf("jurisdictions"),
      sources: countOf("sources"),
      acquisition_snapshots: countOf("acquisition_snapshots"),
      legal_works: countOf("legal_works"),
      legal_versions: countOf("legal_versions"),
      language_renditions: countOf("language_renditions"),
      fragments: countOf("fragments"),
      citation_relations: countOf("citation_relations"),
      treaty_records: countOf("treaty_records"),
      treaty_participants: countOf("treaty_participants"),
      scholarship_access_info: countOf("scholarship_access_info"),
      fts_cjk_bigram: countOf("fts_cjk_bigram"),
      fts_latin_porter: countOf("fts_latin_porter"),
      fts_latin_exact: countOf("fts_latin_exact"),
    };
  }
}
