// landing/land.sh on an unsynced tip, the worktree's state: restored after a refusal or an
// interrupt, a merge a killed landing left, a lease, dirty or missing (test-support/land-unsynced-fixture.mjs).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sharedNames } from "./config/config.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { root, repo, git, commit, landWith, branch } from "./test-support/land-fixture.mjs";
import {
  OWN,
  wt,
  inWt,
  steps,
  env,
  go,
  toDev,
  started,
  atTip,
  leftover,
  syncIt,
  useUnsyncedRepo,
} from "./test-support/land-unsynced-fixture.mjs";

useUnsyncedRepo();

describe("landing/land.sh on an unsynced tip", () => {
  // RISA-1200: with the branch's worktree gone, the refusal names what to run from
  // the main checkout, never a command in the missing folder.
  describe("with no worktree, --local", () => {
    const refused = () => {
      const r = landWith({ ...env(), RISA_UNSYNCED: "off" }, "--local");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(
        "has moved since prd/throwaway-x last synced (RISA_UNSYNCED=off), and its worktree is gone",
      );
      expect(r.stderr).not.toContain(".loops/throwaway-x");
      expect(existsSync(wt())).toBe(false);
      return r.stderr;
    };

    it("names the main-checkout command that puts it back", () => {
      branch({ [OWN]: "own" });
      toDev({ "web/dev.ts": "d" });
      expect(refused()).toMatch(
        new RegExp(`from the main checkout, run \`cd ${repo} && .+ start throwaway-x\` to put it back`),
      );
    });

    it("points a Markdown tail past the last landing at rm", () => {
      branch({ [OWN]: "own" });
      git("merge", "-q", "--no-ff", "-m", "feat(throwaway-x): land", "prd/throwaway-x");
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "docs/after.md": "status" }, "docs(throwaway-x): after");
      git("checkout", "-q", "dev");
      toDev({ "web/dev.ts": "d" });
      expect(refused()).toMatch(
        new RegExp(
          `all it has past its last landing is Markdown, which rm lands: from the main checkout, run \`cd ${repo} && [^&\`]+ rm throwaway-x\``,
        ),
      );
    });
  });

  it("refuses a merge that conflicts and restores the worktree", () => {
    // No path is on both sides, so only the merge can see it: a directory on
    // one side and a file on the other.
    started({ "loops/thing/one.sh": "1" });
    toDev({ "loops/thing": "a file" });
    const r = go();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("conflicts");
    expect(steps()).toEqual([]);
    atTip();
  });

  it("lands nothing on a failing typecheck with no CI tier, and restores the worktree", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = go({ PNPM_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("doesn't typecheck");
    expect(r.stderr).toContain("pnpm prd sync");
    expect(r.stdout).not.toContain("It would push");
    atTip();
  });

  it("restores the worktree after an interrupt", async () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const hung = join(root, "hung");
    const child = spawn(
      "bash",
      ["loops/landing/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", "--no-review", "--by-user"],
      {
        cwd: repo,
        stdio: "ignore",
        env: {
          ...process.env,
          ...env(),
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          RISA_PR_THROWAWAY: "1",
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          PNPM_HANG: hung,
        },
      },
    );
    const gone = new Promise((done) => child.on("exit", done));
    await expect.poll(() => existsSync(hung), { timeout: scaledWait(15_000) }).toBe(true);
    child.kill("SIGTERM");
    await gone;
    await expect
      .poll(() => existsSync(join(inWt("rev-parse", "--absolute-git-dir"), sharedNames().unsyncedMerge)), {
        timeout: scaledWait(5_000),
      })
      .toBe(false);
    atTip();
  });

  // RISA-1513: the restore after the typecheck reset the worktree hard, wiping
  // edits made there while it ran.
  it("keeps an edit made in the worktree during the typecheck, and undoes the merge", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = go({ PNPM_FAIL: "1", PNPM_ON_TYPECHECK: `echo edited > ${JSON.stringify(join(wt(), OWN))}` });
    expect(r.status).not.toBe(0);
    expect(readFileSync(join(wt(), OWN), "utf8")).toBe("edited\n");
    expect(inWt("diff", "--name-only")).toBe(OWN);
    expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
    expect(existsSync(join(wt(), "web/dev.ts"))).toBe(false);
    expect(existsSync(join(inWt("rev-parse", "--absolute-git-dir"), "MERGE_HEAD"))).toBe(false);
  });

  it("saves and names an edit to a file the merge brought, when it can't be put back", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const r = go({
      PNPM_FAIL: "1",
      PNPM_ON_TYPECHECK: `echo edited > ${JSON.stringify(join(wt(), "web/dev.ts"))}`,
    });
    expect(r.status).not.toBe(0);
    const said = /couldn't be put back \(web\/dev\.ts\): saved in (\S+\.patch)/.exec(r.stderr);
    expect(said, r.stderr).not.toBeNull();
    expect(readFileSync(said?.[1] ?? "", "utf8")).toContain("+edited");
    atTip();
  });

  it("aborts a leftover marked merge at the next land", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    leftover();
    const r = go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("aborted a temporary merge");
    atTip();
  });

  it("aborts a leftover marked merge at the next sync", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    leftover();
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("aborted a temporary merge");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
  });

  it("leaves a merge that isn't the marked one alone", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    leftover();
    const marker = join(inWt("rev-parse", "--absolute-git-dir"), sharedNames().unsyncedMerge);
    writeFileSync(marker, `${"0".repeat(40)} ${"1".repeat(40)} 999999\nnever\n`);
    const r = go();
    expect(r.stderr).toContain("isn't the landing's temporary one");
    expect(r.status).not.toBe(0);
    expect(existsSync(join(inWt("rev-parse", "--absolute-git-dir"), "MERGE_HEAD"))).toBe(true);
  });

  it("refuses a worktree holding a browser lease", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const lease = join(root, "leases", "browser", "1");
    mkdirSync(lease, { recursive: true });
    writeFileSync(
      join(lease, "name"),
      `kind=browser\nworktree=throwaway-x\ncheck=x\npid=${process.pid}\ncmd=\nstarted=${Math.floor(Date.now() / 1000)}\n`,
    );
    const r = go();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("holds a check or browser lease");
    expect(steps()).toEqual([]);
    atTip();
  });

  it("refuses a dirty worktree and one that's missing", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    writeFileSync(join(wt(), "stray.txt"), "x");
    expect(go().stderr).toContain("uncommitted changes");
    rmSync(join(wt(), "stray.txt"));
    git("worktree", "remove", "--force", wt());
    const r = go();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("no worktree");
  });
});
