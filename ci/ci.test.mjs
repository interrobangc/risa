// `pnpm prd ci`, the tiers and the verdict file, against a fake git and gh: the
// ref for each tier, reuse and re-push, the wait's exit codes, when the ref goes,
// and what reads as unknown. The verdict is read only as a file; how the
// project's CI builds one is its own test (verdict.test.mjs).
import { existsSync, mkdirSync, readFileSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, describe, expect, it, vi } from "vitest";

import {
  EXIT,
  ciStatus,
  exitFor,
  main,
  forcedFlakeCommit,
  narrowedCommit,
  parseRunArgs,
  requestRun,
  latestVerdict,
  verdictLines,
} from "./ci.mjs";
import { brakeNotice, sweepFixedNotices } from "./brake-notice.mjs";
import { parseReadArgs, resolve } from "./ci-args.mjs";
import { GIT_SSH_DEFAULT, gitEnv, runWaits } from "./ci-io.mjs";
import { trunkBranch } from "./ci-blame.mjs";
import {
  cancelRuns,
  commitRuns,
  findTipVerdict,
  findTrunkVerdict,
  findVerdict,
  isVerdict,
} from "./ci-runs.mjs";
import { findingKey } from "./finding-key.mjs";
import { tierData, tierDataProblems, tiersFrom } from "./tier-data.mjs";
import { fixtureTierData, sampleFoldersConfig } from "../loops/test-support/config-fixture.mjs";
import { backlogIds } from "../loops/config/config.ts";
import { docBudgetHook } from "../loops/config/hooks.ts";

// The made-up files sit in the sample project's folders: the check plan reads its rules there.
const CONFIG_DIR = tempDir("ci-config-");
process.env.RISA_CONFIG = sampleFoldersConfig(CONFIG_DIR);
afterAll(() => removeTemp(CONFIG_DIR));

const { TIERS, ciRefName, jobsFor, narrowedJobs, parseCiRef } = tierData();

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const REF = "ci/unit/slice-t-2";
const green = { version: 1, commit: SHA, runId: "7", tier: "unit", kind: "green", failed: { jobs: [] } };
const running = {
  databaseId: 7,
  headSha: SHA,
  headBranch: REF,
  workflowName: "CI",
  status: "in_progress",
  createdAt: "2026-11-22T10:00:00Z",
  url: "https://example.test/7",
};

/** A fake world: the ref's SHA, the runs, each run's state and verdict. */
function world({
  at = "",
  runs = [],
  afterPush = [running],
  view = { status: "completed", conclusion: "success" },
  verdict = green,
  reachable = true,
} = {}) {
  const calls = /** @type {string[]} */ ([]);
  let pushed = false;
  /** @type {string[]} */ const lines = [];
  let clock = 0;
  const io = {
    git(/** @type {string[]} */ args) {
      calls.push(`git ${args.join(" ")}`);
      if (args[0] === "ls-remote")
        return reachable ? { ok: true, out: at ? `${at}\trefs/heads/${REF}` : "" } : { ok: false, out: "" };
      if (args[0] === "push") {
        pushed = !args.at(-1)?.startsWith(":");
        return { ok: true, out: "" };
      }
      if (args[0] === "branch") return { ok: true, out: "slice/t/2" };
      if (args[0] === "rev-parse") return { ok: true, out: SHA };
      return { ok: false, out: "" };
    },
    gh(/** @type {string[]} */ args) {
      calls.push(`gh ${args.join(" ")}`);
      if (!reachable) return { ok: false, out: "" };
      if (args[1] === "list")
        return { ok: true, out: JSON.stringify(pushed ? [...afterPush, ...runs] : runs) };
      if (args[1] === "view") return { ok: true, out: JSON.stringify(view) };
      if (args[1] === "download") {
        if (!verdict) return { ok: false, out: "" };
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(verdict));
        return { ok: true, out: "" };
      }
      return { ok: false, out: "" };
    },
    sleep: async (/** @type {number} */ ms) => {
      clock += ms;
    },
    now: () => clock,
    log: (/** @type {string} */ l) => lines.push(l),
    pollMs: 1000,
  };
  const pushes = () => calls.filter((c) => c.startsWith("git push"));
  return { io, calls, lines, pushes };
}

const request = (/** @type {any} */ w, waitMin = /** @type {number | null} */ (5)) =>
  requestRun({ tier: "unit", branch: "slice/t/2", sha: SHA, waitMin }, w.io);

describe("the branch a request names", () => {
  it("is read at origin when only origin has it, fetched first, under its own name (RISA-4238)", () => {
    const asked = /** @type {string[]} */ ([]);
    const io = (/** @type {boolean} */ there) =>
      /** @type {any} */ ({
        git(/** @type {string[]} */ args) {
          asked.push(args[0] === "fetch" ? "fetch" : String(args.at(-1)));
          if (args[0] === "fetch") return { ok: there, out: "" };
          return args.at(-1)?.startsWith("refs/remotes/origin/")
            ? { ok: true, out: SHA }
            : { ok: false, out: "" };
        },
      });
    const branch = "rc/20261216-0054";
    expect(resolve(io(true), branch)).toEqual({ branch, sha: SHA });
    expect(asked).toEqual([`${branch}^{commit}`, "fetch", `refs/remotes/origin/${branch}^{commit}`]);
    expect(() => resolve(io(false), branch)).toThrow(/no such branch.*rc\/20261216-0054/);
  });
});

describe("the tiers", () => {
  it("name a ref for each tier", () => {
    expect(TIERS.map((t) => ciRefName(t, "slice/test-gates/2"))).toEqual([
      "ci/static/slice-test-gates-2",
      "ci/unit/slice-test-gates-2",
      "ci/integration/slice-test-gates-2",
      "ci/components/slice-test-gates-2",
      "ci/full/slice-test-gates-2",
      "ci/candidate/slice-test-gates-2",
      "ci/release/slice-test-gates-2",
    ]);
    expect(parseCiRef("ci/unit/slice-t-2")).toEqual({ tier: "unit", name: "slice-t-2" });
    expect(parseCiRef("ci/nope/x")).toBeNull();
    expect(() => ciRefName("nope", "x")).toThrow(/unknown tier/);
  });

  it("include the ones before, and full adds the build job", () => {
    expect(jobsFor("static")).toEqual({ jobs: ["static"], ranTier: "static" });
    expect(jobsFor("unit").jobs).toEqual(["static", "unit-1", "unit-2"]);
    expect(jobsFor("components").jobs).toEqual([
      "static",
      "unit-1",
      "unit-2",
      "integration",
      "components-1",
      "components-2",
      "components-3",
    ]);
    expect(jobsFor("full")).toEqual({
      jobs: [
        "static",
        "unit-1",
        "unit-2",
        "integration",
        "components-1",
        "components-2",
        "components-3",
        "build",
      ],
      ranTier: "full",
    });
    expect(jobsFor("candidate")).toEqual({
      jobs: [
        "static",
        "unit-1",
        "unit-2",
        "integration",
        "components-1",
        "components-2",
        "components-3",
        "build",
        "browser",
      ],
      ranTier: "candidate",
    });
  });
});

describe("the trunk's verdicts", () => {
  const trunkRun = (/** @type {any} */ over = {}) => ({
    ...running,
    databaseId: 9,
    headBranch: trunkBranch(),
    status: "completed",
    conclusion: "success",
    ...over,
  });
  const find = (/** @type {any} */ opts, accept = undefined) => {
    const w = world(opts);
    return { w, found: findTrunkVerdict({ sha: SHA, ...(accept ? { accept } : {}) }, w.io) };
  };

  it("finds a push run on the trunk for the commit and reads its verdict", () => {
    const { w, found } = find({ runs: [trunkRun()] });
    expect(found?.verdict).toEqual(green);
    expect(found?.run?.databaseId).toBe(9);
    expect(w.calls.filter((c) => c.startsWith("gh run download"))).toHaveLength(1);
  });

  it("never takes a ci/ ref's run on the same commit for the trunk's", () => {
    const { found } = find({ runs: [trunkRun({ headBranch: REF })] });
    expect(found).toEqual({ verdict: null, run: null });
  });

  it.each([
    ["a cancelled run", { conclusion: "cancelled" }, null],
    ["a run still going", { status: "in_progress", conclusion: null }, green],
  ])("gives no verdict for %s", (_name, over, verdict) => {
    const { found } = find({ runs: [trunkRun(over)], verdict });
    expect(found).toEqual({ verdict: null, run: null });
  });

  it("passes over a verdict the caller doesn't accept, or one for another commit", () => {
    expect(find({ runs: [trunkRun()] }, () => false).found?.verdict).toBeNull();
    expect(find({ runs: [trunkRun()], verdict: { ...green, commit: OTHER } }).found?.verdict).toBeNull();
  });

  it("reads an unreadable run list as null", () => {
    expect(find({ runs: [trunkRun()], reachable: false }).found).toBeNull();
  });

  it("takes the tier data's trunkTier, else the first tier", () => {
    const data = JSON.parse(fixtureTierData().text);
    expect(tiersFrom(data).TRUNK_TIER).toBe(TIERS[0]);
    expect(tiersFrom({ ...data, trunkTier: "unit" }).TRUNK_TIER).toBe("unit");
    expect(tierDataProblems({ ...data, trunkTier: "nope" })).toEqual(["trunkTier: must be one of the tiers"]);
  });
});

describe("a verdict file", () => {
  const FIXTURES = new URL("./verdict.fixtures/", import.meta.url);

  it("reads each fixture, and refuses another version or a missing field", () => {
    const names = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names)
      expect(isVerdict(JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")))).toBe(true);
    expect(isVerdict(green)).toBe(true);
    expect(isVerdict({ ...green, version: 2 })).toBe(false);
    expect(isVerdict({ ...green, kind: undefined })).toBe(false);
    expect(isVerdict(null)).toBe(false);
  });

  it("still prints what an older verdict left out", () => {
    const old = { kind: "green", tier: "full", commit: SHA, runId: "1", ranTier: "integration" };
    const lines = verdictLines({ ...old, notBuilt: ["components", "full"] }).join("\n");
    expect(lines).toMatch(/not built yet, so not run: components, full/);
  });

  it("names a time verdict's kind and each timed step past its aim", () => {
    const v = JSON.parse(readFileSync(new URL("branch-time-failure.json", FIXTURES), "utf8"));
    const warned = {
      job: "components-2",
      measure: "components",
      seconds: 330,
      verdict: "warn",
      armed: false,
    };
    const lines = verdictLines({ ...v, time: { ...v.time, breaches: [...v.time.breaches, warned] } });
    expect(lines[0]).toMatch(/^verdict: time · unit · /);
    expect(lines).toContain("  time: unit-1 (unit) 400 s, fail");
    expect(lines).toContain("  time: components-2 (components) 330 s, warn, not armed");
    expect(exitFor("time")).toBe(EXIT.green);
  });

  it("prints a time breach's detail lines under its line, in order", () => {
    const v = JSON.parse(readFileSync(new URL("branch-time-failure.json", FIXTURES), "utf8"));
    const first = {
      job: "components-1",
      measure: "components",
      seconds: 420,
      verdict: "fail",
      detail: ["total 420 s over ceiling 300 s", "new: a.test.tsx 40 s, 12 tests"],
    };
    const next = { job: "components-2", measure: "components", seconds: 330, verdict: "fail" };
    const lines = verdictLines({ ...v, time: { ...v.time, breaches: [first, next] } });
    const at = lines.indexOf("  time: components-1 (components) 420 s, fail");
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 4)).toEqual([
      "    total 420 s over ceiling 300 s",
      "    new: a.test.tsx 40 s, 12 tests",
      "  time: components-2 (components) 330 s, fail",
    ]);
  });

  it("prints a breach with no, empty, malformed or mixed detail as before", () => {
    const v = JSON.parse(readFileSync(new URL("branch-time-failure.json", FIXTURES), "utf8"));
    const base = { job: "unit-1", measure: "unit", seconds: 400, verdict: "fail" };
    const printed = (/** @type {unknown} */ detail) =>
      verdictLines({ ...v, time: { ...v.time, breaches: [{ ...base, detail }] } }).filter((l) =>
        /^ {2}time: |^ {4}/.test(l),
      );
    const plain = ["  time: unit-1 (unit) 400 s, fail"];
    expect(printed(undefined)).toEqual(plain);
    expect(printed([])).toEqual(plain);
    expect(printed("total 400 s")).toEqual(plain);
    expect(printed({ 0: "x" })).toEqual(plain);
    expect(printed(null)).toEqual(plain);
    expect(printed([3, "kept", null, { a: 1 }])).toEqual([...plain, "    kept"]);
  });
});

describe("ci run", () => {
  it("parses its arguments", () => {
    expect(parseRunArgs(["unit"])).toEqual({
      tier: "unit",
      ref: null,
      sha: null,
      waitMin: null,
      files: [],
      forceFlake: null,
    });
    expect(parseRunArgs(["full", "--ref", "prd/t", "--wait"])).toEqual({
      tier: "full",
      ref: "prd/t",
      sha: null,
      waitMin: 30,
      files: [],
      forceFlake: null,
    });
    expect(parseRunArgs(["unit", "--wait", "5"]).waitMin).toBe(5);
    expect(() => parseRunArgs(["nope"])).toThrow(/needs a tier/);
    expect(() => parseRunArgs(["unit", "--sha", "abc"])).toThrow(/whole commit/);
    expect(() => parseRunArgs(["unit", "--bad"])).toThrow(/unknown argument/);
  });

  it("exits 0 on green and deletes the ref after the verdict", async () => {
    const w = world();
    expect(await request(w)).toBe(EXIT.green);
    expect(w.pushes()).toEqual([
      `git push --force-with-lease=refs/heads/${REF}: origin ${SHA}:refs/heads/${REF}`,
      `git push --force-with-lease=refs/heads/${REF}:${SHA} origin :refs/heads/${REF}`,
    ]);
    expect(w.lines.join("\n")).toMatch(/verdict: green/);
  });

  it("reads a stored time verdict as green: exit 0 and a success commit status (RISA-2926)", async () => {
    const status = (/** @type {any} */ w) => w.calls.find((c) => c.includes("/statuses/")) ?? "";
    const time = world({ verdict: { ...green, kind: "time", time: { breaches: [] } } });
    expect(await request(time)).toBe(EXIT.green);
    expect(status(time)).toContain("state=success");
    const failed = world({
      verdict: { ...green, kind: "file", failed: { jobs: ["unit"], files: [], tests: [] } },
      view: { status: "completed", conclusion: "failure" },
    });
    expect(await request(failed)).toBe(EXIT.file);
    expect(status(failed)).toContain("state=failure");
  });

  it("exits by kind on a failed verdict, and still deletes the ref", async () => {
    const w = world({
      verdict: { ...green, kind: "file", failed: { jobs: ["unit"], files: [], tests: [] } },
      view: { status: "completed", conclusion: "failure" },
    });
    expect(await request(w)).toBe(EXIT.file);
    expect(w.pushes().at(-1)).toContain(`origin :refs/heads/${REF}`);
  });

  it("exits 75 at the timeout and keeps the ref", async () => {
    const w = world({ view: { status: "in_progress" } });
    expect(await request(w, 1)).toBe(EXIT.timeout);
    expect(w.pushes()).toHaveLength(1);
    expect(w.lines.at(-1)).toMatch(/is kept/);
  });

  it("returns after the push without --wait, keeping the ref", async () => {
    const w = world();
    expect(await request(w, null)).toBe(EXIT.green);
    expect(w.pushes()).toHaveLength(1);
    expect(w.calls.some((c) => c.includes("run view"))).toBe(false);
  });

  it("reuses a live run when the ref is already at the commit", async () => {
    const w = world({ at: SHA, runs: [running], afterPush: [] });
    expect(await request(w)).toBe(EXIT.green);
    expect(w.pushes()).toEqual([
      `git push --force-with-lease=refs/heads/${REF}:${SHA} origin :refs/heads/${REF}`,
    ]);
    expect(w.lines[0]).toMatch(/already running/);
  });

  it("deletes and pushes again when the ref is at the commit with no live run", async () => {
    const done = { ...running, databaseId: 6, status: "completed", conclusion: "success" };
    const w = world({ at: SHA, runs: [done] });
    expect(await request(w)).toBe(EXIT.green);
    expect(w.pushes().slice(0, 2)).toEqual([
      `git push --force-with-lease=refs/heads/${REF}:${SHA} origin :refs/heads/${REF}`,
      `git push --force-with-lease=refs/heads/${REF}: origin ${SHA}:refs/heads/${REF}`,
    ]);
  });

  it("moves a ref at another commit, guarded by what it was", async () => {
    const w = world({ at: OTHER });
    await request(w);
    expect(w.pushes()[0]).toBe(
      `git push --force-with-lease=refs/heads/${REF}:${OTHER} origin ${SHA}:refs/heads/${REF}`,
    );
  });

  it.each([
    [
      "a cancelled run",
      { view: { status: "completed", conclusion: "cancelled" }, verdict: null },
      /cancelled/,
    ],
    ["a run with no verdict", { verdict: null }, /no verdict/],
    ["a verdict for another commit", { verdict: { ...green, commit: OTHER } }, /another commit/],
  ])("reads %s as unknown and keeps the ref", async (_name, opts, why) => {
    const w = world(/** @type {any} */ (opts));
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/^verdict: unknown/);
    expect(w.lines.at(-1)).toMatch(why);
    expect(w.pushes()).toHaveLength(1);
  });

  describe("a verdict missing when the run completes (RISA-1434)", () => {
    const downloads = (/** @type {any} */ w) =>
      w.calls.filter((/** @type {string} */ c) => c.startsWith("gh run download"));
    /** A world whose download fails `misses` times before it works. */
    const lagging = (/** @type {number} */ misses, opts = {}) => {
      const w = world(opts);
      const gh = w.io.gh;
      let failed = 0;
      w.io.gh = (args) =>
        args[1] === "download" && failed++ < misses
          ? (w.calls.push(`gh ${args.join(" ")}`), { ok: false, out: "" })
          : gh(args);
      return w;
    };

    it("rereads a download that fails once and takes the green verdict", async () => {
      const w = lagging(1);
      expect(await request(w)).toBe(EXIT.green);
      expect(downloads(w)).toHaveLength(2);
      expect(w.lines.at(-1)).not.toMatch(/unknown/);
    });

    it("reads unknown after a bounded number of tries, a poll apart", async () => {
      const w = lagging(Infinity);
      const start = w.io.now();
      expect(await request(w)).toBe(EXIT.unknown);
      expect(w.lines.at(-1)).toMatch(/no verdict/);
      expect(downloads(w)).toHaveLength(4);
      expect(w.io.now() - start).toBe(3 * w.io.pollMs);
      expect(w.pushes()).toHaveLength(1);
    });

    it("reads a verdict for another commit as unknown without rereading", async () => {
      const w = world({ verdict: { ...green, commit: OTHER } });
      expect(await request(w)).toBe(EXIT.unknown);
      expect(w.lines.at(-1)).toMatch(/another commit/);
      expect(downloads(w)).toHaveLength(1);
    });
  });

  // RISA-1681, RISA-1647: a push that drops is tried again; one that still fails says git's reason.
  describe("a push that fails", () => {
    /** A world whose push of the ref answers from ERRS in turn (null: it lands). */
    const flaky = (/** @type {(string | null)[]} */ errs) => {
      const w = world();
      const git = w.io.git;
      /** @type {number[]} */ const sleeps = [];
      const sleep = w.io.sleep;
      w.io.sleep = async (ms) => (sleeps.push(ms), sleep(ms));
      let n = 0;
      w.io.git = (args) => {
        if (args[0] !== "push" || args.at(-1)?.startsWith(":")) return git(args);
        const err = errs[Math.min(n++, errs.length - 1)];
        if (err === null) return git(args);
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: false, out: "", err };
      };
      return { w, sleeps };
    };
    const DROP = "Connection closed by 140.82.121.3 port 22 … fatal: Could not read from remote repository.";
    const toRef = (/** @type {any} */ w) =>
      w.pushes().filter((/** @type {string} */ c) => !c.includes(" origin :refs/"));

    it("is tried again after a drop, a wait apart, and the run goes on", async () => {
      const { w, sleeps } = flaky([DROP, DROP, null]);
      expect(await request(w, null)).toBe(EXIT.green);
      expect(toRef(w)).toHaveLength(3);
      expect(sleeps.slice(0, 2)).toEqual([2000, 5000]);
      expect(w.lines).toContain(`pushed ${SHA.slice(0, 8)} to ${REF}`);
    });

    it("gives up after three tries, the verdict naming git's error", async () => {
      const { w } = flaky([DROP]);
      expect(await request(w)).toBe(EXIT.unknown);
      expect(toRef(w)).toHaveLength(3);
      expect(w.lines.at(-1)).toBe(`verdict: unknown (could not push ${REF}: ${DROP})`);
    });

    it("is tried once when GitHub refuses the push", async () => {
      const { w } = flaky([`To github.com:o/r.git … ! [remote rejected] ${SHA} -> ${REF} (hook declined)`]);
      expect(await request(w)).toBe(EXIT.unknown);
      expect(toRef(w)).toHaveLength(1);
      expect(w.lines.at(-1)).toContain("hook declined");
    });
  });

  // RISA-2251: two `ci run`s at once; the second's lease is stale after the first's push.
  describe("a push whose lease another call made stale", () => {
    const OLD = "c".repeat(40);
    const STALE = `To github.com:o/r.git … ! [rejected] ${SHA} -> ${REF} (stale info)`;
    /** A world whose ref reads from ATS in turn and whose pushes of the ref answer from ERRS. */
    const raced = (/** @type {string[]} */ ats, /** @type {(string | null)[]} */ errs, opts = {}) => {
      const w = world(opts);
      const git = w.io.git;
      /** @type {number[]} */ const sleeps = [];
      const sleep = w.io.sleep;
      w.io.sleep = async (ms) => (sleeps.push(ms), sleep(ms));
      let reads = 0;
      let n = 0;
      w.io.git = (args) => {
        if (args[0] === "ls-remote") {
          w.calls.push(`git ${args.join(" ")}`);
          return { ok: true, out: `${ats[Math.min(reads++, ats.length - 1)]}\trefs/heads/${REF}` };
        }
        if (args[0] !== "push" || args.at(-1)?.startsWith(":")) return git(args);
        const err = errs[Math.min(n++, errs.length - 1)];
        if (err === null) return git(args);
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: false, out: "", err };
      };
      const toRef = () => w.pushes().filter((c) => !c.includes(" origin :refs/"));
      return { w, sleeps, toRef };
    };

    it("joins the run the other call started on the commit", async () => {
      const { w, sleeps, toRef } = raced([OLD, SHA], [STALE], { runs: [running], afterPush: [] });
      expect(await request(w)).toBe(EXIT.green);
      expect(toRef()).toHaveLength(1);
      expect(w.lines).toContain(`another call moved ${REF}; reading it again`);
      expect(w.lines).toContain(`${REF} is already running this commit: run 7`);
      expect(w.lines.join("\n")).not.toMatch(/could not push/);
      expect(w.lines.join("\n")).toMatch(/verdict: green/);
      expect(sleeps).toEqual([]);
    });

    it("moves the ref from where the other call left it, under a new lease", async () => {
      const { w, toRef } = raced([OLD, OTHER], [STALE, null]);
      expect(await request(w, null)).toBe(EXIT.green);
      expect(toRef()).toEqual([
        `git push --force-with-lease=refs/heads/${REF}:${OLD} origin ${SHA}:refs/heads/${REF}`,
        `git push --force-with-lease=refs/heads/${REF}:${OTHER} origin ${SHA}:refs/heads/${REF}`,
      ]);
      expect(w.lines).toContain(`pushed ${SHA.slice(0, 8)} to ${REF}`);
    });

    it("gives up after three reads, each push under a lease, without waiting", async () => {
      const { w, sleeps, toRef } = raced([OLD], [STALE]);
      expect(await request(w)).toBe(EXIT.unknown);
      expect(toRef()).toHaveLength(3);
      expect(toRef().every((c) => c.includes(`--force-with-lease=refs/heads/${REF}:${OLD} `))).toBe(true);
      expect(w.lines.at(-1)).toBe(`verdict: unknown (could not push ${REF}: ${STALE})`);
      expect(sleeps).toEqual([]);
    });
  });

  // Codex P2 on PR #944: the env var would override the operator's own ssh, losing its identity.
  describe("git's ssh", () => {
    const repo = tempDir("ci-ssh-");
    afterAll(() => removeTemp(repo));
    runGroup("git", ["init", "-q", repo]);
    const { GIT_SSH_COMMAND: _c, GIT_SSH: _s, ...rest } = process.env;
    const env = { ...rest, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const ssh = (/** @type {any} */ e) => gitEnv(["-C", repo, "push"], e).GIT_SSH_COMMAND;

    it("gets timeouts only when the operator named no ssh of their own", () => {
      expect(ssh(env)).toBe(GIT_SSH_DEFAULT);
      expect(ssh({ ...env, GIT_SSH_COMMAND: "ssh -i my-key" })).toBe("ssh -i my-key");
      expect(ssh({ ...env, GIT_SSH: "/usr/local/bin/my-ssh" })).toBeUndefined();
      runGroup("git", ["-C", repo, "config", "core.sshCommand", "ssh -i my-key"]);
      expect(ssh(env)).toBeUndefined();
    });
  });

  it("reads an unreachable GitHub as unknown and pushes nothing", async () => {
    const w = world({ reachable: false });
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines).toEqual(["verdict: unknown (GitHub can't be reached)"]);
    expect(w.pushes()).toEqual([]);
  });

  it("reads GitHub going away during the wait as unknown and keeps the ref", async () => {
    const w = world();
    const gh = w.io.gh;
    w.io.gh = (args) => (args[1] === "view" ? { ok: false, out: "" } : gh(args));
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/can't be reached; the ref is kept/);
    expect(w.pushes()).toHaveLength(1);
  });

  it("finds runs without --workflow, which 404s off the default branch, and ignores other workflows", async () => {
    const w = world({ at: SHA, runs: [{ ...running, workflowName: "Deploy" }] });
    await request(w);
    expect(w.calls.some((c) => c.includes("--workflow"))).toBe(false);
    expect(w.lines[0]).not.toMatch(/already running/);
  });

  describe("a push whose run doesn't start: one dispatch on the ref (RISA-2013)", () => {
    const DISPATCH = `gh workflow run CI --ref ${REF}`;
    /** A world whose push starts no run; the dispatch answers DISPATCHED and then lists RUNS. */
    function lateWorld(
      /** @type {{ ok: boolean, out: string, err?: string }} */ dispatched,
      /** @type {any[]} */ runs = [],
    ) {
      const w = world({ afterPush: [] });
      const gh = w.io.gh;
      let after = false;
      w.io.gh = (args) => {
        if (args[0] === "workflow") {
          w.calls.push(`gh ${args.join(" ")}`);
          after = dispatched.ok;
          return dispatched;
        }
        if (after && args[1] === "list") return { ok: true, out: JSON.stringify(runs) };
        return gh(args);
      };
      return w;
    }

    it("follows the run the dispatch starts to its verdict", async () => {
      const w = lateWorld({ ok: true, out: "" }, [{ ...running, databaseId: 8 }]);
      expect(await request(w)).toBe(EXIT.green);
      expect(w.calls.filter((c) => c === DISPATCH)).toHaveLength(1);
      expect(w.calls).toContain("gh run view 8 --json status,conclusion,url,attempt");
      expect(w.lines.join("\n")).toMatch(/verdict: green/);
    });

    it.each([
      ["no run appears after it", { ok: true, out: "" }, /a dispatch was tried; the ref/],
      [
        "it fails",
        { ok: false, out: "", err: "could not find any workflows named CI" },
        /a dispatch was tried: could not find any workflows named CI/,
      ],
    ])("reads it as unknown when %s", async (_name, dispatched, names) => {
      const w = lateWorld(dispatched);
      expect(await request(w)).toBe(EXIT.unknown);
      expect(w.calls.filter((c) => c === DISPATCH)).toHaveLength(1);
      expect(w.lines.at(-1)).toMatch(new RegExp(`no run started for ${REF}`));
      expect(w.lines.at(-1)).toMatch(names);
    });

    it("never dispatches when the push's run starts in time", async () => {
      const w = world();
      expect(await request(w)).toBe(EXIT.green);
      expect(w.calls.some((c) => c.startsWith("gh workflow"))).toBe(false);
    });
  });

  it("finds its run when GitHub's --branch listing lags behind the unfiltered one (RISA-1700)", async () => {
    const w = world();
    const gh = w.io.gh;
    w.io.gh = (args) =>
      args[1] === "list" && args.includes("--branch") ? { ok: true, out: "[]" } : gh(args);
    expect(await request(w)).toBe(EXIT.green);
    expect(w.lines.join("\n")).not.toMatch(/no run started/);
  });

  it("keeps the unfiltered listing to its own ref", async () => {
    const w = world({ afterPush: [{ ...running, headBranch: "ci/unit/slice-other-1" }] });
    const gh = w.io.gh;
    w.io.gh = (args) =>
      args[1] === "list" && args.includes("--branch") ? { ok: true, out: "[]" } : gh(args);
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/no run started/);
  });
});

describe("ci run and the doc budget (RISA-2550)", () => {
  // A fixture project: the sample config with a docBudget hook stub, which records its
  // arguments and answers as the project's budget would (its lines, its exit).
  const hookDir = join(CONFIG_DIR, "budget");
  mkdirSync(hookDir, { recursive: true });
  writeFileSync(
    join(hookDir, "budget.sh"),
    'd=$(dirname "$0"); echo "$*" > "$d/args"; cat "$d/lines"; exit "$(cat "$d/code")"\n',
  );
  const withHook = join(CONFIG_DIR, "budget-risa.json");
  const raw = JSON.parse(readFileSync(/** @type {string} */ (process.env.RISA_CONFIG), "utf8"));
  writeFileSync(
    withHook,
    JSON.stringify({ ...raw, hooks: { ...raw.hooks, docBudget: `sh ${join(hookDir, "budget.sh")}` } }),
  );
  const OVER = "docs/domain/timeline.md: 10276 B, over its 10240 B";

  /** The fake world, its docBudget the real hook runner on CONFIG (the hook answering LINES, CODE). */
  function budgeted(/** @type {string} */ config, lines = "", code = 0) {
    writeFileSync(join(hookDir, "lines"), lines);
    writeFileSync(join(hookDir, "code"), String(code));
    writeFileSync(join(hookDir, "args"), "");
    const w = world();
    const io = /** @type {any} */ (w.io);
    /** @type {any[]} */ const answers = [];
    io.docBudget = (/** @type {string} */ head, /** @type {string} */ trunk) => {
      const r = docBudgetHook(head, {
        trunk,
        repo: "/the/main",
        env: { ...process.env, RISA_CONFIG: config },
      });
      answers.push(r);
      return r;
    };
    return { ...w, answers };
  }

  it("refuses a tip over its budget before requesting a run, naming the doc, its size and its budget", async () => {
    const w = budgeted(withHook, `${OVER}\n`, 1);
    expect(await main(["run", "unit", "--wait", "5"], w.io)).toBe(EXIT.usage);
    expect(w.pushes()).toEqual([]);
    expect(w.calls.filter((c) => c.startsWith("gh "))).toEqual([]);
    expect(w.lines).toContain(OVER);
    expect(readFileSync(join(hookDir, "args"), "utf8").trim()).toBe(
      `land ${trunkBranch()} --head ${SHA} --repo /the/main`,
    );
  });

  it("requests the run as before when the tip is within its budget", async () => {
    const w = budgeted(withHook, "", 0);
    expect(await main(["run", "unit", "--wait", "5"], w.io)).toBe(EXIT.green);
    expect(w.answers[0]?.status).toBe(0);
    expect(w.pushes()).toHaveLength(2);
  });

  it("requests the run as before when the project configures no budget", async () => {
    const w = budgeted(/** @type {string} */ (process.env.RISA_CONFIG), `${OVER}\n`, 1);
    expect(await main(["run", "unit", "--wait", "5"], w.io)).toBe(EXIT.green);
    expect(w.answers).toEqual([null]);
    expect(w.pushes()).toHaveLength(2);
  });
});

describe("a run cancelled after its verdict job finished (RISA-2025)", () => {
  /** The verdict a run wrote before its concurrency group cancelled it. */
  const written = JSON.parse(
    readFileSync(new URL("./verdict.fixtures/cancelled-after-verdict.json", import.meta.url), "utf8"),
  );
  const cancelledView = { status: "completed", conclusion: "cancelled" };
  const cancelledRun = (/** @type {any} */ over = {}) => ({
    ...running,
    status: "completed",
    conclusion: "cancelled",
    ...over,
  });

  it("reads a whole green verdict as green, in the wait and in findVerdict", async () => {
    const w = world({ view: cancelledView, verdict: written });
    expect(await request(w)).toBe(EXIT.green);
    expect(w.pushes().at(-1)).toContain(`origin :refs/heads/${REF}`);
    expect(findVerdict({ sha: SHA }, world({ runs: [cancelledRun()], verdict: written }).io)).toEqual({
      verdict: written,
      run: expect.objectContaining({ databaseId: 7 }),
    });
    const trunk = findTrunkVerdict(
      { sha: SHA },
      world({ runs: [cancelledRun({ databaseId: 9, headBranch: trunkBranch() })], verdict: written }).io,
    );
    expect(trunk?.verdict).toEqual(written);
  });

  it.each([
    ["no verdict", null],
    ["a verdict for another commit", { ...green, commit: OTHER }],
    ["a narrowed verdict", { ...green, narrowed: true }],
    ["the infra verdict of a run cut short", { ...green, kind: "infra" }],
    ["the red of a run cut short after one job failed (RISA-5770)", { ...green, kind: "file" }],
  ])("still reads a cancelled run with %s as cancelled", async (_name, verdict) => {
    const w = world({ view: cancelledView, verdict });
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/the run was cancelled/);
    expect(w.pushes()).toHaveLength(1);
    expect(findVerdict({ sha: SHA }, world({ runs: [cancelledRun()], verdict }).io)).toEqual({
      verdict: null,
      run: null,
    });
  });
});

describe("a run whose only failed jobs died in setup (RISA-4199)", () => {
  const died = (/** @type {number} */ n, step = "Initialize containers") => ({
    databaseId: 100 + n,
    name: `test (${n})`,
    conclusion: "failure",
    steps: [
      { name: "Set up job", conclusion: "success", number: 1 },
      { name: step, conclusion: "failure", number: 2 },
    ],
  });
  const passed = { databaseId: 101, name: "test (1)", conclusion: "success", steps: [] };
  const red = (failed = {}) => ({
    ...green,
    kind: "file",
    failed: { jobs: ["test"], files: [], tests: [], unnamedJobs: ["test"], ...failed },
  });
  const dead = { verdict: red(), jobs: [passed, died(5)] };

  /** A world whose run answers by attempt: each rerun moves to the next of ATTEMPTS. */
  const attemptsWorld = (/** @type {any[]} */ ...attempts) => {
    const w = world();
    const gh = w.io.gh;
    let at = 0;
    w.io.gh = (/** @type {string[]} */ args) => {
      const { verdict, jobs, conclusion = "failure" } = attempts[at];
      const answer = (/** @type {any} */ out) => {
        w.calls.push(`gh ${args.join(" ")}`);
        return { ok: true, out: JSON.stringify(out) };
      };
      if (args[1] === "rerun") {
        at++;
        return answer("");
      }
      if (args[1] === "view")
        return answer(
          args.includes("jobs") ? { jobs } : { status: "completed", conclusion, attempt: at + 1 },
        );
      if (args[1] === "download") {
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(verdict));
        return answer("");
      }
      return gh(args);
    };
    const count = (/** @type {RegExp} */ what) => w.calls.filter((c) => what.test(c)).length;
    /** @type {any[]} */ const recorded = [];
    Object.assign(w.io, { record: (/** @type {string} */ _k, /** @type {any} */ f) => recorded.push(f) });
    return { ...w, recorded, reruns: () => count(/^gh run rerun 7 --failed$/), count };
  };

  it("is rerun once, and its green rerun is the verdict", async () => {
    const w = attemptsWorld(dead, { verdict: green, jobs: [], conclusion: "success" });
    expect(await request(w)).toBe(EXIT.green);
    expect(w.reruns()).toBe(1);
    expect(w.lines.join("\n")).toContain("died before any test: test (5) (in Initialize containers)");
    expect(w.recorded).toEqual([expect.objectContaining({ verdict: "green", reran: true })]);
    // The green attempt's jobs are never read.
    expect(w.count(/--json jobs/)).toBe(1);
  });

  it("is infra, with no second rerun, when it dies again", async () => {
    const w = attemptsWorld(dead, dead, { verdict: green, jobs: [] });
    expect(await request(w)).toBe(EXIT.infra);
    expect(w.reruns()).toBe(1);
    expect(w.recorded).toEqual([expect.objectContaining({ verdict: "infra", reran: true })]);
    expect(w.count(/state=error/)).toBe(1);
  });

  const named = { job: "test", file: "web/x.test.ts", name: "fails" };
  it.each([
    ["a named failing test", { tests: [named], files: [named.file] }, [died(5), died(6, "Run tests")]],
    ["a failed job with no setup cause", {}, [died(5), died(6, "Run tests")]],
    [
      "a dead static job hiding a failed shard",
      { jobs: ["static"], unnamedJobs: ["static"] },
      [{ ...died(1, "Run actions/checkout@v7"), name: "static" }, died(6, "Run tests")],
    ],
    ["a shard cut short at its time limit", {}, [died(5), { ...died(6), conclusion: "cancelled" }]],
    ["jobs GitHub can't give", {}, undefined],
  ])("stays a file verdict with no rerun beside %s", async (_name, failed, jobs) => {
    const w = attemptsWorld({ verdict: red(failed), jobs });
    expect(await request(w)).toBe(EXIT.file);
    expect(w.reruns()).toBe(0);
    expect(w.recorded).toEqual([expect.objectContaining({ verdict: "file", reran: false })]);
  });

  it("leaves no verdict when it or its rerun is cancelled: a red of a run cut short is no answer (RISA-5770)", () => {
    const run = (/** @type {number} */ attempt) => ({
      ...running,
      status: "completed",
      conclusion: "cancelled",
      attempt,
    });
    const at = (/** @type {number} */ attempt) =>
      findVerdict({ sha: SHA }, world({ runs: [run(attempt)], verdict: red() }).io)?.verdict;
    expect(at(2)).toBeNull();
    expect(at(1)).toBeNull();
  });
});

describe("a run cut at its time limit in setup (RISA-4589)", () => {
  /** A world whose attempts each end cut there, but for the last, green when GREENS. */
  function hungWorld(greens = true) {
    const w = world();
    const gh = w.io.gh;
    let attempt = 1;
    const jobs = [
      {
        databaseId: 71,
        name: "components (5)",
        conclusion: "cancelled",
        steps: [{ name: "Run ./.github/actions/setup", conclusion: "cancelled", number: 1 }],
      },
    ];
    w.io.gh = (args) => {
      const cut = attempt === 1 || !greens;
      if (args[0] === "api")
        return { ok: true, out: "The job has exceeded the maximum execution time of 20m0s" };
      if (args[1] === "rerun") {
        w.calls.push(`gh ${args.join(" ")}`);
        attempt++;
        return { ok: true, out: "" };
      }
      if (args.at(-1) === "jobs") return { ok: true, out: JSON.stringify({ jobs }) };
      if (args[1] === "view") {
        const conclusion = cut ? "cancelled" : "success";
        return { ok: true, out: JSON.stringify({ status: "completed", conclusion, attempt }) };
      }
      return cut && args[1] === "download" ? { ok: false, out: "" } : gh(args);
    };
    return w;
  }
  const reruns = (/** @type {any} */ w) =>
    w.calls.filter((/** @type {string} */ c) => c.startsWith("gh run rerun"));

  it("is rerun once, and the rerun's verdict counts", async () => {
    const w = hungWorld();
    expect(await request(w)).toBe(EXIT.green);
    expect(reruns(w)).toHaveLength(1);
  });

  it("is infra, never unknown, when its rerun is cut there too", async () => {
    const w = hungWorld(false);
    expect(await request(w)).toBe(EXIT.infra);
    expect(reruns(w)).toHaveLength(1);
  });
});

describe("a followed run cancelled by a newer run of the same commit (RISA-2017)", () => {
  /** A world where run 7 completes cancelled with no verdict and AFTER also lists on the ref. */
  function cancelWorld(/** @type {any[]} */ after) {
    const w = world({ afterPush: [running, ...after] });
    const gh = w.io.gh;
    w.io.gh = (args) => {
      if (args[1] === "view") {
        w.calls.push(`gh ${args.join(" ")}`);
        const status =
          args[2] === "7"
            ? { status: "completed", conclusion: "cancelled" }
            : { status: "completed", conclusion: "success" };
        return { ok: true, out: JSON.stringify(status) };
      }
      if (args[1] === "download" && args[2] === "7") return { ok: false, out: "" };
      return gh(args);
    };
    return w;
  }
  const later = { createdAt: "2026-11-22T10:01:00Z" };

  it("follows the newer run on the ref and commit to its green verdict", async () => {
    const w = cancelWorld([{ ...running, ...later, databaseId: 8 }]);
    expect(await request(w)).toBe(EXIT.green);
    expect(w.calls).toContain("gh run view 8 --json status,conclusion,url,attempt");
    expect(w.lines.join("\n")).toMatch(/run 7 was cancelled by run 8/);
    expect(w.lines.join("\n")).toMatch(/verdict: green/);
  });

  it.each([
    ["no other run of the commit", []],
    ["only a newer run of another commit", [{ ...running, ...later, databaseId: 8, headSha: OTHER }]],
    ["only an older run of the commit", [{ ...running, databaseId: 6, createdAt: "2026-11-22T09:00:00Z" }]],
  ])("still reads the cancel as unknown with %s", async (_name, after) => {
    const w = cancelWorld(after);
    expect(await request(w)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/the run was cancelled/);
    expect(w.calls.some((c) => /run view [68] /.test(c))).toBe(false);
  });
});

describe("the runs on a commit (RISA-1712)", () => {
  const sha = "a".repeat(40);
  const run = (/** @type {number} */ id, headSha = sha) => ({ databaseId: id, headSha });
  /** @param {any} fresh @param {any} filtered */
  const lister = (fresh, filtered) => (/** @type {any} */ _io, /** @type {string[]} */ args) =>
    args.includes("--commit") ? filtered : fresh;

  it("merges the repo's newest runs, kept to the commit, with GitHub's --commit listing", () => {
    const got = commitRuns(
      /** @type {any} */ ({}),
      sha,
      lister([run(3), run(4, "b".repeat(40))], [run(3), run(1)]),
    );
    expect(got?.map((r) => r.databaseId)).toEqual([3, 1]);
  });

  it("is null only when neither listing can be read", () => {
    expect(commitRuns(/** @type {any} */ ({}), sha, lister(null, null))).toBeNull();
    expect(commitRuns(/** @type {any} */ ({}), sha, lister(null, [run(1)]))?.length).toBe(1);
    expect(commitRuns(/** @type {any} */ ({}), sha, lister([run(2)], null))?.length).toBe(1);
  });
});

describe("a commit's runs past GitHub's lagging --commit listing (RISA-1700)", () => {
  /** An io whose `gh run list --commit` lists nothing while the unfiltered listing shows the runs. */
  const lagging = (/** @type {any} */ io) => ({
    ...io,
    gh: (/** @type {string[]} */ args) =>
      args[1] === "list" && args.includes("--commit") ? { ok: true, out: "[]" } : io.gh(args),
  });
  const done = (/** @type {any} */ over = {}) => ({
    ...running,
    status: "completed",
    conclusion: "success",
    ...over,
  });

  it("finds a ci/ run's verdict, the tip's and the trunk's", () => {
    expect(findVerdict({ sha: SHA }, lagging(world({ runs: [done()] }).io))?.verdict).toEqual(green);
    const tip = findTipVerdict({ sha: SHA, tier: "unit" }, lagging(world({ runs: [done()] }).io));
    expect(tip?.verdict).toEqual(green);
    expect(tip?.run?.databaseId).toBe(7);
    const trunk = findTrunkVerdict(
      { sha: SHA },
      lagging(world({ runs: [done({ databaseId: 9, headBranch: trunkBranch() })] }).io),
    );
    expect(trunk?.verdict).toEqual(green);
    expect(trunk?.run?.databaseId).toBe(9);
  });

  it("reads null when neither listing can be read", () => {
    const io = () => world({ runs: [done()], reachable: false }).io;
    expect(findVerdict({ sha: SHA }, io())).toBeNull();
    expect(findTipVerdict({ sha: SHA, tier: "unit" }, io())).toBeNull();
    expect(findTrunkVerdict({ sha: SHA }, io())).toBeNull();
  });
});

describe("a narrowed run", () => {
  const NARROWED = "e".repeat(40);
  /** A git that builds the throwaway commit, on top of the fake world. */
  function narrowing(/** @type {any} */ opts = {}) {
    const w = world({
      afterPush: [{ ...running, headSha: NARROWED, headBranch: "x" }],
      verdict: {
        ...green,
        commit: NARROWED,
        target: SHA,
        narrowed: true,
        narrowedFiles: ["a.test.ts"],
      },
      ...opts,
    });
    const git = w.io.git;
    /** @type {Record<string, string>} */ const inputs = {};
    w.io.git = (args, input) => {
      if (input !== undefined) inputs[args[0] ?? ""] = input;
      const plumbing = {
        "cat-file": "",
        "hash-object": "blob1",
        "ls-tree": "100644 blob old\tREADME.md\n100644 blob stale\t.ci-narrowed.json",
        mktree: "tree1",
        "commit-tree": NARROWED,
      };
      // The commit's workflow files: it has one.
      if (args.includes(".github/workflows/")) return { ok: true, out: ".github/workflows/ci.yml" };
      const out = plumbing[/** @type {keyof typeof plumbing} */ (args[0])];
      if (out !== undefined) {
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: true, out };
      }
      return git(args);
    };
    return { ...w, inputs };
  }

  it("parses --files", () => {
    expect(parseRunArgs(["unit", "--files", "a.test.ts", "b.test.ts", "--wait"])).toMatchObject({
      files: ["a.test.ts", "b.test.ts"],
      waitMin: 30,
    });
    expect(() => parseRunArgs(["unit", "--files"])).toThrow(/at least one/);
  });

  it("reads a comma list after --files as separate files, a repeat once (RISA-1803)", () => {
    const want = ["a.test.ts", "b.test.ts", "c.test.ts"];
    const files = (/** @type {string[]} */ words) => parseRunArgs(["unit", "--files", ...words]).files;
    expect(parseRunArgs(["unit", "--files", "a.test.ts,b.test.ts", "--wait"])).toMatchObject({
      files: ["a.test.ts", "b.test.ts"],
      waitMin: 30,
    });
    expect(files(["a.test.ts,b.test.ts,c.test.ts"])).toEqual(want);
    expect(files(["a.test.ts,b.test.ts", "c.test.ts"])).toEqual(want);
    expect(files(["a.test.ts,,b.test.ts,", "a.test.ts", "c.test.ts,b.test.ts"])).toEqual(want);
    expect(() => parseRunArgs(["unit", "--files", ","])).toThrow(/at least one/);
  });

  it("narrows a run to every file of a comma list (RISA-1803)", async () => {
    const w = narrowing();
    expect(await main(["run", "unit", "--files", "a.test.ts,b.test.ts"], w.io)).toBe(EXIT.green);
    expect(JSON.parse(w.inputs["hash-object"] ?? "")).toEqual({
      target: SHA,
      files: ["a.test.ts", "b.test.ts"],
    });
    expect(w.pushes()[0]).toContain(`${NARROWED}:refs/heads/ci/unit/slice-t-2-narrowed-`);
  });

  it("commits the list on top of the target and pushes it to its own ref", () => {
    const w = narrowing();
    expect(narrowedCommit({ tier: "unit", sha: SHA, files: ["a.test.ts"] }, w.io)).toBe(NARROWED);
    expect(JSON.parse(w.inputs["hash-object"] ?? "")).toEqual({ target: SHA, files: ["a.test.ts"] });
    expect(w.inputs.mktree).toBe("100644 blob old\tREADME.md\n100644 blob blob1\t.ci-narrowed.json\n");
    expect(w.calls.at(-1)).toContain(`commit-tree tree1 -p ${SHA}`);
  });

  it("runs on a ref of its own and prints that it is narrowed", async () => {
    const w = narrowing();
    expect(await main(["run", "unit", "--files", "a.test.ts", "--wait", "5"], w.io)).toBe(EXIT.green);
    const ref = `ci/unit/slice-t-2-narrowed-${NARROWED.slice(0, 8)}`;
    expect(w.pushes()[0]).toContain(`${NARROWED}:refs/heads/${ref}`);
    expect(w.lines.join("\n")).toMatch(/narrowed run of aaaaaaaa, never a gate: a\.test\.ts/);
  });

  it("refuses a file above the tier, a non-test file and a file the target lacks", () => {
    const w = narrowing();
    const commit = (/** @type {string} */ tier, /** @type {string} */ file) =>
      narrowedCommit({ tier, sha: SHA, files: [file] }, w.io);
    expect(() => commit("unit", "a.int.test.ts")).toThrow(/needs the integration tier/);
    expect(() => commit("integration", "a.browser.test.tsx")).toThrow(/needs the components tier/);
    expect(() => commit("unit", "README.md")).toThrow(/test files/);
    const gone = world();
    expect(() => narrowedCommit({ tier: "unit", sha: SHA, files: ["a.test.ts"] }, gone.io)).toThrow(
      /is not in/,
    );
  });

  it("a proof run adds its marker under .github, on its own ref, and is candidate only", async () => {
    expect(parseRunArgs(["candidate", "--force-flake", "sign-in"]).forceFlake).toBe("sign-in");
    expect(() => parseRunArgs(["full", "--force-flake", "sign-in"])).toThrow(/candidate tier/);
    expect(() => parseRunArgs(["candidate", "--force-flake", "sign-in", "--files", "a.test.ts"])).toThrow(
      /--files/,
    );
    const w = narrowing();
    const real = w.io.git;
    /** @type {string[]} */ const mktrees = [];
    w.io.git = (/** @type {string[]} */ args, /** @type {string=} */ input) => {
      if (args[0] === "mktree") mktrees.push(input ?? "");
      if (args[0] === "cat-file") return { ok: true, out: "" };
      return real(args, input);
    };
    expect(forcedFlakeCommit({ sha: SHA, check: "sign-in" }, w.io)).toBe(NARROWED);
    expect(JSON.parse(w.inputs["hash-object"] ?? "")).toEqual({ check: "sign-in" });
    expect(w.calls).toContain(`git ls-tree ${SHA}:.github`);
    expect(mktrees[0]).toContain("100644 blob blob1\tci-force-flake.json");
    expect(mktrees[1]).toContain("040000 tree tree1\t.github");
    expect(() => forcedFlakeCommit({ sha: SHA, check: "../x" }, w.io)).toThrow(/no browser check/);
  });

  it("writes the throwaway file as prettier formats it, short or long, narrowed or forced-flake", () => {
    const prettier = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", ".bin", "prettier");
    const dir = tempDir("ci-throwaway-");
    try {
      const long = Array.from({ length: 6 }, (_, i) => `packages/web/src/features/area-${i}/widget.test.ts`);
      const cases = [
        {
          name: ".ci-narrowed.json",
          make: (/** @type {any} */ io) =>
            narrowedCommit({ tier: "unit", sha: SHA, files: ["a.test.ts"] }, io),
          want: { target: SHA, files: ["a.test.ts"] },
        },
        {
          name: ".ci-narrowed.json",
          make: (/** @type {any} */ io) => narrowedCommit({ tier: "unit", sha: SHA, files: long }, io),
          want: { target: SHA, files: long },
        },
        {
          name: "ci-force-flake.json",
          make: (/** @type {any} */ io) => forcedFlakeCommit({ sha: SHA, check: "sign-in" }, io),
          want: { check: "sign-in" },
        },
      ];
      const written = cases.map(({ name, make, want }, i) => {
        const w = narrowing();
        make(w.io);
        const text = w.inputs["hash-object"] ?? "";
        expect(JSON.parse(text)).toEqual(want);
        const file = join(dir, String(i), name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        return file;
      });
      // One start for all: Prettier names each file it would change (RISA-3698).
      const checked = runGroup(prettier, ["--check", "--no-config", ...written], { encoding: "utf8" });
      expect(checked.status, checked.stderr).toBe(0);
      expect(readFileSync(join(dir, "0", ".ci-narrowed.json"), "utf8")).toContain('"files": ["a.test.ts"]');
      expect(readFileSync(join(dir, "1", ".ci-narrowed.json"), "utf8")).toContain(`\n    "${long[0]}",\n`);
    } finally {
      removeTemp(dir);
    }
  });

  it("writes the throwaway file to the target's .prettierrc print width", () => {
    const prettier = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", ".bin", "prettier");
    const dir = tempDir("ci-throwaway-width-");
    try {
      const rc = JSON.stringify({ printWidth: 110 });
      const files = ["packages/web/src/features/area-one/widget.test.ts", "packages/web/src/b.test.ts"];
      const w = narrowing();
      const git = w.io.git;
      w.io.git = (args, input) =>
        args[0] === "show" && args[1] === `${SHA}:.prettierrc` ? { ok: true, out: rc } : git(args, input);
      narrowedCommit({ tier: "unit", sha: SHA, files }, w.io);
      const text = w.inputs["hash-object"] ?? "";
      const line = text.split("\n").find((l) => l.includes('"files"')) ?? "";
      expect(line.length).toBeGreaterThan(90);
      expect(line.length).toBeLessThanOrEqual(110);
      expect(JSON.parse(text)).toEqual({ target: SHA, files });
      writeFileSync(join(dir, ".prettierrc"), rc);
      writeFileSync(join(dir, ".ci-narrowed.json"), text);
      const checked = runGroup(
        prettier,
        ["--check", "--config", join(dir, ".prettierrc"), join(dir, ".ci-narrowed.json")],
        { stdio: "pipe" },
      );
      expect(checked.status).toBe(0);
    } finally {
      removeTemp(dir);
    }
  });

  it("starts only its files' jobs, the components in one", () => {
    expect(narrowedJobs(["a.test.ts", "b.browser.test.tsx"])).toEqual(["unit-1", "components-1"]);
    expect(narrowedJobs(["loops/commands/browser.test.mjs"])).toEqual(["integration"]);
  });

  it("is never printed as the branch's verdict", () => {
    const run = { ...running, status: "completed", conclusion: "success" };
    const w = world({ runs: [run], verdict: { ...green, narrowed: true, kind: "green" } });
    expect(latestVerdict({ sha: SHA }, w.io)).toBe(EXIT.unknown);
    expect(w.lines.join("\n")).not.toMatch(/verdict: green/);
  });
});

describe("the exit codes", () => {
  it.each([
    ["green", 0],
    ["brake", 1],
    ["file", 2],
    ["flake", 3],
    ["infra", 4],
    ["something new", 5],
    ["usage", 5],
    ["timeout", 5],
  ])("%s exits %i", (kind, code) => {
    expect(exitFor(kind)).toBe(code);
  });

  it.each([
    ["brake", EXIT.brake],
    ["flake", EXIT.flake],
    ["infra", EXIT.infra],
  ])("a %s verdict exits by its kind from --wait", async (kind, code) => {
    const w = world({ verdict: { ...green, kind } });
    expect(await request(w)).toBe(code);
  });

  it("keeps 75 for the timeout and 5 for unknown", () => {
    expect(EXIT.timeout).toBe(75);
    expect(EXIT.unknown).toBe(5);
  });
});

describe("ci [<branch>]", () => {
  const done = (/** @type {number} */ id, /** @type {string} */ at, extra = {}) => ({
    ...running,
    databaseId: id,
    status: "completed",
    conclusion: "success",
    createdAt: at,
    ...extra,
  });

  it("prints the latest verdict for the tip", () => {
    const w = world({ runs: [done(1, "2026-11-22T09:00:00Z"), done(2, "2026-11-22T10:00:00Z")] });
    expect(latestVerdict({ sha: SHA }, w.io)).toBe(EXIT.green);
    expect(w.calls.find((c) => c.includes("download"))).toContain("download 2 ");
  });

  it("skips a cancelled run and a narrowed verdict", () => {
    const w = world({
      runs: [done(2, "2026-11-22T10:00:00Z", { conclusion: "cancelled" })],
      verdict: { ...green, commit: OTHER },
    });
    expect(latestVerdict({ sha: SHA }, w.io)).toBe(EXIT.unknown);
    const n = world({ runs: [done(1, "2026-11-22T09:00:00Z")], verdict: { ...green, narrowed: true } });
    expect(latestVerdict({ sha: SHA }, n.io)).toBe(EXIT.unknown);
    expect(n.lines.at(-1)).toMatch(/no verdict/);
  });

  it("reads an unreachable GitHub as unknown", () => {
    const w = world({ reachable: false });
    expect(latestVerdict({ sha: SHA }, w.io)).toBe(EXIT.unknown);
    expect(w.lines).toEqual(["verdict: unknown (GitHub can't be reached)"]);
  });

  it("main uses the current branch", async () => {
    const w = world({ runs: [done(1, "2026-11-22T09:00:00Z")] });
    expect(await main([], w.io)).toBe(EXIT.green);
    expect(await main(["a", "b"], w.io)).toBe(EXIT.usage);
  });
});

describe("ci gate and ci file", () => {
  const FLAKE = { job: "unit", file: "web/x.test.ts", name: "wobbles", brake: false };
  const ranUnit = { ...green, ranTier: "unit" };
  const finished = { ...running, status: "completed", conclusion: "success" };
  const gateArgs = ["gate", "slice/t/2", "--tier", "unit", "--base", OTHER];

  /** A world where the branch is one commit past OTHER and changed one app file. */
  const branchWorld = (/** @type {any} */ opts) => {
    const w = world(opts);
    const git = w.io.git;
    w.io.git = (/** @type {string[]} */ args) => {
      if (args[0] === "rev-list") {
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: true, out: SHA };
      }
      if (args[0] === "diff") {
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: true, out: "web/b.ts" };
      }
      return git(args);
    };
    return w;
  };

  /** A world that records what `ci file` hands the backlog. */
  const filingWorld = (/** @type {any} */ verdict, pushed = true) => {
    const w = branchWorld({ verdict });
    /** @type {{ keys: string[], push: boolean }[]} */ const filings = [];
    Object.assign(w.io, {
      fileFindings(/** @type {{ key: string }[]} */ findings, /** @type {boolean} */ push) {
        filings.push({ keys: findings.map((f) => f.key), push });
        return {
          filed: findings.map((f) => ({ key: f.key, id: "B-77", created: true })),
          removed: [],
          pushed,
        };
      },
    });
    return { ...w, filings };
  };
  const fileArgs = ["file", "slice/t/2", "--base", OTHER, "--run", "7"];
  const flaky = { ...ranUnit, kind: "flake", flaky: [FLAKE] };

  it("ci gate lands on a verdict it finds, requests nothing and writes the decision", async () => {
    const dir = tempDir("ci-gate-");
    try {
      const out = join(dir, "decision");
      const w = branchWorld({ runs: [finished], verdict: ranUnit });
      expect(await main([...gateArgs, "--out", out], w.io)).toBe(EXIT.green);
      expect(w.pushes()).toEqual([]);
      expect(readFileSync(out, "utf8")).toContain("land=1\nkind=green\nranTier=unit");
    } finally {
      removeTemp(dir);
    }
  });

  it("ci gate requests the tier's run when the tip has no verdict", async () => {
    const w = branchWorld({ verdict: ranUnit });
    expect(await main(gateArgs, w.io)).toBe(EXIT.green);
    expect(w.pushes()[0]).toContain(`${SHA}:refs/heads/${REF}`);
    expect(w.lines.join("\n")).toContain("requesting one");
  });

  it("ci gate and ci run take a landing's commit by --sha under the branch's name, the branch here past it (RISA-4996)", async () => {
    /** @param {string[]} args */ const asked = async (...args) => {
      const w = branchWorld({ verdict: ranUnit });
      const git = w.io.git;
      w.io.git = (/** @type {string[]} */ a) => {
        if (a[0] === "rev-parse" && a.at(-1)?.startsWith("slice/t/2"))
          return { ok: true, out: "c".repeat(40) };
        if (a[0] === "cat-file") return { ok: true, out: "" };
        return git(a);
      };
      await main(args, w.io);
      return w.pushes()[0];
    };
    expect(await asked(...gateArgs, "--sha", SHA)).toContain(`${SHA}:refs/heads/${REF}`);
    expect(parseReadArgs("file", ["slice/t/2", "--sha", SHA])).toMatchObject({ ref: "slice/t/2", sha: SHA });
    expect(await asked("run", "unit", "--ref", "slice/t/2", "--sha", SHA)).toContain(
      `${SHA}:refs/heads/${REF}`,
    );
  });

  it("ci gate waits for a run of the tip going on another tier's ref, and starts one only when it leaves no verdict (RISA-4697)", async () => {
    const going = { ...running, headBranch: "ci/components/slice-t-2" };
    const w = branchWorld({
      runs: [going],
      verdict: { ...ranUnit, tier: "components", ranTier: "components" },
    });
    expect(await main(gateArgs, w.io)).toBe(EXIT.green);
    expect(w.pushes().filter((c) => c.includes(`${SHA}:`))).toEqual([]);
    const lower = branchWorld({
      runs: [{ ...going, databaseId: 8, headBranch: "ci/check/slice-t-2" }],
      verdict: ranUnit,
    });
    expect(await main(gateArgs, lower.io)).toBe(EXIT.green);
    expect(lower.pushes()[0]).toContain(`${SHA}:refs/heads/${REF}`);
    const cut = branchWorld({ runs: [going], view: { status: "completed", conclusion: "cancelled" }, verdict: null }); // prettier-ignore
    await main(gateArgs, cut.io);
    expect(cut.pushes()[0]).toContain(`${SHA}:refs/heads/${REF}`);
  });

  it("ci gate --peek requests nothing when the tip has no verdict", async () => {
    const w = branchWorld({ verdict: ranUnit });
    expect(await main([...gateArgs, "--peek"], w.io)).toBe(EXIT.unknown);
    expect(w.pushes()).toEqual([]);
    expect(w.lines).toEqual([`no unit verdict for ${SHA.slice(0, 8)}: the landing will request one`]);
  });

  it("ci gate --peek reports a failing verdict without blaming or requesting", async () => {
    const verdict = { ...ranUnit, kind: "file" };
    const w = branchWorld({ runs: [finished], verdict });
    expect(await main([...gateArgs, "--peek"], w.io)).toBe(EXIT.file);
    expect(w.pushes()).toEqual([]);
    expect(w.calls.filter((c) => c.includes("--branch"))).toEqual([]);
  });

  it("ci gate --peek reads a stored time verdict as green (RISA-2926)", async () => {
    const w = branchWorld({ runs: [finished], verdict: { ...ranUnit, kind: "time" } });
    expect(await main([...gateArgs, "--peek"], w.io)).toBe(EXIT.green);
  });

  it("ci gate after a dev sync requests a recheck at the tier dev brought and carries the wave's green", async () => {
    const WAVE = "c".repeat(40);
    const DEV = "d".repeat(40);
    const wave = { ...green, commit: WAVE, runId: "6", ranTier: "components", tier: "components" };
    const recheck = { ...green, runId: "8", ranTier: "integration", tier: "integration" };
    const w = world({ verdict: recheck });
    const { git, gh } = w.io;
    w.io.git = (/** @type {string[]} */ args) => {
      const line = `git ${args.join(" ")}`;
      if (args[0] === "rev-list") return (w.calls.push(line), { ok: true, out: `${SHA}\n${WAVE}` });
      if (args[0] === "diff" && args[3] === `${SHA}^1`)
        return (w.calls.push(line), { ok: true, out: "db/src/a.ts\nloops/shared/lib.sh" });
      if (args[0] === "diff") return (w.calls.push(line), { ok: true, out: "web/b.ts" });
      if (args[0] === "rev-parse" && args.at(-1) === `${SHA}^2`) return { ok: true, out: DEV };
      if (args[0] === "merge-base") return (w.calls.push(line), { ok: args[2] === DEV });
      return git(args);
    };
    w.io.gh = (/** @type {string[]} */ args) => {
      if (args[1] === "list" && args.includes(WAVE))
        return {
          ok: true,
          out: JSON.stringify([
            {
              ...running,
              databaseId: 6,
              headSha: WAVE,
              headBranch: "ci/components/slice-t-2",
              status: "completed",
              conclusion: "success",
            },
          ]),
        };
      if (args[1] === "download" && args[2] === "6") {
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(wave));
        return { ok: true, out: "" };
      }
      return gh(args);
    };
    const dir = tempDir("ci-gate-");
    try {
      const out = join(dir, "decision");
      const args = ["gate", "slice/t/2", "--tier", "components", "--base", OTHER, "--out", out];
      expect(await main(args, w.io)).toBe(EXIT.green);
      expect(w.pushes()[0]).toContain(`${SHA}:refs/heads/ci/integration/slice-t-2`);
      expect(w.lines.join("\n")).toContain("carrying its green, with a recheck at integration");
      expect(readFileSync(out, "utf8")).toContain("ranTier=components (integration recheck)\n");
      expect(readFileSync(out, "utf8")).toContain("run=8,6\n");
    } finally {
      removeTemp(dir);
    }
  });

  // RISA-2729: two slices each fit the build ceiling, their merge doesn't. The project's
  // build budget runs in CI's build job, so the wave gate must run it on the merged tip
  // itself: a green on the wave with only the first slice merged never carries past the
  // second slice's merge (its app files), and the slices' own heads are off the walk.
  it("ci gate on a merged wave requests a whole run on the merged tip, never carrying an earlier merge's green", async () => {
    const FIRST = "c".repeat(40);
    const SLICE_B = "e".repeat(40);
    const firstGreen = { ...green, commit: FIRST, runId: "6", ranTier: "full", tier: "full" };
    const fresh = { ...green, runId: "8", ranTier: "full", tier: "full" };
    const w = world({
      verdict: fresh,
      afterPush: [{ ...running, databaseId: 8, headBranch: "ci/full/prd-t" }],
    });
    const { git, gh } = w.io;
    w.io.git = (/** @type {string[]} */ args) => {
      const line = `git ${args.join(" ")}`;
      if (args[0] === "rev-list") return (w.calls.push(line), { ok: true, out: `${SHA}\n${FIRST}` });
      if (args[0] === "diff") return (w.calls.push(line), { ok: true, out: "web/b.ts" });
      if (args[0] === "rev-parse" && args.at(-1) === `${SHA}^2`) return { ok: true, out: SLICE_B };
      if (args[0] === "merge-base") return (w.calls.push(line), { ok: false, out: "" });
      return git(args);
    };
    w.io.gh = (/** @type {string[]} */ args) => {
      if (args[1] === "list" && args.includes(FIRST))
        return {
          ok: true,
          out: JSON.stringify([
            {
              ...running,
              databaseId: 6,
              headSha: FIRST,
              headBranch: "ci/full/prd-t",
              status: "completed",
              conclusion: "success",
            },
          ]),
        };
      if (args[1] === "download" && args[2] === "6") {
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(firstGreen));
        return { ok: true, out: "" };
      }
      return gh(args);
    };
    const dir = tempDir("ci-gate-");
    try {
      const out = join(dir, "decision");
      expect(await main(["gate", "prd/t", "--tier", "full", "--base", OTHER, "--out", out], w.io)).toBe(
        EXIT.green,
      );
      // One run, whole (not a -narrowed ref), on the merged tip; the other push deletes its ref.
      expect(w.pushes().filter((p) => !p.includes(" :refs/"))).toEqual([
        expect.stringContaining(`${SHA}:refs/heads/ci/full/prd-t`),
      ]);
      expect(w.calls.some((c) => c.startsWith("gh run download 6"))).toBe(false);
      expect(readFileSync(out, "utf8")).toContain(`commit=${SHA}\nrun=8\n`);
    } finally {
      removeTemp(dir);
    }
  });

  describe("a trunk sync the trunk vouches for", () => {
    const WAVE = "c".repeat(40);
    const DEV = "d".repeat(40);
    const DEV_PARENT = "e".repeat(40);
    const wave = { ...green, commit: WAVE, runId: "6", ranTier: "components", tier: "components" };
    const fresh = { ...green, runId: "8", ranTier: "components", tier: "components" };
    const trunkGreen = (/** @type {string} */ commit) => ({
      ...green,
      commit,
      runId: "9",
      ranTier: "components",
      tier: "components",
    });
    const run = (
      /** @type {number} */ id,
      /** @type {string} */ headSha,
      /** @type {string} */ headBranch,
    ) => ({
      ...running,
      databaseId: id,
      headSha,
      headBranch,
      status: "completed",
      conclusion: "success",
    });

    /**
     * The branch (touching web/y.ts) is a trunk sync merge on top of the wave's green
     * commit; the merge brought `brought`, from DEV. `trunkAt` is the trunk commit
     * with a green push run, if any; DEV's own diff is `devFiles`.
     */
    const syncWorld = (
      /** @type {{ brought?: string, trunkAt?: string | null, devFiles?: string, touched?: string }} */ {
        brought = "web/x.ts",
        trunkAt = DEV,
        devFiles = "web/x.ts",
        touched = "web/y.ts",
      } = {},
    ) => {
      const w = world({ verdict: fresh });
      const { git, gh } = w.io;
      w.io.git = (/** @type {string[]} */ args) => {
        const line = `git ${args.join(" ")}`;
        if (args[0] === "rev-list" && args.at(-1) === DEV)
          return (w.calls.push(line), { ok: true, out: `${DEV}\n${DEV_PARENT}` });
        if (args[0] === "rev-list") return (w.calls.push(line), { ok: true, out: `${SHA}\n${WAVE}` });
        if (args[0] === "diff" && args[3] === `${SHA}^1`)
          return (w.calls.push(line), { ok: true, out: brought });
        if (args[0] === "diff" && args[3] === `${DEV}^1`)
          return (w.calls.push(line), { ok: true, out: devFiles });
        if (args[0] === "diff") return (w.calls.push(line), { ok: true, out: touched });
        if (args[0] === "rev-parse" && args.at(-1) === `${SHA}^2`) return { ok: true, out: DEV };
        if (args[0] === "merge-base") return (w.calls.push(line), { ok: args[2] === DEV });
        return git(args);
      };
      w.io.gh = (/** @type {string[]} */ args) => {
        if (args[1] === "list" && args.includes(WAVE))
          return { ok: true, out: JSON.stringify([run(6, WAVE, "ci/components/slice-t-2")]) };
        if (args[1] === "list" && (args.includes(DEV) || args.includes(DEV_PARENT))) {
          const at = args.includes(DEV) ? DEV : DEV_PARENT;
          return { ok: true, out: JSON.stringify(at === trunkAt ? [run(9, at, trunkBranch())] : []) };
        }
        if (args[1] === "download" && (args[2] === "6" || args[2] === "9")) {
          const v = args[2] === "6" ? wave : trunkGreen(/** @type {string} */ (trunkAt));
          writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(v));
          return { ok: true, out: "" };
        }
        return gh(args);
      };
      return w;
    };

    /** @param {any} w */
    const runGate = async (w) => {
      const dir = tempDir("ci-gate-");
      try {
        const out = join(dir, "decision");
        const args = ["gate", "slice/t/2", "--tier", "components", "--base", OTHER, "--out", out];
        const code = await main(args, w.io);
        return { code, decision: readFileSync(out, "utf8") };
      } finally {
        removeTemp(dir);
      }
    };

    it("lands on the pre-sync verdict with no run, saying what it carried past", async () => {
      const w = syncWorld();
      const { code, decision } = await runGate(w);
      expect(code).toBe(EXIT.green);
      expect(w.pushes()).toEqual([]);
      expect(w.lines).toContain(
        `carried past the sync ${SHA.slice(0, 8)}: ${trunkBranch()} ${DEV.slice(0, 8)} was green at components`,
      );
      expect(decision).toContain(`ranTier=components (carried past ${DEV.slice(0, 8)})\n`);
      expect(decision).toContain(`commit=${WAVE}\n`);
    });

    it("carries past a backlog-only trunk commit over a green one", async () => {
      const w = syncWorld({ trunkAt: DEV_PARENT, devFiles: "backlog/backlog.md" });
      const { code, decision } = await runGate(w);
      expect(code).toBe(EXIT.green);
      expect(w.pushes()).toEqual([]);
      expect(decision).toContain(`(carried past ${DEV_PARENT.slice(0, 8)})`);
    });

    it.each([
      ["the sync brought a file the branch touched", { brought: "web/y.ts" }, {}],
      ["the trunk tip has no verdict", { trunkAt: null }, {}],
      ["the trunk tip's own diff doesn't keep a verdict", { trunkAt: DEV_PARENT }, {}],
      ["RISA_SYNC_CARRY is off", {}, { RISA_SYNC_CARRY: "off" }],
      [
        "the sync brought a file a guard test reads and the branch changed that guard (RISA-3408)",
        { touched: "loops/platform.test.mjs", brought: "loops/x.sh", devFiles: "loops/x.sh" },
        {},
      ],
    ])("requests a run as today when %s", async (_name, opts, env) => {
      const saved = process.env.RISA_SYNC_CARRY;
      Object.assign(process.env, env);
      try {
        const w = syncWorld(opts);
        const { code, decision } = await runGate(w);
        expect(code).toBe(EXIT.green);
        expect(w.pushes()[0]).toContain(`${SHA}:refs/heads/ci/components/slice-t-2`);
        expect(w.lines.join("\n")).not.toContain("carried past");
        expect(decision).not.toContain("carried past");
      } finally {
        if (saved === undefined) delete process.env.RISA_SYNC_CARRY;
        else process.env.RISA_SYNC_CARRY = saved;
      }
    });
  });

  it("ci gate asks for a fresh run on the tip, saying why, when a tooling fix follows a failing verdict", async () => {
    const OLD = "c".repeat(40);
    const failed = { ...ranUnit, kind: "file", commit: OLD, runId: "6" };
    const w = world({ verdict: ranUnit });
    const { git, gh } = w.io;
    w.io.git = (/** @type {string[]} */ args) => {
      const line = `git ${args.join(" ")}`;
      if (args[0] === "rev-list") return (w.calls.push(line), { ok: true, out: `${SHA}\n${OLD}` });
      if (args[0] === "diff" && args[3] === `${SHA}^1`)
        return (w.calls.push(line), { ok: true, out: "loops/prompt.sh" });
      if (args[0] === "diff") return (w.calls.push(line), { ok: true, out: "loops/prompt.sh" });
      if (args[0] === "rev-parse" && args.at(-1) === `${SHA}^2`) return { ok: false, out: "" };
      return git(args);
    };
    w.io.gh = (/** @type {string[]} */ args) => {
      if (args[1] === "list" && args.includes(OLD))
        return {
          ok: true,
          out: JSON.stringify([
            {
              ...running,
              databaseId: 6,
              headSha: OLD,
              headBranch: "ci/unit/slice-t-2",
              status: "completed",
              conclusion: "failure",
            },
          ]),
        };
      if (args[1] === "download" && args[2] === "6") {
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(failed));
        return { ok: true, out: "" };
      }
      return gh(args);
    };
    expect(await main(gateArgs, w.io)).toBe(EXIT.green);
    expect(w.pushes()[0]).toContain(`${SHA}:refs/heads/${REF}`);
    const log = w.lines.join("\n");
    expect(log).toContain(`the file verdict on ${OLD.slice(0, 8)} is not carried`);
    expect(log).toContain("requesting one");
  });

  describe("a durations-table refresh after the verdict (RISA-2709)", () => {
    const OLD = "c".repeat(40);
    /** The tip is a child of OLD changing FILES; OLD's run 6 has VERDICT. */
    const refreshWorld = (/** @type {string} */ files, /** @type {any} */ verdict) => {
      const w = world({ verdict: ranUnit });
      const { git, gh } = w.io;
      w.io.git = (/** @type {string[]} */ args) => {
        const line = `git ${args.join(" ")}`;
        if (args[0] === "rev-list") return (w.calls.push(line), { ok: true, out: `${SHA}\n${OLD}` });
        if (args[0] === "diff") return (w.calls.push(line), { ok: true, out: files });
        if (args[0] === "rev-parse" && args.at(-1) === `${SHA}^2`) return { ok: false, out: "" };
        return git(args);
      };
      w.io.gh = (/** @type {string[]} */ args) => {
        if (args[1] === "list" && args.includes(OLD))
          return {
            ok: true,
            out: JSON.stringify([
              {
                ...finished,
                databaseId: 6,
                headSha: OLD,
                conclusion: verdict.kind === "green" ? "success" : "failure",
              },
            ]),
          };
        if (args[1] === "download" && args[2] === "6") {
          writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(verdict));
          return { ok: true, out: "" };
        }
        return gh(args);
      };
      return w;
    };

    it("lands on the parent's green verdict with no new run, naming the carried run", async () => {
      const w = refreshWorld("ci/test-times.json", { ...ranUnit, commit: OLD, runId: "6" });
      const dir = tempDir("ci-gate-");
      try {
        const out = join(dir, "decision");
        expect(await main([...gateArgs, "--out", out], w.io)).toBe(EXIT.green);
        expect(w.pushes()).toEqual([]);
        expect(w.lines.join("\n")).toContain(`on ${OLD.slice(0, 8)}, run 6, no new run`);
        expect(readFileSync(out, "utf8")).toContain(`commit=${OLD}\nrun=6\n`);
      } finally {
        removeTemp(dir);
      }
    });

    it.each([
      ["the table and a code file", "ci/test-times.json\nci/ci.mjs", "green"],
      ["the table alone, after a red verdict", "ci/test-times.json", "file"],
    ])("requests a run on the tip for %s", async (_, files, kind) => {
      const w = refreshWorld(files, { ...ranUnit, kind, commit: OLD, runId: "6" });
      expect(await main(gateArgs, w.io)).toBe(EXIT.green);
      expect(w.pushes()[0]).toContain(`${SHA}:refs/heads/${REF}`);
      expect(w.lines.join("\n")).not.toContain("no new run");
    });
  });

  it("ci file --run takes a list and files each run's flakes", async () => {
    const w = filingWorld(flaky);
    expect(await main(["file", "slice/t/2", "--base", OTHER, "--run", "7,8"], w.io)).toBe(EXIT.green);
    expect(w.calls.filter((c) => /^gh run download [78] /.test(c))).toHaveLength(2);
    expect(w.filings).toHaveLength(2);
  });

  it("ci file --run reads that run, diffs against --base and pushes the quarantine", async () => {
    const w = filingWorld(flaky);
    expect(await main(fileArgs, w.io)).toBe(EXIT.green);
    expect(w.calls.some((c) => c.startsWith("gh run download 7 "))).toBe(true);
    expect(w.calls.some((c) => c.startsWith("gh run list"))).toBe(false);
    expect(w.calls).toContain(`git diff --name-only ${OTHER}...${SHA}`);
    expect(w.filings).toEqual([{ keys: [expect.any(String)], push: true }]);
  });

  it("ci file --no-push leaves the quarantine commit on local dev", async () => {
    const w = filingWorld(flaky, false);
    expect(await main([...fileArgs, "--no-push"], w.io)).toBe(EXIT.green);
    expect(w.filings[0]?.push).toBe(false);
  });

  it("ci file exits unknown when the quarantine push is refused", async () => {
    const w = filingWorld(flaky, false);
    expect(await main(fileArgs, w.io)).toBe(EXIT.unknown);
    expect(w.lines.at(-1)).toMatch(/wasn't pushed/);
  });

  it("ci file --run refuses a narrowed run and files nothing", async () => {
    const w = filingWorld({ ...flaky, narrowed: true });
    expect(await main(fileArgs, w.io)).toBe(EXIT.unknown);
    expect(w.filings).toEqual([]);
  });
});

// RISA-1157: the trunk's brake-notice sweep is tracked apart from the cached verdict.
describe("ci status's brake-notice sweep", () => {
  it("retries a sweep whose board read failed, on the cached verdict, then sweeps no more", () => {
    const trunk = trunkBranch();
    const test = { job: "unit", file: "a.test.mjs", name: "one" };
    const id = backlogIds().id(1);
    const notice = {
      id: "n1",
      text: brakeNotice(id, { ...test, key: findingKey(test), brake: true }, trunk),
    };
    const board = [notice];
    const store = new Map();
    let readable = false;
    let lists = 0;
    /** @type {string[]} */ const lines = [];
    /** @type {string[]} */ const downloads = [];
    const io = {
      git: () => ({ ok: true, out: SHA }),
      gh(/** @type {string[]} */ args) {
        if (args[1] === "list")
          return {
            ok: true,
            out: JSON.stringify([
              {
                databaseId: 3,
                attempt: 1,
                headSha: SHA,
                headBranch: ciRefName("unit", trunk),
                workflowName: "CI",
                status: "completed",
                conclusion: "success",
                createdAt: "2026-11-22T10:00:00Z",
              },
            ]),
          };
        downloads.push(args[2]);
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(green));
        return { ok: true, out: "" };
      },
      sleep: async () => {},
      now: () => 0,
      log: (/** @type {string} */ l) => lines.push(l),
      pollMs: 1,
      cache: () => ({
        read: (/** @type {string} */ n) => store.get(n) ?? null,
        write: (/** @type {string} */ n, /** @type {string} */ t) => void store.set(n, t),
      }),
      backlogItems: () => [{ id, commit: "c1" }],
      board: () => ({
        list: () => {
          lists++;
          if (!readable) throw new Error("board unreadable");
          return board;
        },
        post: () => {},
        withdraw: (/** @type {string} */ n) =>
          void board.splice(
            board.findIndex((x) => x.id === n),
            1,
          ),
      }),
    };

    const sweep = (/** @type {any} */ v) => sweepFixedNotices(io, v).swept;
    expect(ciStatus([trunk], io, sweep)).toBe(0);
    expect(lines).toContain("warning: the notice board: board unreadable");
    expect(board).toEqual([notice]);

    readable = true;
    lines.length = 0;
    expect(ciStatus([trunk], io, sweep)).toBe(0);
    expect(board).toEqual([]);
    expect(lines.some((l) => l.startsWith(`withdrew "${notice.text}"`))).toBe(true);
    expect(downloads).toEqual(["3"]);

    const before = lists;
    board.push(notice);
    expect(ciStatus([trunk], io, sweep)).toBe(0);
    expect(lists).toBe(before);
    expect(board).toEqual([notice]);
  });
});

describe("ci status's sweep, handed in", () => {
  const trunk = trunkBranch();
  /** The status of the trunk and another branch, both green, over one cache; the sweep given to each call. */
  const statusOf = () => {
    const store = new Map();
    /** @type {string[]} */ const lines = [];
    const runs = [trunk, "slice/t/2"].map((branch, i) => ({
      ...{ databaseId: i + 3, attempt: 1, headSha: SHA, headBranch: ciRefName("unit", branch) },
      ...{ workflowName: "CI", status: "completed", conclusion: "success" },
      createdAt: "2026-11-22T10:00:00Z",
    }));
    const io = {
      git: () => ({ ok: true, out: SHA }),
      gh(/** @type {string[]} */ args) {
        if (args[1] === "list") return { ok: true, out: JSON.stringify(runs) };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(green));
        return { ok: true, out: "" };
      },
      sleep: async () => {},
      now: () => 0,
      log: (/** @type {string} */ l) => lines.push(l),
      pollMs: 1,
      cache: () => ({
        read: (/** @type {string} */ n) => store.get(n) ?? null,
        write: (/** @type {string} */ n, /** @type {string} */ t) => void store.set(n, t),
      }),
    };
    const status = (/** @type {((v: any) => boolean) | undefined} */ sweep) => {
      lines.length = 0;
      expect(ciStatus([trunk, "slice/t/2"], io, sweep)).toBe(0);
      return [...lines];
    };
    return { status, swept: () => [...store.keys()].filter((n) => n.startsWith("sweep-")) };
  };

  it("hears the trunk's verdict until it is done with it, then no more", () => {
    const { status } = statusOf();
    /** @type {any[]} */ const heard = [];
    let done = false;
    const sweep = (/** @type {any} */ v) => (heard.push(v), done);
    status(sweep);
    done = true;
    status(sweep);
    status(sweep);
    expect(heard).toEqual([green, green]);
  });

  it("with none, prints the same lines and remembers no sweep, so a later one still runs", () => {
    const { status, swept } = statusOf();
    const bare = status(undefined);
    expect(swept()).toEqual([]);
    let heard = 0;
    expect(status(() => !!++heard)).toEqual(bare);
    expect(heard).toBe(1);
    expect(swept()).toHaveLength(1);
  });
});

// The sweep's other two words, through the board handed in (RISA-4929).
describe("a trunk verdict read by ci run or ci gate", () => {
  const trunk = trunkBranch();
  const test = { job: "unit", file: "a.test.mjs", name: "one" };
  const id = backlogIds().id(1);
  const fixed = {
    id: "n1",
    text: brakeNotice(id, { ...test, key: findingKey(test), brake: true }, trunk),
  };
  const BRANCH = "slice/t/2";

  /** What MAIN's ARGS leave on a board holding the fixed brake's notice. */
  const left = async (/** @type {string[]} */ args, branch = trunk) => {
    const run = { ...running, headBranch: ciRefName("unit", branch) };
    const w = world({ afterPush: [run], verdict: { ...green, ranTier: "unit" } });
    const git = w.io.git;
    const board = [fixed];
    const io = {
      ...w.io,
      // The fix is on the trunk's tip, one commit past the gate's base.
      git: (/** @type {string[]} */ a) => {
        const out = { "merge-base": "", "rev-list": SHA, diff: "web/b.ts" }[a[0] ?? ""];
        return out === undefined ? git(a) : { ok: true, out };
      },
      backlogItems: () => [{ id, commit: "c1" }],
      board: () => ({
        list: () => [...board],
        post: () => {},
        withdraw: (/** @type {string} */ n) =>
          void board.splice(
            board.findIndex((x) => x.id === n),
            1,
          ),
      }),
    };
    expect(await main(args, io)).toBe(EXIT.green);
    return board.map((n) => n.id);
  };
  const runOf = (/** @type {string} */ branch) => ["run", "unit", "--ref", branch, "--wait", "5"];

  it("withdraws a fixed brake's notice, and none for another branch", async () => {
    expect(await left(runOf(trunk))).toEqual([]);
    expect(await left(["gate", trunk, "--tier", "unit", "--base", OTHER])).toEqual([]);
    expect(await left(runOf(BRANCH), BRANCH)).toEqual(["n1"]);
  });
});

describe("ci run on a commit with no workflow (RISA-3172)", () => {
  it("is refused before anything is pushed", async () => {
    const w = world();
    const git = w.io.git;
    w.io.git = (/** @type {string[]} */ args) => (args[0] === "ls-tree" ? { ok: true, out: "" } : git(args));
    expect(await main(["run", "unit"], /** @type {any} */ (w.io))).toBe(EXIT.usage);
    expect(w.pushes()).toEqual([]);
  });
});

describe("ci cancel", () => {
  /** A world for cancel: the commit's runs, and whether GitHub answers. */
  const cancelWorld = (/** @type {any[]} */ runs, { reachable = true, cancels = true } = {}) => {
    const calls = /** @type {string[]} */ ([]);
    const lines = /** @type {string[]} */ ([]);
    const io = {
      git(/** @type {string[]} */ args) {
        calls.push(`git ${args.join(" ")}`);
        return args[0] === "rev-parse" ? { ok: true, out: SHA } : { ok: true, out: "" };
      },
      gh(/** @type {string[]} */ args) {
        calls.push(`gh ${args.join(" ")}`);
        if (!reachable) return { ok: false, out: "" };
        if (args[1] === "list") return { ok: true, out: JSON.stringify(runs) };
        return { ok: args[1] === "cancel" && cancels, out: "" };
      },
      sleep: async () => {},
      now: () => 0,
      log: (/** @type {string} */ l) => lines.push(l),
      pollMs: 0,
    };
    return { io, calls, lines };
  };

  it("cancels the commit's live ci/ runs and deletes their refs, leaving the rest", async () => {
    const w = cancelWorld([
      running,
      { ...running, databaseId: 8, status: "completed", conclusion: "success" },
      { ...running, databaseId: 9, headBranch: "main" },
    ]);
    expect(await main(["cancel", SHA], /** @type {any} */ (w.io))).toBe(EXIT.green);
    expect(w.calls.filter((c) => c.startsWith("gh run cancel"))).toEqual(["gh run cancel 7"]);
    expect(w.calls).toContain(
      `git push --force-with-lease=refs/heads/${REF}:${SHA} origin :refs/heads/${REF}`,
    );
    expect(w.lines).toContain(`cancelled run 7 on ${REF}`);
  });

  it("with a ref, that ref's run alone, never another's on the commit (RISA-5770)", async () => {
    const other = { ...running, databaseId: 9, headBranch: "ci/full/slice-t-2" };
    const w = cancelWorld([running, other]);
    expect(cancelRuns({ sha: SHA, ref: REF }, /** @type {any} */ (w.io))).toBe(EXIT.green);
    expect(w.calls.filter((c) => c.startsWith("gh run cancel"))).toEqual(["gh run cancel 7"]);
    expect(w.calls.filter((c) => c.startsWith("git push"))).toHaveLength(1);
  });

  it("with a ref, leaves a run another process waits for going, its ref with it (RISA-5770)", () => {
    const w = cancelWorld([running]);
    const waits = () => ({ hold: () => () => {}, others: (/** @type {number} */ id) => id === 7 });
    expect(cancelRuns({ sha: SHA, ref: REF }, /** @type {any} */ ({ ...w.io, waits }))).toBe(EXIT.green);
    expect(w.calls.filter((c) => /^gh run cancel|^git push/.test(c))).toEqual([]);
    expect(w.lines.join()).toContain("run 7 goes on");
  });

  it("knows a run another live process waits for, never its own wait nor one of a process gone", () => {
    const main = tempDir("ci-waits-");
    try {
      const waits = runWaits(main);
      const done = waits.hold(7);
      const file = (/** @type {number} */ pid) => join(main, ".loops/.ci-waits", `7-${pid}`);
      expect([existsSync(file(process.pid)), waits.others(7)]).toEqual([true, false]);
      // Past any pid a system gives.
      writeFileSync(file(2 ** 30), "");
      expect([waits.others(7), existsSync(file(2 ** 30))]).toEqual([false, false]);
      waits.hold(SHA, process.ppid);
      expect([waits.others(7, SHA), waits.others(7)]).toEqual([true, false]);
      waits.hold(7, process.ppid);
      expect([waits.others(7), waits.others(8)]).toEqual([true, false]);
      done();
      expect(existsSync(file(process.pid))).toBe(false);
    } finally {
      removeTemp(main);
    }
  });

  it("a wait whose note can't be written ends without a throw, and its folder unread counts as waited for (RISA-5797)", () => {
    const main = tempDir("ci-waits-");
    try {
      // A file where the folder goes: nothing is written, read or removed under it.
      mkdirSync(join(main, ".loops"));
      writeFileSync(join(main, ".loops/.ci-waits"), "");
      const waits = runWaits(main);
      expect(waits.hold(7)).not.toThrow();
      expect(waits.others(7)).toBe(true);
      // Noted, then not to be removed: a folder that isn't empty stands where the note was.
      rmSync(join(main, ".loops/.ci-waits"));
      const done = waits.hold(7);
      const note = join(main, ".loops/.ci-waits", `7-${process.pid}`);
      rmSync(note);
      mkdirSync(join(note, "in-the-way"), { recursive: true });
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(done).not.toThrow();
        expect(said.mock.calls.join()).toContain(note);
      } finally {
        said.mockRestore();
      }
      expect(existsSync(note)).toBe(true);
    } finally {
      removeTemp(main);
    }
  });

  it("drops the commit's ci/ ref no run started for, and no other commit's (RISA-3172)", async () => {
    const w = cancelWorld([]);
    const git = w.io.git;
    w.io.git = (/** @type {string[]} */ args) =>
      args[0] === "ls-remote"
        ? { ok: true, out: `${SHA}\trefs/heads/${REF}\n${OTHER}\trefs/heads/ci/unit/prd-y` }
        : git(args);
    expect(await main(["cancel", SHA], /** @type {any} */ (w.io))).toBe(EXIT.green);
    expect(w.calls.filter((c) => c.startsWith("git push"))).toEqual([
      `git push --force-with-lease=refs/heads/${REF}:${SHA} origin :refs/heads/${REF}`,
    ]);
    expect(w.lines).toEqual([`dropped ${REF}: no run had started for it`]);
  });

  it("reads unknown when GitHub can't be read or a run won't cancel", async () => {
    expect(await main(["cancel", SHA], /** @type {any} */ (cancelWorld([], { reachable: false }).io))).toBe(
      EXIT.unknown,
    );
    expect(
      await main(["cancel", SHA], /** @type {any} */ (cancelWorld([running], { cancels: false }).io)),
    ).toBe(EXIT.unknown);
    expect(await main(["cancel"], /** @type {any} */ (cancelWorld([]).io))).toBe(EXIT.usage);
  });

  it("cancels a live run only the unfiltered listing shows (RISA-1700)", async () => {
    const w = cancelWorld([running]);
    const gh = w.io.gh;
    w.io.gh = (/** @type {string[]} */ args) =>
      args[1] === "list" && args.includes("--commit") ? { ok: true, out: "[]" } : gh(args);
    expect(await main(["cancel", SHA], /** @type {any} */ (w.io))).toBe(EXIT.green);
    expect(w.calls.filter((c) => c.startsWith("gh run cancel"))).toEqual(["gh run cancel 7"]);
  });
});
