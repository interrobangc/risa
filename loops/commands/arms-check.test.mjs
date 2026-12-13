// What check starts and does (ddd-command-router-1-3-2 slice 1, US 7), each case through both
// doors (bin/risa and the front door, `node loops/commands/cli.ts`), which must print the same. The harness, its temp
// project, stubs and markers are test-support/arms-record.ts's. Each case checks what it did, as data: the exit
// code; the helpers it ran and where (the plan checker, the check hook's --budget, --steps and --files, the
// budget, the times summary), each with its arguments; the lease it started (the check's mode,
// reason, base and tooling files) with the variables the check hands on; and the record file it
// left in the worktree, its commits as markers. Every start is told the main checkout (RISA_MAIN),
// with CDPATH unset and PATH as given. No output is compared as text.
// Tests ./arms-checkout.ts through bin/risa and ./cli.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PRD,
  SAMPLE,
  TRUNK,
  git,
  gitDir,
  installed,
  local,
  nvmrc,
  runs,
} from "../test-support/arms-record.ts";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Case} Case */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * A check that reached its plan: MODE (full, quick, slice), BASE its marker, WHY, in worktree WT
 * (t or t-1), the plan run from FROM (default: the worktree); TOOLING the tooling's test files
 * (none: the tooling stays out); PLAN_ONLY: it stopped after the plan.
 * @typedef {{ mode: string, base: string, why?: string, wt?: string, from?: string, tooling?: string[], planOnly?: boolean }} Ran
 * What a case does: its exit code; the check it ran; the times summary's arguments; the record
 * file in the worktree after (null: none); variables every start was given.
 * @typedef {{ code: number, ran?: Ran, times?: { from: string, args: string[] }, record?: string | null, env?: Record<string, string> }} Want
 * @typedef {Case & { want: Want }} CheckCase
 */

/** The record file check writes in the checkout at REL, null when there is none. */
const checked = (/** @type {string} */ rel) => (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-checked`);
  return JSON.stringify(existsSync(file) ? readFileSync(file, "utf8").trim() : null);
};

const inWt = checked(".loops/t");
const inSlice = checked(".loops/t-1");
const failing = () => ({ STUB_LEASE: "3" });
const TIMES_LOG = ["--log", "repo/.loops/.check-times.log"];
const full = { mode: "full", base: "<trunk>" };
const quick = { mode: "quick", base: "<trunk>", why: "a why" };
const slice = { mode: "slice", base: "<topic>", why: "slice hand-off", wt: "t-1" };

/** @type {CheckCase[]} */
const CHECK = [
  {
    name: "--times",
    want: { code: 0, times: { from: "repo", args: TIMES_LOG } },
    args: ["check", "--times"],
  },
  {
    name: "--times with --since, in a worktree",
    want: { code: 0, times: { from: "repo/.loops/t", args: [...TIMES_LOG, "--since", "2026-01-01"] } },
    args: ["check", "--since", "2026-01-01", "--times"],
    at: "wt",
  },
  {
    name: "--times with RISA_CHECK_LOG set",
    want: {
      code: 0,
      times: { from: "repo/.loops/t", args: ["--log", "times.log"] },
      env: { RISA_CHECK_LOG: "<root>/times.log" },
    },
    args: ["check", "--times"],
    at: "wt",
    env: (f) => ({ RISA_CHECK_LOG: join(f.root, "times.log") }),
  },
  {
    name: "--times, --since with no date",
    want: { code: 1 },
    args: ["check", "--times", "--since"],
    at: "wt",
  },
  {
    name: "--times with another flag",
    want: { code: 1 },
    args: ["check", "--times", "--quick", "x"],
    at: "wt",
  },
  { name: "outside a worktree", want: { code: 1 }, args: ["check"] },
  { name: "outside any repo", want: { code: 1 }, args: ["check"], at: "outside" },
  { name: "an unknown argument", want: { code: 1 }, args: ["check", "--bogus"], at: "wt" },
  { name: "--quick with no why", want: { code: 1 }, args: ["check", "--quick"], at: "wt" },
  {
    name: "--quick with a flag for a why",
    want: { code: 1 },
    args: ["check", "--quick", "--force"],
    at: "wt",
  },
  {
    name: "a dirty tree",
    want: { code: 1, record: null },
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(f.wt, "scratch.txt"), "x\n"),
    after: inWt,
  },
  {
    name: "full, passing",
    want: { code: 0, ran: full, record: "<topic> full" },
    args: ["check"],
    at: "wt",
    after: inWt,
  },
  {
    name: "full, failing",
    want: { code: 3, ran: full, record: null },
    args: ["check"],
    at: "wt",
    env: failing,
    after: inWt,
  },
  {
    name: "full, passing, a record there before",
    want: { code: 0, ran: full, record: "<topic> full" },
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  {
    name: "full, failing, a record there before",
    want: { code: 3, ran: full, record: null },
    args: ["check"],
    at: "wt",
    env: failing,
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  {
    name: "full, capped",
    want: { code: 0, ran: full, record: "<topic> full --capped" },
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_LEASE: "capped" }),
    after: inWt,
  },
  {
    name: "full, the tooling joining",
    want: {
      code: 0,
      ran: { ...full, tooling: ["loops/a.test.mjs", "loops/b.test.mjs"] },
      record: "<topic> full",
    },
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "tooling" }),
    after: inWt,
  },
  {
    name: "full, from a subfolder",
    want: { code: 0, ran: { ...full, from: "repo/.loops/t/sub" }, record: "<topic> full" },
    args: ["check"],
    at: ".loops/t/sub",
    after: inWt,
  },
  {
    name: "quick, passing",
    want: { code: 0, ran: quick, record: "<topic> quick <trunk> a why" },
    args: ["check", "--quick", "a why"],
    at: "wt",
    after: inWt,
  },
  {
    name: "quick, failing",
    want: { code: 3, ran: quick, record: null },
    args: ["check", "--quick", "a why"],
    at: "wt",
    env: failing,
    after: inWt,
  },
  {
    name: "quick, capped",
    want: { code: 0, ran: quick, record: "<topic> quick <trunk> --capped a why" },
    args: ["check", "--quick", "a why"],
    at: "wt",
    env: () => ({ STUB_LEASE: "capped" }),
    after: inWt,
  },
  {
    name: "quick after a full pass on an earlier commit",
    want: { code: 0, ran: { mode: "quick", base: "<c1>", why: "again" }, record: "<topic> quick <c1> again" },
    args: ["check", "--quick", "again"],
    at: "wt",
    setup: (f) => {
      const was = git(f.wt, "rev-parse", "HEAD");
      writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), `${was} full\n`);
      writeFileSync(join(f.wt, "u.txt"), "u\n");
      git(f.wt, "add", "-A");
      git(f.wt, "commit", "-qm", "feat: more");
    },
    after: inWt,
  },
  {
    name: "slice, passing",
    want: { code: 0, ran: slice, record: "<slice> quick <topic> slice hand-off" },
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    after: inSlice,
  },
  {
    name: "slice, failing",
    want: { code: 3, ran: slice, record: null },
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    env: failing,
    after: inSlice,
  },
  {
    name: "slice, having merged the trunk past its base",
    want: { code: 0, ran: slice, record: "<slice> quick <topic> slice hand-off" },
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    setup: (f) => {
      local(f, "m.txt", "m\n");
      git(f.slice, "merge", "-q", "--no-ff", "-m", "chore: merge the trunk", TRUNK);
    },
    after: inSlice,
  },
  {
    name: "full in a slice's worktree",
    want: { code: 0, ran: { ...full, wt: "t-1" }, record: "<slice> full" },
    args: ["check"],
    at: "slice",
    after: inSlice,
  },
  {
    name: "the plan failing",
    want: { code: 1, ran: { ...full, planOnly: true }, record: null },
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "fail" }),
    after: inWt,
  },
  {
    name: "the plan giving no mode",
    want: { code: 1, ran: { ...full, planOnly: true }, record: null },
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "empty" }),
    after: inWt,
  },
  {
    name: "an installed copy",
    want: {
      code: 0,
      ran: quick,
      record: "<topic> quick <trunk> a why",
      env: { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" },
    },
    args: ["check", "--quick", "a why"],
    at: "wt",
    ...installed,
    after: inWt,
  },
  {
    // The budget's Node refuses the .nvmrc: the check stops after the plan, with no record.
    name: "an .nvmrc naming a Node not installed",
    want: { code: 1, ran: { ...full, planOnly: true }, record: null },
    args: ["check"],
    at: "wt",
    setup: nvmrc("19"),
    after: inWt,
  },
];

/** The helpers and the lease a check that reached its plan runs, by R: [file, folder, ...args]. */
function expected(/** @type {Ran} */ r) {
  const wt = r.wt ?? "t";
  const dir = `repo/.loops/${wt}`;
  const branch = wt === "t" ? `${PRD}t` : `${SAMPLE.branches.prefixes.slice}t/1`;
  const hook = [r.mode, r.base, r.tooling ? "1" : "0", ...(r.tooling ?? [])];
  const plan = [
    [
      "loops/check-plan.mjs",
      r.from ?? dir,
      "--mode",
      r.mode,
      "--repo",
      dir,
      "--base",
      r.base,
      "--head",
      "HEAD",
    ],
  ];
  if (r.planOnly) return { logged: plan, started: [] };
  const budget = ["--expect", "1", "--mode", r.mode, "--branch", branch, "--worktree", wt];
  return {
    logged: [
      ...plan,
      ["loops/check-hook.sh", dir, "--budget", ...hook],
      ["loops/check-hook.sh", dir, "--steps", ...hook],
      ["loops/check-hook.sh", dir, "--files", ...hook],
      [
        "loops/check-budget.mjs",
        dir,
        ...budget,
        "--log",
        "repo/.loops/.check-times.log",
        "--steps",
        "typecheck lint unit",
        "--files",
        "3",
      ],
    ],
    started: [
      [
        "loops/lease.sh",
        dir,
        ...["run", "check", "--label", `pnpm check (${r.mode})`],
        ...["--", "loops/check-run.sh", r.mode, r.why ?? ""],
        ...["--", "loops/check-hook.sh", ...hook],
      ],
    ],
  };
}

/** Checks one run SEEN of case C against its want. */
function check(/** @type {CheckCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const at = `${c.name}: `;
  const tool = c.tool ? "<root>/home/.risa/releases/v9.9.9/" : "<root>/repo/";
  /** A start as [file, folder, ...args], the tool's paths from it, the others from <root>. */
  const flat = (/** @type {import("../test-support/arms-record.ts").Start} */ s) =>
    [s.file, s.pwd, ...s.args].map((a) => a.replaceAll(`${tool}loops/`, "loops/").replaceAll("<root>/", ""));
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  // The times summary prints its log, so its start shows on stdout too.
  const want = w.ran
    ? expected(w.ran)
    : w.times
      ? { logged: [["loops/check-times.mjs", w.times.from, ...w.times.args]], started: [] }
      : { logged: [], started: [] };
  expect(seen.logged.map(flat), `${at}the helpers run`).toEqual(want.logged);
  if (!w.times) expect(seen.started.map(flat), `${at}the lease`).toEqual(want.started);
  const lease = seen.started.find((s) => s.file.endsWith("/loops/lease.sh"));
  if (lease)
    expect(
      ["RISA_CHECK_FILES", "RISA_CHECK_STEPS", "RISA_LEASE_EXPECT", "RISA_LEASE_PRIORITY"].map(
        (k) => lease.env[k],
      ),
      `${at}the lease's variables`,
    ).toEqual(["3", "typecheck lint unit", "42", w.ran?.mode === "slice" || w.ran?.wt ? "" : "1"]);
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of [...seen.started, ...seen.logged]) {
    expect(s.file.startsWith(tool), `${at}${s.file} from the tool`).toBe(true);
    expect([s.cdpath, s.first], `${at}${s.file}: CDPATH, PATH`).toEqual([false, ""]);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
  }
  if (w.record !== undefined) expect(JSON.parse(seen.after), `${at}the record`).toBe(w.record);
}

describe("what check starts and does", () => {
  it("each case does what it should, the same through both doors", async () => {
    const { seen, differ } = await runs(CHECK.map((c) => /** @type {[string, Case]} */ (["check", c])));
    expect(differ).toEqual([]);
    CHECK.forEach((c, i) => check(c, seen[i]));
  }, 150_000);
});

// A slice that merged the trunk past its base with no file of its own changed: the library's
// slice_own_changes finds nothing (its grep fails under pipefail), which the arm read with
// errexit off, so the slice check ran on an empty list rather than refusing (s581).
describe("a slice check with no changes of its own", () => {
  it("reaches the check after merging the trunk", async () => {
    /** @type {CheckCase} */
    const c = {
      name: "slice, only the trunk's changes merged",
      want: { code: 0, ran: slice, record: "<slice> quick <topic> slice hand-off" },
      args: ["check", "--quick", "slice hand-off"],
      at: "slice",
      setup: (/** @type {Project} */ f) => {
        git(f.slice, "reset", "-q", "--hard", "HEAD~1");
        local(f, "m.txt", "m\n");
        git(f.slice, "merge", "-q", "--no-ff", "-m", "chore: merge the trunk", TRUNK);
      },
      after: inSlice,
    };
    const { seen, differ } = await runs([["check", c]]);
    expect(differ).toEqual([]);
    check(c, seen[0]);
  }, 60_000);
});
