import {
  type AuthorityLevel,
  type LegalSearchHit,
  type LegalSearchInput,
  LegalSearchInputSchema,
  type LegalSearchOutput,
  LegalSearchOutputSchema,
  type ScholarshipAccessInfo,
  type SearchNormativeBundle,
  type WorkspaceScope,
} from "../contracts/index.js";
import type { LegalDatabase } from "./database.js";

export const NORMALIZATION_VERSION = "norm-v1";

const CJK_RUN_RE =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]+/g;

const CJK_OR_ALNUM_RE =
  /([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]+)|([\p{L}\p{N}]+)/gu;

const AUTHORITY_WEIGHT: Record<AuthorityLevel, number> = {
  constitutional: 1.35,
  primary_legislation: 1.25,
  international_treaty: 1.2,
  secondary_legislation: 1.1,
  judicial_binding_or_guiding: 1.05,
  international_adjudication: 1.05,
  judicial_persuasive: 0.95,
  administrative_guidance: 0.9,
  scholarly_secondary: 0.85,
  unknown: 0.8,
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CJK_SPLIT_PARTICLE_RE =
  /(?:请问|法律依据是什么|法律依据|有哪些规定|怎么办|能否|是否|可以吗|的|了|吗|呢|和|与|及|在|对|于|由|被|把|将|中|内|上|下|の|は|が|を|に|で|と|も|へ|から|まで|은|는|이|가|을|를|에서|의)/g;

const LATIN_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "when",
  "where",
  "which",
  "about",
  "under",
  "into",
  "does",
  "can",
  "how",
  "are",
  "was",
  "were",
  "der",
  "die",
  "das",
  "und",
  "für",
  "mit",
  "von",
  "bei",
  "aus",
  "ist",
  "ein",
  "eine",
  "des",
  "dem",
  "den",
  "les",
  "des",
  "une",
  "pour",
  "dans",
  "sur",
  "par",
  "est",
  "los",
  "las",
  "del",
  "por",
  "para",
  "con",
  "una",
  "que",
]);

export function normalizeLegalText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function containsCjk(text: string): boolean {
  CJK_RUN_RE.lastIndex = 0;
  return CJK_RUN_RE.test(text);
}

export function containsLatin(text: string): boolean {
  return /[A-Za-zÀ-ÖØ-öø-ÿ\u0100-\u024F]/.test(text);
}

/**
 * Overlapping-bigram tokenizer for CJK/Kana/Hangul runs + lowercased Latin/digit tokens.
 * - CJK run length 1 -> preserved as 1-char token
 * - CJK run length >= 2 -> overlapping 2-char bigrams ("民法典" -> "民法 法典")
 * - Latin/numeric runs -> lowercased word tokens
 */
export function tokenizeCjkBigrams(text: string): string {
  const normalized = normalizeLegalText(text);
  const tokens: string[] = [];
  CJK_OR_ALNUM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CJK_OR_ALNUM_RE.exec(normalized)) !== null) {
    const cjk = match[1];
    const alnum = match[2];
    if (cjk) {
      if (cjk.length === 1) {
        tokens.push(cjk);
      } else {
        for (let i = 0; i < cjk.length - 1; i++) {
          tokens.push(cjk.slice(i, i + 2));
        }
      }
    } else if (alnum) {
      tokens.push(alnum.toLowerCase());
    }
  }
  return tokens.join(" ");
}

type QueryToken =
  | { kind: "OP"; value: "AND" | "OR" | "NOT" }
  | { kind: "TERM"; value: string; negated: boolean; isPhrase: boolean };

function tokenizeUserQuery(rawQuery: string): QueryToken[] {
  const normalized = normalizeLegalText(rawQuery);
  const tokens: QueryToken[] = [];
  // Matches: -"phrase", "phrase", -word, word
  const re = /(-?)"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    if (m[2] !== undefined) {
      const negated = m[1] === "-";
      tokens.push({ kind: "TERM", value: m[2], negated, isPhrase: true });
    } else if (m[3] !== undefined) {
      const raw = m[3];
      if (raw === "AND" || raw === "OR" || raw === "NOT") {
        tokens.push({ kind: "OP", value: raw });
      } else if (raw.startsWith("-") && raw.length > 1) {
        tokens.push({
          kind: "TERM",
          value: raw.slice(1),
          negated: true,
          isPhrase: false,
        });
      } else {
        tokens.push({
          kind: "TERM",
          value: raw,
          negated: false,
          isPhrase: false,
        });
      }
    }
  }
  return tokens;
}

function escapeFtsQuote(s: string): string {
  return s.replace(/"/g, '""');
}

function compileAtomForCjk(value: string): string | null {
  const normalized = normalizeLegalText(value);
  const parts: string[] = [];
  CJK_OR_ALNUM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CJK_OR_ALNUM_RE.exec(normalized)) !== null) {
    const cjk = m[1];
    const alnum = m[2];
    if (cjk) {
      if (cjk.length === 1) {
        parts.push(`"${escapeFtsQuote(cjk)}"`);
      } else {
        const bigrams: string[] = [];
        for (let i = 0; i < cjk.length - 1; i++) {
          bigrams.push(cjk.slice(i, i + 2));
        }
        // Contiguous FTS5 phrase guarantees exact CJK substring ordering (zero cross-sentence false positives)
        parts.push(`"${escapeFtsQuote(bigrams.join(" "))}"`);
      }
    } else if (alnum) {
      parts.push(`"${escapeFtsQuote(alnum.toLowerCase())}"`);
    }
  }
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0] ?? null;
  return `(${parts.join(" AND ")})`;
}

function compileAtomForLatin(
  value: string,
  isPhrase: boolean,
  preserveExactSequence: boolean = false,
): string | null {
  const normalized = normalizeLegalText(value);
  const words: string[] = [];
  const wordRe = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(normalized)) !== null) {
    if (!containsCjk(m[0])) {
      words.push(m[0].toLowerCase());
    }
  }
  if (words.length === 0) return null;
  if (words.length === 1) return `"${escapeFtsQuote(words[0]!)}"`;
  // Dotted decimals / section references like "164.520" or "Art.17" compile cleanly as contiguous phrases
  if (isPhrase || (preserveExactSequence && /\d[.\-/]\d/.test(normalized))) {
    return `"${escapeFtsQuote(words.join(" "))}"`;
  }
  return `(${words.map((w) => `"${escapeFtsQuote(w)}"`).join(" AND ")})`;
}

export interface CompiledDualFtsQuery {
  track: "cjk_bigram" | "latin_porter";
  matchExpression: string;
  exactLatinExpression?: string;
}

export function compileDualFtsQuery(rawQuery: string): CompiledDualFtsQuery {
  const tokens = tokenizeUserQuery(rawQuery);
  const useCjk = containsCjk(rawQuery);

  const out: string[] = [];
  const exactLatinOut: string[] = [];
  let pendingOp: "AND" | "OR" | "NOT" | null = null;
  let hasPositive = false;
  let hasExactLatinPositive = false;

  for (const tok of tokens) {
    if (tok.kind === "OP") {
      if (hasPositive) {
        pendingOp = tok.value;
      }
      continue;
    }

    const compiled = useCjk
      ? compileAtomForCjk(tok.value)
      : compileAtomForLatin(tok.value, tok.isPhrase, false);

    const exactCompiled = compileAtomForLatin(tok.value, tok.isPhrase, true);

    if (compiled) {
      if (tok.negated) {
        if (hasPositive) {
          out.push("NOT", compiled);
        }
      } else if (hasPositive) {
        out.push(pendingOp ?? "AND", compiled);
      } else {
        out.push(compiled);
        hasPositive = true;
      }
    }

    if (exactCompiled) {
      if (tok.negated) {
        if (hasExactLatinPositive) {
          exactLatinOut.push("NOT", exactCompiled);
        }
      } else if (hasExactLatinPositive) {
        exactLatinOut.push(pendingOp ?? "AND", exactCompiled);
      } else {
        exactLatinOut.push(exactCompiled);
        hasExactLatinPositive = true;
      }
    }

    pendingOp = null;
  }

  return {
    track: useCjk ? "cjk_bigram" : "latin_porter",
    matchExpression: out.join(" "),
    exactLatinExpression: exactLatinOut.join(" ") || undefined,
  };
}

export function compileExactLatinQuery(rawQuery: string): string {
  return compileDualFtsQuery(rawQuery).exactLatinExpression ?? "";
}

// ---------------------------------------------------------------------------
// Zero-Hardcoding 5-Tier Progressive Relaxation & Normative Stratification
// ---------------------------------------------------------------------------

export type RelaxationTier =
  | "L0_exact_alias"
  | "L1_strict_and"
  | "L2_quorum_soft_and"
  | "L3_expanded_or_mixed"
  | "L4_hierarchy_diversified";

export interface RelaxationQueryPlan {
  hasExplicitBooleanOrPhrase: boolean;
  l1Compiled: CompiledDualFtsQuery;
  quorumSegments: string[];
  l2Expressions: Array<{
    track: "cjk_bigram" | "latin_porter" | "latin_exact";
    expression: string;
  }>;
  l3Expressions: Array<{
    track: "cjk_bigram" | "latin_porter" | "latin_exact";
    expression: string;
  }>;
}

export interface SearchRelaxationHooks {
  /** Enable L2/L3 progressive relaxation when strict L1 yields 0 FTS candidates. Defaults to true. */
  enableRelaxation?: boolean;
  /** Optional concept/synonym expansion groups supplied by upper layers (e.g. query-frame.ts). */
  synonymGroups?: string[][];
  /** Optional alias-matched work_ids from L0 exact alias lookup to receive a deterministic rank boost. */
  boostWorkIds?: string[];
  /** Include normative hierarchy bundles[] on output. */
  includeBundles?: boolean;
}

function extractQuorumSegments(rawQuery: string): string[] {
  const normalized = normalizeLegalText(rawQuery);
  const segments: string[] = [];
  const seen = new Set<string>();

  const pushSeg = (s: string) => {
    const cleaned = s.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      segments.push(cleaned);
    }
  };

  if (containsCjk(normalized)) {
    const pieces = normalized
      .replace(/[，。！？、；：（）()《》<>「」『』【】[\]"'“”‘’]/g, " ")
      .replace(CJK_SPLIT_PARTICLE_RE, " ")
      .split(/\s+/)
      .filter(Boolean);
    for (const p of pieces) {
      if (containsCjk(p) && p.length >= 2) {
        pushSeg(p);
      } else if (!containsCjk(p) && p.length >= 2 && !LATIN_STOPWORDS.has(p.toLowerCase())) {
        pushSeg(p);
      }
    }
  } else {
    const words = normalized.match(/[\p{L}\p{N}]+(?:[.\-/][\p{L}\p{N}]+)*/gu) ?? [];
    for (const w of words) {
      if (w.length >= 2 && !LATIN_STOPWORDS.has(w.toLowerCase())) {
        pushSeg(w);
      }
    }
  }
  return segments;
}

export function buildProgressiveRelaxationPlan(
  rawQuery: string,
  hooks?: SearchRelaxationHooks,
): RelaxationQueryPlan {
  const tokens = tokenizeUserQuery(rawQuery);
  const hasExplicitBooleanOrPhrase = tokens.some(
    (t) => t.kind === "OP" || (t.kind === "TERM" && (t.negated || t.isPhrase)),
  );
  const l1Compiled = compileDualFtsQuery(rawQuery);
  const quorumSegments = extractQuorumSegments(rawQuery);

  const l2Expressions: RelaxationQueryPlan["l2Expressions"] = [];
  const l3Expressions: RelaxationQueryPlan["l3Expressions"] = [];

  if (!hasExplicitBooleanOrPhrase && quorumSegments.length >= 2) {
    // Weight longer legal/compound terms higher, keep top >=60% quorum segments
    const sorted = [...quorumSegments].sort((a, b) => b.length - a.length);
    const keepCount = Math.max(2, Math.ceil(sorted.length * 0.6));
    const quorum = sorted.slice(0, keepCount);

    if (containsCjk(rawQuery)) {
      const compiledQuorum = quorum
        .map((s) => compileAtomForCjk(s))
        .filter((x): x is string => Boolean(x));
      if (compiledQuorum.length >= 2) {
        l2Expressions.push({
          track: "cjk_bigram",
          expression: compiledQuorum.join(" AND "),
        });
      }
      const allOr = sorted
        .slice(0, 6)
        .map((s) => compileAtomForCjk(s))
        .filter((x): x is string => Boolean(x));
      if (allOr.length >= 2) {
        l2Expressions.push({
          track: "cjk_bigram",
          expression: allOr.join(" OR "),
        });
      }
    } else {
      const compiledExact = quorum
        .map((s) => compileAtomForLatin(s, false, true))
        .filter((x): x is string => Boolean(x));
      if (compiledExact.length >= 2) {
        l2Expressions.push({
          track: "latin_exact",
          expression: compiledExact.join(" AND "),
        });
      }
      const compiledPorter = quorum
        .map((s) => compileAtomForLatin(s, false, false))
        .filter((x): x is string => Boolean(x));
      if (compiledPorter.length >= 2) {
        l2Expressions.push({
          track: "latin_porter",
          expression: compiledPorter.join(" AND "),
        });
      }
      const allOr = sorted
        .slice(0, 6)
        .map((s) => compileAtomForLatin(s, false, false))
        .filter((x): x is string => Boolean(x));
      if (allOr.length >= 2) {
        l2Expressions.push({
          track: "latin_porter",
          expression: allOr.join(" OR "),
        });
      }
    }
  }

  // L3: Cross-script (mixed CJK + Latin) & optional concept synonym groups
  if (containsCjk(rawQuery) && containsLatin(rawQuery) && l1Compiled.exactLatinExpression) {
    l3Expressions.push({
      track: "latin_exact",
      expression: l1Compiled.exactLatinExpression,
    });
    l3Expressions.push({
      track: "latin_porter",
      expression: l1Compiled.exactLatinExpression,
    });
  }

  if (hooks?.synonymGroups && hooks.synonymGroups.length > 0) {
    for (const group of hooks.synonymGroups) {
      const cjkAtoms: string[] = [];
      const latinAtoms: string[] = [];
      for (const term of group) {
        if (containsCjk(term)) {
          const atom = compileAtomForCjk(term);
          if (atom) cjkAtoms.push(atom);
        } else {
          const atom = compileAtomForLatin(term, false, true);
          if (atom) latinAtoms.push(atom);
        }
      }
      if (cjkAtoms.length > 0) {
        l3Expressions.push({
          track: "cjk_bigram",
          expression: cjkAtoms.join(" OR "),
        });
      }
      if (latinAtoms.length > 0) {
        l3Expressions.push({
          track: "latin_exact",
          expression: latinAtoms.join(" OR "),
        });
        l3Expressions.push({
          track: "latin_porter",
          expression: latinAtoms.join(" OR "),
        });
      }
    }
  }

  return {
    hasExplicitBooleanOrPhrase,
    l1Compiled,
    quorumSegments,
    l2Expressions,
    l3Expressions,
  };
}

export function classifyNormativeStratum(authorityLevel: AuthorityLevel): {
  stratum: string;
  label: string;
  order: number;
} {
  switch (authorityLevel) {
    case "constitutional":
    case "primary_legislation":
      return {
        stratum: "constitutional_and_primary",
        label: "Constitutional & Primary Legislation",
        order: 1,
      };
    case "secondary_legislation":
      return {
        stratum: "secondary_regulations",
        label: "Administrative Regulations & Departmental Rules",
        order: 2,
      };
    case "judicial_binding_or_guiding":
    case "judicial_persuasive":
      return {
        stratum: "judicial_authority",
        label: "Judicial Interpretations & Case Law",
        order: 3,
      };
    case "international_treaty":
    case "international_adjudication":
      return {
        stratum: "international_law",
        label: "International Treaties & Adjudication",
        order: 4,
      };
    default:
      return {
        stratum: "guidance_and_secondary",
        label: "Administrative Guidance & Secondary Reference",
        order: 5,
      };
  }
}

export function buildNormativeBundles(
  hits: readonly LegalSearchHit[],
): SearchNormativeBundle[] {
  const grouped = new Map<
    string,
    {
      stratum: string;
      label: string;
      order: number;
      authorityLevels: Set<AuthorityLevel>;
      fragmentIds: string[];
      workIds: Set<string>;
    }
  >();

  for (const hit of hits) {
    const info = classifyNormativeStratum(hit.authority_level);
    let bucket = grouped.get(info.stratum);
    if (!bucket) {
      bucket = {
        stratum: info.stratum,
        label: info.label,
        order: info.order,
        authorityLevels: new Set<AuthorityLevel>(),
        fragmentIds: [],
        workIds: new Set<string>(),
      };
      grouped.set(info.stratum, bucket);
    }
    bucket.authorityLevels.add(hit.authority_level);
    bucket.fragmentIds.push(hit.fragment_id);
    bucket.workIds.add(hit.work_id);
  }

  return [...grouped.values()]
    .sort((a, b) => a.order - b.order)
    .map((b) => ({
      stratum: b.stratum,
      label: b.label,
      authority_levels: [...b.authorityLevels],
      fragment_ids: b.fragmentIds,
      work_ids: [...b.workIds],
    }));
}

// ---------------------------------------------------------------------------
// Match-Centered Snippet Builder (Works with Contentless FTS5 + Lightweight Mode)
// ---------------------------------------------------------------------------

function extractPositiveTermsForSnippet(rawQuery: string): string[] {
  const tokens = tokenizeUserQuery(rawQuery);
  const terms: string[] = [];
  let pendingNot = false;
  for (const tok of tokens) {
    if (tok.kind === "OP") {
      pendingNot = tok.value === "NOT";
      continue;
    }
    if (tok.negated || pendingNot) {
      pendingNot = false;
      continue;
    }
    const cleaned = normalizeLegalText(tok.value);
    if (cleaned.length > 0) {
      terms.push(cleaned);
    }
  }
  return terms;
}

/**
 * Generates a match-centered snippet (~220 chars) when original_text is stored locally,
 * or cleanly returns snippet_preview (<= 200 chars) when text_stored_locally = 0.
 */
export function buildMatchCenteredSnippet(
  originalText: string,
  snippetPreview: string | null,
  textStoredLocally: boolean,
  rawQuery: string,
  maxLength: number = 220,
): string {
  if (!textStoredLocally || originalText.length === 0) {
    return (snippetPreview ?? "").slice(0, Math.min(200, maxLength));
  }
  if (originalText.length <= maxLength) {
    return originalText;
  }

  const lowerOriginal = originalText.toLowerCase();
  const terms = extractPositiveTermsForSnippet(rawQuery);

  let bestIdx = -1;
  let bestLen = 0;

  for (const term of terms) {
    const idx = lowerOriginal.indexOf(term.toLowerCase());
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
      bestLen = term.length;
    }
  }

  // Fallback to individual words/sub-segments if full term didn't match literally (e.g. Porter stem or NFKC)
  if (bestIdx === -1) {
    for (const seg of extractQuorumSegments(rawQuery)) {
      const probe = seg.length > 4 && !containsCjk(seg) ? seg.slice(0, seg.length - 1) : seg;
      const idx = lowerOriginal.indexOf(probe.toLowerCase());
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestLen = probe.length;
      }
    }
  }

  // If no match found in body (e.g. matched title/anchor) or match already falls inside leading window
  if (bestIdx === -1 || bestIdx + bestLen <= maxLength) {
    return originalText.slice(0, maxLength);
  }

  // For CJK statutory provisions where the matched clause appears after the opening paragraph,
  // preserve the opening statutory clause alongside the match-centered window within ~220 chars.
  if (containsCjk(originalText)) {
    const headLen = Math.floor(maxLength * 0.5);
    const tailBudget = Math.max(40, maxLength - headLen - 5);
    const tailStart = Math.max(headLen, bestIdx - Math.floor(tailBudget / 3));
    const tailEnd = Math.min(originalText.length, tailStart + tailBudget);
    const head = originalText.slice(0, headLen).trimEnd();
    const tail = originalText.slice(tailStart, tailEnd).trim();
    const tailSuffix = tailEnd < originalText.length ? "..." : "";
    return `${head} ... ${tail}${tailSuffix}`;
  }

  const leadContext = Math.floor(maxLength / 3);
  const start = Math.max(0, bestIdx - leadContext);
  const end = Math.min(originalText.length, start + maxLength);
  const slice = originalText.slice(start, end).trim();
  const prefix = start > 0 ? "..." : "";
  const suffix = end < originalText.length ? "..." : "";
  return `${prefix}${slice}${suffix}`;
}

// ---------------------------------------------------------------------------
// SearchAdapter Contract & Contentless 3-Track FTS5 Implementation
// ---------------------------------------------------------------------------

export interface SearchAdapterHealth {
  engine: string;
  healthy: boolean;
  cjk_indexed_rows: number;
  latin_indexed_rows: number;
  latin_exact_indexed_rows?: number;
}

export interface SearchAdapter {
  indexFragment(fragmentId: string): void;
  indexFragmentWithText?(fragmentId: string, fullNormalizedText: string): void;
  removeFragment(fragmentId: string): void;
  reindexAll(): number;
  search(input: LegalSearchInput): LegalSearchOutput;
  healthCheck(): SearchAdapterHealth;
}

interface RawSearchRow {
  fragment_id: string;
  work_id: string;
  version_id: string;
  rendition_id: string;
  source_id: string;
  jurisdiction_id: string;
  document_kind: string;
  authority_level: AuthorityLevel;
  canonical_title: string;
  anchor: string;
  parent_headings_json: string;
  language: string;
  rendition_kind: string;
  text_authority: string;
  version_status: string;
  history_mode: string;
  enacted_date: string | null;
  published_date: string | null;
  effective_from: string | null;
  effective_to: string | null;
  decision_date: string | null;
  observed_at: string;
  supported_history_range_json: string;
  original_text: string;
  text_stored_locally: number;
  snippet_preview: string | null;
  official_url: string | null;
  snapshot_hash: string;
  retrieved_at: string | null;
  fixture_backed: number | null;
  bm25_score: number;
}

interface ScoredCandidateRow {
  row: RawSearchRow;
  combinedRelevance: number;
  matchedExactLatin: boolean;
}

export class SqliteDualFtsSearchAdapter implements SearchAdapter {
  private readonly database: LegalDatabase;

  constructor(database: LegalDatabase) {
    this.database = database;
  }

  public indexFragment(fragmentId: string): void {
    this.indexFragmentInternal(fragmentId, null);
  }

  /**
   * Populates all 3 contentless-delete FTS5 inverted indexes (`fts_cjk_bigram`,
   * `fts_latin_porter`, `fts_latin_exact`) with full normalized vocabulary while
   * allowing `fragments.original_text` and `fragments.normalized_text` to stay
   * empty (`text_stored_locally = 0`) in lightweight online mode.
   */
  public indexFragmentWithText(
    fragmentId: string,
    fullNormalizedText: string,
  ): void {
    this.indexFragmentInternal(fragmentId, fullNormalizedText);
  }

  private indexFragmentInternal(
    fragmentId: string,
    overrideNormalizedBody: string | null,
  ): void {
    const row = this.database.db
      .prepare(
        `SELECT
           f.fragment_id,
           f.work_id,
           f.version_id,
           w.workspace_scope,
           w.canonical_title,
           f.anchor,
           f.parent_headings_json,
           f.normalized_text,
           f.text_stored_locally,
           f.snippet_preview,
           f.contextual_prefix,
           f.concept_tags_json,
           w.publisher_identifiers_json
         FROM fragments f
         JOIN legal_works w ON w.work_id = f.work_id
         WHERE f.fragment_id = ?`,
      )
      .get(fragmentId) as
      | {
          fragment_id: string;
          work_id: string;
          version_id: string;
          workspace_scope: string;
          canonical_title: string;
          anchor: string;
          parent_headings_json: string;
          normalized_text: string;
          text_stored_locally: number;
          snippet_preview: string | null;
          contextual_prefix: string | null;
          concept_tags_json: string | null;
          publisher_identifiers_json: string;
        }
      | undefined;

    if (!row) {
      this.removeFragment(fragmentId);
      return;
    }

    let identifierText = "";
    try {
      const ids = JSON.parse(row.publisher_identifiers_json) as Record<
        string,
        string
      >;
      identifierText = Object.values(ids).join(" ");
    } catch {
      identifierText = "";
    }

    let parentHeadingsText = "";
    try {
      const headings = JSON.parse(row.parent_headings_json) as unknown;
      if (Array.isArray(headings)) {
        parentHeadingsText = headings
          .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
          .join(" ");
      }
    } catch {
      parentHeadingsText = "";
    }

    let conceptTagsText = "";
    try {
      const tags = JSON.parse(row.concept_tags_json ?? "[]") as unknown;
      if (Array.isArray(tags)) {
        conceptTagsText = tags
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .join(" ");
      }
    } catch {
      conceptTagsText = "";
    }

    const contextualPrefix = (row.contextual_prefix ?? "").trim();
    const bodySource =
      overrideNormalizedBody !== null
        ? normalizeLegalText(overrideNormalizedBody)
        : row.normalized_text.length > 0
          ? row.normalized_text
          : normalizeLegalText(row.snippet_preview ?? "");

    const titleField = normalizeLegalText(
      [row.canonical_title, identifierText, contextualPrefix].filter(Boolean).join(" "),
    );
    const anchorField = normalizeLegalText(
      [row.anchor, parentHeadingsText, conceptTagsText].filter(Boolean).join(" "),
    );

    const cjkTitle = tokenizeCjkBigrams(titleField);
    const cjkAnchor = tokenizeCjkBigrams(anchorField);
    const cjkBody = tokenizeCjkBigrams(bodySource);

    // Stable explicit INTEGER PRIMARY KEY mapping (immune to SQLite VACUUM implicit-rowid drift)
    const existingDoc = this.database.db
      .prepare("SELECT docid FROM fts_docmap WHERE fragment_id = ?")
      .get(fragmentId) as { docid: number } | undefined;

    let docid: number;
    if (existingDoc) {
      docid = Number(existingDoc.docid);
      this.database.db
        .prepare("DELETE FROM fts_cjk_bigram WHERE rowid = ?")
        .run(docid);
      this.database.db
        .prepare("DELETE FROM fts_latin_porter WHERE rowid = ?")
        .run(docid);
      this.database.db
        .prepare("DELETE FROM fts_latin_exact WHERE rowid = ?")
        .run(docid);
    } else {
      const info = this.database.db
        .prepare("INSERT INTO fts_docmap (fragment_id) VALUES (?)")
        .run(fragmentId);
      docid = Number(info.lastInsertRowid);
    }

    this.database.db
      .prepare(
        `INSERT INTO fts_cjk_bigram (rowid, title_bigrams, anchor_bigrams, body_bigrams)
         VALUES (?, ?, ?, ?)`,
      )
      .run(docid, cjkTitle, cjkAnchor, cjkBody);

    this.database.db
      .prepare(
        `INSERT INTO fts_latin_porter (rowid, title_text, anchor_text, body_text)
         VALUES (?, ?, ?, ?)`,
      )
      .run(docid, titleField, anchorField, bodySource);

    this.database.db
      .prepare(
        `INSERT INTO fts_latin_exact (rowid, title_exact, anchor_exact, body_exact)
         VALUES (?, ?, ?, ?)`,
      )
      .run(docid, titleField, anchorField, bodySource);
  }

  public removeFragment(fragmentId: string): void {
    // Deleting from fts_docmap fires trg_fts_docmap_after_delete which removes
    // the matching rowid from fts_cjk_bigram, fts_latin_porter, and fts_latin_exact.
    this.database.db
      .prepare("DELETE FROM fts_docmap WHERE fragment_id = ?")
      .run(fragmentId);
  }

  public reindexAll(): number {
    return this.database.transaction(() => {
      this.database.db.exec("DELETE FROM fts_docmap;");
      this.database.db.exec("DELETE FROM fts_cjk_bigram;");
      this.database.db.exec("DELETE FROM fts_latin_porter;");
      this.database.db.exec("DELETE FROM fts_latin_exact;");

      const rows = this.database.db
        .prepare("SELECT fragment_id FROM fragments ORDER BY fragment_id ASC")
        .all() as Array<{ fragment_id: string }>;

      for (const r of rows) {
        this.indexFragment(r.fragment_id);
      }
      return rows.length;
    });
  }

  public healthCheck(): SearchAdapterHealth {
    const cjk = this.database.db
      .prepare("SELECT COUNT(*) AS c FROM fts_cjk_bigram")
      .get() as { c: number };
    const latin = this.database.db
      .prepare("SELECT COUNT(*) AS c FROM fts_latin_porter")
      .get() as { c: number };
    const latinExact = this.database.db
      .prepare("SELECT COUNT(*) AS c FROM fts_latin_exact")
      .get() as { c: number };
    return {
      engine: "node:sqlite-contentless-fts5",
      healthy: true,
      cjk_indexed_rows: Number(cjk.c),
      latin_indexed_rows: Number(latin.c),
      latin_exact_indexed_rows: Number(latinExact.c),
    };
  }

  private queryFtsTrack(
    ftsTable: "fts_cjk_bigram" | "fts_latin_porter" | "fts_latin_exact",
    matchExpression: string,
    whereClauses: readonly string[],
    params: ReadonlyArray<string | number>,
  ): RawSearchRow[] {
    if (!matchExpression.trim()) return [];
    const sql = `
      SELECT
        f.fragment_id,
        f.work_id,
        f.version_id,
        f.rendition_id,
        w.source_id,
        w.jurisdiction_id,
        w.document_kind,
        w.authority_level,
        w.canonical_title,
        f.anchor,
        f.parent_headings_json,
        r.language,
        r.rendition_kind,
        f.text_authority,
        v.status AS version_status,
        v.history_mode,
        v.enacted_date,
        v.published_date,
        v.effective_from,
        v.effective_to,
        v.decision_date,
        v.observed_at,
        v.supported_history_range_json,
        f.original_text,
        f.text_stored_locally,
        f.snippet_preview,
        COALESCE(f.official_url, r.official_url, w.official_url) AS official_url,
        f.snapshot_hash,
        (
          SELECT s.retrieved_at
          FROM acquisition_snapshots s
          WHERE s.sha256 = f.snapshot_hash
          ORDER BY s.retrieved_at DESC
          LIMIT 1
        ) AS retrieved_at,
        (
          SELECT s.fixture_backed
          FROM acquisition_snapshots s
          WHERE s.sha256 = f.snapshot_hash
          ORDER BY s.retrieved_at DESC
          LIMIT 1
        ) AS fixture_backed,
        bm25(${ftsTable}, 2.0, 1.5, 1.0) AS bm25_score
      FROM ${ftsTable} fts
      JOIN fts_docmap dm ON dm.docid = fts.rowid
      JOIN fragments f ON f.fragment_id = dm.fragment_id
      JOIN legal_works w ON w.work_id = f.work_id
      JOIN legal_versions v ON v.version_id = f.version_id
      JOIN language_renditions r ON r.rendition_id = f.rendition_id
      WHERE ${ftsTable} MATCH ?
        AND ${whereClauses.join(" AND ")}
    `;
    try {
      return this.database.db
        .prepare(sql)
        .all(matchExpression, ...params) as unknown as RawSearchRow[];
    } catch {
      return [];
    }
  }

  public search(rawInput: LegalSearchInput): LegalSearchOutput {
    return this.searchWithHooks(rawInput);
  }

  public searchWithHooks(
    rawInput: LegalSearchInput,
    hooks?: SearchRelaxationHooks,
  ): LegalSearchOutput {
    const input = LegalSearchInputSchema.parse(rawInput);
    const evaluatedAt = new Date().toISOString();
    const workspaceScope: WorkspaceScope = input.workspace_scope;

    const filtersApplied: string[] = ["workspace_scope"];
    const filtersUnsupported: Array<{
      filter: string;
      value: unknown;
      reason: string;
    }> = [];
    const warnings: string[] = [];
    const partialReasons: string[] = [];
    let isPartial = false;

    // Surface any unrecognized extra_filters transparently — never drop silently
    if (input.extra_filters) {
      for (const [key, value] of Object.entries(input.extra_filters)) {
        isPartial = true;
        const reason = `Filter "${key}" is not supported by SqliteDualFtsSearchAdapter; results were NOT filtered by "${key}".`;
        filtersUnsupported.push({ filter: key, value, reason });
        partialReasons.push(reason);
        warnings.push(reason);
      }
    }

    // Validate as_of date if supplied
    let validAsOf: string | null = null;
    if (input.as_of !== undefined) {
      if (ISO_DATE_RE.test(input.as_of)) {
        validAsOf = input.as_of;
        filtersApplied.push("as_of");
      } else {
        isPartial = true;
        const reason = `as_of value "${input.as_of}" is not a valid YYYY-MM-DD date; temporal filtering was not applied.`;
        filtersUnsupported.push({
          filter: "as_of",
          value: input.as_of,
          reason,
        });
        partialReasons.push(reason);
        warnings.push(reason);
      }
    }

    // Build SQL WHERE clauses
    const whereClauses: string[] = ["w.workspace_scope = ?"];
    const params: Array<string | number> = [workspaceScope];

    if (input.jurisdictions && input.jurisdictions.length > 0) {
      filtersApplied.push("jurisdictions");
      whereClauses.push(
        `w.jurisdiction_id IN (${input.jurisdictions.map(() => "?").join(", ")})`,
      );
      params.push(...input.jurisdictions);
    }
    if (input.document_kinds && input.document_kinds.length > 0) {
      filtersApplied.push("document_kinds");
      whereClauses.push(
        `w.document_kind IN (${input.document_kinds.map(() => "?").join(", ")})`,
      );
      params.push(...input.document_kinds);
    }
    if (input.languages && input.languages.length > 0) {
      filtersApplied.push("languages");
      whereClauses.push(
        `r.language IN (${input.languages.map(() => "?").join(", ")})`,
      );
      params.push(...input.languages);
    }
    if (input.sources && input.sources.length > 0) {
      filtersApplied.push("sources");
      whereClauses.push(
        `w.source_id IN (${input.sources.map(() => "?").join(", ")})`,
      );
      params.push(...input.sources);
    }
    if (input.authority_types && input.authority_types.length > 0) {
      filtersApplied.push("authority_types");
      whereClauses.push(
        `w.authority_level IN (${input.authority_types.map(() => "?").join(", ")})`,
      );
      params.push(...input.authority_types);
    }

    // Determine source coverage honesty
    const allSources = this.database.getSources();
    const candidateSources =
      input.sources && input.sources.length > 0
        ? allSources.filter((s) => input.sources!.includes(s.source_id))
        : allSources;

    const indexedSourceRows = this.database.db
      .prepare(
        "SELECT DISTINCT source_id FROM legal_works WHERE workspace_scope = ?",
      )
      .all(workspaceScope) as Array<{ source_id: string }>;
    const indexedSourceIds = new Set(indexedSourceRows.map((r) => r.source_id));

    const sourcesSearched: string[] = [];
    const sourcesNotSearched: Array<{ source_id: string; reason: string }> = [];

    for (const s of candidateSources) {
      if (indexedSourceIds.has(s.source_id)) {
        sourcesSearched.push(s.source_id);
      } else {
        let reason = `Lifecycle status "${s.lifecycle_status}" (${s.operational_ingestion_gate}); no local fragments indexed in workspace "${workspaceScope}".`;
        if (s.lifecycle_status === "access_blocked") {
          reason = `Access blocked (${s.operational_ingestion_gate}); live search unavailable without authorization.`;
        } else if (s.lifecycle_status === "discovered") {
          reason = `Discovered only (unprobed regional source); no adapter or fixtures indexed.`;
        }
        sourcesNotSearched.push({ source_id: s.source_id, reason });
      }
    }

    if (sourcesNotSearched.length > 0) {
      isPartial = true;
      partialReasons.push(
        `${sourcesNotSearched.length} registered source(s) have no indexed fragments in workspace "${workspaceScope}".`,
      );
    }

    // Compile query plan (L0..L4)
    const plan = buildProgressiveRelaxationPlan(input.query, hooks);
    const compiled = plan.l1Compiled;

    if (!compiled.matchExpression && (!hooks?.synonymGroups || hooks.synonymGroups.length === 0)) {
      warnings.push(
        `Query "${input.query}" produced no indexable tokens after normalization.`,
      );
      return LegalSearchOutputSchema.parse({
        request_scope: {
          query: input.query,
          jurisdictions: input.jurisdictions ?? [],
          document_kinds: input.document_kinds ?? [],
          as_of: validAsOf,
          languages: input.languages ?? [],
          sources: input.sources ?? [],
          authority_types: input.authority_types ?? [],
          workspace_scope: workspaceScope,
        },
        items: [],
        coverage: {
          sources_searched: sourcesSearched,
          sources_not_searched: sourcesNotSearched,
          partial: isPartial,
          reasons: partialReasons,
          filters_applied: filtersApplied,
          filters_unsupported: filtersUnsupported,
        },
        freshness: {
          evaluated_at: evaluatedAt,
          oldest_snapshot_at: null,
          newest_snapshot_at: null,
          contains_fixture_backed_data: false,
        },
        next_cursor: null,
        warnings,
      });
    }

    const candidates = new Map<string, ScoredCandidateRow>();

    const mergeTrackRows = (
      rows: RawSearchRow[],
      weight: number,
      isExactLatin: boolean,
    ) => {
      for (const row of rows) {
        const bm25Magnitude = Math.max(0.0001, -row.bm25_score);
        const rawRelevance = 1 / (1 + Math.abs(row.bm25_score));
        const contrib = (bm25Magnitude + rawRelevance) * weight;
        const existing = candidates.get(row.fragment_id);
        if (!existing) {
          candidates.set(row.fragment_id, {
            row,
            combinedRelevance: contrib,
            matchedExactLatin: isExactLatin,
          });
        } else {
          existing.combinedRelevance = Math.max(
            existing.combinedRelevance,
            contrib,
          ) + Math.min(existing.combinedRelevance, contrib) * 0.25;
          if (isExactLatin) existing.matchedExactLatin = true;
        }
      }
    };

    // L1: Strict query across primary track + exact Latin track
    if (compiled.track === "cjk_bigram") {
      const cjkRows = this.queryFtsTrack(
        "fts_cjk_bigram",
        compiled.matchExpression,
        whereClauses,
        params,
      );
      mergeTrackRows(cjkRows, 1.0, false);
    } else {
      const porterRows = this.queryFtsTrack(
        "fts_latin_porter",
        compiled.matchExpression,
        whereClauses,
        params,
      );
      mergeTrackRows(porterRows, 1.0, false);

      if (compiled.exactLatinExpression) {
        const exactRows = this.queryFtsTrack(
          "fts_latin_exact",
          compiled.exactLatinExpression,
          whereClauses,
          params,
        );
        // Exact unicode61 match (German/French/Spanish/decimals) receives a deterministic precision boost
        mergeTrackRows(exactRows, 1.15, true);
      }
    }

    // L2: Progressive quorum relaxation — ONLY if L1 matched 0 pre-temporal rows
    // (preserving strict CJK contiguous phrase precision AND historical as_of exclusion)
    const allowRelaxation = hooks?.enableRelaxation !== false;
    if (allowRelaxation && candidates.size === 0 && plan.l2Expressions.length > 0) {
      for (const expr of plan.l2Expressions) {
        const ftsTable =
          expr.track === "cjk_bigram"
            ? "fts_cjk_bigram"
            : expr.track === "latin_exact"
              ? "fts_latin_exact"
              : "fts_latin_porter";
        const rows = this.queryFtsTrack(ftsTable, expr.expression, whereClauses, params);
        mergeTrackRows(rows, 0.75, expr.track === "latin_exact");
        if (candidates.size >= input.limit) break;
      }
    }

    // L3: Synonym / Cross-script expansion hooks (when L1+L2 empty or explicit synonymGroups supplied)
    if (
      plan.l3Expressions.length > 0 &&
      (candidates.size === 0 || (hooks?.synonymGroups && hooks.synonymGroups.length > 0))
    ) {
      for (const expr of plan.l3Expressions) {
        const ftsTable =
          expr.track === "cjk_bigram"
            ? "fts_cjk_bigram"
            : expr.track === "latin_exact"
              ? "fts_latin_exact"
              : "fts_latin_porter";
        const rows = this.queryFtsTrack(ftsTable, expr.expression, whereClauses, params);
        mergeTrackRows(rows, 0.65, expr.track === "latin_exact");
      }
    }

    // L0: Optional alias boost (from legal_aliases table or caller hook)
    const boostedWorkIds = new Set<string>(hooks?.boostWorkIds ?? []);
    const normalizedAliasProbe = normalizeLegalText(input.query).toLowerCase();
    if (normalizedAliasProbe.length >= 2) {
      const aliasMatches = this.database.lookupLegalAliases(
        normalizedAliasProbe,
        input.jurisdictions && input.jurisdictions.length === 1
          ? input.jurisdictions[0]
          : undefined,
        workspaceScope,
      );
      for (const a of aliasMatches) {
        boostedWorkIds.add(a.work_id);
      }
    }

    const offset = input.cursor
      ? Math.max(0, Number.parseInt(input.cursor, 10) || 0)
      : 0;

    // Apply temporal honesty filtering + hierarchy-weighted rank fusion (L4)
    const currentOnlyWarnedSources = new Set<string>();
    const scoredHits: LegalSearchHit[] = [];

    for (const candidate of candidates.values()) {
      const row = candidate.row;
      let temporalCaveat: string | null = null;

      if (validAsOf !== null) {
        if (row.history_mode === "current_only") {
          temporalCaveat = `Source ${row.source_id} provides current_only consolidated text (observed ${row.observed_at}); historical validity as of ${validAsOf} cannot be verified.`;
          if (!currentOnlyWarnedSources.has(row.source_id)) {
            currentOnlyWarnedSources.add(row.source_id);
            isPartial = true;
            const msg = `Source ${row.source_id} is current_only and cannot verify historical legal text as of ${validAsOf}.`;
            warnings.push(msg);
            partialReasons.push(msg);
            filtersUnsupported.push({
              filter: `as_of:${row.source_id}`,
              value: validAsOf,
              reason: msg,
            });
          }
        } else if (
          row.history_mode === "metadata_only" ||
          row.history_mode === "unknown"
        ) {
          const refDate =
            row.published_date ?? row.decision_date ?? row.enacted_date;
          if (refDate && validAsOf < refDate.slice(0, 10)) {
            continue;
          }
          temporalCaveat = `Source ${row.source_id} records ${row.history_mode} bibliographic/decision dates rather than an in-force statutory timeline.`;
        } else {
          // in_force_timeline | point_in_time_uri | partial_revisions | as_enacted
          const startDate =
            row.effective_from ??
            row.enacted_date ??
            row.published_date ??
            row.decision_date;
          if (startDate && validAsOf < startDate.slice(0, 10)) {
            continue;
          }
          if (row.effective_to && validAsOf > row.effective_to.slice(0, 10)) {
            continue;
          }
          if (!row.effective_from && startDate) {
            temporalCaveat = `Effective date not separately recorded; matched against enactment/publication date (${startDate}).`;
          }
        }
      }

      const authorityBoost = AUTHORITY_WEIGHT[row.authority_level] ?? 0.8;
      const aliasBoost = boostedWorkIds.has(row.work_id) ? 1.2 : 1.0;
      const score = Number(
        (candidate.combinedRelevance * authorityBoost * aliasBoost).toFixed(6),
      );

      let scholarshipAccess: ScholarshipAccessInfo | null = null;
      if (row.document_kind === "scholarship") {
        scholarshipAccess = this.database.getScholarshipAccessInfo(
          row.work_id,
          workspaceScope,
        );
      }

      const readableSnippet = buildMatchCenteredSnippet(
        row.original_text,
        row.snippet_preview,
        row.text_stored_locally === 1,
        input.query,
        220,
      );

      scoredHits.push({
        fragment_id: row.fragment_id,
        work_id: row.work_id,
        version_id: row.version_id,
        rendition_id: row.rendition_id,
        source_id: row.source_id,
        jurisdiction_id: row.jurisdiction_id,
        document_kind: row.document_kind as LegalSearchHit["document_kind"],
        authority_level: row.authority_level,
        canonical_title: row.canonical_title,
        anchor: row.anchor,
        parent_headings: JSON.parse(row.parent_headings_json) as string[],
        language: row.language,
        rendition_kind: row.rendition_kind as LegalSearchHit["rendition_kind"],
        text_authority: row.text_authority as LegalSearchHit["text_authority"],
        version_status: row.version_status as LegalSearchHit["version_status"],
        history_mode: row.history_mode as LegalSearchHit["history_mode"],
        effective_from: row.effective_from,
        effective_to: row.effective_to,
        snippet: readableSnippet,
        official_url: row.official_url,
        snapshot_hash: row.snapshot_hash,
        retrieved_at: row.retrieved_at ?? row.observed_at,
        fixture_backed: row.fixture_backed === 1,
        score,
        temporal_caveat: temporalCaveat,
        scholarship_access: scholarshipAccess,
      });
    }

    // Sort by descending score, then deterministic fragment_id tie-breaker
    scoredHits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.fragment_id.localeCompare(b.fragment_id);
    });

    const page = scoredHits.slice(offset, offset + input.limit);
    const nextCursor =
      offset + input.limit < scoredHits.length
        ? String(offset + input.limit)
        : null;

    // Freshness envelope across returned items
    const snapshotTimes = page.map((h) => h.retrieved_at).sort();
    const oldestSnapshot = snapshotTimes.length > 0 ? snapshotTimes[0]! : null;
    const newestSnapshot =
      snapshotTimes.length > 0 ? snapshotTimes[snapshotTimes.length - 1]! : null;
    const containsFixtureBacked = page.some((h) => h.fixture_backed);

    const includeBundles = hooks?.includeBundles || input.expand_context;

    return LegalSearchOutputSchema.parse({
      request_scope: {
        query: input.query,
        jurisdictions: input.jurisdictions ?? [],
        document_kinds: input.document_kinds ?? [],
        as_of: validAsOf,
        languages: input.languages ?? [],
        sources: input.sources ?? [],
        authority_types: input.authority_types ?? [],
        workspace_scope: workspaceScope,
      },
      items: page,
      coverage: {
        sources_searched: sourcesSearched,
        sources_not_searched: sourcesNotSearched,
        partial: isPartial,
        reasons: partialReasons,
        filters_applied: filtersApplied,
        filters_unsupported: filtersUnsupported,
      },
      freshness: {
        evaluated_at: evaluatedAt,
        oldest_snapshot_at: oldestSnapshot,
        newest_snapshot_at: newestSnapshot,
        contains_fixture_backed_data: containsFixtureBacked,
      },
      next_cursor: nextCursor,
      warnings,
      ...(includeBundles ? { bundles: buildNormativeBundles(page) } : {}),
    });
  }
}
