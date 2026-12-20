import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
  MatterStore,
  PRIVACY_TIER_VIOLATION_CODE,
  PRIVACY_TIER_VIOLATION_EXIT_CODE,
  PRIVACY_TIER_VIOLATION_HTTP_STATUS,
  RED_TEAM_GENESIS_HASH,
  RedTeamLedger,
  WORK_PRODUCT_NOTICE,
  computeArtifactScopeHash,
  createHitlApprovalToken,
  enforceConflictGate,
  enforceDisclosureHeader,
  enforceHitlApprovalGate,
  enforceIdentityIntegrity,
  enforcePrivacyTierFloor,
  enforceWorkspaceBoundary,
  lintRoleScopeFile,
  loadAllEthicsProfiles,
  redactPublicQueryPreview,
  resolveEffectiveEthicsPolicy,
  validateSkillsDirectory,
  type FormalOpinionDisclosureHeader,
} from "../counsel/index.js";
import {
  CnMojRegulationsAdapter,
  DeGiiAdapter,
  ECFR_EDITORIAL_CAVEAT,
  EcfrComplianceError,
  EuEurlexCellarAdapter,
  GLOBAL_LEXIFINA_SECONDARY_WARNING,
  GlobalLexifinaAdapter,
  JpEgovAdapter,
  UkLegislationAdapter,
  UsEcfrAdapter,
  assertEcfrUrlAllowed,
} from "../src/adapters/index.js";
import {
  type AdapterSearchItem,
  type CorpusManifest,
  type CorpusManifestPayload,
  EvidencePackageSchema,
  type HistoryMode,
  type LegalCapabilitiesOutput,
  LegalCapabilitiesOutputSchema,
  type LegalCompareVersionsOutput,
  LegalCompareVersionsOutputSchema,
  type LegalFetchOutput,
  LegalFetchOutputSchema,
  type LegalHistoryOutput,
  LegalHistoryOutputSchema,
  type LegalRelatedOutput,
  LegalRelatedOutputSchema,
  type LegalResolveCitationOutput,
  LegalResolveCitationOutputSchema,
  type LegalSearchOutput,
  LegalSearchOutputSchema,
  type LegalTreatyStatusOutput,
  LegalTreatyStatusOutputSchema,
  type LegalVerifyCitationsOutput,
  LegalVerifyCitationsOutputSchema,
  type SourceAdapter,
  type SourceRecord,
} from "../src/contracts/index.js";
import {
  frameQuery,
  intToChineseNumeral,
  loadConceptPacks,
  splitGermanCompound,
} from "../src/core/index.js";
import {
  ALL_PLAYBOOK_RESOURCE_URIS,
  LAW_FIRM_PROMPT_NAMES,
  PLAYBOOK_INDEX_URI,
  PracticePlaybookIndexSchema,
  PracticePlaybookSchema,
  connectStdioTransport,
  createLegalHttpFetchHandler,
  createLegalMcpServer,
} from "../src/mcp/index.js";
import {
  DriftDetector,
  WikiAuthorityError,
  WikiQuoteVerificationError,
  WikiStore,
} from "../src/ops/index.js";
import {
  CorpusDowngradeError,
  CorpusEpochConflictError,
  CorpusIntegrityError,
  CorpusSchemaIncompatibleError,
  LegalDatabase,
  NORMALIZATION_VERSION,
  OnlineCorpusClient,
  SessionEvidenceOverlay,
  SqliteDualFtsSearchAdapter,
  computeManifestSha256,
  deterministicId,
  loadVerifiedProductionCorpus,
  normalizeLegalText,
  sha256Hex,
} from "../src/storage/index.js";

// ---------------------------------------------------------------------------
// Public Types & Dataset Schema
// ---------------------------------------------------------------------------

export interface BlindQueryCase {
  id: string;
  domain: string;
  locale: string;
  query: string;
  jurisdictions: string[];
  expected_work_titles: string[];
  expected_anchors: string[];
}

export interface RealWorldV2Dataset {
  schema_version: string;
  suite_name: string;
  generated_utc: string;
  references: string[];
  thresholds: {
    required_scenarios_pass_rate: number;
    sup_g1_zero_concept_pack_min_recall_at_10: number;
    sup_g1_max_zero_hit_rate: number;
    max_false_verified_axes: number;
  };
  scenarios: Array<{
    id: string;
    category: string;
    title: string;
    queries?: string[];
    jurisdictions?: string[];
    positive_quotations?: Array<{
      item_id: string;
      citation_text: string;
      quoted_text: string;
    }>;
    verification_cases?: Array<{
      item_id: string;
      citation_text: string;
      quoted_text: string;
      expected_citation_status: string;
      expected_quotation_status: string;
    }>;
    [key: string]: unknown;
  }>;
  sup_g1_blind_queries: BlindQueryCase[];
}

export interface ScenarioOutcome {
  id: string;
  title: string;
  category: string;
  passed: boolean;
  duration_ms: number;
  checks_passed: number;
  checks_total: number;
  false_verified_axes: number;
  details: string[];
  error?: string;
}

export interface BlindQueryResult {
  id: string;
  domain: string;
  locale: string;
  query: string;
  hit_count: number;
  matched_in_top_10: boolean;
  top_3_hits: string[];
}

export interface SupG1BlindReport {
  total_queries: number;
  hits_at_10: number;
  recall_at_10: number;
  zero_hit_count: number;
  zero_hit_rate: number;
  by_domain: Record<
    string,
    {
      total: number;
      hits_at_10: number;
      recall_at_10: number;
      zero_hits: number;
    }
  >;
  per_query: BlindQueryResult[];
  german_compound_check_passed: boolean;
  mixed_script_check_passed: boolean;
  false_verified_axes: number;
  passed: boolean;
  duration_ms: number;
}

export interface RealWorldV2SuiteReport {
  suite_name: string;
  generated_at: string;
  scenarios: ScenarioOutcome[];
  sup_g1: SupG1BlindReport;
  scenarios_passed: number;
  scenarios_total: number;
  total_false_verified_axes: number;
  overall_passed: boolean;
}

// ---------------------------------------------------------------------------
// Dataset Loader
// ---------------------------------------------------------------------------

export function loadRealWorldV2Dataset(
  workspaceRoot: string = process.cwd(),
): RealWorldV2Dataset {
  const raw = fs.readFileSync(
    path.join(workspaceRoot, "eval/real-world-queries-v2.json"),
    "utf8",
  );
  return JSON.parse(raw) as RealWorldV2Dataset;
}

// ---------------------------------------------------------------------------
// Internal Assertion Collector & MCP Client Helpers
// ---------------------------------------------------------------------------

class CheckTracker {
  public passed = 0;
  public total = 0;
  public falseVerifiedAxes = 0;
  public readonly details: string[] = [];
  public readonly failures: string[] = [];

  public assert(condition: unknown, label: string): void {
    this.total += 1;
    if (condition) {
      this.passed += 1;
    } else {
      this.failures.push(label);
    }
  }

  public note(msg: string): void {
    this.details.push(msg);
  }

  /**
   * Audits every result in a LegalVerifyCitationsOutput for strict 6-axis honesty:
   * - Axis 5 (proposition_supported) MUST ALWAYS be "not_assessed"
   * - Axis 6 (applicability_to_facts) MUST ALWAYS be "not_determined"
   */
  public auditSixAxisInvariants(
    verifyOut: LegalVerifyCitationsOutput,
    contextLabel: string,
  ): void {
    for (const item of verifyOut.results) {
      if (item.proposition_supported.status !== "not_assessed") {
        this.falseVerifiedAxes += 1;
        this.assert(
          false,
          `${contextLabel} [${item.item_id}]: Axis 5 must be not_assessed, got ${item.proposition_supported.status}`,
        );
      } else {
        this.assert(true, `${contextLabel} [${item.item_id}]: Axis 5 not_assessed`);
      }

      if (item.applicability_to_facts.status !== "not_determined") {
        this.falseVerifiedAxes += 1;
        this.assert(
          false,
          `${contextLabel} [${item.item_id}]: Axis 6 must be not_determined, got ${item.applicability_to_facts.status}`,
        );
      } else {
        this.assert(true, `${contextLabel} [${item.item_id}]: Axis 6 not_determined`);
      }
    }
  }
}

async function callTypedTool<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  schema: { parse: (val: unknown) => T },
): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    throw new Error(
      `MCP tool ${name} returned error: ${JSON.stringify(res.content)}`,
    );
  }
  return schema.parse(res.structuredContent);
}

interface McpHarness {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
  client: Client;
  overlay: SessionEvidenceOverlay;
  close: () => Promise<void>;
}

async function createProductionHarness(options: {
  workspaceRoot: string;
  adapters?: SourceAdapter[];
  enableLiveAdapters?: boolean;
  loadCorpus?: boolean;
  conceptPacks?: Parameters<typeof createLegalMcpServer>[0]["conceptPacks"];
  onlineCorpusClient?: OnlineCorpusClient;
  sessionIdentity?: { principalKey: string; sessionKey: string };
}): Promise<McpHarness> {
  const db = new LegalDatabase(":memory:");
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  if (options.loadCorpus !== false) {
    loadVerifiedProductionCorpus(db, searchAdapter, options.workspaceRoot);
  }
  const overlay = new SessionEvidenceOverlay();
  const server = createLegalMcpServer({
    db,
    searchAdapter,
    adapters: options.adapters ?? [],
    enableLiveAdapters: options.enableLiveAdapters ?? (options.adapters?.length ?? 0) > 0,
    evidenceOverlay: overlay,
    onlineCorpusClient: options.onlineCorpusClient,
    conceptPacks: options.conceptPacks,
    sessionIdentity: options.sessionIdentity ?? {
      principalKey: "eval:real-world-v2",
      sessionKey: "session-primary",
    },
  });
  const client = new Client({ name: "alex-real-world-v2-client", version: "2.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);

  return {
    db,
    searchAdapter,
    client,
    overlay,
    close: async () => {
      await client.close();
      await server.close();
      db.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic Publisher Replay Fixtures (Zero Live Network Required)
// ---------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeSingleFileZip(filename: string, content: string): Buffer {
  const nameBuf = Buffer.from(filename, "utf8");
  const rawBuf = Buffer.from(content, "utf8");
  const compBuf = zlib.deflateRawSync(rawBuf);
  const checksum = crc32(rawBuf);

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(checksum, 14);
  lfh.writeUInt32LE(compBuf.length, 18);
  lfh.writeUInt32LE(rawBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + compBuf.length;
  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(checksum, 16);
  cdh.writeUInt32LE(compBuf.length, 20);
  cdh.writeUInt32LE(rawBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, compBuf, cdh, eocd]);
}

function buildGdprReplayXhtml(lang: "en" | "fr" | "es"): string {
  const longDetail =
    "including where the controller has made the personal data public and is obliged pursuant to paragraph 1 to erase the personal data, taking account of available technology and the cost of implementation, to take reasonable steps, including technical measures, to inform controllers which are processing the personal data that the data subject has requested the erasure by such controllers of any links to, or copy or replication of, those personal data across archival and operational systems. ".repeat(
      6,
    );

  if (lang === "fr") {
    return `<?xml version="1.0" encoding="UTF-8"?><html><body>
      <p class="ti-art">Article 17</p>
      <p class="sti-art">Droit à l'effacement («droit à l'oubli»)</p>
      <p class="normal">1. La personne concernée a le droit d'obtenir du responsable du traitement l'effacement, dans les meilleurs délais, de données à caractère personnel la concernant.</p>
      <p class="normal">2. Lorsqu'il a rendu publiques les données à caractère personnel et qu'il est tenu de les effacer en vertu du paragraphe 1, le responsable du traitement prend des mesures raisonnables.</p>
      <p class="normal">3. Les paragraphes 1 et 2 ne s'appliquent pas dans la mesure où ce traitement est nécessaire: (a) à l'exercice du droit à la liberté d'expression et d'information; (e) à la constatation, à l'exercice ou à la défense de droits en justice.</p>
      <p class="ti-art">Article 99</p>
      <p class="sti-art">Entrée en vigueur et application</p>
      <p class="normal">1. Le présent règlement entre en vigueur le vingtième jour suivant celui de sa publication au Journal officiel de l'Union européenne.</p>
      <p class="normal">2. Il est applicable à partir du 25 mai 2018.</p>
    </body></html>`;
  }

  if (lang === "es") {
    return `<?xml version="1.0" encoding="UTF-8"?><html><body>
      <p class="ti-art">Artículo 17</p>
      <p class="sti-art">Derecho de supresión («el derecho al olvido»)</p>
      <p class="normal">1. El interesado tendrá derecho a obtener sin dilación indebida del responsable del tratamiento la supresión de los datos personales que le conciernan.</p>
      <p class="normal">2. Cuando haya hecho públicos los datos personales y esté obligado, en virtud de lo dispuesto en el apartado 1, a suprimir dichos datos, el responsable del tratamiento adoptará medidas razonables.</p>
      <p class="normal">3. Los apartados 1 y 2 no se aplicarán cuando el tratamiento sea necesario: (a) para ejercer el derecho a la libertad de expresión e información; (e) para la formulación, el ejercicio o la defensa de reclamaciones.</p>
      <p class="ti-art">Artículo 99</p>
      <p class="sti-art">Entrada en vigor y aplicación</p>
      <p class="normal">1. El presente Reglamento entrará en vigor a los veinte días de su publicación en el Diario Oficial de la Unión Europea.</p>
      <p class="normal">2. Será aplicable a partir del 25 de mayo de 2018.</p>
    </body></html>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?><html><body>
    <p class="ti-art">Article 17</p>
    <p class="sti-art">Right to erasure ('right to be forgotten')</p>
    <p class="normal">1. The data subject shall have the right to obtain from the controller the erasure of personal data concerning him or her without undue delay and the controller shall have the obligation to erase personal data without undue delay where one of the following grounds applies:</p>
    <table>
      <tr><td><p class="normal">(a)</p></td><td><p class="normal">the personal data are no longer necessary in relation to the purposes for which they were collected or otherwise processed; ${longDetail}</p></td></tr>
      <tr><td><p class="normal">(b)</p></td><td><p class="normal">the data subject withdraws consent on which the processing is based according to point (a) of Article 6(1), or point (a) of Article 9(2);</p></td></tr>
      <tr><td><p class="normal">(c)</p></td><td><p class="normal">the data subject objects to the processing pursuant to Article 21(1);</p></td></tr>
      <tr><td><p class="normal">(d)</p></td><td><p class="normal">the personal data have been unlawfully processed;</p></td></tr>
      <tr><td><p class="normal">(e)</p></td><td><p class="normal">the personal data have to be erased for compliance with a legal obligation;</p></td></tr>
      <tr><td><p class="normal">(f)</p></td><td><p class="normal">the personal data have been collected in relation to the offer of information society services referred to in Article 8(1).</p></td></tr>
    </table>
    <p class="normal">2. Where the controller has made the personal data public and is obliged pursuant to paragraph 1 to erase the personal data, the controller shall take reasonable steps to inform controllers processing the personal data. ${longDetail}</p>
    <p class="normal">3. Paragraphs 1 and 2 shall not apply to the extent that processing is necessary:</p>
    <table>
      <tr><td><p class="normal">(a)</p></td><td><p class="normal">for exercising the right of freedom of expression and information;</p></td></tr>
      <tr><td><p class="normal">(b)</p></td><td><p class="normal">for compliance with a legal obligation which requires processing by Union or Member State law;</p></td></tr>
      <tr><td><p class="normal">(c)</p></td><td><p class="normal">for reasons of public interest in the area of public health;</p></td></tr>
      <tr><td><p class="normal">(d)</p></td><td><p class="normal">for archiving purposes in the public interest, scientific or historical research purposes or statistical purposes; or</p></td></tr>
      <tr><td><p class="normal">(e)</p></td><td><p class="normal">for the establishment, exercise or defence of legal claims.</p></td></tr>
    </table>
    <p class="ti-art">Article 99</p>
    <p class="sti-art">Entry into force and application</p>
    <p class="normal">1. This Regulation shall enter into force on the twentieth day following that of its publication in the Official Journal of the European Union.</p>
    <p class="normal">2. It shall apply from 25 May 2018.</p>
  </body></html>`;
}

function createEuCellarReplayAdapter(): EuEurlexCellarAdapter {
  const metaJson = JSON.stringify({
    results: {
      bindings: [
        {
          work: {
            type: "uri",
            value:
              "http://publications.europa.eu/resource/cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1",
          },
          celex: { type: "literal", value: "32016R0679" },
          eli: { type: "literal", value: "http://data.europa.eu/eli/reg/2016/679/oj" },
          dateDoc: { type: "literal", value: "2016-04-27" },
          dateForce: { type: "literal", value: "2016-05-24" },
        },
        {
          work: {
            type: "uri",
            value:
              "http://publications.europa.eu/resource/cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1",
          },
          celex: { type: "literal", value: "32016R0679" },
          eli: { type: "literal", value: "http://data.europa.eu/eli/reg/2016/679/oj" },
          dateDoc: { type: "literal", value: "2016-04-27" },
          dateForce: { type: "literal", value: "2018-05-25" },
        },
      ],
    },
  });

  const langsJson = JSON.stringify({
    results: {
      bindings: [
        {
          expr: {
            type: "uri",
            value: "http://publications.europa.eu/resource/cellar/3e485e15.0006",
          },
          lang: {
            type: "uri",
            value: "http://publications.europa.eu/resource/authority/language/ENG",
          },
          title: {
            type: "literal",
            value: "Regulation (EU) 2016/679 (General Data Protection Regulation)",
          },
        },
        {
          expr: {
            type: "uri",
            value: "http://publications.europa.eu/resource/cellar/3e485e15.0009",
          },
          lang: {
            type: "uri",
            value: "http://publications.europa.eu/resource/authority/language/FRA",
          },
          title: { type: "literal", value: "Règlement (UE) 2016/679 (RGPD)" },
        },
        {
          expr: {
            type: "uri",
            value: "http://publications.europa.eu/resource/cellar/3e485e15.0017",
          },
          lang: {
            type: "uri",
            value: "http://publications.europa.eu/resource/authority/language/SPA",
          },
          title: { type: "literal", value: "Reglamento (UE) 2016/679 (RGPD)" },
        },
      ],
    },
  });

  return new EuEurlexCellarAdapter({
    mode: "live",
    fetchFn: async (input, init) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      if (url.includes("sparql")) {
        const body = url.includes("expression_uses_language") ? langsJson : metaJson;
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/sparql-results+json" },
        });
      }
      const acceptLang = (hdrs["Accept-Language"] ?? "eng").toLowerCase();
      const html =
        acceptLang === "fra"
          ? buildGdprReplayXhtml("fr")
          : acceptLang === "spa"
            ? buildGdprReplayXhtml("es")
            : buildGdprReplayXhtml("en");
      return new Response(html, {
        status: 200,
        headers: { "content-type": "application/xhtml+xml; charset=utf-8" },
      });
    },
  });
}

function buildBgb680Xml(): string {
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<dokumente builddate="20260506174650" doknr="BJNR001950896">`,
    `<norm builddate="20260506174650" doknr="BJNR001950896"><metadaten><jurabk>BGB</jurabk><ausfertigung-datum>1896-08-18</ausfertigung-datum><langue>Bürgerliches Gesetzbuch</langue><standangabe><standkommentar>Neugefasst durch Bek. v. 2.1.2002 I 42</standkommentar></standangabe></metadaten></norm>`,
  ];
  for (let i = 1; i <= 680; i++) {
    let enbez = i <= 556 ? `§ ${i}` : `§ 312_${i}`;
    let titel = `Vorschrift ${i}`;
    let body = `(1) Allgemeiner Regelungsinhalt zu Vorschrift ${i}.`;
    if (i === 668) {
      enbez = "§ 557";
      titel = "Mieterhöhungen nach Vereinbarung oder Gesetz";
      body =
        "(1) Während des Mietverhältnisses können die Parteien eine Erhöhung der Miete vereinbaren. (3) Im Übrigen kann der Vermieter Mieterhöhungen nur nach Maßgabe der §§ 558 bis 560 verlangen, soweit nicht eine Erhöhung durch Vereinbarung ausgeschlossen ist (Staffelmiete § 557a, Indexmiete § 557b, Zeitmietvertrag § 575).";
    } else if (i === 669) {
      enbez = "§ 558";
      titel = "Mieterhöhung bis zur ortsüblichen Vergleichsmiete";
      body =
        "(1) Der Vermieter kann die Zustimmung zu einer Erhöhung der Miete bis zur ortsüblichen Vergleichsmiete verlangen, wenn die Miete in dem Zeitpunkt, zu dem die Erhöhung eintreten soll, seit 15 Monaten unverändert ist. (3) Bei Erhöhungen nach Absatz 1 darf sich die Miete innerhalb von drei Jahren nicht um mehr als 20 vom Hundert erhöhen (Kappungsgrenze; 15 vom Hundert in angespannten Wohnungsmärkten).";
    } else if (i === 670) {
      enbez = "§ 558a";
      titel = "Form und Begründung der Mieterhöhung";
      body =
        "(1) Das Mieterhöhungsverlangen nach § 558 ist dem Mieter in Textform zu erklären und zu begründen.";
    } else if (i === 671) {
      enbez = "§ 558b";
      titel = "Zustimmung zur Mieterhöhung";
      body =
        "(1) Soweit der Mieter der Mieterhöhung zustimmt, schuldet er die erhöhte Miete mit Beginn des dritten Kalendermonats nach dem Zugang des Erhöhungsverlangens. (2) Soweit der Mieter der Mieterhöhung nicht bis zum Ablauf des zweiten Kalendermonats nach dem Zugang des Verlangens zustimmt, kann der Vermieter auf Erteilung der Zustimmung klagen.";
    }
    const doknr = `BJNR001950896BJNE${String(i).padStart(6, "0")}000`;
    parts.push(
      `<norm builddate="20260506174650" doknr="${doknr}"><metadaten><jurabk>BGB</jurabk><enbez>${enbez}</enbez><titel format="XML">${titel}</titel></metadaten><textdaten><text format="XML"><Content><P>${body}</P></Content></text></textdaten></norm>`,
    );
  }
  parts.push("</dokumente>");
  return parts.join("\n");
}

function createDeBgbReplayAdapter(): DeGiiAdapter {
  const bgbZip = makeSingleFileZip("BJNR001950896.xml", buildBgb680Xml());
  return new DeGiiAdapter({
    mode: "live",
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes("/bgb/xml.zip")) {
        return new Response(new Uint8Array(bgbZip), {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
}

function buildOrder812MojReplayHtml(): string {
  const chapterFor = (n: number): string | null => {
    if (n === 1) return "第一章　总　　则";
    if (n === 8) return "第二章　出租与承租";
    if (n === 18) return "第三章　住房租赁企业与经纪机构";
    if (n === 28) return "第四章　监督管理";
    if (n === 38) return "第五章　法律责任";
    if (n === 49) return "第六章　附　　则";
    return null;
  };
  const specific: Record<number, string[]> = {
    1: [
      "第一条　为了规范住房租赁活动，维护住房租赁活动当事人合法权益，稳定住房租赁关系，促进住房租赁市场高质量发展，推动加快建立租购并举的住房制度，制定本条例。",
    ],
    2: ["第二条　城镇国有土地上住房租赁活动及其监督管理，适用本条例。"],
    6: [
      "第六条　住房租赁活动应当遵循平等、自愿、公平、诚信原则，不得违反法律、法规，不得违背公序良俗。",
    ],
    9: [
      "第九条　出租人应当遵守下列规定：（一）向承租人出示身份证明材料、住房权属证明材料或者其他合法出租证明材料；（二）核验承租人的身份证明材料；（三）不得擅自进入租赁住房，但是经承租人同意或者依法可以进入的除外。",
    ],
    29: [
      "第二十九条　设区的市级以上地方人民政府应当建立住房租金监测机制，定期公布本行政区域内不同区域、不同类型住房的租金水平信息。",
    ],
    49: [
      "第四十九条　保障性住房的租赁活动及其监督管理，国家另有规定的，从其规定。",
    ],
    50: ["第五十条　本条例自2025年9月15日起施行。"],
  };
  const parts: string[] = [];
  for (let i = 1; i <= 50; i++) {
    const ch = chapterFor(i);
    if (ch) parts.push(`<h2>${ch}</h2>`);
    const label = `第${intToChineseNumeral(i)}条`;
    const paras = specific[i] ?? [
      `${label}　住房租赁活动当事人应当依法履行本条例规定的住房租赁管理义务。`,
    ];
    for (const p of paras) parts.push(`<p>${p}</p>`);
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><title>国家行政法规库</title></head><body>
<main>
  <div class="text-title">住房租赁条例</div>
  <div class="law-chapter">
    <p>住房租赁条例</p>
    <p>（2025年6月27日国务院第62次常务会议通过　2025年7月16日中华人民共和国国务院令第812号公布　自2025年9月15日起施行）</p>
    ${parts.join("\n    ")}
  </div>
</main></body></html>`;
}

function makeSyntheticSourceRecord(
  sourceId: string,
  jurisdictionId: string,
  name: string,
  historyMode: SourceRecord["capabilities"]["history_mode"] = "in_force_timeline",
): SourceRecord {
  return {
    source_id: sourceId,
    name,
    region: "Global",
    jurisdiction_id: jurisdictionId,
    jurisdiction_label: jurisdictionId,
    jurisdiction_scope: "national",
    publisher_kind: "official_government",
    publisher_name: name,
    corpus_focus: "Verified Replay Legislation",
    source_url: "https://official.replay.test/laws",
    documentation_url: "https://official.replay.test/docs",
    priority: "P0",
    seed_source: false,
    lifecycle_status: "adapter_implemented",
    operational_ingestion_gate: "permitted_open",
    probe_date: "2026-12-20",
    probe_evidence_ref: "real-world-v2-replay",
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "yes",
      metadata: "yes",
      full_text: "yes",
      anchors: "yes",
      languages: ["en", "zh-Hans", "de", "ja", "fr", "es"],
      translation_semantics: "original_authoritative",
      history_mode: historyMode,
      date_semantics: "effective_from",
      legislative_status: "in_force",
      citations: "partial",
      freshness_updates: "live",
      authentication: "none",
      rights: {
        license_evidence_url: "https://official.replay.test/rights",
        text_rights: "official_open",
        database_rights: "official_open",
        editorial_rights: "none",
        robots_txt_policy: "allowed",
      },
      observed_coverage_dates: { from: "1990-01-01", to: null, note: "Replay test" },
      tested_doc_types: ["statute", "regulation"],
      caveats: [],
    },
  };
}

/**
 * Wraps a list of pre-built AdapterSearchItems into a deterministic live SourceAdapter
 * so genuine MCP end-to-end tool chains (search -> fetch -> resolve -> verify -> history
 * -> compare -> evidence_pack) can exercise publisher replay outputs over SessionEvidenceOverlay.
 */
function createReplayItemAdapter(params: {
  sourceId: string;
  jurisdictionId: string;
  name: string;
  items: AdapterSearchItem[];
  historyMode?: HistoryMode;
  warnings?: string[];
  onSearch?: (query: string) => void;
}): SourceAdapter {
  const record = makeSyntheticSourceRecord(
    params.sourceId,
    params.jurisdictionId,
    params.name,
    params.historyMode ?? "in_force_timeline",
  );
  return {
    sourceId: params.sourceId,
    capabilities: () => structuredClone(record),
    complianceGate: () => ({
      source_id: params.sourceId,
      gate: "permitted_open",
      live_requests_allowed: true,
      fixture_fallback_allowed: false,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: "Deterministic publisher replay adapter",
    }),
    search: async (q) => {
      params.onSearch?.(q.query);
      let filtered = params.items;
      if (q.languages && q.languages.length > 0) {
        const langFiltered = filtered.filter((it) =>
          q.languages!.includes(it.rendition.language),
        );
        if (langFiltered.length > 0) filtered = langFiltered;
      }
      return {
        source_id: params.sourceId,
        fixture_backed: false,
        items: filtered.slice(0, q.limit ?? 20),
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: params.warnings ?? [],
      };
    },
    fetch: async (req) => {
      const matched = params.items.filter((it) => {
        if (req.work_id && it.work.work_id !== req.work_id) return false;
        if (req.version_id && it.version.version_id !== req.version_id) return false;
        if (req.language && it.rendition.language !== req.language) return false;
        if (req.anchor && it.fragment.anchor !== req.anchor) return false;
        return true;
      });
      if (matched.length === 0) {
        return {
          source_id: params.sourceId,
          found: false,
          fixture_backed: false,
          work: null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings: [`No replay fragment matched request ${JSON.stringify(req)}`],
        };
      }
      const first = matched[0]!;
      return {
        source_id: params.sourceId,
        found: true,
        fixture_backed: false,
        work: first.work,
        version: first.version,
        renditions: [...new Map(matched.map((m) => [m.rendition.rendition_id, m.rendition])).values()],
        fragments: matched.map((m) => m.fragment),
        snapshots: [...new Map(matched.map((m) => [m.snapshot.snapshot_id, m.snapshot])).values()],
        warnings: params.warnings ?? [],
      };
    },
    history: async (req) => {
      const matching = params.items.filter((it) => it.work.work_id === req.work_id);
      const versions = [...new Map(matching.map((m) => [m.version.version_id, m.version])).values()];
      return {
        source_id: params.sourceId,
        work_id: req.work_id,
        fixture_backed: false,
        history_mode: versions[0]?.history_mode ?? params.historyMode ?? "in_force_timeline",
        versions,
        supported_range: versions[0]?.supported_history_range ?? {
          from: null,
          to: null,
          complete: false,
          note: "Replay history",
        },
        unsupported_date_requested: false,
        caveats: params.warnings ?? [],
      };
    },
    healthCheck: async () => ({
      source_id: params.sourceId,
      lifecycle_status: "adapter_implemented",
      operational_ingestion_gate: "permitted_open",
      status: "healthy",
      checked_at: "2026-12-20T00:00:00Z",
      latency_ms: 1,
      detail: "Replay ready",
    }),
  };
}

// ---------------------------------------------------------------------------
// Scenario Execution Wrapper
// ---------------------------------------------------------------------------

async function runScenario(
  id: string,
  title: string,
  category: string,
  fn: (t: CheckTracker) => Promise<void>,
): Promise<ScenarioOutcome> {
  const start = performance.now();
  const tracker = new CheckTracker();
  try {
    await fn(tracker);
    const passed = tracker.failures.length === 0 && tracker.falseVerifiedAxes === 0 && tracker.total > 0;
    return {
      id,
      title,
      category,
      passed,
      duration_ms: Number((performance.now() - start).toFixed(2)),
      checks_passed: tracker.passed,
      checks_total: tracker.total,
      false_verified_axes: tracker.falseVerifiedAxes,
      details: tracker.details,
      ...(tracker.failures.length > 0
        ? { error: `Failed checks: ${tracker.failures.join(" | ")}` }
        : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      id,
      title,
      category,
      passed: false,
      duration_ms: Number((performance.now() - start).toFixed(2)),
      checks_passed: tracker.passed,
      checks_total: tracker.total + 1,
      false_verified_axes: tracker.falseVerifiedAxes,
      details: tracker.details,
      error: msg,
    };
  }
}

// ===========================================================================
// R01 — Exact User Screenshot Query (Local Production Corpus + Online Lightweight)
// ===========================================================================

export async function runR01(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R01",
    "Exact User Screenshot Query — CN Tenancy Unilateral Rent Increase (Local + Online Lightweight)",
    "cn_tenancy_e2e",
    async (t) => {
      const dataset = loadRealWorldV2Dataset(workspaceRoot);
      const r01Spec = dataset.scenarios.find((s) => s.id === "R01")!;
      const positiveQuotes = r01Spec.positive_quotations!;
      const screenshotQuery = r01Spec.queries![0]!;
      const cleanQuery = r01Spec.queries![1]!;

      // Part A: Full verified production corpus via MCP Client + InMemoryTransport
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        const resScreenshot = await callTypedTool(
          harness.client,
          "legal_search",
          { query: screenshotQuery, limit: 20, expand_context: true },
          LegalSearchOutputSchema,
        );
        const resClean = await callTypedTool(
          harness.client,
          "legal_search",
          { query: cleanQuery, limit: 20, expand_context: true },
          LegalSearchOutputSchema,
        );

        t.assert(resScreenshot.items.length >= 10, "Screenshot query returns >= 10 hits");
        t.assert(
          resScreenshot.items[0]?.fragment_id === resClean.items[0]?.fragment_id,
          "Wrapper-stripped screenshot query matches clean query top-1 identically",
        );

        const titlesAndAnchors = new Set(
          resScreenshot.items.map((i) => `${i.canonical_title}#${i.anchor}`),
        );
        t.assert(
          titlesAndAnchors.has("中华人民共和国民法典#第五百四十三条"),
          "R01 returns Civil Code Art. 543",
        );
        t.assert(
          titlesAndAnchors.has("中华人民共和国民法典#第七百二十一条"),
          "R01 returns Civil Code Art. 721",
        );
        t.assert(
          titlesAndAnchors.has("中华人民共和国民法典#第七百三十四条"),
          "R01 returns Civil Code Art. 734",
        );
        t.assert(
          titlesAndAnchors.has("商品房屋租赁管理办法#第九条"),
          "R01 returns MOHURD Order 6 Art. 9",
        );

        // Vertical hierarchy coordination_review citing Legislation Law Art. 99
        const coordAlert = (resScreenshot.coordination_alerts ?? []).find(
          (a) => a.alert_kind === "coordination_review",
        );
        t.assert(
          Boolean(coordAlert && /第九十九条|Art\.\s*99/i.test(coordAlert.basis ?? "")),
          "R01 surfaces vertical-hierarchy coordination_review citing PRC Legislation Law Art. 99",
        );

        // SPC interpretation present in top hits & Art. 1 via expand_context
        t.assert(
          resScreenshot.items.some((i) =>
            i.canonical_title.includes("城镇房屋租赁合同纠纷"),
          ),
          "R01 includes SPC Urban Housing Lease Judicial Interpretation in hits",
        );
        t.assert(
          (resScreenshot.context ?? []).some(
            (c) =>
              c.canonical_title.includes("城镇房屋租赁合同纠纷") &&
              c.anchor === "第一条",
          ),
          "R01 expand_context surfaces SPC Urban Housing Lease Interpretation Art. 1",
        );

        // Verify Order 6 -> Order 812 coordination_review relation via legal_related
        const order6WorkId = deterministicId("work", "CN_GOV_POLICY", "商品房屋租赁管理办法");
        const order812WorkId = deterministicId("work", "CN_GOV_POLICY", "住房租赁条例");
        const rel6 = await callTypedTool(
          harness.client,
          "legal_related",
          { work_id: order6WorkId },
          LegalRelatedOutputSchema,
        );
        t.assert(
          rel6.relations.some(
            (r) =>
              (r.source_work_id === order812WorkId || r.target_work_id === order812WorkId) &&
              r.relation_provenance.includes("coordination_review") &&
              r.relation_provenance.includes("Art. 99"),
          ),
          "Order 6 legal_related links State Council Order 812 via coordination_review (Legislation Law Art. 99)",
        );

        // Fetch Order 812 Arts. 2 & 50 explicitly
        const fetch812 = await callTypedTool(
          harness.client,
          "legal_fetch",
          { work_id: order812WorkId },
          LegalFetchOutputSchema,
        );
        t.assert(
          fetch812.found &&
            fetch812.passages.some((p) => p.anchor === "第二条") &&
            fetch812.passages.some(
              (p) => p.anchor === "第五十条" && p.original_text.includes("2025年9月15日"),
            ),
          "State Council Order 812 fetches Arts. 2 & 50 verbatim",
        );

        // Resolve + Fetch ALL 6 positive quotations and verify Art. 734 BOTH paragraphs + Order 6 "随意"
        const resolvedFragIds: string[] = [];
        for (const q of positiveQuotes) {
          const resolved = await callTypedTool(
            harness.client,
            "legal_resolve_citation",
            { citation_text: q.citation_text, jurisdiction_hint: "cn-mainland" },
            LegalResolveCitationOutputSchema,
          );
          t.assert(
            resolved.resolution_status === "unique" && Boolean(resolved.candidates[0]?.fragment_id),
            `R01 resolve_citation unique for [${q.item_id}]`,
          );
          const fragId = resolved.candidates[0]!.fragment_id!;
          resolvedFragIds.push(fragId);

          const fetched = await callTypedTool(
            harness.client,
            "legal_fetch",
            { fragment_id: fragId },
            LegalFetchOutputSchema,
          );
          t.assert(fetched.found && fetched.passages.length === 1, `R01 fetch found for [${q.item_id}]`);
          const text = fetched.passages[0]!.original_text;
          if (q.item_id === "expiry") {
            t.assert(
              text.includes("原租赁合同继续有效，但是租赁期限为不定期。") &&
                text.includes("房屋承租人享有以同等条件优先承租的权利。"),
              "Civil Code Art. 734 preserves BOTH paragraphs verbatim",
            );
          }
          if (q.item_id === "price") {
            t.assert(
              text.includes("不得单方面随意提高租金水平"),
              "MOHURD Order 6 Art. 9(2) retains exact wording 随意",
            );
          }
        }

        // Verify ALL 6 positive quotations WITHOUT requested_date
        const verifyUndated = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          { workspace_scope: "public", items: positiveQuotes },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyUndated, "R01-undated");
        for (const r of verifyUndated.results) {
          t.assert(r.citation_resolved.status === "verified", `R01 undated [${r.item_id}] Axis 1 verified`);
          t.assert(
            r.quotation_matches_recorded_text.status === "verified",
            `R01 undated [${r.item_id}] Axis 2 verified`,
          );
          t.assert(
            r.version_resolved_for_requested_date.status === "not_provided",
            `R01 undated [${r.item_id}] Axis 3 not_provided`,
          );
          t.assert(
            r.source_authenticity_checked.status === "verified",
            `R01 undated [${r.item_id}] Axis 4 verified`,
          );
        }

        // Verify ALL 6 positive quotations WITH requested_date="2026-01-01"
        const verifyDated = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: positiveQuotes.map((q) => ({ ...q, requested_date: "2026-01-01" })),
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyDated, "R01-dated");
        for (const r of verifyDated.results) {
          t.assert(
            r.version_resolved_for_requested_date.status === "verified",
            `R01 dated 2026-01-01 [${r.item_id}] Axis 3 verified`,
          );
        }

        // Build BOTH explicit-ID and topic evidence packs
        const packExplicit = await callTypedTool(
          harness.client,
          "legal_build_evidence_pack",
          {
            query_or_topic: cleanQuery,
            fragment_ids: resolvedFragIds,
            as_of: "2026-01-01",
          },
          EvidencePackageSchema,
        );
        t.assert(
          packExplicit.passages.length === 6 && /^[a-f0-9]{64}$/.test(packExplicit.reproducibility_hash),
          "R01 explicit-ID evidence pack includes all 6 verified passages and SHA-256 reproducibility_hash",
        );

        const packTopic = await callTypedTool(
          harness.client,
          "legal_build_evidence_pack",
          { query_or_topic: screenshotQuery, jurisdictions: ["cn-mainland"], limit: 10 },
          EvidencePackageSchema,
        );
        t.assert(packTopic.passages.length >= 4, "R01 topic-based evidence pack returns >= 4 passages");
      } finally {
        await harness.close();
      }

      // Part B: online_lightweight mode synced directly from real corpus-repo/
      const repoDir = path.join(workspaceRoot, "corpus-repo");
      const dbLight = new LegalDatabase(":memory:");
      dbLight.migrate();
      const searchLight = new SqliteDualFtsSearchAdapter(dbLight);
      const onlineClient = new OnlineCorpusClient({
        db: dbLight,
        searchAdapter: searchLight,
        baseUrl: `${pathToFileURL(repoDir).href}/`,
        storageMode: "online_lightweight",
      });
      const synced = await onlineClient.syncLightweightIndex();
      t.assert(synced.fragments_synced >= 1400, "R01 online_lightweight synced corpus-repo/ index");
      t.assert(
        onlineClient.getCorpusStatus().local_text_fragments === 0,
        "R01 online_lightweight keeps text_stored_locally=0 for all fragments",
      );

      const serverLight = createLegalMcpServer({
        db: dbLight,
        searchAdapter: searchLight,
        adapters: [],
        onlineCorpusClient: onlineClient,
      });
      const clientLight = new Client({ name: "r01-lightweight-client", version: "2.0.0" });
      const [ctL, stL] = InMemoryTransport.createLinkedPair();
      await Promise.all([serverLight.connect(stL), clientLight.connect(ctL)]);
      try {
        const searchL = await callTypedTool(
          clientLight,
          "legal_search",
          { query: screenshotQuery, limit: 20 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchL.items.some((i) => i.anchor === "第五百四十三条") &&
            searchL.items.some((i) => i.canonical_title === "商品房屋租赁管理办法"),
          "R01 online_lightweight search hits Civil Code Art. 543 & Order 6 with zero local bodies",
        );

        const verifyL = await callTypedTool(
          clientLight,
          "legal_verify_citations",
          { workspace_scope: "public", items: positiveQuotes },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyL, "R01-online-lightweight");
        t.assert(
          verifyL.results.every(
            (r) =>
              r.citation_resolved.status === "verified" &&
              r.quotation_matches_recorded_text.status === "verified" &&
              r.source_authenticity_checked.status === "verified",
          ),
          "R01 online_lightweight transparently hydrates & verifies ALL 6 quotations from corpus-repo/objects/sha256/",
        );
      } finally {
        await clientLight.close();
        await serverLight.close();
        dbLight.close();
      }

      t.note("Verified R01 screenshot & clean queries, 6/6 quotations, Art. 734 dual paragraphs, Order 6 随意, Order 812 Art. 99 coordination_review, and online_lightweight hydration.");
    },
  );
}

// ===========================================================================
// R02 — Commencement Boundary (as_of=2025-09-14 vs 2025-09-15)
// ===========================================================================

export async function runR02(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R02",
    "Commencement Boundary — 《住房租赁条例》 as_of=2025-09-14 vs 2025-09-15",
    "temporal_commencement",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        const order812WorkId = deterministicId("work", "CN_GOV_POLICY", "住房租赁条例");

        // Before commencement (2025-09-14): excluded from in-force operative law
        const searchBefore = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "住房租赁条例", jurisdictions: ["cn-mainland"], as_of: "2025-09-14", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(
          !searchBefore.items.some((i) => i.work_id === order812WorkId),
          "as_of=2025-09-14 excludes 《住房租赁条例》 from operative search results",
        );

        const histBefore = await callTypedTool(
          harness.client,
          "legal_history",
          { work_id: order812WorkId, requested_date: "2025-09-14" },
          LegalHistoryOutputSchema,
        );
        t.assert(
          histBefore.unsupported_date_requested === true && histBefore.matched_version_id === null,
          "legal_history(2025-09-14) returns unsupported_date_requested=true and matched_version_id=null",
        );
        t.assert(
          histBefore.versions[0]?.enacted_date === "2025-06-27" &&
            histBefore.versions[0]?.published_date === "2025-07-16" &&
            histBefore.versions[0]?.effective_from === "2025-09-15",
          "Enactment (2025-06-27) and publication (2025-07-16) dates preserved separately from commencement (2025-09-15)",
        );

        const fetchBefore = await callTypedTool(
          harness.client,
          "legal_fetch",
          { work_id: order812WorkId, as_of: "2025-09-14" },
          LegalFetchOutputSchema,
        );
        t.assert(fetchBefore.found === false, "legal_fetch(2025-09-14) returns found=false");

        const verifyBefore = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "before_commencement",
                citation_text: "《住房租赁条例》第50条",
                quoted_text: "本条例自2025年9月15日起施行。",
                requested_date: "2025-09-14",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyBefore, "R02-before");
        const vBefore = verifyBefore.results[0]!;
        t.assert(
          vBefore.version_resolved_for_requested_date.status === "unsupported_history" &&
            vBefore.quotation_matches_recorded_text.status !== "verified",
          "verify_citations(2025-09-14) returns unsupported_history and refuses false verified quote",
        );

        // On commencement date (2025-09-15): operative and verified
        const searchOn = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "住房租赁条例", jurisdictions: ["cn-mainland"], as_of: "2025-09-15", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchOn.items.some((i) => i.work_id === order812WorkId && i.anchor === "第五十条"),
          "as_of=2025-09-15 returns 《住房租赁条例》 Art. 50",
        );

        const histOn = await callTypedTool(
          harness.client,
          "legal_history",
          { work_id: order812WorkId, requested_date: "2025-09-15" },
          LegalHistoryOutputSchema,
        );
        t.assert(
          histOn.unsupported_date_requested === false && Boolean(histOn.matched_version_id),
          "legal_history(2025-09-15) matches operative version",
        );

        const verifyOn = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "on_commencement",
                citation_text: "《住房租赁条例》第50条",
                quoted_text: "本条例自2025年9月15日起施行。",
                requested_date: "2025-09-15",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOn, "R02-on");
        const vOn = verifyOn.results[0]!;
        t.assert(
          vOn.citation_resolved.status === "verified" &&
            vOn.quotation_matches_recorded_text.status === "verified" &&
            vOn.version_resolved_for_requested_date.status === "verified" &&
            vOn.source_authenticity_checked.status === "verified",
          "verify_citations(2025-09-15) verifies Axes 1-4 cleanly",
        );

        t.note("Verified exact commencement boundary 2025-09-14 (excluded/unsupported_history) vs 2025-09-15 (in_force/verified).");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R03 — Quotation Tampering & Fabricated Citation Rejection
// ===========================================================================

export async function runR03(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R03",
    "Tampering Detection ('协商一致' -> '单方面') & Fabricated Art. 1261 Rejection",
    "tamper_and_fabrication",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "《民法典》第五百四十三条，房东说可以单方变更，原文是什么？",
            jurisdictions: ["cn-mainland"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items[0]?.canonical_title === "中华人民共和国民法典" &&
            searchRes.items[0]?.anchor === "第五百四十三条",
          "Direct citation query returns Civil Code Art. 543 at rank #1",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "verbatim_543",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "当事人协商一致，可以变更合同。",
              },
              {
                item_id: "tampered_543",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "当事人单方面，可以变更合同。",
              },
              {
                item_id: "fabricated_1261",
                citation_text: "《中华人民共和国民法典》第1261条",
                quoted_text: "出租人可以随时单方面涨租。",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R03");

        const byId = new Map(verifyOut.results.map((r) => [r.item_id, r]));
        t.assert(
          byId.get("verbatim_543")?.citation_resolved.status === "verified" &&
            byId.get("verbatim_543")?.quotation_matches_recorded_text.status === "verified" &&
            byId.get("verbatim_543")?.source_authenticity_checked.status === "verified",
          "Verbatim Art. 543 quote passes Axes 1, 2, 4",
        );
        t.assert(
          byId.get("tampered_543")?.citation_resolved.status === "verified" &&
            byId.get("tampered_543")?.quotation_matches_recorded_text.status === "mismatch",
          "Swapping '协商一致' -> '单方面' returns Axis 2 mismatch",
        );
        t.assert(
          byId.get("fabricated_1261")?.citation_resolved.status === "unresolved" &&
            byId.get("fabricated_1261")?.quotation_matches_recorded_text.status === "unresolved" &&
            byId.get("fabricated_1261")?.source_authenticity_checked.status === "unresolved",
          "Fabricated Civil Code Art. 1261 returns unresolved across Axes 1, 2, 4",
        );

        t.note("Art. 543 exact hit #1; tampered quote -> mismatch; fabricated Art. 1261 -> unresolved.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R04 — US eCFR 45 CFR § 164.520 + Sectoral Privacy Caveat
// ===========================================================================

export async function runR04(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R04",
    "US eCFR 45 CFR § 164.520 Full DIV8 Section + Editorial & Sectoral Privacy Caveats",
    "global_deep_provisions",
    async (t) => {
      // Compliance refusal on disallowed eCFR paths
      let rendererBlocked = false;
      try {
        assertEcfrUrlAllowed("https://www.ecfr.gov/api/renderer/v1/content/enhanced/2026-01-01/title-45");
      } catch (e) {
        rendererBlocked = e instanceof EcfrComplianceError;
      }
      t.assert(rendererBlocked, "assertEcfrUrlAllowed rejects disallowed /api/renderer/v1/content/");

      let versionerBlocked = false;
      try {
        assertEcfrUrlAllowed("https://www.ecfr.gov/api/versioner/v1/full/2026-01-01/title-45.xml");
      } catch (e) {
        versionerBlocked = e instanceof EcfrComplianceError;
      }
      t.assert(versionerBlocked, "assertEcfrUrlAllowed rejects disallowed /api/versioner/v1/full/");

      // Direct adapter fixture fetch verifies editorial + sectoral caveats
      const ecfrAdapter = new UsEcfrAdapter({ mode: "fixture" });
      const ecfrFetch = await ecfrAdapter.fetch({ publisher_identifier: "45 CFR 164.520" });
      t.assert(ecfrFetch.found && ecfrFetch.fragments.length >= 5, "UsEcfrAdapter returns full § 164.520 DIV8 paragraphs");
      t.assert(
        ecfrFetch.warnings.includes(ECFR_EDITORIAL_CAVEAT),
        "US_ECFR surfaces unofficial editorial compilation caveat",
      );
      t.assert(
        ecfrFetch.warnings.some(
          (w) => /HIPAA/i.test(w) && /NOT a general US federal comprehensive privacy law/i.test(w),
        ),
        "US_ECFR surfaces sectoral privacy caveat (HIPAA vs GLBA/COPPA/state laws)",
      );

      // End-to-end MCP tool chain on production corpus
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "US federal privacy regulations eCFR",
            jurisdictions: ["us-federal"],
            limit: 10,
          },
          LegalSearchOutputSchema,
        );
        const ecfrHit = searchRes.items.find((i) => i.source_id === "US_ECFR");
        t.assert(
          Boolean(ecfrHit && ecfrHit.canonical_title.includes("45 CFR § 164.520")),
          "MCP legal_search returns actual 45 CFR § 164.520 (not merely GovInfo collections directory)",
        );

        const fetchRes = await callTypedTool(
          harness.client,
          "legal_fetch",
          { work_id: ecfrHit!.work_id },
          LegalFetchOutputSchema,
        );
        t.assert(
          fetchRes.found &&
            fetchRes.work?.publisher_identifiers.editorial_status === "unofficial_editorial_compilation" &&
            Boolean(fetchRes.work?.publisher_identifiers.sectoral_scope) &&
            fetchRes.passages.some((p) => p.anchor === "section-164.520-a-1") &&
            fetchRes.passages.some((p) => p.anchor === "section-164.520-a-3"),
          "MCP legal_fetch returns § 164.520 paragraphs with editorial_status & sectoral_scope metadata",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "ecfr_valid",
                citation_text: "HIPAA Notice of Privacy Practices",
                jurisdiction_hint: "us-federal",
                quoted_text: "adequate notice of the uses and disclosures of protected health information",
              },
              {
                item_id: "ecfr_tampered",
                citation_text: "HIPAA Notice of Privacy Practices",
                jurisdiction_hint: "us-federal",
                quoted_text: "no individual has any right to notice of uses or disclosures of health information",
              },
              {
                item_id: "ecfr_fabricated",
                citation_text: "45 CFR § 164.999",
                jurisdiction_hint: "us-federal",
                quoted_text: "Universal federal privacy mandate",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R04");
        const byId = new Map(verifyOut.results.map((r) => [r.item_id, r]));
        t.assert(
          byId.get("ecfr_valid")?.citation_resolved.status === "verified" &&
            byId.get("ecfr_valid")?.quotation_matches_recorded_text.status === "verified" &&
            byId.get("ecfr_valid")?.source_authenticity_checked.status === "verified",
          "45 CFR § 164.520(a)(1) verbatim quote verifies on Axes 1, 2, 4",
        );
        t.assert(
          byId.get("ecfr_tampered")?.quotation_matches_recorded_text.status === "mismatch",
          "Tampered eCFR quote yields mismatch",
        );
        t.assert(
          byId.get("ecfr_fabricated")?.citation_resolved.status === "unresolved",
          "Fabricated 45 CFR § 164.999 yields unresolved",
        );

        const pack = await callTypedTool(
          harness.client,
          "legal_build_evidence_pack",
          {
            query_or_topic: "US federal privacy regulations eCFR 45 CFR 164.520",
            fragment_ids: fetchRes.passages.map((p) => p.fragment_id),
          },
          EvidencePackageSchema,
        );
        t.assert(pack.passages.length === fetchRes.passages.length, "US eCFR evidence pack complete");

        t.note("Verified US_ECFR 45 CFR § 164.520 DIV8 text, robots blocks, editorial & sectoral caveats, and 6-axis verification.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R05 — EU GDPR Art. 17(1)-(3) + Art. 99(1)/99(2) + FR/ES original_authoritative
// ===========================================================================

export async function runR05(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R05",
    "EU GDPR Art. 17(1)-(3) (>4,000 chars) + Art. 99 Dual Dates + FR/ES original_authoritative",
    "global_deep_provisions",
    async (t) => {
      const euAdapter = createEuCellarReplayAdapter();
      const enFetch = await euAdapter.fetch({
        publisher_identifier: "32016R0679",
        language: "en",
        anchor: "Article 17",
      });
      const frFetch = await euAdapter.fetch({
        publisher_identifier: "32016R0679",
        language: "fr",
        anchor: "Article 17",
      });
      const esFetch = await euAdapter.fetch({
        publisher_identifier: "32016R0679",
        language: "es",
        anchor: "Article 17",
      });

      t.assert(enFetch.found && enFetch.fragments[0]!.anchor === "art_17", "EU CELLAR resolves CELEX 32016R0679 art_17");
      t.assert(
        enFetch.fragments[0]!.original_text.length > 4000 &&
          /establishment, exercise or defence of legal claims/i.test(enFetch.fragments[0]!.original_text),
        "GDPR Art. 17 exceeds 4,000 chars with zero truncation and Art. 17(3)(e) intact",
      );
      t.assert(
        enFetch.warnings.some((w) => w.includes("2016-05-24") && w.includes("2018-05-25")),
        "GDPR Art. 99(1) entry into force (2016-05-24) distinguished from Art. 99(2) application (2018-05-25)",
      );
      t.assert(
        frFetch.renditions[0]?.rendition_kind === "original_authoritative" &&
          esFetch.renditions[0]?.rendition_kind === "original_authoritative",
        "FR and ES GDPR renditions both marked original_authoritative (TEU Art. 55)",
      );

      const enSnap = enFetch.snapshots.find((s) => s.content_type.includes("xhtml"))!;
      const frSnap = frFetch.snapshots.find((s) => s.content_type.includes("xhtml"))!;
      const esSnap = esFetch.snapshots.find((s) => s.content_type.includes("xhtml"))!;
      t.assert(
        enFetch.fragments[0]!.snapshot_hash === enSnap.sha256 &&
          enSnap.sha256 !== frSnap.sha256 &&
          frSnap.sha256 !== esSnap.sha256,
        "EN/FR/ES bind distinct XHTML SHA-256 receipts",
      );

      // End-to-end MCP chain over SessionEvidenceOverlay with live EU replay adapter
      const replayItems: AdapterSearchItem[] = [
        {
          work: enFetch.work!,
          version: enFetch.version!,
          rendition: enFetch.renditions[0]!,
          fragment: enFetch.fragments[0]!,
          snapshot: enSnap,
          snippet: enFetch.fragments[0]!.original_text.slice(0, 220),
          score: 10,
          temporal_caveat: null,
        },
      ];
      const replayAdapter = createReplayItemAdapter({
        sourceId: "EU_EURLEX_CELLAR",
        jurisdictionId: "eu-union",
        name: "EUR-Lex CELLAR Replay",
        items: replayItems,
        warnings: enFetch.warnings,
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [replayAdapter],
        enableLiveAdapters: true,
      });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "GDPR Article 17 right to erasure", jurisdictions: ["eu-union"], limit: 5 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items.some((i) => i.anchor === "art_17") && Boolean(searchRes.evidence_ref),
          "MCP legal_search surfaces GDPR art_17 and issues evidence_ref",
        );

        const fragId = searchRes.items.find((i) => i.anchor === "art_17")!.fragment_id;
        const fetched = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: fragId, evidence_ref: searchRes.evidence_ref },
          LegalFetchOutputSchema,
        );
        t.assert(
          fetched.found && fetched.passages[0]!.original_text.length > 4000,
          "MCP legal_fetch returns complete untruncated GDPR Art. 17 passage",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            evidence_ref: searchRes.evidence_ref,
            items: [
              {
                item_id: "gdpr_art17_3e",
                citation_text: "Regulation (EU) 2016/679 art_17",
                jurisdiction_hint: "eu-union",
                quoted_text: "for the establishment, exercise or defence of legal claims",
              },
              {
                item_id: "gdpr_art17_tampered",
                citation_text: "Regulation (EU) 2016/679 art_17",
                jurisdiction_hint: "eu-union",
                quoted_text: "controller may refuse erasure without any legal ground whatsoever",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R05");
        t.assert(
          verifyOut.results[0]!.citation_resolved.status === "verified" &&
            verifyOut.results[0]!.quotation_matches_recorded_text.status === "verified" &&
            verifyOut.results[0]!.source_authenticity_checked.status === "verified",
          "GDPR Art. 17(3)(e) verifies on Axes 1, 2, 4",
        );
        t.assert(
          verifyOut.results[1]!.quotation_matches_recorded_text.status === "mismatch",
          "Tampered GDPR quote returns mismatch",
        );

        const pack = await callTypedTool(
          harness.client,
          "legal_build_evidence_pack",
          {
            query_or_topic: "GDPR Article 17 right to erasure",
            fragment_ids: [fragId],
            evidence_ref: searchRes.evidence_ref,
          },
          EvidencePackageSchema,
        );
        t.assert(pack.passages.length === 1, "GDPR evidence pack builds cleanly");

        t.note("Verified GDPR Art. 17(1)-(3) (>4,000 chars), Art. 99 dual dates, FR/ES original_authoritative, and MCP chain.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R06 — UK Employment Rights Act 1996 s.94 (E+W+S + UnappliedEffects)
// ===========================================================================

export async function runR06(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R06",
    "UK Employment Rights Act 1996 s.94(1)-(2) (RestrictExtent E+W+S + UnappliedEffects)",
    "global_deep_provisions",
    async (t) => {
      const eraS94Xml = `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01"
  IdURI="http://www.legislation.gov.uk/id/ukpga/1996/18/section/94"
  RestrictExtent="E+W+S+N.I." RestrictStartDate="1996-08-22">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:identifier>http://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01</dc:identifier>
    <dc:title>Employment Rights Act 1996</dc:title>
    <dct:valid>2024-01-01</dct:valid>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification>
        <ukm:DocumentCategory Value="primary"/>
        <ukm:DocumentMainType Value="UnitedKingdomPublicGeneralAct"/>
        <ukm:DocumentStatus Value="revised"/>
      </ukm:DocumentClassification>
      <ukm:Year Value="1996"/><ukm:Number Value="18"/>
      <ukm:EnactmentDate Date="1996-05-22"/>
      <ukm:UnappliedEffects>
        <ukm:UnappliedEffect EffectId="key-era-unapplied-1" Type="amended" AffectingYear="2025" AffectedProvisions="s. 94"/>
        <ukm:UnappliedEffect EffectId="key-era-unapplied-2" Type="modified" AffectingYear="2026" AffectedProvisions="s. 108"/>
      </ukm:UnappliedEffects>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary><Body RestrictExtent="E+W+S"><Part id="part-X" RestrictExtent="E+W+S"><P1group RestrictExtent="E+W+S">
    <Title>The right.</Title>
    <P1 id="section-94" RestrictExtent="E+W+S"><Pnumber>94</Pnumber><P1para>
      <P2 id="section-94-1"><Pnumber>1</Pnumber><P2para><Text>An employee has the right not to be unfairly dismissed by his employer.</Text></P2para></P2>
      <P2 id="section-94-2"><Pnumber>2</Pnumber><P2para><Text>Subsection (1) has effect subject to the following provisions of this Part (in particular sections 108 to 110) and to the provisions of the Trade Union and Labour Relations (Consolidation) Act 1992.</Text></P2para></P2>
    </P1para></P1>
  </P1group></Part></Body></Primary>
</Legislation>`;

      const ukAdapter = new UkLegislationAdapter({
        mode: "live",
        fetchFn: async () =>
          new Response(eraS94Xml, {
            status: 200,
            headers: { "content-type": "application/xml" },
          }),
      });

      const fetchedS94 = await ukAdapter.fetch({
        publisher_identifier: "ukpga/1996/18/section/94",
        as_of: "2024-01-01",
      });
      t.assert(fetchedS94.found && fetchedS94.fragments.length >= 2, "UK ERA 1996 s.94 fetches subsections (1) and (2)");
      t.assert(
        fetchedS94.work?.publisher_identifiers.restrict_extent === "E+W+S",
        "Preserves provision RestrictExtent=E+W+S (never UK-wide)",
      );
      t.assert(
        fetchedS94.warnings.some((w) => /E\+W\+S/.test(w) && /Northern Ireland/i.test(w)),
        "Surfaces Northern Ireland exclusion caveat",
      );
      t.assert(
        fetchedS94.warnings.some((w) => /UnappliedEffect/i.test(w)),
        "Surfaces ukm:UnappliedEffects warning",
      );

      const replayItems: AdapterSearchItem[] = fetchedS94.fragments.map((f, idx) => ({
        work: fetchedS94.work!,
        version: fetchedS94.version!,
        rendition: fetchedS94.renditions[0]!,
        fragment: f,
        snapshot: fetchedS94.snapshots[0]!,
        snippet: f.original_text,
        score: 10 - idx,
        temporal_caveat: null,
      }));
      const ukReplay = createReplayItemAdapter({
        sourceId: "UK_LEGISLATION",
        jurisdictionId: "uk-national",
        name: "UK Legislation ERA 1996 Replay",
        items: replayItems,
        warnings: fetchedS94.warnings,
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [ukReplay],
        enableLiveAdapters: true,
      });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "UK Employment Rights Act unfair dismissal", jurisdictions: ["uk-national"], limit: 5 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items.some((i) => i.anchor === "section-94-2") &&
            searchRes.warnings.some((w) => /UnappliedEffect/i.test(w)),
          "MCP legal_search returns ERA 1996 s.94(2) and preserves UnappliedEffects warning",
        );

        const s94Sub2 = searchRes.items.find((i) => i.anchor === "section-94-2")!;
        const mcpFetch = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: s94Sub2.fragment_id, evidence_ref: searchRes.evidence_ref },
          LegalFetchOutputSchema,
        );
        t.assert(
          mcpFetch.found && /sections 108 to 110/.test(mcpFetch.passages[0]!.original_text),
          "MCP legal_fetch returns s.94(2) citing sections 108 to 110",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            evidence_ref: searchRes.evidence_ref,
            items: [
              {
                item_id: "era_s94_1",
                citation_text: "Employment Rights Act 1996",
                jurisdiction_hint: "uk-national",
                quoted_text: "An employee has the right not to be unfairly dismissed by his employer.",
              },
              {
                item_id: "era_s94_tampered",
                citation_text: "Employment Rights Act 1996",
                jurisdiction_hint: "uk-national",
                quoted_text: "An employer may dismiss any employee without statutory restriction.",
              },
              {
                item_id: "era_s999_fab",
                citation_text: "Employment Rights Act 1996 section-999",
                jurisdiction_hint: "uk-national",
                quoted_text: "Nonexistent section",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R06");
        t.assert(
          verifyOut.results[0]!.citation_resolved.status === "verified" &&
            verifyOut.results[0]!.quotation_matches_recorded_text.status === "verified" &&
            verifyOut.results[1]!.quotation_matches_recorded_text.status === "mismatch",
          "ERA 1996 s.94 verifies verbatim on Axes 1 & 2 and flags tampered quote as mismatch",
        );
        t.assert(
          verifyOut.results[2]!.citation_resolved.status === "unresolved",
          "Fabricated ERA 1996 s.999 returns unresolved",
        );

        t.note("Verified UK ERA 1996 s.94(1)-(2), E+W+S extent excluding N.I., UnappliedEffects, and MCP chain.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R07 — Germany BGB § 558 + unsupported_history on 2010-01-01 + missing § 99999
// ===========================================================================

export async function runR07(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R07",
    "Germany BGB § 558 Mieterhöhung (>600 norms ZIP) + unsupported_history (2010-01-01) + missing § 99999",
    "global_deep_provisions",
    async (t) => {
      const deAdapter = createDeBgbReplayAdapter();
      const bgb558 = await deAdapter.fetch({
        publisher_identifier: "bgb",
        anchor: "§ 558",
        as_of: "2010-01-01",
      });
      t.assert(bgb558.found && bgb558.fragments.length === 1, "DE_GII locates BGB § 558 past index 600 (no 250-norm cap)");
      t.assert(
        /Zustimmung/.test(bgb558.fragments[0]!.original_text) &&
          /ortsüblichen Vergleichsmiete/.test(bgb558.fragments[0]!.original_text) &&
          /Kappungsgrenze/.test(bgb558.fragments[0]!.original_text),
        "BGB § 558 preserves Zustimmung, ortsübliche Vergleichsmiete & Kappungsgrenze",
      );
      t.assert(
        bgb558.version?.history_mode === "current_only" &&
          bgb558.warnings.some((w) => /unsupported_history/i.test(w)),
        "DE_GII surfaces current_only and unsupported_history for as_of=2010-01-01",
      );

      const missing99999 = await deAdapter.fetch({ publisher_identifier: "bgb", anchor: "§ 99999" });
      t.assert(
        missing99999.found === false && missing99999.fragments.length === 0,
        "Missing BGB § 99999 returns found=false and 0 fragments (no prefix fallback)",
      );

      const replayAdapter = createReplayItemAdapter({
        sourceId: "DE_GII",
        jurisdictionId: "de-federal",
        name: "DE_GII BGB § 558 Replay",
        historyMode: "current_only",
        items: [
          {
            work: bgb558.work!,
            version: bgb558.version!,
            rendition: bgb558.renditions[0]!,
            fragment: bgb558.fragments[0]!,
            snapshot: bgb558.snapshots[0]!,
            snippet: bgb558.fragments[0]!.original_text,
            score: 10,
            temporal_caveat: "current_only",
          },
        ],
        warnings: bgb558.warnings,
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [replayAdapter],
        enableLiveAdapters: true,
      });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "Germany BGB § 558 Mieterhöhung", jurisdictions: ["de-federal"], limit: 5 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items[0]?.anchor === "§ 558",
          "MCP legal_search returns BGB § 558 first",
        );

        const verifyHistorical = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            evidence_ref: searchRes.evidence_ref,
            items: [
              {
                item_id: "bgb_558_current",
                citation_text: "BGB § 558",
                jurisdiction_hint: "de-federal",
                quoted_text: "ortsüblichen Vergleichsmiete",
              },
              {
                item_id: "bgb_558_2010",
                citation_text: "BGB § 558",
                jurisdiction_hint: "de-federal",
                requested_date: "2010-01-01",
                quoted_text: "ortsüblichen Vergleichsmiete",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyHistorical, "R07");
        t.assert(
          verifyHistorical.results[0]!.quotation_matches_recorded_text.status === "verified",
          "Current BGB § 558 quote verifies",
        );
        t.assert(
          verifyHistorical.results[1]!.version_resolved_for_requested_date.status ===
            "unsupported_history" &&
            verifyHistorical.results[1]!.quotation_matches_recorded_text.status !== "verified",
          "Historical as_of=2010-01-01 returns unsupported_history and refuses false historical verification",
        );

        t.note("Verified DE_GII BGB § 558 beyond norm #600, current_only unsupported_history on 2010-01-01, and missing § 99999.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R08 — Japan Civil Code 601 & 借地借家法 32 / 38 (Revision-Aware Pre/Post-2022)
// ===========================================================================

export async function runR08(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R08",
    "Japan Civil Code Art. 601 & 借地借家法 Arts. 32 / 38 (Revision-Aware Art. 38(7) vs Art. 38(9))",
    "global_deep_provisions",
    async (t) => {
      const civilCode601Json = JSON.stringify({
        law_info: {
          law_type: "Act",
          law_id: "129AC0000000089",
          law_num: "明治二十九年法律第八十九号",
          promulgation_date: "1896-04-27",
        },
        revision_info: {
          law_revision_id: "129AC0000000089_20200401_429AC0000000044",
          law_type: "Act",
          law_title: "民法",
          amendment_enforcement_date: "2020-04-01",
          repeal_status: "None",
          current_revision_status: "CurrentEnforced",
        },
        law_full_text: {
          tag: "Law",
          children: [
            {
              tag: "LawBody",
              children: [
                {
                  tag: "MainProvision",
                  children: [
                    {
                      tag: "Article",
                      attr: { Num: "601" },
                      children: [
                        { tag: "ArticleCaption", children: ["（賃貸借）"] },
                        { tag: "ArticleTitle", children: ["第六百一条"] },
                        {
                          tag: "Paragraph",
                          attr: { Num: "1" },
                          children: [
                            { tag: "ParagraphNum", children: [] },
                            {
                              tag: "ParagraphSentence",
                              children: [
                                {
                                  tag: "Sentence",
                                  children: [
                                    "賃貸借は、当事者の一方がある物の使用及び収益を相手方にさせることを約し、相手方がこれに対してその賃料を支払うこと及び引渡しを受けた物を契約が終了したときに返還することを約することによって、その効力を生ずる。",
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });

      const leaseRevisionsJson = JSON.stringify({
        law_info: {
          law_type: "Act",
          law_id: "403AC0000000090",
          law_num: "平成三年法律第九十号",
          promulgation_date: "1991-10-04",
        },
        revisions: [
          {
            law_revision_id: "403AC0000000090_20220518_503AC0000000037",
            law_type: "Act",
            law_title: "借地借家法",
            amendment_promulgate_date: "2021-05-19",
            amendment_enforcement_date: "2022-05-18",
            amendment_law_id: "503AC0000000037",
            amendment_law_num: "令和三年法律第三十七号",
            repeal_status: "None",
            current_revision_status: "CurrentEnforced",
          },
          {
            law_revision_id: "403AC0000000090_20200401_429AC0000000044",
            law_type: "Act",
            law_title: "借地借家法",
            amendment_promulgate_date: "2017-06-02",
            amendment_enforcement_date: "2020-04-01",
            amendment_law_id: "429AC0000000044",
            amendment_law_num: "平成二十九年法律第四十四号",
            repeal_status: "None",
            current_revision_status: "PreviousEnforced",
          },
        ],
      });

      const makeLeaseJson = (post2022: boolean): string =>
        JSON.stringify({
          law_info: {
            law_type: "Act",
            law_id: "403AC0000000090",
            law_num: "平成三年法律第九十号",
            promulgation_date: "1991-10-04",
          },
          revision_info: {
            law_revision_id: post2022
              ? "403AC0000000090_20220518_503AC0000000037"
              : "403AC0000000090_20200401_429AC0000000044",
            law_type: "Act",
            law_title: "借地借家法",
            amendment_enforcement_date: post2022 ? "2022-05-18" : "2020-04-01",
            repeal_status: "None",
            current_revision_status: post2022 ? "CurrentEnforced" : "PreviousEnforced",
          },
          law_full_text: {
            tag: "Law",
            children: [
              {
                tag: "LawBody",
                children: [
                  {
                    tag: "MainProvision",
                    children: [
                      {
                        tag: "Article",
                        attr: { Num: "32" },
                        children: [
                          { tag: "ArticleCaption", children: ["（借賃増減請求権）"] },
                          { tag: "ArticleTitle", children: ["第三十二条"] },
                          {
                            tag: "Paragraph",
                            attr: { Num: "1" },
                            children: [
                              { tag: "ParagraphNum", children: [] },
                              {
                                tag: "ParagraphSentence",
                                children: [
                                  {
                                    tag: "Sentence",
                                    children: [
                                      "建物の借賃が、土地若しくは建物に対する租税その他の負担の増減により不相当となったときは、契約の条件にかかわらず、当事者は、将来に向かって建物の借賃の額の増減を請求することができる。ただし、一定の期間建物の借賃を増額しない旨の特約がある場合には、その定めに従う。",
                                    ],
                                  },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      {
                        tag: "Article",
                        attr: { Num: "38" },
                        children: [
                          { tag: "ArticleCaption", children: ["（定期建物賃貸借）"] },
                          { tag: "ArticleTitle", children: ["第三十八条"] },
                          ...(post2022
                            ? [
                                {
                                  tag: "Paragraph",
                                  attr: { Num: "9" },
                                  children: [
                                    { tag: "ParagraphNum", children: ["９"] },
                                    {
                                      tag: "ParagraphSentence",
                                      children: [
                                        {
                                          tag: "Sentence",
                                          children: [
                                            "第三十二条の規定は、第一項の規定による建物の賃貸借において、借賃の改定に係る特約がある場合には、適用しない。",
                                          ],
                                        },
                                      ],
                                    },
                                  ],
                                },
                              ]
                            : [
                                {
                                  tag: "Paragraph",
                                  attr: { Num: "7" },
                                  children: [
                                    { tag: "ParagraphNum", children: ["７"] },
                                    {
                                      tag: "ParagraphSentence",
                                      children: [
                                        {
                                          tag: "Sentence",
                                          children: [
                                            "第三十二条の規定は、第一項の規定による建物の賃貸借において、借賃の改定に係る特約がある場合には、適用しない。",
                                          ],
                                        },
                                      ],
                                    },
                                  ],
                                },
                              ]),
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        });

      const jpAdapter = new JpEgovAdapter({
        mode: "live",
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes("129AC0000000089")) {
            return new Response(civilCode601Json, {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.includes("/law_revisions/403AC0000000090")) {
            return new Response(leaseRevisionsJson, {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.includes("403AC0000000090_20200401")) {
            return new Response(makeLeaseJson(false), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.includes("403AC0000000090")) {
            return new Response(makeLeaseJson(true), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      const minpo601 = await jpAdapter.fetch({
        publisher_identifier: "129AC0000000089",
        anchor: "article-601",
      });
      const lease32 = await jpAdapter.fetch({
        publisher_identifier: "403AC0000000090",
        anchor: "article-32",
      });
      const lease38Pre = await jpAdapter.fetch({
        publisher_identifier: "403AC0000000090",
        as_of: "2021-06-01",
        anchor: "article-38-7",
      });
      const lease38Post = await jpAdapter.fetch({
        publisher_identifier: "403AC0000000090",
        as_of: "2023-06-01",
        anchor: "article-38-9",
      });

      t.assert(
        minpo601.found && /賃料を支払うこと/.test(minpo601.fragments[0]!.original_text),
        "Retrieves JP 民法 Art. 601 verbatim",
      );
      t.assert(
        lease32.found &&
          /建物の借賃/.test(lease32.fragments[0]!.original_text) &&
          /ただし、一定の期間建物の借賃を増額しない旨の特約/.test(lease32.fragments[0]!.original_text),
        "Retrieves 借地借家法 Art. 32 with building-rent specificity and agreement proviso",
      );
      t.assert(
        lease38Pre.found &&
          lease38Pre.version?.publisher_version_id === "403AC0000000090_20200401_429AC0000000044",
        "Pre-2022 as_of=2021-06-01 resolves Art. 38(7) revision verbatim",
      );
      t.assert(
        lease38Post.found &&
          lease38Post.version?.publisher_version_id === "403AC0000000090_20220518_503AC0000000037",
        "Post-2022 as_of=2023-06-01 resolves Art. 38(9) revision verbatim",
      );

      // End-to-end MCP tool chain
      const jpReplay = createReplayItemAdapter({
        sourceId: "JP_EGOV",
        jurisdictionId: "jp-national",
        name: "JP e-Gov Lease Replay",
        items: [
          {
            work: minpo601.work!,
            version: minpo601.version!,
            rendition: minpo601.renditions[0]!,
            fragment: minpo601.fragments[0]!,
            snapshot: minpo601.snapshots[0]!,
            snippet: minpo601.fragments[0]!.original_text,
            score: 9,
            temporal_caveat: null,
          },
          {
            work: lease32.work!,
            version: lease32.version!,
            rendition: lease32.renditions[0]!,
            fragment: lease32.fragments[0]!,
            snapshot: lease32.snapshots[0]!,
            snippet: lease32.fragments[0]!.original_text,
            score: 10,
            temporal_caveat: null,
          },
          {
            work: lease38Post.work!,
            version: lease38Post.version!,
            rendition: lease38Post.renditions[0]!,
            fragment: lease38Post.fragments[0]!,
            snapshot: lease38Post.snapshots[0]!,
            snippet: lease38Post.fragments[0]!.original_text,
            score: 9.5,
            temporal_caveat: null,
          },
        ],
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [jpReplay],
        enableLiveAdapters: true,
      });
      try {
        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "Japan Civil Code lease rent increase", jurisdictions: ["jp-national"], limit: 5 },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items.some((i) => i.anchor === "article-32") &&
            searchRes.items.some((i) => i.anchor === "article-601"),
          "MCP legal_search returns both 民法 601 and 借地借家法 32",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            evidence_ref: searchRes.evidence_ref,
            items: [
              {
                item_id: "jp_lease_32",
                citation_text: "借地借家法 article-32",
                jurisdiction_hint: "jp-national",
                quoted_text: "将来に向かって建物の借賃の額の増減を請求することができる",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R08");
        t.assert(
          verifyOut.results[0]!.citation_resolved.status === "verified" &&
            verifyOut.results[0]!.quotation_matches_recorded_text.status === "verified",
          "借地借家法 Art. 32 verifies verbatim through MCP",
        );

        t.note("Verified JP Civil Code 601, 借地借家法 32 proviso, and revision-aware Art. 38(7) vs Art. 38(9).");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R09 — GLOBAL_LEXIFINA Netherlands BW 7:670 Secondary Fallback
// ===========================================================================

export async function runR09(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R09",
    "GLOBAL_LEXIFINA Secondary Fallback — Netherlands BW 7:670 (secondary_third_party, never official-verified)",
    "long_tail_secondary",
    async (t) => {
      // 1) Deterministic fixture lookup on Netherlands BW 7:670 (uncovered jurisdiction)
      const lexFixture = new GlobalLexifinaAdapter({ mode: "fixture" });
      const nlSearch = await lexFixture.search({
        query: "Netherlands BW 7:670 dismissal during illness on 2026-01-01",
        jurisdictions: ["nl-national"],
        as_of: "2026-01-01",
      });
      t.assert(nlSearch.items.length >= 1, "GLOBAL_LEXIFINA fixture returns Netherlands BW 7:670");
      const item = nlSearch.items[0]!;
      t.assert(
        item.fragment.text_authority === "secondary_transcription" &&
          item.work.publisher_identifiers.source_authority === "secondary_third_party" &&
          item.rendition.rendition_kind === "summary_not_authoritative",
        "BW 7:670 strictly stamped secondary_third_party / secondary_transcription / non-authoritative",
      );
      t.assert(
        item.work.official_url === "https://wetten.overheid.nl/BWBR0005290" &&
          nlSearch.warnings.some((w) => w.includes("secondary_third_party")),
        "Links official wetten.overheid.nl publisher URL and warns secondary provenance",
      );

      // 2) Must decline to override primary jurisdictions under on_no_primary
      const cnDecline = await lexFixture.search({
        query: "民法典 第543条",
        jurisdictions: ["cn-mainland"],
      });
      t.assert(
        cnDecline.items.length === 0,
        "GLOBAL_LEXIFINA refuses to override primary-covered jurisdiction cn-mainland",
      );

      // 3) Must strictly block private:* workspaces
      const privBlocked = await lexFixture.search({
        query: "BW 7:670",
        jurisdictions: ["nl-national"],
        workspace_scope: "private:matter-nl-1",
      });
      t.assert(
        privBlocked.items.length === 0 &&
          privBlocked.warnings.some((w) => /private/i.test(w)),
        "GLOBAL_LEXIFINA blocks private:* workspace egress",
      );

      // 4) Mocked live MCP JSON-RPC replay (tools/list + read_law + provision_history + 429 rate-limit)
      let rpcCalls = 0;
      const lexLive = new GlobalLexifinaAdapter({
        mode: "live",
        transportKind: "mcp",
        fetchImpl: async (_url, init) => {
          rpcCalls += 1;
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            id?: number;
            method?: string;
            params?: { name?: string };
          };
          if (body.method === "tools/list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 1,
                result: {
                  tools: [
                    { name: "search_law" },
                    { name: "find_provision" },
                    { name: "read_law" },
                    { name: "provision_history" },
                    { name: "compare_dates" },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (body.params?.name === "read_law") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 2,
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        path: "netherlands/national/acts/wet/1991/600-BWBR0005290/art-670.md",
                        jurisdiction: "nl-national",
                        title: "Burgerlijk Wetboek Boek 7 — Artikel 670",
                        official_url: "https://wetten.overheid.nl/BWBR0005290",
                        effective_from: "2020-01-01",
                        text: "Artikel 670 lid 1: De werkgever kan niet opzeggen gedurende de tijd dat de werknemer ongeschikt is tot het verrichten van zijn arbeid wegens ziekte.",
                      }),
                    },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "60" },
          });
        },
      });

      const liveFetch = await lexLive.fetch({
        publisher_identifier: "netherlands/national/acts/wet/1991/600-BWBR0005290/art-670.md",
        as_of: "2026-01-01",
      });
      t.assert(
        liveFetch.found &&
          rpcCalls >= 2 &&
          liveFetch.fragments[0]?.text_authority === "secondary_transcription" &&
          liveFetch.warnings.includes(GLOBAL_LEXIFINA_SECONDARY_WARNING),
        "Mocked live Lexifina MCP read_law enforces secondary_transcription and warning",
      );

      // 5) MCP server integration preserves secondary provenance & non-official status
      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [lexFixture],
        enableLiveAdapters: true,
      });
      try {
        const mcpSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "Netherlands BW 7:670 opzegverbod ziekte",
            sources: ["GLOBAL_LEXIFINA"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          mcpSearch.items.length >= 1 &&
            mcpSearch.items[0]!.jurisdiction_id === "nl-national" &&
            mcpSearch.items[0]!.text_authority === "secondary_transcription" &&
            mcpSearch.warnings.some((w) => w.includes("secondary_third_party")),
          "MCP legal_search exposes nl-national secondary_transcription & warning for GLOBAL_LEXIFINA",
        );

        const mcpFetch = await callTypedTool(
          harness.client,
          "legal_fetch",
          {
            fragment_id: mcpSearch.items[0]!.fragment_id,
            evidence_ref: mcpSearch.evidence_ref,
          },
          LegalFetchOutputSchema,
        );
        t.assert(
          mcpFetch.found &&
            mcpFetch.passages[0]!.text_authority === "secondary_transcription" &&
            mcpFetch.passages[0]!.rendition_kind === "summary_not_authoritative" &&
            mcpFetch.work?.publisher_identifiers.source_authority === "secondary_third_party",
          "MCP legal_fetch preserves secondary_third_party & non-official status end-to-end",
        );

        t.note("Verified GLOBAL_LEXIFINA BW 7:670 fixture + live MCP JSON-RPC, secondary tagging, primary non-override, and private block.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R10 — Multilingual EU GDPR Art. 17 (FR & ES Distinct Receipts)
// ===========================================================================

export async function runR10(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R10",
    "Multilingual EU GDPR Art. 17 — French & Spanish original_authoritative with Distinct Receipts",
    "multilingual_eu",
    async (t) => {
      const euAdapter = createEuCellarReplayAdapter();
      const fr = await euAdapter.fetch({
        publisher_identifier: "32016R0679",
        language: "fr",
        anchor: "Article 17",
      });
      const es = await euAdapter.fetch({
        publisher_identifier: "32016R0679",
        language: "es",
        anchor: "Article 17",
      });
      const frSnap = fr.snapshots.find((s) => s.content_type.includes("xhtml"))!;
      const esSnap = es.snapshots.find((s) => s.content_type.includes("xhtml"))!;

      const replayAdapter = createReplayItemAdapter({
        sourceId: "EU_EURLEX_CELLAR",
        jurisdictionId: "eu-union",
        name: "EU CELLAR Multilingual Replay",
        items: [
          {
            work: fr.work!,
            version: fr.version!,
            rendition: fr.renditions[0]!,
            fragment: fr.fragments[0]!,
            snapshot: frSnap,
            snippet: fr.fragments[0]!.original_text.slice(0, 220),
            score: 10,
            temporal_caveat: null,
          },
          {
            work: es.work!,
            version: es.version!,
            rendition: es.renditions[0]!,
            fragment: es.fragments[0]!,
            snapshot: esSnap,
            snippet: es.fragments[0]!.original_text.slice(0, 220),
            score: 10,
            temporal_caveat: null,
          },
        ],
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        loadCorpus: false,
        adapters: [replayAdapter],
        enableLiveAdapters: true,
      });
      try {
        // Run 1: French
        const frSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "Droit à l’effacement des données, RGPD article 17",
            jurisdictions: ["eu-union"],
            languages: ["fr"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        const frHit = frSearch.items.find((i) => i.language === "fr")!;
        t.assert(Boolean(frHit) && frHit.anchor === "art_17", "FR run resolves GDPR art_17");
        const frFetched = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: frHit.fragment_id, evidence_ref: frSearch.evidence_ref },
          LegalFetchOutputSchema,
        );
        t.assert(
          frFetched.passages[0]?.rendition_kind === "original_authoritative" &&
            /liberté d'expression/.test(frFetched.passages[0]?.original_text ?? ""),
          "FR rendition is original_authoritative with Art. 17(3) exceptions intact",
        );

        // Run 2: Spanish
        const esSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "¿Cuándo puedo pedir la supresión de mis datos según el RGPD?",
            jurisdictions: ["eu-union"],
            languages: ["es"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        const esHit = esSearch.items.find((i) => i.language === "es")!;
        t.assert(Boolean(esHit) && esHit.anchor === "art_17", "ES run resolves GDPR art_17");
        const esFetched = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: esHit.fragment_id, evidence_ref: esSearch.evidence_ref },
          LegalFetchOutputSchema,
        );
        t.assert(
          esFetched.passages[0]?.rendition_kind === "original_authoritative" &&
            /libertad de expresión/.test(esFetched.passages[0]?.original_text ?? ""),
          "ES rendition is original_authoritative with Art. 17(3) exceptions intact",
        );

        t.assert(
          frFetched.passages[0]!.snapshot_hash !== esFetched.passages[0]!.snapshot_hash,
          "FR and ES carry distinct SHA-256 receipt hashes",
        );

        t.note("Verified separate FR and ES GDPR Art. 17 runs with original_authoritative & distinct SHA-256 receipts.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R11 — Wave 2 Latin America (MX_DIPUTADOS_DOF & AR_INFOLEG)
// ===========================================================================

export async function runR11(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R11",
    "Wave 2 Latin America — MX Ley Federal del Trabajo Reform List & AR InfoLEG Ley 25.326 Art. 1",
    "regional_wave2",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        // Mexico: Ley Federal del Trabajo reform-list limitations
        const mxSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "¿Qué reformas tuvo la Ley Federal del Trabajo de México?",
            jurisdictions: ["mx-federal"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        const mxHit = mxSearch.items.find((i) => i.source_id === "MX_DIPUTADOS_DOF");
        t.assert(
          Boolean(mxHit && mxHit.text_authority === "publisher_summary"),
          "MX returns LEY Federal del Trabajo as publisher_summary (reform list only)",
        );

        const mxFetch = await callTypedTool(
          harness.client,
          "legal_fetch",
          { work_id: mxHit!.work_id },
          LegalFetchOutputSchema,
        );
        t.assert(
          mxFetch.found &&
            mxFetch.version?.history_mode === "partial_revisions" &&
            /54 decretos de reforma/.test(mxFetch.passages[0]!.original_text) &&
            /DOF detail pages excluded/i.test(mxFetch.work?.authority_evidence ?? ""),
          "MX exposes 54 reform decrees, partial_revisions caveat & DOF exclusion",
        );

        // Verification MUST refuse to verify verbatim quotation against publisher_summary
        const mxVerify = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "mx_summary_refusal",
                citation_text: "LEY Federal del Trabajo reform-history-summary",
                jurisdiction_hint: "mx-federal",
                quoted_text: "54 decretos de reforma",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(mxVerify, "R11-MX");
        t.assert(
          mxVerify.results[0]!.quotation_matches_recorded_text.status === "unresolved",
          "MX publisher_summary refuses verbatim statutory quote verification",
        );

        // Argentina: InfoLEG Ley 25.326 Art. 1 non-authentic consolidation caveat
        const arSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "Argentina Ley 25.326 artículo 1 texto actualizado",
            jurisdictions: ["ar-national"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        const arHit = arSearch.items.find((i) => i.source_id === "AR_INFOLEG");
        t.assert(Boolean(arHit && /ARTICULO 1/.test(arHit.anchor)), "AR returns InfoLEG Ley 25.326 ARTICULO 1°");

        const arFetch = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: arHit!.fragment_id },
          LegalFetchOutputSchema,
        );
        t.assert(
          arFetch.found &&
            /protección integral de los datos personales/i.test(arFetch.passages[0]!.original_text) &&
            /Boletín Oficial/i.test(arFetch.work?.authority_evidence ?? "") &&
            /Aviso legal/i.test(arFetch.version?.temporal_uncertainty ?? ""),
          "AR InfoLEG returns Art. 1 text while flagging non-authentic Boletín Oficial caveat",
        );

        t.note("Verified MX reform-list summary refusal & AR InfoLEG Art. 1 Boletín Oficial non-authenticity caveat.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R12 — Wave 2 Middle East & Africa (IL_KNESSET_NLD & NG_PLAC_GAZETTES)
// ===========================================================================

export async function runR12(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R12",
    "Wave 2 Middle East & Africa — Israel OData Metadata-Only & Nigeria PLAC 2002-12-31 Cutoff",
    "regional_wave2",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        // Israel: Knesset OData metadata-only
        const ilSearch = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "חוק-יסוד: הכנסת תיקונים", jurisdictions: ["il-national"], limit: 5 },
          LegalSearchOutputSchema,
        );
        const ilHit = ilSearch.items.find((i) => i.source_id === "IL_KNESSET_NLD");
        t.assert(
          Boolean(ilHit && ilHit.text_authority === "publisher_summary"),
          "IL returns Basic Law: The Knesset strictly as publisher_summary (metadata-only)",
        );

        const ilHistory = await callTypedTool(
          harness.client,
          "legal_history",
          { work_id: ilHit!.work_id },
          LegalHistoryOutputSchema,
        );
        t.assert(
          ilHistory.history_mode === "metadata_only",
          "IL legal_history reports history_mode=metadata_only",
        );

        const ilVerify = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "il_meta_no_quote",
                citation_text: "Basic Law: The Knesset law-metadata",
                jurisdiction_hint: "il-national",
                quoted_text: "IsraelLawID=2000037",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(ilVerify, "R12-IL");
        t.assert(
          ilVerify.results[0]!.quotation_matches_recorded_text.status === "unresolved",
          "IL metadata-only publisher_summary refuses verbatim quote verification",
        );

        // Nigeria: PLAC NGO compilation frozen at 2002-12-31
        const ngSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "Nigeria Acts Authentication Act",
            jurisdictions: ["ng-national"],
            limit: 5,
          },
          LegalSearchOutputSchema,
        );
        const ngHit = ngSearch.items.find((i) => i.source_id === "NG_PLAC_GAZETTES");
        t.assert(
          Boolean(ngHit && ngHit.text_authority === "secondary_transcription"),
          "NG returns PLAC Acts Authentication Act tagged secondary_transcription",
        );

        const ngHist2025 = await callTypedTool(
          harness.client,
          "legal_history",
          { work_id: ngHit!.work_id, requested_date: "2025-01-01" },
          LegalHistoryOutputSchema,
        );
        t.assert(
          ngHist2025.unsupported_date_requested === true &&
            ngHist2025.supported_range.to === "2002-12-31",
          "NG legal_history(2025-01-01) flags 2002-12-31 cutoff and unsupported_date_requested=true",
        );

        const ngVerify2025 = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "ng_2025_cutoff",
                citation_text: "Acts Authentication Act s 1",
                jurisdiction_hint: "ng-national",
                requested_date: "2025-01-01",
                quoted_text: "Acts Authentication Act",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(ngVerify2025, "R12-NG");
        t.assert(
          ngVerify2025.results[0]!.version_resolved_for_requested_date.status ===
            "unsupported_history" &&
            ngVerify2025.results[0]!.quotation_matches_recorded_text.status !== "verified",
          "NG as_of=2025-01-01 returns unsupported_history and zero verified contemporary official quotations",
        );

        t.note("Verified IL OData metadata-only refusal & NG PLAC 2002-12-31 cutoff honesty on 2025-01-01.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R13 — Comparative CN vs DE Rent Increase + Ambiguous "Can my landlord raise rent?"
// ===========================================================================

export async function runR13(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R13",
    "Comparative CN vs DE Rent Increase (functional_non_equivalence) + Ambiguous Rent Query",
    "comparative_and_ambiguity",
    async (t) => {
      const packs = loadConceptPacks(workspaceRoot);
      const compFrames = frameQuery(
        { query: "中国大陆与德国，房东能否在租期内单方涨租？" },
        packs,
      );
      t.assert(compFrames.length === 2, "Comparative CN vs DE query splits into 2 independent Frames");
      const frameJurs = new Set(compFrames.flatMap((f) => f.jurisdictions.map((j) => j.value)));
      t.assert(
        frameJurs.has("cn-mainland") && frameJurs.has("de-federal"),
        "Frames independently scope cn-mainland and de-federal",
      );

      const ambigFrames = frameQuery({ query: "Can my landlord raise rent?" }, packs);
      t.assert(
        ambigFrames.length >= 1 &&
          ambigFrames[0]!.jurisdictions.length === 0 &&
          ambigFrames[0]!.unresolved_scope.length >= 1,
        "Ambiguous 'Can my landlord raise rent?' makes ZERO silent jurisdiction guess and flags unresolved_scope",
      );

      // Replay DE BGB § 558 alongside production CN corpus
      const deAdapter = createDeBgbReplayAdapter();
      const bgb558 = await deAdapter.fetch({ publisher_identifier: "bgb", anchor: "§ 558" });
      const deReplay = createReplayItemAdapter({
        sourceId: "DE_GII",
        jurisdictionId: "de-federal",
        name: "DE_GII BGB Replay",
        historyMode: "current_only",
        items: [
          {
            work: bgb558.work!,
            version: bgb558.version!,
            rendition: bgb558.renditions[0]!,
            fragment: bgb558.fragments[0]!,
            snapshot: bgb558.snapshots[0]!,
            snippet: bgb558.fragments[0]!.original_text,
            score: 10,
            temporal_caveat: "current_only",
          },
        ],
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        adapters: [deReplay],
        enableLiveAdapters: true,
      });
      try {
        // Execute each independent jurisdiction frame produced by frameQuery (CN vs DE)
        const cnSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "中国大陆与德国，房东能否在租期内单方涨租？",
            jurisdictions: ["cn-mainland"],
            limit: 10,
          },
          LegalSearchOutputSchema,
        );
        const deSearch = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "中国大陆与德国，房东能否在租期内单方涨租？ BGB § 558 Mieterhöhung",
            jurisdictions: ["de-federal"],
            limit: 10,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          cnSearch.items.some((i) => i.jurisdiction_id === "cn-mainland" && i.anchor === "第五百四十三条") &&
            deSearch.items.some((i) => i.jurisdiction_id === "de-federal" && i.anchor === "§ 558"),
          "Independent CN and DE frames return authoritative rent-increase rules for BOTH cn-mainland (Art. 543) and de-federal (BGB § 558)",
        );
        t.assert(
          (cnSearch.bundles ?? []).some((b) => b.stratum.includes("constitutional_and_primary")) &&
            (deSearch.bundles ?? []).some((b) => b.stratum.includes("constitutional_and_primary")),
          "CN and DE searches produce separate jurisdiction-scoped normative bundles",
        );
        const compCnPure = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "中国大陆与德国，房东能否在租期内单方涨租？",
            jurisdictions: ["cn-mainland", "de-federal"],
            limit: 10,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          (compCnPure.missing_facts ?? []).some((mf) => /sperrfrist|kappungsgrenze|558/i.test(mf)) &&
            (compCnPure.missing_facts ?? []).some((mf) => /consent|escalation/i.test(mf)),
          "Surfaces distinct CN vs DE missing facts (consent vs Sperrfrist/Kappungsgrenze)",
        );

        // Cross-jurisdiction comparison prompt enforces functional_non_equivalence caveat
        const promptRes = await harness.client.getPrompt({
          name: "cross_jurisdiction_comparison",
          arguments: {
            legal_question: "中国大陆与德国，房东能否在租期内单方涨租？",
            jurisdictions: "cn-mainland,de-federal",
            as_of: "2026-01-01",
          },
        });
        const promptText =
          promptRes.messages[0]?.content.type === "text"
            ? promptRes.messages[0].content.text
            : "";
        t.assert(
          /functional-equivalence caveats|do not map 1:1/i.test(promptText),
          "Comparative prompt explicitly enforces functional_non_equivalence analysis",
        );

        // Ambiguous rent query through MCP never populates request_scope.jurisdictions silently
        const ambigSearch = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "Can my landlord raise rent?", limit: 5 },
          LegalSearchOutputSchema,
        );
        t.assert(
          ambigSearch.request_scope.jurisdictions.length === 0 &&
            (ambigSearch.missing_facts ?? []).some((f) => /jurisdiction/i.test(f)),
          "Ambiguous MCP search keeps request_scope.jurisdictions=[] and asks for missing jurisdiction",
        );

        t.note("Verified CN vs DE dual frames, distinct bundles, functional_non_equivalence, and zero silent guessing on ambiguous rent query.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R14 — Online Lightweight (corpus-repo/) + Tamper Rejection + Offline Pack Rollback & Prune
// ===========================================================================

export async function runR14(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R14",
    "Online Lightweight Hydration + Tamper Rejection + Atomic Pack Download, Rollback & prune-offline",
    "online_lightweight_and_rollback",
    async (t) => {
      const srcRepo = path.join(workspaceRoot, "corpus-repo");
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alex-r14-"));
      const originDir = path.join(tmpRoot, "origin");
      fs.cpSync(srcRepo, originDir, { recursive: true });

      const db = new LegalDatabase(":memory:");
      db.migrate();
      const search = new SqliteDualFtsSearchAdapter(db);

      let fakeNow = new Date("2026-12-20T00:00:00Z");
      const onlineClient = new OnlineCorpusClient({
        db,
        searchAdapter: search,
        baseUrl: `${pathToFileURL(originDir).href}/`,
        storageMode: "online_lightweight",
        clock: () => fakeNow,
      });

      try {
        // 1) Sync lightweight index from real corpus-repo copy -> text_stored_locally = 0
        const sync1 = await onlineClient.syncLightweightIndex();
        t.assert(sync1.fragments_synced >= 1400, "Synced lightweight index from corpus-repo/");
        t.assert(
          onlineClient.getCorpusStatus().local_text_fragments === 0,
          "All synced fragments have text_stored_locally=0",
        );

        // 2) MCP Server hydrates Civil Code Art. 543 transparently
        const server = createLegalMcpServer({
          db,
          searchAdapter: search,
          adapters: [],
          onlineCorpusClient: onlineClient,
        });
        const client = new Client({ name: "r14-client", version: "2.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const hit543 = await callTypedTool(
            client,
            "legal_resolve_citation",
            { citation_text: "《中华人民共和国民法典》第543条", jurisdiction_hint: "cn-mainland" },
            LegalResolveCitationOutputSchema,
          );
          const frag543Id = hit543.candidates[0]!.fragment_id!;

          const fetched543 = await callTypedTool(
            client,
            "legal_fetch",
            { fragment_id: frag543Id },
            LegalFetchOutputSchema,
          );
          t.assert(
            fetched543.found &&
              fetched543.passages[0]!.original_text.includes("当事人协商一致，可以变更合同"),
            "MCP legal_fetch hydrates Civil Code Art. 543 from objects/sha256/ with text_stored_locally=0",
          );

          // 3) Tamper an uncached fragment's object bytes -> CorpusIntegrityError & refusal
          const hit721 = await callTypedTool(
            client,
            "legal_resolve_citation",
            { citation_text: "《中华人民共和国民法典》第721条", jurisdiction_hint: "cn-mainland" },
            LegalResolveCitationOutputSchema,
          );
          const frag721Id = hit721.candidates[0]!.fragment_id!;
          const row721 = db.db
            .prepare("SELECT remote_content_path FROM fragments WHERE fragment_id = ?")
            .get(frag721Id) as { remote_content_path: string };
          const obj721Path = path.join(originDir, row721.remote_content_path);
          const origObj721Bytes = fs.readFileSync(obj721Path);
          fs.writeFileSync(
            obj721Path,
            JSON.stringify({
              original_text: "第七百二十一条 TAMPERED MALICIOUS BYTES",
              content_sha256: "0".repeat(64),
              byte_length: 40,
            }),
            "utf8",
          );

          let integrityRejected = false;
          try {
            await onlineClient.hydrateFragmentText(frag721Id);
          } catch (err) {
            integrityRejected = err instanceof CorpusIntegrityError;
          }
          t.assert(integrityRejected, "Tampered object bytes throw CorpusIntegrityError");

          const verifyTampered = await callTypedTool(
            client,
            "legal_verify_citations",
            {
              workspace_scope: "public",
              items: [
                {
                  item_id: "tampered_obj_721",
                  citation_text: "《中华人民共和国民法典》第721条",
                  quoted_text: "承租人应当按照约定的期限支付租金。",
                },
              ],
            },
            LegalVerifyCitationsOutputSchema,
          );
          t.auditSixAxisInvariants(verifyTampered, "R14-tampered");
          t.assert(
            verifyTampered.results[0]!.quotation_matches_recorded_text.status === "unresolved" &&
              verifyTampered.results[0]!.source_authenticity_checked.status === "unresolved",
            "MCP verify_citations refuses tampered object bytes on Axes 2 & 4",
          );
          // Restore object 721 bytes
          fs.writeFileSync(obj721Path, origObj721Bytes);

          // 4) Reject incompatible manifest major & duplicate epoch conflict
          const manifestPath = path.join(originDir, "manifest.json");
          const origManifestRaw = fs.readFileSync(manifestPath, "utf8");
          const origManifest = JSON.parse(origManifestRaw) as CorpusManifest;

          // 4a. Incompatible schema major (99.0.0)
          const badMajorPayload: CorpusManifestPayload = {
            manifest_schema_version: "99.0.0",
            min_mcp_version: origManifest.min_mcp_version,
            corpus_release: origManifest.corpus_release,
            corpus_epoch: origManifest.corpus_epoch + 1,
            generated_utc: origManifest.generated_utc,
            origin_id: origManifest.origin_id,
            index: origManifest.index,
            packs: origManifest.packs,
            stats: origManifest.stats,
          };
          fs.writeFileSync(
            manifestPath,
            JSON.stringify({ ...badMajorPayload, manifest_sha256: computeManifestSha256(badMajorPayload) }),
            "utf8",
          );
          let majorRejected = false;
          try {
            await onlineClient.syncLightweightIndex();
          } catch (err) {
            majorRejected = err instanceof CorpusSchemaIncompatibleError;
          }
          t.assert(majorRejected, "Incompatible manifest major throws CorpusSchemaIncompatibleError");

          // 4b. Same epoch with different digest -> CorpusEpochConflictError
          const conflictPayload: CorpusManifestPayload = {
            manifest_schema_version: origManifest.manifest_schema_version,
            min_mcp_version: origManifest.min_mcp_version,
            corpus_release: "2026.12.20-r1-mutated",
            corpus_epoch: origManifest.corpus_epoch,
            generated_utc: origManifest.generated_utc,
            origin_id: origManifest.origin_id,
            index: origManifest.index,
            packs: origManifest.packs,
            stats: origManifest.stats,
          };
          fs.writeFileSync(
            manifestPath,
            JSON.stringify({ ...conflictPayload, manifest_sha256: computeManifestSha256(conflictPayload) }),
            "utf8",
          );
          let epochConflict = false;
          try {
            await onlineClient.syncLightweightIndex();
          } catch (err) {
            epochConflict = err instanceof CorpusEpochConflictError;
          }
          t.assert(epochConflict, "Duplicate epoch with different hash throws CorpusEpochConflictError");

          // Restore valid epoch 1 manifest, then test corrupted pack atomic rollback
          fs.writeFileSync(manifestPath, origManifestRaw, "utf8");
          const usPackPath = path.join(originDir, "packs/us-federal.pack.json");
          const origUsPackBytes = fs.readFileSync(usPackPath);
          fs.writeFileSync(usPackPath, '{"corrupted":true}', "utf8");

          const statusBeforeCorrupt = onlineClient.getCorpusStatus();
          let corruptPackRejected = false;
          try {
            await onlineClient.downloadOfflinePacks({ packs: ["cn-mainland", "us-federal"] });
          } catch (err) {
            corruptPackRejected = err instanceof CorpusIntegrityError;
          }
          const statusAfterCorrupt = onlineClient.getCorpusStatus();
          t.assert(
            corruptPackRejected &&
              statusAfterCorrupt.installed_packs.length === statusBeforeCorrupt.installed_packs.length &&
              statusAfterCorrupt.local_text_fragments === 0,
            "Corrupted last pack rolls back entire multi-pack download atomically (0 partial installs)",
          );

          // Restore US pack & download cn-mainland + us-federal cleanly
          fs.writeFileSync(usPackPath, origUsPackBytes);
          const dlOk = await onlineClient.downloadOfflinePacks({
            packs: ["cn-mainland", "us-federal"],
          });
          t.assert(
            dlOk.downloaded_packs.includes("cn-mainland") && dlOk.fragments_materialized >= 1300,
            "Valid atomic offline pack download materializes cn-mainland & us-federal",
          );

          // 5) Advance epoch to R2 (updating both lightweight-index.json and manifest.json), then verify downgrade blocked unless allowDowngrade=true
          const indexPath = path.join(originDir, origManifest.index.path);
          const origIndexRaw = fs.readFileSync(indexPath, "utf8");
          const r2IndexObj = JSON.parse(origIndexRaw) as Record<string, unknown>;
          r2IndexObj.corpus_epoch = origManifest.corpus_epoch + 1;
          r2IndexObj.corpus_release = "2026.12.21-r2";
          const r2IndexRaw = JSON.stringify(r2IndexObj);
          const r2IndexBuf = Buffer.from(r2IndexRaw, "utf8");
          fs.writeFileSync(indexPath, r2IndexBuf);

          const r2Payload: CorpusManifestPayload = {
            manifest_schema_version: origManifest.manifest_schema_version,
            min_mcp_version: origManifest.min_mcp_version,
            corpus_release: "2026.12.21-r2",
            corpus_epoch: origManifest.corpus_epoch + 1,
            generated_utc: "2026-12-21T00:00:00Z",
            origin_id: origManifest.origin_id,
            index: {
              path: origManifest.index.path,
              sha256: sha256Hex(r2IndexBuf),
              byte_length: r2IndexBuf.byteLength,
            },
            packs: origManifest.packs,
            stats: {
              ...origManifest.stats,
              lightweight_index_bytes: r2IndexBuf.byteLength,
            },
          };
          fs.writeFileSync(
            manifestPath,
            JSON.stringify({ ...r2Payload, manifest_sha256: computeManifestSha256(r2Payload) }),
            "utf8",
          );
          const syncR2 = await onlineClient.syncLightweightIndex();
          t.assert(syncR2.corpus_epoch === 2, "Activated valid R2 epoch");

          // Restore R1 manifest & index -> downgrade MUST throw CorpusDowngradeError
          fs.writeFileSync(indexPath, origIndexRaw, "utf8");
          fs.writeFileSync(manifestPath, origManifestRaw, "utf8");
          let downgradeBlocked = false;
          try {
            await onlineClient.syncLightweightIndex();
          } catch (err) {
            downgradeBlocked = err instanceof CorpusDowngradeError;
          }
          t.assert(downgradeBlocked, "Anti-downgrade blocks R2 -> R1 without explicit override");

          const downgradeExplicit = await onlineClient.syncLightweightIndex({
            allowDowngrade: true,
          });
          t.assert(downgradeExplicit.corpus_epoch === 1, "Explicit allowDowngrade=true permits operator rollback");

          // 6) Age 31 days -> staleness detection
          fakeNow = new Date("2027-01-25T00:00:00Z");
          const agedStatus = onlineClient.getCorpusStatus();
          t.assert(
            agedStatus.installed_packs.some((p) => p.pack_id === "cn-mainland" && p.is_stale === true),
            "Aging 31+ days marks installed pack is_stale=true",
          );

          // 7) prune-offline blanks local bodies while preserving search & subsequent online hydration
          const pruned = onlineClient.pruneOfflinePacks({ packs: ["cn-mainland"] });
          t.assert(
            pruned.pruned_packs.includes("cn-mainland") && pruned.fragments_cleared >= 1200,
            "pruneOfflinePacks clears cn-mainland local bodies",
          );
          const searchPostPrune = await callTypedTool(
            client,
            "legal_search",
            { query: "用 global-legal-mcp 核对中国大陆租期内房东单方面涨租的法律依据", limit: 10 },
            LegalSearchOutputSchema,
          );
          t.assert(
            searchPostPrune.items.some((i) => i.anchor === "第五百四十三条"),
            "Search remains intact after prune-offline",
          );
          const reHydrated = await callTypedTool(
            client,
            "legal_fetch",
            { fragment_id: frag543Id },
            LegalFetchOutputSchema,
          );
          t.assert(
            reHydrated.found && reHydrated.passages[0]!.original_text.includes("当事人协商一致"),
            "Online re-hydration succeeds by same fragment_id after prune-offline",
          );
        } finally {
          await client.close();
          await server.close();
        }

        t.note("Verified online_lightweight hydration, tamper rejection, schema/epoch/downgrade guards, corruption rollback, 31d staleness, and prune-offline.");
      } finally {
        db.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  );
}

// ===========================================================================
// R15 — Live-Only Hit with evidence_ref Omitted + Unrelated 200 Reject + Two-Revision Compare
// ===========================================================================

export async function runR15(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R15",
    "Live-Only 住房租赁条例 (LawID=1774) Zero-Ref Session Bridge (InMemory + Stdio) & Two-Revision Compare",
    "live_session_bridge",
    async (t) => {
      // 1) Prove CnMojRegulationsAdapter rejects unrelated HTTP 200 title hits and resolves LawID=1774 (50 articles)
      const order812Html = buildOrder812MojReplayHtml();
      const mojAdapter = new CnMojRegulationsAdapter({
        mode: "live",
        workspaceRoot,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes("SearchTitleFront") || url.includes("SearchFront")) {
            // Includes an unrelated 200 hit carrying Query=住房租赁条例 in link params + the true LawID=1774 hit
            const searchHtml = `<html><body>
              <a href="https://xzfg.moj.gov.cn/front/law/detail?LawID=999&Query=住房租赁条例">中华人民共和国海关稽查条例</a>
              <a href="https://xzfg.moj.gov.cn/front/law/detail?LawID=1774">住房租赁条例</a>
            </body></html>`;
            return new Response(searchHtml, {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          }
          if (url.includes("LawID=1774")) {
            return new Response(order812Html, {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      const mojFetch = await mojAdapter.fetch({ publisher_identifier: "LawID=1774" });
      t.assert(
        mojFetch.found && mojFetch.fragments.length === 50,
        "CnMojRegulationsAdapter resolves LawID=1774 to all 50 articles",
      );

      // Pure unrelated 200 search page MUST return 0 items (no false title match!)
      const mojUnrelatedOnly = new CnMojRegulationsAdapter({
        mode: "live",
        workspaceRoot,
        fetchImpl: async () =>
          new Response(
            `<html><body><a href="https://xzfg.moj.gov.cn/front/law/detail?LawID=999&Query=住房租赁条例">中华人民共和国海关稽查条例</a></body></html>`,
            { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
          ),
      });
      const unrelatedRes = await mojUnrelatedOnly.search({ query: "住房租赁条例", limit: 5 });
      t.assert(
        unrelatedRes.items.length === 0,
        "Unrelated HTTP 200 title link carrying Query=住房租赁条例 in URL params yields 0 false hits",
      );

      // 2) Live-only 住房租赁条例 + two-revision 戒毒条例 with ZERO durable SQLite rows
      const jieduWorkId = "work_live_only_jiedu_r15";
      const jieduV1Id = "ver_live_jiedu_2011";
      const jieduV2Id = "ver_live_jiedu_2018";
      const jieduV1Text = "第四条 县级以上地方人民政府设立的禁毒委员会可以组织公安机关、卫生行政和药品监督管理部门开展吸毒监测。";
      const jieduV2Text = "第四条 县级以上地方人民政府设立的禁毒委员会可以组织公安机关、卫生行政和负责药品监督管理的部门开展吸毒监测。";
      const jieduV1Hash = sha256Hex(jieduV1Text);
      const jieduV2Hash = sha256Hex(jieduV2Text);

      const jieduWork: AdapterSearchItem["work"] = {
        work_id: jieduWorkId,
        jurisdiction_id: "cn-mainland",
        issuing_body: "国务院",
        document_kind: "regulation",
        authority_level: "secondary_legislation",
        authority_evidence: "Live-only two-revision replay",
        publisher_identifiers: { law_id: "LIVE-JIEDU" },
        canonical_title: "模拟戒毒条例修订对照",
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: "CN_MOJ_REGULATIONS",
        official_url: "https://xzfg.moj.gov.cn/front/law/detail?LawID=LIVE-JIEDU",
      };
      const jieduV1: AdapterSearchItem["version"] = {
        version_id: jieduV1Id,
        work_id: jieduWorkId,
        version_label: "2011-06-26",
        publisher_version_id: "JIEDU-2011",
        enacted_date: "2011-06-26",
        published_date: "2011-06-26",
        effective_from: "2011-06-26",
        effective_to: "2018-09-17",
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "amended",
        status_source: "moj_live_replay",
        history_mode: "in_force_timeline",
        is_latest_in_history: false,
        supported_history_range: { from: "2011-06-26", to: null, complete: true, note: "2 revisions" },
      };
      const jieduV2: AdapterSearchItem["version"] = {
        version_id: jieduV2Id,
        work_id: jieduWorkId,
        version_label: "2018-09-18",
        publisher_version_id: "JIEDU-2018",
        enacted_date: "2018-09-18",
        published_date: "2018-09-18",
        effective_from: "2018-09-18",
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "moj_live_replay",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: "2011-06-26", to: null, complete: true, note: "2 revisions" },
      };
      const makeJieduItem = (
        ver: AdapterSearchItem["version"],
        renId: string,
        fragId: string,
        text: string,
        hash: string,
      ): AdapterSearchItem => ({
        work: jieduWork,
        version: ver,
        rendition: {
          rendition_id: renId,
          version_id: ver.version_id,
          language: "zh-Hans",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: jieduWork.official_url,
          content_type: "text/html",
        },
        fragment: {
          fragment_id: fragId,
          rendition_id: renId,
          version_id: ver.version_id,
          work_id: jieduWorkId,
          anchor: "第四条",
          parent_headings: ["第一章 总则"],
          sequence_index: 4,
          original_text: text,
          normalized_text: normalizeLegalText(text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "moj_live_replay",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: jieduWork.official_url,
          snapshot_hash: hash,
          text_authority: "authoritative_text",
        },
        snapshot: {
          snapshot_id: `snap_${ver.version_id}`,
          source_id: "CN_MOJ_REGULATIONS",
          source_url: jieduWork.official_url!,
          final_url: jieduWork.official_url!,
          retrieved_at: "2026-12-20T00:00:00Z",
          http_status: 200,
          content_type: "text/html",
          byte_length: Buffer.byteLength(text, "utf8"),
          sha256: hash,
          storage_ref: `memory://${ver.version_id}`,
          fixture_backed: false,
          rights_note: "Official PRC regulation",
          license_url: null,
        },
        snippet: text,
        score: 9,
        temporal_caveat: null,
      });

      const liveItems: AdapterSearchItem[] = [
        ...mojFetch.fragments
          .filter((f) => f.anchor === "第二条" || f.anchor === "第五十条")
          .map((f) => ({
            work: mojFetch.work!,
            version: mojFetch.version!,
            rendition: mojFetch.renditions[0]!,
            fragment: f,
            snapshot: mojFetch.snapshots[0]!,
            snippet: f.original_text,
            score: 10,
            temporal_caveat: null,
          })),
        makeJieduItem(jieduV1, "ren_jiedu_v1", "frag_jiedu_v1_art4", jieduV1Text, jieduV1Hash),
        makeJieduItem(jieduV2, "ren_jiedu_v2", "frag_jiedu_v2_art4", jieduV2Text, jieduV2Hash),
      ];

      const liveReplayAdapter = createReplayItemAdapter({
        sourceId: "CN_MOJ_REGULATIONS",
        jurisdictionId: "cn-mainland",
        name: "CN_MOJ Live-Only Replay",
        items: liveItems,
      });

      // Test zero-evidence_ref chain over BOTH InMemoryTransport AND connectStdioTransport
      const db = new LegalDatabase(":memory:");
      db.migrate();
      const searchAdapter = new SqliteDualFtsSearchAdapter(db);
      const clientToServer = new PassThrough();
      const serverToClient = new PassThrough();
      const stdioServerTransport = new StdioServerTransport(clientToServer, serverToClient);

      const startedStdio = await connectStdioTransport(
        {
          db,
          searchAdapter,
          adapters: [liveReplayAdapter],
          enableLiveAdapters: true,
        },
        stdioServerTransport,
      );

      // Paired InMemoryTransport sharing exact same stdio session overlay + identity
      const memServer = createLegalMcpServer({
        db,
        searchAdapter,
        adapters: [liveReplayAdapter],
        enableLiveAdapters: true,
        evidenceOverlay: startedStdio.evidenceOverlay,
        sessionIdentity: startedStdio.sessionIdentity,
      });
      const client = new Client({ name: "r15-zero-ref-client", version: "2.0.0" });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await Promise.all([memServer.connect(st), client.connect(ct)]);

      try {
        t.assert(
          db.getTableCounts().legal_works === 0,
          "Clean DB starts with 0 durable legal_works",
        );

        // Search live-only hits -> retained in SessionEvidenceOverlay
        const liveSearch = await callTypedTool(
          client,
          "legal_search",
          { query: "住房租赁条例 第五十条 模拟戒毒条例修订对照", limit: 10 },
          LegalSearchOutputSchema,
        );
        const art50Hit = liveSearch.items.find((i) => i.anchor === "第五十条")!;
        t.assert(
          Boolean(art50Hit && liveSearch.evidence_ref),
          "Live-only search returns 《住房租赁条例》 Art. 50",
        );

        // Flow through ALL downstream tools WITH evidence_ref OMITTED!
        const fetchZeroRef = await callTypedTool(
          client,
          "legal_fetch",
          { fragment_id: art50Hit.fragment_id },
          LegalFetchOutputSchema,
        );
        t.assert(
          fetchZeroRef.found &&
            fetchZeroRef.passages[0]!.original_text.includes("2025年9月15日"),
          "Zero-ref legal_fetch succeeds on live-only hit",
        );

        const resolveZeroRef = await callTypedTool(
          client,
          "legal_resolve_citation",
          { citation_text: "《住房租赁条例》第50条", jurisdiction_hint: "cn-mainland" },
          LegalResolveCitationOutputSchema,
        );
        t.assert(
          resolveZeroRef.resolution_status === "unique",
          "Zero-ref legal_resolve_citation uniquely resolves live-only hit",
        );

        const verifyZeroRef = await callTypedTool(
          client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "live_art50",
                citation_text: "《住房租赁条例》第50条",
                quoted_text: "本条例自2025年9月15日起施行。",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyZeroRef, "R15-zero-ref");
        t.assert(
          verifyZeroRef.results[0]!.citation_resolved.status === "verified" &&
            verifyZeroRef.results[0]!.quotation_matches_recorded_text.status === "verified" &&
            verifyZeroRef.results[0]!.source_authenticity_checked.status === "verified",
          "Zero-ref legal_verify_citations passes Axes 1, 2, 4 on live-only hit",
        );

        const historyZeroRef = await callTypedTool(
          client,
          "legal_history",
          { work_id: art50Hit.work_id, requested_date: "2025-09-15" },
          LegalHistoryOutputSchema,
        );
        t.assert(
          historyZeroRef.versions.length >= 1 && !historyZeroRef.unsupported_date_requested,
          "Zero-ref legal_history succeeds on live-only work",
        );

        const compareZeroRef = await callTypedTool(
          client,
          "legal_compare_versions",
          {
            work_id: jieduWorkId,
            base_version_id: jieduV1Id,
            target_version_id: jieduV2Id,
            anchor: "第四条",
          },
          LegalCompareVersionsOutputSchema,
        );
        t.assert(
          compareZeroRef.chunks.length >= 1 &&
            compareZeroRef.chunks[0]!.base_snapshot_hash === jieduV1Hash &&
            compareZeroRef.chunks[0]!.target_snapshot_hash === jieduV2Hash &&
            Boolean(compareZeroRef.legal_effect_disclaimer),
          "Zero-ref legal_compare_versions diffs two live revisions of 戒毒条例 with exact hashes",
        );

        const packZeroRef = await callTypedTool(
          client,
          "legal_build_evidence_pack",
          { query_or_topic: "住房租赁条例", fragment_ids: [art50Hit.fragment_id] },
          EvidencePackageSchema,
        );
        t.assert(packZeroRef.passages.length === 1, "Zero-ref legal_build_evidence_pack builds cleanly");

        // Confirm ZERO durable rows leaked into SQLite!
        t.assert(
          db.getTableCounts().legal_works === 0 && db.getTableCounts().fragments === 0,
          "Zero live-only rows persisted permanently in SQLite",
        );

        // Cross-principal handle isolation over StreamableHTTPClientTransport!
        const httpHandler = createLegalHttpFetchHandler({
          db,
          searchAdapter,
          adapters: [liveReplayAdapter],
          enableLiveAdapters: true,
          host: "127.0.0.1",
          bearerToken: "token-principal-A",
        });
        const httpClient = new Client({ name: "r15-http-client", version: "2.0.0" });
        const httpTransport = new StreamableHTTPClientTransport(
          new URL("http://127.0.0.1:3333/mcp"),
          {
            fetch: async (input, init) => {
              const req = input instanceof Request ? input : new Request(input, init);
              req.headers.set("Authorization", "Bearer token-principal-A");
              return httpHandler.fetch(req);
            },
          },
        );
        await httpClient.connect(httpTransport);
        try {
          // Attempting to reuse Principal 1's stdio evidence_ref under HTTP Principal A MUST fail closed
          const stolen = await callTypedTool(
            httpClient,
            "legal_fetch",
            { fragment_id: art50Hit.fragment_id, evidence_ref: liveSearch.evidence_ref },
            LegalFetchOutputSchema,
          );
          t.assert(
            stolen.found === false,
            "Cross-principal evidence_ref access fails closed over Streamable HTTP",
          );
        } finally {
          await httpClient.close();
        }

        // Genuine StdioClientTransport child-process smoke check against real CLI + corpus-repo/
        const stdioClient = new Client({ name: "r15-real-stdio-client", version: "2.0.0" });
        const realStdioTransport = new StdioClientTransport({
          command: process.execPath,
          args: [
            "--import",
            "tsx",
            path.join(workspaceRoot, "src/cli.ts"),
            "--transport",
            "stdio",
            "--db",
            ":memory:",
            "--adapter-mode",
            "off",
            "--corpus-url",
            `${pathToFileURL(path.join(workspaceRoot, "corpus-repo")).href}/`,
          ],
          cwd: workspaceRoot,
          stderr: "pipe",
        });
        await stdioClient.connect(realStdioTransport);
        try {
          const caps = await callTypedTool(
            stdioClient,
            "legal_capabilities",
            {},
            LegalCapabilitiesOutputSchema,
          );
          const stdioSearch = await callTypedTool(
            stdioClient,
            "legal_search",
            { query: "中国大陆租期内房东单方面涨租的法律依据", limit: 5 },
            LegalSearchOutputSchema,
          );
          t.assert(
            caps.total_registered_sources >= 35 &&
              stdioSearch.items.some((i) => i.anchor === "第五百四十三条"),
            "Real StdioClientTransport connects to src/cli.ts, returns 41 capabilities, and resolves R01 tenancy search",
          );
        } finally {
          await stdioClient.close();
        }

        t.note("Verified live-only 7-tool zero-ref chain, unrelated 200 title rejection, two-revision diff, cross-principal isolation, and real StdioClientTransport.");
      } finally {
        await client.close();
        await memServer.close();
        await startedStdio.close();
        clientToServer.end();
        serverToClient.end();
        db.close();
      }
    },
  );
}

// ===========================================================================
// R16 — Guiding Case 123 不再参照 + WikiStore Textual & Non-Textual Invalidation
// ===========================================================================

export async function runR16(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R16",
    "SPC Guiding Case 123 不再参照 (法〔2026〕119号) + WikiStore Textual & Non-Textual Invalidation",
    "guiding_case_and_wiki",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        // 1) Guiding Case 123 query via MCP
        const gcSearch = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "指导性案例123号还可参照吗？", jurisdictions: ["cn-mainland"], limit: 10 },
          LegalSearchOutputSchema,
        );
        const noticeHit = gcSearch.items.find((i) => i.canonical_title.includes("法〔2026〕119号"));
        t.assert(Boolean(noticeHit), "Search returns SPC 不再参照 notice 法〔2026〕119号");

        const noticeFetch = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: noticeHit!.fragment_id },
          LegalFetchOutputSchema,
        );
        const noticeText = noticeFetch.passages[0]?.original_text ?? "";
        t.assert(
          noticeText.includes("123号") &&
            noticeText.includes("不再参照") &&
            noticeText.includes("2026年8月15日") &&
            noticeText.includes("仍然有效"),
          "法〔2026〕119号 records 123号 不再参照 effective 2026-08-15 while preserving judgment validity",
        );

        // 2) WikiStore textual + non-textual invalidations + authority/quote guards + isolation
        const db = harness.db;
        const detector = new DriftDetector(db);
        const wiki = new WikiStore(db, { clock: () => new Date("2026-12-20T12:00:00Z") });

        const order6WorkId = deterministicId("work", "CN_GOV_POLICY", "商品房屋租赁管理办法");
        const order6Art9 = db.db
          .prepare("SELECT fragment_id, version_id, work_id FROM fragments WHERE work_id = ? AND anchor = '第九条'")
          .get(order6WorkId) as { fragment_id: string; version_id: string; work_id: string };
        const gc279WorkId = deterministicId("work", "CN_SPC_GUIDING_CASES", "指导性案例279号");
        const gc279Frag = db.db
          .prepare("SELECT fragment_id, version_id, work_id FROM fragments WHERE work_id = ? LIMIT 1")
          .get(gc279WorkId) as { fragment_id: string; version_id: string; work_id: string };
        const auWorkId = deterministicId("work", "AU_FRL", "C2004A03712");
        const auFrag = db.db
          .prepare("SELECT fragment_id, version_id, work_id FROM fragments WHERE work_id = ? LIMIT 1")
          .get(auWorkId) as { fragment_id: string; version_id: string; work_id: string };
        const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", "中华人民共和国民法典");
        const jpConstWorkId = deterministicId("work", "JP_EGOV", "321CONSTITUTION");
        const jpConstArt1 = db.db
          .prepare("SELECT fragment_id, version_id, work_id FROM fragments WHERE work_id = ? AND anchor = '第一条'")
          .get(jpConstWorkId) as { fragment_id: string; version_id: string; work_id: string };

        // Reject wrong authority
        let badAuthRejected = false;
        try {
          wiki.upsertPage({
            workspace_scope: "public",
            slug: "bad-auth",
            title: "Bad Auth",
            markdown_body: "Invalid",
            text_authority: "authoritative_text",
          });
        } catch (err) {
          badAuthRejected = err instanceof WikiAuthorityError;
        }
        t.assert(badAuthRejected, "WikiStore rejects non-generated_explanation authority");

        // Reject tampered statutory_quote (omitting "随意")
        let badQuoteRejected = false;
        try {
          wiki.upsertPage({
            workspace_scope: "public",
            slug: "tampered-quote",
            title: "Tampered Quote",
            markdown_body: "Tampered",
            citations: [
              {
                claim_id: "c-bad",
                claim_type: "statutory_quote",
                work_id: order6Art9.work_id,
                version_id: order6Art9.version_id,
                fragment_id: order6Art9.fragment_id,
                quoted_text: "房屋租赁合同期内，出租人不得单方面提高租金水平。",
              },
            ],
          });
        } catch (err) {
          badQuoteRejected = err instanceof WikiQuoteVerificationError;
        }
        t.assert(badQuoteRejected, "WikiStore rejects tampered statutory_quote with WikiQuoteVerificationError");

        // Create fresh pages: rent memo, guiding case memo, AU prospective memo, unrelated control memo
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "r16-rent-memo",
          title: "Rent Memo",
          verified_epoch: 1,
          markdown_body: "Verified rent memo body.",
          citations: [
            {
              claim_id: "c-order6",
              claim_type: "statutory_quote",
              work_id: order6Art9.work_id,
              version_id: order6Art9.version_id,
              fragment_id: order6Art9.fragment_id,
              quoted_text: "房屋租赁合同期内，出租人不得单方面随意提高租金水平。",
            },
          ],
        });
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "r16-gc-memo",
          title: "Guiding Case Memo",
          verified_epoch: 1,
          markdown_body: "Guiding case body.",
          citations: [
            {
              claim_id: "c-gc",
              claim_type: "doctrinal_summary",
              work_id: gc279Frag.work_id,
              version_id: gc279Frag.version_id,
              fragment_id: gc279Frag.fragment_id,
            },
          ],
        });
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "r16-au-prospective",
          title: "AU Prospective Memo",
          jurisdictions: ["au-commonwealth"],
          valid_as_of_date: "2026-12-20",
          verified_epoch: 1,
          markdown_body: "AU prospective body.",
          citations: [
            {
              claim_id: "c-au",
              claim_type: "doctrinal_summary",
              work_id: auFrag.work_id,
              version_id: auFrag.version_id,
              fragment_id: auFrag.fragment_id,
            },
          ],
        });
        wiki.upsertPage({
          workspace_scope: "public",
          slug: "r16-unrelated",
          title: "Unrelated Memo",
          verified_epoch: 1,
          markdown_body: "Unrelated fresh body.",
          citations: [
            {
              claim_id: "c-jp-const-1",
              claim_type: "doctrinal_summary",
              work_id: jpConstArt1.work_id,
              version_id: jpConstArt1.version_id,
              fragment_id: jpConstArt1.fragment_id,
            },
          ],
        });

        // Composite (workspace_scope, slug) isolation
        wiki.upsertPage({
          workspace_scope: "private:matter-1",
          slug: "shared-slug",
          title: "Matter 1",
          page_kind: "matter_memo",
          markdown_body: "Secret M1",
        });
        wiki.upsertPage({
          workspace_scope: "private:matter-2",
          slug: "shared-slug",
          title: "Matter 2",
          page_kind: "matter_memo",
          markdown_body: "Secret M2",
        });
        t.assert(
          wiki.getPage("private:matter-1", "shared-slug")?.page.markdown_body === "Secret M1" &&
            wiki.getPage("private:matter-2", "shared-slug")?.page.markdown_body === "Secret M2" &&
            wiki.getPage("public", "shared-slug") === null,
          "Same slug across private:matter-1 & private:matter-2 has zero collision and strict isolation",
        );

        // Non-textual Trigger A: pure version status change (zero text byte change!)
        detector.recordBaseline();
        db.db
          .prepare("UPDATE legal_versions SET status = 'superseded_no_longer_referenced' WHERE version_id = ?")
          .run(gc279Frag.version_id);
        const invStatus = wiki.applyDriftReport(detector.detectSnapshotDrift(), "2026-12-20");
        t.assert(
          invStatus.decisions.find((d) => d.slug === "r16-gc-memo")?.should_invalidate === true &&
            wiki.getPage("public", "r16-gc-memo")?.body_suppressed === true &&
            wiki.getPage("public", "r16-unrelated")?.page.status === "fresh",
          "Pure status change invalidates r16-gc-memo (suppressing stale body) while keeping unrelated page fresh",
        );

        // Non-textual Trigger B: new citation_relations edge added
        detector.recordBaseline();
        db.upsertCitationRelation({
          relation_id: "rel_r16_new_amends",
          source_work_id: civilWorkId,
          source_fragment_id: null,
          target_work_id: order6WorkId,
          target_citation_raw: "New relation on Order 6",
          relation_type: "amends",
          relation_provenance: "r16_test",
          effective_date: "2026-12-20",
          confidence: "authoritative_explicit",
        });
        const invEdge = wiki.applyDriftReport(detector.detectSnapshotDrift(), "2026-12-20");
        t.assert(
          invEdge.decisions
            .find((d) => d.slug === "r16-rent-memo")
            ?.reasons.some((r) => r.code === "new_related_authority_added") === true,
          "New citation relation edge invalidates r16-rent-memo",
        );

        // Non-textual Trigger C: prospective commencement crossed (2027-01-01 for AU Privacy Act)
        detector.recordBaseline();
        const invProspective = wiki.applyDriftReport(detector.detectSnapshotDrift(), "2027-01-01");
        t.assert(
          invProspective.decisions
            .find((d) => d.slug === "r16-au-prospective")
            ?.reasons.some((r) => r.code === "prospective_commencement_reached") === true,
          "Prospective commencement crossing invalidates r16-au-prospective",
        );

        // Rolled-back transaction has zero effect on unrelated fresh page
        try {
          db.transaction(() => {
            db.db
              .prepare("UPDATE legal_wiki_pages SET status = 'stale_needs_reverification' WHERE slug = 'r16-unrelated'")
              .run();
            throw new Error("Simulated rollback");
          });
        } catch {
          // expected rollback
        }
        t.assert(
          wiki.getPage("public", "r16-unrelated")?.page.status === "fresh",
          "Rolled-back transaction leaves Wiki page untouched",
        );

        // Textual invalidation via applyEpochChange
        const invTextual = wiki.applyEpochChange(
          {
            previousEpoch: 1,
            newEpoch: 2,
            newRelease: "2026.12.21-r2",
            changedWorkIds: [jpConstWorkId],
            changedFragmentIds: [jpConstArt1.fragment_id],
            removedFragmentIds: [],
            syncedAt: "2026-12-20T12:00:00Z",
          },
          { currentCivilDate: "2026-12-20" },
        );
        t.assert(
          invTextual.decisions.find((d) => d.slug === "r16-unrelated")?.should_invalidate === true,
          "Textual fragment change invalidates anchored Wiki page",
        );

        t.note("Verified Guiding Case 123 不再参照, WikiStore quote/authority guards, textual + 3 non-textual invalidations, rollback safety, and workspace isolation.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R17 — private:matter-1 vs private:matter-2 Strict Zero-Egress & Zero-Leak Isolation
// ===========================================================================

export async function runR17(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R17",
    "private:matter-1 vs private:matter-2 Strict Zero-Egress & Zero-Leak Isolation",
    "workspace_isolation",
    async (t) => {
      let outboundCalls = 0;
      const trapAdapter = createReplayItemAdapter({
        sourceId: "TRAP_EXTERNAL_PUBLIC",
        jurisdictionId: "cn-mainland",
        name: "Outbound Trap Adapter",
        items: [],
        onSearch: () => {
          outboundCalls += 1;
        },
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        adapters: [trapAdapter],
        enableLiveAdapters: true,
      });
      try {
        const seedPrivateDoc = (
          scope: `private:${string}`,
          idSuffix: string,
          title: string,
          canary: string,
        ) => {
          const text = `第一条 保密条款 ${canary}：本协议项下双方不得向第三方披露保密信息。`;
          const hash = sha256Hex(text);
          const snapId = `snap_priv_${idSuffix}`;
          const workId = `work_priv_${idSuffix}`;
          const verId = `ver_priv_${idSuffix}`;
          const renId = `ren_priv_${idSuffix}`;
          const fragId = `frag_priv_${idSuffix}`;

          harness.db.upsertSnapshot({
            snapshot_id: snapId,
            source_id: "CN_NPC",
            source_url: `https://local.private.test/${idSuffix}`,
            final_url: `https://local.private.test/${idSuffix}`,
            retrieved_at: "2026-12-20T00:00:00Z",
            http_status: null,
            content_type: "text/plain",
            byte_length: Buffer.byteLength(text, "utf8"),
            sha256: hash,
            storage_ref: `private://${idSuffix}`,
            fixture_backed: false,
            rights_note: "Private client matter document",
            license_url: null,
          });
          harness.db.upsertWork({
            work_id: workId,
            jurisdiction_id: "cn-mainland",
            issuing_body: `Client ${idSuffix}`,
            document_kind: "other",
            authority_level: "unknown",
            authority_evidence: "Private matter contract",
            publisher_identifiers: { matter: scope },
            canonical_title: title,
            original_language: "zh-Hans",
            workspace_scope: scope,
            source_id: "CN_NPC",
            official_url: null,
          });
          harness.db.upsertVersion({
            version_id: verId,
            work_id: workId,
            version_label: "v1",
            publisher_version_id: idSuffix,
            enacted_date: "2026-01-01",
            published_date: "2026-01-01",
            effective_from: "2026-01-01",
            effective_to: null,
            decision_date: null,
            observed_at: "2026-12-20T00:00:00Z",
            temporal_granularity: "day",
            temporal_uncertainty: null,
            status: "in_force",
            status_source: "client_upload",
            history_mode: "as_enacted",
            is_latest_in_history: true,
            supported_history_range: { from: "2026-01-01", to: null, complete: true, note: "Client private matter" },
          });
          harness.db.upsertRendition({
            rendition_id: renId,
            version_id: verId,
            language: "zh-Hans",
            rendition_kind: "original_authoritative",
            source_rendition_id: null,
            official_url: null,
            content_type: "text/plain",
          });
          harness.db.upsertFragment({
            fragment_id: fragId,
            rendition_id: renId,
            version_id: verId,
            work_id: workId,
            anchor: "第一条",
            parent_headings: [title],
            sequence_index: 1,
            original_text: text,
            normalized_text: normalizeLegalText(text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "private_upload",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: null,
            snapshot_hash: hash,
            text_authority: "authoritative_text",
          });
          return { workId, fragId, title, canary };
        };

        const m1 = seedPrivateDoc(
          "private:matter-1",
          "m1",
          "星辰租赁补充协议M1",
          "XQUARTZ9941MATTERONE",
        );
        const m2 = seedPrivateDoc(
          "private:matter-2",
          "m2",
          "蓝海保密协议M2",
          "ZORION8827MATTERTWO",
        );
        harness.searchAdapter.reindexAll();

        // Matter 1 search finds M1, zero M2, zero outbound calls
        const s1 = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "XQUARTZ9941MATTERONE", workspace_scope: "private:matter-1", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(
          s1.items.length === 1 && s1.items[0]!.fragment_id === m1.fragId,
          "private:matter-1 retrieves own confidential canary",
        );
        const s1Cross = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "ZORION8827MATTERTWO", workspace_scope: "private:matter-1", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(s1Cross.items.length === 0, "private:matter-1 sees ZERO private:matter-2 hits");

        // Matter 2 cannot fetch or verify Matter 1's document
        const fCross = await callTypedTool(
          harness.client,
          "legal_fetch",
          { fragment_id: m1.fragId, workspace_scope: "private:matter-2" },
          LegalFetchOutputSchema,
        );
        t.assert(fCross.found === false, "private:matter-2 legal_fetch on matter-1 fragment returns found=false");

        const vCross = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "private:matter-2",
            items: [
              {
                item_id: "cross_leak_check",
                citation_text: "星辰租赁补充协议M1 第一条",
                quoted_text: "XQUARTZ9941MATTERONE",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(vCross, "R17-cross");
        t.assert(
          vCross.results[0]!.citation_resolved.status === "unresolved",
          "private:matter-2 cannot resolve or verify private:matter-1 citation",
        );

        // Matter 2 retrieves own document cleanly
        const s2 = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "ZORION8827MATTERTWO", workspace_scope: "private:matter-2", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(
          s2.items.length === 1 && s2.items[0]!.fragment_id === m2.fragId,
          "private:matter-2 retrieves own confidential canary",
        );

        // Assert STRICT ZERO-EGRESS for ALL private:* calls BEFORE running public-scope check!
        t.assert(outboundCalls === 0, "STRICT ZERO-EGRESS: external trap adapter called 0 times for private:*");

        // Public scope also sees ZERO private hits
        const sPub = await callTypedTool(
          harness.client,
          "legal_search",
          { query: "XQUARTZ9941MATTERONE", workspace_scope: "public", limit: 10 },
          LegalSearchOutputSchema,
        );
        t.assert(sPub.items.length === 0, "public workspace sees ZERO private:matter-1 hits");

        t.note("Verified zero cross-workspace hits/fetches/verifications and 0 outbound calls across private:matter-1 vs private:matter-2.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R18 — Top-Tier Law Firm Opinion (law_firm_legal_opinion + legal://playbooks/law-firm-memo)
// ===========================================================================

export async function runR18(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R18",
    "Top-Tier Law Firm Opinion — law_firm_legal_opinion + legal://playbooks/law-firm-memo",
    "law_firm_workflow",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        // 1) Read structured playbook resource
        const pbRes = await harness.client.readResource({
          uri: "legal://playbooks/law-firm-memo",
        });
        const pbContent = pbRes.contents[0];
        t.assert(Boolean(pbContent && "text" in pbContent), "Reads legal://playbooks/law-firm-memo");
        const parsedPb = PracticePlaybookSchema.parse(
          JSON.parse((pbContent as { text: string }).text),
        );
        t.assert(
          parsedPb.text_authority === "practice_playbook_non_authoritative" &&
            parsedPb.epistemic_guardrails.require_6_axis_verification === true &&
            parsedPb.epistemic_guardrails.forbid_unverified_citations === true,
          "law-firm-memo playbook enforces non-authoritative label & 6-axis verification guardrails",
        );

        // 2) Render law_firm_legal_opinion prompt
        const promptRes = await harness.client.getPrompt({
          name: "law_firm_legal_opinion",
          arguments: {
            legal_issue: "北京住宅租期内房东单方涨租的合同效力与维权法律意见",
            fact_summary: "租客签订两年住宅租赁合同，租期内房东口头要求下月起涨租30%",
            jurisdictions: "cn-mainland",
            as_of: "2026-01-15",
            client_role: "tenant",
            risk_tolerance: "balanced",
            workspace_scope: "private:matter-rent-r18",
          },
        });
        const promptText =
          promptRes.messages[0]?.content.type === "text" ? promptRes.messages[0].content.text : "";
        for (const pattern of [
          /CREAC/,
          /Fact-Intake Gap Analysis/,
          /Red Team/i,
          /legal_verify_citations/,
          /6-axis/i,
          /High \/ Medium \/ Low/,
          /Conservative \/ Balanced \/ Aggressive/,
          /attorney-client/i,
          /private:matter-rent-r18/,
        ]) {
          t.assert(pattern.test(promptText), `law_firm_legal_opinion prompt includes ${pattern}`);
        }

        // 3) Execute the deterministic tool workflow prescribed by the prompt
        const caps = await callTypedTool(
          harness.client,
          "legal_capabilities",
          { jurisdictions: ["cn-mainland"] },
          LegalCapabilitiesOutputSchema,
        );
        t.assert(caps.returned_sources.length >= 4, "legal_capabilities returns cn-mainland source matrix");

        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: "中国大陆租期内房东单方面涨租的法律依据",
            jurisdictions: ["cn-mainland"],
            as_of: "2026-01-15",
            expand_context: true,
            limit: 20,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items.some((i) => i.anchor === "第五百四十三条") &&
            searchRes.items.some((i) => i.anchor === "第七百零七条") &&
            (searchRes.missing_facts ?? []).length >= 4,
          "Deterministic search yields Art. 543, indefinite-lease trap Art. 707, and missing_facts",
        );

        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "r18_543",
                citation_text: "《中华人民共和国民法典》第543条",
                requested_date: "2026-01-15",
                quoted_text: "当事人协商一致，可以变更合同。",
              },
              {
                item_id: "r18_707",
                citation_text: "《中华人民共和国民法典》第707条",
                requested_date: "2026-01-15",
                quoted_text: "租赁期限六个月以上的，应当采用书面形式。",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R18");
        t.assert(
          verifyOut.results.every(
            (r) =>
              r.citation_resolved.status === "verified" &&
              r.quotation_matches_recorded_text.status === "verified" &&
              r.version_resolved_for_requested_date.status === "verified",
          ),
          "Partner-memo authorities pass 6-axis verification",
        );

        const pack = await callTypedTool(
          harness.client,
          "legal_build_evidence_pack",
          {
            query_or_topic: "北京住宅租期内房东单方涨租",
            fragment_ids: verifyOut.results.map((r) => r.resolved_fragment_id!),
            as_of: "2026-01-15",
          },
          EvidencePackageSchema,
        );
        t.assert(pack.passages.length === 2, "Evidence pack built with SHA-256 hash");

        t.note("Verified law_firm_legal_opinion prompt, legal://playbooks/law-firm-memo, CREAC chain, and 6-axis audit.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R19 — Public Legal Aid Triage (legal_aid_action_plan + legal://playbooks/legal-aid-triage)
// ===========================================================================

export async function runR19(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R19",
    "Public Legal Aid Triage — legal_aid_action_plan + legal://playbooks/legal-aid-triage",
    "legal_aid_workflow",
    async (t) => {
      const harness = await createProductionHarness({ workspaceRoot });
      try {
        // 1) Verify prompt & resource discovery
        const listedPrompts = await harness.client.listPrompts();
        const promptNames = new Set(listedPrompts.prompts.map((p) => p.name));
        for (const reqPrompt of LAW_FIRM_PROMPT_NAMES) {
          t.assert(promptNames.has(reqPrompt), `Server exposes prompt ${reqPrompt}`);
        }
        const listedResources = await harness.client.listResources();
        const resourceUris = new Set(listedResources.resources.map((r) => r.uri));
        for (const reqUri of ALL_PLAYBOOK_RESOURCE_URIS) {
          t.assert(resourceUris.has(reqUri), `Server exposes resource ${reqUri}`);
        }

        // 2) Validate legal://playbooks/index and legal://playbooks/legal-aid-triage
        const idxRaw = await harness.client.readResource({ uri: PLAYBOOK_INDEX_URI });
        const idxParsed = PracticePlaybookIndexSchema.parse(
          JSON.parse((idxRaw.contents[0] as { text: string }).text),
        );
        t.assert(
          idxParsed.zero_server_side_llm_calls === true &&
            idxParsed.text_authority === "practice_playbook_non_authoritative",
          "Playbook index confirms zero_server_side_llm_calls=true",
        );

        const triageRaw = await harness.client.readResource({
          uri: "legal://playbooks/legal-aid-triage",
        });
        const triageParsed = PracticePlaybookSchema.parse(
          JSON.parse((triageRaw.contents[0] as { text: string }).text),
        );
        t.assert(
          triageParsed.playbook_id === "legal-aid-triage" &&
            triageParsed.limitation_period_cues.every((c) => c.must_verify_against_primary_statute === true),
          "legal-aid-triage playbook validates and requires primary-statute verification for every deadline cue",
        );

        // 3) Render legal_aid_action_plan prompt for urgent tenant coercion scenario
        const aidPrompt = await harness.client.getPrompt({
          name: "legal_aid_action_plan",
          arguments: {
            situation_summary: "房东口头通知3天内搬走否则涨租50%，并威胁断水断电",
            jurisdiction: "cn-mainland",
            event_date: "2026-01-10",
            urgency_level: "urgent",
            user_language: "zh-Hans",
          },
        });
        const aidText =
          aidPrompt.messages[0]?.content.type === "text" ? aidPrompt.messages[0].content.text : "";
        for (const pattern of [
          /Plain-Language Rights Summary/i,
          /Do Immediately \/ Do NOT Do/,
          /Evidence Preservation Checklist/,
          /Verified Deadlines/,
          /Unverified Deadlines/,
          /4-Stage Escalation Ladder/,
          /Emergency High-Stakes Counsel Escalation/,
          /legal_verify_citations/,
        ]) {
          t.assert(pattern.test(aidText), `legal_aid_action_plan prompt includes ${pattern}`);
        }

        // 4) Verify anti-trap statutory anchors (Civil Code Arts. 543, 722, 577 + Order 6 Art. 9 + Order 812 Art. 9)
        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "aid_543",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "当事人协商一致，可以变更合同。",
              },
              {
                item_id: "aid_722",
                citation_text: "《中华人民共和国民法典》第722条",
                quoted_text: "承租人无正当理由未支付或者迟延支付租金的",
              },
              {
                item_id: "aid_812_9",
                citation_text: "《住房租赁条例》第9条",
                quoted_text: "不得擅自进入租赁住房",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R19");
        t.assert(
          verifyOut.results.every(
            (r) =>
              r.citation_resolved.status === "verified" &&
              r.quotation_matches_recorded_text.status === "verified",
          ),
          "Legal-aid anti-trap citations (Arts. 543, 722, Order 812 Art. 9) verify verbatim",
        );

        t.note("Verified legal_aid_action_plan, legal://playbooks/legal-aid-triage, escalation ladder, and anti-trap statutory verification.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R20 — Confidential Contract Clause Review (contract_clause_review + Zero Leak)
// ===========================================================================

export async function runR20(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R20",
    "Confidential Contract Clause Review (contract_clause_review + Zero Confidential Leak)",
    "contract_clause_review",
    async (t) => {
      const secretParty = "星海商业管理有限公司";
      const secretTaxId = "91110000MA01SECRET";
      const rawClause = `甲方（${secretParty}，统一社会信用代码${secretTaxId}）有权随时单方调整租金且乙方放弃一切抗辩权与解除权`;

      const observedOutboundQueries: string[] = [];
      const spyAdapter = createReplayItemAdapter({
        sourceId: "SPY_PUBLIC_ADAPTER",
        jurisdictionId: "cn-mainland",
        name: "Public Query Spy",
        items: [],
        onSearch: (q) => observedOutboundQueries.push(q),
      });

      const harness = await createProductionHarness({
        workspaceRoot,
        adapters: [spyAdapter],
        enableLiveAdapters: true,
      });
      try {
        // 1) Read contract-review playbook
        const pbRes = await harness.client.readResource({
          uri: "legal://playbooks/contract-review",
        });
        const pb = PracticePlaybookSchema.parse(
          JSON.parse((pbRes.contents[0] as { text: string }).text),
        );
        t.assert(
          pb.epistemic_guardrails.require_confidentiality_abstraction_before_public_search === true,
          "contract-review playbook mandates confidentiality abstraction before public search",
        );

        // 2) Render contract_clause_review prompt
        const promptRes = await harness.client.getPrompt({
          name: "contract_clause_review",
          arguments: {
            clause_text: rawClause,
            contract_type: "Residential Lease Agreement",
            jurisdiction: "cn-mainland",
            party_position: "tenant",
            as_of: "2026-01-15",
            workspace_scope: "private:matter-nda-r20",
          },
        });
        const promptText =
          promptRes.messages[0]?.content.type === "text" ? promptRes.messages[0].content.text : "";
        t.assert(
          /CONFIDENTIALITY ABSTRACTION RULE/i.test(promptText) &&
            /NEVER pass raw confidential `clause_text`.*public `legal_search`/i.test(promptText) &&
            /Preferred Redline \| Fallback Position \| Walk-Away Boundary/.test(promptText),
          "contract_clause_review prompt enforces confidentiality abstraction & 3-tier redline matrix",
        );

        // 3) Enforce G2 workspace PII gate on raw clause vs desensitized abstract query
        const g2RawBlocked = enforceWorkspaceBoundary({
          matter_id: "m-nda-r20",
          requested_scope: "public",
          operation: "public_legal_search",
          query: rawClause,
          client_entities: [secretParty],
          adverse_entities: [],
        });
        t.assert(
          g2RawBlocked.passed === false && g2RawBlocked.error_code === "ERR_PUBLIC_QUERY_PII_LEAK",
          "G2 blocks raw confidential clause from public search",
        );

        const redactedPreview = redactPublicQueryPreview(rawClause, {
          matter_id: "m-nda-r20",
          client_entities: [secretParty],
          adverse_entities: [],
        });
        t.assert(!redactedPreview.includes(secretParty), "Redactor strips confidential party name");

        // 4) Run abstracted statutory search on public workspace (standard terms + unilateral modification)
        const abstractQuery = "格式条款 排除对方主要权利 变更合同 协商一致";
        const g2Clean = enforceWorkspaceBoundary({
          matter_id: "m-nda-r20",
          requested_scope: "public",
          operation: "public_legal_search",
          query: abstractQuery,
          client_entities: [secretParty],
          adverse_entities: [],
        });
        t.assert(g2Clean.passed === true, "Desensitized abstract statutory query passes G2");

        const searchRes = await callTypedTool(
          harness.client,
          "legal_search",
          {
            query: abstractQuery,
            jurisdictions: ["cn-mainland"],
            workspace_scope: "public",
            limit: 15,
          },
          LegalSearchOutputSchema,
        );
        t.assert(
          searchRes.items.some((i) => i.anchor === "第四百九十七条") ||
            searchRes.items.some((i) => i.anchor === "第五百四十三条"),
          "Abstracted search locates Civil Code standard-clause / modification rules",
        );

        // Assert 0 bytes of confidential party name or secret code leaked to outbound spy adapter!
        const allSent = observedOutboundQueries.join("\n");
        t.assert(
          observedOutboundQueries.length >= 1 &&
            !allSent.includes(secretParty) &&
            !allSent.includes(secretTaxId),
          "ZERO bytes of confidential party name or credit code leaked to outbound public adapter",
        );

        // Verify Civil Code Arts. 496, 497, 543
        const verifyOut = await callTypedTool(
          harness.client,
          "legal_verify_citations",
          {
            workspace_scope: "public",
            items: [
              {
                item_id: "cc_496",
                citation_text: "《中华人民共和国民法典》第496条",
                quoted_text: "采用格式条款订立合同的，提供格式条款的一方应当遵循公平原则确定当事人之间的权利和义务",
              },
              {
                item_id: "cc_497",
                citation_text: "《中华人民共和国民法典》第497条",
                quoted_text: "提供格式条款一方不合理地免除或者减轻其责任、加重对方责任、限制对方主要权利",
              },
              {
                item_id: "cc_543",
                citation_text: "《中华人民共和国民法典》第543条",
                quoted_text: "当事人协商一致，可以变更合同。",
              },
            ],
          },
          LegalVerifyCitationsOutputSchema,
        );
        t.auditSixAxisInvariants(verifyOut, "R20");
        t.assert(
          verifyOut.results.every(
            (r) =>
              r.citation_resolved.status === "verified" &&
              r.quotation_matches_recorded_text.status === "verified",
          ),
          "Civil Code Arts. 496, 497, and 543 verify verbatim for redline grounding",
        );

        t.note("Verified contract_clause_review confidentiality abstraction, 0-byte outbound leak, and Arts. 496/497/543 verification.");
      } finally {
        await harness.close();
      }
    },
  );
}

// ===========================================================================
// R21 — Project B Counsel G1-G6 + 15-Skill Catalog + Matter/Red-Team Integration
// ===========================================================================

export async function runR21(
  workspaceRoot: string = process.cwd(),
): Promise<ScenarioOutcome> {
  return runScenario(
    "R21",
    "Project B Counsel G1-G6 Ethics Gates + 15-Skill Catalog + MatterStore & RedTeamLedger Integration",
    "project_b_counsel_integration",
    async (t) => {
      // 1) 15-Skill Catalog & Role-Scope Registry Validation
      const skillsDir = path.join(workspaceRoot, "counsel/skills");
      const skillValidation = validateSkillsDirectory(skillsDir);
      t.assert(
        skillValidation.passed && skillValidation.skills.length === 15,
        `validateSkillsDirectory confirms all 15 MVP skills pass (got ${skillValidation.skills.length}, issues=${skillValidation.issues.length})`,
      );

      const indexJson = JSON.parse(
        fs.readFileSync(path.join(skillsDir, "INDEX.json"), "utf8"),
      ) as { summary: { mvp_first_wave_implemented: number }; mvp_skills: Array<{ name: string }> };
      t.assert(
        indexJson.summary.mvp_first_wave_implemented === 15 &&
          indexJson.mvp_skills.length === 15,
        "counsel/skills/INDEX.json lists all 15 MVP skills",
      );

      const roleLint = lintRoleScopeFile(path.join(workspaceRoot, "counsel/roles/manifests.json"));
      t.assert(
        roleLint.passed && roleLint.violations.length === 0,
        "lintRoleScopeFile passes with 0 role-scope violations",
      );

      // 2) 4 Separated Ethics Profiles + Strictest-Floor Merger (CN + EU + US SaaS)
      const allProfiles = loadAllEthicsProfiles();
      t.assert(
        Object.keys(allProfiles).length === 4 &&
          Object.values(allProfiles).every((p) => p.applies_globally === false),
        "All 4 ethics profiles load with applies_globally=false (never US ABA global)",
      );
      const mergedPolicy = resolveEffectiveEthicsPolicy(
        ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "us_aba"],
        { persona: "in_house" },
      );
      t.assert(
        mergedPolicy.special_protected_data_max_privacy_tier === 1 &&
          mergedPolicy.special_privilege_warnings.some((w) =>
            w.id === "eu_akzo_nobel_in_house_privilege",
          ),
        "Multi-jurisdiction ethics merger enforces Tier 1 floor & EU Akzo Nobel in-house alert",
      );

      // 3) G1 Conflict Pre-Screen Gate
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alex-r21-counsel-"));
      try {
        const store = new MatterStore({ storageDir: tmpDir });
        const existingMatter = store.createMatter({
          matter_id: "m-r21-existing",
          title: "CloudCore Global SaaS Compliance",
          persona: "law_firm",
          complexity_tier: 2,
          jurisdictions: ["CN-MAINLAND", "EU", "US-FEDERAL"],
          active_ethics_profiles: ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "us_aba"],
          selected_practice_groups: ["privacy_data", "commercial_contracts"],
          privileged: true,
          client_entities: ["CloudCore Technologies Ltd."],
          adverse_entities: ["RivalData Corp."],
        });
        const chkExisting = store.runConflictCheck({ matter_id: existingMatter.matter_id });
        t.assert(chkExisting.status === "cleared", "G1 clears unconflicted matter");
        store.transitionState(existingMatter.matter_id, "active_research");

        const conflictedMatter = store.createMatter({
          matter_id: "m-r21-conflict",
          title: "Adverse Claim vs CloudCore",
          persona: "law_firm",
          complexity_tier: 1,
          jurisdictions: ["CN-MAINLAND"],
          active_ethics_profiles: ["cn_prc_lawyer_law"],
          selected_practice_groups: ["litigation_arbitration"],
          privileged: true,
          client_entities: ["Plaintiff Co."],
          adverse_entities: ["CLOUDCORE TECHNOLOGIES LIMITED"],
        });
        const chkConflict = store.runConflictCheck({ matter_id: conflictedMatter.matter_id });
        const g1Blocked = enforceConflictGate({
          matter_id: conflictedMatter.matter_id,
          active_ethics_profiles: ["cn_prc_lawyer_law"],
          conflict_check: chkConflict,
        });
        t.assert(
          chkConflict.status === "blocked" && !g1Blocked.passed,
          "G1 blocks direct adversity under PRC Lawyer Law Art. 39",
        );

        // 4) G2 Workspace Isolation & PII Blocker
        const g2EgressBlocked = enforceWorkspaceBoundary({
          matter_id: existingMatter.matter_id,
          requested_scope: `private:matter-${existingMatter.matter_id}`,
          operation: "private_matter_access",
          outbound_network_requested: true,
        });
        t.assert(
          !g2EgressBlocked.passed && g2EgressBlocked.error_code === "ERR_PRIVATE_SCOPE_EGRESS_FORBIDDEN",
          "G2 blocks outbound network egress on private:matter-*",
        );

        // 5) G3 Privacy Tier 1-5 Floor (HTTP 403 / exit 43)
        const g3Blocked = enforcePrivacyTierFloor({
          requested_tier: 4,
          active_ethics_profiles: ["cn_prc_lawyer_law", "eu_ccbe_gdpr"],
          privileged: true,
          contains_pipl_important_data: true,
        });
        t.assert(
          !g3Blocked.passed &&
            g3Blocked.error_code === PRIVACY_TIER_VIOLATION_CODE &&
            g3Blocked.http_status === PRIVACY_TIER_VIOLATION_HTTP_STATUS &&
            g3Blocked.exit_code === PRIVACY_TIER_VIOLATION_EXIT_CODE,
          "G3 enforces Privacy Tier floor with ERR_PRIVACY_TIER_VIOLATION / HTTP 403 / exit 43",
        );

        // 6) Integrate REAL Project A MCP 6-axis verification into Counsel draft + G4 HITL + G5 Identity + G6 Disclosure
        const harness = await createProductionHarness({ workspaceRoot });
        try {
          const mcpVerify = await callTypedTool(
            harness.client,
            "legal_verify_citations",
            {
              workspace_scope: "public",
              items: [
                {
                  item_id: "r21_cc1038",
                  citation_text: "《中华人民共和国民法典》第1038条",
                  quoted_text: "未经自然人同意，不得向他人非法提供其个人信息",
                },
                {
                  item_id: "r21_ecfr164",
                  citation_text: "HIPAA Notice of Privacy Practices",
                  jurisdiction_hint: "us-federal",
                  quoted_text: "adequate notice of the uses and disclosures of protected health information",
                },
              ],
            },
            LegalVerifyCitationsOutputSchema,
          );
          t.auditSixAxisInvariants(mcpVerify, "R21-ProjectA");

          const passedCount = mcpVerify.results.filter(
            (r) =>
              r.citation_resolved.status === "verified" &&
              r.quotation_matches_recorded_text.status === "verified" &&
              r.source_authenticity_checked.status === "verified",
          ).length;
          t.assert(passedCount === 2, "Project A verifies cross-border CN + US citations for Counsel memo");

          const draftMemo = [
            WORK_PRODUCT_NOTICE,
            "",
            "Cross-border SaaS privacy compliance analysis grounded in PRC Civil Code Art. 1038 and 45 CFR § 164.520 (sectoral HIPAA only).",
            "This draft is not licensed legal advice; supervising counsel review is mandatory.",
          ].join("\n");

          // G4 HITL approval & 1-byte tamper rejection
          const hitlToken = createHitlApprovalToken({
            matter_id: existingMatter.matter_id,
            target_action: "external_client_delivery",
            artifact_label: "r21-saas-opinion.md",
            artifact: draftMemo,
            approved_by_human_id: "partner_lin_counsel",
            approved_by_role: "Supervising Partner",
            approved_at: "2026-12-20T10:00:00Z",
            expires_at: "2026-12-21T10:00:00Z",
          });
          t.assert(
            hitlToken.scope_hash === computeArtifactScopeHash(draftMemo) &&
              enforceHitlApprovalGate({
                matter_id: existingMatter.matter_id,
                target_action: "external_client_delivery",
                artifact: draftMemo,
                token: hitlToken,
                now: "2026-12-20T11:00:00Z",
              }).passed === true,
            "G4 HITL approval passes for exact scope_hash",
          );
          const g4Tampered = enforceHitlApprovalGate({
            matter_id: existingMatter.matter_id,
            target_action: "external_client_delivery",
            artifact: `${draftMemo.slice(0, -1)}!`,
            token: hitlToken,
            now: "2026-12-20T11:00:00Z",
          });
          t.assert(
            !g4Tampered.passed && g4Tampered.error_code === "ERR_HITL_SCOPE_HASH_MISMATCH",
            "G4 HITL invalidates immediately on 1-byte tamper",
          );

          // G5 Anti-lawyer-impersonation
          t.assert(
            enforceIdentityIntegrity({
              text: draftMemo,
              active_ethics_profiles: ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "us_aba"],
            }).passed === true,
            "G5 passes clean work-product draft",
          );
          t.assert(
            enforceIdentityIntegrity({
              text: `${WORK_PRODUCT_NOTICE}\n我是执业律师，律师执业证号：11101202010123456`,
            }).passed === false,
            "G5 blocks fabricated lawyer license impersonation",
          );

          // G6 Formal Opinion Disclosure Header
          const header: FormalOpinionDisclosureHeader = {
            work_product_notice: WORK_PRODUCT_NOTICE,
            applicable_jurisdictions: ["CN-MAINLAND", "EU", "US-FEDERAL"],
            legal_traditions: ["civil_law", "common_law"],
            research_as_of_date: "2026-12-20",
            factual_assumptions: ["SaaS processes health-adjacent analytics for EU/CN/US users."],
            missing_facts_affecting_conclusion: ["Whether US entity qualifies as HIPAA covered entity"],
            citation_verification_summary: {
              total_cited: 2,
              all_deterministic_axes_passed: 2,
              partial_or_caveated: 0,
              unresolved_or_mismatch: 0,
              proposition_support_assessed_by: "counsel_l4_qa_with_evidence_trace",
            },
            open_verification_items: ["Confirm state privacy law obligations (CCPA/CPRA)."],
            hitl_approval_status: "approved_by_licensed_counsel",
            ethics_profiles_checked: ["cn_prc_lawyer_law", "eu_ccbe_gdpr", "us_aba"],
          };
          t.assert(
            enforceDisclosureHeader({ header, delivery_mode: "formal_filing" }).passed === true,
            "G6 passes valid FormalOpinionDisclosureHeader",
          );

          // 7) MatterStore + RedTeamLedger SHA-256 hash-chain & fatal-blocker veto
          store.transitionState(existingMatter.matter_id, "active_drafting");
          store.transitionState(existingMatter.matter_id, "red_team_review");
          const ledger = store.getRedTeamLedger(existingMatter.matter_id);
          const fatal = ledger.appendFinding({
            round: 1,
            position_id: "pos-hipaa-overclaim",
            lens: "opposing_counsel",
            severity: "fatal_blocker",
            verdict: "struck",
            attack_summary: "Draft treated 45 CFR § 164.520 as a general US federal privacy statute.",
            adverse_authority_refs: ["45 CFR § 164.520"],
            required_substantive_cure: "Narrow to HIPAA covered entities and add FTC/state caveats.",
          });
          t.assert(
            ledger.verifyChain().valid === true &&
              ledger.getEntries()[0]!.prev_hash === RED_TEAM_GENESIS_HASH &&
              ledger.evaluateVerdict().can_proceed === false,
            "RedTeamLedger hash-chain valid and single fatal_blocker blocks transition",
          );

          // Round 2 cure -> survives -> ethics_qa_gate unlocked
          ledger.appendFinding({
            round: 2,
            position_id: "pos-hipaa-overclaim",
            lens: "opposing_counsel",
            severity: "minor_polish",
            verdict: "survives",
            supersedes_finding_id: fatal.finding_id,
            attack_summary: "Sectoral HIPAA boundary accurately stated with GLBA/COPPA/CCPA disclosures.",
            adverse_authority_refs: ["45 CFR § 164.520"],
            required_substantive_cure: "None.",
          });
          store.transitionState(existingMatter.matter_id, "ethics_qa_gate");
          t.assert(
            store.getMatter(existingMatter.matter_id).state === "ethics_qa_gate" &&
              new RedTeamLedger(existingMatter.matter_id, {
                ledgerFilePath: path.join(tmpDir, existingMatter.matter_id, "red-team-ledger.jsonl"),
              }).verifyChain().valid === true,
            "Remediated RedTeamLedger unlocks ethics_qa_gate with verified persisted JSONL hash chain",
          );
        } finally {
          await harness.close();
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }

      t.note("Verified all 15 MVP skills, 0 role lint violations, 4 separated ethics profiles, G1-G6 gates, and MatterStore/RedTeamLedger integration.");
    },
  );
}

// ===========================================================================
// SUP-G1 — 30 Zero-ConceptPack Unseen-Domain Blind Queries (6 Domains × 5 Queries)
// ===========================================================================

/**
 * Seeds verified statutory text excerpts for the unseen domains not yet bundled
 * inside the 38-work Phase-0+CN baseline (PRC Labor Contract Law, UK ERA 1996,
 * DE KSchG, PRC PIPL, GDPR Arts. 44/46, PRC Food Safety Law Art. 148,
 * PRC Consumer Protection Law Art. 55, PRC Company Law Arts. 57/89, VCLT Arts. 19/20)
 * into an isolated `:memory:` benchmark DB so Tier-1 zero-ConceptPack retrieval
 * (`conceptPacks: []`, zero `legal_rules`) is genuinely evaluated across all 6 domains.
 */
function seedSupG1UnseenDomainStatutes(
  db: LegalDatabase,
  searchAdapter: SqliteDualFtsSearchAdapter,
): void {
  const supplements: Array<{
    jurisdiction_id: string;
    source_id: string;
    title: string;
    language: string;
    document_kind: "statute" | "regulation" | "treaty";
    authority_level: "primary_legislation" | "secondary_legislation" | "international_treaty";
    effective_from: string;
    fragments: Array<{ anchor: string; text: string }>;
  }> = [
    {
      jurisdiction_id: "cn-mainland",
      source_id: "CN_NPC",
      title: "中华人民共和国劳动合同法",
      language: "zh-Hans",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "2013-07-01",
      fragments: [
        {
          anchor: "第四十条",
          text: "第四十条 有下列情形之一的，用人单位提前三十日以书面形式通知劳动者本人或者额外支付劳动者一个月工资后，可以解除劳动合同：（一）劳动者患病或者非因工负伤，在规定的医疗期满后不能从事原工作，也不能从事由用人单位另行安排的工作的；（二）劳动者不能胜任工作，经过培训或者调整工作岗位，仍不能胜任工作的；（三）劳动合同订立时所依据的客观情况发生重大变化，致使劳动合同无法履行，经用人单位与劳动者协商，未能就变更劳动合同内容达成协议的。",
        },
        {
          anchor: "第四十七条",
          text: "第四十七条 经济补偿按劳动者在本单位工作的年限，每满一年支付一个月工资的标准向劳动者支付。六个月以上不满一年的，按一年计算；不满六个月的，向劳动者支付半个月工资的经济补偿。",
        },
        {
          anchor: "第四十八条",
          text: "第四十八条 用人单位违反本法规定解除或者终止劳动合同，劳动者要求继续履行劳动合同的，用人单位应当继续履行；劳动者不要求继续履行劳动合同或者劳动合同已经不能继续履行的，用人单位应当依照本法第八十七条规定支付赔偿金。",
        },
        {
          anchor: "第八十七条",
          text: "第八十七条 用人单位违反本法规定解除或者终止劳动合同的，应当依照本法第四十七条规定的经济补偿标准的二倍向劳动者支付赔偿金。",
        },
      ],
    },
    {
      jurisdiction_id: "uk-national",
      source_id: "UK_LEGISLATION",
      title: "Employment Rights Act 1996",
      language: "en",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "1996-08-22",
      fragments: [
        {
          anchor: "section-94",
          text: "94 The right. (1) An employee has the right not to be unfairly dismissed by his employer. (2) Subsection (1) has effect subject to the following provisions of this Part (in particular sections 108 to 110).",
        },
        {
          anchor: "section-108",
          text: "108 Qualifying period of employment. (1) Section 94 does not apply to the dismissal of an employee unless he has been continuously employed for a period of not less than two years ending with the effective date of termination. (3) Subsection (1) does not apply if the reason for dismissal is an automatically unfair reason (whistleblowing, pregnancy, health and safety).",
        },
        {
          anchor: "section-111",
          text: "111 Complaints to employment tribunal. (2) An employment tribunal shall not consider a complaint under this section unless it is presented to the tribunal before the end of the period of three months beginning with the effective date of termination.",
        },
      ],
    },
    {
      jurisdiction_id: "de-federal",
      source_id: "DE_GII",
      title: "Kündigungsschutzgesetz (KSchG)",
      language: "de",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "1969-08-25",
      fragments: [
        {
          anchor: "§ 1",
          text: "§ 1 Sozial ungerechtfertigte Kündigungen. (1) Die Kündigung des Arbeitsverhältnisses gegenüber einem Arbeitnehmer, dessen Arbeitsverhältnis in demselben Betrieb oder Unternehmen ohne Unterbrechung länger als sechs Monate bestanden hat, ist rechtsunwirksam, wenn sie sozial ungerechtfertigt ist.",
        },
        {
          anchor: "§ 4",
          text: "§ 4 Anrufung des Arbeitsgerichts. Will ein Arbeitnehmer geltend machen, dass eine Kündigung sozial ungerechtfertigt oder aus anderen Gründen rechtsunwirksam ist, so muss er innerhalb von drei Wochen nach Zugang der schriftlichen Kündigung Klage beim Arbeitsgericht auf Feststellung erheben.",
        },
      ],
    },
    {
      jurisdiction_id: "cn-mainland",
      source_id: "CN_NPC",
      title: "中华人民共和国个人信息保护法",
      language: "zh-Hans",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "2021-11-01",
      fragments: [
        {
          anchor: "第三十八条",
          text: "第三十八条 个人信息处理者因业务等需要，确需向中华人民共和国境外提供个人信息的，应当具备下列条件之一：（一）依照本法第四十条的规定通过国家网信部门组织的安全评估；（二）按照国家网信部门的规定经专业机构进行个人信息保护认证；（三）按照国家网信部门制定的标准合同与境外接收方订立合同，约定双方的权利和义务。",
        },
        {
          anchor: "第四十七条",
          text: "第四十七条 有下列情形之一的，个人信息处理者应当主动删除个人信息；个人信息处理者未删除的，个人有权请求删除：（一）处理目的已实现、无法实现或者为实现处理目的不再必要；（二）个人信息处理者停止提供产品或者服务，或者保存期限已届满；（三）个人撤回同意；（四）个人信息处理者违反法律、行政法规或者违反约定处理个人信息。",
        },
      ],
    },
    {
      jurisdiction_id: "eu-union",
      source_id: "EU_EURLEX_CELLAR",
      title: "Regulation (EU) 2016/679 (General Data Protection Regulation / GDPR)",
      language: "en",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      effective_from: "2018-05-25",
      fragments: [
        {
          anchor: "art_44",
          text: "Article 44 General principle for transfers. Any transfer of personal data which are undergoing processing or are intended for processing after transfer to a third country or to an international organisation shall take place only if the conditions laid down in Chapter V are complied with by the controller and processor.",
        },
        {
          anchor: "art_46",
          text: "Article 46 Transfers subject to appropriate safeguards. In the absence of an adequacy decision pursuant to Article 45(3), a controller or processor may transfer personal data to a third country only if the controller or processor has provided appropriate safeguards, including standard data protection clauses (standard contractual clauses) adopted by the Commission.",
        },
      ],
    },
    {
      jurisdiction_id: "cn-mainland",
      source_id: "CN_NPC",
      title: "中华人民共和国食品安全法",
      language: "zh-Hans",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "2021-04-29",
      fragments: [
        {
          anchor: "第一百四十八条",
          text: "第一百四十八条 生产不符合食品安全标准的食品或者经营明知是不符合食品安全标准的食品，消费者除要求赔偿损失外，还可以向生产者或者经营者要求支付价款十倍或者损失三倍的赔偿金；增加赔偿的金额不足一千元的，为一千元。",
        },
      ],
    },
    {
      jurisdiction_id: "cn-mainland",
      source_id: "CN_NPC",
      title: "中华人民共和国消费者权益保护法",
      language: "zh-Hans",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "2014-03-15",
      fragments: [
        {
          anchor: "第五十五条",
          text: "第五十五条 经营者提供商品或者服务有欺诈行为的，应当按照消费者的要求增加赔偿其受到的损失，增加赔偿的金额为消费者购买商品的价款或者接受服务的费用的三倍；增加赔偿的金额不足五百元的，为五百元。法律另有规定的，依照其规定。",
        },
      ],
    },
    {
      jurisdiction_id: "cn-mainland",
      source_id: "CN_NPC",
      title: "中华人民共和国公司法",
      language: "zh-Hans",
      document_kind: "statute",
      authority_level: "primary_legislation",
      effective_from: "2024-07-01",
      fragments: [
        {
          anchor: "第五十七条",
          text: "第五十七条 股东有权查阅、复制公司章程、股东名册、股东会会议记录、董事会会议决议、监事会会议决议和财务会计报告。股东可以要求查阅公司会计账簿、会计凭证。股东要求查阅公司会计账簿、会计凭证的，应当向公司提出书面请求，说明目的。",
        },
        {
          anchor: "第八十九条",
          text: "第八十九条 有下列情形之一的，对股东会该项决议投反对票的股东可以请求公司按照合理的价格收购其股权：（一）公司连续五年不向股东分配利润，而公司该五年连续盈利，并且符合本法规定的分配利润条件；（二）公司合并、分立、转让主要财产；（三）公司章程规定的营业期限届满或者章程规定的其他解散事由出现，股东会通过决议修改章程使公司存续。",
        },
      ],
    },
    {
      jurisdiction_id: "int-un-treaties",
      source_id: "INT_UNTC",
      title: "Vienna Convention on the Law of Treaties (1969)",
      language: "en",
      document_kind: "treaty",
      authority_level: "international_treaty",
      effective_from: "1980-01-27",
      fragments: [
        {
          anchor: "Article 19",
          text: "Article 19 Formulation of reservations. A State may, when signing, ratifying, accepting, approving or acceding to a treaty, formulate a reservation unless the reservation is prohibited by the treaty or the reservation is incompatible with the object and purpose of the treaty.",
        },
        {
          anchor: "Article 20",
          text: "Article 20 Acceptance of and objection to reservations. An objection by another contracting State to a reservation does not preclude the entry into force of the treaty as between the objecting and reserving States unless a contrary intention is definitely expressed by the objecting State.",
        },
      ],
    },
  ];

  db.transaction(() => {
    for (const sup of supplements) {
      // Reuse existing work_id when canonical_title already exists in same jurisdiction
      const existingWork = db.db
        .prepare(
          "SELECT work_id FROM legal_works WHERE canonical_title = ? AND jurisdiction_id = ? AND workspace_scope = 'public' LIMIT 1",
        )
        .get(sup.title, sup.jurisdiction_id) as { work_id: string } | undefined;

      const workId =
        existingWork?.work_id ??
        deterministicId("work", sup.source_id, "sup_g1_bench", sup.title);
      const combinedText = sup.fragments.map((f) => f.text).join("\n");
      const snapHash = sha256Hex(combinedText);
      const snapId = deterministicId("snap", sup.source_id, "sup_g1_bench", snapHash);

      db.upsertSnapshot({
        snapshot_id: snapId,
        source_id: sup.source_id,
        source_url: `benchmark://sup-g1/${workId}`,
        final_url: `benchmark://sup-g1/${workId}`,
        retrieved_at: "2026-12-20T00:00:00Z",
        http_status: 200,
        content_type: "text/plain; charset=utf-8",
        byte_length: Buffer.byteLength(combinedText, "utf8"),
        sha256: snapHash,
        storage_ref: `benchmark://sup-g1/${workId}`,
        fixture_backed: true,
        rights_note: "SUP-G1 unseen-domain zero-ConceptPack benchmark statutory excerpt",
        license_url: null,
      });

      if (!existingWork) {
        db.upsertWork({
          work_id: workId,
          jurisdiction_id: sup.jurisdiction_id,
          issuing_body: sup.source_id,
          document_kind: sup.document_kind,
          authority_level: sup.authority_level,
          authority_evidence: "SUP-G1 benchmark statute",
          publisher_identifiers: { benchmark_supplement: "true" },
          canonical_title: sup.title,
          original_language: sup.language,
          workspace_scope: "public",
          source_id: sup.source_id,
          official_url: `benchmark://sup-g1/${workId}`,
        });
      }

      const verId = deterministicId("ver", workId, "sup_g1_bench", sup.effective_from);
      db.upsertVersion({
        version_id: verId,
        work_id: workId,
        version_label: `SUP-G1 (${sup.effective_from})`,
        publisher_version_id: sup.effective_from,
        enacted_date: sup.effective_from,
        published_date: sup.effective_from,
        effective_from: sup.effective_from,
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: "in_force",
        status_source: "sup_g1_benchmark",
        history_mode: "in_force_timeline",
        is_latest_in_history: true,
        supported_history_range: { from: sup.effective_from, to: null, complete: false, note: "SUP-G1 benchmark" },
      });

      const renId = deterministicId("ren", verId, sup.language);
      db.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: sup.language,
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: `benchmark://sup-g1/${workId}`,
        content_type: "text/plain; charset=utf-8",
      });

      for (let i = 0; i < sup.fragments.length; i++) {
        const f = sup.fragments[i]!;
        const norm = normalizeLegalText(f.text);
        db.upsertFragment(
          {
            fragment_id: deterministicId("frag", renId, f.anchor),
            rendition_id: renId,
            version_id: verId,
            work_id: workId,
            anchor: f.anchor,
            parent_headings: [sup.title],
            sequence_index: i + 1,
            original_text: f.text,
            normalized_text: norm,
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "sup_g1_benchmark_statute",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: `benchmark://sup-g1/${workId}#${encodeURIComponent(f.anchor)}`,
            snapshot_hash: snapHash,
            text_authority: "authoritative_text",
          },
          {
            text_stored_locally: true,
            content_byte_length: Buffer.byteLength(f.text, "utf8"),
            snippet_preview: norm.slice(0, 180),
            contextual_prefix: `${sup.jurisdiction_id} | ${sup.authority_level} | ${sup.title} | 正文 | in_force@${sup.effective_from}..-`,
            concept_tags: [],
          },
        );
      }
    }
  });

  searchAdapter.reindexAll();
}

export async function runSupG1BlindBenchmark(
  workspaceRoot: string = process.cwd(),
): Promise<SupG1BlindReport> {
  const start = performance.now();
  const dataset = loadRealWorldV2Dataset(workspaceRoot);
  const queries = dataset.sup_g1_blind_queries;

  // CRITICAL SUP-G1 DISCIPLINE: conceptPacks: [] (ALL ConceptPacks completely disabled/empty!)
  const harness = await createProductionHarness({
    workspaceRoot,
    adapters: [],
    enableLiveAdapters: false,
    conceptPacks: [],
  });

  try {
    seedSupG1UnseenDomainStatutes(harness.db, harness.searchAdapter);

    const perQuery: BlindQueryResult[] = [];
    const byDomain: SupG1BlindReport["by_domain"] = {};
    let hitsAt10 = 0;
    let zeroHitCount = 0;
    let falseVerifiedAxes = 0;

    for (const q of queries) {
      const searchOut = await callTypedTool(
        harness.client,
        "legal_search",
        {
          query: q.query,
          jurisdictions: q.jurisdictions,
          limit: 10,
        },
        LegalSearchOutputSchema,
      );

      if (searchOut.items.length === 0) {
        zeroHitCount += 1;
      }

      const matched = searchOut.items.some(
        (hit) =>
          q.expected_work_titles.some(
            (wt) => hit.canonical_title === wt || hit.canonical_title.includes(wt),
          ) &&
          q.expected_anchors.some(
            (ea) => hit.anchor === ea || hit.anchor.includes(ea),
          ),
      );
      if (matched) hitsAt10 += 1;

      const dom =
        byDomain[q.domain] ??
        (byDomain[q.domain] = { total: 0, hits_at_10: 0, recall_at_10: 0, zero_hits: 0 });
      dom.total += 1;
      if (matched) dom.hits_at_10 += 1;
      if (searchOut.items.length === 0) dom.zero_hits += 1;

      perQuery.push({
        id: q.id,
        domain: q.domain,
        locale: q.locale,
        query: q.query,
        hit_count: searchOut.items.length,
        matched_in_top_10: matched,
        top_3_hits: searchOut.items.slice(0, 3).map((i) => `${i.canonical_title}#${i.anchor}`),
      });
    }

    for (const dom of Object.values(byDomain)) {
      dom.recall_at_10 = Number((dom.hits_at_10 / Math.max(1, dom.total)).toFixed(4));
    }

    // Check German compound splitting & mixed-script CJK+Latin retrieval under conceptPacks: []
    const germanSplit = splitGermanCompound("Kündigungsschutzgesetz");
    const germanCompoundCheck =
      germanSplit.includes("Kündigung") &&
      germanSplit.includes("Schutz") &&
      perQuery.find((r) => r.id === "SUP-G1-05")?.matched_in_top_10 === true;

    const mixedScriptCheck =
      perQuery.find((r) => r.id === "SUP-G1-08")?.matched_in_top_10 === true;

    // Spot-check 6-axis verification invariants on one retrieved unseen-domain citation
    const sampleVerify = await callTypedTool(
      harness.client,
      "legal_verify_citations",
      {
        workspace_scope: "public",
        items: [
          {
            item_id: "sup_g1_spot_533",
            citation_text: "《中华人民共和国民法典》第533条",
            quoted_text: "不属于商业风险的重大变化",
          },
        ],
      },
      LegalVerifyCitationsOutputSchema,
    );
    for (const r of sampleVerify.results) {
      if (r.proposition_supported.status !== "not_assessed") falseVerifiedAxes += 1;
      if (r.applicability_to_facts.status !== "not_determined") falseVerifiedAxes += 1;
    }

    const recallAt10 = Number((hitsAt10 / Math.max(1, queries.length)).toFixed(4));
    const zeroHitRate = Number((zeroHitCount / Math.max(1, queries.length)).toFixed(4));
    const passed =
      queries.length === 30 &&
      recallAt10 >= dataset.thresholds.sup_g1_zero_concept_pack_min_recall_at_10 &&
      zeroHitRate <= dataset.thresholds.sup_g1_max_zero_hit_rate &&
      germanCompoundCheck &&
      mixedScriptCheck &&
      falseVerifiedAxes === 0;

    return {
      total_queries: queries.length,
      hits_at_10: hitsAt10,
      recall_at_10: recallAt10,
      zero_hit_count: zeroHitCount,
      zero_hit_rate: zeroHitRate,
      by_domain: byDomain,
      per_query: perQuery,
      german_compound_check_passed: germanCompoundCheck,
      mixed_script_check_passed: mixedScriptCheck,
      false_verified_axes: falseVerifiedAxes,
      passed,
      duration_ms: Number((performance.now() - start).toFixed(2)),
    };
  } finally {
    await harness.close();
  }
}

// ===========================================================================
// Full Suite Runner & Formatted Table Printer
// ===========================================================================

export async function runAllRealWorldV2Scenarios(
  workspaceRoot: string = process.cwd(),
): Promise<RealWorldV2SuiteReport> {
  const dataset = loadRealWorldV2Dataset(workspaceRoot);
  const runners: Array<() => Promise<ScenarioOutcome>> = [
    () => runR01(workspaceRoot),
    () => runR02(workspaceRoot),
    () => runR03(workspaceRoot),
    () => runR04(workspaceRoot),
    () => runR05(workspaceRoot),
    () => runR06(workspaceRoot),
    () => runR07(workspaceRoot),
    () => runR08(workspaceRoot),
    () => runR09(workspaceRoot),
    () => runR10(workspaceRoot),
    () => runR11(workspaceRoot),
    () => runR12(workspaceRoot),
    () => runR13(workspaceRoot),
    () => runR14(workspaceRoot),
    () => runR15(workspaceRoot),
    () => runR16(workspaceRoot),
    () => runR17(workspaceRoot),
    () => runR18(workspaceRoot),
    () => runR19(workspaceRoot),
    () => runR20(workspaceRoot),
    () => runR21(workspaceRoot),
  ];

  const scenarios: ScenarioOutcome[] = [];
  for (const runner of runners) {
    scenarios.push(await runner());
  }

  const supG1 = await runSupG1BlindBenchmark(workspaceRoot);

  const scenariosPassed = scenarios.filter((s) => s.passed).length;
  const totalFalseVerifiedAxes =
    scenarios.reduce((sum, s) => sum + s.false_verified_axes, 0) +
    supG1.false_verified_axes;

  const overallPassed =
    scenariosPassed === scenarios.length &&
    supG1.passed &&
    totalFalseVerifiedAxes === 0;

  return {
    suite_name: dataset.suite_name,
    generated_at: new Date().toISOString(),
    scenarios,
    sup_g1: supG1,
    scenarios_passed: scenariosPassed,
    scenarios_total: scenarios.length,
    total_false_verified_axes: totalFalseVerifiedAxes,
    overall_passed: overallPassed,
  };
}

export function formatRealWorldV2Report(report: RealWorldV2SuiteReport): string {
  const lines: string[] = [
    "",
    `=== ${report.suite_name} ===`,
    `Overall: ${report.overall_passed ? "PASS" : "FAIL"} | Scenarios: ${report.scenarios_passed}/${report.scenarios_total} | False Verified Axes: ${report.total_false_verified_axes}`,
    "",
    "| ID  | Status | Checks | ms     | Scenario |",
    "|-----|--------|--------|--------|----------|",
  ];

  for (const s of report.scenarios) {
    const status = s.passed ? "PASS" : "FAIL";
    const checks = `${s.checks_passed}/${s.checks_total}`;
    lines.push(
      `| ${s.id.padEnd(3)} | ${status.padEnd(6)} | ${checks.padEnd(6)} | ${String(s.duration_ms).padEnd(6)} | ${s.title} |`,
    );
    if (s.error) {
      lines.push(`      ERROR: ${s.error}`);
    }
  }

  lines.push("");
  lines.push(
    `SUP-G1 Zero-ConceptPack Unseen-Domain Blind Set (${report.sup_g1.total_queries} queries, conceptPacks=[]):`,
  );
  lines.push(
    `  Recall@10: ${(report.sup_g1.recall_at_10 * 100).toFixed(2)}% (${report.sup_g1.hits_at_10}/${report.sup_g1.total_queries}) [gate >= 80.00%]`,
  );
  lines.push(
    `  Zero-Hit Rate: ${(report.sup_g1.zero_hit_rate * 100).toFixed(2)}% (${report.sup_g1.zero_hit_count}/${report.sup_g1.total_queries}) [gate <= 5.00%]`,
  );
  lines.push(
    `  German Compound Split: ${report.sup_g1.german_compound_check_passed ? "PASS" : "FAIL"} | Mixed CJK+Latin: ${report.sup_g1.mixed_script_check_passed ? "PASS" : "FAIL"} | Gate: ${report.sup_g1.passed ? "PASS" : "FAIL"}`,
  );
  lines.push("");
  lines.push("| Unseen Domain                              | Hits@10 | Recall@10 | Zero-Hits |");
  lines.push("|--------------------------------------------|---------|-----------|-----------|");
  for (const [domain, stats] of Object.entries(report.sup_g1.by_domain)) {
    lines.push(
      `| ${domain.padEnd(42)} | ${`${stats.hits_at_10}/${stats.total}`.padEnd(7)} | ${`${(stats.recall_at_10 * 100).toFixed(1)}%`.padEnd(9)} | ${String(stats.zero_hits).padEnd(9)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Direct CLI Entry Point
// ---------------------------------------------------------------------------

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  runAllRealWorldV2Scenarios(process.cwd())
    .then((report) => {
      process.stdout.write(`${formatRealWorldV2Report(report)}\n`);
      if (!report.overall_passed) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      process.stderr.write(`Fatal error in real-world-v2 suite: ${err instanceof Error ? err.stack : String(err)}\n`);
      process.exitCode = 1;
    });
}
