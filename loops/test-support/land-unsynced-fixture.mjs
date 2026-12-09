// The unsynced-tip landing's tests (land-unsynced*.test.mjs) share this: the
// throwaway repo is land-fixture.mjs's; these are the helpers over it, and each
// test's stub pnpm. Split by theme so a slice check that names one file runs less
// (RISA-1587): land-unsynced (the landing), -sync (land's and prd.sh's syncs),
// -brake (CI verdicts and dev brakes) and -worktree (the worktree's state).
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { beforeEach, expect, vi } from "vitest";

import { sharedNames } from "../config.mjs";
import { BASE, scaledWait } from "../test-limits.mjs";
import { root, repo, git, commit, landWith, branch, GH_CI, useLandRepo } from "../land-fixture.mjs";

/** Call once at the top of a test file, as useLandRepo. */
export function useUnsyncedRepo() {
  useLandRepo();
  // Each test runs land.sh once or more (dozens of node and git starts, ~5 s at a
  // load of 25, no wait among them), synchronously: no inner wait to scale, so the
  // limits follow the load as this file starts, not only as the run did (RISA-994).
  // Twice the base: Vitest fixes a test's limit as the file is collected, but a
  // landing (a CI gate, a worktree typecheck in a lease and blame's narrowed run:
  // ~35 node and ~100 git starts, 6-12 s idle) slows with the load the run builds
  // after that, which the load read then (a 1-minute average, lagging) misses. A
  // full run took the CI-verdict landing from 7.6 s alone to 23.2 s on the idle
  // 20 s (RISA-1219). A synchronous test can't be cut short by its limit anyway:
  // spawnSync holds the worker, and Vitest only compares the time it took.
  vi.setConfig({
    testTimeout: scaledWait(2 * BASE.testTimeout),
    hookTimeout: scaledWait(BASE.hookTimeout),
  });

  beforeEach(() => {
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\nbin/risa\n");
    writeFileSync(
      join(root, "bin", "pnpm"),
      `#!/usr/bin/env bash
echo "$1" >> "$PNPM_LOG"
if [[ $1 == typecheck ]]; then
  [[ -z "\${PNPM_ON_TYPECHECK:-}" ]] || eval "$PNPM_ON_TYPECHECK"
  [[ -z "\${PNPM_HANG:-}" ]] || { touch "$PNPM_HANG"; sleep 30; }
  [[ -z "\${PNPM_FAIL:-}" ]] || { echo "a type error" >&2; exit 2; }
fi
if [[ $1 == lint && -n "\${PNPM_LINT_FAIL:-}" ]]; then echo "a lint error" >&2; exit 1; fi
exit 0
`,
    );
    chmodSync(join(root, "bin", "pnpm"), 0o755);
    // land's sync runs the launcher (bin/risa); the checkout gets the repo's when it has none.
    if (!existsSync(join(repo, "bin", "risa"))) {
      mkdirSync(join(repo, "bin"), { recursive: true });
      cpSync(join(import.meta.dirname, "..", "..", "bin", "risa"), join(repo, "bin", "risa"));
      chmodSync(join(repo, "bin", "risa"), 0o755);
    }
  });
}

export const OWN = "loops/own.sh";
export const wt = () => join(repo, ".loops", "throwaway-x");
export const inWt = (...a) =>
  execFileSync("git", ["-C", wt(), ...a], { encoding: "utf8", stdio: "pipe" }).trim();
export const steps = () =>
  existsSync(join(root, "pnpm.log")) ? readFileSync(join(root, "pnpm.log"), "utf8").trim().split("\n") : [];
export const env = () => ({
  GH_CI: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  RISA_CI_POLL: "0",
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LEASE_POLL: "1",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LOAD_GATE: "off",
  // No look at dev while the CI gate waits: its 1 s ticks cost a gated landing up to
  // a second, and only the test of a move under the gate needs it (it sets 1).
  RISA_LAND_WATCH: "off",
  PNPM_LOG: join(root, "pnpm.log"),
});
export const go = (extra = {}, ...args) =>
  landWith({ ...env(), ...extra }, "--no-review", "--by-user", ...args);
export const toDev = (files) => {
  commit(files, "dev work");
  git("push", "-q", "origin", "dev");
};
export const started = (files = { [OWN]: "own" }) => {
  branch(files);
  git("worktree", "add", "-q", wt(), "prd/throwaway-x");
};
export const atTip = () => {
  expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
  expect(inWt("status", "--porcelain")).toBe("");
  expect(
    existsSync(join(git("rev-parse", "--absolute-git-dir"), "worktrees", "throwaway-x", "MERGE_HEAD")),
  ).toBe(false);
};
// A merge a killed landing left: its marker names a pid that isn't running.
export const leftover = () => {
  const tip = inWt("rev-parse", "HEAD");
  const dev = git("rev-parse", "dev");
  inWt("merge", "--no-commit", "--no-ff", "-q", dev);
  writeFileSync(
    join(inWt("rev-parse", "--absolute-git-dir"), sharedNames().unsyncedMerge),
    `${tip} ${dev} 999999\nnever\n`,
  );
};

export const syncIt = (/** @type {string[]} */ ...args) =>
  spawnSync("bash", [join(wt(), "loops/prd.sh"), "sync", ...args], {
    cwd: wt(),
    encoding: "utf8",
    env: { ...process.env, ...env() },
  });
