import {
  type AcquisitionSnapshot,
  type AdapterFetchRequest,
  type AdapterFetchResult,
  type AdapterHealthCheckResult,
  type AdapterSearchItem,
  type AdapterSearchQuery,
  type AdapterSearchResult,
  type AdapterTreatyStatusRequest,
  type AdapterTreatyStatusResult,
  type ComplianceGateStatus,
  type Fragment,
  type LanguageRendition,
  type LegalVersion,
  type LegalWork,
  type SourceAdapter,
  type SourceRecord,
  type TreatyParticipantStatus,
  type TreatyRecord,
  TreatyRecordSchema,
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
  parseHumanDateToIso,
  resolveWorkspaceScope,
  scoreTextMatch,
  stripXmlTags,
} from "./http-client.js";

const UNTC_TERMS_URL = "https://treaties.un.org/Pages/TermsAndConditions.aspx";
const UNTC_VCLT_URL =
  "https://treaties.un.org/Pages/ViewDetailsIII.aspx?src=TREATY&mtdsg_no=XXIII-1&chapter=23&Temp=mtdsg3&clang=_en";
const UNTC_CISG_URL =
  "https://treaties.un.org/Pages/ViewDetails.aspx?src=TREATY&mtdsg_no=X-10&chapter=10&clang=_en";

interface UntcFixtureParticipant {
  participant: string;
  signature_date: string | null;
  action_date_and_type: string | null;
}

interface UntcFixtureJson {
  source_id: string;
  treaty_title: string;
  chapter: string;
  mtdsg_no: string;
  adoption_place_and_date: string;
  entry_into_force: string;
  registration: string;
  status_summary: {
    signatories: number;
    parties: number;
  };
  total_participant_rows_parsed: number;
  sample_participants_first_20: UntcFixtureParticipant[];
  reservations_and_declarations_observed: boolean;
  reservations_and_declarations_excerpt: string;
  source_url: string;
  retrieved_utc: string;
  also_verified_treaty?: {
    treaty: string;
    mtdsg_no: string;
    source_url: string;
  };
}

/**
 * Parse UNTC participant action column (e.g., "27 Jun 2001 a", "1 Sep 1993 d", "5 Dec 1972").
 */
export function parseUntcParticipantRow(
  raw: UntcFixtureParticipant,
  reservationsFullText: string,
): TreatyParticipantStatus {
  const cleanName = raw.participant.replace(/\s+\d+$/, "").trim();
  const sigIso = parseHumanDateToIso(raw.signature_date);
  const actionRaw = raw.action_date_and_type?.trim() ?? null;
  const actionDateIso = parseHumanDateToIso(actionRaw);

  let ratificationDate: string | null = null;
  let accessionDate: string | null = null;
  let successionDate: string | null = null;
  let actionTypeNormalized: string | null = actionRaw;

  if (actionRaw && actionDateIso) {
    if (/\ba\b/i.test(actionRaw)) {
      accessionDate = actionDateIso;
      actionTypeNormalized = `${actionRaw} (accession)`;
    } else if (/\bd\b/i.test(actionRaw)) {
      successionDate = actionDateIso;
      actionTypeNormalized = `${actionRaw} (succession)`;
    } else if (/\bAA\b|\bA\b/.test(actionRaw)) {
      ratificationDate = actionDateIso;
      actionTypeNormalized = `${actionRaw} (acceptance/approval)`;
    } else {
      ratificationDate = actionDateIso;
      actionTypeNormalized = `${actionRaw} (ratification)`;
    }
  } else if (sigIso) {
    actionTypeNormalized = "signature_only";
  }

  // Detect whether the participant appears in the Declarations & Reservations text
  const escapedName = cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const resRe = new RegExp(`\\b${escapedName}\\b[\\s\\S]{0,360}`, "i");
  const resMatch = reservationsFullText ? resRe.exec(reservationsFullText) : null;

  return {
    participant_name: cleanName,
    signature_date: sigIso,
    ratification_date: ratificationDate,
    accession_date: accessionDate,
    succession_date: successionDate,
    action_type_raw: actionTypeNormalized,
    entry_into_force_for_participant: null,
    has_reservations_or_declarations: Boolean(resMatch),
    reservations_or_declarations_excerpt: resMatch ? makeSnippet(resMatch[0], 320) : null,
  };
}

/**
 * Parse live UNTC ASP.NET HTML treaty details page for treaty metadata, participants, and reservations.
 */
export function parseUntcTreatyHtml(
  html: string,
  sourceUrl: string,
  snapshot: AcquisitionSnapshot,
  mtdsgFallback: string = "XXIII-1",
): { treaty: TreatyRecord; totalRowsParsed: number } {
  const plain = stripXmlTags(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " "),
  );

  const titleMatch =
    /<span[^>]*id="[^"]*lblTitle[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const treatyTitle = stripXmlTags(titleMatch?.[1] ?? "UN Treaty Collection Record");

  const mtdsgMatch = /mtdsg_no=([A-Za-z0-9._-]+)/i.exec(sourceUrl);
  const mtdsgNo = mtdsgMatch?.[1] ?? mtdsgFallback;

  const regMatch = /Registration[^:]*:\s*([^.]+No\.\s*\d+)/i.exec(plain);
  const eifMatch = /Entry into force\s*:?\s*([^.]+(?:\.[^.]+)?)/i.exec(plain);
  const adoptMatch = /Vienna,\s*23 May 1969|([A-Z][a-z]+,\s*\d{1,2}\s+[A-Z][a-z]+\s+\d{4})/.exec(plain);
  const sigCountMatch = /Signatories\s*:?\s*(\d+)/i.exec(plain);
  const partyCountMatch = /Parties\s*:?\s*(\d+)/i.exec(plain);

  const declIdx = plain.search(/Declarations and Reservations/i);
  const reservationsText = declIdx >= 0 ? plain.slice(declIdx, declIdx + 40_000) : "";

  const participants: TreatyParticipantStatus[] = [];
  for (const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...(tr[1] ?? "").matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
      stripXmlTags(c[1] ?? ""),
    );
    if (cells.length >= 3) {
      const name = cells[0] ?? "";
      const sig = cells[1] || null;
      const act = cells[2] || null;
      if (
        name &&
        !/^participant$/i.test(name) &&
        ((sig && /\d{4}/.test(sig)) || (act && /\d{4}/.test(act)))
      ) {
        participants.push(
          parseUntcParticipantRow(
            { participant: name, signature_date: sig, action_date_and_type: act },
            reservationsText,
          ),
        );
      }
    }
  }

  const workId = deterministicId("work", "INT_UNTC", mtdsgNo);
  const treaty = TreatyRecordSchema.parse({
    treaty_id: deterministicId("treaty", "INT_UNTC", mtdsgNo),
    work_id: workId,
    depositary: "Secretary-General of the United Nations (UNTC)",
    mtdsg_no: mtdsgNo,
    registration_number: regMatch?.[1]?.trim() ?? null,
    adoption_place_and_date: adoptMatch?.[0]?.trim() ?? null,
    entry_into_force_date: parseHumanDateToIso(eifMatch?.[1]),
    entry_into_force_rule: eifMatch?.[1]?.trim() ?? null,
    signatories_count: sigCountMatch?.[1] ? Number.parseInt(sigCountMatch[1], 10) : null,
    parties_count: partyCountMatch?.[1] ? Number.parseInt(partyCountMatch[1], 10) : null,
    participants,
    reservations_and_declarations_summary: reservationsText ? makeSnippet(reservationsText, 500) : null,
    official_url: sourceUrl,
    snapshot_hash: snapshot.sha256,
    retrieved_at: snapshot.retrieved_at,
  });

  // Preserve title on return via work construction
  void treatyTitle;
  return { treaty, totalRowsParsed: participants.length };
}

function normalizeParticipantQuery(name: string): string {
  return normalizeLegalText(name).toLowerCase();
}

export class IntUntcAdapter implements SourceAdapter {
  public readonly sourceId = "INT_UNTC";
  private readonly mode: AdapterMode;
  private readonly options: GlobalAdapterOptions;
  private readonly record: SourceRecord;

  constructor(options: GlobalAdapterOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "fixture";
    this.record = loadSourceRecord(this.sourceId, options.registryPath);
  }

  public capabilities(): SourceRecord {
    return structuredClone(this.record);
  }

  public complianceGate(): ComplianceGateStatus {
    return buildDefaultComplianceGate(this.record, {
      reason:
        "INT_UNTC parses official UN Treaty Collection depositary status pages (polite read-only GET; verify UN redistribution terms before bulk republishing).",
    });
  }

  private loadFixtureTreaty(): {
    raw: UntcFixtureJson;
    treaty: TreatyRecord;
    work: LegalWork;
    version: LegalVersion;
    rendition: LanguageRendition;
    fragments: Fragment[];
    snapshot: AcquisitionSnapshot;
  } {
    const fix = loadGlobalFixture(
      this.sourceId,
      "int_untc_vclt_1969_parsed.json",
      this.options.fixturesDir,
    );
    const raw = JSON.parse(fix.text) as UntcFixtureJson;
    const workId = deterministicId("work", this.sourceId, raw.mtdsg_no);

    const participants = raw.sample_participants_first_20.map((p) =>
      parseUntcParticipantRow(p, raw.reservations_and_declarations_excerpt),
    );

    const eifIso = parseHumanDateToIso(raw.entry_into_force);
    const adoptIso = parseHumanDateToIso(raw.adoption_place_and_date);

    const treaty = TreatyRecordSchema.parse({
      treaty_id: deterministicId("treaty", this.sourceId, raw.mtdsg_no),
      work_id: workId,
      depositary: "Secretary-General of the United Nations (UNTC)",
      mtdsg_no: raw.mtdsg_no,
      registration_number: raw.registration,
      adoption_place_and_date: raw.adoption_place_and_date,
      entry_into_force_date: eifIso,
      entry_into_force_rule: raw.entry_into_force,
      signatories_count: raw.status_summary.signatories,
      parties_count: raw.status_summary.parties,
      participants,
      reservations_and_declarations_summary: raw.reservations_and_declarations_excerpt,
      official_url: raw.source_url,
      snapshot_hash: fix.snapshot.sha256,
      retrieved_at: raw.retrieved_utc,
    });

    const work: LegalWork = {
      work_id: workId,
      jurisdiction_id: "int-un-treaties",
      issuing_body: "United Nations (Depositary: Secretary-General)",
      document_kind: "treaty",
      authority_level: "international_treaty",
      authority_evidence: `Official UNTC depositary status record (${raw.mtdsg_no}, ${raw.registration}, ${raw.status_summary.signatories} signatories, ${raw.status_summary.parties} parties).`,
      publisher_identifiers: {
        mtdsg_no: raw.mtdsg_no,
        chapter: raw.chapter,
        registration: raw.registration,
        signatories_count: String(raw.status_summary.signatories),
        parties_count: String(raw.status_summary.parties),
        total_participant_rows_parsed: String(raw.total_participant_rows_parsed),
        reservations_or_declarations_present: String(raw.reservations_and_declarations_observed),
      },
      canonical_title: `${raw.treaty_title} (1969)`,
      original_language: "en",
      workspace_scope: "public",
      source_id: this.sourceId,
      official_url: raw.source_url,
    };

    const versionId = deterministicId("ver", workId, eifIso ?? "1980-01-27");
    const version: LegalVersion = {
      version_id: versionId,
      work_id: workId,
      version_label: `Depositary status snapshot (${raw.retrieved_utc.slice(0, 10)})`,
      publisher_version_id: raw.mtdsg_no,
      enacted_date: adoptIso,
      published_date: eifIso,
      effective_from: eifIso,
      effective_to: null,
      decision_date: null,
      observed_at: raw.retrieved_utc,
      temporal_granularity: "day",
      temporal_uncertainty:
        "UNTC depositary status reflects live ratification/accession/reservation filings as of retrieval timestamp.",
      status: "in_force",
      status_source: "treaties.un.org depositary status page",
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: adoptIso,
        to: raw.retrieved_utc.slice(0, 10),
        complete: true,
        note: "UNTC records adoption, entry into force, and participant signature/ratification/accession/succession dates.",
      },
    };

    const renId = deterministicId("ren", versionId, "en");
    const rendition: LanguageRendition = {
      rendition_id: renId,
      version_id: versionId,
      language: "en",
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: raw.source_url,
      content_type: "application/json",
    };

    const summaryText = `${raw.treaty_title} (${raw.mtdsg_no}). Adopted: ${raw.adoption_place_and_date}. Entry into force: ${raw.entry_into_force}. Registration: ${raw.registration}. Signatories: ${raw.status_summary.signatories}; Parties: ${raw.status_summary.parties}. Reservations/Declarations observed: ${raw.reservations_and_declarations_observed}.`;
    const fragments: Fragment[] = [
      {
        fragment_id: deterministicId("frag", renId, "status-summary"),
        rendition_id: renId,
        version_id: versionId,
        work_id: workId,
        anchor: "status-summary",
        parent_headings: [work.canonical_title, "Depositary Status"],
        sequence_index: 0,
        original_text: summaryText,
        normalized_text: normalizeLegalText(summaryText),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "untc_html_parsed_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: raw.source_url,
        snapshot_hash: fix.snapshot.sha256,
        text_authority: "authoritative_text",
      },
      {
        fragment_id: deterministicId("frag", renId, "reservations-declarations"),
        rendition_id: renId,
        version_id: versionId,
        work_id: workId,
        anchor: "reservations-declarations",
        parent_headings: [work.canonical_title, "Declarations and Reservations"],
        sequence_index: 1,
        original_text: raw.reservations_and_declarations_excerpt,
        normalized_text: normalizeLegalText(raw.reservations_and_declarations_excerpt),
        normalization_version: NORMALIZATION_VERSION,
        extraction_method: "untc_html_parsed_json",
        is_ocr: false,
        uncertainty_spans: [],
        official_url: raw.source_url,
        snapshot_hash: fix.snapshot.sha256,
        text_authority: "authoritative_text",
      },
    ];

    return { raw, treaty, work, version, rendition, fragments, snapshot: fix.snapshot };
  }

  public async treatyStatus(
    request: AdapterTreatyStatusRequest,
    signal?: AbortSignal,
  ): Promise<AdapterTreatyStatusResult> {
    const warnings: string[] = [];
    const q = request.treaty_query_or_id.trim();

    if (this.mode === "live" || this.mode === "hybrid") {
      const targetUrl = /X-10|CISG|Sale of Goods/i.test(q) ? UNTC_CISG_URL : UNTC_VCLT_URL;
      const mtdsgFallback = /X-10|CISG|Sale of Goods/i.test(q) ? "X-10" : "XXIII-1";
      try {
        const res = await fetchWithSnapshot(targetUrl, {
          sourceId: this.sourceId,
          headers: { Accept: "text/html" },
          timeoutMs: this.options.timeoutMs,
          signal,
          fetchFn: this.options.fetchFn,
          rightsNote: "Official UNTC depositary status page; read-only HTML GET.",
          licenseUrl: UNTC_TERMS_URL,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { treaty } = parseUntcTreatyHtml(res.bodyText, res.finalUrl, res.snapshot, mtdsgFallback);
        return this.filterTreatyParticipants(
          treaty,
          request,
          treaty.participants.length,
          false,
          warnings,
        );
      } catch (err) {
        if (this.mode === "live") {
          return {
            source_id: this.sourceId,
            found: false,
            treaty: null,
            fields_retrieved: [],
            missing_fields: ["treaty_record"],
            warnings: [
              `INT_UNTC live treatyStatus failed: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixture_backed: false,
          };
        }
        warnings.push(
          `Live INT_UNTC fetch failed; fell back to verified Phase 0 VCLT 1969 fixture (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    const loaded = this.loadFixtureTreaty();
    const matchesVclt =
      !q ||
      /vclt|vienna|law of treaties|xxiii[-.]?1|18232|1969/i.test(q) ||
      q === loaded.work.work_id ||
      q === loaded.treaty.treaty_id;

    if (!matchesVclt) {
      return {
        source_id: this.sourceId,
        found: false,
        treaty: null,
        fields_retrieved: [],
        missing_fields: ["treaty_record"],
        warnings: [
          `Treaty "${q}" not present in offline Phase 0 fixture (VCLT 1969 XXIII-1 is fixture-verified).`,
        ],
        fixture_backed: true,
      };
    }

    return this.filterTreatyParticipants(
      loaded.treaty,
      request,
      loaded.raw.total_participant_rows_parsed,
      true,
      warnings,
    );
  }

  private filterTreatyParticipants(
    treaty: TreatyRecord,
    request: AdapterTreatyStatusRequest,
    totalRowsParsed: number,
    fixtureBacked: boolean,
    warnings: string[],
  ): AdapterTreatyStatusResult {
    const fieldsRetrieved = [
      "mtdsg_no",
      "registration_number",
      "adoption_place_and_date",
      "entry_into_force_date",
      "entry_into_force_rule",
      "signatories_count",
      "parties_count",
      "participants",
      "reservations_and_declarations_summary",
    ];
    const missingFields: string[] = [
      "entry_into_force_for_participant (UNTC status table records deposit date; individual entry-into-force computed per treaty Art. 84 rule)",
    ];

    let filteredParticipants = treaty.participants;
    if (request.participants && request.participants.length > 0) {
      const matched: TreatyParticipantStatus[] = [];
      for (const wanted of request.participants) {
        const wNorm = normalizeParticipantQuery(wanted);
        const found = treaty.participants.find((p) => {
          const pNorm = normalizeParticipantQuery(p.participant_name);
          return pNorm === wNorm || pNorm.includes(wNorm) || wNorm.includes(pNorm);
        });
        if (found) {
          matched.push(found);
        } else {
          missingFields.push(`participant:${wanted}`);
          warnings.push(
            fixtureBacked && totalRowsParsed > treaty.participants.length
              ? `Participant "${wanted}" is not in the alphabetical first-${treaty.participants.length} fixture subset (of ${totalRowsParsed} parsed UNTC rows); switch to live mode to retrieve full UNTC participant table without fabricating dates.`
              : `Participant "${wanted}" not found in UNTC participant table for ${treaty.mtdsg_no}.`,
          );
        }
      }
      filteredParticipants = matched;
    }

    const finalTreaty: TreatyRecord = {
      ...treaty,
      participants: filteredParticipants,
      reservations_and_declarations_summary:
        request.include_reservations === false
          ? null
          : treaty.reservations_and_declarations_summary,
    };

    return {
      source_id: this.sourceId,
      found: true,
      treaty: finalTreaty,
      fields_retrieved: fieldsRetrieved,
      missing_fields: missingFields,
      warnings,
      fixture_backed: fixtureBacked,
    };
  }

  public async search(
    query: AdapterSearchQuery,
    _signal?: AbortSignal,
  ): Promise<AdapterSearchResult> {
    const workspaceScope = resolveWorkspaceScope(query.workspace_scope);
    const loaded = this.loadFixtureTreaty();
    const work: LegalWork = { ...loaded.work, workspace_scope: workspaceScope };
    const items: AdapterSearchItem[] = [];

    for (const frag of loaded.fragments) {
      const score = scoreTextMatch(
        query.query,
        work.canonical_title,
        loaded.raw.mtdsg_no,
        "VCLT",
        frag.original_text,
      );
      if (score > 0) {
        items.push({
          work,
          version: loaded.version,
          rendition: loaded.rendition,
          fragment: frag,
          snapshot: loaded.snapshot,
          score,
          snippet: makeSnippet(frag.original_text),
          temporal_caveat: null,
        });
      }
    }

    return {
      source_id: this.sourceId,
      items: items.slice(0, query.limit ?? 10),
      next_cursor: null,
      filters_applied: [],
      filters_unsupported: [],
      warnings: [],
      fixture_backed: true,
    };
  }

  public async fetch(
    request: AdapterFetchRequest,
    signal?: AbortSignal,
  ): Promise<AdapterFetchResult> {
    const workspaceScope = resolveWorkspaceScope(request.workspace_scope);
    if (this.mode === "live") {
      const status = await this.treatyStatus(
        { treaty_query_or_id: request.publisher_identifier ?? "XXIII-1" },
        signal,
      );
      if (!status.found || !status.treaty) {
        return {
          source_id: this.sourceId,
          found: false,
          work: null,
          version: null,
          renditions: [],
          fragments: [],
          snapshots: [],
          warnings: status.warnings,
          fixture_backed: false,
        };
      }
    }

    const loaded = this.loadFixtureTreaty();
    return {
      source_id: this.sourceId,
      found: true,
      work: { ...loaded.work, workspace_scope: workspaceScope },
      version: loaded.version,
      renditions: [loaded.rendition],
      fragments: loaded.fragments,
      snapshots: [loaded.snapshot],
      warnings: [],
      fixture_backed: true,
    };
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
        detail: "Running in deterministic fixture mode over verified UNTC VCLT 1969 (XXIII-1) depositary fixture.",
      };
    }

    try {
      const res = await fetchWithSnapshot(UNTC_VCLT_URL, {
        sourceId: this.sourceId,
        timeoutMs: this.options.timeoutMs,
        signal,
        fetchFn: this.options.fetchFn,
        licenseUrl: UNTC_TERMS_URL,
      });
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: res.ok ? "healthy" : res.accessBlocked ? "blocked" : "degraded",
        checked_at: checkedAt,
        latency_ms: res.elapsedMs,
        detail: `Live UNTC VCLT page returned HTTP ${res.status} (${res.snapshot.byte_length} bytes).`,
      };
    } catch (err) {
      return {
        source_id: this.sourceId,
        lifecycle_status: this.record.lifecycle_status,
        operational_ingestion_gate: this.record.operational_ingestion_gate,
        status: "degraded",
        checked_at: checkedAt,
        latency_ms: null,
        detail: `Live INT_UNTC probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
