// The second real check failure (check-failures.ts, RISA-2117): which failed hand-off
// checks count, when the check runner prints the rerun line, and the orchestrator's rule
// for a `rerun on opus` hand-off; and a failure that only timed out, judged by a run
// alone (RISA-3217), a stub vitest in the worktree standing in for it; a failure judged at
// the slice's base (RISA-3566) on a throwaway git repo, and the rerun-due file that
// refuses a third check (RISA-3285).
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseLog } from "../testing/check-times.ts";
import { isFinal } from "./handoff.ts";
import {
  afterCheck,
  aloneRunner,
  BUDGET_LINE,
  beforeCheck,
  judgeCheck,
  realFailures,
  RERUN_LINE,
  rerunHandoff,
  TIMED_OUT_LINE,
} from "./check-failures.ts";
import { recordRedo, rerunDuePath } from "./redo-log.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { gitInit, GIT_IDENTITY } from "../test-support/git-init.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

/** One check log line: the twenty fields, these overriding a failed hand-off run of t-2. */
const line = (o = {}) => {
  const f = {
    start: "2026-12-08T10:00:00Z",
    worktree: "t-2",
    branch: "slice/t/2",
    mode: "slice",
    reason: "slice hand-off",
    seconds: 90,
    l0: 1,
    l1: 1,
    exit: 1,
    run: 3,
    all: 3,
    waited: 0,
    step: "unit",
    failed: "loops/a.test.mjs",
    flaky: "",
    breach: "",
    verdict: "",
    times: "unit:80",
    timedOut: "",
    loadGate: "",
    ...o,
  };
  return Object.values(f).join("\t");
};

const LOG = [
  line(),
  line({ exit: 0, failed: "", step: "" }), // passed
  line({ worktree: "t-3", branch: "slice/t/3" }), // another worktree's
  line({ failed: "loops/a.test.mjs", flaky: "loops/a.test.mjs" }), // all flaky
  line({ exit: 124, breach: "silence", failed: "" }), // stopped by a limit
  line({ waited: 600 }), // the load gate gave up
  line({ waited: 120 }), // the load gate gave up at RISA_LOAD_WAIT below
  line({ exit: 125, failed: "", step: "", verdict: "fail" }), // a time breach: its tests passed
  line({ reason: "slice fix" }), // not a hand-off check
  line({ step: "format", failed: "" }), // Prettier's list alone (RISA-3204)
  line({ failed: "loops/a.test.mjs,loops/b.test.mjs", flaky: "loops/a.test.mjs" }), // one real failure
].join("\n");

describe("realFailures", () => {
  it("counts the worktree's failed hand-off runs, leaving out flaky, stopped, load-gate and time-gate ones", () => {
    const real = realFailures(parseLog(LOG).runs, "/x/.loops/t-2", { RISA_LOAD_WAIT: "120" });
    expect(real).toHaveLength(2);
    expect(real.map((r) => r.failedFiles.length)).toEqual([1, 2]);
  });

  it("leaves out a run the load gate started on its trend rule, however short its wait (RISA-3676)", () => {
    const old = (waited) => line({ waited }).split("\t").slice(0, 19).join("\t");
    const log = [line({ waited: 150, loadGate: "trend" }), line({ waited: 150 }), old(600)].join("\n");
    const real = realFailures(parseLog(log).runs, "t-2", {});
    expect(real.map((r) => [r.loadWaited, r.loadGate])).toEqual([[150, ""]]);
  });

  it("leaves out the doc budget's refusals, which spend no attempt (RISA-3668)", () => {
    const refused = line({ step: "budget", failed: "" });
    expect(realFailures(parseLog([refused, refused].join("\n")).runs, "t-2", {})).toEqual([]);
    const between = [line(), refused, line({ failed: "loops/b.test.mjs" })].join("\n");
    expect(realFailures(parseLog(between).runs, "t-2", {}).map((r) => r.failedFiles)).toEqual([
      ["loops/a.test.mjs"],
      ["loops/b.test.mjs"],
    ]);
  });
});

describe("after-check", () => {
  const setup = (lines) => {
    const main = tempDir("slice-failures-");
    const log = join(main, "check.log");
    writeFileSync(log, `${lines.join("\n")}\n`);
    return { main, log, worktree: join(main, ".loops", "t-2"), env: { RISA_WATCH_DIR: "" } };
  };
  const models = { 2: "sonnet", 4: "opus" };
  const model = (_m, _w, _t, n) => models[n] ?? "opus";

  it("prints the rerun line at a sonnet slice's second real failure, not its first", () => {
    const one = setup([line(), line({ waited: 600 })]);
    expect(afterCheck({ ...one, branch: "slice/t/2", model })).toBeNull();
    const two = setup([line(), line({ waited: 600 }), line()]);
    expect(afterCheck({ ...two, branch: "slice/t/2", model })).toBe(RERUN_LINE(2));
    expect(RERUN_LINE(2)).toContain("Hand-off: slice 2");
    expect(isFinal(`${rerunHandoff(2)}\n\nBuilt nothing new.`, 2)).toBe(true);
  });

  it("names the doc budget's refusal of this check, and gives no rerun for two of them (RISA-3668)", () => {
    const refused = line({ step: "budget", failed: "" });
    const two = setup([refused, refused]);
    expect(afterCheck({ ...two, branch: "slice/t/2", model })).toBe(BUDGET_LINE);
    const tests = setup([refused, line()]);
    expect(afterCheck({ ...tests, branch: "slice/t/2", model })).toBeNull();
  });

  it("prints nothing for an opus slice, or a slice whose rerun is recorded", async () => {
    const opus = setup([line({ worktree: "t-4" }), line({ worktree: "t-4" })]);
    expect(
      afterCheck({ ...opus, worktree: join(opus.main, ".loops", "t-4"), branch: "slice/t/4", model }),
    ).toBeNull();
    const rerun = setup([line(), line()]);
    await recordRedo(rerun.main, "t", 2, "check-failed-twice", { env: rerun.env, rows: [] });
    expect(afterCheck({ ...rerun, branch: "slice/t/2", model })).toBeNull();
  });
});

describe("after-check on failures that only timed out (RISA-3217)", () => {
  // A vitest whose slow*.test.mjs pass, skipped.test.mjs runs no test, stuck.test.mjs never
  // ends, rejected.test.mjs passes its tests but exits 1 (an unhandled rejection) and any
  // other file fails; it logs each file it runs with the load it was given.
  const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.argv.slice(2).find((a) => a.endsWith(".test.mjs"));
fs.appendFileSync("runs", file + " " + process.env.RISA_TEST_LOAD + "\\n");
const out = process.argv.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
const ok = /^(slow|skipped|rejected)/.test(file);
const tests = [{ status: file.startsWith("skipped") ? "skipped" : ok ? "passed" : "failed" }];
const report = { testResults: [{ name: process.cwd() + "/" + file, status: ok ? "passed" : "failed", assertionResults: tests }] };
if (file.startsWith("stuck")) setInterval(() => {}, 1000);
else {
  fs.writeFileSync(out, JSON.stringify(report));
  process.exit(ok && !file.startsWith("rejected") ? 0 : 1);
}
`;
  const setup = (lines) => {
    const main = tempDir("slice-timed-out-");
    const worktree = join(main, ".loops", "t-2");
    const bin = join(worktree, "node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vitest"), STUB);
    chmodSync(join(bin, "vitest"), 0o755);
    for (const f of ["slow", "slow-b", "hang", "skipped", "stuck", "rejected"])
      writeFileSync(join(worktree, `${f}.test.mjs`), "");
    const log = join(main, "check.log");
    writeFileSync(log, `${lines.join("\n")}\n`);
    const ran = () =>
      existsSync(join(worktree, "runs"))
        ? readFileSync(join(worktree, "runs"), "utf8").trimEnd().split("\n")
        : [];
    const said = () =>
      afterCheck({
        ...{ main, worktree, log, branch: "slice/t/2", model: () => "sonnet" },
        env: toolChildEnv({ PATH: process.env.PATH, RISA_WATCH_DIR: "" }),
      });
    return { worktree, ran, said };
  };
  const slow = (...files) => line({ failed: files.join(","), timedOut: files.join(",") });

  it("says to hand off as usual when both pass alone, each file run once under the longest limits", () => {
    const t = setup([slow("slow.test.mjs"), slow("slow.test.mjs", "slow-b.test.mjs")]);
    expect(t.said()).toBe(TIMED_OUT_LINE(["slow.test.mjs", "slow-b.test.mjs"]));
    expect(t.ran()).toEqual(["slow.test.mjs 45", "slow-b.test.mjs 45"]);
  });

  it("gives the rerun line when one fails alone too, runs no test there, or passes but exits non-zero", () => {
    expect(setup([line(), slow("slow.test.mjs", "hang.test.mjs")]).said()).toBe(RERUN_LINE(2));
    expect(setup([line(), slow("skipped.test.mjs")]).said()).toBe(RERUN_LINE(2));
    expect(setup([line(), slow("rejected.test.mjs")]).said()).toBe(RERUN_LINE(2));
  });

  it("counts a file still running at the ceiling, and runs none past it", () => {
    const t = setup([]);
    const alone = aloneRunner(t.worktree, { limit: 1500 });
    expect(alone("stuck.test.mjs")).toBe(false);
    expect(alone("slow.test.mjs")).toBe(false);
    expect(t.ran().filter((l) => l.startsWith("slow"))).toEqual([]);
  });

  it("counts a timeout beside an ordinary failed file, and a line from before the field, running nothing", () => {
    const mixed = line({ failed: "slow.test.mjs,a.test.mjs", timedOut: "slow.test.mjs" });
    const old = line({ failed: "slow.test.mjs" }).split("\t").slice(0, 18).join("\t");
    const t = setup([mixed, old]);
    expect(t.said()).toBe(RERUN_LINE(2));
    expect(t.ran()).toEqual([]);
  });

  it("prints nothing when this check failed otherwise after an excused timeout", () => {
    expect(setup([slow("slow.test.mjs"), line()]).said()).toBeNull();
  });
});

describe("after-check at the slice's base (RISA-3566) and the rerun-due file (RISA-3285)", () => {
  // A vitest that fails a file holding "broken" and passes any other; it logs each run's folder.
  const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.argv.slice(2).find((a) => a.endsWith(".test.mjs"));
fs.appendFileSync(process.env.RUNS_LOG, process.cwd() + " " + file + "\\n");
const out = process.argv.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
const ok = !fs.readFileSync(file, "utf8").includes("broken");
const report = { testResults: [{ name: process.cwd() + "/" + file, status: ok ? "passed" : "failed", assertionResults: [{ status: ok ? "passed" : "failed" }] }] };
fs.writeFileSync(out, JSON.stringify(report));
process.exit(ok ? 0 : 1);
`;
  const SELF = join(dirname(fileURLToPath(import.meta.url)), "../sessions/slice-failures.ts");
  /** prd/t with old.test.mjs already broken, then slice/t/2 breaking new.test.mjs too. */
  const setup = () => {
    const main = tempDir("slice-base-");
    const worktree = join(main, ".loops", "t-2");
    const env = { ...toolChildEnv({ PATH: process.env.PATH, RISA_WATCH_DIR: "" }), ...GIT_IDENTITY };
    gitInit(["-q", "-b", "prd/t", worktree]);
    const git = (...args) => {
      const r = runGroup("git", ["-C", worktree, ...args], { encoding: "utf8", env });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return String(r.stdout).trim();
    };
    const bin = join(worktree, "node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vitest"), STUB);
    chmodSync(join(bin, "vitest"), 0o755);
    writeFileSync(join(worktree, ".gitignore"), "node_modules\n");
    writeFileSync(join(worktree, "old.test.mjs"), "broken");
    writeFileSync(join(worktree, "new.test.mjs"), "fine");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "slice/t/2");
    writeFileSync(join(worktree, "new.test.mjs"), "broken");
    git("commit", "-qam", "the slice");
    const runs = join(main, "runs");
    const judged = (lines) => {
      const log = join(main, "check.log");
      writeFileSync(log, `${lines.join("\n")}\n`);
      return judgeCheck({
        ...{ main, worktree, log, branch: "slice/t/2", model: () => "sonnet" },
        env: { ...env, RUNS_LOG: runs },
      });
    };
    const ran = () => (existsSync(runs) ? readFileSync(runs, "utf8").trimEnd().split("\n") : []);
    const cli = (...args) =>
      runGroup(process.execPath, [SELF, ...args], { encoding: "utf8", env: { ...env, RISA_MAIN: main } });
    return { main, worktree, env, git, judged, ran, cli };
  };
  const failed = (file, start) => line({ failed: file, ...(start ? { start } : {}) });

  it("leaves out a failure whose every file fails at the base too, running it there once and removing the temp worktree", () => {
    const t = setup();
    expect(t.judged([failed("old.test.mjs"), failed("new.test.mjs")]).line).toBeNull();
    expect(t.ran().map((l) => l.split(" ")[1])).toEqual(["old.test.mjs", "new.test.mjs"]);
    expect(t.ran().every((l) => !l.startsWith(t.worktree))).toBe(true);
    expect(t.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("counts a file that passes at the base, and a static failure with no files, unjudged", () => {
    const t = setup();
    const two = t.judged([
      failed("new.test.mjs", "2026-12-08T10:00:00Z"),
      failed("new.test.mjs", "2026-12-08T11:00:00Z"),
    ]);
    expect(two).toEqual({ line: RERUN_LINE(2), starts: ["2026-12-08T10:00:00Z", "2026-12-08T11:00:00Z"] });
    const s = setup();
    const statics = s.judged([line({ failed: "", step: "static" }), line({ failed: "", step: "static" })]);
    expect(statics.line).toBe(RERUN_LINE(2));
    expect(s.ran()).toEqual([]);
  });

  it("refuses the check once the rerun line is due, until the rerun is recorded", async () => {
    const t = setup();
    const said = () => {
      const r = t.cli("before-check", t.worktree);
      return [r.status, String(r.stdout).trim()];
    };
    expect(said()).toEqual([0, ""]);
    // The second real failure makes it due; the first says nothing.
    mkdirSync(join(t.worktree, "plans"));
    const plan = "# Plan: T\n\n## Slice 2: Two\n\nStack: no · Reads: none · Tests: unit · Model: sonnet\n";
    writeFileSync(join(t.worktree, "plans/t-plan.md"), plan);
    const log = join(t.main, "check.log");
    const after = () => {
      appendFileSync(log, `${line({ failed: "", step: "static" })}\n`);
      const r = t.cli("after-check", t.worktree, "--log", log);
      return [r.status, String(r.stdout).trim(), String(r.stderr)];
    };
    expect(after()).toEqual([0, "", ""]);
    expect(said()).toEqual([0, ""]);
    expect(after()).toEqual([0, RERUN_LINE(2), ""]);
    const starts = "2026-12-08T10:00:00Z\n";
    expect(readFileSync(rerunDuePath(t.main, "t", 2, t.env), "utf8")).toBe(starts + starts);
    expect(said()).toEqual([3, RERUN_LINE(2)]);
    await recordRedo(t.main, "t", 2, "check-failed-twice", { env: t.env, rows: [] });
    expect(said()).toEqual([0, ""]);
    expect(beforeCheck({ main: t.main, branch: "slice/t/2", env: t.env })).toBeNull();
  });
});

describe("the orchestrator's rerun rule", () => {
  it("runs --redo check-failed-twice for a `rerun on opus` hand-off", () => {
    const text = readFileSync(new URL("../roles/words/orchestrator.md", import.meta.url), "utf8");
    expect(text).toMatch(/rerun on opus[^\n]*slice \{\{topic\}\} <n> --redo check-failed-twice/);
    // The watch's line for a due rerun is handled the same way (RISA-3285).
    expect(text).toMatch(/rerun on opus[^\n]*`the check failed twice[^`]*--redo check-failed-twice`/);
  });
});
