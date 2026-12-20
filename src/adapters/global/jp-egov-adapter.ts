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
  AuthorityLevel,
  ComplianceGateStatus,
  DocumentKind,
  Fragment,
  LanguageRendition,
  LegalVersion,
  LegalWork,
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
} from "./http-client.js";

const JP_EGOV_API_BASE = "https://laws.e-gov.go.jp/api/2";
const JP_EGOV_LICENSE_URL = "https://laws.e-gov.go.jp/api/2/swagger-ui";
const JP_PDL_NOTICE =
  "出典：e-Gov法令検索（デジタル庁）/ Public Data License (PDL 1.0); statutes excluded from copyright under Art. 13 Japanese Copyright Act.";

export interface JpLawInfo {
  law_type: string;
  law_id: string;
  law_num: string;
  promulgation_date: string | null;
}

export interface JpRevisionInfo {
  law_revision_id: string;
  law_type: string;
  law_title: string;
  law_title_kana?: string | null;
  category?: string | null;
  updated?: string | null;
  amendment_promulgate_date?: string | null;
  amendment_enforcement_date?: string | null;
  amendment_scheduled_enforcement_date?: string | null;
  amendment_law_id?: string | null;
  amendment_law_title?: string | null;
  amendment_law_num?: string | null;
  repeal_status?: string | null;
  repeal_date?: string | null;
  current_revision_status: string;
}

interface JpLawsSearchResponse {
  laws?: Array<{
    law_info: JpLawInfo;
    revision_info: JpRevisionInfo;
    current_revision_info?: JpRevisionInfo;
  }>;
}

interface JpRevisionsResponse {
  law_info: JpLawInfo;
  revisions: JpRevisionInfo[];
}

interface JpTreeNode {
  tag?: string;
  attr?: Record<string, string>;
  children?: Array<string | JpTreeNode>;
}

interface JpLawDataResponse {
  law_info: JpLawInfo;
  revision_info: JpRevisionInfo;
  law_full_text?: JpTreeNode;
}

interface JpKeywordResponse {
  items?: Array<{
    law_info: JpLawInfo;
    revision_info: JpRevisionInfo;
    sentences?: Array<{ position?: string; text?: string }>;
  }>;
}

export interface ParsedJpParagraph {
  num: string;
  label: string;
  text: string;
}

export interface ParsedJpArticle {
  anchor: string;
  articleNum: string;
  heading: string;
  text: string;
  paragraphs: ParsedJpParagraph[];
}

export interface ParsedJpAnchor {
  articleNum: string;
  paragraphNum: string | null;
}

const JP_KNOWN_ALIASES: ReadonlyArray<{ pattern: RegExp; lawId: string; jpTitle: string }> = [
  { pattern: /\b(?:civil\s*code)\b|民法/i, lawId: "129AC0000000089", jpTitle: "民法" },
  {
    pattern: /\b(?:act\s+on\s+land\s+and\s+building\s+leases|land\s+and\s+building\s+leases)\b|借地借家法/i,
    lawId: "403AC0000000090",
    jpTitle: "借地借家法",
  },
  {
    pattern: /\b(?:constitution\s+of\s+japan)\b|日本国憲法/i,
    lawId: "321CONSTITUTION",
    jpTitle: "日本国憲法",
  },
];

const JP_LAW_ID_RE = /\b((?:[1-5]\d{2}[A-Z]{2}\d{10}|321CONSTITUTION)(?:_\d{8}_[A-Z0-9]+)?)\b/i;

export function resolveJpLawIdentifier(
  input: string,
): { lawId: string; revisionId: string | null; jpTitle: string | null } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const idMatch = JP_LAW_ID_RE.exec(trimmed);
  if (idMatch?.[1]) {
    const full = idMatch[1].toUpperCase();
    const parts = full.split("_");
    return {
      lawId: parts[0]!,
      revisionId: parts.length >= 3 ? full : null,
      jpTitle: null,
    };
  }

  for (const alias of JP_KNOWN_ALIASES) {
    if (alias.pattern.test(trimmed)) {
      return { lawId: alias.lawId, revisionId: null, jpTitle: alias.jpTitle };
    }
  }
  return null;
}

function normalizeFullWidthDigits(s: string): string {
  return s.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function parseJpArticleAnchor(anchor: string): ParsedJpAnchor | null {
  const raw = normalizeFullWidthDigits(anchor.trim());
  if (!raw) return null;
  if (/^(?:preamble|前文)$/i.test(raw)) {
    return { articleNum: "preamble", paragraphNum: null };
  }
  // e.g. "article-38", "article-38-7", "article-38_2", "article-38_2-3"
  const canonical = /^article-(\d+(?:_\d+)?)(?:-(\d+))?$/i.exec(raw);
  if (canonical?.[1]) {
    return { articleNum: canonical[1], paragraphNum: canonical[2] ?? null };
  }
  // e.g. "Art. 38(7)", "Article 601", "Art 32"
  const eng = /^(?:art(?:icle)?\.?\s*)(\d+(?:[_\-.]\d+)?)(?:\s*(?:\((\d+)\)|para(?:graph)?\.?\s*(\d+)))?$/i.exec(raw);
  if (eng?.[1]) {
    return {
      articleNum: eng[1].replace(/[-.]/g, "_"),
      paragraphNum: eng[2] ?? eng[3] ?? null,
    };
  }
  // e.g. "第38条", "第38条第7項", "第38条の2第3項"
  const jp = /^第(\d+)条(?:の(\d+))?(?:第(\d+)項)?$/.exec(raw);
  if (jp?.[1]) {
    return {
      articleNum: jp[2] ? `${jp[1]}_${jp[2]}` : jp[1],
      paragraphNum: jp[3] ?? null,
    };
  }
  // e.g. "38(7)" or "601"
  const bare = /^(\d+(?:_\d+)?)(?:\((\d+)\))?$/.exec(raw);
  if (bare?.[1]) {
    return { articleNum: bare[1], paragraphNum: bare[2] ?? null };
  }
  return null;
}

function revisionEffectiveDate(rev: JpRevisionInfo): string | null {
  if (rev.amendment_enforcement_date) return rev.amendment_enforcement_date;
  if (rev.amendment_scheduled_enforcement_date) return rev.amendment_scheduled_enforcement_date;
  const fromId = /_(\d{4})(\d{2})(\d{2})_/.exec(rev.law_revision_id);
  return fromId ? `${fromId[1]}-${fromId[2]}-${fromId[3]}` : null;
}

/**
 * Explicit e-Gov Law API v2 revision status mapping.
 * Critical: Prevents prospective UnEnforced revisions (e.g. 2029-06-23) from being misreported as in_force.
 */
export function mapJpRevisionStatus(
  currentRevisionStatus: string,
  repealStatus?: string | null,
): VersionStatus {
  if (repealStatus && repealStatus !== "None" && repealStatus !== "") {
    return "repealed";
  }
  switch (currentRevisionStatus) {
    case "CurrentEnforced":
      return "in_force";
    case "PreviousEnforced":
      return "historical";
    case "UnEnforced":
      return "not_yet_in_force";
    default:
      return "unknown";
  }
}

function mapJpDocKindAndAuthority(lawType: string): {
  documentKind: DocumentKind;
  authorityLevel: AuthorityLevel;
} {
  if (lawType === "Constitution") {
    return { documentKind: "constitution", authorityLevel: "constitutional" };
  }
  if (lawType === "Act") {
    return { documentKind: "statute", authorityLevel: "primary_legislation" };
  }
  return { documentKind: "regulation", authorityLevel: "secondary_legislation" };
}

function extractJpNodeText(node: string | JpTreeNode): string {
  if (typeof node === "string") return node;
  if (node.tag === "Rt") return ""; // skip ruby furigana readings
  if (!Array.isArray(node.children)) return "";
  return node.children.map((c) => extractJpNodeText(c)).join("");
}

function collectJpArticles(
  node: string | JpTreeNode,
  out: ParsedJpArticle[],
  currentChapter: string = "",
): void {
  if (typeof node === "string") return;

  let nextChapter = currentChapter;
  if (node.tag === "Chapter" && Array.isArray(node.children)) {
    const titleNode = node.children.find(
      (c): c is JpTreeNode => typeof c !== "string" && c.tag === "ChapterTitle",
    );
    if (titleNode) {
      nextChapter = extractJpNodeText(titleNode).trim();
    }
  }

  if (node.tag === "Preamble") {
    const text = extractJpNodeText(node).trim();
    if (text) {
      out.push({ anchor: "preamble", articleNum: "preamble", heading: "前文", text, paragraphs: [] });
    }
    return;
  }

  if (node.tag === "Article") {
    const num = node.attr?.Num ?? String(out.length + 1);
    const captionNode = node.children?.find(
      (c): c is JpTreeNode => typeof c !== "string" && c.tag === "ArticleCaption",
    );
    const titleNode = node.children?.find(
      (c): c is JpTreeNode => typeof c !== "string" && c.tag === "ArticleTitle",
    );
    const articleTitle = titleNode ? extractJpNodeText(titleNode).trim() : `第${num}条`;
    const articleCaption = captionNode ? extractJpNodeText(captionNode).trim() : "";
    const heading = [nextChapter, articleTitle, articleCaption].filter(Boolean).join(" ");

    const paragraphs: ParsedJpParagraph[] = [];
    for (const child of node.children ?? []) {
      if (typeof child === "string" || child.tag !== "Paragraph") continue;
      const pNum = child.attr?.Num ?? String(paragraphs.length + 1);
      const pNumNode = child.children?.find(
        (c): c is JpTreeNode => typeof c !== "string" && c.tag === "ParagraphNum",
      );
      const rawLabel = pNumNode ? extractJpNodeText(pNumNode).trim() : "";
      const pBody = extractJpNodeText(child).trim();
      if (!pBody) continue;
      paragraphs.push({
        num: pNum,
        label: rawLabel || pNum,
        text: pBody,
      });
    }

    const text =
      paragraphs.length > 0
        ? [
            [articleCaption, articleTitle].filter(Boolean).join(" "),
            ...paragraphs.map((p) => p.text),
          ]
            .filter(Boolean)
            .join("\n")
        : extractJpNodeText(node).trim();

    if (text) {
      out.push({ anchor: `article-${num}`, articleNum: num, heading, text, paragraphs });
    }
    return;
  }

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectJpArticles(child, out, nextChapter);
    }
  }
}

export class JpEgovAdapter implements SourceAdapter {
  public readonly sourceId = "JP_EGOV";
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
      reason: `JP_EGOV official Digital Agency e-Gov Law API v2 (zero credentials; ${JP_PDL_NOTICE}).`,
    });
  }

  private buildWork(
    lawInfo: JpLawInfo,
    revInfo: JpRevisionInfo,
    workspaceScope: LegalWork["workspace_scope"],
  ): LegalWork {
    const { documentKind, authorityLevel } = mapJpDocKindAndAuthority(lawInfo.law_type);
    const workId = deterministicId("work", this.sourceId, lawInfo.law_id);
    return {
      work_id: workId,
      jurisdiction_id: "jp-national",
      issuing_body: "日本国 (Digital Agency e-Gov Law API v2)",
      document_kind: documentKind,
      authority_level: authorityLevel,
      authority_evidence: `Official Japanese legislation (${lawInfo.law_num}, law_id=${lawInfo.law_id}) via e-Gov Law API v2. ${JP_PDL_NOTICE}`,
      publisher_identifiers: {
        law_id: lawInfo.law_id,
        law_num: lawInfo.law_num,
        law_revision_id: revInfo.law_revision_id,
        current_revision_status: revInfo.current_revision_status,
        pdl_attribution: JP_PDL_NOTICE,
      },
      canonical_title: revInfo.law_title,
      original_language: "ja",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: `${JP_EGOV_API_BASE}/law_data/${encodeURIComponent(revInfo.law_revision_id)}`,
    };
  }

  private buildVersion(
    workId: string,
    lawInfo: JpLawInfo,
    rev: JpRevisionInfo,
    observedAt: string,
    rangeFrom: string | null,
    rangeTo: string | null,
    isCompleteHistory: boolean,
  ): LegalVersion {
    const status = mapJpRevisionStatus(rev.current_revision_status, rev.repeal_status);
    const effectiveFrom =
      rev.amendment_enforcement_date ??
      rev.amendment_scheduled_enforcement_date ??
      lawInfo.promulgation_date;

    const floorCaveat =
      lawInfo.promulgation_date && rangeFrom && rangeFrom > lawInfo.promulgation_date
        ? `e-Gov Law API v2 revision history for ${rev.law_title} (${lawInfo.law_id}) starts at ${rangeFrom}, NOT original promulgation ${lawInfo.promulgation_date}. ${JP_PDL_NOTICE}`
        : `e-Gov Law API v2 revision metadata for ${rev.law_title} (${lawInfo.law_id}). ${JP_PDL_NOTICE}`;

    return {
      version_id: deterministicId("ver", workId, rev.law_revision_id),
      work_id: workId,
      version_label: `${rev.law_revision_id} (${rev.current_revision_status})`,
      publisher_version_id: rev.law_revision_id,
      enacted_date: lawInfo.promulgation_date,
      published_date: rev.amendment_promulgate_date ?? lawInfo.promulgation_date,
      effective_from: effectiveFrom,
      effective_to: rev.repeal_date ?? null,
      decision_date: null,
      observed_at: observedAt,
      temporal_granularity: "day",
      temporal_uncertainty:
        status === "not_yet_in_force"
          ? `Prospective UnEnforced amendment scheduled for ${effectiveFrom ?? "future date"} (${rev.amendment_law_num ?? rev.amendment_law_id ?? "unassigned"}); NOT currently in force.`
          : null,
      status,
      status_source: `e-Gov Law API v2 current_revision_status=${rev.current_revision_status}`,
      history_mode: "partial_revisions",
      is_latest_in_history: rev.current_revision_status === "CurrentEnforced",
      supported_history_range: {
        from: rangeFrom,
        to: rangeTo,
        complete: isCompleteHistory,
        note: floorCaveat,
      },
    };
  }

  private computeRevisionBounds(revisions: JpRevisionInfo[]): {
    earliest: string | null;
    latest: string | null;
  } {
    const dates = revisions
      .map((r) => revisionEffectiveDate(r))
      .filter((d): d is string => Boolean(d))
      .sort();
    return {
      earliest: dates[0] ?? null,
      latest: dates[dates.length - 1] ?? null,
    };
  }

  private selectRevisionForAsOf(
    revisions: JpRevisionInfo[],
    asOf?: string,
  ): { revision: JpRevisionInfo; unsupportedDate: boolean; earliest: string | null } {
    const { earliest } = this.computeRevisionBounds(revisions);
    const current =
      revisions.find((r) => r.current_revision_status === "CurrentEnforced") ??
      revisions[0]!;

    if (!asOf) {
      // NEVER default to UnEnforced future revisions!
      return { revision: current, unsupportedDate: false, earliest };
    }

    if (earliest && asOf < earliest) {
      return { revision: current, unsupportedDate: true, earliest };
    }

    // Match the latest revision whose enforcement date <= asOf (preserving newest-first tie order)
    const eligible = revisions
      .map((rev, idx) => ({ rev, idx, eff: revisionEffectiveDate(rev) }))
      .filter((x): x is { rev: JpRevisionInfo; idx: number; eff: string } => Boolean(x.eff) && x.eff! <= asOf)
      .sort((a, b) => b.eff.localeCompare(a.eff) || a.idx - b.idx);

    return {
      revision: eligible[0]?.rev ?? current,
      unsupportedDate: false,
      earliest,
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

    if (query.as_of) {
      filtersApplied.push(`as_of=${query.as_of}`);
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const resolvedQuery = resolveJpLawIdentifier(query.query);
      const cleanedTitle = query.query
        .replace(/\b(?:art(?:icle)?\.?\s*\d+(?:[_\-.]\d+)?(?:\(\d+\))?)\b/gi, " ")
        .replace(/第[0-9０-９一二三四五六七八九十百千]+条(?:の[0-9０-９]+)?(?:第[0-9０-９]+項)?/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const lawsUrl = resolvedQuery && !resolvedQuery.jpTitle
        ? `${JP_EGOV_API_BASE}/laws?law_id=${encodeURIComponent(resolvedQuery.lawId)}&limit=${limit}`
        : `${JP_EGOV_API_BASE}/laws?law_title=${encodeURIComponent(resolvedQuery?.jpTitle ?? (cleanedTitle || query.query))}&limit=${limit}`;
      try {
        const res = await fetchWithSnapshot(lawsUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: JP_PDL_NOTICE,
          licenseUrl: JP_EGOV_LICENSE_URL,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} (${res.blockReason ?? "unexpected status"})`);
        }
        const parsed = JSON.parse(res.bodyText) as JpLawsSearchResponse;
        let lawEntries = parsed.laws ?? [];
        let activeSnapshot = res.snapshot;

        if (lawEntries.length === 0 && !resolvedQuery) {
          const kwUrl = `${JP_EGOV_API_BASE}/keyword?keyword=${encodeURIComponent(query.query)}&limit=${limit}`;
          const kwRes = await fetchWithSnapshot(kwUrl, {
            sourceId: this.sourceId,
            headers: { Accept: "application/json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: JP_PDL_NOTICE,
            licenseUrl: JP_EGOV_LICENSE_URL,
          });
          if (kwRes.ok) {
            const kwParsed = JSON.parse(kwRes.bodyText) as JpKeywordResponse;
            lawEntries = (kwParsed.items ?? []).map((it) => ({
              law_info: it.law_info,
              revision_info: it.revision_info,
              current_revision_info: it.revision_info,
            }));
            activeSnapshot = kwRes.snapshot;
          }
        }

        const items: AdapterSearchItem[] = lawEntries.slice(0, limit).map((entry, idx) => {
          const rev = entry.current_revision_info ?? entry.revision_info;
          const work = this.buildWork(entry.law_info, rev, workspaceScope);
          const version = this.buildVersion(
            work.work_id,
            entry.law_info,
            rev,
            activeSnapshot.retrieved_at,
            rev.amendment_enforcement_date ?? entry.law_info.promulgation_date,
            rev.amendment_enforcement_date ?? null,
            false,
          );
          const renId = deterministicId("ren", version.version_id, "ja");
          const rendition: LanguageRendition = {
            rendition_id: renId,
            version_id: version.version_id,
            language: "ja",
            rendition_kind: "original_authoritative",
            source_rendition_id: null,
            official_url: work.official_url,
            content_type: "application/json",
          };
          const text = `${rev.law_title} (${entry.law_info.law_num}, law_id=${entry.law_info.law_id}, status=${rev.current_revision_status}, enforcement=${rev.amendment_enforcement_date ?? "n/a"})`;
          const fragment: Fragment = {
            fragment_id: deterministicId("frag", renId, "metadata"),
            rendition_id: renId,
            version_id: version.version_id,
            work_id: work.work_id,
            anchor: "law-metadata",
            parent_headings: [rev.law_title],
            sequence_index: idx,
            original_text: text,
            normalized_text: normalizeLegalText(text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "jp_egov_api_v2_json",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: work.official_url,
            snapshot_hash: activeSnapshot.sha256,
            text_authority: "authoritative_text",
          };
          return {
            work,
            version,
            rendition,
            fragment,
            snapshot: activeSnapshot,
            score: Math.max(0.6, scoreTextMatch(query.query, rev.law_title, entry.law_info.law_num, entry.law_info.law_id)),
            snippet: makeSnippet(text),
            temporal_caveat: version.temporal_uncertainty,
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
            `JP_EGOV live search failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live JP_EGOV search failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    // Fixture mode: Civil Code search + revisions + Constitution of Japan full text
    const candidates: AdapterSearchItem[] = [];

    const lawsFix = loadGlobalFixture(
      this.sourceId,
      "jp_egov_laws_civil_code.json",
      this.options.fixturesDir,
    );
    const revFix = loadGlobalFixture(
      this.sourceId,
      "jp_egov_revisions_civil_code.json",
      this.options.fixturesDir,
    );
    const revData = JSON.parse(revFix.text) as JpRevisionsResponse;
    const revBounds = this.computeRevisionBounds(revData.revisions);

    const civilSelection = this.selectRevisionForAsOf(revData.revisions, query.as_of);
    if (civilSelection.unsupportedDate && query.as_of) {
      warnings.push(
        `JP_EGOV Civil Code (129AC0000000089) revision history in API v2 begins ${civilSelection.earliest} (not original 1896-04-27); requested as_of=${query.as_of} predates supported history range.`,
      );
      filtersUnsupported.push({
        filter: "as_of",
        value: query.as_of,
        reason: `e-Gov API v2 Civil Code revisions begin ${civilSelection.earliest} (partial_revisions).`,
      });
    }

    const lawsData = JSON.parse(lawsFix.text) as JpLawsSearchResponse;
    for (const [idx, entry] of (lawsData.laws ?? []).entries()) {
      const isCivilCode = entry.law_info.law_id === revData.law_info.law_id;
      const rev = isCivilCode
        ? civilSelection.revision
        : entry.current_revision_info ?? entry.revision_info;
      const score = scoreTextMatch(
        query.query,
        rev.law_title,
        rev.law_title_kana ?? "",
        entry.law_info.law_num,
        entry.law_info.law_id,
        isCivilCode ? "Civil Code" : "",
      );
      if (score <= 0) continue;

      const work = this.buildWork(entry.law_info, rev, workspaceScope);
      const version = this.buildVersion(
        work.work_id,
        entry.law_info,
        rev,
        isCivilCode ? revFix.snapshot.retrieved_at : lawsFix.snapshot.retrieved_at,
        isCivilCode ? revBounds.earliest : rev.amendment_enforcement_date ?? entry.law_info.promulgation_date,
        isCivilCode ? revBounds.latest : rev.amendment_enforcement_date ?? null,
        false,
      );
      const renId = deterministicId("ren", version.version_id, "ja");
      const rendition: LanguageRendition = {
        rendition_id: renId,
        version_id: version.version_id,
        language: "ja",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: work.official_url,
        content_type: "application/json",
      };
      const text = `${rev.law_title}（${entry.law_info.law_num} / ${entry.law_info.law_id}） revision=${rev.law_revision_id} status=${rev.current_revision_status} enforcement=${rev.amendment_enforcement_date ?? "n/a"}`;
      const fragment: Fragment = {
        fragment_id: deterministicId("frag", renId, "revision-summary"),
        rendition_id: renId,
        version_id: version.version_id,
        work_id: work.work_id,
        anchor: "revision-summary",
        parent_headings: [rev.law_title],
        sequence_index: idx,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "jp_egov_api_v2_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: work.official_url,
        snapshot_hash: isCivilCode ? revFix.snapshot.sha256 : lawsFix.snapshot.sha256,
        text_authority: "authoritative_text",
      };

      candidates.push({
        work,
        version,
        rendition,
        fragment,
        snapshot: isCivilCode ? revFix.snapshot : lawsFix.snapshot,
        score,
        snippet: makeSnippet(text),
        temporal_caveat: civilSelection.unsupportedDate
          ? `Requested as_of=${query.as_of} predates Civil Code e-Gov API v2 history floor (${civilSelection.earliest}).`
          : version.temporal_uncertainty,
      });
    }

    // Constitution of Japan full structured text fixture
    const constFix = loadGlobalFixture(
      this.sourceId,
      "jp_egov_law_data_constitution.json",
      this.options.fixturesDir,
    );
    const constData = JSON.parse(constFix.text) as JpLawDataResponse;
    const constWork = this.buildWork(constData.law_info, constData.revision_info, workspaceScope);
    const constVer = this.buildVersion(
      constWork.work_id,
      constData.law_info,
      constData.revision_info,
      constFix.snapshot.retrieved_at,
      "1947-05-03",
      "1947-05-03",
      true,
    );
    const constRenId = deterministicId("ren", constVer.version_id, "ja");
    const constRen: LanguageRendition = {
      rendition_id: constRenId,
      version_id: constVer.version_id,
      language: "ja",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: constWork.official_url,
      content_type: "application/json",
    };

    const articles: ParsedJpArticle[] = [];
    if (constData.law_full_text) {
      collectJpArticles(constData.law_full_text, articles);
    }

    for (const [idx, art] of articles.entries()) {
      const score = scoreTextMatch(
        query.query,
        constWork.canonical_title,
        art.heading,
        art.text,
        "Constitution of Japan",
        "321CONSTITUTION",
      );
      if (score <= 0) continue;
      const frag: Fragment = {
        fragment_id: deterministicId("frag", constRenId, art.anchor),
        rendition_id: constRenId,
        version_id: constVer.version_id,
        work_id: constWork.work_id,
        anchor: art.anchor,
        parent_headings: [constWork.canonical_title, art.heading],
        sequence_index: idx,
        original_text: art.text,
        normalized_text: normalizeLegalText(art.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "jp_egov_api_v2_law_data_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: constWork.official_url,
        snapshot_hash: constFix.snapshot.sha256,
        text_authority: "authoritative_text",
      };
      candidates.push({
        work: constWork,
        version: constVer,
        rendition: constRen,
        fragment: frag,
        snapshot: constFix.snapshot,
        score,
        snippet: makeSnippet(art.text),
        temporal_caveat: null,
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: candidates.slice(0, limit),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  private buildLawDataFragments(
    articles: ParsedJpArticle[],
    work: LegalWork,
    version: LegalVersion,
    renId: string,
    officialUrl: string | null,
    snapshotHash: string,
    requestedAnchor?: string,
  ): { fragments: Fragment[]; missingAnchor: boolean } {
    if (requestedAnchor) {
      const parsedAnchor = parseJpArticleAnchor(requestedAnchor);
      if (parsedAnchor) {
        const matchedArt = articles.find(
          (a) =>
            a.articleNum.toLowerCase() === parsedAnchor.articleNum.toLowerCase() ||
            a.anchor.toLowerCase() === requestedAnchor.trim().toLowerCase(),
        );
        if (!matchedArt) {
          return { fragments: [], missingAnchor: true };
        }
        if (parsedAnchor.paragraphNum) {
          const para = matchedArt.paragraphs.find((p) => p.num === parsedAnchor.paragraphNum);
          if (!para) {
            return { fragments: [], missingAnchor: true };
          }
          const anchorId = `${matchedArt.anchor}-${para.num}`;
          return {
            fragments: [
              {
                fragment_id: deterministicId("frag", renId, anchorId),
                rendition_id: renId,
                version_id: version.version_id,
                work_id: work.work_id,
                anchor: anchorId,
                parent_headings: [work.canonical_title, matchedArt.heading, `第${para.num}項`],
                sequence_index: 0,
                original_text: para.text,
                normalized_text: normalizeLegalText(para.text),
                normalization_version: NORMALIZATION_VERSION,
                extraction_method: "jp_egov_api_v2_law_data_json",
                is_ocr: false,
                uncertainty_spans: [],
                official_url: officialUrl,
                snapshot_hash: snapshotHash,
                text_authority: "authoritative_text",
              },
            ],
            missingAnchor: false,
          };
        }
        return {
          fragments: [
            {
              fragment_id: deterministicId("frag", renId, matchedArt.anchor),
              rendition_id: renId,
              version_id: version.version_id,
              work_id: work.work_id,
              anchor: matchedArt.anchor,
              parent_headings: [work.canonical_title, matchedArt.heading],
              sequence_index: 0,
              original_text: matchedArt.text,
              normalized_text: normalizeLegalText(matchedArt.text),
              normalization_version: NORMALIZATION_VERSION,
              extraction_method: "jp_egov_api_v2_law_data_json",
              is_ocr: false,
              uncertainty_spans: [],
              official_url: officialUrl,
              snapshot_hash: snapshotHash,
              text_authority: "authoritative_text",
            },
          ],
          missingAnchor: false,
        };
      }
      const exactMatches = articles.filter(
        (a) => a.anchor.toLowerCase() === requestedAnchor.trim().toLowerCase(),
      );
      if (exactMatches.length === 0) {
        return { fragments: [], missingAnchor: true };
      }
      return {
        fragments: exactMatches.map((art, idx) => ({
          fragment_id: deterministicId("frag", renId, art.anchor),
          rendition_id: renId,
          version_id: version.version_id,
          work_id: work.work_id,
          anchor: art.anchor,
          parent_headings: [work.canonical_title, art.heading],
          sequence_index: idx,
          original_text: art.text,
          normalized_text: normalizeLegalText(art.text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "jp_egov_api_v2_law_data_json",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: officialUrl,
          snapshot_hash: snapshotHash,
          text_authority: "authoritative_text",
        })),
        missingAnchor: false,
      };
    }

    return {
      fragments: articles.map((art, idx) => ({
        fragment_id: deterministicId("frag", renId, art.anchor),
        rendition_id: renId,
        version_id: version.version_id,
        work_id: work.work_id,
        anchor: art.anchor,
        parent_headings: [work.canonical_title, art.heading],
        sequence_index: idx,
        original_text: art.text,
        normalized_text: normalizeLegalText(art.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "jp_egov_api_v2_law_data_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: officialUrl,
        snapshot_hash: snapshotHash,
        text_authority: "authoritative_text",
      })),
      missingAnchor: false,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const pubId = (request.publisher_identifier ?? "").trim();

    const civilWorkId = deterministicId("work", this.sourceId, "129AC0000000089");
    const constWorkId = deterministicId("work", this.sourceId, "321CONSTITUTION");
    const leaseWorkId = deterministicId("work", this.sourceId, "403AC0000000090");

    let resolved = resolveJpLawIdentifier(pubId);
    if (!resolved && !pubId && request.work_id) {
      if (request.work_id === civilWorkId) {
        resolved = { lawId: "129AC0000000089", revisionId: null, jpTitle: "民法" };
      } else if (request.work_id === constWorkId) {
        resolved = { lawId: "321CONSTITUTION", revisionId: null, jpTitle: "日本国憲法" };
      } else if (request.work_id === leaseWorkId) {
        resolved = { lawId: "403AC0000000090", revisionId: null, jpTitle: "借地借家法" };
      }
    }

    if (!resolved) {
      warnings.push(
        `JP_EGOV fetch could not resolve a valid Japanese law_id or law_revision_id from "${pubId || request.work_id || ""}"; refusing to default silently to 321CONSTITUTION.`,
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

    const isKnownFixtureLaw =
      resolved.lawId === "129AC0000000089" || resolved.lawId === "321CONSTITUTION";

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        let targetId = resolved.revisionId ?? resolved.lawId;
        const snapshots: AcquisitionSnapshot[] = [];
        let rangeFrom: string | null = null;
        let rangeTo: string | null = null;

        if (!resolved.revisionId && request.as_of) {
          const revUrl = `${JP_EGOV_API_BASE}/law_revisions/${encodeURIComponent(resolved.lawId)}`;
          const revRes = await fetchWithSnapshot(revUrl, {
            sourceId: this.sourceId,
            headers: { Accept: "application/json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: JP_PDL_NOTICE,
            licenseUrl: JP_EGOV_LICENSE_URL,
          });
          if (!revRes.ok) {
            throw new Error(`law_revisions HTTP ${revRes.status}`);
          }
          snapshots.push(revRes.snapshot);
          const revData = JSON.parse(revRes.bodyText) as JpRevisionsResponse;
          if (!revData.revisions || revData.revisions.length === 0) {
            throw new Error(`No revisions returned for law_id=${resolved.lawId}`);
          }
          const bounds = this.computeRevisionBounds(revData.revisions);
          rangeFrom = bounds.earliest;
          rangeTo = bounds.latest;
          const chosen = this.selectRevisionForAsOf(revData.revisions, request.as_of);
          if (chosen.unsupportedDate) {
            warnings.push(
              `JP_EGOV ${resolved.lawId} revision history in API v2 begins ${chosen.earliest} (promulgation ${revData.law_info.promulgation_date ?? "n/a"}); requested as_of=${request.as_of} predates supported range.`,
            );
          }
          targetId = chosen.revision.law_revision_id;
        }

        const url = `${JP_EGOV_API_BASE}/law_data/${encodeURIComponent(targetId)}?response_format=json`;
        const res = await fetchWithSnapshot(url, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: JP_PDL_NOTICE,
          licenseUrl: JP_EGOV_LICENSE_URL,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        snapshots.push(res.snapshot);
        const data = JSON.parse(res.bodyText) as JpLawDataResponse;
        if (data.revision_info.current_revision_status === "UnEnforced") {
          warnings.push(
            `Revision ${data.revision_info.law_revision_id} has status UnEnforced (scheduled ${revisionEffectiveDate(data.revision_info) ?? "future"}); NOT currently in force.`,
          );
        }

        const work = this.buildWork(data.law_info, data.revision_info, workspaceScope);
        const version = this.buildVersion(
          work.work_id,
          data.law_info,
          data.revision_info,
          res.snapshot.retrieved_at,
          rangeFrom ?? revisionEffectiveDate(data.revision_info) ?? data.law_info.promulgation_date,
          rangeTo ?? revisionEffectiveDate(data.revision_info),
          false,
        );
        const renId = deterministicId("ren", version.version_id, "ja");
        const rendition: LanguageRendition = {
          rendition_id: renId,
          version_id: version.version_id,
          language: "ja",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: res.finalUrl,
          content_type: "application/json",
        };
        const articles: ParsedJpArticle[] = [];
        if (data.law_full_text) {
          collectJpArticles(data.law_full_text, articles);
        }

        const { fragments, missingAnchor } = this.buildLawDataFragments(
          articles,
          work,
          version,
          renId,
          res.finalUrl,
          res.snapshot.sha256,
          request.anchor,
        );

        if (missingAnchor) {
          warnings.push(
            `JP_EGOV anchor "${request.anchor}" was not found in ${data.law_info.law_id} revision ${data.revision_info.law_revision_id}; returning found=false instead of unrelated articles.`,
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
          renditions: [rendition],
          fragments,
          snapshots,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live" || !isKnownFixtureLaw) {
          warnings.push(
            `JP_EGOV live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live JP_EGOV fetch failed; fell back to verified Phase 0 fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    // Fixture mode: ONLY Civil Code (129AC0000000089) or Constitution of Japan (321CONSTITUTION)
    if (resolved.lawId === "129AC0000000089") {
      const revFix = loadGlobalFixture(
        this.sourceId,
        "jp_egov_revisions_civil_code.json",
        this.options.fixturesDir,
      );
      const revData = JSON.parse(revFix.text) as JpRevisionsResponse;
      const bounds = this.computeRevisionBounds(revData.revisions);

      let chosen = this.selectRevisionForAsOf(revData.revisions, request.as_of);
      if (resolved.revisionId) {
        const exact = revData.revisions.find((r) => r.law_revision_id === resolved.revisionId);
        if (!exact) {
          warnings.push(
            `JP_EGOV revision "${resolved.revisionId}" was not found in Civil Code fixture revisions.`,
          );
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [revFix.snapshot],
            warnings,
            fixture_backed: true,
          };
        }
        chosen = { revision: exact, unsupportedDate: false, earliest: bounds.earliest };
      }

      if (chosen.unsupportedDate && request.as_of) {
        warnings.push(
          `JP_EGOV Civil Code API v2 revisions begin ${chosen.earliest} (not 1896-04-27); requested as_of=${request.as_of} is outside supported range.`,
        );
      }
      if (chosen.revision.current_revision_status === "UnEnforced") {
        warnings.push(
          `Revision ${chosen.revision.law_revision_id} has status UnEnforced (scheduled ${chosen.revision.amendment_enforcement_date}); NOT currently in force.`,
        );
      }

      const work = this.buildWork(revData.law_info, chosen.revision, workspaceScope);
      const version = this.buildVersion(
        work.work_id,
        revData.law_info,
        chosen.revision,
        revFix.snapshot.retrieved_at,
        bounds.earliest,
        bounds.latest,
        false,
      );
      const renId = deterministicId("ren", version.version_id, "ja");
      const rendition: LanguageRendition = {
        rendition_id: renId,
        version_id: version.version_id,
        language: "ja",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: work.official_url,
        content_type: "application/json",
      };
      const text = `${chosen.revision.law_title} (${revData.law_info.law_num}) — revision ${chosen.revision.law_revision_id}, status=${chosen.revision.current_revision_status}, enforcement=${chosen.revision.amendment_enforcement_date ?? "n/a"}, amendment=${chosen.revision.amendment_law_num ?? "n/a"}. ${JP_PDL_NOTICE}`;
      const fragment: Fragment = {
        fragment_id: deterministicId("frag", renId, "revision-record"),
        rendition_id: renId,
        version_id: version.version_id,
        work_id: work.work_id,
        anchor: "revision-record",
        parent_headings: [work.canonical_title, chosen.revision.law_revision_id],
        sequence_index: 0,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "jp_egov_api_v2_revisions_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: work.official_url,
        snapshot_hash: revFix.snapshot.sha256,
        text_authority: "authoritative_text",
      };

      return {
        source_id: this.sourceId,
        found: true,
        work,
        version,
        renditions: [rendition],
        fragments: [fragment],
        snapshots: [revFix.snapshot],
        warnings,
        fixture_backed: true,
      };
    }

    if (resolved.lawId !== "321CONSTITUTION") {
      warnings.push(
        `JP_EGOV fixture mode only bundles Civil Code (129AC0000000089) and Constitution of Japan (321CONSTITUTION); law_id="${resolved.lawId}" requires live mode.`,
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

    const constFix = loadGlobalFixture(
      this.sourceId,
      "jp_egov_law_data_constitution.json",
      this.options.fixturesDir,
    );
    const constData = JSON.parse(constFix.text) as JpLawDataResponse;
    const work = this.buildWork(constData.law_info, constData.revision_info, workspaceScope);
    const version = this.buildVersion(
      work.work_id,
      constData.law_info,
      constData.revision_info,
      constFix.snapshot.retrieved_at,
      "1947-05-03",
      "1947-05-03",
      true,
    );
    const renId = deterministicId("ren", version.version_id, "ja");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: version.version_id,
      language: "ja",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: work.official_url,
      content_type: "application/json",
    };
    const articles: ParsedJpArticle[] = [];
    if (constData.law_full_text) {
      collectJpArticles(constData.law_full_text, articles);
    }

    const { fragments, missingAnchor } = this.buildLawDataFragments(
      articles,
      work,
      version,
      renId,
      work.official_url,
      constFix.snapshot.sha256,
      request.anchor,
    );

    if (missingAnchor) {
      warnings.push(
        `JP_EGOV anchor "${request.anchor}" was not found in 321CONSTITUTION; returning found=false instead of unrelated articles.`,
      );
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [constFix.snapshot],
        warnings,
        fixture_backed: true,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work,
      version,
      renditions: [rendition],
      fragments,
      snapshots: [constFix.snapshot],
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const lawId = request.publisher_identifier?.split("_")[0] || "129AC0000000089";

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await fetchWithSnapshot(
          `${JP_EGOV_API_BASE}/law_revisions/${encodeURIComponent(lawId)}`,
          {
            sourceId: this.sourceId,
            headers: { Accept: "application/json" },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: JP_PDL_NOTICE,
            licenseUrl: JP_EGOV_LICENSE_URL,
          },
        );
        if (res.ok) {
          const data = JSON.parse(res.bodyText) as JpRevisionsResponse;
          return this.buildHistoryResult(data, res.snapshot.retrieved_at, request.requested_date, false);
        }
      } catch {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            work_id: request.work_id,
            history_mode: "partial_revisions",
            supported_range: {
              from: null,
              to: null,
              complete: false,
              note: "Live e-Gov law_revisions request failed.",
            },
            unsupported_date_requested: Boolean(request.requested_date),
            versions: [],
            caveats: ["Live JP_EGOV law_revisions request failed."],
            fixture_backed: false,
          };
        }
      }
    }

    const revFix = loadGlobalFixture(
      this.sourceId,
      "jp_egov_revisions_civil_code.json",
      this.options.fixturesDir,
    );
    const data = JSON.parse(revFix.text) as JpRevisionsResponse;
    return this.buildHistoryResult(data, revFix.snapshot.retrieved_at, request.requested_date, true);
  }

  private buildHistoryResult(
    data: JpRevisionsResponse,
    observedAt: string,
    requestedDate: string | undefined,
    fixtureBacked: boolean,
  ): AdapterHistoryResult {
    const workId = deterministicId("work", this.sourceId, data.law_info.law_id);
    const bounds = this.computeRevisionBounds(data.revisions);
    const versions = data.revisions.map((rev) =>
      this.buildVersion(
        workId,
        data.law_info,
        rev,
        observedAt,
        bounds.earliest,
        bounds.latest,
        false,
      ),
    );

    const unsupportedDate = Boolean(
      requestedDate && bounds.earliest && requestedDate < bounds.earliest,
    );
    const unenforcedCount = versions.filter((v) => v.status === "not_yet_in_force").length;

    const caveats = [
      `e-Gov Law API v2 revisions for ${data.law_info.law_id} start at ${bounds.earliest ?? "unknown"} (original promulgation: ${data.law_info.promulgation_date ?? "unknown"}); historical coverage is partial_revisions.`,
      JP_PDL_NOTICE,
    ];
    if (unenforcedCount > 0) {
      caveats.push(
        `${unenforcedCount} prospective UnEnforced revision(s) mapped strictly to status="not_yet_in_force" (not currently in force).`,
      );
    }
    if (unsupportedDate) {
      caveats.push(
        `Requested historical date ${requestedDate} predates e-Gov Law API v2 revision floor (${bounds.earliest}).`,
      );
    }

    return {
      source_id: this.sourceId,
      work_id: workId,
      history_mode: "partial_revisions",
      supported_range: {
        from: bounds.earliest,
        to: bounds.latest,
        complete: false,
        note: `Civil Code API v2 revisions span ${bounds.earliest} to ${bounds.latest} (NOT back to 1896).`,
      },
      unsupported_date_requested: unsupportedDate,
      versions,
      caveats,
      fixture_backed: fixtureBacked,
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
        detail: "Running in deterministic fixture mode over verified e-Gov Law API v2 Civil Code & Constitution fixtures.",
      };
    }

    try {
      const res = await fetchWithSnapshot(
        `${JP_EGOV_API_BASE}/laws?law_title=${encodeURIComponent("民法")}&limit=1`,
        {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: JP_PDL_NOTICE,
          licenseUrl: JP_EGOV_LICENSE_URL,
        },
      );
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live e-Gov Law API v2 returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live JP_EGOV probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
