import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import {
  AcquisitionSnapshotSchema,
  FragmentSchema,
  SourceRecordSchema,
} from "../src/contracts/index.js";
import {
  ChFedlexAdapter,
  parseFedlexActSparql,
  parseFedlexAknArticles,
  resolveChActTarget,
} from "../src/adapters/global/ch-fedlex-adapter.js";
import {
  DeGiiAdapter,
  extractGiiNormByAnchor,
  parseDeGiiXml,
} from "../src/adapters/global/de-gii-adapter.js";
import {
  EU_OFFICIAL_LANGUAGES,
  EuEurlexCellarAdapter,
  describeEntryIntoForceVsApplication,
  extractCellarArticle,
  isEuOfficialLanguage,
} from "../src/adapters/global/eu-eurlex-cellar-adapter.js";
import {
  JpEgovAdapter,
  parseJpArticleAnchor,
  resolveJpLawIdentifier,
} from "../src/adapters/global/jp-egov-adapter.js";
import {
  UkLegislationAdapter,
  describeUkTerritorialExtent,
  parseUkClmlXml,
  parseUkFetchTarget,
  planUkAtomSearch,
} from "../src/adapters/global/uk-legislation-adapter.js";
import {
  ECFR_EDITORIAL_CAVEAT,
  EcfrComplianceError,
  UsEcfrAdapter,
  assertEcfrUrlAllowed,
  extractEcfrBulkSection,
  parseEcfrSearchResponse,
} from "../src/adapters/global/us-ecfr-adapter.js";

// ---------------------------------------------------------------------------
// Pure-Node minimal ZIP builder (stored / deflate) for DE_GII xml.zip testing
// ---------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeSingleFileZip(filename: string, content: string): Buffer {
  const nameBuf = Buffer.from(filename, "utf8");
  const rawBuf = Buffer.from(content, "utf8");
  const compBuf = zlib.deflateRawSync(rawBuf);
  const checksum = crc32(rawBuf);

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(8, 8); // deflate
  lfh.writeUInt32LE(checksum, 14);
  lfh.writeUInt32LE(compBuf.length, 18);
  lfh.writeUInt32LE(rawBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + compBuf.length;
  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0, 8);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(checksum, 16);
  cdh.writeUInt32LE(compBuf.length, 20);
  cdh.writeUInt32LE(rawBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, compBuf, cdh, eocd]);
}

// ===========================================================================
// 1. US_ECFR — Search API, Bulk XML DIV8 Extraction, Compliance & Caveats
// ===========================================================================

const MOCK_ECFR_SEARCH_JSON = JSON.stringify({
  results: [
    {
      starts_on: "2013-03-26",
      ends_on: null,
      type: "Section",
      hierarchy: {
        title: "45",
        part: "164",
        subpart: "E",
        section: "164.520",
      },
      headings: {
        title: "Public Welfare",
        part: "SECURITY AND PRIVACY",
        subpart: "Privacy of Individually Identifiable Health Information",
        section: "Notice of privacy practices for protected health information.",
      },
      full_text_excerpt:
        "Except as provided by paragraph (a)(2) or (3), an individual has a right to adequate <strong>notice</strong> of the uses and disclosures of protected health information.",
      score: 9.8,
      reserved: false,
      removed: false,
    },
  ],
  meta: { current_page: 1, total_count: 1, total_pages: 1 },
});

const MOCK_ECFR_BULK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ECFR>
<AMDDATE>Dec 19, 2026</AMDDATE>
<DIV1 N="45" TYPE="TITLE">
<HEAD>Title 45—Public Welfare</HEAD>
<DIV5 N="164" TYPE="PART">
<HEAD>PART 164—SECURITY AND PRIVACY</HEAD>
<DIV6 N="E" TYPE="SUBPART">
<HEAD>Subpart E—Privacy of Individually Identifiable Health Information</HEAD>
<DIV8 N="164.520" TYPE="SECTION">
<HEAD>§ 164.520   Notice of privacy practices for protected health information.</HEAD>
<P>(a) <I>Standard: notice of privacy practices</I>—(1) <I>Right to notice.</I> Except as provided by paragraph (a)(2) or (3) of this section, an individual has a right to adequate notice of the uses and disclosures of protected health information that may be made by the covered entity, and of the individual's rights and the covered entity's legal duties with respect to protected health information.</P>
<P>(2) <I>Exception for group health plans.</I> (i) An individual enrolled in a group health plan has a right to notice:</P>
<P>(A) From the group health plan, if, and to the extent that, such an individual does not receive health benefits under the group health plan through an insurance contract with a health insurance issuer or HMO; or</P>
<P>(B) From the health insurance issuer or HMO with respect to the group health plan through which such individuals receive their health benefits under the group health plan.</P>
<P>(3) <I>Exception for inmates.</I> An inmate does not have a right to notice under this section, and the requirements of this section do not apply to a correctional institution that is a covered entity.</P>
<P>(b) <I>Implementation specifications: Content of notice</I>—(1) <I>Required elements.</I> The covered entity must provide a notice that is written in plain language and that contains the elements required by this paragraph.</P>
<CITA>[65 FR 82802, Dec. 28, 2000, as amended at 78 FR 5701, Jan. 25, 2013]</CITA>
</DIV8>
</DIV6>
</DIV5>
</DIV1>
</ECFR>`;

test("US_ECFR: capabilities, mocked /api/search/v1/results, GovInfo bulk DIV8 extraction, compliance rejection & editorial/sectoral caveats", async () => {
  const fixtureAdapter = new UsEcfrAdapter({ mode: "fixture" });
  const cap = fixtureAdapter.capabilities();
  assert.doesNotThrow(() => SourceRecordSchema.parse(cap));
  assert.equal(cap.source_id, "US_ECFR");
  assert.equal(cap.jurisdiction_id, "us-federal");
  assert.equal(cap.lifecycle_status, "live_probe_passed");
  assert.equal(cap.operational_ingestion_gate, "permitted_open");

  // 1) Compliance rejection of robots.txt-disallowed ecfr.gov paths
  assert.throws(
    () => assertEcfrUrlAllowed("https://www.ecfr.gov/api/renderer/v1/content/enhanced/2026-01-01/title-45"),
    EcfrComplianceError,
  );
  assert.throws(
    () => assertEcfrUrlAllowed("https://www.ecfr.gov/api/versioner/v1/full/2026-01-01/title-45.xml"),
    EcfrComplianceError,
  );
  assert.throws(
    () => assertEcfrUrlAllowed("/api/renderer/v1/content/enhanced/current/title-45"),
    EcfrComplianceError,
  );
  assert.throws(
    () => assertEcfrUrlAllowed("/api/versioner/v1/full/2026-01-01/title-45.xml"),
    EcfrComplianceError,
  );

  // Search excerpt JSON MUST be rejected if passed as bulk section XML
  assert.throws(
    () => extractEcfrBulkSection(MOCK_ECFR_SEARCH_JSON, 45, "164.520"),
    EcfrComplianceError,
  );

  // 2) Direct parser checks
  const parsedSearch = parseEcfrSearchResponse(MOCK_ECFR_SEARCH_JSON);
  assert.equal(parsedSearch.hits.length, 1);
  assert.equal(parsedSearch.hits[0]?.title, "45");
  assert.equal(parsedSearch.hits[0]?.part, "164");
  assert.equal(parsedSearch.hits[0]?.section, "164.520");

  const parsedSection = extractEcfrBulkSection(MOCK_ECFR_BULK_XML, 45, "164.520");
  assert.ok(parsedSection);
  assert.equal(parsedSection.title, "45");
  assert.equal(parsedSection.part, "164");
  assert.equal(parsedSection.section, "164.520");
  assert.equal(parsedSection.paragraphs.length, 6);
  assert.match(parsedSection.heading, /164\.520/);
  assert.deepEqual(parsedSection.paragraphs[2]?.labelPath, ["a", "2", "i", "A"]);
  assert.deepEqual(parsedSection.paragraphs[4]?.labelPath, ["a", "3"]);
  assert.deepEqual(parsedSection.paragraphs[5]?.labelPath, ["b", "1"]);
  assert.equal(parsedSection.sourceCitations.length, 1);

  // 3) Mocked live search + bulk XML fetch + compliance refusal inside fetch()
  const seenUrls: string[] = [];
  const liveEcfr = new UsEcfrAdapter({
    mode: "live",
    fetchFn: async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith("https://www.ecfr.gov/api/search/v1/results")) {
        return new Response(MOCK_ECFR_SEARCH_JSON, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://www.govinfo.gov/bulkdata/ECFR/title-45/ECFR-title45.xml") {
        return new Response(MOCK_ECFR_BULK_XML, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  // Forbidden paths passed into fetch() MUST throw EcfrComplianceError without making network requests
  await assert.rejects(
    () =>
      liveEcfr.fetch({
        publisher_identifier: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-45",
      }),
    EcfrComplianceError,
  );
  await assert.rejects(
    () =>
      liveEcfr.fetch({
        publisher_identifier: "/api/versioner/v1/full/2026-01-01/title-45.xml",
      }),
    EcfrComplianceError,
  );
  assert.equal(seenUrls.length, 0);

  // Search hits MUST be labeled publisher_summary (never authoritative_text)
  const searchRes = await liveEcfr.search({
    query: "45 CFR Part 164 notice of privacy practices",
    limit: 5,
  });
  assert.equal(searchRes.fixture_backed, false);
  assert.equal(searchRes.items.length, 1);
  assert.match(seenUrls[0]!, /\/api\/search\/v1\/results\?/);
  assert.match(seenUrls[0]!, /hierarchy%5Btitle%5D=45/);
  assert.match(seenUrls[0]!, /hierarchy%5Bpart%5D=164/);
  assert.equal(searchRes.items[0]?.fragment.text_authority, "publisher_summary");
  assert.ok(searchRes.warnings.some((w) => /sectoral/i.test(w) && /HIPAA/i.test(w)));

  // Full section fetch from GovInfo bulk XML MUST be authoritative_text with editorial + sectoral caveats
  const fetchRes = await liveEcfr.fetch({ publisher_identifier: "45 CFR 164.520" });
  assert.equal(fetchRes.found, true);
  assert.equal(fetchRes.fixture_backed, false);
  assert.equal(fetchRes.fragments.length, 6);
  assert.equal(fetchRes.snapshots.length, 1);
  assert.doesNotThrow(() => AcquisitionSnapshotSchema.parse(fetchRes.snapshots[0]));
  for (const frag of fetchRes.fragments) {
    assert.doesNotThrow(() => FragmentSchema.parse(frag));
    assert.equal(frag.text_authority, "authoritative_text");
    assert.equal(frag.snapshot_hash, fetchRes.snapshots[0]!.sha256);
  }
  assert.equal(fetchRes.work?.publisher_identifiers.editorial_status, "unofficial_editorial_compilation");
  assert.match(fetchRes.work?.publisher_identifiers.official_legal_edition ?? "", /Annual GPO/i);
  assert.ok(fetchRes.warnings.includes(ECFR_EDITORIAL_CAVEAT));
  assert.ok(
    fetchRes.warnings.some(
      (w) =>
        /HIPAA covered entities/i.test(w) &&
        /NOT a general US federal comprehensive privacy law/i.test(w) &&
        /16 CFR Part 314/i.test(w) &&
        /16 CFR Part 312/i.test(w),
    ),
  );

  // Offline deterministic fixture mode for 45 CFR § 164.520
  const fixSearch = await fixtureAdapter.search({ query: "45 CFR 164 notice" });
  assert.equal(fixSearch.fixture_backed, true);
  assert.equal(fixSearch.items.length, 1);
  assert.equal(fixSearch.items[0]?.fragment.text_authority, "publisher_summary");

  const fixFetch = await fixtureAdapter.fetch({
    publisher_identifier: "45 CFR 164.520",
    anchor: "(a)(3)",
  });
  assert.equal(fixFetch.found, true);
  assert.equal(fixFetch.fixture_backed, true);
  assert.equal(fixFetch.fragments.length, 1);
  assert.equal(fixFetch.fragments[0]?.anchor, "section-164.520-a-3");
  assert.match(fixFetch.fragments[0]?.original_text ?? "", /Exception for inmates/i);
});

// ===========================================================================
// 2. EU_EURLEX_CELLAR — >4,000-char GDPR Art. 17(1)-(3), Art. 99, 24 Languages, Per-Fragment Hash
// ===========================================================================

function buildSyntheticGdprXhtml(lang: "en" | "fr" | "es"): string {
  // Expand subparagraph text cleanly so Article 17 exceeds 4,500 chars and tests zero truncation.
  const longElaboration =
    "including where the controller has made the personal data public and is obliged pursuant to paragraph 1 to erase the personal data, taking account of available technology and the cost of implementation, to take reasonable steps, including technical measures, to inform controllers which are processing the personal data that the data subject has requested the erasure by such controllers of any links to, or copy or replication of, those personal data across all archival, operational, backup, and federated processing systems. ".repeat(
      6,
    );

  if (lang === "fr") {
    return `<?xml version="1.0" encoding="UTF-8"?><html><body>
      <p class="ti-art">Article 17</p>
      <p class="sti-art">Droit à l'effacement («droit à l'oubli»)</p>
      <p class="normal">1. La personne concernée a le droit d'obtenir du responsable du traitement l'effacement, dans les meilleurs délais, de données à caractère personnel la concernant.</p>
      <p class="normal">3. Les paragraphes 1 et 2 ne s'appliquent pas dans la mesure où ce traitement est nécessaire: (a) à l'exercice du droit à la liberté d'expression et d'information.</p>
      <p class="ti-art">Article 99</p>
      <p class="sti-art">Entrée en vigueur et application</p>
      <p class="normal">1. Le présent règlement entre en vigueur le vingtième jour suivant celui de sa publication au Journal officiel de l'Union européenne.</p>
      <p class="normal">2. Il est applicable à partir du 25 mai 2018.</p>
    </body></html>`;
  }

  if (lang === "es") {
    return `<?xml version="1.0" encoding="UTF-8"?><html><body>
      <p class="ti-art">Artículo 17</p>
      <p class="sti-art">Derecho de supresión («el derecho al olvido»)</p>
      <p class="normal">1. El interesado tendrá derecho a obtener sin dilación indebida del responsable del tratamiento la supresión de los datos personales que le conciernan.</p>
      <p class="normal">3. Los apartados 1 y 2 no se aplicarán cuando el tratamiento sea necesario: (a) para ejercer el derecho a la libertad de expresión e información.</p>
      <p class="ti-art">Artículo 99</p>
      <p class="sti-art">Entrada en vigor y aplicación</p>
      <p class="normal">1. El presente Reglamento entrará en vigor a los veinte días de su publicación en el Diario Oficial de la Unión Europea.</p>
      <p class="normal">2. Será aplicable a partir del 25 de mayo de 2018.</p>
    </body></html>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?><html><body>
    <p class="ti-art">Article 17</p>
    <p class="sti-art">Right to erasure ('right to be forgotten')</p>
    <p class="normal">1. The data subject shall have the right to obtain from the controller the erasure of personal data concerning him or her without undue delay and the controller shall have the obligation to erase personal data without undue delay where one of the following grounds applies:</p>
    <table>
      <tr><td><p class="normal">(a)</p></td><td><p class="normal">the personal data are no longer necessary in relation to the purposes for which they were collected or otherwise processed; ${longElaboration}</p></td></tr>
      <tr><td><p class="normal">(b)</p></td><td><p class="normal">the data subject withdraws consent on which the processing is based according to point (a) of Article 6(1), or point (a) of Article 9(2), and where there is no other legal ground for the processing;</p></td></tr>
      <tr><td><p class="normal">(c)</p></td><td><p class="normal">the data subject objects to the processing pursuant to Article 21(1) and there are no overriding legitimate grounds for the processing;</p></td></tr>
      <tr><td><p class="normal">(d)</p></td><td><p class="normal">the personal data have been unlawfully processed;</p></td></tr>
      <tr><td><p class="normal">(e)</p></td><td><p class="normal">the personal data have to be erased for compliance with a legal obligation in Union or Member State law to which the controller is subject;</p></td></tr>
      <tr><td><p class="normal">(f)</p></td><td><p class="normal">the personal data have been collected in relation to the offer of information society services referred to in Article 8(1).</p></td></tr>
    </table>
    <p class="normal">2. Where the controller has made the personal data public and is obliged pursuant to paragraph 1 to erase the personal data, the controller, taking account of available technology and the cost of implementation, shall take reasonable steps, including technical measures, to inform controllers which are processing the personal data that the data subject has requested the erasure by such controllers of any links to, or copy or replication of, those personal data. ${longElaboration}</p>
    <p class="normal">3. Paragraphs 1 and 2 shall not apply to the extent that processing is necessary:</p>
    <table>
      <tr><td><p class="normal">(a)</p></td><td><p class="normal">for exercising the right of freedom of expression and information;</p></td></tr>
      <tr><td><p class="normal">(b)</p></td><td><p class="normal">for compliance with a legal obligation which requires processing by Union or Member State law to which the controller is subject or for the performance of a task carried out in the public interest or in the exercise of official authority vested in the controller;</p></td></tr>
      <tr><td><p class="normal">(c)</p></td><td><p class="normal">for reasons of public interest in the area of public health in accordance with points (h) and (i) of Article 9(2) as well as Article 9(3);</p></td></tr>
      <tr><td><p class="normal">(d)</p></td><td><p class="normal">for archiving purposes in the public interest, scientific or historical research purposes or statistical purposes in accordance with Article 89(1) in so far as the right referred to in paragraph 1 is likely to render impossible or seriously impair the achievement of the objectives of that processing; or</p></td></tr>
      <tr><td><p class="normal">(e)</p></td><td><p class="normal">for the establishment, exercise or defence of legal claims.</p></td></tr>
    </table>
    <p class="ti-art">Article 99</p>
    <p class="sti-art">Entry into force and application</p>
    <p class="normal">1. This Regulation shall enter into force on the twentieth day following that of its publication in the Official Journal of the European Union.</p>
    <p class="normal">2. It shall apply from 25 May 2018.</p>
  </body></html>`;
}

const MOCK_CELLAR_META_JSON = JSON.stringify({
  results: {
    bindings: [
      {
        work: { type: "uri", value: "http://publications.europa.eu/resource/cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1" },
        celex: { type: "literal", value: "32016R0679" },
        eli: { type: "literal", value: "http://data.europa.eu/eli/reg/2016/679/oj" },
        dateDoc: { type: "literal", value: "2016-04-27" },
        dateForce: { type: "literal", value: "2016-05-24" },
      },
      {
        work: { type: "uri", value: "http://publications.europa.eu/resource/cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1" },
        celex: { type: "literal", value: "32016R0679" },
        eli: { type: "literal", value: "http://data.europa.eu/eli/reg/2016/679/oj" },
        dateDoc: { type: "literal", value: "2016-04-27" },
        dateForce: { type: "literal", value: "2018-05-25" },
      },
    ],
  },
});

const MOCK_CELLAR_LANGS_JSON = JSON.stringify({
  results: {
    bindings: [
      {
        expr: { type: "uri", value: "http://publications.europa.eu/resource/cellar/3e485e15.0006" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/ENG" },
        title: { type: "literal", value: "Regulation (EU) 2016/679 (General Data Protection Regulation)" },
      },
      {
        expr: { type: "uri", value: "http://publications.europa.eu/resource/cellar/3e485e15.0009" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/FRA" },
        title: { type: "literal", value: "Règlement (UE) 2016/679 (RGPD)" },
      },
      {
        expr: { type: "uri", value: "http://publications.europa.eu/resource/cellar/3e485e15.0017" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/SPA" },
        title: { type: "literal", value: "Reglamento (UE) 2016/679 (RGPD)" },
      },
    ],
  },
});

test("EU_EURLEX_CELLAR: extracts >4,000-char GDPR Art. 17(1)-(3) without truncation, marks all 24 official languages original_authoritative, distinguishes Art. 99 dates & binds per-fragment receipt hashes", async () => {
  assert.equal(EU_OFFICIAL_LANGUAGES.length, 24);
  for (const code of ["en", "fr", "es", "de", "it", "pl", "ga", "mt", "hr", "sv"]) {
    assert.equal(isEuOfficialLanguage(code), true, `Expected ${code} to be official EU language`);
  }

  // Direct extractor check on >4,000-char Article 17
  const enXhtml = buildSyntheticGdprXhtml("en");
  const art17 = extractCellarArticle(enXhtml, 17);
  assert.ok(art17);
  assert.ok(art17.text.length > 4000, `Expected Art. 17 > 4000 chars, got ${art17.text.length}`);
  assert.equal(art17.paragraphs.length, 3);
  assert.equal(art17.paragraphs[0]?.points.length, 6); // (a)-(f)
  assert.equal(art17.paragraphs[2]?.points.length, 5); // (a)-(e)
  assert.match(art17.text, /establishment, exercise or defence of legal claims/i);

  const art99 = extractCellarArticle(enXhtml, 99);
  assert.ok(art99);
  const temporalNote = describeEntryIntoForceVsApplication(art99, {
    dateForceValues: ["2016-05-24", "2018-05-25"],
  });
  assert.ok(temporalNote);
  assert.match(temporalNote, /2016-05-24/);
  assert.match(temporalNote, /2018-05-25/);
  assert.match(temporalNote, /Entry into force is NOT the date from which the act applies/);

  const seenAcceptLangs: string[] = [];
  const eu = new EuEurlexCellarAdapter({
    mode: "live",
    fetchFn: async (input, init) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      if (url.includes("sparql")) {
        const body = url.includes("expression_uses_language")
          ? MOCK_CELLAR_LANGS_JSON
          : MOCK_CELLAR_META_JSON;
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/sparql-results+json" },
        });
      }
      const acceptLang = (hdrs["Accept-Language"] ?? "eng").toLowerCase();
      seenAcceptLangs.push(acceptLang);
      const html =
        acceptLang === "fra"
          ? buildSyntheticGdprXhtml("fr")
          : acceptLang === "spa"
            ? buildSyntheticGdprXhtml("es")
            : enXhtml;
      return new Response(html, {
        status: 200,
        headers: { "content-type": "application/xhtml+xml; charset=utf-8" },
      });
    },
  });

  // Live fetch of GDPR Art. 17: zero truncation + exact XHTML receipt hash binding
  const fetchEn = await eu.fetch({
    publisher_identifier: "32016R0679",
    language: "en",
    anchor: "Article 17",
  });
  assert.equal(fetchEn.found, true);
  assert.equal(fetchEn.fixture_backed, false);
  assert.equal(fetchEn.fragments.length, 1);
  assert.equal(fetchEn.fragments[0]?.anchor, "art_17");
  assert.ok(fetchEn.fragments[0]!.original_text.length > 4000);
  assert.match(fetchEn.fragments[0]!.original_text, /establishment, exercise or defence of legal claims/i);

  const xhtmlSnapEn = fetchEn.snapshots.find((s) => s.content_type.includes("xhtml"));
  assert.ok(xhtmlSnapEn);
  assert.notEqual(xhtmlSnapEn.sha256, fetchEn.snapshots[0]!.sha256); // distinct from SPARQL metadata receipt
  assert.equal(fetchEn.fragments[0]?.snapshot_hash, xhtmlSnapEn.sha256);
  assert.ok(
    fetchEn.warnings.some((w) => w.includes("2016-05-24") && w.includes("2018-05-25")),
    fetchEn.warnings.join(" | "),
  );

  // FR and ES renditions MUST both be original_authoritative and bind to their own XHTML snapshots
  const fetchFr = await eu.fetch({
    publisher_identifier: "32016R0679",
    language: "fr",
    anchor: "Article 17",
  });
  assert.equal(fetchFr.found, true);
  assert.equal(fetchFr.renditions[0]?.language, "fr");
  assert.equal(fetchFr.renditions[0]?.rendition_kind, "original_authoritative");
  const xhtmlSnapFr = fetchFr.snapshots.find((s) => s.content_type.includes("xhtml"));
  assert.ok(xhtmlSnapFr);
  assert.equal(fetchFr.fragments[0]?.snapshot_hash, xhtmlSnapFr.sha256);
  assert.notEqual(xhtmlSnapFr.sha256, xhtmlSnapEn.sha256);

  const fetchEs = await eu.fetch({
    publisher_identifier: "32016R0679",
    language: "es",
    anchor: "Article 17",
  });
  assert.equal(fetchEs.found, true);
  assert.equal(fetchEs.renditions[0]?.language, "es");
  assert.equal(fetchEs.renditions[0]?.rendition_kind, "original_authoritative");
  const xhtmlSnapEs = fetchEs.snapshots.find((s) => s.content_type.includes("xhtml"));
  assert.ok(xhtmlSnapEs);
  assert.equal(fetchEs.fragments[0]?.snapshot_hash, xhtmlSnapEs.sha256);
  assert.deepEqual(seenAcceptLangs, ["eng", "fra", "spa"]);

  // Live search MUST bind every fragment's snapshot_hash to its OWN snapshot (not snapshots[0])
  const liveSearch = await eu.search({ query: "32016R0679", languages: ["fr", "es"] });
  assert.equal(liveSearch.fixture_backed, false);
  assert.equal(liveSearch.items.length, 2);
  for (const item of liveSearch.items) {
    assert.equal(item.rendition.rendition_kind, "original_authoritative");
    assert.equal(item.fragment.snapshot_hash, item.snapshot.sha256);
  }

  // Missing anchor returns found: false
  const missingArt = await eu.fetch({
    publisher_identifier: "32016R0679",
    language: "en",
    anchor: "Article 999",
  });
  assert.equal(missingArt.found, false);
  assert.equal(missingArt.fragments.length, 0);
});

// ===========================================================================
// 3. DE_GII — >600-norm XML (§ 558), Missing Anchor (§ 99999), Historical as_of
// ===========================================================================

function buildSyntheticBgbXml(totalNorms: number): string {
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<dokumente builddate="20260506174650" doknr="BJNR001950896">`,
    `<norm builddate="20260506174650" doknr="BJNR001950896"><metadaten><jurabk>BGB</jurabk><ausfertigung-datum>1896-08-18</ausfertigung-datum><langue>Bürgerliches Gesetzbuch</langue><standangabe><standkommentar>Neugefasst durch Bek. v. 2.1.2002 I 42</standkommentar></standangabe></metadaten></norm>`,
  ];
  for (let i = 1; i <= totalNorms; i++) {
    // Mirror real BGB numbering where inserted lettered sections (e.g. § 241a, § 312a..k)
    // push §§ 557–558b past norm index 660 without colliding on § 558.
    let enbez = i <= 556 ? `§ ${i}` : `§ 312_${i}`;
    let titel = `Vorschrift ${i}`;
    let body = `(1) Allgemeiner Regelungsinhalt zu Vorschrift ${i}.`;
    if (i === 668) {
      enbez = "§ 557";
      titel = "Mieterhöhungen nach Vereinbarung oder Gesetz";
      body = "(1) Während des Mietverhältnisses können die Parteien eine Erhöhung der Miete vereinbaren.";
    } else if (i === 669) {
      enbez = "§ 558";
      titel = "Mieterhöhung bis zur ortsüblichen Vergleichsmiete";
      body =
        "(1) Der Vermieter kann die Zustimmung zu einer Erhöhung der Miete bis zur ortsüblichen Vergleichsmiete verlangen, wenn die Miete in dem Zeitpunkt, zu dem die Erhöhung eintreten soll, seit 15 Monaten unverändert ist. (3) Bei Erhöhungen nach Absatz 1 darf sich die Miete innerhalb von drei Jahren nicht um mehr als 20 vom Hundert erhöhen (Kappungsgrenze).";
    } else if (i === 670) {
      enbez = "§ 558a";
      titel = "Form und Begründung der Mieterhöhung";
      body = "(1) Das Mieterhöhungsverlangen nach § 558 ist dem Mieter in Textform zu erklären und zu begründen.";
    } else if (i === 671) {
      enbez = "§ 558b";
      titel = "Zustimmung zur Mieterhöhung";
      body = "(1) Soweit der Mieter der Mieterhöhung zustimmt, schuldet er die erhöhte Miete mit Beginn des dritten Kalendermonats nach dem Zugang des Erhöhungsverlangens.";
    }
    const doknr = `BJNR001950896BJNE${String(i).padStart(6, "0")}000`;
    parts.push(
      `<norm builddate="20260506174650" doknr="${doknr}"><metadaten><jurabk>BGB</jurabk><enbez>${enbez}</enbez><titel format="XML">${titel}</titel></metadaten><textdaten><text format="XML"><Content><P>${body}</P></Content></text></textdaten></norm>`,
    );
  }
  parts.push("</dokumente>");
  return parts.join("\n");
}

test("DE_GII: locates § 558 beyond index 600 (no 250-norm cap), returns found=false for § 99999 & surfaces current_only / unsupported_history for as_of=2010-01-01", async () => {
  const bgbXml = buildSyntheticBgbXml(680);

  // Direct parser & extractor checks beyond norm #250
  const parsedStatute = parseDeGiiXml(bgbXml);
  assert.equal(parsedStatute.norms.length, 680);

  const norm558 = extractGiiNormByAnchor(bgbXml, "§ 558");
  assert.ok(norm558);
  assert.ok(norm558.sequenceIndex > 600, `Expected sequenceIndex > 600, got ${norm558.sequenceIndex}`);
  assert.equal(norm558.anchor, "§ 558");
  assert.match(norm558.text, /ortsüblichen Vergleichsmiete/);
  assert.match(norm558.text, /Kappungsgrenze/);

  assert.ok(extractGiiNormByAnchor(bgbXml, "§558a"));
  assert.ok(extractGiiNormByAnchor(bgbXml, "§ 558b"));
  assert.equal(extractGiiNormByAnchor(bgbXml, "§ 99999"), null);

  // Live fetch over a real deflated xml.zip archive containing 680 norms
  const bgbZip = makeSingleFileZip("BJNR001950896.xml", bgbXml);
  const deLive = new DeGiiAdapter({
    mode: "live",
    fetchFn: async (input) => {
      assert.equal(String(input), "https://www.gesetze-im-internet.de/bgb/xml.zip");
      return new Response(new Uint8Array(bgbZip), {
        status: 200,
        headers: { "content-type": "application/zip" },
      });
    },
  });

  const found558 = await deLive.fetch({
    publisher_identifier: "bgb",
    anchor: "§ 558",
    as_of: "2010-01-01",
  });
  assert.equal(found558.found, true);
  assert.equal(found558.fixture_backed, false);
  assert.equal(found558.fragments.length, 1);
  assert.equal(found558.fragments[0]?.anchor, "§ 558");
  assert.match(found558.fragments[0]?.original_text ?? "", /Kappungsgrenze/);
  assert.equal(found558.version?.history_mode, "current_only");
  assert.ok(
    found558.warnings.some((w) => /current_only/i.test(w) && /unsupported_history/i.test(w)),
    found558.warnings.join(" | "),
  );

  // Missing anchor § 99999 MUST return found: false & empty fragments (NEVER unrelated prefix norms!)
  const missingLive = await deLive.fetch({ publisher_identifier: "bgb", anchor: "§ 99999" });
  assert.equal(missingLive.found, false);
  assert.equal(missingLive.fragments.length, 0);
  assert.ok(missingLive.warnings.some((w) => /99999/.test(w)));

  const deFixture = new DeGiiAdapter({ mode: "fixture" });
  const missingFixture = await deFixture.fetch({ publisher_identifier: "gg", anchor: "§ 99999" });
  assert.equal(missingFixture.found, false);
  assert.equal(missingFixture.fragments.length, 0);
});

// ===========================================================================
// 4. UK_LEGISLATION — ERA 1996 s.94(2), RestrictExtent="E+W+S", UnappliedEffect
// ===========================================================================

const MOCK_ERA1996_S94_CLML = `<?xml version="1.0" encoding="utf-8"?>
<Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation"
  DocumentURI="http://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01"
  IdURI="http://www.legislation.gov.uk/id/ukpga/1996/18/section/94"
  RestrictExtent="E+W+S+N.I." RestrictStartDate="1996-08-22">
  <ukm:Metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
    <dc:identifier>http://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01</dc:identifier>
    <dc:title>Employment Rights Act 1996</dc:title>
    <dct:valid>2024-01-01</dct:valid>
    <ukm:PrimaryMetadata>
      <ukm:DocumentClassification>
        <ukm:DocumentCategory Value="primary"/>
        <ukm:DocumentMainType Value="UnitedKingdomPublicGeneralAct"/>
        <ukm:DocumentStatus Value="revised"/>
      </ukm:DocumentClassification>
      <ukm:Year Value="1996"/>
      <ukm:Number Value="18"/>
      <ukm:EnactmentDate Date="1996-05-22"/>
      <ukm:UnappliedEffects>
        <ukm:UnappliedEffect EffectId="key-era-unapplied-1" Type="amended" AffectingYear="2025" AffectedProvisions="s. 94"/>
        <ukm:UnappliedEffect EffectId="key-era-unapplied-2" Type="modified" AffectingYear="2026" AffectedProvisions="s. 94(2)"/>
      </ukm:UnappliedEffects>
    </ukm:PrimaryMetadata>
  </ukm:Metadata>
  <Primary>
    <Body RestrictExtent="E+W+S">
      <Part id="part-X" RestrictExtent="E+W+S">
        <P1group RestrictExtent="E+W+S">
          <Title>The right.</Title>
          <P1 id="section-94" RestrictExtent="E+W+S">
            <Pnumber>94</Pnumber>
            <P1para>
              <P2 id="section-94-1">
                <Pnumber>1</Pnumber>
                <P2para><Text>An employee has the right not to be unfairly dismissed by his employer.</Text></P2para>
              </P2>
              <P2 id="section-94-2">
                <Pnumber>2</Pnumber>
                <P2para><Text>Subsection (1) has effect subject to the following provisions of this Part (in particular sections 108 to 110) and to the provisions of the Trade Union and Labour Relations (Consolidation) Act 1992.</Text></P2para>
              </P2>
            </P1para>
          </P1>
        </P1group>
      </Part>
    </Body>
  </Primary>
</Legislation>`;

test("UK_LEGISLATION: routes ERA 1996 ukpga/1996/18/section/94 & s.94(2), preserves provision RestrictExtent='E+W+S' (excluding N.I.) & ukm:UnappliedEffect caveats", async () => {
  // Exact section routing in planUkAtomSearch and parseUkFetchTarget
  assert.deepEqual(planUkAtomSearch("ukpga/1996/18/section/94"), [
    {
      url: "https://www.legislation.gov.uk/ukpga/1996/data.feed?number=18",
      scope: "identifier",
      identifier: "ukpga/1996/18",
    },
  ]);
  assert.equal(
    planUkAtomSearch("Employment Rights Act 1996 s.94(2)")[0]?.url,
    "https://www.legislation.gov.uk/ukpga/1996/data.feed?title=Employment%20Rights%20Act",
  );

  const target = parseUkFetchTarget("ukpga/1996/18/section/94", "s.94(2)", "2024-01-01");
  assert.equal(target.liveUrl, "https://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01/data.xml");
  assert.equal(target.subsectionAnchor, "section-94-2");

  // Direct CLML parsing checks
  const parsed = parseUkClmlXml(MOCK_ERA1996_S94_CLML);
  assert.equal(parsed.restrictExtent, "E+W+S");
  assert.equal(parsed.unappliedEffectsCount, 2);
  assert.equal(parsed.versionVariant, "point_in_time");
  assert.equal(parsed.pointInTimeDate, "2024-01-01");

  const extent = describeUkTerritorialExtent("E+W+S");
  assert.ok(extent);
  assert.equal(extent.excludesNorthernIreland, true);
  assert.match(extent.note, /Northern Ireland \(N\.I\.\)/);

  // Live fetch routing ERA 1996 s.94(2)
  const seenUrls: string[] = [];
  const ukLive = new UkLegislationAdapter({
    mode: "live",
    fetchFn: async (input) => {
      seenUrls.push(String(input));
      return new Response(MOCK_ERA1996_S94_CLML, {
        status: 200,
        headers: { "content-type": "application/xml" },
      });
    },
  });

  const res = await ukLive.fetch({
    publisher_identifier: "ukpga/1996/18/section/94",
    anchor: "s.94(2)",
    as_of: "2024-01-01",
  });
  assert.equal(res.found, true);
  assert.equal(res.fixture_backed, false);
  assert.equal(seenUrls[0], "https://www.legislation.gov.uk/ukpga/1996/18/section/94/2024-01-01/data.xml");
  assert.equal(res.fragments.length, 1);
  assert.equal(res.fragments[0]?.anchor, "section-94-2");
  assert.match(res.fragments[0]?.original_text ?? "", /sections 108 to 110/);
  assert.equal(res.work?.publisher_identifiers.restrict_extent, "E+W+S");
  assert.equal(res.work?.publisher_identifiers.unapplied_effects_count, "2");
  assert.ok(
    res.warnings.some((w) => /E\+W\+S/.test(w) && /Northern Ireland/i.test(w)),
    res.warnings.join(" | "),
  );
  assert.ok(
    res.warnings.some((w) => /2 ukm:UnappliedEffect/i.test(w)),
    res.warnings.join(" | "),
  );

  // Fixture mode MUST NOT silently return DPA 2018 for ERA 1996
  const ukFixture = new UkLegislationAdapter({ mode: "fixture" });
  const notInFixture = await ukFixture.fetch({ publisher_identifier: "ukpga/1996/18/section/94" });
  assert.equal(notInFixture.found, false);
  assert.equal(notInFixture.fragments.length, 0);
});

// ===========================================================================
// 5. JP_EGOV — 403AC0000000090 Art. 32 & Art. 38 Revision-Aware Extraction & Unknown ID Honesty
// ===========================================================================

const MOCK_JP_LEASE_REVISIONS = JSON.stringify({
  law_info: {
    law_type: "Act",
    law_id: "403AC0000000090",
    law_num: "平成三年法律第九十号",
    promulgation_date: "1991-10-04",
  },
  revisions: [
    {
      law_revision_id: "403AC0000000090_20220518_503AC0000000037",
      law_type: "Act",
      law_title: "借地借家法",
      amendment_promulgate_date: "2021-05-19",
      amendment_enforcement_date: "2022-05-18",
      amendment_law_id: "503AC0000000037",
      amendment_law_num: "令和三年法律第三十七号",
      repeal_status: "None",
      current_revision_status: "CurrentEnforced",
    },
    {
      law_revision_id: "403AC0000000090_20200401_429AC0000000044",
      law_type: "Act",
      law_title: "借地借家法",
      amendment_promulgate_date: "2017-06-02",
      amendment_enforcement_date: "2020-04-01",
      amendment_law_id: "429AC0000000044",
      amendment_law_num: "平成二十九年法律第四十四号",
      repeal_status: "None",
      current_revision_status: "PreviousEnforced",
    },
  ],
});

function makeLeaseLawData(revision: "pre2022" | "post2022"): string {
  const isPost = revision === "post2022";
  const revId = isPost
    ? "403AC0000000090_20220518_503AC0000000037"
    : "403AC0000000090_20200401_429AC0000000044";
  const art38Paragraphs = isPost
    ? [
        {
          tag: "Paragraph",
          attr: { Num: "1" },
          children: [
            { tag: "ParagraphNum", children: [] },
            { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["期間の定めがある建物の賃貸借をする場合においては、公正証書による等書面によって契約をするときに限り、契約の更新がないこととする旨を定めることができる。"] }] },
          ],
        },
        {
          tag: "Paragraph",
          attr: { Num: "7" },
          children: [
            { tag: "ParagraphNum", children: ["７"] },
            { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["（令和四年施行後第７項）居住の用に供する建物の賃貸借において、やむを得ない事情により生活の本拠として使用することが困難となったときは、建物の賃借人は解約の申入れをすることができる。"] }] },
          ],
        },
        {
          tag: "Paragraph",
          attr: { Num: "9" },
          children: [
            { tag: "ParagraphNum", children: ["９"] },
            { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["（令和四年施行後第９項）前項の規定にかかわらず、借賃の改定に係る特約がある場合には、その定めるところによる。"] }] },
          ],
        },
      ]
    : [
        {
          tag: "Paragraph",
          attr: { Num: "1" },
          children: [
            { tag: "ParagraphNum", children: [] },
            { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["期間の定めがある建物の賃貸借をする場合においては、公正証書による等書面によって契約をするときに限り、契約の更新がないこととする旨を定めることができる。"] }] },
          ],
        },
        {
          tag: "Paragraph",
          attr: { Num: "7" },
          children: [
            { tag: "ParagraphNum", children: ["７"] },
            { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["（令和四年改正前第７項）前項の規定にかかわらず、借賃の改定に係る特約がある場合には、その定めるところによる。"] }] },
          ],
        },
      ];

  return JSON.stringify({
    law_info: {
      law_type: "Act",
      law_id: "403AC0000000090",
      law_num: "平成三年法律第九十号",
      promulgation_date: "1991-10-04",
    },
    revision_info: {
      law_revision_id: revId,
      law_type: "Act",
      law_title: "借地借家法",
      amendment_enforcement_date: isPost ? "2022-05-18" : "2020-04-01",
      repeal_status: "None",
      current_revision_status: isPost ? "CurrentEnforced" : "PreviousEnforced",
    },
    law_full_text: {
      tag: "Law",
      children: [
        {
          tag: "LawBody",
          children: [
            {
              tag: "MainProvision",
              children: [
                {
                  tag: "Article",
                  attr: { Num: "32" },
                  children: [
                    { tag: "ArticleCaption", children: ["（借賃増減請求権）"] },
                    { tag: "ArticleTitle", children: ["第三十二条"] },
                    {
                      tag: "Paragraph",
                      attr: { Num: "1" },
                      children: [
                        { tag: "ParagraphNum", children: [] },
                        {
                          tag: "ParagraphSentence",
                          children: [
                            {
                              tag: "Sentence",
                              children: [
                                "建物の借賃が、土地若しくは建物に対する租税その他の負担の増減により不相当となったときは、契約の条件にかかわらず、当事者は、将来に向かって建物の借賃の額の増減を請求することができる。",
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  tag: "Article",
                  attr: { Num: "38" },
                  children: [
                    { tag: "ArticleCaption", children: ["（定期建物賃貸借）"] },
                    { tag: "ArticleTitle", children: ["第三十八条"] },
                    ...art38Paragraphs,
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });
}

test("JP_EGOV: resolves 403AC0000000090 Art. 32 & revision-aware Art. 38 (pre-2022 vs post-2022 paragraph numbering) and returns found=false for unknown IDs", async () => {
  assert.deepEqual(resolveJpLawIdentifier("403AC0000000090"), {
    lawId: "403AC0000000090",
    revisionId: null,
    jpTitle: null,
  });
  assert.equal(resolveJpLawIdentifier("Act on Land and Building Leases")?.lawId, "403AC0000000090");
  assert.equal(resolveJpLawIdentifier("UNKNOWN_JP_STATUTE"), null);
  assert.deepEqual(parseJpArticleAnchor("article-38-7"), { articleNum: "38", paragraphNum: "7" });
  assert.deepEqual(parseJpArticleAnchor("第38条第9項"), { articleNum: "38", paragraphNum: "9" });

  // Fixture mode MUST NOT fall back to 321CONSTITUTION for unknown IDs or unbundled law_ids
  const jpFixture = new JpEgovAdapter({ mode: "fixture" });
  const unknownFix = await jpFixture.fetch({ publisher_identifier: "UNKNOWN_LAW_999" });
  assert.equal(unknownFix.found, false);
  assert.equal(unknownFix.work, null);
  assert.equal(unknownFix.fragments.length, 0);

  const unbundledFix = await jpFixture.fetch({ publisher_identifier: "403AC0000000090" });
  assert.equal(unbundledFix.found, false);
  assert.equal(unbundledFix.fragments.length, 0);

  const seenUrls: string[] = [];
  const jpLive = new JpEgovAdapter({
    mode: "live",
    fetchFn: async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("/law_revisions/403AC0000000090")) {
        return new Response(MOCK_JP_LEASE_REVISIONS, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/law_data/403AC0000000090_20200401_429AC0000000044")) {
        return new Response(makeLeaseLawData("pre2022"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url.includes("/law_data/403AC0000000090_20220518_503AC0000000037") ||
        url.includes("/law_data/403AC0000000090?")
      ) {
        return new Response(makeLeaseLawData("post2022"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response('{"code":"404","message":"Not Found"}', { status: 404 });
    },
  });

  // Direct Art. 32 fetch
  const art32 = await jpLive.fetch({
    publisher_identifier: "403AC0000000090",
    anchor: "article-32",
  });
  assert.equal(art32.found, true);
  assert.equal(art32.fragments.length, 1);
  assert.equal(art32.fragments[0]?.anchor, "article-32");
  assert.match(art32.fragments[0]?.original_text ?? "", /借賃増減請求権/);

  // Pre-2022 revision via as_of -> resolves /law_revisions -> fetches 2020-04-01 revision verbatim (Art. 38(7))
  const pre2022 = await jpLive.fetch({
    publisher_identifier: "403AC0000000090",
    as_of: "2021-06-01",
    anchor: "article-38-7",
  });
  assert.equal(pre2022.found, true);
  assert.equal(pre2022.version?.publisher_version_id, "403AC0000000090_20200401_429AC0000000044");
  assert.equal(pre2022.version?.status, "historical");
  assert.match(pre2022.fragments[0]?.original_text ?? "", /改正前第７項/);

  // Pre-2022 revision does NOT have Art. 38(9) -> MUST return found: false
  const pre2022Para9 = await jpLive.fetch({
    publisher_identifier: "403AC0000000090",
    as_of: "2021-06-01",
    anchor: "article-38-9",
  });
  assert.equal(pre2022Para9.found, false);
  assert.equal(pre2022Para9.fragments.length, 0);

  // Post-2022 revision via as_of -> fetches 2022-05-18 revision verbatim (Art. 38(9))
  const post2022 = await jpLive.fetch({
    publisher_identifier: "403AC0000000090",
    as_of: "2023-06-01",
    anchor: "article-38-9",
  });
  assert.equal(post2022.found, true);
  assert.equal(post2022.version?.publisher_version_id, "403AC0000000090_20220518_503AC0000000037");
  assert.equal(post2022.version?.status, "in_force");
  assert.match(post2022.fragments[0]?.original_text ?? "", /施行後第９項/);
  assert.ok(seenUrls.some((u) => u.includes("/law_revisions/403AC0000000090")));

  // Unknown live law_id -> found: false (never falls back to Constitution)
  const unknownLive = await jpLive.fetch({ publisher_identifier: "999AC0000000999" });
  assert.equal(unknownLive.found, false);
  assert.equal(unknownLive.work, null);
});

// ===========================================================================
// 6. CH_FEDLEX — Unknown ID Honesty, Multilingual Preservation & Prospective Status
// ===========================================================================

const MOCK_CH_SR220_SPARQL = JSON.stringify({
  results: {
    bindings: [
      {
        act: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377" },
        srNotation: { type: "literal", value: "220" },
        dateDoc: { type: "literal", value: "1911-03-30" },
        dateEntry: { type: "literal", value: "1912-01-01" },
        consolidation: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377/20260101" },
        dateApplicability: { type: "literal", value: "2026-01-01" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/DEU" },
        title: { type: "literal", value: "Bundesgesetz betreffend die Ergänzung des Schweizerischen Zivilgesetzbuches (Fünfter Teil: Obligationenrecht)" },
      },
      {
        act: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377" },
        srNotation: { type: "literal", value: "220" },
        dateDoc: { type: "literal", value: "1911-03-30" },
        dateEntry: { type: "literal", value: "1912-01-01" },
        consolidation: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377/20260101" },
        dateApplicability: { type: "literal", value: "2026-01-01" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/FRA" },
        title: { type: "literal", value: "Loi fédérale complétant le Code civil suisse (Livre cinquième: Droit des obligations)" },
      },
      {
        act: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377" },
        srNotation: { type: "literal", value: "220" },
        dateDoc: { type: "literal", value: "1911-03-30" },
        dateEntry: { type: "literal", value: "1912-01-01" },
        consolidation: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377/20260101" },
        dateApplicability: { type: "literal", value: "2026-01-01" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/ITA" },
        title: { type: "literal", value: "Legge federale di complemento del Codice civile svizzero (Libro quinto: Diritto delle obbligazioni)" },
      },
      {
        act: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377" },
        srNotation: { type: "literal", value: "220" },
        dateDoc: { type: "literal", value: "1911-03-30" },
        dateEntry: { type: "literal", value: "1912-01-01" },
        consolidation: { type: "uri", value: "https://fedlex.data.admin.ch/eli/cc/27/317_321_377/20280101" },
        dateApplicability: { type: "literal", value: "2028-01-01" },
        lang: { type: "uri", value: "http://publications.europa.eu/resource/authority/language/ENG" },
        title: { type: "literal", value: "Federal Act on the Amendment of the Swiss Civil Code (Part Five: The Code of Obligations)" },
      },
    ],
  },
});

function buildSyntheticChAknXml(articleCount: number): string {
  const articles: string[] = [];
  for (let i = 1; i <= articleCount; i++) {
    articles.push(
      `<article eId="art_${i}"><num>Art. ${i}</num><heading>Bestimmung ${i}</heading><paragraph eId="art_${i}/para_1"><content><p>Text zu Artikel ${i} des Obligationenrechts.</p></content></paragraph></article>`,
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?><akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0"><act><body>${articles.join("")}</body></act></akomaNtoso>`;
}

test("CH_FEDLEX: returns found=false on unknown explicit IDs (no SR 101 fallback), preserves DE/FR/IT authoritative renditions & prospective not_yet_in_force status", async () => {
  // Missing ?act binding MUST NOT fabricate SR 101
  assert.equal(parseFedlexActSparql({ results: { bindings: [{ title: { type: "literal", value: "Orphan" } }] } }), null);
  assert.equal(resolveChActTarget("UNKNOWN_ACT_XYZ"), null);
  assert.equal(resolveChActTarget("SR 220")?.eliPath, "eli/cc/27/317_321_377");
  assert.equal(parseFedlexAknArticles(buildSyntheticChAknXml(75)).length, 75);

  // Fixture mode MUST return found: false for unknown IDs and non-SR-101 acts
  const chFixture = new ChFedlexAdapter({ mode: "fixture" });
  const unknownFix = await chFixture.fetch({ publisher_identifier: "SR 999.999" });
  assert.equal(unknownFix.found, false);
  assert.equal(unknownFix.work, null);
  assert.equal(unknownFix.fragments.length, 0);

  const nonSr101Fix = await chFixture.fetch({ publisher_identifier: "SR 220" });
  assert.equal(nonSr101Fix.found, false);

  // Fixture prospective consolidation 2029-01-01 preserves not_yet_in_force + warning
  const futureSr101 = await chFixture.fetch({
    publisher_identifier: "SR 101",
    as_of: "2029-01-01",
  });
  assert.equal(futureSr101.found, true);
  assert.equal(futureSr101.version?.status, "not_yet_in_force");
  assert.ok(futureSr101.warnings.some((w) => /not_yet_in_force/.test(w)));

  // Live mode: multilingual DE/FR/IT + EN renditions for SR 220 AND honest found=false on unknown SR 999.999
  const chLive = new ChFedlexAdapter({
    mode: "live",
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes("sparqlendpoint")) {
        if (url.includes("317_321_377")) {
          return new Response(MOCK_CH_SR220_SPARQL, {
            status: 200,
            headers: { "content-type": "application/sparql-results+json" },
          });
        }
        return new Response(JSON.stringify({ results: { bindings: [] } }), {
          status: 200,
          headers: { "content-type": "application/sparql-results+json" },
        });
      }
      if (url.includes("317_321_377") && url.endsWith(".xml")) {
        return new Response(buildSyntheticChAknXml(75), {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const unknownLive = await chLive.fetch({ publisher_identifier: "SR 999.999" });
  assert.equal(unknownLive.found, false);
  assert.equal(unknownLive.work, null);

  const sr220 = await chLive.fetch({ publisher_identifier: "SR 220" });
  assert.equal(sr220.found, true);
  assert.equal(sr220.fixture_backed, false);
  assert.equal(sr220.work?.publisher_identifiers.sr, "220");
  assert.equal(sr220.version?.status, "in_force");
  assert.equal(sr220.version?.effective_from, "2026-01-01");
  assert.equal(sr220.renditions.find((r) => r.language === "de")?.rendition_kind, "original_authoritative");
  assert.equal(sr220.renditions.find((r) => r.language === "fr")?.rendition_kind, "original_authoritative");
  assert.equal(sr220.renditions.find((r) => r.language === "it")?.rendition_kind, "original_authoritative");
  assert.equal(sr220.renditions.find((r) => r.language === "en")?.rendition_kind, "official_translation");
  assert.ok(sr220.fragments.some((f) => f.anchor === "art_75"));

  const sr220Future = await chLive.fetch({ publisher_identifier: "SR 220", as_of: "2028-01-01", language: "fr" });
  assert.equal(sr220Future.found, true);
  assert.equal(sr220Future.version?.status, "not_yet_in_force");
  assert.equal(sr220Future.renditions[0]?.language, "fr");
  assert.equal(sr220Future.renditions[0]?.rendition_kind, "original_authoritative");
  assert.ok(sr220Future.warnings.some((w) => /not_yet_in_force/.test(w)));
});
