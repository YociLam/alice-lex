import {
  type AcquisitionSnapshot,
  type AdapterFetchRequest,
  type AdapterFetchResult,
  type AdapterHealthCheckResult,
  type AdapterSearchItem,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type ComplianceGateStatus,
  type Fragment,
  type FullTextAccessStatus,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type ScholarshipAccessInfo,
  ScholarshipAccessInfoSchema,
  type SourceAdapter,
  type SourceRecord,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  POLITE_USER_AGENT,
  type SnapshotFetchResult,
  buildDefaultComplianceGate,
  deterministicId,
  fetchWithSnapshot,
  loadGlobalFixture,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const CROSSREF_API_BASE = "https://api.crossref.org/works";
const CROSSREF_DOCS_URL = "https://www.crossref.org/documentation/retrieve-metadata/rest-api/";
const OPENALEX_API_BASE = "https://api.openalex.org/works";
const OPENALEX_DOCS_URL = "https://docs.openalex.org/how-to-use-the-api/api-overview";

export interface ScholarshipAdapterSearchItem extends AdapterSearchItem {
  scholarship_access: ScholarshipAccessInfo;
}

export interface ScholarshipAdapterSearchResult extends AdapterSearchResult {
  items: ScholarshipAdapterSearchItem[];
}

export interface ScholarshipAdapterFetchResult extends AdapterFetchResult {
  scholarship_access: ScholarshipAccessInfo | null;
}

export interface RateLimitSnapshot {
  limit: string | null;
  remaining: string | null;
  reset: string | null;
  limitUsd: string | null;
  remainingUsd: string | null;
  interval: string | null;
}

// ---------------------------------------------------------------------------
// Crossref Polite Pool, Pacing & 429/503 Retry Helpers
// ---------------------------------------------------------------------------

/** Minimum spacing between live Crossref requests on the anonymous public pool (~1 req/s). */
export const CROSSREF_PUBLIC_MIN_INTERVAL_MS = 1150;
/** Minimum spacing between live Crossref requests when a Polite Pool `mailto` is configured. */
export const CROSSREF_POLITE_MIN_INTERVAL_MS = 350;
/** Upper bound for honoring a Crossref `Retry-After` header before the single retry. */
export const CROSSREF_MAX_RETRY_AFTER_MS = 2500;
/** Wait used before the single retry when Crossref sends no usable `Retry-After`. */
export const CROSSREF_DEFAULT_RETRY_AFTER_MS = 1000;

export interface CrossrefAdapterOptions extends GlobalAdapterOptions {
  /** Crossref Polite Pool contact; falls back to `env.CROSSREF_MAILTO` (or `process.env`). */
  mailto?: string;
  /**
   * Minimum spacing (ms) between outbound live requests of this adapter instance.
   * Defaults: 0 in fixture mode, 1150 anonymous live/hybrid, 350 with `mailto`.
   */
  minRequestIntervalMs?: number;
  /** Injectable clock (unit tests). */
  nowFn?: () => number;
  /** Injectable abortable sleep (unit tests). */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Caller aborted request");
}

/** Sleep that rejects promptly when the caller's AbortSignal fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Parse an HTTP `Retry-After` value (delta-seconds or HTTP-date) into milliseconds,
 * clamped to `[0, maxMs]`. Returns `null` when absent or unparseable.
 */
export function parseRetryAfterMs(
  value: string | null | undefined,
  nowMs: number = Date.now(),
  maxMs: number = CROSSREF_MAX_RETRY_AFTER_MS,
): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let ms: number;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    ms = Math.round(Number.parseFloat(trimmed) * 1000);
  } else {
    const at = Date.parse(trimmed);
    if (Number.isNaN(at)) return null;
    ms = at - nowMs;
  }
  return Math.min(Math.max(ms, 0), maxMs);
}

function isUsableMailto(value: string | undefined): value is string {
  return typeof value === "string" && /^[^\s@()<>;,]+@[^\s@()<>;,]+\.[^\s@()<>;,]+$/.test(value.trim());
}

// ---------------------------------------------------------------------------
// Crossref Types & Strict Access Classifier
// ---------------------------------------------------------------------------

export interface CrossrefWorkRaw {
  DOI: string;
  title?: string[];
  publisher?: string;
  "container-title"?: string[];
  author?: Array<{ given?: string; family?: string; name?: string }>;
  issued?: { "date-parts"?: number[][] };
  published?: { "date-parts"?: number[][] };
  abstract?: string;
  URL?: string;
  resource?: { primary?: { URL?: string } };
  "is-referenced-by-count"?: number;
  license?: Array<{ URL?: string; "content-version"?: string }>;
  link?: Array<{
    URL?: string;
    "content-type"?: string;
    "content-version"?: string;
    "intended-application"?: string;
  }>;
}

interface CrossrefWorksResponse {
  message?: {
    items?: CrossrefWorkRaw[];
  };
}

const OPEN_LICENSE_URL_RE =
  /^https?:\/\/(?:creativecommons\.org\/(?:licenses|publicdomain)\/|opensource\.org\/licenses\/|spdx\.org\/licenses\/(?:CC-|MIT|Apache|BSD|GPL))/i;

const PROPRIETARY_TERMS_RE =
  /(cambridge\.org\/core\/terms|wiley\.com\/.*terms|elsevier\.com\/tdm|springer\.com\/.*tdm|tandfonline\.com\/.*terms|oxford.*terms)/i;

function formatCrossrefDate(parts?: number[][]): string | null {
  const row = parts?.[0];
  if (!row || !row[0]) return null;
  const y = String(row[0]).padStart(4, "0");
  const m = row[1] ? String(row[1]).padStart(2, "0") : null;
  const d = row[2] ? String(row[2]).padStart(2, "0") : null;
  if (m && d) return `${y}-${m}-${d}`;
  if (m) return `${y}-${m}`;
  return y;
}

/**
 * Strictly separates Crossref bibliographic metadata availability from full-text access rights.
 * CRITICAL:
 * - Proprietary publisher terms URLs (e.g. cambridge.org/core/terms) MUST NEVER be classified as open_full_text!
 * - Links with intended-application: "similarity-checking" MUST NEVER be classified as open_full_text!
 */
export function classifyCrossrefAccess(
  item: CrossrefWorkRaw,
  workId: string,
): ScholarshipAccessInfo {
  const licenses = (item.license ?? []).map((l) => l.URL).filter((u): u is string => Boolean(u));
  const openLicenseUrl = licenses.find((u) => OPEN_LICENSE_URL_RE.test(u)) ?? null;
  const proprietaryLicenseUrl =
    licenses.find((u) => PROPRIETARY_TERMS_RE.test(u) || !OPEN_LICENSE_URL_RE.test(u)) ?? null;

  const links = item.link ?? [];
  const nonSimilarityLinks = links.filter(
    (l) => l.URL && l["intended-application"]?.toLowerCase() !== "similarity-checking",
  );
  const onlySimilarityChecking =
    links.length > 0 && nonSimilarityLinks.length === 0;

  let status: FullTextAccessStatus;
  let fullTextUrl: string | null = null;
  let fullTextLicenseUrl: string | null = null;
  let accessNotes: string;

  if (openLicenseUrl && nonSimilarityLinks.length > 0) {
    status = "open_full_text";
    fullTextUrl = nonSimilarityLinks[0]!.URL ?? null;
    fullTextLicenseUrl = openLicenseUrl;
    accessNotes = `Verified open license (${openLicenseUrl}) with non-similarity-checking full-text link.`;
  } else if (proprietaryLicenseUrl || onlySimilarityChecking) {
    status = "publisher_paywalled_or_restricted";
    fullTextUrl = null;
    fullTextLicenseUrl = proprietaryLicenseUrl;
    accessNotes = onlySimilarityChecking
      ? `Restricted publisher record: Crossref link has intended-application="similarity-checking" and license "${proprietaryLicenseUrl ?? "none"}" is NOT an open license; full text is NOT open_full_text.`
      : `Proprietary publisher license/terms (${proprietaryLicenseUrl}); bibliographic metadata is available, full text is restricted/paywalled.`;
  } else if (openLicenseUrl) {
    status = "metadata_only";
    fullTextUrl = null;
    fullTextLicenseUrl = openLicenseUrl;
    accessNotes = `Open license (${openLicenseUrl}) declared in Crossref metadata, but no non-similarity-checking full-text download URL provided.`;
  } else {
    status = "metadata_only";
    fullTextUrl = null;
    fullTextLicenseUrl = null;
    accessNotes =
      "Crossref bibliographic metadata only (no open license and no full-text link in Crossref record); check publisher landing page or OA repository separately.";
  }

  const authors = (item.author ?? [])
    .map((a) => a.name ?? [a.given, a.family].filter(Boolean).join(" ").trim())
    .filter(Boolean);

  return ScholarshipAccessInfoSchema.parse({
    work_id: workId,
    doi: item.DOI,
    openalex_id: null,
    publisher: item.publisher ?? null,
    container_title: item["container-title"]?.[0] ?? null,
    authors,
    publication_date: formatCrossrefDate(item.published?.["date-parts"] ?? item.issued?.["date-parts"]),
    metadata_available: true,
    metadata_license:
      "CC0 (bibliographic facts via Crossref REST API); abstracts and full text remain subject to publisher copyright/license.",
    full_text_access_status: status,
    full_text_url: fullTextUrl,
    full_text_license_url: fullTextLicenseUrl,
    oa_status_raw: openLicenseUrl ? "open_license_declared" : proprietaryLicenseUrl ? "proprietary_terms" : null,
    cited_by_count: item["is-referenced-by-count"] ?? null,
    access_notes: accessNotes,
  });
}

export class CrossrefScholarshipAdapter implements SourceAdapter {
  public readonly sourceId = "GLOBAL_CROSSREF";
  public lastRateLimit: RateLimitSnapshot | null = null;
  /** Effective per-instance minimum spacing between outbound live requests (ms). */
  public readonly minRequestIntervalMs: number;
  private readonly mode: AdapterMode;
  private readonly options: CrossrefAdapterOptions;
  private readonly record: SourceRecord;
  private readonly mailto: string | null;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private lastRequestAt: number | null = null;
  private pacingQueue: Promise<void> = Promise.resolve();

  constructor(options: CrossrefAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
    const rawMailto = options.mailto ?? (options.env ?? process.env).CROSSREF_MAILTO;
    this.mailto = isUsableMailto(rawMailto) ? rawMailto.trim() : null;
    this.nowFn = options.nowFn ?? Date.now;
    this.sleepFn = options.sleepFn ?? abortableSleep;
    const defaultInterval =
      this.mode === "fixture"
        ? 0
        : this.mailto
          ? CROSSREF_POLITE_MIN_INTERVAL_MS
          : CROSSREF_PUBLIC_MIN_INTERVAL_MS;
    const configured = options.minRequestIntervalMs;
    this.minRequestIntervalMs =
      typeof configured === "number" && Number.isFinite(configured) && configured >= 0
        ? configured
        : defaultInterval;
  }

  /** Whether a Crossref Polite Pool contact is configured (the address itself is never exposed). */
  public get politePoolEnabled(): boolean {
    return this.mailto !== null;
  }

  /** Crossref User-Agent; carries `(mailto:...)` only when the Polite Pool is configured. */
  private userAgent(): string {
    return this.mailto ? `${POLITE_USER_AGENT} (mailto:${this.mailto})` : POLITE_USER_AGENT;
  }

  private withMailto(url: string): string {
    if (!this.mailto) return url;
    return `${url}${url.includes("?") ? "&" : "?"}mailto=${encodeURIComponent(this.mailto)}`;
  }

  /** Strip the Polite Pool contact from any URL / message before it is recorded or surfaced. */
  private redactMailto(text: string): string {
    if (!this.mailto) return text;
    let out = text.replace(/([?&]mailto=)[^&\s"')]+/gi, "$1REDACTED");
    for (const needle of [this.mailto, encodeURIComponent(this.mailto)]) {
      out = out.split(needle).join("REDACTED");
    }
    return out;
  }

  /**
   * Serialize outbound live requests of this instance (concurrency 1) and space them by
   * `minRequestIntervalMs` measured from the COMPLETION of the previous request: live probing showed
   * Crossref's anonymous pool still answering HTTP 429 when a request started 1,194 ms after the
   * previous one STARTED but immediately after it completed. Returns the slot release function.
   */
  private async acquirePacingSlot(signal?: AbortSignal): Promise<() => void> {
    const previous = this.pacingQueue;
    let release!: () => void;
    this.pacingQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    let handedOff = false;
    try {
      await previous;
      if (signal?.aborted) throw abortReason(signal);
      if (this.minRequestIntervalMs > 0 && this.lastRequestAt !== null) {
        const waitMs = this.lastRequestAt + this.minRequestIntervalMs - this.nowFn();
        if (waitMs > 0) await this.sleepFn(waitMs, signal);
      }
      this.lastRequestAt = this.nowFn();
      handedOff = true;
      return () => {
        this.lastRequestAt = this.nowFn();
        release();
      };
    } finally {
      if (!handedOff) release();
    }
  }

  private async pacedFetch(
    url: string,
    signal: AbortSignal | undefined,
    rightsNote?: string,
  ): Promise<SnapshotFetchResult> {
    const releaseSlot = await this.acquirePacingSlot(signal);
    try {
      const res = await fetchWithSnapshot(this.withMailto(url), {
        sourceId: this.sourceId,
        headers: { Accept: "application/json", "User-Agent": this.userAgent() },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        rightsNote,
        licenseUrl: CROSSREF_DOCS_URL,
      });
      if (!this.mailto) return res;
      const finalUrl = this.redactMailto(res.finalUrl);
      return {
        ...res,
        finalUrl,
        snapshot: {
          ...res.snapshot,
          source_url: this.redactMailto(res.snapshot.source_url),
          final_url: this.redactMailto(res.snapshot.final_url),
        },
      };
    } catch (err) {
      throw new Error(this.redactMailto(err instanceof Error ? err.message : String(err)));
    } finally {
      releaseSlot();
    }
  }

  /**
   * Polite live GET: per-instance pacing, optional Polite Pool `mailto`, and at most ONE retry on
   * HTTP 429/503 honoring `Retry-After` (clamped to 2500 ms, aborted by the caller signal).
   * A second 429/503 is returned as-is so callers surface an honest warning (no retry loops).
   */
  private async crossrefGet(
    url: string,
    signal: AbortSignal | undefined,
    rightsNote?: string,
  ): Promise<SnapshotFetchResult & { retried: boolean; retryWaitMs: number | null }> {
    const first = await this.pacedFetch(url, signal, rightsNote);
    this.recordRateLimit(first);
    if (first.status !== 429 && first.status !== 503) {
      return { ...first, retried: false, retryWaitMs: null };
    }
    const retryWaitMs =
      parseRetryAfterMs(first.headers["retry-after"], this.nowFn()) ??
      Math.min(Math.max(CROSSREF_DEFAULT_RETRY_AFTER_MS, this.minRequestIntervalMs), CROSSREF_MAX_RETRY_AFTER_MS);
    await this.sleepFn(retryWaitMs, signal);
    const second = await this.pacedFetch(url, signal, rightsNote);
    this.recordRateLimit(second);
    return { ...second, retried: true, retryWaitMs };
  }

  private recordRateLimit(res: SnapshotFetchResult): void {
    this.lastRateLimit = {
      limit: res.headers["x-rate-limit-limit"] ?? null,
      remaining: null,
      reset: null,
      limitUsd: null,
      remainingUsd: null,
      interval: res.headers["x-rate-limit-interval"] ?? null,
    };
  }

  private describeFailure(res: { status: number; retried: boolean; retryWaitMs: number | null; blockReason: string | null }): string {
    const base = `HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`;
    return res.retried
      ? `${base} after 1 retry (waited ${res.retryWaitMs ?? 0} ms honoring Retry-After; no further retries)`
      : base;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      reason:
        "GLOBAL_CROSSREF public REST API (polite rate limiting ~1 req/s); strictly separates CC0 bibliographic metadata from publisher-restricted full text.",
    });
  }

  private toSearchItem(
    raw: CrossrefWorkRaw,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    score: number,
  ): ScholarshipAdapterSearchItem {
    const workId = deterministicId("work", this.sourceId, raw.DOI);
    const access = classifyCrossrefAccess(raw, workId);
    const title = raw.title?.[0] ?? `Crossref DOI ${raw.DOI}`;
    const pubDate = access.publication_date;
    const officialUrl = raw.URL ?? `https://doi.org/${raw.DOI}`;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "global-scholarship",
      issuing_body: raw.publisher ?? "Crossref Publisher",
      document_kind: "scholarship",
      authority_level: "scholarly_secondary",
      authority_evidence: `Crossref DOI bibliographic record (${raw.DOI}); secondary legal scholarship (NOT binding primary law). Full-text access: ${access.full_text_access_status}.`,
      publisher_identifiers: {
        doi: raw.DOI,
        full_text_access_status: access.full_text_access_status,
        metadata_available: String(access.metadata_available),
        ...(access.full_text_url ? { full_text_url: access.full_text_url } : {}),
        ...(access.full_text_license_url
          ? { full_text_license_url: access.full_text_license_url }
          : {}),
      },
      canonical_title: title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: officialUrl,
    };

    const versionId = deterministicId("ver", workId, pubDate ?? "undated");
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: pubDate ?? "bibliographic",
      publisher_version_id: raw.DOI,
      enacted_date: null,
      published_date: pubDate,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: pubDate && pubDate.length === 10 ? "day" : pubDate && pubDate.length === 7 ? "month" : pubDate ? "year" : "unknown",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "Crossref REST API bibliographic deposit",
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: pubDate,
        to: pubDate,
        complete: false,
        note: "Bibliographic metadata record only; full-text rights evaluated independently per work.",
      },
    };

    const renId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: officialUrl,
      content_type: "application/json",
    };

    const abstractClean = raw.abstract ? stripXmlTags(raw.abstract) : "";
    const text = abstractClean
      ? `${title}. ${abstractClean} [${access.access_notes}]`
      : `${title} (${raw.publisher ?? "Unknown publisher"}, DOI: ${raw.DOI}). ${access.access_notes}`;

    const fragment: Fragment = {
      fragment_id: deterministicId("frag", renId, "bibliographic"),
      rendition_id: renId,
      version_id: versionId,
      work_id: workId,
      anchor: "bibliographic-record",
      parent_headings: [raw["container-title"]?.[0] ?? raw.publisher ?? "Crossref", title],
      sequence_index: 0,
      original_text: text,
      normalized_text: normalizeLegalText(text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "crossref_rest_api_json",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: abstractClean ? "publisher_summary" : "commentary",
    };

    return {
      work,
      version,
      rendition,
      fragment,
      snapshot,
      score,
      snippet: makeSnippet(text),
      temporal_caveat: null,
      scholarship_access: access,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<ScholarshipAdapterSearchResult> {
    const warnings: string[] = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (this.mode === "live" || this.mode === "hybrid") {
      const url = `${CROSSREF_API_BASE}?query=${encodeURIComponent(query.query)}&rows=${Math.min(limit, 20)}`;
      try {
        const res = await this.crossrefGet(
          url,
          signal,
          "Crossref REST API bibliographic metadata (CC0 facts; full text publisher-controlled).",
        );
        if (!res.ok) throw new Error(this.describeFailure(res));
        if (res.retried) {
          warnings.push(
            `GLOBAL_CROSSREF recovered after 1 retry (waited ${res.retryWaitMs ?? 0} ms honoring Retry-After).`,
          );
        }
        const data = JSON.parse(res.bodyText) as CrossrefWorksResponse;
        const items = (data.message?.items ?? []).slice(0, limit).map((raw) =>
          this.toSearchItem(
            raw,
            res.snapshot,
            workspaceScope,
            Math.max(0.5, scoreTextMatch(query.query, raw.title?.[0] ?? "", raw.DOI, raw.publisher ?? "")),
          ),
        );
        return {
          source_id: this.sourceId,
          items,
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: [],
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `GLOBAL_CROSSREF live search failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: [],
            filters_unsupported: [],
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live GLOBAL_CROSSREF search failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fixA = loadGlobalFixture(this.sourceId, "global_crossref_works.json", this.options.fixturesDir);
    const fixB = loadGlobalFixture(
      this.sourceId,
      "global_crossref_works_license_link.json",
      this.options.fixturesDir,
    );
    const allRaw: Array<{ raw: CrossrefWorkRaw; snapshot: AcquisitionSnapshot }> = [
      ...((JSON.parse(fixA.text) as CrossrefWorksResponse).message?.items ?? []).map((raw) => ({
        raw,
        snapshot: fixA.snapshot,
      })),
      ...((JSON.parse(fixB.text) as CrossrefWorksResponse).message?.items ?? []).map((raw) => ({
        raw,
        snapshot: fixB.snapshot,
      })),
    ];

    const items: ScholarshipAdapterSearchItem[] = [];
    for (const { raw, snapshot } of allRaw) {
      const score = scoreTextMatch(
        query.query,
        raw.title?.[0] ?? "",
        raw.publisher ?? "",
        raw["container-title"]?.[0] ?? "",
        raw.DOI,
        raw.abstract ?? "",
      );
      if (score > 0) {
        items.push(this.toSearchItem(raw, snapshot, workspaceScope, score));
      }
    }

    items.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: [],
      filters_unsupported: [],
      warnings,
      fixture_backed: true,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<ScholarshipAdapterFetchResult> {
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const doi = (request.publisher_identifier ?? "").replace(/^https?:\/\/doi\.org\//i, "").trim();

    if ((this.mode === "live" || this.mode === "hybrid") && doi) {
      try {
        const res = await this.crossrefGet(`${CROSSREF_API_BASE}/${encodeURIComponent(doi)}`, signal);
        if (!res.ok) throw new Error(this.describeFailure(res));
        const parsed = JSON.parse(res.bodyText) as { message?: CrossrefWorkRaw };
        if (parsed.message) {
          const item = this.toSearchItem(parsed.message, res.snapshot, workspaceScope, 1);
          return {
            source_id: this.sourceId,
            found: true,
            work: item.work,
            version: item.version,
            renditions: [item.rendition],
            fragments: [item.fragment],
            snapshots: [res.snapshot],
            warnings: [],
            fixture_backed: false,
            scholarship_access: item.scholarship_access,
          };
        }
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [],
            warnings: [
              `GLOBAL_CROSSREF live DOI fetch failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
            scholarship_access: null,
          };
        }
      }
    }

    const searchRes = await this.search({ query: doi || "comparative constitutional law", limit: 10, workspace_scope: workspaceScope });
    const match = doi
      ? searchRes.items.find((i) => i.scholarship_access.doi?.toLowerCase() === doi.toLowerCase())
      : searchRes.items[0];

    if (!match) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`DOI "${doi}" not found in Crossref fixture set.`],
        fixture_backed: true,
        scholarship_access: null,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: match.work,
      version: match.version,
      renditions: [match.rendition],
      fragments: [match.fragment],
      snapshots: [match.snapshot],
      warnings: [],
      fixture_backed: true,
      scholarship_access: match.scholarship_access,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: "Running in deterministic fixture mode over 2 verified Crossref REST API samples (6 works).",
      };
    }

    try {
      const res = await this.crossrefGet(`${CROSSREF_API_BASE}?query=constitutional+law&rows=1`, signal);
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live Crossref REST API returned HTTP ${res.status}${res.retried ? " after 1 retry" : ""} (x-rate-limit-limit=${res.headers["x-rate-limit-limit"] ?? "n/a"}; polite_pool=${this.mailto ? "on" : "off"}; min_interval_ms=${this.minRequestIntervalMs}).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live GLOBAL_CROSSREF probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// OpenAlex Types & Strict Access Classifier
// ---------------------------------------------------------------------------

export interface OpenAlexLocation {
  is_oa?: boolean;
  license?: string | null;
  pdf_url?: string | null;
  landing_page_url?: string | null;
  source?: {
    display_name?: string | null;
    host_organization_name?: string | null;
  } | null;
}

export interface OpenAlexWorkRaw {
  id: string;
  doi?: string | null;
  title?: string;
  publication_date?: string | null;
  publication_year?: number | null;
  cited_by_count?: number | null;
  open_access?: {
    is_oa?: boolean;
    oa_status?: string | null;
    oa_url?: string | null;
    any_repository_has_fulltext?: boolean;
  };
  primary_location?: OpenAlexLocation | null;
  best_oa_location?: OpenAlexLocation | null;
  authorships?: Array<{ author?: { display_name?: string } }>;
  abstract_inverted_index?: Record<string, number[]> | null;
}

interface OpenAlexWorksResponse {
  results?: OpenAlexWorkRaw[];
}

function reconstructAbstract(inverted?: Record<string, number[]> | null): string | null {
  if (!inverted) return null;
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      pairs.push([pos, word]);
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((p) => p[1]).join(" ");
}

const OPENALEX_OA_LICENSES = new Set([
  "cc-by",
  "cc-by-sa",
  "cc-by-nc",
  "cc-by-nc-sa",
  "cc-by-nd",
  "cc-by-nc-nd",
  "cc0",
  "public-domain",
  "mit",
  "apache-2.0",
]);

/**
 * Accurately maps OpenAlex open_access.oa_status into canonical FullTextAccessStatus:
 * - diamond / gold (with OA license) -> open_full_text
 * - green (repository copy while primary publisher is closed) -> repository_green_oa
 * - closed -> publisher_paywalled_or_restricted
 */
export function classifyOpenAlexAccess(
  item: OpenAlexWorkRaw,
  workId: string,
): ScholarshipAccessInfo {
  const oaStatus = item.open_access?.oa_status?.toLowerCase() ?? null;
  const primaryLoc = item.primary_location;
  const bestOaLoc = item.best_oa_location;
  const rawLicense = bestOaLoc?.license ?? primaryLoc?.license ?? null;
  const hasKnownOaLicense = Boolean(
    rawLicense &&
      (OPENALEX_OA_LICENSES.has(rawLicense.toLowerCase()) || OPEN_LICENSE_URL_RE.test(rawLicense)),
  );

  let status: FullTextAccessStatus;
  let fullTextUrl: string | null = null;
  let accessNotes: string;

  if (oaStatus === "diamond" || oaStatus === "gold" || oaStatus === "hybrid") {
    const candidateUrl =
      bestOaLoc?.pdf_url ??
      primaryLoc?.pdf_url ??
      item.open_access?.oa_url ??
      bestOaLoc?.landing_page_url ??
      null;
    if (hasKnownOaLicense || (oaStatus === "diamond" && item.open_access?.is_oa)) {
      status = "open_full_text";
      fullTextUrl = candidateUrl;
      accessNotes = `OpenAlex oa_status="${oaStatus}" with license="${rawLicense ?? "unspecified"}" and direct OA URL.`;
    } else {
      status = "publisher_paywalled_or_restricted";
      fullTextUrl = null;
      accessNotes = `OpenAlex oa_status="${oaStatus}" without explicit open license; verify reuse rights before ingesting full text.`;
    }
  } else if (oaStatus === "green") {
    status = "repository_green_oa";
    fullTextUrl =
      bestOaLoc?.pdf_url ??
      bestOaLoc?.landing_page_url ??
      item.open_access?.oa_url ??
      null;
    accessNotes =
      "OpenAlex oa_status=\"green\": primary publisher version is NOT open access; a green OA repository copy (e.g. SSRN/institutional repo) is linked.";
  } else if (oaStatus === "closed" || oaStatus === "bronze") {
    status = "publisher_paywalled_or_restricted";
    fullTextUrl = null;
    accessNotes = `OpenAlex oa_status="${oaStatus}": bibliographic metadata available (CC0), full text is paywalled or lacks an open reuse license.`;
  } else {
    status = "metadata_only";
    fullTextUrl = null;
    accessNotes = "OpenAlex bibliographic metadata available; full-text open-access status unknown.";
  }

  const authors = (item.authorships ?? [])
    .map((a) => a.author?.display_name ?? "")
    .filter(Boolean);

  return ScholarshipAccessInfoSchema.parse({
    work_id: workId,
    doi: item.doi ? item.doi.replace(/^https?:\/\/doi\.org\//i, "") : null,
    openalex_id: item.id,
    publisher: primaryLoc?.source?.host_organization_name ?? primaryLoc?.source?.display_name ?? null,
    container_title: primaryLoc?.source?.display_name ?? null,
    authors,
    publication_date: item.publication_date ?? (item.publication_year ? String(item.publication_year) : null),
    metadata_available: true,
    metadata_license: "CC0 (OpenAlex scholarly metadata graph); linked full-text works retain independent publisher/OA licenses.",
    full_text_access_status: status,
    full_text_url: fullTextUrl,
    full_text_license_url: rawLicense,
    oa_status_raw: oaStatus,
    cited_by_count: item.cited_by_count ?? null,
    access_notes: accessNotes,
  });
}

export class OpenAlexScholarshipAdapter implements SourceAdapter {
  public readonly sourceId = "GLOBAL_OPENALEX";
  public lastRateLimit: RateLimitSnapshot | null = null;
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      reason:
        "GLOBAL_OPENALEX public REST API (tracks x-ratelimit-remaining credit/USD headers; separates CC0 metadata from per-work OA full-text status).",
    });
  }

  private toSearchItem(
    raw: OpenAlexWorkRaw,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    score: number,
  ): ScholarshipAdapterSearchItem {
    const workId = deterministicId("work", this.sourceId, raw.id);
    const access = classifyOpenAlexAccess(raw, workId);
    const title = raw.title ?? `OpenAlex Work ${raw.id}`;
    const officialUrl = raw.primary_location?.landing_page_url ?? raw.id;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "global-scholarship",
      issuing_body: access.publisher ?? "OpenAlex Indexed Publisher",
      document_kind: "scholarship",
      authority_level: "scholarly_secondary",
      authority_evidence: `OpenAlex scholarly record (${raw.id}); secondary scholarship (NOT binding primary law). oa_status=${access.oa_status_raw ?? "unknown"}, full_text_access_status=${access.full_text_access_status}.`,
      publisher_identifiers: {
        openalex_id: raw.id,
        ...(access.doi ? { doi: access.doi } : {}),
        full_text_access_status: access.full_text_access_status,
        ...(access.oa_status_raw ? { oa_status_raw: access.oa_status_raw } : {}),
        ...(access.full_text_url ? { full_text_url: access.full_text_url } : {}),
        ...(access.full_text_license_url
          ? { full_text_license_url: access.full_text_license_url }
          : {}),
      },
      canonical_title: title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: officialUrl,
    };

    const pubDate = access.publication_date;
    const versionId = deterministicId("ver", workId, pubDate ?? "undated");
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: pubDate ?? "bibliographic",
      publisher_version_id: raw.id,
      enacted_date: null,
      published_date: pubDate,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: pubDate && pubDate.length === 10 ? "day" : pubDate ? "year" : "unknown",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "OpenAlex REST API",
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: pubDate,
        to: pubDate,
        complete: false,
        note: "OpenAlex bibliographic metadata with per-work OA classification.",
      },
    };

    const renId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: officialUrl,
      content_type: "application/json",
    };

    const abstractText = reconstructAbstract(raw.abstract_inverted_index);
    const text = abstractText
      ? `${title}. ${abstractText} [${access.access_notes}]`
      : `${title} (${access.publisher ?? "Unknown publisher"}, oa_status=${access.oa_status_raw ?? "unknown"}). ${access.access_notes}`;

    const fragment: Fragment = {
      fragment_id: deterministicId("frag", renId, "bibliographic"),
      rendition_id: renId,
      version_id: versionId,
      work_id: workId,
      anchor: "openalex-record",
      parent_headings: [access.container_title ?? "OpenAlex", title],
      sequence_index: 0,
      original_text: text,
      normalized_text: normalizeLegalText(text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "openalex_rest_api_json",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: abstractText ? "publisher_summary" : "commentary",
    };

    return {
      work,
      version,
      rendition,
      fragment,
      snapshot,
      score,
      snippet: makeSnippet(text),
      temporal_caveat: null,
      scholarship_access: access,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<ScholarshipAdapterSearchResult> {
    const warnings: string[] = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (this.mode === "live" || this.mode === "hybrid") {
      const url = `${OPENALEX_API_BASE}?search=${encodeURIComponent(query.query)}&per-page=${Math.min(limit, 25)}`;
      try {
        const res = await fetchWithSnapshot(url, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "OpenAlex CC0 bibliographic graph (subject to credit/USD rate limits).",
          licenseUrl: OPENALEX_DOCS_URL,
        });
        this.lastRateLimit = {
          limit: res.headers["x-ratelimit-limit"] ?? null,
          remaining: res.headers["x-ratelimit-remaining"] ?? null,
          reset: res.headers["x-ratelimit-reset"] ?? null,
          limitUsd: res.headers["x-ratelimit-limit-usd"] ?? null,
          remainingUsd: res.headers["x-ratelimit-remaining-usd"] ?? null,
          interval: null,
        };
        if (this.lastRateLimit.remaining && Number(this.lastRateLimit.remaining) < 50) {
          warnings.push(
            `GLOBAL_OPENALEX rate-limit remaining is low: ${this.lastRateLimit.remaining} credits.`,
          );
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = JSON.parse(res.bodyText) as OpenAlexWorksResponse;
        const items = (data.results ?? []).slice(0, limit).map((raw) =>
          this.toSearchItem(
            raw,
            res.snapshot,
            workspaceScope,
            Math.max(0.5, scoreTextMatch(query.query, raw.title ?? "", raw.id, raw.doi ?? "")),
          ),
        );
        return {
          source_id: this.sourceId,
          items,
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: [],
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `GLOBAL_OPENALEX live search failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: [],
            filters_unsupported: [],
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live GLOBAL_OPENALEX search failed; fell back to verified Phase 0 fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fix = loadGlobalFixture(this.sourceId, "global_openalex_works.json", this.options.fixturesDir);
    const data = JSON.parse(fix.text) as OpenAlexWorksResponse;
    const items: ScholarshipAdapterSearchItem[] = [];
    for (const raw of data.results ?? []) {
      const score = scoreTextMatch(
        query.query,
        raw.title ?? "",
        raw.id,
        raw.doi ?? "",
        raw.open_access?.oa_status ?? "",
      );
      if (score > 0) {
        items.push(this.toSearchItem(raw, fix.snapshot, workspaceScope, score));
      }
    }

    items.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: [],
      filters_unsupported: [],
      warnings,
      fixture_backed: true,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<ScholarshipAdapterFetchResult> {
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const id = (request.publisher_identifier ?? "").trim();

    if ((this.mode === "live" || this.mode === "hybrid") && id) {
      const workSlug = id.replace(/^https?:\/\/openalex\.org\//i, "");
      try {
        const res = await fetchWithSnapshot(`${OPENALEX_API_BASE}/${encodeURIComponent(workSlug)}`, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          licenseUrl: OPENALEX_DOCS_URL,
        });
        this.lastRateLimit = {
          limit: res.headers["x-ratelimit-limit"] ?? null,
          remaining: res.headers["x-ratelimit-remaining"] ?? null,
          reset: res.headers["x-ratelimit-reset"] ?? null,
          limitUsd: res.headers["x-ratelimit-limit-usd"] ?? null,
          remainingUsd: res.headers["x-ratelimit-remaining-usd"] ?? null,
          interval: null,
        };
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = JSON.parse(res.bodyText) as OpenAlexWorkRaw;
        const item = this.toSearchItem(raw, res.snapshot, workspaceScope, 1);
        return {
          source_id: this.sourceId,
          found: true,
          work: item.work,
          version: item.version,
          renditions: [item.rendition],
          fragments: [item.fragment],
          snapshots: [res.snapshot],
          warnings: [],
          fixture_backed: false,
          scholarship_access: item.scholarship_access,
        };
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [],
            warnings: [
              `GLOBAL_OPENALEX live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
            scholarship_access: null,
          };
        }
      }
    }

    const searchRes = await this.search({
      query: id || "international treaty law",
      limit: 10,
      workspace_scope: workspaceScope,
    });
    const match = id
      ? searchRes.items.find(
          (i) =>
            i.scholarship_access.openalex_id?.endsWith(id) ||
            i.scholarship_access.doi?.toLowerCase() === id.toLowerCase(),
        )
      : searchRes.items[0];

    if (!match) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`OpenAlex work "${id}" not found in Phase 0 fixture.`],
        fixture_backed: true,
        scholarship_access: null,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: match.work,
      version: match.version,
      renditions: [match.rendition],
      fragments: [match.fragment],
      snapshots: [match.snapshot],
      warnings: [],
      fixture_backed: true,
      scholarship_access: match.scholarship_access,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: "Running in deterministic fixture mode over verified OpenAlex works fixture (green, diamond, closed).",
      };
    }

    try {
      const res = await fetchWithSnapshot(`${OPENALEX_API_BASE}?search=treaty+law&per-page=1`, {
        sourceId: this.sourceId,
        headers: { Accept: "application/json" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: OPENALEX_DOCS_URL,
      });
      this.lastRateLimit = {
        limit: res.headers["x-ratelimit-limit"] ?? null,
        remaining: res.headers["x-ratelimit-remaining"] ?? null,
        reset: res.headers["x-ratelimit-reset"] ?? null,
        limitUsd: res.headers["x-ratelimit-limit-usd"] ?? null,
        remainingUsd: res.headers["x-ratelimit-remaining-usd"] ?? null,
        interval: null,
      };
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live OpenAlex API returned HTTP ${res.status} (x-ratelimit-remaining=${this.lastRateLimit.remaining ?? "n/a"}).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live GLOBAL_OPENALEX probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
