import type {
  AdapterFetchRequest,
  AdapterFetchResult,
  AdapterHealthCheckResult,
  AdapterSearchItem,
  AdapterSearchQuery,
  AdapterSearchResult,
  ComplianceGateStatus,
  Fragment,
  LanguageRendition,
  LegalVersion,
  LegalWork,
  SourceAdapter,
  SourceRecord,
} from "../../contracts/index.js";
import {
  type AdapterMode,
  type GlobalAdapterOptions,
  NORMALIZATION_VERSION,
  buildDefaultComplianceGate,
  deterministicId,
  fetchWithSnapshot,
  loadGlobalFixture,
  loadSourceRecord,
  makeSnippet,
  normalizeLegalText,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

// ===========================================================================
// 1. US_COURTLISTENER (Free Law Project CourtListener REST API v4)
// ===========================================================================

const COURTLISTENER_API_V4_BASE = "https://www.courtlistener.com/api/rest/v4";
const COURTLISTENER_TERMS_URL = "https://www.courtlistener.com/terms/";
export const COURTLISTENER_MISSING_TOKEN_WARNING =
  "US_COURTLISTENER v4 /search/ requires COURTLISTENER_API_TOKEN (anonymous HTTP 401)";

export interface CourtListenerCourt {
  id: string;
  resource_uri: string;
  citation_string?: string;
  short_name?: string;
  full_name: string;
  url?: string;
  start_date?: string | null;
  end_date?: string | null;
  jurisdiction?: string;
  in_use?: boolean;
}

interface CourtListenerCourtsResponse {
  count?: number;
  results?: CourtListenerCourt[];
}

interface CourtListenerSearchHit {
  cluster_id?: number;
  id?: number;
  caseName?: string;
  court?: string;
  court_id?: string;
  citation?: string[];
  dateFiled?: string | null;
  absolute_url?: string;
  snippet?: string;
  status?: string;
}

interface CourtListenerSearchResponse {
  count?: number;
  results?: CourtListenerSearchHit[];
}

export class CourtListenerAdapter implements SourceAdapter {
  public readonly sourceId = "US_COURTLISTENER";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  private getApiToken(): string | undefined {
    const env = this.options.env ?? process.env;
    const token = env.COURTLISTENER_API_TOKEN?.trim();
    return token ? token : undefined;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    const hasToken = Boolean(this.getApiToken());
    return buildDefaultComplianceGate(this.record, {
      gate: hasToken ? "permitted_with_api_key" : "blocked_by_authentication",
      live_requests_allowed: hasToken,
      fixture_fallback_allowed: true,
      auth_configured: hasToken,
      reason: hasToken
        ? "US_COURTLISTENER v4 /search/ enabled with user-provided COURTLISTENER_API_TOKEN (and public /courts/ metadata works anonymously)."
        : `${COURTLISTENER_MISSING_TOKEN_WARNING}; public /courts/ metadata directory remains anonymously readable.`,
    });
  }

  /**
   * Public /api/rest/v4/courts/ metadata works anonymously without COURTLISTENER_API_TOKEN.
   */
  public async listCourts(
    filterQuery?: string,
    signal?: AbortSignal,
  ): Promise<{ courts: CourtListenerCourt[]; totalCount: number; fixture_backed: boolean; warnings: string[] }> {
    const warnings: string[] = [];

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        const res = await fetchWithSnapshot(`${COURTLISTENER_API_V4_BASE}/courts/`, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "CourtListener REST API v4 public /courts/ directory (anonymous HTTP 200).",
          licenseUrl: COURTLISTENER_TERMS_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const parsed = JSON.parse(res.bodyText) as CourtListenerCourtsResponse;
        const all = parsed.results ?? [];
        const courts = filterQuery
          ? all.filter((c) => scoreTextMatch(filterQuery, c.full_name, c.short_name ?? "", c.id, c.citation_string ?? "") > 0)
          : all;
        return {
          courts,
          totalCount: parsed.count ?? all.length,
          fixture_backed: false,
          warnings,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `US_COURTLISTENER live /courts/ fetch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return { courts: [], totalCount: 0, fixture_backed: false, warnings };
        }
        warnings.push(
          `Live /courts/ request failed; fell back to verified Phase 0 courts fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const fix = loadGlobalFixture(
      this.sourceId,
      "us_courtlistener_v4_courts_sample.json",
      this.options.fixturesDir,
    );
    const parsed = JSON.parse(fix.text) as CourtListenerCourtsResponse;
    const all = parsed.results ?? [];
    const courts = filterQuery
      ? all.filter((c) => scoreTextMatch(filterQuery, c.full_name, c.short_name ?? "", c.id, c.citation_string ?? "") > 0)
      : all;
    return {
      courts,
      totalCount: parsed.count ?? all.length,
      fixture_backed: true,
      warnings,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const token = this.getApiToken();
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);
    const limit = query.limit ?? 10;

    if (!token) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [COURTLISTENER_MISSING_TOKEN_WARNING],
        fixture_backed: this.mode === "fixture",
      };
    }

    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [
          "US_COURTLISTENER is in fixture mode; set mode=\"live\" or \"hybrid\" with COURTLISTENER_API_TOKEN to execute v4 /search/ queries (public /courts/ metadata is available via listCourts() / fetch()).",
        ],
        fixture_backed: true,
      };
    }

    const url = `${COURTLISTENER_API_V4_BASE}/search/?q=${encodeURIComponent(query.query)}&type=o`;
    try {
      const res = await fetchWithSnapshot(url, {
        sourceId: this.sourceId,
        headers: {
          Accept: "application/json",
          Authorization: `Token ${token}`,
        },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        rightsNote: "CourtListener REST API v4 authenticated opinion search (Free Law Project).",
        licenseUrl: COURTLISTENER_TERMS_URL,
      });

      if (res.accessBlocked || !res.ok) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: [],
          warnings: [
            `US_COURTLISTENER v4 /search/ returned HTTP ${res.status}: ${res.blockReason ?? "request rejected"}`,
          ],
          fixture_backed: false,
        };
      }

      const data = JSON.parse(res.bodyText) as CourtListenerSearchResponse;
      const items: AdapterSearchItem[] = (data.results ?? []).slice(0, limit).map((hit, idx) => {
        const caseId = String(hit.cluster_id ?? hit.id ?? idx);
        const workId = deterministicId("work", this.sourceId, `opinion-${caseId}`);
        const caseUrl = hit.absolute_url
          ? hit.absolute_url.startsWith("http")
            ? hit.absolute_url
            : `https://www.courtlistener.com${hit.absolute_url}`
          : `https://www.courtlistener.com/opinion/${caseId}/`;
        const title = hit.caseName ?? `CourtListener Opinion ${caseId}`;
        const dateFiled = hit.dateFiled?.slice(0, 10) ?? null;

        const work: LegalWork = {
          work_id: workId,
          jurisdiction_id: "us-all",
          issuing_body: hit.court ?? hit.court_id ?? "U.S. Court (CourtListener)",
          document_kind: "case",
          authority_level: hit.court_id === "scotus" ? "judicial_binding_or_guiding" : "judicial_persuasive",
          authority_evidence: `CourtListener REST API v4 opinion search result (${hit.court ?? "court unspecified"}, citation=${hit.citation?.join("; ") ?? "n/a"}).`,
          publisher_identifiers: {
            courtlistener_id: caseId,
            ...(hit.court_id ? { court_id: hit.court_id } : {}),
            ...(hit.citation?.length ? { citations: hit.citation.join("; ") } : {}),
          },
          canonical_title: title,
          original_language: "en",
          workspace_scope: workspaceScope,
          source_id: this.sourceId,
          official_url: caseUrl,
        };

        const verId = deterministicId("ver", workId, dateFiled ?? "undated");
        const version: LegalVersion = {
          version_id: verId,
          work_id: workId,
          version_label: dateFiled ? `Filed ${dateFiled}` : "Opinion",
          publisher_version_id: caseId,
          enacted_date: null,
          published_date: dateFiled,
          effective_from: dateFiled,
          effective_to: null,
          decision_date: dateFiled,
          observed_at: res.snapshot.retrieved_at,
          temporal_granularity: dateFiled ? "day" : "unknown",
          temporal_uncertainty: null,
          status: "in_force",
          status_source: `CourtListener v4 status=${hit.status ?? "unknown"}`,
          history_mode: "metadata_only",
          is_latest_in_history: true,
          supported_history_range: {
            from: dateFiled,
            to: dateFiled,
            complete: false,
            note: "CourtListener search snippet metadata; verify subsequent appellate treatment separately.",
          },
        };

        const renId = deterministicId("ren", verId, "en");
        const rendition: LanguageRendition = {
          rendition_id: renId,
          version_id: verId,
          language: "en",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: caseUrl,
          content_type: "application/json",
        };

        const snippetClean = stripXmlTags(hit.snippet ?? title);
        const fragment: Fragment = {
          fragment_id: deterministicId("frag", renId, "search-snippet"),
          rendition_id: renId,
          version_id: verId,
          work_id: workId,
          anchor: "search-snippet",
          parent_headings: [work.issuing_body, title],
          sequence_index: idx,
          original_text: snippetClean,
          normalized_text: normalizeLegalText(snippetClean),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "courtlistener_v4_search_json",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: caseUrl,
          snapshot_hash: res.snapshot.sha256,
          text_authority: "publisher_summary",
        };

        return {
          work,
          version,
          rendition,
          fragment,
          snapshot: res.snapshot,
          score: Math.max(0.5, scoreTextMatch(query.query, title, snippetClean)),
          snippet: makeSnippet(snippetClean),
          temporal_caveat: null,
        };
      });

      return {
        source_id: this.sourceId,
        items,
        next_cursor: null,
        filters_applied: ["authenticated_v4_search"],
        filters_unsupported: [],
        warnings: [],
        fixture_backed: false,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [
          `US_COURTLISTENER v4 /search/ failed: ${err instanceof Error ? err.message : String(err)}`,
        ],
        fixture_backed: false,
      };
    }
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const pubId = (request.publisher_identifier ?? "").trim();

    // Public court metadata lookup works anonymously (e.g. "court:scotus" or "scotus")
    const courtId = pubId.replace(/^court:/i, "").toLowerCase();
    const courtsRes = await this.listCourts(courtId || "scotus", signal);
    const court = courtsRes.courts.find((c) => c.id.toLowerCase() === courtId) ?? courtsRes.courts[0];

    if (court) {
      const fix = loadGlobalFixture(
        this.sourceId,
        "us_courtlistener_v4_courts_sample.json",
        this.options.fixturesDir,
      );
      const workId = deterministicId("work", this.sourceId, `court-${court.id}`);
      const work: LegalWork = {
        work_id: workId,
        jurisdiction_id: "us-all",
        issuing_body: court.full_name,
        document_kind: "other",
        authority_level: "unknown",
        authority_evidence: `CourtListener public /courts/ metadata record (${court.id}, citation_string=${court.citation_string ?? "n/a"}).`,
        publisher_identifiers: {
          court_id: court.id,
          resource_uri: court.resource_uri,
          ...(court.citation_string ? { citation_string: court.citation_string } : {}),
        },
        canonical_title: court.full_name,
        original_language: "en",
        workspace_scope: workspaceScope,
        source_id: this.sourceId,
        official_url: court.resource_uri,
      };
      const verId = deterministicId("ver", workId, court.start_date ?? "metadata");
      const version: LegalVersion = {
        version_id: verId,
        work_id: workId,
        version_label: "Court metadata record",
        publisher_version_id: court.id,
        enacted_date: court.start_date ?? null,
        published_date: null,
        effective_from: court.start_date ?? null,
        effective_to: court.end_date ?? null,
        decision_date: null,
        observed_at: fix.snapshot.retrieved_at,
        temporal_granularity: court.start_date ? "day" : "unknown",
        temporal_uncertainty: null,
        status: court.in_use === false ? "historical" : "in_force",
        status_source: "CourtListener /api/rest/v4/courts/",
        history_mode: "metadata_only",
        is_latest_in_history: true,
        supported_history_range: {
          from: court.start_date ?? null,
          to: court.end_date ?? null,
          complete: false,
          note: "Court directory metadata only; opinion search requires COURTLISTENER_API_TOKEN.",
        },
      };
      const renId = deterministicId("ren", verId, "en");
      const rendition: LanguageRendition = {
        rendition_id: renId,
        version_id: verId,
        language: "en",
        rendition_kind: "original_authoritative",
        source_rendition_id: null,
        official_url: court.resource_uri,
        content_type: "application/json",
      };
      const text = `${court.full_name} (${court.id}, ${court.citation_string ?? "n/a"}, jurisdiction=${court.jurisdiction ?? "n/a"}, started=${court.start_date ?? "n/a"}).`;
      const fragment: Fragment = {
        fragment_id: deterministicId("frag", renId, "court-metadata"),
        rendition_id: renId,
        version_id: verId,
        work_id: workId,
        anchor: `court-${court.id}`,
        parent_headings: ["CourtListener Courts Directory", court.full_name],
        sequence_index: 0,
        original_text: text,
        normalized_text: normalizeLegalText(text),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "courtlistener_v4_courts_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: court.resource_uri,
        snapshot_hash: fix.snapshot.sha256,
        text_authority: "publisher_summary",
      };
      return {
        source_id: this.sourceId,
        found: true,
        work,
        version,
        renditions: [rendition],
        fragments: [fragment],
        snapshots: [fix.snapshot],
        warnings: this.getApiToken() ? courtsRes.warnings : [...courtsRes.warnings, COURTLISTENER_MISSING_TOKEN_WARNING],
        fixture_backed: courtsRes.fixture_backed,
      };
    }

    return {
      source_id: this.sourceId,
      found: false,
      work: null,
      version: null,
      renditions: [],
      fragments: [],
      snapshots: [],
      warnings: this.getApiToken()
        ? ["Requested CourtListener record not found."]
        : [COURTLISTENER_MISSING_TOKEN_WARNING],
      fixture_backed: true,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const token = this.getApiToken();

    if (!token) {
      return {
        source_id: this.sourceId,
        lifecycle_status: "access_blocked",
        operational_ingestion_gate: "blocked_by_authentication",
        status: "blocked",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: `${COURTLISTENER_MISSING_TOKEN_WARNING}; public /courts/ metadata works anonymously.`,
      };
    }

    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: "permitted_with_api_key",
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: "COURTLISTENER_API_TOKEN configured; adapter currently in fixture mode.",
      };
    }

    try {
      const res = await fetchWithSnapshot(`${COURTLISTENER_API_V4_BASE}/search/?q=copyright&type=o`, {
        sourceId: this.sourceId,
        headers: {
          Accept: "application/json",
          Authorization: `Token ${token}`,
        },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: COURTLISTENER_TERMS_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: res.ok ? "live_probe_passed" : "access_blocked",
        operational_ingestion_gate: res.ok ? "permitted_with_api_key" : "blocked_by_authentication",
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Authenticated CourtListener v4 /search/ returned HTTP ${res.status}.`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: "permitted_with_api_key",
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `CourtListener live healthCheck error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

// ===========================================================================
// 2. FR_LEGIFRANCE (DILA Légifrance via PISTE OAuth2 API)
// ===========================================================================

const PISTE_OAUTH_TOKEN_URL = "https://oauth.piste.gouv.fr/api/oauth/token";
const PISTE_LEGIFRANCE_SEARCH_URL =
  "https://api.piste.gouv.fr/dila/legifrance/lf-engine-app/search";
const PISTE_LEGIFRANCE_DOCS_URL = "https://www.data.gouv.fr/dataservices/legifrance";
export const LEGIFRANCE_BLOCKED_WARNING =
  "FR_LEGIFRANCE is access_blocked: PISTE OAuth2 credentials (PISTE_CLIENT_ID and PISTE_CLIENT_SECRET) are required; www.legifrance.gouv.fr is Cloudflare-protected (HTTP 403) and is never scraped.";

interface PisteOAuthTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
}

interface LegifranceSearchResultItem {
  titles?: Array<{ id?: string; cid?: string; title?: string }>;
  text?: string;
  nature?: string;
  etat?: string;
  datePublication?: string | null;
  id?: string;
}

interface LegifranceSearchResponse {
  results?: LegifranceSearchResultItem[];
}

export class LegifranceAdapter implements SourceAdapter {
  public readonly sourceId = "FR_LEGIFRANCE";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  private getCredentials(): {
    clientId?: string;
    clientSecret?: string;
    accessToken?: string;
    configured: boolean;
  } {
    const env = this.options.env ?? process.env;
    const clientId = env.PISTE_CLIENT_ID?.trim() || undefined;
    const clientSecret = env.PISTE_CLIENT_SECRET?.trim() || undefined;
    const accessToken = env.PISTE_ACCESS_TOKEN?.trim() || undefined;
    const configured = Boolean(accessToken || (clientId && clientSecret));
    return { clientId, clientSecret, accessToken, configured };
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    const creds = this.getCredentials();
    return buildDefaultComplianceGate(this.record, {
      gate: creds.configured ? "permitted_with_api_key" : "blocked_by_authentication",
      live_requests_allowed: creds.configured,
      fixture_fallback_allowed: false,
      auth_configured: creds.configured,
      reason: creds.configured
        ? "FR_LEGIFRANCE configured with user-provided PISTE OAuth2 credentials (api.piste.gouv.fr; www.legifrance.gouv.fr is never scraped)."
        : LEGIFRANCE_BLOCKED_WARNING,
    });
  }

  private async resolveBearerToken(signal?: AbortSignal): Promise<string> {
    const creds = this.getCredentials();
    if (creds.accessToken) return creds.accessToken;
    if (!creds.clientId || !creds.clientSecret) {
      throw new Error(LEGIFRANCE_BLOCKED_WARNING);
    }

    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      scope: "openid",
    }).toString();

    const tokenRes = await fetchWithSnapshot(PISTE_OAUTH_TOKEN_URL, {
      sourceId: this.sourceId,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
      timeoutMs: this.options.timeoutMs,
      signal,
      fetchFn: this.options.fetchFn,
      rightsNote: "PISTE OAuth2 client_credentials token exchange for DILA Légifrance API.",
      licenseUrl: PISTE_LEGIFRANCE_DOCS_URL,
    });

    if (!tokenRes.ok) {
      throw new Error(`PISTE OAuth2 token exchange failed with HTTP ${tokenRes.status}`);
    }
    const parsed = JSON.parse(tokenRes.bodyText) as PisteOAuthTokenResponse;
    if (!parsed.access_token) {
      throw new Error("PISTE OAuth2 response did not include access_token");
    }
    return parsed.access_token;
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const creds = this.getCredentials();
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);
    const limit = query.limit ?? 10;

    if (!creds.configured) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [LEGIFRANCE_BLOCKED_WARNING],
        fixture_backed: false,
      };
    }

    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [
          "FR_LEGIFRANCE has no offline Phase 0 corpus fixtures (blocked_by_authentication during T012); use mode=\"live\" with valid PISTE OAuth2 credentials.",
        ],
        fixture_backed: false,
      };
    }

    try {
      const bearer = await this.resolveBearerToken(signal);
      const payload = JSON.stringify({
        fond: "CODE_ETAT",
        recherche: {
          champs: [{ typeChamp: "ALL", criteres: [{ typeRecherche: "UN_DES_MOTS", valeur: query.query, operateur: "ET" }], operateur: "ET" }],
          pageNumber: 1,
          pageSize: limit,
          operateur: "ET",
          sort: "PERTINENCE",
        },
      });

      const res = await fetchWithSnapshot(PISTE_LEGIFRANCE_SEARCH_URL, {
        sourceId: this.sourceId,
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`,
        },
        body: payload,
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        rightsNote: "DILA Légifrance PISTE API under Licence Ouverte v2.0 (Etalab).",
        licenseUrl: PISTE_LEGIFRANCE_DOCS_URL,
      });

      if (res.accessBlocked || !res.ok) {
        return {
          source_id: this.sourceId,
          items: [],
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: [],
          warnings: [
            `FR_LEGIFRANCE PISTE API returned HTTP ${res.status}: ${res.blockReason ?? "request rejected"}`,
          ],
          fixture_backed: false,
        };
      }

      const data = JSON.parse(res.bodyText) as LegifranceSearchResponse;
      const items: AdapterSearchItem[] = (data.results ?? []).slice(0, limit).map((hit, idx) => {
        const titleObj = hit.titles?.[0];
        const cid = titleObj?.cid ?? titleObj?.id ?? hit.id ?? `result-${idx}`;
        const title = titleObj?.title ?? `Légifrance Record ${cid}`;
        const workId = deterministicId("work", this.sourceId, cid);
        const pubDate = hit.datePublication?.slice(0, 10) ?? null;
        const officialUrl = `https://www.legifrance.gouv.fr/codes/id/${encodeURIComponent(cid)}`;

        const work: LegalWork = {
          work_id: workId,
          jurisdiction_id: "fr-national",
          issuing_body: "Direction de l'information légale et administrative (DILA / Légifrance PISTE)",
          document_kind: "statute",
          authority_level: "primary_legislation",
          authority_evidence: `Official French DILA Légifrance PISTE API record (${cid}, nature=${hit.nature ?? "CODE"}, Licence Ouverte v2.0).`,
          publisher_identifiers: {
            legifrance_cid: cid,
            ...(hit.etat ? { etat: hit.etat } : {}),
          },
          canonical_title: title,
          original_language: "fr",
          workspace_scope: workspaceScope,
          source_id: this.sourceId,
          official_url: officialUrl,
        };

        const verId = deterministicId("ver", workId, pubDate ?? hit.etat ?? "current");
        const version: LegalVersion = {
          version_id: verId,
          work_id: workId,
          version_label: hit.etat ?? "VIGUEUR",
          publisher_version_id: cid,
          enacted_date: pubDate,
          published_date: pubDate,
          effective_from: pubDate,
          effective_to: null,
          decision_date: null,
          observed_at: res.snapshot.retrieved_at,
          temporal_granularity: pubDate ? "day" : "unknown",
          temporal_uncertainty: null,
          status: hit.etat === "ABROGE" ? "repealed" : "in_force",
          status_source: `Légifrance PISTE API etat=${hit.etat ?? "VIGUEUR"}`,
          history_mode: "in_force_timeline",
          is_latest_in_history: true,
          supported_history_range: {
            from: pubDate,
            to: pubDate,
            complete: false,
            note: "Retrieved via authenticated PISTE Légifrance API.",
          },
        };

        const renId = deterministicId("ren", verId, "fr");
        const rendition: LanguageRendition = {
          rendition_id: renId,
          version_id: verId,
          language: "fr",
          rendition_kind: "original_authoritative",
          source_rendition_id: null,
          official_url: officialUrl,
          content_type: "application/json",
        };

        const text = stripXmlTags(hit.text ?? title);
        const fragment: Fragment = {
          fragment_id: deterministicId("frag", renId, "piste-search-hit"),
          rendition_id: renId,
          version_id: verId,
          work_id: workId,
          anchor: cid,
          parent_headings: [title],
          sequence_index: idx,
          original_text: text,
          normalized_text: normalizeLegalText(text),
          normalization_version: NORMALIZATION_VERSION,
          extraction_method: "piste_legifrance_api_json",
          is_ocr: false,
          uncertainty_spans: [],
          official_url: officialUrl,
          snapshot_hash: res.snapshot.sha256,
          text_authority: "authoritative_text",
        };

        return {
          work,
          version,
          rendition,
          fragment,
          snapshot: res.snapshot,
          score: Math.max(0.5, scoreTextMatch(query.query, title, text)),
          snippet: makeSnippet(text),
          temporal_caveat: null,
        };
      });

      return {
        source_id: this.sourceId,
        items,
        next_cursor: null,
        filters_applied: ["piste_oauth2_authenticated"],
        filters_unsupported: [],
        warnings: [],
        fixture_backed: false,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        items: [],
        next_cursor: null,
        filters_applied: [],
        filters_unsupported: [],
        warnings: [
          `FR_LEGIFRANCE PISTE API request failed: ${err instanceof Error ? err.message : String(err)}`,
        ],
        fixture_backed: false,
      };
    }
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const creds = this.getCredentials();
    if (!creds.configured) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: [LEGIFRANCE_BLOCKED_WARNING],
        fixture_backed: false,
      };
    }

    const searchRes = await this.search(
      {
        query: request.publisher_identifier ?? request.work_id ?? "Code civil",
        limit: 1,
        workspace_scope: request.workspace_scope,
      },
      signal,
    );
    const first = searchRes.items[0];
    if (!first) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings: searchRes.warnings,
        fixture_backed: searchRes.fixture_backed,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: first.work,
      version: first.version,
      renditions: [first.rendition],
      fragments: [first.fragment],
      snapshots: [first.snapshot],
      warnings: searchRes.warnings,
      fixture_backed: searchRes.fixture_backed,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const creds = this.getCredentials();

    if (!creds.configured) {
      return {
        source_id: this.sourceId,
        lifecycle_status: "access_blocked",
        operational_ingestion_gate: "blocked_by_authentication",
        status: "blocked",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: LEGIFRANCE_BLOCKED_WARNING,
      };
    }

    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: "permitted_with_api_key",
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: "PISTE OAuth2 credentials configured; adapter currently in fixture mode.",
      };
    }

    try {
      const started = Date.now();
      await this.resolveBearerToken(signal);
      return {
        source_id: this.sourceId,
        lifecycle_status: "live_probe_passed",
        operational_ingestion_gate: "permitted_with_api_key",
        status: "healthy",
        checked_at: checkedAt,
        latency_ms: Date.now() - started,
        detail: "PISTE OAuth2 token acquisition succeeded for FR_LEGIFRANCE.",
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: "access_blocked",
        operational_ingestion_gate: "blocked_by_authentication",
        status: "blocked",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `PISTE OAuth2 healthCheck failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
