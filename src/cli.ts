#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type UnifiedAdapterMode,
  createAllAdapters,
} from "./adapters/index.js";
import {
  type StorageMode,
  StorageModeSchema,
} from "./contracts/index.js";
import {
  FederatedQueryPlanner,
  resolveCitationAsync,
  verifyCitationsAsync,
} from "./core/index.js";
import {
  PLAYBOOK_IDS,
  PRACTICE_PLAYBOOKS,
  PRACTICE_PLAYBOOK_INDEX,
  type PlaybookId,
  executeLegalFetch,
  getPracticePlaybookById,
  parseAllowedHostnamesCsv,
  resolveAllowedHostnames,
  startHttpServer,
  startStdioServer,
} from "./mcp/index.js";
import {
  runRepositoryUpdate,
  scheduleSilentAutoUpdate,
} from "./ops/auto-updater.js";
import {
  LegalDatabase,
  OnlineCorpusClient,
  SessionEvidenceOverlay,
  SqliteDualFtsSearchAdapter,
  loadPhase0Fixtures,
} from "./storage/index.js";

export type CliCommand =
  | "mcp"
  | "search"
  | "fetch"
  | "resolve"
  | "verify"
  | "playbooks"
  | "skills"
  | "status"
  | "sync-index"
  | "download"
  | "prune-offline"
  | "install-skills"
  | "update";

const KNOWN_SUBCOMMANDS = new Set<CliCommand>([
  "mcp",
  "search",
  "fetch",
  "resolve",
  "verify",
  "playbooks",
  "skills",
  "status",
  "sync-index",
  "download",
  "prune-offline",
  "install-skills",
  "update",
]);

export type CliSkillsAction = "list" | "validate";

export interface CliConfig {
  command: CliCommand;
  transport: "stdio" | "http";
  host: string;
  port: number;
  allowedHostnames: string[];
  dbPath: string;
  seedFixtures: boolean;
  adapterMode: "off" | UnifiedAdapterMode;
  adapterModeExplicit: boolean;
  storageMode: StorageMode;
  offline: boolean;
  corpusUrl: string | null;
  corpusPubKey: string | null;
  json: boolean;
  showHelp: boolean;
  // Query / Fetch / Resolve / Verify options
  query?: string;
  jurisdictions?: string[];
  jurisdiction?: string;
  asOf?: string;
  limit?: number;
  expandContext?: boolean;
  workId?: string;
  versionId?: string;
  fragmentId?: string;
  anchor?: string;
  language?: string;
  citation?: string;
  quote?: string;
  // Playbooks & Skills options
  playbookId?: string;
  skillsAction?: CliSkillsAction;
  tier?: string;
  // Corpus maintenance options
  checkRemote?: boolean;
  allowDowngrade?: boolean;
  packs?: "all" | string[];
  vacuum?: boolean;
  // Skills installer options
  target?: string;
  sourceDir?: string;
  prefix?: string;
  dryRun?: boolean;
  force?: boolean;
  resetPersona?: boolean;
  noPersonaRule?: boolean;
  listTargets?: boolean;
  // Auto-updater options
  checkOnly?: boolean;
  silent?: boolean;
  noAutoUpdate?: boolean;
}

export interface CliIoHooks {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  fetchFn?: typeof fetch;
}

export const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeCorpusOrigin(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^(?:https?|file):\/\//i.test(trimmed)) {
    return trimmed;
  }
  const abs = path.resolve(trimmed);
  return pathToFileURL(abs).href;
}

export function resolveDefaultCorpusOrigin(
  explicitUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (explicitUrl) {
    return normalizeCorpusOrigin(explicitUrl);
  }
  if (env.LEGAL_CORPUS_BASE_URL && env.LEGAL_CORPUS_BASE_URL.trim().length > 0) {
    return normalizeCorpusOrigin(env.LEGAL_CORPUS_BASE_URL);
  }
  const packagedManifest = path.join(PACKAGE_ROOT, "corpus-repo", "manifest.json");
  if (fs.existsSync(packagedManifest)) {
    return pathToFileURL(path.join(PACKAGE_ROOT, "corpus-repo")).href;
  }
  return null;
}

function resolvePublicKeyPem(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.includes("BEGIN PUBLIC KEY")) {
    return trimmed;
  }
  if (fs.existsSync(trimmed)) {
    return fs.readFileSync(trimmed, "utf8");
  }
  return trimmed;
}

/**
 * Splits `--flag=value` tokens into `["--flag", "value"]` for uniform parsing.
 */
function normalizeArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith("--") && arg.includes("=")) {
      const eqIdx = arg.indexOf("=");
      out.push(arg.slice(0, eqIdx), arg.slice(eqIdx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

export function parseCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): CliConfig {
  const tokens = normalizeArgv(argv);

  let command: CliCommand = "mcp";
  let startIndex = 0;
  if (tokens.length > 0 && KNOWN_SUBCOMMANDS.has(tokens[0] as CliCommand)) {
    command = tokens[0] as CliCommand;
    startIndex = 1;
  }

  let transport: "stdio" | "http" = "stdio";
  let host = "127.0.0.1";
  let port = 3333;
  const cliAllowedHostnames: string[] = [];
  let dbPath = path.join(PACKAGE_ROOT, "data/local/legal-mcp.db");
  let seedFixtures = true;
  let adapterModeExplicit = false;
  let adapterMode: "off" | UnifiedAdapterMode =
    command === "mcp" ? "hybrid" : "off";
  let storageModeExplicit = false;
  let storageMode: StorageMode = "online_lightweight";
  let offline = false;
  let corpusUrl: string | null = null;
  let corpusPubKey: string | null = env.LEGAL_CORPUS_PUBLIC_KEY ?? null;
  let json = false;
  let showHelp = false;

  let query: string | undefined;
  let jurisdictions: string[] | undefined;
  let jurisdiction: string | undefined;
  let asOf: string | undefined;
  let limit: number | undefined;
  let expandContext = false;
  let workId: string | undefined;
  let versionId: string | undefined;
  let fragmentId: string | undefined;
  let anchor: string | undefined;
  let language: string | undefined;
  let citation: string | undefined;
  let quote: string | undefined;

  let playbookId: string | undefined;
  let skillsAction: CliSkillsAction | undefined;
  let tier: string | undefined;

  let checkRemote = false;
  let allowDowngrade = false;
  let packs: "all" | string[] | undefined;
  let vacuum = false;

  let target: string | undefined;
  let sourceDir: string | undefined;
  let prefix: string | undefined;
  let dryRun = false;
  let force = false;
  let resetPersona = false;
  let noPersonaRule = false;
  let listTargets = false;
  let checkOnly = false;
  let silent = false;
  let noAutoUpdate = false;

  const positionals: string[] = [];

  for (let i = startIndex; i < tokens.length; i++) {
    const arg = tokens[i]!;
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
    } else if (arg === "--transport" || arg === "-t") {
      const val = tokens[++i];
      if (val !== "stdio" && val !== "http") {
        throw new Error(
          `Invalid --transport value "${val ?? ""}". Expected "stdio" or "http".`,
        );
      }
      transport = val;
    } else if (arg === "--port" || arg === "-p") {
      const rawPort = tokens[++i];
      const parsed = Number.parseInt(rawPort ?? "", 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(
          `Invalid --port value "${rawPort ?? ""}". Expected 0..65535.`,
        );
      }
      port = parsed;
    } else if (arg === "--host") {
      host = tokens[++i] ?? host;
    } else if (arg === "--allowed-hostnames") {
      const val = tokens[++i];
      if (!val || val.trim().length === 0) {
        throw new Error(
          "Missing comma-separated hostnames argument after --allowed-hostnames.",
        );
      }
      cliAllowedHostnames.push(...parseAllowedHostnamesCsv(val));
    } else if (arg === "--db") {
      const val = tokens[++i];
      if (!val) {
        throw new Error("Missing path argument after --db.");
      }
      dbPath = val;
    } else if (arg === "--no-seed") {
      seedFixtures = false;
    } else if (arg === "--adapter-mode") {
      const val = tokens[++i];
      if (val !== "off" && val !== "fixture" && val !== "hybrid" && val !== "live") {
        throw new Error(
          `Invalid --adapter-mode value "${val ?? ""}". Expected "off", "fixture", "hybrid", or "live".`,
        );
      }
      adapterMode = val;
      adapterModeExplicit = true;
    } else if (arg === "--enable-live-adapters") {
      adapterMode = "hybrid";
      adapterModeExplicit = true;
    } else if (arg === "--offline") {
      offline = true;
    } else if (arg === "--storage-mode") {
      const val = tokens[++i];
      storageMode = StorageModeSchema.parse(val);
      storageModeExplicit = true;
    } else if (arg === "--corpus-url") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing URL or path argument after --corpus-url.");
      corpusUrl = val;
    } else if (arg === "--corpus-pubkey") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing PEM or path argument after --corpus-pubkey.");
      corpusPubKey = val;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--jurisdictions") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing CSV argument after --jurisdictions.");
      jurisdictions = parseCsvList(val);
    } else if (arg === "--jurisdiction") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing value after --jurisdiction.");
      jurisdiction = val.trim();
    } else if (arg === "--as-of") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing YYYY-MM-DD value after --as-of.");
      asOf = val.trim();
    } else if (arg === "--limit") {
      const rawLimit = tokens[++i];
      const parsed = Number.parseInt(rawLimit ?? "", 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        throw new Error(
          `Invalid --limit value "${rawLimit ?? ""}". Expected integer 1..100.`,
        );
      }
      limit = parsed;
    } else if (arg === "--expand-context") {
      expandContext = true;
    } else if (arg === "--work-id") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing ID after --work-id.");
      workId = val.trim();
    } else if (arg === "--version-id") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing ID after --version-id.");
      versionId = val.trim();
    } else if (arg === "--fragment-id") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing ID after --fragment-id.");
      fragmentId = val.trim();
    } else if (arg === "--anchor") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing anchor after --anchor.");
      anchor = val.trim();
    } else if (arg === "--language") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing language after --language.");
      language = val.trim();
    } else if (arg === "--citation") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing citation text after --citation.");
      citation = val;
    } else if (arg === "--quote") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing quote text after --quote.");
      quote = val;
    } else if (arg === "--check-remote") {
      checkRemote = true;
    } else if (arg === "--allow-downgrade") {
      allowDowngrade = true;
    } else if (arg === "--packs") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing pack list or 'all' after --packs.");
      packs = val.trim().toLowerCase() === "all" ? "all" : parseCsvList(val);
    } else if (arg === "--vacuum") {
      vacuum = true;
    } else if (arg === "--target") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing target after --target.");
      target = val.trim();
    } else if (arg === "--source") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing directory path after --source.");
      sourceDir = val.trim();
    } else if (arg === "--prefix") {
      const val = tokens[++i];
      if (!val) throw new Error("Missing value after --prefix.");
      prefix = val.trim();
    } else if (arg === "--tier") {
      const val = tokens[++i];
      if (!val || !/^L[1-5]$/i.test(val.trim())) {
        throw new Error(`Invalid --tier value "${val ?? ""}". Expected L1, L2, L3, L4, or L5.`);
      }
      tier = val.trim().toUpperCase();
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--reset-persona") {
      resetPersona = true;
    } else if (arg === "--no-persona-rule") {
      noPersonaRule = true;
    } else if (arg === "--list-targets") {
      listTargets = true;
    } else if (arg === "--check") {
      checkOnly = true;
    } else if (arg === "--silent") {
      silent = true;
    } else if (arg === "--no-auto-update") {
      noAutoUpdate = true;
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    } else {
      throw new Error(`Unknown CLI option: ${arg}`);
    }
  }

  // Enforce strict --offline invariants & reject contradictory flags (Carbon P0-4 / Astra §3.2)
  if (offline) {
    if (adapterModeExplicit && (adapterMode === "hybrid" || adapterMode === "live")) {
      throw new Error(
        `Contradictory flags: --offline cannot be combined with --adapter-mode ${adapterMode} / --enable-live-adapters.`,
      );
    }
    if (storageModeExplicit && storageMode !== "offline_downloaded") {
      throw new Error(
        `Contradictory flags: --offline cannot be combined with --storage-mode ${storageMode}.`,
      );
    }
    if (checkRemote) {
      throw new Error("Contradictory flags: --offline cannot be combined with --check-remote.");
    }
    if (command === "sync-index" || command === "download" || command === "update") {
      throw new Error(
        `Contradictory flags: --offline cannot be used with network command "${command}".`,
      );
    }
    storageMode = "offline_downloaded";
    adapterMode = "off";
  }

  // Bind positional arguments per subcommand
  if (command === "search" && positionals.length > 0) {
    query = positionals.join(" ");
  } else if (command === "resolve" && positionals.length > 0) {
    citation = citation ?? positionals.join(" ");
  } else if (command === "verify" && !citation && positionals.length > 0) {
    citation = positionals.join(" ");
  } else if (command === "playbooks") {
    if (positionals.length > 1) {
      throw new Error(`Unexpected extra arguments for playbooks: ${positionals.slice(1).join(" ")}`);
    }
    if (positionals.length === 1) {
      playbookId = positionals[0];
    }
  } else if (command === "skills") {
    if (positionals.length > 1) {
      throw new Error(`Unexpected extra arguments for skills: ${positionals.slice(1).join(" ")}`);
    }
    const rawAction = positionals[0] ?? "list";
    if (rawAction !== "list" && rawAction !== "validate") {
      throw new Error(
        `Unknown skills action "${rawAction}". Expected "list" or "validate".`,
      );
    }
    skillsAction = rawAction;
  } else if (command === "mcp" && positionals.length > 0) {
    throw new Error(`Unknown CLI argument: ${positionals[0]}`);
  }

  const allowedHostnames = resolveAllowedHostnames({
    host,
    allowedHostnames: cliAllowedHostnames,
    env,
  });

  return {
    command,
    transport,
    host,
    port,
    allowedHostnames,
    dbPath,
    seedFixtures,
    adapterMode,
    adapterModeExplicit,
    storageMode,
    offline,
    corpusUrl: resolveDefaultCorpusOrigin(corpusUrl, env),
    corpusPubKey,
    json,
    showHelp,
    query,
    jurisdictions,
    jurisdiction,
    asOf,
    limit,
    expandContext,
    workId,
    versionId,
    fragmentId,
    anchor,
    language,
    citation,
    quote,
    playbookId,
    skillsAction,
    tier,
    checkRemote,
    allowDowngrade,
    packs,
    vacuum,
    target,
    sourceDir,
    prefix,
    dryRun,
    force,
    resetPersona,
    noPersonaRule,
    listTargets,
    checkOnly,
    silent,
    noAutoUpdate,
  };
}

function printHelp(writeStderr: (s: string) => void): void {
  writeStderr(
    [
      "Alice Lex CLI (alex) v0.2.0 — Global Legal Research, Citation Verification & Agent Skills",
      "One Core, Three Surfaces: Shell CLI · MCP v2 Server · Portable Agent Skills",
      "Aliases: alex | alice-lex | global-legal | global-legal-mcp",
      "",
      "Usage:",
      "  alex [mcp] [server options]",
      "  alex search <query> [--jurisdictions <csv>] [--as-of <date>] [--limit <n>] [--expand-context] [--json]",
      "  alex fetch (--work-id <id> | --version-id <id> | --fragment-id <id>) [--anchor <a>] [--as-of <date>] [--json]",
      "  alex resolve <citation> [--jurisdiction <id>] [--as-of <date>] [--json]",
      "  alex verify --citation <text> [--quote <text>] [--as-of <date>] [--json]",
      "  alex playbooks [id] [--json]",
      "  alex skills [list|validate] [--tier <L1..L5>] [--source <dir>] [--json]",
      "  alex status [--corpus-url <url>] [--check-remote] [--db <path>] [--offline] [--json]",
      "  alex sync-index --corpus-url <url> [--db <path>] [--allow-downgrade] [--json]",
      "  alex download --corpus-url <url> [--packs <csv|all>] [--jurisdictions <csv>] [--db <path>] [--allow-downgrade] [--json]",
      "  alex prune-offline [--packs <csv|all>] [--db <path>] [--vacuum] [--json]",
      "  alex install-skills --target <agent|auto|csv|path> [--dry-run] [--force] [--reset-persona] [--no-persona-rule] [--json]",
      "  alex install-skills --list-targets [--json]  List all 21 supported agents & local auto-detection status",
      "  alex update [--check] [--silent] [--json]   Fast-forward sync repository, rebuild, & refresh installed skills",
      "",
      "Server & Runtime Options:",
      "  --transport <stdio|http>                  MCP transport mode (default: stdio)",
      "  --host <host>                             HTTP bind host (default: 127.0.0.1)",
      "  --port <port>                             HTTP listen port (default: 3333; 0 for ephemeral)",
      "  --allowed-hostnames <csv>                 Extra allowed Host/Origin hostnames for reverse-proxy HTTP",
      "  --db <path|:memory:>                      SQLite database path (default: data/local/legal-mcp.db)",
      "  --adapter-mode <off|fixture|hybrid|live>  External adapter federation mode (default: hybrid on server)",
      "  --enable-live-adapters                    Shortcut for --adapter-mode hybrid",
      "  --offline                                 Strictly zero-network offline mode (storage=offline_downloaded, adapters=off)",
      "  --storage-mode <mode>                     online_lightweight | offline_downloaded | hybrid_cache",
      "  --corpus-url <url|dir>                    Online corpus base URL or local directory (default: LEGAL_CORPUS_BASE_URL or packaged corpus-repo)",
      "  --corpus-pubkey <pem|path>                Optional Ed25519 public key for manifest signature verification",
      "  --no-seed                                 Skip automatic baseline seeding on empty DB",
      "  --no-auto-update                          Disable silent background repository sync for this invocation",
      "  --json                                    Emit machine-readable JSON on stdout",
      "  -h, --help                                Show this help message",
      "",
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// Zero-Dependency L1–L5 Agent Skills Discovery & Structural Validator
// (Keeps Project A src/ 100% decoupled from Project B counsel/ with zero tsx runtime need)
// ---------------------------------------------------------------------------

const SKILL_TIER_DIR_RE = /^L[1-5]$/;
const SKILL_KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SKILL_REQUIRED_SUBDIRS = [
  "references",
  "templates",
  "checklists",
  "evals",
] as const;

const SKILL_COMPLIANCE_RULES: ReadonlyArray<{
  code: string;
  pattern: RegExp;
  message: string;
}> = [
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

function parseYamlScalar(raw: string): unknown {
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

function parseYamlInlineArray(raw: string): unknown[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (inner.length === 0) return [];
  const items: string[] = [];
  let current = "";
  let quoteChar: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quoteChar) {
      current += ch;
      if (ch === quoteChar && inner[i - 1] !== "\\") {
        quoteChar = null;
      }
    } else if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ",") {
      items.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) items.push(current);
  return items.map((item) => parseYamlScalar(item));
}

function parseSkillMarkdownFrontmatter(markdown: string): {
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
      if (!activeArrayKey || !Array.isArray(data[activeArrayKey])) {
        return {
          frontmatter: null,
          body,
          error: `Unexpected YAML list item "${trimmed}" without parent array key`,
        };
      }
      (data[activeArrayKey] as unknown[]).push(parseYamlScalar(trimmed.slice(2)));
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
      data[key] = parseYamlInlineArray(rest);
      activeArrayKey = null;
    } else {
      data[key] = parseYamlScalar(rest);
      activeArrayKey = null;
    }
  }

  return { frontmatter: data, body };
}

function walkFilesInDir(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesInDir(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

interface CliSkillListEntry {
  tier: string;
  slug: string;
  version: string | null;
  owner_role: string | null;
  minimum_privacy_tier: number | null;
  hitl_gate_required: boolean | null;
  reads_practice_profile: boolean | null;
  required_mcp_tools: string[];
  supported_traditions: string[];
  description: string | null;
  file_count: number;
  path: string;
}

function discoverTierSkillDirs(
  skillsRoot: string,
  tierFilter?: string,
): Array<{ tier: string; slug: string; dir: string }> {
  if (!fs.existsSync(skillsRoot)) return [];
  const tierDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && SKILL_TIER_DIR_RE.test(d.name))
    .map((d) => d.name)
    .sort()
    .filter((t) => !tierFilter || t === tierFilter);

  const out: Array<{ tier: string; slug: string; dir: string }> = [];
  for (const tier of tierDirs) {
    const tierPath = path.join(skillsRoot, tier);
    const entries = fs
      .readdirSync(tierPath, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      out.push({ tier, slug: entry.name, dir: path.join(tierPath, entry.name) });
    }
  }
  return out;
}

function listProjectBSkills(skillsRoot: string, tierFilter?: string) {
  const resolvedRoot = path.resolve(skillsRoot);
  const targets = discoverTierSkillDirs(resolvedRoot, tierFilter);
  const byTier: Record<string, number> = {};
  const skills: CliSkillListEntry[] = [];

  for (const t of targets) {
    const skillMdPath = path.join(t.dir, "SKILL.md");
    if (!fs.existsSync(skillMdPath)) continue;
    const raw = fs.readFileSync(skillMdPath, "utf8");
    const { frontmatter } = parseSkillMarkdownFrontmatter(raw);
    const fm = frontmatter ?? {};
    const files = walkFilesInDir(t.dir);

    byTier[t.tier] = (byTier[t.tier] ?? 0) + 1;
    skills.push({
      tier: t.tier,
      slug: t.slug,
      version: typeof fm.version === "string" ? fm.version : null,
      owner_role: typeof fm.owner_role === "string" ? fm.owner_role : null,
      minimum_privacy_tier:
        typeof fm.minimum_privacy_tier === "number" ? fm.minimum_privacy_tier : null,
      hitl_gate_required:
        typeof fm.hitl_gate_required === "boolean" ? fm.hitl_gate_required : null,
      reads_practice_profile:
        typeof fm.reads_practice_profile === "boolean" ? fm.reads_practice_profile : null,
      required_mcp_tools: Array.isArray(fm.required_mcp_tools)
        ? fm.required_mcp_tools.map(String)
        : [],
      supported_traditions: Array.isArray(fm.supported_traditions)
        ? fm.supported_traditions.map(String)
        : [],
      description: typeof fm.description === "string" ? fm.description : null,
      file_count: files.length,
      path: path.relative(PACKAGE_ROOT, t.dir) || t.dir,
    });
  }

  let roadmapTotal: number | null = null;
  const indexPath = path.join(resolvedRoot, "INDEX.json");
  if (fs.existsSync(indexPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        summary?: { total_roadmap_skills?: number };
      };
      if (typeof idx.summary?.total_roadmap_skills === "number") {
        roadmapTotal = idx.summary.total_roadmap_skills;
      }
    } catch {
      // ignore malformed index metadata
    }
  }

  return {
    source_dir: resolvedRoot,
    total_skills: skills.length,
    roadmap_total: roadmapTotal,
    tier_filter: tierFilter ?? null,
    by_tier: byTier,
    skills,
  };
}

function validateProjectBSkills(skillsRoot: string, tierFilter?: string) {
  const resolvedRoot = path.resolve(skillsRoot);
  const issues: Array<{ skill_path: string; code: string; message: string }> = [];
  const validSkills: CliSkillListEntry[] = [];

  if (!fs.existsSync(resolvedRoot)) {
    issues.push({
      skill_path: resolvedRoot,
      code: "ERR_SKILLS_ROOT_NOT_FOUND",
      message: `Skills directory not found at "${resolvedRoot}".`,
    });
    return {
      passed: false,
      source_dir: resolvedRoot,
      skills_checked: 0,
      valid_skills: 0,
      issues,
      skills: validSkills,
    };
  }

  const targets = discoverTierSkillDirs(resolvedRoot, tierFilter);
  if (targets.length === 0) {
    issues.push({
      skill_path: resolvedRoot,
      code: "ERR_NO_SKILLS_DISCOVERED",
      message: `No L1-L5 skill directories found under "${resolvedRoot}".`,
    });
  }

  for (const t of targets) {
    const relLabel = `${t.tier}/${t.slug}`;
    const skillIssuesStart = issues.length;
    const skillMdPath = path.join(t.dir, "SKILL.md");

    if (!fs.existsSync(skillMdPath)) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_MISSING_SKILL_MD",
        message: "Missing required SKILL.md file.",
      });
      continue;
    }

    const mdContent = fs.readFileSync(skillMdPath, "utf8");
    const { frontmatter, body, error } = parseSkillMarkdownFrontmatter(mdContent);
    if (error || !frontmatter) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_INVALID_FRONTMATTER",
        message: error ?? "Failed to parse SKILL.md frontmatter.",
      });
      continue;
    }

    const fm = frontmatter;
    if (typeof fm.name !== "string" || !SKILL_KEBAB_RE.test(fm.name)) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "name" must be a kebab-case string.',
      });
    } else if (fm.name !== t.slug) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_SKILL_NAME_MISMATCH",
        message: `Frontmatter name "${fm.name}" must match directory slug "${t.slug}".`,
      });
    }

    if (typeof fm.tier !== "string" || !SKILL_TIER_DIR_RE.test(fm.tier)) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "tier" must be one of L1..L5.',
      });
    } else if (fm.tier !== t.tier) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_SKILL_TIER_MISMATCH",
        message: `Frontmatter tier "${fm.tier}" must match parent tier directory "${t.tier}".`,
      });
    }

    if (typeof fm.version !== "string" || !SKILL_SEMVER_RE.test(fm.version)) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "version" must be a semver string (e.g. 1.0.0).',
      });
    }
    if (typeof fm.owner_role !== "string" || fm.owner_role.length === 0) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "owner_role" must be a non-empty string.',
      });
    }
    if (!Array.isArray(fm.supported_traditions) || fm.supported_traditions.length === 0) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "supported_traditions" must be a non-empty array.',
      });
    }
    if (
      typeof fm.minimum_privacy_tier !== "number" ||
      !Number.isInteger(fm.minimum_privacy_tier) ||
      fm.minimum_privacy_tier < 1 ||
      fm.minimum_privacy_tier > 5
    ) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "minimum_privacy_tier" must be an integer 1..5.',
      });
    }
    if (!Array.isArray(fm.required_mcp_tools)) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "required_mcp_tools" must be an array.',
      });
    }
    if (typeof fm.hitl_gate_required !== "boolean") {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "hitl_gate_required" must be a boolean.',
      });
    }
    if (typeof fm.reads_practice_profile !== "boolean") {
      issues.push({
        skill_path: relLabel,
        code: "ERR_FRONTMATTER_SCHEMA",
        message: 'Frontmatter "reads_practice_profile" must be a boolean.',
      });
    }

    if (body.trim().length < 40) {
      issues.push({
        skill_path: relLabel,
        code: "ERR_EMPTY_SKILL_BODY",
        message: "SKILL.md operational SOP body is too short or empty.",
      });
    }

    for (const subdir of SKILL_REQUIRED_SUBDIRS) {
      const subPath = path.join(t.dir, subdir);
      if (!fs.existsSync(subPath) || !fs.statSync(subPath).isDirectory()) {
        issues.push({
          skill_path: relLabel,
          code: `ERR_MISSING_${subdir.toUpperCase()}`,
          message: `Missing required skill subdirectory "${subdir}/".`,
        });
        continue;
      }
      const entries = fs.readdirSync(subPath).filter((n) => !n.startsWith("."));
      if (entries.length === 0) {
        issues.push({
          skill_path: relLabel,
          code: `ERR_EMPTY_${subdir.toUpperCase()}`,
          message: `Required skill subdirectory "${subdir}/" must contain at least one artifact.`,
        });
      }
    }

    const evalsDir = path.join(t.dir, "evals");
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

    const allFiles = walkFilesInDir(t.dir);
    for (const filePath of allFiles) {
      const text = fs.readFileSync(filePath, "utf8");
      const relFile = path.relative(t.dir, filePath);
      for (const rule of SKILL_COMPLIANCE_RULES) {
        if (rule.pattern.test(text)) {
          issues.push({
            skill_path: `${relLabel}/${relFile}`,
            code: rule.code,
            message: rule.message,
          });
        }
      }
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

    if (issues.length === skillIssuesStart) {
      validSkills.push({
        tier: t.tier,
        slug: t.slug,
        version: String(fm.version),
        owner_role: String(fm.owner_role),
        minimum_privacy_tier: Number(fm.minimum_privacy_tier),
        hitl_gate_required: Boolean(fm.hitl_gate_required),
        reads_practice_profile: Boolean(fm.reads_practice_profile),
        required_mcp_tools: (fm.required_mcp_tools as unknown[]).map(String),
        supported_traditions: (fm.supported_traditions as unknown[]).map(String),
        description: typeof fm.description === "string" ? fm.description : null,
        file_count: allFiles.length,
        path: path.relative(PACKAGE_ROOT, t.dir) || t.dir,
      });
    }
  }

  return {
    passed: issues.length === 0,
    source_dir: resolvedRoot,
    skills_checked: targets.length,
    valid_skills: validSkills.length,
    issues,
    skills: validSkills,
  };
}

function createOfflineBlockingFetch(): typeof fetch {
  return async (input) => {
    const target =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    throw new Error(
      `Network egress blocked in --offline mode (attempted request to "${target}").`,
    );
  };
}

async function bootstrapEmptyDatabase(
  config: CliConfig,
  db: LegalDatabase,
  searchAdapter: SqliteDualFtsSearchAdapter,
  onlineCorpusClient: OnlineCorpusClient,
  writeStderr: (s: string) => void,
): Promise<void> {
  if (!config.seedFixtures) return;
  const counts = db.getTableCounts();
  if (counts.fragments > 0) return;

  // Online-first safe default (Carbon P0-4):
  // - Never hit remote corpus in --offline or explicit --adapter-mode fixture
  // - Otherwise try configured/packaged corpus origin with 1500ms timeout,
  //   non-blockingly falling back to verified local baseline index if unavailable.
  const canTryCorpusSync =
    !config.offline &&
    !(config.adapterModeExplicit && config.adapterMode === "fixture") &&
    Boolean(config.corpusUrl);

  if (canTryCorpusSync && config.corpusUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error("Initial online corpus sync exceeded 1500ms startup budget"));
    }, 1500);
    timer.unref?.();
    try {
      const synced = await onlineCorpusClient.syncLightweightIndex({
        signal: controller.signal,
      });
      writeStderr(
        `[alice-lex] Synced online lightweight index ${synced.corpus_release} (epoch=${synced.corpus_epoch}, fragments=${synced.fragments_synced}) from ${config.corpusUrl}\n`,
      );
      return;
    } catch (err) {
      writeStderr(
        `[alice-lex] Online corpus sync unavailable (${err instanceof Error ? err.message : String(err)}); falling back to verified local baseline index.\n`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  const seeded = loadPhase0Fixtures(db, searchAdapter, PACKAGE_ROOT);
  writeStderr(
    `[alice-lex] Seeded ${seeded.counts.fragments} fragments across ${seeded.counts.legal_works} works (${seeded.verified_fixtures} SHA-256 verified fixtures) into ${config.dbPath}\n`,
  );
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  io?: CliIoHooks,
): Promise<unknown> {
  const writeStdout = io?.stdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr = io?.stderr ?? ((s: string) => process.stderr.write(s));

  const config = parseCliArgs(argv, env);
  if (config.showHelp) {
    printHelp(writeStderr);
    return { help: true };
  }

  // -------------------------------------------------------------------------
  // Subcommand: playbooks [id] [--json] (Zero-DB, Zero-MCP direct playbook access)
  // -------------------------------------------------------------------------
  if (config.command === "playbooks") {
    if (config.playbookId) {
      if (!(PLAYBOOK_IDS as readonly string[]).includes(config.playbookId)) {
        throw new Error(
          `Unknown playbook ID "${config.playbookId}". Available playbooks: ${PLAYBOOK_IDS.join(", ")}`,
        );
      }
      const playbook = getPracticePlaybookById(config.playbookId as PlaybookId);
      if (config.json) {
        writeStdout(`${JSON.stringify(playbook, null, 2)}\n`);
      } else {
        writeStdout(
          [
            `Alice Lex Practice Playbook: ${playbook.title} (${playbook.playbook_id})`,
            `  URI: ${playbook.resource_uri} | Prompt: ${playbook.prompt_name} | Authority: ${playbook.text_authority}`,
            `  Audience: ${playbook.audience}`,
            `  Summary: ${playbook.summary}`,
            `  Intake Questions: ${playbook.intake_questions.length} | Normative Steps: ${playbook.normative_hierarchy_steps.length} | Traps: ${playbook.common_exceptions_and_traps.length} | Escalation Stages: ${playbook.escalation_stages.length}`,
            "  Deliverable Sections:",
            ...playbook.deliverable_sections.map((s, idx) => `    ${idx + 1}. ${s}`),
            `  Disclaimer: ${playbook.epistemic_guardrails.non_attorney_client_disclaimer}`,
          ].join("\n") + "\n",
        );
      }
      return playbook;
    }

    const indexPayload = {
      ...PRACTICE_PLAYBOOK_INDEX,
      total_playbooks: PRACTICE_PLAYBOOKS.length,
    };
    if (config.json) {
      writeStdout(`${JSON.stringify(indexPayload, null, 2)}\n`);
    } else {
      writeStdout(
        [
          `Alice Lex Practice Playbooks (${PRACTICE_PLAYBOOKS.length} jurisdiction-neutral playbooks; zero server-side LLM calls)`,
          ...PRACTICE_PLAYBOOKS.map(
            (p) =>
              `  - ${p.playbook_id.padEnd(22)} | prompt=${p.prompt_name} | ${p.title}`,
          ),
          'Run "alex playbooks <id> --json" to inspect the full structured playbook.',
        ].join("\n") + "\n",
      );
    }
    return indexPayload;
  }

  // -------------------------------------------------------------------------
  // Subcommand: skills [list|validate] [--tier <L1..L5>] [--source <dir>] [--json]
  // -------------------------------------------------------------------------
  if (config.command === "skills") {
    const skillsRoot = config.sourceDir
      ? path.resolve(config.sourceDir)
      : path.join(PACKAGE_ROOT, "counsel", "skills");
    const action = config.skillsAction ?? "list";

    if (action === "list") {
      const listing = listProjectBSkills(skillsRoot, config.tier);
      if (config.json) {
        writeStdout(`${JSON.stringify(listing, null, 2)}\n`);
      } else {
        const tierSummary = Object.entries(listing.by_tier)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([t, n]) => `${t}=${n}`)
          .join(", ");
        writeStdout(
          [
            `Alice Lex Agent Skills (${listing.total_skills} implemented${listing.roadmap_total ? ` / ${listing.roadmap_total} catalog` : ""}; ${tierSummary || "none"})`,
            `  Source: ${listing.source_dir}`,
            ...listing.skills.map(
              (s) =>
                `  - [${s.tier}] ${s.slug.padEnd(30)} role=${(s.owner_role ?? "unknown").padEnd(22)} privacy>=T${s.minimum_privacy_tier ?? "?"} hitl=${s.hitl_gate_required ? "yes" : "no "}`,
            ),
            'Run "alex install-skills --target <codex|claude|cursor|antigravity> --dry-run" to preview installation.',
          ].join("\n") + "\n",
        );
      }
      return listing;
    }

    const validation = validateProjectBSkills(skillsRoot, config.tier);
    if (config.json) {
      writeStdout(`${JSON.stringify(validation, null, 2)}\n`);
    } else if (validation.passed) {
      writeStdout(
        `[PASS] Alice Lex Skills Validation: ${validation.valid_skills}/${validation.skills_checked} L1-L5 skill(s) verified with 0 issues (${validation.source_dir})\n`,
      );
    } else {
      writeStdout(
        [
          `[FAIL] Alice Lex Skills Validation: ${validation.issues.length} issue(s) across ${validation.skills_checked} skill(s):`,
          ...validation.issues.map(
            (i) => `  - [${i.skill_path}] (${i.code}): ${i.message}`,
          ),
        ].join("\n") + "\n",
      );
    }
    if (!validation.passed && !io && isExecutedAsMain()) {
      process.exitCode = 1;
    }
    return validation;
  }

  // -------------------------------------------------------------------------
  // Subcommand: install-skills (Zero-DB, delegates cleanly to counsel/scripts/install-skills.mjs)
  // -------------------------------------------------------------------------
  if (config.command === "install-skills") {
    const installerPath = path.join(
      PACKAGE_ROOT,
      "counsel/scripts/install-skills.mjs",
    );
    if (!fs.existsSync(installerPath)) {
      throw new Error(
        `Optional Project B skills installer not found at "${installerPath}". Ensure the optional counsel/ package is present in this installation.`,
      );
    }
    interface SingleInstallResult {
      mode: string;
      target_kind: string;
      source_dir: string;
      destination_root: string;
      discovered_count: number;
      installed_count: number;
      skipped_count: number;
      manifest_path: string;
      persona_rule?: {
        target_kind: string;
        path: string;
        action: string;
      } | null;
      skills: Array<{
        tier: string;
        slug: string;
        destination_path: string;
        file_count: number;
        action: string;
      }>;
    }
    interface MultiInstallResult {
      mode: string;
      multi_target: true;
      auto_detected: boolean;
      target_count: number;
      targets: SingleInstallResult[];
    }
    const installerMod = (await import(pathToFileURL(installerPath).href)) as {
      listSupportedTargets: () => Array<{
        id: string;
        label: string;
        aliases: string[];
        destination_root: string;
        rule_strategy: string;
        detected: boolean;
        installed: boolean;
      }>;
      installSkills: (opts: {
        target: string;
        sourceDir?: string;
        prefix?: string;
        dryRun?: boolean;
        force?: boolean;
        resetPersona?: boolean;
        installPersonaRule?: boolean;
      }) => SingleInstallResult | MultiInstallResult;
    };

    if (config.listTargets) {
      const targets = installerMod.listSupportedTargets();
      const payload = { total: targets.length, targets };
      if (config.json) {
        writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        writeStdout(`Supported Alice Lex agent targets (${targets.length}):\n`);
        for (const t of targets) {
          const flags = [
            t.detected ? "detected" : null,
            t.installed ? "installed" : null,
          ]
            .filter(Boolean)
            .join(", ");
          writeStdout(
            `  - ${t.id.padEnd(13)} ${t.destination_root}${flags ? `  [${flags}]` : ""}\n`,
          );
        }
      }
      return payload;
    }

    if (!config.target) {
      throw new Error(
        "Missing required --target <agent|auto|csv|path> argument for install-skills (run `alex install-skills --list-targets` to see all 21 supported agents).",
      );
    }

    const result = installerMod.installSkills({
      target: config.target,
      ...(config.sourceDir ? { sourceDir: path.resolve(config.sourceDir) } : {}),
      ...(config.prefix ? { prefix: config.prefix } : {}),
      dryRun: Boolean(config.dryRun),
      force: Boolean(config.force),
      resetPersona: Boolean(config.resetPersona),
      installPersonaRule: !config.noPersonaRule,
    });

    if (config.json) {
      writeStdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      const items = "multi_target" in result ? result.targets : [result];
      for (const item of items) {
        const label = item.mode === "dry_run" ? "DRY-RUN" : "INSTALLED";
        writeStdout(
          `[${label}] Alice Lex Agent Skills -> target=${item.target_kind} dest="${item.destination_root}" (discovered=${item.discovered_count}, installed=${item.installed_count}, skipped=${item.skipped_count})\n`,
        );
        if (item.persona_rule) {
          writeStdout(
            `  - [persona-rule] ${item.persona_rule.path} (action=${item.persona_rule.action})\n`,
          );
        }
        for (const s of item.skills) {
          writeStdout(
            `  - [${s.tier}] ${s.slug} -> ${s.destination_path} (${s.file_count} files, action=${s.action})\n`,
          );
        }
      }
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Subcommand: update (Safe fast-forward repository sync + build + skill refresh)
  // -------------------------------------------------------------------------
  if (config.command === "update") {
    const result = runRepositoryUpdate({
      repoRoot: PACKAGE_ROOT,
      checkOnly: Boolean(config.checkOnly),
      offline: config.offline,
    });
    if (!config.silent) {
      if (config.json) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(`[alice-lex:update] status=${result.status} — ${result.detail}\n`);
      }
    }
    return result;
  }

  // Trigger throttled, detached silent auto-update on normal online CLI/MCP invocations
  // (strictly disabled under --offline, --no-auto-update, CI, NODE_ENV=test, or ALICE_LEX_AUTO_UPDATE=0).
  if (
    !config.offline &&
    !config.noAutoUpdate &&
    !io?.stdout &&
    (config.command === "mcp" ||
      config.command === "search" ||
      config.command === "fetch" ||
      config.command === "resolve" ||
      config.command === "verify" ||
      config.command === "status")
  ) {
    const compiledEntrypoint = path.join(PACKAGE_ROOT, "dist", "cli.js");
    scheduleSilentAutoUpdate({
      repoRoot: PACKAGE_ROOT,
      cliEntrypoint: compiledEntrypoint,
      offline: config.offline,
      disabled: config.noAutoUpdate,
    });
  }

  // -------------------------------------------------------------------------
  // Initialize SQLite, 3-Track Contentless FTS5 & OnlineCorpusClient
  // -------------------------------------------------------------------------
  const db = new LegalDatabase(config.dbPath);
  db.migrate();
  const searchAdapter = new SqliteDualFtsSearchAdapter(db);
  const publicKeyPem = resolvePublicKeyPem(config.corpusPubKey);

  const effectiveFetchFn = config.offline
    ? createOfflineBlockingFetch()
    : io?.fetchFn;

  const onlineCorpusClient = new OnlineCorpusClient({
    db,
    searchAdapter,
    baseUrl: config.offline ? null : config.corpusUrl,
    storageMode: config.storageMode,
    trustMode: publicKeyPem ? "ed25519_required" : "ed25519_optional",
    publicKeyPem,
    ...(effectiveFetchFn ? { fetchFn: effectiveFetchFn } : {}),
  });

  // -------------------------------------------------------------------------
  // Corpus Management Subcommands: status, sync-index, download, prune-offline
  // -------------------------------------------------------------------------
  if (config.command === "status") {
    try {
      let remoteCheck: Awaited<ReturnType<OnlineCorpusClient["checkForUpdates"]>> | null =
        null;
      if (config.checkRemote) {
        if (!config.corpusUrl) {
          throw new Error(
            "Cannot run status --check-remote: no --corpus-url or LEGAL_CORPUS_BASE_URL configured.",
          );
        }
        remoteCheck = await onlineCorpusClient.checkForUpdates();
      }
      const corpusStatus = onlineCorpusClient.getCorpusStatus();
      const payload = {
        ...corpusStatus,
        db_path: config.dbPath,
        offline: config.offline,
        adapter_mode: config.adapterMode,
        remote_check: remoteCheck,
      };
      if (config.json) {
        writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        writeStdout(
          [
            `Alice Lex Corpus Status (${config.dbPath})`,
            `  Storage mode: ${payload.storage_mode}${config.offline ? " (--offline, zero network)" : ""}`,
            `  Origin: ${payload.corpus_base_url ?? "unconfigured"}`,
            `  Release: ${payload.corpus_release ?? "none"} (epoch=${payload.corpus_epoch}, high_water=${payload.high_water_epoch}, sig_verified=${payload.signature_verified})`,
            `  Fragments: ${payload.total_fragments} total (${payload.local_text_fragments} local, ${payload.remote_only_fragments} remote-only)`,
            `  Installed offline packs: ${payload.installed_packs.length}`,
            `  Update available: ${payload.update_available}`,
          ].join("\n") + "\n",
        );
      }
      return payload;
    } finally {
      db.close();
    }
  }

  if (config.command === "sync-index") {
    try {
      if (!config.corpusUrl) {
        throw new Error(
          "Missing --corpus-url <url|dir> (or LEGAL_CORPUS_BASE_URL) for sync-index.",
        );
      }
      const result = await onlineCorpusClient.syncLightweightIndex({
        allowDowngrade: Boolean(config.allowDowngrade),
      });
      if (config.json) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(
          `Synced lightweight index ${result.corpus_release} (epoch=${result.corpus_epoch}, fragments=${result.fragments_synced}, changed=${result.changed_fragments}, preserved_local=${result.preserved_local_fragments})\n`,
        );
      }
      return result;
    } finally {
      db.close();
    }
  }

  if (config.command === "download") {
    try {
      if (!config.corpusUrl) {
        throw new Error(
          "Missing --corpus-url <url|dir> (or LEGAL_CORPUS_BASE_URL) for download.",
        );
      }
      if (!config.packs && (!config.jurisdictions || config.jurisdictions.length === 0)) {
        throw new Error(
          "Specify --packs <csv|all> and/or --jurisdictions <csv> for download.",
        );
      }
      const result = await onlineCorpusClient.downloadOfflinePacks({
        packs: config.packs,
        jurisdictions: config.jurisdictions,
        allowDowngrade: Boolean(config.allowDowngrade),
      });
      if (config.json) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(
          `Downloaded offline packs [${result.downloaded_packs.join(", ")}] (skipped=${result.skipped_packs.length}, materialized=${result.fragments_materialized} fragments, bytes=${result.total_bytes_downloaded})\n`,
        );
      }
      return result;
    } finally {
      db.close();
    }
  }

  if (config.command === "prune-offline") {
    try {
      const result = onlineCorpusClient.pruneOfflinePacks({
        packs: config.packs ?? "all",
        vacuum: Boolean(config.vacuum),
      });
      if (config.json) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(
          `Pruned offline packs [${result.pruned_packs.join(", ")}] (cleared=${result.fragments_cleared}, retained_by_other_packs=${result.fragments_retained_by_other_packs}, vacuumed=${result.vacuumed})\n`,
        );
      }
      return result;
    } finally {
      db.close();
    }
  }

  // -------------------------------------------------------------------------
  // Seed/Sync Empty DB for Query Subcommands & MCP Server Launch
  // -------------------------------------------------------------------------
  await bootstrapEmptyDatabase(
    config,
    db,
    searchAdapter,
    onlineCorpusClient,
    writeStderr,
  );

  const enableLiveAdapters = !config.offline && config.adapterMode !== "off";
  const adapters = !enableLiveAdapters
    ? []
    : createAllAdapters({
        mode: config.adapterMode === "off" ? "fixture" : config.adapterMode,
        workspaceRoot: PACKAGE_ROOT,
        env,
        ...(effectiveFetchFn ? { fetchImpl: effectiveFetchFn } : {}),
      }).all;

  const evidenceOverlay = new SessionEvidenceOverlay();
  const cliSessionScope = {
    principalKey: "cli:local",
    sessionKey: "cli:local",
  };

  // -------------------------------------------------------------------------
  // One-Shot Agent CLI Subcommands: search, fetch, resolve, verify
  // -------------------------------------------------------------------------
  if (config.command === "search") {
    try {
      if (!config.query) {
        throw new Error("Missing <query> argument for search subcommand.");
      }
      const planner = new FederatedQueryPlanner({
        db,
        searchAdapter,
        adapters,
        enableLiveAdapters,
        evidenceOverlay,
        sessionScope: cliSessionScope,
        onlineCorpusClient,
      });
      const output = await planner.search({
        query: config.query,
        jurisdictions: config.jurisdictions,
        as_of: config.asOf,
        limit: config.limit ?? 10,
        expand_context: Boolean(config.expandContext),
        workspace_scope: "public",
      });
      if (config.json) {
        writeStdout(`${JSON.stringify(output, null, 2)}\n`);
      } else {
        writeStdout(
          [
            `Search "${output.request_scope.query}": ${output.items.length} hit(s) (partial=${output.coverage.partial})`,
            ...output.items.map(
              (h, idx) =>
                `${idx + 1}. [${h.jurisdiction_id}/${h.source_id}] ${h.canonical_title} (${h.anchor}) [${h.version_status}] — ${h.snippet}`,
            ),
          ].join("\n") + "\n",
        );
      }
      return output;
    } finally {
      db.close();
    }
  }

  if (config.command === "fetch") {
    try {
      if (!config.workId && !config.versionId && !config.fragmentId) {
        throw new Error(
          "At least one of --work-id, --version-id, or --fragment-id is required for fetch.",
        );
      }
      const output = await executeLegalFetch(
        db,
        {
          work_id: config.workId,
          version_id: config.versionId,
          fragment_id: config.fragmentId,
          anchor: config.anchor,
          language: config.language,
          as_of: config.asOf,
          workspace_scope: "public",
          expand_context: Boolean(config.expandContext),
        },
        {
          evidenceOverlay,
          sessionScope: cliSessionScope,
          onlineCorpusClient,
          adapters,
          enableLiveAdapters,
        },
      );
      if (config.json) {
        writeStdout(`${JSON.stringify(output, null, 2)}\n`);
      } else if (!output.found) {
        writeStdout(`Not found. ${output.warnings.join(" ")}\n`);
      } else {
        writeStdout(
          [
            `Fetched: ${output.work?.canonical_title ?? "unknown"} (${output.passages.length} passage(s))`,
            ...output.passages.map(
              (p) => `[${p.anchor}] (${p.text_authority}): ${p.original_text}`,
            ),
          ].join("\n") + "\n",
        );
      }
      return output;
    } finally {
      db.close();
    }
  }

  if (config.command === "resolve") {
    try {
      if (!config.citation) {
        throw new Error("Missing <citation> argument for resolve subcommand.");
      }
      const output = await resolveCitationAsync(
        db,
        {
          citation_text: config.citation,
          jurisdiction_hint: config.jurisdiction ?? config.jurisdictions?.[0],
          as_of: config.asOf,
          workspace_scope: "public",
        },
        {
          evidenceOverlay,
          sessionScope: cliSessionScope,
          onlineCorpusClient,
          adapters,
          enableLiveAdapters,
        },
      );
      if (config.json) {
        writeStdout(`${JSON.stringify(output, null, 2)}\n`);
      } else {
        writeStdout(
          [
            `Resolve "${output.citation_text}": ${output.resolution_status} (${output.candidates.length} candidate(s))`,
            ...output.candidates.map(
              (c, i) =>
                `${i + 1}. ${c.canonical_title}${c.anchor ? ` [${c.anchor}]` : ""} (${c.jurisdiction_id}, score=${c.confidence_score})`,
            ),
          ].join("\n") + "\n",
        );
      }
      return output;
    } finally {
      db.close();
    }
  }

  if (config.command === "verify") {
    try {
      if (!config.citation) {
        throw new Error("Missing --citation <text> argument for verify subcommand.");
      }
      const output = await verifyCitationsAsync(
        db,
        {
          items: [
            {
              item_id: "cli-verify-1",
              citation_text: config.citation,
              ...(config.quote !== undefined ? { quoted_text: config.quote } : {}),
              ...(config.asOf ? { requested_date: config.asOf } : {}),
              ...(config.jurisdiction ? { jurisdiction_hint: config.jurisdiction } : {}),
            },
          ],
          workspace_scope: "public",
        },
        {
          evidenceOverlay,
          sessionScope: cliSessionScope,
          onlineCorpusClient,
          adapters,
          enableLiveAdapters,
        },
      );
      if (config.json) {
        writeStdout(`${JSON.stringify(output, null, 2)}\n`);
      } else {
        const r = output.results[0]!;
        writeStdout(
          `Verify "${r.citation_text}": citation=${r.citation_resolved.status}, quote=${r.quotation_matches_recorded_text.status}, version=${r.version_resolved_for_requested_date.status}, auth=${r.source_authenticity_checked.status}, prop=${r.proposition_supported.status}, facts=${r.applicability_to_facts.status}\n`,
        );
      }
      return output;
    } finally {
      db.close();
    }
  }

  // -------------------------------------------------------------------------
  // MCP Server Mode (`mcp` or default with no subcommand)
  // -------------------------------------------------------------------------
  if (config.transport === "stdio") {
    const started = startStdioServer({
      db,
      searchAdapter,
      adapters,
      enableLiveAdapters,
      preferLocalWhenSufficient: config.adapterMode === "hybrid",
      perAdapterTimeoutMs: 4000,
      onlineCorpusClient,
    });

    const shutdown = async () => {
      await started.close();
      db.close();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    return started;
  }

  const httpHandle = await startHttpServer({
    db,
    searchAdapter,
    adapters,
    enableLiveAdapters,
    preferLocalWhenSufficient: config.adapterMode === "hybrid",
    perAdapterTimeoutMs: 4000,
    onlineCorpusClient,
    host: config.host,
    port: config.port,
    allowedHostnames: config.allowedHostnames,
  });

  writeStderr(
    `[alice-lex:http] Listening at ${httpHandle.url} (health: ${httpHandle.healthUrl})\n`,
  );

  const shutdown = async () => {
    await httpHandle.close();
    db.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  return httpHandle;
}

function isExecutedAsMain(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return (
      path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
    );
  }
}

if (isExecutedAsMain()) {
  runCli().catch((err) => {
    process.stderr.write(
      `[alice-lex] Fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
