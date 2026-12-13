// What `risa status-watch` starts (test-support/arms-logic-record.ts's harness: each case in a temp project
// of its own, every program it starts a stub, run through both doors). Tests ./arms.ts through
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
    // A failed poll is retried at the next frame.
    name: "the status script failing",
    want: { code: 0, started: [POLL, POLL] },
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

describe("what status-watch starts", () => {
  it(
    "each case starts what it should, the same through both doors",
    async () => {
      await runCases("status-watch", STATUS_WATCH);
    },
    scaledWait(120_000),
  );
});
