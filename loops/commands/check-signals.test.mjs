// The command that reports a check's signals (./check-signals.ts): from a log on disk, with a stub in
// the report's place, then by its path, as check-run.sh runs it.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { reportSignals } from "./check-signals.ts";

const SCRIPT = join(import.meta.dirname, "check-signals.ts");
const MINE = { start: "2026-11-25T10:00:00Z", checkout: "garden-2" };
const OTHER = { start: "2026-11-25T10:01:00Z", checkout: "garden-3" };

/** An eighteen-field line of a check started at START in CHECKOUT. */
const line = ({ start, checkout }, { exit = 0, flaky = "", breach = "" } = {}) =>
  [start, checkout, "slice/garden/2", "quick", "why", 100, "1.0", "1.0", exit, "", "", "0"]
    .concat(["", "", flaky, breach, "", "unit:60"])
    .join("\t");

const logOf = (/** @type {string[]} */ ...lines) => {
  const file = join(testTempDir("check-signals-"), "check.log");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
};
const as = ({ start, checkout }) => ["--start", start, "--checkout", checkout];

/** The signals reported for ARGS, by source and key. */
const reported = async (/** @type {string[]} */ args, env = {}) => {
  /** @type {string[]} */ const keys = [];
  await reportSignals(args, env, ({ source, key }) => {
    keys.push(`${source} ${key}`);
    return { outcome: "sent" };
  });
  return keys;
};

describe("a check's signals", () => {
  const twoRuns = () =>
    logOf(
      line(MINE, { flaky: "loops/a.test.mjs,loops/b.test.mjs" }),
      line(OTHER, { exit: 124, breach: "budget" }),
    );

  it("reports a flake and a limit from the check's own line, not a later one's", async () => {
    const log = twoRuns();
    expect(await reported(["--log", log, ...as(MINE)])).toEqual([
      "check flake:loops/a.test.mjs",
      "check flake:loops/b.test.mjs",
    ]);
    expect(await reported(["--log", log, ...as(OTHER)])).toEqual(["check check-limit:quick"]);
  });

  it("judges the log's last line with no identity, and reads RISA_CHECK_LOG with no --log", async () => {
    const log = twoRuns();
    expect(await reported([], { RISA_CHECK_LOG: log })).toEqual(["check check-limit:quick"]);
  });

  it("reports nothing for an identity matching no line, a missing log or none named", async () => {
    const log = twoRuns();
    expect(await reported(["--log", log, ...as({ ...MINE, start: OTHER.start })])).toEqual([]);
    expect(await reported(["--log", `${log}.gone`])).toEqual([]);
    expect(await reported([])).toEqual([]);
  });

  it("says which signal's report was refused, and goes on to the next", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const refuse = ({ key }) => ({ outcome: key.includes("/a.") ? "refused" : "sent" });
    await reportSignals(["--log", twoRuns(), ...as(MINE)], {}, refuse);
    const lines = said.mock.calls.flat();
    said.mockRestore();
    expect(lines).toEqual(["check-signals: flake:loops/a.test.mjs wasn't reported: refused, logged"]);
  });

  it("by its path, exits 0: silent with signals off or no log, one line for a log that can't be read", () => {
    const log = twoRuns();
    const run = (/** @type {string} */ file) => {
      const r = runGroup(process.execPath, [SCRIPT, "--log", file, ...as(OTHER)], {
        encoding: "utf8",
        env: { ...process.env, RISA_SIGNAL: "off" },
      });
      return { status: r.status, out: r.stdout + r.stderr };
    };
    expect(run(log)).toEqual({ status: 0, out: "" });
    expect(run(`${log}.gone`)).toEqual({ status: 0, out: "" });
    // A folder in the log's place: reading it throws.
    const folder = testTempDir("check-signals-folder-");
    expect(existsSync(folder)).toBe(true);
    expect(run(folder)).toEqual({
      status: 0,
      out: expect.stringMatching(/^check-signals: the check's signals weren't reported: EISDIR.*\n$/),
    });
  });
});
