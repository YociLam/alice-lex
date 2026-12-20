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
export function installSkills(options) {
  const {
    target,
    sourceDir = DEFAULT_SOURCE_DIR,
    prefix = "",
    dryRun = false,
    force = false,
    homeDir,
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
    // Never overwrite an existing user memory.md unless --force is explicitly set;
    // soul.md updates on --force or initial install.
    const shouldWrite = !exists || (force && filename === "soul.md");
    if (shouldWrite) {
      fs.mkdirSync(personaDir, { recursive: true });
      fs.copyFileSync(srcPersonaPath, dstPersonaPath);
      personaFiles.push({
        file: filename,
        destination: dstPersonaPath,
        action: exists ? "updated" : "installed",
      });
    } else {
      personaFiles.push({
        file: filename,
        destination: dstPersonaPath,
        action: "preserved_existing",
      });
    }
  }

  const manifestPath = path.join(destinationRoot, MANIFEST_FILENAME);
  const manifest = {
    installer: "@global-legal/counsel",
    version: "0.2.0",
    installed_at: new Date().toISOString(),
    target_kind: resolvedTarget.target_kind,
    source_dir: path.resolve(sourceDir),
    persona_files: personaFiles,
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
      "  node counsel/scripts/install-skills.mjs --target codex|claude|cursor|antigravity|<dir> [--source <dir>] [--prefix <prefix>] [--dry-run] [--force] [--json]",
      "",
      "Options:",
      "  --target <name|dir>  Target agent (codex, claude, cursor, antigravity) or custom directory path",
      "  --source <dir>       Skills source root (default: counsel/skills)",
      "  --prefix <str>       Optional lowercase kebab-case folder prefix for installed skills",
      "  --dry-run            Print installation plan without creating or modifying any files",
      "  --force              Overwrite existing installed skill directories",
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
