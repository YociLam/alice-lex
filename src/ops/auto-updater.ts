import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ---------------------------------------------------------------------------
// Types & Constants
// ---------------------------------------------------------------------------

export const DEFAULT_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_GIT_TIMEOUT_MS = 15_000;
export const DEFAULT_BUILD_TIMEOUT_MS = 120_000;

export type UpdateStatus =
  | "up_to_date"
  | "update_available"
  | "updated"
  | "skipped_offline"
  | "skipped_disabled"
  | "skipped_not_git_repo"
  | "skipped_non_main_branch"
  | "skipped_dirty_worktree"
  | "skipped_diverged"
  | "skipped_locked"
  | "failed";

export interface AutoUpdateState {
  schema_version: "1.0.0";
  last_checked_at: string | null;
  last_updated_at: string | null;
  last_status: UpdateStatus;
  local_sha: string | null;
  remote_sha: string | null;
  branch: string;
  remote: string;
  last_error: string | null;
}

export interface AutoUpdateResult {
  status: UpdateStatus;
  checked_at: string;
  repo_root: string;
  remote: string;
  branch: string;
  from_sha: string | null;
  to_sha: string | null;
  behind_commits: number;
  reinstalled_deps: boolean;
  rebuilt: boolean;
  refreshed_targets: string[];
  detail: string;
  error: string | null;
}

export interface RunRepositoryUpdateOptions {
  repoRoot: string;
  remote?: string;
  branch?: string;
  checkOnly?: boolean;
  offline?: boolean;
  forceBranch?: boolean;
  skipBuild?: boolean;
  skipSkillsRefresh?: boolean;
  stateFilePath?: string;
  lockFilePath?: string;
  homeDir?: string;
  gitTimeoutMs?: number;
  buildTimeoutMs?: number;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

export interface ScheduleSilentUpdateOptions {
  repoRoot: string;
  cliEntrypoint: string;
  offline?: boolean;
  disabled?: boolean;
  intervalMs?: number;
  stateFilePath?: string;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  spawnFn?: typeof spawn;
}

export interface ScheduleSilentUpdateResult {
  scheduled: boolean;
  reason: string;
  pid?: number;
}

const KNOWN_INSTALL_MANIFEST_TARGETS: ReadonlyArray<{
  target: string;
  relManifest: string[];
}> = [
  { target: "antigravity", relManifest: [".gemini", "config", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "codex", relManifest: [".codex", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "claude", relManifest: [".claude", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "cursor", relManifest: [".cursor", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "openclaw", relManifest: [".openclaw", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "hermes", relManifest: [".hermes", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "opencode", relManifest: [".config", "opencode", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "windsurf", relManifest: [".codeium", "windsurf", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "gemini", relManifest: [".gemini", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "copilot", relManifest: [".copilot", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "roo", relManifest: [".roo", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "cline", relManifest: [".cline", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "kilo", relManifest: [".kilocode", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "kiro", relManifest: [".kiro", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "trae", relManifest: [".trae", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "goose", relManifest: [".config", "goose", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "amp", relManifest: [".config", "agents", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "continue", relManifest: [".continue", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "droid", relManifest: [".factory", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "qwen", relManifest: [".qwen", "skills", ".global-legal-counsel-manifest.json"] },
  { target: "agents", relManifest: [".agents", "skills", ".global-legal-counsel-manifest.json"] },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function isAutoUpdateDisabledByEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const flag = (env.ALICE_LEX_AUTO_UPDATE ?? "").trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off" || flag === "no" || flag === "disabled") {
    return true;
  }
  const ci = (env.CI ?? "").trim().toLowerCase();
  if (ci === "true" || ci === "1") {
    return true;
  }
  if ((env.NODE_ENV ?? "").trim().toLowerCase() === "test") {
    return true;
  }
  return false;
}

export function resolveUpdateIntervalMs(
  explicitMs?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (typeof explicitMs === "number" && Number.isFinite(explicitMs) && explicitMs >= 0) {
    return explicitMs;
  }
  const raw = env.ALICE_LEX_UPDATE_INTERVAL_MS;
  if (raw && /^\d+$/.test(raw.trim())) {
    return Number.parseInt(raw.trim(), 10);
  }
  return DEFAULT_UPDATE_INTERVAL_MS;
}

export function getDefaultUpdateStatePath(repoRoot: string): string {
  return path.join(repoRoot, "data", "local", "update-state.json");
}

export function getDefaultUpdateLockPath(repoRoot: string): string {
  return path.join(repoRoot, "data", "local", ".update.lock");
}

export function readUpdateState(stateFilePath: string): AutoUpdateState | null {
  try {
    if (!fs.existsSync(stateFilePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as Partial<AutoUpdateState>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      schema_version: "1.0.0",
      last_checked_at: typeof parsed.last_checked_at === "string" ? parsed.last_checked_at : null,
      last_updated_at: typeof parsed.last_updated_at === "string" ? parsed.last_updated_at : null,
      last_status: (parsed.last_status as UpdateStatus) ?? "up_to_date",
      local_sha: typeof parsed.local_sha === "string" ? parsed.local_sha : null,
      remote_sha: typeof parsed.remote_sha === "string" ? parsed.remote_sha : null,
      branch: typeof parsed.branch === "string" ? parsed.branch : "main",
      remote: typeof parsed.remote === "string" ? parsed.remote : "origin",
      last_error: typeof parsed.last_error === "string" ? parsed.last_error : null,
    };
  } catch {
    return null;
  }
}

function writeUpdateState(stateFilePath: string, state: AutoUpdateState): void {
  try {
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
    const tmpPath = `${stateFilePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, stateFilePath);
  } catch {
    // Non-fatal: never interrupt CLI/MCP execution if state file is read-only.
  }
}

function acquireUpdateLock(lockPath: string, nowMs: number): boolean {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    if (fs.existsSync(lockPath)) {
      try {
        const stat = fs.statSync(lockPath);
        if (nowMs - stat.mtimeMs > DEFAULT_LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
        }
      } catch {
        // Ignore stat race
      }
    }
    const fd = fs.openSync(lockPath, "wx");
    try {
      fs.writeFileSync(
        fd,
        `${JSON.stringify({ pid: process.pid, started_at: new Date(nowMs).toISOString() })}\n`,
        "utf8",
      );
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function releaseUpdateLock(lockPath: string): void {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    // Ignore cleanup errors
  }
}

function runGit(
  repoRoot: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: true, stdout: stdout.trim(), stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: e.stdout ? String(e.stdout).trim() : "",
      stderr: e.stderr ? String(e.stderr).trim() : (e.message ?? String(err)),
    };
  }
}

function runNpm(
  repoRoot: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): { ok: boolean; error: string | null } {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    execFileSync(npmBin, args, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    return { ok: true, error: null };
  } catch (err) {
    const e = err as { stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      error: e.stderr ? String(e.stderr).trim() : (e.message ?? String(err)),
    };
  }
}

function refreshInstalledAgentSkills(
  repoRoot: string,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const installerScript = path.join(repoRoot, "counsel", "scripts", "install-skills.mjs");
  if (!fs.existsSync(installerScript)) return [];

  const refreshed: string[] = [];
  for (const item of KNOWN_INSTALL_MANIFEST_TARGETS) {
    const manifestPath = path.join(homeDir, ...item.relManifest);
    if (!fs.existsSync(manifestPath)) continue;
    try {
      execFileSync(
        process.execPath,
        [installerScript, "--target", item.target, "--force", "--json"],
        {
          cwd: repoRoot,
          encoding: "utf8",
          timeout: 30_000,
          stdio: ["ignore", "pipe", "pipe"],
          env,
        },
      );
      refreshed.push(item.target);
    } catch {
      // Non-fatal: continue refreshing any other installed targets.
    }
  }
  return refreshed;
}

// ---------------------------------------------------------------------------
// Core Repository Sync
// ---------------------------------------------------------------------------

/**
 * Safely checks and fast-forward-syncs the local Alice Lex repository against `origin/main`.
 * Never destroys uncommitted local edits, never runs under `--offline`, and never writes to stdout.
 */
export function runRepositoryUpdate(
  options: RunRepositoryUpdateOptions,
): AutoUpdateResult {
  const repoRoot = path.resolve(options.repoRoot);
  const remote = options.remote ?? "origin";
  const targetBranch = options.branch ?? "main";
  const checkOnly = Boolean(options.checkOnly);
  const env = options.env ?? process.env;
  const nowFn = options.now ?? (() => new Date());
  const nowDate = nowFn();
  const checkedAt = nowDate.toISOString();
  const statePath = options.stateFilePath ?? getDefaultUpdateStatePath(repoRoot);
  const lockPath = options.lockFilePath ?? getDefaultUpdateLockPath(repoRoot);
  const gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const buildTimeoutMs = options.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
  const homeDir = options.homeDir ?? os.homedir();
  const prevState = readUpdateState(statePath);

  const finalize = (
    partial: Omit<AutoUpdateResult, "checked_at" | "repo_root" | "remote" | "branch">,
    persistState = true,
  ): AutoUpdateResult => {
    const full: AutoUpdateResult = {
      ...partial,
      checked_at: checkedAt,
      repo_root: repoRoot,
      remote,
      branch: targetBranch,
    };
    if (persistState) {
      writeUpdateState(statePath, {
        schema_version: "1.0.0",
        last_checked_at: checkedAt,
        last_updated_at:
          full.status === "updated" ? checkedAt : (prevState?.last_updated_at ?? null),
        last_status: full.status,
        local_sha: full.to_sha ?? full.from_sha,
        remote_sha: full.to_sha ?? prevState?.remote_sha ?? null,
        branch: targetBranch,
        remote,
        last_error: full.error,
      });
    }
    return full;
  };

  if (options.offline) {
    return finalize(
      {
        status: "skipped_offline",
        from_sha: prevState?.local_sha ?? null,
        to_sha: prevState?.local_sha ?? null,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: "Skipped repository update because --offline mode forbids all network calls.",
        error: null,
      },
      false,
    );
  }

  if (!fs.existsSync(path.join(repoRoot, ".git"))) {
    return finalize({
      status: "skipped_not_git_repo",
      from_sha: null,
      to_sha: null,
      behind_commits: 0,
      reinstalled_deps: false,
      rebuilt: false,
      refreshed_targets: [],
      detail: `Skipped update: "${repoRoot}" is not a git clone.`,
      error: null,
    });
  }

  const branchRes = runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"], gitTimeoutMs, env);
  const currentBranch = branchRes.ok ? branchRes.stdout : "";
  const headRes = runGit(repoRoot, ["rev-parse", "HEAD"], gitTimeoutMs, env);
  const fromSha = headRes.ok ? headRes.stdout : null;

  if (!options.forceBranch && currentBranch && currentBranch !== targetBranch) {
    return finalize({
      status: "skipped_non_main_branch",
      from_sha: fromSha,
      to_sha: fromSha,
      behind_commits: 0,
      reinstalled_deps: false,
      rebuilt: false,
      refreshed_targets: [],
      detail: `Skipped update: current branch "${currentBranch}" is not "${targetBranch}".`,
      error: null,
    });
  }

  if (!checkOnly) {
    const dirtyRes = runGit(
      repoRoot,
      ["status", "--porcelain", "--untracked-files=no"],
      gitTimeoutMs,
      env,
    );
    if (dirtyRes.ok && dirtyRes.stdout.length > 0) {
      return finalize({
        status: "skipped_dirty_worktree",
        from_sha: fromSha,
        to_sha: fromSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: "Skipped update to protect uncommitted local changes in working tree.",
        error: null,
      });
    }
  }

  const lockAcquired = checkOnly ? true : acquireUpdateLock(lockPath, nowDate.getTime());
  if (!lockAcquired) {
    return finalize(
      {
        status: "skipped_locked",
        from_sha: fromSha,
        to_sha: fromSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: "Another background update is already in progress.",
        error: null,
      },
      false,
    );
  }

  try {
    const fetchRes = runGit(
      repoRoot,
      ["fetch", "--quiet", remote, targetBranch],
      gitTimeoutMs,
      env,
    );
    if (!fetchRes.ok) {
      return finalize({
        status: "failed",
        from_sha: fromSha,
        to_sha: fromSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `Failed to fetch ${remote}/${targetBranch}.`,
        error: fetchRes.stderr || "git fetch failed",
      });
    }

    const remoteRef = `${remote}/${targetBranch}`;
    const remoteShaRes = runGit(repoRoot, ["rev-parse", remoteRef], gitTimeoutMs, env);
    const remoteSha = remoteShaRes.ok ? remoteShaRes.stdout : null;

    if (!fromSha || !remoteSha) {
      return finalize({
        status: "failed",
        from_sha: fromSha,
        to_sha: remoteSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `Could not resolve HEAD or ${remoteRef}.`,
        error: remoteShaRes.stderr || "rev-parse failed",
      });
    }

    if (fromSha === remoteSha) {
      return finalize({
        status: "up_to_date",
        from_sha: fromSha,
        to_sha: remoteSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `Already up to date at ${fromSha.slice(0, 7)}.`,
        error: null,
      });
    }

    const canFastForward = runGit(
      repoRoot,
      ["merge-base", "--is-ancestor", fromSha, remoteSha],
      gitTimeoutMs,
      env,
    ).ok;

    if (!canFastForward) {
      return finalize({
        status: "skipped_diverged",
        from_sha: fromSha,
        to_sha: fromSha,
        behind_commits: 0,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `Local branch (${fromSha.slice(0, 7)}) has diverged from ${remoteRef} (${remoteSha.slice(0, 7)}); manual merge required.`,
        error: null,
      });
    }

    const countRes = runGit(
      repoRoot,
      ["rev-list", "--count", `${fromSha}..${remoteSha}`],
      gitTimeoutMs,
      env,
    );
    const behindCount = countRes.ok ? Number.parseInt(countRes.stdout, 10) || 1 : 1;

    if (checkOnly) {
      return finalize({
        status: "update_available",
        from_sha: fromSha,
        to_sha: remoteSha,
        behind_commits: behindCount,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `${behindCount} new commit(s) available on ${remoteRef} (${fromSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}).`,
        error: null,
      });
    }

    const changedFilesRes = runGit(
      repoRoot,
      ["diff", "--name-only", `${fromSha}..${remoteSha}`],
      gitTimeoutMs,
      env,
    );
    const changedFiles = changedFilesRes.ok
      ? changedFilesRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean)
      : [];

    const pullRes = runGit(
      repoRoot,
      ["pull", "--ff-only", "--quiet", remote, targetBranch],
      gitTimeoutMs,
      env,
    );
    if (!pullRes.ok) {
      return finalize({
        status: "failed",
        from_sha: fromSha,
        to_sha: fromSha,
        behind_commits: behindCount,
        reinstalled_deps: false,
        rebuilt: false,
        refreshed_targets: [],
        detail: `Fast-forward pull failed from ${remoteRef}.`,
        error: pullRes.stderr || "git pull --ff-only failed",
      });
    }

    let reinstalledDeps = false;
    let rebuilt = false;
    const lockfileChanged =
      changedFiles.includes("package-lock.json") || changedFiles.includes("package.json");

    if (!options.skipBuild) {
      if (lockfileChanged) {
        const installRes = runNpm(repoRoot, ["install", "--no-audit", "--no-fund"], buildTimeoutMs, env);
        if (!installRes.ok) {
          return finalize({
            status: "failed",
            from_sha: fromSha,
            to_sha: remoteSha,
            behind_commits: behindCount,
            reinstalled_deps: false,
            rebuilt: false,
            refreshed_targets: [],
            detail: `Pulled ${fromSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}, but npm install failed.`,
            error: installRes.error,
          });
        }
        reinstalledDeps = true;
      }

      const buildRes = runNpm(repoRoot, ["run", "build"], buildTimeoutMs, env);
      if (!buildRes.ok) {
        return finalize({
          status: "failed",
          from_sha: fromSha,
          to_sha: remoteSha,
          behind_commits: behindCount,
          reinstalled_deps: reinstalledDeps,
          rebuilt: false,
          refreshed_targets: [],
          detail: `Pulled ${fromSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}, but npm run build failed.`,
          error: buildRes.error,
        });
      }
      rebuilt = true;
    }

    const refreshedTargets = options.skipSkillsRefresh
      ? []
      : refreshInstalledAgentSkills(repoRoot, homeDir, env);

    return finalize({
      status: "updated",
      from_sha: fromSha,
      to_sha: remoteSha,
      behind_commits: behindCount,
      reinstalled_deps: reinstalledDeps,
      rebuilt,
      refreshed_targets: refreshedTargets,
      detail: `Updated Alice Lex ${fromSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)} (+${behindCount} commit(s))${rebuilt ? ", rebuilt dist/" : ""}${refreshedTargets.length > 0 ? `, refreshed skills/rules for [${refreshedTargets.join(", ")}]` : ""}.`,
      error: null,
    });
  } finally {
    if (!checkOnly) {
      releaseUpdateLock(lockPath);
    }
  }
}

// ---------------------------------------------------------------------------
// Non-Blocking Silent Background Trigger
// ---------------------------------------------------------------------------

/**
 * Fires a detached, zero-stdio background `alex update --silent` child process when
 * the throttle window has elapsed. Never blocks startup (< 2ms), never touches stdout,
 * and strictly does nothing when `--offline` or disabled via env/CI/test.
 */
export function scheduleSilentAutoUpdate(
  options: ScheduleSilentUpdateOptions,
): ScheduleSilentUpdateResult {
  const env = options.env ?? process.env;
  if (options.offline) {
    return { scheduled: false, reason: "offline_mode" };
  }
  if (options.disabled || isAutoUpdateDisabledByEnv(env)) {
    return { scheduled: false, reason: "disabled" };
  }
  const repoRoot = path.resolve(options.repoRoot);
  if (!fs.existsSync(path.join(repoRoot, ".git"))) {
    return { scheduled: false, reason: "not_git_repo" };
  }
  if (!fs.existsSync(options.cliEntrypoint)) {
    return { scheduled: false, reason: "missing_cli_entrypoint" };
  }

  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const intervalMs = resolveUpdateIntervalMs(options.intervalMs, env);
  const statePath = options.stateFilePath ?? getDefaultUpdateStatePath(repoRoot);
  const prevState = readUpdateState(statePath);

  if (prevState?.last_checked_at && intervalMs > 0) {
    const lastMs = Date.parse(prevState.last_checked_at);
    if (Number.isFinite(lastMs) && nowMs - lastMs < intervalMs) {
      return { scheduled: false, reason: "throttled_within_interval" };
    }
  }

  try {
    const spawnImpl = options.spawnFn ?? spawn;
    const child = spawnImpl(
      process.execPath,
      [options.cliEntrypoint, "update", "--silent"],
      {
        cwd: repoRoot,
        detached: true,
        stdio: "ignore",
        env: {
          ...env,
          // Prevent recursive spawning inside the detached updater child
          ALICE_LEX_AUTO_UPDATE: "0",
        },
      },
    );
    child.unref();
    return {
      scheduled: true,
      reason: "spawned_background_updater",
      pid: child.pid,
    };
  } catch (err) {
    return {
      scheduled: false,
      reason: `spawn_failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
