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
} from "../../contracts/index.js";
import {
  type AdapterMode,
  DEFAULT_HTTP_TIMEOUT_MS,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  type SnapshotFetchResult,
  buildDefaultComplianceGate,
  decodeXmlEntities,
  deterministicId,
  fetchWithSnapshot,
  isValidIsoDate,
  loadGlobalFixture,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const UK_OGL_V3_URL =
  "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/";

export interface ParsedUkAtomEntry {
  idUri: string;
  identifier: string;
  title: string;
  summary: string;
  docMainType: string;
  year: string | null;
  number: string | null;
  creationDate: string | null;
  updated: string | null;
  published: string | null;
  officialUrl: string;
  xmlUrl: string | null;
  aknUrl: string | null;
}

export interface ParsedUkProvision {
  format: "clml" | "akn";
  title: string;
  identifierUri: string;
  shortIdentifier: string;
  documentMainType: string;
  year: string | null;
  number: string | null;
  restrictExtent: string | null;
  enactedDate: string | null;
  validDate: string | null;
  restrictStartDate: string | null;
  restrictEndDate: string | null;
  documentStatus: string;
  versionVariant: "enacted" | "point_in_time" | "revised";
  pointInTimeDate: string | null;
  hasVersionUris: Array<{ title: string; href: string }>;
  unappliedEffectsCount: number;
  sectionAnchor: string;
  sectionHeading: string | null;
  subsections: Array<{ anchor: string; text: string }>;
}

function extractShortIdFromUri(uri: string): string {
  const m = /legislation\.gov\.uk\/(?:id\/)?([a-z]+\/\d{4}\/\d+)/i.exec(uri);
  return m?.[1] ?? uri;
}

export function parseUkAtomFeed(xml: string): ParsedUkAtomEntry[] {
  const entries: ParsedUkAtomEntry[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const block = m[1] ?? "";
    const idUri = decodeXmlEntities(/<id>([\s\S]*?)<\/id>/.exec(block)?.[1]?.trim() ?? "");
    const title = stripXmlTags(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
    const summary = stripXmlTags(/<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? "");
    const docMainType =
      /<ukm:DocumentMainType\s+Value="([^"]+)"/.exec(block)?.[1] ?? "UnitedKingdomLegislation";
    const year = /<ukm:Year\s+Value="([^"]+)"/.exec(block)?.[1] ?? null;
    const number = /<ukm:Number\s+Value="([^"]+)"/.exec(block)?.[1] ?? null;
    const creationDate = /<ukm:CreationDate\s+Date="([^"]+)"/.exec(block)?.[1] ?? null;
    const updated = /<updated>([^<]+)<\/updated>/.exec(block)?.[1]?.trim() ?? null;
    const published = /<published>([^<]+)<\/published>/.exec(block)?.[1]?.trim() ?? null;
    const xmlUrl =
      /<link[^>]*type="application\/xml"[^>]*href="([^"]+)"/.exec(block)?.[1] ??
      /<link[^>]*href="([^"]+)"[^>]*type="application\/xml"/.exec(block)?.[1] ??
      null;
    const aknUrl =
      /<link[^>]*type="application\/akn\+xml"[^>]*href="([^"]+)"/.exec(block)?.[1] ??
      /<link[^>]*href="([^"]+)"[^>]*type="application\/akn\+xml"/.exec(block)?.[1] ??
      null;
    const defaultLink =
      /<link\s+href="([^"]+)"/.exec(block)?.[1] ??
      idUri.replace("http://", "https://");

    const officialUrl = defaultLink.replace(/^http:\/\//, "https://");
    entries.push({
      idUri,
      identifier: extractShortIdFromUri(idUri || officialUrl),
      title: title || "UK Legislation",
      summary,
      docMainType,
      year,
      number,
      creationDate,
      updated,
      published,
      officialUrl,
      xmlUrl: xmlUrl ? xmlUrl.replace(/^http:\/\//, "https://") : null,
      aknUrl: aknUrl ? aknUrl.replace(/^http:\/\//, "https://") : null,
    });
  }
  return entries;
}

function extractMostSpecificRestrictExtent(xml: string): string | null {
  const tagOrder = ["P1", "P1group", "Part", "Body", "Legislation"];
  for (const tag of tagOrder) {
    const m = new RegExp(`<${tag}\\b[^>]*RestrictExtent="([^"]+)"`, "i").exec(xml);
    if (m?.[1]) return m[1];
  }
  return /RestrictExtent="([^"]+)"/.exec(xml)?.[1] ?? null;
}

const UK_EXTENT_NAMES: Record<string, string> = {
  E: "England",
  W: "Wales",
  S: "Scotland",
  "N.I.": "Northern Ireland",
};

export interface UkTerritorialExtentInfo {
  raw: string;
  included: string[];
  excluded: string[];
  excludesNorthernIreland: boolean;
  note: string;
}

export function describeUkTerritorialExtent(
  restrictExtent: string | null,
): UkTerritorialExtentInfo | null {
  if (!restrictExtent || !restrictExtent.trim()) return null;
  const raw = restrictExtent.trim();
  const tokens = raw
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);
  const included: string[] = [];
  const tokenSet = new Set(tokens.map((t) => t.toUpperCase()));
  const allCodes = ["E", "W", "S", "N.I."] as const;
  const excluded: string[] = [];

  for (const code of allCodes) {
    const present =
      tokenSet.has(code.toUpperCase()) ||
      (code === "N.I." && tokenSet.has("NI"));
    if (present) {
      included.push(UK_EXTENT_NAMES[code]!);
    } else {
      excluded.push(`${UK_EXTENT_NAMES[code]} (${code})`);
    }
  }

  const excludesNorthernIreland = !tokenSet.has("N.I.") && !tokenSet.has("NI");
  const note =
    excluded.length === 0
      ? `Extends across the whole United Kingdom (${raw}: England, Wales, Scotland, and Northern Ireland).`
      : `Applies to ${included.join(", ")} (${raw}); excludes ${excluded.join(", ")}.`;

  return { raw, included, excluded, excludesNorthernIreland, note };
}

export function parseUkClmlXml(xml: string): ParsedUkProvision {
  const title = stripXmlTags(/<dc:title>([\s\S]*?)<\/dc:title>/.exec(xml)?.[1] ?? "UK Legislation");
  const identifierUri =
    /<dc:identifier>([\s\S]*?)<\/dc:identifier>/.exec(xml)?.[1]?.trim() ??
    "https://www.legislation.gov.uk/";
  const documentMainType =
    /<ukm:DocumentMainType\s+Value="([^"]+)"/.exec(xml)?.[1] ?? "UnitedKingdomPublicGeneralAct";
  const year = /<ukm:Year\s+Value="([^"]+)"/.exec(xml)?.[1] ?? null;
  const number = /<ukm:Number\s+Value="([^"]+)"/.exec(xml)?.[1] ?? null;
  const restrictExtent = extractMostSpecificRestrictExtent(xml);
  const enactedDate = /<ukm:EnactmentDate\s+Date="([^"]+)"/.exec(xml)?.[1] ?? null;
  const validDate = /<dct:valid>([^<]+)<\/dct:valid>/.exec(xml)?.[1]?.trim() ?? null;
  const restrictStartDate = /RestrictStartDate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const restrictEndDate = /RestrictEndDate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const documentStatus =
    /<ukm:DocumentStatus\s+Value="([^"]+)"/.exec(xml)?.[1] ?? "unknown";

  const isEnacted =
    identifierUri.endsWith("/enacted") || documentStatus.toLowerCase() === "final";
  const pitMatch = /\/(\d{4}-\d{2}-\d{2})(?:\/|$)/.exec(identifierUri);
  const pointInTimeDate = pitMatch?.[1] ?? null;
  const versionVariant: "enacted" | "point_in_time" | "revised" = isEnacted
    ? "enacted"
    : pointInTimeDate
      ? "point_in_time"
      : "revised";

  const hasVersionUris: Array<{ title: string; href: string }> = [];
  for (const m of xml.matchAll(
    /<atom:link\s+rel="http:\/\/purl\.org\/dc\/terms\/hasVersion"\s+href="([^"]+)"(?:\s+title="([^"]+)")?/g,
  )) {
    const href = m[1]?.replace(/^http:\/\//, "https://");
    const verTitle = m[2] ?? href ?? "";
    if (href) hasVersionUris.push({ title: verTitle, href });
  }

  const unappliedEffectsCount = [...xml.matchAll(/<ukm:UnappliedEffect\b/g)].length;
  const sectionAnchor = /<P1\b[^>]*id="([^"]+)"/.exec(xml)?.[1] ?? "section-1";
  const sectionHeading =
    stripXmlTags(/<P1group\b[^>]*>[\s\S]*?<Title>([\s\S]*?)<\/Title>/.exec(xml)?.[1] ?? "") ||
    null;

  const subsections: Array<{ anchor: string; text: string }> = [];
  for (const m of xml.matchAll(/<P2\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/P2>/g)) {
    const anchor = m[1] ?? sectionAnchor;
    const inner = m[2] ?? "";
    const pnum = /<Pnumber>([^<]+)<\/Pnumber>/.exec(inner)?.[1]?.trim() ?? "";
    const formatted = inner
      .replace(/<Pnumber>[\s\S]*?<\/Pnumber>/, "")
      .replace(/<P3\b[^>]*>\s*<Pnumber>([^<]+)<\/Pnumber>/g, " ($1) ");
    const text = stripXmlTags(formatted);
    subsections.push({
      anchor,
      text: pnum ? `(${pnum}) ${text}` : text,
    });
  }

  if (subsections.length === 0) {
    const p1Match = /<P1\b[^>]*>([\s\S]*?)<\/P1>/.exec(xml);
    if (p1Match?.[1]) {
      subsections.push({
        anchor: sectionAnchor,
        text: stripXmlTags(p1Match[1]),
      });
    }
  }

  return {
    format: "clml",
    title,
    identifierUri: identifierUri.replace(/^http:\/\//, "https://"),
    shortIdentifier: extractShortIdFromUri(identifierUri),
    documentMainType,
    year,
    number,
    restrictExtent,
    enactedDate,
    validDate,
    restrictStartDate,
    restrictEndDate,
    documentStatus,
    versionVariant,
    pointInTimeDate,
    hasVersionUris,
    unappliedEffectsCount,
    sectionAnchor,
    sectionHeading,
    subsections,
  };
}

export function parseUkAknXml(xml: string): ParsedUkProvision {
  const title = stripXmlTags(/<dc:title>([\s\S]*?)<\/dc:title>/.exec(xml)?.[1] ?? "UK Legislation");
  const identifierUri =
    /<dc:identifier>([\s\S]*?)<\/dc:identifier>/.exec(xml)?.[1]?.trim() ??
    /<FRBRWork>[\s\S]*?<FRBRuri\s+value="([^"]+)"/.exec(xml)?.[1]?.trim() ??
    "https://www.legislation.gov.uk/";
  const documentMainType =
    /<ukm:DocumentMainType\s+Value="([^"]+)"/.exec(xml)?.[1] ?? "UnitedKingdomPublicGeneralAct";
  const year = /<ukm:Year\s+Value="([^"]+)"/.exec(xml)?.[1] ?? null;
  const number = /<ukm:Number\s+Value="([^"]+)"/.exec(xml)?.[1] ?? null;
  const restrictExtent =
    /<TLCLocation[^>]*eId="extent-[^"]*"[^>]*showAs="([^"]+)"/.exec(xml)?.[1] ??
    /<TLCLocation[^>]*showAs="([^"]+)"/.exec(xml)?.[1] ??
    null;
  const enactedDate =
    /<ukm:EnactmentDate\s+Date="([^"]+)"/.exec(xml)?.[1] ??
    /<FRBRdate\s+date="([^"]+)"\s+name="enacted"/.exec(xml)?.[1] ??
    null;
  const validDate =
    /<dct:valid>([^<]+)<\/dct:valid>/.exec(xml)?.[1]?.trim() ??
    /<FRBRdate\s+date="([^"]+)"\s+name="validFrom"/.exec(xml)?.[1] ??
    null;
  const documentStatus =
    /<ukm:DocumentStatus\s+Value="([^"]+)"/.exec(xml)?.[1] ?? "revised";
  const sectionAnchor = /<section\s+eId="([^"]+)"/.exec(xml)?.[1] ?? "section-1";
  const sectionHeading =
    stripXmlTags(/<section\b[^>]*>[\s\S]*?<heading>([\s\S]*?)<\/heading>/.exec(xml)?.[1] ?? "") ||
    null;

  const subsections: Array<{ anchor: string; text: string }> = [];
  for (const m of xml.matchAll(/<subsection\s+eId="([^"]+)"[^>]*>([\s\S]*?)<\/subsection>/g)) {
    const anchor = m[1] ?? sectionAnchor;
    const inner = (m[2] ?? "").replace(/<noteRef[^>]*\/>/g, "");
    subsections.push({
      anchor,
      text: stripXmlTags(inner),
    });
  }

  return {
    format: "akn",
    title,
    identifierUri: identifierUri.replace(/^http:\/\//, "https://"),
    shortIdentifier: extractShortIdFromUri(identifierUri),
    documentMainType,
    year,
    number,
    restrictExtent,
    enactedDate,
    validDate,
    restrictStartDate: validDate,
    restrictEndDate: null,
    documentStatus,
    versionVariant: documentStatus === "final" ? "enacted" : "revised",
    pointInTimeDate: null,
    hasVersionUris: [],
    unappliedEffectsCount: [...xml.matchAll(/<ukm:UnappliedEffect\b/g)].length,
    sectionAnchor,
    sectionHeading,
    subsections,
  };
}

function buildProvisionBundle(
  parsed: ParsedUkProvision,
  snapshot: AcquisitionSnapshot,
  workspaceScope: LegalWork["workspace_scope"],
): {
  work: LegalWork;
  version: LegalVersion;
  rendition: LanguageRendition;
  fragments: Fragment[];
} {
  const workId = deterministicId("work", "UK_LEGISLATION", parsed.shortIdentifier);
  const isSecondary = /StatutoryInstrument/i.test(parsed.documentMainType);
  const extentInfo = describeUkTerritorialExtent(parsed.restrictExtent);

  const work: LegalWork = {
    work_id: workId,
    jurisdiction_id: "uk-national",
    issuing_body: isSecondary
      ? "UK Government / The National Archives (legislation.gov.uk)"
      : "Parliament of the United Kingdom (legislation.gov.uk)",
    document_kind: isSecondary ? "regulation" : "statute",
    authority_level: isSecondary ? "secondary_legislation" : "primary_legislation",
    authority_evidence: `Official UK legislation (${parsed.format.toUpperCase()}) from The National Archives under OGL v3.0 (${UK_OGL_V3_URL}); RestrictExtent=${parsed.restrictExtent ?? "unspecified"}${extentInfo ? ` (${extentInfo.note})` : ""}; DocumentStatus=${parsed.documentStatus}.`,
    publisher_identifiers: {
      legislation_id: parsed.shortIdentifier,
      document_uri: parsed.identifierUri,
      version_variant: parsed.versionVariant,
      ...(parsed.restrictExtent ? { restrict_extent: parsed.restrictExtent } : {}),
      ...(extentInfo ? { territorial_extent_note: extentInfo.note } : {}),
      ...(parsed.validDate ? { dct_valid: parsed.validDate } : {}),
      ...(parsed.unappliedEffectsCount > 0
        ? { unapplied_effects_count: String(parsed.unappliedEffectsCount) }
        : {}),
      license_url: UK_OGL_V3_URL,
    },
    canonical_title: parsed.title,
    original_language: "en",
    workspace_scope: workspaceScope,
    source_id: "UK_LEGISLATION",
    official_url: `https://www.legislation.gov.uk/${parsed.shortIdentifier}`,
  };

  const versionKey =
    parsed.versionVariant === "enacted"
      ? "enacted"
      : parsed.pointInTimeDate ?? parsed.validDate ?? "revised";

  const versionStatus: VersionStatus =
    parsed.versionVariant === "enacted"
      ? "historical"
      : parsed.versionVariant === "point_in_time"
        ? "historical"
        : "in_force";

  const versionId = deterministicId("ver", workId, versionKey);
  const version: LegalVersion = {
    version_id: versionId,
    work_id: workId,
    version_label:
      parsed.versionVariant === "enacted"
        ? `As enacted (${parsed.enactedDate ?? "original"})`
        : parsed.versionVariant === "point_in_time"
          ? `Point-in-time (${parsed.pointInTimeDate ?? parsed.validDate})`
          : `Revised (${parsed.validDate ?? "current"})`,
    publisher_version_id: parsed.identifierUri,
    enacted_date: parsed.enactedDate,
    published_date: parsed.enactedDate,
    effective_from: parsed.restrictStartDate ?? parsed.validDate ?? parsed.enactedDate,
    effective_to: parsed.restrictEndDate,
    decision_date: null,
    observed_at: snapshot.retrieved_at,
    temporal_granularity: "day",
    temporal_uncertainty:
      parsed.unappliedEffectsCount > 0
        ? `${parsed.unappliedEffectsCount} ukm:UnappliedEffects recorded in XML metadata.`
        : null,
    status: versionStatus,
    status_source: `legislation.gov.uk DocumentStatus=${parsed.documentStatus} (${parsed.versionVariant})`,
    history_mode: "point_in_time_uri",
    is_latest_in_history: parsed.versionVariant === "revised",
    supported_history_range: {
      from: parsed.enactedDate,
      to: parsed.validDate,
      complete: true,
      note: "legislation.gov.uk supports /enacted, /YYYY-MM-DD point-in-time, and current revised URIs under OGL v3.0.",
    },
  };

  const renditionId = deterministicId("ren", versionId, "en");
  const rendition: LanguageRendition = {
    rendition_id: renditionId,
    version_id: versionId,
    language: "en",
    rendition_kind: "original_authoritative",
    source_rendition_id: null,
    official_url: snapshot.final_url,
    content_type: parsed.format === "akn" ? "application/akn+xml" : "application/xml",
  };

  const parentHeadings = parsed.sectionHeading
    ? [parsed.title, `${parsed.sectionAnchor}: ${parsed.sectionHeading}`]
    : [parsed.title, parsed.sectionAnchor];

  const fragments: Fragment[] = parsed.subsections.map((sub, idx) => ({
    fragment_id: deterministicId("frag", renditionId, sub.anchor),
    rendition_id: renditionId,
    version_id: versionId,
    work_id: workId,
    anchor: sub.anchor,
    parent_headings: parentHeadings,
    sequence_index: idx,
    original_text: sub.text,
    normalized_text: normalizeLegalText(sub.text),
    normalization_version: NORMALIZATION_VERSION,
    extraction_method: parsed.format === "akn" ? "uk_akoma_ntoso_3_0_xml" : "uk_clml_xml",
    is_ocr: false,
    uncertainty_spans: [],
    official_url: parsed.identifierUri,
    snapshot_hash: snapshot.sha256,
    text_authority: "authoritative_text",
  }));

  return { work, version, rendition, fragments };
}

// ---------------------------------------------------------------------------
// Live Atom Search Planning (exact-citation / year-scoped fast path) & Bounded Retry
// ---------------------------------------------------------------------------

const UK_LEGISLATION_BASE = "https://www.legislation.gov.uk";
/** Backoff before the single retry on a transient timeout / 5xx. */
export const UK_TRANSIENT_RETRY_BACKOFF_MS = 400;

/** legislation.gov.uk document-type path segments accepted in explicit identifiers (e.g. `ukpga/2018/12`). */
const UK_LEGISLATION_TYPES = [
  "ukpga", "ukla", "ukppa", "uksi", "ukmo", "uksro", "ukdsi", "ukci", "ukcm",
  "asp", "ssi", "sdsi", "aosp", "aep", "apgb", "gbla", "gbppa",
  "asc", "anaw", "mwa", "wsi", "wdsi",
  "nia", "aip", "apni", "mnia", "nisi", "nisr", "nidsi", "nisro",
  "eur", "eudn", "eudr", "eut",
];

const UK_IDENTIFIER_RE = new RegExp(
  `(?:^|[^a-z])(${UK_LEGISLATION_TYPES.join("|")})\\/(\\d{4})\\/(\\d+)(?![\\d])`,
  "i",
);
const UK_YEAR_RE = /(?:^|[^\d])((?:1[2-9]|20)\d{2})(?![\d])/;
const UK_SECONDARY_HINT_RE = /\b(regulations?|orders?|rules|scheme|directions?|instrument|si)\b/i;

export interface UkAtomSearchStep {
  url: string;
  scope: "identifier" | "type_year" | "all_year" | "all";
  /** When set, entries are filtered to this exact short identifier (e.g. `ukpga/2018/12`). */
  identifier: string | null;
}

const UK_SECTION_TRAIL_RE =
  /(?:\/section\/\d+[A-Za-z]?(?:\/\d+)?(?:\/(?:enacted|\d{4}-\d{2}-\d{2}))?|\b(?:ss?|sections?)\.?\s*\d+[A-Za-z]?(?:\([A-Za-z0-9]+\))*)/gi;

export interface ParsedUkFetchTarget {
  actPath: string;
  sectionNumber: string;
  subsectionAnchor: string | null;
  versionSuffix: string;
  ext: "data.xml" | "data.akn";
  liveUrl: string;
}

/**
 * Parse exact Act + section + optional subsection/date routes such as:
 * - "ukpga/1996/18/section/94"
 * - "ukpga/1996/18/section/94/2"
 * - "ukpga/1996/18/section/98/2020-01-01"
 * - "ukpga/1996/18" with anchor "s.94(2)" | "section-94-2" | "section/108"
 */
export function parseUkFetchTarget(
  publisherIdentifier: string,
  anchor?: string,
  asOf?: string,
): ParsedUkFetchTarget {
  const raw = (publisherIdentifier || "ukpga/2018/12/section/1").trim();
  const ext: "data.xml" | "data.akn" = /\.akn$/i.test(raw) ? "data.akn" : "data.xml";
  let cleanPath = raw
    .replace(/^https?:\/\/(?:www\.)?legislation\.gov\.uk\/(?:id\/)?/i, "")
    .replace(/\/data\.(?:xml|akn)$/i, "")
    .replace(/\/+$/, "");

  let versionSuffix = "";
  const trailingVersion = /\/(enacted|\d{4}-\d{2}-\d{2})$/i.exec(cleanPath);
  if (trailingVersion?.[1]) {
    versionSuffix = `/${trailingVersion[1].toLowerCase()}`;
    cleanPath = cleanPath.slice(0, trailingVersion.index);
  }

  let actPath = cleanPath;
  let sectionNumber: string | null = null;
  let subsectionNumber: string | null = null;

  const pathSection = /^(.*?)\/section\/(\d+[A-Za-z]?)(?:\/(\d+[A-Za-z]?))?$/i.exec(cleanPath);
  if (pathSection) {
    actPath = pathSection[1]!;
    sectionNumber = pathSection[2]!;
    subsectionNumber = pathSection[3] ?? null;
  }

  if (anchor) {
    const trimmedAnchor = anchor.trim();
    const secSub =
      /^(?:section[-/]|s\.?\s*)?(\d+[A-Za-z]?)(?:\s*\((\d+[A-Za-z]?)\)|[-/](\d+[A-Za-z]?))$/i.exec(
        trimmedAnchor,
      );
    const secOnly = /^(?:section[-/]|s\.?\s*)(\d+[A-Za-z]?)$/i.exec(trimmedAnchor);
    const subOnly = /^\((\d+[A-Za-z]?)\)$/.exec(trimmedAnchor);
    if (secSub?.[1]) {
      if (!sectionNumber) sectionNumber = secSub[1];
      subsectionNumber = secSub[2] ?? secSub[3] ?? subsectionNumber;
    } else if (secOnly?.[1] && !sectionNumber) {
      sectionNumber = secOnly[1];
    } else if (subOnly?.[1]) {
      subsectionNumber = subOnly[1];
    }
  }

  if (!sectionNumber) {
    sectionNumber = "1";
  }

  if (!versionSuffix && asOf) {
    const norm = asOf.trim().toLowerCase();
    if (norm === "enacted") {
      versionSuffix = "/enacted";
    } else if (isValidIsoDate(norm)) {
      versionSuffix = `/${norm}`;
    }
  }

  const subsectionAnchor = subsectionNumber
    ? `section-${sectionNumber}-${subsectionNumber}`
    : null;
  const liveUrl = `${UK_LEGISLATION_BASE}/${actPath}/section/${sectionNumber}${versionSuffix}/${ext}`;

  return {
    actPath,
    sectionNumber,
    subsectionAnchor,
    versionSuffix,
    ext,
    liveUrl,
  };
}

/**
 * Plan the ordered Atom feed URLs for a live title search.
 * - Explicit identifier (`ukpga/2018/12` or `ukpga/1996/18/section/94`) -> `/ukpga/2018/data.feed?number=12` (exact-citation fast path).
 * - Act/instrument + year (`Data Protection Act 2018`, `Employment Rights Act 1996 s.94`) -> `/ukpga/2018/data.feed?title=Data Protection Act`
 *   (Acts) and/or `/all/2018/data.feed?title=...`.
 * - Always ends with the broad `/all/data.feed?title=...` fallback, used only if narrower feeds yield nothing.
 */
export function planUkAtomSearch(rawQuery: string): UkAtomSearchStep[] {
  const query = rawQuery.replace(/\s+/g, " ").trim();
  const steps: UkAtomSearchStep[] = [];
  const strippedQuery = query.replace(UK_SECTION_TRAIL_RE, " ").replace(/\s+/g, " ").trim();
  const broadQuery = strippedQuery || query;
  const broad: UkAtomSearchStep = {
    url: `${UK_LEGISLATION_BASE}/all/data.feed?title=${encodeURIComponent(broadQuery)}`,
    scope: "all",
    identifier: null,
  };

  const idMatch = UK_IDENTIFIER_RE.exec(query);
  if (idMatch) {
    const type = idMatch[1]!.toLowerCase();
    const year = idMatch[2]!;
    const number = String(Number.parseInt(idMatch[3]!, 10));
    steps.push({
      url: `${UK_LEGISLATION_BASE}/${type}/${year}/data.feed?number=${number}`,
      scope: "identifier",
      identifier: `${type}/${year}/${number}`,
    });
    const rest = query
      .replace(idMatch[0], " ")
      .replace(UK_SECTION_TRAIL_RE, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (rest.length >= 3) {
      steps.push({
        url: `${UK_LEGISLATION_BASE}/${type}/${year}/data.feed?title=${encodeURIComponent(rest)}`,
        scope: "type_year",
        identifier: null,
      });
      steps.push({
        url: `${UK_LEGISLATION_BASE}/all/data.feed?title=${encodeURIComponent(rest)}`,
        scope: "all",
        identifier: null,
      });
    }
    return steps;
  }

  const yearMatch = UK_YEAR_RE.exec(broadQuery);
  if (yearMatch) {
    const year = yearMatch[1]!;
    const title = broadQuery
      .replace(year, " ")
      .replace(/[,()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (title.length >= 2) {
      if (/\bacts?\b/i.test(title) && !UK_SECONDARY_HINT_RE.test(title)) {
        steps.push({
          url: `${UK_LEGISLATION_BASE}/ukpga/${year}/data.feed?title=${encodeURIComponent(title)}`,
          scope: "type_year",
          identifier: null,
        });
      }
      steps.push({
        url: `${UK_LEGISLATION_BASE}/all/${year}/data.feed?title=${encodeURIComponent(title)}`,
        scope: "all_year",
        identifier: null,
      });
    }
  }

  steps.push(broad);
  return steps;
}

function isTransientUkError(message: string): boolean {
  return /HTTP timeout after|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|other side closed/i.test(
    message,
  );
}

function ukAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Caller aborted request");
}

function ukSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(ukAbortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(ukAbortError(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class UkLegislationAdapter implements SourceAdapter {
  public readonly sourceId = "UK_LEGISLATION";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  /**
   * One live Atom GET with at most ONE retry (after 400 ms) on a transient timeout or HTTP 5xx.
   * Every attempt is bounded by the remaining search budget (`deadline`) and the caller signal;
   * caller aborts and non-transient statuses (4xx, 401/403/429 blocks) are never retried.
   */
  private async fetchAtomWithRetry(
    url: string,
    deadline: number,
    attemptCapMs: number,
    signal: AbortSignal | undefined,
    warnings: string[],
  ): Promise<SnapshotFetchResult> {
    const attempt = (): Promise<SnapshotFetchResult> => {
      const remaining = deadline - Date.now();
      if (remaining < 250) {
        throw new Error(`UK_LEGISLATION search budget exhausted before requesting ${url}`);
      }
      return fetchWithSnapshot(url, {
        sourceId: this.sourceId,
        headers: { Accept: "application/atom+xml, application/xml" },
        timeoutMs: Math.min(remaining, attemptCapMs),
        signal,
        fetchFn: this.options.fetchFn,
        rightsNote: "Crown Copyright under Open Government Licence v3.0 (OGL v3.0).",
        licenseUrl: UK_OGL_V3_URL,
      });
    };

    let transientReason: string;
    try {
      const first = await attempt();
      if (first.status < 500) return first;
      transientReason = `HTTP ${first.status}`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (signal?.aborted || !isTransientUkError(message)) throw err;
      transientReason = message;
    }

    if (deadline - Date.now() < UK_TRANSIENT_RETRY_BACKOFF_MS + 500) {
      throw new Error(`${transientReason} (no budget left for retry within timeoutMs)`);
    }
    await ukSleep(UK_TRANSIENT_RETRY_BACKOFF_MS, signal);
    const second = await attempt();
    warnings.push(
      `UK_LEGISLATION transient failure (${transientReason}) on ${url}; retried once after ${UK_TRANSIENT_RETRY_BACKOFF_MS} ms -> HTTP ${second.status}.`,
    );
    return second;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record);
  }

  private selectDpaFixtureFile(asOf?: string): string {
    if (!asOf) return "uk_legislation_dpa2018_s1_revised.clml.xml";
    const norm = asOf.trim().toLowerCase();
    if (norm === "enacted" || norm <= "2018-05-24") {
      return "uk_legislation_dpa2018_s1_enacted.clml.xml";
    }
    if (norm <= "2018-07-23") {
      return "uk_legislation_dpa2018_s1_pit_20180525.clml.xml";
    }
    return "uk_legislation_dpa2018_s1_revised.clml.xml";
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const warnings: string[] = [];
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (query.as_of) {
      filtersApplied.push(`as_of=${query.as_of}`);
    }
    if (query.languages?.length) {
      filtersApplied.push(`languages=${query.languages.join(",")}`);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        // Whole live search is bounded by timeoutMs; a single attempt may use at most 60% of it so
        // that one bounded retry (or a cheaper fallback feed) still fits inside the same budget.
        const budgetMs = this.options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
        const deadline = Date.now() + budgetMs;
        const attemptCapMs = Math.max(1_000, Math.floor(budgetMs * 0.6));
        const plan = planUkAtomSearch(query.query);
        let res: SnapshotFetchResult | null = null;
        let parsedEntries: ParsedUkAtomEntry[] = [];
        let lastError: Error | null = null;
        for (const [stepIdx, step] of plan.entries()) {
          if (stepIdx > 0 && deadline - Date.now() < 500) break;
          try {
            const stepRes = await this.fetchAtomWithRetry(step.url, deadline, attemptCapMs, signal, warnings);
            if (!stepRes.ok) {
              throw new Error(`HTTP ${stepRes.status} (${stepRes.blockReason ?? "unexpected status"})`);
            }
            let entries = parseUkAtomFeed(stepRes.bodyText);
            if (step.identifier) {
              const exact = entries.filter((e) => e.identifier.toLowerCase() === step.identifier);
              if (exact.length > 0) entries = exact;
            }
            res = stepRes;
            parsedEntries = entries;
            if (entries.length > 0) {
              if (step.scope !== "all") filtersApplied.push(`atom_scope=${step.scope}`);
              break;
            }
          } catch (stepErr) {
            if (signal?.aborted) throw stepErr;
            lastError = stepErr instanceof Error ? stepErr : new Error(String(stepErr));
            if (/HTTP (401|403|429)\b/.test(lastError.message)) throw lastError;
            if (stepIdx < plan.length - 1) {
              warnings.push(
                `UK_LEGISLATION ${step.scope} Atom feed failed (${lastError.message}); trying broader feed.`,
              );
            }
          }
        }
        if (!res) throw lastError ?? new Error("no Atom feed could be queried within timeoutMs");
        const entries = parsedEntries.slice(0, limit);
        const items: AdapterSearchItem[] = entries.map((entry, idx) => {
          const workId = deterministicId("work", this.sourceId, entry.identifier);
          const isSi = /StatutoryInstrument/i.test(entry.docMainType);
          const work: LegalWork = {
            work_id: workId,
            jurisdiction_id: "uk-national",
            issuing_body: "The National Archives (legislation.gov.uk)",
            document_kind: isSi ? "regulation" : "statute",
            authority_level: isSi ? "secondary_legislation" : "primary_legislation",
            authority_evidence: `UK legislation Atom search hit (${entry.docMainType}) under OGL v3.0.`,
            publisher_identifiers: {
              legislation_id: entry.identifier,
              atom_id: entry.idUri,
              ...(entry.xmlUrl ? { xml_url: entry.xmlUrl } : {}),
              ...(entry.aknUrl ? { akn_url: entry.aknUrl } : {}),
              license_url: UK_OGL_V3_URL,
            },
            canonical_title: entry.title,
            original_language: "en",
            workspace_scope: workspaceScope,
            source_id: this.sourceId,
            official_url: entry.officialUrl,
          };
          const verId = deterministicId("ver", workId, entry.updated ?? "latest");
          const version: LegalVersion = {
            version_id: verId,
            work_id: workId,
            version_label: entry.updated ? `Updated ${entry.updated.slice(0, 10)}` : "Latest",
            publisher_version_id: entry.officialUrl,
            enacted_date: entry.creationDate,
            published_date: entry.published?.slice(0, 10) ?? null,
            effective_from: entry.creationDate,
            effective_to: null,
            decision_date: null,
            observed_at: res.snapshot.retrieved_at,
            temporal_granularity: "day",
            temporal_uncertainty: null,
            status: "in_force",
            status_source: "legislation.gov.uk Atom feed",
            history_mode: "point_in_time_uri",
            is_latest_in_history: true,
            supported_history_range: {
              from: entry.creationDate,
              to: entry.updated?.slice(0, 10) ?? null,
              complete: true,
              note: "Use fetch() with /enacted or /YYYY-MM-DD point-in-time URI for historical versions.",
            },
          };
          const renId = deterministicId("ren", verId, "en");
          const rendition: LanguageRendition = {
            rendition_id: renId,
            version_id: verId,
            language: "en",
            rendition_kind: "original_authoritative",
            source_rendition_id: null,
            official_url: entry.xmlUrl ?? entry.officialUrl,
            content_type: "application/atom+xml",
          };
          const text = entry.summary || entry.title;
          const fragment: Fragment = {
            fragment_id: deterministicId("frag", renId, "summary"),
            rendition_id: renId,
            version_id: verId,
            work_id: workId,
            anchor: "summary",
            parent_headings: [entry.title],
            sequence_index: idx,
            original_text: text,
            normalized_text: normalizeLegalText(text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "uk_atom_feed_xml",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: entry.officialUrl,
            snapshot_hash: res.snapshot.sha256,
            text_authority: "publisher_summary",
          };
          return {
            work,
            version,
            rendition,
            fragment,
            snapshot: res.snapshot,
            score: Math.max(0.5, scoreTextMatch(query.query, entry.title, entry.summary)),
            snippet: makeSnippet(text),
            temporal_caveat: query.as_of
              ? "Atom search returns index entries; invoke fetch() with as_of for exact point-in-time CLML XML."
              : null,
          };
        });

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
        if (this.mode === "live") {
          warnings.push(
            `UK_LEGISLATION live Atom search failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live UK_LEGISLATION search failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    // Fixture mode: search across DPA 2018 (selected version), HRA 1998 AKN, and Atom feed entries
    const candidates: AdapterSearchItem[] = [];

    const dpaFile = this.selectDpaFixtureFile(query.as_of);
    const dpaFix = loadGlobalFixture(this.sourceId, dpaFile, this.options.fixturesDir);
    const dpaParsed = parseUkClmlXml(dpaFix.text);
    const dpaBundle = buildProvisionBundle(dpaParsed, dpaFix.snapshot, workspaceScope);
    for (const frag of dpaBundle.fragments) {
      const score = scoreTextMatch(query.query, dpaBundle.work.canonical_title, frag.original_text, "ukpga/2018/12");
      if (score > 0) {
        candidates.push({
          work: dpaBundle.work,
          version: dpaBundle.version,
          rendition: dpaBundle.rendition,
          fragment: frag,
          snapshot: dpaFix.snapshot,
          score: score + 0.1,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat:
            dpaParsed.unappliedEffectsCount > 0
              ? `${dpaParsed.unappliedEffectsCount} ukm:UnappliedEffects present in CLML XML.`
              : null,
        });
      }
    }

    const hraFix = loadGlobalFixture(
      this.sourceId,
      "uk_legislation_hra1998_s1.akn.xml",
      this.options.fixturesDir,
    );
    const hraParsed = parseUkAknXml(hraFix.text);
    const hraBundle = buildProvisionBundle(hraParsed, hraFix.snapshot, workspaceScope);
    for (const frag of hraBundle.fragments) {
      const score = scoreTextMatch(query.query, hraBundle.work.canonical_title, frag.original_text, "ukpga/1998/42");
      if (score > 0) {
        candidates.push({
          work: hraBundle.work,
          version: hraBundle.version,
          rendition: hraBundle.rendition,
          fragment: frag,
          snapshot: hraFix.snapshot,
          score: score + 0.1,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat: null,
        });
      }
    }

    const atomFix = loadGlobalFixture(
      this.sourceId,
      "uk_legislation_dpa2018_search.atom.xml",
      this.options.fixturesDir,
    );
    const atomEntries = parseUkAtomFeed(atomFix.text);
    for (const [idx, entry] of atomEntries.entries()) {
      if (entry.identifier === "ukpga/2018/12") continue; // already covered with full CLML text
      const score = scoreTextMatch(query.query, entry.title, entry.summary, entry.identifier);
      if (score > 0) {
        const workId = deterministicId("work", this.sourceId, entry.identifier);
        const isSi = /StatutoryInstrument/i.test(entry.docMainType);
        const work: LegalWork = {
          work_id: workId,
          jurisdiction_id: "uk-national",
          issuing_body: "The National Archives (legislation.gov.uk)",
          document_kind: isSi ? "regulation" : "statute",
          authority_level: isSi ? "secondary_legislation" : "primary_legislation",
          authority_evidence: `UK Atom search entry (${entry.docMainType}) under OGL v3.0.`,
          publisher_identifiers: {
            legislation_id: entry.identifier,
            atom_id: entry.idUri,
            license_url: UK_OGL_V3_URL,
          },
          canonical_title: entry.title,
          original_language: "en",
          workspace_scope: workspaceScope,
          source_id: this.sourceId,
          official_url: entry.officialUrl,
        };
        const verId = deterministicId("ver", workId, entry.updated ?? "made");
        const version: LegalVersion = {
          version_id: verId,
          work_id: workId,
          version_label: entry.updated ? `Updated ${entry.updated.slice(0, 10)}` : "Made",
          publisher_version_id: entry.officialUrl,
          enacted_date: entry.creationDate,
          published_date: entry.published?.slice(0, 10) ?? null,
          effective_from: entry.creationDate,
          effective_to: null,
          decision_date: null,
          observed_at: atomFix.snapshot.retrieved_at,
          temporal_granularity: "day",
          temporal_uncertainty: null,
          status: "in_force",
          status_source: "legislation.gov.uk Atom feed fixture",
          history_mode: "point_in_time_uri",
          is_latest_in_history: true,
          supported_history_range: {
            from: entry.creationDate,
            to: entry.updated?.slice(0, 10) ?? null,
            complete: false,
            note: "Atom feed summary entry; fetch full CLML XML for provision-level text.",
          },
        };
        const renId = deterministicId("ren", verId, "en");
        const rendition: LanguageRendition = {
          rendition_id: renId,
          version_id: verId,
          language: "en",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: entry.xmlUrl ?? entry.officialUrl,
          content_type: "application/atom+xml",
        };
        const text = entry.summary || entry.title;
        const fragment: Fragment = {
          fragment_id: deterministicId("frag", renId, "summary"),
          rendition_id: renId,
          version_id: verId,
          work_id: workId,
          anchor: "summary",
          parent_headings: [entry.title],
          sequence_index: idx,
          original_text: text,
          normalized_text: normalizeLegalText(text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "uk_atom_feed_xml",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: entry.officialUrl,
          snapshot_hash: atomFix.snapshot.sha256,
          text_authority: "publisher_summary",
        };
        candidates.push({
          work,
          version,
          rendition,
          fragment,
          snapshot: atomFix.snapshot,
          score,
          snippet: makeSnippet(text),
          temporal_caveat: null,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: candidates.slice(0, limit),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  private finalizeProvisionFetch(
    parsed: ParsedUkProvision,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    target: ParsedUkFetchTarget,
    rawAnchor: string | undefined,
    warnings: string[],
    fixtureBacked: boolean,
  ): AdapterFetchResult {
    const bundle = buildProvisionBundle(parsed, snapshot, workspaceScope);
    const extentInfo = describeUkTerritorialExtent(parsed.restrictExtent);

    if (extentInfo && extentInfo.excluded.length > 0) {
      warnings.push(
        `UK_LEGISLATION territorial extent (RestrictExtent=${extentInfo.raw}): ${extentInfo.note}`,
      );
    }
    if (parsed.unappliedEffectsCount > 0) {
      warnings.push(
        `UK_LEGISLATION: ${parsed.unappliedEffectsCount} ukm:UnappliedEffect(s) recorded on this provision (prospective, conditional, or pending amendments may not yet be applied in text).`,
      );
    }

    const wantedAnchor = target.subsectionAnchor ?? (rawAnchor && /^section-/i.test(rawAnchor.trim()) ? rawAnchor.trim().toLowerCase() : null);
    if (wantedAnchor && wantedAnchor !== parsed.sectionAnchor.toLowerCase()) {
      const matched = bundle.fragments.filter(
        (f) =>
          f.anchor.toLowerCase() === wantedAnchor ||
          f.anchor.toLowerCase().startsWith(`${wantedAnchor}-`),
      );
      if (matched.length === 0) {
        warnings.push(
          `UK_LEGISLATION anchor "${rawAnchor ?? wantedAnchor}" was not found in ${parsed.shortIdentifier} (${parsed.sectionAnchor}); returning found=false instead of unrelated subsections.`,
        );
        return {
          source_id: this.sourceId,
          found: false,
          work: null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [snapshot],
          warnings,
          fixture_backed: fixtureBacked,
        };
      }
      return {
        source_id: this.sourceId,
        found: true,
        work: bundle.work,
        version: bundle.version,
        renditions: [bundle.rendition],
        fragments: matched,
        snapshots: [snapshot],
        warnings,
        fixture_backed: fixtureBacked,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: [bundle.rendition],
      fragments: bundle.fragments,
      snapshots: [snapshot],
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const pubId = (request.publisher_identifier ?? "").trim();
    const target = parseUkFetchTarget(pubId, request.anchor, request.as_of);

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await fetchWithSnapshot(target.liveUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "application/xml, application/akn+xml" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "Crown Copyright under Open Government Licence v3.0 (OGL v3.0).",
          licenseUrl: UK_OGL_V3_URL,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} (${res.blockReason ?? "fetch failed"})`);
        }
        const parsed = res.bodyText.includes("<akomaNtoso")
          ? parseUkAknXml(res.bodyText)
          : parseUkClmlXml(res.bodyText);
        return this.finalizeProvisionFetch(
          parsed,
          res.snapshot,
          workspaceScope,
          target,
          request.anchor,
          warnings,
          false,
        );
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `UK_LEGISLATION live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [],
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live UK_LEGISLATION fetch failed; fell back to verified Phase 0 fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    // Fixture mode resolution
    const dpaWorkId = deterministicId("work", this.sourceId, "ukpga/2018/12");
    const hraWorkId = deterministicId("work", this.sourceId, "ukpga/1998/42");
    const isHra = request.work_id === hraWorkId || /1998\/42|hra/i.test(pubId);
    const isDpa =
      (!pubId && (!request.work_id || request.work_id === dpaWorkId)) ||
      request.work_id === dpaWorkId ||
      /2018\/12|dpa/i.test(pubId);

    if (!isHra && !isDpa) {
      warnings.push(
        `UK_LEGISLATION fixture mode only bundles DPA 2018 (ukpga/2018/12 s.1) and HRA 1998 (ukpga/1998/42 s.1); "${pubId || request.work_id}" requires live mode.`,
      );
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: true,
      };
    }

    const fixtureFile = isHra
      ? "uk_legislation_hra1998_s1.akn.xml"
      : pubId.includes("/enacted")
        ? "uk_legislation_dpa2018_s1_enacted.clml.xml"
        : pubId.includes("/2018-05-25")
          ? "uk_legislation_dpa2018_s1_pit_20180525.clml.xml"
          : this.selectDpaFixtureFile(request.as_of);

    const fix = loadGlobalFixture(this.sourceId, fixtureFile, this.options.fixturesDir);
    const parsed = fixtureFile.endsWith(".akn.xml")
      ? parseUkAknXml(fix.text)
      : parseUkClmlXml(fix.text);

    return this.finalizeProvisionFetch(
      parsed,
      fix.snapshot,
      workspaceScope,
      target,
      request.anchor,
      warnings,
      true,
    );
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const pubId = request.publisher_identifier ?? "";
    const hraWorkId = deterministicId("work", this.sourceId, "ukpga/1998/42");
    const isHra = request.work_id === hraWorkId || /1998\/42|hra/i.test(pubId);

    if (isHra) {
      const fix = loadGlobalFixture(
        this.sourceId,
        "uk_legislation_hra1998_s1.akn.xml",
        this.options.fixturesDir,
      );
      const parsed = parseUkAknXml(fix.text);
      const bundle = buildProvisionBundle(parsed, fix.snapshot, "public");
      const unsupportedDate = Boolean(
        request.requested_date &&
          parsed.enactedDate &&
          request.requested_date < parsed.enactedDate,
      );
      return {
        source_id: this.sourceId,
        work_id: bundle.work.work_id,
        history_mode: "point_in_time_uri",
        supported_range: bundle.version.supported_history_range,
        unsupported_date_requested: unsupportedDate,
        versions: [bundle.version],
        caveats: unsupportedDate
          ? [`Requested date ${request.requested_date} predates Human Rights Act 1998 enactment (${parsed.enactedDate}).`]
          : ["UK_LEGISLATION supports /enacted and /YYYY-MM-DD point-in-time URIs."],
        fixture_backed: true,
      };
    }

    const files = [
      "uk_legislation_dpa2018_s1_enacted.clml.xml",
      "uk_legislation_dpa2018_s1_pit_20180525.clml.xml",
      "uk_legislation_dpa2018_s1_revised.clml.xml",
    ];
    const versions: LegalVersion[] = [];
    let resolvedWorkId = request.work_id;
    let enactedDate = "2018-05-23";
    let latestValid = "2026-09-30";

    for (const file of files) {
      const fix = loadGlobalFixture(this.sourceId, file, this.options.fixturesDir);
      const parsed = parseUkClmlXml(fix.text);
      const bundle = buildProvisionBundle(parsed, fix.snapshot, "public");
      resolvedWorkId = bundle.work.work_id;
      if (parsed.enactedDate) enactedDate = parsed.enactedDate;
      if (parsed.validDate && parsed.validDate > latestValid) latestValid = parsed.validDate;
      versions.push(bundle.version);
    }

    const unsupportedDate = Boolean(
      request.requested_date && request.requested_date < enactedDate,
    );

    return {
      source_id: this.sourceId,
      work_id: resolvedWorkId,
      history_mode: "point_in_time_uri",
      supported_range: {
        from: enactedDate,
        to: latestValid,
        complete: true,
        note: "DPA 2018 s.1 verified across /enacted, /2018-05-25 point-in-time, and 2026-09-30 revised CLML XML.",
      },
      unsupported_date_requested: unsupportedDate,
      versions,
      caveats: unsupportedDate
        ? [`Requested date ${request.requested_date} predates enactment date ${enactedDate}.`]
        : [
            "CLML metadata includes ukm:UnappliedEffects that may represent prospective or unapplied amendments.",
          ],
      fixture_backed: true,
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
        detail: "Running in deterministic fixture mode using 5 SHA-256 verified UK CLML/AKN/Atom fixtures.",
      };
    }

    try {
      // Year-scoped feed: the broad /all/data.feed title search was observed to exceed 25 s live.
      const res = await fetchWithSnapshot(
        "https://www.legislation.gov.uk/ukpga/2018/data.feed?title=Data+Protection+Act",
        {
          sourceId: this.sourceId,
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          licenseUrl: UK_OGL_V3_URL,
        },
      );
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live Atom feed check returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live UK_LEGISLATION probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
