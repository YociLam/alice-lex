import fs from "node:fs";
import path from "node:path";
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
  type AuthorityLevel,
  type ComplianceGateStatus,
  type DocumentKind,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  SourceCapabilityMatrixSchema,
  type SourceRecord,
  SourceRecordSchema,
  type VersionStatus,
} from "../../contracts/index.js";
import { canonicalizeAnchorKey } from "../../core/citations.js";
import { deterministicId, sha256Hex } from "../../storage/database.js";
import { NORMALIZATION_VERSION, normalizeLegalText } from "../../storage/search-adapter.js";
import { chineseNumeralToInt } from "./civil-code-docx.js";
import type { CnAdapterMode } from "./cn-moj-adapter.js";

// ---------------------------------------------------------------------------
// Shared Constants & Helpers
// ---------------------------------------------------------------------------

const DEFAULT_USER_AGENT = "GlobalLegalMCP/0.1 (+read-only legal research)";
const MAX_TIMEOUT_MS = 15_000;

export const CN_GOV_POLICY_URL_ORDER_812 =
  "https://www.gov.cn/zhengce/zhengceku/202507/content_7032956.htm";
export const CN_GOV_POLICY_URL_ORDER_6 =
  "https://www.gov.cn/zhengce/2022-01/25/content_5711968.htm";
export const CN_SPC_INTERPRETATION_URL_2020_17 =
  "https://www.court.gov.cn/fabu/xiangqing/282621.html";
export const DEFAULT_CN_LAW_CORPUS_BASE_URL =
  "https://lawpulse-data-1256098921.cos.ap-beijing.myqcloud.com/corpus";

export const CN_LAW_CORPUS_SECONDARY_CAVEAT =
  "Secondary CC0 transcription from chinese-law-corpus; verify against official publisher text before formal citation.";

/**
 * Disallowed path prefixes observed in https://www.gov.cn/robots.txt.
 * Requests targeting these paths are blocked before any network call is issued.
 */
export const GOV_CN_DISALLOWED_PREFIXES: readonly string[] = [
  "/2016gov/",
  "/2016zhengce/",
  "/2014gov/",
  "/2014zhengce/",
  "/search/",
  "/s?",
  "/govweb/",
  "/xhtml/",
  "/images/",
];

export function isGovCnUrlAllowedByRobots(
  url: string,
  disallowedPrefixes: readonly string[] = GOV_CN_DISALLOWED_PREFIXES,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "www.gov.cn" && host !== "gov.cn") {
    return false;
  }
  const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
  for (const prefix of disallowedPrefixes) {
    if (pathAndQuery.startsWith(prefix.toLowerCase())) {
      return false;
    }
  }
  return true;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    );
}

function stripTagsToLines(html: string): string[] {
  const cleaned = decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );

  return cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\u3000\u00a0\s]+|[\u3000\u00a0\s]+$/g, ""))
    .filter((line) => line.length > 0);
}

function normalizeHeading(raw: string): string {
  const trimmed = raw.replace(/\u00a0/g, " ").trim();
  if (/^附[\s　]*则$/.test(trimmed)) return "附则";
  const m = /^(第[零〇一二三四五六七八九十百千万0-9]+[编章节])(?:[\s　]+(.*))?$/.exec(trimmed);
  if (m && m[1]) {
    const rest = (m[2] ?? "").replace(/[\s　]+/g, "").trim();
    return rest ? `${m[1]} ${rest}` : m[1];
  }
  return trimmed.replace(/[\s　]+/g, " ");
}

function toIsoDate(year: string, month: string, day: string): string {
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function tryLoadRegistrySourceRecord(
  sourceId: string,
  workspaceRoot: string,
): SourceRecord | null {
  const matrixPath = path.join(workspaceRoot, "data/registry/source_capability_matrix.json");
  if (!fs.existsSync(matrixPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(matrixPath, "utf8")) as unknown;
    const matrix = SourceCapabilityMatrixSchema.parse(raw);
    return matrix.sources.find((s) => s.source_id === sourceId) ?? null;
  } catch {
    return null;
  }
}

async function politeHttpGet(
  url: string,
  options: {
    fetchImpl?: typeof globalThis.fetch;
    userAgent: string;
    timeoutMs: number;
    accept: string;
    lastRequestAtRef: { value: number };
    minRequestIntervalMs: number;
    signal?: AbortSignal;
  },
): Promise<{
  buffer: Buffer;
  sha256: string;
  httpStatus: number;
  contentType: string;
  finalUrl: string;
  retrievedAt: string;
}> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new Error("Aborted");
  }

  const now = Date.now();
  const waitMs = options.minRequestIntervalMs - (now - options.lastRequestAtRef.value);
  if (waitMs > 0) {
    await new Promise<void>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(options.signal.reason ?? new Error("Aborted"));
        return;
      }
      const timer = setTimeout(() => {
        options.signal?.removeEventListener("abort", onAbort);
        resolve();
      }, waitMs);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(options.signal?.reason ?? new Error("Aborted"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  options.lastRequestAtRef.value = Date.now();

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const response = await fetcher(url, {
    method: "GET",
    headers: {
      "User-Agent": options.userAgent,
      Accept: options.accept,
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
    redirect: "follow",
    signal: combinedSignal,
  });

  const arrayBuf = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  return {
    buffer,
    sha256: sha256Hex(buffer),
    httpStatus: response.status,
    contentType: response.headers.get("content-type") ?? "text/html; charset=utf-8",
    finalUrl: response.url || url,
    retrievedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 1. CN_GOV_POLICY — Official www.gov.cn State Council & Ministerial Parser/Adapter
// ---------------------------------------------------------------------------

export interface GovCnPublicationMeta {
  officialUrl?: string;
  titleHint?: string;
  decreeNumberHint?: string;
  issuingBodyHint?: string;
  publishedDateHint?: string;
  effectiveFromHint?: string;
}

export interface GovCnParsedArticle {
  articleNumber: number;
  articleLabel: string;
  parentHeadings: string[];
  paragraphs: string[];
  originalText: string;
}

export type GovCnInstrumentTier =
  | "administrative_regulation"
  | "departmental_rule"
  | "normative_document";

export interface GovCnParsedRegulation {
  title: string;
  decreeNumber: string | null;
  issuingBody: string;
  instrumentTier: GovCnInstrumentTier;
  documentKind: DocumentKind;
  authorityLevel: AuthorityLevel;
  officialUrl: string | null;
  preamble: string | null;
  enactedDate: string | null;
  publishedDate: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  articles: GovCnParsedArticle[];
}

function extractGovCnBodyHtml(html: string): string {
  const containerPatterns = [
    /<div\b[^>]*id=["']UCAP-CONTENT["'][^>]*>([\s\S]*?)<\/div>\s*(?:<div\b[^>]*class=["'][^"']*(?:editor|page|share|footer))/i,
    /<div\b[^>]*class=["'][^"']*pages_content[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*(?:<div\b[^>]*class=["'][^"']*(?:editor|page|share|footer))/i,
    /<div\b[^>]*id=["']UCAP-CONTENT["'][^>]*>([\s\S]*?)<\/div>/i,
    /<div\b[^>]*class=["'][^"']*pages_content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    /<div\b[^>]*class=["'][^"']*TRS_Editor[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    /<article\b[^>]*>([\s\S]*?)<\/article>/i,
  ];
  for (const re of containerPatterns) {
    const m = re.exec(html);
    if (m && m[1] && m[1].trim().length > 40) {
      return m[1];
    }
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  return bodyMatch?.[1] ?? html;
}

/**
 * Deterministic HTML parser for official www.gov.cn State Council administrative regulations
 * (e.g. 国务院令第812号 《住房租赁条例》) and ministerial departmental rules
 * (e.g. 住建部令第6号 《商品房屋租赁管理办法》).
 */
export function parseGovCnRegulationHtml(
  html: string,
  meta: GovCnPublicationMeta = {},
): GovCnParsedRegulation {
  const metaTitleMatch =
    /<meta\b[^>]*name=["']ArticleTitle["'][^>]*content=["']([^"']+)["']/i.exec(html) ??
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const metaPubMatch =
    /<meta\b[^>]*name=["']PubDate["'][^>]*content=["'](\d{4}-\d{2}-\d{2})/i.exec(html);

  const bodyHtml = extractGovCnBodyHtml(html);
  const lines = stripTagsToLines(bodyHtml);
  const fullText = lines.join("\n");

  // Detect decree header (State Council Order vs Ministerial Order)
  let decreeNumber: string | null = meta.decreeNumberHint ?? null;
  let issuingBody: string = meta.issuingBodyHint ?? "中华人民共和国国务院";
  let instrumentTier: GovCnInstrumentTier = "administrative_regulation";
  let documentKind: DocumentKind = "regulation";
  const authorityLevel: AuthorityLevel = "secondary_legislation";

  const stateCouncilDecree =
    /(?:中华人民共和国)?国务院令[\s\n]*(?:第\s*(\d+)\s*号)/.exec(fullText);
  const ministryDecree =
    /(?:中华人民共和国)?([\u4E00-\u9FFF]{2,20}(?:部|委员会|总局|署))令[\s\n]*(?:第\s*(\d+)\s*号)/.exec(
      fullText,
    );

  if (ministryDecree && ministryDecree[1] && ministryDecree[2]) {
    const ministry = ministryDecree[1];
    issuingBody = ministry.startsWith("中华人民共和国")
      ? ministry
      : `中华人民共和国${ministry}`;
    decreeNumber = decreeNumber ?? `${ministry}令第${ministryDecree[2]}号`;
    instrumentTier = "departmental_rule";
    documentKind = "regulation";
  } else if (stateCouncilDecree && stateCouncilDecree[1]) {
    issuingBody = "中华人民共和国国务院";
    decreeNumber = decreeNumber ?? `国务院令第${stateCouncilDecree[1]}号`;
    instrumentTier = "administrative_regulation";
    documentKind = "regulation";
  } else if (/住建部令第\s*\d+\s*号|住房和城乡建设部/.test(fullText)) {
    issuingBody = "中华人民共和国住房和城乡建设部";
    instrumentTier = "departmental_rule";
    documentKind = "regulation";
  }

  // Extract canonical regulation title
  let title = meta.titleHint ?? "";
  if (!title) {
    // Prefer exact standalone title line right before 第一章 or 第一条 (e.g. "住房租赁条例", "商品房屋租赁管理办法")
    const firstArtLineIdx = lines.findIndex((l) =>
      /^第[零〇一二三四五六七八九十百千万0-9]+(?:章|条)(?:[\s　]|$)/.test(l),
    );
    const searchRegion =
      firstArtLineIdx > 0 ? lines.slice(0, firstArtLineIdx) : lines.slice(0, 10);
    const standaloneTitle = [...searchRegion]
      .reverse()
      .find(
        (l) =>
          l.length >= 4 &&
          l.length <= 40 &&
          !l.startsWith("（") &&
          !l.startsWith("(") &&
          !l.includes("。") &&
          /(?:条例|办法|规定|细则)$/.test(l) &&
          !/(?:国务院令|部令|发布|公布|施行)/.test(l),
      );
    if (standaloneTitle) {
      title = standaloneTitle.replace(/[《》]/g, "").trim();
    }
  }
  if (!title) {
    const bracketTitle = /《([^》]{3,40}(?:条例|办法|规定|细则))》/.exec(fullText);
    if (bracketTitle && bracketTitle[1]) {
      title = bracketTitle[1].trim();
    }
  }
  if (!title && metaTitleMatch?.[1]) {
    title = decodeHtmlEntities(metaTitleMatch[1].replace(/<[^>]+>/g, ""))
      .replace(/[_-].*中国政府网.*$/g, "")
      .replace(/[《》]/g, "")
      .trim();
  }
  if (!title) {
    title = "未知政府规章或行政法规";
  }

  // Extract preamble and articles
  let preamble: string | null = null;
  let currentChapter: string | null = null;
  let currentSection: string | null = null;
  const articles: GovCnParsedArticle[] = [];

  let activeArticle: {
    articleNumber: number;
    articleLabel: string;
    parentHeadings: string[];
    paragraphs: string[];
  } | null = null;

  const flushArticle = (): void => {
    if (!activeArticle) return;
    articles.push({
      articleNumber: activeArticle.articleNumber,
      articleLabel: activeArticle.articleLabel,
      parentHeadings: activeArticle.parentHeadings,
      paragraphs: activeArticle.paragraphs,
      originalText: activeArticle.paragraphs.join("\n"),
    });
    activeArticle = null;
  };

  for (const line of lines) {
    if (
      !preamble &&
      articles.length === 0 &&
      (/^[（(].*(?:通过|公布|发布|施行|修订).*[）)]$/.test(line) ||
        /(?:现予公布|现予发布|已经.*审议通过).*自\d{4}年\d{1,2}月\d{1,2}日起施行/.test(line))
    ) {
      preamble = line;
      continue;
    }

    if (/^附[\s　]*则$/.test(line)) {
      flushArticle();
      currentChapter = "附则";
      currentSection = null;
      continue;
    }

    if (
      line.length <= 40 &&
      !line.includes("。") &&
      /^第[零〇一二三四五六七八九十百千万0-9]+章(?:[\s　]|$)/.test(line)
    ) {
      flushArticle();
      currentChapter = normalizeHeading(line);
      currentSection = null;
      continue;
    }

    if (
      line.length <= 40 &&
      !line.includes("。") &&
      /^第[零〇一二三四五六七八九十百千万0-9]+节(?:[\s　]|$)/.test(line)
    ) {
      flushArticle();
      currentSection = normalizeHeading(line);
      continue;
    }

    const artMatch = /^(第([零〇一二三四五六七八九十百千万0-9]+)条)(?:[\s　]+|$)/.exec(line);
    if (artMatch && artMatch[1] && artMatch[2]) {
      const num = chineseNumeralToInt(artMatch[2]);
      if (num !== null && num > 0) {
        flushArticle();
        const parentHeadings: string[] = [];
        if (currentChapter) parentHeadings.push(currentChapter);
        if (currentSection) parentHeadings.push(currentSection);
        activeArticle = {
          articleNumber: num,
          articleLabel: artMatch[1],
          parentHeadings,
          paragraphs: [line],
        };
        continue;
      }
    }

    if (activeArticle) {
      // Stop collecting if we hit page footer boilerplate after final article
      if (/^(?:责任编辑|扫一扫|相关稿件|政策解读|打印本页|关闭窗口|网站纠错)/.test(line)) {
        flushArticle();
        break;
      }
      activeArticle.paragraphs.push(line);
    }
  }
  flushArticle();

  // Extract dates from decree header, preamble, meta tags, and commencement article
  const dateContext = `${preamble ?? ""}\n${lines.slice(0, 12).join("\n")}`;
  let enactedDate: string | null = null;
  let publishedDate: string | null = meta.publishedDateHint ?? null;
  let effectiveFrom: string | null = meta.effectiveFromHint ?? null;

  const passMatch = /(\d{4})年(\d{1,2})月(\d{1,2})日[^。\n]{0,30}通过/.exec(dateContext);
  if (passMatch && passMatch[1] && passMatch[2] && passMatch[3]) {
    enactedDate = toIsoDate(passMatch[1], passMatch[2], passMatch[3]);
  }

  if (!publishedDate) {
    const pubMatch =
      /(\d{4})年(\d{1,2})月(\d{1,2})日(?:(?!\d{4}年|通过)[^，。；)）\n]){0,35}(?:公布|发布)/.exec(
        dateContext,
      ) ??
      /(?:总理|部长|主席|院长)[\s\S]{0,20}(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(dateContext);
    if (pubMatch && pubMatch[1] && pubMatch[2] && pubMatch[3]) {
      publishedDate = toIsoDate(pubMatch[1], pubMatch[2], pubMatch[3]);
    } else if (metaPubMatch?.[1]) {
      publishedDate = metaPubMatch[1];
    } else {
      publishedDate = enactedDate;
    }
  }

  if (!effectiveFrom) {
    const effMatch = /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(dateContext);
    if (effMatch && effMatch[1] && effMatch[2] && effMatch[3]) {
      effectiveFrom = toIsoDate(effMatch[1], effMatch[2], effMatch[3]);
    } else if (articles.length > 0) {
      for (const tail of articles.slice(-2)) {
        const tailEff = /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(tail.originalText);
        if (tailEff && tailEff[1] && tailEff[2] && tailEff[3]) {
          effectiveFrom = toIsoDate(tailEff[1], tailEff[2], tailEff[3]);
          break;
        }
      }
    }
  }

  return {
    title,
    decreeNumber,
    issuingBody,
    instrumentTier,
    documentKind,
    authorityLevel,
    officialUrl: meta.officialUrl ?? null,
    preamble,
    enactedDate: enactedDate ?? publishedDate,
    publishedDate,
    effectiveFrom,
    effectiveTo: null,
    articles,
  };
}

export interface GovCnFixtureDocument {
  url: string;
  html: string;
  retrievedAt?: string;
  meta?: GovCnPublicationMeta;
}

export interface CnGovPolicyAdapterOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
  disallowedPrefixes?: readonly string[];
  fixtureDocuments?: GovCnFixtureDocument[];
}

function buildDefaultGovPolicySourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: "CN_GOV_POLICY",
    name: "State Council & Ministerial Official Policy Publications (中国政府网政策文件库)",
    region: "Asia",
    jurisdiction_id: "cn-mainland",
    jurisdiction_label: "People's Republic of China (Mainland)",
    jurisdiction_scope: "national",
    publisher_kind: "Official government",
    publisher_name: "中华人民共和国中央人民政府（中国政府网）",
    corpus_focus:
      "State Council administrative regulations (国务院令) and ministerial departmental rules (部门规章) published on www.gov.cn",
    source_url: "https://www.gov.cn/zhengce/zhengceku/",
    documentation_url: "https://www.gov.cn/robots.txt",
    priority: "P0",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: null,
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "official_url_and_fixture_catalog_retrieval",
      metadata: "decree_number_issuing_body_promulgation_and_effective_dates",
      full_text: "server_rendered_html_full_articles",
      anchors: "chinese_article_labels_and_paragraphs",
      languages: ["zh-Hans"],
      translation_semantics: "original_authoritative_chinese_only",
      history_mode: "as_enacted",
      date_semantics:
        "Separates enacted date, promulgation date (公布日期), and effective date (施行日期).",
      legislative_status: "publication_text_as_promulgated_requires_status_verification",
      citations: "state_council_decree_and_ministerial_order_numbers",
      freshness_updates: "official_government_publication_portal",
      authentication: "none_public_portal",
      rights: {
        license_evidence_url: "https://www.gov.cn/robots.txt",
        text_rights:
          "Official PRC regulations and departmental rules excluded from copyright under PRC Copyright Law Art. 5(1).",
        database_rights: "Respect www.gov.cn/robots.txt disallowed prefixes and polite rate limiting.",
        editorial_rights: "Portal layout and commentary belong to www.gov.cn.",
        robots_txt_policy:
          "Disallows /2016gov/, /2016zhengce/, /2014gov/, /2014zhengce/, /search/, /govweb/, /xhtml/, /images/.",
      },
      observed_coverage_dates: {
        from: "2010-12-01",
        to: "2025-09-15",
        note: "Covers State Council Order 812 (住房租赁条例, effective 2025-09-15) and MOHURD Order 6 (商品房屋租赁管理办法, effective 2011-02-01).",
      },
      tested_doc_types: ["administrative_regulation_html", "departmental_rule_html"],
      caveats: [
        "Distinguish administrative regulations (国务院令, higher tier) from ministerial departmental rules (部令, lower tier) under PRC Legislation Law Art. 99.",
        "www.gov.cn/robots.txt disallowed prefixes are strictly enforced before issuing live requests.",
      ],
    },
  });
}

const DEFAULT_GOV_FIXTURE_DOCUMENTS: readonly GovCnFixtureDocument[] = [
  {
    url: CN_GOV_POLICY_URL_ORDER_812,
    retrievedAt: "2026-12-20T00:00:00.000Z",
    html: `<html lang="zh-CN"><head><title>住房租赁条例_中国政府网</title><meta name="ArticleTitle" content="住房租赁条例" /><meta name="PubDate" content="2025-07-16" /></head><body>
<div class="pages_content" id="UCAP-CONTENT">
<p>中华人民共和国国务院令</p>
<p>第812号</p>
<p>《住房租赁条例》已经2025年6月27日国务院第62次常务会议通过，现予公布，自2025年9月15日起施行。</p>
<p>总理 李强</p>
<p>2025年7月16日</p>
<p>住房租赁条例</p>
<p>第一章　总则</p>
<p>第一条　为了规范住房租赁活动，维护住房租赁活动当事人合法权益，稳定住房租赁关系，促进住房租赁市场高质量发展，推动加快建立租购并举的住房制度，制定本条例。</p>
<p>第二条　城镇国有土地上住房租赁活动及其监督管理，适用本条例。</p>
<p>第六条　住房租赁活动应当遵循平等、自愿、公平、诚信原则，不得违反法律、法规，不得违背公序良俗。</p>
<p>第二章　出租与承租</p>
<p>第九条　出租人应当遵守下列规定：（一）向承租人出示身份证明材料、住房权属证明材料或者其他合法出租证明材料；（二）核验承租人的身份证明材料，不得将住房出租给拒绝出示身份证明材料的单位或者个人；（三）不得擅自进入租赁住房，但是经承租人同意或者依法可以进入的除外。</p>
<p>第四章　监督管理</p>
<p>第二十九条　设区的市级以上地方人民政府应当建立住房租金监测机制，定期公布本行政区域内不同区域、不同类型住房的租金水平信息。</p>
<p>第七章　附则</p>
<p>第四十九条　保障性住房的租赁活动及其监督管理，国家另有规定的，从其规定。集体土地上住房租赁活动及其监督管理，由省、自治区、直辖市人民政府根据实际情况，制定管理办法。</p>
<p>第五十条　本条例自2025年9月15日起施行。</p>
</div></body></html>`,
  },
  {
    url: CN_GOV_POLICY_URL_ORDER_6,
    retrievedAt: "2026-12-20T00:00:00.000Z",
    html: `<html lang="zh-CN"><head><title>商品房屋租赁管理办法_中国政府网</title><meta name="ArticleTitle" content="商品房屋租赁管理办法" /><meta name="PubDate" content="2010-12-01" /></head><body>
<div class="pages_content" id="UCAP-CONTENT">
<p>中华人民共和国住房和城乡建设部令</p>
<p>第6号</p>
<p>《商品房屋租赁管理办法》已经2010年11月4日住房和城乡建设部第65次常务会议审议通过，现予发布，自2011年2月1日起施行。</p>
<p>部长 姜伟新</p>
<p>2010年12月1日</p>
<p>商品房屋租赁管理办法</p>
<p>第一条　为加强商品房屋租赁管理，规范商品房屋租赁行为，维护商品房屋租赁双方当事人的合法权益，根据《中华人民共和国城市房地产管理法》等有关法律、法规，制定本办法。</p>
<p>第二条　国有土地上的商品房屋租赁（以下简称房屋租赁）及其监督管理，适用本办法。</p>
<p>第七条　房屋租赁当事人应当依法订立租赁合同。房屋租赁合同的内容由当事人双方约定，一般应当包括以下内容：（一）房屋租赁当事人的姓名（名称）和住所；（二）房屋的坐落、面积、结构、附属设施，家具和家电等室内设施状况；（三）租金和押金数额、支付方式；（四）租赁用途和房屋使用要求；（五）房屋和室内设施的安全性能；（六）租赁期限；（七）房屋维修责任；（八）物业服务、水、电、燃气等相关费用的缴纳；（九）争议解决办法和违约责任；（十）其他约定。</p>
<p>第九条　出租人应当按照合同约定履行房屋的维修义务并确保房屋和室内设施安全。未及时修复损坏的房屋，影响承租人正常使用的，应当按照约定承担赔偿责任或者减少租金。</p>
<p>房屋租赁合同期内，出租人不得单方面随意提高租金水平。</p>
<p>第二十五条　保障性住房租赁按照国家有关规定执行。</p>
<p>第二十六条　城市规划区外国有土地上的房屋租赁和监督管理，参照本办法执行。</p>
<p>第二十七条　本办法自2011年2月1日起施行。1995年5月9日建设部颁布的《城市房屋租赁管理办法》（建设部令第42号）同时废止。</p>
</div></body></html>`,
  },
];

export class CnGovPolicyAdapter implements SourceAdapter {
  public readonly sourceId = "CN_GOV_POLICY";
  private readonly mode: CnAdapterMode;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly disallowedPrefixes: readonly string[];
  private readonly fixtureDocuments: readonly GovCnFixtureDocument[];
  private readonly sourceRecord: SourceRecord;
  private readonly lastRequestAtRef = { value: 0 };

  constructor(options: CnGovPolicyAdapterOptions = {}) {
    this.mode = options.mode ?? "fixture";
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 12_000, 500), MAX_TIMEOUT_MS);
    this.minRequestIntervalMs = Math.max(options.minRequestIntervalMs ?? 300, 0);
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.disallowedPrefixes = options.disallowedPrefixes ?? GOV_CN_DISALLOWED_PREFIXES;
    this.fixtureDocuments = options.fixtureDocuments ?? DEFAULT_GOV_FIXTURE_DOCUMENTS;
    this.sourceRecord =
      tryLoadRegistrySourceRecord(this.sourceId, this.workspaceRoot) ??
      buildDefaultGovPolicySourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.sourceRecord);
  }

  public complianceGate(): ComplianceGateStatus {
    return {
      source_id: this.sourceId,
      gate: "permitted_with_polite_rate_limiting_and_attribution",
      live_requests_allowed: true,
      fixture_fallback_allowed: true,
      auth_configured: true,
      robots_txt_compliant: true,
      reason:
        "Official www.gov.cn policy publication portal; strictly enforces robots.txt disallowed prefixes (/2016gov/, /2016zhengce/, etc.) before issuing any live HTTP request.",
    };
  }

  private buildEntitiesFromParsed(
    parsed: GovCnParsedRegulation,
    snapshot: AcquisitionSnapshot,
    fixtureBacked: boolean,
    asOf?: string,
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const workId = deterministicId("work", this.sourceId, parsed.title);
    const publisherIds: Record<string, string> = {};
    if (parsed.decreeNumber) publisherIds.decree_number = parsed.decreeNumber;
    if (parsed.officialUrl) publisherIds.gov_cn_url = parsed.officialUrl;
    publisherIds.instrument_tier = parsed.instrumentTier;

    const tierLabel =
      parsed.instrumentTier === "administrative_regulation"
        ? "行政法规 (State Council administrative regulation)"
        : parsed.instrumentTier === "departmental_rule"
          ? "部门规章 (Ministerial departmental rule; subordinate to administrative regulations under PRC Legislation Law Art. 99)"
          : "规范性文件 (Government normative document)";

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "cn-mainland",
      issuing_body: parsed.issuingBody,
      document_kind: parsed.documentKind,
      authority_level: parsed.authorityLevel,
      authority_evidence: `${tierLabel}; ${parsed.decreeNumber ?? parsed.title} published on www.gov.cn.`,
      publisher_identifiers: publisherIds,
      canonical_title: parsed.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: parsed.officialUrl,
    };

    const versionKey = `${parsed.decreeNumber ?? parsed.publishedDate ?? "published"}`;
    const versionId = deterministicId("ver", workId, versionKey);

    let status: VersionStatus = "in_force";
    if (asOf && isIsoDate(asOf) && parsed.effectiveFrom && asOf < parsed.effectiveFrom) {
      status = "not_yet_in_force";
    } else if (parsed.effectiveFrom && parsed.effectiveFrom > snapshot.retrieved_at.slice(0, 10)) {
      status = "not_yet_in_force";
    }

    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `${parsed.decreeNumber ?? parsed.publishedDate ?? "official"} (${parsed.instrumentTier})`,
      publisher_version_id: parsed.decreeNumber,
      enacted_date: parsed.enactedDate,
      published_date: parsed.publishedDate,
      effective_from: parsed.effectiveFrom,
      effective_to: parsed.effectiveTo,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: parsed.effectiveFrom ? "day" : "unknown",
      temporal_uncertainty:
        parsed.instrumentTier === "departmental_rule"
          ? "Departmental rule published on www.gov.cn; verify current coordination/validity against subsequent higher-tier administrative regulations under PRC Legislation Law Art. 99."
          : null,
      status,
      status_source: `www.gov.cn official publication (${parsed.decreeNumber ?? "gazette"})`,
      history_mode: "as_enacted",
      is_latest_in_history: true,
      supported_history_range: {
        from: parsed.effectiveFrom,
        to: null,
        complete: false,
        note: "Single official promulgation publication from www.gov.cn.",
      },
    };

    const renditionId = deterministicId("ren", versionId, "zh-Hans");
    const rendition: LanguageRendition = {
      rendition_id: renditionId,
      version_id: versionId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: parsed.officialUrl,
      content_type: snapshot.content_type,
    };

    const extractionMethod = fixtureBacked
      ? "parseGovCnRegulationHtml(fixture)"
      : "parseGovCnRegulationHtml(live)";

    const fragments: Fragment[] = parsed.articles.map((art, idx) => ({
      fragment_id: deterministicId("frag", renditionId, art.articleLabel),
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: art.articleLabel,
      parent_headings: art.parentHeadings,
      sequence_index: idx,
      original_text: art.originalText,
      normalized_text: normalizeLegalText(art.originalText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: extractionMethod,
      is_ocr: false,
      uncertainty_spans: [],
      official_url: parsed.officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: "authoritative_text",
    }));

    return { work, version, rendition, fragments };
  }

  private loadFixtureBundles(asOf?: string): Array<{
    parsed: GovCnParsedRegulation;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  }> {
    return this.fixtureDocuments.map((doc) => {
      const buf = Buffer.from(doc.html, "utf8");
      const sha = sha256Hex(buf);
      const parsed = parseGovCnRegulationHtml(doc.html, {
        ...doc.meta,
        officialUrl: doc.meta?.officialUrl ?? doc.url,
      });
      const snapshot: AcquisitionSnapshot = {
        snapshot_id: deterministicId("snap", this.sourceId, doc.url, sha),
        source_id: this.sourceId,
        source_url: doc.url,
        final_url: doc.url,
        retrieved_at: doc.retrievedAt ?? "2026-12-20T00:00:00.000Z",
        http_status: 200,
        content_type: "text/html; charset=utf-8",
        byte_length: buf.byteLength,
        sha256: sha,
        storage_ref: `fixture:${doc.url}`,
        fixture_backed: true,
        rights_note:
          "Official PRC regulation/departmental rule text excluded from copyright under PRC Copyright Law Art. 5(1); source www.gov.cn.",
        license_url: "https://www.gov.cn/robots.txt",
      };
      return {
        parsed,
        snapshot,
        ...this.buildEntitiesFromParsed(parsed, snapshot, true, asOf),
      };
    });
  }

  private async fetchLiveUrl(
    url: string,
    asOf?: string,
    signal?: AbortSignal,
  ): Promise<{
    parsed: GovCnParsedRegulation;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  }> {
    if (!isGovCnUrlAllowedByRobots(url, this.disallowedPrefixes)) {
      throw new Error(
        `CN_GOV_POLICY blocked URL disallowed by www.gov.cn/robots.txt policy: ${url}`,
      );
    }
    const res = await politeHttpGet(url, {
      fetchImpl: this.fetchImpl,
      userAgent: this.userAgent,
      timeoutMs: this.timeoutMs,
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      lastRequestAtRef: this.lastRequestAtRef,
      minRequestIntervalMs: this.minRequestIntervalMs,
      signal,
    });
    if (res.httpStatus !== 200) {
      throw new Error(`www.gov.cn returned HTTP ${res.httpStatus} for ${url}`);
    }
    const html = res.buffer.toString("utf8");
    const parsed = parseGovCnRegulationHtml(html, { officialUrl: res.finalUrl });
    const snapshot: AcquisitionSnapshot = {
      snapshot_id: deterministicId("snap", this.sourceId, res.finalUrl, res.sha256),
      source_id: this.sourceId,
      source_url: url,
      final_url: res.finalUrl,
      retrieved_at: res.retrievedAt,
      http_status: res.httpStatus,
      content_type: res.contentType,
      byte_length: res.buffer.byteLength,
      sha256: res.sha256,
      storage_ref: `live:${res.finalUrl}`,
      fixture_backed: false,
      rights_note:
        "Official PRC regulation/departmental rule text excluded from copyright under PRC Copyright Law Art. 5(1); source www.gov.cn.",
      license_url: "https://www.gov.cn/robots.txt",
    };
    return {
      parsed,
      snapshot,
      ...this.buildEntitiesFromParsed(parsed, snapshot, false, asOf),
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [];

    if (query.workspace_scope && query.workspace_scope !== "public") {
      filtersApplied.push("workspace_scope");
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [`CN_GOV_POLICY serves public publications only (scope=${query.workspace_scope}).`],
        fixture_backed: this.mode === "fixture",
      };
    }

    if (query.jurisdictions?.length) {
      filtersApplied.push("jurisdictions");
      const matchesCn = query.jurisdictions.some((j) =>
        ["cn-mainland", "cn", "prc", "global-multi"].includes(j.toLowerCase()),
      );
      if (!matchesCn) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    if (query.document_kinds?.length) {
      filtersApplied.push("document_kinds");
      if (!query.document_kinds.includes("regulation") && !query.document_kinds.includes("normative_document")) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    if (query.as_of) {
      filtersApplied.push("as_of");
      if (!isIsoDate(query.as_of)) {
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: "as_of must be an ISO YYYY-MM-DD date",
        });
      }
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);
    let bundles: ReturnType<CnGovPolicyAdapter["loadFixtureBundles"]> = [];
    let fixtureBacked = true;

    if (this.mode === "live" || this.mode === "hybrid") {
      const targetUrls: string[] = [];
      if (/https?:\/\/(?:www\.)?gov\.cn\/\S+/i.test(query.query)) {
        const m = /(https?:\/\/(?:www\.)?gov\.cn\/\S+)/i.exec(query.query);
        if (m?.[1]) targetUrls.push(m[1]);
      } else {
        if (/住房租赁条例|812|租金|出租人|租赁/.test(query.query)) {
          targetUrls.push(CN_GOV_POLICY_URL_ORDER_812);
        }
        if (/商品房屋租赁管理办法|6号|提高租金|租金|出租人|租赁/.test(query.query)) {
          targetUrls.push(CN_GOV_POLICY_URL_ORDER_6);
        }
        if (targetUrls.length === 0) {
          targetUrls.push(CN_GOV_POLICY_URL_ORDER_812, CN_GOV_POLICY_URL_ORDER_6);
        }
      }

      const liveBundles: typeof bundles = [];
      for (const u of targetUrls) {
        if (!isGovCnUrlAllowedByRobots(u, this.disallowedPrefixes)) {
          warnings.push(`Blocked URL disallowed by www.gov.cn/robots.txt: ${u}`);
          continue;
        }
        try {
          liveBundles.push(await this.fetchLiveUrl(u, query.as_of, signal));
        } catch (err) {
          warnings.push(
            `Live fetch of ${u} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (liveBundles.length > 0) {
        bundles = liveBundles;
        fixtureBacked = false;
      } else if (this.mode === "live") {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: false,
        };
      } else {
        warnings.push("Falling back to verified CN_GOV_POLICY fixture publications.");
        bundles = this.loadFixtureBundles(query.as_of);
        fixtureBacked = true;
      }
    } else {
      bundles = this.loadFixtureBundles(query.as_of);
      fixtureBacked = true;
    }

    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const terms = qNorm
      .replace(/[《》]/g, " ")
      .split(/[\s,，。；、:：/]+/)
      .filter((t) => t.length >= 2);

    const items: AdapterSearchItem[] = [];
    for (const bundle of bundles) {
      for (const frag of bundle.fragments) {
        const hay = `${bundle.work.canonical_title} ${bundle.parsed.decreeNumber ?? ""} ${frag.anchor} ${frag.parent_headings.join(" ")} ${frag.normalized_text}`.toLowerCase();
        let score = 0;
        if (qNorm && frag.normalized_text.toLowerCase().includes(qNorm)) score += 15;
        else if (qNorm && hay.includes(qNorm)) score += 8;
        for (const t of terms) {
          if (frag.normalized_text.toLowerCase().includes(t)) score += 6;
          else if (hay.includes(t)) score += 3;
        }
        if (score > 0 || qNorm.length === 0) {
          items.push({
            work: bundle.work,
            version: bundle.version,
            rendition: bundle.rendition,
            fragment: frag,
            snapshot: bundle.snapshot,
            score: score || 1,
            snippet: frag.original_text.slice(0, 200),
            temporal_caveat:
              bundle.version.status === "not_yet_in_force"
                ? `Not yet in force as of ${query.as_of ?? "observed date"} (effective from ${bundle.version.effective_from}).`
                : null,
          });
        }
      }
    }

    items.sort((a, b) => b.score - a.score || a.fragment.sequence_index - b.fragment.sequence_index);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    if (request.workspace_scope && request.workspace_scope !== "public") {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`CN_GOV_POLICY serves public publications only (scope=${request.workspace_scope}).`],
        fixture_backed: this.mode === "fixture",
      };
    }

    const pubId = request.publisher_identifier?.trim() ?? "";

    // Enforce www.gov.cn robots.txt even if caller passes a direct URL
    if (/^https?:\/\//i.test(pubId) && !isGovCnUrlAllowedByRobots(pubId, this.disallowedPrefixes)) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [
          `CN_GOV_POLICY blocked URL disallowed by www.gov.cn/robots.txt policy: ${pubId}`,
        ],
        fixture_backed: false,
      };
    }

    let resolvedUrl: string | null = /^https?:\/\//i.test(pubId) ? pubId : null;
    if (!resolvedUrl) {
      if (/812|住房租赁条例/.test(pubId) || /住房租赁条例/.test(request.work_id ?? "")) {
        resolvedUrl = CN_GOV_POLICY_URL_ORDER_812;
      } else if (/6号|住建部令第?6|商品房屋租赁管理办法/.test(pubId) || /商品房屋租赁管理办法/.test(request.work_id ?? "")) {
        resolvedUrl = CN_GOV_POLICY_URL_ORDER_6;
      }
    }

    let chosen: ReturnType<CnGovPolicyAdapter["loadFixtureBundles"]>[number] | undefined;
    let fixtureBacked = true;

    if ((this.mode === "live" || this.mode === "hybrid") && resolvedUrl) {
      try {
        chosen = await this.fetchLiveUrl(resolvedUrl, request.as_of, signal);
        fixtureBacked = false;
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [],
            warnings: [
              `CN_GOV_POLICY live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
          };
        }
        warnings.push(
          `CN_GOV_POLICY live fetch unavailable (${err instanceof Error ? err.message : String(err)}); falling back to fixture.`,
        );
      }
    }

    if (!chosen) {
      const bundles = this.loadFixtureBundles(request.as_of);
      chosen = bundles.find(
        (b) =>
          (resolvedUrl && b.parsed.officialUrl === resolvedUrl) ||
          (request.work_id &&
            (b.work.work_id === request.work_id ||
              b.work.canonical_title === request.work_id ||
              b.work.canonical_title.includes(request.work_id))) ||
          (pubId &&
            (b.parsed.decreeNumber?.includes(pubId) ||
              b.work.canonical_title.includes(pubId))),
      );
      fixtureBacked = true;
    }

    if (!chosen) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [
          ...warnings,
          `No CN_GOV_POLICY document matched work_id=${request.work_id ?? ""} publisher_identifier=${pubId}.`,
        ],
        fixture_backed: fixtureBacked,
      };
    }

    const reqAnchorKey = request.anchor ? canonicalizeAnchorKey(request.anchor) : null;
    const fragments = request.anchor
      ? chosen.fragments.filter(
          (f) =>
            f.anchor === request.anchor ||
            normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
            (reqAnchorKey !== null &&
              reqAnchorKey.length > 0 &&
              canonicalizeAnchorKey(f.anchor) === reqAnchorKey),
        )
      : chosen.fragments;

    return {
      source_id: this.sourceId,
      found: true,
      work: chosen.work,
      version: chosen.version,
      renditions: [chosen.rendition],
      fragments,
      snapshots: [chosen.snapshot],
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const t0 = Date.now();
    if (this.mode === "fixture") {
      const bundles = this.loadFixtureBundles();
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `CN_GOV_POLICY fixture mode active (${bundles.length} verified publications: ${bundles.map((b) => b.work.canonical_title).join(", ")}).`,
      };
    }
    try {
      const res = await politeHttpGet(CN_GOV_POLICY_URL_ORDER_812, {
        fetchImpl: this.fetchImpl,
        userAgent: this.userAgent,
        timeoutMs: this.timeoutMs,
        accept: "text/html",
        lastRequestAtRef: this.lastRequestAtRef,
        minRequestIntervalMs: this.minRequestIntervalMs,
        signal,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: res.httpStatus === 200 ? "healthy" : "degraded",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `Live probe to www.gov.cn returned HTTP ${res.httpStatus} (${res.buffer.byteLength} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: this.mode === "hybrid" ? "degraded" : "blocked",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `Live probe to www.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 2. CN_SPC_INTERPRETATIONS — Official www.court.gov.cn Judicial Interpretations
// ---------------------------------------------------------------------------

export interface SpcInterpretationMeta {
  officialUrl?: string;
  /** Isolate a specific republished instrument title inside multi-decision pages (e.g. 法释〔2020〕17号). */
  targetTitle?: string;
  documentNumberHint?: string;
}

export interface SpcInterpretationArticle {
  articleNumber: number;
  articleLabel: string;
  parentHeadings: string[];
  paragraphs: string[];
  originalText: string;
}

export interface SpcParsedInterpretation {
  title: string;
  documentNumber: string | null;
  originalDocumentNumber: string | null;
  amendingDecisionTitle: string | null;
  officialUrl: string | null;
  preamble: string | null;
  enactedDate: string | null;
  publishedDate: string | null;
  effectiveFrom: string | null;
  articles: SpcInterpretationArticle[];
}

export interface SpcRepublishedInstrument {
  title: string;
  preamble: string | null;
  articles: SpcInterpretationArticle[];
}

const SPC_TITLE_HEADING_RE =
  /^最高人民法院(?:、[\u4E00-\u9FFF]+)?关于[\u4E00-\u9FFF《》〈〉（）()“”""、]{4,80}(?:解释|规定|批复|意见)$/;

function extractCourtInterpretationLines(html: string): string[] {
  const bodyMatch =
    /<div\b[^>]*class=["'][^"']*txt_txt[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*txt_etr/i.exec(
      html,
    ) ??
    /<div\b[^>]*class=["'][^"']*txt_txt[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  return stripTagsToLines(bodyMatch?.[1] ?? html);
}

/**
 * Isolates every republished judicial interpretation inside a multi-decision SPC
 * amendment announcement (such as 法释〔2020〕17号 republishing 27 amended civil interpretations).
 * Bounds each instrument strictly from its standalone title heading through its final article
 * up to the next standalone instrument title, never bleeding across instruments.
 */
export function extractSpcRepublishedInstruments(html: string): SpcRepublishedInstrument[] {
  const lines = extractCourtInterpretationLines(html);
  const instruments: SpcRepublishedInstrument[] = [];

  // Identify candidate boundaries where a standalone SPC interpretation title is followed
  // shortly (within 4 lines) by a parenthetical passage/amendment clause or 第一条.
  const starts: Array<{ idx: number; title: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!SPC_TITLE_HEADING_RE.test(line)) continue;
    // Skip titles that appear inside numbered amendment bullets like "一、对《...》作如下修改"
    if (/^[一二三四五六七八九十百]+、/.test(line)) continue;

    // Look ahead up to 5 lines for parenthetical enactment note OR 第一条 / 第一章
    let hasBodySoon = false;
    for (let k = i + 1; k < Math.min(lines.length, i + 6); k++) {
      const look = lines[k]!;
      if (
        /^[（(].*(?:审判委员会|通过|修正|修订).*[）)]$/.test(look) ||
        /^第一[条章](?:[\s　]|$)/.test(look)
      ) {
        hasBodySoon = true;
        break;
      }
      if (SPC_TITLE_HEADING_RE.test(look)) break;
    }
    if (hasBodySoon) {
      starts.push({ idx: i, title: line.trim() });
    }
  }

  for (let s = 0; s < starts.length; s++) {
    const current = starts[s]!;
    const endIdx = s + 1 < starts.length ? starts[s + 1]!.idx : lines.length;
    const slice = lines.slice(current.idx + 1, endIdx);

    let preamble: string | null = null;
    let currentChapter: string | null = null;
    const articles: SpcInterpretationArticle[] = [];
    let active: {
      articleNumber: number;
      articleLabel: string;
      parentHeadings: string[];
      paragraphs: string[];
    } | null = null;

    const flush = (): void => {
      if (!active) return;
      articles.push({
        articleNumber: active.articleNumber,
        articleLabel: active.articleLabel,
        parentHeadings: active.parentHeadings,
        paragraphs: active.paragraphs,
        originalText: active.paragraphs.join("\n"),
      });
      active = null;
    };

    for (const line of slice) {
      if (
        !preamble &&
        articles.length === 0 &&
        /^[（(].*(?:审判委员会|通过|修正|修订|法释).*[）)]$/.test(line)
      ) {
        preamble = line;
        continue;
      }

      if (
        line.length <= 40 &&
        !line.includes("。") &&
        /^第[零〇一二三四五六七八九十百千万0-9]+章(?:[\s　]|$)/.test(line)
      ) {
        flush();
        currentChapter = normalizeHeading(line);
        continue;
      }

      const artMatch = /^(第([零〇一二三四五六七八九十百千万0-9]+)条)(?:[\s　]+|$)/.exec(line);
      if (artMatch && artMatch[1] && artMatch[2]) {
        const num = chineseNumeralToInt(artMatch[2]);
        if (num !== null && num > 0) {
          flush();
          active = {
            articleNumber: num,
            articleLabel: artMatch[1],
            parentHeadings: currentChapter ? [currentChapter] : [],
            paragraphs: [line],
          };
          continue;
        }
      }

      if (active) {
        // Stop at page footer or standalone next-document separator
        if (/^(?:责任编辑|打印本页|关闭窗口|附件[:：]|法释〔\d{4}〕\d+号$)/.test(line)) {
          flush();
          break;
        }
        active.paragraphs.push(line);
      }
    }
    flush();

    if (articles.length > 0) {
      instruments.push({
        title: current.title,
        preamble,
        articles,
      });
    }
  }

  return instruments;
}

/**
 * Deterministic HTML parser for official www.court.gov.cn judicial interpretations.
 * Isolates a specific republished interpretation inside multi-decision amendment announcements
 * (e.g. 法释〔2020〕17号) and preserves separate identity for the interpretation and amending decision.
 */
export function parseSpcInterpretationHtml(
  html: string,
  meta: SpcInterpretationMeta = {},
): SpcParsedInterpretation {
  const lines = extractCourtInterpretationLines(html);
  const fullText = lines.join("\n");

  const pageTitleMatch =
    /<div\s+class="detail"[\s\S]*?<div\s+class="title"[^>]*>([\s\S]*?)<\/div>/i.exec(html) ??
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const pageTitle = pageTitleMatch?.[1]
    ? decodeHtmlEntities(pageTitleMatch[1].replace(/<[^>]+>/g, "")).trim()
    : "";

  const publishTsMatch = /发布时间：\s*(\d{4}-\d{2}-\d{2})/.exec(html);
  const docNumMatch = /(法释\s*[〔\[【(（]\s*\d{4}\s*[〕\]】)）]\s*\d+\s*号)/.exec(fullText);
  const documentNumber =
    meta.documentNumberHint ??
    (docNumMatch?.[1]
      ? docNumMatch[1]
          .replace(/\s+/g, "")
          .replace(/[\[【(（]/g, "〔")
          .replace(/[\]】)）]/g, "〕")
      : null);

  const amendingDecisionMatch =
    /《(最高人民法院关于修改[^》]{4,120}的决定)》/.exec(fullText) ??
    /(最高人民法院关于修改[^\n。]{4,120}的决定)/.exec(pageTitle || fullText);
  const amendingDecisionTitle = amendingDecisionMatch?.[1]?.trim() ?? null;

  const instruments = extractSpcRepublishedInstruments(html);
  let selected: SpcRepublishedInstrument | undefined;
  if (meta.targetTitle) {
    const targetNorm = normalizeLegalText(meta.targetTitle).replace(/[《》]/g, "");
    selected =
      instruments.find((inst) => normalizeLegalText(inst.title) === targetNorm) ??
      instruments.find((inst) => normalizeLegalText(inst.title).includes(targetNorm));
  } else {
    selected = instruments[0];
  }

  // Fallback for single-document pages without repeated title line
  if (!selected) {
    const fallbackArticles: SpcInterpretationArticle[] = [];
    let active: {
      articleNumber: number;
      articleLabel: string;
      paragraphs: string[];
    } | null = null;
    const flush = (): void => {
      if (!active) return;
      fallbackArticles.push({
        articleNumber: active.articleNumber,
        articleLabel: active.articleLabel,
        parentHeadings: [],
        paragraphs: active.paragraphs,
        originalText: active.paragraphs.join("\n"),
      });
      active = null;
    };
    for (const line of lines) {
      const m = /^(第([零〇一二三四五六七八九十百千万0-9]+)条)(?:[\s　]+|$)/.exec(line);
      if (m && m[1] && m[2]) {
        const num = chineseNumeralToInt(m[2]);
        if (num !== null && num > 0) {
          flush();
          active = { articleNumber: num, articleLabel: m[1], paragraphs: [line] };
          continue;
        }
      }
      if (active) active.paragraphs.push(line);
    }
    flush();

    selected = {
      title: meta.targetTitle ?? (pageTitle || "最高人民法院司法解释"),
      preamble:
        lines.find((l) => /^[（(].*(?:审判委员会|通过|修正).*[）)]$/.test(l)) ?? null,
      articles: fallbackArticles,
    };
  }

  const preambleText = selected.preamble ?? "";
  let originalDocumentNumber: string | null = null;
  const origDocMatch = /(法释〔\d{4}〕\d+号)/.exec(preambleText);
  if (origDocMatch?.[1] && origDocMatch[1] !== documentNumber) {
    originalDocumentNumber = origDocMatch[1];
  }

  // Extract latest amendment adoption date or passage date
  const allPassDates = [
    ...preambleText.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日[^，。；）)]*通过/g),
  ];
  const latestPass = allPassDates[allPassDates.length - 1];
  const enactedDate =
    latestPass && latestPass[1] && latestPass[2] && latestPass[3]
      ? toIsoDate(latestPass[1], latestPass[2], latestPass[3])
      : null;

  // Effective date: check preamble, announcement header, and last article
  const effSource = `${preambleText}\n${lines.slice(0, 15).join("\n")}\n${selected.articles.slice(-2).map((a) => a.originalText).join("\n")}`;
  const effMatch = /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(effSource);
  const effectiveFrom =
    effMatch && effMatch[1] && effMatch[2] && effMatch[3]
      ? toIsoDate(effMatch[1], effMatch[2], effMatch[3])
      : null;

  const publishedDate = publishTsMatch?.[1] ?? enactedDate;

  return {
    title: selected.title,
    documentNumber,
    originalDocumentNumber,
    amendingDecisionTitle,
    officialUrl: meta.officialUrl ?? null,
    preamble: selected.preamble,
    enactedDate,
    publishedDate,
    effectiveFrom,
    articles: selected.articles,
  };
}

export interface SpcInterpretationFixtureDocument {
  url: string;
  html: string;
  targetTitle?: string;
  retrievedAt?: string;
}

export interface CnSpcInterpretationsAdapterOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
  fixtureDocuments?: SpcInterpretationFixtureDocument[];
}

function buildDefaultSpcInterpretationsSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: "CN_SPC_INTERPRETATIONS",
    name: "Supreme People's Court Judicial Interpretations (最高人民法院司法解释)",
    region: "Asia",
    jurisdiction_id: "cn-mainland",
    jurisdiction_label: "People's Republic of China (Mainland)",
    jurisdiction_scope: "national",
    publisher_kind: "Official court",
    publisher_name: "中华人民共和国最高人民法院",
    corpus_focus:
      "Public SPC judicial interpretations (法释) and republished amended texts on www.court.gov.cn",
    source_url: "https://www.court.gov.cn/fabu.html",
    documentation_url: "https://www.court.gov.cn/fabu.html",
    priority: "P0",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "permitted_with_polite_rate_limiting_and_attribution",
    probe_date: "2026-12-20",
    probe_evidence_ref: null,
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "official_url_and_fixture_catalog_retrieval",
      metadata: "fa_shi_document_number_amending_decision_and_effective_date",
      full_text: "server_rendered_html_isolated_republished_instruments",
      anchors: "chinese_article_labels",
      languages: ["zh-Hans"],
      translation_semantics: "original_authoritative_chinese_only",
      history_mode: "partial_revisions",
      date_semantics:
        "Separates original passage date, amending decision adoption date, and effective date (施行日期).",
      legislative_status: "tracks_amended_republished_text",
      citations: "fa_shi_document_numbers_and_article_anchors",
      freshness_updates: "official_court_publication_portal",
      authentication: "none_public_portal",
      rights: {
        license_evidence_url: "https://www.court.gov.cn/fabu.html",
        text_rights:
          "Official SPC judicial interpretations excluded from copyright under PRC Copyright Law Art. 5(1).",
        database_rights: "Polite rate limiting and source attribution to SPC required.",
        editorial_rights: "Website UI and editorial commentary belong to SPC.",
        robots_txt_policy: "No robots.txt restriction observed on www.court.gov.cn.",
      },
      observed_coverage_dates: {
        from: "2009-09-01",
        to: "2021-01-01",
        note: "Covers amended Urban Housing Lease Judicial Interpretation (法释〔2020〕17号, effective 2021-01-01, Arts. 1–16).",
      },
      tested_doc_types: ["judicial_interpretation_html", "omnibus_amendment_announcement_html"],
      caveats: [
        "Multi-decision omnibus announcements (such as 法释〔2020〕17号) republish multiple interpretations sequentially; parser strictly isolates each instrument.",
      ],
    },
  });
}

const URBAN_LEASE_INTERP_TITLE =
  "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释";

const DEFAULT_SPC_INTERP_FIXTURE_DOCUMENTS: readonly SpcInterpretationFixtureDocument[] = [
  {
    url: CN_SPC_INTERPRETATION_URL_2020_17,
    targetTitle: URBAN_LEASE_INTERP_TITLE,
    retrievedAt: "2026-12-20T00:00:00.000Z",
    html: `<html lang="zh-CN"><head><title>法释〔2020〕17号 - 中华人民共和国最高人民法院</title></head><body>
<div class="detail">
  <div class="title">最高人民法院关于修改《最高人民法院关于在民事审判工作中适用〈中华人民共和国工会法〉若干问题的解释》等二十七件民事类司法解释的决定</div>
  <div class="detail_mes"><ul><li>发布时间：2020-12-29 15:00:00</li></ul></div>
  <div class="txt_txt">
    <p>法释〔2020〕17号</p>
    <p>《最高人民法院关于修改〈最高人民法院关于在民事审判工作中适用《中华人民共和国工会法》若干问题的解释〉等二十七件民事类司法解释的决定》已于2020年12月23日由最高人民法院审判委员会第1823次会议通过，现予公布，自2021年1月1日起施行。</p>
    <p>最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释</p>
    <p>（2009年6月22日最高人民法院审判委员会第1469次会议通过，根据2020年12月23日最高人民法院审判委员会第1823次会议通过的《最高人民法院关于修改〈最高人民法院关于在民事审判工作中适用《中华人民共和国工会法》若干问题的解释〉等二十七件民事类司法解释的决定》修正）</p>
    <p>第一条　本解释所称城镇房屋，是指城市、镇规划区内的房屋。</p>
    <p>乡、村庄规划区内的房屋租赁合同纠纷案件，可以参照本解释处理。但法律另有规定的，适用其规定。</p>
    <p>当事人依照国家福利政策租赁公有住房、廉租住房、经济适用住房产生的纠纷案件，不适用本解释。</p>
    <p>第二条　出租人就未取得建设工程规划许可证或者未按照建设工程规划许可证的规定建设的房屋，与承租人订立的租赁合同无效。但在一审法庭辩论终结前取得建设工程规划许可证或者经主管部门批准建设的，人民法院应当认定有效。</p>
    <p>第三条　出租人就未经批准或者未按照批准内容建设的临时建筑，与承租人订立的租赁合同无效。但在一审法庭辩论终结前经主管部门批准建设的，人民法院应当认定有效。</p>
    <p>租赁期限超过临时建筑的使用期限，超过部分无效。但在一审法庭辩论终结前经主管部门批准延长使用期限的，人民法院应当认定延长使用期限内的租赁期间有效。</p>
    <p>第四条　当事人以房屋租赁合同未按照法律、行政法规规定办理登记备案手续为由，请求确认合同无效的，人民法院不予支持。</p>
    <p>当事人约定以办理登记备案手续为房屋租赁合同生效条件的，从其约定，但当事人一方已经履行主要义务，对方接受的除外。</p>
    <p>第五条　房屋租赁合同无效，当事人请求参照合同约定的租金标准支付房屋占有使用费的，人民法院一般应予支持。</p>
    <p>当事人请求赔偿因合同无效受到的损失，人民法院应当依照民法典第一百五十七条和本解释第七条、第十一条、第十二条的规定处理。</p>
    <p>第六条　出租人就同一房屋订立数份租赁合同，在合同均有效的情况下，承租人均主张履行合同的，人民法院按照下列顺序确定履行合同的承租人：（一）已经合法占有租赁房屋的；（二）已经办理登记备案手续的；（三）合同成立在先的。</p>
    <p>第七条　承租人经出租人同意装饰装修，租赁合同无效时，未形成附合的装饰装修物，出租人同意利用的，可折价归出租人所有；不同意利用的，可由承租人拆除。</p>
    <p>第八条　因下列情形之一，导致租赁房屋无法使用，承租人请求解除合同的，人民法院应予支持：（一）租赁房屋被司法机关或者行政机关依法查封、扣押的；（二）租赁房屋权属有争议的；（三）租赁房屋具有违反法律、行政法规关于房屋使用条件强制性规定情况的。</p>
    <p>第九条　承租人经出租人同意装饰装修，租赁期间届满或者合同解除时，除当事人另有约定外，未形成附合的装饰装修物，可由承租人拆除。</p>
    <p>第十条　承租人经出租人同意装饰装修，租赁期间届满时，承租人请求出租人补偿附合装饰装修费用的，不予支持。但当事人另有约定的除外。</p>
    <p>第十一条　承租人经出租人同意装饰装修，合同解除时，双方对已形成附合的装饰装修物的处理没有约定的，人民法院按照下列情形分别处理。</p>
    <p>第十二条　承租人未经出租人同意装饰装修或者扩建发生的费用，由承租人负担。出租人请求承租人恢复原状或者赔偿损失的，人民法院应予支持。</p>
    <p>第十三条　承租人经出租人同意将租赁房屋转租给第三人时，转租期限超过承租人剩余租赁期限的，人民法院应当认定超过部分的约定对出租人不具有法律约束力，但出租人与承租人另有约定的除外。</p>
    <p>第十四条　出租人知道或者应当知道承租人转租，但在六个月内未提出异议，出租人以承租人未经同意为由请求解除合同或者认定转租合同无效的，人民法院不予支持。</p>
    <p>第十五条　租赁房屋在承租人按照租赁合同占有期限内发生所有权变动，承租人请求房屋受让人继续履行原租赁合同的，人民法院应予支持。</p>
    <p>第十六条　本解释施行后，人民法院新受理的一审案件，适用本解释。本解释施行前已经终审、本解释施行后当事人申请再审或者按照审判监督程序决定再审的案件，不适用本解释。</p>
    <p>最高人民法院关于审理买卖合同纠纷案件适用法律问题的解释</p>
    <p>（2012年3月31日最高人民法院审判委员会第1545次会议通过，根据2020年12月23日修正）</p>
    <p>第一条　当事人之间没有书面合同，一方以送货单、收货单、结算单、发票等主张存在买卖合同关系的，人民法院应当结合当事人之间的交易方式、交易习惯以及其他相关证据，对买卖合同是否成立作出认定。</p>
  </div>
  <div class="txt_etr">责任编辑：最高法</div>
</div></body></html>`,
  },
];

export class CnSpcInterpretationsAdapter implements SourceAdapter {
  public readonly sourceId = "CN_SPC_INTERPRETATIONS";
  private readonly mode: CnAdapterMode;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly fixtureDocuments: readonly SpcInterpretationFixtureDocument[];
  private readonly sourceRecord: SourceRecord;
  private readonly lastRequestAtRef = { value: 0 };

  constructor(options: CnSpcInterpretationsAdapterOptions = {}) {
    this.mode = options.mode ?? "fixture";
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 12_000, 500), MAX_TIMEOUT_MS);
    this.minRequestIntervalMs = Math.max(options.minRequestIntervalMs ?? 300, 0);
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.fixtureDocuments =
      options.fixtureDocuments ?? DEFAULT_SPC_INTERP_FIXTURE_DOCUMENTS;
    this.sourceRecord =
      tryLoadRegistrySourceRecord(this.sourceId, this.workspaceRoot) ??
      buildDefaultSpcInterpretationsSourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.sourceRecord);
  }

  public complianceGate(): ComplianceGateStatus {
    return {
      source_id: this.sourceId,
      gate: "permitted_with_polite_rate_limiting_and_attribution",
      live_requests_allowed: true,
      fixture_fallback_allowed: true,
      auth_configured: true,
      robots_txt_compliant: true,
      reason:
        "Public Supreme People's Court judicial interpretation announcements on www.court.gov.cn; polite rate limiting and attribution enforced.",
    };
  }

  private buildEntities(
    parsed: SpcParsedInterpretation,
    snapshot: AcquisitionSnapshot,
    fixtureBacked: boolean,
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const workId = deterministicId("work", this.sourceId, parsed.title);
    const publisherIds: Record<string, string> = {};
    if (parsed.documentNumber) publisherIds.document_number = parsed.documentNumber;
    if (parsed.originalDocumentNumber) {
      publisherIds.original_document_number = parsed.originalDocumentNumber;
    }
    if (parsed.amendingDecisionTitle) {
      publisherIds.amending_decision = parsed.amendingDecisionTitle;
    }

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院",
      document_kind: "judicial_interpretation",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence: `SPC judicial interpretation (${parsed.documentNumber ?? "法释"}${parsed.amendingDecisionTitle ? `; amended by 《${parsed.amendingDecisionTitle}》` : ""}) published on www.court.gov.cn.`,
      publisher_identifiers: publisherIds,
      canonical_title: parsed.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: parsed.officialUrl,
    };

    const versionId = deterministicId(
      "ver",
      workId,
      parsed.documentNumber ?? parsed.effectiveFrom ?? "current",
    );
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `${parsed.documentNumber ?? "修正版"} (${parsed.effectiveFrom ?? "effective"})`,
      publisher_version_id: parsed.documentNumber,
      enacted_date: parsed.enactedDate,
      published_date: parsed.publishedDate,
      effective_from: parsed.effectiveFrom,
      effective_to: null,
      decision_date: parsed.enactedDate,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: parsed.effectiveFrom ? "day" : "unknown",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: `www.court.gov.cn republished amended text (${parsed.documentNumber ?? "法释"})`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: parsed.effectiveFrom,
        to: null,
        complete: false,
        note: "Amended judicial interpretation text republished by SPC.",
      },
    };

    const renditionId = deterministicId("ren", versionId, "zh-Hans");
    const rendition: LanguageRendition = {
      rendition_id: renditionId,
      version_id: versionId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: parsed.officialUrl,
      content_type: snapshot.content_type,
    };

    const fragments: Fragment[] = parsed.articles.map((art, idx) => ({
      fragment_id: deterministicId("frag", renditionId, art.articleLabel),
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: art.articleLabel,
      parent_headings: art.parentHeadings,
      sequence_index: idx,
      original_text: art.originalText,
      normalized_text: normalizeLegalText(art.originalText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: fixtureBacked
        ? "parseSpcInterpretationHtml(fixture)"
        : "parseSpcInterpretationHtml(live)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: parsed.officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: "authoritative_text",
    }));

    return { work, version, rendition, fragments };
  }

  private loadFixtureBundles(): Array<{
    parsed: SpcParsedInterpretation;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  }> {
    return this.fixtureDocuments.map((doc) => {
      const buf = Buffer.from(doc.html, "utf8");
      const sha = sha256Hex(buf);
      const parsed = parseSpcInterpretationHtml(doc.html, {
        officialUrl: doc.url,
        targetTitle: doc.targetTitle,
      });
      const snapshot: AcquisitionSnapshot = {
        snapshot_id: deterministicId("snap", this.sourceId, doc.url, sha),
        source_id: this.sourceId,
        source_url: doc.url,
        final_url: doc.url,
        retrieved_at: doc.retrievedAt ?? "2026-12-20T00:00:00.000Z",
        http_status: 200,
        content_type: "text/html; charset=utf-8",
        byte_length: buf.byteLength,
        sha256: sha,
        storage_ref: `fixture:${doc.url}`,
        fixture_backed: true,
        rights_note:
          "Official SPC judicial interpretation text excluded from copyright under PRC Copyright Law Art. 5(1); source www.court.gov.cn.",
        license_url: "https://www.court.gov.cn/fabu.html",
      };
      return {
        parsed,
        snapshot,
        ...this.buildEntities(parsed, snapshot, true),
      };
    });
  }

  private async fetchLiveInterpretation(
    url: string,
    targetTitle?: string,
    signal?: AbortSignal,
  ): Promise<{
    parsed: SpcParsedInterpretation;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  }> {
    const res = await politeHttpGet(url, {
      fetchImpl: this.fetchImpl,
      userAgent: this.userAgent,
      timeoutMs: this.timeoutMs,
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      lastRequestAtRef: this.lastRequestAtRef,
      minRequestIntervalMs: this.minRequestIntervalMs,
      signal,
    });
    if (res.httpStatus !== 200) {
      throw new Error(`www.court.gov.cn returned HTTP ${res.httpStatus} for ${url}`);
    }
    const html = res.buffer.toString("utf8");
    const parsed = parseSpcInterpretationHtml(html, {
      officialUrl: res.finalUrl,
      targetTitle,
    });
    const snapshot: AcquisitionSnapshot = {
      snapshot_id: deterministicId("snap", this.sourceId, res.finalUrl, res.sha256),
      source_id: this.sourceId,
      source_url: url,
      final_url: res.finalUrl,
      retrieved_at: res.retrievedAt,
      http_status: res.httpStatus,
      content_type: res.contentType,
      byte_length: res.buffer.byteLength,
      sha256: res.sha256,
      storage_ref: `live:${res.finalUrl}`,
      fixture_backed: false,
      rights_note:
        "Official SPC judicial interpretation text excluded from copyright under PRC Copyright Law Art. 5(1); source www.court.gov.cn.",
      license_url: "https://www.court.gov.cn/fabu.html",
    };
    return {
      parsed,
      snapshot,
      ...this.buildEntities(parsed, snapshot, false),
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [];

    if (query.workspace_scope && query.workspace_scope !== "public") {
      filtersApplied.push("workspace_scope");
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [`CN_SPC_INTERPRETATIONS serves public interpretations only (scope=${query.workspace_scope}).`],
        fixture_backed: this.mode === "fixture",
      };
    }

    if (query.jurisdictions?.length) {
      filtersApplied.push("jurisdictions");
      const matchesCn = query.jurisdictions.some((j) =>
        ["cn-mainland", "cn", "prc", "global-multi"].includes(j.toLowerCase()),
      );
      if (!matchesCn) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    if (query.document_kinds?.length) {
      filtersApplied.push("document_kinds");
      if (!query.document_kinds.includes("judicial_interpretation")) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);
    let bundles: ReturnType<CnSpcInterpretationsAdapter["loadFixtureBundles"]> = [];
    let fixtureBacked = true;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        bundles = [
          await this.fetchLiveInterpretation(
            CN_SPC_INTERPRETATION_URL_2020_17,
            URBAN_LEASE_INTERP_TITLE,
            signal,
          ),
        ];
        fixtureBacked = false;
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings: [
              `CN_SPC_INTERPRETATIONS live search failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
          };
        }
        warnings.push(
          `CN_SPC_INTERPRETATIONS live fetch failed (${err instanceof Error ? err.message : String(err)}); falling back to fixture.`,
        );
        bundles = this.loadFixtureBundles();
        fixtureBacked = true;
      }
    } else {
      bundles = this.loadFixtureBundles();
    }

    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const terms = qNorm
      .replace(/[《》]/g, " ")
      .split(/[\s,，。；、:：/]+/)
      .filter((t) => t.length >= 2);

    const items: AdapterSearchItem[] = [];
    for (const bundle of bundles) {
      for (const frag of bundle.fragments) {
        const hay = `${bundle.work.canonical_title} ${bundle.parsed.documentNumber ?? ""} ${frag.anchor} ${frag.normalized_text}`.toLowerCase();
        let score = 0;
        if (qNorm && frag.normalized_text.toLowerCase().includes(qNorm)) score += 15;
        else if (qNorm && hay.includes(qNorm)) score += 8;
        for (const t of terms) {
          if (frag.normalized_text.toLowerCase().includes(t)) score += 6;
          else if (hay.includes(t)) score += 3;
        }
        if (score > 0 || qNorm.length === 0) {
          items.push({
            work: bundle.work,
            version: bundle.version,
            rendition: bundle.rendition,
            fragment: frag,
            snapshot: bundle.snapshot,
            score: score || 1,
            snippet: frag.original_text.slice(0, 200),
            temporal_caveat: null,
          });
        }
      }
    }

    items.sort((a, b) => b.score - a.score || a.fragment.sequence_index - b.fragment.sequence_index);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    if (request.workspace_scope && request.workspace_scope !== "public") {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [`CN_SPC_INTERPRETATIONS serves public interpretations only (scope=${request.workspace_scope}).`],
        fixture_backed: this.mode === "fixture",
      };
    }

    const pubId = request.publisher_identifier?.trim() ?? "";
    const targetUrl = /^https?:\/\//i.test(pubId)
      ? pubId
      : CN_SPC_INTERPRETATION_URL_2020_17;
    const targetTitle =
      request.work_id?.includes("城镇房屋租赁") ||
      pubId.includes("2020") ||
      pubId.includes("282621") ||
      pubId.includes("城镇房屋租赁")
        ? URBAN_LEASE_INTERP_TITLE
        : undefined;

    let chosen: ReturnType<CnSpcInterpretationsAdapter["loadFixtureBundles"]>[number] | undefined;
    let fixtureBacked = true;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        chosen = await this.fetchLiveInterpretation(targetUrl, targetTitle, signal);
        fixtureBacked = false;
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            found: false,
            work: null,
            version: null,
            renditions: [],
            fragments: [],
            snapshots: [],
            warnings: [
              `CN_SPC_INTERPRETATIONS live fetch failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
          };
        }
        warnings.push(
          `CN_SPC_INTERPRETATIONS live fetch unavailable (${err instanceof Error ? err.message : String(err)}); falling back to fixture.`,
        );
      }
    }

    if (!chosen) {
      const bundles = this.loadFixtureBundles();
      chosen = bundles.find(
        (b) =>
          (request.work_id &&
            (b.work.work_id === request.work_id ||
              b.work.canonical_title.includes(request.work_id))) ||
          (pubId &&
            (b.parsed.documentNumber === pubId ||
              b.parsed.officialUrl === pubId ||
              b.work.canonical_title.includes(pubId))) ||
          (!request.work_id && !pubId),
      );
      fixtureBacked = true;
    }

    if (!chosen) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [...warnings, `No CN_SPC_INTERPRETATIONS record matched.`],
        fixture_backed: fixtureBacked,
      };
    }

    const reqAnchorKey = request.anchor ? canonicalizeAnchorKey(request.anchor) : null;
    const fragments = request.anchor
      ? chosen.fragments.filter(
          (f) =>
            f.anchor === request.anchor ||
            normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
            (reqAnchorKey !== null &&
              reqAnchorKey.length > 0 &&
              canonicalizeAnchorKey(f.anchor) === reqAnchorKey),
        )
      : chosen.fragments;

    return {
      source_id: this.sourceId,
      found: true,
      work: chosen.work,
      version: chosen.version,
      renditions: [chosen.rendition],
      fragments,
      snapshots: [chosen.snapshot],
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const t0 = Date.now();
    if (this.mode === "fixture") {
      const bundles = this.loadFixtureBundles();
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `CN_SPC_INTERPRETATIONS fixture mode active (${bundles.length} instrument(s)).`,
      };
    }
    try {
      const res = await politeHttpGet(CN_SPC_INTERPRETATION_URL_2020_17, {
        fetchImpl: this.fetchImpl,
        userAgent: this.userAgent,
        timeoutMs: this.timeoutMs,
        accept: "text/html",
        lastRequestAtRef: this.lastRequestAtRef,
        minRequestIntervalMs: this.minRequestIntervalMs,
        signal,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: res.httpStatus === 200 ? "healthy" : "degraded",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `Live probe to www.court.gov.cn returned HTTP ${res.httpStatus} (${res.buffer.byteLength} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: this.mode === "hybrid" ? "degraded" : "blocked",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `Live probe to www.court.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 3. CN_LAW_CORPUS — Secondary CC0 Online JSON Client for chinese-law-corpus
// ---------------------------------------------------------------------------

export interface CnLawCorpusIndexEntry {
  slug: string;
  title: string;
  category?: string;
  issuingAuthority?: string;
  publishDate?: string | null;
  effectiveDate?: string | null;
  status?: string;
  articleCount?: number;
}

export interface CnLawCorpusArticleJson {
  articleNumber?: string;
  articleNumberBase?: number;
  articleNumberSuffix?: number | string | null;
  occurrence?: number;
  path?: string[];
  title?: string;
  content?: string;
  text?: string;
}

export interface CnLawCorpusLawJson {
  slug?: string;
  id?: string;
  title?: string;
  name?: string;
  category?: string;
  issuingAuthority?: string;
  office?: string;
  publishDate?: string | null;
  publishedDate?: string | null;
  effectiveDate?: string | null;
  status?: string;
  articleCount?: number;
  retrievedAt?: string | null;
  originalFilesBundled?: boolean;
  sourceUrl?: string | null;
  articles?: CnLawCorpusArticleJson[];
}

export interface CnLawCorpusAdapterOptions {
  mode?: CnAdapterMode;
  baseUrl?: string;
  /** Optional SHA-256 hex digest pin for `laws/index.json` bytes. Mismatches fail closed! */
  expectedIndexSha256?: string;
  /** Maximum cached law JSON documents in bounded LRU cache (default 64). */
  maxCacheEntries?: number;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
  /** Optional fixture index & laws for deterministic fixture/test mode. */
  fixtureIndex?: CnLawCorpusIndexEntry[];
  fixtureLaws?: Record<string, CnLawCorpusLawJson>;
}

function buildDefaultCnLawCorpusSourceRecord(baseUrl: string): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: "CN_LAW_CORPUS",
    name: "chinese-law-corpus CC0 Secondary JSON Mirror",
    region: "Asia",
    jurisdiction_id: "cn-mainland",
    jurisdiction_label: "People's Republic of China (Mainland)",
    jurisdiction_scope: "national",
    publisher_kind: "Third-party CC0 secondary compilation (non-official)",
    publisher_name: "chinese-law-corpus (CC0 community curation)",
    corpus_focus:
      "Secondary structured JSON transcriptions of PRC statutes, administrative regulations, and judicial interpretations (CC0)",
    source_url: `${baseUrl.replace(/\/+$/, "")}/laws/index.json`,
    documentation_url: "https://github.com/lttxzmj/chinese-law-corpus",
    priority: "P1",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "secondary_reference_only",
    probe_date: "2026-12-20",
    probe_evidence_ref: null,
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "json_index_lookup_then_slug_fetch",
      metadata: "slug_title_category_effective_date_article_count",
      full_text: "secondary_cc0_json_transcription_not_official_publisher",
      anchors: "articleNumberBase_articleNumberSuffix_occurrence_and_path",
      languages: ["zh-Hans"],
      translation_semantics: "secondary_transcription_chinese_only",
      history_mode: "current_only",
      date_semantics:
        "Records publishDate/effectiveDate from mirror metadata; mirror retrievedAt may be null.",
      legislative_status: "secondary_mirror_status_unverified_against_official_gazette",
      citations: "slug_and_article_number_base",
      freshness_updates: "pinned_via_index_json_sha256",
      authentication: "none_public_cc0_object_storage",
      rights: {
        license_evidence_url: "https://github.com/lttxzmj/chinese-law-corpus/blob/master/LICENSE",
        text_rights: "CC0 1.0 Universal curation; underlying PRC statutory texts fall under Copyright Law Art. 5(1).",
        database_rights: "CC0 secondary compilation; never claim official publisher authenticity.",
        editorial_rights: "Secondary JSON schema and segmentation under CC0.",
        robots_txt_policy: "Static JSON object endpoint; bounded polite caching enforced.",
      },
      observed_coverage_dates: {
        from: null,
        to: "2026-12-20",
        note: "1,512 works / 56,221 articles observed in secondary CC0 index; verify every citation against official publisher text.",
      },
      tested_doc_types: ["secondary_cc0_statute_json", "secondary_cc0_regulation_json"],
      caveats: [CN_LAW_CORPUS_SECONDARY_CAVEAT],
    },
  });
}

function mapCorpusCategoryToDocumentKind(category?: string): {
  documentKind: DocumentKind;
  authorityLevel: AuthorityLevel;
} {
  const c = (category ?? "").trim();
  if (/宪法/.test(c)) {
    return { documentKind: "constitution", authorityLevel: "constitutional" };
  }
  if (/司法解释/.test(c)) {
    return {
      documentKind: "judicial_interpretation",
      authorityLevel: "judicial_binding_or_guiding",
    };
  }
  if (/行政法规|部门规章|法规/.test(c)) {
    return { documentKind: "regulation", authorityLevel: "secondary_legislation" };
  }
  return { documentKind: "statute", authorityLevel: "primary_legislation" };
}

function formatCorpusArticleAnchor(
  art: CnLawCorpusArticleJson,
  fallbackIndex: number,
  occurrenceCount: number,
): string {
  if (art.articleNumber && art.articleNumber.trim().length > 0) {
    const base = art.articleNumber.trim();
    return occurrenceCount > 1 && art.occurrence && art.occurrence > 1
      ? `${base} (${art.occurrence})`
      : base;
  }
  if (typeof art.articleNumberBase === "number" && art.articleNumberBase > 0) {
    const suffix =
      art.articleNumberSuffix !== undefined &&
      art.articleNumberSuffix !== null &&
      String(art.articleNumberSuffix).trim() !== ""
        ? `之${String(art.articleNumberSuffix).trim()}`
        : "";
    const occ =
      occurrenceCount > 1 && art.occurrence && art.occurrence > 1
        ? ` (${art.occurrence})`
        : "";
    return `第${art.articleNumberBase}条${suffix}${occ}`;
  }
  return `条文-${fallbackIndex + 1}`;
}

export class CnLawCorpusAdapter implements SourceAdapter {
  public readonly sourceId = "CN_LAW_CORPUS";
  private readonly mode: CnAdapterMode;
  private readonly baseUrl: string;
  private readonly expectedIndexSha256: string | null;
  private readonly maxCacheEntries: number;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly fixtureIndex: CnLawCorpusIndexEntry[];
  private readonly fixtureLaws: Record<string, CnLawCorpusLawJson>;
  private readonly sourceRecord: SourceRecord;
  private readonly lastRequestAtRef = { value: 0 };

  private cachedIndex: {
    entries: CnLawCorpusIndexEntry[];
    sha256: string;
    retrievedAt: string;
    sourceUrl: string;
    byteLength: number;
    fixtureBacked: boolean;
  } | null = null;

  // Insertion-ordered Map used as a bounded in-memory LRU cache for laws/<slug>.json
  private readonly lawCache = new Map<
    string,
    {
      law: CnLawCorpusLawJson;
      sha256: string;
      byteLength: number;
      retrievedAt: string;
      sourceUrl: string;
      fixtureBacked: boolean;
    }
  >();

  constructor(options: CnLawCorpusAdapterOptions = {}) {
    this.mode = options.mode ?? "live";
    this.baseUrl = (options.baseUrl ?? DEFAULT_CN_LAW_CORPUS_BASE_URL).replace(/\/+$/, "");
    this.expectedIndexSha256 = options.expectedIndexSha256?.toLowerCase() ?? null;
    this.maxCacheEntries = Math.max(options.maxCacheEntries ?? 64, 1);
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 12_000, 500), MAX_TIMEOUT_MS);
    this.minRequestIntervalMs = Math.max(options.minRequestIntervalMs ?? 200, 0);
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.fixtureIndex = options.fixtureIndex ?? [];
    this.fixtureLaws = options.fixtureLaws ?? {};
    this.sourceRecord =
      tryLoadRegistrySourceRecord(this.sourceId, this.workspaceRoot) ??
      buildDefaultCnLawCorpusSourceRecord(this.baseUrl);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.sourceRecord);
  }

  public complianceGate(): ComplianceGateStatus {
    return {
      source_id: this.sourceId,
      gate: "secondary_reference_only",
      live_requests_allowed: true,
      fixture_fallback_allowed: this.fixtureIndex.length > 0,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: CN_LAW_CORPUS_SECONDARY_CAVEAT,
    };
  }

  public getPinnedIndexSha256(): string | null {
    return this.cachedIndex?.sha256 ?? this.expectedIndexSha256;
  }

  public getCacheSize(): number {
    return this.lawCache.size;
  }

  private putLawCache(
    key: string,
    value: {
      law: CnLawCorpusLawJson;
      sha256: string;
      byteLength: number;
      retrievedAt: string;
      sourceUrl: string;
      fixtureBacked: boolean;
    },
  ): void {
    if (this.lawCache.has(key)) {
      this.lawCache.delete(key);
    }
    this.lawCache.set(key, value);
    while (this.lawCache.size > this.maxCacheEntries) {
      const oldestKey = this.lawCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.lawCache.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  private parseIndexJson(rawJson: unknown): CnLawCorpusIndexEntry[] {
    const arr: unknown[] = Array.isArray(rawJson)
      ? rawJson
      : rawJson && typeof rawJson === "object"
        ? (((rawJson as Record<string, unknown>).laws as unknown[]) ??
          ((rawJson as Record<string, unknown>).items as unknown[]) ??
          [])
        : [];

    const out: CnLawCorpusIndexEntry[] = [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const slug = String(r.slug ?? r.id ?? "").trim();
      const title = String(r.title ?? r.name ?? "").trim();
      if (!slug || !title) continue;
      out.push({
        slug,
        title,
        category: typeof r.category === "string" ? r.category : undefined,
        issuingAuthority:
          typeof r.issuingAuthority === "string"
            ? r.issuingAuthority
            : typeof r.office === "string"
              ? r.office
              : undefined,
        publishDate:
          typeof r.publishDate === "string"
            ? r.publishDate
            : typeof r.publishedDate === "string"
              ? r.publishedDate
              : null,
        effectiveDate: typeof r.effectiveDate === "string" ? r.effectiveDate : null,
        status: typeof r.status === "string" ? r.status : undefined,
        articleCount: typeof r.articleCount === "number" ? r.articleCount : undefined,
      });
    }
    return out;
  }

  private async loadIndex(
    signal?: AbortSignal,
    forceRefresh = false,
  ): Promise<{
    entries: CnLawCorpusIndexEntry[];
    sha256: string;
    retrievedAt: string;
    sourceUrl: string;
    byteLength: number;
    fixtureBacked: boolean;
    warnings: string[];
  }> {
    const warnings: string[] = [];
    if (this.cachedIndex && !forceRefresh) {
      return { ...this.cachedIndex, warnings };
    }

    if (this.mode === "fixture") {
      const serialized = Buffer.from(JSON.stringify(this.fixtureIndex), "utf8");
      const sha = sha256Hex(serialized);
      if (this.expectedIndexSha256 && sha !== this.expectedIndexSha256) {
        throw new Error(
          `CN_LAW_CORPUS index SHA-256 pin mismatch: expected ${this.expectedIndexSha256}, got ${sha}`,
        );
      }
      this.cachedIndex = {
        entries: this.fixtureIndex,
        sha256: sha,
        retrievedAt: "2026-12-20T00:00:00.000Z",
        sourceUrl: `${this.baseUrl}/laws/index.json`,
        byteLength: serialized.byteLength,
        fixtureBacked: true,
      };
      return { ...this.cachedIndex, warnings };
    }

    const indexUrl = `${this.baseUrl}/laws/index.json`;
    const res = await politeHttpGet(indexUrl, {
      fetchImpl: this.fetchImpl,
      userAgent: this.userAgent,
      timeoutMs: this.timeoutMs,
      accept: "application/json",
      lastRequestAtRef: this.lastRequestAtRef,
      minRequestIntervalMs: this.minRequestIntervalMs,
      signal,
    });
    if (res.httpStatus !== 200) {
      throw new Error(`CN_LAW_CORPUS index fetch failed with HTTP ${res.httpStatus}`);
    }
    if (this.expectedIndexSha256 && res.sha256 !== this.expectedIndexSha256) {
      throw new Error(
        `CN_LAW_CORPUS index SHA-256 pin mismatch: expected ${this.expectedIndexSha256}, got ${res.sha256}`,
      );
    }
    if (this.cachedIndex && this.cachedIndex.sha256 !== res.sha256) {
      warnings.push(
        `CN_LAW_CORPUS laws/index.json digest changed (${this.cachedIndex.sha256.slice(0, 12)} -> ${res.sha256.slice(0, 12)}); invalidating cached law entries.`,
      );
      this.lawCache.clear();
    }

    const parsedJson = JSON.parse(res.buffer.toString("utf8")) as unknown;
    const entries = this.parseIndexJson(parsedJson);
    this.cachedIndex = {
      entries,
      sha256: res.sha256,
      retrievedAt: res.retrievedAt,
      sourceUrl: res.finalUrl,
      byteLength: res.buffer.byteLength,
      fixtureBacked: false,
    };
    return { ...this.cachedIndex, warnings };
  }

  private async loadLawBySlug(
    slug: string,
    signal?: AbortSignal,
  ): Promise<{
    law: CnLawCorpusLawJson;
    sha256: string;
    byteLength: number;
    retrievedAt: string;
    sourceUrl: string;
    fixtureBacked: boolean;
  }> {
    // Reject path traversal in slug
    if (!/^[A-Za-z0-9._-]+$/.test(slug) || slug.includes("..")) {
      throw new Error(`Invalid CN_LAW_CORPUS slug: ${slug}`);
    }

    const cacheKey = `${this.cachedIndex?.sha256 ?? "unpinned"}:${slug}`;
    const existing = this.lawCache.get(cacheKey);
    if (existing) {
      // Refresh LRU order
      this.putLawCache(cacheKey, existing);
      return existing;
    }

    if (this.mode === "fixture") {
      const law = this.fixtureLaws[slug];
      if (!law) {
        throw new Error(`CN_LAW_CORPUS fixture slug not found: ${slug}`);
      }
      const buf = Buffer.from(JSON.stringify(law), "utf8");
      const record = {
        law,
        sha256: sha256Hex(buf),
        byteLength: buf.byteLength,
        retrievedAt: "2026-12-20T00:00:00.000Z",
        sourceUrl: `${this.baseUrl}/laws/${slug}.json`,
        fixtureBacked: true,
      };
      this.putLawCache(cacheKey, record);
      return record;
    }

    const lawUrl = `${this.baseUrl}/laws/${encodeURIComponent(slug)}.json`;
    const res = await politeHttpGet(lawUrl, {
      fetchImpl: this.fetchImpl,
      userAgent: this.userAgent,
      timeoutMs: this.timeoutMs,
      accept: "application/json",
      lastRequestAtRef: this.lastRequestAtRef,
      minRequestIntervalMs: this.minRequestIntervalMs,
      signal,
    });
    if (res.httpStatus !== 200) {
      throw new Error(`CN_LAW_CORPUS law fetch failed (HTTP ${res.httpStatus}) for slug=${slug}`);
    }
    const law = JSON.parse(res.buffer.toString("utf8")) as CnLawCorpusLawJson;
    const record = {
      law,
      sha256: res.sha256,
      byteLength: res.buffer.byteLength,
      retrievedAt: res.retrievedAt,
      sourceUrl: res.finalUrl,
      fixtureBacked: false,
    };
    this.putLawCache(cacheKey, record);
    return record;
  }

  private buildSecondaryEntities(
    slug: string,
    record: Awaited<ReturnType<CnLawCorpusAdapter["loadLawBySlug"]>>,
    indexSha256: string | null,
    extraWarnings: string[],
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
    snapshot: AcquisitionSnapshot;
  } {
    const law = record.law;
    const title = (law.title ?? law.name ?? slug).trim();
    const { documentKind, authorityLevel } = mapCorpusCategoryToDocumentKind(law.category);
    const workId = deterministicId("work", this.sourceId, slug);

    if (law.retrievedAt === null) {
      extraWarnings.push(
        `CN_LAW_CORPUS entry '${slug}' reports retrievedAt=null; upstream observation time is unrecorded by mirror.`,
      );
    }
    if (law.originalFilesBundled === false) {
      extraWarnings.push(
        `CN_LAW_CORPUS entry '${slug}' reports originalFilesBundled=false; only secondary JSON transcription is present.`,
      );
    }

    const articles = Array.isArray(law.articles) ? law.articles : [];
    if (typeof law.articleCount === "number" && law.articleCount !== articles.length) {
      extraWarnings.push(
        `CN_LAW_CORPUS entry '${slug}' declared articleCount=${law.articleCount} but JSON contained ${articles.length} article(s).`,
      );
    }

    const publisherIds: Record<string, string> = {
      corpus_slug: slug,
      source_authority: "secondary_third_party",
    };
    if (indexSha256) publisherIds.index_sha256 = indexSha256;

    // Never claim official publisher authenticity: official_url is null, rendition is summary_not_authoritative, text_authority is commentary.
    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "cn-mainland",
      issuing_body: law.issuingAuthority ?? law.office ?? "未标注制定机关（第三方转抄）",
      document_kind: documentKind,
      authority_level: authorityLevel,
      authority_evidence: CN_LAW_CORPUS_SECONDARY_CAVEAT,
      publisher_identifiers: publisherIds,
      canonical_title: title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: null,
    };

    const effectiveFrom = law.effectiveDate ?? null;
    const publishedDate = law.publishDate ?? law.publishedDate ?? null;
    const versionId = deterministicId("ver", workId, record.sha256.slice(0, 16));
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `CC0 secondary mirror (${slug}, sha256:${record.sha256.slice(0, 10)})`,
      publisher_version_id: slug,
      enacted_date: null,
      published_date: publishedDate,
      effective_from: effectiveFrom,
      effective_to: null,
      decision_date: null,
      observed_at: record.retrievedAt,
      temporal_granularity: effectiveFrom ? "day" : "unknown",
      temporal_uncertainty: CN_LAW_CORPUS_SECONDARY_CAVEAT,
      status: law.status === "repealed" ? "repealed" : "in_force",
      status_source: "chinese-law-corpus CC0 secondary mirror (unverified against official gazette)",
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: effectiveFrom,
        to: null,
        complete: false,
        note: CN_LAW_CORPUS_SECONDARY_CAVEAT,
      },
    };

    const renditionId = deterministicId("ren", versionId, "zh-Hans");
    const rendition: LanguageRendition = {
      rendition_id: renditionId,
      version_id: versionId,
      language: "zh-Hans",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: null,
      content_type: "application/json",
    };

    const snapshot: AcquisitionSnapshot = {
      snapshot_id: deterministicId("snap", this.sourceId, record.sourceUrl, record.sha256),
      source_id: this.sourceId,
      source_url: record.sourceUrl,
      final_url: record.sourceUrl,
      retrieved_at: record.retrievedAt,
      http_status: 200,
      content_type: "application/json",
      byte_length: record.byteLength,
      sha256: record.sha256,
      storage_ref: record.fixtureBacked ? `fixture:${record.sourceUrl}` : `live:${record.sourceUrl}`,
      fixture_backed: record.fixtureBacked,
      rights_note: `CC0 1.0 Universal secondary transcription (chinese-law-corpus). ${CN_LAW_CORPUS_SECONDARY_CAVEAT}`,
      license_url: "https://github.com/lttxzmj/chinese-law-corpus/blob/master/LICENSE",
    };

    // Count anchor occurrences to ensure collision-free fragment IDs
    const baseCounts = new Map<string, number>();
    for (let i = 0; i < articles.length; i++) {
      const a = articles[i]!;
      const k = a.articleNumber ?? String(a.articleNumberBase ?? i + 1);
      baseCounts.set(k, (baseCounts.get(k) ?? 0) + 1);
    }

    const fragments: Fragment[] = articles.map((art, idx) => {
      const baseKey = art.articleNumber ?? String(art.articleNumberBase ?? idx + 1);
      const anchor = formatCorpusArticleAnchor(art, idx, baseCounts.get(baseKey) ?? 1);
      const body = (art.content ?? art.text ?? "").trim();
      const parentHeadings = Array.isArray(art.path) ? art.path.filter(Boolean) : [];
      return {
        fragment_id: deterministicId(
          "frag",
          renditionId,
          anchor,
          String(art.occurrence ?? 1),
          String(idx),
        ),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor,
        parent_headings: parentHeadings,
        sequence_index: idx,
        original_text: body,
        normalized_text: normalizeLegalText(body),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "chinese-law-corpus-json (secondary CC0 transcription)",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: null,
        snapshot_hash: record.sha256,
        text_authority: "secondary_transcription",
      };
    });

    return { work, version, rendition, fragments, snapshot };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [CN_LAW_CORPUS_SECONDARY_CAVEAT];

    if (query.workspace_scope && query.workspace_scope !== "public") {
      filtersApplied.push("workspace_scope");
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }

    if (query.jurisdictions?.length) {
      filtersApplied.push("jurisdictions");
      const matchesCn = query.jurisdictions.some((j) =>
        ["cn-mainland", "cn", "prc", "global-multi"].includes(j.toLowerCase()),
      );
      if (!matchesCn) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);

    try {
      const idx = await this.loadIndex(signal);
      warnings.push(...idx.warnings);

      const qNorm = normalizeLegalText(query.query).toLowerCase();
      const terms = qNorm
        .replace(/[《》]/g, " ")
        .split(/[\s,，。；、:：/]+/)
        .filter((t) => t.length >= 2);

      // Rank matching index entries by title/slug relevance
      const matchedEntries = idx.entries
        .map((entry) => {
          const hay = `${entry.title} ${entry.slug} ${entry.category ?? ""}`.toLowerCase();
          let score = 0;
          if (qNorm && entry.title.toLowerCase() === qNorm) score += 100;
          else if (qNorm && hay.includes(qNorm)) score += 60;
          for (const t of terms) {
            if (entry.title.toLowerCase().includes(t)) score += 20;
            else if (hay.includes(t)) score += 8;
          }
          return { entry, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      const items: AdapterSearchItem[] = [];
      for (const { entry, score: entryScore } of matchedEntries) {
        const lawRecord = await this.loadLawBySlug(entry.slug, signal);
        const entities = this.buildSecondaryEntities(
          entry.slug,
          lawRecord,
          idx.sha256,
          warnings,
        );

        const scoredFrags = entities.fragments
          .map((frag) => {
            const body = frag.normalized_text.toLowerCase();
            let fScore = 0;
            if (qNorm && body.includes(qNorm)) fScore += 20;
            for (const t of terms) {
              if (body.includes(t)) fScore += 8;
              else if (frag.anchor.toLowerCase().includes(t)) fScore += 10;
            }
            return { frag, fScore };
          })
          .filter((x) => x.fScore > 0 || entryScore >= 60)
          .sort(
            (a, b) => b.fScore - a.fScore || a.frag.sequence_index - b.frag.sequence_index,
          )
          .slice(0, Math.min(limit, 5));

        for (const { frag, fScore } of scoredFrags) {
          items.push({
            work: entities.work,
            version: entities.version,
            rendition: entities.rendition,
            fragment: frag,
            snapshot: entities.snapshot,
            score: entryScore + fScore,
            snippet: frag.original_text.slice(0, 200),
            temporal_caveat: CN_LAW_CORPUS_SECONDARY_CAVEAT,
          });
        }
        if (items.length >= limit) break;
      }

      return {
        source_id: this.sourceId,
        items: items.slice(0, limit),
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: idx.fixtureBacked,
      };
    } catch (err) {
      warnings.push(
        `CN_LAW_CORPUS search failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [CN_LAW_CORPUS_SECONDARY_CAVEAT];
    if (request.workspace_scope && request.workspace_scope !== "public") {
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

    try {
      const idx = await this.loadIndex(signal);
      warnings.push(...idx.warnings);

      const rawId = (request.publisher_identifier ?? request.work_id ?? "").trim();
      let slug: string | null = null;
      if (rawId) {
        const directMatch = idx.entries.find(
          (e) => e.slug === rawId || e.title === rawId || e.title.includes(rawId),
        );
        slug = directMatch?.slug ?? (/^[A-Za-z0-9._-]+$/.test(rawId) ? rawId : null);
      }

      if (!slug) {
        return {
          source_id: this.sourceId,
          found: false,
          work: null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings: [...warnings, `No CN_LAW_CORPUS slug matched '${rawId}'.`],
          fixture_backed: idx.fixtureBacked,
        };
      }

      const lawRecord = await this.loadLawBySlug(slug, signal);
      const entities = this.buildSecondaryEntities(slug, lawRecord, idx.sha256, warnings);
      const reqAnchorKey = request.anchor ? canonicalizeAnchorKey(request.anchor) : null;
      const fragments = request.anchor
        ? entities.fragments.filter(
            (f) =>
              f.anchor === request.anchor ||
              normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
              (reqAnchorKey !== null &&
                reqAnchorKey.length > 0 &&
                canonicalizeAnchorKey(f.anchor) === reqAnchorKey),
          )
        : entities.fragments;

      return {
        source_id: this.sourceId,
        found: true,
        work: entities.work,
        version: entities.version,
        renditions: [entities.rendition],
        fragments,
        snapshots: [entities.snapshot],
        warnings,
        fixture_backed: lawRecord.fixtureBacked,
      };
    } catch (err) {
      warnings.push(
        `CN_LAW_CORPUS fetch failed: ${err instanceof Error ? err.message : String(err)}`,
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
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const t0 = Date.now();
    try {
      const idx = await this.loadIndex(signal, this.mode !== "fixture");
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: idx.fixtureBacked ? "fixture_only" : "healthy",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `CN_LAW_CORPUS index loaded (${idx.entries.length} works, sha256=${idx.sha256.slice(0, 12)}…). ${CN_LAW_CORPUS_SECONDARY_CAVEAT}`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `CN_LAW_CORPUS health check failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
