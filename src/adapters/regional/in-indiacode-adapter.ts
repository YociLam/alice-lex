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
  WorkspaceScope,
} from "../../contracts/index.js";
import {
  buildDefaultComplianceGate,
  deterministicId,
  isValidIsoDate,
  makeSnippet,
  parseHumanDateToIso,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "../global/http-client.js";
import {
  type AdapterMode,
  type RegionalAdapterOptions,
  applyCommonFilters,
  buildFragment,
  emptySearchResult,
  errorMessage,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  isCallerAbort,
  isoDateOnly,
  loadRegionalFixture,
  loadSourceRecord,
  notFoundFetchResult,
  resolveMode,
} from "./regional-fixtures.js";

export const IN_INDIACODE_SOURCE_ID = "IN_INDIACODE";
export const IN_INDIACODE_API_BASE = "https://indiacode.gov.in/server/api";
export const IN_INDIACODE_CENTRAL_COMMUNITY_UUID = "f467b316-98f0-4c08-a722-a2627e45bc19";
export const IN_INDIACODE_LICENSE_CAVEAT =
  "Unverified site licence: no machine-readable licence or terms page was located on indiacode.gov.in during T100 probes; confirm Government of India website copyright/reuse terms before production bulk ingestion.";
export const IN_INDIACODE_CURRENT_ONLY_WARNING =
  "IN_INDIACODE operates strictly in current_only mode (latest consolidation only; no point-in-time historical archive); unsupported_date_requested=true for historical as_of queries.";
export const IN_INDIACODE_EDITORIAL_SUMMARY_WARNING =
  "India Code dc.description.abstract and dc.legislation.history fields are editorial summaries and are NEVER treated as authoritative statutory text; authoritative text is extracted only from TEXT bitstreams.";

const IN_FIXTURE_ITEM = "in_indiacode_it_act_2000_dspace_item.json";
const IN_FIXTURE_S1 = "in_indiacode_it_act_2000_s1_excerpt.json";
const IN_JURISDICTION = "in-national";
const IN_ISSUING_BODY = "Parliament of India (published by Ministry of Law and Justice, India Code)";

// ---------------------------------------------------------------------------
// DSpace 9.1 metadata & bitstream parsing
// ---------------------------------------------------------------------------

interface DSpaceMetadataValue {
  value?: unknown;
}

interface RawDSpaceItem {
  id?: string;
  uuid?: string;
  name?: string;
  handle?: string;
  lastModified?: string;
  metadata?: Record<string, DSpaceMetadataValue[] | undefined>;
}

export interface ParsedIndiaCodeItem {
  uuid: string;
  handle: string | null;
  title: string;
  actId: string | null;
  actNumber: string | null;
  actYear: string | null;
  enactDate: string | null;
  enforcementDate: string | null;
  lastModified: string | null;
  ministryName: string | null;
  stateName: string | null;
  repealed: boolean;
  preambleText: string | null;
  /** Editorial summary from dc.description.abstract — strictly non-authoritative! */
  editorialAbstract: string | null;
}

function firstMeta(
  metadata: Record<string, DSpaceMetadataValue[] | undefined> | undefined,
  key: string,
): string | null {
  const arr = metadata?.[key];
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const val = arr[0]?.value;
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

/** Parse DD-MM-YYYY (e.g. "17-10-2000") or ISO YYYY-MM-DD into YYYY-MM-DD. */
export function parseIndiaCodeDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = isoDateOnly(raw);
  if (iso) return iso;
  const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(raw.trim());
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return parseHumanDateToIso(raw);
}

/** Parse consolidation header like "[As on the 27th June, 2025]" into "2025-06-27". */
export function parseIndiaCodeConsolidationDate(note: string | null | undefined): string | null {
  if (!note) return null;
  const cleaned = note.replace(/(\d+)(?:st|nd|rd|th)\b/gi, "$1").replace(/,/g, "");
  return parseHumanDateToIso(cleaned);
}

export function isCentralIndiaCodeItem(item: ParsedIndiaCodeItem): boolean {
  if (item.stateName) {
    return item.stateName.toUpperCase() === "CENTRAL";
  }
  if (item.actId) {
    return item.actId.toUpperCase().startsWith("AC_CEN_");
  }
  return true;
}

export function parseIndiaCodeItem(json: unknown): ParsedIndiaCodeItem {
  const raw = json as RawDSpaceItem | null;
  if (!raw || typeof raw !== "object") {
    throw new Error("India Code DSpace item payload is not an object");
  }
  const uuid = raw.uuid ?? raw.id;
  if (!uuid) {
    throw new Error("India Code DSpace item has no uuid/id");
  }
  const meta = raw.metadata;
  const title = firstMeta(meta, "dc.title") ?? raw.name ?? uuid;
  const preambleRaw = firstMeta(meta, "dc.identifier.preamble_description");
  return {
    uuid,
    handle: raw.handle ?? null,
    title,
    actId: firstMeta(meta, "dc.identifier.act_id"),
    actNumber: firstMeta(meta, "dc.identifier.act_number"),
    actYear: firstMeta(meta, "dc.date.act_year"),
    enactDate: parseIndiaCodeDate(firstMeta(meta, "dc.date.enact_date")),
    enforcementDate: parseIndiaCodeDate(firstMeta(meta, "dc.date.enforcement_date")),
    lastModified: isoDateOnly(raw.lastModified ?? firstMeta(meta, "dc.date.last_modified")),
    ministryName: firstMeta(meta, "dc.identifier.ministry_name"),
    stateName: firstMeta(meta, "dc.identifier.state_name"),
    repealed: firstMeta(meta, "dc.identifier.repealed")?.toLowerCase() === "true",
    preambleText: preambleRaw ? stripXmlTags(preambleRaw) : null,
    editorialAbstract: firstMeta(meta, "dc.description.abstract"),
  };
}

export function parseIndiaCodeSearchResponse(json: unknown): ParsedIndiaCodeItem[] {
  const root = json as {
    _embedded?: {
      searchResult?: {
        _embedded?: {
          objects?: Array<{ _embedded?: { indexableObject?: unknown } }>;
        };
      };
      items?: unknown[];
    };
  } | null;

  const rawItems: unknown[] = [];
  const objects = root?._embedded?.searchResult?._embedded?.objects;
  if (Array.isArray(objects)) {
    for (const obj of objects) {
      if (obj?._embedded?.indexableObject) {
        rawItems.push(obj._embedded.indexableObject);
      }
    }
  } else if (Array.isArray(root?._embedded?.items)) {
    rawItems.push(...root._embedded.items);
  }

  const parsed: ParsedIndiaCodeItem[] = [];
  for (const raw of rawItems) {
    try {
      const item = parseIndiaCodeItem(raw);
      if (isCentralIndiaCodeItem(item)) {
        parsed.push(item);
      }
    } catch {
      // Skip malformed search hits rather than crashing the whole search.
    }
  }
  return parsed;
}

export function selectIndiaCodeTextBitstream(
  bundlesJson: unknown,
): { uuid: string; name: string } | null {
  const root = bundlesJson as {
    _embedded?: {
      bundles?: Array<{
        name?: string;
        _embedded?: {
          bitstreams?: Array<{
            id?: string;
            uuid?: string;
            name?: string;
            mimeType?: string;
          }>;
        };
      }>;
    };
  } | null;

  const bundles = root?._embedded?.bundles;
  if (!Array.isArray(bundles)) return null;

  const textBundle = bundles.find((b) => (b.name ?? "").toUpperCase() === "TEXT");
  const bitstreams = textBundle?._embedded?.bitstreams;
  if (!Array.isArray(bitstreams) || bitstreams.length === 0) return null;

  // Prefer English extracted plain text bitstream (avoid Hindi-named files when English is present).
  const preferred =
    bitstreams.find(
      (b) =>
        (b.uuid || b.id) &&
        !/hindi|_hi\b/i.test(b.name ?? "") &&
        (/\.txt$/i.test(b.name ?? "") || (b.mimeType ?? "").includes("text/plain")),
    ) ?? bitstreams.find((b) => Boolean(b.uuid || b.id));

  if (!preferred) return null;
  const uuid = preferred.uuid ?? preferred.id;
  if (!uuid) return null;
  return { uuid, name: preferred.name ?? `${uuid}.txt` };
}

export function buildIndiaCodeSearchUrl(
  query: string,
  limit: number,
  centralScopeUuid: string = IN_INDIACODE_CENTRAL_COMMUNITY_UUID,
): string {
  const params = new URLSearchParams({
    scope: centralScopeUuid,
    query,
    dsoType: "ITEM",
    size: String(Math.max(1, Math.min(limit, 50))),
  });
  return `${IN_INDIACODE_API_BASE}/discover/search/objects?${params.toString()}`;
}

export function buildIndiaCodeItemUrl(itemUuid: string): string {
  return `${IN_INDIACODE_API_BASE}/core/items/${encodeURIComponent(itemUuid)}`;
}

export function buildIndiaCodeBundlesUrl(itemUuid: string): string {
  return `${IN_INDIACODE_API_BASE}/core/items/${encodeURIComponent(itemUuid)}/bundles?embed=bitstreams`;
}

export function buildIndiaCodeBitstreamUrl(bitstreamUuid: string): string {
  return `${IN_INDIACODE_API_BASE}/core/bitstreams/${encodeURIComponent(bitstreamUuid)}/content`;
}

/** Extract "[As on the ...]" consolidation banner from plain text bitstream if present. */
export function extractConsolidationNoteFromText(text: string): string | null {
  const m = /\[As on [^\]]+\]/i.exec(text.slice(0, 4000));
  return m?.[0] ?? null;
}

/** Split plain-text Indian Central Act bitstream into section excerpts (best-effort for live text). */
export function extractIndiaCodeSectionsFromText(
  text: string,
  maxSections: number = 25,
): Array<{ anchor: string; text: string }> {
  const sectionRe = /(?:^|\n)\s*(\d+[A-Z]?)\.\s+([A-Z][^.\n]{2,120}\.[–—-])/g;
  const matches: Array<{ index: number; num: string }> = [];
  for (const m of text.matchAll(sectionRe)) {
    const num = m[1];
    if (!num) continue;
    const idx = (m.index ?? 0) + (m[0].startsWith("\n") ? 1 : 0);
    matches.push({ index: idx, num });
    if (matches.length >= maxSections) break;
  }
  if (matches.length === 0) return [];
  return matches.map((entry, idx) => {
    const end = matches[idx + 1]?.index ?? Math.min(text.length, entry.index + 4000);
    return {
      anchor: `s ${entry.num}`,
      text: text.slice(entry.index, end).trim(),
    };
  });
}

interface IndiaCodeTextExcerptFixture {
  act_title: string;
  act_number: string;
  consolidation_note: string;
  bitstream_uuid: string;
  provisions: Array<{ label: string; text: string }>;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class InIndiaCodeAdapter implements SourceAdapter {
  public readonly sourceId = IN_INDIACODE_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: RegionalAdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        `IN_INDIACODE: zero-auth DSpace 9.1 REST API (${IN_INDIACODE_API_BASE}) strictly scoped to CENTRAL community ` +
        `(${IN_INDIACODE_CENTRAL_COMMUNITY_UUID}); history_mode=current_only; editorial abstracts separated from statutory TEXT bitstreams. ${IN_INDIACODE_LICENSE_CAVEAT}`,
    });
  }

  private buildWork(item: ParsedIndiaCodeItem, workspaceScope: WorkspaceScope): LegalWork {
    const canonicalIdentifier = item.actId ?? item.uuid;
    const ids: Record<string, string> = {
      dspace_uuid: item.uuid,
      community: item.stateName ?? "CENTRAL",
    };
    if (item.actId) ids.act_id = item.actId;
    if (item.actNumber) ids.act_number = item.actNumber;
    if (item.actYear) ids.act_year = item.actYear;
    if (item.handle) ids.dspace_handle = item.handle;

    return {
      work_id: deterministicId("work", this.sourceId, canonicalIdentifier),
      jurisdiction_id: IN_JURISDICTION,
      issuing_body: item.ministryName
        ? `${IN_ISSUING_BODY}; Nodal Ministry: ${item.ministryName}`
        : IN_ISSUING_BODY,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        `India Code DSpace 9.1 CENTRAL community item ${item.uuid}` +
        (item.actId ? ` (dc.identifier.act_id=${item.actId})` : "") +
        ".",
      publisher_identifiers: ids,
      canonical_title: item.title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: item.handle
        ? `https://indiacode.gov.in/handle/${item.handle}`
        : `https://indiacode.gov.in/items/${item.uuid}`,
    };
  }

  private buildVersion(
    workId: string,
    item: ParsedIndiaCodeItem,
    consolidationNote: string | null,
    observedAt: string,
  ): LegalVersion {
    const consolidationIso = parseIndiaCodeConsolidationDate(consolidationNote);
    const labelParts = [
      consolidationNote ? `Latest consolidation ${consolidationNote}` : "Latest consolidation",
      item.actNumber && item.actYear ? `(Act ${item.actNumber} of ${item.actYear})` : null,
    ].filter(Boolean);

    return {
      version_id: deterministicId(
        "ver",
        workId,
        consolidationIso ?? item.lastModified ?? "current",
      ),
      work_id: workId,
      version_label: labelParts.join(" "),
      publisher_version_id: item.actId ?? item.uuid,
      enacted_date: item.enactDate,
      published_date: item.enactDate,
      effective_from: item.enforcementDate ?? item.enactDate,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: consolidationIso || item.enforcementDate ? "day" : "unknown",
      temporal_uncertainty:
        "India Code provides only the latest consolidation (history_mode=current_only); historical point-in-time versions are not available.",
      status: item.repealed ? "repealed" : "in_force",
      status_source: `India Code DSpace metadata (dc.identifier.repealed=${String(item.repealed)}${consolidationNote ? `, bitstream ${consolidationNote}` : ""})`,
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: consolidationIso,
        to: consolidationIso,
        complete: false,
        note: consolidationNote
          ? `India Code serves only the latest consolidation (${consolidationNote}); no point-in-time historical archive is available.`
          : "India Code serves only the latest consolidation (current_only); no point-in-time historical archive is available.",
      },
    };
  }

  private buildFixtureBundle(workspaceScope: WorkspaceScope) {
    const itemFix = loadRegionalFixture(
      IN_FIXTURE_ITEM,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const s1Fix = loadRegionalFixture(
      IN_FIXTURE_S1,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const item = parseIndiaCodeItem(itemFix.json);
    const excerpt = s1Fix.json as IndiaCodeTextExcerptFixture;
    const work = this.buildWork(item, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      item,
      excerpt.consolidation_note,
      s1Fix.snapshot.retrieved_at,
    );

    const authoritativeRendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "en", "authoritative"),
      version_id: version.version_id,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: excerpt.bitstream_uuid,
      official_url: s1Fix.snapshot.source_url,
      content_type: "text/plain;charset=UTF-8",
    };

    const statutoryFragments: Fragment[] = excerpt.provisions.map((prov, idx) =>
      buildFragment({
        renditionId: authoritativeRendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: prov.label,
        parentHeadings: [item.title, excerpt.consolidation_note],
        sequenceIndex: idx,
        originalText: prov.text,
        extractionMethod: "indiacode_dspace_text_bitstream_excerpt",
        officialUrl: s1Fix.snapshot.source_url,
        snapshotHash: s1Fix.snapshot.sha256,
        textAuthority: "authoritative_text",
        uncertaintyReason:
          "Server-side PDF text extraction retains inline footnote markers (e.g. 'date1', '2[(4)') verbatim.",
      }),
    );

    let editorialRendition: LanguageRendition | null = null;
    let editorialFragment: Fragment | null = null;
    if (item.editorialAbstract) {
      editorialRendition = {
        rendition_id: deterministicId("ren", version.version_id, "en", "editorial-summary"),
        version_id: version.version_id,
        language: "en",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: item.uuid,
        official_url: itemFix.snapshot.source_url,
        content_type: "application/json;charset=UTF-8",
      };
      editorialFragment = buildFragment({
        renditionId: editorialRendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: "editorial-abstract",
        parentHeadings: [item.title, "Editorial Summary (dc.description.abstract — NOT authoritative)"],
        sequenceIndex: statutoryFragments.length,
        originalText: item.editorialAbstract,
        extractionMethod: "indiacode_dspace_editorial_abstract",
        officialUrl: itemFix.snapshot.source_url,
        snapshotHash: itemFix.snapshot.sha256,
        textAuthority: "publisher_summary",
      });
    }

    return {
      item,
      excerpt,
      work,
      version,
      authoritativeRendition,
      statutoryFragments,
      editorialRendition,
      editorialFragment,
      itemSnapshot: itemFix.snapshot,
      textSnapshot: s1Fix.snapshot,
    };
  }

  private async liveFetchItemAndText(
    itemUuid: string,
    workspaceScope: WorkspaceScope,
    signal?: AbortSignal,
  ) {
    const itemUrl = buildIndiaCodeItemUrl(itemUuid);
    const itemRes = await fetchWithSnapshot(itemUrl, {
      sourceId: this.sourceId,
      headers: { Accept: "application/json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `India Code DSpace 9.1 item metadata. ${IN_INDIACODE_LICENSE_CAVEAT}`,
      licenseUrl: null,
    });
    if (!itemRes.ok) {
      throw new Error(
        `India Code item HTTP ${itemRes.status}${itemRes.blockReason ? ` (${itemRes.blockReason})` : ""}`,
      );
    }
    const item = parseIndiaCodeItem(JSON.parse(itemRes.bodyText) as unknown);
    if (!isCentralIndiaCodeItem(item)) {
      throw new Error(
        `India Code item ${itemUuid} belongs to state "${item.stateName ?? "unknown"}", not CENTRAL community.`,
      );
    }

    const snapshots: AcquisitionSnapshot[] = [itemRes.snapshot];
    let textResSnapshot: AcquisitionSnapshot | null = null;
    let bitstreamUuid: string | null = null;
    let plainText: string | null = null;
    let consolidationNote: string | null = null;

    const bundlesUrl = buildIndiaCodeBundlesUrl(item.uuid);
    const bundlesRes = await fetchWithSnapshot(bundlesUrl, {
      sourceId: this.sourceId,
      headers: { Accept: "application/json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `India Code DSpace 9.1 bundles listing. ${IN_INDIACODE_LICENSE_CAVEAT}`,
      licenseUrl: null,
    });
    if (bundlesRes.ok) {
      snapshots.push(bundlesRes.snapshot);
      const selected = selectIndiaCodeTextBitstream(JSON.parse(bundlesRes.bodyText) as unknown);
      if (selected) {
        bitstreamUuid = selected.uuid;
        const bsUrl = buildIndiaCodeBitstreamUrl(selected.uuid);
        const bsRes = await fetchWithSnapshot(bsUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "text/plain" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: `India Code DSpace 9.1 TEXT bitstream. ${IN_INDIACODE_LICENSE_CAVEAT}`,
          licenseUrl: null,
        });
        if (bsRes.ok) {
          snapshots.push(bsRes.snapshot);
          textResSnapshot = bsRes.snapshot;
          plainText = bsRes.bodyText;
          consolidationNote = extractConsolidationNoteFromText(bsRes.bodyText);
        }
      }
    }

    const work = this.buildWork(item, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      item,
      consolidationNote,
      (textResSnapshot ?? itemRes.snapshot).retrieved_at,
    );

    const renditions: LanguageRendition[] = [];
    const fragments: Fragment[] = [];

    if (plainText && textResSnapshot) {
      const authRendition: LanguageRendition = {
        rendition_id: deterministicId("ren", version.version_id, "en", "authoritative"),
        version_id: version.version_id,
        language: "en",
        rendition_kind: "original_authoritative",
        source_rendition_id: bitstreamUuid,
        official_url: textResSnapshot.source_url,
        content_type: "text/plain;charset=UTF-8",
      };
      renditions.push(authRendition);
      const sections = extractIndiaCodeSectionsFromText(plainText);
      const pieces =
        sections.length > 0
          ? sections
          : [{ anchor: "full-text", text: plainText.slice(0, 8000).trim() }];
      for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i]!;
        fragments.push(
          buildFragment({
            renditionId: authRendition.rendition_id,
            versionId: version.version_id,
            workId: work.work_id,
            anchor: piece.anchor,
            parentHeadings: [item.title, ...(consolidationNote ? [consolidationNote] : [])],
            sequenceIndex: i,
            originalText: piece.text,
            extractionMethod: "indiacode_dspace_text_bitstream",
            officialUrl: textResSnapshot.source_url,
            snapshotHash: textResSnapshot.sha256,
            textAuthority: "authoritative_text",
          }),
        );
      }
    }

    if (item.editorialAbstract) {
      const edRendition: LanguageRendition = {
        rendition_id: deterministicId("ren", version.version_id, "en", "editorial-summary"),
        version_id: version.version_id,
        language: "en",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: item.uuid,
        official_url: itemRes.snapshot.source_url,
        content_type: "application/json;charset=UTF-8",
      };
      renditions.push(edRendition);
      fragments.push(
        buildFragment({
          renditionId: edRendition.rendition_id,
          versionId: version.version_id,
          workId: work.work_id,
          anchor: "editorial-abstract",
          parentHeadings: [item.title, "Editorial Summary (dc.description.abstract — NOT authoritative)"],
          sequenceIndex: fragments.length,
          originalText: item.editorialAbstract,
          extractionMethod: "indiacode_dspace_editorial_abstract",
          officialUrl: itemRes.snapshot.source_url,
          snapshotHash: itemRes.snapshot.sha256,
          textAuthority: "publisher_summary",
        }),
      );
    }

    return { item, work, version, renditions, fragments, snapshots };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    const filters = applyCommonFilters(query, {
      jurisdictionId: IN_JURISDICTION,
      languages: ["en", "hi"],
      documentKinds: ["statute"],
    });
    const warnings: string[] = [...filters.warnings, IN_INDIACODE_LICENSE_CAVEAT];
    const filtersApplied = [...filters.applied, `community=CENTRAL(${IN_INDIACODE_CENTRAL_COMMUNITY_UUID})`];
    const filtersUnsupported = [...filters.unsupported];

    if (filters.excluded) {
      return emptySearchResult(this.sourceId, {
        warnings,
        filtersApplied,
        filtersUnsupported,
        fixtureBacked: this.mode === "fixture",
      });
    }

    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    let historicalAsOfRejected = false;
    if (query.as_of) {
      historicalAsOfRejected = true;
      filtersUnsupported.push({
        filter: "as_of",
        value: query.as_of,
        reason: `${IN_INDIACODE_CURRENT_ONLY_WARNING} Requested as_of=${query.as_of}.`,
      });
      warnings.push(`${IN_INDIACODE_CURRENT_ONLY_WARNING} Requested as_of=${query.as_of}.`);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const searchUrl = buildIndiaCodeSearchUrl(query.query, limit);
        const res = await fetchWithSnapshot(searchUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: `India Code DSpace 9.1 CENTRAL-scoped discovery search. ${IN_INDIACODE_LICENSE_CAVEAT}`,
          licenseUrl: null,
        });
        if (!res.ok) {
          throw new Error(
            `India Code discovery search HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
          );
        }
        const centralItems = parseIndiaCodeSearchResponse(JSON.parse(res.bodyText) as unknown);
        const items: AdapterSearchItem[] = centralItems.slice(0, limit).map((item, idx) => {
          const work = this.buildWork(item, workspaceScope);
          const version = this.buildVersion(work.work_id, item, null, res.snapshot.retrieved_at);
          // Discovery search returns item metadata only (not the TEXT bitstream);
          // NEVER label metadata/abstract as authoritative statutory text!
          const rendition: LanguageRendition = {
            rendition_id: deterministicId("ren", version.version_id, "en", "metadata-summary"),
            version_id: version.version_id,
            language: "en",
            rendition_kind: "summary_not_authoritative",
            source_rendition_id: item.uuid,
            official_url: work.official_url,
            content_type: "application/json;charset=UTF-8",
          };
          const summaryText =
            item.preambleText ??
            `${item.title} (${item.actNumber && item.actYear ? `Act ${item.actNumber} of ${item.actYear}` : item.actId ?? item.uuid})`;
          const fragment = buildFragment({
            renditionId: rendition.rendition_id,
            versionId: version.version_id,
            workId: work.work_id,
            anchor: "item-metadata",
            parentHeadings: [item.title],
            sequenceIndex: idx,
            originalText: summaryText,
            extractionMethod: "indiacode_dspace_discovery_metadata",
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
            score: scoreTextMatch(query.query, item.title, item.actId ?? "", summaryText) || 0.5,
            snippet: makeSnippet(summaryText),
            temporal_caveat: historicalAsOfRejected ? IN_INDIACODE_CURRENT_ONLY_WARNING : null,
          };
        });
        warnings.push(IN_INDIACODE_EDITORIAL_SUMMARY_WARNING);
        return {
          source_id: this.sourceId,
          items,
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`IN_INDIACODE live search failed: ${errorMessage(err)}`);
          return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
        }
        warnings.push(
          `IN_INDIACODE live search failed; fell back to verified IT Act 2000 fixture (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const items: AdapterSearchItem[] = [];
    // Search strictly over authoritative statutory fragments — NEVER over dc.description.abstract!
    for (const frag of bundle.statutoryFragments) {
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        bundle.item.actId ?? "",
        bundle.excerpt.act_number,
        frag.anchor,
        frag.original_text,
      );
      if (score <= 0) continue;
      items.push({
        work: bundle.work,
        version: bundle.version,
        rendition: bundle.authoritativeRendition,
        fragment: frag,
        snapshot: bundle.textSnapshot,
        score,
        snippet: makeSnippet(frag.original_text),
        temporal_caveat: historicalAsOfRejected ? IN_INDIACODE_CURRENT_ONLY_WARNING : null,
      });
    }
    items.sort((a, b) => b.score - a.score);
    warnings.push(IN_INDIACODE_EDITORIAL_SUMMARY_WARNING);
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
    const warnings: string[] = [IN_INDIACODE_LICENSE_CAVEAT, IN_INDIACODE_EDITORIAL_SUMMARY_WARNING];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.as_of) {
      warnings.push(`${IN_INDIACODE_CURRENT_ONLY_WARNING} Requested as_of=${request.as_of}.`);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const identifier = request.publisher_identifier?.trim();
        let itemUuid =
          identifier && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identifier)
            ? identifier
            : null;

        if (!itemUuid) {
          const searchQ = identifier || "The Information Technology Act, 2000";
          const searchRes = await fetchWithSnapshot(buildIndiaCodeSearchUrl(searchQ, 5), {
            sourceId: this.sourceId,
            headers: { Accept: "application/json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: `India Code CENTRAL discovery lookup. ${IN_INDIACODE_LICENSE_CAVEAT}`,
            licenseUrl: null,
          });
          if (!searchRes.ok) {
            throw new Error(`India Code search HTTP ${searchRes.status}`);
          }
          const found = parseIndiaCodeSearchResponse(JSON.parse(searchRes.bodyText) as unknown);
          const matched =
            found.find((it) => it.actId === identifier || it.uuid === identifier) ?? found[0];
          if (!matched) {
            warnings.push(`No CENTRAL India Code act matched identifier "${searchQ}".`);
            return notFoundFetchResult(this.sourceId, warnings);
          }
          itemUuid = matched.uuid;
        }

        const live = await this.liveFetchItemAndText(itemUuid, workspaceScope, signal);
        const fragments = filterFragmentsByAnchor(live.fragments, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" not located in India Code TEXT bitstream.`);
        }
        return {
          source_id: this.sourceId,
          found: true,
          work: live.work,
          version: live.version,
          renditions: live.renditions,
          fragments,
          snapshots: live.snapshots,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`IN_INDIACODE live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `IN_INDIACODE live fetch failed; fell back to verified IT Act 2000 fixture (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const id = request.publisher_identifier?.trim();
    const knownIds = new Set(
      [
        bundle.item.actId,
        bundle.item.uuid,
        bundle.item.handle,
        "200021",
        "21 of 2000",
      ].filter((v): v is string => Boolean(v)),
    );
    if (
      (id && !knownIds.has(id)) ||
      (request.work_id && request.work_id !== bundle.work.work_id)
    ) {
      warnings.push(
        `Verified IN_INDIACODE fixtures cover only ${bundle.item.title} (${bundle.item.actId}); requested identifier requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const allRenditions: LanguageRendition[] = [bundle.authoritativeRendition];
    const allFragments: Fragment[] = [...bundle.statutoryFragments];
    if (bundle.editorialRendition && bundle.editorialFragment) {
      allRenditions.push(bundle.editorialRendition);
      allFragments.push(bundle.editorialFragment);
    }

    const filteredFragments = filterFragmentsByAnchor(allFragments, request.anchor);
    if (request.anchor && filteredFragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not present in the verified IT Act 2000 s. 1 fixture.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: allRenditions,
      fragments: filteredFragments,
      snapshots: [bundle.textSnapshot, bundle.itemSnapshot],
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const bundle = this.buildFixtureBundle("public");
    const consolidationDate = parseIndiaCodeConsolidationDate(bundle.excerpt.consolidation_note);
    const caveats: string[] = [
      IN_INDIACODE_CURRENT_ONLY_WARNING,
      IN_INDIACODE_LICENSE_CAVEAT,
    ];

    let unsupportedDateRequested = false;
    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD ISO date.`);
      } else if (!consolidationDate || request.requested_date !== consolidationDate) {
        unsupportedDateRequested = true;
        caveats.push(
          `Requested date ${request.requested_date} cannot be resolved: IN_INDIACODE is strictly current_only (latest consolidation observed ${consolidationDate ?? "unknown"}; no historical point-in-time versions exist).`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: request.work_id || bundle.work.work_id,
      history_mode: "current_only",
      supported_range: bundle.version.supported_history_range,
      unsupported_date_requested: unsupportedDateRequested,
      versions: [bundle.version],
      caveats,
      fixture_backed: true,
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
      this.buildFixtureBundle("public");
      return {
        ...base,
        status: "fixture_only",
        latency_ms: 0,
        detail:
          "Deterministic fixture mode over 2 SHA-256-verified India Code fixtures (IT Act 2000 DSpace item + s. 1 TEXT bitstream).",
      };
    }
    try {
      const res = await fetchWithSnapshot(IN_INDIACODE_API_BASE, {
        sourceId: this.sourceId,
        headers: { Accept: "application/json" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: null,
      });
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `India Code DSpace 9.1 HAL root returned HTTP ${res.status}.`,
      };
    } catch (err) {
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `IN_INDIACODE live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
