import {
  type AcquisitionSnapshot,
  type AdapterFetchRequest,
  type AdapterFetchResult,
  type AdapterHealthCheckResult,
  type AdapterHistoryRequest,
  type AdapterHistoryResult,
  type AdapterSearchItem,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type ComplianceGateStatus,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  type SourceRecord,
  type VersionStatus,
  type WorkspaceScope,
  SourceRecordSchema,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type RegionalWave2AdapterOptions,
  ComplianceGuardError,
  applyCommonFilters,
  buildDefaultComplianceGate,
  buildFragment,
  deterministicId,
  emptySearchResult,
  errorMessage,
  extractHttpUrls,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  isCallerAbort,
  isValidIsoDate,
  isoDateOnly,
  loadRegionalWave2Fixture,
  makeSnippet,
  notFoundFetchResult,
  resolveMode,
  resolveWorkspaceScope,
  scoreTextMatch,
  throwIfAborted,
} from "./regional-wave2-fixtures.js";

export const IL_KNESSET_SOURCE_ID = "IL_KNESSET_NLD";
export const IL_KNESSET_JURISDICTION_ID = "il-national";
export const IL_KNESSET_ODATA_BASE = "https://knesset.gov.il/Odata/ParliamentInfo.svc";
export const IL_KNESSET_ISSUING_BODY =
  "The Knesset (Parliament of Israel; published via Knesset Open OData ParliamentInfo.svc)";

export const IL_KNESSET_METADATA_ONLY_WARNING =
  "IL_KNESSET_NLD is strictly metadata-only (history_mode=metadata_only, text_authority=publisher_summary): " +
  "Knesset OData exposes KNS_IsraelLaw statutory metadata and KNS_LawBinding amendment bindings, NOT authoritative statutory full text " +
  "(KNS_DocumentIsraelLaw and KNS_DocumentLaw returned empty for tested IDs; main.knesset.gov.il is behind HTTP 247 Reblaze anti-bot JS challenge and is NEVER requested).";

export const IL_KNESSET_LICENSE_CAVEAT =
  "Reuse terms unverified: Knesset OData ParliamentInfo.svc is published openly without authentication (404 robots.txt on knesset.gov.il), " +
  "but portal terms on main.knesset.gov.il are behind a Reblaze JS challenge and were not fetched; confirm reuse terms with the Knesset before bulk ingestion.";

const IL_FIXTURE_BASIC_LAWS = "il_knesset_odata_basic_laws_top3.json";
const IL_FIXTURE_LAW_BINDING = "il_knesset_odata_lawbinding_basic_law_the_knesset_top5.json";
const IL_BASIC_LAW_KNESSET_ID = 2000037;

// ---------------------------------------------------------------------------
// Validated T120 SourceRecord constant (no source_capability_matrix.json read)
// ---------------------------------------------------------------------------

export function buildIlKnessetSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: IL_KNESSET_SOURCE_ID,
    name: "Knesset Open OData Service (National Legislation Database Metadata — Israel)",
    region: "Middle East",
    jurisdiction_id: IL_KNESSET_JURISDICTION_ID,
    jurisdiction_label: "Israel (National)",
    jurisdiction_scope: "national",
    publisher_kind: "official_parliamentary_odata",
    publisher_name: "The Knesset (Parliament of Israel)",
    corpus_focus:
      "Israeli statutory metadata (KNS_IsraelLaw including Basic Laws) and amendment binding graph (KNS_LawBinding direct/indirect amendments with Reshumot page numbers); metadata-only",
    source_url: `${IL_KNESSET_ODATA_BASE}/`,
    documentation_url: `${IL_KNESSET_ODATA_BASE}/$metadata`,
    priority: "P1",
    seed_source: false,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: "data/probes/regional-wave2-probes.json",
    fixture_refs: [
      `data/fixtures/regional-wave2/${IL_FIXTURE_BASIC_LAWS}`,
      `data/fixtures/regional-wave2/${IL_FIXTURE_LAW_BINDING}`,
    ],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "odata_v3_json_filter (KNS_IsraelLaw via $filter & $format=json)",
      metadata: "verified (IsraelLawID, Hebrew Name, IsBasicLaw, PublicationDate, LatestPublicationDate, LawValidityDesc)",
      full_text: "unavailable_metadata_only (KNS_DocumentIsraelLaw and KNS_DocumentLaw empty for tested IDs; portal JS-challenged)",
      anchors: "metadata_and_binding_level (law-metadata and binding-<LawBindingID> records only; no statutory sections)",
      languages: ["he"],
      translation_semantics: "Hebrew (he) statutory metadata only; English/Arabic titles not observed in OData.",
      history_mode: "metadata_only",
      date_semantics:
        "Original PublicationDate, LatestPublicationDate, ValidityStartDate/FinishDate, and KNS_LawBinding.LastUpdatedDate; no historical full text.",
      legislative_status: "Validity indicator via LawValidityDesc (e.g. תקף = in_force) and IsBasicLaw constitutional flag.",
      citations: "KNS_LawBinding amendment rows (BindingTypeDesc מתקן, AmendmentTypeDesc ישיר/עקיף, Reshumot PageNumber).",
      freshness_updates: "Actively maintained OData service (observed LastUpdatedDate through 2025-09-14).",
      authentication: "none",
      rights: {
        license_evidence_url: `${IL_KNESSET_ODATA_BASE}/`,
        text_rights:
          "Metadata-only OData service; portal terms on main.knesset.gov.il are behind HTTP 247 Reblaze JS challenge and unverified (never bypassed).",
        database_rights: "Open public OData endpoint without authentication; confirm Knesset reuse terms before bulk ingestion.",
        editorial_rights: "Knesset parliamentary metadata and KNS_LawBinding classifications; attribute The Knesset.",
        robots_txt_policy:
          "knesset.gov.il serves 404 (no robots.txt). main.knesset.gov.il returns HTTP 247 Reblaze JS anti-bot challenge and is hard-blocked before any fetch.",
      },
      observed_coverage_dates: {
        from: "1958-02-20",
        to: "2025-09-14",
        note: "Observed Basic Law: The Knesset (IsraelLawID 2000037, published 1958-02-20, latest publication 2025-05-13) and 5 recent KNS_LawBinding amendment rows.",
      },
      tested_doc_types: [
        "odata_service_document",
        "odata_edmx_metadata",
        "israel_law_metadata_json",
        "law_binding_amendments_json",
      ],
      caveats: [
        IL_KNESSET_METADATA_ONLY_WARNING,
        IL_KNESSET_LICENSE_CAVEAT,
        "KNS_LawBinding.LawID join semantics with KNS_Law remain unmapped for amending laws.",
        "Hebrew-only OData records observed.",
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// Hard compliance guard (NEVER request main.knesset.gov.il — HTTP 247 Reblaze)
// ---------------------------------------------------------------------------

/**
 * Hard compliance guard enforced BEFORE any outbound HTTP call:
 * NEVER request `main.knesset.gov.il` (returns HTTP 247 Reblaze JS anti-bot challenge).
 */
export function assertIlKnessetComplianceAllowed(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ComplianceGuardError(
      IL_KNESSET_SOURCE_ID,
      rawUrl,
      `IL_KNESSET_NLD compliance guard rejected invalid URL before fetch: "${rawUrl}"`,
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "main.knesset.gov.il" || hostname.endsWith(".main.knesset.gov.il")) {
    throw new ComplianceGuardError(
      IL_KNESSET_SOURCE_ID,
      rawUrl,
      `IL_KNESSET_NLD compliance guard blocked "${rawUrl}": main.knesset.gov.il enforces an HTTP 247 Reblaze JS anti-bot challenge and is NEVER requested (0 outbound calls permitted).`,
    );
  }
}

function assertNoForbiddenUrlsInInput(text: string | undefined): void {
  if (!text) return;
  for (const url of extractHttpUrls(text)) {
    assertIlKnessetComplianceAllowed(url);
  }
  if (/(?:^|[\s/])main\.knesset\.gov\.il\b/i.test(text)) {
    const candidate = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
    assertIlKnessetComplianceAllowed(candidate);
  }
}

// ---------------------------------------------------------------------------
// WCF OData v1-3 JSON URL builders & parsers
// ---------------------------------------------------------------------------

export interface KnessetIsraelLawRow {
  israelLawId: number;
  knessetNum: number | null;
  name: string;
  isBasicLaw: boolean;
  isFavoriteLaw: boolean | null;
  publicationDate: string | null;
  latestPublicationDate: string | null;
  isBudgetLaw: boolean | null;
  lawValidityId: number | null;
  lawValidityDesc: string | null;
  validityStartDate: string | null;
  validityFinishDate: string | null;
  lastUpdatedDate: string | null;
}

export interface KnessetLawBindingRow {
  lawBindingId: number;
  lawId: number;
  israelLawId: number;
  parentLawId: number | null;
  bindingType: number | null;
  bindingTypeDesc: string | null;
  pageNumber: string | null;
  amendmentType: number | null;
  amendmentTypeDesc: string | null;
  amendmentDirection: "direct" | "indirect" | "unknown";
  lastUpdatedDate: string | null;
}

function extractODataRows(json: unknown): Array<Record<string, unknown>> {
  const root = json as {
    value?: unknown;
    d?: { results?: unknown } | unknown[];
  } | null;
  if (!root || typeof root !== "object") {
    throw new Error("Knesset OData payload is not a JSON object");
  }
  if (Array.isArray(root.value)) {
    return root.value as Array<Record<string, unknown>>;
  }
  if (Array.isArray(root.d)) {
    return root.d as Array<Record<string, unknown>>;
  }
  if (root.d && typeof root.d === "object" && Array.isArray((root.d as { results?: unknown }).results)) {
    return (root.d as { results: Array<Record<string, unknown>> }).results;
  }
  throw new Error("Knesset OData JSON payload has neither value[] nor d.results[] array");
}

function asNumberOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStringOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asBoolOrNull(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** Map Hebrew `LawValidityDesc` from `KNS_IsraelLaw` into canonical `VersionStatus`. */
export function mapKnessetValidityStatus(validityDesc: string | null | undefined): VersionStatus {
  const val = (validityDesc ?? "").trim();
  if (val === "תקף") return "in_force";
  if (val === "בוטל" || val === "מבוטל") return "repealed";
  if (val === "פקע" || val === "היסטורי") return "historical";
  if (val === "טרם נכנס לתוקף") return "not_yet_in_force";
  return "unknown";
}

/** Map Hebrew `AmendmentTypeDesc` (`ישיר` / `עקיף`) to structured English direction. */
export function mapKnessetAmendmentDirection(
  amendmentTypeDesc: string | null | undefined,
): "direct" | "indirect" | "unknown" {
  const val = (amendmentTypeDesc ?? "").trim();
  if (val === "ישיר") return "direct";
  if (val === "עקיף") return "indirect";
  return "unknown";
}

export function parseKnessetIsraelLawsOData(json: unknown): KnessetIsraelLawRow[] {
  const rawRows = extractODataRows(json);
  const rows: KnessetIsraelLawRow[] = [];
  for (const raw of rawRows) {
    const id = asNumberOrNull(raw.IsraelLawID);
    const name = asStringOrNull(raw.Name);
    if (id === null || !name) continue;
    rows.push({
      israelLawId: id,
      knessetNum: asNumberOrNull(raw.KnessetNum),
      name,
      isBasicLaw: raw.IsBasicLaw === true,
      isFavoriteLaw: asBoolOrNull(raw.IsFavoriteLaw),
      publicationDate: isoDateOnly(asStringOrNull(raw.PublicationDate)),
      latestPublicationDate: isoDateOnly(asStringOrNull(raw.LatestPublicationDate)),
      isBudgetLaw: asBoolOrNull(raw.IsBudgetLaw),
      lawValidityId: asNumberOrNull(raw.LawValidityID),
      lawValidityDesc: asStringOrNull(raw.LawValidityDesc),
      validityStartDate: isoDateOnly(asStringOrNull(raw.ValidityStartDate)),
      validityFinishDate: isoDateOnly(asStringOrNull(raw.ValidityFinishDate)),
      lastUpdatedDate: asStringOrNull(raw.LastUpdatedDate),
    });
  }
  return rows;
}

export function parseKnessetLawBindingsOData(json: unknown): KnessetLawBindingRow[] {
  const rawRows = extractODataRows(json);
  const rows: KnessetLawBindingRow[] = [];
  for (const raw of rawRows) {
    const bindingId = asNumberOrNull(raw.LawBindingID);
    const lawId = asNumberOrNull(raw.LawID);
    const israelLawId = asNumberOrNull(raw.IsraelLawID);
    if (bindingId === null || lawId === null || israelLawId === null) continue;
    const amendmentDesc = asStringOrNull(raw.AmendmentTypeDesc);
    rows.push({
      lawBindingId: bindingId,
      lawId,
      israelLawId,
      parentLawId: asNumberOrNull(raw.ParentLawID),
      bindingType: asNumberOrNull(raw.BindingType),
      bindingTypeDesc: asStringOrNull(raw.BindingTypeDesc),
      pageNumber: asStringOrNull(raw.PageNumber),
      amendmentType: asNumberOrNull(raw.AmendmentType),
      amendmentTypeDesc: amendmentDesc,
      amendmentDirection: mapKnessetAmendmentDirection(amendmentDesc),
      lastUpdatedDate: asStringOrNull(raw.LastUpdatedDate),
    });
  }
  return rows;
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

export function buildKnessetIsraelLawSearchUrl(query: string, limit: number): string {
  const trimmed = query.trim();
  const top = Math.max(1, Math.min(limit, 50));
  const filter = /^\d+$/.test(trimmed)
    ? `IsraelLawID eq ${trimmed}`
    : `substringof('${escapeODataString(trimmed)}',Name)`;
  const url =
    `${IL_KNESSET_ODATA_BASE}/KNS_IsraelLaw` +
    `?$filter=${encodeURIComponent(filter)}&$orderby=PublicationDate&$top=${top}&$format=json`;
  assertIlKnessetComplianceAllowed(url);
  return url;
}

export function buildKnessetIsraelLawByIdUrl(israelLawId: number): string {
  const filter = `IsraelLawID eq ${israelLawId}`;
  const url =
    `${IL_KNESSET_ODATA_BASE}/KNS_IsraelLaw` +
    `?$filter=${encodeURIComponent(filter)}&$top=1&$format=json`;
  assertIlKnessetComplianceAllowed(url);
  return url;
}

export function buildKnessetLawBindingUrl(israelLawId: number, top: number = 20): string {
  const filter = `IsraelLawID eq ${israelLawId}`;
  const capped = Math.max(1, Math.min(top, 100));
  const url =
    `${IL_KNESSET_ODATA_BASE}/KNS_LawBinding` +
    `?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent("LawID desc")}&$top=${capped}&$format=json`;
  assertIlKnessetComplianceAllowed(url);
  return url;
}

function isReblazeChallengeResponse(status: number, bodyText: string): boolean {
  return (
    status === 247 ||
    /rbzns|reblaze|kramericaindustries/i.test(bodyText.slice(0, 1024))
  );
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

export class IlKnessetAdapter implements SourceAdapter {
  public readonly sourceId = IL_KNESSET_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalWave2AdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: RegionalWave2AdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = buildIlKnessetSourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        "IL_KNESSET_NLD: zero-auth WCF OData JSON service on knesset.gov.il/Odata/ParliamentInfo.svc/ (metadata-only; history_mode=metadata_only; text_authority=publisher_summary). " +
        "Hard compliance guard blocks main.knesset.gov.il (HTTP 247 Reblaze JS anti-bot challenge; never bypassed). " +
        IL_KNESSET_LICENSE_CAVEAT,
    });
  }

  private fixturesOverride(): string | undefined {
    return this.options.regionalWave2FixturesDir ?? this.options.fixturesDir;
  }

  private loadFixtureBundle() {
    const lawsFix = loadRegionalWave2Fixture(
      IL_FIXTURE_BASIC_LAWS,
      this.options.repoRoot,
      this.fixturesOverride(),
    );
    const bindingsFix = loadRegionalWave2Fixture(
      IL_FIXTURE_LAW_BINDING,
      this.options.repoRoot,
      this.fixturesOverride(),
    );

    const laws = parseKnessetIsraelLawsOData(lawsFix.json);
    const bindings = parseKnessetLawBindingsOData(bindingsFix.json);

    return {
      laws,
      bindings,
      lawsSnapshot: lawsFix.snapshot,
      bindingsSnapshot: bindingsFix.snapshot,
    };
  }

  private buildWork(
    law: KnessetIsraelLawRow,
    workspaceScope: WorkspaceScope,
    bindingCount?: number,
  ): LegalWork {
    const ids: Record<string, string> = {
      israel_law_id: String(law.israelLawId),
      is_basic_law: String(law.isBasicLaw),
    };
    if (law.knessetNum !== null) ids.knesset_num = String(law.knessetNum);
    if (law.lawValidityDesc) ids.law_validity_desc = law.lawValidityDesc;
    if (law.lawValidityId !== null) ids.law_validity_id = String(law.lawValidityId);
    if (bindingCount !== undefined) ids.observed_bindings_count = String(bindingCount);

    return {
      work_id: deterministicId("work", this.sourceId, String(law.israelLawId)),
      jurisdiction_id: IL_KNESSET_JURISDICTION_ID,
      issuing_body: IL_KNESSET_ISSUING_BODY,
      document_kind: law.isBasicLaw ? "constitution" : "statute",
      authority_level: law.isBasicLaw ? "constitutional" : "primary_legislation",
      authority_evidence:
        `Knesset Open OData KNS_IsraelLaw (IsraelLawID=${law.israelLawId}, IsBasicLaw=${String(law.isBasicLaw)}, ` +
        `LawValidityDesc=${law.lawValidityDesc ?? "unknown"}); metadata-only record (no statutory text).`,
      publisher_identifiers: ids,
      canonical_title: law.name,
      original_language: "he",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: buildKnessetIsraelLawByIdUrl(law.israelLawId),
    };
  }

  private buildVersion(
    workId: string,
    law: KnessetIsraelLawRow,
    observedAt: string,
    bindingCount?: number,
  ): LegalVersion {
    const latestDate = law.latestPublicationDate ?? law.publicationDate ?? "metadata";
    const status = mapKnessetValidityStatus(law.lawValidityDesc);

    return {
      version_id: deterministicId("ver", workId, "metadata-only", latestDate),
      work_id: workId,
      version_label:
        `OData metadata for IsraelLawID=${law.israelLawId} ` +
        `(published ${law.publicationDate ?? "unknown"}, latest ${law.latestPublicationDate ?? "unknown"}, ` +
        `validity=${law.lawValidityDesc ?? "unknown"}${bindingCount !== undefined ? `, ${bindingCount} amendment bindings` : ""})`,
      publisher_version_id: `${law.israelLawId}@${latestDate}`,
      enacted_date: law.publicationDate,
      published_date: law.publicationDate,
      effective_from: law.validityStartDate ?? law.publicationDate,
      effective_to: law.validityFinishDate,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: law.latestPublicationDate || law.publicationDate ? "day" : "unknown",
      temporal_uncertainty: IL_KNESSET_METADATA_ONLY_WARNING,
      status,
      status_source: `Knesset OData KNS_IsraelLaw (LawValidityDesc="${law.lawValidityDesc ?? "null"}", LawValidityID=${law.lawValidityId ?? "null"})`,
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: law.publicationDate,
        to: law.latestPublicationDate ?? law.publicationDate,
        complete: false,
        note:
          "Knesset OData provides statutory metadata and KNS_LawBinding amendment bindings only (history_mode=metadata_only); NO consolidated or point-in-time statutory full text is served.",
      },
    };
  }

  private buildMetadataRendition(
    versionId: string,
    sourceRenditionId: string,
    officialUrl: string,
  ): LanguageRendition {
    return {
      rendition_id: deterministicId("ren", versionId, "he", sourceRenditionId),
      version_id: versionId,
      language: "he",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: sourceRenditionId,
      official_url: officialUrl,
      content_type: "application/json;odata=minimalmetadata;charset=utf-8",
    };
  }

  private buildLawMetadataFragment(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    law: KnessetIsraelLawRow,
    snapshot: AcquisitionSnapshot,
    sequenceIndex: number,
  ): Fragment {
    const parts = [
      `${law.name} (IsraelLawID=${law.israelLawId}${law.knessetNum !== null ? `, Knesset ${law.knessetNum}` : ""}).`,
      `IsBasicLaw=${String(law.isBasicLaw)}.`,
      law.publicationDate ? `PublicationDate=${law.publicationDate}.` : null,
      law.latestPublicationDate ? `LatestPublicationDate=${law.latestPublicationDate}.` : null,
      law.lawValidityDesc ? `Validity=${law.lawValidityDesc} (${mapKnessetValidityStatus(law.lawValidityDesc)}).` : null,
      "Metadata only — no statutory full text available via OData.",
    ].filter(Boolean);

    return buildFragment({
      renditionId: rendition.rendition_id,
      versionId: version.version_id,
      workId: work.work_id,
      anchor: `law-metadata-${law.israelLawId}`,
      parentHeadings: [law.name, "KNS_IsraelLaw (Metadata Only)"],
      sequenceIndex,
      originalText: parts.join(" "),
      extractionMethod: "il_knesset_odata_israel_law_metadata",
      officialUrl: work.official_url,
      snapshotHash: snapshot.sha256,
      // HARD HONESTY BOUNDARY: NEVER "authoritative_text"!
      textAuthority: "publisher_summary",
      uncertaintyReason: IL_KNESSET_METADATA_ONLY_WARNING,
    });
  }

  private buildBindingFragments(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    lawName: string,
    bindings: KnessetLawBindingRow[],
    snapshot: AcquisitionSnapshot,
    startIndex: number,
  ): Fragment[] {
    const bindingUrl = buildKnessetLawBindingUrl(
      bindings[0]?.israelLawId ?? IL_BASIC_LAW_KNESSET_ID,
      Math.max(5, bindings.length),
    );
    return bindings.map((b, idx) => {
      const text =
        `KNS_LawBinding #${b.lawBindingId} (IsraelLawID=${b.israelLawId}, Amending LawID=${b.lawId}): ` +
        `BindingType=${b.bindingTypeDesc ?? "unknown"}, ` +
        `AmendmentType=${b.amendmentTypeDesc ?? "unknown"} (${b.amendmentDirection}), ` +
        `Reshumot Page=${b.pageNumber ?? "unknown"}, ` +
        `LastUpdatedDate=${isoDateOnly(b.lastUpdatedDate) ?? "unknown"}.`;
      return buildFragment({
        renditionId: rendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: `binding-${b.lawBindingId}`,
        parentHeadings: [lawName, "KNS_LawBinding (Amendment Bindings — Metadata Only)"],
        sequenceIndex: startIndex + idx,
        originalText: text,
        extractionMethod: "il_knesset_odata_law_binding_metadata",
        officialUrl: bindingUrl,
        snapshotHash: snapshot.sha256,
        // HARD HONESTY BOUNDARY: NEVER "authoritative_text"!
        textAuthority: "publisher_summary",
        uncertaintyReason: IL_KNESSET_METADATA_ONLY_WARNING,
      });
    });
  }

  private async liveFetchODataJson(
    url: string,
    rightsNote: string,
    signal?: AbortSignal,
  ): Promise<{
    json: unknown;
    snapshot: AcquisitionSnapshot;
    status: number;
    elapsedMs: number;
    ok: boolean;
    accessBlocked: boolean;
    blockReason: string | null;
  }> {
    throwIfAborted(signal);
    assertIlKnessetComplianceAllowed(url);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "application/json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote,
      licenseUrl: null,
    });

    if (isReblazeChallengeResponse(res.status, res.bodyText)) {
      return {
        json: null,
        snapshot: res.snapshot,
        status: res.status,
        elapsedMs: res.elapsedMs,
        ok: false,
        accessBlocked: true,
        blockReason: `HTTP ${res.status} Reblaze anti-bot JS challenge detected (never bypassed)`,
      };
    }

    const parsedJson = res.ok ? (JSON.parse(res.bodyText) as unknown) : null;
    return {
      json: parsedJson,
      snapshot: res.snapshot,
      status: res.status,
      elapsedMs: res.elapsedMs,
      ok: res.ok,
      accessBlocked: res.accessBlocked,
      blockReason: res.blockReason,
    };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(query.query);

    const filters = applyCommonFilters(query, {
      jurisdictionId: IL_KNESSET_JURISDICTION_ID,
      languages: ["he"],
      documentKinds: ["constitution", "statute"],
    });
    const warnings: string[] = [
      ...filters.warnings,
      IL_KNESSET_METADATA_ONLY_WARNING,
      IL_KNESSET_LICENSE_CAVEAT,
    ];
    const filtersApplied = [...filters.applied];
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

    let temporalCaveat: string | null = null;
    if (query.as_of) {
      filtersUnsupported.push({
        filter: "as_of",
        value: query.as_of,
        reason: `IL_KNESSET_NLD is strictly metadata_only; point-in-time statutory text for as_of=${query.as_of} is unavailable via Knesset OData.`,
      });
      temporalCaveat = `Metadata-only source: point-in-time text for as_of=${query.as_of} is unavailable (${IL_KNESSET_METADATA_ONLY_WARNING}).`;
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const searchUrl = buildKnessetIsraelLawSearchUrl(query.query, limit);
        const res = await this.liveFetchODataJson(
          searchUrl,
          `Knesset Open OData KNS_IsraelLaw search (metadata-only). ${IL_KNESSET_LICENSE_CAVEAT}`,
          signal,
        );
        if (!res.ok) {
          throw new Error(
            `Knesset OData KNS_IsraelLaw HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
          );
        }
        const laws = parseKnessetIsraelLawsOData(res.json);
        const items: AdapterSearchItem[] = [];
        for (let i = 0; i < laws.length && items.length < limit; i++) {
          const law = laws[i]!;
          const work = this.buildWork(law, workspaceScope);
          if (
            query.document_kinds &&
            query.document_kinds.length > 0 &&
            !query.document_kinds.includes(work.document_kind)
          ) {
            continue;
          }
          const version = this.buildVersion(work.work_id, law, res.snapshot.retrieved_at);
          const rendition = this.buildMetadataRendition(
            version.version_id,
            `KNS_IsraelLaw:${law.israelLawId}`,
            work.official_url ?? searchUrl,
          );
          const fragment = this.buildLawMetadataFragment(
            work,
            version,
            rendition,
            law,
            res.snapshot,
            i,
          );
          items.push({
            work,
            version,
            rendition,
            fragment,
            snapshot: res.snapshot,
            score:
              scoreTextMatch(query.query, law.name, String(law.israelLawId), fragment.original_text) ||
              0.75,
            snippet: makeSnippet(fragment.original_text),
            temporal_caveat: temporalCaveat,
          });
        }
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
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`IL_KNESSET_NLD live OData search failed: ${errorMessage(err)}`);
          return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
        }
        warnings.push(
          `IL_KNESSET_NLD live search failed; fell back to verified Knesset OData fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const items: AdapterSearchItem[] = [];

    for (let i = 0; i < bundle.laws.length; i++) {
      const law = bundle.laws[i]!;
      const lawBindings = bundle.bindings.filter((b) => b.israelLawId === law.israelLawId);
      const work = this.buildWork(law, workspaceScope, lawBindings.length || undefined);
      if (
        query.document_kinds &&
        query.document_kinds.length > 0 &&
        !query.document_kinds.includes(work.document_kind)
      ) {
        continue;
      }

      const version = this.buildVersion(
        work.work_id,
        law,
        bundle.lawsSnapshot.retrieved_at,
        lawBindings.length || undefined,
      );
      const rendition = this.buildMetadataRendition(
        version.version_id,
        `KNS_IsraelLaw:${law.israelLawId}`,
        work.official_url ?? `${IL_KNESSET_ODATA_BASE}/KNS_IsraelLaw`,
      );
      const metaFrag = this.buildLawMetadataFragment(
        work,
        version,
        rendition,
        law,
        bundle.lawsSnapshot,
        i,
      );

      const score = scoreTextMatch(
        query.query,
        law.name,
        String(law.israelLawId),
        law.lawValidityDesc ?? "",
        law.isBasicLaw ? "Basic Law חוק-יסוד constitutional" : "",
        metaFrag.original_text,
      );
      if (score > 0) {
        items.push({
          work,
          version,
          rendition,
          fragment: metaFrag,
          snapshot: bundle.lawsSnapshot,
          score,
          snippet: makeSnippet(metaFrag.original_text),
          temporal_caveat: temporalCaveat,
        });
      }

      if (lawBindings.length > 0) {
        const bindingRendition = this.buildMetadataRendition(
          version.version_id,
          `KNS_LawBinding:${law.israelLawId}`,
          buildKnessetLawBindingUrl(law.israelLawId, lawBindings.length),
        );
        const bindingFrags = this.buildBindingFragments(
          work,
          version,
          bindingRendition,
          law.name,
          lawBindings,
          bundle.bindingsSnapshot,
          1,
        );
        for (const bf of bindingFrags) {
          const bScore = scoreTextMatch(
            query.query,
            law.name,
            String(law.israelLawId),
            bf.anchor,
            bf.original_text,
          );
          if (bScore <= 0) continue;
          items.push({
            work,
            version,
            rendition: bindingRendition,
            fragment: bf,
            snapshot: bundle.bindingsSnapshot,
            score: bScore * 0.9,
            snippet: makeSnippet(bf.original_text),
            temporal_caveat: temporalCaveat,
          });
        }
      }
    }

    items.sort((a, b) => b.score - a.score);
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
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(request.publisher_identifier);
    assertNoForbiddenUrlsInInput(request.work_id);

    const warnings: string[] = [IL_KNESSET_METADATA_ONLY_WARNING, IL_KNESSET_LICENSE_CAVEAT];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.language && request.language.toLowerCase() !== "he") {
      warnings.push(
        `IL_KNESSET_NLD serves Hebrew (he) OData metadata only; language=${request.language} is unavailable.`,
      );
    }
    if (request.as_of) {
      warnings.push(
        `Metadata-only source: point-in-time statutory text for as_of=${request.as_of} cannot be retrieved from Knesset OData.`,
      );
    }

    const rawId = (request.publisher_identifier ?? String(IL_BASIC_LAW_KNESSET_ID)).trim();
    const numericIdMatch = /\b(\d{5,9})\b/.exec(rawId);
    const parsedLawId = numericIdMatch?.[1] ? Number.parseInt(numericIdMatch[1], 10) : null;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const targetId = parsedLawId ?? IL_BASIC_LAW_KNESSET_ID;
        const lawUrl = buildKnessetIsraelLawByIdUrl(targetId);
        const lawRes = await this.liveFetchODataJson(
          lawUrl,
          `Knesset OData KNS_IsraelLaw(${targetId}) metadata. ${IL_KNESSET_LICENSE_CAVEAT}`,
          signal,
        );
        if (!lawRes.ok) {
          throw new Error(
            `Knesset OData KNS_IsraelLaw HTTP ${lawRes.status}${lawRes.blockReason ? ` (${lawRes.blockReason})` : ""}`,
          );
        }
        const laws = parseKnessetIsraelLawsOData(lawRes.json);
        const law = laws[0];
        if (!law) {
          warnings.push(`Knesset OData returned no KNS_IsraelLaw row for IsraelLawID=${targetId}.`);
          return notFoundFetchResult(this.sourceId, warnings);
        }

        const snapshots: AcquisitionSnapshot[] = [lawRes.snapshot];
        let bindings: KnessetLawBindingRow[] = [];
        let bindingSnapshot: AcquisitionSnapshot | null = null;

        const bindingUrl = buildKnessetLawBindingUrl(law.israelLawId, 20);
        const bindRes = await this.liveFetchODataJson(
          bindingUrl,
          `Knesset OData KNS_LawBinding(${law.israelLawId}) amendment bindings. ${IL_KNESSET_LICENSE_CAVEAT}`,
          signal,
        );
        if (bindRes.ok) {
          bindings = parseKnessetLawBindingsOData(bindRes.json);
          bindingSnapshot = bindRes.snapshot;
          snapshots.push(bindRes.snapshot);
        }

        const work = this.buildWork(law, workspaceScope, bindings.length);
        const version = this.buildVersion(work.work_id, law, lawRes.snapshot.retrieved_at, bindings.length);
        const lawRendition = this.buildMetadataRendition(
          version.version_id,
          `KNS_IsraelLaw:${law.israelLawId}`,
          lawUrl,
        );
        const renditions: LanguageRendition[] = [lawRendition];
        const allFragments: Fragment[] = [
          this.buildLawMetadataFragment(work, version, lawRendition, law, lawRes.snapshot, 0),
        ];

        if (bindings.length > 0 && bindingSnapshot) {
          const bindRendition = this.buildMetadataRendition(
            version.version_id,
            `KNS_LawBinding:${law.israelLawId}`,
            bindingUrl,
          );
          renditions.push(bindRendition);
          allFragments.push(
            ...this.buildBindingFragments(
              work,
              version,
              bindRendition,
              law.name,
              bindings,
              bindingSnapshot,
              allFragments.length,
            ),
          );
        }

        const fragments = filterFragmentsByAnchor(allFragments, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" was not found in Knesset OData metadata for IsraelLawID=${law.israelLawId}.`);
        }

        return {
          source_id: this.sourceId,
          found: true,
          work,
          version,
          renditions,
          fragments,
          snapshots,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`IL_KNESSET_NLD live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `IL_KNESSET_NLD live fetch failed; fell back to verified Knesset OData fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const law = bundle.laws.find(
      (l) =>
        (parsedLawId !== null && l.israelLawId === parsedLawId) ||
        l.name === rawId ||
        (request.work_id !== undefined &&
          deterministicId("work", this.sourceId, String(l.israelLawId)) === request.work_id),
    );

    if (!law) {
      warnings.push(
        `Verified IL_KNESSET_NLD fixtures cover Basic Laws IsraelLawID 2000037, 2000048, and 2000050; "${rawId}" requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const lawBindings = bundle.bindings.filter((b) => b.israelLawId === law.israelLawId);
    const work = this.buildWork(law, workspaceScope, lawBindings.length || undefined);
    const version = this.buildVersion(
      work.work_id,
      law,
      bundle.lawsSnapshot.retrieved_at,
      lawBindings.length || undefined,
    );
    const lawRendition = this.buildMetadataRendition(
      version.version_id,
      `KNS_IsraelLaw:${law.israelLawId}`,
      work.official_url ?? buildKnessetIsraelLawByIdUrl(law.israelLawId),
    );

    const renditions: LanguageRendition[] = [lawRendition];
    const allFragments: Fragment[] = [
      this.buildLawMetadataFragment(work, version, lawRendition, law, bundle.lawsSnapshot, 0),
    ];
    const snapshots: AcquisitionSnapshot[] = [bundle.lawsSnapshot];

    if (lawBindings.length > 0) {
      const bindRendition = this.buildMetadataRendition(
        version.version_id,
        `KNS_LawBinding:${law.israelLawId}`,
        buildKnessetLawBindingUrl(law.israelLawId, lawBindings.length),
      );
      renditions.push(bindRendition);
      allFragments.push(
        ...this.buildBindingFragments(
          work,
          version,
          bindRendition,
          law.name,
          lawBindings,
          bundle.bindingsSnapshot,
          1,
        ),
      );
      snapshots.push(bundle.bindingsSnapshot);
    }

    const fragments = filterFragmentsByAnchor(allFragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not present in verified Knesset OData fixtures.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work,
      version,
      renditions,
      fragments,
      snapshots,
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(request.publisher_identifier);
    assertNoForbiddenUrlsInInput(request.work_id);

    const bundle = this.loadFixtureBundle();
    const targetId = request.publisher_identifier
      ? Number.parseInt(request.publisher_identifier.replace(/\D/g, ""), 10) || IL_BASIC_LAW_KNESSET_ID
      : IL_BASIC_LAW_KNESSET_ID;

    const law =
      bundle.laws.find(
        (l) =>
          l.israelLawId === targetId ||
          deterministicId("work", this.sourceId, String(l.israelLawId)) === request.work_id,
      ) ?? bundle.laws[0]!;

    const bindings = bundle.bindings.filter((b) => b.israelLawId === law.israelLawId);
    const workId = request.work_id || deterministicId("work", this.sourceId, String(law.israelLawId));
    const baseVersion = this.buildVersion(
      workId,
      law,
      bundle.lawsSnapshot.retrieved_at,
      bindings.length,
    );

    const versions: LegalVersion[] = [
      baseVersion,
      ...bindings.map((b) => ({
        version_id: deterministicId("ver", workId, "binding", String(b.lawBindingId)),
        work_id: workId,
        version_label:
          `Amendment binding #${b.lawBindingId} (Amending LawID=${b.lawId}, ` +
          `${b.amendmentTypeDesc ?? "unknown"} / ${b.amendmentDirection}, Reshumot p. ${b.pageNumber ?? "?"})`,
        publisher_version_id: `KNS_LawBinding:${b.lawBindingId}`,
        enacted_date: null,
        published_date: isoDateOnly(b.lastUpdatedDate),
        effective_from: isoDateOnly(b.lastUpdatedDate),
        effective_to: null,
        decision_date: null,
        observed_at: bundle.bindingsSnapshot.retrieved_at,
        temporal_granularity: isoDateOnly(b.lastUpdatedDate) ? "day" as const : "unknown" as const,
        temporal_uncertainty: IL_KNESSET_METADATA_ONLY_WARNING,
        status: "amended" as const,
        status_source: `Knesset OData KNS_LawBinding (BindingTypeDesc="${b.bindingTypeDesc ?? "null"}", AmendmentTypeDesc="${b.amendmentTypeDesc ?? "null"}")`,
        history_mode: "metadata_only" as const,
        is_latest_in_history: false,
        supported_history_range: baseVersion.supported_history_range,
      })),
    ];

    const caveats: string[] = [IL_KNESSET_METADATA_ONLY_WARNING, IL_KNESSET_LICENSE_CAVEAT];
    let unsupportedDateRequested = false;
    if (request.requested_date) {
      unsupportedDateRequested = true;
      if (!isValidIsoDate(request.requested_date)) {
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD ISO date.`);
      } else {
        caveats.push(
          `Point-in-time statutory text for requested_date=${request.requested_date} is unsupported: IL_KNESSET_NLD is metadata_only (amendment bindings only, no statutory text).`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: workId,
      history_mode: "metadata_only",
      supported_range: baseVersion.supported_history_range,
      unsupported_date_requested: unsupportedDateRequested,
      versions,
      caveats,
      fixture_backed: true,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    throwIfAborted(signal);
    const checkedAt = new Date().toISOString();
    const base = {
      source_id: this.sourceId,
      lifecycle_status: this.record.lifecycle_status,
      operational_ingestion_gate: this.record.operational_ingestion_gate,
      checked_at: checkedAt,
    };

    if (this.mode === "fixture") {
      const bundle = this.loadFixtureBundle();
      return {
        ...base,
        status: "fixture_only",
        latency_ms: 0,
        detail:
          `Deterministic fixture mode over 2 SHA-256-verified Knesset OData JSON fixtures ` +
          `(${bundle.laws.length} Basic Laws + ${bundle.bindings.length} KNS_LawBinding amendment rows; metadata-only).`,
      };
    }

    try {
      const probeUrl = `${IL_KNESSET_ODATA_BASE}/KNS_IsraelLaw?$top=1&$format=json`;
      const res = await this.liveFetchODataJson(
        probeUrl,
        `Health check on Knesset OData ParliamentInfo.svc. ${IL_KNESSET_LICENSE_CAVEAT}`,
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: res.accessBlocked
          ? `Knesset OData blocked: ${res.blockReason ?? `HTTP ${res.status}`}.`
          : `Knesset OData KNS_IsraelLaw returned HTTP ${res.status}.`,
      };
    } catch (err) {
      if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `IL_KNESSET_NLD live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
