// land.sh's CI gate (land.test.mjs has the rest): the throwaway repo is land-fixture.mjs's.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, config, git, commit, branch, GH_CI, usePreparedLandRepo } from "./land-fixture.mjs";
import { recordVerdict } from "./skeptics.mjs";
import { scaledWait } from "./test-limits.mjs";
import { spawnGroup } from "./test-temp.mjs";

const TEST = "web/x.test.ts";

// Every case's start, made once for the file: the stub runs, a test on dev, and the
// branch with its own change.
usePreparedLandRepo(() => {
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  commit({ [TEST]: "t" }, "a test");
  git("push", "-q", "origin", "dev");
  branch({ "web/b.ts": "2" });
});

describe("land.sh's CI gate", () => {
  const failing = { job: "unit", file: TEST, name: "fails" };
  const failed = { tests: [failing], files: [TEST], jobs: ["unit"], unnamedJobs: [] };
  const fileLog = () => join(root, "ci-file.log");
  const filed = () =>
    existsSync(fileLog())
      ? readFileSync(fileLog(), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  const merged = () =>
    spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", "prd/throwaway-x", "dev"]).status === 0;
  let tip;
  const verdict = (kind, over = {}) => ({
    version: 1,
    commit: tip,
    runId: "11",
    tier: "components",
    ranTier: "components",
    kind,
    flaky: [],
    brake: { jobs: [], tests: [], files: [] },
    failed: { tests: [], files: [], jobs: [] },
    ...over,
  });
  const land = (fixture, args = [], extra = {}) => {
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...fixture }));
    return spawnSync(
      "bash",
      [
        "loops/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t",
        ...(args.includes("--local") || args.includes("--no-review") ? [] : ["--no-review", "--by-user"]),
        ...args,
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: tip,
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          CI_FILE_LOG: fileLog(),
          RISA_CI_POLL: "0",
          RISA_NOTICES_DIR: join(root, "notices"),
          // No trunk watcher while the gate waits: its 1 s ticks outlast the stub's
          // answer, and only the watcher's own test below (RISA_LAND_WATCH=1) asks for it.
          RISA_LAND_WATCH: "off",
          ...extra,
        },
      },
    );
  };
  const on = (v, sha = tip) => ({ byCommit: { [sha]: [{ id: 11, tier: v.tier, verdict: v }] } });
  const out = (r) => r.stdout + r.stderr;

  beforeEach(() => {
    tip = git("rev-parse", "prd/throwaway-x");
  });

  it("green lands, and the report names the tier and the proposal", () => {
    const r = land(on(verdict("green")));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
    expect(r.stdout).toContain("tier components (proposed components: app code");
    expect(filed()).toEqual([]);
  });

  it("a flake in a file the branch didn't touch lands, and is filed only after the merge", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })));
    expect(r.status, out(r)).toBe(0);
    expect(filed()).toEqual([expect.objectContaining({ merged: true })]);
  });

  it("a filing that fails after the merge exits 5 with the retry, and the landing stands", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { CI_FILE_FAIL: "1" });
    expect(r.status).toBe(5);
    expect(merged()).toBe(true);
    expect(r.stderr).toContain("pnpm prd ci file prd/throwaway-x --base");
  });

  it("a local landing pushes the trunk and files its flakes with a push", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), ["--local"]);
    expect(r.status, out(r)).toBe(0);
    expect(filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(git("ls-remote", "origin", "refs/heads/dev").split("\t")[0]).toBe(git("rev-parse", "dev"));
  });

  it("a local landing whose push origin refuses files its flakes without pushing, and its retry says so", () => {
    const hook = join(root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, "#!/usr/bin/env bash\nexit 1\n");
    chmodSync(hook, 0o755);
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), ["--local"], { CI_FILE_FAIL: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(r.stderr).toMatch(/pnpm prd ci file prd\/throwaway-x --base \w+ --run 11 --no-push/);
  });

  it("a quarantine push refused after the merge finishes the landing, prints the retry and exits 5", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { CI_FILE_UNPUSHED: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(merged()).toBe(true);
    expect(filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(r.stdout).toContain("through PR #7");
    expect(out(r)).toContain("wasn't pushed");
    expect(r.stderr).toMatch(/Retry: pnpm prd ci file prd\/throwaway-x --base \w+ --run 11$/m);
  });

  it("a dev-sync failure's message carries the flake filing's retry", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { GH_BREAK_SYNC: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("dev-sync stopped");
    expect(r.stderr).toContain("pnpm prd land --resume prd/throwaway-x");
    expect(r.stderr).toMatch(
      /then files the flakes: `pnpm prd ci file prd\/throwaway-x --base \w+ --run 11`/,
    );
    expect(filed()).toEqual([]);
  });

  describe("pr.sh's tier", () => {
    const body = () => join(root, "pr-body.md");
    const pr = (...args) =>
      spawnSync("bash", ["loops/pr.sh", "throwaway-x", "-m", "feat(throwaway-x): t", ...args], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          RISA_PR_THROWAWAY: "1",
          GH_PR_BODY: body(),
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          PR_HEAD: tip,
        },
      });
    const fixture = (f) => writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...f }));

    it("puts the tier, the proposal and the tip's CI verdict in the PR body, not a local check", () => {
      fixture(on(verdict("green")));
      const r = pr();
      expect(r.status, out(r)).toBe(0);
      const text = readFileSync(body(), "utf8");
      expect(text).toContain("**Tier:** components (proposed components: app code");
      expect(text).toContain(`**CI:** verdict: green · components · ${tip.slice(0, 8)}`);
      expect(text).not.toContain("**Check:**");
    });

    it("says the landing will request a run when the tip has no verdict, and requests none", () => {
      fixture({});
      const r = pr();
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(), "utf8")).toContain(
        `**CI:** no components verdict for ${tip.slice(0, 8)}: the landing will request one`,
      );
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });

    it("refuses a tier below the proposal without --why, before anything is written", () => {
      const r = pr("--tier", "unit");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("below the proposal, components");
      expect(existsSync(body())).toBe(false);
    });

    it("names the reason in the body for a tier below the proposal", () => {
      const r = pr("--tier", "unit", "--why", "only a copy change");
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(), "utf8")).toMatch(
        /\*\*Tier:\*\* unit \(proposed components: .*\); below the proposal because: only a copy change/,
      );
    });
  });

  describe("ready.sh's proposal", () => {
    const ready = (fixture) => {
      writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...fixture }));
      return spawnSync("bash", ["loops/ready.sh", "throwaway-x"], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          PR_HEAD: tip,
        },
      });
    };
    beforeEach(() => git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x"));

    it("shows the proposal and the verdict it peeked at", () => {
      const r = ready(on(verdict("green")));
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("Proposed tier: **components** (app code");
      expect(r.stdout).toContain(`CI: verdict: green · components · ${tip.slice(0, 8)}`);
      expect(r.stdout).not.toContain("Check:");
    });

    it("says the landing will request a run, and requests none", () => {
      const r = ready({});
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain(
        `CI: no components verdict for ${tip.slice(0, 8)}: the landing will request one`,
      );
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });
  });

  it("a flake in a file the branch touched refuses, names it and files nothing", () => {
    const flaky = [{ job: "unit", file: "web/b.ts", name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })));
    expect(r.status).toBe(2);
    expect(out(r)).toContain("web/b.ts: wobbles");
    expect(merged()).toBe(false);
    expect(filed()).toEqual([]);
  });

  it("file lands when blame gives every failure to dev", () => {
    const r = land({ ...on(verdict("file", { failed })), devFails: [failing] });
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("file refuses naming the branch's failing tests", () => {
    const r = land(on(verdict("file", { failed })));
    expect(r.status).toBe(2);
    expect(out(r)).toContain(`${TEST}: fails`);
    expect(merged()).toBe(false);
  });

  it.each([
    ["infra", 4],
    ["something new", 5],
  ])("a %s verdict refuses with how to retry", (kind, code) => {
    const r = land(on(verdict(kind)));
    expect(r.status, out(r)).toBe(code);
    expect(out(r)).toContain("Retry: pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(merged()).toBe(false);
    expect(filed()).toEqual([]);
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

  it.each([
    ["infra", 4],
    ["something-new", 5],
  ])("%s refuses with how to retry", (kind, code) => {
    const r = land(on(verdict(kind)));
    expect(r.status).toBe(code);
    expect(out(r)).toContain("pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(merged()).toBe(false);
  });

  it("a narrowed verdict on the tip doesn't count: the gate requests the tier", () => {
    const narrowed = verdict("green", { narrowed: true, narrowedFiles: [TEST] });
    const r = land({ ...on(narrowed), requested: verdict("infra") });
    expect(out(r)).toContain("no components verdict");
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
  });

  it("requests the run when there's no verdict, and lands on its green", () => {
    const r = land({ requested: verdict("green") });
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("a tier below the proposal needs --why, and with it lands and prints the reason", () => {
    const low = on(verdict("green", { tier: "integration", ranTier: "integration" }));
    let r = land(low, ["--tier", "integration"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("below the proposal, components");
    expect(merged()).toBe(false);
    r = land(low, ["--tier", "integration", "--why", "only a server line moved"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("below the proposal because: only a server line moved");
  });

  it("--tier none over a real proposal is refused, even with a reason", () => {
    const r = land({}, ["--tier", "none", "--why", "trust me"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--force");
    expect(merged()).toBe(false);
  });

  it("a verdict for a lower tier than declared refuses", () => {
    const low = verdict("green", { tier: "full", ranTier: "integration" });
    const r = land({ ...on(low), requested: verdict("infra", { tier: "full", ranTier: "full" }) }, [
      "--tier",
      "full",
    ]);
    expect(out(r)).toContain("no full verdict");
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
  });

  it("a verdict for a higher tier than declared lands", () => {
    const r = land(on(verdict("green", { tier: "full", ranTier: "full" })));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("a tip with docs-only commits since its verdict lands", () => {
    const checked = tip;
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "docs/note.md": "n" }, "docs");
    git("checkout", "-q", "dev");
    tip = git("rev-parse", "prd/throwaway-x");
    const r = land(on(verdict("green", { commit: checked }), checked));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("a code commit since the verdict doesn't keep it", () => {
    const checked = tip;
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "3" }, "more");
    git("checkout", "-q", "dev");
    tip = git("rev-parse", "prd/throwaway-x");
    const r = land({ ...on(verdict("green", { commit: checked }), checked), requested: verdict("infra") });
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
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
        ["loops/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"],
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

  // RISA-1580: the limit comment, then Codex's 👀 on the same head (it reacts to a
  // push or an `@codex review` before it finds it has no credits).
  // RISA-2329: and on the code skeptic's go for the tip, which stands in for Codex.
  it("--no-review lands on a code go when Codex is out of credits, a newer 👀 or request apart", () => {
    recordVerdict(join(root, "skeptic"), {
      kind: "code",
      verdict: "go",
      why: "read the diff",
      topic: "throwaway-x",
      tip,
      round: 1,
    });
    const r = land(on(verdict("green")), ["--no-review"], {
      PR_COMMENTS: JSON.stringify([
        {
          author: { login: "chatgpt-codex-connector" },
          body: "You have reached your Codex usage limits for code reviews.",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
        { author: { login: "a-human" }, body: "@codex review", createdAt: "2026-01-01T00:01:00Z" },
      ]),
      PR_REACTIONS: JSON.stringify([
        {
          content: "EYES",
          createdAt: "2026-01-01T00:01:01Z",
          user: { login: "chatgpt-codex-connector[bot]" },
        },
      ]),
      RISA_SKEPTIC_DIR: join(root, "skeptic"),
    });
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
    expect(r.stdout).toContain("codex: out of credits");
    const [file] = readdirSync(join(repo, "to-test"));
    expect(readFileSync(join(repo, "to-test", file), "utf8")).toContain(
      "`--no-review`: Codex is out of credits; code review: go on " + tip.slice(0, 7),
    );
  });

  it("--recheck is gone, and says what replaced it", () => {
    const r = land({}, ["--recheck", "stale"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--tier");
  });
});
