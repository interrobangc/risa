// What a landing is of (land-target.ts): a hotfix told by its branch, and whose it is by its
// session's record.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { hotfixOf, hotfixRecord, landTarget } from "./land-target.ts";

const { config } = loadConfig({ path: FIXTURE_CONFIG });

it("a hotfix's branch gives its worktree's name, a topic named like one stays a topic", () => {
  expect(landTarget("hotfix/lamp/on", config)).toEqual({
    ...{ branch: "hotfix/lamp/on", topic: "hotfix-lamp-on", name: "hotfix/lamp/on", hotfix: true },
  });
  expect(landTarget("hotfix-path", config)).toEqual({
    ...{ branch: "prd/hotfix-path", topic: "hotfix-path", name: "hotfix-path", hotfix: false },
  });
  expect(hotfixOf("prd/hotfix-path", config)).toBeNull();
  expect(hotfixOf("hotfix/", config)).toBeNull();
});

it("a hotfix is the user's only when its record says they started it", () => {
  const main = testTempDir("land-target-");
  const sessions = join(main, ".loops/.sessions");
  mkdirSync(sessions, { recursive: true });
  const of = (record) => {
    if (record) writeFileSync(join(sessions, "hotfix-lamp.json"), JSON.stringify(record));
    return hotfixRecord("hotfix-lamp", main, {});
  };
  expect(of(null)).toEqual({ item: "", by: "", users: false, opening: "" });
  expect(of({ by: "user", item: "B-7", opening: "Fix it" })).toEqual({
    item: "B-7",
    by: "user",
    users: true,
    opening: "Fix it",
  });
  expect(of({ item: "B-7" }).users).toBe(false);
  expect(of({ by: "agent" }).users).toBe(false);
});
