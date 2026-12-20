import {
  type CitationVerificationResultItem,
  type LegalVerifyCitationsInput,
  LegalVerifyCitationsInputSchema,
  type LegalVerifyCitationsOutput,
  LegalVerifyCitationsOutputSchema,
  type TextAuthority,
  type VerificationAxisResult,
} from "../contracts/index.js";
import type { LegalDatabase } from "../storage/database.js";
import {
  type EvidenceBridgeContext,
  hydrateLocalFragmentText,
  lookupOverlayEvidence,
  resolveCitation,
  resolveCitationAsync,
} from "./citations.js";
import { getLegalHistory, getLegalHistoryAsync } from "./temporal.js";

export const QUOTATION_NORMALIZATION_VERSION = "quote-norm-v1";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

/**
 * Conservative, documented normalization for quotation matching (`quote-norm-v1`):
 * 1. Unicode NFKC normalization (folds full-width spaces, full-width digits/Latin, compatibility chars).
 * 2. Conservative typographic quote/dash equivalence:
 *    - curly double quotes (“ ”) -> "
 *    - curly single quotes (‘ ’) -> '
 *    - en-dash / em-dash (– —) -> -
 * 3. Collapse all whitespace runs (including newlines and full-width spaces) into a single ASCII space and trim.
 *
 * Preserves all substantive wording, numbers, and semantic punctuation without stripping words.
 */
export function normalizeForQuotationMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export interface QuotationComparisonResult {
  matched: boolean;
  matchKind: "exact" | "verbatim_excerpt" | "mismatch";
  detail: string;
}

/**
 * Compares a user-supplied quotation against recorded fragment text using `quote-norm-v1`.
 * Returns exact match, verbatim contiguous excerpt match, or mismatch with divergence diagnostics.
 */
export function compareQuotation(
  quotedText: string,
  recordedText: string,
): QuotationComparisonResult {
  const normQuoted = normalizeForQuotationMatch(quotedText);
  const normRecorded = normalizeForQuotationMatch(recordedText);

  if (!normQuoted) {
    return {
      matched: false,
      matchKind: "mismatch",
      detail: "Provided quotation is empty after whitespace normalization.",
    };
  }

  if (normQuoted === normRecorded) {
    return {
      matched: true,
      matchKind: "exact",
      detail: `Quotation matches full recorded fragment verbatim under ${QUOTATION_NORMALIZATION_VERSION} (NFKC + whitespace collapse + conservative quote/dash equivalence).`,
    };
  }

  if (normRecorded.includes(normQuoted)) {
    return {
      matched: true,
      matchKind: "verbatim_excerpt",
      detail: `Quotation matches a verbatim contiguous excerpt (${normQuoted.length} of ${normRecorded.length} normalized chars) of the recorded fragment under ${QUOTATION_NORMALIZATION_VERSION}.`,
    };
  }

  // Compute deterministic first divergence diagnostic
  let diffIdx = 0;
  const minLen = Math.min(normQuoted.length, normRecorded.length);
  while (diffIdx < minLen && normQuoted[diffIdx] === normRecorded[diffIdx]) {
    diffIdx++;
  }

  const startCtx = Math.max(0, diffIdx - 16);
  const quotedSlice = normQuoted.slice(startCtx, diffIdx + 40);
  const recordedSlice = normRecorded.slice(startCtx, diffIdx + 40);

  return {
    matched: false,
    matchKind: "mismatch",
    detail: `Quotation does NOT match recorded text under ${QUOTATION_NORMALIZATION_VERSION}. First divergence near char ${diffIdx}: quoted="${quotedSlice}" vs recorded="${recordedSlice}".`,
  };
}

interface SnapshotReceiptRow {
  snapshot_id: string;
  source_id: string;
  source_url: string;
  final_url: string;
  retrieved_at: string;
  sha256: string;
  fixture_backed: number;
}

function lookupSnapshotReceipt(
  db: LegalDatabase,
  snapshotHash: string,
): SnapshotReceiptRow | null {
  if (!SHA256_RE.test(snapshotHash)) return null;
  const row = db.db
    .prepare(
      `SELECT snapshot_id, source_id, source_url, final_url, retrieved_at, sha256, fixture_backed
       FROM acquisition_snapshots
       WHERE sha256 = ?
       ORDER BY retrieved_at DESC
       LIMIT 1`,
    )
    .get(snapshotHash) as SnapshotReceiptRow | undefined;
  return row ?? null;
}

interface FragmentRecordRow {
  fragment_id: string;
  work_id: string;
  version_id: string;
  anchor: string;
  original_text: string;
  official_url: string | null;
  snapshot_hash: string;
  text_authority: string;
}

function loadFragmentById(
  db: LegalDatabase,
  fragmentId: string,
  workspaceScope: string,
): FragmentRecordRow | null {
  const row = db.db
    .prepare(
      `SELECT
         f.fragment_id,
         f.work_id,
         f.version_id,
         f.anchor,
         f.original_text,
         COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
         f.snapshot_hash,
         f.text_authority
       FROM fragments f
       JOIN language_renditions r ON r.rendition_id = f.rendition_id
       JOIN legal_works w ON w.work_id = f.work_id
       WHERE f.fragment_id = ? AND w.workspace_scope = ?`,
    )
    .get(fragmentId, workspaceScope) as FragmentRecordRow | undefined;
  return row ?? null;
}

/**
 * Deterministic 6-axis citation & quotation verification engine.
 * Every returned item reports all 6 axes independently without ever conflating
 * citation resolution, quotation accuracy, historical version support, snapshot identity,
 * substantive legal proposition support, or factual applicability.
 */
export function verifyCitations(
  db: LegalDatabase,
  rawInput: LegalVerifyCitationsInput,
): LegalVerifyCitationsOutput {
  const input = LegalVerifyCitationsInputSchema.parse(rawInput);
  const evaluatedAt = new Date().toISOString();
  const topWarnings: string[] = [];
  const results: CitationVerificationResultItem[] = [];

  for (const reqItem of input.items) {
    const itemWarnings: string[] = [];
    const requestedDate = reqItem.requested_date;

    // Resolve with requested_date first
    const resolutionWithDate = resolveCitation(db, {
      citation_text: reqItem.citation_text,
      jurisdiction_hint: reqItem.jurisdiction_hint,
      as_of: requestedDate,
      workspace_scope: input.workspace_scope,
    });

    // If requested_date caused unresolved (e.g. date outside supported_history_range),
    // also probe without as_of so we can accurately report unsupported_history on Axis 3.
    let probeWithoutDate = resolutionWithDate;
    if (requestedDate && resolutionWithDate.resolution_status === "unresolved") {
      probeWithoutDate = resolveCitation(db, {
        citation_text: reqItem.citation_text,
        jurisdiction_hint: reqItem.jurisdiction_hint,
        workspace_scope: input.workspace_scope,
      });
    }

    // -----------------------------------------------------------------------
    // Axis 1: citation_resolved
    // -----------------------------------------------------------------------
    let resolvedWorkId: string | null = null;
    let resolvedVersionId: string | null = null;
    let resolvedFragmentId: string | null = null;
    let resolvedFragment: FragmentRecordRow | null = null;

    let citationAxis: VerificationAxisResult;

    if (resolutionWithDate.resolution_status === "unique") {
      const cand = resolutionWithDate.candidates[0]!;
      resolvedWorkId = cand.work_id;
      resolvedVersionId = cand.version_id;
      resolvedFragmentId = cand.fragment_id;
      if (resolvedFragmentId) {
        resolvedFragment = loadFragmentById(db, resolvedFragmentId, input.workspace_scope);
      }
      citationAxis = {
        status: "verified",
        detail: `Uniquely resolved to ${cand.canonical_title}${cand.anchor ? ` (${cand.anchor})` : ""} [${cand.work_id}].`,
      };
    } else if (resolutionWithDate.resolution_status === "ambiguous") {
      citationAxis = {
        status: "ambiguous",
        detail: `Matched ${resolutionWithDate.candidates.length} distinct candidate targets (${resolutionWithDate.candidates
          .slice(0, 3)
          .map((c) => `${c.canonical_title}${c.anchor ? ` ${c.anchor}` : ""}`)
          .join("; ")}); disambiguation via requested_date or jurisdiction_hint is required.`,
      };
      itemWarnings.push(...resolutionWithDate.warnings);
    } else {
      // Unresolved with date; check if the underlying work exists without date
      if (probeWithoutDate.candidates.length > 0) {
        resolvedWorkId = probeWithoutDate.candidates[0]!.work_id;
      }
      citationAxis = {
        status: "unresolved",
        detail:
          resolutionWithDate.warnings[0] ??
          `Citation "${reqItem.citation_text}" could not be resolved to any recorded authority or provision.`,
      };
      itemWarnings.push(...resolutionWithDate.warnings);
    }

    // -----------------------------------------------------------------------
    // Axis 3: version_resolved_for_requested_date (computed before Axis 2 so
    // unsupported historical dates never masquerade as verified historical quotes)
    // -----------------------------------------------------------------------
    let versionAxis: VerificationAxisResult;

    if (!requestedDate) {
      versionAxis = {
        status: "not_provided",
        detail: "No requested_date was provided for temporal version resolution.",
      };
    } else if (!ISO_DATE_RE.test(requestedDate)) {
      versionAxis = {
        status: "unresolved",
        detail: `Requested date "${requestedDate}" is not a valid YYYY-MM-DD date.`,
      };
    } else {
      const workIdForHistory =
        resolvedWorkId ??
        resolutionWithDate.candidates[0]?.work_id ??
        probeWithoutDate.candidates[0]?.work_id ??
        null;

      if (!workIdForHistory) {
        versionAxis = {
          status: "unresolved",
          detail: `Cannot resolve version for ${requestedDate} because no legal work matched "${reqItem.citation_text}".`,
        };
      } else {
        const history = getLegalHistory(db, {
          work_id: workIdForHistory,
          requested_date: requestedDate,
          workspace_scope: input.workspace_scope,
        });

        if (history.history_mode === "current_only" || history.unsupported_date_requested) {
          versionAxis = {
            status: "unsupported_history",
            detail:
              history.caveats[0] ??
              `Historical text for "${history.canonical_title ?? workIdForHistory}" as of ${requestedDate} is unsupported (history_mode=${history.history_mode}, supported_range=${history.supported_range.from ?? "null"}..${history.supported_range.to ?? "null"}).`,
          };
          itemWarnings.push(versionAxis.detail);
        } else if (history.matched_version_id) {
          versionAxis = {
            status: "verified",
            detail: `Resolved version ${history.matched_version_id} covering requested_date=${requestedDate} (history_mode=${history.history_mode}).`,
          };
        } else {
          versionAxis = {
            status: "unresolved",
            detail: `No recorded version matched requested_date=${requestedDate} for work ${workIdForHistory}.`,
          };
        }
      }
    }

    // -----------------------------------------------------------------------
    // Axis 2: quotation_matches_recorded_text
    // -----------------------------------------------------------------------
    let quotationAxis: VerificationAxisResult;

    if (reqItem.quoted_text === undefined) {
      quotationAxis = {
        status: "not_provided",
        detail: "No quoted_text was supplied for quotation verification.",
      };
    } else if (citationAxis.status !== "verified" || !resolvedFragment) {
      quotationAxis = {
        status: "unresolved",
        detail:
          "Cannot verify quoted_text because citation did not uniquely resolve to a single recorded fragment.",
      };
    } else if (versionAxis.status === "unsupported_history") {
      quotationAxis = {
        status: "unresolved",
        detail: `Cannot verify quoted_text for requested_date=${requestedDate} because historical text for that date is unsupported (source does not preserve that point-in-time version).`,
      };
    } else {
      const cmp = compareQuotation(reqItem.quoted_text, resolvedFragment.original_text);
      quotationAxis = {
        status: cmp.matched ? "verified" : "mismatch",
        detail: cmp.detail,
      };
    }

    // -----------------------------------------------------------------------
    // Axis 4: source_authenticity_checked
    // -----------------------------------------------------------------------
    let officialUrl: string | null = resolvedFragment?.official_url ?? null;
    let snapshotHash: string | null = resolvedFragment?.snapshot_hash ?? null;
    let authenticityAxis: VerificationAxisResult;

    if (citationAxis.status !== "verified" || !resolvedFragment) {
      authenticityAxis = {
        status: "unresolved",
        detail:
          "Source snapshot authenticity could not be checked because citation did not uniquely resolve to a recorded fragment.",
      };
    } else {
      const receipt = lookupSnapshotReceipt(db, resolvedFragment.snapshot_hash);
      const provenanceUrl = officialUrl ?? receipt?.final_url ?? receipt?.source_url ?? null;
      if (receipt && provenanceUrl) {
        const fixtureLabel = receipt.fixture_backed === 1 ? "fixture_backed=true" : "fixture_backed=false (live)";
        const isSecondarySource =
          resolvedFragment.text_authority === "secondary_transcription" ||
          receipt.source_id === "GLOBAL_LEXIFINA" ||
          receipt.source_id === "CN_LAW_CORPUS";
        const secondaryCaveat = isSecondarySource
          ? ` Secondary third-party transcription receipt (${receipt.source_id}); NOT official publisher authentication — verify against the official publisher before formal legal reliance.`
          : "";
        authenticityAxis = {
          status: "verified",
          detail: `Matched recorded AcquisitionSnapshot ${receipt.snapshot_id} (${fixtureLabel}, sha256=${receipt.sha256}, url=${provenanceUrl}, retrieved_at=${receipt.retrieved_at}). Note: snapshot SHA-256 proves snapshot identity and provenance receipt only, NOT legal authority or current force of law.${secondaryCaveat}`,
        };
        if (isSecondarySource) {
          itemWarnings.push(
            `Secondary third-party transcription source (${receipt.source_id}): snapshot receipt verifies secondary mirror integrity only, NOT official publisher authority.`,
          );
        }
        if (receipt.fixture_backed === 1) {
          itemWarnings.push(
            `Verified against fixture-backed snapshot (${receipt.snapshot_id}); re-verify against live official source for time-sensitive matters.`,
          );
        }
      } else {
        authenticityAxis = {
          status: "unresolved",
          detail: `Fragment ${resolvedFragment.fragment_id} lacks a matching AcquisitionSnapshot receipt or provenance URL for hash ${resolvedFragment.snapshot_hash}.`,
        };
      }
    }

    // -----------------------------------------------------------------------
    // Axis 5 & Axis 6: Strictly separated non-automated legal judgment axes
    // -----------------------------------------------------------------------
    const propositionAxis: VerificationAxisResult = {
      status: "not_assessed",
      detail: reqItem.proposition_claim
        ? `Substantive legal proposition ("${reqItem.proposition_claim.slice(0, 120)}") is NOT assessed by deterministic citation verification; valid citation/quotation does not prove a legal proposition.`
        : "Substantive proposition support is not automatically asserted by citation verification.",
    };

    const applicabilityAxis: VerificationAxisResult = {
      status: "not_determined",
      detail:
        "Applicability to specific case facts requires legal judgment outside retrieval verification.",
    };

    results.push({
      item_id: reqItem.item_id,
      citation_text: reqItem.citation_text,
      resolved_work_id: resolvedWorkId,
      resolved_version_id: resolvedVersionId,
      resolved_fragment_id: resolvedFragmentId,
      official_url: officialUrl,
      snapshot_hash: snapshotHash,
      citation_resolved: citationAxis,
      quotation_matches_recorded_text: quotationAxis,
      version_resolved_for_requested_date: versionAxis,
      source_authenticity_checked: authenticityAxis,
      proposition_supported: propositionAxis,
      applicability_to_facts: applicabilityAxis,
      warnings: [...new Set(itemWarnings)],
    });
  }

  return LegalVerifyCitationsOutputSchema.parse({
    evaluated_at: evaluatedAt,
    results,
    warnings: topWarnings,
  });
}

// ---------------------------------------------------------------------------
// 4-Tier Async Evidence-Aware 6-Axis Citation & Quotation Verification
// ---------------------------------------------------------------------------

interface FragmentWithAuthorityRow extends FragmentRecordRow {
  text_authority: TextAuthority;
  text_stored_locally: number;
}

function loadFragmentWithAuthorityById(
  db: LegalDatabase,
  fragmentId: string,
  workspaceScope: string,
): FragmentWithAuthorityRow | null {
  const row = db.db
    .prepare(
      `SELECT
         f.fragment_id,
         f.work_id,
         f.version_id,
         f.anchor,
         f.original_text,
         f.text_authority,
         f.text_stored_locally,
         COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
         f.snapshot_hash
       FROM fragments f
       JOIN language_renditions r ON r.rendition_id = f.rendition_id
       JOIN legal_works w ON w.work_id = f.work_id
       WHERE f.fragment_id = ? AND w.workspace_scope = ?`,
    )
    .get(fragmentId, workspaceScope) as FragmentWithAuthorityRow | undefined;
  return row ?? null;
}

/**
 * 4-Tier Evidence-Aware 6-Axis Citation Verification Engine:
 * - Resolves citations seamlessly across Tier 1 (explicit `evidence_ref`), Tier 2 (same-scope
 *   SessionEvidenceOverlay fallback), Tier 3 (SQLite + OnlineCorpusClient SHA-256 hydration),
 *   and Tier 4 (bounded cold-start live lookup on public workspace).
 * - Rejects tampered bytes (`CorpusIntegrityError`) and refuses to treat `publisher_summary`
 *   as verified verbatim statutory text.
 * - Preserves strict 6-axis separation on every result item.
 */
export async function verifyCitationsAsync(
  db: LegalDatabase,
  rawInput: LegalVerifyCitationsInput,
  ctx?: EvidenceBridgeContext,
): Promise<LegalVerifyCitationsOutput> {
  const input = LegalVerifyCitationsInputSchema.parse(rawInput);
  const evaluatedAt = new Date().toISOString();
  const topWarnings: string[] = [];
  const results: CitationVerificationResultItem[] = [];

  for (const reqItem of input.items) {
    const itemWarnings: string[] = [];
    const requestedDate = reqItem.requested_date;
    const effectiveEvidenceRef = reqItem.evidence_ref ?? input.evidence_ref;

    const resolutionWithDate = await resolveCitationAsync(
      db,
      {
        citation_text: reqItem.citation_text,
        jurisdiction_hint: reqItem.jurisdiction_hint,
        as_of: requestedDate,
        workspace_scope: input.workspace_scope,
        evidence_ref: effectiveEvidenceRef,
      },
      ctx,
    );

    let probeWithoutDate = resolutionWithDate;
    if (requestedDate && resolutionWithDate.resolution_status === "unresolved") {
      probeWithoutDate = await resolveCitationAsync(
        db,
        {
          citation_text: reqItem.citation_text,
          jurisdiction_hint: reqItem.jurisdiction_hint,
          workspace_scope: input.workspace_scope,
          evidence_ref: effectiveEvidenceRef,
        },
        ctx,
      );
    }

    // -----------------------------------------------------------------------
    // Axis 1: citation_resolved
    // -----------------------------------------------------------------------
    let resolvedWorkId: string | null = null;
    let resolvedVersionId: string | null = null;
    let resolvedFragmentId: string | null = null;

    let resolvedOriginalText: string | null = null;
    let resolvedTextAuthority: TextAuthority | null = null;
    let resolvedOfficialUrl: string | null = null;
    let resolvedSnapshotHash: string | null = null;
    let overlaySnapshotReceipt: SnapshotReceiptRow | null = null;
    let hydrationIntegrityFailed = false;
    let hydrationFailureDetail: string | null = null;

    let citationAxis: VerificationAxisResult;

    if (resolutionWithDate.resolution_status === "unique") {
      const cand = resolutionWithDate.candidates[0]!;
      resolvedWorkId = cand.work_id;
      resolvedVersionId = cand.version_id;
      resolvedFragmentId = cand.fragment_id;
      resolvedOfficialUrl = cand.official_url;

      if (resolvedFragmentId) {
        // If explicit evidence_ref was provided, read strictly from Tier 1 overlay first;
        // otherwise check durable SQLite (+ Tier 3 OnlineCorpusClient hydration) first,
        // falling back seamlessly to Tier 2 SessionEvidenceOverlay for live-only hits.
        const dbFrag = !effectiveEvidenceRef
          ? loadFragmentWithAuthorityById(db, resolvedFragmentId, input.workspace_scope)
          : null;

        if (dbFrag) {
          resolvedTextAuthority = dbFrag.text_authority;
          resolvedOfficialUrl = dbFrag.official_url;
          resolvedSnapshotHash = dbFrag.snapshot_hash;

          const hydrated = await hydrateLocalFragmentText(
            db,
            resolvedFragmentId,
            input.workspace_scope,
            ctx,
          );
          if (hydrated.ok) {
            resolvedOriginalText = hydrated.text;
          } else {
            hydrationFailureDetail = hydrated.reason;
            if (hydrated.integrityError) {
              hydrationIntegrityFailed = true;
              itemWarnings.push(`CorpusIntegrityError: ${hydrated.reason}`);
            } else {
              itemWarnings.push(`Hydration unavailable: ${hydrated.reason}`);
            }
          }
        } else {
          const ov = lookupOverlayEvidence(ctx, input.workspace_scope, {
            evidenceRef: effectiveEvidenceRef,
            fragmentId: resolvedFragmentId,
          });
          const ovRec = ov.records[0];
          if (ovRec) {
            resolvedOriginalText = ovRec.fragment.original_text;
            resolvedTextAuthority = ovRec.fragment.text_authority;
            resolvedOfficialUrl =
              ovRec.fragment.official_url ??
              ovRec.rendition.official_url ??
              ovRec.work.official_url;
            resolvedSnapshotHash = ovRec.fragment.snapshot_hash;
            if (
              ovRec.snapshot.sha256.toLowerCase() ===
              ovRec.fragment.snapshot_hash.toLowerCase()
            ) {
              overlaySnapshotReceipt = {
                snapshot_id: ovRec.snapshot.snapshot_id,
                source_id: ovRec.snapshot.source_id,
                source_url: ovRec.snapshot.source_url,
                final_url: ovRec.snapshot.final_url,
                retrieved_at: ovRec.snapshot.retrieved_at,
                sha256: ovRec.snapshot.sha256,
                fixture_backed: ovRec.snapshot.fixture_backed ? 1 : 0,
              };
            }
          }
        }
      }

      citationAxis = {
        status: "verified",
        detail: `Uniquely resolved to ${cand.canonical_title}${cand.anchor ? ` (${cand.anchor})` : ""} [${cand.work_id}].`,
      };
    } else if (resolutionWithDate.resolution_status === "ambiguous") {
      citationAxis = {
        status: "ambiguous",
        detail: `Matched ${resolutionWithDate.candidates.length} distinct candidate targets (${resolutionWithDate.candidates
          .slice(0, 3)
          .map((c) => `${c.canonical_title}${c.anchor ? ` ${c.anchor}` : ""}`)
          .join("; ")}); disambiguation via requested_date or jurisdiction_hint is required.`,
      };
      itemWarnings.push(...resolutionWithDate.warnings);
    } else {
      if (probeWithoutDate.candidates.length > 0) {
        resolvedWorkId = probeWithoutDate.candidates[0]!.work_id;
      }
      citationAxis = {
        status: "unresolved",
        detail:
          resolutionWithDate.warnings[0] ??
          `Citation "${reqItem.citation_text}" could not be resolved to any recorded authority or provision.`,
      };
      itemWarnings.push(...resolutionWithDate.warnings);
    }

    // -----------------------------------------------------------------------
    // Axis 3: version_resolved_for_requested_date
    // -----------------------------------------------------------------------
    let versionAxis: VerificationAxisResult;

    if (!requestedDate) {
      versionAxis = {
        status: "not_provided",
        detail: "No requested_date was provided for temporal version resolution.",
      };
    } else if (!ISO_DATE_RE.test(requestedDate)) {
      versionAxis = {
        status: "unresolved",
        detail: `Requested date "${requestedDate}" is not a valid YYYY-MM-DD date.`,
      };
    } else {
      const workIdForHistory =
        resolvedWorkId ??
        resolutionWithDate.candidates[0]?.work_id ??
        probeWithoutDate.candidates[0]?.work_id ??
        null;

      if (!workIdForHistory) {
        versionAxis = {
          status: "unresolved",
          detail: `Cannot resolve version for ${requestedDate} because no legal work matched "${reqItem.citation_text}".`,
        };
      } else {
        const history = await getLegalHistoryAsync(
          db,
          {
            work_id: workIdForHistory,
            requested_date: requestedDate,
            workspace_scope: input.workspace_scope,
            evidence_ref: effectiveEvidenceRef,
          },
          ctx,
        );

        if (history.history_mode === "current_only" || history.unsupported_date_requested) {
          versionAxis = {
            status: "unsupported_history",
            detail:
              history.caveats[0] ??
              `Historical text for "${history.canonical_title ?? workIdForHistory}" as of ${requestedDate} is unsupported (history_mode=${history.history_mode}, supported_range=${history.supported_range.from ?? "null"}..${history.supported_range.to ?? "null"}).`,
          };
          itemWarnings.push(versionAxis.detail);
        } else if (history.matched_version_id) {
          versionAxis = {
            status: "verified",
            detail: `Resolved version ${history.matched_version_id} covering requested_date=${requestedDate} (history_mode=${history.history_mode}).`,
          };
        } else {
          versionAxis = {
            status: "unresolved",
            detail: `No recorded version matched requested_date=${requestedDate} for work ${workIdForHistory}.`,
          };
        }
      }
    }

    // -----------------------------------------------------------------------
    // Axis 2: quotation_matches_recorded_text
    // -----------------------------------------------------------------------
    let quotationAxis: VerificationAxisResult;

    if (reqItem.quoted_text === undefined) {
      quotationAxis = {
        status: "not_provided",
        detail: "No quoted_text was supplied for quotation verification.",
      };
    } else if (citationAxis.status !== "verified" || !resolvedFragmentId) {
      quotationAxis = {
        status: "unresolved",
        detail:
          "Cannot verify quoted_text because citation did not uniquely resolve to a single recorded fragment.",
      };
    } else if (versionAxis.status === "unsupported_history") {
      quotationAxis = {
        status: "unresolved",
        detail: `Cannot verify quoted_text for requested_date=${requestedDate} because historical text for that date is unsupported (source does not preserve that point-in-time version).`,
      };
    } else if (hydrationIntegrityFailed) {
      quotationAxis = {
        status: "unresolved",
        detail: `Quotation verification aborted due to content integrity failure (CorpusIntegrityError): ${hydrationFailureDetail}`,
      };
    } else if (resolvedOriginalText === null) {
      quotationAxis = {
        status: "unresolved",
        detail: `Cannot verify quoted_text because full verbatim fragment text could not be hydrated: ${hydrationFailureDetail ?? "text unavailable"}.`,
      };
    } else if (resolvedTextAuthority === "publisher_summary") {
      quotationAxis = {
        status: "unresolved",
        detail:
          "Recorded fragment has text_authority='publisher_summary' (non-authoritative summary); verbatim quotation verification cannot pass against a publisher summary.",
      };
      itemWarnings.push(
        `Fragment ${resolvedFragmentId} is a publisher_summary and cannot serve as verbatim authoritative text for quotation verification.`,
      );
    } else {
      const cmp = compareQuotation(reqItem.quoted_text, resolvedOriginalText);
      quotationAxis = {
        status: cmp.matched ? "verified" : "mismatch",
        detail: cmp.detail,
      };
    }

    // -----------------------------------------------------------------------
    // Axis 4: source_authenticity_checked
    // -----------------------------------------------------------------------
    let authenticityAxis: VerificationAxisResult;

    if (citationAxis.status !== "verified" || !resolvedFragmentId || !resolvedSnapshotHash) {
      authenticityAxis = {
        status: "unresolved",
        detail:
          "Source snapshot authenticity could not be checked because citation did not uniquely resolve to a recorded fragment.",
      };
    } else if (hydrationIntegrityFailed) {
      authenticityAxis = {
        status: "unresolved",
        detail: `Source content integrity check FAILED (CorpusIntegrityError): ${hydrationFailureDetail}`,
      };
    } else {
      const receipt = overlaySnapshotReceipt ?? lookupSnapshotReceipt(db, resolvedSnapshotHash);
      const provenanceUrl = resolvedOfficialUrl ?? receipt?.final_url ?? receipt?.source_url ?? null;
      if (receipt && provenanceUrl) {
        const fixtureLabel =
          receipt.fixture_backed === 1 ? "fixture_backed=true" : "fixture_backed=false (live)";
        const isSecondarySource =
          resolvedTextAuthority === "secondary_transcription" ||
          receipt.source_id === "GLOBAL_LEXIFINA" ||
          receipt.source_id === "CN_LAW_CORPUS";
        const secondaryCaveat = isSecondarySource
          ? ` Secondary third-party transcription receipt (${receipt.source_id}); NOT official publisher authentication — verify against the official publisher before formal legal reliance.`
          : "";
        authenticityAxis = {
          status: "verified",
          detail: `Matched recorded AcquisitionSnapshot ${receipt.snapshot_id} (${fixtureLabel}, sha256=${receipt.sha256}, url=${provenanceUrl}, retrieved_at=${receipt.retrieved_at}). Note: snapshot SHA-256 proves snapshot identity and provenance receipt only, NOT legal authority or current force of law.${secondaryCaveat}`,
        };
        if (isSecondarySource) {
          itemWarnings.push(
            `Secondary third-party transcription source (${receipt.source_id}): snapshot receipt verifies secondary mirror integrity only, NOT official publisher authority.`,
          );
        }
        if (receipt.fixture_backed === 1) {
          itemWarnings.push(
            `Verified against fixture-backed snapshot (${receipt.snapshot_id}); re-verify against live official source for time-sensitive matters.`,
          );
        }
      } else {
        authenticityAxis = {
          status: "unresolved",
          detail: `Fragment ${resolvedFragmentId} lacks a matching AcquisitionSnapshot receipt or provenance URL for hash ${resolvedSnapshotHash}.`,
        };
      }
    }

    // -----------------------------------------------------------------------
    // Axis 5 & Axis 6: Strictly separated non-automated legal judgment axes
    // -----------------------------------------------------------------------
    const propositionAxis: VerificationAxisResult = {
      status: "not_assessed",
      detail: reqItem.proposition_claim
        ? `Substantive legal proposition ("${reqItem.proposition_claim.slice(0, 120)}") is NOT assessed by deterministic citation verification; valid citation/quotation does not prove a legal proposition.`
        : "Substantive proposition support is not automatically asserted by citation verification.",
    };

    const applicabilityAxis: VerificationAxisResult = {
      status: "not_determined",
      detail:
        "Applicability to specific case facts requires legal judgment outside retrieval verification.",
    };

    results.push({
      item_id: reqItem.item_id,
      citation_text: reqItem.citation_text,
      resolved_work_id: resolvedWorkId,
      resolved_version_id: resolvedVersionId,
      resolved_fragment_id: resolvedFragmentId,
      official_url: resolvedOfficialUrl,
      snapshot_hash: resolvedSnapshotHash,
      citation_resolved: citationAxis,
      quotation_matches_recorded_text: quotationAxis,
      version_resolved_for_requested_date: versionAxis,
      source_authenticity_checked: authenticityAxis,
      proposition_supported: propositionAxis,
      applicability_to_facts: applicabilityAxis,
      warnings: [...new Set(itemWarnings)],
    });
  }

  return LegalVerifyCitationsOutputSchema.parse({
    evaluated_at: evaluatedAt,
    results,
    warnings: topWarnings,
  });
}
