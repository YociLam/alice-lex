import type { SourceAdapter } from "../../contracts/index.js";
import { ArInfolegAdapter } from "./ar-infoleg-adapter.js";
import { AuFrlAdapter } from "./au-frl-adapter.js";
import { BrLexmlAdapter } from "./br-lexml-adapter.js";
import { ClLeyChileAdapter } from "./cl-leychile-adapter.js";
import { IlKnessetAdapter } from "./il-knesset-adapter.js";
import { InIndiaCodeAdapter } from "./in-indiacode-adapter.js";
import { KrMolegAdapter } from "./kr-moleg-adapter.js";
import { MxDiputadosAdapter } from "./mx-diputados-adapter.js";
import { NgPlacAdapter } from "./ng-plac-adapter.js";
import type { RegionalWave2AdapterOptions } from "./regional-wave2-fixtures.js";

export * from "./regional-fixtures.js";
// Export unique Regional Wave 2 helpers explicitly to avoid barrel collisions
// with symbols already re-exported from regional-fixtures.ts (e.g. abortableSleep, PolitePacer).
export {
  ComplianceGuardError,
  REGIONAL_WAVE2_FIXTURES_RELATIVE_DIR,
  decodeBytesWithCharset,
  decodeHtmlEntities,
  extractHttpUrls,
  loadRegionalWave2Fixture,
  loadRegionalWave2Provenance,
  resolveRegionalWave2FixturesDir,
  stripHtmlTags,
  throwIfAborted,
  verifyAllRegionalWave2Fixtures,
  type LoadedRegionalWave2Fixture,
  type RegionalWave2AdapterOptions,
  type RegionalWave2FixtureVerification,
  type RegionalWave2ProvenanceEntry,
  type RegionalWave2ProvenanceManifest,
} from "./regional-wave2-fixtures.js";

export * from "./au-frl-adapter.js";
export * from "./in-indiacode-adapter.js";
export * from "./br-lexml-adapter.js";
export * from "./cl-leychile-adapter.js";
export * from "./kr-moleg-adapter.js";
export * from "./mx-diputados-adapter.js";
export * from "./ar-infoleg-adapter.js";
export * from "./il-knesset-adapter.js";
export * from "./ng-plac-adapter.js";

export const REGIONAL_SOURCE_IDS = [
  "AU_FRL",
  "IN_INDIACODE",
  "BR_PLANALTO_LEXML",
  "CL_BCN_LEYCHILE",
  "KR_MOLEG_KLRI",
  "MX_DIPUTADOS_DOF",
  "AR_INFOLEG",
  "IL_KNESSET_NLD",
  "NG_PLAC_GAZETTES",
] as const;

export type RegionalSourceId = (typeof REGIONAL_SOURCE_IDS)[number];

export interface RegionalAdapterSuite {
  AU_FRL: AuFrlAdapter;
  IN_INDIACODE: InIndiaCodeAdapter;
  BR_PLANALTO_LEXML: BrLexmlAdapter;
  CL_BCN_LEYCHILE: ClLeyChileAdapter;
  KR_MOLEG_KLRI: KrMolegAdapter;
  MX_DIPUTADOS_DOF: MxDiputadosAdapter;
  AR_INFOLEG: ArInfolegAdapter;
  IL_KNESSET_NLD: IlKnessetAdapter;
  NG_PLAC_GAZETTES: NgPlacAdapter;
  all: SourceAdapter[];
  bySourceId: Record<RegionalSourceId, SourceAdapter>;
}

/**
 * Factory creating all 9 verified global regional source adapters
 * (5 T100 Wave 1 + 4 T120 Wave 2: MX, AR, IL, NG), defaulting to offline fixture mode.
 */
export function createRegionalAdapters(
  options: RegionalWave2AdapterOptions = {},
): RegionalAdapterSuite {
  const AU_FRL = new AuFrlAdapter(options);
  const IN_INDIACODE = new InIndiaCodeAdapter(options);
  const BR_PLANALTO_LEXML = new BrLexmlAdapter(options);
  const CL_BCN_LEYCHILE = new ClLeyChileAdapter(options);
  const KR_MOLEG_KLRI = new KrMolegAdapter(options);
  const MX_DIPUTADOS_DOF = new MxDiputadosAdapter(options);
  const AR_INFOLEG = new ArInfolegAdapter(options);
  const IL_KNESSET_NLD = new IlKnessetAdapter(options);
  const NG_PLAC_GAZETTES = new NgPlacAdapter(options);

  return {
    AU_FRL,
    IN_INDIACODE,
    BR_PLANALTO_LEXML,
    CL_BCN_LEYCHILE,
    KR_MOLEG_KLRI,
    MX_DIPUTADOS_DOF,
    AR_INFOLEG,
    IL_KNESSET_NLD,
    NG_PLAC_GAZETTES,
    all: [
      AU_FRL,
      IN_INDIACODE,
      BR_PLANALTO_LEXML,
      CL_BCN_LEYCHILE,
      KR_MOLEG_KLRI,
      MX_DIPUTADOS_DOF,
      AR_INFOLEG,
      IL_KNESSET_NLD,
      NG_PLAC_GAZETTES,
    ],
    bySourceId: {
      AU_FRL,
      IN_INDIACODE,
      BR_PLANALTO_LEXML,
      CL_BCN_LEYCHILE,
      KR_MOLEG_KLRI,
      MX_DIPUTADOS_DOF,
      AR_INFOLEG,
      IL_KNESSET_NLD,
      NG_PLAC_GAZETTES,
    },
  };
}
