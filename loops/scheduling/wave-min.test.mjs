// The wave minimum and a wave's go (wave-min.ts, RISA-1658) on files: what sets the minimum, and a go given, read
// and spent once. The commands and the tick that use them are loops/dispatch/dispatch.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { DEFAULT_CAPS } from "./caps.ts";
import { readGoes, spendGo, storeWaveMin, waveFiles, waveMinOf, writeGo } from "./wave-min.ts";

const files = () => waveFiles(testTempDir("wave-min-"));
const go = (/** @type {string} */ why) => ({ by: "user", why, at: "2026-12-23T10:00:00Z" });

describe("the wave minimum", () => {
  it("is the stored one, else the environment's, else the default", () => {
    const { waveMin } = files();
    expect(waveMinOf(waveMin, {})).toEqual({ min: DEFAULT_CAPS.fixesMin, from: "default" });
    expect(waveMinOf(waveMin, { RISA_FIXES_MIN: "5" })).toEqual({ min: 5, from: "RISA_FIXES_MIN" });
    storeWaveMin(waveMin, "2");
    expect(waveMinOf(waveMin, { RISA_FIXES_MIN: "5" })).toEqual({ min: 2, from: "dispatch --wave-min" });
    storeWaveMin(waveMin, "default");
    storeWaveMin(waveMin, "default");
    expect(waveMinOf(waveMin, {}).from).toBe("default");
    // A stored value past the bound, or no number, stands for none.
    for (const bad of ["0", "100", "two", ""]) {
      writeFileSync(waveMin, bad);
      expect(waveMinOf(waveMin, { RISA_FIXES_MIN: "0" }), bad).toEqual({
        min: DEFAULT_CAPS.fixesMin,
        from: "default",
      });
    }
  });
});

describe("a wave's go", () => {
  it("is spent once, another topic's left alone", () => {
    const { waveGo } = files();
    expect(readGoes(waveGo)).toEqual({});
    expect(spendGo(waveGo, "fixes-oven")).toBe(false);
    writeGo(waveGo, "fixes-oven", go("the timer"));
    writeGo(waveGo, "fixes-shelf", go("the labels"));
    expect(readGoes(waveGo)).toEqual({ "fixes-oven": go("the timer"), "fixes-shelf": go("the labels") });
    expect(spendGo(waveGo, "fixes-oven")).toBe(true);
    expect(spendGo(waveGo, "fixes-oven")).toBe(false);
    expect(readGoes(waveGo)).toEqual({ "fixes-shelf": go("the labels") });
  });

  it("is replaced by a newer one", () => {
    const { waveGo } = files();
    writeGo(waveGo, "fixes-oven", go("the timer"));
    writeGo(waveGo, "fixes-oven", go("the door"));
    expect(readGoes(waveGo)).toEqual({ "fixes-oven": go("the door") });
  });

  it("is none when its file is half written or names no one", () => {
    const { waveGo } = files();
    mkdirSync(waveGo);
    writeFileSync(join(waveGo, "fixes-a.json"), '{"by":"us');
    writeFileSync(join(waveGo, "fixes-b.json"), '{"why":"x"}');
    writeFileSync(join(waveGo, "fixes-c.txt"), JSON.stringify(go("x")));
    expect(readGoes(waveGo)).toEqual({});
  });
});
