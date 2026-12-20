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
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  buildDefaultComplianceGate,
  deterministicId,
  fetchWithSnapshot,
  loadGlobalFixture,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  parseHumanDateToIso,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const CELLAR_SPARQL_ENDPOINT = "https://publications.europa.eu/webapi/rdf/sparql";
const CELLAR_RESOURCE_BASE = "https://publications.europa.eu/resource/celex";
const EU_REUSE_URL =
  "https://eur-lex.europa.eu/content/help/data-reuse/reuse-contents-eurlex-details.html";

/**
 * The 24 official EU languages (Regulation No 1/1958 as amended). Under Art. 55 TEU and the
 * Regulation, every language version of an act published in the Official Journal is equally
 * authentic, so every one is an "original_authoritative" rendition (never a translation).
 */
export const EU_OFFICIAL_LANGUAGES: ReadonlyArray<{ iso3Upper: string; iso2: string; iso3: string }> = [
  { iso3Upper: "BUL", iso2: "bg", iso3: "bul" },
  { iso3Upper: "HRV", iso2: "hr", iso3: "hrv" },
  { iso3Upper: "CES", iso2: "cs", iso3: "ces" },
  { iso3Upper: "DAN", iso2: "da", iso3: "dan" },
  { iso3Upper: "NLD", iso2: "nl", iso3: "nld" },
  { iso3Upper: "ENG", iso2: "en", iso3: "eng" },
  { iso3Upper: "EST", iso2: "et", iso3: "est" },
  { iso3Upper: "FIN", iso2: "fi", iso3: "fin" },
  { iso3Upper: "FRA", iso2: "fr", iso3: "fra" },
  { iso3Upper: "DEU", iso2: "de", iso3: "deu" },
  { iso3Upper: "ELL", iso2: "el", iso3: "ell" },
  { iso3Upper: "HUN", iso2: "hu", iso3: "hun" },
  { iso3Upper: "GLE", iso2: "ga", iso3: "gle" },
  { iso3Upper: "ITA", iso2: "it", iso3: "ita" },
  { iso3Upper: "LAV", iso2: "lv", iso3: "lav" },
  { iso3Upper: "LIT", iso2: "lt", iso3: "lit" },
  { iso3Upper: "MLT", iso2: "mt", iso3: "mlt" },
  { iso3Upper: "POL", iso2: "pl", iso3: "pol" },
  { iso3Upper: "POR", iso2: "pt", iso3: "por" },
  { iso3Upper: "RON", iso2: "ro", iso3: "ron" },
  { iso3Upper: "SLK", iso2: "sk", iso3: "slk" },
  { iso3Upper: "SLV", iso2: "sl", iso3: "slv" },
  { iso3Upper: "SPA", iso2: "es", iso3: "spa" },
  { iso3Upper: "SWE", iso2: "sv", iso3: "swe" },
];

const EU_LANG_URI_TO_ISO2: Record<string, { iso2: string; iso3: string }> = Object.fromEntries(
  EU_OFFICIAL_LANGUAGES.map((l) => [l.iso3Upper, { iso2: l.iso2, iso3: l.iso3 }]),
);

const ISO2_TO_ACCEPT_LANG: Record<string, string> = Object.fromEntries(
  EU_OFFICIAL_LANGUAGES.map((l) => [l.iso2, l.iso3]),
);

export const EU_EQUAL_AUTHENTICITY_NOTE =
  "All 24 official EU language versions published in the Official Journal are equally authentic (Art. 55 TEU; Regulation No 1/1958); each is an original_authoritative rendition, not a translation.";

/** True when `lang` (ISO 639-1) is one of the 24 official EU languages. */
export function isEuOfficialLanguage(lang: string): boolean {
  return Object.prototype.hasOwnProperty.call(ISO2_TO_ACCEPT_LANG, lang.toLowerCase());
}

interface SparqlBindingValue {
  type: string;
  value: string;
}

interface SparqlResponse {
  results?: {
    bindings?: Array<Record<string, SparqlBindingValue | undefined>>;
  };
}

export interface ParsedCellarMetadata {
  celex: string;
  workUri: string;
  eli: string | null;
  dateDoc: string | null;
  dateForceValues: string[];
  consolidations: string[];
}

export interface ParsedCellarLanguageExpr {
  exprUri: string;
  langUri: string;
  langIso2: string;
  langIso3: string;
  title: string;
}

export function parseCellarMetadataSparql(json: SparqlResponse): ParsedCellarMetadata | null {
  const bindings = json.results?.bindings ?? [];
  if (bindings.length === 0) return null;

  const first = bindings[0]!;
  const celex = first.celex?.value ?? "";
  const workUri = first.work?.value ?? "";
  const eli = first.eli?.value ?? null;
  const dateDoc = first.dateDoc?.value ?? null;

  const dateForces = new Set<string>();
  const consolidations = new Set<string>();

  for (const row of bindings) {
    if (row.dateForce?.value) dateForces.add(row.dateForce.value);
    if (row.consolidated?.value) consolidations.add(row.consolidated.value);
  }

  return {
    celex,
    workUri,
    eli,
    dateDoc,
    dateForceValues: [...dateForces].sort(),
    consolidations: [...consolidations],
  };
}

export function parseCellarLanguagesSparql(json: SparqlResponse): ParsedCellarLanguageExpr[] {
  const bindings = json.results?.bindings ?? [];
  const results: ParsedCellarLanguageExpr[] = [];
  const seen = new Set<string>();

  for (const row of bindings) {
    const exprUri = row.expr?.value;
    const langUri = row.lang?.value;
    const title = row.title?.value;
    if (!exprUri || !langUri || !title) continue;
    const langCode3 = langUri.split("/").pop()?.toUpperCase() ?? "ENG";
    const mapped = EU_LANG_URI_TO_ISO2[langCode3] ?? {
      iso2: langCode3.slice(0, 2).toLowerCase(),
      iso3: langCode3.toLowerCase(),
    };
    const key = `${mapped.iso2}:${exprUri}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      exprUri,
      langUri,
      langIso2: mapped.iso2,
      langIso3: mapped.iso3,
      title,
    });
  }
  return results;
}

function buildCellarMetadataQuery(celex: string): string {
  const escaped = celex.replace(/[^A-Za-z0-9()_-]/g, "");
  return `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT ?work ?celex ?eli ?dateDoc ?dateForce ?consolidated WHERE {
  ?work cdm:resource_legal_id_celex "${escaped}"^^<http://www.w3.org/2001/XMLSchema#string> .
  BIND("${escaped}" AS ?celex)
  OPTIONAL { ?work cdm:resource_legal_eli ?eli . }
  OPTIONAL { ?work cdm:work_date_document ?dateDoc . }
  OPTIONAL { ?work cdm:resource_legal_date_entry-into-force ?dateForce . }
  OPTIONAL { ?consolidated cdm:act_consolidated_consolidates_resource_legal ?work . }
} LIMIT 20`;
}

function buildCellarLanguagesQuery(celex: string): string {
  const escaped = celex.replace(/[^A-Za-z0-9()_-]/g, "");
  return `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT ?expr ?lang ?title WHERE {
  ?work cdm:resource_legal_id_celex "${escaped}"^^<http://www.w3.org/2001/XMLSchema#string> .
  ?expr cdm:expression_belongs_to_work ?work .
  ?expr cdm:expression_uses_language ?lang .
  OPTIONAL { ?expr cdm:expression_title ?title . }
  FILTER(?lang IN (
${EU_OFFICIAL_LANGUAGES.map((l) => `    <http://publications.europa.eu/resource/authority/language/${l.iso3Upper}>`).join(",\n")}
  ))
} LIMIT 60`;
}

function extractCelexFromInput(input: string): string | null {
  const m = /\b([0-9][0-9]{4}[A-Z][0-9]{4}(?:-\d{8})?)\b/.exec(input.toUpperCase());
  return m?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// Complete article / paragraph / point extraction from CELLAR XHTML (no truncation)
// ---------------------------------------------------------------------------

export interface CellarArticlePoint {
  label: string;
  text: string;
}

export interface CellarArticleParagraph {
  /** Paragraph number ("1", "2", ...) or null for an unnumbered article body. */
  number: string | null;
  /** Complete paragraph text including its points, in document order. */
  text: string;
  points: CellarArticlePoint[];
}

export interface CellarArticle {
  number: string;
  /** e.g. "Article 17" / "Artículo 17" as printed. */
  heading: string;
  /** Article subtitle, e.g. "Right to erasure ('right to be forgotten')". */
  title: string | null;
  paragraphs: CellarArticleParagraph[];
  /** Complete article text (heading, title and every paragraph) with no length cap. */
  text: string;
}

const ARTICLE_HEADING_RE =
  /<p\b[^>]*class="[^"]*\b(?:(?:oj-)?ti-art|title-article-norm)\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi;
const ARTICLE_BOUNDARY_RE =
  /<p\b[^>]*class="[^"]*\b(?:(?:oj-)?ti-(?:art|section-\d+|section)|title-article-norm|title-division-\d+)\b[^"]*"|<div\b[^>]*class="[^"]*\b(?:oj-)?final\b[^"]*"|<p\b[^>]*class="[^"]*\b(?:oj-)?doc-ti\b[^"]*"|<\/body>/gi;

function articleNumberFromHeading(heading: string): string | null {
  const text = stripXmlTags(heading);
  const num = /(\d+[a-z]?)\b/i.exec(text);
  if (num?.[1]) return num[1].toLowerCase();
  // French acts print Article 1 as "Article premier".
  if (/\bpremier\b|\bfirst\b/i.test(text)) return "1";
  return null;
}

function flattenTables(html: string): string {
  // Replace innermost tables first; each row becomes one <p> line "(a) text".
  const innermost = /<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/i;
  let out = html;
  for (let guard = 0; guard < 500 && innermost.test(out); guard++) {
    out = out.replace(innermost, (_all, inner: string) => {
      const rows: string[] = [];
      for (const row of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...(row[1] ?? "").matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
          .map((c) => stripXmlTags(c[1] ?? ""))
          .filter(Boolean);
        if (cells.length) rows.push(`<p>${cells.join(" ").replace(/</g, "&lt;")}</p>`);
      }
      return rows.join("\n");
    });
  }
  return out;
}

function parseArticleBlock(number: string, headingHtml: string, blockHtml: string): CellarArticle {
  const heading = stripXmlTags(headingHtml);
  let title: string | null = null;
  const body = flattenTables(blockHtml)
    .replace(
      /<p\b[^>]*class="[^"]*\b(?:(?:oj-)?sti-art|stitle-article-norm)\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i,
      (_all, inner: string) => {
        title = stripXmlTags(inner) || null;
        return "";
      },
    )
    .replace(/<li\b[^>]*>((?:(?!<p\b)[\s\S])*?)<\/li>/gi, (_all, inner: string) => {
      const text = stripXmlTags(inner);
      return text ? `<p>${text.replace(/</g, "&lt;")}</p>` : "";
    });

  const lines: string[] = [];
  for (const m of body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = stripXmlTags(m[1] ?? "");
    if (text) lines.push(text);
  }

  const paragraphs: CellarArticleParagraph[] = [];
  let current: { number: string | null; lines: string[]; points: CellarArticlePoint[] } | null = null;
  const flush = () => {
    if (current && current.lines.length) {
      paragraphs.push({ number: current.number, text: current.lines.join("\n"), points: current.points });
    }
  };
  for (const line of lines) {
    const numbered = /^(\d+[a-z]?)\.\s+(\S[\s\S]*)$/.exec(line);
    const point = /^\(([a-z]{1,4}|[ivx]+|\d+)\)\s*([\s\S]*)$/.exec(line);
    if (numbered) {
      flush();
      current = { number: numbered[1]!, lines: [line], points: [] };
    } else if (point && current) {
      current.points.push({ label: point[1]!, text: point[2] ?? "" });
      current.lines.push(line);
    } else if (current) {
      current.lines.push(line);
    } else {
      current = { number: null, lines: [line], points: [] };
      if (point) current.points.push({ label: point[1]!, text: point[2] ?? "" });
    }
  }
  flush();

  const text = [heading, ...(title ? [title] : []), ...paragraphs.map((p) => p.text)].join("\n");
  return { number, heading, title, paragraphs, text };
}

/** Extract every article of a CELLAR/EUR-Lex XHTML manifestation, in document order. */
export function extractCellarArticles(xhtml: string): CellarArticle[] {
  const headings = [...xhtml.matchAll(ARTICLE_HEADING_RE)];
  const articles: CellarArticle[] = [];
  for (const h of headings) {
    const number = articleNumberFromHeading(h[1] ?? "");
    if (!number) continue;
    const start = (h.index ?? 0) + h[0].length;
    ARTICLE_BOUNDARY_RE.lastIndex = start;
    const boundary = ARTICLE_BOUNDARY_RE.exec(xhtml);
    const end = boundary ? boundary.index : xhtml.length;
    articles.push(parseArticleBlock(number, h[1] ?? "", xhtml.slice(start, end)));
  }
  return articles;
}

/**
 * Extract one complete article (heading, subtitle, every numbered paragraph and lettered point)
 * from CELLAR XHTML. No character cap is applied. Returns null when the article is absent.
 */
export function extractCellarArticle(xhtml: string, articleNumber: string | number): CellarArticle | null {
  const wanted = String(articleNumber).trim().toLowerCase().replace(/^(?:art(?:icle|ikel|ículo|icolo)?\.?\s*|art_)/i, "");
  for (const h of xhtml.matchAll(ARTICLE_HEADING_RE)) {
    if (articleNumberFromHeading(h[1] ?? "") !== wanted) continue;
    const start = (h.index ?? 0) + h[0].length;
    ARTICLE_BOUNDARY_RE.lastIndex = start;
    const boundary = ARTICLE_BOUNDARY_RE.exec(xhtml);
    const end = boundary ? boundary.index : xhtml.length;
    return parseArticleBlock(wanted, h[1] ?? "", xhtml.slice(start, end));
  }
  return null;
}

export interface CellarAnchor {
  article: string;
  paragraph: string | null;
}

/** Parse "17", "Article 17", "Art. 17(1)", "art_17", "art_17.par_1", "article-17-paragraph-1". */
export function parseCellarAnchor(anchor: string): CellarAnchor | null {
  const raw = anchor.trim().toLowerCase();
  const eli = /^art_(\d+[a-z]?)(?:\.par_(\d+[a-z]?))?$/.exec(raw);
  if (eli) return { article: eli[1]!, paragraph: eli[2] ?? null };
  const m = /(?:^|art(?:icle|ikel|ículo|icolo)?\.?[\s_-]*)(\d+[a-z]?)(?:\s*\((\d+[a-z]?)\)|[\s_-]+(?:paragraph|par|para)?[\s_-]*(\d+[a-z]?))?\s*$/i.exec(raw);
  if (!m?.[1]) return null;
  return { article: m[1], paragraph: m[2] ?? m[3] ?? null };
}

const ENTRY_INTO_FORCE_RE =
  /enter into force|entre(?:ra)? en vigueur|in Kraft|entrará en vigor|entra in vigore|treedt in werking|wchodzi w życie|entra em vigor/i;
const APPLICATION_RE =
  /shall apply from|applicable à partir|gilt ab|aplicable a partir|si applica a decorrere|van toepassing met ingang|stosuje się od|aplicável a partir/i;

/**
 * Distinguish entry into force from the date of application when an article states both
 * (e.g. GDPR Art. 99(1) entry into force 2016-05-24 vs Art. 99(2) application 2018-05-25).
 */
export function describeEntryIntoForceVsApplication(
  article: CellarArticle,
  meta: Pick<ParsedCellarMetadata, "dateForceValues"> | null,
): string | null {
  const eif = article.paragraphs.find((p) => ENTRY_INTO_FORCE_RE.test(p.text));
  const app = article.paragraphs.find((p) => APPLICATION_RE.test(p.text));
  if (!eif || !app || eif === app) return null;
  const eifTextDate = parseHumanDateToIso(
    /(?:enter into force on|on)\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{4}-\d{2}-\d{2})/i.exec(eif.text)?.[1] ?? null,
  );
  const appTextDate = parseHumanDateToIso(
    /(?:shall apply from|apply from)\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{4}-\d{2}-\d{2})/i.exec(app.text)?.[1] ?? null,
  );
  const dates = meta?.dateForceValues ?? [];
  const entryIntoForce = dates[0] ?? eifTextDate ?? null;
  const application = appTextDate ?? (dates.length > 1 ? dates[dates.length - 1] ?? null : null);
  const eifRef = `Art. ${article.number}${eif.number ? `(${eif.number})` : ""}`;
  const appRef = `Art. ${article.number}${app.number ? `(${app.number})` : ""}`;
  return `${eifRef} governs entry into force${entryIntoForce ? ` (${entryIntoForce})` : ""}; ${appRef} governs the date of application${application ? ` (${application})` : ""}. Entry into force is NOT the date from which the act applies.`;
}

export class EuEurlexCellarAdapter implements SourceAdapter {
  public readonly sourceId = "EU_EURLEX_CELLAR";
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
        "EU_EURLEX_CELLAR uses official Publications Office CELLAR SPARQL & REST content negotiation (never scraping AWS-WAF-protected eur-lex.europa.eu HTML).",
    });
  }

  private buildWorkAndRenditions(
    meta: ParsedCellarMetadata,
    langs: ParsedCellarLanguageExpr[],
    metaSnapshot: AcquisitionSnapshot,
    langSnapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    liveXhtmlByLang?: Map<string, { xhtml: string; snapshot: AcquisitionSnapshot }>,
    requestedAnchor?: string,
  ): {
    work: LegalWork;
    version: LegalVersion;
    renditions: LanguageRendition[];
    fragments: Fragment[];
    snapshots: AcquisitionSnapshot[];
    temporalWarnings: string[];
    missingAnchor: boolean;
  } {
    const workId = deterministicId("work", this.sourceId, meta.celex);
    const effectiveLangs = [...langs];
    if (liveXhtmlByLang) {
      const existing = new Set(effectiveLangs.map((l) => l.langIso2));
      for (const langIso2 of liveXhtmlByLang.keys()) {
        if (existing.has(langIso2)) continue;
        const iso3 = ISO2_TO_ACCEPT_LANG[langIso2] ?? langIso2;
        effectiveLangs.push({
          exprUri: `${CELLAR_RESOURCE_BASE}/${meta.celex}`,
          langUri: `http://publications.europa.eu/resource/authority/language/${iso3.toUpperCase()}`,
          langIso2,
          langIso3: iso3,
          title: `EU Legal Act ${meta.celex} (${langIso2.toUpperCase()})`,
        });
      }
    }

    const enTitle =
      effectiveLangs.find((l) => l.langIso2 === "en")?.title ??
      effectiveLangs[0]?.title ??
      `EU Legal Act ${meta.celex}`;

    const entryIntoForce = meta.dateForceValues[0] ?? null;
    const applicationDate =
      meta.dateForceValues.length > 1
        ? meta.dateForceValues[meta.dateForceValues.length - 1] ?? entryIntoForce
        : entryIntoForce;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "eu-union",
      issuing_body: "European Parliament and Council of the European Union (CELLAR)",
      document_kind: "regulation",
      authority_level: "primary_legislation",
      authority_evidence: `Official EU Publications Office CELLAR Linked Open Data record (CELEX ${meta.celex}, ELI ${meta.eli ?? "n/a"}); ${meta.consolidations.length} consolidated versions linked. ${EU_EQUAL_AUTHENTICITY_NOTE}`,
      publisher_identifiers: {
        celex: meta.celex,
        cellar_work_uri: meta.workUri,
        ...(meta.eli ? { eli: meta.eli } : {}),
        ...(meta.dateDoc ? { date_doc: meta.dateDoc } : {}),
        ...(entryIntoForce ? { date_entry_into_force: entryIntoForce } : {}),
        ...(applicationDate ? { date_application: applicationDate } : {}),
        consolidations_count: String(meta.consolidations.length),
        consolidations: meta.consolidations.join(","),
      },
      canonical_title: enTitle,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `${CELLAR_RESOURCE_BASE}/${meta.celex}`,
    };

    const versionId = deterministicId("ver", workId, meta.dateDoc ?? applicationDate ?? "current");
    const baseTemporalUncertainty =
      meta.dateForceValues.length > 1
        ? `Multiple cdm:resource_legal_date_entry-into-force values observed in CELLAR: ${meta.dateForceValues.join(", ")} (distinguishing formal entry into force from general application date).`
        : null;

    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `CELEX ${meta.celex} (doc ${meta.dateDoc ?? "n/a"}, force ${meta.dateForceValues.join(" / ") || "n/a"})`,
      publisher_version_id: meta.workUri,
      enacted_date: meta.dateDoc,
      published_date: meta.dateDoc,
      effective_from: entryIntoForce,
      effective_to: null,
      decision_date: null,
      observed_at: metaSnapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: baseTemporalUncertainty,
      status: "in_force",
      status_source: "Publications Office CELLAR SPARQL cdm ontology",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: meta.dateDoc,
        to: applicationDate,
        complete: true,
        note: `CELLAR links ${meta.consolidations.length} consolidated act URIs for ${meta.celex}.`,
      },
    };

    const renditions: LanguageRendition[] = [];
    const fragments: Fragment[] = [];
    const snapshots: AcquisitionSnapshot[] = [metaSnapshot];
    const seenSnapIds = new Set<string>([metaSnapshot.snapshot_id]);
    const pushSnapshot = (snap: AcquisitionSnapshot) => {
      if (!seenSnapIds.has(snap.snapshot_id)) {
        seenSnapIds.add(snap.snapshot_id);
        snapshots.push(snap);
      }
    };
    pushSnapshot(langSnapshot);

    const temporalWarningsSet = new Set<string>();
    const parsedAnchor = requestedAnchor ? parseCellarAnchor(requestedAnchor) : null;
    const hasLiveXhtml = Boolean(liveXhtmlByLang && liveXhtmlByLang.size > 0);
    let matchedRequestedAnchor = false;

    for (const [idx, expr] of effectiveLangs.entries()) {
      const renId = deterministicId("ren", versionId, expr.langIso2);
      const liveBody = liveXhtmlByLang?.get(expr.langIso2);
      if (liveBody) {
        pushSnapshot(liveBody.snapshot);
      }
      const rendition: LanguageRendition = {
        rendition_id: renId,
        version_id: versionId,
        language: expr.langIso2,
        rendition_kind: isEuOfficialLanguage(expr.langIso2)
          ? "original_authoritative"
          : "official_translation",
        source_rendition_id: null,
        official_url: expr.exprUri.replace(/^http:\/\//, "https://"),
        content_type: liveBody ? liveBody.snapshot.content_type : "application/sparql-results+json",
      };
      renditions.push(rendition);

      if (liveBody) {
        const allArticles = extractCellarArticles(liveBody.xhtml);
        for (const art of allArticles) {
          const note = describeEntryIntoForceVsApplication(art, meta);
          if (note) temporalWarningsSet.add(note);
        }

        if (requestedAnchor) {
          if (parsedAnchor) {
            const art = extractCellarArticle(liveBody.xhtml, parsedAnchor.article);
            if (art) {
              const note = describeEntryIntoForceVsApplication(art, meta);
              if (note) temporalWarningsSet.add(note);
              const headingLabel = art.title ? `${art.heading}: ${art.title}` : art.heading;
              if (parsedAnchor.paragraph) {
                const para = art.paragraphs.find((p) => p.number === parsedAnchor.paragraph);
                if (para) {
                  matchedRequestedAnchor = true;
                  const paraText = [art.heading, ...(art.title ? [art.title] : []), para.text].join("\n");
                  const anchorId = `art_${art.number}.par_${para.number}`;
                  fragments.push({
                    fragment_id: deterministicId("frag", renId, anchorId),
                    rendition_id: renId,
                    version_id: versionId,
                    work_id: workId,
                    anchor: anchorId,
                    parent_headings: [meta.celex, expr.langIso2.toUpperCase(), headingLabel],
                    sequence_index: fragments.length,
                    original_text: paraText,
                    normalized_text: normalizeLegalText(paraText),
                    normalization_version: NORMALIZATION_VERSION,
                    extraction_method: "cellar_rest_xhtml_article_paragraph",
                    is_ocr: false,
                    uncertainty_spans: [],
                    official_url: rendition.official_url,
                    snapshot_hash: liveBody.snapshot.sha256,
                    text_authority: "authoritative_text",
                  });
                }
              } else {
                matchedRequestedAnchor = true;
                const anchorId = `art_${art.number}`;
                fragments.push({
                  fragment_id: deterministicId("frag", renId, anchorId),
                  rendition_id: renId,
                  version_id: versionId,
                  work_id: workId,
                  anchor: anchorId,
                  parent_headings: [meta.celex, expr.langIso2.toUpperCase(), headingLabel],
                  sequence_index: fragments.length,
                  original_text: art.text,
                  normalized_text: normalizeLegalText(art.text),
                  normalization_version: NORMALIZATION_VERSION,
                  extraction_method: "cellar_rest_xhtml_article",
                  is_ocr: false,
                  uncertainty_spans: [],
                  official_url: rendition.official_url,
                  snapshot_hash: liveBody.snapshot.sha256,
                  text_authority: "authoritative_text",
                });
              }
            }
          }
          continue;
        }

        if (allArticles.length > 0) {
          for (const [artIdx, art] of allArticles.entries()) {
            const headingLabel = art.title ? `${art.heading}: ${art.title}` : art.heading;
            const anchorId = `art_${art.number}`;
            fragments.push({
              fragment_id: deterministicId("frag", renId, anchorId),
              rendition_id: renId,
              version_id: versionId,
              work_id: workId,
              anchor: anchorId,
              parent_headings: [meta.celex, expr.langIso2.toUpperCase(), headingLabel],
              sequence_index: artIdx,
              original_text: art.text,
              normalized_text: normalizeLegalText(art.text),
              normalization_version: NORMALIZATION_VERSION,
              extraction_method: "cellar_rest_xhtml_article",
              is_ocr: false,
              uncertainty_spans: [],
              official_url: rendition.official_url,
              snapshot_hash: liveBody.snapshot.sha256,
              text_authority: "authoritative_text",
            });
          }
        } else {
          const fullBodyText = `${expr.title}\n\n${stripXmlTags(liveBody.xhtml)}`;
          fragments.push({
            fragment_id: deterministicId("frag", renId, "xhtml-body"),
            rendition_id: renId,
            version_id: versionId,
            work_id: workId,
            anchor: "xhtml-body",
            parent_headings: [meta.celex, expr.langIso2.toUpperCase()],
            sequence_index: idx,
            original_text: fullBodyText,
            normalized_text: normalizeLegalText(fullBodyText),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "cellar_rest_xhtml_negotiation",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: rendition.official_url,
            snapshot_hash: liveBody.snapshot.sha256,
            text_authority: "authoritative_text",
          });
        }
        continue;
      }

      if (requestedAnchor && hasLiveXhtml) {
        continue;
      }

      const text = `${expr.title} [CELEX: ${meta.celex}; ELI: ${meta.eli ?? "n/a"}; dateDoc: ${meta.dateDoc ?? "n/a"}; dateForce: ${meta.dateForceValues.join(", ")}; consolidations: ${meta.consolidations.length}]`;
      fragments.push({
        fragment_id: deterministicId("frag", renId, "title-metadata"),
        rendition_id: renId,
        version_id: versionId,
        work_id: workId,
        anchor: `expression-${expr.langIso2}`,
        parent_headings: [meta.celex, expr.langIso2.toUpperCase()],
        sequence_index: idx,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "cellar_sparql_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: rendition.official_url,
        snapshot_hash: langSnapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    const temporalWarnings = [...temporalWarningsSet];
    if (temporalWarnings.length > 0) {
      version.temporal_uncertainty = [baseTemporalUncertainty, ...temporalWarnings]
        .filter(Boolean)
        .join(" ");
    }

    const missingAnchor = Boolean(requestedAnchor && hasLiveXhtml && !matchedRequestedAnchor);
    return { work, version, renditions, fragments, snapshots, temporalWarnings, missingAnchor };
  }

  private async fetchLiveCellar(
    celex: string,
    languages: string[],
    fetchXhtml: boolean,
    workspaceScope: LegalWork["workspace_scope"],
    requestedAnchor?: string,
    signal?: AbortSignal,
  ) {
    const metaUrl = `${CELLAR_SPARQL_ENDPOINT}?query=${encodeURIComponent(buildCellarMetadataQuery(celex))}`;
    const langUrl = `${CELLAR_SPARQL_ENDPOINT}?query=${encodeURIComponent(buildCellarLanguagesQuery(celex))}`;

    const metaRes = await fetchWithSnapshot(metaUrl, {
      sourceId: this.sourceId,
      headers: { Accept: "application/sparql-results+json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: "EU Publications Office CELLAR SPARQL reuse under Commission Decision 2011/833/EU.",
      licenseUrl: EU_REUSE_URL,
    });
    if (!metaRes.ok) {
      throw new Error(`CELLAR SPARQL metadata returned HTTP ${metaRes.status}`);
    }

    const langRes = await fetchWithSnapshot(langUrl, {
      sourceId: this.sourceId,
      headers: { Accept: "application/sparql-results+json" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: "EU Publications Office CELLAR SPARQL multilingual expressions.",
      licenseUrl: EU_REUSE_URL,
    });
    if (!langRes.ok) {
      throw new Error(`CELLAR SPARQL languages returned HTTP ${langRes.status}`);
    }

    const meta = parseCellarMetadataSparql(JSON.parse(metaRes.bodyText) as SparqlResponse);
    if (!meta) return null;

    let langs = parseCellarLanguagesSparql(JSON.parse(langRes.bodyText) as SparqlResponse);
    if (languages.length > 0) {
      const wanted = new Set(languages.map((l) => l.toLowerCase()));
      const filtered = langs.filter((l) => wanted.has(l.langIso2));
      if (filtered.length > 0) langs = filtered;
    }

    const liveXhtml = new Map<string, { xhtml: string; snapshot: AcquisitionSnapshot }>();
    if (fetchXhtml) {
      const targetLangs =
        languages.length > 0
          ? [...new Set(languages.map((l) => l.toLowerCase()))]
          : ["en"];
      for (const lang of targetLangs) {
        const acceptLang = ISO2_TO_ACCEPT_LANG[lang] ?? "eng";
        const xhtmlRes = await fetchWithSnapshot(`${CELLAR_RESOURCE_BASE}/${celex}`, {
          sourceId: this.sourceId,
          headers: {
            Accept: "application/xhtml+xml, text/html",
            "Accept-Language": acceptLang,
          },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: `CELLAR REST multilingual XHTML content negotiation (${acceptLang}).`,
          licenseUrl: EU_REUSE_URL,
        });
        if (xhtmlRes.ok) {
          liveXhtml.set(lang, {
            xhtml: xhtmlRes.bodyText,
            snapshot: xhtmlRes.snapshot,
          });
        }
      }
    }

    return this.buildWorkAndRenditions(
      meta,
      langs,
      metaRes.snapshot,
      langRes.snapshot,
      workspaceScope,
      liveXhtml.size > 0 ? liveXhtml : undefined,
      requestedAnchor,
    );
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const warnings: string[] = [];
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (query.languages?.length) {
      filtersApplied.push(`languages=${query.languages.join(",")}`);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const celex = extractCelexFromInput(query.query) ?? "32016R0679";
      try {
        const liveBundle = await this.fetchLiveCellar(
          celex,
          query.languages ?? [],
          false,
          workspaceScope,
          undefined,
          signal,
        );
        if (liveBundle) {
          const snapshotByHash = new Map(liveBundle.snapshots.map((s) => [s.sha256, s]));
          const renditionById = new Map(liveBundle.renditions.map((r) => [r.rendition_id, r]));
          const items: AdapterSearchItem[] = liveBundle.fragments.map((frag) => {
            const ren = renditionById.get(frag.rendition_id) ?? liveBundle.renditions[0]!;
            const snap = snapshotByHash.get(frag.snapshot_hash) ?? liveBundle.snapshots[0]!;
            return {
              work: liveBundle.work,
              version: liveBundle.version,
              rendition: ren,
              fragment: frag,
              snapshot: snap,
              score: Math.max(0.6, scoreTextMatch(query.query, liveBundle.work.canonical_title, frag.original_text, celex)),
              snippet: makeSnippet(frag.original_text),
              temporal_caveat: liveBundle.version.temporal_uncertainty,
            };
          });
          return {
            source_id: this.sourceId,
            items: items.slice(0, query.limit ?? 10),
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings: [...warnings, ...liveBundle.temporalWarnings],
            fixture_backed: false,
          };
        }
        if (this.mode === "live") {
          warnings.push(`EU_EURLEX_CELLAR live SPARQL returned no record for CELEX "${celex}".`);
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
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `EU_EURLEX_CELLAR live SPARQL search failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live EU_EURLEX_CELLAR SPARQL failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const metaFix = loadGlobalFixture(
      this.sourceId,
      "eu_eurlex_cellar_gdpr_sparql_metadata.json",
      this.options.fixturesDir,
    );
    const langFix = loadGlobalFixture(
      this.sourceId,
      "eu_eurlex_cellar_gdpr_sparql_languages.json",
      this.options.fixturesDir,
    );
    const meta = parseCellarMetadataSparql(JSON.parse(metaFix.text) as SparqlResponse);
    let langs = parseCellarLanguagesSparql(JSON.parse(langFix.text) as SparqlResponse);

    if (!meta) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: ["Failed to parse EU CELLAR GDPR fixture metadata."],
        fixture_backed: true,
      };
    }

    if (query.languages?.length) {
      const wanted = new Set(query.languages.map((l) => l.toLowerCase()));
      langs = langs.filter((l) => wanted.has(l.langIso2));
    }

    const bundle = this.buildWorkAndRenditions(
      meta,
      langs,
      metaFix.snapshot,
      langFix.snapshot,
      workspaceScope,
    );

    const items: AdapterSearchItem[] = [];
    for (let i = 0; i < bundle.fragments.length; i++) {
      const frag = bundle.fragments[i]!;
      const ren = bundle.renditions[i]!;
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        frag.original_text,
        meta.celex,
        "GDPR",
        "RGPD",
        "DSGVO",
      );
      if (score > 0) {
        items.push({
          work: bundle.work,
          version: bundle.version,
          rendition: ren,
          fragment: frag,
          snapshot: langFix.snapshot,
          score,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat: null,
        });
      }
    }

    return {
      source_id: this.sourceId,
      items: items.slice(0, query.limit ?? 10),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const rawPubId = (request.publisher_identifier ?? "").trim();
    const gdprWorkId = deterministicId("work", this.sourceId, "32016R0679");
    const extractedCelex = extractCelexFromInput(rawPubId);
    const isGdprAlias =
      (!rawPubId && (!request.work_id || request.work_id === gdprWorkId)) ||
      /\b(?:gdpr|rgpd|dsgvo)\b/i.test(rawPubId);
    const celex = extractedCelex ?? (isGdprAlias ? "32016R0679" : null);
    const langsFilter = request.language ? [request.language.toLowerCase()] : [];

    if (!celex) {
      warnings.push(
        `EU_EURLEX_CELLAR fetch could not resolve a CELEX identifier from "${rawPubId || request.work_id || ""}".`,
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
        fixture_backed: this.mode === "fixture",
      };
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const liveBundle = await this.fetchLiveCellar(
          celex,
          langsFilter,
          true,
          workspaceScope,
          request.anchor,
          signal,
        );
        if (liveBundle) {
          const allWarnings = [...warnings, ...liveBundle.temporalWarnings];
          if (liveBundle.missingAnchor) {
            allWarnings.push(
              `EU_EURLEX_CELLAR anchor "${request.anchor}" was not found in CELEX ${celex}; returning found=false instead of unrelated articles.`,
            );
            return {
              source_id: this.sourceId,
              found: false,
              work: null,
              version: null,
              renditions: [],
              fragments: [],
              snapshots: liveBundle.snapshots,
              warnings: allWarnings,
              fixture_backed: false,
            };
          }
          return {
            source_id: this.sourceId,
            found: true,
            work: liveBundle.work,
            version: liveBundle.version,
            renditions: liveBundle.renditions,
            fragments: liveBundle.fragments,
            snapshots: liveBundle.snapshots,
            warnings: allWarnings,
            fixture_backed: false,
          };
        }
        if (this.mode === "live") {
          warnings.push(`EU_EURLEX_CELLAR live SPARQL returned no record for CELEX "${celex}".`);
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
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `EU_EURLEX_CELLAR live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live EU_EURLEX_CELLAR fetch failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const metaFix = loadGlobalFixture(
      this.sourceId,
      "eu_eurlex_cellar_gdpr_sparql_metadata.json",
      this.options.fixturesDir,
    );
    const langFix = loadGlobalFixture(
      this.sourceId,
      "eu_eurlex_cellar_gdpr_sparql_languages.json",
      this.options.fixturesDir,
    );
    const meta = parseCellarMetadataSparql(JSON.parse(metaFix.text) as SparqlResponse);
    let langs = parseCellarLanguagesSparql(JSON.parse(langFix.text) as SparqlResponse);

    if (!meta || (request.publisher_identifier && !request.publisher_identifier.includes(meta.celex) && !/gdpr/i.test(request.publisher_identifier))) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`CELEX "${request.publisher_identifier}" not present in Phase 0 GDPR fixture.`],
        fixture_backed: true,
      };
    }

    if (langsFilter.length > 0) {
      const wanted = new Set(langsFilter);
      langs = langs.filter((l) => wanted.has(l.langIso2));
    }

    const bundle = this.buildWorkAndRenditions(
      meta,
      langs,
      metaFix.snapshot,
      langFix.snapshot,
      workspaceScope,
    );

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: bundle.renditions,
      fragments: bundle.fragments,
      snapshots: bundle.snapshots,
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const metaFix = loadGlobalFixture(
      this.sourceId,
      "eu_eurlex_cellar_gdpr_sparql_metadata.json",
      this.options.fixturesDir,
    );
    const meta = parseCellarMetadataSparql(JSON.parse(metaFix.text) as SparqlResponse)!;
    const workId = deterministicId("work", this.sourceId, meta.celex);
    const baseVersion: LegalVersion = {
      version_id: deterministicId("ver", workId, meta.dateDoc ?? "2016-04-27"),
      work_id: workId,
      version_label: `Original OJ act (${meta.dateDoc})`,
      publisher_version_id: meta.workUri,
      enacted_date: meta.dateDoc,
      published_date: meta.dateDoc,
      effective_from: meta.dateForceValues[0] ?? null,
      effective_to: null,
      decision_date: null,
      observed_at: metaFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "CELLAR SPARQL cdm:work_date_document & date_entry-into-force",
      history_mode: "in_force_timeline",
      is_latest_in_history: meta.consolidations.length === 0,
      supported_history_range: {
        from: meta.dateDoc,
        to: meta.dateForceValues[meta.dateForceValues.length - 1] ?? null,
        complete: true,
        note: `CELLAR links ${meta.consolidations.length} consolidation URIs.`,
      },
    };

    const consolidationVersions: LegalVersion[] = meta.consolidations.map((uri, idx) => ({
      version_id: deterministicId("ver", workId, uri),
      work_id: workId,
      version_label: `Consolidated act #${idx + 1}`,
      publisher_version_id: uri,
      enacted_date: meta.dateDoc,
      published_date: null,
      effective_from: meta.dateForceValues[meta.dateForceValues.length - 1] ?? null,
      effective_to: null,
      decision_date: null,
      observed_at: metaFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: "Consolidation applicability date resolved via CELLAR consolidation URI.",
      status: idx === meta.consolidations.length - 1 ? "in_force" : "historical",
      status_source: "CELLAR cdm:act_consolidated_consolidates_resource_legal",
      history_mode: "in_force_timeline",
      is_latest_in_history: idx === meta.consolidations.length - 1,
      supported_history_range: baseVersion.supported_history_range,
    }));

    const unsupportedDate = Boolean(
      request.requested_date && meta.dateDoc && request.requested_date < meta.dateDoc,
    );

    return {
      source_id: this.sourceId,
      work_id: workId,
      history_mode: "in_force_timeline",
      supported_range: baseVersion.supported_history_range,
      unsupported_date_requested: unsupportedDate,
      versions: [baseVersion, ...consolidationVersions],
      caveats: unsupportedDate
        ? [`Requested date ${request.requested_date} predates CELEX ${meta.celex} document date (${meta.dateDoc}).`]
        : [
            "All CELLAR requests route through official publications.europa.eu Linked Open Data; eur-lex.europa.eu HTML is never scraped.",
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
        detail: "Running in deterministic fixture mode over verified CELLAR SPARQL GDPR metadata & multilingual expressions.",
      };
    }

    try {
      const url = `${CELLAR_SPARQL_ENDPOINT}?query=${encodeURIComponent(buildCellarMetadataQuery("32016R0679"))}`;
      const res = await fetchWithSnapshot(url, {
        sourceId: this.sourceId,
        headers: { Accept: "application/sparql-results+json" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: EU_REUSE_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live CELLAR SPARQL probe returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live EU_EURLEX_CELLAR probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
