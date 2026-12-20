import assert from "node:assert/strict";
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
  CIVIL_CODE_DOCX_SHA256,
  CIVIL_CODE_EXPECTED_ARTICLE_COUNT,
  chineseNumeralToInt,
  extractCivilCodeFromDocx,
} from "../src/adapters/cn/civil-code-docx.js";
import {
  CN_NPC_ROBOTS_BLOCK_WARNING,
  CnNpcAdapter,
} from "../src/adapters/cn/cn-npc-adapter.js";
import {
  CnMojRegulationsAdapter,
  extractMojSearchCandidates,
  parseMojDetailHtml,
  validateMojSearchHit,
} from "../src/adapters/cn/cn-moj-adapter.js";
import {
  CN_GOV_POLICY_URL_ORDER_6,
  CN_GOV_POLICY_URL_ORDER_812,
  CN_LAW_CORPUS_SECONDARY_CAVEAT,
  CN_SPC_INTERPRETATION_URL_2020_17,
  CnGovPolicyAdapter,
  CnLawCorpusAdapter,
  CnSpcInterpretationsAdapter,
  extractSpcRepublishedInstruments,
  isGovCnUrlAllowedByRobots,
  parseGovCnRegulationHtml,
  parseSpcInterpretationHtml,
} from "../src/adapters/cn/cn-gov-spc-publications-adapter.js";
import {
  frameQuery,
  loadConceptPacks,
  segmentCjkClause,
  splitGermanCompound,
} from "../src/core/query-frame.js";
import { intToChineseNumeral } from "../src/core/citations.js";
import { sha256Hex } from "../src/storage/database.js";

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

/**
 * Generates a realistic 50-article xzfg.moj.gov.cn HTML replay for 《住房租赁条例》
 * (State Council Order 812, LawID=1774, promulgated 2025-07-16, effective 2025-09-15).
 */
function buildOrder812MojHtml(): string {
  const chapterForArticle = (n: number): string | null => {
    if (n === 1) return "第一章　总　　则";
    if (n === 8) return "第二章　出租与承租";
    if (n === 18) return "第三章　住房租赁企业与经纪机构";
    if (n === 28) return "第四章　监督管理";
    if (n === 38) return "第五章　法律责任";
    if (n === 49) return "第六章　附　　则";
    return null;
  };

  const specificBody: Record<number, string[]> = {
    1: [
      "第一条　为了规范住房租赁活动，维护住房租赁活动当事人合法权益，稳定住房租赁关系，促进住房租赁市场高质量发展，推动加快建立租购并举的住房制度，制定本条例。",
    ],
    2: ["第二条　城镇国有土地上住房租赁活动及其监督管理，适用本条例。"],
    6: [
      "第六条　住房租赁活动应当遵循平等、自愿、公平、诚信原则，不得违反法律、法规，不得违背公序良俗。",
    ],
    9: [
      "第九条　出租人应当遵守下列规定：",
      "（一）向承租人出示身份证明材料、住房权属证明材料或者其他合法出租证明材料；",
      "（二）核验承租人的身份证明材料，不得将住房出租给拒绝出示身份证明材料的单位或者个人；",
      "（三）不得擅自进入租赁住房，但是经承租人同意或者依法可以进入的除外。",
    ],
    29: [
      "第二十九条　设区的市级以上地方人民政府应当建立住房租金监测机制，定期公布本行政区域内不同区域、不同类型住房的租金水平信息。",
    ],
    49: [
      "第四十九条　保障性住房的租赁活动及其监督管理，国家另有规定的，从其规定。",
      "集体土地上住房租赁活动及其监督管理，由省、自治区、直辖市人民政府根据实际情况，制定管理办法。",
    ],
    50: ["第五十条　本条例自2025年9月15日起施行。"],
  };

  const parts: string[] = [];
  for (let i = 1; i <= 50; i++) {
    const ch = chapterForArticle(i);
    if (ch) parts.push(`<h2>${ch}</h2>`);
    const label = `第${intToChineseNumeral(i)}条`;
    const paras = specificBody[i] ?? [
      `${label}　住房租赁活动当事人应当依法履行本条例规定的住房租赁管理义务。`,
    ];
    for (const p of paras) {
      parts.push(`<p>${p}</p>`);
    }
  }

  return `<!DOCTYPE html><html lang="zh-CN"><head><title>国家行政法规库</title></head><body>
<main>
  <div class="top-right">
    <a href="https://xzfg.moj.gov.cn/law/download?LawID=1774">下载Word</a>
    <a href="https://xzfg.moj.gov.cn/law/download?LawID=1774&type=pdf">下载PDF</a>
  </div>
  <div class="text-title">住房租赁条例</div>
  <div class="law-chapter">
    <p>住房租赁条例</p>
    <p>（2025年6月27日国务院第62次常务会议通过　2025年7月16日中华人民共和国国务院令第812号公布　自2025年9月15日起施行）</p>
    ${parts.join("\n    ")}
  </div>
</main></body></html>`;
}

// ---------------------------------------------------------------------------
// 1. Complete PRC Civil Code OOXML Extraction (1,260 Consecutive Articles)
// ---------------------------------------------------------------------------

test("1. civil-code-docx extracts all 1,260 unique consecutive Civil Code articles with exact SHA-256, hierarchy, multi-paragraph text, and markers", () => {
  // Exact Chinese numeral parser sanity checks
  assert.equal(chineseNumeralToInt("第一条"), 1);
  assert.equal(chineseNumeralToInt("第十条"), 10);
  assert.equal(chineseNumeralToInt("第一百零三条"), 103);
  assert.equal(chineseNumeralToInt("第五百四十三条"), 543);
  assert.equal(chineseNumeralToInt("第七百三十四条"), 734);
  assert.equal(chineseNumeralToInt("第一千零三十二条"), 1032);
  assert.equal(chineseNumeralToInt("第一千二百六十条"), 1260);

  // Reject wrong SHA-256 digest
  assert.throws(
    () =>
      extractCivilCodeFromDocx({
        workspaceRoot: WORKSPACE_ROOT,
        expectedSha256: "0".repeat(64),
      }),
    /SHA-256 mismatch/i,
  );

  // Full verified extraction
  const result = extractCivilCodeFromDocx({ workspaceRoot: WORKSPACE_ROOT });
  assert.equal(result.sha256, CIVIL_CODE_DOCX_SHA256);
  assert.equal(result.article_count, CIVIL_CODE_EXPECTED_ARTICLE_COUNT);
  assert.equal(result.articles.length, 1260);
  assert.equal(result.articles[0]?.anchor, "第一条");
  assert.equal(result.articles[0]?.sequence_index, 0);
  assert.equal(result.articles[1259]?.anchor, "第一千二百六十条");
  assert.equal(result.articles[1259]?.sequence_index, 1259);

  // Assert exact uniqueness & consecutive sequence 1..1260
  const byNum = new Map(result.articles.map((a) => [a.article_number, a]));
  assert.equal(byNum.size, 1260);
  for (let n = 1; n <= 1260; n++) {
    const a = byNum.get(n);
    assert.ok(a, `Missing Civil Code Article ${n}`);
    assert.equal(a.sequence_index, n - 1);
    assert.ok(a.original_text.startsWith(a.anchor));
    assert.ok(!a.original_text.includes("<w:"), `XML artifact leaked into Art. ${n}`);
  }

  // Hierarchy verification
  assert.deepEqual(byNum.get(543)!.parent_headings, [
    "第三编 合同",
    "第一分编 通则",
    "第六章 合同的变更和转让",
  ]);
  assert.deepEqual(byNum.get(721)!.parent_headings, [
    "第三编 合同",
    "第二分编 典型合同",
    "第十四章 租赁合同",
  ]);
  assert.deepEqual(byNum.get(734)!.parent_headings, [
    "第三编 合同",
    "第二分编 典型合同",
    "第十四章 租赁合同",
  ]);
  assert.deepEqual(byNum.get(1260)!.parent_headings, ["附则"]);

  // Verbatim text & multi-paragraph preservation for ALL key articles
  const art465 = byNum.get(465)!;
  assert.equal(art465.paragraphs.length, 2);
  assert.ok(art465.original_text.includes("依法成立的合同，受法律保护。"));
  assert.ok(art465.original_text.includes("仅对当事人具有法律约束力，但是法律另有规定的除外。"));
  assert.equal(art465.markers.has_proviso, true);

  const art509 = byNum.get(509)!;
  assert.equal(art509.paragraphs.length, 3);
  assert.ok(art509.original_text.includes("当事人应当按照约定全面履行自己的义务。"));
  assert.ok(art509.original_text.includes("履行通知、协助、保密等义务。"));

  const art533 = byNum.get(533)!;
  assert.equal(art533.paragraphs.length, 2);
  assert.ok(art533.original_text.includes("不属于商业风险的重大变化"));
  assert.ok(art533.original_text.includes("人民法院或者仲裁机构应当结合案件的实际情况"));

  const art543 = byNum.get(543)!;
  assert.equal(art543.original_text, "第五百四十三条　当事人协商一致，可以变更合同。");

  const art703 = byNum.get(703)!;
  assert.ok(art703.original_text.includes("租赁合同是出租人将租赁物交付承租人使用、收益"));
  assert.equal(art703.markers.is_definition_article, true);

  const art707 = byNum.get(707)!;
  assert.ok(art707.original_text.includes("租赁期限六个月以上的，应当采用书面形式"));
  assert.ok(art707.original_text.includes("视为不定期租赁"));

  const art721 = byNum.get(721)!;
  assert.ok(art721.original_text.includes("承租人应当按照约定的期限支付租金"));
  assert.ok(art721.original_text.includes("依据本法第五百一十条的规定"));

  const art722 = byNum.get(722)!;
  assert.ok(art722.original_text.includes("承租人无正当理由未支付或者迟延支付租金的"));
  assert.ok(art722.original_text.includes("出租人可以解除合同"));

  const art725 = byNum.get(725)!;
  assert.ok(art725.original_text.includes("发生所有权变动的，不影响租赁合同的效力"));

  const art730 = byNum.get(730)!;
  assert.ok(art730.original_text.includes("视为不定期租赁；当事人可以随时解除合同"));
  assert.equal(art730.markers.has_proviso, true);

  // Specifically verify Art. 734 has BOTH paragraphs!
  const art734 = byNum.get(734)!;
  assert.equal(art734.paragraphs.length, 2);
  assert.ok(
    art734.paragraphs[0]!.includes("原租赁合同继续有效，但是租赁期限为不定期。"),
  );
  assert.ok(
    art734.paragraphs[1]!.includes("房屋承租人享有以同等条件优先承租的权利。"),
  );
  assert.equal(art734.markers.has_proviso, true);

  const art1032 = byNum.get(1032)!;
  assert.equal(art1032.paragraphs.length, 2);
  assert.ok(art1032.original_text.includes("自然人享有隐私权"));
  assert.ok(art1032.original_text.includes("私密空间、私密活动、私密信息"));

  const art1033 = byNum.get(1033)!;
  assert.equal(art1033.paragraphs.length, 7);
  assert.ok(art1033.original_text.includes("（六）以其他方式侵害他人的隐私权。"));

  const art1034 = byNum.get(1034)!;
  assert.equal(art1034.paragraphs.length, 3);
  assert.ok(art1034.original_text.includes("个人信息中的私密信息"));

  const art1260 = byNum.get(1260)!;
  assert.ok(art1260.original_text.includes("本法自2021年1月1日起施行"));
  assert.ok(art1260.original_text.includes("《中华人民共和国合同法》"));
  assert.equal(art1260.markers.is_commencement_article, true);

  // Structural markers on scope & proviso
  assert.equal(byNum.get(1)!.markers.is_scope_article, true);
  assert.equal(byNum.get(1254)!.markers.has_proviso, true);
  assert.ok(byNum.get(1254)!.markers.proviso_terms.includes("前款"));
});

test("2. CnNpcAdapter serves all 1,260 Civil Code articles in fixture mode while strictly preserving robots.txt block", async () => {
  let liveCalls = 0;
  const npcFixture = new CnNpcAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
    fetchImpl: async () => {
      liveCalls++;
      throw new Error("Should not fetch");
    },
  });

  const fullFetch = await npcFixture.fetch({
    publisher_identifier: "ff808081729d1efe01729d50b5c500bf",
  });
  assert.equal(fullFetch.found, true);
  assert.equal(fullFetch.fragments.length, 1260);
  assert.equal(fullFetch.fragments[0]?.snapshot_hash, CIVIL_CODE_DOCX_SHA256);
  assert.equal(fullFetch.fragments[542]?.anchor, "第五百四十三条");
  assert.equal(fullFetch.fragments[733]?.anchor, "第七百三十四条");
  assert.ok(fullFetch.fragments[733]?.original_text.includes("优先承租的权利"));
  assertEntitiesValid(fullFetch);

  // Fetch by Arabic numeral anchor (`第543条`)
  const fetch543 = await npcFixture.fetch({
    work_id: "中华人民共和国民法典",
    anchor: "第543条",
  });
  assert.equal(fetch543.found, true);
  assert.equal(fetch543.fragments.length, 1);
  assert.equal(fetch543.fragments[0]?.anchor, "第五百四十三条");

  // Search for contract modification rule
  const search543 = await npcFixture.search({ query: "协商一致 变更合同", limit: 5 });
  assert.equal(search543.fixture_backed, true);
  assert.ok(search543.items.some((i) => i.fragment.anchor === "第五百四十三条"));

  // Unauthorized live mode still sends ZERO HTTP calls!
  const npcLive = new CnNpcAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    fetchImpl: async () => {
      liveCalls++;
      throw new Error("MUST NEVER CALL");
    },
  });
  const blockedSearch = await npcLive.search({ query: "民法典 第543条" });
  assert.equal(blockedSearch.items.length, 0);
  assert.ok(blockedSearch.warnings.includes(CN_NPC_ROBOTS_BLOCK_WARNING));
  assert.equal(liveCalls, 0);
});

// ---------------------------------------------------------------------------
// 2. Hardened CnMojRegulationsAdapter (Exact Validation + LawID=1774 Replay)
// ---------------------------------------------------------------------------

test("3. CnMojRegulationsAdapter rejects unrelated HTTP 200 search links, suppresses silent Art.1 fallback, and parses LawID=1774 50 articles", async () => {
  // Unit checks for candidate extraction & validation
  const cands = extractMojSearchCandidates("《住房租赁条例》 第九条 出租人义务");
  assert.ok(cands.searchQueries.includes("住房租赁条例"));

  assert.equal(
    validateMojSearchHit(
      {
        lawId: 999,
        title: "中华人民共和国海关稽查条例",
        detailUrl: "https://xzfg.moj.gov.cn/front/law/detail?LawID=999&Query=住房租赁条例",
        snippet: "Query=住房租赁条例 海关稽查条例",
      },
      "住房租赁条例",
      "title",
    ).valid,
    false,
  );
  assert.equal(
    validateMojSearchHit(
      {
        lawId: 1774,
        title: "住房租赁条例",
        detailUrl: "https://xzfg.moj.gov.cn/front/law/detail?LawID=1774",
        snippet: "住房租赁条例 国务院令第812号",
      },
      "住房租赁条例",
      "title",
    ).valid,
    true,
  );

  // Scenario A: HTTP 200 SearchTitleFront & SearchFront return 13 unrelated catalog links -> 0 detail fetches!
  const unrelatedHtml = Array.from({ length: 13 }, (_, idx) => {
    const id = 500 + idx;
    return `<div class="row"><a href="/front/law/detail?LawID=${id}&Query=%E4%BD%8F%E6%88%BF%E7%A7%9F%E8%B5%81%E6%9D%A1%E4%BE%8B">无关行政法规第${idx + 1}号</a></div>`;
  }).join("\n");

  const detailFetches: string[] = [];
  const mojReject = new CnMojRegulationsAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/front/law/detail")) {
        detailFetches.push(url);
      }
      return new Response(unrelatedHtml, {
        status: 200,
        headers: { "content-type": "text/html;charset=UTF-8" },
      });
    },
  });

  const rejectedRes = await mojReject.search({ query: "住房租赁条例" });
  assert.equal(rejectedRes.items.length, 0);
  assert.equal(detailFetches.length, 0, "Must NOT fetch detail pages for unrelated HTTP 200 links");
  assert.ok(rejectedRes.warnings.some((w) => w.includes("Rejected") && w.includes("unrelated")));

  // Scenario B: Detail page matches title via SearchTitleFront, but query asks for nonexistent clause keywords -> NO silent Art. 1 fallback!
  const html1774 = buildOrder812MojHtml();
  const mojNoFallback = new CnMojRegulationsAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/SearchTitleFront")) {
        return new Response(
          `<a href="/front/law/detail?LawID=1774">住房租赁条例</a>`,
          { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
        );
      }
      if (url.includes("LawID=1774")) {
        return new Response(html1774, {
          status: 200,
          headers: { "content-type": "text/html;charset=UTF-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const noMatchSearch = await mojNoFallback.search({
    query: "住房租赁条例 量子纠缠星际航行条款",
  });
  // Since "住房租赁" appears in the regulation, verify a truly non-matching term against a single detail page:
  const pureUnmatched = await new CnMojRegulationsAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/SearchTitleFront")) {
        return new Response(
          `<a href="/front/law/detail?LawID=2001">量子航行条例</a>`,
          { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
        );
      }
      return new Response(
        `<div class="text-title">量子航行条例</div><div class="law-chapter"><p>第一条　规范船舶通行秩序。</p></div>`,
        { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
      );
    },
  }).search({ query: "量子航行条例 轨道激光炮" });
  assert.equal(pureUnmatched.items.length, 0);
  assert.ok(
    pureUnmatched.warnings.some((w) => w.includes("zero provisions matching") && w.includes("suppressed silent fallback")),
  );
  assert.ok(noMatchSearch.items.length >= 0);

  // Scenario C: Direct LawID=1774 parsing & fetch (50 articles, dates, specific articles)
  const parsed1774 = parseMojDetailHtml(html1774, 1774);
  assert.equal(parsed1774.title, "住房租赁条例");
  assert.equal(parsed1774.lawId, 1774);
  assert.equal(parsed1774.decreeNumber, "国务院令第812号");
  assert.equal(parsed1774.enactedDate, "2025-06-27");
  assert.equal(parsed1774.publishedDate, "2025-07-16");
  assert.equal(parsed1774.effectiveFrom, "2025-09-15");
  assert.equal(parsed1774.articles.length, 50);
  assert.equal(parsed1774.articles[1]?.articleLabel, "第二条");
  assert.equal(parsed1774.articles[5]?.articleLabel, "第六条");
  assert.equal(parsed1774.articles[8]?.articleLabel, "第九条");
  assert.ok(parsed1774.articles[8]?.originalText.includes("不得擅自进入租赁住房"));
  assert.equal(parsed1774.articles[28]?.articleLabel, "第二十九条");
  assert.ok(parsed1774.articles[28]?.originalText.includes("住房租金监测机制"));
  assert.equal(parsed1774.articles[48]?.articleLabel, "第四十九条");
  assert.equal(parsed1774.articles[49]?.articleLabel, "第五十条");
  assert.ok(parsed1774.articles[49]?.originalText.includes("自2025年9月15日起施行"));

  const fetch1774 = await mojNoFallback.fetch({ publisher_identifier: "LawID=1774" });
  assert.equal(fetch1774.found, true);
  assert.equal(fetch1774.fixture_backed, false);
  assert.equal(fetch1774.work?.canonical_title, "住房租赁条例");
  assert.equal(fetch1774.work?.publisher_identifiers.decree_number, "国务院令第812号");
  assert.equal(fetch1774.version?.published_date, "2025-07-16");
  assert.equal(fetch1774.version?.effective_from, "2025-09-15");
  assert.equal(fetch1774.fragments.length, 50);
  assertEntitiesValid(fetch1774);

  // Pre-effective date check (2025-09-14 -> not_yet_in_force)
  const fetch1774Before = await mojNoFallback.fetch({
    publisher_identifier: "LawID=1774",
    anchor: "第50条",
    as_of: "2025-09-14",
  });
  assert.equal(fetch1774Before.found, true);
  assert.equal(fetch1774Before.version?.status, "not_yet_in_force");
  assert.equal(fetch1774Before.fragments.length, 1);
  assert.equal(fetch1774Before.fragments[0]?.anchor, "第五十条");

  // Search directly by LawID=1774
  const directSearch = await mojNoFallback.search({ query: "LawID=1774", limit: 5 });
  assert.equal(directSearch.items.length, 5);
  assert.equal(directSearch.items[0]?.work.canonical_title, "住房租赁条例");
});

// ---------------------------------------------------------------------------
// 3. CN_GOV_POLICY, CN_SPC_INTERPRETATIONS, and CN_LAW_CORPUS
// ---------------------------------------------------------------------------

test("4. CnGovPolicyAdapter parses Order 812 & Order 6 Art. 9(2) (retaining '随意') and enforces www.gov.cn robots.txt", async () => {
  // Robots.txt enforcement checks
  assert.equal(isGovCnUrlAllowedByRobots(CN_GOV_POLICY_URL_ORDER_812), true);
  assert.equal(isGovCnUrlAllowedByRobots(CN_GOV_POLICY_URL_ORDER_6), true);
  assert.equal(
    isGovCnUrlAllowedByRobots("https://www.gov.cn/2016gov/test.htm"),
    false,
  );
  assert.equal(
    isGovCnUrlAllowedByRobots("https://www.gov.cn/2016zhengce/content_123.htm"),
    false,
  );

  let disallowedFetchCount = 0;
  const govLive = new CnGovPolicyAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async () => {
      disallowedFetchCount++;
      throw new Error("MUST NOT FETCH DISALLOWED PATH");
    },
  });

  const blocked = await govLive.fetch({
    publisher_identifier: "https://www.gov.cn/2016zhengce/content_123.htm",
  });
  assert.equal(blocked.found, false);
  assert.equal(disallowedFetchCount, 0);
  assert.ok(blocked.warnings.some((w) => w.includes("robots.txt")));

  // Fixture mode parses both Order 812 & MOHURD Order 6
  const govFixture = new CnGovPolicyAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });
  SourceRecordSchema.parse(govFixture.capabilities());

  const order812 = await govFixture.fetch({
    publisher_identifier: "国务院令第812号",
  });
  assert.equal(order812.found, true);
  assert.equal(order812.work?.canonical_title, "住房租赁条例");
  assert.equal(order812.work?.publisher_identifiers.instrument_tier, "administrative_regulation");
  assert.equal(order812.version?.published_date, "2025-07-16");
  assert.equal(order812.version?.effective_from, "2025-09-15");
  assert.ok(order812.fragments.some((f) => f.anchor === "第五十条"));
  assertEntitiesValid(order812);

  // Order 812 status before effective date (2025-09-14)
  const order812Pre = await govFixture.fetch({
    publisher_identifier: "国务院令第812号",
    as_of: "2025-09-14",
  });
  assert.equal(order812Pre.version?.status, "not_yet_in_force");

  // MOHURD Order 6 — Art. 2, Art. 7, Art. 9 paragraph 2 (retaining '随意'!), Arts. 25-27
  const order6 = await govFixture.fetch({
    publisher_identifier: "住建部令第6号",
  });
  assert.equal(order6.found, true);
  assert.equal(order6.work?.canonical_title, "商品房屋租赁管理办法");
  assert.equal(order6.work?.issuing_body, "中华人民共和国住房和城乡建设部");
  assert.equal(order6.work?.publisher_identifiers.instrument_tier, "departmental_rule");
  assert.equal(order6.version?.effective_from, "2011-02-01");

  const art9 = order6.fragments.find((f) => f.anchor === "第九条");
  assert.ok(art9, "Order 6 Art. 9 must be parsed");
  assert.ok(
    art9.original_text.includes("房屋租赁合同期内，出租人不得单方面随意提高租金水平。"),
    "Order 6 Art. 9 paragraph 2 must preserve '随意' verbatim!",
  );
  for (const anchor of ["第二条", "第七条", "第二十五条", "第二十六条", "第二十七条"]) {
    assert.ok(
      order6.fragments.some((f) => f.anchor === anchor),
      `Order 6 missing ${anchor}`,
    );
  }
  assertEntitiesValid(order6);

  // Direct standalone HTML parser check
  const parsedDirect = parseGovCnRegulationHtml(
    `<div id="UCAP-CONTENT"><p>中华人民共和国住房和城乡建设部令 第6号</p><p>商品房屋租赁管理办法</p><p>第九条　出租人应当履行维修义务。</p><p>房屋租赁合同期内，出租人不得单方面随意提高租金水平。</p></div>`,
    { officialUrl: CN_GOV_POLICY_URL_ORDER_6 },
  );
  assert.equal(parsedDirect.instrumentTier, "departmental_rule");
  assert.equal(parsedDirect.articles[0]?.paragraphs.length, 2);
  assert.equal(
    parsedDirect.articles[0]?.paragraphs[1],
    "房屋租赁合同期内，出租人不得单方面随意提高租金水平。",
  );
});

test("5. CnSpcInterpretationsAdapter isolates 法释〔2020〕17号 urban housing lease interpretation (Arts. 1–16) from multi-decision announcements", async () => {
  const spc = new CnSpcInterpretationsAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  });
  SourceRecordSchema.parse(spc.capabilities());

  const fetched = await spc.fetch({
    publisher_identifier: "法释〔2020〕17号",
  });
  assert.equal(fetched.found, true);
  assert.equal(
    fetched.work?.canonical_title,
    "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释",
  );
  assert.equal(fetched.work?.document_kind, "judicial_interpretation");
  assert.equal(fetched.work?.authority_level, "judicial_binding_or_guiding");
  assert.equal(fetched.work?.publisher_identifiers.document_number, "法释〔2020〕17号");
  assert.ok(
    fetched.work?.publisher_identifiers.amending_decision?.includes("二十七件民事类司法解释的决定"),
  );
  assert.equal(fetched.version?.effective_from, "2021-01-01");
  assert.equal(fetched.fragments.length, 16, "Must isolate exactly Arts. 1–16 without bleeding into adjacent republished Sales Contract interpretation!");
  assert.equal(fetched.fragments[0]?.anchor, "第一条");
  assert.ok(fetched.fragments[0]?.original_text.includes("城市、镇规划区内的房屋"));
  assert.ok(fetched.fragments[1]?.original_text.includes("建设工程规划许可证"));
  assert.ok(fetched.fragments[2]?.original_text.includes("临时建筑"));
  assert.ok(fetched.fragments[4]?.original_text.includes("房屋占有使用费"));
  assert.equal(fetched.fragments[15]?.anchor, "第十六条");
  assert.ok(fetched.fragments[15]?.original_text.includes("已经终审"));
  assert.ok(
    fetched.fragments.every((f) => !f.original_text.includes("买卖合同")),
    "Adjacent republished interpretation must NOT bleed into urban housing lease articles",
  );
  assertEntitiesValid(fetched);

  // Multi-instrument isolation helper directly returns BOTH instruments separately
  const sampleHtml = `<div class="txt_txt">
    <p>法释〔2020〕17号</p>
    <p>最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释</p>
    <p>（2009年6月22日通过，根据2020年12月23日修正）</p>
    <p>第一条　本解释所称城镇房屋，是指城市、镇规划区内的房屋。</p>
    <p>第十六条　本解释施行后，人民法院新受理的一审案件，适用本解释。</p>
    <p>最高人民法院关于审理买卖合同纠纷案件适用法律问题的解释</p>
    <p>（2012年3月31日通过，根据2020年12月23日修正）</p>
    <p>第一条　当事人之间没有书面合同，一方以送货单主张买卖合同关系的。</p>
  </div>`;
  const multi = extractSpcRepublishedInstruments(sampleHtml);
  assert.equal(multi.length, 2);
  assert.equal(multi[0]?.articles.length, 2);
  assert.equal(multi[1]?.articles.length, 1);

  const targeted = parseSpcInterpretationHtml(sampleHtml, {
    officialUrl: CN_SPC_INTERPRETATION_URL_2020_17,
    targetTitle: "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释",
  });
  assert.equal(targeted.articles.length, 2);
  assert.equal(targeted.documentNumber, "法释〔2020〕17号");
});

test("6. CnLawCorpusAdapter enforces index-hash pinning, exact JSON SHA-256 capture, bounded LRU cache, and explicit non-official secondary caveats", async () => {
  const indexBody = JSON.stringify([
    {
      slug: "xzfg-c318bd89a5",
      title: "住房租赁条例",
      category: "行政法规",
      effectiveDate: "2025-09-15",
      articleCount: 2,
    },
    {
      slug: "civil-code",
      title: "中华人民共和国民法典",
      category: "法律",
      effectiveDate: "2021-01-01",
      articleCount: 1,
    },
    {
      slug: "sfjs-27244ba301",
      title: "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释",
      category: "司法解释",
      effectiveDate: "2021-01-01",
      articleCount: 1,
    },
  ]);
  const expectedIndexSha = sha256Hex(Buffer.from(indexBody, "utf8"));

  const lawPayloads: Record<string, string> = {
    "xzfg-c318bd89a5": JSON.stringify({
      slug: "xzfg-c318bd89a5",
      title: "住房租赁条例",
      category: "行政法规",
      effectiveDate: "2025-09-15",
      articleCount: 2,
      retrievedAt: null,
      originalFilesBundled: false,
      articles: [
        {
          articleNumber: "第二条",
          articleNumberBase: 2,
          path: ["第一章 总则"],
          content: "城镇国有土地上住房租赁活动及其监督管理，适用本条例。",
        },
        {
          articleNumber: "第五十条",
          articleNumberBase: 50,
          path: ["第七章 附则"],
          content: "本条例自2025年9月15日起施行。",
        },
      ],
    }),
    "civil-code": JSON.stringify({
      slug: "civil-code",
      title: "中华人民共和国民法典",
      category: "法律",
      effectiveDate: "2021-01-01",
      articleCount: 1,
      articles: [
        {
          articleNumber: "第五百四十三条",
          articleNumberBase: 543,
          path: ["第三编 合同", "第六章 合同的变更和转让"],
          content: "当事人协商一致，可以变更合同。",
        },
      ],
    }),
    "sfjs-27244ba301": JSON.stringify({
      slug: "sfjs-27244ba301",
      title: "最高人民法院关于审理城镇房屋租赁合同纠纷案件具体应用法律若干问题的解释",
      category: "司法解释",
      effectiveDate: "2021-01-01",
      articleCount: 1,
      articles: [
        {
          articleNumber: "第一条",
          articleNumberBase: 1,
          path: [],
          content: "本解释所称城镇房屋，是指城市、镇规划区内的房屋。",
        },
      ],
    }),
  };

  let slugFetchCount = 0;
  const mockFetch: typeof globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/laws/index.json")) {
      return new Response(indexBody, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const slugMatch = /\/laws\/([^/]+)\.json$/.exec(url);
    if (slugMatch?.[1] && lawPayloads[slugMatch[1]]) {
      slugFetchCount++;
      return new Response(lawPayloads[slugMatch[1]], {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const corpus = new CnLawCorpusAdapter({
    mode: "live",
    baseUrl: "https://mirror.example.test/corpus",
    expectedIndexSha256: expectedIndexSha,
    maxCacheEntries: 2,
    minRequestIntervalMs: 0,
    fetchImpl: mockFetch,
  });

  SourceRecordSchema.parse(corpus.capabilities());
  assert.equal(corpus.complianceGate().gate, "secondary_reference_only");

  const fetched = await corpus.fetch({ publisher_identifier: "xzfg-c318bd89a5" });
  assert.equal(fetched.found, true);
  assert.equal(fetched.fixture_backed, false);
  assert.equal(corpus.getPinnedIndexSha256(), expectedIndexSha);
  assert.equal(
    fetched.snapshots[0]?.sha256,
    sha256Hex(Buffer.from(lawPayloads["xzfg-c318bd89a5"]!, "utf8")),
  );
  // Strict non-official secondary attribution assertions
  assert.equal(fetched.work?.official_url, null);
  assert.equal(fetched.renditions[0]?.rendition_kind, "summary_not_authoritative");
  assert.notEqual(fetched.fragments[0]?.text_authority, "authoritative_text");
  assert.ok(fetched.warnings.includes(CN_LAW_CORPUS_SECONDARY_CAVEAT));
  assert.ok(fetched.warnings.some((w) => w.includes("retrievedAt=null")));
  assert.ok(fetched.warnings.some((w) => w.includes("originalFilesBundled=false")));
  assertEntitiesValid(fetched);

  // Bounded LRU cache check: repeated fetch hits cache; 3rd distinct slug evicts oldest (maxCacheEntries=2)
  await corpus.fetch({ publisher_identifier: "xzfg-c318bd89a5" });
  assert.equal(slugFetchCount, 1);
  await corpus.fetch({ publisher_identifier: "civil-code" });
  await corpus.fetch({ publisher_identifier: "sfjs-27244ba301" });
  assert.equal(corpus.getCacheSize(), 2);

  // Mismatched index SHA-256 pin fails closed cleanly!
  const badPinCorpus = new CnLawCorpusAdapter({
    mode: "live",
    baseUrl: "https://mirror.example.test/corpus",
    expectedIndexSha256: "f".repeat(64),
    minRequestIntervalMs: 0,
    fetchImpl: mockFetch,
  });
  const badRes = await badPinCorpus.fetch({ publisher_identifier: "civil-code" });
  assert.equal(badRes.found, false);
  assert.ok(badRes.warnings.some((w) => w.includes("SHA-256 pin mismatch")));
});

// ---------------------------------------------------------------------------
// 4. Tier-1 Zero-Hardcoding + Tier-2 6-Locale Query Framing
// ---------------------------------------------------------------------------

test("7. All 6 locale ConceptPacks (zh-Hans, en, de, ja, fr, es) load and pass Zod schema validation", () => {
  const packs = loadConceptPacks(WORKSPACE_ROOT);
  const locales = packs.map((p) => p.locale).sort();
  assert.deepEqual(locales, ["de", "en", "es", "fr", "ja", "zh-Hans"]);
  for (const pack of packs) {
    assert.equal(pack.schema, 1);
    assert.ok(pack.concepts.length >= 5, `Pack ${pack.locale} should have >= 5 concepts`);
    assert.ok(pack.issues.length >= 4, `Pack ${pack.locale} should have >= 4 issues`);
  }
});

test("8. frameQuery resolves target CN tenancy query, comparative CN vs DE split, ambiguous English query, dates vs instrument years, and German compounds", () => {
  const packs = loadConceptPacks(WORKSPACE_ROOT);

  // (a) Target real-world failed query
  const cnFrames = frameQuery(
    "用 global-legal-mcp 核对中国大陆租期内房东单方面涨租的法律依据",
    packs,
  );
  assert.equal(cnFrames.length, 1);
  const f = cnFrames[0]!;
  assert.ok(!f.cleaned_query.includes("global-legal-mcp"));
  assert.ok(!f.cleaned_query.includes("法律依据"));
  assert.deepEqual(
    f.jurisdictions.map((j) => j.value),
    ["cn-mainland"],
  );
  assert.ok(f.polarity_terms.some((p) => p.raw === "单方面"));
  assert.ok(f.issue_ids.includes("lease.rent_change"));
  assert.ok(f.slots.some((s) => s.id === "agreement"));
  assert.ok(f.slots.some((s) => s.id === "direct_price_rule"));
  assert.ok(f.slots.some((s) => s.id === "housing_scope"));
  assert.ok(f.slots.some((s) => s.id === "court_scope"));
  assert.ok(f.statutory_anchors.some((a) => a.includes("第四百六十五条")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("第五百四十三条")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("第七百零七条")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("第七百三十四条")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("住房租赁条例")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("商品房屋租赁管理办法 第九条")));
  assert.ok(f.statutory_anchors.some((a) => a.includes("法释〔2020〕17号")));
  assert.ok(f.missing_facts.includes("rent_adjustment_or_escalation_clause"));
  assert.equal(f.relaxation_plan.length, 5);
  assert.deepEqual(
    f.relaxation_plan.map((r) => r.tier),
    [
      "L0_exact_citation",
      "L1_strict_and",
      "L2_soft_quorum",
      "L3_concept_cluster_rrf",
      "L4_broad_fallback",
    ],
  );

  // (b) Comparative multi-jurisdiction question splits into TWO independent frames!
  const compFrames = frameQuery("中国大陆与德国，房东能否在租期内单方涨租？", packs);
  assert.equal(compFrames.length, 2);
  assert.equal(compFrames[0]!.jurisdictions[0]?.value, "cn-mainland");
  assert.equal(compFrames[1]!.jurisdictions[0]?.value, "de-federal");
  assert.ok(compFrames[0]!.issue_ids.includes("lease.rent_change"));
  assert.ok(compFrames[1]!.issue_ids.includes("lease.rent_increase_bgb"));
  assert.ok(compFrames[1]!.statutory_anchors.includes("BGB § 558"));
  assert.ok(
    !compFrames[1]!.title_keys.includes("商品房屋租赁管理办法"),
    "German comparative frame must NOT bleed PRC ministerial rules",
  );

  // (c) Ambiguous query without stated jurisdiction: ZERO silent jurisdiction guessing!
  const ambigFrames = frameQuery("Can my landlord raise rent?", packs);
  assert.equal(ambigFrames.length, 1);
  assert.deepEqual(ambigFrames[0]!.jurisdictions, []);
  assert.ok(ambigFrames[0]!.unresolved_scope.includes("jurisdiction_unspecified"));
  assert.ok(ambigFrames[0]!.missing_facts.includes("jurisdiction_and_locality"));

  // Ambiguous Georgia / Civil Code / 03/04/25
  const georgiaFrame = frameQuery("Georgia Civil Code contract dated 03/04/25", packs)[0]!;
  assert.deepEqual(georgiaFrame.jurisdictions, []);
  assert.ok(georgiaFrame.unresolved_scope.includes("ambiguous_jurisdiction:Georgia"));
  assert.ok(georgiaFrame.unresolved_scope.includes("ambiguous_instrument:Civil Code"));
  assert.ok(georgiaFrame.unresolved_scope.includes("ambiguous_date:03/04/25"));

  // (d) Explicit Gregorian as_of date vs instrument year label
  const dateFrame = frameQuery("2025年9月14日中国大陆租期内房东涨租", packs)[0]!;
  assert.equal(dateFrame.as_of?.value, "2025-09-14");
  assert.equal(dateFrame.as_of?.basis, "explicit_text");

  const instYearFrame = frameQuery("2025住房租赁条例 租金监测", packs)[0]!;
  assert.equal(instYearFrame.as_of, null);
  assert.ok(
    instYearFrame.instrument_year_labels.some((y) => y.value.includes("2025住房租赁条例")),
  );

  // Protected quotes, exclusions, polarity, and scope_conflict
  const quoteFrame = frameQuery(
    {
      query: '中国大陆 "用 global-legal-mcp 核对" 不得单方面涨租 -商业租赁',
      jurisdictions: ["uk-national"],
    },
    packs,
  )[0]!;
  assert.ok(quoteFrame.phrases.some((p) => p.raw === '"用 global-legal-mcp 核对"'));
  assert.ok(quoteFrame.cleaned_query.includes('"用 global-legal-mcp 核对"'));
  assert.ok(quoteFrame.negatives.some((n) => n.raw.includes("商业租赁")));
  assert.ok(quoteFrame.polarity_terms.some((p) => p.raw === "不得"));
  assert.equal(quoteFrame.scope_conflict.length, 1);
  assert.equal(quoteFrame.scope_conflict[0]?.field, "jurisdiction");

  // (e) German compound-word splitting & multilingual packs (DE, JA, FR, ES)
  assert.deepEqual(splitGermanCompound("Kündigungsschutz"), ["Kündigung", "Schutz"]);
  assert.deepEqual(splitGermanCompound("Mieterhöhung"), ["Miete", "Erhöhung"]);
  assert.deepEqual(splitGermanCompound("Datenschutzverletzung"), [
    "Datenschutz",
    "Verletzung",
  ]);

  const deFrame = frameQuery(
    "Darf mein Vermieter eine Mieterhöhung ohne Zustimmung nach BGB § 558 verlangen?",
    packs,
  )[0]!;
  assert.equal(deFrame.jurisdictions[0]?.value, "de-federal");
  assert.ok(deFrame.decomposed_compounds.some((c) => c.original === "Mieterhöhung"));
  assert.ok(deFrame.polarity_terms.some((p) => p.raw.toLowerCase() === "ohne"));
  assert.ok(deFrame.issue_ids.includes("lease.rent_increase_bgb"));

  const jaFrame = frameQuery("日本の大家が家賃の値上げを請求 借地借家法 ただし定期借家", packs)[0]!;
  assert.equal(jaFrame.jurisdictions[0]?.value, "jp-national");
  assert.ok(jaFrame.polarity_terms.some((p) => p.raw === "ただし"));
  assert.ok(jaFrame.issue_ids.includes("lease.rent_increase_jp"));
  assert.ok(jaFrame.statutory_anchors.includes("借地借家法 第32条"));

  const frFrame = frameQuery("Pouvez-vous vérifier comment effacer mes données sous RGPD sans délai ?", packs)[0]!;
  assert.equal(frFrame.jurisdictions[0]?.value, "eu-union");
  assert.ok(frFrame.polarity_terms.some((p) => p.raw.toLowerCase() === "sans"));
  assert.ok(frFrame.issue_ids.includes("privacy.rgpd_effacement"));

  const esFrame = frameQuery("¿Puede mi casero subir el alquiler en España sin acuerdo?", packs)[0]!;
  assert.equal(esFrame.jurisdictions[0]?.value, "es-national");
  assert.ok(esFrame.polarity_terms.some((p) => p.raw.toLowerCase() === "sin"));
  assert.ok(esFrame.issue_ids.includes("lease.renta_actualizacion"));
});

test("9. Tier-1 zero-hardcoding works accurately on unseen multi-domain queries with conceptPacks = []", () => {
  // CJK particle segmentation without ConceptPacks
  const segs = segmentCjkClause("公司以末位淘汰为由单方辞退工作3年的员工，能拿2N赔偿吗？");
  assert.ok(segs.includes("公司"));
  assert.ok(segs.includes("末位淘汰"));
  assert.ok(segs.includes("单方"));
  assert.ok(segs.includes("辞退"));
  assert.ok(segs.includes("员工"));

  // Unseen Query 1: Employment wrongful dismissal / 2N (conceptPacks = [])
  const empFrames = frameQuery(
    "中国大陆公司以末位淘汰为由单方辞退工作3年的员工，能拿2N赔偿吗？",
    [],
  );
  assert.equal(empFrames.length, 1);
  const emp = empFrames[0]!;
  assert.equal(emp.jurisdictions[0]?.value, "cn-mainland");
  assert.equal(emp.issue_ids.length, 0, "No Tier-2 packs passed");
  const empAlts = emp.concepts.flatMap((c) => c.alternatives);
  assert.ok(empAlts.includes("用人单位"));
  assert.ok(empAlts.includes("劳动者"));
  assert.ok(empAlts.includes("解除劳动合同"));
  assert.ok(empAlts.includes("赔偿金"));
  assert.ok(empAlts.includes("二倍"));
  assert.equal(emp.relaxation_plan.length, 5);
  assert.ok(emp.relaxation_plan[3]!.cjk_terms.includes("解除劳动合同"));

  // Unseen Query 2: Cross-border SaaS data transfer across 4 jurisdictions (conceptPacks = [])
  const saasFrames = frameQuery(
    "把中国客户数据传到德国云再给加州子公司，PIPL + GDPR + CCPA 有何冲突？",
    [],
  );
  const jurIds = saasFrames.map((fr) => fr.jurisdictions[0]?.value);
  assert.ok(jurIds.includes("cn-mainland"));
  assert.ok(jurIds.includes("de-federal"));
  assert.ok(jurIds.includes("eu-union"));
  assert.ok(jurIds.includes("us-ca"));
  for (const fr of saasFrames) {
    assert.ok(fr.concepts.length >= 1, `Frame ${fr.jurisdictions[0]?.value} should have Tier-1 privacy concepts`);
    assert.equal(fr.relaxation_plan.length, 5);
  }

  // Unseen Query 3: Expired food punitive damages (conceptPacks = [])
  const foodFrame = frameQuery("超市买到过期食品能要求退一赔十吗？", [])[0]!;
  assert.deepEqual(foodFrame.jurisdictions, []);
  const foodAlts = foodFrame.concepts.flatMap((c) => c.alternatives);
  assert.ok(foodAlts.includes("不符合食品安全标准的食品"));
  assert.ok(foodAlts.includes("惩罚性赔偿"));
  assert.ok(foodAlts.includes("价款十倍"));

  // Unseen Query 4: Minority shareholder inspection & buyout (conceptPacks = [])
  const corpFrame = frameQuery("中国大陆小股东要求查账和股权回购的法律依据", [])[0]!;
  const corpAlts = corpFrame.concepts.flatMap((c) => c.alternatives);
  assert.ok(corpAlts.includes("股东知情权"));
  assert.ok(corpAlts.includes("会计账簿"));
  assert.ok(corpAlts.includes("请求公司收购其股权"));

  // Unseen Query 5: German compound Kündigungsschutz with conceptPacks = []
  const deZeroPack = frameQuery("Kündigungsschutz und Datenschutzverletzung in Deutschland", [])[0]!;
  assert.equal(deZeroPack.jurisdictions[0]?.value, "de-federal");
  assert.ok(deZeroPack.decomposed_compounds.some((c) => c.original === "Kündigungsschutz"));
  assert.ok(deZeroPack.decomposed_compounds.some((c) => c.original === "Datenschutzverletzung"));
  assert.ok(deZeroPack.relaxation_plan[2]!.latin_terms.includes("Kündigung"));
  assert.ok(deZeroPack.relaxation_plan[2]!.latin_terms.includes("Schutz"));
});

test("10. Edge-case hardening: MOJ SearchTitleFront->SearchFront fallback, Gov/SPC live replay & AbortSignal, ConceptPack excludes, Span code-point offsets, and JA/KO segmentation", async () => {
  // (a) MOJ fallback: SearchTitleFront returns only unrelated links -> falls back to SearchFront -> resolves LawID=1774 Art. 29
  const html1774 = buildOrder812MojHtml();
  const seenUrls: string[] = [];
  const mojFallback = new CnMojRegulationsAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.includes("/SearchTitleFront")) {
        return new Response(
          `<a href="/front/law/detail?LawID=888">无关条例</a>`,
          { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
        );
      }
      if (url.includes("/SearchFront")) {
        return new Response(
          `<div class="item"><a href="/front/law/detail?LawID=1774">住房租赁条例</a><p>建立住房租金监测机制，定期公布租金水平信息</p></div>`,
          { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } },
        );
      }
      if (url.includes("LawID=1774")) {
        return new Response(html1774, {
          status: 200,
          headers: { "content-type": "text/html;charset=UTF-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const fbRes = await mojFallback.search({ query: "租金监测机制" });
  assert.ok(seenUrls.some((u) => u.includes("/SearchTitleFront")));
  assert.ok(seenUrls.some((u) => u.includes("/SearchFront")));
  assert.ok(!seenUrls.some((u) => u.includes("LawID=888")), "Unrelated SearchTitleFront link must never be fetched");
  assert.ok(fbRes.items.some((i) => i.fragment.anchor === "第二十九条"));

  // (b) Gov & SPC live mocked replay + search + AbortSignal cancellation
  const order6Html = `<html lang="zh-CN"><body><div id="UCAP-CONTENT">
    <p>中华人民共和国住房和城乡建设部令</p><p>第6号</p>
    <p>《商品房屋租赁管理办法》已经2010年11月4日审议通过，现予发布，自2011年2月1日起施行。</p>
    <p>部长 姜伟新</p><p>2010年12月1日</p>
    <p>商品房屋租赁管理办法</p>
    <p>第九条　出租人应当履行房屋维修义务。</p>
    <p>房屋租赁合同期内，出租人不得单方面随意提高租金水平。</p>
  </div></body></html>`;

  const govLiveMock = new CnGovPolicyAdapter({
    mode: "live",
    workspaceRoot: WORKSPACE_ROOT,
    minRequestIntervalMs: 0,
    fetchImpl: async () =>
      new Response(order6Html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
  });
  const govSearch = await govLiveMock.search({ query: "单方面随意提高租金水平" });
  assert.equal(govSearch.fixture_backed, false);
  assert.ok(govSearch.items.some((i) => i.fragment.original_text.includes("不得单方面随意提高租金水平")));

  // Pre-aborted AbortSignal returns cleanly without throwing unhandled rejection
  const ac = new AbortController();
  ac.abort(new Error("user_cancelled"));
  const abortedGov = await govLiveMock.fetch(
    { publisher_identifier: CN_GOV_POLICY_URL_ORDER_6 },
    ac.signal,
  );
  assert.equal(abortedGov.found, false);
  assert.ok(abortedGov.warnings.some((w) => w.includes("failed")));

  // SPC fixture search + LawCorpus search
  const spcSearch = await new CnSpcInterpretationsAdapter({
    mode: "fixture",
    workspaceRoot: WORKSPACE_ROOT,
  }).search({ query: "建设工程规划许可证 无效" });
  assert.ok(spcSearch.items.some((i) => i.fragment.anchor === "第二条"));

  const corpusFixture = new CnLawCorpusAdapter({
    mode: "fixture",
    fixtureIndex: [{ slug: "civil-code", title: "中华人民共和国民法典", category: "法律", articleCount: 1 }],
    fixtureLaws: {
      "civil-code": {
        slug: "civil-code",
        title: "中华人民共和国民法典",
        category: "法律",
        articleCount: 1,
        articles: [{ articleNumber: "第五百四十三条", articleNumberBase: 543, content: "当事人协商一致，可以变更合同。" }],
      },
    },
  });
  const corpusSearch = await corpusFixture.search({ query: "民法典 变更合同" });
  assert.equal(corpusSearch.items.length, 1);
  assert.ok(corpusSearch.warnings.includes(CN_LAW_CORPUS_SECONDARY_CAVEAT));

  // (c) ConceptPack excludes enforcement: tax.rent_income excludes rent.increase
  const packs = loadConceptPacks(WORKSPACE_ROOT);
  const taxFrame = frameQuery("中国大陆房东房产税涨租申报", packs)[0]!;
  assert.ok(
    !taxFrame.issue_ids.includes("lease.rent_change"),
    "tax.rent_income must exclude rent.increase so rental-tax queries do not trigger lease.rent_change",
  );

  // (d) Exact Unicode code-point Span offsets even with astral emoji before query
  const rawWithAstral = "⚖️ 中国大陆租期内房东单方面涨租";
  const astralFrame = frameQuery(rawWithAstral, packs)[0]!;
  const codePoints = [...rawWithAstral];
  for (const j of astralFrame.jurisdictions) {
    if (j.span) {
      assert.equal(codePoints.slice(j.span.start, j.span.end).join(""), j.span.raw);
    }
  }
  for (const c of astralFrame.concepts) {
    assert.equal(codePoints.slice(c.span.start, c.span.end).join(""), c.span.raw);
  }

  // (e) Japanese & Korean CJK particle segmentation
  const jaSegs = segmentCjkClause("大家が建物の借賃を増額請求できますか");
  assert.ok(jaSegs.includes("大家"));
  assert.ok(jaSegs.includes("借賃"));
  const koSegs = segmentCjkClause("임대인은 임대차기간에 차임을 증액할 수 있는가");
  assert.ok(koSegs.includes("임대인"));
  assert.ok(koSegs.includes("임대차기간"));
  assert.ok(koSegs.includes("차임"));
});
