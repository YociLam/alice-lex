import {
  type AuthorityLevel,
  AuthorityLevelSchema,
  type CitationRelationType,
  CitationRelationTypeSchema,
  type OperationalIngestionGate,
  OperationalIngestionGateSchema,
  type VersionStatus,
  VersionStatusSchema,
  type WikiCitation,
  WikiCitationSchema,
  type WikiClaimType,
  WikiClaimTypeSchema,
  type WikiPage,
  type WikiPageKind,
  WikiPageKindSchema,
  WikiPageSchema,
  type WikiPageStatus as StorageWikiPageStatus,
  type WorkspaceScope,
  WorkspaceScopeSchema,
} from "../contracts/index.js";
import { compareQuotation } from "../core/verification.js";
import { type LegalDatabase, sha256Hex } from "../storage/database.js";
import type { CorpusEpochChangeEvent } from "../storage/online-corpus.js";
import type { DriftReport } from "./drift-detector.js";
import {
  type CorpusChangeEvent,
  type FragmentPinDelta,
  type NewEnactmentEvent,
  type NewRelationEdge,
  type ProspectiveCommencement,
  type SourceGateChange,
  type VersionStatusChange,
  type WikiClaimAnchor,
  type WikiInvalidationDecision,
  type WikiPageMetadata,
  evaluateWikiInvalidation,
  isIsoCivilDate,
} from "./wiki-dependencies.js";

// ---------------------------------------------------------------------------
// Dedicated WikiStore Error Classes
// ---------------------------------------------------------------------------

export class WikiQuoteVerificationError extends Error {
  public readonly code = "WIKI_QUOTE_VERIFICATION_FAILED" as const;
  public readonly claimId: string;
  public readonly fragmentId: string;
  public readonly matchKind: "mismatch" | "missing_fragment" | "empty_quote";

  constructor(
    claimId: string,
    fragmentId: string,
    matchKind: "mismatch" | "missing_fragment" | "empty_quote",
    detail: string,
  ) {
    super(
      `Wiki statutory_quote verification failed for claim "${claimId}" (fragment "${fragmentId}"): ${detail}`,
    );
    this.name = "WikiQuoteVerificationError";
    this.claimId = claimId;
    this.fragmentId = fragmentId;
    this.matchKind = matchKind;
  }
}

export class WikiAuthorityError extends Error {
  public readonly code = "WIKI_AUTHORITY_VIOLATION" as const;
  constructor(message: string) {
    super(message);
    this.name = "WikiAuthorityError";
  }
}

// ---------------------------------------------------------------------------
// WikiStore Public Input / Output Types
// ---------------------------------------------------------------------------

export interface WikiCitationInput {
  claim_id: string;
  claim_type?: WikiClaimType;
  work_id: string;
  version_id: string;
  fragment_id: string;
  /** Required for `claim_type === "statutory_quote"`; verified via `compareQuotation()`. */
  quoted_text?: string;
  anchored_snapshot_hash?: string;
  anchored_content_sha256?: string | null;
  anchored_version_status?: VersionStatus;
  note?: string | null;
}

export interface UpsertWikiPageInput {
  workspace_scope?: WorkspaceScope;
  slug: string;
  title: string;
  page_kind?: WikiPageKind;
  jurisdictions?: string[];
  topic_tags?: string[];
  watched_jurisdictions?: string[];
  watched_topics?: string[];
  valid_as_of_date?: string | null;
  markdown_body: string;
  /** Strictly enforced to be `"generated_explanation"` (never authoritative statutory text). */
  text_authority?: string;
  verified_epoch?: number;
  citations?: WikiCitationInput[];
}

export interface GetWikiPageOptions {
  /**
   * When false (default), stale pages (`status === "stale_needs_reverification"`)
   * suppress `markdown_body` (returned as `""`) and surface `stale_reason` plus `anchored_pins`.
   */
  includeStaleBody?: boolean;
}

export interface WikiPageReadResult {
  page: WikiPage;
  body_suppressed: boolean;
  stale_reason: string | null;
  anchored_pins: WikiCitation[];
}

export interface WikiInvalidationReport {
  evaluated_pages: number;
  invalidated_pages: number;
  decisions: WikiInvalidationDecision[];
}

export interface ApplyEpochChangeOptions {
  currentCivilDate?: string;
  workspaceScope?: WorkspaceScope;
  isRollback?: boolean;
  rollbackToEpoch?: number;
  beforeAfterPins?: FragmentPinDelta[];
  statusChanges?: VersionStatusChange[];
  gateChanges?: SourceGateChange[];
  newRelationEdges?: NewRelationEdge[];
  prospectiveCommencements?: ProspectiveCommencement[];
  newEnactments?: NewEnactmentEvent[];
}

export interface WikiStoreOptions {
  clock?: () => Date;
  /** Optional text resolver for remote-only fragments already hydrated outside SQLite. */
  resolveFragmentText?: (fragmentId: string) => string | null;
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

const SAFE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validateSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed || !SAFE_SLUG_RE.test(trimmed) || trimmed.includes("..")) {
    throw new WikiAuthorityError(
      `Invalid wiki slug "${slug}": must match ${SAFE_SLUG_RE.source} and contain no path traversal.`,
    );
  }
  return trimmed;
}

function isFullCorpusChangeEvent(
  value: CorpusEpochChangeEvent | CorpusChangeEvent,
): value is CorpusChangeEvent {
  return (
    "changed_fragment_ids" in value &&
    "before_after_pins" in value &&
    "current_civil_date" in value
  );
}

function parseGateFromDriftField(raw: string | null): OperationalIngestionGate | undefined {
  if (!raw) return undefined;
  const parts = raw.split("|");
  const candidate = parts.length >= 2 ? parts[1]! : parts[0]!;
  const parsed = OperationalIngestionGateSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
  } catch {
    return [];
  }
}

function normalizeIsoCivilDate(input: string | undefined, clock: () => Date): string {
  const candidate = input ?? clock().toISOString().slice(0, 10);
  if (!isIsoCivilDate(candidate)) {
    throw new Error(`Invalid ISO civil date (expected YYYY-MM-DD): "${candidate}"`);
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// Persistent SQLite Layer-3 WikiStore
// ---------------------------------------------------------------------------

export class WikiStore {
  private readonly db: LegalDatabase;
  private readonly clock: () => Date;
  private readonly resolveFragmentText?: (fragmentId: string) => string | null;
  private savepointSeq = 0;

  constructor(db: LegalDatabase, options: WikiStoreOptions = {}) {
    this.db = db;
    this.clock = options.clock ?? (() => new Date());
    this.resolveFragmentText = options.resolveFragmentText;
  }

  /**
   * Executes `fn` atomically via SQLite SAVEPOINT, which commits atomically both
   * standalone and when nested inside an outer transaction (e.g. OnlineCorpusClient.onEpochChanged).
   */
  private runAtomic<T>(fn: () => T): T {
    this.savepointSeq += 1;
    const sp = `sp_wiki_${this.savepointSeq}`;
    this.db.db.exec(`SAVEPOINT ${sp};`);
    try {
      const result = fn();
      this.db.db.exec(`RELEASE SAVEPOINT ${sp};`);
      return result;
    } catch (err) {
      try {
        this.db.db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
        this.db.db.exec(`RELEASE SAVEPOINT ${sp};`);
      } catch {
        // Ignore secondary rollback error
      }
      throw err;
    }
  }

  private getCurrentEpoch(): number {
    const state = this.db.getCorpusSyncState();
    return state?.corpus_epoch ?? 0;
  }

  private getDriftEvaluationEpoch(): number {
    const state = this.db.getCorpusSyncState();
    if (state !== null) {
      return state.corpus_epoch;
    }
    // In local-only mode without an active online corpus_sync_state record,
    // drift checks must not fabricate a spurious epoch rollback to 0.
    const row = this.db.db
      .prepare(
        "SELECT COALESCE(MAX(verified_epoch), 0) AS max_epoch FROM legal_wiki_pages",
      )
      .get() as { max_epoch: number };
    return Number(row.max_epoch ?? 0);
  }

  private tableExists(tableName: string): boolean {
    const row = this.db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName);
    return Boolean(row);
  }

  /**
   * Validates and persists a Layer-3 legal wiki page with its anchored citations:
   * - Strictly enforces `text_authority = "generated_explanation"`
   * - Validates composite `(workspace_scope, slug)` and workspace isolation
   * - Mandatory `compareQuotation()` verification on EVERY `statutory_quote` claim
   *   before any SQLite write occurs
   * - Persists atomically to `legal_wiki_pages` and `legal_wiki_citations`
   */
  public upsertPage(input: UpsertWikiPageInput): WikiPage {
    if (
      input.text_authority !== undefined &&
      input.text_authority !== "generated_explanation"
    ) {
      throw new WikiAuthorityError(
        `Wiki pages MUST carry text_authority="generated_explanation" (received "${input.text_authority}").`,
      );
    }

    const scopeResult = WorkspaceScopeSchema.safeParse(
      input.workspace_scope ?? "public",
    );
    if (!scopeResult.success) {
      throw new WikiAuthorityError(
        `Invalid workspace_scope "${String(input.workspace_scope)}": ${scopeResult.error.message}`,
      );
    }
    const workspaceScope = scopeResult.data;
    const slug = validateSlug(input.slug);
    const pageKind = WikiPageKindSchema.parse(input.page_kind ?? "topic_memo");

    if (
      input.valid_as_of_date !== undefined &&
      input.valid_as_of_date !== null &&
      !isIsoCivilDate(input.valid_as_of_date)
    ) {
      throw new WikiAuthorityError(
        `valid_as_of_date must be YYYY-MM-DD (received "${input.valid_as_of_date}").`,
      );
    }

    const nowIso = this.clock().toISOString();
    const verifiedEpoch = input.verified_epoch ?? this.getCurrentEpoch();

    // Pre-validate every citation & verify every statutory_quote BEFORE mutating SQLite
    const resolvedCitations: WikiCitation[] = [];
    const allowedScopes: WorkspaceScope[] =
      workspaceScope === "public" ? ["public"] : ["public", workspaceScope];

    const fragLookupStmt = this.db.db.prepare(
      `SELECT
         f.fragment_id,
         f.work_id,
         f.version_id,
         f.original_text,
         f.snapshot_hash,
         f.text_stored_locally,
         f.remote_content_sha256,
         w.workspace_scope,
         v.status AS version_status
       FROM fragments f
       JOIN legal_works w ON w.work_id = f.work_id
       JOIN legal_versions v ON v.version_id = f.version_id
       WHERE f.fragment_id = ?`,
    );

    for (const rawCite of input.citations ?? []) {
      const claimType = WikiClaimTypeSchema.parse(
        rawCite.claim_type ?? "doctrinal_summary",
      );

      const row = fragLookupStmt.get(rawCite.fragment_id) as
        | {
            fragment_id: string;
            work_id: string;
            version_id: string;
            original_text: string;
            snapshot_hash: string;
            text_stored_locally: number;
            remote_content_sha256: string | null;
            workspace_scope: string;
            version_status: string;
          }
        | undefined;

      if (row && !allowedScopes.includes(row.workspace_scope as WorkspaceScope)) {
        throw new WikiAuthorityError(
          `Workspace isolation violation: wiki page in "${workspaceScope}" cannot cite fragment "${rawCite.fragment_id}" belonging to "${row.workspace_scope}".`,
        );
      }

      const recordedText =
        row && row.text_stored_locally === 1 && row.original_text.length > 0
          ? row.original_text
          : this.resolveFragmentText?.(rawCite.fragment_id) ?? null;

      if (claimType === "statutory_quote") {
        if (!rawCite.quoted_text || rawCite.quoted_text.trim().length === 0) {
          throw new WikiQuoteVerificationError(
            rawCite.claim_id,
            rawCite.fragment_id,
            "empty_quote",
            "statutory_quote claim requires non-empty quoted_text for compareQuotation() verification.",
          );
        }
        if (!row || recordedText === null) {
          throw new WikiQuoteVerificationError(
            rawCite.claim_id,
            rawCite.fragment_id,
            "missing_fragment",
            `Recorded fragment text for "${rawCite.fragment_id}" was not found locally in permitted scope "${workspaceScope}".`,
          );
        }
        const cmp = compareQuotation(rawCite.quoted_text, recordedText);
        if (!cmp.matched) {
          throw new WikiQuoteVerificationError(
            rawCite.claim_id,
            rawCite.fragment_id,
            "mismatch",
            cmp.detail,
          );
        }
      }

      const snapshotHash = rawCite.anchored_snapshot_hash ?? row?.snapshot_hash;
      if (!snapshotHash) {
        throw new WikiAuthorityError(
          `Citation claim "${rawCite.claim_id}" missing anchored_snapshot_hash and fragment "${rawCite.fragment_id}" was not found in SQLite.`,
        );
      }

      const contentSha =
        rawCite.anchored_content_sha256 !== undefined
          ? rawCite.anchored_content_sha256
          : row?.remote_content_sha256 ??
            (recordedText !== null
              ? sha256Hex(Buffer.from(recordedText, "utf8"))
              : null);

      const versionStatus = VersionStatusSchema.parse(
        rawCite.anchored_version_status ?? row?.version_status ?? "in_force",
      );

      resolvedCitations.push(
        WikiCitationSchema.parse({
          workspace_scope: workspaceScope,
          page_slug: slug,
          claim_id: rawCite.claim_id,
          claim_type: claimType,
          work_id: rawCite.work_id || row?.work_id,
          version_id: rawCite.version_id || row?.version_id,
          fragment_id: rawCite.fragment_id,
          anchored_snapshot_hash: snapshotHash,
          anchored_content_sha256: contentSha,
          anchored_version_status: versionStatus,
          note: rawCite.note ?? null,
        }),
      );
    }

    return this.runAtomic(() => {
      const existing = this.db.getWikiPage(workspaceScope, slug);
      const page = WikiPageSchema.parse({
        workspace_scope: workspaceScope,
        slug,
        title: input.title,
        page_kind: pageKind,
        jurisdictions: input.jurisdictions ?? [],
        topic_tags: input.topic_tags ?? [],
        watched_jurisdictions:
          input.watched_jurisdictions ?? input.jurisdictions ?? [],
        watched_topics: input.watched_topics ?? input.topic_tags ?? [],
        valid_as_of_date: input.valid_as_of_date ?? null,
        markdown_body: input.markdown_body,
        text_authority: "generated_explanation",
        status: "fresh",
        staleness_reason: null,
        verified_epoch: verifiedEpoch,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        verified_at: nowIso,
        citations: resolvedCitations,
      });

      this.db.upsertWikiPage(page);
      return this.db.getWikiPage(workspaceScope, slug)!;
    });
  }

  /**
   * Retrieves a wiki page strictly isolated by `(workspace_scope, slug)`.
   * By default suppresses `markdown_body` when `status === "stale_needs_reverification"`,
   * returning `stale_reason` and `anchored_pins` for reverification.
   */
  public getPage(
    workspaceScope: WorkspaceScope,
    slug: string,
    options: GetWikiPageOptions = {},
  ): WikiPageReadResult | null {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const page = this.db.getWikiPage(scope, slug);
    if (!page) return null;

    const isStale = page.status === "stale_needs_reverification";
    const suppress = isStale && options.includeStaleBody !== true;
    const pins = page.citations ?? [];

    return {
      page: suppress ? { ...page, markdown_body: "" } : page,
      body_suppressed: suppress,
      stale_reason: page.staleness_reason,
      anchored_pins: pins,
    };
  }

  public listPages(
    workspaceScope: WorkspaceScope,
    options?: { status?: StorageWikiPageStatus },
  ): WikiPage[] {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const rows = options?.status
      ? (this.db.db
          .prepare(
            "SELECT slug FROM legal_wiki_pages WHERE workspace_scope = ? AND status = ? ORDER BY slug ASC",
          )
          .all(scope, options.status) as Array<{ slug: string }>)
      : (this.db.db
          .prepare(
            "SELECT slug FROM legal_wiki_pages WHERE workspace_scope = ? ORDER BY slug ASC",
          )
          .all(scope) as Array<{ slug: string }>);

    return rows
      .map((r) => this.db.getWikiPage(scope, r.slug))
      .filter((p): p is WikiPage => p !== null);
  }

  public deletePage(workspaceScope: WorkspaceScope, slug: string): boolean {
    const scope = WorkspaceScopeSchema.parse(workspaceScope);
    const info = this.db.db
      .prepare(
        "DELETE FROM legal_wiki_pages WHERE workspace_scope = ? AND slug = ?",
      )
      .run(scope, slug);
    return Number(info.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Pure Engine Bridge: SQLite <-> evaluateWikiInvalidation()
  // -------------------------------------------------------------------------

  private loadAllPagesAndClaimsForEval(): {
    pageMetas: WikiPageMetadata[];
    claimAnchors: WikiClaimAnchor[];
  } {
    const pageRows = this.db.db
      .prepare(
        `SELECT workspace_scope, slug, status, verified_epoch, valid_as_of_date,
                watched_jurisdictions_json, watched_topics_json
         FROM legal_wiki_pages
         ORDER BY workspace_scope ASC, slug ASC`,
      )
      .all() as Array<{
      workspace_scope: string;
      slug: string;
      status: string;
      verified_epoch: number;
      valid_as_of_date: string | null;
      watched_jurisdictions_json: string;
      watched_topics_json: string;
    }>;

    const pageMetas: WikiPageMetadata[] = pageRows.map((row) => ({
      workspace_scope: WorkspaceScopeSchema.parse(row.workspace_scope),
      slug: row.slug,
      // Map SQLite "fresh" -> pure engine "verified"
      status:
        row.status === "stale_needs_reverification"
          ? "stale_needs_reverification"
          : "verified",
      verified_epoch: Number(row.verified_epoch ?? 0),
      valid_as_of_date: row.valid_as_of_date ?? null,
      watched_jurisdictions: parseJsonStringArray(row.watched_jurisdictions_json),
      watched_topics: parseJsonStringArray(row.watched_topics_json),
      text_authority: "generated_explanation",
    }));

    const citeRows = this.db.db
      .prepare(
        `SELECT c.*, w.source_id
         FROM legal_wiki_citations c
         LEFT JOIN legal_works w ON w.work_id = c.work_id
         ORDER BY c.workspace_scope ASC, c.page_slug ASC, c.claim_id ASC, c.fragment_id ASC`,
      )
      .all() as Array<{
      workspace_scope: string;
      page_slug: string;
      claim_id: string;
      claim_type: string;
      work_id: string;
      version_id: string;
      fragment_id: string;
      anchored_snapshot_hash: string;
      anchored_content_sha256: string | null;
      anchored_version_status: string;
      source_id: string | null;
    }>;

    const claimAnchors: WikiClaimAnchor[] = citeRows.map((c) => ({
      workspace_scope: WorkspaceScopeSchema.parse(c.workspace_scope),
      page_slug: c.page_slug,
      claim_id: c.claim_id,
      claim_type: c.claim_type,
      work_id: c.work_id,
      version_id: c.version_id,
      fragment_id: c.fragment_id,
      anchored_snapshot_hash: c.anchored_snapshot_hash,
      anchored_content_sha256: c.anchored_content_sha256 ?? null,
      anchored_version_status: VersionStatusSchema.parse(c.anchored_version_status),
      source_id: c.source_id ?? null,
    }));

    return { pageMetas, claimAnchors };
  }

  /**
   * Evaluates a structured `CorpusChangeEvent` through pure `evaluateWikiInvalidation()`
   * and atomically updates impacted pages in SQLite to `stale_needs_reverification`.
   */
  public applyCorpusChangeEvent(
    changes: CorpusChangeEvent,
  ): WikiInvalidationReport {
    return this.runAtomic(() => {
      const { pageMetas, claimAnchors } = this.loadAllPagesAndClaimsForEval();
      const decisions = evaluateWikiInvalidation(pageMetas, claimAnchors, changes);
      const nowIso = this.clock().toISOString();

      const updateStmt = this.db.db.prepare(
        `UPDATE legal_wiki_pages
         SET status = 'stale_needs_reverification',
             staleness_reason = ?,
             updated_at = ?
         WHERE workspace_scope = ? AND slug = ?`,
      );

      let invalidatedCount = 0;
      for (const decision of decisions) {
        if (!decision.should_invalidate) continue;
        invalidatedCount += 1;
        const reasonDetail = `${decision.summary} Details: ${decision.reasons
          .map((r) => `[${r.code}] ${r.detail}`)
          .join(" | ")}`;
        updateStmt.run(
          reasonDetail,
          nowIso,
          decision.workspace_scope,
          decision.slug,
        );
      }

      return {
        evaluated_pages: pageMetas.length,
        invalidated_pages: invalidatedCount,
        decisions,
      };
    });
  }

  private queryProspectiveCommencements(): ProspectiveCommencement[] {
    const rows = this.db.db
      .prepare(
        `SELECT v.work_id, v.version_id, v.effective_from, v.status, w.jurisdiction_id
         FROM legal_versions v
         JOIN legal_works w ON w.work_id = v.work_id
         WHERE v.status = 'not_yet_in_force' AND v.effective_from IS NOT NULL
         ORDER BY v.work_id ASC, v.version_id ASC`,
      )
      .all() as Array<{
      work_id: string;
      version_id: string;
      effective_from: string;
      status: string;
      jurisdiction_id: string;
    }>;

    const tagsStmt = this.db.db.prepare(
      "SELECT DISTINCT concept_tags_json FROM fragments WHERE work_id = ?",
    );

    const out: ProspectiveCommencement[] = [];
    for (const r of rows) {
      if (!isIsoCivilDate(r.effective_from)) continue;
      const tagRows = tagsStmt.all(r.work_id) as Array<{ concept_tags_json: string }>;
      const tagSet = new Set<string>();
      for (const tr of tagRows) {
        for (const t of parseJsonStringArray(tr.concept_tags_json)) {
          tagSet.add(t);
        }
      }
      out.push({
        work_id: r.work_id,
        version_id: r.version_id,
        effective_from: r.effective_from,
        current_status: VersionStatusSchema.parse(r.status),
        jurisdiction_id: r.jurisdiction_id,
        ...(tagSet.size > 0 ? { topic_tags: [...tagSet].sort() } : {}),
      });
    }
    return out;
  }

  private inspectCurrentDbDeltasAgainstClaims(): {
    beforeAfterPins: FragmentPinDelta[];
    statusChanges: VersionStatusChange[];
    removedFragmentIds: string[];
    removedWorkIds: string[];
  } {
    const claims = this.db.db
      .prepare(
        `SELECT DISTINCT work_id, version_id, fragment_id,
                anchored_snapshot_hash, anchored_content_sha256, anchored_version_status
         FROM legal_wiki_citations`,
      )
      .all() as Array<{
      work_id: string;
      version_id: string;
      fragment_id: string;
      anchored_snapshot_hash: string;
      anchored_content_sha256: string | null;
      anchored_version_status: string;
    }>;

    const fragStmt = this.db.db.prepare(
      `SELECT work_id, version_id, snapshot_hash, remote_content_sha256,
              original_text, text_stored_locally
       FROM fragments
       WHERE fragment_id = ?`,
    );
    const workStmt = this.db.db.prepare("SELECT 1 FROM legal_works WHERE work_id = ?");
    const verStmt = this.db.db.prepare(
      "SELECT status, effective_from FROM legal_versions WHERE version_id = ?",
    );

    const beforeAfterPins: FragmentPinDelta[] = [];
    const statusChanges: VersionStatusChange[] = [];
    const removedFragmentIds = new Set<string>();
    const removedWorkIds = new Set<string>();
    const seenStatusKey = new Set<string>();

    for (const c of claims) {
      const workRow = workStmt.get(c.work_id);
      if (!workRow) {
        removedWorkIds.add(c.work_id);
      }

      const fragRow = fragStmt.get(c.fragment_id) as
        | {
            work_id: string;
            version_id: string;
            snapshot_hash: string;
            remote_content_sha256: string | null;
            original_text: string;
            text_stored_locally: number;
          }
        | undefined;

      if (!fragRow) {
        removedFragmentIds.add(c.fragment_id);
      } else {
        const afterContentSha =
          fragRow.remote_content_sha256 ??
          (fragRow.text_stored_locally === 1 && fragRow.original_text.length > 0
            ? sha256Hex(Buffer.from(fragRow.original_text, "utf8"))
            : null);

        const snapDiffers =
          fragRow.snapshot_hash.toLowerCase() !==
          c.anchored_snapshot_hash.toLowerCase();
        const contentDiffers =
          c.anchored_content_sha256 !== null &&
          afterContentSha !== null &&
          afterContentSha.toLowerCase() !==
            c.anchored_content_sha256.toLowerCase();

        if (snapDiffers || contentDiffers) {
          beforeAfterPins.push({
            fragment_id: c.fragment_id,
            work_id: c.work_id,
            version_id: c.version_id,
            before_snapshot_hash: c.anchored_snapshot_hash,
            after_snapshot_hash: fragRow.snapshot_hash,
            before_content_sha256: c.anchored_content_sha256,
            after_content_sha256: afterContentSha,
          });
        }
      }

      const verRow = verStmt.get(c.version_id) as
        | { status: string; effective_from: string | null }
        | undefined;
      if (verRow && verRow.status !== c.anchored_version_status) {
        const sKey = `${c.work_id}\u001f${c.version_id}\u001f${verRow.status}`;
        if (!seenStatusKey.has(sKey)) {
          seenStatusKey.add(sKey);
          statusChanges.push({
            work_id: c.work_id,
            version_id: c.version_id,
            before_status: VersionStatusSchema.parse(c.anchored_version_status),
            after_status: VersionStatusSchema.parse(verRow.status),
            effective_date: verRow.effective_from,
            reason: "SQLite legal_versions.status diverged from wiki anchored_version_status",
          });
        }
      }
    }

    return {
      beforeAfterPins,
      statusChanges,
      removedFragmentIds: [...removedFragmentIds],
      removedWorkIds: [...removedWorkIds],
    };
  }

  /**
   * Wires OnlineCorpusClient epoch changes (or explicit CorpusChangeEvent payloads)
   * directly into `evaluateWikiInvalidation()` and marks impacted wiki pages stale atomically.
   */
  public applyEpochChange(
    changes: CorpusEpochChangeEvent | CorpusChangeEvent,
    options: ApplyEpochChangeOptions = {},
  ): WikiInvalidationReport {
    if (isFullCorpusChangeEvent(changes)) {
      return this.applyCorpusChangeEvent(changes);
    }

    const currentCivilDate = normalizeIsoCivilDate(
      options.currentCivilDate ?? changes.syncedAt.slice(0, 10),
      this.clock,
    );
    const dbDeltas = this.inspectCurrentDbDeltasAgainstClaims();
    const isRollback =
      options.isRollback ?? changes.newEpoch < changes.previousEpoch;

    // Collect newly changed works as candidate new enactments for watched (jurisdiction, topic) domains
    const derivedEnactments: NewEnactmentEvent[] = [];
    if (changes.changedWorkIds.length > 0) {
      const workInfoStmt = this.db.db.prepare(
        "SELECT work_id, jurisdiction_id, authority_level, canonical_title FROM legal_works WHERE work_id = ?",
      );
      const tagStmt = this.db.db.prepare(
        "SELECT DISTINCT concept_tags_json FROM fragments WHERE work_id = ?",
      );
      for (const wid of changes.changedWorkIds) {
        const wRow = workInfoStmt.get(wid) as
          | {
              work_id: string;
              jurisdiction_id: string;
              authority_level: string;
              canonical_title: string;
            }
          | undefined;
        if (!wRow) continue;
        const authParsed = AuthorityLevelSchema.safeParse(wRow.authority_level);
        if (!authParsed.success) continue;
        const tagSet = new Set<string>();
        for (const tr of tagStmt.all(wid) as Array<{ concept_tags_json: string }>) {
          for (const t of parseJsonStringArray(tr.concept_tags_json)) {
            tagSet.add(t);
          }
        }
        if (tagSet.size > 0) {
          derivedEnactments.push({
            work_id: wRow.work_id,
            jurisdiction_id: wRow.jurisdiction_id,
            topic_tags: [...tagSet].sort(),
            authority_level: authParsed.data,
            canonical_title: wRow.canonical_title,
          });
        }
      }
    }

    const event: CorpusChangeEvent = {
      ...(options.workspaceScope ? { workspace_scope: options.workspaceScope } : {}),
      changed_fragment_ids: [...new Set(changes.changedFragmentIds)],
      removed_fragment_ids: [
        ...new Set([...changes.removedFragmentIds, ...dbDeltas.removedFragmentIds]),
      ],
      changed_work_ids: [...new Set(changes.changedWorkIds)],
      removed_work_ids: dbDeltas.removedWorkIds,
      before_after_pins: [
        ...dbDeltas.beforeAfterPins,
        ...(options.beforeAfterPins ?? []),
      ],
      status_changes: [
        ...dbDeltas.statusChanges,
        ...(options.statusChanges ?? []),
      ],
      gate_changes: options.gateChanges ?? [],
      new_relation_edges: options.newRelationEdges ?? [],
      prospective_commencements: [
        ...this.queryProspectiveCommencements(),
        ...(options.prospectiveCommencements ?? []),
      ],
      new_enactments: [
        ...derivedEnactments,
        ...(options.newEnactments ?? []),
      ],
      current_civil_date: currentCivilDate,
      new_epoch: changes.newEpoch,
      is_rollback: isRollback,
      ...(isRollback
        ? { rollback_to_epoch: options.rollbackToEpoch ?? changes.newEpoch }
        : {}),
    };

    return this.applyCorpusChangeEvent(event);
  }

  /**
   * Wires a `DriftDetector` `DriftReport` + SQLite state/baseline deltas + civil date
   * into `evaluateWikiInvalidation()` and atomically invalidates impacted wiki pages.
   */
  public applyDriftReport(
    driftReport: DriftReport,
    currentCivilDate?: string,
  ): WikiInvalidationReport {
    const civilDate = normalizeIsoCivilDate(currentCivilDate, this.clock);
    const dbDeltas = this.inspectCurrentDbDeltasAgainstClaims();

    const changedWorkIds = new Set<string>();
    const changedFragmentIds = new Set<string>();
    const gateChanges: SourceGateChange[] = [];
    const beforeAfterPins: FragmentPinDelta[] = [...dbDeltas.beforeAfterPins];
    const statusChanges: VersionStatusChange[] = [...dbDeltas.statusChanges];
    const newRelationEdges: NewRelationEdge[] = [];
    const newEnactments: NewEnactmentEvent[] = [];

    // 1. Extract drift entries reported by DriftDetector
    for (const entry of driftReport.entries) {
      if (entry.entity_kind === "work" && entry.classification === "content_changed") {
        changedWorkIds.add(entry.entity_id);
      } else if (
        entry.entity_kind === "work" &&
        entry.classification === "missing_baseline"
      ) {
        // Newly added work since baseline -> check if it matches watched (jurisdiction, topic) domains
        const wRow = this.db.db
          .prepare(
            "SELECT work_id, jurisdiction_id, authority_level, canonical_title FROM legal_works WHERE work_id = ?",
          )
          .get(entry.entity_id) as
          | {
              work_id: string;
              jurisdiction_id: string;
              authority_level: string;
              canonical_title: string;
            }
          | undefined;
        if (wRow) {
          const authParsed = AuthorityLevelSchema.safeParse(wRow.authority_level);
          const tagRows = this.db.db
            .prepare("SELECT DISTINCT concept_tags_json FROM fragments WHERE work_id = ?")
            .all(wRow.work_id) as Array<{ concept_tags_json: string }>;
          const tagSet = new Set<string>();
          for (const tr of tagRows) {
            for (const t of parseJsonStringArray(tr.concept_tags_json)) {
              tagSet.add(t);
            }
          }
          if (authParsed.success && tagSet.size > 0) {
            newEnactments.push({
              work_id: wRow.work_id,
              jurisdiction_id: wRow.jurisdiction_id,
              topic_tags: [...tagSet].sort(),
              authority_level: authParsed.data,
              canonical_title: wRow.canonical_title,
            });
          }
        }
      } else if (
        entry.entity_kind === "snapshot" &&
        entry.classification === "content_changed" &&
        entry.expected_sha256 &&
        entry.actual_sha256
      ) {
        const affectedFrags = this.db.db
          .prepare(
            `SELECT fragment_id, work_id, version_id
             FROM fragments
             WHERE snapshot_hash = ? OR snapshot_hash = ?`,
          )
          .all(entry.expected_sha256, entry.actual_sha256) as Array<{
          fragment_id: string;
          work_id: string;
          version_id: string;
        }>;
        for (const f of affectedFrags) {
          changedFragmentIds.add(f.fragment_id);
          beforeAfterPins.push({
            fragment_id: f.fragment_id,
            work_id: f.work_id,
            version_id: f.version_id,
            before_snapshot_hash: entry.expected_sha256,
            after_snapshot_hash: entry.actual_sha256,
          });
        }
      } else if (
        entry.entity_kind === "source" &&
        entry.classification === "gate_changed"
      ) {
        const beforeGate = parseGateFromDriftField(entry.expected_gate);
        const afterGate = parseGateFromDriftField(entry.actual_gate);
        if (afterGate) {
          gateChanges.push({
            source_id: entry.source_id,
            ...(beforeGate ? { before_gate: beforeGate } : {}),
            after_gate: afterGate,
            reason: entry.detail,
          });
        }
      }
    }

    // 2. Compare current SQLite versions & fragments against DriftDetector granular baselines
    if (this.tableExists("ops_drift_version_baselines")) {
      const verDiffRows = this.db.db
        .prepare(
          `SELECT b.version_id, b.work_id, b.status AS before_status,
                  v.status AS after_status, v.effective_from
           FROM ops_drift_version_baselines b
           JOIN legal_versions v ON v.version_id = b.version_id
           WHERE b.status != v.status`,
        )
        .all() as Array<{
        version_id: string;
        work_id: string;
        before_status: string;
        after_status: string;
        effective_from: string | null;
      }>;
      for (const vd of verDiffRows) {
        statusChanges.push({
          work_id: vd.work_id,
          version_id: vd.version_id,
          before_status: VersionStatusSchema.parse(vd.before_status),
          after_status: VersionStatusSchema.parse(vd.after_status),
          effective_date: vd.effective_from,
          reason: `DriftDetector baseline version status changed from ${vd.before_status} to ${vd.after_status}`,
        });
      }
    }

    if (this.tableExists("ops_drift_fragment_baselines")) {
      const fragBaselineRows = this.db.db
        .prepare(
          `SELECT b.fragment_id, b.work_id, b.version_id,
                  b.snapshot_hash AS before_snap, b.content_sha256 AS before_content,
                  f.snapshot_hash AS after_snap, f.remote_content_sha256,
                  f.original_text, f.text_stored_locally
           FROM ops_drift_fragment_baselines b
           LEFT JOIN fragments f ON f.fragment_id = b.fragment_id`,
        )
        .all() as Array<{
        fragment_id: string;
        work_id: string;
        version_id: string;
        before_snap: string;
        before_content: string | null;
        after_snap: string | null;
        remote_content_sha256: string | null;
        original_text: string | null;
        text_stored_locally: number | null;
      }>;
      for (const fb of fragBaselineRows) {
        if (fb.after_snap === null) {
          dbDeltas.removedFragmentIds.push(fb.fragment_id);
          continue;
        }
        const afterContent =
          fb.remote_content_sha256 ??
          (fb.text_stored_locally === 1 && fb.original_text
            ? sha256Hex(Buffer.from(fb.original_text, "utf8"))
            : null);
        if (
          fb.after_snap !== fb.before_snap ||
          (fb.before_content && afterContent && fb.before_content !== afterContent)
        ) {
          changedFragmentIds.add(fb.fragment_id);
          beforeAfterPins.push({
            fragment_id: fb.fragment_id,
            work_id: fb.work_id,
            version_id: fb.version_id,
            before_snapshot_hash: fb.before_snap,
            after_snapshot_hash: fb.after_snap,
            before_content_sha256: fb.before_content,
            after_content_sha256: afterContent,
          });
        }
      }
    }

    // 3. Detect newly added citation_relations since baseline (Trigger 5: new_related_authority_added)
    if (this.tableExists("ops_drift_relation_baselines")) {
      const newRelRows = this.db.db
        .prepare(
          `SELECT r.relation_id, r.source_work_id, r.target_work_id,
                  r.relation_type, r.effective_date
           FROM citation_relations r
           LEFT JOIN ops_drift_relation_baselines b ON b.relation_id = r.relation_id
           WHERE b.relation_id IS NULL AND r.target_work_id IS NOT NULL`,
        )
        .all() as Array<{
        relation_id: string;
        source_work_id: string;
        target_work_id: string;
        relation_type: string;
        effective_date: string | null;
      }>;
      for (const nr of newRelRows) {
        const parsedRel = CitationRelationTypeSchema.safeParse(nr.relation_type);
        if (!parsedRel.success) continue;
        newRelationEdges.push({
          relation_id: nr.relation_id,
          source_work_id: nr.source_work_id,
          target_work_id: nr.target_work_id,
          relation_type: parsedRel.data as CitationRelationType,
          effective_date: nr.effective_date,
        });
      }
    }

    const event: CorpusChangeEvent = {
      changed_fragment_ids: [...changedFragmentIds],
      removed_fragment_ids: [...new Set(dbDeltas.removedFragmentIds)],
      changed_work_ids: [...changedWorkIds],
      removed_work_ids: dbDeltas.removedWorkIds,
      before_after_pins: beforeAfterPins,
      status_changes: statusChanges,
      gate_changes: gateChanges,
      new_relation_edges: newRelationEdges,
      prospective_commencements: this.queryProspectiveCommencements(),
      new_enactments: newEnactments,
      current_civil_date: civilDate,
      new_epoch: this.getDriftEvaluationEpoch(),
      is_rollback: false,
    };

    return this.applyCorpusChangeEvent(event);
  }

  /**
   * Returns a ready-to-wire `onEpochChanged` callback for `OnlineCorpusClient`.
   */
  public createOnlineCorpusEpochHook(
    options: Omit<ApplyEpochChangeOptions, "currentCivilDate"> = {},
  ): (event: CorpusEpochChangeEvent) => void {
    return (event: CorpusEpochChangeEvent): void => {
      this.applyEpochChange(event, options);
    };
  }
}
