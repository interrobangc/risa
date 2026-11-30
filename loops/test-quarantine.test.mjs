// The quarantine setup's pure parts: the list as keys, and which test it skips.
import { describe, expect, it } from "vitest";

import { backlogIds } from "./config.mjs";
import { listedTests, skipsTest } from "./test-quarantine.mjs";

const ids = backlogIds();
const list = `# header\n\na/b.test.mjs\tsuite breaks\t${ids.id(1)}\na/c.test.mjs\tother one\t${ids.id(2)}\n`;

describe("the quarantine setup", () => {
  it("lists each entry by file and full name", () => {
    expect([...listedTests(list)]).toEqual(["a/b.test.mjs\tsuite breaks", "a/c.test.mjs\tother one"]);
  });

  it("lists nothing for a missing file or a comments-only one", () => {
    expect(listedTests(null).size).toBe(0);
    expect(listedTests(undefined).size).toBe(0);
    expect(listedTests("# Risa's own known flakes\n").size).toBe(0);
  });

  it("skips a listed test and leaves an unlisted one in the same file", () => {
    const listed = listedTests(list);
    expect(skipsTest(listed, "/repo", "/repo/a/b.test.mjs", "suite breaks")).toBe(true);
    expect(skipsTest(listed, "/repo", "a/b.test.mjs", "suite breaks")).toBe(true);
    expect(skipsTest(listed, "/repo", "/repo/a/b.test.mjs", "suite holds")).toBe(false);
  });

  it("matches the file relative to the root", () => {
    const listed = listedTests(list);
    expect(skipsTest(listed, "/other", "/repo/a/b.test.mjs", "suite breaks")).toBe(false);
    expect(skipsTest(listed, "/repo/a", "/repo/a/b.test.mjs", "suite breaks")).toBe(false);
  });
});
