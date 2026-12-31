// The record's reader: the state of a live record whose runner is gone, which files are records,
// and the door loading as sessions/context.ts loads it.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keptFolder } from "../shared/kept-files.ts";
import { endRound, startRound } from "../shared/tick-memo.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  RECORD_FORMAT,
  comesBack,
  jobState,
  newRecord,
  readRecord,
  readRecords,
  runnerAlive,
  writeRecord,
} from "./record.ts";
import { readRecords as readIn } from "./reader.ts";

const DOOR = new URL("./door.ts", import.meta.url).pathname;

/** A pid whose process has ended. */
const goneRunner = () => {
  const r = runGroup("node", ["-p", "process.pid"], { encoding: "utf8" });
  return Number(String(r.stdout).trim());
};

/** Writes a running record in DIR whose runner is gone. @param {string} dir @param {string} id */
const cutOff = (dir, id) => {
  const base = { id, label: id, cmd: ["true"], cwd: dir, owner: "loaf", now: new Date() };
  writeRecord(dir, { ...newRecord(base), runnerPid: goneRunner(), runnerCmd: `job.ts supervise ${id}` });
};

/** @param {string} dir @param {string} id */
const stateIn = (dir, id) => {
  const r = readRecord(dir, id);
  return jobState(r, runnerAlive(r));
};

describe("a record whose runner is gone", () => {
  it.each([
    ["0\n", "done"],
    ["3\n", "failed"],
    [null, "lost"],
  ])("with exit file %j reads %s", (exit, state) => {
    const dir = testTempDir("risa-job-record-");
    cutOff(dir, "loaf-1");
    if (exit !== null) writeFileSync(join(dir, "loaf-1.exit"), exit);
    expect(stateIn(dir, "loaf-1")).toBe(state);
  });

  it("comes back when it waited, or asked for one re-arm not yet used; a wait until it is stopped", () => {
    expect(comesBack({ state: "waiting" })).toBe(true);
    expect(comesBack({ state: "running" })).toBe(false);
    expect(comesBack({ state: "running", rearm: true })).toBe(true);
    expect(comesBack({ state: "running", rearm: true, rearmed: true })).toBe(false);
    expect(comesBack({ state: "running", watch: {}, rearmed: true })).toBe(true);
    expect(comesBack({ state: "running", watch: { stopAsked: "x" } })).toBe(false);
  });
});

describe("a new record", () => {
  it("carries its format, and its caller's facts under data alone", () => {
    const dir = testTempDir("risa-job-record-");
    const data = { colour: "blue", state: "folded" };
    const base = { id: "loaf-1", label: "loaf", cmd: ["true"], cwd: dir, owner: "loaf", now: new Date() };
    writeRecord(dir, newRecord({ ...base, data }));
    const r = readRecord(dir, "loaf-1");
    expect(r).toMatchObject({ format: RECORD_FORMAT, state: "running", data });
    expect(r).not.toHaveProperty("colour");
  });
});

describe("the folder", () => {
  it("holds a record only where a file's id is its name: a caller's own JSON is none", () => {
    const dir = testTempDir("risa-job-record-");
    cutOff(dir, "loaf-1");
    writeFileSync(join(dir, "loaf-1.result.json"), JSON.stringify({ at: "x", text: "t" }));
    writeFileSync(join(dir, "broken.json"), "{");
    mkdirSync(join(dir, "loaf-1.d"));
    expect(readRecords(dir).map((/** @type {{ id: string }} */ r) => r.id)).toEqual(["loaf-1"]);
  });
});

it("a kept record still ends by its command's exit file, which leaves the record as it was (RISA-6106)", () => {
  const dir = testTempDir("risa-job-record-");
  const kept = /** @type {import("../shared/kept-files.ts").KeptFolder<any>} */ (keptFolder());
  cutOff(dir, "loaf-1");
  utimesSync(join(dir, "loaf-1.json"), 1_700_000_000, 1_700_000_000);
  const exits = () => readRecords(dir, undefined, kept).map((r) => r.commandExit);
  expect(exits()).toEqual([undefined]);
  writeFileSync(join(dir, "loaf-1.exit"), "3\n");
  expect(exits()).toEqual([3]);
});

it("the state tender's rounds open a record again only once it changed, any other reader each time (RISA-6106)", () => {
  const main = testTempDir("risa-job-rounds-");
  const dir = join(main, ".loops", ".jobs");
  const put = (/** @type {string} */ label, at = 1_700_000_000) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "loaf-1.json"), JSON.stringify({ id: "loaf-1", state: "done", label }));
    utimesSync(join(dir, "loaf-1.json"), at, at);
  };
  const labels = () => readIn({ main }).map((r) => r.label);
  put("rye");
  try {
    startRound();
    expect(labels()).toEqual(["rye"]);
    // The same file, length and time: only a read of it could tell.
    put("bun");
    startRound();
    expect(labels()).toEqual(["rye"]);
    endRound();
    expect(labels()).toEqual(["bun"]);
    startRound();
    put("fig", 1_700_000_001);
    expect(labels()).toEqual(["fig"]);
  } finally {
    endRound();
  }
});

describe("the door", () => {
  it("loads with require(), so nothing it imports awaits at the top", () => {
    const code = `console.log(typeof require(${JSON.stringify(DOOR)}).readRecord)`;
    const r = runGroup("node", ["--input-type=commonjs", "-e", code], { encoding: "utf8" });
    expect(String(r.stderr)).not.toContain("ERR_REQUIRE");
    expect(String(r.stdout).trim()).toBe("function");
  });
});
