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
  type ComplianceGateStatus,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  SourceCapabilityMatrixSchema,
  type SourceRecord,
} from "../../contracts/index.js";
import { canonicalizeAnchorKey } from "../../core/citations.js";
import { deterministicId, sha256Hex } from "../../storage/database.js";
import { NORMALIZATION_VERSION, normalizeLegalText } from "../../storage/search-adapter.js";

export type CnAdapterMode = "fixture" | "live" | "hybrid";

export interface CnMojAdapterOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
}

export interface MojTimelineEntry {
  date: string;
  lawId: number;
  detailUrl: string;
  title: string;
  isActiveTab: boolean;
  isLatestInHistory: boolean;
}

export interface MojParsedArticle {
  articleNumber: number;
  articleLabel: string;
  parentHeadings: string[];
  originalText: string;
}

export interface MojParsedDetail {
  lawId: number;
  title: string;
  officialUrl: string;
  wordDownloadUrl: string;
  pdfDownloadUrl: string;
  preamble: string | null;
  decreeNumber: string | null;
  enactedDate: string | null;
  publishedDate: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  activeTimelineDate: string | null;
  latestTimelineDate: string | null;
  isLatestInHistory: boolean;
  timeline: MojTimelineEntry[];
  articles: MojParsedArticle[];
}

export interface MojSearchHitValidation {
  valid: boolean;
  matchKind: "exact_title" | "title_contains_query" | "keyword_match" | "none";
  score: number;
}

export interface MojSearchHitEntry {
  lawId: number;
  title: string;
  detailUrl: string;
  snippet: string;
}

interface CnProvenanceEntry {
  fixture_id: string;
  source_id: string;
  file_path: string;
  source_url: string;
  canonical_web_url: string;
  retrieved_at: string;
  http_status: number;
  content_type: string;
  byte_length: number;
  sha256: string;
  rights_note: string;
}

const MOJ_BASE_URL = "https://xzfg.moj.gov.cn";
const DEFAULT_USER_AGENT = "GlobalLegalMCP/0.1 (+read-only legal research)";
const MAX_TIMEOUT_MS = 15_000;

export const MOJ_REPEALED_CATALOG_CAVEAT =
  "Wholly repealed administrative regulations are absent from xzfg.moj.gov.cn's 604-item default 现行有效 catalog (4-item delta vs CN_NPC aggregateData 608 count); absence from search results does not prove a regulation was never enacted or was not repealed.";

const MOJ_FIXTURE_BY_LAW_ID: Record<number, string> = {
  1852: "data/fixtures/cn/moj/raw_detail_lawid_1852.html",
  324: "data/fixtures/cn/moj/raw_detail_lawid_324.html",
  1146: "data/fixtures/cn/moj/raw_detail_lawid_1146.html",
};

const JIEDU_WORK_ID = deterministicId("work", "CN_MOJ_REGULATIONS", "jiedu_tiaoli", "戒毒条例");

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

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ""))
    .replace(/\u00a0/g, " ")
    .trim();
}

function normalizeHeading(raw: string): string {
  const cleaned = raw.replace(/\u00a0/g, " ").trim();
  const match = /^(第[一二三四五六七八九十百千万零〇0-9]+[编章节])[\s　]+(.*)$/.exec(cleaned);
  if (match && match[1] && match[2] !== undefined) {
    const rest = match[2].replace(/[\s　]+/g, "");
    return rest ? `${match[1]} ${rest}` : match[1];
  }
  return cleaned.replace(/[\s　]+/g, " ").trim();
}

function parseChineseNumeral(raw: string): number {
  if (/^\d+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  const units: Record<string, number> = {
    十: 10,
    百: 100,
    千: 1000,
    万: 10000,
  };

  let total = 0;
  let current = 0;
  for (const ch of raw) {
    const d = digits[ch];
    if (d !== undefined) {
      current = d;
      continue;
    }
    const u = units[ch];
    if (u !== undefined) {
      if (u === 10000) {
        total = (total + current) * u;
        current = 0;
      } else {
        total += (current === 0 ? 1 : current) * u;
        current = 0;
      }
    }
  }
  return total + current;
}

function subtractOneDayIso(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(dt.getTime())) return null;
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function toIsoDate(year: string, month: string, day: string): string {
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isDateWithinWindow(
  target: string,
  effectiveFrom: string | null,
  effectiveTo: string | null,
): boolean {
  if (!effectiveFrom) return false;
  if (target < effectiveFrom) return false;
  if (effectiveTo && target > effectiveTo) return false;
  return true;
}

function loadCnSourceRecord(sourceId: string, workspaceRoot: string): SourceRecord {
  const matrixPath = path.join(workspaceRoot, "data/registry/source_capability_matrix.json");
  const raw = JSON.parse(fs.readFileSync(matrixPath, "utf8")) as unknown;
  const matrix = SourceCapabilityMatrixSchema.parse(raw);
  const found = matrix.sources.find((s) => s.source_id === sourceId);
  if (!found) {
    throw new Error(`SourceRecord ${sourceId} not found in ${matrixPath}`);
  }
  return found;
}

function loadCnProvenanceMap(workspaceRoot: string): Map<string, CnProvenanceEntry> {
  const provPath = path.join(workspaceRoot, "data/fixtures/cn/PROVENANCE.json");
  const raw = JSON.parse(fs.readFileSync(provPath, "utf8")) as {
    fixtures: CnProvenanceEntry[];
  };
  return new Map(raw.fixtures.map((f) => [f.file_path, f]));
}

function readVerifiedFixture(
  workspaceRoot: string,
  relPath: string,
  provenanceMap: Map<string, CnProvenanceEntry>,
): { buffer: Buffer; sha256: string; provenance: CnProvenanceEntry } {
  const prov = provenanceMap.get(relPath);
  if (!prov) {
    throw new Error(`Missing PROVENANCE.json entry for fixture: ${relPath}`);
  }
  const absPath = path.join(workspaceRoot, relPath);
  const buffer = fs.readFileSync(absPath);
  const actualSha = sha256Hex(buffer);
  if (actualSha !== prov.sha256) {
    throw new Error(
      `SHA-256 verification failed for ${relPath}: expected ${prov.sha256}, got ${actualSha}`,
    );
  }
  return { buffer, sha256: actualSha, provenance: prov };
}

function extractLawIdFromString(input: string): number | null {
  const m = /(?:LawID=|law_id[_=:]?)(\d+)/i.exec(input);
  if (m && m[1]) return Number.parseInt(m[1], 10);
  if (/^\d+$/.test(input.trim())) return Number.parseInt(input.trim(), 10);
  return null;
}

/**
 * Deterministic HTML parser for xzfg.moj.gov.cn detail pages (/front/law/detail?LawID=<id>).
 * Strictly validates `is_latest_in_history` by comparing `<span class="month-title on">`
 * against the full `历史沿革` timeline, preventing historical versions from being mislabeled as current.
 */
export function parseMojDetailHtml(
  html: string,
  fallbackLawId?: number,
): MojParsedDetail {
  const titleMatch = /<div\s+class="text-title"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const title = titleMatch?.[1] ? stripInlineTags(titleMatch[1]) : "未知行政法规";

  // 1. Parse month-title tabs (strictly check `<span class="month-title on">`)
  const monthTabs: Array<{ date: string; isActive: boolean }> = [];
  for (const m of html.matchAll(
    /<span\s+class="([^"]*month-title[^"]*)"[^>]*>([\s\S]*?)<\/span>/gi,
  )) {
    const className = m[1] ?? "";
    const dateText = stripInlineTags(m[2] ?? "");
    if (isIsoDate(dateText)) {
      monthTabs.push({
        date: dateText,
        isActive: /\bon\b/.test(className),
      });
    }
  }

  // 2. Parse incident-record timeline entries with LawIDs & URLs
  const rawRecords: Array<{
    date: string;
    lawId: number;
    detailUrl: string;
    title: string;
    isActiveLink: boolean;
  }> = [];
  for (const m of html.matchAll(
    /<div\s+class="incident-record"[^>]*data-time="([^"]+)"[^>]*>[\s\S]*?<a\s+class="([^"]*)"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const date = (m[1] ?? "").trim();
    const linkClass = m[2] ?? "";
    const rawHref = decodeHtmlEntities((m[3] ?? "").trim());
    const recTitle = stripInlineTags(m[4] ?? title);
    const id = extractLawIdFromString(rawHref);
    if (id !== null) {
      const detailUrl = rawHref.startsWith("http")
        ? rawHref
        : `${MOJ_BASE_URL}${rawHref.startsWith("/") ? "" : "/"}${rawHref}`;
      rawRecords.push({
        date,
        lawId: id,
        detailUrl,
        title: recTitle || title,
        isActiveLink: /\bon\b/.test(linkClass),
      });
    }
  }

  // 3. Determine current LawID
  const downloadIdMatch = /href="[^"]*\/law\/download\?LawID=(\d+)/i.exec(html);
  const activeRecord = rawRecords.find((r) => r.isActiveLink);
  const lawId =
    (downloadIdMatch?.[1] ? Number.parseInt(downloadIdMatch[1], 10) : null) ??
    activeRecord?.lawId ??
    fallbackLawId ??
    0;

  // 4. Determine active timeline date strictly from `<span class="month-title on">`
  const activeMonthTab = monthTabs.find((t) => t.isActive) ?? null;
  const activeTimelineDate = activeMonthTab?.date ?? activeRecord?.date ?? null;

  // Sort all timeline dates ascending to determine latest version date
  const allDates = [
    ...new Set([
      ...monthTabs.map((t) => t.date),
      ...rawRecords.map((r) => r.date).filter(isIsoDate),
    ]),
  ].sort();
  const latestTimelineDate =
    allDates.length > 0 ? (allDates[allDates.length - 1] ?? null) : null;

  // Strict history-timeline currency rule:
  // If a timeline exists, is_latest_in_history is TRUE iff the active `<span class="month-title on">`
  // equals the latest date in the full timeline.
  const isLatestInHistory =
    allDates.length > 0
      ? activeTimelineDate !== null &&
        latestTimelineDate !== null &&
        activeTimelineDate === latestTimelineDate
      : true;

  // Build ordered timeline entries
  const timeline: MojTimelineEntry[] = rawRecords
    .map((r) => {
      const tabActive =
        activeMonthTab !== null ? r.date === activeMonthTab.date : r.isActiveLink;
      return {
        date: r.date,
        lawId: r.lawId,
        detailUrl: r.detailUrl,
        title: r.title,
        isActiveTab: tabActive && r.lawId === lawId,
        isLatestInHistory:
          latestTimelineDate !== null && r.date === latestTimelineDate,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  // Compute effective_to from the next chronological timeline entry if superseded
  let effectiveTo: string | null = null;
  if (activeTimelineDate && allDates.length > 0) {
    const idx = allDates.indexOf(activeTimelineDate);
    if (idx >= 0 && idx < allDates.length - 1) {
      const nextDate = allDates[idx + 1];
      if (nextDate) {
        effectiveTo = subtractOneDayIso(nextDate);
      }
    }
  }

  // 5. Extract regulation prose from `<div class="law-chapter">` up to `</main>`
  const chapterStart = html.indexOf('<div class="law-chapter">');
  const mainEnd = chapterStart >= 0 ? html.indexOf("</main>", chapterStart) : -1;
  const chapterHtml =
    chapterStart >= 0
      ? html.slice(chapterStart, mainEnd >= 0 ? mainEnd : undefined)
      : html;

  const blocks: Array<{ tag: string; text: string }> = [];
  for (const m of chapterHtml.matchAll(/<(h[1-6]|p)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const tag = (m[1] ?? "p").toLowerCase();
    const text = stripInlineTags(m[2] ?? "");
    if (text.length > 0) {
      blocks.push({ tag, text });
    }
  }

  let preamble: string | null = null;
  let currentChapter: string | null = null;
  let currentSection: string | null = null;
  const articles: MojParsedArticle[] = [];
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
      originalText: activeArticle.paragraphs.join("\n"),
    });
    activeArticle = null;
  };

  for (const block of blocks) {
    const t = block.text;
    if (t === title && !preamble && articles.length === 0) {
      continue;
    }

    if (
      !preamble &&
      articles.length === 0 &&
      /^[(（].*(公布|修订|通过|施行).*[)）]$/.test(t)
    ) {
      preamble = t;
      continue;
    }

    if (/^附[\s　]*则$/.test(t)) {
      flushArticle();
      currentChapter = "附则";
      currentSection = null;
      continue;
    }

    if (/^第[一二三四五六七八九十百千万零〇0-9]+章(?:[\s　]|$)/.test(t)) {
      flushArticle();
      currentChapter = normalizeHeading(t);
      currentSection = null;
      continue;
    }

    if (/^第[一二三四五六七八九十百千万零〇0-9]+节(?:[\s　]|$)/.test(t)) {
      flushArticle();
      currentSection = normalizeHeading(t);
      continue;
    }

    const artMatch = /^(第([一二三四五六七八九十百千万零〇0-9]+)条)(?:[\s　]|$)/.exec(t);
    if (artMatch && artMatch[1] && artMatch[2]) {
      flushArticle();
      const parentHeadings: string[] = [];
      if (currentChapter) parentHeadings.push(currentChapter);
      if (currentSection) parentHeadings.push(currentSection);
      activeArticle = {
        articleNumber: parseChineseNumeral(artMatch[2]),
        articleLabel: artMatch[1],
        parentHeadings,
        paragraphs: [t],
      };
      continue;
    }

    if (activeArticle) {
      activeArticle.paragraphs.push(t);
    }
  }
  flushArticle();

  // Extract decree number & enacted / promulgated / effective dates from preamble + active timeline date
  let decreeNumber: string | null = null;
  let enactedDate: string | null = activeTimelineDate;
  let promulgatedFromPreamble: string | null = null;
  if (preamble) {
    const decreeMatch = /(?:中华人民共和国)?(国务院令第\s*\d+\s*号)/.exec(preamble);
    if (decreeMatch && decreeMatch[1]) {
      decreeNumber = decreeMatch[1].replace(/\s+/g, "");
    }
    const passMatch = /(\d{4})年(\d{1,2})月(\d{1,2})日[^，。；)]*通过/.exec(preamble);
    if (passMatch && passMatch[1] && passMatch[2] && passMatch[3]) {
      enactedDate = toIsoDate(passMatch[1], passMatch[2], passMatch[3]);
    }
    const pubMatch =
      /(\d{4})年(\d{1,2})月(\d{1,2})日(?:(?!\d{4}年|通过)[^，。；)）\n]){0,35}公布/.exec(
        preamble,
      );
    if (pubMatch && pubMatch[1] && pubMatch[2] && pubMatch[3]) {
      promulgatedFromPreamble = toIsoDate(pubMatch[1], pubMatch[2], pubMatch[3]);
    }
  }

  const publishedDate =
    activeTimelineDate ?? promulgatedFromPreamble ?? enactedDate;
  let effectiveFrom = activeTimelineDate ?? publishedDate;
  if (timeline.length <= 1) {
    const effFromPreamble = preamble
      ? /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(preamble)
      : null;
    if (
      effFromPreamble &&
      effFromPreamble[1] &&
      effFromPreamble[2] &&
      effFromPreamble[3]
    ) {
      effectiveFrom = toIsoDate(
        effFromPreamble[1],
        effFromPreamble[2],
        effFromPreamble[3],
      );
    } else if (articles.length > 0) {
      // Check final commencement article (e.g. Art. 50 "本条例自2025年9月15日起施行。")
      const tailArticles = articles.slice(-2);
      for (const tail of tailArticles) {
        const effFromArt = /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(
          tail.originalText,
        );
        if (effFromArt && effFromArt[1] && effFromArt[2] && effFromArt[3]) {
          effectiveFrom = toIsoDate(effFromArt[1], effFromArt[2], effFromArt[3]);
          break;
        }
      }
    }
  }

  const officialUrl = `${MOJ_BASE_URL}/front/law/detail?LawID=${lawId}`;
  return {
    lawId,
    title,
    officialUrl,
    wordDownloadUrl: `${MOJ_BASE_URL}/law/download?LawID=${lawId}`,
    pdfDownloadUrl: `${MOJ_BASE_URL}/law/download?LawID=${lawId}&type=pdf`,
    preamble,
    decreeNumber,
    enactedDate,
    publishedDate,
    effectiveFrom,
    effectiveTo,
    activeTimelineDate,
    latestTimelineDate,
    isLatestInHistory,
    timeline,
    articles,
  };
}

const GENERIC_MOJ_STOP_TERMS = new Set([
  "条例",
  "办法",
  "规定",
  "细则",
  "决定",
  "中华人民共和国",
  "国务院",
  "行政法规",
  "法律",
  "依据",
  "关于",
]);

function normalizeTitleForComparison(text: string): string {
  return normalizeLegalText(text)
    .replace(/[《》〈〉「」『』""''()（）【】[\]、，。；：:?!！？\s]/g, "")
    .toLowerCase();
}

/**
 * Extracts bounded core search queries and optional direct LawID from a user query
 * for polite querying against `SearchTitleFront` / `SearchFront`.
 */
export function extractMojSearchCandidates(rawQuery: string): {
  directLawId: number | null;
  searchQueries: string[];
  keywords: string[];
  titleOnlyQuery: boolean;
} {
  const trimmed = normalizeLegalText(rawQuery);
  const directLawId = extractLawIdFromString(trimmed);

  const candidates: string[] = [];
  const keywords: string[] = [];
  let titleOnlyQuery = false;

  // 1. Extract bracketed titles 《...》
  for (const m of trimmed.matchAll(/《([^》]{2,40})》/g)) {
    const t = m[1]?.trim();
    if (t) {
      candidates.push(t);
      keywords.push(t);
    }
  }

  // 2. Extract statutory regulation titles ending in 条例/办法/规定/细则
  for (const m of trimmed.matchAll(/([\u4E00-\u9FFF]{2,20}(?:条例|办法|规定|细则))/g)) {
    const t = m[1]?.trim();
    if (t) {
      candidates.push(t);
      keywords.push(t);
      const stem = t.replace(/(?:条例|办法|规定|细则)$/, "");
      if (stem.length >= 2 && !GENERIC_MOJ_STOP_TERMS.has(stem)) {
        keywords.push(stem);
      }
    }
  }

  // 3. Clean full query (removing book brackets & LawID markers)
  const stripped = trimmed
    .replace(/[《》]/g, " ")
    .replace(/LawID=\d+/gi, " ")
    .replace(/第[零〇一二两兩三四五六七八九十百千万\d]+条/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (stripped.length >= 2) {
    candidates.unshift(stripped);
  }

  // Check whether the original query was solely a regulation title (e.g. "《住房租赁条例》" or "住房租赁条例")
  const normRawNoBrackets = normalizeTitleForComparison(trimmed);
  if (
    candidates.some((c) => normalizeTitleForComparison(c) === normRawNoBrackets) &&
    /(?:条例|办法|规定|细则)$/.test(normRawNoBrackets)
  ) {
    titleOnlyQuery = true;
  }

  // 4. Split multi-term keywords on whitespace and punctuation
  for (const part of stripped.split(/[\s,，。；、:：/]+/)) {
    const p = part.trim();
    if (p.length >= 2 && !GENERIC_MOJ_STOP_TERMS.has(p)) {
      keywords.push(p);
    }
  }

  const dedupedQueries: string[] = [];
  const seenQ = new Set<string>();
  for (const c of candidates) {
    const key = normalizeTitleForComparison(c);
    if (key.length >= 2 && !seenQ.has(key)) {
      seenQ.add(key);
      dedupedQueries.push(c);
    }
  }
  for (const kw of keywords) {
    const key = normalizeTitleForComparison(kw);
    if (key.length >= 2 && !seenQ.has(key)) {
      seenQ.add(key);
      dedupedQueries.push(kw);
    }
  }

  const dedupedKeywords = [...new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2))];

  return {
    directLawId,
    searchQueries: dedupedQueries.slice(0, 3),
    keywords: dedupedKeywords,
    titleOnlyQuery,
  };
}

/**
 * Validates that a parsed search link actually matches the requested query title/keywords
 * BEFORE fetching its detail page — rejecting unrelated links returned in HTTP 200 search pages.
 */
export function validateMojSearchHit(
  hit: MojSearchHitEntry,
  rawQuery: string,
  searchChannel: "title" | "fulltext",
): MojSearchHitValidation {
  const normTitle = normalizeTitleForComparison(hit.title);
  if (normTitle.length < 2) {
    return { valid: false, matchKind: "none", score: 0 };
  }

  const { searchQueries, keywords } = extractMojSearchCandidates(rawQuery);
  const normFullQuery = normalizeTitleForComparison(
    rawQuery.replace(/第[零〇一二两兩三四五六七八九十百千万\d]+条/g, ""),
  );

  // 1. Exact title match against full query or any extracted candidate title
  if (normFullQuery.length >= 2 && normTitle === normFullQuery) {
    return { valid: true, matchKind: "exact_title", score: 100 };
  }
  for (const q of searchQueries) {
    const nq = normalizeTitleForComparison(q);
    if (nq.length >= 2 && normTitle === nq) {
      return { valid: true, matchKind: "exact_title", score: 98 };
    }
  }

  // 2. Query contains the entire regulation title (e.g. query "住房租赁条例 租金" -> title "住房租赁条例")
  if (normFullQuery.length >= normTitle.length && normFullQuery.includes(normTitle)) {
    return { valid: true, matchKind: "exact_title", score: 95 };
  }

  // 3. Regulation title contains the full cleaned query (e.g. query "戒毒" -> title "戒毒条例")
  if (normFullQuery.length >= 2 && normTitle.includes(normFullQuery)) {
    return { valid: true, matchKind: "title_contains_query", score: 85 };
  }

  // 4. Keyword match on distinctive non-generic terms
  const distinctive = keywords
    .map((k) => normalizeTitleForComparison(k))
    .filter((k) => k.length >= 2 && !GENERIC_MOJ_STOP_TERMS.has(k));

  const titleMatches = distinctive.filter((k) => normTitle.includes(k));
  if (titleMatches.length > 0) {
    const ratio = titleMatches.length / Math.max(1, distinctive.length);
    return {
      valid: true,
      matchKind: "keyword_match",
      score: Math.round(55 + ratio * 25),
    };
  }

  // For SearchFront (full-text search), allow match in cleaned snippet body (stripping URL params!)
  if (searchChannel === "fulltext" && distinctive.length > 0) {
    const cleanSnippet = normalizeTitleForComparison(
      hit.snippet.replace(/https?:\/\/\S+/gi, "").replace(/Query=[^&\s]+/gi, ""),
    );
    const snippetMatches = distinctive.filter((k) => cleanSnippet.includes(k));
    if (snippetMatches.length > 0) {
      return {
        valid: true,
        matchKind: "keyword_match",
        score: Math.round(35 + (snippetMatches.length / distinctive.length) * 20),
      };
    }
  }

  return { valid: false, matchKind: "none", score: 0 };
}

/**
 * Deterministic HTML parser for xzfg.moj.gov.cn search results (/SearchTitleFront, /SearchFront, /search2.html).
 */
export function parseMojSearchHtml(html: string): MojSearchHitEntry[] {
  const seen = new Set<number>();
  const hits: MojSearchHitEntry[] = [];
  for (const m of html.matchAll(
    /<a\b[^>]*href="([^"]*\/front\/law\/detail\?LawID=(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const rawHref = decodeHtmlEntities((m[1] ?? "").trim());
    const idStr = m[2];
    if (!idStr) continue;
    const lawId = Number.parseInt(idStr, 10);
    if (seen.has(lawId)) continue;
    const title = stripInlineTags(m[3] ?? "");
    if (!title || title === "下载Word" || title === "下载PDF") continue;
    seen.add(lawId);

    const detailUrl = rawHref.startsWith("http")
      ? rawHref
      : `${MOJ_BASE_URL}${rawHref.startsWith("/") ? "" : "/"}${rawHref}`;
    const idx = m.index ?? 0;
    const contextRaw = html.slice(Math.max(0, idx - 120), Math.min(html.length, idx + 400));
    const snippet = stripInlineTags(contextRaw).replace(/\s+/g, " ").slice(0, 220);

    hits.push({
      lawId,
      title,
      detailUrl,
      snippet,
    });
  }
  return hits;
}

export class CnMojRegulationsAdapter implements SourceAdapter {
  public readonly sourceId = "CN_MOJ_REGULATIONS";
  private readonly mode: CnAdapterMode;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly sourceRecord: SourceRecord;
  private readonly provenanceMap: Map<string, CnProvenanceEntry>;
  private lastRequestAt = 0;

  constructor(options: CnMojAdapterOptions = {}) {
    this.mode = options.mode ?? "fixture";
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 12_000, 500), MAX_TIMEOUT_MS);
    this.minRequestIntervalMs = Math.max(options.minRequestIntervalMs ?? 300, 0);
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.sourceRecord = loadCnSourceRecord(this.sourceId, this.workspaceRoot);
    this.provenanceMap = loadCnProvenanceMap(this.workspaceRoot);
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
        "Public State Council administrative regulations portal (xzfg.moj.gov.cn); robots.txt returns HTTP 404; polite rate limiting, bounded <=15s timeouts, and source attribution enforced.",
    };
  }

  private async politeFetchBytes(
    url: string,
    signal?: AbortSignal,
  ): Promise<{
    buffer: Buffer;
    sha256: string;
    httpStatus: number;
    contentType: string;
    finalUrl: string;
    retrievedAt: string;
  }> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Aborted");
    }

    const now = Date.now();
    const waitMs = this.minRequestIntervalMs - (now - this.lastRequestAt);
    if (waitMs > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new Error("Aborted"));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, waitMs);
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(signal?.reason ?? new Error("Aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    this.lastRequestAt = Date.now();

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;

    const fetcher = this.fetchImpl ?? globalThis.fetch;
    const response = await fetcher(url, {
      method: "GET",
      headers: {
        "User-Agent": this.userAgent,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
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
      contentType: response.headers.get("content-type") ?? "text/html;charset=UTF-8",
      finalUrl: response.url || url,
      retrievedAt: new Date().toISOString(),
    };
  }

  private buildEntitiesFromDetail(
    parsed: MojParsedDetail,
    snapshot: AcquisitionSnapshot,
    fixtureBacked: boolean,
  ): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const isJiedu = parsed.title === "戒毒条例";
    const workId = isJiedu
      ? JIEDU_WORK_ID
      : deterministicId("work", this.sourceId, parsed.title);

    const publisherIds: Record<string, string> = {};
    if (parsed.timeline.length > 0) {
      for (const entry of parsed.timeline) {
        publisherIds[`law_id_${entry.date.slice(0, 4)}`] = String(entry.lawId);
      }
    } else {
      publisherIds.law_id = String(parsed.lawId);
    }
    if (parsed.decreeNumber) {
      publisherIds.decree_number = parsed.decreeNumber;
    }

    const latestUrl =
      parsed.timeline.find((t) => t.isLatestInHistory)?.detailUrl ?? parsed.officialUrl;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国国务院",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence:
        parsed.preamble ??
        `State Council administrative regulation from xzfg.moj.gov.cn (LawID=${parsed.lawId}).`,
      publisher_identifiers: publisherIds,
      canonical_title: parsed.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: latestUrl,
    };

    const versionId = deterministicId("ver", workId, `LawID=${parsed.lawId}`);
    const earliestDate = parsed.timeline[0]?.date ?? parsed.effectiveFrom;

    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `${parsed.activeTimelineDate ?? parsed.publishedDate ?? "unknown"} (LawID=${parsed.lawId})`,
      publisher_version_id: String(parsed.lawId),
      enacted_date: parsed.enactedDate,
      published_date: parsed.publishedDate,
      effective_from: parsed.effectiveFrom,
      effective_to: parsed.effectiveTo,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: parsed.effectiveFrom ? "day" : "unknown",
      temporal_uncertainty:
        parsed.timeline.length === 0
          ? "No 历史沿革 timeline bar present on detail page; assumed single active catalog version."
          : null,
      status: parsed.isLatestInHistory ? "in_force" : "amended",
      status_source: parsed.isLatestInHistory
        ? "CN_MOJ_REGULATIONS latest 历史沿革 active tab (<span class=\"month-title on\">)"
        : `CN_MOJ_REGULATIONS historical 历史沿革 tab (${parsed.activeTimelineDate}) superseded by later version (${parsed.latestTimelineDate})`,
      history_mode: parsed.timeline.length > 0 ? "in_force_timeline" : "partial_revisions",
      is_latest_in_history: parsed.isLatestInHistory,
      supported_history_range: {
        from: earliestDate,
        to: null,
        complete: parsed.timeline.length > 0,
        note:
          parsed.timeline.length > 0
            ? `${parsed.timeline.length} version(s) verified in 历史沿革 timeline (${parsed.timeline.map((t) => `${t.date}:LawID=${t.lawId}`).join(", ")}).`
            : "Single catalog version observed; wholly repealed regulations are absent from catalog.",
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
      ? `parseMojDetailHtml(fixture:LawID=${parsed.lawId})`
      : `parseMojDetailHtml(live:LawID=${parsed.lawId})`;

    const fragments: Fragment[] = parsed.articles.map((art) => ({
      fragment_id: deterministicId("frag", renditionId, art.articleLabel),
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: art.articleLabel,
      parent_headings: art.parentHeadings,
      sequence_index: art.articleNumber,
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

  private loadFixtureBundle(lawId: number): {
    parsed: MojParsedDetail;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  } {
    const relPath = MOJ_FIXTURE_BY_LAW_ID[lawId];
    if (!relPath) {
      throw new Error(`No verified CN_MOJ_REGULATIONS fixture available for LawID=${lawId}`);
    }
    const { buffer, sha256, provenance } = readVerifiedFixture(
      this.workspaceRoot,
      relPath,
      this.provenanceMap,
    );
    const html = buffer.toString("utf8");
    const parsed = parseMojDetailHtml(html, lawId);
    const snapshot: AcquisitionSnapshot = {
      snapshot_id: deterministicId("snap", this.sourceId, relPath, sha256),
      source_id: this.sourceId,
      source_url: provenance.source_url,
      final_url: provenance.canonical_web_url,
      retrieved_at: provenance.retrieved_at,
      http_status: provenance.http_status,
      content_type: provenance.content_type,
      byte_length: provenance.byte_length,
      sha256,
      storage_ref: relPath,
      fixture_backed: true,
      rights_note: provenance.rights_note,
      license_url: `${MOJ_BASE_URL}/`,
    };
    const entities = this.buildEntitiesFromDetail(parsed, snapshot, true);
    return { parsed, snapshot, ...entities };
  }

  private async fetchLiveBundle(
    lawId: number,
    signal?: AbortSignal,
  ): Promise<{
    parsed: MojParsedDetail;
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
  }> {
    const url = `${MOJ_BASE_URL}/front/law/detail?LawID=${lawId}`;
    const res = await this.politeFetchBytes(url, signal);
    if (res.httpStatus !== 200) {
      throw new Error(`xzfg.moj.gov.cn detail request returned HTTP ${res.httpStatus} for LawID=${lawId}`);
    }
    const html = res.buffer.toString("utf8");
    const parsed = parseMojDetailHtml(html, lawId);
    const snapshot: AcquisitionSnapshot = {
      snapshot_id: deterministicId("snap", this.sourceId, url, res.sha256),
      source_id: this.sourceId,
      source_url: url,
      final_url: res.finalUrl,
      retrieved_at: res.retrievedAt,
      http_status: res.httpStatus,
      content_type: res.contentType,
      byte_length: res.buffer.byteLength,
      sha256: res.sha256,
      storage_ref: `live:${url}`,
      fixture_backed: false,
      rights_note:
        "Administrative regulation text excluded from copyright under PRC Copyright Law Art. 5(1); source attribution to Ministry of Justice required.",
      license_url: `${MOJ_BASE_URL}/`,
    };
    const entities = this.buildEntitiesFromDetail(parsed, snapshot, false);
    return { parsed, snapshot, ...entities };
  }

  private resolveFixtureBundlesChronological(): Array<
    ReturnType<CnMojRegulationsAdapter["loadFixtureBundle"]>
  > {
    return [1146, 324, 1852].map((id) => this.loadFixtureBundle(id));
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [MOJ_REPEALED_CATALOG_CAVEAT];

    if (query.workspace_scope && query.workspace_scope !== "public") {
      filtersApplied.push("workspace_scope");
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [
          ...warnings,
          `CN_MOJ_REGULATIONS only serves public official regulations; workspace_scope=${query.workspace_scope} has no matches.`,
        ],
        fixture_backed: this.mode === "fixture",
      };
    }

    if (query.jurisdictions && query.jurisdictions.length > 0) {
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

    if (query.document_kinds && query.document_kinds.length > 0) {
      filtersApplied.push("document_kinds");
      if (!query.document_kinds.includes("regulation")) {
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

    if (query.languages && query.languages.length > 0) {
      filtersApplied.push("languages");
      const matchesZh = query.languages.some((l) =>
        l.toLowerCase().startsWith("zh"),
      );
      if (!matchesZh) {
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
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const liveResult = await this.searchLive(
          query,
          limit,
          filtersApplied,
          filtersUnsupported,
          warnings,
          signal,
        );
        return liveResult;
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `Live search against xzfg.moj.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live search against xzfg.moj.gov.cn unavailable (${err instanceof Error ? err.message : String(err)}); falling back to SHA-256-verified fixture snapshots.`,
        );
      }
    }

    return this.searchFixtures(
      query,
      limit,
      filtersApplied,
      filtersUnsupported,
      warnings,
    );
  }

  private searchFixtures(
    query: AdapterSearchQuery,
    limit: number,
    filtersApplied: string[],
    filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }>,
    warnings: string[],
  ): AdapterSearchResult {
    const bundles = this.resolveFixtureBundlesChronological();
    let targetBundle = bundles.find((b) => b.version.is_latest_in_history) ?? bundles[bundles.length - 1]!;

    if (query.as_of) {
      if (!isIsoDate(query.as_of)) {
        filtersUnsupported.push({
          filter: "as_of",
          value: query.as_of,
          reason: "as_of must be an ISO YYYY-MM-DD date",
        });
      } else {
        const matched = bundles.find((b) =>
          isDateWithinWindow(
            query.as_of!,
            b.version.effective_from,
            b.version.effective_to,
          ),
        );
        if (!matched) {
          warnings.push(
            `No CN_MOJ_REGULATIONS version of 《戒毒条例》 covers as_of=${query.as_of} (supported range starts ${bundles[0]?.version.effective_from ?? "2011-06-26"}).`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings,
            fixture_backed: true,
          };
        }
        targetBundle = matched;
      }
    }

    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const terms = qNorm.split(/\s+/).filter(Boolean);
    const items: AdapterSearchItem[] = [];

    for (const frag of targetBundle.fragments) {
      const hay = `${targetBundle.work.canonical_title} ${frag.anchor} ${frag.parent_headings.join(" ")} ${frag.normalized_text}`.toLowerCase();
      let score = 0;
      if (qNorm && hay.includes(qNorm)) {
        score += 10;
      }
      for (const term of terms) {
        if (hay.includes(term)) {
          score += 3;
        }
      }
      if (score > 0 || qNorm.length === 0) {
        items.push({
          work: targetBundle.work,
          version: targetBundle.version,
          rendition: targetBundle.rendition,
          fragment: frag,
          snapshot: targetBundle.snapshot,
          score: score || 1,
          snippet: frag.original_text.slice(0, 180),
          temporal_caveat: targetBundle.version.is_latest_in_history
            ? null
            : `Historical version (LawID=${targetBundle.parsed.lawId}, ${targetBundle.version.effective_from}..${targetBundle.version.effective_to}) superseded by LawID=1852 (2026-10-29).`,
        });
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
      fixture_backed: true,
    };
  }

  private async searchLive(
    query: AdapterSearchQuery,
    limit: number,
    filtersApplied: string[],
    filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }>,
    warnings: string[],
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const { directLawId, searchQueries, keywords, titleOnlyQuery } =
      extractMojSearchCandidates(query.query);
    const requestedAnchorMatch =
      /(第\s*[零〇一二两兩三四五六七八九十百千万\d]+\s*条)/.exec(query.query);
    const requestedAnchorKey = requestedAnchorMatch?.[1]
      ? canonicalizeAnchorKey(requestedAnchorMatch[1])
      : null;

    const validatedHits: Array<{
      hit: MojSearchHitEntry;
      validation: MojSearchHitValidation;
    }> = [];
    const seenLawIds = new Set<number>();
    let rejectedUnrelatedCount = 0;

    if (directLawId !== null) {
      validatedHits.push({
        hit: {
          lawId: directLawId,
          title: `LawID=${directLawId}`,
          detailUrl: `${MOJ_BASE_URL}/front/law/detail?LawID=${directLawId}`,
          snippet: "",
        },
        validation: { valid: true, matchKind: "exact_title", score: 100 },
      });
      seenLawIds.add(directLawId);
    } else {
      const queriesToTry =
        searchQueries.length > 0 ? searchQueries : [query.query.trim()];

      // Pass 1: SearchTitleFront across extracted core title queries
      for (const candidateQuery of queriesToTry) {
        const encoded = encodeURIComponent(candidateQuery);
        const titleUrl = `${MOJ_BASE_URL}/SearchTitleFront?SiteID=122&Query=${encoded}&Type=1`;
        const titleRes = await this.politeFetchBytes(titleUrl, signal);
        if (titleRes.httpStatus !== 200) {
          throw new Error(`SearchTitleFront returned HTTP ${titleRes.httpStatus}`);
        }
        const rawHits = parseMojSearchHtml(titleRes.buffer.toString("utf8"));
        for (const hit of rawHits) {
          if (seenLawIds.has(hit.lawId)) continue;
          const validation = validateMojSearchHit(hit, query.query, "title");
          if (validation.valid) {
            seenLawIds.add(hit.lawId);
            validatedHits.push({ hit, validation });
          } else {
            rejectedUnrelatedCount++;
          }
        }
        if (validatedHits.length > 0) break;
      }

      // Pass 2: Fall back to SearchFront when SearchTitleFront produced zero validated hits
      // (including when HTTP 200 returned only unrelated navigation/catalog links!)
      if (validatedHits.length === 0) {
        for (const candidateQuery of queriesToTry.slice(0, 2)) {
          const encoded = encodeURIComponent(candidateQuery);
          const fullUrl = `${MOJ_BASE_URL}/SearchFront?SiteID=122&Query=${encoded}&Type=2`;
          const fullRes = await this.politeFetchBytes(fullUrl, signal);
          if (fullRes.httpStatus !== 200) continue;
          const rawHits = parseMojSearchHtml(fullRes.buffer.toString("utf8"));
          for (const hit of rawHits) {
            if (seenLawIds.has(hit.lawId)) continue;
            const validation = validateMojSearchHit(hit, query.query, "fulltext");
            if (validation.valid) {
              seenLawIds.add(hit.lawId);
              validatedHits.push({ hit, validation });
            } else {
              rejectedUnrelatedCount++;
            }
          }
          if (validatedHits.length > 0) break;
        }
      }
    }

    if (rejectedUnrelatedCount > 0) {
      warnings.push(
        `Rejected ${rejectedUnrelatedCount} unrelated link(s) from xzfg.moj.gov.cn HTTP 200 search response that failed exact-title/keyword validation for query "${query.query}".`,
      );
    }

    if (validatedHits.length === 0) {
      warnings.push(
        `No validated regulation links matched query "${query.query}" on xzfg.moj.gov.cn; zero detail pages fetched.`,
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

    validatedHits.sort((a, b) => b.validation.score - a.validation.score);

    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const matchTerms = [
      ...new Set(
        [
          ...keywords,
          ...qNorm
            .replace(/[《》]/g, " ")
            .split(/[\s,，。；、:：/]+/)
            .filter((t) => t.length >= 2),
        ]
          .map((t) => normalizeLegalText(t).toLowerCase())
          .filter((t) => t.length >= 2 && !GENERIC_MOJ_STOP_TERMS.has(t)),
      ),
    ];

    const items: AdapterSearchItem[] = [];
    const maxDetailFetches = Math.min(validatedHits.length, 3);

    for (let i = 0; i < maxDetailFetches; i++) {
      const entry = validatedHits[i];
      if (!entry) continue;
      let bundle = await this.fetchLiveBundle(entry.hit.lawId, signal);

      // Re-verify detail page title against query unless fetched via explicit LawID
      if (directLawId === null) {
        const detailTitleCheck = validateMojSearchHit(
          {
            lawId: bundle.parsed.lawId,
            title: bundle.work.canonical_title,
            detailUrl: bundle.parsed.officialUrl,
            snippet: entry.hit.snippet,
          },
          query.query,
          "fulltext",
        );
        if (!detailTitleCheck.valid && matchTerms.length === 0) {
          warnings.push(
            `Skipped LawID=${bundle.parsed.lawId} (《${bundle.work.canonical_title}》): detail page title did not match query "${query.query}".`,
          );
          continue;
        }
      }

      if (query.as_of && isIsoDate(query.as_of)) {
        const timeline = bundle.parsed.timeline;
        if (timeline.length > 0) {
          const matchedEntry = this.findTimelineEntryForDate(timeline, query.as_of);
          if (!matchedEntry) {
            warnings.push(
              `Regulation 《${bundle.work.canonical_title}》 has no 历史沿革 version covering as_of=${query.as_of}.`,
            );
            continue;
          }
          if (matchedEntry.lawId !== bundle.parsed.lawId) {
            bundle = await this.fetchLiveBundle(matchedEntry.lawId, signal);
          }
        } else if (
          bundle.version.effective_from &&
          query.as_of < bundle.version.effective_from
        ) {
          warnings.push(
            `Regulation 《${bundle.work.canonical_title}》 (LawID=${bundle.parsed.lawId}) takes effect on ${bundle.version.effective_from} and was not_yet_in_force as of ${query.as_of}.`,
          );
          continue;
        }
      }

      // Score individual provisions honestly — NEVER silently emit the first fragment when zero articles match!
      const scoredFragments: Array<{ frag: Fragment; fragScore: number }> = [];
      for (const frag of bundle.fragments) {
        const bodyNorm = frag.normalized_text.toLowerCase();
        const headingNorm = frag.parent_headings.join(" ").toLowerCase();
        const anchorNorm = frag.anchor.toLowerCase();

        let fragScore = 0;
        if (
          requestedAnchorKey !== null &&
          canonicalizeAnchorKey(frag.anchor) === requestedAnchorKey
        ) {
          fragScore += 40;
        }
        if (qNorm.length >= 2 && (bodyNorm.includes(qNorm) || anchorNorm.includes(qNorm))) {
          fragScore += 20;
        }
        for (const term of matchTerms) {
          if (bodyNorm.includes(term)) fragScore += 8;
          else if (headingNorm.includes(term) || anchorNorm.includes(term)) fragScore += 5;
        }
        if (fragScore > 0) {
          scoredFragments.push({ frag, fragScore });
        }
      }

      if (directLawId !== null && scoredFragments.length === 0) {
        // Direct LawID query with no narrowing article keywords returns ordered articles up to limit
        for (const frag of bundle.fragments.slice(0, limit)) {
          scoredFragments.push({ frag, fragScore: 10 });
        }
      } else if (scoredFragments.length === 0 && titleOnlyQuery) {
        // Pure exact-title query where articles use "本条例" instead of repeating the full title:
        // match the subject stem inside provisions, otherwise emit explicit warning instead of guessing.
        const stem = normalizeTitleForComparison(bundle.work.canonical_title).replace(
          /(?:条例|办法|规定|细则)$/,
          "",
        );
        if (stem.length >= 2) {
          for (const frag of bundle.fragments) {
            if (frag.normalized_text.toLowerCase().includes(stem)) {
              scoredFragments.push({ frag, fragScore: 6 });
            }
          }
        }
      }

      if (scoredFragments.length === 0) {
        warnings.push(
          `Fetched detail page LawID=${bundle.parsed.lawId} (《${bundle.work.canonical_title}》) contained zero provisions matching query "${query.query}"; suppressed silent fallback to first article.`,
        );
        continue;
      }

      scoredFragments.sort(
        (a, b) => b.fragScore - a.fragScore || a.frag.sequence_index - b.frag.sequence_index,
      );

      for (const { frag, fragScore } of scoredFragments.slice(0, Math.min(limit, 5))) {
        items.push({
          work: bundle.work,
          version: bundle.version,
          rendition: bundle.rendition,
          fragment: frag,
          snapshot: bundle.snapshot,
          score: entry.validation.score / 10 + fragScore,
          snippet: frag.original_text.slice(0, 180),
          temporal_caveat: bundle.version.is_latest_in_history
            ? null
            : `Historical version (LawID=${bundle.parsed.lawId}) superseded by newer 历史沿革 revision (${bundle.parsed.latestTimelineDate}).`,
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
      fixture_backed: false,
    };
  }

  private findTimelineEntryForDate(
    timeline: MojTimelineEntry[],
    targetDate: string,
  ): MojTimelineEntry | null {
    const sorted = [...timeline].sort((a, b) => a.date.localeCompare(b.date));
    let matched: MojTimelineEntry | null = null;
    for (const entry of sorted) {
      if (entry.date <= targetDate) {
        matched = entry;
      } else {
        break;
      }
    }
    return matched;
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [MOJ_REPEALED_CATALOG_CAVEAT];

    if (request.workspace_scope && request.workspace_scope !== "public") {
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
          `CN_MOJ_REGULATIONS only contains public regulations; workspace_scope=${request.workspace_scope} not found.`,
        ],
        fixture_backed: this.mode === "fixture",
      };
    }

    const explicitLawId = request.publisher_identifier
      ? extractLawIdFromString(request.publisher_identifier)
      : null;

    if (this.mode === "live" || this.mode === "hybrid") {
      const targetLawId =
        explicitLawId ??
        (request.work_id === JIEDU_WORK_ID ? 1852 : null);
      if (targetLawId !== null) {
        try {
          let bundle = await this.fetchLiveBundle(targetLawId, signal);
          if (request.as_of && isIsoDate(request.as_of) && bundle.parsed.timeline.length > 0) {
            const matchedEntry = this.findTimelineEntryForDate(
              bundle.parsed.timeline,
              request.as_of,
            );
            if (!matchedEntry) {
              warnings.push(
                `Requested as_of=${request.as_of} predates earliest 历史沿革 entry (${bundle.parsed.timeline[0]?.date}) for 《${bundle.work.canonical_title}》.`,
              );
              return {
                source_id: this.sourceId,
                found: false,
                work: bundle.work,
                version: null,
                renditions: [],
                fragments: [],
                snapshots: [bundle.snapshot],
                warnings,
                fixture_backed: false,
              };
            }
            if (matchedEntry.lawId !== bundle.parsed.lawId) {
              bundle = await this.fetchLiveBundle(matchedEntry.lawId, signal);
            }
          }

          if (
            request.as_of &&
            isIsoDate(request.as_of) &&
            bundle.parsed.timeline.length === 0 &&
            bundle.version.effective_from &&
            request.as_of < bundle.version.effective_from
          ) {
            warnings.push(
              `LawID=${bundle.parsed.lawId} (《${bundle.work.canonical_title}》) takes effect on ${bundle.version.effective_from}; as of ${request.as_of} its status is not_yet_in_force.`,
            );
            bundle = {
              ...bundle,
              version: {
                ...bundle.version,
                status: "not_yet_in_force",
              },
            };
          }

          if (!bundle.version.is_latest_in_history) {
            warnings.push(
              `LawID=${bundle.parsed.lawId} (${bundle.parsed.activeTimelineDate}) is a superseded historical version; latest version in 历史沿革 is ${bundle.parsed.latestTimelineDate}.`,
            );
          }

          const reqAnchorKey = request.anchor
            ? canonicalizeAnchorKey(request.anchor)
            : null;
          const fragments = request.anchor
            ? bundle.fragments.filter(
                (f) =>
                  f.anchor === request.anchor ||
                  normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
                  (reqAnchorKey !== null &&
                    reqAnchorKey.length > 0 &&
                    canonicalizeAnchorKey(f.anchor) === reqAnchorKey),
              )
            : bundle.fragments;

          return {
            source_id: this.sourceId,
            found: true,
            work: bundle.work,
            version: bundle.version,
            renditions: [bundle.rendition],
            fragments,
            snapshots: [bundle.snapshot],
            warnings,
            fixture_backed: false,
          };
        } catch (err) {
          if (this.mode === "live") {
            warnings.push(
              `Live fetch from xzfg.moj.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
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
            `Live fetch failed (${err instanceof Error ? err.message : String(err)}); falling back to verified fixture.`,
          );
        }
      }
    }

    // Fixture mode resolution
    const bundles = this.resolveFixtureBundlesChronological();
    let chosen: (typeof bundles)[number] | undefined;

    if (request.as_of) {
      if (!isIsoDate(request.as_of)) {
        warnings.push(`Invalid as_of date format: ${request.as_of}; expected YYYY-MM-DD.`);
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
      chosen = bundles.find((b) =>
        isDateWithinWindow(
          request.as_of!,
          b.version.effective_from,
          b.version.effective_to,
        ),
      );
      if (!chosen) {
        warnings.push(
          `Requested as_of=${request.as_of} predates earliest verified 历史沿革 version (${bundles[0]?.version.effective_from ?? "2011-06-26"}) for 《戒毒条例》.`,
        );
        return {
          source_id: this.sourceId,
          found: false,
          work: bundles[bundles.length - 1]?.work ?? null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings,
          fixture_backed: true,
        };
      }
    } else if (explicitLawId !== null) {
      chosen = bundles.find((b) => b.parsed.lawId === explicitLawId);
    } else if (request.version_id) {
      chosen = bundles.find((b) => b.version.version_id === request.version_id);
    } else if (
      !request.work_id ||
      request.work_id === JIEDU_WORK_ID ||
      request.work_id === "戒毒条例"
    ) {
      chosen = bundles.find((b) => b.version.is_latest_in_history);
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
          `No CN_MOJ_REGULATIONS fixture matched work_id=${request.work_id ?? ""} publisher_identifier=${request.publisher_identifier ?? ""}.`,
        ],
        fixture_backed: true,
      };
    }

    if (!chosen.version.is_latest_in_history) {
      warnings.push(
        `LawID=${chosen.parsed.lawId} (${chosen.parsed.activeTimelineDate}) is a superseded historical version (is_latest_in_history=false); latest in 历史沿革 is LawID=1852 (${chosen.parsed.latestTimelineDate}).`,
      );
    }

    const fixtureAnchorKey = request.anchor
      ? canonicalizeAnchorKey(request.anchor)
      : null;
    const fragments = request.anchor
      ? chosen.fragments.filter(
          (f) =>
            f.anchor === request.anchor ||
            normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
            (fixtureAnchorKey !== null &&
              fixtureAnchorKey.length > 0 &&
              canonicalizeAnchorKey(f.anchor) === fixtureAnchorKey),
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
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const caveats: string[] = [MOJ_REPEALED_CATALOG_CAVEAT];
    const explicitLawId = request.publisher_identifier
      ? extractLawIdFromString(request.publisher_identifier)
      : null;

    if (this.mode === "live" || this.mode === "hybrid") {
      const seedLawId =
        explicitLawId ??
        (request.work_id === JIEDU_WORK_ID ? 1852 : null);
      if (seedLawId !== null) {
        try {
          const seedBundle = await this.fetchLiveBundle(seedLawId, signal);
          const versionMap = new Map<number, LegalVersion>();
          versionMap.set(seedBundle.parsed.lawId, seedBundle.version);

          // Politely follow every 历史沿革 timeline link to validate each version's active tab
          for (const entry of seedBundle.parsed.timeline) {
            if (versionMap.has(entry.lawId)) continue;
            const histBundle = await this.fetchLiveBundle(entry.lawId, signal);
            versionMap.set(entry.lawId, histBundle.version);
          }

          const versions = [...versionMap.values()].sort((a, b) =>
            (a.effective_from ?? "").localeCompare(b.effective_from ?? ""),
          );
          const earliest = versions[0]?.effective_from ?? null;
          const unsupportedDate = this.isRequestedDateUnsupported(
            request.requested_date,
            earliest,
            caveats,
          );

          return {
            source_id: this.sourceId,
            work_id: seedBundle.work.work_id,
            history_mode:
              versions.length > 1 ? "in_force_timeline" : "partial_revisions",
            supported_range: {
              from: earliest,
              to: null,
              complete: versions.length > 0,
              note: `Verified ${versions.length} live 历史沿革 version(s) via xzfg.moj.gov.cn detail pages.`,
            },
            unsupported_date_requested: unsupportedDate,
            versions,
            caveats,
            fixture_backed: false,
          };
        } catch (err) {
          if (this.mode === "live") {
            caveats.push(
              `Live history traversal failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return {
              source_id: this.sourceId,
              work_id: request.work_id,
              history_mode: "partial_revisions",
              supported_range: {
                from: null,
                to: null,
                complete: false,
                note: "Live history lookup failed.",
              },
              unsupported_date_requested: Boolean(request.requested_date),
              versions: [],
              caveats,
              fixture_backed: false,
            };
          }
          caveats.push(
            `Live history lookup failed (${err instanceof Error ? err.message : String(err)}); falling back to verified fixture snapshots.`,
          );
        }
      }
    }

    // Fixture mode history
    const bundles = this.resolveFixtureBundlesChronological();
    const isKnownFixture =
      request.work_id === JIEDU_WORK_ID ||
      request.work_id === "戒毒条例" ||
      (explicitLawId !== null && explicitLawId in MOJ_FIXTURE_BY_LAW_ID);

    if (!isKnownFixture) {
      return {
        source_id: this.sourceId,
        work_id: request.work_id,
        history_mode: "partial_revisions",
        supported_range: {
          from: null,
          to: null,
          complete: false,
          note: "Work not present in local CN_MOJ_REGULATIONS fixture set.",
        },
        unsupported_date_requested: Boolean(request.requested_date),
        versions: [],
        caveats,
        fixture_backed: true,
      };
    }

    const versions = bundles.map((b) => b.version);
    const earliest = versions[0]?.effective_from ?? "2011-06-26";
    const unsupportedDate = this.isRequestedDateUnsupported(
      request.requested_date,
      earliest,
      caveats,
    );

    return {
      source_id: this.sourceId,
      work_id: JIEDU_WORK_ID,
      history_mode: "in_force_timeline",
      supported_range: {
        from: earliest,
        to: null,
        complete: true,
        note: "All 3 promulgated/revised versions of 《戒毒条例》 (2011 LawID=1146, 2018 LawID=324, 2026 LawID=1852) verified via <span class=\"month-title on\"> timeline check.",
      },
      unsupported_date_requested: unsupportedDate,
      versions,
      caveats,
      fixture_backed: true,
    };
  }

  private isRequestedDateUnsupported(
    requestedDate: string | undefined,
    earliestSupported: string | null,
    caveats: string[],
  ): boolean {
    if (!requestedDate) return false;
    if (!isIsoDate(requestedDate)) {
      caveats.push(`Requested date '${requestedDate}' is not a valid ISO YYYY-MM-DD date.`);
      return true;
    }
    if (!earliestSupported || requestedDate < earliestSupported) {
      caveats.push(
        `Requested date ${requestedDate} predates earliest available 历史沿革 version (${earliestSupported ?? "unknown"}); historical coverage is unsupported for that date.`,
      );
      return true;
    }
    return false;
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "fixture") {
      const t0 = Date.now();
      const bundles = this.resolveFixtureBundlesChronological();
      const latest = bundles.find((b) => b.version.is_latest_in_history);
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `SHA-256 verified ${bundles.length} CN_MOJ_REGULATIONS HTML snapshots (latest LawID=${latest?.parsed.lawId ?? "none"}, ${latest?.parsed.articles.length ?? 0} articles).`,
      };
    }

    const t0 = Date.now();
    try {
      const res = await this.politeFetchBytes(`${MOJ_BASE_URL}/search2.html`, signal);
      const latency = Date.now() - t0;
      const ok = res.httpStatus === 200 && res.buffer.byteLength > 1000;
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: ok ? "healthy" : "degraded",
        checked_at: checkedAt,
        latency_ms: latency,
        detail: ok
          ? `Live probe to xzfg.moj.gov.cn/search2.html succeeded (HTTP 200, ${res.buffer.byteLength} bytes, sha256=${res.sha256.slice(0, 12)}…).`
          : `Live probe to xzfg.moj.gov.cn returned HTTP ${res.httpStatus} (${res.buffer.byteLength} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: this.mode === "hybrid" ? "degraded" : "blocked",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `Live probe to xzfg.moj.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
