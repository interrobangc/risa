// The fixtures' ref reader (git-init.mjs): the files of a git folder, never an answer for a ref it can't find.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { hasRef, refIn } from "./git-init.mjs";
import { hermeticEnv } from "./test-env.mjs";
import { testTempDir } from "./test-temp.mjs";

const SHA = "a".repeat(40);

it("reads a loose ref, a packed one and HEAD, and throws on one that isn't there (RISA-5967)", () => {
  const dir = testTempDir("git-init-");
  mkdirSync(join(dir, "refs/heads"), { recursive: true });
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/dev\n");
  writeFileSync(join(dir, "refs/heads/dev"), `${SHA}\n`);
  writeFileSync(join(dir, "packed-refs"), `${"b".repeat(40)} refs/heads/old\n`);
  expect(["HEAD", "refs/heads/dev", "refs/heads/old"].map((ref) => refIn(dir, ref)[0])).toEqual([
    "a",
    "a",
    "b",
  ]);
  expect(hasRef(dir, "refs/heads/gone")).toBe(false);
  expect(() => refIn(dir, "refs/heads/gone")).toThrow("no refs/heads/gone");
  // A table of refs has no files to miss.
  mkdirSync(join(dir, "reftable"));
  expect(() => hasRef(dir, "refs/heads/gone")).toThrow("table");
});

it("gets repositories that keep refs in files, whatever the machine's default", () => {
  expect(hermeticEnv({ GIT_DEFAULT_REF_FORMAT: "reftable" })).not.toHaveProperty("GIT_DEFAULT_REF_FORMAT");
});
