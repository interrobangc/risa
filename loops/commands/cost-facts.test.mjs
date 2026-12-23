// What the cost command hands to usage (cost-facts.ts): whether a name is a topic, by its prd branch, else
// the backlog's registry, and the role a first prompt opens with. The registries are made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { costFacts, isTopic } from "./cost-facts.ts";

describe("costFacts", () => {
  const REGISTRY = (topics) => `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
${topics.map((t) => `| \`${t}\` | — | — | — | notes |`).join("\n")}

## Items
`;
  const checkout = (rows, branch = "") => {
    const main = testTempDir("cost-facts-");
    mkdirSync(join(main, "plans"));
    if (rows.length) writeFileSync(join(main, "plans/backlog.md"), REGISTRY(rows));
    if (branch) {
      const git = (...a) => expect(runGroup("git", ["-C", main, ...a], { encoding: "utf8" }).status).toBe(0);
      git("init", "-q", "-b", "main");
      git(
        "-c",
        "user.email=t@example.com",
        "-c",
        "user.name=T",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
      git("branch", branch);
    }
    return main;
  };

  it.each([
    ["a registry row", ["a", "plan-a"], "", true],
    ["a prd/plan-a branch", [], "prd/plan-a", true],
    ["neither", ["a"], "", false],
    ["no backlog to read", [], "", false],
  ])("with %s, whether plan-a is a topic", (_, rows, branch, is) => {
    expect(costFacts(checkout(rows, branch)).isTopic("plan-a")).toBe(is);
  });

  it("reads the registry once, on the first name with no prd branch", () => {
    const main = checkout(["keep"]);
    const facts = costFacts(main);
    expect(facts.isTopic("keep")).toBe(true);
    writeFileSync(join(main, "plans/backlog.md"), REGISTRY(["gone"]));
    expect([facts.isTopic("keep"), facts.isTopic("gone")]).toEqual([true, false]);
    expect(isTopic(main, "gone")).toBe(true);
  });

  it("tells a builder's first prompt, and not one that only speaks of a builder", () => {
    const { roleOf } = costFacts(checkout([]));
    expect(roleOf('You are the builder for "demo": one session builds it.')).toBe("builder");
    expect(roleOf('Read this: You are the builder for "demo".')).toBeNull();
  });
});
