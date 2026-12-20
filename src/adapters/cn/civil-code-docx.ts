import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { sha256Hex } from "../../storage/database.js";

/**
 * Expected SHA-256 digest of the verified official PRC Civil Code DOCX fixture
 * (`data/fixtures/cn/npc/raw_civil_code_20200528.docx`).
 */
export const CIVIL_CODE_DOCX_SHA256 =
  "6926a597a66c5aad4803591ce9a51a8eebe847260f5ba2805210b608ded78353";

export const CIVIL_CODE_EXPECTED_ARTICLE_COUNT = 1260;

export const DEFAULT_CIVIL_CODE_DOCX_RELPATH =
  "data/fixtures/cn/npc/raw_civil_code_20200528.docx";

export interface CivilCodeStructuralMarkers {
  is_scope_article: boolean;
  is_definition_article: boolean;
  is_commencement_article: boolean;
  has_proviso: boolean;
  proviso_terms: string[];
}

export interface CivilCodeArticle {
  article_number: number;
  /** Deterministic 0-based ordinal index: 0..1259 for Articles 1..1260. */
  sequence_index: number;
  anchor: string;
  /** Hierarchy path `[编, 分编?, 章, 节?]` or `["附则"]`. */
  parent_headings: string[];
  book: string | null;
  division: string | null;
  chapter: string | null;
  section: string | null;
  paragraphs: string[];
  original_text: string;
  markers: CivilCodeStructuralMarkers;
}

export interface CivilCodeExtractionResult {
  title: string;
  enactment_clause: string | null;
  sha256: string;
  byte_length: number;
  article_count: number;
  articles: CivilCodeArticle[];
}

export interface ExtractCivilCodeOptions {
  /**
   * Expected SHA-256 hex digest of the DOCX bytes.
   * Pass `null` to skip digest verification (e.g. for synthetic test archives).
   */
  expectedSha256?: string | null;
  /**
   * Require exactly 1,260 unique consecutive articles (1..1260).
   * Defaults to `true`.
   */
  requireExact1260?: boolean;
}

export interface ExtractCivilCodeFromDocxOptions extends ExtractCivilCodeOptions {
  filePath?: string;
  workspaceRoot?: string;
}

// ---------------------------------------------------------------------------
// Exact Chinese Numeral Parser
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

/**
 * Deterministic Chinese statutory numeral -> integer converter.
 * Supports Arabic digits and Chinese numerals up to tens of millions,
 * optionally wrapped in `第...条/款/项/编/分编/章/节`.
 */
export function chineseNumeralToInt(input: string): number | null {
  const cleaned = input
    .normalize("NFKC")
    .trim()
    .replace(/^第/, "")
    .replace(/(?:分编|分編|[条條款项項节節章编編])$/, "")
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

// ---------------------------------------------------------------------------
// Pure OOXML / ZIP Extractor (Zero External Dependencies)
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

/**
 * Extracts raw UTF-8 `word/document.xml` from a DOCX (ZIP) buffer using Node's
 * built-in `node:zlib` only (supports Stored [0] and Deflate [8]).
 */
export function extractDocumentXmlFromDocx(docxBuffer: Buffer): string {
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdOffset = docxBuffer.lastIndexOf(eocdSig);
  if (eocdOffset < 0 || eocdOffset + 22 > docxBuffer.length) {
    throw new Error("Invalid DOCX archive: ZIP EOCD signature not found");
  }

  const cdEntries = docxBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = docxBuffer.readUInt32LE(eocdOffset + 16);

  let off = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (off + 46 > docxBuffer.length) {
      throw new Error("Corrupted DOCX archive: truncated central directory entry");
    }
    const sig = docxBuffer.readUInt32LE(off);
    if (sig !== 0x02014b50) {
      throw new Error(
        `Corrupted DOCX archive: unexpected central directory signature 0x${sig.toString(16)}`,
      );
    }

    const method = docxBuffer.readUInt16LE(off + 10);
    const compSize = docxBuffer.readUInt32LE(off + 20);
    const nameLen = docxBuffer.readUInt16LE(off + 28);
    const extraLen = docxBuffer.readUInt16LE(off + 30);
    const commentLen = docxBuffer.readUInt16LE(off + 32);
    const lfhOffset = docxBuffer.readUInt32LE(off + 42);
    const name = docxBuffer.subarray(off + 46, off + 46 + nameLen).toString("utf8");

    if (name === "word/document.xml") {
      if (lfhOffset + 30 > docxBuffer.length) {
        throw new Error("Corrupted DOCX archive: truncated local file header");
      }
      const lfhSig = docxBuffer.readUInt32LE(lfhOffset);
      if (lfhSig !== 0x04034b50) {
        throw new Error(
          `Corrupted DOCX archive: unexpected local file header signature 0x${lfhSig.toString(16)}`,
        );
      }
      const lNameLen = docxBuffer.readUInt16LE(lfhOffset + 26);
      const lExtraLen = docxBuffer.readUInt16LE(lfhOffset + 28);
      const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
      const comp = docxBuffer.subarray(dataStart, dataStart + compSize);

      if (method === 0) {
        return comp.toString("utf8");
      }
      if (method === 8) {
        return zlib.inflateRawSync(comp).toString("utf8");
      }
      throw new Error(`Unsupported ZIP compression method ${method} in DOCX archive`);
    }

    off += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error("word/document.xml not found in DOCX archive");
}

/**
 * Extracts clean non-empty body paragraphs from a DOCX buffer.
 * Deliberately excludes OOXML revision deletions (`<w:del>`) and field codes
 * (`<w:instrText>`), and strictly matches `<w:t>` elements (never `<w:textAlignment>`).
 */
export function extractDocxBodyParagraphs(docxBuffer: Buffer): string[] {
  const xml = extractDocumentXmlFromDocx(docxBuffer);
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml);
  const bodyXml = bodyMatch?.[1] ?? xml;

  // Strip deleted revisions and field instruction text before reading paragraph runs
  const sanitizedXml = bodyXml
    .replace(/<w:del\b[\s\S]*?<\/w:del>/gi, "")
    .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/gi, "");

  const paragraphs: string[] = [];
  for (const pMatch of sanitizedXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const pXml = pMatch[0];
    // Skip OOXML TOC field paragraphs if present
    if (/TOC\s+\\o/i.test(pXml)) continue;

    const runs: string[] = [];
    for (const tMatch of pXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
      runs.push(decodeXmlEntities(tMatch[1] ?? ""));
    }
    const text = runs.join("").replace(/\u00a0/g, " ").trim();
    if (text.length > 0) {
      paragraphs.push(text);
    }
  }
  return paragraphs;
}

// ---------------------------------------------------------------------------
// Heading & Structural Marker Helpers
// ---------------------------------------------------------------------------

const HEADING_BOOK_RE = /^(第[零〇一二三四五六七八九十百千万]+编)(?:[\s　]+(.*))?$/;
const HEADING_DIVISION_RE = /^(第[零〇一二三四五六七八九十百千万]+分编)(?:[\s　]+(.*))?$/;
const HEADING_CHAPTER_RE = /^(第[零〇一二三四五六七八九十百千万]+章)(?:[\s　]+(.*))?$/;
const HEADING_SECTION_RE = /^(第[零〇一二三四五六七八九十百千万]+节)(?:[\s　]+(.*))?$/;
const HEADING_SUPPLEMENT_RE = /^附[\s　]*则$/;
const ARTICLE_START_RE = /^(第([零〇一二三四五六七八九十百千万]+)条)(?:[\s　]+|$)/;

function normalizeHeadingLine(prefix: string, rest: string | undefined): string {
  const cleanRest = (rest ?? "").replace(/[\s　]+/g, "").trim();
  return cleanRest.length > 0 ? `${prefix} ${cleanRest}` : prefix;
}

function classifyHeading(
  line: string,
): { level: "book" | "division" | "chapter" | "section" | "supplement"; normalized: string } | null {
  // Guard against normal prose sentences that mention a book/chapter/section
  if (line.length > 40 || line.includes("。") || line.includes("，") || line.includes("；")) {
    return null;
  }

  const trimmed = line.trim();
  if (HEADING_SUPPLEMENT_RE.test(trimmed)) {
    return { level: "supplement", normalized: "附则" };
  }

  let m = HEADING_DIVISION_RE.exec(trimmed);
  if (m && m[1]) {
    return { level: "division", normalized: normalizeHeadingLine(m[1], m[2]) };
  }

  m = HEADING_BOOK_RE.exec(trimmed);
  if (m && m[1]) {
    return { level: "book", normalized: normalizeHeadingLine(m[1], m[2]) };
  }

  m = HEADING_CHAPTER_RE.exec(trimmed);
  if (m && m[1]) {
    return { level: "chapter", normalized: normalizeHeadingLine(m[1], m[2]) };
  }

  m = HEADING_SECTION_RE.exec(trimmed);
  if (m && m[1]) {
    return { level: "section", normalized: normalizeHeadingLine(m[1], m[2]) };
  }

  return null;
}

const PROVISO_PATTERNS: ReadonlyArray<{ term: string; re: RegExp }> = [
  { term: "但是", re: /但是/ },
  { term: "除外", re: /除外/ },
  { term: "前款", re: /前款/ },
  { term: "前两款", re: /前两款/ },
  { term: "前条", re: /前条/ },
  { term: "除法律另有规定", re: /除法律另有规定/ },
];

function computeStructuralMarkers(
  articleNumber: number,
  originalText: string,
): CivilCodeStructuralMarkers {
  const provisoTerms = PROVISO_PATTERNS.filter((p) => p.re.test(originalText)).map(
    (p) => p.term,
  );

  const isCommencement =
    /本法自\d{4}年\d{1,2}月\d{1,2}日起施行/.test(originalText) ||
    /同时废止/.test(originalText);

  const isScope =
    articleNumber <= 2 ||
    /为了[^，。]+制定本法/.test(originalText) ||
    /本[法编章]调整/.test(originalText) ||
    /适用本[法编章]/.test(originalText) ||
    /调整平等主体/.test(originalText);

  const isDefinition =
    /(?:民法|本法)所称/.test(originalText) ||
    /(?:合同|租赁合同|隐私|个人信息|物权|债权|居住权|地役权|担保物权|保证合同|融资租赁合同|物业服务合同|合伙合同|自然人|法人|非法人组织|监护人|亲属|近亲属)是(?:指|自然人|出租人|债务人|债权人|权利人|民事主体|以电子|平等主体|当事人|由|在)/.test(
      originalText,
    ) ||
    /包括本数|不包括本数/.test(originalText);

  return {
    is_scope_article: isScope,
    is_definition_article: isDefinition,
    is_commencement_article: isCommencement,
    has_proviso: provisoTerms.length > 0,
    proviso_terms: provisoTerms,
  };
}

// ---------------------------------------------------------------------------
// Complete PRC Civil Code Extractor (1,260 Consecutive Articles)
// ---------------------------------------------------------------------------

/**
 * Extracts all 1,260 consecutive articles (`第一条`..`第一千二百六十条`) from
 * the official PRC Civil Code DOCX bytes with exact book/division/chapter/section
 * hierarchy, full multi-paragraph preservation, and structural markers.
 */
export function extractCivilCode(
  docxBuffer: Buffer,
  options: ExtractCivilCodeOptions = {},
): CivilCodeExtractionResult {
  const actualSha256 = sha256Hex(docxBuffer);
  if (
    options.expectedSha256 !== undefined &&
    options.expectedSha256 !== null &&
    actualSha256 !== options.expectedSha256
  ) {
    throw new Error(
      `PRC Civil Code DOCX SHA-256 mismatch: expected ${options.expectedSha256}, got ${actualSha256}`,
    );
  }

  const paragraphs = extractDocxBodyParagraphs(docxBuffer);
  if (paragraphs.length === 0) {
    throw new Error("DOCX yielded zero readable body paragraphs");
  }

  const title =
    paragraphs.find((p) => p.includes("中华人民共和国民法典"))?.trim() ??
    "中华人民共和国民法典";
  const enactmentClause =
    paragraphs.find((p) => /^[（(].*全国人民代表大会.*通过[）)]$/.test(p)) ?? null;

  // Locate the start of statutory body by finding the first `第一条` paragraph
  // and walking backwards over immediately preceding body headings (skipping `目录`).
  const firstArticleIdx = paragraphs.findIndex((p) => /^第一条(?:[\s　]+|$)/.test(p));
  if (firstArticleIdx < 0) {
    throw new Error("Unable to locate 第一条 in Civil Code DOCX paragraphs");
  }

  let bodyStartIdx = firstArticleIdx;
  while (bodyStartIdx > 0 && classifyHeading(paragraphs[bodyStartIdx - 1]!) !== null) {
    bodyStartIdx--;
  }

  let currentBook: string | null = null;
  let currentDivision: string | null = null;
  let currentChapter: string | null = null;
  let currentSection: string | null = null;

  const currentParentHeadings = (): string[] => {
    const out: string[] = [];
    if (currentBook) out.push(currentBook);
    if (currentDivision) out.push(currentDivision);
    if (currentChapter) out.push(currentChapter);
    if (currentSection) out.push(currentSection);
    return out;
  };

  interface PendingArticle {
    articleNumber: number;
    anchor: string;
    parentHeadings: string[];
    book: string | null;
    division: string | null;
    chapter: string | null;
    section: string | null;
    paragraphs: string[];
  }

  const articles: CivilCodeArticle[] = [];
  let active: PendingArticle | null = null;

  const flushActive = (): void => {
    if (!active) return;
    const originalText = active.paragraphs.join("\n");
    articles.push({
      article_number: active.articleNumber,
      sequence_index: active.articleNumber - 1,
      anchor: active.anchor,
      parent_headings: active.parentHeadings,
      book: active.book,
      division: active.division,
      chapter: active.chapter,
      section: active.section,
      paragraphs: active.paragraphs,
      original_text: originalText,
      markers: computeStructuralMarkers(active.articleNumber, originalText),
    });
    active = null;
  };

  for (let i = bodyStartIdx; i < paragraphs.length; i++) {
    const line = paragraphs[i]!;

    const artMatch = ARTICLE_START_RE.exec(line);
    if (artMatch && artMatch[1] && artMatch[2]) {
      const num = chineseNumeralToInt(artMatch[2]);
      if (num === null || num <= 0) {
        throw new Error(`Failed to parse Chinese article numeral in: ${line.slice(0, 40)}`);
      }
      flushActive();
      active = {
        articleNumber: num,
        anchor: artMatch[1],
        parentHeadings: currentParentHeadings(),
        book: currentBook,
        division: currentDivision,
        chapter: currentChapter,
        section: currentSection,
        paragraphs: [line],
      };
      continue;
    }

    const heading = classifyHeading(line);
    if (heading) {
      flushActive();
      if (heading.level === "book" || heading.level === "supplement") {
        currentBook = heading.normalized;
        currentDivision = null;
        currentChapter = null;
        currentSection = null;
      } else if (heading.level === "division") {
        currentDivision = heading.normalized;
        currentChapter = null;
        currentSection = null;
      } else if (heading.level === "chapter") {
        currentChapter = heading.normalized;
        currentSection = null;
      } else if (heading.level === "section") {
        currentSection = heading.normalized;
      }
      continue;
    }

    if (active) {
      active.paragraphs.push(line);
    }
  }
  flushActive();

  const requireExact = options.requireExact1260 ?? true;
  if (requireExact) {
    if (articles.length !== CIVIL_CODE_EXPECTED_ARTICLE_COUNT) {
      throw new Error(
        `Expected ${CIVIL_CODE_EXPECTED_ARTICLE_COUNT} Civil Code articles, extracted ${articles.length}`,
      );
    }
    const seen = new Set<number>();
    for (let idx = 0; idx < articles.length; idx++) {
      const art = articles[idx]!;
      const expectedNum = idx + 1;
      if (art.article_number !== expectedNum) {
        throw new Error(
          `Non-consecutive Civil Code article at index ${idx}: expected ${expectedNum}, got ${art.article_number} (${art.anchor})`,
        );
      }
      if (art.sequence_index !== idx) {
        throw new Error(
          `Unexpected sequence_index for article ${art.article_number}: expected ${idx}, got ${art.sequence_index}`,
        );
      }
      if (seen.has(art.article_number)) {
        throw new Error(`Duplicate Civil Code article number: ${art.article_number}`);
      }
      seen.add(art.article_number);
    }
  }

  return {
    title,
    enactment_clause: enactmentClause,
    sha256: actualSha256,
    byte_length: docxBuffer.byteLength,
    article_count: articles.length,
    articles,
  };
}

/**
 * Convenience file-based loader that reads `raw_civil_code_20200528.docx`,
 * verifies its canonical SHA-256 receipt (`6926a597...`), and extracts all 1,260 articles.
 */
export function extractCivilCodeFromDocx(
  filePathOrOptions?: string | ExtractCivilCodeFromDocxOptions,
): CivilCodeExtractionResult {
  let filePath: string;
  let expectedSha256: string | null = CIVIL_CODE_DOCX_SHA256;
  let requireExact1260 = true;

  if (typeof filePathOrOptions === "string") {
    filePath = filePathOrOptions;
  } else {
    const opts = filePathOrOptions ?? {};
    const root = opts.workspaceRoot ?? process.cwd();
    filePath = opts.filePath ?? path.join(root, DEFAULT_CIVIL_CODE_DOCX_RELPATH);
    if (opts.expectedSha256 !== undefined) {
      expectedSha256 = opts.expectedSha256;
    }
    if (opts.requireExact1260 !== undefined) {
      requireExact1260 = opts.requireExact1260;
    }
  }

  const buffer = fs.readFileSync(filePath);
  return extractCivilCode(buffer, { expectedSha256, requireExact1260 });
}
