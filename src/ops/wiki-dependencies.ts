import { z } from "zod";
import {
  AuthorityLevelSchema,
  CitationRelationTypeSchema,
  OperationalIngestionGateSchema,
  VersionStatusSchema,
  WorkspaceScopeSchema,
  type AuthorityLevel,
  type CitationRelationType,
  type OperationalIngestionGate,
  type VersionStatus,
  type WorkspaceScope,
} from "../contracts/entities.js";

// ---------------------------------------------------------------------------
// Core Constants & Enums
// ---------------------------------------------------------------------------

export const WIKI_PAGE_STATUSES = [
  "verified",
  "stale_needs_reverification",
  "draft",
  "archived",
] as const;

export const WikiPageStatusSchema = z.enum(WIKI_PAGE_STATUSES);
export type WikiPageStatus = z.infer<typeof WikiPageStatusSchema>;

export const WIKI_STALENESS_REASON_CODES = [
  "snapshot_hash_changed",
  "content_sha256_changed",
  "fragment_or_work_removed",
  "version_status_changed",
  "source_gate_changed",
  "new_related_authority_added",
  "prospective_commencement_reached",
  "watched_domain_new_enactment",
  "epoch_rollback_requires_recheck",
] as const;

export const WikiStalenessReasonCodeSchema = z.enum(
  WIKI_STALENESS_REASON_CODES,
);
export type WikiStalenessReasonCode = z.infer<
  typeof WikiStalenessReasonCodeSchema
>;

export const INVALIDATING_DIRECT_RELATION_TYPES = [
  "amends",
  "repeals",
  "supersedes",
  "interprets",
  "implements",
] as const;
export type InvalidatingDirectRelationType =
  (typeof INVALIDATING_DIRECT_RELATION_TYPES)[number];

export const INVALIDATING_INVERSE_RELATION_TYPES = [
  "amended_by",
  "repealed_by",
  "superseded_by",
  "interpreted_by",
  "implemented_by",
] as const;
export type InvalidatingInverseRelationType =
  (typeof INVALIDATING_INVERSE_RELATION_TYPES)[number];

const INVALIDATING_DIRECT_RELATION_SET = new Set<string>(
  INVALIDATING_DIRECT_RELATION_TYPES,
);

const INVALIDATING_INVERSE_TO_DIRECT: Readonly<
  Record<InvalidatingInverseRelationType, InvalidatingDirectRelationType>
> = {
  amended_by: "amends",
  repealed_by: "repeals",
  superseded_by: "supersedes",
  interpreted_by: "interprets",
  implemented_by: "implements",
};

const RESTRICTED_OR_BLOCKED_GATES = new Set<OperationalIngestionGate>([
  "restricted_by_robots_txt",
  "blocked_by_authentication_and_database_copyright",
  "blocked_by_authentication",
  "secondary_reference_only",
  "unverified_pending_probe",
]);

const NON_ENACTMENT_AUTHORITY_LEVELS = new Set<AuthorityLevel>([
  "scholarly_secondary",
]);

// ---------------------------------------------------------------------------
// Data Schemas & Interfaces (Pure, Zero-SQLite-Coupled)
// ---------------------------------------------------------------------------

export const WikiClaimAnchorSchema = z.object({
  workspace_scope: WorkspaceScopeSchema,
  page_slug: z.string().min(1),
  claim_id: z.string().min(1),
  claim_type: z.string().min(1),
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  fragment_id: z.string().min(1),
  anchored_snapshot_hash: z.string().min(1),
  anchored_content_sha256: z.string().min(1).nullable().optional(),
  anchored_version_status: VersionStatusSchema,
  source_id: z.string().min(1).nullable().optional(),
});
export type WikiClaimAnchor = z.infer<typeof WikiClaimAnchorSchema>;

export const WikiPageMetadataSchema = z.object({
  workspace_scope: WorkspaceScopeSchema,
  slug: z.string().min(1),
  status: WikiPageStatusSchema,
  verified_epoch: z.number().int().nonnegative(),
  valid_as_of_date: z.string().min(1).nullable().optional(),
  watched_jurisdictions: z.array(z.string().min(1)),
  watched_topics: z.array(z.string().min(1)),
  text_authority: z.literal("generated_explanation").optional(),
});
export type WikiPageMetadata = z.infer<typeof WikiPageMetadataSchema>;

export const FragmentPinDeltaSchema = z.object({
  fragment_id: z.string().min(1),
  work_id: z.string().min(1).optional(),
  version_id: z.string().min(1).optional(),
  before_snapshot_hash: z.string().min(1).nullable().optional(),
  after_snapshot_hash: z.string().min(1).nullable().optional(),
  before_content_sha256: z.string().min(1).nullable().optional(),
  after_content_sha256: z.string().min(1).nullable().optional(),
});
export type FragmentPinDelta = z.infer<typeof FragmentPinDeltaSchema>;

export const VersionStatusChangeSchema = z.object({
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  before_status: VersionStatusSchema.optional(),
  after_status: VersionStatusSchema,
  effective_date: z.string().min(1).nullable().optional(),
  reason: z.string().min(1).optional(),
});
export type VersionStatusChange = z.infer<typeof VersionStatusChangeSchema>;

export const SourceGateChangeSchema = z.object({
  source_id: z.string().min(1),
  before_gate: OperationalIngestionGateSchema.optional(),
  after_gate: OperationalIngestionGateSchema,
  reason: z.string().min(1).optional(),
});
export type SourceGateChange = z.infer<typeof SourceGateChangeSchema>;

export const NewRelationEdgeSchema = z.object({
  relation_id: z.string().min(1).optional(),
  source_work_id: z.string().min(1),
  target_work_id: z.string().min(1),
  relation_type: CitationRelationTypeSchema,
  effective_date: z.string().min(1).nullable().optional(),
});
export type NewRelationEdge = z.infer<typeof NewRelationEdgeSchema>;

export const ProspectiveCommencementSchema = z.object({
  work_id: z.string().min(1),
  version_id: z.string().min(1),
  effective_from: z.string().min(1),
  current_status: VersionStatusSchema.optional(),
  jurisdiction_id: z.string().min(1).optional(),
  topic_tags: z.array(z.string().min(1)).optional(),
});
export type ProspectiveCommencement = z.infer<
  typeof ProspectiveCommencementSchema
>;

export const NewEnactmentEventSchema = z.object({
  work_id: z.string().min(1),
  jurisdiction_id: z.string().min(1),
  topic_tags: z.array(z.string().min(1)),
  authority_level: AuthorityLevelSchema,
  canonical_title: z.string().min(1).optional(),
  effective_from: z.string().min(1).nullable().optional(),
});
export type NewEnactmentEvent = z.infer<typeof NewEnactmentEventSchema>;

export const CorpusChangeEventSchema = z.object({
  workspace_scope: WorkspaceScopeSchema.optional(),
  changed_fragment_ids: z.array(z.string().min(1)),
  removed_fragment_ids: z.array(z.string().min(1)),
  changed_work_ids: z.array(z.string().min(1)),
  removed_work_ids: z.array(z.string().min(1)).optional(),
  before_after_pins: z.array(FragmentPinDeltaSchema),
  status_changes: z.array(VersionStatusChangeSchema),
  gate_changes: z.array(SourceGateChangeSchema),
  new_relation_edges: z.array(NewRelationEdgeSchema),
  prospective_commencements: z.array(ProspectiveCommencementSchema),
  new_enactments: z.array(NewEnactmentEventSchema),
  current_civil_date: z.string().min(1),
  new_epoch: z.number().int().nonnegative(),
  is_rollback: z.boolean(),
  rollback_to_epoch: z.number().int().nonnegative().optional(),
});
export type CorpusChangeEvent = z.infer<typeof CorpusChangeEventSchema>;

export const WikiStalenessReasonSchema = z.object({
  code: WikiStalenessReasonCodeSchema,
  detail: z.string().min(1),
  claim_id: z.string().min(1).optional(),
  work_id: z.string().min(1).optional(),
  version_id: z.string().min(1).optional(),
  fragment_id: z.string().min(1).optional(),
  source_id: z.string().min(1).optional(),
  related_work_id: z.string().min(1).optional(),
  relation_type: CitationRelationTypeSchema.optional(),
  effective_from: z.string().min(1).optional(),
  matched_jurisdiction: z.string().min(1).optional(),
  matched_topics: z.array(z.string().min(1)).optional(),
});
export type WikiStalenessReason = z.infer<typeof WikiStalenessReasonSchema>;

export const WikiInvalidationDecisionSchema = z.object({
  workspace_scope: WorkspaceScopeSchema,
  slug: z.string().min(1),
  current_status: WikiPageStatusSchema,
  next_status: WikiPageStatusSchema,
  should_invalidate: z.boolean(),
  reasons: z.array(WikiStalenessReasonSchema),
  affected_claim_ids: z.array(z.string().min(1)),
  summary: z.string().min(1),
});
export type WikiInvalidationDecision = z.infer<
  typeof WikiInvalidationDecisionSchema
>;

// ---------------------------------------------------------------------------
// Deterministic Helpers
// ---------------------------------------------------------------------------

const ISO_CIVIL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function makeWikiPageKey(
  workspaceScope: WorkspaceScope,
  slug: string,
): string {
  return JSON.stringify([workspaceScope, slug]);
}

export function isRestrictedOrBlockedGate(
  gate: OperationalIngestionGate,
): boolean {
  return RESTRICTED_OR_BLOCKED_GATES.has(gate);
}

export function isIsoCivilDate(value: string): boolean {
  const match = ISO_CIVIL_DATE_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function compareIsoCivilDates(a: string, b: string): -1 | 0 | 1 {
  if (!isIsoCivilDate(a)) {
    throw new Error(`Invalid ISO civil date (expected YYYY-MM-DD): ${a}`);
  }
  if (!isIsoCivilDate(b)) {
    throw new Error(`Invalid ISO civil date (expected YYYY-MM-DD): ${b}`);
  }
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function normalizeHash(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

function matchesWatchedDomain(
  watchedJurisdictions: readonly string[],
  watchedTopics: readonly string[],
  jurisdictionId: string | undefined,
  topicTags: readonly string[] | undefined,
): { matchedJurisdiction: string; matchedTopics: string[] } | null {
  if (
    !jurisdictionId ||
    !topicTags ||
    topicTags.length === 0 ||
    watchedJurisdictions.length === 0 ||
    watchedTopics.length === 0
  ) {
    return null;
  }

  const normalizedWatchedJurisdictions = new Set(
    watchedJurisdictions.map(normalizeToken),
  );
  const normalizedTargetJurisdiction = normalizeToken(jurisdictionId);
  const jurisdictionMatched =
    normalizedWatchedJurisdictions.has("*") ||
    normalizedWatchedJurisdictions.has(normalizedTargetJurisdiction);
  if (!jurisdictionMatched) {
    return null;
  }

  const normalizedWatchedTopics = new Set(watchedTopics.map(normalizeToken));
  const wildcardTopics = normalizedWatchedTopics.has("*");
  const matchedTopicsSet = new Set<string>();
  for (const tag of topicTags) {
    const normalizedTag = normalizeToken(tag);
    if (wildcardTopics || normalizedWatchedTopics.has(normalizedTag)) {
      matchedTopicsSet.add(normalizedTag);
    }
  }

  if (matchedTopicsSet.size === 0) {
    return null;
  }

  return {
    matchedJurisdiction: normalizedTargetJurisdiction,
    matchedTopics: [...matchedTopicsSet].sort(compareStrings),
  };
}

function isEventApplicableToWorkspace(
  eventScope: WorkspaceScope | undefined,
  pageScope: WorkspaceScope,
): boolean {
  if (!eventScope || eventScope === "public") {
    return true;
  }
  return eventScope === pageScope;
}

function makeReasonDedupeKey(reason: WikiStalenessReason): string {
  return JSON.stringify([
    reason.code,
    reason.claim_id ?? "",
    reason.work_id ?? "",
    reason.version_id ?? "",
    reason.fragment_id ?? "",
    reason.source_id ?? "",
    reason.related_work_id ?? "",
    reason.relation_type ?? "",
    reason.effective_from ?? "",
    reason.matched_jurisdiction ?? "",
    reason.matched_topics ?? [],
    reason.detail,
  ]);
}

function compareReasons(a: WikiStalenessReason, b: WikiStalenessReason): number {
  const fields: readonly [string, string][] = [
    [a.code, b.code],
    [a.claim_id ?? "", b.claim_id ?? ""],
    [a.work_id ?? "", b.work_id ?? ""],
    [a.version_id ?? "", b.version_id ?? ""],
    [a.fragment_id ?? "", b.fragment_id ?? ""],
    [a.source_id ?? "", b.source_id ?? ""],
    [a.related_work_id ?? "", b.related_work_id ?? ""],
    [a.relation_type ?? "", b.relation_type ?? ""],
    [a.effective_from ?? "", b.effective_from ?? ""],
    [a.matched_jurisdiction ?? "", b.matched_jurisdiction ?? ""],
    [(a.matched_topics ?? []).join(","), (b.matched_topics ?? []).join(",")],
    [a.detail, b.detail],
  ];

  for (const [left, right] of fields) {
    const cmp = compareStrings(left, right);
    if (cmp !== 0) {
      return cmp;
    }
  }
  return 0;
}

function buildDecisionSummary(
  page: WikiPageMetadata,
  reasons: readonly WikiStalenessReason[],
  affectedClaimIds: readonly string[],
): string {
  if (reasons.length === 0) {
    return `Page (${page.workspace_scope}, ${page.slug}) unaffected; remains ${page.status}.`;
  }
  const uniqueCodes = [...new Set(reasons.map((r) => r.code))].sort(
    compareStrings,
  );
  const claimPart =
    affectedClaimIds.length > 0
      ? ` affecting ${affectedClaimIds.length} claim(s) [${affectedClaimIds.join(", ")}]`
      : " at page/domain scope";
  return `Page (${page.workspace_scope}, ${page.slug}) marked stale_needs_reverification due to ${uniqueCodes.join(", ")}${claimPart}.`;
}

// ---------------------------------------------------------------------------
// Pure Deterministic Multi-Trigger Invalidation Engine
// ---------------------------------------------------------------------------

export function evaluateWikiInvalidation(
  pages: readonly WikiPageMetadata[],
  claims: readonly WikiClaimAnchor[],
  changes: CorpusChangeEvent,
): WikiInvalidationDecision[] {
  if (!isIsoCivilDate(changes.current_civil_date)) {
    throw new Error(
      `CorpusChangeEvent.current_civil_date must be YYYY-MM-DD, received: ${changes.current_civil_date}`,
    );
  }

  // Validate composite (workspace_scope, slug) uniqueness across input pages.
  const seenPageKeys = new Set<string>();
  for (const page of pages) {
    const key = makeWikiPageKey(page.workspace_scope, page.slug);
    if (seenPageKeys.has(key)) {
      throw new Error(
        `Duplicate wiki page composite key: (${page.workspace_scope}, ${page.slug})`,
      );
    }
    seenPageKeys.add(key);
  }

  // Index claims strictly by composite (workspace_scope, page_slug) for strict workspace isolation.
  const claimsByPageKey = new Map<string, WikiClaimAnchor[]>();
  for (const claim of claims) {
    const key = makeWikiPageKey(claim.workspace_scope, claim.page_slug);
    const bucket = claimsByPageKey.get(key);
    if (bucket) {
      bucket.push(claim);
    } else {
      claimsByPageKey.set(key, [claim]);
    }
  }

  // Pre-index change structures for deterministic O(1) lookups.
  const changedFragmentSet = new Set(changes.changed_fragment_ids);
  const removedFragmentSet = new Set(changes.removed_fragment_ids);
  const changedWorkSet = new Set(changes.changed_work_ids);
  const removedWorkSet = new Set(changes.removed_work_ids ?? []);

  const pinsByFragmentId = new Map<string, FragmentPinDelta[]>();
  for (const pin of changes.before_after_pins) {
    const bucket = pinsByFragmentId.get(pin.fragment_id);
    if (bucket) {
      bucket.push(pin);
    } else {
      pinsByFragmentId.set(pin.fragment_id, [pin]);
    }
  }

  const statusChangesByWorkVersion = new Map<string, VersionStatusChange[]>();
  const worksWithStatusChanges = new Set<string>();
  for (const sc of changes.status_changes) {
    worksWithStatusChanges.add(sc.work_id);
    const key = JSON.stringify([sc.work_id, sc.version_id]);
    const bucket = statusChangesByWorkVersion.get(key);
    if (bucket) {
      bucket.push(sc);
    } else {
      statusChangesByWorkVersion.set(key, [sc]);
    }
  }

  const gateChangesBySourceId = new Map<string, SourceGateChange[]>();
  for (const gc of changes.gate_changes) {
    const bucket = gateChangesBySourceId.get(gc.source_id);
    if (bucket) {
      bucket.push(gc);
    } else {
      gateChangesBySourceId.set(gc.source_id, [gc]);
    }
  }

  // Index invalidating relation edges by the affected (cited) work_id.
  interface IndexedRelatedAuthority {
    related_work_id: string;
    relation_type: InvalidatingDirectRelationType;
    raw_relation_type: CitationRelationType;
    effective_date?: string | null;
  }
  const invalidatingEdgesByCitedWork = new Map<
    string,
    IndexedRelatedAuthority[]
  >();
  for (const edge of changes.new_relation_edges) {
    if (INVALIDATING_DIRECT_RELATION_SET.has(edge.relation_type)) {
      const entry: IndexedRelatedAuthority = {
        related_work_id: edge.source_work_id,
        relation_type: edge.relation_type as InvalidatingDirectRelationType,
        raw_relation_type: edge.relation_type,
        effective_date: edge.effective_date,
      };
      const bucket = invalidatingEdgesByCitedWork.get(edge.target_work_id);
      if (bucket) {
        bucket.push(entry);
      } else {
        invalidatingEdgesByCitedWork.set(edge.target_work_id, [entry]);
      }
    } else if (edge.relation_type in INVALIDATING_INVERSE_TO_DIRECT) {
      const normalizedType =
        INVALIDATING_INVERSE_TO_DIRECT[
          edge.relation_type as InvalidatingInverseRelationType
        ];
      const entry: IndexedRelatedAuthority = {
        related_work_id: edge.target_work_id,
        relation_type: normalizedType,
        raw_relation_type: edge.relation_type,
        effective_date: edge.effective_date,
      };
      const bucket = invalidatingEdgesByCitedWork.get(edge.source_work_id);
      if (bucket) {
        bucket.push(entry);
      } else {
        invalidatingEdgesByCitedWork.set(edge.source_work_id, [entry]);
      }
    }
  }

  const commencementsByWorkId = new Map<string, ProspectiveCommencement[]>();
  for (const comm of changes.prospective_commencements) {
    if (!isIsoCivilDate(comm.effective_from)) {
      throw new Error(
        `ProspectiveCommencement.effective_from must be YYYY-MM-DD, received: ${comm.effective_from}`,
      );
    }
    const bucket = commencementsByWorkId.get(comm.work_id);
    if (bucket) {
      bucket.push(comm);
    } else {
      commencementsByWorkId.set(comm.work_id, [comm]);
    }
  }

  const worksWithGranularFragmentDiff = new Set<string>();
  for (const pin of changes.before_after_pins) {
    if (pin.work_id) {
      worksWithGranularFragmentDiff.add(pin.work_id);
    }
  }
  for (const claim of claims) {
    if (
      changedFragmentSet.has(claim.fragment_id) ||
      pinsByFragmentId.has(claim.fragment_id)
    ) {
      worksWithGranularFragmentDiff.add(claim.work_id);
    }
  }

  // Evaluate each page independently and sort deterministically by (workspace_scope, slug).
  const sortedPages = [...pages].sort((a, b) => {
    const scopeCmp = compareStrings(a.workspace_scope, b.workspace_scope);
    if (scopeCmp !== 0) {
      return scopeCmp;
    }
    return compareStrings(a.slug, b.slug);
  });

  const decisions: WikiInvalidationDecision[] = [];

  for (const page of sortedPages) {
    const pageKey = makeWikiPageKey(page.workspace_scope, page.slug);
    const pageClaims = [...(claimsByPageKey.get(pageKey) ?? [])].sort((a, b) =>
      compareStrings(a.claim_id, b.claim_id),
    );

    if (!isEventApplicableToWorkspace(changes.workspace_scope, page.workspace_scope)) {
      decisions.push({
        workspace_scope: page.workspace_scope,
        slug: page.slug,
        current_status: page.status,
        next_status: page.status,
        should_invalidate: false,
        reasons: [],
        affected_claim_ids: [],
        summary: buildDecisionSummary(page, [], []),
      });
      continue;
    }

    const reasonMap = new Map<string, WikiStalenessReason>();
    const affectedClaims = new Set<string>();

    const recordReason = (reason: WikiStalenessReason): void => {
      const key = makeReasonDedupeKey(reason);
      if (!reasonMap.has(key)) {
        reasonMap.set(key, reason);
      }
      if (reason.claim_id) {
        affectedClaims.add(reason.claim_id);
      }
    };

    if (page.valid_as_of_date && !isIsoCivilDate(page.valid_as_of_date)) {
      throw new Error(
        `WikiPageMetadata.valid_as_of_date must be YYYY-MM-DD, received: ${page.valid_as_of_date}`,
      );
    }
    const pageValidAsOf = page.valid_as_of_date ?? null;
    const citedCommencementsTriggered = new Set<string>();

    // Evaluate claim-level triggers (Triggers 1 through 6a).
    for (const claim of pageClaims) {
      // Trigger 2: fragment_or_work_removed
      const fragmentRemoved = removedFragmentSet.has(claim.fragment_id);
      const workRemoved = removedWorkSet.has(claim.work_id);
      if (fragmentRemoved || workRemoved) {
        recordReason({
          code: "fragment_or_work_removed",
          detail: fragmentRemoved
            ? `Cited fragment ${claim.fragment_id} (work ${claim.work_id}) was removed from the corpus.`
            : `Cited work ${claim.work_id} was removed from the corpus.`,
          claim_id: claim.claim_id,
          work_id: claim.work_id,
          version_id: claim.version_id,
          fragment_id: claim.fragment_id,
        });
      }

      // Trigger 1: snapshot_hash_changed / content_sha256_changed
      const matchingPins = (pinsByFragmentId.get(claim.fragment_id) ?? []).filter(
        (pin) =>
          (!pin.version_id || pin.version_id === claim.version_id) &&
          (!pin.work_id || pin.work_id === claim.work_id),
      );

      let pinSnapshotChanged = false;
      let pinContentChanged = false;
      let pinProvedUnchangedSnapshot = false;
      let pinProvedUnchangedContent = false;

      const anchoredSnapshotNorm = normalizeHash(claim.anchored_snapshot_hash);
      const anchoredContentNorm = claim.anchored_content_sha256
        ? normalizeHash(claim.anchored_content_sha256)
        : null;

      for (const pin of matchingPins) {
        if (pin.after_snapshot_hash) {
          const afterSnapNorm = normalizeHash(pin.after_snapshot_hash);
          if (afterSnapNorm !== anchoredSnapshotNorm) {
            pinSnapshotChanged = true;
            recordReason({
              code: "snapshot_hash_changed",
              detail: `Fragment ${claim.fragment_id} snapshot hash changed from anchored ${claim.anchored_snapshot_hash} to ${pin.after_snapshot_hash}.`,
              claim_id: claim.claim_id,
              work_id: claim.work_id,
              version_id: claim.version_id,
              fragment_id: claim.fragment_id,
            });
          } else {
            pinProvedUnchangedSnapshot = true;
          }
        }

        if (pin.after_content_sha256) {
          const afterContentNorm = normalizeHash(pin.after_content_sha256);
          if (anchoredContentNorm !== null) {
            if (afterContentNorm !== anchoredContentNorm) {
              pinContentChanged = true;
              recordReason({
                code: "content_sha256_changed",
                detail: `Fragment ${claim.fragment_id} content SHA-256 changed from anchored ${claim.anchored_content_sha256} to ${pin.after_content_sha256}.`,
                claim_id: claim.claim_id,
                work_id: claim.work_id,
                version_id: claim.version_id,
                fragment_id: claim.fragment_id,
              });
            } else {
              pinProvedUnchangedContent = true;
            }
          } else if (
            pin.before_content_sha256 &&
            normalizeHash(pin.before_content_sha256) !== afterContentNorm
          ) {
            pinContentChanged = true;
            recordReason({
              code: "content_sha256_changed",
              detail: `Fragment ${claim.fragment_id} content SHA-256 changed from ${pin.before_content_sha256} to ${pin.after_content_sha256}.`,
              claim_id: claim.claim_id,
              work_id: claim.work_id,
              version_id: claim.version_id,
              fragment_id: claim.fragment_id,
            });
          } else if (
            pin.before_content_sha256 &&
            normalizeHash(pin.before_content_sha256) === afterContentNorm
          ) {
            pinProvedUnchangedContent = true;
          }
        }
      }

      const explicitlyUnchangedBytes =
        matchingPins.length > 0 &&
        !pinSnapshotChanged &&
        !pinContentChanged &&
        (pinProvedUnchangedSnapshot || pinProvedUnchangedContent);

      if (
        changedFragmentSet.has(claim.fragment_id) &&
        !pinSnapshotChanged &&
        !pinContentChanged &&
        !explicitlyUnchangedBytes
      ) {
        recordReason({
          code: "snapshot_hash_changed",
          detail: `Cited fragment ${claim.fragment_id} was marked changed in changed_fragment_ids.`,
          claim_id: claim.claim_id,
          work_id: claim.work_id,
          version_id: claim.version_id,
          fragment_id: claim.fragment_id,
        });
      }

      // Trigger 3: version_status_changed (even when verbatim text bytes are 100% identical)
      const statusKey = JSON.stringify([claim.work_id, claim.version_id]);
      const matchingStatusChanges = statusChangesByWorkVersion.get(statusKey) ?? [];
      for (const sc of matchingStatusChanges) {
        if (sc.after_status !== claim.anchored_version_status) {
          recordReason({
            code: "version_status_changed",
            detail: `Cited version ${claim.version_id} of work ${claim.work_id} changed status from anchored "${claim.anchored_version_status}" to "${sc.after_status}"${sc.reason ? ` (${sc.reason})` : ""}.`,
            claim_id: claim.claim_id,
            work_id: claim.work_id,
            version_id: claim.version_id,
            fragment_id: claim.fragment_id,
          });
        }
      }

      // Trigger 4: source_gate_changed
      if (claim.source_id) {
        const matchingGateChanges =
          gateChangesBySourceId.get(claim.source_id) ?? [];
        for (const gc of matchingGateChanges) {
          if (gc.before_gate !== undefined && gc.before_gate === gc.after_gate) {
            continue;
          }
          const restrictionNote = isRestrictedOrBlockedGate(gc.after_gate)
            ? " (downgraded to restricted/blocked/unverified gate)"
            : "";
          recordReason({
            code: "source_gate_changed",
            detail: `Source ${claim.source_id} operational ingestion gate changed${gc.before_gate ? ` from "${gc.before_gate}"` : ""} to "${gc.after_gate}"${restrictionNote}${gc.reason ? `: ${gc.reason}` : ""}.`,
            claim_id: claim.claim_id,
            work_id: claim.work_id,
            version_id: claim.version_id,
            fragment_id: claim.fragment_id,
            source_id: claim.source_id,
          });
        }
      }

      // Trigger 5: new_related_authority_added (even when cited text bytes are identical)
      const relatedAuthorities =
        invalidatingEdgesByCitedWork.get(claim.work_id) ?? [];
      for (const edge of relatedAuthorities) {
        recordReason({
          code: "new_related_authority_added",
          detail: `Related authority ${edge.related_work_id} added "${edge.relation_type}" relation affecting cited work ${claim.work_id}.`,
          claim_id: claim.claim_id,
          work_id: claim.work_id,
          version_id: claim.version_id,
          fragment_id: claim.fragment_id,
          related_work_id: edge.related_work_id,
          relation_type: edge.relation_type,
        });
      }

      // Trigger 6a: prospective_commencement_reached for cited work/version
      const workCommencements = commencementsByWorkId.get(claim.work_id) ?? [];
      for (const comm of workCommencements) {
        const effectiveReached =
          compareIsoCivilDates(comm.effective_from, changes.current_civil_date) <=
          0;
        if (!effectiveReached) {
          continue;
        }
        const commStatus = comm.current_status ?? "not_yet_in_force";
        if (commStatus !== "not_yet_in_force") {
          continue;
        }
        const sameVersion = comm.version_id === claim.version_id;
        const alreadyVerifiedAfterCommencement =
          sameVersion &&
          claim.anchored_version_status === "in_force" &&
          pageValidAsOf !== null &&
          compareIsoCivilDates(pageValidAsOf, comm.effective_from) >= 0;

        if (alreadyVerifiedAfterCommencement) {
          continue;
        }

        const affectsCitedVersion =
          sameVersion ||
          claim.anchored_version_status === "not_yet_in_force" ||
          pageValidAsOf === null ||
          compareIsoCivilDates(pageValidAsOf, comm.effective_from) < 0;

        if (affectsCitedVersion) {
          citedCommencementsTriggered.add(
            JSON.stringify([comm.work_id, comm.version_id]),
          );
          recordReason({
            code: "prospective_commencement_reached",
            detail: `Prospective version ${comm.version_id} of cited work ${comm.work_id} reached effective_from ${comm.effective_from} on or before ${changes.current_civil_date}.`,
            claim_id: claim.claim_id,
            work_id: comm.work_id,
            version_id: comm.version_id,
            fragment_id: claim.fragment_id,
            effective_from: comm.effective_from,
          });
        }
      }

      // Fallback for coarse work-only change events without granular fragment/status/edge details
      const hasOtherWorkSignal =
        fragmentRemoved ||
        workRemoved ||
        pinSnapshotChanged ||
        pinContentChanged ||
        explicitlyUnchangedBytes ||
        worksWithStatusChanges.has(claim.work_id) ||
        relatedAuthorities.length > 0 ||
        workCommencements.length > 0;

      if (
        changedWorkSet.has(claim.work_id) &&
        !worksWithGranularFragmentDiff.has(claim.work_id) &&
        !hasOtherWorkSignal
      ) {
        recordReason({
          code: "snapshot_hash_changed",
          detail: `Cited work ${claim.work_id} was marked changed in changed_work_ids without unchanged fragment pins.`,
          claim_id: claim.claim_id,
          work_id: claim.work_id,
          version_id: claim.version_id,
          fragment_id: claim.fragment_id,
        });
      }
    }

    // Trigger 6b: prospective_commencement_reached for watched (jurisdiction, topic) domains
    for (const comm of changes.prospective_commencements) {
      if (
        citedCommencementsTriggered.has(
          JSON.stringify([comm.work_id, comm.version_id]),
        )
      ) {
        continue;
      }
      const effectiveReached =
        compareIsoCivilDates(comm.effective_from, changes.current_civil_date) <=
        0;
      if (!effectiveReached) {
        continue;
      }
      const commStatus = comm.current_status ?? "not_yet_in_force";
      if (commStatus !== "not_yet_in_force") {
        continue;
      }
      if (
        pageValidAsOf !== null &&
        compareIsoCivilDates(pageValidAsOf, comm.effective_from) >= 0
      ) {
        continue;
      }
      const watchedMatch = matchesWatchedDomain(
        page.watched_jurisdictions,
        page.watched_topics,
        comm.jurisdiction_id,
        comm.topic_tags,
      );
      if (watchedMatch) {
        recordReason({
          code: "prospective_commencement_reached",
          detail: `Watched prospective version ${comm.version_id} of work ${comm.work_id} in jurisdiction "${watchedMatch.matchedJurisdiction}" (topics: ${watchedMatch.matchedTopics.join(", ")}) reached effective_from ${comm.effective_from} on or before ${changes.current_civil_date}.`,
          work_id: comm.work_id,
          version_id: comm.version_id,
          effective_from: comm.effective_from,
          matched_jurisdiction: watchedMatch.matchedJurisdiction,
          matched_topics: watchedMatch.matchedTopics,
        });
      }
    }

    // Trigger 7a: watched_domain_new_enactment
    for (const enactment of changes.new_enactments) {
      if (NON_ENACTMENT_AUTHORITY_LEVELS.has(enactment.authority_level)) {
        continue;
      }
      const watchedMatch = matchesWatchedDomain(
        page.watched_jurisdictions,
        page.watched_topics,
        enactment.jurisdiction_id,
        enactment.topic_tags,
      );
      if (watchedMatch) {
        recordReason({
          code: "watched_domain_new_enactment",
          detail: `New ${enactment.authority_level} enactment ${enactment.work_id} in jurisdiction "${watchedMatch.matchedJurisdiction}" matched watched topics [${watchedMatch.matchedTopics.join(", ")}].`,
          work_id: enactment.work_id,
          matched_jurisdiction: watchedMatch.matchedJurisdiction,
          matched_topics: watchedMatch.matchedTopics,
        });
      }
    }

    // Trigger 7b: epoch_rollback_requires_recheck
    const epochRegressed = page.verified_epoch > changes.new_epoch;
    const rollbackAffectsPage =
      changes.is_rollback &&
      (changes.rollback_to_epoch === undefined ||
        page.verified_epoch > changes.rollback_to_epoch);

    if (epochRegressed || rollbackAffectsPage) {
      const detail = epochRegressed
        ? `Corpus epoch regressed to ${changes.new_epoch} below page verified_epoch ${page.verified_epoch}; full re-verification required.`
        : changes.rollback_to_epoch !== undefined
          ? `Corpus rolled back to epoch ${changes.rollback_to_epoch} (active epoch ${changes.new_epoch}), invalidating page verified at epoch ${page.verified_epoch}.`
          : `Corpus rollback event at epoch ${changes.new_epoch} requires re-verification of page verified at epoch ${page.verified_epoch}.`;
      recordReason({
        code: "epoch_rollback_requires_recheck",
        detail,
      });
    }

    const sortedReasons = [...reasonMap.values()].sort(compareReasons);
    const sortedAffectedClaimIds = [...affectedClaims].sort(compareStrings);
    const shouldInvalidate = sortedReasons.length > 0;

    decisions.push({
      workspace_scope: page.workspace_scope,
      slug: page.slug,
      current_status: page.status,
      next_status: shouldInvalidate ? "stale_needs_reverification" : page.status,
      should_invalidate: shouldInvalidate,
      reasons: sortedReasons,
      affected_claim_ids: sortedAffectedClaimIds,
      summary: buildDecisionSummary(page, sortedReasons, sortedAffectedClaimIds),
    });
  }

  return decisions;
}

export function applyWikiInvalidationDecisions(
  pages: readonly WikiPageMetadata[],
  decisions: readonly WikiInvalidationDecision[],
): WikiPageMetadata[] {
  const decisionsByKey = new Map<string, WikiInvalidationDecision>();
  for (const decision of decisions) {
    decisionsByKey.set(
      makeWikiPageKey(decision.workspace_scope, decision.slug),
      decision,
    );
  }

  return pages.map((page) => {
    const decision = decisionsByKey.get(
      makeWikiPageKey(page.workspace_scope, page.slug),
    );
    if (!decision || !decision.should_invalidate) {
      return {
        ...page,
        watched_jurisdictions: [...page.watched_jurisdictions],
        watched_topics: [...page.watched_topics],
      };
    }
    return {
      ...page,
      status: "stale_needs_reverification",
      watched_jurisdictions: [...page.watched_jurisdictions],
      watched_topics: [...page.watched_topics],
    };
  });
}
