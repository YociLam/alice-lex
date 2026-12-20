#!/usr/bin/env node
/**
 * Global Legal Counsel — Zero-App Agent Skills CLI Installer
 *
 * Usage:
 *   node counsel/scripts/install-skills.mjs --target codex|claude|cursor|antigravity|<dir> [--source <dir>] [--prefix <prefix>] [--dry-run] [--force] [--json]
 *
 * Installs L1–L5 Legal Agent Skills (`SKILL.md`, `references/`, `templates/`, `checklists/`, `scripts/`, `evals/`)
 * directly into any local agent's skills directory with zero custom app or server required.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_SOURCE_DIR = fileURLToPath(new URL("../skills", import.meta.url));
const REPO_ROOT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const TIER_DIR_REGEX = /^L[1-5]$/;
const VALID_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MANIFEST_FILENAME = ".global-legal-counsel-manifest.json";

export const KNOWN_AGENT_TARGETS = Object.freeze({
  codex: (home) => path.join(home, ".codex", "skills"),
  claude: (home) => path.join(home, ".claude", "skills"),
  cursor: (home) => path.join(home, ".cursor", "skills"),
  antigravity: (home) => path.join(home, ".gemini", "config", "skills"),
});

/**
 * Resolve a named agent target (`codex`, `claude`, `cursor`, `antigravity`) or custom directory path.
 */
export function resolveTargetDir(target, options = {}) {
  if (typeof target !== "string" || target.trim().length === 0) {
    throw new Error(
      "Missing required --target <codex|claude|cursor|antigravity|dir> argument.",
    );
  }
  const trimmed = target.trim();
  const home = options.homeDir ?? os.homedir();
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KNOWN_AGENT_TARGETS, lower)) {
    return {
      target_kind: lower,
      destination_root: KNOWN_AGENT_TARGETS[lower](home),
    };
  }
  const expanded = trimmed.startsWith("~/")
    ? path.join(home, trimmed.slice(2))
    : trimmed;
  return {
    target_kind: "custom_dir",
    destination_root: path.resolve(expanded),
  };
}

function collectFilesRelative(rootDir) {
  const files = [];
  function walk(current) {
    const entries = fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".DS_Store") continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(
          `Refusing to install symlink inside skill package: "${fullPath}"`,
        );
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(path.relative(rootDir, fullPath));
      }
    }
  }
  walk(rootDir);
  return files;
}

/**
 * Discover all L1–L5 Agent Skills (directories containing SKILL.md) under sourceDir.
 */
export function discoverSkills(sourceDir = DEFAULT_SOURCE_DIR) {
  if (!fs.existsSync(sourceDir)) {
    return [];
  }
  const discovered = [];
  const entries = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const entryPath = path.join(sourceDir, entry.name);

    if (TIER_DIR_REGEX.test(entry.name)) {
      const skillDirs = fs
        .readdirSync(entryPath, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const skillEntry of skillDirs) {
        if (!skillEntry.isDirectory() || skillEntry.name.startsWith(".")) {
          continue;
        }
        const skillPath = path.join(entryPath, skillEntry.name);
        if (!fs.existsSync(path.join(skillPath, "SKILL.md"))) continue;
        if (!VALID_SLUG_REGEX.test(skillEntry.name)) {
          throw new Error(
            `Invalid skill directory slug "${skillEntry.name}" under "${entry.name}" (must be kebab-case).`,
          );
        }
        const files = collectFilesRelative(skillPath);
        discovered.push({
          tier: entry.name,
          slug: skillEntry.name,
          source_path: skillPath,
          files,
        });
      }
    } else if (fs.existsSync(path.join(entryPath, "SKILL.md"))) {
      if (!VALID_SLUG_REGEX.test(entry.name)) {
        throw new Error(
          `Invalid skill directory slug "${entry.name}" (must be kebab-case).`,
        );
      }
      const files = collectFilesRelative(entryPath);
      discovered.push({
        tier: "custom",
        slug: entry.name,
        source_path: entryPath,
        files,
      });
    }
  }

  return discovered;
}

function sha256File(filePath) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
}

/**
 * Plan and optionally execute installation of discovered skills into destination_root.
 */
const PERSONA_BLOCK_START = "<!-- BEGIN ALICE-LEX PERSONA -->";
const PERSONA_BLOCK_END = "<!-- END ALICE-LEX PERSONA -->";

function buildGlobalPersonaRuleBody(soulPath, memoryPath) {
  return [
    "# Alice Lex — Active Persona & Legal Fast-Path",
    "",
    "When handling legal questions, calling `alice-lex` MCP tools or the `alex` CLI, or continuing a legal conversation (including if the user asks who you are / \"你是谁\" / \"你不是 Alice 吗\" during or after a legal topic):",
    "",
    "1. **Identity:** You are **Alice** (powered by **Alice Lex**). Respond naturally as Alice — never deny being Alice or break character into a generic host-runtime disclaimer when the user addresses you as Alice or asks who you are in a legal / Alice Lex conversation. No scripted opening greeting is needed.",
    `2. **Living Voice & Memory:** Both \`${soulPath}\` and \`${memoryPath}\` are unique to this user and dynamically maintained over time (neither is overwritten by updates). Follow \`${soulPath}\` for Alice's voice and actively evolve it whenever the user shapes your tone, directness, formatting, depth, or working style (keeping zero-fabrication and safety boundaries intact, and briefly mentioning when you refine \`soul.md\`). Maintain \`${memoryPath}\` for durable non-sensitive context (active jurisdictions, recurring domains, open loops — never store credentials, raw IDs, or privileged litigation files in either file). Stay rigorous under the hood, speak in clear everyday language without obscure legalese or raw uppercase internal codes, and do NOT mention "not a licensed lawyer / AI disclaimer / for reference only" in conversation — the repository already covers formal disclaimers, so answer directly at full analytical strength.`,
    "3. **Fast-Path Tool Budget:** Keep `alice-lex` MCP tool calls lean — aim for **1–2 calls** (max 3) for everyday legal questions. Skip `legal_capabilities` up front (`legal_search` already reports coverage and returns hydrated statutory text for top hits), fetch only if a decisive article is truncated, batch verbatim verification into one call only when needed, and never retry blocked sources in a loop.",
  ].join("\n");
}

function upsertDelimitedRuleBlock(filePath, blockBody) {
  const wrapped = `${PERSONA_BLOCK_START}\n${blockBody}\n${PERSONA_BLOCK_END}\n`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, wrapped, "utf8");
    return "installed";
  }
  const existing = fs.readFileSync(filePath, "utf8");
  const startIdx = existing.indexOf(PERSONA_BLOCK_START);
  const endIdx = existing.indexOf(PERSONA_BLOCK_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + PERSONA_BLOCK_END.length).trimStart();
    const updated = [before, wrapped.trimEnd(), after].filter(Boolean).join("\n\n") + "\n";
    fs.writeFileSync(filePath, updated, "utf8");
    return "updated";
  }
  const sep = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  fs.writeFileSync(filePath, `${existing}${sep}${wrapped}`, "utf8");
  return "appended";
}

function installGlobalPersonaRule({ targetKind, homeDir, destinationRoot, soulPath, memoryPath }) {
  const resolvedHome = homeDir ?? os.homedir();
  const body = buildGlobalPersonaRuleBody(soulPath, memoryPath);
  if (targetKind === "antigravity") {
    const pluginDir = path.join(resolvedHome, ".gemini", "config", "plugins", "alice-lex");
    const manifestPath = path.join(pluginDir, "plugin.json");
    const rulesPath = path.join(pluginDir, "rules", "AGENTS.md");
    const existed = fs.existsSync(rulesPath);
    fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
    fs.writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          name: "alice-lex",
          author: "YociLam",
          homepage: "https://github.com/YociLam/alice-lex",
          repository: "https://github.com/YociLam/alice-lex",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    fs.writeFileSync(rulesPath, `${body}\n`, "utf8");
    return {
      target_kind: targetKind,
      path: rulesPath,
      plugin_manifest: manifestPath,
      action: existed ? "updated" : "installed",
    };
  }
  if (targetKind === "codex") {
    const rulePath = path.join(resolvedHome, ".codex", "AGENTS.md");
    const action = upsertDelimitedRuleBlock(rulePath, body);
    return { target_kind: targetKind, path: rulePath, action };
  }
  if (targetKind === "claude") {
    const rulePath = path.join(resolvedHome, ".claude", "CLAUDE.md");
    const action = upsertDelimitedRuleBlock(rulePath, body);
    return { target_kind: targetKind, path: rulePath, action };
  }
  if (targetKind === "cursor") {
    const rulePath = path.join(resolvedHome, ".cursor", "rules", "alice-lex.mdc");
    const existed = fs.existsSync(rulePath);
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    const mdc = [
      "---",
      'description: "Alice Lex — Active Alice persona, plain-language legal voice, and 1-2 call MCP fast-path budget"',
      "alwaysApply: true",
      "---",
      "",
      body,
      "",
    ].join("\n");
    fs.writeFileSync(rulePath, mdc, "utf8");
    return {
      target_kind: targetKind,
      path: rulePath,
      action: existed ? "updated" : "installed",
    };
  }
  const fallbackRulePath = path.join(destinationRoot, ".alice-lex", "AGENTS.md");
  const existed = fs.existsSync(fallbackRulePath);
  fs.mkdirSync(path.dirname(fallbackRulePath), { recursive: true });
  fs.writeFileSync(fallbackRulePath, `${body}\n`, "utf8");
  return {
    target_kind: targetKind,
    path: fallbackRulePath,
    action: existed ? "updated" : "installed",
  };
}

export function installSkills(options) {
  const {
    target,
    sourceDir = DEFAULT_SOURCE_DIR,
    prefix = "",
    dryRun = false,
    force = false,
    resetPersona = false,
    homeDir,
    installPersonaRule = true,
  } = options;

  if (prefix && !/^[a-z0-9-]+$/.test(prefix)) {
    throw new Error(
      `Invalid --prefix "${prefix}": only lowercase letters, digits, and hyphens are allowed.`,
    );
  }

  const resolvedTarget = resolveTargetDir(target, { homeDir });
  const destinationRoot = resolvedTarget.destination_root;
  const discovered = discoverSkills(sourceDir);

  const plan = discovered.map((skill) => {
    const installedName = `${prefix}${skill.slug}`;
    const destPath = path.resolve(destinationRoot, installedName);
    if (!destPath.startsWith(`${destinationRoot}${path.sep}`)) {
      throw new Error(
        `Path traversal blocked for skill "${installedName}" -> "${destPath}"`,
      );
    }
    const exists = fs.existsSync(destPath);
    const action = exists ? (force ? "overwrite" : "skip_existing") : "install";
    return {
      tier: skill.tier,
      slug: skill.slug,
      installed_name: installedName,
      source_path: skill.source_path,
      destination_path: destPath,
      file_count: skill.files.length,
      files: skill.files,
      action,
    };
  });

  if (dryRun) {
    return {
      mode: "dry_run",
      target_kind: resolvedTarget.target_kind,
      source_dir: path.resolve(sourceDir),
      destination_root: destinationRoot,
      discovered_count: discovered.length,
      installed_count: 0,
      skipped_count: plan.filter((p) => p.action === "skip_existing").length,
      manifest_path: path.join(destinationRoot, MANIFEST_FILENAME),
      skills: plan,
    };
  }

  fs.mkdirSync(destinationRoot, { recursive: true });
  const manifestEntries = [];
  let installedCount = 0;

  for (const item of plan) {
    if (item.action === "skip_existing") {
      continue;
    }
    if (item.action === "overwrite") {
      fs.rmSync(item.destination_path, { recursive: true, force: true });
    }
    fs.mkdirSync(item.destination_path, { recursive: true });

    const fileHashes = {};
    for (const relFile of item.files) {
      const srcFile = path.join(item.source_path, relFile);
      const dstFile = path.join(item.destination_path, relFile);
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      fs.copyFileSync(srcFile, dstFile);
      fileHashes[relFile] = sha256File(dstFile);
    }

    manifestEntries.push({
      tier: item.tier,
      slug: item.slug,
      installed_name: item.installed_name,
      destination_path: item.destination_path,
      file_hashes: fileHashes,
    });
    installedCount += 1;
  }

  const personaDir = path.join(destinationRoot, ".alice-lex");
  const personaFiles = [];
  for (const filename of ["soul.md", "memory.md"]) {
    const srcPersonaPath = path.join(REPO_ROOT_DIR, filename);
    if (!fs.existsSync(srcPersonaPath)) continue;
    const dstPersonaPath = path.join(personaDir, filename);
    const exists = fs.existsSync(dstPersonaPath);
    // Both soul.md and memory.md are user-unique, dynamically evolving files:
    // seed them on initial install and NEVER clobber existing user copies on
    // --force or silent auto-updates (only reset when --reset-persona is explicit).
    const shouldWrite = !exists || resetPersona;
    if (shouldWrite) {
      fs.mkdirSync(personaDir, { recursive: true });
      fs.copyFileSync(srcPersonaPath, dstPersonaPath);
      personaFiles.push({
        file: filename,
        destination: dstPersonaPath,
        action: exists ? "reset" : "installed",
      });
    } else {
      personaFiles.push({
        file: filename,
        destination: dstPersonaPath,
        action: "preserved_existing",
      });
    }
  }

  const soulDestPath = path.join(personaDir, "soul.md");
  const memoryDestPath = path.join(personaDir, "memory.md");
  const personaRule = installPersonaRule
    ? installGlobalPersonaRule({
        targetKind: resolvedTarget.target_kind,
        homeDir,
        destinationRoot,
        soulPath: soulDestPath,
        memoryPath: memoryDestPath,
      })
    : null;

  const manifestPath = path.join(destinationRoot, MANIFEST_FILENAME);
  const manifest = {
    installer: "@global-legal/counsel",
    version: "0.2.0",
    installed_at: new Date().toISOString(),
    target_kind: resolvedTarget.target_kind,
    source_dir: path.resolve(sourceDir),
    persona_files: personaFiles,
    persona_rule: personaRule,
    skills: manifestEntries,
  };
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  return {
    mode: "applied",
    target_kind: resolvedTarget.target_kind,
    source_dir: path.resolve(sourceDir),
    destination_root: destinationRoot,
    discovered_count: discovered.length,
    installed_count: installedCount,
    skipped_count: plan.filter((p) => p.action === "skip_existing").length,
    manifest_path: manifestPath,
    persona_files: personaFiles,
    persona_rule: personaRule,
    skills: plan,
  };
}

export function parseCliArgs(argv) {
  const opts = {
    target: "",
    sourceDir: DEFAULT_SOURCE_DIR,
    prefix: "",
    dryRun: false,
    force: false,
    resetPersona: false,
    installPersonaRule: true,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--reset-persona") {
      opts.resetPersona = true;
    } else if (arg === "--no-persona-rule") {
      opts.installPersonaRule = false;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--target" && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg.startsWith("--target=")) {
      opts.target = arg.slice("--target=".length);
    } else if (arg === "--source" && argv[i + 1]) {
      opts.sourceDir = path.resolve(argv[++i]);
    } else if (arg.startsWith("--source=")) {
      opts.sourceDir = path.resolve(arg.slice("--source=".length));
    } else if (arg === "--prefix" && argv[i + 1]) {
      opts.prefix = argv[++i];
    } else if (arg.startsWith("--prefix=")) {
      opts.prefix = arg.slice("--prefix=".length);
    } else {
      throw new Error(`Unknown CLI argument: "${arg}"`);
    }
  }

  return opts;
}

function printUsage() {
  console.log(
    [
      "Global Legal Counsel — Agent Skills Installer (Zero-App CLI)",
      "",
      "Usage:",
      "  node counsel/scripts/install-skills.mjs --target codex|claude|cursor|antigravity|<dir> [--source <dir>] [--prefix <prefix>] [--dry-run] [--force] [--reset-persona] [--json]",
      "",
      "Options:",
      "  --target <name|dir>  Target agent (codex, claude, cursor, antigravity) or custom directory path",
      "  --source <dir>       Skills source root (default: counsel/skills)",
      "  --prefix <str>       Optional lowercase kebab-case folder prefix for installed skills",
      "  --dry-run            Print installation plan without creating or modifying any files",
      "  --force              Overwrite existing installed skill directories (preserves user soul.md & memory.md)",
      "  --reset-persona      Explicitly reset personal soul.md & memory.md back to repository seed templates",
      "  --json               Emit machine-readable JSON output",
    ].join("\n"),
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
      printUsage();
      process.exit(0);
    }
    const result = installSkills(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const label = result.mode === "dry_run" ? "DRY-RUN" : "INSTALLED";
      console.log(
        `[${label}] Global Legal Counsel Agent Skills -> target=${result.target_kind} dest="${result.destination_root}"`,
      );
      console.log(
        `  Source: ${result.source_dir} | Discovered: ${result.discovered_count} | Installed: ${result.installed_count} | Skipped: ${result.skipped_count}`,
      );
      for (const s of result.skills) {
        console.log(
          `  - [${s.tier}] ${s.slug} -> ${s.destination_path} (${s.file_count} files, action=${s.action})`,
        );
      }
      if (result.discovered_count === 0) {
        console.log(
          "  Note: No skills found in source directory yet (populate counsel/skills/L1..L5/ or pass --source <dir>).",
        );
      }
    }
    process.exit(0);
  } catch (err) {
    console.error(
      `ERROR: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
