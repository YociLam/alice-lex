import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SkillFrontmatterSchema,
  type SkillFrontmatter,
} from "../schemas/index.js";

// ---------------------------------------------------------------------------
// Zero-Dependency YAML Subset Frontmatter Parser for SKILL.md
// ---------------------------------------------------------------------------

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(raw: string): unknown[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (inner.length === 0) return [];
  return inner.split(",").map((item) => parseScalar(item));
}

export function parseSkillFrontmatter(markdown: string): {
  frontmatter: Record<string, unknown> | null;
  body: string;
  error?: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      frontmatter: null,
      body: normalized,
      error: "SKILL.md must begin with a YAML frontmatter block delimited by ---",
    };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return {
      frontmatter: null,
      body: normalized,
      error: "SKILL.md YAML frontmatter is missing its closing --- delimiter",
    };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "");
  const data: Record<string, unknown> = {};
  const lines = yamlBlock.split("\n");

  let activeArrayKey: string | null = null;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("- ")) {
      if (!activeArrayKey) {
        return {
          frontmatter: null,
          body,
          error: `Unexpected YAML list item "${trimmed}" without parent key`,
        };
      }
      const list = data[activeArrayKey];
      if (!Array.isArray(list)) {
        return {
          frontmatter: null,
          body,
          error: `Frontmatter key "${activeArrayKey}" is not an array`,
        };
      }
      list.push(parseScalar(trimmed.slice(2)));
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      return {
        frontmatter: null,
        body,
        error: `Malformed YAML frontmatter line: "${trimmed}"`,
      };
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();

    if (rest.length === 0) {
      data[key] = [];
      activeArrayKey = key;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      data[key] = parseInlineArray(rest);
      activeArrayKey = null;
    } else {
      data[key] = parseScalar(rest);
      activeArrayKey = null;
    }
  }

  return { frontmatter: data, body };
}

// ---------------------------------------------------------------------------
// Compliance & Copyright Scanners (Zero AGPL-3.0, Zero Verbatim Textbook Copy)
// ---------------------------------------------------------------------------

interface ComplianceRule {
  code: string;
  pattern: RegExp;
  message: string;
}

const COMPLIANCE_RULES: readonly ComplianceRule[] = [
  {
    code: "ERR_AGPL_LICENSE_CONTAMINATION",
    pattern:
      /SPDX-License-Identifier:\s*AGPL|GNU\s+AFFERO\s+GENERAL\s+PUBLIC\s+LICENSE|Copyright\s*(?:\(c\)|©)?[^\n]{0,80}Prism[\s-]+Legal[\s-]+OS|FuturixAI-and-Quantum-Works\/Prism-Legal-OS/i,
    message:
      "AGPL-3.0 / Prism Legal OS code or license contamination detected (strict clean-room isolation violated).",
  },
  {
    code: "ERR_COPYRIGHT_TEXTBOOK_EXCERPT",
    pattern:
      /Copyright\s*(?:\(c\)|©)\s*\d{4}[^\n]{0,80}(?:Wolters\s+Kluwer|Aspen\s+Publishing|Cambridge\s+University\s+Press)|Reproduced\s+verbatim\s+from\s+(?:Krieger|Neumann|Eisenberg)/i,
    message:
      "Copyrighted textbook verbatim reproduction header detected (only original structured methodologies and bibliographic citations permitted).",
  },
];

// ---------------------------------------------------------------------------
// Skill Directory Validator
// ---------------------------------------------------------------------------

export interface SkillValidationIssue {
  skill_path: string;
  code: string;
  message: string;
}

export interface ValidatedSkillSummary {
  tier: string;
  slug: string;
  skill_path: string;
  frontmatter: SkillFrontmatter;
}

export interface ValidateSkillsResult {
  passed: boolean;
  skills_checked: number;
  skills: ValidatedSkillSummary[];
  issues: SkillValidationIssue[];
}

const REQUIRED_SUBDIRS = [
  "references",
  "templates",
  "checklists",
  "evals",
] as const;

const TIER_DIR_REGEX = /^L[1-5]$/;

function walkTextFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTextFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

export function validateSingleSkillDir(
  skillDir: string,
  expectedTier?: string,
): { summary?: ValidatedSkillSummary; issues: SkillValidationIssue[] } {
  const issues: SkillValidationIssue[] = [];
  const slug = path.basename(skillDir);
  const relLabel = expectedTier ? `${expectedTier}/${slug}` : slug;

  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    issues.push({
      skill_path: relLabel,
      code: "ERR_MISSING_SKILL_MD",
      message: "Missing required SKILL.md file.",
    });
    return { issues };
  }

  const skillMdContent = fs.readFileSync(skillMdPath, "utf8");
  const { frontmatter, body, error } = parseSkillFrontmatter(skillMdContent);
  if (error || !frontmatter) {
    issues.push({
      skill_path: relLabel,
      code: "ERR_INVALID_FRONTMATTER",
      message: error ?? "Failed to parse SKILL.md frontmatter.",
    });
    return { issues };
  }

  const parsed = SkillFrontmatterSchema.safeParse(frontmatter);
  if (!parsed.success) {
    issues.push({
      skill_path: relLabel,
      code: "ERR_FRONTMATTER_SCHEMA",
      message: `SKILL.md frontmatter schema violation: ${parsed.error.message}`,
    });
  } else {
    if (parsed.data.name !== slug) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_SKILL_NAME_MISMATCH",
        message: `Frontmatter name "${parsed.data.name}" must match directory slug "${slug}".`,
      });
    }
    if (expectedTier && parsed.data.tier !== expectedTier) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_SKILL_TIER_MISMATCH",
        message: `Frontmatter tier "${parsed.data.tier}" must match parent tier directory "${expectedTier}".`,
      });
    }
  }

  if (body.trim().length < 40) {
    issues.push({
      skill_path: relLabel,
      code: "ERR_EMPTY_SKILL_BODY",
      message: "SKILL.md operational SOP body is too short or empty.",
    });
  }

  // Required subdirectories (references, templates, checklists, evals)
  for (const subdir of REQUIRED_SUBDIRS) {
    const subPath = path.join(skillDir, subdir);
    if (!fs.existsSync(subPath) || !fs.statSync(subPath).isDirectory()) {
      issues.push({
        skill_path: relLabel,
        code: `ERR_MISSING_${subdir.toUpperCase()}`,
        message: `Missing required skill subdirectory "${subdir}/".`,
      });
      continue;
    }
    const entries = fs
      .readdirSync(subPath)
      .filter((n) => !n.startsWith("."));
    if (entries.length === 0) {
      issues.push({
        skill_path: relLabel,
        code: `ERR_EMPTY_${subdir.toUpperCase()}`,
        message: `Required skill subdirectory "${subdir}/" must contain at least one artifact.`,
      });
    }
  }

  // Eval artifacts check (evals.yaml or evals.json + gold-rubric.md)
  const evalsDir = path.join(skillDir, "evals");
  if (fs.existsSync(evalsDir) && fs.statSync(evalsDir).isDirectory()) {
    const hasEvalsSpec =
      fs.existsSync(path.join(evalsDir, "evals.yaml")) ||
      fs.existsSync(path.join(evalsDir, "evals.yml")) ||
      fs.existsSync(path.join(evalsDir, "evals.json"));
    if (!hasEvalsSpec) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_MISSING_EVALS_SPEC",
        message: 'evals/ must contain "evals.yaml" or "evals.json".',
      });
    }
    if (!fs.existsSync(path.join(evalsDir, "gold-rubric.md"))) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_MISSING_GOLD_RUBRIC",
        message: 'evals/ must contain "gold-rubric.md".',
      });
    }
  }

  // Compliance & copyright scan across all files in the skill directory
  for (const filePath of walkTextFiles(skillDir)) {
    const text = fs.readFileSync(filePath, "utf8");
    const relFile = path.relative(skillDir, filePath);
    for (const rule of COMPLIANCE_RULES) {
      if (rule.pattern.test(text)) {
        issues.push({
          skill_path: `${relLabel}/${relFile}`,
          code: rule.code,
          message: rule.message,
        });
      }
    }
    // Check for large verbatim blockquotes attributed to reference textbooks
    const blockquotes = text.match(/(?:^>.*\n){8,}/gm) ?? [];
    for (const bq of blockquotes) {
      if (
        bq.length > 600 &&
        /(?:Krieger|Neumann|Eisenberg|Wolters\s+Kluwer|Cambridge\s+University\s+Press)/i.test(
          text,
        )
      ) {
        issues.push({
          skill_path: `${relLabel}/${relFile}`,
          code: "ERR_EXCESSIVE_BLOCKQUOTE_EXCERPT",
          message:
            "Detected oversized blockquote (>600 chars) alongside textbook attribution; summarize in original methodology prose.",
        });
      }
    }
  }

  return {
    summary: parsed.success
      ? {
          tier: parsed.data.tier,
          slug,
          skill_path: skillDir,
          frontmatter: parsed.data,
        }
      : undefined,
    issues,
  };
}

export function validateSkillsDirectory(
  skillsRoot: string,
  options?: { allowEmpty?: boolean },
): ValidateSkillsResult {
  const issues: SkillValidationIssue[] = [];
  const skills: ValidatedSkillSummary[] = [];

  if (!fs.existsSync(skillsRoot)) {
    if (options?.allowEmpty) {
      return { passed: true, skills_checked: 0, skills, issues };
    }
    return {
      passed: false,
      skills_checked: 0,
      skills,
      issues: [
        {
          skill_path: skillsRoot,
          code: "ERR_SKILLS_ROOT_NOT_FOUND",
          message: `Skills directory not found at "${skillsRoot}".`,
        },
      ],
    };
  }

  const tierDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && TIER_DIR_REGEX.test(d.name))
    .map((d) => d.name)
    .sort();

  const skillTargets: Array<{ dir: string; tier?: string }> = [];
  for (const tier of tierDirs) {
    const tierPath = path.join(skillsRoot, tier);
    for (const entry of fs.readdirSync(tierPath, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        skillTargets.push({ dir: path.join(tierPath, entry.name), tier });
      }
    }
  }

  if (skillTargets.length === 0 && !options?.allowEmpty) {
    issues.push({
      skill_path: skillsRoot,
      code: "ERR_NO_SKILLS_DISCOVERED",
      message: `No L1-L5 skill directories found under "${skillsRoot}".`,
    });
  }

  for (const target of skillTargets) {
    const res = validateSingleSkillDir(target.dir, target.tier);
    issues.push(...res.issues);
    if (res.summary) {
      skills.push(res.summary);
    }
  }

  return {
    passed: issues.length === 0,
    skills_checked: skillTargets.length,
    skills,
    issues,
  };
}

function isExecutedDirectly(metaUrl: string): boolean {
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
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf("--root");
  const skillsRoot =
    rootIdx !== -1 && args[rootIdx + 1]
      ? path.resolve(args[rootIdx + 1]!)
      : fileURLToPath(new URL("../skills", import.meta.url));
  const allowEmpty = args.includes("--allow-empty");

  const result = validateSkillsDirectory(skillsRoot, { allowEmpty });
  if (result.passed) {
    console.log(
      `PASS: validate-skills verified ${result.skills_checked} skill(s) under "${skillsRoot}" with 0 issues.`,
    );
    process.exit(0);
  } else {
    console.error(
      `FAIL: validate-skills found ${result.issues.length} issue(s) across ${result.skills_checked} skill(s):`,
    );
    for (const issue of result.issues) {
      console.error(`  - [${issue.skill_path}] (${issue.code}): ${issue.message}`);
    }
    process.exit(1);
  }
}
