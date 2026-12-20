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
  extractFirstXmlFromZip,
  fetchWithSnapshot,
  loadGlobalFixture,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const DE_GII_TOC_URL = "https://www.gesetze-im-internet.de/gii-toc.xml";
const DE_GII_HINWEISE_URL = "https://www.gesetze-im-internet.de/hinweise.html";
export const DE_GII_CURRENT_ONLY_WARNING =
  "DE_GII (Gesetze im Internet) strictly operates in current_only mode (unsupported_history) and does NOT provide a historical version archive; historical point-in-time queries prior to the current consolidated state cannot be verified from this source.";

export interface ParsedDeGiiNorm {
  anchor: string;
  doknr: string;
  heading: string;
  text: string;
}

export interface ExtractedGiiNorm extends ParsedDeGiiNorm {
  sequenceIndex: number;
}

export interface ParsedDeGiiStatute {
  doknr: string;
  jurabk: string;
  title: string;
  ausfertigungDatum: string | null;
  buildDateRaw: string | null;
  buildDateIso: string | null;
  standangabe: string | null;
  norms: ParsedDeGiiNorm[];
}

export interface ParsedDeGiiTocEntry {
  title: string;
  link: string;
  slug: string;
}

function parseBuildDateToIso(raw: string | null): string | null {
  if (!raw || raw.length < 8) return null;
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(raw);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export function normalizeGiiAnchor(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^§§?\s*/u, "§ ")
    .replace(/^art(?:ikel|\.)?\s*/i, "art ");
  const secMatch = /^§\s*(\d+\s*[a-z]?)(?:\s+[a-z]{2,10})?$/i.exec(cleaned);
  if (secMatch?.[1]) {
    return `§ ${secMatch[1].replace(/\s+/g, "").toLowerCase()}`;
  }
  const artMatch = /^art\s+(\d+\s*[a-z]?)(?:\s+[a-z]{2,10})?$/i.exec(cleaned);
  if (artMatch?.[1]) {
    return `art ${artMatch[1].replace(/\s+/g, "").toLowerCase()}`;
  }
  return cleaned.toLowerCase();
}

function matchesGiiAnchor(normAnchor: string, requestedAnchor: string): boolean {
  const normKey = normalizeGiiAnchor(normAnchor);
  const reqKey = normalizeGiiAnchor(requestedAnchor);
  if (normKey === reqKey) return true;
  if (/^\d+[a-z]?$/i.test(reqKey)) {
    return normKey === `§ ${reqKey}` || normKey === `art ${reqKey}`;
  }
  return false;
}

export function parseDeGiiXml(
  xml: string,
  maxNorms: number = Number.POSITIVE_INFINITY,
): ParsedDeGiiStatute {
  const rootDoknr = /<dokumente[^>]*doknr="([^"]+)"/.exec(xml)?.[1] ?? "BJNR000010949";
  const buildDateRaw = /builddate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const buildDateIso = parseBuildDateToIso(buildDateRaw);
  const jurabk = stripXmlTags(/<jurabk>([\s\S]*?)<\/jurabk>/.exec(xml)?.[1] ?? "GG");
  const title = stripXmlTags(
    /<langue>([\s\S]*?)<\/langue>/.exec(xml)?.[1] ??
      "Grundgesetz für die Bundesrepublik Deutschland",
  );
  const ausfertigungDatum =
    /<ausfertigung-datum[^>]*>([^<]+)<\/ausfertigung-datum>/.exec(xml)?.[1]?.trim() ?? null;
  const standangabe =
    stripXmlTags(/<standkommentar>([\s\S]*?)<\/standkommentar>/.exec(xml)?.[1] ?? "") || null;

  const norms: ParsedDeGiiNorm[] = [];
  let currentHeading = title;

  for (const m of xml.matchAll(/<norm\b[^>]*doknr="([^"]+)"[^>]*>([\s\S]*?)<\/norm>/g)) {
    const doknr = m[1] ?? "";
    const block = m[2] ?? "";

    const glTitle = /<gliederungstitel>([\s\S]*?)<\/gliederungstitel>/.exec(block)?.[1];
    if (glTitle) {
      currentHeading = stripXmlTags(glTitle);
      continue;
    }

    const enbez = stripXmlTags(/<enbez>([\s\S]*?)<\/enbez>/.exec(block)?.[1] ?? "");
    if (!enbez) continue;

    const textBlock = /<text\b[^>]*>([\s\S]*?)<\/text>/.exec(block)?.[1];
    if (!textBlock) continue;
    const text = stripXmlTags(textBlock);
    if (!text) continue;

    const normTitle = stripXmlTags(/<titel\b[^>]*>([\s\S]*?)<\/titel>/.exec(block)?.[1] ?? "");
    norms.push({
      anchor: enbez,
      doknr,
      heading: normTitle ? `${currentHeading} — ${normTitle}` : currentHeading,
      text: normTitle ? `${enbez} ${normTitle}\n${text}` : `${enbez} ${text}`,
    });

    if (norms.length >= maxNorms) break;
  }

  return {
    doknr: rootDoknr,
    jurabk,
    title,
    ausfertigungDatum,
    buildDateRaw,
    buildDateIso,
    standangabe,
    norms,
  };
}

/**
 * Locate a specific norm (e.g. "§ 558", "§ 558a", "Art 1") at ANY position in a Gesetze im Internet
 * XML statute without any 250-norm truncation cap. Returns null when the anchor does not exist.
 */
export function extractGiiNormByAnchor(xml: string, anchor: string): ExtractedGiiNorm | null {
  const statute = parseDeGiiXml(xml);
  for (const [idx, norm] of statute.norms.entries()) {
    if (matchesGiiAnchor(norm.anchor, anchor)) {
      return { ...norm, sequenceIndex: idx };
    }
  }
  return null;
}

export function parseDeGiiTocXml(xml: string): ParsedDeGiiTocEntry[] {
  const entries: ParsedDeGiiTocEntry[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1] ?? "";
    const title = stripXmlTags(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
    const link = /<link>([^<]+)<\/link>/.exec(block)?.[1]?.trim() ?? "";
    if (!title || !link) continue;
    const slugMatch = /gesetze-im-internet\.de\/([^/]+)\//i.exec(link);
    entries.push({
      title,
      link: link.replace(/^http:\/\//, "https://"),
      slug: slugMatch?.[1] ?? "",
    });
  }
  return entries;
}

function isHistoricalDateForDeGii(requestedDate: string, consolidatedDate: string | null): boolean {
  // Gesetze im Internet has NO historical archive at all.
  // Any date prior to the current consolidated build date (or any historical as_of) is unsupported.
  const cutoff = consolidatedDate ?? "2026-05-06";
  return requestedDate < cutoff;
}

export class DeGiiAdapter implements SourceAdapter {
  public readonly sourceId = "DE_GII";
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
        "DE_GII (BMJ / juris GmbH) publishes official German federal statutes (§ 5 UrhG public-domain statutory texts) in current_only mode without a historical archive.",
    });
  }

  private buildStatuteBundle(
    statute: ParsedDeGiiStatute,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const workId = deterministicId("work", this.sourceId, statute.doknr);
    const isConstitution = statute.jurabk.toUpperCase() === "GG";
    const slug = statute.jurabk.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "gg";

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "de-federal",
      issuing_body:
        "Bundesministerium der Justiz / juris GmbH (Gesetze im Internet)",
      document_kind: isConstitution ? "constitution" : "statute",
      authority_level: isConstitution ? "constitutional" : "primary_legislation",
      authority_evidence: `German federal consolidated XML (${statute.jurabk}, ${statute.doknr}, § 5 UrhG); ${statute.standangabe ?? "current consolidated state only"}.`,
      publisher_identifiers: {
        doknr: statute.doknr,
        jurabk: statute.jurabk,
        ...(statute.ausfertigungDatum ? { ausfertigung_datum: statute.ausfertigungDatum } : {}),
        ...(statute.standangabe ? { standangabe: statute.standangabe } : {}),
        ...(statute.buildDateIso ? { build_date: statute.buildDateIso } : {}),
      },
      canonical_title: statute.title,
      original_language: "de",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `https://www.gesetze-im-internet.de/${slug}/`,
    };

    const verId = deterministicId(
      "ver",
      workId,
      statute.buildDateRaw ?? statute.buildDateIso ?? "current",
    );
    const version: LegalVersion = {
      version_id: verId,
      work_id: workId,
      version_label: statute.standangabe
        ? `Current consolidation (${statute.standangabe})`
        : `Current consolidation (${statute.buildDateIso ?? "current"})`,
      publisher_version_id: statute.buildDateRaw ?? statute.doknr,
      enacted_date: statute.ausfertigungDatum,
      published_date: statute.buildDateIso,
      effective_from: statute.buildDateIso ?? statute.ausfertigungDatum,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: DE_GII_CURRENT_ONLY_WARNING,
      status: "in_force",
      status_source: "gesetze-im-internet.de current consolidated XML (current_only)",
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: statute.buildDateIso,
        to: statute.buildDateIso,
        complete: false,
        note: DE_GII_CURRENT_ONLY_WARNING,
      },
    };

    const renId = deterministicId("ren", verId, "de");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: verId,
      language: "de",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: `https://www.gesetze-im-internet.de/${slug}/xml.zip`,
      content_type: "application/xml",
    };

    const fragments: Fragment[] = statute.norms.map((norm, idx) => ({
      fragment_id: deterministicId("frag", renId, norm.doknr || norm.anchor),
      rendition_id: renId,
      version_id: verId,
      work_id: workId,
      anchor: norm.anchor,
      parent_headings: [statute.title, norm.heading],
      sequence_index: idx,
      original_text: norm.text,
      normalized_text: normalizeLegalText(norm.text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "de_gii_norm_xml",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: `https://www.gesetze-im-internet.de/${slug}/`,
      snapshot_hash: snapshot.sha256,
      text_authority: "authoritative_text",
    }));

    return { work, version, rendition, fragments };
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

    let historicalAsOfRejected = false;
    if (query.as_of) {
      if (isHistoricalDateForDeGii(query.as_of, "2026-05-06")) {
        historicalAsOfRejected = true;
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: DE_GII_CURRENT_ONLY_WARNING,
        });
        warnings.push(`${DE_GII_CURRENT_ONLY_WARNING} Requested as_of=${query.as_of}.`);
      } else {
        filtersApplied.push(`as_of=${query.as_of}`);
      }
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await fetchWithSnapshot(DE_GII_TOC_URL, {
          sourceId: this.sourceId,
          headers: { Accept: "application/xml, text/xml" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "German federal statutes (§ 5 UrhG); current_only consolidation directory.",
          licenseUrl: DE_GII_HINWEISE_URL,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const entries = parseDeGiiTocXml(res.bodyText);
        const scored = entries
          .map((e) => ({ entry: e, score: scoreTextMatch(query.query, e.title, e.slug) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);

        const items: AdapterSearchItem[] = scored.map(({ entry, score }, idx) => {
          const workId = deterministicId("work", this.sourceId, entry.slug || entry.link);
          const work: LegalWork = {
            work_id: workId,
            jurisdiction_id: "de-federal",
            issuing_body: "Bundesministerium der Justiz / juris GmbH (Gesetze im Internet)",
            document_kind: entry.slug === "gg" ? "constitution" : "statute",
            authority_level: entry.slug === "gg" ? "constitutional" : "primary_legislation",
            authority_evidence: "Gesetze im Internet daily TOC XML (gii-toc.xml, current_only).",
            publisher_identifiers: {
              gii_slug: entry.slug,
              xml_zip_url: entry.link,
            },
            canonical_title: entry.title,
            original_language: "de",
            workspace_scope: workspaceScope,
            source_id: this.sourceId,
            official_url: `https://www.gesetze-im-internet.de/${entry.slug}/`,
          };
          const verId = deterministicId("ver", workId, "current");
          const version: LegalVersion = {
            version_id: verId,
            work_id: workId,
            version_label: "Current consolidated text only",
            publisher_version_id: entry.link,
            enacted_date: null,
            published_date: res.snapshot.retrieved_at.slice(0, 10),
            effective_from: null,
            effective_to: null,
            decision_date: null,
            observed_at: res.snapshot.retrieved_at,
            temporal_granularity: "day",
            temporal_uncertainty: DE_GII_CURRENT_ONLY_WARNING,
            status: "in_force",
            status_source: "gesetze-im-internet.de gii-toc.xml (current_only)",
            history_mode: "current_only",
            is_latest_in_history: true,
            supported_history_range: {
              from: res.snapshot.retrieved_at.slice(0, 10),
              to: res.snapshot.retrieved_at.slice(0, 10),
              complete: false,
              note: DE_GII_CURRENT_ONLY_WARNING,
            },
          };
          const renId = deterministicId("ren", verId, "de");
          const rendition: LanguageRendition = {
            rendition_id: renId,
            version_id: verId,
            language: "de",
            rendition_kind: "original_authoritative",
            source_rendition_id: null,
            official_url: entry.link,
            content_type: "application/zip",
          };
          const fragment: Fragment = {
            fragment_id: deterministicId("frag", renId, "toc-entry"),
            rendition_id: renId,
            version_id: verId,
            work_id: workId,
            anchor: "toc-entry",
            parent_headings: [entry.title],
            sequence_index: idx,
            original_text: `${entry.title} (${entry.link})`,
            normalized_text: normalizeLegalText(`${entry.title} (${entry.link})`),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "de_gii_toc_xml",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: work.official_url,
            snapshot_hash: res.snapshot.sha256,
            text_authority: "publisher_summary",
          };
          return {
            work,
            version,
            rendition,
            fragment,
            snapshot: res.snapshot,
            score,
            snippet: makeSnippet(entry.title),
            temporal_caveat: historicalAsOfRejected ? DE_GII_CURRENT_ONLY_WARNING : null,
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
            `DE_GII live gii-toc.xml fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live DE_GII search failed; fell back to verified Grundgesetz XML fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fix = loadGlobalFixture(
      this.sourceId,
      "de_gii_gg_BJNR000010949.xml",
      this.options.fixturesDir,
    );
    const statute = parseDeGiiXml(fix.text);
    const bundle = this.buildStatuteBundle(statute, fix.snapshot, workspaceScope);

    const items: AdapterSearchItem[] = [];
    for (const frag of bundle.fragments) {
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        frag.anchor,
        frag.original_text,
        statute.jurabk,
        statute.doknr,
      );
      if (score > 0) {
        items.push({
          work: bundle.work,
          version: bundle.version,
          rendition: bundle.rendition,
          fragment: frag,
          snapshot: fix.snapshot,
          score,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat: historicalAsOfRejected ? DE_GII_CURRENT_ONLY_WARNING : null,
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

  private finalizeFetchFromStatute(
    statute: ParsedDeGiiStatute,
    snapshot: AcquisitionSnapshot,
    request: AdapterFetchRequest,
    workspaceScope: LegalWork["workspace_scope"],
    warnings: string[],
    fixtureBacked: boolean,
  ): AdapterFetchResult {
    if (request.as_of && isHistoricalDateForDeGii(request.as_of, statute.buildDateIso)) {
      const caveat = `${DE_GII_CURRENT_ONLY_WARNING} Requested as_of=${request.as_of} predates current consolidated build (${statute.buildDateIso ?? "current"}).`;
      if (!warnings.some((w) => w.includes("unsupported_history"))) {
        warnings.push(caveat);
      }
    }

    const bundle = this.buildStatuteBundle(statute, snapshot, workspaceScope);

    if (request.anchor) {
      const matched = bundle.fragments.filter((f) => matchesGiiAnchor(f.anchor, request.anchor!));
      if (matched.length === 0) {
        warnings.push(
          `DE_GII anchor "${request.anchor}" was not found in ${statute.jurabk} (${statute.doknr}, ${statute.norms.length} norms scanned); returning found=false with empty fragments instead of unrelated statute norms.`,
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

    if (this.mode === "live" || this.mode === "hybrid") {
      const slug = (pubId || "gg")
        .replace(/^https?:\/\/www\.gesetze-im-internet\.de\//i, "")
        .replace(/\/.*$/, "")
        .replace(/\s+.*$/, "")
        .toLowerCase();
      const zipUrl = `https://www.gesetze-im-internet.de/${encodeURIComponent(slug)}/xml.zip`;
      try {
        const res = await fetchWithSnapshot(zipUrl, {
          sourceId: this.sourceId,
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "German federal statute XML archive (§ 5 UrhG; current_only).",
          licenseUrl: DE_GII_HINWEISE_URL,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const isZip =
          res.bodyBytes.byteLength >= 4 &&
          res.bodyBytes[0] === 0x50 &&
          res.bodyBytes[1] === 0x4b;
        const xml = isZip ? extractFirstXmlFromZip(res.bodyBytes).xml : res.bodyText;
        const statute = parseDeGiiXml(xml);
        return this.finalizeFetchFromStatute(
          statute,
          res.snapshot,
          request,
          workspaceScope,
          warnings,
          false,
        );
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `DE_GII live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          if (request.as_of && isHistoricalDateForDeGii(request.as_of, null)) {
            warnings.push(`${DE_GII_CURRENT_ONLY_WARNING} Requested as_of=${request.as_of}.`);
          }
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
          `Live DE_GII fetch failed; fell back to verified Grundgesetz XML fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const ggWorkId = deterministicId("work", this.sourceId, "BJNR000010949");
    const isExplicitNonGg =
      (pubId.length > 0 && !/^(?:gg|grundgesetz|bjnr000010949)$/i.test(pubId.replace(/^https?:\/\/www\.gesetze-im-internet\.de\//i, "").replace(/\/.*$/, ""))) ||
      (Boolean(request.work_id) && !pubId && request.work_id !== ggWorkId);
    if (isExplicitNonGg) {
      if (request.as_of && isHistoricalDateForDeGii(request.as_of, "2026-05-06")) {
        warnings.push(`${DE_GII_CURRENT_ONLY_WARNING} Requested as_of=${request.as_of}.`);
      }
      warnings.push(
        `DE_GII fixture mode only bundles Grundgesetz (gg / BJNR000010949); "${pubId || request.work_id}" requires live mode.`,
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

    const fix = loadGlobalFixture(
      this.sourceId,
      "de_gii_gg_BJNR000010949.xml",
      this.options.fixturesDir,
    );
    const statute = parseDeGiiXml(fix.text);
    return this.finalizeFetchFromStatute(
      statute,
      fix.snapshot,
      request,
      workspaceScope,
      warnings,
      true,
    );
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const fix = loadGlobalFixture(
      this.sourceId,
      "de_gii_gg_BJNR000010949.xml",
      this.options.fixturesDir,
    );
    const statute = parseDeGiiXml(fix.text, 25);
    const bundle = this.buildStatuteBundle(statute, fix.snapshot, "public");

    const unsupportedDateRequested = Boolean(
      request.requested_date && isHistoricalDateForDeGii(request.requested_date, statute.buildDateIso),
    );

    const caveats = [DE_GII_CURRENT_ONLY_WARNING];
    if (unsupportedDateRequested) {
      caveats.push(
        `Requested historical date ${request.requested_date} predates current consolidated build (${statute.buildDateIso}); Gesetze im Internet cannot verify historical text as of ${request.requested_date}.`,
      );
    }

    return {
      source_id: this.sourceId,
      work_id: bundle.work.work_id,
      history_mode: "current_only",
      supported_range: {
        from: statute.buildDateIso,
        to: statute.buildDateIso,
        complete: false,
        note: DE_GII_CURRENT_ONLY_WARNING,
      },
      unsupported_date_requested: unsupportedDateRequested,
      versions: [bundle.version],
      caveats,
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
        detail: "Running in deterministic fixture mode over verified Grundgesetz BJNR000010949.xml (current_only).",
      };
    }

    try {
      const res = await fetchWithSnapshot(DE_GII_TOC_URL, {
        sourceId: this.sourceId,
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: DE_GII_HINWEISE_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live gii-toc.xml returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live DE_GII probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
