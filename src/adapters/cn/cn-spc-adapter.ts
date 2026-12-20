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
import { deterministicId, sha256Hex } from "../../storage/database.js";
import { NORMALIZATION_VERSION, normalizeLegalText } from "../../storage/search-adapter.js";
import type { CnAdapterMode } from "./cn-moj-adapter.js";

export interface CnSpcAdapterOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
}

export interface SpcProceduralStage {
  stage: string;
  decisionDate: string | null;
  docketNumber: string | null;
}

export interface SpcParsedGuidingCase {
  caseNumber: string;
  caseNumberInt: number | null;
  caseTitle: string;
  pageTitle: string;
  officialUrl: string;
  approvalNote: string | null;
  websitePublishTimestamp: string | null;
  publishedDate: string | null;
  decisionDate: string | null;
  docketNumbers: string[];
  proceduralPosture: SpcProceduralStage[];
  proceduralPostureSummary: string;
  keywords: string[];
  keyHoldings: string[];
  basicFacts: string;
  proceduralResult: string;
  reasoning: string;
  citedProvisions: string[];
}

export interface SpcParsedSupersessionNotice {
  documentNumber: string;
  title: string;
  officialUrl: string;
  websitePublishTimestamp: string | null;
  publishedDate: string | null;
  issuedDate: string | null;
  effectiveFrom: string | null;
  affectedCaseNumbers: number[];
  affectedCaseLabels: string[];
  underlyingJudgmentsRemainValid: boolean;
  operativeParagraphs: string[];
}

export interface SpcGuidingCaseListEntry {
  articleId: string;
  title: string;
  detailUrl: string;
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

const COURT_BASE_URL = "https://www.court.gov.cn";
const COURT_GUIDING_LIST_URL = `${COURT_BASE_URL}/shenpan/gengduo/77.html`;
const DEFAULT_USER_AGENT = "GlobalLegalMCP/0.1 (+read-only legal research)";
const MAX_TIMEOUT_MS = 15_000;

export const SPC_CASE_LIBRARY_BLOCKED_WARNING =
  "CN_SPC_CASE_LIBRARY (rmfyalk.court.gov.cn) is access_blocked: anonymous requests return JSON code 401 ('未登录') behind mandatory SPC OAuth2 SSO (account.court.gov.cn, client_id=CBS_FYALK_0) and https://rmfyalk.court.gov.cn/banquan.html explicitly asserts database copyright. Automated login bypass or scraping is prohibited; use CN_SPC_GUIDING_CASES (www.court.gov.cn) for public Guiding Cases only.";

export const SPC_GUIDING_CASES_COVERAGE_CAVEAT =
  "CN_SPC_GUIDING_CASES (www.court.gov.cn) covers publicly published SPC Guiding Cases (指导性案例) and 不再参照 notices only; it does NOT cover the 5,715 curated Reference Cases (参考案例) gated inside rmfyalk.court.gov.cn.";

const SPC_FIXTURE_PATHS = {
  banquan: "data/fixtures/cn/spc/raw_rmfyalk_banquan.html",
  indexTongji: "data/fixtures/cn/spc/raw_rmfyalk_indexTongji.json",
  search401: "data/fixtures/cn/spc/raw_rmfyalk_search_401.json",
  guidingCase279: "data/fixtures/cn/spc/raw_court_guiding_case_279.html",
  repealNotice119: "data/fixtures/cn/spc/raw_court_guiding_repeal_notice_2026_119.html",
} as const;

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

function toIsoDate(year: string, month: string, day: string): string {
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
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

function extractCourtBodyLines(html: string): string[] {
  const bodyMatch =
    /<div\s+class="txt_txt"[^>]*>([\s\S]*?)<\/div>\s*<div\s+class="txt_etr"/i.exec(
      html,
    ) ?? /<div\s+class="txt_txt"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const bodyHtml = bodyMatch?.[1] ?? html;

  const text = decodeHtmlEntities(
    bodyHtml
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(div|p|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );

  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\u3000\s]+|[\u3000\s]+$/g, ""))
    .filter((line) => line.length > 0);
}

/**
 * Deterministic HTML parser for public SPC Guiding Case pages on www.court.gov.cn.
 */
export function parseSpcGuidingCaseHtml(
  html: string,
  officialUrl: string,
): SpcParsedGuidingCase {
  const detailTitleMatch =
    /<div\s+class="detail"[\s\S]*?<div\s+class="title"[^>]*>([\s\S]*?)<\/div>/i.exec(
      html,
    );
  const pageTitle = detailTitleMatch?.[1]
    ? decodeHtmlEntities(detailTitleMatch[1].replace(/<[^>]+>/g, "")).trim()
    : "";

  const publishTsMatch = /发布时间：\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}:\d{2})?)/.exec(
    html,
  );
  const websitePublishTimestamp = publishTsMatch?.[1] ?? null;

  const lines = extractCourtBodyLines(html);
  const fullText = lines.join("\n");

  const caseNumMatch = /指导性案例\s*(\d+)\s*号/.exec(fullText) ?? /指导性案例\s*(\d+)\s*号/.exec(pageTitle);
  const caseNumberInt = caseNumMatch?.[1] ? Number.parseInt(caseNumMatch[1], 10) : null;
  const caseNumber =
    caseNumberInt !== null ? `指导性案例${caseNumberInt}号` : "指导性案例";

  let caseTitle = pageTitle.replace(/^指导性案例\s*\d+\s*号[：:]\s*/, "").trim();
  let approvalNote: string | null = null;

  const sectionNames = [
    "关键词",
    "裁判要点",
    "基本案情",
    "裁判结果",
    "裁判理由",
    "相关法条",
  ] as const;
  type SectionName = (typeof sectionNames)[number];

  const sectionContent: Record<SectionName, string[]> = {
    关键词: [],
    裁判要点: [],
    基本案情: [],
    裁判结果: [],
    裁判理由: [],
    相关法条: [],
  };

  let currentSection: SectionName | null = null;
  const headerLines: string[] = [];

  for (const line of lines) {
    const cleanHeading = line.replace(/[:：\s]+$/g, "");
    if ((sectionNames as readonly string[]).includes(cleanHeading)) {
      currentSection = cleanHeading as SectionName;
      continue;
    }
    if (!currentSection) {
      if (/^[（(].*最高人民法院审判委员会.*发布[）)]$/.test(line)) {
        approvalNote = line;
      } else if (!/^指导性案例\s*\d+\s*号$/.test(line)) {
        headerLines.push(line);
      }
      continue;
    }
    sectionContent[currentSection].push(line);
  }

  if (!caseTitle && headerLines.length > 0) {
    caseTitle = headerLines.join("");
  }

  // Extract publication date from approval note or website timestamp
  let publishedDate: string | null = websitePublishTimestamp
    ? websitePublishTimestamp.slice(0, 10)
    : null;
  if (approvalNote) {
    const relMatch = /(\d{4})年(\d{1,2})月(\d{1,2})日发布/.exec(approvalNote);
    if (relMatch && relMatch[1] && relMatch[2] && relMatch[3]) {
      publishedDate = toIsoDate(relMatch[1], relMatch[2], relMatch[3]);
    }
  }

  const proceduralResult = sectionContent["裁判结果"].join("\n");
  const docketSource = proceduralResult || fullText;
  const docketNumbers = [
    ...new Set(
      [...docketSource.matchAll(/[（(]\d{4}[）)][\u4e00-\u9fa5A-Za-z0-9]{1,12}\d+号/g)].map(
        (m) => m[0],
      ),
    ),
  ];

  // Parse procedural stages and decision dates from 裁判结果
  const proceduralPosture: SpcProceduralStage[] = [];
  for (const m of proceduralResult.matchAll(
    /(\d{4})年(\d{1,2})月(\d{1,2})日作出([（(]\d{4}[）)][\u4e00-\u9fa5A-Za-z0-9]{1,12}\d+号)(民事判决|民事裁定|刑事判决|刑事裁定|行政判决|行政裁定|判决|裁定)/g,
  )) {
    const dDate =
      m[1] && m[2] && m[3] ? toIsoDate(m[1], m[2], m[3]) : null;
    const docket = m[4] ?? null;
    const docType = m[5] ?? "";
    let stage = "审理";
    if (docket && /(民初|刑初|行初|知初|初)/.test(docket)) {
      stage = `一审 (${docType})`;
    } else if (docket && /(民终|刑终|行终|知终|终)/.test(docket)) {
      stage = `二审 (${docType})`;
    } else if (docket && /(民申|刑申|行申|再)/.test(docket)) {
      stage = `再审 (${docType})`;
    }
    proceduralPosture.push({
      stage,
      decisionDate: dDate,
      docketNumber: docket,
    });
  }

  const decisionDates = proceduralPosture
    .map((s) => s.decisionDate)
    .filter((d): d is string => d !== null)
    .sort();
  const decisionDate =
    decisionDates.length > 0 ? (decisionDates[decisionDates.length - 1] ?? null) : null;

  const proceduralPostureSummary =
    proceduralPosture.length > 0
      ? proceduralPosture
          .map(
            (s) =>
              `${s.stage}${s.docketNumber ? ` ${s.docketNumber}` : ""}${s.decisionDate ? ` (${s.decisionDate})` : ""}`,
          )
          .join(" → ")
      : "Procedural posture recorded in 裁判结果";

  const keywords = sectionContent["关键词"]
    .flatMap((line) => line.split(/[\/、，,；;]+/))
    .map((k) => k.trim())
    .filter(Boolean);

  return {
    caseNumber,
    caseNumberInt,
    caseTitle,
    pageTitle: pageTitle || `${caseNumber}：${caseTitle}`,
    officialUrl,
    approvalNote,
    websitePublishTimestamp,
    publishedDate,
    decisionDate,
    docketNumbers,
    proceduralPosture,
    proceduralPostureSummary,
    keywords,
    keyHoldings: sectionContent["裁判要点"],
    basicFacts: sectionContent["基本案情"].join("\n"),
    proceduralResult,
    reasoning: sectionContent["裁判理由"].join("\n"),
    citedProvisions: sectionContent["相关法条"],
  };
}

/**
 * Deterministic HTML parser for public SPC Guiding Case supersession notices (不再参照通知).
 */
export function parseSpcSupersessionNoticeHtml(
  html: string,
  officialUrl: string,
): SpcParsedSupersessionNotice {
  const titleMatch =
    /<div\s+class="detail"[\s\S]*?<div\s+class="title"[^>]*>([\s\S]*?)<\/div>/i.exec(
      html,
    );
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim()
    : "最高人民法院关于部分指导性案例不再参照的通知";

  const publishTsMatch = /发布时间：\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}:\d{2})?)/.exec(
    html,
  );
  const websitePublishTimestamp = publishTsMatch?.[1] ?? null;
  const publishedDate = websitePublishTimestamp
    ? websitePublishTimestamp.slice(0, 10)
    : null;

  const lines = extractCourtBodyLines(html);
  const fullText = lines.join("\n");

  const docNoMatch = /法[〔\[（(]\d{4}[〕\]）)]\d+号/.exec(fullText);
  const documentNumber = docNoMatch?.[0] ?? "SPC-NOTICE";

  const effMatch = /自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/.exec(fullText);
  const effectiveFrom =
    effMatch && effMatch[1] && effMatch[2] && effMatch[3]
      ? toIsoDate(effMatch[1], effMatch[2], effMatch[3])
      : null;

  // Issued date typically appears as standalone date line at bottom ("2026年8月5日")
  let issuedDate: string | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(lines[i] ?? "");
    if (m && m[1] && m[2] && m[3]) {
      issuedDate = toIsoDate(m[1], m[2], m[3]);
      break;
    }
  }

  const affectedBlock = /([\d号、，,\s]+)指导性案例不再参照/.exec(fullText)?.[1] ?? "";
  const affectedCaseNumbers = [
    ...new Set(
      [...affectedBlock.matchAll(/(\d+)号/g)].map((m) => Number.parseInt(m[1]!, 10)),
    ),
  ].sort((a, b) => a - b);
  const affectedCaseLabels = affectedCaseNumbers.map((n) => `指导性案例${n}号`);

  const underlyingJudgmentsRemainValid =
    /该指导性案例的裁判以及参照该指导性案例作出的裁判仍然有效/.test(fullText);

  const operativeParagraphs = lines.filter(
    (line) =>
      line.includes("不再参照") ||
      line.includes("日起施行") ||
      line.includes("审判委员会讨论决定"),
  );

  return {
    documentNumber,
    title,
    officialUrl,
    websitePublishTimestamp,
    publishedDate,
    issuedDate,
    effectiveFrom,
    affectedCaseNumbers,
    affectedCaseLabels,
    underlyingJudgmentsRemainValid,
    operativeParagraphs,
  };
}

/**
 * Parses Guiding Case detail links from https://www.court.gov.cn/shenpan/gengduo/77.html.
 */
export function parseSpcGuidingCaseListHtml(html: string): SpcGuidingCaseListEntry[] {
  const seen = new Set<string>();
  const entries: SpcGuidingCaseListEntry[] = [];
  for (const m of html.matchAll(
    /<a\b[^>]*href="((?:https?:\/\/www\.court\.gov\.cn)?\/shenpan\/xiangqing\/(\d+)\.html)"[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const rawHref = m[1] ?? "";
    const articleId = m[2] ?? "";
    if (!articleId || seen.has(articleId)) continue;
    const title = decodeHtmlEntities((m[3] ?? "").replace(/<[^>]+>/g, "")).trim();
    if (!title) continue;
    seen.add(articleId);
    const detailUrl = rawHref.startsWith("http")
      ? rawHref
      : `${COURT_BASE_URL}${rawHref}`;
    entries.push({ articleId, title, detailUrl });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Adapter 1: CN_SPC_CASE_LIBRARY (honest access_blocked adapter)
// ---------------------------------------------------------------------------

export class CnSpcCaseLibraryAdapter implements SourceAdapter {
  public readonly sourceId = "CN_SPC_CASE_LIBRARY";
  private readonly workspaceRoot: string;
  private readonly sourceRecord: SourceRecord;
  private readonly provenanceMap: Map<string, CnProvenanceEntry>;

  constructor(options: CnSpcAdapterOptions = {}) {
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.sourceRecord = loadCnSourceRecord(this.sourceId, this.workspaceRoot);
    this.provenanceMap = loadCnProvenanceMap(this.workspaceRoot);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.sourceRecord);
  }

  public complianceGate(): ComplianceGateStatus {
    return {
      source_id: this.sourceId,
      gate: "blocked_by_authentication_and_database_copyright",
      live_requests_allowed: false,
      fixture_fallback_allowed: false,
      auth_configured: false,
      robots_txt_compliant: true,
      reason:
        "https://rmfyalk.court.gov.cn/ enforces mandatory SPC OAuth2 SSO login (account.court.gov.cn/oauth/authorize, client_id=CBS_FYALK_0; anonymous API requests return JSON code 401 '未登录') and explicitly asserts database compilation copyright on https://rmfyalk.court.gov.cn/banquan.html. Automated login bypass or scraping is strictly prohibited.",
    };
  }

  private readBlockerEvidenceSummary(): {
    allCount: number | null;
    currMonth: string | null;
    searchCode: number | null;
    searchMsg: string | null;
    copyrightVerified: boolean;
  } {
    const banquan = readVerifiedFixture(
      this.workspaceRoot,
      SPC_FIXTURE_PATHS.banquan,
      this.provenanceMap,
    );
    const tongji = readVerifiedFixture(
      this.workspaceRoot,
      SPC_FIXTURE_PATHS.indexTongji,
      this.provenanceMap,
    );
    const search401 = readVerifiedFixture(
      this.workspaceRoot,
      SPC_FIXTURE_PATHS.search401,
      this.provenanceMap,
    );

    const tongjiJson = JSON.parse(tongji.buffer.toString("utf8")) as {
      data?: { allCount?: number; currMonth?: string };
    };
    const search401Json = JSON.parse(search401.buffer.toString("utf8")) as {
      code?: number;
      msg?: string;
    };
    const banquanText = banquan.buffer.toString("utf8");

    return {
      allCount: tongjiJson.data?.allCount ?? null,
      currMonth: tongjiJson.data?.currMonth ?? null,
      searchCode: search401Json.code ?? null,
      searchMsg: search401Json.msg ?? null,
      copyrightVerified: banquanText.includes("人民法院案例库的著作权受《中华人民共和国著作权法》"),
    };
  }

  private buildBlockedWarnings(): string[] {
    const ev = this.readBlockerEvidenceSummary();
    return [
      SPC_CASE_LIBRARY_BLOCKED_WARNING,
      `Verified Phase 0 receipt: POST /cpws_al_api/api/cpwsAl/search returned code=${ev.searchCode ?? 401} ('${ev.searchMsg ?? "未登录"}'); /banquan.html database copyright assertion verified=${ev.copyrightVerified}; aggregate public counter reports allCount=${ev.allCount ?? 5715} (${ev.currMonth ?? "2026-12"}) with zero case records anonymously readable.`,
    ];
  }

  public async search(
    query: AdapterSearchQuery,
    _signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    if (query.jurisdictions?.length) filtersApplied.push("jurisdictions");
    if (query.document_kinds?.length) filtersApplied.push("document_kinds");
    if (query.as_of) filtersApplied.push("as_of");
    if (query.languages?.length) filtersApplied.push("languages");
    if (query.workspace_scope) filtersApplied.push("workspace_scope");

    return {
      source_id: this.sourceId,
      items: [],
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: [],
      warnings: this.buildBlockedWarnings(),
      fixture_backed: false,
    };
  }

  public async fetch(
    _request: AdapterFetchRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    return {
      source_id: this.sourceId,
      found: false,
      work: null,
      version: null,
      renditions: [],
      fragments: [],
      snapshots: [],
      warnings: this.buildBlockedWarnings(),
      fixture_backed: false,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    return {
      source_id: this.sourceId,
      work_id: request.work_id,
      history_mode: "unknown",
      supported_range: {
        from: null,
        to: null,
        complete: false,
        note: "CN_SPC_CASE_LIBRARY (rmfyalk.court.gov.cn) is access_blocked by OAuth2 SSO 401 and database copyright.",
      },
      unsupported_date_requested: Boolean(request.requested_date),
      versions: [],
      caveats: this.buildBlockedWarnings(),
      fixture_backed: false,
    };
  }

  public async healthCheck(_signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const ev = this.readBlockerEvidenceSummary();
    return {
      source_id: this.sourceId,
      lifecycle_status: this.sourceRecord.lifecycle_status,
      operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
      status: "blocked",
      checked_at: new Date().toISOString(),
      latency_ms: null,
      detail: `Access blocked (0 unauthorized requests issued): rmfyalk.court.gov.cn enforces mandatory OAuth2 SSO (code=${ev.searchCode ?? 401}, msg='${ev.searchMsg ?? "未登录"}') and asserts database copyright on /banquan.html (verified=${ev.copyrightVerified}; aggregate counter allCount=${ev.allCount ?? 5715}, currMonth=${ev.currMonth ?? "2026-12"}). Use CN_SPC_GUIDING_CASES for public Guiding Cases.`,
    };
  }
}

// ---------------------------------------------------------------------------
// Adapter 2: CN_SPC_GUIDING_CASES (www.court.gov.cn Guiding Cases & 不再参照)
// ---------------------------------------------------------------------------

interface SpcEntityBundle {
  work: LegalWork;
  version: LegalVersion;
  rendition: LanguageRendition;
  fragments: Fragment[];
  snapshots: AcquisitionSnapshot[];
  caseNumberInt: number | null;
  supersessionNotice: SpcParsedSupersessionNotice | null;
}

export class CnSpcGuidingCasesAdapter implements SourceAdapter {
  public readonly sourceId = "CN_SPC_GUIDING_CASES";
  private readonly mode: CnAdapterMode;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly sourceRecord: SourceRecord;
  private readonly provenanceMap: Map<string, CnProvenanceEntry>;
  private cachedFixtureData: {
    guidingCase279: SpcParsedGuidingCase;
    repealNotice119: SpcParsedSupersessionNotice;
    supersessionByCaseNum: Map<number, SpcParsedSupersessionNotice>;
    bundles: SpcEntityBundle[];
  } | null = null;
  private lastRequestAt = 0;

  constructor(options: CnSpcAdapterOptions = {}) {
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
      gate: "permitted_with_attribution_and_editorial_rights_separation",
      live_requests_allowed: true,
      fixture_fallback_allowed: true,
      auth_configured: true,
      robots_txt_compliant: true,
      reason:
        "Public SPC Guiding Cases and 不再参照 notices on www.court.gov.cn (robots.txt returns custom HTML 404). Requires attribution, separation of verbatim judicial decisions/notices from editorial keywords/summaries, and explicit disclosure that rmfyalk.court.gov.cn Reference Cases are NOT covered.",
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

    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      buffer,
      sha256: sha256Hex(buffer),
      httpStatus: response.status,
      contentType: response.headers.get("content-type") ?? "text/html; charset=utf-8",
      finalUrl: response.url || url,
      retrievedAt: new Date().toISOString(),
    };
  }

  private buildGuidingCaseBundle(
    parsed: SpcParsedGuidingCase,
    snapshot: AcquisitionSnapshot,
    supersessionMap: Map<number, SpcParsedSupersessionNotice>,
    fixtureBacked: boolean,
  ): SpcEntityBundle {
    const supersession =
      parsed.caseNumberInt !== null
        ? (supersessionMap.get(parsed.caseNumberInt) ?? null)
        : null;

    const workId = deterministicId("work", this.sourceId, parsed.caseNumber);
    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院审判委员会",
      document_kind: "case",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence: `Official SPC Guiding Case (${parsed.caseNumber}) from www.court.gov.cn; procedural posture: ${parsed.proceduralPostureSummary}.`,
      publisher_identifiers: {
        guiding_case_no: parsed.caseNumber,
        docket_numbers: parsed.docketNumbers.join(";"),
        procedural_posture: parsed.proceduralPostureSummary,
        cited_provisions_count: String(parsed.citedProvisions.length),
      },
      canonical_title: `${parsed.caseNumber}：${parsed.caseTitle}`,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: parsed.officialUrl,
    };

    const effectiveDate = supersession
      ? (supersession.effectiveFrom ?? parsed.publishedDate)
      : parsed.publishedDate;

    const versionId = deterministicId(
      "ver",
      workId,
      supersession
        ? `superseded:${supersession.documentNumber}`
        : (parsed.publishedDate ?? parsed.caseNumber),
    );

    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: supersession
        ? `${supersession.documentNumber} 不再参照 (${supersession.effectiveFrom}施行)`
        : `${parsed.publishedDate ?? "unknown"}发布版`,
      publisher_version_id: parsed.caseNumber,
      enacted_date: null,
      published_date: parsed.publishedDate,
      effective_from: effectiveDate,
      effective_to: null,
      decision_date: parsed.decisionDate,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: effectiveDate ? "day" : "unknown",
      temporal_uncertainty: null,
      status: supersession ? "superseded_no_longer_referenced" : "in_force",
      status_source: supersession
        ? `SPC Notice ${supersession.documentNumber} (effective ${supersession.effectiveFrom}): 不再参照; underlying judicial decisions remain valid.`
        : "www.court.gov.cn official Guiding Case publication",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: parsed.publishedDate,
        to: null,
        complete: true,
        note: supersession
          ? `Ceased from prospective reference effective ${supersession.effectiveFrom} per ${supersession.documentNumber}; underlying judgments remain valid.`
          : "Active Guiding Case; cross-checked against recorded SPC 不再参照 supersession notices.",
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

    const method = fixtureBacked
      ? "parseSpcGuidingCaseHtml(fixture:www.court.gov.cn)"
      : "parseSpcGuidingCaseHtml(live:www.court.gov.cn)";

    const fragments: Fragment[] = [];
    let seq = 1;

    for (let i = 0; i < parsed.keyHoldings.length; i++) {
      const holding = parsed.keyHoldings[i]!;
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, `holding-${i + 1}`),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: `裁判要点-${i + 1}`,
        parent_headings: [parsed.caseNumber, "裁判要点"],
        sequence_index: seq++,
        original_text: holding,
        normalized_text: normalizeLegalText(holding),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    if (parsed.keywords.length > 0) {
      const kwText = parsed.keywords.join(" / ");
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, "keywords"),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: "关键词",
        parent_headings: [parsed.caseNumber, "关键词"],
        sequence_index: seq++,
        original_text: kwText,
        normalized_text: normalizeLegalText(kwText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "publisher_summary",
      });
    }

    if (parsed.basicFacts) {
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, "basic-facts"),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: "基本案情",
        parent_headings: [parsed.caseNumber, "基本案情"],
        sequence_index: seq++,
        original_text: parsed.basicFacts,
        normalized_text: normalizeLegalText(parsed.basicFacts),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    if (parsed.proceduralResult) {
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, "procedural-result"),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: "裁判结果",
        parent_headings: [parsed.caseNumber, "裁判结果"],
        sequence_index: seq++,
        original_text: parsed.proceduralResult,
        normalized_text: normalizeLegalText(parsed.proceduralResult),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    if (parsed.reasoning) {
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, "reasoning"),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: "裁判理由",
        parent_headings: [parsed.caseNumber, "裁判理由"],
        sequence_index: seq++,
        original_text: parsed.reasoning,
        normalized_text: normalizeLegalText(parsed.reasoning),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    if (parsed.citedProvisions.length > 0) {
      const provText = parsed.citedProvisions.join("\n");
      fragments.push({
        fragment_id: deterministicId("frag", renditionId, "cited-provisions"),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor: "相关法条",
        parent_headings: [parsed.caseNumber, "相关法条"],
        sequence_index: seq++,
        original_text: provText,
        normalized_text: normalizeLegalText(provText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: method,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: parsed.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      });
    }

    return {
      work,
      version,
      rendition,
      fragments,
      snapshots: [snapshot],
      caseNumberInt: parsed.caseNumberInt,
      supersessionNotice: supersession,
    };
  }

  private buildSupersessionNoticeAndAffectedBundles(
    notice: SpcParsedSupersessionNotice,
    snapshot: AcquisitionSnapshot,
    fixtureBacked: boolean,
  ): SpcEntityBundle[] {
    const bundles: SpcEntityBundle[] = [];

    // 1. Notice itself as a normative_document work
    const noticeWorkId = deterministicId("work", this.sourceId, notice.documentNumber);
    const noticeWork: LegalWork = {
      work_id: noticeWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院",
      document_kind: "normative_document",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence: `Official SPC Notice ${notice.documentNumber} ceasing reference (不再参照) to Guiding Cases ${notice.affectedCaseNumbers.join(", ")}.`,
      publisher_identifiers: {
        document_number: notice.documentNumber,
        affected_guiding_cases: notice.affectedCaseLabels.join(";"),
        underlying_judgments_remain_valid: String(notice.underlyingJudgmentsRemainValid),
      },
      canonical_title: `${notice.title}（${notice.documentNumber}）`,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: notice.officialUrl,
    };

    const noticeVerId = deterministicId(
      "ver",
      noticeWorkId,
      notice.effectiveFrom ?? notice.documentNumber,
    );
    const noticeVersion: LegalVersion = {
      version_id: noticeVerId,
      work_id: noticeWorkId,
      version_label: `${notice.documentNumber} (${notice.effectiveFrom ?? "unknown"}施行)`,
      publisher_version_id: notice.documentNumber,
      enacted_date: notice.issuedDate,
      published_date: notice.publishedDate,
      effective_from: notice.effectiveFrom,
      effective_to: null,
      decision_date: notice.issuedDate,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: notice.effectiveFrom ? "day" : "unknown",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: `www.court.gov.cn official SPC notice (${notice.documentNumber})`,
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: notice.effectiveFrom,
        to: null,
        complete: true,
        note: `Effective ${notice.effectiveFrom} per operative text; underlying judgments of superseded Guiding Cases remain valid.`,
      },
    };

    const noticeRenId = deterministicId("ren", noticeVerId, "zh-Hans");
    const noticeRendition: LanguageRendition = {
      rendition_id: noticeRenId,
      version_id: noticeVerId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: notice.officialUrl,
      content_type: snapshot.content_type,
    };

    const operativeText = notice.operativeParagraphs.join("\n");
    const noticeFragment: Fragment = {
      fragment_id: deterministicId("frag", noticeRenId, "operative"),
      rendition_id: noticeRenId,
      version_id: noticeVerId,
      work_id: noticeWorkId,
      anchor: "正文",
      parent_headings: [notice.documentNumber],
      sequence_index: 1,
      original_text: operativeText,
      normalized_text: normalizeLegalText(operativeText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: fixtureBacked
        ? "parseSpcSupersessionNoticeHtml(fixture:www.court.gov.cn)"
        : "parseSpcSupersessionNoticeHtml(live:www.court.gov.cn)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: notice.officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: "authoritative_text",
    };

    bundles.push({
      work: noticeWork,
      version: noticeVersion,
      rendition: noticeRendition,
      fragments: [noticeFragment],
      snapshots: [snapshot],
      caseNumberInt: null,
      supersessionNotice: null,
    });

    // 2. Explicit superseded_no_longer_referenced tracker records for every affected Guiding Case
    //    (e.g., Cases 123, 136, 139, 204 with effective_from: 2026-08-15)
    for (const caseNum of notice.affectedCaseNumbers) {
      const label = `指导性案例${caseNum}号`;
      const caseWorkId = deterministicId("work", this.sourceId, label);
      const caseWork: LegalWork = {
        work_id: caseWorkId,
        jurisdiction_id: "cn-mainland",
        issuing_body: "中华人民共和国最高人民法院审判委员会",
        document_kind: "case",
        authority_level: "judicial_binding_or_guiding",
        authority_evidence: `Superseded Guiding Case tracked via official SPC Notice ${notice.documentNumber} (不再参照, effective ${notice.effectiveFrom}); underlying judgments remain valid.`,
        publisher_identifiers: {
          guiding_case_no: label,
          superseded_by_notice: notice.documentNumber,
          supersession_effective_from: notice.effectiveFrom ?? "",
          underlying_judgments_remain_valid: String(notice.underlyingJudgmentsRemainValid),
        },
        canonical_title: `${label}（不再参照 — ${notice.documentNumber}）`,
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: this.sourceId,
        official_url: notice.officialUrl,
      };

      const caseVerId = deterministicId(
        "ver",
        caseWorkId,
        `superseded:${notice.documentNumber}`,
      );
      const caseVersion: LegalVersion = {
        version_id: caseVerId,
        work_id: caseWorkId,
        version_label: `不再参照 (${notice.documentNumber}, ${notice.effectiveFrom}施行)`,
        publisher_version_id: `${label}@${notice.documentNumber}`,
        enacted_date: notice.issuedDate,
        published_date: notice.publishedDate,
        effective_from: notice.effectiveFrom,
        effective_to: null,
        decision_date: notice.issuedDate,
        observed_at: snapshot.retrieved_at,
        temporal_granularity: notice.effectiveFrom ? "day" : "unknown",
        temporal_uncertainty:
          "Original Guiding Case publication text/date is not bundled in local fixture; supersession status is verified directly from 法〔2026〕119号.",
        status: "superseded_no_longer_referenced",
        status_source: `SPC Notice ${notice.documentNumber} (issued ${notice.issuedDate}, effective ${notice.effectiveFrom}): 不再参照; underlying judgments and decisions referencing this case remain valid.`,
        history_mode: "partial_revisions",
        is_latest_in_history: true,
        supported_history_range: {
          from: notice.effectiveFrom,
          to: null,
          complete: false,
          note: `Supersession notice ${notice.documentNumber} effective ${notice.effectiveFrom} verified; underlying judicial decisions remain valid.`,
        },
      };

      const caseRenId = deterministicId("ren", caseVerId, "zh-Hans");
      const caseRendition: LanguageRendition = {
        rendition_id: caseRenId,
        version_id: caseVerId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: notice.officialUrl,
        content_type: snapshot.content_type,
      };

      const statusText = `${label}（依据${notice.documentNumber}《${notice.title}》，自${notice.effectiveFrom}起不再参照）：\n${operativeText}`;
      const caseFragment: Fragment = {
        fragment_id: deterministicId("frag", caseRenId, "supersession-status"),
        rendition_id: caseRenId,
        version_id: caseVerId,
        work_id: caseWorkId,
        anchor: "不再参照状态",
        parent_headings: [label, notice.documentNumber],
        sequence_index: 1,
        original_text: statusText,
        normalized_text: normalizeLegalText(statusText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: fixtureBacked
          ? "parseSpcSupersessionNoticeHtml(fixture:www.court.gov.cn)"
          : "parseSpcSupersessionNoticeHtml(live:www.court.gov.cn)",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: notice.officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      };

      bundles.push({
        work: caseWork,
        version: caseVersion,
        rendition: caseRendition,
        fragments: [caseFragment],
        snapshots: [snapshot],
        caseNumberInt: caseNum,
        supersessionNotice: notice,
      });
    }

    return bundles;
  }

  private loadVerifiedFixtureData(): NonNullable<CnSpcGuidingCasesAdapter["cachedFixtureData"]> {
    if (this.cachedFixtureData) {
      return this.cachedFixtureData;
    }

    const gc279File = readVerifiedFixture(
      this.workspaceRoot,
      SPC_FIXTURE_PATHS.guidingCase279,
      this.provenanceMap,
    );
    const notice119File = readVerifiedFixture(
      this.workspaceRoot,
      SPC_FIXTURE_PATHS.repealNotice119,
      this.provenanceMap,
    );

    const gc279Snap: AcquisitionSnapshot = {
      snapshot_id: deterministicId(
        "snap",
        this.sourceId,
        gc279File.provenance.file_path,
        gc279File.sha256,
      ),
      source_id: this.sourceId,
      source_url: gc279File.provenance.source_url,
      final_url: gc279File.provenance.canonical_web_url,
      retrieved_at: gc279File.provenance.retrieved_at,
      http_status: gc279File.provenance.http_status,
      content_type: gc279File.provenance.content_type,
      byte_length: gc279File.provenance.byte_length,
      sha256: gc279File.sha256,
      storage_ref: gc279File.provenance.file_path,
      fixture_backed: true,
      rights_note: gc279File.provenance.rights_note,
      license_url: COURT_GUIDING_LIST_URL,
    };

    const notice119Snap: AcquisitionSnapshot = {
      snapshot_id: deterministicId(
        "snap",
        this.sourceId,
        notice119File.provenance.file_path,
        notice119File.sha256,
      ),
      source_id: this.sourceId,
      source_url: notice119File.provenance.source_url,
      final_url: notice119File.provenance.canonical_web_url,
      retrieved_at: notice119File.provenance.retrieved_at,
      http_status: notice119File.provenance.http_status,
      content_type: notice119File.provenance.content_type,
      byte_length: notice119File.provenance.byte_length,
      sha256: notice119File.sha256,
      storage_ref: notice119File.provenance.file_path,
      fixture_backed: true,
      rights_note: notice119File.provenance.rights_note,
      license_url: COURT_GUIDING_LIST_URL,
    };

    const repealNotice119 = parseSpcSupersessionNoticeHtml(
      notice119File.buffer.toString("utf8"),
      notice119File.provenance.canonical_web_url,
    );

    const supersessionByCaseNum = new Map<number, SpcParsedSupersessionNotice>();
    for (const num of repealNotice119.affectedCaseNumbers) {
      supersessionByCaseNum.set(num, repealNotice119);
    }

    const guidingCase279 = parseSpcGuidingCaseHtml(
      gc279File.buffer.toString("utf8"),
      gc279File.provenance.canonical_web_url,
    );

    const gc279Bundle = this.buildGuidingCaseBundle(
      guidingCase279,
      gc279Snap,
      supersessionByCaseNum,
      true,
    );
    const noticeAndSupersededBundles = this.buildSupersessionNoticeAndAffectedBundles(
      repealNotice119,
      notice119Snap,
      true,
    );

    this.cachedFixtureData = {
      guidingCase279,
      repealNotice119,
      supersessionByCaseNum,
      bundles: [gc279Bundle, ...noticeAndSupersededBundles],
    };
    return this.cachedFixtureData;
  }

  public getSupersessionStatus(
    caseNumber: number,
  ): {
    superseded: boolean;
    status: "superseded_no_longer_referenced" | "not_recorded_as_superseded";
    effectiveFrom: string | null;
    documentNumber: string | null;
    underlyingJudgmentsRemainValid: boolean;
    note: string;
  } {
    const data = this.loadVerifiedFixtureData();
    const notice = data.supersessionByCaseNum.get(caseNumber);
    if (!notice) {
      return {
        superseded: false,
        status: "not_recorded_as_superseded",
        effectiveFrom: null,
        documentNumber: null,
        underlyingJudgmentsRemainValid: true,
        note: `Guiding Case No. ${caseNumber} is not listed in loaded SPC 不再参照 supersession notices.`,
      };
    }
    return {
      superseded: true,
      status: "superseded_no_longer_referenced",
      effectiveFrom: notice.effectiveFrom,
      documentNumber: notice.documentNumber,
      underlyingJudgmentsRemainValid: notice.underlyingJudgmentsRemainValid,
      note: `指导性案例${caseNumber}号已依${notice.documentNumber}自${notice.effectiveFrom}起不再参照（superseded_no_longer_referenced），但该指导性案例的裁判以及参照该指导性案例作出的裁判仍然有效。`,
    };
  }

  private buildSupersessionWarning(caseNum: number, notice: SpcParsedSupersessionNotice): string {
    return `指导性案例${caseNum}号已根据最高人民法院《${notice.title}》（${notice.documentNumber}，自${notice.effectiveFrom}起施行）停止参照（status=superseded_no_longer_referenced），切勿将其作为现行有效指导性案例引用；但该指导性案例的原裁判以及参照该指导性案例作出的裁判仍然有效。`;
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [SPC_GUIDING_CASES_COVERAGE_CAVEAT];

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
          `CN_SPC_GUIDING_CASES only serves public SPC Guiding Cases and notices; workspace_scope=${query.workspace_scope} has no matches.`,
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
    }

    if (query.languages && query.languages.length > 0) {
      filtersApplied.push("languages");
      if (!query.languages.some((l) => l.toLowerCase().startsWith("zh"))) {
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
        const liveRes = await this.searchLive(
          query,
          limit,
          filtersApplied,
          filtersUnsupported,
          warnings,
          signal,
        );
        return liveRes;
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `Live search against www.court.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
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
          `Live search against www.court.gov.cn unavailable (${err instanceof Error ? err.message : String(err)}); falling back to verified fixtures.`,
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
    const data = this.loadVerifiedFixtureData();
    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const terms = qNorm.split(/\s+/).filter(Boolean);
    const items: AdapterSearchItem[] = [];

    for (const bundle of data.bundles) {
      if (
        query.document_kinds &&
        query.document_kinds.length > 0 &&
        !query.document_kinds.includes(bundle.work.document_kind)
      ) {
        continue;
      }

      if (query.as_of && isIsoDate(query.as_of)) {
        if (
          bundle.version.effective_from &&
          query.as_of < bundle.version.effective_from &&
          bundle.version.status !== "superseded_no_longer_referenced"
        ) {
          continue;
        }
      }

      const snap = bundle.snapshots[0]!;
      for (const frag of bundle.fragments) {
        const hay = `${bundle.work.canonical_title} ${Object.values(bundle.work.publisher_identifiers).join(" ")} ${frag.anchor} ${frag.normalized_text}`.toLowerCase();
        let score = 0;
        if (qNorm && hay.includes(qNorm)) score += 10;
        for (const term of terms) {
          if (hay.includes(term)) score += 3;
        }
        if (score > 0 || qNorm.length === 0) {
          let temporalCaveat: string | null = null;
          if (bundle.supersessionNotice && bundle.caseNumberInt !== null) {
            temporalCaveat = this.buildSupersessionWarning(
              bundle.caseNumberInt,
              bundle.supersessionNotice,
            );
            if (!warnings.includes(temporalCaveat)) {
              warnings.push(temporalCaveat);
            }
          }
          items.push({
            work: bundle.work,
            version: bundle.version,
            rendition: bundle.rendition,
            fragment: frag,
            snapshot: snap,
            score: score || 1,
            snippet: frag.original_text.slice(0, 180),
            temporal_caveat: temporalCaveat,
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
    const fixtureData = this.loadVerifiedFixtureData();
    const listRes = await this.politeFetchBytes(COURT_GUIDING_LIST_URL, signal);
    if (listRes.httpStatus !== 200) {
      throw new Error(`www.court.gov.cn list returned HTTP ${listRes.httpStatus}`);
    }
    const entries = parseSpcGuidingCaseListHtml(listRes.buffer.toString("utf8"));
    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const matched = entries.filter((e) => e.title.toLowerCase().includes(qNorm));
    const toFetch = (matched.length > 0 ? matched : entries).slice(0, 3);

    const items: AdapterSearchItem[] = [];
    for (let i = 0; i < toFetch.length; i++) {
      const entry = toFetch[i]!;
      const detailRes = await this.politeFetchBytes(entry.detailUrl, signal);
      if (detailRes.httpStatus !== 200) continue;
      const snap: AcquisitionSnapshot = {
        snapshot_id: deterministicId("snap", this.sourceId, entry.detailUrl, detailRes.sha256),
        source_id: this.sourceId,
        source_url: entry.detailUrl,
        final_url: detailRes.finalUrl,
        retrieved_at: detailRes.retrievedAt,
        http_status: detailRes.httpStatus,
        content_type: detailRes.contentType,
        byte_length: detailRes.buffer.byteLength,
        sha256: detailRes.sha256,
        storage_ref: `live:${entry.detailUrl}`,
        fixture_backed: false,
        rights_note:
          "Official judicial publication from www.court.gov.cn under PRC Copyright Law Art. 5(1); editorial keywords separated from verbatim holdings.",
        license_url: COURT_GUIDING_LIST_URL,
      };
      const parsed = parseSpcGuidingCaseHtml(
        detailRes.buffer.toString("utf8"),
        entry.detailUrl,
      );
      const bundle = this.buildGuidingCaseBundle(
        parsed,
        snap,
        fixtureData.supersessionByCaseNum,
        false,
      );
      if (bundle.supersessionNotice && bundle.caseNumberInt !== null) {
        warnings.push(
          this.buildSupersessionWarning(bundle.caseNumberInt, bundle.supersessionNotice),
        );
      }
      for (const frag of bundle.fragments.slice(0, 2)) {
        items.push({
          work: bundle.work,
          version: bundle.version,
          rendition: bundle.rendition,
          fragment: frag,
          snapshot: snap,
          score: 10 - i,
          snippet: frag.original_text.slice(0, 180),
          temporal_caveat:
            bundle.supersessionNotice && bundle.caseNumberInt !== null
              ? this.buildSupersessionWarning(
                  bundle.caseNumberInt,
                  bundle.supersessionNotice,
                )
              : null,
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

  private resolveCourtLiveUrl(publisherIdentifier: string): string | null {
    const trimmed = publisherIdentifier.trim();
    if (/^https:\/\/www\.court\.gov\.cn\/(shenpan|fabu)\/xiangqing\/\d+\.html$/i.test(trimmed)) {
      return trimmed;
    }
    if (/^\d{5,}$/.test(trimmed)) {
      return `${COURT_BASE_URL}/shenpan/xiangqing/${trimmed}.html`;
    }
    return null;
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [SPC_GUIDING_CASES_COVERAGE_CAVEAT];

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
          `CN_SPC_GUIDING_CASES only serves public SPC Guiding Cases; workspace_scope=${request.workspace_scope} not found.`,
        ],
        fixture_backed: this.mode === "fixture",
      };
    }

    const fixtureData = this.loadVerifiedFixtureData();

    if (
      (this.mode === "live" || this.mode === "hybrid") &&
      request.publisher_identifier
    ) {
      const liveUrl = this.resolveCourtLiveUrl(request.publisher_identifier);
      if (liveUrl) {
        try {
          const res = await this.politeFetchBytes(liveUrl, signal);
          if (res.httpStatus !== 200) {
            throw new Error(`www.court.gov.cn returned HTTP ${res.httpStatus}`);
          }
          const html = res.buffer.toString("utf8");
          const snap: AcquisitionSnapshot = {
            snapshot_id: deterministicId("snap", this.sourceId, liveUrl, res.sha256),
            source_id: this.sourceId,
            source_url: liveUrl,
            final_url: res.finalUrl,
            retrieved_at: res.retrievedAt,
            http_status: res.httpStatus,
            content_type: res.contentType,
            byte_length: res.buffer.byteLength,
            sha256: res.sha256,
            storage_ref: `live:${liveUrl}`,
            fixture_backed: false,
            rights_note:
              "Official judicial publication from www.court.gov.cn under PRC Copyright Law Art. 5(1).",
            license_url: COURT_GUIDING_LIST_URL,
          };

          const isNotice = liveUrl.includes("/fabu/") || html.includes("不再参照的通知");
          const bundle = isNotice
            ? this.buildSupersessionNoticeAndAffectedBundles(
                parseSpcSupersessionNoticeHtml(html, liveUrl),
                snap,
                false,
              )[0]!
            : this.buildGuidingCaseBundle(
                parseSpcGuidingCaseHtml(html, liveUrl),
                snap,
                fixtureData.supersessionByCaseNum,
                false,
              );

          if (bundle.supersessionNotice && bundle.caseNumberInt !== null) {
            warnings.push(
              this.buildSupersessionWarning(
                bundle.caseNumberInt,
                bundle.supersessionNotice,
              ),
            );
          }

          const fragments = request.anchor
            ? bundle.fragments.filter((f) => f.anchor === request.anchor)
            : bundle.fragments;

          return {
            source_id: this.sourceId,
            found: true,
            work: bundle.work,
            version: bundle.version,
            renditions: [bundle.rendition],
            fragments,
            snapshots: bundle.snapshots,
            warnings,
            fixture_backed: false,
          };
        } catch (err) {
          if (this.mode === "live") {
            warnings.push(
              `Live fetch from www.court.gov.cn failed: ${err instanceof Error ? err.message : String(err)}`,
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
            `Live fetch from www.court.gov.cn failed (${err instanceof Error ? err.message : String(err)}); falling back to verified fixtures.`,
          );
        }
      }
    }

    // Fixture lookup by work_id, version_id, case number (e.g. "279", "指导性案例123号"), or notice doc number
    const pub = request.publisher_identifier?.trim() ?? "";
    const parsedCaseNum = /(?:指导性案例\s*)?(\d+)(?:\s*号)?$/.exec(pub)?.[1];
    const targetNum = parsedCaseNum ? Number.parseInt(parsedCaseNum, 10) : null;

    const matched = fixtureData.bundles.find((b) => {
      if (request.work_id && b.work.work_id === request.work_id) return true;
      if (request.version_id && b.version.version_id === request.version_id) return true;
      if (pub) {
        if (b.work.official_url === pub) return true;
        if (Object.values(b.work.publisher_identifiers).includes(pub)) return true;
        if (b.work.canonical_title.includes(pub)) return true;
        if (targetNum !== null && b.caseNumberInt === targetNum) return true;
      }
      if (request.work_id && b.work.canonical_title.includes(request.work_id)) {
        return true;
      }
      return false;
    });

    if (!matched) {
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
          `No CN_SPC_GUIDING_CASES fixture matched work_id=${request.work_id ?? ""} publisher_identifier=${pub}.`,
        ],
        fixture_backed: true,
      };
    }

    if (matched.supersessionNotice && matched.caseNumberInt !== null) {
      warnings.push(
        this.buildSupersessionWarning(matched.caseNumberInt, matched.supersessionNotice),
      );
      if (
        request.as_of &&
        isIsoDate(request.as_of) &&
        matched.supersessionNotice.effectiveFrom &&
        request.as_of < matched.supersessionNotice.effectiveFrom
      ) {
        warnings.push(
          `Requested as_of=${request.as_of} precedes ${matched.supersessionNotice.documentNumber} effective date (${matched.supersessionNotice.effectiveFrom}); original pre-supersession text of 指导性案例${matched.caseNumberInt}号 is not stored in local fixture.`,
        );
      }
    }

    const fragments = request.anchor
      ? matched.fragments.filter(
          (f) =>
            f.anchor === request.anchor ||
            normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!),
        )
      : matched.fragments;

    return {
      source_id: this.sourceId,
      found: true,
      work: matched.work,
      version: matched.version,
      renditions: [matched.rendition],
      fragments,
      snapshots: matched.snapshots,
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    const caveats: string[] = [SPC_GUIDING_CASES_COVERAGE_CAVEAT];
    const fixtureData = this.loadVerifiedFixtureData();

    const pub = request.publisher_identifier?.trim() ?? "";
    const parsedCaseNum = /(?:指导性案例\s*)?(\d+)(?:\s*号)?$/.exec(
      pub || request.work_id,
    )?.[1];
    const targetNum = parsedCaseNum ? Number.parseInt(parsedCaseNum, 10) : null;

    const matched = fixtureData.bundles.find(
      (b) =>
        b.work.work_id === request.work_id ||
        (targetNum !== null && b.caseNumberInt === targetNum) ||
        (pub && Object.values(b.work.publisher_identifiers).includes(pub)) ||
        b.work.canonical_title.includes(request.work_id),
    );

    if (!matched) {
      return {
        source_id: this.sourceId,
        work_id: request.work_id,
        history_mode: "partial_revisions",
        supported_range: {
          from: null,
          to: null,
          complete: false,
          note: "Record not found in local CN_SPC_GUIDING_CASES fixture set.",
        },
        unsupported_date_requested: Boolean(request.requested_date),
        versions: [],
        caveats,
        fixture_backed: true,
      };
    }

    if (matched.supersessionNotice && matched.caseNumberInt !== null) {
      caveats.push(
        this.buildSupersessionWarning(matched.caseNumberInt, matched.supersessionNotice),
      );
    }

    const earliest = matched.version.supported_history_range.from;
    let unsupportedDate = false;
    if (request.requested_date) {
      if (!isIsoDate(request.requested_date)) {
        unsupportedDate = true;
        caveats.push(
          `Requested date '${request.requested_date}' is not a valid ISO YYYY-MM-DD date.`,
        );
      } else if (earliest && request.requested_date < earliest) {
        unsupportedDate = true;
        caveats.push(
          `Requested date ${request.requested_date} precedes recorded effective/publication date (${earliest}).`,
        );
      }
    }

    return {
      source_id: this.sourceId,
      work_id: matched.work.work_id,
      history_mode: matched.version.history_mode,
      supported_range: matched.version.supported_history_range,
      unsupported_date_requested: unsupportedDate,
      versions: [matched.version],
      caveats,
      fixture_backed: true,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "fixture") {
      const t0 = Date.now();
      const data = this.loadVerifiedFixtureData();
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `SHA-256 verified Guiding Case 279 and Notice ${data.repealNotice119.documentNumber} (tracking ${data.repealNotice119.affectedCaseNumbers.length} superseded Guiding Cases: ${data.repealNotice119.affectedCaseNumbers.join(", ")}).`,
      };
    }

    const t0 = Date.now();
    try {
      const res = await this.politeFetchBytes(COURT_GUIDING_LIST_URL, signal);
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
          ? `Live probe to www.court.gov.cn/shenpan/gengduo/77.html succeeded (HTTP 200, ${res.buffer.byteLength} bytes, sha256=${res.sha256.slice(0, 12)}…).`
          : `Live probe to www.court.gov.cn returned HTTP ${res.httpStatus}.`,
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
