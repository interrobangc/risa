// The simulators up on a machine, as tidy reads them from the process table (RISA-6174).
import { expect, it } from "vitest";
import { collectSimulators } from "./tidy-simulators.ts";

const LAMP = "8FA199C1-600B-4E13-81D7-2F6678E65FE8";
const DESK = "1C1D48CA-918C-435C-837F-DA95F1563227";
const devices = "/Users/ada/Library/Developer/CoreSimulator/Devices";
const launchd = (/** @type {string} */ id) =>
  `launchd_sim ${devices}/${id}/data/var/run/launchd_bootstrap.plist`;
/** A table of the commands ARGS, by pid. */
const table = (/** @type {Record<number, string>} */ args) =>
  new Map(Object.entries(args).map(([pid, a]) => [Number(pid), { ppid: 1, args: a }]));
/** The pids of the sessions among ARGS. */
const sessionsIn = (/** @type {Record<number, string>} */ args) =>
  Object.keys(args)
    .map(Number)
    .filter((pid) => args[pid]?.startsWith("claude"));
/** What tidy finds when each pid began at STARTS; null: the sessions' can't be read. */
const found = (
  /** @type {Record<number, string>} */ args,
  /** @type {Record<number, number>} */ starts,
  sessionsRead = true,
) =>
  collectSimulators(table(args), () => sessionsIn(args), {
    exact: (pid) => starts[pid] ?? null,
    all: (pids) => (sessionsRead ? new Map(pids.map((p) => [p, { startedMs: starts[p] ?? 0 }])) : null),
  });

it("tells one that every session began after from one a session may have booted", () => {
  const args = { 10: launchd(LAMP), 11: launchd(DESK), 20: "claude --resume garden", 21: "claude" };
  expect(found(args, { 10: 100, 11: 300, 20: 200, 21: 400 })).toEqual([
    { device: LAMP, bootedMs: 100, outlived: true },
    { device: DESK, bootedMs: 300, outlived: false },
  ]);
});

it("counts one as outliving no session where they can't be read, and leaves out one that ended meanwhile", () => {
  const args = { 10: launchd(LAMP), 11: launchd(DESK), 20: "claude" };
  expect(found(args, { 10: 100, 20: 200 }, false)).toEqual([
    { device: LAMP, bootedMs: 100, outlived: false },
  ]);
});

it("takes no other process for one, and then reads no session", () => {
  const args = {
    10: `tail -f ${devices}/${LAMP}/data/system.log`,
    11: `grep launchd_sim ${devices}/${LAMP}/x`,
    20: "claude",
  };
  const read = () => {
    throw new Error("nothing more is read");
  };
  expect(collectSimulators(table(args), read, { exact: read, all: read })).toEqual([]);
});
