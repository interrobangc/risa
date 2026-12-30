// A release's session scripts are found in either layout (RISA-2085).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { modelByWords, releaseAsk, releaseCommand, releaseScript, scriptLoops } from "./release-script.ts";

/** A loops folder holding FILES (paths from it). @param {string[]} files */
const loopsWith = (...files) => {
  const dir = testTempDir("risa-release-script-");
  mkdirSync(join(dir, "sessions"));
  mkdirSync(join(dir, "commands"));
  mkdirSync(join(dir, "asks"));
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

describe("releaseCommand", () => {
  it.each([
    ["the commands/ one when it exists", ["commands/tidy-cli.mjs"], "commands/tidy-cli.mjs"],
    ["the flat one in an older release", ["tidy-cli.mjs"], "tidy-cli.mjs"],
    ["the flat one when neither exists", [], "tidy-cli.mjs"],
  ])("gives %s", (_, files, expected) => {
    const dir = loopsWith(...files);
    expect(releaseCommand(dir, "tidy-cli.mjs")).toBe(join(dir, expected));
  });

  it.each([
    ["the commands/ .ts one", ["commands/tidy-cli.ts"], "commands/tidy-cli.ts"],
    ["the commands/ .mjs one in an older release", ["commands/tidy-cli.mjs"], "commands/tidy-cli.mjs"],
    ["the flat .mjs one in a still older release", ["tidy-cli.mjs"], "tidy-cli.mjs"],
  ])("gives %s for a .ts name", (_, files, expected) => {
    const dir = loopsWith(...files);
    expect(releaseCommand(dir, "tidy-cli.ts")).toBe(join(dir, expected));
  });
});

describe("releaseAsk", () => {
  it.each([
    ["this release's front", ["commands/ask-front.ts", "asks/ask.ts"], "commands/ask-front.ts"],
    ["the asks/ one in an older release", ["asks/ask.ts", "ask.mjs"], "asks/ask.ts"],
    ["the flat one in a still older release", ["ask.mjs"], "ask.mjs"],
  ])("gives %s", (_, files, expected) => {
    const dir = loopsWith(...files);
    expect(releaseAsk(dir)).toBe(join(dir, expected));
  });
});

describe("modelByWords", () => {
  it("names who chose the model to this release's wrapper, and nothing to an older one, which refuses the option", () => {
    const own = fileURLToPath(new URL("./session.sh", import.meta.url));
    expect(modelByWords(own, "asked").trim().split(" ")).toEqual(["--model-by", "asked"]);
    expect(modelByWords(own, undefined)).toBe("");
    expect(modelByWords(join(loopsWith("sessions/session.sh"), "sessions/session.sh"), "asked")).toBe("");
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
