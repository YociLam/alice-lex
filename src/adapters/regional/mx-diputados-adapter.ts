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
  resolveMode,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripHtmlTags,
  throwIfAborted,
} from "./regional-wave2-fixtures.js";

export const MX_DIPUTADOS_SOURCE_ID = "MX_DIPUTADOS_DOF";
export const MX_DIPUTADOS_JURISDICTION_ID = "mx-federal";
export const MX_DIPUTADOS_BASE = "https://www.diputados.gob.mx/LeyesBiblio/";
export const MX_DIPUTADOS_INDEX_URL = "https://www.diputados.gob.mx/LeyesBiblio/index.htm";
export const MX_DIPUTADOS_ISSUING_BODY =
  "Congreso de la Unión (published by Cámara de Diputados — LeyesBiblio; Diario Oficial de la Federación)";

export const MX_DIPUTADOS_ATTRIBUTION_NOTE =
  "Official Mexican federal legislation index and reform-history metadata from Cámara de Diputados (LeyesBiblio) citing Diario Oficial de la Federación (DOF) dates. " +
  "No site licence page was located on LeyesBiblio during T120 probes; Mexican Ley Federal del Derecho de Autor (LFDA) art. 14 excludes official legal texts from copyright protection (note for legal review, not a verified reuse licence).";

export const MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT =
  "MX_DIPUTADOS_DOF operates in partial_revisions mode: Cámara de Diputados provides current consolidated text links (PDF/DOC) plus a per-law reform decree history list (ref/*.htm), NOT full point-in-time statutory text. Historical as_of text cannot be reconstructed from this source.";

const MX_FIXTURE_INDEX = "mx_diputados_leyesbiblio_index_excerpt.json";
const MX_FIXTURE_LFT_REFORM = "mx_diputados_lft_reform_history_excerpt.json";

const DISALLOWED_DOF_PATHS = [
  "/nota_detalle.php",
  "/nota_to_doc.php",
  "/copias_cert.php",
] as const;

// ---------------------------------------------------------------------------
// Validated T120 SourceRecord constant (no source_capability_matrix.json read)
// ---------------------------------------------------------------------------

export function buildMxDiputadosSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: MX_DIPUTADOS_SOURCE_ID,
    name: "Cámara de Diputados — Leyes Federales Vigentes (LeyesBiblio) & DOF Metadata",
    region: "Latin America & Caribbean",
    jurisdiction_id: MX_DIPUTADOS_JURISDICTION_ID,
    jurisdiction_label: "Mexico (Federal)",
    jurisdiction_scope: "national",
    publisher_kind: "official_parliamentary_repository",
    publisher_name: "Cámara de Diputados del H. Congreso de la Unión (México)",
    corpus_focus:
      "Mexican federal legislation in force (321 federal laws index, consolidated PDF/DOC links, and per-law DOF reform decree histories)",
    source_url: MX_DIPUTADOS_INDEX_URL,
    documentation_url: MX_DIPUTADOS_BASE,
    priority: "P1",
    seed_source: false,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: "data/probes/regional-wave2-probes.json",
    fixture_refs: [
      `data/fixtures/regional-wave2/${MX_FIXTURE_INDEX}`,
      `data/fixtures/regional-wave2/${MX_FIXTURE_LFT_REFORM}`,
    ],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "html_index_table_filtering (321 federal laws on LeyesBiblio/index.htm)",
      metadata: "verified (title, original DOF publication date, last reform DOF date, status flags, PDF/DOC/ref links)",
      full_text: "pdf_and_doc_links_only (HEAD verified on pdf/LFT.pdf; HTML pages carry index and reform decree history metadata)",
      anchors: "metadata_and_decree_level (index rows and numbered reform decrees in ref/*.htm)",
      languages: ["es"],
      translation_semantics: "Original Spanish (es) federal legislation metadata only; no translations served.",
      history_mode: "partial_revisions",
      date_semantics: "Original DOF publication date and latest reform DOF publication date (plus SCJN notification dates when applicable).",
      legislative_status: "Active in-force index with explicit row flags (e.g. Nueva reforma, scheduled abrogation notices).",
      citations: "DOF publication dates and numbered reform decree entries on ref/*.htm.",
      freshness_updates: "Actively maintained (index Last-Modified observed 2026-12-19).",
      authentication: "none",
      rights: {
        license_evidence_url: MX_DIPUTADOS_BASE,
        text_rights:
          "No explicit site licence located on LeyesBiblio. Mexican LFDA art. 14 excludes official legal texts from copyright (legal review note, not a verified licence).",
        database_rights: "Unverified; polite read-only metadata access with Cámara de Diputados / DOF attribution.",
        editorial_rights: "Cámara de Diputados compilation index and reform history tables; attribute Cámara de Diputados.",
        robots_txt_policy:
          "www.diputados.gob.mx serves 404 (no robots.txt). dof.gob.mx robots.txt disallows /nota_detalle.php?, /nota_to_doc.php?, /copias_cert.php? (hard-blocked); www.dof.gob.mx has TLS cert hostname mismatch (hard-blocked, TLS verification never disabled).",
      },
      observed_coverage_dates: {
        from: "1889-10-07",
        to: "2026-10-07",
        note: "Observed federal laws in force from Código de Comercio (DOF 07/10/1889) through CPEUM last reform (DOF 07/10/2026) and LFT last reform (DOF 14/05/2026).",
      },
      tested_doc_types: [
        "federal_law_index_html",
        "reform_history_html",
        "consolidated_text_pdf(HEAD only)",
      ],
      caveats: [
        MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT,
        "Live HTML is ISO-8859-1 encoded table markup (no structured JSON/XML API).",
        "DOF gazette detail pages (dof.gob.mx/nota_detalle.php?) are robots-disallowed and hard-blocked before any fetch.",
        "www.dof.gob.mx presents an invalid TLS certificate altname; TLS verification is never disabled.",
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// Hard compliance guard (dof.gob.mx robots.txt + TLS verification boundary)
// ---------------------------------------------------------------------------

/**
 * Hard compliance guard enforced BEFORE any outbound HTTP call:
 * 1. NEVER request `dof.gob.mx/nota_detalle.php?` (or `/nota_to_doc.php`, `/copias_cert.php`)
 *    which are explicitly disallowed by `dof.gob.mx/robots.txt`.
 * 2. NEVER request `www.dof.gob.mx` (invalid TLS certificate altname; verification is NEVER disabled).
 */
export function assertMxComplianceAllowed(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ComplianceGuardError(
      MX_DIPUTADOS_SOURCE_ID,
      rawUrl,
      `MX_DIPUTADOS_DOF compliance guard rejected invalid URL before fetch: "${rawUrl}"`,
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (hostname === "www.dof.gob.mx") {
    throw new ComplianceGuardError(
      MX_DIPUTADOS_SOURCE_ID,
      rawUrl,
      `MX_DIPUTADOS_DOF compliance guard blocked "${rawUrl}": www.dof.gob.mx fails TLS certificate hostname verification (ERR_TLS_CERT_ALTNAME_INVALID) and TLS verification is NEVER disabled.`,
    );
  }

  if (hostname === "dof.gob.mx" || hostname.endsWith(".dof.gob.mx")) {
    for (const disallowed of DISALLOWED_DOF_PATHS) {
      if (pathname === disallowed || pathname.startsWith(`${disallowed}/`)) {
        throw new ComplianceGuardError(
          MX_DIPUTADOS_SOURCE_ID,
          rawUrl,
          `MX_DIPUTADOS_DOF compliance guard blocked "${rawUrl}": dof.gob.mx robots.txt explicitly disallows ${disallowed}? (0 outbound calls permitted).`,
        );
      }
    }
  }
}

function assertNoForbiddenUrlsInInput(text: string | undefined): void {
  if (!text) return;
  for (const url of extractHttpUrls(text)) {
    assertMxComplianceAllowed(url);
  }
  if (/(?:^|[\s/])(?:www\.)?dof\.gob\.mx\/(?:nota_detalle|nota_to_doc|copias_cert)\.php/i.test(text)) {
    const candidate = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
    assertMxComplianceAllowed(candidate);
  }
}

// ---------------------------------------------------------------------------
// Date parsing, row-flag normalization & ISO-8859-1 HTML parsers
// ---------------------------------------------------------------------------

const ES_MONTHS: Record<string, string> = {
  enero: "01",
  ene: "01",
  febrero: "02",
  feb: "02",
  marzo: "03",
  mar: "03",
  abril: "04",
  abr: "04",
  mayo: "05",
  may: "05",
  junio: "06",
  jun: "06",
  julio: "07",
  jul: "07",
  agosto: "08",
  ago: "08",
  septiembre: "09",
  setiembre: "09",
  sep: "09",
  set: "09",
  octubre: "10",
  oct: "10",
  noviembre: "11",
  nov: "11",
  diciembre: "12",
  dic: "12",
};

/**
 * Parse Mexican DOF / Spanish legal dates into ISO `YYYY-MM-DD`:
 * - `"DOF 05/02/1917"` -> `"1917-02-05"`
 * - `"DOF 01-04-1970"` -> `"1970-04-01"`
 * - `"Notificación 17/06/2025 Sentencia SCJN"` -> `"2025-06-17"`
 * - `"14 de mayo de 2026"` -> `"2026-05-14"`
 */
export function parseMxDofDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  if (iso?.[1]) return iso[1];

  const dmy = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/.exec(raw);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }

  const esLong = /\b(\d{1,2})\s+de\s+([A-Za-zÁÉÍÓÚáéíóúñÑ]+)\s+de\s+(\d{4})\b/i.exec(raw);
  if (esLong?.[1] && esLong[2] && esLong[3]) {
    const month = ES_MONTHS[esLong[2].toLowerCase()];
    if (month) {
      return `${esLong[3]}-${month}-${esLong[1].padStart(2, "0")}`;
    }
  }
  return null;
}

export interface MxNormalizedRowFlags {
  raw: string | null;
  has_new_reform: boolean;
  abrogation_scheduled: boolean;
  abrogation_deadline: string | null;
  abrogation_notice: string | null;
}

/**
 * Normalize Cámara de Diputados row flags such as `"Nueva reforma"` or
 * `"( Abrogado en un plazo que no exceda del 01/04/2027 )"`.
 */
export function normalizeMxRowFlags(rawFlag: string | null | undefined): MxNormalizedRowFlags {
  const cleaned = rawFlag ? rawFlag.replace(/\s+/g, " ").trim() : "";
  if (!cleaned) {
    return {
      raw: null,
      has_new_reform: false,
      abrogation_scheduled: false,
      abrogation_deadline: null,
      abrogation_notice: null,
    };
  }
  const hasNewReform = /\bnueva\s+reforma\b/i.test(cleaned);
  const abrogationScheduled = /\babrogad[oa]\b/i.test(cleaned);
  const abrogationDeadline = abrogationScheduled ? parseMxDofDate(cleaned) : null;
  const abrogationNotice = abrogationScheduled
    ? cleaned.replace(/^\(\s*|\s*\)$/g, "").trim()
    : null;

  return {
    raw: cleaned,
    has_new_reform: hasNewReform,
    abrogation_scheduled: abrogationScheduled,
    abrogation_deadline: abrogationDeadline,
    abrogation_notice: abrogationNotice,
  };
}

export interface MxLawIndexRow {
  row_number: string;
  slug: string;
  title: string;
  original_publication: string;
  original_publication_iso: string | null;
  last_reform: string | null;
  last_reform_iso: string | null;
  row_flags: MxNormalizedRowFlags;
  reform_history_page: string | null;
  pdf_url: string | null;
  doc_url: string | null;
}

export interface MxReformDecreeEntry {
  decree_number: number;
  title: string;
  dof_date: string;
  dof_date_iso: string | null;
}

export interface MxReformHistoryRecord {
  slug: string;
  law_title: string;
  original_publication: string | null;
  original_publication_iso: string | null;
  last_reform_published_dof: string | null;
  last_reform_iso: string | null;
  reform_decree_count_listed: number;
  decrees: MxReformDecreeEntry[];
}

function resolveDiputadosHref(href: string, baseUrl: string = MX_DIPUTADOS_BASE): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.toLowerCase().startsWith("javascript:")) {
    return null;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

export function deriveMxLawSlug(row: {
  reform_history_page?: string | null;
  pdf_url?: string | null;
  row_number: string;
}): string {
  const refMatch = row.reform_history_page
    ? /\/ref\/([^/.?#]+)\.htm/i.exec(row.reform_history_page)
    : null;
  if (refMatch?.[1]) return refMatch[1].toLowerCase();

  const pdfMatch = row.pdf_url ? /\/pdf\/([^/.?#]+)\.pdf/i.exec(row.pdf_url) : null;
  if (pdfMatch?.[1]) return pdfMatch[1].toLowerCase();

  return `row-${row.row_number}`;
}

/**
 * Parse live ISO-8859-1 decoded HTML from `https://www.diputados.gob.mx/LeyesBiblio/index.htm`
 * into normalized federal law index rows preserving `pdf_url`, `doc_url`, `reform_history_page`,
 * and normalized row flags (`Nueva reforma`, scheduled abrogation notices).
 */
export function parseMxLeyesBiblioIndexHtml(html: string): MxLawIndexRow[] {
  const rows: MxLawIndexRow[] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;

  for (const trMatch of html.matchAll(trRe)) {
    const trBody = trMatch[1] ?? "";
    const cells = [...trBody.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1] ?? "");
    if (cells.length < 3) continue;

    const firstCellText = stripHtmlTags(cells[0] ?? "");
    const rowNumMatch = /^\s*(\d{1,4})\b/.exec(firstCellText);
    if (!rowNumMatch?.[1]) continue;
    const rowNumber = rowNumMatch[1].padStart(3, "0");

    let reformHistoryPage: string | null = null;
    let pdfUrl: string | null = null;
    let docUrl: string | null = null;

    for (const hrefMatch of trBody.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
      const resolved = resolveDiputadosHref(hrefMatch[1] ?? "");
      if (!resolved) continue;
      if (/\/LeyesBiblio\/ref\/[^/]+\.htm/i.test(resolved) && !reformHistoryPage) {
        reformHistoryPage = resolved;
      } else if (/\/LeyesBiblio\/pdf\/[^/]+\.pdf/i.test(resolved) && !pdfUrl) {
        pdfUrl = resolved;
      } else if (/\/LeyesBiblio\/doc\/[^/]+\.docx?$/i.test(resolved) && !docUrl) {
        docUrl = resolved;
      }
    }

    if (!pdfUrl && !reformHistoryPage) continue;

    const titleCellHtml = cells[1] ?? "";
    const anchorTitle = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(titleCellHtml)?.[1];
    const fullTitleCellText = stripHtmlTags(titleCellHtml);
    let title = anchorTitle ? stripHtmlTags(anchorTitle) : fullTitleCellText;

    // Extract flag text either from remainder of title cell or dedicated cells
    const flagPieces: string[] = [];
    const abrogationMatch = /\(\s*Abrogad[oa][^)]*\)/i.exec(fullTitleCellText);
    if (abrogationMatch?.[0]) {
      flagPieces.push(abrogationMatch[0]);
      title = title.replace(abrogationMatch[0], "").trim();
    }
    const rowPlainText = cells.map((c) => stripHtmlTags(c)).join(" ");
    if (/\bNueva\s+reforma\b/i.test(rowPlainText)) {
      flagPieces.push("Nueva reforma");
      title = title.replace(/\bNueva\s+reforma\b/gi, "").trim();
    }

    const datesCellTexts = cells.slice(2).map((c) => stripHtmlTags(c));
    let originalPublication = "";
    let lastReform: string | null = null;

    for (const cellText of datesCellTexts) {
      if (!cellText) continue;
      const dofMatches = [
        ...cellText.matchAll(
          /(?:DOF\s+\d{1,2}[/-]\d{1,2}[/-]\d{4}|Notificaci[oó]n\s+\d{1,2}[/-]\d{1,2}[/-]\d{4}[^|;]*)/gi,
        ),
      ];
      for (const dm of dofMatches) {
        const value = dm[0].trim();
        if (!originalPublication) {
          originalPublication = value;
        } else if (!lastReform) {
          lastReform = value;
        }
      }
      if (!originalPublication && /\d{1,2}[/-]\d{1,2}[/-]\d{4}/.test(cellText)) {
        originalPublication = cellText;
      } else if (originalPublication && !lastReform && /\d{1,2}[/-]\d{1,2}[/-]\d{4}/.test(cellText)) {
        lastReform = cellText;
      }
    }

    const normalizedFlags = normalizeMxRowFlags(flagPieces.join(" ") || null);
    const slug = deriveMxLawSlug({
      reform_history_page: reformHistoryPage,
      pdf_url: pdfUrl,
      row_number: rowNumber,
    });

    rows.push({
      row_number: rowNumber,
      slug,
      title: title || fullTitleCellText,
      original_publication: originalPublication || "DOF (unknown)",
      original_publication_iso: parseMxDofDate(originalPublication),
      last_reform: lastReform,
      last_reform_iso: parseMxDofDate(lastReform),
      row_flags: normalizedFlags,
      reform_history_page: reformHistoryPage,
      pdf_url: pdfUrl,
      doc_url: docUrl,
    });
  }

  return rows;
}

/**
 * Parse live ISO-8859-1 decoded HTML from `https://www.diputados.gob.mx/LeyesBiblio/ref/<slug>.htm`.
 */
export function parseMxReformHistoryHtml(html: string, slug: string): MxReformHistoryRecord {
  const plain = stripHtmlTags(html);

  const headingMatch =
    /<(?:h1|h2|h3|title)\b[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|title)>/i.exec(html)?.[1];
  const headingText = headingMatch ? stripHtmlTags(headingMatch) : "";
  const lawTitle =
    headingText && !/^c[aá]mara de diputados$/i.test(headingText)
      ? headingText.replace(/^Reformas\s+a\s+la\s+/i, "").trim()
      : slug.toUpperCase();

  const lastReformMatch =
    /[ÚU]ltima\s+reforma\s+publicada\s+DOF\s+([^.;<\n]+)/i.exec(plain) ??
    /[ÚU]ltima\s+reforma[^:]*:\s*([^.;<\n]+)/i.exec(plain);
  const lastReformPublishedDof = lastReformMatch?.[1]?.trim() ?? null;

  const origMatch =
    /(?:Nueva\s+Ley\s+publicada\s+en\s+el\s+)?DOF\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i.exec(plain);
  const originalPublication = origMatch?.[1] ? `DOF ${origMatch[1]}` : null;

  const decrees: MxReformDecreeEntry[] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  for (const trMatch of html.matchAll(trRe)) {
    const cells = [...(trMatch[1] ?? "").matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      stripHtmlTags(m[1] ?? ""),
    );
    if (cells.length < 2) continue;
    const numMatch = /^\s*(\d{1,4})\s*\.?\s*$/.exec(cells[0] ?? "");
    if (!numMatch?.[1]) continue;
    const decreeNumber = Number.parseInt(numMatch[1], 10);
    const restText = cells.slice(1).join(" ");
    const dofMatch = /(?:DOF\s+)?(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i.exec(restText);
    const dofDate = dofMatch?.[1] ? `DOF ${dofMatch[1]}` : "DOF (unknown)";
    const titleCell =
      cells
        .slice(1)
        .find((c) => /DECRETO/i.test(c) || c.length > 20)
        ?.trim() ?? restText.trim();
    decrees.push({
      decree_number: decreeNumber,
      title: titleCell,
      dof_date: dofDate,
      dof_date_iso: parseMxDofDate(dofDate),
    });
  }

  decrees.sort((a, b) => b.decree_number - a.decree_number);
  const maxDecree = decrees[0]?.decree_number ?? decrees.length;

  return {
    slug: slug.toLowerCase(),
    law_title: lawTitle,
    original_publication: originalPublication,
    original_publication_iso: parseMxDofDate(originalPublication),
    last_reform_published_dof: lastReformPublishedDof,
    last_reform_iso:
      parseMxDofDate(lastReformPublishedDof) ?? decrees[0]?.dof_date_iso ?? null,
    reform_decree_count_listed: Math.max(decrees.length, maxDecree),
    decrees,
  };
}

// ---------------------------------------------------------------------------
// Fixture JSON shapes
// ---------------------------------------------------------------------------

interface RawMxIndexRowFixture {
  row_number: string;
  title: string;
  original_publication: string;
  row_flags: string | null;
  last_reform: string | null;
  reform_history_page: string | null;
  pdf_url: string | null;
  doc_url: string | null;
}

interface MxIndexExcerptFixture {
  http_last_modified: string;
  law_rows_with_pdf_link: number;
  rows_first_5: RawMxIndexRowFixture[];
  row_ley_federal_del_trabajo: RawMxIndexRowFixture;
}

interface MxLftReformHistoryFixture {
  law_title: string;
  last_reform_published_dof: string;
  original_publication: string;
  reform_decree_count_listed: number;
  most_recent_reform_decrees_first_3: Array<{
    decree_number: number;
    title: string;
    dof_date: string;
  }>;
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

export class MxDiputadosAdapter implements SourceAdapter {
  public readonly sourceId = MX_DIPUTADOS_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalWave2AdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: RegionalWave2AdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = buildMxDiputadosSourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        "MX_DIPUTADOS_DOF: zero-auth ISO-8859-1 HTML on www.diputados.gob.mx/LeyesBiblio/ (404 robots.txt). " +
        "Hard compliance guard blocks dof.gob.mx/nota_detalle.php? (robots Disallow) and www.dof.gob.mx (TLS cert mismatch; verification never disabled). " +
        MX_DIPUTADOS_ATTRIBUTION_NOTE,
    });
  }

  private fixturesOverride(): string | undefined {
    return this.options.regionalWave2FixturesDir ?? this.options.fixturesDir;
  }

  private normalizeFixtureRow(raw: RawMxIndexRowFixture): MxLawIndexRow {
    const slug = deriveMxLawSlug({
      reform_history_page: raw.reform_history_page,
      pdf_url: raw.pdf_url,
      row_number: raw.row_number,
    });
    return {
      row_number: raw.row_number,
      slug,
      title: raw.title,
      original_publication: raw.original_publication,
      original_publication_iso: parseMxDofDate(raw.original_publication),
      last_reform: raw.last_reform,
      last_reform_iso: parseMxDofDate(raw.last_reform),
      row_flags: normalizeMxRowFlags(raw.row_flags),
      reform_history_page: raw.reform_history_page,
      pdf_url: raw.pdf_url,
      doc_url: raw.doc_url,
    };
  }

  private loadFixtureBundle() {
    const indexFix = loadRegionalWave2Fixture(
      MX_FIXTURE_INDEX,
      this.options.repoRoot,
      this.fixturesOverride(),
    );
    const lftFix = loadRegionalWave2Fixture(
      MX_FIXTURE_LFT_REFORM,
      this.options.repoRoot,
      this.fixturesOverride(),
    );

    const indexJson = indexFix.json as MxIndexExcerptFixture;
    const rows: MxLawIndexRow[] = [
      ...indexJson.rows_first_5.map((r) => this.normalizeFixtureRow(r)),
      this.normalizeFixtureRow(indexJson.row_ley_federal_del_trabajo),
    ];

    const lftJson = lftFix.json as MxLftReformHistoryFixture;
    const lftHistory: MxReformHistoryRecord = {
      slug: "lft",
      law_title: lftJson.law_title,
      original_publication: lftJson.original_publication,
      original_publication_iso: parseMxDofDate(lftJson.original_publication),
      last_reform_published_dof: lftJson.last_reform_published_dof,
      last_reform_iso: parseMxDofDate(lftJson.last_reform_published_dof),
      reform_decree_count_listed: lftJson.reform_decree_count_listed,
      decrees: lftJson.most_recent_reform_decrees_first_3.map((d) => ({
        decree_number: d.decree_number,
        title: d.title,
        dof_date: d.dof_date,
        dof_date_iso: parseMxDofDate(d.dof_date),
      })),
    };

    return {
      totalLawsInForce: indexJson.law_rows_with_pdf_link,
      httpLastModified: indexJson.http_last_modified,
      rows,
      lftHistory,
      indexSnapshot: indexFix.snapshot,
      lftSnapshot: lftFix.snapshot,
    };
  }

  private buildWork(row: MxLawIndexRow, workspaceScope: WorkspaceScope): LegalWork {
    const isConstitution =
      row.slug === "cpeum" || /CONSTITUCI[OÓ]N\s+Pol[ií]tica/i.test(row.title);
    const ids: Record<string, string> = {
      leyesbiblio_row: row.row_number,
      leyesbiblio_slug: row.slug,
      original_publication: row.original_publication,
    };
    if (row.last_reform) ids.last_reform = row.last_reform;
    if (row.pdf_url) ids.pdf_url = row.pdf_url;
    if (row.doc_url) ids.doc_url = row.doc_url;
    if (row.reform_history_page) ids.reform_history_page = row.reform_history_page;
    if (row.row_flags.raw) ids.row_flags = row.row_flags.raw;
    if (row.row_flags.has_new_reform) ids.has_new_reform = "true";
    if (row.row_flags.abrogation_scheduled) ids.abrogation_scheduled = "true";
    if (row.row_flags.abrogation_deadline) ids.abrogation_deadline = row.row_flags.abrogation_deadline;

    return {
      work_id: deterministicId("work", this.sourceId, row.slug),
      jurisdiction_id: MX_DIPUTADOS_JURISDICTION_ID,
      issuing_body: MX_DIPUTADOS_ISSUING_BODY,
      document_kind: isConstitution ? "constitution" : "statute",
      authority_level: isConstitution ? "constitutional" : "primary_legislation",
      authority_evidence:
        `Cámara de Diputados LeyesBiblio federal law index row ${row.row_number} (${row.original_publication}` +
        `${row.last_reform ? `, latest ${row.last_reform}` : ""}).`,
      publisher_identifiers: ids,
      canonical_title: row.title,
      original_language: "es",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: row.reform_history_page ?? row.pdf_url ?? MX_DIPUTADOS_INDEX_URL,
    };
  }

  private buildVersion(
    workId: string,
    row: MxLawIndexRow,
    observedAt: string,
    decreeCount?: number,
  ): LegalVersion {
    const versionDate = row.last_reform_iso ?? row.original_publication_iso ?? "current";
    const flagNotes: string[] = [];
    if (row.row_flags.has_new_reform) flagNotes.push("Flag: Nueva reforma");
    if (row.row_flags.abrogation_scheduled) {
      flagNotes.push(
        `Scheduled abrogation: ${row.row_flags.abrogation_notice ?? row.row_flags.raw ?? "pending"}`,
      );
    }

    const labelParts = [
      `LeyesBiblio row ${row.row_number}`,
      row.last_reform ? `last reform ${row.last_reform}` : `original ${row.original_publication}`,
      decreeCount !== undefined ? `(${decreeCount} reform decrees listed)` : null,
      flagNotes.length > 0 ? `[${flagNotes.join("; ")}]` : null,
    ].filter(Boolean);

    return {
      version_id: deterministicId("ver", workId, versionDate),
      work_id: workId,
      version_label: labelParts.join(" — "),
      publisher_version_id: `${row.slug}@${versionDate}`,
      enacted_date: row.original_publication_iso,
      published_date: row.original_publication_iso,
      effective_from: row.last_reform_iso ?? row.original_publication_iso,
      effective_to: row.row_flags.abrogation_deadline,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: row.last_reform_iso || row.original_publication_iso ? "day" : "unknown",
      temporal_uncertainty:
        `${MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT}` +
        (flagNotes.length > 0 ? ` ${flagNotes.join("; ")}.` : ""),
      status: "in_force",
      status_source:
        `Cámara de Diputados Leyes Federales Vigentes index row ${row.row_number}` +
        (row.row_flags.raw ? ` (row_flags="${row.row_flags.raw}")` : ""),
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: row.original_publication_iso,
        to: row.last_reform_iso ?? row.original_publication_iso,
        complete: false,
        note:
          "Cámara de Diputados provides current consolidated PDF/DOC links plus a decree history list (ref/*.htm), NOT full point-in-time statutory text.",
      },
    };
  }

  private buildIndexFragment(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    row: MxLawIndexRow,
    snapshot: AcquisitionSnapshot,
    sequenceIndex: number,
  ): Fragment {
    const parts = [
      `${row.title} (Row ${row.row_number}).`,
      `Original publication: ${row.original_publication}.`,
      row.last_reform ? `Last reform: ${row.last_reform}.` : null,
      row.row_flags.raw ? `Flags: ${row.row_flags.raw}.` : null,
      row.pdf_url ? `Consolidated PDF: ${row.pdf_url}.` : null,
      row.doc_url ? `Consolidated DOC: ${row.doc_url}.` : null,
      row.reform_history_page ? `Reform history: ${row.reform_history_page}.` : null,
    ].filter(Boolean);

    return buildFragment({
      renditionId: rendition.rendition_id,
      versionId: version.version_id,
      workId: work.work_id,
      anchor: `index-row-${row.row_number}`,
      parentHeadings: [row.title, `LeyesBiblio Row ${row.row_number}`],
      sequenceIndex,
      originalText: parts.join(" "),
      extractionMethod: "mx_diputados_leyesbiblio_index_metadata",
      officialUrl: work.official_url,
      snapshotHash: snapshot.sha256,
      textAuthority: "publisher_summary",
      uncertaintyReason:
        "Index metadata and consolidated PDF/DOC links only; statutory article text resides in linked PDF/DOC files and no point-in-time text is available.",
    });
  }

  private buildDecreeFragments(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    history: MxReformHistoryRecord,
    snapshot: AcquisitionSnapshot,
    startIndex: number,
  ): Fragment[] {
    return history.decrees.map((decree, idx) =>
      buildFragment({
        renditionId: rendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: `decree-${decree.decree_number}`,
        parentHeadings: [
          history.law_title,
          `Reform History (${history.reform_decree_count_listed} decrees listed)`,
        ],
        sequenceIndex: startIndex + idx,
        originalText: `Reform Decree #${decree.decree_number} (${decree.dof_date}): ${decree.title}`,
        extractionMethod: "mx_diputados_reform_history_metadata",
        officialUrl: work.official_url,
        snapshotHash: snapshot.sha256,
        textAuthority: "publisher_summary",
        uncertaintyReason:
          "Decree summary entry from Cámara de Diputados ref/*.htm; DOF nota_detalle.php is robots-disallowed and full point-in-time statutory text is unavailable.",
      }),
    );
  }

  private async liveFetchHtml(
    url: string,
    rightsNote: string,
    signal?: AbortSignal,
  ): Promise<{ html: string; snapshot: AcquisitionSnapshot; status: number; elapsedMs: number; ok: boolean; accessBlocked: boolean; blockReason: string | null }> {
    throwIfAborted(signal);
    assertMxComplianceAllowed(url);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "text/html" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote,
      licenseUrl: null,
    });
    const html = decodeBytesWithCharset(res.bodyBytes, res.contentType, "iso-8859-1");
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
      jurisdictionId: MX_DIPUTADOS_JURISDICTION_ID,
      languages: ["es"],
      documentKinds: ["constitution", "statute"],
    });
    const warnings: string[] = [...filters.warnings, MX_DIPUTADOS_ATTRIBUTION_NOTE];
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
        reason: `${MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT} Requested as_of=${query.as_of}.`,
      });
      temporalCaveat = `Unsupported point-in-time query as_of=${query.as_of}: ${MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT}`;
      warnings.push(temporalCaveat);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await this.liveFetchHtml(
          MX_DIPUTADOS_INDEX_URL,
          `Cámara de Diputados LeyesBiblio federal law index (ISO-8859-1). ${MX_DIPUTADOS_ATTRIBUTION_NOTE}`,
          signal,
        );
        if (!res.ok) {
          throw new Error(
            `LeyesBiblio index HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
          );
        }
        const parsedRows = parseMxLeyesBiblioIndexHtml(res.html);
        const items: AdapterSearchItem[] = [];
        for (let i = 0; i < parsedRows.length; i++) {
          const row = parsedRows[i]!;
          const score = scoreTextMatch(
            query.query,
            row.title,
            row.slug,
            row.row_number,
            row.original_publication,
            row.last_reform ?? "",
            row.row_flags.raw ?? "",
          );
          if (score <= 0) continue;
          const work = this.buildWork(row, workspaceScope);
          const version = this.buildVersion(work.work_id, row, res.snapshot.retrieved_at);
          const rendition: LanguageRendition = {
            rendition_id: deterministicId("ren", version.version_id, "es", "index-metadata"),
            version_id: version.version_id,
            language: "es",
            rendition_kind: "summary_not_authoritative",
            source_rendition_id: row.slug,
            official_url: work.official_url,
            content_type: "text/html; charset=ISO-8859-1",
          };
          const fragment = this.buildIndexFragment(work, version, rendition, row, res.snapshot, i);
          items.push({
            work,
            version,
            rendition,
            fragment,
            snapshot: res.snapshot,
            score,
            snippet: makeSnippet(fragment.original_text),
            temporal_caveat: temporalCaveat,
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
          warnings.push(`MX_DIPUTADOS_DOF live index search failed: ${errorMessage(err)}`);
          return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
        }
        warnings.push(
          `MX_DIPUTADOS_DOF live search failed; fell back to verified LeyesBiblio fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const items: AdapterSearchItem[] = [];

    for (let i = 0; i < bundle.rows.length; i++) {
      const row = bundle.rows[i]!;
      const work = this.buildWork(row, workspaceScope);
      if (
        query.document_kinds &&
        query.document_kinds.length > 0 &&
        !query.document_kinds.includes(work.document_kind)
      ) {
        continue;
      }

      const isLft = row.slug === "lft";
      const version = this.buildVersion(
        work.work_id,
        row,
        bundle.indexSnapshot.retrieved_at,
        isLft ? bundle.lftHistory.reform_decree_count_listed : undefined,
      );
      const rendition: LanguageRendition = {
        rendition_id: deterministicId("ren", version.version_id, "es", "index-metadata"),
        version_id: version.version_id,
        language: "es",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: row.slug,
        official_url: work.official_url,
        content_type: "text/html; charset=ISO-8859-1",
      };

      const indexFrag = this.buildIndexFragment(
        work,
        version,
        rendition,
        row,
        bundle.indexSnapshot,
        i,
      );
      const rowScore = scoreTextMatch(
        query.query,
        row.title,
        row.slug,
        row.row_number,
        row.original_publication,
        row.last_reform ?? "",
        row.row_flags.raw ?? "",
        indexFrag.original_text,
      );
      if (rowScore > 0) {
        items.push({
          work,
          version,
          rendition,
          fragment: indexFrag,
          snapshot: bundle.indexSnapshot,
          score: rowScore,
          snippet: makeSnippet(indexFrag.original_text),
          temporal_caveat: temporalCaveat,
        });
      }

      if (isLft) {
        const decreeFrags = this.buildDecreeFragments(
          work,
          version,
          rendition,
          bundle.lftHistory,
          bundle.lftSnapshot,
          1,
        );
        for (const df of decreeFrags) {
          const dScore = scoreTextMatch(
            query.query,
            bundle.lftHistory.law_title,
            "LFT",
            df.anchor,
            df.original_text,
          );
          if (dScore <= 0) continue;
          items.push({
            work,
            version,
            rendition,
            fragment: df,
            snapshot: bundle.lftSnapshot,
            score: dScore * 0.95,
            snippet: makeSnippet(df.original_text),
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

    const warnings: string[] = [MX_DIPUTADOS_ATTRIBUTION_NOTE];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.language && request.language.toLowerCase() !== "es") {
      warnings.push(
        `MX_DIPUTADOS_DOF serves Spanish (es) legislation metadata only; language=${request.language} is unavailable.`,
      );
    }
    if (request.as_of) {
      warnings.push(
        `Unsupported point-in-time query as_of=${request.as_of}: ${MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT}`,
      );
    }

    const rawId = (request.publisher_identifier ?? "lft").trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const directUrl = /^https?:\/\//i.test(rawId) ? rawId : null;
        if (directUrl) {
          assertMxComplianceAllowed(directUrl);
        }

        const slug = directUrl
          ? deriveMxLawSlug({
              reform_history_page: directUrl,
              pdf_url: directUrl,
              row_number: "000",
            })
          : rawId.toLowerCase().replace(/^ref\//i, "").replace(/\.htm$/i, "");

        const indexRes = await this.liveFetchHtml(
          MX_DIPUTADOS_INDEX_URL,
          `Cámara de Diputados LeyesBiblio index (ISO-8859-1). ${MX_DIPUTADOS_ATTRIBUTION_NOTE}`,
          signal,
        );
        if (!indexRes.ok) {
          throw new Error(`LeyesBiblio index HTTP ${indexRes.status}`);
        }
        const rows = parseMxLeyesBiblioIndexHtml(indexRes.html);
        const matchedRow = rows.find(
          (r) =>
            r.slug === slug ||
            r.row_number === rawId.padStart(3, "0") ||
            deterministicId("work", this.sourceId, r.slug) === request.work_id,
        );

        const refUrl =
          (directUrl && /\/ref\/[^/]+\.htm/i.test(directUrl) ? directUrl : null) ??
          matchedRow?.reform_history_page ??
          `${MX_DIPUTADOS_BASE}ref/${encodeURIComponent(slug)}.htm`;
        assertMxComplianceAllowed(refUrl);

        const snapshots: AcquisitionSnapshot[] = [indexRes.snapshot];
        let reformHistory: MxReformHistoryRecord | null = null;
        let reformSnapshot: AcquisitionSnapshot | null = null;

        try {
          const refRes = await this.liveFetchHtml(
            refUrl,
            `Cámara de Diputados reform history page ${refUrl} (ISO-8859-1). ${MX_DIPUTADOS_ATTRIBUTION_NOTE}`,
            signal,
          );
          if (refRes.ok) {
            reformHistory = parseMxReformHistoryHtml(refRes.html, matchedRow?.slug ?? slug);
            reformSnapshot = refRes.snapshot;
            snapshots.push(refRes.snapshot);
          }
        } catch (refErr) {
          if (refErr instanceof ComplianceGuardError || isCallerAbort(signal)) throw refErr;
          warnings.push(`Reform history fetch skipped/failed for ${refUrl}: ${errorMessage(refErr)}`);
        }

        const effectiveRow: MxLawIndexRow | null =
          matchedRow ??
          (reformHistory
            ? {
                row_number: "000",
                slug: reformHistory.slug,
                title: reformHistory.law_title,
                original_publication: reformHistory.original_publication ?? "DOF (unknown)",
                original_publication_iso: reformHistory.original_publication_iso,
                last_reform: reformHistory.last_reform_published_dof,
                last_reform_iso: reformHistory.last_reform_iso,
                row_flags: normalizeMxRowFlags(null),
                reform_history_page: refUrl,
                pdf_url: null,
                doc_url: null,
              }
            : null);

        if (!effectiveRow) {
          warnings.push(`No LeyesBiblio entry matched "${rawId}".`);
          return notFoundFetchResult(this.sourceId, warnings);
        }

        const work = this.buildWork(effectiveRow, workspaceScope);
        const version = this.buildVersion(
          work.work_id,
          effectiveRow,
          (reformSnapshot ?? indexRes.snapshot).retrieved_at,
          reformHistory?.reform_decree_count_listed,
        );
        const rendition: LanguageRendition = {
          rendition_id: deterministicId("ren", version.version_id, "es", "metadata"),
          version_id: version.version_id,
          language: "es",
          rendition_kind: "summary_not_authoritative",
          source_rendition_id: effectiveRow.slug,
          official_url: work.official_url,
          content_type: "text/html; charset=ISO-8859-1",
        };
        const allFragments: Fragment[] = [
          this.buildIndexFragment(work, version, rendition, effectiveRow, indexRes.snapshot, 0),
        ];
        if (reformHistory && reformSnapshot) {
          allFragments.push(
            ...this.buildDecreeFragments(
              work,
              version,
              rendition,
              reformHistory,
              reformSnapshot,
              allFragments.length,
            ),
          );
        }
        const fragments = filterFragmentsByAnchor(allFragments, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" not found in MX_DIPUTADOS_DOF metadata.`);
        }
        return {
          source_id: this.sourceId,
          found: true,
          work,
          version,
          renditions: [rendition],
          fragments,
          snapshots,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`MX_DIPUTADOS_DOF live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `MX_DIPUTADOS_DOF live fetch failed; fell back to verified LeyesBiblio fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle();
    const idLower = rawId.toLowerCase();
    const row = bundle.rows.find(
      (r) =>
        r.slug === idLower ||
        r.row_number === rawId.padStart(3, "0") ||
        r.pdf_url?.toLowerCase() === idLower ||
        r.reform_history_page?.toLowerCase() === idLower ||
        (request.work_id !== undefined &&
          deterministicId("work", this.sourceId, r.slug) === request.work_id),
    );

    if (!row) {
      warnings.push(
        `Verified MX_DIPUTADOS_DOF fixtures cover rows 001-005 (cpeum, ccf, ccom, cjm, cfpc) and row 173 (lft); identifier "${rawId}" requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const isLft = row.slug === "lft";
    const work = this.buildWork(row, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      row,
      isLft ? bundle.lftSnapshot.retrieved_at : bundle.indexSnapshot.retrieved_at,
      isLft ? bundle.lftHistory.reform_decree_count_listed : undefined,
    );
    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "es", "metadata"),
      version_id: version.version_id,
      language: "es",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: row.slug,
      official_url: work.official_url,
      content_type: "text/html; charset=ISO-8859-1",
    };

    const allFragments: Fragment[] = [
      this.buildIndexFragment(work, version, rendition, row, bundle.indexSnapshot, 0),
    ];
    const snapshots: AcquisitionSnapshot[] = [bundle.indexSnapshot];
    if (isLft) {
      allFragments.push(
        ...this.buildDecreeFragments(
          work,
          version,
          rendition,
          bundle.lftHistory,
          bundle.lftSnapshot,
          1,
        ),
      );
      snapshots.push(bundle.lftSnapshot);
    }

    const fragments = filterFragmentsByAnchor(allFragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not present in verified MX_DIPUTADOS_DOF fixtures.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work,
      version,
      renditions: [rendition],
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

    const caveats: string[] = [MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT, MX_DIPUTADOS_ATTRIBUTION_NOTE];
    const bundle = this.loadFixtureBundle();
    const slug = (request.publisher_identifier ?? "lft").trim().toLowerCase();

    let historyRec: MxReformHistoryRecord = bundle.lftHistory;
    let observedAt = bundle.lftSnapshot.retrieved_at;
    let fixtureBacked = true;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const refUrl = /^https?:\/\//i.test(slug)
          ? slug
          : `${MX_DIPUTADOS_BASE}ref/${encodeURIComponent(slug)}.htm`;
        const res = await this.liveFetchHtml(
          refUrl,
          `Cámara de Diputados reform history page ${refUrl}. ${MX_DIPUTADOS_ATTRIBUTION_NOTE}`,
          signal,
        );
        if (!res.ok) throw new Error(`Reform history HTTP ${res.status}`);
        historyRec = parseMxReformHistoryHtml(res.html, slug);
        observedAt = res.snapshot.retrieved_at;
        fixtureBacked = false;
      } catch (err) {
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          caveats.push(`MX_DIPUTADOS_DOF live history fetch failed: ${errorMessage(err)}`);
          return {
            source_id: this.sourceId,
            work_id: request.work_id,
            history_mode: "partial_revisions",
            supported_range: {
              from: null,
              to: null,
              complete: false,
              note: "Live reform history unavailable.",
            },
            unsupported_date_requested: Boolean(request.requested_date),
            versions: [],
            caveats,
            fixture_backed: false,
          };
        }
        caveats.push(
          `MX_DIPUTADOS_DOF live history failed; fell back to verified LFT reform history fixture (${errorMessage(err)}).`,
        );
      }
    }

    const workId = request.work_id || deterministicId("work", this.sourceId, historyRec.slug);
    const supportedRange: LegalVersion["supported_history_range"] = {
      from: historyRec.original_publication_iso,
      to: historyRec.last_reform_iso,
      complete: false,
      note:
        `${historyRec.law_title}: ${historyRec.reform_decree_count_listed} reform decrees listed ` +
        `(${historyRec.original_publication ?? "unknown"} to ${historyRec.last_reform_published_dof ?? "unknown"}). ` +
        "Decree metadata list only — NO full point-in-time statutory text is served.",
    };

    const versions: LegalVersion[] = historyRec.decrees.map((decree, idx) => ({
      version_id: deterministicId(
        "ver",
        workId,
        `decree-${decree.decree_number}`,
        decree.dof_date_iso ?? "unknown",
      ),
      work_id: workId,
      version_label: `Reform Decree #${decree.decree_number} (${decree.dof_date}): ${makeSnippet(decree.title, 120)}`,
      publisher_version_id: `${historyRec.slug}#decree-${decree.decree_number}`,
      enacted_date: historyRec.original_publication_iso,
      published_date: decree.dof_date_iso,
      effective_from: decree.dof_date_iso,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: decree.dof_date_iso ? "day" : "unknown",
      temporal_uncertainty: MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT,
      status: idx === 0 ? "in_force" : "amended",
      status_source: `Cámara de Diputados ref/${historyRec.slug}.htm decree #${decree.decree_number} (${decree.dof_date})`,
      history_mode: "partial_revisions",
      is_latest_in_history: idx === 0,
      supported_history_range: supportedRange,
    }));

    let unsupportedDateRequested = false;
    if (request.requested_date) {
      unsupportedDateRequested = true;
      if (!isValidIsoDate(request.requested_date)) {
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD ISO date.`);
      } else {
        caveats.push(
          `Point-in-time text for requested_date=${request.requested_date} is unsupported: ${MX_DIPUTADOS_PARTIAL_HISTORY_CAVEAT}`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: workId,
      history_mode: "partial_revisions",
      supported_range: supportedRange,
      unsupported_date_requested: unsupportedDateRequested,
      versions,
      caveats,
      fixture_backed: fixtureBacked,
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
          `Deterministic fixture mode over 2 SHA-256-verified LeyesBiblio fixtures ` +
          `(${bundle.totalLawsInForce} federal laws in force; LFT with ${bundle.lftHistory.reform_decree_count_listed} reform decrees).`,
      };
    }

    try {
      const res = await this.liveFetchHtml(
        MX_DIPUTADOS_INDEX_URL,
        `Health check on Cámara de Diputados LeyesBiblio index. ${MX_DIPUTADOS_ATTRIBUTION_NOTE}`,
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `Cámara de Diputados LeyesBiblio index returned HTTP ${res.status}.`,
      };
    } catch (err) {
      if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `MX_DIPUTADOS_DOF live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
