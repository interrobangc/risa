// Which PR types ask Codex (codex-types.ts, RISA-4567) and the key in both configs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configProblems } from "../config/config.ts";
import { machineProblems } from "../config/machine.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { codexAsked } from "./codex-types.ts";

const project = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const set = (hotfix) => ({ codexReview: { hotfix } });

describe("codexAsked", () => {
  it.each(["topic", "fixTopic", "hotfix"])("%s is on with nothing set", (type) => {
    expect(codexAsked(type, {}, null).on).toBe(true);
  });

  it("the project's flag wins over the machine's, type by type", () => {
    expect(codexAsked("hotfix", set(true), set(false)).on).toBe(true);
    expect(codexAsked("hotfix", set(false), set(true)).on).toBe(false);
    expect(codexAsked("hotfix", {}, set(false)).on).toBe(false);
    expect(codexAsked("topic", set(false), { codexReview: { topic: false } }).on).toBe(false);
  });
});

describe("the codexReview key", () => {
  it("is checked in the project's config", () => {
    expect(configProblems({ ...project, ...set(false) })).toEqual([]);
    expect(configProblems({ ...project, ...set("no") })).toHaveLength(1);
    expect(configProblems({ ...project, codexReview: { slice: true } })).toHaveLength(1);
  });

  it("is checked in the machine's", () => {
    expect(machineProblems({ repos: [], ...set(false) })).toEqual([]);
    expect(machineProblems({ repos: [], ...set("no") })).toHaveLength(1);
    expect(machineProblems({ repos: [], codexReview: { slice: true } })).toHaveLength(1);
  });
});
