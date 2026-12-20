import type {
  AcquisitionSnapshot,
  AdapterFetchRequest,
  AdapterFetchResult,
  AdapterHealthCheckResult,
  AdapterHistoryRequest,
  AdapterHistoryResult,
  AdapterSearchItem,
  AdapterSearchQuery,
  AdapterSearchResult,
  ComplianceGateStatus,
  Fragment,
  LanguageRendition,
  LegalVersion,
  LegalWork,
  SourceAdapter,
  SourceRecord,
  VersionStatus,
  WorkspaceScope,
} from "../../contracts/index.js";
import {
  buildDefaultComplianceGate,
  deterministicId,
  isValidIsoDate,
  makeSnippet,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "../global/http-client.js";
import {
  type AdapterMode,
  type RegionalAdapterOptions,
  PolitePacer,
  applyCommonFilters,
  buildFragment,
  emptySearchResult,
  errorMessage,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  hostOf,
  isCallerAbort,
  isoDateOnly,
  loadRegionalFixture,
  loadSourceRecord,
  notFoundFetchResult,
  resolveMode,
} from "./regional-fixtures.js";

export const AU_FRL_SOURCE_ID = "AU_FRL";
export const AU_FRL_API_BASE = "https://api.prod.legislation.gov.au/v1";
export const AU_FRL_WWW_BASE = "https://www.legislation.gov.au";
export const AU_FRL_TERMS_URL = "https://www.legislation.gov.au/terms-of-use";
export const AU_FRL_CC_BY_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
/** robots.txt on www.legislation.gov.au: `User-agent: * Crawl-delay: 10`. */
export const AU_FRL_WWW_CRAWL_DELAY_MS = 10_000;
export const AU_FRL_ATTRIBUTION_NOTICE =
  "Contains material from the Australian Federal Register of Legislation (Office of Parliamentary Counsel), " +
  "licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); see https://www.legislation.gov.au/terms-of-use. " +
  "The Commonwealth Coat of Arms and material marked otherwise are excluded.";

const AU_FIXTURE_VERSIONS = "au_frl_privacy_act_1988_versions_odata.json";
const AU_FIXTURE_TEXT = "au_frl_privacy_act_1988_s1_s2_excerpt.json";
const AU_JURISDICTION = "au-commonwealth";
const AU_ISSUING_BODY = "Parliament of the Commonwealth of Australia (published by the Office of Parliamentary Counsel, Federal Register of Legislation)";

// ---------------------------------------------------------------------------
// OData parsing
// ---------------------------------------------------------------------------

export interface AuFrlAmendingReason {
  affect: string;
  markdown: string;
  amending_title_id: string | null;
  amending_title_name: string | null;
  provisions: string | null;
}

export interface AuFrlVersionRow {
  titleId: string;
  name: string;
  start: string;
  end: string | null;
  isCurrent: boolean;
  isLatest: boolean;
  status: string;
  registerId: string | null;
  registeredAt: string | null;
  compilationNumber: string | null;
  hasUnincorporatedAmendments: boolean;
  reasons: AuFrlAmendingReason[];
}

interface RawODataReason {
  affect?: string;
  markdown?: string;
  affectedByTitle?: { titleId?: string; name?: string; provisions?: string } | null;
}

interface RawODataVersion {
  titleId?: string;
  name?: string;
  start?: string;
  end?: string | null;
  isCurrent?: boolean;
  isLatest?: boolean;
  status?: string;
  registerId?: string | null;
  registeredAt?: string | null;
  compilationNumber?: string | null;
  hasUnincorporatedAmendments?: boolean;
  reasons?: RawODataReason[];
}

export function parseAuFrlVersionsOData(json: unknown): AuFrlVersionRow[] {
  const value = (json as { value?: RawODataVersion[] } | null)?.value;
  if (!Array.isArray(value)) {
    throw new Error("FRL OData Versions payload has no value[] array");
  }
  const rows: AuFrlVersionRow[] = [];
  for (const raw of value) {
    const start = isoDateOnly(raw.start ?? null);
    if (!raw.titleId || !start) continue;
    rows.push({
      titleId: raw.titleId,
      name: raw.name ?? raw.titleId,
      start,
      end: isoDateOnly(raw.end ?? null),
      isCurrent: raw.isCurrent === true,
      isLatest: raw.isLatest === true,
      status: raw.status ?? "Unknown",
      registerId: raw.registerId ?? null,
      registeredAt: raw.registeredAt ?? null,
      compilationNumber: raw.compilationNumber ?? null,
      hasUnincorporatedAmendments: raw.hasUnincorporatedAmendments === true,
      reasons: (raw.reasons ?? []).map((r) => ({
        affect: r.affect ?? "Unknown",
        markdown: r.markdown ?? "",
        amending_title_id: r.affectedByTitle?.titleId ?? null,
        amending_title_name: r.affectedByTitle?.name ?? null,
        provisions: r.affectedByTitle?.provisions ?? null,
      })),
    });
  }
  // Chronological order (oldest first) for timelines.
  rows.sort((a, b) => a.start.localeCompare(b.start));
  return rows;
}

export interface AuFrlTitleRow {
  id: string;
  name: string;
  collection: string | null;
  status: string | null;
  isInForce: boolean | null;
  makingDate: string | null;
  year: number | null;
  number: number | null;
}

export function parseAuFrlTitlesOData(json: unknown): AuFrlTitleRow[] {
  const value = (json as { value?: Array<Record<string, unknown>> } | null)?.value;
  if (!Array.isArray(value)) {
    throw new Error("FRL OData Titles payload has no value[] array");
  }
  const rows: AuFrlTitleRow[] = [];
  for (const raw of value) {
    const id = typeof raw.id === "string" ? raw.id : typeof raw.titleId === "string" ? raw.titleId : null;
    const name = typeof raw.name === "string" ? raw.name : null;
    if (!id || !name) continue;
    rows.push({
      id,
      name,
      collection: typeof raw.collection === "string" ? raw.collection : null,
      status: typeof raw.status === "string" ? raw.status : null,
      isInForce: typeof raw.isInForce === "boolean" ? raw.isInForce : null,
      makingDate: isoDateOnly(typeof raw.makingDate === "string" ? raw.makingDate : null),
      year: typeof raw.year === "number" ? raw.year : null,
      number: typeof raw.number === "number" ? raw.number : null,
    });
  }
  return rows;
}

/**
 * Derive the contract status of an OData version row relative to a reference date.
 * FRL labels scheduled future versions `status: "InForce"`; they are not yet in force until `start`.
 */
export function deriveAuFrlVersionStatus(row: AuFrlVersionRow, referenceDate: string): VersionStatus {
  if (row.status === "Repealed") return "repealed";
  if (row.start > referenceDate) return "not_yet_in_force";
  if (row.end && row.end <= referenceDate) return "historical";
  if (row.status === "InForce") return "in_force";
  return "unknown";
}

/** Point-in-time resolution: the row whose [start, end) interval contains `date`. */
export function resolveAuFrlVersionAt(rows: AuFrlVersionRow[], date: string): AuFrlVersionRow | null {
  for (const row of rows) {
    if (row.start <= date && (row.end === null || date < row.end)) return row;
  }
  return null;
}

/** Split a stripped FRL provision excerpt ("1 Short title ... 2 Commencement ...") into sections. */
export function splitAuFrlSections(text: string): Array<{ section: string; text: string }> {
  const boundary = /(?:^|\s)(\d+[A-Z]{0,2})\s+(?=[A-Z][a-z])/g;
  const starts: Array<{ index: number; section: string }> = [];
  let expected = 1;
  for (const m of text.matchAll(boundary)) {
    const section = m[1] ?? "";
    const num = Number.parseInt(section, 10);
    // Only accept monotonically increasing section numbers to avoid splitting on years/quantities.
    if (num !== expected && !(num === expected - 1 && /[A-Z]$/.test(section))) continue;
    const index = (m.index ?? 0) + (m[0].startsWith(" ") || m[0].startsWith("\n") ? 1 : 0);
    starts.push({ index, section });
    if (num === expected) expected++;
  }
  if (starts.length === 0) return [];
  return starts.map((s, i) => ({
    section: s.section,
    text: text.slice(s.index, starts[i + 1]?.index ?? text.length).trim(),
  }));
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

export function buildAuFrlVersionsUrl(titleId: string, asOf?: string): string {
  const id = escapeODataString(titleId);
  let filter = `titleId eq '${id}'`;
  if (asOf) {
    filter += ` and start le ${asOf}T00:00:00 and (end eq null or end gt ${asOf}T00:00:00)`;
  }
  const params = new URLSearchParams({ $filter: filter, $orderby: "start desc", $top: asOf ? "5" : "100" });
  return `${AU_FRL_API_BASE}/versions?${params.toString().replace(/\+/g, "%20")}`;
}

export function buildAuFrlTitlesSearchUrl(query: string, limit: number): string {
  const params = new URLSearchParams({
    $filter: `contains(name,'${escapeODataString(query)}')`,
    $top: String(Math.max(1, Math.min(limit, 50))),
  });
  return `${AU_FRL_API_BASE}/titles?${params.toString().replace(/\+/g, "%20")}`;
}

export function buildAuFrlEpubHtmlUrl(titleId: string, start: string): string {
  return `${AU_FRL_WWW_BASE}/${encodeURIComponent(titleId)}/${start}/${start}/text/original/epub/OEBPS/document_1/document_1.html`;
}

interface AuTextExcerpt {
  title_id: string;
  title: string;
  compilation_number: string;
  register_id: string;
  version_start: string;
  provisions: Array<{ label: string; text: string }>;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

interface AuTimeline {
  titleId: string;
  name: string;
  rows: AuFrlVersionRow[];
  snapshot: AcquisitionSnapshot;
  referenceDate: string;
  fixtureBacked: boolean;
}

export class AuFrlAdapter implements SourceAdapter {
  public readonly sourceId = AU_FRL_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalAdapterOptions;
  private readonly record: SourceRecord;
  private readonly wwwPacer: PolitePacer;

  constructor(options: RegionalAdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
    this.wwwPacer = new PolitePacer(
      options.crawlDelayMs ?? AU_FRL_WWW_CRAWL_DELAY_MS,
      options.sleepFn,
      options.now,
    );
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        `AU_FRL: zero-auth OData v1 API (no robots.txt on api.prod.legislation.gov.au) plus EPUB-HTML text on www.legislation.gov.au paced at Crawl-delay ${this.wwwPacer.crawlDelayMs} ms. ` +
        `Register content licensed CC BY 4.0 (${AU_FRL_CC_BY_LICENSE_URL}); attribution preserved.`,
    });
  }

  private loadFixtureTimeline(): AuTimeline {
    const fix = loadRegionalFixture(AU_FIXTURE_VERSIONS, this.options.repoRoot, this.options.regionalFixturesDir);
    const rows = parseAuFrlVersionsOData(fix.json);
    const first = rows[0];
    return {
      titleId: first?.titleId ?? "C2004A03712",
      name: first?.name ?? "Privacy Act 1988",
      rows,
      snapshot: fix.snapshot,
      referenceDate: fix.snapshot.retrieved_at.slice(0, 10),
      fixtureBacked: true,
    };
  }

  private buildWork(titleId: string, name: string, workspaceScope: WorkspaceScope, extra: Record<string, string> = {}): LegalWork {
    return {
      work_id: deterministicId("work", this.sourceId, titleId),
      jurisdiction_id: AU_JURISDICTION,
      issuing_body: AU_ISSUING_BODY,
      document_kind: titleId.startsWith("F") ? "regulation" : "statute",
      authority_level: titleId.startsWith("F") ? "secondary_legislation" : "primary_legislation",
      authority_evidence: `Federal Register of Legislation title ${titleId} via official OData v1 API (${AU_FRL_API_BASE}); CC BY 4.0.`,
      publisher_identifiers: { frl_title_id: titleId, ...extra },
      canonical_title: name,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `${AU_FRL_WWW_BASE}/${titleId}/latest/text`,
    };
  }

  private buildVersion(timeline: AuTimeline, row: AuFrlVersionRow): LegalVersion {
    const workId = deterministicId("work", this.sourceId, timeline.titleId);
    const status = deriveAuFrlVersionStatus(row, timeline.referenceDate);
    const lastRow = timeline.rows[timeline.rows.length - 1];
    const label = row.compilationNumber
      ? `Compilation ${row.compilationNumber}${row.registerId ? ` (${row.registerId})` : ""}, in force from ${row.start}`
      : `Scheduled version from ${row.start} (no registered compilation yet${row.hasUnincorporatedAmendments ? "; unincorporated amendments" : ""})`;
    const amendments = row.reasons
      .map((r) => `${r.affect}: ${r.provisions ?? ""} of ${r.amending_title_name ?? r.markdown}${r.amending_title_id ? ` [${r.amending_title_id}]` : ""}`.replace(/\s+/g, " ").trim())
      .join("; ");
    return {
      version_id: deterministicId("ver", workId, row.start),
      work_id: workId,
      version_label: label,
      publisher_version_id: row.registerId ?? `${row.titleId}@${row.start}`,
      enacted_date: null,
      published_date: isoDateOnly(row.registeredAt),
      effective_from: row.start,
      effective_to: row.end,
      decision_date: null,
      observed_at: timeline.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: row.hasUnincorporatedAmendments
        ? `FRL flags hasUnincorporatedAmendments=true: no compiled text is registered for this version yet. Amending acts: ${amendments || "n/a"}.`
        : amendments
          ? `Version created by: ${amendments}.`
          : null,
      status,
      status_source: `FRL OData v1 Versions (status=${row.status}, isCurrent=${row.isCurrent}, isLatest=${row.isLatest}, start=${row.start}, end=${row.end ?? "null"}) evaluated at observed date ${timeline.referenceDate}`,
      history_mode: "in_force_timeline",
      is_latest_in_history: lastRow ? lastRow.start === row.start : false,
      supported_history_range: this.supportedRange(timeline),
    };
  }

  private supportedRange(timeline: AuTimeline): LegalVersion["supported_history_range"] {
    const first = timeline.rows[0];
    const last = timeline.rows[timeline.rows.length - 1];
    return {
      from: first?.start ?? null,
      to: last ? (last.end ?? last.start) : null,
      complete: false,
      note: timeline.fixtureBacked
        ? `Verified fixture holds the ${timeline.rows.length} most recent FRL OData version rows ($top=3); earlier compilations exist on FRL but are outside the verified fixture (use live mode for older point-in-time dates).`
        : `Live FRL OData Versions listing (${timeline.rows.length} rows) retrieved ${timeline.referenceDate}.`,
    };
  }

  private buildRendition(versionId: string, officialUrl: string | null): LanguageRendition {
    return {
      rendition_id: deterministicId("ren", versionId, "en"),
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: officialUrl,
      content_type: "text/html",
    };
  }

  private buildFixtureTextBundle(timeline: AuTimeline, workspaceScope: WorkspaceScope) {
    const fix = loadRegionalFixture(AU_FIXTURE_TEXT, this.options.repoRoot, this.options.regionalFixturesDir);
    const excerpt = fix.json as AuTextExcerpt;
    const row = timeline.rows.find((r) => r.start === excerpt.version_start) ?? timeline.rows[0];
    if (!row) throw new Error("AU_FRL fixture timeline is empty");
    const work = this.buildWork(excerpt.title_id, excerpt.title, workspaceScope, {
      register_id: excerpt.register_id,
      compilation_number: excerpt.compilation_number,
    });
    const version = this.buildVersion(timeline, row);
    const rendition = this.buildRendition(version.version_id, fix.snapshot.source_url);
    const fragments: Fragment[] = [];
    for (const provision of excerpt.provisions) {
      const sections = splitAuFrlSections(provision.text);
      const pieces = sections.length > 0 ? sections.map((s) => ({ anchor: `s ${s.section}`, text: s.text })) : [{ anchor: provision.label, text: provision.text }];
      for (const piece of pieces) {
        fragments.push(
          buildFragment({
            renditionId: rendition.rendition_id,
            versionId: version.version_id,
            workId: work.work_id,
            anchor: piece.anchor,
            parentHeadings: [excerpt.title, `Compilation ${excerpt.compilation_number} (${excerpt.register_id})`],
            sequenceIndex: fragments.length,
            originalText: piece.text,
            extractionMethod: "frl_epub_html_text_excerpt",
            officialUrl: fix.snapshot.source_url,
            snapshotHash: fix.snapshot.sha256,
          }),
        );
      }
    }
    return { work, version, rendition, fragments, snapshot: fix.snapshot };
  }

  private async liveVersions(titleId: string, signal?: AbortSignal, asOf?: string): Promise<AuTimeline> {
    const url = buildAuFrlVersionsUrl(titleId, asOf);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "application/json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `FRL OData v1 Versions (CC BY 4.0). ${AU_FRL_ATTRIBUTION_NOTICE}`,
      licenseUrl: AU_FRL_TERMS_URL,
    });
    if (!res.ok) {
      throw new Error(`FRL OData Versions HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`);
    }
    const rows = parseAuFrlVersionsOData(JSON.parse(res.bodyText) as unknown);
    return {
      titleId,
      name: rows[0]?.name ?? titleId,
      rows,
      snapshot: res.snapshot,
      referenceDate: res.snapshot.retrieved_at.slice(0, 10),
      fixtureBacked: false,
    };
  }

  /** Fetch EPUB-HTML provision text from www.legislation.gov.au, honoring Crawl-delay pacing. */
  private async liveEpubText(titleId: string, start: string, signal?: AbortSignal) {
    const url = buildAuFrlEpubHtmlUrl(titleId, start);
    await this.wwwPacer.wait(hostOf(url), signal);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "text/html" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `FRL EPUB-HTML compilation text (CC BY 4.0). ${AU_FRL_ATTRIBUTION_NOTICE}`,
      licenseUrl: AU_FRL_TERMS_URL,
    });
    if (!res.ok) {
      throw new Error(`FRL EPUB-HTML HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`);
    }
    return { url, res, text: stripXmlTags(res.bodyText) };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    const filters = applyCommonFilters(query, {
      jurisdictionId: AU_JURISDICTION,
      languages: ["en"],
      documentKinds: ["statute", "regulation"],
    });
    const warnings = [...filters.warnings];
    const filtersApplied = [...filters.applied];
    const filtersUnsupported = [...filters.unsupported];
    if (filters.excluded) {
      return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported, fixtureBacked: this.mode === "fixture" });
    }
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);
    if (query.as_of && !isValidIsoDate(query.as_of)) {
      filtersUnsupported.push({ filter: "as_of", value: query.as_of, reason: "as_of must be YYYY-MM-DD." });
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const url = buildAuFrlTitlesSearchUrl(query.query, limit);
        const res = await fetchWithSnapshot(url, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: `FRL OData v1 Titles (CC BY 4.0). ${AU_FRL_ATTRIBUTION_NOTICE}`,
          licenseUrl: AU_FRL_TERMS_URL,
        });
        if (!res.ok) throw new Error(`FRL OData Titles HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`);
        const titles = parseAuFrlTitlesOData(JSON.parse(res.bodyText) as unknown);
        if (query.as_of && isValidIsoDate(query.as_of)) {
          filtersUnsupported.push({
            filter: "as_of",
            value: query.as_of,
            reason: "Live title search returns title-level metadata; resolve point-in-time versions with history()/fetch(as_of).",
          });
        }
        const items: AdapterSearchItem[] = titles.slice(0, limit).map((t, idx) => {
          const work = this.buildWork(t.id, t.name, workspaceScope, t.collection ? { collection: t.collection } : {});
          const verId = deterministicId("ver", work.work_id, "title-metadata", res.snapshot.retrieved_at.slice(0, 10));
          const version: LegalVersion = {
            version_id: verId,
            work_id: work.work_id,
            version_label: "Title-level metadata (resolve compilations via history())",
            publisher_version_id: t.id,
            enacted_date: t.makingDate,
            published_date: null,
            effective_from: null,
            effective_to: null,
            decision_date: null,
            observed_at: res.snapshot.retrieved_at,
            temporal_granularity: "unknown",
            temporal_uncertainty: "Title search does not select a compilation; point-in-time resolution requires the Versions entity.",
            status: t.status === "Repealed" ? "repealed" : t.isInForce ? "in_force" : "unknown",
            status_source: `FRL OData v1 Titles (status=${t.status ?? "null"}, isInForce=${String(t.isInForce)})`,
            history_mode: "in_force_timeline",
            is_latest_in_history: true,
            supported_history_range: { from: null, to: null, complete: false, note: "Title-level search result; call history() for the in-force timeline." },
          };
          const rendition = this.buildRendition(verId, work.official_url);
          const textLine = `${t.name} (${t.id}${t.collection ? `, ${t.collection}` : ""}${t.status ? `, ${t.status}` : ""})`;
          const fragment = buildFragment({
            renditionId: rendition.rendition_id,
            versionId: verId,
            workId: work.work_id,
            anchor: "title-metadata",
            parentHeadings: [t.name],
            sequenceIndex: idx,
            originalText: textLine,
            extractionMethod: "frl_odata_titles_metadata",
            officialUrl: work.official_url,
            snapshotHash: res.snapshot.sha256,
            textAuthority: "publisher_summary",
          });
          return {
            work,
            version,
            rendition,
            fragment,
            snapshot: res.snapshot,
            score: scoreTextMatch(query.query, t.name, t.id) || 0.5,
            snippet: makeSnippet(textLine),
            temporal_caveat: null,
          };
        });
        warnings.push(AU_FRL_ATTRIBUTION_NOTICE);
        return { source_id: this.sourceId, items, next_cursor: null, filters_applied: filtersApplied, filters_unsupported: filtersUnsupported, warnings, fixture_backed: false };
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`AU_FRL live OData title search failed: ${errorMessage(err)}`);
          return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
        }
        warnings.push(`AU_FRL live search failed; fell back to verified Privacy Act 1988 fixture (${errorMessage(err)}).`);
      }
    }

    const timeline = this.loadFixtureTimeline();
    const bundle = this.buildFixtureTextBundle(timeline, workspaceScope);
    let temporalCaveat: string | null = null;
    if (query.as_of && isValidIsoDate(query.as_of)) {
      const resolved = resolveAuFrlVersionAt(timeline.rows, query.as_of);
      if (!resolved) {
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: `Requested date precedes verified fixture coverage (from ${timeline.rows[0]?.start ?? "unknown"}).`,
        });
        temporalCaveat = `as_of=${query.as_of} is outside verified FRL fixture coverage; text shown is Compilation ${bundle.work.publisher_identifiers.compilation_number}.`;
      } else if (resolved.start !== bundle.version.effective_from) {
        filtersApplied.push(`as_of=${query.as_of}`);
        temporalCaveat = `as_of=${query.as_of} resolves to the version starting ${resolved.start} (${deriveAuFrlVersionStatus(resolved, timeline.referenceDate)}); no compiled text for that version is in the verified fixture, so the text shown is from ${bundle.version.version_label}.`;
      } else {
        filtersApplied.push(`as_of=${query.as_of}`);
      }
    }

    const items: AdapterSearchItem[] = [];
    for (const frag of bundle.fragments) {
      const score = scoreTextMatch(query.query, bundle.work.canonical_title, frag.anchor, frag.original_text, timeline.titleId);
      if (score <= 0) continue;
      items.push({
        work: bundle.work,
        version: bundle.version,
        rendition: bundle.rendition,
        fragment: frag,
        snapshot: bundle.snapshot,
        score,
        snippet: makeSnippet(frag.original_text),
        temporal_caveat: temporalCaveat,
      });
    }
    items.sort((a, b) => b.score - a.score);
    warnings.push(AU_FRL_ATTRIBUTION_NOTICE);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  public async fetch(request: AdapterFetchRequest, signal?: AbortSignal): Promise<AdapterFetchResult> {
    const warnings: string[] = [AU_FRL_ATTRIBUTION_NOTICE];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    if (request.language && request.language.toLowerCase() !== "en") {
      warnings.push(`AU_FRL serves English original text only; language=${request.language} is not available.`);
    }
    const titleId = (request.publisher_identifier ?? "C2004A03712").trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const validAsOf = request.as_of && isValidIsoDate(request.as_of) ? request.as_of : undefined;
        const timeline = await this.liveVersions(titleId, signal, validAsOf);
        const at = validAsOf ?? timeline.referenceDate;
        const row = resolveAuFrlVersionAt(timeline.rows, at);
        if (!row) {
          warnings.push(`FRL OData lists no version of ${titleId} in force at ${at}.`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        const work = this.buildWork(titleId, row.name, workspaceScope, row.registerId ? { register_id: row.registerId } : {});
        const version = this.buildVersion(timeline, row);
        const snapshots = [timeline.snapshot];
        let fragments: Fragment[] = [];
        let rendition = this.buildRendition(version.version_id, buildAuFrlEpubHtmlUrl(titleId, row.start));
        if (!row.registerId) {
          warnings.push(`Version from ${row.start} has no registered compilation (hasUnincorporatedAmendments=${row.hasUnincorporatedAmendments}); no compiled text can be retrieved.`);
        } else if (request.anchor) {
          const epub = await this.liveEpubText(titleId, row.start, signal);
          snapshots.push(epub.res.snapshot);
          rendition = this.buildRendition(version.version_id, epub.url);
          // Skip the table of contents: provision bodies start at the LAST "1 Short title" heading.
          const bodyStart = epub.text.lastIndexOf("1 Short title");
          const sections = splitAuFrlSections(bodyStart >= 0 ? epub.text.slice(bodyStart) : epub.text);
          const wanted = filterFragmentsByAnchor(
            sections.map((s, i) =>
              buildFragment({
                renditionId: rendition.rendition_id,
                versionId: version.version_id,
                workId: work.work_id,
                anchor: `s ${s.section}`,
                parentHeadings: [row.name, version.version_label ?? ""],
                sequenceIndex: i,
                originalText: s.text,
                extractionMethod: "frl_epub_html_text_heuristic_sections",
                officialUrl: epub.url,
                snapshotHash: epub.res.snapshot.sha256,
                uncertaintyReason: "Section boundaries derived heuristically from tag-stripped EPUB-HTML text.",
              }),
            ),
            request.anchor,
          );
          fragments = wanted;
          if (fragments.length === 0) warnings.push(`Anchor ${request.anchor} not located in FRL EPUB-HTML text.`);
        } else {
          warnings.push("Provide an anchor (e.g. \"s 1\") to retrieve provision text; the full EPUB-HTML compilation is large and paced by Crawl-delay 10 s.");
        }
        return { source_id: this.sourceId, found: true, work, version, renditions: [rendition], fragments, snapshots, warnings, fixture_backed: false };
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`AU_FRL live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(`AU_FRL live fetch failed; fell back to verified Privacy Act 1988 fixture (${errorMessage(err)}).`);
      }
    }

    const timeline = this.loadFixtureTimeline();
    const fixtureWorkId = deterministicId("work", this.sourceId, timeline.titleId);
    if (
      titleId !== timeline.titleId ||
      (request.work_id && request.work_id !== fixtureWorkId)
    ) {
      warnings.push(
        `Verified AU_FRL fixtures cover only ${timeline.titleId} (${timeline.name}); requested work requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }
    const bundle = this.buildFixtureTextBundle(timeline, workspaceScope);
    const versionsFix = timeline.snapshot;
    let version = bundle.version;
    let fragments = filterFragmentsByAnchor(bundle.fragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor ${request.anchor} is not in the verified ss. 1-2 excerpt.`);
    }
    if (request.as_of) {
      const row = resolveAuFrlVersionAt(timeline.rows, request.as_of);
      if (!row) {
        warnings.push(`as_of=${request.as_of} precedes verified fixture coverage (from ${timeline.rows[0]?.start}); unsupported_date_requested.`);
        return { ...notFoundFetchResult(this.sourceId, warnings, true), snapshots: [versionsFix] };
      }
      if (row.start !== bundle.version.effective_from) {
        version = this.buildVersion(timeline, row);
        fragments = [];
        warnings.push(`as_of=${request.as_of} resolves to version starting ${row.start} (${version.status}); no compiled text for it is in the verified fixture.`);
      }
    }
    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version,
      renditions: [version === bundle.version ? bundle.rendition : this.buildRendition(version.version_id, null)],
      fragments,
      snapshots: [bundle.snapshot, versionsFix],
      warnings,
      fixture_backed: true,
    };
  }

  /** Resolve the version in force at `date` (fixture timeline, or live OData in live/hybrid mode). */
  public async resolveAsOf(date: string, titleId: string = "C2004A03712", signal?: AbortSignal): Promise<LegalVersion | null> {
    const timeline = this.mode === "fixture" ? this.loadFixtureTimeline() : await this.liveVersions(titleId, signal, date);
    const row = resolveAuFrlVersionAt(timeline.rows, date);
    return row ? this.buildVersion(timeline, row) : null;
  }

  public async history(request: AdapterHistoryRequest, signal?: AbortSignal): Promise<AdapterHistoryResult> {
    const caveats: string[] = [AU_FRL_ATTRIBUTION_NOTICE];
    const titleId = request.publisher_identifier ?? "C2004A03712";
    let timeline: AuTimeline | null = null;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        timeline = await this.liveVersions(titleId, signal);
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          caveats.push(`AU_FRL live OData Versions fetch failed: ${errorMessage(err)}`);
          return {
            source_id: this.sourceId,
            work_id: request.work_id,
            history_mode: "in_force_timeline",
            supported_range: { from: null, to: null, complete: false, note: "Live FRL history unavailable." },
            unsupported_date_requested: Boolean(request.requested_date),
            versions: [],
            caveats,
            fixture_backed: false,
          };
        }
        caveats.push(`AU_FRL live history failed; fell back to verified fixture (${errorMessage(err)}).`);
      }
    }
    if (!timeline) timeline = this.loadFixtureTimeline();

    const versions = timeline.rows.map((row) => this.buildVersion(timeline, row));
    const supportedRange = this.supportedRange(timeline);
    let unsupportedDateRequested = false;
    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a YYYY-MM-DD date.`);
      } else {
        const row = resolveAuFrlVersionAt(timeline.rows, request.requested_date);
        if (!row) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${request.requested_date} precedes ${timeline.fixtureBacked ? "verified fixture" : "listed FRL"} coverage (earliest version start ${supportedRange.from}); no version can be honestly resolved.`,
          );
        } else {
          const v = this.buildVersion(timeline, row);
          caveats.push(`Point-in-time ${request.requested_date} resolves to ${v.version_label} [${v.status}] (effective ${row.start} to ${row.end ?? "open"}).`);
        }
      }
    }
    return {
      source_id: this.sourceId,
      work_id: deterministicId("work", this.sourceId, timeline.titleId),
      history_mode: "in_force_timeline",
      supported_range: supportedRange,
      unsupported_date_requested: unsupportedDateRequested,
      versions,
      caveats,
      fixture_backed: timeline.fixtureBacked,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const base = {
      source_id: this.sourceId,
      lifecycle_status: this.record.lifecycle_status,
      operational_ingestion_gate: this.record.operational_ingestion_gate,
      checked_at: checkedAt,
    };
    if (this.mode === "fixture") {
      this.loadFixtureTimeline();
      return { ...base, status: "fixture_only", latency_ms: 0, detail: "Deterministic fixture mode over 2 SHA-256-verified FRL fixtures (Privacy Act 1988 OData versions + ss. 1-2)." };
    }
    try {
      const res = await fetchWithSnapshot(`${AU_FRL_API_BASE}/`, {
        sourceId: this.sourceId,
        headers: { Accept: "application/json" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: AU_FRL_TERMS_URL,
      });
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `FRL OData service document returned HTTP ${res.status}.`,
      };
    } catch (err) {
      return { ...base, status: "degraded", latency_ms: null, detail: `AU_FRL live probe error: ${errorMessage(err)}` };
    }
  }
}
