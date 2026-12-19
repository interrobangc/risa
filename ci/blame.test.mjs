// `pnpm prd ci blame`, `ci file`, the infra rerun, the commit status and `ci status`,
// against a fake git, gh, backlog and board. Nothing here reaches a real one.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  HUNG_MESSAGE,
  blameExit,
  brakeNotice,
  clearsBrakeNotice,
  devFindings,
  devResultUsable,
  devRunPlan,
  flakeTopicFor,
  noticeKey,
  blameSlices,
  missingModule,
  slicesNear,
  sortFlakes,
  splitFailures,
  verdictFailures,
} from "./blame.mjs";
import { clearFixedNotices, splitAgainstDev } from "./ci-blame.mjs";
import { EXIT, blame, ciStatus, fileFlakes, main, requestRun } from "./ci.mjs";
import { applyFindings, findingKey, keyMark, pruneQuarantine } from "./filing.mjs";
import { tierData, tiersFrom } from "./tier-data.mjs";
import { MAX_MESSAGE, buildVerdict, failureMessage, staticCrash } from "./write-verdict.mjs";
import { backlogIds, sharedNames } from "../loops/config/config.ts";

const SHA = "a".repeat(40);
const DEV = "d".repeat(40);
const NARROWED = "e".repeat(40);
const UNIT = "scripts/loops/a.test.mjs";
const UNIT2 = "scripts/loops/b.test.mjs";
const INT = "lib/x.int.test.ts";
const test1 = { job: "unit", file: UNIT, name: "one" };
const SPEC = tierData().browserCheckFile("sign-in");
/** Every test file these tests fail in: what a world's branch changed unless it says. */
const TOUCHED = [UNIT, UNIT2, INT, SPEC, "scripts/loops/fictional.test.mjs"].join("\n");
/**
 * A verdict file the project's CI wrote (verdict.fixtures/): read as a file, as
 * `pnpm prd ci` reads one.
 * @param {string} name
 */
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./verdict.fixtures/${name}.json`, import.meta.url), "utf8"));
const test2 = { job: "unit", file: UNIT2, name: "two" };

/** A verdict with the fields the tools read. */
const verdict = (/** @type {any} */ o = {}) => {
  const tests = o.tests ?? [];
  const files = o.files ?? [...new Set(tests.map((/** @type {any} */ t) => t.file))];
  return {
    version: 1,
    commit: o.commit ?? SHA,
    target: o.target ?? o.commit ?? SHA,
    runId: "1",
    tier: o.tier ?? "unit",
    narrowed: !!o.narrowed,
    narrowedFiles: o.narrowedFiles ?? [],
    kind: o.kind ?? "file",
    failed: {
      jobs: o.jobs ?? [...new Set(tests.map((/** @type {any} */ t) => t.job))],
      files,
      tests,
      truncated: !!o.truncated,
      unnamedJobs: o.unnamedJobs ?? [],
      ...(o.hung ? { hung: o.hung } : {}),
    },
    afterRerun: o.afterRerun ?? null,
    flaky: o.flaky ?? [],
    brake: { jobs: o.brakeJobs ?? [], tests: o.brakeTests ?? [], files: o.brakeFiles ?? [] },
    infra: { jobs: o.infra ?? [] },
    quarantined: o.quarantined ?? [],
    quarantineList: o.quarantineList ?? [],
  };
};
/** A narrowed result on dev's tip for these files. */
const onDev = (/** @type {any} */ o = {}, files = [UNIT, UNIT2]) =>
  verdict({ commit: NARROWED, target: DEV, narrowed: true, narrowedFiles: files, kind: "green", ...o });

function world(
  /** @type {any} */ {
    branchVerdict = verdict({ tests: [test1] }),
    dev = onDev(),
    absent = [],
    merges = [],
    diff = /** @type {string | null} */ (null),
    diffOk = true,
    filed = null,
    notices = [],
    items = /** @type {{ id: string, commit: string }[] | null | undefined} */ (undefined),
    tipHas = /** @type {string[]} */ ([]),
    runOn = SHA,
    firstParents = /** @type {string[] | null} */ (null),
    ownFiles = /** @type {Record<string, string[]>} */ ({}),
    runJobs = /** @type {any[] | null} */ (null),
    jobLogs = /** @type {Record<string, string>} */ ({}),
  } = {},
) {
  /** @type {string[]} */ const calls = [];
  /** @type {string[]} */ const lines = [];
  /** @type {any[]} */ const filings = [];
  const board = [...notices];
  let nextNotice = 100;
  let pushedSha = "";
  let clock = 0;
  const branchRun = {
    databaseId: 1,
    headSha: runOn,
    headBranch: "ci/unit/slice-t-5",
    workflowName: "CI",
    status: "completed",
    conclusion: "failure",
    createdAt: "2026-11-22T10:00:00Z",
    url: "https://example.test/run/1",
  };
  const io = {
    git(/** @type {string[]} */ args) {
      calls.push(`git ${args.join(" ")}`);
      const [cmd] = args;
      if (cmd === "fetch") return { ok: true, out: "" };
      if (cmd === "rev-parse")
        return { ok: true, out: String(args.at(-1)).includes("refs/remotes/origin/") ? DEV : SHA };
      if (cmd === "branch") return { ok: true, out: "slice/t/5" };
      if (cmd === "cat-file")
        return { ok: !absent.some((/** @type {string} */ f) => args[2]?.endsWith(`:${f}`)), out: "" };
      if (cmd === "hash-object" || cmd === "mktree") return { ok: true, out: "f".repeat(40) };
      if (cmd === "ls-tree") return { ok: true, out: `100644 blob ${"1".repeat(40)}\tREADME.md` };
      if (cmd === "commit-tree") return { ok: true, out: NARROWED };
      if (cmd === "ls-remote") return { ok: true, out: "" };
      if (cmd === "rev-list") return { ok: !!firstParents, out: (firstParents ?? []).join("\n") };
      if (cmd === "merge-base")
        return { ok: tipHas.includes(String(args[2]).replace("^{commit}", "")), out: "" };
      if (cmd === "push") {
        const to = String(args.at(-1));
        if (!to.startsWith(":")) pushedSha = to.split(":")[0] ?? "";
        return { ok: true, out: "" };
      }
      if (cmd === "log")
        return {
          ok: true,
          out: merges
            .map((/** @type {any} */ m, /** @type {number} */ i) => `m${i}\t${m.subject}`)
            .join("\n"),
        };
      if (cmd === "diff") {
        if (args[2] === "--no-renames") return { ok: true, out: (ownFiles[args[4] ?? ""] ?? []).join("\n") };
        const p = args[1] === "-U0" ? /^m(\d+)\^1$/.exec(args[3] ?? "") : null;
        if (p) return { ok: true, out: merges[Number(p[1])].patch ?? "" };
        const m = /^m(\d+)\^1$/.exec(args[2] ?? "");
        if (m) return { ok: true, out: merges[Number(m[1])].files.join("\n") };
        // No diff given: the branch touched every file its tests fail in (RISA-1851).
        return { ok: diffOk, out: diff ?? TOUCHED };
      }
      return { ok: false, out: "" };
    },
    gh(/** @type {string[]} */ args) {
      calls.push(`gh ${args.join(" ")}`);
      if (args[0] === "api") return { ok: true, out: "" };
      if (args[1] === "list") {
        if (args.includes("--commit"))
          return { ok: true, out: JSON.stringify(args.includes(runOn) ? [branchRun] : []) };
        const runs = pushedSha
          ? [
              {
                ...branchRun,
                databaseId: 2,
                headSha: pushedSha,
                headBranch: args[args.indexOf("--branch") + 1],
                status: "in_progress",
              },
            ]
          : [];
        return { ok: true, out: JSON.stringify(runs) };
      }
      if (args[1] === "view" && args.at(-2) === "--json" && args.at(-1) === "jobs")
        return runJobs ? { ok: true, out: JSON.stringify({ jobs: runJobs }) } : { ok: false, out: "" };
      if (args[1] === "view" && args.includes("--log-failed")) {
        const log = jobLogs[args[args.indexOf("--job") + 1] ?? ""];
        return log === undefined ? { ok: false, out: "" } : { ok: true, out: log };
      }
      if (args[1] === "view")
        return { ok: true, out: JSON.stringify({ status: "completed", conclusion: "success", attempt: 1 }) };
      if (args[1] === "download") {
        const v = args[2] === "1" ? branchVerdict : dev;
        if (!v) return { ok: false, out: "" };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(v));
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
    fileFindings(/** @type {any[]} */ findings, /** @type {boolean} */ push) {
      filings.push({ findings, push });
      if (filed === false) return null;
      return {
        filed: findings.map((f, i) => ({ key: f.key, id: backlogIds().id(900 + i), created: true })),
        removed: [],
        pushed: push ? (filed?.pushed ?? true) : null,
      };
    },
    ...(items === undefined ? {} : { backlogItems: () => items }),
    board: () => ({
      list: () => board,
      post: (/** @type {string} */ text) => void board.push({ id: `n${nextNotice++}`, text }),
      withdraw: (/** @type {string} */ id) =>
        void board.splice(
          board.findIndex((n) => n.id === id),
          1,
        ),
    }),
  };
  return { io, calls, lines, filings, board };
}
const run = (/** @type {any} */ w, json = false) => blame({ branch: "slice/t/5", sha: SHA, json }, w.io);

describe("the split", () => {
  it("is all the branch's when dev passes", async () => {
    const w = world({ branchVerdict: verdict({ tests: [test1, test2] }) });
    expect(await run(w)).toBe(2);
    expect(w.lines.filter((l) => l.includes("the branch's"))).toHaveLength(2);
    expect(w.filings).toEqual([]);
  });

  it("is all dev's when dev fails the same tests", async () => {
    const w = world({
      branchVerdict: verdict({ tests: [test1, test2] }),
      dev: onDev({ kind: "file", tests: [test1, test2] }),
    });
    expect(await run(w)).toBe(0);
    expect(w.filings[0].findings.map((/** @type {any} */ f) => f.prd)).toEqual(["fixes-bug", "fixes-bug"]);
    expect(w.filings[0].push).toBe(false);
    expect(w.filings[0].findings[0].note).toContain("https://example.test/run/1");
    expect(w.filings[0].findings[0].note).toContain("slice/t/5");
  });

  it("splits a mixed run, and a test that fails beside a failing one is still the branch's", async () => {
    const w = world({
      branchVerdict: verdict({ tests: [test1, test2] }),
      dev: onDev({ kind: "file", tests: [test1] }),
    });
    expect(await run(w)).toBe(2);
    expect(w.filings[0].findings).toHaveLength(1);
    expect(w.lines.some((l) => l.includes("dev's") && l.includes(UNIT))).toBe(true);
    expect(w.lines.some((l) => l.includes("the branch's") && l.includes(UNIT2))).toBe(true);
  });

  it("splits a brake the same way, reading what the rerun left", async () => {
    const w = world({
      branchVerdict: verdict({
        kind: "brake",
        tests: [test1, test2],
        afterRerun: { files: [UNIT], tests: [test1] },
        flaky: [{ job: "unit", file: UNIT2, name: "two", brake: false }],
        brakeTests: [test1],
      }),
      dev: onDev({ kind: "brake", tests: [test1], brakeTests: [test1] }),
    });
    expect(await run(w)).toBe(0);
    expect(w.filings[0].findings).toHaveLength(1);
  });

  it("gives a test file dev doesn't have to the branch, without running it", async () => {
    const w = world({ branchVerdict: verdict({ tests: [test1] }), absent: [UNIT] });
    expect(await run(w)).toBe(2);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.lines.some((l) => l.includes("not on dev"))).toBe(true);
  });

  it("runs a failed static or build job's whole tier on dev", () => {
    const plan = (/** @type {string} */ job, /** @type {any[]} */ tests = []) =>
      devRunPlan(
        verdictFailures(verdict({ kind: "brake", tests, jobs: [job], brakeJobs: [job] })),
        () => true,
      ).run;
    expect(plan("static")).toMatchObject({ tier: "static", whole: true });
    expect(plan("build")).toMatchObject({ tier: "full", whole: true });
    expect(plan("static", [{ job: "integration", file: INT, name: "n" }])).toMatchObject({
      tier: "integration",
      whole: true,
    });
  });

  it("takes a failed check job's tier from the tier data's jobs (RISA-1432)", () => {
    /** Tier data of a made-up project: build in BUILD's tier, the last tier "ship". */
    const tiers = (/** @type {string} */ buildTier) =>
      tiersFrom({
        tiers: ["static", "tests", "full", "ship"],
        jobs: {
          static: buildTier === "static" ? ["static", "build"] : ["static"],
          tests: ["tests"],
          full: buildTier === "full" ? ["build"] : ["e2e"],
          ship: ["browser"],
        },
        fileGroups: [{ group: "tests", pattern: "*", tier: "tests" }],
        narrowedTiers: ["tests"],
        browserCheck: "e2e/*.spec.mjs",
        narrowedFile: ".ci-narrowed.json",
        forcedFlakeFile: ".github/ci-force-flake.json",
        refPrefix: "ci/",
      });
    const plan = (/** @type {string} */ job, /** @type {any} */ t) =>
      devRunPlan(verdictFailures(verdict({ kind: "brake", jobs: [job], brakeJobs: [job] })), () => true, t)
        .run;
    expect(plan("build", tiers("static"))).toMatchObject({ tier: "static", whole: true });
    expect(plan("build", tiers("full"))).toMatchObject({ tier: "full", whole: true });
    // A job no tier lists takes the highest tier, never a hard-coded "full".
    expect(plan("lint", tiers("full"))).toMatchObject({ tier: "ship", whole: true });
  });

  it("a failing check job is dev's only when dev's run fails it", async () => {
    const branchVerdict = verdict({ kind: "brake", jobs: ["static"], brakeJobs: ["static"] });
    const whole = (/** @type {any} */ o) => verdict({ commit: DEV, tier: "static", ...o });
    const failing = world({
      branchVerdict,
      dev: whole({ kind: "brake", jobs: ["static"], brakeJobs: ["static"] }),
    });
    expect(await run(failing)).toBe(0);
    expect(await run(world({ branchVerdict, dev: whole({ kind: "green" }) }))).toBe(2);
  });

  it("names the slices whose merges changed the test's directory", async () => {
    expect(
      slicesNear(
        [
          { subject: "feat(t): a (slice 2, B-1)", files: ["scripts/loops/x.mjs"] },
          { subject: "feat(t): b (slice 3)", files: ["web/y.ts"] },
          { subject: "chore: merge dev", files: ["scripts/loops/z.mjs"] },
        ],
        UNIT,
      ),
    ).toEqual([2]);
    const w = world({ merges: [{ subject: "feat(t): a (slice 2, B-1)", files: ["scripts/loops/x.mjs"] }] });
    await run(w);
    expect(w.lines.some((l) => l.includes("(slices 2)"))).toBe(true);
  });

  describe("a missing module (RISA-1358)", () => {
    const missing = {
      ...test1,
      message:
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/tmp/fx/scripts/loops/slice-handoff.mjs' imported from /tmp/fx/scripts/loops/context.mjs",
    };
    const near = (/** @type {number} */ n) => ({
      subject: `feat(t): near ${n} (slice ${n}, B-${n})`,
      files: [`scripts/loops/n${n}.mjs`],
      added: [],
      lines: [`import { x } from "./n${n}-helper.mjs";`],
    });
    const adder = {
      subject: "feat(t): the hand-off (slice 99, B-99)",
      files: ["scripts/loops/context.mjs", "scripts/loops/slice-handoff.mjs"],
      added: ["scripts/loops/slice-handoff.mjs"],
      lines: ['import { handoff } from "./slice-handoff.mjs";'],
    };

    it("reads the module from Node's and Vite's messages, and nothing from others", () => {
      expect(missingModule(missing)).toBe("slice-handoff.mjs");
      expect(missingModule({ message: "Error: Cannot find module './a/b.js'" })).toBe("b.js");
      expect(missingModule({ message: "Error: Cannot find package 'left-pad' imported from /x.mjs" })).toBe(
        "left-pad",
      );
      expect(missingModule({ message: "Failed to load url ./c.mjs (resolved id: ./c.mjs) in /x.mjs" })).toBe(
        "c.mjs",
      );
      expect(missingModule({ message: "expected 1 to be 2" })).toBeNull();
      expect(missingModule({ file: UNIT })).toBeNull();
    });

    it("blames only the slice that added the module or its import", () => {
      expect(blameSlices([near(94), near(96), adder, near(97)], missing)).toEqual({
        slices: [99],
        why: "added slice-handoff.mjs, which can't be found",
      });
      const importOnly = { ...adder, files: ["scripts/loops/context.mjs"], added: [] };
      expect(blameSlices([near(94), importOnly], missing)).toEqual({
        slices: [99],
        why: "added the import of slice-handoff.mjs, which can't be found",
      });
    });

    it("falls back to the area's slices when no slice added it, or for any other failure", () => {
      expect(blameSlices([near(94), near(96), near(97)], missing)).toEqual({
        slices: [94, 96, 97],
        why: null,
      });
      expect(blameSlices([near(94), adder], test1)).toEqual({ slices: [94, 99], why: null });
    });

    it("says in the blame line why that slice was chosen", async () => {
      const patch = (/** @type {string} */ file, /** @type {string[]} */ lines, isNew = false) =>
        [
          `diff --git a/${file} b/${file}`,
          ...(isNew ? ["new file mode 100644"] : []),
          `--- a/${file}`,
          `+++ b/${file}`,
          "@@ -0,0 +1 @@",
          ...lines.map((l) => `+${l}`),
        ].join("\n");
      const merges = [
        { ...near(94), patch: patch("scripts/loops/n94.mjs", near(94).lines) },
        { ...near(96), patch: patch("scripts/loops/n96.mjs", near(96).lines) },
        {
          ...adder,
          patch: [
            patch("scripts/loops/context.mjs", adder.lines),
            patch("scripts/loops/slice-handoff.mjs", ["export const handoff = 1;"], true),
          ].join("\n"),
        },
      ];
      const w = world({ branchVerdict: verdict({ tests: [missing] }), merges });
      expect(await run(w)).toBe(2);
      expect(w.lines).toContainEqual(
        `  the branch's: ${UNIT}: one (slice 99: added slice-handoff.mjs, which can't be found)`,
      );
      const j = world({ branchVerdict: verdict({ tests: [missing] }), merges });
      await run(j, true);
      expect(JSON.parse(j.lines[0] ?? "").branchFailures[0]).toMatchObject({
        slices: [99],
        slicesWhy: "added slice-handoff.mjs, which can't be found",
      });
      const none = world({ branchVerdict: verdict({ tests: [missing] }), merges: merges.slice(0, 2) });
      await run(none);
      expect(none.lines.some((l) => l.endsWith("(slices 94, 96)"))).toBe(true);
    });
  });

  describe("a failure that names other files (RISA-3728, RISA-3683)", () => {
    const guard = {
      job: "unit",
      file: "loops/test-support/test-env.test.mjs",
      name: "scratch env",
      message: "scratch env leaked in loops/x/a.test.mjs:377:5",
    };
    const ts = { job: "unit", file: "loops/checks/node-modules-ts.test.mjs", name: "ts modules" };
    const reaches = { ...ts, message: "./ci/ci-runs.mjs reaches ci/job-causes.ts" };
    const merge = (
      /** @type {number} */ n,
      /** @type {string[]} */ files,
      /** @type {string[]} */ added = [],
    ) => ({
      subject: `feat(t): s${n} (slice ${n}, B-${n})`,
      files,
      added,
      lines: [],
    });

    it("blames the slice that changed a named file, not the guard's directory", () => {
      const merges = [merge(3, ["loops/test-support/x.mjs"]), merge(4, ["loops/x/a.test.mjs"])];
      expect(blameSlices(merges, guard)).toEqual({
        slices: [4],
        why: "changed loops/x/a.test.mjs, which the failure names",
      });
    });

    it("blames only the slice that added a named file over those that changed another", () => {
      const merges = [
        merge(5, ["ci/ci-runs.mjs"]),
        merge(6, ["ci/ci-runs.mjs", "ci/job-causes.ts"], ["ci/job-causes.ts"]),
        merge(7, ["ci/ci-runs.mjs"]),
      ];
      expect(blameSlices(merges, reaches)).toEqual({
        slices: [6],
        why: "added ci/job-causes.ts, which the failure names",
      });
    });

    it("falls back to the directory when no merge has a named file, and a missing module still wins", () => {
      const merges = [merge(3, ["loops/test-support/x.mjs"]), merge(8, ["web/y.ts"])];
      expect(blameSlices(merges, guard)).toEqual({ slices: [3], why: null });
      const both = {
        ...guard,
        message: "Error: Cannot find module './gone.mjs' imported from loops/x/a.test.mjs",
      };
      const withAdder = [
        merge(4, ["loops/x/a.test.mjs"]),
        merge(9, ["loops/y/gone.mjs"], ["loops/y/gone.mjs"]),
      ];
      expect(blameSlices(withAdder, both)).toEqual({
        slices: [9],
        why: "added gone.mjs, which can't be found",
      });
    });

    it("blame reads the merges' patches for a named path, so an added file is seen", async () => {
      const patch = (/** @type {string} */ file, isNew = false) =>
        [`diff --git a/${file} b/${file}`, ...(isNew ? ["new file mode 100644"] : []), "+x"].join("\n");
      const merges = [
        { ...merge(5, ["ci/ci-runs.mjs"]), patch: patch("ci/ci-runs.mjs") },
        {
          ...merge(6, ["ci/ci-runs.mjs", "ci/job-causes.ts"]),
          patch: [patch("ci/ci-runs.mjs"), patch("ci/job-causes.ts", true)].join("\n"),
        },
      ];
      const w = world({
        branchVerdict: verdict({ tests: [reaches] }),
        dev: onDev({}, [reaches.file]),
        merges,
        diff: reaches.file,
      });
      await run(w, true);
      expect(JSON.parse(w.lines[0] ?? "").branchFailures[0]).toMatchObject({
        slices: [6],
        slicesWhy: "added ci/job-causes.ts, which the failure names",
      });
    });
  });

  it("prints one JSON object with --json", async () => {
    const w = world();
    expect(await run(w, true)).toBe(2);
    expect(w.lines).toHaveLength(1);
    expect(JSON.parse(w.lines[0] ?? "").branchFailures[0]).toMatchObject({ file: UNIT, slices: [] });
  });
});

describe("blame reads a flake verdict (RISA-1566)", () => {
  const flaky = { ...test1, brake: false };
  const flakeVerdict = verdict({ kind: "flake", tests: [test1], flaky: [flaky] });
  const merges = [
    { subject: "feat(t): a (slice 2, B-1)", files: [UNIT] },
    { subject: "feat(t): b (slice 3, B-2)", files: ["scripts/loops/x.mjs"] },
  ];

  it("names the slice whose merge touched the flaky file, and says flake on its line", async () => {
    const w = world({ branchVerdict: flakeVerdict, merges, diff: `${UNIT}\nscripts/loops/x.mjs` });
    expect(await run(w)).toBe(2);
    expect(w.lines).toContain(`  the branch's flake (passed on rerun): ${UNIT}: one (slices 2)`);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.filings).toEqual([]);
  });

  it("names the trunk when the branch didn't touch the flaky file", async () => {
    const w = world({ branchVerdict: flakeVerdict, merges: [merges[1]], diff: "scripts/loops/x.mjs" });
    expect(await run(w)).toBe(0);
    const line = w.lines.find((l) => l.includes(UNIT));
    expect(line).toMatch(/^ {2}\S+'s flake \(passed on rerun\): /);
    expect(line).not.toContain("the branch's");
    expect(line).not.toContain("slices");
  });

  it("gives each flake's owner and slices in the JSON", async () => {
    const w = world({ branchVerdict: flakeVerdict, merges, diff: UNIT });
    expect(await run(w, true)).toBe(2);
    expect(w.lines).toHaveLength(1);
    const out = JSON.parse(w.lines[0] ?? "");
    expect(out.kind).toBe("flake");
    expect(out.flakes[0]).toMatchObject({ file: UNIT, name: "one", owner: "branch", slices: [2] });
  });

  it("is unknown when it can't read what the branch changed", async () => {
    const w = world({ branchVerdict: flakeVerdict, diffOk: false });
    expect(await run(w)).toBe(EXIT.unknown);
  });

  it("a file or brake verdict reads as before", async () => {
    const w = world();
    expect(await run(w)).toBe(2);
    expect(w.lines.some((l) => l.startsWith(`  the branch's: ${UNIT}`))).toBe(true);
    expect(w.lines.some((l) => l.includes("flake"))).toBe(false);
    const braking = verdict({ kind: "brake", tests: [test1], brakeTests: [test1] });
    const b = world({
      branchVerdict: braking,
      dev: onDev({ kind: "brake", tests: [test1], brakeTests: [test1] }),
    });
    expect(await run(b)).toBe(0);
    expect(b.lines.some((l) => l.includes("flake"))).toBe(false);
  });
});

describe("blame says what it waits for (RISA-1365)", () => {
  /** The lines printed when the trunk run is pushed, the start of its wait. */
  const atPush = (/** @type {any} */ w) => {
    /** @type {string[] | null} */ let seen = null;
    const git = w.io.git;
    w.io.git = (/** @type {string[]} */ args) => {
      if (args[0] === "push" && !seen) seen = [...w.lines];
      return git(args);
    };
    return () => seen;
  };

  it("prints the header, then what it runs on the trunk and how long it may wait, before the wait", async () => {
    const w = world({ branchVerdict: verdict({ tests: [test1, test2] }) });
    const before = atPush(w);
    expect(await run(w)).toBe(2);
    const seen = before() ?? [];
    expect(seen[0]).toBe(`blame: slice/t/5 at ${SHA.slice(0, 8)} against dev ${DEV.slice(0, 8)}`);
    expect(seen.slice(1, 3)).toEqual([
      `  not yet compared with dev: ${UNIT}: one`,
      `  not yet compared with dev: ${UNIT2}: two`,
    ]);
    expect(seen[3]).toBe(
      `  running 2 failing test files (unit) on dev ${DEV.slice(0, 8)} to compare, waiting up to 30 min`,
    );
    expect(seen).toHaveLength(4);
    const ended = w.lines.findIndex((l) => /^ {2}dev's run ended after \d+m\d\ds: green$/.test(l));
    expect(ended).toBeGreaterThan(3);
    expect(w.lines.findIndex((l) => l.includes("the branch's"))).toBeGreaterThan(ended);
  });

  it("keeps --json to one JSON line on stdout", async () => {
    const w = world();
    const before = atPush(w);
    expect(await run(w, true)).toBe(2);
    expect(before()).toEqual([]);
    expect(w.lines).toHaveLength(1);
    expect(JSON.parse(w.lines[0] ?? "")).toMatchObject({ dev: DEV });
  });

  it("starts no run when every failing test file is absent on the trunk, and says so", async () => {
    const w = world({ absent: [UNIT] });
    expect(await run(w)).toBe(2);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.lines[1]).toBe(`  no run on dev ${DEV.slice(0, 8)}: no failing test file is there`);
  });

  /** A world whose trunk tip has its own push run with this verdict. */
  const trunkHas = (/** @type {any} */ devVerdict, /** @type {any} */ o = {}) => {
    const w = world({ branchVerdict: verdict({ tests: [test1, test2] }), dev: devVerdict, ...o });
    const gh = w.io.gh;
    w.io.gh = (/** @type {string[]} */ args) => {
      if (args[1] === "list" && args.includes("--commit") && args.includes(DEV)) {
        w.calls.push(`gh ${args.join(" ")}`);
        const own = {
          databaseId: 3,
          headSha: DEV,
          headBranch: "dev",
          workflowName: "CI",
          status: "completed",
          conclusion: "success",
          createdAt: "2026-11-22T09:00:00Z",
        };
        return { ok: true, out: JSON.stringify([own]) };
      }
      return gh(args);
    };
    return w;
  };

  it("reads the trunk's own verdict for its tip instead of starting a run when it covers the files", async () => {
    const w = trunkHas(verdict({ commit: DEV, kind: "file", tests: [test1] }));
    expect(await run(w)).toBe(2);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.lines[1]).toBe(`  dev ${DEV.slice(0, 8)} already has a file unit verdict: no run`);
    expect(w.lines.some((l) => l.startsWith("  dev's:") && l.includes(UNIT))).toBe(true);
    expect(w.lines.some((l) => l.startsWith("  the branch's:") && l.includes(UNIT2))).toBe(true);
  });

  it("still runs when the trunk's own verdict ran a lower tier, or another commit", async () => {
    const intTest = { job: "integration", file: INT, name: "i" };
    const low = trunkHas(verdict({ commit: DEV, kind: "green", tier: "unit" }), {
      branchVerdict: verdict({ tests: [intTest] }),
      dev: verdict({ commit: DEV, kind: "green", tier: "unit" }),
    });
    await run(low);
    expect(low.calls.some((c) => c.startsWith("git push"))).toBe(true);
    const other = trunkHas(verdict({ commit: SHA, kind: "green" }));
    await run(other);
    expect(other.calls.some((c) => c.startsWith("git push"))).toBe(true);
  });

  /** A world whose repo has a finished narrowed run 7 (the gate's) with this verdict, on REF. */
  const narrowedRan = (
    /** @type {any} */ devVerdict,
    ref = `ci/unit/dev-narrowed-${NARROWED.slice(0, 8)}`,
  ) => {
    const w = world({ branchVerdict: verdict({ tests: [test1, test2] }), dev: devVerdict });
    const gh = w.io.gh;
    w.io.gh = (/** @type {string[]} */ args) => {
      const got = gh(args);
      if (args[1] !== "list" || args.includes("--commit") || args.includes("--branch")) return got;
      const gate = {
        databaseId: 7,
        headSha: NARROWED,
        headBranch: ref,
        workflowName: "CI",
        status: "completed",
        conclusion: "failure",
        createdAt: "2026-11-22T09:30:00Z",
      };
      return { ok: true, out: JSON.stringify([...JSON.parse(got.out), gate]) };
    };
    return w;
  };
  const failsUnit = () => onDev({ kind: "file", tests: [test1] });

  it("reads the narrowed run the gate just ran on the trunk's tip instead of pushing another (RISA-3358)", async () => {
    const w = narrowedRan(failsUnit());
    expect(await run(w)).toBe(2);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.lines[1]).toBe(
      `  dev ${DEV.slice(0, 8)} already has a narrowed file unit verdict (run 7): no run`,
    );
    expect(w.lines.some((l) => l.startsWith("  dev's:") && l.includes(UNIT))).toBe(true);
    expect(w.lines.some((l) => l.startsWith("  the branch's:") && l.includes(UNIT2))).toBe(true);
  });

  it("still runs when the narrowed run was for an older trunk tip, ran other files, or another tier", async () => {
    for (const w of [
      narrowedRan(onDev({ kind: "file", tests: [test1], target: "c".repeat(40) })),
      narrowedRan(onDev({ kind: "green" }, [UNIT])),
      narrowedRan(failsUnit(), `ci/integration/dev-narrowed-${NARROWED.slice(0, 8)}`),
    ]) {
      await run(w);
      expect(w.calls.some((c) => c.startsWith("git push"))).toBe(true);
    }
  });

  it("the gate's own split reads it too, so a rerun onto the same trunk tip pushes nothing", async () => {
    const w = narrowedRan(failsUnit());
    const branchVerdict = verdict({ tests: [test1, test2] });
    const gate = () =>
      splitAgainstDev({ branch: "slice/t/5", verdict: branchVerdict, run: null, waitMin: 1 }, w.io);
    for (const round of [await gate(), await gate()]) {
      expect(round).toMatchObject({ devSha: DEV, code: 2 });
      expect(/** @type {any} */ (round).split.dev.map((/** @type {any} */ f) => f.file)).toEqual([UNIT]);
    }
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
  });
});

describe("blame names the failures before it compares (RISA-1438)", () => {
  const TRUNK_PARENT = "c".repeat(40);
  /** The lines printed when the trunk run is pushed, the start of its wait. */
  const atPush = (/** @type {any} */ w) => {
    /** @type {string[] | null} */ let seen = null;
    const git = w.io.git;
    w.io.git = (/** @type {string[]} */ args) => {
      if (args[0] === "push" && !seen) seen = [...w.lines];
      return git(args);
    };
    return () => seen;
  };

  it("prints a one-failure verdict's test and its slices before any trunk run is requested", async () => {
    const w = world({
      merges: [
        { subject: "chore(t): merge slice/t/3 (slice 3)", files: ["scripts/loops/a.mjs"] },
        { subject: "chore(t): merge slice/t/4 (slice 4)", files: ["web/b.js"] },
      ],
    });
    const before = atPush(w);
    expect(await run(w)).toBe(2);
    expect(before()).toEqual([
      `blame: slice/t/5 at ${SHA.slice(0, 8)} against dev ${DEV.slice(0, 8)}`,
      `  not yet compared with dev: ${UNIT}: one (slices 3)`,
      `  running 1 failing test file (unit) on dev ${DEV.slice(0, 8)} to compare, waiting up to 30 min`,
    ]);
    expect(w.lines).toContain(`  the branch's: ${UNIT}: one (slices 3)`);
    expect(w.calls.filter((c) => c.startsWith("git log --merges"))).toHaveLength(1);
  });

  /** A trunk tip DEV with no run of its own, its first parent TRUNK_PARENT a green push run. */
  const parentGreen = (/** @type {string[]} */ tipFiles) => {
    const w = world({ dev: verdict({ commit: TRUNK_PARENT, kind: "green" }) });
    const { git, gh } = w.io;
    w.io.git = (/** @type {string[]} */ args) => {
      if (args[0] === "rev-list" && args.at(-1) === DEV) {
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: true, out: [DEV, TRUNK_PARENT].join("\n") };
      }
      if (args[0] === "diff" && args[2] === "--no-renames" && args[4] === DEV) {
        w.calls.push(`git ${args.join(" ")}`);
        return { ok: true, out: tipFiles.join("\n") };
      }
      return git(args);
    };
    w.io.gh = (/** @type {string[]} */ args) => {
      if (args[1] === "list" && args.includes("--commit") && args.includes(TRUNK_PARENT)) {
        w.calls.push(`gh ${args.join(" ")}`);
        const own = {
          databaseId: 3,
          headSha: TRUNK_PARENT,
          headBranch: "dev",
          workflowName: "CI",
          status: "completed",
          conclusion: "success",
          createdAt: "2026-11-22T09:00:00Z",
        };
        return { ok: true, out: JSON.stringify([own]) };
      }
      return gh(args);
    };
    return w;
  };

  it("reads a covering verdict behind the trunk's tip past docs or tooling, and requests no run", async () => {
    const w = parentGreen(["docs/a.md"]);
    expect(await run(w)).toBe(2);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(false);
    expect(w.lines).toContain(
      `  dev ${DEV.slice(0, 8)} has none; reading dev ${TRUNK_PARENT.slice(0, 8)}'s green unit verdict (only docs, tooling or CI lists since): no run`,
    );
    expect(w.lines.some((l) => l.startsWith("  not yet compared"))).toBe(false);
    expect(w.lines.some((l) => l.startsWith("  the branch's:") && l.includes(UNIT))).toBe(true);
  });

  it("still requests the run when no verdict on the trunk covers it", async () => {
    const w = parentGreen(["web/a.js"]);
    await run(w);
    expect(w.calls.some((c) => c.startsWith("git push"))).toBe(true);
    expect(w.calls.some((c) => c.includes(`--commit ${TRUNK_PARENT}`))).toBe(false);
    expect(w.lines.some((l) => l.includes("has none; reading"))).toBe(false);
  });
});

describe("a verdict behind docs-only commits on the tip (RISA-1378)", () => {
  const PARENT = "b".repeat(40);
  const behind = (/** @type {string[]} */ tipFiles) =>
    world({
      branchVerdict: verdict({ commit: PARENT, tests: [test1] }),
      runOn: PARENT,
      firstParents: [SHA, PARENT],
      ownFiles: { [SHA]: tipFiles },
    });

  it("splits the parent's verdict when the tip changed only a doc", async () => {
    const w = behind(["docs/a.md"]);
    expect(await run(w)).toBe(2);
    expect(w.lines).toContain(
      `blame: no verdict on ${SHA.slice(0, 8)}; reading ${PARENT.slice(0, 8)}'s (only docs, tooling or CI lists since)`,
    );
    expect(w.lines.some((l) => l.startsWith(`blame: slice/t/5 at ${PARENT.slice(0, 8)} against`))).toBe(true);
    expect(w.lines.some((l) => l.includes("the branch's") && l.includes(UNIT))).toBe(true);
  });

  it("gives the parent's commit in the JSON", async () => {
    const w = behind(["docs/a.md"]);
    /** @type {string[]} */ const out = [];
    expect(
      await blame({ branch: "slice/t/5", sha: SHA, json: true }, { ...w.io, log: (l) => out.push(l) }),
    ).toBe(2);
    expect(JSON.parse(out.at(-1) ?? "{}").commit).toBe(PARENT);
  });

  it("says no verdict for the tip when the tip changed code", async () => {
    const w = behind(["web/a.js"]);
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines.some((l) => l.includes(`no verdict for ${SHA.slice(0, 8)}`))).toBe(true);
    expect(w.lines.some((l) => l.includes("reading"))).toBe(false);
  });
});

describe("a landing merge tip with no run of its own (RISA-3627)", () => {
  const LANDED = "b".repeat(40);
  /** The trunk tip is a merge; only its second parent has a run. */
  const landing = (/** @type {string} */ landedTree) => {
    const w = world({
      dev: verdict({ commit: LANDED, ref: "ci/unit/slice-t-5", kind: "green", tier: "unit" }),
    });
    const { git, gh } = w.io;
    w.io.git = (args) => {
      if (args[0] !== "rev-parse" || args[1] !== `${DEV}^2`) return git(args);
      return { ok: true, out: [LANDED, "1".repeat(40), landedTree].join("\n") };
    };
    w.io.gh = (args) => {
      if (args[1] !== "list" || !args.includes(LANDED)) return gh(args);
      const landed = {
        databaseId: 3,
        headSha: LANDED,
        headBranch: "ci/unit/slice-t-5",
        workflowName: "CI",
        status: "completed",
        conclusion: "success",
        createdAt: "2026-11-22T09:00:00Z",
      };
      return { ok: true, out: JSON.stringify([landed]) };
    };
    return w;
  };
  const pushes = (/** @type {any} */ w) =>
    w.calls.filter((/** @type {string} */ c) => c.startsWith("git push"));

  it("reads the landed tip's verdict when the trees match, and pushes no run", async () => {
    const w = landing("1".repeat(40));
    expect(await run(w)).toBe(2);
    expect(pushes(w)).toEqual([]);
    expect(w.lines.some((l) => l.includes("the branch's") && l.includes(UNIT))).toBe(true);
  });

  it("still pushes a run when the merge's tree differs", async () => {
    const w = landing("2".repeat(40));
    await run(w);
    expect(pushes(w).length).toBeGreaterThan(0);
  });
});

describe("a browser check's failure", () => {
  const spec = SPEC;
  const failed = {
    afterRerun: { files: [spec], tests: [] },
    failed: { jobs: ["browser"], files: [spec], tests: [], unnamedJobs: [] },
  };

  it("is named, so the verdict's list is whole", () => {
    expect(verdictFailures(failed)).toMatchObject({ files: [spec], partial: false });
  });

  it("needs a whole candidate run on dev: a narrowed run has no browser job", () => {
    expect(devRunPlan(verdictFailures(failed), () => true).run).toEqual({
      tier: "candidate",
      files: [spec],
      whole: true,
    });
  });

  it("files a flake with no quarantine entry", () => {
    const { findings } = sortFlakes([{ job: "browser", file: spec, name: null, brake: false }], [], {
      branch: "rc/1",
    });
    expect(findings[0]?.quarantine).toBeNull();
    expect(findings[0]?.note).toContain("a browser check is filed, never quarantined");
  });
});

describe("unknown is never green", () => {
  it.each([
    ["an infra dev run", onDev({ kind: "infra", infra: ["unit"] })],
    ["an unknown kind", onDev({ kind: "something-new" })],
    ["a cut-short dev run", onDev({ kind: "file", tests: [test1], truncated: true })],
    ["a dev run for another commit", onDev({ target: "c".repeat(40) })],
    ["a dev run that didn't cover the file", onDev({}, [UNIT2])],
    ["no dev verdict", null],
    [
      "a flake on dev",
      onDev({ kind: "flake", flaky: [{ job: "unit", file: UNIT, name: "one", brake: false }] }),
    ],
  ])("%s leaves the failure unknown and files nothing", async (_label, dev) => {
    const w = world({ dev });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines.some((l) => l.includes("unknown:"))).toBe(true);
    expect(w.filings).toEqual([]);
  });

  it("a cut-short branch verdict can't read as all dev's", async () => {
    const w = world({
      branchVerdict: verdict({ tests: [test1], truncated: true }),
      dev: onDev({ kind: "file", tests: [test1] }),
    });
    expect(await run(w)).toBe(EXIT.unknown);
  });

  it("a failed job with no named test can't read as all dev's", () => {
    const failures = verdictFailures(verdict({ tests: [test1], jobs: ["unit", "integration"] }));
    expect(failures.partial).toBe(true);
  });

  it("blame refuses a verdict that isn't file or brake", async () => {
    expect(await run(world({ branchVerdict: verdict({ kind: "green" }) }))).toBe(EXIT.unknown);
  });

  it("files a hung file against that file, its message saying it hung", () => {
    const failures = verdictFailures(verdict({ files: [UNIT], jobs: ["unit"], hung: [UNIT] }));
    expect(failures).toMatchObject({ files: [UNIT], hung: [UNIT], partial: false });
    const s = splitFailures(failures, onDev({ files: [UNIT], jobs: ["unit"], kind: "file" }), []);
    expect(s.dev).toMatchObject([{ file: UNIT, name: null, message: HUNG_MESSAGE }]);
    const passed = splitFailures(failures, onDev(), []);
    expect(passed.branch).toMatchObject([{ file: UNIT, message: HUNG_MESSAGE }]);
  });

  it("a verdict from before hung files names none", () => {
    expect(verdictFailures(verdict({ files: [UNIT], jobs: ["unit"] })).hung).toEqual([]);
  });

  it("with no dev result nothing is placed on dev or the branch", () => {
    const s = splitFailures(verdictFailures(verdict({ tests: [test1] })), null, []);
    expect(s).toMatchObject({ dev: [], branch: [] });
    expect(s.unknown).toHaveLength(1);
  });
});

describe("one clean trunk run can't clear a test in a file the branch didn't touch (RISA-1851)", () => {
  const failures = () => verdictFailures(verdict({ tests: [test1] }));

  it("is unknown outside the touched files, the branch's inside them or with none given", () => {
    const outside = splitFailures(failures(), onDev(), [], [], new Set([UNIT2]));
    expect(outside).toMatchObject({
      branch: [],
      unknown: [{ file: UNIT, name: "one", passedOnTrunk: true }],
    });
    expect(blameExit(outside)).toBe(5);
    const inside = splitFailures(failures(), onDev(), [], [], new Set([UNIT]));
    expect(inside.branch).toMatchObject([{ file: UNIT, name: "one" }]);
    expect(blameExit(inside)).toBe(2);
    expect(splitFailures(failures(), onDev(), []).branch).toHaveLength(1);
  });

  it("a whole-file failure, a job failure and an absent file place as before", () => {
    const none = new Set();
    const file = splitFailures(
      verdictFailures(verdict({ files: [UNIT], jobs: ["unit"] })),
      onDev(),
      [],
      [],
      none,
    );
    expect(file.branch).toMatchObject([{ file: UNIT, name: null }]);
    const job = splitFailures(
      { ...failures(), tests: [], files: [], jobs: ["static"] },
      onDev(),
      [],
      [],
      none,
    );
    expect(job.branch).toMatchObject([{ job: "static" }]);
    const absent = splitFailures(failures(), onDev(), [UNIT], [], none);
    expect(absent.branch).toMatchObject([{ file: UNIT, absent: true }]);
  });

  it("blame leaves it unknown and files nothing when the branch changed another file", async () => {
    const w = world({ diff: "scripts/loops/x.mjs" });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.calls).toContain(`git diff --name-only ${DEV}...${SHA}`);
    expect(w.filings).toEqual([]);
  });

  it("a failed read of what the branch changed places as before", async () => {
    expect(await run(world({ diff: "scripts/loops/x.mjs", diffOk: false }))).toBe(2);
  });
});

describe("blame never clears a failure it didn't compare", () => {
  // The verdicts below are the project CI's own (verdict.fixtures/): a narrowed
  // dev run is on commit NARROWED for target DEV, the branch's on SHA.

  it("B-587: a test dev skipped as quarantined stays unknown", async () => {
    const w = world({ dev: fixture("dev-quarantined-skipped") });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines.some((l) => l.includes("unknown:") && l.includes(UNIT))).toBe(true);
    expect(w.filings).toEqual([]);
  });

  it("B-587: a quarantined test that failed in dev's quarantine step stays unknown", async () => {
    const w = world({ dev: fixture("dev-quarantined-failed") });
    expect(await run(w)).toBe(EXIT.unknown);
  });

  it("B-587: a quarantined test that passed in dev's quarantine step is the branch's", async () => {
    const w = world({ dev: fixture("dev-quarantined-passed") });
    expect(await run(w)).toBe(2);
  });

  it("B-587: a dev verdict with no quarantine list can't clear a named test", async () => {
    const { quarantineList: _gone, ...older } = onDev();
    expect(await run(world({ dev: older }))).toBe(EXIT.unknown);
  });

  it("B-588: a flake doesn't explain a failed job", async () => {
    const branchVerdict = fixture("branch-flake-failed-job");
    expect(branchVerdict.kind).toBe("file");
    const w = world({ branchVerdict });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.filings).toEqual([]);
  });

  // The unit job's flake, beside an integration failure dev has too: the unit
  // job failed (branch-flake-beside-failure) or passed on its rerun (…-passed-rerun).
  const intOnDev = () =>
    onDev({ kind: "file", tests: [{ job: "integration", file: INT, name: "n" }] }, [INT]);

  it("B-588: an unexplained job beside a failure dev has too isn't all dev's", async () => {
    expect(await run(world({ branchVerdict: fixture("branch-flake-beside-failure"), dev: intOnDev() }))).toBe(
      EXIT.unknown,
    );
  });

  it("B-588: a job that passed on its rerun still leaves the rest all dev's", async () => {
    expect(
      await run(world({ branchVerdict: fixture("branch-flake-beside-passed-rerun"), dev: intOnDev() })),
    ).toBe(0);
  });

  /** A real narrowed dev verdict whose unit job failed to load the file. */
  const loadFailureOnDev = () => fixture("dev-load-failure");

  it("B-589: a named failure against a dev load failure stays unknown", async () => {
    const w = world({ dev: loadFailureOnDev() });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.filings).toEqual([]);
  });

  it("B-590: a branch load failure against dev's named failure stays unknown", async () => {
    const branchVerdict = fixture("branch-load-failure");
    const dev = fixture("dev-named-failure");
    const w = world({ branchVerdict, dev });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines.some((l) => l.includes("unknown:") && l.includes(UNIT))).toBe(true);
    expect(w.filings).toEqual([]);
  });

  it("B-589: a file failure against a dev load failure is still dev's", async () => {
    const branchVerdict = verdict({ files: [UNIT], jobs: ["unit"] });
    expect(await run(world({ branchVerdict, dev: loadFailureOnDev() }))).toBe(0);
  });
});

describe("filing a dev failure", () => {
  const item = () => ({ id: "B-1", title: "t", status: "triaged", notes: "" });
  const finding = { key: "k1", title: "t", prd: "fixes-bug", note: "found" };
  const writer = (/** @type {any} */ b) => ({
    add(/** @type {any} */ f) {
      const it = { ...item(), id: `B-${b.items.length + 1}`, notes: f.note };
      b.items.push(it);
      return it;
    },
    note(/** @type {any} */ it, /** @type {string} */ text) {
      it.notes += `\n${text}`;
    },
  });

  it("files once, and a second find adds a note", () => {
    const b = { items: /** @type {any[]} */ ([]) };
    expect(applyFindings(b, null, [finding], writer(b)).filed[0]).toMatchObject({ created: true });
    expect(applyFindings(b, null, [finding], writer(b)).filed[0]).toMatchObject({
      created: false,
      id: "B-1",
    });
    expect(b.items).toHaveLength(1);
    expect(b.items[0].notes.split("\n")).toEqual([`${keyMark("k1")} found`, "found"]);
  });

  it("a finished item's key starts a new one", () => {
    const b = { items: [{ ...item(), status: "landed", notes: keyMark("k1") }] };
    expect(applyFindings(b, null, [finding], writer(b)).filed[0]).toMatchObject({ created: true, id: "B-2" });
  });

  it("a done item's quarantine entry leaves; an unknown item's stays", () => {
    const text = `# head\n${UNIT}\tone\tB-1\n${UNIT}\ttwo\tB-2\n${UNIT}\tthree\tB-3\n${UNIT}\tfour\tB-9\n`;
    const out = pruneQuarantine(
      text,
      [
        { ...item(), status: "landed" },
        { ...item(), id: "B-2" },
      ],
      ["B-3"],
    );
    expect(out.removed).toHaveLength(2);
    expect(out.text).toBe(`# head\n${UNIT}\ttwo\tB-2\n${UNIT}\tfour\tB-9\n`);
  });

  it("a dev brake posts one notice, and a later pass withdraws it", async () => {
    const braking = { branchVerdict: verdict({ kind: "brake", tests: [test1], brakeTests: [test1] }) };
    const dev = onDev({ kind: "brake", tests: [test1], brakeTests: [test1] });
    const first = world({ ...braking, dev });
    await run(first);
    expect(first.board).toHaveLength(1);
    expect(first.board[0].text).toBe(`dev brake B-900 ${keyMark(findingKey(test1))}: ${UNIT}: one`);

    const again = world({ ...braking, dev, notices: first.board });
    await run(again);
    expect(again.board).toHaveLength(1);

    const other = { id: "n1", text: "someone else's notice" };
    const passed = world({ ...braking, dev: onDev(), notices: [...first.board, other] });
    expect(await run(passed)).toBe(2);
    expect(passed.board).toEqual([other]);
  });

  it("a test absent on dev proves nothing about a brake on it", async () => {
    const notice = { id: "n5", text: `dev brake B-1 ${keyMark(findingKey(test1))}: x` };
    const w = world({ absent: [UNIT], notices: [notice] });
    await run(w);
    expect(w.board).toEqual([notice]);
  });
});

// RISA-1112: the notices and filed items name the config's trunk; old dev notices still parse.
describe("the trunk in blame's words", () => {
  // The fixture project's trunk is dev; main comes in through the request, as the
  // command passes the config's (ci-file.test.mjs covers reading it from the config).
  const braking = { branchVerdict: verdict({ kind: "brake", tests: [test1], brakeTests: [test1] }) };
  /** Blame's split on trunk main, as `ci blame` and `ci gate` run it. */
  const onMain = (/** @type {any} */ w) =>
    splitAgainstDev(
      { branch: "slice/t/5", verdict: braking.branchVerdict, run: null, waitMin: 1, trunk: "main" },
      w.io,
    );
  const placed = { ...test1, key: findingKey(test1), brake: true };
  const devBrake = () => onDev({ kind: "brake", tests: [test1], brakeTests: [test1] });

  it("with trunk main, a filed brake notice says main and parses back", async () => {
    const id = backlogIds().id(900);
    const w = world({ ...braking, dev: devBrake() });
    await onMain(w);
    expect(w.board).toHaveLength(1);
    expect(w.board[0].text).toBe(`main brake ${id} ${keyMark(placed.key)}: ${UNIT}: one`);
    expect(noticeKey(w.board[0].text, "main")).toBe(placed.key);
    const [found] = w.filings[0].findings;
    expect(found.title).toBe(`CI: ${UNIT}: one fails on main`);
    expect(found.note).toBe("Fails on main too (a brake); found by slice/t/5.");
    expect(w.calls).toContain("git fetch --quiet origin main");

    const again = world({ ...braking, dev: devBrake(), notices: w.board });
    await onMain(again);
    expect(again.board).toHaveLength(1);
  });

  it("with trunk main, an old notice saying dev still parses, and a pass withdraws it", async () => {
    const old = { id: "n1", text: `dev brake ${backlogIds().id(7)} ${keyMark(placed.key)}: ${UNIT}: one` };
    expect(noticeKey(old.text, "main")).toBe(placed.key);
    expect(noticeKey(`staging brake ${backlogIds().id(7)} ${keyMark("k")}: x`, "main")).toBeNull();
    const w = world({ ...braking, dev: onDev(), notices: [old] });
    expect((await onMain(w)).code).toBe(2);
    expect(w.board).toEqual([]);
  });

  it("with trunk dev, the wording is unchanged", () => {
    const id = backlogIds().id(9);
    expect(brakeNotice(id, placed)).toBe(`dev brake ${id} ${keyMark(placed.key)}: ${UNIT}: one`);
    expect(noticeKey(brakeNotice(id, placed))).toBe(placed.key);
    const [found] = devFindings([placed], { branch: "b", topic: "t" });
    expect(found.title).toBe(`CI: ${UNIT}: one fails on dev`);
    expect(found.note).toBe("Fails on dev too (a brake); found by b.");
  });

  it("escapes a trunk name the pattern would read as a pattern", () => {
    const id = backlogIds().id(9);
    expect(noticeKey(brakeNotice(id, placed, "release.1"), "release.1")).toBe(placed.key);
    expect(noticeKey(`releaseX1 brake ${id} ${keyMark(placed.key)}: x`, "release.1")).toBeNull();
  });
});

describe("a failure's message", () => {
  const message = "AssertionError: expected 812 to be below 500\n  at search.test.ts:40";
  const said = { ...test1, message };

  it("prints beside the test in blame, on one line", async () => {
    const w = world({ branchVerdict: verdict({ tests: [said] }) });
    expect(await run(w)).toBe(2);
    const at = w.lines.findIndex((l) => l.startsWith("  the branch's: "));
    expect(w.lines[at + 1]).toBe("      AssertionError: expected 812 to be below 500 at search.test.ts:40");
  });

  it("is kept in blame's JSON and quoted in dev's filed note", async () => {
    const w = world({
      branchVerdict: verdict({ tests: [said] }),
      dev: onDev({ kind: "file", tests: [test1] }),
    });
    await run(w, true);
    expect(JSON.parse(w.lines.at(-1) ?? "").devFailures[0].message).toBe(message);
    expect(w.filings[0].findings[0].note).toMatch(
      / First failure: AssertionError: expected 812 to be below 500 at search\.test\.ts:40$/,
    );
  });

  it("is quoted in a filed flake's note, and a test with none adds nothing", () => {
    const flake = { job: "unit", file: UNIT, name: "one", brake: false };
    const [filed] = sortFlakes([{ ...flake, message }], [], { branch: "b" }).findings;
    expect(filed.note).toContain("; found by b. First failure: AssertionError: expected 812");
    const [bare] = sortFlakes([flake], [], { branch: "b" }).findings;
    expect(bare.note).not.toContain("First failure");
  });

  it("prints under a branch's own flake in ci file", () => {
    const w = world({
      branchVerdict: verdict({ kind: "flake", jobs: ["unit"], flaky: [{ ...test1, brake: false, message }] }),
      diff: UNIT,
    });
    fileFlakes({ branch: "slice/t/5", sha: SHA, base: null }, w.io);
    const at = w.lines.findIndex((l) => l.includes("the branch's flake"));
    expect(w.lines[at + 1]).toContain("expected 812 to be below 500");
  });
});

describe("a failure's message from the report (RISA-1410)", () => {
  const LOCATOR = "Error: strict mode violation: getByRole('button') resolved to 2 elements";
  const STACK = "Error: STACK_TRACE_ERROR\n    at new m (locator.ts:12)";
  const report = (/** @type {any} */ a) => ({
    testResults: [
      {
        name: UNIT,
        status: "failed",
        assertionResults: [{ fullName: "one", status: "failed", failureMessages: [STACK], ...a }],
      },
    ],
  });
  const flakeOf = (/** @type {any} */ a) =>
    buildVerdict({
      commit: SHA,
      runId: "1",
      tier: "slice",
      jobs: ["unit"],
      outcome: "failure",
      report: report(a),
      rerun: {
        testResults: [
          { name: UNIT, status: "passed", assertionResults: [{ fullName: "one", status: "passed" }] },
        ],
      },
    });

  it("files a flake's note quoting the error's message before its STACK_TRACE_ERROR stack", () => {
    const v = flakeOf({
      failureDetails: [{ message: `${LOCATOR}\nCall log:\n  - waiting for getByRole`, stack: STACK }],
    });
    expect(v.kind).toBe("flake");
    const [filed] = sortFlakes(v.flaky, [], { branch: "b" }).findings;
    expect(filed.note).toContain(
      `First failure: ${LOCATOR} Call log: - waiting for getByRole Error: STACK_TRACE_ERROR`,
    );
  });

  it("keeps a stack-only message as it is, and a stack that opens with the message once", () => {
    expect(flakeOf({}).flaky[0].message).toBe(STACK);
    expect(
      failureMessage({
        failureDetails: [{ message: "expected 1 to be 2", stack: "Error: expected 1 to be 2\n  at a.ts:3" }],
      }),
    ).toBe("Error: expected 1 to be 2\n  at a.ts:3");
    expect(failureMessage({ failureDetails: [{ stack: STACK }] })).toBe(STACK);
    expect(failureMessage({})).toBe("");
  });

  it("caps the message and stack together, the message first", () => {
    const text = failureMessage({ failureDetails: [{ message: "x".repeat(MAX_MESSAGE), stack: STACK }] });
    expect(text).toHaveLength(MAX_MESSAGE);
    expect(text.startsWith("xxx")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("ci file", () => {
  const flaky = (/** @type {any} */ o = {}) => ({ job: "unit", file: UNIT, name: "one", brake: false, ...o });
  const file = (/** @type {any} */ w, base = /** @type {string | null} */ (null)) =>
    fileFlakes({ branch: "slice/t/5", sha: SHA, base }, w.io);
  const flakes = (/** @type {any[]} */ list) => verdict({ kind: "flake", flaky: list, jobs: ["unit"] });

  it("files and quarantines a flake in an untouched file, with a push", () => {
    const w = world({ branchVerdict: flakes([flaky()]), diff: "" });
    expect(file(w)).toBe(0);
    expect(w.filings).toHaveLength(1);
    expect(w.filings[0].push).toBe(true);
    expect(w.filings[0].findings[0]).toMatchObject({
      prd: "fixes-tooling",
      quarantine: { file: UNIT, name: "one" },
    });
  });

  it("files a brake-list flake with no entry and no push", () => {
    const w = world({ branchVerdict: flakes([flaky({ brake: true })]), diff: "" });
    expect(file(w)).toBe(0);
    expect(w.filings[0]).toMatchObject({ push: false });
    expect(w.filings[0].findings[0].quarantine).toBeNull();
  });

  it("files a whole-file flake with no entry", () => {
    const w = world({ branchVerdict: flakes([flaky({ name: null })]), diff: "" });
    expect(file(w)).toBe(0);
    expect(w.filings[0].findings[0].quarantine).toBeNull();
  });

  it("lists a flake in a file the branch edited as the branch's and writes nothing", () => {
    const w = world({ branchVerdict: flakes([flaky()]), diff: UNIT });
    expect(file(w)).toBe(2);
    expect(w.filings).toEqual([]);
    expect(w.lines.some((l) => l.includes("the branch's flake"))).toBe(true);
  });

  it("compares with --base when given, and doesn't fetch", () => {
    const w = world({ branchVerdict: flakes([flaky()]) });
    file(w, "c".repeat(40));
    expect(w.calls).toContain(`git diff --name-only ${"c".repeat(40)}...${SHA}`);
    expect(w.calls.some((c) => c.startsWith("git fetch"))).toBe(false);
  });

  it("writes nothing when it can't read what the branch changed", () => {
    const w = world({ branchVerdict: flakes([flaky()]), diffOk: false });
    expect(file(w)).toBe(EXIT.unknown);
    expect(w.filings).toEqual([]);
  });

  it("a failed push or write isn't green", () => {
    expect(file(world({ branchVerdict: flakes([flaky()]), diff: "", filed: { pushed: false } }))).toBe(
      EXIT.unknown,
    );
    expect(file(world({ branchVerdict: flakes([flaky()]), diff: "", filed: false }))).toBe(EXIT.unknown);
  });

  it("files one finding for a flake two jobs saw", () => {
    const out = sortFlakes([flaky(), flaky({ job: "other" })], [], { branch: "b" });
    expect(out.findings).toHaveLength(1);
  });
});

describe("the flake topic (RISA-1875)", () => {
  const topicOf = (/** @type {string} */ topic) =>
    sortFlakes([{ job: "unit", file: UNIT, name: "one" }], [], { branch: "b", topic }).findings[0].prd;

  it("files in the config's key, else fixes-test, else fixes-tooling from the registry", () => {
    expect(topicOf(flakeTopicFor("fixes-flaky", ["fixes-test"]))).toBe("fixes-flaky");
    expect(topicOf(flakeTopicFor(undefined, ["fixes-bug", "fixes-tooling", "fixes-test"]))).toBe(
      "fixes-test",
    );
    expect(topicOf(flakeTopicFor(undefined, ["fixes-bug"]))).toBe("fixes-tooling");
  });

  it("ci file files in the io's topic", () => {
    const w = world({ branchVerdict: verdict({ kind: "flake", flaky: [test1], jobs: ["unit"] }), diff: "" });
    w.io.flakeTopic = () => "fixes-test";
    fileFlakes({ branch: "slice/t/5", sha: SHA }, w.io);
    expect(w.filings[0].findings[0].prd).toBe("fixes-test");
  });
});

/** A fake run for requestRun: each view returns the next state, each download the next verdict. */
function rerunWorld(/** @type {any[]} */ views, /** @type {any[]} */ verdicts, rerunOk = true) {
  /** @type {string[]} */ const calls = [];
  /** @type {string[]} */ const lines = [];
  let pushed = false;
  let clock = 0;
  let view = 0;
  let got = 0;
  const running = {
    databaseId: 7,
    headSha: SHA,
    headBranch: "ci/unit/slice-t-5",
    workflowName: "CI",
    status: "in_progress",
    createdAt: "2026-11-22T10:00:00Z",
    url: "https://example.test/7",
  };
  const io = {
    git(/** @type {string[]} */ args) {
      calls.push(`git ${args.join(" ")}`);
      if (args[0] === "ls-remote") return { ok: true, out: "" };
      if (args[0] === "push") {
        pushed = true;
        return { ok: true, out: "" };
      }
      return { ok: false, out: "" };
    },
    gh(/** @type {string[]} */ args) {
      calls.push(`gh ${args.join(" ")}`);
      if (args[0] === "api") return { ok: true, out: "" };
      if (args[1] === "list") return { ok: true, out: JSON.stringify(pushed ? [running] : []) };
      if (args[1] === "view")
        return { ok: true, out: JSON.stringify(views[Math.min(view++, views.length - 1)]) };
      if (args[1] === "rerun") return { ok: rerunOk, out: "" };
      if (args[1] === "download") {
        writeFileSync(
          join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"),
          JSON.stringify(verdicts[got++]),
        );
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
  return { io, calls, lines, reruns: () => calls.filter((c) => c.includes("run rerun")).length };
}
const completed = (/** @type {number} */ attempt) => ({
  status: "completed",
  conclusion: "failure",
  attempt,
});
const request = (/** @type {any} */ w, waitMin = 5) =>
  requestRun({ tier: "unit", branch: "slice/t/5", sha: SHA, waitMin }, w.io);

describe("an infra verdict", () => {
  const infra = verdict({ kind: "infra", infra: ["unit"] });

  it("is rerun once and reads the new attempt's verdict", async () => {
    const w = rerunWorld(
      [completed(1), completed(1), { status: "in_progress", attempt: 2 }, completed(2)],
      [infra, verdict({ kind: "green" })],
    );
    expect(await request(w)).toBe(EXIT.green);
    expect(w.reruns()).toBe(1);
    expect(w.calls).toContain("gh run rerun 7 --failed");
    expect(w.calls.filter((c) => c.startsWith("gh run download"))).toHaveLength(2);
  });

  it("is never rerun twice, and is reported when it stays infra", async () => {
    const w = rerunWorld([completed(1), completed(2), completed(3)], [infra, infra, infra]);
    expect(await request(w)).toBe(EXIT.infra);
    expect(w.reruns()).toBe(1);
    expect(w.lines).toContain("still infra after its one rerun");
  });

  it("keeps its ref until the final verdict", async () => {
    const w = rerunWorld([completed(1), completed(2)], [infra, verdict({ kind: "green" })]);
    await request(w);
    const rerunAt = w.calls.findIndex((c) => c.includes("run rerun"));
    const deleteAt = w.calls.findIndex(
      (c) => c.startsWith("git push") && c.endsWith(" :refs/heads/ci/unit/slice-t-5"),
    );
    expect(deleteAt).toBeGreaterThan(rerunAt);
  });

  it("reads as infra when the rerun can't start", async () => {
    const w = rerunWorld([completed(1)], [infra], false);
    expect(await request(w)).toBe(EXIT.infra);
    expect(w.reruns()).toBe(1);
  });

  it("times out, never green, when the new attempt doesn't appear", async () => {
    const w = rerunWorld([completed(1)], [infra]);
    expect(await request(w, 1)).toBe(EXIT.timeout);
  });

  it("a file verdict isn't rerun", async () => {
    const w = rerunWorld([completed(1)], [verdict({ tests: [test1] })]);
    expect(await request(w)).toBe(EXIT.file);
    expect(w.reruns()).toBe(0);
  });
});

describe("a static job that crashed (RISA-1541)", () => {
  // What the static job's log (the workflow's STATIC_LOG) holds after each failure.
  const OOM = [
    "<--- Last few GCs --->",
    "FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory",
    " ELIFECYCLE  Command failed with exit code 134.",
    "static checks exit code: 134",
  ].join("\n");
  const LINT = [
    "ci/a.mjs",
    "  3:7  error  'x' is assigned a value but never used  no-unused-vars",
    " ELIFECYCLE  Command failed with exit code 1.",
    "static checks exit code: 1",
  ].join("\n");
  const staticRun = (/** @type {string} */ staticLog, /** @type {any} */ o = {}) =>
    buildVerdict({
      commit: SHA,
      runId: "1",
      tier: "unit",
      jobs: ["check"],
      outcome: "failure",
      staticOutcome: "failure",
      testOutcome: "success",
      shards: 1,
      report: [{ testResults: [] }],
      staticLog,
      ...o,
    });
  const trunkGreen = verdict({ commit: DEV, tier: "static", kind: "green" });

  it("reads the signal from the log: heap out of memory, exit 134 or 137, a fatal signal", () => {
    expect(staticCrash(OOM)).toBe("heap out of memory");
    expect(staticCrash("static checks exit code: 134")).toBe("exit 134");
    expect(staticCrash(" ELIFECYCLE  Command failed with exit code 137.")).toBe("exit 137");
    expect(staticCrash(' ELIFECYCLE  Command failed with signal "SIGKILL".')).toBe("signal SIGKILL");
    expect(staticCrash(LINT)).toBe("");
    expect(staticCrash(null)).toBe("");
  });

  it("with exit 134 (heap out of memory) is infra: not the branch's failure, no brake, rerun once", async () => {
    const v = staticRun(OOM);
    expect(v).toMatchObject({
      kind: "infra",
      failed: { jobs: [], unnamedJobs: [] },
      infra: { jobs: ["static"], crash: "heap out of memory" },
    });
    const w = world({ branchVerdict: v, dev: trunkGreen });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines.join("\n")).toMatch(/this one is infra/);
    expect(w.lines.some((l) => l.includes("the branch's"))).toBe(false);
    expect(w.filings).toEqual([]);
    expect(w.board).toEqual([]);
    const r = rerunWorld([completed(1), completed(2)], [v, verdict({ kind: "green" })]);
    expect(await request(r)).toBe(EXIT.green);
    expect(r.reruns()).toBe(1);
    expect(r.lines).toContain("  crashed (heap out of memory): static");
  });

  it("with a lint error is still the branch's failure, and isn't rerun", async () => {
    const v = staticRun(LINT);
    expect(v).toMatchObject({
      kind: "file",
      failed: { jobs: ["static"], unnamedJobs: ["static"] },
      infra: { jobs: [] },
    });
    expect(v.infra.crash).toBeUndefined();
    const w = world({ branchVerdict: v, dev: trunkGreen });
    await run(w);
    expect(w.lines.join("\n")).not.toMatch(/this one is/);
    const r = rerunWorld([completed(1)], [v]);
    expect(await request(r)).toBe(EXIT.file);
    expect(r.reruns()).toBe(0);
  });

  it("beside failed tests is the tests' failure, the static job in infra.jobs", () => {
    const failing = {
      testResults: [
        { name: UNIT, status: "failed", assertionResults: [{ fullName: "one", status: "failed" }] },
      ],
    };
    const v = staticRun(OOM, { testOutcome: "failure", report: [failing] });
    expect(v).toMatchObject({
      kind: "file",
      failed: { jobs: ["test"], files: [UNIT], unnamedJobs: [] },
      infra: { jobs: ["static"], crash: "heap out of memory" },
    });
    expect(verdictFailures(v).partial).toBe(true);
    // Without TEST_OUTCOME (an older workflow), the report's failure says the same.
    expect(staticRun(OOM, { testOutcome: undefined, report: [failing] }).kind).toBe("file");
    expect(staticRun(OOM, { testOutcome: undefined }).kind).toBe("infra");
  });
});

describe("the commit status", () => {
  const statusCall = (/** @type {any} */ w) =>
    w.calls.find((/** @type {string} */ c) => c.startsWith("gh api"));

  it.each([
    ["green", "success"],
    ["flake", "success"],
    ["file", "failure"],
    ["brake", "failure"],
  ])("a whole-tier %s writes %s, naming the tier", async (kind, state) => {
    const w = rerunWorld([completed(1)], [verdict({ kind })]);
    await request(w);
    expect(statusCall(w)).toContain(`statuses/${SHA}`);
    expect(statusCall(w)).toContain(`state=${state}`);
    expect(statusCall(w)).toContain(`context=${sharedNames().ciContext}/unit`);
    expect(statusCall(w)).toContain(`description=${kind} (unit)`);
  });

  it("a narrowed run gets none", async () => {
    const w = rerunWorld([completed(1)], [verdict({ kind: "green", narrowed: true, narrowedFiles: [UNIT] })]);
    await request(w);
    expect(statusCall(w)).toBeUndefined();
  });

  it("a failed write only warns", async () => {
    const w = rerunWorld([completed(1)], [verdict({ kind: "green" })]);
    const gh = w.io.gh;
    w.io.gh = (args) => (args[0] === "api" ? { ok: false, out: "" } : gh(args));
    expect(await request(w)).toBe(EXIT.green);
    expect(w.lines.some((l) => l.startsWith("warning: could not write the commit status"))).toBe(true);
  });
});

describe("ci status", () => {
  const listed = (/** @type {any} */ o = {}) => ({
    databaseId: 1,
    attempt: 1,
    headSha: SHA,
    headBranch: "ci/unit/slice-t-5",
    workflowName: "CI",
    status: "completed",
    conclusion: "failure",
    createdAt: "2026-11-22T10:00:00Z",
    ...o,
  });
  function statusWorld(/** @type {any[]} */ runs, /** @type {any} */ v = verdict(), ok = true) {
    /** @type {string[]} */ const calls = [];
    /** @type {string[]} */ const lines = [];
    /** @type {Map<string, string>} */ const store = new Map();
    const state = { clock: 1000 };
    const io = {
      git: () => ({ ok: true, out: SHA }),
      gh(/** @type {string[]} */ args, /** @type {number=} */ timeoutMs) {
        calls.push(`${args[1]} ${timeoutMs}`);
        if (!ok) return { ok: false, out: "" };
        if (args[1] === "list") return { ok: true, out: JSON.stringify(runs) };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(v));
        return { ok: true, out: "" };
      },
      sleep: async () => {},
      now: () => state.clock,
      log: (/** @type {string} */ l) => lines.push(l),
      pollMs: 1,
      cache: () => ({
        read: (/** @type {string} */ n) => store.get(n) ?? null,
        write: (/** @type {string} */ n, /** @type {string} */ t) => void store.set(n, t),
      }),
    };
    return { io, calls, lines, state };
  }

  it("prints each branch's latest whole-tier verdict and tier", () => {
    const w = statusWorld([
      listed({
        databaseId: 2,
        headBranch: "ci/unit/slice-t-5-narrowed-abcd1234",
        createdAt: "2026-11-22T11:00:00Z",
      }),
      listed(),
    ]);
    expect(ciStatus(["slice/t/5", "prd/other"], w.io)).toBe(0);
    expect(w.lines).toEqual([
      "CI (latest whole-tier verdicts)",
      `  slice/t/5: file · unit · ${SHA.slice(0, 8)}`,
    ]);
  });

  it("asks GitHub once, with a time limit, and reuses the list and the verdict", () => {
    const w = statusWorld([listed()]);
    ciStatus(["slice/t/5"], w.io);
    w.state.clock += 5000;
    ciStatus(["slice/t/5"], w.io);
    expect(w.calls).toEqual(["list 10000", "download 10000"]);
  });

  it("reads the list again after 2 min at the same tips, and a new attempt's verdict", () => {
    const runs = [listed()];
    const w = statusWorld(runs);
    ciStatus(["slice/t/5"], w.io);
    runs[0] = listed({ attempt: 2 });
    w.state.clock += 121_000;
    ciStatus(["slice/t/5"], w.io);
    expect(w.calls.filter((c) => c.startsWith("list"))).toHaveLength(2);
    expect(w.calls.filter((c) => c.startsWith("download"))).toHaveLength(2);
  });

  it("prints nothing when GitHub is away", () => {
    const w = statusWorld([], verdict(), false);
    expect(ciStatus(["slice/t/5"], w.io)).toBe(0);
    expect(w.lines).toEqual([]);
  });

  it("a completed run with no readable verdict is unknown, never green", () => {
    const w = statusWorld([listed()], { nope: true });
    ciStatus(["slice/t/5"], w.io);
    expect(w.lines[1]).toContain("unknown");
  });

  it("main routes the command", async () => {
    const w = statusWorld([listed()]);
    expect(await main(["status", "slice/t/5"], w.io)).toBe(0);
    expect(w.lines).toHaveLength(2);
  });
});

// RISA-1113: a brake notice goes once its item's fix is on the trunk and a trunk run passes it.
describe("a trunk brake notice cleared by its fix", () => {
  const T1 = { ...test1, key: findingKey(test1), brake: true };
  const T2 = { ...test2, key: findingKey(test2), brake: true };
  const job = { job: "static", key: findingKey({ job: "static" }), brake: true };
  const notice = (/** @type {number} */ n, /** @type {any} */ f, trunk = "main") => ({
    id: `n${n}`,
    text: brakeNotice(backlogIds().id(n), f, trunk),
  });
  const green = (/** @type {any} */ o = {}) => verdict({ kind: "green", commit: DEV, tier: "unit", ...o });
  const yes = () => true;
  const clears = (/** @type {any} */ f, /** @type {any} */ o = {}) =>
    clearsBrakeNotice(notice(1, f), { commit: "c1", verdict: green(), onTip: yes, trunk: "main", ...o });

  describe("the rule", () => {
    it("clears a notice whose item's commit is on the tip the verdict ran and whose test passed", () => {
      /** @type {string[][]} */ const asked = [];
      const onTip = (/** @type {string} */ c, /** @type {string} */ tip) => (asked.push([c, tip]), true);
      expect(clears(T1, { onTip })).toBe(true);
      expect(asked).toEqual([["c1", DEV]]);
    });

    it("keeps one whose commit isn't on the tip, or whose item has no commit", () => {
      expect(clears(T1, { onTip: () => false })).toBe(false);
      let asked = false;
      const onTip = () => (asked = true);
      expect(clears(T1, { commit: "", onTip })).toBe(false);
      expect(clears(T1, { commit: undefined, onTip })).toBe(false);
      expect(asked).toBe(false);
    });

    it("a narrowed run clears only its own files, against its target", () => {
      const narrowed = (/** @type {string[]} */ files) =>
        green({ commit: NARROWED, target: DEV, narrowed: true, narrowedFiles: files });
      expect(clears(T1, { verdict: narrowed([INT]) })).toBe(false);
      const tips = /** @type {string[]} */ ([]);
      expect(clears(T1, { verdict: narrowed([UNIT]), onTip: (_c, t) => !!tips.push(t) })).toBe(true);
      expect(tips).toEqual([DEV]);
    });

    it("keeps one the verdict didn't pass, or can't prove", () => {
      expect(clears(T1, { verdict: green({ kind: "file", tests: [{ ...test1, name: "other" }] }) })).toBe(
        false,
      );
      expect(clears(T1, { verdict: green({ flaky: [test1] }) })).toBe(false);
      expect(clears(T1, { verdict: green({ kind: "infra" }) })).toBe(false);
      expect(clears(T1, { verdict: green({ infra: ["unit-1"] }) })).toBe(false);
      expect(clears(T1, { verdict: green({ tier: "static" }) })).toBe(false);
      expect(clears(T1, { verdict: green({ kind: "file", tests: [test2] }) })).toBe(true);
    });

    it("RISA-1156: a quarantined test's notice clears only on its own passing result", () => {
      const listed = { quarantineList: [{ file: UNIT, name: "one" }] };
      // The project CI's own verdict: the test listed, skipped, with no result.
      const skipped = fixture("dev-quarantined-skipped");
      expect(clears(T1, { verdict: skipped })).toBe(false);
      expect(clears(T1, { verdict: green(listed) })).toBe(false);
      expect(clears(T1, { verdict: fixture("dev-quarantined-failed") })).toBe(false);
      expect(
        clears(T1, { verdict: green({ ...listed, quarantined: [{ ...test1, status: "passed" }] }) }),
      ).toBe(true);
      expect(clears(T1, { verdict: fixture("dev-quarantined-passed") })).toBe(true);
      // An unlisted test beside the listed one clears as before.
      const test3 = { ...test1, name: "three" };
      expect(clears({ ...test3, key: findingKey(test3), brake: true }, { verdict: skipped })).toBe(true);
    });

    it("a job's notice clears on a whole run that ran the job, never a narrowed one", () => {
      expect(clears(job)).toBe(true);
      expect(clears(job, { verdict: green({ brakeJobs: ["static"], kind: "brake" }) })).toBe(false);
      expect(clears(job, { verdict: green({ narrowed: true, narrowedFiles: [UNIT] }) })).toBe(false);
    });

    it("a notice worded with dev clears as well; another notice never does", () => {
      expect(
        clearsBrakeNotice(notice(1, T1, "dev"), {
          commit: "c1",
          verdict: green(),
          onTip: yes,
          trunk: "main",
        }),
      ).toBe(true);
      const other = { text: `staging brake ${backlogIds().id(1)} ${keyMark(T1.key)}: ${UNIT}: one` };
      expect(clearsBrakeNotice(other, { commit: "c1", verdict: green(), onTip: yes, trunk: "main" })).toBe(
        false,
      );
    });
  });

  describe("the sweep, on a throwaway repo", () => {
    /** A repo with base → fix → tip on main, and a side commit off base. */
    const repo = () => {
      const dir = tempDir("risa-sweep-");
      const git = (/** @type {string[]} */ ...args) =>
        execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
      git("init", "--quiet", "--initial-branch=main");
      git("config", "user.email", "test@example.test");
      git("config", "user.name", "Test");
      const commit = (/** @type {string} */ m) => (
        git("commit", "--quiet", "--allow-empty", "-m", m),
        git("rev-parse", "HEAD")
      );
      const base = commit("base");
      const fix = commit("fix");
      const tip = commit("tip");
      git("checkout", "--quiet", "-b", "side", base);
      const side = commit("side");
      return { dir, fix, tip, side };
    };
    // Built once: a sweep only reads it.
    /** @type {ReturnType<typeof repo>} */ let r;
    beforeAll(() => void (r = repo()));
    afterAll(() => removeTemp(r.dir));
    /** @param {{ dir: string }} r @param {any} o */
    function sweepWorld(
      r,
      { notices = /** @type {any[]} */ ([]), items = /** @type {any} */ ([]), list = null } = {},
    ) {
      /** @type {string[]} */ const lines = [];
      const board = [...notices];
      const io = /** @type {any} */ ({
        git: (/** @type {string[]} */ args) => {
          try {
            return {
              ok: true,
              out: execFileSync("git", ["-C", r.dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim(),
            };
          } catch {
            return { ok: false, out: "" };
          }
        },
        log: (/** @type {string} */ l) => lines.push(l),
        backlogItems: () => items,
        board: () => ({
          list: list ?? (() => board),
          post: () => {},
          withdraw: (/** @type {string} */ id) =>
            void board.splice(
              board.findIndex((n) => n.id === id),
              1,
            ),
        }),
      });
      return { io, lines, board };
    }

    it("withdraws a notice whose fix is on the tip, and keeps the rest", () => {
      const test3 = { ...test1, name: "three" };
      const T3 = { ...test3, key: findingKey(test3), brake: true };
      const other = { id: "x", text: "someone else's notice" };
      const notices = [notice(1, T1), notice(2, T2), notice(3, T3), { ...notice(4, job, "dev") }, other];
      const items = [
        { id: backlogIds().id(1), commit: r.fix },
        { id: backlogIds().id(2), commit: r.side },
        { id: backlogIds().id(3), commit: "" },
        { id: backlogIds().id(4), commit: r.fix },
      ];
      const w = sweepWorld(r, { notices, items });
      const gone = clearFixedNotices(w.io, green({ commit: r.tip }), "main");
      expect(gone).toEqual(["n1", "n4"]);
      expect(w.board.map((n) => n.id)).toEqual(["n2", "n3", "x"]);
      expect(w.lines.filter((l) => l.startsWith("withdrew "))).toHaveLength(2);

      const narrowed = sweepWorld(r, { notices, items });
      const other3 = green({ commit: NARROWED, target: r.tip, narrowed: true, narrowedFiles: [INT] });
      expect(clearFixedNotices(narrowed.io, other3, "main")).toEqual([]);
      expect(narrowed.board).toHaveLength(notices.length);
    });

    it("a failing board or backlog read withdraws nothing and warns", () => {
      const items = [{ id: backlogIds().id(1), commit: r.fix }];
      const broken = sweepWorld(r, {
        items,
        list: () => {
          throw new Error("board unreadable");
        },
      });
      expect(clearFixedNotices(broken.io, green({ commit: r.tip }), "main")).toEqual([]);
      expect(broken.lines).toEqual(["warning: the notice board: board unreadable"]);

      const noBacklog = sweepWorld(r, { notices: [notice(1, T1)], items: null });
      expect(clearFixedNotices(noBacklog.io, green({ commit: r.tip }), "main")).toEqual([]);
      expect(noBacklog.board).toHaveLength(1);
      expect(noBacklog.lines).toEqual([
        "warning: could not read the backlog, so no main brake notice is cleared",
      ]);
    });
  });

  describe("its callers", () => {
    it("ci blame clears a notice its trunk run passed, though no branch failure has its key", async () => {
      const one = notice(1, T1, "dev");
      const sameFile = { ...test1, name: "one-b" };
      const w = world({
        branchVerdict: verdict({ tests: [sameFile] }),
        notices: [one],
        items: [{ id: backlogIds().id(1), commit: "c1" }],
        tipHas: ["c1"],
      });
      expect(await run(w)).toBe(2);
      expect(w.board).toEqual([]);
      expect(w.calls).toContain(`git merge-base --is-ancestor c1^{commit} ${DEV}^{commit}`);

      const off = world({
        branchVerdict: verdict({ tests: [sameFile] }),
        notices: [one],
        items: [{ id: backlogIds().id(1), commit: "c1" }],
      });
      await run(off);
      expect(off.board).toEqual([one]);
    });

    it("ci status clears one on reading the trunk's verdict, and never on another branch's", () => {
      const statusIo = (/** @type {any[]} */ board) => ({
        git: () => ({ ok: true, out: DEV }),
        gh(/** @type {string[]} */ args) {
          if (args[1] === "list")
            return {
              ok: true,
              out: JSON.stringify(
                ["ci/unit/dev", "ci/unit/prd-x"].map((headBranch, i) => ({
                  databaseId: i + 1,
                  attempt: 1,
                  headSha: DEV,
                  headBranch,
                  workflowName: "CI",
                  status: "completed",
                  conclusion: "success",
                  createdAt: "2026-11-22T10:00:00Z",
                })),
              ),
            };
          writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(green()));
          return { ok: true, out: "" };
        },
        sleep: async () => {},
        now: () => 0,
        log: () => {},
        pollMs: 1,
        backlogItems: () => [{ id: backlogIds().id(1), commit: "c1" }],
        board: () => ({
          list: () => board,
          post: () => {},
          withdraw: (/** @type {string} */ id) =>
            void board.splice(
              board.findIndex((n) => n.id === id),
              1,
            ),
        }),
      });
      const onOther = [notice(1, T1, "dev")];
      ciStatus(["prd/x"], statusIo(onOther));
      expect(onOther).toHaveLength(1);
      const onTrunk = [notice(1, T1, "dev")];
      ciStatus(["dev"], statusIo(onTrunk));
      expect(onTrunk).toEqual([]);
    });
  });
});

describe("a job that failed outside any test (RISA-1624)", () => {
  const ERROR = "Error: Client has already been closed.";
  const unhandledCause = { job: "components-1", unhandled: [{ file: UNIT, message: ERROR }] };
  const setupCause = { job: "components-1", setup: "Run pnpm/action-setup@abc" };
  /** A file verdict whose only failure is a job with no named test. */
  const unnamedOnly = (/** @type {any} */ o = {}) =>
    verdict({ jobs: ["components-1"], unnamedJobs: ["components-1"], ...o });

  it("an unnamed job is explained by its unhandled error or its setup step, else partial", () => {
    expect(verdictFailures(unnamedOnly()).partial).toBe(true);
    const unhandled = verdictFailures(unnamedOnly(), [unhandledCause]);
    expect(unhandled).toMatchObject({ files: [UNIT], partial: false });
    expect(unhandled.unhandled.get(UNIT)).toBe(ERROR);
    expect(verdictFailures(unnamedOnly(), [setupCause])).toMatchObject({
      files: [],
      partial: false,
      setup: [{ job: "components-1", step: "Run pnpm/action-setup@abc" }],
    });
  });

  it("an unhandled-only file is dev's when dev fails it too, else unknown, never the branch's", () => {
    const failures = verdictFailures(unnamedOnly(), [unhandledCause]);
    const devFailing = onDev({ kind: "file", ...unnamedOnly({ commit: NARROWED, target: DEV }) });
    const onTrunk = splitFailures(failures, devFailing, [], [unhandledCause]);
    expect(onTrunk.dev).toMatchObject([{ file: UNIT, message: `unhandled: ${ERROR}` }]);
    const passed = splitFailures(failures, onDev(), []);
    expect(passed).toMatchObject({ dev: [], branch: [], unknown: [{ file: UNIT }] });
  });

  it("a trunk run whose unnamed job failed in setup can't clear a branch failure", () => {
    const setupOnTrunk = onDev({
      kind: "file",
      jobs: ["unit-1"],
      unnamedJobs: ["unit-1"],
      quarantineList: [],
    });
    const causes = [{ job: "unit-1", setup: "Set up job" }];
    const plan = { tier: "unit", files: [UNIT], whole: false };
    expect(devResultUsable(setupOnTrunk, DEV, plan, causes)).toBe(false);
    expect(devResultUsable(onDev({ quarantineList: [] }), DEV, plan)).toBe(true);
  });

  it("blame exits infra when every unnamed job failed in its setup step", () => {
    const failures = verdictFailures(unnamedOnly(), [setupCause]);
    expect(blameExit(splitFailures(failures, null, []), failures.partial, failures.setup)).toBe(EXIT.infra);
  });

  it("a setup failure beside failures all dev's still refuses: that job ran no tests", () => {
    const failures = verdictFailures(unnamedOnly({ tests: [test1], jobs: ["components-1", "unit"] }), [
      setupCause,
    ]);
    const split = splitFailures(failures, onDev({ kind: "file", tests: [test1] }), []);
    expect(split).toMatchObject({ dev: [{ file: UNIT }], branch: [], unknown: [] });
    expect(blameExit(split, failures.partial, failures.setup)).toBe(EXIT.infra);
  });

  const failedJob = (/** @type {string} */ failing) => [
    {
      databaseId: 42,
      name: "components-1",
      conclusion: "failure",
      steps: [
        { name: "Set up job", conclusion: "success", number: 1 },
        { name: failing, conclusion: "failure", number: 2 },
      ],
    },
  ];

  it("ci blame prints the job's unhandled error and file, not a partial list", async () => {
    const log = [
      "Unhandled Errors",
      "Unhandled Rejection",
      ERROR,
      `This error originated in "${UNIT}" test file.`,
    ]
      .map((l) => `components-1\tRun tests\t2026-11-22T10:04:31.1234567Z ${l}`)
      .join("\n");
    const w = world({ branchVerdict: unnamedOnly(), runJobs: failedJob("Run tests"), jobLogs: { 42: log } });
    expect(await run(w)).toBe(EXIT.unknown);
    expect(w.lines).toContain(`  unknown: ${UNIT}`);
    expect(w.lines).toContain(`      unhandled: ${ERROR}`);
    expect(w.lines.join("\n")).not.toContain("partial");
  });

  it("ci blame names a setup step's failure as infra, with the rerun", async () => {
    const w = world({ branchVerdict: unnamedOnly(), runJobs: failedJob("Run pnpm/action-setup@abc") });
    expect(await run(w)).toBe(EXIT.infra);
    expect(w.lines.join("\n")).toContain("gh run rerun 1 --failed");
    expect(w.lines.join("\n")).not.toContain("partial");
  });
});

describe("a starved shard's timeouts are the runner's (RISA-4240)", () => {
  // Six files of 10 s in the table: the slow shard ran each 7 times slower, the other at the table's speed.
  const files = Array.from({ length: 6 }, (_, i) => `scripts/loops/s${i}.test.mjs`);
  const table = { ceiling: 120, files: Object.fromEntries(files.map((f) => [f, 10])) };
  const TIMEOUT = "Test timed out in 20000ms.";
  const shard = (/** @type {string[]} */ names, /** @type {number} */ seconds, failed = "") => ({
    testResults: names.map((name) => ({
      name,
      startTime: 0,
      endTime: seconds * 1000,
      status: name === failed ? "failed" : "passed",
      assertionResults: [
        name === failed
          ? { fullName: "one", status: "failed", failureMessages: [TIMEOUT] }
          : { fullName: "one", status: "passed", failureMessages: [] },
      ],
    })),
  });

  it("the verdict lists only the shard that ran past the starved speed, with its speed and files", () => {
    const v = buildVerdict({
      commit: SHA,
      runId: "11",
      tier: "unit",
      jobs: ["check"],
      outcome: "failure",
      staticOutcome: "success",
      shards: 2,
      report: [shard(files.slice(0, 5), 70, files[0]), shard(files.slice(1), 10.5)],
      tierCheck: { table, map: {} },
    });
    expect(v.starved).toEqual([{ speed: 7, files: files.slice(0, 5) }]);
  });

  it("names a timeout there as the runner's and exits infra; another failure there stays unknown", async () => {
    const timedOut = { job: "test", file: UNIT, name: "one", message: TIMEOUT };
    const starved = [{ speed: 7, files: [UNIT, UNIT2] }];
    // The branch touched neither file and the trunk passed both: unknown before RISA-4240.
    const w = world({ branchVerdict: { ...verdict({ tests: [timedOut] }), starved }, diff: "" });
    expect(await run(w)).toBe(EXIT.infra);
    expect(w.lines.some((l) => l.startsWith("  runner: ") && l.includes(UNIT) && l.includes("7x"))).toBe(
      true,
    );
    expect(w.lines.some((l) => l.includes("gh run rerun 1 --failed"))).toBe(true);
    expect(w.lines.some((l) => l.includes("unknown:"))).toBe(false);

    const asserted = { job: "test", file: UNIT2, name: "two", message: "expected 1 to be 2" };
    const mixed = world({
      branchVerdict: { ...verdict({ tests: [timedOut, asserted] }), starved },
      diff: "",
    });
    expect(await run(mixed)).toBe(EXIT.unknown);
    expect(mixed.lines.some((l) => l.includes("unknown:") && l.includes(UNIT2))).toBe(true);
  });
});
