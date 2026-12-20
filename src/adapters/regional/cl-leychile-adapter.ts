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
  decodeXmlEntities,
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

export const CL_LEYCHILE_SOURCE_ID = "CL_BCN_LEYCHILE";
export const CL_LEYCHILE_OBTXML_URL = "https://www.leychile.cl/Consulta/obtxml";
export const CL_LEYCHILE_LICENSE_CAVEAT =
  "Unverified site licence: no machine-readable licence statement was located on bcn.cl, leychile.cl, or datos.bcn.cl during T100 probes; confirm reuse terms with the Biblioteca del Congreso Nacional de Chile (BCN) before production bulk ingestion.";
export const CL_LEYCHILE_QUOTA_CAVEAT =
  "BCN LeyChile origin enforces a strict HTTP 429 service quota (Retry-After: 300 s); responses are cached in-memory by idNorma and HTTP 429 is surfaced immediately with zero retry loops.";

const CL_FIXTURE_CONSTITUCION = "cl_leychile_constitucion_art1_excerpt.json";
const CL_JURISDICTION = "cl-national";
const CL_ISSUING_BODY = "República de Chile (Biblioteca del Congreso Nacional de Chile — LeyChile)";
const CL_CONSTITUCION_ID_NORMA = "242302";

// ---------------------------------------------------------------------------
// EsquemaIntercambioNorma v1.0 XML parsing & quota helpers
// ---------------------------------------------------------------------------

export interface ParsedLeyChileProvision {
  label: string;
  idParte: string | null;
  fechaVersion: string | null;
  textVerbatim: string;
}

export interface ParsedLeyChileNorma {
  normaId: string;
  normaFechaVersion: string | null;
  derogado: string;
  titulo: string;
  fechaPromulgacion: string | null;
  fechaPublicacion: string | null;
  distinctPartFechaVersionCount: number;
  partFechaVersionFirst: string | null;
  partFechaVersionLast: string | null;
  provisions: ParsedLeyChileProvision[];
}

function xmlAttr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const m = re.exec(tag);
  return m?.[1] ? decodeXmlEntities(m[1]).trim() : null;
}

/**
 * Parse BCN LeyChile `EsquemaIntercambioNorma v1.0` XML preserving norm-level and part-level
 * `fechaVersion` attributes and verbatim `<Texto>` (including right-margin amendment notes).
 */
export function parseLeyChileNormaXml(xml: string, fallbackIdNorma?: string): ParsedLeyChileNorma {
  const normaTag = /<Norma\b[^>]*>/i.exec(xml)?.[0] ?? "";
  const normaId = xmlAttr(normaTag, "normaId") ?? fallbackIdNorma ?? "";
  if (!normaId) {
    throw new Error("LeyChile XML payload is missing Norma/@normaId");
  }
  const normaFechaVersion = isoDateOnly(xmlAttr(normaTag, "fechaVersion"));
  const derogado = xmlAttr(normaTag, "derogado") ?? "unknown";

  const identTag = /<Identificador\b[^>]*>/i.exec(xml)?.[0] ?? "";
  const fechaPromulgacion = isoDateOnly(xmlAttr(identTag, "fechaPromulgacion"));
  const fechaPublicacion = isoDateOnly(xmlAttr(identTag, "fechaPublicacion"));

  const tituloMatch = /<TituloNorma\b[^>]*>([\s\S]*?)<\/TituloNorma>/i.exec(xml);
  const titulo = tituloMatch?.[1] ? stripXmlTags(tituloMatch[1]) : `Norma ${normaId}`;

  const partVersions = new Set<string>();
  const provisions: ParsedLeyChileProvision[] = [];

  // Collect all part-level fechaVersion values across EstructuraFuncional tags
  for (const tagMatch of xml.matchAll(/<EstructuraFuncional\b[^>]*>/gi)) {
    const fv = isoDateOnly(xmlAttr(tagMatch[0], "fechaVersion"));
    if (fv) partVersions.add(fv);
  }

  // Extract EstructuraFuncional blocks that directly hold a <Texto> element
  const partBlockRe = /<EstructuraFuncional\b([^>]*)>([\s\S]*?)<\/EstructuraFuncional>/gi;
  for (const m of xml.matchAll(partBlockRe)) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    // Skip container sections that wrap nested EstructuraFuncional blocks
    if (/<EstructuraFuncional\b/i.test(body)) continue;
    const textoMatch = /<Texto\b[^>]*>([\s\S]*?)<\/Texto>/i.exec(body);
    if (!textoMatch?.[1]) continue;
    const textVerbatim = decodeXmlEntities(textoMatch[1].replace(/<[^>]+>/g, ""));
    if (!textVerbatim.trim()) continue;

    const idParte = xmlAttr(attrs, "idParte");
    const fechaVersion = isoDateOnly(xmlAttr(attrs, "fechaVersion"));
    const nombreMatch = /<NombreParte\b[^>]*>([\s\S]*?)<\/NombreParte>/i.exec(body);
    const tipoParte = xmlAttr(attrs, "tipoParte");
    const nombre = nombreMatch?.[1] ? stripXmlTags(nombreMatch[1]) : "";
    const label =
      nombre && tipoParte && !nombre.toLowerCase().startsWith(tipoParte.toLowerCase())
        ? `${tipoParte} ${nombre}`.trim()
        : nombre || (idParte ? `Parte ${idParte}` : `Parte ${provisions.length + 1}`);

    provisions.push({
      label,
      idParte,
      fechaVersion,
      textVerbatim,
    });
  }

  const sortedVersions = Array.from(partVersions).sort();
  return {
    normaId,
    normaFechaVersion,
    derogado,
    titulo,
    fechaPromulgacion,
    fechaPublicacion,
    distinctPartFechaVersionCount: sortedVersions.length,
    partFechaVersionFirst: sortedVersions[0] ?? fechaPublicacion ?? normaFechaVersion,
    partFechaVersionLast:
      sortedVersions[sortedVersions.length - 1] ?? normaFechaVersion ?? fechaPublicacion,
    provisions,
  };
}

export function buildLeyChileObtXmlUrl(idNorma: string): string {
  const cleaned = idNorma.trim().replace(/^idNorma=/i, "");
  return `${CL_LEYCHILE_OBTXML_URL}?opt=7&idNorma=${encodeURIComponent(cleaned)}`;
}

export function parseRetryAfterSeconds(headerValue: string | undefined): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return null;
}

interface ClFixtureJson {
  norma_id: string;
  norma_fecha_version: string;
  derogado: string;
  titulo: string;
  fecha_promulgacion: string;
  fecha_publicacion: string;
  distinct_part_fechaVersion_count: number;
  part_fechaVersion_first: string;
  part_fechaVersion_last: string;
  provisions: Array<{
    label: string;
    idParte: string;
    fechaVersion: string;
    text_verbatim: string;
  }>;
}

interface CachedNormaEntry {
  norma: ParsedLeyChileNorma;
  snapshot: AcquisitionSnapshot;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class ClLeyChileAdapter implements SourceAdapter {
  public readonly sourceId = CL_LEYCHILE_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalAdapterOptions;
  private readonly record: SourceRecord;
  private readonly nowFn: () => number;
  /** In-memory cache keyed by idNorma to protect BCN LeyChile's strict origin quota. */
  private readonly normaCache = new Map<string, CachedNormaEntry>();
  private quotaBlockedUntilMs: number = 0;
  private lastRetryAfterSeconds: number | null = null;

  constructor(options: RegionalAdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
    this.nowFn = options.now ?? Date.now;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      robots_txt_compliant: true,
      reason:
        `CL_BCN_LEYCHILE: zero-auth EsquemaIntercambioNorma v1.0 XML (${CL_LEYCHILE_OBTXML_URL}) with mandatory in-memory idNorma caching ` +
        `and immediate HTTP 429 Retry-After backoff (zero retry loops). ${CL_LEYCHILE_LICENSE_CAVEAT}`,
    });
  }

  /** Expose cache size for diagnostics and deterministic tests. */
  public get cacheSize(): number {
    return this.normaCache.size;
  }

  private buildWork(norma: ParsedLeyChileNorma, workspaceScope: WorkspaceScope): LegalWork {
    const isConstitution =
      norma.normaId === CL_CONSTITUCION_ID_NORMA || /CONSTITUCI[OÓ]N/i.test(norma.titulo);

    const ids: Record<string, string> = {
      idNorma: norma.normaId,
      distinct_part_versions: String(norma.distinctPartFechaVersionCount),
    };
    if (norma.partFechaVersionFirst) ids.part_version_first = norma.partFechaVersionFirst;
    if (norma.partFechaVersionLast) ids.part_version_last = norma.partFechaVersionLast;

    return {
      work_id: deterministicId("work", this.sourceId, norma.normaId),
      jurisdiction_id: CL_JURISDICTION,
      issuing_body: CL_ISSUING_BODY,
      document_kind: isConstitution ? "constitution" : "statute",
      authority_level: isConstitution ? "constitutional" : "primary_legislation",
      authority_evidence: `BCN LeyChile EsquemaIntercambioNorma v1.0 XML (idNorma=${norma.normaId}).`,
      publisher_identifiers: ids,
      canonical_title: norma.titulo,
      original_language: "es",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `https://www.bcn.cl/leychile/navegar?idNorma=${norma.normaId}`,
    };
  }

  private buildNormVersion(
    workId: string,
    norma: ParsedLeyChileNorma,
    observedAt: string,
  ): LegalVersion {
    const isRepealed = /^derogado$/i.test(norma.derogado.trim());
    const versionDate = norma.normaFechaVersion ?? norma.partFechaVersionLast ?? norma.fechaPublicacion;
    return {
      version_id: deterministicId("ver", workId, versionDate ?? "current"),
      work_id: workId,
      version_label:
        `Norma idNorma=${norma.normaId} fechaVersion=${versionDate ?? "unknown"} ` +
        `(${norma.distinctPartFechaVersionCount} observed part versions ` +
        `${norma.partFechaVersionFirst ?? "?"}..${norma.partFechaVersionLast ?? "?"})`,
      publisher_version_id: `${norma.normaId}@${versionDate ?? "latest"}`,
      enacted_date: norma.fechaPromulgacion,
      published_date: norma.fechaPublicacion,
      effective_from: versionDate ?? norma.fechaPublicacion,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: versionDate ? "day" : "unknown",
      temporal_uncertainty:
        `XML exposes norm-level fechaVersion (${norma.normaFechaVersion ?? "unknown"}) and ${norma.distinctPartFechaVersionCount} distinct part-level fechaVersion dates ` +
        `(${norma.partFechaVersionFirst ?? "?"}..${norma.partFechaVersionLast ?? "?"}); historical idVersion retrieval was unverified due to BCN origin HTTP 429 quota.`,
      status: isRepealed ? "repealed" : "in_force",
      status_source: `BCN LeyChile XML Norma/@derogado="${norma.derogado}", Norma/@fechaVersion="${norma.normaFechaVersion ?? "null"}"`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: norma.partFechaVersionFirst ?? norma.fechaPublicacion,
        to: norma.partFechaVersionLast ?? norma.normaFechaVersion,
        complete: false,
        note:
          `Observed ${norma.distinctPartFechaVersionCount} distinct part-level fechaVersion values ` +
          `(${norma.partFechaVersionFirst ?? "?"}..${norma.partFechaVersionLast ?? "?"}) in EsquemaIntercambioNorma v1.0 XML; ` +
          "historical point-in-time idVersion XML retrieval is unverified due to HTTP 429 quota.",
      },
    };
  }

  private buildFragments(
    work: LegalWork,
    version: LegalVersion,
    rendition: LanguageRendition,
    norma: ParsedLeyChileNorma,
    snapshot: AcquisitionSnapshot,
    extractionMethod: string,
  ): Fragment[] {
    return norma.provisions.map((prov, idx) =>
      buildFragment({
        renditionId: rendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: prov.label,
        parentHeadings: [
          norma.titulo,
          `idNorma=${norma.normaId}`,
          ...(prov.idParte ? [`idParte=${prov.idParte}`] : []),
          ...(prov.fechaVersion ? [`part fechaVersion=${prov.fechaVersion}`] : []),
        ],
        sequenceIndex: idx,
        originalText: prov.textVerbatim,
        extractionMethod,
        officialUrl: work.official_url,
        snapshotHash: snapshot.sha256,
        textAuthority: "authoritative_text",
        uncertaintyReason:
          "Official BCN XML Texto preserves inline right-margin amendment annotations verbatim.",
      }),
    );
  }

  private buildFixtureBundle(workspaceScope: WorkspaceScope) {
    const fix = loadRegionalFixture(
      CL_FIXTURE_CONSTITUCION,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const raw = fix.json as ClFixtureJson;
    const norma: ParsedLeyChileNorma = {
      normaId: raw.norma_id,
      normaFechaVersion: raw.norma_fecha_version,
      derogado: raw.derogado,
      titulo: raw.titulo,
      fechaPromulgacion: raw.fecha_promulgacion,
      fechaPublicacion: raw.fecha_publicacion,
      distinctPartFechaVersionCount: raw.distinct_part_fechaVersion_count,
      partFechaVersionFirst: raw.part_fechaVersion_first,
      partFechaVersionLast: raw.part_fechaVersion_last,
      provisions: raw.provisions.map((p) => ({
        label: p.label,
        idParte: p.idParte,
        fechaVersion: p.fechaVersion,
        textVerbatim: p.text_verbatim,
      })),
    };
    const work = this.buildWork(norma, workspaceScope);
    const version = this.buildNormVersion(work.work_id, norma, fix.snapshot.retrieved_at);
    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "es"),
      version_id: version.version_id,
      language: "es",
      rendition_kind: "original_authoritative",
      source_rendition_id: norma.normaId,
      official_url: fix.snapshot.source_url,
      content_type: "text/xml; charset=utf-8",
    };
    const fragments = this.buildFragments(
      work,
      version,
      rendition,
      norma,
      fix.snapshot,
      "cl_leychile_xml_element_excerpt",
    );
    return { norma, work, version, rendition, fragments, snapshot: fix.snapshot };
  }

  /**
   * Fetch an `idNorma` from BCN LeyChile XML with in-memory caching and strict HTTP 429
   * quota protection (zero retries; honors Retry-After).
   */
  private async liveFetchNorma(
    idNorma: string,
    signal?: AbortSignal,
  ): Promise<
    | { ok: true; entry: CachedNormaEntry; cacheHit: boolean }
    | { ok: false; rateLimited: boolean; retryAfterSeconds: number | null; warning: string; snapshot?: AcquisitionSnapshot }
  > {
    const key = idNorma.trim();
    const cached = this.normaCache.get(key);
    if (cached) {
      return { ok: true, entry: cached, cacheHit: true };
    }

    const now = this.nowFn();
    if (this.quotaBlockedUntilMs > now) {
      const remainingSec = Math.ceil((this.quotaBlockedUntilMs - now) / 1000);
      return {
        ok: false,
        rateLimited: true,
        retryAfterSeconds: this.lastRetryAfterSeconds ?? remainingSec,
        warning:
          `CL_BCN_LEYCHILE HTTP 429 quota cooldown active (${remainingSec}s remaining from Retry-After: ${this.lastRetryAfterSeconds ?? remainingSec}); ` +
          "skipping origin request to avoid hammering BCN LeyChile.",
      };
    }

    const url = buildLeyChileObtXmlUrl(key);
    const res = await fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: "text/xml, application/xml" },
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `BCN LeyChile EsquemaIntercambioNorma v1.0 XML. ${CL_LEYCHILE_LICENSE_CAVEAT}`,
      licenseUrl: null,
    });

    if (res.status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(res.headers["retry-after"]);
      this.lastRetryAfterSeconds = retryAfterSec;
      if (retryAfterSec !== null && retryAfterSec > 0) {
        this.quotaBlockedUntilMs = this.nowFn() + retryAfterSec * 1000;
      }
      const detail = res.bodyText.trim().slice(0, 200);
      return {
        ok: false,
        rateLimited: true,
        retryAfterSeconds: retryAfterSec,
        snapshot: res.snapshot,
        warning:
          `CL_BCN_LEYCHILE origin returned HTTP 429 Too Many Requests` +
          (retryAfterSec !== null ? ` (Retry-After: ${retryAfterSec}s)` : "") +
          (detail ? ` — ${detail}` : "") +
          ". Surfaced immediately with zero retry attempts to respect BCN service quota.",
      };
    }

    if (!res.ok) {
      throw new Error(
        `LeyChile obtxml HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
      );
    }

    const norma = parseLeyChileNormaXml(res.bodyText, key);
    const entry: CachedNormaEntry = { norma, snapshot: res.snapshot };
    this.normaCache.set(key, entry);
    return { ok: true, entry, cacheHit: false };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    const filters = applyCommonFilters(query, {
      jurisdictionId: CL_JURISDICTION,
      languages: ["es"],
      documentKinds: ["constitution", "statute"],
    });
    const warnings: string[] = [...filters.warnings, CL_LEYCHILE_LICENSE_CAVEAT];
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
          "BCN LeyChile XML exposes partial_revisions fechaVersion metadata, but historical point-in-time idVersion retrieval is unverified due to HTTP 429 quota.",
      });
      temporalCaveat = `as_of=${query.as_of} cannot be verified historically via live idVersion; latest norm XML version shown.`;
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const idMatch = /\b(?:idNorma=)?(\d{4,8})\b/i.exec(query.query);
      if (idMatch?.[1]) {
        try {
          const liveRes = await this.liveFetchNorma(idMatch[1], signal);
          if (!liveRes.ok) {
            warnings.push(liveRes.warning);
            if (this.mode === "live") {
              return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
            }
          } else {
            const { norma, snapshot } = liveRes.entry;
            const work = this.buildWork(norma, workspaceScope);
            const version = this.buildNormVersion(work.work_id, norma, snapshot.retrieved_at);
            const rendition: LanguageRendition = {
              rendition_id: deterministicId("ren", version.version_id, "es"),
              version_id: version.version_id,
              language: "es",
              rendition_kind: "original_authoritative",
              source_rendition_id: norma.normaId,
              official_url: snapshot.source_url,
              content_type: "text/xml; charset=utf-8",
            };
            const fragments = this.buildFragments(
              work,
              version,
              rendition,
              norma,
              snapshot,
              "cl_leychile_obtxml_live",
            );
            const items: AdapterSearchItem[] = fragments.slice(0, limit).map((frag) => ({
              work,
              version,
              rendition,
              fragment: frag,
              snapshot,
              score: scoreTextMatch(query.query, work.canonical_title, norma.normaId, frag.original_text) || 0.75,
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
          }
        } catch (err) {
          if (isCallerAbort(signal)) throw err;
          if (this.mode === "live") {
            warnings.push(`CL_BCN_LEYCHILE live search failed: ${errorMessage(err)}`);
            return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
          }
          warnings.push(
            `CL_BCN_LEYCHILE live search failed; fell back to verified Constitución fixture (${errorMessage(err)}).`,
          );
        }
      } else if (this.mode === "live") {
        warnings.push(
          "BCN LeyChile obtxml webservice requires a numeric idNorma (e.g. 242302); free-text search is unavailable under the obtxml endpoint.",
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
        bundle.norma.normaId,
        frag.anchor,
        frag.original_text,
        "Constitución",
        "Constitucion",
        "Chile",
      );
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
    const warnings: string[] = [CL_LEYCHILE_LICENSE_CAVEAT];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);

    if (request.language && request.language.toLowerCase() !== "es") {
      warnings.push(`CL_BCN_LEYCHILE serves Spanish (es) original text only; language=${request.language} is unavailable.`);
    }
    if (request.as_of) {
      warnings.push(
        `as_of=${request.as_of} historical idVersion lookup is unverified due to BCN HTTP 429 quota; returning current norm XML version metadata.`,
      );
    }

    const idNorma = (request.publisher_identifier ?? CL_CONSTITUCION_ID_NORMA)
      .trim()
      .replace(/^idNorma=/i, "");

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const liveRes = await this.liveFetchNorma(idNorma, signal);
        if (!liveRes.ok) {
          warnings.push(liveRes.warning);
          if (this.mode === "live") {
            return {
              ...notFoundFetchResult(this.sourceId, warnings, false),
              snapshots: liveRes.snapshot ? [liveRes.snapshot] : [],
            };
          }
          warnings.push("Fell back to verified Constitución Política fixture after live quota limit.");
        } else {
          const { norma, snapshot } = liveRes.entry;
          const work = this.buildWork(norma, workspaceScope);
          const version = this.buildNormVersion(work.work_id, norma, snapshot.retrieved_at);
          const rendition: LanguageRendition = {
            rendition_id: deterministicId("ren", version.version_id, "es"),
            version_id: version.version_id,
            language: "es",
            rendition_kind: "original_authoritative",
            source_rendition_id: norma.normaId,
            official_url: snapshot.source_url,
            content_type: "text/xml; charset=utf-8",
          };
          const allFrags = this.buildFragments(
            work,
            version,
            rendition,
            norma,
            snapshot,
            "cl_leychile_obtxml_live",
          );
          const fragments = filterFragmentsByAnchor(allFrags, request.anchor);
          if (request.anchor && fragments.length === 0) {
            warnings.push(`Anchor "${request.anchor}" not found in LeyChile XML idNorma=${idNorma}.`);
          }
          return {
            source_id: this.sourceId,
            found: true,
            work,
            version,
            renditions: [rendition],
            fragments,
            snapshots: [snapshot],
            warnings,
            fixture_backed: false,
          };
        }
      } catch (err) {
        if (isCallerAbort(signal)) throw err;
        if (this.mode === "live") {
          warnings.push(`CL_BCN_LEYCHILE live fetch failed: ${errorMessage(err)}`);
          return notFoundFetchResult(this.sourceId, warnings);
        }
        warnings.push(
          `CL_BCN_LEYCHILE live fetch failed; fell back to verified Constitución fixture (${errorMessage(err)}).`,
        );
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    if (
      idNorma !== bundle.norma.normaId ||
      (request.work_id && request.work_id !== bundle.work.work_id)
    ) {
      warnings.push(
        `Verified CL_BCN_LEYCHILE fixture covers only idNorma=${bundle.norma.normaId} (Constitución Política); idNorma=${idNorma} requires live mode.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const fragments = filterFragmentsByAnchor(bundle.fragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not in the verified Constitución Artículo 1 fixture.`);
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: [bundle.rendition],
      fragments,
      snapshots: [bundle.snapshot],
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const bundle = this.buildFixtureBundle("public");
    const caveats: string[] = [CL_LEYCHILE_QUOTA_CAVEAT, CL_LEYCHILE_LICENSE_CAVEAT];
    const versions: LegalVersion[] = [bundle.version];

    // Also include observed part-level version metadata if distinct from norm-level fechaVersion
    for (const prov of bundle.norma.provisions) {
      if (prov.fechaVersion && prov.fechaVersion !== bundle.norma.normaFechaVersion) {
        versions.push({
          ...bundle.version,
          version_id: deterministicId("ver", bundle.work.work_id, "part", prov.idParte ?? prov.label, prov.fechaVersion),
          version_label: `Part-level version: ${prov.label} (idParte=${prov.idParte ?? "?"}, fechaVersion=${prov.fechaVersion})`,
          publisher_version_id: `${bundle.norma.normaId}#${prov.idParte ?? prov.label}@${prov.fechaVersion}`,
          effective_from: prov.fechaVersion,
          is_latest_in_history: false,
          status: "in_force",
        });
      }
    }

    let unsupportedDateRequested = false;
    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a valid YYYY-MM-DD date.`);
      } else {
        const from = bundle.norma.partFechaVersionFirst;
        const to = bundle.norma.partFechaVersionLast;
        if ((from && request.requested_date < from) || (to && request.requested_date > to)) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${request.requested_date} is outside observed part fechaVersion range (${from ?? "?"}..${to ?? "?"}).`,
          );
        } else if (request.requested_date !== bundle.norma.normaFechaVersion) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${request.requested_date} falls within the 47 observed part fechaVersion dates (${from ?? "?"}..${to ?? "?"}), ` +
              "but full historical snapshot retrieval via idVersion was unverified due to BCN HTTP 429 rate limits.",
          );
        }
      }
    }

    return {
      source_id: this.sourceId,
      work_id: request.work_id || bundle.work.work_id,
      history_mode: "partial_revisions",
      supported_range: bundle.version.supported_history_range,
      unsupported_date_requested: unsupportedDateRequested,
      versions,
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
          "Deterministic fixture mode over 1 SHA-256-verified LeyChile XML excerpt (Constitución Política idNorma=242302, Artículo 1, 47 part versions).",
      };
    }
    try {
      const liveRes = await this.liveFetchNorma(CL_CONSTITUCION_ID_NORMA, signal);
      if (!liveRes.ok) {
        return {
          ...base,
          status: liveRes.rateLimited ? "blocked" : "degraded",
          latency_ms: null,
          detail: liveRes.warning,
        };
      }
      return {
        ...base,
        status: "healthy",
        latency_ms: 0,
        detail: liveRes.cacheHit
          ? `LeyChile idNorma=${CL_CONSTITUCION_ID_NORMA} served from in-memory quota cache.`
          : `LeyChile obtxml idNorma=${CL_CONSTITUCION_ID_NORMA} returned HTTP 200.`,
      };
    } catch (err) {
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `CL_BCN_LEYCHILE live probe error: ${errorMessage(err)}`,
      };
    }
  }
}
