import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getDefaultUpdateStatePath,
  readUpdateState,
  runRepositoryUpdate,
  scheduleSilentAutoUpdate,
} from "../src/ops/auto-updater.js";
import { parseCliArgs } from "../src/cli.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function setupLocalGitOriginAndClone(tmpRoot: string): {
  originDir: string;
  authorDir: string;
  cloneDir: string;
  initialSha: string;
} {
  const originDir = path.join(tmpRoot, "origin.git");
  const authorDir = path.join(tmpRoot, "author");
  const cloneDir = path.join(tmpRoot, "clone");

  fs.mkdirSync(originDir, { recursive: true });
  git(originDir, ["init", "--bare", "-b", "main"]);

  fs.mkdirSync(authorDir, { recursive: true });
  git(authorDir, ["init", "-b", "main"]);
  git(authorDir, ["config", "user.name", "Test Author"]);
  git(authorDir, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(authorDir, "VERSION.txt"), "v1\n", "utf8");
  git(authorDir, ["add", "."]);
  git(authorDir, ["commit", "-m", "init v1"]);
  git(authorDir, ["remote", "add", "origin", originDir]);
  git(authorDir, ["push", "-u", "origin", "main"]);
  const initialSha = git(authorDir, ["rev-parse", "HEAD"]);

  git(tmpRoot, ["clone", "--branch", "main", originDir, cloneDir]);
  git(cloneDir, ["config", "user.name", "Clone User"]);
  git(cloneDir, ["config", "user.email", "clone@example.com"]);

  return { originDir, authorDir, cloneDir, initialSha };
}

test("1. runRepositoryUpdate checks and fast-forward syncs against local git remote cleanly", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alice-updater-"));
  try {
    const { authorDir, cloneDir, initialSha } = setupLocalGitOriginAndClone(tmpRoot);

    // 1a. Already up to date
    const upToDate = runRepositoryUpdate({
      repoRoot: cloneDir,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(upToDate.status, "up_to_date");
    assert.equal(upToDate.from_sha, initialSha);
    assert.equal(upToDate.to_sha, initialSha);

    // Push a new commit to origin/main
    fs.writeFileSync(path.join(authorDir, "VERSION.txt"), "v2\n", "utf8");
    git(authorDir, ["add", "."]);
    git(authorDir, ["commit", "-m", "release v2"]);
    git(authorDir, ["push", "origin", "main"]);
    const v2Sha = git(authorDir, ["rev-parse", "HEAD"]);

    // 1b. --check reports update_available without modifying working tree
    const checkRes = runRepositoryUpdate({
      repoRoot: cloneDir,
      checkOnly: true,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(checkRes.status, "update_available");
    assert.equal(checkRes.behind_commits, 1);
    assert.equal(checkRes.from_sha, initialSha);
    assert.equal(checkRes.to_sha, v2Sha);
    assert.equal(fs.readFileSync(path.join(cloneDir, "VERSION.txt"), "utf8"), "v1\n");

    // 1c. Real fast-forward update pulls v2 cleanly and persists update-state.json
    const updated = runRepositoryUpdate({
      repoRoot: cloneDir,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(updated.status, "updated");
    assert.equal(updated.from_sha, initialSha);
    assert.equal(updated.to_sha, v2Sha);
    assert.equal(updated.behind_commits, 1);
    assert.equal(fs.readFileSync(path.join(cloneDir, "VERSION.txt"), "utf8"), "v2\n");

    const state = readUpdateState(getDefaultUpdateStatePath(cloneDir));
    assert.ok(state);
    assert.equal(state.last_status, "updated");
    assert.equal(state.local_sha, v2Sha);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("2. runRepositoryUpdate refuses to overwrite dirty worktrees, non-main branches, diverged histories, or --offline mode", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alice-updater-guard-"));
  try {
    const { authorDir, cloneDir } = setupLocalGitOriginAndClone(tmpRoot);

    // Offline guard
    const offlineRes = runRepositoryUpdate({
      repoRoot: cloneDir,
      offline: true,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(offlineRes.status, "skipped_offline");

    // Dirty worktree guard
    fs.writeFileSync(path.join(cloneDir, "VERSION.txt"), "local-edit\n", "utf8");
    const dirtyRes = runRepositoryUpdate({
      repoRoot: cloneDir,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(dirtyRes.status, "skipped_dirty_worktree");
    assert.equal(
      fs.readFileSync(path.join(cloneDir, "VERSION.txt"), "utf8"),
      "local-edit\n",
    );

    // Restore clean tree, then diverge history
    git(cloneDir, ["checkout", "--", "VERSION.txt"]);
    fs.writeFileSync(path.join(cloneDir, "LOCAL.txt"), "local-only\n", "utf8");
    git(cloneDir, ["add", "."]);
    git(cloneDir, ["commit", "-m", "local diverge"]);

    fs.writeFileSync(path.join(authorDir, "REMOTE.txt"), "remote-only\n", "utf8");
    git(authorDir, ["add", "."]);
    git(authorDir, ["commit", "-m", "remote diverge"]);
    git(authorDir, ["push", "origin", "main"]);

    const divergedRes = runRepositoryUpdate({
      repoRoot: cloneDir,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(divergedRes.status, "skipped_diverged");

    // Non-main branch guard
    git(cloneDir, ["checkout", "-b", "feature/custom"]);
    const nonMainRes = runRepositoryUpdate({
      repoRoot: cloneDir,
      skipBuild: true,
      skipSkillsRefresh: true,
    });
    assert.equal(nonMainRes.status, "skipped_non_main_branch");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("3. scheduleSilentAutoUpdate enforces throttle window, --offline, env opt-out, and spawns detached silent child", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alice-updater-sched-"));
  try {
    const { cloneDir } = setupLocalGitOriginAndClone(tmpRoot);
    const fakeCli = path.join(cloneDir, "cli.js");
    fs.writeFileSync(fakeCli, "// dummy\n", "utf8");
    const statePath = getDefaultUpdateStatePath(cloneDir);

    let spawnCount = 0;
    let unrefCalled = false;
    let capturedArgs: string[] = [];
    let capturedChildEnv: NodeJS.ProcessEnv | undefined;

    const mockSpawn = ((
      _cmd: string,
      args: readonly string[],
      opts: { env?: NodeJS.ProcessEnv },
    ) => {
      spawnCount += 1;
      capturedArgs = [...args];
      capturedChildEnv = opts.env;
      return {
        pid: 424242,
        unref: () => {
          unrefCalled = true;
        },
      };
    }) as unknown as typeof import("node:child_process").spawn;

    // Offline -> never spawns
    assert.equal(
      scheduleSilentAutoUpdate({
        repoRoot: cloneDir,
        cliEntrypoint: fakeCli,
        offline: true,
        env: {},
        spawnFn: mockSpawn,
      }).scheduled,
      false,
    );

    // Env opt-out -> never spawns
    assert.equal(
      scheduleSilentAutoUpdate({
        repoRoot: cloneDir,
        cliEntrypoint: fakeCli,
        env: { ALICE_LEX_AUTO_UPDATE: "0" },
        spawnFn: mockSpawn,
      }).scheduled,
      false,
    );

    // Eligible first check -> spawns detached silent child with anti-recursion env
    const t0 = new Date("2026-12-20T10:00:00Z");
    const scheduled = scheduleSilentAutoUpdate({
      repoRoot: cloneDir,
      cliEntrypoint: fakeCli,
      intervalMs: 6 * 60 * 60 * 1000,
      stateFilePath: statePath,
      now: () => t0,
      env: {},
      spawnFn: mockSpawn,
    });
    assert.equal(scheduled.scheduled, true);
    assert.equal(scheduled.pid, 424242);
    assert.equal(spawnCount, 1);
    assert.equal(unrefCalled, true);
    assert.deepEqual(capturedArgs, [fakeCli, "update", "--silent"]);
    assert.equal(capturedChildEnv?.ALICE_LEX_AUTO_UPDATE, "0");

    // Recent state inside 6h throttle window -> skipped cleanly
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        schema_version: "1.0.0",
        last_checked_at: "2026-12-20T10:00:00Z",
        last_updated_at: null,
        last_status: "up_to_date",
        local_sha: "abc",
        remote_sha: "abc",
        branch: "main",
        remote: "origin",
        last_error: null,
      }),
      "utf8",
    );
    const throttled = scheduleSilentAutoUpdate({
      repoRoot: cloneDir,
      cliEntrypoint: fakeCli,
      intervalMs: 6 * 60 * 60 * 1000,
      stateFilePath: statePath,
      now: () => new Date("2026-12-20T12:00:00Z"),
      env: {},
      spawnFn: mockSpawn,
    });
    assert.equal(throttled.scheduled, false);
    assert.equal(throttled.reason, "throttled_within_interval");
    assert.equal(spawnCount, 1);

    // CLI argument parsing enforces --offline rejection on `alex update`
    assert.throws(() => parseCliArgs(["update", "--offline"]), /--offline/);
    const parsedUpdate = parseCliArgs(["update", "--check", "--json"]);
    assert.equal(parsedUpdate.command, "update");
    assert.equal(parsedUpdate.checkOnly, true);
    assert.equal(parsedUpdate.json, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
