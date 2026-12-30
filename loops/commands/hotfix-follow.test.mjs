// A small follow-up's model (hotfix-follow.ts, RISA-5242): the one its topic's builder runs on, read
// from a stand-in registry; any other hotfix keeps its own. Every topic is made up.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { describe as role } from "../roles/door.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { followModel } from "./hotfix-follow.ts";
import { Exit, hotfixOptions } from "./hotfix-options.ts";

const rows = [
  { topic: "garden", flags: ["standing", "builder", "builder-fable"] },
  { topic: "orchard", flags: ["builder"] },
];
/** A backlog whose `prd list --json` prints OUT. */
const registry =
  (out = JSON.stringify(rows), status = 0) =>
  () => ({ status, out });
const main = tempDir("hotfix-follow-");
const env = {
  ...process.env,
  RISA_MACHINE_CONFIG: "/nonexistent/machine.json",
  RISA_SESSIONS_DIR: join(main, "sessions"),
};

afterAll(() => removeTemp(main));

describe("followModel", () => {
  it("is the model the topic's builder runs on: its row's flag, else the usual builder's", () => {
    const flagged = role("prd", { when: "open", flags: rows[0].flags }).model.claude;
    const usual = role("prd", { when: "open" }).model.claude;
    expect(flagged).not.toBe(usual);
    expect(followModel("garden", main, registry(), env)).toBe(flagged);
    expect(followModel("orchard", main, registry(), env)).toBe(usual);
  });

  it("is the model that builder was asked to run on, over its row's", () => {
    mkdirSync(join(main, "sessions"), { recursive: true });
    const file = join(main, "sessions", "prd-garden.json");
    writeFileSync(file, JSON.stringify({ kind: "prd", topic: "garden", model: "sonnet", modelBy: "asked" }));
    try {
      expect(followModel("garden", main, registry(), env)).toBe("sonnet");
    } finally {
      rmSync(file);
    }
  });

  it("refuses when the registry can't be read or doesn't name the topic", () => {
    expect(() => followModel("garden", main, registry("", 1), env)).toThrow(Exit);
    expect(() => followModel("garden", main, registry("not json"), env)).toThrow(Exit);
    expect(() => followModel("meadow", main, registry(), env)).toThrow(Exit);
  });
});

describe("--follows", () => {
  it("names the topic; without it a hotfix with an item follows none", () => {
    expect(hotfixOptions("x", ["--item", "B-1", "--follows", "garden"])).toMatchObject({
      item: "B-1",
      follows: "garden",
      modelGiven: false,
    });
    expect(hotfixOptions("x", ["--follows=garden", "--model", "opus"])).toMatchObject({
      follows: "garden",
      model: "opus",
      modelGiven: true,
    });
    expect(hotfixOptions("x", ["--item", "B-1"]).follows).toBe("");
    expect(() => hotfixOptions("x", ["--follows", "--open"])).toThrow(Exit);
  });
});
