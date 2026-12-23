// A program that sends, picks up or tells a message on a config that doesn't load: one line named
// for the program, and exit 2, before it does anything (message-send.ts, config-or-exit.ts).
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const PROGRAMS = [
  "../asks/job-lost.ts",
  "../asks/message.ts",
  "../asks/report.ts",
  "../asks/signal.ts",
  "../asks/wait-tell.ts",
  "./message-pickup.ts",
  "./start-read.ts",
  "../landing/land-retry.ts",
  "../landing/land-start.ts",
  "../landing/machine-move.ts",
  "../sessions/wait-any.ts",
];

/** PROGRAM run with no arguments in an empty folder, its home there too, on a config that isn't JSON. */
const runBroken = (/** @type {string} */ program) => {
  const cwd = testTempDir("broken-config-");
  const config = join(cwd, "risa.json");
  writeFileSync(config, "not a config");
  const env = { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, RISA_CONFIG: config, RISA_HUB_URL: "" };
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
