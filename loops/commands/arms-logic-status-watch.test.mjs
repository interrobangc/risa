// What `risa status-watch` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through the front door, those in BOTH through bin/risa too). Tests ./arms.ts through
// bin/risa and ./cli.ts.
import { describe, it } from "vitest";
import { nvmrc, runCases } from "../test-support/arms-logic-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-logic-record.ts").LogicCase} LogicCase */

const POLL = ["loops/commands/ls.sh", "repo"];

/** @type {LogicCase[]} */
const STATUS_WATCH = [
  { name: "seconds zero", want: { code: 1 }, args: ["status-watch", "0"] },
  { name: "seconds not a number", want: { code: 1 }, args: ["status-watch", "x"] },
  {
    name: "a pipe, then SIGINT",
    want: { code: 0, started: [POLL] },
    args: ["status-watch"],
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "a pipe, then SIGTERM",
    want: { code: 0, started: [POLL] },
    args: ["status-watch", "5"],
    stop: { signal: "SIGTERM", frames: 1 },
  },
  {
    // Ctrl-C reaches the poll too, whose end may be read first: it is no failed poll (RISA-6171).
    name: "a poll ended by SIGINT before the loop is",
    want: { code: 0, started: [POLL], frames: 1 },
    args: ["status-watch", "1"],
    stop: { signal: "SIGINT", frames: 1, pollFirst: true },
  },
  {
    name: "a poll ended by SIGTERM before the loop is",
    want: { code: 0, started: [POLL], frames: 1 },
    args: ["status-watch", "1"],
    stop: { signal: "SIGTERM", frames: 1, pollFirst: true },
  },
  {
    // A failed poll is retried at the next frame.
    name: "the status script failing",
    want: { code: 0, started: [POLL, POLL], frames: 2 },
    args: ["status-watch", "1"],
    env: () => ({ STUB_STATUS: "fail", STUB_STATUS_MAX: "2" }),
    stop: { signal: "SIGINT", frames: 2 },
  },
  {
    name: "an .nvmrc naming another Node",
    want: { code: 0, started: [POLL], first: "v23.1.0" },
    args: ["status-watch"],
    setup: nvmrc("23"),
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: { code: 0, started: [POLL] },
    args: ["status-watch"],
    setup: nvmrc("19"),
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "an .nvmrc naming an old Node",
    want: { code: 0, started: [POLL], first: "v20.1.0" },
    args: ["status-watch"],
    setup: nvmrc("20"),
    stop: { signal: "SIGINT", frames: 1 },
  },
];

/** Run through bin/risa too: the two signals, which it must hand on, and the Node its own start may pick. */
/** @type {[string, ...string[]]} */
const BOTH = ["a pipe, then SIGINT", "a pipe, then SIGTERM", "an .nvmrc naming an old Node"];

describe("what status-watch starts", () => {
  it(
    "each case starts what it should, those in BOTH the same through bin/risa",
    async () => {
      await runCases("status-watch", STATUS_WATCH, BOTH);
    },
    scaledWait(120_000),
  );
});
