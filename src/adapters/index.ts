import path from "node:path";
import type { SourceAdapter } from "../contracts/index.js";
import {
  type CnAdapterMode,
  type MainlandChinaAdaptersBundle,
  createMainlandChinaAdapters,
} from "./cn/index.js";
import {
  type GlobalAdapterSuite,
  type GlobalLexifinaAdapterOptions,
  createGlobalAdapters,
} from "./global/index.js";
import {
  type RegionalAdapterSuite,
  createRegionalAdapters,
} from "./regional/index.js";

export * from "./cn/index.js";
export * from "./global/index.js";
export {
  ArInfolegAdapter,
  AuFrlAdapter,
  BrLexmlAdapter,
  ClLeyChileAdapter,
  ComplianceGuardError,
  IlKnessetAdapter,
  InIndiaCodeAdapter,
  KrMolegAdapter,
  MxDiputadosAdapter,
  NgPlacAdapter,
  REGIONAL_SOURCE_IDS,
  createRegionalAdapters,
  loadRegionalFixture,
  loadRegionalWave2Fixture,
  verifyAllRegionalFixtures,
  verifyAllRegionalWave2Fixtures,
  type RegionalAdapterSuite,
  type RegionalSourceId,
} from "./regional/index.js";

export type UnifiedAdapterMode = CnAdapterMode;

export interface AllAdaptersOptions {
  mode?: UnifiedAdapterMode;
  workspaceRoot?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof globalThis.fetch;
  npcOfficialAuthorizationGranted?: boolean;
  npcAuthorizedEndpointUrl?: string;
  lexifina?: Partial<GlobalLexifinaAdapterOptions>;
}

export interface AllAdaptersBundle {
  cn: MainlandChinaAdaptersBundle;
  global: GlobalAdapterSuite;
  regional: RegionalAdapterSuite;
  all: SourceAdapter[];
  bySourceId: Record<string, SourceAdapter>;
}

/**
 * Unified factory instantiating all 30 implemented SourceAdapters
 * (7 CN + 14 Global [incl. US_ECFR & GLOBAL_LEXIFINA] + 9 Regional verified source families).
 */
export function createAllAdapters(
  options: AllAdaptersOptions = {},
): AllAdaptersBundle {
  const mode = options.mode ?? "fixture";
  const registryPath = options.workspaceRoot
    ? path.join(options.workspaceRoot, "data/registry/source_capability_matrix.json")
    : undefined;
  const cn = createMainlandChinaAdapters({
    mode,
    workspaceRoot: options.workspaceRoot,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    npcOfficialAuthorizationGranted: options.npcOfficialAuthorizationGranted,
    npcAuthorizedEndpointUrl: options.npcAuthorizedEndpointUrl,
  });
  const globalSuite = createGlobalAdapters({
    mode,
    timeoutMs: options.timeoutMs,
    env: options.env,
    fetchFn: options.fetchImpl,
    registryPath,
    lexifina: options.lexifina,
  });
  const regional = createRegionalAdapters({
    mode,
    repoRoot: options.workspaceRoot,
    timeoutMs: options.timeoutMs,
    env: options.env,
    fetchFn: options.fetchImpl,
    registryPath,
  });

  const all: SourceAdapter[] = [...cn.all, ...globalSuite.all, ...regional.all];
  const bySourceId: Record<string, SourceAdapter> = {};
  for (const adapter of all) {
    bySourceId[adapter.sourceId] = adapter;
  }

  return {
    cn,
    global: globalSuite,
    regional,
    all,
    bySourceId,
  };
}
