import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AcquisitionSnapshotSchema,
  FragmentSchema,
  LanguageRenditionSchema,
  LegalVersionSchema,
  LegalWorkSchema,
  SourceRecordSchema,
} from "../src/contracts/index.js";
import {
  AU_FRL_CC_BY_LICENSE_URL,
  AU_FRL_TERMS_URL,
  AU_FRL_WWW_CRAWL_DELAY_MS,
  ArInfolegAdapter,
  AuFrlAdapter,
  BR_LEXML_CRAWL_DELAY_MS,
  BrLexmlAdapter,
  ClLeyChileAdapter,
  IN_INDIACODE_CENTRAL_COMMUNITY_UUID,
  IlKnessetAdapter,
  InIndiaCodeAdapter,
  KR_DRF_API_KEY_MISSING_WARNING,
  KrMolegAdapter,
  MxDiputadosAdapter,
  NgPlacAdapter,
  POLITE_USER_AGENT,
  REGIONAL_SOURCE_IDS,
  assertKrNotKlriCopyrighted,
  assertLexmlRobotsAllowed,
  createRegionalAdapters,
  loadRegionalFixture,
  parseAuFrlVersionsOData,
  parseLeyChileNormaXml,
  verifyAllRegionalFixtures,
  verifyAllRegionalWave2Fixtures,
} from "../src/adapters/regional/index.js";

// ===========================================================================
// 1. Factory, Capability Matrix Registration & 8/8 SHA-256 Fixture Provenance
// ===========================================================================

test("createRegionalAdapters registers all 9 regional sources with schema-valid SourceRecords and verifies 8+8 SHA-256 fixtures", async () => {
  const suite = createRegionalAdapters({ mode: "fixture", env: {} });
  assert.equal(suite.all.length, 9);
  assert.deepEqual(
    suite.all.map((a) => a.sourceId),
    [...REGIONAL_SOURCE_IDS],
  );
  assert.ok(suite.MX_DIPUTADOS_DOF instanceof MxDiputadosAdapter);
  assert.ok(suite.AR_INFOLEG instanceof ArInfolegAdapter);
  assert.ok(suite.IL_KNESSET_NLD instanceof IlKnessetAdapter);
  assert.ok(suite.NG_PLAC_GAZETTES instanceof NgPlacAdapter);

  for (const id of REGIONAL_SOURCE_IDS) {
    assert.equal(suite.bySourceId[id].sourceId, id);
    assert.equal(suite[id].sourceId, id);
    const cap = suite[id].capabilities();
    assert.doesNotThrow(() => SourceRecordSchema.parse(cap));
    assert.equal(cap.source_id, id);
    assert.ok(
      cap.lifecycle_status === "live_probe_passed" ||
        cap.lifecycle_status === "fixture_verified",
      `Unexpected lifecycle_status for ${id}: ${cap.lifecycle_status}`,
    );

    const gate = suite[id].complianceGate();
    assert.equal(gate.source_id, id);
    assert.equal(gate.fixture_fallback_allowed, true);

    const health = await suite[id].healthCheck();
    assert.equal(health.source_id, id);
    assert.equal(health.status, "fixture_only");
  }

  // Verify 8/8 Wave 1 regional fixtures + 8/8 Wave 2 regional fixtures match exact byte_size + SHA-256
  const results = verifyAllRegionalFixtures();
  assert.equal(results.length, 8);
  for (const r of results) {
    assert.equal(r.verified, true, `Fixture ${r.fixture_file} failed: ${r.error}`);
    assert.equal(r.error, null);
    assert.match(r.sha256, /^[a-f0-9]{64}$/);
    assert.ok(r.byte_size > 0);
  }

  const wave2Results = verifyAllRegionalWave2Fixtures();
  assert.equal(wave2Results.length, 8);
  for (const r of wave2Results) {
    assert.equal(r.verified, true, `Wave 2 fixture ${r.fixture_file} failed: ${r.error}`);
    assert.equal(r.error, null);
    assert.match(r.sha256, /^[a-f0-9]{64}$/);
    assert.ok(r.byte_size > 0);
  }

  // Unlisted fixture must be rejected
  assert.throws(
    () => loadRegionalFixture("nonexistent_fixture.json"),
    /not listed in PROVENANCE\.json/,
  );

  // Tampered fixture byte_size / SHA-256 must be rejected
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regional-fix-tamper-"));
  try {
    const provSrc = path.resolve("data/fixtures/regional/PROVENANCE.json");
    fs.copyFileSync(provSrc, path.join(tmpDir, "PROVENANCE.json"));
    fs.writeFileSync(
      path.join(tmpDir, "kr_law_go_kr_pipa_art1_excerpt.json"),
      '{"tampered":true}',
      "utf8",
    );
    assert.throws(
      () => loadRegionalFixture("kr_law_go_kr_pipa_art1_excerpt.json", undefined, tmpDir),
      /byte_size mismatch|SHA-256 mismatch/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// 2. AU_FRL — Australia Federal Register of Legislation
// ===========================================================================

test("AU_FRL serves Privacy Act 1988 ss. 1-2, 3 compilation versions (in_force + 2 not_yet_in_force), history() PIT + pre-coverage rejection, CC BY 4.0, and mocked OData live queries", async () => {
  const au = new AuFrlAdapter({ mode: "fixture" });
  const gate = au.complianceGate();
  assert.equal(gate.live_requests_allowed, true);
  assert.ok(gate.reason.includes(AU_FRL_CC_BY_LICENSE_URL));

  // Fixture search & fetch
  const searchRes = await au.search({ query: "Privacy Act 1988 Short title" });
  assert.equal(searchRes.fixture_backed, true);
  assert.ok(searchRes.items.length >= 2);
  assert.ok(searchRes.warnings.some((w) => w.includes(AU_FRL_CC_BY_LICENSE_URL)));
  assert.ok(searchRes.warnings.some((w) => w.includes(AU_FRL_TERMS_URL)));

  const fetchRes = await au.fetch({ publisher_identifier: "C2004A03712" });
  assert.equal(fetchRes.found, true);
  assert.equal(fetchRes.fixture_backed, true);
  assert.doesNotThrow(() => LegalWorkSchema.parse(fetchRes.work));
  assert.doesNotThrow(() => LegalVersionSchema.parse(fetchRes.version));
  assert.equal(fetchRes.work?.jurisdiction_id, "au-commonwealth");
  assert.equal(fetchRes.work?.publisher_identifiers.frl_title_id, "C2004A03712");
  assert.equal(fetchRes.work?.publisher_identifiers.register_id, "C2026C00555");
  assert.equal(fetchRes.version?.status, "in_force");
  assert.equal(fetchRes.version?.effective_from, "2026-12-10");
  assert.equal(fetchRes.version?.history_mode, "in_force_timeline");

  // Verbatim ss. 1-2 fragments
  assert.equal(fetchRes.fragments.length, 2);
  assert.equal(fetchRes.fragments[0]?.anchor, "s 1");
  assert.ok(fetchRes.fragments[0]?.original_text.includes("Privacy Act 1988"));
  assert.equal(fetchRes.fragments[1]?.anchor, "s 2");
  assert.ok(fetchRes.fragments[1]?.original_text.includes("Commencement"));
  for (const r of fetchRes.renditions) assert.doesNotThrow(() => LanguageRenditionSchema.parse(r));
  for (const f of fetchRes.fragments) assert.doesNotThrow(() => FragmentSchema.parse(f));
  for (const s of fetchRes.snapshots) {
    assert.doesNotThrow(() => AcquisitionSnapshotSchema.parse(s));
    assert.equal(s.license_url, AU_FRL_TERMS_URL);
  }

  // History: 3 versions (1 in_force 2026-12-10 + 2 not_yet_in_force 2027-01-01 & 2027-12-02)
  const histCurrent = await au.history({
    work_id: fetchRes.work!.work_id,
    publisher_identifier: "C2004A03712",
    requested_date: "2026-12-15",
  });
  assert.equal(histCurrent.history_mode, "in_force_timeline");
  assert.equal(histCurrent.unsupported_date_requested, false);
  assert.equal(histCurrent.versions.length, 3);
  assert.equal(histCurrent.versions[0]?.effective_from, "2026-12-10");
  assert.equal(histCurrent.versions[0]?.status, "in_force");
  assert.ok(histCurrent.versions[0]?.version_label?.includes("C2026C00555"));
  assert.equal(histCurrent.versions[1]?.effective_from, "2027-01-01");
  assert.equal(histCurrent.versions[1]?.status, "not_yet_in_force");
  assert.equal(histCurrent.versions[2]?.effective_from, "2027-12-02");
  assert.equal(histCurrent.versions[2]?.status, "not_yet_in_force");

  // Amending-act links preserved
  const odataFix = loadRegionalFixture("au_frl_privacy_act_1988_versions_odata.json");
  const parsedRows = parseAuFrlVersionsOData(odataFix.json);
  assert.deepEqual(
    parsedRows.map((r) => r.reasons[0]?.amending_title_id),
    ["C2024A00128", "C2026A00072", "C2026A00117"],
  );
  assert.ok(histCurrent.versions[0]?.temporal_uncertainty?.includes("C2024A00128"));
  assert.ok(histCurrent.versions[1]?.temporal_uncertainty?.includes("C2026A00072"));
  assert.ok(histCurrent.versions[2]?.temporal_uncertainty?.includes("C2026A00117"));

  // Pre-coverage historical date honestly rejected
  const histPre = await au.history({
    work_id: fetchRes.work!.work_id,
    publisher_identifier: "C2004A03712",
    requested_date: "2020-01-01",
  });
  assert.equal(histPre.unsupported_date_requested, true);
  assert.ok(histPre.caveats.some((c) => c.includes("2020-01-01")));

  // Mocked OData live query + Crawl-delay pacing check
  const seenUrls: string[] = [];
  const sleeps: number[] = [];
  let fakeClock = 1_000_000;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    seenUrls.push(url);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(hdrs["User-Agent"], POLITE_USER_AGENT);
    if (url.includes("/v1/titles")) {
      return new Response(
        JSON.stringify({
          value: [
            {
              id: "C2004A03712",
              name: "Privacy Act 1988",
              collection: "Act",
              status: "InForce",
              isInForce: true,
              makingDate: "1988-12-14T00:00:00",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/v1/versions")) {
      return new Response(odataFix.text, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("document_1.html")) {
      return new Response(
        "<html><body><p>1 Short title This Act may be cited as the Privacy Act 1988. 2 Commencement This Act commences on Proclamation.</p></body></html>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const auLive = new AuFrlAdapter({
    mode: "live",
    fetchFn: mockFetch,
    crawlDelayMs: AU_FRL_WWW_CRAWL_DELAY_MS,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      fakeClock += ms;
    },
    now: () => fakeClock,
  });

  const liveSearch = await auLive.search({ query: "Privacy Act 1988" });
  assert.equal(liveSearch.fixture_backed, false);
  assert.equal(liveSearch.items.length, 1);
  assert.equal(liveSearch.items[0]?.work.publisher_identifiers.frl_title_id, "C2004A03712");
  assert.ok(seenUrls[0]?.includes("api.prod.legislation.gov.au/v1/titles"));

  // Two consecutive EPUB HTML fetches must trigger Crawl-delay: 10s pacing on www.legislation.gov.au
  const liveFetch1 = await auLive.fetch({
    publisher_identifier: "C2004A03712",
    as_of: "2026-12-15",
    anchor: "s 1",
  });
  assert.equal(liveFetch1.found, true);
  assert.equal(liveFetch1.fragments[0]?.anchor, "s 1");
  assert.ok(seenUrls.some((u) => u.includes("/v1/versions") && u.includes("2026-12-15")));

  const liveFetch2 = await auLive.fetch({
    publisher_identifier: "C2004A03712",
    as_of: "2026-12-15",
    anchor: "s 2",
  });
  assert.equal(liveFetch2.found, true);
  assert.equal(liveFetch2.fragments[0]?.anchor, "s 2");
  assert.deepEqual(sleeps, [AU_FRL_WWW_CRAWL_DELAY_MS]);
});

// ===========================================================================
// 3. IN_INDIACODE — India Code (DSpace 9.1 REST API)
// ===========================================================================

test("IN_INDIACODE scopes live DSpace search to CENTRAL community, serves IT Act 2000 s. 1, separates editorial abstract, and strictly enforces current_only", async () => {
  const ind = new InIndiaCodeAdapter({ mode: "fixture" });

  // Fixture search returns authoritative s 1 (never editorial abstract)
  const searchRes = await ind.search({ query: "Information Technology Act 2000", as_of: "2010-01-01" });
  assert.equal(searchRes.fixture_backed, true);
  assert.equal(searchRes.items.length, 1);
  assert.equal(searchRes.items[0]?.work.jurisdiction_id, "in-national");
  assert.equal(
    searchRes.items[0]?.work.publisher_identifiers.act_id,
    "AC_CEN_45_76_00001_200021_1517807324077",
  );
  assert.equal(searchRes.items[0]?.fragment.anchor, "s 1");
  assert.equal(searchRes.items[0]?.fragment.text_authority, "authoritative_text");
  assert.equal(searchRes.items[0]?.rendition.rendition_kind, "original_authoritative");
  assert.ok(searchRes.items[0]?.version.version_label?.includes("As on the 27th June, 2025"));

  // Historical as_of emits explicit filters_unsupported + unverified site-license caveat
  assert.ok(
    searchRes.filters_unsupported.some(
      (f) => f.filter === "as_of" && f.reason.includes("current_only"),
    ),
  );
  assert.ok(searchRes.warnings.some((w) => /Unverified site licence/i.test(w)));

  // Fixture fetch separates authoritative s 1 from editorial dc.description.abstract
  const fetchRes = await ind.fetch({
    publisher_identifier: "AC_CEN_45_76_00001_200021_1517807324077",
  });
  assert.equal(fetchRes.found, true);
  assert.doesNotThrow(() => LegalWorkSchema.parse(fetchRes.work));
  assert.doesNotThrow(() => LegalVersionSchema.parse(fetchRes.version));

  const authFrag = fetchRes.fragments.find((f) => f.anchor === "s 1");
  const editorialFrag = fetchRes.fragments.find((f) => f.anchor === "editorial-abstract");
  assert.ok(authFrag);
  assert.equal(authFrag.text_authority, "authoritative_text");
  assert.ok(authFrag.original_text.includes("Information\nTechnology Act, 2000"));
  assert.ok(editorialFrag);
  assert.equal(editorialFrag.text_authority, "publisher_summary");
  assert.notEqual(editorialFrag.text_authority, "authoritative_text");

  const editorialRendition = fetchRes.renditions.find(
    (r) => r.rendition_id === editorialFrag.rendition_id,
  );
  assert.equal(editorialRendition?.rendition_kind, "summary_not_authoritative");

  // Strict history_mode=current_only rejects historical requested_date
  const hist = await ind.history({
    work_id: fetchRes.work!.work_id,
    requested_date: "2012-05-01",
  });
  assert.equal(hist.history_mode, "current_only");
  assert.equal(hist.unsupported_date_requested, true);
  assert.ok(hist.caveats.some((c) => /current_only/i.test(c)));
  assert.ok(hist.caveats.some((c) => /Unverified site licence/i.test(c)));

  // Mocked DSpace 9.1 live query verifies CENTRAL scope & filters out state duplicates
  const itemFix = loadRegionalFixture("in_indiacode_it_act_2000_dspace_item.json");
  const centralItemJson = JSON.parse(itemFix.text) as Record<string, unknown>;
  const stateDuplicateJson = structuredClone(centralItemJson) as {
    id: string;
    uuid: string;
    metadata: Record<string, Array<{ value: string }>>;
  };
  stateDuplicateJson.id = "00000000-0000-4000-8000-000000000099";
  stateDuplicateJson.uuid = stateDuplicateJson.id;
  stateDuplicateJson.metadata["dc.identifier.state_name"] = [{ value: "MAHARASHTRA" }];
  stateDuplicateJson.metadata["dc.identifier.act_id"] = [{ value: "AC_MH_STATE_DUPLICATE" }];

  let capturedSearchUrl = "";
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/discover/search/objects")) {
      capturedSearchUrl = url;
      return new Response(
        JSON.stringify({
          _embedded: {
            searchResult: {
              _embedded: {
                objects: [
                  { _embedded: { indexableObject: stateDuplicateJson } },
                  { _embedded: { indexableObject: centralItemJson } },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const indLive = new InIndiaCodeAdapter({ mode: "live", fetchFn: mockFetch });
  const liveSearch = await indLive.search({ query: "Information Technology Act" });
  assert.equal(liveSearch.fixture_backed, false);
  assert.ok(capturedSearchUrl.includes(`scope=${IN_INDIACODE_CENTRAL_COMMUNITY_UUID}`));
  // State duplicate must be filtered out; only CENTRAL item returned
  assert.equal(liveSearch.items.length, 1);
  assert.equal(
    liveSearch.items[0]?.work.publisher_identifiers.act_id,
    "AC_CEN_45_76_00001_200021_1517807324077",
  );
  // Metadata-only discovery hit is NEVER marked authoritative_text
  assert.equal(liveSearch.items[0]?.fragment.text_authority, "publisher_summary");
  assert.equal(liveSearch.items[0]?.rendition.rendition_kind, "summary_not_authoritative");
});

// ===========================================================================
// 4. BR_PLANALTO_LEXML — Brazil LexML & Câmara LegIn
// ===========================================================================

test("BR_PLANALTO_LEXML parses LGPD URN LEX Arts. 1-2 (as_enacted) and hard-blocks disallowed robots.txt paths (/busca/SRU, /doc/, /linker/) with 0 fetch calls", async () => {
  const br = new BrLexmlAdapter({ mode: "fixture" });

  // Fixture parsing: LGPD URN LEX + Arts. 1-2
  const fetchRes = await br.fetch({
    publisher_identifier: "urn:lex:br:federal:lei:2018-08-14;13709",
  });
  assert.equal(fetchRes.found, true);
  assert.equal(fetchRes.fixture_backed, true);
  assert.doesNotThrow(() => LegalWorkSchema.parse(fetchRes.work));
  assert.doesNotThrow(() => LegalVersionSchema.parse(fetchRes.version));
  assert.equal(fetchRes.work?.jurisdiction_id, "br-federal");
  assert.equal(fetchRes.work?.original_language, "pt");
  assert.equal(
    fetchRes.work?.publisher_identifiers.urn_lex,
    "urn:lex:br:federal:lei:2018-08-14;13709",
  );
  assert.equal(fetchRes.version?.history_mode, "as_enacted");
  assert.equal(fetchRes.version?.enacted_date, "2018-08-14");
  assert.equal(fetchRes.version?.published_date, "2018-08-15");
  assert.ok(fetchRes.warnings.some((w) => w.includes("9.610/1998")));

  // Verbatim Arts. 1-2 fragments
  assert.equal(fetchRes.fragments.length, 2);
  assert.equal(fetchRes.fragments[0]?.anchor, "Art. 1º");
  assert.ok(fetchRes.fragments[0]?.original_text.includes("tratamento de dados pessoais"));
  assert.equal(fetchRes.fragments[1]?.anchor, "Art. 2º");
  assert.ok(fetchRes.fragments[1]?.original_text.includes("autodeterminação informativa"));

  // Hard robots.txt guard: direct assertions
  assert.doesNotThrow(() =>
    assertLexmlRobotsAllowed("https://www.lexml.gov.br/urn/urn:lex:br:federal:lei:2018-08-14;13709"),
  );
  assert.throws(
    () => assertLexmlRobotsAllowed("https://www.lexml.gov.br/busca/SRU?operation=searchRetrieve"),
    /robots\.txt guard blocked/,
  );
  assert.throws(
    () => assertLexmlRobotsAllowed("https://www.lexml.gov.br/doc/12345"),
    /robots\.txt guard blocked/,
  );
  assert.throws(
    () => assertLexmlRobotsAllowed("https://www.lexml.gov.br/linker/processa?urn=x"),
    /robots\.txt guard blocked/,
  );
  assert.throws(
    () => assertLexmlRobotsAllowed("http://linker.lexml.gov.br/linker/processa?urn=x"),
    /robots\.txt guard blocked/,
  );

  // Confirm 0 fetch calls when disallowed URLs are passed to live adapter
  let disallowedFetchCalls = 0;
  const guardedMockFetch: typeof fetch = async () => {
    disallowedFetchCalls++;
    return new Response("should never be called", { status: 200 });
  };
  const brLiveDisallowed = new BrLexmlAdapter({
    mode: "live",
    fetchFn: guardedMockFetch,
    crawlDelayMs: 0,
  });

  for (const badUrl of [
    "https://www.lexml.gov.br/busca/SRU?query=LGPD",
    "https://www.lexml.gov.br/doc/urn:lex:br:federal:lei:2018-08-14;13709",
    "https://www.lexml.gov.br/linker/processa?urn=urn:lex:br:federal:lei:2018-08-14;13709",
  ]) {
    await assert.rejects(
      () => brLiveDisallowed.fetch({ publisher_identifier: badUrl }),
      /robots\.txt guard blocked/,
    );
  }
  // Free-text live search must also refuse to hit /busca/SRU
  const freeTextLive = await brLiveDisallowed.search({ query: "proteção de dados" });
  assert.equal(freeTextLive.items.length, 0);
  assert.ok(freeTextLive.warnings.some((w) => w.includes("/busca/SRU")));
  assert.equal(disallowedFetchCalls, 0);

  // Mocked allowed live /urn/ + Câmara LegIn flow with Crawl-delay 5s pacing check
  const urnFix = loadRegionalFixture("br_lexml_urn_lei_13709_2018.html");
  const sleeps: number[] = [];
  let clock = 500_000;
  const allowedUrls: string[] = [];
  const brLiveAllowed = new BrLexmlAdapter({
    mode: "live",
    crawlDelayMs: BR_LEXML_CRAWL_DELAY_MS,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    fetchFn: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      allowedUrls.push(url);
      if (url.includes("www.lexml.gov.br/urn/")) {
        return new Response(urnFix.text, {
          status: 200,
          headers: { "content-type": "text/html;charset=UTF-8" },
        });
      }
      if (url.includes("www2.camara.leg.br/legin/")) {
        return new Response(
          "<html><body><p>Art. 1º Esta Lei dispõe sobre o tratamento de dados pessoais. Art. 2º Fundamentos da proteção.</p></body></html>",
          { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } },
        );
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const live1 = await brLiveAllowed.fetch({
    publisher_identifier: "urn:lex:br:federal:lei:2018-08-14;13709",
  });
  const live2 = await brLiveAllowed.fetch({
    publisher_identifier: "urn:lex:br:federal:lei:2018-08-14;13709",
  });
  assert.equal(live1.found, true);
  assert.equal(live2.found, true);
  assert.equal(live1.fragments.length, 2);
  assert.ok(allowedUrls.every((u) => !/\/(busca|doc|linker)\b/i.test(u)));
  assert.deepEqual(sleeps, [BR_LEXML_CRAWL_DELAY_MS]);
});

// ===========================================================================
// 5. CL_BCN_LEYCHILE — Chile BCN LeyChile XML & Quota Protection
// ===========================================================================

test("CL_BCN_LEYCHILE serves Constitución Art. 1 & 47-version metadata, caches by idNorma, and surfaces HTTP 429 Retry-After without retries", async () => {
  const cl = new ClLeyChileAdapter({ mode: "fixture" });

  const fetchRes = await cl.fetch({ publisher_identifier: "242302" });
  assert.equal(fetchRes.found, true);
  assert.equal(fetchRes.fixture_backed, true);
  assert.doesNotThrow(() => LegalWorkSchema.parse(fetchRes.work));
  assert.doesNotThrow(() => LegalVersionSchema.parse(fetchRes.version));
  assert.equal(fetchRes.work?.jurisdiction_id, "cl-national");
  assert.equal(fetchRes.work?.document_kind, "constitution");
  assert.equal(fetchRes.work?.original_language, "es");
  assert.equal(fetchRes.work?.publisher_identifiers.distinct_part_versions, "47");
  assert.equal(fetchRes.work?.publisher_identifiers.part_version_first, "2005-09-22");
  assert.equal(fetchRes.work?.publisher_identifiers.part_version_last, "2026-04-16");
  assert.equal(fetchRes.version?.history_mode, "partial_revisions");
  assert.equal(fetchRes.fragments.length, 1);
  assert.equal(fetchRes.fragments[0]?.anchor, "Artículo 1");
  assert.ok(fetchRes.fragments[0]?.original_text.includes("Las personas nacen libres e iguales"));
  assert.ok(fetchRes.warnings.some((w) => /Unverified site licence/i.test(w)));

  const hist = await cl.history({
    work_id: fetchRes.work!.work_id,
    requested_date: "2010-01-01",
  });
  assert.equal(hist.history_mode, "partial_revisions");
  assert.equal(hist.supported_range.from, "2005-09-22");
  assert.equal(hist.supported_range.to, "2026-04-16");
  assert.equal(hist.unsupported_date_requested, true);
  assert.ok(hist.versions.length >= 2); // norm-level + part-level fechaVersion

  // Sample EsquemaIntercambioNorma v1.0 XML parser + in-memory cache hit check
  const sampleXml = `<?xml version="1.0" encoding="utf-8"?>
<Norma xmlns="http://www.leychile.cl/esquemas" normaId="242302" fechaVersion="2026-04-16" derogado="no derogado">
  <Identificador fechaPromulgacion="2005-09-17" fechaPublicacion="2005-09-22"/>
  <Metadatos><TituloNorma>CONSTITUCION POLITICA DE LA REPUBLICA DE CHILE</TituloNorma></Metadatos>
  <EstructurasFuncionales>
    <EstructuraFuncional idParte="8563467" fechaVersion="2005-09-22" tipoParte="Artículo">
      <NombreParte>1</NombreParte>
      <Texto>Artículo 1°.- Las personas nacen libres e iguales en dignidad y derechos.</Texto>
    </EstructuraFuncional>
    <EstructuraFuncional idParte="8563468" fechaVersion="2026-04-16" tipoParte="Artículo">
      <NombreParte>2</NombreParte>
      <Texto>Artículo 2°.- Son emblemas nacionales la bandera nacional.</Texto>
    </EstructuraFuncional>
  </EstructurasFuncionales>
</Norma>`;

  const parsedXml = parseLeyChileNormaXml(sampleXml);
  assert.equal(parsedXml.normaId, "242302");
  assert.equal(parsedXml.distinctPartFechaVersionCount, 2);
  assert.equal(parsedXml.partFechaVersionFirst, "2005-09-22");
  assert.equal(parsedXml.partFechaVersionLast, "2026-04-16");
  assert.equal(parsedXml.provisions.length, 2);

  let liveFetchCount = 0;
  let fakeNow = 2_000_000;
  const clLive = new ClLeyChileAdapter({
    mode: "live",
    now: () => fakeNow,
    fetchFn: async (input) => {
      liveFetchCount++;
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("idNorma=242302")) {
        return new Response(sampleXml, {
          status: 200,
          headers: { "content-type": "text/xml; charset=utf-8" },
        });
      }
      return new Response('{"error":"Service limit has been reached"}', {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "300" },
      });
    },
  });

  // Two fetches for idNorma=242302 -> exactly 1 HTTP request (2nd is cache hit!)
  const c1 = await clLive.fetch({ publisher_identifier: "242302", anchor: "Artículo 1" });
  const c2 = await clLive.fetch({ publisher_identifier: "242302", anchor: "Artículo 2" });
  assert.equal(c1.found, true);
  assert.equal(c2.found, true);
  assert.equal(clLive.cacheSize, 1);
  assert.equal(liveFetchCount, 1);

  // HTTP 429 with Retry-After: 300 -> immediately surfaced with ZERO retry loops!
  const throttled = await clLive.fetch({ publisher_identifier: "141599" });
  assert.equal(throttled.found, false);
  assert.equal(liveFetchCount, 2); // exactly 1 attempt for 141599, zero retries
  assert.ok(throttled.warnings.some((w) => w.includes("429") && w.includes("Retry-After: 300")));

  // Follow-up request during 300s cooldown must NOT hammer origin
  fakeNow += 5_000;
  const duringCooldown = await clLive.fetch({ publisher_identifier: "141599" });
  assert.equal(duringCooldown.found, false);
  assert.equal(liveFetchCount, 2); // still 2 — zero extra network hits during cooldown!
  assert.ok(duringCooldown.warnings.some((w) => /cooldown/i.test(w)));
});

// ===========================================================================
// 6. KR_MOLEG_KLRI — South Korea MOLEG (Korean original only; © KLRI blocked)
// ===========================================================================

test("KR_MOLEG_KLRI serves 개인정보 보호법 제1조, warns when KR_LAW_OC_KEY is unset, redacts OC=REDACTED in keyed DRF snapshots, and hard-blocks elaw.klri.re.kr", async () => {
  // Without KR_LAW_OC_KEY
  const krNoKey = new KrMolegAdapter({ mode: "fixture", env: {} });
  const gateNoKey = krNoKey.complianceGate();
  assert.equal(gateNoKey.auth_configured, false);
  assert.equal(gateNoKey.live_requests_allowed, false);
  assert.ok(gateNoKey.reason.includes(KR_DRF_API_KEY_MISSING_WARNING));

  const fetchRes = await krNoKey.fetch({ publisher_identifier: "283839", anchor: "제1조" });
  assert.equal(fetchRes.found, true);
  assert.equal(fetchRes.fixture_backed, true);
  assert.doesNotThrow(() => LegalWorkSchema.parse(fetchRes.work));
  assert.doesNotThrow(() => LegalVersionSchema.parse(fetchRes.version));
  assert.equal(fetchRes.work?.jurisdiction_id, "kr-national");
  assert.equal(fetchRes.work?.original_language, "ko");
  assert.equal(fetchRes.work?.canonical_title, "개인정보 보호법");
  assert.equal(fetchRes.work?.publisher_identifiers.lsiSeq, "283839");
  assert.equal(fetchRes.version?.effective_from, "2026-09-11");
  assert.equal(fetchRes.version?.enacted_date, "2026-03-10");
  assert.ok(fetchRes.version?.version_label?.includes("법률 제21445호"));
  assert.equal(fetchRes.fragments.length, 1);
  assert.equal(fetchRes.fragments[0]?.anchor, "제1조");
  assert.ok(fetchRes.fragments[0]?.original_text.includes("개인의 자유와 권리를 보호"));
  assert.ok(fetchRes.warnings.includes(KR_DRF_API_KEY_MISSING_WARNING));

  // Requesting English triggers honest exclusion (Korean original Hangul only; © KLRI excluded)
  const enFetch = await krNoKey.fetch({ publisher_identifier: "283839", language: "en" });
  assert.equal(enFetch.found, false);
  assert.ok(enFetch.warnings.some((w) => w.includes("elaw.klri.re.kr")));

  // Hard copyright guard against © KLRI English translations (0 fetch calls!)
  assert.throws(
    () => assertKrNotKlriCopyrighted("https://elaw.klri.re.kr/eng_service/lawView.do?hseq=12345"),
    /copyright guard blocked/,
  );
  assert.throws(
    () => assertKrNotKlriCopyrighted("https://www.klri.re.kr/eng/main.do"),
    /copyright guard blocked/,
  );

  let klriFetchCalls = 0;
  const krGuarded = new KrMolegAdapter({
    mode: "live",
    env: { KR_LAW_OC_KEY: "MY_SUPER_SECRET_OC_KEY_987" },
    fetchFn: async () => {
      klriFetchCalls++;
      return new Response("must not run", { status: 200 });
    },
  });
  await assert.rejects(
    () =>
      krGuarded.fetch({
        publisher_identifier: "https://elaw.klri.re.kr/eng_service/lawView.do?hseq=53044",
      }),
    /copyright guard blocked/,
  );
  await assert.rejects(
    () => krGuarded.search({ query: "https://elaw.klri.re.kr/eng_service/main.do" }),
    /copyright guard blocked/,
  );
  assert.equal(klriFetchCalls, 0);

  // Mocked keyed DRF live query confirms OC=REDACTED in snapshot URLs and zero secret leaks
  const secretKey = "MY_SUPER_SECRET_OC_KEY_987";
  let seenDrfUrl = "";
  const drfSearchXml = `<?xml version="1.0" encoding="UTF-8"?>
<LawSearch>
  <law>
    <법령일련번호>283839</법령일련번호>
    <법령명한글><![CDATA[개인정보 보호법]]></법령명한글>
    <법령ID>011357</법령ID>
    <공포일자>20260310</공포일자>
    <공포번호>21445</공포번호>
    <시행일자>20260911</시행일자>
    <소관부처명>개인정보보호위원회</소관부처명>
  </law>
</LawSearch>`;
  const drfServiceXml = `<?xml version="1.0" encoding="UTF-8"?>
<법령>
  <기본정보>
    <법령명_한글>개인정보 보호법</법령명_한글>
    <공포일자>20260310</공포일자>
    <공포번호>21445</공포번호>
    <시행일자>20260911</시행일자>
    <소관부처>개인정보보호위원회</소관부처>
  </기본정보>
  <조문>
    <조문단위>
      <조문번호>1</조문번호>
      <조문내용>제1조(목적) 이 법은 개인정보의 처리 및 보호에 관한 사항을 정함으로써 개인의 자유와 권리를 보호한다.</조문내용>
    </조문단위>
  </조문>
</법령>`;

  const krLive = new KrMolegAdapter({
    mode: "live",
    env: { KR_LAW_OC_KEY: secretKey },
    fetchFn: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      seenDrfUrl = url;
      if (url.includes("lawSearch.do")) {
        return new Response(drfSearchXml, {
          status: 200,
          headers: { "content-type": "application/xml;charset=UTF-8" },
        });
      }
      if (url.includes("lawService.do")) {
        return new Response(drfServiceXml, {
          status: 200,
          headers: { "content-type": "application/xml;charset=UTF-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });

  assert.equal(krLive.complianceGate().auth_configured, true);
  assert.equal(krLive.complianceGate().live_requests_allowed, true);

  const liveSearch = await krLive.search({ query: "개인정보 보호법" });
  assert.equal(liveSearch.fixture_backed, false);
  assert.equal(liveSearch.items.length, 1);
  assert.ok(seenDrfUrl.includes(`OC=${secretKey}`));
  // Snapshot MUST have OC=REDACTED and zero occurrence of the secret!
  const snap = liveSearch.items[0]!.snapshot;
  assert.doesNotThrow(() => AcquisitionSnapshotSchema.parse(snap));
  assert.ok(snap.source_url.includes("OC=REDACTED"));
  assert.ok(snap.final_url.includes("OC=REDACTED"));
  assert.ok(!JSON.stringify(liveSearch).includes(secretKey));

  const liveFetch = await krLive.fetch({ publisher_identifier: "283839", anchor: "제1조" });
  assert.equal(liveFetch.found, true);
  assert.equal(liveFetch.fragments[0]?.anchor, "제1조");
  assert.ok(liveFetch.snapshots[0]?.source_url.includes("OC=REDACTED"));
  assert.ok(!JSON.stringify(liveFetch).includes(secretKey));
});

// ===========================================================================
// 7. Optional bounded live smoke test (skipped unless RUN_LIVE_REGIONAL_PROBES=1)
// ===========================================================================

test(
  "Optional bounded live smoke test against zero-auth AU_FRL and IN_INDIACODE",
  { skip: process.env.RUN_LIVE_REGIONAL_PROBES !== "1" },
  async () => {
    const au = new AuFrlAdapter({ mode: "live", timeoutMs: 15_000 });
    const auSearch = await au.search({ query: "Privacy Act 1988", limit: 2 });
    assert.equal(auSearch.fixture_backed, false);
    assert.ok(auSearch.items.length >= 1, `AU_FRL live warnings: ${auSearch.warnings.join("; ")}`);

    const ind = new InIndiaCodeAdapter({ mode: "live", timeoutMs: 15_000 });
    const indSearch = await ind.search({ query: "Information Technology Act", limit: 2 });
    assert.equal(indSearch.fixture_backed, false);
    assert.ok(
      indSearch.items.length >= 1,
      `IN_INDIACODE live warnings: ${indSearch.warnings.join("; ")}`,
    );
  },
);
