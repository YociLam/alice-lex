import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { LegalSearchInput, WorkspaceScope } from "../contracts/index.js";
import { normalizeLegalText } from "../storage/search-adapter.js";
import { type ParsedCitation, parseCitation } from "./citations.js";

// ---------------------------------------------------------------------------
// Normative Types & Zod Schemas (Astra §4.1 + T129B P0-1 Tier-1/Tier-2)
// ---------------------------------------------------------------------------

export interface Span {
  /** Half-open Unicode code-point start offset in the raw query string. */
  start: number;
  /** Half-open Unicode code-point end offset in the raw query string. */
  end: number;
  raw: string;
}

export interface ScopeValue {
  value: string;
  basis: "argument" | "explicit_text" | "instrument";
  span?: Span;
}

export const ConceptRoleSchema = z.enum([
  "actor",
  "object",
  "act",
  "condition",
  "remedy",
]);
export type ConceptRole = z.infer<typeof ConceptRoleSchema>;

export const ConceptSchema = z.object({
  id: z.string().min(1),
  locale: z.string().min(1),
  jurisdictions: z.array(z.string().min(1)),
  role: ConceptRoleSchema,
  surfaces: z.array(z.string().min(1)).min(1),
  statutory: z.array(z.string().min(1)).min(1),
  requires_any: z.array(z.string().min(1)).default([]),
  excludes: z.array(z.string().min(1)).default([]),
  translations: z.record(z.string(), z.array(z.string().min(1))).default({}),
  weight: z.number().gt(0).lte(1),
});
export type Concept = z.infer<typeof ConceptSchema>;

export const SlotSchema = z.object({
  id: z.string().min(1),
  issue_id: z.string().min(1),
  role: z.string().min(1),
  limit: z.number().int().positive(),
  required: z.boolean(),
});
export type Slot = z.infer<typeof SlotSchema>;

export const ConceptPackIssueSchema = z.object({
  id: z.string().min(1),
  all_of: z.array(z.string().min(1)).default([]),
  any_of: z.array(z.string().min(1)).default([]),
  slots: z.array(SlotSchema).default([]),
  title_keys: z.array(z.string().min(1)).default([]),
  missing_facts: z.array(z.string().min(1)).default([]),
  statutory_anchors: z.array(z.string().min(1)).default([]),
});
export type ConceptPackIssue = z.infer<typeof ConceptPackIssueSchema>;

export const ConceptPackSchema = z
  .object({
    schema: z.literal(1),
    revision: z.string().min(1),
    locale: z.string().min(1),
    concepts: z.array(ConceptSchema),
    issues: z.array(ConceptPackIssueSchema),
  })
  .superRefine((pack, ctx) => {
    const conceptIds = new Set<string>();
    for (let i = 0; i < pack.concepts.length; i++) {
      const c = pack.concepts[i]!;
      if (conceptIds.has(c.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["concepts", i, "id"],
          message: `Duplicate concept id "${c.id}" in locale pack "${pack.locale}"`,
        });
      }
      conceptIds.add(c.id);
    }

    for (let i = 0; i < pack.concepts.length; i++) {
      const c = pack.concepts[i]!;
      for (const req of c.requires_any) {
        if (!conceptIds.has(req)) {
          ctx.addIssue({
            code: "custom",
            path: ["concepts", i, "requires_any"],
            message: `Concept "${c.id}" requires unknown concept "${req}"`,
          });
        }
      }
      for (const exc of c.excludes) {
        if (!conceptIds.has(exc)) {
          ctx.addIssue({
            code: "custom",
            path: ["concepts", i, "excludes"],
            message: `Concept "${c.id}" excludes unknown concept "${exc}"`,
          });
        }
      }
    }

    const issueIds = new Set<string>();
    for (let i = 0; i < pack.issues.length; i++) {
      const issue = pack.issues[i]!;
      if (issueIds.has(issue.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["issues", i, "id"],
          message: `Duplicate issue id "${issue.id}" in locale pack "${pack.locale}"`,
        });
      }
      issueIds.add(issue.id);
      for (const req of [...issue.all_of, ...issue.any_of]) {
        if (!conceptIds.has(req)) {
          ctx.addIssue({
            code: "custom",
            path: ["issues", i],
            message: `Issue "${issue.id}" references unknown concept "${req}"`,
          });
        }
      }
    }
  });
export type ConceptPack = z.infer<typeof ConceptPackSchema>;

export type RelaxationTier =
  | "L0_exact_citation"
  | "L1_strict_and"
  | "L2_soft_quorum"
  | "L3_concept_cluster_rrf"
  | "L4_broad_fallback";

export interface RelaxationQueryStep {
  tier: RelaxationTier;
  query_clauses: string[];
  cjk_terms: string[];
  latin_terms: string[];
  required_phrases: string[];
  negatives: string[];
  polarity_terms: string[];
  min_quorum_ratio?: number;
  description: string;
}

export interface FramedConcept {
  id: string;
  span: Span;
  alternatives: string[];
  weight: number;
  role: ConceptRole;
  source: "tier1_atomic" | "tier2_pack";
}

export interface ScopeConflict {
  field: "jurisdiction" | "as_of";
  argument_value: string;
  extracted_value: string;
  span?: Span;
}

export interface Frame {
  raw: string;
  cleaned_query: string;
  locale: string;
  workspace_scope: WorkspaceScope;
  jurisdictions: ScopeValue[];
  as_of: ScopeValue | null;
  event_dates: ScopeValue[];
  instrument_year_labels: ScopeValue[];
  citations: Span[];
  parsed_citations: ParsedCitation[];
  phrases: Span[];
  negatives: Span[];
  boolean_operators: string[];
  polarity_terms: Span[];
  residual_terms: string[];
  decomposed_compounds: Array<{ original: string; parts: string[] }>;
  concepts: FramedConcept[];
  issue_ids: string[];
  title_keys: string[];
  statutory_anchors: string[];
  missing_facts: string[];
  slots: Slot[];
  unresolved_scope: string[];
  scope_conflict: ScopeConflict[];
  relaxation_plan: RelaxationQueryStep[];
  filters: Pick<
    LegalSearchInput,
    "sources" | "authority_types" | "document_kinds" | "languages" | "extra_filters"
  >;
}

export interface FrameQueryInput {
  query: string;
  jurisdictions?: string[];
  as_of?: string;
  languages?: string[];
  sources?: string[];
  authority_types?: LegalSearchInput["authority_types"];
  document_kinds?: LegalSearchInput["document_kinds"];
  workspace_scope?: WorkspaceScope;
  extra_filters?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Concept Pack Validation & Loading
// ---------------------------------------------------------------------------

export function validateConceptPack(raw: unknown): ConceptPack {
  return ConceptPackSchema.parse(raw);
}

/**
 * Loads and Zod-validates all `*.json` concept packs from `data/concepts/`.
 */
export function loadConceptPacks(workspaceRootOrDir: string = process.cwd()): ConceptPack[] {
  const candidateDir = fs.existsSync(path.join(workspaceRootOrDir, "data/concepts"))
    ? path.join(workspaceRootOrDir, "data/concepts")
    : workspaceRootOrDir;

  if (!fs.existsSync(candidateDir)) {
    return [];
  }

  const files = fs
    .readdirSync(candidateDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const packs: ConceptPack[] = [];
  for (const file of files) {
    const raw = JSON.parse(
      fs.readFileSync(path.join(candidateDir, file), "utf8"),
    ) as unknown;
    packs.push(validateConceptPack(raw));
  }
  return packs;
}

// ---------------------------------------------------------------------------
// Unicode Code-Point Offset Utilities
// ---------------------------------------------------------------------------

function buildCodeUnitToCodePointMap(str: string): number[] {
  const map: number[] = new Array(str.length + 1);
  let cpIndex = 0;
  for (let i = 0; i < str.length; ) {
    const cp = str.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    map[i] = cpIndex;
    if (width === 2) {
      map[i + 1] = cpIndex;
    }
    i += width;
    cpIndex++;
  }
  map[str.length] = cpIndex;
  return map;
}

function makeSpanFromCodeUnits(
  raw: string,
  cuToCp: number[],
  cuStart: number,
  cuEnd: number,
): Span {
  const safeStart = Math.max(0, Math.min(cuStart, raw.length));
  const safeEnd = Math.max(safeStart, Math.min(cuEnd, raw.length));
  return {
    start: cuToCp[safeStart] ?? 0,
    end: cuToCp[safeEnd] ?? 0,
    raw: raw.slice(safeStart, safeEnd),
  };
}

function spansOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function isCjkChar(ch: string): boolean {
  return /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/.test(
    ch,
  );
}

function hasWordBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1]! : "";
  const next = end < text.length ? text[end]! : "";
  const first = text[start] ?? "";
  const last = text[end - 1] ?? "";
  if (isCjkChar(first) || isCjkChar(last)) {
    return true;
  }
  const prevIsLatinWord = prev.length > 0 && !isCjkChar(prev) && /[\p{L}\p{N}_]/u.test(prev);
  const nextIsLatinWord = next.length > 0 && !isCjkChar(next) && /[\p{L}\p{N}_]/u.test(next);
  return !prevIsLatinWord && !nextIsLatinWord;
}

// ---------------------------------------------------------------------------
// Locale Detection (for surface/segmentation defaults — NEVER chooses jurisdiction!)
// ---------------------------------------------------------------------------

function detectQueryLocale(raw: string, languagesHint?: string[]): string {
  if (languagesHint && languagesHint.length > 0 && languagesHint[0]) {
    const h = languagesHint[0].toLowerCase();
    if (h.startsWith("zh")) return "zh-Hans";
    if (h.startsWith("ja")) return "ja";
    if (h.startsWith("de")) return "de";
    if (h.startsWith("fr")) return "fr";
    if (h.startsWith("es")) return "es";
    if (h.startsWith("en")) return "en";
  }

  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(raw)) return "ja";
  if (/[\uAC00-\uD7AF]/.test(raw)) return "ko";
  if (/[\u4E00-\u9FFF]/.test(raw)) return "zh-Hans";

  const lower = raw.toLowerCase();
  if (
    /[äöüß]/.test(lower) ||
    /\b(?:vermieter|mieterhöhung|kündigung|bgb|dsgvo|rechtsgrundlage|darf|ohne|nicht)\b/.test(
      lower,
    )
  ) {
    return "de";
  }
  if (
    /\b(?:loyer|bailleur|locataire|effacer|données|licenciement|rgpd|base légale|pouvez-vous|code civil)\b/.test(
      lower,
    )
  ) {
    return "fr";
  }
  if (
    /[ñ¿¡]/.test(lower) ||
    /\b(?:alquiler|arrendador|casero|borrar|datos personales|despido|supresión|base legal|puedes|código civil)\b/.test(
      lower,
    )
  ) {
    return "es";
  }
  return "en";
}

// ---------------------------------------------------------------------------
// German Compound-Word Lightweight Splitter
// ---------------------------------------------------------------------------

const GERMAN_COMPOUND_KNOWN_SPLITS: Record<string, string[]> = {
  kündigungsschutz: ["Kündigung", "Schutz"],
  kündigungsschutzgesetz: ["Kündigung", "Schutz", "Gesetz"],
  kündigungsfrist: ["Kündigung", "Frist"],
  mieterhöhung: ["Miete", "Erhöhung"],
  mieterhöhungsverlangen: ["Miete", "Erhöhung", "Verlangen"],
  mietverhältnis: ["Miete", "Verhältnis"],
  mietvertrag: ["Miete", "Vertrag"],
  mietminderung: ["Miete", "Minderung"],
  vergleichsmiete: ["Vergleich", "Miete"],
  kappungsgrenze: ["Kappung", "Grenze"],
  staffelmiete: ["Staffel", "Miete"],
  indexmiete: ["Index", "Miete"],
  zeitmietvertrag: ["Zeit", "Miete", "Vertrag"],
  zustimmungsklage: ["Zustimmung", "Klage"],
  datenschutzverletzung: ["Datenschutz", "Verletzung"],
  datenschutzgrundverordnung: ["Datenschutz", "Grundverordnung"],
  datenschutzbeauftragter: ["Datenschutz", "Beauftragter"],
  datenverarbeitung: ["Daten", "Verarbeitung"],
  arbeitsvertrag: ["Arbeit", "Vertrag"],
  arbeitsverhältnis: ["Arbeit", "Verhältnis"],
  abfindungsanspruch: ["Abfindung", "Anspruch"],
  schadensersatz: ["Schaden", "Ersatz"],
  schadensersatzanspruch: ["Schaden", "Ersatz", "Anspruch"],
  vertragsverletzung: ["Vertrag", "Verletzung"],
  haftungsausschluss: ["Haftung", "Ausschluss"],
  verbrauchervertrag: ["Verbraucher", "Vertrag"],
  gesellschafterbeschluss: ["Gesellschafter", "Beschluss"],
  überlegungsfrist: ["Überlegung", "Frist"],
  modernisierungsmieterhöhung: ["Modernisierung", "Miete", "Erhöhung"],
};

const GERMAN_LEGAL_ROOTS = [
  "datenschutz",
  "kündigung",
  "zustimmung",
  "verletzung",
  "verordnung",
  "grundverordnung",
  "vereinbarung",
  "verhältnis",
  "übermittlung",
  "verarbeitung",
  "vergleich",
  "erhöhung",
  "minderung",
  "forderung",
  "abfindung",
  "verbraucher",
  "gesellschafter",
  "beschluss",
  "anspruch",
  "ausschluss",
  "sperrfrist",
  "vertrag",
  "gesetz",
  "schutz",
  "miete",
  "arbeit",
  "schaden",
  "ersatz",
  "haftung",
  "grenze",
  "klage",
  "frist",
  "recht",
  "pflicht",
  "daten",
  "löschung",
  "einwilligung",
  "widerruf",
  "mangel",
  "preis",
  "zins",
] as const;

const GERMAN_STEM_TO_LEMMA: Record<string, string> = {
  miet: "Miete",
  kündigung: "Kündigung",
  datenschutz: "Datenschutz",
  arbeit: "Arbeit",
  schaden: "Schaden",
  vertrag: "Vertrag",
  haftung: "Haftung",
  zustimmung: "Zustimmung",
  vergleich: "Vergleich",
  verbraucher: "Verbraucher",
  gesellschafter: "Gesellschafter",
  modernisierung: "Modernisierung",
  überlegung: "Überlegung",
  daten: "Daten",
  kappung: "Kappung",
  abfindung: "Abfindung",
};

function capitalizeGerman(word: string): string {
  if (!word) return word;
  return word[0]!.toUpperCase() + word.slice(1);
}

/**
 * Lightweight German compound-word splitter for tokens >= 10 characters.
 * Splits on known legal roots and linking morphemes (`-s-`, `-es-`, `-n-`, `-en-`, `-er-`, elided `-e`).
 * Examples:
 * - `Kündigungsschutz` -> `["Kündigung", "Schutz"]`
 * - `Mieterhöhung` -> `["Miete", "Erhöhung"]`
 * - `Datenschutzverletzung` -> `["Datenschutz", "Verletzung"]`
 */
export function splitGermanCompound(word: string): string[] {
  const clean = word.normalize("NFKC").replace(/[^\p{L}]/gu, "");
  if (clean.length < 10) return [];
  const lower = clean.toLowerCase();

  const known = GERMAN_COMPOUND_KNOWN_SPLITS[lower];
  if (known) {
    return [...known];
  }

  // Try matching a known legal suffix root at the right edge with optional linking morpheme
  const linkingMorphemes = ["es", "en", "er", "s", "n", ""];
  for (const suffix of GERMAN_LEGAL_ROOTS) {
    if (lower.endsWith(suffix) && lower.length - suffix.length >= 4) {
      const leftRaw = lower.slice(0, lower.length - suffix.length);
      for (const link of linkingMorphemes) {
        if (link && !leftRaw.endsWith(link)) continue;
        const stem = link ? leftRaw.slice(0, leftRaw.length - link.length) : leftRaw;
        if (stem.length < 4) continue;
        if (
          stem in GERMAN_STEM_TO_LEMMA ||
          GERMAN_LEGAL_ROOTS.includes(stem as (typeof GERMAN_LEGAL_ROOTS)[number]) ||
          /(?:ung|heit|keit|schaft|tion|recht|vertrag|gesetz|schutz|daten|miet)$/.test(stem)
        ) {
          const leftLemma = GERMAN_STEM_TO_LEMMA[stem] ?? capitalizeGerman(stem);
          const rightLemma = GERMAN_STEM_TO_LEMMA[suffix] ?? capitalizeGerman(suffix);
          return [leftLemma, rightLemma];
        }
      }
    }
  }

  // Generic German linking-morpheme split for unseen >= 10 char compounds (e.g. -ungs-, -heits-, -keits-, -schafts-, -tions-)
  const genericFugen = /^([\p{L}]{4,}(?:ung|heit|keit|schaft|tion))(?:s|en)([\p{L}]{4,})$/iu.exec(
    lower,
  );
  if (genericFugen && genericFugen[1] && genericFugen[2]) {
    return [capitalizeGerman(genericFugen[1]), capitalizeGerman(genericFugen[2])];
  }

  return [];
}

// ---------------------------------------------------------------------------
// Jurisdiction Lexicon, Ambiguous Entities & Instrument Scoping
// ---------------------------------------------------------------------------

interface JurisdictionLexiconEntry {
  jurisdictionId: string;
  basis: "explicit_text" | "instrument";
  patterns: RegExp[];
}

const JURISDICTION_LEXICON: readonly JurisdictionLexiconEntry[] = [
  {
    jurisdictionId: "cn-mainland",
    basis: "explicit_text",
    patterns: [
      /中国大陆/g,
      /中国内地/g,
      /中华人民共和国/g,
      /大陆地区/g,
      /内地法律/g,
      /\bMainland\s+China\b/gi,
      /\bPRC\b/g,
      /\bChina\s*\(Mainland\)/gi,
    ],
  },
  {
    jurisdictionId: "cn-mainland",
    basis: "instrument",
    patterns: [
      /\bPIPL\b/g,
      /个人信息保护法/g,
      /住房租赁条例/g,
      /商品房屋租赁管理办法/g,
      /国务院令第\s*\d+\s*号/g,
      /住建部令第\s*\d+\s*号/g,
      /法释\s*[〔\[【(（]\s*\d{4}\s*[〕\]】)）]\s*\d+\s*号/g,
      /劳动合同法/g,
      /中华人民共和国民法典/g,
    ],
  },
  {
    jurisdictionId: "de-federal",
    basis: "explicit_text",
    patterns: [
      /德国/g,
      /德意志联邦共和国/g,
      /\bGermany\b/gi,
      /\bDeutschland\b/gi,
      /\bGerman\s+law\b/gi,
      /\bdeutsches\s+Recht\b/gi,
      /\bAllemagne\b/gi,
      /\bAlemania\b/gi,
      /ドイツ/g,
    ],
  },
  {
    jurisdictionId: "de-federal",
    basis: "instrument",
    patterns: [
      /\bBGB\b/g,
      /\bKSchG\b/g,
      /\bBDSG\b/g,
      /\bGrundgesetz\b/gi,
      /\bArt\.?\s*\d+[a-z]?\s+(?:Abs\.?\s*\d+\s+)?GG\b/g,
    ],
  },
  {
    jurisdictionId: "uk-national",
    basis: "explicit_text",
    patterns: [
      /英国/g,
      /大不列颠/g,
      /\bUnited\s+Kingdom\b/gi,
      /\bUK\b/g,
      /\bGreat\s+Britain\b/gi,
      /\bEngland\s+and\s+Wales\b/gi,
      /\bScotland\b/gi,
      /\bRoyaume-Uni\b/gi,
      /\bReino\s+Unido\b/gi,
      /イギリス/g,
    ],
  },
  {
    jurisdictionId: "uk-national",
    basis: "instrument",
    patterns: [
      /\bukpga\/\d{4}\/\d+\b/gi,
      /\bEmployment\s+Rights\s+Act\s+1996\b/gi,
      /\bERA\s+1996\b/g,
      /\bData\s+Protection\s+Act\s+2018\b/gi,
      /\bHuman\s+Rights\s+Act\s+1998\b/gi,
    ],
  },
  {
    jurisdictionId: "eu-union",
    basis: "explicit_text",
    patterns: [
      /欧盟/g,
      /欧洲联盟/g,
      /\bEuropean\s+Union\b/gi,
      /\bEU\b/g,
      /\bUnion\s+européenne\b/gi,
      /\bUnión\s+Europea\b/gi,
      /欧州連合/g,
    ],
  },
  {
    jurisdictionId: "eu-union",
    basis: "instrument",
    patterns: [
      /\bGDPR\b/gi,
      /\bDSGVO\b/gi,
      /\bRGPD\b/gi,
      /\b32016R0679\b/gi,
      /\bCELEX\s*:?\s*[1-9]\d{4}[A-Z]{1,2}\d{3,4}\b/gi,
      /\bRegulation\s*\(EU\)\s*\d{4}\/\d+\b/gi,
    ],
  },
  {
    jurisdictionId: "jp-national",
    basis: "explicit_text",
    patterns: [
      /日本国?/g,
      /\bJapan\b/gi,
      /\bJapanese\s+law\b/gi,
      /\bJapon\b/gi,
      /\bJapón\b/gi,
    ],
  },
  {
    jurisdictionId: "jp-national",
    basis: "instrument",
    patterns: [
      /借地借家法/g,
      /日本国憲法/g,
      /労働契約法/g,
      /\b403AC0000000090\b/g,
      /\b129AC0000000089\b/g,
      /\b321CONSTITUTION\b/g,
    ],
  },
  {
    jurisdictionId: "us-federal",
    basis: "explicit_text",
    patterns: [
      /美国联邦/g,
      /美国/g,
      /\bUnited\s+States\b/gi,
      /\bU\.S\.\s*(?:federal)?\b/gi,
      /\bUS\s+federal\b/gi,
      /\bUSA\b/g,
      /\bÉtats-Unis\b/gi,
      /\bEstados\s+Unidos\b/gi,
      /アメリカ/g,
    ],
  },
  {
    jurisdictionId: "us-federal",
    basis: "instrument",
    patterns: [
      /\beCFR\b/gi,
      /\b\d+\s+CFR\s+(?:Part\s+\d+|§?\s*\d+(?:\.\d+)*)/gi,
      /\b\d+\s+U\.S\.C\.?\s*§?\s*\d+/gi,
      /\bHIPAA\b/g,
      /\bCOPPA\b/g,
      /\bGLBA\b/g,
    ],
  },
  {
    jurisdictionId: "us-ca",
    basis: "instrument",
    patterns: [/\bCCPA\b/g, /\bCPRA\b/g, /加州/g, /\bCalifornia\b/gi],
  },
  {
    jurisdictionId: "ch-federal",
    basis: "explicit_text",
    patterns: [
      /瑞士/g,
      /\bSwitzerland\b/gi,
      /\bSchweiz\b/gi,
      /\bSuisse\b/gi,
      /\bSuiza\b/gi,
      /スイス/g,
    ],
  },
  {
    jurisdictionId: "ch-federal",
    basis: "instrument",
    patterns: [/\bSR\s+101\b/gi, /\bBundesverfassung\b/gi],
  },
  {
    jurisdictionId: "fr-national",
    basis: "explicit_text",
    patterns: [
      /法国/g,
      /\bFrance\b/gi,
      /\bFrench\s+law\b/gi,
      /\bFrankreich\b/gi,
      /\bFrancia\b/gi,
      /フランス/g,
    ],
  },
  {
    jurisdictionId: "es-national",
    basis: "explicit_text",
    patterns: [
      /西班牙/g,
      /\bSpain\b/gi,
      /\bSpanish\s+law\b/gi,
      /\bSpanien\b/gi,
      /\bEspaña\b/gi,
      /\bEspagne\b/gi,
      /スペイン/g,
    ],
  },
  {
    jurisdictionId: "es-national",
    basis: "instrument",
    patterns: [/\bLAU\b/g, /\bLey\s+de\s+Arrendamientos\s+Urbanos\b/gi, /\bLOPDGDD\b/g],
  },
  {
    jurisdictionId: "int-un-treaties",
    basis: "instrument",
    patterns: [
      /\bVCLT(?:\s*1969)?\b/gi,
      /\bVienna\s+Convention\s+on\s+the\s+Law\s+of\s+Treaties\b/gi,
      /维也纳条约法公约/g,
      /\bXXIII-1\b/g,
    ],
  },
];

const AMBIGUOUS_SCOPE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "ambiguous_jurisdiction:Georgia", re: /\bGeorgia\b/gi },
  { label: "ambiguous_instrument:Civil Code", re: /\bCivil\s+Code\b/gi },
  { label: "ambiguous_instrument:民法", re: /(?<!中华人民共和国民|日本)民法(?!典)/g },
];

// ---------------------------------------------------------------------------
// Legal Polarity / Proviso Preservation
// ---------------------------------------------------------------------------

const POLARITY_PATTERNS: readonly RegExp[] = [
  /未经同意/g,
  /不得/g,
  /禁止/g,
  /无效/g,
  /除外/g,
  /但是/g,
  /单方面/g,
  /单方/g,
  /无权/g,
  /违法/g,
  /非法/g,
  /除非/g,
  /\bwithout\s+consent\b/gi,
  /\bwithout\b/gi,
  /\bunless\b/gi,
  /\bunlawful\b/gi,
  /\bprohibited\b/gi,
  /\binvalid\b/gi,
  /\bunfair\b/gi,
  /\bunilateral(?:ly)?\b/gi,
  /\bnot\b/gi,
  /\bnicht\b/gi,
  /\bohne\b/gi,
  /\bunwirksam\b/gi,
  /\bverboten\b/gi,
  /\bausgenommen\b/gi,
  /\bsans\b/gi,
  /\binterdit\b/gi,
  /\bsauf\b/gi,
  /\bsin\b/gi,
  /\bprohibido\b/gi,
  /\bsalvo\b/gi,
  /ただし/g,
  /無効/g,
  /禁止/g,
  /同意なく/g,
];

// ---------------------------------------------------------------------------
// Conversational / Tool-Meta Wrapper Stripping (Outside Protected Quotes)
// ---------------------------------------------------------------------------

const CONVERSATIONAL_STRIP_PATTERNS: readonly RegExp[] = [
  /用\s*[A-Za-z0-9_.-]*mcp[A-Za-z0-9_.-]*\s*(?:帮我)?(?:核对|查询|查一下|检索|搜索|看看|分析)?/gi,
  /使用\s*[A-Za-z0-9_.-]*mcp[A-Za-z0-9_.-]*\s*(?:帮我)?(?:核对|查询|检索|搜索)?/gi,
  /帮我(?:查一下|核对|检索|找一下|看看)?/g,
  /请问(?:一下)?/g,
  /麻烦(?:帮我)?/g,
  /我想(?:知道|问一下|了解)/g,
  /(?:的)?法律依据(?:是什么|有哪些|在哪(?:里)?)?/g,
  /(?:有)?什么法律依据/g,
  /有什么法律规定/g,
  /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:check|verify|look\s+up|find|search|tell\s+me)\b/gi,
  /\busing\s+[a-z0-9_.-]*mcp[a-z0-9_.-]*\b/gi,
  /\bwhat\s+(?:is|are)\s+the\s+legal\s+basis\s+(?:for|of)\b/gi,
  /\bplease\s+(?:check|verify|find|search)\b/gi,
  /\b(?:bitte\s+)?(?:prüfen\s+sie|kannst\s+du\s+prüfen|was\s+ist\s+die\s+rechtsgrundlage\s+für)\b/gi,
  /(?:の)?法的根拠(?:は何ですか|を教えて(?:ください)?)?/g,
  /(?:を)?調べて(?:ください)?/g,
  /教えてください/g,
  /\b(?:pouvez-vous|peux-tu|veuillez)\s+(?:vérifier|chercher|me\s+dire)\b/gi,
  /\bquelle\s+est\s+la\s+base\s+légale\s+(?:de|pour)\b/gi,
  /\b(?:por\s+favor\s+)?(?:puedes|puede)\s+(?:verificar|comprobar|buscar)\b/gi,
  /\bcuál\s+es\s+la\s+base\s+legal\s+(?:de|para)\b/gi,
];

// ---------------------------------------------------------------------------
// Date Extraction: Validated Gregorian Dates vs Instrument Year Labels
// ---------------------------------------------------------------------------

function isValidGregorianDate(year: number, month: number, day: number): boolean {
  if (year < 1800 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const MONTH_NAME_MAP: Record<string, number> = {
  january: 1,
  jan: 1,
  januar: 1,
  janvier: 1,
  enero: 1,
  february: 2,
  feb: 2,
  februar: 2,
  février: 2,
  febrero: 2,
  march: 3,
  mar: 3,
  märz: 3,
  mars: 3,
  marzo: 3,
  april: 4,
  apr: 4,
  avril: 4,
  abril: 4,
  may: 5,
  mai: 5,
  mayo: 5,
  june: 6,
  jun: 6,
  juni: 6,
  juin: 6,
  junio: 6,
  july: 7,
  jul: 7,
  juli: 7,
  juillet: 7,
  julio: 7,
  august: 8,
  aug: 8,
  août: 8,
  agosto: 8,
  september: 9,
  sep: 9,
  sept: 9,
  septembre: 9,
  septiembre: 9,
  october: 10,
  oct: 10,
  oktober: 10,
  octobre: 10,
  octubre: 10,
  november: 11,
  nov: 11,
  novembre: 11,
  noviembre: 11,
  december: 12,
  dec: 12,
  dezember: 12,
  décembre: 12,
  diciembre: 12,
};

function extractDatesAndInstrumentYears(
  raw: string,
  cuToCp: number[],
): {
  explicitAsOf: ScopeValue | null;
  eventDates: ScopeValue[];
  instrumentYearLabels: ScopeValue[];
  ambiguousDates: string[];
  dateSpanRanges: Array<{ start: number; end: number }>;
} {
  const eventDates: ScopeValue[] = [];
  const instrumentYearLabels: ScopeValue[] = [];
  const ambiguousDates: string[] = [];
  const dateSpanRanges: Array<{ start: number; end: number }> = [];
  let explicitAsOf: ScopeValue | null = null;

  const addDate = (iso: string, cuStart: number, cuEnd: number, isExplicitOperator: boolean) => {
    const span = makeSpanFromCodeUnits(raw, cuToCp, cuStart, cuEnd);
    dateSpanRanges.push({ start: cuStart, end: cuEnd });
    const sv: ScopeValue = { value: iso, basis: "explicit_text", span };
    if (!eventDates.some((d) => d.value === iso && d.span?.start === span.start)) {
      eventDates.push(sv);
    }
    if (isExplicitOperator || !explicitAsOf) {
      explicitAsOf = sv;
    }
  };

  // 1. Explicit ISO YYYY-MM-DD (optionally preceded by as_of / as of / 截至)
  for (const m of raw.matchAll(
    /(?:(as[\s_-]*of|截至|在|on)\s*)?(\d{4})-(\d{2})-(\d{2})\b/gi,
  )) {
    const y = Number.parseInt(m[2]!, 10);
    const mo = Number.parseInt(m[3]!, 10);
    const d = Number.parseInt(m[4]!, 10);
    if (isValidGregorianDate(y, mo, d)) {
      const idx = m.index ?? 0;
      addDate(formatIsoDate(y, mo, d), idx, idx + m[0].length, Boolean(m[1]));
    }
  }

  // 2. CJK YYYY年M月D日
  for (const m of raw.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
    const y = Number.parseInt(m[1]!, 10);
    const mo = Number.parseInt(m[2]!, 10);
    const d = Number.parseInt(m[3]!, 10);
    if (isValidGregorianDate(y, mo, d)) {
      const idx = m.index ?? 0;
      addDate(formatIsoDate(y, mo, d), idx, idx + m[0].length, true);
    }
  }

  // 3. Named-month Gregorian dates ("14 September 2025", "September 14, 2025", "14. September 2025", "14 de septiembre de 2025")
  const monthPat = Object.keys(MONTH_NAME_MAP).join("|");
  const dmyRe = new RegExp(
    `\\b(\\d{1,2})\\.?\\s+(?:de\\s+)?(${monthPat})\\.?\\s+(?:de\\s+)?(\\d{4})\\b`,
    "gi",
  );
  for (const m of raw.matchAll(dmyRe)) {
    const d = Number.parseInt(m[1]!, 10);
    const mo = MONTH_NAME_MAP[m[2]!.toLowerCase()] ?? 0;
    const y = Number.parseInt(m[3]!, 10);
    if (isValidGregorianDate(y, mo, d)) {
      const idx = m.index ?? 0;
      addDate(formatIsoDate(y, mo, d), idx, idx + m[0].length, false);
    }
  }

  const mdyRe = new RegExp(`\\b(${monthPat})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi");
  for (const m of raw.matchAll(mdyRe)) {
    const mo = MONTH_NAME_MAP[m[1]!.toLowerCase()] ?? 0;
    const d = Number.parseInt(m[2]!, 10);
    const y = Number.parseInt(m[3]!, 10);
    if (isValidGregorianDate(y, mo, d)) {
      const idx = m.index ?? 0;
      addDate(formatIsoDate(y, mo, d), idx, idx + m[0].length, false);
    }
  }

  // 4. Ambiguous slash dates like 03/04/25 or 03/04/2025 where both components <= 12
  for (const m of raw.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g)) {
    const a = Number.parseInt(m[1]!, 10);
    const b = Number.parseInt(m[2]!, 10);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b) {
      ambiguousDates.push(`ambiguous_date:${m[0]}`);
    }
  }

  // 5. Instrument year labels (e.g. "2025住房租赁条例", "2025年住房租赁条例", "2025 regulation", "Act 1996", "法释〔2020〕17号")
  const instYearPatterns = [
    /(\d{4})年?[\u4E00-\u9FFF]{2,20}(?:条例|办法|法典|法|规定|司法解释|解释|决定)/g,
    /\b(\d{4})\s+(?:regulation|act|statute|code|directive|decree|law|ordinance|bill)\b/gi,
    /\b(?:act|regulation|convention|vclt|era|dpa|hra)\s*\(?(\d{4})\)?\b/gi,
    /法释\s*[〔\[【(（]\s*(\d{4})\s*[〕\]】)）]\s*\d+\s*号/g,
  ];
  for (const re of instYearPatterns) {
    for (const m of raw.matchAll(re)) {
      const idx = m.index ?? 0;
      const end = idx + m[0].length;
      if (dateSpanRanges.some((r) => spansOverlap(r, { start: idx, end }))) continue;
      const span = makeSpanFromCodeUnits(raw, cuToCp, idx, end);
      instrumentYearLabels.push({
        value: m[0],
        basis: "instrument",
        span,
      });
    }
  }

  return {
    explicitAsOf,
    eventDates,
    instrumentYearLabels,
    ambiguousDates,
    dateSpanRanges,
  };
}

// ---------------------------------------------------------------------------
// Tier-1 Universal CJK Particle/Clause Segmentation
// ---------------------------------------------------------------------------

const CJK_STATUTORY_LEXICON: readonly string[] = [
  // Multi-char statutory & everyday legal terms (longest matched first)
  "中华人民共和国民法典",
  "商品房屋租赁管理办法",
  "个人信息保护法",
  "消费者权益保护法",
  "住房租赁条例",
  "借地借家法",
  "劳动合同法",
  "食品安全法",
  "惩罚性赔偿",
  "不定期租赁",
  "优先承租权",
  "股东知情权",
  "退一赔十",
  "退一赔三",
  "末位淘汰",
  "数据出境",
  "跨境传输",
  "跨境提供",
  "不可抗力",
  "情势变更",
  "协商一致",
  "未经同意",
  "格式条款",
  "租赁合同",
  "租赁期限",
  "房屋租赁",
  "合同期内",
  "单方面",
  "违法解除",
  "解除合同",
  "变更合同",
  "经济补偿",
  "赔偿金",
  "违约责任",
  "违约金",
  "诉讼时效",
  "仲裁时效",
  "过期食品",
  "消费欺诈",
  "食品安全",
  "个人信息",
  "隐私权",
  "删除权",
  "用人单位",
  "劳动者",
  "出租人",
  "承租人",
  "小股东",
  "异议股东",
  "会计账簿",
  "股权回购",
  "租期内",
  "房东",
  "租客",
  "租户",
  "涨租",
  "加房租",
  "涨房租",
  "提租",
  "租金",
  "押金",
  "续租",
  "退租",
  "辞退",
  "开除",
  "解雇",
  "裁员",
  "员工",
  "公司",
  "老板",
  "企业",
  "客户数据",
  "用户数据",
  "删数据",
  "查账",
  "回购",
  "分红",
  "条约",
  "保留",
  "反对",
  "生效",
  "无效",
  "撤销",
  "解除",
  "变更",
  "违约",
  "赔偿",
  "补偿",
  "单方",
  "不得",
  "禁止",
  "除外",
  "但是",
  "家賃の値上げ",
  "賃貸人",
  "賃借人",
  "借賃",
  "賃料",
  "大家",
].sort((a, b) => b.length - a.length);

const CJK_PARTICLE_SPLIT_RE =
  /(?:以(?=[\u4E00-\u9FFF])|为由|能否|是否|可否|能不能|可以|应当|应该|怎么|如何|如果|但是|因为|由于|关于|针对|期间|的|了|吗|呢|把|被|将|对|与|和|及|或|或者|以及|还是|在|の|は|が|を|に|で|と|から|まで|より|か|ですか)/g;

const KO_TRAILING_PARTICLE_RE = /(?:에서|에게|으로|은|는|이|가|을|를|에|의|로)$/;

/**
 * Segments CJK prose without any ConceptPack by splitting on grammatical particles
 * (Chinese `的/了/吗/呢/以…为由/能否/是否/在…内`, Japanese `の/は/が/を/に/で`,
 * Korean trailing particles `은/는/이/가/을/를/에/에서/에게/으로/로/의`)
 * and applying greedy longest-match over statutory lexicon terms.
 */
export function segmentCjkClause(text: string): string[] {
  const results: string[] = [];
  const runs = text.match(
    /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]+/g,
  );
  if (!runs) return results;

  for (const run of runs) {
    // Pure Hangul word: strip trailing Korean particle cleanly without splitting inside stems
    if (/^[\uAC00-\uD7AF]+$/.test(run)) {
      const stripped = run.replace(KO_TRAILING_PARTICLE_RE, "");
      if (stripped.length >= 2) {
        results.push(stripped);
      } else if (run.length >= 2) {
        results.push(run);
      }
      continue;
    }
    // First apply greedy lexicon matching on the run so multi-char legal phrases
    // containing particles (e.g. `家賃の値上げ`, `租期内`) stay intact before particle splitting
    const chunks: Array<{ text: string; atomic: boolean }> = [];
    let pos = 0;
    let buf = "";
    while (pos < run.length) {
      let matched: string | null = null;
      for (const word of CJK_STATUTORY_LEXICON) {
        if (run.startsWith(word, pos)) {
          matched = word;
          break;
        }
      }
      if (matched) {
        if (buf.length > 0) {
          chunks.push({ text: buf, atomic: false });
          buf = "";
        }
        chunks.push({ text: matched, atomic: true });
        pos += matched.length;
      } else {
        buf += run[pos]!;
        pos++;
      }
    }
    if (buf.length > 0) {
      chunks.push({ text: buf, atomic: false });
    }

    for (const chunk of chunks) {
      if (chunk.atomic) {
        results.push(chunk.text);
        continue;
      }
      // Split residual non-lexicon CJK spans on particles
      const subParts = chunk.text
        .split(CJK_PARTICLE_SPLIT_RE)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      for (const sp of subParts) {
        results.push(sp);
      }
    }
  }

  return [...new Set(results)];
}

// ---------------------------------------------------------------------------
// Tier-1 Composable Atomic Actor × Act × Object × Remedy Everyday->Statutory Bridges
// (Works 100% independently when conceptPacks = []!)
// ---------------------------------------------------------------------------

interface AtomicBridge {
  id: string;
  role: ConceptRole;
  domain: string;
  surfaces: string[];
  statutoryByLocale: Record<string, string[]>;
  weight: number;
}

const TIER1_ATOMIC_BRIDGES: readonly AtomicBridge[] = [
  // --- Housing / Tenancy ---
  {
    id: "atomic.actor.lessor",
    role: "actor",
    domain: "housing",
    surfaces: ["房东", "房主", "业主", "landlord", "Vermieter", "大家", "bailleur", "propriétaire", "casero", "arrendador"],
    statutoryByLocale: {
      "zh-Hans": ["出租人"],
      en: ["lessor", "landlord"],
      de: ["Vermieter"],
      ja: ["賃貸人"],
      fr: ["bailleur"],
      es: ["arrendador"],
    },
    weight: 0.9,
  },
  {
    id: "atomic.actor.lessee",
    role: "actor",
    domain: "housing",
    surfaces: ["租客", "租户", "房客", "tenant", "Mieter", "借主", "locataire", "inquilino", "arrendatario"],
    statutoryByLocale: {
      "zh-Hans": ["承租人"],
      en: ["lessee", "tenant"],
      de: ["Mieter"],
      ja: ["賃借人"],
      fr: ["locataire", "preneur"],
      es: ["arrendatario"],
    },
    weight: 0.85,
  },
  {
    id: "atomic.act.rent_increase",
    role: "act",
    domain: "housing",
    surfaces: [
      "涨租",
      "加房租",
      "房租涨价",
      "涨房租",
      "提租",
      "raise rent",
      "increase rent",
      "rent increase",
      "erhöht Miete",
      "Mieterhöhung",
      "家賃の値上げ",
      "賃料増額",
      "augmenter le loyer",
      "subir el alquiler",
    ],
    statutoryByLocale: {
      "zh-Hans": ["提高租金水平", "租金", "变更合同"],
      en: ["rent increase", "rent adjustment", "lease modification"],
      de: ["Mieterhöhung", "ortsübliche Vergleichsmiete", "Zustimmung"],
      ja: ["建物の借賃", "賃料", "増減請求"],
      fr: ["révision du loyer", "loyer"],
      es: ["actualización de la renta", "renta"],
    },
    weight: 1.0,
  },
  {
    id: "atomic.condition.lease_term",
    role: "condition",
    domain: "housing",
    surfaces: ["租期内", "合同期内", "租赁期间", "during the lease", "fixed term", "während der Mietzeit", "期間内"],
    statutoryByLocale: {
      "zh-Hans": ["房屋租赁合同期内", "租赁期限"],
      en: ["lease term", "fixed-term tenancy"],
      de: ["Mietverhältnis", "Zeitmietvertrag"],
      ja: ["賃貸借の期間", "定期建物賃貸借"],
      fr: ["durée du bail"],
      es: ["plazo de duración del arrendamiento"],
    },
    weight: 0.9,
  },
  {
    id: "atomic.condition.unilateral",
    role: "condition",
    domain: "housing",
    surfaces: ["单方面", "单方", "擅自", "未经同意", "unilaterally", "without consent", "einseitig", "ohne Zustimmung", "unilatéralement", "unilateralmente"],
    statutoryByLocale: {
      "zh-Hans": ["单方", "未经同意", "协商一致"],
      en: ["unilateral", "without consent", "mutual agreement"],
      de: ["Zustimmung", "einseitig", "Vereinbarung"],
      ja: ["合意", "同意なく", "一方的"],
      fr: ["accord des parties", "sans consentement"],
      es: ["acuerdo de las partes", "sin consentimiento"],
    },
    weight: 0.95,
  },

  // --- Employment / Wrongful Dismissal / 2N ---
  {
    id: "atomic.actor.employer",
    role: "actor",
    domain: "employment",
    surfaces: ["公司", "老板", "单位", "用人单位", "employer", "Arbeitgeber", "employeur", "empleador", "会社"],
    statutoryByLocale: {
      "zh-Hans": ["用人单位"],
      en: ["employer"],
      de: ["Arbeitgeber"],
      ja: ["使用者"],
      fr: ["employeur"],
      es: ["empleador", "empresario"],
    },
    weight: 0.85,
  },
  {
    id: "atomic.actor.employee",
    role: "actor",
    domain: "employment",
    surfaces: ["员工", "打工人", "职员", "工人", "劳动者", "employee", "worker", "Arbeitnehmer", "salarié", "trabajador", "労働者"],
    statutoryByLocale: {
      "zh-Hans": ["劳动者"],
      en: ["employee", "worker"],
      de: ["Arbeitnehmer"],
      ja: ["労働者"],
      fr: ["salarié"],
      es: ["trabajador"],
    },
    weight: 0.85,
  },
  {
    id: "atomic.act.dismissal",
    role: "act",
    domain: "employment",
    surfaces: [
      "末位淘汰",
      "辞退",
      "开除",
      "解雇",
      "炒鱿鱼",
      "劝退",
      "暴力裁员",
      "fired",
      "sacked",
      "unfair dismissal",
      "wrongful dismissal",
      "dismissed",
      "Kündigung",
      "gekündigt",
      "Kündigungsschutz",
      "licenciement",
      "despido",
      "不当解雇",
    ],
    statutoryByLocale: {
      "zh-Hans": ["解除劳动合同", "违法解除劳动合同", "单方解除"],
      en: ["dismissal", "unfair dismissal", "termination of employment"],
      de: ["Kündigung", "Kündigungsschutz", "sozial ungerechtfertigt"],
      ja: ["解雇", "客観的に合理的な理由"],
      fr: ["licenciement", "cause réelle et sérieuse"],
      es: ["despido", "despido improcedente"],
    },
    weight: 1.0,
  },
  {
    id: "atomic.remedy.double_severance_2n",
    role: "remedy",
    domain: "employment",
    surfaces: ["2N", "二倍赔偿", "双倍赔偿", "赔偿金", "N+1", "经济补偿", "severance", "Abfindung", "indemnización"],
    statutoryByLocale: {
      "zh-Hans": ["赔偿金", "二倍", "经济补偿", "违法解除"],
      en: ["compensation", "severance", "reinstatement"],
      de: ["Abfindung", "Weiterbeschäftigung"],
      ja: ["解雇無効", "賃金請求"],
      fr: ["indemnité de licenciement"],
      es: ["indemnización por despido"],
    },
    weight: 0.95,
  },

  // --- Privacy / Personal Data / Cross-Border Transfer ---
  {
    id: "atomic.object.personal_data",
    role: "object",
    domain: "privacy",
    surfaces: [
      "客户数据",
      "用户数据",
      "个人信息",
      "隐私",
      "personal data",
      "my data",
      "privacy",
      "personenbezogene Daten",
      "Datenschutz",
      "données personnelles",
      "mes données",
      "datos personales",
      "mis datos",
      "個人情報",
    ],
    statutoryByLocale: {
      "zh-Hans": ["个人信息", "隐私权", "个人信息处理者"],
      en: ["personal data", "privacy", "data subject"],
      de: ["personenbezogene Daten", "Datenschutz"],
      ja: ["個人情報", "保有個人データ"],
      fr: ["données à caractère personnel"],
      es: ["datos personales"],
    },
    weight: 0.95,
  },
  {
    id: "atomic.act.data_erasure",
    role: "act",
    domain: "privacy",
    surfaces: [
      "删数据",
      "删除信息",
      "删除个人信息",
      "delete my data",
      "erase my data",
      "right to be forgotten",
      "erasure",
      "Löschung",
      "effacer mes données",
      "borrar mis datos",
      "削除請求",
    ],
    statutoryByLocale: {
      "zh-Hans": ["删除", "撤回同意", "个人信息删除"],
      en: ["erasure", "right to erasure", "delete"],
      de: ["Löschung", "Recht auf Löschung"],
      ja: ["消去", "利用停止"],
      fr: ["droit à l'effacement", "effacement"],
      es: ["derecho de supresión", "supresión"],
    },
    weight: 0.95,
  },
  {
    id: "atomic.act.cross_border_data",
    role: "act",
    domain: "privacy",
    surfaces: [
      "数据出境",
      "跨境传输",
      "传到境外",
      "传到海外",
      "cross-border transfer",
      "international data transfer",
      "Drittlandübermittlung",
      "transfert international",
      "transferencia internacional",
      "越境移転",
    ],
    statutoryByLocale: {
      "zh-Hans": ["向境外提供", "安全评估", "标准合同", "个人信息保护认证"],
      en: ["international transfer", "adequacy decision", "standard contractual clauses"],
      de: ["Übermittlung an Drittländer", "Angemessenheitsbeschluss"],
      ja: ["外国にある第三者への提供"],
      fr: ["transfert de données vers un pays tiers"],
      es: ["transferencia internacional de datos"],
    },
    weight: 1.0,
  },

  // --- Consumer Defects / Food Safety / Punitive Damages ---
  {
    id: "atomic.object.defective_food_goods",
    role: "object",
    domain: "consumer",
    surfaces: ["过期食品", "问题食品", "假货", "劣质商品", "消费欺诈", "expired food", "defective product", "consumer fraud"],
    statutoryByLocale: {
      "zh-Hans": ["不符合食品安全标准的食品", "欺诈行为", "消费者权益"],
      en: ["defective product", "food safety", "consumer protection"],
      de: ["Sachmangel", "Verbraucherschutz"],
      ja: ["消費者契約", "食品衛生"],
      fr: ["défaut de conformité", "consommateur"],
      es: ["producto defectuoso", "consumidor"],
    },
    weight: 0.95,
  },
  {
    id: "atomic.remedy.punitive_damages",
    role: "remedy",
    domain: "consumer",
    surfaces: ["退一赔十", "十倍赔偿", "退一赔三", "三倍赔偿", "惩罚性赔偿", "punitive damages", "treble damages"],
    statutoryByLocale: {
      "zh-Hans": ["惩罚性赔偿", "价款十倍", "增加赔偿", "三倍"],
      en: ["punitive damages", "statutory damages", "compensation"],
      de: ["Schadensersatz"],
      ja: ["損害賠償"],
      fr: ["dommages-intérêts"],
      es: ["indemnización de daños y perjuicios"],
    },
    weight: 1.0,
  },

  // --- Contract Breach / Force Majeure / Hardship ---
  {
    id: "atomic.condition.force_majeure",
    role: "condition",
    domain: "contract",
    surfaces: ["不可抗力", "情势变更", "force majeure", "hardship", "höhere Gewalt", "Störung der Geschäftsgrundlage", "imprévision", "fuerza mayor"],
    statutoryByLocale: {
      "zh-Hans": ["不可抗力", "情势变更", "重大变化", "免除责任"],
      en: ["force majeure", "frustration", "impossibility"],
      de: ["Störung der Geschäftsgrundlage", "Unmöglichkeit", "höhere Gewalt"],
      ja: ["不可抗力", "事情変更"],
      fr: ["force majeure", "imprévision"],
      es: ["fuerza mayor", "rebus sic stantibus"],
    },
    weight: 0.95,
  },
  {
    id: "atomic.act.contract_breach",
    role: "act",
    domain: "contract",
    surfaces: ["违约", "毁约", "拒不履行", "解除合同", "breach of contract", "Vertragsverletzung", "inexécution", "incumplimiento"],
    statutoryByLocale: {
      "zh-Hans": ["违约责任", "继续履行", "赔偿损失", "解除合同"],
      en: ["breach of contract", "damages", "termination"],
      de: ["Pflichtverletzung", "Schadensersatz", "Rücktritt"],
      ja: ["債務不履行", "損害賠償", "解除"],
      fr: ["inexécution", "résolution", "dommages-intérêts"],
      es: ["incumplimiento", "resolución", "indemnización"],
    },
    weight: 0.9,
  },

  // --- Corporate / Shareholder Rights ---
  {
    id: "atomic.object.shareholder_rights",
    role: "object",
    domain: "corporate",
    surfaces: ["小股东", "股东知情权", "查账", "看财务报表", "股权回购", "退股", "shareholder inspection", "minority shareholder", "appraisal right"],
    statutoryByLocale: {
      "zh-Hans": ["股东知情权", "查阅", "会计账簿", "请求公司收购其股权"],
      en: ["shareholder inspection", "books and records", "appraisal remedy"],
      de: ["Auskunftsrecht", "Gesellschafter", "Abfindung"],
      ja: ["会計帳簿閲覧請求権", "株式買取請求権"],
      fr: ["droit de communication", "associé minoritaire"],
      es: ["derecho de información del socio", "derecho de separación"],
    },
    weight: 0.95,
  },

  // --- International Treaties ---
  {
    id: "atomic.object.treaty",
    role: "object",
    domain: "treaty",
    surfaces: ["条约", "公约", "保留", "缔约国", "treaty", "reservation", "ratification", "depositary", "traité", "réserve", "tratado", "reserva"],
    statutoryByLocale: {
      "zh-Hans": ["条约", "保留", "生效", "批准"],
      en: ["treaty", "reservation", "entry into force", "depositary"],
      de: ["Vertrag", "Vorbehalt", "Inkrafttreten"],
      ja: ["条約", "留保", "効力発生"],
      fr: ["traité", "réserve", "entrée en vigueur"],
      es: ["tratado", "reserva", "entrada en vigor"],
    },
    weight: 0.9,
  },
];

function jurisdictionToDefaultLocale(jurisdictionId: string | null, fallbackLocale: string): string {
  if (!jurisdictionId) return fallbackLocale;
  if (jurisdictionId.startsWith("cn")) return "zh-Hans";
  if (jurisdictionId.startsWith("de") || jurisdictionId.startsWith("ch")) return "de";
  if (jurisdictionId.startsWith("jp")) return "ja";
  if (jurisdictionId.startsWith("fr")) return "fr";
  if (jurisdictionId.startsWith("es")) return "es";
  if (jurisdictionId.startsWith("uk") || jurisdictionId.startsWith("us") || jurisdictionId.startsWith("eu")) {
    return "en";
  }
  return fallbackLocale;
}

// ---------------------------------------------------------------------------
// Core Query Framing Engine: `frameQuery(input, conceptPacks?, clock?)`
// ---------------------------------------------------------------------------

/**
 * Frames a raw natural-language or structured legal query into one or more
 * deterministic `Frame` objects (splitting comparative multi-jurisdiction
 * questions into independent frames).
 *
 * Operates as a two-tier architecture:
 * - **Tier-1 (Zero-Hardcoding)**: Works with `conceptPacks = []` — strips
 *   conversational/tool-meta wrappers, preserves quotes/booleans/polarity terms,
 *   extracts explicit jurisdictions & dates without silent defaults, splits
 *   German compounds, segments CJK clauses, applies composable atomic
 *   `Actor × Act × Object × Remedy` bridges, and emits a 5-tier progressive
 *   relaxation query plan.
 * - **Tier-2 (6-Locale ConceptPacks)**: Optionally overlays curated locale
 *   packs (`data/concepts/*.json`) using longest-surface match, `requires_any`
 *   / `excludes` gates, issue slots, statutory anchors, and missing-fact cues.
 */
export function frameQuery(
  input: string | FrameQueryInput,
  conceptPacks: readonly ConceptPack[] = [],
  _clock?: () => Date,
): Frame[] {
  const req: FrameQueryInput =
    typeof input === "string" ? { query: input } : input;
  const raw = req.query;
  const cuToCp = buildCodeUnitToCodePointMap(raw);
  const locale = detectQueryLocale(raw, req.languages);
  const workspaceScope: WorkspaceScope = req.workspace_scope ?? "public";

  // 1. Extract protected quoted spans & signed exclusions BEFORE any rewriting
  const phrases: Span[] = [];
  const negatives: Span[] = [];
  const booleanOperators: string[] = [];
  const protectedRanges: Array<{ start: number; end: number }> = [];

  for (const m of raw.matchAll(/(-?)(?:"([^"]+)"|“([^”]+)”|「([^」]+)」|『([^』]+)』|«([^»]+)»)/g)) {
    const idx = m.index ?? 0;
    const end = idx + m[0].length;
    const isNeg = m[1] === "-";
    const inner = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "";
    if (!inner.trim()) continue;
    const span = makeSpanFromCodeUnits(raw, cuToCp, idx, end);
    protectedRanges.push({ start: idx, end });
    if (isNeg) {
      negatives.push(span);
    } else {
      phrases.push(span);
    }
  }

  // Signed bare exclusions (`-word`) and `NOT word` outside quoted spans
  for (const m of raw.matchAll(/(?:^|\s)-([^\s"“”「」()]+)|\bNOT\s+([^\s"“”「」()]+)/g)) {
    const fullIdx = m.index ?? 0;
    const token = m[1] ?? m[2] ?? "";
    if (!token) continue;
    const tokStart = fullIdx + m[0].lastIndexOf(token);
    const tokEnd = tokStart + token.length;
    if (protectedRanges.some((r) => spansOverlap(r, { start: tokStart, end: tokEnd }))) continue;
    negatives.push(makeSpanFromCodeUnits(raw, cuToCp, fullIdx, tokEnd));
    protectedRanges.push({ start: fullIdx, end: tokEnd });
  }

  for (const m of raw.matchAll(/\b(AND|OR|NOT)\b/g)) {
    const idx = m.index ?? 0;
    const end = idx + m[0].length;
    if (protectedRanges.some((r) => spansOverlap(r, { start: idx, end }))) continue;
    booleanOperators.push(m[1]!);
  }

  // 2. Preserve legal polarity & proviso terms
  const polarityTerms: Span[] = [];
  const polarityCuRanges: Array<{ start: number; end: number }> = [];
  for (const re of POLARITY_PATTERNS) {
    re.lastIndex = 0;
    for (const m of raw.matchAll(re)) {
      const idx = m.index ?? 0;
      const end = idx + m[0].length;
      if (polarityCuRanges.some((r) => spansOverlap(r, { start: idx, end }))) continue;
      polarityCuRanges.push({ start: idx, end });
      polarityTerms.push(makeSpanFromCodeUnits(raw, cuToCp, idx, end));
    }
  }

  // 3. Extract explicit citations (preserving decimals like `45 CFR 164.520`, `§ 558a`)
  const citations: Span[] = [];
  const parsedCitations: ParsedCitation[] = [];
  const citationPatterns: readonly RegExp[] = [
    /《[^》]{2,50}》(?:\s*第\s*[零〇一二两兩三四五六七八九十百千万\d]+\s*条(?:\s*第\s*[一二三四五六七八九十\d]+\s*款)?)?/g,
    /\b\d+\s+CFR\s+(?:Part\s+\d+\s*)?§?\s*\d+(?:\.\d+)*(?:\([a-z0-9]+\))*/gi,
    /\b(?:BGB|GG|KSchG)\s*§+\s*\d+[a-z]?(?:\s*Abs\.?\s*\d+)?/gi,
    /§+\s*\d+[a-z]?\s+(?:Abs\.?\s*\d+\s+)?(?:BGB|GG|KSchG)\b/gi,
    /\b(?:GDPR|DSGVO|RGPD|Regulation\s*\(EU\)\s*2016\/679|32016R0679)\s+(?:Art\.?|Article)\s*\d+[a-z]?(?:\(\d+\))*/gi,
    /\bukpga\/\d{4}\/\d+(?:\/section\/\d+)?/gi,
    /\b(?:ERA\s+1996|Employment\s+Rights\s+Act\s+1996)\s+ss?\.?\s*\d+[a-z]?(?:\(\d+\))*/gi,
    /法释\s*[〔\[【(（]\s*\d{4}\s*[〕\]】)）]\s*\d+\s*号/g,
    /(?:国务院|住建部|住房和城乡建设部)令第\s*\d+\s*号/g,
    /借地借家法\s*第?\s*\d+\s*条/g,
    /民法典\s*第\s*[零〇一二两兩三四五六七八九十百千万\d]+\s*条/g,
    /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/g,
  ];
  const citationCuRanges: Array<{ start: number; end: number }> = [];
  for (const re of citationPatterns) {
    re.lastIndex = 0;
    for (const m of raw.matchAll(re)) {
      const idx = m.index ?? 0;
      const end = idx + m[0].length;
      if (citationCuRanges.some((r) => spansOverlap(r, { start: idx, end }))) continue;
      citationCuRanges.push({ start: idx, end });
      const span = makeSpanFromCodeUnits(raw, cuToCp, idx, end);
      citations.push(span);
      parsedCitations.push(parseCitation(span.raw));
    }
  }

  // 4. Extract explicit dates vs instrument year labels
  const dateInfo = extractDatesAndInstrumentYears(raw, cuToCp);

  // 5. Extract explicit jurisdictions (NEVER infer jurisdiction from language alone!)
  const extractedJurisdictions: ScopeValue[] = [];
  const seenExtractedJ = new Set<string>();
  const jurCuRanges: Array<{ start: number; end: number }> = [];

  for (const entry of JURISDICTION_LEXICON) {
    for (const pat of entry.patterns) {
      pat.lastIndex = 0;
      for (const m of raw.matchAll(pat)) {
        const idx = m.index ?? 0;
        const end = idx + m[0].length;
        if (!hasWordBoundary(raw, idx, end)) continue;
        if (seenExtractedJ.has(entry.jurisdictionId)) continue;
        seenExtractedJ.add(entry.jurisdictionId);
        jurCuRanges.push({ start: idx, end });
        extractedJurisdictions.push({
          value: entry.jurisdictionId,
          basis: entry.basis,
          span: makeSpanFromCodeUnits(raw, cuToCp, idx, end),
        });
      }
    }
  }

  // Check ambiguous standalone scope mentions
  const baseUnresolvedScope: string[] = [...dateInfo.ambiguousDates];
  for (const amb of AMBIGUOUS_SCOPE_PATTERNS) {
    amb.re.lastIndex = 0;
    if (amb.re.test(raw) && extractedJurisdictions.length === 0 && !(req.jurisdictions?.length)) {
      baseUnresolvedScope.push(amb.label);
    }
  }

  // Reconcile argument jurisdictions vs extracted text jurisdictions
  const argJurisdictions: ScopeValue[] = (req.jurisdictions ?? []).map((j) => ({
    value: j,
    basis: "argument",
  }));
  const scopeConflicts: ScopeConflict[] = [];

  if (argJurisdictions.length > 0 && extractedJurisdictions.length > 0) {
    const argSet = new Set(argJurisdictions.map((a) => a.value.toLowerCase()));
    for (const ext of extractedJurisdictions) {
      if (!argSet.has(ext.value.toLowerCase())) {
        scopeConflicts.push({
          field: "jurisdiction",
          argument_value: argJurisdictions[0]!.value,
          extracted_value: ext.value,
          span: ext.span,
        });
      }
    }
  }

  // Reconcile argument as_of vs extracted explicit as_of
  let resolvedAsOf: ScopeValue | null = null;
  if (req.as_of) {
    resolvedAsOf = { value: req.as_of, basis: "argument" };
    if (dateInfo.explicitAsOf && dateInfo.explicitAsOf.value !== req.as_of) {
      scopeConflicts.push({
        field: "as_of",
        argument_value: req.as_of,
        extracted_value: dateInfo.explicitAsOf.value,
        span: dateInfo.explicitAsOf.span,
      });
    }
  } else if (dateInfo.explicitAsOf) {
    resolvedAsOf = dateInfo.explicitAsOf;
  }

  // 6. Strip conversational / tool-meta wrappers strictly outside protected spans
  const cleanedOutsideQuotes = stripConversationalWrappers(raw, protectedRanges);

  // 7. Split German compounds on >=10-char Latin words
  const decomposedCompounds: Array<{ original: string; parts: string[] }> = [];
  const seenCompounds = new Set<string>();
  for (const m of cleanedOutsideQuotes.matchAll(/\b[\p{L}]{10,}\b/gu)) {
    const word = m[0];
    if (isCjkChar(word[0] ?? "")) continue;
    const key = word.toLowerCase();
    if (seenCompounds.has(key)) continue;
    const parts = splitGermanCompound(word);
    if (parts.length >= 2) {
      seenCompounds.add(key);
      decomposedCompounds.push({ original: word, parts });
    }
  }

  // 8. Determine target jurisdiction frame list:
  //    - If multiple distinct jurisdictions were explicitly requested/extracted -> split into N independent frames!
  //    - If 1 jurisdiction -> 1 scoped frame.
  //    - If 0 jurisdictions -> 1 unscoped frame with `jurisdictions: []` and `unresolved_scope` populated (ZERO silent guessing!).
  const effectiveJurisdictions: ScopeValue[] =
    argJurisdictions.length > 0 ? argJurisdictions : extractedJurisdictions;

  const targetFrameScopes: Array<ScopeValue[]> =
    effectiveJurisdictions.length >= 2
      ? effectiveJurisdictions.map((j) => [j])
      : [effectiveJurisdictions];

  const filters: Frame["filters"] = {
    sources: req.sources,
    authority_types: req.authority_types,
    document_kinds: req.document_kinds,
    languages: req.languages,
    extra_filters: req.extra_filters,
  };

  return targetFrameScopes.map((frameJurisdictions) =>
    buildSingleFrame({
      raw,
      cuToCp,
      cleanedQuery: cleanedOutsideQuotes,
      locale,
      workspaceScope,
      frameJurisdictions,
      asOf: resolvedAsOf,
      eventDates: dateInfo.eventDates,
      instrumentYearLabels: dateInfo.instrumentYearLabels,
      citations,
      parsedCitations,
      phrases,
      negatives,
      booleanOperators,
      polarityTerms,
      decomposedCompounds,
      baseUnresolvedScope,
      scopeConflicts,
      conceptPacks,
      filters,
      jurCuRanges,
    }),
  );
}

function stripConversationalWrappers(
  raw: string,
  protectedRanges: Array<{ start: number; end: number }>,
): string {
  // Replace non-protected spans with stripped versions while preserving protected quoted spans verbatim
  const sorted = [...protectedRanges].sort((a, b) => a.start - b.start);
  const segments: Array<{ text: string; protected: boolean }> = [];
  let cursor = 0;
  for (const r of sorted) {
    if (r.start > cursor) {
      segments.push({ text: raw.slice(cursor, r.start), protected: false });
    }
    if (r.end > r.start) {
      segments.push({ text: raw.slice(r.start, r.end), protected: true });
    }
    cursor = Math.max(cursor, r.end);
  }
  if (cursor < raw.length) {
    segments.push({ text: raw.slice(cursor), protected: false });
  }

  const rebuilt = segments
    .map((seg) => {
      if (seg.protected) return seg.text;
      let text = seg.text;
      for (const pat of CONVERSATIONAL_STRIP_PATTERNS) {
        pat.lastIndex = 0;
        text = text.replace(pat, " ");
      }
      return text;
    })
    .join(" ");

  return normalizeLegalText(rebuilt)
    .replace(/^[，,。；;：:？?！!\s]+|[，,。；;：:？?！!\s]+$/g, "")
    .trim();
}

function matchSurfaceInRaw(
  raw: string,
  cuToCp: number[],
  surface: string,
): Span | null {
  const lowerRaw = raw.toLowerCase();
  const lowerSurface = surface.toLowerCase();
  let startFrom = 0;
  while (startFrom <= lowerRaw.length - lowerSurface.length) {
    const idx = lowerRaw.indexOf(lowerSurface, startFrom);
    if (idx < 0) return null;
    const end = idx + lowerSurface.length;
    if (hasWordBoundary(raw, idx, end)) {
      return makeSpanFromCodeUnits(raw, cuToCp, idx, end);
    }
    startFrom = idx + 1;
  }
  return null;
}

function buildSingleFrame(ctx: {
  raw: string;
  cuToCp: number[];
  cleanedQuery: string;
  locale: string;
  workspaceScope: WorkspaceScope;
  frameJurisdictions: ScopeValue[];
  asOf: ScopeValue | null;
  eventDates: ScopeValue[];
  instrumentYearLabels: ScopeValue[];
  citations: Span[];
  parsedCitations: ParsedCitation[];
  phrases: Span[];
  negatives: Span[];
  booleanOperators: string[];
  polarityTerms: Span[];
  decomposedCompounds: Array<{ original: string; parts: string[] }>;
  baseUnresolvedScope: string[];
  scopeConflicts: ScopeConflict[];
  conceptPacks: readonly ConceptPack[];
  filters: Frame["filters"];
  jurCuRanges: Array<{ start: number; end: number }>;
}): Frame {
  const primaryJurisdiction = ctx.frameJurisdictions[0]?.value ?? null;
  const targetLocale = jurisdictionToDefaultLocale(primaryJurisdiction, ctx.locale);

  const unresolvedScope = [...ctx.baseUnresolvedScope];
  const missingFacts: string[] = [];

  if (ctx.frameJurisdictions.length === 0) {
    if (!unresolvedScope.includes("jurisdiction_unspecified")) {
      unresolvedScope.push("jurisdiction_unspecified");
    }
    missingFacts.push("jurisdiction_and_locality");
  }
  if (!ctx.asOf) {
    missingFacts.push("event_or_as_of_date");
  }

  // --- Tier-2 ConceptPack Matching (longest surface first, deterministic tie-break by concept.id) ---
  const matchedPackConcepts: Array<{
    concept: Concept;
    span: Span;
    pack: ConceptPack;
    alternatives: string[];
  }> = [];

  if (ctx.conceptPacks.length > 0) {
    const candidateMatches: Array<{
      concept: Concept;
      pack: ConceptPack;
      span: Span;
      surfaceLen: number;
      directJurisdictionMatch: boolean;
    }> = [];

    for (const pack of ctx.conceptPacks) {
      for (const concept of pack.concepts) {
        const matchesJurisdiction =
          primaryJurisdiction === null ||
          concept.jurisdictions.length === 0 ||
          concept.jurisdictions.includes(primaryJurisdiction);

        // Allow cross-jurisdiction surface matching when the concept carries translations for targetLocale
        const hasTargetTranslation =
          Boolean(concept.translations[targetLocale]?.length) ||
          Boolean(concept.translations[ctx.locale]?.length);

        if (!matchesJurisdiction && !hasTargetTranslation) continue;

        const sortedSurfaces = [...concept.surfaces].sort((a, b) => b.length - a.length);
        for (const surface of sortedSurfaces) {
          const span = matchSurfaceInRaw(ctx.raw, ctx.cuToCp, surface);
          if (span) {
            candidateMatches.push({
              concept,
              pack,
              span,
              surfaceLen: surface.length,
              directJurisdictionMatch: matchesJurisdiction,
            });
            break;
          }
        }
      }
    }

    // Sort longest surface first, prefer direct jurisdiction match, deterministic tie-break by concept ID
    candidateMatches.sort((a, b) => {
      if (b.surfaceLen !== a.surfaceLen) return b.surfaceLen - a.surfaceLen;
      if (a.directJurisdictionMatch !== b.directJurisdictionMatch) {
        return a.directJurisdictionMatch ? -1 : 1;
      }
      return a.concept.id.localeCompare(b.concept.id);
    });

    // Deduplicate overlapping spans per pack (longest wins)
    const observedIdsByPack = new Map<string, Set<string>>();
    const selectedRaw: typeof candidateMatches = [];
    const claimedSpansByKey = new Map<string, Span[]>();

    for (const cand of candidateMatches) {
      const bucketKey = `${cand.pack.locale}:${cand.concept.role}`;
      const existingSpans = claimedSpansByKey.get(bucketKey) ?? [];
      if (existingSpans.some((s) => spansOverlap(s, cand.span))) continue;
      existingSpans.push(cand.span);
      claimedSpansByKey.set(bucketKey, existingSpans);
      selectedRaw.push(cand);

      const obs = observedIdsByPack.get(cand.pack.locale) ?? new Set<string>();
      obs.add(cand.concept.id);
      observedIdsByPack.set(cand.pack.locale, obs);
    }

    // Enforce `requires_any` and `excludes` against observed concepts before expansion
    for (const cand of selectedRaw) {
      const obs = observedIdsByPack.get(cand.pack.locale) ?? new Set<string>();
      if (
        cand.concept.requires_any.length > 0 &&
        !cand.concept.requires_any.some((reqId) => obs.has(reqId))
      ) {
        continue;
      }
      if (cand.concept.excludes.some((excId) => obs.has(excId))) {
        continue;
      }

      // Cap at 4 statutory terms per concept (per Astra §4.1)
      let alts: string[];
      if (cand.directJurisdictionMatch) {
        alts = cand.concept.statutory.slice(0, 4);
      } else {
        alts = (
          cand.concept.translations[targetLocale] ??
          cand.concept.translations.en ??
          cand.concept.statutory
        ).slice(0, 4);
      }

      if (!matchedPackConcepts.some((m) => m.concept.id === cand.concept.id)) {
        matchedPackConcepts.push({
          concept: cand.concept,
          span: cand.span,
          pack: cand.pack,
          alternatives: alts,
        });
      }
      if (matchedPackConcepts.length >= 8) break; // Cap at 8 concepts per frame
    }
  }

  // Evaluate ConceptPack issues (require all `all_of` + at least one `any_of` if non-empty)
  const issueIds: string[] = [];
  const slots: Slot[] = [];
  const titleKeys: string[] = [];
  const statutoryAnchors: string[] = [];

  for (const pack of ctx.conceptPacks) {
    const activeIds = new Set(
      matchedPackConcepts
        .filter((m) => m.pack.locale === pack.locale)
        .map((m) => m.concept.id),
    );
    if (activeIds.size === 0) continue;

    // Only activate jurisdiction-specific issues whose concepts belong to this frame's jurisdiction
    // (or when jurisdiction is unspecified)
    const packHasDirectJurisdictionConcept = matchedPackConcepts.some(
      (m) =>
        m.pack.locale === pack.locale &&
        (primaryJurisdiction === null ||
          m.concept.jurisdictions.length === 0 ||
          m.concept.jurisdictions.includes(primaryJurisdiction)),
    );
    if (!packHasDirectJurisdictionConcept) continue;

    for (const issue of pack.issues) {
      const allSatisfied =
        issue.all_of.length === 0 || issue.all_of.every((id) => activeIds.has(id));
      const anySatisfied =
        issue.any_of.length === 0 || issue.any_of.some((id) => activeIds.has(id));
      if (!allSatisfied || !anySatisfied) continue;
      if (issue.all_of.length === 0 && issue.any_of.length === 0) continue;

      if (!issueIds.includes(issue.id)) {
        issueIds.push(issue.id);
      }
      for (const slot of issue.slots) {
        if (!slots.some((s) => s.id === slot.id && s.issue_id === slot.issue_id)) {
          slots.push(slot);
        }
      }
      for (const tk of issue.title_keys) {
        if (!titleKeys.includes(tk)) titleKeys.push(tk);
      }
      for (const sa of issue.statutory_anchors ?? []) {
        if (!statutoryAnchors.includes(sa)) statutoryAnchors.push(sa);
      }
      for (const mf of issue.missing_facts ?? []) {
        if (!missingFacts.includes(mf)) missingFacts.push(mf);
      }
    }
  }

  // --- Tier-1 Composable Atomic Bridges (ALWAYS runs; guarantees full framing even when conceptPacks = []!) ---
  const concepts: FramedConcept[] = matchedPackConcepts.map((m) => ({
    id: m.concept.id,
    span: m.span,
    alternatives: m.alternatives,
    weight: m.concept.weight,
    role: m.concept.role,
    source: "tier2_pack",
  }));

  for (const bridge of TIER1_ATOMIC_BRIDGES) {
    if (concepts.length >= 8) break;
    const sortedSurfaces = [...bridge.surfaces].sort((a, b) => b.length - a.length);
    for (const surface of sortedSurfaces) {
      const span = matchSurfaceInRaw(ctx.raw, ctx.cuToCp, surface);
      if (!span) continue;
      // Do not duplicate an already-matched Tier-2 concept covering the exact same span & role
      const alreadyCovered = concepts.some(
        (c) => c.role === bridge.role && spansOverlap(c.span, span),
      );
      if (alreadyCovered) break;

      const alts = (
        bridge.statutoryByLocale[targetLocale] ??
        bridge.statutoryByLocale[ctx.locale] ??
        bridge.statutoryByLocale.en ??
        []
      ).slice(0, 4);

      if (alts.length > 0) {
        concepts.push({
          id: bridge.id,
          span,
          alternatives: alts,
          weight: bridge.weight,
          role: bridge.role,
          source: "tier1_atomic",
        });
      }
      break;
    }
  }

  // If comparative frame is for a different locale (e.g. Chinese query targeting `de-federal`),
  // also check target-locale ConceptPack concepts matching translated terms to populate target jurisdiction anchors!
  if (
    primaryJurisdiction !== null &&
    targetLocale !== ctx.locale &&
    issueIds.length === 0 &&
    ctx.conceptPacks.length > 0
  ) {
    const translatedTerms = new Set(
      concepts.flatMap((c) => c.alternatives.map((a) => a.toLowerCase())),
    );
    for (const pack of ctx.conceptPacks) {
      if (pack.locale !== targetLocale) continue;
      const rawMatchedTargetIds = new Set<string>();
      for (const c of pack.concepts) {
        if (
          c.jurisdictions.length > 0 &&
          !c.jurisdictions.includes(primaryJurisdiction)
        ) {
          continue;
        }
        const hit = [...c.surfaces, ...c.statutory].some((term) =>
          translatedTerms.has(term.toLowerCase()),
        );
        if (hit) rawMatchedTargetIds.add(c.id);
      }
      const matchedTargetIds = new Set<string>();
      for (const c of pack.concepts) {
        if (!rawMatchedTargetIds.has(c.id)) continue;
        if (
          c.requires_any.length > 0 &&
          !c.requires_any.some((reqId) => rawMatchedTargetIds.has(reqId))
        ) {
          continue;
        }
        if (c.excludes.some((excId) => rawMatchedTargetIds.has(excId))) {
          continue;
        }
        matchedTargetIds.add(c.id);
      }
      for (const issue of pack.issues) {
        const allOk =
          issue.all_of.length === 0 || issue.all_of.every((id) => matchedTargetIds.has(id));
        const anyOk =
          issue.any_of.length === 0 || issue.any_of.some((id) => matchedTargetIds.has(id));
        if (allOk && anyOk && (issue.all_of.length > 0 || issue.any_of.length > 0)) {
          if (!issueIds.includes(issue.id)) issueIds.push(issue.id);
          for (const slot of issue.slots) {
            if (!slots.some((s) => s.id === slot.id && s.issue_id === slot.issue_id)) {
              slots.push(slot);
            }
          }
          for (const tk of issue.title_keys) {
            if (!titleKeys.includes(tk)) titleKeys.push(tk);
          }
          for (const sa of issue.statutory_anchors ?? []) {
            if (!statutoryAnchors.includes(sa)) statutoryAnchors.push(sa);
          }
          for (const mf of issue.missing_facts ?? []) {
            if (!missingFacts.includes(mf)) missingFacts.push(mf);
          }
        }
      }
    }
  }

  // --- Extract Segmented Residual Terms (CJK particle/lexicon + Latin content words) ---
  const cjkSegments = segmentCjkClause(ctx.cleanedQuery);
  const latinStopwords = new Set([
    "the",
    "a",
    "an",
    "of",
    "for",
    "to",
    "in",
    "on",
    "at",
    "by",
    "is",
    "are",
    "be",
    "can",
    "my",
    "me",
    "do",
    "does",
    "what",
    "how",
    "der",
    "die",
    "das",
    "ein",
    "eine",
    "und",
    "oder",
    "darf",
    "kann",
    "le",
    "la",
    "les",
    "un",
    "une",
    "de",
    "du",
    "des",
    "et",
    "ou",
    "el",
    "los",
    "las",
    "en",
    "por",
    "para",
    "con",
    "and",
    "or",
  ]);

  const negativeWordSet = new Set(
    ctx.negatives.map((n) => n.raw.replace(/^-|^NOT\s+/i, "").replace(/["“”「」]/g, "").toLowerCase()),
  );

  // Exclude jurisdiction tokens from residual query noise so search doesn't require "中国大陆" inside statutory prose!
  const jurisdictionRawSet = new Set(
    ctx.jurCuRanges.map((r) => ctx.raw.slice(r.start, r.end).toLowerCase()),
  );

  const latinWords: string[] = [];
  for (const m of ctx.cleanedQuery.matchAll(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu)) {
    const tok = m[0];
    if (isCjkChar(tok[0] ?? "")) continue;
    const lower = tok.toLowerCase();
    if (lower.length < 2) continue;
    if (latinStopwords.has(lower)) continue;
    if (negativeWordSet.has(lower)) continue;
    if (jurisdictionRawSet.has(lower)) continue;
    latinWords.push(tok);
  }

  const filteredCjk = cjkSegments.filter(
    (s) => !jurisdictionRawSet.has(s.toLowerCase()) && !negativeWordSet.has(s.toLowerCase()),
  );

  const residualTerms = [...new Set([...filteredCjk, ...latinWords])];

  // --- Build 5-Tier Progressive Relaxation Query Plan (L0..L4) ---
  const relaxationPlan = buildRelaxationPlan({
    citations: ctx.citations,
    titleKeys,
    statutoryAnchors,
    phrases: ctx.phrases,
    negatives: ctx.negatives,
    polarityTerms: ctx.polarityTerms,
    cjkTerms: filteredCjk,
    latinTerms: latinWords,
    decomposedCompounds: ctx.decomposedCompounds,
    concepts,
  });

  // Add domain-sensible missing facts when tenancy / employment / privacy cues appear without Tier-2 packs
  if (concepts.some((c) => c.id.includes("rent") || c.id.includes("lessor") || c.id.includes("lease"))) {
    for (const mf of [
      "written_lease_and_fixed_term_duration",
      "rent_adjustment_or_escalation_clause",
      "tenant_consent_status",
    ]) {
      if (!missingFacts.includes(mf)) missingFacts.push(mf);
    }
  }

  return {
    raw: ctx.raw,
    cleaned_query: ctx.cleanedQuery,
    locale: ctx.locale,
    workspace_scope: ctx.workspaceScope,
    jurisdictions: ctx.frameJurisdictions,
    as_of: ctx.asOf,
    event_dates: ctx.eventDates,
    instrument_year_labels: ctx.instrumentYearLabels,
    citations: ctx.citations,
    parsed_citations: ctx.parsedCitations,
    phrases: ctx.phrases,
    negatives: ctx.negatives,
    boolean_operators: ctx.booleanOperators,
    polarity_terms: ctx.polarityTerms,
    residual_terms: residualTerms,
    decomposed_compounds: ctx.decomposedCompounds,
    concepts,
    issue_ids: issueIds,
    title_keys: titleKeys,
    statutory_anchors: statutoryAnchors,
    missing_facts: [...new Set(missingFacts)],
    slots,
    unresolved_scope: [...new Set(unresolvedScope)],
    scope_conflict: ctx.scopeConflicts,
    relaxation_plan: relaxationPlan,
    filters: ctx.filters,
  };
}

function buildRelaxationPlan(params: {
  citations: Span[];
  titleKeys: string[];
  statutoryAnchors: string[];
  phrases: Span[];
  negatives: Span[];
  polarityTerms: Span[];
  cjkTerms: string[];
  latinTerms: string[];
  decomposedCompounds: Array<{ original: string; parts: string[] }>;
  concepts: FramedConcept[];
}): RelaxationQueryStep[] {
  const requiredPhrases = params.phrases.map((p) => p.raw);
  const negatives = params.negatives.map((n) => n.raw);
  const polarity = [...new Set(params.polarityTerms.map((p) => p.raw))];

  const compoundParts = params.decomposedCompounds.flatMap((c) => c.parts);
  const conceptCjk: string[] = [];
  const conceptLatin: string[] = [];
  for (const c of params.concepts) {
    for (const alt of c.alternatives) {
      if ([...alt].some(isCjkChar)) {
        conceptCjk.push(alt);
      } else {
        conceptLatin.push(alt);
      }
    }
  }

  // L0: Exact citation / native ID / statutory anchors
  const l0Clauses = [
    ...new Set([
      ...params.citations.map((c) => c.raw),
      ...params.statutoryAnchors,
    ]),
  ];

  // L1: Strict high-precision AND (phrases + all segmented core terms + polarity)
  const l1AllTerms = [...new Set([...requiredPhrases, ...params.cjkTerms, ...params.latinTerms])];
  const l1Clauses = l1AllTerms.length > 0 ? [l1AllTerms.join(" AND ")] : [];

  // L2: Soft quorum (IDF-ready core terms + German compound splits + polarity, >= 60% quorum)
  const l2Cjk = [...new Set([...params.cjkTerms, ...polarity.filter((p) => [...p].some(isCjkChar))])];
  const l2Latin = [
    ...new Set([
      ...params.latinTerms,
      ...compoundParts,
      ...polarity.filter((p) => ![...p].some(isCjkChar)),
    ]),
  ];
  const l2Clauses = [...new Set([...l2Cjk, ...l2Latin])];

  // L3: Concept-cluster RRF (OR within each concept group, AND across compatible groups)
  const l3GroupClauses: string[] = [];
  for (const c of params.concepts) {
    const group = [...new Set([c.span.raw, ...c.alternatives])];
    if (group.length > 1) {
      l3GroupClauses.push(`(${group.join(" OR ")})`);
    } else if (group.length === 1) {
      l3GroupClauses.push(group[0]!);
    }
  }
  const l3Combined =
    l3GroupClauses.length >= 2
      ? [l3GroupClauses.slice(0, 3).join(" AND "), ...l3GroupClauses]
      : l3GroupClauses.length === 1
        ? l3GroupClauses
        : l2Clauses;

  // L4: Broad fallback (all statutory synonyms + instrument titles + compound roots)
  const l4Cjk = [...new Set([...conceptCjk, ...params.cjkTerms, ...params.titleKeys.filter((t) => [...t].some(isCjkChar))])];
  const l4Latin = [
    ...new Set([
      ...conceptLatin,
      ...params.latinTerms,
      ...compoundParts,
      ...params.titleKeys.filter((t) => ![...t].some(isCjkChar)),
    ]),
  ];
  const l4Clauses = [...new Set([...l4Cjk, ...l4Latin])];

  return [
    {
      tier: "L0_exact_citation",
      query_clauses: l0Clauses,
      cjk_terms: l0Clauses.filter((c) => [...c].some(isCjkChar)),
      latin_terms: l0Clauses.filter((c) => ![...c].some(isCjkChar)),
      required_phrases: requiredPhrases,
      negatives,
      polarity_terms: polarity,
      description: "Exact citation, native publisher ID, and statutory anchor resolution.",
    },
    {
      tier: "L1_strict_and",
      query_clauses: l1Clauses,
      cjk_terms: params.cjkTerms,
      latin_terms: params.latinTerms,
      required_phrases: requiredPhrases,
      negatives,
      polarity_terms: polarity,
      description: "Strict high-precision AND over protected phrases, segmented core terms, and polarity terms.",
    },
    {
      tier: "L2_soft_quorum",
      query_clauses: l2Clauses,
      cjk_terms: l2Cjk,
      latin_terms: l2Latin,
      required_phrases: requiredPhrases,
      negatives,
      polarity_terms: polarity,
      min_quorum_ratio: 0.6,
      description: "Soft-AND quorum (>=60% core term coverage) with German compound splits and preserved legal polarity.",
    },
    {
      tier: "L3_concept_cluster_rrf",
      query_clauses: l3Combined,
      cjk_terms: [...new Set([...conceptCjk, ...params.cjkTerms])],
      latin_terms: [...new Set([...conceptLatin, ...params.latinTerms, ...compoundParts])],
      required_phrases: requiredPhrases,
      negatives,
      polarity_terms: polarity,
      description: "Composable atomic + ConceptPack statutory synonym clusters fused via RRF.",
    },
    {
      tier: "L4_broad_fallback",
      query_clauses: l4Clauses,
      cjk_terms: l4Cjk,
      latin_terms: l4Latin,
      required_phrases: requiredPhrases,
      negatives,
      polarity_terms: polarity,
      description: "High-recall broad statutory fallback across instrument titles, synonym roots, and compound parts.",
    },
  ];
}
