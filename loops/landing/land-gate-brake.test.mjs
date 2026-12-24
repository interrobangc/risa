// ./land.sh's CI gate, its dev brake and its refusals before the CI wait (land-gate.test.mjs
// has the rest of the gate): the shared helpers are test-support/land-gate-fixture.mjs's.
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2241).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";

import { brakeNotice } from "../../ci/brake-notice.mjs";
import { createNotice } from "../attention/door.ts";
import {
  GATE_LANDING,
  TEST,
  failing,
  failed,
  out,
  useGateRepos,
} from "../test-support/land-gate-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";

const gate = useGateRepos();

describe.concurrent("landing/land.sh's CI gate", GATE_LANDING, () => {
  // One landing per test (RISA-1204): the three in one test took 10 s on an idle
  // machine, half the 20 s limit, and timed out under a loaded run.
  describe("a dev brake", () => {
    const brake = { jobs: [], tests: [failing], files: [] };
    const fixture = (g) => ({ ...g.on(g.verdict("brake", { failed, brake })), devFails: [failing] });

    it("refuses naming its item", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await g.land(fixture(g));
      expect(r.status).toBe(1);
      expect(out(r)).toContain(`${TEST}: fails (B-77)`);
      expect(g.merged()).toBe(false);
    });

    it("refuses --fixes with another item", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await g.land(fixture(g), ["--fixes", "B-8"]);
      expect(r.status).toBe(1);
      expect(g.merged()).toBe(false);
    });

    it("lands with --fixes naming its item", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await g.land(fixture(g), ["--fixes", "B-77"]);
      expect(r.status, out(r)).toBe(0);
      expect(g.merged()).toBe(true);
    });
  });

  // RISA-1588: what land can see at the start refuses before CI is waited on or asked.
  describe("refusals before the CI wait", () => {
    const calls = (g) => join(g.root, "ci-calls.log");
    const asked = (g) => (existsSync(calls(g)) ? readFileSync(calls(g), "utf8").trim() : "");
    const logged = (g) => {
      writeFileSync(
        join(g.root, "gh-ci-log.mjs"),
        `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls(g))}, process.argv.slice(2).join(" ") + "\\n");\nawait import("./gh-ci.mjs");\n`,
      );
      return { GH_CI: join(g.root, "gh-ci-log.mjs") };
    };
    // The branch and dev each add docs/a.md: Markdown isn't shared, so dev-brought's
    // verdict goes ahead, and only the merge sees the conflict.
    const onBranch = (g) => {
      g.onBranch({ "docs/a.md": "the branch's\n" }, "docs on the branch");
      g.worktree();
    };
    const devMoves = (g) => {
      g.commit({ "docs/a.md": "dev's\n" }, "docs on dev");
      g.git("push", "-q", "origin", "dev");
    };

    it("a branch over its doc budget, with no verdict yet: CI is never asked", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      const raw = JSON.parse(readFileSync(g.config, "utf8"));
      raw.hooks.docBudget = "sh -c 'exit 1'";
      writeFileSync(join(g.root, "budget.json"), JSON.stringify(raw));
      for (const rel of [raw.paths.tierData, raw.paths.checkPlanRules]) {
        mkdirSync(dirname(join(g.root, rel)), { recursive: true });
        cpSync(join(dirname(g.config), rel), join(g.root, rel));
      }
      const r = await g.land({ requested: g.verdict("green") }, [], {
        ...logged(g),
        RISA_CONFIG: join(g.root, "budget.json"),
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("grows a doc that is over its budget");
      // The exit trap's queue_leave is defined before this early refusal (RISA-1682).
      expect(r.stderr).not.toContain("command not found");
      expect(asked(g)).toBe("");
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(g.merged()).toBe(false);
    });

    it("a moved trunk whose merge conflicts, with no verdict yet: CI is never asked", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      onBranch(g);
      devMoves(g);
      const r = await g.land({ requested: g.verdict("green") }, [], logged(g));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(the merge with (origin\/)?dev conflicts\): run `.+ sync --force`/,
      );
      // On the PR path a synced tip must reach the PR and its review, or the next
      // land refuses on a stale PR head (RISA-1600).
      expect(r.stderr).toMatch(
        /sync --force` in .+, then `.+ pr throwaway-x` .+`.+ review throwaway-x --wait`/,
      );
      expect(asked(g)).toBe("");
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(g.merged()).toBe(false);
    });

    // RISA-2804: the conflict's line hid a live brake, which the `sync --force` it asked
    // for then hit. The brake's line wins, read from its notice: still no GitHub call.
    it("a moved trunk whose merge conflicts, with a live dev brake: the brake's line, CI never asked", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      onBranch(g);
      devMoves(g);
      const failure = { key: "k1", job: "unit", file: "web/x.test.ts", name: "fails" };
      createNotice(join(g.root, "notices"), {
        text: brakeNotice("B-9", failure),
        session: "ci",
        minutes: 60,
      });
      const r = await g.land({ requested: g.verdict("green") }, [], logged(g));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(a dev-brake notice is live: dev brake B-9/,
      );
      expect(r.stderr).not.toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(asked(g)).toBe("");
      expect(g.merged()).toBe(false);
    });

    // RISA-1685: a known dev brake refused an unsynced landing only after its run; it
    // refuses before CI is asked now, and the only GitHub reads are dev's brake state.
    // The branch's own code change needs the merge's typecheck: a stub pnpm passes it.
    const devCodeMoves = (g) => {
      g.worktree();
      g.commit({ "web/dev.ts": "d" }, "code on dev");
      g.git("push", "-q", "origin", "dev");
      writeFileSync(join(g.root, "bin", "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
      chmodSync(join(g.root, "bin", "pnpm"), 0o755);
      return g.git("rev-parse", "dev");
    };
    const unsyncedEnv = (g) => ({
      ...logged(g),
      RISA_LEASE_ROOT: join(g.root, "leases"),
      RISA_LEASE_POLL: "0.1",
      RISA_LOAD_GATE: "off",
      RISA_LAND_WATCH: "off",
    });

    it("a moved trunk with dev braked, with no verdict yet: CI is never asked", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      const dev = devCodeMoves(g);
      const braked = { ...g.on(g.verdict("brake", { commit: dev }), dev), requested: g.verdict("green") };
      const r = await g.land(braked, [], unsyncedEnv(g));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        new RegExp(
          `has moved since prd/throwaway-x last synced \\(CI reads a brake on dev's tip ${dev.slice(0, 8)}\\)`,
        ),
      );
      expect(asked(g)).not.toContain(g.tip);
      expect(asked(g)).not.toContain("--branch");
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(g.merged()).toBe(false);
    });

    it("a moved trunk with no dev brake asks CI and lands unsynced, as before", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      devCodeMoves(g);
      const r = await g.land({ requested: g.verdict("green") }, [], unsyncedEnv(g));
      expect(r.status, out(r)).toBe(0);
      expect(asked(g)).toContain(`--commit ${g.tip}`);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });

    // RISA-1628: a skip-merge sync took dev's quarantine list as its own commit, and dev
    // then edits it again. merge-tree stops on it, but sync takes dev's copy there, so
    // land, as sync and pr, calls it no conflict: it syncs, and CI tests the synced tip.
    const QUARANTINED = "web/flaky.test.ts\tflaky one\tB-5\n";
    const takenList = (g, more = {}, devMore = { "web/dev.ts": "d" }) => {
      const list = `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`;
      g.commit({ "quarantine.txt": list }, "quarantine on dev");
      g.onBranch({ "quarantine.txt": list, ...more }, "take dev's CI lists");
      g.git("push", "-q", "origin", "prd/throwaway-x");
      g.worktree();
      const edited = `${QUARANTINED}web/other.test.ts\tanother renamed\tB-7\n`;
      g.commit({ "quarantine.txt": edited, ...devMore }, "dev edits the list");
      g.git("push", "-q", "origin", "dev");
    };
    const conflicts = (g) =>
      spawnSync("git", ["-C", g.repo, "merge-tree", "--write-tree", "dev", "prd/throwaway-x"]).status;

    it("a moved trunk whose only conflict is a CI list the branch took syncs, not refuses", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      takenList(g);
      expect(conflicts(g)).toBe(1);
      const r = await g.land({ requested: g.verdict("green", { commit: "" }) }, [], {
        ...logged(g),
        PR_HEAD_REMOTE: "1",
      });
      expect(r.status, out(r)).toBe(0);
      expect(out(r)).not.toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(r.stdout).toContain("dev changed CI lists prd/throwaway-x took from it (quarantine.txt)");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(g.git("show", "prd/throwaway-x:quarantine.txt")).toBe(g.git("show", "dev:quarantine.txt"));
    });

    // RISA-1631: dev's only change since the branch last merged it is the list the
    // branch took. trunk-drift.ts leaves CI lists out, so land saw no drift and the
    // landing's own merge stopped on the list; it syncs first now.
    it("a trunk whose only change is a CI list the branch took syncs before the merge", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      takenList(g, {}, {});
      expect(conflicts(g)).toBe(1);
      const r = await g.land({ requested: g.verdict("green", { commit: "" }) }, [], {
        ...logged(g),
        PR_HEAD_REMOTE: "1",
      });
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("dev changed CI lists prd/throwaway-x took from it (quarantine.txt)");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(g.git("show", "prd/throwaway-x:quarantine.txt")).toBe(g.git("show", "dev:quarantine.txt"));
      expect(r.stdout).toContain("Landed prd/throwaway-x");
    });

    it("a trunk whose only change is a CI list the branch never touched lands with no sync", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      g.worktree();
      g.commit({ "quarantine.txt": QUARANTINED }, "quarantine on dev");
      g.git("push", "-q", "origin", "dev");
      const r = await g.land({ requested: g.verdict("green") }, [], logged(g));
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).not.toContain("land syncs");
      expect(g.git("rev-parse", "prd/throwaway-x")).toBe(g.tip);
      expect(r.stdout).toContain("Landed prd/throwaway-x");
    });

    it("a taken CI list and another conflicting file still refuses", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      takenList(g, { "docs/a.md": "the branch's\n" });
      g.commit({ "docs/a.md": "dev's\n" }, "docs on dev");
      g.git("push", "-q", "origin", "dev");
      const r = await g.land({ requested: g.verdict("green") }, [], logged(g));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/the merge with (origin\/)?dev conflicts/);
      expect(asked(g)).toBe("");
      expect(g.merged()).toBe(false);
    });

    it("a trunk move under the gate whose merge conflicts stops the run and refuses", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      onBranch(g);
      const pending = join(g.root, "run-pending");
      const cancels = join(g.root, "cancels.log");
      writeFileSync(pending, "");
      g.fixture({ requested: g.verdict("green") });
      let log = "";
      const child = spawnGroup(
        "bash",
        ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"],
        {
          cwd: g.repo,
          env: g.env({
            PR_HEAD: g.tip,
            RISA_CI_POLL: "0",
            RISA_NOTICES_DIR: join(g.root, "notices"),
            RISA_LAND_WATCH: "1",
            GH_RUN_PENDING: pending,
            GH_CANCEL_LOG: cancels,
          }),
          onFinished: onTestFinished,
        },
      );
      child.stdout.on("data", (d) => (log += d));
      child.stderr.on("data", (d) => (log += d));
      const code = new Promise((done) => child.on("exit", done));
      const live = join(g.root, "fixture.json.902");
      await expect
        .poll(() => existsSync(live) && readFileSync(live, "utf8") === g.tip, { timeout: scaledWait(30_000) })
        .toBe(true);
      // Pushed from a clone, so only land's watcher fetches origin/dev (RISA-1509).
      const other = join(g.root, "other");
      execFileSync("git", ["clone", "-q", "-b", "dev", join(g.root, "origin.git"), other]);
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
      g.git("fetch", "-q", "--no-write-fetch-head", join(g.root, "origin.git"), `dev:${moved}`);
      g.git("merge", "-q", "--ff-only", moved);
      expect(await code, log).not.toBe(0);
      expect(log).toContain("moved under the gate (the merge with");
      expect(log).toMatch(/last synced \(the merge with (origin\/)?dev conflicts\)/);
      expect(readFileSync(cancels, "utf8").trim()).toBe("902");
      expect(g.merged()).toBe(false);
    });
  });
});
