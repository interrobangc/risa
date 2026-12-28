// landing/land.sh on an unsynced tip, its syncs: land's own and prd.sh sync's (test-support/land-unsynced-fixture.mjs);
// syncing instead of refusing is land-unsynced-sync-instead's.
// The cases run concurrently, each on its own copy of the prepared repo (RISA-3862): one at a
// time the file's twenty landings and syncs grew past their row in ci/test-times.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, it } from "vitest";

import { runShort } from "./test-support/test-temp.mjs";
import { OWN, useUnsyncedCases } from "./test-support/land-unsynced-fixture.mjs";

const unsynced = useUnsyncedCases();
const realGit = process.env.PATH.split(delimiter)
  .map((d) => join(d, "git"))
  .find((f) => existsSync(f));

describe.concurrent("landing/land.sh on an unsynced tip", () => {
  // RISA-1975: the stop names the trunk commits that touched the conflicted files, a hotfix's marked;
  // a `fix(` subject, which every fix topic's landing has, marks none.
  it("syncs over a shared file, and leaves a merge that conflicts to finish, naming dev's commits it clashes with", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started({ "web/a.ts": "mine", [OWN]: "own" });
    const short = (/** @type {string} */ ref) => c.git("rev-parse", "--short", ref);
    const feature = short(c.commit({ "web/a.ts": "theirs" }, "feat(other): a change to a"));
    c.git("checkout", "-qb", "hotfix/a-fix");
    c.commit({ "web/a.ts": "fixed" }, "feat(other): another change to a");
    c.git("checkout", "-q", "dev");
    c.git("merge", "-q", "--no-ff", "-m", "Merge branch 'hotfix/a-fix' into dev", "hotfix/a-fix");
    const hotfix = short("dev");
    const topic = short(c.commit({ "web/a.ts": "waved" }, "fix(fixes-x): wave 9 a change to a"));
    c.toDev({ "web/b.ts": "unrelated" });
    const r = await c.go();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("land syncs prd/throwaway-x, and CI tests the synced tip");
    expect(r.stderr).toContain("has moved since prd/throwaway-x last synced");
    expect(r.stderr).toContain("changed web/a.ts");
    expect(r.stderr).toContain("land's sync stopped: finish the merge in");
    expect(r.stderr).toContain(
      `the clash: ${topic} fix(fixes-x): wave 9 a change to a, ${hotfix} Merge branch 'hotfix/a-fix' into dev (hotfix), ${feature} feat(other): a change to a, then `,
    );
    expect(r.stderr).not.toContain("prd check");
    expect(c.steps()).toEqual([]);
  });

  describe("the fetch of origin/dev under another fetch's lock", () => {
    const fetches = (c) => readFileSync(join(c.root, "fetches.log"), "utf8").trim().split("\n");
    const gitIn = (expect, dir, ...a) => {
      const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      expect(r.status, r.stderr).toBe(0);
    };
    const land = (expect, c, onTypecheck, extra = {}) => {
      const { root, repo } = c;
      const other = join(root, "other");
      gitIn(expect, root, "clone", "-q", "-b", "dev", join(root, "origin.git"), other);
      writeFileSync(join(other, "web", "later.ts"), "later");
      gitIn(expect, other, "add", "-A");
      gitIn(expect, other, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "moved");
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
      return c.go({
        PATH: [bin, join(root, "bin"), process.env.PATH].join(delimiter),
        PNPM_ON_TYPECHECK: `[[ -e ${once} ]] || { touch ${once}; ${onTypecheck ?? take}; }`,
        ...extra,
      });
    };

    it("tries again once the lock is freed, typechecks once more over what moved, and lands", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      c.started({ [OWN]: "own", "docs/a.md": "same\n" });
      c.toDev({ "web/dev.ts": "d", "docs/a.md": "same\n" });
      const r = await land(expect, c, undefined, { FETCH_FREE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(fetches(c).filter((x) => x !== "0").length).toBeGreaterThan(0);
      expect(r.stdout).toContain("judging it once more");
      expect(c.steps()).toEqual(["typegen", "typecheck", "typegen", "typecheck"]);
      // RISA-1482: Markdown both sides changed isn't shared, but the merge takes it.
      expect(r.stdout).toContain(
        "`dev` had 2 commits since the last sync, sharing no code file with it (the merge also took 1 Markdown file both changed: docs/a.md)",
      );
      expect(r.stdout).not.toContain("sharing no file with it");
    });
  });

  // RISA-1287: the fixture config's quarantine list is quarantine.txt.
  const QUARANTINED = "web/flaky.test.ts\tflaky one\tB-5\n";

  it("sync still skips the merge when dev drops a quarantine line for a file it didn't change", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    c.started();
    c.toDev({ "quarantine.txt": "", "web/dev.ts": "d" });
    const dropped = await c.syncIt();
    expect(dropped.status, dropped.stdout + dropped.stderr).toBe(0);
    expect(dropped.stdout).toContain("needs no merge");
    expect(c.inWt("show", "HEAD:quarantine.txt")).toBe("");
  });

  // RISA-1299: an earlier skip-merge sync took dev's list as its own commit; dev
  // then edits it again (here the very line the branch took), which git would stop on.
  const TAKEN = `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`;
  const EDITED = `${QUARANTINED}web/other.test.ts\tanother renamed\tB-7\nweb/third.test.ts\tthird\tB-8\n`;

  // RISA-1448: a list the branch only took is dev's, so dev editing it again is no
  // reason to merge: the next sync takes it again.
  it("sync takes dev's added quarantine line with no merge, and takes the list again when dev edits it", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.commit({ "quarantine.txt": QUARANTINED, "web/flaky.test.ts": "old" }, "quarantine a flake");
    c.started();
    c.toDev({ "quarantine.txt": TAKEN, "web/dev.ts": "d" });
    const took = await c.syncIt();
    expect(took.status, took.stdout + took.stderr).toBe(0);
    expect(took.stdout).toContain("Took dev's CI lists (quarantine.txt)");
    expect(took.stdout).toContain("needs no merge");
    expect(c.inWt("show", "HEAD:quarantine.txt")).toContain("web/other.test.ts");
    c.toDev({ "quarantine.txt": EDITED, "web/dev2.ts": "d2" });
    const r = await c.syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("Took dev's CI lists (quarantine.txt)");
    expect(r.stdout).toContain("needs no merge");
    expect(c.inWt("show", "HEAD:quarantine.txt")).toBe(c.git("show", "dev:quarantine.txt"));
  });

  // --force over a list an earlier skip-merge sync took is commands/arms-sync.test.mjs's case.

  it("sync still stops on a list the branch edited itself", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.commit({ "quarantine.txt": QUARANTINED }, "quarantine a flake");
    c.started({ [OWN]: "own", "quarantine.txt": `${QUARANTINED}web/mine.test.ts\tmine\tB-9\n` });
    c.toDev({ "quarantine.txt": `${QUARANTINED}web/theirs.test.ts\ttheirs\tB-10\n`, "web/dev.ts": "d" });
    const r = await c.syncIt();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("stopped on conflicts");
  });

  // RISA-1620: dev-brought's verdict leaves Markdown both sides changed out of
  // shared, so unsynced_safe asks merge-tree too: a conflict there is no skip.
  const prIt = (c) => c.run("bash", ["loops/landing/pr.sh", "throwaway-x"]);
  const NOTES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";

  it("sync merges and stops on Markdown that conflicts with dev, and pr refuses it", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.commit({ "docs/notes.md": NOTES }, "notes");
    c.git("push", "-q", "origin", "dev");
    c.started({ "docs/notes.md": NOTES.replace("four", "mine") });
    c.toDev({ "docs/notes.md": NOTES.replace("four", "theirs") });
    const r = await c.syncIt();
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("needs no merge");
    expect(r.stderr).toContain("stopped on conflicts");
    c.inWt("merge", "--abort");
    const p = await prIt(c);
    expect(p.status).not.toBe(0);
    expect(p.stderr).toContain("has moved since prd/throwaway-x last synced: run");
  });

  it("sync still skips the merge over other Markdown files and one changed in hunks apart, and pr takes it", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.commit({ "docs/notes.md": NOTES }, "notes");
    c.git("push", "-q", "origin", "dev");
    c.started({ "docs/mine.md": "mine", "docs/notes.md": NOTES.replace("one", "mine") });
    c.toDev({ "docs/theirs.md": "theirs", "docs/notes.md": NOTES.replace("seven", "theirs") });
    const r = await c.syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("needs no merge");
    expect((await prIt(c)).stderr).not.toContain("has moved since");
  });

  it("sync treats a backlog archive commit as no drift", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "plans/backlog-archive.md": "archived" });
    const r = await c.syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("up to date");
  });
});

// RISA-1691: a red gate on a tip that lacks the trunk's changes, where no sync was due
// (the trunk's files are none of the branch's): the trunk may have fixed the failure,
// so land syncs once and the gate tests the synced tip. A stub around gh-ci.mjs moves
// origin/dev when the gate downloads one of the runs named in $GH_MOVE_ON.
describe.concurrent("landing/land.sh on a red gate over an unsynced tip", () => {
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
  const ci = (c, requested) => {
    const tip = c.git("rev-parse", "prd/throwaway-x");
    writeFileSync(
      join(c.root, "fixture.json"),
      JSON.stringify({ byCommit: { [tip]: [{ id: 11, tier: "components", verdict: red(tip) }] }, requested }),
    );
    return tip;
  };
  const hook = (c) => {
    const { root, repo } = c;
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
  const land = (c, extra = {}, ...args) =>
    c.go({ GH_CI: join(c.root, "gh-move.mjs"), PR_HEAD_REMOTE: "1", ...extra }, ...args);
  const refusedRed = (expect, r) => {
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    expect(r.stderr).toContain("the components gate refused prd/throwaway-x");
  };

  it("syncs once, has CI test the synced tip, and lands when that is green", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started({ "web/b.ts": "2", [OWN]: "own" });
    c.toDev({ "web/dev.ts": "d" });
    hook(c);
    const first = ci(c, green);
    const r = await land(c);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(
      "the components gate failed on a tip that lacks origin/dev's changes): land syncs",
    );
    expect(r.stdout).toContain("check: CI green at components");
    const synced = c.git("rev-parse", "prd/throwaway-x");
    expect(synced).not.toBe(first);
    expect(readFileSync(join(c.root, "fixture.json.902"), "utf8")).toBe(synced);
    expect(c.git("merge-base", "--is-ancestor", "origin/dev", "prd/throwaway-x")).toBe("");
  });

  it("refuses a red gate over a drifted trunk once land has synced", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started({ "web/b.ts": "2", [OWN]: "own" });
    c.toDev({ "web/dev.ts": "d" });
    const moves = hook(c);
    ci(c, red("", "902"));
    const r = await land(c, { GH_MOVE_ON: "902" });
    refusedRed(expect, r);
    expect(r.stdout.match(/land syncs prd\/throwaway-x/g)).toHaveLength(1);
    expect(moves()).toBeGreaterThan(0);
  });
});
