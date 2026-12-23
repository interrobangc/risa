// A program that sends, picks up or tells a message on a config that doesn't load: one line named
// for the program, and exit 2, before it does anything (message-send.ts, config-or-exit.ts).
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

/** One program for each module that makes the check: a send's (message-send.ts), the pickup, the wait's tell. */
const PROGRAMS = ["../asks/report.ts", "./message-pickup.ts", "../asks/wait-tell.ts"];

/** PROGRAM run with no arguments in an empty folder, its home there too, on a config that isn't JSON. */
const runBroken = (/** @type {string} */ program) => {
  const cwd = testTempDir("broken-config-");
  const config = join(cwd, "risa.json");
  writeFileSync(config, "not a config");
  const env = childEnv({ HOME: cwd, RISA_CONFIG: config, RISA_HUB_URL: "" });
  const { status, stdout, stderr } = runGroup(
    process.execPath,
    [fileURLToPath(new URL(program, import.meta.url))],
    {
      cwd,
      env,
      encoding: "utf8",
    },
  );
  return { code: status, stdout, lines: String(stderr).trimEnd().split("\n"), config };
};

describe("on a config that doesn't load", () => {
  it.each(PROGRAMS)("%s stops with one line and exit 2", (program) => {
    const { code, stdout, lines, config } = runBroken(program);
    expect(lines).toEqual([expect.stringContaining(`${basename(program, ".ts")}: ${config}: not JSON`)]);
    expect([code, stdout]).toEqual([2, ""]);
  });
});
