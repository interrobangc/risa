// ./land.sh's CI gate on a synced tip (RISA-3700): a sync that brought only an unsynced
// landing's files, sharing none with the branch, keeps the branch's green verdict with no
// new run; a sync that brought a trunk change to the branch's own files gets one run, on the
// synced tip. The shared helpers are test-support/land-gate-fixture.mjs's.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { GATE_LANDING, out, useGateRepos } from "../test-support/land-gate-fixture.mjs";

const gate = useGateRepos();

/**
 * Logs each ci/ ref origin takes from now on (a requested run; the gate deletes the ref
 * after); returns a reader of the commits pushed.
 * @param {any} g
 */
const watchRuns = (g) => {
  const log = join(g.root, "ci-pushes.log");
  const hook = join(g.git("remote", "get-url", "origin"), "hooks", "update");
  writeFileSync(
    hook,
    `#!/bin/sh\ncase "$1" in refs/heads/ci/*) [ "$3" = ${"0".repeat(40)} ] || echo "$3" >> "${log}" ;; esac\n`,
  );
  chmodSync(hook, 0o755);
  return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
};

/** The branch takes dev's tip in a sync merge; it becomes the tip. */
const sync = (/** @type {any} */ g) => {
  g.git("checkout", "-q", "prd/throwaway-x");
  g.git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
  g.git("checkout", "-q", "dev");
  g.tip = g.git("rev-parse", "prd/throwaway-x");
};

describe.concurrent("landing/land.sh on a synced tip", GATE_LANDING, () => {
  it("a sync of an unsynced landing sharing no file with the branch lands on the green verdict, no new run", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const fork = g.git("rev-parse", "dev");
    // Dev's own commit, which the branch takes first; its verdict is the branch's.
    g.commit({ "web/d.ts": "d" }, "dev's own");
    sync(g);
    const green = g.verdict("green");
    // Another topic's branch, forked before dev's commit and green there, lands unsynced:
    // the merge's tree is not its tip's.
    g.git("checkout", "-qb", "prd/other", fork);
    const other = g.commit({ "web/l.ts": "l" }, "the other topic");
    g.git("checkout", "-q", "dev");
    g.git("merge", "-q", "--no-ff", "-m", "feat(other): land", "prd/other");
    g.git("push", "-q", "origin", "dev");
    sync(g);
    const otherGreen = { ...g.verdict("green"), commit: other, runId: "12" };
    const requested = watchRuns(g);
    const r = await g.land({
      byCommit: {
        [green.commit]: [{ id: 11, tier: "components", verdict: green }],
        [other]: [{ id: 12, tier: "components", verdict: otherGreen }],
      },
      requested: g.verdict("green"),
    });
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(requested()).toEqual([]);
  });

  it("a sync that brought a trunk change to the branch's own file gets one run, on the synced tip", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    g.commit({ "web/c.ts": "1\n2\n3\n4\n5\n6\n" }, "a shared file");
    sync(g);
    g.onBranch({ "web/c.ts": "one\n2\n3\n4\n5\n6\n" }, "the branch's change");
    const green = g.verdict("green");
    g.commit({ "web/c.ts": "1\n2\n3\n4\n5\nsix\n" }, "dev's change to it");
    g.git("push", "-q", "origin", "dev");
    sync(g);
    const requested = watchRuns(g);
    const r = await g.land({ ...g.on(green, green.commit), requested: g.verdict("green") });
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(requested()).toEqual([g.tip]);
  });
});
