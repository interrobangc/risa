// ./land.sh's CI gate on a synced tip (RISA-3700): a sync that brought only an unsynced
// landing's files, sharing none with the branch, keeps the branch's green verdict with no
// new run; a sync that brought a trunk change to the branch's own files gets one run, on the
// synced tip. A hotfix's sync keeps it too, past a doc both sides edited (RISA-4229).
// The shared helpers are test-support/land-gate-fixture.mjs's.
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
  g.git("checkout", "-q", g.branch);
  g.git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
  g.git("checkout", "-q", "dev");
  g.tip = g.git("rev-parse", g.branch);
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

  it("a hotfix green at its tier, synced past a landing sharing only a doc with it, lands with no new run", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    g.hotfix();
    const runbook = "1\n2\n3\n4\n5\n6\n";
    g.commit({ "docs/runbook.md": runbook }, "a runbook");
    sync(g);
    g.onBranch({ "web/b.ts": "3", "docs/runbook.md": runbook.replace("1", "one") }, "the hotfix");
    const green = g.verdict("green");
    // Another topic lands synced: code the hotfix lacks, and a line of the same runbook.
    g.git("checkout", "-qb", "prd/other", "dev");
    const other = g.commit(
      { "web/l.ts": "l", "docs/runbook.md": runbook.replace("6", "six") },
      "the other topic",
    );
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
    // The landing removed the hotfix's branch: its tip is in dev.
    expect(g.git("merge-base", "dev", g.tip)).toBe(g.tip);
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

// RISA-4245: a Markdown-only branch at tier none behind a trunk that moved in a way only a
// sync fixes has no run a sync would invalidate: land syncs it itself, pushes it and lands; a
// conflict still refuses. (A code branch keeps today's path: the synced tip's CI run above.)
describe.concurrent("landing/land.sh's sync of a Markdown-only branch", GATE_LANDING, () => {
  const plan = "1\n2\n3\n4\n5\n6\n";
  /** The branch holds only a Markdown edit of a plan; dev then brings a migration and THEIRS of the plan. */
  const behind = (/** @type {any} */ g, /** @type {string} */ theirs) => {
    g.commit({ "plans/p.md": plan }, "a plan");
    g.git("push", "-q", "origin", "dev");
    g.git("branch", "-f", g.branch, "dev");
    g.onBranch({ "plans/p.md": plan.replace("1", "one") }, "fold the wave");
    g.git("push", "-q", "origin", g.branch);
    g.worktree();
    // A migration is risky (dev-brought.ts): the landing can't go unsynced.
    g.commit({ "plans/p.md": theirs, "db/migrations/0100_x.sql": "select 1;" }, "dev's migration");
    g.git("push", "-q", "origin", "dev");
  };
  const land = (/** @type {any} */ g) => g.land({}, [], { PR_HEAD_REMOTE: "1", RISA_PUSH_RETRY_SLEEP: "0" });

  it("lands after land's own sync, with no CI run", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    behind(g, plan.replace("6", "six"));
    const requested = watchRuns(g);
    const r = await land(g);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("land syncs prd/throwaway-x");
    expect(g.merged()).toBe(true);
    expect(g.git("show", "dev:plans/p.md")).toBe("one\n2\n3\n4\n5\nsix");
    expect(requested()).toEqual([]);
  });

  it("still refuses when the merge conflicts, nothing landed", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    behind(g, plan.replace("1", "uno"));
    const r = await land(g);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("sync --force");
    expect(g.merged()).toBe(false);
  });
});

// RISA-3822: the push of the branch land synced itself (the PR path) is tried again after a
// dropped connection, and a rejection stops at once naming git's reason, nothing landed.
describe.concurrent("landing/land.sh's push of the branch it synced", GATE_LANDING, () => {
  const QUARANTINED = "web/flaky.test.ts\tflaky one\tB-5\n";
  /** dev's only change since the branch took its CI list is that list: land syncs first. */
  const takenList = (/** @type {any} */ g) => {
    const list = `${QUARANTINED}web/other.test.ts\tanother\tB-6\n`;
    g.commit({ "quarantine.txt": list }, "quarantine on dev");
    g.onBranch({ "quarantine.txt": list }, "take dev's CI lists");
    g.git("push", "-q", "origin", "prd/throwaway-x");
    g.worktree();
    g.commit(
      { "quarantine.txt": `${QUARANTINED}web/other.test.ts\tanother renamed\tB-7\n` },
      "dev edits the list",
    );
    g.git("push", "-q", "origin", "dev");
  };
  /** origin's pre-receive hook on the branch's pushes: counts each, then runs FAILS. */
  const hook = (/** @type {any} */ g, /** @type {string} */ fails) => {
    const hits = join(g.root, "push-hits");
    const file = join(g.git("remote", "get-url", "origin"), "hooks", "pre-receive");
    writeFileSync(
      file,
      `#!/usr/bin/env bash\ngrep -q ' refs/heads/prd/throwaway-x$' || exit 0\necho x >> "${hits}"\nn=$(wc -l < "${hits}")\n${fails}\nexit 0\n`,
    );
    chmodSync(file, 0o755);
    return () => (existsSync(hits) ? readFileSync(hits, "utf8").split("\n").filter(Boolean).length : 0);
  };
  const land = (/** @type {any} */ g) =>
    g.land({ requested: g.verdict("green", { commit: "" }) }, [], {
      PR_HEAD_REMOTE: "1",
      RISA_PUSH_RETRY_SLEEP: "0",
    });

  it("tries again after a dropped connection, and the synced tip reaches origin", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    takenList(g);
    const tries = hook(g, `if ((n == 1)); then echo "Connection reset by peer" >&2; exit 1; fi`);
    const r = await land(g);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("land syncs prd/throwaway-x");
    expect(tries()).toBe(2);
    expect(g.merged()).toBe(true);
  });

  it("stops after one try on a rejection, naming git's reason, nothing landed", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    takenList(g);
    const tries = hook(g, `echo "the tip is behind: non-fast-forward" >&2; exit 1`);
    const r = await land(g);
    expect(r.status).not.toBe(0);
    expect(tries()).toBe(1);
    expect(r.stderr).toMatch(/couldn't push it: .*the tip is behind: non-fast-forward/);
    expect(g.merged()).toBe(false);
  });
});
