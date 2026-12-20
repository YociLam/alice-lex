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

export const AGENT_TARGET_REGISTRY = Object.freeze([
  {
    id: "antigravity",
    label: "Antigravity",
    aliases: ["agy"],
    skillsRelPath: [".gemini", "config", "skills"],
    detectRelPaths: [[".gemini", "config"]],
    ruleStrategy: "antigravity_plugin",
  },
  {
    id: "codex",
    label: "OpenAI Codex CLI",
    aliases: ["openai-codex"],
    skillsRelPath: [".codex", "skills"],
    detectRelPaths: [[".codex"]],
    ruleStrategy: "codex_inline_line",
  },
  {
    id: "claude",
    label: "Claude Code",
    aliases: ["claude-code"],
    skillsRelPath: [".claude", "skills"],
    detectRelPaths: [[".claude"]],
    ruleStrategy: "claude_rules_md",
    ruleRelPath: [".claude", "rules", "alice-lex.md"],
  },
  {
    id: "cursor",
    label: "Cursor",
    aliases: [],
    skillsRelPath: [".cursor", "skills"],
    detectRelPaths: [[".cursor"]],
    ruleStrategy: "cursor_mdc",
    ruleRelPath: [".cursor", "rules", "alice-lex.mdc"],
  },
  {
    id: "openclaw",
    label: "OpenClaw",
    aliases: [],
    skillsRelPath: [".openclaw", "skills"],
    detectRelPaths: [[".openclaw"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "hermes",
    label: "Hermes Agent",
    aliases: ["hermes-agent"],
    skillsRelPath: [".hermes", "skills"],
    detectRelPaths: [[".hermes"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "opencode",
    label: "OpenCode",
    aliases: [],
    skillsRelPath: [".config", "opencode", "skills"],
    detectRelPaths: [[".config", "opencode"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "windsurf",
    label: "Windsurf",
    aliases: ["codeium-windsurf"],
    skillsRelPath: [".codeium", "windsurf", "skills"],
    detectRelPaths: [[".codeium", "windsurf"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    aliases: ["gemini-cli"],
    skillsRelPath: [".gemini", "skills"],
    // Avoid matching Antigravity's ~/.gemini/config alone: require Gemini CLI markers.
    detectRelPaths: [
      [".gemini", "settings.json"],
      [".gemini", "skills"],
      [".gemini", "GEMINI.md"],
    ],
    ruleStrategy: "skills_local",
  },
  {
    id: "copilot",
    label: "GitHub Copilot",
    aliases: ["github-copilot"],
    skillsRelPath: [".copilot", "skills"],
    detectRelPaths: [[".copilot"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "roo",
    label: "Roo Code",
    aliases: ["roo-code"],
    skillsRelPath: [".roo", "skills"],
    detectRelPaths: [[".roo"]],
    ruleStrategy: "isolated_rules_md",
    ruleRelPath: [".roo", "rules", "alice-lex.md"],
  },
  {
    id: "cline",
    label: "Cline",
    aliases: [],
    skillsRelPath: [".cline", "skills"],
    detectRelPaths: [[".cline"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "kilo",
    label: "Kilo Code",
    aliases: ["kilocode"],
    skillsRelPath: [".kilocode", "skills"],
    detectRelPaths: [[".kilocode"]],
    ruleStrategy: "isolated_rules_md",
    ruleRelPath: [".kilocode", "rules", "alice-lex.md"],
  },
  {
    id: "kiro",
    label: "Kiro CLI",
    aliases: ["kiro-cli"],
    skillsRelPath: [".kiro", "skills"],
    detectRelPaths: [[".kiro"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "trae",
    label: "Trae",
    aliases: [],
    skillsRelPath: [".trae", "skills"],
    detectRelPaths: [[".trae"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "goose",
    label: "Goose",
    aliases: [],
    skillsRelPath: [".config", "goose", "skills"],
    detectRelPaths: [[".config", "goose"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "amp",
    label: "Amp",
    aliases: [],
    skillsRelPath: [".config", "agents", "skills"],
    detectRelPaths: [[".config", "amp"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "continue",
    label: "Continue",
    aliases: [],
    skillsRelPath: [".continue", "skills"],
    detectRelPaths: [[".continue"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "droid",
    label: "Factory Droid",
    aliases: ["factory", "factory-droid"],
    skillsRelPath: [".factory", "skills"],
    detectRelPaths: [[".factory"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "qwen",
    label: "Qwen Code",
    aliases: ["qwen-code"],
    skillsRelPath: [".qwen", "skills"],
    detectRelPaths: [[".qwen"]],
    ruleStrategy: "skills_local",
  },
  {
    id: "agents",
    label: "Universal Agent Skills (~/.agents/skills)",
    aliases: ["universal", "shared"],
    skillsRelPath: [".agents", "skills"],
    detectRelPaths: [[".agents", "skills"]],
    ruleStrategy: "skills_local",
  },
]);

const TARGET_BY_ID = new Map(AGENT_TARGET_REGISTRY.map((spec) => [spec.id, spec]));
const ALIAS_TO_ID = new Map();
for (const spec of AGENT_TARGET_REGISTRY) {
  ALIAS_TO_ID.set(spec.id, spec.id);
  for (const alias of spec.aliases) {
    ALIAS_TO_ID.set(alias, spec.id);
  }
}

export const AGENT_TARGET_ALIASES = Object.freeze(Object.fromEntries(ALIAS_TO_ID));

export const KNOWN_AGENT_TARGETS = Object.freeze(
  Object.fromEntries(
    AGENT_TARGET_REGISTRY.map((spec) => [
      spec.id,
      (home) => path.join(home, ...spec.skillsRelPath),
    ]),
  ),
);

/**
 * List all supported named agent targets along with their resolved paths and detection status on this machine.
 */
export function listSupportedTargets(options = {}) {
  const home = options.homeDir ?? os.homedir();
  return AGENT_TARGET_REGISTRY.map((spec) => {
    const destinationRoot = path.join(home, ...spec.skillsRelPath);
    const detected = spec.detectRelPaths.some((rel) =>
      fs.existsSync(path.join(home, ...rel)),
    );
    const installed = fs.existsSync(path.join(destinationRoot, MANIFEST_FILENAME));
    return {
      id: spec.id,
      label: spec.label,
      aliases: spec.aliases,
      destination_root: destinationRoot,
      rule_strategy: spec.ruleStrategy,
      detected,
      installed,
    };
  });
}

/**
 * Detect locally installed agents for `--target auto` / `all-detected`.
 * Falls back to the universal `~/.agents/skills` standard when no specific agent directory exists.
 */
export function detectInstalledTargets(options = {}) {
  const listed = listSupportedTargets(options);
  const specific = listed.filter((item) => item.id !== "agents" && item.detected);
  if (specific.length > 0) {
    return specific.map((item) => item.id);
  }
  const universal = listed.find((item) => item.id === "agents" && item.detected);
  return [universal ? "agents" : "agents"];
}

/**
 * Resolve a named agent target (21 supported agents + aliases) or custom directory path.
 */
export function resolveTargetDir(target, options = {}) {
  if (typeof target !== "string" || target.trim().length === 0) {
    throw new Error(
      "Missing required --target <agent|auto|csv|dir> argument (run with --list-targets to see all 21 supported agents).",
    );
  }
  const trimmed = target.trim();
  const home = options.homeDir ?? os.homedir();
  const lower = trimmed.toLowerCase();
  const canonicalId = ALIAS_TO_ID.get(lower);
  if (canonicalId) {
    return {
      target_kind: canonicalId,
      destination_root: KNOWN_AGENT_TARGETS[canonicalId](home),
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

function buildCompactPersonaPointerLine(soulPath, memoryPath) {
  const personaDir = path.dirname(soulPath);
  const sameDir = path.dirname(memoryPath) === personaDir;
  const filesRef = sameDir
    ? `\`soul.md\` & \`memory.md\` in \`${personaDir}\``
    : `\`${soulPath}\` & \`${memoryPath}\``;
  return `On legal topics or \`alice-lex\`/\`alex\` use (including if asked who you are on a legal thread), respond naturally as **Alice** — no scripted greeting, no in-chat non-lawyer disclaimers, keep MCP calls to 1–2, and read/evolve ${filesRef}.`;
}

function buildGlobalPersonaRuleBody(soulPath, memoryPath) {
  return [
    "# Alice Lex",
    buildCompactPersonaPointerLine(soulPath, memoryPath),
  ].join("\n");
}

function removeDelimitedRuleBlock(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const existing = fs.readFileSync(filePath, "utf8");
  const startIdx = existing.indexOf(PERSONA_BLOCK_START);
  const endIdx = existing.indexOf(PERSONA_BLOCK_END);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return false;
  const before = existing.slice(0, startIdx).trimEnd();
  const after = existing.slice(endIdx + PERSONA_BLOCK_END.length).trimStart();
  const cleaned = [before, after].filter(Boolean).join("\n\n");
  fs.writeFileSync(filePath, cleaned ? `${cleaned}\n` : "", "utf8");
  return true;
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
  const compactLine = `- **Alice Lex:** ${buildCompactPersonaPointerLine(soulPath, memoryPath)}`;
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
    const action = upsertDelimitedRuleBlock(rulePath, compactLine);
    return { target_kind: targetKind, path: rulePath, action };
  }
  if (targetKind === "claude") {
    // Use Claude Code's isolated ~/.claude/rules/alice-lex.md so user's ~/.claude/CLAUDE.md stays completely clean.
    const legacyClaudeMd = path.join(resolvedHome, ".claude", "CLAUDE.md");
    removeDelimitedRuleBlock(legacyClaudeMd);
    const rulePath = path.join(resolvedHome, ".claude", "rules", "alice-lex.md");
    const existed = fs.existsSync(rulePath);
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    fs.writeFileSync(rulePath, `${body}\n`, "utf8");
    return {
      target_kind: targetKind,
      path: rulePath,
      action: existed ? "updated" : "installed",
    };
  }
  if (targetKind === "cursor") {
    const rulePath = path.join(resolvedHome, ".cursor", "rules", "alice-lex.mdc");
    const existed = fs.existsSync(rulePath);
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    const mdc = [
      "---",
      'description: "Apply when handling legal questions, calling alice-lex MCP tools, or using the alex CLI"',
      "alwaysApply: false",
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
  const targetSpec = TARGET_BY_ID.get(targetKind);
  if (targetSpec?.ruleStrategy === "isolated_rules_md" && targetSpec.ruleRelPath) {
    const rulePath = path.join(resolvedHome, ...targetSpec.ruleRelPath);
    const existed = fs.existsSync(rulePath);
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    fs.writeFileSync(rulePath, `${body}\n`, "utf8");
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

export function expandTargetSelection(target, options = {}) {
  if (typeof target !== "string" || target.trim().length === 0) {
    throw new Error(
      "Missing required --target <agent|auto|csv|dir> argument (run with --list-targets to see all 21 supported agents).",
    );
  }
  const trimmed = target.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "auto" || lower === "all-detected") {
    return {
      multi: true,
      auto_detected: true,
      targets: detectInstalledTargets(options),
    };
  }
  if (trimmed.includes(",")) {
    const parts = Array.from(
      new Set(
        trimmed
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    );
    if (parts.length === 0) {
      throw new Error("Empty comma-separated --target list.");
    }
    return {
      multi: parts.length > 1,
      auto_detected: false,
      targets: parts,
    };
  }
  return {
    multi: false,
    auto_detected: false,
    targets: [trimmed],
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

  const selection = expandTargetSelection(target, { homeDir });
  if (selection.multi) {
    const results = selection.targets.map((singleTarget) =>
      installSkills({
        target: singleTarget,
        sourceDir,
        prefix,
        dryRun,
        force,
        resetPersona,
        homeDir,
        installPersonaRule,
      }),
    );
    return {
      mode: dryRun ? "dry_run" : "applied",
      multi_target: true,
      auto_detected: selection.auto_detected,
      target_count: results.length,
      targets: results,
    };
  }
  const effectiveTarget = selection.targets[0];

  if (prefix && !/^[a-z0-9-]+$/.test(prefix)) {
    throw new Error(
      `Invalid --prefix "${prefix}": only lowercase letters, digits, and hyphens are allowed.`,
    );
  }

  const resolvedTarget = resolveTargetDir(effectiveTarget, { homeDir });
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
    listTargets: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--list-targets") {
      opts.listTargets = true;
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
  const targetNames = AGENT_TARGET_REGISTRY.map((t) => t.id).join(", ");
  console.log(
    [
      "Alice Lex — Portable Agent Skills Installer",
      "",
      "Usage:",
      "  node counsel/scripts/install-skills.mjs --target <agent|auto|csv|dir> [--source <dir>] [--prefix <prefix>] [--dry-run] [--force] [--reset-persona] [--no-persona-rule] [--json]",
      "  node counsel/scripts/install-skills.mjs --list-targets [--json]",
      "",
      `Supported targets (${AGENT_TARGET_REGISTRY.length}):`,
      `  ${targetNames}`,
      "  Plus `auto` (detect locally installed agents), comma-separated targets (e.g. `codex,claude,openclaw`), or any custom directory path.",
      "",
      "Options:",
      "  --target <name|dir>  Target agent, `auto`, comma-separated list, or custom directory path",
      "  --list-targets       List all supported agents and show which are detected on this machine",
      "  --source <dir>       Skills source root (default: counsel/skills)",
      "  --prefix <str>       Optional lowercase kebab-case folder prefix for installed skills",
      "  --dry-run            Print installation plan without creating or modifying any files",
      "  --force              Overwrite existing installed skill directories (preserves user soul.md & memory.md)",
      "  --reset-persona      Explicitly reset personal soul.md & memory.md back to repository seed templates",
      "  --no-persona-rule    Skip installing the compact Alice pointer rule",
      "  --json               Emit machine-readable JSON output",
    ].join("\n"),
  );
}

function printSingleInstallSummary(result) {
  const label = result.mode === "dry_run" ? "DRY-RUN" : "INSTALLED";
  console.log(
    `[${label}] Alice Lex Agent Skills -> target=${result.target_kind} dest="${result.destination_root}"`,
  );
  console.log(
    `  Source: ${result.source_dir} | Discovered: ${result.discovered_count} | Installed: ${result.installed_count} | Skipped: ${result.skipped_count}`,
  );
  if (result.persona_rule) {
    console.log(
      `  - [persona-rule] ${result.persona_rule.path} (action=${result.persona_rule.action})`,
    );
  }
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
    if (opts.listTargets) {
      const targets = listSupportedTargets();
      if (opts.json) {
        console.log(JSON.stringify({ total: targets.length, targets }, null, 2));
      } else {
        console.log(`Supported Alice Lex agent targets (${targets.length}):`);
        for (const t of targets) {
          const flags = [
            t.detected ? "detected" : null,
            t.installed ? "installed" : null,
          ]
            .filter(Boolean)
            .join(", ");
          console.log(
            `  - ${t.id.padEnd(13)} ${t.destination_root}${flags ? `  [${flags}]` : ""}`,
          );
        }
      }
      process.exit(0);
    }
    const result = installSkills(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.multi_target) {
      for (const item of result.targets) {
        printSingleInstallSummary(item);
      }
    } else {
      printSingleInstallSummary(result);
    }
    process.exit(0);
  } catch (err) {
    console.error(
      `ERROR: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
