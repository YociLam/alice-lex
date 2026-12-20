import type {
  AcquisitionSnapshot,
  DocumentKind,
  Fragment,
  HistoryMode,
  LanguageRendition,
  LegalVersion,
  LegalWork,
  OperationalIngestionGate,
  SourceLifecycleStatus,
  SourceRecord,
  SupportedHistoryRange,
  TreatyRecord,
  WorkspaceScope,
} from "./entities.js";

export interface ComplianceGateStatus {
  source_id: string;
  gate: OperationalIngestionGate;
  live_requests_allowed: boolean;
  fixture_fallback_allowed: boolean;
  auth_configured: boolean;
  robots_txt_compliant: boolean;
  reason: string;
}

export interface AdapterSearchQuery {
  query: string;
  jurisdictions?: string[];
  document_kinds?: DocumentKind[];
  as_of?: string;
  languages?: string[];
  limit?: number;
  cursor?: string;
  workspace_scope?: WorkspaceScope;
}

export interface AdapterSearchItem {
  work: LegalWork;
  version: LegalVersion;
  rendition: LanguageRendition;
  fragment: Fragment;
  snapshot: AcquisitionSnapshot;
  score: number;
  snippet: string;
  temporal_caveat: string | null;
}

export interface AdapterSearchResult {
  source_id: string;
  items: AdapterSearchItem[];
  next_cursor: string | null;
  filters_applied: string[];
  filters_unsupported: Array<{ filter: string; value: unknown; reason: string }>;
  warnings: string[];
  fixture_backed: boolean;
}

export interface AdapterFetchRequest {
  work_id?: string;
  publisher_identifier?: string;
  version_id?: string;
  anchor?: string;
  language?: string;
  as_of?: string;
  workspace_scope?: WorkspaceScope;
}

export interface AdapterFetchResult {
  source_id: string;
  found: boolean;
  work: LegalWork | null;
  version: LegalVersion | null;
  renditions: LanguageRendition[];
  fragments: Fragment[];
  snapshots: AcquisitionSnapshot[];
  warnings: string[];
  fixture_backed: boolean;
}

export interface AdapterHistoryRequest {
  work_id: string;
  publisher_identifier?: string;
  requested_date?: string;
}

export interface AdapterHistoryResult {
  source_id: string;
  work_id: string;
  history_mode: HistoryMode;
  supported_range: SupportedHistoryRange;
  unsupported_date_requested: boolean;
  versions: LegalVersion[];
  caveats: string[];
  fixture_backed: boolean;
}

export interface AdapterTreatyStatusRequest {
  treaty_query_or_id: string;
  participants?: string[];
  include_reservations?: boolean;
}

export interface AdapterTreatyStatusResult {
  source_id: string;
  found: boolean;
  treaty: TreatyRecord | null;
  fields_retrieved: string[];
  missing_fields: string[];
  warnings: string[];
  fixture_backed: boolean;
}

export interface AdapterHealthCheckResult {
  source_id: string;
  lifecycle_status: SourceLifecycleStatus;
  operational_ingestion_gate: OperationalIngestionGate;
  status: "healthy" | "degraded" | "blocked" | "fixture_only";
  checked_at: string;
  latency_ms: number | null;
  detail: string;
}

/**
 * Clean source-adapter boundary implemented independently by T040 (CN) and T050 (Global) workers.
 */
export interface SourceAdapter {
  readonly sourceId: string;

  capabilities(): SourceRecord;

  complianceGate(): ComplianceGateStatus;

  search(query: AdapterSearchQuery, signal?: AbortSignal): Promise<AdapterSearchResult>;

  fetch(request: AdapterFetchRequest, signal?: AbortSignal): Promise<AdapterFetchResult>;

  history?(
    request: AdapterHistoryRequest,
    signal?: AbortSignal,
  ): Promise<AdapterHistoryResult>;

  treatyStatus?(
    request: AdapterTreatyStatusRequest,
    signal?: AbortSignal,
  ): Promise<AdapterTreatyStatusResult>;

  healthCheck(signal?: AbortSignal): Promise<AdapterHealthCheckResult>;
}
