// A stack slot's lease, ./slots.ts: one exclusive folder, shared with an older release's shell, and what a
// half-made one answers its readers.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { leaseSlot, releaseSlot, slotLeases, slotNames, slotOf, slotTaken } from "./slots.ts";

const fresh = () => testTempDir("slots-");
/** Slot N as it is left on disk, its name file TEXT; none with null. @param {string} loops @param {string} n @param {string | null} text */
const laid = (loops, n, text) => {
  mkdirSync(join(loops, ".slots", n), { recursive: true });
  if (text !== null) writeFileSync(join(loops, ".slots", n, "name"), text);
};
/** An older release's `lease_slot`, as its shell takes it. @param {string} loops @param {string} n @param {string} name */
const oldLease = (loops, n, name) =>
  runGroup(
    "bash",
    ["-c", 'mkdir -p "$1/.slots"; mkdir "$1/.slots/$2" 2>/dev/null || exit 1; echo "$3" > "$1/.slots/$2/name"', "_", loops, n, name], // prettier-ignore
    { encoding: "utf8" },
  ).status;

describe("a stack slot's lease", () => {
  it("is taken once, read by its holder, and released with every other its holder has", () => {
    const loops = fresh();
    expect(slotOf(loops, "rye")).toBeNull();
    expect(leaseSlot(loops, "3", "rye")).toBe(true);
    expect(leaseSlot(loops, "3", "oat")).toBe(false);
    expect(leaseSlot(loops, "5", "rye")).toBe(true);
    expect(leaseSlot(loops, "7", "oat")).toBe(true);
    expect(slotNames(loops)).toEqual(new Set(["rye", "oat"]));
    releaseSlot(loops, "rye");
    expect(slotLeases(loops)).toEqual([{ slot: "7", dir: join(loops, ".slots/7"), name: "oat" }]);
    expect(leaseSlot(loops, "3", "oat")).toBe(true);
  });

  it("is taken by whatever has its folder's name: a lease, one cut off before its name, a stray file", () => {
    const loops = fresh();
    expect(slotTaken(loops, "1")).toBe(false);
    leaseSlot(loops, "1", "rye");
    mkdirSync(join(loops, ".slots/2"));
    writeFileSync(join(loops, ".slots/3"), "");
    expect(["1", "2", "3", "4"].map((n) => slotTaken(loops, n))).toEqual([true, true, true, false]);
    // The stray file holds no lease, and none can be taken under its name.
    expect(slotLeases(loops).map((l) => l.slot)).toEqual(["1", "2"]);
    expect(leaseSlot(loops, "3", "oat")).toBe(false);
  });

  it("is the same lock an older release's shell takes, either first", () => {
    const loops = fresh();
    expect(oldLease(loops, "1", "rye")).toBe(0);
    expect(leaseSlot(loops, "1", "oat")).toBe(false);
    expect(slotOf(loops, "rye")).toBe(join(loops, ".slots/1"));
    expect(leaseSlot(loops, "2", "oat")).toBe(true);
    expect(oldLease(loops, "2", "rye")).toBe(1);
    expect(readFileSync(join(loops, ".slots/2/name"), "utf8")).toBe("oat\n");
  });

  it("with no name is held by nobody and stays held; with a stray file beside it, the file is no slot", () => {
    const loops = fresh();
    laid(loops, "1", null);
    laid(loops, "2", "");
    laid(loops, "3", "rye\n");
    writeFileSync(join(loops, ".slots", ".DS_Store"), "x");
    /** @type {string[]} */
    const unread = [];
    expect(slotLeases(loops, (slot) => unread.push(slot)).map((l) => [l.slot, l.name])).toEqual([
      ["1", null],
      ["2", ""],
      ["3", "rye"],
    ]);
    expect(unread).toEqual([]);
    releaseSlot(loops, "rye");
    expect(leaseSlot(loops, "1", "oat")).toBe(false);
    expect(leaseSlot(loops, "3", "oat")).toBe(true);
  });

  it("whose name can't be read is told, and holds nothing by name", () => {
    const loops = fresh();
    mkdirSync(join(loops, ".slots/4/name"), { recursive: true });
    /** @type {string[]} */
    const unread = [];
    expect(slotNames(loops, (slot) => unread.push(slot))).toEqual(new Set());
    expect(unread).toEqual(["4"]);
  });

  it("that can't be taken for another reason than being held is a failure, never a no", () => {
    const loops = fresh();
    writeFileSync(join(loops, ".slots"), "a file where the folder goes");
    expect(() => leaseSlot(loops, "1", "rye")).toThrow();
    expect(() => slotLeases(loops)).toThrow();
  });
});
