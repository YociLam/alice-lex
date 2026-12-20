import type { SourceAdapter } from "../../contracts/index.js";
import {
  CIVIL_CODE_DOCX_SHA256,
  CIVIL_CODE_EXPECTED_ARTICLE_COUNT,
  type CivilCodeArticle,
  type CivilCodeExtractionResult,
  type CivilCodeStructuralMarkers,
  DEFAULT_CIVIL_CODE_DOCX_RELPATH,
  type ExtractCivilCodeFromDocxOptions,
  type ExtractCivilCodeOptions,
  chineseNumeralToInt,
  extractCivilCode,
  extractCivilCodeFromDocx,
  extractDocumentXmlFromDocx,
  extractDocxBodyParagraphs,
} from "./civil-code-docx.js";
import {
  CN_GOV_POLICY_URL_ORDER_6,
  CN_GOV_POLICY_URL_ORDER_812,
  CN_LAW_CORPUS_SECONDARY_CAVEAT,
  CN_SPC_INTERPRETATION_URL_2020_17,
  CnGovPolicyAdapter,
  type CnGovPolicyAdapterOptions,
  CnLawCorpusAdapter,
  type CnLawCorpusAdapterOptions,
  type CnLawCorpusArticleJson,
  type CnLawCorpusIndexEntry,
  type CnLawCorpusLawJson,
  CnSpcInterpretationsAdapter,
  type CnSpcInterpretationsAdapterOptions,
  DEFAULT_CN_LAW_CORPUS_BASE_URL,
  GOV_CN_DISALLOWED_PREFIXES,
  type GovCnFixtureDocument,
  type GovCnInstrumentTier,
  type GovCnParsedArticle,
  type GovCnParsedRegulation,
  type GovCnPublicationMeta,
  type SpcInterpretationArticle,
  type SpcInterpretationFixtureDocument,
  type SpcInterpretationMeta,
  type SpcParsedInterpretation,
  type SpcRepublishedInstrument,
  extractSpcRepublishedInstruments,
  isGovCnUrlAllowedByRobots,
  parseGovCnRegulationHtml,
  parseSpcInterpretationHtml,
} from "./cn-gov-spc-publications-adapter.js";
import {
  type CnAdapterMode,
  type CnMojAdapterOptions,
  CnMojRegulationsAdapter,
  MOJ_REPEALED_CATALOG_CAVEAT,
  type MojParsedArticle,
  type MojParsedDetail,
  type MojSearchHitEntry,
  type MojTimelineEntry,
  extractMojSearchCandidates,
  parseMojDetailHtml,
  parseMojSearchHtml,
  validateMojSearchHit,
} from "./cn-moj-adapter.js";
import {
  CN_NPC_ELECTRONIC_TEXT_DISCLAIMER,
  CN_NPC_ROBOTS_BLOCK_WARNING,
  CnNpcAdapter,
  type CnNpcAdapterOptions,
  isNpcHoneypotUrl,
  mapNpcSxxStatus,
} from "./cn-npc-adapter.js";
import {
  type CnSpcAdapterOptions,
  CnSpcCaseLibraryAdapter,
  CnSpcGuidingCasesAdapter,
  SPC_CASE_LIBRARY_BLOCKED_WARNING,
  SPC_GUIDING_CASES_COVERAGE_CAVEAT,
  type SpcGuidingCaseListEntry,
  type SpcParsedGuidingCase,
  type SpcParsedSupersessionNotice,
  type SpcProceduralStage,
  parseSpcGuidingCaseHtml,
  parseSpcGuidingCaseListHtml,
  parseSpcSupersessionNoticeHtml,
} from "./cn-spc-adapter.js";

export {
  CIVIL_CODE_DOCX_SHA256,
  CIVIL_CODE_EXPECTED_ARTICLE_COUNT,
  DEFAULT_CIVIL_CODE_DOCX_RELPATH,
  chineseNumeralToInt,
  extractCivilCode,
  extractCivilCodeFromDocx,
  extractDocumentXmlFromDocx,
  extractDocxBodyParagraphs,
  CN_GOV_POLICY_URL_ORDER_6,
  CN_GOV_POLICY_URL_ORDER_812,
  CN_LAW_CORPUS_SECONDARY_CAVEAT,
  CN_SPC_INTERPRETATION_URL_2020_17,
  DEFAULT_CN_LAW_CORPUS_BASE_URL,
  GOV_CN_DISALLOWED_PREFIXES,
  CnGovPolicyAdapter,
  CnLawCorpusAdapter,
  CnSpcInterpretationsAdapter,
  extractSpcRepublishedInstruments,
  isGovCnUrlAllowedByRobots,
  parseGovCnRegulationHtml,
  parseSpcInterpretationHtml,
  CnMojRegulationsAdapter,
  CnNpcAdapter,
  CnSpcCaseLibraryAdapter,
  CnSpcGuidingCasesAdapter,
  MOJ_REPEALED_CATALOG_CAVEAT,
  CN_NPC_ROBOTS_BLOCK_WARNING,
  CN_NPC_ELECTRONIC_TEXT_DISCLAIMER,
  SPC_CASE_LIBRARY_BLOCKED_WARNING,
  SPC_GUIDING_CASES_COVERAGE_CAVEAT,
  extractMojSearchCandidates,
  parseMojDetailHtml,
  parseMojSearchHtml,
  validateMojSearchHit,
  mapNpcSxxStatus,
  isNpcHoneypotUrl,
  parseSpcGuidingCaseHtml,
  parseSpcSupersessionNoticeHtml,
  parseSpcGuidingCaseListHtml,
};

export type {
  CivilCodeArticle,
  CivilCodeExtractionResult,
  CivilCodeStructuralMarkers,
  ExtractCivilCodeFromDocxOptions,
  ExtractCivilCodeOptions,
  CnGovPolicyAdapterOptions,
  CnLawCorpusAdapterOptions,
  CnLawCorpusArticleJson,
  CnLawCorpusIndexEntry,
  CnLawCorpusLawJson,
  CnSpcInterpretationsAdapterOptions,
  GovCnFixtureDocument,
  GovCnInstrumentTier,
  GovCnParsedArticle,
  GovCnParsedRegulation,
  GovCnPublicationMeta,
  SpcInterpretationArticle,
  SpcInterpretationFixtureDocument,
  SpcInterpretationMeta,
  SpcParsedInterpretation,
  SpcRepublishedInstrument,
  CnAdapterMode,
  CnMojAdapterOptions,
  CnNpcAdapterOptions,
  CnSpcAdapterOptions,
  MojTimelineEntry,
  MojParsedArticle,
  MojParsedDetail,
  MojSearchHitEntry,
  SpcProceduralStage,
  SpcParsedGuidingCase,
  SpcParsedSupersessionNotice,
  SpcGuidingCaseListEntry,
};

export const CN_SOURCE_IDS = [
  "CN_MOJ_REGULATIONS",
  "CN_NPC",
  "CN_SPC_CASE_LIBRARY",
  "CN_SPC_GUIDING_CASES",
  "CN_GOV_POLICY",
  "CN_SPC_INTERPRETATIONS",
  "CN_LAW_CORPUS",
] as const;

export type CnSourceId = (typeof CN_SOURCE_IDS)[number];

export interface MainlandChinaAdaptersOptions {
  mode?: CnAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  userAgent?: string;
  fetchImpl?: typeof globalThis.fetch;
  npcOfficialAuthorizationGranted?: boolean;
  npcAuthorizedEndpointUrl?: string;
  lawCorpusBaseUrl?: string;
  lawCorpusExpectedIndexSha256?: string;
}

export interface MainlandChinaAdaptersBundle {
  moj: CnMojRegulationsAdapter;
  npc: CnNpcAdapter;
  spcCaseLibrary: CnSpcCaseLibraryAdapter;
  spcGuidingCases: CnSpcGuidingCasesAdapter;
  govPolicy: CnGovPolicyAdapter;
  spcInterpretations: CnSpcInterpretationsAdapter;
  lawCorpus: CnLawCorpusAdapter;
  all: SourceAdapter[];
  bySourceId: Record<string, SourceAdapter>;
}

/**
 * Factory creating all 7 Mainland China SourceAdapters
 * (CN_MOJ_REGULATIONS, CN_NPC, CN_SPC_CASE_LIBRARY, CN_SPC_GUIDING_CASES,
 * CN_GOV_POLICY, CN_SPC_INTERPRETATIONS, CN_LAW_CORPUS).
 */
export function createMainlandChinaAdapters(
  options: MainlandChinaAdaptersOptions = {},
): MainlandChinaAdaptersBundle {
  const shared = {
    mode: options.mode ?? "fixture",
    workspaceRoot: options.workspaceRoot,
    timeoutMs: options.timeoutMs,
    minRequestIntervalMs: options.minRequestIntervalMs,
    userAgent: options.userAgent,
    fetchImpl: options.fetchImpl,
  };

  const moj = new CnMojRegulationsAdapter(shared);
  const npc = new CnNpcAdapter({
    ...shared,
    officialAuthorizationGranted: options.npcOfficialAuthorizationGranted,
    authorizedEndpointUrl: options.npcAuthorizedEndpointUrl,
  });
  const spcCaseLibrary = new CnSpcCaseLibraryAdapter(shared);
  const spcGuidingCases = new CnSpcGuidingCasesAdapter(shared);
  const govPolicy = new CnGovPolicyAdapter(shared);
  const spcInterpretations = new CnSpcInterpretationsAdapter(shared);
  const lawCorpus = new CnLawCorpusAdapter({
    ...shared,
    baseUrl: options.lawCorpusBaseUrl,
    expectedIndexSha256: options.lawCorpusExpectedIndexSha256,
  });

  const all: SourceAdapter[] = [
    moj,
    npc,
    spcCaseLibrary,
    spcGuidingCases,
    govPolicy,
    spcInterpretations,
    lawCorpus,
  ];
  const bySourceId: Record<string, SourceAdapter> = {
    [moj.sourceId]: moj,
    [npc.sourceId]: npc,
    [spcCaseLibrary.sourceId]: spcCaseLibrary,
    [spcGuidingCases.sourceId]: spcGuidingCases,
    [govPolicy.sourceId]: govPolicy,
    [spcInterpretations.sourceId]: spcInterpretations,
    [lawCorpus.sourceId]: lawCorpus,
  };

  return {
    moj,
    npc,
    spcCaseLibrary,
    spcGuidingCases,
    govPolicy,
    spcInterpretations,
    lawCorpus,
    all,
    bySourceId,
  };
}
