// The second real check failure (slice-failures.ts, RISA-2117): which failed hand-off
// checks count, when the check runner prints the rerun line, and the orchestrator's rule
// for a `rerun on opus` hand-off.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLog } from "../check-times.mjs";
import { isFinal } from "./slice-handoff.mjs";
import { afterCheck, realFailures, RERUN_LINE, rerunHandoff } from "./slice-failures.ts";
import { recordRedo } from "./slice-redo.ts";
import { tempDir } from "../test-support/test-temp.mjs";

/** One check log line: the eighteen fields, these overriding a failed hand-off run of t-2. */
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
  line({ failed: "loops/a.test.mjs,loops/b.test.mjs", flaky: "loops/a.test.mjs" }), // one real failure
].join("\n");

describe("realFailures", () => {
  it("counts the worktree's failed hand-off runs, leaving out flaky, stopped, load-gate and time-gate ones", () => {
    const real = realFailures(parseLog(LOG).runs, "/x/.loops/t-2", { RISA_LOAD_WAIT: "120" });
    expect(real).toHaveLength(2);
    expect(real.map((r) => r.failedFiles.length)).toEqual([1, 2]);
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

  it("prints the rerun line at a sonnet slice's second real failure, not its first", async () => {
    const one = setup([line(), line({ waited: 600 })]);
    expect(await afterCheck({ ...one, branch: "slice/t/2", model })).toBeNull();
    const two = setup([line(), line({ waited: 600 }), line()]);
    expect(await afterCheck({ ...two, branch: "slice/t/2", model })).toBe(RERUN_LINE(2));
    expect(RERUN_LINE(2)).toContain("Hand-off: slice 2");
    expect(isFinal(`${rerunHandoff(2)}\n\nBuilt nothing new.`, 2)).toBe(true);
  });

  it("prints nothing for an opus slice, or a slice whose rerun is recorded", async () => {
    const opus = setup([line({ worktree: "t-4" }), line({ worktree: "t-4" })]);
    expect(
      await afterCheck({ ...opus, worktree: join(opus.main, ".loops", "t-4"), branch: "slice/t/4", model }),
    ).toBeNull();
    const rerun = setup([line(), line()]);
    await recordRedo(rerun.main, "t", 2, "check-failed-twice", { env: rerun.env, rows: [] });
    expect(await afterCheck({ ...rerun, branch: "slice/t/2", model })).toBeNull();
  });
});

describe("the orchestrator's rerun rule", () => {
  it("runs --redo check-failed-twice for a `rerun on opus` hand-off", () => {
    const text = readFileSync(new URL("../prompts/orchestrator.sh", import.meta.url), "utf8");
    expect(text).toMatch(/rerun on opus[^\n]*slice \$topic <n> --redo check-failed-twice/);
  });
});
