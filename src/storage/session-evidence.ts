import { randomBytes } from "node:crypto";
import {
  type AcquisitionSnapshot,
  type CitationRelation,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAuthority,
  type WorkspaceScope,
  WorkspaceScopeSchema,
} from "../contracts/index.js";
import { normalizeLegalText } from "./search-adapter.js";

// ---------------------------------------------------------------------------
// Scoped Session Evidence Bridge Types (4-Tier Resolution, Zero SQLite Writes)
// ---------------------------------------------------------------------------

export interface EvidenceScopeKey {
  principalKey: string;
  sessionKey: string;
  workspaceScope: WorkspaceScope;
}

export interface RetainedEvidenceRecord {
  work: LegalWork;
  version: LegalVersion;
  rendition: LanguageRendition;
  fragment: Fragment;
  snapshot: AcquisitionSnapshot;
  citationRelations?: CitationRelation[];
  nativePublisherLocator?: string | null;
  sourceAuthority?: SourceAuthority;
  retrievedAt?: string;
}

export interface SessionEvidenceBundle {
  evidence_ref: string;
  scope: EvidenceScopeKey;
  records: RetainedEvidenceRecord[];
  created_at_ms: number;
  last_accessed_at_ms: number;
  expires_at_ms: number;
  byte_size: number;
  query_context?: string;
}

export interface SessionEvidenceOverlayOptions {
  /** Idle TTL in milliseconds (default: 15 minutes). */
  idleTtlMs?: number;
  /** Absolute maximum lifetime from retain() in milliseconds (default: 60 minutes). */
  absoluteTtlMs?: number;
  /** Maximum bundles retained per (principalKey, sessionKey, workspaceScope) bucket (default: 256). */
  maxBundlesPerScope?: number;
  /** Maximum memory bytes per scope bucket (default: 32 MiB). */
  maxBytesPerScope?: number;
  /** Global memory ceiling across all scopes (default: 128 MiB). */
  maxGlobalBytes?: number;
  /** Injectable monotonic/wall clock returning epoch ms (for deterministic tests). */
  clock?: () => number;
}

export interface SessionEvidenceStats {
  active_scopes: number;
  active_bundles: number;
  global_bytes: number;
  max_global_bytes: number;
  hits: number;
  misses: number;
  evictions: number;
  expirations: number;
}

// ---------------------------------------------------------------------------
// Normalization & Citation Matching Helpers (Zero-evidence_ref Fallback)
// ---------------------------------------------------------------------------

const CN_DIGIT_VAL: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_VAL: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

function parseSimpleChineseOrArabicInt(raw: string): number | null {
  const s = raw.normalize("NFKC").trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isSafeInteger(n) ? n : null;
  }
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  let saw = false;
  for (const ch of s) {
    if (ch in CN_DIGIT_VAL) {
      saw = true;
      digit = CN_DIGIT_VAL[ch]!;
    } else if (ch in CN_UNIT_VAL) {
      saw = true;
      const unit = CN_UNIT_VAL[ch]!;
      section += (digit === null ? 1 : digit) * unit;
      digit = null;
    } else if (ch === "万" || ch === "萬") {
      saw = true;
      if (digit !== null) {
        section += digit;
        digit = null;
      }
      total += (section === 0 ? 1 : section) * 10_000;
      section = 0;
    } else {
      return null;
    }
  }
  if (!saw) return null;
  if (digit !== null) section += digit;
  return total + section;
}

function canonicalizeTitleKey(text: string): string {
  return normalizeLegalText(text)
    .replace(/[《》<>「」『』"'“”‘’]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function canonicalizeAnchorKey(anchor: string): string {
  const norm = normalizeLegalText(anchor)
    .replace(/[（）()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Chinese / Japanese / Korean article anchor: 第五百四十三条 / 第543条 / 제1조
  const cjkArt = /^(?:第|제)\s*([0-9零〇一二两兩三四五六七八九十百千万萬]+)\s*(?:条|條|조)(?:\s*之\s*([0-9零〇一二两兩三四五六七八九十百千]+))?/.exec(
    norm,
  );
  if (cjkArt?.[1]) {
    const base = parseSimpleChineseOrArabicInt(cjkArt[1]);
    if (base !== null) {
      const suf = cjkArt[2] ? parseSimpleChineseOrArabicInt(cjkArt[2]) : null;
      return suf !== null ? `art:${base}-${suf}` : `art:${base}`;
    }
  }

  // Western article / section / § anchor: Art. 17, Article 17(1), § 558, s. 94, section-1
  const westArt = /^(?:art(?:icle|\.)?|artículo|sec(?:tion|\.)?|s\.?|§+)\s*([0-9]+[a-zA-Z]?)(?:\s*[-.(]\s*([0-9a-zA-Z]+)\)?)?/i.exec(
    norm,
  );
  if (westArt?.[1]) {
    const base = westArt[1].toLowerCase();
    const sub = westArt[2]?.toLowerCase();
    return sub ? `art:${base}(${sub})` : `art:${base}`;
  }

  return norm.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff\uac00-\ud7af]+/g, "");
}

function validateScopeKey(scope: EvidenceScopeKey): {
  bucketKey: string;
  normalizedScope: EvidenceScopeKey;
} {
  const principalKey = scope.principalKey.trim();
  const sessionKey = scope.sessionKey.trim();
  if (!principalKey) {
    throw new Error("EvidenceScopeKey.principalKey must be non-empty.");
  }
  if (!sessionKey) {
    throw new Error("EvidenceScopeKey.sessionKey must be non-empty.");
  }
  const workspaceScope = WorkspaceScopeSchema.parse(scope.workspaceScope);
  return {
    bucketKey: `${principalKey}\u001f${sessionKey}\u001f${workspaceScope}`,
    normalizedScope: { principalKey, sessionKey, workspaceScope },
  };
}

interface InternalBundleEntry {
  bundle: SessionEvidenceBundle;
  bucketKey: string;
}

interface ScopeBucket {
  /** Insertion-ordered bundle refs (oldest at head, most recently used at tail). */
  refs: Set<string>;
  bytes: number;
}

/**
 * Bounded, strictly tenant- and workspace-isolated in-memory Session Evidence Overlay.
 *
 * Bridges live/online retrieval hits (`legal_search`) with all downstream tools
 * (`legal_fetch`, `legal_resolve_citation`, `legal_verify_citations`, `legal_history`,
 * `legal_compare_versions`, `legal_build_evidence_pack`):
 * - Tier 1: Explicit 192-bit opaque `evidence_ref` handle (`lookupByHandle`).
 * - Tier 2: Automatic zero-`evidence_ref` fallback within the SAME
 *   `(principalKey, sessionKey, workspaceScope)` (`lookupByFragmentId`,
 *   `lookupByWorkId`, `lookupByVersionId`, `lookupByCitation`).
 *
 * Security invariants:
 * - Cross-principal, cross-session, or cross-workspace (`public` vs `private:*`)
 *   lookups always return `null` / `[]` and never confirm handle existence.
 * - Never writes live bytes into permanent SQLite tables.
 */
export class SessionEvidenceOverlay {
  public readonly idleTtlMs: number;
  public readonly absoluteTtlMs: number;
  public readonly maxBundlesPerScope: number;
  public readonly maxBytesPerScope: number;
  public readonly maxGlobalBytes: number;
  private readonly clock: () => number;

  /** Global LRU map of evidence_ref -> bundle entry (oldest at head, MRU at tail). */
  private readonly bundlesByRef = new Map<string, InternalBundleEntry>();
  private readonly scopes = new Map<string, ScopeBucket>();
  private globalBytes = 0;

  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expirations = 0;

  constructor(options?: SessionEvidenceOverlayOptions) {
    this.idleTtlMs = Math.max(1, options?.idleTtlMs ?? 15 * 60 * 1000);
    this.absoluteTtlMs = Math.max(
      this.idleTtlMs,
      options?.absoluteTtlMs ?? 60 * 60 * 1000,
    );
    this.maxBundlesPerScope = Math.max(1, options?.maxBundlesPerScope ?? 256);
    this.maxBytesPerScope = Math.max(
      1,
      options?.maxBytesPerScope ?? 32 * 1024 * 1024,
    );
    this.maxGlobalBytes = Math.max(
      this.maxBytesPerScope,
      options?.maxGlobalBytes ?? 128 * 1024 * 1024,
    );
    this.clock = options?.clock ?? (() => Date.now());
  }

  private isBundleExpired(bundle: SessionEvidenceBundle, nowMs: number): boolean {
    return (
      nowMs >= bundle.expires_at_ms ||
      nowMs >= bundle.created_at_ms + this.absoluteTtlMs
    );
  }

  private removeBundleByRef(ref: string, reason: "evict" | "expire" | "clear"): void {
    const entry = this.bundlesByRef.get(ref);
    if (!entry) return;
    this.bundlesByRef.delete(ref);
    this.globalBytes -= entry.bundle.byte_size;

    const bucket = this.scopes.get(entry.bucketKey);
    if (bucket) {
      bucket.refs.delete(ref);
      bucket.bytes -= entry.bundle.byte_size;
      if (bucket.refs.size === 0) {
        this.scopes.delete(entry.bucketKey);
      }
    }

    if (reason === "evict") this.evictions += 1;
    if (reason === "expire") this.expirations += 1;
  }

  public purgeExpired(): number {
    const nowMs = this.clock();
    const expiredRefs: string[] = [];
    for (const [ref, entry] of this.bundlesByRef) {
      if (this.isBundleExpired(entry.bundle, nowMs)) {
        expiredRefs.push(ref);
      }
    }
    for (const ref of expiredRefs) {
      this.removeBundleByRef(ref, "expire");
    }
    return expiredRefs.length;
  }

  private touchEntry(ref: string, entry: InternalBundleEntry, nowMs: number): void {
    entry.bundle.last_accessed_at_ms = nowMs;
    const hardCap = entry.bundle.created_at_ms + this.absoluteTtlMs;
    entry.bundle.expires_at_ms = Math.min(hardCap, nowMs + this.idleTtlMs);

    // Move to MRU tail globally
    this.bundlesByRef.delete(ref);
    this.bundlesByRef.set(ref, entry);

    // Move to MRU tail in scope bucket
    const bucket = this.scopes.get(entry.bucketKey);
    if (bucket) {
      bucket.refs.delete(ref);
      bucket.refs.add(ref);
    }
  }

  /**
   * Retains full canonical entity receipts BEFORE hit projection and returns an
   * opaque random 192-bit hex `evidence_ref` handle.
   */
  public retain(
    scope: EvidenceScopeKey,
    records: readonly RetainedEvidenceRecord[],
    options?: { queryContext?: string },
  ): string {
    const { bucketKey, normalizedScope } = validateScopeKey(scope);
    this.purgeExpired();

    // Enforce workspace scope consistency on every retained record
    for (const rec of records) {
      if (rec.work.workspace_scope !== normalizedScope.workspaceScope) {
        throw new Error(
          `Workspace scope mismatch on retain(): record work "${rec.work.work_id}" belongs to "${rec.work.workspace_scope}", not "${normalizedScope.workspaceScope}".`,
        );
      }
    }

    // Deep-clone records so caller mutation cannot corrupt retained snapshots
    const clonedRecords: RetainedEvidenceRecord[] = structuredClone([...records]);
    const byteSize = Math.max(
      1,
      Buffer.byteLength(JSON.stringify(clonedRecords), "utf8"),
    );

    if (byteSize > this.maxBytesPerScope) {
      throw new RangeError(
        `Evidence bundle size (${byteSize} bytes) exceeds per-scope ceiling (${this.maxBytesPerScope} bytes).`,
      );
    }

    let bucket = this.scopes.get(bucketKey);
    if (!bucket) {
      bucket = { refs: new Set<string>(), bytes: 0 };
      this.scopes.set(bucketKey, bucket);
    }

    // Enforce per-scope bundle count and byte ceilings via LRU eviction
    while (
      bucket.refs.size >= this.maxBundlesPerScope ||
      bucket.bytes + byteSize > this.maxBytesPerScope
    ) {
      const oldestScopeRef = bucket.refs.values().next().value;
      if (!oldestScopeRef) break;
      this.removeBundleByRef(oldestScopeRef, "evict");
      bucket = this.scopes.get(bucketKey) ?? { refs: new Set<string>(), bytes: 0 };
      if (!this.scopes.has(bucketKey)) {
        this.scopes.set(bucketKey, bucket);
      }
    }

    // Enforce global memory ceiling via global LRU eviction
    while (this.globalBytes + byteSize > this.maxGlobalBytes) {
      const oldestGlobalRef = this.bundlesByRef.keys().next().value;
      if (!oldestGlobalRef) break;
      this.removeBundleByRef(oldestGlobalRef, "evict");
    }

    // Re-acquire bucket in case global eviction cleared an empty bucket
    bucket = this.scopes.get(bucketKey);
    if (!bucket) {
      bucket = { refs: new Set<string>(), bytes: 0 };
      this.scopes.set(bucketKey, bucket);
    }

    const nowMs = this.clock();
    // 192-bit (24-byte) cryptographically random hex handle
    const evidenceRef = randomBytes(24).toString("hex");
    const bundle: SessionEvidenceBundle = {
      evidence_ref: evidenceRef,
      scope: normalizedScope,
      records: clonedRecords,
      created_at_ms: nowMs,
      last_accessed_at_ms: nowMs,
      expires_at_ms: Math.min(nowMs + this.absoluteTtlMs, nowMs + this.idleTtlMs),
      byte_size: byteSize,
      ...(options?.queryContext ? { query_context: options.queryContext } : {}),
    };

    this.bundlesByRef.set(evidenceRef, { bundle, bucketKey });
    bucket.refs.add(evidenceRef);
    bucket.bytes += byteSize;
    this.globalBytes += byteSize;

    return evidenceRef;
  }

  // -------------------------------------------------------------------------
  // Tier 1: Explicit `evidence_ref` Handle Lookup
  // -------------------------------------------------------------------------

  public lookupByHandle(
    scope: EvidenceScopeKey,
    evidenceRef: string,
  ): SessionEvidenceBundle | null {
    const { bucketKey } = validateScopeKey(scope);
    this.purgeExpired();

    const entry = this.bundlesByRef.get(evidenceRef);
    if (!entry) {
      this.misses += 1;
      return null;
    }

    // Strict tenant, session & workspace isolation — never confirm cross-scope existence
    if (entry.bucketKey !== bucketKey) {
      this.misses += 1;
      return null;
    }

    const nowMs = this.clock();
    if (this.isBundleExpired(entry.bundle, nowMs)) {
      this.removeBundleByRef(evidenceRef, "expire");
      this.misses += 1;
      return null;
    }

    this.touchEntry(evidenceRef, entry, nowMs);
    this.hits += 1;
    return structuredClone(entry.bundle);
  }

  // -------------------------------------------------------------------------
  // Tier 2: Automatic Zero-`evidence_ref` Scoped Fallback Lookups
  // -------------------------------------------------------------------------

  private getActiveScopeEntriesNewestFirst(
    scope: EvidenceScopeKey,
  ): InternalBundleEntry[] {
    const { bucketKey } = validateScopeKey(scope);
    this.purgeExpired();
    const bucket = this.scopes.get(bucketKey);
    if (!bucket || bucket.refs.size === 0) return [];

    const refsNewestFirst = [...bucket.refs].reverse();
    const entries: InternalBundleEntry[] = [];
    for (const ref of refsNewestFirst) {
      const entry = this.bundlesByRef.get(ref);
      if (entry && entry.bucketKey === bucketKey) {
        entries.push(entry);
      }
    }
    return entries;
  }

  public lookupByFragmentId(
    scope: EvidenceScopeKey,
    fragmentId: string,
  ): RetainedEvidenceRecord | null {
    const entries = this.getActiveScopeEntriesNewestFirst(scope);
    const nowMs = this.clock();
    for (const entry of entries) {
      const found = entry.bundle.records.find(
        (r) => r.fragment.fragment_id === fragmentId,
      );
      if (found) {
        this.touchEntry(entry.bundle.evidence_ref, entry, nowMs);
        this.hits += 1;
        return structuredClone(found);
      }
    }
    this.misses += 1;
    return null;
  }

  public lookupByWorkId(
    scope: EvidenceScopeKey,
    workId: string,
  ): RetainedEvidenceRecord[] {
    const entries = this.getActiveScopeEntriesNewestFirst(scope);
    const nowMs = this.clock();
    const seenFragments = new Set<string>();
    const matches: RetainedEvidenceRecord[] = [];

    for (const entry of entries) {
      let matchedInBundle = false;
      for (const rec of entry.bundle.records) {
        if (
          rec.work.work_id === workId &&
          !seenFragments.has(rec.fragment.fragment_id)
        ) {
          seenFragments.add(rec.fragment.fragment_id);
          matches.push(structuredClone(rec));
          matchedInBundle = true;
        }
      }
      if (matchedInBundle) {
        this.touchEntry(entry.bundle.evidence_ref, entry, nowMs);
      }
    }

    if (matches.length > 0) {
      this.hits += 1;
    } else {
      this.misses += 1;
    }
    return matches;
  }

  public lookupByVersionId(
    scope: EvidenceScopeKey,
    versionId: string,
  ): RetainedEvidenceRecord[] {
    const entries = this.getActiveScopeEntriesNewestFirst(scope);
    const nowMs = this.clock();
    const seenFragments = new Set<string>();
    const matches: RetainedEvidenceRecord[] = [];

    for (const entry of entries) {
      let matchedInBundle = false;
      for (const rec of entry.bundle.records) {
        if (
          rec.version.version_id === versionId &&
          !seenFragments.has(rec.fragment.fragment_id)
        ) {
          seenFragments.add(rec.fragment.fragment_id);
          matches.push(structuredClone(rec));
          matchedInBundle = true;
        }
      }
      if (matchedInBundle) {
        this.touchEntry(entry.bundle.evidence_ref, entry, nowMs);
      }
    }

    if (matches.length > 0) {
      this.hits += 1;
    } else {
      this.misses += 1;
    }
    return matches;
  }

  public lookupByCitation(
    scope: EvidenceScopeKey,
    workTitleOrId: string,
    anchor?: string,
  ): RetainedEvidenceRecord[] {
    const entries = this.getActiveScopeEntriesNewestFirst(scope);
    const nowMs = this.clock();
    const targetKey = canonicalizeTitleKey(workTitleOrId);
    const targetAnchorKey = anchor ? canonicalizeAnchorKey(anchor) : null;

    if (!targetKey) {
      this.misses += 1;
      return [];
    }

    const seenFragments = new Set<string>();
    const matches: RetainedEvidenceRecord[] = [];

    for (const entry of entries) {
      let matchedInBundle = false;
      for (const rec of entry.bundle.records) {
        if (seenFragments.has(rec.fragment.fragment_id)) continue;

        const workIdMatch = rec.work.work_id === workTitleOrId.trim();
        const titleKey = canonicalizeTitleKey(rec.work.canonical_title);
        const titleMatch =
          titleKey === targetKey ||
          titleKey.includes(targetKey) ||
          targetKey.includes(titleKey);
        const pubIdMatch = Object.values(rec.work.publisher_identifiers).some(
          (v) => canonicalizeTitleKey(v) === targetKey,
        );

        if (!workIdMatch && !titleMatch && !pubIdMatch) continue;

        if (targetAnchorKey) {
          const recAnchorKey = canonicalizeAnchorKey(rec.fragment.anchor);
          if (
            recAnchorKey !== targetAnchorKey &&
            !recAnchorKey.includes(targetAnchorKey) &&
            !targetAnchorKey.includes(recAnchorKey)
          ) {
            continue;
          }
        }

        seenFragments.add(rec.fragment.fragment_id);
        matches.push(structuredClone(rec));
        matchedInBundle = true;
      }
      if (matchedInBundle) {
        this.touchEntry(entry.bundle.evidence_ref, entry, nowMs);
      }
    }

    if (matches.length > 0) {
      this.hits += 1;
    } else {
      this.misses += 1;
    }
    return matches;
  }

  public clearScope(scope: EvidenceScopeKey): number {
    const { bucketKey } = validateScopeKey(scope);
    const bucket = this.scopes.get(bucketKey);
    if (!bucket) return 0;
    const refs = [...bucket.refs];
    for (const ref of refs) {
      this.removeBundleByRef(ref, "clear");
    }
    return refs.length;
  }

  public getStats(): SessionEvidenceStats {
    this.purgeExpired();
    return {
      active_scopes: this.scopes.size,
      active_bundles: this.bundlesByRef.size,
      global_bytes: this.globalBytes,
      max_global_bytes: this.maxGlobalBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expirations: this.expirations,
    };
  }
}
