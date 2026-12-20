import type {
  AcquisitionSnapshot,
  AdapterFetchRequest,
  AdapterFetchResult,
  AdapterHealthCheckResult,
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

const ICJ_LIST_URL = "https://www.icj-cij.org/list-of-all-cases";
const ICJ_COPYRIGHT_URL = "https://www.icj-cij.org/copyright";

interface IcjCaseSummary {
  case_id: number;
  case_url: string;
  title: string;
}

interface IcjFixtureJson {
  source_id: string;
  list_source_url: string;
  list_retrieved_utc: string;
  total_unique_cases_indexed: number;
  sample_recent_cases: IcjCaseSummary[];
  sample_earliest_cases: IcjCaseSummary[];
  sample_case_detail: {
    case_id: number;
    case_title: string;
    case_url: string;
    retrieved_utc: string;
    judgment_dates_observed: string[];
    total_unique_pdf_links: number;
    sample_pdf_links: string[];
  };
}

/**
 * Matches ICJ case links in every observed shape:
 * - legacy/fixture markup: `href="/case/1"`
 * - live Drupal views table (observed 2026-12-20): `href="case/1"` (relative, no leading slash)
 * - language-prefixed and absolute variants: `/en/case/1`, `/fr/case/1`,
 *   `https://www.icj-cij.org/case/1`, optional trailing slash, query or fragment.
 * Inner markup (`<p>`, `<span>`, headings) is stripped and HTML entities are decoded.
 */
const ICJ_CASE_LINK_RE =
  /<a\b[^>]*?\bhref\s*=\s*(["'])(?:https?:\/\/(?:www\.)?icj-cij\.org)?\/?(?:(?:en|fr)\/)?case\/(\d+)\/?(?:[?#][^"']*)?\1[^>]*>([\s\S]*?)<\/a\s*>/gi;

/**
 * Parse the ICJ "list of all cases" HTML index into unique `(case_id, title, case_url)` rows.
 * Compatible with both the Phase 0 fixture markup and the live Drupal case-list table.
 */
export function parseIcjCaseListHtml(html: string): IcjCaseSummary[] {
  const seen = new Map<number, IcjCaseSummary>();
  for (const m of html.matchAll(ICJ_CASE_LINK_RE)) {
    const id = Number.parseInt(m[2] ?? "", 10);
    const title = stripXmlTags(m[3] ?? "")
      .replace(/[\uFEFF\u200B-\u200D]/g, "")
      .trim();
    if (!Number.isFinite(id) || id <= 0 || !title || seen.has(id)) continue;
    seen.set(id, {
      case_id: id,
      case_url: `https://www.icj-cij.org/case/${id}`,
      title,
    });
  }
  return [...seen.values()];
}

/** @deprecated Backwards-compatible alias of {@link parseIcjCaseListHtml}. */
export const parseIcjCaseIndexHtml = parseIcjCaseListHtml;

export function parseIcjCasePageHtml(html: string, caseId: number): {
  title: string;
  judgmentDatesRaw: string[];
  judgmentDatesIso: string[];
  pdfLinks: string[];
} {
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  const titleTag = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const title = stripXmlTags(h1 ?? titleTag ?? `ICJ Case ${caseId}`);

  const plain = stripXmlTags(html);
  const judgmentDatesRaw = [
    ...new Set(
      [...plain.matchAll(/Judgment of \d{1,2}\s+[A-Z][a-z]+\s+\d{4}/g)].map((m) => m[0]),
    ),
  ];
  const judgmentDatesIso = judgmentDatesRaw
    .map((d) => parseHumanDateToIso(d))
    .filter((d): d is string => Boolean(d))
    .sort();

  const pdfSet = new Set<string>();
  for (const m of html.matchAll(
    /href="((?:https:\/\/www\.icj-cij\.org)?\/sites\/default\/files\/case-related\/[^"]+\.pdf)"/gi,
  )) {
    const href = m[1];
    if (!href) continue;
    pdfSet.add(href.startsWith("http") ? href : `https://www.icj-cij.org${href}`);
  }

  return {
    title,
    judgmentDatesRaw,
    judgmentDatesIso,
    pdfLinks: [...pdfSet],
  };
}

export class IntIcjAdapter implements SourceAdapter {
  public readonly sourceId = "INT_ICJ";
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
        "INT_ICJ reads official International Court of Justice public case index and case pages (robots.txt verified HTTP 200; verify ICJ copyright terms before bulk republishing).",
    });
  }

  private buildCaseBundle(
    params: {
      caseId: number;
      title: string;
      caseUrl: string;
      judgmentDatesRaw: string[];
      pdfLinks: string[];
      totalPdfLinks?: number;
      retrievedAt: string;
      snapshot: AcquisitionSnapshot;
      workspaceScope: LegalWork["workspace_scope"];
    },
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const workId = deterministicId("work", this.sourceId, `case-${params.caseId}`);
    const judgmentIsoDates = params.judgmentDatesRaw
      .map((d) => parseHumanDateToIso(d))
      .filter((d): d is string => Boolean(d))
      .sort();
    const latestJudgmentDate =
      judgmentIsoDates[judgmentIsoDates.length - 1] ?? null;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "int-icj",
      issuing_body: "International Court of Justice (ICJ)",
      document_kind: "case",
      authority_level: "international_adjudication",
      authority_evidence: `Official International Court of Justice docket record (Case ${params.caseId}, ${params.caseUrl}); ${params.judgmentDatesRaw.length} judgment date(s) and ${params.totalPdfLinks ?? params.pdfLinks.length} official PDF document(s).`,
      publisher_identifiers: {
        icj_case_id: String(params.caseId),
        court: "International Court of Justice",
        judgment_dates: judgmentIsoDates.join(","),
        official_pdf_count: String(params.totalPdfLinks ?? params.pdfLinks.length),
        official_pdf_urls: params.pdfLinks.slice(0, 10).join(","),
      },
      canonical_title: params.title,
      original_language: "en",
      workspace_scope: params.workspaceScope,
      source_id: this.sourceId,
      official_url: params.caseUrl,
    };

    const versionId = deterministicId(
      "ver",
      workId,
      latestJudgmentDate ?? `case-${params.caseId}`,
    );
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: latestJudgmentDate
        ? `ICJ Case ${params.caseId} (latest judgment ${latestJudgmentDate})`
        : `ICJ Case ${params.caseId} docket entry`,
      publisher_version_id: `case/${params.caseId}`,
      enacted_date: null,
      published_date: null, // Explicitly kept separate from judgment decision_date!
      effective_from: latestJudgmentDate,
      effective_to: null,
      decision_date: latestJudgmentDate,
      observed_at: params.retrievedAt,
      temporal_granularity: latestJudgmentDate ? "day" : "unknown",
      temporal_uncertainty:
        judgmentIsoDates.length > 1
          ? `Multiple ICJ judgment dates recorded (${judgmentIsoDates.join(", ")}); published_date kept separate from judicial decision_date.`
          : null,
      status: "in_force",
      status_source: "icj-cij.org official case record",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: judgmentIsoDates[0] ?? null,
        to: latestJudgmentDate,
        complete: judgmentIsoDates.length > 0,
        note: "ICJ case docket separates judicial decision_date from web publication/observation timestamps and links official case-related PDFs.",
      },
    };

    const renId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: params.caseUrl,
      content_type: params.snapshot.content_type,
    };

    const fragments: Fragment[] = [];
    const overviewText = `International Court of Justice — Case ${params.caseId}: ${params.title}. Judgment dates: ${params.judgmentDatesRaw.join("; ") || "not listed in index"}. Official PDFs (${params.totalPdfLinks ?? params.pdfLinks.length} total): ${params.pdfLinks.slice(0, 5).join(", ") || "see case page"}.`;
    fragments.push({
      fragment_id: deterministicId("frag", renId, "case-overview"),
      rendition_id: renId,
      version_id: versionId,
      work_id: workId,
      anchor: `case-${params.caseId}-overview`,
      parent_headings: ["International Court of Justice", params.title],
      sequence_index: 0,
      original_text: overviewText,
      normalized_text: normalizeLegalText(overviewText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "icj_case_page_parsed",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: params.caseUrl,
      snapshot_hash: params.snapshot.sha256,
      text_authority: "authoritative_text",
    });

    for (const [idx, jDate] of params.judgmentDatesRaw.entries()) {
      const iso = parseHumanDateToIso(jDate);
      const pdfUrl = params.pdfLinks[idx] ?? params.caseUrl;
      const text = `${params.title} — ${jDate}${iso ? ` (${iso})` : ""} — Official PDF: ${pdfUrl}`;
      fragments.push({
        fragment_id: deterministicId("frag", renId, `judgment-${iso ?? idx}`),
        rendition_id: renId,
        version_id: versionId,
        work_id: workId,
        anchor: `judgment-${iso ?? idx + 1}`,
        parent_headings: [params.title, jDate],
        sequence_index: idx + 1,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "icj_case_page_parsed",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: pdfUrl,
        snapshot_hash: params.snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    return { work, version, rendition, fragments };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const warnings: string[] = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await fetchWithSnapshot(ICJ_LIST_URL, {
          sourceId: this.sourceId,
          headers: { Accept: "text/html" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "Official ICJ list-of-all-cases index.",
          licenseUrl: ICJ_COPYRIGHT_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cases = parseIcjCaseListHtml(res.bodyText);
        const items: AdapterSearchItem[] = [];
        for (const c of cases) {
          const score = scoreTextMatch(query.query, c.title, `case ${c.case_id}`, String(c.case_id));
          if (score <= 0) continue;
          const bundle = this.buildCaseBundle({
            caseId: c.case_id,
            title: c.title,
            caseUrl: c.case_url,
            judgmentDatesRaw: [],
            pdfLinks: [],
            retrievedAt: res.snapshot.retrieved_at,
            snapshot: res.snapshot,
            workspaceScope,
          });
          items.push({
            work: bundle.work,
            version: bundle.version,
            rendition: bundle.rendition,
            fragment: bundle.fragments[0]!,
            snapshot: res.snapshot,
            score,
            snippet: makeSnippet(c.title),
            temporal_caveat: null,
          });
        }
        items.sort((a, b) => b.score - a.score);
        return {
          source_id: this.sourceId,
          items: items.slice(0, limit),
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: [],
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `INT_ICJ live case index search failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: [],
            filters_unsupported: [],
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live INT_ICJ search failed; fell back to verified Phase 0 fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fix = loadGlobalFixture(
      this.sourceId,
      "int_icj_cases_and_case1_parsed.json",
      this.options.fixturesDir,
    );
    const data = JSON.parse(fix.text) as IcjFixtureJson;
    const allCases = [...data.sample_earliest_cases, ...data.sample_recent_cases];
    const items: AdapterSearchItem[] = [];

    for (const c of allCases) {
      const isCase1 = c.case_id === data.sample_case_detail.case_id;
      const score = scoreTextMatch(
        query.query,
        c.title,
        `case ${c.case_id}`,
        isCase1 ? data.sample_case_detail.judgment_dates_observed.join(" ") : "",
      );
      if (score <= 0) continue;

      const bundle = this.buildCaseBundle({
        caseId: c.case_id,
        title: c.title,
        caseUrl: c.case_url,
        judgmentDatesRaw: isCase1 ? data.sample_case_detail.judgment_dates_observed : [],
        pdfLinks: isCase1 ? data.sample_case_detail.sample_pdf_links : [],
        totalPdfLinks: isCase1 ? data.sample_case_detail.total_unique_pdf_links : 0,
        retrievedAt: isCase1 ? data.sample_case_detail.retrieved_utc : data.list_retrieved_utc,
        snapshot: fix.snapshot,
        workspaceScope,
      });

      items.push({
        work: bundle.work,
        version: bundle.version,
        rendition: bundle.rendition,
        fragment: bundle.fragments[0]!,
        snapshot: fix.snapshot,
        score: isCase1 ? score + 0.1 : score,
        snippet: makeSnippet(bundle.fragments[0]!.original_text),
        temporal_caveat: null,
      });
    }

    items.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: [],
      filters_unsupported: [],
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
    const idMatch = /(\d+)/.exec(request.publisher_identifier ?? "1");
    const caseId = idMatch?.[1] ? Number.parseInt(idMatch[1], 10) : 1;

    if (this.mode === "live" || this.mode === "hybrid") {
      const caseUrl = `https://www.icj-cij.org/case/${caseId}`;
      try {
        const res = await fetchWithSnapshot(caseUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "text/html" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "Official ICJ case page.",
          licenseUrl: ICJ_COPYRIGHT_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const parsed = parseIcjCasePageHtml(res.bodyText, caseId);
        const bundle = this.buildCaseBundle({
          caseId,
          title: parsed.title,
          caseUrl: res.finalUrl,
          judgmentDatesRaw: parsed.judgmentDatesRaw,
          pdfLinks: parsed.pdfLinks,
          retrievedAt: res.snapshot.retrieved_at,
          snapshot: res.snapshot,
          workspaceScope,
        });
        return {
          source_id: this.sourceId,
          found: true,
          work: bundle.work,
          version: bundle.version,
          renditions: [bundle.rendition],
          fragments: bundle.fragments,
          snapshots: [res.snapshot],
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `INT_ICJ live case fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live INT_ICJ fetch failed; fell back to verified Case 1 fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fix = loadGlobalFixture(
      this.sourceId,
      "int_icj_cases_and_case1_parsed.json",
      this.options.fixturesDir,
    );
    const data = JSON.parse(fix.text) as IcjFixtureJson;
    if (caseId === data.sample_case_detail.case_id) {
      const detail = data.sample_case_detail;
      const bundle = this.buildCaseBundle({
        caseId: detail.case_id,
        title: detail.case_title,
        caseUrl: detail.case_url,
        judgmentDatesRaw: detail.judgment_dates_observed,
        pdfLinks: detail.sample_pdf_links,
        totalPdfLinks: detail.total_unique_pdf_links,
        retrievedAt: detail.retrieved_utc,
        snapshot: fix.snapshot,
        workspaceScope,
      });
      return {
        source_id: this.sourceId,
        found: true,
        work: bundle.work,
        version: bundle.version,
        renditions: [bundle.rendition],
        fragments: bundle.fragments,
        snapshots: [fix.snapshot],
        warnings,
        fixture_backed: true,
      };
    }

    const allCases = [...data.sample_earliest_cases, ...data.sample_recent_cases];
    const match = allCases.find((c) => c.case_id === caseId);
    if (!match) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`ICJ Case ${caseId} not present in offline Phase 0 fixture sample.`],
        fixture_backed: true,
      };
    }

    const bundle = this.buildCaseBundle({
      caseId: match.case_id,
      title: match.title,
      caseUrl: match.case_url,
      judgmentDatesRaw: [],
      pdfLinks: [],
      retrievedAt: data.list_retrieved_utc,
      snapshot: fix.snapshot,
      workspaceScope,
    });

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: [bundle.rendition],
      fragments: bundle.fragments,
      snapshots: [fix.snapshot],
      warnings: ["Fixture contains full judgment dates & PDF links for Case 1; index-only metadata for other sample cases."],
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
        detail: "Running in deterministic fixture mode over verified ICJ case index & Case 1 (Corfu Channel) fixture.",
      };
    }

    try {
      const res = await fetchWithSnapshot(ICJ_LIST_URL, {
        sourceId: this.sourceId,
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: ICJ_COPYRIGHT_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live ICJ list-of-all-cases returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live INT_ICJ probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
