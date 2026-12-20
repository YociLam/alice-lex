import fs from "node:fs";
import path from "node:path";
import type { AcquisitionSnapshot, SourceRecord } from "../contracts/index.js";
import { type LegalDatabase, sha256Hex } from "../storage/database.js";

export type DriftClassification =
  | "unchanged"
  | "content_changed"
  | "missing_baseline"
  | "provenance_mismatch"
  | "gate_changed";

export type DriftEntityKind =
  | "snapshot"
  | "work"
  | "source"
  | "provenance_fixture";

export interface DriftEntry {
  entity_kind: DriftEntityKind;
  entity_id: string;
  source_id: string;
  classification: DriftClassification;
  expected_sha256: string | null;
  actual_sha256: string | null;
  expected_fragment_count: number | null;
  actual_fragment_count: number | null;
  expected_gate: string | null;
  actual_gate: string | null;
  detail: string;
}

export interface DriftReport {
  generated_at: string;
  status: "clean" | "drift_detected";
  total_checked: number;
  counts_by_classification: Record<DriftClassification, number>;
  entries: DriftEntry[];
  alerts: string[];
}

export interface BaselineRecordSummary {
  snapshots_recorded: number;
  works_recorded: number;
  sources_recorded: number;
  recorded_at: string;
}

export interface SnapshotDriftOverrides {
  snapshots?: AcquisitionSnapshot[];
  sources?: SourceRecord[];
}

export interface ProvenanceVerifyOptions {
  workspaceRoot?: string;
  manifestPaths?: string[];
}

interface SnapshotBaselineRow {
  snapshot_id: string;
  source_id: string;
  storage_ref: string;
  sha256: string;
  byte_length: number;
  recorded_at: string;
}

interface WorkBaselineRow {
  work_id: string;
  source_id: string;
  fragment_count: number;
  content_digest: string;
  recorded_at: string;
}

interface SourceBaselineRow {
  source_id: string;
  lifecycle_status: string;
  operational_ingestion_gate: string;
  history_mode: string;
  capabilities_sha256: string;
  recorded_at: string;
}

interface NormalizedProvenanceEntry {
  fixture_id: string;
  source_id: string;
  relative_path: string;
  expected_sha256: string;
  expected_bytes: number | null;
}

function stableJsonSha256(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) => canonicalize(item));
    }
    if (node && typeof node === "object") {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(node as Record<string, unknown>).sort()) {
        sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
      }
      return sorted;
    }
    return node;
  };
  return sha256Hex(JSON.stringify(canonicalize(value)));
}

function parseProvenanceManifest(manifestAbsPath: string): NormalizedProvenanceEntry[] {
  const raw = JSON.parse(fs.readFileSync(manifestAbsPath, "utf8")) as {
    fixtures?: Array<Record<string, unknown>>;
  };
  const fixtures = Array.isArray(raw.fixtures) ? raw.fixtures : [];
  return fixtures.map((entry, idx) => {
    const relPath = String(entry.file_path ?? entry.relative_path ?? "");
    const fixtureId = String(
      entry.fixture_id ?? entry.fixture_file ?? relPath ?? `fixture_${idx}`,
    );
    const sourceId = String(entry.source_id ?? "UNKNOWN");
    const expectedSha = String(entry.sha256 ?? "");
    const rawBytes = entry.byte_length ?? entry.byte_size;
    const expectedBytes =
      typeof rawBytes === "number" && Number.isFinite(rawBytes) ? rawBytes : null;

    return {
      fixture_id: fixtureId,
      source_id: sourceId,
      relative_path: relPath,
      expected_sha256: expectedSha,
      expected_bytes: expectedBytes,
    };
  });
}

function buildReport(entries: DriftEntry[]): DriftReport {
  const counts: Record<DriftClassification, number> = {
    unchanged: 0,
    content_changed: 0,
    missing_baseline: 0,
    provenance_mismatch: 0,
    gate_changed: 0,
  };

  const alerts: string[] = [];
  for (const e of entries) {
    counts[e.classification] += 1;
    if (e.classification !== "unchanged") {
      alerts.push(
        `[${e.classification}] (${e.entity_kind}:${e.entity_id} @ ${e.source_id}) ${e.detail}`,
      );
    }
  }

  return {
    generated_at: new Date().toISOString(),
    status: alerts.length === 0 ? "clean" : "drift_detected",
    total_checked: entries.length,
    counts_by_classification: counts,
    entries,
    alerts,
  };
}

/**
 * Snapshot SHA-256, work fragment-count, source capability/gate, and fixture PROVENANCE.json
 * drift detector backed by SQLite baseline tables.
 */
export class DriftDetector {
  private readonly db: LegalDatabase;

  constructor(db: LegalDatabase) {
    this.db = db;
    this.ensureSchema();
  }

  public ensureSchema(): void {
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS ops_drift_snapshot_baselines (
        snapshot_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        storage_ref TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_drift_work_baselines (
        work_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        fragment_count INTEGER NOT NULL,
        content_digest TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_drift_source_baselines (
        source_id TEXT PRIMARY KEY,
        lifecycle_status TEXT NOT NULL,
        operational_ingestion_gate TEXT NOT NULL,
        history_mode TEXT NOT NULL,
        capabilities_sha256 TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_drift_version_baselines (
        version_id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        status TEXT NOT NULL,
        effective_from TEXT,
        effective_to TEXT,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_drift_fragment_baselines (
        fragment_id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        anchor TEXT NOT NULL,
        snapshot_hash TEXT NOT NULL,
        content_sha256 TEXT,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_drift_relation_baselines (
        relation_id TEXT PRIMARY KEY,
        source_work_id TEXT NOT NULL,
        target_work_id TEXT,
        relation_type TEXT NOT NULL,
        effective_date TEXT,
        recorded_at TEXT NOT NULL
      );
    `);
  }

  private queryCurrentSnapshots(): AcquisitionSnapshot[] {
    const rows = this.db.db
      .prepare("SELECT * FROM acquisition_snapshots ORDER BY snapshot_id ASC")
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      snapshot_id: String(r.snapshot_id),
      source_id: String(r.source_id),
      source_url: String(r.source_url),
      final_url: String(r.final_url),
      retrieved_at: String(r.retrieved_at),
      http_status: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
      content_type: String(r.content_type),
      byte_length: Number(r.byte_length),
      sha256: String(r.sha256),
      storage_ref: String(r.storage_ref),
      fixture_backed: r.fixture_backed === 1,
      rights_note: String(r.rights_note),
      license_url: r.license_url !== null && r.license_url !== undefined ? String(r.license_url) : null,
    }));
  }

  private queryCurrentWorkDigests(): Array<{
    work_id: string;
    source_id: string;
    fragment_count: number;
    content_digest: string;
  }> {
    const works = this.db.db
      .prepare("SELECT work_id, source_id FROM legal_works ORDER BY work_id ASC")
      .all() as Array<{ work_id: string; source_id: string }>;

    const verStmt = this.db.db.prepare(
      `SELECT version_id, status, effective_from, effective_to
       FROM legal_versions
       WHERE work_id = ?
       ORDER BY version_id ASC`,
    );

    const fragStmt = this.db.db.prepare(
      `SELECT
         f.fragment_id,
         f.version_id,
         f.anchor,
         f.snapshot_hash,
         v.status,
         v.effective_from,
         v.effective_to
       FROM fragments f
       JOIN legal_versions v ON v.version_id = f.version_id
       WHERE f.work_id = ?
       ORDER BY f.version_id ASC, f.fragment_id ASC`,
    );

    const relStmt = this.db.db.prepare(
      `SELECT
         relation_id,
         source_work_id,
         source_fragment_id,
         target_work_id,
         target_fragment_id,
         target_anchor,
         relation_type,
         effective_date
       FROM citation_relations
       WHERE source_work_id = ? OR target_work_id = ?
       ORDER BY relation_id ASC`,
    );

    return works.map((w) => {
      const versions = verStmt.all(w.work_id) as Array<{
        version_id: string;
        status: string;
        effective_from: string | null;
        effective_to: string | null;
      }>;
      const frags = fragStmt.all(w.work_id) as Array<{
        fragment_id: string;
        version_id: string;
        anchor: string;
        snapshot_hash: string;
        status: string;
        effective_from: string | null;
        effective_to: string | null;
      }>;
      const relations = relStmt.all(w.work_id, w.work_id) as Array<{
        relation_id: string;
        source_work_id: string;
        source_fragment_id: string | null;
        target_work_id: string | null;
        target_fragment_id: string | null;
        target_anchor: string | null;
        relation_type: string;
        effective_date: string | null;
      }>;

      const versionLines = versions.map(
        (v) =>
          `V|${v.version_id}|${v.status}|${v.effective_from ?? ""}|${v.effective_to ?? ""}`,
      );
      const fragLines = frags.map(
        (f) =>
          `F|${f.version_id}|${f.status}|${f.effective_from ?? ""}|${f.effective_to ?? ""}|${f.fragment_id}|${f.anchor}|${f.snapshot_hash}`,
      );
      const relationLines = relations.map(
        (r) =>
          `R|${r.relation_id}|${r.source_work_id}|${r.source_fragment_id ?? ""}|${r.target_work_id ?? ""}|${r.target_fragment_id ?? ""}|${r.target_anchor ?? ""}|${r.relation_type}|${r.effective_date ?? ""}`,
      );

      const digestInput = [...versionLines, ...fragLines, ...relationLines].join("\n");
      return {
        work_id: w.work_id,
        source_id: w.source_id,
        fragment_count: frags.length,
        content_digest: sha256Hex(digestInput),
      };
    });
  }

  /**
   * Captures current SQLite snapshots, work fragment digests, and source capability/gate
   * fingerprints as the recorded baseline for subsequent drift audits.
   */
  public recordBaseline(): BaselineRecordSummary {
    const recordedAt = new Date().toISOString();
    const snapshots = this.queryCurrentSnapshots();
    const works = this.queryCurrentWorkDigests();
    const sources = this.db.getSources();
    const versions = this.db.db
      .prepare(
        "SELECT version_id, work_id, status, effective_from, effective_to FROM legal_versions ORDER BY version_id ASC",
      )
      .all() as Array<{
      version_id: string;
      work_id: string;
      status: string;
      effective_from: string | null;
      effective_to: string | null;
    }>;
    const fragments = this.db.db
      .prepare(
        `SELECT fragment_id, work_id, version_id, anchor, snapshot_hash,
                remote_content_sha256, original_text, text_stored_locally
         FROM fragments
         ORDER BY fragment_id ASC`,
      )
      .all() as Array<{
      fragment_id: string;
      work_id: string;
      version_id: string;
      anchor: string;
      snapshot_hash: string;
      remote_content_sha256: string | null;
      original_text: string;
      text_stored_locally: number;
    }>;
    const relations = this.db.db
      .prepare(
        `SELECT relation_id, source_work_id, target_work_id, relation_type, effective_date
         FROM citation_relations
         ORDER BY relation_id ASC`,
      )
      .all() as Array<{
      relation_id: string;
      source_work_id: string;
      target_work_id: string | null;
      relation_type: string;
      effective_date: string | null;
    }>;

    this.db.transaction(() => {
      this.db.db.exec("DELETE FROM ops_drift_snapshot_baselines;");
      this.db.db.exec("DELETE FROM ops_drift_work_baselines;");
      this.db.db.exec("DELETE FROM ops_drift_source_baselines;");
      this.db.db.exec("DELETE FROM ops_drift_version_baselines;");
      this.db.db.exec("DELETE FROM ops_drift_fragment_baselines;");
      this.db.db.exec("DELETE FROM ops_drift_relation_baselines;");

      const snapStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_snapshot_baselines (
          snapshot_id, source_id, storage_ref, sha256, byte_length, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const s of snapshots) {
        snapStmt.run(
          s.snapshot_id,
          s.source_id,
          s.storage_ref,
          s.sha256,
          s.byte_length,
          recordedAt,
        );
      }

      const workStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_work_baselines (
          work_id, source_id, fragment_count, content_digest, recorded_at
        ) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const w of works) {
        workStmt.run(
          w.work_id,
          w.source_id,
          w.fragment_count,
          w.content_digest,
          recordedAt,
        );
      }

      const srcStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_source_baselines (
          source_id, lifecycle_status, operational_ingestion_gate,
          history_mode, capabilities_sha256, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const src of sources) {
        srcStmt.run(
          src.source_id,
          src.lifecycle_status,
          src.operational_ingestion_gate,
          src.capabilities.history_mode,
          stableJsonSha256(src.capabilities),
          recordedAt,
        );
      }

      const verStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_version_baselines (
          version_id, work_id, status, effective_from, effective_to, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const v of versions) {
        verStmt.run(
          v.version_id,
          v.work_id,
          v.status,
          v.effective_from,
          v.effective_to,
          recordedAt,
        );
      }

      const fragStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_fragment_baselines (
          fragment_id, work_id, version_id, anchor, snapshot_hash, content_sha256, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const f of fragments) {
        const contentSha =
          f.remote_content_sha256 ??
          (f.text_stored_locally === 1
            ? sha256Hex(Buffer.from(f.original_text, "utf8"))
            : null);
        fragStmt.run(
          f.fragment_id,
          f.work_id,
          f.version_id,
          f.anchor,
          f.snapshot_hash,
          contentSha,
          recordedAt,
        );
      }

      const relStmt = this.db.db.prepare(
        `INSERT INTO ops_drift_relation_baselines (
          relation_id, source_work_id, target_work_id, relation_type, effective_date, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const r of relations) {
        relStmt.run(
          r.relation_id,
          r.source_work_id,
          r.target_work_id,
          r.relation_type,
          r.effective_date,
          recordedAt,
        );
      }
    });

    return {
      snapshots_recorded: snapshots.length,
      works_recorded: works.length,
      sources_recorded: sources.length,
      recorded_at: recordedAt,
    };
  }

  /**
   * Compares current snapshots, work fragment counts/digests, and source capability/gate
   * metadata against the SQLite baseline.
   */
  public detectSnapshotDrift(overrides: SnapshotDriftOverrides = {}): DriftReport {
    const entries: DriftEntry[] = [];

    // 1. Snapshot SHA-256 comparison
    const snapBaselines = this.db.db
      .prepare("SELECT * FROM ops_drift_snapshot_baselines")
      .all() as unknown as SnapshotBaselineRow[];
    const snapById = new Map(snapBaselines.map((b) => [b.snapshot_id, b]));
    const snapByRef = new Map(
      snapBaselines.map((b) => [`${b.source_id}::${b.storage_ref}`, b]),
    );

    const currentSnapshots = overrides.snapshots ?? this.queryCurrentSnapshots();
    for (const snap of currentSnapshots) {
      const baseline =
        snapById.get(snap.snapshot_id) ??
        snapByRef.get(`${snap.source_id}::${snap.storage_ref}`);

      if (!baseline) {
        entries.push({
          entity_kind: "snapshot",
          entity_id: snap.snapshot_id,
          source_id: snap.source_id,
          classification: "missing_baseline",
          expected_sha256: null,
          actual_sha256: snap.sha256,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: null,
          actual_gate: null,
          detail: `No recorded baseline for snapshot ${snap.snapshot_id} (${snap.storage_ref}).`,
        });
        continue;
      }

      if (baseline.sha256 !== snap.sha256 || baseline.byte_length !== snap.byte_length) {
        entries.push({
          entity_kind: "snapshot",
          entity_id: snap.snapshot_id,
          source_id: snap.source_id,
          classification: "content_changed",
          expected_sha256: baseline.sha256,
          actual_sha256: snap.sha256,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: null,
          actual_gate: null,
          detail: `Snapshot SHA-256 or byte length changed for ${snap.storage_ref}: expected ${baseline.sha256.slice(0, 12)} (${baseline.byte_length}B), observed ${snap.sha256.slice(0, 12)} (${snap.byte_length}B).`,
        });
      } else {
        entries.push({
          entity_kind: "snapshot",
          entity_id: snap.snapshot_id,
          source_id: snap.source_id,
          classification: "unchanged",
          expected_sha256: baseline.sha256,
          actual_sha256: snap.sha256,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: null,
          actual_gate: null,
          detail: `Snapshot ${snap.storage_ref} matches baseline SHA-256.`,
        });
      }
    }

    // 2. Per-work fragment count & content digest comparison
    const workBaselines = this.db.db
      .prepare("SELECT * FROM ops_drift_work_baselines")
      .all() as unknown as WorkBaselineRow[];
    const workById = new Map(workBaselines.map((w) => [w.work_id, w]));

    const currentWorks = this.queryCurrentWorkDigests();
    for (const work of currentWorks) {
      const baseline = workById.get(work.work_id);
      if (!baseline) {
        entries.push({
          entity_kind: "work",
          entity_id: work.work_id,
          source_id: work.source_id,
          classification: "missing_baseline",
          expected_sha256: null,
          actual_sha256: work.content_digest,
          expected_fragment_count: null,
          actual_fragment_count: work.fragment_count,
          expected_gate: null,
          actual_gate: null,
          detail: `No recorded baseline for work ${work.work_id} (${work.fragment_count} fragments).`,
        });
        continue;
      }

      if (
        baseline.fragment_count !== work.fragment_count ||
        baseline.content_digest !== work.content_digest
      ) {
        entries.push({
          entity_kind: "work",
          entity_id: work.work_id,
          source_id: work.source_id,
          classification: "content_changed",
          expected_sha256: baseline.content_digest,
          actual_sha256: work.content_digest,
          expected_fragment_count: baseline.fragment_count,
          actual_fragment_count: work.fragment_count,
          expected_gate: null,
          actual_gate: null,
          detail: `Work ${work.work_id} fragment count or digest drifted: baseline=${baseline.fragment_count} fragments, observed=${work.fragment_count} fragments.`,
        });
      } else {
        entries.push({
          entity_kind: "work",
          entity_id: work.work_id,
          source_id: work.source_id,
          classification: "unchanged",
          expected_sha256: baseline.content_digest,
          actual_sha256: work.content_digest,
          expected_fragment_count: baseline.fragment_count,
          actual_fragment_count: work.fragment_count,
          expected_gate: null,
          actual_gate: null,
          detail: `Work ${work.work_id} matches baseline (${work.fragment_count} fragments).`,
        });
      }
    }

    // 3. Source lifecycle/gate/capability comparison
    const srcBaselines = this.db.db
      .prepare("SELECT * FROM ops_drift_source_baselines")
      .all() as unknown as SourceBaselineRow[];
    const srcById = new Map(srcBaselines.map((s) => [s.source_id, s]));

    const currentSources = overrides.sources ?? this.db.getSources();
    for (const src of currentSources) {
      const baseline = srcById.get(src.source_id);
      const currentCapsSha = stableJsonSha256(src.capabilities);
      if (!baseline) {
        entries.push({
          entity_kind: "source",
          entity_id: src.source_id,
          source_id: src.source_id,
          classification: "missing_baseline",
          expected_sha256: null,
          actual_sha256: currentCapsSha,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: null,
          actual_gate: src.operational_ingestion_gate,
          detail: `No recorded capability/gate baseline for source ${src.source_id}.`,
        });
        continue;
      }

      if (
        baseline.operational_ingestion_gate !== src.operational_ingestion_gate ||
        baseline.lifecycle_status !== src.lifecycle_status ||
        baseline.history_mode !== src.capabilities.history_mode
      ) {
        entries.push({
          entity_kind: "source",
          entity_id: src.source_id,
          source_id: src.source_id,
          classification: "gate_changed",
          expected_sha256: baseline.capabilities_sha256,
          actual_sha256: currentCapsSha,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: `${baseline.lifecycle_status}|${baseline.operational_ingestion_gate}|${baseline.history_mode}`,
          actual_gate: `${src.lifecycle_status}|${src.operational_ingestion_gate}|${src.capabilities.history_mode}`,
          detail: `Source ${src.source_id} gate/lifecycle/history_mode changed from (${baseline.lifecycle_status}, ${baseline.operational_ingestion_gate}, ${baseline.history_mode}) to (${src.lifecycle_status}, ${src.operational_ingestion_gate}, ${src.capabilities.history_mode}).`,
        });
      } else if (baseline.capabilities_sha256 !== currentCapsSha) {
        entries.push({
          entity_kind: "source",
          entity_id: src.source_id,
          source_id: src.source_id,
          classification: "content_changed",
          expected_sha256: baseline.capabilities_sha256,
          actual_sha256: currentCapsSha,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: baseline.operational_ingestion_gate,
          actual_gate: src.operational_ingestion_gate,
          detail: `Source ${src.source_id} capability metadata digest changed.`,
        });
      } else {
        entries.push({
          entity_kind: "source",
          entity_id: src.source_id,
          source_id: src.source_id,
          classification: "unchanged",
          expected_sha256: baseline.capabilities_sha256,
          actual_sha256: currentCapsSha,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: baseline.operational_ingestion_gate,
          actual_gate: src.operational_ingestion_gate,
          detail: `Source ${src.source_id} capabilities and compliance gate match baseline.`,
        });
      }
    }

    return buildReport(entries);
  }

  /**
   * Verifies fixture files on disk against PROVENANCE.json SHA-256 digests and byte lengths,
   * cross-checking against SQLite `acquisition_snapshots` when recorded.
   */
  public verifyProvenanceManifests(options: ProvenanceVerifyOptions = {}): DriftReport {
    const workspaceRoot = options.workspaceRoot ?? process.cwd();
    const manifestPaths = options.manifestPaths ?? [
      path.join(workspaceRoot, "data/fixtures/cn/PROVENANCE.json"),
      path.join(workspaceRoot, "data/fixtures/global/PROVENANCE.json"),
      path.join(workspaceRoot, "data/fixtures/regional/PROVENANCE.json"),
      path.join(workspaceRoot, "data/fixtures/regional-wave2/PROVENANCE.json"),
    ];

    const dbSnaps = this.queryCurrentSnapshots();
    const dbSnapByStorageRef = new Map(dbSnaps.map((s) => [s.storage_ref, s]));

    const entries: DriftEntry[] = [];

    for (const manifestPath of manifestPaths) {
      if (!fs.existsSync(manifestPath)) {
        entries.push({
          entity_kind: "provenance_fixture",
          entity_id: manifestPath,
          source_id: "PROVENANCE_MANIFEST",
          classification: "provenance_mismatch",
          expected_sha256: null,
          actual_sha256: null,
          expected_fragment_count: null,
          actual_fragment_count: null,
          expected_gate: null,
          actual_gate: null,
          detail: `PROVENANCE manifest file not found at ${manifestPath}.`,
        });
        continue;
      }

      const items = parseProvenanceManifest(manifestPath);
      for (const item of items) {
        const fileAbs = path.isAbsolute(item.relative_path)
          ? item.relative_path
          : path.join(workspaceRoot, item.relative_path);

        if (!fs.existsSync(fileAbs)) {
          entries.push({
            entity_kind: "provenance_fixture",
            entity_id: item.fixture_id,
            source_id: item.source_id,
            classification: "provenance_mismatch",
            expected_sha256: item.expected_sha256,
            actual_sha256: null,
            expected_fragment_count: null,
            actual_fragment_count: null,
            expected_gate: null,
            actual_gate: null,
            detail: `Fixture file missing on disk: ${item.relative_path}`,
          });
          continue;
        }

        const buf = fs.readFileSync(fileAbs);
        const actualSha = sha256Hex(buf);
        const bytesMismatch =
          item.expected_bytes !== null && buf.byteLength !== item.expected_bytes;
        const shaMismatch = actualSha !== item.expected_sha256;
        const dbSnap = dbSnapByStorageRef.get(item.relative_path);
        const dbShaMismatch = Boolean(dbSnap && dbSnap.sha256 !== actualSha);

        if (shaMismatch || bytesMismatch || dbShaMismatch) {
          const reasons: string[] = [];
          if (shaMismatch) {
            reasons.push(
              `manifest sha256=${item.expected_sha256.slice(0, 12)} != disk sha256=${actualSha.slice(0, 12)}`,
            );
          }
          if (bytesMismatch) {
            reasons.push(
              `manifest bytes=${item.expected_bytes} != disk bytes=${buf.byteLength}`,
            );
          }
          if (dbShaMismatch && dbSnap) {
            reasons.push(
              `db snapshot sha256=${dbSnap.sha256.slice(0, 12)} != disk sha256=${actualSha.slice(0, 12)}`,
            );
          }

          entries.push({
            entity_kind: "provenance_fixture",
            entity_id: item.fixture_id,
            source_id: item.source_id,
            classification: "provenance_mismatch",
            expected_sha256: item.expected_sha256,
            actual_sha256: actualSha,
            expected_fragment_count: null,
            actual_fragment_count: null,
            expected_gate: null,
            actual_gate: null,
            detail: `Provenance mismatch for ${item.relative_path}: ${reasons.join("; ")}.`,
          });
        } else {
          entries.push({
            entity_kind: "provenance_fixture",
            entity_id: item.fixture_id,
            source_id: item.source_id,
            classification: "unchanged",
            expected_sha256: item.expected_sha256,
            actual_sha256: actualSha,
            expected_fragment_count: null,
            actual_fragment_count: null,
            expected_gate: null,
            actual_gate: null,
            detail: `Fixture ${item.relative_path} verified against PROVENANCE.json SHA-256.`,
          });
        }
      }
    }

    return buildReport(entries);
  }

  /**
   * Runs both SQLite baseline drift detection and PROVENANCE.json integrity verification,
   * returning a unified DriftReport.
   */
  public runFullAudit(
    options: SnapshotDriftOverrides & ProvenanceVerifyOptions = {},
  ): DriftReport {
    const snapReport = this.detectSnapshotDrift({
      snapshots: options.snapshots,
      sources: options.sources,
    });
    const provReport = this.verifyProvenanceManifests({
      workspaceRoot: options.workspaceRoot,
      manifestPaths: options.manifestPaths,
    });
    return buildReport([...snapReport.entries, ...provReport.entries]);
  }
}
