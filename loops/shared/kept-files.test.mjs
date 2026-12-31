// What a long-lived process keeps of the files it reads again and again (RISA-6106): a stale answer would
// publish an old state for as long as the process lives.
import { renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { keptFolder } from "./kept-files.ts";

const LONG_AGO = 1_700_000_000;
/** @type {string} */ let dir;
/** @type {string[]} */ let opened;
/** @type {import("./kept-files.ts").KeptFolder<{ of: string }>} */ let kept;
beforeEach(() => {
  dir = testTempDir("kept-files-");
  opened = [];
  kept = keptFolder();
});

/** Writes FILE, last changed AT (s). */
const put = (/** @type {string} */ file, at = LONG_AGO, text = "x") => {
  writeFileSync(join(dir, file), text);
  utimesSync(join(dir, file), at, at);
};
/** A look at FILES; the values it gives. */
const look = (/** @type {string[]} */ ...files) =>
  kept(dir, files, (file) => {
    opened.push(file);
    return { of: `${file}, read ${opened.length}` };
  }).map((v) => v?.of);

it("opens a file again only once it changed, by a write in place or a rename", () => {
  put("a");
  put("b");
  expect(look("a", "b")).toEqual(["a, read 1", "b, read 2"]);
  expect(look("b", "a")).toEqual(["b, read 2", "a, read 1"]);
  put("a", LONG_AGO + 1);
  expect(look("a", "b")).toEqual(["a, read 3", "b, read 2"]);
  // Its length and time are the old one's: only the file itself is another.
  put("new", LONG_AGO);
  renameSync(join(dir, "new"), join(dir, "b"));
  expect(look("b")).toEqual(["b, read 4"]);
});

it("reads one just written each time: a later write could share its stamp", () => {
  put("a", Date.now() / 1000);
  look("a");
  expect(look("a")).toEqual(["a, read 2"]);
});

it("forgets a file that went or wasn't asked for, and asks READ of one it can't look at", () => {
  put("a");
  look("a");
  rmSync(join(dir, "a"));
  expect(look("a")).toEqual(["a, read 2"]);
  put("a");
  look("a");
  look();
  expect(look("a")).toEqual(["a, read 4"]);
});

it("keeps nothing where READ gives nothing, and lets no caller change what it shares", () => {
  put("a");
  expect(kept(dir, ["a"], () => null)).toEqual([null]);
  look("a");
  const [value] = kept(dir, ["a"], () => null);
  expect(() => Object.assign(/** @type {object} */ (value), { of: "changed" })).toThrow(TypeError);
});
