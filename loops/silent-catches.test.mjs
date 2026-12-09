import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url);
const listed = JSON.parse(readFileSync(new URL("loops/silent-catches.json", ROOT), "utf8"));
const paths = Object.keys(listed);

describe("the silent-catch exceptions list", () => {
  it("names only files that exist", () => {
    const missing = paths.filter((path) => !existsSync(fileURLToPath(new URL(path, ROOT))));
    expect(
      missing,
      "a file moved or renamed carries its entry in loops/silent-catches.json to the new path " +
        "at the same count; a file deleted drops its entry, in the same change",
    ).toEqual([]);
  });

  it("counts each file as a positive integer", () => {
    expect(paths.filter((path) => !(Number.isInteger(listed[path]) && listed[path] > 0))).toEqual([]);
  });

  it("keeps its paths sorted", () => {
    expect(paths).toEqual([...paths].sort());
  });
});
