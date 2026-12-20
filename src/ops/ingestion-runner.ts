import { randomUUID } from "node:crypto";
import type {
  AdapterSearchItem,
  AdapterSearchQuery,
  ComplianceGateStatus,
  SourceAdapter,
} from "../contracts/index.js";
import { type LegalDatabase, deterministicId } from "../storage/database.js";
import type { SearchAdapter } from "../storage/search-adapter.js";

export type IngestionJobStatus =
  | "running"
  | "completed"
  | "cancelled"
  | "failed"
  | "skipped";

export type IngestionRunMode = "live" | "fixture" | "authorized";

export type IngestionResultCode =
  | "COMPLETED"
  | "CANCELLED"
  | "FAILED"
  | "COMPLIANCE_GATE_SKIPPED";

export interface IngestionCheckpointRecord {
  job_id: string;
  source_id: string;
  mode: IngestionRunMode;
  status: IngestionJobStatus;
  cursor: string | null;
  processed_items: number;
  skipped_reason: string | null;
  started_at: string;
  updated_at: string;
  error_message: string | null;
}

export interface IngestionPage {
  items: AdapterSearchItem[];
  nextCursor: string | null;
}

export interface IngestionRunOptions {
  adapter: SourceAdapter;
  mode?: IngestionRunMode;
  /** Optional explicit job ID for deterministic tracking. */
  jobId?: string;
  /** Resume a previously cancelled or failed job from its SQLite checkpoint. */
  resumeJobId?: string;
  /** Paginated item fetcher driven by the runner's persisted cursor. */
  fetchPage?: (cursor: string | null, signal: AbortSignal) => Promise<IngestionPage>;
  /** Adapter search queries to execute sequentially when fetchPage is omitted. */
  queries?: AdapterSearchQuery[];
  /** Pre-fetched items to ingest in checkpointed pages when fetchPage/queries are omitted. */
  items?: AdapterSearchItem[];
  /** Page size when chunking `items` (default: 10). */
  pageSize?: number;
  /** Optional AbortSignal for cancellation-safe interruption. */
  signal?: AbortSignal;
  /** Optional callback invoked after each committed item (useful for deterministic testing/hooks). */
  onItemCommitted?: (item: AdapterSearchItem, processedCount: number) => void;
}

export interface IngestionRunResult {
  job: IngestionCheckpointRecord;
  code: IngestionResultCode;
  skipped: boolean;
  skipped_reason: string | null;
  cancelled: boolean;
  persisted_this_run: number;
  compliance_gate: ComplianceGateStatus;
}

export class IngestionDuplicateError extends Error {
  public readonly code = "IN_FLIGHT_DUPLICATE_BLOCKED";
  public readonly sourceId: string;
  public readonly existingJobId: string | null;

  constructor(sourceId: string, existingJobId: string | null = null) {
    super(
      `Concurrent ingestion blocked for source "${sourceId}" (${existingJobId ? `active job ${existingJobId}` : "in-flight lock held"}).`,
    );
    this.name = "IngestionDuplicateError";
    this.sourceId = sourceId;
    this.existingJobId = existingJobId;
  }
}

function isGateBlockedForLive(adapter: SourceAdapter, gate: ComplianceGateStatus): boolean {
  const caps = adapter.capabilities();
  if (!gate.live_requests_allowed) return true;
  if (gate.gate === "restricted_by_robots_txt") return true;
  if (gate.gate === "blocked_by_authentication") return true;
  if (gate.gate === "blocked_by_authentication_and_database_copyright") return true;
  if (caps.lifecycle_status === "access_blocked") return true;
  return false;
}

function isAbortSignalError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error) {
    if (err.name === "AbortError") return true;
    const code = (err as { code?: unknown }).code;
    if (code === "ABORT_ERR" || code === "OPERATION_CANCELLED") return true;
  }
  return false;
}

/**
 * Resumable, idempotent, cancellation-safe ingestion coordinator backed by SQLite
 * (`ops_ingestion_checkpoints`) with strict per-source duplicate blocking and
 * adapter `complianceGate()` enforcement.
 */
export class ResumableIngestionRunner {
  private readonly db: LegalDatabase;
  private readonly searchAdapter: SearchAdapter | null;
  private readonly activeSources = new Set<string>();

  constructor(db: LegalDatabase, searchAdapter?: SearchAdapter) {
    this.db = db;
    this.searchAdapter = searchAdapter ?? null;
    this.ensureSchema();
  }

  public ensureSchema(): void {
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS ops_ingestion_checkpoints (
        job_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'live',
        status TEXT NOT NULL,
        cursor TEXT,
        processed_items INTEGER NOT NULL DEFAULT 0,
        skipped_reason TEXT,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        error_message TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_ops_ingestion_source_status
        ON ops_ingestion_checkpoints(source_id, status, updated_at);
    `);
  }

  public isSourceRunning(sourceId: string): boolean {
    if (this.activeSources.has(sourceId)) return true;
    const row = this.db.db
      .prepare(
        "SELECT job_id FROM ops_ingestion_checkpoints WHERE source_id = ? AND status = 'running' LIMIT 1",
      )
      .get(sourceId) as { job_id: string } | undefined;
    return Boolean(row);
  }

  public getJob(jobId: string): IngestionCheckpointRecord | null {
    const row = this.db.db
      .prepare("SELECT * FROM ops_ingestion_checkpoints WHERE job_id = ?")
      .get(jobId) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  public listJobs(sourceId?: string): IngestionCheckpointRecord[] {
    const rows = sourceId
      ? (this.db.db
          .prepare(
            "SELECT * FROM ops_ingestion_checkpoints WHERE source_id = ? ORDER BY started_at DESC, job_id DESC",
          )
          .all(sourceId) as Array<Record<string, unknown>>)
      : (this.db.db
          .prepare("SELECT * FROM ops_ingestion_checkpoints ORDER BY started_at DESC, job_id DESC")
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapRow(r));
  }

  private mapRow(row: Record<string, unknown>): IngestionCheckpointRecord {
    return {
      job_id: String(row.job_id),
      source_id: String(row.source_id),
      mode: String(row.mode) as IngestionRunMode,
      status: String(row.status) as IngestionJobStatus,
      cursor: row.cursor !== null && row.cursor !== undefined ? String(row.cursor) : null,
      processed_items: Number(row.processed_items),
      skipped_reason:
        row.skipped_reason !== null && row.skipped_reason !== undefined
          ? String(row.skipped_reason)
          : null,
      started_at: String(row.started_at),
      updated_at: String(row.updated_at),
      error_message:
        row.error_message !== null && row.error_message !== undefined
          ? String(row.error_message)
          : null,
    };
  }

  private upsertCheckpoint(record: IngestionCheckpointRecord): void {
    this.db.db
      .prepare(
        `INSERT INTO ops_ingestion_checkpoints (
          job_id, source_id, mode, status, cursor, processed_items,
          skipped_reason, started_at, updated_at, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
          mode = excluded.mode,
          status = excluded.status,
          cursor = excluded.cursor,
          processed_items = excluded.processed_items,
          skipped_reason = excluded.skipped_reason,
          updated_at = excluded.updated_at,
          error_message = excluded.error_message`,
      )
      .run(
        record.job_id,
        record.source_id,
        record.mode,
        record.status,
        record.cursor,
        record.processed_items,
        record.skipped_reason,
        record.started_at,
        record.updated_at,
        record.error_message,
      );
  }

  private ensureJurisdictionExists(jurisdictionId: string): void {
    const existing = this.db.db
      .prepare("SELECT jurisdiction_id FROM jurisdictions WHERE jurisdiction_id = ?")
      .get(jurisdictionId) as { jurisdiction_id: string } | undefined;
    if (existing) return;

    this.db.upsertJurisdiction({
      jurisdiction_id: jurisdictionId,
      canonical_name: jurisdictionId,
      scope_kind: "national",
      parent_jurisdiction_id: null,
      territorial_reach: jurisdictionId,
      historical_names: [],
      aliases: [],
      iso_code_optional: null,
    });
  }

  private persistItemIdempotently(
    adapter: SourceAdapter,
    item: AdapterSearchItem,
    checkpoint: IngestionCheckpointRecord,
  ): void {
    const workId =
      item.work.work_id ||
      deterministicId("work", item.work.source_id, item.work.canonical_title);
    const versionId =
      item.version.version_id ||
      deterministicId("ver", workId, item.version.publisher_version_id ?? item.version.version_label ?? "latest");
    const renditionId =
      item.rendition.rendition_id ||
      deterministicId("ren", versionId, item.rendition.language, item.rendition.rendition_kind);
    const fragmentId =
      item.fragment.fragment_id ||
      deterministicId("frag", renditionId, item.fragment.anchor, String(item.fragment.sequence_index));
    const snapshotId =
      item.snapshot.snapshot_id ||
      deterministicId("snap", item.snapshot.source_id, item.snapshot.source_url, item.snapshot.sha256);

    this.db.transaction(() => {
      this.ensureJurisdictionExists(item.work.jurisdiction_id);
      this.db.upsertSource(adapter.capabilities());

      this.db.upsertSnapshot({
        ...item.snapshot,
        snapshot_id: snapshotId,
      });

      this.db.upsertWork({
        ...item.work,
        work_id: workId,
      });

      this.db.upsertVersion({
        ...item.version,
        version_id: versionId,
        work_id: workId,
      });

      this.db.upsertRendition({
        ...item.rendition,
        rendition_id: renditionId,
        version_id: versionId,
      });

      this.db.upsertFragment({
        ...item.fragment,
        fragment_id: fragmentId,
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
      });

      if (this.searchAdapter) {
        this.searchAdapter.indexFragment(fragmentId);
      }

      this.upsertCheckpoint(checkpoint);
    });
  }

  private createPageFetcher(
    options: IngestionRunOptions,
  ): (cursor: string | null, signal: AbortSignal) => Promise<IngestionPage> {
    if (options.fetchPage) {
      return options.fetchPage;
    }

    if (options.items) {
      const items = options.items;
      const pageSize = Math.max(1, options.pageSize ?? 10);
      return async (cursor) => {
        const offset = cursor ? Number.parseInt(cursor, 10) : 0;
        const safeOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0;
        const slice = items.slice(safeOffset, safeOffset + pageSize);
        const nextOffset = safeOffset + slice.length;
        return {
          items: slice,
          nextCursor: nextOffset < items.length ? String(nextOffset) : null,
        };
      };
    }

    const queries = options.queries ?? [{ query: "*", limit: 25 }];
    return async (cursor, signal) => {
      let queryIndex = 0;
      let adapterCursor: string | undefined;

      if (cursor) {
        const parsed = JSON.parse(cursor) as { q: number; c?: string };
        queryIndex = parsed.q;
        adapterCursor = parsed.c;
      }

      if (queryIndex >= queries.length) {
        return { items: [], nextCursor: null };
      }

      const currentQuery = queries[queryIndex]!;
      const res = await options.adapter.search(
        {
          ...currentQuery,
          cursor: adapterCursor,
        },
        signal,
      );

      let nextCursor: string | null = null;
      if (res.next_cursor) {
        nextCursor = JSON.stringify({ q: queryIndex, c: res.next_cursor });
      } else if (queryIndex + 1 < queries.length) {
        nextCursor = JSON.stringify({ q: queryIndex + 1 });
      }

      return {
        items: res.items,
        nextCursor,
      };
    };
  }

  public async ingest(options: IngestionRunOptions): Promise<IngestionRunResult> {
    const sourceId = options.adapter.sourceId;
    const mode: IngestionRunMode = options.mode ?? "live";
    const gate = options.adapter.complianceGate();
    const now = new Date().toISOString();

    // 1. Compliance gate enforcement BEFORE taking live ingestion actions
    if (mode === "live" && isGateBlockedForLive(options.adapter, gate)) {
      const skippedJob: IngestionCheckpointRecord = {
        job_id: options.jobId ?? `ing_${sourceId}_${randomUUID().slice(0, 8)}`,
        source_id: sourceId,
        mode,
        status: "skipped",
        cursor: null,
        processed_items: 0,
        skipped_reason: `Live ingestion refused (${gate.gate}): ${gate.reason}`,
        started_at: now,
        updated_at: now,
        error_message: null,
      };
      this.upsertCheckpoint(skippedJob);
      return {
        job: skippedJob,
        code: "COMPLIANCE_GATE_SKIPPED",
        skipped: true,
        skipped_reason: skippedJob.skipped_reason,
        cancelled: false,
        persisted_this_run: 0,
        compliance_gate: gate,
      };
    }

    if (mode === "fixture" && !gate.fixture_fallback_allowed) {
      const skippedJob: IngestionCheckpointRecord = {
        job_id: options.jobId ?? `ing_${sourceId}_${randomUUID().slice(0, 8)}`,
        source_id: sourceId,
        mode,
        status: "skipped",
        cursor: null,
        processed_items: 0,
        skipped_reason: `Fixture ingestion refused (${gate.gate}): ${gate.reason}`,
        started_at: now,
        updated_at: now,
        error_message: null,
      };
      this.upsertCheckpoint(skippedJob);
      return {
        job: skippedJob,
        code: "COMPLIANCE_GATE_SKIPPED",
        skipped: true,
        skipped_reason: skippedJob.skipped_reason,
        cancelled: false,
        persisted_this_run: 0,
        compliance_gate: gate,
      };
    }

    // 2. Duplicate prevention (in-memory lock + SQLite running-job guard)
    if (this.activeSources.has(sourceId)) {
      const runningRow = this.db.db
        .prepare(
          "SELECT job_id FROM ops_ingestion_checkpoints WHERE source_id = ? AND status = 'running' LIMIT 1",
        )
        .get(sourceId) as { job_id: string } | undefined;
      throw new IngestionDuplicateError(sourceId, runningRow?.job_id ?? null);
    }

    const existingRunning = this.db.db
      .prepare(
        "SELECT job_id FROM ops_ingestion_checkpoints WHERE source_id = ? AND status = 'running' LIMIT 1",
      )
      .get(sourceId) as { job_id: string } | undefined;

    if (existingRunning && existingRunning.job_id !== options.resumeJobId) {
      throw new IngestionDuplicateError(sourceId, existingRunning.job_id);
    }

    // 3. Initialize or load checkpoint record
    let checkpoint: IngestionCheckpointRecord;
    if (options.resumeJobId) {
      const existing = this.getJob(options.resumeJobId);
      if (!existing) {
        throw new Error(`Cannot resume unknown ingestion job "${options.resumeJobId}"`);
      }
      if (existing.source_id !== sourceId) {
        throw new Error(
          `Resume job "${options.resumeJobId}" belongs to source "${existing.source_id}", not "${sourceId}"`,
        );
      }
      if (existing.status === "completed") {
        return {
          job: existing,
          code: "COMPLETED",
          skipped: false,
          skipped_reason: null,
          cancelled: false,
          persisted_this_run: 0,
          compliance_gate: gate,
        };
      }
      checkpoint = {
        ...existing,
        mode,
        status: "running",
        updated_at: now,
        error_message: null,
      };
    } else {
      checkpoint = {
        job_id: options.jobId ?? `ing_${sourceId}_${randomUUID().slice(0, 8)}`,
        source_id: sourceId,
        mode,
        status: "running",
        cursor: null,
        processed_items: 0,
        skipped_reason: null,
        started_at: now,
        updated_at: now,
        error_message: null,
      };
    }

    this.activeSources.add(sourceId);
    this.upsertCheckpoint(checkpoint);

    const internalController = new AbortController();
    const forwardAbort = () => {
      internalController.abort(options.signal?.reason);
    };
    if (options.signal) {
      if (options.signal.aborted) {
        forwardAbort();
      } else {
        options.signal.addEventListener("abort", forwardAbort, { once: true });
      }
    }

    const fetchPage = this.createPageFetcher(options);
    let persistedThisRun = 0;

    try {
      while (true) {
        if (internalController.signal.aborted) {
          checkpoint = {
            ...checkpoint,
            status: "cancelled",
            updated_at: new Date().toISOString(),
            error_message: "Cancelled via AbortSignal before next page",
          };
          this.upsertCheckpoint(checkpoint);
          return {
            job: checkpoint,
            code: "CANCELLED",
            skipped: false,
            skipped_reason: null,
            cancelled: true,
            persisted_this_run: persistedThisRun,
            compliance_gate: gate,
          };
        }

        const page = await fetchPage(checkpoint.cursor, internalController.signal);

        for (let idx = 0; idx < page.items.length; idx++) {
          if (internalController.signal.aborted) {
            checkpoint = {
              ...checkpoint,
              status: "cancelled",
              updated_at: new Date().toISOString(),
              error_message: "Cancelled via AbortSignal mid-page",
            };
            this.upsertCheckpoint(checkpoint);
            return {
              job: checkpoint,
              code: "CANCELLED",
              skipped: false,
              skipped_reason: null,
              cancelled: true,
              persisted_this_run: persistedThisRun,
              compliance_gate: gate,
            };
          }

          const item = page.items[idx]!;
          const isLastInPage = idx === page.items.length - 1;
          // If chunking static items, advance numeric offset per item for exact item-level resume;
          // otherwise advance cursor cleanly on page completion while preserving item idempotency.
          let nextCursorForItem = checkpoint.cursor;
          if (options.items) {
            const baseOffset = checkpoint.cursor ? Number.parseInt(checkpoint.cursor, 10) : 0;
            const currentOffset = (Number.isFinite(baseOffset) ? baseOffset : 0) + 1;
            nextCursorForItem = currentOffset < options.items.length ? String(currentOffset) : null;
          } else if (isLastInPage) {
            nextCursorForItem = page.nextCursor;
          }

          checkpoint = {
            ...checkpoint,
            cursor: nextCursorForItem,
            processed_items: checkpoint.processed_items + 1,
            updated_at: new Date().toISOString(),
          };

          this.persistItemIdempotently(options.adapter, item, checkpoint);
          persistedThisRun += 1;
          options.onItemCommitted?.(item, checkpoint.processed_items);
        }

        // Advance cursor even for empty pages so pagination always terminates cleanly
        if (page.items.length === 0) {
          checkpoint = {
            ...checkpoint,
            cursor: page.nextCursor,
            updated_at: new Date().toISOString(),
          };
          this.upsertCheckpoint(checkpoint);
        }

        if (page.nextCursor === null || (options.items && checkpoint.cursor === null)) {
          break;
        }
      }

      checkpoint = {
        ...checkpoint,
        status: "completed",
        cursor: null,
        updated_at: new Date().toISOString(),
        error_message: null,
      };
      this.upsertCheckpoint(checkpoint);

      return {
        job: checkpoint,
        code: "COMPLETED",
        skipped: false,
        skipped_reason: null,
        cancelled: false,
        persisted_this_run: persistedThisRun,
        compliance_gate: gate,
      };
    } catch (err) {
      if (isAbortSignalError(err, options.signal) || internalController.signal.aborted) {
        checkpoint = {
          ...checkpoint,
          status: "cancelled",
          updated_at: new Date().toISOString(),
          error_message:
            err instanceof Error ? err.message : "Cancelled via AbortSignal",
        };
        this.upsertCheckpoint(checkpoint);
        return {
          job: checkpoint,
          code: "CANCELLED",
          skipped: false,
          skipped_reason: null,
          cancelled: true,
          persisted_this_run: persistedThisRun,
          compliance_gate: gate,
        };
      }

      checkpoint = {
        ...checkpoint,
        status: "failed",
        updated_at: new Date().toISOString(),
        error_message: err instanceof Error ? err.message : String(err),
      };
      this.upsertCheckpoint(checkpoint);

      return {
        job: checkpoint,
        code: "FAILED",
        skipped: false,
        skipped_reason: null,
        cancelled: false,
        persisted_this_run: persistedThisRun,
        compliance_gate: gate,
      };
    } finally {
      options.signal?.removeEventListener("abort", forwardAbort);
      this.activeSources.delete(sourceId);
    }
  }
}
