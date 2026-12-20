import type {
  AcquisitionSnapshot,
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
} from "./http-client.js";

const GOVINFO_BULKDATA_ROOT = "https://www.govinfo.gov/bulkdata/json";
const GOVINFO_API_BASE = "https://api.govinfo.gov";
const GOVINFO_POLICY_URL = "https://www.govinfo.gov/about/policies#copyright";

interface BulkDataFileEntry {
  displayLabel: string;
  folder?: boolean;
  formattedLastModifiedTime?: string;
  justFileName?: string;
  link: string;
  name: string;
}

interface BulkDataDirectory {
  files?: BulkDataFileEntry[];
}

interface GovInfoApiCollection {
  collectionCode: string;
  collectionName: string;
  packageCount?: number;
  granuleCount?: number | null;
}

interface GovInfoApiCollectionsResponse {
  collections?: GovInfoApiCollection[];
}

export class UsGovinfoAdapter implements SourceAdapter {
  public readonly sourceId = "US_GOVINFO";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  private getApiKey(): string | undefined {
    const env = this.options.env ?? process.env;
    const key = env.GOVINFO_API_KEY?.trim();
    return key ? key : undefined;
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    const hasKey = Boolean(this.getApiKey());
    return buildDefaultComplianceGate(this.record, {
      live_requests_allowed: true, // Public bulkdata works with zero credentials
      auth_configured: hasKey,
      reason: hasKey
        ? "US_GOVINFO configured with user-provided GOVINFO_API_KEY (bulkdata + api.govinfo.gov REST endpoints enabled)."
        : "US_GOVINFO running in bulkdata_only_without_api_key mode: public /bulkdata/json works anonymously, while api.govinfo.gov REST endpoints require user-provided GOVINFO_API_KEY (17 U.S.C. 105 public domain).",
    });
  }

  private entryToSearchItem(
    entry: BulkDataFileEntry,
    snapshot: AcquisitionSnapshot,
    workspaceScope: LegalWork["workspace_scope"],
    score: number,
    parentCollection?: string,
  ): AdapterSearchItem {
    const code = parentCollection ? `${parentCollection}/${entry.name}` : entry.name;
    const workId = deterministicId("work", this.sourceId, code);
    const isRegulation = /CFR|FR|ECFR/i.test(code);
    const title = parentCollection
      ? `${parentCollection} Annual Edition ${entry.displayLabel}`
      : `${entry.displayLabel} (${entry.name})`;

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "us-federal",
      issuing_body: "U.S. Government Publishing Office (GovInfo)",
      document_kind: isRegulation ? "regulation" : "statute",
      authority_level: isRegulation ? "secondary_legislation" : "primary_legislation",
      authority_evidence: `Official U.S. GPO GovInfo public bulk data collection (${code}; 17 U.S.C. 105 U.S. federal government public domain).`,
      publisher_identifiers: {
        govinfo_collection: code,
        bulkdata_url: entry.link,
        ...(entry.formattedLastModifiedTime
          ? { last_modified: entry.formattedLastModifiedTime }
          : {}),
      },
      canonical_title: title,
      original_language: "en",
      workspace_scope: workspaceScope,
      source_id: this.sourceId,
      official_url: entry.link,
    };

    const yearMatch = /\b(19\d{2}|20\d{2})\b/.exec(entry.name);
    const versionId = deterministicId("ver", workId, yearMatch?.[1] ?? entry.name);
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: yearMatch?.[1]
        ? `Annual snapshot ${yearMatch[1]}`
        : `Collection index (${entry.formattedLastModifiedTime ?? "latest"})`,
      publisher_version_id: code,
      enacted_date: null,
      published_date: yearMatch?.[1] ?? null,
      effective_from: yearMatch?.[1] ? `${yearMatch[1]}-01-01` : null,
      effective_to: null,
      decision_date: null,
      observed_at: snapshot.retrieved_at,
      temporal_granularity: yearMatch?.[1] ? "year" : "unknown",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: "govinfo.gov/bulkdata/json public index",
      history_mode: "partial_revisions",
      is_latest_in_history: true,
      supported_history_range: {
        from: parentCollection === "CFR" ? "1996-01-01" : null,
        to: "2026-12-14",
        complete: false,
        note: "GovInfo bulkdata provides collection-level annual/session XML/JSON snapshots without API key; api.govinfo.gov requires GOVINFO_API_KEY.",
      },
    };

    const renId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: entry.link,
      content_type: "application/json",
    };

    const text = `GovInfo Public Bulk Data: ${title}. Directory URL: ${entry.link}. Last modified: ${entry.formattedLastModifiedTime ?? "n/a"}.`;
    const fragment: Fragment = {
      fragment_id: deterministicId("frag", renId, "bulkdata-entry"),
      rendition_id: renId,
      version_id: versionId,
      work_id: workId,
      anchor: `collection-${code.replace(/[^A-Za-z0-9_-]/g, "-")}`,
      parent_headings: ["U.S. GPO GovInfo Bulk Data", title],
      sequence_index: 0,
      original_text: text,
      normalized_text: normalizeLegalText(text),
      normalization_version: NORMALIZATION_VERSION,
      extraction_method: "govinfo_bulkdata_json",
      is_ocr: false,
      uncertainty_spans: [],
      official_url: entry.link,
      snapshot_hash: snapshot.sha256,
      text_authority: "publisher_summary",
    };

    return {
      work,
      version,
      rendition,
      fragment,
      snapshot,
      score,
      snippet: makeSnippet(text),
      temporal_caveat: null,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const warnings: string[] = [];
    const filtersUnsupported: Array<{ filter: string; value: unknown; reason: string }> = [];
    const limit = query.limit ?? 10;
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);
    const apiKey = this.getApiKey();

    if (!apiKey) {
      warnings.push(
        "bulkdata_only_without_api_key: GOVINFO_API_KEY is unset; api.govinfo.gov REST search/collections is disabled and only zero-key public /bulkdata/json discovery is active.",
      );
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      try {
        // When GOVINFO_API_KEY is configured, unlock official api.govinfo.gov/collections
        if (apiKey) {
          const apiRes = await fetchWithSnapshot(`${GOVINFO_API_BASE}/collections`, {
            sourceId: this.sourceId,
            headers: {
              Accept: "application/json",
              "X-Api-Key": apiKey,
            },
            timeoutMs: this.options.timeoutMs,
            signal,
            fetchFn: this.options.fetchFn,
            rightsNote: "Official api.govinfo.gov collections query using user-provided GOVINFO_API_KEY.",
            licenseUrl: GOVINFO_POLICY_URL,
          });
          if (apiRes.ok) {
            const parsed = JSON.parse(apiRes.bodyText) as GovInfoApiCollectionsResponse;
            const items: AdapterSearchItem[] = [];
            for (const col of parsed.collections ?? []) {
              const score = scoreTextMatch(query.query, col.collectionName, col.collectionCode);
              if (score <= 0) continue;
              items.push(
                this.entryToSearchItem(
                  {
                    displayLabel: `${col.collectionName} (${col.packageCount ?? 0} packages)`,
                    name: col.collectionCode,
                    link: `${GOVINFO_BULKDATA_ROOT}/${encodeURIComponent(col.collectionCode)}`,
                  },
                  apiRes.snapshot,
                  workspaceScope,
                  score,
                ),
              );
            }
            items.sort((a, b) => b.score - a.score);
            return {
              source_id: this.sourceId,
              items: items.slice(0, limit),
              next_cursor: null,
              filters_applied: ["api_govinfo_authenticated"],
              filters_unsupported: filtersUnsupported,
              warnings,
              fixture_backed: false,
            };
          }
          warnings.push(
            `api.govinfo.gov/collections returned HTTP ${apiRes.status} (${apiRes.blockReason ?? "fallback to public bulkdata"}).`,
          );
        }

        // Zero-key public bulkdata JSON discovery
        const res = await fetchWithSnapshot(GOVINFO_BULKDATA_ROOT, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "U.S. GPO GovInfo zero-key public bulkdata JSON index (17 U.S.C. 105).",
          licenseUrl: GOVINFO_POLICY_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const root = JSON.parse(res.bodyText) as BulkDataDirectory;
        const items: AdapterSearchItem[] = [];
        for (const entry of root.files ?? []) {
          const score = scoreTextMatch(query.query, entry.displayLabel, entry.name);
          if (score > 0) {
            items.push(this.entryToSearchItem(entry, res.snapshot, workspaceScope, score));
          }
        }
        items.sort((a, b) => b.score - a.score);
        return {
          source_id: this.sourceId,
          items: items.slice(0, limit),
          next_cursor: null,
          filters_applied: [],
          filters_unsupported: filtersUnsupported,
          warnings,
          fixture_backed: false,
        };
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `US_GOVINFO live query failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return {
            source_id: this.sourceId,
            items: [],
            next_cursor: null,
            filters_applied: [],
            filters_unsupported: filtersUnsupported,
            warnings,
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live US_GOVINFO request failed; fell back to verified Phase 0 bulkdata fixtures (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const rootFix = loadGlobalFixture(
      this.sourceId,
      "us_govinfo_bulkdata_root.json",
      this.options.fixturesDir,
    );
    const cfrFix = loadGlobalFixture(
      this.sourceId,
      "us_govinfo_bulkdata_cfr.json",
      this.options.fixturesDir,
    );
    const rootDir = JSON.parse(rootFix.text) as BulkDataDirectory;
    const cfrDir = JSON.parse(cfrFix.text) as BulkDataDirectory;

    const items: AdapterSearchItem[] = [];
    for (const entry of rootDir.files ?? []) {
      const score = scoreTextMatch(query.query, entry.displayLabel, entry.name, "govinfo bulkdata");
      if (score > 0) {
        items.push(this.entryToSearchItem(entry, rootFix.snapshot, workspaceScope, score));
      }
    }
    for (const entry of cfrDir.files ?? []) {
      if (entry.name === "resources") continue;
      const score = scoreTextMatch(
        query.query,
        `CFR ${entry.displayLabel}`,
        "Code of Federal Regulations",
        entry.name,
      );
      if (score > 0) {
        items.push(this.entryToSearchItem(entry, cfrFix.snapshot, workspaceScope, score, "CFR"));
      }
    }

    items.sort((a, b) => b.score - a.score);
    return {
      source_id: this.sourceId,
      items: items.slice(0, limit),
      next_cursor: null,
      filters_applied: [],
      filters_unsupported: filtersUnsupported,
      warnings,
      fixture_backed: true,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const warnings: string[] = [];
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    const apiKey = this.getApiKey();
    const collection = (request.publisher_identifier ?? "CFR").toUpperCase().replace(/[^A-Z0-9/_-]/g, "");

    if (!apiKey) {
      warnings.push(
        "bulkdata_only_without_api_key: GOVINFO_API_KEY is unset; returning public bulkdata directory metadata only.",
      );
    }

    if (collection === "USCODE") {
      warnings.push(
        "USCODE is not hosted under /bulkdata/json/USCODE (HTTP 404 observed in Phase 0); use api.govinfo.gov with GOVINFO_API_KEY or Office of the Law Revision Counsel.",
      );
    }

    if (this.mode === "live" || this.mode === "hybrid") {
      const targetUrl = `${GOVINFO_BULKDATA_ROOT}/${collection}`;
      try {
        const res = await fetchWithSnapshot(targetUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "application/json" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          licenseUrl: GOVINFO_POLICY_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const dir = JSON.parse(res.bodyText) as BulkDataDirectory;
        const first = dir.files?.[0];
        if (first) {
          const item = this.entryToSearchItem(first, res.snapshot, workspaceScope, 1, collection);
          return {
            source_id: this.sourceId,
            found: true,
            work: item.work,
            version: item.version,
            renditions: [item.rendition],
            fragments: [item.fragment],
            snapshots: [res.snapshot],
            warnings,
            fixture_backed: false,
          };
        }
      } catch (err) {
        if (this.mode === "live") {
          warnings.push(
            `US_GOVINFO live bulkdata fetch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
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
      }
    }

    const searchRes = await this.search({
      query: collection || "CFR",
      limit: 5,
      workspace_scope: workspaceScope,
    });
    const best = searchRes.items[0];
    if (!best) {
      return {
        source_id: this.sourceId,
        found: false,
        work: null,
        version: null,
        renditions: [],
        fragments: [],
        snapshots: [],
        warnings,
        fixture_backed: true,
      };
    }

    return {
      source_id: this.sourceId,
      found: true,
      work: best.work,
      version: best.version,
      renditions: [best.rendition],
      fragments: [best.fragment],
      snapshots: [best.snapshot],
      warnings,
      fixture_backed: true,
    };
  }

  public async healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult> {
    const checkedAt = new Date().toISOString();
    const hasKey = Boolean(this.getApiKey());

    if (this.mode === "fixture") {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "fixture_only",
        checked_at: checkedAt,
        latency_ms: 0,
        detail: hasKey
          ? "Running in fixture mode (GOVINFO_API_KEY configured for live REST API)."
          : "Running in fixture mode (bulkdata_only_without_api_key: GOVINFO_API_KEY unset).",
      };
    }

    try {
      const res = await fetchWithSnapshot(GOVINFO_BULKDATA_ROOT, {
        sourceId: this.sourceId,
        headers: { Accept: "application/json" },
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: GOVINFO_POLICY_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: hasKey
          ? `Live GovInfo bulkdata HTTP ${res.status}; GOVINFO_API_KEY configured.`
          : `Live GovInfo bulkdata HTTP ${res.status} (bulkdata_only_without_api_key).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live US_GOVINFO probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
