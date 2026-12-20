import {
  type AdapterFetchResult,
  type AdapterSearchItem,
  type CitationCandidate,
  type LegalResolveCitationInput,
  LegalResolveCitationInputSchema,
  type LegalResolveCitationOutput,
  LegalResolveCitationOutputSchema,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  type SourceAuthority,
  type WorkspaceScope,
} from "../contracts/index.js";
import type { LegalDatabase } from "../storage/database.js";
import {
  CorpusIntegrityError,
  CorpusOfflineError,
  type HydratedFragmentText,
  type OnlineCorpusClient,
} from "../storage/online-corpus.js";
import { normalizeLegalText } from "../storage/search-adapter.js";
import type {
  EvidenceScopeKey,
  RetainedEvidenceRecord,
  SessionEvidenceOverlay,
} from "../storage/session-evidence.js";

// ---------------------------------------------------------------------------
// Chinese / Japanese Numeral <-> Arabic Integer Bidirectional Conversion
// ---------------------------------------------------------------------------

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_SMALL_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

const CN_DIGIT_CHARS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;

/**
 * Converts a Chinese/Japanese numeral string or Arabic integer string into a positive integer.
 * Examples:
 * - "第一千零三十二条" / "一千零三十二" -> 1032
 * - "第九万九千条" / "九万九千" -> 99000
 * - "十" -> 10, "十四" -> 14, "二十" -> 20, "一百零一" -> 101
 * - "1032" -> 1032
 */
export function chineseNumeralToInt(input: string): number | null {
  const cleaned = input
    .normalize("NFKC")
    .trim()
    .replace(/^第/, "")
    .replace(/[条條款项項节節章编編]$/, "")
    .trim();

  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) {
    const val = Number.parseInt(cleaned, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }

  let total = 0;
  let section = 0;
  let currentDigit: number | null = null;
  let sawAny = false;

  for (const ch of cleaned) {
    if (ch in CN_DIGITS) {
      sawAny = true;
      currentDigit = CN_DIGITS[ch]!;
    } else if (ch in CN_SMALL_UNITS) {
      sawAny = true;
      const unit = CN_SMALL_UNITS[ch]!;
      const factor = currentDigit === null ? 1 : currentDigit;
      section += factor * unit;
      currentDigit = null;
    } else if (ch === "万" || ch === "萬") {
      sawAny = true;
      if (currentDigit !== null) {
        section += currentDigit;
        currentDigit = null;
      }
      total += (section === 0 ? 1 : section) * 10000;
      section = 0;
    } else {
      return null;
    }
  }

  if (!sawAny) return null;
  if (currentDigit !== null) {
    section += currentDigit;
  }
  const result = total + section;
  return Number.isSafeInteger(result) ? result : null;
}

function smallSectionToChinese(n: number): string {
  if (n === 0) return "";
  const thousands = Math.floor(n / 1000);
  const hundreds = Math.floor((n % 1000) / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;

  let out = "";
  let needZero = false;

  if (thousands > 0) {
    out += `${CN_DIGIT_CHARS[thousands]}千`;
  }
  if (hundreds > 0) {
    out += `${CN_DIGIT_CHARS[hundreds]}百`;
    needZero = false;
  } else if (thousands > 0 && (tens > 0 || ones > 0)) {
    needZero = true;
  }

  if (tens > 0) {
    if (needZero) {
      out += "零";
      needZero = false;
    }
    if (tens === 1 && thousands === 0 && hundreds === 0) {
      out += "十";
    } else {
      out += `${CN_DIGIT_CHARS[tens]}十`;
    }
  } else if ((thousands > 0 || hundreds > 0) && ones > 0) {
    needZero = true;
  }

  if (ones > 0) {
    if (needZero) {
      out += "零";
    }
    out += CN_DIGIT_CHARS[ones];
  }

  return out;
}

/**
 * Converts a non-negative integer (0..99,999,999) into standard Chinese statutory numeral text.
 * Examples: 1 -> "一", 10 -> "十", 101 -> "一百零一", 1032 -> "一千零三十二", 99000 -> "九万九千".
 */
export function intToChineseNumeral(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 99_999_999) {
    throw new RangeError(`Unsupported integer for Chinese numeral conversion: ${n}`);
  }
  if (n === 0) return "零";

  const wan = Math.floor(n / 10000);
  const rem = n % 10000;

  let out = "";
  if (wan > 0) {
    out += `${smallSectionToChinese(wan)}万`;
    if (rem > 0 && rem < 1000) {
      out += "零";
    }
  }
  if (rem > 0) {
    // Handle e.g. 10010 -> "一万零一十"
    if (wan > 0 && rem >= 10 && rem < 20) {
      out += `一十${rem % 10 > 0 ? CN_DIGIT_CHARS[rem % 10] : ""}`;
    } else {
      out += smallSectionToChinese(rem);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Anchor Key Normalization
// ---------------------------------------------------------------------------

/**
 * Produces a canonical anchor key so cross-script / cross-format anchors match reliably:
 * - "第一千零三十二条" / "第1032条" / "Art. 1032" / "Article 1032" / "section-1032" -> "art:1032"
 * - "Art. 5 a" / "Art 5a" -> "art:5a"
 * - "s. 1" / "section 1" / "section-1" -> "art:1"
 * - "§ 558a" / "§ 558 Abs. 1" -> "art:558a" / "art:558"
 * - "§ 164.520" / "164.520" -> "sec:164.520"
 */
export function canonicalizeAnchorKey(anchor: string): string {
  const norm = anchor.normalize("NFKC").trim();
  if (!norm) return "";

  // Chinese / Japanese article pattern: 第...条 / 第...條 (with optional 之 sub-article and trailing 第...款)
  const cjkArt =
    /^第\s*([零〇一二两兩三四五六七八九十百千万萬\d]+)\s*[条條](?:\s*之\s*([零〇一二两兩三四五六七八九十百千万萬\d]+))?(?:\s*第\s*[零〇一二三四五六七八九十\d]+\s*[款项項])?$/i.exec(
      norm,
    );
  if (cjkArt && cjkArt[1]) {
    const num = chineseNumeralToInt(cjkArt[1]);
    if (num !== null) {
      const sub = cjkArt[2] ? chineseNumeralToInt(cjkArt[2]) : null;
      return sub !== null ? `art:${num}-${sub}` : `art:${num}`;
    }
  }

  // US CFR / dotted decimal section pattern: § 164.520, Section 164.520(a)(1), section-164.520-a-1
  const decimalSec =
    /^(?:(?:section|sec\.?|s\.?|§+)\s*-?\s*)?(\d+\.\d+(?:\.\d+)*)(?:\([a-z0-9]+\)|-[a-z0-9]+)*$/i.exec(
      norm,
    );
  if (decimalSec && decimalSec[1]) {
    return `sec:${decimalSec[1].toLowerCase()}`;
  }

  // European / Common-law Article / Section pattern (tolerates trailing Abs. N, (N), or -N subsection)
  const latinArt =
    /^(?:art\.?|artikel|artículo|article|section|sec\.?|s\.?|§+)\s*-?\s*(\d+)(?:\s*([a-z]))?(?:\s*(?:Abs\.?\s*\d+|\([a-z0-9]+\)|-\d+))*$/i.exec(
      norm,
    );
  if (latinArt && latinArt[1]) {
    const num = Number.parseInt(latinArt[1], 10);
    const suffix = (latinArt[2] ?? "").toLowerCase();
    return `art:${num}${suffix}`;
  }

  return norm.toLowerCase().replace(/\s+/g, " ");
}

export function buildAnchorCandidates(
  articleNumber: number,
  articleSuffix?: string | null,
): string[] {
  const suffix = (articleSuffix ?? "").trim().toLowerCase();
  const candidates: string[] = [];
  if (!suffix && articleNumber >= 1 && articleNumber <= 99_999_999) {
    const cn = intToChineseNumeral(articleNumber);
    candidates.push(`第${cn}条`, `第${articleNumber}条`);
  }
  const numWithSuffix = suffix ? `${articleNumber}${suffix}` : `${articleNumber}`;
  const spacedSuffix = suffix ? `${articleNumber} ${suffix}` : `${articleNumber}`;
  candidates.push(
    `Art. ${spacedSuffix}`,
    `Art. ${numWithSuffix}`,
    `Art ${numWithSuffix}`,
    `Article ${numWithSuffix}`,
    `section-${numWithSuffix}`,
    `s. ${numWithSuffix}`,
  );
  return [...new Set(candidates)];
}

// ---------------------------------------------------------------------------
// Multilingual Citation Parser
// ---------------------------------------------------------------------------

export type LegalSystemTag =
  | "cn"
  | "uk"
  | "eu"
  | "de"
  | "jp"
  | "ch"
  | "int"
  | "scholarship"
  | "generic";

export interface ParsedCitation {
  raw: string;
  normalized: string | null;
  system: LegalSystemTag;
  jurisdictionInferred: string | null;
  instrumentQuery: string | null;
  identifiers: Record<string, string>;
  articleNumber: number | null;
  articleSuffix: string | null;
  paragraph: string | null;
  anchorRequested: boolean;
  anchorKey: string | null;
  anchorCandidates: string[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseCitation(
  rawCitation: string,
  jurisdictionHint?: string,
): ParsedCitation {
  const raw = rawCitation.trim();
  const norm = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  const identifiers: Record<string, string> = {};

  const base: ParsedCitation = {
    raw,
    normalized: norm || null,
    system: "generic",
    jurisdictionInferred: null,
    instrumentQuery: null,
    identifiers,
    articleNumber: null,
    articleSuffix: null,
    paragraph: null,
    anchorRequested: false,
    anchorKey: null,
    anchorCandidates: [],
  };

  if (!norm) {
    return base;
  }

  const setArticle = (num: number, suffix?: string | null, paragraph?: string | null) => {
    const cleanSuffix = suffix ? suffix.trim().toLowerCase() : null;
    base.articleNumber = num;
    base.articleSuffix = cleanSuffix;
    base.paragraph = paragraph ?? null;
    base.anchorRequested = true;
    base.anchorKey = `art:${num}${cleanSuffix ?? ""}`;
    base.anchorCandidates = buildAnchorCandidates(num, cleanSuffix);
  };

  // 1. DOI (Scholarship)
  const doiMatch = /(?:^|\b)(?:doi\s*:?\s*)?(?:https?:\/\/doi\.org\/)?(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/i.exec(
    norm,
  );
  if (doiMatch && doiMatch[1]) {
    const doi = doiMatch[1].replace(/[.,;]+$/, "");
    base.system = "scholarship";
    base.jurisdictionInferred = "global-scholarship";
    base.identifiers.doi = doi.toLowerCase();
    base.normalized = `DOI:${doi.toLowerCase()}`;
    return base;
  }

  // 2. EU CELEX or GDPR / Regulation (EU) 2016/679
  const celexMatch = /\b([1-9]\d{4}[A-Z]{1,2}\d{3,4})\b/i.exec(norm);
  if (celexMatch && celexMatch[1]) {
    const celex = celexMatch[1].toUpperCase();
    base.system = "eu";
    base.jurisdictionInferred = "eu-union";
    base.identifiers.celex = celex;
    const artMatch = /(?:Art\.?|Article)\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (artMatch && artMatch[1]) {
      setArticle(Number.parseInt(artMatch[1], 10), artMatch[2]);
      base.normalized = `CELEX:${celex} Art. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = `CELEX:${celex}`;
    }
    return base;
  }

  const gdprMatch = /\b(?:GDPR|General\s+Data\s+Protection\s+Regulation|Regulation\s*\(EU\)\s*2016\/679)\b/i.exec(
    norm,
  );
  if (gdprMatch) {
    base.system = "eu";
    base.jurisdictionInferred = "eu-union";
    base.identifiers.celex = "32016R0679";
    base.instrumentQuery = "Regulation (EU) 2016/679";
    const artMatch = /(?:Art\.?|Article)\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (artMatch && artMatch[1]) {
      setArticle(Number.parseInt(artMatch[1], 10), artMatch[2]);
      base.normalized = `Regulation (EU) 2016/679 (32016R0679) Art. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = "Regulation (EU) 2016/679 (32016R0679)";
    }
    return base;
  }

  // 3. UK legislation: ukpga/2018/12, Data Protection Act 2018, Human Rights Act 1998
  const ukpgaMatch = /\bukpga\/(\d{4}\/\d+)\b/i.exec(norm);
  if (ukpgaMatch && ukpgaMatch[1]) {
    base.system = "uk";
    base.jurisdictionInferred = "uk-national";
    base.identifiers.ukpga = ukpgaMatch[1];
    const secMatch = /(?:section|sec\.?|s\.?)\s*-?\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (secMatch && secMatch[1]) {
      setArticle(Number.parseInt(secMatch[1], 10), secMatch[2]);
      base.normalized = `ukpga/${ukpgaMatch[1]} s. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = `ukpga/${ukpgaMatch[1]}`;
    }
    return base;
  }

  const ukDpaMatch = /\b(?:UK\s+)?(?:Data\s+Protection\s+Act\s+2018|DPA\s+2018)\b/i.exec(norm);
  if (ukDpaMatch) {
    base.system = "uk";
    base.jurisdictionInferred = "uk-national";
    base.identifiers.ukpga = "2018/12";
    base.instrumentQuery = "Data Protection Act 2018";
    const secMatch = /(?:section|sec\.?|s\.?)\s*-?\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (secMatch && secMatch[1]) {
      setArticle(Number.parseInt(secMatch[1], 10), secMatch[2]);
      base.normalized = `Data Protection Act 2018 (ukpga/2018/12) s. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = "Data Protection Act 2018 (ukpga/2018/12)";
    }
    return base;
  }

  const ukHraMatch = /\b(?:UK\s+)?(?:Human\s+Rights\s+Act\s+1998|HRA\s+1998)\b/i.exec(norm);
  if (ukHraMatch) {
    base.system = "uk";
    base.jurisdictionInferred = "uk-national";
    base.identifiers.ukpga = "1998/42";
    base.instrumentQuery = "Human Rights Act 1998";
    const secMatch = /(?:section|sec\.?|s\.?)\s*-?\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (secMatch && secMatch[1]) {
      setArticle(Number.parseInt(secMatch[1], 10), secMatch[2]);
      base.normalized = `Human Rights Act 1998 (ukpga/1998/42) s. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = "Human Rights Act 1998 (ukpga/1998/42)";
    }
    return base;
  }

  // 4. Germany: Art. 1 GG, Art. 1 Abs. 1 GG, Grundgesetz Art. 1, BJNR000010949
  const deArtFirst =
    /\b(?:Art\.?|Artikel)\s*(\d+)(?:\s*([a-z]))?(?:\s*Abs\.?\s*(\d+))?(?:\s*S\.?\s*(\d+))?\s+(?:GG|Grundgesetz)\b/i.exec(
      norm,
    );
  const deLawFirst =
    /\b(?:Grundgesetz(?:\s+für\s+die\s+Bundesrepublik\s+Deutschland)?|GG)\s+(?:Art\.?|Artikel)\s*(\d+)(?:\s*([a-z]))?(?:\s*Abs\.?\s*(\d+))?/i.exec(
      norm,
    );
  if (deArtFirst || deLawFirst || /\b(?:Grundgesetz|BJNR000010949)\b/i.test(norm)) {
    base.system = "de";
    base.jurisdictionInferred = "de-federal";
    base.identifiers.jurabk = "GG";
    base.identifiers.doknr = "BJNR000010949";
    base.instrumentQuery = "Grundgesetz für die Bundesrepublik Deutschland";
    const m = deArtFirst ?? deLawFirst;
    if (m && m[1]) {
      setArticle(Number.parseInt(m[1], 10), m[2], m[3]);
      base.normalized = `GG Art. ${base.articleNumber}${base.articleSuffix ?? ""}${base.paragraph ? ` Abs. ${base.paragraph}` : ""}`;
    } else {
      base.normalized = "Grundgesetz (GG)";
    }
    return base;
  }

  // 5. Switzerland: SR 101, BV Art. 1, Art. 1 BV, Bundesverfassung
  const chSrMatch = /\bSR\s*(\d+(?:\.\d+)*)\b/i.exec(norm);
  const chBvMatch = /\b(?:BV|Bundesverfassung)\b/i.exec(norm);
  if (chSrMatch || chBvMatch) {
    base.system = "ch";
    base.jurisdictionInferred = "ch-federal";
    base.identifiers.sr = chSrMatch?.[1] ?? "101";
    if (base.identifiers.sr === "101") {
      base.instrumentQuery = "Bundesverfassung der Schweizerischen Eidgenossenschaft (SR 101)";
    }
    const artMatch = /\b(?:Art\.?|Artikel)\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (artMatch && artMatch[1]) {
      setArticle(Number.parseInt(artMatch[1], 10), artMatch[2]);
      base.normalized = `SR ${base.identifiers.sr} Art. ${base.articleNumber}${base.articleSuffix ? ` ${base.articleSuffix}` : ""}`;
    } else {
      base.normalized = `SR ${base.identifiers.sr}`;
    }
    return base;
  }

  // 6. Japan: e-Gov Law ID (129AC0000000089, 321CONSTITUTION), 日本国憲法 第9条 / 第九条, 民法
  const jpLawIdMatch = /\b(321CONSTITUTION|\d{3}[A-Z]{2}\d{10})\b/.exec(norm);
  if (jpLawIdMatch && jpLawIdMatch[1]) {
    base.system = "jp";
    base.jurisdictionInferred = "jp-national";
    base.identifiers.law_id = jpLawIdMatch[1];
    const artMatch = /第\s*([零〇一二三四五六七八九十百千万萬\d]+)\s*[条條]/.exec(norm);
    if (artMatch && artMatch[1]) {
      const n = chineseNumeralToInt(artMatch[1]);
      if (n !== null) setArticle(n);
    }
    base.normalized = base.articleNumber
      ? `JP:${jpLawIdMatch[1]} 第${intToChineseNumeral(base.articleNumber)}条 (Art. ${base.articleNumber})`
      : `JP:${jpLawIdMatch[1]}`;
    return base;
  }

  if (norm.includes("日本国憲法") || norm.includes("日本国宪法")) {
    base.system = "jp";
    base.jurisdictionInferred = "jp-national";
    base.identifiers.law_id = "321CONSTITUTION";
    base.instrumentQuery = "日本国憲法";
    const artMatch =
      /(?:第\s*([零〇一二三四五六七八九十百千万萬\d]+)\s*[条條]|(?:Art\.?|Article)\s*(\d+))/i.exec(
        norm,
      );
    const numStr = artMatch?.[1] ?? artMatch?.[2];
    if (numStr) {
      const n = chineseNumeralToInt(numStr);
      if (n !== null) {
        setArticle(n);
        base.normalized = `日本国憲法 第${intToChineseNumeral(n)}条 (Art. ${n})`;
        return base;
      }
    }
    base.normalized = "日本国憲法";
    return base;
  }

  // 7. International: VCLT 1969, Corfu Channel
  if (
    /\b(?:VCLT(?:\s*1969)?|Vienna\s+Convention\s+on\s+the\s+Law\s+of\s+Treaties(?:\s*\(?1969\)?)?|XXIII-1)\b/i.test(
      norm,
    )
  ) {
    base.system = "int";
    base.jurisdictionInferred = "int-un-treaties";
    base.identifiers.mtdsg_no = "XXIII-1";
    base.instrumentQuery = "Vienna Convention on the Law of Treaties (1969)";
    const artMatch = /\b(?:Art\.?|Article)\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (artMatch && artMatch[1]) {
      setArticle(Number.parseInt(artMatch[1], 10), artMatch[2]);
      base.normalized = `VCLT (1969) Art. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = "Vienna Convention on the Law of Treaties (1969) [XXIII-1]";
    }
    return base;
  }

  if (/\bCorfu\s+Channel\b/i.test(norm)) {
    base.system = "int";
    base.jurisdictionInferred = "int-icj";
    base.identifiers.icj_case_id = "1";
    base.instrumentQuery =
      "Corfu Channel (United Kingdom of Great Britain and Northern Ireland v. Albania)";
    base.normalized = "ICJ Case 1: Corfu Channel";
    return base;
  }

  // 8. Mainland China: Guiding Cases & SPC Document Numbers
  const guidingCaseMatch = /指导性案例\s*第?\s*(\d+)\s*号/.exec(norm);
  if (guidingCaseMatch && guidingCaseMatch[1]) {
    const gcNo = `指导性案例${guidingCaseMatch[1]}号`;
    base.system = "cn";
    base.jurisdictionInferred = "cn-mainland";
    base.identifiers.guiding_case_no = gcNo;
    base.instrumentQuery = gcNo;
    base.normalized = gcNo;
    return base;
  }

  const cnDocNumMatch =
    /(法释|法|国发|国办发|高检发)\s*[〔\[【(（]\s*(\d{4})\s*[〕\]】)）]\s*(\d+)\s*号/.exec(
      norm,
    );
  if (cnDocNumMatch && cnDocNumMatch[1] && cnDocNumMatch[2] && cnDocNumMatch[3]) {
    const docNo = `${cnDocNumMatch[1]}〔${cnDocNumMatch[2]}〕${cnDocNumMatch[3]}号`;
    base.system = "cn";
    base.jurisdictionInferred = "cn-mainland";
    base.identifiers.document_number = docNo;
    base.instrumentQuery = docNo;
    const trailingArt = /第\s*([零〇一二两兩三四五六七八九十百千万萬\d]+)\s*[条條]/.exec(norm);
    if (trailingArt && trailingArt[1]) {
      const n = chineseNumeralToInt(trailingArt[1]);
      if (n !== null) {
        setArticle(n);
        base.normalized = `${docNo} 第${intToChineseNumeral(n)}条`;
        return base;
      }
    }
    base.normalized = docNo;
    return base;
  }

  // 8b. US eCFR: e.g. "45 CFR § 164.520", "45 CFR 164.520"
  const cfrMatch =
    /\b(\d+)\s+CFR\s+(?:Part\s+(\d+)\s*)?(?:§+\s*|Sec\.?\s*)?(\d+\.\d+(?:\.\d+)*)?/i.exec(
      norm,
    );
  if (cfrMatch && cfrMatch[1]) {
    base.system = "generic";
    base.jurisdictionInferred = "us-federal";
    base.identifiers.cfr_title = cfrMatch[1];
    if (cfrMatch[2]) base.identifiers.cfr_part = cfrMatch[2];
    base.instrumentQuery = cfrMatch[3]
      ? `${cfrMatch[1]} CFR ${cfrMatch[3]}`
      : cfrMatch[2]
        ? `${cfrMatch[1]} CFR Part ${cfrMatch[2]}`
        : `${cfrMatch[1]} CFR`;
    if (cfrMatch[3]) {
      base.identifiers.cfr_section = cfrMatch[3];
      base.anchorRequested = true;
      base.anchorKey = `sec:${cfrMatch[3].toLowerCase()}`;
      base.anchorCandidates = [`§ ${cfrMatch[3]}`, `Section ${cfrMatch[3]}`, cfrMatch[3]];
      base.normalized = `${cfrMatch[1]} CFR § ${cfrMatch[3]}`;
    } else {
      base.normalized = base.instrumentQuery;
    }
    return base;
  }

  // 8c. UK Employment Rights Act 1996 (ERA 1996)
  const ukEraMatch = /\b(?:UK\s+)?(?:Employment\s+Rights\s+Act\s+1996|ERA\s+1996)\b/i.exec(norm);
  if (ukEraMatch) {
    base.system = "uk";
    base.jurisdictionInferred = "uk-national";
    base.identifiers.ukpga = "1996/18";
    base.instrumentQuery = "Employment Rights Act 1996";
    const secMatch = /(?:section|sec\.?|ss?\.?)\s*-?\s*(\d+)(?:\s*([a-z]))?/i.exec(norm);
    if (secMatch && secMatch[1]) {
      setArticle(Number.parseInt(secMatch[1], 10), secMatch[2]);
      base.normalized = `Employment Rights Act 1996 (ukpga/1996/18) s. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    } else {
      base.normalized = "Employment Rights Act 1996 (ukpga/1996/18)";
    }
    return base;
  }

  // 8d. German BGB / KSchG: "BGB § 558", "§ 558a BGB"
  const bgbSecFirst =
    /§+\s*(\d+)([a-z])?(?:\s*Abs\.?\s*(\d+))?\s+(BGB|KSchG)\b/i.exec(norm);
  const bgbLawFirst =
    /\b(BGB|KSchG)\s+§+\s*(\d+)([a-z])?(?:\s*Abs\.?\s*(\d+))?/i.exec(norm);
  if (bgbSecFirst || bgbLawFirst) {
    const lawCode = (bgbSecFirst?.[4] ?? bgbLawFirst?.[1] ?? "BGB").toUpperCase();
    const numStr = bgbSecFirst?.[1] ?? bgbLawFirst?.[2];
    const suf = bgbSecFirst?.[2] ?? bgbLawFirst?.[3];
    const abs = bgbSecFirst?.[3] ?? bgbLawFirst?.[4];
    base.system = "de";
    base.jurisdictionInferred = "de-federal";
    base.identifiers.jurabk = lawCode;
    base.instrumentQuery = lawCode;
    if (numStr) {
      setArticle(Number.parseInt(numStr, 10), suf, abs);
      base.normalized = `${lawCode} § ${base.articleNumber}${base.articleSuffix ?? ""}${base.paragraph ? ` Abs. ${base.paragraph}` : ""}`;
    } else {
      base.normalized = lawCode;
    }
    return base;
  }

  // 9. CJK statute + optional article & optional paragraph (CN / JP)
  const cjkBracketOrTitle =
    /^(?:《([^》]+)》|([^\s第《》]+?))\s*(?:(?:第\s*([零〇一二两兩三四五六七八九十百千万萬\d]+)\s*[条條](?:\s*第\s*([零〇一二三四五六七八九十\d]+)\s*[款项項])?)|(?:(?:Art\.?|Article)\s*(\d+)))?$/i.exec(
      norm,
    );
  if (cjkBracketOrTitle && /[\u4E00-\u9FFF]/.test(norm)) {
    const titleRaw = (cjkBracketOrTitle[1] ?? cjkBracketOrTitle[2] ?? "").trim();
    const artRaw = cjkBracketOrTitle[3] ?? cjkBracketOrTitle[5];
    const paraRaw = cjkBracketOrTitle[4];

    const isJpHint =
      jurisdictionHint?.toLowerCase().startsWith("jp") ||
      titleRaw === "借地借家法" ||
      (titleRaw === "民法" && !jurisdictionHint?.toLowerCase().startsWith("cn"));

    base.system = isJpHint ? "jp" : "cn";
    base.jurisdictionInferred = isJpHint ? "jp-national" : "cn-mainland";
    base.instrumentQuery = titleRaw || null;
    if (titleRaw === "借地借家法") {
      base.identifiers.law_id = "403AC0000000090";
    }

    if (artRaw) {
      const n = chineseNumeralToInt(artRaw);
      if (n !== null) {
        const paraNum = paraRaw ? chineseNumeralToInt(paraRaw) : null;
        setArticle(n, null, paraNum !== null ? String(paraNum) : null);
        base.normalized = `${titleRaw} 第${intToChineseNumeral(n)}条 (第${n}条 / Art. ${n})`;
        return base;
      }
    }
    base.normalized = titleRaw || norm;
    return base;
  }

  // 10. Generic fallback: extract trailing Article / Section if present
  const genericArt =
    /^(.+?)\s+(?:(?:Art\.?|Artikel|Article|section|sec\.?|s\.?)\s*-?\s*(\d+)(?:\s*([a-z]))?)$/i.exec(
      norm,
    );
  if (genericArt && genericArt[1] && genericArt[2]) {
    base.instrumentQuery = genericArt[1].trim();
    setArticle(Number.parseInt(genericArt[2], 10), genericArt[3]);
    base.normalized = `${base.instrumentQuery} Art. ${base.articleNumber}${base.articleSuffix ?? ""}`;
    return base;
  }

  base.instrumentQuery = norm;
  return base;
}

// ---------------------------------------------------------------------------
// Candidate Resolver against LegalDatabase
// ---------------------------------------------------------------------------

interface RawFragmentRow {
  fragment_id: string;
  rendition_id: string;
  version_id: string;
  work_id: string;
  anchor: string;
  sequence_index: number;
  original_text: string;
  official_url: string | null;
  snapshot_hash: string;
  language: string;
  rendition_kind: string;
}

function loadWorksInScope(db: LegalDatabase, scope: WorkspaceScope): LegalWork[] {
  const rows = db.db
    .prepare("SELECT * FROM legal_works WHERE workspace_scope = ? ORDER BY work_id ASC")
    .all(scope) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    work_id: String(row.work_id),
    jurisdiction_id: String(row.jurisdiction_id),
    issuing_body: String(row.issuing_body),
    document_kind: row.document_kind as LegalWork["document_kind"],
    authority_level: row.authority_level as LegalWork["authority_level"],
    authority_evidence: String(row.authority_evidence),
    publisher_identifiers: JSON.parse(String(row.publisher_identifiers_json)) as Record<
      string,
      string
    >,
    canonical_title: String(row.canonical_title),
    original_language: String(row.original_language),
    workspace_scope: row.workspace_scope as WorkspaceScope,
    source_id: String(row.source_id),
    official_url: row.official_url ? String(row.official_url) : null,
  }));
}

function loadFragmentsForVersion(db: LegalDatabase, versionId: string): RawFragmentRow[] {
  return db.db
    .prepare(
      `SELECT
         f.fragment_id,
         f.rendition_id,
         f.version_id,
         f.work_id,
         f.anchor,
         f.sequence_index,
         f.original_text,
         COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
         f.snapshot_hash,
         r.language,
         r.rendition_kind
       FROM fragments f
       JOIN language_renditions r ON r.rendition_id = f.rendition_id
       JOIN legal_works w ON w.work_id = f.work_id
       WHERE f.version_id = ?
       ORDER BY f.sequence_index ASC, f.fragment_id ASC`,
    )
    .all(versionId) as unknown as RawFragmentRow[];
}

function matchesJurisdictionHint(
  db: LegalDatabase,
  jurisdictionId: string,
  hint: string,
): boolean {
  const h = hint.trim().toLowerCase();
  if (!h) return true;
  if (jurisdictionId.toLowerCase() === h) return true;
  if (jurisdictionId.toLowerCase().startsWith(`${h}-`)) return true;

  const row = db.db
    .prepare("SELECT canonical_name, aliases_json, iso_code_optional FROM jurisdictions WHERE jurisdiction_id = ?")
    .get(jurisdictionId) as
    | { canonical_name: string; aliases_json: string; iso_code_optional: string | null }
    | undefined;
  if (!row) return false;

  if (row.canonical_name.toLowerCase().includes(h)) return true;
  if (row.iso_code_optional && row.iso_code_optional.toLowerCase() === h) return true;
  const aliases = JSON.parse(row.aliases_json) as string[];
  return aliases.some((a) => a.toLowerCase() === h || a.toLowerCase().includes(h));
}

function scoreWorkMatch(
  work: LegalWork,
  parsed: ParsedCitation,
): { score: number; reason: string } | null {
  const pubIds = work.publisher_identifiers;
  const pubValuesLower = Object.values(pubIds).map((v) => v.toLowerCase());

  // 1. Exact publisher identifier match
  for (const [key, value] of Object.entries(parsed.identifiers)) {
    const valLower = value.toLowerCase();
    const direct = pubIds[key]?.toLowerCase();
    if (
      direct === valLower ||
      (direct && (direct === `https://doi.org/${valLower}` || direct.endsWith(`/${valLower}`)))
    ) {
      return { score: 0.99, reason: `Matched publisher identifier ${key}=${value}` };
    }
    if (
      pubValuesLower.some(
        (v) => v === valLower || v === `https://doi.org/${valLower}` || v.endsWith(`/${valLower}`),
      )
    ) {
      return { score: 0.97, reason: `Matched publisher identifier value "${value}"` };
    }
  }

  // 2. Title matching
  const q = parsed.instrumentQuery?.trim();
  if (!q) return null;

  const normTitle = normalizeLegalText(work.canonical_title).replace(/[《》]/g, "").toLowerCase();
  const normQuery = normalizeLegalText(q).replace(/[《》]/g, "").toLowerCase();

  if (normTitle === normQuery) {
    return { score: 0.96, reason: `Exact canonical title match "${work.canonical_title}"` };
  }

  // Common Mainland China statutory short titles (e.g. "民法典" -> "中华人民共和国民法典")
  if (
    normQuery.length >= 2 &&
    (normTitle === `中华人民共和国${normQuery}` || normTitle.startsWith(`${normQuery}：`))
  ) {
    return {
      score: 0.93,
      reason: `Canonical short-title match "${q}" -> "${work.canonical_title}"`,
    };
  }

  // Avoid conflating bare "民法" (JP Civil Code exact match) with "中华人民共和国民法典"
  if (normQuery === "民法" && normTitle === "中华人民共和国民法典") {
    return null;
  }

  if (normQuery.length >= 3 && normTitle.includes(normQuery)) {
    return {
      score: 0.82,
      reason: `Substring title match "${q}" in "${work.canonical_title}"`,
    };
  }

  return null;
}

export function selectVersionsForDate(
  versions: LegalVersion[],
  asOf: string,
): { matched: LegalVersion[]; currentOnlyWarning: string | null } {
  if (versions.length === 0) {
    return { matched: [], currentOnlyWarning: null };
  }

  const allCurrentOnly = versions.every((v) => v.history_mode === "current_only");
  if (allCurrentOnly) {
    return {
      matched: versions,
      currentOnlyWarning: `Source provides current_only consolidated text; historical applicability as of ${asOf} cannot be verified.`,
    };
  }

  const covering: LegalVersion[] = [];
  for (const v of versions) {
    if (v.history_mode === "metadata_only" || v.history_mode === "unknown") {
      const refDate = v.published_date ?? v.decision_date ?? v.enacted_date;
      if (!refDate || asOf >= refDate.slice(0, 10)) {
        covering.push(v);
      }
      continue;
    }

    const start = v.effective_from ?? v.enacted_date ?? v.published_date ?? v.decision_date;
    if (start && asOf < start.slice(0, 10)) {
      continue;
    }
    if (v.effective_to && asOf > v.effective_to.slice(0, 10)) {
      continue;
    }
    covering.push(v);
  }

  // If multiple open-ended versions exist (e.g. an in_force version with effective_to=null AND a
  // future not_yet_in_force version whose effective_from <= asOf), prefer the latest effective_from <= asOf.
  if (covering.length > 1) {
    const sorted = [...covering].sort((a, b) => {
      const da = a.effective_from ?? a.enacted_date ?? a.published_date ?? "";
      const db = b.effective_from ?? b.enacted_date ?? b.published_date ?? "";
      return db.localeCompare(da);
    });
    const latestStart = sorted[0]!.effective_from ?? sorted[0]!.enacted_date ?? "";
    const topMatches = sorted.filter(
      (v) => (v.effective_from ?? v.enacted_date ?? "") === latestStart,
    );
    return { matched: topMatches, currentOnlyWarning: null };
  }

  return { matched: covering, currentOnlyWarning: null };
}

function selectPrimaryFragment(
  fragments: RawFragmentRow[],
  originalLanguage: string,
): RawFragmentRow | null {
  if (fragments.length === 0) return null;
  const authOriginal = fragments.find(
    (f) => f.rendition_kind === "original_authoritative" && f.language === originalLanguage,
  );
  if (authOriginal) return authOriginal;
  const anyAuth = fragments.find((f) => f.rendition_kind === "original_authoritative");
  return anyAuth ?? fragments[0]!;
}

export function resolveCitation(
  db: LegalDatabase,
  rawInput: LegalResolveCitationInput,
): LegalResolveCitationOutput {
  const input = LegalResolveCitationInputSchema.parse(rawInput);
  const warnings: string[] = [];
  const parsed = parseCitation(input.citation_text, input.jurisdiction_hint);

  let validAsOf: string | null = null;
  if (input.as_of !== undefined) {
    if (ISO_DATE_RE.test(input.as_of)) {
      validAsOf = input.as_of;
    } else {
      warnings.push(
        `Invalid as_of date "${input.as_of}" (expected YYYY-MM-DD); temporal disambiguation was not applied.`,
      );
    }
  }

  const allWorks = loadWorksInScope(db, input.workspace_scope);

  // Fast indexed alias lookup in `legal_aliases`
  const aliasMatchedWorkIds = new Set<string>();
  const aliasProbeKeys = new Set<string>();
  if (parsed.instrumentQuery) {
    aliasProbeKeys.add(normalizeLegalText(parsed.instrumentQuery).replace(/[《》]/g, "").toLowerCase());
  }
  for (const val of Object.values(parsed.identifiers)) {
    aliasProbeKeys.add(normalizeLegalText(val).toLowerCase());
  }
  for (const probe of aliasProbeKeys) {
    if (probe.length < 2) continue;
    const aliasRows = db.lookupLegalAliases(probe, undefined, input.workspace_scope);
    for (const a of aliasRows) {
      if (
        !input.jurisdiction_hint ||
        matchesJurisdictionHint(db, a.jurisdiction_id, input.jurisdiction_hint)
      ) {
        aliasMatchedWorkIds.add(a.work_id);
      }
    }
  }

  // Score matching works
  const scoredWorks: Array<{ work: LegalWork; score: number; reason: string }> = [];
  for (const work of allWorks) {
    if (
      input.jurisdiction_hint &&
      !matchesJurisdictionHint(db, work.jurisdiction_id, input.jurisdiction_hint)
    ) {
      continue;
    }
    const match =
      scoreWorkMatch(work, parsed) ??
      (aliasMatchedWorkIds.has(work.work_id)
        ? {
            score: 0.95,
            reason: `Matched indexed legal_aliases entry for "${work.canonical_title}"`,
          }
        : null);
    if (match) {
      // Slightly boost when inferred jurisdiction agrees
      const jBoost =
        parsed.jurisdictionInferred && work.jurisdiction_id === parsed.jurisdictionInferred
          ? 0.01
          : 0;
      scoredWorks.push({
        work,
        score: Math.min(1, Number((match.score + jBoost).toFixed(4))),
        reason: match.reason,
      });
    }
  }

  if (scoredWorks.length === 0) {
    warnings.push(
      `No legal work matched citation "${input.citation_text}" in workspace "${input.workspace_scope}".`,
    );
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "unresolved",
      candidates: [],
      warnings,
    });
  }

  // Keep top-tier matched works (exact identifier / exact title outranks weaker substring matches)
  scoredWorks.sort((a, b) => b.score - a.score || a.work.work_id.localeCompare(b.work.work_id));
  const topScore = scoredWorks[0]!.score;
  const selectedWorks =
    topScore >= 0.92
      ? scoredWorks.filter((sw) => sw.score >= topScore - 0.05)
      : scoredWorks;

  const candidates: CitationCandidate[] = [];

  for (const { work, score, reason } of selectedWorks) {
    const allVersions = db.getVersionsByWork(work.work_id, input.workspace_scope);
    if (allVersions.length === 0) {
      if (!parsed.anchorRequested) {
        candidates.push({
          work_id: work.work_id,
          version_id: null,
          fragment_id: null,
          canonical_title: work.canonical_title,
          jurisdiction_id: work.jurisdiction_id,
          anchor: null,
          official_url: work.official_url,
          match_reason: reason,
          confidence_score: score,
        });
      }
      continue;
    }

    let candidateVersions = allVersions;
    if (validAsOf) {
      const dateSel = selectVersionsForDate(allVersions, validAsOf);
      if (dateSel.currentOnlyWarning) {
        warnings.push(`${work.canonical_title} (${work.source_id}): ${dateSel.currentOnlyWarning}`);
      }
      candidateVersions = dateSel.matched;
      if (candidateVersions.length === 0) {
        warnings.push(
          `Work "${work.canonical_title}" has no recorded version covering as_of=${validAsOf}.`,
        );
        continue;
      }
    }

    for (const version of candidateVersions) {
      const fragments = loadFragmentsForVersion(db, version.version_id);

      if (parsed.anchorRequested && parsed.anchorKey) {
        const matchingFrags = fragments.filter(
          (f) => canonicalizeAnchorKey(f.anchor) === parsed.anchorKey,
        );
        if (matchingFrags.length === 0) {
          continue;
        }
        const chosen = selectPrimaryFragment(matchingFrags, work.original_language)!;
        candidates.push({
          work_id: work.work_id,
          version_id: version.version_id,
          fragment_id: chosen.fragment_id,
          canonical_title: work.canonical_title,
          jurisdiction_id: work.jurisdiction_id,
          anchor: chosen.anchor,
          official_url: chosen.official_url ?? work.official_url,
          match_reason: `${reason}; version "${version.version_label ?? version.version_id}"; anchor "${chosen.anchor}"`,
          confidence_score: score,
        });
      } else {
        // Work-level citation (no specific article requested)
        const primary = selectPrimaryFragment(fragments, work.original_language);
        candidates.push({
          work_id: work.work_id,
          version_id: version.version_id,
          fragment_id: primary?.fragment_id ?? null,
          canonical_title: work.canonical_title,
          jurisdiction_id: work.jurisdiction_id,
          anchor: primary?.anchor ?? null,
          official_url: primary?.official_url ?? work.official_url,
          match_reason: `${reason}; version "${version.version_label ?? version.version_id}"`,
          confidence_score: score,
        });
      }
    }
  }

  // Sort candidates deterministically: highest score, then work_id, then version_id
  candidates.sort((a, b) => {
    if (b.confidence_score !== a.confidence_score) {
      return b.confidence_score - a.confidence_score;
    }
    const wCmp = a.work_id.localeCompare(b.work_id);
    if (wCmp !== 0) return wCmp;
    return (a.version_id ?? "").localeCompare(b.version_id ?? "");
  });

  if (candidates.length === 0) {
    if (parsed.anchorRequested) {
      const workTitles = selectedWorks.map((w) => `"${w.work.canonical_title}"`).join(", ");
      warnings.push(
        `Matched work ${workTitles}, but requested provision "${parsed.normalized ?? input.citation_text}" was not found among recorded fragments.`,
      );
    }
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "unresolved",
      candidates: [],
      warnings,
    });
  }

  if (candidates.length === 1) {
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "unique",
      candidates,
      warnings,
    });
  }

  warnings.push(
    `Citation "${input.citation_text}" matched ${candidates.length} distinct candidate targets (e.g. multiple historical versions or works). Supply as_of and/or jurisdiction_hint to disambiguate; no unique identity was guessed.`,
  );

  return LegalResolveCitationOutputSchema.parse({
    citation_text: input.citation_text,
    normalized_citation: parsed.normalized,
    resolution_status: "ambiguous",
    candidates,
    warnings,
  });
}

// ---------------------------------------------------------------------------
// 4-Tier Automatic Session Evidence Bridge & Online Hydration Helpers
// ---------------------------------------------------------------------------

export interface OnlineTextHydrator {
  hydrateFragmentText?: OnlineCorpusClient["hydrateFragmentText"];
  /** Optional compatibility alias when callers/mocks supply resolveFragmentText */
  resolveFragmentText?: (
    fragmentId: string,
    options?: { workspaceScope?: WorkspaceScope; signal?: AbortSignal },
  ) => Promise<HydratedFragmentText | string | null>;
}

export interface EvidenceBridgeContext {
  evidenceOverlay?: SessionEvidenceOverlay;
  sessionScope?: {
    principalKey: string;
    sessionKey: string;
    workspaceScope?: WorkspaceScope;
  };
  onlineCorpusClient?: OnlineCorpusClient | OnlineTextHydrator;
  adapters?: readonly SourceAdapter[];
  enableLiveAdapters?: boolean;
  perAdapterTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface OverlayLookupQuery {
  evidenceRef?: string;
  fragmentId?: string;
  workId?: string;
  versionId?: string;
  citationText?: string;
  anchor?: string;
  jurisdictionHint?: string;
}

export interface OverlayLookupResult {
  records: RetainedEvidenceRecord[];
  /** True ONLY when caller supplied an explicit evidence_ref that failed validation in caller's scope. */
  handleInvalid: boolean;
  tier: "tier1_handle" | "tier2_session" | null;
}

export type HydrationOutcome =
  | {
      ok: true;
      text: string;
      source: "local_sqlite" | "lru_cache" | "remote_object";
    }
  | {
      ok: false;
      reason: string;
      integrityError?: boolean;
      offlineError?: boolean;
    };

export function resolveScopeKey(
  ctx: EvidenceBridgeContext | undefined,
  workspaceScope: WorkspaceScope,
): EvidenceScopeKey | null {
  if (!ctx?.evidenceOverlay || !ctx.sessionScope) return null;
  const principalKey = ctx.sessionScope.principalKey.trim();
  const sessionKey = ctx.sessionScope.sessionKey.trim();
  if (!principalKey || !sessionKey) return null;
  return {
    principalKey,
    sessionKey,
    workspaceScope,
  };
}

/**
 * Builds validated RetainedEvidenceRecord[] from external AdapterSearchItem[]
 * BEFORE projection to LegalSearchHit so full entity/snapshot provenance is preserved.
 */
export function buildRetainedRecordsFromAdapterItems(
  items: readonly AdapterSearchItem[],
  sourceAuthority?: SourceAuthority,
): RetainedEvidenceRecord[] {
  const retained: RetainedEvidenceRecord[] = [];
  for (const item of items) {
    // Validate basic entity lineage and snapshot digest binding
    if (
      item.version.work_id !== item.work.work_id ||
      item.rendition.version_id !== item.version.version_id ||
      item.fragment.work_id !== item.work.work_id ||
      item.fragment.version_id !== item.version.version_id ||
      item.fragment.rendition_id !== item.rendition.rendition_id
    ) {
      continue;
    }
    if (
      item.snapshot.sha256.toLowerCase() !== item.fragment.snapshot_hash.toLowerCase()
    ) {
      continue;
    }
    const pubIdEntries = Object.entries(item.work.publisher_identifiers);
    const nativePublisherLocator =
      pubIdEntries.length > 0
        ? `${pubIdEntries[0]![0]}=${pubIdEntries[0]![1]}`
        : item.work.official_url ?? null;

    retained.push({
      work: item.work,
      version: item.version,
      rendition: item.rendition,
      fragment: item.fragment,
      snapshot: item.snapshot,
      nativePublisherLocator,
      ...(sourceAuthority ? { sourceAuthority } : {}),
      retrievedAt: item.snapshot.retrieved_at,
    });
  }
  return retained;
}

/**
 * Builds validated RetainedEvidenceRecord[] from an AdapterFetchResult.
 */
export function buildRetainedRecordsFromFetchResult(
  fetchResult: AdapterFetchResult,
  publisherLocator?: string | null,
  sourceAuthority?: SourceAuthority,
): RetainedEvidenceRecord[] {
  if (!fetchResult.found || !fetchResult.work || !fetchResult.version) {
    return [];
  }
  const renditionById = new Map(
    fetchResult.renditions.map((r) => [r.rendition_id, r]),
  );
  const snapshotByHash = new Map(
    fetchResult.snapshots.map((s) => [s.sha256.toLowerCase(), s]),
  );

  const retained: RetainedEvidenceRecord[] = [];
  for (const frag of fetchResult.fragments) {
    const ren = renditionById.get(frag.rendition_id);
    const snap = snapshotByHash.get(frag.snapshot_hash.toLowerCase());
    if (!ren || !snap) continue;
    if (
      frag.work_id !== fetchResult.work.work_id ||
      frag.version_id !== fetchResult.version.version_id
    ) {
      continue;
    }
    retained.push({
      work: fetchResult.work,
      version: fetchResult.version,
      rendition: ren,
      fragment: frag,
      snapshot: snap,
      nativePublisherLocator: publisherLocator ?? fetchResult.work.official_url ?? null,
      ...(sourceAuthority ? { sourceAuthority } : {}),
      retrievedAt: snap.retrieved_at,
    });
  }
  return retained;
}

/**
 * Tier 1 (explicit `evidence_ref`) & Tier 2 (implicit zero-`evidence_ref` same-scope)
 * lookup against `SessionEvidenceOverlay`.
 */
export function lookupOverlayEvidence(
  ctx: EvidenceBridgeContext | undefined,
  workspaceScope: WorkspaceScope,
  query: OverlayLookupQuery,
): OverlayLookupResult {
  const scopeKey = resolveScopeKey(ctx, workspaceScope);
  const overlay = ctx?.evidenceOverlay;

  // Tier 1: Explicit evidence_ref handle
  if (query.evidenceRef) {
    if (!overlay || !scopeKey) {
      return { records: [], handleInvalid: true, tier: null };
    }
    const bundle = overlay.lookupByHandle(scopeKey, query.evidenceRef);
    if (!bundle) {
      return { records: [], handleInvalid: true, tier: null };
    }
    let records = bundle.records;
    if (query.fragmentId) {
      records = records.filter((r) => r.fragment.fragment_id === query.fragmentId);
    }
    if (query.versionId) {
      records = records.filter((r) => r.version.version_id === query.versionId);
    }
    if (query.workId) {
      records = records.filter((r) => r.work.work_id === query.workId);
    }
    if (query.anchor) {
      const targetAnchorKey = canonicalizeAnchorKey(query.anchor);
      records = records.filter(
        (r) => canonicalizeAnchorKey(r.fragment.anchor) === targetAnchorKey,
      );
    }
    return { records, handleInvalid: false, tier: "tier1_handle" };
  }

  // Tier 2: Implicit same-scope session fallback when evidence_ref is omitted
  if (!overlay || !scopeKey) {
    return { records: [], handleInvalid: false, tier: null };
  }

  if (query.fragmentId) {
    const rec = overlay.lookupByFragmentId(scopeKey, query.fragmentId);
    return {
      records: rec ? [rec] : [],
      handleInvalid: false,
      tier: rec ? "tier2_session" : null,
    };
  }

  if (query.versionId) {
    let records = overlay.lookupByVersionId(scopeKey, query.versionId);
    if (query.workId) {
      records = records.filter((r) => r.work.work_id === query.workId);
    }
    if (query.anchor) {
      const targetKey = canonicalizeAnchorKey(query.anchor);
      records = records.filter(
        (r) => canonicalizeAnchorKey(r.fragment.anchor) === targetKey,
      );
    }
    return {
      records,
      handleInvalid: false,
      tier: records.length > 0 ? "tier2_session" : null,
    };
  }

  if (query.workId) {
    let records = overlay.lookupByWorkId(scopeKey, query.workId);
    if (query.anchor) {
      const targetKey = canonicalizeAnchorKey(query.anchor);
      records = records.filter(
        (r) => canonicalizeAnchorKey(r.fragment.anchor) === targetKey,
      );
    }
    return {
      records,
      handleInvalid: false,
      tier: records.length > 0 ? "tier2_session" : null,
    };
  }

  if (query.citationText) {
    const parsed = parseCitation(query.citationText, query.jurisdictionHint);
    const probeKeys = new Set<string>();
    if (parsed.instrumentQuery) probeKeys.add(parsed.instrumentQuery);
    for (const val of Object.values(parsed.identifiers)) {
      probeKeys.add(val);
    }
    probeKeys.add(query.citationText.trim());

    const seen = new Set<string>();
    const collected: RetainedEvidenceRecord[] = [];
    for (const key of probeKeys) {
      const found = overlay.lookupByCitation(scopeKey, key);
      for (const rec of found) {
        if (!seen.has(rec.fragment.fragment_id)) {
          seen.add(rec.fragment.fragment_id);
          collected.push(rec);
        }
      }
    }
    return {
      records: collected,
      handleInvalid: false,
      tier: collected.length > 0 ? "tier2_session" : null,
    };
  }

  return { records: [], handleInvalid: false, tier: null };
}

/**
 * Tier 3: Persistent SQLite + OnlineCorpusClient on-demand SHA-256 verified hydration.
 * Never returns empty string or tampered bytes as verified text when text_stored_locally = 0.
 */
export async function hydrateLocalFragmentText(
  db: LegalDatabase,
  fragmentId: string,
  workspaceScope: WorkspaceScope,
  ctx?: EvidenceBridgeContext,
): Promise<HydrationOutcome> {
  const meta = db.getFragmentWithStorageMeta(fragmentId, workspaceScope);
  if (!meta) {
    return { ok: false, reason: `Fragment "${fragmentId}" not found in workspace "${workspaceScope}".` };
  }

  const hydrator = ctx?.onlineCorpusClient;

  // When local text is stored and no remote_content_sha256 integrity recheck is configured, return immediately
  if (meta.text_stored_locally && (!hydrator || !meta.remote_content_sha256)) {
    return {
      ok: true,
      text: meta.fragment.original_text,
      source: "local_sqlite",
    };
  }

  // If onlineCorpusClient is available, delegate to hydrateFragmentText (or resolveFragmentText)
  // which verifies SHA-256, checks LRU cache, and fetches immutable content-addressed objects on demand.
  if (hydrator) {
    try {
      let hydrated: HydratedFragmentText | string | null = null;
      if (typeof hydrator.hydrateFragmentText === "function") {
        hydrated = await hydrator.hydrateFragmentText(fragmentId, {
          workspaceScope,
          signal: ctx?.signal,
        });
      } else if (
        "resolveFragmentText" in hydrator &&
        typeof hydrator.resolveFragmentText === "function"
      ) {
        hydrated = await hydrator.resolveFragmentText(fragmentId, {
          workspaceScope,
          signal: ctx?.signal,
        });
      }

      if (hydrated === null || hydrated === undefined) {
        return {
          ok: false,
          reason: `OnlineCorpusClient could not hydrate verbatim text for fragment "${fragmentId}".`,
        };
      }

      if (typeof hydrated === "string") {
        return {
          ok: true,
          text: hydrated,
          source: "remote_object",
        };
      }

      return {
        ok: true,
        text: hydrated.original_text,
        source: hydrated.source,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof CorpusIntegrityError || (err instanceof Error && err.name === "CorpusIntegrityError")) {
        return {
          ok: false,
          integrityError: true,
          reason: msg,
        };
      }
      if (err instanceof CorpusOfflineError || (err instanceof Error && err.name === "CorpusOfflineError")) {
        return {
          ok: false,
          offlineError: true,
          reason: msg,
        };
      }
      return {
        ok: false,
        reason: msg,
      };
    }
  }

  // text_stored_locally === false and no OnlineCorpusClient configured
  return {
    ok: false,
    reason: `Fragment "${fragmentId}" is stored in online lightweight mode (text_stored_locally=0), and no OnlineCorpusClient is configured to hydrate verbatim text.`,
  };
}

/**
 * Tier 4: Bounded cold-start targeted live lookup (strictly public workspace + enableLiveAdapters).
 * Retains verified ReceiptSets into SessionEvidenceOverlay BEFORE returning.
 */
export async function runColdStartLiveLookup(
  query: {
    citationText?: string;
    workId?: string;
    publisherIdentifier?: string;
    anchor?: string;
    jurisdictionHint?: string;
    asOf?: string;
    language?: string;
  },
  workspaceScope: WorkspaceScope,
  ctx?: EvidenceBridgeContext,
): Promise<{
  records: RetainedEvidenceRecord[];
  evidenceRef: string | null;
  warnings: string[];
}> {
  const warnings: string[] = [];
  if (
    workspaceScope !== "public" ||
    !ctx?.enableLiveAdapters ||
    !ctx.adapters ||
    ctx.adapters.length === 0
  ) {
    return { records: [], evidenceRef: null, warnings };
  }

  const parsed = query.citationText
    ? parseCitation(query.citationText, query.jurisdictionHint)
    : null;
  const targetJurisdiction = query.jurisdictionHint ?? parsed?.jurisdictionInferred ?? null;

  // Select permitted adapters matching jurisdiction (bounded to <= 3 adapters)
  const permitted = ctx.adapters
    .filter((adapter) => {
      const gate = adapter.complianceGate();
      const cap = adapter.capabilities();
      if (
        !gate.live_requests_allowed ||
        cap.lifecycle_status === "access_blocked" ||
        gate.gate === "restricted_by_robots_txt" ||
        gate.gate === "blocked_by_authentication" ||
        gate.gate === "blocked_by_authentication_and_database_copyright"
      ) {
        return false;
      }
      if (targetJurisdiction) {
        const jLower = targetJurisdiction.toLowerCase();
        const capJ = cap.jurisdiction_id.toLowerCase();
        if (
          capJ !== jLower &&
          !capJ.startsWith(`${jLower}-`) &&
          cap.jurisdiction_scope !== "global"
        ) {
          return false;
        }
      }
      return true;
    })
    .slice(0, 3);

  if (permitted.length === 0) {
    return { records: [], evidenceRef: null, warnings };
  }

  const timeoutMs = Math.min(ctx.perAdapterTimeoutMs ?? 4000, 4000);
  const allRetained: RetainedEvidenceRecord[] = [];
  const seenFragIds = new Set<string>();

  for (const adapter of permitted) {
    if (ctx.signal?.aborted) break;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Cold-start live lookup timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    const onParentAbort = () => controller.abort(ctx.signal?.reason);
    ctx.signal?.addEventListener("abort", onParentAbort, { once: true });

    try {
      const pubId =
        query.publisherIdentifier ??
        (parsed ? Object.values(parsed.identifiers)[0] : undefined);

      // Prefer exact fetch when workId or publisherIdentifier is available
      if (query.workId || pubId) {
        try {
          const fetchRes = await adapter.fetch(
            {
              work_id: query.workId,
              publisher_identifier: pubId,
              anchor: query.anchor ?? parsed?.anchorCandidates[0],
              language: query.language,
              as_of: query.asOf,
              workspace_scope: "public",
            },
            controller.signal,
          );
          if (fetchRes.found) {
            const recs = buildRetainedRecordsFromFetchResult(fetchRes, pubId ?? null);
            for (const rec of recs) {
              if (!seenFragIds.has(rec.fragment.fragment_id)) {
                seenFragIds.add(rec.fragment.fragment_id);
                allRetained.push(rec);
              }
            }
          }
        } catch {
          // Fall through to targeted search below
        }
      }

      // Targeted public search if citationText provided and fetch didn't already satisfy
      if (allRetained.length === 0 && query.citationText) {
        const searchTerm =
          parsed?.instrumentQuery ??
          (parsed ? Object.values(parsed.identifiers)[0] : undefined) ??
          query.citationText;
        const searchRes = await adapter.search(
          {
            query: searchTerm,
            jurisdictions: targetJurisdiction ? [targetJurisdiction] : undefined,
            as_of: query.asOf,
            languages: query.language ? [query.language] : undefined,
            limit: 10,
            workspace_scope: "public",
          },
          controller.signal,
        );
        const recs = buildRetainedRecordsFromAdapterItems(searchRes.items);
        for (const rec of recs) {
          if (!seenFragIds.has(rec.fragment.fragment_id)) {
            seenFragIds.add(rec.fragment.fragment_id);
            allRetained.push(rec);
          }
        }
      }
    } catch (err) {
      warnings.push(
        `Cold-start lookup via ${adapter.sourceId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  let evidenceRef: string | null = null;
  const scopeKey = resolveScopeKey(ctx, workspaceScope);
  if (allRetained.length > 0 && ctx.evidenceOverlay && scopeKey) {
    evidenceRef = ctx.evidenceOverlay.retain(scopeKey, allRetained, {
      queryContext: query.citationText ?? query.workId ?? "cold-start-lookup",
    });
  }

  return { records: allRetained, evidenceRef, warnings };
}

function resolveCandidatesFromOverlayRecords(
  db: LegalDatabase,
  records: readonly RetainedEvidenceRecord[],
  parsed: ParsedCitation,
  jurisdictionHint: string | undefined,
  validAsOf: string | null,
  warnings: string[],
): CitationCandidate[] {
  if (records.length === 0) return [];

  // Group records by work_id
  const byWork = new Map<
    string,
    {
      work: LegalWork;
      versionsById: Map<string, LegalVersion>;
      recordsByVersion: Map<string, RetainedEvidenceRecord[]>;
    }
  >();

  for (const rec of records) {
    let group = byWork.get(rec.work.work_id);
    if (!group) {
      group = {
        work: rec.work,
        versionsById: new Map(),
        recordsByVersion: new Map(),
      };
      byWork.set(rec.work.work_id, group);
    }
    group.versionsById.set(rec.version.version_id, rec.version);
    const vList = group.recordsByVersion.get(rec.version.version_id) ?? [];
    vList.push(rec);
    group.recordsByVersion.set(rec.version.version_id, vList);
  }

  const scoredWorks: Array<{
    work: LegalWork;
    score: number;
    reason: string;
    versionsById: Map<string, LegalVersion>;
    recordsByVersion: Map<string, RetainedEvidenceRecord[]>;
  }> = [];

  for (const group of byWork.values()) {
    if (
      jurisdictionHint &&
      !matchesJurisdictionHint(db, group.work.jurisdiction_id, jurisdictionHint)
    ) {
      continue;
    }
    const match = scoreWorkMatch(group.work, parsed);
    if (!match) continue;
    const jBoost =
      parsed.jurisdictionInferred &&
      group.work.jurisdiction_id === parsed.jurisdictionInferred
        ? 0.01
        : 0;
    scoredWorks.push({
      ...group,
      score: Math.min(1, Number((match.score + jBoost).toFixed(4))),
      reason: `${match.reason} (session evidence)`,
    });
  }

  if (scoredWorks.length === 0) return [];
  scoredWorks.sort((a, b) => b.score - a.score || a.work.work_id.localeCompare(b.work.work_id));
  const topScore = scoredWorks[0]!.score;
  const selected =
    topScore >= 0.92
      ? scoredWorks.filter((sw) => sw.score >= topScore - 0.05)
      : scoredWorks;

  const candidates: CitationCandidate[] = [];
  for (const sw of selected) {
    const allVersions = [...sw.versionsById.values()];
    let candidateVersions = allVersions;
    if (validAsOf) {
      const dateSel = selectVersionsForDate(allVersions, validAsOf);
      if (dateSel.currentOnlyWarning) {
        warnings.push(`${sw.work.canonical_title} (${sw.work.source_id}): ${dateSel.currentOnlyWarning}`);
      }
      candidateVersions = dateSel.matched;
      if (candidateVersions.length === 0) {
        warnings.push(
          `Session-retained work "${sw.work.canonical_title}" has no recorded version covering as_of=${validAsOf}.`,
        );
        continue;
      }
    }

    for (const version of candidateVersions) {
      const vRecs = sw.recordsByVersion.get(version.version_id) ?? [];
      const rawRows: RawFragmentRow[] = vRecs.map((r) => ({
        fragment_id: r.fragment.fragment_id,
        rendition_id: r.rendition.rendition_id,
        version_id: r.version.version_id,
        work_id: r.work.work_id,
        anchor: r.fragment.anchor,
        sequence_index: r.fragment.sequence_index,
        original_text: r.fragment.original_text,
        official_url:
          r.fragment.official_url ?? r.rendition.official_url ?? r.work.official_url,
        snapshot_hash: r.fragment.snapshot_hash,
        language: r.rendition.language,
        rendition_kind: r.rendition.rendition_kind,
      }));

      if (parsed.anchorRequested && parsed.anchorKey) {
        const matching = rawRows.filter(
          (f) => canonicalizeAnchorKey(f.anchor) === parsed.anchorKey,
        );
        if (matching.length === 0) continue;
        const chosen = selectPrimaryFragment(matching, sw.work.original_language)!;
        candidates.push({
          work_id: sw.work.work_id,
          version_id: version.version_id,
          fragment_id: chosen.fragment_id,
          canonical_title: sw.work.canonical_title,
          jurisdiction_id: sw.work.jurisdiction_id,
          anchor: chosen.anchor,
          official_url: chosen.official_url ?? sw.work.official_url,
          match_reason: `${sw.reason}; version "${version.version_label ?? version.version_id}"; anchor "${chosen.anchor}"`,
          confidence_score: sw.score,
        });
      } else {
        const primary = selectPrimaryFragment(rawRows, sw.work.original_language);
        candidates.push({
          work_id: sw.work.work_id,
          version_id: version.version_id,
          fragment_id: primary?.fragment_id ?? null,
          canonical_title: sw.work.canonical_title,
          jurisdiction_id: sw.work.jurisdiction_id,
          anchor: primary?.anchor ?? null,
          official_url: primary?.official_url ?? sw.work.official_url,
          match_reason: `${sw.reason}; version "${version.version_label ?? version.version_id}"`,
          confidence_score: sw.score,
        });
      }
    }
  }

  return candidates;
}

/**
 * 4-Tier Evidence-Aware Citation Resolver:
 * - Tier 1: Explicit `evidence_ref` in caller's SessionEvidenceOverlay scope.
 * - Tier 2: Implicit zero-`evidence_ref` fallback in caller's SessionEvidenceOverlay scope.
 * - Tier 3: Persistent SQLite database (`resolveCitation`).
 * - Tier 4: Bounded cold-start live lookup (public workspace + enableLiveAdapters).
 */
export async function resolveCitationAsync(
  db: LegalDatabase,
  rawInput: LegalResolveCitationInput,
  ctx?: EvidenceBridgeContext,
): Promise<LegalResolveCitationOutput> {
  const input = LegalResolveCitationInputSchema.parse(rawInput);
  const warnings: string[] = [];
  const parsed = parseCitation(input.citation_text, input.jurisdiction_hint);

  let validAsOf: string | null = null;
  if (input.as_of !== undefined) {
    if (ISO_DATE_RE.test(input.as_of)) {
      validAsOf = input.as_of;
    } else {
      warnings.push(
        `Invalid as_of date "${input.as_of}" (expected YYYY-MM-DD); temporal disambiguation was not applied.`,
      );
    }
  }

  // Tier 1: Explicit evidence_ref pinned by caller (fail closed if unauthorized/expired)
  if (input.evidence_ref) {
    const overlayLookup = lookupOverlayEvidence(ctx, input.workspace_scope, {
      evidenceRef: input.evidence_ref,
      citationText: input.citation_text,
      jurisdictionHint: input.jurisdiction_hint,
    });

    if (overlayLookup.handleInvalid) {
      return LegalResolveCitationOutputSchema.parse({
        citation_text: input.citation_text,
        normalized_citation: parsed.normalized,
        resolution_status: "unresolved",
        candidates: [],
        warnings: [
          `Citation "${input.citation_text}" could not be resolved for the supplied evidence_ref in workspace "${input.workspace_scope}" (not found or expired).`,
        ],
      });
    }

    const tier1Candidates = resolveCandidatesFromOverlayRecords(
      db,
      overlayLookup.records,
      parsed,
      input.jurisdiction_hint,
      validAsOf,
      warnings,
    ).sort((a, b) => {
      if (b.confidence_score !== a.confidence_score) {
        return b.confidence_score - a.confidence_score;
      }
      const wCmp = a.work_id.localeCompare(b.work_id);
      if (wCmp !== 0) return wCmp;
      return (a.version_id ?? "").localeCompare(b.version_id ?? "");
    });

    if (tier1Candidates.length === 0) {
      return LegalResolveCitationOutputSchema.parse({
        citation_text: input.citation_text,
        normalized_citation: parsed.normalized,
        resolution_status: "unresolved",
        candidates: [],
        warnings: [...new Set(warnings)],
      });
    }

    if (tier1Candidates.length === 1) {
      return LegalResolveCitationOutputSchema.parse({
        citation_text: input.citation_text,
        normalized_citation: parsed.normalized,
        resolution_status: "unique",
        candidates: tier1Candidates,
        warnings: [...new Set(warnings)],
      });
    }

    warnings.push(
      `Citation "${input.citation_text}" matched ${tier1Candidates.length} distinct candidate targets in the supplied evidence_ref. Supply as_of and/or jurisdiction_hint to disambiguate; no unique identity was guessed.`,
    );
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "ambiguous",
      candidates: tier1Candidates,
      warnings: [...new Set(warnings)],
    });
  }

  // Tier 3 (Durable SQLite canonical records take precedence when evidence_ref is omitted
  // so complete local works never suffer duplicate-ID collisions with session fixture hits)
  const dbOutput = resolveCitation(db, input);
  if (dbOutput.candidates.length > 0) {
    return dbOutput;
  }

  // Tier 2: Implicit same-scope SessionEvidenceOverlay fallback for live-only hits
  const overlayLookup = lookupOverlayEvidence(ctx, input.workspace_scope, {
    citationText: input.citation_text,
    jurisdictionHint: input.jurisdiction_hint,
  });

  const mergedMap = new Map<string, CitationCandidate>();
  const overlayCandidates = resolveCandidatesFromOverlayRecords(
    db,
    overlayLookup.records,
    parsed,
    input.jurisdiction_hint,
    validAsOf,
    warnings,
  );
  for (const c of overlayCandidates) {
    const key = `${c.work_id}\u001f${c.version_id ?? ""}\u001f${c.fragment_id ?? ""}`;
    mergedMap.set(key, c);
  }

  // Tier 4: Bounded cold-start live lookup if still unresolved & permitted
  if (
    mergedMap.size === 0 &&
    input.workspace_scope === "public" &&
    ctx?.enableLiveAdapters
  ) {
    const cold = await runColdStartLiveLookup(
      {
        citationText: input.citation_text,
        jurisdictionHint: input.jurisdiction_hint,
        asOf: validAsOf ?? undefined,
      },
      input.workspace_scope,
      ctx,
    );
    warnings.push(...cold.warnings);
    if (cold.records.length > 0) {
      const coldCandidates = resolveCandidatesFromOverlayRecords(
        db,
        cold.records,
        parsed,
        input.jurisdiction_hint,
        validAsOf,
        warnings,
      );
      for (const c of coldCandidates) {
        const key = `${c.work_id}\u001f${c.version_id ?? ""}\u001f${c.fragment_id ?? ""}`;
        if (!mergedMap.has(key)) {
          mergedMap.set(key, c);
        }
      }
    }
  }

  if (mergedMap.size === 0) {
    warnings.push(...dbOutput.warnings);
  }

  const candidates = [...mergedMap.values()].sort((a, b) => {
    if (b.confidence_score !== a.confidence_score) {
      return b.confidence_score - a.confidence_score;
    }
    const wCmp = a.work_id.localeCompare(b.work_id);
    if (wCmp !== 0) return wCmp;
    return (a.version_id ?? "").localeCompare(b.version_id ?? "");
  });

  if (candidates.length === 0) {
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "unresolved",
      candidates: [],
      warnings: [...new Set(warnings)],
    });
  }

  if (candidates.length === 1) {
    return LegalResolveCitationOutputSchema.parse({
      citation_text: input.citation_text,
      normalized_citation: parsed.normalized,
      resolution_status: "unique",
      candidates,
      warnings: [...new Set(warnings.filter((w) => !w.includes("No legal work matched")))],
    });
  }

  warnings.push(
    `Citation "${input.citation_text}" matched ${candidates.length} distinct candidate targets (e.g. multiple historical versions or works). Supply as_of and/or jurisdiction_hint to disambiguate; no unique identity was guessed.`,
  );

  return LegalResolveCitationOutputSchema.parse({
    citation_text: input.citation_text,
    normalized_citation: parsed.normalized,
    resolution_status: "ambiguous",
    candidates,
    warnings: [...new Set(warnings.filter((w) => !w.includes("No legal work matched")))],
  });
}
