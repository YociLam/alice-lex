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
  type VersionStatus,
} from "../../contracts/index.js";
import { canonicalizeAnchorKey } from "../../core/citations.js";
import { deterministicId, sha256Hex } from "../../storage/database.js";
import { NORMALIZATION_VERSION, normalizeLegalText } from "../../storage/search-adapter.js";
import {
  CIVIL_CODE_DOCX_SHA256,
  chineseNumeralToInt,
  extractCivilCode,
} from "./civil-code-docx.js";
import type { CnAdapterMode } from "./cn-moj-adapter.js";

export interface CnNpcAdapterOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
  /**
   * Explicit formal authorization flag. Defaults to false.
   * Automated live acquisition against flk.npc.gov.cn is strictly blocked unless
   * BOTH officialAuthorizationGranted === true AND a valid non-honeypot authorizedEndpointUrl are set.
   */
  officialAuthorizationGranted?: boolean;
  authorizedEndpointUrl?: string;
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

interface NpcParsedSampleFile {
  primary_statute_sample: {
    bbbs: string;
    title: string;
    official_detail_url: string;
    issuing_body_zdjgName: string;
    enactment_clause_from_docx: string;
    promulgation_date_gbrq: string;
    effective_date_sxrq: string;
    status_code_sxx: number;
    status_label: string;
    sample_passages: Array<{
      article_number: number;
      article_label: string;
      book: string;
      chapter: string;
      toc_node_id: string;
      toc_index: number;
      verbatim_text: string;
    }>;
  };
  multi_version_history_sample: {
    statute_title: string;
    current_bbbs: string;
    lsyg_chain_from_flfgDetails: Array<{
      bbbs: string;
      title: string;
      gbrq: string;
      highLight: boolean;
    }>;
    versions_from_search_list: Array<{
      bbbs: string;
      title: string;
      official_detail_url: string;
      promulgation_date_gbrq: string;
      effective_date_sxrq: string;
      status_code_sxx: number;
      status_label: string;
      issuing_body_zdjgName: string;
      category_flxz: string;
    }>;
  };
}

interface NpcFlfgDetailsRaw {
  data: {
    bbbs: string;
    title: string;
    gbrq: string;
    sxrq: string;
    sxx: number;
    zdjgName: string;
    flxz: string;
    lsyg: Array<{
      bbbs: string;
      title: string;
      gbrq: string;
      highLight: boolean;
    }> | null;
  };
}

interface NpcSearchListRaw {
  rows: Array<{
    bbbs: string;
    title: string;
    gbrq: string;
    sxrq: string;
    sxx: number;
    zdjgName: string;
    flxz: string;
  }>;
}

interface NpcFixtureRecordBundle {
  work: LegalWork;
  versions: Array<{
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
    snapshots: AcquisitionSnapshot[];
  }>;
  supportedRange: {
    from: string | null;
    to: string | null;
    complete: boolean;
    note: string;
  };
}

export const CN_NPC_ROBOTS_BLOCK_WARNING =
  "CN_NPC live automated acquisition blocked by robots.txt policy (Disallow: /)";

export const CN_NPC_ELECTRONIC_TEXT_DISCLAIMER =
  "Official flk.npc.gov.cn disclaimer: if any electronic text differs from the statutory standard text (e.g., NPC Standing Committee Gazette), cite the statutory standard text.";

const DEFAULT_USER_AGENT = "GlobalLegalMCP/0.1 (+read-only legal research)";
const MAX_TIMEOUT_MS = 15_000;
const FORBIDDEN_HONEYPOT_PATTERNS = [/\/ics\/cpf\/hlink123939/i, /\/ics\/cpf\//i];

const CIVIL_CODE_WORK_ID = deterministicId(
  "work",
  "CN_NPC",
  "civil_code",
  "中华人民共和国民法典",
);
const COMPANY_LAW_WORK_ID = deterministicId(
  "work",
  "CN_NPC",
  "company_law",
  "中华人民共和国公司法",
);

const NPC_FIXTURE_PATHS = {
  robots: "data/fixtures/cn/npc/raw_robots.txt",
  parsedSample: "data/fixtures/cn/npc/parsed_civil_code_sample.json",
  civilDetail: "data/fixtures/cn/npc/raw_flfgDetails_civil_code.json",
  companyDetail: "data/fixtures/cn/npc/raw_flfgDetails_company_law_2023.json",
  companySearch: "data/fixtures/cn/npc/raw_search_company_law.json",
  civilDocx: "data/fixtures/cn/npc/raw_civil_code_20200528.docx",
} as const;

/**
 * Canonical mapping for flk.npc.gov.cn `sxx` legislative timeliness codes:
 *   1 = repealed (已废止)
 *   2 = amended (已修改)
 *   3 = in_force (有效)
 *   4 = not_yet_in_force (尚未生效)
 */
export function mapNpcSxxStatus(sxx: number): VersionStatus {
  switch (sxx) {
    case 1:
      return "repealed";
    case 2:
      return "amended";
    case 3:
      return "in_force";
    case 4:
      return "not_yet_in_force";
    default:
      return "unknown";
  }
}

export function isNpcHoneypotUrl(url: string): boolean {
  return FORBIDDEN_HONEYPOT_PATTERNS.some((re) => re.test(url));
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

function makeFixtureSnapshot(
  sourceId: string,
  provenance: CnProvenanceEntry,
  sha256: string,
): AcquisitionSnapshot {
  return {
    snapshot_id: deterministicId("snap", sourceId, provenance.file_path, sha256),
    source_id: sourceId,
    source_url: provenance.source_url,
    final_url: provenance.canonical_web_url,
    retrieved_at: provenance.retrieved_at,
    http_status: provenance.http_status,
    content_type: provenance.content_type,
    byte_length: provenance.byte_length,
    sha256,
    storage_ref: provenance.file_path,
    fixture_backed: true,
    rights_note: provenance.rights_note,
    license_url: "https://flk.npc.gov.cn/robots.txt",
  };
}

export class CnNpcAdapter implements SourceAdapter {
  public readonly sourceId = "CN_NPC";
  private readonly mode: CnAdapterMode;
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly officialAuthorizationGranted: boolean;
  private readonly authorizedEndpointUrl: string | null;
  private readonly sourceRecord: SourceRecord;
  private readonly provenanceMap: Map<string, CnProvenanceEntry>;
  private cachedFixtures: NpcFixtureRecordBundle[] | null = null;
  private lastRequestAt = 0;

  constructor(options: CnNpcAdapterOptions = {}) {
    this.mode = options.mode ?? "fixture";
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 12_000, 500), MAX_TIMEOUT_MS);
    this.minRequestIntervalMs = Math.max(options.minRequestIntervalMs ?? 500, 0);
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.officialAuthorizationGranted = options.officialAuthorizationGranted === true;

    const endpoint = options.authorizedEndpointUrl?.trim() ?? null;
    if (endpoint && isNpcHoneypotUrl(endpoint)) {
      throw new Error(
        `Refused forbidden honeypot URL for CN_NPC authorizedEndpointUrl: ${endpoint}`,
      );
    }
    this.authorizedEndpointUrl = endpoint;
    this.sourceRecord = loadCnSourceRecord(this.sourceId, this.workspaceRoot);
    this.provenanceMap = loadCnProvenanceMap(this.workspaceRoot);
  }

  private hasLiveAuthorization(): boolean {
    if (!this.officialAuthorizationGranted || !this.authorizedEndpointUrl) {
      return false;
    }
    try {
      const parsed = new URL(this.authorizedEndpointUrl);
      if (parsed.protocol !== "https:") return false;
      if (isNpcHoneypotUrl(parsed.href)) return false;
      return true;
    } catch {
      return false;
    }
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.sourceRecord);
  }

  public complianceGate(): ComplianceGateStatus {
    const authorized = this.hasLiveAuthorization();
    return {
      source_id: this.sourceId,
      gate: "restricted_by_robots_txt",
      live_requests_allowed: authorized,
      fixture_fallback_allowed: true,
      auth_configured: authorized,
      robots_txt_compliant: true,
      reason: authorized
        ? `Explicit official authorization configured for ${this.authorizedEndpointUrl}; unauthenticated scraping of flk.npc.gov.cn and honeypot paths (/ics/cpf/hlink123939) remain strictly prohibited.`
        : "https://flk.npc.gov.cn/robots.txt declares 'User-agent: * / Disallow: /' and '#禁止使用任何自动化工具、脚本、爬虫程序采集或复制网站数据', and root HTML embeds hidden honeypot /ics/cpf/hlink123939. Live automated crawling is strictly blocked; verified SHA-256 fixture contract mode is active.",
    };
  }

  private buildRobotsBlockWarnings(): string[] {
    return [
      CN_NPC_ROBOTS_BLOCK_WARNING,
      "https://flk.npc.gov.cn/robots.txt prohibits automated collection ('Disallow: /' and '#禁止使用任何自动化工具、脚本、爬虫程序采集或复制网站数据'). Configure officialAuthorizationGranted=true with an authorizedEndpointUrl, or use mode='fixture' for SHA-256-verified fixture contracts.",
    ];
  }

  private loadVerifiedFixtures(): NpcFixtureRecordBundle[] {
    if (this.cachedFixtures) {
      return this.cachedFixtures;
    }

    // Verify all 6 NPC fixtures against PROVENANCE.json SHA-256 digests
    readVerifiedFixture(this.workspaceRoot, NPC_FIXTURE_PATHS.robots, this.provenanceMap);
    const parsedFile = readVerifiedFixture(
      this.workspaceRoot,
      NPC_FIXTURE_PATHS.parsedSample,
      this.provenanceMap,
    );
    const civilDetailFile = readVerifiedFixture(
      this.workspaceRoot,
      NPC_FIXTURE_PATHS.civilDetail,
      this.provenanceMap,
    );
    const companyDetailFile = readVerifiedFixture(
      this.workspaceRoot,
      NPC_FIXTURE_PATHS.companyDetail,
      this.provenanceMap,
    );
    const companySearchFile = readVerifiedFixture(
      this.workspaceRoot,
      NPC_FIXTURE_PATHS.companySearch,
      this.provenanceMap,
    );
    const civilDocxFile = readVerifiedFixture(
      this.workspaceRoot,
      NPC_FIXTURE_PATHS.civilDocx,
      this.provenanceMap,
    );

    const parsedSample = JSON.parse(
      parsedFile.buffer.toString("utf8"),
    ) as NpcParsedSampleFile;
    const civilDetailRaw = JSON.parse(
      civilDetailFile.buffer.toString("utf8"),
    ) as NpcFlfgDetailsRaw;
    const companyDetailRaw = JSON.parse(
      companyDetailFile.buffer.toString("utf8"),
    ) as NpcFlfgDetailsRaw;
    const companySearchRaw = JSON.parse(
      companySearchFile.buffer.toString("utf8"),
    ) as NpcSearchListRaw;

    const parsedSnap = makeFixtureSnapshot(
      this.sourceId,
      parsedFile.provenance,
      parsedFile.sha256,
    );
    const civilDetailSnap = makeFixtureSnapshot(
      this.sourceId,
      civilDetailFile.provenance,
      civilDetailFile.sha256,
    );
    const civilDocxSnap = makeFixtureSnapshot(
      this.sourceId,
      civilDocxFile.provenance,
      civilDocxFile.sha256,
    );
    const companyDetailSnap = makeFixtureSnapshot(
      this.sourceId,
      companyDetailFile.provenance,
      companyDetailFile.sha256,
    );

    // ---------------------------------------------------------------------
    // Bundle 1: 《中华人民共和国民法典》 (Civil Code)
    // ---------------------------------------------------------------------
    const civil = parsedSample.primary_statute_sample;
    const civilBbbs = civilDetailRaw.data.bbbs || civil.bbbs;
    const civilUrl = `https://flk.npc.gov.cn/detail?id=${civilBbbs}`;

    const civilWork: LegalWork = {
      work_id: CIVIL_CODE_WORK_ID,
      jurisdiction_id: "cn-mainland",
      issuing_body: civilDetailRaw.data.zdjgName || civil.issuing_body_zdjgName,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `National People's Congress enactment ${civil.enactment_clause_from_docx}, SHA-256-verified fixture from flk.npc.gov.cn (robots_txt_restricted).`,
      publisher_identifiers: { bbbs: civilBbbs },
      canonical_title: civilDetailRaw.data.title || civil.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: civilUrl,
    };

    const civilVersionId = deterministicId("ver", CIVIL_CODE_WORK_ID, civilBbbs);
    const civilSxx = civilDetailRaw.data.sxx ?? civil.status_code_sxx;
    const civilVersion: LegalVersion = {
      version_id: civilVersionId,
      work_id: CIVIL_CODE_WORK_ID,
      version_label: "2020年通过现行有效版",
      publisher_version_id: civilBbbs,
      enacted_date: civilDetailRaw.data.gbrq || civil.promulgation_date_gbrq,
      published_date: civilDetailRaw.data.gbrq || civil.promulgation_date_gbrq,
      effective_from: civilDetailRaw.data.sxrq || civil.effective_date_sxrq,
      effective_to: null,
      decision_date: null,
      observed_at: civilDocxFile.provenance.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: mapNpcSxxStatus(civilSxx),
      status_source: `CN_NPC sxx=${civilSxx} (${civil.status_label})`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: civilDetailRaw.data.sxrq || civil.effective_date_sxrq,
        to: null,
        complete: true,
        note: "Original and sole enacted version of 《中华人民共和国民法典》.",
      },
    };

    const civilRenditionId = deterministicId("ren", civilVersionId, "zh-Hans");
    const civilRendition: LanguageRendition = {
      rendition_id: civilRenditionId,
      version_id: civilVersionId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: civilUrl,
      content_type:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };

    // Extract ALL 1,260 consecutive Civil Code articles directly from the SHA-256-verified DOCX
    const extractedCivilCode = extractCivilCode(civilDocxFile.buffer, {
      expectedSha256: CIVIL_CODE_DOCX_SHA256,
      requireExact1260: true,
    });

    const civilFragments: Fragment[] = extractedCivilCode.articles.map((art) => ({
      fragment_id: deterministicId("frag", civilRenditionId, art.anchor),
      rendition_id: civilRenditionId,
      version_id: civilVersionId,
      work_id: CIVIL_CODE_WORK_ID,
      anchor: art.anchor,
      parent_headings: art.parent_headings,
      sequence_index: art.sequence_index,
      original_text: art.original_text,
      normalized_text: normalizeLegalText(art.original_text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "extractCivilCodeFromDocx(raw_civil_code_20200528.docx)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: civilUrl,
      snapshot_hash: civilDocxFile.sha256,
      text_authority: "authoritative_text",
    }));

    const civilBundle: NpcFixtureRecordBundle = {
      work: civilWork,
      versions: [
        {
          version: civilVersion,
          rendition: civilRendition,
          fragments: civilFragments,
          snapshots: [civilDocxSnap, civilDetailSnap, parsedSnap],
        },
      ],
      supportedRange: civilVersion.supported_history_range,
    };

    // ---------------------------------------------------------------------
    // Bundle 2: 《中华人民共和国公司法》 (2013 / 2018 / 2023 lsyg history chain)
    // ---------------------------------------------------------------------
    const comp = parsedSample.multi_version_history_sample;
    const lsygList = companyDetailRaw.data.lsyg ?? comp.lsyg_chain_from_flfgDetails;
    const searchRowByBbbs = new Map(
      companySearchRaw.rows.map((r) => [r.bbbs, r]),
    );
    const parsedVersionByBbbs = new Map(
      comp.versions_from_search_list.map((v) => [v.bbbs, v]),
    );

    const compEffectiveTo: Record<string, string | null> = {
      "2c909fdd678bf17901678bf76abb070d": "2018-10-25",
      ff8080816f135f46016f1cc98ad81134: "2024-06-30",
      ff8081818c9108eb018cb6922f750c07: null,
    };

    const comp2023Bbbs = companyDetailRaw.data.bbbs || comp.current_bbbs;
    const compWork: LegalWork = {
      work_id: COMPANY_LAW_WORK_ID,
      jurisdiction_id: "cn-mainland",
      issuing_body:
        companyDetailRaw.data.zdjgName || "全国人民代表大会常务委员会",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "NPC Standing Committee statute with 3 verified lsyg versions (2013/2018/2023) from flk.npc.gov.cn (robots_txt_restricted).",
      publisher_identifiers: {
        bbbs_2023: "ff8081818c9108eb018cb6922f750c07",
        bbbs_2018: "ff8080816f135f46016f1cc98ad81134",
        bbbs_2013: "2c909fdd678bf17901678bf76abb070d",
      },
      canonical_title: companyDetailRaw.data.title || comp.statute_title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: `https://flk.npc.gov.cn/detail?id=${comp2023Bbbs}`,
    };

    const compSupportedRange = {
      from: "2014-03-01",
      to: null,
      complete: false,
      note: "Covers 2013 (effective 2014-03-01), 2018, and 2023 (effective 2024-07-01) lsyg revisions; pre-2013 Company Law revisions (1993/1999/2004/2005) are absent from flk.npc.gov.cn.",
    };

    const compVersions = [...lsygList]
      .sort((a, b) => a.gbrq.localeCompare(b.gbrq))
      .map((entry) => {
        const searchRow = searchRowByBbbs.get(entry.bbbs);
        const parsedRow = parsedVersionByBbbs.get(entry.bbbs);
        const sxx = searchRow?.sxx ?? parsedRow?.status_code_sxx ?? 3;
        const status = mapNpcSxxStatus(sxx);
        const statusLabel =
          parsedRow?.status_label ??
          (sxx === 3 ? "有效" : sxx === 2 ? "已修改" : sxx === 1 ? "已废止" : "尚未生效");
        const gbrq = searchRow?.gbrq ?? parsedRow?.promulgation_date_gbrq ?? entry.gbrq;
        const sxrq = searchRow?.sxrq ?? parsedRow?.effective_date_sxrq ?? entry.gbrq;
        const officialUrl = `https://flk.npc.gov.cn/detail?id=${entry.bbbs}`;
        const verId = deterministicId("ver", COMPANY_LAW_WORK_ID, entry.bbbs);
        const isLatest = sxx === 3 || entry.bbbs === comp2023Bbbs;

        const version: LegalVersion = {
          version_id: verId,
          work_id: COMPANY_LAW_WORK_ID,
          version_label: `${gbrq.slice(0, 4)}年版 (${statusLabel})`,
          publisher_version_id: entry.bbbs,
          enacted_date: gbrq,
          published_date: gbrq,
          effective_from: sxrq,
          effective_to: compEffectiveTo[entry.bbbs] ?? null,
          decision_date: null,
          observed_at: companyDetailFile.provenance.retrieved_at,
          temporal_granularity: "day",
          temporal_uncertainty:
            "Pre-2013 revisions (1993/1999/2004/2005) are not included in flk.npc.gov.cn lsyg history.",
          status,
          status_source: `CN_NPC sxx=${sxx} (${statusLabel})`,
          history_mode: "partial_revisions",
          is_latest_in_history: isLatest,
          supported_history_range: compSupportedRange,
        };

        const renId = deterministicId("ren", verId, "zh-Hans");
        const rendition: LanguageRendition = {
          rendition_id: renId,
          version_id: verId,
          language: "zh-Hans",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: officialUrl,
          content_type: "application/json",
        };

        const issuing =
          searchRow?.zdjgName ??
          parsedRow?.issuing_body_zdjgName ??
          compWork.issuing_body;
        const summaryText = `${compWork.canonical_title}（${issuing}，公布日期：${gbrq}，施行日期：${sxrq}，时效性：${statusLabel} [sxx=${sxx}]，版本标识：${entry.bbbs}）`;

        const fragment: Fragment = {
          fragment_id: deterministicId("frag", renId, "metadata"),
          rendition_id: renId,
          version_id: verId,
          work_id: COMPANY_LAW_WORK_ID,
          anchor: "metadata",
          parent_headings: [compWork.canonical_title],
          sequence_index: 0,
          original_text: summaryText,
          normalized_text: normalizeLegalText(summaryText),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method:
            "raw_flfgDetails_company_law_2023.json + raw_search_company_law.json (verified fixture)",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: officialUrl,
          snapshot_hash: companyDetailFile.sha256,
          text_authority: "publisher_summary",
        };

        return {
          version,
          rendition,
          fragments: [fragment],
          snapshots: [companyDetailSnap, parsedSnap],
        };
      });

    const companyBundle: NpcFixtureRecordBundle = {
      work: compWork,
      versions: compVersions,
      supportedRange: compSupportedRange,
    };

    this.cachedFixtures = [civilBundle, companyBundle];
    return this.cachedFixtures;
  }

  private async authorizedLiveFetchJson<T>(
    endpointUrl: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<{ data: T; sha256: string; httpStatus: number; retrievedAt: string; bytes: number }> {
    if (!this.hasLiveAuthorization()) {
      throw new Error(CN_NPC_ROBOTS_BLOCK_WARNING);
    }
    if (isNpcHoneypotUrl(endpointUrl)) {
      throw new Error(`Blocked forbidden CN_NPC honeypot path: ${endpointUrl}`);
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
    const response = await fetcher(endpointUrl, {
      ...init,
      headers: {
        "User-Agent": this.userAgent,
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
      signal: combinedSignal,
    });

    const buf = Buffer.from(await response.arrayBuffer());
    return {
      data: JSON.parse(buf.toString("utf8")) as T,
      sha256: sha256Hex(buf),
      httpStatus: response.status,
      retrievedAt: new Date().toISOString(),
      bytes: buf.byteLength,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];

    if (query.workspace_scope) filtersApplied.push("workspace_scope");
    if (query.jurisdictions?.length) filtersApplied.push("jurisdictions");
    if (query.document_kinds?.length) filtersApplied.push("document_kinds");
    if (query.languages?.length) filtersApplied.push("languages");
    if (query.as_of) filtersApplied.push("as_of");

    // Hard compliance gate: NEVER issue unauthorized HTTP requests in live mode!
    if (this.mode === "live" && !this.hasLiveAuthorization()) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: this.buildRobotsBlockWarnings(),
        fixture_backed: false,
      };
    }

    if (query.workspace_scope && query.workspace_scope !== "public") {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [
          `CN_NPC only serves public legislation; workspace_scope=${query.workspace_scope} has no matches.`,
        ],
        fixture_backed: !this.hasLiveAuthorization(),
      };
    }

    if (
      query.jurisdictions &&
      query.jurisdictions.length > 0 &&
      !query.jurisdictions.some((j) =>
        ["cn-mainland", "cn", "prc", "global-multi"].includes(j.toLowerCase()),
      )
    ) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [],
        fixture_backed: !this.hasLiveAuthorization(),
      };
    }

    if (
      query.document_kinds &&
      query.document_kinds.length > 0 &&
      !query.document_kinds.includes("statute")
    ) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [],
        fixture_backed: !this.hasLiveAuthorization(),
      };
    }

    if (
      query.languages &&
      query.languages.length > 0 &&
      !query.languages.some((l) => l.toLowerCase().startsWith("zh"))
    ) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings: [],
        fixture_backed: !this.hasLiveAuthorization(),
      };
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);

    // Authorized live endpoint path (only if explicitly authorized by caller)
    if ((this.mode === "live" || this.mode === "hybrid") && this.hasLiveAuthorization()) {
      try {
        const endpoint = new URL(
          "/law-search/search/list",
          this.authorizedEndpointUrl!,
        ).toString();
        const res = await this.authorizedLiveFetchJson<NpcSearchListRaw>(
          endpoint,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              searchRange: 1,
              sxrq: [],
              gbrq: [],
              searchType: 2,
              sxx: [],
              gbrqYear: [],
              flfgCodeId: [],
              zdjgCodeId: [],
              searchContent: query.query,
              orderByParam: { order: "-1", sort: "" },
              pageNum: 1,
              pageSize: limit,
            }),
          },
          signal,
        );
        const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
        const items: AdapterSearchItem[] = rows.slice(0, limit).map((row, idx) => {
          const cleanTitle = row.title.replace(/<[^>]+>/g, "").trim();
          const url = `https://flk.npc.gov.cn/detail?id=${row.bbbs}`;
          const workId = deterministicId("work", this.sourceId, cleanTitle);
          const versionId = deterministicId("ver", workId, row.bbbs);
          const renditionId = deterministicId("ren", versionId, "zh-Hans");
          const status = mapNpcSxxStatus(row.sxx);
          const text = `${cleanTitle}（${row.zdjgName}，公布日期：${row.gbrq}，施行日期：${row.sxrq}，sxx=${row.sxx}）`;
          const work: LegalWork = {
            work_id: workId,
            jurisdiction_id: "cn-mainland",
            issuing_body: row.zdjgName,
            document_kind: "statute",
            authority_level: "primary_legislation",
            authority_evidence: `Authorized CN_NPC endpoint query (${this.authorizedEndpointUrl}).`,
            publisher_identifiers: { bbbs: row.bbbs },
            canonical_title: cleanTitle,
            original_language: "zh-Hans",
            workspace_scope: "public",
            source_id: this.sourceId,
            official_url: url,
          };
          const version: LegalVersion = {
            version_id: versionId,
            work_id: workId,
            version_label: `${row.gbrq.slice(0, 4)}年版`,
            publisher_version_id: row.bbbs,
            enacted_date: row.gbrq,
            published_date: row.gbrq,
            effective_from: row.sxrq,
            effective_to: null,
            decision_date: null,
            observed_at: res.retrievedAt,
            temporal_granularity: "day",
            temporal_uncertainty: null,
            status,
            status_source: `CN_NPC sxx=${row.sxx}`,
            history_mode: "partial_revisions",
            is_latest_in_history: status === "in_force",
            supported_history_range: {
              from: row.sxrq,
              to: null,
              complete: false,
              note: "Metadata search result; fetch flfgDetails for full lsyg chain.",
            },
          };
          const rendition: LanguageRendition = {
            rendition_id: renditionId,
            version_id: versionId,
            language: "zh-Hans",
            rendition_kind: "original_authoritative",
            source_rendition_id: null,
            official_url: url,
            content_type: "application/json",
          };
          const fragment: Fragment = {
            fragment_id: deterministicId("frag", renditionId, "metadata"),
            rendition_id: renditionId,
            version_id: versionId,
            work_id: workId,
            anchor: "metadata",
            parent_headings: [cleanTitle],
            sequence_index: 0,
            original_text: text,
            normalized_text: normalizeLegalText(text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "authorized_npc_live_search_list",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: url,
            snapshot_hash: res.sha256,
            text_authority: "publisher_summary",
          };
          const snapshot: AcquisitionSnapshot = {
            snapshot_id: deterministicId("snap", this.sourceId, endpoint, res.sha256),
            source_id: this.sourceId,
            source_url: endpoint,
            final_url: endpoint,
            retrieved_at: res.retrievedAt,
            http_status: res.httpStatus,
            content_type: "application/json",
            byte_length: res.bytes,
            sha256: res.sha256,
            storage_ref: `live:${endpoint}`,
            fixture_backed: false,
            rights_note: "Authorized endpoint retrieval.",
            license_url: "https://flk.npc.gov.cn/robots.txt",
          };
          return {
            work,
            version,
            rendition,
            fragment,
            snapshot,
            score: Math.max(1, 10 - idx),
            snippet: text,
            temporal_caveat: null,
          };
        });
        return {
          source_id: this.sourceId,
          items,
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings: [CN_NPC_ELECTRONIC_TEXT_DISCLAIMER],
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: filtersApplied,
            filters_unsupported: filtersUnsupported,
            warnings: [
              `Authorized CN_NPC live search failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
          };
        }
      }
    }

    // Fixture / hybrid (unauthorized) path — strictly SHA-256-verified fixtures, zero live HTTP calls
    const warnings: string[] = [CN_NPC_ELECTRONIC_TEXT_DISCLAIMER];
    if (this.mode === "hybrid" && !this.hasLiveAuthorization()) {
      warnings.unshift(CN_NPC_ROBOTS_BLOCK_WARNING);
    }

    const bundles = this.loadVerifiedFixtures();
    const qNorm = normalizeLegalText(query.query).toLowerCase();
    const terms = qNorm.split(/\s+/).filter(Boolean);
    const requestedArticleMatch =
      /(?:第\s*([零〇一二两兩三四五六七八九十百千万萬\d]+)\s*[条條]|(?:art\.?|article)\s*(\d+))/i.exec(
        qNorm,
      );
    const requestedArticleNum = requestedArticleMatch
      ? chineseNumeralToInt(requestedArticleMatch[1] ?? requestedArticleMatch[2] ?? "")
      : null;
    const items: AdapterSearchItem[] = [];

    for (const bundle of bundles) {
      let candidateVersions = bundle.versions;
      if (query.as_of) {
        if (!isIsoDate(query.as_of)) {
          if (!filtersUnsupported.some((f) => f.filter === "as_of")) {
            filtersUnsupported.push({
              filter: "as_of",
              value: query.as_of,
              reason: "as_of must be an ISO YYYY-MM-DD date",
            });
          }
        } else {
          candidateVersions = bundle.versions.filter((v) =>
            isDateWithinWindow(
              query.as_of!,
              v.version.effective_from,
              v.version.effective_to,
            ),
          );
        }
      } else {
        // Prefer latest in-force version when as_of is not specified
        const latest = bundle.versions.filter((v) => v.version.is_latest_in_history);
        if (latest.length > 0) candidateVersions = latest;
      }

      for (const verEntry of candidateVersions) {
        const primarySnap = verEntry.snapshots[0]!;
        for (const frag of verEntry.fragments) {
          const titleNorm = bundle.work.canonical_title.toLowerCase();
          const headingsNorm = frag.parent_headings.join(" ").toLowerCase();
          const bodyNorm = frag.normalized_text.toLowerCase();
          const anchorNorm = frag.anchor.toLowerCase();
          const hay = `${titleNorm} ${anchorNorm} ${headingsNorm} ${bodyNorm}`;

          let score = 0;
          if (requestedArticleNum !== null) {
            const fragArtNum = chineseNumeralToInt(frag.anchor);
            if (fragArtNum === requestedArticleNum) {
              score += 25;
            }
          }
          if (qNorm && bodyNorm.includes(qNorm)) score += 12;
          else if (qNorm && hay.includes(qNorm)) score += 8;

          for (const term of terms) {
            if (bodyNorm.includes(term)) score += 5;
            else if (headingsNorm.includes(term) || anchorNorm.includes(term)) score += 4;
            else if (titleNorm.includes(term)) score += 2;
          }
          if (score > 0 || qNorm.length === 0) {
            items.push({
              work: bundle.work,
              version: verEntry.version,
              rendition: verEntry.rendition,
              fragment: frag,
              snapshot: primarySnap,
              score: score || 1,
              snippet: frag.original_text.slice(0, 180),
              temporal_caveat: verEntry.version.is_latest_in_history
                ? null
                : `Historical amended version (bbbs=${verEntry.version.publisher_version_id}, ${verEntry.version.effective_from}..${verEntry.version.effective_to}).`,
            });
          }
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

  public async fetch(
    request: AdapterFetchRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    if (this.mode === "live" && !this.hasLiveAuthorization()) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: this.buildRobotsBlockWarnings(),
        fixture_backed: false,
      };
    }

    const warnings: string[] = [CN_NPC_ELECTRONIC_TEXT_DISCLAIMER];
    if (this.mode === "hybrid" && !this.hasLiveAuthorization()) {
      warnings.unshift(CN_NPC_ROBOTS_BLOCK_WARNING);
    }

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
          `CN_NPC only serves public legislation; workspace_scope=${request.workspace_scope} not found.`,
        ],
        fixture_backed: true,
      };
    }

    const bundles = this.loadVerifiedFixtures();
    const pubId = request.publisher_identifier?.trim();
    const bbbsMatch = pubId
      ? /(?:id=|bbbs=)?([0-9a-f]{32})/i.exec(pubId)?.[1] ?? pubId
      : null;

    let matchedBundle: NpcFixtureRecordBundle | undefined;
    let matchedVersionEntry: NpcFixtureRecordBundle["versions"][number] | undefined;

    for (const b of bundles) {
      if (bbbsMatch) {
        const vByBbbs = b.versions.find(
          (v) => v.version.publisher_version_id === bbbsMatch,
        );
        if (vByBbbs) {
          matchedBundle = b;
          matchedVersionEntry = vByBbbs;
          break;
        }
      }
      if (request.version_id) {
        const vById = b.versions.find(
          (v) => v.version.version_id === request.version_id,
        );
        if (vById) {
          matchedBundle = b;
          matchedVersionEntry = vById;
          break;
        }
      }
      if (
        request.work_id &&
        (b.work.work_id === request.work_id ||
          b.work.canonical_title === request.work_id ||
          b.work.canonical_title.includes(request.work_id))
      ) {
        matchedBundle = b;
        break;
      }
    }

    if (!matchedBundle) {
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
          `No verified CN_NPC fixture matched work_id=${request.work_id ?? ""} publisher_identifier=${request.publisher_identifier ?? ""}.`,
        ],
        fixture_backed: true,
      };
    }

    if (request.as_of) {
      if (!isIsoDate(request.as_of)) {
        warnings.push(`Invalid as_of date format: ${request.as_of}; expected YYYY-MM-DD.`);
        return {
          source_id: this.sourceId,
          found: false,
          work: matchedBundle.work,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings,
          fixture_backed: true,
        };
      }
      matchedVersionEntry = matchedBundle.versions.find((v) =>
        isDateWithinWindow(
          request.as_of!,
          v.version.effective_from,
          v.version.effective_to,
        ),
      );
      if (!matchedVersionEntry) {
        warnings.push(
          `No CN_NPC version of 《${matchedBundle.work.canonical_title}》 covers as_of=${request.as_of} (supported range starts ${matchedBundle.supportedRange.from ?? "unknown"}).`,
        );
        return {
          source_id: this.sourceId,
          found: false,
          work: matchedBundle.work,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings,
          fixture_backed: true,
        };
      }
    } else if (!matchedVersionEntry) {
      matchedVersionEntry =
        matchedBundle.versions.find((v) => v.version.is_latest_in_history) ??
        matchedBundle.versions[matchedBundle.versions.length - 1];
    }

    if (!matchedVersionEntry) {
      return {
        source_id: this.sourceId,
        found: false,
        work: matchedBundle.work,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: true,
      };
    }

    const requestedAnchorKey = request.anchor
      ? canonicalizeAnchorKey(request.anchor)
      : null;
    const fragments = request.anchor
      ? matchedVersionEntry.fragments.filter(
          (f) =>
            f.anchor === request.anchor ||
            normalizeLegalText(f.anchor) === normalizeLegalText(request.anchor!) ||
            (requestedAnchorKey !== null &&
              requestedAnchorKey.length > 0 &&
              canonicalizeAnchorKey(f.anchor) === requestedAnchorKey),
        )
      : matchedVersionEntry.fragments;

    return {
      source_id: this.sourceId,
      found: true,
      work: matchedBundle.work,
      version: matchedVersionEntry.version,
      renditions: [matchedVersionEntry.rendition],
      fragments,
      snapshots: matchedVersionEntry.snapshots,
      warnings,
      fixture_backed: true,
    };
  }

  public async history(
    request: AdapterHistoryRequest,
    _signal?: AbortSignal,
  ): Promise<AdapterHistoryResult> {
    if (this.mode === "live" && !this.hasLiveAuthorization()) {
      return {
        source_id: this.sourceId,
        work_id: request.work_id,
        history_mode: "partial_revisions",
        supported_range: {
          from: null,
          to: null,
          complete: false,
          note: "Blocked by robots.txt policy in unauthorized live mode.",
        },
        unsupported_date_requested: Boolean(request.requested_date),
        versions: [],
        caveats: this.buildRobotsBlockWarnings(),
        fixture_backed: false,
      };
    }

    const caveats: string[] = [CN_NPC_ELECTRONIC_TEXT_DISCLAIMER];
    if (this.mode === "hybrid" && !this.hasLiveAuthorization()) {
      caveats.unshift(CN_NPC_ROBOTS_BLOCK_WARNING);
    }

    const bundles = this.loadVerifiedFixtures();
    const pubId = request.publisher_identifier?.trim();
    const bbbsMatch = pubId
      ? /(?:id=|bbbs=)?([0-9a-f]{32})/i.exec(pubId)?.[1] ?? pubId
      : null;

    const matched = bundles.find(
      (b) =>
        b.work.work_id === request.work_id ||
        b.work.canonical_title === request.work_id ||
        b.work.canonical_title.includes(request.work_id) ||
        (bbbsMatch !== null &&
          b.versions.some((v) => v.version.publisher_version_id === bbbsMatch)),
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
          note: "Work not present in local verified CN_NPC fixtures.",
        },
        unsupported_date_requested: Boolean(request.requested_date),
        versions: [],
        caveats,
        fixture_backed: true,
      };
    }

    const versions = matched.versions.map((v) => v.version);
    const earliest = matched.supportedRange.from;
    let unsupportedDate = false;
    if (request.requested_date) {
      if (!isIsoDate(request.requested_date)) {
        unsupportedDate = true;
        caveats.push(
          `Requested date '${request.requested_date}' is not a valid ISO YYYY-MM-DD date.`,
        );
      } else if (!earliest || request.requested_date < earliest) {
        unsupportedDate = true;
        caveats.push(
          `Requested date ${request.requested_date} predates earliest recorded CN_NPC lsyg version (${earliest ?? "unknown"}) for 《${matched.work.canonical_title}》.`,
        );
      }
    }

    if (!matched.supportedRange.complete) {
      caveats.push(matched.supportedRange.note);
    }

    return {
      source_id: this.sourceId,
      work_id: matched.work.work_id,
      history_mode: "partial_revisions",
      supported_range: matched.supportedRange,
      unsupported_date_requested: unsupportedDate,
      versions,
      caveats,
      fixture_backed: true,
    };
  }

  public async healthCheck(_signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "live" && !this.hasLiveAuthorization()) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.sourceRecord.lifecycle_status,
        operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
        status: "blocked",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `${CN_NPC_ROBOTS_BLOCK_WARNING}. No unauthorized HTTP request was sent to flk.npc.gov.cn.`,
      };
    }

    const t0 = Date.now();
    const bundles = this.loadVerifiedFixtures();
    return {
      source_id: this.sourceId,
      lifecycle_status: this.sourceRecord.lifecycle_status,
      operational_ingestion_gate: this.sourceRecord.operational_ingestion_gate,
      status: this.hasLiveAuthorization() ? "healthy" : "fixture_only",
      checked_at: checkedAt,
      latency_ms: Date.now() - t0,
      detail: this.hasLiveAuthorization()
        ? `Authorized endpoint configured (${this.authorizedEndpointUrl}) with ${bundles.length} verified fallback fixtures.`
        : `robots.txt Disallow: / policy enforced (0 live requests to flk.npc.gov.cn); serving ${bundles.length} SHA-256-verified statute bundles (Civil Code + Company Law 2013/2018/2023) in fixture contract mode.`,
    };
  }
}
