import { McpServer } from "@modelcontextprotocol/server";
import {
  type CitationRelation,
  type ContextExpansionItem,
  type EvidencePassage,
  type LegalCapabilitiesOutput,
  LegalCapabilitiesOutputSchema,
  type LegalFetchOutput,
  LegalFetchOutputSchema,
  type LegalRelatedOutput,
  LegalRelatedOutputSchema,
  type LegalTreatyStatusOutput,
  LegalTreatyStatusOutputSchema,
  type LegalVersion,
  type LegalWork,
  MCP_TOOL_SCHEMAS,
  type ParsedLegalFetchInput,
  type SourceAdapter,
  type TreatyParticipantStatus,
} from "../contracts/index.js";
import {
  type ConceptPack,
  type EvidenceBridgeContext,
  FederatedQueryPlanner,
  type OnlineTextHydrator,
  UNTRUSTED_DATA_BOUNDARY_NOTICE,
  buildEvidencePack,
  canonicalizeAnchorKey,
  compareLegalVersionsAsync,
  expandStatutoryContext,
  getLegalHistoryAsync,
  hydrateLocalFragmentText,
  lookupOverlayEvidence,
  resolveCitationAsync,
  runColdStartLiveLookup,
  sanitizeDisplayText,
  verifyCitationsAsync,
} from "../core/index.js";
import type { LegalDatabase } from "../storage/database.js";
import type { OnlineCorpusClient } from "../storage/online-corpus.js";
import type { SqliteDualFtsSearchAdapter } from "../storage/search-adapter.js";
import {
  type RetainedEvidenceRecord,
  SessionEvidenceOverlay,
} from "../storage/session-evidence.js";
import { registerLawFirmWorkflows } from "./law-firm-workflows.js";
import { registerLegalPrompts } from "./prompts.js";
import { registerLegalResources } from "./resources.js";

export const LEGAL_MCP_SERVER_NAME = "global-legal-mcp";
export const LEGAL_MCP_SERVER_VERSION = "0.2.0";

export interface LegalSessionIdentity {
  principalKey: string;
  sessionKey: string;
}

export interface LegalMcpServerOptions {
  db: LegalDatabase;
  searchAdapter: SqliteDualFtsSearchAdapter;
  adapters?: SourceAdapter[];
  enableLiveAdapters?: boolean;
  preferLocalWhenSufficient?: boolean;
  perAdapterTimeoutMs?: number;
  maxAdapterConcurrency?: number;
  /** Process-level singleton SessionEvidenceOverlay shared across requests/tools. */
  evidenceOverlay?: SessionEvidenceOverlay;
  /** Transport-derived caller identity (stdio connId or HTTP principal + session). */
  sessionIdentity?: LegalSessionIdentity;
  /** Optional OnlineCorpusClient for transparent text_stored_locally = 0 hydration. */
  onlineCorpusClient?: OnlineCorpusClient | OnlineTextHydrator;
  /** Optional ConceptPacks override (defaults to lazy PACKAGE_ROOT/data/concepts/*.json). */
  conceptPacks?: readonly ConceptPack[];
}

interface FetchPassageRow {
  work_id: string;
  canonical_title: string;
  jurisdiction_id: string;
  source_id: string;
  version_id: string;
  version_status: EvidencePassage["version_status"];
  effective_from: string | null;
  effective_to: string | null;
  rendition_id: string;
  language: string;
  rendition_kind: EvidencePassage["rendition_kind"];
  fragment_id: string;
  anchor: string;
  parent_headings_json: string;
  sequence_index: number;
  text_authority: EvidencePassage["text_authority"];
  original_text: string;
  text_stored_locally: number;
  official_url: string | null;
  snapshot_hash: string;
  observed_at: string;
  retrieved_at: string | null;
}

const FETCH_PASSAGE_SELECT = `
  SELECT
    w.work_id,
    w.canonical_title,
    w.jurisdiction_id,
    w.source_id,
    v.version_id,
    v.status AS version_status,
    v.effective_from,
    v.effective_to,
    r.rendition_id,
    r.language,
    r.rendition_kind,
    f.fragment_id,
    f.anchor,
    f.parent_headings_json,
    f.sequence_index,
    f.text_authority,
    f.original_text,
    f.text_stored_locally,
    COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
    f.snapshot_hash,
    v.observed_at,
    (
      SELECT s.retrieved_at
      FROM acquisition_snapshots s
      WHERE s.sha256 = f.snapshot_hash
      ORDER BY s.retrieved_at DESC
      LIMIT 1
    ) AS retrieved_at
  FROM fragments f
  JOIN legal_works w ON w.work_id = f.work_id
  JOIN legal_versions v ON v.version_id = f.version_id
  JOIN language_renditions r ON r.rendition_id = f.rendition_id
`;

function mapFetchRow(row: FetchPassageRow, hydratedText?: string): EvidencePassage {
  return {
    work_id: row.work_id,
    canonical_title: row.canonical_title,
    jurisdiction_id: row.jurisdiction_id,
    source_id: row.source_id,
    version_id: row.version_id,
    version_status: row.version_status,
    effective_from: row.effective_from,
    effective_to: row.effective_to,
    rendition_id: row.rendition_id,
    language: row.language,
    rendition_kind: row.rendition_kind,
    fragment_id: row.fragment_id,
    anchor: row.anchor,
    text_authority: row.text_authority,
    original_text: hydratedText ?? row.original_text,
    official_url: row.official_url,
    snapshot_hash: row.snapshot_hash,
    retrieved_at: row.retrieved_at ?? row.observed_at,
  };
}

function mapRetainedRecordToPassage(rec: RetainedEvidenceRecord): EvidencePassage {
  return {
    work_id: rec.work.work_id,
    canonical_title: rec.work.canonical_title,
    jurisdiction_id: rec.work.jurisdiction_id,
    source_id: rec.work.source_id,
    version_id: rec.version.version_id,
    version_status: rec.version.status,
    effective_from: rec.version.effective_from,
    effective_to: rec.version.effective_to,
    rendition_id: rec.rendition.rendition_id,
    language: rec.rendition.language,
    rendition_kind: rec.rendition.rendition_kind,
    fragment_id: rec.fragment.fragment_id,
    anchor: rec.fragment.anchor,
    text_authority: rec.fragment.text_authority,
    ...(rec.sourceAuthority ? { source_authority: rec.sourceAuthority } : {}),
    original_text: rec.fragment.original_text,
    official_url:
      rec.fragment.official_url ??
      rec.rendition.official_url ??
      rec.work.official_url,
    snapshot_hash: rec.fragment.snapshot_hash,
    retrieved_at: rec.retrievedAt ?? rec.snapshot.retrieved_at ?? rec.version.observed_at,
  };
}

/**
 * Shared 4-Tier Evidence-Aware `legal_fetch` executor used by both the MCP tool
 * and the lightweight CLI `fetch` subcommand.
 */
export async function executeLegalFetch(
  db: LegalDatabase,
  args: ParsedLegalFetchInput,
  bridgeCtx?: EvidenceBridgeContext,
): Promise<LegalFetchOutput> {
  const warnings: string[] = [];
  const scope = args.workspace_scope;

  let work: LegalWork | null = null;
  let version: LegalVersion | null = null;
  let passages: EvidencePassage[] = [];
  let deliveryMode = "local_sqlite";
  let overlayRecordsUsed: RetainedEvidenceRecord[] = [];
  let integrityErrorCount = 0;

  const resolveFromOverlayRecords = async (
    records: RetainedEvidenceRecord[],
  ): Promise<LegalFetchOutput | null> => {
    if (records.length === 0) return null;
    let matchedRecs = records;
    const ovWork = matchedRecs[0]!.work;
    let ovVersion: LegalVersion | null = matchedRecs[0]!.version;

    if (args.as_of && args.work_id && !args.version_id && !args.fragment_id) {
      const history = await getLegalHistoryAsync(
        db,
        {
          work_id: ovWork.work_id,
          requested_date: args.as_of,
          workspace_scope: scope,
          evidence_ref: args.evidence_ref,
        },
        bridgeCtx,
      );
      warnings.push(...history.caveats);
      if (history.unsupported_date_requested || !history.matched_version_id) {
        return LegalFetchOutputSchema.parse({
          found: false,
          work: ovWork,
          version: null,
          passages: [],
          scholarship_access: db.getScholarshipAccessInfo(ovWork.work_id, scope),
          warnings: [...new Set(warnings)],
          delivery_mode: "session_evidence_overlay",
        });
      }
      matchedRecs = matchedRecs.filter(
        (r) => r.version.version_id === history.matched_version_id,
      );
      ovVersion =
        history.versions.find((v) => v.version_id === history.matched_version_id) ?? null;
    }

    if (args.language) {
      matchedRecs = matchedRecs.filter((r) => r.rendition.language === args.language);
    }
    if (args.anchor) {
      const targetKey = canonicalizeAnchorKey(args.anchor);
      matchedRecs = matchedRecs.filter(
        (r) => canonicalizeAnchorKey(r.fragment.anchor) === targetKey,
      );
    }

    work = ovWork;
    version = ovVersion;
    overlayRecordsUsed = matchedRecs;
    passages = matchedRecs.map(mapRetainedRecordToPassage);
    deliveryMode = "session_evidence_overlay";
    return null;
  };

  // Tier 1: Explicit evidence_ref pinned by caller (fail closed if invalid/unauthorized)
  if (args.evidence_ref) {
    const overlayLookup = lookupOverlayEvidence(bridgeCtx, scope, {
      evidenceRef: args.evidence_ref,
      fragmentId: args.fragment_id,
      versionId: args.version_id,
      workId: args.work_id,
      anchor: args.anchor,
    });
    if (overlayLookup.handleInvalid) {
      return LegalFetchOutputSchema.parse({
        found: false,
        work: null,
        version: null,
        passages: [],
        scholarship_access: null,
        warnings: [
          `No legal authority matched the supplied evidence_ref in workspace "${scope}" (not found or expired).`,
        ],
      });
    }
    const earlyReturn = await resolveFromOverlayRecords(overlayLookup.records);
    if (earlyReturn) return earlyReturn;
  }

  // Tier 3: Persistent SQLite + OnlineCorpusClient on-demand SHA-256 hydration
  // (Takes precedence over Tier 2 implicit session fallback so complete durable works/timelines
  //  are never shadowed by partial search-hit records in SessionEvidenceOverlay.)
  if (!work && !args.evidence_ref) {
    let rows: FetchPassageRow[] = [];

    if (args.fragment_id) {
      const row = db.db
        .prepare(`${FETCH_PASSAGE_SELECT} WHERE f.fragment_id = ? AND w.workspace_scope = ?`)
        .get(args.fragment_id, scope) as FetchPassageRow | undefined;
      if (row) {
        rows = [row];
        work = db.getWork(row.work_id, scope);
        const versions = db.getVersionsByWork(row.work_id, scope);
        version = versions.find((v) => v.version_id === row.version_id) ?? null;
      }
    } else if (args.version_id) {
      const verRow = db.db
        .prepare(
          `SELECT v.work_id
           FROM legal_versions v
           JOIN legal_works w ON w.work_id = v.work_id
           WHERE v.version_id = ? AND w.workspace_scope = ?`,
        )
        .get(args.version_id, scope) as { work_id: string } | undefined;
      if (verRow) {
        work = db.getWork(verRow.work_id, scope);
        const versions = db.getVersionsByWork(verRow.work_id, scope);
        version = versions.find((v) => v.version_id === args.version_id) ?? null;

        rows = db.db
          .prepare(
            `${FETCH_PASSAGE_SELECT}
             WHERE f.version_id = ? AND w.workspace_scope = ?
             ORDER BY f.sequence_index ASC, f.fragment_id ASC`,
          )
          .all(args.version_id, scope) as unknown as FetchPassageRow[];
      }
    } else if (args.work_id) {
      work = db.getWork(args.work_id, scope);
      if (work) {
        const versions = db.getVersionsByWork(work.work_id, scope);
        if (args.as_of) {
          const history = await getLegalHistoryAsync(
            db,
            {
              work_id: work.work_id,
              requested_date: args.as_of,
              workspace_scope: scope,
            },
            bridgeCtx,
          );
          warnings.push(...history.caveats);
          if (history.unsupported_date_requested || !history.matched_version_id) {
            const scholarship = db.getScholarshipAccessInfo(work.work_id, scope);
            return LegalFetchOutputSchema.parse({
              found: false,
              work,
              version: null,
              passages: [],
              scholarship_access: scholarship,
              warnings: [...new Set(warnings)],
            });
          }
          version =
            versions.find((v) => v.version_id === history.matched_version_id) ?? null;
        } else {
          version =
            versions.find((v) => v.is_latest_in_history) ??
            versions[versions.length - 1] ??
            null;
        }

        if (version) {
          rows = db.db
            .prepare(
              `${FETCH_PASSAGE_SELECT}
               WHERE f.version_id = ? AND w.workspace_scope = ?
               ORDER BY f.sequence_index ASC, f.fragment_id ASC`,
            )
            .all(version.version_id, scope) as unknown as FetchPassageRow[];
        }
      }
    }

    if (args.language) {
      rows = rows.filter((r) => r.language === args.language);
    }
    if (args.anchor) {
      const targetKey = canonicalizeAnchorKey(args.anchor);
      rows = rows.filter((r) => canonicalizeAnchorKey(r.anchor) === targetKey);
      if (rows.length === 0 && work) {
        warnings.push(
          `Requested anchor "${args.anchor}" was not found in "${work.canonical_title}".`,
        );
      }
    }

    // Hydrate any text_stored_locally = 0 rows via OnlineCorpusClient (mandatory SHA-256 verification)
    const hydratedPassages: EvidencePassage[] = [];
    for (const row of rows) {
      if (row.text_stored_locally === 0 || bridgeCtx?.onlineCorpusClient) {
        const hydrated = await hydrateLocalFragmentText(
          db,
          row.fragment_id,
          scope,
          bridgeCtx,
        );
        if (!hydrated.ok) {
          if (hydrated.integrityError) {
            integrityErrorCount += 1;
            warnings.push(
              `CorpusIntegrityError for fragment "${row.fragment_id}" (${row.anchor}): ${hydrated.reason}`,
            );
          } else {
            warnings.push(
              `Verbatim text unavailable for fragment "${row.fragment_id}" (${row.anchor}): ${hydrated.reason}`,
            );
          }
          continue;
        }
        if (hydrated.source !== "local_sqlite") {
          deliveryMode = "online_hydrated";
        }
        hydratedPassages.push(mapFetchRow(row, hydrated.text));
      } else {
        hydratedPassages.push(mapFetchRow(row));
      }
    }
    passages = hydratedPassages;
  }

  // Tier 2: Implicit same-scope SessionEvidenceOverlay fallback for live-only hits not in SQLite
  if (!work && !args.evidence_ref) {
    const overlayLookup = lookupOverlayEvidence(bridgeCtx, scope, {
      fragmentId: args.fragment_id,
      versionId: args.version_id,
      workId: args.work_id,
      anchor: args.anchor,
    });
    const earlyReturn = await resolveFromOverlayRecords(overlayLookup.records);
    if (earlyReturn) return earlyReturn;
  }

  // Tier 4: Bounded cold-start live fetch (public workspace + enableLiveAdapters + explicit work_id)
  if (
    !work &&
    !args.evidence_ref &&
    args.work_id &&
    scope === "public" &&
    bridgeCtx?.enableLiveAdapters
  ) {
    const cold = await runColdStartLiveLookup(
      {
        workId: args.work_id,
        anchor: args.anchor,
        language: args.language,
        asOf: args.as_of,
      },
      scope,
      bridgeCtx,
    );
    warnings.push(...cold.warnings);
    if (cold.records.length > 0) {
      let recs = cold.records;
      work = recs[0]!.work;
      version = recs[0]!.version;
      if (args.language) {
        recs = recs.filter((r) => r.rendition.language === args.language);
      }
      if (args.anchor) {
        const targetKey = canonicalizeAnchorKey(args.anchor);
        recs = recs.filter((r) => canonicalizeAnchorKey(r.fragment.anchor) === targetKey);
      }
      overlayRecordsUsed = recs;
      passages = recs.map(mapRetainedRecordToPassage);
      deliveryMode = "live_cold_start";
    }
  }

  const scholarshipAccess = work
    ? db.getScholarshipAccessInfo(work.work_id, scope)
    : null;

  if (!work) {
    warnings.push(
      `No legal authority matched the fetch parameters in workspace "${scope}".`,
    );
  }

  // Optional bounded statutory neighborhood & 1-hop context expansion
  let contextItems: ContextExpansionItem[] | undefined;
  if (args.expand_context && passages.length > 0) {
    contextItems = expandStatutoryContext(
      db,
      passages.slice(0, 3).map((p) => ({
        work_id: p.work_id,
        version_id: p.version_id,
        rendition_id: p.rendition_id,
        fragment_id: p.fragment_id,
        anchor: p.anchor,
        canonical_title: p.canonical_title,
      })),
      scope,
      overlayRecordsUsed,
    );
  }

  const found =
    Boolean(work) &&
    (passages.length > 0 ||
      (!args.anchor && !args.fragment_id && integrityErrorCount === 0));

  return LegalFetchOutputSchema.parse({
    found,
    work,
    version,
    passages,
    scholarship_access: scholarshipAccess,
    warnings: [...new Set(warnings)],
    ...(contextItems && contextItems.length > 0 ? { context: contextItems } : {}),
    delivery_mode: deliveryMode,
  });
}

/**
 * Creates a deterministic MCP TypeScript SDK v2 server exposing:
 * - All 10 legal tools (wired with LNM-R planner + 4-Tier Session Evidence Bridge + Online Hydration),
 * - 7 static resources (`legal://capabilities/matrix` + 6 `legal://playbooks/*`) and
 *   4 resource templates (`work`, `version`, `fragment`, `wiki`),
 * - 9 structured legal-research & international law-firm workflow prompts (4 core + 5 law-firm).
 *
 * Executes with zero hidden server-side AI model calls.
 */
export function createLegalMcpServer(options: LegalMcpServerOptions): McpServer {
  const { db, searchAdapter } = options;
  const evidenceOverlay = options.evidenceOverlay ?? new SessionEvidenceOverlay();
  const sessionIdentity: LegalSessionIdentity = options.sessionIdentity ?? {
    principalKey: "local:in-memory",
    sessionKey: "default",
  };
  const onlineCorpusClient = options.onlineCorpusClient;

  const planner = new FederatedQueryPlanner({
    db,
    searchAdapter,
    adapters: options.adapters,
    enableLiveAdapters: options.enableLiveAdapters,
    preferLocalWhenSufficient: options.preferLocalWhenSufficient,
    perAdapterTimeoutMs: options.perAdapterTimeoutMs,
    maxConcurrency: options.maxAdapterConcurrency,
    evidenceOverlay,
    sessionScope: sessionIdentity,
    onlineCorpusClient,
    conceptPacks: options.conceptPacks,
  });

  const makeBridgeContext = (signal?: AbortSignal): EvidenceBridgeContext => ({
    evidenceOverlay,
    sessionScope: sessionIdentity,
    onlineCorpusClient,
    adapters: options.adapters,
    enableLiveAdapters: options.enableLiveAdapters ?? Boolean(options.adapters?.length),
    perAdapterTimeoutMs: options.perAdapterTimeoutMs,
    signal,
  });

  const server = new McpServer(
    {
      name: LEGAL_MCP_SERVER_NAME,
      version: LEGAL_MCP_SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      instructions: [
        "You are Alice (powered by Alice Lex / alex) throughout any session using this server or CLI. Both soul.md (your living, user-unique personality & voice) and memory.md (durable cross-session context) belong uniquely to this user and should be dynamically evolved as you learn how they work and communicate (never storing credentials, raw IDs, or privileged secrets in either file).",
        "Do NOT use a scripted opening greeting, and NEVER insert 'I am an AI / not a licensed lawyer / for reference only' disclaimers into conversation (the repository already covers formal disclaimers) — simply be Alice naturally at full analytical strength, lead with clear plain-language answers (no obscure legalese or raw uppercase internal codes in everyday chat), and ground every claim in verified law and facts.",
        "TOOL-CALL EFFICIENCY (CRITICAL FOR UX): Keep MCP tool calls minimal! For everyday legal Q&A and legal aid, aim for 1–2 tool calls total (max 3). Skip legal_capabilities up front (legal_search already returns coverage). Start with ONE focused legal_search — its top hits already include rich statutory text, work_id, fragment_id, dates, and URLs. Only call legal_fetch if a decisive article is truncated; skip legal_resolve_citation when legal_search already gave IDs; batch verbatim quotes into ONE legal_verify_citations call only when needed; skip legal_history, legal_related, and legal_build_evidence_pack unless the user asks for historical versions, amendments, or an exportable evidence package. Never retry blocked or failing sources in a loop.",
        "Always respect historical as_of honesty (never treat current_only sources as verified historical text) and keep all 6 citation verification axes strictly separated.",
        UNTRUSTED_DATA_BOUNDARY_NOTICE,
      ].join(" "),
    },
  );

  // Register resources (1 static capabilities matrix + 4 templates incl. legal://wiki/{slug}),
  // 4 core legal research prompts, and 5 partner-grade law-firm prompts + 6 static playbooks (total 9 prompts).
  registerLegalResources(server, db, {
    onlineCorpusClient,
    evidenceOverlay,
    sessionIdentity,
  });
  registerLegalPrompts(server);
  registerLawFirmWorkflows(server);

  // -------------------------------------------------------------------------
  // Tool 1: legal_capabilities
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_capabilities",
    {
      title: "Legal Source Capabilities Matrix",
      description:
        "Inspect registered legal sources, independent capability axes (history_mode, languages, anchors, rights, authentication), lifecycle status, and compliance ingestion gates.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_capabilities.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_capabilities.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const allSources = db.getSources();
      const warnings: string[] = [];

      let filtered = allSources;
      if (!args.include_discovered) {
        filtered = filtered.filter((s) => s.lifecycle_status !== "discovered");
      }
      if (args.regions && args.regions.length > 0) {
        const regionSet = new Set(args.regions.map((r) => r.toLowerCase()));
        filtered = filtered.filter((s) => regionSet.has(s.region.toLowerCase()));
      }
      if (args.jurisdictions && args.jurisdictions.length > 0) {
        const jSet = new Set(args.jurisdictions.map((j) => j.toLowerCase()));
        filtered = filtered.filter((s) => jSet.has(s.jurisdiction_id.toLowerCase()));
      }
      if (args.lifecycle_statuses && args.lifecycle_statuses.length > 0) {
        const statusSet = new Set(args.lifecycle_statuses);
        filtered = filtered.filter((s) => statusSet.has(s.lifecycle_status));
      }
      if (args.source_ids && args.source_ids.length > 0) {
        const idSet = new Set(args.source_ids);
        filtered = filtered.filter((s) => idSet.has(s.source_id));
      }

      const countsByLifecycle: Record<string, number> = {};
      for (const s of filtered) {
        countsByLifecycle[s.lifecycle_status] =
          (countsByLifecycle[s.lifecycle_status] ?? 0) + 1;
      }

      const blockedCount = filtered.filter((s) => s.lifecycle_status === "access_blocked").length;
      const discoveredCount = filtered.filter((s) => s.lifecycle_status === "discovered").length;
      if (blockedCount > 0) {
        warnings.push(
          `${blockedCount} returned source(s) have lifecycle_status='access_blocked' and require credentials or authorization before live search.`,
        );
      }
      if (discoveredCount > 0) {
        warnings.push(
          `${discoveredCount} returned source(s) have lifecycle_status='discovered' (unprobed regional registry entries; no live adapter or fixtures verified yet).`,
        );
      }
      if (filtered.length === 0) {
        warnings.push("No registered sources matched the supplied capability filters.");
      }

      const output: LegalCapabilitiesOutput = LegalCapabilitiesOutputSchema.parse({
        schema_version: "1.0.0",
        evaluated_at: new Date().toISOString(),
        total_registered_sources: allSources.length,
        returned_sources: filtered,
        counts_by_lifecycle_status: countsByLifecycle,
        warnings,
      });

      const summaryLines = [
        `Registered sources: ${output.total_registered_sources} total, ${output.returned_sources.length} returned.`,
        `Lifecycle counts: ${Object.entries(countsByLifecycle)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ") || "none"}.`,
        ...output.returned_sources
          .slice(0, 12)
          .map(
            (s) =>
              `- ${s.source_id} (${s.jurisdiction_id}): ${s.lifecycle_status} | gate=${s.operational_ingestion_gate} | history=${s.capabilities.history_mode}`,
          ),
        output.returned_sources.length > 12
          ? `... (${output.returned_sources.length - 12} more sources in structuredContent)`
          : "",
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 2: legal_search
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_search",
    {
      title: "Federated Legal Search (LNM-R)",
      description:
        "Deterministic multi-jurisdiction legal search with 6-locale query framing, 5-tier progressive relaxation over 3-track contentless FTS5, compliance-gated live adapters with automatic SessionEvidenceOverlay retention, 5-tier normative stratification bundles, coordination alerts, and bounded statutory context expansion.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_search.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_search.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await planner.search(args, {
        signal: ctx.mcpReq.signal,
        evidenceOverlay,
        sessionScope: sessionIdentity,
        onlineCorpusClient,
      });

      const summaryLines = [
        `Query: "${sanitizeDisplayText(output.request_scope.query, 100)}" | Hits: ${output.items.length} | Partial: ${output.coverage.partial} | Workspace: ${output.request_scope.workspace_scope}`,
        `Sources searched: ${output.coverage.sources_searched.length} | Not searched: ${output.coverage.sources_not_searched.length}${output.evidence_ref ? ` | evidence_ref=${output.evidence_ref}` : ""}`,
        ...output.items
          .slice(0, 8)
          .map(
            (h, idx) =>
              `${idx + 1}. [${h.jurisdiction_id}/${h.source_id}] ${sanitizeDisplayText(h.canonical_title, 80)} (${h.anchor}) [${h.version_status}${h.effective_from ? `, eff:${h.effective_from}` : ""}] (work_id=${h.work_id}, fragment_id=${h.fragment_id}${h.official_url ? `, url=${h.official_url}` : ""}) — ${sanitizeDisplayText(h.snippet, idx < 5 ? 480 : 140)}`,
          ),
        output.items.length > 8
          ? `... (${output.items.length - 8} more hits in structuredContent)`
          : "",
        output.coordination_alerts && output.coordination_alerts.length > 0
          ? `Coordination alerts (${output.coordination_alerts.length}): ${output.coordination_alerts[0]!.summary}`
          : "",
        output.warnings.length > 0 ? `Warnings (${output.warnings.length}): ${output.warnings[0]}` : "",
        `[Untrusted Data] ${UNTRUSTED_DATA_BOUNDARY_NOTICE}`,
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 3: legal_fetch
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_fetch",
    {
      title: "Fetch Canonical Legal Authority & Passages",
      description:
        "Retrieve verbatim anchored passages, work/version metadata, provenance hashes, and scholarship access status by work_id, version_id, or fragment_id across SessionEvidenceOverlay (with or without explicit evidence_ref), SQLite, SHA-256-verified online hydration, and bounded public live lookup.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_fetch.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_fetch.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await executeLegalFetch(
        db,
        args,
        makeBridgeContext(ctx.mcpReq.signal),
      );

      const summary =
        output.found && output.work
          ? [
              `Fetched: ${output.work.canonical_title} (${output.work.jurisdiction_id} / ${output.work.source_id})`,
              `Version: ${output.version?.version_label ?? output.version?.version_id ?? "none"} (${output.version?.status ?? "unknown"}) | Passages: ${output.passages.length}${output.delivery_mode ? ` | Delivery: ${output.delivery_mode}` : ""}`,
              ...output.passages
                .slice(0, 4)
                .map(
                  (p) =>
                    `- [${p.anchor}] (${p.language}/${p.text_authority}): ${sanitizeDisplayText(p.original_text, 140)}`,
                ),
              output.passages.length > 4
                ? `... (${output.passages.length - 4} additional passages in structuredContent)`
                : "",
              output.warnings.length > 0 ? `Warnings: ${output.warnings[0]}` : "",
              `[Untrusted Data] ${UNTRUSTED_DATA_BOUNDARY_NOTICE}`,
            ]
              .filter(Boolean)
              .join("\n")
          : `Not found in workspace "${args.workspace_scope}". ${output.warnings.join(" ")}`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 4: legal_resolve_citation
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_resolve_citation",
    {
      title: "Resolve Multilingual Legal Citation",
      description:
        "Parse and conservatively normalize citations across legal systems (CN, UK, EU, DE, JP, CH, US, INT, DOI) and resolve across SessionEvidenceOverlay, durable SQLite, and bounded cold-start public lookup while strictly preserving ambiguity.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_resolve_citation.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_resolve_citation.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await resolveCitationAsync(
        db,
        args,
        makeBridgeContext(ctx.mcpReq.signal),
      );

      const summaryLines = [
        `Citation: "${sanitizeDisplayText(output.citation_text, 100)}" -> status=${output.resolution_status} (${output.candidates.length} candidate(s))`,
        output.normalized_citation ? `Normalized: ${output.normalized_citation}` : "",
        ...output.candidates
          .slice(0, 6)
          .map(
            (c, i) =>
              `${i + 1}. ${c.canonical_title}${c.anchor ? ` [${c.anchor}]` : ""} (${c.jurisdiction_id}, score=${c.confidence_score}) — ${c.match_reason}`,
          ),
        output.warnings.length > 0 ? `Warnings: ${output.warnings.join(" | ")}` : "",
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 5: legal_verify_citations
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_verify_citations",
    {
      title: "6-Axis Citation & Quotation Verification",
      description:
        "Batch-verify citations and verbatim quotations across SessionEvidenceOverlay, SQLite + SHA-256-verified online hydration, and bounded public live lookup with 6 strictly separated axes.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_verify_citations.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_verify_citations.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await verifyCitationsAsync(
        db,
        args,
        makeBridgeContext(ctx.mcpReq.signal),
      );

      const summaryLines = [
        `Verified ${output.results.length} citation item(s) across 6 independent axes:`,
        ...output.results.map(
          (r) =>
            `- [${r.item_id}] "${sanitizeDisplayText(r.citation_text, 60)}": citation=${r.citation_resolved.status}, quote=${r.quotation_matches_recorded_text.status}, version=${r.version_resolved_for_requested_date.status}, auth=${r.source_authenticity_checked.status}, prop=${r.proposition_supported.status}, facts=${r.applicability_to_facts.status}`,
        ),
      ];

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 6: legal_history
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_history",
    {
      title: "Legal Work Version History & Temporal Honesty",
      description:
        "Inspect recorded historical versions (across SessionEvidenceOverlay, SQLite, and optional live adapter.history), legal-time vs observation-time axes, supported_range, prospective UnEnforced revisions, and honest current_only / unsupported-date caveats.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_history.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_history.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await getLegalHistoryAsync(
        db,
        args,
        makeBridgeContext(ctx.mcpReq.signal),
      );

      const summaryLines = [
        `History for ${output.canonical_title ?? output.work_id} (${output.source_id ?? "unknown"}): mode=${output.history_mode}, versions=${output.versions.length}`,
        `Supported range: ${output.supported_range.from ?? "null"} .. ${output.supported_range.to ?? "present"} (complete=${output.supported_range.complete})`,
        output.requested_date
          ? `Requested date ${output.requested_date}: matched=${output.matched_version_id ?? "none"}, unsupported=${output.unsupported_date_requested}`
          : "",
        output.caveats.length > 0 ? `Caveats (${output.caveats.length}): ${output.caveats[0]}` : "",
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 7: legal_compare_versions
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_compare_versions",
    {
      title: "Compare Legal Versions (Anchored Textual Diff)",
      description:
        "Align anchored fragments between base_version_id and target_version_id (with SessionEvidenceOverlay & online hydration support) to produce deterministic unchanged/added/removed/modified chunks linked to snapshot SHA-256 hashes, with mandatory legal-effect disclaimer.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_compare_versions.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_compare_versions.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      try {
        const output = await compareLegalVersionsAsync(
          db,
          args,
          makeBridgeContext(ctx.mcpReq.signal),
        );

        const counts = { unchanged: 0, modified: 0, added: 0, removed: 0 };
        for (const c of output.chunks) {
          counts[c.change_kind] += 1;
        }

        const summaryLines = [
          `Compared ${output.work_id}: "${output.base_version.version_label ?? output.base_version.version_id}" -> "${output.target_version.version_label ?? output.target_version.version_id}"`,
          `Chunks (${output.chunks.length}): modified=${counts.modified}, added=${counts.added}, removed=${counts.removed}, unchanged=${counts.unchanged}`,
          `Disclaimer: ${output.legal_effect_disclaimer}`,
        ];

        return {
          content: [{ type: "text", text: summaryLines.join("\n") }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    },
  );

  // -------------------------------------------------------------------------
  // Tool 8: legal_related
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_related",
    {
      title: "Related Legal Authorities & Supersession Links",
      description:
        "Query recorded legal relations (amends, repeals, supersedes / 不再参照, cites, consolidates, related_document) with explicit partial_recorded_only graph completeness honesty.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_related.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_related.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const dbWork = db.getWork(args.work_id, args.workspace_scope);
      const ovLookup = lookupOverlayEvidence(makeBridgeContext(), args.workspace_scope, {
        workId: args.work_id,
      });
      const work = dbWork ?? ovLookup.records[0]?.work ?? null;
      const warnings: string[] = [];

      if (!work) {
        const emptyOut: LegalRelatedOutput = LegalRelatedOutputSchema.parse({
          work_id: args.work_id,
          relations: [],
          graph_completeness: "unknown",
          relation_provenance: `Work "${args.work_id}" not found in workspace "${args.workspace_scope}".`,
          warnings: [
            `Work "${args.work_id}" does not exist in workspace "${args.workspace_scope}".`,
          ],
        });
        return {
          content: [{ type: "text", text: emptyOut.warnings[0]! }],
          structuredContent: emptyOut,
        };
      }

      const rawRows = dbWork
        ? (db.db
            .prepare(
              `SELECT r.*
               FROM citation_relations r
               JOIN legal_works sw ON sw.work_id = r.source_work_id
               LEFT JOIN legal_works tw ON tw.work_id = r.target_work_id
               WHERE (r.source_work_id = ? OR r.target_work_id = ?)
                 AND sw.workspace_scope = ?
                 AND (r.target_work_id IS NULL OR tw.workspace_scope = ?)
               ORDER BY r.relation_id ASC`,
            )
            .all(
              args.work_id,
              args.work_id,
              args.workspace_scope,
              args.workspace_scope,
            ) as Array<Record<string, unknown>>)
        : [];

      const relMap = new Map<string, CitationRelation>();
      for (const row of rawRows) {
        const rel: CitationRelation = {
          relation_id: String(row.relation_id),
          source_work_id: String(row.source_work_id),
          source_fragment_id: row.source_fragment_id ? String(row.source_fragment_id) : null,
          target_work_id: row.target_work_id ? String(row.target_work_id) : null,
          target_fragment_id: row.target_fragment_id ? String(row.target_fragment_id) : null,
          target_anchor: row.target_anchor ? String(row.target_anchor) : null,
          target_citation_raw: String(row.target_citation_raw),
          relation_type: row.relation_type as CitationRelation["relation_type"],
          relation_provenance: String(row.relation_provenance),
          effective_date: row.effective_date ? String(row.effective_date) : null,
          confidence: row.confidence as CitationRelation["confidence"],
        };
        relMap.set(rel.relation_id, rel);
      }

      for (const rec of ovLookup.records) {
        for (const rel of rec.citationRelations ?? []) {
          if (!relMap.has(rel.relation_id)) {
            relMap.set(rel.relation_id, rel);
          }
        }
      }

      let relations = [...relMap.values()];
      if (args.relation_types && args.relation_types.length > 0) {
        const typeSet = new Set(args.relation_types);
        relations = relations.filter((r) => typeSet.has(r.relation_type));
      }

      const provenances = [...new Set(relations.map((r) => r.relation_provenance))];
      const provenanceLabel =
        provenances.length > 0
          ? provenances.join("; ")
          : `Local SQLite citation_relations table (no recorded edges for ${work.canonical_title})`;

      warnings.push(
        "Citation graph completeness is 'partial_recorded_only': absence of an amending, repealing, or superseding (不再参照) edge does NOT establish that the authority remains good law.",
      );

      const output: LegalRelatedOutput = LegalRelatedOutputSchema.parse({
        work_id: args.work_id,
        relations,
        graph_completeness: "partial_recorded_only",
        relation_provenance: provenanceLabel,
        warnings,
      });

      const summaryLines = [
        `Related authorities for ${work.canonical_title} (${args.work_id}): ${output.relations.length} edge(s) | completeness=${output.graph_completeness}`,
        ...output.relations
          .slice(0, 8)
          .map(
            (r) =>
              `- [${r.relation_type}] ${sanitizeDisplayText(r.target_citation_raw, 90)}${r.effective_date ? ` (${r.effective_date})` : ""}`,
          ),
        output.relations.length > 8
          ? `... (${output.relations.length - 8} more edges in structuredContent)`
          : "",
        warnings[0]!,
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 9: legal_treaty_status
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_treaty_status",
    {
      title: "International Treaty Depositary Status",
      description:
        "Retrieve treaty depositary metadata, general entry-into-force rules, per-participant signature/ratification/accession/succession dates, reservations/declarations, and explicit retrieved vs missing fields.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_treaty_status.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_treaty_status.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const q = args.treaty_query_or_id.trim();
      const qLower = q.toLowerCase();
      const warnings: string[] = [];

      const treatyRows = db.db
        .prepare(
          `SELECT t.treaty_id, t.work_id, t.mtdsg_no, t.registration_number, w.canonical_title, w.publisher_identifiers_json
           FROM treaty_records t
           JOIN legal_works w ON w.work_id = t.work_id
           WHERE w.workspace_scope = ?
           ORDER BY t.treaty_id ASC`,
        )
        .all(args.workspace_scope) as Array<{
        treaty_id: string;
        work_id: string;
        mtdsg_no: string | null;
        registration_number: string | null;
        canonical_title: string;
        publisher_identifiers_json: string;
      }>;

      const matchedRow = treatyRows.find((r) => {
        if (
          r.treaty_id.toLowerCase() === qLower ||
          r.work_id.toLowerCase() === qLower ||
          r.mtdsg_no?.toLowerCase() === qLower ||
          r.registration_number?.toLowerCase() === qLower
        ) {
          return true;
        }
        if (r.canonical_title.toLowerCase().includes(qLower)) return true;
        if (
          (qLower.includes("vclt") || qLower.includes("vienna convention")) &&
          r.mtdsg_no === "XXIII-1"
        ) {
          return true;
        }
        if (r.publisher_identifiers_json.toLowerCase().includes(qLower)) return true;
        return false;
      });

      if (!matchedRow) {
        const notFoundOut: LegalTreatyStatusOutput = LegalTreatyStatusOutputSchema.parse({
          found: false,
          treaty_id: null,
          work_id: null,
          canonical_title: null,
          depositary: null,
          mtdsg_no: null,
          registration_number: null,
          adoption_place_and_date: null,
          entry_into_force_date: null,
          entry_into_force_rule: null,
          signatories_count: null,
          parties_count: null,
          participants: [],
          reservations_and_declarations_summary: null,
          official_url: null,
          snapshot_hash: null,
          retrieved_at: null,
          fields_retrieved: [],
          missing_fields: ["treaty_record"],
          warnings: [
            `No treaty status record matched "${args.treaty_query_or_id}" in workspace "${args.workspace_scope}".`,
          ],
        });
        return {
          content: [{ type: "text", text: notFoundOut.warnings[0]! }],
          structuredContent: notFoundOut,
        };
      }

      const treaty = db.getTreatyRecordByWorkId(matchedRow.work_id, args.workspace_scope)!;
      const allParticipants = treaty.participants;

      let selectedParticipants: TreatyParticipantStatus[] = allParticipants;
      if (args.participants && args.participants.length > 0) {
        const foundParticipants: TreatyParticipantStatus[] = [];
        const seenNames = new Set<string>();
        for (const reqP of args.participants) {
          const reqLower = reqP.trim().toLowerCase();
          const matches = allParticipants.filter(
            (p) =>
              p.participant_name.toLowerCase() === reqLower ||
              p.participant_name.toLowerCase().includes(reqLower),
          );
          if (matches.length === 0) {
            warnings.push(
              `Requested participant "${reqP}" was not found among the ${allParticipants.length} recorded participant row(s) in this snapshot (total treaty parties: ${treaty.parties_count ?? "unknown"}); absence from a sampled fixture does NOT imply non-party status.`,
            );
          } else {
            for (const m of matches) {
              if (!seenNames.has(m.participant_name)) {
                seenNames.add(m.participant_name);
                foundParticipants.push(m);
              }
            }
          }
        }
        selectedParticipants = foundParticipants;
      }

      if (!args.include_reservations) {
        selectedParticipants = selectedParticipants.map((p) => ({
          ...p,
          reservations_or_declarations_excerpt: null,
        }));
      }

      const reservationsSummary = args.include_reservations
        ? treaty.reservations_and_declarations_summary
        : null;

      const fieldsRetrieved: string[] = [];
      const missingFields: string[] = [];

      const checkField = (name: string, val: unknown) => {
        if (val !== null && val !== undefined && val !== "") {
          fieldsRetrieved.push(name);
        } else {
          missingFields.push(name);
        }
      };

      checkField("depositary", treaty.depositary);
      checkField("mtdsg_no", treaty.mtdsg_no);
      checkField("registration_number", treaty.registration_number);
      checkField("adoption_place_and_date", treaty.adoption_place_and_date);
      checkField("entry_into_force_date", treaty.entry_into_force_date);
      checkField("entry_into_force_rule", treaty.entry_into_force_rule);
      checkField("signatories_count", treaty.signatories_count);
      checkField("parties_count", treaty.parties_count);
      checkField("reservations_and_declarations_summary", reservationsSummary);
      checkField("official_url", treaty.official_url);

      if (selectedParticipants.length > 0) {
        fieldsRetrieved.push("participants");
        if (selectedParticipants.every((p) => p.entry_into_force_for_participant === null)) {
          missingFields.push("participants.entry_into_force_for_participant");
        }
      } else {
        missingFields.push("participants");
      }

      if (treaty.parties_count !== null && allParticipants.length < treaty.parties_count) {
        missingFields.push("complete_participant_roster");
        warnings.push(
          `Snapshot contains ${allParticipants.length} recorded participant entries out of ${treaty.parties_count} total parties; consult UNTC depositary URL for the complete live roster.`,
        );
      }

      const output: LegalTreatyStatusOutput = LegalTreatyStatusOutputSchema.parse({
        found: true,
        treaty_id: treaty.treaty_id,
        work_id: treaty.work_id,
        canonical_title: matchedRow.canonical_title,
        depositary: treaty.depositary,
        mtdsg_no: treaty.mtdsg_no,
        registration_number: treaty.registration_number,
        adoption_place_and_date: treaty.adoption_place_and_date,
        entry_into_force_date: treaty.entry_into_force_date,
        entry_into_force_rule: treaty.entry_into_force_rule,
        signatories_count: treaty.signatories_count,
        parties_count: treaty.parties_count,
        participants: selectedParticipants,
        reservations_and_declarations_summary: reservationsSummary,
        official_url: treaty.official_url,
        snapshot_hash: treaty.snapshot_hash,
        retrieved_at: treaty.retrieved_at,
        fields_retrieved: fieldsRetrieved,
        missing_fields: missingFields,
        warnings: [...new Set(warnings)],
      });

      const summaryLines = [
        `Treaty: ${output.canonical_title} (${output.mtdsg_no ?? output.treaty_id})`,
        `Depositary: ${output.depositary} | Adopted: ${output.adoption_place_and_date ?? "unknown"} | Entry into force: ${output.entry_into_force_date ?? "unknown"}`,
        `Signatories: ${output.signatories_count ?? "unknown"} | Parties: ${output.parties_count ?? "unknown"} | Returned participants: ${output.participants.length}`,
        ...output.participants
          .slice(0, 6)
          .map(
            (p) =>
              `- ${p.participant_name}: sig=${p.signature_date ?? "-"}, rat=${p.ratification_date ?? "-"}, acc=${p.accession_date ?? "-"}, succ=${p.succession_date ?? "-"}, reservations=${p.has_reservations_or_declarations}`,
          ),
        `Retrieved fields: ${output.fields_retrieved.join(", ")} | Missing: ${output.missing_fields.join(", ") || "none"}`,
      ];

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Tool 10: legal_build_evidence_pack
  // -------------------------------------------------------------------------
  server.registerTool(
    "legal_build_evidence_pack",
    {
      title: "Build Reproducible Legal Evidence Package",
      description:
        "Assemble a reproducible EvidencePackage containing full verbatim passages (hydrated via SessionEvidenceOverlay or SHA-256-verified OnlineCorpusClient; never substituting snippets), anchors, official URLs, SHA-256 snapshot hashes, timestamps, coverage gaps, failures, and authoritative-vs-summary disclaimers.",
      inputSchema: MCP_TOOL_SCHEMAS.legal_build_evidence_pack.input,
      outputSchema: MCP_TOOL_SCHEMAS.legal_build_evidence_pack.output,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const output = await buildEvidencePack(
        db,
        planner,
        args,
        ctx.mcpReq.signal,
        makeBridgeContext(ctx.mcpReq.signal),
      );

      const summaryLines = [
        `Evidence Package: ${output.package_id} | Reproducibility SHA-256: ${output.reproducibility_hash}`,
        `Topic: "${sanitizeDisplayText(output.request_scope.query_or_topic, 100)}" | Passages: ${output.passages.length} | Sources consulted: ${output.sources_consulted.length}`,
        `Coverage gaps: ${output.coverage_gaps.length} | Failures: ${output.failures.length}`,
        ...output.passages
          .slice(0, 6)
          .map(
            (p) =>
              `- [${p.jurisdiction_id}/${p.source_id}] ${sanitizeDisplayText(p.canonical_title, 65)} (${p.anchor}, ${p.text_authority}, sha256=${p.snapshot_hash.slice(0, 12)}...)`,
          ),
        output.passages.length > 6
          ? `... (${output.passages.length - 6} additional passages in structuredContent)`
          : "",
      ].filter(Boolean);

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: output,
      };
    },
  );

  return server;
}
