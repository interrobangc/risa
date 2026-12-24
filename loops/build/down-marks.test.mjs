// The down record, the stay-down mark and a running recover's lock, ./down-marks.ts: what a missing, a broken
// and a written one answer, here and through dispatch's names for them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as dispatch from "../dispatch/marks.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { writeDownRecord, writeStayDown } from "./down-marks.ts";

/** A checkout with the .loops/ FILES, name to text. @param {Record<string, string>} files */
const checkout = (files = {}) => {
  const main = testTempDir("down-marks-");
  mkdirSync(join(main, ".loops"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(main, ".loops", name), text);
  return main;
};
const RECORD = {
  at: "2026-12-24T09:00:00.000Z",
  stacks: ["rye"],
  servers: [],
  testDb: true,
  dispatcher: true,
};

describe("the down record", () => {
  it("is none when there is no file, and none with why when it doesn't read", () => {
    const none = checkout();
    const path = join(none, ".loops/.down.json");
    expect(dispatch.readDownRecord(none)).toEqual({ path, record: null });
    for (const text of ["", "{", "[]", "null", "3"]) {
      const read = dispatch.readDownRecord(checkout({ ".down.json": text }));
      expect([read.record, typeof read.error], text).toEqual([null, "string"]);
    }
  });

  it("reads as it was written, by this release or as an older one left it", () => {
    const main = checkout();
    writeDownRecord(join(main, ".loops/.down.json"), RECORD);
    expect(dispatch.readDownRecord(main).record).toEqual(RECORD);
    const older = checkout({ ".down.json": JSON.stringify(RECORD, null, 2) });
    expect(dispatch.readDownRecord(older).record).toEqual(RECORD);
  });
});

describe("the stay-down mark", () => {
  it("counts as there even when it doesn't read, and says why it didn't", () => {
    /** @type {string[]} */
    const said = [];
    const read = (/** @type {string} */ main) => [
      dispatch.stayDownMark(main),
      dispatch.readStayDown(main, (file) => said.push(file)),
    ];
    expect(read(checkout())).toEqual([false, null]);
    expect(said).toEqual([]);
    const broken = checkout({ ".stay-down.json": "{" });
    expect(read(broken)).toEqual([true, null]);
    expect(said).toEqual([join(broken, ".loops/.stay-down.json")]);
    expect(read(checkout({ ".stay-down.json": "[]" }))).toEqual([true, null]);
  });

  it("reads back when and why", () => {
    const main = checkout();
    writeStayDown(join(main, ".loops/.stay-down.json"), "a new disk", "2026-12-24T09:00:00.000Z");
    expect(dispatch.readStayDown(main)).toEqual({ at: "2026-12-24T09:00:00.000Z", why: "a new disk" });
  });
});

describe("a running recover", () => {
  it("runs while the pid its lock holds is alive, and not with no lock or no pid in it", () => {
    const lock = (/** @type {string} */ text) =>
      dispatch.readRecoverLock(checkout({ ".recover.lock": text }));
    expect(dispatch.readRecoverLock(checkout())).toEqual({ running: false, pid: null });
    expect(lock(`${process.pid}\n`)).toEqual({ running: true, pid: process.pid });
    expect(lock("999999\n")).toEqual({ running: false, pid: 999999 });
    expect(lock("")).toEqual({ running: false, pid: null });
    expect(lock("no pid")).toEqual({ running: false, pid: null });
  });
});
