// The failed files that only timed out (tooling-run.ts, RISA-3217), from Vitest 5.1's own
// printed failures, and the tooling step's record of them.
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { toolingStep } from "./check-tooling.ts";
import { tempDir } from "./test-support/test-temp.mjs";
import { vitestTimeouts } from "./tooling-run.ts";

const timeout = (kind = "Test") =>
  `Error: ${kind} timed out in 100ms.\nIf this is a long-running ${kind.toLowerCase()}, pass a timeout value as the last argument or configure it globally with "${kind.toLowerCase()}Timeout".\n ❯ loops/a.test.mjs:3:1\n      3| it("one", hang, 100);\n       | ^\n`;
const WRONG = "AssertionError: expected 1 to be 2 // Object.is equality\n\n- Expected\n+ Received\n";
const fail = (name, error) => ` FAIL  ${name}\n${error}\n⎯⎯⎯⎯[1/8]⎯\n\n`;
const summary = (n) => ` Test Files  ${n} failed | 2 passed (${n + 2})\n      Tests  6 failed (8)\n`;

describe("vitestTimeouts", () => {
  it("tells a file whose every test and hook timed out from one that failed another way too", () => {
    const out =
      fail("|unit| loops/a.test.mjs > d", timeout("Hook")) +
      fail("|unit| loops/c.test.mjs [ loops/c.test.mjs ]", timeout("Hook")) +
      fail("|unit| loops/a.test.mjs > one", timeout()) +
      fail("|unit| loops/b.test.mjs > slow", timeout()) +
      // Vitest merges identical errors under their FAIL lines.
      fail("|unit| loops/b.test.mjs > wrong\n FAIL  |unit| loops/d.test.mjs > wrong", WRONG) +
      summary(4);
    expect(vitestTimeouts(out)).toEqual({
      failed: ["a", "b", "c", "d"].map((f) => `loops/${f}.test.mjs`),
      timedOut: ["loops/a.test.mjs", "loops/c.test.mjs"],
    });
    const coloured =
      "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[46m unit \u001b[49m\u001b[39m loops/a.test.mjs\u001b[2m > \u001b[22mone\n" +
      "\u001b[31m\u001b[1mError\u001b[22m: Test timed out in 100ms.\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[31m1 failed\u001b[39m\u001b[22m (1)\n";
    expect(vitestTimeouts(coloured)?.timedOut).toEqual(["loops/a.test.mjs"]);
    // A progress line of stdout's (test-progress.mjs) set between a FAIL line and its error.
    const among = fail("loops/a.test.mjs > one", `Vitest: 9 test cases ended after 1m01s.\n${timeout()}`);
    expect(vitestTimeouts(among + summary(1))?.timedOut).toEqual(["loops/a.test.mjs"]);
  });

  it("judges nothing it can't read whole: a file missing, two runs, or an unhandled error", () => {
    const one = fail("loops/a.test.mjs > one", timeout());
    expect(vitestTimeouts(one + summary(1))?.timedOut).toEqual(["loops/a.test.mjs"]);
    expect(vitestTimeouts(one + summary(2))).toBeNull();
    expect(vitestTimeouts(one + summary(1) + summary(1))).toBeNull();
    expect(vitestTimeouts(one)).toBeNull();
    const unhandled = "Vitest caught 1 unhandled error during the test run.\n";
    expect(vitestTimeouts(one + unhandled + summary(1))).toBeNull();
  });
});

describe("the tooling step", () => {
  it("records a file that timed out in its run and its rerun apart from an assertion failure", async () => {
    const root = realpathSync(tempDir("timed-out-"));
    const state = join(root, "state");
    mkdirSync(state);
    // late.test.mjs times out at first and then fails an assertion: not only a timeout.
    const runs = [timeout(), WRONG].map(
      (late) =>
        fail("loops/slow.test.mjs > a", timeout()) +
        fail("loops/late.test.mjs > b", late) +
        fail("loops/wrong.test.mjs > c", WRONG) +
        summary(3),
    );
    const vitest = join(root, "vitest");
    writeFileSync(
      vitest,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const names = ["late", "slow", "wrong"].map((f) => process.cwd() + "/loops/" + f + ".test.mjs");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
require("node:fs").writeFileSync(out, JSON.stringify({ testResults: names.map((name) => ({ name, status: "failed" })) }));
process.stdout.write(${JSON.stringify(runs)}[args.includes("--no-file-parallelism") ? 1 : 0]);
process.exitCode = 1;
`,
    );
    chmodSync(vitest, 0o755);
    // The step passes its run's output on: kept out of this run's, whose reader is under test.
    const quiet = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      expect(await toolingStep({ root, projects: ["t:unit"], state, vitest, load: () => null })).toBe(1);
    } finally {
      quiet.mockRestore();
    }
    const read = (name) => readFileSync(join(state, name), "utf8").trim().split("\n");
    expect(read("failed")).toEqual(["late", "slow", "wrong"].map((f) => `loops/${f}.test.mjs`));
    expect(read("timed-out")).toEqual(["loops/slow.test.mjs"]);
  });
});
