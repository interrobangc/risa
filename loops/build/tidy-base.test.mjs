// The cut sorter beside the one before its cut (f63ca916b's loops/commands/tidy.ts, unpacked from git): made-up
// facts of every subject, each run through both, the lists compared finding by finding, in order.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unpackRelease } from "../test-support/last-release.ts";
import { removeTemp } from "../test-support/test-temp.mjs";
import { formatTidy, reportText } from "./tidy-text.ts";
import { tidy } from "./tidy.ts";

// The main RISA-4746 landed on, the last to change the sorter before its cut.
const BASE = "f63ca916b";
const RUNS = 3000;
/** RUNS facts values from one seed: each subject absent, empty or holding a few, each field one of its cases. @returns {Generator<any>} */
function* madeUp() {
  let seed = 11;
  // One value in ten holds every list subject at once, a finding or more of each.
  let full = false;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  /** @param {any[]} xs */
  const p = (...xs) => xs[Math.floor(rnd() * xs.length)];
  /** @param {number} n @param {() => any} f */
  const some = (n, f) =>
    full
      ? Array.from({ length: 1 + Math.floor(rnd() * n) }, f)
      : p(undefined, Array.from({ length: Math.floor(rnd() * n) }, f));
  const B = () => p(true, false, undefined);
  const topic = () => p("t", "u", "v");
  const age = () => p(0, 59, 90000, 700000, null, undefined);
  for (let i = 0; i < RUNS; i++) {
    full = i % 10 === 9;
    yield {
      worktrees: some(5, () => ({
        name: p("t", "t-1", "plan-u"),
        branch: p("prd/t", "slice/t/1", "plan/u", ""),
        detached: B(),
        plans: p("saved", "unsaved: prd", null),
        merged: B(),
        landed: B(),
        held: p(undefined, "h"),
        level: B(),
        dirty: B(),
        busy: p(undefined, "a server"),
      })),
      sessions: some(6, () => ({
        name: p("prd-t", "plan-u", "backlog"),
        live: B(),
        rotating: B(),
        worktree: p(null, "t", "plan-u"),
        worktreeExists: B(),
        landed: B(),
        branch: "prd/t",
        worktreeless: B(),
        headless: B(),
        ended: B(),
        state: p("dead", "live"),
        pid: p(null, 5),
        ageSecs: age(),
      })),
      branches: some(5, () => ({
        name: p("dev", "slice/t/1", "prd/t", "x"),
        worktree: B(),
        inTrunk: B(),
        merged: B(),
        parent: "dev",
      })),
      staleRemotes: some(2, () => "origin/x"),
      quarantineDone: some(2, () => ({ file: "f", name: "n", item: "I-1" })),
      ciRefs: some(3, () => ({ ref: "ci/x", sha: "s", ageSecs: p(null, 5, 90000), running: B() })),
      locks: some(4, () => ({
        kind: p("slot", "lease", "dispatch"),
        path: "/l",
        alive: B(),
        holder: p(undefined, "h"),
        pid: p(undefined, 4),
        ageSecs: age(),
      })),
      testDbOrphans: some(2, () => "db"),
      volumes: some(2, () => ({ name: "v", why: "w" })),
      volumesSkipped: p(undefined, "failed"),
      hangLogs: some(3, () => ({ path: "/h", ageSecs: p(1, 9e6) })),
      looseFiles: some(4, () => ({
        name: p(".x", "a"),
        path: "/a",
        dir: B(),
        worktree: p(null, true, false),
        ageSecs: age(),
      })),
      jobs: some(2, () => ({ id: "j", state: "done", age: "2d", paths: ["/j"] })),
      items: p(
        null,
        some(9, () => ({
          id: `I-${i}`,
          status: p("landed", "dropped", "triaged"),
          prd: p(undefined, topic()),
        })),
      ),
      prdWorktrees: p(null, undefined, ["t"]),
      registry: p(
        null,
        some(5, () => ({
          topic: topic(),
          flags: [p("done", "hold", "x", "standing", "draft")],
          state: p("planned", "running", "draft"),
          waiting: p(0, 2),
          notes: p(undefined, "**Done** x"),
        })),
      ),
      landed: some(3, () => ({
        topic: topic(),
        code: B(),
        standing: B(),
        worktree: p(null, "t"),
        rowDone: p(null, true, false),
      })),
      dispatcherRunning: B(),
      claudes: some(5, () => ({ topic: topic(), pid: p(1, 2), worktree: "t" })),
      planning: B(),
      planningLeaks: some(2, () => ({
        ref: p("origin/x", "y"),
        remote: B(),
        files: ["1", "2", "3", "4"].slice(0, p(1, 4)),
      })),
      sentAsks: p(undefined, { dir: "/asks", go: p([], ["a"], ["a", "b"]), kept: p([], ["c"]), age: "2d" }),
      sessionTmp: p(undefined, {
        root: "/tmp-root",
        dirs: some(4, () => ({ name: "d", path: "/d", ageSecs: p(1, 9e5), live: B(), shallow: B() })) ?? [],
        skipped: p(undefined, "unread"),
      }),
      releases: p(undefined, {
        dir: "/r",
        folders: Array.from({ length: p(0, 3, 14) }, (_, n) => ({
          name: `v0.${n}.0`,
          path: `/r/${n}`,
          worktree: B(),
          clean: B(),
          unclean: p(undefined, "u"),
          owner: p(undefined, "/o"),
        })),
        keep: some(4, () => ({ name: `v0.${p(1, 2, 3)}.0`, why: "used" })) ?? [],
        unknown: p(undefined, undefined, "?"),
      }),
    };
  }
}

describe("beside the sorter before its cut", () => {
  let base = "";
  beforeAll(() => {
    base = unpackRelease(BASE);
  });
  afterAll(() => base && removeTemp(base));

  it("gives the same findings in the same order, and the same text, on made-up facts of every subject", async () => {
    const old = await import(pathToFileURL(join(base, "loops/commands/tidy.ts")).href);
    const met = new Set();
    let most = 0;
    for (const facts of madeUp()) {
      const [before, now] = [old.tidy(structuredClone(facts)), tidy(structuredClone(facts))];
      expect(now).toEqual(before);
      expect(formatTidy(now)).toBe(old.formatTidy(before));
      expect(reportText(now.ask)).toBe(old.reportText(before.ask));
      const kinds = new Set();
      for (const list of /** @type {const} */ (["safe", "ask", "kept"]))
        for (const f of now[list]) kinds.add(f.kind).size && met.add(`${list} ${f.kind}`);
      most = Math.max(most, kinds.size);
    }
    // The run reaches every kind of finding in each list it can land in, and one value holds most kinds at once: a
    // swap of two subjects shows.
    expect(met.size).toBeGreaterThanOrEqual(36);
    expect(most).toBeGreaterThanOrEqual(16);
  });
});
