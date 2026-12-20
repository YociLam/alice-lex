import { type KeyObject, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ContentAddressedTextObject,
  ContentAddressedTextObjectSchema,
  type CorpusManifest,
  type CorpusManifestPayload,
  CorpusManifestPayloadSchema,
  CorpusManifestSchema,
  type CorpusPackRef,
  type CorpusStatus,
  CorpusStatusSchema,
  type CorpusTrustMode,
  CorpusTrustModeSchema,
  type LightweightIndexPayload,
  LightweightIndexPayloadSchema,
  type LruCacheStats,
  type OfflinePackPayload,
  OfflinePackPayloadSchema,
  SUPPORTED_MANIFEST_SCHEMA_MAJOR,
  type StorageMode,
  StorageModeSchema,
  type WorkspaceScope,
} from "../contracts/index.js";
import {
  type CorpusSyncStateRow,
  type LegalDatabase,
  canonicalJsonStringify,
  sha256Hex,
} from "./database.js";
import {
  type SqliteDualFtsSearchAdapter,
  normalizeLegalText,
} from "./search-adapter.js";

// ---------------------------------------------------------------------------
// Dedicated Corpus Error Hierarchy
// ---------------------------------------------------------------------------

export class CorpusIntegrityError extends Error {
  public readonly code = "CORPUS_INTEGRITY_ERROR" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusIntegrityError";
  }
}

export class CorpusSchemaIncompatibleError extends Error {
  public readonly code = "CORPUS_SCHEMA_INCOMPATIBLE" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusSchemaIncompatibleError";
  }
}

export class CorpusEpochConflictError extends Error {
  public readonly code = "CORPUS_EPOCH_CONFLICT" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusEpochConflictError";
  }
}

export class CorpusDowngradeError extends Error {
  public readonly code = "CORPUS_DOWNGRADE_REJECTED" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusDowngradeError";
  }
}

export class CorpusOfflineError extends Error {
  public readonly code = "CORPUS_OFFLINE_UNAVAILABLE" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusOfflineError";
  }
}

export class CorpusOriginError extends Error {
  public readonly code = "CORPUS_ORIGIN_ERROR" as const;
  constructor(message: string) {
    super(message);
    this.name = "CorpusOriginError";
  }
}

// ---------------------------------------------------------------------------
// Canonical Manifest Hashing, Ed25519 Verification & Semver Helpers
// ---------------------------------------------------------------------------

export function extractManifestPayload(
  manifest: CorpusManifestPayload | CorpusManifest,
): CorpusManifestPayload {
  return CorpusManifestPayloadSchema.parse({
    manifest_schema_version: manifest.manifest_schema_version,
    min_mcp_version: manifest.min_mcp_version,
    corpus_release: manifest.corpus_release,
    corpus_epoch: manifest.corpus_epoch,
    generated_utc: manifest.generated_utc,
    origin_id: manifest.origin_id,
    ...(manifest.key_id !== undefined ? { key_id: manifest.key_id } : {}),
    index: manifest.index,
    packs: manifest.packs,
    stats: manifest.stats,
  });
}

export function computeManifestPayloadBytes(
  manifest: CorpusManifestPayload | CorpusManifest,
): Buffer {
  const payload = extractManifestPayload(manifest);
  return Buffer.from(canonicalJsonStringify(payload), "utf8");
}

export function computeManifestSha256(
  manifest: CorpusManifestPayload | CorpusManifest,
): string {
  return sha256Hex(computeManifestPayloadBytes(manifest));
}

export function signCorpusManifest(
  manifestPayload: CorpusManifestPayload,
  privateKeyPem: string | KeyObject,
): { manifest_sha256: string; signature: string } {
  const payloadBytes = computeManifestPayloadBytes(manifestPayload);
  const manifest_sha256 = sha256Hex(payloadBytes);
  const signature = cryptoSign(null, payloadBytes, privateKeyPem).toString("base64url");
  return { manifest_sha256, signature };
}

export function verifyCorpusManifestSignature(
  manifest: CorpusManifest,
  publicKeyPem: string | KeyObject,
): boolean {
  if (!manifest.signature) return false;
  try {
    const payloadBytes = computeManifestPayloadBytes(manifest);
    const sigBytes = Buffer.from(manifest.signature, "base64url");
    return cryptoVerify(null, payloadBytes, publicKeyPem, sigBytes);
  } catch {
    return false;
  }
}

export function buildContentAddressedObjectPath(contentSha256: string): string {
  const hex = contentSha256.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hex)) {
    throw new CorpusIntegrityError(`Invalid SHA-256 hex digest: "${contentSha256}"`);
  }
  return `objects/sha256/${hex.slice(0, 2)}/${hex}.json`;
}

export function parseSemverTuple(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match || !match[1] || !match[2] || !match[3]) {
    throw new CorpusSchemaIncompatibleError(`Invalid semver string: "${version}"`);
  }
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverTuple(a);
  const [bMaj, bMin, bPat] = parseSemverTuple(b);
  if (aMaj !== bMaj) return aMaj - bMaj;
  if (aMin !== bMin) return aMin - bMin;
  return aPat - bPat;
}

// ---------------------------------------------------------------------------
// Strict Relative Path Guard & Safe Origin Resolution (https / http / file)
// ---------------------------------------------------------------------------

export function assertSafeRelativeAssetPath(relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed) {
    throw new CorpusOriginError("Asset path must be non-empty.");
  }
  if (trimmed.includes("\0") || trimmed.includes("\\")) {
    throw new CorpusOriginError(`Unsafe asset path rejected: "${relativePath}"`);
  }
  if (trimmed.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw new CorpusOriginError(
      `Absolute or scheme-prefixed asset path rejected: "${relativePath}"`,
    );
  }
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    throw new CorpusOriginError(`Malformed percent-encoding in asset path: "${relativePath}"`);
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.startsWith("/")) {
    throw new CorpusOriginError(`Unsafe encoded asset path rejected: "${relativePath}"`);
  }
  const segments = decoded.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === "." || seg === "") {
      throw new CorpusOriginError(
        `Path traversal or empty segment rejected in asset path: "${relativePath}"`,
      );
    }
  }
  return trimmed;
}

function normalizeOriginBaseUrl(baseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new CorpusOriginError(`Invalid corpus baseUrl: "${baseUrl}"`);
  }
  if (
    parsed.protocol !== "https:" &&
    parsed.protocol !== "http:" &&
    parsed.protocol !== "file:"
  ) {
    throw new CorpusOriginError(
      `Unsupported corpus origin protocol "${parsed.protocol}"; expected https:, http:, or file:.`,
    );
  }
  if (!parsed.pathname.endsWith("/")) {
    parsed.pathname = `${parsed.pathname}/`;
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Bounded Deterministic LRU Text Cache (256 entries / 16 MiB defaults)
// ---------------------------------------------------------------------------

interface LruEntry {
  text: string;
  byteLength: number;
  contentSha256: string;
}

export interface BoundedLruTextCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

export class BoundedLruTextCache {
  public readonly maxEntries: number;
  public readonly maxBytes: number;
  private readonly store = new Map<string, LruEntry>();
  private currentBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options?: BoundedLruTextCacheOptions) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? 256);
    this.maxBytes = Math.max(1, options?.maxBytes ?? 16 * 1024 * 1024);
  }

  public get(key: string): { text: string; byteLength: number; contentSha256: string } | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    // Refresh recency (move to MRU tail)
    this.store.delete(key);
    this.store.set(key, entry);
    return { ...entry };
  }

  public set(key: string, text: string, contentSha256: string): boolean {
    const byteLength = Buffer.byteLength(text, "utf8");
    // Delete existing key first if updating
    const existing = this.store.get(key);
    if (existing) {
      this.currentBytes -= existing.byteLength;
      this.store.delete(key);
    }

    // Refuse caching an item larger than total maxBytes ceiling
    if (byteLength > this.maxBytes) {
      return false;
    }

    // Evict deterministic oldest entries until both count and byte ceilings fit
    while (
      this.store.size >= this.maxEntries ||
      this.currentBytes + byteLength > this.maxBytes
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldest) {
        this.currentBytes -= oldest.byteLength;
      }
      this.evictions += 1;
    }

    this.store.set(key, { text, byteLength, contentSha256 });
    this.currentBytes += byteLength;
    return true;
  }

  public delete(key: string): boolean {
    const existing = this.store.get(key);
    if (!existing) return false;
    this.store.delete(key);
    this.currentBytes -= existing.byteLength;
    return true;
  }

  public clear(): void {
    this.store.clear();
    this.currentBytes = 0;
  }

  public getStats(): LruCacheStats {
    return {
      entries: this.store.size,
      max_entries: this.maxEntries,
      bytes: this.currentBytes,
      max_bytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}

// ---------------------------------------------------------------------------
// OnlineCorpusClient — 4-Axis Version Governance & Atomic Pack Management
// ---------------------------------------------------------------------------

export interface CorpusEpochChangeEvent {
  previousEpoch: number;
  newEpoch: number;
  newRelease: string;
  changedWorkIds: string[];
  changedFragmentIds: string[];
  removedFragmentIds: string[];
  syncedAt: string;
}

export interface OnlineCorpusClientOptions {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
  baseUrl?: string | null;
  storageMode?: StorageMode;
  trustMode?: CorpusTrustMode;
  publicKeyPem?: string | KeyObject | null;
  clientMcpVersion?: string;
  fetchFn?: typeof fetch;
  clock?: () => Date;
  lruMaxEntries?: number;
  lruMaxBytes?: number;
  requestTimeoutMs?: number;
  hybridCacheTtlMs?: number;
  onEpochChanged?: (event: CorpusEpochChangeEvent) => void;
}

export interface VerifyManifestOptions {
  allowDowngrade?: boolean;
  skipStateCheck?: boolean;
  signal?: AbortSignal;
}

export interface VerifiedManifestResult {
  manifest: CorpusManifest;
  signatureVerified: boolean;
  rawBytes: Buffer;
}

export interface CheckUpdatesResult {
  updateAvailable: boolean;
  currentEpoch: number;
  currentRelease: string | null;
  remoteEpoch: number;
  remoteRelease: string;
  remoteManifestSha256: string;
  signatureVerified: boolean;
  checkedAt: string;
}

export interface SyncLightweightIndexResult {
  corpus_release: string;
  corpus_epoch: number;
  high_water_epoch: number;
  manifest_sha256: string;
  index_sha256: string;
  signature_verified: boolean;
  fragments_synced: number;
  preserved_local_fragments: number;
  changed_fragments: number;
  packs_marked_needs_refresh: string[];
  generation: number;
}

export interface HydratedFragmentText {
  fragment_id: string;
  original_text: string;
  content_sha256: string;
  byte_length: number;
  source: "local_sqlite" | "lru_cache" | "remote_object";
}

export interface DownloadOfflinePacksOptions {
  packs?: "all" | string[];
  jurisdictions?: string[];
  allowDowngrade?: boolean;
  signal?: AbortSignal;
}

export interface DownloadOfflinePacksResult {
  corpus_release: string;
  corpus_epoch: number;
  downloaded_packs: string[];
  skipped_packs: string[];
  fragments_materialized: number;
  total_bytes_downloaded: number;
  signature_verified: boolean;
}

export interface PruneOfflinePacksOptions {
  packs?: "all" | string[];
  vacuum?: boolean;
}

export interface PruneOfflinePacksResult {
  pruned_packs: string[];
  fragments_cleared: number;
  fragments_retained_by_other_packs: number;
  vacuumed: boolean;
}

export class OnlineCorpusClient {
  public readonly db: LegalDatabase;
  public readonly searchAdapter: SqliteDualFtsSearchAdapter;
  public readonly lruCache: BoundedLruTextCache;
  private baseUrl: URL | null;
  private storageMode: StorageMode;
  private readonly trustMode: CorpusTrustMode;
  private readonly publicKeyPem: string | KeyObject | null;
  private readonly clientMcpVersion: string;
  private readonly fetchFn: typeof fetch;
  private readonly clock: () => Date;
  private readonly requestTimeoutMs: number;
  private readonly hybridCacheTtlMs: number;
  private readonly onEpochChanged?: (event: CorpusEpochChangeEvent) => void;

  constructor(options: OnlineCorpusClientOptions) {
    this.db = options.db;
    this.searchAdapter = options.searchAdapter;
    this.baseUrl = options.baseUrl ? normalizeOriginBaseUrl(options.baseUrl) : null;
    this.storageMode = StorageModeSchema.parse(
      options.storageMode ?? "online_lightweight",
    );
    this.trustMode = CorpusTrustModeSchema.parse(
      options.trustMode ?? "ed25519_optional",
    );
    this.publicKeyPem = options.publicKeyPem ?? null;
    this.clientMcpVersion = options.clientMcpVersion ?? "0.2.0";
    this.fetchFn = options.fetchFn ?? fetch;
    this.clock = options.clock ?? (() => new Date());
    this.requestTimeoutMs = Math.max(250, options.requestTimeoutMs ?? 15_000);
    this.hybridCacheTtlMs = Math.max(
      1_000,
      options.hybridCacheTtlMs ?? 24 * 60 * 60 * 1000,
    );
    this.onEpochChanged = options.onEpochChanged;
    this.lruCache = new BoundedLruTextCache({
      maxEntries: options.lruMaxEntries ?? 256,
      maxBytes: options.lruMaxBytes ?? 16 * 1024 * 1024,
    });
  }

  public setStorageMode(mode: StorageMode): void {
    this.storageMode = StorageModeSchema.parse(mode);
  }

  public getStorageMode(): StorageMode {
    return this.storageMode;
  }

  public setBaseUrl(baseUrl: string | null): void {
    this.baseUrl = baseUrl ? normalizeOriginBaseUrl(baseUrl) : null;
  }

  private getEffectiveBaseUrl(): URL {
    if (this.baseUrl) return this.baseUrl;
    const state = this.db.getCorpusSyncState();
    if (state?.corpus_base_url) {
      return normalizeOriginBaseUrl(state.corpus_base_url);
    }
    throw new CorpusOriginError(
      "No corpus baseUrl configured on OnlineCorpusClient or in corpus_sync_state.",
    );
  }

  private getOriginCacheKey(): string {
    if (this.baseUrl) return this.baseUrl.href;
    const state = this.db.getCorpusSyncState();
    return state?.origin_id ?? state?.corpus_base_url ?? "local";
  }

  /**
   * Fetches raw bytes from https://, http://, or file:// origin with strict
   * path-traversal and same-origin enforcement.
   */
  public async fetchAssetBytes(
    relativePath: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    if (this.storageMode === "offline_downloaded") {
      throw new CorpusOfflineError(
        `Remote fetch blocked in offline_downloaded mode for "${relativePath}".`,
      );
    }

    const safeRelPath = assertSafeRelativeAssetPath(relativePath);
    const originBase = this.getEffectiveBaseUrl();

    if (originBase.protocol === "file:") {
      const rootDir = path.resolve(fileURLToPath(originBase));
      const candidatePath = path.resolve(rootDir, safeRelPath);
      if (
        candidatePath !== rootDir &&
        !candidatePath.startsWith(rootDir + path.sep)
      ) {
        throw new CorpusOriginError(
          `Path traversal blocked for file:// origin: "${relativePath}"`,
        );
      }
      let realRoot = rootDir;
      try {
        realRoot = fs.realpathSync(rootDir);
      } catch {
        // root may not exist yet; fs.promises.readFile will raise ENOENT cleanly
      }
      let realTarget = candidatePath;
      try {
        realTarget = fs.realpathSync(candidatePath);
      } catch {
        // fall through to readFile
      }
      if (
        realTarget !== realRoot &&
        !realTarget.startsWith(realRoot + path.sep)
      ) {
        throw new CorpusOriginError(
          `Symlink escape blocked for file:// origin: "${relativePath}"`,
        );
      }
      return await fs.promises.readFile(candidatePath);
    }

    // http:// or https:// origin
    const resolvedUrl = new URL(safeRelPath, originBase);
    if (
      resolvedUrl.origin !== originBase.origin ||
      !resolvedUrl.pathname.startsWith(originBase.pathname)
    ) {
      throw new CorpusOriginError(
        `Cross-origin or parent-directory redirect/path blocked: "${relativePath}" -> "${resolvedUrl.href}"`,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(
        new Error(`Corpus fetch timed out after ${this.requestTimeoutMs}ms: ${resolvedUrl.href}`),
      );
    }, this.requestTimeoutMs);
    timer.unref?.();

    const onParentAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new Error(`Corpus fetch aborted for "${relativePath}"`);
      }
      signal.addEventListener("abort", onParentAbort, { once: true });
    }

    try {
      const response = await this.fetchFn(resolvedUrl.href, {
        method: "GET",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(
          `HTTP ${response.status} fetching corpus asset "${safeRelPath}" from "${resolvedUrl.href}"`,
        );
      }
      const arrayBuf = await response.arrayBuffer();
      return Buffer.from(arrayBuf);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onParentAbort);
    }
  }

  /**
   * Validates all 4 version axes + SHA-256 + Ed25519 trust policy on a manifest.
   */
  public verifyManifest(
    rawManifest: unknown,
    options?: VerifyManifestOptions,
  ): { manifest: CorpusManifest; signatureVerified: boolean } {
    let manifest: CorpusManifest;
    try {
      manifest = CorpusManifestSchema.parse(rawManifest);
    } catch (err) {
      throw new CorpusIntegrityError(
        `Invalid corpus manifest schema: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Axis 1: manifest_schema_version major compatibility & min_mcp_version
    const [major] = parseSemverTuple(manifest.manifest_schema_version);
    if (major !== SUPPORTED_MANIFEST_SCHEMA_MAJOR) {
      throw new CorpusSchemaIncompatibleError(
        `Unsupported manifest_schema_version "${manifest.manifest_schema_version}" (supported major: ${SUPPORTED_MANIFEST_SCHEMA_MAJOR}.x). Upgrade client to sync.`,
      );
    }
    if (compareSemver(this.clientMcpVersion, manifest.min_mcp_version) < 0) {
      throw new CorpusSchemaIncompatibleError(
        `Corpus manifest requires MCP client >= ${manifest.min_mcp_version}, but current client is ${this.clientMcpVersion}.`,
      );
    }

    // Mandatory SHA-256 over canonical manifest payload
    const expectedSha = computeManifestSha256(manifest);
    if (manifest.manifest_sha256.toLowerCase() !== expectedSha) {
      throw new CorpusIntegrityError(
        `Manifest SHA-256 mismatch: declared ${manifest.manifest_sha256}, computed ${expectedSha}.`,
      );
    }

    // Validate asset paths in manifest early
    assertSafeRelativeAssetPath(manifest.index.path);
    for (const pack of manifest.packs) {
      assertSafeRelativeAssetPath(pack.path);
    }

    // TrustMode / Ed25519 verification
    let signatureVerified = false;
    if (this.trustMode === "ed25519_required") {
      if (!this.publicKeyPem) {
        throw new CorpusIntegrityError(
          "trustMode is ed25519_required but no publicKeyPem was configured.",
        );
      }
      if (!manifest.signature) {
        throw new CorpusIntegrityError(
          "trustMode is ed25519_required but manifest.signature is missing.",
        );
      }
      if (!verifyCorpusManifestSignature(manifest, this.publicKeyPem)) {
        throw new CorpusIntegrityError(
          "Manifest Ed25519 signature verification failed.",
        );
      }
      signatureVerified = true;
    } else if (this.trustMode === "ed25519_optional" && this.publicKeyPem) {
      if (!manifest.signature) {
        throw new CorpusIntegrityError(
          "Public key is configured for ed25519_optional trustMode but manifest.signature is missing.",
        );
      }
      if (!verifyCorpusManifestSignature(manifest, this.publicKeyPem)) {
        throw new CorpusIntegrityError(
          "Manifest Ed25519 signature verification failed.",
        );
      }
      signatureVerified = true;
    }

    // Axis 2: Epoch conflict & anti-downgrade guard against stored corpus_sync_state
    if (!options?.skipStateCheck) {
      const state = this.db.getCorpusSyncState();
      this.assertEpochTransitionAllowed(state, manifest, Boolean(options?.allowDowngrade));
    }

    return { manifest, signatureVerified };
  }

  private assertEpochTransitionAllowed(
    state: CorpusSyncStateRow | null,
    manifest: CorpusManifest,
    allowDowngrade: boolean,
  ): void {
    if (!state || state.corpus_epoch === 0) return;
    if (
      manifest.corpus_epoch === state.corpus_epoch &&
      state.manifest_sha256 &&
      manifest.manifest_sha256.toLowerCase() !== state.manifest_sha256.toLowerCase()
    ) {
      throw new CorpusEpochConflictError(
        `Epoch conflict on corpus_epoch=${manifest.corpus_epoch}: stored manifest_sha256=${state.manifest_sha256} differs from remote ${manifest.manifest_sha256}.`,
      );
    }
    const highWater = Math.max(state.high_water_epoch, state.corpus_epoch);
    if (manifest.corpus_epoch < highWater && !allowDowngrade) {
      throw new CorpusDowngradeError(
        `Downgrade rejected: remote corpus_epoch=${manifest.corpus_epoch} is below high_water_epoch=${highWater}. Pass allowDowngrade: true to override intentionally.`,
      );
    }
  }

  public async fetchAndVerifyManifest(
    options?: VerifyManifestOptions,
  ): Promise<VerifiedManifestResult> {
    const rawBytes = await this.fetchAssetBytes("manifest.json", options?.signal);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBytes.toString("utf8"));
    } catch (err) {
      throw new CorpusIntegrityError(
        `Malformed manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const { manifest, signatureVerified } = this.verifyManifest(parsed, options);
    return { manifest, signatureVerified, rawBytes };
  }

  /**
   * Non-destructively checks remote manifest for updates without mutating local fragments,
   * surfacing updateAvailable and recording latest_known_remote_epoch for staleness checks.
   */
  public async checkForUpdates(signal?: AbortSignal): Promise<CheckUpdatesResult> {
    const { manifest, signatureVerified } = await this.fetchAndVerifyManifest({
      skipStateCheck: true,
      signal,
    });
    const checkedAt = this.clock().toISOString();
    const state = this.db.getCorpusSyncState();
    const currentEpoch = state?.corpus_epoch ?? 0;
    const currentRelease = state?.corpus_release ?? null;

    // Even a read-only update check must immediately flag equivocation on the active epoch
    if (
      state &&
      state.corpus_epoch > 0 &&
      manifest.corpus_epoch === state.corpus_epoch &&
      state.manifest_sha256 &&
      manifest.manifest_sha256.toLowerCase() !== state.manifest_sha256.toLowerCase()
    ) {
      throw new CorpusEpochConflictError(
        `Epoch conflict detected during update check on corpus_epoch=${manifest.corpus_epoch}.`,
      );
    }

    const baseHref = this.getEffectiveBaseUrl().href;
    this.db.upsertCorpusSyncState({
      storage_mode: state?.storage_mode ?? this.storageMode,
      corpus_base_url: state?.corpus_base_url ?? baseHref,
      origin_id: state?.origin_id ?? manifest.origin_id,
      manifest_schema_version: state?.manifest_schema_version ?? null,
      corpus_release: currentRelease,
      corpus_epoch: currentEpoch,
      high_water_epoch: state?.high_water_epoch ?? currentEpoch,
      manifest_sha256: state?.manifest_sha256 ?? null,
      index_sha256: state?.index_sha256 ?? null,
      signature_verified: state?.signature_verified ?? false,
      last_synced_at: state?.last_synced_at ?? null,
      last_remote_check_at: checkedAt,
      latest_known_remote_release: manifest.corpus_release,
      latest_known_remote_epoch: manifest.corpus_epoch,
      generation: state?.generation ?? 0,
    });

    return {
      updateAvailable: manifest.corpus_epoch > currentEpoch,
      currentEpoch,
      currentRelease,
      remoteEpoch: manifest.corpus_epoch,
      remoteRelease: manifest.corpus_release,
      remoteManifestSha256: manifest.manifest_sha256,
      signatureVerified,
      checkedAt,
    };
  }

  private async fetchAndVerifyIndex(
    manifest: CorpusManifest,
    signal?: AbortSignal,
  ): Promise<LightweightIndexPayload> {
    const rawBytes = await this.fetchAssetBytes(manifest.index.path, signal);
    if (rawBytes.length !== manifest.index.byte_length) {
      throw new CorpusIntegrityError(
        `Lightweight index byte_length mismatch for "${manifest.index.path}": expected ${manifest.index.byte_length}, got ${rawBytes.length}.`,
      );
    }
    const actualSha = sha256Hex(rawBytes);
    if (actualSha !== manifest.index.sha256.toLowerCase()) {
      throw new CorpusIntegrityError(
        `Lightweight index SHA-256 mismatch for "${manifest.index.path}": expected ${manifest.index.sha256}, got ${actualSha}.`,
      );
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBytes.toString("utf8"));
    } catch (err) {
      throw new CorpusIntegrityError(
        `Malformed lightweight index JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const indexPayload = LightweightIndexPayloadSchema.parse(parsedJson);
    if (indexPayload.corpus_epoch !== manifest.corpus_epoch) {
      throw new CorpusIntegrityError(
        `Index corpus_epoch=${indexPayload.corpus_epoch} does not match manifest corpus_epoch=${manifest.corpus_epoch}.`,
      );
    }
    for (const frag of indexPayload.fragments) {
      assertSafeRelativeAssetPath(frag.remote_content_path);
    }
    return indexPayload;
  }

  private applyLightweightIndexInTx(
    manifest: CorpusManifest,
    indexPayload: LightweightIndexPayload,
    signatureVerified: boolean,
    syncedAt: string,
    allowDowngrade: boolean,
  ): {
    preservedLocalFragments: number;
    changedFragmentIds: string[];
    changedWorkIds: string[];
    removedFragmentIds: string[];
    packsMarkedNeedsRefresh: string[];
    generation: number;
    previousEpoch: number;
    highWaterEpoch: number;
  } {
    const prevState = this.db.getCorpusSyncState();
    this.assertEpochTransitionAllowed(prevState, manifest, allowDowngrade);
    const previousEpoch = prevState?.corpus_epoch ?? 0;

    // 1. Upsert parent entities in FK order
    for (const j of indexPayload.jurisdictions) {
      this.db.upsertJurisdiction(j);
    }
    for (const s of indexPayload.sources) {
      this.db.upsertSource(s);
    }
    for (const snap of indexPayload.acquisition_snapshots) {
      this.db.upsertSnapshot(snap);
    }
    for (const work of indexPayload.legal_works) {
      this.db.upsertWork(work);
    }
    for (const ver of indexPayload.legal_versions) {
      this.db.upsertVersion(ver);
    }
    for (const ren of indexPayload.language_renditions) {
      this.db.upsertRendition(ren);
    }

    // 2. Inspect existing fragments to preserve unchanged local offline pack text (Carbon P1-2)
    const existingRows = this.db.db
      .prepare(
        `SELECT fragment_id, work_id, original_text, normalized_text,
                text_stored_locally, remote_content_sha256, cache_expires_at
         FROM fragments`,
      )
      .all() as Array<{
      fragment_id: string;
      work_id: string;
      original_text: string;
      normalized_text: string;
      text_stored_locally: number;
      remote_content_sha256: string | null;
      cache_expires_at: string | null;
    }>;
    const existingById = new Map(existingRows.map((r) => [r.fragment_id, r]));

    // Build set of works whose installed pack digest is unchanged in the incoming manifest
    const installedPacks = this.db.getInstalledOfflinePacks();
    const manifestPackById = new Map(manifest.packs.map((p) => [p.pack_id, p]));
    const unchangedPackWorks = new Set<string>();
    const changedInstalledPacks = new Set<string>();

    for (const installed of installedPacks) {
      const remotePack = manifestPackById.get(installed.pack_id);
      if (!remotePack) {
        changedInstalledPacks.add(installed.pack_id);
        continue;
      }
      let packHasDiff = false;
      for (const [workId, localDigest] of Object.entries(installed.work_version_digests)) {
        const remoteDigest = remotePack.work_version_digests[workId];
        if (remoteDigest && remoteDigest.toLowerCase() === localDigest.toLowerCase()) {
          unchangedPackWorks.add(workId);
        } else {
          packHasDiff = true;
        }
      }
      for (const workId of Object.keys(remotePack.work_version_digests)) {
        if (!(workId in installed.work_version_digests)) {
          packHasDiff = true;
        }
      }
      if (
        packHasDiff ||
        remotePack.sha256.toLowerCase() !== installed.pack_sha256.toLowerCase()
      ) {
        changedInstalledPacks.add(installed.pack_id);
      }
    }

    let preservedLocalFragments = 0;
    const changedFragmentIds: string[] = [];
    const changedWorkIdSet = new Set<string>();
    const incomingFragmentIds = new Set<string>();

    for (const entry of indexPayload.fragments) {
      incomingFragmentIds.add(entry.fragment_id);
      const existing = existingById.get(entry.fragment_id);
      const sameContentHash =
        existing !== undefined &&
        existing.text_stored_locally === 1 &&
        existing.remote_content_sha256 !== null &&
        existing.remote_content_sha256.toLowerCase() ===
          entry.remote_content_sha256.toLowerCase();

      const preserveLocalBody =
        sameContentHash &&
        (unchangedPackWorks.has(entry.work_id) ||
          installedPacks.length === 0 ||
          existing.original_text.length > 0);

      if (preserveLocalBody && existing) {
        preservedLocalFragments += 1;
        this.db.upsertFragment(
          {
            fragment_id: entry.fragment_id,
            rendition_id: entry.rendition_id,
            version_id: entry.version_id,
            work_id: entry.work_id,
            anchor: entry.anchor,
            parent_headings: entry.parent_headings,
            sequence_index: entry.sequence_index,
            original_text: existing.original_text,
            normalized_text: existing.normalized_text,
            normalization_version: entry.normalization_version,
            extraction_method: entry.extraction_method,
            is_ocr: entry.is_ocr,
            uncertainty_spans: entry.uncertainty_spans,
            official_url: entry.official_url,
            snapshot_hash: entry.snapshot_hash,
            text_authority: entry.text_authority,
          },
          {
            text_stored_locally: true,
            remote_content_path: entry.remote_content_path,
            remote_content_sha256: entry.remote_content_sha256,
            content_byte_length: entry.content_byte_length,
            snippet_preview: entry.snippet_preview,
            contextual_prefix: entry.contextual_prefix,
            concept_tags: entry.concept_tags,
            cache_expires_at: existing.cache_expires_at,
          },
        );
        const ftsText =
          entry.fts_index_text ??
          (existing.normalized_text || normalizeLegalText(existing.original_text));
        this.searchAdapter.indexFragmentWithText(entry.fragment_id, ftsText);
      } else {
        // New fragment or content hash changed -> store pointer only (text_stored_locally = 0)
        // and index full vocabulary into contentless FTS5.
        if (
          !existing ||
          existing.remote_content_sha256?.toLowerCase() !==
            entry.remote_content_sha256.toLowerCase()
        ) {
          changedFragmentIds.push(entry.fragment_id);
          changedWorkIdSet.add(entry.work_id);
        }
        this.db.upsertFragment(
          {
            fragment_id: entry.fragment_id,
            rendition_id: entry.rendition_id,
            version_id: entry.version_id,
            work_id: entry.work_id,
            anchor: entry.anchor,
            parent_headings: entry.parent_headings,
            sequence_index: entry.sequence_index,
            original_text: "",
            normalized_text: "",
            normalization_version: entry.normalization_version,
            extraction_method: entry.extraction_method,
            is_ocr: entry.is_ocr,
            uncertainty_spans: entry.uncertainty_spans,
            official_url: entry.official_url,
            snapshot_hash: entry.snapshot_hash,
            text_authority: entry.text_authority,
          },
          {
            text_stored_locally: false,
            remote_content_path: entry.remote_content_path,
            remote_content_sha256: entry.remote_content_sha256,
            content_byte_length: entry.content_byte_length,
            snippet_preview: entry.snippet_preview,
            contextual_prefix: entry.contextual_prefix,
            concept_tags: entry.concept_tags,
            cache_expires_at: null,
          },
        );
        const ftsText = entry.fts_index_text ?? entry.snippet_preview;
        this.searchAdapter.indexFragmentWithText(entry.fragment_id, ftsText);
      }
    }

    // Track managed corpus fragments that disappeared from the new epoch index
    const removedFragmentIds: string[] = [];
    for (const existing of existingRows) {
      if (
        existing.remote_content_sha256 !== null &&
        !incomingFragmentIds.has(existing.fragment_id)
      ) {
        removedFragmentIds.push(existing.fragment_id);
        changedWorkIdSet.add(existing.work_id);
      }
    }

    // 3. Upsert extended relations, treaties, scholarship & aliases
    for (const rel of indexPayload.citation_relations) {
      this.db.upsertCitationRelation(rel);
    }
    for (const tr of indexPayload.treaty_records) {
      this.db.upsertTreatyRecord(tr);
    }
    for (const sch of indexPayload.scholarship_access_info) {
      this.db.upsertScholarshipAccessInfo(sch);
    }
    for (const alias of indexPayload.legal_aliases) {
      this.db.upsertLegalAlias(alias);
    }

    // 4. Non-blocking refresh notice on affected installed packs (Carbon P1-2)
    const packsMarkedNeedsRefresh: string[] = [];
    const markRefreshStmt = this.db.db.prepare(
      "UPDATE offline_pack_installs SET needs_refresh = 1 WHERE pack_id = ?",
    );
    const packFragStmt = this.db.db.prepare(
      "SELECT fragment_id, content_sha256 FROM offline_pack_fragments WHERE pack_id = ?",
    );
    const incomingFragById = new Map(
      indexPayload.fragments.map((f) => [f.fragment_id, f]),
    );

    for (const installed of installedPacks) {
      let needsRefresh = changedInstalledPacks.has(installed.pack_id);
      if (!needsRefresh) {
        const packFrags = packFragStmt.all(installed.pack_id) as Array<{
          fragment_id: string;
          content_sha256: string;
        }>;
        for (const pf of packFrags) {
          const inc = incomingFragById.get(pf.fragment_id);
          if (
            !inc ||
            inc.remote_content_sha256.toLowerCase() !== pf.content_sha256.toLowerCase()
          ) {
            needsRefresh = true;
            break;
          }
        }
      }
      if (needsRefresh) {
        markRefreshStmt.run(installed.pack_id);
        packsMarkedNeedsRefresh.push(installed.pack_id);
      }
    }

    // 5. Advance corpus_sync_state (preserving high_water_epoch even on explicit downgrade)
    const prevHighWater = prevState?.high_water_epoch ?? 0;
    const highWaterEpoch = Math.max(prevHighWater, manifest.corpus_epoch);
    const generation = (prevState?.generation ?? 0) + 1;
    const baseHref = this.getEffectiveBaseUrl().href;

    this.db.upsertCorpusSyncState({
      storage_mode: this.storageMode,
      corpus_base_url: baseHref,
      origin_id: manifest.origin_id,
      manifest_schema_version: manifest.manifest_schema_version,
      corpus_release: manifest.corpus_release,
      corpus_epoch: manifest.corpus_epoch,
      high_water_epoch: highWaterEpoch,
      manifest_sha256: manifest.manifest_sha256.toLowerCase(),
      index_sha256: manifest.index.sha256.toLowerCase(),
      signature_verified: signatureVerified,
      last_synced_at: syncedAt,
      last_remote_check_at: syncedAt,
      latest_known_remote_release: manifest.corpus_release,
      latest_known_remote_epoch: Math.max(
        prevState?.latest_known_remote_epoch ?? 0,
        manifest.corpus_epoch,
      ),
      generation,
    });

    return {
      preservedLocalFragments,
      changedFragmentIds,
      changedWorkIds: [...changedWorkIdSet],
      removedFragmentIds,
      packsMarkedNeedsRefresh,
      generation,
      previousEpoch,
      highWaterEpoch,
    };
  }

  /**
   * Non-blocking lightweight index synchronization (Carbon P1-2).
   * Verifies manifest + index SHA-256 BEFORE mutating SQLite, commits atomically,
   * preserves unchanged locally downloaded packs, marks changed packs needs_refresh=1,
   * and invokes optional onEpochChanged hook inside the same transaction.
   */
  public async syncLightweightIndex(options?: {
    allowDowngrade?: boolean;
    signal?: AbortSignal;
  }): Promise<SyncLightweightIndexResult> {
    const allowDowngrade = Boolean(options?.allowDowngrade);
    const { manifest, signatureVerified } = await this.fetchAndVerifyManifest({
      allowDowngrade,
      signal: options?.signal,
    });
    const indexPayload = await this.fetchAndVerifyIndex(manifest, options?.signal);
    const syncedAt = this.clock().toISOString();

    const txResult = this.db.transaction(() => {
      const res = this.applyLightweightIndexInTx(
        manifest,
        indexPayload,
        signatureVerified,
        syncedAt,
        allowDowngrade,
      );

      if (
        this.onEpochChanged &&
        (manifest.corpus_epoch !== res.previousEpoch ||
          res.changedFragmentIds.length > 0 ||
          res.removedFragmentIds.length > 0)
      ) {
        this.onEpochChanged({
          previousEpoch: res.previousEpoch,
          newEpoch: manifest.corpus_epoch,
          newRelease: manifest.corpus_release,
          changedWorkIds: res.changedWorkIds,
          changedFragmentIds: res.changedFragmentIds,
          removedFragmentIds: res.removedFragmentIds,
          syncedAt,
        });
      }

      return res;
    });

    return {
      corpus_release: manifest.corpus_release,
      corpus_epoch: manifest.corpus_epoch,
      high_water_epoch: txResult.highWaterEpoch,
      manifest_sha256: manifest.manifest_sha256.toLowerCase(),
      index_sha256: manifest.index.sha256.toLowerCase(),
      signature_verified: signatureVerified,
      fragments_synced: indexPayload.fragments.length,
      preserved_local_fragments: txResult.preservedLocalFragments,
      changed_fragments: txResult.changedFragmentIds.length,
      packs_marked_needs_refresh: txResult.packsMarkedNeedsRefresh,
      generation: txResult.generation,
    };
  }

  /**
   * Hydrates verbatim provision text for a fragment:
   * 1. Local SQLite text (when text_stored_locally = 1 & valid)
   * 2. Bounded in-memory LRU cache (keyed by origin + pinned content_sha256)
   * 3. Remote immutable content-addressed object (`objects/sha256/<p2>/<sha256>.json`)
   *
   * Rolling-update immunity: fetches the fragment's PINNED remote_content_path &
   * remote_content_sha256 (H1), so even after remote manifest advances R1 -> R2,
   * H1 resolves cleanly with mandatory SHA-256 verification.
   */
  public async hydrateFragmentText(
    fragmentId: string,
    options?: { workspaceScope?: WorkspaceScope; signal?: AbortSignal },
  ): Promise<HydratedFragmentText | null> {
    const meta = this.db.getFragmentWithStorageMeta(
      fragmentId,
      options?.workspaceScope,
    );
    if (!meta) return null;

    const nowMs = this.clock().getTime();

    // 1. Check local SQLite text first
    if (meta.text_stored_locally) {
      let cacheExpired = false;
      if (meta.cache_expires_at) {
        const expMs = Date.parse(meta.cache_expires_at);
        if (Number.isFinite(expMs) && nowMs >= expMs) {
          // Only treat as expired if NOT owned by a permanent installed offline pack
          const owned = this.db.db
            .prepare(
              "SELECT COUNT(*) AS c FROM offline_pack_fragments WHERE fragment_id = ?",
            )
            .get(fragmentId) as { c: number };
          if (Number(owned.c) === 0) {
            cacheExpired = true;
          }
        }
      }

      if (!cacheExpired) {
        const text = meta.fragment.original_text;
        const actualSha = sha256Hex(Buffer.from(text, "utf8"));
        if (
          meta.remote_content_sha256 &&
          actualSha !== meta.remote_content_sha256.toLowerCase()
        ) {
          throw new CorpusIntegrityError(
            `Local SQLite text SHA-256 corruption detected for fragment "${fragmentId}": expected ${meta.remote_content_sha256}, got ${actualSha}.`,
          );
        }
        return {
          fragment_id: fragmentId,
          original_text: text,
          content_sha256: meta.remote_content_sha256?.toLowerCase() ?? actualSha,
          byte_length: Buffer.byteLength(text, "utf8"),
          source: "local_sqlite",
        };
      }
    }

    // 2. Remote content-addressed pointer required for non-local fragments
    if (!meta.remote_content_path || !meta.remote_content_sha256) {
      return null;
    }
    const expectedSha = meta.remote_content_sha256.toLowerCase();
    const cacheKey = `${this.getOriginCacheKey()}\u001f${expectedSha}`;

    // Check bounded LRU cache
    const cached = this.lruCache.get(cacheKey);
    if (cached) {
      const verifySha = sha256Hex(Buffer.from(cached.text, "utf8"));
      if (verifySha !== expectedSha) {
        this.lruCache.delete(cacheKey);
        throw new CorpusIntegrityError(
          `LRU cache entry SHA-256 mismatch for "${fragmentId}": expected ${expectedSha}, got ${verifySha}.`,
        );
      }
      return {
        fragment_id: fragmentId,
        original_text: cached.text,
        content_sha256: expectedSha,
        byte_length: cached.byteLength,
        source: "lru_cache",
      };
    }

    // 3. Offline mode cannot reach remote origin
    if (this.storageMode === "offline_downloaded") {
      throw new CorpusOfflineError(
        `Fragment "${fragmentId}" is not stored locally and cannot be fetched in offline_downloaded mode.`,
      );
    }

    // Fetch pinned content-addressed object
    const rawBytes = await this.fetchAssetBytes(
      meta.remote_content_path,
      options?.signal,
    );
    let parsedObj: ContentAddressedTextObject;
    try {
      const rawJson: unknown = JSON.parse(rawBytes.toString("utf8"));
      parsedObj = ContentAddressedTextObjectSchema.parse(rawJson);
    } catch (err) {
      throw new CorpusIntegrityError(
        `Invalid content-addressed object at "${meta.remote_content_path}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const actualBytes = Buffer.byteLength(parsedObj.original_text, "utf8");
    const actualSha = sha256Hex(Buffer.from(parsedObj.original_text, "utf8"));

    if (
      parsedObj.content_sha256.toLowerCase() !== expectedSha ||
      actualSha !== expectedSha ||
      parsedObj.byte_length !== actualBytes ||
      (meta.content_byte_length !== null && actualBytes !== meta.content_byte_length)
    ) {
      this.lruCache.delete(cacheKey);
      throw new CorpusIntegrityError(
        `Content-addressed text integrity failure for "${fragmentId}" (${meta.remote_content_path}): expected sha=${expectedSha} bytes=${meta.content_byte_length ?? parsedObj.byte_length}, got sha=${actualSha} bytes=${actualBytes}.`,
      );
    }

    // Populate bounded LRU cache
    this.lruCache.set(cacheKey, parsedObj.original_text, expectedSha);

    // Optional write-through persistence in hybrid_cache mode (public workspace only)
    if (
      this.storageMode === "hybrid_cache" &&
      meta.workspace_scope === "public"
    ) {
      const expiresAt = new Date(nowMs + this.hybridCacheTtlMs).toISOString();
      const normalized = normalizeLegalText(parsedObj.original_text);
      this.db.db
        .prepare(
          `UPDATE fragments
           SET original_text = ?,
               normalized_text = ?,
               text_stored_locally = 1,
               cache_expires_at = ?
           WHERE fragment_id = ?`,
        )
        .run(parsedObj.original_text, normalized, expiresAt, fragmentId);
    }

    return {
      fragment_id: fragmentId,
      original_text: parsedObj.original_text,
      content_sha256: expectedSha,
      byte_length: actualBytes,
      source: "remote_object",
    };
  }

  /**
   * Atomically downloads and installs offline jurisdiction packs.
   * - Stages and SHA-256-verifies ALL packs & EVERY content-addressed text object
   *   BEFORE mutating SQLite.
   * - Delta-skips already-installed packs whose pack_sha256 is unchanged.
   * - Commits everything inside ONE SQLite transaction (full rollback on failure).
   */
  public async downloadOfflinePacks(
    options: DownloadOfflinePacksOptions,
  ): Promise<DownloadOfflinePacksResult> {
    const allowDowngrade = Boolean(options.allowDowngrade);
    const { manifest, signatureVerified } = await this.fetchAndVerifyManifest({
      allowDowngrade,
      signal: options.signal,
    });

    // Resolve requested packs from manifest
    const selectedPacks: CorpusPackRef[] = [];
    const seenPackIds = new Set<string>();

    if (options.packs === "all") {
      for (const p of manifest.packs) {
        if (!seenPackIds.has(p.pack_id)) {
          seenPackIds.add(p.pack_id);
          selectedPacks.push(p);
        }
      }
    } else {
      if (options.packs && options.packs.length > 0) {
        const byId = new Map(manifest.packs.map((p) => [p.pack_id, p]));
        for (const reqId of options.packs) {
          const found = byId.get(reqId);
          if (!found) {
            throw new Error(`Requested offline pack "${reqId}" not found in manifest.`);
          }
          if (!seenPackIds.has(found.pack_id)) {
            seenPackIds.add(found.pack_id);
            selectedPacks.push(found);
          }
        }
      }
      if (options.jurisdictions && options.jurisdictions.length > 0) {
        const jSet = new Set(options.jurisdictions);
        for (const p of manifest.packs) {
          if (jSet.has(p.jurisdiction_id) && !seenPackIds.has(p.pack_id)) {
            seenPackIds.add(p.pack_id);
            selectedPacks.push(p);
          }
        }
      }
    }

    if (selectedPacks.length === 0) {
      throw new Error("No matching offline packs selected for download.");
    }

    // Determine delta skips
    const installedById = new Map(
      this.db.getInstalledOfflinePacks().map((p) => [p.pack_id, p]),
    );
    const packsToDownload: CorpusPackRef[] = [];
    const skippedPacks: string[] = [];

    for (const packRef of selectedPacks) {
      const existing = installedById.get(packRef.pack_id);
      if (
        existing &&
        !existing.needs_refresh &&
        existing.pack_sha256.toLowerCase() === packRef.sha256.toLowerCase() &&
        existing.corpus_epoch === manifest.corpus_epoch
      ) {
        // Double-check all registered fragments for this pack still have local text
        const missingLocal = this.db.db
          .prepare(
            `SELECT COUNT(*) AS c
             FROM offline_pack_fragments pf
             JOIN fragments f ON f.fragment_id = pf.fragment_id
             WHERE pf.pack_id = ? AND f.text_stored_locally = 0`,
          )
          .get(packRef.pack_id) as { c: number };
        if (Number(missingLocal.c) === 0) {
          skippedPacks.push(packRef.pack_id);
          continue;
        }
      }
      packsToDownload.push(packRef);
    }

    if (packsToDownload.length === 0) {
      return {
        corpus_release: manifest.corpus_release,
        corpus_epoch: manifest.corpus_epoch,
        downloaded_packs: [],
        skipped_packs: skippedPacks,
        fragments_materialized: 0,
        total_bytes_downloaded: 0,
        signature_verified: signatureVerified,
      };
    }

    // STAGE 1: Stage & verify lightweight index if local DB isn't yet at this epoch
    const currentState = this.db.getCorpusSyncState();
    const needsIndexSync =
      !currentState ||
      currentState.corpus_epoch !== manifest.corpus_epoch ||
      currentState.index_sha256?.toLowerCase() !== manifest.index.sha256.toLowerCase();

    const stagedIndex = needsIndexSync
      ? await this.fetchAndVerifyIndex(manifest, options.signal)
      : null;

    // STAGE 2: Stage & SHA-256-verify ALL packs and ALL objects in memory BEFORE writing SQLite
    const stagedPacks: Array<{
      ref: CorpusPackRef;
      payload: OfflinePackPayload;
      rawByteLength: number;
    }> = [];
    let totalBytesDownloaded = 0;

    for (const packRef of packsToDownload) {
      const rawBytes = await this.fetchAssetBytes(packRef.path, options.signal);
      if (rawBytes.length !== packRef.byte_length) {
        throw new CorpusIntegrityError(
          `Offline pack "${packRef.pack_id}" byte_length mismatch: expected ${packRef.byte_length}, got ${rawBytes.length}.`,
        );
      }
      const actualPackSha = sha256Hex(rawBytes);
      if (actualPackSha !== packRef.sha256.toLowerCase()) {
        throw new CorpusIntegrityError(
          `Offline pack "${packRef.pack_id}" SHA-256 mismatch: expected ${packRef.sha256}, got ${actualPackSha}.`,
        );
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBytes.toString("utf8"));
      } catch (err) {
        throw new CorpusIntegrityError(
          `Malformed JSON in offline pack "${packRef.pack_id}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const payload = OfflinePackPayloadSchema.parse(parsedJson);
      if (
        payload.pack_id !== packRef.pack_id ||
        payload.corpus_epoch !== manifest.corpus_epoch
      ) {
        throw new CorpusIntegrityError(
          `Offline pack metadata mismatch for "${packRef.pack_id}": payload pack_id=${payload.pack_id}, epoch=${payload.corpus_epoch}.`,
        );
      }

      // Verify EVERY content-addressed object & EVERY fragment reference in the pack
      for (const [objShaKey, obj] of Object.entries(payload.objects)) {
        const computedBytes = Buffer.byteLength(obj.original_text, "utf8");
        const computedSha = sha256Hex(Buffer.from(obj.original_text, "utf8"));
        if (
          objShaKey.toLowerCase() !== computedSha ||
          obj.content_sha256.toLowerCase() !== computedSha ||
          obj.byte_length !== computedBytes
        ) {
          throw new CorpusIntegrityError(
            `Corrupt text object "${objShaKey}" inside offline pack "${packRef.pack_id}": computed sha=${computedSha} bytes=${computedBytes}.`,
          );
        }
      }

      for (const fragRef of payload.fragments) {
        const obj =
          payload.objects[fragRef.content_sha256] ??
          payload.objects[fragRef.content_sha256.toLowerCase()];
        if (!obj) {
          throw new CorpusIntegrityError(
            `Offline pack "${packRef.pack_id}" references missing text object "${fragRef.content_sha256}" for fragment "${fragRef.fragment_id}".`,
          );
        }
      }

      stagedPacks.push({ ref: packRef, payload, rawByteLength: rawBytes.length });
      totalBytesDownloaded += rawBytes.length;
    }

    // STAGE 3: Single Atomic SQLite Transaction Commit (full rollback on any error)
    const nowIso = this.clock().toISOString();
    let fragmentsMaterialized = 0;

    this.db.transaction(() => {
      let epochEvent: CorpusEpochChangeEvent | null = null;

      if (stagedIndex) {
        const indexRes = this.applyLightweightIndexInTx(
          manifest,
          stagedIndex,
          signatureVerified,
          nowIso,
          allowDowngrade,
        );
        if (
          manifest.corpus_epoch !== indexRes.previousEpoch ||
          indexRes.changedFragmentIds.length > 0 ||
          indexRes.removedFragmentIds.length > 0
        ) {
          epochEvent = {
            previousEpoch: indexRes.previousEpoch,
            newEpoch: manifest.corpus_epoch,
            newRelease: manifest.corpus_release,
            changedWorkIds: indexRes.changedWorkIds,
            changedFragmentIds: indexRes.changedFragmentIds,
            removedFragmentIds: indexRes.removedFragmentIds,
            syncedAt: nowIso,
          };
        }
      }

      const upsertPackStmt = this.db.db.prepare(
        `INSERT INTO offline_pack_installs (
          pack_id, jurisdiction_id, source_ids_json, corpus_release,
          corpus_epoch, pack_sha256, byte_length, works_count,
          fragments_count, work_version_digests_json, downloaded_at,
          stale_after_days, needs_refresh
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(pack_id) DO UPDATE SET
          jurisdiction_id = excluded.jurisdiction_id,
          source_ids_json = excluded.source_ids_json,
          corpus_release = excluded.corpus_release,
          corpus_epoch = excluded.corpus_epoch,
          pack_sha256 = excluded.pack_sha256,
          byte_length = excluded.byte_length,
          works_count = excluded.works_count,
          fragments_count = excluded.fragments_count,
          work_version_digests_json = excluded.work_version_digests_json,
          downloaded_at = excluded.downloaded_at,
          stale_after_days = excluded.stale_after_days,
          needs_refresh = 0`,
      );
      const clearPackMembersStmt = this.db.db.prepare(
        "DELETE FROM offline_pack_fragments WHERE pack_id = ?",
      );
      const insertPackMemberStmt = this.db.db.prepare(
        `INSERT INTO offline_pack_fragments (pack_id, fragment_id, content_sha256)
         VALUES (?, ?, ?)`,
      );
      const updateFragTextStmt = this.db.db.prepare(
        `UPDATE fragments
         SET original_text = ?,
             normalized_text = ?,
             text_stored_locally = 1,
             remote_content_sha256 = ?,
             content_byte_length = ?,
             cache_expires_at = NULL
         WHERE fragment_id = ?`,
      );

      for (const { ref, payload } of stagedPacks) {
        const mergedDigests =
          Object.keys(payload.work_version_digests).length > 0
            ? payload.work_version_digests
            : ref.work_version_digests;

        upsertPackStmt.run(
          ref.pack_id,
          ref.jurisdiction_id,
          JSON.stringify(ref.source_ids),
          manifest.corpus_release,
          manifest.corpus_epoch,
          ref.sha256.toLowerCase(),
          ref.byte_length,
          ref.works_count,
          ref.fragments_count,
          JSON.stringify(mergedDigests),
          nowIso,
          ref.stale_after_days,
        );

        clearPackMembersStmt.run(ref.pack_id);

        for (const fragRef of payload.fragments) {
          const obj =
            payload.objects[fragRef.content_sha256] ??
            payload.objects[fragRef.content_sha256.toLowerCase()];
          if (!obj) {
            throw new CorpusIntegrityError(
              `Missing object "${fragRef.content_sha256}" during transaction commit.`,
            );
          }
          const normalized = normalizeLegalText(obj.original_text);
          const updateInfo = updateFragTextStmt.run(
            obj.original_text,
            normalized,
            obj.content_sha256.toLowerCase(),
            obj.byte_length,
            fragRef.fragment_id,
          );
          if (Number(updateInfo.changes) !== 1) {
            throw new CorpusIntegrityError(
              `Offline pack "${ref.pack_id}" references unknown fragment_id "${fragRef.fragment_id}" not present in lightweight index.`,
            );
          }
          insertPackMemberStmt.run(
            ref.pack_id,
            fragRef.fragment_id,
            obj.content_sha256.toLowerCase(),
          );
          this.searchAdapter.indexFragment(fragRef.fragment_id);
          fragmentsMaterialized += 1;
        }
      }

      if (epochEvent && this.onEpochChanged) {
        this.onEpochChanged(epochEvent);
      }
    });

    return {
      corpus_release: manifest.corpus_release,
      corpus_epoch: manifest.corpus_epoch,
      downloaded_packs: stagedPacks.map((s) => s.ref.pack_id),
      skipped_packs: skippedPacks,
      fragments_materialized: fragmentsMaterialized,
      total_bytes_downloaded: totalBytesDownloaded,
      signature_verified: signatureVerified,
    };
  }

  /**
   * Prunes selected offline packs with reference-counted shared-fragment protection:
   * blanks local text and sets text_stored_locally = 0 ONLY for fragments no longer
   * owned by any other installed pack, while keeping contentless FTS5 100% searchable.
   */
  public pruneOfflinePacks(
    options?: PruneOfflinePacksOptions,
  ): PruneOfflinePacksResult {
    const installed = this.db.getInstalledOfflinePacks();
    const targetPackIds =
      !options?.packs || options.packs === "all"
        ? installed.map((p) => p.pack_id)
        : installed
            .filter((p) => options.packs!.includes(p.pack_id))
            .map((p) => p.pack_id);

    if (targetPackIds.length === 0) {
      return {
        pruned_packs: [],
        fragments_cleared: 0,
        fragments_retained_by_other_packs: 0,
        vacuumed: false,
      };
    }

    let fragmentsCleared = 0;
    let fragmentsRetainedByOtherPacks = 0;

    this.db.transaction(() => {
      const candidateFragmentIds = new Set<string>();
      const selectMembersStmt = this.db.db.prepare(
        "SELECT fragment_id FROM offline_pack_fragments WHERE pack_id = ?",
      );
      const deletePackStmt = this.db.db.prepare(
        "DELETE FROM offline_pack_installs WHERE pack_id = ?",
      );

      for (const packId of targetPackIds) {
        const members = selectMembersStmt.all(packId) as Array<{
          fragment_id: string;
        }>;
        for (const m of members) {
          candidateFragmentIds.add(m.fragment_id);
        }
        // ON DELETE CASCADE automatically removes this pack's rows from offline_pack_fragments
        deletePackStmt.run(packId);
      }

      const remainingOwnersStmt = this.db.db.prepare(
        "SELECT COUNT(*) AS c FROM offline_pack_fragments WHERE fragment_id = ?",
      );
      const clearTextStmt = this.db.db.prepare(
        `UPDATE fragments
         SET original_text = '',
             normalized_text = '',
             text_stored_locally = 0,
             cache_expires_at = NULL
         WHERE fragment_id = ?`,
      );

      for (const fragId of candidateFragmentIds) {
        const ownerCount = remainingOwnersStmt.get(fragId) as { c: number };
        if (Number(ownerCount.c) === 0) {
          clearTextStmt.run(fragId);
          fragmentsCleared += 1;
        } else {
          fragmentsRetainedByOtherPacks += 1;
        }
      }

      // Bump state generation
      const state = this.db.getCorpusSyncState();
      if (state) {
        this.db.upsertCorpusSyncState({
          ...state,
          generation: state.generation + 1,
        });
      }
    });

    let vacuumed = false;
    if (options?.vacuum) {
      this.db.vacuum();
      vacuumed = true;
    }

    return {
      pruned_packs: targetPackIds,
      fragments_cleared: fragmentsCleared,
      fragments_retained_by_other_packs: fragmentsRetainedByOtherPacks,
      vacuumed,
    };
  }

  /**
   * Reports corpus version state, DB byte size, installed pack staleness,
   * refresh flags, and bounded LRU cache statistics.
   */
  public getCorpusStatus(): CorpusStatus {
    const state = this.db.getCorpusSyncState();
    const installed = this.db.getInstalledOfflinePacks();
    const nowMs = this.clock().getTime();

    const fragStats = this.db.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN text_stored_locally = 1 THEN 1 ELSE 0 END) AS local_count,
           SUM(CASE WHEN text_stored_locally = 0 THEN 1 ELSE 0 END) AS remote_count
         FROM fragments`,
      )
      .get() as {
      total: number;
      local_count: number | null;
      remote_count: number | null;
    };

    const latestKnownRemoteEpoch = state?.latest_known_remote_epoch ?? null;
    const currentEpoch = state?.corpus_epoch ?? 0;

    const installedPacks = installed.map((pack) => {
      const dlMs = Date.parse(pack.downloaded_at);
      const ageDays = Number.isFinite(dlMs)
        ? Math.max(0, Number(((nowMs - dlMs) / 86_400_000).toFixed(4)))
        : 0;
      const isStale =
        ageDays >= pack.stale_after_days ||
        (latestKnownRemoteEpoch !== null &&
          pack.corpus_epoch < latestKnownRemoteEpoch);

      return {
        pack_id: pack.pack_id,
        jurisdiction_id: pack.jurisdiction_id,
        source_ids: pack.source_ids,
        corpus_release: pack.corpus_release,
        corpus_epoch: pack.corpus_epoch,
        pack_sha256: pack.pack_sha256,
        byte_length: pack.byte_length,
        works_count: pack.works_count,
        fragments_count: pack.fragments_count,
        downloaded_at: pack.downloaded_at,
        stale_after_days: pack.stale_after_days,
        age_days: ageDays,
        is_stale: isStale,
        needs_refresh: pack.needs_refresh,
      };
    });

    return CorpusStatusSchema.parse({
      storage_mode: state?.storage_mode ?? this.storageMode,
      corpus_base_url: state?.corpus_base_url ?? this.baseUrl?.href ?? null,
      origin_id: state?.origin_id ?? null,
      manifest_schema_version: state?.manifest_schema_version ?? null,
      corpus_release: state?.corpus_release ?? null,
      corpus_epoch: currentEpoch,
      high_water_epoch: state?.high_water_epoch ?? 0,
      manifest_sha256: state?.manifest_sha256 ?? null,
      index_sha256: state?.index_sha256 ?? null,
      signature_verified: state?.signature_verified ?? false,
      last_synced_at: state?.last_synced_at ?? null,
      last_remote_check_at: state?.last_remote_check_at ?? null,
      latest_known_remote_release: state?.latest_known_remote_release ?? null,
      latest_known_remote_epoch: latestKnownRemoteEpoch,
      update_available:
        latestKnownRemoteEpoch !== null && latestKnownRemoteEpoch > currentEpoch,
      generation: state?.generation ?? 0,
      db_byte_size: this.db.getDbFileSizeBytes(),
      total_fragments: Number(fragStats.total ?? 0),
      local_text_fragments: Number(fragStats.local_count ?? 0),
      remote_only_fragments: Number(fragStats.remote_count ?? 0),
      installed_packs: installedPacks,
      lru_cache: this.lruCache.getStats(),
    });
  }
}
