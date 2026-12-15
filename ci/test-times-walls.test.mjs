// The test job's walls (ci/test-times.mjs walls): each run's earliest shard start to its
// latest shard end, from fictional gh output passed through an injected runner.
import { describe, expect, it } from "vitest";

import { SINCE, STATIC, machine, repo, shards } from "./test-times-fixture.mjs";
import { main } from "./test-times.mjs";

describe("walls", () => {
  it("prints each run's test wall, skipping a skipped or cancelled test job, and exits 1 with fewer than n", () => {
    const root = repo([], null);
    const runs = [
      { id: 4, head: "1".repeat(40), jobs: [STATIC, ...shards(4, "success", 0, 200)] },
      { id: 3, head: "2".repeat(40), jobs: [STATIC, ...shards(4, "skipped")] },
      { id: 2, head: "3".repeat(40), jobs: [STATIC, ...shards(4, "cancelled")] },
      { id: 1, head: "4".repeat(40), jobs: [STATIC, ...shards(2, "failure", 10, 250)] },
    ];
    const two = machine(root, runs);
    expect(main(["walls", "--runs", "2"], two.deps)).toBe(0);
    expect(two.lines).toEqual([
      expect.stringMatching(/^run 4 .* 200s$/),
      expect.stringMatching(/^run 1 .* 240s$/),
    ]);

    const three = machine(root, runs);
    expect(main(["walls", "--runs", "3"], three.deps)).toBe(1);
    expect(three.lines).toHaveLength(3);
  });

  it("with --since counts only runs whose head contains the commit, fetching a missing head", () => {
    const root = repo([], null);
    const runs = [
      { id: 2, head: "5".repeat(40), jobs: shards(1) },
      { id: 1, head: "6".repeat(40), jobs: shards(1) },
    ];
    const m = machine(root, runs, new Set(["6".repeat(40)]));
    m.deps.git = ((git) => (/** @type {string[]} */ args) => {
      if (args[0] === "cat-file" && args[2].startsWith("5")) return { ok: false, out: "" };
      return git(args);
    })(m.deps.git);
    expect(main(["walls", "--runs", "1", "--since", SINCE], m.deps)).toBe(0);
    expect(m.lines).toEqual([expect.stringMatching(/^run 1 /)]);
    expect(m.calls).toContainEqual(["git", "fetch", "--quiet", "origin", "5".repeat(40)]);
  });

  it("with --since reads no run older than the commit, and says how to get runs", () => {
    const root = repo([], null);
    const old = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, head: "7".repeat(40), jobs: shards(1) }));
    // The fake's runs are created in 2030-01-01's first hour; the commit is made at :30.
    const committed = Date.UTC(2030, 0, 1, 0, 30) / 1000;
    const since = (/** @type {ReturnType<typeof machine>} */ m) => {
      const git = m.deps.git;
      m.deps.git = (args) => (args[0] === "log" ? { ok: true, out: `${committed}\n` } : git(args));
      return main(["walls", "--runs", "3", "--since", SINCE], m.deps);
    };
    // All 100 moved to the day before it.
    const stale = machine(root, old);
    stale.deps.gh = ((gh) => (/** @type {string[]} */ args) => {
      const r = gh(args);
      if (args[1] !== "list") return r;
      const list = JSON.parse(r.out).map((/** @type {any} */ x) => ({
        ...x,
        createdAt: "2029-12-31T00:00:00Z",
      }));
      return { ok: true, out: JSON.stringify(list) };
    })(stale.deps.gh);
    expect(since(stale)).toBe(1);
    expect(stale.calls.filter((c) => c[0] === "gh").map((c) => c[2])).toEqual(["list"]);
    expect(stale.calls.some((c) => c[1] === "fetch")).toBe(false);
    expect(stale.lines).toEqual([expect.stringContaining("risa ci run unit --ref main --wait")]);

    const fresh = machine(root, old.slice(0, 3));
    expect(since(fresh)).toBe(0);
    expect(fresh.lines).toEqual([
      expect.stringMatching(/^run 1 /),
      expect.stringMatching(/^run 2 /),
      expect.stringMatching(/^run 3 /),
    ]);
  });
});
