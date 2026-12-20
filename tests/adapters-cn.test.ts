import assert from "node:assert/strict";
import fs from "node:fs";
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
  CN_NPC_ROBOTS_BLOCK_WARNING,
  CN_SOURCE_IDS,
  CnGovPolicyAdapter,
  CnLawCorpusAdapter,
  CnMojRegulationsAdapter,
  CnNpcAdapter,
  CnSpcCaseLibraryAdapter,
  CnSpcGuidingCasesAdapter,
  CnSpcInterpretationsAdapter,
  MOJ_REPEALED_CATALOG_CAVEAT,
  createMainlandChinaAdapters,
  extractCivilCodeFromDocx,
  isNpcHoneypotUrl,
  mapNpcSxxStatus,
  parseGovCnRegulationHtml,
  parseMojDetailHtml,
  parseSpcGuidingCaseHtml,
  parseSpcInterpretationHtml,
  parseSpcSupersessionNoticeHtml,
} from "../src/adapters/cn/index.js";

const WORKSPACE_ROOT = process.cwd();

function assertEntitiesValid(bundle: {
  work?: unknown;
  version?: unknown;
  renditions?: unknown[];
  fragments?: unknown[];
  snapshots?: unknown[];
}): void {
  if (bundle.work) LegalWorkSchema.parse(bundle.work);
  if (bundle.version) LegalVersionSchema.parse(bundle.version);
  for (const r of bundle.renditions ?? []) LanguageRenditionSchema.parse(r);
  for (const f of bundle.fragments ?? []) FragmentSchema.parse(f);
  for (const s of bundle.snapshots ?? []) AcquisitionSnapshotSchema.parse(s);
}

// ---------------------------------------------------------------------------
// 1. Factory & Canonical Registry Loading
// ---------------------------------------------------------------------------

test("1. createMainlandChinaAdapters wires all 7 CN adapters with canonical SourceRecords from registry", () => {
  const bundle = createMainlandChinaAdapters({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });

  assert.equal(bundle.all.length, 7);
  assert.deepEqual(
    bundle.all.map((a) => a.sourceId),
    [...CN_SOURCE_IDS],
  );
  assert.ok(bundle.govPolicy instanceof CnGovPolicyAdapter);
  assert.ok(bundle.spcInterpretations instanceof CnSpcInterpretationsAdapter);
  assert.ok(bundle.lawCorpus instanceof CnLawCorpusAdapter);
  assert.equal(typeof extractCivilCodeFromDocx, "function");
  assert.equal(typeof parseGovCnRegulationHtml, "function");
  assert.equal(typeof parseSpcInterpretationHtml, "function");

  for (const adapter of bundle.all) {
    const record = SourceRecordSchema.parse(adapter.capabilities());
    assert.equal(record.source_id, adapter.sourceId);
    assert.equal(record.jurisdiction_id, "cn-mainland");
    const gate = adapter.complianceGate();
    assert.equal(gate.source_id, adapter.sourceId);
    assert.equal(gate.gate, record.operational_ingestion_gate);
  }
});

// ---------------------------------------------------------------------------
// 2. CN_MOJ_REGULATIONS: Real HTML Snapshot Parsing, History Timeline & as_of
// ---------------------------------------------------------------------------

test("2. CN_MOJ_REGULATIONS parses LawID 1852/324/1146 snapshots, enforces is_latest_in_history strictly, and handles as_of", async () => {
  const moj = new CnMojRegulationsAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });

  const gate = moj.complianceGate();
  assert.equal(gate.gate, "permitted_with_polite_rate_limiting_and_attribution");
  assert.equal(gate.live_requests_allowed, true);
  assert.equal(gate.robots_txt_compliant, true);

  // Direct HTML parser verification against all 3 real saved snapshots
  const html1852 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_1852.html"),
    "utf8",
  );
  const html324 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_324.html"),
    "utf8",
  );
  const html1146 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_1146.html"),
    "utf8",
  );

  const p1852 = parseMojDetailHtml(html1852);
  const p324 = parseMojDetailHtml(html324);
  const p1146 = parseMojDetailHtml(html1146);

  assert.equal(p1852.title, "戒毒条例");
  assert.equal(p1852.lawId, 1852);
  assert.equal(p1852.activeTimelineDate, "2026-10-29");
  assert.equal(p1852.latestTimelineDate, "2026-10-29");
  assert.equal(p1852.isLatestInHistory, true);
  assert.equal(p1852.articles.length, 46);
  assert.equal(p1852.articles[0]?.articleLabel, "第一条");
  assert.deepEqual(p1852.articles[0]?.parentHeadings, ["第一章 总则"]);
  assert.equal(p1852.timeline.length, 3);

  assert.equal(p324.lawId, 324);
  assert.equal(p324.activeTimelineDate, "2018-09-18");
  assert.equal(p324.latestTimelineDate, "2026-10-29");
  assert.equal(p324.isLatestInHistory, false);
  assert.equal(p324.effectiveTo, "2026-10-28");

  assert.equal(p1146.lawId, 1146);
  assert.equal(p1146.activeTimelineDate, "2011-06-26");
  assert.equal(p1146.latestTimelineDate, "2026-10-29");
  assert.equal(p1146.isLatestInHistory, false);
  assert.equal(p1146.effectiveTo, "2018-09-17");

  // Fetch each LawID directly via adapter and verify is_latest_in_history + repealed caveat
  const f1852 = await moj.fetch({ publisher_identifier: "1852", anchor: "第四条" });
  assert.equal(f1852.found, true);
  assert.equal(f1852.fixture_backed, true);
  assert.equal(f1852.version?.is_latest_in_history, true);
  assert.equal(f1852.version?.status, "in_force");
  assert.equal(f1852.fragments.length, 1);
  assert.equal(f1852.fragments[0]?.anchor, "第四条");
  assert.deepEqual(f1852.fragments[0]?.parent_headings, ["第一章 总则"]);
  assert.equal(
    f1852.fragments[0]?.official_url,
    "https://xzfg.moj.gov.cn/front/law/detail?LawID=1852",
  );
  assert.ok(f1852.fragments[0]?.original_text.includes("在医疗机构设置规划中明确戒毒医疗机构设置管理要求"));
  assert.ok(f1852.warnings.includes(MOJ_REPEALED_CATALOG_CAVEAT));
  assertEntitiesValid(f1852);

  const f324 = await moj.fetch({ publisher_identifier: "324", anchor: "第四条" });
  assert.equal(f324.found, true);
  assert.equal(f324.version?.is_latest_in_history, false);
  assert.equal(f324.version?.status, "amended");
  assert.ok(f324.fragments[0]?.original_text.includes("制定戒毒医疗机构设置规划"));
  assert.ok(f324.warnings.some((w) => w.includes("superseded historical version")));
  assertEntitiesValid(f324);

  const f1146 = await moj.fetch({ publisher_identifier: "1146", anchor: "第四条" });
  assert.equal(f1146.found, true);
  assert.equal(f1146.version?.is_latest_in_history, false);
  assert.equal(f1146.version?.status, "amended");
  assert.ok(f1146.fragments[0]?.original_text.includes("卫生行政和药品监督管理部门"));
  assertEntitiesValid(f1146);

  // Historical as_of lookup: 2012 -> 1146, 2020 -> 324, 2026-11-01 -> 1852, 2005 -> unsupported
  const asOf2012 = await moj.fetch({ work_id: f1852.work!.work_id, as_of: "2012-01-01" });
  assert.equal(asOf2012.found, true);
  assert.equal(asOf2012.version?.publisher_version_id, "1146");
  assert.equal(asOf2012.version?.is_latest_in_history, false);

  const asOf2020 = await moj.fetch({ work_id: f1852.work!.work_id, as_of: "2020-01-01" });
  assert.equal(asOf2020.found, true);
  assert.equal(asOf2020.version?.publisher_version_id, "324");
  assert.equal(asOf2020.version?.is_latest_in_history, false);

  const asOf2026 = await moj.fetch({ work_id: f1852.work!.work_id, as_of: "2026-11-01" });
  assert.equal(asOf2026.found, true);
  assert.equal(asOf2026.version?.publisher_version_id, "1852");
  assert.equal(asOf2026.version?.is_latest_in_history, true);

  const asOf2005Fetch = await moj.fetch({ work_id: f1852.work!.work_id, as_of: "2005-01-01" });
  assert.equal(asOf2005Fetch.found, false);
  assert.ok(asOf2005Fetch.warnings.some((w) => w.includes("2005-01-01")));

  const hist2005 = await moj.history({
    work_id: f1852.work!.work_id,
    requested_date: "2005-01-01",
  });
  assert.equal(hist2005.unsupported_date_requested, true);
  assert.equal(hist2005.versions.length, 3);
  assert.deepEqual(
    hist2005.versions.map((v) => ({
      id: v.publisher_version_id,
      latest: v.is_latest_in_history,
    })),
    [
      { id: "1146", latest: false },
      { id: "324", latest: false },
      { id: "1852", latest: true },
    ],
  );
  assert.ok(hist2005.caveats.includes(MOJ_REPEALED_CATALOG_CAVEAT));

  const hist2020 = await moj.history({
    work_id: f1852.work!.work_id,
    requested_date: "2020-01-01",
  });
  assert.equal(hist2020.unsupported_date_requested, false);

  // Fixture search & repealed catalog caveat
  const searchRes = await moj.search({ query: "社区戒毒", as_of: "2020-01-01", limit: 5 });
  assert.equal(searchRes.fixture_backed, true);
  assert.ok(searchRes.items.length > 0);
  assert.equal(searchRes.items[0]?.version.publisher_version_id, "324");
  assert.ok(searchRes.warnings.includes(MOJ_REPEALED_CATALOG_CAVEAT));

  const health = await moj.healthCheck();
  assert.equal(health.status, "fixture_only");
});

test("3. CN_MOJ_REGULATIONS live mode uses polite User-Agent and follows 历史沿革 timeline via mocked transport", async () => {
  const html1852 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_1852.html"),
    "utf8",
  );
  const html324 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_324.html"),
    "utf8",
  );
  const html1146 = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/moj/raw_detail_lawid_1146.html"),
    "utf8",
  );

  const requestedUrls: string[] = [];
  const observedUserAgents: string[] = [];

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    requestedUrls.push(url);
    const headers = new Headers(init?.headers);
    observedUserAgents.push(headers.get("user-agent") ?? "");

    if (url.includes("/SearchTitleFront")) {
      return new Response(
        `<div class="list"><a href="/front/law/detail?LawID=1852">戒毒条例</a></div>`,
        { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
      );
    }
    if (url.includes("LawID=1852")) {
      return new Response(html1852, {
        status: 200,
        headers: { "content-type": "text/html;charset=UTF-8" },
      });
    }
    if (url.includes("LawID=324")) {
      return new Response(html324, {
        status: 200,
        headers: { "content-type": "text/html;charset=UTF-8" },
      });
    }
    if (url.includes("LawID=1146")) {
      return new Response(html1146, {
        status: 200,
        headers: { "content-type": "text/html;charset=UTF-8" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const mojLive = new CnMojRegulationsAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: mockFetch,
  });

  const searchRes = await mojLive.search({ query: "戒毒" });
  assert.equal(searchRes.fixture_backed, false);
  assert.ok(searchRes.items.length > 0);
  assert.equal(searchRes.items[0]?.version.is_latest_in_history, true);
  assert.ok(
    observedUserAgents.every((ua) =>
      ua.includes("GlobalLegalMCP/0.1 (+read-only legal research)"),
    ),
  );

  const histRes = await mojLive.history({
    work_id: searchRes.items[0]!.work.work_id,
    publisher_identifier: "1852",
  });
  assert.equal(histRes.fixture_backed, false);
  assert.equal(histRes.versions.length, 3);
  assert.ok(requestedUrls.some((u) => u.includes("LawID=1146")));
  assert.ok(requestedUrls.some((u) => u.includes("LawID=324")));
  assert.ok(requestedUrls.some((u) => u.includes("LawID=1852")));
});

// ---------------------------------------------------------------------------
// 3. CN_NPC: Strict robots.txt Policy Gate & Verified Fixture Contract Mode
// ---------------------------------------------------------------------------

test("4. CN_NPC strictly blocks unauthorized live HTTP calls (0 fetch calls) and enforces honeypot guard", async () => {
  let fetchCalls = 0;
  const spyingFetch: typeof globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("MUST NEVER BE CALLED WITHOUT AUTHORIZATION");
  };

  const npcLiveUnauthorized = new CnNpcAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    fetchImpl: spyingFetch,
  });

  const gate = npcLiveUnauthorized.complianceGate();
  assert.equal(gate.gate, "restricted_by_robots_txt");
  assert.equal(gate.live_requests_allowed, false);
  assert.equal(gate.robots_txt_compliant, true);
  assert.ok(gate.reason.includes("flk.npc.gov.cn/robots.txt"));

  const searchRes = await npcLiveUnauthorized.search({ query: "民法典" });
  assert.equal(searchRes.items.length, 0);
  assert.equal(searchRes.fixture_backed, false);
  assert.ok(searchRes.warnings.includes(CN_NPC_ROBOTS_BLOCK_WARNING));

  const fetchRes = await npcLiveUnauthorized.fetch({
    publisher_identifier: "ff808081729d1efe01729d50b5c500bf",
  });
  assert.equal(fetchRes.found, false);
  assert.equal(fetchRes.fixture_backed, false);
  assert.ok(fetchRes.warnings.includes(CN_NPC_ROBOTS_BLOCK_WARNING));

  const histRes = await npcLiveUnauthorized.history({
    work_id: "中华人民共和国公司法",
    requested_date: "2020-01-01",
  });
  assert.equal(histRes.versions.length, 0);
  assert.equal(histRes.fixture_backed, false);
  assert.ok(histRes.caveats.includes(CN_NPC_ROBOTS_BLOCK_WARNING));

  const health = await npcLiveUnauthorized.healthCheck();
  assert.equal(health.status, "blocked");
  assert.ok(health.detail.includes(CN_NPC_ROBOTS_BLOCK_WARNING));

  // Hard assertion: ZERO HTTP calls issued!
  assert.equal(fetchCalls, 0);

  // Also assert hybrid mode without authorization sends ZERO HTTP calls and serves verified fixtures
  const npcHybridUnauthorized = new CnNpcAdapter({
    mode: "hybrid",
    workspaceRoot: WORKSPACE_ROOT,
    fetchImpl: spyingFetch,
  });
  const hybridSearch = await npcHybridUnauthorized.search({ query: "民法典" });
  assert.equal(hybridSearch.fixture_backed, true);
  assert.ok(hybridSearch.items.length > 0);
  assert.ok(hybridSearch.warnings.includes(CN_NPC_ROBOTS_BLOCK_WARNING));
  assert.equal(fetchCalls, 0);

  // Honeypot guard
  assert.equal(isNpcHoneypotUrl("https://flk.npc.gov.cn/ics/cpf/hlink123939"), true);
  assert.throws(() => {
    new CnNpcAdapter({
      mode: "live",
      workspaceRoot: WORKSPACE_ROOT,
      officialAuthorizationGranted: true,
      authorizedEndpointUrl: "https://flk.npc.gov.cn/ics/cpf/hlink123939",
    });
  }, /honeypot/i);
});

test("5. CN_NPC fixture mode serves SHA-256-verified Civil Code & Company Law 2013/2018/2023 sxx/lsyg history", async () => {
  // Verify all 4 sxx status codes
  assert.equal(mapNpcSxxStatus(1), "repealed");
  assert.equal(mapNpcSxxStatus(2), "amended");
  assert.equal(mapNpcSxxStatus(3), "in_force");
  assert.equal(mapNpcSxxStatus(4), "not_yet_in_force");
  assert.equal(mapNpcSxxStatus(99), "unknown");

  const npc = new CnNpcAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });

  // Civil Code fetch & articles
  const civilFetch = await npc.fetch({
    publisher_identifier: "ff808081729d1efe01729d50b5c500bf",
  });
  assert.equal(civilFetch.found, true);
  assert.equal(civilFetch.fixture_backed, true);
  assert.equal(civilFetch.work?.canonical_title, "中华人民共和国民法典");
  assert.equal(
    civilFetch.work?.official_url,
    "https://flk.npc.gov.cn/detail?id=ff808081729d1efe01729d50b5c500bf",
  );
  assert.equal(civilFetch.version?.published_date, "2020-05-28");
  assert.equal(civilFetch.version?.effective_from, "2021-01-01");
  assert.equal(civilFetch.version?.status, "in_force");
  assert.ok(civilFetch.fragments.length >= 10);
  assert.ok(civilFetch.fragments.some((f) => f.anchor === "第一条"));
  assert.ok(civilFetch.fragments.some((f) => f.anchor === "第一千零三十二条"));
  assertEntitiesValid(civilFetch);

  // Company Law 2013 / 2018 / 2023 lsyg history chain
  const compHist = await npc.history({
    work_id: "中华人民共和国公司法",
    requested_date: "2019-01-01",
  });
  assert.equal(compHist.fixture_backed, true);
  assert.equal(compHist.unsupported_date_requested, false);
  assert.equal(compHist.versions.length, 3);
  assert.deepEqual(
    compHist.versions.map((v) => ({
      bbbs: v.publisher_version_id,
      gbrq: v.published_date,
      sxrq: v.effective_from,
      status: v.status,
      latest: v.is_latest_in_history,
    })),
    [
      {
        bbbs: "2c909fdd678bf17901678bf76abb070d",
        gbrq: "2013-12-28",
        sxrq: "2014-03-01",
        status: "amended",
        latest: false,
      },
      {
        bbbs: "ff8080816f135f46016f1cc98ad81134",
        gbrq: "2018-10-26",
        sxrq: "2018-10-26",
        status: "amended",
        latest: false,
      },
      {
        bbbs: "ff8081818c9108eb018cb6922f750c07",
        gbrq: "2023-12-29",
        sxrq: "2024-07-01",
        status: "in_force",
        latest: true,
      },
    ],
  );

  const compPre2013 = await npc.history({
    work_id: "中华人民共和国公司法",
    requested_date: "2005-01-01",
  });
  assert.equal(compPre2013.unsupported_date_requested, true);

  const compAsOf2020 = await npc.fetch({
    work_id: "中华人民共和国公司法",
    as_of: "2020-01-01",
  });
  assert.equal(compAsOf2020.found, true);
  assert.equal(
    compAsOf2020.version?.publisher_version_id,
    "ff8080816f135f46016f1cc98ad81134",
  );
  assert.equal(compAsOf2020.version?.status, "amended");
  assertEntitiesValid(compAsOf2020);
});

// ---------------------------------------------------------------------------
// 4. CN_SPC_CASE_LIBRARY: Honest access_blocked Adapter
// ---------------------------------------------------------------------------

test("6. CN_SPC_CASE_LIBRARY enforces blocked gate with 0 unauthorized requests and explicit OAuth 401 & copyright warnings", async () => {
  let fetchCalls = 0;
  const spyingFetch: typeof globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("CN_SPC_CASE_LIBRARY MUST NEVER SCRAPE rmfyalk.court.gov.cn");
  };

  const spcLib = new CnSpcCaseLibraryAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    fetchImpl: spyingFetch,
  });

  const gate = spcLib.complianceGate();
  assert.equal(gate.gate, "blocked_by_authentication_and_database_copyright");
  assert.equal(gate.live_requests_allowed, false);
  assert.equal(gate.auth_configured, false);

  const health = await spcLib.healthCheck();
  assert.equal(health.status, "blocked");
  assert.equal(health.lifecycle_status, "access_blocked");
  assert.ok(health.detail.includes("401"));
  assert.ok(health.detail.includes("banquan.html"));

  const searchRes = await spcLib.search({ query: "著作权" });
  assert.equal(searchRes.items.length, 0);
  assert.ok(searchRes.warnings.some((w) => w.includes("401") && w.includes("OAuth2 SSO")));
  assert.ok(searchRes.warnings.some((w) => w.includes("banquan.html")));

  const fetchRes = await spcLib.fetch({ publisher_identifier: "2024-01-1-001" });
  assert.equal(fetchRes.found, false);
  assert.ok(fetchRes.warnings.some((w) => w.includes("401")));

  const histRes = await spcLib.history({ work_id: "any" });
  assert.equal(histRes.versions.length, 0);
  assert.ok(histRes.caveats.some((c) => c.includes("banquan.html")));

  assert.equal(fetchCalls, 0);
});

// ---------------------------------------------------------------------------
// 5. CN_SPC_GUIDING_CASES: Guiding Case 279 & 法〔2026〕119号 Supersession
// ---------------------------------------------------------------------------

test("7. CN_SPC_GUIDING_CASES parses Guiding Case 279 HTML and tracks 法〔2026〕119号 supersession for Cases 123/136/139/204", async () => {
  const spcGuiding = new CnSpcGuidingCasesAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });

  const gate = spcGuiding.complianceGate();
  assert.equal(gate.gate, "permitted_with_attribution_and_editorial_rights_separation");
  assert.equal(gate.live_requests_allowed, true);

  // Direct HTML parser test on raw_court_guiding_case_279.html
  const gcHtml = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "data/fixtures/cn/spc/raw_court_guiding_case_279.html"),
    "utf8",
  );
  const parsedGc = parseSpcGuidingCaseHtml(
    gcHtml,
    "https://www.court.gov.cn/shenpan/xiangqing/490521.html",
  );
  assert.equal(parsedGc.caseNumber, "指导性案例279号");
  assert.equal(parsedGc.caseNumberInt, 279);
  assert.deepEqual(parsedGc.docketNumbers, [
    "（2018）粤73民初1099号",
    "（2020）最高法知民终155号",
    "（2021）最高法民申4246号",
  ]);
  assert.equal(parsedGc.proceduralPosture.length, 3);
  assert.equal(parsedGc.decisionDate, "2021-11-18");
  assert.equal(parsedGc.publishedDate, "2026-02-28");
  assert.equal(parsedGc.keyHoldings.length, 2);
  assert.ok(parsedGc.reasoning.includes("本案的争议焦点有二"));
  assert.equal(parsedGc.citedProvisions.length, 2);
  assert.ok(parsedGc.citedProvisions[0]?.includes("中华人民共和国著作权法"));

  // Adapter fetch for Guiding Case 279
  const f279 = await spcGuiding.fetch({ publisher_identifier: "指导性案例279号" });
  assert.equal(f279.found, true);
  assert.equal(f279.fixture_backed, true);
  assert.equal(f279.version?.status, "in_force");
  assert.equal(f279.version?.decision_date, "2021-11-18");
  assert.equal(f279.version?.published_date, "2026-02-28");
  assert.ok(f279.fragments.some((f) => f.anchor === "裁判要点-1" && f.text_authority === "authoritative_text"));
  assert.ok(f279.fragments.some((f) => f.anchor === "裁判理由" && f.text_authority === "authoritative_text"));
  assert.ok(f279.fragments.some((f) => f.anchor === "相关法条" && f.text_authority === "authoritative_text"));
  assert.ok(f279.fragments.some((f) => f.anchor === "关键词" && f.text_authority === "publisher_summary"));
  assertEntitiesValid(f279);

  // Direct HTML parser test on raw_court_guiding_repeal_notice_2026_119.html
  const noticeHtml = fs.readFileSync(
    path.join(
      WORKSPACE_ROOT,
      "data/fixtures/cn/spc/raw_court_guiding_repeal_notice_2026_119.html",
    ),
    "utf8",
  );
  const parsedNotice = parseSpcSupersessionNoticeHtml(
    noticeHtml,
    "https://www.court.gov.cn/fabu/xiangqing/508031.html",
  );
  assert.equal(parsedNotice.documentNumber, "法〔2026〕119号");
  assert.equal(parsedNotice.issuedDate, "2026-08-05");
  assert.equal(parsedNotice.effectiveFrom, "2026-08-15");
  assert.deepEqual(parsedNotice.affectedCaseNumbers, [123, 136, 139, 204]);
  assert.equal(parsedNotice.underlyingJudgmentsRemainValid, true);

  // Verify ALL 4 superseded Guiding Cases (123, 136, 139, 204) are NEVER reported as active
  for (const num of [123, 136, 139, 204]) {
    const statusInfo = spcGuiding.getSupersessionStatus(num);
    assert.equal(statusInfo.superseded, true);
    assert.equal(statusInfo.status, "superseded_no_longer_referenced");
    assert.equal(statusInfo.effectiveFrom, "2026-08-15");
    assert.equal(statusInfo.underlyingJudgmentsRemainValid, true);

    const fetched = await spcGuiding.fetch({ publisher_identifier: `指导性案例${num}号` });
    assert.equal(fetched.found, true);
    assert.equal(fetched.version?.status, "superseded_no_longer_referenced");
    assert.notEqual(fetched.version?.status, "in_force");
    assert.equal(fetched.version?.effective_from, "2026-08-15");
    assert.ok(fetched.warnings.some((w) => w.includes("不再参照") || w.includes("停止参照")));
    assert.ok(fetched.warnings.some((w) => w.includes("仍然有效")));
    assertEntitiesValid(fetched);
  }

  // Active case 279 is NOT superseded
  assert.equal(spcGuiding.getSupersessionStatus(279).superseded, false);

  // Live override safety test: even if live www.court.gov.cn serves Case 123 HTML, it MUST be marked superseded!
  const mockLiveCase123 = gcHtml
    .replace(/指导性案例279号/g, "指导性案例123号")
    .replace(/490521/g, "123456");
  const spcLiveMock = new CnSpcGuidingCasesAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async () =>
      new Response(mockLiveCase123, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
  });
  const liveCase123 = await spcLiveMock.fetch({
    publisher_identifier: "https://www.court.gov.cn/shenpan/xiangqing/123456.html",
  });
  assert.equal(liveCase123.found, true);
  assert.equal(liveCase123.fixture_backed, false);
  assert.equal(liveCase123.version?.status, "superseded_no_longer_referenced");
  assert.equal(liveCase123.version?.effective_from, "2026-08-15");
  assert.ok(liveCase123.warnings.some((w) => w.includes("仍然有效")));
});

// ---------------------------------------------------------------------------
// 6. Optional Bounded Live Smoke Check (env-gated: RUN_LIVE_CN_PROBES=1)
// ---------------------------------------------------------------------------

test(
  "8. [Optional Live Smoke] Bounded polite live check against CN_MOJ_REGULATIONS (xzfg.moj.gov.cn) & CN_SPC_GUIDING_CASES (www.court.gov.cn)",
  { skip: process.env.RUN_LIVE_CN_PROBES !== "1" },
  async () => {
    const mojLive = new CnMojRegulationsAdapter({
      mode: "live",
      workspaceRoot: WORKSPACE_ROOT,
      timeoutMs: 15_000,
      minRequestIntervalMs: 500,
    });
    const mojHealth = await mojLive.healthCheck();
    assert.equal(mojHealth.status, "healthy", mojHealth.detail);

    const mojFetch = await mojLive.fetch({ publisher_identifier: "1852", anchor: "第一条" });
    assert.equal(mojFetch.found, true);
    assert.equal(mojFetch.fixture_backed, false);
    assert.equal(mojFetch.version?.is_latest_in_history, true);
    assert.equal(mojFetch.fragments[0]?.anchor, "第一条");
    assertEntitiesValid(mojFetch);

    const spcLive = new CnSpcGuidingCasesAdapter({
      mode: "live",
      workspaceRoot: WORKSPACE_ROOT,
      timeoutMs: 15_000,
      minRequestIntervalMs: 500,
    });
    const spcHealth = await spcLive.healthCheck();
    assert.equal(spcHealth.status, "healthy", spcHealth.detail);

    const spcFetch = await spcLive.fetch({
      publisher_identifier: "https://www.court.gov.cn/shenpan/xiangqing/490521.html",
    });
    assert.equal(spcFetch.found, true);
    assert.equal(spcFetch.fixture_backed, false);
    assert.equal(spcFetch.version?.status, "in_force");
    assertEntitiesValid(spcFetch);
  },
);
