import assert from "node:assert/strict";
import test from "node:test";
import {
  AcquisitionSnapshotSchema,
  ScholarshipAccessInfoSchema,
  SourceRecordSchema,
  TreatyRecordSchema,
} from "../src/contracts/index.js";
import {
  COURTLISTENER_MISSING_TOKEN_WARNING,
  ChFedlexAdapter,
  CourtListenerAdapter,
  CrossrefScholarshipAdapter,
  DeGiiAdapter,
  EuEurlexCellarAdapter,
  GLOBAL_SOURCE_IDS,
  GlobalLexifinaAdapter,
  IntIcjAdapter,
  IntUntcAdapter,
  JpEgovAdapter,
  LEGIFRANCE_BLOCKED_WARNING,
  LegifranceAdapter,
  OpenAlexScholarshipAdapter,
  POLITE_USER_AGENT,
  UkLegislationAdapter,
  UsEcfrAdapter,
  UsGovinfoAdapter,
  CROSSREF_MAX_RETRY_AFTER_MS,
  CROSSREF_POLITE_MIN_INTERVAL_MS,
  CROSSREF_PUBLIC_MIN_INTERVAL_MS,
  UK_TRANSIENT_RETRY_BACKOFF_MS,
  createGlobalAdapters,
  fetchWithSnapshot,
  mapJpRevisionStatus,
  parseIcjCaseIndexHtml,
  parseIcjCaseListHtml,
  parseRetryAfterMs,
  planUkAtomSearch,
  redactHeadersForDiagnostics,
  redactUrlSecrets,
} from "../src/adapters/global/index.js";

// ===========================================================================
// 0. Polite HTTP & Snapshot Client
// ===========================================================================

test("fetchWithSnapshot attaches polite User-Agent, computes real SHA-256, redacts secrets, and detects 401/403/WAF blocks", async () => {
  let seenUserAgent = "";
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenUserAgent = hdrs["User-Agent"] ?? "";

    if (url.includes("waf-blocked")) {
      return new Response("Cloudflare challenge", {
        status: 403,
        headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
      });
    }
    if (url.includes("unauth")) {
      return new Response('{"detail":"Unauthorized"}', {
        status: 401,
        headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="api"' },
      });
    }
    return new Response('{"hello":"world"}', {
      status: 200,
      headers: { "content-type": "application/json", "set-cookie": "session=supersecret" },
    });
  };

  const okRes = await fetchWithSnapshot(
    "https://example.org/data?api_key=TOP_SECRET_VALUE&q=test",
    {
      sourceId: "TEST_SOURCE",
      headers: { Authorization: "Bearer SECRET_TOKEN", "X-Api-Key": "SECRET_KEY" },
      fetchFn: mockFetch,
    },
  );

  assert.equal(seenUserAgent, POLITE_USER_AGENT);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.match(okRes.snapshot.sha256, /^[a-f0-9]{64}$/);
  assert.equal(okRes.snapshot.byte_length, Buffer.byteLength('{"hello":"world"}'));
  assert.equal(okRes.snapshot.fixture_backed, false);
  assert.ok(!okRes.snapshot.source_url.includes("TOP_SECRET_VALUE"));
  assert.ok(okRes.snapshot.source_url.includes("api_key=REDACTED"));
  assert.equal(okRes.headers["set-cookie"], "[REDACTED]");
  assert.doesNotThrow(() => AcquisitionSnapshotSchema.parse(okRes.snapshot));

  const redacted = redactHeadersForDiagnostics({
    Authorization: "Bearer xyz",
    "x-api-key": "abc",
    Accept: "application/json",
  });
  assert.equal(redacted.Authorization, "[REDACTED]");
  assert.equal(redacted["x-api-key"], "[REDACTED]");
  assert.equal(redacted.Accept, "application/json");
  assert.ok(!redactUrlSecrets("https://api.test/?token=secret123").includes("secret123"));

  const wafRes = await fetchWithSnapshot("https://example.org/waf-blocked", {
    sourceId: "TEST_SOURCE",
    fetchFn: mockFetch,
  });
  assert.equal(wafRes.ok, false);
  assert.equal(wafRes.accessBlocked, true);
  assert.match(wafRes.blockReason ?? "", /Cloudflare/i);

  const unauthRes = await fetchWithSnapshot("https://example.org/unauth", {
    sourceId: "TEST_SOURCE",
    fetchFn: mockFetch,
  });
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.accessBlocked, true);
  assert.match(unauthRes.blockReason ?? "", /401/);

  // Timeout & caller AbortSignal propagation
  let cancelFetchCalled = false;
  const slowFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("cancel")) cancelFetchCalled = true;
    return new Promise((_resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(init.signal.reason ?? new Error("Aborted"));
        return;
      }
      init?.signal?.addEventListener("abort", () => {
        reject(init.signal?.reason ?? new Error("Aborted"));
      });
    });
  };

  await assert.rejects(
    () =>
      fetchWithSnapshot("https://example.org/slow", {
        sourceId: "TEST_SOURCE",
        timeoutMs: 25,
        fetchFn: slowFetch,
      }),
    /HTTP timeout after 25ms/,
  );

  const callerAc = new AbortController();
  callerAc.abort(new Error("manual cancel"));
  await assert.rejects(
    () =>
      fetchWithSnapshot("https://example.org/cancel", {
        sourceId: "TEST_SOURCE",
        signal: callerAc.signal,
        fetchFn: slowFetch,
      }),
    /manual cancel/,
  );
  assert.equal(cancelFetchCalled, false);
});

// ===========================================================================
// 1. Factory covering all 14 global source families (incl. US_ECFR & GLOBAL_LEXIFINA)
// ===========================================================================

test("createGlobalAdapters registers all 14 global source families with valid SourceRecord capabilities", async () => {
  const suite = createGlobalAdapters({ mode: "fixture", env: {} });
  assert.equal(suite.all.length, 14);
  const ids = suite.all.map((a) => a.sourceId);
  assert.deepEqual(ids, [...GLOBAL_SOURCE_IDS]);
  assert.ok(suite.US_ECFR instanceof UsEcfrAdapter);
  assert.ok(suite.GLOBAL_LEXIFINA instanceof GlobalLexifinaAdapter);

  for (const adapter of suite.all) {
    const cap = adapter.capabilities();
    assert.doesNotThrow(() => SourceRecordSchema.parse(cap));
    assert.equal(cap.source_id, adapter.sourceId);
    const gate = adapter.complianceGate();
    assert.equal(gate.source_id, adapter.sourceId);
  }

  // Spot-check US_ECFR & GLOBAL_LEXIFINA wired through createGlobalAdapters()
  const ecfrRes = await suite.US_ECFR.fetch({ publisher_identifier: "45 CFR 164.520" });
  assert.equal(ecfrRes.found, true);
  assert.equal(ecfrRes.fixture_backed, true);
  assert.ok(ecfrRes.fragments.length >= 4);

  const lexRes = await suite.GLOBAL_LEXIFINA.search({
    query: "BW 7:670",
    jurisdictions: ["nl-national"],
  });
  assert.equal(lexRes.fixture_backed, true);
  assert.equal(lexRes.items.length, 1);
  assert.equal(lexRes.items[0]?.fragment.text_authority, "secondary_transcription");
  assert.equal(
    lexRes.items[0]?.work.publisher_identifiers.source_authority,
    "secondary_third_party",
  );
  assert.ok(lexRes.warnings.some((w) => w.includes("NOT the official publisher")));
});

// ===========================================================================
// 2. UK_LEGISLATION
// ===========================================================================

test("UK_LEGISLATION parses CLML enacted/point-in-time/revised + AKN 3.0, preserves RestrictExtent, section anchors & OGL v3.0", async () => {
  const uk = new UkLegislationAdapter({ mode: "fixture" });

  // Revised DPA 2018 s.1
  const revised = await uk.fetch({ publisher_identifier: "ukpga/2018/12/section/1" });
  assert.equal(revised.found, true);
  assert.equal(revised.work?.publisher_identifiers.restrict_extent, "E+W+S+N.I.");
  assert.equal(revised.work?.publisher_identifiers.dct_valid, "2026-09-30");
  assert.equal(revised.work?.publisher_identifiers.version_variant, "revised");
  assert.match(revised.snapshots[0]?.license_url ?? "", /open-government-licence\/version\/3/);
  assert.ok(revised.fragments.some((f) => f.anchor === "section-1-2" && f.original_text.includes("UK GDPR")));
  assert.ok(revised.fragments.some((f) => f.anchor === "section-1-6" && f.original_text.includes("Information Commission.")));

  // As-enacted DPA 2018 s.1
  const enacted = await uk.fetch({
    publisher_identifier: "ukpga/2018/12/section/1/enacted",
  });
  assert.equal(enacted.found, true);
  assert.equal(enacted.work?.publisher_identifiers.version_variant, "enacted");
  assert.equal(enacted.version?.enacted_date, "2018-05-23");
  assert.ok(enacted.fragments.some((f) => f.anchor === "section-1-6" && f.original_text.includes("Information Commissioner")));

  // Point-in-time 2018-05-25 DPA 2018 s.1
  const pit = await uk.fetch({
    publisher_identifier: "ukpga/2018/12/section/1",
    as_of: "2018-05-25",
  });
  assert.equal(pit.found, true);
  assert.equal(pit.work?.publisher_identifiers.version_variant, "point_in_time");
  assert.equal(pit.work?.publisher_identifiers.dct_valid, "2018-05-25");
  assert.equal(pit.version?.effective_from, "2018-05-25");
  assert.equal(pit.version?.effective_to, "2018-07-23");
  assert.ok(pit.fragments.some((f) => f.original_text.includes("GDPR")));

  // HRA 1998 s.1 Akoma Ntoso 3.0 XML
  const hra = await uk.fetch({ publisher_identifier: "ukpga/1998/42/section/1" });
  assert.equal(hra.found, true);
  assert.equal(hra.work?.canonical_title, "Human Rights Act 1998");
  assert.equal(hra.work?.publisher_identifiers.restrict_extent, "E+W+S+N.I.");
  assert.equal(hra.renditions[0]?.content_type, "application/akn+xml");
  assert.ok(hra.fragments.some((f) => f.anchor === "section-1-1" && f.original_text.includes("the Convention rights")));

  // History timeline & Atom search
  const hist = await uk.history({ work_id: revised.work!.work_id, requested_date: "2015-01-01" });
  assert.equal(hist.history_mode, "point_in_time_uri");
  assert.equal(hist.versions.length, 3);
  assert.equal(hist.unsupported_date_requested, true);

  const searchRes = await uk.search({ query: "Competent Authorities", limit: 5 });
  assert.ok(searchRes.items.length >= 1);
  assert.ok(searchRes.items.some((i) => i.work.canonical_title.includes("Competent Authorities")));
});

// ---------------------------------------------------------------------------
// UK_LEGISLATION live search resilience (mocked fetchFn; no network)
// ---------------------------------------------------------------------------

// Sanitized from a live https://www.legislation.gov.uk/ukpga/2018/data.feed?title=Data%20Protection%20Act
// response observed 2026-12-20 (HTTP 200, ~2 s; the broad /all/data.feed timed out at 25 s the same day).
const UK_DPA_ATOM_FEED = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
<title>Search Results</title>
<entry>
  <id>http://www.legislation.gov.uk/id/ukpga/2018/12</id>
  <title>Data Protection Act 2018</title>
  <link rel="self" href="http://www.legislation.gov.uk/id/ukpga/2018/12"/>
  <link href="http://www.legislation.gov.uk/ukpga/2018/12/2026-09-30"/>
  <link rel="alternate" type="application/xml" href="http://www.legislation.gov.uk/ukpga/2018/12/2026-09-30/data.xml" title="XML"/><link rel="alternate" type="application/akn+xml" href="http://www.legislation.gov.uk/ukpga/2018/12/2026-09-30/data.akn" title="AKN"/>
  <updated>2026-09-30T10:46:18Z</updated>
  <published>2019-08-19T00:00:00Z</published>
  <ukm:DocumentMainType Value="UnitedKingdomPublicGeneralAct"/><ukm:Year Value="2018"/><ukm:Number Value="12"/><ukm:CreationDate Date="2018-05-23"/>
  <summary>An Act to make provision for the regulation of the processing of information relating to individuals; and for connected purposes.</summary>
</entry>
</feed>`;
const UK_EMPTY_ATOM_FEED = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Search Results</title></feed>`;

function atom(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/atom+xml;charset=utf-8" } });
}

test("UK_LEGISLATION plans exact-citation and year-scoped Atom feeds before the broad /all/data.feed fallback", () => {
  const B = "https://www.legislation.gov.uk";
  assert.deepEqual(
    planUkAtomSearch("Data Protection Act 2018").map((s) => s.url),
    [
      `${B}/ukpga/2018/data.feed?title=Data%20Protection%20Act`,
      `${B}/all/2018/data.feed?title=Data%20Protection%20Act`,
      `${B}/all/data.feed?title=Data%20Protection%20Act%202018`,
    ],
  );
  assert.equal(
    planUkAtomSearch("Human Rights Act 1998")[0]?.url,
    `${B}/ukpga/1998/data.feed?title=Human%20Rights%20Act`,
  );
  assert.deepEqual(planUkAtomSearch("ukpga/2018/12"), [
    { url: `${B}/ukpga/2018/data.feed?number=12`, scope: "identifier", identifier: "ukpga/2018/12" },
  ]);
  assert.equal(planUkAtomSearch("UKSI/2018/0657")[0]?.url, `${B}/uksi/2018/data.feed?number=657`);
  // Secondary-legislation wording skips the ukpga-only feed.
  assert.deepEqual(
    planUkAtomSearch("Data Protection Act 2018 (Commencement No. 1) Regulations 2018").map((s) => s.scope),
    ["all_year", "all"],
  );
  // No year / identifier -> unchanged broad behavior.
  assert.deepEqual(
    planUkAtomSearch("data protection").map((s) => s.url),
    [`${B}/all/data.feed?title=data%20protection`],
  );
});

test("UK_LEGISLATION live search uses the year-scoped feed, retries once on transient 503, and stays bounded by AbortSignal", async () => {
  // 1) Single transient 503 on the year-scoped feed -> one retry after 400 ms -> success.
  const urls: string[] = [];
  const uk = new UkLegislationAdapter({
    mode: "live",
    timeoutMs: 10_000,
    fetchFn: async (input) => {
      urls.push(String(input));
      return urls.length === 1 ? atom("Service Unavailable", 503) : atom(UK_DPA_ATOM_FEED);
    },
  });
  const started = Date.now();
  const res = await uk.search({ query: "Data Protection Act 2018", limit: 3 });
  const elapsed = Date.now() - started;
  assert.deepEqual(urls, [
    "https://www.legislation.gov.uk/ukpga/2018/data.feed?title=Data%20Protection%20Act",
    "https://www.legislation.gov.uk/ukpga/2018/data.feed?title=Data%20Protection%20Act",
  ]);
  assert.ok(elapsed >= UK_TRANSIENT_RETRY_BACKOFF_MS - 20, `elapsed ${elapsed}`);
  assert.equal(res.fixture_backed, false);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0]?.work.publisher_identifiers.legislation_id, "ukpga/2018/12");
  assert.equal(
    res.items[0]?.work.publisher_identifiers.license_url,
    "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  );
  assert.ok(res.filters_applied.includes("atom_scope=type_year"));
  assert.ok(res.warnings.some((w) => /HTTP 503.*retried once after 400 ms -> HTTP 200/.test(w)));

  // 2) Exact identifier: persistent 5xx is retried exactly once, then surfaced honestly.
  let exactCalls = 0;
  const failing = new UkLegislationAdapter({
    mode: "live",
    timeoutMs: 10_000,
    fetchFn: async () => {
      exactCalls++;
      return atom("Bad Gateway", 502);
    },
  });
  const failed = await failing.search({ query: "ukpga/2018/12" });
  assert.equal(exactCalls, 2);
  assert.equal(failed.items.length, 0);
  assert.ok(
    failed.warnings.some((w) => /live Atom search failed: HTTP 502/.test(w)),
    failed.warnings.join(" | "),
  );

  // 3) Exact identifier hit is filtered to the cited instrument.
  const exactUk = new UkLegislationAdapter({ mode: "live", fetchFn: async () => atom(UK_DPA_ATOM_FEED) });
  const exactRes = await exactUk.search({ query: "ukpga/2018/12" });
  assert.equal(exactRes.items.length, 1);
  assert.ok(exactRes.filters_applied.includes("atom_scope=identifier"));

  // 4) Empty year-scoped feeds fall back to the broad feed only when needed.
  const fallbackUrls: string[] = [];
  const fallback = new UkLegislationAdapter({
    mode: "live",
    fetchFn: async (input) => {
      fallbackUrls.push(String(input));
      return String(input).includes("/all/data.feed") ? atom(UK_DPA_ATOM_FEED) : atom(UK_EMPTY_ATOM_FEED);
    },
  });
  const fbRes = await fallback.search({ query: "Data Protection Act 2018" });
  assert.equal(fallbackUrls.length, 3);
  assert.match(fallbackUrls[2]!, /\/all\/data\.feed\?title=Data%20Protection%20Act%202018$/);
  assert.equal(fbRes.items.length, 1);
  assert.ok(!fbRes.filters_applied.some((f) => f.startsWith("atom_scope=")));

  // 5) Caller abort during the 400 ms backoff: no second request, prompt honest failure.
  let abortCalls = 0;
  const abortable = new UkLegislationAdapter({
    mode: "live",
    fetchFn: async () => {
      abortCalls++;
      return atom("Service Unavailable", 503);
    },
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("caller cancelled")), 50);
  const abortStarted = Date.now();
  const abortedRes = await abortable.search({ query: "ukpga/2018/12" }, controller.signal);
  assert.ok(Date.now() - abortStarted < UK_TRANSIENT_RETRY_BACKOFF_MS);
  assert.equal(abortCalls, 1);
  assert.equal(abortedRes.items.length, 0);
  assert.ok(abortedRes.warnings.some((w) => /caller cancelled/.test(w)));

  // 6) Non-transient 4xx / access blocks are never retried.
  let blockedCalls = 0;
  const blocked = new UkLegislationAdapter({
    mode: "live",
    fetchFn: async () => {
      blockedCalls++;
      return atom("Forbidden", 403);
    },
  });
  const bl = await blocked.search({ query: "ukpga/2018/12" });
  assert.equal(blockedCalls, 1);
  assert.equal(bl.items.length, 0);
});

// ===========================================================================
// 3. EU_EURLEX_CELLAR
// ===========================================================================

test("EU_EURLEX_CELLAR resolves CELEX 32016R0679 multilingual en/fr/de renditions, dateDoc vs dateForce & consolidations", async () => {
  const eu = new EuEurlexCellarAdapter({ mode: "fixture" });
  assert.match(eu.complianceGate().reason, /never scraping AWS-WAF-protected eur-lex\.europa\.eu/i);

  const res = await eu.fetch({ publisher_identifier: "32016R0679" });
  assert.equal(res.found, true);
  assert.equal(res.work?.publisher_identifiers.celex, "32016R0679");
  assert.equal(res.work?.publisher_identifiers.date_doc, "2016-04-27");
  assert.equal(res.work?.publisher_identifiers.date_entry_into_force, "2016-05-24");
  assert.equal(res.work?.publisher_identifiers.date_application, "2018-05-25");
  assert.equal(Number(res.work?.publisher_identifiers.consolidations_count), 6);

  const langs = res.renditions.map((r) => r.language).sort();
  assert.deepEqual(langs, ["de", "en", "fr"]);
  assert.ok(res.renditions.every((r) => r.rendition_kind === "original_authoritative"));
  assert.ok(res.fragments.some((f) => f.original_text.includes("General Data Protection Regulation")));
  assert.ok(res.fragments.some((f) => f.original_text.includes("règlement général sur la protection des données")));
  assert.ok(res.fragments.some((f) => f.original_text.includes("Datenschutz-Grundverordnung")));

  const hist = await eu.history({ work_id: res.work!.work_id });
  assert.equal(hist.history_mode, "in_force_timeline");
  assert.equal(hist.versions.length, 7); // original OJ + 6 consolidations
});

// ===========================================================================
// 4. JP_EGOV
// ===========================================================================

test("JP_EGOV maps CurrentEnforced/PreviousEnforced/UnEnforced(2029), rejects pre-2016 historical dates & includes PDL 1.0 attribution", async () => {
  assert.equal(mapJpRevisionStatus("CurrentEnforced"), "in_force");
  assert.equal(mapJpRevisionStatus("PreviousEnforced"), "historical");
  assert.equal(mapJpRevisionStatus("UnEnforced"), "not_yet_in_force");

  const jp = new JpEgovAdapter({ mode: "fixture" });

  // Default Civil Code fetch MUST return CurrentEnforced (2026-06-24), NEVER UnEnforced (2029-06-23)!
  const civilCurrent = await jp.fetch({ publisher_identifier: "129AC0000000089" });
  assert.equal(civilCurrent.found, true);
  assert.equal(civilCurrent.version?.status, "in_force");
  assert.equal(civilCurrent.version?.effective_from, "2026-06-24");
  assert.match(civilCurrent.work?.authority_evidence ?? "", /PDL 1\.0/);

  // Explicit 2029 UnEnforced revision MUST be marked not_yet_in_force with warning
  const civil2029 = await jp.fetch({
    publisher_identifier: "129AC0000000089_20290623_508AC0000000045",
  });
  assert.equal(civil2029.found, true);
  assert.equal(civil2029.version?.status, "not_yet_in_force");
  assert.ok(civil2029.warnings.some((w) => /UnEnforced/i.test(w)));

  // History check: 37 revisions from 2016-10-13 to 2029-06-23, pre-2016 date MUST set unsupported_date_requested=true
  const histPre2016 = await jp.history({
    work_id: civilCurrent.work!.work_id,
    publisher_identifier: "129AC0000000089",
    requested_date: "1990-01-01",
  });
  assert.equal(histPre2016.history_mode, "partial_revisions");
  assert.equal(histPre2016.versions.length, 37);
  assert.equal(histPre2016.supported_range.from, "2016-10-13");
  assert.equal(histPre2016.supported_range.complete, false);
  assert.equal(histPre2016.unsupported_date_requested, true);
  assert.equal(histPre2016.versions.filter((v) => v.status === "not_yet_in_force").length, 5);
  assert.equal(histPre2016.versions.filter((v) => v.status === "in_force").length, 1);
  assert.equal(histPre2016.versions.filter((v) => v.status === "historical").length, 31);

  // Constitution of Japan full structured articles
  const constitution = await jp.fetch({ publisher_identifier: "321CONSTITUTION", anchor: "article-9" });
  assert.equal(constitution.found, true);
  assert.equal(constitution.work?.canonical_title, "日本国憲法");
  assert.ok(constitution.fragments.some((f) => f.anchor === "article-9" && f.original_text.includes("戦争")));
});

// ===========================================================================
// 5. DE_GII
// ===========================================================================

test("DE_GII parses Grundgesetz <norm> XML and strictly rejects historical as_of queries under current_only mode", async () => {
  const de = new DeGiiAdapter({ mode: "fixture" });

  const gg = await de.fetch({ publisher_identifier: "gg", anchor: "Art 1" });
  assert.equal(gg.found, true);
  assert.equal(gg.work?.canonical_title, "Grundgesetz für die Bundesrepublik Deutschland");
  assert.equal(gg.work?.publisher_identifiers.ausfertigung_datum, "1949-05-23");
  assert.match(gg.work?.publisher_identifiers.standangabe ?? "", /22\.3\.2025/);
  assert.equal(gg.version?.history_mode, "current_only");
  assert.ok(gg.fragments.some((f) => f.anchor === "Art 1" && f.original_text.includes("Würde des Menschen")));

  // Historical as_of in search MUST flag filters_unsupported + warning
  const histSearch = await de.search({ query: "Menschenwürde", as_of: "2000-01-01" });
  assert.ok(histSearch.filters_unsupported.some((f) => f.filter === "as_of"));
  assert.ok(histSearch.warnings.some((w) => /current_only/i.test(w)));

  // Historical requested_date in history() MUST set unsupported_date_requested: true
  const hist = await de.history({
    work_id: gg.work!.work_id,
    requested_date: "1995-01-01",
  });
  assert.equal(hist.history_mode, "current_only");
  assert.equal(hist.unsupported_date_requested, true);
  assert.ok(hist.caveats.some((c) => /historical/i.test(c)));
});

// ===========================================================================
// 6. CH_FEDLEX
// ===========================================================================

test("CH_FEDLEX parses multilingual SR 101 renditions, filestore Akoma Ntoso XML & distinguishes 2029-01-01 future consolidation", async () => {
  const ch = new ChFedlexAdapter({ mode: "fixture" });

  const res = await ch.fetch({ publisher_identifier: "SR 101" });
  assert.equal(res.found, true);
  assert.equal(res.version?.effective_from, "2026-03-08");
  assert.equal(res.version?.status, "in_force");
  const langs = res.renditions.map((r) => r.language);
  for (const expected of ["de", "fr", "it", "en"]) {
    assert.ok(langs.includes(expected), `Expected language ${expected}`);
  }
  assert.equal(res.renditions.find((r) => r.language === "de")?.rendition_kind, "original_authoritative");
  assert.equal(res.renditions.find((r) => r.language === "en")?.rendition_kind, "official_translation");
  assert.ok(res.fragments.some((f) => f.anchor === "art_7" && f.original_text.includes("Würde des Menschen")));
  assert.ok(
    res.renditions.some((r) => (r.official_url ?? "").includes("fedlex.data.admin.ch/filestore")),
  );

  // History MUST expose prospective 2029-01-01 consolidation as not_yet_in_force
  const hist = await ch.history({ work_id: res.work!.work_id });
  assert.equal(hist.history_mode, "in_force_timeline");
  const future2029 = hist.versions.find((v) => v.effective_from === "2029-01-01");
  const current2026 = hist.versions.find((v) => v.effective_from === "2026-03-08");
  assert.ok(future2029, "Expected 2029-01-01 prospective consolidation");
  assert.equal(future2029.status, "not_yet_in_force");
  assert.equal(current2026?.status, "in_force");
});

// ===========================================================================
// 7. INT_UNTC
// ===========================================================================

test("INT_UNTC returns structured VCLT 1969 TreatyRecord, distinguishes signature vs accession/ratification & honestly reports absent fixture participants", async () => {
  const untc = new IntUntcAdapter({ mode: "fixture" });

  // Participants present in 20-row fixture sample
  const resInFixture = await untc.treatyStatus({
    treaty_query_or_id: "XXIII-1",
    participants: ["Afghanistan", "Albania", "Algeria", "Argentina", "Bosnia and Herzegovina"],
  });
  assert.equal(resInFixture.found, true);
  assert.ok(resInFixture.treaty);
  assert.doesNotThrow(() => TreatyRecordSchema.parse(resInFixture.treaty));
  assert.equal(resInFixture.treaty.entry_into_force_date, "1980-01-27");
  assert.equal(resInFixture.treaty.signatories_count, 45);
  assert.equal(resInFixture.treaty.parties_count, 119);
  assert.ok(resInFixture.fields_retrieved.includes("participants"));

  const afg = resInFixture.treaty.participants.find((p) => p.participant_name === "Afghanistan");
  const alb = resInFixture.treaty.participants.find((p) => p.participant_name === "Albania");
  const alg = resInFixture.treaty.participants.find((p) => p.participant_name === "Algeria");
  const arg = resInFixture.treaty.participants.find((p) => p.participant_name === "Argentina");
  const bih = resInFixture.treaty.participants.find((p) => p.participant_name === "Bosnia and Herzegovina");

  assert.equal(afg?.signature_date, "1969-05-23");
  assert.equal(afg?.ratification_date, null);
  assert.equal(afg?.has_reservations_or_declarations, true);
  assert.equal(alb?.accession_date, "2001-06-27");
  assert.equal(alg?.accession_date, "1988-11-08");
  assert.equal(alg?.has_reservations_or_declarations, true);
  assert.equal(arg?.signature_date, "1969-05-23");
  assert.equal(arg?.ratification_date, "1972-12-05");
  assert.equal(bih?.succession_date, "1993-09-01");

  // Named query for China / United Kingdom / Germany in fixture mode MUST NOT fabricate dates!
  const resAbsent = await untc.treatyStatus({
    treaty_query_or_id: "Vienna Convention on the Law of Treaties",
    participants: ["China", "United Kingdom", "Germany"],
  });
  assert.equal(resAbsent.found, true);
  assert.equal(resAbsent.treaty?.participants.length, 0);
  assert.ok(resAbsent.missing_fields.includes("participant:China"));
  assert.ok(resAbsent.missing_fields.includes("participant:United Kingdom"));
  assert.ok(resAbsent.missing_fields.includes("participant:Germany"));
  assert.equal(resAbsent.warnings.length, 3);

  // Mocked live UNTC HTML parses full participant table including China / UK / Germany
  const mockLiveHtml = `<html><head><title>Vienna Convention on the Law of Treaties</title></head><body>
    <p>Vienna, 23 May 1969. Entry into force: 27 January 1980. Registration: 27 January 1980, No. 18232. Signatories: 45. Parties: 119.</p>
    <table>
      <tr><td>China</td><td></td><td>3 Sep 1997 a</td></tr>
      <tr><td>Germany</td><td>30 Apr 1970</td><td>21 Jul 1987</td></tr>
      <tr><td>United Kingdom of Great Britain and Northern Ireland</td><td>20 Apr 1970</td><td>25 Jun 1971</td></tr>
    </table>
    <div>Declarations and Reservations: China declares reservation to article 66.</div>
  </body></html>`;
  const untcLive = new IntUntcAdapter({
    mode: "live",
    fetchFn: async () => new Response(mockLiveHtml, { status: 200, headers: { "content-type": "text/html" } }),
  });
  const liveRes = await untcLive.treatyStatus({
    treaty_query_or_id: "XXIII-1",
    participants: ["China", "United Kingdom", "Germany"],
  });
  assert.equal(liveRes.found, true);
  assert.equal(liveRes.fixture_backed, false);
  assert.equal(liveRes.treaty?.participants.length, 3);
  const cn = liveRes.treaty?.participants.find((p) => p.participant_name === "China");
  assert.equal(cn?.accession_date, "1997-09-03");
  assert.equal(cn?.has_reservations_or_declarations, true);
});

// ===========================================================================
// 8. INT_ICJ
// ===========================================================================

test("INT_ICJ returns Case 1 Corfu Channel judgment dates separated from publication dates & official PDF links", async () => {
  const icj = new IntIcjAdapter({ mode: "fixture" });

  const searchRes = await icj.search({ query: "Corfu Channel" });
  assert.ok(searchRes.items.length >= 1);
  assert.equal(searchRes.items[0]?.work.publisher_identifiers.icj_case_id, "1");

  const case1 = await icj.fetch({ publisher_identifier: "case/1" });
  assert.equal(case1.found, true);
  assert.equal(case1.work?.issuing_body, "International Court of Justice (ICJ)");
  assert.equal(case1.work?.document_kind, "case");
  assert.equal(case1.version?.decision_date, "1949-12-15");
  assert.equal(case1.version?.published_date, null); // judgment date kept strictly distinct from publication date
  assert.equal(
    case1.work?.publisher_identifiers.judgment_dates,
    "1948-03-25,1949-04-09,1949-12-15",
  );
  assert.match(
    case1.work?.publisher_identifiers.official_pdf_urls ?? "",
    /https:\/\/www\.icj-cij\.org\/sites\/default\/files\/case-related\/1\/1499\.pdf/,
  );
  assert.ok(case1.fragments.some((f) => f.anchor === "judgment-1949-04-09"));
});

// Sanitized excerpt of the live ICJ Drupal "list of all cases" views table (observed 2026-12-20:
// HTTP 200, 316,391 bytes). Live links are RELATIVE (`href="case/1"`) and wrap a `<p>` title.
const ICJ_LIVE_DRUPAL_SNIPPET = `
<div class="table-responsive col">
<table class="table table-hover table-striped views-table views-view-table cols-4">
  <caption>1947</caption>
  <thead class=''><tr>
    <th id="view-nothing-table-column--67" class="views-field views-field-nothing" scope="col">Title</th>
  </tr></thead>
  <tbody>
    <tr>
      <td headers="view-nothing-table-column--67" class="views-field views-field-nothing"><a href="case/4"><p>Reparation for Injuries Suffered in the Service of the United Nations</p>
</a>          </td>
      <td headers="view-field-introduction-date-table-column--67" class="views-field views-field-field-introduction-date"><time datetime="1948-12-07T00:00:00Z" class="datetime">1948</time></td>
      <td headers="view-field-case-table-column--67" class="views-field views-field-field-case-">Advisory          </td>
    </tr>
    <tr>
      <td headers="view-nothing-table-column--67" class="views-field views-field-nothing"><a href="case/1"><p>Corfu Channel (United Kingdom of Great Britain and Northern Ireland v. Albania)</p>
</a>          </td>
      <td headers="view-field-introduction-date-table-column--67" class="views-field views-field-field-introduction-date"><time datetime="1947-05-22T00:00:00Z" class="datetime">1947</time></td>
      <td headers="view-field-case-table-column--67" class="views-field views-field-field-case-">﻿Contentious          </td>
    </tr>
    <tr>
      <td class="views-field views-field-nothing"><a href="case/199"><p>Kohler and Paris (France v. Islamic Republic of Iran)</p>
</a></td>
    </tr>
    <tr>
      <td class="views-field views-field-nothing"><a href="https://www.icj-cij.org/en/case/143/"><span class="title">Jurisdictional Immunities of the State (Germany v. Italy: Greece intervening)</span></a></td>
    </tr>
    <tr>
      <td class="views-field views-field-nothing"><a class="case-link" href='/case/70?lang=en'><h3>Military and Paramilitary Activities in and against Nicaragua (Nicaragua v. United States of America)</h3></a></td>
    </tr>
    <tr>
      <td class="views-field views-field-nothing"><a href="case/1"><p>Corfu Channel (duplicate row)</p></a></td>
    </tr>
    <tr>
      <td class="views-field views-field-nothing"><a href="case/95"><p>Gabčíkovo-Nagymaros Project (Hungary/Slovakia) &amp; State&#039;s &quot;Obligations&quot;</p></a></td>
    </tr>
  </tbody>
</table>
<a href="/showcase/12">Not a case</a>
<a href="/en/list-of-all-cases">All cases</a>
</div>`;

test("INT_ICJ parseIcjCaseListHtml parses live Drupal relative case links AND legacy fixture markup, decodes entities, dedupes by caseId", async () => {
  const rows = parseIcjCaseListHtml(ICJ_LIVE_DRUPAL_SNIPPET);
  assert.deepEqual(
    rows.map((r) => r.case_id),
    [4, 1, 199, 143, 70, 95],
  );
  assert.deepEqual(rows.find((r) => r.case_id === 1), {
    case_id: 1,
    case_url: "https://www.icj-cij.org/case/1",
    title: "Corfu Channel (United Kingdom of Great Britain and Northern Ireland v. Albania)",
  });
  assert.equal(
    rows.find((r) => r.case_id === 143)?.title,
    "Jurisdictional Immunities of the State (Germany v. Italy: Greece intervening)",
  );
  assert.equal(rows.find((r) => r.case_id === 143)?.case_url, "https://www.icj-cij.org/case/143");
  assert.equal(
    rows.find((r) => r.case_id === 95)?.title,
    `Gabčíkovo-Nagymaros Project (Hungary/Slovakia) & State's "Obligations"`,
  );
  for (const r of rows) assert.ok(!/[<>]|﻿/.test(r.title));

  // Legacy / fixture-style absolute-path markup stays supported, and the old export is an alias.
  const legacy =
    '<ul><li><a href="/case/1">Corfu Channel (United Kingdom v. Albania)</a></li><li><a href="/case/2">Protection of French Nationals and Protected Persons in Egypt (France v. Egypt)</a></li></ul>';
  assert.deepEqual(
    parseIcjCaseIndexHtml(legacy).map((r) => [r.case_id, r.title]),
    [
      [1, "Corfu Channel (United Kingdom v. Albania)"],
      [2, "Protection of French Nationals and Protected Persons in Egypt (France v. Egypt)"],
    ],
  );
  assert.equal(parseIcjCaseIndexHtml, parseIcjCaseListHtml);

  // Live-mode search over the realistic snippet finds Case 1 (previously returned 0 items live).
  let seenUrl = "";
  const icj = new IntIcjAdapter({
    mode: "live",
    fetchFn: async (input) => {
      seenUrl = String(input);
      return new Response(ICJ_LIVE_DRUPAL_SNIPPET, {
        status: 200,
        headers: { "content-type": "text/html; charset=UTF-8" },
      });
    },
  });
  const res = await icj.search({ query: "Corfu Channel" });
  assert.equal(seenUrl, "https://www.icj-cij.org/list-of-all-cases");
  assert.equal(res.fixture_backed, false);
  assert.deepEqual(res.warnings, []);
  assert.ok(res.items.length >= 1);
  assert.equal(res.items[0]?.work.publisher_identifiers.icj_case_id, "1");
  assert.equal(res.items[0]?.work.official_url, "https://www.icj-cij.org/case/1");
});

// ===========================================================================
// 9. GLOBAL_CROSSREF & GLOBAL_OPENALEX
// ===========================================================================

test("GLOBAL_CROSSREF strictly separates metadata from full-text rights (Cambridge similarity-checking is NEVER open_full_text)", async () => {
  const cr = new CrossrefScholarshipAdapter({ mode: "fixture" });
  const res = await cr.search({ query: "constitutional", limit: 10 });
  assert.equal(res.items.length, 6);

  for (const item of res.items) {
    assert.equal(item.work.document_kind, "scholarship");
    assert.doesNotThrow(() => ScholarshipAccessInfoSchema.parse(item.scholarship_access));
    assert.equal(item.scholarship_access.metadata_available, true);
  }

  // Cambridge chapters with cambridge.org/core/terms + similarity-checking link MUST NOT be open_full_text!
  const cambridgeItems = res.items.filter((i) =>
    i.scholarship_access.publisher?.includes("Cambridge University Press"),
  );
  assert.equal(cambridgeItems.length, 2);
  for (const item of cambridgeItems) {
    assert.notEqual(item.scholarship_access.full_text_access_status, "open_full_text");
    assert.equal(
      item.scholarship_access.full_text_access_status,
      "publisher_paywalled_or_restricted",
    );
    assert.equal(item.scholarship_access.full_text_url, null);
    assert.match(item.scholarship_access.access_notes, /similarity-checking/i);
  }

  // PENA LAW CC BY-NC 4.0 + application/pdf text-mining link -> open_full_text
  const pena = res.items.find((i) => i.scholarship_access.doi === "10.56107/penalaw.v4i1.294");
  assert.ok(pena);
  assert.equal(pena.scholarship_access.full_text_access_status, "open_full_text");
  assert.match(pena.scholarship_access.full_text_license_url ?? "", /creativecommons\.org\/licenses\/by-nc\/4\.0/);

  // Oxford works without license/link -> metadata_only
  const oxford = res.items.filter((i) =>
    i.scholarship_access.publisher?.includes("Oxford University Press"),
  );
  assert.equal(oxford.length, 3);
  for (const item of oxford) {
    assert.equal(item.scholarship_access.full_text_access_status, "metadata_only");
  }
});

// ---------------------------------------------------------------------------
// GLOBAL_CROSSREF Polite Pool, pacing & bounded 429/503 retry (all mocked, deterministic)
// ---------------------------------------------------------------------------

const CROSSREF_MOCK_ITEM = {
  DOI: "10.1234/mock.const.2026",
  title: ["Comparative Constitutional Law: A Mock Record"],
  publisher: "Mock University Press",
  type: "journal-article",
};
const CROSSREF_MOCK_BODY = JSON.stringify({ status: "ok", message: { items: [CROSSREF_MOCK_ITEM] } });

function crossrefOk(): Response {
  return new Response(CROSSREF_MOCK_BODY, {
    status: 200,
    headers: { "content-type": "application/json", "x-rate-limit-limit": "1", "x-rate-limit-interval": "1s" },
  });
}

function fakeClock() {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    nowFn: () => now,
    sleepFn: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error("aborted");
      sleeps.push(ms);
      now += ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function uaOf(init?: RequestInit): string {
  return ((init?.headers ?? {}) as Record<string, string>)["User-Agent"] ?? "";
}

test("GLOBAL_CROSSREF enforces per-instance polite pacing between sequential live calls (1150 ms anonymous / 350 ms polite / 0 fixture)", async () => {
  assert.equal(new CrossrefScholarshipAdapter({ mode: "fixture", env: {} }).minRequestIntervalMs, 0);
  assert.equal(CROSSREF_PUBLIC_MIN_INTERVAL_MS, 1150);
  assert.equal(CROSSREF_POLITE_MIN_INTERVAL_MS, 350);
  assert.equal(
    new CrossrefScholarshipAdapter({ mode: "live", env: {} }).minRequestIntervalMs,
    CROSSREF_PUBLIC_MIN_INTERVAL_MS,
  );
  assert.equal(
    new CrossrefScholarshipAdapter({ mode: "hybrid", env: { CROSSREF_MAILTO: "ops@example.org" } })
      .minRequestIntervalMs,
    CROSSREF_POLITE_MIN_INTERVAL_MS,
  );
  assert.equal(
    new CrossrefScholarshipAdapter({ mode: "live", env: {}, minRequestIntervalMs: 0 }).minRequestIntervalMs,
    0,
  );

  // Deterministic fake clock: healthCheck() immediately followed by search() must be spaced by 1150 ms
  // (the exact sequence that hit HTTP 429 live on the anonymous 1 req/s pool).
  const clock = fakeClock();
  const callTimes: number[] = [];
  const cr = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    nowFn: clock.nowFn,
    sleepFn: clock.sleepFn,
    fetchFn: async () => {
      callTimes.push(clock.nowFn());
      return crossrefOk();
    },
  });
  const health = await cr.healthCheck();
  assert.equal(health.status, "healthy");
  const first = await cr.search({ query: "comparative constitutional law", limit: 2 });
  clock.advance(400);
  const second = await cr.search({ query: "comparative constitutional law", limit: 2 });
  assert.equal(first.items.length, 1);
  assert.equal(second.items.length, 1);
  assert.deepEqual(clock.sleeps, [1150, 750]);
  assert.deepEqual(
    callTimes.slice(1).map((t, i) => t - callTimes[i]!),
    [1150, 1150],
  );

  // Spacing is measured from the previous request's COMPLETION (live: a request started 1,194 ms after
  // a 1,194 ms healthCheck began, i.e. right as it finished, still got HTTP 429).
  const slowClock = fakeClock();
  const slowStarts: number[] = [];
  const slow = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    nowFn: slowClock.nowFn,
    sleepFn: slowClock.sleepFn,
    fetchFn: async () => {
      slowStarts.push(slowClock.nowFn());
      slowClock.advance(1194);
      return crossrefOk();
    },
  });
  await slow.healthCheck();
  await slow.search({ query: "comparative constitutional law", limit: 1 });
  assert.deepEqual(slowClock.sleeps, [1150]);
  assert.equal(slowStarts[1]! - slowStarts[0]!, 1194 + 1150);

  // Real timers with a small injected interval: concurrent calls are serialized and spaced too.
  const realTimes: number[] = [];
  const fast = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    minRequestIntervalMs: 80,
    fetchFn: async () => {
      realTimes.push(Date.now());
      return crossrefOk();
    },
  });
  await Promise.all([
    fast.search({ query: "a", limit: 1 }),
    fast.search({ query: "b", limit: 1 }),
    fast.search({ query: "c", limit: 1 }),
  ]);
  assert.equal(realTimes.length, 3);
  for (let i = 1; i < realTimes.length; i++) {
    assert.ok(realTimes[i]! - realTimes[i - 1]! >= 70, `gap ${realTimes[i]! - realTimes[i - 1]!} ms`);
  }
});

test("GLOBAL_CROSSREF reflects CROSSREF_MAILTO in polite User-Agent and mailto query param without recording the address", async () => {
  const seen: Array<{ url: string; ua: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    seen.push({ url: String(input), ua: uaOf(init) });
    return crossrefOk();
  };

  const polite = new CrossrefScholarshipAdapter({
    mode: "live",
    env: { CROSSREF_MAILTO: "legal-ops@example.org" },
    minRequestIntervalMs: 0,
    fetchFn: mockFetch,
  });
  assert.equal(polite.politePoolEnabled, true);
  const res = await polite.search({ query: "treaty interpretation", limit: 1 });
  assert.equal(res.items.length, 1);
  assert.equal(seen[0]?.ua, `${POLITE_USER_AGENT} (mailto:legal-ops@example.org)`);
  const url = new URL(seen[0]!.url);
  assert.equal(url.searchParams.get("mailto"), "legal-ops@example.org");
  assert.equal(url.searchParams.get("query"), "treaty interpretation");
  // The contact is used on the wire but never persisted into snapshot provenance.
  assert.ok(!res.items[0]!.snapshot.source_url.includes("legal-ops"));
  assert.ok(!res.items[0]!.snapshot.final_url.includes("legal-ops"));
  assert.match(res.items[0]!.snapshot.source_url, /mailto=REDACTED/);

  // Explicit constructor option wins over env; DOI fetch also uses the polite pool.
  const explicit = new CrossrefScholarshipAdapter({
    mode: "live",
    mailto: "explicit@example.net",
    env: { CROSSREF_MAILTO: "env@example.org" },
    minRequestIntervalMs: 0,
    fetchFn: async (input, init) => {
      seen.push({ url: String(input), ua: uaOf(init) });
      return new Response(JSON.stringify({ message: CROSSREF_MOCK_ITEM }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const doiRes = await explicit.fetch({ publisher_identifier: "10.1234/mock.const.2026" });
  assert.equal(doiRes.found, true);
  assert.match(seen[1]!.ua, /\(mailto:explicit@example\.net\)$/);
  assert.equal(
    seen[1]!.url,
    "https://api.crossref.org/works/10.1234%2Fmock.const.2026?mailto=explicit%40example.net",
  );

  // Without a contact the UA is the plain polite UA and no mailto param is sent.
  const anon = new CrossrefScholarshipAdapter({ mode: "live", env: {}, minRequestIntervalMs: 0, fetchFn: mockFetch });
  assert.equal(anon.politePoolEnabled, false);
  await anon.search({ query: "x", limit: 1 });
  assert.equal(seen[2]?.ua, POLITE_USER_AGENT);
  assert.equal(new URL(seen[2]!.url).searchParams.has("mailto"), false);

  // Malformed contact values are ignored rather than injected into headers.
  assert.equal(
    new CrossrefScholarshipAdapter({ mode: "live", mailto: "not an email)\r\nX-Evil: 1" }).politePoolEnabled,
    false,
  );
});

test("GLOBAL_CROSSREF recovers from a single 429 honoring Retry-After, and surfaces persistent 429/503 honestly after exactly 1 retry", async () => {
  assert.equal(parseRetryAfterMs("1"), 1000);
  assert.equal(parseRetryAfterMs("30"), CROSSREF_MAX_RETRY_AFTER_MS);
  assert.equal(parseRetryAfterMs("0.5"), 500);
  assert.equal(parseRetryAfterMs(new Date(5_000).toUTCString(), 4_000), 1000);
  assert.equal(parseRetryAfterMs("garbage"), null);
  assert.equal(parseRetryAfterMs(undefined), null);

  // 429 (Retry-After: 1) -> 200 recovers cleanly.
  const clock = fakeClock();
  let calls = 0;
  const recovering = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    minRequestIntervalMs: 0,
    nowFn: clock.nowFn,
    sleepFn: clock.sleepFn,
    fetchFn: async () => {
      calls++;
      if (calls === 1) {
        return new Response('{"status":"error"}', {
          status: 429,
          headers: { "retry-after": "1", "content-type": "application/json" },
        });
      }
      return crossrefOk();
    },
  });
  const ok = await recovering.search({ query: "constitutional law", limit: 1 });
  assert.equal(calls, 2);
  assert.equal(ok.fixture_backed, false);
  assert.equal(ok.items.length, 1);
  assert.deepEqual(clock.sleeps, [1000]);
  assert.ok(ok.warnings.some((w) => /recovered after 1 retry/.test(w)));

  // Persistent 429 with a huge Retry-After: clamped to 2500 ms, exactly 2 requests, honest warning.
  const clock2 = fakeClock();
  let persistentCalls = 0;
  const persistent = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    minRequestIntervalMs: 0,
    nowFn: clock2.nowFn,
    sleepFn: clock2.sleepFn,
    fetchFn: async () => {
      persistentCalls++;
      return new Response("Too Many Requests", { status: 429, headers: { "retry-after": "60" } });
    },
  });
  const failed = await persistent.search({ query: "constitutional law", limit: 1 });
  assert.equal(persistentCalls, 2);
  assert.equal(failed.items.length, 0);
  assert.equal(failed.fixture_backed, false);
  assert.deepEqual(clock2.sleeps, [2500]);
  assert.ok(
    failed.warnings.some((w) => /HTTP 429 .*after 1 retry.*no further retries/.test(w)),
    failed.warnings.join(" | "),
  );

  const health = await persistent.healthCheck();
  assert.equal(persistentCalls, 4);
  assert.equal(health.status, "blocked");
  assert.match(health.detail, /HTTP 429 after 1 retry/);

  // 503 is retried once too; hybrid mode then falls back to verified fixtures honestly.
  let hybridCalls = 0;
  const hybrid = new CrossrefScholarshipAdapter({
    mode: "hybrid",
    env: {},
    minRequestIntervalMs: 0,
    sleepFn: async () => {},
    fetchFn: async () => {
      hybridCalls++;
      return new Response("Service Unavailable", { status: 503 });
    },
  });
  const hy = await hybrid.search({ query: "constitutional", limit: 10 });
  assert.equal(hybridCalls, 2);
  assert.equal(hy.fixture_backed, true);
  assert.ok(hy.warnings.some((w) => /HTTP 503 after 1 retry/.test(w)));

  // The Retry-After wait respects the caller AbortSignal (real timers, aborted after 30 ms).
  let abortCalls = 0;
  const abortable = new CrossrefScholarshipAdapter({
    mode: "live",
    env: {},
    minRequestIntervalMs: 0,
    fetchFn: async () => {
      abortCalls++;
      return new Response("Too Many Requests", { status: 429, headers: { "retry-after": "2" } });
    },
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("caller cancelled")), 30);
  const started = Date.now();
  const aborted = await abortable.search({ query: "x", limit: 1 }, controller.signal);
  assert.ok(Date.now() - started < 1000);
  assert.equal(abortCalls, 1);
  assert.equal(aborted.items.length, 0);
  assert.ok(aborted.warnings.some((w) => /caller cancelled/.test(w)));
});

test("GLOBAL_OPENALEX accurately distinguishes diamond/green/closed OA states and tracks x-ratelimit-remaining headers", async () => {
  const oa = new OpenAlexScholarshipAdapter({ mode: "fixture" });
  const res = await oa.search({ query: "treaty law", limit: 10 });
  assert.equal(res.items.length, 3);

  const green = res.items.find((i) => i.scholarship_access.oa_status_raw === "green");
  const diamond = res.items.find((i) => i.scholarship_access.oa_status_raw === "diamond");
  const closed = res.items.find((i) => i.scholarship_access.oa_status_raw === "closed");

  assert.equal(green?.scholarship_access.full_text_access_status, "repository_green_oa");
  assert.match(green?.scholarship_access.full_text_url ?? "", /ssrn/i);
  assert.equal(diamond?.scholarship_access.full_text_access_status, "open_full_text");
  assert.equal(diamond?.scholarship_access.full_text_license_url, "cc-by");
  assert.equal(closed?.scholarship_access.full_text_access_status, "publisher_paywalled_or_restricted");
  assert.equal(closed?.scholarship_access.full_text_url, null);

  // Mocked live OpenAlex tracks credit/USD rate-limit headers
  const oaLive = new OpenAlexScholarshipAdapter({
    mode: "live",
    fetchFn: async () =>
      new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-limit": "1000",
          "x-ratelimit-remaining": "850",
          "x-ratelimit-remaining-usd": "0.085",
        },
      }),
  });
  await oaLive.search({ query: "treaty" });
  assert.equal(oaLive.lastRateLimit?.limit, "1000");
  assert.equal(oaLive.lastRateLimit?.remaining, "850");
  assert.equal(oaLive.lastRateLimit?.remainingUsd, "0.085");
});

// ===========================================================================
// 10. US_GOVINFO
// ===========================================================================

test("US_GOVINFO supports zero-key bulkdata discovery, reports bulkdata_only_without_api_key when unset, and unlocks api.govinfo.gov when keyed", async () => {
  const noKey = new UsGovinfoAdapter({ mode: "fixture", env: {} });
  assert.equal(noKey.complianceGate().auth_configured, false);
  assert.equal(noKey.complianceGate().live_requests_allowed, true);

  const searchNoKey = await noKey.search({ query: "CFR", limit: 10 });
  assert.ok(searchNoKey.items.length >= 2);
  assert.ok(searchNoKey.warnings.some((w) => w.includes("bulkdata_only_without_api_key")));

  // Mocked live path with user-provided GOVINFO_API_KEY
  let seenApiKeyHeader = "";
  const withKey = new UsGovinfoAdapter({
    mode: "live",
    env: { GOVINFO_API_KEY: "test-govinfo-key" },
    fetchFn: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenApiKeyHeader = hdrs["X-Api-Key"] ?? "";
      assert.match(url, /^https:\/\/api\.govinfo\.gov\/collections/);
      return new Response(
        JSON.stringify({
          collections: [
            { collectionCode: "CFR", collectionName: "Code of Federal Regulations", packageCount: 1500 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(withKey.complianceGate().auth_configured, true);
  const apiRes = await withKey.search({ query: "CFR" });
  assert.equal(seenApiKeyHeader, "test-govinfo-key");
  assert.equal(apiRes.fixture_backed, false);
  assert.equal(apiRes.items.length, 1);
  assert.ok(!apiRes.warnings.some((w) => w.includes("bulkdata_only_without_api_key")));
});

// ===========================================================================
// 11. Credential-Gated Adapters: US_COURTLISTENER & FR_LEGIFRANCE
// ===========================================================================

test("US_COURTLISTENER reports blocked search when COURTLISTENER_API_TOKEN is unset, allows public /courts/, and succeeds with injected token", async () => {
  const unconfigured = new CourtListenerAdapter({ mode: "fixture", env: {} });
  assert.equal(unconfigured.complianceGate().live_requests_allowed, false);
  assert.equal(unconfigured.complianceGate().auth_configured, false);

  const health = await unconfigured.healthCheck();
  assert.equal(health.status, "blocked");

  const blockedSearch = await unconfigured.search({ query: "copyright" });
  assert.equal(blockedSearch.items.length, 0);
  assert.ok(blockedSearch.warnings.includes(COURTLISTENER_MISSING_TOKEN_WARNING));

  // Public /courts/ metadata works anonymously
  const courts = await unconfigured.listCourts("scotus");
  assert.equal(courts.totalCount, 3365);
  assert.ok(courts.courts.some((c) => c.id === "scotus"));

  // Mocked-fetch success path when test token is injected
  let seenAuth = "";
  const configured = new CourtListenerAdapter({
    mode: "live",
    env: { COURTLISTENER_API_TOKEN: "test-cl-token-123" },
    fetchFn: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenAuth = hdrs.Authorization ?? "";
      assert.match(url, /courtlistener\.com\/api\/rest\/v4\/search\//);
      return new Response(
        JSON.stringify({
          count: 1,
          results: [
            {
              cluster_id: 108713,
              caseName: "Feist Publications, Inc. v. Rural Telephone Service Co.",
              court: "Supreme Court of the United States",
              court_id: "scotus",
              citation: ["499 U.S. 340"],
              dateFiled: "1991-03-27",
              absolute_url: "/opinion/108713/feist-publications-inc-v-rural-telephone-service-co/",
              snippet: "Originality is a constitutional requirement under copyright law.",
              status: "Published",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(configured.complianceGate().live_requests_allowed, true);
  const okSearch = await configured.search({ query: "Feist copyright" });
  assert.equal(seenAuth, "Token test-cl-token-123");
  assert.equal(okSearch.fixture_backed, false);
  assert.equal(okSearch.items.length, 1);
  assert.equal(okSearch.items[0]?.version.decision_date, "1991-03-27");
});

test("FR_LEGIFRANCE honestly reports access_blocked when PISTE creds unset, never scrapes Cloudflare site, and succeeds with mocked PISTE OAuth2", async () => {
  const unconfigured = new LegifranceAdapter({ mode: "fixture", env: {} });
  assert.equal(unconfigured.complianceGate().live_requests_allowed, false);
  assert.equal(unconfigured.complianceGate().auth_configured, false);

  const health = await unconfigured.healthCheck();
  assert.equal(health.status, "blocked");
  assert.equal(health.lifecycle_status, "access_blocked");

  const blockedSearch = await unconfigured.search({ query: "Code civil" });
  assert.equal(blockedSearch.items.length, 0);
  assert.ok(blockedSearch.warnings.includes(LEGIFRANCE_BLOCKED_WARNING));

  // Mocked PISTE OAuth2 + API search success path
  const seenUrls: string[] = [];
  const configured = new LegifranceAdapter({
    mode: "live",
    env: { PISTE_CLIENT_ID: "test-client-id", PISTE_CLIENT_SECRET: "test-client-secret" },
    fetchFn: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      assert.ok(!url.includes("www.legifrance.gouv.fr"), "Must never scrape Cloudflare legifrance HTML");
      if (url.includes("oauth.piste.gouv.fr")) {
        return new Response(
          JSON.stringify({ access_token: "mock-piste-jwt", token_type: "Bearer", expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      assert.equal(hdrs.Authorization, "Bearer mock-piste-jwt");
      return new Response(
        JSON.stringify({
          results: [
            {
              titles: [{ id: "LEGITEXT000006070721", cid: "LEGITEXT000006070721", title: "Code civil" }],
              text: "Article 1240 : Tout fait quelconque de l'homme, qui cause à autrui un dommage...",
              nature: "CODE",
              etat: "VIGUEUR",
              datePublication: "1804-03-21",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(configured.complianceGate().live_requests_allowed, true);
  const okSearch = await configured.search({ query: "Code civil 1240" });
  assert.equal(okSearch.fixture_backed, false);
  assert.equal(okSearch.items.length, 1);
  assert.equal(okSearch.items[0]?.work.canonical_title, "Code civil");
  assert.equal(seenUrls.length, 2);
});

// ===========================================================================
// 12. Optional Bounded Live Smoke Tests (RUN_LIVE_GLOBAL_PROBES=1 ONLY)
// ===========================================================================

const RUN_LIVE = process.env.RUN_LIVE_GLOBAL_PROBES === "1";

test(
  "Optional live smoke probes (UK_LEGISLATION, JP_EGOV, GLOBAL_CROSSREF, INT_ICJ) when RUN_LIVE_GLOBAL_PROBES=1",
  { skip: !RUN_LIVE },
  async () => {
    const uk = new UkLegislationAdapter({ mode: "live", timeoutMs: 12_000 });
    const ukRes = await uk.search({ query: "Data Protection Act 2018", limit: 3 });
    assert.equal(ukRes.fixture_backed, false);
    assert.ok(ukRes.items.length >= 1);

    const jp = new JpEgovAdapter({ mode: "live", timeoutMs: 12_000 });
    const jpRes = await jp.search({ query: "民法", limit: 3 });
    assert.equal(jpRes.fixture_backed, false);
    assert.ok(jpRes.items.length >= 1);

    // healthCheck() immediately followed by search() previously hit HTTP 429 on the anonymous pool.
    const cr = new CrossrefScholarshipAdapter({ mode: "live", timeoutMs: 12_000 });
    const crHealth = await cr.healthCheck();
    assert.equal(crHealth.status, "healthy", crHealth.detail);
    const crRes = await cr.search({ query: "comparative constitutional law", limit: 2 });
    assert.equal(crRes.fixture_backed, false);
    assert.ok(crRes.items.length >= 1, crRes.warnings.join(" | "));

    const icj = new IntIcjAdapter({ mode: "live", timeoutMs: 15_000 });
    const icjRes = await icj.search({ query: "Corfu Channel", limit: 3 });
    assert.equal(icjRes.fixture_backed, false);
    assert.equal(icjRes.items[0]?.work.publisher_identifiers.icj_case_id, "1", icjRes.warnings.join(" | "));
  },
);
