import {
  type LegalCompareVersionsInput,
  LegalCompareVersionsInputSchema,
  type LegalCompareVersionsOutput,
  LegalCompareVersionsOutputSchema,
  type LegalHistoryInput,
  LegalHistoryInputSchema,
  type LegalHistoryOutput,
  LegalHistoryOutputSchema,
  type LegalVersion,
  type LegalWork,
  type SourceHistoryMode,
  type SupportedHistoryRange,
  type VersionDiffChunk,
} from "../contracts/index.js";
import type { LegalDatabase } from "../storage/database.js";
import { CorpusIntegrityError } from "../storage/online-corpus.js";
import { normalizeLegalText } from "../storage/search-adapter.js";
import type { RetainedEvidenceRecord } from "../storage/session-evidence.js";
import {
  type EvidenceBridgeContext,
  buildRetainedRecordsFromFetchResult,
  canonicalizeAnchorKey,
  hydrateLocalFragmentText,
  lookupOverlayEvidence,
  resolveScopeKey,
  runColdStartLiveLookup,
} from "./citations.js";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const LEGAL_EFFECT_DISCLAIMER =
  "Textual diff reflects recorded wording differences between two snapshots only and does not equate to legal effect, transitional applicability, implied repeal, or authoritative statutory construction.";

interface FragmentDiffRow {
  fragment_id: string;
  rendition_id: string;
  version_id: string;
  anchor: string;
  sequence_index: number;
  original_text: string;
  normalized_text: string;
  snapshot_hash: string;
  language: string;
  rendition_kind: string;
}

function deriveSupportedRange(versions: LegalVersion[]): SupportedHistoryRange {
  if (versions.length === 0) {
    return {
      from: null,
      to: null,
      complete: false,
      note: "No versions recorded in local storage for this work.",
    };
  }

  // Merge supported_history_range metadata across recorded versions
  const fromDates = versions
    .map((v) => v.supported_history_range.from)
    .filter((d): d is string => d !== null)
    .sort();
  const toDates = versions
    .map((v) => v.supported_history_range.to)
    .filter((d): d is string => d !== null)
    .sort();
  const anyOpenEnded = versions.some((v) => v.supported_history_range.to === null);
  const allComplete = versions.every((v) => v.supported_history_range.complete);
  const latest = versions.find((v) => v.is_latest_in_history) ?? versions[versions.length - 1]!;

  return {
    from: fromDates[0] ?? null,
    to: anyOpenEnded ? null : (toDates[toDates.length - 1] ?? null),
    complete: allComplete,
    note: latest.supported_history_range.note,
  };
}

/**
 * Resolves historical versions for a LegalWork with strict legal-time vs observation-time
 * separation and explicit honesty caveats when history is current_only, partial, or prospective.
 */
export function getLegalHistory(
  db: LegalDatabase,
  rawInput: LegalHistoryInput,
): LegalHistoryOutput {
  const input = LegalHistoryInputSchema.parse(rawInput);
  const work = db.getWork(input.work_id, input.workspace_scope);

  if (!work) {
    return LegalHistoryOutputSchema.parse({
      work_id: input.work_id,
      canonical_title: null,
      source_id: null,
      history_mode: "unknown",
      supported_range: {
        from: null,
        to: null,
        complete: false,
        note: `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
      },
      unsupported_date_requested: Boolean(input.requested_date),
      requested_date: input.requested_date ?? null,
      matched_version_id: null,
      versions: [],
      caveats: [
        `Work "${input.work_id}" does not exist in workspace "${input.workspace_scope}".`,
      ],
    });
  }

  const versions = db.getVersionsByWork(work.work_id, input.workspace_scope);
  const source = db.getSources().find((s) => s.source_id === work.source_id);
  const sourceHistoryMode: SourceHistoryMode | undefined = source?.capabilities.history_mode;

  const latest = versions.find((v) => v.is_latest_in_history) ?? versions[versions.length - 1];
  const historyMode = latest?.history_mode ?? "unknown";
  const supportedRange = deriveSupportedRange(versions);
  const caveats: string[] = [];

  if (historyMode === "current_only") {
    caveats.push(
      `Source ${work.source_id} provides current_only consolidated text (observed ${latest?.observed_at ?? "unknown"}); historical point-in-time states cannot be verified.`,
    );
  } else if (historyMode === "metadata_only") {
    caveats.push(
      `Source ${work.source_id} records bibliographic/metadata dates only, not a statutory in-force timeline.`,
    );
  }

  // Flag prospective / un-enforced future revisions (e.g., JP Civil Code 2029 UnEnforced, CH Fedlex 2029)
  const unenforcedFuture = versions.filter((v) => v.status === "not_yet_in_force");
  if (unenforcedFuture.length > 0) {
    const latestFutureDate = unenforcedFuture
      .map((v) => v.effective_from ?? v.version_label ?? "unknown")
      .sort()
      .at(-1);
    caveats.push(
      `Recorded history includes ${unenforcedFuture.length} prospective not_yet_in_force (UnEnforced) revision(s) extending up to ${latestFutureDate}; do not treat un-enforced revisions as currently in force.`,
    );
  }

  if (!supportedRange.complete) {
    caveats.push(`Partial historical coverage: ${supportedRange.note}`);
  }

  if (source?.capabilities.caveats) {
    for (const c of source.capabilities.caveats) {
      if (
        c.toLowerCase().includes("repeal") ||
        c.toLowerCase().includes("historical") ||
        c.toLowerCase().includes("current") ||
        c.toLowerCase().includes("unenforced") ||
        c.includes("历史") ||
        c.includes("废止")
      ) {
        caveats.push(`[${work.source_id}] ${c}`);
      }
    }
  }

  let unsupportedDateRequested = false;
  let matchedVersionId: string | null = null;
  const requestedDate = input.requested_date ?? null;

  if (requestedDate !== null) {
    if (!ISO_DATE_RE.test(requestedDate)) {
      unsupportedDateRequested = true;
      caveats.push(
        `Requested date "${requestedDate}" is not a valid YYYY-MM-DD date and could not be matched.`,
      );
    } else if (historyMode === "current_only" || historyMode === "metadata_only" || historyMode === "unknown") {
      unsupportedDateRequested = true;
      caveats.push(
        `Requested historical date ${requestedDate} is unsupported because work "${work.canonical_title}" has history_mode="${historyMode}".`,
      );
    } else {
      // Check bounds of supported_range
      const beforeStart = supportedRange.from !== null && requestedDate < supportedRange.from.slice(0, 10);
      const afterEnd = supportedRange.to !== null && requestedDate > supportedRange.to.slice(0, 10);

      if (beforeStart || afterEnd) {
        unsupportedDateRequested = true;
        caveats.push(
          `Requested date ${requestedDate} falls outside supported_history_range [${supportedRange.from ?? "unbounded"} .. ${supportedRange.to ?? "present"}] for "${work.canonical_title}".`,
        );
      } else {
        // Match versions whose [effective_from, effective_to] covers requestedDate
        const covering = versions.filter((v) => {
          const start = v.effective_from ?? v.enacted_date ?? v.published_date ?? v.decision_date;
          if (start && requestedDate < start.slice(0, 10)) return false;
          if (v.effective_to && requestedDate > v.effective_to.slice(0, 10)) return false;
          return true;
        });

        if (covering.length === 0) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${requestedDate} falls in an unrecorded gap between available snapshots for "${work.canonical_title}".`,
          );
        } else {
          // Pick the most recent version effective on or before requestedDate
          const sorted = [...covering].sort((a, b) => {
            const da = a.effective_from ?? a.enacted_date ?? a.published_date ?? "";
            const db = b.effective_from ?? b.enacted_date ?? b.published_date ?? "";
            return db.localeCompare(da);
          });
          matchedVersionId = sorted[0]!.version_id;
          if (sorted[0]!.status === "not_yet_in_force") {
            caveats.push(
              `Matched version "${sorted[0]!.version_label ?? sorted[0]!.version_id}" is a prospective not_yet_in_force revision scheduled to take effect on ${sorted[0]!.effective_from}.`,
            );
          }
        }
      }
    }
  }

  return LegalHistoryOutputSchema.parse({
    work_id: work.work_id,
    canonical_title: work.canonical_title,
    source_id: work.source_id,
    history_mode: historyMode,
    source_history_mode: sourceHistoryMode,
    supported_range: supportedRange,
    unsupported_date_requested: unsupportedDateRequested,
    requested_date: requestedDate,
    matched_version_id: matchedVersionId,
    versions,
    caveats: [...new Set(caveats)],
  });
}

function loadVersionFragmentsForDiff(
  db: LegalDatabase,
  workId: string,
  versionId: string,
  preferredLanguage: string,
  explicitLanguage?: string,
  anchorFilter?: string,
): { fragments: FragmentDiffRow[]; selectedLanguage: string | null } {
  const rows = db.db
    .prepare(
      `SELECT
         f.fragment_id,
         f.rendition_id,
         f.version_id,
         f.anchor,
         f.sequence_index,
         f.original_text,
         f.normalized_text,
         f.snapshot_hash,
         r.language,
         r.rendition_kind
       FROM fragments f
       JOIN language_renditions r ON r.rendition_id = f.rendition_id
       WHERE f.work_id = ? AND f.version_id = ?
       ORDER BY f.sequence_index ASC, f.fragment_id ASC`,
    )
    .all(workId, versionId) as unknown as FragmentDiffRow[];

  if (rows.length === 0) {
    return { fragments: [], selectedLanguage: null };
  }

  let filtered = rows;
  let selectedLanguage: string | null = null;

  if (explicitLanguage) {
    filtered = rows.filter((r) => r.language === explicitLanguage);
    selectedLanguage = explicitLanguage;
  } else {
    // Prefer original_authoritative in the work's original_language
    const origLangRows = rows.filter(
      (r) => r.language === preferredLanguage && r.rendition_kind === "original_authoritative",
    );
    if (origLangRows.length > 0) {
      filtered = origLangRows;
      selectedLanguage = preferredLanguage;
    } else {
      const firstLang = rows[0]!.language;
      filtered = rows.filter((r) => r.language === firstLang);
      selectedLanguage = firstLang;
    }
  }

  if (anchorFilter) {
    const targetKey = canonicalizeAnchorKey(anchorFilter);
    filtered = filtered.filter((r) => canonicalizeAnchorKey(r.anchor) === targetKey);
  }

  return { fragments: filtered, selectedLanguage };
}

/**
 * Aligns fragments by anchor between base_version_id and target_version_id,
 * computing deterministic unchanged/added/removed/modified chunks linked to snapshot hashes.
 */
export function compareLegalVersions(
  db: LegalDatabase,
  rawInput: LegalCompareVersionsInput,
): LegalCompareVersionsOutput {
  const input = LegalCompareVersionsInputSchema.parse(rawInput);
  const work = db.getWork(input.work_id, input.workspace_scope);
  if (!work) {
    throw new Error(
      `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
    );
  }

  const versions = db.getVersionsByWork(work.work_id, input.workspace_scope);
  const baseVersion = versions.find((v) => v.version_id === input.base_version_id);
  const targetVersion = versions.find((v) => v.version_id === input.target_version_id);

  if (!baseVersion) {
    throw new Error(
      `Base version "${input.base_version_id}" not found for work "${work.work_id}" in workspace "${input.workspace_scope}".`,
    );
  }
  if (!targetVersion) {
    throw new Error(
      `Target version "${input.target_version_id}" not found for work "${work.work_id}" in workspace "${input.workspace_scope}".`,
    );
  }

  const warnings: string[] = [];
  if (input.base_version_id === input.target_version_id) {
    warnings.push("base_version_id and target_version_id are identical.");
  }

  const baseData = loadVersionFragmentsForDiff(
    db,
    work.work_id,
    baseVersion.version_id,
    work.original_language,
    input.language,
    input.anchor,
  );
  const targetData = loadVersionFragmentsForDiff(
    db,
    work.work_id,
    targetVersion.version_id,
    work.original_language,
    input.language,
    input.anchor,
  );

  if (
    baseData.selectedLanguage &&
    targetData.selectedLanguage &&
    baseData.selectedLanguage !== targetData.selectedLanguage
  ) {
    warnings.push(
      `Language mismatch between base (${baseData.selectedLanguage}) and target (${targetData.selectedLanguage}); specify language explicitly for exact comparison.`,
    );
  }

  // Build deterministic anchor ordering preserving sequence_index
  const orderedKeys: string[] = [];
  const baseByKey = new Map<string, FragmentDiffRow>();
  const targetByKey = new Map<string, FragmentDiffRow>();

  for (const frag of baseData.fragments) {
    const key = canonicalizeAnchorKey(frag.anchor);
    if (!baseByKey.has(key)) {
      baseByKey.set(key, frag);
      orderedKeys.push(key);
    }
  }
  for (const frag of targetData.fragments) {
    const key = canonicalizeAnchorKey(frag.anchor);
    if (!targetByKey.has(key)) {
      targetByKey.set(key, frag);
      if (!baseByKey.has(key)) {
        orderedKeys.push(key);
      }
    }
  }

  const chunks: VersionDiffChunk[] = [];
  let whitespaceOnlyDiffCount = 0;

  for (const key of orderedKeys) {
    const b = baseByKey.get(key) ?? null;
    const t = targetByKey.get(key) ?? null;
    const anchorLabel = t?.anchor ?? b?.anchor ?? key;

    if (b && t) {
      const normBase = normalizeLegalText(b.original_text);
      const normTarget = normalizeLegalText(t.original_text);
      const isModified = normBase !== normTarget;
      if (!isModified && b.original_text !== t.original_text) {
        whitespaceOnlyDiffCount += 1;
      }
      chunks.push({
        anchor: anchorLabel,
        change_kind: isModified ? "modified" : "unchanged",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: b.snapshot_hash,
        base_text: b.original_text,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: t.snapshot_hash,
        target_text: t.original_text,
      });
    } else if (t && !b) {
      chunks.push({
        anchor: anchorLabel,
        change_kind: "added",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: null,
        base_text: null,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: t.snapshot_hash,
        target_text: t.original_text,
      });
    } else if (b && !t) {
      chunks.push({
        anchor: anchorLabel,
        change_kind: "removed",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: b.snapshot_hash,
        base_text: b.original_text,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: null,
        target_text: null,
      });
    }
  }

  if (whitespaceOnlyDiffCount > 0) {
    warnings.push(
      `${whitespaceOnlyDiffCount} unchanged chunk(s) differed only in NFKC/whitespace formatting (e.g. full-width vs ASCII spaces); original verbatim text is preserved in base_text and target_text.`,
    );
  }
  if (chunks.length === 0) {
    warnings.push(
      `No fragments matched for comparison${input.anchor ? ` on anchor "${input.anchor}"` : ""}.`,
    );
  }

  return LegalCompareVersionsOutputSchema.parse({
    work_id: work.work_id,
    base_version: baseVersion,
    target_version: targetVersion,
    chunks,
    legal_effect_disclaimer: LEGAL_EFFECT_DISCLAIMER,
    warnings,
  });
}

// ---------------------------------------------------------------------------
// 4-Tier Async Evidence-Aware History & Version Comparison
// ---------------------------------------------------------------------------

function evaluateWorkHistory(
  db: LegalDatabase,
  work: LegalWork,
  versions: LegalVersion[],
  requestedDate: string | null,
  extraCaveats: string[] = [],
): LegalHistoryOutput {
  const source = db.getSources().find((s) => s.source_id === work.source_id);
  const sourceHistoryMode: SourceHistoryMode | undefined = source?.capabilities.history_mode;

  const sortedVersions = [...versions].sort((a, b) => {
    const da = a.effective_from ?? a.published_date ?? a.enacted_date ?? a.decision_date ?? "";
    const dbDate = b.effective_from ?? b.published_date ?? b.enacted_date ?? b.decision_date ?? "";
    if (da !== dbDate) return da.localeCompare(dbDate);
    return a.version_id.localeCompare(b.version_id);
  });

  const latest =
    sortedVersions.find((v) => v.is_latest_in_history) ??
    sortedVersions[sortedVersions.length - 1];
  const historyMode = latest?.history_mode ?? "unknown";
  const supportedRange = deriveSupportedRange(sortedVersions);
  const caveats: string[] = [...extraCaveats];

  if (historyMode === "current_only") {
    caveats.push(
      `Source ${work.source_id} provides current_only consolidated text (observed ${latest?.observed_at ?? "unknown"}); historical point-in-time states cannot be verified.`,
    );
  } else if (historyMode === "metadata_only") {
    caveats.push(
      `Source ${work.source_id} records bibliographic/metadata dates only, not a statutory in-force timeline.`,
    );
  }

  const unenforcedFuture = sortedVersions.filter((v) => v.status === "not_yet_in_force");
  if (unenforcedFuture.length > 0) {
    const latestFutureDate = unenforcedFuture
      .map((v) => v.effective_from ?? v.version_label ?? "unknown")
      .sort()
      .at(-1);
    caveats.push(
      `Recorded history includes ${unenforcedFuture.length} prospective not_yet_in_force (UnEnforced) revision(s) extending up to ${latestFutureDate}; do not treat un-enforced revisions as currently in force.`,
    );
  }

  if (!supportedRange.complete) {
    caveats.push(`Partial historical coverage: ${supportedRange.note}`);
  }

  if (source?.capabilities.caveats) {
    for (const c of source.capabilities.caveats) {
      if (
        c.toLowerCase().includes("repeal") ||
        c.toLowerCase().includes("historical") ||
        c.toLowerCase().includes("current") ||
        c.toLowerCase().includes("unenforced") ||
        c.includes("历史") ||
        c.includes("废止")
      ) {
        caveats.push(`[${work.source_id}] ${c}`);
      }
    }
  }

  let unsupportedDateRequested = false;
  let matchedVersionId: string | null = null;

  if (requestedDate !== null) {
    if (!ISO_DATE_RE.test(requestedDate)) {
      unsupportedDateRequested = true;
      caveats.push(
        `Requested date "${requestedDate}" is not a valid YYYY-MM-DD date and could not be matched.`,
      );
    } else if (
      historyMode === "current_only" ||
      historyMode === "metadata_only" ||
      historyMode === "unknown"
    ) {
      unsupportedDateRequested = true;
      caveats.push(
        `Requested historical date ${requestedDate} is unsupported because work "${work.canonical_title}" has history_mode="${historyMode}".`,
      );
    } else {
      const beforeStart =
        supportedRange.from !== null && requestedDate < supportedRange.from.slice(0, 10);
      const afterEnd =
        supportedRange.to !== null && requestedDate > supportedRange.to.slice(0, 10);

      if (beforeStart || afterEnd) {
        unsupportedDateRequested = true;
        caveats.push(
          `Requested date ${requestedDate} falls outside supported_history_range [${supportedRange.from ?? "unbounded"} .. ${supportedRange.to ?? "present"}] for "${work.canonical_title}".`,
        );
      } else {
        const covering = sortedVersions.filter((v) => {
          const start =
            v.effective_from ?? v.enacted_date ?? v.published_date ?? v.decision_date;
          if (start && requestedDate < start.slice(0, 10)) return false;
          if (v.effective_to && requestedDate > v.effective_to.slice(0, 10)) return false;
          return true;
        });

        if (covering.length === 0) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${requestedDate} falls in an unrecorded gap between available snapshots for "${work.canonical_title}".`,
          );
        } else {
          const sorted = [...covering].sort((a, b) => {
            const da = a.effective_from ?? a.enacted_date ?? a.published_date ?? "";
            const dbDate = b.effective_from ?? b.enacted_date ?? b.published_date ?? "";
            return dbDate.localeCompare(da);
          });
          matchedVersionId = sorted[0]!.version_id;
          if (sorted[0]!.status === "not_yet_in_force") {
            caveats.push(
              `Matched version "${sorted[0]!.version_label ?? sorted[0]!.version_id}" is a prospective not_yet_in_force revision scheduled to take effect on ${sorted[0]!.effective_from}.`,
            );
          }
        }
      }
    }
  }

  return LegalHistoryOutputSchema.parse({
    work_id: work.work_id,
    canonical_title: work.canonical_title,
    source_id: work.source_id,
    history_mode: historyMode,
    source_history_mode: sourceHistoryMode,
    supported_range: supportedRange,
    unsupported_date_requested: unsupportedDateRequested,
    requested_date: requestedDate,
    matched_version_id: matchedVersionId,
    versions: sortedVersions,
    caveats: [...new Set(caveats)],
  });
}

function selectLanguageAndAnchorRows(
  rows: FragmentDiffRow[],
  preferredLanguage: string,
  explicitLanguage?: string,
  anchorFilter?: string,
): { fragments: FragmentDiffRow[]; selectedLanguage: string | null } {
  if (rows.length === 0) {
    return { fragments: [], selectedLanguage: null };
  }

  let filtered = rows;
  let selectedLanguage: string | null = null;

  if (explicitLanguage) {
    filtered = rows.filter((r) => r.language === explicitLanguage);
    selectedLanguage = explicitLanguage;
  } else {
    const origLangRows = rows.filter(
      (r) => r.language === preferredLanguage && r.rendition_kind === "original_authoritative",
    );
    if (origLangRows.length > 0) {
      filtered = origLangRows;
      selectedLanguage = preferredLanguage;
    } else {
      const firstLang = rows[0]!.language;
      filtered = rows.filter((r) => r.language === firstLang);
      selectedLanguage = firstLang;
    }
  }

  if (anchorFilter) {
    const targetKey = canonicalizeAnchorKey(anchorFilter);
    filtered = filtered.filter((r) => canonicalizeAnchorKey(r.anchor) === targetKey);
  }

  return { fragments: filtered, selectedLanguage };
}

/**
 * 4-Tier Evidence-Aware History Resolver:
 * Seamlessly resolves live-only works retained in SessionEvidenceOverlay (with or without
 * explicit `evidence_ref`), durable SQLite works, and optional live `adapter.history()` calls.
 */
export async function getLegalHistoryAsync(
  db: LegalDatabase,
  rawInput: LegalHistoryInput,
  ctx?: EvidenceBridgeContext,
): Promise<LegalHistoryOutput> {
  const input = LegalHistoryInputSchema.parse(rawInput);

  // Tier 1: Explicit evidence_ref pinned by caller (fail closed if invalid)
  if (input.evidence_ref) {
    const overlayLookup = lookupOverlayEvidence(ctx, input.workspace_scope, {
      evidenceRef: input.evidence_ref,
      workId: input.work_id,
    });
    if (overlayLookup.handleInvalid || overlayLookup.records.length === 0) {
      return LegalHistoryOutputSchema.parse({
        work_id: input.work_id,
        canonical_title: null,
        source_id: null,
        history_mode: "unknown",
        supported_range: {
          from: null,
          to: null,
          complete: false,
          note: `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
        },
        unsupported_date_requested: Boolean(input.requested_date),
        requested_date: input.requested_date ?? null,
        matched_version_id: null,
        versions: [],
        caveats: [
          `Work "${input.work_id}" was not found for the supplied evidence_ref in workspace "${input.workspace_scope}".`,
        ],
      });
    }
    const work = overlayLookup.records[0]!.work;
    const versionsById = new Map<string, LegalVersion>();
    for (const rec of overlayLookup.records) {
      versionsById.set(rec.version.version_id, rec.version);
    }
    return evaluateWorkHistory(
      db,
      work,
      [...versionsById.values()],
      input.requested_date ?? null,
    );
  }

  // Tier 3: Durable SQLite canonical timeline takes precedence when evidence_ref is omitted
  const dbWork = db.getWork(input.work_id, input.workspace_scope);
  if (dbWork) {
    const dbVersions = db.getVersionsByWork(dbWork.work_id, input.workspace_scope);
    if (dbVersions.length > 0) {
      return evaluateWorkHistory(db, dbWork, dbVersions, input.requested_date ?? null);
    }
  }

  // Tier 2: Implicit same-scope SessionEvidenceOverlay fallback for live-only works
  const overlayLookup = lookupOverlayEvidence(ctx, input.workspace_scope, {
    workId: input.work_id,
  });

  let work: LegalWork | null = dbWork ?? overlayLookup.records[0]?.work ?? null;
  const versionsById = new Map<string, LegalVersion>();
  for (const rec of overlayLookup.records) {
    if (!versionsById.has(rec.version.version_id)) {
      versionsById.set(rec.version.version_id, rec.version);
    }
  }

  const extraCaveats: string[] = [];

  // Tier 4: Optional live adapter history / cold-start lookup (public workspace only)
  if (
    input.workspace_scope === "public" &&
    ctx?.enableLiveAdapters &&
    ctx.adapters &&
    ctx.adapters.length > 0
  ) {
    if (!work && !input.evidence_ref) {
      const cold = await runColdStartLiveLookup(
        { workId: input.work_id, asOf: input.requested_date },
        input.workspace_scope,
        ctx,
      );
      extraCaveats.push(...cold.warnings);
      if (cold.records.length > 0) {
        work = cold.records[0]!.work;
        for (const rec of cold.records) {
          versionsById.set(rec.version.version_id, rec.version);
        }
      }
    }

    if (work && (!dbWork || versionsById.size === 0)) {
      const matchingAdapter = ctx.adapters.find((a) => a.sourceId === work!.source_id);
      if (matchingAdapter && typeof matchingAdapter.history === "function") {
        const gate = matchingAdapter.complianceGate();
        if (gate.live_requests_allowed) {
          const pubIds = Object.values(work.publisher_identifiers);
          try {
            const histRes = await matchingAdapter.history(
              {
                work_id: work.work_id,
                publisher_identifier: pubIds[0],
                requested_date: input.requested_date,
              },
              ctx.signal,
            );
            for (const v of histRes.versions) {
              if (!versionsById.has(v.version_id)) {
                versionsById.set(v.version_id, v);
              }
            }
            extraCaveats.push(...histRes.caveats);
          } catch (err) {
            extraCaveats.push(
              `Live history lookup via ${matchingAdapter.sourceId} failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }
  }

  if (!work) {
    return LegalHistoryOutputSchema.parse({
      work_id: input.work_id,
      canonical_title: null,
      source_id: null,
      history_mode: "unknown",
      supported_range: {
        from: null,
        to: null,
        complete: false,
        note: `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
      },
      unsupported_date_requested: Boolean(input.requested_date),
      requested_date: input.requested_date ?? null,
      matched_version_id: null,
      versions: [],
      caveats: [
        `Work "${input.work_id}" does not exist in workspace "${input.workspace_scope}".`,
      ],
    });
  }

  return evaluateWorkHistory(
    db,
    work,
    [...versionsById.values()],
    input.requested_date ?? null,
    extraCaveats,
  );
}

/**
 * 4-Tier Evidence-Aware Version Comparison:
 * Supports live-only session-retained versions (with or without explicit `evidence_ref`),
 * transparent online hydration for `text_stored_locally = 0` fragments (rejecting tampered bytes),
 * and bounded live fetch fallback for missing version fragments on public works.
 */
export async function compareLegalVersionsAsync(
  db: LegalDatabase,
  rawInput: LegalCompareVersionsInput,
  ctx?: EvidenceBridgeContext,
): Promise<LegalCompareVersionsOutput> {
  const input = LegalCompareVersionsInputSchema.parse(rawInput);

  // Tier 1 / Tier 2: SessionEvidenceOverlay
  const overlayLookup = lookupOverlayEvidence(ctx, input.workspace_scope, {
    evidenceRef: input.evidence_ref,
    workId: input.work_id,
  });

  if (overlayLookup.handleInvalid) {
    throw new Error(
      `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
    );
  }

  const dbWork = db.getWork(input.work_id, input.workspace_scope);
  const work: LegalWork | null = dbWork ?? overlayLookup.records[0]?.work ?? null;

  if (!work) {
    throw new Error(
      `Work "${input.work_id}" was not found in workspace "${input.workspace_scope}".`,
    );
  }

  // Collect versions from SQLite + overlay
  const versionsById = new Map<string, LegalVersion>();
  if (dbWork) {
    for (const v of db.getVersionsByWork(work.work_id, input.workspace_scope)) {
      versionsById.set(v.version_id, v);
    }
  }
  for (const rec of overlayLookup.records) {
    if (!versionsById.has(rec.version.version_id)) {
      versionsById.set(rec.version.version_id, rec.version);
    }
  }

  // Also check overlay directly by base_version_id / target_version_id when evidence_ref is omitted
  const extraOverlayRecords: RetainedEvidenceRecord[] = [...overlayLookup.records];
  if (!input.evidence_ref) {
    for (const vid of [input.base_version_id, input.target_version_id]) {
      const byVer = lookupOverlayEvidence(ctx, input.workspace_scope, {
        versionId: vid,
        workId: input.work_id,
      });
      for (const rec of byVer.records) {
        if (!versionsById.has(rec.version.version_id)) {
          versionsById.set(rec.version.version_id, rec.version);
        }
        if (
          !extraOverlayRecords.some(
            (e) => e.fragment.fragment_id === rec.fragment.fragment_id,
          )
        ) {
          extraOverlayRecords.push(rec);
        }
      }
    }
  }

  // Tier 4: If either version is missing and public live adapters are permitted, try fetching from adapter
  if (
    (!versionsById.has(input.base_version_id) ||
      !versionsById.has(input.target_version_id)) &&
    input.workspace_scope === "public" &&
    ctx?.enableLiveAdapters &&
    ctx.adapters
  ) {
    const adapter = ctx.adapters.find((a) => a.sourceId === work.source_id);
    if (adapter && adapter.complianceGate().live_requests_allowed) {
      for (const missingVid of [input.base_version_id, input.target_version_id]) {
        if (versionsById.has(missingVid)) continue;
        try {
          const fetchRes = await adapter.fetch(
            {
              work_id: work.work_id,
              version_id: missingVid,
              anchor: input.anchor,
              language: input.language,
              workspace_scope: "public",
            },
            ctx.signal,
          );
          const recs = buildRetainedRecordsFromFetchResult(fetchRes);
          if (recs.length > 0) {
            const scopeKey = resolveScopeKey(ctx, input.workspace_scope);
            if (ctx.evidenceOverlay && scopeKey) {
              ctx.evidenceOverlay.retain(scopeKey, recs, {
                queryContext: `compare:${work.work_id}:${missingVid}`,
              });
            }
            for (const rec of recs) {
              versionsById.set(rec.version.version_id, rec.version);
              extraOverlayRecords.push(rec);
            }
          }
        } catch {
          // Will report missing version below cleanly
        }
      }
    }
  }

  const baseVersion = versionsById.get(input.base_version_id);
  const targetVersion = versionsById.get(input.target_version_id);

  if (!baseVersion) {
    throw new Error(
      `Base version "${input.base_version_id}" not found for work "${work.work_id}" in workspace "${input.workspace_scope}".`,
    );
  }
  if (!targetVersion) {
    throw new Error(
      `Target version "${input.target_version_id}" not found for work "${work.work_id}" in workspace "${input.workspace_scope}".`,
    );
  }

  const warnings: string[] = [];
  if (input.base_version_id === input.target_version_id) {
    warnings.push("base_version_id and target_version_id are identical.");
  }

  const collectVersionRows = async (versionId: string): Promise<FragmentDiffRow[]> => {
    const byFragId = new Map<string, FragmentDiffRow>();

    // Overlay records for this version
    for (const rec of extraOverlayRecords) {
      if (rec.version.version_id !== versionId) continue;
      byFragId.set(rec.fragment.fragment_id, {
        fragment_id: rec.fragment.fragment_id,
        rendition_id: rec.rendition.rendition_id,
        version_id: rec.version.version_id,
        anchor: rec.fragment.anchor,
        sequence_index: rec.fragment.sequence_index,
        original_text: rec.fragment.original_text,
        normalized_text: rec.fragment.normalized_text,
        snapshot_hash: rec.fragment.snapshot_hash,
        language: rec.rendition.language,
        rendition_kind: rec.rendition.rendition_kind,
      });
    }

    // Durable SQLite records for this version (with Tier-3 online hydration)
    if (dbWork) {
      const sqlRows = db.db
        .prepare(
          `SELECT
             f.fragment_id,
             f.rendition_id,
             f.version_id,
             f.anchor,
             f.sequence_index,
             f.original_text,
             f.normalized_text,
             f.text_stored_locally,
             f.snapshot_hash,
             r.language,
             r.rendition_kind
           FROM fragments f
           JOIN language_renditions r ON r.rendition_id = f.rendition_id
           WHERE f.work_id = ? AND f.version_id = ?
           ORDER BY f.sequence_index ASC, f.fragment_id ASC`,
        )
        .all(work.work_id, versionId) as unknown as Array<
        FragmentDiffRow & { text_stored_locally: number }
      >;

      for (const row of sqlRows) {
        if (byFragId.has(row.fragment_id)) continue;
        let text = row.original_text;
        if (row.text_stored_locally === 0) {
          const hydrated = await hydrateLocalFragmentText(
            db,
            row.fragment_id,
            input.workspace_scope,
            ctx,
          );
          if (!hydrated.ok) {
            if (hydrated.integrityError) {
              throw new CorpusIntegrityError(hydrated.reason);
            }
            warnings.push(
              `Could not hydrate fragment "${row.fragment_id}" (${row.anchor}) for version comparison: ${hydrated.reason}`,
            );
            continue;
          }
          text = hydrated.text;
        }
        byFragId.set(row.fragment_id, {
          fragment_id: row.fragment_id,
          rendition_id: row.rendition_id,
          version_id: row.version_id,
          anchor: row.anchor,
          sequence_index: row.sequence_index,
          original_text: text,
          normalized_text: normalizeLegalText(text),
          snapshot_hash: row.snapshot_hash,
          language: row.language,
          rendition_kind: row.rendition_kind,
        });
      }
    }

    return [...byFragId.values()].sort(
      (a, b) => a.sequence_index - b.sequence_index || a.fragment_id.localeCompare(b.fragment_id),
    );
  };

  const baseRawRows = await collectVersionRows(baseVersion.version_id);
  const targetRawRows = await collectVersionRows(targetVersion.version_id);

  const baseData = selectLanguageAndAnchorRows(
    baseRawRows,
    work.original_language,
    input.language,
    input.anchor,
  );
  const targetData = selectLanguageAndAnchorRows(
    targetRawRows,
    work.original_language,
    input.language,
    input.anchor,
  );

  if (
    baseData.selectedLanguage &&
    targetData.selectedLanguage &&
    baseData.selectedLanguage !== targetData.selectedLanguage
  ) {
    warnings.push(
      `Language mismatch between base (${baseData.selectedLanguage}) and target (${targetData.selectedLanguage}); specify language explicitly for exact comparison.`,
    );
  }

  const orderedKeys: string[] = [];
  const baseByKey = new Map<string, FragmentDiffRow>();
  const targetByKey = new Map<string, FragmentDiffRow>();

  for (const frag of baseData.fragments) {
    const key = canonicalizeAnchorKey(frag.anchor);
    if (!baseByKey.has(key)) {
      baseByKey.set(key, frag);
      orderedKeys.push(key);
    }
  }
  for (const frag of targetData.fragments) {
    const key = canonicalizeAnchorKey(frag.anchor);
    if (!targetByKey.has(key)) {
      targetByKey.set(key, frag);
      if (!baseByKey.has(key)) {
        orderedKeys.push(key);
      }
    }
  }

  const chunks: VersionDiffChunk[] = [];
  let whitespaceOnlyDiffCount = 0;

  for (const key of orderedKeys) {
    const b = baseByKey.get(key) ?? null;
    const t = targetByKey.get(key) ?? null;
    const anchorLabel = t?.anchor ?? b?.anchor ?? key;

    if (b && t) {
      const normBase = normalizeLegalText(b.original_text);
      const normTarget = normalizeLegalText(t.original_text);
      const isModified = normBase !== normTarget;
      if (!isModified && b.original_text !== t.original_text) {
        whitespaceOnlyDiffCount += 1;
      }
      chunks.push({
        anchor: anchorLabel,
        change_kind: isModified ? "modified" : "unchanged",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: b.snapshot_hash,
        base_text: b.original_text,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: t.snapshot_hash,
        target_text: t.original_text,
      });
    } else if (t && !b) {
      chunks.push({
        anchor: anchorLabel,
        change_kind: "added",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: null,
        base_text: null,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: t.snapshot_hash,
        target_text: t.original_text,
      });
    } else if (b && !t) {
      chunks.push({
        anchor: anchorLabel,
        change_kind: "removed",
        base_version_id: baseVersion.version_id,
        base_snapshot_hash: b.snapshot_hash,
        base_text: b.original_text,
        target_version_id: targetVersion.version_id,
        target_snapshot_hash: null,
        target_text: null,
      });
    }
  }

  if (whitespaceOnlyDiffCount > 0) {
    warnings.push(
      `${whitespaceOnlyDiffCount} unchanged chunk(s) differed only in NFKC/whitespace formatting (e.g. full-width vs ASCII spaces); original verbatim text is preserved in base_text and target_text.`,
    );
  }
  if (chunks.length === 0) {
    warnings.push(
      `No fragments matched for comparison${input.anchor ? ` on anchor "${input.anchor}"` : ""}.`,
    );
  }

  return LegalCompareVersionsOutputSchema.parse({
    work_id: work.work_id,
    base_version: baseVersion,
    target_version: targetVersion,
    chunks,
    legal_effect_disclaimer: LEGAL_EFFECT_DISCLAIMER,
    warnings: [...new Set(warnings)],
  });
}
