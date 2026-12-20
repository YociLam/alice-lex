import {
  type AcquisitionSnapshot,
  AcquisitionSnapshotSchema,
  type AdapterFetchRequest,
  type AdapterFetchResult,
  type AdapterHealthCheckResult,
  type AdapterHistoryRequest,
  type AdapterHistoryResult,
  type AdapterSearchItem,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type ComplianceGateStatus,
  type Fragment,
  FragmentSchema,
  type LanguageRendition,
  LanguageRenditionSchema,
  type LegalVersion,
  LegalVersionSchema,
  type LegalWork,
  LegalWorkSchema,
  type SourceAdapter,
  type SourceAuthority,
  type SourceRecord,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type FetchFn,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  POLITE_USER_AGENT,
  buildDefaultComplianceGate,
  deterministicId,
  fetchWithSnapshot,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  sha256Hex,
} from "./http-client.js";

// ---------------------------------------------------------------------------
// Constants, Allowlists & Secondary Fallback Policy
// ---------------------------------------------------------------------------

export const GLOBAL_LEXIFINA_SOURCE_ID = "GLOBAL_LEXIFINA" as const;
export const GLOBAL_LEXIFINA_JURISDICTION_ID = "global-multi" as const;
export const GLOBAL_LEXIFINA_DEFAULT_MCP_URL = "https://global-law.lexifina.com/mcp";
export const GLOBAL_LEXIFINA_DEFAULT_MANIFEST_URL =
  "https://raw.githubusercontent.com/lexifina/global-law/main/manifest.json";
export const GLOBAL_LEXIFINA_FALLBACK_POLICY = "on_no_primary" as const;

export const GLOBAL_LEXIFINA_MAX_IN_FLIGHT = 1;
export const GLOBAL_LEXIFINA_MAX_REQUESTS_PER_MINUTE = 60;
export const GLOBAL_LEXIFINA_MAX_REQUESTS_PER_DAY = 10_000;

export const GLOBAL_LEXIFINA_ALLOWED_TOOLS = [
  "search_law",
  "find_provision",
  "read_law",
  "provision_history",
  "compare_dates",
] as const;
export type LexifinaAllowedTool = (typeof GLOBAL_LEXIFINA_ALLOWED_TOOLS)[number];

const ALLOWED_TOOL_SET = new Set<string>(GLOBAL_LEXIFINA_ALLOWED_TOOLS);

export const GLOBAL_LEXIFINA_SECONDARY_WARNING =
  "GLOBAL_LEXIFINA is a third-party secondary transcription (source_authority=secondary_third_party, text_authority=secondary_transcription), NOT the official publisher. Coverage may lag official amendments; ALWAYS verify quoted text and current legal force against the linked official publisher URL before formal legal reliance.";

export const GLOBAL_LEXIFINA_PRIVATE_SCOPE_WARNING =
  "GLOBAL_LEXIFINA strictly blocks non-public workspaces (zero outbound network egress for private:* matters).";

/**
 * Core jurisdictions already served by direct primary official source adapters.
 * Under `fallback_secondary: "on_no_primary"`, GLOBAL_LEXIFINA declines to override
 * these primary jurisdictions and reserves itself strictly for the ~180 uncovered
 * jurisdictions (e.g., nl-national, se-national, pl-national, sg-national, etc.).
 */
export const PRIMARY_COVERED_JURISDICTIONS: ReadonlySet<string> = new Set([
  "cn-mainland",
  "us-federal",
  "us-all",
  "eu-union",
  "uk-national",
  "de-federal",
  "jp-national",
  "ch-federal",
  "au-commonwealth",
  "in-national",
  "br-federal",
  "cl-national",
  "kr-national",
  "mx-federal",
  "ar-national",
  "il-national",
  "ng-national",
  "int-un-treaties",
  "int-icj",
  "global-scholarship",
]);

export function isPrimaryCoveredJurisdiction(jurisdictionId: string): boolean {
  return PRIMARY_COVERED_JURISDICTIONS.has(jurisdictionId.trim().toLowerCase());
}

export type LexifinaFallbackPolicy = "on_no_primary" | "explicit_only" | "disabled";
export type LexifinaTransportKind = "mcp" | "manifest";

export interface LexifinaRateLimitState {
  activeInFlight: number;
  maxInFlight: number;
  requestsInLastMinute: number;
  maxPerMinute: number;
  requestsInLastDay: number;
  maxPerDay: number;
}

export interface LexifinaSearchItem extends AdapterSearchItem {
  source_authority: SourceAuthority;
  fallback_secondary: LexifinaFallbackPolicy;
  official_publisher_url: string | null;
}

export interface LexifinaManifestCorpusEntry {
  id: string;
  country?: string;
  jurisdiction_id?: string;
  title?: string;
  raw_url?: string;
  official_url?: string;
  license?: string;
  language?: string;
  history?: string;
}

export interface GlobalLexifinaAdapterOptions extends GlobalAdapterOptions {
  /** Hosted Lexifina MCP JSON-RPC endpoint (default: https://global-law.lexifina.com/mcp). */
  baseUrl?: string;
  /** Public Lexifina manifest.json URL (default: GitHub raw manifest.json). */
  manifestUrl?: string;
  /** Transport mode for live queries ("mcp" JSON-RPC or "manifest" GitHub raw files). */
  transportKind?: LexifinaTransportKind;
  /** Injectable fetch implementation (alias for GlobalAdapterOptions.fetchFn). */
  fetchImpl?: FetchFn;
  /** Injectable clock for deterministic rate-limit testing. */
  clock?: () => Date | number;
  /** Secondary fallback policy (default: "on_no_primary"). */
  fallbackSecondary?: LexifinaFallbackPolicy;
  /** Max concurrent outbound requests (strictly capped at 1). */
  maxInFlight?: number;
  /** Max outbound requests per rolling 60s window (strictly capped at 60). */
  maxPerMinute?: number;
  /** Max outbound requests per rolling 24h window (strictly capped at 10,000). */
  maxPerDay?: number;
}

// ---------------------------------------------------------------------------
// Deterministic Offline Fixture Sample (Netherlands BW 7:670 Historical Lookup)
// ---------------------------------------------------------------------------

interface LexifinaFixtureEntry {
  corpusKey: string;
  jurisdictionId: string;
  jurisdictionLabel: string;
  language: string;
  title: string;
  citationId: string;
  anchor: string;
  officialPublisherUrl: string;
  lexifinaUrl: string;
  licenseUrl: string;
  licenseNote: string;
  versions: Array<{
    versionTag: string;
    versionLabel: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    status: "in_force" | "historical";
    isLatest: boolean;
    text: string;
  }>;
}

const NL_BW_7_670_FIXTURE: LexifinaFixtureEntry = {
  corpusKey: "netherlands-law/bw-boek-7",
  jurisdictionId: "nl-national",
  jurisdictionLabel: "Netherlands",
  language: "nl",
  title: "Burgerlijk Wetboek Boek 7 — Artikel 670 (Opzegverboden)",
  citationId: "nl/bw-7:670",
  anchor: "Art. 7:670 BW",
  officialPublisherUrl: "https://wetten.overheid.nl/BWBR0005290",
  lexifinaUrl: "https://github.com/lexifina/netherlands-law",
  licenseUrl: "https://github.com/lexifina/global-law/blob/main/LICENSE.md",
  licenseNote:
    "Lexifina CC0 root catalogue; secondary transcription of Dutch statutory text (wetten.overheid.nl / BWB). Verify against wetten.overheid.nl.",
  versions: [
    {
      versionTag: "2015-07-01-wwz",
      versionLabel: "BW 7:670 (WWZ revision, historical secondary snapshot)",
      effectiveFrom: "2015-07-01",
      effectiveTo: "2019-12-31",
      status: "historical",
      isLatest: false,
      text: "Artikel 670 lid 1: De werkgever kan niet opzeggen gedurende de tijd dat de werknemer ongeschikt is tot het verrichten van zijn arbeid wegens ziekte, tenzij de ongeschiktheid ten minste twee jaren heeft geduurd (Wet werk en zekerheid, secondary reference).",
    },
    {
      versionTag: "2020-01-01-wab",
      versionLabel: "BW 7:670 (WAB consolidated secondary snapshot)",
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
      status: "in_force",
      isLatest: true,
      text: "Artikel 670 lid 1: De werkgever kan niet opzeggen gedurende de tijd dat de werknemer ongeschikt is tot het verrichten van zijn arbeid wegens ziekte, tenzij de ongeschiktheid ten minste twee jaren heeft geduurd. Lid 2: De werkgever kan de arbeidsovereenkomst met een werkneemster niet opzeggen gedurende de zwangerschap (secondary reference; verify against wetten.overheid.nl).",
    },
  ],
};

// ---------------------------------------------------------------------------
// GlobalLexifinaAdapter Implementation
// ---------------------------------------------------------------------------

export class GlobalLexifinaAdapter implements SourceAdapter {
  public readonly sourceId = GLOBAL_LEXIFINA_SOURCE_ID;
  public readonly fallbackSecondary: LexifinaFallbackPolicy;

  private readonly mode: AdapterMode;
  private readonly baseUrl: string;
  private readonly manifestUrl: string;
  private readonly transportKind: LexifinaTransportKind;
  private readonly fetchFn?: FetchFn;
  private readonly timeoutMs: number;
  private readonly clockFn: () => number;
  private readonly maxInFlight: number;
  private readonly maxPerMinute: number;
  private readonly maxPerDay: number;
  private readonly record: SourceRecord;

  private activeInFlight = 0;
  private readonly requestTimestamps: number[] = [];
  private toolsValidated = false;
  private verifiedTools: Set<string> | null = null;

  constructor(options: GlobalLexifinaAdapterOptions = {}) {
    this.mode = options.mode ?? "fixture";
    this.baseUrl = (options.baseUrl ?? GLOBAL_LEXIFINA_DEFAULT_MCP_URL).trim();
    this.manifestUrl = (
      options.manifestUrl ?? GLOBAL_LEXIFINA_DEFAULT_MANIFEST_URL
    ).trim();
    this.transportKind = options.transportKind ?? "mcp";
    this.fetchFn = options.fetchImpl ?? options.fetchFn;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fallbackSecondary =
      options.fallbackSecondary ?? GLOBAL_LEXIFINA_FALLBACK_POLICY;

    const rawClock = options.clock;
    this.clockFn = rawClock
      ? () => {
          const val = rawClock();
          return typeof val === "number" ? val : val.getTime();
        }
      : () => Date.now();

    // Enforce hard upper bounds: maxInFlight <= 1, maxPerMinute <= 60, maxPerDay <= 10,000
    this.maxInFlight = Math.min(
      Math.max(1, options.maxInFlight ?? GLOBAL_LEXIFINA_MAX_IN_FLIGHT),
      GLOBAL_LEXIFINA_MAX_IN_FLIGHT,
    );
    this.maxPerMinute = Math.min(
      Math.max(1, options.maxPerMinute ?? GLOBAL_LEXIFINA_MAX_REQUESTS_PER_MINUTE),
      GLOBAL_LEXIFINA_MAX_REQUESTS_PER_MINUTE,
    );
    this.maxPerDay = Math.min(
      Math.max(1, options.maxPerDay ?? GLOBAL_LEXIFINA_MAX_REQUESTS_PER_DAY),
      GLOBAL_LEXIFINA_MAX_REQUESTS_PER_DAY,
    );

    this.record = loadSourceRecord(GLOBAL_LEXIFINA_SOURCE_ID, options.registryPath);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      gate: "secondary_reference_only",
      live_requests_allowed: this.fallbackSecondary !== "disabled",
      fixture_fallback_allowed: true,
      auth_configured: true,
      robots_txt_compliant: true,
      reason: `GLOBAL_LEXIFINA is a strictly bounded secondary fallback (${this.fallbackSecondary}; maxInFlight=${this.maxInFlight}, <=${this.maxPerMinute}/min, <=${this.maxPerDay}/day) for ~180 uncovered jurisdictions. Never overrides primary official sources; zero private-workspace egress.`,
    });
  }

  public getRateLimitState(): LexifinaRateLimitState {
    const now = this.clockFn();
    this.pruneTimestamps(now);
    const minuteCutoff = now - 60_000;
    let minuteCount = 0;
    for (let i = this.requestTimestamps.length - 1; i >= 0; i--) {
      if (this.requestTimestamps[i]! > minuteCutoff) {
        minuteCount++;
      } else {
        break;
      }
    }
    return {
      activeInFlight: this.activeInFlight,
      maxInFlight: this.maxInFlight,
      requestsInLastMinute: minuteCount,
      maxPerMinute: this.maxPerMinute,
      requestsInLastDay: this.requestTimestamps.length,
      maxPerDay: this.maxPerDay,
    };
  }

  private pruneTimestamps(now: number): void {
    const dayCutoff = now - 86_400_000;
    while (
      this.requestTimestamps.length > 0 &&
      this.requestTimestamps[0]! <= dayCutoff
    ) {
      this.requestTimestamps.shift();
    }
  }

  private tryAcquireRateLimitSlot(): { ok: true } | { ok: false; reason: string } {
    const now = this.clockFn();
    this.pruneTimestamps(now);

    if (this.activeInFlight >= this.maxInFlight) {
      return {
        ok: false,
        reason: `rate_limited: GLOBAL_LEXIFINA enforces maxInFlight=${this.maxInFlight} (another outbound request is currently active).`,
      };
    }

    const minuteCutoff = now - 60_000;
    let minuteCount = 0;
    for (let i = this.requestTimestamps.length - 1; i >= 0; i--) {
      if (this.requestTimestamps[i]! > minuteCutoff) {
        minuteCount++;
      } else {
        break;
      }
    }
    if (minuteCount >= this.maxPerMinute) {
      return {
        ok: false,
        reason: `rate_limited: GLOBAL_LEXIFINA exceeded per-minute cap (${minuteCount}/${this.maxPerMinute} requests in rolling 60s window).`,
      };
    }

    if (this.requestTimestamps.length >= this.maxPerDay) {
      return {
        ok: false,
        reason: `rate_limited: GLOBAL_LEXIFINA exceeded daily cap (${this.requestTimestamps.length}/${this.maxPerDay} requests in rolling 24h window).`,
      };
    }

    this.activeInFlight += 1;
    this.requestTimestamps.push(now);
    return { ok: true };
  }

  private releaseRateLimitSlot(): void {
    this.activeInFlight = Math.max(0, this.activeInFlight - 1);
  }

  // -------------------------------------------------------------------------
  // Entity Builder (Strictly Stamped Secondary Provenance & Authority)
  // -------------------------------------------------------------------------

  private buildSecondaryEntities(params: {
    jurisdictionId: string;
    language: string;
    title: string;
    citationId: string;
    anchor: string;
    text: string;
    versionTag: string;
    versionLabel: string;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    status: LegalVersion["status"];
    isLatest: boolean;
    officialPublisherUrl: string | null;
    lexifinaUrl: string;
    snapshot: AcquisitionSnapshot;
    sequenceIndex: number;
    workspaceScope: LegalWork["workspace_scope"];
    extractionMethod: string;
  }): {
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragment: Fragment;
  } {
    const workId = deterministicId(
      "work",
      this.sourceId,
      params.jurisdictionId,
      params.citationId,
    );
    const work = LegalWorkSchema.parse({
      work_id: workId,
      jurisdiction_id: params.jurisdictionId,
      issuing_body: `Third-party secondary compilation via Lexifina (${params.jurisdictionId})`,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: `${GLOBAL_LEXIFINA_SECONDARY_WARNING}${params.officialPublisherUrl ? ` Official publisher URL: ${params.officialPublisherUrl}` : ""}`,
      publisher_identifiers: {
        lexifina_id: params.citationId,
        source_authority: "secondary_third_party",
        fallback_secondary: this.fallbackSecondary,
        ...(params.officialPublisherUrl
          ? { official_publisher_url: params.officialPublisherUrl }
          : {}),
        lexifina_url: params.lexifinaUrl,
      },
      canonical_title: params.title,
      original_language: params.language,
      workspace_scope: params.workspaceScope,
      source_id: this.sourceId,
      official_url: params.officialPublisherUrl,
    });

    const versionId = deterministicId("ver", workId, params.versionTag);
    const version = LegalVersionSchema.parse({
      version_id: versionId,
      work_id: workId,
      version_label: params.versionLabel,
      publisher_version_id: params.versionTag,
      enacted_date: null,
      published_date: null,
      effective_from: params.effectiveFrom,
      effective_to: params.effectiveTo,
      decision_date: null,
      observed_at: params.snapshot.retrieved_at,
      temporal_granularity: params.effectiveFrom ? "day" : "unknown",
      temporal_uncertainty: GLOBAL_LEXIFINA_SECONDARY_WARNING,
      status: params.status,
      status_source:
        "GLOBAL_LEXIFINA secondary third-party transcription (NOT official publisher)",
      history_mode: "partial_revisions",
      is_latest_in_history: params.isLatest,
      supported_history_range: {
        from: params.effectiveFrom,
        to: params.effectiveTo,
        complete: false,
        note: GLOBAL_LEXIFINA_SECONDARY_WARNING,
      },
    });

    const renditionId = deterministicId("ren", versionId, params.language);
    const rendition = LanguageRenditionSchema.parse({
      rendition_id: renditionId,
      version_id: versionId,
      language: params.language,
      rendition_kind: "summary_not_authoritative",
      source_rendition_id: null,
      official_url: params.officialPublisherUrl,
      content_type: params.snapshot.content_type,
    });

    const fragment = FragmentSchema.parse({
      fragment_id: deterministicId("frag", renditionId, params.anchor),
      rendition_id: renditionId,
      version_id: versionId,
      work_id: workId,
      anchor: params.anchor,
      parent_headings: [params.title],
      sequence_index: params.sequenceIndex,
      original_text: params.text,
      normalized_text: normalizeLegalText(params.text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: params.extractionMethod,
      is_ocr: false,
      uncertainty_spans: [],
      official_url: params.officialPublisherUrl,
      snapshot_hash: params.snapshot.sha256,
      text_authority: "secondary_transcription",
    });

    return { work, version, rendition, fragment };
  }

  private buildFixtureBundle(asOf?: string): {
    snapshot: AcquisitionSnapshot;
    work: LegalWork;
    versions: LegalVersion[];
    selectedVersion: LegalVersion;
    rendition: LanguageRendition;
    fragment: Fragment;
  } {
    const serialized = Buffer.from(JSON.stringify(NL_BW_7_670_FIXTURE), "utf8");
    const sha = sha256Hex(serialized);
    const snapshot = AcquisitionSnapshotSchema.parse({
      snapshot_id: deterministicId("snap", this.sourceId, "nl_bw_7_670_fixture", sha),
      source_id: this.sourceId,
      source_url: NL_BW_7_670_FIXTURE.lexifinaUrl,
      final_url: NL_BW_7_670_FIXTURE.lexifinaUrl,
      retrieved_at: "2026-12-20T00:00:00Z",
      http_status: 200,
      content_type: "application/json",
      byte_length: serialized.byteLength,
      sha256: sha,
      storage_ref: "embedded://GLOBAL_LEXIFINA/nl_bw_7_670_historical_fixture.json",
      fixture_backed: true,
      rights_note: `${NL_BW_7_670_FIXTURE.licenseNote} ${GLOBAL_LEXIFINA_SECONDARY_WARNING}`,
      license_url: NL_BW_7_670_FIXTURE.licenseUrl,
    });

    const selectedEntry =
      asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf)
        ? NL_BW_7_670_FIXTURE.versions.find(
            (v) =>
              v.effectiveFrom <= asOf &&
              (v.effectiveTo === null || asOf <= v.effectiveTo),
          ) ?? NL_BW_7_670_FIXTURE.versions[NL_BW_7_670_FIXTURE.versions.length - 1]!
        : NL_BW_7_670_FIXTURE.versions[NL_BW_7_670_FIXTURE.versions.length - 1]!;

    const builtVersions: LegalVersion[] = [];
    let selectedBuilt: ReturnType<GlobalLexifinaAdapter["buildSecondaryEntities"]> | null =
      null;

    for (const v of NL_BW_7_670_FIXTURE.versions) {
      const built = this.buildSecondaryEntities({
        jurisdictionId: NL_BW_7_670_FIXTURE.jurisdictionId,
        language: NL_BW_7_670_FIXTURE.language,
        title: NL_BW_7_670_FIXTURE.title,
        citationId: NL_BW_7_670_FIXTURE.citationId,
        anchor: NL_BW_7_670_FIXTURE.anchor,
        text: v.text,
        versionTag: v.versionTag,
        versionLabel: v.versionLabel,
        effectiveFrom: v.effectiveFrom,
        effectiveTo: v.effectiveTo,
        status: v.status,
        isLatest: v.isLatest,
        officialPublisherUrl: NL_BW_7_670_FIXTURE.officialPublisherUrl,
        lexifinaUrl: NL_BW_7_670_FIXTURE.lexifinaUrl,
        snapshot,
        sequenceIndex: 1,
        workspaceScope: "public",
        extractionMethod: "lexifina_embedded_fixture_secondary_transcription",
      });
      builtVersions.push(built.version);
      if (v.versionTag === selectedEntry.versionTag) {
        selectedBuilt = built;
      }
    }

    const chosen = selectedBuilt!;
    return {
      snapshot,
      work: chosen.work,
      versions: builtVersions,
      selectedVersion: chosen.version,
      rendition: chosen.rendition,
      fragment: chosen.fragment,
    };
  }

  // -------------------------------------------------------------------------
  // Live Transports: Hosted MCP JSON-RPC & Public Manifest/Raw GitHub Files
  // -------------------------------------------------------------------------

  private async callHostedMcpJsonRpc(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    rateLimited: boolean;
    result: unknown;
    snapshot: AcquisitionSnapshot | null;
    warning: string | null;
  }> {
    const slot = this.tryAcquireRateLimitSlot();
    if (!slot.ok) {
      return {
        ok: false,
        rateLimited: true,
        result: null,
        snapshot: null,
        warning: slot.reason,
      };
    }

    try {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id: `lexifina-${this.clockFn()}`,
        method,
        params,
      });

      const res = await fetchWithSnapshot(this.baseUrl, {
        sourceId: this.sourceId,
        method: "POST",
        headers: {
          "User-Agent": POLITE_USER_AGENT,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: payload,
        timeoutMs: this.timeoutMs,
        signal,
        fetchFn: this.fetchFn,
        rightsNote: GLOBAL_LEXIFINA_SECONDARY_WARNING,
        licenseUrl: NL_BW_7_670_FIXTURE.licenseUrl,
      });

      if (res.status === 429) {
        return {
          ok: false,
          rateLimited: true,
          result: null,
          snapshot: res.snapshot,
          warning: `rate_limited: GLOBAL_LEXIFINA remote MCP returned HTTP 429.`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          rateLimited: false,
          result: null,
          snapshot: res.snapshot,
          warning: `GLOBAL_LEXIFINA remote MCP returned HTTP ${res.status}${res.blockReason ? ` (${res.blockReason})` : ""}.`,
        };
      }

      let parsed: { result?: unknown; error?: { code?: number; message?: string } };
      try {
        parsed = JSON.parse(res.bodyText) as {
          result?: unknown;
          error?: { code?: number; message?: string };
        };
      } catch (err) {
        return {
          ok: false,
          rateLimited: false,
          result: null,
          snapshot: res.snapshot,
          warning: `GLOBAL_LEXIFINA returned malformed JSON-RPC response: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      if (parsed.error) {
        return {
          ok: false,
          rateLimited: false,
          result: null,
          snapshot: res.snapshot,
          warning: `GLOBAL_LEXIFINA JSON-RPC error ${parsed.error.code ?? ""}: ${parsed.error.message ?? "unknown"}`,
        };
      }

      return {
        ok: true,
        rateLimited: false,
        result: parsed.result,
        snapshot: res.snapshot,
        warning: null,
      };
    } catch (err) {
      return {
        ok: false,
        rateLimited: false,
        result: null,
        snapshot: null,
        warning: `GLOBAL_LEXIFINA live call failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      this.releaseRateLimitSlot();
    }
  }

  private async ensureMcpToolAllowed(
    toolName: LexifinaAllowedTool,
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; rateLimited: boolean; warning: string }> {
    if (!ALLOWED_TOOL_SET.has(toolName)) {
      return {
        ok: false,
        rateLimited: false,
        warning: `GLOBAL_LEXIFINA refused disallowed MCP tool "${toolName}".`,
      };
    }
    if (this.toolsValidated) {
      if (this.verifiedTools && !this.verifiedTools.has(toolName)) {
        return {
          ok: false,
          rateLimited: false,
          warning: `GLOBAL_LEXIFINA remote server does not advertise allowed tool "${toolName}".`,
        };
      }
      return { ok: true };
    }

    const listRes = await this.callHostedMcpJsonRpc("tools/list", {}, signal);
    if (!listRes.ok) {
      return {
        ok: false,
        rateLimited: listRes.rateLimited,
        warning: listRes.warning ?? "GLOBAL_LEXIFINA tools/list failed.",
      };
    }

    const rawTools =
      listRes.result &&
      typeof listRes.result === "object" &&
      Array.isArray((listRes.result as { tools?: unknown[] }).tools)
        ? ((listRes.result as { tools: Array<{ name?: unknown }> }).tools)
        : [];
    const advertised = new Set(
      rawTools
        .map((t) => (typeof t?.name === "string" ? t.name : ""))
        .filter((n) => ALLOWED_TOOL_SET.has(n)),
    );
    this.verifiedTools = advertised.size > 0 ? advertised : null;
    this.toolsValidated = true;

    if (this.verifiedTools && !this.verifiedTools.has(toolName)) {
      return {
        ok: false,
        rateLimited: false,
        warning: `GLOBAL_LEXIFINA remote tools/list did not expose "${toolName}".`,
      };
    }
    return { ok: true };
  }

  /**
   * Reads Lexifina's public `manifest.json` under the strict rate limiter.
   * Refuses outbound network calls in `"fixture"` mode or when disabled.
   */
  public async fetchManifest(signal?: AbortSignal): Promise<{
    entries: LexifinaManifestCorpusEntry[];
    snapshot: AcquisitionSnapshot | null;
    warnings: string[];
  }> {
    const warnings: string[] = [GLOBAL_LEXIFINA_SECONDARY_WARNING];
    if (this.mode === "fixture" || this.fallbackSecondary === "disabled") {
      return { entries: [], snapshot: null, warnings };
    }
    const slot = this.tryAcquireRateLimitSlot();
    if (!slot.ok) {
      warnings.push(slot.reason);
      return { entries: [], snapshot: null, warnings };
    }
    try {
      const res = await fetchWithSnapshot(this.manifestUrl, {
        sourceId: this.sourceId,
        method: "GET",
        headers: { "User-Agent": POLITE_USER_AGENT, Accept: "application/json" },
        timeoutMs: this.timeoutMs,
        signal,
        fetchFn: this.fetchFn,
        rightsNote: GLOBAL_LEXIFINA_SECONDARY_WARNING,
        licenseUrl: NL_BW_7_670_FIXTURE.licenseUrl,
      });
      if (res.status === 429) {
        warnings.push("rate_limited: Lexifina manifest.json returned HTTP 429.");
        return { entries: [], snapshot: res.snapshot, warnings };
      }
      if (!res.ok) {
        warnings.push(`Lexifina manifest.json returned HTTP ${res.status}.`);
        return { entries: [], snapshot: res.snapshot, warnings };
      }
      const parsed = JSON.parse(res.bodyText) as
        | LexifinaManifestCorpusEntry[]
        | { corpora?: LexifinaManifestCorpusEntry[]; countries?: LexifinaManifestCorpusEntry[] };
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.corpora)
          ? parsed.corpora
          : Array.isArray(parsed.countries)
            ? parsed.countries
            : [];
      return { entries: list, snapshot: res.snapshot, warnings };
    } catch (err) {
      warnings.push(
        `Lexifina manifest fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { entries: [], snapshot: null, warnings };
    } finally {
      this.releaseRateLimitSlot();
    }
  }

  private parseMcpToolContent(result: unknown): Array<{
    title: string;
    jurisdiction_id: string;
    citation_id: string;
    anchor: string;
    language: string;
    text: string;
    official_publisher_url: string | null;
    effective_from: string | null;
  }> {
    if (!result || typeof result !== "object") return [];
    const rec = result as {
      content?: Array<{ type?: string; text?: string }>;
      items?: unknown[];
      results?: unknown[];
    };

    const normalizeCandidate = (raw: unknown, idx: number) => {
      if (!raw || typeof raw !== "object") return null;
      const r = raw as Record<string, unknown>;
      const text = String(r.text ?? r.content ?? r.excerpt ?? r.body ?? "").trim();
      if (!text) return null;
      const title = String(r.title ?? r.law ?? r.corpus ?? `Lexifina Provision ${idx + 1}`).trim();
      const jurisdictionId = String(
        r.jurisdiction_id ?? r.country ?? r.jurisdiction ?? GLOBAL_LEXIFINA_JURISDICTION_ID,
      ).trim();
      const citationId = String(r.id ?? r.citation_id ?? r.path ?? `${jurisdictionId}/${idx + 1}`).trim();
      const anchor = String(r.anchor ?? r.provision ?? r.article ?? `provision-${idx + 1}`).trim();
      const language = String(r.language ?? "en").trim();
      const rawUrl = r.official_url ?? r.official_publisher_url ?? r.url;
      const officialUrl =
        typeof rawUrl === "string" && /^https?:\/\//i.test(rawUrl) ? rawUrl : null;
      const eff = typeof r.effective_from === "string" ? r.effective_from : null;
      return {
        title,
        jurisdiction_id: jurisdictionId,
        citation_id: citationId,
        anchor,
        language,
        text,
        official_publisher_url: officialUrl,
        effective_from: eff,
      };
    };

    const out: ReturnType<GlobalLexifinaAdapter["parseMcpToolContent"]> = [];
    const directArr = Array.isArray(rec.items)
      ? rec.items
      : Array.isArray(rec.results)
        ? rec.results
        : null;
    if (directArr) {
      directArr.forEach((entry, idx) => {
        const norm = normalizeCandidate(entry, idx);
        if (norm) out.push(norm);
      });
      return out;
    }

    if (Array.isArray(rec.content)) {
      rec.content.forEach((chunk, idx) => {
        if (chunk?.type !== "text" || typeof chunk.text !== "string") return;
        const trimmed = chunk.text.trim();
        if (!trimmed) return;
        try {
          const parsedJson = JSON.parse(trimmed) as unknown;
          if (Array.isArray(parsedJson)) {
            parsedJson.forEach((entry, i) => {
              const norm = normalizeCandidate(entry, i);
              if (norm) out.push(norm);
            });
            return;
          }
          if (parsedJson && typeof parsedJson === "object") {
            const obj = parsedJson as { items?: unknown[]; results?: unknown[] };
            const innerArr = Array.isArray(obj.items)
              ? obj.items
              : Array.isArray(obj.results)
                ? obj.results
                : [parsedJson];
            innerArr.forEach((entry, i) => {
              const norm = normalizeCandidate(entry, i);
              if (norm) out.push(norm);
            });
            return;
          }
        } catch {
          // Plain markdown/text tool response
        }
        out.push({
          title: `Lexifina Secondary Passage ${idx + 1}`,
          jurisdiction_id: GLOBAL_LEXIFINA_JURISDICTION_ID,
          citation_id: `mcp-content-${idx + 1}`,
          anchor: `passage-${idx + 1}`,
          language: "en",
          text: trimmed,
          official_publisher_url: null,
          effective_from: null,
        });
      });
    }

    return out;
  }

  // -------------------------------------------------------------------------
  // SourceAdapter: search()
  // -------------------------------------------------------------------------

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const scope = resolveWorkspaceScope(query.workspace_scope);
    const filtersApplied: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const warnings: string[] = [GLOBAL_LEXIFINA_SECONDARY_WARNING];

    // Hard zero-private-egress guard: NEVER return data or call network for private:* workspaces
    if (scope !== "public") {
      filtersApplied.push("workspace_scope");
      warnings.push(GLOBAL_LEXIFINA_PRIVATE_SCOPE_WARNING);
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }

    if (this.fallbackSecondary === "disabled") {
      warnings.push("GLOBAL_LEXIFINA secondary fallback is disabled by configuration.");
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }

    if (query.jurisdictions?.length) {
      filtersApplied.push("jurisdictions");
      const allPrimaryCovered = query.jurisdictions.every((j) =>
        isPrimaryCoveredJurisdiction(j),
      );
      if (this.fallbackSecondary === "on_no_primary" && allPrimaryCovered) {
        warnings.push(
          `GLOBAL_LEXIFINA skipped (${this.fallbackSecondary}): requested jurisdiction(s) [${query.jurisdictions.join(", ")}] are covered by primary official adapters.`,
        );
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: this.mode === "fixture",
        };
      }
    }

    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);

    // Deterministic offline fixture mode: ZERO outbound network calls!
    if (this.mode === "fixture") {
      return this.searchFixture(query, limit, filtersApplied, filtersUnsupported, warnings);
    }

    // Live / Hybrid mode: bounded outbound request under strict rate limiter
    if (this.transportKind === "manifest") {
      const manifestRes = await this.fetchManifest(signal);
      warnings.push(...manifestRes.warnings.filter((w) => w !== GLOBAL_LEXIFINA_SECONDARY_WARNING));
      const matchedEntries = manifestRes.entries
        .filter((entry) => {
          const hay = `${entry.id} ${entry.country ?? ""} ${entry.jurisdiction_id ?? ""} ${entry.title ?? ""}`;
          return scoreTextMatch(query.query, hay) > 0;
        })
        .slice(0, limit);

      const items: LexifinaSearchItem[] = [];
      for (let i = 0; i < matchedEntries.length; i++) {
        const entry = matchedEntries[i]!;
        if (!manifestRes.snapshot) continue;
        const jId = entry.jurisdiction_id ?? entry.country ?? GLOBAL_LEXIFINA_JURISDICTION_ID;
        const text = `${entry.title ?? entry.id} (${jId}) — Lexifina manifest catalogue entry; verify full text at official publisher URL.`;
        const built = this.buildSecondaryEntities({
          jurisdictionId: jId,
          language: entry.language ?? "en",
          title: entry.title ?? entry.id,
          citationId: entry.id,
          anchor: "manifest-entry",
          text,
          versionTag: "manifest",
          versionLabel: "Lexifina manifest secondary entry",
          effectiveFrom: null,
          effectiveTo: null,
          status: "unknown",
          isLatest: true,
          officialPublisherUrl: entry.official_url ?? null,
          lexifinaUrl: entry.raw_url ?? this.manifestUrl,
          snapshot: manifestRes.snapshot,
          sequenceIndex: i + 1,
          workspaceScope: "public",
          extractionMethod: "lexifina_manifest_json_secondary",
        });
        items.push({
          work: built.work,
          version: built.version,
          rendition: built.rendition,
          fragment: built.fragment,
          snapshot: manifestRes.snapshot,
          score: scoreTextMatch(query.query, built.work.canonical_title, text) || 0.5,
          snippet: makeSnippet(text),
          temporal_caveat: GLOBAL_LEXIFINA_SECONDARY_WARNING,
          source_authority: "secondary_third_party",
          fallback_secondary: this.fallbackSecondary,
          official_publisher_url: entry.official_url ?? null,
        });
      }

      if (items.length === 0 && this.mode === "hybrid") {
        return this.searchFixture(query, limit, filtersApplied, filtersUnsupported, warnings);
      }

      return {
        source_id: this.sourceId,
        items,
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: false,
      };
    }

    // Hosted MCP JSON-RPC transport (tools/list validation -> tools/call search_law)
    const toolGate = await this.ensureMcpToolAllowed("search_law", signal);
    if (!toolGate.ok) {
      warnings.push(toolGate.warning);
      if (this.mode === "hybrid" && !toolGate.rateLimited) {
        return this.searchFixture(query, limit, filtersApplied, filtersUnsupported, warnings);
      }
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

    const callRes = await this.callHostedMcpJsonRpc(
      "tools/call",
      {
        name: "search_law",
        arguments: {
          query: query.query,
          ...(query.jurisdictions?.[0] ? { country: query.jurisdictions[0] } : {}),
          ...(query.as_of ? { as_of: query.as_of } : {}),
          limit,
        },
      },
      signal,
    );

    if (!callRes.ok || !callRes.snapshot) {
      if (callRes.warning) warnings.push(callRes.warning);
      if (this.mode === "hybrid" && !callRes.rateLimited) {
        return this.searchFixture(query, limit, filtersApplied, filtersUnsupported, warnings);
      }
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

    const parsedHits = this.parseMcpToolContent(callRes.result).slice(0, limit);
    const items: LexifinaSearchItem[] = parsedHits.map((hit, idx) => {
      const jId =
        hit.jurisdiction_id !== GLOBAL_LEXIFINA_JURISDICTION_ID
          ? hit.jurisdiction_id
          : query.jurisdictions?.[0] ?? GLOBAL_LEXIFINA_JURISDICTION_ID;
      const built = this.buildSecondaryEntities({
        jurisdictionId: jId,
        language: hit.language,
        title: hit.title,
        citationId: hit.citation_id,
        anchor: hit.anchor,
        text: hit.text,
        versionTag: query.as_of ? `as-of-${query.as_of}` : "hosted-mcp",
        versionLabel: "Lexifina hosted MCP secondary result",
        effectiveFrom: hit.effective_from,
        effectiveTo: null,
        status: "unknown",
        isLatest: true,
        officialPublisherUrl: hit.official_publisher_url,
        lexifinaUrl: this.baseUrl,
        snapshot: callRes.snapshot!,
        sequenceIndex: idx + 1,
        workspaceScope: "public",
        extractionMethod: "lexifina_hosted_mcp_search_law_secondary",
      });
      return {
        work: built.work,
        version: built.version,
        rendition: built.rendition,
        fragment: built.fragment,
        snapshot: callRes.snapshot!,
        score: scoreTextMatch(query.query, built.work.canonical_title, hit.text) || 0.5,
        snippet: makeSnippet(hit.text),
        temporal_caveat: GLOBAL_LEXIFINA_SECONDARY_WARNING,
        source_authority: "secondary_third_party",
        fallback_secondary: this.fallbackSecondary,
        official_publisher_url: hit.official_publisher_url,
      };
    });

    return {
      source_id: this.sourceId,
      items,
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: false,
    };
  }

  private searchFixture(
    query: AdapterSearchQuery,
    limit: number,
    filtersApplied: string[],
    filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }>,
    warnings: string[],
  ): AdapterSearchResult {
    if (
      query.jurisdictions?.length &&
      !query.jurisdictions.some((j) =>
        ["nl-national", "nl", "netherlands", "global-multi"].includes(j.toLowerCase()),
      )
    ) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
        warnings,
        fixture_backed: true,
      };
    }

    const bundle = this.buildFixtureBundle(query.as_of);
    const matchScore = scoreTextMatch(
      query.query,
      bundle.work.canonical_title,
      bundle.fragment.anchor,
      bundle.fragment.original_text,
      "Netherlands BW 7:670 opzegverbod ziekte zwangerschap",
    );

    const items: LexifinaSearchItem[] =
      matchScore > 0 && limit > 0
        ? [
            {
              work: bundle.work,
              version: bundle.selectedVersion,
              rendition: bundle.rendition,
              fragment: bundle.fragment,
              snapshot: bundle.snapshot,
              score: matchScore,
              snippet: makeSnippet(bundle.fragment.original_text),
              temporal_caveat: GLOBAL_LEXIFINA_SECONDARY_WARNING,
              source_authority: "secondary_third_party",
              fallback_secondary: this.fallbackSecondary,
              official_publisher_url: NL_BW_7_670_FIXTURE.officialPublisherUrl,
            },
          ]
        : [];

    return {
      source_id: this.sourceId,
      items,
      next_cursor: null,
      filters_applied: filtersApplied,
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  // -------------------------------------------------------------------------
  // SourceAdapter: fetch()
  // -------------------------------------------------------------------------

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const scope = resolveWorkspaceScope(request.workspace_scope);
    const warnings: string[] = [GLOBAL_LEXIFINA_SECONDARY_WARNING];

    if (scope !== "public") {
      warnings.push(GLOBAL_LEXIFINA_PRIVATE_SCOPE_WARNING);
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }

    if (this.fallbackSecondary === "disabled") {
      warnings.push("GLOBAL_LEXIFINA secondary fallback is disabled by configuration.");
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: this.mode === "fixture",
      };
    }

    const pubId = (request.publisher_identifier ?? request.work_id ?? "").trim();

    if (this.mode === "fixture") {
      return this.fetchFixture(pubId, request.as_of, warnings);
    }

    // Live / Hybrid MCP `find_provision` or `read_law`
    const toolName: LexifinaAllowedTool = request.anchor ? "find_provision" : "read_law";
    const toolGate = await this.ensureMcpToolAllowed(toolName, signal);
    if (!toolGate.ok) {
      warnings.push(toolGate.warning);
      if (this.mode === "hybrid" && !toolGate.rateLimited) {
        return this.fetchFixture(pubId, request.as_of, warnings);
      }
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: false,
      };
    }

    const callRes = await this.callHostedMcpJsonRpc(
      "tools/call",
      {
        name: toolName,
        arguments: {
          law: pubId,
          ...(request.anchor ? { provision: request.anchor } : {}),
          ...(request.as_of ? { as_of: request.as_of } : {}),
        },
      },
      signal,
    );

    if (!callRes.ok || !callRes.snapshot) {
      if (callRes.warning) warnings.push(callRes.warning);
      if (this.mode === "hybrid" && !callRes.rateLimited) {
        return this.fetchFixture(pubId, request.as_of, warnings);
      }
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: false,
      };
    }

    const hits = this.parseMcpToolContent(callRes.result);
    if (hits.length === 0) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [callRes.snapshot],
        warnings,
        fixture_backed: false,
      };
    }

    const first = hits[0]!;
    const built = this.buildSecondaryEntities({
      jurisdictionId: first.jurisdiction_id,
      language: first.language,
      title: first.title,
      citationId: first.citation_id,
      anchor: first.anchor,
      text: first.text,
      versionTag: request.as_of ? `as-of-${request.as_of}` : "hosted-mcp",
      versionLabel: "Lexifina hosted MCP secondary result",
      effectiveFrom: first.effective_from,
      effectiveTo: null,
      status: "unknown",
      isLatest: true,
      officialPublisherUrl: first.official_publisher_url,
      lexifinaUrl: this.baseUrl,
      snapshot: callRes.snapshot,
      sequenceIndex: 1,
      workspaceScope: "public",
      extractionMethod: `lexifina_hosted_mcp_${toolName}_secondary`,
    });

    return {
      source_id: this.sourceId,
      found: true,
      work: built.work,
      version: built.version,
      renditions: [built.rendition],
      fragments: [built.fragment],
      snapshots: [callRes.snapshot],
      warnings,
      fixture_backed: false,
    };
  }

  private fetchFixture(
    pubId: string,
    asOf: string | undefined,
    warnings: string[],
  ): AdapterFetchResult {
    const bundle = this.buildFixtureBundle(asOf);
    const matchesNlFixture =
      pubId === "" ||
      pubId === bundle.work.work_id ||
      /bw|7:670|670|netherlands|nl\/|opzegverbod/i.test(pubId);

    if (!matchesNlFixture) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [
          ...warnings,
          `GLOBAL_LEXIFINA fixture mode bundles only Netherlands BW 7:670 historical lookup sample (got "${pubId}").`,
        ],
        fixture_backed: true,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: bundle.work,
      version: bundle.selectedVersion,
      renditions: [bundle.rendition],
      fragments: [bundle.fragment],
      snapshots: [bundle.snapshot],
      warnings,
      fixture_backed: true,
    };
  }

  // -------------------------------------------------------------------------
  // SourceAdapter: history()
  // -------------------------------------------------------------------------

  public async history(
    request: AdapterHistoryRequest,
  ): Promise<AdapterHistoryResult> {
    const bundle = this.buildFixtureBundle(request.requested_date);
    const requestedDate = request.requested_date;
    const unsupported = Boolean(
      requestedDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) &&
        requestedDate < "2015-07-01",
    );

    return {
      source_id: this.sourceId,
      work_id: request.work_id || bundle.work.work_id,
      history_mode: "partial_revisions",
      supported_range: {
        from: "2015-07-01",
        to: null,
        complete: false,
        note: GLOBAL_LEXIFINA_SECONDARY_WARNING,
      },
      unsupported_date_requested: unsupported,
      versions: bundle.versions,
      caveats: [
        GLOBAL_LEXIFINA_SECONDARY_WARNING,
        ...(unsupported
          ? [
              `Requested date ${requestedDate} precedes Lexifina secondary fixture history start (2015-07-01).`,
            ]
          : []),
      ],
      fixture_backed: true,
    };
  }

  // -------------------------------------------------------------------------
  // SourceAdapter: healthCheck()
  // -------------------------------------------------------------------------

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date(this.clockFn()).toISOString();
    const t0 = Date.now();
    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: Date.now() - t0,
        detail: `GLOBAL_LEXIFINA fixture mode active (secondary fallback=${this.fallbackSecondary}; zero network calls; Netherlands BW 7:670 offline sample ready).`,
      };
    }

    const toolCheck = await this.ensureMcpToolAllowed("search_law", signal);
    return {
      source_id: this.sourceId,
      lifecycle_status: this.record.lifecycle_status,
      operational_ingestion_gate: this.record.operational_ingestion_gate,
      status: toolCheck.ok ? "healthy" : "degraded",
      checked_at: checkedAt,
      latency_ms: Date.now() - t0,
      detail: toolCheck.ok
        ? `GLOBAL_LEXIFINA secondary MCP endpoint reachable (${this.baseUrl}); rate limits enforced (${this.maxInFlight} in-flight, ${this.maxPerMinute}/min, ${this.maxPerDay}/day).`
        : toolCheck.warning,
    };
  }
}
