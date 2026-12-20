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
  PolitePacer,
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
  hostOf,
  isCallerAbort,
  isValidIsoDate,
  loadRegionalWave2Fixture,
  makeSnippet,
  notFoundFetchResult,
  resolveMode,
  resolveWorkspaceScope,
  sanitizeSnapshotUrls,
  scoreTextMatch,
  stripHtmlTags,
  throwIfAborted,
} from "./regional-wave2-fixtures.js";

export const AR_INFOLEG_SOURCE_ID = "AR_INFOLEG";
export const AR_INFOLEG_JURISDICTION_ID = "ar-national";
export const AR_INFOLEG_BASE = "https://servicios.infoleg.gob.ar/infolegInternet/";
export const AR_ARGENTINA_NORMATIVA_BASE = "https://www.argentina.gob.ar/normativa";
export const AR_INFOLEG_AVISO_LEGAL_URL = "https://www.argentina.gob.ar/normativa/aviso-legal";
/** robots.txt on www.argentina.gob.ar: `User-agent: * Crawl-delay: 10`. */
export const AR_ARGENTINA_GOB_CRAWL_DELAY_MS = 10_000;

export const AR_INFOLEG_ISSUING_BODY =
  "Honorable Congreso de la Nación Argentina (published by InfoLEG — Ministerio de Justicia)";

export const AR_INFOLEG_NON_AUTHENTIC_WARNING =
  "Non-authentic consolidated text boundary: per InfoLEG Aviso legal (https://www.argentina.gob.ar/normativa/aviso-legal; Decretos 659/1947 and 207/2016), ONLY Boletín Oficial texts are authentic; InfoLEG disclaims the accuracy of consolidated/updated texts (texact.htm).";

export const AR_INFOLEG_LICENSE_CAVEAT =
  "No verified open reuse licence: InfoLEG Aviso legal is an authenticity disclaimer only and InfoLEG pages state \"Copyright 2005 Ministerio de Justicia\". Do NOT claim an open licence from unrendered HTML comments on argentina.gob.ar; confirm reuse terms before bulk ingestion.";

const AR_FIXTURE_VERNORMA = "ar_infoleg_ley_25326_vernorma_64790.html";
const AR_FIXTURE_TEXACT = "ar_infoleg_ley_25326_texact_art1_excerpt.json";
const AR_LEY_25326_INFOLEG_ID = "64790";

const DISALLOWED_ARGENTINA_PATH_PREFIXES = [
  "/buscar",
  "/search",
  "/servicios",
  "/tramitar",
  "/sites/default/files/infoleg",
] as const;

// ---------------------------------------------------------------------------
// Validated T120 SourceRecord constant (no source_capability_matrix.json read)
// ---------------------------------------------------------------------------

export function buildArInfolegSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: AR_INFOLEG_SOURCE_ID,
    name: "InfoLEG — Información Legislativa y Documental (Argentina)",
    region: "Latin America & Caribbean",
    jurisdiction_id: AR_INFOLEG_JURISDICTION_ID,
    jurisdiction_label: "Argentina (National)",
    jurisdiction_scope: "national",
    publisher_kind: "official_ministry_repository",
    publisher_name: "Ministerio de Justicia de la Nación Argentina (InfoLEG)",
    corpus_focus:
      "Argentine national legislation summaries (Boletín Oficial citations), original text (norma.htm), non-authentic consolidated text (texact.htm), and bidirectional modification links (verVinculos.do)",
    source_url: AR_INFOLEG_BASE,
    documentation_url: AR_ARGENTINA_NORMATIVA_BASE,
    priority: "P1",
    seed_source: false,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: "data/probes/regional-wave2-probes.json",
    fixture_refs: [
      `data/fixtures/regional-wave2/${AR_FIXTURE_VERNORMA}`,
      `data/fixtures/regional-wave2/${AR_FIXTURE_TEXACT}`,
    ],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "infoleg_id_resolution (verNorma.do?id=<id>); argentina.gob.ar /buscar and /search are robots-disallowed",
      metadata: "verified (sanction date, Boletín Oficial date/number/page, summary, modifies/modified-by counts)",
      full_text: "original_and_non_authentic_consolidated_html (norma.htm + texact.htm; windows-1252 / iso-8859-1)",
      anchors: "article_level (ARTICULO N° parsed from texact.htm / norma.htm)",
      languages: ["es"],
      translation_semantics: "Original Spanish (es) national legislation only; no translations served.",
      history_mode: "partial_revisions",
      date_semantics: "Sanction date and Boletín Oficial publication date/number/page; no dated point-in-time consolidated snapshots.",
      legislative_status: "Norm summary plus bidirectional modification links (verVinculos.do modo=1/2).",
      citations: "Boletín Oficial citation and bidirectional norm modification links.",
      freshness_updates: "Maintained by Ministerio de Justicia (InfoLEG).",
      authentication: "none",
      rights: {
        license_evidence_url: AR_INFOLEG_AVISO_LEGAL_URL,
        text_rights:
          "Aviso legal is an authenticity disclaimer only (Boletín Oficial is authentic; consolidated texts disclaimed). No verified open reuse licence; unrendered HTML comment on argentina.gob.ar is NOT relied upon.",
        database_rights: "InfoLEG footer states \"Copyright 2005 Ministerio de Justicia\"; confirm reuse terms before bulk ingestion.",
        editorial_rights: "InfoLEG summaries, consolidated compilations (texact.htm), and modification links carry Ministerio de Justicia editorial attribution.",
        robots_txt_policy:
          "www.argentina.gob.ar enforces Crawl-delay: 10 and Disallow: /buscar, /search, /servicios, /tramitar, /sites/default/files/infoleg/, /*.pdf$, /*.doc$ (all hard-blocked). servicios.infoleg.gob.ar serves 404 (no robots.txt).",
      },
      observed_coverage_dates: {
        from: "2000-10-04",
        to: "2026-12-20",
        note: "Observed Ley 25.326 (sanctioned 2000-10-04, Boletín Oficial 2000-11-02 No. 29517 p. 1) with 4 norms modified and 145 modifying norms.",
      },
      tested_doc_types: [
        "norm_summary_html",
        "consolidated_text_html",
        "legal_notice",
        "portal_landing",
      ],
      caveats: [
        AR_INFOLEG_NON_AUTHENTIC_WARNING,
        AR_INFOLEG_LICENSE_CAVEAT,
        "Legacy Apache-Coyote server injects ;jsessionid=... into verVinculos.do links; stripped deterministically from all normalized/returned URLs.",
        "Mixed encodings: verNorma.do uses ISO-8859-1 with HTML entities; texact.htm uses Windows-1252.",
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// URL normalization (;jsessionid stripping) & hard robots.txt guard
// ---------------------------------------------------------------------------

/**
 * Strip Java/Apache-Coyote `;jsessionid=...` path parameters (and query parameter if present)
 * so all returned URLs and deterministic IDs are 100% session-independent.
 */
export function stripJSessionId(rawUrl: string): string {
  const withoutMatrixParam = rawUrl.replace(/;jsessionid=[^?#/;]*/gi, "");
  try {
    const parsed = new URL(withoutMatrixParam);
    parsed.pathname = parsed.pathname.replace(/;jsessionid=[^/;]*/gi, "");
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (key.toLowerCase() === "jsessionid") {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return withoutMatrixParam.replace(/([?&])jsessionid=[^&]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

export function isArgentinaGobHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "argentina.gob.ar" || lower.endsWith(".argentina.gob.ar");
}

/**
 * Hard robots.txt guard enforced BEFORE any outbound HTTP call or pacer wait:
 * On `argentina.gob.ar` / `www.argentina.gob.ar`, blocks:
 * - `/*.pdf$` and `/*.doc$`
 * - `/buscar`, `/search`, `/servicios`, `/tramitar`, `/sites/default/files/infoleg/`
 */
export function assertArInfolegRobotsAllowed(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ComplianceGuardError(
      AR_INFOLEG_SOURCE_ID,
      rawUrl,
      `AR_INFOLEG compliance guard rejected invalid URL before fetch: "${rawUrl}"`,
    );
  }

  if (!isArgentinaGobHost(parsed.hostname)) {
    return;
  }

  const pathname = parsed.pathname.toLowerCase();

  if (pathname.endsWith(".pdf") || pathname.endsWith(".doc")) {
    throw new ComplianceGuardError(
      AR_INFOLEG_SOURCE_ID,
      rawUrl,
      `AR_INFOLEG robots.txt guard blocked "${rawUrl}": www.argentina.gob.ar disallows /*.pdf$ and /*.doc$ (0 outbound calls permitted).`,
    );
  }

  for (const prefix of DISALLOWED_ARGENTINA_PATH_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      throw new ComplianceGuardError(
        AR_INFOLEG_SOURCE_ID,
        rawUrl,
        `AR_INFOLEG robots.txt guard blocked "${rawUrl}": www.argentina.gob.ar disallows "${prefix}" (0 outbound calls permitted).`,
      );
    }
  }
}

function assertNoForbiddenUrlsInInput(text: string | undefined): void {
  if (!text) return;
  for (const url of extractHttpUrls(text)) {
    assertArInfolegRobotsAllowed(url);
  }
  if (/(?:^|[\s/])(?:www\.)?argentina\.gob\.ar\/(?:buscar|search|servicios|tramitar|sites\/default\/files\/infoleg|[^\s]*\.(?:pdf|doc))/i.test(text)) {
    const candidate = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
    assertArInfolegRobotsAllowed(candidate);
  }
}

export function buildInfolegVerNormaUrl(infolegId: string): string {
  const cleaned = infolegId.trim().replace(/^id=/i, "");
  return `${AR_INFOLEG_BASE}verNorma.do?id=${encodeURIComponent(cleaned)}`;
}

// ---------------------------------------------------------------------------
// Date & HTML parsers (verNorma.do ISO-8859-1 & texact.htm Windows-1252)
// ---------------------------------------------------------------------------

const AR_MONTHS: Record<string, string> = {
  ene: "01",
  enero: "01",
  feb: "02",
  febrero: "02",
  mar: "03",
  marzo: "03",
  abr: "04",
  abril: "04",
  may: "05",
  mayo: "05",
  jun: "06",
  junio: "06",
  jul: "07",
  julio: "07",
  ago: "08",
  agosto: "08",
  sep: "09",
  set: "09",
  septiembre: "09",
  setiembre: "09",
  oct: "10",
  octubre: "10",
  nov: "11",
  noviembre: "11",
  dic: "12",
  diciembre: "12",
};

/**
 * Parse Argentine InfoLEG dates into ISO `YYYY-MM-DD`:
 * - `"04-oct-2000"` -> `"2000-10-04"`
 * - `"02-nov-2000"` -> `"2000-11-02"`
 * - `"Octubre 4 de 2000"` -> `"2000-10-04"`
 * - `"04/10/2000"` -> `"2000-10-04"`
 */
export function parseArInfolegDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  if (iso?.[1]) return iso[1];

  const dMonY = /\b(\d{1,2})-([A-Za-z]+)-(\d{4})\b/i.exec(raw);
  if (dMonY?.[1] && dMonY[2] && dMonY[3]) {
    const month = AR_MONTHS[dMonY[2].toLowerCase()];
    if (month) return `${dMonY[3]}-${month}-${dMonY[1].padStart(2, "0")}`;
  }

  const monDY = /\b([A-Za-z]+)\s+(\d{1,2})\s+de\s+(\d{4})\b/i.exec(raw);
  if (monDY?.[1] && monDY[2] && monDY[3]) {
    const month = AR_MONTHS[monDY[1].toLowerCase()];
    if (month) return `${monDY[3]}-${month}-${monDY[2].padStart(2, "0")}`;
  }

  const dmy = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(raw);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }

  return null;
}

export interface ParsedArInfolegVerNorma {
  infolegId: string;
  normKind: string;
  normNumber: string;
  formattedNormLabel: string;
  issuingBody: string;
  sanctionDateRaw: string | null;
  sanctionDateIso: string | null;
  subjectTag: string | null;
  heading: string | null;
  boletinOficialDateRaw: string | null;
  boletinOficialDateIso: string | null;
  boletinOficialNumber: string | null;
  boletinOficialPage: string | null;
  resumen: string | null;
  normaUrl: string | null;
  texactUrl: string | null;
  modifiesUrl: string | null;
  modifiesCount: number | null;
  modifiedByUrl: string | null;
  modifiedByCount: number | null;
}

function resolveInfolegUrl(href: string): string | null {
  const cleaned = href.replace(/&amp;/g, "&").trim();
  if (!cleaned) return null;
  try {
    const resolved = cleaned.startsWith("//")
      ? `https:${cleaned}`
      : new URL(cleaned, AR_INFOLEG_BASE).toString();
    return stripJSessionId(resolved);
  } catch {
    return null;
  }
}

function formatArgentineLawNumber(num: string): string {
  const digits = num.replace(/\D/g, "");
  if (digits.length === 5) {
    return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  }
  return num.trim();
}

/**
 * Parse InfoLEG `verNorma.do?id=<id>` HTML (ISO-8859-1 decoded).
 * Strips `;jsessionid=...` from all extracted URLs (`verVinculos.do`, `norma.htm`, `texact.htm`).
 */
export function parseArInfolegVerNormaHtml(
  html: string,
  fallbackInfolegId?: string,
): ParsedArInfolegVerNorma {
  const bodyMatch = /<div\s+id=["']Textos_Completos["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const scope = bodyMatch?.[1] ?? html;

  const strongMatch = /<p>\s*<strong>([\s\S]*?)<\/strong>/i.exec(scope);
  const strongText = strongMatch?.[1] ? stripHtmlTags(strongMatch[1]) : "";
  const normHeaderMatch = /^(Ley|Decreto|Resoluci[oó]n|Disposici[oó]n|Decreto\s+Ley)\s+([\d./-]+)\s*(.*)$/i.exec(
    strongText,
  );
  const normKind = normHeaderMatch?.[1] ?? "Norma";
  const normNumber = normHeaderMatch?.[2] ?? "";
  const issuingBody = normHeaderMatch?.[3]?.trim() || AR_INFOLEG_ISSUING_BODY;
  const formattedNormLabel = normNumber
    ? `${normKind} ${formatArgentineLawNumber(normNumber)}`
    : strongText || `InfoLEG ${fallbackInfolegId ?? ""}`.trim();

  const sanctionSpan = /<span\s+class=["']vr_azul11["'][^>]*>([\s\S]*?)<\/span>/i.exec(scope)?.[1];
  const sanctionDateRaw = sanctionSpan ? stripHtmlTags(sanctionSpan) : null;
  const sanctionDateIso = parseArInfolegDate(sanctionDateRaw);

  const subjectSpan = /<span\s+class=["']destacado["'][^>]*>([\s\S]*?)<\/span>/i.exec(scope)?.[1];
  const subjectTag = subjectSpan ? stripHtmlTags(subjectSpan) : null;

  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(scope)?.[1];
  const heading = h1Match ? stripHtmlTags(h1Match) : null;

  const plainScope = stripHtmlTags(scope);
  const boMatch =
    /Publicada\s+en\s+el\s+Bolet[ií]n\s+Oficial\s+del\s+(\d{1,2}-[A-Za-z]+-\d{4})\s+N[uú]mero:\s*(\d+)\s+P[aá]gina:\s*([^\s<]+)/i.exec(
      plainScope,
    );
  const boletinOficialDateRaw = boMatch?.[1] ?? null;
  const boletinOficialDateIso = parseArInfolegDate(boletinOficialDateRaw);
  const boletinOficialNumber = boMatch?.[2] ?? null;
  const boletinOficialPage = boMatch?.[3] ?? null;

  const resumenMatch =
    /<strong>\s*Resumen:\s*<\/strong>\s*(?:<br\s*\/?>)?([\s\S]*?)<\/p>/i.exec(scope);
  const resumen = resumenMatch?.[1] ? stripHtmlTags(resumenMatch[1]) : null;

  let normaUrl: string | null = null;
  let texactUrl: string | null = null;
  let modifiesUrl: string | null = null;
  let modifiesCount: number | null = null;
  let modifiedByUrl: string | null = null;
  let modifiedByCount: number | null = null;
  let inferredId: string | null = null;

  for (const aMatch of scope.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const rawHref = aMatch[1] ?? "";
    const linkText = stripHtmlTags(aMatch[2] ?? "");
    const normalizedUrl = resolveInfolegUrl(rawHref);
    if (!normalizedUrl) continue;

    if (!inferredId) {
      const idFromLink = /[?&]id=(\d+)/i.exec(normalizedUrl)?.[1] ?? /\/(\d+)\/(?:norma|texact)\.htm/i.exec(normalizedUrl)?.[1];
      if (idFromLink) inferredId = idFromLink;
    }

    if (/\/norma\.htm$/i.test(normalizedUrl)) {
      normaUrl = normalizedUrl;
    } else if (/\/texact\.htm$/i.test(normalizedUrl)) {
      texactUrl = normalizedUrl;
    } else if (/verVinculos\.do/i.test(normalizedUrl) && /modo=1\b/i.test(normalizedUrl)) {
      modifiesUrl = normalizedUrl;
      const cnt = /(\d+)\s+norma/i.exec(linkText)?.[1];
      if (cnt) modifiesCount = Number.parseInt(cnt, 10);
    } else if (/verVinculos\.do/i.test(normalizedUrl) && /modo=2\b/i.test(normalizedUrl)) {
      modifiedByUrl = normalizedUrl;
      const cnt = /(\d+)\s+norma/i.exec(linkText)?.[1];
      if (cnt) modifiedByCount = Number.parseInt(cnt, 10);
    }
  }

  return {
    infolegId: fallbackInfolegId ?? inferredId ?? AR_LEY_25326_INFOLEG_ID,
    normKind,
    normNumber,
    formattedNormLabel,
    issuingBody,
    sanctionDateRaw,
    sanctionDateIso,
    subjectTag,
    heading,
    boletinOficialDateRaw,
    boletinOficialDateIso,
    boletinOficialNumber,
    boletinOficialPage,
    resumen,
    normaUrl,
    texactUrl,
    modifiesUrl,
    modifiesCount,
    modifiedByUrl,
    modifiedByCount,
  };
}

export interface ParsedArArticle {
  label: string;
  text: string;
}

/**
 * Parse Argentine statutory articles (`ARTICULO 1° ... ARTICULO 2° ...`) from Windows-1252 /
 * ISO-8859-1 decoded InfoLEG HTML (`texact.htm` or `norma.htm`).
 */
export function parseArInfolegArticlesHtml(html: string): ParsedArArticle[] {
  const plain = stripHtmlTags(html);
  const articleRe = /(?:^|\s)(ART[IÍ]CULO\s+\d+(?:\s*(?:bis|ter|qu[aá]ter))?[°º]?)/gi;
  const starts: Array<{ index: number; label: string }> = [];

  for (const m of plain.matchAll(articleRe)) {
    const label = m[1];
    if (!label) continue;
    const index = (m.index ?? 0) + (/^\s/.test(m[0]) ? 1 : 0);
    starts.push({ index, label: label.replace(/\s+/g, " ").trim() });
  }

  if (starts.length === 0) {
    return plain ? [{ label: "texto-completo", text: plain }] : [];
  }

  return starts.map((s, idx) => ({
    label: s.label,
    text: plain.slice(s.index, starts[idx + 1]?.index ?? plain.length).trim(),
  }));
}

interface ArTexactFixtureJson {
  infoleg_id: string;
  text_variant: string;
  header_verbatim: string;
  provisions: Array<{
    label: string;
    text_verbatim: string;
  }>;
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

export class ArInfolegAdapter implements SourceAdapter {
  public readonly sourceId = AR_INFOLEG_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalWave2AdapterOptions;
  private readonly record: SourceRecord;
  private readonly argentinaPacer: PolitePacer;

  constructor(options: RegionalWave2AdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = buildArInfolegSourceRecord();
    this.argentinaPacer = new PolitePacer(
      options.crawlDelayMs ?? AR_ARGENTINA_GOB_CRAWL_DELAY_MS,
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
        `AR_INFOLEG: zero-auth HTML on servicios.infoleg.gob.ar (404 robots.txt) with ;jsessionid stripping; ` +
        `www.argentina.gob.ar paced at Crawl-delay ${this.argentinaPacer.crawlDelayMs} ms with hard robots guard blocking ` +
        `/*.pdf$, /*.doc$, /buscar, /search, /servicios, /tramitar, /sites/default/files/infoleg/. ` +
        `${AR_INFOLEG_NON_AUTHENTIC_WARNING}`,
    });
  }

  private fixturesOverride(): string | undefined {
    return this.options.regionalWave2FixturesDir ?? this.options.fixturesDir;
  }

  /**
   * Guarded, charset-aware live HTTP GET for InfoLEG / Argentina.gob.ar URLs.
   * - Runs `assertArInfolegRobotsAllowed` BEFORE pacer wait or network call.
   * - Applies the injectable 10 s Crawl-delay pacer on `argentina.gob.ar` hosts.
   * - Strips `;jsessionid=...` from all snapshot URLs.
   */
  public async fetchGuardedHtml(
    rawUrl: string,
    defaultCharset: "iso-8859-1" | "windows-1252" | "utf-8",
    rightsNote: string,
    signal?: AbortSignal,
  ): Promise<{
    html: string;
    snapshot: AcquisitionSnapshot;
    status: number;
    elapsedMs: number;
    ok: boolean;
    accessBlocked: boolean;
    blockReason: string | null;
    waitedMs: number;
  }> {
    throwIfAborted(signal);
    const cleanUrl = stripJSessionId(rawUrl);
    assertArInfolegRobotsAllowed(cleanUrl);

    const host = hostOf(cleanUrl);
    let waitedMs = 0;
    if (isArgentinaGobHost(host)) {
      waitedMs = await this.argentinaPacer.wait(host, signal);
    }

    const res = await fetchWithSnapshot(cleanUrl, {
      sourceId: this.sourceId,
      headers: { Accept: "text/html" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote,
      licenseUrl: AR_INFOLEG_AVISO_LEGAL_URL,
    });

    const html = decodeBytesWithCharset(res.bodyBytes, res.contentType, defaultCharset);
    const sanitizedSnapshot = sanitizeSnapshotUrls(res.snapshot, stripJSessionId);

    return {
      html,
      snapshot: sanitizedSnapshot,
      status: res.status,
      elapsedMs: res.elapsedMs,
      ok: res.ok,
      accessBlocked: res.accessBlocked,
      blockReason: res.blockReason,
      waitedMs,
    };
  }

  private buildWork(
    parsed: ParsedArInfolegVerNorma,
    workspaceScope: WorkspaceScope,
    titleOverride?: string,
  ): LegalWork {
    const ids: Record<string, string> = {
      infoleg_id: parsed.infolegId,
      norm_label: parsed.formattedNormLabel,
    };
    if (parsed.boletinOficialDateIso) ids.boletin_oficial_date = parsed.boletinOficialDateIso;
    if (parsed.boletinOficialNumber) ids.boletin_oficial_number = parsed.boletinOficialNumber;
    if (parsed.boletinOficialPage) ids.boletin_oficial_page = parsed.boletinOficialPage;
    if (parsed.normaUrl) ids.norma_original_url = stripJSessionId(parsed.normaUrl);
    if (parsed.texactUrl) ids.texact_consolidated_url = stripJSessionId(parsed.texactUrl);
    if (parsed.modifiesUrl) ids.modifies_links_url = stripJSessionId(parsed.modifiesUrl);
    if (parsed.modifiesCount !== null) ids.modifies_count = String(parsed.modifiesCount);
    if (parsed.modifiedByUrl) ids.modified_by_links_url = stripJSessionId(parsed.modifiedByUrl);
    if (parsed.modifiedByCount !== null) ids.modified_by_count = String(parsed.modifiedByCount);

    const canonicalTitle =
      titleOverride ??
      [parsed.formattedNormLabel, parsed.subjectTag, parsed.heading]
        .filter((s): s is string => Boolean(s && s.length > 0))
        .join(" — ");

    return {
      work_id: deterministicId("work", this.sourceId, parsed.infolegId),
      jurisdiction_id: AR_INFOLEG_JURISDICTION_ID,
      issuing_body: parsed.issuingBody,
      document_kind: /^decreto/i.test(parsed.normKind) ? "regulation" : "statute",
      authority_level: /^decreto/i.test(parsed.normKind)
        ? "secondary_legislation"
        : "primary_legislation",
      authority_evidence:
        `InfoLEG norm id=${parsed.infolegId} (${parsed.formattedNormLabel}; Boletín Oficial ` +
        `${parsed.boletinOficialDateIso ?? "unknown"} No. ${parsed.boletinOficialNumber ?? "?"} p. ${parsed.boletinOficialPage ?? "?"}). ` +
        `Consolidated text (texact.htm) is explicitly non-authentic per Aviso legal.`,
      publisher_identifiers: ids,
      canonical_title: canonicalTitle,
      original_language: "es",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: stripJSessionId(buildInfolegVerNormaUrl(parsed.infolegId)),
    };
  }

  private buildConsolidatedVersion(
    workId: string,
    parsed: ParsedArInfolegVerNorma,
    observedAt: string,
  ): LegalVersion {
    const modSummary =
      parsed.modifiesCount !== null || parsed.modifiedByCount !== null
        ? ` (modifies ${parsed.modifiesCount ?? 0} norms; modified by ${parsed.modifiedByCount ?? 0} norms)`
        : "";
    return {
      version_id: deterministicId("ver", workId, "texact-non-authentic"),
      work_id: workId,
      version_label:
        `${parsed.formattedNormLabel} — Texto actualizado (non-authentic consolidated compilation)${modSummary}`,
      publisher_version_id: `${parsed.infolegId}:texact`,
      enacted_date: parsed.sanctionDateIso,
      published_date: parsed.boletinOficialDateIso,
      effective_from: parsed.boletinOficialDateIso ?? parsed.sanctionDateIso,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: parsed.boletinOficialDateIso || parsed.sanctionDateIso ? "day" : "unknown",
      temporal_uncertainty:
        `${AR_INFOLEG_NON_AUTHENTIC_WARNING} InfoLEG provides original text (norma.htm) and a single current consolidated text (texact.htm), without dated point-in-time historical snapshots.`,
      status: "in_force",
      status_source:
        `InfoLEG verNorma.do?id=${parsed.infolegId} (Boletín Oficial ${parsed.boletinOficialDateIso ?? "unknown"} No. ${parsed.boletinOficialNumber ?? "?"} p. ${parsed.boletinOficialPage ?? "?"}; ${parsed.modifiedByCount ?? 0} modifying norms listed)`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: parsed.sanctionDateIso ?? parsed.boletinOficialDateIso,
        to: observedAt.slice(0, 10),
        complete: false,
        note:
          "InfoLEG serves original text (norma.htm), a single current non-authentic consolidated text (texact.htm), and bidirectional modification links (verVinculos.do). No dated point-in-time versions are served.",
      },
    };
  }

  private buildOriginalVersion(
    workId: string,
    parsed: ParsedArInfolegVerNorma,
    observedAt: string,
  ): LegalVersion {
    return {
      version_id: deterministicId(
        "ver",
        workId,
        "norma-original",
        parsed.boletinOficialDateIso ?? parsed.sanctionDateIso ?? "original",
      ),
      work_id: workId,
      version_label:
        `${parsed.formattedNormLabel} — Texto original (Boletín Oficial ${parsed.boletinOficialDateIso ?? "unknown"} No. ${parsed.boletinOficialNumber ?? "?"} p. ${parsed.boletinOficialPage ?? "?"})`,
      publisher_version_id: `${parsed.infolegId}:norma`,
      enacted_date: parsed.sanctionDateIso,
      published_date: parsed.boletinOficialDateIso,
      effective_from: parsed.boletinOficialDateIso ?? parsed.sanctionDateIso,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: parsed.boletinOficialDateIso || parsed.sanctionDateIso ? "day" : "unknown",
      temporal_uncertainty:
        "Original publication link (norma.htm) on InfoLEG; per Aviso legal, the official Boletín Oficial publication is the sole authentic text.",
      status: "historical",
      status_source: `InfoLEG verNorma.do?id=${parsed.infolegId} original text link (${parsed.normaUrl ?? "norma.htm"})`,
      history_mode: "partial_revisions",
      is_latest_in_history: false,
      supported_history_range: {
        from: parsed.sanctionDateIso ?? parsed.boletinOficialDateIso,
        to: parsed.boletinOficialDateIso ?? parsed.sanctionDateIso,
        complete: false,
        note: "Original Boletín Oficial publication link only; intermediate historical consolidations are unavailable.",
      },
    };
  }

  private buildFixtureBundle(workspaceScope: WorkspaceScope) {
    const verNormaFix = loadRegionalWave2Fixture(
      AR_FIXTURE_VERNORMA,
      this.options.repoRoot,
      this.fixturesOverride(),
    );
    const texactFix = loadRegionalWave2Fixture(
      AR_FIXTURE_TEXACT,
      this.options.repoRoot,
      this.fixturesOverride(),
    );

    const parsed = parseArInfolegVerNormaHtml(verNormaFix.text, AR_LEY_25326_INFOLEG_ID);
    const texactJson = texactFix.json as ArTexactFixtureJson;

    const work = this.buildWork(
      parsed,
      workspaceScope,
      "Ley 25.326 — Protección de los Datos Personales (HABEAS DATA)",
    );
    const consolidatedVersion = this.buildConsolidatedVersion(
      work.work_id,
      parsed,
      texactFix.snapshot.retrieved_at,
    );
    const originalVersion = this.buildOriginalVersion(
      work.work_id,
      parsed,
      verNormaFix.snapshot.retrieved_at,
    );

    const texactUrl = stripJSessionId(texactFix.snapshot.source_url);
    const verNormaUrl = stripJSessionId(verNormaFix.snapshot.source_url);

    // Consolidated text is explicitly NON-AUTHENTIC per InfoLEG Aviso legal!
    const consolidatedRendition: LanguageRendition = {
      rendition_id: deterministicId("ren", consolidatedVersion.version_id, "es", "texact-non-authentic"),
      version_id: consolidatedVersion.version_id,
      language: "es",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: `${parsed.infolegId}:texact`,
      official_url: texactUrl,
      content_type: "text/html; charset=windows-1252",
    };

    const summaryRendition: LanguageRendition = {
      rendition_id: deterministicId("ren", consolidatedVersion.version_id, "es", "vernorma-summary"),
      version_id: consolidatedVersion.version_id,
      language: "es",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: `${parsed.infolegId}:vernorma`,
      official_url: verNormaUrl,
      content_type: "text/html; charset=iso-8859-1",
    };

    const consolidatedFragments: Fragment[] = texactJson.provisions.map((prov, idx) =>
      buildFragment({
        renditionId: consolidatedRendition.rendition_id,
        versionId: consolidatedVersion.version_id,
        workId: work.work_id,
        anchor: prov.label,
        parentHeadings: [
          work.canonical_title,
          "Texto actualizado (NON-AUTHENTIC consolidated compilation — Boletín Oficial is authentic)",
        ],
        sequenceIndex: idx,
        originalText: prov.text_verbatim,
        extractionMethod: "ar_infoleg_texact_non_authentic_excerpt",
        officialUrl: texactUrl,
        snapshotHash: texactFix.snapshot.sha256,
        textAuthority: "publisher_summary",
        uncertaintyReason: AR_INFOLEG_NON_AUTHENTIC_WARNING,
      }),
    );

    const summaryText = [
      `${parsed.formattedNormLabel} (${parsed.issuingBody}).`,
      parsed.sanctionDateIso ? `Sanctioned: ${parsed.sanctionDateIso}.` : null,
      parsed.boletinOficialDateIso
        ? `Boletín Oficial: ${parsed.boletinOficialDateIso}, No. ${parsed.boletinOficialNumber ?? "?"}, p. ${parsed.boletinOficialPage ?? "?"}.`
        : null,
      parsed.resumen ? `Resumen: ${parsed.resumen}` : null,
      parsed.modifiesCount !== null ? `Modifies ${parsed.modifiesCount} norms (${parsed.modifiesUrl ?? ""}).` : null,
      parsed.modifiedByCount !== null
        ? `Modified by ${parsed.modifiedByCount} norms (${parsed.modifiedByUrl ?? ""}).`
        : null,
    ]
      .filter(Boolean)
      .join(" ");

    const summaryFragment = buildFragment({
      renditionId: summaryRendition.rendition_id,
      versionId: consolidatedVersion.version_id,
      workId: work.work_id,
      anchor: "vernorma-summary",
      parentHeadings: [work.canonical_title, "InfoLEG Norm Summary"],
      sequenceIndex: consolidatedFragments.length,
      originalText: summaryText,
      extractionMethod: "ar_infoleg_vernorma_html_summary",
      officialUrl: verNormaUrl,
      snapshotHash: verNormaFix.snapshot.sha256,
      textAuthority: "publisher_summary",
      uncertaintyReason: AR_INFOLEG_NON_AUTHENTIC_WARNING,
    });

    return {
      parsed,
      work,
      consolidatedVersion,
      originalVersion,
      consolidatedRendition,
      summaryRendition,
      consolidatedFragments,
      summaryFragment,
      verNormaSnapshot: sanitizeSnapshotUrls(verNormaFix.snapshot, stripJSessionId),
      texactSnapshot: sanitizeSnapshotUrls(texactFix.snapshot, stripJSessionId),
    };
  }

  private async liveFetchNormById(
    infolegId: string,
    workspaceScope: WorkspaceScope,
    signal?: AbortSignal,
  ) {
    const verNormaUrl = buildInfolegVerNormaUrl(infolegId);
    const verNormaRes = await this.fetchGuardedHtml(
      verNormaUrl,
      "iso-8859-1",
      `InfoLEG norm summary (${verNormaUrl}). ${AR_INFOLEG_NON_AUTHENTIC_WARNING}`,
      signal,
    );
    if (!verNormaRes.ok) {
      throw new Error(
        `InfoLEG verNorma HTTP ${verNormaRes.status}${verNormaRes.blockReason ? ` (${verNormaRes.blockReason})` : ""}`,
      );
    }

    const parsed = parseArInfolegVerNormaHtml(verNormaRes.html, infolegId);
    const work = this.buildWork(parsed, workspaceScope);
    const snapshots: AcquisitionSnapshot[] = [verNormaRes.snapshot];
    const renditions: LanguageRendition[] = [];
    const fragments: Fragment[] = [];

    let texactSnapshot: AcquisitionSnapshot | null = null;
    let texactArticles: ParsedArArticle[] = [];

    if (parsed.texactUrl) {
      const texactRes = await this.fetchGuardedHtml(
        parsed.texactUrl,
        "windows-1252",
        `InfoLEG consolidated text (${parsed.texactUrl}, non-authentic). ${AR_INFOLEG_NON_AUTHENTIC_WARNING}`,
        signal,
      );
      if (texactRes.ok) {
        texactSnapshot = texactRes.snapshot;
        snapshots.push(texactRes.snapshot);
        texactArticles = parseArInfolegArticlesHtml(texactRes.html);
      }
    }

    const version = this.buildConsolidatedVersion(
      work.work_id,
      parsed,
      (texactSnapshot ?? verNormaRes.snapshot).retrieved_at,
    );

    if (texactSnapshot && texactArticles.length > 0) {
      const texactRendition: LanguageRendition = {
        rendition_id: deterministicId("ren", version.version_id, "es", "texact-non-authentic"),
        version_id: version.version_id,
        language: "es",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: `${parsed.infolegId}:texact`,
        official_url: texactSnapshot.source_url,
        content_type: "text/html; charset=windows-1252",
      };
      renditions.push(texactRendition);
      for (let i = 0; i < texactArticles.length; i++) {
        const art = texactArticles[i]!;
        fragments.push(
          buildFragment({
            renditionId: texactRendition.rendition_id,
            versionId: version.version_id,
            workId: work.work_id,
            anchor: art.label,
            parentHeadings: [
              work.canonical_title,
              "Texto actualizado (NON-AUTHENTIC consolidated compilation — Boletín Oficial is authentic)",
            ],
            sequenceIndex: i,
            originalText: art.text,
            extractionMethod: "ar_infoleg_texact_live_html_non_authentic",
            officialUrl: texactSnapshot.source_url,
            snapshotHash: texactSnapshot.sha256,
            textAuthority: "publisher_summary",
            uncertaintyReason: AR_INFOLEG_NON_AUTHENTIC_WARNING,
          }),
        );
      }
    }

    const summaryRendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "es", "vernorma-summary"),
      version_id: version.version_id,
      language: "es",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: `${parsed.infolegId}:vernorma`,
      official_url: verNormaRes.snapshot.source_url,
      content_type: "text/html; charset=iso-8859-1",
    };
    renditions.push(summaryRendition);
    const summaryText = [
      `${parsed.formattedNormLabel} (${parsed.issuingBody}).`,
      parsed.sanctionDateIso ? `Sanctioned: ${parsed.sanctionDateIso}.` : null,
      parsed.boletinOficialDateIso
        ? `Boletín Oficial: ${parsed.boletinOficialDateIso}, No. ${parsed.boletinOficialNumber ?? "?"}, p. ${parsed.boletinOficialPage ?? "?"}.`
        : null,
      parsed.resumen ? `Resumen: ${parsed.resumen}` : null,
    ]
      .filter(Boolean)
      .join(" ");

    fragments.push(
      buildFragment({
        renditionId: summaryRendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: "vernorma-summary",
        parentHeadings: [work.canonical_title, "InfoLEG Norm Summary"],
        sequenceIndex: fragments.length,
        originalText: summaryText,
        extractionMethod: "ar_infoleg_vernorma_live_html",
        officialUrl: verNormaRes.snapshot.source_url,
        snapshotHash: verNormaRes.snapshot.sha256,
        textAuthority: "publisher_summary",
        uncertaintyReason: AR_INFOLEG_NON_AUTHENTIC_WARNING,
      }),
    );

    return { parsed, work, version, renditions, fragments, snapshots };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(query.query);

    const filters = applyCommonFilters(query, {
      jurisdictionId: AR_INFOLEG_JURISDICTION_ID,
      languages: ["es"],
      documentKinds: ["statute", "regulation"],
    });
    const warnings: string[] = [
      ...filters.warnings,
      AR_INFOLEG_NON_AUTHENTIC_WARNING,
      AR_INFOLEG_LICENSE_CAVEAT,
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
        reason:
          "InfoLEG provides original text (norma.htm) and a single current non-authentic consolidated text (texact.htm), without dated point-in-time snapshots.",
      });
      temporalCaveat = `Point-in-time query as_of=${query.as_of} cannot be reconstructed from InfoLEG (no dated consolidated archive). ${AR_INFOLEG_NON_AUTHENTIC_WARNING}`;
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const idMatch =
        /(?:verNorma\.do[^?]*\?[^#\s]*\bid=|\binfoleg[_\s-]*id[=:\s]+)(\d{3,7})/i.exec(query.query) ??
        /^\s*(\d{4,7})\s*$/.exec(query.query);
      if (idMatch?.[1]) {
        try {
          const live = await this.liveFetchNormById(idMatch[1], workspaceScope, signal);
          const items: AdapterSearchItem[] = live.fragments.slice(0, limit).map((frag) => ({
            work: live.work,
            version: live.version,
            rendition: live.renditions.find((r) => r.rendition_id === frag.rendition_id) ?? live.renditions[0]!,
            fragment: frag,
            snapshot: live.snapshots[live.snapshots.length - 1]!,
            score:
              scoreTextMatch(query.query, live.work.canonical_title, live.parsed.infolegId, frag.original_text) ||
              0.8,
            snippet: makeSnippet(frag.original_text),
            temporal_caveat: temporalCaveat,
          }));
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
            warnings.push(`AR_INFOLEG live resolution failed: ${errorMessage(err)}`);
            return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
          }
          warnings.push(
            `AR_INFOLEG live search failed; fell back to verified Ley 25.326 fixtures (${errorMessage(err)}).`,
          );
        }
      } else if (this.mode === "live") {
        warnings.push(
          "www.argentina.gob.ar /buscar and /search are disallowed by robots.txt and are NEVER called; provide an InfoLEG numeric id (e.g. 64790) for live resolution.",
        );
        return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const candidates: Array<{
      fragment: Fragment;
      rendition: LanguageRendition;
      snapshot: AcquisitionSnapshot;
    }> = [
      ...bundle.consolidatedFragments.map((fragment) => ({
        fragment,
        rendition: bundle.consolidatedRendition,
        snapshot: bundle.texactSnapshot,
      })),
      {
        fragment: bundle.summaryFragment,
        rendition: bundle.summaryRendition,
        snapshot: bundle.verNormaSnapshot,
      },
    ];

    const items: AdapterSearchItem[] = [];
    for (const c of candidates) {
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        bundle.parsed.infolegId,
        bundle.parsed.formattedNormLabel,
        bundle.parsed.normNumber,
        "25.326",
        "25326",
        "datos personales",
        "habeas data",
        c.fragment.anchor,
        c.fragment.original_text,
      );
      if (score <= 0) continue;
      items.push({
        work: bundle.work,
        version: bundle.consolidatedVersion,
        rendition: c.rendition,
        fragment: c.fragment,
        snapshot: c.snapshot,
        score,
        snippet: makeSnippet(c.fragment.original_text),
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
      fixture_backed: true,
    };
  }

  public async fetch(request: AdapterFetchRequest, signal?: AbortSignal): Promise<AdapterFetchResult> {
    throwIfAborted(signal);
    assertNoForbiddenUrlsInInput(request.publisher_identifier);
    assertNoForbiddenUrlsInInput(request.work_id);

    const warnings: string[] = [AR_INFOLEG_NON_AUTHENTIC_WARNING, AR_INFOLEG_LICENSE_CAVEAT];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.language && request.language.toLowerCase() !== "es") {
      warnings.push(
        `AR_INFOLEG serves Spanish (es) legislation only; language=${request.language} is unavailable.`,
      );
    }
    if (request.as_of) {
      warnings.push(
        `Point-in-time query as_of=${request.as_of} cannot be reconstructed from InfoLEG (only original norma.htm and single current non-authentic texact.htm exist).`,
      );
    }

    const rawId = (request.publisher_identifier ?? AR_LEY_25326_INFOLEG_ID).trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        // Support direct allowed www.argentina.gob.ar/normativa/... fetch (enforcing Crawl-delay 10s + robots guard)
        if (/^https?:\/\//i.test(rawId) && isArgentinaGobHost(hostOf(rawId))) {
          const pageRes = await this.fetchGuardedHtml(
            rawId,
            "utf-8",
            `Argentina.gob.ar normativa page (Crawl-delay ${this.argentinaPacer.crawlDelayMs} ms). ${AR_INFOLEG_NON_AUTHENTIC_WARNING}`,
            signal,
          );
          if (!pageRes.ok) {
            throw new Error(`argentina.gob.ar HTTP ${pageRes.status}`);
          }
          const pageTitle =
            stripHtmlTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(pageRes.html)?.[1] ?? "") ||
            "Argentina.gob.ar Normativa";
          const plain = stripHtmlTags(pageRes.html);
          const workId = deterministicId("work", this.sourceId, pageRes.snapshot.final_url);
          const work: LegalWork = {
            work_id: workId,
            jurisdiction_id: AR_INFOLEG_JURISDICTION_ID,
            issuing_body: AR_INFOLEG_ISSUING_BODY,
            document_kind: "normative_document",
            authority_level: "administrative_guidance",
            authority_evidence: `Argentina.gob.ar normativa page (${pageRes.snapshot.final_url}); paced at Crawl-delay ${this.argentinaPacer.crawlDelayMs} ms.`,
            publisher_identifiers: { argentina_normativa_url: pageRes.snapshot.final_url },
            canonical_title: pageTitle,
            original_language: "es",
            workspace_scope: workspaceScope,
            source_id: this.sourceId,
            official_url: pageRes.snapshot.final_url,
          };
          const version: LegalVersion = {
            version_id: deterministicId("ver", workId, pageRes.snapshot.retrieved_at.slice(0, 10)),
            work_id: workId,
            version_label: `Observed ${pageRes.snapshot.retrieved_at.slice(0, 10)}`,
            publisher_version_id: pageRes.snapshot.final_url,
            enacted_date: null,
            published_date: null,
            effective_from: null,
            effective_to: null,
            decision_date: null,
            observed_at: pageRes.snapshot.retrieved_at,
            temporal_granularity: "unknown",
            temporal_uncertainty: AR_INFOLEG_NON_AUTHENTIC_WARNING,
            status: "in_force",
            status_source: `Live observation of ${pageRes.snapshot.final_url}`,
            history_mode: "partial_revisions",
            is_latest_in_history: true,
            supported_history_range: {
              from: null,
              to: null,
              complete: false,
              note: "Informational portal page on www.argentina.gob.ar/normativa.",
            },
          };
          const rendition: LanguageRendition = {
            rendition_id: deterministicId("ren", version.version_id, "es"),
            version_id: version.version_id,
            language: "es",
            rendition_kind: "summary_not_authoritative",
            source_rendition_id: null,
            official_url: pageRes.snapshot.final_url,
            content_type: pageRes.snapshot.content_type,
          };
          const frag = buildFragment({
            renditionId: rendition.rendition_id,
            versionId: version.version_id,
            workId,
            anchor: "normativa-page",
            parentHeadings: [pageTitle],
            sequenceIndex: 0,
            originalText: plain.slice(0, 8000),
            extractionMethod: "ar_argentina_gob_normativa_html",
            officialUrl: pageRes.snapshot.final_url,
            snapshotHash: pageRes.snapshot.sha256,
            textAuthority: "publisher_summary",
            uncertaintyReason: AR_INFOLEG_NON_AUTHENTIC_WARNING,
          });
          return {
            source_id: this.sourceId,
            found: true,
            work,
            version,
            renditions: [rendition],
            fragments: [frag],
            snapshots: [pageRes.snapshot],
            warnings,
            fixture_backed: false,
          };
        }

        const idFromUrl = /[?&]id=(\d+)/i.exec(rawId)?.[1] ?? rawId.replace(/^id=/i, "");
        const live = await this.liveFetchNormById(idFromUrl, workspaceScope, signal);
        const fragments = filterFragmentsByAnchor(live.fragments, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" was not found in InfoLEG id=${idFromUrl}.`);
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
        if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`AR_INFOLEG live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `AR_INFOLEG live fetch failed; fell back to verified Ley 25.326 fixtures (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const knownIds = new Set([
      AR_LEY_25326_INFOLEG_ID,
      "25326",
      "25.326",
      "Ley 25.326",
      "Ley 25326",
      stripJSessionId(buildInfolegVerNormaUrl(AR_LEY_25326_INFOLEG_ID)),
    ]);
    if (
      (!knownIds.has(rawId) && !knownIds.has(stripJSessionId(rawId))) ||
      (request.work_id && request.work_id !== bundle.work.work_id)
    ) {
      warnings.push(
        `Verified AR_INFOLEG fixtures cover only Ley 25.326 (infoleg_id=${AR_LEY_25326_INFOLEG_ID}); requested "${rawId}" requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const allFragments = [...bundle.consolidatedFragments, bundle.summaryFragment];
    const fragments = filterFragmentsByAnchor(allFragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not present in verified Ley 25.326 fixtures.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.consolidatedVersion,
      renditions: [bundle.consolidatedRendition, bundle.summaryRendition],
      fragments,
      snapshots: [bundle.verNormaSnapshot, bundle.texactSnapshot],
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

    const bundle = this.buildFixtureBundle("public");
    const caveats: string[] = [AR_INFOLEG_NON_AUTHENTIC_WARNING, AR_INFOLEG_LICENSE_CAVEAT];
    let unsupportedDateRequested = false;

    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD ISO date.`);
      } else if (request.requested_date !== bundle.parsed.boletinOficialDateIso) {
        unsupportedDateRequested = true;
        caveats.push(
          `Point-in-time consolidated text for requested_date=${request.requested_date} is unsupported: InfoLEG serves only the original publication (Boletín Oficial ${bundle.parsed.boletinOficialDateIso ?? "2000-11-02"}) and a single current non-authentic consolidated text (texact.htm).`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: request.work_id || bundle.work.work_id,
      history_mode: "partial_revisions",
      supported_range: bundle.consolidatedVersion.supported_history_range,
      unsupported_date_requested: unsupportedDateRequested,
      versions: [bundle.originalVersion, bundle.consolidatedVersion],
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
      const bundle = this.buildFixtureBundle("public");
      return {
        ...base,
        status: "fixture_only",
        latency_ms: 0,
        detail:
          `Deterministic fixture mode over 2 SHA-256-verified InfoLEG fixtures ` +
          `(Ley 25.326 id=${bundle.parsed.infolegId}; modifies ${bundle.parsed.modifiesCount ?? 0} / modified by ${bundle.parsed.modifiedByCount ?? 0}; ;jsessionid stripped).`,
      };
    }

    try {
      const res = await this.fetchGuardedHtml(
        buildInfolegVerNormaUrl(AR_LEY_25326_INFOLEG_ID),
        "iso-8859-1",
        `Health check on InfoLEG verNorma. ${AR_INFOLEG_NON_AUTHENTIC_WARNING}`,
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `InfoLEG verNorma returned HTTP ${res.status}.`,
      };
    } catch (err) {
      if (err instanceof ComplianceGuardError || isCallerAbort(signal)) throw err;
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `AR_INFOLEG live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
