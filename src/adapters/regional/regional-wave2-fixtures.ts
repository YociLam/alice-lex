import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type FetchFn,
  type SnapshotFetchOptions,
  type SnapshotFetchResult,
  NORMALIZATION_VERSION,
  POLITE_USER_AGENT,
  buildDefaultComplianceGate,
  deterministicId,
  fetchWithSnapshot,
  isValidIsoDate,
  makeSnippet,
  normalizeLegalText,
  parseHumanDateToIso,
  resolveRepoRoot,
  resolveWorkspaceScope,
  scoreTextMatch,
  sha256Hex,
} from "../global/http-client.js";
import {
  type CommonFilterOutcome,
  type FragmentInput,
  type RegionalAdapterOptions,
  type SleepFn,
  type UnsupportedFilter,
  PolitePacer,
  abortableSleep,
  applyCommonFilters,
  buildFragment,
  emptySearchResult,
  errorMessage,
  filterFragmentsByAnchor,
  hostOf,
  isCallerAbort,
  isoDateOnly,
  normalizeAnchor,
  notFoundFetchResult,
  resolveMode,
  sanitizeSnapshotUrls,
} from "./regional-fixtures.js";

// Re-export shared HTTP and pacing primitives (never re-exporting loadSourceRecord,
// because Wave 2 adapters construct their SourceRecord directly from validated T120 constants).
export {
  NORMALIZATION_VERSION,
  POLITE_USER_AGENT,
  PolitePacer,
  abortableSleep,
  applyCommonFilters,
  buildDefaultComplianceGate,
  buildFragment,
  deterministicId,
  emptySearchResult,
  errorMessage,
  fetchWithSnapshot,
  filterFragmentsByAnchor,
  hostOf,
  isCallerAbort,
  isValidIsoDate,
  isoDateOnly,
  makeSnippet,
  normalizeAnchor,
  normalizeLegalText,
  notFoundFetchResult,
  parseHumanDateToIso,
  resolveMode,
  resolveRepoRoot,
  resolveWorkspaceScope,
  sanitizeSnapshotUrls,
  scoreTextMatch,
  sha256Hex,
};
export type {
  AdapterMode,
  CommonFilterOutcome,
  FetchFn,
  FragmentInput,
  RegionalAdapterOptions,
  SleepFn,
  SnapshotFetchOptions,
  SnapshotFetchResult,
  UnsupportedFilter,
};

export const REGIONAL_WAVE2_FIXTURES_RELATIVE_DIR = "data/fixtures/regional-wave2";

/**
 * Options shared by every Regional Wave 2 adapter.
 * - `mode` defaults to `"fixture"` (deterministic, offline).
 * - `regionalWave2FixturesDir` overrides `data/fixtures/regional-wave2/` (useful for tamper tests).
 * - `crawlDelayMs`, `sleepFn`, and `now` are injectable so pacing can be asserted without waiting.
 */
export interface RegionalWave2AdapterOptions extends RegionalAdapterOptions {
  regionalWave2FixturesDir?: string;
}

// ---------------------------------------------------------------------------
// Compliance guard & AbortSignal helpers
// ---------------------------------------------------------------------------

/**
 * Dedicated error thrown when a hard compliance boundary (robots.txt Disallow,
 * TLS certificate mismatch host, anti-bot challenge host, or closed/AI-restricted host)
 * blocks a URL BEFORE any outbound `fetch` call. Never swallowed by hybrid fallbacks.
 */
export class ComplianceGuardError extends Error {
  public readonly sourceId: string;
  public readonly blockedUrl: string;

  constructor(sourceId: string, blockedUrl: string, message: string) {
    super(message);
    this.name = "ComplianceGuardError";
    this.sourceId = sourceId;
    this.blockedUrl = blockedUrl;
  }
}

/**
 * Immediately reject if the caller's AbortSignal is already aborted,
 * preventing any file I/O, timer allocation, or outbound network call.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) {
      throw reason;
    }
    throw new Error(reason !== undefined ? String(reason) : "Operation aborted by caller");
  }
}

/** Extract all http/https URLs embedded inside a free-text query or identifier string. */
export function extractHttpUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>)\]]+/gi);
  return matches ? [...matches] : [];
}

// ---------------------------------------------------------------------------
// Charset-aware decoding & Latin/Spanish HTML entity helpers
// ---------------------------------------------------------------------------

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  copy: "©",
  reg: "®",
  deg: "°",
  ordm: "º",
  ordf: "ª",
  iexcl: "¡",
  iquest: "¿",
  mdash: "—",
  ndash: "–",
  laquo: "«",
  raquo: "»",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  hellip: "…",
  rarr: "→",
  larr: "←",
  sect: "§",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ntilde: "ñ",
  uuml: "ü",
  ccedil: "ç",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Oacute: "Ó",
  Uacute: "Ú",
  Ntilde: "Ñ",
  Uuml: "Ü",
  Ccedil: "Ç",
};

/**
 * Decode common HTML named entities (including Spanish accented letters and legal punctuation)
 * as well as decimal and hexadecimal numeric character references.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const cp = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (body.startsWith("#")) {
      const cp = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return NAMED_HTML_ENTITIES[body] ?? full;
  });
}

/**
 * Strip `<script>`, `<style>`, HTML comments, and HTML tags, decode HTML entities,
 * and normalize runs of whitespace while preserving legal punctuation cleanly.
 */
export function stripHtmlTags(html: string): string {
  const withoutBlocks = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ");
  return decodeHtmlEntities(withoutBlocks.replace(/<[^>]+>/g, " "))
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?)\]}])/g, "$1")
    .trim();
}

function normalizeCharsetLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
  if (!lower) return null;
  if (lower === "utf8" || lower === "utf-8") return "utf-8";
  if (
    lower === "iso-8859-1" ||
    lower === "iso8859-1" ||
    lower === "iso_8859-1" ||
    lower === "latin1" ||
    lower === "latin-1" ||
    lower === "windows-1252" ||
    lower === "cp1252" ||
    lower === "win1252" ||
    lower === "ansi"
  ) {
    // Per WHATWG Encoding Standard, windows-1252 is the superseding decoder for iso-8859-1/latin1
    // in HTML, mapping 0xA0-0xFF identically to ISO-8859-1 while decoding 0x80-0x9F punctuation.
    return "windows-1252";
  }
  return lower;
}

/**
 * Decode raw HTTP/fixture bytes honoring Content-Type charset, HTML `<meta charset>` hints,
 * or a caller-supplied fallback charset (e.g. `"iso-8859-1"` or `"windows-1252"`).
 */
export function decodeBytesWithCharset(
  bytes: Buffer,
  contentType?: string | null,
  fallbackCharset: string = "utf-8",
): string {
  const ctMatch = contentType ? /charset\s*=\s*([^\s;]+)/i.exec(contentType) : null;
  let charset = normalizeCharsetLabel(ctMatch?.[1]);

  if (!charset) {
    const headLatin1 = bytes.subarray(0, Math.min(bytes.byteLength, 2048)).toString("latin1");
    const metaCharset =
      /<meta\b[^>]*\bcharset\s*=\s*["']?([A-Za-z0-9._-]+)["']?/i.exec(headLatin1)?.[1] ??
      /<meta\b[^>]*http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset=([A-Za-z0-9._-]+)/i.exec(
        headLatin1,
      )?.[1];
    charset = normalizeCharsetLabel(metaCharset);
  }

  const label = charset ?? normalizeCharsetLabel(fallbackCharset) ?? "utf-8";
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return bytes.toString(label === "windows-1252" ? "latin1" : "utf8");
  }
}

// ---------------------------------------------------------------------------
// Verified Regional Wave 2 fixture loading (exact byte_size + SHA-256)
// ---------------------------------------------------------------------------

export interface RegionalWave2ProvenanceEntry {
  fixture_file: string;
  relative_path: string;
  source_id: string;
  source_url: string;
  final_url: string;
  retrieval_timestamp_utc: string;
  http_status: number | null;
  content_type: string;
  byte_size: number;
  sha256: string;
  extraction_method?: string;
  truncated?: boolean;
  raw_payload_byte_length?: number;
  raw_payload_sha256?: string;
  license_reuse_url?: string | null;
  observed_authority_scope?: string;
  derivation_note?: string;
  compliance_notes?: string;
  license_note?: string;
}

export interface RegionalWave2ProvenanceManifest {
  schema_version: string;
  task_id: string;
  generated_utc?: string;
  user_agent?: string;
  compliance_statement?: string;
  fixture_count: number;
  sources_with_fixtures: string[];
  fixtures: RegionalWave2ProvenanceEntry[];
}

export interface LoadedRegionalWave2Fixture {
  filename: string;
  filePath: string;
  bytes: Buffer;
  text: string;
  /** Parsed JSON body when the fixture is JSON; null for HTML/text fixtures. */
  json: unknown;
  snapshot: AcquisitionSnapshot;
  provenance: RegionalWave2ProvenanceEntry;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveWave2RepoRoot(repoRoot?: string): string {
  if (repoRoot) return repoRoot;
  const candidates = [
    path.resolve(__dirname, "../../.."),
    path.resolve(__dirname, "../../../.."),
    process.cwd(),
    resolveRepoRoot(),
  ];
  for (const candidate of candidates) {
    if (
      fs.existsSync(
        path.join(candidate, REGIONAL_WAVE2_FIXTURES_RELATIVE_DIR, "PROVENANCE.json"),
      )
    ) {
      return candidate;
    }
  }
  return process.cwd();
}

export function resolveRegionalWave2FixturesDir(
  repoRoot?: string,
  override?: string,
): string {
  if (override) return override;
  return path.join(resolveWave2RepoRoot(repoRoot), REGIONAL_WAVE2_FIXTURES_RELATIVE_DIR);
}

/**
 * Load and validate `data/fixtures/regional-wave2/PROVENANCE.json`.
 * Never uses stale cached manifests when pointed at a custom directory.
 */
export function loadRegionalWave2Provenance(
  repoRoot?: string,
  fixturesDirOverride?: string,
): RegionalWave2ProvenanceManifest {
  const dir = resolveRegionalWave2FixturesDir(repoRoot, fixturesDirOverride);
  const provPath = path.join(dir, "PROVENANCE.json");
  if (!fs.existsSync(provPath)) {
    throw new Error(`Regional Wave 2 PROVENANCE.json not found at ${provPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(provPath, "utf8")) as RegionalWave2ProvenanceManifest;
  if (!Array.isArray(parsed.fixtures)) {
    throw new Error(`Regional Wave 2 PROVENANCE.json at ${provPath} has no fixtures[] array`);
  }
  return parsed;
}

function isJsonFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith(".json");
}

/**
 * Load a Regional Wave 2 fixture from `data/fixtures/regional-wave2/`, verifying that
 * the on-disk bytes match `PROVENANCE.json` EXACTLY (`byte_size` AND `sha256`).
 * Any mismatch, or any fixture unlisted in `PROVENANCE.json`, throws immediately.
 */
export function loadRegionalWave2Fixture(
  filename: string,
  repoRoot?: string,
  fixturesDirOverride?: string,
): LoadedRegionalWave2Fixture {
  const dir = resolveRegionalWave2FixturesDir(repoRoot, fixturesDirOverride);
  const manifest = loadRegionalWave2Provenance(repoRoot, fixturesDirOverride);
  const provenance = manifest.fixtures.find((f) => f.fixture_file === filename);
  if (!provenance) {
    throw new Error(
      `Regional Wave 2 fixture "${filename}" is not listed in PROVENANCE.json; refusing to load unverified bytes.`,
    );
  }

  const filePath = path.join(dir, filename);
  const bytes = fs.readFileSync(filePath);
  if (bytes.byteLength !== provenance.byte_size) {
    throw new Error(
      `Regional Wave 2 fixture byte_size mismatch for ${filename}: expected ${provenance.byte_size}, found ${bytes.byteLength}`,
    );
  }

  const actualSha = sha256Hex(bytes);
  if (actualSha.toLowerCase() !== provenance.sha256.toLowerCase()) {
    throw new Error(
      `Regional Wave 2 fixture SHA-256 mismatch for ${filename}: expected ${provenance.sha256}, computed ${actualSha}`,
    );
  }

  const isJson = isJsonFilename(filename);
  const text = isJson
    ? bytes.toString("utf8")
    : decodeBytesWithCharset(bytes, provenance.content_type, "utf-8");
  const json: unknown = isJson ? JSON.parse(text) : null;

  const rightsParts = [
    provenance.observed_authority_scope,
    provenance.compliance_notes,
    provenance.license_note,
    provenance.derivation_note,
  ].filter((p): p is string => typeof p === "string" && p.length > 0);

  const snapshot = AcquisitionSnapshotSchema.parse({
    snapshot_id: deterministicId("snap", provenance.source_id, filename, actualSha),
    source_id: provenance.source_id,
    source_url: provenance.source_url,
    final_url: provenance.final_url,
    retrieved_at: provenance.retrieval_timestamp_utc,
    http_status: provenance.http_status,
    content_type: provenance.content_type,
    byte_length: bytes.byteLength,
    sha256: actualSha,
    storage_ref: provenance.relative_path,
    fixture_backed: true,
    rights_note:
      rightsParts.length > 0
        ? rightsParts.join(" ")
        : `Verified T120 Regional Wave 2 fixture for ${provenance.source_id}.`,
    license_url: provenance.license_reuse_url ?? null,
  });

  return { filename, filePath, bytes, text, json, snapshot, provenance };
}

export interface RegionalWave2FixtureVerification {
  fixture_file: string;
  source_id: string;
  byte_size: number;
  sha256: string;
  verified: boolean;
  error: string | null;
}

/**
 * Verify every fixture listed in `data/fixtures/regional-wave2/PROVENANCE.json`
 * for exact `byte_size` and `sha256` match.
 */
export function verifyAllRegionalWave2Fixtures(
  repoRoot?: string,
  fixturesDirOverride?: string,
): RegionalWave2FixtureVerification[] {
  const manifest = loadRegionalWave2Provenance(repoRoot, fixturesDirOverride);
  return manifest.fixtures.map((entry) => {
    try {
      const fix = loadRegionalWave2Fixture(entry.fixture_file, repoRoot, fixturesDirOverride);
      return {
        fixture_file: entry.fixture_file,
        source_id: entry.source_id,
        byte_size: fix.bytes.byteLength,
        sha256: fix.snapshot.sha256,
        verified: true,
        error: null,
      };
    } catch (err) {
      return {
        fixture_file: entry.fixture_file,
        source_id: entry.source_id,
        byte_size: entry.byte_size,
        sha256: entry.sha256,
        verified: false,
        error: errorMessage(err),
      };
    }
  });
}
