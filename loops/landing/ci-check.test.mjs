// The GitHub tests as one call (ci-check.ts), against a fake git and gh (the Io the ci/ tests
// use): which run it reads, joins or asks for, and what a verdict passes or blocks. Nothing here
// reaches a real one.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseBrakeNotice } from "../../ci/brake-notice.mjs";
import { findingKey } from "../../ci/finding-key.mjs";
import { branchKinds } from "../config/config.ts";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { ciCheck } from "./ci-check.ts";
import { staticBy } from "./static-by.ts";

const TIP = "a".repeat(40);
const DEV = "d".repeat(40);
const BEFORE = "b".repeat(40);
const ONE = { job: "unit", file: "loops/one.test.mjs", name: "adds", message: "expected 2, got 3" };
const TWO = { job: "unit", file: "loops/two.test.mjs", name: "removes" };

const verdict = ({ commit = TIP, kind = "green", tests = [], ...more } = {}) => ({
  ...{ version: 1, commit, target: commit, runId: "1", tier: "unit", ranTier: "unit", kind },
  ...{ narrowed: false, flaky: [], quarantined: [], quarantineList: [], infra: { jobs: [] } },
  failed: {
    ...{ jobs: [...new Set(tests.map((t) => t.job))], files: [...new Set(tests.map((t) => t.file))] },
    ...{ tests, truncated: false, unnamedJobs: [] },
  },
  brake: { jobs: [], tests: [], files: [] },
  ...more,
});
/** A run of the tip's on its ci/ ref. */
const run = (more = {}) => ({
  ...{ databaseId: 1, headSha: TIP, headBranch: "ci/unit/prd-t", workflowName: "CI", attempt: 1 },
  ...{ status: "completed", conclusion: "success", createdAt: "2026-12-01T10:00:00Z" },
  ...more,
});

/**
 * A fake GitHub: RUNS are the tip's, VERDICTS a run's by its id, one an attempt; TRUNK the verdict
 * of the trunk's own run on its tip, which blame compares with. A pushed ci/ ref starts run 9.
 * UNPAID: GitHub starts no job of a run that left no verdict, for billing.
 * SINCE is what the tip's own commit changed, on top of BEFORE; none: the tip is the branch's one commit.
 */
function world({ runs = [], verdicts = {}, trunk = verdict({ commit: DEV }), since, unpaid = false } = {}) {
  const calls = [];
  const attempts = {};
  const posted = [];
  const all = [...runs, run({ databaseId: 5, headSha: DEV, headBranch: branchKinds().trunk })];
  let clock = 0;
  const list = (args) => {
    const at = args.indexOf("--commit");
    const on = args.indexOf("--branch");
    return all.filter(
      (r) => (at < 0 || r.headSha === args[at + 1]) && (on < 0 || r.headBranch === args[on + 1]),
    );
  };
  const verdictOf = (id) => {
    if (id === 5) return trunk;
    const own = [verdicts[id] ?? null].flat();
    return own[Math.min(attempts[id] ?? 0, own.length - 1)];
  };
  return {
    calls,
    posted,
    io: {
      git(args) {
        calls.push(args.join(" "));
        if (args[0] === "rev-list") return { ok: true, out: since ? `${TIP}\n${BEFORE}` : TIP };
        if (args[0] === "diff" && args.at(-1) === TIP) return { ok: since !== undefined, out: since ?? "" };
        const said = {
          fetch: "",
          "rev-parse": DEV,
          "cat-file": "",
          diff: `${ONE.file}\n${TWO.file}`,
          log: "",
          "ls-remote": runs.some((r) => r.status !== "completed") ? `${TIP}\tx` : "",
          push: "",
        }[args[0]];
        if (args[0] === "push" && args.at(-1).startsWith(TIP)) all.push(run({ databaseId: 9 }));
        return { ok: said !== undefined, out: said ?? "" };
      },
      gh(args) {
        calls.push(args.join(" "));
        const id = Number(args[2]);
        if (args[1] === "list") return { ok: true, out: JSON.stringify(list(args)) };
        if (args[1] === "rerun") attempts[id] = (attempts[id] ?? 0) + 1;
        if (unpaid && args[0] === "api")
          return { ok: true, out: "The job was not started because recent account payments have failed" };
        if (unpaid && args.at(-1) === "jobs")
          return {
            ok: true,
            out: JSON.stringify({ jobs: [{ databaseId: 7, conclusion: "failure", steps: [] }] }),
          };
        if (args[1] === "view") {
          const state = { status: "completed", conclusion: "success", attempt: 1 + (attempts[id] ?? 0) };
          return { ok: true, out: JSON.stringify(state) };
        }
        if (args[1] === "download") {
          const v = verdictOf(id);
          if (!v) return { ok: false, out: "" };
          writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(v));
        }
        return { ok: ["rerun", "download"].includes(args[1]) || args[0] === "api", out: "" };
      },
      sleep: async (ms) => void (clock += ms),
      now: () => clock,
      log: () => {},
      pollMs: 1000,
      fileFindings: (findings) => ({
        ...{ filed: findings.map((f, i) => ({ key: f.key, id: `B-${900 + i}`, created: true })) },
        ...{ removed: [], pushed: null },
      }),
      board: () => ({ list: () => [], post: (text) => void posted.push(text), withdraw: () => {} }),
    },
  };
}
const check = (w, more = {}) =>
  ciCheck(
    {
      ...{ branch: "prd/t", tip: TIP, base: "dev", tier: "unit", noWorkflow: false, waitMin: 30 },
      standIn: (run, tier) => ({ no: `no stand-in for run ${run} at ${tier}` }),
      ...more,
    },
    w.io,
  );
const asked = (w) => w.calls.filter((c) => c.startsWith("push") && c.includes(`${TIP}:refs/heads/ci/`));

describe("which run it reads", () => {
  it("a finished green verdict on the tip starts none", async () => {
    const w = world({ runs: [run()], verdicts: { 1: verdict() } });
    expect(await check(w)).toMatchObject({ result: "passed", findings: [] });
    expect(asked(w)).toEqual([]);
  });

  it("a run still going is joined", async () => {
    const w = world({ runs: [run({ status: "in_progress" })], verdicts: { 1: verdict() } });
    expect(await check(w)).toMatchObject({ result: "passed" });
    expect(asked(w)).toEqual([]);
    expect(w.calls.some((c) => c.startsWith("run view 1 "))).toBe(true);
  });

  describe("a commit past one whose tests ran (RISA-5751)", () => {
    const past = (since, kind) =>
      world({
        ...{ since, runs: [run({ headSha: BEFORE })] },
        verdicts: { 1: verdict({ commit: BEFORE, kind }), 9: verdict({ runId: "9" }) },
      });

    it("that changed only docs starts none, and says whose verdict it stands on", async () => {
      const w = past("docs/garden.md");
      const a = await check(w);
      expect(a).toMatchObject({ result: "passed", findings: [] });
      expect(a.note).toContain(BEFORE.slice(0, 7));
      expect(asked(w)).toEqual([]);
    });

    it.each([
      ["changed code beside its docs", "docs/garden.md\nweb/one.ts", "green"],
      ["changed only docs, after a red", "docs/garden.md", "file"],
    ])("that %s asks for one", async (_, since, kind) => {
      const w = past(since, kind);
      const a = await check(w);
      expect(a).toMatchObject({ result: "passed" });
      expect(a.note).not.toContain(BEFORE.slice(0, 7));
      expect(asked(w)).toHaveLength(1);
    });
  });

  it("a landing that left its static check to the run asks for one, though a verdict is carried (RISA-5774)", async () => {
    const w = world({
      ...{ since: "docs/garden.md", runs: [run({ headSha: BEFORE })] },
      verdicts: { 1: verdict({ commit: BEFORE }), 9: verdict({ runId: "9" }) },
    });
    expect(await check(w, { staticTier: "unit" })).toMatchObject({ result: "passed" });
    expect(asked(w)).toHaveLength(1);
  });

  it("a landing that left its static check to the run never passes with none (RISA-5774)", async () => {
    const w = world({ verdicts: { 9: verdict({ runId: "9" }) } });
    expect(await check(w, { tier: "none", staticTier: "unit" })).toMatchObject({ result: "passed" });
    expect(asked(w)).toHaveLength(1);
    expect(await check(world(), { noWorkflow: true, staticTier: "unit" })).toMatchObject({
      result: "not-run",
    });
  });

  it("a landing that left its static check to the run needs that check done, not just the tier reached (RISA-5774)", async () => {
    const crashed = verdict({ kind: "flake", flaky: [ONE], infra: { jobs: ["static"], crash: "heap" } });
    const w = () => world({ runs: [run()], verdicts: { 1: [crashed, verdict()] } });
    expect(await check(w())).toMatchObject({ result: "passed" });
    const again = w();
    expect(await check(again, { staticTier: "unit" })).toMatchObject({ result: "passed", others: [] });
    expect(again.calls.some((c) => c.startsWith("run rerun"))).toBe(true);
    const dead = world({ runs: [run()], verdicts: { 1: crashed } });
    expect(await check(dead, { staticTier: "unit" })).toMatchObject({ result: "not-run" });
    expect(staticBy({ tip: TIP, base: "dev", tier: "unit", staticTier: "unit" }, w().io).github).toBe(false);
  });

  it("a run going at a higher tier is waited for, with no second one", async () => {
    const going = run({ status: "in_progress", headBranch: "ci/components/prd-t" });
    const w = world({
      runs: [going],
      verdicts: { 1: verdict({ tier: "components", ranTier: "components" }) },
    });
    expect(await check(w)).toMatchObject({ result: "passed" });
    expect(asked(w)).toEqual([]);
  });

  it("one that ends as this looks is taken, with no second one (RISA-5780)", async () => {
    const at = { headBranch: "ci/components/prd-t" };
    const w = world({ verdicts: { 1: verdict({ tier: "components", ranTier: "components" }) } });
    // Going when the verdicts are read, over by the time a run to join is looked for.
    let asks = 0;
    const gh = w.io.gh;
    w.io.gh = (args) => {
      if (args[1] !== "list") return gh(args);
      const going = asks++ === 0 ? { status: "in_progress", conclusion: "" } : {};
      return { ok: true, out: JSON.stringify([run({ ...at, ...going })]) };
    };
    expect(await check(w)).toMatchObject({ result: "passed" });
    expect(asked(w)).toEqual([]);
  });

  it("with neither, one is asked for", async () => {
    const w = world({ verdicts: { 9: verdict({ runId: "9" }) } });
    expect(await check(w)).toMatchObject({ result: "passed" });
    expect(asked(w)).toHaveLength(1);
  });

  it("the runs `ci cancel` ends are found under the project's own ref prefix (RISA-5770)", async () => {
    const dir = tempDir("ci-check-prefix-");
    try {
      const config = sampleFoldersConfig(dir);
      const tiers = join(dir, JSON.parse(readFileSync(config, "utf8")).paths.tierData);
      const data = { ...JSON.parse(readFileSync(tiers, "utf8")), refPrefix: "runs/ci/" };
      writeFileSync(tiers, JSON.stringify(data));
      vi.stubEnv("RISA_CONFIG", config);
      vi.resetModules();
      const { cancelRuns } = await import("../../ci/ci-runs.mjs");
      const ref = "runs/ci/unit/prd-t";
      const w = world({ runs: [run({ status: "in_progress", headBranch: ref })] });
      const gh = w.io.gh;
      w.io.gh = (args) =>
        args[1] === "cancel" ? (w.calls.push(args.join(" ")), { ok: true, out: "" }) : gh(args);
      expect(cancelRuns({ sha: TIP }, w.io)).toBe(0);
      expect(w.calls).toContain("run cancel 1");
      expect(w.calls.at(-1)).toBe("ls-remote origin refs/heads/runs/ci/*");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      removeTemp(dir);
    }
  });

  it.each([
    ["a project with no workflow", { noWorkflow: true }],
    ["a docs-only branch", { tier: "none" }],
  ])("%s asks for none and passes", async (_, more) => {
    const w = world();
    expect(await check(w, more)).toMatchObject({ result: "passed" });
    expect(w.calls).toEqual([]);
  });
});

describe("what a verdict blocks", () => {
  const red = (more = {}, trunk) =>
    world({ runs: [run()], verdicts: { 1: verdict({ kind: "file", ...more }) }, trunk });

  it("the branch's failures come with their messages, the trunk's are listed apart", async () => {
    const trunk = verdict({ commit: DEV, kind: "file", tests: [TWO] });
    const a = await check(red({ tests: [ONE, TWO] }, trunk));
    expect(a.result).toBe("failed");
    expect(a.findings).toEqual([{ where: ONE.file, what: "adds: expected 2, got 3" }]);
    expect(a.others.map((f) => f.where)).toEqual([TWO.file]);
  });

  it("says as it goes that it compares with the trunk, before the trunk's run is asked for (RISA-5672)", async () => {
    const w = world({ runs: [run()], verdicts: { 1: verdict({ kind: "file", tests: [ONE] }) } });
    const said = [];
    // The first word of the comparison comes with no answer yet, and by then no trunk verdict was read.
    w.io.log = (line) => said.push({ line, calls: w.calls.length });
    await check(w);
    const compared = said.findIndex(({ line }) => /compar/.test(line));
    expect(compared).toBeGreaterThan(-1);
    expect(said[compared].calls).toBeLessThan(w.calls.length);
    // Blame's own words go to the log too, not its JSON alone.
    expect(said.slice(compared + 1).some(({ line }) => line.startsWith("blame:"))).toBe(true);
  });

  it("failures that are all the trunk's pass, but for one on the brake list", async () => {
    const trunk = verdict({ commit: DEV, kind: "file", tests: [TWO] });
    expect(await check(red({ tests: [TWO] }, trunk))).toMatchObject({ result: "passed", findings: [] });
    const brake = { jobs: [], tests: [], files: [TWO.file] };
    const a = await check(red({ kind: "brake", tests: [TWO], brake }, trunk));
    expect(a).toMatchObject({ result: "failed", findings: [{ where: TWO.file }] });
  });

  it("a brake that is the trunk's leaves a notice naming its item", async () => {
    const brake = { jobs: [], tests: [], files: [TWO.file] };
    const trunk = verdict({ commit: DEV, kind: "brake", tests: [TWO], brake });
    const w = red({ kind: "brake", tests: [TWO], brake }, trunk);
    await check(w);
    expect(w.posted.map((text) => parseBrakeNotice(text))).toMatchObject([{ key: findingKey(TWO) }]);
    const other = red({ tests: [TWO] }, verdict({ commit: DEV, kind: "file", tests: [TWO] }));
    await check(other);
    expect(other.posted).toEqual([]);
  });

  it("a list cut short says so beside the failures it has", async () => {
    const failed = { jobs: ["unit"], files: [ONE.file], tests: [ONE], truncated: true, unnamedJobs: [] };
    const a = await check(red({ failed }));
    expect(a.result).toBe("failed");
    expect(a.findings.map((f) => f.where)).toEqual([ONE.file, "the run"]);
  });

  it("a flake passes, named", async () => {
    const a = await check(
      world({ runs: [run()], verdicts: { 1: verdict({ kind: "flake", flaky: [ONE] }) } }),
    );
    expect(a).toMatchObject({ result: "passed", others: [{ where: ONE.file }] });
  });
});

describe("a runner fault", () => {
  const reruns = (w) => w.calls.filter((c) => c.startsWith("run rerun"));
  const dead = verdict({ kind: "infra", infra: { jobs: ["unit (1)"] } });
  // A test of a file the branch left alone timed out in a shard the verdict calls starved.
  const slow = { job: "unit", file: "loops/slow.test.mjs", name: "waits" };
  const starved = verdict({
    kind: "file",
    tests: [{ ...slow, message: "Test timed out in 5000ms" }],
    starved: [{ speed: 4, files: [slow.file] }],
  });

  it.each([
    ["a run that died", dead],
    ["only starved failures", starved],
  ])("%s is rerun once and passes on the rerun's green", async (_, first) => {
    const w = world({ runs: [run()], verdicts: { 1: [first, verdict()] } });
    expect(await check(w)).toMatchObject({ result: "passed" });
    expect(reruns(w)).toHaveLength(1);
  });

  it.each([
    ["a run that died", dead],
    ["only starved failures", starved],
  ])("%s again is no pass", async (_, first) => {
    const w = world({ runs: [run()], verdicts: { 1: first } });
    expect(await check(w)).toMatchObject({ result: "not-run", findings: [] });
    expect(reruns(w)).toHaveLength(1);
  });

  it("a verdict that can't be read is no pass", async () => {
    const odd = world({ runs: [run()], verdicts: { 1: verdict({ kind: "purple" }) } });
    expect(await check(odd)).toMatchObject({ result: "not-run" });
    expect(await check(world())).toMatchObject({ result: "not-run" }); // the run it asked for left none
  });
});

describe("a run GitHub refused for billing (RISA-6077)", () => {
  const word = "the full check stands in";
  const standIn = () => ({ word });

  it("passes on what stands in for it, else is no pass and says what is missing", async () => {
    expect(await check(world({ unpaid: true }), { standIn })).toMatchObject({ result: "passed", note: word });
    const w = world({ unpaid: true });
    const none = await check(w);
    // Its ref goes, as a final verdict's does.
    expect(w.calls.filter((c) => c.endsWith("origin :refs/heads/ci/unit/prd-t"))).toHaveLength(1);
    expect(none).toMatchObject({ result: "not-run", note: "no stand-in for run 9 at unit" });
  });

  it("so does one whose rerun GitHub refused", async () => {
    const dead = verdict({ kind: "infra", infra: { jobs: ["unit (1)"] } });
    const w = world({ runs: [run()], verdicts: { 1: [dead, null] }, unpaid: true });
    expect(await check(w, { standIn })).toMatchObject({ result: "passed", note: word });
  });

  it("nothing stands in for a run GitHub made, nor for one that left no verdict otherwise", async () => {
    const red = verdict({ kind: "file", tests: [ONE] });
    const w = world({ runs: [run()], verdicts: { 1: red }, unpaid: true });
    expect(await check(w, { standIn })).toMatchObject({ result: "failed" });
    expect(await check(world(), { standIn })).toMatchObject({ result: "not-run" });
  });
});

describe("whose the static check is (RISA-5774)", () => {
  const by = (w, more = {}) =>
    staticBy({ tip: TIP, base: "dev", tier: "unit", staticTier: "unit", ...more }, w.io);

  it.each([
    ["a run to come at the tier", world(), {}, true],
    ["a verdict on the tip itself", world({ runs: [run()], verdicts: { 1: verdict() } }), {}, true],
    ["a run below the tier", world(), { staticTier: "components" }, false],
    ["no run at all", world(), { tier: "none" }, false],
  ])("%s", (_, w, more, github) => {
    expect(by(w, more).github).toBe(github);
  });

  it("a verdict carried past docs leaves it here", () => {
    const carried = (kind) =>
      world({
        ...{ since: "docs/garden.md", runs: [run({ headSha: BEFORE })] },
        verdicts: { 1: verdict({ commit: BEFORE, kind }) },
      });
    expect(by(carried("green"))).toMatchObject({ github: false });
    expect(by(carried("file")).github).toBe(true); // a red isn't carried: a new run is due
  });

  it("a GitHub that can't be read leaves it here", () => {
    const w = world();
    w.io.gh = () => ({ ok: false, out: "" });
    expect(by(w).github).toBe(false);
  });
});
