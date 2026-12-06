// land.sh on an unsynced tip, its syncs: land's own and prd.sh sync's (land-unsynced-fixture.mjs).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scaledWait } from "./test-limits.mjs";
import { runGroup } from "./test-temp.mjs";
import { root, repo, git, commit } from "./land-fixture.mjs";
import {
  OWN,
  inWt,
  steps,
  env,
  go,
  toDev,
  started,
  atTip,
  syncIt,
  useUnsyncedRepo,
} from "./land-unsynced-fixture.mjs";

useUnsyncedRepo();

describe("land.sh on an unsynced tip", () => {
  it("syncs over a shared file, and leaves a merge that conflicts to finish", () => {
    started({ "web/a.ts": "mine", [OWN]: "own" });
    toDev({ "web/a.ts": "theirs" });
    const r = go();
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("land syncs prd/throwaway-x, and CI tests the synced tip");
    expect(r.stderr).toContain("has moved since prd/throwaway-x last synced");
    expect(r.stderr).toContain("changed web/a.ts");
    expect(r.stderr).toContain("land's sync stopped: finish the merge in");
    expect(r.stderr).not.toContain("prd check");
    expect(steps()).toEqual([]);
  });

  // landing-ci-only: where a sync fixes the drift and a CI tier runs, land syncs the
  // branch itself and the gate tests the synced tip; no local check runs.
  describe("syncing instead of refusing", () => {
    const green = (tip = "") => ({
      version: 1,
      commit: tip,
      runId: "902",
      tier: "components",
      ranTier: "components",
      kind: "green",
      flaky: [],
      brake: { jobs: [], tests: [], files: [] },
      failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
    });
    const ciGreen = () =>
      writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green() }));
    const synced = () => {
      expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
      expect(
        execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", "dev", "prd/throwaway-x"]).length,
      ).toBe(0);
    };

    it("syncs when dev brings a package.json, and lands on the synced tip's CI run", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/package.json": "x" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("web/package.json");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(r.stdout).toContain("check: CI green at components");
      expect(steps()).toEqual([]);
      synced();
    });

    it("syncs and reruns CI when the merged result doesn't typecheck", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/dev.ts": "d" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1", PNPM_FAIL: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(steps()).toEqual(["typegen", "typecheck"]);
      expect(r.stdout).toContain("the merged result doesn't typecheck): land syncs");
      expect(r.stdout).not.toContain("landed on an unsynced tip");
      synced();
    });

    it("refuses after RISA_LAND_SYNC_MAX syncs", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/package.json": "x" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1", RISA_LAND_SYNC_MAX: "0" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("land synced it 0 times already");
      atTip();
    });

    // RISA-1765: a conflict only in CHANGELOG.md's Unreleased lines is one sync's
    // rebuild settles (sync-changelog.mjs): land syncs over it in its turn.
    const LOG = "# Changelog\n\n## Unreleased\n\n### Fixes\n\n- base\n\n## v0.1.0\n\n- old\n";
    const NOTES = "one\ntwo\nthree\nfour\nfive\n";
    const logWith = (/** @type {string} */ line) => LOG.replace("- base\n", `- base\n${line}\n`);

    it("syncs over a conflict only in CHANGELOG's Unreleased lines, and lands", () => {
      commit({ "CHANGELOG.md": LOG }, "changelog");
      git("push", "-q", "origin", "dev");
      started({ "CHANGELOG.md": logWith("- mine"), "web/b.ts": "2", [OWN]: "own" });
      toDev({ "CHANGELOG.md": logWith("- theirs") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      const landed = git("show", "prd/throwaway-x:CHANGELOG.md");
      expect(landed).toContain("- mine");
      expect(landed).toContain("- theirs");
      expect(landed).not.toContain("<<<<<<<");
      synced();
    });

    // RISA-2250: raises of adjacent docs' budgets conflict only inside BUDGETS, which
    // sync's rebuild settles with each doc's higher budget: land syncs over it too.
    it("syncs over a conflict only in docs-budget.mjs's BUDGETS, and lands", () => {
      const FILE = "loops/docs-budget.mjs";
      const budgets = readFileSync(join(repo, FILE), "utf8");
      const raise = (/** @type {string} */ doc) =>
        budgets.replace(new RegExp(`"${doc}": [^,]+,`), `"${doc}": 1 * 99999,`);
      commit({ "CHANGELOG.md": LOG }, "changelog");
      git("push", "-q", "origin", "dev");
      started({ [FILE]: raise("backlog.md"), "web/b.ts": "2", [OWN]: "own" });
      toDev({ [FILE]: raise("hotfix.md") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      const landed = git("show", `prd/throwaway-x:${FILE}`);
      expect(landed).toContain('"backlog.md": 1 * 99999,');
      expect(landed).toContain('"hotfix.md": 1 * 99999,');
      synced();
    });

    it("still refuses when the merge conflicts in another file too", () => {
      commit({ "CHANGELOG.md": LOG, "docs/notes.md": NOTES }, "changelog");
      git("push", "-q", "origin", "dev");
      started({
        "CHANGELOG.md": logWith("- mine"),
        "docs/notes.md": NOTES.replace("three", "mine"),
        "web/b.ts": "2",
        [OWN]: "own",
      });
      toDev({ "CHANGELOG.md": logWith("- theirs"), "docs/notes.md": NOTES.replace("three", "theirs") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(the merge with (origin\/)?dev conflicts\): run `.+ sync --force`/,
      );
      atTip();
    });

    it("stops the gate when dev moves onto a shared file under it, cancels the run, syncs and lands", async () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      ciGreen();
      const pending = join(root, "pending");
      const cancels = join(root, "cancels.log");
      writeFileSync(pending, "");
      const first = git("rev-parse", "prd/throwaway-x");
      let out = "";
      const child = spawn(
        "bash",
        ["loops/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", "--no-review", "--by-user"],
        {
          cwd: repo,
          env: {
            ...process.env,
            ...env(),
            PATH: `${join(root, "bin")}:${process.env.PATH}`,
            RISA_PR_THROWAWAY: "1",
            PR_HEAD: first,
            PR_HEAD_REMOTE: "1",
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
        .poll(() => existsSync(live) && readFileSync(live, "utf8") === first, { timeout: scaledWait(30_000) })
        .toBe(true);
      // A shared file from elsewhere, pushed to origin while the run is in progress.
      const other = join(root, "other");
      execFileSync("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
      mkdirSync(join(other, "web"), { recursive: true });
      writeFileSync(join(other, "web", "b.ts"), "2");
      writeFileSync(join(other, "web", "c.ts"), "c");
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
      // Local dev takes the move (land's sync merges it) without touching
      // origin/dev: land's watcher alone fetches that ref, and a fetch of it here
      // raced the watcher's ("cannot lock ref", RISA-1509). By path, not by the
      // remote's name, so git updates no remote-tracking ref; into a ref of the
      // test's own, not FETCH_HEAD, which the watcher's fetch rewrites.
      const moved = "refs/test/moved";
      git("fetch", "-q", "--no-write-fetch-head", join(root, "origin.git"), `dev:${moved}`);
      git("merge", "-q", "--ff-only", moved);
      expect(await code, out).toBe(0);
      expect(out).toContain("moved under the gate");
      expect(out).toContain("cancelled run 902 on ci/components/prd-throwaway-x");
      expect(out).not.toContain("could not delete");
      expect(readFileSync(cancels, "utf8").trim()).toBe("902");
      expect(out).toContain("land syncs prd/throwaway-x");
      expect(readFileSync(live, "utf8")).not.toBe(first);
      synced();
    });
  });

  // RISA-1586: another process fetching origin/dev at the same moment holds its ref
  // lock, and git fails the landing's fetch with "cannot lock ref". A git on PATH
  // logs each fetch's exit code and, with FETCH_FREE set, frees the lock once a
  // fetch has failed on it (the barrier: no timing). The fetch is land_unsynced's,
  // after the typecheck, which moves origin/dev (so the fetch has a ref to lock)
  // and takes the lock.
  describe("the fetch of origin/dev under another fetch's lock", () => {
    const realGit = process.env.PATH.split(delimiter)
      .map((d) => join(d, "git"))
      .find((f) => existsSync(f));
    const fetches = () => readFileSync(join(root, "fetches.log"), "utf8").trim().split("\n");
    const gitIn = (dir, ...a) => {
      const r = runGroup("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      expect(r.status, r.stderr).toBe(0);
    };
    const land = (onTypecheck, extra = {}) => {
      const other = join(root, "other");
      gitIn(root, "clone", "-q", "-b", "dev", join(root, "origin.git"), other);
      writeFileSync(join(other, "web", "later.ts"), "later");
      gitIn(other, "add", "-A");
      gitIn(other, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "moved");
      const lock = join(repo, ".git", "refs", "remotes", "origin", "dev.lock");
      const bin = join(root, "git-bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        join(bin, "git"),
        `#!/usr/bin/env bash
case " $* " in
  *" fetch "*)
    rc=0
    ${JSON.stringify(realGit)} "$@" || rc=$?
    echo "$rc" >> ${JSON.stringify(join(root, "fetches.log"))}
    ((rc == 0)) || [[ -z "\${FETCH_FREE:-}" ]] || rm -f ${JSON.stringify(lock)}
    exit "$rc" ;;
esac
exec ${JSON.stringify(realGit)} "$@"
`,
      );
      chmodSync(join(bin, "git"), 0o755);
      const once = join(root, "once");
      const take = `mkdir -p ${JSON.stringify(join(lock, ".."))}; git -C ${other} push -q origin dev; touch ${JSON.stringify(lock)}`;
      return runGroup(
        "bash",
        ["loops/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", "--no-review", "--by-user"],
        {
          cwd: repo,
          encoding: "utf8",
          limit: 300,
          env: {
            ...process.env,
            ...env(),
            PATH: [bin, join(root, "bin"), process.env.PATH].join(delimiter),
            RISA_PR_THROWAWAY: "1",
            PR_HEAD: git("rev-parse", "prd/throwaway-x"),
            PNPM_ON_TYPECHECK: `[[ -e ${once} ]] || { touch ${once}; ${onTypecheck ?? take}; }`,
            ...extra,
          },
        },
      );
    };

    it("tries again once the lock is freed, and lands", () => {
      started();
      toDev({ "web/dev.ts": "d" });
      const r = land(undefined, { FETCH_FREE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(fetches().filter((c) => c !== "0").length).toBeGreaterThan(0);
      expect(r.stdout).toContain("judging it once more");
      expect(r.stdout).toContain("`dev` had 2 commits since");
    });

    it("refuses as before once the lock outlasts its tries", () => {
      started();
      toDev({ "web/dev.ts": "d" });
      const r = land();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("cannot lock ref");
      expect(r.stderr).toContain("couldn't read origin/dev again");
      expect(fetches().filter((c) => c !== "0")).toHaveLength(5);
      atTip();
    });

    it("refuses at once on another failure, with no second try", () => {
      started();
      toDev({ "web/dev.ts": "d" });
      const r = land(
        `git -C ${JSON.stringify(repo)} remote set-url origin ${JSON.stringify(join(root, "gone.git"))}`,
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("couldn't read origin/dev again");
      expect(fetches().filter((c) => c !== "0")).toHaveLength(1);
    });
  });

  it("sync skips a merge dev's changes don't need, and --force merges them", () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const before = inWt("rev-parse", "HEAD");
    const skip = syncIt();
    expect(skip.status, skip.stdout + skip.stderr).toBe(0);
    expect(skip.stdout).toContain("needs no merge");
    expect(inWt("rev-parse", "HEAD")).toBe(before);
    const forced = syncIt("--force");
    expect(forced.status, forced.stdout + forced.stderr).toBe(0);
    expect(forced.stdout).toContain("Merged dev into prd/throwaway-x");
  });

  // RISA-1592: a fully landed branch has no file of its own, so the skip left it at
  // its stale tip and the next slice branched from there.
  it("sync fast-forwards a fully landed branch to dev, with no merge commit", () => {
    started();
    git("merge", "-q", "--no-ff", "-m", "land", "prd/throwaway-x");
    toDev({ "web/dev.ts": "d" });
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("fast-forwarded it to dev");
    expect(r.stdout).not.toContain("needs no merge");
    expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "dev"));
  });

  it("sync merges when dev brings something risky", () => {
    started();
    toDev({ "eslint.config.js": "export default [];" });
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
  });

  // RISA-1287: the fixture config's quarantine list is quarantine.txt.
  const QUARANTINED = "web/flaky.test.ts\tflaky one\tB-5\n";
  it("sync merges when dev un-quarantines a test and changes its file", () => {
    commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    started();
    toDev({ "quarantine.txt": "", "web/flaky.test.ts": "fixed" });
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("dev took web/flaky.test.ts out of quarantine");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
    expect(inWt("show", "HEAD:web/flaky.test.ts")).toBe("fixed");
  });

  it("sync still skips the merge when dev only adds a quarantine line", () => {
    commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    started();
    toDev({ "quarantine.txt": `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`, "web/dev.ts": "d" });
    const added = syncIt();
    expect(added.status, added.stdout + added.stderr).toBe(0);
    expect(added.stdout).toContain("needs no merge");
    expect(inWt("show", "HEAD:quarantine.txt")).toContain("web/other.test.ts");
  });

  it("sync still skips the merge when dev drops a quarantine line for a file it didn't change", () => {
    commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    started();
    toDev({ "quarantine.txt": "", "web/dev.ts": "d" });
    const dropped = syncIt();
    expect(dropped.status, dropped.stdout + dropped.stderr).toBe(0);
    expect(dropped.stdout).toContain("needs no merge");
    expect(inWt("show", "HEAD:quarantine.txt")).toBe("");
  });

  // RISA-1299: an earlier skip-merge sync took dev's list as its own commit; dev
  // then edits it again (here the very line the branch took), which git would stop on.
  const TAKEN = `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`;
  const takeList = () => {
    commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    started();
    toDev({ "quarantine.txt": TAKEN, "web/dev.ts": "d" });
    const took = syncIt();
    expect(took.status, took.stdout + took.stderr).toBe(0);
    expect(took.stdout).toContain("Took dev's CI lists (quarantine.txt)");
  };
  const EDITED = `${QUARANTINED}web/other.test.ts\tanother renamed\tB-7\nweb/third.test.ts\tthird\tB-8\n`;

  // RISA-1448: a list the branch only took is dev's, so dev editing it again is no
  // reason to merge: the next sync takes it again.
  it("sync takes a quarantine list an earlier skip-merge sync took again, with no merge", () => {
    takeList();
    toDev({ "quarantine.txt": EDITED, "web/dev2.ts": "d2" });
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("Took dev's CI lists (quarantine.txt)");
    expect(r.stdout).toContain("needs no merge");
    expect(inWt("show", "HEAD:quarantine.txt")).toBe(git("show", "dev:quarantine.txt"));
  });

  it("sync merges over a quarantine list an earlier skip-merge sync took", () => {
    takeList();
    toDev({ "quarantine.txt": EDITED, "web/dev2.ts": "d2" });
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
    expect(r.stdout + r.stderr).not.toContain("CONFLICT");
    expect(inWt("show", "HEAD:quarantine.txt")).toBe(git("show", "dev:quarantine.txt"));
    expect(inWt("status", "--porcelain")).toBe("");
  });

  it("sync still stops on a list the branch edited itself", () => {
    commit({ "quarantine.txt": QUARANTINED }, "quarantine a flake");
    started({ [OWN]: "own", "quarantine.txt": `${QUARANTINED}web/mine.test.ts\tmine\tB-9\n` });
    toDev({ "quarantine.txt": `${QUARANTINED}web/theirs.test.ts\ttheirs\tB-10\n`, "web/dev.ts": "d" });
    const r = syncIt();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("stopped on conflicts");
  });

  // RISA-1620: dev-brought's verdict leaves Markdown both sides changed out of
  // shared, so unsynced_safe asks merge-tree too: a conflict there is no skip.
  const prIt = () =>
    spawnSync("bash", ["loops/pr.sh", "throwaway-x"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        ...env(),
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        RISA_PR_THROWAWAY: "1",
      },
    });
  const NOTES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";

  it("sync merges and stops on Markdown that conflicts with dev, and pr refuses it", () => {
    commit({ "docs/notes.md": NOTES }, "notes");
    git("push", "-q", "origin", "dev");
    started({ "docs/notes.md": NOTES.replace("four", "mine") });
    toDev({ "docs/notes.md": NOTES.replace("four", "theirs") });
    const r = syncIt();
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("needs no merge");
    expect(r.stderr).toContain("stopped on conflicts");
    inWt("merge", "--abort");
    const p = prIt();
    expect(p.status).not.toBe(0);
    expect(p.stderr).toContain("has moved since prd/throwaway-x last synced: run");
  });

  it.each([
    ["different Markdown files", { "docs/mine.md": "mine" }, { "docs/theirs.md": "theirs" }],
    [
      "one Markdown file in hunks apart",
      { "docs/notes.md": NOTES.replace("one", "mine") },
      { "docs/notes.md": NOTES.replace("seven", "theirs") },
    ],
  ])("sync still skips the merge over %s, and pr takes it", (_, mine, theirs) => {
    commit({ "docs/notes.md": NOTES }, "notes");
    git("push", "-q", "origin", "dev");
    started(mine);
    toDev(theirs);
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("needs no merge");
    expect(prIt().stderr).not.toContain("has moved since");
  });

  it("sync treats a backlog archive commit as no drift", () => {
    started();
    toDev({ "plans/backlog-archive.md": "archived" });
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("up to date");
  });
});

// RISA-1691: a red gate on a tip that lacks the trunk's changes, where no sync was due
// (the trunk's files are none of the branch's): the trunk may have fixed the failure,
// so land syncs once and the gate tests the synced tip. A stub around gh-ci.mjs moves
// origin/dev when the gate downloads one of the runs named in $GH_MOVE_ON.
describe("land.sh on a red gate over an unsynced tip", () => {
  const TEST = "web/x.test.ts";
  const red = (tip = "", runId = "11") => ({
    version: 1,
    commit: tip,
    runId,
    tier: "components",
    ranTier: "components",
    kind: "file",
    flaky: [],
    brake: { jobs: [], tests: [], files: [] },
    failed: {
      tests: [{ job: "unit", file: TEST, name: "fails" }],
      files: [TEST],
      jobs: ["unit"],
      unnamedJobs: [],
    },
  });
  const green = {
    ...red(),
    runId: "902",
    kind: "green",
    failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
  };
  const ci = (requested) => {
    const tip = git("rev-parse", "prd/throwaway-x");
    writeFileSync(
      join(root, "fixture.json"),
      JSON.stringify({ byCommit: { [tip]: [{ id: 11, tier: "components", verdict: red(tip) }] }, requested }),
    );
    return tip;
  };
  const hook = () => {
    const other = join(root, "mover");
    const moves = join(root, "moves");
    writeFileSync(
      join(root, "gh-move.mjs"),
      `import { execFileSync } from "node:child_process";
if (process.argv[3] === "download" && (process.env.GH_MOVE_ON ?? "").split(",").includes(process.argv[4])) {
  const sh = (...a) => execFileSync("bash", ["-c", a.join(" && ")], { stdio: "ignore" });
  sh(
    ${JSON.stringify(`[[ -d ${other} ]] || git clone -q -b dev ${join(root, "origin.git")} ${other}`)},
    ${JSON.stringify(`cd ${other} && git pull -q origin dev && echo "$RANDOM$$" > web/moved-$$.ts && git add -A`)},
    ${JSON.stringify(`cd ${other} && git -c user.email=t@example.com -c user.name=T commit -qm moved && git push -q origin dev`)},
    ${JSON.stringify(`git -C ${repo} fetch -q origin dev && echo moved >> ${moves}`)},
  );
}
await import(${JSON.stringify(join(root, "gh-ci.mjs"))});
`,
    );
    return () => (existsSync(moves) ? readFileSync(moves, "utf8").trim().split("\n").length : 0);
  };
  const land = (extra = {}, ...args) =>
    runGroup(
      "bash",
      ["loops/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", "--no-review", "--by-user", ...args],
      {
        cwd: repo,
        encoding: "utf8",
        limit: 300,
        env: {
          ...process.env,
          ...env(),
          GH_CI: join(root, "gh-move.mjs"),
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          RISA_PR_THROWAWAY: "1",
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          PR_HEAD_REMOTE: "1",
          ...extra,
        },
      },
    );
  const refusedRed = (r) => {
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(r.stderr).toContain("the components gate refused prd/throwaway-x");
  };

  it("syncs once, has CI test the synced tip, and lands when that is green", () => {
    started({ "web/b.ts": "2", [OWN]: "own" });
    toDev({ "web/dev.ts": "d" });
    hook();
    const first = ci(green);
    const r = land();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(
      "the components gate failed on a tip that lacks origin/dev's changes): land syncs",
    );
    expect(r.stdout).toContain("check: CI green at components");
    const synced = git("rev-parse", "prd/throwaway-x");
    expect(synced).not.toBe(first);
    expect(readFileSync(join(root, "fixture.json.902"), "utf8")).toBe(synced);
    expect(
      execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", "origin/dev", "prd/throwaway-x"])
        .length,
    ).toBe(0);
  });

  it("refuses a red gate with no trunk drift, with no sync", () => {
    started({ "web/b.ts": "2", [OWN]: "own" });
    hook();
    const first = ci(green);
    refusedRed(land());
    expect(git("rev-parse", "prd/throwaway-x")).toBe(first);
    atTip();
  });

  it("refuses a red gate over a drifted trunk once land has synced", () => {
    started({ "web/b.ts": "2", [OWN]: "own" });
    toDev({ "web/dev.ts": "d" });
    const moves = hook();
    ci(red("", "902"));
    const r = land({ GH_MOVE_ON: "902" });
    refusedRed(r);
    expect(r.stdout.match(/land syncs prd\/throwaway-x/g)).toHaveLength(1);
    expect(moves()).toBeGreaterThan(0);
  });

  it("refuses a red gate over a drifted trunk with --fixes, with no sync", () => {
    started({ "web/b.ts": "2", [OWN]: "own" });
    const moves = hook();
    const first = ci(green);
    const r = land({ GH_MOVE_ON: "11" }, "--fixes", "B-9");
    refusedRed(r);
    expect(moves()).toBeGreaterThan(0);
    expect(r.stdout).not.toContain("land syncs");
    expect(git("rev-parse", "prd/throwaway-x")).toBe(first);
    atTip();
  });
});
