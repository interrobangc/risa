// The inbox store's reads from a clone the process can't write (RISA-4373): a planner's or a
// Codex session's sandbox may read the store but not write it, and a read still lists. The
// fixture's temp bare repo and clone folders (private-store-fixture.mjs), never ~/.risa.
// Tests ./private-store-read.ts
import { chmodSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { add, FILE, fast, root, store, useStoreFixture } from "../test-support/private-store-fixture.mjs";

useStoreFixture();

/** Sets every folder under DIR (DIR too) to MODE. */
const chmodDirs = (dir, mode) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) chmodDirs(p, mode);
  }
  chmodSync(dir, mode);
};

describe("a read from a clone it can't write", () => {
  it("still reads the files", () => {
    const s = store("ro");
    s.writeFiles([FILE], () => ({ [FILE]: add("one")(null) }), "seed", fast);
    const clones = join(root, "clones-ro");
    chmodDirs(clones, 0o555);
    try {
      expect(store("ro").readMany([FILE])).toEqual({ [FILE]: add("one")(null) });
    } finally {
      chmodDirs(clones, 0o755);
    }
  });
});
