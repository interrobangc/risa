// The ship's stamp (fleet-state-2-2): the release commit writes the version it ships into
// each FIRST_<NAME>_RELEASE constant of the clear module (loops/store/db-clear.ts) still "unreleased".
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { Refusal, STAMPED, firstReleasesAbove, requireFirstReleases, stampFirstReleases } from "./ship.ts";

const VERSION = /^\d+\.\d+\.\d+$/;
const CONSTANT = /^export const FIRST_[A-Z0-9_]+_RELEASE = "([^"]*)";$/gm;

describe("stampFirstReleases", () => {
  it("writes the version into an unreleased constant, no other byte changed", () => {
    const text =
      '// a sample module\nexport const FIRST_SAMPLE_RELEASE = "unreleased";\nconst other = "unreleased";\n';
    expect(stampFirstReleases(text, "1.2.3")).toBe(
      '// a sample module\nexport const FIRST_SAMPLE_RELEASE = "1.2.3";\nconst other = "unreleased";\n',
    );
  });

  it("stamps every unreleased constant and leaves one holding a version", () => {
    const text =
      'export const FIRST_ONE_RELEASE = "unreleased";\n' +
      'export const FIRST_TWO_RELEASE = "0.7.0";\n' +
      'export const FIRST_THREE_RELEASE = "unreleased";\n';
    expect(stampFirstReleases(text, "1.2.3")).toBe(
      'export const FIRST_ONE_RELEASE = "1.2.3";\n' +
        'export const FIRST_TWO_RELEASE = "0.7.0";\n' +
        'export const FIRST_THREE_RELEASE = "1.2.3";\n',
    );
  });

  it("returns text with no unreleased constant as it is", () => {
    const held = 'export const FIRST_SAMPLE_RELEASE = "0.7.0";\n';
    expect(stampFirstReleases(held, "1.2.3")).toBe(held);
    const none = "export const SAMPLE = 1;\n";
    expect(stampFirstReleases(none, "1.2.3")).toBe(none);
  });

  it("leaves the real clear module with every first-release constant a version", () => {
    const real = readFileSync(new URL(`../${STAMPED}`, import.meta.url), "utf8");
    const values = [...stampFirstReleases(real, "1.2.3").matchAll(CONSTANT)].map((m) => m[1]);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(v).toMatch(VERSION);
  });
});

describe("firstReleasesAbove (RISA-1475)", () => {
  const text = (/** @type {string} */ v) =>
    `// a sample module\nexport const FIRST_SAMPLE_RELEASE = "${v}";\nconst other = "9.9.9";\n`;

  it("names a constant above the version shipping", () => {
    expect(firstReleasesAbove(text("0.7.0"), "0.6.9")).toEqual(['FIRST_SAMPLE_RELEASE = "0.7.0"']);
  });

  it("returns nothing for one below, equal to or still unreleased", () => {
    expect(firstReleasesAbove(text("0.6.1"), "0.6.9")).toEqual([]);
    expect(firstReleasesAbove(text("0.6.9"), "0.6.9")).toEqual([]);
    expect(firstReleasesAbove(text("unreleased"), "0.6.9")).toEqual([]);
  });

  it("the ship step refuses on such text, naming the constant and its version", () => {
    expect(() => requireFirstReleases(text("0.7.0"), "0.6.9")).toThrow(Refusal);
    expect(() => requireFirstReleases(text("0.7.0"), "0.6.9")).toThrow(
      /FIRST_SAMPLE_RELEASE = "0\.7\.0".*0\.6\.9/,
    );
    expect(() =>
      requireFirstReleases(stampFirstReleases(text("unreleased"), "0.6.9"), "0.6.9"),
    ).not.toThrow();
  });
});
