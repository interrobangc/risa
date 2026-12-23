// Whether what a slice left running is at work, and which commands only wait (idle-command.ts).
import { describe, expect, it } from "vitest";
import { isKnownWait, parseCpuTime, readIdle } from "./idle-command.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const M = 60_000;
const at = (min) => new Date(NOW - min * M).toISOString();
/** The processes: pnpm at 70 with COMMAND under it at 71. */
const table = (command) =>
  new Map([
    [70, { ppid: 1, seconds: 0.1, command: "pnpm exec prettier --write" }],
    [71, { ppid: 70, seconds: 0.2, command }],
  ]);

describe("the background commands of a slice whose turn has ended (RISA-4641)", () => {
  it("knows a wait, a watch's under its command line of today and of older releases, and keeps no baseline of one", () => {
    const loops = "/fixture/releases/v1.0.0/loops";
    for (const command of [
      `node ${loops}/dispatch/job.ts wait topic-4-x`,
      `node ${loops}/jobs/job.ts wait topic-4-x`,
      `node ${loops}/commands/job-front.ts wait topic-4-x`,
      `node ${loops}/jobs/job.ts poll --at x`,
      `node ${loops}/asks/message.ts messages --wait --main /fixture`,
      `node ${loops}/commands/message-front.ts messages --wait --main /fixture`,
      `node ${loops}/asks/ask.ts ask --wait a1`,
      `node ${loops}/asks/ask.ts asks --watch`,
      `node ${loops}/commands/ask-front.ts ask --wait a1`,
      `node ${loops}/commands/ask-front.ts asks --watch`,
      `node ${loops}/sessions/watch.ts topic --wait`,
      `node ${loops}/commands/watch-front.ts topic --wait`,
      `node ${loops}/sessions/wait-any.ts --main /fixture`,
      "node /fixture/releases/v1.0.0/ci/ci.mjs run unit --wait",
      "gh run watch 12",
      `bash ${loops}/lease.sh wait check`,
      `bash ${loops}/check-run.sh slice`,
    ]) {
      expect(isKnownWait(command), command).toBe(true);
      expect(
        readIdle({ roots: [70], table: table(command), prev: null, from: 0, now: NOW }),
        command,
      ).toBeNull();
    }
    // Words quoted in another command are no wait.
    expect(isKnownWait(`grep -r "node ${loops}/dispatch/job.ts wait" .`)).toBe(false);
    for (const file of ["commands/message-front.ts", "asks/message.ts"])
      expect(isKnownWait(`grep -r "node ${loops}/${file} messages --wait" .`), file).toBe(false);
    expect(isKnownWait(`node ${loops}/commands/message-front.ts messages --json`)).toBe(false);
    expect(isKnownWait(`node ${loops}/commands/ask-front.ts asks --relay`)).toBe(false);
    expect(isKnownWait(`grep -r "node ${loops}/commands/ask-front.ts ask --wait" .`)).toBe(false);
  });

  it("a baseline from before the turn's end or a sleep counts for nothing", () => {
    const prev = { at: at(30), cpu: { 70: 0.1, 71: 0.2 } };
    const read = { roots: [70], table: table("cat"), prev, now: NOW };
    expect(readIdle({ ...read, from: NOW - 40 * M })).toEqual(prev);
    expect(readIdle({ ...read, from: NOW - 10 * M })?.at).toBe(at(0));
  });

  it("reads ps's times, with days, hours and hundredths", () => {
    expect(["0:00.32", "64:16", "01:02:03", "1-00:00:01"].map(parseCpuTime)).toEqual([
      0.32, 3856, 3723, 86401,
    ]);
  });
});
