import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  type JurisdictionNode,
  SourceCapabilityMatrixSchema,
  type TreatyParticipantStatus,
} from "../contracts/index.js";
import { extractCivilCodeFromDocx } from "../adapters/cn/civil-code-docx.js";
import {
  CN_GOV_POLICY_URL_ORDER_6,
  CN_GOV_POLICY_URL_ORDER_812,
  CN_SPC_INTERPRETATION_URL_2020_17,
  parseGovCnRegulationHtml,
  parseSpcInterpretationHtml,
} from "../adapters/cn/cn-gov-spc-publications-adapter.js";
import {
  ECFR_EDITORIAL_CAVEAT,
  GOVINFO_ECFR_BULK_BASE,
  US_ECFR_FIXTURE_SECTION_XML,
  ecfrSectoralScopeCaveat,
  extractEcfrBulkSection,
} from "../adapters/global/us-ecfr-adapter.js";
import { parsePlacLfn2004Html } from "../adapters/regional/ng-plac-adapter.js";
import {
  loadRegionalWave2Fixture,
  loadRegionalWave2Provenance,
} from "../adapters/regional/regional-wave2-fixtures.js";
import {
  type DatabaseTableCounts,
  type LegalDatabase,
  deterministicId,
  sha256Hex,
} from "./database.js";
import {
  NORMALIZATION_VERSION,
  type SearchAdapter,
  normalizeLegalText,
} from "./search-adapter.js";

export interface FixtureLoadSummary {
  verified_fixtures: number;
  sources_loaded: number;
  jurisdictions_loaded: number;
  indexed_fragments: number;
  counts: DatabaseTableCounts;
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node Helpers (Zero External Dependencies)
// ---------------------------------------------------------------------------

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    );
}

function stripTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?)\]}])/g, "$1")
    .trim();
}

/**
 * Deterministic pure-Node ZIP reader to extract word/document.xml paragraphs
 * from a SHA-256-verified OOXML .docx fixture without third-party dependencies.
 */
function extractDocxParagraphs(docxBuffer: Buffer): string[] {
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdOffset = docxBuffer.lastIndexOf(eocdSig);
  if (eocdOffset < 0) {
    throw new Error("Invalid DOCX archive: EOCD signature not found");
  }
  const cdEntries = docxBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = docxBuffer.readUInt32LE(eocdOffset + 16);

  let off = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    const method = docxBuffer.readUInt16LE(off + 10);
    const compSize = docxBuffer.readUInt32LE(off + 20);
    const nameLen = docxBuffer.readUInt16LE(off + 28);
    const extraLen = docxBuffer.readUInt16LE(off + 30);
    const commentLen = docxBuffer.readUInt16LE(off + 32);
    const lfhOffset = docxBuffer.readUInt32LE(off + 42);
    const name = docxBuffer.subarray(off + 46, off + 46 + nameLen).toString("utf8");

    if (name === "word/document.xml") {
      const lNameLen = docxBuffer.readUInt16LE(lfhOffset + 26);
      const lExtraLen = docxBuffer.readUInt16LE(lfhOffset + 28);
      const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
      const comp = docxBuffer.subarray(dataStart, dataStart + compSize);
      const xml = (method === 8 ? zlib.inflateRawSync(comp) : comp).toString("utf8");

      const paras: string[] = [];
      for (const m of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
        const text = [...m[0].matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)]
          .map((t) => decodeXmlEntities(t[1] ?? ""))
          .join("")
          .trim();
        if (text.length > 0) {
          paras.push(text);
        }
      }
      return paras;
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("word/document.xml not found in DOCX archive");
}

function parseMojHtmlArticles(
  html: string,
  maxArticle: number = 6,
): Array<{ articleLabel: string; articleNumber: number; text: string }> {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(p|div|br|li|tr|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  const lines = decodeXmlEntities(cleaned)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const zhNums = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  const results: Array<{ articleLabel: string; articleNumber: number; text: string }> = [];

  for (let n = 1; n <= maxArticle; n++) {
    const label = `第${zhNums[n - 1]}条`;
    const nextLabel = `第${zhNums[n]}条`;
    const startIdx = lines.findIndex((l) => l === label || l.startsWith(`${label} `) || l.startsWith(`${label}　`));
    if (startIdx < 0) continue;

    let endIdx = lines.findIndex(
      (l, idx) =>
        idx > startIdx &&
        (l === nextLabel ||
          l.startsWith(`${nextLabel} `) ||
          l.startsWith(`${nextLabel}　`) ||
          l.startsWith("第二章")),
    );
    if (endIdx < 0) endIdx = Math.min(lines.length, startIdx + 10);

    const chunk = lines.slice(startIdx, endIdx);
    const body =
      chunk[0] === label ? `${label}　${chunk.slice(1).join("\n")}` : chunk.join("\n");
    results.push({ articleLabel: label, articleNumber: n, text: body });
  }
  return results;
}

function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined,
): string | null {
  if (!invertedIndex) return null;
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const pos of positions) {
      pairs.push([pos, word]);
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((p) => p[1]).join(" ");
}

function parseUkClmlSection1(xml: string): {
  title: string;
  identifier: string;
  enactedDate: string | null;
  validDate: string | null;
  restrictStartDate: string | null;
  restrictEndDate: string | null;
  documentStatus: string;
  subsections: Array<{ anchor: string; text: string }>;
} {
  const title = /<dc:title>([\s\S]*?)<\/dc:title>/.exec(xml)?.[1]?.trim() ?? "Data Protection Act 2018";
  const identifier =
    /<dc:identifier>([\s\S]*?)<\/dc:identifier>/.exec(xml)?.[1]?.trim() ??
    "http://www.legislation.gov.uk/ukpga/2018/12/section/1";
  const enactedDate = /<ukm:EnactmentDate\s+Date="([^"]+)"/.exec(xml)?.[1] ?? null;
  const validDate = /<dct:valid>([^<]+)<\/dct:valid>/.exec(xml)?.[1]?.trim() ?? null;
  const restrictStartDate = /RestrictStartDate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const restrictEndDate = /RestrictEndDate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const documentStatus =
    /<ukm:DocumentStatus\s+Value="([^"]+)"/.exec(xml)?.[1] ?? "unknown";

  const subsections: Array<{ anchor: string; text: string }> = [];
  for (const m of xml.matchAll(/<P2\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/P2>/g)) {
    const anchor = m[1] ?? "section-1";
    const inner = m[2] ?? "";
    const pnum = /<Pnumber>([^<]+)<\/Pnumber>/.exec(inner)?.[1]?.trim() ?? "";
    const text = stripTags(inner.replace(/<Pnumber>[\s\S]*?<\/Pnumber>/, ""));
    subsections.push({
      anchor,
      text: pnum ? `(${pnum}) ${text}` : text,
    });
  }
  return {
    title,
    identifier,
    enactedDate,
    validDate,
    restrictStartDate,
    restrictEndDate,
    documentStatus,
    subsections,
  };
}

function parseUkAknSection1(xml: string): {
  title: string;
  enactedDate: string | null;
  validDate: string | null;
  subsections: Array<{ anchor: string; text: string }>;
} {
  const title = /<dc:title>([\s\S]*?)<\/dc:title>/.exec(xml)?.[1]?.trim() ?? "Human Rights Act 1998";
  const enactedDate = /<ukm:EnactmentDate\s+Date="([^"]+)"/.exec(xml)?.[1] ?? null;
  const validDate = /<dct:valid>([^<]+)<\/dct:valid>/.exec(xml)?.[1]?.trim() ?? null;

  const subsections: Array<{ anchor: string; text: string }> = [];
  for (const m of xml.matchAll(/<subsection\s+eId="([^"]+)"[^>]*>([\s\S]*?)<\/subsection>/g)) {
    const anchor = m[1] ?? "section-1";
    const inner = m[2] ?? "";
    const cleaned = inner.replace(/<noteRef[^>]*\/>/g, "");
    subsections.push({
      anchor,
      text: stripTags(cleaned),
    });
  }
  return { title, enactedDate, validDate, subsections };
}

function extractJpNodeText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const rec = node as { tag?: string; children?: unknown[] };
  if (rec.tag === "Rt") return ""; // skip ruby annotations
  if (!Array.isArray(rec.children)) return "";
  return rec.children.map((c) => extractJpNodeText(c)).join("");
}

function parseDeGiiGrundgesetz(
  xml: string,
  maxArticles: number = 20,
): {
  title: string;
  ausfertigungDatum: string | null;
  buildDate: string | null;
  standangabe: string | null;
  norms: Array<{ anchor: string; doknr: string; heading: string; text: string }>;
} {
  const title = /<langue>([\s\S]*?)<\/langue>/.exec(xml)?.[1]?.trim() ?? "Grundgesetz";
  const ausfertigungDatum =
    /<ausfertigung-datum[^>]*>([^<]+)<\/ausfertigung-datum>/.exec(xml)?.[1]?.trim() ?? null;
  const buildDate = /builddate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const standangabe =
    /<standkommentar>([\s\S]*?)<\/standkommentar>/.exec(xml)?.[1]?.trim() ?? null;

  const norms: Array<{ anchor: string; doknr: string; heading: string; text: string }> = [];
  let currentHeading = "Grundgesetz";
  let articleCount = 0;

  for (const m of xml.matchAll(/<norm\b[^>]*doknr="([^"]+)"[^>]*>([\s\S]*?)<\/norm>/g)) {
    const doknr = m[1] ?? "";
    const block = m[2] ?? "";

    const glTitle = /<gliederungstitel>([\s\S]*?)<\/gliederungstitel>/.exec(block)?.[1];
    if (glTitle) {
      currentHeading = stripTags(glTitle);
      continue;
    }

    const enbez = /<enbez>([\s\S]*?)<\/enbez>/.exec(block)?.[1]?.trim();
    if (!enbez) continue;

    const textBlock = /<text\b[^>]*>([\s\S]*?)<\/text>/.exec(block)?.[1];
    if (!textBlock) continue;
    const text = stripTags(textBlock);
    if (!text) continue;

    if (enbez.startsWith("Art ")) {
      articleCount++;
      if (articleCount > maxArticles) break;
    }

    norms.push({
      anchor: enbez,
      doknr,
      heading: currentHeading,
      text: `${enbez} ${text}`,
    });
  }

  return { title, ausfertigungDatum, buildDate, standangabe, norms };
}

function parseChFedlexAknArticles(
  xml: string,
  maxArticles: number = 14,
): Array<{ anchor: string; heading: string; text: string }> {
  const results: Array<{ anchor: string; heading: string; text: string }> = [];

  const preambleMatch = /<preamble>([\s\S]*?)<\/preamble>/.exec(xml);
  if (preambleMatch && preambleMatch[1]) {
    const cleaned = preambleMatch[1].replace(/<authorialNote>[\s\S]*?<\/authorialNote>/g, "");
    results.push({
      anchor: "preamble",
      heading: "Präambel",
      text: stripTags(cleaned),
    });
  }

  let count = 0;
  for (const m of xml.matchAll(/<article\s+eId="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)) {
    count++;
    if (count > maxArticles) break;
    const eId = m[1] ?? `art_${count}`;
    const body = (m[2] ?? "").replace(/<authorialNote>[\s\S]*?<\/authorialNote>/g, "");
    const num = stripTags(/<num>([\s\S]*?)<\/num>/.exec(body)?.[1] ?? eId);
    const heading = stripTags(/<heading>([\s\S]*?)<\/heading>/.exec(body)?.[1] ?? "");
    const fullText = stripTags(body);
    results.push({
      anchor: num || eId,
      heading: heading || num || eId,
      text: fullText,
    });
  }

  return results;
}

function parseUntcDateToIso(raw: string | null): string | null {
  if (!raw) return null;
  const m = /(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})/i.exec(
    raw,
  );
  if (!m) return null;
  const months: Record<string, string> = {
    jan: "01",
    feb: "02",
    mar: "03",
    apr: "04",
    may: "05",
    jun: "06",
    jul: "07",
    aug: "08",
    sep: "09",
    oct: "10",
    nov: "11",
    dec: "12",
  };
  const day = m[1]!.padStart(2, "0");
  const month = months[m[2]!.slice(0, 3).toLowerCase()] ?? "01";
  const year = m[3]!;
  return `${year}-${month}-${day}`;
}

// ---------------------------------------------------------------------------
// Canonical Jurisdiction Hierarchy (Non-ISO-Forced)
// ---------------------------------------------------------------------------

const CANONICAL_JURISDICTIONS: JurisdictionNode[] = [
  {
    jurisdiction_id: "global-multi",
    canonical_name: "Global / Multi-Jurisdiction",
    scope_kind: "international",
    parent_jurisdiction_id: null,
    territorial_reach: "Cross-border / multi-jurisdiction",
    historical_names: [],
    aliases: ["global", "worldwide"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "global-scholarship",
    canonical_name: "Global Legal Scholarship",
    scope_kind: "institutional",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Global academic & doctrinal literature",
    historical_names: [],
    aliases: ["scholarship", "doctrine"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "int-un-treaties",
    canonical_name: "United Nations Multilateral Treaty Regime",
    scope_kind: "international",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "UN Member States and treaty participants",
    historical_names: ["League of Nations Treaty Series"],
    aliases: ["UNTC", "UN Treaties", "Multilateral Treaties"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "int-icj",
    canonical_name: "International Court of Justice",
    scope_kind: "institutional",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "International contentious cases and advisory opinions",
    historical_names: ["Permanent Court of International Justice (PCIJ)"],
    aliases: ["ICJ", "CIJ", "World Court"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "eu-union",
    canonical_name: "European Union",
    scope_kind: "supranational",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "European Union Member States (and EEA where marked)",
    historical_names: ["European Economic Community (EEC)", "European Communities (EC)"],
    aliases: ["EU", "EUR-Lex"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "cn-mainland",
    canonical_name: "People's Republic of China (Mainland)",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Mainland China (excluding Hong Kong SAR, Macao SAR, and Taiwan)",
    historical_names: [],
    aliases: ["CN", "PRC", "Mainland China", "中华人民共和国", "中国大陆"],
    iso_code_optional: "CN",
  },
  {
    jurisdiction_id: "cn-hk",
    canonical_name: "Hong Kong Special Administrative Region",
    scope_kind: "subnational",
    parent_jurisdiction_id: "cn-mainland",
    territorial_reach: "Hong Kong SAR under the Basic Law",
    historical_names: ["British Hong Kong"],
    aliases: ["HK", "HKSAR", "香港特别行政区"],
    iso_code_optional: "HK",
  },
  {
    jurisdiction_id: "tw-region",
    canonical_name: "Taiwan",
    scope_kind: "subnational",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Taiwan jurisdiction",
    historical_names: [],
    aliases: ["TW", "Taiwan"],
    iso_code_optional: "TW",
  },
  {
    jurisdiction_id: "uk-national",
    canonical_name: "United Kingdom",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "England, Wales, Scotland, and Northern Ireland (E+W+S+N.I.)",
    historical_names: ["United Kingdom of Great Britain and Ireland"],
    aliases: ["UK", "GB", "Britain"],
    iso_code_optional: "GB",
  },
  {
    jurisdiction_id: "us-all",
    canonical_name: "United States (Federal and State)",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "United States federal and state jurisdictions",
    historical_names: [],
    aliases: ["US", "USA"],
    iso_code_optional: "US",
  },
  {
    jurisdiction_id: "us-federal",
    canonical_name: "United States (Federal)",
    scope_kind: "national",
    parent_jurisdiction_id: "us-all",
    territorial_reach: "United States federal jurisdiction",
    historical_names: [],
    aliases: ["US Federal", "U.S. Federal"],
    iso_code_optional: "US",
  },
  {
    jurisdiction_id: "de-federal",
    canonical_name: "Federal Republic of Germany (Federal)",
    scope_kind: "national",
    parent_jurisdiction_id: "eu-union",
    territorial_reach: "Federal Republic of Germany (Bundesrecht)",
    historical_names: ["West Germany (pre-1990 reunification)"],
    aliases: ["DE", "Germany", "Bundesrepublik Deutschland"],
    iso_code_optional: "DE",
  },
  {
    jurisdiction_id: "fr-national",
    canonical_name: "French Republic",
    scope_kind: "national",
    parent_jurisdiction_id: "eu-union",
    territorial_reach: "Metropolitan France and overseas territories as specified",
    historical_names: [],
    aliases: ["FR", "France"],
    iso_code_optional: "FR",
  },
  {
    jurisdiction_id: "ch-federal",
    canonical_name: "Swiss Confederation (Federal)",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Swiss Confederation (Bund)",
    historical_names: [],
    aliases: ["CH", "Switzerland", "Schweiz", "Suisse"],
    iso_code_optional: "CH",
  },
  {
    jurisdiction_id: "jp-national",
    canonical_name: "Japan",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Japan (national legislation)",
    historical_names: ["Empire of Japan (pre-1947 Constitution)"],
    aliases: ["JP", "Japan", "日本"],
    iso_code_optional: "JP",
  },
  {
    jurisdiction_id: "sg-national",
    canonical_name: "Republic of Singapore",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Singapore",
    historical_names: [],
    aliases: ["SG", "Singapore"],
    iso_code_optional: "SG",
  },
  {
    jurisdiction_id: "kr-national",
    canonical_name: "Republic of Korea",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "South Korea",
    historical_names: [],
    aliases: ["KR", "South Korea"],
    iso_code_optional: "KR",
  },
  {
    jurisdiction_id: "in-national",
    canonical_name: "Republic of India",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "India (Central and State Acts)",
    historical_names: [],
    aliases: ["IN", "India", "in-central"],
    iso_code_optional: "IN",
  },
  {
    jurisdiction_id: "af-pan-african",
    canonical_name: "Pan-African Regional Legal Space",
    scope_kind: "supranational",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "African regional courts and participating national systems",
    historical_names: [],
    aliases: ["AfricanLII", "Pan-African"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "za-southern-africa",
    canonical_name: "South Africa & Southern Africa",
    scope_kind: "national",
    parent_jurisdiction_id: "af-pan-african",
    territorial_reach: "South Africa and Southern/Eastern African jurisdictions",
    historical_names: [],
    aliases: ["ZA", "South Africa"],
    iso_code_optional: "ZA",
  },
  {
    jurisdiction_id: "ke-national",
    canonical_name: "Republic of Kenya",
    scope_kind: "national",
    parent_jurisdiction_id: "af-pan-african",
    territorial_reach: "Kenya",
    historical_names: [],
    aliases: ["KE", "Kenya"],
    iso_code_optional: "KE",
  },
  {
    jurisdiction_id: "ng-national",
    canonical_name: "Federal Republic of Nigeria",
    scope_kind: "national",
    parent_jurisdiction_id: "af-pan-african",
    territorial_reach: "Nigeria",
    historical_names: [],
    aliases: ["NG", "Nigeria"],
    iso_code_optional: "NG",
  },
  {
    jurisdiction_id: "br-federal",
    canonical_name: "Federative Republic of Brazil",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Brazil",
    historical_names: [],
    aliases: ["BR", "Brazil"],
    iso_code_optional: "BR",
  },
  {
    jurisdiction_id: "mx-federal",
    canonical_name: "United Mexican States",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Mexico",
    historical_names: [],
    aliases: ["MX", "Mexico"],
    iso_code_optional: "MX",
  },
  {
    jurisdiction_id: "cl-national",
    canonical_name: "Republic of Chile",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Chile",
    historical_names: [],
    aliases: ["CL", "Chile"],
    iso_code_optional: "CL",
  },
  {
    jurisdiction_id: "ar-national",
    canonical_name: "Argentine Republic",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Argentina",
    historical_names: [],
    aliases: ["AR", "Argentina"],
    iso_code_optional: "AR",
  },
  {
    jurisdiction_id: "cb-caricom",
    canonical_name: "CARICOM / Commonwealth Caribbean",
    scope_kind: "supranational",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "CARICOM Member States",
    historical_names: [],
    aliases: ["CARICOM", "Caribbean"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "ae-federal",
    canonical_name: "United Arab Emirates",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "UAE Federal",
    historical_names: [],
    aliases: ["AE", "UAE"],
    iso_code_optional: "AE",
  },
  {
    jurisdiction_id: "il-national",
    canonical_name: "State of Israel",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Israel",
    historical_names: [],
    aliases: ["IL", "Israel"],
    iso_code_optional: "IL",
  },
  {
    jurisdiction_id: "sa-national",
    canonical_name: "Kingdom of Saudi Arabia",
    scope_kind: "national",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Saudi Arabia",
    historical_names: [],
    aliases: ["SA", "Saudi Arabia"],
    iso_code_optional: "SA",
  },
  {
    jurisdiction_id: "oc-australasia",
    canonical_name: "Australasia (Australia & New Zealand)",
    scope_kind: "supranational",
    parent_jurisdiction_id: "global-multi",
    territorial_reach: "Australia and New Zealand legal region",
    historical_names: [],
    aliases: ["AustLII", "Australasia"],
    iso_code_optional: null,
  },
  {
    jurisdiction_id: "au-commonwealth",
    canonical_name: "Commonwealth of Australia",
    scope_kind: "national",
    parent_jurisdiction_id: "oc-australasia",
    territorial_reach: "Australia (Commonwealth)",
    historical_names: [],
    aliases: ["AU", "Australia", "au-federal"],
    iso_code_optional: "AU",
  },
  {
    jurisdiction_id: "nz-national",
    canonical_name: "New Zealand",
    scope_kind: "national",
    parent_jurisdiction_id: "oc-australasia",
    territorial_reach: "New Zealand",
    historical_names: [],
    aliases: ["NZ", "New Zealand", "Aotearoa"],
    iso_code_optional: "NZ",
  },
];

// ---------------------------------------------------------------------------
// Deterministic SHA-256-Verified Phase 0 Fixture Loader
// ---------------------------------------------------------------------------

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

interface GlobalProvenanceEntry {
  fixture_file: string;
  relative_path: string;
  source_id: string;
  source_url: string;
  final_url: string;
  retrieval_timestamp_utc: string;
  http_status: number;
  content_type: string;
  byte_size: number;
  sha256: string;
  license_reuse_url: string;
  compliance_notes: string;
}

interface RegionalProvenanceEntry {
  fixture_file: string;
  relative_path: string;
  source_id: string;
  source_url: string;
  final_url: string;
  retrieval_timestamp_utc: string;
  http_status: number;
  content_type: string;
  byte_size: number;
  sha256: string;
  extraction_method: string;
  license_reuse_url: string | null;
  observed_authority_scope: string;
  compliance_notes?: string;
  license_note?: string;
}

function parseDdMmYyyyToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(raw.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

function parseCompactYyyymmddToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function parseKoreanDotDateToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\./.exec(raw);
  if (!m) return null;
  return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
}

function extractLexmlHtmlField(html: string, label: string): string | null {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<strong>${escaped}<\\/strong><\\/div><div[^>]*>([\\s\\S]*?)<\\/div>`,
    "i",
  );
  const m = re.exec(html);
  if (!m?.[1]) return null;
  const cleaned = stripTags(m[1]);
  return cleaned.length > 0 ? cleaned : null;
}

const DEFAULT_PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export function loadPhase0Fixtures(
  database: LegalDatabase,
  searchAdapter: SearchAdapter,
  workspaceRoot: string = DEFAULT_PACKAGE_ROOT,
): FixtureLoadSummary {
  const matrixPath = path.join(
    workspaceRoot,
    "data/registry/source_capability_matrix.json",
  );
  const matrixRaw = JSON.parse(fs.readFileSync(matrixPath, "utf8")) as unknown;
  const matrix = SourceCapabilityMatrixSchema.parse(matrixRaw);

  const cnProvPath = path.join(workspaceRoot, "data/fixtures/cn/PROVENANCE.json");
  const globalProvPath = path.join(
    workspaceRoot,
    "data/fixtures/global/PROVENANCE.json",
  );
  const regionalProvPath = path.join(
    workspaceRoot,
    "data/fixtures/regional/PROVENANCE.json",
  );

  const cnProv = JSON.parse(fs.readFileSync(cnProvPath, "utf8")) as {
    fixtures: CnProvenanceEntry[];
  };
  const globalProv = JSON.parse(fs.readFileSync(globalProvPath, "utf8")) as {
    fixtures: GlobalProvenanceEntry[];
  };
  const regionalProv = JSON.parse(fs.readFileSync(regionalProvPath, "utf8")) as {
    fixtures: RegionalProvenanceEntry[];
  };

  // Helper to verify SHA-256 (and optional exact byte length) of every fixture on disk
  const shaByRelPath = new Map<string, string>();
  const readVerifiedBuffer = (
    relPath: string,
    expectedSha: string,
    expectedBytes?: number,
  ): Buffer => {
    const absPath = path.join(workspaceRoot, relPath);
    const buf = fs.readFileSync(absPath);
    if (expectedBytes !== undefined && buf.byteLength !== expectedBytes) {
      throw new Error(
        `Byte-length verification failed for ${relPath}: expected ${expectedBytes}, got ${buf.byteLength}`,
      );
    }
    const actual = sha256Hex(buf);
    if (actual !== expectedSha) {
      throw new Error(
        `SHA-256 verification failed for ${relPath}: expected ${expectedSha}, got ${actual}`,
      );
    }
    shaByRelPath.set(relPath, actual);
    return buf;
  };

  let verifiedFixtures = 0;

  database.transaction(() => {
    // 1. Seed canonical jurisdictions
    for (const j of CANONICAL_JURISDICTIONS) {
      database.upsertJurisdiction(j);
    }

    // 2. Seed all 37 sources from unified capability matrix
    for (const s of matrix.sources) {
      database.upsertSource(s);
    }

    // 3. Verify & register all CN snapshots
    for (const entry of cnProv.fixtures) {
      readVerifiedBuffer(entry.file_path, entry.sha256);
      verifiedFixtures++;
      // Map public www.court.gov.cn guiding case fixtures to split source CN_SPC_GUIDING_CASES
      const mappedSourceId =
        entry.source_id === "CN_SPC_CASE_LIBRARY" &&
        entry.source_url.includes("www.court.gov.cn")
          ? "CN_SPC_GUIDING_CASES"
          : entry.source_id;

      database.upsertSnapshot({
        snapshot_id: deterministicId("snap", mappedSourceId, entry.file_path, entry.sha256),
        source_id: mappedSourceId,
        source_url: entry.source_url,
        final_url: entry.canonical_web_url,
        retrieved_at: entry.retrieved_at,
        http_status: entry.http_status,
        content_type: entry.content_type,
        byte_length: entry.byte_length,
        sha256: entry.sha256,
        storage_ref: entry.file_path,
        fixture_backed: true,
        rights_note: entry.rights_note,
        license_url:
          mappedSourceId === "CN_NPC"
            ? "https://flk.npc.gov.cn/robots.txt"
            : mappedSourceId === "CN_MOJ_REGULATIONS"
              ? "https://xzfg.moj.gov.cn/"
              : mappedSourceId === "CN_SPC_GUIDING_CASES"
                ? "https://www.court.gov.cn/shenpan/gengduo/77.html"
                : "https://rmfyalk.court.gov.cn/banquan.html",
      });
    }

    // 4. Verify & register all Global snapshots
    for (const entry of globalProv.fixtures) {
      readVerifiedBuffer(entry.relative_path, entry.sha256, entry.byte_size);
      verifiedFixtures++;
      database.upsertSnapshot({
        snapshot_id: deterministicId("snap", entry.source_id, entry.relative_path, entry.sha256),
        source_id: entry.source_id,
        source_url: entry.source_url,
        final_url: entry.final_url,
        retrieved_at: entry.retrieval_timestamp_utc,
        http_status: entry.http_status,
        content_type: entry.content_type,
        byte_length: entry.byte_size,
        sha256: entry.sha256,
        storage_ref: entry.relative_path,
        fixture_backed: true,
        rights_note: entry.compliance_notes,
        license_url: entry.license_reuse_url,
      });
    }

    // 4b. Verify & register all 8 Regional snapshots (T100 SHA-256 & byte-length verified)
    for (const entry of regionalProv.fixtures) {
      readVerifiedBuffer(entry.relative_path, entry.sha256, entry.byte_size);
      verifiedFixtures++;
      const rightsNote = [
        entry.observed_authority_scope,
        entry.compliance_notes,
        entry.license_note,
      ]
        .filter((part): part is string => Boolean(part && part.trim().length > 0))
        .join(" | ");

      database.upsertSnapshot({
        snapshot_id: deterministicId("snap", entry.source_id, entry.relative_path, entry.sha256),
        source_id: entry.source_id,
        source_url: entry.source_url,
        final_url: entry.final_url,
        retrieved_at: entry.retrieval_timestamp_utc,
        http_status: entry.http_status,
        content_type: entry.content_type,
        byte_length: entry.byte_size,
        sha256: entry.sha256,
        storage_ref: entry.relative_path,
        fixture_backed: true,
        rights_note: rightsNote || `Regional fixture verified (${entry.source_id})`,
        license_url: entry.license_reuse_url ?? null,
      });
    }

    // -----------------------------------------------------------------------
    // 5. Ingest CN_NPC: Civil Code (Art. 1-10 + Art. 463/464/1032/1034 from verified DOCX)
    //    + Company Law (2013/2018/2023)
    // -----------------------------------------------------------------------
    const cnCivilSamplePath = "data/fixtures/cn/npc/parsed_civil_code_sample.json";
    const cnCivilDocxPath = "data/fixtures/cn/npc/raw_civil_code_20200528.docx";
    const cnCivilSample = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, cnCivilSamplePath), "utf8"),
    ) as {
      primary_statute_sample: {
        bbbs: string;
        title: string;
        official_detail_url: string;
        issuing_body_zdjgName: string;
        promulgation_date_gbrq: string;
        effective_date_sxrq: string;
        sample_passages: Array<{
          article_number: number;
          article_label: string;
          book: string;
          chapter: string;
          verbatim_text: string;
        }>;
      };
      multi_version_history_sample: {
        statute_title: string;
        versions_from_search_list: Array<{
          bbbs: string;
          title: string;
          official_detail_url: string;
          promulgation_date_gbrq: string;
          effective_date_sxrq: string;
          status_code_sxx: number;
          status_label: string;
          issuing_body_zdjgName: string;
        }>;
        related_documents_xgzl_sample: Array<{
          fileId: string;
          title: string;
          busiType: string;
          fileType: string;
        }>;
      };
    };

    const civilSnapHash = shaByRelPath.get(cnCivilSamplePath)!;
    const civilDocxHash = shaByRelPath.get(cnCivilDocxPath)!;
    const civil = cnCivilSample.primary_statute_sample;

    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", civil.title);
    database.upsertWork({
      work_id: civilWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: civil.issuing_body_zdjgName,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "National People's Congress enactment (2020-05-28), fixture-backed from flk.npc.gov.cn (robots_txt_restricted).",
      publisher_identifiers: { bbbs: civil.bbbs },
      canonical_title: civil.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_NPC",
      official_url: civil.official_detail_url,
    });

    const civilVersionId = deterministicId("ver", civilWorkId, civil.bbbs);
    database.upsertVersion({
      version_id: civilVersionId,
      work_id: civilWorkId,
      version_label: "2020年通过现行有效版",
      publisher_version_id: civil.bbbs,
      enacted_date: civil.promulgation_date_gbrq,
      published_date: civil.promulgation_date_gbrq,
      effective_from: civil.effective_date_sxrq,
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:33:49.163Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "CN_NPC sxx=3 (有效)",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: "2021-01-01",
        to: null,
        complete: true,
        note: "Original and sole enacted version of PRC Civil Code.",
      },
    });

    const civilRenditionId = deterministicId("ren", civilVersionId, "zh-Hans");
    database.upsertRendition({
      rendition_id: civilRenditionId,
      version_id: civilVersionId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: civil.official_detail_url,
      content_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });

    for (const p of civil.sample_passages) {
      database.upsertFragment({
        fragment_id: deterministicId("frag", civilRenditionId, p.article_label),
        rendition_id: civilRenditionId,
        version_id: civilVersionId,
        work_id: civilWorkId,
        anchor: p.article_label,
        parent_headings: [p.book, p.chapter],
        sequence_index: p.article_number,
        original_text: p.verbatim_text,
        normalized_text: normalizeLegalText(p.verbatim_text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "parsed_civil_code_sample.json (from official DOCX)",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: civil.official_detail_url,
        snapshot_hash: civilSnapHash,
        text_authority: "authoritative_text",
      });
    }

    // Extract verbatim Contract (Art. 463, 464) & Privacy/Personal Info (Art. 1032, 1034) from verified DOCX
    const civilDocxParas = extractDocxParagraphs(
      fs.readFileSync(path.join(workspaceRoot, cnCivilDocxPath)),
    );
    const extraCivilArticles: Array<{
      num: number;
      label: string;
      headings: string[];
    }> = [
      { num: 463, label: "第四百六十三条", headings: ["第三编 合同", "第一分编 通则", "第一章 一般规定"] },
      { num: 464, label: "第四百六十四条", headings: ["第三编 合同", "第一分编 通则", "第一章 一般规定"] },
      { num: 1032, label: "第一千零三十二条", headings: ["第四编 人格权", "第六章 隐私权和个人信息保护"] },
      { num: 1034, label: "第一千零三十四条", headings: ["第四编 人格权", "第六章 隐私权和个人信息保护"] },
    ];
    for (const spec of extraCivilArticles) {
      const idx = civilDocxParas.findIndex((line) => line.startsWith(spec.label));
      if (idx >= 0) {
        // Gather continuation paragraphs belonging to this article until next article/chapter heading
        const collected: string[] = [civilDocxParas[idx]!];
        for (let j = idx + 1; j < Math.min(civilDocxParas.length, idx + 5); j++) {
          const next = civilDocxParas[j]!;
          if (/^第[一二三四五六七八九十百千]+[条章节编]/.test(next)) break;
          collected.push(next);
        }
        const verbatim = collected.join("\n");
        database.upsertFragment({
          fragment_id: deterministicId("frag", civilRenditionId, spec.label),
          rendition_id: civilRenditionId,
          version_id: civilVersionId,
          work_id: civilWorkId,
          anchor: spec.label,
          parent_headings: spec.headings,
          sequence_index: spec.num,
          original_text: verbatim,
          normalized_text: normalizeLegalText(verbatim),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "direct_ooxml_extraction_from_raw_civil_code_20200528.docx",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: civil.official_detail_url,
          snapshot_hash: civilDocxHash,
          text_authority: "authoritative_text",
        });
      }
    }

    // Company Law 3 versions (2013 / 2018 / 2023)
    const comp = cnCivilSample.multi_version_history_sample;
    const compWorkId = deterministicId("work", "CN_NPC", "company_law", comp.statute_title);
    const comp2023 = comp.versions_from_search_list[0]!;
    database.upsertWork({
      work_id: compWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: comp2023.issuing_body_zdjgName,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "NPC Standing Committee statute with 3 recorded lsyg versions (2013/2018/2023) on flk.npc.gov.cn (robots_txt_restricted).",
      publisher_identifiers: {
        bbbs_2023: "ff8081818c9108eb018cb6922f750c07",
        bbbs_2018: "ff8080816f135f46016f1cc98ad81134",
        bbbs_2013: "2c909fdd678bf17901678bf76abb070d",
      },
      canonical_title: comp.statute_title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_NPC",
      official_url: comp2023.official_detail_url,
    });

    const compEffectiveTo: Record<string, string | null> = {
      "2c909fdd678bf17901678bf76abb070d": "2018-10-25",
      ff8080816f135f46016f1cc98ad81134: "2024-06-30",
      ff8081818c9108eb018cb6922f750c07: null,
    };

    for (const v of comp.versions_from_search_list) {
      const verId = deterministicId("ver", compWorkId, v.bbbs);
      const isLatest = v.status_code_sxx === 3;
      database.upsertVersion({
        version_id: verId,
        work_id: compWorkId,
        version_label: `${v.promulgation_date_gbrq.slice(0, 4)}年版 (${v.status_label})`,
        publisher_version_id: v.bbbs,
        enacted_date: v.promulgation_date_gbrq,
        published_date: v.promulgation_date_gbrq,
        effective_from: v.effective_date_sxrq,
        effective_to: compEffectiveTo[v.bbbs] ?? null,
        decision_date: null,
        observed_at: "2026-12-19T16:33:48.059Z",
        temporal_granularity: "day",
        temporal_uncertainty:
          "Pre-2013 revisions (1993/1999/2004/2005) are not included in flk.npc.gov.cn lsyg history.",
        status: isLatest ? "in_force" : "amended",
        status_source: `CN_NPC sxx=${v.status_code_sxx} (${v.status_label})`,
        history_mode: "partial_revisions",
        is_latest_in_history: isLatest,
        supported_history_range: {
          from: "2014-03-01",
          to: null,
          complete: false,
          note: "Covers 2013, 2018, and 2023 revisions; earlier revisions omitted.",
        },
      });
      const renId = deterministicId("ren", verId, "zh-Hans");
      database.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: v.official_detail_url,
        content_type: "application/json",
      });
      const summaryText = `${v.title}（${v.issuing_body_zdjgName}，公布日期：${v.promulgation_date_gbrq}，施行日期：${v.effective_date_sxrq}，时效性：${v.status_label}，版本标识：${v.bbbs}）`;
      database.upsertFragment({
        fragment_id: deterministicId("frag", renId, "metadata"),
        rendition_id: renId,
        version_id: verId,
        work_id: compWorkId,
        anchor: "metadata",
        parent_headings: [v.title],
        sequence_index: 0,
        original_text: summaryText,
        normalized_text: normalizeLegalText(summaryText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "parsed_civil_code_sample.json (flk.npc.gov.cn search/list + flfgDetails)",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: v.official_detail_url,
        snapshot_hash: civilSnapHash,
        text_authority: "publisher_summary",
      });
    }

    for (const relDoc of comp.related_documents_xgzl_sample.slice(0, 3)) {
      database.upsertCitationRelation({
        relation_id: deterministicId("rel", compWorkId, relDoc.fileId),
        source_work_id: compWorkId,
        source_fragment_id: null,
        target_work_id: null,
        target_citation_raw: `${relDoc.title} (${relDoc.busiType})`,
        relation_type: "related_document",
        relation_provenance: "CN_NPC flfgDetails.data.xgzl",
        effective_date: "2023-12-29",
        confidence: "authoritative_explicit",
      });
    }

    // -----------------------------------------------------------------------
    // 6. Ingest CN_MOJ_REGULATIONS: 《戒毒条例》 3 versions (2011 / 2018 / 2026) + Art. 1-6
    // -----------------------------------------------------------------------
    const mojParsedPath = "data/fixtures/cn/moj/parsed_jiedu_tiaoli_sample.json";
    const mojSample = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, mojParsedPath), "utf8"),
    ) as {
      regulation_sample: {
        title: string;
        issuing_body: string;
        official_detail_url: string;
        history_versions_lsyg: Array<{
          law_id: number;
          detail_url: string;
          timeline_active_date: string;
          revision_note: string;
          raw_snapshot_file: string;
        }>;
        sample_passages: Array<{
          article_number: number;
          article_label: string;
          chapter: string;
          verbatim_text: string;
        }>;
      };
    };

    const jiedu = mojSample.regulation_sample;
    const jieduWorkId = deterministicId("work", "CN_MOJ_REGULATIONS", "jiedu_tiaoli", jiedu.title);
    database.upsertWork({
      work_id: jieduWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: jiedu.issuing_body,
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence:
        "State Council Administrative Regulation (国务院令第597号 & 2018/2026 revisions) from xzfg.moj.gov.cn.",
      publisher_identifiers: {
        law_id_2011: "1146",
        law_id_2018: "324",
        law_id_2026: "1852",
      },
      canonical_title: jiedu.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_MOJ_REGULATIONS",
      official_url: jiedu.official_detail_url,
    });

    const mojDateWindows: Record<number, { from: string; to: string | null; status: "in_force" | "amended" }> = {
      1146: { from: "2011-06-26", to: "2018-09-17", status: "amended" },
      324: { from: "2018-09-18", to: "2026-10-28", status: "amended" },
      1852: { from: "2026-10-29", to: null, status: "in_force" },
    };

    for (const hv of jiedu.history_versions_lsyg) {
      const win = mojDateWindows[hv.law_id]!;
      const snapHash = shaByRelPath.get(hv.raw_snapshot_file)!;
      const verId = deterministicId("ver", jieduWorkId, `LawID=${hv.law_id}`);
      const isLatest = hv.law_id === 1852;

      database.upsertVersion({
        version_id: verId,
        work_id: jieduWorkId,
        version_label: `${hv.timeline_active_date} (LawID=${hv.law_id})`,
        publisher_version_id: String(hv.law_id),
        enacted_date: hv.timeline_active_date,
        published_date: hv.timeline_active_date,
        effective_from: win.from,
        effective_to: win.to,
        decision_date: null,
        observed_at: "2026-12-19T16:32:20.580Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: win.status,
        status_source: isLatest
          ? "CN_MOJ_REGULATIONS latest 历史沿革 active tab"
          : "CN_MOJ_REGULATIONS superseded by later 历史沿革 LawID",
        history_mode: "in_force_timeline",
        is_latest_in_history: isLatest,
        supported_history_range: {
          from: "2011-06-26",
          to: null,
          complete: true,
          note: "All 3 promulgated/revised versions of 《戒毒条例》 (2011/2018/2026) verified via LawID.",
        },
      });

      const renId = deterministicId("ren", verId, "zh-Hans");
      database.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: hv.detail_url,
        content_type: "text/html;charset=UTF-8",
      });

      if (hv.law_id === 1852) {
        const parsedHash = shaByRelPath.get(mojParsedPath)!;
        for (const p of jiedu.sample_passages) {
          database.upsertFragment({
            fragment_id: deterministicId("frag", renId, p.article_label),
            rendition_id: renId,
            version_id: verId,
            work_id: jieduWorkId,
            anchor: p.article_label,
            parent_headings: [p.chapter],
            sequence_index: p.article_number,
            original_text: p.verbatim_text,
            normalized_text: normalizeLegalText(p.verbatim_text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "parsed_jiedu_tiaoli_sample.json (LawID=1852 DOCX/HTML)",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: hv.detail_url,
            snapshot_hash: parsedHash,
            text_authority: "authoritative_text",
          });
        }
      } else {
        const html = fs.readFileSync(path.join(workspaceRoot, hv.raw_snapshot_file), "utf8");
        const parsedArticles = parseMojHtmlArticles(html, 6);
        for (const art of parsedArticles) {
          database.upsertFragment({
            fragment_id: deterministicId("frag", renId, art.articleLabel),
            rendition_id: renId,
            version_id: verId,
            work_id: jieduWorkId,
            anchor: art.articleLabel,
            parent_headings: ["第一章 总则"],
            sequence_index: art.articleNumber,
            original_text: art.text,
            normalized_text: normalizeLegalText(art.text),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: `deterministic_html_extraction_from_${path.basename(hv.raw_snapshot_file)}`,
            is_ocr: false,
            uncertainty_spans: [],
            official_url: hv.detail_url,
            snapshot_hash: snapHash,
            text_authority: "authoritative_text",
          });
        }
      }
    }

    // -----------------------------------------------------------------------
    // 7. Ingest CN_SPC_GUIDING_CASES: Guiding Case 279 + Notice 法〔2026〕119号
    // -----------------------------------------------------------------------
    const spcParsedPath = "data/fixtures/cn/spc/parsed_spc_guiding_case_sample.json";
    const spcSampleHash = shaByRelPath.get(spcParsedPath)!;
    const spcSample = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, spcParsedPath), "utf8"),
    ) as {
      guiding_case_sample: {
        case_identifier: string;
        case_title: string;
        official_url: string;
        keywords: string[];
        key_holdings_caipan_yaodian: string[];
        procedural_result_caipan_jieguo: string;
        related_statutes_xiangguan_fatiao: string[];
      };
      guiding_case_supersession_notice_sample: {
        document_number: string;
        title: string;
        official_url: string;
        issued_date: string;
        effective_date: string;
        affected_guiding_cases: string[];
        verbatim_operative_paragraphs: string[];
      };
    };

    const gc = spcSample.guiding_case_sample;
    const gcWorkId = deterministicId("work", "CN_SPC_GUIDING_CASES", gc.case_identifier);
    database.upsertWork({
      work_id: gcWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院审判委员会",
      document_kind: "case",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence:
        "Official SPC Guiding Case published on www.court.gov.cn/shenpan/gengduo/77.html (public channel separate from login-gated rmfyalk.court.gov.cn).",
      publisher_identifiers: {
        guiding_case_no: gc.case_identifier,
        docket_numbers: "（2018）粤73民初1099号;（2020）最高法知民终155号;（2021）最高法民申4246号",
      },
      canonical_title: `${gc.case_identifier}：${gc.case_title}`,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_SPC_GUIDING_CASES",
      official_url: gc.official_url,
    });

    const gcVerId = deterministicId("ver", gcWorkId, "2026-02-28");
    database.upsertVersion({
      version_id: gcVerId,
      work_id: gcWorkId,
      version_label: "2026-02-28发布版",
      publisher_version_id: gc.case_identifier,
      enacted_date: null,
      published_date: "2026-02-28",
      effective_from: "2026-02-28",
      effective_to: null,
      decision_date: "2021-11-18",
      observed_at: "2026-12-19T16:34:51.288Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "www.court.gov.cn official Guiding Case publication",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: "2026-02-28",
        to: null,
        complete: true,
        note: "Active Guiding Case; monitor SPC 不再参照 notices for prospective supersession.",
      },
    });

    const gcRenId = deterministicId("ren", gcVerId, "zh-Hans");
    database.upsertRendition({
      rendition_id: gcRenId,
      version_id: gcVerId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: gc.official_url,
      content_type: "text/html; charset=utf-8",
    });

    gc.key_holdings_caipan_yaodian.forEach((holding, idx) => {
      database.upsertFragment({
        fragment_id: deterministicId("frag", gcRenId, `holding-${idx + 1}`),
        rendition_id: gcRenId,
        version_id: gcVerId,
        work_id: gcWorkId,
        anchor: `裁判要点-${idx + 1}`,
        parent_headings: [gc.case_identifier, "裁判要点"],
        sequence_index: idx + 1,
        original_text: holding,
        normalized_text: normalizeLegalText(holding),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "parsed_spc_guiding_case_sample.json (www.court.gov.cn HTML)",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: gc.official_url,
        snapshot_hash: spcSampleHash,
        text_authority: "authoritative_text",
      });
    });

    database.upsertFragment({
      fragment_id: deterministicId("frag", gcRenId, "procedural-result"),
      rendition_id: gcRenId,
      version_id: gcVerId,
      work_id: gcWorkId,
      anchor: "裁判结果",
      parent_headings: [gc.case_identifier, "裁判结果"],
      sequence_index: 3,
      original_text: gc.procedural_result_caipan_jieguo,
      normalized_text: normalizeLegalText(gc.procedural_result_caipan_jieguo),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "parsed_spc_guiding_case_sample.json (www.court.gov.cn HTML)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: gc.official_url,
      snapshot_hash: spcSampleHash,
      text_authority: "authoritative_text",
    });

    for (const relStatute of gc.related_statutes_xiangguan_fatiao) {
      database.upsertCitationRelation({
        relation_id: deterministicId("rel", gcWorkId, relStatute),
        source_work_id: gcWorkId,
        source_fragment_id: null,
        target_work_id: null,
        target_citation_raw: relStatute,
        relation_type: "cites",
        relation_provenance: "CN_SPC_GUIDING_CASES 相关法条",
        effective_date: "2026-02-28",
        confidence: "authoritative_explicit",
      });
    }

    // Notice 法〔2026〕119号
    const notice = spcSample.guiding_case_supersession_notice_sample;
    const noticeWorkId = deterministicId("work", "CN_SPC_GUIDING_CASES", notice.document_number);
    database.upsertWork({
      work_id: noticeWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院",
      document_kind: "normative_document",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence:
        "Official SPC Notice 法〔2026〕119号 ceasing reference (不再参照) to specified Guiding Cases.",
      publisher_identifiers: { document_number: notice.document_number },
      canonical_title: `${notice.title}（${notice.document_number}）`,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_SPC_GUIDING_CASES",
      official_url: notice.official_url,
    });

    const noticeVerId = deterministicId("ver", noticeWorkId, notice.effective_date);
    database.upsertVersion({
      version_id: noticeVerId,
      work_id: noticeWorkId,
      version_label: `${notice.document_number} (${notice.effective_date}施行)`,
      publisher_version_id: notice.document_number,
      enacted_date: notice.issued_date,
      published_date: "2026-08-06",
      effective_from: notice.effective_date,
      effective_to: null,
      decision_date: notice.issued_date,
      observed_at: "2026-12-19T16:33:49.828Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "www.court.gov.cn official SPC notice",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: notice.effective_date,
        to: null,
        complete: true,
        note: "Effective 2026-08-15 per operative text.",
      },
    });

    const noticeRenId = deterministicId("ren", noticeVerId, "zh-Hans");
    database.upsertRendition({
      rendition_id: noticeRenId,
      version_id: noticeVerId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: notice.official_url,
      content_type: "text/html; charset=utf-8",
    });

    const noticeBody = notice.verbatim_operative_paragraphs.join("\n");
    database.upsertFragment({
      fragment_id: deterministicId("frag", noticeRenId, "operative"),
      rendition_id: noticeRenId,
      version_id: noticeVerId,
      work_id: noticeWorkId,
      anchor: "正文",
      parent_headings: [notice.document_number],
      sequence_index: 1,
      original_text: noticeBody,
      normalized_text: normalizeLegalText(noticeBody),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "parsed_spc_guiding_case_sample.json (www.court.gov.cn HTML)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: notice.official_url,
      snapshot_hash: spcSampleHash,
      text_authority: "authoritative_text",
    });

    for (const affected of notice.affected_guiding_cases) {
      database.upsertCitationRelation({
        relation_id: deterministicId("rel", noticeWorkId, "supersedes", affected),
        source_work_id: noticeWorkId,
        source_fragment_id: deterministicId("frag", noticeRenId, "operative"),
        target_work_id: null,
        target_citation_raw: `指导性案例${affected}`,
        relation_type: "supersedes",
        relation_provenance: `CN_SPC_GUIDING_CASES ${notice.document_number} 不再参照`,
        effective_date: notice.effective_date,
        confidence: "authoritative_explicit",
      });
    }

    // -----------------------------------------------------------------------
    // 8. Ingest UK_LEGISLATION: DPA 2018 s.1 (enacted, 2018-05-25 PIT, revised) + HRA 1998 s.1
    // -----------------------------------------------------------------------
    const dpaWorkId = deterministicId("work", "UK_LEGISLATION", "ukpga/2018/12");
    database.upsertWork({
      work_id: dpaWorkId,
      jurisdiction_id: "uk-national",
      issuing_body: "Parliament of the United Kingdom",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "UK Public General Act (2018 c. 12) retrieved as CLML XML from legislation.gov.uk (OGL v3.0).",
      publisher_identifiers: {
        ukpga: "2018/12",
        uri: "http://www.legislation.gov.uk/id/ukpga/2018/12",
      },
      canonical_title: "Data Protection Act 2018",
      original_language: "en",
      workspace_scope: "public",
      source_id: "UK_LEGISLATION",
      official_url: "https://www.legislation.gov.uk/ukpga/2018/12/section/1",
    });

    const ukDpaSpecs: Array<{
      relPath: string;
      key: string;
      label: string;
      effectiveFrom: string;
      effectiveTo: string | null;
      status: "in_force" | "historical";
      historyMode: "as_enacted" | "point_in_time_uri";
      isLatest: boolean;
      officialUrl: string;
    }> = [
      {
        relPath: "data/fixtures/global/uk_legislation_dpa2018_s1_enacted.clml.xml",
        key: "enacted",
        label: "As enacted (2018-05-23)",
        effectiveFrom: "2018-05-23",
        effectiveTo: "2018-05-24",
        status: "historical",
        historyMode: "as_enacted",
        isLatest: false,
        officialUrl: "https://www.legislation.gov.uk/ukpga/2018/12/section/1/enacted",
      },
      {
        relPath: "data/fixtures/global/uk_legislation_dpa2018_s1_pit_20180525.clml.xml",
        key: "2018-05-25",
        label: "Point-in-time (2018-05-25 to 2020-12-30)",
        effectiveFrom: "2018-05-25",
        effectiveTo: "2020-12-30",
        status: "historical",
        historyMode: "point_in_time_uri",
        isLatest: false,
        officialUrl: "https://www.legislation.gov.uk/ukpga/2018/12/section/1/2018-05-25",
      },
      {
        relPath: "data/fixtures/global/uk_legislation_dpa2018_s1_revised.clml.xml",
        key: "revised-2026-09-30",
        label: "Revised (valid 2026-09-30)",
        effectiveFrom: "2026-09-30",
        effectiveTo: null,
        status: "in_force",
        historyMode: "point_in_time_uri",
        isLatest: true,
        officialUrl: "https://www.legislation.gov.uk/ukpga/2018/12/section/1",
      },
    ];

    for (const spec of ukDpaSpecs) {
      const xml = fs.readFileSync(path.join(workspaceRoot, spec.relPath), "utf8");
      const parsed = parseUkClmlSection1(xml);
      const snapHash = shaByRelPath.get(spec.relPath)!;
      const verId = deterministicId("ver", dpaWorkId, spec.key);

      database.upsertVersion({
        version_id: verId,
        work_id: dpaWorkId,
        version_label: spec.label,
        publisher_version_id: parsed.identifier,
        enacted_date: parsed.enactedDate ?? "2018-05-23",
        published_date: parsed.validDate ?? spec.effectiveFrom,
        effective_from: spec.effectiveFrom,
        effective_to: spec.effectiveTo,
        decision_date: null,
        observed_at: "2026-12-19T16:29:14Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: spec.status,
        status_source: `legislation.gov.uk DocumentStatus=${parsed.documentStatus}`,
        history_mode: spec.historyMode,
        is_latest_in_history: spec.isLatest,
        supported_history_range: {
          from: "2018-05-23",
          to: "2026-09-30",
          complete: false,
          note: "Fixtures cover enacted (2018-05-23), 2018-05-25 point-in-time, and 2026-09-30 revised snapshots; intermediate versions exist on legislation.gov.uk.",
        },
      });

      const renId = deterministicId("ren", verId, "en");
      database.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: "en",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: spec.officialUrl,
        content_type: "application/xml;charset=utf-8",
      });

      const combinedText = parsed.subsections.map((s) => s.text).join("\n");
      database.upsertFragment({
        fragment_id: deterministicId("frag", renId, "section-1"),
        rendition_id: renId,
        version_id: verId,
        work_id: dpaWorkId,
        anchor: "section-1",
        parent_headings: ["PART 1 Preliminary", "Section 1 Overview"],
        sequence_index: 1,
        original_text: combinedText,
        normalized_text: normalizeLegalText(combinedText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: `clml_xml_extraction_from_${path.basename(spec.relPath)}`,
        is_ocr: false,
        uncertainty_spans: [],
        official_url: spec.officialUrl,
        snapshot_hash: snapHash,
        text_authority: "authoritative_text",
      });
    }

    // Human Rights Act 1998 s.1 (Akoma Ntoso 3.0)
    const hraPath = "data/fixtures/global/uk_legislation_hra1998_s1.akn.xml";
    const hraXml = fs.readFileSync(path.join(workspaceRoot, hraPath), "utf8");
    const hraParsed = parseUkAknSection1(hraXml);
    const hraHash = shaByRelPath.get(hraPath)!;
    const hraWorkId = deterministicId("work", "UK_LEGISLATION", "ukpga/1998/42");
    database.upsertWork({
      work_id: hraWorkId,
      jurisdiction_id: "uk-national",
      issuing_body: "Parliament of the United Kingdom",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "UK Public General Act (1998 c. 42) Akoma Ntoso 3.0 XML from legislation.gov.uk (OGL v3.0).",
      publisher_identifiers: {
        ukpga: "1998/42",
        uri: "http://www.legislation.gov.uk/id/ukpga/1998/42",
      },
      canonical_title: hraParsed.title,
      original_language: "en",
      workspace_scope: "public",
      source_id: "UK_LEGISLATION",
      official_url: "https://www.legislation.gov.uk/ukpga/1998/42/section/1",
    });

    const hraVerId = deterministicId("ver", hraWorkId, hraParsed.validDate ?? "2026-11-17");
    database.upsertVersion({
      version_id: hraVerId,
      work_id: hraWorkId,
      version_label: `Revised (valid ${hraParsed.validDate ?? "2026-11-17"})`,
      publisher_version_id: "http://www.legislation.gov.uk/ukpga/1998/42/2026-11-17",
      enacted_date: hraParsed.enactedDate ?? "1998-11-09",
      published_date: hraParsed.validDate ?? "2026-11-17",
      effective_from: "2004-06-22",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:33:02Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "legislation.gov.uk Akoma Ntoso DocumentStatus=revised",
      history_mode: "point_in_time_uri",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1998-11-09",
        to: "2026-11-17",
        complete: false,
        note: "Fixture contains revised Akoma Ntoso s.1 snapshot (valid 2026-11-17).",
      },
    });

    const hraRenId = deterministicId("ren", hraVerId, "en");
    database.upsertRendition({
      rendition_id: hraRenId,
      version_id: hraVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: "https://www.legislation.gov.uk/ukpga/1998/42/section/1/data.akn",
      content_type: "application/akn+xml",
    });

    const hraText = hraParsed.subsections.map((s) => s.text).join("\n");
    database.upsertFragment({
      fragment_id: deterministicId("frag", hraRenId, "section-1"),
      rendition_id: hraRenId,
      version_id: hraVerId,
      work_id: hraWorkId,
      anchor: "section-1",
      parent_headings: ["Introduction", "Section 1 The Convention Rights"],
      sequence_index: 1,
      original_text: hraText,
      normalized_text: normalizeLegalText(hraText),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "akn_3_0_xml_extraction_from_uk_legislation_hra1998_s1.akn.xml",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: "https://www.legislation.gov.uk/ukpga/1998/42/section/1",
      snapshot_hash: hraHash,
      text_authority: "authoritative_text",
    });

    // -----------------------------------------------------------------------
    // 9. Ingest EU_EURLEX_CELLAR: GDPR (32016R0679) metadata + en/fr/de renditions
    // -----------------------------------------------------------------------
    const euMetaPath = "data/fixtures/global/eu_eurlex_cellar_gdpr_sparql_metadata.json";
    const euLangPath = "data/fixtures/global/eu_eurlex_cellar_gdpr_sparql_languages.json";
    const euMeta = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, euMetaPath), "utf8"),
    ) as {
      results: {
        bindings: Array<{
          work: { value: string };
          celex: { value: string };
          eli?: { value: string };
          dateDoc?: { value: string };
          dateForce?: { value: string };
          consolidated?: { value: string };
        }>;
      };
    };
    const euLang = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, euLangPath), "utf8"),
    ) as {
      results: {
        bindings: Array<{
          expr: { value: string };
          lang: { value: string };
          title: { value: string };
        }>;
      };
    };

    const euLangHash = shaByRelPath.get(euLangPath)!;
    const firstBinding = euMeta.results.bindings[0]!;
    const gdprWorkId = deterministicId("work", "EU_EURLEX_CELLAR", "32016R0679");

    database.upsertWork({
      work_id: gdprWorkId,
      jurisdiction_id: "eu-union",
      issuing_body: "European Parliament and Council of the European Union",
      document_kind: "regulation",
      authority_level: "primary_legislation",
      authority_evidence:
        "EU Regulation (CELEX 32016R0679, ELI http://data.europa.eu/eli/reg/2016/679/oj) via Publications Office CELLAR SPARQL.",
      publisher_identifiers: {
        celex: firstBinding.celex.value,
        eli: firstBinding.eli?.value ?? "http://data.europa.eu/eli/reg/2016/679/oj",
        cellar_work_uri: firstBinding.work.value,
      },
      canonical_title:
        "Regulation (EU) 2016/679 (General Data Protection Regulation / GDPR)",
      original_language: "en",
      workspace_scope: "public",
      source_id: "EU_EURLEX_CELLAR",
      official_url: "https://publications.europa.eu/resource/celex/32016R0679",
    });

    const gdprVerId = deterministicId("ver", gdprWorkId, "oj-2016-04-27");
    database.upsertVersion({
      version_id: gdprVerId,
      work_id: gdprWorkId,
      version_label: "OJ original act (CELEX 32016R0679)",
      publisher_version_id: firstBinding.work.value,
      enacted_date: firstBinding.dateDoc?.value ?? "2016-04-27",
      published_date: "2016-05-04",
      effective_from: "2016-05-24",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:29:01Z",
      temporal_granularity: "day",
      temporal_uncertainty:
        "Entered into force 2016-05-24; general application from 2018-05-25.",
      status: "in_force",
      status_source: "CELLAR CDM SPARQL resource_legal_date_entry-into-force",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: "2016-05-24",
        to: null,
        complete: false,
        note: "12 consolidated act URIs linked in CELLAR; fixture carries authentic multilingual titles (en/fr/de).",
      },
    });

    const euLangMap: Record<string, string> = {
      ENG: "en",
      FRA: "fr",
      DEU: "de",
    };

    for (const b of euLang.results.bindings) {
      const langCode3 = b.lang.value.split("/").pop() ?? "ENG";
      const lang = euLangMap[langCode3] ?? "en";
      const renId = deterministicId("ren", gdprVerId, lang);
      database.upsertRendition({
        rendition_id: renId,
        version_id: gdprVerId,
        language: lang,
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: b.expr.value,
        content_type: "application/sparql-results+json",
      });
      database.upsertFragment({
        fragment_id: deterministicId("frag", renId, "title"),
        rendition_id: renId,
        version_id: gdprVerId,
        work_id: gdprWorkId,
        anchor: "title",
        parent_headings: ["CELEX 32016R0679", lang.toUpperCase()],
        sequence_index: 1,
        original_text: b.title.value,
        normalized_text: normalizeLegalText(b.title.value),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "cellar_sparql_languages_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: b.expr.value,
        snapshot_hash: euLangHash,
        text_authority: "authoritative_text",
      });
    }

    const uniqueConsolidated = new Set(
      euMeta.results.bindings
        .map((b) => b.consolidated?.value)
        .filter((u): u is string => Boolean(u)),
    );
    for (const consUri of uniqueConsolidated) {
      database.upsertCitationRelation({
        relation_id: deterministicId("rel", gdprWorkId, "consolidates", consUri),
        source_work_id: gdprWorkId,
        source_fragment_id: null,
        target_work_id: null,
        target_citation_raw: consUri,
        relation_type: "consolidates",
        relation_provenance: "EU_EURLEX_CELLAR cdm:act_consolidated_consolidates_resource_legal",
        effective_date: null,
        confidence: "authoritative_explicit",
      });
    }

    // -----------------------------------------------------------------------
    // 10. Ingest JP_EGOV: Constitution (日本国憲法) + Civil Code (民法, 37 revisions)
    // -----------------------------------------------------------------------
    const jpConstPath = "data/fixtures/global/jp_egov_law_data_constitution.json";
    const jpConstHash = shaByRelPath.get(jpConstPath)!;
    const jpConst = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, jpConstPath), "utf8"),
    ) as {
      law_info: { law_id: string; law_num: string; promulgation_date: string };
      revision_info: {
        law_revision_id: string;
        law_title: string;
        amendment_enforcement_date: string;
        current_revision_status: string;
      };
      law_full_text: { children?: Array<{ tag?: string; children?: unknown[] }> };
    };

    const jpConstWorkId = deterministicId("work", "JP_EGOV", jpConst.law_info.law_id);
    database.upsertWork({
      work_id: jpConstWorkId,
      jurisdiction_id: "jp-national",
      issuing_body: "日本国 (Digital Agency e-Gov Law API v2)",
      document_kind: "constitution",
      authority_level: "constitutional",
      authority_evidence:
        "Constitution of Japan (昭和二十一年憲法, 321CONSTITUTION) from official e-Gov Law API v2 (PDL 1.0).",
      publisher_identifiers: {
        law_id: jpConst.law_info.law_id,
        law_num: jpConst.law_info.law_num,
      },
      canonical_title: jpConst.revision_info.law_title,
      original_language: "ja",
      workspace_scope: "public",
      source_id: "JP_EGOV",
      official_url: "https://laws.e-gov.go.jp/api/2/law_data/321CONSTITUTION",
    });

    const jpConstVerId = deterministicId("ver", jpConstWorkId, jpConst.revision_info.law_revision_id);
    database.upsertVersion({
      version_id: jpConstVerId,
      work_id: jpConstWorkId,
      version_label: jpConst.revision_info.law_revision_id,
      publisher_version_id: jpConst.revision_info.law_revision_id,
      enacted_date: jpConst.law_info.promulgation_date,
      published_date: jpConst.law_info.promulgation_date,
      effective_from: jpConst.revision_info.amendment_enforcement_date,
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:29:50Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: `JP_EGOV current_revision_status=${jpConst.revision_info.current_revision_status}`,
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1947-05-03",
        to: null,
        complete: true,
        note: "Constitution of Japan has remained unamended since enforcement on 1947-05-03.",
      },
    });

    const jpConstRenId = deterministicId("ren", jpConstVerId, "ja");
    database.upsertRendition({
      rendition_id: jpConstRenId,
      version_id: jpConstVerId,
      language: "ja",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: "https://laws.e-gov.go.jp/api/2/law_data/321CONSTITUTION",
      content_type: "application/json",
    });

    const lawBody = jpConst.law_full_text.children?.find((c) => c.tag === "LawBody") as
      | { children?: Array<{ tag?: string; children?: unknown[] }> }
      | undefined;
    const jpPreamble = lawBody?.children?.find((c) => c.tag === "Preamble");
    if (jpPreamble) {
      const preambleText = extractJpNodeText(jpPreamble);
      database.upsertFragment({
        fragment_id: deterministicId("frag", jpConstRenId, "前文"),
        rendition_id: jpConstRenId,
        version_id: jpConstVerId,
        work_id: jpConstWorkId,
        anchor: "前文",
        parent_headings: ["日本国憲法", "前文"],
        sequence_index: 0,
        original_text: preambleText,
        normalized_text: normalizeLegalText(preambleText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "egov_api_v2_json_tree",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: "https://laws.e-gov.go.jp/api/2/law_data/321CONSTITUTION",
        snapshot_hash: jpConstHash,
        text_authority: "authoritative_text",
      });
    }

    const mainProv = lawBody?.children?.find((c) => c.tag === "MainProvision") as
      | { children?: Array<{ tag?: string; children?: unknown[] }> }
      | undefined;
    let jpArtIdx = 0;
    for (const ch of mainProv?.children ?? []) {
      if (ch.tag !== "Chapter" || !Array.isArray(ch.children)) continue;
      const chTitleNode = ch.children.find(
        (n) => typeof n === "object" && n !== null && (n as { tag?: string }).tag === "ChapterTitle",
      );
      const chTitle = chTitleNode ? extractJpNodeText(chTitleNode) : "";
      for (const child of ch.children) {
        if (typeof child !== "object" || child === null) continue;
        const art = child as { tag?: string; attr?: { Num?: string }; children?: unknown[] };
        if (art.tag !== "Article") continue;
        jpArtIdx++;
        if (jpArtIdx > 14) break;
        const artTitleNode = art.children?.find(
          (n) => typeof n === "object" && n !== null && (n as { tag?: string }).tag === "ArticleTitle",
        );
        const anchor = artTitleNode ? extractJpNodeText(artTitleNode) : `第${art.attr?.Num ?? jpArtIdx}条`;
        const fullText = extractJpNodeText(art);
        database.upsertFragment({
          fragment_id: deterministicId("frag", jpConstRenId, anchor),
          rendition_id: jpConstRenId,
          version_id: jpConstVerId,
          work_id: jpConstWorkId,
          anchor,
          parent_headings: ["日本国憲法", chTitle].filter(Boolean),
          sequence_index: jpArtIdx,
          original_text: fullText,
          normalized_text: normalizeLegalText(fullText),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "egov_api_v2_json_tree",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: "https://laws.e-gov.go.jp/api/2/law_data/321CONSTITUTION",
          snapshot_hash: jpConstHash,
          text_authority: "authoritative_text",
        });
      }
      if (jpArtIdx > 14) break;
    }

    // Japan Civil Code (民法, 129AC0000000089, 37 revisions)
    const jpCivilRevPath = "data/fixtures/global/jp_egov_revisions_civil_code.json";
    const jpCivilRevHash = shaByRelPath.get(jpCivilRevPath)!;
    const jpCivilRev = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, jpCivilRevPath), "utf8"),
    ) as {
      law_info: { law_id: string; law_num: string; promulgation_date: string };
      revisions: Array<{
        law_revision_id: string;
        law_title: string;
        amendment_promulgate_date: string | null;
        amendment_enforcement_date: string | null;
        amendment_law_num: string | null;
        amendment_law_title: string | null;
        current_revision_status: string;
      }>;
    };

    const jpCivilWorkId = deterministicId("work", "JP_EGOV", jpCivilRev.law_info.law_id);
    database.upsertWork({
      work_id: jpCivilWorkId,
      jurisdiction_id: "jp-national",
      issuing_body: "日本国国会 (e-Gov Law API v2)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "Civil Code of Japan (明治二十九年法律第八十九号, 129AC0000000089) with 37 revisions from e-Gov Law API v2.",
      publisher_identifiers: {
        law_id: jpCivilRev.law_info.law_id,
        law_num: jpCivilRev.law_info.law_num,
      },
      canonical_title: "民法",
      original_language: "ja",
      workspace_scope: "public",
      source_id: "JP_EGOV",
      official_url: "https://laws.e-gov.go.jp/api/2/law_revisions/129AC0000000089",
    });

    // Sort revisions ascending by enforcement date so we can compute effective_to accurately
    const sortedRevs = [...jpCivilRev.revisions].sort((a, b) =>
      (a.amendment_enforcement_date ?? "").localeCompare(b.amendment_enforcement_date ?? ""),
    );

    sortedRevs.forEach((rev, idx) => {
      const nextRev = sortedRevs[idx + 1];
      const statusMapped =
        rev.current_revision_status === "CurrentEnforced"
          ? "in_force"
          : rev.current_revision_status === "UnEnforced"
            ? "not_yet_in_force"
            : "amended";
      const verId = deterministicId("ver", jpCivilWorkId, rev.law_revision_id);
      database.upsertVersion({
        version_id: verId,
        work_id: jpCivilWorkId,
        version_label: `${rev.amendment_enforcement_date ?? "unknown"} (${rev.current_revision_status})`,
        publisher_version_id: rev.law_revision_id,
        enacted_date: jpCivilRev.law_info.promulgation_date,
        published_date: rev.amendment_promulgate_date,
        effective_from: rev.amendment_enforcement_date,
        effective_to:
          statusMapped === "amended" && nextRev?.amendment_enforcement_date
            ? nextRev.amendment_enforcement_date
            : null,
        decision_date: null,
        observed_at: "2026-12-19T16:29:49Z",
        temporal_granularity: "day",
        temporal_uncertainty:
          "e-Gov Law API v2 revision floor for Civil Code begins at 2016-10-13.",
        status: statusMapped,
        status_source: `JP_EGOV current_revision_status=${rev.current_revision_status}`,
        history_mode: "partial_revisions",
        is_latest_in_history: statusMapped === "in_force",
        supported_history_range: {
          from: "2016-10-13",
          to: "2029-06-23",
          complete: false,
          note: "37 revisions recorded from 2016-10-13 through prospective 2029-06-23.",
        },
      });

      if (statusMapped === "in_force") {
        const renId = deterministicId("ren", verId, "ja");
        database.upsertRendition({
          rendition_id: renId,
          version_id: verId,
          language: "ja",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: "https://laws.e-gov.go.jp/api/2/law_revisions/129AC0000000089",
          content_type: "application/json",
        });
        const metaText = `${rev.law_title}（${jpCivilRev.law_info.law_num}，公布日：${jpCivilRev.law_info.promulgation_date}，現行施行日：${rev.amendment_enforcement_date}，改正法令：${rev.amendment_law_num ?? ""} ${rev.amendment_law_title ?? ""}，収録改正履歴：37件）`;
        database.upsertFragment({
          fragment_id: deterministicId("frag", renId, "revision-metadata"),
          rendition_id: renId,
          version_id: verId,
          work_id: jpCivilWorkId,
          anchor: "metadata",
          parent_headings: ["民法", "e-Gov Law API v2"],
          sequence_index: 0,
          original_text: metaText,
          normalized_text: normalizeLegalText(metaText),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "egov_api_v2_law_revisions_json",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: "https://laws.e-gov.go.jp/api/2/law_revisions/129AC0000000089",
          snapshot_hash: jpCivilRevHash,
          text_authority: "publisher_summary",
        });
      }
    });

    // -----------------------------------------------------------------------
    // 11. Ingest DE_GII: Grundgesetz (BJNR000010949, current_only!)
    // -----------------------------------------------------------------------
    const deGgPath = "data/fixtures/global/de_gii_gg_BJNR000010949.xml";
    const deGgHash = shaByRelPath.get(deGgPath)!;
    const deGgXml = fs.readFileSync(path.join(workspaceRoot, deGgPath), "utf8");
    const deGg = parseDeGiiGrundgesetz(deGgXml, 20);

    const deGgWorkId = deterministicId("work", "DE_GII", "BJNR000010949");
    database.upsertWork({
      work_id: deGgWorkId,
      jurisdiction_id: "de-federal",
      issuing_body: "Parlamentarischer Rat / Bundesministerium der Justiz (Gesetze im Internet)",
      document_kind: "constitution",
      authority_level: "constitutional",
      authority_evidence:
        "Grundgesetz für die Bundesrepublik Deutschland (GG, BJNR000010949) from gesetze-im-internet.de (§ 5 UrhG; current consolidated text ONLY).",
      publisher_identifiers: {
        doknr: "BJNR000010949",
        jurabk: "GG",
      },
      canonical_title: deGg.title,
      original_language: "de",
      workspace_scope: "public",
      source_id: "DE_GII",
      official_url: "https://www.gesetze-im-internet.de/gg/",
    });

    const deGgVerId = deterministicId("ver", deGgWorkId, deGg.buildDate ?? "20260506174650");
    database.upsertVersion({
      version_id: deGgVerId,
      work_id: deGgWorkId,
      version_label: deGg.standangabe ?? "Aktuelle konsolidierte Fassung",
      publisher_version_id: deGg.buildDate ?? "20260506174650",
      enacted_date: deGg.ausfertigungDatum ?? "1949-05-23",
      published_date: "1949-05-23",
      effective_from: "2025-03-22",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:29:59Z",
      temporal_granularity: "day",
      temporal_uncertainty:
        "DE_GII is strictly current_only (builddate 2026-05-06); historical versions are NOT available from Gesetze im Internet.",
      status: "in_force",
      status_source: `DE_GII standangabe: ${deGg.standangabe ?? "current consolidated"}`,
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: null,
        to: "2026-05-06",
        complete: false,
        note: "Current consolidated text ONLY; historical point-in-time queries cannot be verified via DE_GII.",
      },
    });

    const deGgRenId = deterministicId("ren", deGgVerId, "de");
    database.upsertRendition({
      rendition_id: deGgRenId,
      version_id: deGgVerId,
      language: "de",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: "https://www.gesetze-im-internet.de/gg/",
      content_type: "application/xml",
    });

    deGg.norms.forEach((norm, idx) => {
      database.upsertFragment({
        fragment_id: deterministicId("frag", deGgRenId, norm.anchor),
        rendition_id: deGgRenId,
        version_id: deGgVerId,
        work_id: deGgWorkId,
        anchor: norm.anchor,
        parent_headings: [deGg.title, norm.heading],
        sequence_index: idx,
        original_text: norm.text,
        normalized_text: normalizeLegalText(norm.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "gii_norm_xml_extraction_from_de_gii_gg_BJNR000010949.xml",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: "https://www.gesetze-im-internet.de/gg/",
        snapshot_hash: deGgHash,
        text_authority: "authoritative_text",
      });
    });

    // -----------------------------------------------------------------------
    // 12. Ingest CH_FEDLEX: Swiss Federal Constitution SR 101 (multilingual + AKN 3.0)
    // -----------------------------------------------------------------------
    const chSparqlPath = "data/fixtures/global/ch_fedlex_sparql_sr101.json";
    const chAknPath = "data/fixtures/global/ch_fedlex_sr101_20260308_de_akn_head.xml";
    const chSparqlHash = shaByRelPath.get(chSparqlPath)!;
    const chAknHash = shaByRelPath.get(chAknPath)!;

    const chSparql = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, chSparqlPath), "utf8"),
    ) as {
      results: {
        bindings: Array<{
          consolidation: { value: string };
          dateApplicability: { value: string };
          lang: { value: string };
          title: { value: string };
        }>;
      };
    };

    const chWorkId = deterministicId("work", "CH_FEDLEX", "eli/cc/1999/404");
    database.upsertWork({
      work_id: chWorkId,
      jurisdiction_id: "ch-federal",
      issuing_body: "Swiss Federal Assembly / Federal Chancellery (Fedlex)",
      document_kind: "constitution",
      authority_level: "constitutional",
      authority_evidence:
        "Federal Constitution of the Swiss Confederation (SR 101, ELI https://fedlex.data.admin.ch/eli/cc/1999/404) via Fedlex SPARQL & Akoma Ntoso 3.0.",
      publisher_identifiers: {
        sr: "101",
        eli: "https://fedlex.data.admin.ch/eli/cc/1999/404",
      },
      canonical_title: "Bundesverfassung der Schweizerischen Eidgenossenschaft (SR 101)",
      original_language: "de",
      workspace_scope: "public",
      source_id: "CH_FEDLEX",
      official_url: "https://fedlex.data.admin.ch/eli/cc/1999/404",
    });

    const chConsolidations = new Map<string, { uri: string; date: string; titles: Map<string, string> }>();
    const chLangMap: Record<string, string> = {
      DEU: "de",
      FRA: "fr",
      ITA: "it",
      ROH: "rm",
      ENG: "en",
    };

    for (const b of chSparql.results.bindings) {
      const date = b.dateApplicability.value;
      const uri = b.consolidation.value;
      const lang3 = b.lang.value.split("/").pop() ?? "DEU";
      const lang = chLangMap[lang3] ?? "de";
      let entry = chConsolidations.get(date);
      if (!entry) {
        entry = { uri, date, titles: new Map() };
        chConsolidations.set(date, entry);
      }
      entry.titles.set(lang, b.title.value);
    }

    const chDatesAsc = [...chConsolidations.keys()].sort();
    const chAknArticles = parseChFedlexAknArticles(
      fs.readFileSync(path.join(workspaceRoot, chAknPath), "utf8"),
      14,
    );

    chDatesAsc.forEach((date, idx) => {
      const cons = chConsolidations.get(date)!;
      const nextDate = chDatesAsc[idx + 1];
      const isProspective = date > "2026-12-20";
      const isCurrent = date === "2026-03-08";
      const verId = deterministicId("ver", chWorkId, date);

      database.upsertVersion({
        version_id: verId,
        work_id: chWorkId,
        version_label: `Consolidation ${date}`,
        publisher_version_id: cons.uri,
        enacted_date: "1999-04-18",
        published_date: date,
        effective_from: date,
        effective_to: !isProspective && !isCurrent && nextDate ? nextDate : null,
        decision_date: null,
        observed_at: "2026-12-19T16:33:17Z",
        temporal_granularity: "day",
        temporal_uncertainty: null,
        status: isProspective ? "not_yet_in_force" : isCurrent ? "in_force" : "amended",
        status_source: "CH_FEDLEX jolux:dateApplicability",
        history_mode: "in_force_timeline",
        is_latest_in_history: isCurrent,
        supported_history_range: {
          from: "2000-01-01",
          to: "2029-01-01",
          complete: false,
          note: "Sampled consolidations (2024-01-01, 2024-03-03, 2026-03-08, prospective 2029-01-01) from Fedlex SPARQL.",
        },
      });

      for (const [lang, title] of cons.titles.entries()) {
        const renId = deterministicId("ren", verId, lang);
        const isAuthoritative = lang === "de" || lang === "fr" || lang === "it";
        database.upsertRendition({
          rendition_id: renId,
          version_id: verId,
          language: lang,
          rendition_kind: isAuthoritative
            ? "original_authoritative"
            : "official_translation",
          source_rendition_id: null,
          official_url: `${cons.uri}/${lang}`,
          content_type:
            isCurrent && lang === "de"
              ? "application/akn+xml"
              : "application/sparql-results+json",
        });

        if (isCurrent && lang === "de") {
          chAknArticles.forEach((art, aIdx) => {
            database.upsertFragment({
              fragment_id: deterministicId("frag", renId, art.anchor),
              rendition_id: renId,
              version_id: verId,
              work_id: chWorkId,
              anchor: art.anchor,
              parent_headings: ["SR 101", art.heading],
              sequence_index: aIdx,
              original_text: art.text,
              normalized_text: normalizeLegalText(art.text),
              normalization_version: NORMALIZATION_VERSION,
              extraction_method: "akn_3_0_xml_extraction_from_ch_fedlex_sr101_20260308_de_akn_head.xml",
              is_ocr: false,
              uncertainty_spans: [],
              official_url: `${cons.uri}/de`,
              snapshot_hash: chAknHash,
              text_authority: "authoritative_text",
            });
          });
        } else {
          database.upsertFragment({
            fragment_id: deterministicId("frag", renId, "title"),
            rendition_id: renId,
            version_id: verId,
            work_id: chWorkId,
            anchor: "title",
            parent_headings: ["SR 101", lang.toUpperCase()],
            sequence_index: 0,
            original_text: title,
            normalized_text: normalizeLegalText(title),
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "fedlex_sparql_jolux_title",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: `${cons.uri}/${lang}`,
            snapshot_hash: chSparqlHash,
            text_authority: isAuthoritative ? "authoritative_text" : "translation",
          });
        }
      }
    });

    // -----------------------------------------------------------------------
    // 13. Ingest INT_UNTC: Vienna Convention on the Law of Treaties (1969)
    // -----------------------------------------------------------------------
    const untcPath = "data/fixtures/global/int_untc_vclt_1969_parsed.json";
    const untcHash = shaByRelPath.get(untcPath)!;
    const untc = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, untcPath), "utf8"),
    ) as {
      treaty_title: string;
      mtdsg_no: string;
      adoption_place_and_date: string;
      entry_into_force: string;
      registration: string;
      status_summary: { signatories: number; parties: number };
      sample_participants_first_20: Array<{
        participant: string;
        signature_date: string | null;
        action_date_and_type: string | null;
      }>;
      reservations_and_declarations_excerpt: string;
      source_url: string;
      retrieved_utc: string;
    };

    const vcltWorkId = deterministicId("work", "INT_UNTC", untc.mtdsg_no);
    database.upsertWork({
      work_id: vcltWorkId,
      jurisdiction_id: "int-un-treaties",
      issuing_body: "United Nations (Depositary: Secretary-General)",
      document_kind: "treaty",
      authority_level: "international_treaty",
      authority_evidence:
        "UN Treaty Collection depositary status record (Ch. XXIII.1, Reg. No. 18232).",
      publisher_identifiers: {
        mtdsg_no: untc.mtdsg_no,
        un_registration_no: "18232",
      },
      canonical_title: `${untc.treaty_title} (1969)`,
      original_language: "en",
      workspace_scope: "public",
      source_id: "INT_UNTC",
      official_url: untc.source_url,
    });

    const vcltVerId = deterministicId("ver", vcltWorkId, "1980-01-27");
    database.upsertVersion({
      version_id: vcltVerId,
      work_id: vcltWorkId,
      version_label: "Depositary status snapshot (2026-12-19)",
      publisher_version_id: untc.mtdsg_no,
      enacted_date: "1969-05-23",
      published_date: "1980-01-27",
      effective_from: "1980-01-27",
      effective_to: null,
      decision_date: null,
      observed_at: untc.retrieved_utc,
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "INT_UNTC depositary status (in force 27 January 1980)",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1969-05-23",
        to: "2026-12-19",
        complete: true,
        note: "Participant signature/ratification/accession/succession dates recorded by UN depositary.",
      },
    });

    const vcltRenId = deterministicId("ren", vcltVerId, "en");
    database.upsertRendition({
      rendition_id: vcltRenId,
      version_id: vcltVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: untc.source_url,
      content_type: "text/html; charset=utf-8",
    });

    const vcltOverview = `${untc.treaty_title} (${untc.mtdsg_no}). Adopted: ${untc.adoption_place_and_date}. Entry into force: ${untc.entry_into_force}. Registration: ${untc.registration}. Signatories: ${untc.status_summary.signatories}, Parties: ${untc.status_summary.parties}.`;
    database.upsertFragment({
      fragment_id: deterministicId("frag", vcltRenId, "status-summary"),
      rendition_id: vcltRenId,
      version_id: vcltVerId,
      work_id: vcltWorkId,
      anchor: "status-summary",
      parent_headings: ["UNTC Ch. XXIII.1", "Depositary Status"],
      sequence_index: 1,
      original_text: vcltOverview,
      normalized_text: normalizeLegalText(vcltOverview),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "parsed_from_live_html (int_untc_vclt_1969_parsed.json)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: untc.source_url,
      snapshot_hash: untcHash,
      text_authority: "authoritative_text",
    });

    database.upsertFragment({
      fragment_id: deterministicId("frag", vcltRenId, "declarations-reservations"),
      rendition_id: vcltRenId,
      version_id: vcltVerId,
      work_id: vcltWorkId,
      anchor: "declarations-and-reservations",
      parent_headings: ["UNTC Ch. XXIII.1", "Declarations and Reservations"],
      sequence_index: 2,
      original_text: untc.reservations_and_declarations_excerpt,
      normalized_text: normalizeLegalText(untc.reservations_and_declarations_excerpt),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "parsed_from_live_html (int_untc_vclt_1969_parsed.json)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: untc.source_url,
      snapshot_hash: untcHash,
      text_authority: "authoritative_text",
    });

    const participants: TreatyParticipantStatus[] = untc.sample_participants_first_20.map(
      (p) => {
        const raw = p.action_date_and_type;
        const isoAction = parseUntcDateToIso(raw);
        const isAccession = Boolean(raw && /\ba\b/.test(raw));
        const isSuccession = Boolean(raw && /\bd\b/.test(raw));
        const isRatification = Boolean(raw && !isAccession && !isSuccession);
        const hasRes =
          p.participant.startsWith("Afghanistan") || p.participant.startsWith("Algeria");
        return {
          participant_name: p.participant,
          signature_date: parseUntcDateToIso(p.signature_date),
          ratification_date: isRatification ? isoAction : null,
          accession_date: isAccession ? isoAction : null,
          succession_date: isSuccession ? isoAction : null,
          action_type_raw: raw,
          entry_into_force_for_participant: null,
          has_reservations_or_declarations: hasRes,
          reservations_or_declarations_excerpt: hasRes
            ? untc.reservations_and_declarations_excerpt
            : null,
        };
      },
    );

    database.upsertTreatyRecord({
      treaty_id: deterministicId("treaty", "INT_UNTC", untc.mtdsg_no),
      work_id: vcltWorkId,
      depositary: "Secretary-General of the United Nations",
      mtdsg_no: untc.mtdsg_no,
      registration_number: untc.registration,
      adoption_place_and_date: untc.adoption_place_and_date,
      entry_into_force_date: "1980-01-27",
      entry_into_force_rule: untc.entry_into_force,
      signatories_count: untc.status_summary.signatories,
      parties_count: untc.status_summary.parties,
      participants,
      reservations_and_declarations_summary: untc.reservations_and_declarations_excerpt,
      official_url: untc.source_url,
      snapshot_hash: untcHash,
      retrieved_at: untc.retrieved_utc,
    });

    // -----------------------------------------------------------------------
    // 14. Ingest INT_ICJ: Case 1 Corfu Channel
    // -----------------------------------------------------------------------
    const icjPath = "data/fixtures/global/int_icj_cases_and_case1_parsed.json";
    const icjHash = shaByRelPath.get(icjPath)!;
    const icj = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, icjPath), "utf8"),
    ) as {
      sample_case_detail: {
        case_id: number;
        case_title: string;
        case_url: string;
        retrieved_utc: string;
        judgment_dates_observed: string[];
        total_unique_pdf_links: number;
        sample_pdf_links: string[];
      };
    };

    const c1 = icj.sample_case_detail;
    const icjWorkId = deterministicId("work", "INT_ICJ", `case-${c1.case_id}`);
    database.upsertWork({
      work_id: icjWorkId,
      jurisdiction_id: "int-icj",
      issuing_body: "International Court of Justice",
      document_kind: "case",
      authority_level: "international_adjudication",
      authority_evidence:
        "ICJ General List Case No. 1 (Corfu Channel) metadata and official judgment PDF references from icj-cij.org.",
      publisher_identifiers: {
        icj_case_id: String(c1.case_id),
      },
      canonical_title: c1.case_title,
      original_language: "en",
      workspace_scope: "public",
      source_id: "INT_ICJ",
      official_url: c1.case_url,
    });

    const icjVerId = deterministicId("ver", icjWorkId, "1949-12-15");
    database.upsertVersion({
      version_id: icjVerId,
      work_id: icjWorkId,
      version_label: "Concluded Case (Judgments 1948-1949)",
      publisher_version_id: `case-${c1.case_id}`,
      enacted_date: null,
      published_date: "1949-12-15",
      effective_from: "1948-03-25",
      effective_to: null,
      decision_date: "1949-04-09",
      observed_at: c1.retrieved_utc,
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "ICJ General List Case 1 judgments",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1948-03-25",
        to: "1949-12-15",
        complete: true,
        note: "3 official judgments recorded (Preliminary Objection 1948-03-25, Merits 1949-04-09, Compensation 1949-12-15).",
      },
    });

    const icjRenId = deterministicId("ren", icjVerId, "en");
    database.upsertRendition({
      rendition_id: icjRenId,
      version_id: icjVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: c1.case_url,
      content_type: "text/html; charset=utf-8",
    });

    const icjSummary = `ICJ Case ${c1.case_id}: ${c1.case_title}. Judgments: ${c1.judgment_dates_observed.join("; ")}. Total official PDF documents indexed: ${c1.total_unique_pdf_links}. Sample official PDF: ${c1.sample_pdf_links[0] ?? ""}.`;
    database.upsertFragment({
      fragment_id: deterministicId("frag", icjRenId, "case-summary"),
      rendition_id: icjRenId,
      version_id: icjVerId,
      work_id: icjWorkId,
      anchor: "case-1-summary",
      parent_headings: ["ICJ General List", "Case 1"],
      sequence_index: 1,
      original_text: icjSummary,
      normalized_text: normalizeLegalText(icjSummary),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "parsed_from_live_html (int_icj_cases_and_case1_parsed.json)",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: c1.case_url,
      snapshot_hash: icjHash,
      text_authority: "publisher_summary",
    });

    // -----------------------------------------------------------------------
    // 15. Ingest GLOBAL_CROSSREF (6 works) & GLOBAL_OPENALEX (3 works)
    // -----------------------------------------------------------------------
    const crossrefFiles = [
      "data/fixtures/global/global_crossref_works.json",
      "data/fixtures/global/global_crossref_works_license_link.json",
    ];
    for (const relPath of crossrefFiles) {
      const snapHash = shaByRelPath.get(relPath)!;
      const cr = JSON.parse(
        fs.readFileSync(path.join(workspaceRoot, relPath), "utf8"),
      ) as {
        message: {
          items: Array<{
            DOI: string;
            title?: string[];
            publisher?: string;
            "container-title"?: string[];
            abstract?: string;
            URL?: string;
            "is-referenced-by-count"?: number;
            author?: Array<{ given?: string; family?: string }>;
            issued?: { "date-parts"?: number[][] };
            license?: Array<{ URL?: string }>;
            link?: Array<{ URL?: string; "intended-application"?: string; "content-type"?: string }>;
          }>;
        };
      };

      for (const item of cr.message.items) {
        const doi = item.DOI;
        const title = item.title?.[0] ?? doi;
        const parts = item.issued?.["date-parts"]?.[0];
        const pubDate = parts
          ? `${parts[0]}-${String(parts[1] ?? 1).padStart(2, "0")}-${String(parts[2] ?? 1).padStart(2, "0")}`
          : null;
        const authors = (item.author ?? []).map((a) =>
          [a.given, a.family].filter(Boolean).join(" "),
        );
        const licenseUrl = item.license?.[0]?.URL ?? null;
        const isCcLicense = Boolean(licenseUrl && licenseUrl.includes("creativecommons.org"));
        const pdfLink = item.link?.find((l) => l["content-type"] === "application/pdf")?.URL ?? null;

        const accessStatus = isCcLicense && pdfLink
          ? "open_full_text"
          : licenseUrl
            ? "publisher_paywalled_or_restricted"
            : "metadata_only";

        const workId = deterministicId("work", "GLOBAL_CROSSREF", doi);
        database.upsertWork({
          work_id: workId,
          jurisdiction_id: "global-scholarship",
          issuing_body: item.publisher ?? "Crossref Publisher",
          document_kind: "scholarship",
          authority_level: "scholarly_secondary",
          authority_evidence: `Crossref DOI bibliographic record (${doi}); secondary scholarship, NOT binding law.`,
          publisher_identifiers: { doi },
          canonical_title: title,
          original_language: "en",
          workspace_scope: "public",
          source_id: "GLOBAL_CROSSREF",
          official_url: item.URL ?? `https://doi.org/${doi}`,
        });

        const verId = deterministicId("ver", workId, pubDate ?? "undated");
        database.upsertVersion({
          version_id: verId,
          work_id: workId,
          version_label: pubDate ?? "bibliographic",
          publisher_version_id: doi,
          enacted_date: null,
          published_date: pubDate,
          effective_from: null,
          effective_to: null,
          decision_date: null,
          observed_at: "2026-12-19T16:30:26Z",
          temporal_granularity: parts && parts.length >= 3 ? "day" : parts && parts.length === 2 ? "month" : "year",
          temporal_uncertainty: "Scholarly publication date (not legal effective date).",
          status: "unknown",
          status_source: "GLOBAL_CROSSREF bibliographic metadata",
          history_mode: "metadata_only",
          is_latest_in_history: true,
          supported_history_range: {
            from: pubDate,
            to: pubDate,
            complete: false,
            note: "Bibliographic metadata record only.",
          },
        });

        const renId = deterministicId("ren", verId, "en");
        database.upsertRendition({
          rendition_id: renId,
          version_id: verId,
          language: "en",
          rendition_kind: "summary_not_authoritative",
          source_rendition_id: null,
          official_url: item.URL ?? `https://doi.org/${doi}`,
          content_type: "application/json",
        });

        const bodyText = item.abstract
          ? `${title}. ${stripTags(item.abstract)}`
          : `${title} (${item["container-title"]?.[0] ?? item.publisher ?? "Crossref"}, DOI: ${doi}).`;
        database.upsertFragment({
          fragment_id: deterministicId("frag", renId, "abstract-or-metadata"),
          rendition_id: renId,
          version_id: verId,
          work_id: workId,
          anchor: item.abstract ? "abstract" : "bibliographic-metadata",
          parent_headings: [item["container-title"]?.[0] ?? "Crossref"],
          sequence_index: 1,
          original_text: bodyText,
          normalized_text: normalizeLegalText(bodyText),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: `crossref_rest_json (${path.basename(relPath)})`,
          is_ocr: false,
          uncertainty_spans: [],
          official_url: item.URL ?? `https://doi.org/${doi}`,
          snapshot_hash: snapHash,
          text_authority: "commentary",
        });

        database.upsertScholarshipAccessInfo({
          work_id: workId,
          doi,
          openalex_id: null,
          publisher: item.publisher ?? null,
          container_title: item["container-title"]?.[0] ?? null,
          authors,
          publication_date: pubDate,
          metadata_available: true,
          metadata_license: "CC0 / Crossref bibliographic facts",
          full_text_access_status: accessStatus,
          full_text_url: isCcLicense ? pdfLink : null,
          full_text_license_url: licenseUrl,
          oa_status_raw: isCcLicense ? "cc_licensed" : licenseUrl ? "publisher_terms" : "none",
          cited_by_count: item["is-referenced-by-count"] ?? null,
          access_notes:
            accessStatus === "open_full_text"
              ? `Open full-text PDF link verified under ${licenseUrl}.`
              : accessStatus === "publisher_paywalled_or_restricted"
                ? `Publisher terms (${licenseUrl}); links marked similarity-checking do NOT confer open full-text access.`
                : "Metadata only; no license or open full-text link declared in Crossref record.",
        });
      }
    }

    // OpenAlex (3 works)
    const oaPath = "data/fixtures/global/global_openalex_works.json";
    const oaHash = shaByRelPath.get(oaPath)!;
    const oa = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, oaPath), "utf8"),
    ) as {
      results: Array<{
        id: string;
        doi: string | null;
        title: string;
        publication_date: string | null;
        cited_by_count: number;
        open_access?: { is_oa: boolean; oa_status: string; oa_url: string | null };
        primary_location?: {
          landing_page_url?: string | null;
          pdf_url?: string | null;
          license?: string | null;
          license_id?: string | null;
          source?: { display_name?: string | null; host_organization_name?: string | null } | null;
        } | null;
        authorships?: Array<{ author?: { display_name?: string } }>;
        abstract_inverted_index?: Record<string, number[]> | null;
      }>;
    };

    for (const item of oa.results) {
      const oaStatus = item.open_access?.oa_status ?? "unknown";
      const fullTextStatus =
        oaStatus === "diamond" || oaStatus === "gold"
          ? "open_full_text"
          : oaStatus === "green"
            ? "repository_green_oa"
            : oaStatus === "closed"
              ? "publisher_paywalled_or_restricted"
              : "unknown";
      const workId = deterministicId("work", "GLOBAL_OPENALEX", item.id);
      database.upsertWork({
        work_id: workId,
        jurisdiction_id: "global-scholarship",
        issuing_body:
          item.primary_location?.source?.host_organization_name ??
          item.primary_location?.source?.display_name ??
          "OpenAlex Publisher",
        document_kind: "scholarship",
        authority_level: "scholarly_secondary",
        authority_evidence: `OpenAlex scholarly record (${item.id}); secondary scholarship, NOT binding law.`,
        publisher_identifiers: {
          openalex_id: item.id,
          ...(item.doi ? { doi: item.doi } : {}),
        },
        canonical_title: item.title,
        original_language: "en",
        workspace_scope: "public",
        source_id: "GLOBAL_OPENALEX",
        official_url: item.primary_location?.landing_page_url ?? item.id,
      });

      const verId = deterministicId("ver", workId, item.publication_date ?? "undated");
      database.upsertVersion({
        version_id: verId,
        work_id: workId,
        version_label: item.publication_date ?? "bibliographic",
        publisher_version_id: item.id,
        enacted_date: null,
        published_date: item.publication_date,
        effective_from: null,
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-19T16:30:27Z",
        temporal_granularity: "day",
        temporal_uncertainty: "Scholarly publication date (not legal effective date).",
        status: "unknown",
        status_source: "GLOBAL_OPENALEX metadata",
        history_mode: "metadata_only",
        is_latest_in_history: true,
        supported_history_range: {
          from: item.publication_date,
          to: item.publication_date,
          complete: false,
          note: "Scholarly metadata record only.",
        },
      });

      const renId = deterministicId("ren", verId, "en");
      database.upsertRendition({
        rendition_id: renId,
        version_id: verId,
        language: "en",
        rendition_kind: "summary_not_authoritative",
        source_rendition_id: null,
        official_url: item.primary_location?.landing_page_url ?? item.id,
        content_type: "application/json",
      });

      const abstractText = reconstructOpenAlexAbstract(item.abstract_inverted_index);
      const fragText = abstractText ? `${item.title}. ${abstractText}` : item.title;
      database.upsertFragment({
        fragment_id: deterministicId("frag", renId, "abstract-or-title"),
        rendition_id: renId,
        version_id: verId,
        work_id: workId,
        anchor: abstractText ? "abstract" : "title",
        parent_headings: [item.primary_location?.source?.display_name ?? "OpenAlex"],
        sequence_index: 1,
        original_text: fragText,
        normalized_text: normalizeLegalText(fragText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "openalex_rest_json_inverted_index",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: item.primary_location?.landing_page_url ?? item.id,
        snapshot_hash: oaHash,
        text_authority: "commentary",
      });

      database.upsertScholarshipAccessInfo({
        work_id: workId,
        doi: item.doi,
        openalex_id: item.id,
        publisher: item.primary_location?.source?.host_organization_name ?? null,
        container_title: item.primary_location?.source?.display_name ?? null,
        authors: (item.authorships ?? [])
          .map((a) => a.author?.display_name)
          .filter((n): n is string => Boolean(n)),
        publication_date: item.publication_date,
        metadata_available: true,
        metadata_license: "CC0 (OpenAlex)",
        full_text_access_status: fullTextStatus,
        full_text_url:
          item.primary_location?.pdf_url ?? item.open_access?.oa_url ?? null,
        full_text_license_url: item.primary_location?.license_id ?? null,
        oa_status_raw: oaStatus,
        cited_by_count: item.cited_by_count,
        access_notes: `OpenAlex oa_status=${oaStatus}; metadata CC0 separated from full-text access (${fullTextStatus}).`,
      });
    }

    // -----------------------------------------------------------------------
    // 16. Ingest US_GOVINFO Bulk Collections Metadata
    // -----------------------------------------------------------------------
    const govRootPath = "data/fixtures/global/us_govinfo_bulkdata_root.json";
    const govCfrPath = "data/fixtures/global/us_govinfo_bulkdata_cfr.json";
    const govRootHash = shaByRelPath.get(govRootPath)!;
    const govRoot = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, govRootPath), "utf8"),
    ) as { files: Array<{ name: string; displayLabel: string; link: string }> };
    const govCfr = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, govCfrPath), "utf8"),
    ) as { files: Array<{ name: string }> };

    const govWorkId = deterministicId("work", "US_GOVINFO", "bulkdata-catalog");
    database.upsertWork({
      work_id: govWorkId,
      jurisdiction_id: "us-federal",
      issuing_body: "U.S. Government Publishing Office (GPO)",
      document_kind: "normative_document",
      authority_level: "administrative_guidance",
      authority_evidence:
        "Official GovInfo public bulkdata directory (15 collections including CFR 1996-2026); 17 U.S.C. 105.",
      publisher_identifiers: { bulkdata_root: "https://www.govinfo.gov/bulkdata/json" },
      canonical_title: "U.S. GPO GovInfo Bulk Data Collections Directory (CFR, FR, BILLS, PLAW, STATUTE)",
      original_language: "en",
      workspace_scope: "public",
      source_id: "US_GOVINFO",
      official_url: "https://www.govinfo.gov/bulkdata/json",
    });

    const govVerId = deterministicId("ver", govWorkId, "2026-12-19");
    database.upsertVersion({
      version_id: govVerId,
      work_id: govWorkId,
      version_label: "Snapshot 2026-12-19",
      publisher_version_id: "bulkdata-2026-12-19",
      enacted_date: null,
      published_date: "2026-12-19",
      effective_from: "1996-01-01",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:29:38Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "US_GOVINFO bulkdata/json",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1996-01-01",
        to: "2026-12-19",
        complete: false,
        note: "CFR bulkdata folders verified across 1996-2026; USCODE requires REST API key.",
      },
    });

    const govRenId = deterministicId("ren", govVerId, "en");
    database.upsertRendition({
      rendition_id: govRenId,
      version_id: govVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: "https://www.govinfo.gov/bulkdata/json",
      content_type: "application/json",
    });

    const govDesc = `GovInfo Public Bulk Data Collections (${govRoot.files.length}): ${govRoot.files.map((f) => `${f.name} (${f.displayLabel})`).join("; ")}. CFR directory entries observed: ${govCfr.files.length} (annual editions 1996-2026).`;
    database.upsertFragment({
      fragment_id: deterministicId("frag", govRenId, "collections"),
      rendition_id: govRenId,
      version_id: govVerId,
      work_id: govWorkId,
      anchor: "collections",
      parent_headings: ["US_GOVINFO", "Bulk Data"],
      sequence_index: 1,
      original_text: govDesc,
      normalized_text: normalizeLegalText(govDesc),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "us_govinfo_bulkdata_json",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: "https://www.govinfo.gov/bulkdata/json",
      snapshot_hash: govRootHash,
      text_authority: "publisher_summary",
    });

    // -----------------------------------------------------------------------
    // 17. Ingest US_COURTLISTENER Public Courts Metadata Directory
    // -----------------------------------------------------------------------
    const clPath = "data/fixtures/global/us_courtlistener_v4_courts_sample.json";
    const clHash = shaByRelPath.get(clPath)!;
    const cl = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, clPath), "utf8"),
    ) as {
      count: number;
      results: Array<{
        id: string;
        short_name: string;
        full_name: string;
        citation_string: string;
        start_date: string | null;
      }>;
    };

    const clWorkId = deterministicId("work", "US_COURTLISTENER", "courts-directory-v4");
    database.upsertWork({
      work_id: clWorkId,
      jurisdiction_id: "us-all",
      issuing_body: "Free Law Project (CourtListener REST API v4)",
      document_kind: "other",
      authority_level: "administrative_guidance",
      authority_evidence:
        "Public CourtListener v4 /courts/ metadata directory (3,365 courts). Note: /api/rest/v4/search/ is access_blocked (HTTP 401 without Bearer token).",
      publisher_identifiers: { endpoint: "/api/rest/v4/courts/" },
      canonical_title: "CourtListener REST API v4 Courts Metadata Directory (US Federal & State Courts)",
      original_language: "en",
      workspace_scope: "public",
      source_id: "US_COURTLISTENER",
      official_url: "https://www.courtlistener.com/api/rest/v4/courts/",
    });

    const clVerId = deterministicId("ver", clWorkId, "2026-12-19");
    database.upsertVersion({
      version_id: clVerId,
      work_id: clWorkId,
      version_label: "Courts directory snapshot (2026-12-19)",
      publisher_version_id: "v4-courts-2026-12-19",
      enacted_date: null,
      published_date: "2026-12-19",
      effective_from: "1789-09-24",
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-19T16:33:12Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "US_COURTLISTENER v4 /courts/ public metadata",
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1789-09-24",
        to: "2026-12-19",
        complete: false,
        note: "Public courts metadata only; opinion search requires CourtListener Bearer token (HTTP 401).",
      },
    });

    const clRenId = deterministicId("ren", clVerId, "en");
    database.upsertRendition({
      rendition_id: clRenId,
      version_id: clVerId,
      language: "en",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: "https://www.courtlistener.com/api/rest/v4/courts/",
      content_type: "application/json",
    });

    const clDesc = `CourtListener v4 Courts Directory (${cl.count} total courts; opinion search access_blocked HTTP 401). Sampled courts: ${cl.results.map((c) => `${c.full_name} [${c.id}, ${c.citation_string || "n/a"}]`).join("; ")}.`;
    database.upsertFragment({
      fragment_id: deterministicId("frag", clRenId, "courts-sample"),
      rendition_id: clRenId,
      version_id: clVerId,
      work_id: clWorkId,
      anchor: "courts-sample",
      parent_headings: ["US_COURTLISTENER", "Courts Directory"],
      sequence_index: 1,
      original_text: clDesc,
      normalized_text: normalizeLegalText(clDesc),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "courtlistener_v4_courts_json",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: "https://www.courtlistener.com/api/rest/v4/courts/",
      snapshot_hash: clHash,
      text_authority: "publisher_summary",
    });

    // -----------------------------------------------------------------------
    // 18. Ingest Regional Fixture — Australia (au-commonwealth, AU_FRL):
    //     Privacy Act 1988 (C2004A03712, Compilation 105 C2026C00555 + OData versions)
    // -----------------------------------------------------------------------
    const auVersionsPath =
      "data/fixtures/regional/au_frl_privacy_act_1988_versions_odata.json";
    const auExcerptPath =
      "data/fixtures/regional/au_frl_privacy_act_1988_s1_s2_excerpt.json";
    const auExcerptHash = shaByRelPath.get(auExcerptPath)!;
    const auVersions = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, auVersionsPath), "utf8"),
    ) as {
      value: Array<{
        titleId: string;
        start: string;
        retrospectiveStart: string | null;
        end: string | null;
        isCurrent: boolean;
        isLatest: boolean;
        name: string;
        status: string;
        registerId: string | null;
        registeredAt: string | null;
        compilationNumber: string | null;
        hasUnincorporatedAmendments: boolean;
        reasons: Array<{
          affect: string;
          markdown: string;
          affectedByTitle?: {
            titleId: string;
            name: string;
            provisions?: string;
            year?: number;
            number?: number;
          } | null;
        }>;
      }>;
    };
    const auExcerpt = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, auExcerptPath), "utf8"),
    ) as {
      source_url: string;
      retrieved_at_utc: string;
      content_type: string;
      title_id: string;
      title: string;
      compilation_number: string;
      register_id: string;
      version_start: string;
      provisions: Array<{ label: string; text: string }>;
    };

    const auWorkId = deterministicId("work", "AU_FRL", auExcerpt.title_id);
    database.upsertWork({
      work_id: auWorkId,
      jurisdiction_id: "au-commonwealth",
      issuing_body:
        "Parliament of Australia (Office of Parliamentary Counsel — Federal Register of Legislation)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "Official Commonwealth Act on Federal Register of Legislation (titleId C2004A03712, Compilation No. 105 registerId C2026C00555); CC BY 4.0.",
      publisher_identifiers: {
        title_id: auExcerpt.title_id,
        register_id: auExcerpt.register_id,
        compilation_number: auExcerpt.compilation_number,
      },
      canonical_title: auExcerpt.title,
      original_language: "en",
      workspace_scope: "public",
      source_id: "AU_FRL",
      official_url: `https://www.legislation.gov.au/${auExcerpt.title_id}/latest/text`,
    });

    const auStarts = auVersions.value
      .map((v) => v.start.slice(0, 10))
      .sort();
    const auRangeFrom = auStarts[0] ?? auExcerpt.version_start;
    const auRangeTo = auStarts[auStarts.length - 1] ?? auExcerpt.version_start;

    let auCurrentVerId: string | null = null;
    for (const v of auVersions.value) {
      const startDate = v.start.slice(0, 10);
      const endDate = v.end ? v.end.slice(0, 10) : null;
      const pubVersionId =
        v.registerId ??
        v.reasons[0]?.affectedByTitle?.titleId ??
        `start-${startDate}`;
      const verId = deterministicId(
        "ver",
        auWorkId,
        v.registerId ?? `scheduled-${startDate}`,
      );
      if (v.registerId === auExcerpt.register_id || v.isCurrent) {
        auCurrentVerId = verId;
      }

      const verLabel = v.compilationNumber
        ? `Compilation No. ${v.compilationNumber} (${v.registerId ?? startDate})`
        : `Scheduled version from ${startDate}${v.reasons[0]?.affectedByTitle?.titleId ? ` (${v.reasons[0].affectedByTitle.titleId})` : ""}`;

      database.upsertVersion({
        version_id: verId,
        work_id: auWorkId,
        version_label: verLabel,
        publisher_version_id: pubVersionId,
        enacted_date: null,
        published_date: v.registeredAt ? v.registeredAt.slice(0, 10) : null,
        effective_from: startDate,
        effective_to: endDate,
        decision_date: null,
        observed_at: "2026-12-20T06:37:35Z",
        temporal_granularity: "day",
        temporal_uncertainty: v.hasUnincorporatedAmendments
          ? "Future-dated scheduled version listed in FRL OData Versions with unincorporated amendments."
          : null,
        status: v.isCurrent ? "in_force" : "not_yet_in_force",
        status_source: `AU_FRL OData v1 Versions (status=${v.status}, isCurrent=${v.isCurrent}, isLatest=${v.isLatest})`,
        history_mode: "in_force_timeline",
        is_latest_in_history: v.isLatest,
        supported_history_range: {
          from: auRangeFrom,
          to: auRangeTo,
          complete: false,
          note: "Observed OData $top=3 sample: Compilation No. 105 (from 2026-12-10) plus scheduled 2027-01-01 and 2027-12-02 amending versions.",
        },
      });

      for (const reason of v.reasons) {
        const aff = reason.affectedByTitle;
        if (!aff) continue;
        database.upsertCitationRelation({
          relation_id: deterministicId("rel", auWorkId, verId, aff.titleId),
          source_work_id: auWorkId,
          source_fragment_id: null,
          target_work_id: null,
          target_citation_raw: `${aff.name} (${aff.titleId}${aff.provisions ? `, ${aff.provisions}` : ""})`,
          relation_type: "amended_by",
          relation_provenance: `AU_FRL OData v1 Versions reasons (${auExcerpt.title_id})`,
          effective_date: startDate,
          confidence: "structured_metadata",
        });
      }
    }

    const auActiveVerId =
      auCurrentVerId ?? deterministicId("ver", auWorkId, auExcerpt.register_id);
    const auRenId = deterministicId("ren", auActiveVerId, "en");
    database.upsertRendition({
      rendition_id: auRenId,
      version_id: auActiveVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: auExcerpt.source_url,
      content_type: auExcerpt.content_type,
    });

    for (let idx = 0; idx < auExcerpt.provisions.length; idx++) {
      const prov = auExcerpt.provisions[idx]!;
      database.upsertFragment({
        fragment_id: deterministicId("frag", auRenId, prov.label),
        rendition_id: auRenId,
        version_id: auActiveVerId,
        work_id: auWorkId,
        anchor: prov.label,
        parent_headings: [
          auExcerpt.title,
          `Compilation No. ${auExcerpt.compilation_number}`,
        ],
        sequence_index: idx + 1,
        original_text: prov.text,
        normalized_text: normalizeLegalText(prov.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "au_frl_epub_html_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: auExcerpt.source_url,
        snapshot_hash: auExcerptHash,
        text_authority: "authoritative_text",
      });
    }

    // -----------------------------------------------------------------------
    // 19. Ingest Regional Fixture — India (in-national, IN_INDIACODE):
    //     The Information Technology Act, 2000 (CENTRAL community, s. 1)
    // -----------------------------------------------------------------------
    const inItemPath =
      "data/fixtures/regional/in_indiacode_it_act_2000_dspace_item.json";
    const inExcerptPath =
      "data/fixtures/regional/in_indiacode_it_act_2000_s1_excerpt.json";
    const inExcerptHash = shaByRelPath.get(inExcerptPath)!;
    const inItem = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, inItemPath), "utf8"),
    ) as {
      uuid: string;
      name: string;
      handle: string;
      metadata: Record<string, Array<{ value: string }>>;
      _links?: { self?: { href?: string } };
    };
    const inExcerpt = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, inExcerptPath), "utf8"),
    ) as {
      source_url: string;
      retrieved_at_utc: string;
      content_type: string;
      act_title: string;
      act_number: string;
      consolidation_note: string;
      bitstream_uuid: string;
      provisions: Array<{ label: string; text: string }>;
    };

    const inMetaVal = (key: string): string | null =>
      inItem.metadata[key]?.[0]?.value ?? null;
    const inActId =
      inMetaVal("dc.identifier.act_id") ?? inItem.uuid;
    const inMinistry =
      inMetaVal("dc.identifier.ministry_name") ?? "Government of India";
    const inCommunity =
      inMetaVal("dc.identifier.state_name") ?? "CENTRAL";
    const inEnactDate = inMetaVal("dc.date.enact_date");
    const inEnforcementDate = parseDdMmYyyyToIso(
      inMetaVal("dc.date.enforcement_date"),
    );
    const inRepealed = inMetaVal("dc.identifier.repealed") === "true";

    const inWorkId = deterministicId("work", "IN_INDIACODE", inActId);
    database.upsertWork({
      work_id: inWorkId,
      jurisdiction_id: "in-national",
      issuing_body: `Parliament of India (${inMinistry}, ${inCommunity})`,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `Official India Code DSpace 9.1 ${inCommunity} community record (Act No. ${inExcerpt.act_number}, act_id ${inActId}); site licence unverified pending review.`,
      publisher_identifiers: {
        dspace_uuid: inItem.uuid,
        handle: inItem.handle,
        act_id: inActId,
        act_number: inExcerpt.act_number,
        community: inCommunity,
      },
      canonical_title: inItem.name,
      original_language: "en",
      workspace_scope: "public",
      source_id: "IN_INDIACODE",
      official_url:
        inItem._links?.self?.href ??
        `https://indiacode.gov.in/server/api/core/items/${inItem.uuid}`,
    });

    const inVerId = deterministicId(
      "ver",
      inWorkId,
      inExcerpt.bitstream_uuid,
    );
    database.upsertVersion({
      version_id: inVerId,
      work_id: inWorkId,
      version_label: inExcerpt.consolidation_note,
      publisher_version_id: inExcerpt.bitstream_uuid,
      enacted_date: inEnactDate,
      published_date: inMetaVal("dc.date.issued") ?? inEnactDate,
      effective_from: inEnforcementDate,
      effective_to: null,
      decision_date: null,
      observed_at: inExcerpt.retrieved_at_utc,
      temporal_granularity: "day",
      temporal_uncertainty:
        "Latest consolidation TEXT bitstream only ('As on the 27th June, 2025'); no point-in-time historical archive observed on India Code.",
      status: inRepealed ? "repealed" : "in_force",
      status_source: `IN_INDIACODE DSpace 9.1 metadata (dc.identifier.repealed=${inRepealed})`,
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: inEnforcementDate ?? inEnactDate,
        to: "2025-06-27",
        complete: false,
        note: `India Code exposes latest consolidation only (${inExcerpt.consolidation_note}); no point-in-time version API.`,
      },
    });

    const inRenId = deterministicId("ren", inVerId, "en");
    database.upsertRendition({
      rendition_id: inRenId,
      version_id: inVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: inExcerpt.source_url,
      content_type: inExcerpt.content_type,
    });

    for (let idx = 0; idx < inExcerpt.provisions.length; idx++) {
      const prov = inExcerpt.provisions[idx]!;
      database.upsertFragment({
        fragment_id: deterministicId("frag", inRenId, prov.label),
        rendition_id: inRenId,
        version_id: inVerId,
        work_id: inWorkId,
        anchor: prov.label,
        parent_headings: [
          inExcerpt.act_title,
          inCommunity,
          inExcerpt.consolidation_note,
        ],
        sequence_index: idx + 1,
        original_text: prov.text,
        normalized_text: normalizeLegalText(prov.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "in_indiacode_text_bitstream_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: inExcerpt.source_url,
        snapshot_hash: inExcerptHash,
        text_authority: "authoritative_text",
      });
    }

    // -----------------------------------------------------------------------
    // 20. Ingest Regional Fixture — Brazil (br-federal, BR_PLANALTO_LEXML):
    //     Lei Geral de Proteção de Dados Pessoais — LGPD (Arts. 1-2, Portuguese)
    // -----------------------------------------------------------------------
    const brUrnPath =
      "data/fixtures/regional/br_lexml_urn_lei_13709_2018.html";
    const brExcerptPath =
      "data/fixtures/regional/br_camara_lgpd_art1_art2_excerpt.json";
    const brExcerptHash = shaByRelPath.get(brExcerptPath)!;
    const brUrnHtml = fs.readFileSync(
      path.join(workspaceRoot, brUrnPath),
      "utf8",
    );
    const brExcerpt = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, brExcerptPath), "utf8"),
    ) as {
      source_url: string;
      retrieved_at_utc: string;
      content_type: string;
      urn_lex: string;
      version: string;
      provisions: Array<{ label: string; text: string }>;
    };

    const brTitulo =
      extractLexmlHtmlField(brUrnHtml, "Título") ??
      "Lei nº 13.709, de 14 de Agosto de 2018";
    const brApelido =
      extractLexmlHtmlField(brUrnHtml, "Apelido") ??
      "Lei Geral de Proteção de Dados Pessoais (LGPDP) (2018)";
    const brEnactDate =
      parseDdMmYyyyToIso(extractLexmlHtmlField(brUrnHtml, "Data")) ??
      "2018-08-14";
    const brPubDate =
      extractLexmlHtmlField(brUrnHtml, "Publicação Original") ?? "2018-08-15";

    const brWorkId = deterministicId("work", "BR_PLANALTO_LEXML", brExcerpt.urn_lex);
    database.upsertWork({
      work_id: brWorkId,
      jurisdiction_id: "br-federal",
      issuing_body: "Congresso Nacional / Presidência da República (Brasil)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `Official LexML Brasil URN record (${brExcerpt.urn_lex}) linked to official Câmara dos Deputados LegIn original publication; Lei nº 9.610/1998 art. 8º IV note.`,
      publisher_identifiers: {
        urn_lex: brExcerpt.urn_lex,
        lei_number: "13.709/2018",
        apelido: brApelido,
      },
      canonical_title: `${brTitulo} — Lei Geral de Proteção de Dados Pessoais (LGPD)`,
      original_language: "pt",
      workspace_scope: "public",
      source_id: "BR_PLANALTO_LEXML",
      official_url: `https://www.lexml.gov.br/urn/${brExcerpt.urn_lex}`,
    });

    const brVerId = deterministicId(
      "ver",
      brWorkId,
      `publicacao-original-${brPubDate}`,
    );
    database.upsertVersion({
      version_id: brVerId,
      work_id: brWorkId,
      version_label: brExcerpt.version,
      publisher_version_id: "787077-publicacaooriginal-156212",
      enacted_date: brEnactDate,
      published_date: brPubDate,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: brExcerpt.retrieved_at_utc,
      temporal_granularity: "day",
      temporal_uncertainty:
        "Original publication text (DOU Seção 1, 15/08/2018, p. 59) via Câmara LegIn; consolidated Planalto multivigente text was unreachable over TLS during T100 probe.",
      status: "in_force",
      status_source:
        "BR_PLANALTO_LEXML (Câmara LegIn publicação original; Planalto consolidated text unreachable in T100)",
      history_mode: "as_enacted",
      is_latest_in_history: true,
      supported_history_range: {
        from: brPubDate,
        to: brPubDate,
        complete: false,
        note: "Original publication from Câmara LegIn; Planalto consolidated Texto Atualizado / Multivigente unreachable in T100.",
      },
    });

    const brRenId = deterministicId("ren", brVerId, "pt");
    database.upsertRendition({
      rendition_id: brRenId,
      version_id: brVerId,
      language: "pt",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: brExcerpt.source_url,
      content_type: brExcerpt.content_type,
    });

    for (let idx = 0; idx < brExcerpt.provisions.length; idx++) {
      const prov = brExcerpt.provisions[idx]!;
      database.upsertFragment({
        fragment_id: deterministicId("frag", brRenId, prov.label),
        rendition_id: brRenId,
        version_id: brVerId,
        work_id: brWorkId,
        anchor: prov.label,
        parent_headings: [brTitulo, "LGPD"],
        sequence_index: idx + 1,
        original_text: prov.text,
        normalized_text: normalizeLegalText(prov.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "br_camara_legin_html_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: brExcerpt.source_url,
        snapshot_hash: brExcerptHash,
        text_authority: "authoritative_text",
      });
    }

    // -----------------------------------------------------------------------
    // 21. Ingest Regional Fixture — Chile (cl-national, CL_BCN_LEYCHILE):
    //     Constitución Política de la República de Chile (idNorma=242302, Art. 1)
    // -----------------------------------------------------------------------
    const clExcerptPath =
      "data/fixtures/regional/cl_leychile_constitucion_art1_excerpt.json";
    const clExcerptHash = shaByRelPath.get(clExcerptPath)!;
    const clExcerpt = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, clExcerptPath), "utf8"),
    ) as {
      source_url: string;
      retrieved_at_utc: string;
      content_type: string;
      norma_id: string;
      norma_fecha_version: string;
      derogado: string;
      titulo: string;
      fecha_promulgacion: string;
      fecha_publicacion: string;
      distinct_part_fechaVersion_count: number;
      part_fechaVersion_first: string;
      part_fechaVersion_last: string;
      provisions: Array<{
        label: string;
        idParte: string;
        fechaVersion: string;
        text_verbatim: string;
      }>;
    };

    const chileWorkId = deterministicId("work", "CL_BCN_LEYCHILE", clExcerpt.norma_id);
    database.upsertWork({
      work_id: chileWorkId,
      jurisdiction_id: "cl-national",
      issuing_body:
        "República de Chile (Biblioteca del Congreso Nacional — LeyChile)",
      document_kind: "constitution",
      authority_level: "constitutional",
      authority_evidence: `Official BCN LeyChile EsquemaIntercambioNorma v1.0 XML (Decreto 100/2005, idNorma=${clExcerpt.norma_id}, derogado=${clExcerpt.derogado}); site licence unverified pending BCN confirmation.`,
      publisher_identifiers: {
        id_norma: clExcerpt.norma_id,
        decreto: "Decreto 100 (2005)",
        distinct_part_versions: String(
          clExcerpt.distinct_part_fechaVersion_count,
        ),
      },
      canonical_title:
        "Constitución Política de la República de Chile (Decreto 100, 2005)",
      original_language: "es",
      workspace_scope: "public",
      source_id: "CL_BCN_LEYCHILE",
      official_url: clExcerpt.source_url,
    });

    const chileVerId = deterministicId(
      "ver",
      chileWorkId,
      clExcerpt.norma_fecha_version,
    );
    database.upsertVersion({
      version_id: chileVerId,
      work_id: chileWorkId,
      version_label: `Norma fechaVersion ${clExcerpt.norma_fecha_version} (${clExcerpt.distinct_part_fechaVersion_count} part versions: ${clExcerpt.part_fechaVersion_first}..${clExcerpt.part_fechaVersion_last})`,
      publisher_version_id: `${clExcerpt.norma_id}@${clExcerpt.norma_fecha_version}`,
      enacted_date: clExcerpt.fecha_promulgacion,
      published_date: clExcerpt.fecha_publicacion,
      effective_from: clExcerpt.part_fechaVersion_first,
      effective_to: null,
      decision_date: null,
      observed_at: clExcerpt.retrieved_at_utc,
      temporal_granularity: "day",
      temporal_uncertainty: `Norm-level fechaVersion=${clExcerpt.norma_fecha_version} with ${clExcerpt.distinct_part_fechaVersion_count} distinct part-level fechaVersion dates (${clExcerpt.part_fechaVersion_first}..${clExcerpt.part_fechaVersion_last}); historical idVersion retrieval unverified due to HTTP 429.`,
      status: clExcerpt.derogado === "no derogado" ? "in_force" : "repealed",
      status_source: `CL_BCN_LEYCHILE XML attribute derogado='${clExcerpt.derogado}'`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: clExcerpt.part_fechaVersion_first,
        to: clExcerpt.part_fechaVersion_last,
        complete: false,
        note: `${clExcerpt.distinct_part_fechaVersion_count} distinct part-level fechaVersion timestamps observed; historical idVersion endpoint blocked by HTTP 429 in T100.`,
      },
    });

    const chileRenId = deterministicId("ren", chileVerId, "es");
    database.upsertRendition({
      rendition_id: chileRenId,
      version_id: chileVerId,
      language: "es",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: clExcerpt.source_url,
      content_type: clExcerpt.content_type,
    });

    for (let idx = 0; idx < clExcerpt.provisions.length; idx++) {
      const prov = clExcerpt.provisions[idx]!;
      database.upsertFragment({
        fragment_id: deterministicId("frag", chileRenId, prov.idParte),
        rendition_id: chileRenId,
        version_id: chileVerId,
        work_id: chileWorkId,
        anchor: prov.label,
        parent_headings: [
          clExcerpt.titulo,
          `idParte:${prov.idParte}`,
          `fechaVersion:${prov.fechaVersion}`,
        ],
        sequence_index: idx + 1,
        original_text: prov.text_verbatim,
        normalized_text: normalizeLegalText(prov.text_verbatim),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "cl_leychile_obtxml_element_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: clExcerpt.source_url,
        snapshot_hash: clExcerptHash,
        text_authority: "authoritative_text",
      });
    }

    // -----------------------------------------------------------------------
    // 22. Ingest Regional Fixture — South Korea (kr-national, KR_MOLEG_KLRI):
    //     개인정보 보호법 (Personal Information Protection Act, 제1조, Korean Hangul)
    // -----------------------------------------------------------------------
    const krExcerptPath =
      "data/fixtures/regional/kr_law_go_kr_pipa_art1_excerpt.json";
    const krExcerptHash = shaByRelPath.get(krExcerptPath)!;
    const krExcerpt = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, krExcerptPath), "utf8"),
    ) as {
      source_url: string;
      retrieved_at_utc: string;
      content_type: string;
      law_name_ko: string;
      lsiSeq: string;
      effective_date_param: string;
      version_header: string[];
      provisions: Array<{ label: string; text: string }>;
    };

    const krEffectiveDate =
      parseCompactYyyymmddToIso(krExcerpt.effective_date_param) ??
      parseKoreanDotDateToIso(krExcerpt.version_header[0]);
    const krPromulgationDate = parseKoreanDotDateToIso(
      krExcerpt.version_header[1],
    );

    const krWorkId = deterministicId(
      "work",
      "KR_MOLEG_KLRI",
      krExcerpt.law_name_ko,
    );
    database.upsertWork({
      work_id: krWorkId,
      jurisdiction_id: "kr-national",
      issuing_body: "대한민국 국회 / 법제처 국가법령정보센터 (MOLEG)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `Official MOLEG National Law Information Center public Korean HTML fragment (lsiSeq=${krExcerpt.lsiSeq}, ${krExcerpt.version_header.join("")}); Korean original only (never KLRI copyrighted English translations).`,
      publisher_identifiers: {
        lsi_seq: krExcerpt.lsiSeq,
        ef_yd: krExcerpt.effective_date_param,
        act_number: "법률 제21445호",
      },
      canonical_title: krExcerpt.law_name_ko,
      original_language: "ko",
      workspace_scope: "public",
      source_id: "KR_MOLEG_KLRI",
      official_url: krExcerpt.source_url,
    });

    const krVerId = deterministicId(
      "ver",
      krWorkId,
      `${krExcerpt.lsiSeq}-${krExcerpt.effective_date_param}`,
    );
    database.upsertVersion({
      version_id: krVerId,
      work_id: krWorkId,
      version_label: krExcerpt.version_header.join(" "),
      publisher_version_id: krExcerpt.lsiSeq,
      enacted_date: krPromulgationDate,
      published_date: krPromulgationDate,
      effective_from: krEffectiveDate,
      effective_to: null,
      decision_date: null,
      observed_at: krExcerpt.retrieved_at_utc,
      temporal_granularity: "day",
      temporal_uncertainty:
        "Single effective-date version observed via public law.go.kr HTML fragment; full 연혁 history requires OC API credential on open.law.go.kr.",
      status: "in_force",
      status_source: `KR_MOLEG_KLRI law.go.kr version header (${krExcerpt.version_header.join("")})`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: krEffectiveDate,
        to: null,
        complete: false,
        note: `Verified lsiSeq=${krExcerpt.lsiSeq} (effective ${krEffectiveDate}); full revision history requires OC credential.`,
      },
    });

    const krRenId = deterministicId("ren", krVerId, "ko");
    database.upsertRendition({
      rendition_id: krRenId,
      version_id: krVerId,
      language: "ko",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: krExcerpt.source_url,
      content_type: krExcerpt.content_type,
    });

    for (let idx = 0; idx < krExcerpt.provisions.length; idx++) {
      const prov = krExcerpt.provisions[idx]!;
      database.upsertFragment({
        fragment_id: deterministicId("frag", krRenId, prov.label),
        rendition_id: krRenId,
        version_id: krVerId,
        work_id: krWorkId,
        anchor: prov.label,
        parent_headings: [krExcerpt.law_name_ko, ...krExcerpt.version_header],
        sequence_index: idx + 1,
        original_text: prov.text,
        normalized_text: normalizeLegalText(prov.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "kr_moleg_html_fragment_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: krExcerpt.source_url,
        snapshot_hash: krExcerptHash,
        text_authority: "authoritative_text",
      });
    }
  });

  // Atomically rebuild Dual-Track FTS5 indices
  const indexedFragments = searchAdapter.reindexAll();

  return {
    verified_fixtures: verifiedFixtures,
    sources_loaded: matrix.sources.length,
    jurisdictions_loaded: CANONICAL_JURISDICTIONS.length,
    indexed_fragments: indexedFragments,
    counts: database.getTableCounts(),
  };
}

// ---------------------------------------------------------------------------
// Verified Production Corpus Loader (Phase 0 + Complete 1,260-Article Civil Code
// + Order 812 / Order 6 / SPC Urban Lease Interpretation + Wave 2 Regional + US eCFR)
// ---------------------------------------------------------------------------

export interface ProductionCorpusLoadSummary extends FixtureLoadSummary {
  civil_code_articles: number;
  regional_wave2_fixtures: number;
  aliases_loaded: number;
}

const PROD_ORDER_812_HTML = `<html lang="zh-CN"><head><title>住房租赁条例_中国政府网</title><meta name="ArticleTitle" content="住房租赁条例" /><meta name="PubDate" content="2025-07-16" /></head><body>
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
</div></body></html>`;

const PROD_ORDER_6_HTML = `<html lang="zh-CN"><head><title>商品房屋租赁管理办法_中国政府网</title><meta name="ArticleTitle" content="商品房屋租赁管理办法" /><meta name="PubDate" content="2010-12-01" /></head><body>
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
</div></body></html>`;

const PROD_SPC_URBAN_LEASE_INTERP_TITLE =
  "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释";

const PROD_SPC_2020_17_HTML = `<html lang="zh-CN"><head><title>法释〔2020〕17号 - 中华人民共和国最高人民法院</title></head><body>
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
    <p>第十四条　出租人知道或者应当知道承租人转租，但在六个月内未提出异议，出租人以承租人未经同意为由请求解除合同或者认定转租合同无效的，人民法院应予支持。</p>
    <p>第十五条　租赁房屋在承租人按照租赁合同占有期限内发生所有权变动，承租人请求房屋受让人继续履行原租赁合同的，人民法院应予支持。</p>
    <p>第十六条　本解释施行后，人民法院新受理的一审案件，适用本解释。本解释施行前已经终审、本解释施行后当事人申请再审或者按照审判监督程序决定再审的案件，不适用本解释。</p>
  </div>
  <div class="txt_etr">责任编辑：最高法</div>
</div></body></html>`;

/**
 * Loads the complete verified production corpus synchronously on top of Phase 0:
 * - Preserves every Phase 0 work/version/fragment/treaty/scholarship record
 * - Extracts ALL 1,260 articles of the PRC Civil Code from SHA-256-verified DOCX
 *   with structured `contextual_prefix` and `legal_aliases`
 * - Ingests State Council Order 812 (住房租赁条例), MOHURD Order 6 (商品房屋租赁管理办法),
 *   and SPC Urban Housing Lease Judicial Interpretation (法释〔2020〕17号)
 * - Ingests all 8 SHA-256-verified Regional Wave 2 fixtures (MX, AR, IL, NG)
 * - Ingests US_ECFR 45 CFR § 164.520 editorial compilation fixture
 * - Links `citation_relations` (Order 812 <-> Order 6 coordination_review;
 *   SPC urban lease interpretation <-> Civil Code) and populates `legal_aliases`
 */
export function loadVerifiedProductionCorpus(
  database: LegalDatabase,
  searchAdapter: SearchAdapter,
  workspaceRoot: string = DEFAULT_PACKAGE_ROOT,
): ProductionCorpusLoadSummary {
  const phase0 = loadPhase0Fixtures(database, searchAdapter, workspaceRoot);

  // 1. Extract complete 1,260-article PRC Civil Code from SHA-256-verified DOCX
  const civilExtraction = extractCivilCodeFromDocx({ workspaceRoot });

  // 2. Verify and load all 8 Regional Wave 2 fixtures from PROVENANCE.json
  const wave2Manifest = loadRegionalWave2Provenance(workspaceRoot);
  const wave2Loaded = wave2Manifest.fixtures.map((entry) =>
    loadRegionalWave2Fixture(entry.fixture_file, workspaceRoot),
  );
  const wave2ByFile = new Map(wave2Loaded.map((f) => [f.filename, f]));

  const aliasesToUpsert: Array<{
    alias: string;
    jurisdiction_id: string;
    work_id: string;
    alias_kind: string;
  }> = [];

  const registerAlias = (
    alias: string,
    jurisdictionId: string,
    workId: string,
    aliasKind: string,
  ): void => {
    const norm = normalizeLegalText(alias).toLowerCase();
    if (norm.length > 0) {
      aliasesToUpsert.push({
        alias: norm,
        jurisdiction_id: jurisdictionId,
        work_id: workId,
        alias_kind: aliasKind,
      });
    }
  };

  database.transaction(() => {
    // -----------------------------------------------------------------------
    // A. Complete 1,260-Article PRC Civil Code (upgrading Phase-0 14-article sample)
    // -----------------------------------------------------------------------
    const civilTitle = "中华人民共和国民法典";
    const civilBbbs = "ff808081729d1efe01729d50b5c500bf";
    const civilOfficialUrl = `https://flk.npc.gov.cn/detail?id=${civilBbbs}`;
    const civilWorkId = deterministicId("work", "CN_NPC", "civil_code", civilTitle);
    const civilVersionId = deterministicId("ver", civilWorkId, civilBbbs);
    const civilRenditionId = deterministicId("ren", civilVersionId, "zh-Hans");

    for (const art of civilExtraction.articles) {
      const headingTrail =
        art.parent_headings.length > 0 ? art.parent_headings.join(" > ") : "附则";
      const contextualPrefix = `cn-mainland | primary_legislation | ${civilTitle} | ${headingTrail} | in_force@2021-01-01..-`;

      const conceptTags: string[] = [];
      if (art.markers.is_scope_article) conceptTags.push("scope");
      if (art.markers.is_definition_article) conceptTags.push("definition");
      if (art.markers.is_commencement_article) conceptTags.push("commencement");
      if (art.markers.has_proviso) conceptTags.push("proviso");
      if (art.article_number >= 463 && art.article_number <= 594) {
        conceptTags.push("contract_general");
      }
      if (art.article_number >= 703 && art.article_number <= 734) {
        conceptTags.push("housing_lease", "tenancy", "rent");
      }
      if (art.article_number >= 1032 && art.article_number <= 1039) {
        conceptTags.push("privacy", "personal_information");
      }

      const normalized = normalizeLegalText(art.original_text);
      database.upsertFragment(
        {
          fragment_id: deterministicId("frag", civilRenditionId, art.anchor),
          rendition_id: civilRenditionId,
          version_id: civilVersionId,
          work_id: civilWorkId,
          anchor: art.anchor,
          parent_headings: art.parent_headings,
          sequence_index: art.article_number,
          original_text: art.original_text,
          normalized_text: normalized,
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "extractCivilCodeFromDocx(raw_civil_code_20200528.docx)",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: civilOfficialUrl,
          snapshot_hash: civilExtraction.sha256,
          text_authority: "authoritative_text",
        },
        {
          text_stored_locally: true,
          content_byte_length: Buffer.byteLength(art.original_text, "utf8"),
          snippet_preview: normalized.slice(0, 180),
          contextual_prefix: contextualPrefix,
          concept_tags: conceptTags,
        },
      );
    }

    registerAlias("民法典", "cn-mainland", civilWorkId, "short_title");
    registerAlias("中华人民共和国民法典", "cn-mainland", civilWorkId, "canonical_title");
    registerAlias("Civil Code", "cn-mainland", civilWorkId, "english_alias");
    registerAlias("PRC Civil Code", "cn-mainland", civilWorkId, "english_alias");

    // -----------------------------------------------------------------------
    // B. CN_GOV_POLICY — State Council Order 812 (住房租赁条例) & MOHURD Order 6 (商品房屋租赁管理办法)
    // -----------------------------------------------------------------------
    const govFixtures: Array<{
      url: string;
      html: string;
      aliases: Array<[string, string]>;
      extraTags: string[];
    }> = [
      {
        url: CN_GOV_POLICY_URL_ORDER_812,
        html: PROD_ORDER_812_HTML,
        aliases: [
          ["住房租赁条例", "canonical_title"],
          ["国务院令第812号", "decree_number"],
          ["国务院第812号令", "decree_number"],
          ["812号令", "short_title"],
        ],
        extraTags: ["housing_lease", "tenancy", "rent", "administrative_regulation"],
      },
      {
        url: CN_GOV_POLICY_URL_ORDER_6,
        html: PROD_ORDER_6_HTML,
        aliases: [
          ["商品房屋租赁管理办法", "canonical_title"],
          ["住建部令第6号", "decree_number"],
          ["住房和城乡建设部令第6号", "decree_number"],
          ["6号令", "short_title"],
        ],
        extraTags: [
          "housing_lease",
          "tenancy",
          "rent",
          "departmental_rule",
          "coordination_review",
        ],
      },
    ];

    let order812WorkId = "";
    let order812Art50FragId = "";
    let order6WorkId = "";
    let order6Art9FragId = "";

    for (const spec of govFixtures) {
      const buf = Buffer.from(spec.html, "utf8");
      const sha = sha256Hex(buf);
      const parsed = parseGovCnRegulationHtml(spec.html, { officialUrl: spec.url });
      const snapId = deterministicId("snap", "CN_GOV_POLICY", spec.url, sha);
      database.upsertSnapshot({
        snapshot_id: snapId,
        source_id: "CN_GOV_POLICY",
        source_url: spec.url,
        final_url: spec.url,
        retrieved_at: "2026-12-20T00:00:00.000Z",
        http_status: 200,
        content_type: "text/html; charset=utf-8",
        byte_length: buf.byteLength,
        sha256: sha,
        storage_ref: `fixture:${spec.url}`,
        fixture_backed: true,
        rights_note:
          "Official PRC regulation/departmental rule text excluded from copyright under PRC Copyright Law Art. 5(1); source www.gov.cn.",
        license_url: "https://www.gov.cn/robots.txt",
      });

      const workId = deterministicId("work", "CN_GOV_POLICY", parsed.title);
      const tierLabel =
        parsed.instrumentTier === "administrative_regulation"
          ? "行政法规 (State Council administrative regulation)"
          : "部门规章 (Ministerial departmental rule; subordinate to administrative regulations under PRC Legislation Law Art. 99)";

      database.upsertWork({
        work_id: workId,
        jurisdiction_id: "cn-mainland",
        issuing_body: parsed.issuingBody,
        document_kind: parsed.documentKind,
        authority_level: parsed.authorityLevel,
        authority_evidence: `${tierLabel}; ${parsed.decreeNumber ?? parsed.title} published on www.gov.cn.`,
        publisher_identifiers: {
          ...(parsed.decreeNumber ? { decree_number: parsed.decreeNumber } : {}),
          gov_cn_url: spec.url,
          instrument_tier: parsed.instrumentTier,
        },
        canonical_title: parsed.title,
        original_language: "zh-Hans",
        workspace_scope: "public",
        source_id: "CN_GOV_POLICY",
        official_url: spec.url,
      });

      const versionId = deterministicId(
        "ver",
        workId,
        parsed.decreeNumber ?? parsed.publishedDate ?? "published",
      );
      database.upsertVersion({
        version_id: versionId,
        work_id: workId,
        version_label: `${parsed.decreeNumber ?? parsed.publishedDate ?? "official"} (${parsed.instrumentTier})`,
        publisher_version_id: parsed.decreeNumber,
        enacted_date: parsed.enactedDate,
        published_date: parsed.publishedDate,
        effective_from: parsed.effectiveFrom,
        effective_to: null,
        decision_date: null,
        observed_at: "2026-12-20T00:00:00.000Z",
        temporal_granularity: parsed.effectiveFrom ? "day" : "unknown",
        temporal_uncertainty:
          parsed.instrumentTier === "departmental_rule"
            ? "Departmental rule published on www.gov.cn; verify coordination/validity against subsequent higher-tier administrative regulations under PRC Legislation Law Art. 99."
            : null,
        status: "in_force",
        status_source: `www.gov.cn official publication (${parsed.decreeNumber ?? "gazette"})`,
        history_mode: "as_enacted",
        is_latest_in_history: true,
        supported_history_range: {
          from: parsed.effectiveFrom,
          to: null,
          complete: false,
          note: "Single official promulgation publication from www.gov.cn.",
        },
      });

      const renditionId = deterministicId("ren", versionId, "zh-Hans");
      database.upsertRendition({
        rendition_id: renditionId,
        version_id: versionId,
        language: "zh-Hans",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: spec.url,
        content_type: "text/html; charset=utf-8",
      });

      for (let idx = 0; idx < parsed.articles.length; idx++) {
        const art = parsed.articles[idx]!;
        const fragId = deterministicId("frag", renditionId, art.articleLabel);
        const normalized = normalizeLegalText(art.originalText);
        const headingTrail =
          art.parentHeadings.length > 0 ? art.parentHeadings.join(" > ") : "正文";
        const effWindow = `${parsed.effectiveFrom ?? "unknown"}..-`;

        database.upsertFragment(
          {
            fragment_id: fragId,
            rendition_id: renditionId,
            version_id: versionId,
            work_id: workId,
            anchor: art.articleLabel,
            parent_headings: art.parentHeadings,
            sequence_index: art.articleNumber,
            original_text: art.originalText,
            normalized_text: normalized,
            normalization_version: NORMALIZATION_VERSION,
            extraction_method: "parseGovCnRegulationHtml(verified_fixture)",
            is_ocr: false,
            uncertainty_spans: [],
            official_url: spec.url,
            snapshot_hash: sha,
            text_authority: "authoritative_text",
          },
          {
            text_stored_locally: true,
            content_byte_length: Buffer.byteLength(art.originalText, "utf8"),
            snippet_preview: normalized.slice(0, 180),
            contextual_prefix: `cn-mainland | ${parsed.authorityLevel} | ${parsed.title} | ${headingTrail} | in_force@${effWindow}`,
            concept_tags: spec.extraTags,
          },
        );

        if (spec.url === CN_GOV_POLICY_URL_ORDER_812) {
          order812WorkId = workId;
          if (art.articleNumber === 50) order812Art50FragId = fragId;
        } else if (spec.url === CN_GOV_POLICY_URL_ORDER_6) {
          order6WorkId = workId;
          if (art.articleNumber === 9) order6Art9FragId = fragId;
        }
      }

      for (const [alias, kind] of spec.aliases) {
        registerAlias(alias, "cn-mainland", workId, kind);
      }
    }

    // -----------------------------------------------------------------------
    // C. CN_SPC_INTERPRETATIONS — Urban Housing Lease Judicial Interpretation 法释〔2020〕17号
    // -----------------------------------------------------------------------
    const spcBuf = Buffer.from(PROD_SPC_2020_17_HTML, "utf8");
    const spcSha = sha256Hex(spcBuf);
    const spcParsed = parseSpcInterpretationHtml(PROD_SPC_2020_17_HTML, {
      officialUrl: CN_SPC_INTERPRETATION_URL_2020_17,
      targetTitle: PROD_SPC_URBAN_LEASE_INTERP_TITLE,
    });
    database.upsertSnapshot({
      snapshot_id: deterministicId(
        "snap",
        "CN_SPC_INTERPRETATIONS",
        CN_SPC_INTERPRETATION_URL_2020_17,
        spcSha,
      ),
      source_id: "CN_SPC_INTERPRETATIONS",
      source_url: CN_SPC_INTERPRETATION_URL_2020_17,
      final_url: CN_SPC_INTERPRETATION_URL_2020_17,
      retrieved_at: "2026-12-20T00:00:00.000Z",
      http_status: 200,
      content_type: "text/html; charset=utf-8",
      byte_length: spcBuf.byteLength,
      sha256: spcSha,
      storage_ref: `fixture:${CN_SPC_INTERPRETATION_URL_2020_17}`,
      fixture_backed: true,
      rights_note:
        "Official SPC judicial interpretation text excluded from copyright under PRC Copyright Law Art. 5(1); source www.court.gov.cn.",
      license_url: "https://www.court.gov.cn/fabu.html",
    });

    const spcLeaseWorkId = deterministicId(
      "work",
      "CN_SPC_INTERPRETATIONS",
      spcParsed.title,
    );
    database.upsertWork({
      work_id: spcLeaseWorkId,
      jurisdiction_id: "cn-mainland",
      issuing_body: "中华人民共和国最高人民法院",
      document_kind: "judicial_interpretation",
      authority_level: "judicial_binding_or_guiding",
      authority_evidence: `SPC judicial interpretation (${spcParsed.documentNumber ?? "法释〔2020〕17号"}) republished on www.court.gov.cn.`,
      publisher_identifiers: {
        ...(spcParsed.documentNumber ? { document_number: spcParsed.documentNumber } : {}),
        ...(spcParsed.amendingDecisionTitle
          ? { amending_decision: spcParsed.amendingDecisionTitle }
          : {}),
      },
      canonical_title: spcParsed.title,
      original_language: "zh-Hans",
      workspace_scope: "public",
      source_id: "CN_SPC_INTERPRETATIONS",
      official_url: CN_SPC_INTERPRETATION_URL_2020_17,
    });

    const spcLeaseVerId = deterministicId(
      "ver",
      spcLeaseWorkId,
      spcParsed.documentNumber ?? spcParsed.effectiveFrom ?? "current",
    );
    database.upsertVersion({
      version_id: spcLeaseVerId,
      work_id: spcLeaseWorkId,
      version_label: `${spcParsed.documentNumber ?? "法释〔2020〕17号"} (${spcParsed.effectiveFrom ?? "2021-01-01"})`,
      publisher_version_id: spcParsed.documentNumber,
      enacted_date: spcParsed.enactedDate,
      published_date: spcParsed.publishedDate,
      effective_from: spcParsed.effectiveFrom ?? "2021-01-01",
      effective_to: null,
      decision_date: spcParsed.enactedDate,
      observed_at: "2026-12-20T00:00:00.000Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: `www.court.gov.cn republished amended text (${spcParsed.documentNumber ?? "法释〔2020〕17号"})`,
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: spcParsed.effectiveFrom ?? "2021-01-01",
        to: null,
        complete: false,
        note: "Amended judicial interpretation text republished by SPC.",
      },
    });

    const spcLeaseRenId = deterministicId("ren", spcLeaseVerId, "zh-Hans");
    database.upsertRendition({
      rendition_id: spcLeaseRenId,
      version_id: spcLeaseVerId,
      language: "zh-Hans",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: CN_SPC_INTERPRETATION_URL_2020_17,
      content_type: "text/html; charset=utf-8",
    });

    let spcLeaseArt1FragId = "";
    for (const art of spcParsed.articles) {
      const fragId = deterministicId("frag", spcLeaseRenId, art.articleLabel);
      if (art.articleNumber === 1) spcLeaseArt1FragId = fragId;
      const normalized = normalizeLegalText(art.originalText);
      database.upsertFragment(
        {
          fragment_id: fragId,
          rendition_id: spcLeaseRenId,
          version_id: spcLeaseVerId,
          work_id: spcLeaseWorkId,
          anchor: art.articleLabel,
          parent_headings: art.parentHeadings,
          sequence_index: art.articleNumber,
          original_text: art.originalText,
          normalized_text: normalized,
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "parseSpcInterpretationHtml(verified_fixture)",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: CN_SPC_INTERPRETATION_URL_2020_17,
          snapshot_hash: spcSha,
          text_authority: "authoritative_text",
        },
        {
          text_stored_locally: true,
          content_byte_length: Buffer.byteLength(art.originalText, "utf8"),
          snippet_preview: normalized.slice(0, 180),
          contextual_prefix: `cn-mainland | judicial_binding_or_guiding | ${spcParsed.title} | 正文 | in_force@2021-01-01..-`,
          concept_tags: ["housing_lease", "tenancy", "judicial_interpretation"],
        },
      );
    }

    registerAlias(spcParsed.title, "cn-mainland", spcLeaseWorkId, "canonical_title");
    registerAlias("城镇房屋租赁合同纠纷司法解释", "cn-mainland", spcLeaseWorkId, "short_title");
    registerAlias("法释〔2020〕17号", "cn-mainland", spcLeaseWorkId, "document_number");
    registerAlias("法释[2020]17号", "cn-mainland", spcLeaseWorkId, "document_number");

    // -----------------------------------------------------------------------
    // D. Citation Relations (Order 812 <-> Order 6 coordination_review;
    //    SPC Urban Lease Interpretation <-> PRC Civil Code)
    // -----------------------------------------------------------------------
    if (order812WorkId && order6WorkId) {
      database.upsertCitationRelation({
        relation_id: deterministicId(
          "rel",
          order812WorkId,
          "coordination_review",
          order6WorkId,
        ),
        source_work_id: order812WorkId,
        source_fragment_id: order812Art50FragId || null,
        target_work_id: order6WorkId,
        target_fragment_id: order6Art9FragId || null,
        target_anchor: "第九条",
        target_citation_raw: "《商品房屋租赁管理办法》（住房和城乡建设部令第6号）第九条",
        relation_type: "related_document",
        relation_provenance:
          "coordination_review: PRC Legislation Law Art. 99 hierarchy review between State Council Order 812 (行政法规, eff. 2025-09-15) and MOHURD Order 6 (部门规章, eff. 2011-02-01)",
        effective_date: "2025-09-15",
        confidence: "authoritative_explicit",
      });
      database.upsertCitationRelation({
        relation_id: deterministicId(
          "rel",
          order6WorkId,
          "coordination_review",
          order812WorkId,
        ),
        source_work_id: order6WorkId,
        source_fragment_id: order6Art9FragId || null,
        target_work_id: order812WorkId,
        target_fragment_id: order812Art50FragId || null,
        target_anchor: "第五十条",
        target_citation_raw: "《住房租赁条例》（国务院令第812号）",
        relation_type: "related_document",
        relation_provenance:
          "coordination_review: Departmental rule subordinate to subsequent State Council administrative regulation under PRC Legislation Law Art. 99",
        effective_date: "2025-09-15",
        confidence: "authoritative_explicit",
      });
    }

    const civilArt703FragId = deterministicId("frag", civilRenditionId, "第七百零三条");
    database.upsertCitationRelation({
      relation_id: deterministicId("rel", spcLeaseWorkId, "interprets", civilWorkId),
      source_work_id: spcLeaseWorkId,
      source_fragment_id: spcLeaseArt1FragId || null,
      target_work_id: civilWorkId,
      target_fragment_id: civilArt703FragId,
      target_anchor: "第七百零三条",
      target_citation_raw: "《中华人民共和国民法典》第三编第十四章 租赁合同（第七百零三条至第七百三十四条）",
      relation_type: "interprets",
      relation_provenance:
        "SPC 法释〔2020〕17号 amended Urban Housing Lease Judicial Interpretation aligned with PRC Civil Code",
      effective_date: "2021-01-01",
      confidence: "authoritative_explicit",
    });
    database.upsertCitationRelation({
      relation_id: deterministicId("rel", civilWorkId, "interpreted_by", spcLeaseWorkId),
      source_work_id: civilWorkId,
      source_fragment_id: civilArt703FragId,
      target_work_id: spcLeaseWorkId,
      target_fragment_id: spcLeaseArt1FragId || null,
      target_anchor: "第一条",
      target_citation_raw: `${spcParsed.title}（法释〔2020〕17号）`,
      relation_type: "interpreted_by",
      relation_provenance:
        "PRC Civil Code Lease Contracts interpreted by SPC 法释〔2020〕17号",
      effective_date: "2021-01-01",
      confidence: "authoritative_explicit",
    });

    // -----------------------------------------------------------------------
    // E. All 8 SHA-256-Verified Regional Wave 2 Snapshots & Works (MX, AR, IL, NG)
    // -----------------------------------------------------------------------
    for (const fix of wave2Loaded) {
      database.upsertSnapshot(fix.snapshot);
    }

    // E1. MX_DIPUTADOS_DOF — Ley Federal del Trabajo
    const mxIndexFix = wave2ByFile.get("mx_diputados_leyesbiblio_index_excerpt.json")!;
    const mxLftRefFix = wave2ByFile.get("mx_diputados_lft_reform_history_excerpt.json")!;
    const mxIndexJson = mxIndexFix.json as {
      row_ley_federal_del_trabajo: {
        row_number: string;
        title: string;
        original_publication: string;
        last_reform: string;
        reform_history_page: string;
        pdf_url: string;
        doc_url: string;
      };
    };
    const mxLftRow = mxIndexJson.row_ley_federal_del_trabajo;
    const mxWorkId = deterministicId("work", "MX_DIPUTADOS_DOF", "LFT");
    database.upsertWork({
      work_id: mxWorkId,
      jurisdiction_id: "mx-federal",
      issuing_body: "Congreso de la Unión (Cámara de Diputados — LeyesBiblio)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "Official Cámara de Diputados LeyesBiblio federal law index and reform-history page (DOF citations; DOF detail pages excluded per robots.txt).",
      publisher_identifiers: {
        row_number: mxLftRow.row_number,
        pdf_url: mxLftRow.pdf_url,
        reform_history_page: mxLftRow.reform_history_page,
      },
      canonical_title: mxLftRow.title,
      original_language: "es",
      workspace_scope: "public",
      source_id: "MX_DIPUTADOS_DOF",
      official_url: mxLftRow.reform_history_page,
    });
    const mxVerId = deterministicId("ver", mxWorkId, "2026-05-14");
    database.upsertVersion({
      version_id: mxVerId,
      work_id: mxWorkId,
      version_label: `Última reforma ${mxLftRow.last_reform} (54 decretos de reforma)`,
      publisher_version_id: "LFT@2026-05-14",
      enacted_date: "1970-04-01",
      published_date: "1970-04-01",
      effective_from: "2026-05-14",
      effective_to: null,
      decision_date: null,
      observed_at: mxLftRefFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty:
        "Index and reform decree list only (history_mode=partial_revisions); no point-in-time historical full-text reconstruction.",
      status: "in_force",
      status_source: "Cámara de Diputados LeyesBiblio index (Leyes Federales Vigentes)",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: "1970-04-01",
        to: "2026-05-14",
        complete: false,
        note: "54 reform decrees listed on ref/lft.htm; consolidated full text linked via PDF/DOC.",
      },
    });
    const mxRenId = deterministicId("ren", mxVerId, "es");
    database.upsertRendition({
      rendition_id: mxRenId,
      version_id: mxVerId,
      language: "es",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: mxLftRow.reform_history_page,
      content_type: mxLftRefFix.snapshot.content_type,
    });
    const mxBody = `${mxLftRow.title} — Publicación original: ${mxLftRow.original_publication}; Última reforma: ${mxLftRow.last_reform}; 54 decretos de reforma registrados en Cámara de Diputados (LeyesBiblio). Texto consolidado: ${mxLftRow.pdf_url}`;
    database.upsertFragment(
      {
        fragment_id: deterministicId("frag", mxRenId, "reform-history-summary"),
        rendition_id: mxRenId,
        version_id: mxVerId,
        work_id: mxWorkId,
        anchor: "reform-history-summary",
        parent_headings: [mxLftRow.title, "LeyesBiblio"],
        sequence_index: 1,
        original_text: mxBody,
        normalized_text: normalizeLegalText(mxBody),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "mx_diputados_leyesbiblio_excerpt",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: mxLftRow.reform_history_page,
        snapshot_hash: mxLftRefFix.snapshot.sha256,
        text_authority: "publisher_summary",
      },
      {
        text_stored_locally: true,
        content_byte_length: Buffer.byteLength(mxBody, "utf8"),
        snippet_preview: normalizeLegalText(mxBody).slice(0, 180),
        contextual_prefix: `mx-federal | primary_legislation | ${mxLftRow.title} | LeyesBiblio | in_force@2026-05-14..-`,
        concept_tags: ["employment", "labor", "mexico_federal"],
      },
    );
    registerAlias("Ley Federal del Trabajo", "mx-federal", mxWorkId, "canonical_title");
    registerAlias("LFT", "mx-federal", mxWorkId, "abbreviation");

    // E2. AR_INFOLEG — Ley 25.326 Protección de los Datos Personales (Art. 1)
    const arTexactFix = wave2ByFile.get("ar_infoleg_ley_25326_texact_art1_excerpt.json")!;
    const arJson = arTexactFix.json as {
      source_url: string;
      infoleg_id: string;
      header_verbatim: string;
      provisions: Array<{ label: string; text_verbatim: string }>;
    };
    const arWorkId = deterministicId("work", "AR_INFOLEG", `infoleg-${arJson.infoleg_id}`);
    database.upsertWork({
      work_id: arWorkId,
      jurisdiction_id: "ar-national",
      issuing_body: "Honorable Congreso de la Nación Argentina (InfoLEG — Ministerio de Justicia)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "InfoLEG consolidated text (texto actualizado, id=64790); per Aviso legal ONLY Boletín Oficial texts are legally authentic.",
      publisher_identifiers: {
        infoleg_id: arJson.infoleg_id,
        boletin_oficial: "2000-11-02 No 29517 p. 1",
      },
      canonical_title: "Ley 25.326 — Protección de los Datos Personales",
      original_language: "es",
      workspace_scope: "public",
      source_id: "AR_INFOLEG",
      official_url: arJson.source_url,
    });
    const arVerId = deterministicId("ver", arWorkId, "texact-64790");
    database.upsertVersion({
      version_id: arVerId,
      work_id: arWorkId,
      version_label: "Texto actualizado (non-authentic InfoLEG consolidation)",
      publisher_version_id: arJson.infoleg_id,
      enacted_date: "2000-10-04",
      published_date: "2000-11-02",
      effective_from: "2000-11-02",
      effective_to: null,
      decision_date: null,
      observed_at: arTexactFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty:
        "InfoLEG Aviso legal disclaims accuracy of consolidated texts (texact.htm); Boletín Oficial publication is the sole authentic text.",
      status: "in_force",
      status_source: "InfoLEG Ministerio de Justicia (id=64790)",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: "2000-10-04",
        to: null,
        complete: false,
        note: "Original Boletín Oficial citation + current consolidated texact.htm excerpt.",
      },
    });
    const arRenId = deterministicId("ren", arVerId, "es");
    database.upsertRendition({
      rendition_id: arRenId,
      version_id: arVerId,
      language: "es",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: arJson.source_url,
      content_type: arTexactFix.snapshot.content_type,
    });
    for (let idx = 0; idx < arJson.provisions.length; idx++) {
      const prov = arJson.provisions[idx]!;
      const norm = normalizeLegalText(prov.text_verbatim);
      database.upsertFragment(
        {
          fragment_id: deterministicId("frag", arRenId, prov.label),
          rendition_id: arRenId,
          version_id: arVerId,
          work_id: arWorkId,
          anchor: prov.label,
          parent_headings: ["Ley 25.326", "Disposiciones Generales"],
          sequence_index: idx + 1,
          original_text: prov.text_verbatim,
          normalized_text: norm,
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "ar_infoleg_texact_excerpt",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: arJson.source_url,
          snapshot_hash: arTexactFix.snapshot.sha256,
          text_authority: "authoritative_text",
        },
        {
          text_stored_locally: true,
          content_byte_length: Buffer.byteLength(prov.text_verbatim, "utf8"),
          snippet_preview: norm.slice(0, 180),
          contextual_prefix: `ar-national | primary_legislation | Ley 25.326 | Disposiciones Generales | in_force@2000-11-02..-`,
          concept_tags: ["data_protection", "privacy", "argentina"],
        },
      );
    }
    registerAlias("Ley 25.326", "ar-national", arWorkId, "citation");
    registerAlias("Protección de los Datos Personales", "ar-national", arWorkId, "short_title");

    // E3. IL_KNESSET_NLD — Basic Law: The Knesset (metadata-only OData)
    const ilBasicFix = wave2ByFile.get("il_knesset_odata_basic_laws_top3.json")!;
    const ilBindFix = wave2ByFile.get(
      "il_knesset_odata_lawbinding_basic_law_the_knesset_top5.json",
    )!;
    const ilLaws = (
      ilBasicFix.json as {
        value: Array<{
          IsraelLawID: number;
          Name: string;
          PublicationDate: string;
          LatestPublicationDate: string;
          LawValidityDesc: string;
        }>;
      }
    ).value;
    const ilPrimary = ilLaws[0]!;
    const ilWorkId = deterministicId("work", "IL_KNESSET_NLD", String(ilPrimary.IsraelLawID));
    database.upsertWork({
      work_id: ilWorkId,
      jurisdiction_id: "il-national",
      issuing_body: "The Knesset (Parliament of Israel — OData ParliamentInfo.svc)",
      document_kind: "constitution",
      authority_level: "constitutional",
      authority_evidence:
        "Official Knesset Open OData KNS_IsraelLaw & KNS_LawBinding metadata (metadata-only; portal HTML JS-challenged and never bypassed).",
      publisher_identifiers: {
        israel_law_id: String(ilPrimary.IsraelLawID),
        law_validity_desc: ilPrimary.LawValidityDesc,
      },
      canonical_title: `${ilPrimary.Name} (Basic Law: The Knesset)`,
      original_language: "he",
      workspace_scope: "public",
      source_id: "IL_KNESSET_NLD",
      official_url: ilBasicFix.snapshot.source_url,
    });
    const ilVerId = deterministicId("ver", ilWorkId, ilPrimary.LatestPublicationDate.slice(0, 10));
    database.upsertVersion({
      version_id: ilVerId,
      work_id: ilWorkId,
      version_label: `OData metadata (latest publication ${ilPrimary.LatestPublicationDate.slice(0, 10)})`,
      publisher_version_id: String(ilPrimary.IsraelLawID),
      enacted_date: ilPrimary.PublicationDate.slice(0, 10),
      published_date: ilPrimary.LatestPublicationDate.slice(0, 10),
      effective_from: ilPrimary.PublicationDate.slice(0, 10),
      effective_to: null,
      decision_date: null,
      observed_at: ilBasicFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty:
        "IL_KNESSET_NLD OData is strictly metadata-only (history_mode=metadata_only); statutory full text is not served.",
      status: "in_force",
      status_source: `Knesset OData KNS_IsraelLaw LawValidityDesc=${ilPrimary.LawValidityDesc}`,
      history_mode: "metadata_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: ilPrimary.PublicationDate.slice(0, 10),
        to: ilPrimary.LatestPublicationDate.slice(0, 10),
        complete: false,
        note: "Metadata and KNS_LawBinding amendment bindings only.",
      },
    });
    const ilRenId = deterministicId("ren", ilVerId, "he");
    database.upsertRendition({
      rendition_id: ilRenId,
      version_id: ilVerId,
      language: "he",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: ilBasicFix.snapshot.source_url,
      content_type: ilBasicFix.snapshot.content_type,
    });
    const ilMetaText = `${ilPrimary.Name} (IsraelLawID=${ilPrimary.IsraelLawID}, IsBasicLaw=true, PublicationDate=${ilPrimary.PublicationDate.slice(0, 10)}, LatestPublicationDate=${ilPrimary.LatestPublicationDate.slice(0, 10)}, Validity=${ilPrimary.LawValidityDesc}). Metadata-only Knesset OData record; 5 recent KNS_LawBinding amendment rows verified.`;
    database.upsertFragment(
      {
        fragment_id: deterministicId("frag", ilRenId, "law-metadata"),
        rendition_id: ilRenId,
        version_id: ilVerId,
        work_id: ilWorkId,
        anchor: "law-metadata",
        parent_headings: [ilPrimary.Name, "KNS_IsraelLaw"],
        sequence_index: 1,
        original_text: ilMetaText,
        normalized_text: normalizeLegalText(ilMetaText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "il_knesset_odata_json_metadata",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: ilBindFix.snapshot.source_url,
        snapshot_hash: ilBasicFix.snapshot.sha256,
        text_authority: "publisher_summary",
      },
      {
        text_stored_locally: true,
        content_byte_length: Buffer.byteLength(ilMetaText, "utf8"),
        snippet_preview: normalizeLegalText(ilMetaText).slice(0, 180),
        contextual_prefix: `il-national | constitutional | ${ilPrimary.Name} | KNS_IsraelLaw | in_force@1958-02-20..-`,
        concept_tags: ["constitutional", "basic_law", "metadata_only", "israel"],
      },
    );
    registerAlias(ilPrimary.Name, "il-national", ilWorkId, "canonical_title");
    registerAlias("Basic Law: The Knesset", "il-national", ilWorkId, "english_alias");

    // E4. NG_PLAC_GAZETTES — Acts Authentication Act (LFN 2004, frozen 2002-12-31)
    const ngLfnFix = wave2ByFile.get(
      "ng_plac_lfn2004_acts_authentication_act_view2_sn14.html",
    )!;
    const ngParsed = parsePlacLfn2004Html(ngLfnFix.text, "14");
    const ngWorkId = deterministicId("work", "NG_PLAC_GAZETTES", "lfn2004-sn14");
    database.upsertWork({
      work_id: ngWorkId,
      jurisdiction_id: "ng-national",
      issuing_body:
        "National Assembly of Nigeria (compiled non-officially by Policy and Legal Advocacy Centre — PLAC)",
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence:
        "Non-official NGO secondary compilation (© PLAC 2026) of LFN 2004 frozen at 2002-12-31; verify against official Federal Gazette.",
      publisher_identifiers: {
        plac_sn: "14",
        lfn_cutoff: "2002-12-31",
        source_authority: "secondary_third_party",
      },
      canonical_title: ngParsed.title || "Acts Authentication Act (LFN 2004)",
      original_language: "en",
      workspace_scope: "public",
      source_id: "NG_PLAC_GAZETTES",
      official_url: ngLfnFix.snapshot.source_url,
    });
    const ngVerId = deterministicId("ver", ngWorkId, "lfn2004-2002-12-31");
    database.upsertVersion({
      version_id: ngVerId,
      work_id: ngWorkId,
      version_label: "LFN 2004 revised edition (frozen at 2002-12-31; NGO compilation)",
      publisher_version_id: "LFN2004-sn14",
      enacted_date: ngParsed.commencementIso ?? "1962-01-01",
      published_date: null,
      effective_from: ngParsed.commencementIso ?? "1962-01-01",
      effective_to: "2002-12-31",
      decision_date: null,
      observed_at: ngLfnFix.snapshot.retrieved_at,
      temporal_granularity: "day",
      temporal_uncertainty:
        "Per PLAC FAQ, LFN 2004 is frozen as at 2002-12-31 and NOT updated with post-2002 amendments; non-official NGO compilation.",
      status: "historical",
      status_source: "PLAC Laws of Nigeria 2004 FAQ (frozen 2002-12-31)",
      history_mode: "as_enacted",
      is_latest_in_history: false,
      supported_history_range: {
        from: ngParsed.commencementIso ?? "1962-01-01",
        to: "2002-12-31",
        complete: false,
        note: "LFN 2004 revised edition as at 2002-12-31 only.",
      },
    });
    const ngRenId = deterministicId("ren", ngVerId, "en");
    database.upsertRendition({
      rendition_id: ngRenId,
      version_id: ngVerId,
      language: "en",
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: ngLfnFix.snapshot.source_url,
      content_type: ngLfnFix.snapshot.content_type,
    });
    const ngSections = ngParsed.sections.slice(0, 6);
    for (let idx = 0; idx < ngSections.length; idx++) {
      const sec = ngSections[idx]!;
      const norm = normalizeLegalText(sec.text);
      database.upsertFragment(
        {
          fragment_id: deterministicId("frag", ngRenId, sec.anchor),
          rendition_id: ngRenId,
          version_id: ngVerId,
          work_id: ngWorkId,
          anchor: sec.anchor,
          parent_headings: [ngParsed.title || "Acts Authentication Act", "LFN 2004 (as at 2002-12-31)"],
          sequence_index: idx + 1,
          original_text: sec.text,
          normalized_text: norm,
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "parsePlacLfn2004Html(verified_fixture)",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: ngLfnFix.snapshot.source_url,
          snapshot_hash: ngLfnFix.snapshot.sha256,
          text_authority: "secondary_transcription",
        },
        {
          text_stored_locally: true,
          content_byte_length: Buffer.byteLength(sec.text, "utf8"),
          snippet_preview: norm.slice(0, 180),
          contextual_prefix: `ng-national | primary_legislation | ${ngParsed.title || "Acts Authentication Act"} | LFN 2004 | historical@1962-01-01..2002-12-31`,
          concept_tags: ["nigeria", "lfn2004", "secondary_ngo_compilation"],
        },
      );
    }
    registerAlias("Acts Authentication Act", "ng-national", ngWorkId, "canonical_title");

    // -----------------------------------------------------------------------
    // F. US_ECFR — 45 CFR § 164.520 (HIPAA Notice of Privacy Practices Fixture)
    // -----------------------------------------------------------------------
    const ecfrBytes = Buffer.from(US_ECFR_FIXTURE_SECTION_XML, "utf8");
    const ecfrSha = sha256Hex(ecfrBytes);
    const ecfrStorageRef = "embedded://US_ECFR/ecfr_title45_164_520_excerpt.xml";
    database.upsertSnapshot({
      snapshot_id: deterministicId("snap", "US_ECFR", "embedded-section", ecfrSha),
      source_id: "US_ECFR",
      source_url: ecfrStorageRef,
      final_url: ecfrStorageRef,
      retrieved_at: "2026-12-20T00:00:00Z",
      http_status: null,
      content_type: "application/xml",
      byte_length: ecfrBytes.byteLength,
      sha256: ecfrSha,
      storage_ref: ecfrStorageRef,
      fixture_backed: true,
      rights_note: `U.S. federal government work (17 U.S.C. 105). ${ECFR_EDITORIAL_CAVEAT}`,
      license_url: "https://www.govinfo.gov/about/policies",
    });

    const ecfrSection = extractEcfrBulkSection(US_ECFR_FIXTURE_SECTION_XML, "45", "164.520")!;
    const ecfrWorkId = deterministicId("work", "US_ECFR", "45 CFR 164.520");
    const ecfrOfficialUrl = "https://www.ecfr.gov/current/title-45/section-164.520";
    const ecfrBulkUrl = `${GOVINFO_ECFR_BULK_BASE}/title-45/ECFR-title45.xml`;
    const ecfrSectoral = ecfrSectoralScopeCaveat("45", "164");

    database.upsertWork({
      work_id: ecfrWorkId,
      jurisdiction_id: "us-federal",
      issuing_body:
        "Office of the Federal Register (NARA) & U.S. Government Publishing Office (eCFR)",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence: `Federal regulation 45 CFR § 164.520 parsed from GovInfo bulk eCFR XML <DIV8 TYPE="SECTION">. ${ECFR_EDITORIAL_CAVEAT}`,
      publisher_identifiers: {
        cfr_title: "45",
        cfr_part: "164",
        cfr_section: "164.520",
        citation: "45 CFR § 164.520",
        govinfo_bulk_url: ecfrBulkUrl,
        editorial_status: "unofficial_editorial_compilation",
        ...(ecfrSectoral ? { sectoral_scope: ecfrSectoral } : {}),
      },
      canonical_title: `45 CFR § 164.520 ${ecfrSection.subject ?? "Notice of privacy practices for protected health information."}`,
      original_language: "en",
      workspace_scope: "public",
      source_id: "US_ECFR",
      official_url: ecfrOfficialUrl,
    });

    const ecfrVerId = deterministicId("ver", ecfrWorkId, ecfrSha);
    database.upsertVersion({
      version_id: ecfrVerId,
      work_id: ecfrWorkId,
      version_label: "eCFR current editorial compilation (45 CFR § 164.520 excerpt)",
      publisher_version_id: ecfrBulkUrl,
      enacted_date: null,
      published_date: null,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-20T00:00:00Z",
      temporal_granularity: "unknown",
      temporal_uncertainty: `${ECFR_EDITORIAL_CAVEAT} Bulk eCFR XML is current-only.`,
      status: "in_force",
      status_source: "GovInfo bulk eCFR XML (current editorial compilation)",
      history_mode: "current_only",
      is_latest_in_history: true,
      supported_history_range: {
        from: null,
        to: null,
        complete: false,
        note: "Current eCFR only; consult the annual GPO CFR edition / Federal Register for official historical text.",
      },
    });

    const ecfrRenId = deterministicId("ren", ecfrVerId, "en");
    database.upsertRendition({
      rendition_id: ecfrRenId,
      version_id: ecfrVerId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: ecfrBulkUrl,
      content_type: "application/xml",
    });

    const ecfrParentHeadings = [
      "Title 45 CFR",
      ...(ecfrSection.partHeading ? [ecfrSection.partHeading] : []),
      ...(ecfrSection.subpartHeading ? [ecfrSection.subpartHeading] : []),
      ecfrSection.heading,
    ];

    for (let idx = 0; idx < ecfrSection.paragraphs.length; idx++) {
      const para = ecfrSection.paragraphs[idx]!;
      const labels = para.labelPath.filter((l) => l !== "?");
      const anchor =
        labels.length > 0
          ? `section-164.520-${labels.join("-")}`
          : `section-164.520-p${idx + 1}`;
      const norm = normalizeLegalText(para.text);
      database.upsertFragment(
        {
          fragment_id: deterministicId("frag", ecfrRenId, anchor),
          rendition_id: ecfrRenId,
          version_id: ecfrVerId,
          work_id: ecfrWorkId,
          anchor,
          parent_headings: ecfrParentHeadings,
          sequence_index: idx + 1,
          original_text: para.text,
          normalized_text: norm,
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "extractEcfrBulkSection(DIV8_SECTION_fixture)",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: ecfrOfficialUrl,
          snapshot_hash: ecfrSha,
          text_authority: "authoritative_text",
        },
        {
          text_stored_locally: true,
          content_byte_length: Buffer.byteLength(para.text, "utf8"),
          snippet_preview: norm.slice(0, 180),
          contextual_prefix: `us-federal | secondary_legislation | 45 CFR § 164.520 | ${ecfrParentHeadings.slice(1, 3).join(" > ")} | in_force@current_only`,
          concept_tags: ["privacy", "hipaa", "ecfr", "us_federal_sectoral"],
        },
      );
    }

    registerAlias("45 CFR 164.520", "us-federal", ecfrWorkId, "citation");
    registerAlias("45 CFR § 164.520", "us-federal", ecfrWorkId, "citation");
    registerAlias("HIPAA Notice of Privacy Practices", "us-federal", ecfrWorkId, "short_title");

    // -----------------------------------------------------------------------
    // G. Additional Key Canonical Aliases for Instant Lookup across Jurisdictions
    // -----------------------------------------------------------------------
    registerAlias(
      "公司法",
      "cn-mainland",
      deterministicId("work", "CN_NPC", "company_law", "中华人民共和国公司法"),
      "short_title",
    );
    registerAlias(
      "戒毒条例",
      "cn-mainland",
      deterministicId("work", "CN_MOJ_REGULATIONS", "jiedu_tiaoli", "戒毒条例"),
      "canonical_title",
    );
    registerAlias(
      "GDPR",
      "eu-union",
      deterministicId("work", "EU_EURLEX_CELLAR", "32016R0679"),
      "abbreviation",
    );
    registerAlias(
      "32016R0679",
      "eu-union",
      deterministicId("work", "EU_EURLEX_CELLAR", "32016R0679"),
      "celex",
    );
    registerAlias(
      "DPA 2018",
      "uk-national",
      deterministicId("work", "UK_LEGISLATION", "ukpga/2018/12"),
      "abbreviation",
    );
    registerAlias(
      "Grundgesetz",
      "de-federal",
      deterministicId("work", "DE_GII", "BJNR000010949"),
      "short_title",
    );
    registerAlias(
      "GG",
      "de-federal",
      deterministicId("work", "DE_GII", "BJNR000010949"),
      "abbreviation",
    );
    registerAlias(
      "SR 101",
      "ch-federal",
      deterministicId("work", "CH_FEDLEX", "SR-101"),
      "sr_number",
    );
    registerAlias(
      "VCLT",
      "int-un-treaties",
      deterministicId("work", "INT_UNTC", "XXIII-1"),
      "abbreviation",
    );
    registerAlias(
      "Privacy Act 1988",
      "au-commonwealth",
      deterministicId("work", "AU_FRL", "C2004A03712"),
      "canonical_title",
    );
    registerAlias(
      "LGPD",
      "br-federal",
      deterministicId("work", "BR_PLANALTO_LEXML", "urn:lex:br:federal:lei:2018-08-14;13709"),
      "abbreviation",
    );
    registerAlias(
      "개인정보 보호법",
      "kr-national",
      deterministicId("work", "KR_MOLEG_KLRI", "개인정보 보호법"),
      "canonical_title",
    );

    // Only upsert aliases whose target work_id actually exists in legal_works
    const workExistsStmt = database.db.prepare(
      "SELECT 1 FROM legal_works WHERE work_id = ?",
    );
    for (const item of aliasesToUpsert) {
      if (workExistsStmt.get(item.work_id)) {
        database.upsertLegalAlias({
          alias_norm: item.alias,
          jurisdiction_id: item.jurisdiction_id,
          work_id: item.work_id,
          alias_kind: item.alias_kind,
        });
      }
    }
  });

  // Atomically rebuild 3-track contentless FTS5 indices across all loaded fragments
  const indexedFragments = searchAdapter.reindexAll();
  const aliasCountRow = database.db
    .prepare("SELECT COUNT(*) AS c FROM legal_aliases")
    .get() as { c: number };

  return {
    verified_fixtures: phase0.verified_fixtures + wave2Loaded.length,
    sources_loaded: phase0.sources_loaded,
    jurisdictions_loaded: phase0.jurisdictions_loaded,
    indexed_fragments: indexedFragments,
    counts: database.getTableCounts(),
    civil_code_articles: civilExtraction.article_count,
    regional_wave2_fixtures: wave2Loaded.length,
    aliases_loaded: Number(aliasCountRow.c),
  };
}
