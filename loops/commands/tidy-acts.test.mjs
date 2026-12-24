// What `tidy --yes` does about each finding (./tidy-acts.ts), on temp folders: each kind that is a path's goes,
// the rest go through whoever owns them (tidy-cli.test.mjs, tidy.test.mjs, tidy-releases.test.mjs).
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { act } from "./tidy-acts.ts";

const OLD = new Date(Date.now() - 30 * 86400_000);
/** @typedef {import("../build/door.ts").Finding} Finding */

/** What ACT said, a line each, and how many it says failed. */
const acting = (/** @type {Finding[]} */ safe, /** @type {string} */ main, env = {}) => {
  /** @type {string[]} */ const said = [];
  const log = (/** @type {unknown} */ line) => void said.push(String(line));
  const spies = [vi.spyOn(console, "log").mockImplementation(log), vi.spyOn(console, "error").mockImplementation(log)]; // prettier-ignore
  try {
    return { failed: act(safe, main, [], env), said };
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
};

describe("act", () => {
  /** A file or folder NAME in a temp folder, a month old. */
  const laid = (/** @type {string} */ name, dir = false) => {
    const path = join(testTempDir("tidy-acts-"), name);
    if (dir) mkdirSync(path);
    else writeFileSync(path, "x");
    utimesSync(path, OLD, OLD);
    return path;
  };

  it.each(["slot", "hang-log", "loose", "job"])("removes a %s and says so", (kind) => {
    const path = laid("a", kind === "slot");
    const f =
      kind === "job" ? { kind, target: "j-1", why: "", paths: [path] } : { kind, target: path, why: "" };
    expect(acting([f], "/nowhere")).toEqual({ failed: 0, said: [`removed ${kind} ${f.target}`] });
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a loose file written to since it was read, and is done with one already gone", () => {
    const path = laid("a");
    utimesSync(path, new Date(), new Date());
    const kept = acting([{ kind: "loose", target: path, why: "" }], "/nowhere");
    expect(kept).toEqual({ failed: 0, said: [`kept loose ${path}: written to since it was read`] });
    expect(existsSync(path)).toBe(true);
    const gone = acting([{ kind: "loose", target: `${path}-gone`, why: "" }], "/nowhere");
    expect(gone).toEqual({ failed: 0, said: [`removed loose ${path}-gone (already gone)`] });
  });

  it("keeps a session's temp folder whose name it can't clear, after all the rest", () => {
    const [tmp, slot] = [laid("prd-shelf", true), laid("3", true)];
    const { failed, said } = acting(
      [
        { kind: "session-tmp", target: "prd-shelf", path: tmp, why: "" },
        { kind: "slot", target: slot, why: "" },
      ],
      "/nowhere",
      { RISA_MACHINE_CONFIG: "", HOME: testTempDir("tidy-home-") },
    );
    expect(failed).toBe(0);
    expect(said).toEqual([
      `removed slot ${slot}`,
      "kept session-tmp prd-shelf: a session holds the name again",
    ]);
    expect(existsSync(tmp)).toBe(true);
  });

  it("counts what fails, goes on, and removes nothing of a kind it doesn't know", () => {
    const slot = laid("3", true);
    const { failed, said } = acting(
      [
        { kind: "archive", target: "0 items", why: "", ids: [] },
        { kind: "constructor", target: "x", why: "" },
        { kind: "slot", target: slot, why: "" },
      ],
      "/nowhere",
    );
    expect(failed).toBe(2);
    expect(said).toEqual([
      "couldn't remove 0 items (see above)",
      "tidy: no way to remove constructor x",
      `removed slot ${slot}`,
    ]);
  });
});
