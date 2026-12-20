import fs from "node:fs";
import path from "node:path";
import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
  type AdapterFetchResult,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type DocumentKind,
  type Fragment,
  type TextAuthority,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type FetchFn,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  deterministicId,
  fetchWithSnapshot,
  loadSourceRecord,
  normalizeLegalText,
  POLITE_USER_AGENT,
  resolveRepoRoot,
  sha256Hex,
} from "../global/http-client.js";

// Re-export the shared HTTP primitives so regional adapters (and tests) import a single module.
export { fetchWithSnapshot, loadSourceRecord, POLITE_USER_AGENT, resolveRepoRoot };
export type { AdapterMode, FetchFn };

export const REGIONAL_FIXTURES_RELATIVE_DIR = "data/fixtures/regional";

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

/**
 * Options shared by every regional adapter.
 * - `mode` defaults to "fixture" (deterministic, offline).
 * - `crawlDelayMs` overrides the robots.txt Crawl-delay of the source (set to 0 in mocked tests).
 * - `sleepFn` / `now` are injectable so pacing can be asserted without real waiting.
 */
export interface RegionalAdapterOptions extends GlobalAdapterOptions {
  repoRoot?: string;
  regionalFixturesDir?: string;
  crawlDelayMs?: number;
  sleepFn?: SleepFn;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Verified regional fixture loading (exact byte_size + SHA-256 against PROVENANCE.json)
// ---------------------------------------------------------------------------

export interface RegionalProvenanceEntry {
  fixture_file: string;
  relative_path: string;
  source_id: string;
  source_url: string;
  final_url: string;
  retrieval_timestamp_utc: string;
  http_status: number | null;
  content_type: string;
  byte_size: number;
  sha256: string;
  extraction_method?: string;
  truncated?: boolean;
  raw_payload_byte_length?: number;
  raw_payload_sha256?: string;
  license_reuse_url?: string | null;
  observed_authority_scope?: string;
  derivation_note?: string;
  compliance_notes?: string;
  license_note?: string;
}

export interface RegionalProvenanceManifest {
  schema_version: string;
  task_id: string;
  fixture_count: number;
  sources_with_fixtures: string[];
  fixtures: RegionalProvenanceEntry[];
}

export interface LoadedRegionalFixture {
  filename: string;
  filePath: string;
  bytes: Buffer;
  text: string;
  /** Parsed JSON body when the fixture is JSON; null for HTML/XML/text fixtures. */
  json: unknown;
  snapshot: AcquisitionSnapshot;
  provenance: RegionalProvenanceEntry;
}

export function resolveRegionalFixturesDir(repoRoot?: string, override?: string): string {
  if (override) return override;
  return path.join(repoRoot ?? resolveRepoRoot(), REGIONAL_FIXTURES_RELATIVE_DIR);
}

const regionalProvenanceCache = new Map<string, RegionalProvenanceManifest>();

export function loadRegionalProvenance(
  repoRoot?: string,
  fixturesDirOverride?: string,
): RegionalProvenanceManifest {
  const dir = resolveRegionalFixturesDir(repoRoot, fixturesDirOverride);
  const cached = regionalProvenanceCache.get(dir);
  if (cached) return cached;
  const provPath = path.join(dir, "PROVENANCE.json");
  if (!fs.existsSync(provPath)) {
    throw new Error(`Regional PROVENANCE.json not found at ${provPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(provPath, "utf8")) as RegionalProvenanceManifest;
  if (!Array.isArray(parsed.fixtures)) {
    throw new Error(`Regional PROVENANCE.json at ${provPath} has no fixtures[] array`);
  }
  regionalProvenanceCache.set(dir, parsed);
  return parsed;
}

function isJsonContent(filename: string): boolean {
  return filename.toLowerCase().endsWith(".json");
}

/**
 * Load a regional fixture from data/fixtures/regional/, verifying that the on-disk bytes match
 * PROVENANCE.json exactly (byte_size AND sha256). Any mismatch, or a fixture missing from the
 * manifest, throws: unverified bytes are never served as evidence.
 */
export function loadRegionalFixture(
  filename: string,
  repoRoot?: string,
  fixturesDirOverride?: string,
): LoadedRegionalFixture {
  const dir = resolveRegionalFixturesDir(repoRoot, fixturesDirOverride);
  const manifest = loadRegionalProvenance(repoRoot, fixturesDirOverride);
  const provenance = manifest.fixtures.find((f) => f.fixture_file === filename);
  if (!provenance) {
    throw new Error(`Regional fixture ${filename} is not listed in PROVENANCE.json; refusing to load unverified bytes.`);
  }

  const filePath = path.join(dir, filename);
  const bytes = fs.readFileSync(filePath);
  if (bytes.byteLength !== provenance.byte_size) {
    throw new Error(
      `Regional fixture byte_size mismatch for ${filename}: expected ${provenance.byte_size}, found ${bytes.byteLength}`,
    );
  }
  const actualSha = sha256Hex(bytes);
  if (actualSha.toLowerCase() !== provenance.sha256.toLowerCase()) {
    throw new Error(
      `Regional fixture SHA-256 mismatch for ${filename}: expected ${provenance.sha256}, computed ${actualSha}`,
    );
  }

  const text = bytes.toString("utf8");
  const json: unknown = isJsonContent(filename) ? JSON.parse(text) : null;

  const rightsParts = [
    provenance.observed_authority_scope,
    provenance.compliance_notes,
    provenance.license_note,
    provenance.derivation_note,
  ].filter((p): p is string => typeof p === "string" && p.length > 0);

  const snapshot = AcquisitionSnapshotSchema.parse({
    snapshot_id: deterministicId("snap", provenance.source_id, filename, actualSha),
    source_id: provenance.source_id,
    source_url: provenance.source_url,
    final_url: provenance.final_url,
    retrieved_at: provenance.retrieval_timestamp_utc,
    http_status: provenance.http_status,
    content_type: provenance.content_type,
    byte_length: bytes.byteLength,
    sha256: actualSha,
    storage_ref: provenance.relative_path,
    fixture_backed: true,
    rights_note:
      rightsParts.length > 0
        ? rightsParts.join(" ")
        : `Verified T100 regional fixture for ${provenance.source_id}.`,
    license_url: provenance.license_reuse_url ?? null,
  });

  return { filename, filePath, bytes, text, json, snapshot, provenance };
}

export interface RegionalFixtureVerification {
  fixture_file: string;
  source_id: string;
  byte_size: number;
  sha256: string;
  verified: boolean;
  error: string | null;
}

/** Verify every fixture listed in PROVENANCE.json (used by tests and health reporting). */
export function verifyAllRegionalFixtures(
  repoRoot?: string,
  fixturesDirOverride?: string,
): RegionalFixtureVerification[] {
  const manifest = loadRegionalProvenance(repoRoot, fixturesDirOverride);
  return manifest.fixtures.map((entry) => {
    try {
      const fix = loadRegionalFixture(entry.fixture_file, repoRoot, fixturesDirOverride);
      return {
        fixture_file: entry.fixture_file,
        source_id: entry.source_id,
        byte_size: fix.bytes.byteLength,
        sha256: fix.snapshot.sha256,
        verified: true,
        error: null,
      };
    } catch (err) {
      return {
        fixture_file: entry.fixture_file,
        source_id: entry.source_id,
        byte_size: entry.byte_size,
        sha256: entry.sha256,
        verified: false,
        error: errorMessage(err),
      };
    }
  });
}

// ---------------------------------------------------------------------------
// Polite pacing (robots.txt Crawl-delay) & abort helpers
// ---------------------------------------------------------------------------

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Per-host minimum-interval pacer enforcing a robots.txt Crawl-delay. The first request to a host
 * is never delayed; each later request waits until `delayMs` has elapsed since the previous one.
 */
export class PolitePacer {
  private readonly lastRequestAt = new Map<string, number>();

  constructor(
    private readonly delayMs: number,
    private readonly sleepFn: SleepFn = abortableSleep,
    private readonly now: () => number = Date.now,
  ) {}

  public get crawlDelayMs(): number {
    return this.delayMs;
  }

  /** Returns the number of milliseconds waited (0 when no wait was needed). */
  public async wait(host: string, signal?: AbortSignal): Promise<number> {
    const key = host.toLowerCase();
    const last = this.lastRequestAt.get(key);
    let waited = 0;
    if (last !== undefined && this.delayMs > 0) {
      const remaining = last + this.delayMs - this.now();
      if (remaining > 0) {
        await this.sleepFn(remaining, signal);
        waited = remaining;
      }
    }
    this.lastRequestAt.set(key, this.now());
    return waited;
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when the caller aborted: such errors must propagate rather than trigger fixture fallback. */
export function isCallerAbort(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

export function resolveMode(options: RegionalAdapterOptions): AdapterMode {
  return options.mode ?? "fixture";
}

// ---------------------------------------------------------------------------
// Shared result builders & query filters
// ---------------------------------------------------------------------------

export type UnsupportedFilter = { filter: string; value: unknown; reason: string };

export interface CommonFilterOutcome {
  /** True when a jurisdiction/document-kind/language filter excludes this whole source. */
  excluded: boolean;
  applied: string[];
  unsupported: UnsupportedFilter[];
  warnings: string[];
}

export function applyCommonFilters(
  query: AdapterSearchQuery,
  source: { jurisdictionId: string; languages: string[]; documentKinds: DocumentKind[] },
): CommonFilterOutcome {
  const out: CommonFilterOutcome = { excluded: false, applied: [], unsupported: [], warnings: [] };

  if (query.jurisdictions && query.jurisdictions.length > 0) {
    out.applied.push(`jurisdictions=${query.jurisdictions.join(",")}`);
    if (!query.jurisdictions.includes(source.jurisdictionId)) out.excluded = true;
  }
  if (query.document_kinds && query.document_kinds.length > 0) {
    out.applied.push(`document_kinds=${query.document_kinds.join(",")}`);
    if (!query.document_kinds.some((k) => source.documentKinds.includes(k))) out.excluded = true;
  }
  if (query.languages && query.languages.length > 0) {
    const served = query.languages.filter((l) => source.languages.includes(l.toLowerCase()));
    if (served.length > 0) {
      out.applied.push(`languages=${served.join(",")}`);
    }
    const unserved = query.languages.filter((l) => !source.languages.includes(l.toLowerCase()));
    for (const lang of unserved) {
      out.unsupported.push({
        filter: "languages",
        value: lang,
        reason: `Source serves only ${source.languages.join(", ")} original-language text.`,
      });
    }
    if (served.length === 0) out.excluded = true;
  }
  if (query.cursor) {
    out.unsupported.push({
      filter: "cursor",
      value: query.cursor,
      reason: "Pagination cursors are not supported by this regional adapter.",
    });
  }
  return out;
}

export function emptySearchResult(
  sourceId: string,
  parts: {
    warnings?: string[];
    filtersApplied?: string[];
    filtersUnsupported?: UnsupportedFilter[];
    fixtureBacked?: boolean;
  } = {},
): AdapterSearchResult {
  return {
    source_id: sourceId,
    items: [],
    next_cursor: null,
    filters_applied: parts.filtersApplied ?? [],
    filters_unsupported: parts.filtersUnsupported ?? [],
    warnings: parts.warnings ?? [],
    fixture_backed: parts.fixtureBacked ?? false,
  };
}

export function notFoundFetchResult(
  sourceId: string,
  warnings: string[],
  fixtureBacked: boolean = false,
): AdapterFetchResult {
  return {
    source_id: sourceId,
    found: false,
    work: null,
    version: null,
    renditions: [],
    fragments: [],
    snapshots: [],
    warnings,
    fixture_backed: fixtureBacked,
  };
}

export interface FragmentInput {
  renditionId: string;
  versionId: string;
  workId: string;
  anchor: string;
  parentHeadings: string[];
  sequenceIndex: number;
  originalText: string;
  extractionMethod: string;
  officialUrl: string | null;
  snapshotHash: string;
  textAuthority?: TextAuthority;
  uncertaintyReason?: string;
}

export function buildFragment(input: FragmentInput): Fragment {
  return {
    fragment_id: deterministicId("frag", input.renditionId, input.anchor, String(input.sequenceIndex)),
    rendition_id: input.renditionId,
    version_id: input.versionId,
    work_id: input.workId,
    anchor: input.anchor,
    parent_headings: input.parentHeadings,
    sequence_index: input.sequenceIndex,
    original_text: input.originalText,
    normalized_text: normalizeLegalText(input.originalText),
    normalization_version: NORMALIZATION_VERSION,
    extraction_method: input.extractionMethod,
    is_ocr: false,
    uncertainty_spans: input.uncertaintyReason
      ? [{ start: 0, end: input.originalText.length, reason: input.uncertaintyReason }]
      : [],
    official_url: input.officialUrl,
    snapshot_hash: input.snapshotHash,
    text_authority: input.textAuthority ?? "authoritative_text",
  };
}

/** Normalize anchors like "s1", "S 1", "Art. 1", "제1조" for tolerant matching. */
export function normalizeAnchor(anchor: string): string {
  return anchor
    .toLowerCase()
    .replace(/[º°ª.]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

export function filterFragmentsByAnchor(fragments: Fragment[], anchor?: string): Fragment[] {
  if (!anchor) return fragments;
  const wanted = normalizeAnchor(anchor);
  return fragments.filter((f) => normalizeAnchor(f.anchor) === wanted);
}

export function isoDateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return m?.[1] ?? null;
}

export function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Redact additional secret query parameters (such as South Korea MOLEG DRF `OC`)
 * that are not covered by the shared global `redactUrlSecrets`.
 */
export function redactUrlParams(rawUrl: string, paramNames: readonly string[]): string {
  const lowerSet = new Set(paramNames.map((p) => p.toLowerCase()));
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (lowerSet.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "REDACTED");
      }
    }
    return parsed.toString();
  } catch {
    let out = rawUrl;
    for (const name of paramNames) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`([?&]${escaped}=)[^&\\s]+`, "gi"), "$1REDACTED");
    }
    return out;
  }
}

/**
 * Return a copy of an AcquisitionSnapshot with URLs scrubbed by `redact` and a recomputed snapshot_id.
 */
export function sanitizeSnapshotUrls(
  snapshot: AcquisitionSnapshot,
  redact: (raw: string) => string,
): AcquisitionSnapshot {
  const sourceUrl = redact(snapshot.source_url);
  const finalUrl = redact(snapshot.final_url);
  if (sourceUrl === snapshot.source_url && finalUrl === snapshot.final_url) {
    return snapshot;
  }
  return AcquisitionSnapshotSchema.parse({
    ...snapshot,
    snapshot_id: deterministicId("snap", snapshot.source_id, finalUrl, snapshot.sha256),
    source_url: sourceUrl,
    final_url: finalUrl,
  });
}
