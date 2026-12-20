import type {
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
  applyCommonFilters,
  buildFragment,
  emptySearchResult,
  errorMessage,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  isCallerAbort,
  loadRegionalFixture,
  loadSourceRecord,
  notFoundFetchResult,
  redactUrlParams,
  resolveMode,
  sanitizeSnapshotUrls,
} from "./regional-fixtures.js";

export const KR_MOLEG_SOURCE_ID = "KR_MOLEG_KLRI";
export const KR_LAW_GO_KR_BASE = "https://www.law.go.kr";
export const KR_DRF_SEARCH_URL = "https://www.law.go.kr/DRF/lawSearch.do";
export const KR_DRF_SERVICE_URL = "https://www.law.go.kr/DRF/lawService.do";
export const KR_LAW_OC_KEY_ENV = "KR_LAW_OC_KEY";
export const KR_DRF_API_KEY_MISSING_WARNING =
  "kr_drf_api_key_unset: KR_LAW_OC_KEY is required for structured DRF Open API; public law.go.kr HTML or verified fixture only";
export const KR_KLRI_COPYRIGHT_POLICY_NOTE =
  "Korean Hangul statutory text from MOLEG (law.go.kr) only; © KLRI English translations (elaw.klri.re.kr) are copyrighted and strictly blocked from fetching, caching, or reproduction.";
export const KR_LICENSE_CAVEAT =
  "No machine-readable site licence page was located on law.go.kr during T100 probes (Korean Copyright Act Art. 7 statutory exclusion legal-basis note — confirm before production bulk ingestion).";

const KR_FIXTURE_PIPA = "kr_law_go_kr_pipa_art1_excerpt.json";
const KR_JURISDICTION = "kr-national";
const KR_ISSUING_BODY = "대한민국 국회 / 법제처 국가법령정보센터 (MOLEG, law.go.kr)";

// ---------------------------------------------------------------------------
// Hard copyright guard against © KLRI English translations & OC redaction
// ---------------------------------------------------------------------------

/**
 * Hard URL guard: NEVER fetch, cache, or reproduce © KLRI English translations
 * on `elaw.klri.re.kr` (or any `klri.re.kr` host). Throws BEFORE any network call.
 */
export function assertKrNotKlriCopyrighted(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    // Also catch bare host references like "elaw.klri.re.kr/..."
    if (/klri\.re\.kr/i.test(rawUrl)) {
      throw new Error(
        `KR_MOLEG_KLRI copyright guard blocked © KLRI translation target "${rawUrl}"; elaw.klri.re.kr translations must NEVER be fetched, cached, or reproduced.`,
      );
    }
    return;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "elaw.klri.re.kr" || hostname === "klri.re.kr" || hostname.endsWith(".klri.re.kr")) {
    throw new Error(
      `KR_MOLEG_KLRI copyright guard blocked © KLRI host "${parsed.hostname}" (${rawUrl}); KLRI English translations must NEVER be fetched, cached, or reproduced without authorization.`,
    );
  }
}

/** Scrub `OC=<secret>` from any URL or diagnostic string -> `OC=REDACTED`. */
export function redactKrDrfSecrets(text: string): string {
  if (/^https?:\/\//i.test(text)) {
    return redactUrlParams(text, ["OC"]);
  }
  return text.replace(/([?&]OC=)[^&\s"'<>]+/gi, "$1REDACTED");
}

export function buildKrDrfSearchUrl(ocKey: string, query: string, limit: number): string {
  const params = new URLSearchParams({
    OC: ocKey,
    target: "law",
    type: "XML",
    query,
    display: String(Math.max(1, Math.min(limit, 50))),
  });
  return `${KR_DRF_SEARCH_URL}?${params.toString()}`;
}

export function buildKrDrfServiceUrl(ocKey: string, lsiSeq: string): string {
  const params = new URLSearchParams({
    OC: ocKey,
    target: "law",
    type: "XML",
    MST: lsiSeq,
  });
  return `${KR_DRF_SERVICE_URL}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Date & DRF XML parsing helpers
// ---------------------------------------------------------------------------

/** Convert YYYYMMDD (e.g. "20260911") or Korean "2026. 9. 11." into ISO YYYY-MM-DD. */
export function parseKrDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  if (iso?.[1]) return iso[1];

  const compact = /\b(\d{4})(\d{2})(\d{2})\b/.exec(raw);
  if (compact?.[1] && compact[2] && compact[3]) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }

  const dotted = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?/.exec(raw);
  if (dotted?.[1] && dotted[2] && dotted[3]) {
    return `${dotted[1]}-${dotted[2].padStart(2, "0")}-${dotted[3].padStart(2, "0")}`;
  }

  return null;
}

function xmlTag(block: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}(?=[\\s>/])[^>]*>([\\s\\S]*?)</${tagName}>`, "i");
  const m = re.exec(block);
  if (!m?.[1]) return null;
  const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const cleaned = stripXmlTags(raw);
  return cleaned.length > 0 ? cleaned : null;
}

export interface ParsedKrDrfSearchItem {
  lsiSeq: string;
  lawId: string | null;
  lawNameKo: string;
  promulgationDate: string | null;
  effectiveDate: string | null;
  actNumber: string | null;
  ministry: string | null;
  lawKind: string | null;
}

export function parseKrDrfSearchXml(xml: string): ParsedKrDrfSearchItem[] {
  const errMsg = xmlTag(xml, "resultMsg");
  if (errMsg && !/<law\b/i.test(xml)) {
    throw new Error(`MOLEG DRF API error: ${errMsg}`);
  }
  const items: ParsedKrDrfSearchItem[] = [];
  for (const m of xml.matchAll(/<law\b[^>]*>([\s\S]*?)<\/law>/gi)) {
    const block = m[1] ?? "";
    const lsiSeq = xmlTag(block, "법령일련번호");
    const lawNameKo = xmlTag(block, "법령명한글");
    if (!lsiSeq || !lawNameKo) continue;
    items.push({
      lsiSeq,
      lawId: xmlTag(block, "법령ID"),
      lawNameKo,
      promulgationDate: parseKrDate(xmlTag(block, "공포일자")),
      effectiveDate: parseKrDate(xmlTag(block, "시행일자")),
      actNumber: xmlTag(block, "공포번호"),
      ministry: xmlTag(block, "소관부처명"),
      lawKind: xmlTag(block, "법령구분명"),
    });
  }
  return items;
}

export interface ParsedKrDrfStatute {
  lsiSeq: string;
  lawNameKo: string;
  promulgationDate: string | null;
  effectiveDate: string | null;
  actNumber: string | null;
  ministry: string | null;
  articles: Array<{ anchor: string; text: string }>;
}

export function parseKrDrfServiceXml(xml: string, fallbackLsiSeq: string): ParsedKrDrfStatute {
  const errMsg = xmlTag(xml, "resultMsg");
  if (errMsg && !/<기본정보(?=[\s>/])/i.test(xml) && !/<조문단위(?=[\s>/])/i.test(xml)) {
    throw new Error(`MOLEG DRF API error: ${errMsg}`);
  }
  const infoBlock = /<기본정보(?=[\s>/])[^>]*>([\s\S]*?)<\/기본정보>/i.exec(xml)?.[1] ?? xml;
  const lawNameKo =
    xmlTag(infoBlock, "법령명_한글") ?? xmlTag(infoBlock, "법령명한글") ?? `법령 ${fallbackLsiSeq}`;
  const promulgationDate = parseKrDate(xmlTag(infoBlock, "공포일자"));
  const effectiveDate = parseKrDate(xmlTag(infoBlock, "시행일자"));
  const actNumber = xmlTag(infoBlock, "공포번호");
  const ministry = xmlTag(infoBlock, "소관부처");

  const articles: Array<{ anchor: string; text: string }> = [];
  for (const m of xml.matchAll(/<조문단위(?=[\s>/])[^>]*>([\s\S]*?)<\/조문단위>/gi)) {
    const block = m[1] ?? "";
    const num = xmlTag(block, "조문번호");
    const mainText = xmlTag(block, "조문내용");
    const paras = [...block.matchAll(/<항내용(?=[\s>/])[^>]*>([\s\S]*?)<\/항내용>/gi)]
      .map((p) => stripXmlTags((p[1] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")))
      .filter((t) => t.length > 0);
    const combined = [mainText, ...paras].filter((t): t is string => Boolean(t)).join(" ");
    if (!combined) continue;
    const anchor = num ? `제${num}조` : `조문 ${articles.length + 1}`;
    articles.push({ anchor, text: combined });
  }

  return {
    lsiSeq: fallbackLsiSeq,
    lawNameKo,
    promulgationDate,
    effectiveDate,
    actNumber,
    ministry,
    articles,
  };
}

interface KrPipaFixtureJson {
  law_name_ko: string;
  lsiSeq: string;
  effective_date_param: string;
  version_header: string[];
  provisions: Array<{ label: string; text: string }>;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class KrMolegAdapter implements SourceAdapter {
  public readonly sourceId = KR_MOLEG_SOURCE_ID;
  private readonly mode: AdapterMode;
  private readonly options: RegionalAdapterOptions;
  private readonly record: SourceRecord;
  private readonly ocKey: string | null;

  constructor(options: RegionalAdapterOptions = {}) {
    this.options = options;
    this.mode = resolveMode(options);
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
    const env = options.env ?? process.env;
    const rawKey = env[KR_LAW_OC_KEY_ENV]?.trim();
    this.ocKey = rawKey && rawKey.length > 0 ? rawKey : null;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    const hasKey = Boolean(this.ocKey);
    return buildDefaultComplianceGate(this.record, {
      live_requests_allowed: hasKey,
      auth_configured: hasKey,
      robots_txt_compliant: true,
      reason: hasKey
        ? `KR_MOLEG_KLRI: ${KR_LAW_OC_KEY_ENV} configured for MOLEG DRF Open API (OC secret redacted in snapshots/logs). ${KR_KLRI_COPYRIGHT_POLICY_NOTE}`
        : `${KR_DRF_API_KEY_MISSING_WARNING}. ${KR_KLRI_COPYRIGHT_POLICY_NOTE}`,
    });
  }

  private buildWork(
    lsiSeq: string,
    lawNameKo: string,
    workspaceScope: WorkspaceScope,
    extra: Record<string, string> = {},
  ): LegalWork {
    return {
      work_id: deterministicId("work", this.sourceId, lsiSeq),
      jurisdiction_id: KR_JURISDICTION,
      issuing_body: KR_ISSUING_BODY,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `MOLEG National Law Information Center (law.go.kr) Korean original text, lsiSeq=${lsiSeq}.`,
      publisher_identifiers: { lsiSeq, ...extra },
      canonical_title: lawNameKo,
      original_language: "ko",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `${KR_LAW_GO_KR_BASE}/LSW/lsInfoP.do?lsiSeq=${encodeURIComponent(lsiSeq)}`,
    };
  }

  private buildVersion(
    workId: string,
    lsiSeq: string,
    meta: {
      versionLabel: string;
      promulgationDate: string | null;
      effectiveDate: string | null;
      observedAt: string;
      statusSource: string;
    },
  ): LegalVersion {
    return {
      version_id: deterministicId("ver", workId, lsiSeq, meta.effectiveDate ?? "current"),
      work_id: workId,
      version_label: meta.versionLabel,
      publisher_version_id: `lsiSeq=${lsiSeq}${meta.effectiveDate ? `&efYd=${meta.effectiveDate.replace(/-/g, "")}` : ""}`,
      enacted_date: meta.promulgationDate,
      published_date: meta.promulgationDate,
      effective_from: meta.effectiveDate,
      effective_to: null,
      decision_date: null,
      observed_at: meta.observedAt,
      temporal_granularity: meta.effectiveDate ? "day" : "unknown",
      temporal_uncertainty:
        "Effective date (시행일자) and promulgation header observed per lsiSeq; complete revision timeline (연혁) requires OC-keyed DRF Open API.",
      status: "in_force",
      status_source: meta.statusSource,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: meta.promulgationDate ?? meta.effectiveDate,
        to: meta.effectiveDate ?? meta.promulgationDate,
        complete: false,
        note: "Single observed lsiSeq version; full 연혁 history requires KR_LAW_OC_KEY via MOLEG DRF Open API.",
      },
    };
  }

  private buildFixtureBundle(workspaceScope: WorkspaceScope) {
    const fix = loadRegionalFixture(
      KR_FIXTURE_PIPA,
      this.options.repoRoot,
      this.options.regionalFixturesDir,
    );
    const data = fix.json as KrPipaFixtureJson;
    const headerCombined = data.version_header.join("");
    const effectiveDate = parseKrDate(data.effective_date_param) ?? parseKrDate(data.version_header[0]);
    const promulgationDate = parseKrDate(data.version_header[1]);
    const actNumMatch = /법률\s*제\d+호/.exec(headerCombined);

    const work = this.buildWork(data.lsiSeq, data.law_name_ko, workspaceScope, {
      efYd: data.effective_date_param,
      ...(actNumMatch?.[0] ? { act_number: actNumMatch[0] } : {}),
    });
    const version = this.buildVersion(work.work_id, data.lsiSeq, {
      versionLabel: headerCombined || `[시행 ${effectiveDate ?? "unknown"}]`,
      promulgationDate,
      effectiveDate,
      observedAt: fix.snapshot.retrieved_at,
      statusSource: `MOLEG public HTML fragment header ${headerCombined} (lsiSeq=${data.lsiSeq})`,
    });
    const rendition: LanguageRendition = {
      rendition_id: deterministicId("ren", version.version_id, "ko"),
      version_id: version.version_id,
      language: "ko",
      rendition_kind: "original_authoritative",
      source_rendition_id: data.lsiSeq,
      official_url: fix.snapshot.source_url,
      content_type: "text/html;charset=UTF-8",
    };
    const fragments: Fragment[] = data.provisions.map((prov, idx) =>
      buildFragment({
        renditionId: rendition.rendition_id,
        versionId: version.version_id,
        workId: work.work_id,
        anchor: prov.label,
        parentHeadings: [data.law_name_ko, headerCombined],
        sequenceIndex: idx,
        originalText: prov.text,
        extractionMethod: "kr_moleg_lsInfoR_html_excerpt",
        officialUrl: fix.snapshot.source_url,
        snapshotHash: fix.snapshot.sha256,
        textAuthority: "authoritative_text",
      }),
    );

    return { data, work, version, rendition, fragments, snapshot: fix.snapshot };
  }

  /**
   * Perform a guarded, secret-redacting HTTP request against MOLEG (never KLRI!).
   * Guarantees `OC=<secret>` is ALWAYS replaced with `OC=REDACTED` in snapshot URLs and errors.
   */
  private async guardedDrfFetch(url: string, rightsNote: string, signal?: AbortSignal) {
    assertKrNotKlriCopyrighted(url);
    try {
      const res = await fetchWithSnapshot(url, {
        sourceId: this.sourceId,
        headers: { Accept: "application/xml, text/xml" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        rightsNote,
        licenseUrl: null,
      });
      const safeSnapshot = sanitizeSnapshotUrls(res.snapshot, redactKrDrfSecrets);
      return {
        ...res,
        finalUrl: redactKrDrfSecrets(res.finalUrl),
        snapshot: safeSnapshot,
      };
    } catch (err) {
      if (isCallerAbort(signal)) throw err;
      throw new Error(redactKrDrfSecrets(errorMessage(err)));
    }
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    // Hard guard against © KLRI URLs anywhere in the query
    if (/klri\.re\.kr/i.test(query.query)) {
      const match = /https?:\/\/[^\s]*klri\.re\.kr[^\s]*/i.exec(query.query)?.[0] ?? query.query;
      assertKrNotKlriCopyrighted(match);
    }

    const filters = applyCommonFilters(query, {
      jurisdictionId: KR_JURISDICTION,
      languages: ["ko"],
      documentKinds: ["statute"],
    });
    const warnings: string[] = [...filters.warnings, KR_KLRI_COPYRIGHT_POLICY_NOTE, KR_LICENSE_CAVEAT];
    const filtersApplied = [...filters.applied];
    const filtersUnsupported = [...filters.unsupported];

    if (!this.ocKey) {
      warnings.unshift(KR_DRF_API_KEY_MISSING_WARNING);
    }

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
        reason: "MOLEG search returns current lsiSeq entries; historical 연혁 resolution requires OC-keyed history endpoints.",
      });
      temporalCaveat = `as_of=${query.as_of} could not be verified historically; current observed version shown.`;
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      if (!this.ocKey) {
        if (this.mode === "live") {
          return emptySearchResult(this.sourceId, {
            warnings,
            filtersApplied,
            filtersUnsupported,
            fixtureBacked: false,
          });
        }
        // hybrid falls through to verified fixture with KR_DRF_API_KEY_MISSING_WARNING already recorded
      } else {
        try {
          const url = buildKrDrfSearchUrl(this.ocKey, query.query, limit);
          const res = await this.guardedDrfFetch(
            url,
            `MOLEG DRF Open API lawSearch.do (Korean original text only; OC redacted). ${KR_LICENSE_CAVEAT}`,
            signal,
          );
          if (!res.ok) {
            throw new Error(
              `MOLEG DRF search HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
            );
          }
          const parsed = parseKrDrfSearchXml(res.bodyText);
          const items: AdapterSearchItem[] = parsed.slice(0, limit).map((row, idx) => {
            const work = this.buildWork(row.lsiSeq, row.lawNameKo, workspaceScope, {
              ...(row.lawId ? { law_id: row.lawId } : {}),
              ...(row.actNumber ? { act_number: row.actNumber } : {}),
            });
            const label = [
              row.effectiveDate ? `[시행 ${row.effectiveDate}]` : null,
              row.actNumber ? `[제${row.actNumber}호${row.promulgationDate ? `, ${row.promulgationDate}` : ""}]` : null,
            ]
              .filter(Boolean)
              .join("");
            const version = this.buildVersion(work.work_id, row.lsiSeq, {
              versionLabel: label || `lsiSeq=${row.lsiSeq}`,
              promulgationDate: row.promulgationDate,
              effectiveDate: row.effectiveDate,
              observedAt: res.snapshot.retrieved_at,
              statusSource: `MOLEG DRF lawSearch.do (lsiSeq=${row.lsiSeq})`,
            });
            const rendition: LanguageRendition = {
              rendition_id: deterministicId("ren", version.version_id, "ko"),
              version_id: version.version_id,
              language: "ko",
              rendition_kind: "original_authoritative",
              source_rendition_id: row.lsiSeq,
              official_url: work.official_url,
              content_type: "application/xml;charset=UTF-8",
            };
            const textLine = `${row.lawNameKo} ${label}${row.ministry ? ` (${row.ministry})` : ""}`.trim();
            const fragment = buildFragment({
              renditionId: rendition.rendition_id,
              versionId: version.version_id,
              workId: work.work_id,
              anchor: "law-metadata",
              parentHeadings: [row.lawNameKo],
              sequenceIndex: idx,
              originalText: textLine,
              extractionMethod: "kr_moleg_drf_lawSearch_xml",
              officialUrl: work.official_url,
              snapshotHash: res.snapshot.sha256,
              textAuthority: "publisher_summary",
            });
            return {
              work,
              version,
              rendition,
              fragment,
              snapshot: res.snapshot,
              score: scoreTextMatch(query.query, row.lawNameKo, row.lsiSeq, textLine) || 0.75,
              snippet: makeSnippet(textLine),
              temporal_caveat: temporalCaveat,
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
          if (isCallerAbort(signal)) throw err;
          if (this.mode === "live") {
            warnings.push(`KR_MOLEG_KLRI live DRF search failed: ${redactKrDrfSecrets(errorMessage(err))}`);
            return emptySearchResult(this.sourceId, { warnings, filtersApplied, filtersUnsupported });
          }
          warnings.push(
            `KR_MOLEG_KLRI live DRF search failed; fell back to verified PIPA fixture (${redactKrDrfSecrets(errorMessage(err))}).`,
          );
        }
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    const items: AdapterSearchItem[] = [];
    for (const frag of bundle.fragments) {
      const score = scoreTextMatch(
        query.query,
        bundle.work.canonical_title,
        bundle.data.lsiSeq,
        bundle.data.version_header.join(" "),
        frag.anchor,
        frag.original_text,
        "Personal Information Protection Act",
        "PIPA",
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
    // Hard copyright guard BEFORE any fixture or live resolution
    if (request.publisher_identifier && /klri\.re\.kr/i.test(request.publisher_identifier)) {
      assertKrNotKlriCopyrighted(request.publisher_identifier.trim());
    }

    const warnings: string[] = [KR_KLRI_COPYRIGHT_POLICY_NOTE, KR_LICENSE_CAVEAT];
    if (!this.ocKey) {
      warnings.unshift(KR_DRF_API_KEY_MISSING_WARNING);
    }

    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    if (request.language && request.language.toLowerCase() !== "ko") {
      warnings.push(
        `KR_MOLEG_KLRI serves Korean (ko) original Hangul text ONLY; language=${request.language} is unavailable (© KLRI English translations on elaw.klri.re.kr are strictly excluded).`,
      );
      return notFoundFetchResult(this.sourceId, warnings, this.mode === "fixture");
    }

    const lsiSeq = (request.publisher_identifier ?? "283839")
      .trim()
      .replace(/^lsiSeq=/i, "");

    if (this.mode === "live" || this.mode === "hybrid") {
      if (!this.ocKey) {
        if (this.mode === "live") {
          return notFoundFetchResult(this.sourceId, warnings, false);
        }
      } else {
        try {
          const url = buildKrDrfServiceUrl(this.ocKey, lsiSeq);
          const res = await this.guardedDrfFetch(
            url,
            `MOLEG DRF Open API lawService.do (Korean original text only; OC redacted). ${KR_LICENSE_CAVEAT}`,
            signal,
          );
          if (!res.ok) {
            throw new Error(
              `MOLEG DRF service HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}`,
            );
          }
          const statute = parseKrDrfServiceXml(res.bodyText, lsiSeq);
          const work = this.buildWork(statute.lsiSeq, statute.lawNameKo, workspaceScope, {
            ...(statute.actNumber ? { act_number: statute.actNumber } : {}),
          });
          const label = [
            statute.effectiveDate ? `[시행 ${statute.effectiveDate}]` : null,
            statute.actNumber ? `[제${statute.actNumber}호${statute.promulgationDate ? `, ${statute.promulgationDate}` : ""}]` : null,
          ]
            .filter(Boolean)
            .join("");
          const version = this.buildVersion(work.work_id, statute.lsiSeq, {
            versionLabel: label || `lsiSeq=${statute.lsiSeq}`,
            promulgationDate: statute.promulgationDate,
            effectiveDate: statute.effectiveDate,
            observedAt: res.snapshot.retrieved_at,
            statusSource: `MOLEG DRF lawService.do (lsiSeq=${statute.lsiSeq})`,
          });
          const rendition: LanguageRendition = {
            rendition_id: deterministicId("ren", version.version_id, "ko"),
            version_id: version.version_id,
            language: "ko",
            rendition_kind: "original_authoritative",
            source_rendition_id: statute.lsiSeq,
            official_url: work.official_url,
            content_type: "application/xml;charset=UTF-8",
          };
          const allFrags = statute.articles.map((art, idx) =>
            buildFragment({
              renditionId: rendition.rendition_id,
              versionId: version.version_id,
              workId: work.work_id,
              anchor: art.anchor,
              parentHeadings: [statute.lawNameKo, label].filter(Boolean),
              sequenceIndex: idx,
              originalText: art.text,
              extractionMethod: "kr_moleg_drf_lawService_xml",
              officialUrl: work.official_url,
              snapshotHash: res.snapshot.sha256,
              textAuthority: "authoritative_text",
            }),
          );
          const fragments = filterFragmentsByAnchor(allFrags, request.anchor);
          if (request.anchor && fragments.length === 0) {
            warnings.push(`Anchor "${request.anchor}" not found in MOLEG DRF statute lsiSeq=${lsiSeq}.`);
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
          if (isCallerAbort(signal)) throw err;
          if (/copyright guard blocked/i.test(errorMessage(err))) throw err;
          if (this.mode === "live") {
            warnings.push(`KR_MOLEG_KLRI live DRF fetch failed: ${redactKrDrfSecrets(errorMessage(err))}`);
            return notFoundFetchResult(this.sourceId, warnings);
          }
          warnings.push(
            `KR_MOLEG_KLRI live DRF fetch failed; fell back to verified PIPA fixture (${redactKrDrfSecrets(errorMessage(err))}).`,
          );
        }
      }
    }

    const bundle = this.buildFixtureBundle(workspaceScope);
    if (
      lsiSeq !== bundle.data.lsiSeq ||
      (request.work_id && request.work_id !== bundle.work.work_id)
    ) {
      warnings.push(
        `Verified KR_MOLEG_KLRI fixture covers only ${bundle.data.law_name_ko} (lsiSeq=${bundle.data.lsiSeq}); lsiSeq=${lsiSeq} requires live DRF mode with ${KR_LAW_OC_KEY_ENV}.`,
      );
      return notFoundFetchResult(this.sourceId, warnings, true);
    }

    const fragments = filterFragmentsByAnchor(bundle.fragments, request.anchor);
    if (request.anchor && fragments.length === 0) {
      warnings.push(`Anchor "${request.anchor}" is not in the verified 개인정보 보호법 제1조 fixture.`);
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
    const caveats: string[] = [KR_KLRI_COPYRIGHT_POLICY_NOTE, KR_LICENSE_CAVEAT];
    if (!this.ocKey) {
      caveats.unshift(KR_DRF_API_KEY_MISSING_WARNING);
    }

    let unsupportedDateRequested = false;
    if (request.requested_date) {
      if (!isValidIsoDate(request.requested_date)) {
        unsupportedDateRequested = true;
        caveats.push(`requested_date=${request.requested_date} is not a YYYY-MM-DD date.`);
      } else {
        const eff = bundle.version.effective_from;
        const prom = bundle.version.enacted_date;
        if (request.requested_date !== eff && request.requested_date !== prom) {
          unsupportedDateRequested = true;
          caveats.push(
            `Requested date ${request.requested_date} is outside the single observed version (${prom ?? "?"} / 시행 ${eff ?? "?"}); full 연혁 history requires ${KR_LAW_OC_KEY_ENV}.`,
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
        detail: this.ocKey
          ? "Deterministic fixture mode over verified 개인정보 보호법 제1조 fixture (KR_LAW_OC_KEY present)."
          : `${KR_DRF_API_KEY_MISSING_WARNING}. Serving verified 개인정보 보호법 제1조 fixture.`,
      };
    }
    if (!this.ocKey) {
      return {
        ...base,
        status: "blocked",
        latency_ms: 0,
        detail: KR_DRF_API_KEY_MISSING_WARNING,
      };
    }
    try {
      const url = buildKrDrfSearchUrl(this.ocKey, "개인정보 보호법", 1);
      const res = await this.guardedDrfFetch(
        url,
        "MOLEG DRF Open API health check (OC redacted).",
        signal,
      );
      return {
        ...base,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        latency_ms: res.elapsedMs,
        detail: `MOLEG DRF lawSearch.do returned HTTP ${res.status} (OC redacted).`,
      };
    } catch (err) {
      return {
        ...base,
        status: "degraded",
        latency_ms: null,
        detail: `KR_MOLEG_KLRI live probe error: ${redactKrDrfSecrets(errorMessage(err))}`,
      };
    }
  }
}
