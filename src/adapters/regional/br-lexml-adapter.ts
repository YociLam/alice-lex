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
  loadRegionalFixture,
  loadSourceRecord,
  notFoundFetchResult,
  resolveMode,
} from "./regional-fixtures.js";

export const BR_LEXML_SOURCE_ID = "BR_PLANALTO_LEXML";
export const BR_LEXML_BASE = "https://www.lexml.gov.br";
/** robots.txt on www.lexml.gov.br: `Crawl-delay: 5`. */
export const BR_LEXML_CRAWL_DELAY_MS = 5_000;
export const BR_LEXML_LEGAL_BASIS_NOTE =
  "Official Brazilian legislative texts are excluded from copyright under Lei nº 9.610/1998, art. 8º, IV (statutory legal-basis note; no machine-readable site licence page was located on lexml.gov.br during T100 probes — confirm before production bulk ingestion).";
export const BR_LEXML_AS_ENACTED_WARNING =
  "BR_PLANALTO_LEXML currently serves original-publication text (history_mode=as_enacted) via LexML URN resolution + Câmara LegIn; consolidated multivigente versions on Planalto were unreachable in T100 probes.";

const BR_FIXTURE_URN_HTML = "br_lexml_urn_lei_13709_2018.html";
const BR_FIXTURE_LGPD_EXCERPT = "br_camara_lgpd_art1_art2_excerpt.json";
const BR_JURISDICTION = "br-federal";
const BR_ISSUING_BODY = "Congresso Nacional / Presidência da República (Brasil; via LexML Brasil & Câmara dos Deputados LegIn)";
const BR_LGPD_URN = "urn:lex:br:federal:lei:2018-08-14;13709";

const DISALLOWED_LEXML_PATH_PREFIXES = ["/busca", "/doc", "/linker"] as const;

// ---------------------------------------------------------------------------
// Hard robots.txt guard for lexml.gov.br
// ---------------------------------------------------------------------------

/**
 * Hard URL guard enforcing www.lexml.gov.br robots.txt BEFORE any network call:
 * `Disallow: /busca/ /doc/ /linker/` (including `/busca/SRU` and `linker.lexml.gov.br`).
 * Throws immediately so disallowed paths can never be requested.
 */
export function assertLexmlRobotsAllowed(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid LexML URL rejected before fetch: "${rawUrl}"`);
  }

  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (hostname === "linker.lexml.gov.br") {
    throw new Error(
      `BR_PLANALTO_LEXML robots.txt guard blocked disallowed host "${parsed.hostname}" (${rawUrl}); /linker/ is disallowed by lexml.gov.br robots.txt.`,
    );
  }

  if (hostname === "lexml.gov.br" || hostname.endsWith(".lexml.gov.br")) {
    for (const prefix of DISALLOWED_LEXML_PATH_PREFIXES) {
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        throw new Error(
          `BR_PLANALTO_LEXML robots.txt guard blocked disallowed path "${parsed.pathname}" on ${parsed.hostname} (Disallow: /busca/, /doc/, /linker/; NEVER call /busca/SRU, /doc/, or /linker/).`,
        );
      }
    }
  }
}

export function buildLexmlUrnUrl(urn: string): string {
  const cleaned = urn.trim().replace(/^https?:\/\/(?:www\.)?lexml\.gov\.br\/urn\//i, "");
  const url = `${BR_LEXML_BASE}/urn/${cleaned}`;
  assertLexmlRobotsAllowed(url);
  return url;
}

/** Upgrade http://www2.camara.gov.br/legin/... to https://www2.camara.leg.br/legin/... */
export function normalizeCamaraLeginUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname.toLowerCase() === "www2.camara.gov.br" ||
      parsed.hostname.toLowerCase() === "www2.camara.leg.br"
    ) {
      parsed.protocol = "https:";
      parsed.hostname = "www2.camara.leg.br";
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

// ---------------------------------------------------------------------------
// LexML URN HTML & Câmara LegIn text parsing
// ---------------------------------------------------------------------------

export interface ParsedLexmlUrnRecord {
  urn: string;
  title: string;
  enactedDate: string | null;
  publishedDate: string | null;
  publicationCitation: string | null;
  ementa: string | null;
  apelidos: string[];
  localidade: string | null;
  autoridade: string | null;
  camaraLeginUrl: string | null;
  senadoUrl: string | null;
  planaltoUrl: string | null;
  originChain: string | null;
}

function parseBrDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  if (iso?.[1]) return iso[1];
  const dmy = /\b(\d{2})\/(\d{2})\/(\d{4})\b/.exec(raw);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return null;
}

export function parseLexmlUrnHtml(html: string): ParsedLexmlUrnRecord {
  const fields = new Map<string, string[]>();
  const itemRe = /<div class="list-group-item">([\s\S]*?<\/div>)\s*<\/div>\s*<\/div>/g;
  for (const m of html.matchAll(itemRe)) {
    const block = m[1] ?? "";
    const labelMatch = /<strong>([^<]+)<\/strong>/.exec(block);
    if (!labelMatch?.[1]) continue;
    const label = stripXmlTags(labelMatch[1]).toLowerCase();
    const cols = [...block.matchAll(/<div class="col-[^"]*">([\s\S]*?)<\/div>/g)];
    if (cols.length < 2) continue;
    const valueHtml = cols
      .slice(1)
      .map((c) => c[1] ?? "")
      .join(" ");
    const arr = fields.get(label) ?? [];
    arr.push(valueHtml);
    fields.set(label, arr);
  }

  const firstText = (key: string): string | null => {
    const vals = fields.get(key);
    if (!vals || vals.length === 0) return null;
    const text = stripXmlTags(vals[0] ?? "");
    return text.length > 0 ? text : null;
  };

  const urnFromField = firstText("nome uniforme");
  const urnFallback = /\burn:lex:[a-z0-9:.;_-]+/i.exec(html)?.[0] ?? BR_LGPD_URN;
  const urn = urnFromField ?? urnFallback;
  const title =
    firstText("título") ??
    stripXmlTags(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? urn);
  const enactedDate = parseBrDate(firstText("data")) ?? parseBrDate(urn);

  // Extract official publication date and citation from Publicação Original rows
  let publishedDate: string | null = null;
  let publicationCitation: string | null = null;
  let camaraLeginUrl: string | null = null;
  let senadoUrl: string | null = null;
  let planaltoUrl: string | null = null;

  for (const pubHtml of fields.get("publicação original") ?? []) {
    const text = stripXmlTags(pubHtml);
    if (!publishedDate) publishedDate = parseBrDate(text);
    if (!publicationCitation && /Diário Oficial/i.test(text)) {
      const m = /(Diário Oficial da União[^[]+)/i.exec(text);
      publicationCitation = m?.[1]?.replace(/Imprensa Nacional.*$/i, "").trim() ?? null;
    }
    for (const hrefMatch of pubHtml.matchAll(/href="([^"]+)"/gi)) {
      const href = hrefMatch[1]?.replace(/&amp;/g, "&") ?? "";
      if (!href || /linker\.lexml\.gov\.br/i.test(href) || /\/linker\//i.test(href)) {
        continue;
      }
      if (/camara\.(?:gov|leg)\.br\/legin\//i.test(href) && !camaraLeginUrl) {
        camaraLeginUrl = normalizeCamaraLeginUrl(href);
      } else if (/legis\.senado\.leg\.br/i.test(href) && !senadoUrl) {
        senadoUrl = href;
      }
    }
  }

  for (const updHtml of fields.get("texto atualizado") ?? []) {
    for (const hrefMatch of updHtml.matchAll(/href="([^"]+)"/gi)) {
      const href = hrefMatch[1]?.replace(/&amp;/g, "&") ?? "";
      if (/planalto\.gov\.br/i.test(href) && !planaltoUrl) {
        planaltoUrl = href;
      }
    }
  }

  const apelidos = (fields.get("apelido") ?? [])
    .map((v) => stripXmlTags(v))
    .filter((v) => v.length > 0);

  return {
    urn,
    title,
    enactedDate,
    publishedDate,
    publicationCitation,
    ementa: firstText("ementa"),
    apelidos,
    localidade: firstText("localidade"),
    autoridade: firstText("autoridade"),
    camaraLeginUrl,
    senadoUrl,
    planaltoUrl,
    originChain: firstText("projeto de origem"),
  };
}

/**
 * Split Portuguese statutory article text ("Art. 1º ... Art. 2º ...") into verbatim article excerpts.
 */
export function splitBrazilianArticles(text: string): Array<{ anchor: string; text: string }> {
  const re = /(?:^|\s)(Art\.\s*\d+[º°oª]?(?:-[A-Z])?)/g;
  const matches: Array<{ index: number; anchor: string }> = [];
  for (const m of text.matchAll(re)) {
    const label = m[1];
    if (!label) continue;
    const index = (m.index ?? 0) + (/^\s/.test(m[0]) ? 1 : 0);
    matches.push({ index, anchor: label.replace(/\s+/g, " ").trim() });
  }
  if (matches.length === 0) return [];
  return matches.map((entry, idx) => ({
    anchor: entry.anchor,
    text: text.slice(entry.index, matches[idx + 1]?.index ?? text.length).trim(),
  }));
}

interface BrCamaraExcerptFixture {
  urn_lex: string;
  version: string;
  provisions: Array<{ label: string; text: string }>;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class BrLexmlAdapter implements SourceAdapter {
  public readonly sourceId = BR_LEXML_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalAdapterOptions;
  private readonly record: SourceRecord;
  private readonly lexmlPacer: PolitePacer;

  constructor(options: RegionalAdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
    this.lexmlPacer = new PolitePacer(
      options.crawlDelayMs ?? BR_LEXML_CRAWL_DELAY_MS,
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
        `BR_PLANALTO_LEXML: strictly uses robots-allowed /urn/ on www.lexml.gov.br (Crawl-delay ${this.lexmlPacer.crawlDelayMs} ms) ` +
        `plus linked Câmara LegIn text; hard URL guard blocks Disallow paths (/busca/, /doc/, /linker/). ${BR_LEXML_LEGAL_BASIS_NOTE}`,
    });
  }

  private buildWork(rec: ParsedLexmlUrnRecord, workspaceScope: WorkspaceScope): LegalWork {
    const ids: Record<string, string> = {
      urn_lex: rec.urn,
    };
    if (rec.camaraLeginUrl) ids.camara_legin_url = rec.camaraLeginUrl;
    if (rec.senadoUrl) ids.senado_url = rec.senadoUrl;
    if (rec.planaltoUrl) ids.planalto_multivigente_url = rec.planaltoUrl;

    return {
      work_id: deterministicId("work", this.sourceId, rec.urn),
      jurisdiction_id: BR_JURISDICTION,
      issuing_body: BR_ISSUING_BODY,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `LexML Brasil URN resolver (${BR_LEXML_BASE}/urn/${rec.urn}) with linked official Câmara dos Deputados LegIn publication.`,
      publisher_identifiers: ids,
      canonical_title: rec.title,
      original_language: "pt",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `${BR_LEXML_BASE}/urn/${rec.urn}`,
    };
  }

  private buildVersion(
    workId: string,
    rec: ParsedLexmlUrnRecord,
    versionLabel: string,
    observedAt: string,
  ): LegalVersion {
    return {
      version_id: deterministicId("ver", workId, "as_enacted", rec.publishedDate ?? rec.enactedDate ?? "original"),
      work_id: workId,
      version_label: versionLabel,
      publisher_version_id: rec.urn,
      enacted_date: rec.enactedDate,
      published_date: rec.publishedDate,
      effective_from: rec.publishedDate ?? rec.enactedDate,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: rec.publishedDate || rec.enactedDate ? "day" : "unknown",
      temporal_uncertainty:
        "Original publication text as enacted (history_mode=as_enacted); subsequent amendments (e.g., Planalto Texto Atualizado / Multivigente) are not incorporated.",
      status: "in_force",
      status_source: `LexML URN record (${rec.urn}) + Câmara LegIn original publication; consolidated status unverified while Planalto TLS unreachable`,
      history_mode: "as_enacted",
      is_latest_in_history: false,
      supported_history_range: {
        from: rec.enactedDate,
        to: rec.publishedDate ?? rec.enactedDate,
        complete: false,
        note: "As-enacted original publication only (history_mode=as_enacted); consolidated multivigente versions on Planalto were unreachable during T100 probes.",
      },
    };
  }

  private buildFixtureBundle(workspaceScope: WorkspaceScope) {
    const urnFix = loadRegionalFixture(
      BR_FIXTURE_URN_HTML,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const camaraFix = loadRegionalFixture(
      BR_FIXTURE_LGPD_EXCERPT,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const record = parseLexmlUrnHtml(urnFix.text);
    const excerpt = camaraFix.json as BrCamaraExcerptFixture;
    const work = this.buildWork(record, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      record,
      `Publicação Original — ${excerpt.version}`,
      camaraFix.snapshot.retrieved_at,
    );

    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "pt"),
      version_id: version.version_id,
      language: "pt",
      rendition_kind: "original_authoritative",
      source_rendition_id: record.urn,
      official_url: camaraFix.snapshot.source_url,
      content_type: "text/html; charset=UTF-8",
    };

    const fragments: Fragment[] = [];
    for (const prov of excerpt.provisions) {
      const split = splitBrazilianArticles(prov.text);
      const pieces = split.length > 0 ? split : [{ anchor: prov.label, text: prov.text }];
      for (const piece of pieces) {
        fragments.push(
          buildFragment({
            renditionId: rendition.rendition_id,
            versionId: version.version_id,
            workId: work.work_id,
            anchor: piece.anchor,
            parentHeadings: [record.title, excerpt.version],
            sequenceIndex: fragments.length,
            originalText: piece.text,
            extractionMethod: "br_camara_legin_html_excerpt",
            officialUrl: camaraFix.snapshot.source_url,
            snapshotHash: camaraFix.snapshot.sha256,
            textAuthority: "authoritative_text",
          }),
        );
      }
    }

    return {
      record,
      excerpt,
      work,
      version,
      rendition,
      fragments,
      urnSnapshot: urnFix.snapshot,
      camaraSnapshot: camaraFix.snapshot,
    };
  }

  /** Polite, robots-guarded fetch for LexML / Câmara URLs. */
  private async guardedLiveFetch(
    url: string,
    rightsNote: string,
    signal?: AbortSignal,
  ) {
    assertLexmlRobotsAllowed(url);
    const host = hostOf(url);
    if (host === "lexml.gov.br" || host.endsWith(".lexml.gov.br")) {
      await this.lexmlPacer.wait(host, signal);
    }
    return fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "text/html" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote,
      licenseUrl: null,
    });
  }

  private async liveResolveUrnAndText(
    urnOrUrl: string,
    workspaceScope: WorkspaceScope,
    signal?: AbortSignal,
  ) {
    const trimmed = urnOrUrl.trim();
    const urnUrl = /^https?:\/\//i.test(trimmed) ? trimmed : buildLexmlUrnUrl(trimmed);
    // Hard robots guard runs BEFORE any network call!
    assertLexmlRobotsAllowed(urnUrl);

    const urnRes = await this.guardedLiveFetch(
      urnUrl,
      `LexML Brasil URN resolver (robots Allow: /urn). ${BR_LEXML_LEGAL_BASIS_NOTE}`,
      signal,
    );
    if (!urnRes.ok) {
      throw new Error(
        `LexML URN HTTP ${urnRes.status}${urnRes.blockReason ? ` (${urnRes.blockReason})` : ""}`,
      );
    }
    const record = parseLexmlUrnHtml(urnRes.bodyText);
    const snapshots: AcquisitionSnapshot[] = [urnRes.snapshot];
    const work = this.buildWork(record, workspaceScope);

    let camaraSnapshot: AcquisitionSnapshot | null = null;
    let articleFragments: Array<{ anchor: string; text: string }> = [];

    if (record.camaraLeginUrl) {
      assertLexmlRobotsAllowed(record.camaraLeginUrl);
      const camaraRes = await this.guardedLiveFetch(
        record.camaraLeginUrl,
        `Câmara dos Deputados LegIn original-publication HTML linked from LexML. ${BR_LEXML_LEGAL_BASIS_NOTE}`,
        signal,
      );
      if (camaraRes.ok) {
        camaraSnapshot = camaraRes.snapshot;
        snapshots.push(camaraRes.snapshot);
        const plain = stripXmlTags(camaraRes.bodyText);
        articleFragments = splitBrazilianArticles(plain).slice(0, 50);
      }
    }

    const version = this.buildVersion(
      work.work_id,
      record,
      record.publicationCitation
        ? `Publicação Original (${record.publicationCitation})`
        : "Publicação Original (LexML / Câmara LegIn)",
      (camaraSnapshot ?? urnRes.snapshot).retrieved_at,
    );

    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "pt"),
      version_id: version.version_id,
      language: "pt",
      rendition_kind: "original_authoritative",
      source_rendition_id: record.urn,
      official_url: camaraSnapshot?.source_url ?? urnRes.snapshot.source_url,
      content_type: "text/html; charset=UTF-8",
    };

    const fragments: Fragment[] =
      articleFragments.length > 0 && camaraSnapshot
        ? articleFragments.map((art, idx) =>
            buildFragment({
              renditionId: rendition.rendition_id,
              versionId: version.version_id,
              workId: work.work_id,
              anchor: art.anchor,
              parentHeadings: [record.title, version.version_label ?? ""],
              sequenceIndex: idx,
              originalText: art.text,
              extractionMethod: "br_camara_legin_live_html",
              officialUrl: camaraSnapshot.source_url,
              snapshotHash: camaraSnapshot.sha256,
              textAuthority: "authoritative_text",
            }),
          )
        : [
            buildFragment({
              renditionId: rendition.rendition_id,
              versionId: version.version_id,
              workId: work.work_id,
              anchor: "ementa",
              parentHeadings: [record.title],
              sequenceIndex: 0,
              originalText: record.ementa ?? record.title,
              extractionMethod: "br_lexml_urn_metadata",
              officialUrl: urnRes.snapshot.source_url,
              snapshotHash: urnRes.snapshot.sha256,
              textAuthority: "publisher_summary",
            }),
          ];

    return { record, work, version, rendition, fragments, snapshots };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    const filters = applyCommonFilters(query, {
      jurisdictionId: BR_JURISDICTION,
      languages: ["pt"],
      documentKinds: ["statute"],
    });
    const warnings: string[] = [...filters.warnings, BR_LEXML_LEGAL_BASIS_NOTE, BR_LEXML_AS_ENACTED_WARNING];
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
          "BR_PLANALTO_LEXML serves history_mode=as_enacted original publications only; consolidated point-in-time queries cannot be verified while Planalto is unreachable.",
      });
      temporalCaveat = `${BR_LEXML_AS_ENACTED_WARNING} Requested as_of=${query.as_of}.`;
    }

    // Check if caller passed a disallowed LexML URL directly in the query string
    if (/https?:\/\/[^\s]*lexml\.gov\.br/i.test(query.query)) {
      const urlMatch = /https?:\/\/[^\s]+/i.exec(query.query);
      if (urlMatch?.[0]) {
        assertLexmlRobotsAllowed(urlMatch[0]);
      }
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const urnMatch = /urn:lex:br:[^\s"'<>]+/i.exec(query.query);
      if (urnMatch?.[0]) {
        try {
          const live = await this.liveResolveUrnAndText(urnMatch[0], workspaceScope, signal);
          const items: AdapterSearchItem[] = live.fragments.slice(0, limit).map((frag) => ({
            work: live.work,
            version: live.version,
            rendition: live.rendition,
            fragment: frag,
            snapshot: live.snapshots[live.snapshots.length - 1]!,
            score: scoreTextMatch(query.query, live.work.canonical_title, live.record.urn, frag.original_text) || 0.8,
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
          if (isCallerAbort(signal)) throw err;
          if (this.mode === "live") {
            warnings.push(`BR_PLANALTO_LEXML live URN resolution failed: ${errorMessage(err)}`);
            return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
          }
          warnings.push(
            `BR_PLANALTO_LEXML live URN resolution failed; fell back to verified LGPD fixture (${errorMessage(err)}).`,
          );
        }
      } else if (this.mode === "live") {
        // NEVER call /busca/SRU! Explain honestly why free-text live search is unavailable.
        warnings.push(
          "LexML free-text SRU search (/busca/SRU) is disallowed by robots.txt (Disallow: /busca/) and is NEVER called; provide a URN LEX identifier (e.g. urn:lex:br:federal:lei:2018-08-14;13709) for live resolution.",
        );
        return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const items: AdapterSearchItem[] = [];
    for (const frag of bundle.fragments) {
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        bundle.record.urn,
        bundle.record.ementa ?? "",
        bundle.record.apelidos.join(" "),
        frag.anchor,
        frag.original_text,
        "LGPD",
        "13.709",
        "13709",
      );
      if (score <= 0) continue;
      items.push({
        work: bundle.work,
        version: bundle.version,
        rendition: bundle.rendition,
        fragment: frag,
        snapshot: bundle.camaraSnapshot,
        score,
        snippet: makeSnippet(frag.original_text),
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
    const warnings: string[] = [BR_LEXML_LEGAL_BASIS_NOTE, BR_LEXML_AS_ENACTED_WARNING];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    // Enforce hard robots.txt guard even BEFORE deciding fixture vs live if a URL is supplied!
    if (request.publisher_identifier && /^https?:\/\//i.test(request.publisher_identifier.trim())) {
      assertLexmlRobotsAllowed(request.publisher_identifier.trim());
    }

    if (request.language && request.language.toLowerCase() !== "pt") {
      warnings.push(`BR_PLANALTO_LEXML serves Portuguese (pt) original text only; language=${request.language} is unavailable.`);
    }
    if (request.as_of) {
      warnings.push(`as_of=${request.as_of} cannot be verified: only original publication (history_mode=as_enacted) is available.`);
    }

    const identifier = (request.publisher_identifier ?? BR_LGPD_URN).trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const live = await this.liveResolveUrnAndText(identifier, workspaceScope, signal);
        const fragments = filterFragmentsByAnchor(live.fragments, request.anchor);
        if (request.anchor && fragments.length === 0) {
          warnings.push(`Anchor "${request.anchor}" was not found in Câmara LegIn text.`);
        }
        return {
          source_id: this.sourceId,
          found: true,
          work: live.work,
          version: live.version,
          renditions: [live.rendition],
          fragments,
          snapshots: live.snapshots,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        // Never swallow robots.txt guard violations!
        if (/robots\.txt guard blocked/i.test(errorMessage(err))) throw err;
        if (this.mode === "live") {
          warnings.push(`BR_PLANALTO_LEXML live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `BR_PLANALTO_LEXML live fetch failed; fell back to verified LGPD fixture (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const normalizedId = identifier.replace(/^https?:\/\/(?:www\.)?lexml\.gov\.br\/urn\//i, "");
    const knownIds = new Set([bundle.record.urn, "13709", "13.709", "LGPD"]);
    if (
      !knownIds.has(normalizedId) ||
      (request.work_id && request.work_id !== bundle.work.work_id)
    ) {
      warnings.push(
        `Verified BR_PLANALTO_LEXML fixtures cover only ${bundle.record.urn} (LGPD); requested identifier requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const fragments = filterFragmentsByAnchor(bundle.fragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not in the verified LGPD Arts. 1º-2º fixture.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: [bundle.rendition],
      fragments,
      snapshots: [bundle.urnSnapshot, bundle.camaraSnapshot],
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const bundle = this.buildFixtureBundle("public");
    const caveats: string[] = [BR_LEXML_AS_ENACTED_WARNING, BR_LEXML_LEGAL_BASIS_NOTE];
    let unsupportedDateRequested = false;

    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a YYYY-MM-DD date.`);
      } else if (
        request.requested_date !== bundle.record.enactedDate &&
        request.requested_date !== bundle.record.publishedDate
      ) {
        unsupportedDateRequested = true;
        caveats.push(
          `Requested date ${request.requested_date} cannot be resolved: only the as-enacted original publication (${bundle.record.enactedDate} / DOU ${bundle.record.publishedDate}) is available.`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: request.work_id || bundle.work.work_id,
      history_mode: "as_enacted",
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
          "Deterministic fixture mode over 2 SHA-256-verified fixtures (LexML LGPD URN HTML + Câmara LegIn Arts. 1º-2º).",
      };
    }
    try {
      const url = buildLexmlUrnUrl(BR_LGPD_URN);
      const res = await this.guardedLiveFetch(
        url,
        `LexML health check on allowed /urn/ path. ${BR_LEXML_LEGAL_BASIS_NOTE}`,
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `LexML /urn/ resolver returned HTTP ${res.status}.`,
      };
    } catch (err) {
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `BR_PLANALTO_LEXML live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
