import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
  type AdapterFetchRequest,
  type AdapterFetchResult,
  type AdapterHealthCheckResult,
  type AdapterSearchItem,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type ComplianceGateStatus,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  type SourceRecord,
  SourceRecordSchema,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  deterministicId,
  fetchWithSnapshot,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  sha256Hex,
  stripXmlTags,
} from "./http-client.js";

// ---------------------------------------------------------------------------
// Endpoints, robots.txt compliance & honesty caveats
// ---------------------------------------------------------------------------

export const ECFR_SEARCH_ENDPOINT = "https://www.ecfr.gov/api/search/v1/results";
export const GOVINFO_ECFR_BULK_BASE = "https://www.govinfo.gov/bulkdata/ECFR";
const ECFR_API_DOCS_URL = "https://www.ecfr.gov/developers/documentation/api/v1";
const GOVINFO_POLICY_URL = "https://www.govinfo.gov/about/policies";
const ECFR_BULK_TIMEOUT_MS = 60_000;

/**
 * Paths disallowed for automated clients by https://www.ecfr.gov/robots.txt.
 * Any URL this adapter constructs is checked against this list before a request is made.
 */
export const ECFR_FORBIDDEN_PATH_PREFIXES = [
  "/api/renderer/v1/content/",
  "/api/versioner/v1/full/",
] as const;

export const ECFR_EDITORIAL_CAVEAT =
  "eCFR is an editorial compilation of the Code of Federal Regulations maintained by the Office of the Federal Register (OFR) and GPO. It is updated daily and is authoritative but unofficial. It is NOT an official legal edition of the CFR: the annual GPO CFR edition and the Federal Register remain the official legal editions.";

export const ECFR_SEARCH_EXCERPT_CAVEAT =
  "eCFR search results are highlighted excerpts (publisher_summary), not the full regulatory text. Use fetch() to retrieve the full section from GovInfo bulk eCFR XML.";

export class EcfrComplianceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EcfrComplianceError";
  }
}

/**
 * Throws EcfrComplianceError if `url` targets an ecfr.gov path that robots.txt disallows
 * (`/api/renderer/v1/content/`, `/api/versioner/v1/full/`). Returns the URL unchanged otherwise.
 */
export function assertEcfrUrlAllowed(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith("/")) {
    let pathname = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      // keep raw pathname
    }
    const normalized = `${pathname.replace(/\/{2,}/g, "/").toLowerCase()}/`;
    for (const prefix of ECFR_FORBIDDEN_PATH_PREFIXES) {
      if (normalized.startsWith(prefix)) {
        throw new EcfrComplianceError(
          `US_ECFR compliance error: ${prefix} is disallowed by ecfr.gov/robots.txt; refusing to request ${pathname}.`,
        );
      }
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new EcfrComplianceError(`US_ECFR refused malformed URL: ${url}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "ecfr.gov" || host.endsWith(".ecfr.gov")) {
    let pathname = parsed.pathname;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      // keep raw pathname
    }
    const normalized = `${pathname.replace(/\/{2,}/g, "/").toLowerCase()}/`;
    for (const prefix of ECFR_FORBIDDEN_PATH_PREFIXES) {
      if (normalized.startsWith(prefix)) {
        throw new EcfrComplianceError(
          `US_ECFR compliance error: ${prefix} is disallowed by ecfr.gov/robots.txt; refusing to request ${parsed.origin}${parsed.pathname}.`,
        );
      }
    }
  }
  return trimmed;
}

export interface EcfrSearchUrlParams {
  query: string;
  perPage?: number;
  page?: number;
  title?: string | null;
  part?: string | null;
  date?: string | null;
}

export function buildEcfrSearchUrl(params: EcfrSearchUrlParams): string {
  const qs = new URLSearchParams();
  qs.set("query", params.query);
  qs.set("per_page", String(Math.max(1, Math.min(params.perPage ?? 10, 100))));
  if (params.page && params.page > 1) qs.set("page", String(params.page));
  if (params.title) qs.set("hierarchy[title]", params.title);
  if (params.part) qs.set("hierarchy[part]", params.part);
  if (params.date) qs.set("date", params.date);
  return assertEcfrUrlAllowed(`${ECFR_SEARCH_ENDPOINT}?${qs.toString()}`);
}

export function buildGovinfoEcfrBulkUrl(title: string): string {
  const t = String(Number.parseInt(title, 10));
  if (!/^\d+$/.test(t) || t === "NaN") {
    throw new EcfrComplianceError(`US_ECFR refused invalid CFR title "${title}".`);
  }
  return assertEcfrUrlAllowed(`${GOVINFO_ECFR_BULK_BASE}/title-${t}/ECFR-title${t}.xml`);
}

// ---------------------------------------------------------------------------
// US federal sectoral privacy honesty caveats
// ---------------------------------------------------------------------------

const US_PRIVACY_LANDSCAPE_NOTE =
  "The United States has no general, comprehensive federal privacy statute: federal privacy rules are sectoral (e.g. HIPAA 45 CFR Parts 160/164 for health care, GLBA 16 CFR Part 314 / 12 CFR Part 1016 for financial institutions, COPPA 16 CFR Part 312 for children's online data, FERPA 34 CFR Part 99 for education records), and state privacy laws operate separately.";

const SECTORAL_SCOPES: Record<string, string> = {
  "45/160":
    "45 CFR Part 160 (HIPAA Administrative Simplification general provisions) applies to HIPAA covered entities (health plans, health care clearinghouses, health care providers transmitting health information electronically) and their business associates.",
  "45/164":
    "45 CFR Part 164 (HIPAA Privacy, Security and Breach Notification Rules) applies only to HIPAA covered entities (health plans, health care clearinghouses, and health care providers that transmit health information electronically in standard transactions) and their business associates; it is NOT a general US federal comprehensive privacy law.",
  "16/312":
    "16 CFR Part 312 (COPPA Rule) applies to operators of websites or online services directed to children under 13, or with actual knowledge that they collect personal information from children under 13.",
  "16/314":
    "16 CFR Part 314 (GLBA Safeguards Rule) applies to financial institutions within FTC jurisdiction under the Gramm-Leach-Bliley Act.",
  "12/1016":
    "12 CFR Part 1016 (Regulation P, GLBA privacy notices) applies to financial institutions within CFPB rulemaking scope under the Gramm-Leach-Bliley Act.",
  "34/99":
    "34 CFR Part 99 (FERPA) applies to educational agencies and institutions receiving funds under U.S. Department of Education programs.",
};

export function ecfrSectoralScopeCaveat(title: string, part: string | null): string | null {
  if (!part) return null;
  const scope = SECTORAL_SCOPES[`${Number.parseInt(title, 10)}/${part}`];
  return scope ? `${scope} ${US_PRIVACY_LANDSCAPE_NOTE}` : null;
}

// ---------------------------------------------------------------------------
// CFR citation parsing
// ---------------------------------------------------------------------------

export interface CfrCitation {
  title: string;
  part: string | null;
  section: string | null;
  /** Paragraph path requested after the section, e.g. ["a", "1"] for 164.520(a)(1). */
  paragraphPath: string[];
}

export function parseCfrCitation(input: string): CfrCitation | null {
  const raw = decodeSafe(input).replace(/\s+/g, " ").trim();
  if (!raw) return null;

  let title: string | null = null;
  let section: string | null = null;
  let part: string | null = null;
  let tail = "";

  // eCFR reader URLs: /current/title-45/.../part-164/.../section-164.520
  const urlTitle = /title-(\d+)/i.exec(raw);
  const urlSection = /section-(\d+[A-Za-z]?\.[\dA-Za-z-]+)/i.exec(raw);
  const urlPart = /part-(\d+[A-Za-z]?)/i.exec(raw);
  if (urlTitle) {
    title = urlTitle[1]!;
    section = urlSection?.[1] ?? null;
    part = urlPart?.[1] ?? null;
  }

  if (!title) {
    const m =
      /\b(\d{1,2})\s*(?:C\.?\s*F\.?\s*R\.?|CFR)\s*(?:§+|sec(?:tion)?\.?|part)?\s*(\d+[A-Za-z]?)(?:\.(\d+[A-Za-z0-9-]*))?((?:\([A-Za-z0-9]+\))*)/i.exec(
        raw,
      );
    if (m) {
      title = m[1]!;
      if (m[3]) {
        section = `${m[2]}.${m[3]}`;
        tail = m[4] ?? "";
      } else {
        part = m[2]!;
      }
    }
  }

  if (!title) {
    const t = /\btitle\s*(\d{1,2})\b/i.exec(raw);
    if (t) title = t[1]!;
  }
  if (!title) return null;

  if (!section) {
    const s = /§+\s*(\d+[A-Za-z]?\.\d+[A-Za-z0-9-]*)((?:\([A-Za-z0-9]+\))*)/.exec(raw);
    if (s) {
      section = s[1]!;
      tail = s[2] ?? "";
    }
  }
  if (!part && !section) {
    const p = /\bpart\s*(\d+[A-Za-z]?)\b/i.exec(raw);
    if (p) part = p[1]!;
  }
  if (section) part = section.split(".")[0] ?? part;

  return {
    title: String(Number.parseInt(title, 10)),
    part,
    section,
    paragraphPath: [...tail.matchAll(/\(([A-Za-z0-9]+)\)/g)].map((m) => m[1]!),
  };
}

function decodeSafe(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

// ---------------------------------------------------------------------------
// eCFR Search API response parsing
// ---------------------------------------------------------------------------

export interface EcfrSearchHit {
  type: string;
  title: string | null;
  part: string | null;
  subpart: string | null;
  section: string | null;
  sectionHeading: string | null;
  partHeading: string | null;
  titleHeading: string | null;
  excerpt: string;
  startsOn: string | null;
  endsOn: string | null;
  score: number | null;
  reserved: boolean;
  removed: boolean;
}

export interface ParsedEcfrSearchResponse {
  hits: EcfrSearchHit[];
  totalCount: number | null;
  currentPage: number | null;
  totalPages: number | null;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asStr(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function asNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseEcfrSearchResponse(json: unknown): ParsedEcfrSearchResponse {
  const root = asRecord(typeof json === "string" ? (JSON.parse(json) as unknown) : json);
  const results = Array.isArray(root.results) ? root.results : [];
  const hits: EcfrSearchHit[] = [];

  for (const raw of results) {
    const row = asRecord(raw);
    const hierarchy = asRecord(row.hierarchy);
    const headings = asRecord(row.headings);
    const excerptRaw = asStr(row.full_text_excerpt) ?? asStr(row.excerpt) ?? "";
    hits.push({
      type: asStr(row.type) ?? "Section",
      title: asStr(hierarchy.title),
      part: asStr(hierarchy.part),
      subpart: asStr(hierarchy.subpart),
      section: asStr(hierarchy.section),
      sectionHeading: asStr(headings.section) ? stripXmlTags(asStr(headings.section)!) : null,
      partHeading: asStr(headings.part) ? stripXmlTags(asStr(headings.part)!) : null,
      titleHeading: asStr(headings.title) ? stripXmlTags(asStr(headings.title)!) : null,
      excerpt: stripXmlTags(excerptRaw),
      startsOn: asStr(row.starts_on),
      endsOn: asStr(row.ends_on),
      score: asNum(row.score),
      reserved: row.reserved === true,
      removed: row.removed === true,
    });
  }

  const meta = asRecord(root.meta);
  return {
    hits,
    totalCount: asNum(meta.total_count),
    currentPage: asNum(meta.current_page),
    totalPages: asNum(meta.total_pages),
  };
}

// ---------------------------------------------------------------------------
// GovInfo bulk eCFR XML <DIV8 TYPE="SECTION"> extraction
// ---------------------------------------------------------------------------

export interface EcfrBulkParagraph {
  /** Hierarchical paragraph labels, e.g. ["a", "2", "i"]. Empty for unlabeled flush paragraphs. */
  labelPath: string[];
  text: string;
}

export interface EcfrBulkSection {
  title: string;
  part: string;
  section: string;
  heading: string;
  subject: string | null;
  partHeading: string | null;
  subpartHeading: string | null;
  paragraphs: EcfrBulkParagraph[];
  sourceCitations: string[];
  amendmentDate: string | null;
  fullText: string;
}

function attrValue(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs);
  return m?.[1] ?? null;
}

function normalizeSectionNumber(value: string): string {
  return stripXmlTags(value).replace(/§/g, "").replace(/\s+/g, "").toLowerCase();
}

function nearestEnclosingHead(xml: string, before: number, divTag: string, type: string): string | null {
  const openRe = new RegExp(`<${divTag}\\b[^>]*TYPE="${type}"[^>]*>`, "gi");
  let lastIdx = -1;
  let lastLen = 0;
  for (const m of xml.slice(0, before).matchAll(openRe)) {
    lastIdx = m.index ?? -1;
    lastLen = m[0].length;
  }
  if (lastIdx < 0) return null;
  const closeIdx = xml.indexOf(`</${divTag}>`, lastIdx);
  if (closeIdx >= 0 && closeIdx < before) return null; // that division already closed
  const head = /<HEAD>([\s\S]*?)<\/HEAD>/.exec(xml.slice(lastIdx + lastLen, before));
  return head?.[1] ? stripXmlTags(head[1]) : null;
}

const ROMAN_RE = /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx)$/;

function labelLevel(label: string, prevLevel1: string | null): number {
  if (/^\d+$/.test(label)) return 2;
  if (/^[A-Z]+$/.test(label)) return 4;
  if (ROMAN_RE.test(label)) {
    // "(i)" directly after "(h)" (or "(v)" after "(u)", ...) is a level-1 letter, not a roman numeral.
    if (
      label.length === 1 &&
      prevLevel1 &&
      prevLevel1.length === 1 &&
      label.charCodeAt(0) === prevLevel1.charCodeAt(0) + 1
    ) {
      return 1;
    }
    return 3;
  }
  if (/^[a-z]+$/.test(label)) return 1;
  return 5;
}

function leadingLabels(text: string): { lead: string[]; inline: string | null } {
  const lead: string[] = [];
  const m = /^((?:\([A-Za-z0-9]+\)\s*)+)/.exec(text);
  if (!m?.[1]) return { lead, inline: null };
  for (const l of m[1].matchAll(/\(([A-Za-z0-9]+)\)/g)) lead.push(l[1]!);
  // "(a) Standard: notice of privacy practices—(1) Right to notice." also opens (a)(1);
  // "(2) Exception for group health plans. (i) An individual ..." also opens (2)(i).
  const rest = text.slice(m[1].length);
  const inline = /^[^()]{0,160}?(?:—|\.)\s*\(([A-Za-z0-9]+)\)\s/.exec(rest);
  return { lead, inline: inline?.[1] ?? null };
}

/**
 * Extract one complete `<DIV8 TYPE="SECTION">` from a GovInfo bulk eCFR title XML into ordered
 * `<HEAD>` + `<P>`/`<FP>` paragraphs. Accepts both `N="164.520"` and `N="§ 164.520"`.
 * Returns null when the section is absent; throws EcfrComplianceError when handed a JSON
 * search response (search excerpts are never accepted as full regulatory text).
 */
export function extractEcfrBulkSection(
  xml: string,
  title: string | number,
  section: string,
): EcfrBulkSection | null {
  const trimmed = xml.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    throw new EcfrComplianceError(
      "US_ECFR refused to treat a JSON (search excerpt) response as full regulatory text; only GovInfo bulk eCFR XML <DIV8 TYPE=\"SECTION\"> is accepted.",
    );
  }
  const titleStr = String(Number.parseInt(String(title), 10));

  // If the document declares its CFR title, it must match the requested title.
  const div1 = /<DIV1\b([^>]*)>/i.exec(xml);
  if (div1?.[1] && /TYPE="TITLE"/i.test(div1[1])) {
    const n = attrValue(div1[1], "N");
    if (n && String(Number.parseInt(n, 10)) !== titleStr) return null;
  }

  const wanted = normalizeSectionNumber(section);
  let start = -1;
  let openLen = 0;
  for (const m of xml.matchAll(/<DIV8\b([^>]*)>/gi)) {
    const attrs = m[1] ?? "";
    const type = attrValue(attrs, "TYPE");
    const n = attrValue(attrs, "N");
    if (type && type.toUpperCase() !== "SECTION") continue;
    if (n && normalizeSectionNumber(n) === wanted) {
      start = m.index ?? -1;
      openLen = m[0].length;
      break;
    }
  }
  if (start < 0) return null;
  const end = xml.indexOf("</DIV8>", start);
  if (end < 0) return null;
  const body = xml.slice(start + openLen, end);

  const headRaw = /<HEAD>([\s\S]*?)<\/HEAD>/.exec(body)?.[1] ?? "";
  const heading = stripXmlTags(headRaw) || `§ ${section}`;
  const subject =
    heading.replace(/^§+\s*[\dA-Za-z.-]+\s*/, "").trim() || null;

  const paragraphs: EcfrBulkParagraph[] = [];
  const sourceCitations: string[] = [];
  const stack: string[] = [];
  let prevLevel1: string | null = null;

  for (const m of body.matchAll(/<(P|FP(?:-\d+)?|CITA)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const tag = m[1]!;
    const text = stripXmlTags(m[2] ?? "");
    if (!text) continue;
    if (tag === "CITA") {
      sourceCitations.push(text);
      continue;
    }
    const { lead, inline } = leadingLabels(text);
    let lastLevel = 0;
    const open = (label: string) => {
      const level = labelLevel(label, prevLevel1);
      stack.length = Math.min(stack.length, level - 1);
      while (stack.length < level - 1) stack.push("?");
      stack.push(label);
      if (level === 1) prevLevel1 = label;
      lastLevel = level;
    };
    for (const label of lead) open(label);
    if (inline && lead.length > 0 && labelLevel(inline, prevLevel1) > lastLevel) open(inline);
    paragraphs.push({ labelPath: [...stack], text });
  }

  const amdRaw = /<AMDDATE>([\s\S]*?)<\/AMDDATE>/.exec(xml.slice(0, start))?.[1] ?? null;
  const amendmentDate = amdRaw ? stripXmlTags(amdRaw) : null;

  const sectionNorm = section.replace(/§/g, "").trim();
  return {
    title: titleStr,
    part: sectionNorm.split(".")[0] ?? sectionNorm,
    section: sectionNorm,
    heading,
    subject,
    partHeading: nearestEnclosingHead(xml, start, "DIV5", "PART"),
    subpartHeading: nearestEnclosingHead(xml, start, "DIV6", "SUBPART"),
    paragraphs,
    sourceCitations,
    amendmentDate,
    fullText: [heading, ...paragraphs.map((p) => p.text)].join("\n"),
  };
}

// ---------------------------------------------------------------------------
// Embedded offline fixture bundle (45 CFR § 164.520)
// ---------------------------------------------------------------------------

/**
 * Embedded offline fixture shaped like GovInfo bulk eCFR XML. It reproduces the opening of
 * 45 CFR § 164.520 paragraph (a) only (an abridged excerpt) so fixture mode is deterministic
 * without network. It is NOT a SHA-256-verified GovInfo capture: verify against live bulk XML
 * before citing.
 */
export const US_ECFR_FIXTURE_SECTION_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<AMDDATE>Fixture excerpt (offline)</AMDDATE>
<DIV1 N="45" TYPE="TITLE">
<HEAD>Title 45—Public Welfare</HEAD>
<DIV5 N="164" TYPE="PART">
<HEAD>PART 164—SECURITY AND PRIVACY</HEAD>
<DIV6 N="E" TYPE="SUBPART">
<HEAD>Subpart E—Privacy of Individually Identifiable Health Information</HEAD>
<DIV8 N="§ 164.520" TYPE="SECTION">
<HEAD>§ 164.520   Notice of privacy practices for protected health information.</HEAD>
<P>(a) <I>Standard: notice of privacy practices</I>—(1) <I>Right to notice.</I> Except as provided by paragraph (a)(2) or (3) of this section, an individual has a right to adequate notice of the uses and disclosures of protected health information that may be made by the covered entity, and of the individual's rights and the covered entity's legal duties with respect to protected health information.</P>
<P>(2) <I>Exception for group health plans.</I> (i) An individual enrolled in a group health plan has a right to notice:</P>
<P>(A) From the group health plan, if, and to the extent that, such an individual does not receive health benefits under the group health plan through an insurance contract with a health insurance issuer or HMO; or</P>
<P>(B) From the health insurance issuer or HMO with respect to the group health plan through which such individuals receive their health benefits under the group health plan.</P>
<P>(3) <I>Exception for inmates.</I> An inmate does not have a right to notice under this section, and the requirements of this section do not apply to a correctional institution that is a covered entity.</P>
</DIV8>
</DIV6>
</DIV5>
</DIV1>
</ECFR>
`;

export const US_ECFR_FIXTURE_SEARCH_JSON = JSON.stringify({
  results: [
    {
      starts_on: null,
      ends_on: null,
      type: "Section",
      hierarchy: {
        title: "45",
        subtitle: "A",
        chapter: null,
        subchapter: "C",
        part: "164",
        subpart: "E",
        subject_group: null,
        section: "164.520",
      },
      headings: {
        title: "Public Welfare",
        part: "SECURITY AND PRIVACY",
        subpart: "Privacy of Individually Identifiable Health Information",
        section: "Notice of privacy practices for protected health information.",
      },
      full_text_excerpt:
        "an individual has a right to adequate <strong>notice</strong> of the uses and disclosures of protected health information that may be made by the covered entity",
      score: 1,
      reserved: false,
      removed: false,
    },
  ],
  meta: { current_page: 1, total_count: 1, total_pages: 1 },
});

const FIXTURE_RETRIEVED_AT = "2026-12-20T00:00:00Z";
const FIXTURE_CAVEAT =
  "US_ECFR fixture mode serves an embedded, abridged offline excerpt of 45 CFR § 164.520(a) (not a SHA-256-verified GovInfo capture); use live mode for the complete current section before citing.";

function embeddedSnapshot(kind: "section" | "search"): AcquisitionSnapshot {
  const text = kind === "section" ? US_ECFR_FIXTURE_SECTION_XML : US_ECFR_FIXTURE_SEARCH_JSON;
  const bytes = Buffer.from(text, "utf8");
  const sha256 = sha256Hex(bytes);
  const storageRef = `embedded://US_ECFR/${kind === "section" ? "ecfr_title45_164_520_excerpt.xml" : "ecfr_search_164_520.json"}`;
  const sourceUrl = storageRef;
  return AcquisitionSnapshotSchema.parse({
    snapshot_id: deterministicId("snap", "US_ECFR", `embedded-${kind}`, sha256),
    source_id: "US_ECFR",
    source_url: sourceUrl,
    final_url: sourceUrl,
    retrieved_at: FIXTURE_RETRIEVED_AT,
    http_status: null,
    content_type: kind === "section" ? "application/xml" : "application/json",
    byte_length: bytes.byteLength,
    sha256,
    storage_ref: storageRef,
    fixture_backed: true,
    rights_note: `${FIXTURE_CAVEAT} U.S. federal government work (17 U.S.C. 105).`,
    license_url: GOVINFO_POLICY_URL,
  });
}

// ---------------------------------------------------------------------------
// SourceRecord (constructed in-adapter; not registered in the capability matrix)
// ---------------------------------------------------------------------------

export function buildUsEcfrSourceRecord(): SourceRecord {
  return SourceRecordSchema.parse({
    source_id: "US_ECFR",
    name: "eCFR — Electronic Code of Federal Regulations (Search API + GovInfo bulk eCFR XML)",
    region: "north_america",
    jurisdiction_id: "us-federal",
    jurisdiction_label: "United States (federal)",
    jurisdiction_scope: "national",
    publisher_kind: "official_government_editorial_compilation",
    publisher_name: "Office of the Federal Register (NARA) & U.S. Government Publishing Office",
    corpus_focus: "Current federal regulations (Code of Federal Regulations, eCFR editorial compilation)",
    source_url: "https://www.ecfr.gov/",
    documentation_url: ECFR_API_DOCS_URL,
    priority: "P1",
    seed_source: false,
    lifecycle_status: "live_probe_passed",
    operational_ingestion_gate: "permitted_open",
    probe_date: null,
    probe_evidence_ref: null,
    fixture_refs: ["embedded://US_ECFR/ecfr_title45_164_520_excerpt.xml"],
    capabilities: {
      discovery_doc_review: "partial",
      live_search: "eCFR Search API v1 /api/search/v1/results (zero key; hierarchy[title]/hierarchy[part] filters)",
      metadata: "Search hit hierarchy (title/part/subpart/section) and headings",
      full_text: "GovInfo bulk eCFR XML per title (DIV8 TYPE=SECTION); search excerpts are never treated as full text",
      anchors: "CFR section (e.g. 164.520) and paragraph label paths (a)(1)(i)(A)",
      languages: ["en"],
      translation_semantics: "English original only",
      history_mode: "current_only",
      date_semantics: "Bulk eCFR XML reflects the current editorial compilation; point-in-time text is not served by this adapter",
      legislative_status: "Current regulations; reserved/removed sections flagged from search metadata",
      citations: "Title CFR Section (e.g. 45 CFR 164.520); CITA Federal Register source notes",
      freshness_updates: "eCFR is updated daily by OFR/GPO",
      authentication: "none",
      rights: {
        license_evidence_url: GOVINFO_POLICY_URL,
        text_rights: "U.S. federal government work, public domain (17 U.S.C. 105)",
        database_rights: "none asserted",
        editorial_rights: "eCFR is an unofficial editorial compilation; the annual CFR and Federal Register are the official legal editions",
        robots_txt_policy: "ecfr.gov robots.txt disallows /api/renderer/v1/content/ and /api/versioner/v1/full/; this adapter refuses to construct those paths",
      },
      observed_coverage_dates: {
        from: null,
        to: null,
        note: "Current eCFR only; no historical point-in-time coverage via this adapter.",
      },
      tested_doc_types: ["regulation"],
      caveats: [ECFR_EDITORIAL_CAVEAT, US_PRIVACY_LANDSCAPE_NOTE],
    },
  });
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

interface SectionBundle {
  work: LegalWork;
  version: LegalVersion;
  rendition: LanguageRendition;
  fragments: Fragment[];
  sectoralCaveat: string | null;
}

function paragraphAnchor(section: string, labelPath: string[], idx: number): string {
  const labels = labelPath.filter((l) => l !== "?");
  return labels.length > 0
    ? `section-${section}-${labels.join("-")}`
    : `section-${section}-p${idx + 1}`;
}

export class UsEcfrAdapter implements SourceAdapter {
  public readonly sourceId = "US_ECFR";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = buildUsEcfrSourceRecord();
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return {
      source_id: this.sourceId,
      gate: this.record.operational_ingestion_gate,
      live_requests_allowed: true,
      fixture_fallback_allowed: true,
      auth_configured: true,
      robots_txt_compliant: true,
      reason:
        "US_ECFR uses only the zero-key eCFR Search API (/api/search/v1/results) and GovInfo bulk eCFR XML; robots.txt-disallowed /api/renderer/v1/content/ and /api/versioner/v1/full/ are refused before any request.",
    };
  }

  private async liveGet(url: string, accept: string, timeoutMs: number, signal?: AbortSignal) {
    assertEcfrUrlAllowed(url);
    return fetchWithSnapshot(url, {
      sourceId: this.sourceId,
      headers: { Accept: accept },
      timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: `U.S. federal government work (17 U.S.C. 105). ${ECFR_EDITORIAL_CAVEAT}`,
      licenseUrl: GOVINFO_POLICY_URL,
    });
  }

  private buildSectionBundle(
    parsed: EcfrBulkSection,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
  ): SectionBundle {
    const citation = `${parsed.title} CFR ${parsed.section}`;
    const workId = deterministicId("work", this.sourceId, citation);
    const sectoralCaveat = ecfrSectoralScopeCaveat(parsed.title, parsed.part);
    const officialUrl = `https://www.ecfr.gov/current/title-${parsed.title}/section-${parsed.section}`;
    const bulkUrl = `${GOVINFO_ECFR_BULK_BASE}/title-${parsed.title}/ECFR-title${parsed.title}.xml`;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "us-federal",
      issuing_body: "Office of the Federal Register (NARA) & U.S. Government Publishing Office (eCFR)",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence: `Federal regulation ${parsed.title} CFR § ${parsed.section} parsed from GovInfo bulk eCFR XML <DIV8 TYPE="SECTION">. ${ECFR_EDITORIAL_CAVEAT}`,
      publisher_identifiers: {
        cfr_title: parsed.title,
        cfr_part: parsed.part,
        cfr_section: parsed.section,
        citation: `${parsed.title} CFR § ${parsed.section}`,
        govinfo_bulk_url: bulkUrl,
        editorial_status: "unofficial_editorial_compilation",
        official_legal_edition: "Annual GPO Code of Federal Regulations / Federal Register",
        ...(parsed.partHeading ? { part_heading: parsed.partHeading } : {}),
        ...(parsed.subpartHeading ? { subpart_heading: parsed.subpartHeading } : {}),
        ...(parsed.sourceCitations.length ? { source_note: parsed.sourceCitations.join(" ") } : {}),
        ...(sectoralCaveat ? { sectoral_scope: sectoralCaveat } : {}),
      },
      canonical_title: parsed.subject
        ? `${parsed.title} CFR § ${parsed.section} ${parsed.subject}`
        : `${parsed.title} CFR § ${parsed.section}`,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: officialUrl,
    };

    const versionId = deterministicId("ver", workId, snapshot.sha256);
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: parsed.amendmentDate
        ? `eCFR current editorial compilation (${parsed.amendmentDate})`
        : "eCFR current editorial compilation",
      publisher_version_id: bulkUrl,
      enacted_date: null,
      published_date: null,
      effective_from: null,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: "unknown",
      temporal_uncertainty: `${ECFR_EDITORIAL_CAVEAT} Bulk eCFR XML is current-only; no point-in-time text is resolved by this adapter.`,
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
    };

    const renditionId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renditionId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: bulkUrl,
      content_type: "application/xml",
    };

    const parentHeadings = [
      `Title ${parsed.title} CFR`,
      ...(parsed.partHeading ? [parsed.partHeading] : []),
      ...(parsed.subpartHeading ? [parsed.subpartHeading] : []),
      parsed.heading,
    ];

    const seen = new Map<string, number>();
    const fragments: Fragment[] = parsed.paragraphs.map((p, idx) => {
      let anchor = paragraphAnchor(parsed.section, p.labelPath, idx);
      const dup = seen.get(anchor) ?? 0;
      seen.set(anchor, dup + 1);
      if (dup > 0) anchor = `${anchor}-cont${dup}`;
      return {
        fragment_id: deterministicId("frag", renditionId, anchor),
        rendition_id: renditionId,
        version_id: versionId,
        work_id: workId,
        anchor,
        parent_headings: parentHeadings,
        sequence_index: idx,
        original_text: p.text,
        normalized_text: normalizeLegalText(p.text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "govinfo_bulk_ecfr_xml_div8_section",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: officialUrl,
        snapshot_hash: snapshot.sha256,
        text_authority: "authoritative_text",
      };
    });

    return { work, version, rendition, fragments, sectoralCaveat };
  }

  private searchHitToItem(
    hit: EcfrSearchHit,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    query: string,
    idx: number,
  ): AdapterSearchItem | null {
    if (!hit.title) return null;
    const unit = hit.section ? `${hit.title} CFR ${hit.section}` : `${hit.title} CFR Part ${hit.part ?? "?"}`;
    const workId = deterministicId("work", this.sourceId, unit);
    const sectoral = ecfrSectoralScopeCaveat(hit.title, hit.part);
    const officialUrl = hit.section
      ? `https://www.ecfr.gov/current/title-${hit.title}/section-${hit.section}`
      : `https://www.ecfr.gov/current/title-${hit.title}${hit.part ? `/part-${hit.part}` : ""}`;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "us-federal",
      issuing_body: "Office of the Federal Register (NARA) & U.S. Government Publishing Office (eCFR)",
      document_kind: "regulation",
      authority_level: "secondary_legislation",
      authority_evidence: `eCFR Search API hit (${hit.type}). ${ECFR_EDITORIAL_CAVEAT}`,
      publisher_identifiers: {
        cfr_title: hit.title,
        ...(hit.part ? { cfr_part: hit.part } : {}),
        ...(hit.subpart ? { cfr_subpart: hit.subpart } : {}),
        ...(hit.section ? { cfr_section: hit.section } : {}),
        editorial_status: "unofficial_editorial_compilation",
        ...(hit.reserved ? { reserved: "true" } : {}),
        ...(hit.removed ? { removed: "true" } : {}),
        ...(sectoral ? { sectoral_scope: sectoral } : {}),
      },
      canonical_title: hit.sectionHeading
        ? `${unit.replace(" CFR ", " CFR § ")} ${hit.sectionHeading}`
        : unit,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: officialUrl,
    };

    const versionId = deterministicId("ver", workId, hit.startsOn ?? "current");
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: hit.startsOn ? `eCFR content from ${hit.startsOn}` : "eCFR current",
      publisher_version_id: null,
      enacted_date: null,
      published_date: null,
      effective_from: hit.startsOn,
      effective_to: hit.endsOn,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: hit.startsOn ? "day" : "unknown",
      temporal_uncertainty: ECFR_EDITORIAL_CAVEAT,
      status: hit.removed ? "repealed" : hit.endsOn ? "historical" : "in_force",
      status_source: "eCFR Search API v1 result metadata",
      history_mode: "current_only",
      is_latest_in_history: !hit.endsOn,
      supported_history_range: {
        from: null,
        to: null,
        complete: false,
        note: "Search hits are excerpts; fetch() resolves current full text from GovInfo bulk eCFR XML.",
      },
    };

    const renditionId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renditionId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: officialUrl,
      content_type: "application/json",
    };

    const text = hit.excerpt || hit.sectionHeading || unit;
    const fragment: Fragment = {
      fragment_id: deterministicId("frag", renditionId, "search-excerpt"),
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: hit.section ? `section-${hit.section}` : `part-${hit.part ?? "unknown"}`,
      parent_headings: [hit.titleHeading ?? `Title ${hit.title}`, hit.partHeading ?? "", hit.sectionHeading ?? ""].filter(Boolean),
      sequence_index: idx,
      original_text: text,
      normalized_text: normalizeLegalText(text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "ecfr_search_api_v1_excerpt",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: officialUrl,
      snapshot_hash: snapshot.sha256,
      text_authority: "publisher_summary",
    };

    return {
      work,
      version,
      rendition,
      fragment,
      snapshot,
      score: Math.max(0.5, scoreTextMatch(query, text, hit.sectionHeading ?? "")),
      snippet: makeSnippet(text),
      temporal_caveat: ECFR_SEARCH_EXCERPT_CAVEAT,
    };
  }

  public async search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult> {
    const warnings: string[] = [ECFR_SEARCH_EXCERPT_CAVEAT];
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);

    if (query.languages?.length && !query.languages.some((l) => l.toLowerCase().startsWith("en"))) {
      filtersUnsupported.push({ filter: "languages", value: query.languages, reason: "eCFR is published in English only." });
    }

    // Hierarchy filters parsed from the query text ("45 CFR Part 164 notice ...").
    const cite = parseCfrCitation(query.query);
    const textQuery =
      query.query
        .replace(/\b\d{1,2}\s*(?:C\.?\s*F\.?\s*R\.?|CFR)\s*(?:§+|part|sec(?:tion)?\.?)?\s*\d+[A-Za-z]?(?:\.\d+[A-Za-z0-9-]*)?/gi, " ")
        .replace(/\b(?:title\s*\d{1,2}|part\s*\d+[A-Za-z]?)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim() || query.query;
    const title = cite?.title ?? null;
    const part = cite?.part ?? null;
    if (title) filtersApplied.push(`hierarchy[title]=${title}`);
    if (part) filtersApplied.push(`hierarchy[part]=${part}`);
    if (query.as_of) filtersApplied.push(`date=${query.as_of}`);
    const page = query.cursor && /^\d+$/.test(query.cursor) ? Number(query.cursor) : 1;

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const url = buildEcfrSearchUrl({ query: textQuery, perPage: limit, page, title, part, date: query.as_of ?? null });
        const res = await this.liveGet(url, "application/json", this.options.timeoutMs ?? 15_000, signal);
        if (!res.ok) throw new Error(`HTTP ${res.status} (${res.blockReason ?? "unexpected status"})`);
        const parsed = parseEcfrSearchResponse(res.bodyText);
        const items: AdapterSearchItem[] = [];
        for (const [idx, hit] of parsed.hits.entries()) {
          const item = this.searchHitToItem(hit, res.snapshot, workspaceScope, query.query, idx);
          if (item) items.push(item);
        }
        const sectoral = items.map((i) => i.work.publisher_identifiers.sectoral_scope).find(Boolean);
        if (sectoral) warnings.push(`US sectoral privacy scope: ${sectoral}`);
        const hasMore = parsed.totalPages !== null && parsed.currentPage !== null && parsed.currentPage < parsed.totalPages;
        return {
          source_id: this.sourceId,
          items: items.slice(0, limit),
          next_cursor: hasMore ? String((parsed.currentPage ?? page) + 1) : null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (err instanceof EcfrComplianceError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        if (this.mode === "live") {
          warnings.push(`US_ECFR live search failed: ${msg}`);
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
        warnings.push(`Live US_ECFR search failed; fell back to embedded offline fixture (${msg}).`);
      }
    }

    warnings.push(FIXTURE_CAVEAT);
    const snapshot = embeddedSnapshot("search");
    const parsed = parseEcfrSearchResponse(US_ECFR_FIXTURE_SEARCH_JSON);
    const items: AdapterSearchItem[] = [];
    for (const [idx, hit] of parsed.hits.entries()) {
      if (title && hit.title !== title) continue;
      if (part && hit.part !== part) continue;
      const score = scoreTextMatch(textQuery, hit.excerpt, hit.sectionHeading ?? "", hit.partHeading ?? "", `${hit.title} CFR ${hit.section ?? ""}`, "HIPAA privacy");
      if (score <= 0) continue;
      const item = this.searchHitToItem(hit, snapshot, workspaceScope, query.query, idx);
      if (item) items.push({ ...item, score });
    }
    const sectoral = items.map((i) => i.work.publisher_identifiers.sectoral_scope).find(Boolean);
    if (sectoral) warnings.push(`US sectoral privacy scope: ${sectoral}`);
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

  private notFound(warnings: string[], fixtureBacked: boolean, snapshots: AcquisitionSnapshot[] = []): AdapterFetchResult {
    return {
      source_id: this.sourceId,
      found: false,
      work: null,
      version: null,
      renditions: [],
      fragments: [],
      snapshots,
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  private finishFetch(
    bundle: SectionBundle,
    snapshot: AcquisitionSnapshot,
    cite: CfrCitation,
    warnings: string[],
    fixtureBacked: boolean,
  ): AdapterFetchResult {
    let fragments = bundle.fragments;
    if (cite.paragraphPath.length > 0) {
      const prefix = `section-${cite.section}-${cite.paragraphPath.join("-")}`;
      fragments = fragments.filter((f) => f.anchor === prefix || f.anchor.startsWith(`${prefix}-`));
      if (fragments.length === 0) {
        warnings.push(
          `US_ECFR paragraph ${cite.title} CFR ${cite.section}(${cite.paragraphPath.join(")(")}) not found in the parsed section; no other paragraphs returned.`,
        );
        return this.notFound(warnings, fixtureBacked, [snapshot]);
      }
    }
    warnings.push(ECFR_EDITORIAL_CAVEAT);
    if (bundle.sectoralCaveat) warnings.push(`US sectoral privacy scope: ${bundle.sectoralCaveat}`);
    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.version,
      renditions: [bundle.rendition],
      fragments,
      snapshots: [snapshot],
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async fetch(request: AdapterFetchRequest, signal?: AbortSignal): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const pubId = (request.publisher_identifier ?? "").trim();

    if (/^https?:\/\//i.test(pubId) || pubId.startsWith("/")) {
      assertEcfrUrlAllowed(pubId);
    }

    let cite = parseCfrCitation(pubId);
    const fixtureWorkId = deterministicId("work", this.sourceId, "45 CFR 164.520");
    if (!cite && !pubId && request.work_id === fixtureWorkId) {
      cite = { title: "45", part: "164", section: "164.520", paragraphPath: [] };
    }
    if (request.anchor) {
      const trimmedAnchor = request.anchor.trim();
      if (cite?.section && /^(?:\([A-Za-z0-9]+\))+$/.test(trimmedAnchor)) {
        cite = {
          ...cite,
          paragraphPath: [...trimmedAnchor.matchAll(/\(([A-Za-z0-9]+)\)/g)].map((m) => m[1]!),
        };
      } else {
        const anchorCite = parseCfrCitation(
          `${cite?.title ?? "0"} CFR ${trimmedAnchor.replace(/^section-/i, "").replace(/-([A-Za-z0-9]+)/g, "($1)")}`,
        );
        if (cite && anchorCite?.section && (!cite.section || anchorCite.section === cite.section)) {
          cite = {
            ...cite,
            section: anchorCite.section,
            part: anchorCite.part,
            paragraphPath: anchorCite.paragraphPath,
          };
        }
      }
    }
    if (!cite?.section) {
      warnings.push(
        `US_ECFR fetch requires an explicit CFR section citation such as "45 CFR 164.520" (got "${pubId || request.work_id || ""}"); nothing was guessed.`,
      );
      return this.notFound(warnings, this.mode === "fixture");
    }

    const fixtureMatches = cite.title === "45" && cite.section === "164.520";

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        if (request.as_of) {
          warnings.push(
            `US_ECFR bulk eCFR XML is current_only; as_of=${request.as_of} is not resolved to point-in-time text (unsupported_history). Returning the current editorial compilation.`,
          );
        }
        const url = buildGovinfoEcfrBulkUrl(cite.title);
        const res = await this.liveGet(url, "application/xml, text/xml", Math.max(this.options.timeoutMs ?? 0, ECFR_BULK_TIMEOUT_MS), signal);
        if (!res.ok) throw new Error(`HTTP ${res.status} (${res.blockReason ?? "unexpected status"})`);
        const parsed = extractEcfrBulkSection(res.bodyText, cite.title, cite.section);
        if (!parsed) {
          warnings.push(
            `US_ECFR section ${cite.title} CFR § ${cite.section} was not found in GovInfo bulk eCFR XML for title ${cite.title}; search excerpts are not substituted for full text.`,
          );
          return this.notFound(warnings, false, [res.snapshot]);
        }
        const bundle = this.buildSectionBundle(parsed, res.snapshot, workspaceScope);
        return this.finishFetch(bundle, res.snapshot, cite, warnings, false);
      } catch (err) {
        if (err instanceof EcfrComplianceError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        if (this.mode === "live" || !fixtureMatches) {
          warnings.push(`US_ECFR live fetch failed: ${msg}`);
          return this.notFound(warnings, false);
        }
        warnings.push(`Live US_ECFR fetch failed; fell back to embedded offline fixture (${msg}).`);
      }
    }

    if (!fixtureMatches) {
      warnings.push(
        `US_ECFR fixture mode only bundles 45 CFR § 164.520; ${cite.title} CFR § ${cite.section} requires live mode.`,
      );
      return this.notFound(warnings, true);
    }
    if (request.as_of) {
      warnings.push(`US_ECFR is current_only; as_of=${request.as_of} is not resolved (unsupported_history).`);
    }
    warnings.push(FIXTURE_CAVEAT);
    const snapshot = embeddedSnapshot("section");
    const parsed = extractEcfrBulkSection(US_ECFR_FIXTURE_SECTION_XML, "45", "164.520")!;
    const bundle = this.buildSectionBundle(parsed, snapshot, workspaceScope);
    return this.finishFetch(bundle, snapshot, cite, warnings, true);
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: "Running in fixture mode over an embedded abridged 45 CFR § 164.520 excerpt.",
      };
    }
    try {
      const res = await this.liveGet(
        buildEcfrSearchUrl({ query: "privacy", perPage: 1 }),
        "application/json",
        this.options.timeoutMs ?? 15_000,
        signal,
      );
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live eCFR Search API returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live US_ECFR probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
