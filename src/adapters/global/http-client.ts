import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
  type ComplianceGateStatus,
  type SourceRecord,
  SourceCapabilityMatrixSchema,
  type WorkspaceScope,
} from "../../contracts/index.js";
import { deterministicId, sha256Hex } from "../../storage/database.js";
import { NORMALIZATION_VERSION, normalizeLegalText } from "../../storage/search-adapter.js";

export { deterministicId, sha256Hex, NORMALIZATION_VERSION, normalizeLegalText };

export const POLITE_USER_AGENT = "GlobalLegalMCP/0.1 (+read-only legal research)";
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export type AdapterMode = "fixture" | "live" | "hybrid";
export type FetchFn = typeof fetch;

export interface GlobalAdapterOptions {
  mode?: AdapterMode;
  fixturesDir?: string;
  registryPath?: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

export interface SnapshotFetchOptions {
  sourceId: string;
  method?: "GET" | "POST" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchFn?: FetchFn;
  rightsNote?: string;
  licenseUrl?: string | null;
  storageRef?: string;
}

export interface SnapshotFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  headers: Record<string, string>;
  bodyBytes: Buffer;
  bodyText: string;
  snapshot: AcquisitionSnapshot;
  elapsedMs: number;
  accessBlocked: boolean;
  blockReason: string | null;
}

const SECRET_HEADER_RE = /^(authorization|proxy-authorization|x-api-key|api-key|cookie|set-cookie)$/i;

/**
 * Redact sensitive headers before any diagnostic or warning output.
 */
export function redactHeadersForDiagnostics(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = SECRET_HEADER_RE.test(key) ? "[REDACTED]" : value;
  }
  return out;
}

/**
 * Redact secret query parameters (such as api_key or token) from URLs before recording or logging.
 */
export function redactUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of ["api_key", "apikey", "token", "access_token", "client_secret"]) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, "REDACTED");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/([?&](?:api_key|apikey|token|access_token|client_secret)=)[^&]+/gi, "$1REDACTED");
  }
}

function detectAccessBlock(
  status: number,
  headers: Record<string, string>,
  bodyPreview: string,
): { blocked: boolean; reason: string | null } {
  if (status === 401) {
    return { blocked: true, reason: `HTTP 401 Unauthorized (${headers["www-authenticate"] ?? "authentication required"})` };
  }
  if (status === 403) {
    if (headers["cf-mitigated"] === "challenge" || /cloudflare|cf-challenge/i.test(bodyPreview)) {
      return { blocked: true, reason: "HTTP 403 Cloudflare challenge (never bypassed)" };
    }
    return { blocked: true, reason: "HTTP 403 Forbidden (access restricted, never bypassed)" };
  }
  if (status === 202 && (headers["x-amzn-waf-action"] || /aws.*waf|challenge/i.test(bodyPreview))) {
    return { blocked: true, reason: "HTTP 202 AWS WAF challenge (never bypassed)" };
  }
  if (status === 429) {
    return { blocked: true, reason: "HTTP 429 Too Many Requests (polite rate limit reached)" };
  }
  return { blocked: false, reason: null };
}

/**
 * Polite, bounded HTTP fetch using Node 24 native fetch (or injected fetchFn).
 * - Always attaches GlobalLegalMCP polite User-Agent
 * - Cleanly combines per-request timeout with caller AbortSignal
 * - Computes real SHA-256 of raw response bytes into a validated AcquisitionSnapshot
 * - Never logs secret headers and never bypasses 401/403/WAF challenges
 */
export async function fetchWithSnapshot(
  url: string,
  options: SnapshotFetchOptions,
): Promise<SnapshotFetchResult> {
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const method = options.method ?? "GET";

  const reqHeaders: Record<string, string> = {
    "User-Agent": POLITE_USER_AGENT,
    Accept: "*/*",
    ...(options.headers ?? {}),
  };

  // Ensure User-Agent is present even if caller passed lowercase key or empty value
  if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "user-agent")) {
    reqHeaders["User-Agent"] = POLITE_USER_AGENT;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs} ms`));
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort(options.signal?.reason ?? new Error("Caller aborted request"));
  };

  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      controller.abort(options.signal.reason ?? new Error("Caller aborted request"));
    } else {
      options.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  const startedAt = Date.now();
  try {
    if (controller.signal.aborted) {
      throw controller.signal.reason ?? new Error("Caller aborted request");
    }
    const response = await fetchImpl(url, {
      method,
      headers: reqHeaders,
      body: options.body,
      signal: controller.signal,
    });

    const elapsedMs = Date.now() - startedAt;
    const arrayBuf = await response.arrayBuffer();
    const bodyBytes = Buffer.from(arrayBuf);
    const bodyText = bodyBytes.toString("utf8");
    const sha256 = sha256Hex(bodyBytes);
    const retrievedAt = new Date().toISOString();

    const safeSourceUrl = redactUrlSecrets(url);
    const safeFinalUrl = redactUrlSecrets(response.url || url);
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      responseHeaders[lower] = SECRET_HEADER_RE.test(lower) ? "[REDACTED]" : value;
    });

    const blockCheck = detectAccessBlock(response.status, responseHeaders, bodyText.slice(0, 1024));

    const snapshot = AcquisitionSnapshotSchema.parse({
      snapshot_id: deterministicId("snap", options.sourceId, safeFinalUrl, sha256),
      source_id: options.sourceId,
      source_url: safeSourceUrl,
      final_url: safeFinalUrl,
      retrieved_at: retrievedAt,
      http_status: response.status,
      content_type: contentType,
      byte_length: bodyBytes.byteLength,
      sha256,
      storage_ref: options.storageRef ?? `live://${options.sourceId}/${sha256.slice(0, 16)}`,
      fixture_backed: false,
      rights_note:
        options.rightsNote ??
        `Live read-only HTTP ${method} snapshot for ${options.sourceId} under polite User-Agent policy.`,
      license_url: options.licenseUrl ?? null,
    });

    return {
      ok: response.ok && !blockCheck.blocked,
      status: response.status,
      finalUrl: safeFinalUrl,
      contentType,
      headers: responseHeaders,
      bodyBytes,
      bodyText,
      snapshot,
      elapsedMs,
      accessBlocked: blockCheck.blocked,
      blockReason: blockCheck.reason,
    };
  } catch (err) {
    const safeUrl = redactUrlSecrets(url);
    if (timedOut) {
      throw new Error(`HTTP timeout after ${timeoutMs}ms fetching ${safeUrl}`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`HTTP fetch failed for ${safeUrl}: ${msg}`);
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onCallerAbort);
    }
  }
}

// ---------------------------------------------------------------------------
// Registry & Verified Global Fixture Loading Helpers
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolveRepoRoot(): string {
  const candidates = [
    path.resolve(__dirname, "../../.."),
    path.resolve(__dirname, "../../../.."),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, "data/registry/source_capability_matrix.json")) &&
      fs.existsSync(path.join(candidate, "data/fixtures/global/PROVENANCE.json"))
    ) {
      return candidate;
    }
  }
  return process.cwd();
}

const matrixCache = new Map<string, Map<string, SourceRecord>>();

export function loadSourceRecord(sourceId: string, registryPath?: string): SourceRecord {
  const resolvedPath =
    registryPath ??
    path.join(resolveRepoRoot(), "data/registry/source_capability_matrix.json");

  let byId = matrixCache.get(resolvedPath);
  if (!byId) {
    const raw = JSON.parse(fs.readFileSync(resolvedPath, "utf8")) as unknown;
    const parsed = SourceCapabilityMatrixSchema.parse(raw);
    byId = new Map<string, SourceRecord>();
    for (const src of parsed.sources) {
      byId.set(src.source_id, src);
    }
    matrixCache.set(resolvedPath, byId);
  }

  const record = byId.get(sourceId);
  if (!record) {
    throw new Error(`SourceRecord not found in capability matrix for source_id="${sourceId}"`);
  }
  return structuredClone(record);
}

interface GlobalProvenanceEntry {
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
  license_reuse_url?: string | null;
  observed_authority_scope?: string;
  compliance_notes?: string;
}

interface GlobalProvenanceManifest {
  fixtures: GlobalProvenanceEntry[];
}

const provenanceCache = new Map<string, Map<string, GlobalProvenanceEntry>>();

function loadProvenanceIndex(fixturesDir: string): Map<string, GlobalProvenanceEntry> {
  let index = provenanceCache.get(fixturesDir);
  if (!index) {
    index = new Map<string, GlobalProvenanceEntry>();
    const provPath = path.join(fixturesDir, "PROVENANCE.json");
    if (fs.existsSync(provPath)) {
      const parsed = JSON.parse(fs.readFileSync(provPath, "utf8")) as GlobalProvenanceManifest;
      for (const entry of parsed.fixtures ?? []) {
        index.set(entry.fixture_file, entry);
      }
    }
    provenanceCache.set(fixturesDir, index);
  }
  return index;
}

export interface LoadedGlobalFixture {
  filename: string;
  filePath: string;
  bytes: Buffer;
  text: string;
  snapshot: AcquisitionSnapshot;
  provenance: GlobalProvenanceEntry | null;
}

export function resolveGlobalFixturesDir(fixturesDir?: string): string {
  return fixturesDir ?? path.join(resolveRepoRoot(), "data/fixtures/global");
}

export function loadGlobalFixture(
  sourceId: string,
  filename: string,
  fixturesDir?: string,
): LoadedGlobalFixture {
  const dir = resolveGlobalFixturesDir(fixturesDir);
  const filePath = path.join(dir, filename);
  const bytes = fs.readFileSync(filePath);
  const actualSha = sha256Hex(bytes);
  const prov = loadProvenanceIndex(dir).get(filename) ?? null;

  if (prov && prov.sha256.toLowerCase() !== actualSha.toLowerCase()) {
    throw new Error(
      `Fixture SHA-256 mismatch for ${filename}: expected ${prov.sha256}, computed ${actualSha}`,
    );
  }

  const snapshot = AcquisitionSnapshotSchema.parse({
    snapshot_id: deterministicId("snap", sourceId, filename, actualSha),
    source_id: sourceId,
    source_url: prov?.source_url ?? `file://${filePath}`,
    final_url: prov?.final_url ?? `file://${filePath}`,
    retrieved_at: prov?.retrieval_timestamp_utc ?? "2026-12-19T16:30:00Z",
    http_status: prov?.http_status ?? 200,
    content_type: prov?.content_type ?? "application/octet-stream",
    byte_length: bytes.byteLength,
    sha256: actualSha,
    storage_ref: prov?.relative_path ?? `data/fixtures/global/${filename}`,
    fixture_backed: true,
    rights_note:
      prov?.compliance_notes ??
      prov?.observed_authority_scope ??
      `Verified Phase 0 fixture for ${sourceId}`,
    license_url: prov?.license_reuse_url ?? null,
  });

  return {
    filename,
    filePath,
    bytes,
    text: bytes.toString("utf8"),
    snapshot,
    provenance: prov,
  };
}

export function buildDefaultComplianceGate(
  record: SourceRecord,
  overrides: Partial<ComplianceGateStatus> = {},
): ComplianceGateStatus {
  const gate = record.operational_ingestion_gate;
  const openGate =
    gate === "permitted_open" ||
    gate === "permitted_with_polite_rate_limiting_and_attribution" ||
    gate === "permitted_with_attribution_and_editorial_rights_separation";

  return {
    source_id: record.source_id,
    gate,
    live_requests_allowed: overrides.live_requests_allowed ?? openGate,
    fixture_fallback_allowed: overrides.fixture_fallback_allowed ?? record.fixture_refs.length > 0,
    auth_configured: overrides.auth_configured ?? record.capabilities.authentication === "none",
    robots_txt_compliant: overrides.robots_txt_compliant ?? gate !== "restricted_by_robots_txt",
    reason:
      overrides.reason ??
      `${record.source_id} operational gate is "${gate}" (${record.capabilities.rights.robots_txt_policy}).`,
  };
}

// ---------------------------------------------------------------------------
// Pure-Node XML / HTML / ZIP / Text Scoring Utilities
// ---------------------------------------------------------------------------

export function decodeXmlEntities(text: string): string {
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

export function stripXmlTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?)\]}])/g, "$1")
    .trim();
}

export function makeSnippet(text: string, maxLength: number = 280): string {
  const cleaned = normalizeLegalText(text);
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

export function scoreTextMatch(query: string, ...haystacks: string[]): number {
  const qNorm = normalizeLegalText(query).toLowerCase();
  if (!qNorm) return 1.0;

  const combined = normalizeLegalText(haystacks.join(" ")).toLowerCase();
  if (!combined) return 0;

  if (combined.includes(qNorm)) {
    return 1.0;
  }

  const terms = qNorm
    .split(/[\s,;:()[\]"'`/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || /[\u3040-\u9FFF]/.test(t));

  if (terms.length === 0) return 0;

  let matched = 0;
  for (const term of terms) {
    if (combined.includes(term)) {
      matched++;
    }
  }
  return matched / terms.length;
}

export function resolveWorkspaceScope(scope?: WorkspaceScope): WorkspaceScope {
  return scope ?? "public";
}

export function isValidIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Pure-Node ZIP member extractor (supports stored method 0 and deflate method 8).
 * Used for German Gesetze im Internet live xml.zip packages without third-party dependencies.
 */
export function extractFirstXmlFromZip(zipBuffer: Buffer): { name: string; xml: string } {
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdOffset = zipBuffer.lastIndexOf(eocdSig);
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End of Central Directory signature not found");
  }
  const cdEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  let off = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    const method = zipBuffer.readUInt16LE(off + 10);
    const compSize = zipBuffer.readUInt32LE(off + 20);
    const nameLen = zipBuffer.readUInt16LE(off + 28);
    const extraLen = zipBuffer.readUInt16LE(off + 30);
    const commentLen = zipBuffer.readUInt16LE(off + 32);
    const lfhOffset = zipBuffer.readUInt32LE(off + 42);
    const name = zipBuffer.subarray(off + 46, off + 46 + nameLen).toString("utf8");

    if (name.toLowerCase().endsWith(".xml")) {
      const lNameLen = zipBuffer.readUInt16LE(lfhOffset + 26);
      const lExtraLen = zipBuffer.readUInt16LE(lfhOffset + 28);
      const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
      const comp = zipBuffer.subarray(dataStart, dataStart + compSize);
      const uncompressed = method === 8 ? zlib.inflateRawSync(comp) : comp;
      return { name, xml: uncompressed.toString("utf8") };
    }
    off += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error("No .xml member found in ZIP archive");
}

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

/**
 * Parse human dates like "23 May 1969", "27 Jun 2001", "9 April 1949" into ISO YYYY-MM-DD.
 */
export function parseHumanDateToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  if (isoMatch?.[1]) return isoMatch[1];

  const dmyMatch = /\b(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\b/.exec(raw);
  if (dmyMatch?.[1] && dmyMatch[2] && dmyMatch[3]) {
    const month = MONTH_MAP[dmyMatch[2].toLowerCase()];
    if (month) {
      return `${dmyMatch[3]}-${month}-${dmyMatch[1].padStart(2, "0")}`;
    }
  }
  return null;
}
