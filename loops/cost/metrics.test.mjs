// metrics.mjs: the summary, flake rate, find rate and usual time from fictional
// fixture logs (old flake and check lines included), malformed lines counted and
// skipped, and --since; the landing refusals by cause, with the permission denials
// landing/land-denials.mjs reads from fictional transcripts, and landing/land.sh's cause on a fixture
// landing (test-support/land-fixture.mjs); a logged other read by its why (landing/refusal-cause.mjs). The
// CLI reads only the temp files it's given.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { projectFolder } from "../config/host.mjs";
import { landDenials, projectFolders, readDenials } from "../landing/land-denials.mjs";
import { branch as landBranch, commit, git, root, repo, useLandRepo } from "../test-support/land-fixture.mjs";
import {
  branchKind,
  checkName,
  formatSummary,
  landings,
  loadData,
  summarize,
  usualTime,
} from "./metrics.mjs";
import { causeOfWhy } from "../landing/refusal-cause.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

// landing/land.sh's refusal whys (fictional branches, PRs and SHAs), by the cause each names.
const WHY_CAUSES = {
  "tip-moved": [
    "prd/garden's tip moved during the gate: nothing landed",
    "prd/garden's tip moved during the tooling tests: nothing landed",
    "prd/garden's tip moved during the typecheck: nothing landed",
    "prd/garden's tip moved after the skeptic's check: nothing landed",
  ],
  "stale-head": [
    "PR #12's head is abc1234, not prd/garden's local tip def5678: push it (`risa pr garden`), let Codex review it (`risa review garden --wait`), then land",
    "PR #12's head is abc1234 after the push, not prd/garden's local tip def5678: nothing landed; run land again",
    "land synced prd/garden but couldn't push it (never forced: if origin's copy has moved, find out why first); nothing landed",
  ],
  codex: [
    "Codex's verdict on PR #12 isn't clean (codex: stale (last reviewed abc1234, head def5678)): `risa review garden`; --no-review needs a skeptic's go (--skeptic <id>) or --by-user",
  ],
  drift: [
    "dev has moved since prd/garden last synced: run `risa sync --force` in /tmp/garden, then land again: the CI gate tests the synced tip",
    "main has moved since prd/garden last synced (merge), and land's sync stopped: finish the merge in /tmp/garden (or `risa sync --force` there), then land again",
  ],
  "time-gate": ["the unit gate refused prd/garden (time): nothing landed"],
  ci: [
    "the unit gate refused prd/garden (red): nothing landed",
    "the unit gate refused prd/garden (no verdict): nothing landed",
    "the cross-repo gate (landing/cross-gate.ts) failed (exit 2)",
    "couldn't read prd/garden's changed files for its tooling tests: nothing landed",
    "check-plan.mjs couldn't read prd/garden's changed files for its tooling tests: nothing landed",
    "the config sets neither commands.toolingTests nor commands.check, for prd/garden's tooling tests: nothing landed",
    "the tooling tests (`pnpm test`) failed on abc1234 (exit 1): nothing landed",
  ],
  "docs-budget": [
    "prd/garden grows a doc that is over its budget: trim it, then land",
    "the doc budget (the config's docBudget hook) failed to run (exit 2): fix it, then land",
  ],
  precondition: [
    "no branch prd/garden",
    "the main checkout isn't on main",
    "the main checkout is in the middle of a merge",
    "garden's pulled plan in /tmp/garden has unsaved edits (plan.md): run `risa backlog plans save garden` in /tmp/garden first, then land",
    "nothing to land: prd/garden has no commits that main lacks",
    "uncommitted changes in /tmp/garden",
  ],
  resume: [
    "a landing of prd/garden was cut off midway (its journal: /tmp/j): `risa land --resume prd/garden` finishes or undoes it first",
    "no step merge to finish from on the pr path",
    "the merge of prd/garden stopped: `risa land --resume prd/garden` undoes it",
  ],
  skeptic: [
    "--force needs a skeptic's go (--skeptic <id>: `risa prompt skeptic land --evidence <file>`) or the user's word (--by-user)",
    "--no-review refused: s3 names another tip",
  ],
  tier: [
    "unknown tier huge (none, static, unit, integration, components, full)",
    "--tier none skips the gate, and this diff proposes unit (code): declare a tier, or --force with a skeptic's go or --by-user",
    '--tier static is below the proposal, unit (code): add --why "<reason>", or declare unit',
  ],
  fence: [
    "the landing queue got no answer from the hub",
    "the landing queue couldn't ask the hub for prd/garden's merge",
  ],
  queue: [
    "prd/garden couldn't join the landing queue (landing/land-queue-cli.ts enter, exit 1): nothing landed",
    "couldn't fetch origin/main at the landing queue's head: nothing landed",
    "dev-sync stopped at the landing queue's head: fix what it says, then land again; nothing landed",
    "prd/garden lost the landing queue's lock before its merge: nothing landed; land again (it lost it 3 times)",
    "PR #12 is merged on GitHub, but dev-sync stopped: fix what it says, then `risa land --resume prd/garden` (it syncs dev)",
  ],
  gh: [
    "gh couldn't list prd/garden's PRs (gh auth status?)",
    "gh couldn't read PR #12",
    "gh couldn't name origin's repository",
    "gh couldn't merge PR #12 (https://example.test/pull/12): see the PR, then `risa land --resume prd/garden`",
    "no open PR from prd/garden into main: open it with `risa pr garden`",
  ],
};
const ev = (time, kind, fields = {}) => JSON.stringify({ time, kind, topic: "garden", ...fields });
const RUN_LOG = [
  // Two finished slices (one resumed: counted from its first start), one running.
  ev("2026-03-01T10:00:00Z", "slice-start", { name: "garden-1", branch: "slice/garden/1" }),
  ev("2026-03-01T10:30:00Z", "slice-start", { name: "garden-2", branch: "slice/garden/2" }),
  ev("2026-03-01T11:00:00Z", "slice-end", { name: "garden-1", branch: "slice/garden/1", merged: true }),
  ev("2026-03-01T11:10:00Z", "slice-start", { name: "garden-2", branch: "slice/garden/2" }),
  ev("2026-03-01T13:30:00Z", "slice-end", { name: "garden-2", branch: "slice/garden/2", merged: false }),
  ev("2026-03-02T09:00:00Z", "slice-start", { name: "garden-3", branch: "slice/garden/3" }),
  // Landings: two landed (pr 10 min, local 2 min), one refused.
  ev("2026-03-01T14:00:00Z", "land-start", { branch: "prd/garden", path: "pr" }),
  ev("2026-03-01T14:10:00Z", "land-end", {
    branch: "prd/garden",
    path: "pr",
    exit: 0,
    landed: true,
    seconds: 600,
  }),
  ev("2026-03-02T08:00:00Z", "land-end", {
    branch: "prd/garden",
    path: "pr",
    exit: 1,
    landed: false,
    seconds: 5,
  }),
  ev("2026-03-02T08:30:00Z", "land-end", {
    branch: "hotfix/fence",
    topic: "fence",
    path: "local",
    exit: 0,
    landed: true,
    seconds: 120,
  }),
  // Browser results: roundtrip 1 flaky of 3; sign-in 1 pass; a not-run doesn't count.
  ev("2026-03-01T12:00:00Z", "browser", { check: "roundtrip", result: "pass" }),
  ev("2026-03-01T12:10:00Z", "browser", { check: "roundtrip", result: "flaky", retried: true }),
  ev("2026-03-02T12:00:00Z", "browser", { check: "roundtrip", result: "fail" }),
  ev("2026-03-02T12:05:00Z", "browser", { check: "sign-in", result: "pass" }),
  ev("2026-03-02T12:06:00Z", "browser", { check: "ui", result: "not-run" }),
  // Codex: head a findings (polled twice), head b clean, head c carried, head d out of credits.
  ev("2026-03-01T15:00:00Z", "codex", {
    pr: 7,
    head: "aaa",
    answer: "review",
    state: "findings",
    findings: 2,
  }),
  ev("2026-03-01T15:05:00Z", "codex", {
    pr: 7,
    head: "aaa",
    answer: "review",
    state: "findings",
    findings: 2,
  }),
  ev("2026-03-01T15:20:00Z", "codex", { pr: 7, head: "aaa", answer: "review", state: "clean", findings: 0 }),
  ev("2026-03-02T15:00:00Z", "codex", { pr: 7, head: "bbb", answer: "review", state: "clean", findings: 0 }),
  ev("2026-03-02T15:30:00Z", "codex", {
    pr: 7,
    head: "ccc",
    answer: "review",
    state: "clean",
    carried: "bbb",
  }),
  ev("2026-03-02T16:00:00Z", "codex", {
    pr: 8,
    head: "ddd",
    answer: "out-of-credits",
    state: "out-of-credits",
  }),
  "not json at all",
  JSON.stringify({ kind: "browser" }),
  "",
].join("\n");

// The check log: fifteen fields now, nine to twelve in older lines.
const check = (start, branch, mode, seconds, exit, flaky = "", fields = 15) =>
  [
    start,
    branch.replace(/\//g, "-"),
    branch,
    mode,
    "why",
    seconds,
    "1.0",
    "1.0",
    exit,
    "",
    "",
    "0",
    "",
    "",
    flaky,
  ]
    .slice(0, fields)
    .join("\t");
const CHECK_LOG = [
  check("2026-03-01T09:00:00Z", "slice/garden/1", "slice", 120, 0),
  check("2026-03-01T09:30:00Z", "slice/garden/1", "slice", 240, 0, "a.test.mjs"),
  check("2026-03-01T10:00:00Z", "slice/garden/2", "slice", 600, 1),
  check("2026-03-02T09:00:00Z", "prd/garden", "quick", 900, 0),
  check("2026-03-02T10:00:00Z", "prd/garden", "quick", 300, 0, "", 12),
  check("2026-02-20T10:00:00Z", "prd/garden", "full", 1800, 0, "", 9),
  "2026-03-01\tbroken line",
].join("\n");

// The flake log: an old line (<check>.mjs), a newer one (<check>.spec.mjs), a bad one.
const FLAKE_LOG = [
  "2026-02-25 16:07\tgarden-1\troundtrip.mjs\tload 8→9, TIMEOUT\t/tmp/x.log",
  "2026-03-02 13:14\tgarden-2\troundtrip.spec.mjs\tload 60→70, Timeout 30000ms\t/tmp/y.log",
  "2026-03-02 13:20\tgarden-2\tphase2.spec.mjs\tload 50→51, timed out\t/tmp/z.log",
  "yesterday\tgarden-2\tphase2.spec.mjs",
].join("\n");

const data = loadData({ runLog: RUN_LOG, checkLog: CHECK_LOG, flakeLog: FLAKE_LOG });

describe("summarize", () => {
  const s = summarize(data);

  it("counts and skips malformed lines in each log", () => {
    expect(s.skipped).toEqual({ runLog: 2, checkLog: 1, flakeLog: 1 });
  });

  it("gives slice durations: count, median, slowest, running", () => {
    expect(s.slices).toMatchObject({
      count: 2,
      merged: 1,
      running: 1,
      medianMinutes: (60 + 180) / 2,
      slowestMinutes: 180,
      slowest: "garden-2",
    });
  });

  it("gives landing durations over the landed ones, the rest counted apart", () => {
    expect(s.landings).toMatchObject({
      count: 2,
      medianMinutes: 6,
      slowestMinutes: 10,
      slowest: "prd/garden",
      notLanded: 1,
    });
  });

  it("gives check times by mode, over passing runs", () => {
    expect(s.checks.byMode.slice).toEqual({
      runs: 3,
      passed: 2,
      testFailures: 1,
      budgetStops: 0,
      silenceStops: 0,
      timeBreaches: 0,
      medianMinutes: 3,
      slowestMinutes: 4,
    });
    expect(s.checks.byMode.quick).toMatchObject({ runs: 2, medianMinutes: 10, slowestMinutes: 15 });
    expect(s.checks.byMode.full).toMatchObject({ runs: 1 });
  });

  it("counts the checks' test failures, budget stops, silence stops and time breaches apart", () => {
    // Eighteen-field lines: one of each kind, and a passing one whose unarmed gate warned.
    const run = (branch, mode, exit, breach = "", verdict = "") =>
      [...check("2026-03-03T10:00:00Z", branch, mode, 60, exit).split("\t"), breach, verdict, ""].join("\t");
    const t = summarize(
      loadData({
        checkLog: [
          run("slice/garden/4", "slice", 1),
          run("slice/garden/4", "slice", 124, "budget"),
          run("prd/fence", "quick", 124, "silence"),
          run("prd/fence", "quick", 125, "", "fail"),
          run("prd/fence", "quick", 0, "", "warn"),
        ].join("\n"),
      }),
    );
    const one = { testFailures: 1, budgetStops: 1, silenceStops: 1, timeBreaches: 1 };
    expect(t.checks.overall).toMatchObject({ runs: 5, passed: 1, ...one });
    expect(t.checks.byMode.slice).toMatchObject({
      testFailures: 1,
      budgetStops: 1,
      silenceStops: 0,
      timeBreaches: 0,
    });
    expect(t.checks.byMode.quick).toMatchObject({
      testFailures: 0,
      budgetStops: 0,
      silenceStops: 1,
      timeBreaches: 1,
    });
    expect(t.checks.byPrd.garden).toMatchObject({ runs: 2, testFailures: 1, budgetStops: 1 });
    expect(t.checks.byPrd.fence).toMatchObject({ runs: 3, silenceStops: 1, timeBreaches: 1 });
    const out = formatSummary(t);
    expect(out).toMatch(/runs tests budget silence time +median m/);
    expect(out).toMatch(/\n {2}all +5 +1 +1 +1 +1 /);
    expect(out).toContain(" by mode:");
    expect(out).toContain(" by PRD:");
  });

  it("gives the flake rate by check and overall; old check lines count for neither", () => {
    expect(s.flakes.byCheck["check slice"]).toEqual({ runs: 3, flaky: 1, rate: 1 / 3 });
    // One quick line has the field, the other (twelve fields) doesn't; the full one is nine.
    expect(s.flakes.byCheck["check quick"]).toEqual({ runs: 1, flaky: 0, rate: 0 });
    expect(s.flakes.byCheck["check full"]).toBeUndefined();
    expect(s.flakes.byCheck["browser roundtrip"]).toEqual({ runs: 3, flaky: 1, rate: 1 / 3, recorded: 2 });
    expect(s.flakes.byCheck["browser sign-in"]).toEqual({ runs: 1, flaky: 0, rate: 0, recorded: 0 });
    // Only in the flake log: history, no rate.
    expect(s.flakes.byCheck["browser phase2"]).toEqual({ runs: 0, flaky: 0, rate: null, recorded: 1 });
    expect(s.flakes.byCheck["browser ui"]).toBeUndefined();
    expect(s.flakes.overall).toEqual({ runs: 8, flaky: 2, rate: 2 / 8 });
  });

  it("gives Codex's find rate once per head, carried and out-of-credits apart", () => {
    expect(s.codex).toEqual({
      reviewedHeads: 2,
      withFindings: 1,
      findRate: 0.5,
      carried: 1,
      outOfCredits: 1,
    });
  });

  it("honours --since", () => {
    const t = summarize(data, { since: "2026-03-02" });
    expect(t.slices).toMatchObject({ count: 0, running: 1 });
    expect(t.landings).toMatchObject({ count: 1, slowest: "hotfix/fence", notLanded: 1 });
    expect(Object.keys(t.checks.byMode)).toEqual(["quick"]);
    expect(t.flakes.byCheck["browser roundtrip"]).toEqual({ runs: 1, flaky: 0, rate: 0, recorded: 1 });
    expect(t.flakes.byCheck["check slice"]).toBeUndefined();
    expect(t.codex).toMatchObject({ reviewedHeads: 1, withFindings: 0, carried: 1, outOfCredits: 1 });
    expect(() => summarize(data, { since: "not a date" })).toThrow(/--since/);
  });

  it("formats the summary, and an empty one", () => {
    const text = formatSummary(s);
    expect(text).toContain(
      "Slices: 2 done (1 merged), median 120.0 m, slowest 180.0 m (garden-2); 1 running",
    );
    expect(text).toContain(
      "Landings: 2 landed, median 6.0 m, slowest 10.0 m (prd/garden); 1 refused or failed",
    );
    expect(text).toMatch(/browser roundtrip +3 +1 +33\.3% +2/);
    expect(text).toMatch(/overall +8 +2 +25\.0%/);
    expect(text).toContain(
      "Codex: 2 heads reviewed, 1 with findings (50.0%); 1 clean carried over a dev merge",
    );
    expect(text).toContain("out of credits on 1 head (not counted)");
    expect(text).toContain("Malformed lines skipped: run log 2, check log 1, flake log 1");
    const empty = formatSummary(summarize(loadData({})));
    expect(empty).toContain("Slices: none finished yet; 0 running");
    expect(empty).toContain("Codex: 0 heads reviewed, 0 with findings (-)");
    expect(empty).not.toContain("Malformed");
  });
});

// A fictional transcript: two denied land calls (the classifier's, marked; an older
// one known only by its wording), an allowed one, a land call that failed on its
// own, a denied call of another command, and land only in text.
const call = (time, id, command) =>
  JSON.stringify({
    type: "assistant",
    timestamp: time,
    message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
  });
const result = (time, id, content, extra = {}, isError = true) =>
  JSON.stringify({
    type: "user",
    timestamp: time,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
    ...extra,
  });
const CLASSIFIER =
  "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight].";
const TRANSCRIPT = [
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-03-02T08:50:00Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Next: risa land garden, once CI is green." }],
    },
  }),
  call("2026-03-02T09:00:00Z", "t1", 'risa land garden -m "feat(garden): beds (B-1)" --no-review --by-user'),
  result("2026-03-02T09:00:01Z", "t1", CLASSIFIER, {
    toolDenialKind: "automode-blocked",
    permissionDecision: { decision: "reject", source: "config" },
  }),
  call(
    "2026-03-02T09:10:00Z",
    "t2",
    "cd /tmp/garden && bash loops/prd.sh land hotfix/fence --local 2>&1 | tail -5",
  ),
  result("2026-03-02T09:10:01Z", "t2", [{ type: "text", text: "Permission to use Bash has been denied." }]),
  call("2026-03-02T09:20:00Z", "t3", "risa land garden"),
  result("2026-03-02T09:25:00Z", "t3", "Landed prd/garden in dev", {}, false),
  call("2026-03-02T09:30:00Z", "t4", "risa land garden --tier unit"),
  result("2026-03-02T09:31:00Z", "t4", "Exit code 1\nthe unit gate refused prd/garden: nothing landed"),
  call("2026-03-02T09:40:00Z", "t5", "rm -rf /tmp/garden/beds"),
  result("2026-03-02T09:40:01Z", "t5", CLASSIFIER, { toolDenialKind: "automode-blocked" }),
  call("2026-03-02T09:50:00Z", "t6", 'echo "then: risa land garden"'),
  result("2026-03-02T09:50:01Z", "t6", CLASSIFIER, { toolDenialKind: "automode-blocked" }),
  "not json",
].join("\n");
const prdBranch = (t) => `prd/${t}`;

describe("landing refusals", () => {
  it("landDenials finds the denied land calls, with their time and branch", () => {
    expect(landDenials(TRANSCRIPT, { prdBranch }).map(({ time, branch }) => ({ time, branch }))).toEqual([
      { time: "2026-03-02T09:00:01Z", branch: "prd/garden" },
      { time: "2026-03-02T09:10:01Z", branch: "hotfix/fence" },
    ]);
  });

  it("landDenials ignores an allowed land call, another command denied, and land in text", () => {
    const only = (...ids) =>
      TRANSCRIPT.split("\n")
        .filter((l) => {
          const id = /"(?:id|tool_use_id)":"(t\d)"/.exec(l)?.[1];
          return !id || ids.includes(id);
        })
        .join("\n");
    expect(landDenials(only("t3"), { prdBranch })).toEqual([]);
    expect(landDenials(only("t4"), { prdBranch })).toEqual([]);
    expect(landDenials(only("t5", "t6"), { prdBranch })).toEqual([]);
    expect(landDenials("", { prdBranch })).toEqual([]);
  });

  it("gives the refusal rate and a count per cause; an old event is before causes, a denial permission", () => {
    const log = [
      ev("2026-03-02T08:00:00Z", "land-end", { branch: "prd/garden", exit: 0, landed: true, seconds: 60 }),
      ev("2026-03-02T08:10:00Z", "land-end", {
        branch: "prd/garden",
        exit: 1,
        landed: false,
        seconds: 5,
        cause: "drift",
        why: "dev has moved since prd/garden last synced",
      }),
      ev("2026-03-02T08:20:00Z", "land-end", {
        branch: "prd/garden",
        exit: 2,
        landed: false,
        seconds: 9,
        cause: "ci",
      }),
      ev("2026-03-03T08:30:00Z", "land-end", { branch: "prd/garden", exit: 1, landed: false, seconds: 3 }),
    ].join("\n");
    const t = loadData({ runLog: log, denials: landDenials(TRANSCRIPT, { prdBranch }) });
    expect(landings(t.events).map((l) => [l.cause, l.why])).toEqual([
      [null, null],
      ["drift", "dev has moved since prd/garden last synced"],
      ["ci", null],
      [null, null],
    ]);
    const r = summarize(t).refusals;
    expect(r).toMatchObject({
      attempts: 6,
      refused: 5,
      rate: 5 / 6,
      byCause: { "before causes": 1, ci: 1, drift: 1, permission: 2 },
    });
    expect(Object.keys(r.byCause)).toEqual(["before causes", "ci", "drift", "permission"]);
    expect(r.byDay["2026-03-02"]).toMatchObject({ attempts: 5, refused: 4, byCause: { permission: 2 } });
    expect(r.byDay["2026-03-03"]).toMatchObject({ attempts: 1, refused: 1, byCause: { "before causes": 1 } });
    expect(summarize(t, { since: "2026-03-03" }).refusals).toMatchObject({ attempts: 1, refused: 1 });
    expect(formatSummary(summarize(t))).toContain(
      "Refusals: 5 of 6 attempts (83.3%): before causes 1, ci 1, drift 1, permission 2",
    );
    expect(formatSummary(summarize(t))).not.toMatch(/unknown/);
    expect(formatSummary(summarize(loadData({})))).toContain("Refusals: no landing attempts yet");
  });

  it("reads a logged other refusal's cause from its why; an unknown phrase stays other", () => {
    const whys = Object.values(WHY_CAUSES).flat();
    const log = [
      ...whys.map((why, i) =>
        ev(`2026-03-04T08:${String(i).padStart(2, "0")}:00Z`, "land-end", {
          branch: "prd/garden",
          exit: 1,
          landed: false,
          seconds: 4,
          cause: "other",
          why,
        }),
      ),
      ev("2026-03-04T09:00:00Z", "land-end", {
        branch: "prd/garden",
        exit: 1,
        landed: false,
        seconds: 4,
        cause: "other",
        why: "the greenhouse door is stuck",
      }),
      ev("2026-03-04T09:01:00Z", "land-end", {
        branch: "prd/garden",
        exit: 1,
        landed: false,
        seconds: 4,
        cause: "other",
      }),
      ev("2026-03-04T09:02:00Z", "land-end", { branch: "prd/garden", exit: 1, landed: false, seconds: 4 }),
    ].join("\n");
    const r = summarize(loadData({ runLog: log })).refusals;
    const expected = Object.fromEntries(Object.entries(WHY_CAUSES).map(([c, ws]) => [c, ws.length]));
    expected.other = 2;
    expected["before causes"] = 1;
    expect(r.byCause).toEqual(
      Object.fromEntries(Object.entries(expected).sort(([a], [b]) => a.localeCompare(b))),
    );
    const text = formatSummary(summarize(loadData({ runLog: log })));
    expect(text).toContain("before causes 1");
    expect(text).toContain("other 2");
    expect(text).not.toMatch(/unknown/);
  });

  it("readDenials reads the project's folders (subagents too), and --since", () => {
    const projects = testTempDir("metrics-projects-");
    const main = "/work/garden";
    const own = join(projects, projectFolder(main));
    const slice = join(projects, projectFolder("/work/garden/.loops/garden-1"), "s1", "subagents");
    const other = join(projects, projectFolder("/work/gardenia"));
    for (const d of [own, slice, other]) mkdirSync(d, { recursive: true });
    const pick = (id) =>
      TRANSCRIPT.split("\n")
        .filter((l) => l.includes(`"${id}"`))
        .join("\n");
    writeFileSync(join(own, "a.jsonl"), pick("t1"));
    writeFileSync(join(slice, "agent-b.jsonl"), pick("t2"));
    writeFileSync(join(other, "c.jsonl"), pick("t1"));
    const folders = projectFolders(projects, main, projectFolder);
    expect(folders.sort()).toEqual(
      [projectFolder(main), projectFolder("/work/garden/.loops/garden-1")].sort(),
    );
    expect(readDenials(projects, folders, { prdBranch }).map((d) => d.branch)).toEqual([
      "prd/garden",
      "hotfix/fence",
    ]);
    expect(
      readDenials(projects, folders, { since: "2026-03-02T09:05:00Z", prdBranch }).map((d) => d.branch),
    ).toEqual(["hotfix/fence"]);
    // A transcript last written before --since isn't read.
    const old = new Date("2026-03-01T00:00:00Z");
    utimesSync(join(slice, "agent-b.jsonl"), old, old);
    expect(readDenials(projects, folders, { since: "2026-03-02", prdBranch })).toHaveLength(1);
    expect(readDenials(join(projects, "none"), ["x"])).toEqual([]);
  });

  it("readDenials counts a denied call a continuation copy repeats in another file once", () => {
    const projects = testTempDir("metrics-projects-");
    const own = join(projects, projectFolder("/work/garden"));
    mkdirSync(own, { recursive: true });
    const t1 = TRANSCRIPT.split("\n")
      .filter((l) => l.includes('"t1"'))
      .join("\n");
    writeFileSync(join(own, "a.jsonl"), t1);
    writeFileSync(join(own, "b.jsonl"), `${t1}\n${TRANSCRIPT.split("\n")[0]}`);
    expect(readDenials(projects, [projectFolder("/work/garden")], { prdBranch })).toEqual([
      expect.objectContaining({ id: "t1", branch: "prd/garden" }),
    ]);
  });

  it("finds land only at a real command start: not in quotes or a heredoc body", () => {
    const denied = (command) =>
      landDenials(
        [
          call("2026-03-02T10:00:00Z", "q1", command),
          result("2026-03-02T10:00:01Z", "q1", CLASSIFIER, { toolDenialKind: "automode-blocked" }),
        ].join("\n"),
        { prdBranch },
      ).map((d) => d.branch);
    expect(denied("printf '%s' 'try this; risa land garden'")).toEqual([]);
    expect(denied('echo "a | risa land garden && b"')).toEqual([]);
    expect(denied("cat <<'EOF' > note.md\nnext:\nrisa land garden\nEOF\ngit status")).toEqual([]);
    expect(denied("cat <<-EOF\n\trisa land garden\n\tEOF\n")).toEqual([]);
    expect(denied("ls # then; risa land garden")).toEqual([]);
    expect(denied("cd x && risa land garden")).toEqual(["prd/garden"]);
    expect(denied("cat <<EOF\nrisa land fence\nEOF\nrisa land garden 2>&1 | tail")).toEqual(["prd/garden"]);
    expect(denied('if true; then risa land garden -m "feat(garden): a; b (B-1)"; fi')).toEqual([
      "prd/garden",
    ]);
  });

  it("a denied risa land --queue, or one naming no branch, is no refused landing", () => {
    const denied = (command) =>
      landDenials(
        [
          call("2026-03-02T10:00:00Z", "q1", command),
          result("2026-03-02T10:00:01Z", "q1", CLASSIFIER, { toolDenialKind: "automode-blocked" }),
        ].join("\n"),
        { prdBranch },
      );
    expect(denied("risa land --queue")).toEqual([]);
    expect(denied("bash loops/prd.sh land --queue 2>&1")).toEqual([]);
    expect(denied("risa land")).toEqual([]);
    const t = loadData({ denials: denied("risa land --queue") });
    expect(summarize(t).refusals).toMatchObject({ attempts: 0, refused: 0 });
  });
});

describe("causeOfWhy", () => {
  it("names each cause by landing/land.sh's phrases", () => {
    for (const [cause, whys] of Object.entries(WHY_CAUSES))
      for (const why of whys) expect([why, causeOfWhy(why)]).toEqual([why, cause]);
  });

  it("is other for an unknown phrase, an empty why or none", () => {
    expect(causeOfWhy("the greenhouse door is stuck")).toBe("other");
    expect(causeOfWhy("couldn't fetch origin/main")).toBe("other");
    expect(causeOfWhy("")).toBe("other");
    expect(causeOfWhy(undefined)).toBe("other");
  });
});

describe("landing/land.sh's refusal cause", () => {
  useLandRepo();
  const log = () => join(root, "run-log.jsonl");
  const ends = () =>
    existsSync(log())
      ? readFileSync(log(), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((e) => e.kind === "land-end")
      : [];
  const land = (extra = {}) =>
    runGroup(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          RISA_NOTICES_DIR: join(root, "notices"),
          RISA_RUN_LOG: log(),
          ...extra,
        },
      },
    );
  const slow = scaledWait(2 * BASE.testTimeout);

  it(
    "a landing refused for drift records cause drift and its why",
    () => {
      landBranch({ "web/b.ts": "2" });
      commit({ "web/c.ts": "3" }, "dev work");
      git("push", "-q", "origin", "dev");
      const r = land({ RISA_PR_THROWAWAY: "1", RISA_UNSYNCED: "off" });
      expect(r.status, r.stdout + r.stderr).toBe(1);
      const [end, ...more] = ends();
      expect(more).toEqual([]);
      expect(end).toMatchObject({ landed: false, exit: 1, cause: "drift" });
      expect(end.why).toMatch(
        /^origin\/dev has moved since prd\/throwaway-x last synced \(RISA_UNSYNCED=off\)/,
      );
      expect(end.why.length).toBeLessThanOrEqual(200);
      expect(end.why).not.toContain("\n");
    },
    slow,
  );

  it(
    "a landing that lands records no cause",
    () => {
      landBranch({ "web/b.ts": "2" });
      const r = land();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const [end, ...more] = ends();
      expect(more).toEqual([]);
      expect(end).toMatchObject({ landed: true, exit: 0 });
      expect(end).not.toHaveProperty("cause");
      expect(end).not.toHaveProperty("why");
    },
    slow,
  );
});

describe("usualTime", () => {
  it("checks: passing runs by mode and branch kind", () => {
    expect(usualTime(data, { kind: "check", mode: "slice", branchKind: "slice" })).toEqual({
      samples: 2,
      medianSeconds: 180,
      slowestSeconds: 240,
    });
    expect(usualTime(data, { kind: "check", mode: "quick", branchKind: "prd" })).toMatchObject({
      samples: 2,
    });
    expect(usualTime(data, { kind: "check", mode: "quick", branchKind: "slice" })).toEqual({
      samples: 0,
      medianSeconds: null,
      slowestSeconds: null,
    });
  });

  it("takes only the last samples", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      check(
        `2026-03-01T${String(i % 24).padStart(2, "0")}:00:${String(i).padStart(2, "0")}Z`,
        "slice/g/1",
        "slice",
        (i + 1) * 10,
        0,
      ),
    ).join("\n");
    const u = usualTime(loadData({ checkLog: many }), { kind: "check", mode: "slice", last: 20 });
    expect(u.samples).toBe(20);
  });

  it("slices and landings", () => {
    expect(usualTime(data, { kind: "slice" })).toEqual({
      samples: 2,
      medianSeconds: 7200,
      slowestSeconds: 10800,
    });
    expect(usualTime(data, { kind: "landing", branchKind: "prd" })).toEqual({
      samples: 1,
      medianSeconds: 600,
      slowestSeconds: 600,
    });
    expect(usualTime(data, { kind: "landing", mode: "local" })).toMatchObject({
      samples: 1,
      medianSeconds: 120,
    });
    expect(() => usualTime(data, { kind: "nap" })).toThrow(/unknown kind/);
  });

  it("names branch kinds and checks", () => {
    expect(["slice/a/1", "prd/a", "plan/a", "hotfix/a", "dev"].map(branchKind)).toEqual([
      "slice",
      "prd",
      "plan",
      "hotfix",
      "other",
    ]);
    expect(
      ["roundtrip.mjs", "roundtrip.spec.mjs", "checks/browser/roundtrip.spec.mjs", "roundtrip"].map(
        checkName,
      ),
    ).toEqual(["roundtrip", "roundtrip", "roundtrip", "roundtrip"]);
  });
});

describe("the CLI", () => {
  const dir = realpathSync(tempDir("metrics-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const files = {
    run: join(dir, "run.jsonl"),
    check: join(dir, "check.log"),
    flake: join(dir, "flakes.log"),
  };
  writeFileSync(files.run, RUN_LOG);
  writeFileSync(files.check, CHECK_LOG);
  writeFileSync(files.flake, FLAKE_LOG);
  const cli = (...args) =>
    spawnSync(
      "node",
      [
        new URL("./metrics.mjs", import.meta.url).pathname,
        "--run-log",
        files.run,
        "--check-log",
        files.check,
        "--flake-log",
        files.flake,
        ...args,
      ],
      { encoding: "utf8" },
    );

  it("prints the summary, or JSON, with --since", () => {
    let r = cli();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Run metrics\n");
    r = cli("--json", "--since", "2026-03-02");
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ since: "2026-03-02", landings: { count: 1 } });
  });

  it("refuses an unknown argument and a bad date; a missing log is empty", () => {
    expect(cli("--nope").status).toBe(1);
    expect(cli("--since", "soon").stderr).toContain("--since");
    const r = spawnSync(
      "node",
      [new URL("./metrics.mjs", import.meta.url).pathname, "--run-log", join(dir, "none")],
      {
        encoding: "utf8",
        env: { ...process.env, RISA_CHECK_LOG: "", RISA_BROWSER_FLAKES: "" },
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Checks:\n  none recorded");
  });
});
