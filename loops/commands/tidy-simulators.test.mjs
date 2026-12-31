// The simulators up on a machine, as tidy reads them from the process table (RISA-6174).
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { collectSimulators } from "./tidy-simulators.ts";
import { livePids } from "./tidy-read.ts";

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
/** What is found when each pid began at STARTS: a simulator with none can't be read, and its process is GONE or not. */
const found = (
  /** @type {Record<number, string>} */ args,
  /** @type {Record<number, number>} */ starts,
  {
    gone = true,
    sessions = sessionsIn(args),
    read = true,
  } = /** @type {{ gone?: boolean, sessions?: number[] | null, read?: boolean }} */ ({}),
) =>
  collectSimulators(table(args), () => sessions, {
    exact: (pid) => starts[pid] ?? null,
    gone: () => gone,
    all: (pids) => (read ? new Map(pids.map((p) => [p, { startedMs: starts[p] ?? 0 }])) : null),
  });

it("tells one that every session began after from one a session may have booted", () => {
  const args = { 10: launchd(LAMP), 11: launchd(DESK), 20: "claude --resume garden", 21: "claude" };
  expect(found(args, { 10: 100, 11: 300, 20: 200, 21: 400 })).toEqual({
    up: [
      { device: LAMP, bootedMs: 100, outlived: true },
      { device: DESK, bootedMs: 300, outlived: false },
    ],
    unread: [],
  });
});

it.each([{ read: false }, { sessions: null }])(
  "counts one as older than no session where they can't be known, and says so: %j",
  (how) => {
    const { up, unread } = found({ 10: launchd(LAMP), 20: "claude" }, { 10: 100, 20: 200 }, how);
    expect(up).toEqual([{ device: LAMP, bootedMs: 100, outlived: false }]);
    expect(unread).toHaveLength(1);
  },
);

it("leaves out one that ended meanwhile, and says it of one whose start can't be read", () => {
  const args = { 11: launchd(DESK) };
  expect(found(args, {})).toEqual({ up: [], unread: [] });
  expect(found(args, {}, { gone: false }).unread.map((u) => u.what)).toEqual([DESK]);
  expect(collectSimulators(null, () => []).unread).toHaveLength(1);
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
  const none = collectSimulators(table(args), read, { exact: read, gone: read, all: read });
  expect(none).toEqual({ up: [], unread: [] });
});

it("knows a Codex session by its record, its process telling nothing, and no dead or ended one", () => {
  const running = { state: /** @type {const} */ ("running"), proc: { startedMs: Date.now() - 1000 } };
  const record = (/** @type {number} */ pid, more = {}) =>
    /** @type {any} */ ({ pid, cli: "codex", started: new Date(Date.now() - 1000).toISOString(), ...more });
  const pass = new Map([
    [
      "/lamp",
      new Map([
        ["prd-garden", record(20)],
        ["prd-shed", record(21, { ended: "2026-12-30T00:00:00Z" })],
      ]),
    ],
    ["/desk", new Map([["prd-pantry", record(22)]])],
  ]);
  const probe = (/** @type {number} */ pid) =>
    pid === 22 ? { state: /** @type {const} */ ("gone") } : running;
  expect(livePids({ pass, probe, unread: false }, Date.now())).toEqual([20]);
  expect(livePids({ pass, probe, unread: true }, Date.now())).toBeNull();
});

it("knows no session's pids for sure while one record can't be read", () => {
  const dir = testTempDir("tidy-simulators-");
  writeFileSync(join(dir, "prd-garden.json"), "{");
  const probe = () => ({ state: /** @type {const} */ ("gone") });
  expect(livePids({ pass: new Map([[dir, new Map()]]), probe, unread: false }, Date.now())).toBeNull();
});

it("knows none for sure once a folder read before can't be read any more, and says so (RISA-6198)", () => {
  // Nothing can look at it, root neither: a link to itself.
  const dir = join(testTempDir("tidy-simulators-"), "sessions");
  symlinkSync(dir, dir);
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = () => ({ state: /** @type {const} */ ("gone") });
  try {
    expect(livePids({ pass: new Map([[dir, new Map()]]), probe, unread: false }, Date.now())).toBeNull();
    expect(said.mock.calls.flat().join()).toContain(dir);
  } finally {
    said.mockRestore();
  }
});
