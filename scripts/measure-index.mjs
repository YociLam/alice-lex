#!/usr/bin/env node
/**
 * Global Legal MCP v2 — Deterministic 50,000-Provision Multilingual FTS5
 * Scale, Latency, Recall & Storage Benchmark
 *
 * Proves the migration 002 `content='', contentless_delete=1` + explicit
 * `fts_docmap(docid INTEGER PRIMARY KEY)` architecture against the migration 001
 * ordinary full-text FTS5 baseline on real hardware across 4 scripts/languages:
 *   - CJK / Simplified Chinese (`zh-Hans`)
 *   - English (`en`)
 *   - German (`de`)
 *   - Japanese (`ja`)
 *
 * Usage:
 *   node --import tsx scripts/measure-index.mjs [--provisions 50000] [--queries 200] [--json]
 *
 * Exported pure helpers:
 *   - `computePercentile(sortedValues, percentile)`
 *   - `computeLatencyMetrics(samplesMs)`
 *   - `parseCliArgs(argv)`
 *   - `runIndexScaleBenchmark(options)`
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LegalDatabase,
  NORMALIZATION_VERSION,
  SqliteDualFtsSearchAdapter,
  buildContentAddressedObjectPath,
  normalizeLegalText,
  sha256Hex,
  tokenizeCjkBigrams,
} from "../src/storage/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, "..");

export const DEFAULT_BENCHMARK_PROVISIONS = 50_000;
export const DEFAULT_BENCHMARK_QUERIES = 200;
export const DEFAULT_BENCHMARK_SEED = 20261220;

export const RELEASE_THRESHOLDS = Object.freeze({
  min_db_size_reduction_pct: 60,
  max_warm_p95_ms: 50,
  min_rare_term_recall: 1.0,
});

// ---------------------------------------------------------------------------
// Pure Deterministic Statistics & Percentile Helpers
// ---------------------------------------------------------------------------

function roundMetric(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Linear-interpolation percentile (NIST R-7 / PERCENTILE.INC) over a pre-sorted
 * non-empty numeric array. Does not mutate the input array.
 *
 * @param {readonly number[]} sortedValues
 * @param {number} percentile Value in [0, 100]
 * @returns {number}
 */
export function computePercentile(sortedValues, percentile) {
  if (!Array.isArray(sortedValues)) {
    throw new TypeError("sortedValues must be an array of numbers.");
  }
  if (
    typeof percentile !== "number" ||
    !Number.isFinite(percentile) ||
    percentile < 0 ||
    percentile > 100
  ) {
    throw new RangeError(
      `percentile must be a finite number in [0, 100], got ${String(percentile)}.`,
    );
  }
  if (sortedValues.length === 0) {
    return 0;
  }
  if (sortedValues.length === 1) {
    return sortedValues[0];
  }

  const rank = (percentile / 100) * (sortedValues.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  const weight = rank - lower;
  const loVal = sortedValues[lower];
  const hiVal = sortedValues[upper];
  return loVal + (hiVal - loVal) * weight;
}

/**
 * Computes deterministic latency distribution statistics from raw millisecond samples.
 * - Never mutates caller input.
 * - Returns zeroed metrics (`count: 0`) on empty input.
 * - Rejects non-finite or negative sample values with RangeError.
 *
 * @param {readonly number[]} samplesMs
 */
export function computeLatencyMetrics(samplesMs) {
  if (!Array.isArray(samplesMs)) {
    throw new TypeError("samplesMs must be an array of finite non-negative numbers.");
  }

  if (samplesMs.length === 0) {
    return {
      count: 0,
      min_ms: 0,
      max_ms: 0,
      mean_ms: 0,
      stddev_ms: 0,
      p50_ms: 0,
      p90_ms: 0,
      p95_ms: 0,
      p99_ms: 0,
    };
  }

  const sorted = new Array(samplesMs.length);
  let sum = 0;

  for (let i = 0; i < samplesMs.length; i += 1) {
    const val = samplesMs[i];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
      throw new RangeError(
        `Invalid latency sample at index ${i}: expected finite non-negative number, got ${String(val)}.`,
      );
    }
    sorted[i] = val;
    sum += val;
  }

  sorted.sort((a, b) => a - b);

  const count = sorted.length;
  const mean = sum / count;
  let varianceSum = 0;
  for (let i = 0; i < count; i += 1) {
    const diff = sorted[i] - mean;
    varianceSum += diff * diff;
  }
  const stddev = Math.sqrt(varianceSum / count);

  return {
    count,
    min_ms: roundMetric(sorted[0]),
    max_ms: roundMetric(sorted[count - 1]),
    mean_ms: roundMetric(mean),
    stddev_ms: roundMetric(stddev),
    p50_ms: roundMetric(computePercentile(sorted, 50)),
    p90_ms: roundMetric(computePercentile(sorted, 90)),
    p95_ms: roundMetric(computePercentile(sorted, 95)),
    p99_ms: roundMetric(computePercentile(sorted, 99)),
  };
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic Multilingual Statutory Corpus Generator
// ---------------------------------------------------------------------------

function createMulberry32(seed) {
  let state = seed >>> 0;
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DOMAIN_TOPICS = Object.freeze([
  {
    code: "tenancy",
    zhTitle: "房屋租赁合同法典基准",
    zhClause:
      "房屋租赁合同期内，当事人应当按照约定全面履行各自义务；未经双方协商一致，出租人不得单方面随意提高租金水平，亦不得以断水断电方式妨碍承租人正常居住使用。租赁期限届满承租人继续使用租赁物且出租人未提出异议的，原租赁合同继续有效但租赁期限为不定期。",
    zhKeywords: ["出租人", "承租人", "租金水平", "协商一致", "房屋租赁", "不定期租赁"],
    enTitle: "Residential Tenancy & Lease Regulation Benchmark",
    enClause:
      "During the fixed tenancy term, the lessor shall maintain the leased premises in habitable condition and may not impose a unilateral rent increase absent an express statutory adjustment mechanism or mutual written modification. Holdover possession without timely objection converts to a statutory periodic tenancy subject to statutory notice rules.",
    enKeywords: ["unilateral", "tenancy", "habitable", "lessor", "modification", "holdover"],
    deTitle: "Wohnraummietrecht Gesetzbuch Maßstab",
    deClause:
      "Der Vermieter kann die Zustimmung zu einer Erhöhung der Miete bis zur ortsüblichen Vergleichsmiete verlangen, wenn die Miete seit fünfzehn Monaten unverändert ist und die Kappungsgrenze von zwanzig vom Hundert innerhalb von drei Jahren eingehalten wird. Eine Staffelmiete oder Indexmiete schließt abweichende Erhöhungen nach Maßgabe des Gesetzes aus.",
    deKeywords: ["Mieterhöhung", "Vergleichsmiete", "Kappungsgrenze", "Vermieter", "Zustimmung", "Staffelmiete"],
    jaTitle: "借地借家法建物賃貸借基準",
    jaClause:
      "建物の借賃が土地若しくは建物に対する租税その他の負担の増減により、又は近傍同種の建物の借賃に比較して不相当となったときは、契約の条件にかかわらず、当事者は将来に向かって建物の借賃の額の増減を請求することができる。ただし、一定の期間建物の借賃を増額しない旨の特約がある場合にはその定めに従う。",
    jaKeywords: ["建物の借賃", "賃料増減請求", "賃貸人", "定期建物賃貸借", "相当額", "特約"],
  },
  {
    code: "privacy",
    zhTitle: "个人信息保护与数据合规法基准",
    zhClause:
      "处理个人信息应当遵循合法、正当、必要和诚信原则，并在事前以显著方式、清晰易懂的语言真实、准确、完整地向个人告知处理者的名称、联系方式、处理目的、处理方式以及个人行使查阅、复制、更正和删除权利的途径。向中华人民共和国境外提供个人信息的，应当通过安全评估、标准合同或者个人信息保护认证。",
    zhKeywords: ["个人信息", "跨境传输", "删除权利", "安全评估", "标准合同", "明示同意"],
    enTitle: "Federal Privacy & Protected Information Code Benchmark",
    enClause:
      "A covered entity shall furnish every individual with a plain-language notice of privacy practices describing permitted uses, disclosures of protected health information, right of access, right to erasure, retention schedules, breach notification windows, and cross-border transfer safeguards pursuant to applicable statutory standards.",
    enKeywords: ["protected health information", "erasure", "privacy practices", "breach notification", "safeguards", "retention"],
    deTitle: "Bundesdatenschutz und Informationssicherheit Maßstab",
    deClause:
      "Die Verarbeitung personenbezogener Daten bedarf einer ausdrücklichen gesetzlichen Rechtsgrundlage oder einer informierten Einwilligung der betroffenen Person. Betroffene haben Anspruch auf unverzügliche Auskunft, Berichtigung, Löschung und Einschränkung der Verarbeitung sowie auf transparente Unterrichtung über jede automatisierte Entscheidungsfindung.",
    deKeywords: ["Datenschutz", "Einwilligung", "Löschung", "personenbezogene", "Auskunft", "Rechtsgrundlage"],
    jaTitle: "個人情報保護及データ越境移転法基準",
    jaClause:
      "個人情報取扱事業者は、利用目的をできる限り特定し、あらかじめ本人の同意を得ないで特定された利用目的の達成に必要な範囲を超えて個人情報を取り扱ってはならない。外国にある第三者へ個人データを提供するときは、当該外国の個人情報保護制度に関する情報を提供し本人の同意を得るものとする。",
    jaKeywords: ["個人情報取扱事業者", "利用目的", "越境移転", "第三者提供", "開示請求", "安全管理措置"],
  },
  {
    code: "employment",
    zhTitle: "劳动合同与解雇保护法基准",
    zhClause:
      "用人单位应当按照劳动合同约定和国家规定，向劳动者及时足额支付劳动报酬。用人单位违法解除或者终止劳动合同，劳动者要求继续履行劳动合同的，用人单位应当继续履行；劳动者不要求继续履行或者劳动合同已经不能继续履行的，用人单位应当依照法定经济补偿标准的二倍向劳动者支付赔偿金。",
    zhKeywords: ["用人单位", "违法解除", "经济补偿", "劳动报酬", "竞业限制", "无固定期限"],
    enTitle: "Employment Rights & Unfair Dismissal Act Benchmark",
    enClause:
      "An employee has the statutory right not to be unfairly dismissed by an employer. Dismissal shall be automatically unfair regardless of qualifying service where the principal reason relates to whistleblowing, protected leave, health and safety reporting, or assertion of a statutory employment right within the prescribed tribunal filing period.",
    enKeywords: ["unfairly dismissed", "whistleblowing", "qualifying service", "tribunal", "severance", "statutory right"],
    deTitle: "Kündigungsschutz und Arbeitsvertragsgesetz Maßstab",
    deClause:
      "Die Kündigung des Arbeitsverhältnisses gegenüber einem Arbeitnehmer ist rechtsunwirksam, wenn sie sozial ungerechtfertigt ist. Will ein Arbeitnehmer geltend machen, dass eine Kündigung sozial ungerechtfertigt oder aus anderen Gründen rechtsunwirksam ist, so muss er innerhalb von drei Wochen nach Zugang der schriftlichen Kündigung Klage beim Arbeitsgericht erheben.",
    deKeywords: ["Kündigungsschutz", "Arbeitsverhältnis", "sozial ungerechtfertigt", "Arbeitsgericht", "Abfindung", "Betriebsrat"],
    jaTitle: "労働契約及不当解雇規制法基準",
    jaClause:
      "解雇は、客観的に合理的な理由を欠き、社会通念上相当であると認められない場合は、その権利を濫用したものとして無効とする。使用者は労働者を解雇しようとする場合においては、少なくとも三十日前にその予告をしなければならず、予告をしない使用者は三十日分以上の平均賃金を支払わなければならない。",
    jaKeywords: ["解雇権濫用", "客観的合理的理由", "解雇予告手当", "平均賃金", "有期労働契約", "懲戒処分"],
  },
  {
    code: "corporate",
    zhTitle: "公司治理与股东信义义务法基准",
    zhClause:
      "公司的董事、监事、高级管理人员对公司负有忠实义务和勤勉义务，应当采取措施避免自身利益与公司利益冲突，不得利用职权牟取不正当利益。股东会决议内容违反法律、行政法规的无效，召集程序或者表决方式违反法律、行政法规或者公司章程的，股东可以自决议作出之日起六十日内请求人民法院撤销。",
    zhKeywords: ["忠实义务", "勤勉义务", "股东会决议", "关联交易", "表决方式", "公司章程"],
    enTitle: "Corporate Governance & Fiduciary Duty Statute Benchmark",
    enClause:
      "Directors and corporate officers owe fiduciary duties of care and loyalty to the corporation and its shareholders. Interested-party transactions shall be voidable unless material conflict facts are disclosed and approved by a majority of disinterested directors or ratified by informed shareholder vote under applicable statutory standards.",
    enKeywords: ["fiduciary duties", "disinterested directors", "shareholder vote", "voidable", "corporate officers", "loyalty"],
    deTitle: "Aktiengesetz und Gesellschaftsrecht Maßstab",
    deClause:
      "Die Vorstandsmitglieder haben bei ihrer Geschäftsführung die Sorgfalt eines ordentlichen und gewissenhaften Geschäftsleiters anzuwenden. Über vertrauliche Angaben und Geheimnisse der Gesellschaft, namentlich Betriebs- oder Geschäftsgeheimnisse, haben sie Stillschweigen zu bewahren; bei Pflichtverletzungen haften sie der Gesellschaft als Gesamtschuldner auf Schadensersatz.",
    deKeywords: ["Geschäftsführung", "Sorgfaltspflicht", "Gesamtschuldner", "Aufsichtsrat", "Hauptversammlung", "Schadensersatz"],
    jaTitle: "会社法取締役善管注意義務基準",
    jaClause:
      "取締役は、法令及び定款並びに株主総会の決議を遵守し、株式会社のため忠実にその職務を行わなければならない。取締役が自己又は第三者のために株式会社と利益相反取引をしようとするときは、株主総会又は取締役会において当該取引につき重要な事実を開示し、その承認を受けなければならない。",
    jaKeywords: ["善管注意義務", "忠実義務", "利益相反取引", "取締役会承認", "株主代表訴訟", "特別背任"],
  },
  {
    code: "consumer",
    zhTitle: "消费者权益与格式条款规制法基准",
    zhClause:
      "采用格式条款订立合同的，提供格式条款的一方应当遵循公平原则确定当事人之间的权利和义务，并采取合理的方式提示对方注意免除或者减轻其责任等与对方有重大利害关系的条款。提供格式条款一方不合理地免除或者减轻其责任、加重对方责任、限制对方主要权利的，该格式条款无效。",
    zhKeywords: ["格式条款", "惩罚性赔偿", "提示说明", "免除责任", "消费者权益", "重大利害关系"],
    enTitle: "Consumer Protection & Unfair Contract Terms Act Benchmark",
    enClause:
      "A standard-form consumer contract term is unfair and unenforceable if, contrary to the requirement of good faith, it causes a significant imbalance in the parties' rights and obligations to the detriment of the consumer. Any purported exclusion of statutory liability for death, personal injury, or fraudulent misrepresentation is void.",
    enKeywords: ["standard-form", "significant imbalance", "good faith", "unenforceable", "misrepresentation", "detriment"],
    deTitle: "Verbraucherschutz und AGB Kontrolle Maßstab",
    deClause:
      "Bestimmungen in Allgemeinen Geschäftsbedingungen sind unwirksam, wenn sie den Vertragspartner des Verwenders entgegen den Geboten von Treu und Glauben unangemessen benachteiligen. Eine unangemessene Benachteiligung kann sich auch daraus ergeben, dass die Bestimmung nicht klar und verständlich ist oder wesentliche Grundgedanken der gesetzlichen Regelung verletzt.",
    deKeywords: ["Geschäftsbedingungen", "Treu und Glauben", "unangemessen", "Verbraucherschutz", "Widerrufsrecht", "unwirksam"],
    jaTitle: "消費者契約法不当条項規制基準",
    jaClause:
      "事業者の債務不履行により消費者に生じた損害を賠償する責任の全部を免除し、又は当該事業者にその責任の有無を決定する権限を付与する消費者契約の条項は無効とする。消費者の利益を一方的に害する不当な条項及び取消権の行使期間に関する特則は法定の基準に従い判断される。",
    jaKeywords: ["消費者契約", "債務不履行", "損害賠償免除", "不当条項", "取消権", "重要事項不実告知"],
  },
  {
    code: "intellectual_property",
    zhTitle: "知识产权保护与商业秘密法基准",
    zhClause:
      "经营者不得实施以盗窃、贿赂、欺诈、胁迫、电子侵入或者其他不正当手段获取权利人的商业秘密的行为。故意侵害他人知识产权，情节严重的，被侵权人有权请求在按照权利人实际损失或者侵权人违法所得确定数额的一倍以上五倍以下确定惩罚性赔偿数额，并可依法申请诉前行为保全。",
    zhKeywords: ["商业秘密", "电子侵入", "行为保全", "知识产权", "实际损失", "不正当手段"],
    enTitle: "Intellectual Property & Trade Secrets Act Benchmark",
    enClause:
      "Misappropriation of a trade secret acquired through improper means or breach of a duty of confidentiality entitles the owner to injunctive relief, compensatory damages, unjust enrichment disgorgement, and exemplary damages for willful and malicious misappropriation subject to statutory whistleblower immunity rules.",
    enKeywords: ["misappropriation", "trade secret", "injunctive relief", "disgorgement", "exemplary damages", "whistleblower"],
    deTitle: "Geschäftsgeheimnis und Urheberrechtsgesetz Maßstab",
    deClause:
      "Ein Geschäftsgeheimnis darf nicht durch unbefugten Zugang, unbefugte Aneignung oder Kopieren von Dokumenten, Gegenständen, Materialien, Stoffen oder elektronischen Dateien erlangt werden. Der Inhaber eines Geschäftsgeheimnisses kann den Rechtsverletzer auf Beseitigung der Beeinträchtigung, Unterlassung, Auskunft und Schadensersatz in Anspruch nehmen.",
    deKeywords: ["Geschäftsgeheimnis", "Unterlassung", "Rechtsverletzer", "Urheberrecht", "Vervielfältigung", "Lizenzanalogie"],
    jaTitle: "不正競争防止法及営業秘密保護基準",
    jaClause:
      "秘密として管理されている生産方法、販売方法その他の事業活動に有用な技術上又は営業上の情報であって公然と知られていないものを不正の手段により取得し、又は使用し若しくは開示する行為は不正競争に該当し、差止請求権及び損害賠償請求権の対象となる。",
    jaKeywords: ["営業秘密", "秘密管理性", "不正競争", "差止請求権", "有用性", "非公知性"],
  },
  {
    code: "arbitration",
    zhTitle: "民事诉讼举证责任与商事仲裁法基准",
    zhClause:
      "当事人对自己提出的主张，有责任提供证据；电子数据应当提交原始载体，提交原始载体确有困难的可以提交复制件并说明来源及完整性验证方式。当事人在合同中订立有效仲裁条款的，一方向人民法院起诉且未声明有仲裁协议的，另一方在首次开庭前提交仲裁协议的，人民法院应当驳回起诉。",
    zhKeywords: ["举证责任", "电子数据", "原始载体", "仲裁协议", "驳回起诉", "证据保全"],
    enTitle: "Commercial Arbitration & Evidentiary Procedure Code Benchmark",
    enClause:
      "A court seized of an action in a matter covered by a valid arbitration agreement shall refer the parties to arbitration unless it finds the agreement null and void, inoperative, or incapable of being performed. Electronic records require proof of system integrity, chain of custody, and timely legal-hold preservation to avoid spoliation sanctions.",
    enKeywords: ["arbitration agreement", "spoliation", "chain of custody", "legal-hold", "inoperative", "evidentiary"],
    deTitle: "Zivilprozessordnung und Schiedsverfahrensrecht Maßstab",
    deClause:
      "Hat das Gericht über eine Klage in einer Angelegenheit zu entscheiden, für die eine wirksame Schiedsvereinbarung besteht, so hat es die Klage auf rechtzeitige Rüge des Beklagten als unzulässig abzuweisen. Die Beweislast für rechtsbegründende Tatsachen trägt grundsätzlich der Anspruchsteller nach Maßgabe der freien richterlichen Beweiswürdigung.",
    deKeywords: ["Schiedsvereinbarung", "Beweislast", "Beweiswürdigung", "Zivilprozessordnung", "Schiedsspruch", "Vollstreckung"],
    jaTitle: "民事訴訟法証拠保全及仲裁法基準",
    jaClause:
      "有効な仲裁合意の対象となる民事上の紛争について訴えが提起されたときは、受訴裁判所は被告の申立てにより訴えを却下しなければならない。電磁的記録を証拠として提出する当事者は、その作成経緯及び改ざん防止措置の真正性を疎明し、法定の証拠保全手続に従うものとする。",
    jaKeywords: ["仲裁合意", "受訴裁判所", "電磁的記録", "証拠保全手続", "立証責任", "執行決定"],
  },
  {
    code: "tax_regulatory",
    zhTitle: "行政处罚时效与跨境税务合规法基准",
    zhClause:
      "行政机关实施行政处罚应当坚持过罚相当原则，事实不清、证据不足的不得给予行政处罚；违法行为在二年内未被发现的不再给予行政处罚，涉及公民生命健康安全、金融安全且有危害后果的延长至五年。跨境关联交易不符合独立交易原则而减少应纳税所得额的，税务机关有权按照合理方法进行纳税调整。",
    zhKeywords: ["过罚相当", "行政处罚", "独立交易原则", "纳税调整", "追诉时效", "听证程序"],
    enTitle: "Administrative Enforcement & Cross-Border Tax Compliance Code",
    enClause:
      "An enforcement agency shall provide written notice of alleged violations, opportunity for administrative hearing, and reasoned proportionality findings prior to imposing civil monetary penalties. Controlled cross-border transactions must satisfy the arm's-length transfer pricing standard under applicable bilateral tax treaties.",
    enKeywords: ["administrative hearing", "proportionality", "monetary penalties", "transfer pricing", "arm's-length", "tax treaties"],
    deTitle: "Verwaltungsverfahrensgesetz und Außensteuerrecht Maßstab",
    deClause:
      "Bevor ein Verwaltungsakt erlassen wird, der in Rechte eines Beteiligten eingreift, ist diesem Gelegenheit zu geben, sich zu den für die Entscheidung erheblichen Tatsachen zu äußern. Werden Einkünfte eines Steuerpflichtigen aus Geschäftsbeziehungen zum Ausland mit nahestehenden Personen durch unangemessene Verrechnungspreise gemindert, sind sie nach dem Fremdvergleichsgrundsatz zu berichtigen.",
    deKeywords: ["Verwaltungsakt", "Fremdvergleichsgrundsatz", "Verrechnungspreise", "Anhörung", "Verhältnismäßigkeit", "Außensteuerrecht"],
    jaTitle: "行政手続法不利益処分及移転価格税制基準",
    jaClause:
      "行政庁は、不利益処分をしようとする場合には、名あて人となるべき者について意見陳述のための聴聞又は弁明の機会の付与の手続を執らなければならない。法人が国外関連者との間で独立企業間価格と異なる対価の額で取引を行ったときは、当該取引は独立企業間価格で行われたものとみなして課税所得を算定する。",
    jaKeywords: ["不利益処分", "聴聞手続", "独立企業間価格", "国外関連者", "移転価格税制", "行政指導"],
  },
]);

const JURISDICTIONS = Object.freeze([
  {
    jurisdiction_id: "cn-mainland",
    canonical_name: "China (Mainland)",
    scope_kind: "national",
    parent_jurisdiction_id: null,
    territorial_reach: "People's Republic of China (Mainland)",
    historical_names: [],
    aliases: ["CN"],
    iso_code_optional: "CN",
    source_id: "BENCH_CN",
    language: "zh-Hans",
    issuing_body: "Benchmark Legislature (CN)",
  },
  {
    jurisdiction_id: "us-federal",
    canonical_name: "United States (Federal)",
    scope_kind: "national",
    parent_jurisdiction_id: null,
    territorial_reach: "United States of America",
    historical_names: [],
    aliases: ["US"],
    iso_code_optional: "US",
    source_id: "BENCH_US",
    language: "en",
    issuing_body: "Benchmark Legislature (US)",
  },
  {
    jurisdiction_id: "de-federal",
    canonical_name: "Germany (Federal)",
    scope_kind: "national",
    parent_jurisdiction_id: null,
    territorial_reach: "Federal Republic of Germany",
    historical_names: [],
    aliases: ["DE"],
    iso_code_optional: "DE",
    source_id: "BENCH_DE",
    language: "de",
    issuing_body: "Benchmark Legislature (DE)",
  },
  {
    jurisdiction_id: "jp-national",
    canonical_name: "Japan (National)",
    scope_kind: "national",
    parent_jurisdiction_id: null,
    territorial_reach: "Japan",
    historical_names: [],
    aliases: ["JP"],
    iso_code_optional: "JP",
    source_id: "BENCH_JP",
    language: "ja",
    issuing_body: "Benchmark Legislature (JP)",
  },
]);

const EXTRA_VOCAB = Object.freeze({
  "zh-Hans": [
    "合同严守", "违约责任", "损害赔偿", "诉讼时效", "不可抗力", "情势变更",
    "诚实信用", "公序良俗", "管辖法院", "仲裁庭", "行政复议", "司法解释",
    "特别规定", "过渡期安排", "书面通知", "送达回证", "法定代表人", "连带责任",
    "举证倒置", "质证意见", "保全担保", "执行异议", "合规审查", "风险评估",
    "数据脱敏", "主体资格", "效力层级", "但书例外", "溯及力", "善意取得",
    "留置权", "抵押登记", "保证期间", "代位权", "撤销权", "法定解除",
  ],
  en: [
    "proportionality", "jurisdiction", "limitation", "indemnification",
    "severability", "enforceability", "restitution", "remediation",
    "admissibility", "presumption", "subrogation", "estoppel",
    "waiver", "forfeiture", "injunction", "declaratory",
    "arbitrability", "reciprocity", "preemption", "extraterritorial",
    "accountability", "confidentiality", "authentication", "corroboration",
    "compliance", "derogation", "transitional", "retroactivity",
    "commencement", "certification", "supervisory", "enforcement",
    "fiduciary", "materiality", "nonwaivable", "conspicuous",
  ],
  de: [
    "Verhältnismäßigkeit", "Zuständigkeit", "Verjährungsfrist", "Haftungsbegrenzung",
    "Salvatorische", "Durchsetzbarkeit", "Rückabwicklung", "Nachbesserung",
    "Zulässigkeit", "Beweisvermutung", "Forderungsübergang", "Treuwidrigkeit",
    "Verzichtserklärung", "Verwirkung", "Einstweilige", "Feststellungsklage",
    "Schiedsfähigkeit", "Gegenseitigkeit", "Vorrangregelung", "Rechtsverordnung",
    "Rechenschaftspflicht", "Verschwiegenheit", "Beurkundung", "Glaubhaftmachung",
    "Aufsichtsbehörde", "Ausnahmeregelung", "Übergangsvorschrift", "Rückwirkungsverbot",
    "Inkrafttreten", "Bescheinigung", "Ordnungswidrigkeit", "Zwangsvollstreckung",
    "Treuepflicht", "Wesentlichkeit", "Unabdingbarkeit", "Transparenzgebot",
  ],
  ja: [
    "信義誠実", "債務不履行", "損害賠償", "消滅時効", "不可抗力", "事情変更",
    "公序良俗", "専属管轄", "仲裁判断", "行政不服審査", "最高裁判例", "経過措置",
    "特別規定", "書面通知", "内容証明", "代表取締役", "連帯債務", "立証責任転換",
    "書証成立", "仮処分命令", "強制執行", "法令遵守", "影響評価", "匿名加工",
    "当事者適格", "効力優劣", "ただし書例外", "遡及適用", "即時取得", "留置権",
    "抵当権登記", "保証極度額", "債権者代位", "詐害行為取消", "法定解除", "同時履行",
  ],
});

const SUBCHAPTER_SUPPLEMENTS = Object.freeze({
  "zh-Hans": [
    "第一款 适用范围与定义规则：本编规定适用于全国范围内依法设立的民事主体与经营机构，法律另有特别规定的依照其规定；合同条款存在两种以上解释的，应当作出不利于提供格式条款一方的解释，并结合交易习惯与诚实信用原则确定权利义务边界。",
    "第二款 程序期限与通知义务：当事人行使法定异议权、撤销权或者解除权时，应当在法定期限内以可留痕书面方式送达相对人，并完整保留原始电子数据载体、支付凭证、往来函件及送达回执以备后续行政调解、仲裁或者司法审理查验。",
    "第三款 例外但书与举证分配：除不可抗力、情势变更或者法律明文豁免情形外，主张权利变动、法定抗辩或者免责事由的一方应当就法定构成要件承担充分举证责任；法律规定举证责任倒置的，从其特别规定。",
    "第四款 法律后果与救济衔接：违反本条强行性规定的合同约定自始无效，受损方除请求继续履行、采取补救措施或者赔偿实际损失外，还可以依法向有关主管行政机关投诉举报、申请人民调解或者提起仲裁与民事诉讼。",
  ],
  en: [
    "Subsection (a) Scope and Statutory Definitions: This section governs all covered actors, commercial transactions, regulated entities, and statutory instruments within federal jurisdiction unless an express statutory carve-out or sector-specific exemption applies under governing law.",
    "Subsection (b) Notice, Timing, and Recordkeeping: Any party invoking a statutory remedy, affirmative defense, or contractual adjustment shall deliver dated written notice within the prescribed period and preserve authentic electronic records with verifiable cryptographic metadata and chain-of-custody logs.",
    "Subsection (c) Statutory Provisos and Burden of Proof: Provided that nothing herein shall abridge non-waivable statutory protections, procedural due process, or mandatory public-policy floors; the party asserting an affirmative exemption or safe harbor bears the burden of proof.",
    "Subsection (d) Remedies and Administrative Coordination: Contractual terms inconsistent with mandatory provisions of this part are void to the extent of the conflict without impairing residual statutory remedies, administrative enforcement authority, or judicial review.",
  ],
  de: [
    "Absatz 1 Anwendungsbereich und Begriffsbestimmungen: Diese Vorschrift gilt für sämtliche Rechtsverhältnisse, Dauerschuldverhältnisse und geschäftlichen Handlungen im räumlichen Geltungsbereich des Bundesgesetzes, soweit spezialgesetzliche Normen oder zwingende unionsrechtliche Vorgaben nichts Abweichendes bestimmen.",
    "Absatz 2 Schriftform, Fristen und Nachweispflichten: Erklärungen zur Ausübung gesetzlicher Gestaltungs-, Widerrufs- oder Widerspruchsrechte bedürfen der nachweisbaren Textform unter Wahrung der gesetzlichen Überlegungs-, Ausschluss- und Verjährungsfristen sowie ordnungsgemäßer Dokumentationspflichten.",
    "Absatz 3 Ausnahmetatbestände und Beweislast: Wer sich auf einen gesetzlichen Ausnahmetatbestand, eine Verwirkung oder ein Leistungsverweigerungsrecht beruft, trägt hierfür die volle Darlegungs- und Beweislast nach den Grundsätzen der Zivilprozessordnung.",
    "Absatz 4 Rechtsfolgen und Unabdingbarkeit: Zum Nachteil des geschützten Vertragspartners abweichende Vereinbarungen sind insoweit unwirksam; weitergehende Schadensersatz-, Beseitigungs-, Unterlassungs- und Aufsichtsansprüche bleiben hiervon unberührt.",
  ],
  ja: [
    "第一項 適用範囲及び定義規定：本条の規定は、法令に別段の定めがある場合を除き、日本国内において成立し又は効力を生ずる対象取引及び当事者関係に適用するものとし、条項の解釈に疑義が生じたときは信義誠実の原則及び取引通念に従い合理的に判断する。",
    "第二項 書面通知及び期間計算：法定の異議申立て、取消権又は解除権を行使しようとする当事者は、法定の除斥期間又は消滅時効の満了前に、到達の事実を確認できる書面又は電磁的記録により相手方に通知し原始記録を保全しなければならない。",
    "第三項 ただし書例外及び立証責任：ただし、不可抗力、事情変更その他やむを得ない事由があるときはこの限りでなく、免責事由、抗弁又は特約の成立を主張する当事者がその要件事実及び適用前提を立証する責任を負う。",
    "第四項 強行法規違反の効力と救済手続：本条の強行規定に反する特約はその限度において無効とし、当事者は履行請求及び損害賠償請求のほか、所管行政機関への申出、調停及び裁判外紛争解決手続並びに訴訟手続を利用することができる。",
  ],
});

const CJK_RARE_SYLLABLES = [
  "甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸",
  "子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉",
  "戌", "亥", "乾", "坤", "震", "巽", "坎", "离", "艮", "兑",
  "枢", "衡", "玑", "璇", "瑶", "璐", "瑾", "瑜", "珏", "玮",
];

const JA_RARE_SYLLABLES = [
  "甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸",
  "松", "竹", "梅", "桜", "楓", "柳", "椿", "葵", "藤", "菊",
  "鶴", "亀", "鷹", "鷲", "鴎", "燕", "雀", "鳩", "鷺", "鴻",
  "嶺", "渓", "岬", "渚", "巌", "瀬", "淵", "礁", "丘", "原",
];

function buildSourceRecord(jur) {
  return {
    source_id: jur.source_id,
    name: `${jur.canonical_name} Benchmark Source`,
    region: jur.jurisdiction_id === "cn-mainland" || jur.jurisdiction_id === "jp-national" ? "Asia" : "Global",
    jurisdiction_id: jur.jurisdiction_id,
    jurisdiction_label: jur.canonical_name,
    jurisdiction_scope: "national",
    publisher_kind: "official_government",
    publisher_name: jur.issuing_body,
    corpus_focus: "Synthetic multilingual statutory benchmark corpus",
    source_url: `https://benchmark.example.org/${jur.jurisdiction_id}`,
    documentation_url: `https://benchmark.example.org/${jur.jurisdiction_id}/docs`,
    priority: "P0",
    seed_source: true,
    lifecycle_status: "fixture_verified",
    operational_ingestion_gate: "permitted_open",
    probe_date: "2026-12-20",
    probe_evidence_ref: null,
    fixture_refs: [],
    capabilities: {
      discovery_doc_review: "verified",
      live_search: "yes",
      metadata: "yes",
      full_text: "yes",
      anchors: "provision",
      languages: [jur.language],
      translation_semantics: "original",
      history_mode: "in_force_timeline",
      date_semantics: "effective_from",
      legislative_status: "official",
      citations: "structured",
      freshness_updates: "periodic",
      authentication: "none",
      rights: {
        license_evidence_url: "https://benchmark.example.org/license",
        text_rights: "public_domain",
        database_rights: "open",
        editorial_rights: "none",
        robots_txt_policy: "permitted",
      },
      observed_coverage_dates: { from: "2020-01-01", to: null, note: "synthetic benchmark" },
      tested_doc_types: ["statute"],
      caveats: [],
    },
  };
}

function buildWorkCatalog() {
  const works = [];
  for (const jur of JURISDICTIONS) {
    for (let dIdx = 0; dIdx < DOMAIN_TOPICS.length; dIdx += 1) {
      const domain = DOMAIN_TOPICS[dIdx];
      const workId = `work_${jur.language.replace("-", "_")}_${domain.code}`;
      const versionId = `ver_${jur.language.replace("-", "_")}_${domain.code}_2024`;
      const renditionId = `ren_${jur.language.replace("-", "_")}_${domain.code}`;
      const snapshotId = `snap_${jur.language.replace("-", "_")}_${domain.code}`;
      const snapshotHash = sha256Hex(`snapshot:${workId}:v2024`);

      let title;
      let baseClause;
      let keywords;
      if (jur.language === "zh-Hans") {
        title = domain.zhTitle;
        baseClause = domain.zhClause;
        keywords = domain.zhKeywords;
      } else if (jur.language === "en") {
        title = domain.enTitle;
        baseClause = domain.enClause;
        keywords = domain.enKeywords;
      } else if (jur.language === "de") {
        title = domain.deTitle;
        baseClause = domain.deClause;
        keywords = domain.deKeywords;
      } else {
        title = domain.jaTitle;
        baseClause = domain.jaClause;
        keywords = domain.jaKeywords;
      }

      works.push({
        workId,
        versionId,
        renditionId,
        snapshotId,
        snapshotHash,
        jurisdiction: jur,
        domainCode: domain.code,
        title,
        baseClause,
        keywords,
        effectiveFrom: dIdx % 2 === 0 ? "2021-01-01" : "2024-07-01",
      });
    }
  }
  return works;
}

/**
 * Generates deterministic, realistic multi-paragraph provisions (~1.6–2.1 KB UTF-8 each)
 * evenly distributed across CJK (`zh-Hans`), English (`en`), German (`de`), and
 * Japanese (`ja`) with unique rare tail tokens embedded near the end of each provision.
 */
function buildProvisionAt(index, works, rand) {
  const work = works[index % works.length];
  const lang = work.jurisdiction.language;
  const articleNum = Math.floor(index / works.length) + 1;
  const vocab = EXTRA_VOCAB[lang];
  const supps = SUBCHAPTER_SUPPLEMENTS[lang];

  // Pick 6 deterministic vocabulary terms per provision for realistic lexical breadth
  const picked = [];
  for (let k = 0; k < 6; k += 1) {
    picked.push(vocab[Math.floor(rand() * vocab.length)]);
  }
  // Pick a deterministic subset of domain keywords (so not every row matches every keyword -> realistic selectivity)
  const kwA = work.keywords[articleNum % work.keywords.length];
  const kwB = work.keywords[(articleNum + 2) % work.keywords.length];
  const subChapter = (articleNum % 8) + 1;
  const sectionCode = `S${String(subChapter).padStart(2, "0")}-${String((articleNum % 25) + 1).padStart(2, "0")}`;

  let anchor;
  let rareToken;
  let text;
  let parentHeadings;

  if (lang === "zh-Hans") {
    anchor = `第${articleNum}条`;
    const s1 = CJK_RARE_SYLLABLES[index % CJK_RARE_SYLLABLES.length];
    const s2 = CJK_RARE_SYLLABLES[Math.floor(index / CJK_RARE_SYLLABLES.length) % CJK_RARE_SYLLABLES.length];
    const s3 = CJK_RARE_SYLLABLES[Math.floor(index / 1600) % CJK_RARE_SYLLABLES.length];
    rareToken = `${s1}${s2}${s3}款${index + 1}专号`;
    parentHeadings = [`第${subChapter}章 ${work.domainCode}`, `第${(articleNum % 4) + 1}节`];
    text = [
      `${anchor}【${kwA}与${kwB}】${work.baseClause}`,
      supps[0],
      supps[1],
      supps[2],
      supps[3],
      `本条适用关键词：${picked.join("、")}，关联编码 ${sectionCode}，具体要件遵循第${subChapter}章规范。`,
      `本条末尾稀缺条款标记：${rareToken}，适用日期基准 ${work.effectiveFrom}。`,
    ].join(" ");
  } else if (lang === "en") {
    anchor = `Sec. ${subChapter}.${articleNum}`;
    rareToken = `rareproviso${index + 1}en`;
    parentHeadings = [`Chapter ${subChapter}`, `Part ${100 + (articleNum % 40)}`];
    text = [
      `Section ${subChapter}.${articleNum} (${kwA}; ${kwB}). ${work.baseClause}`,
      supps[0],
      supps[1],
      supps[2],
      supps[3],
      `Applicable statutory elements include ${picked.join(", ")} under reference code ${sectionCode} (chapter ${subChapter}).`,
      `Tail statutory exception token: ${rareToken}; effective date ${work.effectiveFrom}.`,
    ].join(" ");
  } else if (lang === "de") {
    anchor = `§ ${articleNum}`;
    rareToken = `Sonderklausel${index + 1}DE`;
    parentHeadings = [`Abschnitt ${subChapter}`, `Untertitel ${(articleNum % 4) + 1}`];
    text = [
      `§ ${articleNum} (${kwA} und ${kwB}). ${work.baseClause}`,
      supps[0],
      supps[1],
      supps[2],
      supps[3],
      `Maßgebliche Tatbestandsmerkmale: ${picked.join(", ")} gemäß Kennziffer ${sectionCode} (Abschnitt ${subChapter}).`,
      `Schlussbestimmung Sondertatbestand: ${rareToken}; Inkrafttreten ${work.effectiveFrom}.`,
    ].join(" ");
  } else {
    anchor = `第${articleNum}条`;
    const j1 = JA_RARE_SYLLABLES[index % JA_RARE_SYLLABLES.length];
    const j2 = JA_RARE_SYLLABLES[Math.floor(index / JA_RARE_SYLLABLES.length) % JA_RARE_SYLLABLES.length];
    const j3 = JA_RARE_SYLLABLES[Math.floor(index / 1600) % JA_RARE_SYLLABLES.length];
    rareToken = `${j1}${j2}${j3}項${index + 1}特号`;
    parentHeadings = [`第${subChapter}章`, `第${(articleNum % 4) + 1}節`];
    text = [
      `${anchor}（${kwA}及び${kwB}）${work.baseClause}`,
      supps[0],
      supps[1],
      supps[2],
      supps[3],
      `本条適用要素：${picked.join("・")}、分類番号 ${sectionCode}（第${subChapter}章）。`,
      `末尾希少規定識別子：${rareToken}、施行日基準 ${work.effectiveFrom}。`,
    ].join(" ");
  }

  return {
    fragmentId: `frag_${lang.replace("-", "_")}_${index + 1}`,
    work,
    lang,
    anchor,
    parentHeadings,
    sequenceIndex: articleNum,
    text,
    rareToken,
    sectionCode,
    kwA,
    kwB,
    pickedA: picked[0],
    pickedB: picked[1],
  };
}

function measureSqliteTotalBytes(dbPath) {
  let total = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const candidate = `${dbPath}${suffix}`;
    try {
      total += fs.statSync(candidate).size;
    } catch {
      // sidecar absent after VACUUM/close
    }
  }
  return total;
}

function insertParentMetadata(db, works) {
  for (const jur of JURISDICTIONS) {
    db.upsertJurisdiction({
      jurisdiction_id: jur.jurisdiction_id,
      canonical_name: jur.canonical_name,
      scope_kind: jur.scope_kind,
      parent_jurisdiction_id: jur.parent_jurisdiction_id,
      territorial_reach: jur.territorial_reach,
      historical_names: jur.historical_names,
      aliases: jur.aliases,
      iso_code_optional: jur.iso_code_optional,
    });
    db.upsertSource(buildSourceRecord(jur));
  }

  for (const w of works) {
    db.upsertSnapshot({
      snapshot_id: w.snapshotId,
      source_id: w.jurisdiction.source_id,
      source_url: `https://benchmark.example.org/raw/${w.workId}`,
      final_url: `https://benchmark.example.org/raw/${w.workId}`,
      retrieved_at: "2026-12-20T00:00:00Z",
      http_status: 200,
      content_type: "application/json",
      byte_length: 1024,
      sha256: w.snapshotHash,
      storage_ref: `benchmark/${w.workId}.json`,
      fixture_backed: false,
      rights_note: "Synthetic benchmark corpus",
      license_url: "https://benchmark.example.org/license",
    });

    db.upsertWork({
      work_id: w.workId,
      jurisdiction_id: w.jurisdiction.jurisdiction_id,
      issuing_body: w.jurisdiction.issuing_body,
      document_kind: "statute",
      authority_level: "primary_legislation",
      authority_evidence: "Synthetic benchmark primary legislation",
      publisher_identifiers: { code: w.workId },
      canonical_title: w.title,
      original_language: w.jurisdiction.language,
      workspace_scope: "public",
      source_id: w.jurisdiction.source_id,
      official_url: `https://benchmark.example.org/work/${w.workId}`,
    });

    db.upsertVersion({
      version_id: w.versionId,
      work_id: w.workId,
      version_label: "v2024",
      publisher_version_id: "rev-2024",
      enacted_date: w.effectiveFrom,
      published_date: w.effectiveFrom,
      effective_from: w.effectiveFrom,
      effective_to: null,
      decision_date: null,
      observed_at: "2026-12-20T00:00:00Z",
      temporal_granularity: "day",
      temporal_uncertainty: null,
      status: "in_force",
      status_source: w.jurisdiction.source_id,
      history_mode: "in_force_timeline",
      is_latest_in_history: true,
      supported_history_range: {
        from: w.effectiveFrom,
        to: null,
        complete: true,
        note: "Synthetic benchmark timeline",
      },
    });

    db.upsertRendition({
      rendition_id: w.renditionId,
      version_id: w.versionId,
      language: w.jurisdiction.language,
      rendition_kind: "original_authoritative",
      source_rendition_id: null,
      official_url: `https://benchmark.example.org/ren/${w.renditionId}`,
      content_type: "text/plain",
    });
  }
}

/**
 * Builds the `001` full-text ordinary FTS5 baseline SQLite DB and the `002`
 * lightweight contentless-delete FTS5 + `fts_docmap` DB, then measures:
 *   - On-disk SQLite sizes and reduction percentage (after VACUUM)
 *   - Cold start time (re-opening DB from disk + migrate check + first search)
 *   - Warm search latency distribution (p50 / p90 / p95 / p99 / min / max / mean)
 *   - 100% rare-tail-term recall across CJK (zh-Hans), EN, DE, and JA
 *   - Peak process RSS (MB) and indexing throughput
 *
 * @param {object} [options]
 * @param {number} [options.provisions=50000]
 * @param {number} [options.queries=200]
 * @param {number} [options.seed=20261220]
 * @param {number} [options.rareProbesPerLanguage=12]
 * @param {boolean} [options.verifyDeleteVacuum=false]
 */
export async function runIndexScaleBenchmark(options = {}) {
  const provisions = Math.max(
    32,
    Math.trunc(options.provisions ?? DEFAULT_BENCHMARK_PROVISIONS),
  );
  const queries = Math.max(
    8,
    Math.trunc(options.queries ?? DEFAULT_BENCHMARK_QUERIES),
  );
  const seed = Math.trunc(options.seed ?? DEFAULT_BENCHMARK_SEED);
  const rareProbesPerLanguage = Math.max(
    2,
    Math.trunc(options.rareProbesPerLanguage ?? 12),
  );
  const verifyDeleteVacuum = Boolean(options.verifyDeleteVacuum ?? false);

  let peakRssBytes = process.memoryUsage.rss();
  const sampleRss = () => {
    const cur = process.memoryUsage.rss();
    if (cur > peakRssBytes) peakRssBytes = cur;
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "law-mcp-scale-bench-"));
  const baselineDbPath = path.join(tmpDir, "001-baseline-full.db");
  const lightDbPath = path.join(tmpDir, "002-lightweight-contentless.db");

  const works = buildWorkCatalog();
  const migration001Sql = fs.readFileSync(
    path.join(WORKSPACE_ROOT, "src", "storage", "migrations", "001_initial_schema.sql"),
    "utf8",
  );

  // Select evenly spaced probe indices across the entire corpus for each language
  const rareTargets = [];
  const querySeeds = [];
  const totalProbesTarget = Math.min(provisions, rareProbesPerLanguage * 4);
  const probeStride = Math.max(1, Math.floor(provisions / totalProbesTarget));
  const querySampleStride = Math.max(1, Math.floor(provisions / Math.min(provisions, queries)));

  let totalRawTextBytes = 0;
  let sqliteVersion = "unknown";

  try {
    // -----------------------------------------------------------------------
    // Phase 1: Build 001 Full-Text Ordinary FTS5 Baseline DB
    // -----------------------------------------------------------------------
    const baselineStartNs = process.hrtime.bigint();
    const baselineRand = createMulberry32(seed);
    const baselineDb = new LegalDatabase(baselineDbPath);

    try {
      sqliteVersion = String(
        baselineDb.db.prepare("SELECT sqlite_version() AS v").get().v,
      );
      baselineDb.db.exec(migration001Sql);

      baselineDb.transaction(() => {
        insertParentMetadata(baselineDb, works);

        const insFrag = baselineDb.db.prepare(
          `INSERT INTO fragments (
            fragment_id, rendition_id, version_id, work_id, anchor,
            parent_headings_json, sequence_index, original_text, normalized_text,
            normalization_version, extraction_method, is_ocr, uncertainty_spans_json,
            official_url, snapshot_hash, text_authority
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synthetic_benchmark', 0, '[]', NULL, ?, 'authoritative_text')`,
        );
        const insCjk = baselineDb.db.prepare(
          `INSERT INTO fts_cjk_bigram (
            fragment_id, work_id, version_id, workspace_scope,
            title_bigrams, anchor_bigrams, body_bigrams
          ) VALUES (?, ?, ?, 'public', ?, ?, ?)`,
        );
        const insLat = baselineDb.db.prepare(
          `INSERT INTO fts_latin_porter (
            fragment_id, work_id, version_id, workspace_scope,
            title_text, anchor_text, body_text
          ) VALUES (?, ?, ?, 'public', ?, ?, ?)`,
        );

        for (let i = 0; i < provisions; i += 1) {
          const p = buildProvisionAt(i, works, baselineRand);
          const norm = normalizeLegalText(p.text);
          const textBytes = Buffer.byteLength(p.text, "utf8");
          totalRawTextBytes += textBytes;

          const titleField = normalizeLegalText(`${p.work.title} ${p.work.workId}`);
          const anchorField = normalizeLegalText(
            `${p.anchor} ${p.parentHeadings.join(" ")}`,
          );

          insFrag.run(
            p.fragmentId,
            p.work.renditionId,
            p.work.versionId,
            p.work.workId,
            p.anchor,
            JSON.stringify(p.parentHeadings),
            p.sequenceIndex,
            p.text,
            norm,
            NORMALIZATION_VERSION,
            p.work.snapshotHash,
          );
          insCjk.run(
            p.fragmentId,
            p.work.workId,
            p.work.versionId,
            tokenizeCjkBigrams(titleField),
            tokenizeCjkBigrams(anchorField),
            tokenizeCjkBigrams(norm),
          );
          insLat.run(
            p.fragmentId,
            p.work.workId,
            p.work.versionId,
            titleField,
            anchorField,
            norm,
          );

          if ((i + 1) % 5000 === 0) sampleRss();
        }
      });

      baselineDb.db.exec("INSERT INTO fts_cjk_bigram(fts_cjk_bigram) VALUES('optimize');");
      baselineDb.db.exec("INSERT INTO fts_latin_porter(fts_latin_porter) VALUES('optimize');");
      baselineDb.db.exec("ANALYZE;");
      baselineDb.vacuum();
      sampleRss();
    } finally {
      baselineDb.close();
    }
    const baselineBuildMs = Number(process.hrtime.bigint() - baselineStartNs) / 1e6;
    const baselineDbBytes = measureSqliteTotalBytes(baselineDbPath);

    // -----------------------------------------------------------------------
    // Phase 2: Build 002 Contentless-Delete FTS5 + fts_docmap Lightweight DB
    // -----------------------------------------------------------------------
    const lightStartNs = process.hrtime.bigint();
    const lightRand = createMulberry32(seed);
    const lightDb = new LegalDatabase(lightDbPath);

    try {
      lightDb.migrate();

      lightDb.transaction(() => {
        insertParentMetadata(lightDb, works);

        const insFrag = lightDb.db.prepare(
          `INSERT INTO fragments (
            fragment_id, rendition_id, version_id, work_id, anchor,
            parent_headings_json, sequence_index, original_text, normalized_text,
            normalization_version, extraction_method, is_ocr, uncertainty_spans_json,
            official_url, snapshot_hash, text_authority,
            text_stored_locally, remote_content_path, remote_content_sha256,
            content_byte_length, snippet_preview, contextual_prefix,
            concept_tags_json, cache_expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?, 'synthetic_benchmark', 0, '[]', NULL, ?, 'authoritative_text', 0, ?, ?, ?, ?, ?, ?, NULL)`,
        );
        const insDocmap = lightDb.db.prepare(
          "INSERT INTO fts_docmap (fragment_id) VALUES (?)",
        );
        const insCjk = lightDb.db.prepare(
          `INSERT INTO fts_cjk_bigram (rowid, title_bigrams, anchor_bigrams, body_bigrams)
           VALUES (?, ?, ?, ?)`,
        );
        const insLatPorter = lightDb.db.prepare(
          `INSERT INTO fts_latin_porter (rowid, title_text, anchor_text, body_text)
           VALUES (?, ?, ?, ?)`,
        );
        const insLatExact = lightDb.db.prepare(
          `INSERT INTO fts_latin_exact (rowid, title_exact, anchor_exact, body_exact)
           VALUES (?, ?, ?, ?)`,
        );

        const rareCountByLang = { "zh-Hans": 0, en: 0, de: 0, ja: 0 };

        for (let i = 0; i < provisions; i += 1) {
          const p = buildProvisionAt(i, works, lightRand);
          const norm = normalizeLegalText(p.text);
          const textBytes = Buffer.byteLength(p.text, "utf8");
          const contentSha = sha256Hex(Buffer.from(p.text, "utf8"));
          const remotePath = buildContentAddressedObjectPath(contentSha);
          const snippetPreview = p.text.slice(0, 180);
          const contextualPrefix = `${p.work.jurisdiction.jurisdiction_id} | ${p.work.title}`;
          const conceptTags = [p.work.jurisdiction.jurisdiction_id, p.work.domainCode];

          insFrag.run(
            p.fragmentId,
            p.work.renditionId,
            p.work.versionId,
            p.work.workId,
            p.anchor,
            JSON.stringify(p.parentHeadings),
            p.sequenceIndex,
            NORMALIZATION_VERSION,
            p.work.snapshotHash,
            remotePath,
            contentSha,
            textBytes,
            snippetPreview,
            contextualPrefix,
            JSON.stringify(conceptTags),
          );

          const docInfo = insDocmap.run(p.fragmentId);
          const docid = Number(docInfo.lastInsertRowid);

          // Exact same field assembly as SqliteDualFtsSearchAdapter.indexFragmentInternal()
          const titleField = normalizeLegalText(
            `${p.work.title} ${p.work.workId} ${contextualPrefix}`,
          );
          const anchorField = normalizeLegalText(
            `${p.anchor} ${p.parentHeadings.join(" ")} ${conceptTags.join(" ")}`,
          );

          insCjk.run(
            docid,
            tokenizeCjkBigrams(titleField),
            tokenizeCjkBigrams(anchorField),
            tokenizeCjkBigrams(norm),
          );
          insLatPorter.run(docid, titleField, anchorField, norm);
          insLatExact.run(docid, titleField, anchorField, norm);

          if (
            i % probeStride === 0 &&
            rareCountByLang[p.lang] < rareProbesPerLanguage
          ) {
            rareCountByLang[p.lang] += 1;
            rareTargets.push({
              fragmentId: p.fragmentId,
              language: p.lang,
              jurisdictionId: p.work.jurisdiction.jurisdiction_id,
              rareToken: p.rareToken,
            });
          }

          if (i % querySampleStride === 0 && querySeeds.length < queries) {
            querySeeds.push({
              fragmentId: p.fragmentId,
              language: p.lang,
              jurisdictionId: p.work.jurisdiction.jurisdiction_id,
              domainCode: p.work.domainCode,
              rareToken: p.rareToken,
              sectionCode: p.sectionCode,
              kwA: p.kwA,
              kwB: p.kwB,
              pickedA: p.pickedA,
              pickedB: p.pickedB,
              effectiveFrom: p.work.effectiveFrom,
            });
          }

          if ((i + 1) % 5000 === 0) sampleRss();
        }
      });

      lightDb.db.exec("INSERT INTO fts_cjk_bigram(fts_cjk_bigram) VALUES('optimize');");
      lightDb.db.exec("INSERT INTO fts_latin_porter(fts_latin_porter) VALUES('optimize');");
      lightDb.db.exec("INSERT INTO fts_latin_exact(fts_latin_exact) VALUES('optimize');");
      lightDb.db.exec("ANALYZE;");
      lightDb.vacuum();
      sampleRss();
    } finally {
      lightDb.close();
    }
    const lightBuildMs = Number(process.hrtime.bigint() - lightStartNs) / 1e6;
    const lightDbBytes = measureSqliteTotalBytes(lightDbPath);

    const savedBytes = baselineDbBytes - lightDbBytes;
    const reductionPct =
      baselineDbBytes > 0 ? (savedBytes / baselineDbBytes) * 100 : 0;

    // -----------------------------------------------------------------------
    // Phase 3: Cold Start Measurement (Fresh DB Open + Migrate + First Query)
    // -----------------------------------------------------------------------
    const coldOpenStartNs = process.hrtime.bigint();
    const benchDb = new LegalDatabase(lightDbPath);
    let coldOpenMigrateMs = 0;
    let coldFirstQueryMs = 0;
    let warmSamplesMs = [];
    const warmByLanguage = { "zh-Hans": [], en: [], de: [], ja: [] };
    const warmByCategory = {
      rare_tail: [],
      statutory_compound: [],
      filtered_temporal: [],
      section_locator: [],
    };
    const recallStatsByLang = {
      "zh-Hans": { tested: 0, matched: 0 },
      en: { tested: 0, matched: 0 },
      de: { tested: 0, matched: 0 },
      ja: { tested: 0, matched: 0 },
    };
    let deleteVacuumVerified = null;
    let queryPlans = null;

    try {
      benchDb.migrate();
      const search = new SqliteDualFtsSearchAdapter(benchDb);
      const coldOpenEndNs = process.hrtime.bigint();
      coldOpenMigrateMs = Number(coldOpenEndNs - coldOpenStartNs) / 1e6;

      // Capture EXPLAIN QUERY PLAN for contentless FTS5 join ordering verification
      const explainTrack = (ftsTable, expr) =>
        benchDb.db
          .prepare(
            `EXPLAIN QUERY PLAN
             SELECT f.fragment_id, bm25(${ftsTable}, 2.0, 1.5, 1.0)
             FROM ${ftsTable} fts
             JOIN fts_docmap dm ON dm.docid = fts.rowid
             JOIN fragments f ON f.fragment_id = dm.fragment_id
             JOIN legal_works w ON w.work_id = f.work_id
             JOIN legal_versions v ON v.version_id = f.version_id
             JOIN language_renditions r ON r.rendition_id = f.rendition_id
             WHERE ${ftsTable} MATCH ? AND w.workspace_scope = ?`,
          )
          .all(expr, "public")
          .map((row) => String(row.detail));

      queryPlans = {
        fts_cjk_bigram: explainTrack("fts_cjk_bigram", '"租金 金水 水平"'),
        fts_latin_porter: explainTrack("fts_latin_porter", '"unilateral" AND "tenancy"'),
        fts_latin_exact: explainTrack("fts_latin_exact", '"mieterhöhung"'),
      };

      // Cold first query
      const firstProbe = rareTargets[0] ?? {
        rareToken: querySeeds[0].rareToken,
        jurisdictionId: querySeeds[0].jurisdictionId,
      };
      const coldQueryStartNs = process.hrtime.bigint();
      const coldResult = search.search({
        query: firstProbe.rareToken,
        workspace_scope: "public",
        limit: 10,
      });
      const coldQueryEndNs = process.hrtime.bigint();
      coldFirstQueryMs = Number(coldQueryEndNs - coldQueryStartNs) / 1e6;
      if (coldResult.items.length === 0) {
        throw new Error(
          `Cold first query failed to recall rare token "${firstProbe.rareToken}".`,
        );
      }

      // ---------------------------------------------------------------------
      // Phase 4: Rare-Tail-Term 100% Recall Audit across CJK / EN / DE / JA
      // ---------------------------------------------------------------------
      for (const target of rareTargets) {
        recallStatsByLang[target.language].tested += 1;
        const res = search.search({
          query: target.rareToken,
          workspace_scope: "public",
          limit: 5,
        });
        const top = res.items[0];
        if (
          res.items.length === 1 &&
          top &&
          top.fragment_id === target.fragmentId &&
          top.snippet.length > 0 &&
          top.snippet.length <= 200
        ) {
          recallStatsByLang[target.language].matched += 1;
        }
      }

      // ---------------------------------------------------------------------
      // Phase 5: Warm Query Latency Benchmark (Realistic Mixed Workload)
      // ---------------------------------------------------------------------
      const workload = [];
      for (let q = 0; q < queries; q += 1) {
        const s = querySeeds[q % querySeeds.length];
        const kindIdx = q % 4;
        if (kindIdx === 0) {
          workload.push({
            category: "rare_tail",
            language: s.language,
            input: {
              query: s.rareToken,
              workspace_scope: "public",
              limit: 10,
            },
          });
        } else if (kindIdx === 1) {
          workload.push({
            category: "statutory_compound",
            language: s.language,
            input: {
              query: `${s.kwA} ${s.pickedA} ${s.sectionCode}`,
              workspace_scope: "public",
              limit: 10,
            },
          });
        } else if (kindIdx === 2) {
          workload.push({
            category: "filtered_temporal",
            language: s.language,
            input: {
              query: `${s.kwB} ${s.pickedB} ${s.sectionCode}`,
              jurisdictions: [s.jurisdictionId],
              languages: [s.language],
              as_of: "2026-12-20",
              workspace_scope: "public",
              limit: 10,
            },
          });
        } else {
          workload.push({
            category: "section_locator",
            language: s.language,
            input: {
              query: `${s.sectionCode} ${s.kwA} ${s.kwB}`,
              jurisdictions: [s.jurisdictionId],
              workspace_scope: "public",
              limit: 10,
            },
          });
        }
      }

      // Warmup pass (unmeasured) to prime SQLite page cache & prepared query planner
      const warmupCount = Math.min(20, workload.length);
      for (let w = 0; w < warmupCount; w += 1) {
        search.search(workload[w].input);
      }

      // Measured warm runs
      warmSamplesMs = new Array(workload.length);
      for (let q = 0; q < workload.length; q += 1) {
        const item = workload[q];
        const t0 = process.hrtime.bigint();
        const res = search.search(item.input);
        const t1 = process.hrtime.bigint();
        const elapsedMs = Number(t1 - t0) / 1e6;
        warmSamplesMs[q] = elapsedMs;
        warmByLanguage[item.language].push(elapsedMs);
        warmByCategory[item.category].push(elapsedMs);
        if (res.items.length === 0) {
          throw new Error(
            `Warm benchmark query #${q} (${item.category}/${item.language}: "${item.input.query}") returned 0 hits.`,
          );
        }
      }
      sampleRss();

      // Optional DELETE + VACUUM stability check (verifies fts_docmap trigger + DocID immutability)
      if (verifyDeleteVacuum && rareTargets.length >= 4) {
        const deletedTarget = rareTargets[0];
        const survivorTarget = rareTargets[rareTargets.length - 1];
        benchDb.transaction(() => {
          benchDb.db
            .prepare("DELETE FROM fragments WHERE fragment_id = ?")
            .run(deletedTarget.fragmentId);
        });
        benchDb.vacuum();
        const afterDeleted = search.search({
          query: deletedTarget.rareToken,
          workspace_scope: "public",
          limit: 5,
        });
        const afterSurvivor = search.search({
          query: survivorTarget.rareToken,
          workspace_scope: "public",
          limit: 5,
        });
        deleteVacuumVerified =
          afterDeleted.items.length === 0 &&
          afterSurvivor.items.length === 1 &&
          afterSurvivor.items[0]?.fragment_id === survivorTarget.fragmentId;
      }
    } finally {
      benchDb.close();
    }

    const warmLatency = computeLatencyMetrics(warmSamplesMs);
    const totalRareTested = Object.values(recallStatsByLang).reduce(
      (acc, r) => acc + r.tested,
      0,
    );
    const totalRareMatched = Object.values(recallStatsByLang).reduce(
      (acc, r) => acc + r.matched,
      0,
    );
    const rareRecallRate =
      totalRareTested > 0 ? totalRareMatched / totalRareTested : 0;

    const dbReductionOk =
      reductionPct > RELEASE_THRESHOLDS.min_db_size_reduction_pct;
    const warmP95Ok = warmLatency.p95_ms < RELEASE_THRESHOLDS.max_warm_p95_ms;
    const rareRecallOk =
      rareRecallRate >= RELEASE_THRESHOLDS.min_rare_term_recall;

    const cpus = os.cpus();
    const mem = process.memoryUsage();
    if (mem.rss > peakRssBytes) {
      peakRssBytes = mem.rss;
    }

    return {
      benchmark: "global-legal-mcp-v2-contentless-fts5-scale",
      generated_at: new Date().toISOString(),
      config: {
        provisions,
        queries,
        seed,
        languages: ["zh-Hans", "en", "de", "ja"],
        works_count: works.length,
        rare_probes_per_language: rareProbesPerLanguage,
      },
      hardware: {
        platform: process.platform,
        arch: process.arch,
        os_release: os.release(),
        cpu_model: cpus[0]?.model ?? "unknown",
        cpu_cores: cpus.length,
        total_mem_mb: roundMetric(os.totalmem() / (1024 * 1024), 2),
        node_version: process.version,
        sqlite_version: sqliteVersion,
      },
      storage: {
        raw_full_text_bytes: totalRawTextBytes,
        baseline_001_db_bytes: baselineDbBytes,
        lightweight_002_db_bytes: lightDbBytes,
        saved_bytes: savedBytes,
        reduction_pct: roundMetric(reductionPct, 2),
        bytes_per_provision_baseline: roundMetric(baselineDbBytes / provisions, 2),
        bytes_per_provision_lightweight: roundMetric(lightDbBytes / provisions, 2),
      },
      build_performance: {
        baseline_001_build_ms: roundMetric(baselineBuildMs, 2),
        lightweight_002_build_ms: roundMetric(lightBuildMs, 2),
        lightweight_provisions_per_sec: roundMetric(
          provisions / (lightBuildMs / 1000),
          2,
        ),
      },
      cold_start: {
        db_open_and_migrate_ms: roundMetric(coldOpenMigrateMs, 4),
        first_query_ms: roundMetric(coldFirstQueryMs, 4),
        total_ms: roundMetric(coldOpenMigrateMs + coldFirstQueryMs, 4),
      },
      warm_latency: warmLatency,
      warm_latency_by_language: {
        "zh-Hans": computeLatencyMetrics(warmByLanguage["zh-Hans"]),
        en: computeLatencyMetrics(warmByLanguage.en),
        de: computeLatencyMetrics(warmByLanguage.de),
        ja: computeLatencyMetrics(warmByLanguage.ja),
      },
      warm_latency_by_category: {
        rare_tail: computeLatencyMetrics(warmByCategory.rare_tail),
        statutory_compound: computeLatencyMetrics(warmByCategory.statutory_compound),
        filtered_temporal: computeLatencyMetrics(warmByCategory.filtered_temporal),
        section_locator: computeLatencyMetrics(warmByCategory.section_locator),
      },
      rare_term_recall: {
        total_tested: totalRareTested,
        total_matched: totalRareMatched,
        recall_rate: roundMetric(rareRecallRate, 4),
        by_language: {
          "zh-Hans": {
            ...recallStatsByLang["zh-Hans"],
            recall_rate:
              recallStatsByLang["zh-Hans"].tested > 0
                ? roundMetric(
                    recallStatsByLang["zh-Hans"].matched /
                      recallStatsByLang["zh-Hans"].tested,
                    4,
                  )
                : 0,
          },
          en: {
            ...recallStatsByLang.en,
            recall_rate:
              recallStatsByLang.en.tested > 0
                ? roundMetric(
                    recallStatsByLang.en.matched / recallStatsByLang.en.tested,
                    4,
                  )
                : 0,
          },
          de: {
            ...recallStatsByLang.de,
            recall_rate:
              recallStatsByLang.de.tested > 0
                ? roundMetric(
                    recallStatsByLang.de.matched / recallStatsByLang.de.tested,
                    4,
                  )
                : 0,
          },
          ja: {
            ...recallStatsByLang.ja,
            recall_rate:
              recallStatsByLang.ja.tested > 0
                ? roundMetric(
                    recallStatsByLang.ja.matched / recallStatsByLang.ja.tested,
                    4,
                  )
                : 0,
          },
        },
      },
      memory: {
        peak_rss_mb: roundMetric(peakRssBytes / (1024 * 1024), 2),
        end_rss_mb: roundMetric(mem.rss / (1024 * 1024), 2),
        end_heap_used_mb: roundMetric(mem.heapUsed / (1024 * 1024), 2),
      },
      query_plans: queryPlans,
      ...(deleteVacuumVerified !== null
        ? { delete_vacuum_stability_passed: deleteVacuumVerified }
        : {}),
      thresholds: {
        min_db_size_reduction_pct: RELEASE_THRESHOLDS.min_db_size_reduction_pct,
        max_warm_p95_ms: RELEASE_THRESHOLDS.max_warm_p95_ms,
        min_rare_term_recall: RELEASE_THRESHOLDS.min_rare_term_recall,
      },
      meets_thresholds: {
        db_size_reduction_over_60_pct: dbReductionOk,
        warm_p95_under_50_ms: warmP95Ok,
        rare_term_recall_100_pct: rareRecallOk,
        all_passed: dbReductionOk && warmP95Ok && rareRecallOk,
      },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// CLI Argument Parser & Entrypoint
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  const opts = {
    provisions: DEFAULT_BENCHMARK_PROVISIONS,
    queries: DEFAULT_BENCHMARK_QUERIES,
    seed: DEFAULT_BENCHMARK_SEED,
    rareProbesPerLanguage: 12,
    verifyDeleteVacuum: false,
    json: false,
    help: false,
  };

  const readPositiveInt = (flag, rawVal) => {
    const parsed = Number.parseInt(rawVal ?? "", 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`Invalid integer for ${flag}: "${rawVal ?? ""}"`);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--verify-delete-vacuum") {
      opts.verifyDeleteVacuum = true;
    } else if (arg === "--provisions") {
      opts.provisions = readPositiveInt("--provisions", argv[++i]);
    } else if (arg.startsWith("--provisions=")) {
      opts.provisions = readPositiveInt(
        "--provisions",
        arg.slice("--provisions=".length),
      );
    } else if (arg === "--queries") {
      opts.queries = readPositiveInt("--queries", argv[++i]);
    } else if (arg.startsWith("--queries=")) {
      opts.queries = readPositiveInt(
        "--queries",
        arg.slice("--queries=".length),
      );
    } else if (arg === "--seed") {
      opts.seed = readPositiveInt("--seed", argv[++i]);
    } else if (arg.startsWith("--seed=")) {
      opts.seed = readPositiveInt("--seed", arg.slice("--seed=".length));
    } else if (arg === "--rare-probes") {
      opts.rareProbesPerLanguage = readPositiveInt("--rare-probes", argv[++i]);
    } else if (arg.startsWith("--rare-probes=")) {
      opts.rareProbesPerLanguage = readPositiveInt(
        "--rare-probes",
        arg.slice("--rare-probes=".length),
      );
    } else {
      throw new Error(`Unknown CLI argument: "${arg}"`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(
    [
      "Global Legal MCP v2 — Multilingual Contentless FTS5 Scale & Latency Benchmark",
      "",
      "Usage:",
      "  node --import tsx scripts/measure-index.mjs [options]",
      "",
      "Options:",
      `  --provisions <n>         Number of synthetic multilingual provisions (default: ${DEFAULT_BENCHMARK_PROVISIONS})`,
      `  --queries <n>            Number of measured warm queries (default: ${DEFAULT_BENCHMARK_QUERIES})`,
      `  --seed <n>               Deterministic PRNG seed (default: ${DEFAULT_BENCHMARK_SEED})`,
      "  --rare-probes <n>        Rare-tail recall probes per language (default: 12)",
      "  --verify-delete-vacuum   Also test DELETE + VACUUM fts_docmap stability",
      "  --json                   Emit machine-readable JSON report",
      "  -h, --help               Show this help message",
    ].join("\n"),
  );
}

function formatBytesMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes.toLocaleString("en-US")} B)`;
}

function printHumanReport(report) {
  console.log("========================================================================");
  console.log("Global Legal MCP v2 — Contentless FTS5 Scale, Latency & Storage Benchmark");
  console.log("========================================================================");
  console.log(
    `Hardware: ${report.hardware.cpu_model} (${report.hardware.cpu_cores} cores, ${report.hardware.total_mem_mb} MiB RAM, ${report.hardware.platform}/${report.hardware.arch})`,
  );
  console.log(
    `Runtime:  Node ${report.hardware.node_version} | SQLite ${report.hardware.sqlite_version}`,
  );
  console.log(
    `Corpus:   ${report.config.provisions.toLocaleString("en-US")} provisions (${report.config.languages.join("/")}, ${report.config.works_count} works, seed=${report.config.seed})`,
  );
  console.log("");
  console.log("Storage Footprint (post-VACUUM):");
  console.log(`  001 Baseline (ordinary FTS5 + local body): ${formatBytesMiB(report.storage.baseline_001_db_bytes)}`);
  console.log(`  002 Lightweight (contentless_delete=1):    ${formatBytesMiB(report.storage.lightweight_002_db_bytes)}`);
  console.log(`  Disk Reduction:                            ${report.storage.reduction_pct}% (saved ${formatBytesMiB(report.storage.saved_bytes)})`);
  console.log("");
  console.log("Latency & Memory:");
  console.log(
    `  Cold Start:   total=${report.cold_start.total_ms.toFixed(2)} ms (open+migrate=${report.cold_start.db_open_and_migrate_ms.toFixed(2)} ms, first_query=${report.cold_start.first_query_ms.toFixed(2)} ms)`,
  );
  console.log(
    `  Warm Queries: n=${report.warm_latency.count} | p50=${report.warm_latency.p50_ms.toFixed(3)} ms | p95=${report.warm_latency.p95_ms.toFixed(3)} ms | p99=${report.warm_latency.p99_ms.toFixed(3)} ms | min=${report.warm_latency.min_ms.toFixed(3)} ms | max=${report.warm_latency.max_ms.toFixed(3)} ms`,
  );
  console.log(
    `  Rare Recall:  ${report.rare_term_recall.total_matched}/${report.rare_term_recall.total_tested} (${(report.rare_term_recall.recall_rate * 100).toFixed(1)}%) across zh-Hans / en / de / ja`,
  );
  console.log(
    `  Peak RSS:     ${report.memory.peak_rss_mb.toFixed(2)} MiB (end heap=${report.memory.end_heap_used_mb.toFixed(2)} MiB)`,
  );
  console.log("");
  console.log("Release Threshold Gates:");
  console.log(
    `  [${report.meets_thresholds.db_size_reduction_over_60_pct ? "PASS" : "FAIL"}] DB disk reduction > 60% (${report.storage.reduction_pct}%)`,
  );
  console.log(
    `  [${report.meets_thresholds.warm_p95_under_50_ms ? "PASS" : "FAIL"}] Warm local p95 < 50 ms (${report.warm_latency.p95_ms.toFixed(3)} ms)`,
  );
  console.log(
    `  [${report.meets_thresholds.rare_term_recall_100_pct ? "PASS" : "FAIL"}] Rare tail-term recall = 100% (${report.rare_term_recall.total_matched}/${report.rare_term_recall.total_tested})`,
  );
}

function isExecutedDirectly(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(metaUrl))
    );
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

if (isExecutedDirectly(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
      process.exit(0);
    }
    const report = await runIndexScaleBenchmark({
      provisions: opts.provisions,
      queries: opts.queries,
      seed: opts.seed,
      rareProbesPerLanguage: opts.rareProbesPerLanguage,
      verifyDeleteVacuum: opts.verifyDeleteVacuum,
    });

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }

    if (!report.meets_thresholds.all_passed) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(
      `[measure-index] ERROR: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  }
}
