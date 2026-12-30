// A fix topic's session (RISA-4689): prompt.sh in a throwaway repo, on a copy of the fixture project's
// config. The fix topics a session files into are the filing skill's (roles/skills.test.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";
import { useCompileCache } from "./test-support/compile-cache.ts";

const compileCache = useCompileCache();

const FIXTURE_DIR = join(FIXTURE_CONFIG, "..");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const PLAN = `# Plan: T

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Slice 1: Stackless

Stack: no · Reads: none · Tests: unit
`;

/**
 * A throwaway repo with the prompt scripts copied in, on the fixture project's config.
 * ROWS: its PRD table's rows, topic → flags.
 * @param {{ rows: Record<string, string> }} opts
 */
function project({ rows }) {
  const root = realpathSync(testTempDir("fix-topics-prompt-"));
  const config = join(root, "project");
  cpSync(FIXTURE_DIR, config, { recursive: true });
  const main = join(root, "main");
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "plans"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/config/config.ts",
      "loops/planning/builder-topic.ts",
      "loops/roles/role.ts",
      "loops/roles/doc.ts",
      "loops/planning/slice-fields.ts",
      "loops/build/slice-brief.ts",
      "loops/landing/cross.ts",
    ],
    extra: ["prompt.sh", "shared/lib.sh", "docs/planner.md", "docs/slice-rules.md"],
  });
  writeFileSync(join(main, "plans/T-plan.md"), PLAN);
  writeFileSync(join(main, "plans/T-prd.md"), "# PRD: T\n");
  writeFileSync(
    join(main, "plans/backlog.md"),
    `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${Object.entries(
      rows,
    )
      .map(([topic, flags]) => `| \`${topic}\` | ${flags} | — | — | notes |\n`)
      .join("")}\n## Items\n`,
  );
  git(root, "init", "-q", "-b", "dev", main);
  git(main, "add", ".");
  git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "chore: init");
  /** @param {string[]} args */
  return (...args) => {
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...process.env, ...compileCache(root), RISA_CONFIG: join(config, "risa.json") },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };
}

describe("a fix topic's builder (RISA-4689)", () => {
  it("takes a batch and ends in a rotate; an unmarked one is the orchestrator's, and another topic's builder has none of it", () => {
    const prompt = project({
      rows: { "fixes-lamp": "standing, builder", "fixes-wick": "standing", lamp: "builder" },
    });
    const marked = prompt("orchestrator", "fixes-lamp", "--auto");
    expect(marked).toContain('You are the builder for "fixes-lamp"');
    expect(marked).toContain("**This is a fix topic:**");
    expect(marked).toContain("rotate fixes-lamp`");
    expect(marked).not.toContain("rm fixes-lamp`");
    expect(marked).not.toContain("claim the topic's items");

    const unmarked = prompt("orchestrator", "fixes-wick", "--auto");
    expect(unmarked).toContain('You are the PRD orchestrator for "fixes-wick"');
    expect(unmarked).not.toContain("**This is a fix topic:**");

    const other = prompt("orchestrator", "lamp", "--auto");
    expect(other).toContain('You are the builder for "lamp"');
    expect(other).toContain("rm lamp`");
    expect(other).not.toContain("This is a fix topic");
    expect(other).not.toContain("rotate lamp`");
  });
});
