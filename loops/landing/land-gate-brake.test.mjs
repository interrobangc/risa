// ./land.sh's CI gate, its dev brake and its refusals before the CI wait (land-gate.test.mjs
// has the rest of the gate): the shared helpers are test-support/land-gate-fixture.mjs's.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { brakeNotice } from "../../ci/blame.mjs";
import { createNotice } from "../asks/notices.mjs";
import { root, repo, config, git, commit, usePreparedLandRepo } from "../test-support/land-fixture.mjs";
import {
  TEST,
  failing,
  failed,
  merged,
  out,
  gateHelpers,
  gateTip,
  prepareGateRepo,
} from "../test-support/land-gate-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";

usePreparedLandRepo(prepareGateRepo);

describe("landing/land.sh's CI gate", () => {
  let tip;
  const { verdict, land, on } = gateHelpers(() => tip);

  beforeEach(() => {
    tip = gateTip();
  });

  // One landing per test (RISA-1204): the three in one test took 10 s on an idle
  // machine, half the 20 s limit, and timed out under a loaded run.
  describe("a dev brake", () => {
    const brake = { jobs: [], tests: [failing], files: [] };
    const fixture = () => ({ ...on(verdict("brake", { failed, brake })), devFails: [failing] });

    it("refuses naming its item", () => {
      const r = land(fixture());
      expect(r.status).toBe(1);
      expect(out(r)).toContain(`${TEST}: fails (B-77)`);
      expect(merged()).toBe(false);
    });

    it("refuses --fixes with another item", () => {
      const r = land(fixture(), ["--fixes", "B-8"]);
      expect(r.status).toBe(1);
      expect(merged()).toBe(false);
    });

    it("lands with --fixes naming its item", () => {
      const r = land(fixture(), ["--fixes", "B-77"]);
      expect(r.status, out(r)).toBe(0);
      expect(merged()).toBe(true);
    });
  });

  // RISA-1588: what land can see at the start refuses before CI is waited on or asked.
  describe("refusals before the CI wait", () => {
    const calls = () => join(root, "ci-calls.log");
    const asked = () => (existsSync(calls()) ? readFileSync(calls(), "utf8").trim() : "");
    const logged = () => {
      writeFileSync(
        join(root, "gh-ci-log.mjs"),
        `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls())}, process.argv.slice(2).join(" ") + "\\n");\nawait import("./gh-ci.mjs");\n`,
      );
      return { GH_CI: join(root, "gh-ci-log.mjs") };
    };
    // The branch and dev each add docs/a.md: Markdown isn't shared, so dev-brought's
    // verdict goes ahead, and only the merge sees the conflict.
    const onBranch = () => {
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "docs/a.md": "the branch's\n" }, "docs on the branch");
      git("checkout", "-q", "dev");
      tip = git("rev-parse", "prd/throwaway-x");
      git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
    };
    const devMoves = () => {
      commit({ "docs/a.md": "dev's\n" }, "docs on dev");
      git("push", "-q", "origin", "dev");
    };

    it("a branch over its doc budget, with no verdict yet: CI is never asked", () => {
      const raw = JSON.parse(readFileSync(config, "utf8"));
      raw.hooks.docBudget = "sh -c 'exit 1'";
      writeFileSync(join(root, "budget.json"), JSON.stringify(raw));
      for (const rel of [raw.paths.tierData, raw.paths.checkPlanRules]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        cpSync(join(dirname(config), rel), join(root, rel));
      }
      const r = land({ requested: verdict("green") }, [], {
        ...logged(),
        RISA_CONFIG: join(root, "budget.json"),
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("grows a doc that is over its budget");
      // The exit trap's queue_leave is defined before this early refusal (RISA-1682).
      expect(r.stderr).not.toContain("command not found");
      expect(asked()).toBe("");
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(merged()).toBe(false);
    });

    it("a moved trunk whose merge conflicts, with no verdict yet: CI is never asked", () => {
      onBranch();
      devMoves();
      const r = land({ requested: verdict("green") }, [], logged());
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(the merge with (origin\/)?dev conflicts\): run `.+ sync --force`/,
      );
      // On the PR path a synced tip must reach the PR and its review, or the next
      // land refuses on a stale PR head (RISA-1600).
      expect(r.stderr).toMatch(
        /sync --force` in .+, then `.+ pr throwaway-x` .+`.+ review throwaway-x --wait`/,
      );
      expect(asked()).toBe("");
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(merged()).toBe(false);
    });

    // RISA-2804: the conflict's line hid a live brake, which the `sync --force` it asked
    // for then hit. The brake's line wins, read from its notice: still no GitHub call.
    it("a moved trunk whose merge conflicts, with a live dev brake: the brake's line, CI never asked", () => {
      onBranch();
      devMoves();
      const failure = { key: "k1", job: "unit", file: "web/x.test.ts", name: "fails" };
      createNotice(join(root, "notices"), { text: brakeNotice("B-9", failure), session: "ci", minutes: 60 });
      const r = land({ requested: verdict("green") }, [], logged());
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(a dev-brake notice is live: dev brake B-9/,
      );
      expect(r.stderr).not.toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(asked()).toBe("");
      expect(merged()).toBe(false);
    });

    // RISA-1685: a known dev brake refused an unsynced landing only after its run; it
    // refuses before CI is asked now, and the only GitHub reads are dev's brake state.
    // The branch's own code change needs the merge's typecheck: a stub pnpm passes it.
    const devCodeMoves = () => {
      git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
      commit({ "web/dev.ts": "d" }, "code on dev");
      git("push", "-q", "origin", "dev");
      writeFileSync(join(root, "bin", "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
      chmodSync(join(root, "bin", "pnpm"), 0o755);
      return git("rev-parse", "dev");
    };
    const unsyncedEnv = () => ({
      ...logged(),
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_LEASE_POLL: "0.1",
      RISA_LOAD_GATE: "off",
      RISA_LAND_WATCH: "off",
    });

    it("a moved trunk with dev braked, with no verdict yet: CI is never asked", () => {
      const dev = devCodeMoves();
      const braked = { ...on(verdict("brake", { commit: dev }), dev), requested: verdict("green") };
      const r = land(braked, [], unsyncedEnv());
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        new RegExp(
          `has moved since prd/throwaway-x last synced \\(CI reads a brake on dev's tip ${dev.slice(0, 8)}\\)`,
        ),
      );
      expect(asked()).not.toContain(tip);
      expect(asked()).not.toContain("--branch");
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(merged()).toBe(false);
    });

    it("a moved trunk with no dev brake asks CI and lands unsynced, as before", () => {
      devCodeMoves();
      const r = land({ requested: verdict("green") }, [], unsyncedEnv());
      expect(r.status, out(r)).toBe(0);
      expect(asked()).toContain(`--commit ${tip}`);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });

    // RISA-1628: a skip-merge sync took dev's quarantine list as its own commit, and dev
    // then edits it again. merge-tree stops on it, but sync takes dev's copy there, so
    // land, as sync and pr, calls it no conflict: it syncs, and CI tests the synced tip.
    const QUARANTINED = "web/flaky.test.ts\tflaky one\tB-5\n";
    const takenList = (more = {}, devMore = { "web/dev.ts": "d" }) => {
      const list = `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`;
      commit({ "quarantine.txt": list }, "quarantine on dev");
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "quarantine.txt": list, ...more }, "take dev's CI lists");
      git("checkout", "-q", "dev");
      tip = git("rev-parse", "prd/throwaway-x");
      git("push", "-q", "origin", "prd/throwaway-x");
      git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
      const edited = `${QUARANTINED}web/other.test.ts\tanother renamed\tB-7\n`;
      commit({ "quarantine.txt": edited, ...devMore }, "dev edits the list");
      git("push", "-q", "origin", "dev");
    };

    it("a moved trunk whose only conflict is a CI list the branch took syncs, not refuses", () => {
      takenList();
      expect(
        spawnSync("git", ["-C", repo, "merge-tree", "--write-tree", "dev", "prd/throwaway-x"]).status,
      ).toBe(1);
      const r = land({ requested: verdict("green", { commit: "" }) }, [], {
        ...logged(),
        PR_HEAD_REMOTE: "1",
      });
      expect(r.status, out(r)).toBe(0);
      expect(out(r)).not.toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(r.stdout).toContain("dev changed CI lists prd/throwaway-x took from it (quarantine.txt)");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(git("show", "prd/throwaway-x:quarantine.txt")).toBe(git("show", "dev:quarantine.txt"));
    });

    // RISA-1631: dev's only change since the branch last merged it is the list the
    // branch took. trunk_drift leaves CI lists out, so land saw no drift and the
    // landing's own merge stopped on the list; it syncs first now.
    it("a trunk whose only change is a CI list the branch took syncs before the merge", () => {
      takenList({}, {});
      expect(
        spawnSync("git", ["-C", repo, "merge-tree", "--write-tree", "dev", "prd/throwaway-x"]).status,
      ).toBe(1);
      const r = land({ requested: verdict("green", { commit: "" }) }, [], {
        ...logged(),
        PR_HEAD_REMOTE: "1",
      });
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("dev changed CI lists prd/throwaway-x took from it (quarantine.txt)");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(git("show", "prd/throwaway-x:quarantine.txt")).toBe(git("show", "dev:quarantine.txt"));
      expect(r.stdout).toContain("Landed prd/throwaway-x");
    });

    it("a trunk whose only change is a CI list the branch never touched lands with no sync", () => {
      git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
      commit({ "quarantine.txt": QUARANTINED }, "quarantine on dev");
      git("push", "-q", "origin", "dev");
      const r = land({ requested: verdict("green") }, [], logged());
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).not.toContain("land syncs");
      expect(git("rev-parse", "prd/throwaway-x")).toBe(tip);
      expect(r.stdout).toContain("Landed prd/throwaway-x");
    });

    it("a taken CI list and another conflicting file still refuses", () => {
      takenList({ "docs/a.md": "the branch's\n" });
      commit({ "docs/a.md": "dev's\n" }, "docs on dev");
      git("push", "-q", "origin", "dev");
      const r = land({ requested: verdict("green") }, [], logged());
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(asked()).toBe("");
      expect(merged()).toBe(false);
    });

    it("a trunk move under the gate whose merge conflicts stops the run and refuses", async () => {
      onBranch();
      const pending = join(root, "run-pending");
      const cancels = join(root, "cancels.log");
      writeFileSync(pending, "");
      writeFileSync(
        join(root, "fixture.json"),
        JSON.stringify({ byCommit: {}, requested: verdict("green") }),
      );
      let out = "";
      const child = spawnGroup(
        "bash",
        ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"],
        {
          cwd: repo,
          env: {
            ...process.env,
            PATH: `${join(root, "bin")}:${process.env.PATH}`,
            PR_HEAD: tip,
            GH_CI: join(root, "gh-ci.mjs"),
            GH_CI_FIXTURE: join(root, "fixture.json"),
            RISA_CI_POLL: "0",
            RISA_NOTICES_DIR: join(root, "notices"),
            RISA_LAND_WATCH: "1",
            GH_RUN_PENDING: pending,
            GH_CANCEL_LOG: cancels,
          },
        },
      );
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const code = new Promise((done) => child.on("exit", done));
      const live = join(root, "fixture.json.902");
      await expect
        .poll(() => existsSync(live) && readFileSync(live, "utf8") === tip, { timeout: scaledWait(30_000) })
        .toBe(true);
      // Pushed from a clone, so only land's watcher fetches origin/dev (RISA-1509).
      const other = join(root, "other");
      execFileSync("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
      mkdirSync(join(other, "docs"), { recursive: true });
      writeFileSync(join(other, "docs", "a.md"), "dev's\n");
      execFileSync("git", ["-C", other, "add", "-A"]);
      execFileSync("git", [
        "-C",
        other,
        "-c",
        "user.email=t@example.com",
        "-c",
        "user.name=T",
        "commit",
        "-qm",
        "moved",
      ]);
      execFileSync("git", ["-C", other, "push", "-q", "origin", "dev"]);
      const moved = "refs/test/moved";
      git("fetch", "-q", "--no-write-fetch-head", join(root, "origin.git"), `dev:${moved}`);
      git("merge", "-q", "--ff-only", moved);
      expect(await code, out).not.toBe(0);
      expect(out).toContain("moved under the gate (the merge with");
      expect(out).toMatch(/last synced \(the merge with (origin\/)?dev conflicts\)/);
      expect(readFileSync(cancels, "utf8").trim()).toBe("902");
      expect(merged()).toBe(false);
    });
  });
});
