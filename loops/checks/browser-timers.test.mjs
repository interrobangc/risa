// A failed check's word on the machine's browser timers (RISA-6296), its command run on a throwaway
// checkout whose Playwright is a stub that gives the times.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lineWith } from "../test-support/line-with.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { anyTimedOut, sayTimers } from "./browser-timers.ts";

const CLI = new URL("./browser-timers.ts", import.meta.url).pathname;
const TIMED_OUT = "Error: Test timed out in 15000ms.\n";

/** What the command says of a check's OUTPUT in a checkout whose Playwright's launch is LAUNCH (none: no Playwright). */
function say(output, launch) {
  const top = testTempDir("browser-timers-");
  writeFileSync(join(top, "package.json"), "{}");
  writeFileSync(join(top, "out"), output);
  if (launch) {
    const at = join(top, "node_modules/playwright");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "index.js"), `exports.chromium = { launch: async () => { ${launch} } };`);
  }
  const r = runGroup(process.execPath, [CLI, "--out", join(top, "out"), "--top", top], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}
const taking = (frames, timeouts) =>
  `return { newPage: async () => ({ evaluate: async () => (${JSON.stringify({ frames, timeouts })}) }), close: async () => {} };`;

describe("a failed check's browser timers", () => {
  it("are said with both times when slow, and not when fine", () => {
    expect(say(TIMED_OUT, taking(3894, 3493))).toEqual(lineWith("3894 ms", "3493 ms"));
    expect(say(TIMED_OUT, taking(1001, 1016))).toBe("");
  });

  it("aren't measured when no test timed out, or with no Playwright", () => {
    expect(say("AssertionError: expected 1 to be 2\n", taking(3894, 3493))).toBe("");
    expect(say(TIMED_OUT)).toBe("");
  });

  it("are said to be unmeasured, with why, when the browser can't start", () => {
    expect(say(TIMED_OUT, `throw new Error("no browser here");`)).toEqual(lineWith("no browser here"));
  });

  it("are slow from twice the usual, by either measure", () => {
    expect(sayTimers({ frames: 1990, timeouts: 1990 })).toBeNull();
    expect(sayTimers({ frames: 2000, timeouts: 900 })).not.toBeNull();
    expect(sayTimers({ frames: 1000, timeouts: 2000 })).not.toBeNull();
  });

  it("are asked for by a test's, a hook's or a Playwright step's time limit", () => {
    expect(anyTimedOut("Error: Hook timed out in 10000ms.")).toBe(true);
    expect(anyTimedOut("locator.click: Timeout 15000ms exceeded.")).toBe(true);
    expect(anyTimedOut("Test timeout of 30000ms exceeded.")).toBe(true);
    expect(anyTimedOut("the lease wait timed out in 500 ms")).toBe(false);
  });
});
