// A release's session scripts are found in either layout (RISA-2085).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { releaseScript, scriptLoops } from "./release-script.ts";

/** A loops folder holding FILES (paths from it). @param {string[]} files */
const loopsWith = (...files) => {
  const dir = testTempDir("risa-release-script-");
  mkdirSync(join(dir, "sessions"));
  for (const f of files) writeFileSync(join(dir, f), "");
  return dir;
};

describe("releaseScript", () => {
  it.each([
    ["the sessions/ one when it exists", ["sessions/open-session.sh"], "sessions/open-session.sh"],
    ["the flat one in an older release", ["open-session.sh"], "open-session.sh"],
    ["the flat one when neither exists", [], "open-session.sh"],
  ])("gives %s", (_, files, expected) => {
    const dir = loopsWith(...files);
    expect(releaseScript(dir, "open-session.sh")).toBe(join(dir, expected));
  });
});

describe("scriptLoops", () => {
  it.each([
    ["a sessions/ script's loops folder", "/r/loops/sessions/session.sh", "/r/loops"],
    ["a flat script's own folder", "/r/loops/session.sh", "/r/loops"],
  ])("gives %s", (_, script, expected) => {
    expect(scriptLoops(script)).toBe(expected);
  });
});
