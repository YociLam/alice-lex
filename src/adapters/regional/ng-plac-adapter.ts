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
  decodeBytesWithCharset,
  deterministicId,
  emptySearchResult,
  errorMessage,
  extractHttpUrls,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  isCallerAbort,
  isValidIsoDate,
  loadRegionalWave2Fixture,
  makeSnippet,
  notFoundFetchResult,
  parseHumanDateToIso,
  resolveMode,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripHtmlTags,
  throwIfAborted,
} from "./regional-wave2-fixtures.js";

export const NG_PLAC_SOURCE_ID = "NG_PLAC_GAZETTES";
export const NG_PLAC_JURISDICTION_ID = "ng-national";
export const NG_PLAC_LFN_BASE = "https://placng.org/lawsofnigeria/";
export const NG_PLAC_POST2002_ACTS_URL = "https://placng.org/i/acts/";
export const NG_PLAC_FAQ_URL = "https://placng.org/lawsofnigeria/faq.php";
/** Per PLAC FAQ, the Laws of the Federation of Nigeria (LFN) 2004 revised edition is frozen as at 2002-12-31. */
export const NG_PLAC_LFN2004_CUTOFF_DATE = "2002-12-31";

export const NG_PLAC_ISSUING_BODY =
  "National Assembly of the Federal Republic of Nigeria (compiled non-officially by Policy and Legal Advocacy Centre — PLAC)";

export const NG_PLAC_ATTRIBUTION_NOTICE =
  "© PLAC 2026 (© Copyright Policy and Legal Advocacy Centre 2026). Non-official NGO secondary compilation of Nigerian federal legislation; NOT an official Federal Gazette publication. No explicit reuse licence located; attribute PLAC and verify official Gazette text before legal reliance.";

export const NG_PLAC_SECONDARY_AUTHORITY_WARNING =
  "Non-official NGO secondary compilation boundary: NG_PLAC_GAZETTES (Policy and Legal Advocacy Centre) is a secondary NGO compilation (text_authority=publisher_summary), NEVER official Federal Gazette text.";

export const NG_PLAC_LFN2004_FREEZE_WARNING =
  `LFN 2004 temporal freeze boundary: per PLAC FAQ (${NG_PLAC_FAQ_URL}), the Laws of the Federation of Nigeria 2004 compilation is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE} and has NOT been consolidated with post-2002 amendments or repeals.`;

const NG_FIXTURE_LFN_HTML = "ng_plac_lfn2004_acts_authentication_act_view2_sn14.html";
const NG_FIXTURE_POST2002_JSON = "ng_plac_post2002_acts_listing_excerpt.json";
const NG_ACTS_AUTH_SN = "14";

// ---------------------------------------------------------------------------
// Validated T120 SourceRecord constant (no source_capability_matrix.json read)
// ---------------------------------------------------------------------------

export function buildNgPlacSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: NG_PLAC_SOURCE_ID,
    name: "Policy and Legal Advocacy Centre (PLAC) — Laws of Nigeria 2004 & Post-2002 Federal Acts Index",
    region: "Africa",
    jurisdiction_id: NG_PLAC_JURISDICTION_ID,
    jurisdiction_label: "Nigeria (National)",
    jurisdiction_scope: "national",
    publisher_kind: "ngo_secondary_compilation",
    publisher_name: "Policy and Legal Advocacy Centre (PLAC)",
    corpus_focus:
      "Non-official NGO secondary compilation of the Laws of the Federation of Nigeria 2004 (HTML view2.php & PDFs, frozen at 2002-12-31) plus post-2002 federal Act PDF index (placng.org/i/acts/)",
    source_url: NG_PLAC_LFN_BASE,
    documentation_url: NG_PLAC_FAQ_URL,
    priority: "P2",
    seed_source: false,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: "data/probes/regional-wave2-probes.json",
    fixture_refs: [
      `data/fixtures/regional-wave2/${NG_FIXTURE_LFN_HTML}`,
      `data/fixtures/regional-wave2/${NG_FIXTURE_POST2002_JSON}`,
    ],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "html_and_post2002_listing_filtering (placng.org/lawsofnigeria/ & placng.org/i/acts/)",
      metadata: "verified (LFN 2004 statute title/commencement/sections and post-2002 Act PDF links)",
      full_text:
        "non_official_secondary_html_and_pdf_links (some LFN 2004 statutes as HTML view2.php?sn=N; most LFN & post-2002 Acts as PDFs)",
      anchors: "section_level_for_lfn_html (s 1..N) and act_pdf_index_level for post-2002 listings",
      languages: ["en"],
      translation_semantics: "English (en) Nigerian federal statutes compiled by PLAC (NGO).",
      history_mode: "as_enacted",
      date_semantics:
        "LFN 2004 entries carry original commencement dates and are frozen as at 2002-12-31; post-2002 Act PDFs carry enactment/upload year with no consolidation or version timeline.",
      legislative_status: "Unverified post-2002 status for LFN 2004 entries (frozen at 2002-12-31).",
      citations: "Historical statutory notes preserved inline (e.g. [Cap. C23. L.N. 139 of 1965.]).",
      freshness_updates: "LFN 2004 static (frozen 2002-12-31); post-2002 Acts page updated through 2026.",
      authentication: "none",
      rights: {
        license_evidence_url: NG_PLAC_FAQ_URL,
        text_rights:
          "Underlying statutes are Nigerian federal legislation; PLAC is a non-official NGO secondary compilation with footer \"© Copyright Policy and Legal Advocacy Centre 2026\" and no explicit reuse licence.",
        database_rights: "PLAC NGO compilation copyright (© PLAC 2026); attribute PLAC and treat strictly as non-official secondary source.",
        editorial_rights: "PLAC HTML formatting, search compendium, and WordPress Act uploads carry © PLAC 2026 attribution.",
        robots_txt_policy:
          "placng.org serves 404 (no robots.txt). gazettes.africa is closed (hard-blocked). nigerialii.org sets Content-Signal ai-input=no, ai-train=no and disallows Claude-User/anthropic-ai (hard-blocked).",
      },
      observed_coverage_dates: {
        from: "1962-01-01",
        to: "2026-11-30",
        note: "LFN 2004 HTML observed (Acts Authentication Act commenced 1962-01-01, frozen as at 2002-12-31); post-2002 Act PDF listing covers through 2026 (2026 Appropriation Act, Electoral Act 2026).",
      },
      tested_doc_types: [
        "statute_index_html",
        "statute_full_text_html(LFN 2004)",
        "statute_pdf(HEAD only)",
        "post_2002_act_pdf_listing",
        "faq_scope_statement",
      ],
      caveats: [
        NG_PLAC_SECONDARY_AUTHORITY_WARNING,
        NG_PLAC_LFN2004_FREEZE_WARNING,
        NG_PLAC_ATTRIBUTION_NOTICE,
        "gazettes.africa has closed and nigerialii.org reserves ai-input=no / disallows AI agents; both hosts are hard-blocked before any fetch.",
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// Hard compliance guard (NEVER request gazettes.africa or nigerialii.org)
// ---------------------------------------------------------------------------

/**
 * Hard compliance guard enforced BEFORE any outbound HTTP call:
 * 1. NEVER request `gazettes.africa` (service closed).
 * 2. NEVER request `nigerialii.org` (`Content-Signal: ai-input=no, ai-train=no` and `Disallow: /` for AI agents).
 */
export function assertNgPlacComplianceAllowed(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ComplianceGuardError(
      NG_PLAC_SOURCE_ID,
      rawUrl,
      `NG_PLAC_GAZETTES compliance guard rejected invalid URL before fetch: "${rawUrl}"`,
    );
  }

  const hostname = parsed.hostname.toLowerCase();

  if (hostname === "gazettes.africa" || hostname.endsWith(".gazettes.africa")) {
    throw new ComplianceGuardError(
      NG_PLAC_SOURCE_ID,
      rawUrl,
      `NG_PLAC_GAZETTES compliance guard blocked "${rawUrl}": gazettes.africa has closed and is NEVER requested (0 outbound calls permitted).`,
    );
  }

  if (hostname === "nigerialii.org" || hostname.endsWith(".nigerialii.org")) {
    throw new ComplianceGuardError(
      NG_PLAC_SOURCE_ID,
      rawUrl,
      `NG_PLAC_GAZETTES compliance guard blocked "${rawUrl}": nigerialii.org declares Content-Signal ai-input=no and disallows AI crawlers in robots.txt (0 outbound calls permitted).`,
    );
  }
}

function assertNoForbiddenUrlsInInput(text: string | undefined): void {
  if (!text) return;
  for (const url of extractHttpUrls(text)) {
    assertNgPlacComplianceAllowed(url);
  }
  if (/(?:^|[\s/])(?:[a-z0-9-]+\.)?(?:gazettes\.africa|nigerialii\.org)\b/i.test(text)) {
    const candidate = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
    assertNgPlacComplianceAllowed(candidate);
  }
}

export function buildPlacView2Url(sn: string): string {
  const cleaned = sn.trim().replace(/^sn=/i, "");
  const url = `${NG_PLAC_LFN_BASE}view2.php?sn=${encodeURIComponent(cleaned)}`;
  assertNgPlacComplianceAllowed(url);
  return url;
}

// ---------------------------------------------------------------------------
// LFN 2004 HTML (`view2.php?sn=<id>`) & Post-2002 Acts (`placng.org/i/acts/`) parsers
// ---------------------------------------------------------------------------

export interface ParsedPlacSection {
  sectionNumber: string;
  anchor: string;
  heading: string;
  text: string;
}

export interface ParsedPlacLfnAct {
  sn: string;
  title: string;
  longTitle: string | null;
  commencementRaw: string | null;
  commencementIso: string | null;
  copyrightNotice: string;
  sections: ParsedPlacSection[];
}

export interface PlacPost2002ActEntry {
  slug: string;
  title: string;
  pdf_url: string;
  anchor_text: string;
  year: string | null;
  upload_month: string | null;
}

function parsePlacCommencementDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Normalize ordinal dates like "1 st January, 1962" -> "1 January 1962"
  const cleaned = raw
    .replace(/(\d+)\s*(?:st|nd|rd|th)\b/gi, "$1")
    .replace(/[\[\],]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return parseHumanDateToIso(cleaned);
}

/**
 * Parse a PLAC LFN 2004 HTML statute page (`view2.php?sn=<id>`).
 * Handles PLAC's mixed section heading markup — both `<ol><li value="N"><strong>Heading</strong></li></ol>`
 * (including implicit `value="1"`) and `<p><strong>N. Heading</strong></p>` (as in s. 3 of `sn=14`).
 */
export function parsePlacLfn2004Html(html: string, sn: string): ParsedPlacLfnAct {
  const titleMatch =
    /<h3>\s*([^<]+?)\s*<\/h3>\s*<p>\s*<div[^>]*class=["'][^"']*region-content/i.exec(html) ??
    /<div\s+id=["']pubs["'][\s\S]*?<h3>([\s\S]*?)<\/h3>/i.exec(html);
  const title = titleMatch?.[1] ? stripHtmlTags(titleMatch[1]) : `LFN 2004 Act (sn=${sn})`;

  const copyrightMatch = /<div\s+id=["']copyright["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const copyrightRaw = copyrightMatch?.[1] ? stripHtmlTags(copyrightMatch[1]) : "";
  const copyrightNotice = copyrightRaw || "© Copyright Policy and Legal Advocacy Centre 2026";

  // Narrow down to the main statute body div if present
  const fieldItemMatch =
    /<div\s+class=["']field-item\s+even["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const bodyHtml = fieldItemMatch?.[1] ?? html;

  // Strip the Arrangement of Sections block before Commencement (or long title)
  const longTitleMatch = /<p>\s*<strong>\s*(An\s+Act[\s\S]*?)<\/strong>\s*<\/p>/i.exec(bodyHtml);
  const longTitle = longTitleMatch?.[1] ? stripHtmlTags(longTitleMatch[1]) : null;

  const commMatch = /\[Commencement\.?\][\s\S]*?\[([^\]]+)\]/i.exec(bodyHtml);
  const commencementRaw = commMatch?.[1] ? stripHtmlTags(commMatch[1]) : null;
  const commencementIso = parsePlacCommencementDate(commencementRaw);

  let sectionsRegion = bodyHtml;
  if (commMatch && commMatch.index !== undefined) {
    sectionsRegion = bodyHtml.slice(commMatch.index + commMatch[0].length);
  } else if (longTitleMatch && longTitleMatch.index !== undefined) {
    sectionsRegion = bodyHtml.slice(longTitleMatch.index + longTitleMatch[0].length);
  }

  // Stop before SUBSIDIARY LEGISLATION footer if present
  const subLegIdx = sectionsRegion.search(/<p>\s*<strong>\s*SUBSIDIARY\s+LEGISLATION/i);
  if (subLegIdx >= 0) {
    sectionsRegion = sectionsRegion.slice(0, subLegIdx);
  }

  // Tokenize top-level `<ol>...</ol>` and `<p>...</p>` blocks in document order
  const blockRe = /<(ol|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const sections: ParsedPlacSection[] = [];
  let current: { sectionNumber: string; heading: string; paragraphs: string[] } | null = null;
  let implicitSectionCounter = 0;

  const flush = () => {
    if (!current) return;
    const text = [
      `${current.sectionNumber}. ${current.heading}`,
      ...current.paragraphs,
    ]
      .filter((p) => p.length > 0)
      .join(" ");
    sections.push({
      sectionNumber: current.sectionNumber,
      anchor: `s ${current.sectionNumber}`,
      heading: current.heading,
      text: text.trim(),
    });
    current = null;
  };

  for (const m of sectionsRegion.matchAll(blockRe)) {
    const tag = (m[1] ?? "").toLowerCase();
    const inner = m[2] ?? "";

    if (tag === "ol") {
      const liMatch = /<li(?:\s+value=["']?(\d+)["']?)?[^>]*>([\s\S]*?)<\/li>/i.exec(inner);
      if (liMatch) {
        flush();
        const explicitNum = liMatch[1];
        const secNum = explicitNum ?? String(implicitSectionCounter + 1);
        implicitSectionCounter = Number.parseInt(secNum, 10) || implicitSectionCounter + 1;
        const heading = stripHtmlTags(liMatch[2] ?? "").replace(/\.+$/, "").trim();
        current = { sectionNumber: secNum, heading, paragraphs: [] };
      }
      continue;
    }

    // Check for `<p><strong>3. Presentations of Bills for assent</strong></p>` style headings
    const pStrongHeading =
      /^\s*<strong>\s*(\d+[A-Z]?)\.\s*([\s\S]*?)<\/strong>\s*$/i.exec(inner);
    if (pStrongHeading?.[1] && pStrongHeading?.[2]) {
      flush();
      const secNum = pStrongHeading[1].trim();
      implicitSectionCounter = Number.parseInt(secNum, 10) || implicitSectionCounter + 1;
      const heading = stripHtmlTags(pStrongHeading[2]).replace(/\.+$/, "").trim();
      current = { sectionNumber: secNum, heading, paragraphs: [] };
      continue;
    }

    const pText = stripHtmlTags(inner);
    if (!pText) continue;
    if (current) {
      current.paragraphs.push(pText);
    }
  }
  flush();

  return {
    sn,
    title,
    longTitle,
    commencementRaw,
    commencementIso,
    copyrightNotice,
    sections,
  };
}

function cleanPost2002Title(anchorText: string): string {
  return anchorText
    .replace(/\s*[→➜➔]\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function derivePost2002Slug(pdfUrl: string): string {
  const filename = pdfUrl.split("/").pop() ?? pdfUrl;
  return filename
    .replace(/\.pdf$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function extractYearFromTextOrUrl(title: string, pdfUrl: string): string | null {
  const titleYear = /\b(20\d{2}|19\d{2})\b/.exec(title)?.[1];
  if (titleYear) return titleYear;
  const uploadYear = /\/uploads\/(20\d{2})\/\d{2}\//.exec(pdfUrl)?.[1];
  return uploadYear ?? null;
}

function extractUploadMonth(pdfUrl: string): string | null {
  const m = /\/uploads\/(20\d{2})\/(\d{2})\//.exec(pdfUrl);
  return m?.[1] && m?.[2] ? `${m[1]}-${m[2]}` : null;
}

/**
 * Parse live WordPress HTML from `https://placng.org/i/acts/` into deduplicated post-2002 Act PDF entries.
 */
export function parsePlacPost2002ActsHtml(html: string): PlacPost2002ActEntry[] {
  const seen = new Set<string>();
  const entries: PlacPost2002ActEntry[] = [];
  const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+\.pdf(?:\?[^"']*)?)["'][^>]*>([\s\S]*?)<\/a>/gi;

  for (const m of html.matchAll(aRe)) {
    const rawHref = m[1] ?? "";
    let resolved: string;
    try {
      resolved = new URL(rawHref, NG_PLAC_POST2002_ACTS_URL).toString();
    } catch {
      continue;
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    const anchorText = stripHtmlTags(m[2] ?? "");
    const title = cleanPost2002Title(anchorText) || derivePost2002Slug(resolved);
    entries.push({
      slug: derivePost2002Slug(resolved),
      title,
      pdf_url: resolved,
      anchor_text: anchorText || title,
      year: extractYearFromTextOrUrl(title, resolved),
      upload_month: extractUploadMonth(resolved),
    });
  }

  return entries;
}

interface NgPost2002FixtureJson {
  distinct_act_pdf_links_on_page: number;
  acts_pdf_links_first_10_in_page_order: Array<{
    pdf_url: string;
    anchor_text: string;
  }>;
}

/** Helper to check if an ISO date strictly exceeds the LFN 2004 freeze date `2002-12-31`. */
export function isAfterLfn2004Cutoff(asOf: string | undefined): boolean {
  return Boolean(asOf && isValidIsoDate(asOf) && asOf > NG_PLAC_LFN2004_CUTOFF_DATE);
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

export class NgPlacAdapter implements SourceAdapter {
  public readonly sourceId = NG_PLAC_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalWave2AdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: RegionalWave2AdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = buildNgPlacSourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        "NG_PLAC_GAZETTES: non-official NGO secondary compilation on placng.org (404 robots.txt; text_authority=publisher_summary; LFN 2004 frozen at 2002-12-31). " +
        "Hard compliance guard blocks gazettes.africa (closed) and nigerialii.org (Content-Signal ai-input=no / robots Disallow). " +
        NG_PLAC_ATTRIBUTION_NOTICE,
    });
  }

  private fixturesOverride(): string | undefined {
    return this.options.regionalWave2FixturesDir ?? this.options.fixturesDir;
  }

  private loadFixtureBundle() {
    const lfnFix = loadRegionalWave2Fixture(
      NG_FIXTURE_LFN_HTML,
      this.options.repoRoot,
      this.fixturesOverride(),
    );
    const postFix = loadRegionalWave2Fixture(
      NG_FIXTURE_POST2002_JSON,
      this.options.repoRoot,
      this.fixturesOverride(),
    );

    const lfnAct = parsePlacLfn2004Html(lfnFix.text, NG_ACTS_AUTH_SN);
    const postJson = postFix.json as NgPost2002FixtureJson;
    const post2002Acts: PlacPost2002ActEntry[] = postJson.acts_pdf_links_first_10_in_page_order.map(
      (entry) => {
        const title = cleanPost2002Title(entry.anchor_text);
        return {
          slug: derivePost2002Slug(entry.pdf_url),
          title,
          pdf_url: entry.pdf_url,
          anchor_text: entry.anchor_text,
          year: extractYearFromTextOrUrl(title, entry.pdf_url),
          upload_month: extractUploadMonth(entry.pdf_url),
        };
      },
    );

    return {
      lfnAct,
      post2002TotalOnPage: postJson.distinct_act_pdf_links_on_page,
      post2002Acts,
      lfnSnapshot: lfnFix.snapshot,
      post2002Snapshot: postFix.snapshot,
    };
  }

  private buildLfnWork(act: ParsedPlacLfnAct, workspaceScope: WorkspaceScope): LegalWork {
    const officialUrl = buildPlacView2Url(act.sn);
    return {
      work_id: deterministicId("work", this.sourceId, `lfn2004-sn-${act.sn}`),
      jurisdiction_id: NG_PLAC_JURISDICTION_ID,
      issuing_body: NG_PLAC_ISSUING_BODY,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        `Non-official NGO secondary compilation by PLAC (LFN 2004 view2.php?sn=${act.sn}, frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE}); ` +
        `NOT an official Federal Gazette text (${act.copyrightNotice}).`,
      publisher_identifiers: {
        plac_lfn_sn: act.sn,
        compilation_edition: "LFN 2004 (frozen 2002-12-31)",
        lfn_cutoff_date: NG_PLAC_LFN2004_CUTOFF_DATE,
        attribution: "© PLAC 2026",
      },
      canonical_title: act.title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: officialUrl,
    };
  }

  private buildLfnVersion(
    workId: string,
    act: ParsedPlacLfnAct,
    observedAt: string,
  ): LegalVersion {
    return {
      version_id: deterministicId("ver", workId, "lfn2004", NG_PLAC_LFN2004_CUTOFF_DATE),
      work_id: workId,
      version_label: `LFN 2004 revised edition (frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE}; non-official PLAC HTML compilation)`,
      publisher_version_id: `lfn2004:sn=${act.sn}@${NG_PLAC_LFN2004_CUTOFF_DATE}`,
      enacted_date: act.commencementIso,
      published_date: NG_PLAC_LFN2004_CUTOFF_DATE,
      effective_from: act.commencementIso,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: act.commencementIso ? "day" : "unknown",
      temporal_uncertainty: `${NG_PLAC_LFN2004_FREEZE_WARNING} ${NG_PLAC_SECONDARY_AUTHORITY_WARNING}`,
      status: "historical",
      status_source: `PLAC LFN 2004 NGO compilation (law frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE} per PLAC FAQ; post-2002 in-force status unverified)`,
      history_mode: "as_enacted",
      is_latest_in_history: false,
      supported_history_range: {
        from: act.commencementIso,
        to: NG_PLAC_LFN2004_CUTOFF_DATE,
        complete: false,
        note: `LFN 2004 compilation is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE}; post-2002 amendments or repeals are NOT included.`,
      },
    };
  }

  private buildLfnFragments(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    act: ParsedPlacLfnAct,
    snapshot: AcquisitionSnapshot,
  ): Fragment[] {
    return act.sections.map((sec, idx) =>
      buildFragment({
        renditionId: rendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: sec.anchor,
        parentHeadings: [
          act.title,
          `LFN 2004 (frozen ${NG_PLAC_LFN2004_CUTOFF_DATE}; non-official PLAC compilation — © PLAC 2026)`,
        ],
        sequenceIndex: idx,
        originalText: sec.text,
        extractionMethod: "ng_plac_lfn2004_html_secondary_compilation",
        officialUrl: work.official_url,
        snapshotHash: snapshot.sha256,
        // HARD AUTHORITY BOUNDARY: NEVER "authoritative_text"!
        textAuthority: "publisher_summary",
        uncertaintyReason: `${NG_PLAC_SECONDARY_AUTHORITY_WARNING} ${NG_PLAC_LFN2004_FREEZE_WARNING}`,
      }),
    );
  }

  private buildPost2002EntryRecords(
    entry: PlacPost2002ActEntry,
    snapshot: AcquisitionSnapshot,
    workspaceScope: WorkspaceScope,
    sequenceIndex: number,
  ) {
    const work: LegalWork = {
      work_id: deterministicId("work", this.sourceId, `post2002-${entry.slug}`),
      jurisdiction_id: NG_PLAC_JURISDICTION_ID,
      issuing_body: NG_PLAC_ISSUING_BODY,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        `Non-official NGO secondary PDF listing on PLAC (${NG_PLAC_POST2002_ACTS_URL}); ` +
        `NOT an official Federal Gazette repository (© PLAC 2026).`,
      publisher_identifiers: {
        plac_act_slug: entry.slug,
        pdf_url: entry.pdf_url,
        ...(entry.year ? { act_year: entry.year } : {}),
        ...(entry.upload_month ? { plac_upload_month: entry.upload_month } : {}),
        attribution: "© PLAC 2026",
      },
      canonical_title: entry.title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: entry.pdf_url,
    };

    const version: LegalVersion = {
      version_id: deterministicId("ver", work.work_id, entry.year ?? entry.upload_month ?? "pdf"),
      work_id: work.work_id,
      version_label: `PLAC post-2002 standalone Act PDF listing (${entry.year ?? "year unknown"}; non-official secondary index)`,
      publisher_version_id: entry.slug,
      enacted_date: entry.year ? `${entry.year}-01-01` : null,
      published_date: entry.upload_month ? `${entry.upload_month}-01` : null,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: entry.year ? "year" : "unknown",
      temporal_uncertainty:
        `Standalone post-2002 Act PDF link listed by PLAC (non-official NGO secondary index; no consolidated version history). ${NG_PLAC_ATTRIBUTION_NOTICE}`,
      status: "unknown",
      status_source: `PLAC WordPress listing (${NG_PLAC_POST2002_ACTS_URL}); consolidated in-force status unverified`,
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: entry.year ? `${entry.year}-01-01` : null,
        to: entry.year ? `${entry.year}-12-31` : null,
        complete: false,
        note: "Standalone post-2002 Act PDF link only; no consolidation or point-in-time history.",
      },
    };

    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "en", "pdf-index"),
      version_id: version.version_id,
      language: "en",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: entry.slug,
      official_url: entry.pdf_url,
      content_type: "application/pdf",
    };

    const fragment = buildFragment({
      renditionId: rendition.rendition_id,
      versionId: version.version_id,
      workId: work.work_id,
      anchor: `act-pdf-${entry.slug}`,
      parentHeadings: [entry.title, "PLAC Post-2002 Federal Acts Listing (Non-Official NGO Index — © PLAC 2026)"],
      sequenceIndex,
      originalText: `${entry.title}. Non-official PLAC PDF upload: ${entry.pdf_url} (© PLAC 2026).`,
      extractionMethod: "ng_plac_post2002_acts_listing_metadata",
      officialUrl: entry.pdf_url,
      snapshotHash: snapshot.sha256,
      // HARD AUTHORITY BOUNDARY: NEVER "authoritative_text"!
      textAuthority: "publisher_summary",
      uncertaintyReason: `${NG_PLAC_SECONDARY_AUTHORITY_WARNING} PDF link metadata only.`,
    });

    return { work, version, rendition, fragment };
  }

  private async liveFetchHtml(
    url: string,
    rightsNote: string,
    signal?: AbortSignal,
  ) {
    throwIfAborted(signal);
    assertNgPlacComplianceAllowed(url);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "text/html" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote,
      licenseUrl: null,
    });
    const html = decodeBytesWithCharset(res.bodyBytes, res.contentType, "utf-8");
    return {
      html,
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
      jurisdictionId: NG_PLAC_JURISDICTION_ID,
      languages: ["en"],
      documentKinds: ["statute"],
    });
    const warnings: string[] = [
      ...filters.warnings,
      NG_PLAC_SECONDARY_AUTHORITY_WARNING,
      NG_PLAC_ATTRIBUTION_NOTICE,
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

    let lfnTemporalCaveat: string | null = null;
    if (query.as_of) {
      if (!isValidIsoDate(query.as_of)) {
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: "as_of must be YYYY-MM-DD.",
        });
      } else if (isAfterLfn2004Cutoff(query.as_of)) {
        lfnTemporalCaveat =
          `Temporal cutoff warning (as_of=${query.as_of}): LFN 2004 is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE} ` +
          `and does NOT reflect any amendments or repeals enacted after ${NG_PLAC_LFN2004_CUTOFF_DATE}.`;
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: lfnTemporalCaveat,
        });
        warnings.push(lfnTemporalCaveat);
      } else {
        lfnTemporalCaveat =
          `LFN 2004 is a single static revised edition frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE} (no intermediate point-in-time archive for as_of=${query.as_of}).`;
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: lfnTemporalCaveat,
        });
      }
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await this.liveFetchHtml(
          NG_PLAC_POST2002_ACTS_URL,
          `PLAC post-2002 federal Acts listing (${NG_PLAC_POST2002_ACTS_URL}). ${NG_PLAC_ATTRIBUTION_NOTICE}`,
          signal,
        );
        if (!res.ok) {
          throw new Error(
            `PLAC post-2002 Acts listing HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
          );
        }
        const acts = parsePlacPost2002ActsHtml(res.html);
        const items: AdapterSearchItem[] = [];
        for (let i = 0; i < acts.length; i++) {
          const entry = acts[i]!;
          const score = scoreTextMatch(
            query.query,
            entry.title,
            entry.slug,
            entry.year ?? "",
            entry.pdf_url,
          );
          if (score <= 0) continue;
          const rec = this.buildPost2002EntryRecords(entry, res.snapshot, workspaceScope, i);
          items.push({
            work: rec.work,
            version: rec.version,
            rendition: rec.rendition,
            fragment: rec.fragment,
            snapshot: res.snapshot,
            score,
            snippet: makeSnippet(rec.fragment.original_text),
            temporal_caveat: query.as_of
              ? `Post-2002 Act PDF listing has no consolidation or point-in-time history for as_of=${query.as_of}.`
              : null,
          });
        }
        items.sort((a, b) => b.score - a.score);
        return {
          source_id: this.sourceId,
          items: items.slice(0, limit),
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`NG_PLAC_GAZETTES live search failed: ${errorMessage(err)}`);
          return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
        }
        warnings.push(
          `NG_PLAC_GAZETTES live search failed; fell back to verified PLAC fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const items: AdapterSearchItem[] = [];

    // 1. Search LFN 2004 HTML sections (Acts Authentication Act sn=14)
    const lfnWork = this.buildLfnWork(bundle.lfnAct, workspaceScope);
    const lfnVersion = this.buildLfnVersion(
      lfnWork.work_id,
      bundle.lfnAct,
      bundle.lfnSnapshot.retrieved_at,
    );
    const lfnRendition: LanguageRendition = {
      rendition_id: deterministicId("ren", lfnVersion.version_id, "en", "lfn2004-html"),
      version_id: lfnVersion.version_id,
      language: "en",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: `sn=${bundle.lfnAct.sn}`,
      official_url: lfnWork.official_url,
      content_type: "text/html; charset=UTF-8",
    };
    const lfnFrags = this.buildLfnFragments(
      lfnWork,
      lfnVersion,
      lfnRendition,
      bundle.lfnAct,
      bundle.lfnSnapshot,
    );

    for (const frag of lfnFrags) {
      const score = scoreTextMatch(
        query.query,
        bundle.lfnAct.title,
        bundle.lfnAct.longTitle ?? "",
        "LFN 2004",
        `sn=${bundle.lfnAct.sn}`,
        frag.anchor,
        frag.original_text,
      );
      if (score <= 0) continue;
      items.push({
        work: lfnWork,
        version: lfnVersion,
        rendition: lfnRendition,
        fragment: frag,
        snapshot: bundle.lfnSnapshot,
        score,
        snippet: makeSnippet(frag.original_text),
        temporal_caveat: lfnTemporalCaveat ?? NG_PLAC_LFN2004_FREEZE_WARNING,
      });
    }

    // 2. Search Post-2002 Act PDF listings
    for (let i = 0; i < bundle.post2002Acts.length; i++) {
      const entry = bundle.post2002Acts[i]!;
      const score = scoreTextMatch(
        query.query,
        entry.title,
        entry.slug,
        entry.year ?? "",
        entry.pdf_url,
      );
      if (score <= 0) continue;
      const rec = this.buildPost2002EntryRecords(
        entry,
        bundle.post2002Snapshot,
        workspaceScope,
        i,
      );
      items.push({
        work: rec.work,
        version: rec.version,
        rendition: rec.rendition,
        fragment: rec.fragment,
        snapshot: bundle.post2002Snapshot,
        score,
        snippet: makeSnippet(rec.fragment.original_text),
        temporal_caveat: query.as_of
          ? `Standalone post-2002 Act PDF listing has no consolidation or point-in-time history for as_of=${query.as_of}.`
          : null,
      });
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

    const warnings: string[] = [
      NG_PLAC_SECONDARY_AUTHORITY_WARNING,
      NG_PLAC_ATTRIBUTION_NOTICE,
    ];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.language && request.language.toLowerCase() !== "en") {
      warnings.push(
        `NG_PLAC_GAZETTES serves English (en) compilation text only; language=${request.language} is unavailable.`,
      );
    }

    const rawId = (request.publisher_identifier ?? NG_ACTS_AUTH_SN).trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        if (/^https?:\/\//i.test(rawId)) {
          assertNgPlacComplianceAllowed(rawId);
        }

        // Handle live post-2002 acts listing URL
        if (/\/i\/acts\/?$/i.test(rawId)) {
          const res = await this.liveFetchHtml(
            rawId,
            `PLAC post-2002 federal Acts listing (${rawId}). ${NG_PLAC_ATTRIBUTION_NOTICE}`,
            signal,
          );
          if (!res.ok) throw new Error(`PLAC acts listing HTTP ${res.status}`);
          const acts = parsePlacPost2002ActsHtml(res.html);
          const first = acts[0];
          if (!first) {
            warnings.push("No Act PDF links found on PLAC post-2002 acts listing page.");
            return notFoundFetchResult(this.sourceId, warnings);
          }
          const rec = this.buildPost2002EntryRecords(first, res.snapshot, workspaceScope, 0);
          return {
            source_id: this.sourceId,
            found: true,
            work: rec.work,
            version: rec.version,
            renditions: [rec.rendition],
            fragments: [rec.fragment],
            snapshots: [res.snapshot],
            warnings,
            fixture_backed: false,
          };
        }

        const snMatch = /[?&]sn=(\d+)/i.exec(rawId) ?? /^(?:sn=)?(\d+)$/i.exec(rawId);
        const sn = snMatch?.[1] ?? NG_ACTS_AUTH_SN;
        const viewUrl = /^https?:\/\//i.test(rawId) ? rawId : buildPlacView2Url(sn);
        assertNgPlacComplianceAllowed(viewUrl);

        if (isAfterLfn2004Cutoff(request.as_of)) {
          warnings.push(
            `Temporal cutoff warning (as_of=${request.as_of}): LFN 2004 is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE}; post-2002 amendments or repeals are NOT reflected.`,
          );
        } else {
          warnings.push(NG_PLAC_LFN2004_FREEZE_WARNING);
        }

        const res = await this.liveFetchHtml(
          viewUrl,
          `PLAC LFN 2004 HTML compilation (${viewUrl}). ${NG_PLAC_ATTRIBUTION_NOTICE}`,
          signal,
        );
        if (!res.ok) {
          throw new Error(
            `PLAC view2.php HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
          );
        }

        const act = parsePlacLfn2004Html(res.html, sn);
        const work = this.buildLfnWork(act, workspaceScope);
        const version = this.buildLfnVersion(work.work_id, act, res.snapshot.retrieved_at);
        const rendition: LanguageRendition = {
          rendition_id: deterministicId("ren", version.version_id, "en", "lfn2004-html"),
          version_id: version.version_id,
          language: "en",
          rendition_kind: "summary_not_authoritative",
          source_rendition_id: `sn=${act.sn}`,
          official_url: work.official_url,
          content_type: "text/html; charset=UTF-8",
        };
        const allFrags = this.buildLfnFragments(work, version, rendition, act, res.snapshot);
        const fragments = filterFragmentsByAnchor(allFrags, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" was not found in PLAC LFN 2004 view2.php?sn=${sn}.`);
        }

        return {
          source_id: this.sourceId,
          found: true,
          work,
          version,
          renditions: [rendition],
          fragments,
          snapshots: [res.snapshot],
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`NG_PLAC_GAZETTES live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `NG_PLAC_GAZETTES live fetch failed; fell back to verified PLAC fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const lfnWork = this.buildLfnWork(bundle.lfnAct, workspaceScope);
    const lfnVersion = this.buildLfnVersion(
      lfnWork.work_id,
      bundle.lfnAct,
      bundle.lfnSnapshot.retrieved_at,
    );

    const isLfnTarget =
      rawId === NG_ACTS_AUTH_SN ||
      rawId.toLowerCase() === "sn=14" ||
      rawId === buildPlacView2Url(NG_ACTS_AUTH_SN) ||
      rawId.toLowerCase() === "acts authentication act" ||
      (request.work_id !== undefined && request.work_id === lfnWork.work_id);

    if (isLfnTarget) {
      if (isAfterLfn2004Cutoff(request.as_of)) {
        warnings.push(
          `Temporal cutoff warning (as_of=${request.as_of}): LFN 2004 is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE}; post-2002 amendments or repeals are NOT reflected.`,
        );
      } else {
        warnings.push(NG_PLAC_LFN2004_FREEZE_WARNING);
      }

      const rendition: LanguageRendition = {
        rendition_id: deterministicId("ren", lfnVersion.version_id, "en", "lfn2004-html"),
        version_id: lfnVersion.version_id,
        language: "en",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: `sn=${bundle.lfnAct.sn}`,
        official_url: lfnWork.official_url,
        content_type: "text/html; charset=UTF-8",
      };
      const allFrags = this.buildLfnFragments(
        lfnWork,
        lfnVersion,
        rendition,
        bundle.lfnAct,
        bundle.lfnSnapshot,
      );
      const fragments = filterFragmentsByAnchor(allFrags, request.anchor);
      if (request.anchor && fragments.length === 0) {
        warnings.push(`Anchor "${request.anchor}" is not present in Acts Authentication Act (ss. 1-6).`);
      }

      return {
        source_id: this.sourceId,
        found: true,
        work: lfnWork,
        version: lfnVersion,
        renditions: [rendition],
        fragments,
        snapshots: [bundle.lfnSnapshot],
        warnings,
        fixture_backed: true,
      };
    }

    // Otherwise check post-2002 Acts fixture entries
    const postIdx = bundle.post2002Acts.findIndex(
      (a) =>
        a.slug === rawId.toLowerCase() ||
        a.pdf_url === rawId ||
        a.title.toLowerCase() === rawId.toLowerCase() ||
        (request.work_id !== undefined &&
          deterministicId("work", this.sourceId, `post2002-${a.slug}`) === request.work_id),
    );
    if (postIdx >= 0) {
      const entry = bundle.post2002Acts[postIdx]!;
      const rec = this.buildPost2002EntryRecords(
        entry,
        bundle.post2002Snapshot,
        workspaceScope,
        postIdx,
      );
      const fragments = filterFragmentsByAnchor([rec.fragment], request.anchor);
      return {
        source_id: this.sourceId,
        found: true,
        work: rec.work,
        version: rec.version,
        renditions: [rec.rendition],
        fragments,
        snapshots: [bundle.post2002Snapshot],
        warnings,
        fixture_backed: true,
      };
    }

    warnings.push(
      `Verified NG_PLAC_GAZETTES fixtures cover LFN 2004 Acts Authentication Act (sn=14) and 10 post-2002 Act PDF links; "${rawId}" requires live mode.`,
    );
    return notFoundFetchResult(this.sourceId, warnings, true);
  }

  public async history(
    request: AdapterHistoryRequest,
    signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(request.publisher_identifier);
    assertNoForbiddenUrlsInInput(request.work_id);

    const bundle = this.loadFixtureBundle();
    const lfnWork = this.buildLfnWork(bundle.lfnAct, "public");
    const lfnVersion = this.buildLfnVersion(
      lfnWork.work_id,
      bundle.lfnAct,
      bundle.lfnSnapshot.retrieved_at,
    );

    const caveats: string[] = [
      NG_PLAC_LFN2004_FREEZE_WARNING,
      NG_PLAC_SECONDARY_AUTHORITY_WARNING,
      NG_PLAC_ATTRIBUTION_NOTICE,
    ];

    let unsupportedDateRequested = false;
    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD ISO date.`);
      } else if (isAfterLfn2004Cutoff(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(
          `Temporal cutoff warning (requested_date=${request.requested_date}): LFN 2004 is frozen as at ${NG_PLAC_LFN2004_CUTOFF_DATE} and does NOT reflect post-2002 amendments or repeals.`,
        );
      } else if (request.requested_date !== NG_PLAC_LFN2004_CUTOFF_DATE) {
        unsupportedDateRequested = true;
        caveats.push(
          `LFN 2004 provides only the static revised edition as at ${NG_PLAC_LFN2004_CUTOFF_DATE}; earlier point-in-time versions (requested_date=${request.requested_date}) are not archived.`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: request.work_id || lfnWork.work_id,
      history_mode: "as_enacted",
      supported_range: lfnVersion.supported_history_range,
      unsupported_date_requested: unsupportedDateRequested,
      versions: [lfnVersion],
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
          `Deterministic fixture mode over 2 SHA-256-verified PLAC NGO fixtures ` +
          `(LFN 2004 Acts Authentication Act sn=14 with ${bundle.lfnAct.sections.length} sections frozen at ${NG_PLAC_LFN2004_CUTOFF_DATE} + ${bundle.post2002Acts.length} post-2002 Act PDF links; © PLAC 2026).`,
      };
    }

    try {
      const res = await this.liveFetchHtml(
        NG_PLAC_LFN_BASE,
        `Health check on PLAC LFN 2004 index. ${NG_PLAC_ATTRIBUTION_NOTICE}`,
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `PLAC LFN 2004 index returned HTTP ${res.status}.`,
      };
    } catch (err) {
      if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `NG_PLAC_GAZETTES live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
