// Whether a topic is a builder topic (builder-topic.ts): by its row in the registry, and by
// its plan's shape only when the row can't be read. The registry is the main checkout's file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { builderTopic } from "./builder-topic.ts";

const PARTS = "# Plan: lamp\n\n## Part 1: Lamp\n\nText.\n";
const SLICES = "# Plan: lamp\n\n## Slice 1: Lamp\n\nText.\n";
const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const env = { ...process.env, RISA_CONFIG: FIXTURE_CONFIG };

/** @type {string} */ let main;
const git = (/** @type {string[]} */ ...a) =>
  runGroup("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
    stdio: "pipe",
  });
const registry = (/** @type {string} */ flags) =>
  writeFileSync(
    join(main, config.paths.backlog),
    `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`lamp\` | ${flags} | — | — | — |\n\n## Items\n`,
  );
/** The topic's branch with PLAN on it. */
const branch = (/** @type {string} */ plan) => {
  mkdirSync(join(main, "plans"), { recursive: true });
  writeFileSync(join(main, "plans/lamp-plan.md"), plan);
  git("add", ".");
  git("commit", "-qm", "plan");
  git("branch", "-f", "prd/lamp");
};

beforeEach(() => {
  main = testTempDir("builder-topic-");
  runGroup("git", ["init", "-q", "-b", "main", main]);
  mkdirSync(join(main, config.paths.backlog, ".."), { recursive: true });
});

describe("builderTopic", () => {
  it("goes by the row, whatever the plan's shape", () => {
    registry("builder");
    branch(SLICES);
    expect(builderTopic("lamp", main, { env })).toBe(true);
    registry("—");
    branch(PARTS);
    expect(builderTopic("lamp", main, { env })).toBe(false);
    expect(builderTopic("no-such-row", main, { env })).toBe(false);
  });

  it("goes by the plan when the row can't be read, and says so on stderr", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    branch(PARTS);
    writeFileSync(join(main, config.paths.backlog), "# Backlog\n\n## PRDs\n\n| Torn |\n| --- |\n");
    expect(builderTopic("lamp", main, { env })).toBe(true);
    branch(SLICES);
    expect(builderTopic("lamp", main, { env })).toBe(false);
    expect(said).toHaveBeenCalledTimes(2);
    said.mockRestore();
  });
});
