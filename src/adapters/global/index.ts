import type { SourceAdapter } from "../../contracts/index.js";
import { ChFedlexAdapter } from "./ch-fedlex-adapter.js";
import {
  CourtListenerAdapter,
  LegifranceAdapter,
} from "./credential-gated-adapters.js";
import { DeGiiAdapter } from "./de-gii-adapter.js";
import { EuEurlexCellarAdapter } from "./eu-eurlex-cellar-adapter.js";
import type { GlobalAdapterOptions } from "./http-client.js";
import { IntIcjAdapter } from "./int-icj-adapter.js";
import { IntUntcAdapter } from "./int-untc-adapter.js";
import { JpEgovAdapter } from "./jp-egov-adapter.js";
import {
  GlobalLexifinaAdapter,
  type GlobalLexifinaAdapterOptions,
} from "./lexifina-adapter.js";
import {
  CrossrefScholarshipAdapter,
  OpenAlexScholarshipAdapter,
} from "./scholarship-adapter.js";
import { UkLegislationAdapter } from "./uk-legislation-adapter.js";
import { UsEcfrAdapter } from "./us-ecfr-adapter.js";
import { UsGovinfoAdapter } from "./us-govinfo-adapter.js";

export * from "./http-client.js";
export * from "./uk-legislation-adapter.js";
export * from "./eu-eurlex-cellar-adapter.js";
export * from "./jp-egov-adapter.js";
export * from "./de-gii-adapter.js";
export * from "./ch-fedlex-adapter.js";
export * from "./int-untc-adapter.js";
export * from "./int-icj-adapter.js";
export * from "./scholarship-adapter.js";
export * from "./us-govinfo-adapter.js";
export * from "./us-ecfr-adapter.js";
export * from "./credential-gated-adapters.js";
export * from "./lexifina-adapter.js";

export const GLOBAL_SOURCE_IDS = [
  "UK_LEGISLATION",
  "EU_EURLEX_CELLAR",
  "JP_EGOV",
  "DE_GII",
  "CH_FEDLEX",
  "INT_UNTC",
  "INT_ICJ",
  "GLOBAL_CROSSREF",
  "GLOBAL_OPENALEX",
  "US_GOVINFO",
  "US_ECFR",
  "US_COURTLISTENER",
  "FR_LEGIFRANCE",
  "GLOBAL_LEXIFINA",
] as const;

export type GlobalSourceId = (typeof GLOBAL_SOURCE_IDS)[number];

export interface GlobalAdapterSuite {
  UK_LEGISLATION: UkLegislationAdapter;
  EU_EURLEX_CELLAR: EuEurlexCellarAdapter;
  JP_EGOV: JpEgovAdapter;
  DE_GII: DeGiiAdapter;
  CH_FEDLEX: ChFedlexAdapter;
  INT_UNTC: IntUntcAdapter;
  INT_ICJ: IntIcjAdapter;
  GLOBAL_CROSSREF: CrossrefScholarshipAdapter;
  GLOBAL_OPENALEX: OpenAlexScholarshipAdapter;
  US_GOVINFO: UsGovinfoAdapter;
  US_ECFR: UsEcfrAdapter;
  US_COURTLISTENER: CourtListenerAdapter;
  FR_LEGIFRANCE: LegifranceAdapter;
  GLOBAL_LEXIFINA: GlobalLexifinaAdapter;
  all: SourceAdapter[];
}

export interface GlobalAdaptersFactoryOptions extends GlobalAdapterOptions {
  lexifina?: Partial<GlobalLexifinaAdapterOptions>;
}

/**
 * Factory creating all 14 global source adapters (12 Wave 0/1 + US_ECFR + GLOBAL_LEXIFINA),
 * defaulting to deterministic fixture mode.
 */
export function createGlobalAdapters(
  options: GlobalAdaptersFactoryOptions = {},
): GlobalAdapterSuite {
  const { lexifina, ...shared } = options;

  const UK_LEGISLATION = new UkLegislationAdapter(shared);
  const EU_EURLEX_CELLAR = new EuEurlexCellarAdapter(shared);
  const JP_EGOV = new JpEgovAdapter(shared);
  const DE_GII = new DeGiiAdapter(shared);
  const CH_FEDLEX = new ChFedlexAdapter(shared);
  const INT_UNTC = new IntUntcAdapter(shared);
  const INT_ICJ = new IntIcjAdapter(shared);
  const GLOBAL_CROSSREF = new CrossrefScholarshipAdapter(shared);
  const GLOBAL_OPENALEX = new OpenAlexScholarshipAdapter(shared);
  const US_GOVINFO = new UsGovinfoAdapter(shared);
  const US_ECFR = new UsEcfrAdapter(shared);
  const US_COURTLISTENER = new CourtListenerAdapter(shared);
  const FR_LEGIFRANCE = new LegifranceAdapter(shared);
  const GLOBAL_LEXIFINA = new GlobalLexifinaAdapter({
    ...shared,
    ...lexifina,
  });

  return {
    UK_LEGISLATION,
    EU_EURLEX_CELLAR,
    JP_EGOV,
    DE_GII,
    CH_FEDLEX,
    INT_UNTC,
    INT_ICJ,
    GLOBAL_CROSSREF,
    GLOBAL_OPENALEX,
    US_GOVINFO,
    US_ECFR,
    US_COURTLISTENER,
    FR_LEGIFRANCE,
    GLOBAL_LEXIFINA,
    all: [
      UK_LEGISLATION,
      EU_EURLEX_CELLAR,
      JP_EGOV,
      DE_GII,
      CH_FEDLEX,
      INT_UNTC,
      INT_ICJ,
      GLOBAL_CROSSREF,
      GLOBAL_OPENALEX,
      US_GOVINFO,
      US_ECFR,
      US_COURTLISTENER,
      FR_LEGIFRANCE,
      GLOBAL_LEXIFINA,
    ],
  };
}
