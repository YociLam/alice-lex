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
  RenditionKind,
  SourceAdapter,
  SourceRecord,
  VersionStatus,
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
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const CH_FEDLEX_SPARQL_ENDPOINT = "https://fedlex.data.admin.ch/sparqlendpoint";
const CH_FEDLEX_LEGAL_URL = "https://www.fedlex.admin.ch/en/legal-information";
const REFERENCE_OBSERVATION_DATE = "2026-12-20";

const CH_LANG_MAP: Record<string, { iso2: string; kind: RenditionKind }> = {
  DEU: { iso2: "de", kind: "original_authoritative" },
  FRA: { iso2: "fr", kind: "original_authoritative" },
  ITA: { iso2: "it", kind: "original_authoritative" },
  ROH: { iso2: "rm", kind: "official_translation" },
  ENG: { iso2: "en", kind: "official_translation" },
};

interface SparqlBinding {
  [key: string]: { type: string; value: string } | undefined;
}

interface SparqlJson {
  results?: { bindings?: SparqlBinding[] };
}

export interface ParsedFedlexAct {
  actUri: string;
  srNumber: string;
  dateDoc: string | null;
  dateEntry: string | null;
  titlesByLang: Map<string, { title: string; kind: RenditionKind }>;
  consolidations: Array<{
    uri: string;
    dateApplicability: string;
    status: VersionStatus;
  }>;
}

export interface ParsedFedlexFile {
  consolidationUri: string;
  dateApp: string;
  langIso2: string;
  format: string;
  fileUrl: string;
}

const CH_KNOWN_SR_TO_ELI: Record<string, { eliPath: string; srNumber: string }> = {
  "101": { eliPath: "eli/cc/1999/404", srNumber: "101" },
  "210": { eliPath: "eli/cc/24/233_245_233", srNumber: "210" },
  "220": { eliPath: "eli/cc/27/317_321_377", srNumber: "220" },
  "235.1": { eliPath: "eli/cc/2022/491", srNumber: "235.1" },
};

export interface ResolvedChActTarget {
  actUri: string | null;
  eliPath: string | null;
  srNumber: string | null;
  isSr101: boolean;
}

export function resolveChActTarget(
  publisherIdentifier?: string,
  workId?: string,
): ResolvedChActTarget | null {
  const sr101WorkId = deterministicId("work", "CH_FEDLEX", "eli/cc/1999/404");
  const raw = (publisherIdentifier ?? "").trim();

  if (!raw) {
    if (workId === sr101WorkId) {
      return {
        actUri: "https://fedlex.data.admin.ch/eli/cc/1999/404",
        eliPath: "eli/cc/1999/404",
        srNumber: "101",
        isSr101: true,
      };
    }
    return null;
  }

  const eliMatch = /(?:https?:\/\/fedlex\.data\.admin\.ch\/)?(eli\/cc\/[A-Za-z0-9/_-]+)/i.exec(raw);
  if (eliMatch?.[1]) {
    const eliPath = eliMatch[1].replace(/\/+$/, "");
    const isSr101 = eliPath.toLowerCase() === "eli/cc/1999/404";
    return {
      actUri: `https://fedlex.data.admin.ch/${eliPath}`,
      eliPath,
      srNumber: isSr101 ? "101" : null,
      isSr101,
    };
  }

  const srMatch = /^(?:(?:SR|RS)\s*)?(\d+(?:\.\d+)*)$/i.exec(raw);
  if (srMatch?.[1]) {
    const sr = srMatch[1];
    const known = CH_KNOWN_SR_TO_ELI[sr];
    if (known) {
      return {
        actUri: `https://fedlex.data.admin.ch/${known.eliPath}`,
        eliPath: known.eliPath,
        srNumber: known.srNumber,
        isSr101: known.srNumber === "101",
      };
    }
    return {
      actUri: null,
      eliPath: null,
      srNumber: sr,
      isSr101: false,
    };
  }

  if (/^(?:bv|cst\.?|cost\.?|bundesverfassung|federal\s+constitution|constitution\s+f[eé]d[eé]rale|costituzione\s+federale)$/i.test(raw)) {
    return {
      actUri: "https://fedlex.data.admin.ch/eli/cc/1999/404",
      eliPath: "eli/cc/1999/404",
      srNumber: "101",
      isSr101: true,
    };
  }

  return null;
}

function normalizeChAnchor(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "preamble" || cleaned === "präambel") return "preamble";
  const m = /^(?:art(?:icle|ikel|\.)?[\s_]*)(\d+)(?:[\s_]*([a-z]))?$/i.exec(cleaned);
  if (m?.[1]) {
    return m[2] ? `art_${m[1]}_${m[2].toLowerCase()}` : `art_${m[1]}`;
  }
  return cleaned;
}

export function parseFedlexActSparql(json: SparqlJson, referenceDate: string = REFERENCE_OBSERVATION_DATE): ParsedFedlexAct | null {
  const bindings = json.results?.bindings ?? [];
  if (bindings.length === 0) return null;

  const first = bindings[0]!;
  const actUri = first.act?.value;
  if (!actUri) return null;
  const dateDoc = first.dateDoc?.value ?? null;
  const dateEntry = first.dateEntry?.value ?? null;

  const titlesByLang = new Map<string, { title: string; kind: RenditionKind }>();
  const consMap = new Map<string, string>();
  let explicitSr: string | null = null;

  for (const row of bindings) {
    if (!explicitSr && row.srNotation?.value) {
      explicitSr = row.srNotation.value.trim();
    }
    const langCode = row.lang?.value?.split("/").pop()?.toUpperCase();
    const title = row.title?.value;
    if (langCode && title) {
      const mapped = CH_LANG_MAP[langCode] ?? {
        iso2: langCode.slice(0, 2).toLowerCase(),
        kind: "official_translation" as const,
      };
      titlesByLang.set(mapped.iso2, { title, kind: mapped.kind });
    }
    if (row.consolidation?.value && row.dateApplicability?.value) {
      consMap.set(row.consolidation.value, row.dateApplicability.value);
    }
  }

  const sortedCons = [...consMap.entries()]
    .map(([uri, dateApplicability]) => ({ uri, dateApplicability }))
    .sort((a, b) => b.dateApplicability.localeCompare(a.dateApplicability));

  // Highest consolidation with dateApplicability <= referenceDate is in_force;
  // any consolidation with dateApplicability > referenceDate is not_yet_in_force!
  let currentInForceAssigned = false;
  const consolidations = sortedCons.map((c) => {
    let status: VersionStatus;
    if (c.dateApplicability > referenceDate) {
      status = "not_yet_in_force";
    } else if (!currentInForceAssigned) {
      status = "in_force";
      currentInForceAssigned = true;
    } else {
      status = "historical";
    }
    return { ...c, status };
  });

  return {
    actUri,
    srNumber:
      explicitSr ??
      (actUri.includes("1999/404") ? "101" : actUri.split("/").slice(-2).join("/")),
    dateDoc,
    dateEntry,
    titlesByLang,
    consolidations,
  };
}

export function parseFedlexFilesSparql(json: SparqlJson): ParsedFedlexFile[] {
  const out: ParsedFedlexFile[] = [];
  for (const row of json.results?.bindings ?? []) {
    const consolidationUri = row.consolidation?.value;
    const dateApp = row.dateApp?.value;
    const langCode = row.lang?.value?.split("/").pop()?.toUpperCase();
    const format = row.format?.value?.split("/").pop()?.toUpperCase() ?? "XML";
    const fileUrl = row.fileUrl?.value;
    if (!consolidationUri || !dateApp || !langCode || !fileUrl) continue;
    const mapped = CH_LANG_MAP[langCode] ?? {
      iso2: langCode.slice(0, 2).toLowerCase(),
      kind: "official_translation" as const,
    };
    out.push({
      consolidationUri,
      dateApp,
      langIso2: mapped.iso2,
      format,
      fileUrl,
    });
  }
  return out;
}

export function parseFedlexAknArticles(
  xml: string,
  maxArticles: number = Number.POSITIVE_INFINITY,
): Array<{ anchor: string; heading: string; text: string }> {
  const results: Array<{ anchor: string; heading: string; text: string }> = [];

  const preambleMatch = /<preamble>([\s\S]*?)<\/preamble>/.exec(xml);
  if (preambleMatch?.[1]) {
    const cleaned = preambleMatch[1].replace(/<authorialNote>[\s\S]*?<\/authorialNote>/g, "");
    const text = stripXmlTags(cleaned);
    if (text) {
      results.push({ anchor: "preamble", heading: "Präambel", text });
    }
  }

  let count = 0;
  for (const m of xml.matchAll(/<article\s+eId="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)) {
    const anchor = m[1] ?? `art_${count + 1}`;
    const inner = (m[2] ?? "").replace(/<authorialNote>[\s\S]*?<\/authorialNote>/g, "");
    const num = stripXmlTags(/<num>([\s\S]*?)<\/num>/.exec(inner)?.[1] ?? anchor);
    const heading = stripXmlTags(/<heading>([\s\S]*?)<\/heading>/.exec(inner)?.[1] ?? "");
    const text = stripXmlTags(inner);
    if (!text) continue;
    results.push({
      anchor,
      heading: heading ? `${num} ${heading}` : num,
      text,
    });
    count++;
    if (count >= maxArticles) break;
  }

  return results;
}

export class ChFedlexAdapter implements SourceAdapter {
  public readonly sourceId = "CH_FEDLEX";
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
        "CH_FEDLEX queries official Fedlex SPARQL (fedlex.data.admin.ch/sparqlendpoint) and filestore Akoma Ntoso 3.0 XML via jolux:isExemplifiedBy (never scraping Angular SPA shells on www.fedlex.admin.ch).",
    });
  }

  private buildWork(act: ParsedFedlexAct, workspaceScope: LegalWork["workspace_scope"]): LegalWork {
    const eliPath = act.actUri.replace(/^https?:\/\/fedlex\.data\.admin\.ch\//i, "");
    const workId = deterministicId("work", this.sourceId, eliPath);
    const deTitle =
      act.titlesByLang.get("de")?.title ??
      act.titlesByLang.get("en")?.title ??
      `Swiss Federal Act SR ${act.srNumber}`;

    return {
      work_id: workId,
      jurisdiction_id: "ch-federal",
      issuing_body: "Swiss Federal Assembly / Federal Chancellery (Fedlex)",
      document_kind: act.srNumber === "101" ? "constitution" : "statute",
      authority_level: act.srNumber === "101" ? "constitutional" : "primary_legislation",
      authority_evidence: `Official Swiss Fedlex Linked Open Data (SR ${act.srNumber}, ELI ${act.actUri}) & filestore Akoma Ntoso 3.0 XML (Art. 5 CopA public official texts; DE/FR/IT authoritative, EN official non-binding translation).`,
      publisher_identifiers: {
        sr: act.srNumber,
        eli: act.actUri,
        languages: [...act.titlesByLang.keys()].join(","),
        consolidations: act.consolidations.map((c) => `${c.dateApplicability}:${c.status}`).join(","),
      },
      canonical_title: deTitle,
      original_language: "de",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: act.actUri,
    };
  }

  private buildVersion(
    workId: string,
    act: ParsedFedlexAct,
    cons: { uri: string; dateApplicability: string; status: VersionStatus },
    observedAt: string,
  ): LegalVersion {
    const earliest = act.dateEntry ?? act.consolidations[act.consolidations.length - 1]?.dateApplicability ?? null;
    const latest = act.consolidations[0]?.dateApplicability ?? cons.dateApplicability;
    return {
      version_id: deterministicId("ver", workId, cons.dateApplicability),
      work_id: workId,
      version_label:
        cons.status === "not_yet_in_force"
          ? `Prospective consolidation (${cons.dateApplicability}, not yet in force)`
          : `Consolidation as of ${cons.dateApplicability}`,
      publisher_version_id: cons.uri,
      enacted_date: act.dateDoc,
      published_date: cons.dateApplicability,
      effective_from: cons.dateApplicability,
      effective_to: null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: "day",
      temporal_uncertainty:
        cons.status === "not_yet_in_force"
          ? `Prospective future consolidation effective ${cons.dateApplicability}; NOT yet in force.`
          : null,
      status: cons.status,
      status_source: "Fedlex SPARQL jolux:dateApplicability",
      history_mode: "in_force_timeline",
      is_latest_in_history: cons.status === "in_force",
      supported_history_range: {
        from: earliest,
        to: latest,
        complete: true,
        note: `Fedlex exposes historical, current (2026-03-08), and future prospective (2029-01-01) consolidations via jolux:isExemplifiedBy.`,
      },
    };
  }

  private selectConsolidation(
    act: ParsedFedlexAct,
    asOf?: string,
  ): {
    consolidation: { uri: string; dateApplicability: string; status: VersionStatus };
    unsupportedAsOf: boolean;
  } {
    if (asOf) {
      const exact = act.consolidations.find((c) => c.dateApplicability === asOf);
      if (exact) return { consolidation: exact, unsupportedAsOf: false };
      const eligible = act.consolidations.filter((c) => c.dateApplicability <= asOf);
      if (eligible[0]) return { consolidation: eligible[0], unsupportedAsOf: false };
      const earliestCons = act.consolidations[act.consolidations.length - 1] ?? act.consolidations[0]!;
      return { consolidation: earliestCons, unsupportedAsOf: true };
    }
    const chosen =
      act.consolidations.find((c) => c.status === "in_force") ??
      act.consolidations[0]!;
    return { consolidation: chosen, unsupportedAsOf: false };
  }

  private buildActSparqlQuery(target: ResolvedChActTarget): string {
    if (target.actUri) {
      const safeUri = target.actUri.replace(/[<>"{}|\\^`\s]/g, "");
      return `PREFIX jolux: <http://data.legilux.public.lu/resource/ontology/jolux#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?act ?sr ?srNotation ?dateDoc ?dateEntry ?consolidation ?dateApplicability ?lang ?title WHERE {
  BIND(<${safeUri}> AS ?act)
  ?act a jolux:ConsolidationAbstract .
  OPTIONAL { ?act jolux:classifiedByTaxonomyEntry ?sr . OPTIONAL { ?sr skos:notation ?srNotation . } }
  OPTIONAL { ?act jolux:dateDocument ?dateDoc . }
  OPTIONAL { ?act jolux:dateEntryInForce ?dateEntry . }
  OPTIONAL { ?act jolux:isRealizedBy ?expr . ?expr jolux:language ?lang . ?expr jolux:title ?title . }
  OPTIONAL { ?consolidation jolux:isMemberOf ?act . ?consolidation jolux:dateApplicability ?dateApplicability . }
} ORDER BY DESC(?dateApplicability) LIMIT 40`;
    }
    const safeSr = (target.srNumber ?? "").replace(/[^0-9.]/g, "");
    return `PREFIX jolux: <http://data.legilux.public.lu/resource/ontology/jolux#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?act ?sr ?srNotation ?dateDoc ?dateEntry ?consolidation ?dateApplicability ?lang ?title WHERE {
  ?act jolux:classifiedByTaxonomyEntry ?sr .
  ?sr skos:notation ?srNotation .
  FILTER(STR(?srNotation) = "${safeSr}")
  OPTIONAL { ?act jolux:dateDocument ?dateDoc . }
  OPTIONAL { ?act jolux:dateEntryInForce ?dateEntry . }
  OPTIONAL { ?act jolux:isRealizedBy ?expr . ?expr jolux:language ?lang . ?expr jolux:title ?title . }
  OPTIONAL { ?consolidation jolux:isMemberOf ?act . ?consolidation jolux:dateApplicability ?dateApplicability . }
} ORDER BY DESC(?dateApplicability) LIMIT 40`;
  }

  private loadFixtureBundle(
    asOf: string | undefined,
    languagesFilter: string[] | undefined,
    workspaceScope: LegalWork["workspace_scope"],
  ) {
    const sparqlFix = loadGlobalFixture(
      this.sourceId,
      "ch_fedlex_sparql_sr101.json",
      this.options.fixturesDir,
    );
    const filesFix = loadGlobalFixture(
      this.sourceId,
      "ch_fedlex_sparql_sr101_files.json",
      this.options.fixturesDir,
    );
    const aknFix = loadGlobalFixture(
      this.sourceId,
      "ch_fedlex_sr101_20260308_de_akn_head.xml",
      this.options.fixturesDir,
    );

    const act = parseFedlexActSparql(JSON.parse(sparqlFix.text) as SparqlJson)!;
    const files = parseFedlexFilesSparql(JSON.parse(filesFix.text) as SparqlJson);
    const { consolidation: selectedCons, unsupportedAsOf } = this.selectConsolidation(act, asOf);
    const work = this.buildWork(act, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      act,
      selectedCons,
      sparqlFix.snapshot.retrieved_at,
    );

    const wantedLangs = languagesFilter?.length
      ? new Set(languagesFilter.map((l) => l.toLowerCase()))
      : null;

    const renditions: LanguageRendition[] = [];
    const fragments: Fragment[] = [];
    const snapshots: AcquisitionSnapshot[] = [sparqlFix.snapshot, filesFix.snapshot];

    // Primary multilingual renditions: de, fr, it, en (and rm if requested)
    const orderedLangs = ["de", "fr", "it", "en", "rm"].filter(
      (l) => act.titlesByLang.has(l) && (!wantedLangs || wantedLangs.has(l)),
    );

    let hasDeAkn = false;
    for (const lang of orderedLangs) {
      const langMeta = act.titlesByLang.get(lang)!;
      const xmlFile =
        files.find(
          (f) =>
            f.dateApp === selectedCons.dateApplicability &&
            f.langIso2 === lang &&
            f.format === "XML",
        ) ??
        files.find((f) => f.langIso2 === lang && f.format === "XML") ??
        files.find((f) => f.langIso2 === lang);

      const renId = deterministicId("ren", version.version_id, lang);
      const rendition: LanguageRendition = {
        rendition_id: renId,
        version_id: version.version_id,
        language: lang,
        rendition_kind: langMeta.kind,
        source_rendition_id: null,
        official_url: xmlFile?.fileUrl ?? selectedCons.uri,
        content_type:
          lang === "de" && selectedCons.dateApplicability === "2026-03-08"
            ? "application/akn+xml"
            : xmlFile?.format === "PDF"
              ? "application/pdf"
              : "application/sparql-results+json",
      };
      renditions.push(rendition);

      if (lang === "de" && selectedCons.dateApplicability === "2026-03-08") {
        hasDeAkn = true;
        const articles = parseFedlexAknArticles(aknFix.text);
        for (const [idx, art] of articles.entries()) {
          fragments.push({
            fragment_id: deterministicId("frag", renId, art.anchor),
            rendition_id: renId,
            version_id: version.version_id,
            work_id: work.work_id,
            anchor: art.anchor,
            parent_headings: [langMeta.title, art.heading],
            sequence_index: idx,
            original_text: art.text,
            normalized_text: normalizeLegalText(art.text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "ch_fedlex_filestore_akn_3_0_xml",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: rendition.official_url,
            snapshot_hash: aknFix.snapshot.sha256,
            text_authority: "authoritative_text",
          });
        }
      } else {
        const text = `${langMeta.title} [SR ${act.srNumber}, consolidation ${selectedCons.dateApplicability}, status=${selectedCons.status}, filestore=${xmlFile?.fileUrl ?? "SPARQL metadata"}]`;
        fragments.push({
          fragment_id: deterministicId("frag", renId, "title-manifestation"),
          rendition_id: renId,
          version_id: version.version_id,
          work_id: work.work_id,
          anchor: `expression-${lang}`,
          parent_headings: [langMeta.title],
          sequence_index: 0,
          original_text: text,
          normalized_text: normalizeLegalText(text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "ch_fedlex_sparql_json",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: rendition.official_url,
          snapshot_hash: sparqlFix.snapshot.sha256,
          text_authority: lang === "en" ? "translation" : "authoritative_text",
        });
      }
    }

    if (hasDeAkn) {
      snapshots.push(aknFix.snapshot);
    }

    return {
      act,
      work,
      version,
      renditions,
      fragments,
      snapshots,
      unsupportedAsOf,
      selectedCons,
      aknSnapshot: aknFix.snapshot,
      sparqlSnapshot: sparqlFix.snapshot,
    };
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

    if (query.as_of) filtersApplied.push(`as_of=${query.as_of}`);
    if (query.languages?.length) filtersApplied.push(`languages=${query.languages.join(",")}`);

    if (this.mode === "live" || this.mode === "hybrid") {
      const target = resolveChActTarget(query.query);
      const escapedQuery = query.query.replace(/["\\]/g, " ").trim().toLowerCase();
      const sparql = target
        ? this.buildActSparqlQuery(target)
        : `PREFIX jolux: <http://data.legilux.public.lu/resource/ontology/jolux#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?act ?sr ?srNotation ?dateDoc ?dateEntry ?consolidation ?dateApplicability ?lang ?title WHERE {
  ?act a jolux:ConsolidationAbstract .
  ?act jolux:isRealizedBy ?expr .
  ?expr jolux:language ?lang .
  ?expr jolux:title ?title .
  FILTER(CONTAINS(LCASE(STR(?title)), "${escapedQuery}"))
  OPTIONAL { ?act jolux:classifiedByTaxonomyEntry ?sr . OPTIONAL { ?sr skos:notation ?srNotation . } }
  OPTIONAL { ?act jolux:dateDocument ?dateDoc . }
  OPTIONAL { ?act jolux:dateEntryInForce ?dateEntry . }
  OPTIONAL { ?consolidation jolux:isMemberOf ?act . ?consolidation jolux:dateApplicability ?dateApplicability . }
} ORDER BY DESC(?dateApplicability) LIMIT 40`;
      try {
        const res = await fetchWithSnapshot(
          `${CH_FEDLEX_SPARQL_ENDPOINT}?query=${encodeURIComponent(sparql)}`,
          {
            sourceId: this.sourceId,
            headers: { Accept: "application/sparql-results+json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: "Swiss Federal Chancellery Fedlex Linked Open Data SPARQL.",
            licenseUrl: CH_FEDLEX_LEGAL_URL,
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const act = parseFedlexActSparql(JSON.parse(res.bodyText) as SparqlJson);
        if (act && act.consolidations.length > 0) {
          const { consolidation: cons, unsupportedAsOf } = this.selectConsolidation(act, query.as_of);
          if (unsupportedAsOf && query.as_of) {
            warnings.push(
              `CH_FEDLEX requested as_of=${query.as_of} predates available consolidations for SR ${act.srNumber} (earliest consolidation: ${cons.dateApplicability}).`,
            );
          }
          const work = this.buildWork(act, workspaceScope);
          const version = this.buildVersion(work.work_id, act, cons, res.snapshot.retrieved_at);
          const items: AdapterSearchItem[] = [];
          const wantedLangs = query.languages?.length
            ? new Set(query.languages.map((l) => l.toLowerCase()))
            : null;
          for (const [lang, meta] of act.titlesByLang.entries()) {
            if (wantedLangs && !wantedLangs.has(lang)) continue;
            const renId = deterministicId("ren", version.version_id, lang);
            const rendition: LanguageRendition = {
              rendition_id: renId,
              version_id: version.version_id,
              language: lang,
              rendition_kind: meta.kind,
              source_rendition_id: null,
              official_url: cons.uri,
              content_type: "application/sparql-results+json",
            };
            const fragment: Fragment = {
              fragment_id: deterministicId("frag", renId, "sparql-title"),
              rendition_id: renId,
              version_id: version.version_id,
              work_id: work.work_id,
              anchor: `expression-${lang}`,
              parent_headings: [meta.title],
              sequence_index: items.length,
              original_text: meta.title,
              normalized_text: normalizeLegalText(meta.title),
              normalization_version: NORMALIZATION_VERSION,
              extraction_method: "ch_fedlex_sparql_json",
              is_ocr: false,
              uncertainty_spans: [],
              official_url: cons.uri,
              snapshot_hash: res.snapshot.sha256,
              text_authority: lang === "en" ? "translation" : "authoritative_text",
            };
            items.push({
              work,
              version,
              rendition,
              fragment,
              snapshot: res.snapshot,
              score: Math.max(0.5, scoreTextMatch(query.query, meta.title, act.srNumber)),
              snippet: makeSnippet(meta.title),
              temporal_caveat: version.temporal_uncertainty,
            });
          }
          return {
            source_id: this.sourceId,
            items: items.slice(0, limit),
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings,
            fixture_backed: false,
          };
        }
        if (this.mode === "live") {
          warnings.push(`CH_FEDLEX live SPARQL returned no matching acts for query "${query.query}".`);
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
            `CH_FEDLEX live SPARQL search failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live CH_FEDLEX SPARQL failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const bundle = this.loadFixtureBundle(query.as_of, query.languages, workspaceScope);
    const renById = new Map(bundle.renditions.map((r) => [r.rendition_id, r]));
    const items: AdapterSearchItem[] = [];

    for (const frag of bundle.fragments) {
      const ren = renById.get(frag.rendition_id)!;
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        frag.parent_headings.join(" "),
        frag.original_text,
        "SR 101",
        "Fedlex",
        "Federal Constitution",
        "Constitution fédérale",
        "Costituzione federale",
      );
      if (score > 0) {
        items.push({
          work: bundle.work,
          version: bundle.version,
          rendition: ren,
          fragment: frag,
          snapshot:
            frag.snapshot_hash === bundle.aknSnapshot.sha256
              ? bundle.aknSnapshot
              : bundle.sparqlSnapshot,
          score,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat: bundle.version.temporal_uncertainty,
        });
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

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const target = resolveChActTarget(request.publisher_identifier, request.work_id);

    if (!target) {
      warnings.push(
        `CH_FEDLEX fetch could not resolve Swiss SR number or Fedlex ELI from "${request.publisher_identifier ?? request.work_id ?? ""}"; refusing to default silently to SR 101.`,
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
        const sparql = this.buildActSparqlQuery(target);
        const sparqlRes = await fetchWithSnapshot(
          `${CH_FEDLEX_SPARQL_ENDPOINT}?query=${encodeURIComponent(sparql)}`,
          {
            sourceId: this.sourceId,
            headers: { Accept: "application/sparql-results+json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: "Swiss Federal Chancellery Fedlex Linked Open Data SPARQL.",
            licenseUrl: CH_FEDLEX_LEGAL_URL,
          },
        );
        if (!sparqlRes.ok) {
          throw new Error(`SPARQL HTTP ${sparqlRes.status}`);
        }
        const act = parseFedlexActSparql(JSON.parse(sparqlRes.bodyText) as SparqlJson);
        if (!act || act.consolidations.length === 0) {
          warnings.push(
            `CH_FEDLEX live SPARQL returned no act/consolidations for "${request.publisher_identifier ?? request.work_id}"; refusing to fall back to SR 101.`,
          );
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [sparqlRes.snapshot],
            warnings,
            fixture_backed: false,
          };
        }

        const { consolidation: selectedCons, unsupportedAsOf } = this.selectConsolidation(
          act,
          request.as_of,
        );
        if (unsupportedAsOf && request.as_of) {
          warnings.push(
            `CH_FEDLEX requested as_of=${request.as_of} predates available consolidations for SR ${act.srNumber} (earliest consolidation: ${selectedCons.dateApplicability}).`,
          );
        }
        if (selectedCons.status === "not_yet_in_force") {
          warnings.push(
            `CH_FEDLEX consolidation ${selectedCons.dateApplicability} for SR ${act.srNumber} is prospective (not_yet_in_force).`,
          );
        }

        const work = this.buildWork(act, workspaceScope);
        const version = this.buildVersion(
          work.work_id,
          act,
          selectedCons,
          sparqlRes.snapshot.retrieved_at,
        );

        const requestedLang = request.language?.toLowerCase() ?? null;
        const availableLangs = ["de", "fr", "it", "en", "rm"].filter(
          (l) => act.titlesByLang.has(l) && (!requestedLang || requestedLang === l),
        );
        const langsToRender =
          availableLangs.length > 0
            ? availableLangs
            : [requestedLang ?? "de"];

        const eliPath = act.actUri.replace(/^https?:\/\/fedlex\.data\.admin\.ch\//i, "");
        const eliSlug = eliPath.replace(/\//g, "-");
        const dateCompact = selectedCons.dateApplicability.replace(/-/g, "");
        const primaryXmlLang = requestedLang ?? (langsToRender.includes("de") ? "de" : langsToRender[0]!);

        const snapshots: AcquisitionSnapshot[] = [sparqlRes.snapshot];
        let aknSnapshot: AcquisitionSnapshot | null = null;
        let aknArticles: Array<{ anchor: string; heading: string; text: string }> = [];
        const filestoreUrl = `https://fedlex.data.admin.ch/filestore/fedlex.data.admin.ch/${eliPath}/${dateCompact}/${primaryXmlLang}/xml/fedlex-data-admin-ch-${eliSlug}-${dateCompact}-${primaryXmlLang}-xml.xml`;

        try {
          const xmlRes = await fetchWithSnapshot(filestoreUrl, {
            sourceId: this.sourceId,
            headers: { Accept: "application/xml" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: "Swiss Fedlex filestore Akoma Ntoso 3.0 XML.",
            licenseUrl: CH_FEDLEX_LEGAL_URL,
          });
          if (xmlRes.ok && xmlRes.bodyText.includes("<akomaNtoso")) {
            aknSnapshot = xmlRes.snapshot;
            snapshots.push(xmlRes.snapshot);
            aknArticles = parseFedlexAknArticles(xmlRes.bodyText);
          }
        } catch {
          // Keep verified SPARQL multilingual metadata if filestore XML is unavailable for this date/lang.
        }

        const renditions: LanguageRendition[] = [];
        const fragments: Fragment[] = [];

        for (const lang of langsToRender) {
          const titleEntry = act.titlesByLang.get(lang);
          const langKind: RenditionKind =
            titleEntry?.kind ??
            (lang === "de" || lang === "fr" || lang === "it"
              ? "original_authoritative"
              : "official_translation");
          const langTitle = titleEntry?.title ?? work.canonical_title;
          const renId = deterministicId("ren", version.version_id, lang);
          const hasAkn = Boolean(aknSnapshot && lang === primaryXmlLang && aknArticles.length > 0);
          const rendition: LanguageRendition = {
            rendition_id: renId,
            version_id: version.version_id,
            language: lang,
            rendition_kind: langKind,
            source_rendition_id: null,
            official_url: hasAkn ? filestoreUrl : selectedCons.uri,
            content_type: hasAkn ? "application/akn+xml" : "application/sparql-results+json",
          };
          renditions.push(rendition);

          if (hasAkn && aknSnapshot) {
            for (const [idx, art] of aknArticles.entries()) {
              fragments.push({
                fragment_id: deterministicId("frag", renId, art.anchor),
                rendition_id: renId,
                version_id: version.version_id,
                work_id: work.work_id,
                anchor: art.anchor,
                parent_headings: [langTitle, art.heading],
                sequence_index: idx,
                original_text: art.text,
                normalized_text: normalizeLegalText(art.text),
                normalization_version: NORMALIZATION_VERSION,
                extraction_method: "ch_fedlex_filestore_akn_3_0_xml",
                is_ocr: false,
                uncertainty_spans: [],
                official_url: filestoreUrl,
                snapshot_hash: aknSnapshot.sha256,
                text_authority: lang === "en" ? "translation" : "authoritative_text",
              });
            }
          } else {
            const text = `${langTitle} [SR ${act.srNumber}, consolidation ${selectedCons.dateApplicability}, status=${selectedCons.status}]`;
            fragments.push({
              fragment_id: deterministicId("frag", renId, "title-manifestation"),
              rendition_id: renId,
              version_id: version.version_id,
              work_id: work.work_id,
              anchor: `expression-${lang}`,
              parent_headings: [langTitle],
              sequence_index: 0,
              original_text: text,
              normalized_text: normalizeLegalText(text),
              normalization_version: NORMALIZATION_VERSION,
              extraction_method: "ch_fedlex_sparql_json",
              is_ocr: false,
              uncertainty_spans: [],
              official_url: selectedCons.uri,
              snapshot_hash: sparqlRes.snapshot.sha256,
              text_authority: lang === "en" ? "translation" : "authoritative_text",
            });
          }
        }

        if (request.anchor) {
          const wanted = normalizeChAnchor(request.anchor);
          const matched = fragments.filter((f) => normalizeChAnchor(f.anchor) === wanted);
          if (matched.length === 0) {
            warnings.push(
              `CH_FEDLEX anchor "${request.anchor}" was not found in SR ${act.srNumber}; returning found=false instead of unrelated articles.`,
            );
            return {
              source_id: this.sourceId,
              found: false,
              work: null,
              version: null,
              renditions: [],
              fragments: [],
              snapshots,
              warnings,
              fixture_backed: false,
            };
          }
          return {
            source_id: this.sourceId,
            found: true,
            work,
            version,
            renditions,
            fragments: matched,
            snapshots,
            warnings,
            fixture_backed: false,
          };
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
        if (this.mode === "live" || !target.isSr101) {
          warnings.push(
            `CH_FEDLEX live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live CH_FEDLEX fetch failed; fell back to verified Phase 0 SR 101 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    if (!target.isSr101) {
      warnings.push(
        `CH_FEDLEX fixture mode only bundles SR 101 (eli/cc/1999/404); "${request.publisher_identifier ?? request.work_id}" requires live mode.`,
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

    const langs = request.language ? [request.language.toLowerCase()] : undefined;
    const bundle = this.loadFixtureBundle(request.as_of, langs, workspaceScope);
    if (bundle.unsupportedAsOf && request.as_of) {
      warnings.push(
        `CH_FEDLEX requested as_of=${request.as_of} predates available consolidations for SR 101 (earliest consolidation: ${bundle.selectedCons.dateApplicability}).`,
      );
    }
    if (bundle.selectedCons.status === "not_yet_in_force") {
      warnings.push(
        `CH_FEDLEX consolidation ${bundle.selectedCons.dateApplicability} for SR 101 is prospective (not_yet_in_force).`,
      );
    }

    if (request.anchor) {
      const wanted = normalizeChAnchor(request.anchor);
      const matched = bundle.fragments.filter((f) => normalizeChAnchor(f.anchor) === wanted);
      if (matched.length === 0) {
        warnings.push(
          `CH_FEDLEX anchor "${request.anchor}" was not found in SR 101 fixture; returning found=false instead of unrelated articles.`,
        );
        return {
          source_id: this.sourceId,
          found: false,
          work: null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: bundle.snapshots,
          warnings,
          fixture_backed: true,
        };
      }
      return {
        source_id: this.sourceId,
        found: true,
        work: bundle.work,
        version: bundle.version,
        renditions: bundle.renditions,
        fragments: matched,
        snapshots: bundle.snapshots,
        warnings,
        fixture_backed: true,
      };
    }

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
    const sparqlFix = loadGlobalFixture(
      this.sourceId,
      "ch_fedlex_sparql_sr101.json",
      this.options.fixturesDir,
    );
    const act = parseFedlexActSparql(JSON.parse(sparqlFix.text) as SparqlJson)!;
    const work = this.buildWork(act, "public");
    const versions = act.consolidations.map((c) =>
      this.buildVersion(work.work_id, act, c, sparqlFix.snapshot.retrieved_at),
    );
    const unsupportedDate = Boolean(
      request.requested_date && act.dateEntry && request.requested_date < act.dateEntry,
    );

    return {
      source_id: this.sourceId,
      work_id: work.work_id,
      history_mode: "in_force_timeline",
      supported_range: {
        from: act.dateEntry,
        to: act.consolidations[0]?.dateApplicability ?? null,
        complete: true,
        note: "Fedlex SPARQL exposes both historical consolidations (2024-01-01, 2024-03-03), current in-force consolidation (2026-03-08), and future prospective consolidation (2029-01-01).",
      },
      unsupported_date_requested: unsupportedDate,
      versions,
      caveats: [
        "Future consolidation 2029-01-01 is explicitly labeled not_yet_in_force.",
        "Machine retrieval uses SPARQL jolux:isExemplifiedBy -> filestore XML, avoiding www.fedlex.admin.ch Angular SPA shell.",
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
        detail: "Running in deterministic fixture mode over verified Fedlex SPARQL & Akoma Ntoso 3.0 SR 101 fixtures.",
      };
    }

    try {
      const q = "SELECT (COUNT(*) AS ?c) WHERE { <https://fedlex.data.admin.ch/eli/cc/1999/404> ?p ?o } LIMIT 1";
      const res = await fetchWithSnapshot(
        `${CH_FEDLEX_SPARQL_ENDPOINT}?query=${encodeURIComponent(q)}`,
        {
          sourceId: this.sourceId,
          headers: { Accept: "application/sparql-results+json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          licenseUrl: CH_FEDLEX_LEGAL_URL,
        },
      );
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live Fedlex SPARQL endpoint returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live CH_FEDLEX probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
