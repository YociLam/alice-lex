import {
  type EvidencePackage,
  EvidencePackageSchema,
  type EvidencePassage,
  type LegalBuildEvidencePackInput,
  LegalBuildEvidencePackInputSchema,
  type SourceRecord,
  type WorkspaceScope,
} from "../contracts/index.js";
import { type LegalDatabase, sha256Hex } from "../storage/database.js";
import type { RetainedEvidenceRecord } from "../storage/session-evidence.js";
import {
  type EvidenceBridgeContext,
  hydrateLocalFragmentText,
  lookupOverlayEvidence,
  runColdStartLiveLookup,
} from "./citations.js";
import type { FederatedQueryPlanner } from "./planner.js";
import { getLegalHistoryAsync } from "./temporal.js";

interface PassageRow {
  work_id: string;
  canonical_title: string;
  jurisdiction_id: string;
  source_id: string;
  version_id: string;
  version_status: EvidencePassage["version_status"];
  effective_from: string | null;
  effective_to: string | null;
  rendition_id: string;
  language: string;
  rendition_kind: EvidencePassage["rendition_kind"];
  fragment_id: string;
  anchor: string;
  text_authority: EvidencePassage["text_authority"];
  original_text: string;
  text_stored_locally: number;
  official_url: string | null;
  snapshot_hash: string;
  observed_at: string;
  retrieved_at: string | null;
  fixture_backed: number | null;
}

const PASSAGE_BASE_SQL = `
  SELECT
    w.work_id,
    w.canonical_title,
    w.jurisdiction_id,
    w.source_id,
    v.version_id,
    v.status AS version_status,
    v.effective_from,
    v.effective_to,
    r.rendition_id,
    r.language,
    r.rendition_kind,
    f.fragment_id,
    f.anchor,
    f.text_authority,
    f.original_text,
    f.text_stored_locally,
    COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
    f.snapshot_hash,
    v.observed_at,
    (
      SELECT s.retrieved_at
      FROM acquisition_snapshots s
      WHERE s.sha256 = f.snapshot_hash
      ORDER BY s.retrieved_at DESC
      LIMIT 1
    ) AS retrieved_at,
    (
      SELECT s.fixture_backed
      FROM acquisition_snapshots s
      WHERE s.sha256 = f.snapshot_hash
      ORDER BY s.retrieved_at DESC
      LIMIT 1
    ) AS fixture_backed
  FROM fragments f
  JOIN legal_works w ON w.work_id = f.work_id
  JOIN legal_versions v ON v.version_id = f.version_id
  JOIN language_renditions r ON r.rendition_id = f.rendition_id
`;

function rowToPassage(
  row: PassageRow,
  hydratedText?: string,
): {
  passage: EvidencePassage;
  fixtureBacked: boolean;
} {
  return {
    passage: {
      work_id: row.work_id,
      canonical_title: row.canonical_title,
      jurisdiction_id: row.jurisdiction_id,
      source_id: row.source_id,
      version_id: row.version_id,
      version_status: row.version_status,
      effective_from: row.effective_from,
      effective_to: row.effective_to,
      rendition_id: row.rendition_id,
      language: row.language,
      rendition_kind: row.rendition_kind,
      fragment_id: row.fragment_id,
      anchor: row.anchor,
      text_authority: row.text_authority,
      original_text: hydratedText ?? row.original_text,
      official_url: row.official_url,
      snapshot_hash: row.snapshot_hash,
      retrieved_at: row.retrieved_at ?? row.observed_at,
    },
    fixtureBacked: row.fixture_backed === 1,
  };
}

function retainedRecordToPassage(rec: RetainedEvidenceRecord): {
  passage: EvidencePassage;
  fixtureBacked: boolean;
} {
  return {
    passage: {
      work_id: rec.work.work_id,
      canonical_title: rec.work.canonical_title,
      jurisdiction_id: rec.work.jurisdiction_id,
      source_id: rec.work.source_id,
      version_id: rec.version.version_id,
      version_status: rec.version.status,
      effective_from: rec.version.effective_from,
      effective_to: rec.version.effective_to,
      rendition_id: rec.rendition.rendition_id,
      language: rec.rendition.language,
      rendition_kind: rec.rendition.rendition_kind,
      fragment_id: rec.fragment.fragment_id,
      anchor: rec.fragment.anchor,
      text_authority: rec.fragment.text_authority,
      ...(rec.sourceAuthority ? { source_authority: rec.sourceAuthority } : {}),
      original_text: rec.fragment.original_text,
      official_url:
        rec.fragment.official_url ??
        rec.rendition.official_url ??
        rec.work.official_url,
      snapshot_hash: rec.fragment.snapshot_hash,
      retrieved_at: rec.retrievedAt ?? rec.snapshot.retrieved_at ?? rec.version.observed_at,
    },
    fixtureBacked: rec.snapshot.fixture_backed,
  };
}

async function hydratePassageRow(
  db: LegalDatabase,
  row: PassageRow,
  workspaceScope: WorkspaceScope,
  ctx?: EvidenceBridgeContext,
): Promise<
  | { ok: true; passage: EvidencePassage; fixtureBacked: boolean }
  | { ok: false; sourceId: string; reason: string; isFailure: boolean }
> {
  if (row.text_stored_locally === 1 && !ctx?.onlineCorpusClient) {
    return { ok: true, ...rowToPassage(row) };
  }

  const hydrated = await hydrateLocalFragmentText(
    db,
    row.fragment_id,
    workspaceScope,
    ctx,
  );
  if (!hydrated.ok) {
    return {
      ok: false,
      sourceId: row.source_id,
      reason: `Unable to hydrate verbatim text for fragment "${row.fragment_id}" (${row.anchor}): ${hydrated.reason}`,
      isFailure: Boolean(hydrated.integrityError || hydrated.offlineError),
    };
  }
  return { ok: true, ...rowToPassage(row, hydrated.text) };
}

async function loadPassageByFragmentIdAsync(
  db: LegalDatabase,
  fragmentId: string,
  workspaceScope: WorkspaceScope,
  evidenceRef: string | undefined,
  ctx?: EvidenceBridgeContext,
): Promise<
  | { ok: true; passage: EvidencePassage; fixtureBacked: boolean }
  | { ok: false; reason: string; sourceId?: string; isFailure?: boolean; handleInvalid?: boolean }
> {
  // Tier 1: Explicit evidence_ref pinned by caller (fail closed if invalid)
  if (evidenceRef) {
    const overlay = lookupOverlayEvidence(ctx, workspaceScope, {
      evidenceRef,
      fragmentId,
    });
    if (overlay.handleInvalid) {
      return {
        ok: false,
        handleInvalid: true,
        reason: `Requested fragment_id "${fragmentId}" was not found for the supplied evidence_ref in workspace "${workspaceScope}".`,
      };
    }
    if (overlay.records.length > 0) {
      const rec = overlay.records[0]!;
      if (!rec.fragment.original_text || rec.fragment.original_text.trim().length === 0) {
        return {
          ok: false,
          sourceId: rec.work.source_id,
          reason: `Retained session fragment "${fragmentId}" contains no verbatim original_text and cannot be included in an authoritative evidence package.`,
        };
      }
      return { ok: true, ...retainedRecordToPassage(rec) };
    }
  }

  // Tier 3: Durable SQLite + OnlineCorpusClient on-demand SHA-256 hydration
  const row = db.db
    .prepare(`${PASSAGE_BASE_SQL} WHERE f.fragment_id = ? AND w.workspace_scope = ?`)
    .get(fragmentId, workspaceScope) as PassageRow | undefined;
  if (row) {
    return hydratePassageRow(db, row, workspaceScope, ctx);
  }

  // Tier 2: Implicit same-scope SessionEvidenceOverlay fallback for live-only hits
  if (!evidenceRef) {
    const overlay = lookupOverlayEvidence(ctx, workspaceScope, { fragmentId });
    if (overlay.records.length > 0) {
      const rec = overlay.records[0]!;
      if (!rec.fragment.original_text || rec.fragment.original_text.trim().length === 0) {
        return {
          ok: false,
          sourceId: rec.work.source_id,
          reason: `Retained session fragment "${fragmentId}" contains no verbatim original_text and cannot be included in an authoritative evidence package.`,
        };
      }
      return { ok: true, ...retainedRecordToPassage(rec) };
    }
  }

  return {
    ok: false,
    reason: `Requested fragment_id "${fragmentId}" was not found in workspace "${workspaceScope}".`,
  };
}

async function loadPassagesByWorkAndVersionAsync(
  db: LegalDatabase,
  workId: string,
  versionId: string,
  workspaceScope: WorkspaceScope,
  limit: number,
  evidenceRef: string | undefined,
  ctx?: EvidenceBridgeContext,
): Promise<{
  items: Array<{ passage: EvidencePassage; fixtureBacked: boolean }>;
  gaps: string[];
  failures: Array<{ source_id: string; reason: string }>;
}> {
  const items: Array<{ passage: EvidencePassage; fixtureBacked: boolean }> = [];
  const seenFragIds = new Set<string>();
  const gaps: string[] = [];
  const failures: Array<{ source_id: string; reason: string }> = [];

  // Tier 1 / Tier 2: Overlay records for this work & version
  const overlay = lookupOverlayEvidence(ctx, workspaceScope, {
    evidenceRef,
    workId,
    versionId,
  });
  for (const rec of overlay.records) {
    if (items.length >= limit) break;
    if (seenFragIds.has(rec.fragment.fragment_id)) continue;
    if (!rec.fragment.original_text || rec.fragment.original_text.trim().length === 0) {
      gaps.push(
        `Session fragment "${rec.fragment.fragment_id}" (${rec.fragment.anchor}) lacks verbatim original_text.`,
      );
      continue;
    }
    seenFragIds.add(rec.fragment.fragment_id);
    items.push(retainedRecordToPassage(rec));
  }

  // Tier 3: Durable SQLite rows + OnlineCorpusClient hydration
  if (items.length < limit) {
    const rows = db.db
      .prepare(
        `${PASSAGE_BASE_SQL}
         WHERE f.work_id = ? AND f.version_id = ? AND w.workspace_scope = ?
         ORDER BY f.sequence_index ASC, f.fragment_id ASC
         LIMIT ?`,
      )
      .all(workId, versionId, workspaceScope, limit) as unknown as PassageRow[];

    for (const row of rows) {
      if (items.length >= limit) break;
      if (seenFragIds.has(row.fragment_id)) continue;
      const hydrated = await hydratePassageRow(db, row, workspaceScope, ctx);
      if (hydrated.ok) {
        seenFragIds.add(row.fragment_id);
        items.push({
          passage: hydrated.passage,
          fixtureBacked: hydrated.fixtureBacked,
        });
      } else if (hydrated.isFailure) {
        failures.push({ source_id: hydrated.sourceId, reason: hydrated.reason });
        gaps.push(hydrated.reason);
      } else {
        gaps.push(hydrated.reason);
      }
    }
  }

  return { items, gaps, failures };
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    "aborted" in value &&
    typeof (value as AbortSignal).addEventListener === "function"
  );
}

/**
 * Builds a reproducible EvidencePackage with full provenance hashes, timestamps,
 * coverage gaps, source failures, and authority-vs-summary/translation disclaimers.
 *
 * CRITICAL INVARIANT: NEVER copies `hit.snippet` or `snippet_preview` into `original_text`!
 * Full verbatim passages are hydrated strictly via 4-Tier resolution (SessionEvidenceOverlay ->
 * SQLite + OnlineCorpusClient SHA-256 verified hydration -> bounded public live fetch).
 */
export async function buildEvidencePack(
  db: LegalDatabase,
  planner: FederatedQueryPlanner,
  rawInput: LegalBuildEvidencePackInput,
  signalOrContext?: AbortSignal | EvidenceBridgeContext,
  contextArg?: EvidenceBridgeContext,
): Promise<EvidencePackage> {
  const input = LegalBuildEvidencePackInputSchema.parse(rawInput);
  const generatedAt = new Date().toISOString();

  const signal: AbortSignal | undefined = isAbortSignal(signalOrContext)
    ? signalOrContext
    : contextArg?.signal ?? signalOrContext?.signal;

  const baseCtx: EvidenceBridgeContext | undefined = isAbortSignal(signalOrContext)
    ? contextArg
    : contextArg ?? signalOrContext;

  const effectiveCtx: EvidenceBridgeContext = {
    ...(baseCtx ?? {}),
    ...(signal ? { signal } : {}),
    adapters: baseCtx?.adapters ?? planner.getRegisteredAdapters(),
    enableLiveAdapters:
      baseCtx?.enableLiveAdapters ?? planner.isLiveAdaptersEnabled(),
    evidenceOverlay: baseCtx?.evidenceOverlay ?? planner.getEvidenceOverlay(),
    sessionScope: baseCtx?.sessionScope ?? planner.getDefaultSessionScope(),
    onlineCorpusClient:
      baseCtx?.onlineCorpusClient ?? planner.getOnlineCorpusClient(),
  };

  const passageById = new Map<string, EvidencePassage>();
  const fixtureBackedBySource = new Map<string, boolean>();
  const latestRetrievedBySource = new Map<string, string>();
  const consultedSourceIds = new Set<string>();
  const coverageGaps: string[] = [];
  const failures: Array<{ source_id: string; reason: string }> = [];
  const warnings: string[] = [];

  const recordPassage = (p: EvidencePassage, fixtureBacked: boolean) => {
    if (passageById.size >= input.max_passages && !passageById.has(p.fragment_id)) {
      return;
    }
    passageById.set(p.fragment_id, p);
    consultedSourceIds.add(p.source_id);
    if (fixtureBacked) {
      fixtureBackedBySource.set(p.source_id, true);
    } else if (!fixtureBackedBySource.has(p.source_id)) {
      fixtureBackedBySource.set(p.source_id, false);
    }
    const prevTime = latestRetrievedBySource.get(p.source_id);
    if (!prevTime || p.retrieved_at > prevTime) {
      latestRetrievedBySource.set(p.source_id, p.retrieved_at);
    }
  };

  // Validate explicit evidence_ref upfront if provided
  if (input.evidence_ref) {
    const probe = lookupOverlayEvidence(effectiveCtx, input.workspace_scope, {
      evidenceRef: input.evidence_ref,
    });
    if (probe.handleInvalid) {
      coverageGaps.push(
        `Supplied evidence_ref could not be resolved in workspace "${input.workspace_scope}" (not found or expired).`,
      );
      const requestScope = {
        query_or_topic: input.query_or_topic,
        jurisdictions: input.jurisdictions ?? [],
        as_of: input.as_of ?? null,
        workspace_scope: input.workspace_scope,
      };
      const hashPayload = JSON.stringify({
        request_scope: requestScope,
        sources_consulted: [],
        passages: [],
        coverage_gaps: [...new Set(coverageGaps)].sort(),
        failures: [],
      });
      const reproducibilityHash = sha256Hex(hashPayload);
      return EvidencePackageSchema.parse({
        package_id: `evpack_${reproducibilityHash.slice(0, 16)}`,
        generated_at: generatedAt,
        request_scope: requestScope,
        sources_consulted: [],
        passages: [],
        coverage_gaps: [...new Set(coverageGaps)],
        failures: [],
        warnings: [
          "Authority distinction: passages with text_authority='authoritative_text' and rendition_kind='original_authoritative' represent official primary text; publisher_summary, commentary, translation, and generated_explanation passages are NOT authoritative legal text.",
        ],
        reproducibility_hash: reproducibilityHash,
      });
    }
  }

  // 1. Explicit fragment_ids
  if (input.fragment_ids && input.fragment_ids.length > 0) {
    for (const fragId of input.fragment_ids) {
      const loaded = await loadPassageByFragmentIdAsync(
        db,
        fragId,
        input.workspace_scope,
        input.evidence_ref,
        effectiveCtx,
      );
      if (!loaded.ok) {
        coverageGaps.push(loaded.reason);
        if (loaded.isFailure && loaded.sourceId) {
          failures.push({ source_id: loaded.sourceId, reason: loaded.reason });
        }
        continue;
      }
      recordPassage(loaded.passage, loaded.fixtureBacked);
    }
  }

  // 2. Explicit work_ids
  if (input.work_ids && input.work_ids.length > 0) {
    for (const workId of input.work_ids) {
      const overlayForWork = lookupOverlayEvidence(effectiveCtx, input.workspace_scope, {
        evidenceRef: input.evidence_ref,
        workId,
      });
      let work = db.getWork(workId, input.workspace_scope) ?? overlayForWork.records[0]?.work ?? null;

      // Tier 4 cold-start lookup for explicit public work_id if missing locally and in overlay
      if (
        !work &&
        !input.evidence_ref &&
        input.workspace_scope === "public" &&
        effectiveCtx.enableLiveAdapters
      ) {
        const cold = await runColdStartLiveLookup(
          { workId, asOf: input.as_of },
          input.workspace_scope,
          effectiveCtx,
        );
        warnings.push(...cold.warnings);
        work = cold.records[0]?.work ?? null;
      }

      if (!work) {
        coverageGaps.push(
          `Requested work_id "${workId}" was not found in workspace "${input.workspace_scope}".`,
        );
        continue;
      }
      consultedSourceIds.add(work.source_id);

      const history = await getLegalHistoryAsync(
        db,
        {
          work_id: workId,
          requested_date: input.as_of,
          workspace_scope: input.workspace_scope,
          evidence_ref: input.evidence_ref,
        },
        effectiveCtx,
      );

      let targetVersionId: string | null = history.matched_version_id;
      if (input.as_of && history.unsupported_date_requested) {
        coverageGaps.push(
          `Historical version for "${work.canonical_title}" as of ${input.as_of} is unsupported (${history.history_mode}).`,
        );
        warnings.push(...history.caveats);
        continue;
      }

      if (!targetVersionId) {
        const latest =
          history.versions.find((v) => v.is_latest_in_history) ??
          history.versions[history.versions.length - 1];
        targetVersionId = latest?.version_id ?? null;
      }

      if (!targetVersionId) {
        coverageGaps.push(`Work "${work.canonical_title}" has no recorded versions.`);
        continue;
      }

      const remaining = Math.max(0, input.max_passages - passageById.size);
      if (remaining === 0) break;

      const loaded = await loadPassagesByWorkAndVersionAsync(
        db,
        workId,
        targetVersionId,
        input.workspace_scope,
        remaining,
        input.evidence_ref,
        effectiveCtx,
      );
      coverageGaps.push(...loaded.gaps);
      failures.push(...loaded.failures);

      if (loaded.items.length === 0 && loaded.gaps.length === 0) {
        coverageGaps.push(
          `No hydrated fragments found for work "${work.canonical_title}" version "${targetVersionId}".`,
        );
      }
      for (const item of loaded.items) {
        recordPassage(item.passage, item.fixtureBacked);
      }
    }
  }

  // 3. Query-driven search fallback when neither fragment_ids nor work_ids were explicitly supplied
  const hasExplicitIds =
    (input.fragment_ids && input.fragment_ids.length > 0) ||
    (input.work_ids && input.work_ids.length > 0);

  if (!hasExplicitIds) {
    const searchRes = await planner.search(
      {
        query: input.query_or_topic,
        jurisdictions: input.jurisdictions,
        as_of: input.as_of,
        workspace_scope: input.workspace_scope,
        limit: input.max_passages,
      },
      {
        signal,
        evidenceOverlay: effectiveCtx.evidenceOverlay,
        sessionScope: effectiveCtx.sessionScope,
        onlineCorpusClient: effectiveCtx.onlineCorpusClient,
      },
    );

    const searchEvidenceRef = input.evidence_ref ?? searchRes.evidence_ref ?? undefined;

    for (const srcId of searchRes.coverage.sources_searched) {
      consultedSourceIds.add(srcId);
    }
    for (const missing of searchRes.coverage.sources_not_searched) {
      if (
        missing.reason.toLowerCase().includes("error") ||
        missing.reason.toLowerCase().includes("timed out") ||
        missing.reason.toLowerCase().includes("blocked")
      ) {
        failures.push(missing);
      } else {
        coverageGaps.push(`${missing.source_id}: ${missing.reason}`);
      }
    }
    warnings.push(...searchRes.warnings);

    for (const hit of searchRes.items) {
      // Strictly hydrate full verbatim text from SessionEvidenceOverlay or SQLite/OnlineCorpusClient.
      // NEVER copy hit.snippet into original_text!
      const loaded = await loadPassageByFragmentIdAsync(
        db,
        hit.fragment_id,
        input.workspace_scope,
        searchEvidenceRef,
        effectiveCtx,
      );
      if (loaded.ok) {
        recordPassage(loaded.passage, loaded.fixtureBacked);
      } else {
        const gapMsg = `Omitted unhydrated search hit "${hit.fragment_id}" (${hit.canonical_title} ${hit.anchor}, source=${hit.source_id}): ${loaded.reason} Snippet was NOT substituted as verbatim original_text.`;
        coverageGaps.push(gapMsg);
        if (loaded.isFailure) {
          failures.push({ source_id: hit.source_id, reason: gapMsg });
        }
      }
    }
  }

  // Assemble sources_consulted metadata
  const sourceById = new Map<string, SourceRecord>(
    db.getSources().map((s) => [s.source_id, s]),
  );

  const sourcesConsulted = [...consultedSourceIds]
    .sort()
    .map((sourceId) => {
      const rec = sourceById.get(sourceId);
      return {
        source_id: sourceId,
        lifecycle_status: rec?.lifecycle_status ?? ("fixture_verified" as const),
        operational_ingestion_gate:
          rec?.operational_ingestion_gate ?? ("unverified_pending_probe" as const),
        fixture_backed: fixtureBackedBySource.get(sourceId) ?? true,
        retrieved_at: latestRetrievedBySource.get(sourceId) ?? null,
      };
    });

  const passages = [...passageById.values()];

  // Explicit legal-authority and provenance disclaimers
  const nonAuthoritativeCount = passages.filter(
    (p) => p.text_authority !== "authoritative_text",
  ).length;
  const nonOriginalRenditionCount = passages.filter(
    (p) => p.rendition_kind !== "original_authoritative",
  ).length;
  const anyFixtureBacked = sourcesConsulted.some((s) => s.fixture_backed);

  warnings.push(
    "Authority distinction: passages with text_authority='authoritative_text' and rendition_kind='original_authoritative' represent official primary text; publisher_summary, commentary, translation, and generated_explanation passages are NOT authoritative legal text.",
  );
  if (nonAuthoritativeCount > 0) {
    warnings.push(
      `This evidence package contains ${nonAuthoritativeCount} non-authoritative passage(s) (summary/commentary/translation); verify against official primary instruments before relying on wording.`,
    );
  }
  if (nonOriginalRenditionCount > 0) {
    warnings.push(
      `This evidence package contains ${nonOriginalRenditionCount} non-original language rendition(s) (translation or summary).`,
    );
  }
  if (anyFixtureBacked) {
    warnings.push(
      "One or more sources in this evidence package are fixture_backed=true (SHA-256 verified local Phase 0 snapshots); snapshot hashes prove reproducibility of recorded bytes, not current live legislative status.",
    );
  }
  if (passages.length === 0) {
    coverageGaps.push("No passages matched the requested evidence package scope.");
  }

  const requestScope = {
    query_or_topic: input.query_or_topic,
    jurisdictions: input.jurisdictions ?? [],
    as_of: input.as_of ?? null,
    workspace_scope: input.workspace_scope,
  };

  // Deterministic reproducibility hash over canonical bundle payload
  const hashPayload = JSON.stringify({
    request_scope: requestScope,
    sources_consulted: sourcesConsulted,
    passages: passages.map((p) => ({
      fragment_id: p.fragment_id,
      version_id: p.version_id,
      anchor: p.anchor,
      snapshot_hash: p.snapshot_hash,
      text_authority: p.text_authority,
      original_text: p.original_text,
    })),
    coverage_gaps: [...new Set(coverageGaps)].sort(),
    failures: [...failures].sort((a, b) => a.source_id.localeCompare(b.source_id)),
  });

  const reproducibilityHash = sha256Hex(hashPayload);
  const packageId = `evpack_${reproducibilityHash.slice(0, 16)}`;

  return EvidencePackageSchema.parse({
    package_id: packageId,
    generated_at: generatedAt,
    request_scope: requestScope,
    sources_consulted: sourcesConsulted,
    passages,
    coverage_gaps: [...new Set(coverageGaps)],
    failures,
    warnings: [...new Set(warnings)],
    reproducibility_hash: reproducibilityHash,
  });
}
