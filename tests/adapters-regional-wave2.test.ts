import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AcquisitionSnapshotSchema,
  FragmentSchema,
  LanguageRenditionSchema,
  LegalVersionSchema,
  LegalWorkSchema,
  SourceRecordSchema,
  type SourceAdapter,
} from "../src/contracts/index.js";
import {
  ComplianceGuardError,
  decodeBytesWithCharset,
  loadRegionalWave2Fixture,
  loadRegionalWave2Provenance,
  resolveRegionalWave2FixturesDir,
  verifyAllRegionalWave2Fixtures,
} from "../src/adapters/regional/regional-wave2-fixtures.js";
import {
  MX_DIPUTADOS_JURISDICTION_ID,
  MX_DIPUTADOS_SOURCE_ID,
  MxDiputadosAdapter,
  assertMxComplianceAllowed,
  normalizeMxRowFlags,
  parseMxDofDate,
  parseMxLeyesBiblioIndexHtml,
  parseMxReformHistoryHtml,
} from "../src/adapters/regional/mx-diputados-adapter.js";
import {
  AR_ARGENTINA_GOB_CRAWL_DELAY_MS,
  AR_INFOLEG_JURISDICTION_ID,
  AR_INFOLEG_SOURCE_ID,
  ArInfolegAdapter,
  assertArInfolegRobotsAllowed,
  parseArInfolegArticlesHtml,
  parseArInfolegDate,
  parseArInfolegVerNormaHtml,
  stripJSessionId,
} from "../src/adapters/regional/ar-infoleg-adapter.js";
import {
  IL_KNESSET_JURISDICTION_ID,
  IL_KNESSET_SOURCE_ID,
  IlKnessetAdapter,
  assertIlKnessetComplianceAllowed,
  mapKnessetAmendmentDirection,
  mapKnessetValidityStatus,
  parseKnessetIsraelLawsOData,
  parseKnessetLawBindingsOData,
} from "../src/adapters/regional/il-knesset-adapter.js";
import {
  NG_PLAC_JURISDICTION_ID,
  NG_PLAC_LFN2004_CUTOFF_DATE,
  NG_PLAC_SOURCE_ID,
  NgPlacAdapter,
  assertNgPlacComplianceAllowed,
  parsePlacLfn2004Html,
  parsePlacPost2002ActsHtml,
} from "../src/adapters/regional/ng-plac-adapter.js";

function makeByteResponse(
  body: Buffer | string,
  init: { status?: number; contentType?: string; url?: string } = {},
): Response {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const res = new Response(new Uint8Array(bytes), {
    status: init.status ?? 200,
    headers: { "content-type": init.contentType ?? "text/html; charset=utf-8" },
  });
  if (init.url) {
    Object.defineProperty(res, "url", { value: init.url });
  }
  return res;
}

// ---------------------------------------------------------------------------
// 1. Wave 2 Fixture SHA-256 + byte_size Verification & Tamper Rejection
// ---------------------------------------------------------------------------

describe("Regional Wave 2 Fixtures — SHA-256 & byte_size verification", () => {
  it("verifies all 8 Wave 2 fixtures against PROVENANCE.json (exact byte_size and sha256)", () => {
    const manifest = loadRegionalWave2Provenance();
    assert.equal(manifest.task_id, "T120");
    assert.equal(manifest.fixture_count, 8);
    assert.equal(manifest.fixtures.length, 8);

    const results = verifyAllRegionalWave2Fixtures();
    assert.equal(results.length, 8);
    for (const r of results) {
      assert.equal(r.verified, true, `Fixture ${r.fixture_file} failed: ${r.error}`);
      assert.equal(r.error, null);
      assert.match(r.sha256, /^[a-f0-9]{64}$/);
      assert.ok(r.byte_size > 0);
    }

    const sources = new Set(results.map((r) => r.source_id));
    assert.deepEqual(
      sources,
      new Set([
        MX_DIPUTADOS_SOURCE_ID,
        AR_INFOLEG_SOURCE_ID,
        IL_KNESSET_SOURCE_ID,
        NG_PLAC_SOURCE_ID,
      ]),
    );
  });

  it("rejects unlisted fixtures, same-length SHA-256 tampering, and byte_size tampering", () => {
    const realDir = resolveRegionalWave2FixturesDir();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "law-mcp-wave2-tamper-"));
    try {
      fs.copyFileSync(path.join(realDir, "PROVENANCE.json"), path.join(tmpDir, "PROVENANCE.json"));
      const sampleFile = "il_knesset_odata_basic_laws_top3.json";
      const originalBytes = fs.readFileSync(path.join(realDir, sampleFile));

      // Unlisted fixture rejected
      fs.writeFileSync(path.join(tmpDir, "unlisted.json"), "{}");
      assert.throws(
        () => loadRegionalWave2Fixture("unlisted.json", undefined, tmpDir),
        /not listed in PROVENANCE\.json/,
      );

      // Tamper 1: same byte_size, 1 byte modified -> SHA-256 mismatch
      const flipped = Buffer.from(originalBytes);
      const targetIdx = flipped.indexOf("2000037");
      assert.ok(targetIdx > 0);
      flipped[targetIdx] = flipped[targetIdx] === 0x32 ? 0x33 : 0x32;
      assert.equal(flipped.byteLength, originalBytes.byteLength);
      fs.writeFileSync(path.join(tmpDir, sampleFile), flipped);
      assert.throws(
        () => loadRegionalWave2Fixture(sampleFile, undefined, tmpDir),
        /SHA-256 mismatch/,
      );

      // Tamper 2: appended byte -> byte_size mismatch
      const extended = Buffer.concat([originalBytes, Buffer.from(" ")]);
      fs.writeFileSync(path.join(tmpDir, sampleFile), extended);
      assert.throws(
        () => loadRegionalWave2Fixture(sampleFile, undefined, tmpDir),
        /byte_size mismatch/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("decodes ISO-8859-1 and Windows-1252 bytes cleanly without U+FFFD corruption", () => {
    const latin1Input = "Constitución Política - Código Civil (México)";
    const latin1Bytes = Buffer.from(latin1Input, "latin1");
    const decodedLatin1 = decodeBytesWithCharset(latin1Bytes, "text/html; charset=ISO-8859-1");
    assert.equal(decodedLatin1, latin1Input);
    assert.ok(!decodedLatin1.includes("\uFFFD"));

    // Windows-1252: 0xB0 = '°', 0x97 = '—', 0xF3 = 'ó'
    const win1252Bytes = Buffer.from([
      ...Buffer.from("ARTICULO 1", "ascii"),
      0xb0,
      0x20,
      0x97,
      0x20,
      ...Buffer.from("protecci", "ascii"),
      0xf3,
      ...Buffer.from("n", "ascii"),
    ]);
    const decodedWin = decodeBytesWithCharset(win1252Bytes, "text/html", "windows-1252");
    assert.equal(decodedWin, "ARTICULO 1° — protección");
    assert.ok(!decodedWin.includes("\uFFFD"));
  });
});

// ---------------------------------------------------------------------------
// 2. MX_DIPUTADOS_DOF (Mexico — Cámara de Diputados LeyesBiblio)
// ---------------------------------------------------------------------------

describe("MX_DIPUTADOS_DOF — Regional Wave 2 Adapter", () => {
  it("reports validated T120 capabilities, complianceGate, and fixture healthCheck", async () => {
    const adapter = new MxDiputadosAdapter();
    const caps = SourceRecordSchema.parse(adapter.capabilities());
    assert.equal(caps.source_id, MX_DIPUTADOS_SOURCE_ID);
    assert.equal(caps.jurisdiction_id, MX_DIPUTADOS_JURISDICTION_ID);
    assert.deepEqual(caps.capabilities.languages, ["es"]);
    assert.equal(caps.capabilities.history_mode, "partial_revisions");

    const gate = adapter.complianceGate();
    assert.equal(gate.source_id, MX_DIPUTADOS_SOURCE_ID);
    assert.equal(gate.robots_txt_compliant, true);
    assert.equal(gate.live_requests_allowed, true);

    const health = await adapter.healthCheck();
    assert.equal(health.status, "fixture_only");
    assert.match(health.detail, /321 federal laws/);
    assert.match(health.detail, /54 reform decrees/);
  });

  it("searches & fetches verified fixtures with normalized row flags, links, and Zod-valid entities", async () => {
    const adapter = new MxDiputadosAdapter();

    // Constitution (CPEUM, row 001, Nueva reforma)
    const cpeumRes = await adapter.fetch({ publisher_identifier: "cpeum" });
    assert.equal(cpeumRes.found, true);
    assert.equal(cpeumRes.fixture_backed, true);
    const cpeumWork = LegalWorkSchema.parse(cpeumRes.work);
    assert.equal(cpeumWork.jurisdiction_id, "mx-federal");
    assert.equal(cpeumWork.document_kind, "constitution");
    assert.equal(cpeumWork.authority_level, "constitutional");
    assert.equal(cpeumWork.publisher_identifiers.has_new_reform, "true");
    assert.equal(cpeumWork.publisher_identifiers.pdf_url, "https://www.diputados.gob.mx/LeyesBiblio/pdf/CPEUM.pdf");
    assert.equal(cpeumWork.publisher_identifiers.doc_url, "https://www.diputados.gob.mx/LeyesBiblio/doc/CPEUM.doc");
    assert.equal(
      cpeumWork.publisher_identifiers.reform_history_page,
      "https://www.diputados.gob.mx/LeyesBiblio/ref/cpeum.htm",
    );

    // CFPC (row 005, scheduled abrogation flag)
    const cfpcRes = await adapter.fetch({ publisher_identifier: "cfpc" });
    assert.equal(cfpcRes.found, true);
    assert.equal(cfpcRes.work?.publisher_identifiers.abrogation_scheduled, "true");
    assert.equal(cfpcRes.work?.publisher_identifiers.abrogation_deadline, "2027-04-01");
    assert.equal(cfpcRes.version?.effective_to, "2027-04-01");

    // LFT (row 173 + 54 reform decrees)
    const searchRes = await adapter.search({ query: "Ley Federal del Trabajo" });
    assert.equal(searchRes.fixture_backed, true);
    assert.ok(searchRes.items.length >= 4); // index row + 3 recent decrees
    for (const item of searchRes.items) {
      LegalWorkSchema.parse(item.work);
      LegalVersionSchema.parse(item.version);
      LanguageRenditionSchema.parse(item.rendition);
      FragmentSchema.parse(item.fragment);
      AcquisitionSnapshotSchema.parse(item.snapshot);
      assert.equal(item.version.history_mode, "partial_revisions");
    }

    const lftAnchor = await adapter.fetch({ publisher_identifier: "lft", anchor: "decree-54" });
    assert.equal(lftAnchor.found, true);
    assert.equal(lftAnchor.fragments.length, 1);
    assert.match(lftAnchor.fragments[0]!.original_text, /DOF 14-05-2026/);
  });

  it("enforces partial_revisions honesty and unsupported point-in-time caveats on as_of / history()", async () => {
    const adapter = new MxDiputadosAdapter();

    const searchAsOf = await adapter.search({ query: "Trabajo", as_of: "2020-01-01" });
    assert.ok(searchAsOf.filters_unsupported.some((f) => f.filter === "as_of"));
    assert.ok(searchAsOf.items.length > 0);
    assert.match(searchAsOf.items[0]!.temporal_caveat ?? "", /point-in-time/i);

    const hist = await adapter.history({
      work_id: "",
      publisher_identifier: "lft",
      requested_date: "2018-06-01",
    });
    assert.equal(hist.history_mode, "partial_revisions");
    assert.equal(hist.unsupported_date_requested, true);
    assert.equal(hist.versions.length, 3);
    assert.equal(hist.supported_range.from, "1970-04-01");
    assert.equal(hist.supported_range.to, "2026-05-14");
    assert.ok(hist.caveats.some((c) => /point-in-time/i.test(c)));
  });

  it("decodes live ISO-8859-1 HTML for index.htm and ref/*.htm and parses row flags", async () => {
    const indexHtml = `<!doctype html><html><body><table>
      <tr>
        <td>001</td>
        <td><a href="ref/cpeum.htm">CONSTITUCIÓN Política de los Estados Unidos Mexicanos</a> Nueva reforma</td>
        <td>DOF 05/02/1917</td>
        <td>DOF 07/10/2026</td>
        <td><a href="pdf/CPEUM.pdf">PDF</a> <a href="doc/CPEUM.doc">DOC</a></td>
      </tr>
      <tr>
        <td>005</td>
        <td><a href="ref/cfpc.htm">CÓDIGO Federal de Procedimientos Civiles</a> ( Abrogado en un plazo que no exceda del 01/04/2027 )</td>
        <td>DOF 24/02/1943</td>
        <td>Notificación 17/06/2025 Sentencia SCJN</td>
        <td><a href="pdf/CFPC.pdf">PDF</a> <a href="doc/CFPC.doc">DOC</a></td>
      </tr>
    </table></body></html>`;

    const refHtml = `<!doctype html><html><head><title>Reformas a la Constitución Política</title></head><body>
      <p>Última reforma publicada DOF 07 de octubre de 2026. DOF 05-02-1917.</p>
      <table>
        <tr><td>260</td><td>DECRETO por el que se reforma el artículo 4o. en materia de educación.</td><td>DOF 07-10-2026</td></tr>
      </table>
    </body></html>`;

    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.endsWith("index.htm")) {
        return makeByteResponse(Buffer.from(indexHtml, "latin1"), {
          contentType: "text/html; charset=ISO-8859-1",
          url,
        });
      }
      if (url.endsWith("ref/cpeum.htm")) {
        return makeByteResponse(Buffer.from(refHtml, "latin1"), {
          contentType: "text/html; charset=ISO-8859-1",
          url,
        });
      }
      return makeByteResponse("Not Found", { status: 404, url });
    };

    const adapter = new MxDiputadosAdapter({ mode: "live", fetchFn: mockFetch });
    const searchRes = await adapter.search({ query: "Constitución" });
    assert.equal(searchRes.fixture_backed, false);
    assert.equal(searchRes.items.length, 1);
    assert.equal(searchRes.items[0]!.work.canonical_title, "CONSTITUCIÓN Política de los Estados Unidos Mexicanos");
    assert.equal(searchRes.items[0]!.work.publisher_identifiers.has_new_reform, "true");
    assert.equal(
      searchRes.items[0]!.work.publisher_identifiers.pdf_url,
      "https://www.diputados.gob.mx/LeyesBiblio/pdf/CPEUM.pdf",
    );

    const fetchRes = await adapter.fetch({ publisher_identifier: "cpeum" });
    assert.equal(fetchRes.fixture_backed, false);
    assert.equal(fetchRes.found, true);
    assert.ok(fetchRes.fragments.some((f) => f.anchor === "decree-260" && f.original_text.includes("educación")));
    assert.ok(seenUrls.some((u) => u.endsWith("ref/cpeum.htm")));

    // Unit-check helpers directly
    assert.equal(parseMxDofDate("14 de mayo de 2026"), "2026-05-14");
    assert.equal(normalizeMxRowFlags("( Abrogado en un plazo que no exceda del 01/04/2027 )").abrogation_deadline, "2027-04-01");
    assert.equal(parseMxLeyesBiblioIndexHtml(indexHtml).length, 2);
    assert.equal(parseMxReformHistoryHtml(refHtml, "cpeum").decrees[0]?.decree_number, 260);
  });

  it("blocks forbidden DOF URLs and www.dof.gob.mx with 0 outbound calls", async () => {
    let fetchCount = 0;
    const countingFetch: typeof fetch = async () => {
      fetchCount++;
      throw new Error("Should NEVER be called for forbidden URLs");
    };

    const forbiddenUrls = [
      "https://dof.gob.mx/nota_detalle.php?codigo=5720000&fecha=14/05/2026",
      "https://dof.gob.mx/nota_to_doc.php?codnota=5720000",
      "https://dof.gob.mx/copias_cert.php?codnota=5720000",
      "https://www.dof.gob.mx/robots.txt",
    ];

    for (const url of forbiddenUrls) {
      assert.throws(() => assertMxComplianceAllowed(url), ComplianceGuardError);
    }

    const adapter = new MxDiputadosAdapter({ mode: "live", fetchFn: countingFetch });
    for (const url of forbiddenUrls) {
      await assert.rejects(() => adapter.fetch({ publisher_identifier: url }), ComplianceGuardError);
      await assert.rejects(() => adapter.search({ query: url }), ComplianceGuardError);
    }
    assert.equal(fetchCount, 0);
  });
});

// ---------------------------------------------------------------------------
// 3. AR_INFOLEG (Argentina — InfoLEG Ministerio de Justicia)
// ---------------------------------------------------------------------------

describe("AR_INFOLEG — Regional Wave 2 Adapter", () => {
  it("reports validated T120 capabilities (never claiming CC BY 4.0) and fixture healthCheck", async () => {
    const adapter = new ArInfolegAdapter();
    const caps = SourceRecordSchema.parse(adapter.capabilities());
    assert.equal(caps.source_id, AR_INFOLEG_SOURCE_ID);
    assert.equal(caps.jurisdiction_id, AR_INFOLEG_JURISDICTION_ID);
    assert.deepEqual(caps.capabilities.languages, ["es"]);
    assert.equal(caps.capabilities.history_mode, "partial_revisions");
    assert.equal(caps.capabilities.rights.license_evidence_url, "https://www.argentina.gob.ar/normativa/aviso-legal");

    // NEVER claim CC BY 4.0!
    assert.doesNotMatch(JSON.stringify(caps), /cc\s*by/i);

    const health = await adapter.healthCheck();
    assert.equal(health.status, "fixture_only");
    assert.match(health.detail, /64790/);
    assert.match(health.detail, /modifies 4 \/ modified by 145/);
  });

  it("strips ;jsessionid from all URLs, decodes ISO-8859-1 entities, and marks texact.htm non-authentic", async () => {
    assert.equal(
      stripJSessionId(
        "https://servicios.infoleg.gob.ar/infolegInternet/verVinculos.do;jsessionid=4CAA2A776065D5EFE8FD05092DED53FF?modo=1&id=64790",
      ),
      "https://servicios.infoleg.gob.ar/infolegInternet/verVinculos.do?modo=1&id=64790",
    );
    assert.equal(parseArInfolegDate("04-oct-2000"), "2000-10-04");
    assert.equal(parseArInfolegDate("02-nov-2000"), "2000-11-02");

    const adapter = new ArInfolegAdapter();
    const fetchRes = await adapter.fetch({ publisher_identifier: "64790" });
    assert.equal(fetchRes.found, true);
    assert.equal(fetchRes.fixture_backed, true);

    const work = LegalWorkSchema.parse(fetchRes.work);
    const version = LegalVersionSchema.parse(fetchRes.version);
    assert.equal(work.jurisdiction_id, "ar-national");
    assert.equal(version.enacted_date, "2000-10-04");
    assert.equal(version.published_date, "2000-11-02");
    assert.equal(work.publisher_identifiers.boletin_oficial_number, "29517");
    assert.equal(work.publisher_identifiers.boletin_oficial_page, "1");
    assert.equal(work.publisher_identifiers.modifies_count, "4");
    assert.equal(work.publisher_identifiers.modified_by_count, "145");
    assert.equal(
      work.publisher_identifiers.modifies_links_url,
      "https://servicios.infoleg.gob.ar/infolegInternet/verVinculos.do?modo=1&id=64790",
    );
    assert.equal(
      work.publisher_identifiers.modified_by_links_url,
      "https://servicios.infoleg.gob.ar/infolegInternet/verVinculos.do?modo=2&id=64790",
    );

    // Zero ;jsessionid in any returned URL or identifier
    assert.doesNotMatch(JSON.stringify(fetchRes), /;jsessionid=/i);
    assert.doesNotMatch(work.official_url ?? "", /jsessionid/i);
    for (const val of Object.values(work.publisher_identifiers)) {
      assert.doesNotMatch(val, /jsessionid/i);
    }
    for (const ren of fetchRes.renditions) {
      assert.doesNotMatch(ren.official_url ?? "", /jsessionid/i);
    }
    for (const snap of fetchRes.snapshots) {
      assert.doesNotMatch(snap.source_url, /jsessionid/i);
      assert.doesNotMatch(snap.final_url, /jsessionid/i);
    }
    // Zero CC BY 4.0 claim anywhere in returned payload
    assert.doesNotMatch(JSON.stringify(fetchRes), /cc\s*by/i);

    // Hard authenticity boundary: consolidated text MUST NOT be authoritative_text
    const art1 = fetchRes.fragments.find((f) => f.anchor === "ARTICULO 1°");
    assert.ok(art1);
    FragmentSchema.parse(art1);
    assert.equal(art1.text_authority, "publisher_summary");
    assert.notEqual(art1.text_authority, "authoritative_text");
    assert.match(art1.original_text, /protección integral de los datos personales/);
    assert.ok(fetchRes.warnings.some((w) => /non-authentic/i.test(w) && /Boletín Oficial/i.test(w)));

    const searchRes = await adapter.search({ query: "datos personales" });
    assert.ok(searchRes.items.length >= 1);
    for (const item of searchRes.items) {
      assert.equal(item.fragment.text_authority, "publisher_summary");
      assert.equal(item.rendition.rendition_kind, "summary_not_authoritative");
    }

    const hist = await adapter.history({ work_id: work.work_id, requested_date: "2015-05-01" });
    assert.equal(hist.history_mode, "partial_revisions");
    assert.equal(hist.unsupported_date_requested, true);
    assert.equal(hist.versions.length, 2);
  });

  it("decodes live ISO-8859-1 verNorma + Windows-1252 texact and strips ;jsessionid", async () => {
    const verNormaHtml = `<html><head><meta charset="ISO-8859-1"></head><body>
      <div id="Textos_Completos">
        <p><strong>Ley&nbsp;25326&nbsp;HONORABLE CONGRESO DE LA NACION ARGENTINA</strong>
        <span class="vr_azul11">04-oct-2000</span></p>
        <span class="destacado">HABEAS DATA</span>
        <h1>REGIMEN LEGAL</h1>
        <p>Publicada en el Bolet&iacute;n Oficial del 02-nov-2000 N&uacute;mero: 29517 P&aacute;gina: 1</p>
        <p><strong>Resumen:</strong><br/>PROTECCION DE DATOS PERSONALES.</p>
        <p><a href='anexos/60000-64999/64790/norma.htm;jsessionid=ABCDEF999'>Texto completo</a></p>
        <p><a href='anexos/60000-64999/64790/texact.htm;jsessionid=ABCDEF999'>Texto actualizado</a></p>
        <p><a href="/infolegInternet/verVinculos.do;jsessionid=ABCDEF999?modo=1&amp;id=64790">Esta norma modifica a 4 norma(s).</a></p>
        <p><a href="/infolegInternet/verVinculos.do;jsessionid=ABCDEF999?modo=2&amp;id=64790">Modificada por 145 norma(s).</a></p>
      </div></body></html>`;

    // Windows-1252 bytes with 0xB0 (°), 0x97 (—), 0xF3 (ó)
    const texactWin1252 = Buffer.concat([
      Buffer.from("<html><body><p>ARTICULO 1", "ascii"),
      Buffer.from([0xb0, 0x20, 0x97, 0x20]),
      Buffer.from("(Objeto). Protecci", "ascii"),
      Buffer.from([0xf3]),
      Buffer.from("n integral de datos personales.</p><p>ARTICULO 2", "ascii"),
      Buffer.from([0xb0, 0x20, 0x97, 0x20]),
      Buffer.from("(Definiciones). Datos personales.</p></body></html>", "ascii"),
    ]);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("verNorma.do")) {
        return makeByteResponse(Buffer.from(verNormaHtml, "latin1"), {
          contentType: "text/html;charset=iso-8859-1",
          url: `${url};jsessionid=LIVE_SESSION_TOKEN`,
        });
      }
      if (url.includes("texact.htm")) {
        return makeByteResponse(texactWin1252, {
          contentType: "text/html",
          url,
        });
      }
      return makeByteResponse("Not Found", { status: 404, url });
    };

    const adapter = new ArInfolegAdapter({ mode: "live", fetchFn: mockFetch, crawlDelayMs: 0 });
    const res = await adapter.fetch({ publisher_identifier: "64790" });
    assert.equal(res.found, true);
    assert.equal(res.fixture_backed, false);
    assert.doesNotMatch(JSON.stringify(res), /jsessionid/i);
    assert.doesNotMatch(JSON.stringify(res), /\uFFFD/);

    const art1 = res.fragments.find((f) => f.anchor === "ARTICULO 1°");
    assert.ok(art1);
    assert.match(art1.original_text, /ARTICULO 1° — \(Objeto\)\. Protección integral/);
    assert.equal(art1.text_authority, "publisher_summary");
    assert.equal(parseArInfolegVerNormaHtml(verNormaHtml, "64790").modifiesCount, 4);
    assert.equal(parseArInfolegArticlesHtml("ARTICULO 1° — Uno. ARTICULO 2° — Dos.").length, 2);
  });

  it("enforces injectable 10 s Crawl-delay pacer on www.argentina.gob.ar", async () => {
    let clockMs = 100_000;
    const sleeps: number[] = [];
    const sleepFn = async (ms: number) => {
      sleeps.push(ms);
      clockMs += ms;
    };
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return makeByteResponse("<html><head><title>Aviso Legal</title></head><body>Aviso legal InfoLEG</body></html>", {
        contentType: "text/html; charset=utf-8",
        url,
      });
    };

    const adapter = new ArInfolegAdapter({
      mode: "live",
      fetchFn: mockFetch,
      crawlDelayMs: AR_ARGENTINA_GOB_CRAWL_DELAY_MS,
      sleepFn,
      now: () => clockMs,
    });

    const first = await adapter.fetch({
      publisher_identifier: "https://www.argentina.gob.ar/normativa",
    });
    assert.equal(first.found, true);
    assert.deepEqual(sleeps, []);

    // Advance virtual clock by 2,500 ms -> second request must sleep 7,500 ms to honor 10,000 ms Crawl-delay
    clockMs += 2_500;
    const second = await adapter.fetch({
      publisher_identifier: "https://www.argentina.gob.ar/normativa/aviso-legal",
    });
    assert.equal(second.found, true);
    assert.deepEqual(sleeps, [7_500]);
  });

  it("blocks disallowed argentina.gob.ar paths (/*.pdf$, /buscar, /search, etc.) with 0 outbound calls", async () => {
    let fetchCount = 0;
    const countingFetch: typeof fetch = async () => {
      fetchCount++;
      throw new Error("Should NEVER be called for disallowed paths");
    };

    const disallowed = [
      "https://www.argentina.gob.ar/buscar",
      "https://www.argentina.gob.ar/buscar?q=ley+25326",
      "https://www.argentina.gob.ar/search?q=habeas+data",
      "https://www.argentina.gob.ar/normativa/nacional/ley-25326.pdf",
      "https://www.argentina.gob.ar/sites/default/files/infoleg/ley25326.htm",
      "https://www.argentina.gob.ar/servicios/tramite",
      "https://www.argentina.gob.ar/tramitar",
    ];

    for (const url of disallowed) {
      assert.throws(() => assertArInfolegRobotsAllowed(url), ComplianceGuardError);
    }

    const adapter = new ArInfolegAdapter({ mode: "live", fetchFn: countingFetch });
    for (const url of disallowed) {
      await assert.rejects(() => adapter.fetch({ publisher_identifier: url }), ComplianceGuardError);
      await assert.rejects(() => adapter.search({ query: url }), ComplianceGuardError);
    }
    assert.equal(fetchCount, 0);
  });
});

// ---------------------------------------------------------------------------
// 4. IL_KNESSET_NLD (Israel — Knesset Open OData Metadata-Only)
// ---------------------------------------------------------------------------

describe("IL_KNESSET_NLD — Regional Wave 2 Adapter", () => {
  it("reports validated T120 metadata-only capabilities and fixture healthCheck", async () => {
    const adapter = new IlKnessetAdapter();
    const caps = SourceRecordSchema.parse(adapter.capabilities());
    assert.equal(caps.source_id, IL_KNESSET_SOURCE_ID);
    assert.equal(caps.jurisdiction_id, IL_KNESSET_JURISDICTION_ID);
    assert.deepEqual(caps.capabilities.languages, ["he"]);
    assert.equal(caps.capabilities.history_mode, "metadata_only");

    const health = await adapter.healthCheck();
    assert.equal(health.status, "fixture_only");
    assert.match(health.detail, /3 Basic Laws/);
    assert.match(health.detail, /5 KNS_LawBinding/);
  });

  it("maps Basic Laws -> constitutional, תקף -> in_force, bindings ישיר/עקיף, and enforces metadata_only + publisher_summary", async () => {
    assert.equal(mapKnessetValidityStatus("תקף"), "in_force");
    assert.equal(mapKnessetValidityStatus("בוטל"), "repealed");
    assert.equal(mapKnessetAmendmentDirection("ישיר"), "direct");
    assert.equal(mapKnessetAmendmentDirection("עקיף"), "indirect");

    const adapter = new IlKnessetAdapter();
    const fetchRes = await adapter.fetch({ publisher_identifier: "2000037" });
    assert.equal(fetchRes.found, true);
    assert.equal(fetchRes.fixture_backed, true);

    const work = LegalWorkSchema.parse(fetchRes.work);
    const version = LegalVersionSchema.parse(fetchRes.version);
    assert.equal(work.jurisdiction_id, "il-national");
    assert.equal(work.canonical_title, "חוק-יסוד: הכנסת");
    assert.equal(work.authority_level, "constitutional");
    assert.equal(work.document_kind, "constitution");
    assert.equal(version.status, "in_force");
    assert.equal(version.published_date, "1958-02-20");
    assert.equal(version.history_mode, "metadata_only");

    // 1 law metadata fragment + 5 KNS_LawBinding fragments
    assert.equal(fetchRes.fragments.length, 6);
    for (const frag of fetchRes.fragments) {
      FragmentSchema.parse(frag);
      // HARD HONESTY BOUNDARY: NEVER authoritative_text!
      assert.equal(frag.text_authority, "publisher_summary");
      assert.notEqual(frag.text_authority, "authoritative_text");
    }
    for (const ren of fetchRes.renditions) {
      LanguageRenditionSchema.parse(ren);
      assert.equal(ren.rendition_kind, "summary_not_authoritative");
    }

    // Verify direct (ישיר) and indirect (עקיף) bindings are parsed
    const indirectBinding = fetchRes.fragments.find((f) => f.anchor === "binding-67274");
    assert.ok(indirectBinding);
    assert.match(indirectBinding.original_text, /עקיף \(indirect\)/);
    assert.match(indirectBinding.original_text, /Reshumot Page=634/);

    const directBinding = fetchRes.fragments.find((f) => f.anchor === "binding-66025");
    assert.ok(directBinding);
    assert.match(directBinding.original_text, /ישיר \(direct\)/);

    // Hebrew search
    const searchRes = await adapter.search({ query: "חוק-יסוד: הכנסת" });
    assert.ok(searchRes.items.length >= 1);
    for (const item of searchRes.items) {
      assert.equal(item.version.history_mode, "metadata_only");
      assert.equal(item.fragment.text_authority, "publisher_summary");
    }

    // History returns metadata_only and rejects point-in-time requested_date
    const hist = await adapter.history({
      work_id: work.work_id,
      publisher_identifier: "2000037",
      requested_date: "1990-01-01",
    });
    assert.equal(hist.history_mode, "metadata_only");
    assert.equal(hist.unsupported_date_requested, true);
    assert.equal(hist.versions.length, 6);
    for (const v of hist.versions) {
      assert.equal(v.history_mode, "metadata_only");
    }
  });

  it("queries live OData JSON ($format=json) for KNS_IsraelLaw & KNS_LawBinding and handles HTTP 247 challenge", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("KNS_IsraelLaw")) {
        return makeByteResponse(
          JSON.stringify({
            value: [
              {
                IsraelLawID: 2001234,
                KnessetNum: 15,
                Name: "חוק הגנת הפרטיות",
                IsBasicLaw: false,
                PublicationDate: "1981-03-11T00:00:00",
                LatestPublicationDate: "2024-08-14T00:00:00",
                LawValidityID: 6079,
                LawValidityDesc: "תקף",
                ValidityStartDate: "1981-03-11T00:00:00",
                ValidityFinishDate: null,
                LastUpdatedDate: "2024-08-15T10:00:00",
              },
            ],
          }),
          { contentType: "application/json;odata=minimalmetadata;charset=utf-8", url },
        );
      }
      if (url.includes("KNS_LawBinding")) {
        // Test WCF v2 { d: { results: [...] } } format compatibility too
        return makeByteResponse(
          JSON.stringify({
            d: {
              results: [
                {
                  LawBindingID: 70001,
                  LawID: 2300001,
                  IsraelLawID: 2001234,
                  ParentLawID: 2001234,
                  BindingType: 6013,
                  BindingTypeDesc: "מתקן",
                  PageNumber: "120",
                  AmendmentType: 6010,
                  AmendmentTypeDesc: "ישיר",
                  LastUpdatedDate: "2024-08-15T10:00:00",
                },
              ],
            },
          }),
          { contentType: "application/json;charset=utf-8", url },
        );
      }
      return makeByteResponse("Not Found", { status: 404, url });
    };

    const adapter = new IlKnessetAdapter({ mode: "live", fetchFn: mockFetch });
    const res = await adapter.fetch({ publisher_identifier: "2001234" });
    assert.equal(res.found, true);
    assert.equal(res.fixture_backed, false);
    assert.equal(res.work?.authority_level, "primary_legislation");
    assert.equal(res.work?.document_kind, "statute");
    assert.equal(res.version?.status, "in_force");
    assert.equal(res.version?.history_mode, "metadata_only");
    assert.equal(res.fragments.length, 2);
    for (const f of res.fragments) {
      assert.equal(f.text_authority, "publisher_summary");
    }
    assert.ok(requestedUrls.every((u) => u.includes("$format=json")));

    // Unit-check OData parsers directly
    assert.equal(parseKnessetIsraelLawsOData({ value: [] }).length, 0);
    assert.equal(parseKnessetLawBindingsOData({ d: { results: [] } }).length, 0);

    // Verify HTTP 247 Reblaze challenge is reported as blocked (never bypassed)
    const blockedAdapter = new IlKnessetAdapter({
      mode: "live",
      fetchFn: async () =>
        makeByteResponse("<html><script src='kramericaindustries.ac_v2.lib.js'></script></html>", {
          status: 247,
        }),
    });
    const health = await blockedAdapter.healthCheck();
    assert.equal(health.status, "blocked");
    assert.match(health.detail, /Reblaze/i);
  });

  it("blocks main.knesset.gov.il with 0 outbound calls", async () => {
    let fetchCount = 0;
    const countingFetch: typeof fetch = async () => {
      fetchCount++;
      throw new Error("Should NEVER be called for main.knesset.gov.il");
    };

    const forbidden = [
      "https://main.knesset.gov.il/Activity/Legislation/Laws/Pages/LawHome.aspx",
      "https://main.knesset.gov.il/EN/activity/Pages/Laws.aspx",
    ];

    for (const url of forbidden) {
      assert.throws(() => assertIlKnessetComplianceAllowed(url), ComplianceGuardError);
    }

    const adapter = new IlKnessetAdapter({ mode: "live", fetchFn: countingFetch });
    for (const url of forbidden) {
      await assert.rejects(() => adapter.fetch({ publisher_identifier: url }), ComplianceGuardError);
      await assert.rejects(() => adapter.search({ query: url }), ComplianceGuardError);
    }
    assert.equal(fetchCount, 0);
  });
});

// ---------------------------------------------------------------------------
// 5. NG_PLAC_GAZETTES (Nigeria — PLAC Non-Official NGO Secondary Compilation)
// ---------------------------------------------------------------------------

describe("NG_PLAC_GAZETTES — Regional Wave 2 Adapter", () => {
  it("reports validated T120 NGO secondary capabilities and fixture healthCheck", async () => {
    const adapter = new NgPlacAdapter();
    const caps = SourceRecordSchema.parse(adapter.capabilities());
    assert.equal(caps.source_id, NG_PLAC_SOURCE_ID);
    assert.equal(caps.jurisdiction_id, NG_PLAC_JURISDICTION_ID);
    assert.equal(caps.publisher_kind, "ngo_secondary_compilation");
    assert.deepEqual(caps.capabilities.languages, ["en"]);

    const health = await adapter.healthCheck();
    assert.equal(health.status, "fixture_only");
    assert.match(health.detail, /6 sections/);
    assert.match(health.detail, /2002-12-31/);
    assert.match(health.detail, /© PLAC 2026/);
  });

  it("parses LFN 2004 Acts Authentication Act (all 6 sections) & post-2002 Acts, enforcing secondary authority and 2002-12-31 cutoff", async () => {
    const adapter = new NgPlacAdapter();

    // Fetch LFN 2004 sn=14
    const lfnRes = await adapter.fetch({ publisher_identifier: "14" });
    assert.equal(lfnRes.found, true);
    assert.equal(lfnRes.fixture_backed, true);
    const lfnWork = LegalWorkSchema.parse(lfnRes.work);
    const lfnVersion = LegalVersionSchema.parse(lfnRes.version);
    assert.equal(lfnWork.jurisdiction_id, "ng-national");
    assert.equal(lfnWork.canonical_title, "ACTS AUTHENTICATION ACT");
    assert.equal(lfnVersion.enacted_date, "1962-01-01");
    assert.equal(lfnVersion.supported_history_range.to, NG_PLAC_LFN2004_CUTOFF_DATE);
    assert.equal(lfnWork.publisher_identifiers.attribution, "© PLAC 2026");

    // Verify all 6 sections parsed cleanly (including s 3's <p><strong>3. ...</strong></p> markup!)
    assert.deepEqual(
      lfnRes.fragments.map((f) => f.anchor),
      ["s 1", "s 2", "s 3", "s 4", "s 5", "s 6"],
    );
    for (const frag of lfnRes.fragments) {
      FragmentSchema.parse(frag);
      assert.equal(frag.text_authority, "publisher_summary");
      assert.notEqual(frag.text_authority, "authoritative_text");
    }
    assert.ok(lfnRes.warnings.some((w) => w.includes("© PLAC 2026")));

    // Anchor filter for s 3
    const s3Res = await adapter.fetch({ publisher_identifier: "14", anchor: "s 3" });
    assert.equal(s3Res.fragments.length, 1);
    assert.match(s3Res.fragments[0]!.original_text, /Presentations of Bills for assent/);

    // Temporal freeze boundary: as_of > 2002-12-31 MUST surface clear caveat warning!
    const postCutoffSearch = await adapter.search({
      query: "Acts Authentication",
      as_of: "2025-06-01",
    });
    assert.ok(postCutoffSearch.items.length > 0);
    assert.ok(postCutoffSearch.filters_unsupported.some((f) => f.filter === "as_of"));
    assert.match(postCutoffSearch.items[0]!.temporal_caveat ?? "", /frozen as at 2002-12-31/i);
    assert.ok(postCutoffSearch.warnings.some((w) => /frozen as at 2002-12-31/i.test(w)));

    const postCutoffFetch = await adapter.fetch({
      publisher_identifier: "14",
      as_of: "2003-01-01",
    });
    assert.ok(postCutoffFetch.warnings.some((w) => /frozen as at 2002-12-31/i.test(w)));

    const postCutoffHistory = await adapter.history({
      work_id: lfnWork.work_id,
      requested_date: "2026-01-01",
    });
    assert.equal(postCutoffHistory.unsupported_date_requested, true);
    assert.ok(postCutoffHistory.caveats.some((c) => /frozen as at 2002-12-31/i.test(c)));

    // Post-2002 Act PDF listing search
    const post2002Search = await adapter.search({ query: "Electoral Act 2026" });
    assert.ok(post2002Search.items.length >= 1);
    for (const item of post2002Search.items) {
      assert.equal(item.fragment.text_authority, "publisher_summary");
      assert.equal(item.work.publisher_identifiers.attribution, "© PLAC 2026");
    }
  });

  it("parses live PLAC LFN 2004 HTML and post-2002 Acts WordPress listing", async () => {
    const mockLfnHtml = `<html><body><div id="pubs"><h3>SAMPLE ACT</h3>
      <p><div class="region-content"><div class="field-item even">
        <p><strong>An Act to provide for sample testing.</strong></p>
        <p>[Commencement.] [15th March, 1990]</p>
        <ol><li><strong>Short title</strong></li></ol>
        <p>This Act may be cited as the Sample Act.</p>
        <p><strong>2. Commencement</strong></p>
        <p>This Act applies throughout Nigeria.</p>
      </div></div></p></div>
      <div id="copyright">© Copyright Policy and Legal Advocacy Centre 2026</div></body></html>`;

    const mockActsHtml = `<html><body>
      <a href="https://placng.org/i/wp-content/uploads/2026/04/2026-Appropriation-Act.pdf">2026 Appropriation Act →</a>
      <a href="https://placng.org/i/wp-content/uploads/2026/11/Official-Gazette-Electoral-Act-2026.pdf">Official Gazette Electoral Act, 2026 →</a>
    </body></html>`;

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("view2.php")) {
        return makeByteResponse(mockLfnHtml, { url });
      }
      if (url.includes("/i/acts/")) {
        return makeByteResponse(mockActsHtml, { url });
      }
      return makeByteResponse("Not Found", { status: 404, url });
    };

    const adapter = new NgPlacAdapter({ mode: "live", fetchFn: mockFetch });
    const lfnRes = await adapter.fetch({ publisher_identifier: "99", as_of: "2024-01-01" });
    assert.equal(lfnRes.found, true);
    assert.equal(lfnRes.fixture_backed, false);
    assert.equal(lfnRes.fragments.length, 2);
    assert.equal(lfnRes.version?.enacted_date, "1990-03-15");
    assert.equal(lfnRes.fragments[0]!.text_authority, "publisher_summary");
    assert.ok(lfnRes.warnings.some((w) => /frozen as at 2002-12-31/i.test(w)));

    const actsRes = await adapter.search({ query: "Appropriation Act" });
    assert.equal(actsRes.fixture_backed, false);
    assert.ok(actsRes.items.length >= 1);
    assert.equal(actsRes.items[0]!.work.canonical_title, "2026 Appropriation Act");
    assert.equal(actsRes.items[0]!.score, 1);
    assert.equal(actsRes.items[0]!.fragment.text_authority, "publisher_summary");

    // Exact unique term match
    const exactActsRes = await adapter.search({ query: "Appropriation" });
    assert.equal(exactActsRes.items.length, 1);
    assert.equal(exactActsRes.items[0]!.work.canonical_title, "2026 Appropriation Act");

    // Unit-check HTML parsers directly
    assert.equal(parsePlacLfn2004Html(mockLfnHtml, "99").sections.length, 2);
    assert.equal(parsePlacPost2002ActsHtml(mockActsHtml).length, 2);
  });

  it("blocks gazettes.africa and nigerialii.org with 0 outbound calls", async () => {
    let fetchCount = 0;
    const countingFetch: typeof fetch = async () => {
      fetchCount++;
      throw new Error("Should NEVER be called for gazettes.africa or nigerialii.org");
    };

    const forbidden = [
      "https://gazettes.africa/",
      "https://gazettes.africa/gazettes/ng",
      "https://nigerialii.org/",
      "https://nigerialii.org/gazettes/",
      "https://www.nigerialii.org/akn/ng/act/2026",
    ];

    for (const url of forbidden) {
      assert.throws(() => assertNgPlacComplianceAllowed(url), ComplianceGuardError);
    }

    const adapter = new NgPlacAdapter({ mode: "live", fetchFn: countingFetch });
    for (const url of forbidden) {
      await assert.rejects(() => adapter.fetch({ publisher_identifier: url }), ComplianceGuardError);
      await assert.rejects(() => adapter.search({ query: url }), ComplianceGuardError);
    }
    assert.equal(fetchCount, 0);
  });
});

// ---------------------------------------------------------------------------
// 6. Pre-aborted AbortSignal & Zero Leaked Timers Across All 4 Wave 2 Adapters
// ---------------------------------------------------------------------------

describe("Regional Wave 2 Adapters — AbortSignal cancellation & zero leaked timers", () => {
  it("immediately rejects pre-aborted signals across all 4 adapters in both fixture and live modes with 0 fetch calls", async () => {
    let fetchCalls = 0;
    const countingFetch: typeof fetch = async () => {
      fetchCalls++;
      throw new Error("Must not call fetchFn when AbortSignal is already aborted");
    };

    const adapters: SourceAdapter[] = [
      new MxDiputadosAdapter({ mode: "fixture" }),
      new ArInfolegAdapter({ mode: "fixture" }),
      new IlKnessetAdapter({ mode: "fixture" }),
      new NgPlacAdapter({ mode: "fixture" }),
      new MxDiputadosAdapter({ mode: "live", fetchFn: countingFetch }),
      new ArInfolegAdapter({ mode: "live", fetchFn: countingFetch }),
      new IlKnessetAdapter({ mode: "live", fetchFn: countingFetch }),
      new NgPlacAdapter({ mode: "live", fetchFn: countingFetch }),
    ];

    const reason = new Error("caller-pre-aborted");
    const abortedSignal = AbortSignal.abort(reason);

    for (const adapter of adapters) {
      await assert.rejects(() => adapter.search({ query: "test" }, abortedSignal), /caller-pre-aborted/);
      await assert.rejects(() => adapter.fetch({}, abortedSignal), /caller-pre-aborted/);
      if (adapter.history) {
        await assert.rejects(() => adapter.history!({ work_id: "w" }, abortedSignal), /caller-pre-aborted/);
      }
      await assert.rejects(() => adapter.healthCheck(abortedSignal), /caller-pre-aborted/);
    }

    assert.equal(fetchCalls, 0);
  });

  it("cancels an in-flight argentina.gob.ar Crawl-delay wait immediately on AbortSignal without hanging", async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      fetchCalls++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return makeByteResponse("<html><title>Normativa</title></html>", { url });
    };

    // Real abortableSleep with a 60s delay — if timer is not cleared on abort, the test would hang!
    const adapter = new ArInfolegAdapter({
      mode: "live",
      fetchFn: mockFetch,
      crawlDelayMs: 60_000,
    });

    await adapter.fetch({ publisher_identifier: "https://www.argentina.gob.ar/normativa" });
    assert.equal(fetchCalls, 1);

    const controller = new AbortController();
    const pending = adapter.fetch(
      { publisher_identifier: "https://www.argentina.gob.ar/normativa/aviso-legal" },
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error("pacer-aborted")), 25);

    await assert.rejects(() => pending, /pacer-aborted/);
    // Second HTTP request must never have been issued because abort occurred during Crawl-delay wait
    assert.equal(fetchCalls, 1);
  });

  it("supports hybrid mode fixture fallback on transient HTTP errors while never swallowing compliance errors", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("simulated network outage");
    };

    const mx = new MxDiputadosAdapter({ mode: "hybrid", fetchFn: failingFetch });
    const ar = new ArInfolegAdapter({ mode: "hybrid", fetchFn: failingFetch, crawlDelayMs: 0 });
    const il = new IlKnessetAdapter({ mode: "hybrid", fetchFn: failingFetch });
    const ng = new NgPlacAdapter({ mode: "hybrid", fetchFn: failingFetch });

    const mxRes = await mx.fetch({ publisher_identifier: "lft" });
    assert.equal(mxRes.found, true);
    assert.equal(mxRes.fixture_backed, true);
    assert.ok(mxRes.warnings.some((w) => /fell back/i.test(w)));

    const arRes = await ar.fetch({ publisher_identifier: "64790" });
    assert.equal(arRes.found, true);
    assert.equal(arRes.fixture_backed, true);
    assert.ok(arRes.warnings.some((w) => /fell back/i.test(w)));

    const ilRes = await il.fetch({ publisher_identifier: "2000037" });
    assert.equal(ilRes.found, true);
    assert.equal(ilRes.fixture_backed, true);
    assert.ok(ilRes.warnings.some((w) => /fell back/i.test(w)));

    const ngRes = await ng.fetch({ publisher_identifier: "14" });
    assert.equal(ngRes.found, true);
    assert.equal(ngRes.fixture_backed, true);
    assert.ok(ngRes.warnings.some((w) => /fell back/i.test(w)));

    // Compliance guard errors MUST NOT fall back to fixtures even in hybrid mode!
    await assert.rejects(
      () => mx.fetch({ publisher_identifier: "https://dof.gob.mx/nota_detalle.php?codigo=1" }),
      ComplianceGuardError,
    );
    await assert.rejects(
      () => ar.fetch({ publisher_identifier: "https://www.argentina.gob.ar/buscar" }),
      ComplianceGuardError,
    );
    await assert.rejects(
      () => il.fetch({ publisher_identifier: "https://main.knesset.gov.il/Activity/Legislation/Laws/Pages/LawHome.aspx" }),
      ComplianceGuardError,
    );
    await assert.rejects(
      () => ng.fetch({ publisher_identifier: "https://nigerialii.org/gazettes/" }),
      ComplianceGuardError,
    );
  });
});
