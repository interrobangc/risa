// The flavor line at the end of the prompts the user talks to (gathered by
// ./standing-prompt.ts; RISA-914, RISA-1688): backlog (its drawn admiral),
// inbox, and a hotfix the user started, each for its session's name; none for
// orchestrator, plan, recover, an agent-started hotfix, slice and tidy, under the
// `none` flavor, or on a failed render. On a throwaway sample
// repo, with the machine config at a temp file or none.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { flavorLine, personaFor } from "../roles/door.ts";
import { makeRepo } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const root = realpathSync(tempDir("flavor-prompts-"));
afterAll(() => removeTemp(root));

const main = join(root, "main");
const PLAN = "# Plan: T\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n";
makeRepo(main, { files: { "work/plans/T-plan.md": PLAN, "work/plans/T-prd.md": "# PRD: T\n" } });
// A topic's prompt reads its row through the backlog.
copyBacklog(main, { cli: false });
const NONE = join(root, "machine-none.json");
writeFileSync(NONE, JSON.stringify({ flavor: "none", repos: [] }));
// A hotfix the user started and one an agent did (its record's by, risa hotfix --by).
mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
writeFileSync(join(main, ".loops/.sessions/hotfix-a.json"), JSON.stringify({ kind: "hotfix", by: "agent" }));
writeFileSync(join(main, ".loops/.sessions/hotfix-h.json"), JSON.stringify({ kind: "hotfix", by: "user" }));

/** Run prompt.sh with ARGS; MACHINE is RISA_MACHINE_CONFIG (empty: none). */
const prompt = (/** @type {string[]} */ args, { machine = "", captain = "" } = {}) =>
  spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: childEnv({
      ...compileCache(root),
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      RISA_MACHINE_CONFIG: machine,
      RISA_CAPTAIN: captain,
    }),
  });

/** ROLE's line for the session named NAME (the default flavor). */
const lineFor = (/** @type {string} */ role, /** @type {string} */ name) =>
  flavorLine(role, personaFor(role, name));

// Each prompt the user talks to: its arguments, and the line it ends with.
const TALKED_TO = [
  { args: ["hotfix", "h", "the menu closes twice"], line: lineFor("hotfix", "hotfix-h") },
  { args: ["inbox"], line: lineFor("inbox", "inbox") },
  {
    args: ["backlog"],
    captain: "Janeway",
    line: flavorLine("backlog", { rank: "Admiral", name: "Janeway" }),
  },
];

describe("the flavor line in the prompts", () => {
  it("ends each prompt the user talks to with its role's line", () => {
    for (const { args, line, captain } of TALKED_TO) {
      const r = prompt(args, { captain });
      expect(r.status, args.join(" ")).toBe(0);
      expect(line).toMatch(/^- You are \w[\w ]* \w+: /);
      expect(r.stdout.endsWith(`\n${line}\n`), args.join(" ")).toBe(true);
      expect(r.stdout.split(line).length, args.join(" ")).toBe(2);
    }
    expect(prompt(["backlog"], { captain: "Janeway" }).stdout).toContain("- You are Admiral Janeway: ");
    expect(prompt(["hotfix", "h"]).stdout).toContain(
      `- You are Lieutenant Commander ${personaFor("hotfix", "hotfix-h")?.name}: `,
    );
  });

  it("gives the prompts the user doesn't talk to none (RISA-1688)", () => {
    for (const args of [
      ["orchestrator", "T"],
      ["plan", "T"],
      ["recover"],
      ["hotfix", "a", "the menu closes twice"],
      ["slice", "T", "1"],
      ["tidy"],
      ["backlog", "--guide"],
    ]) {
      const r = prompt(args, { captain: "Janeway" });
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stdout, args.join(" ")).not.toContain("- You are ");
    }
  });

  it("gives the backlog none without an admiral, or with something that isn't a name", () => {
    for (const captain of ["", "Pi card", "$(x)", "backlog"])
      expect(prompt(["backlog"], { captain }).stdout, captain).not.toContain("- You are ");
  });

  it("gives none under the none flavor", () => {
    for (const { args, captain } of TALKED_TO) {
      const r = prompt(args, { captain, machine: NONE });
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stdout, args.join(" ")).not.toContain("- You are ");
    }
  });

  it("prints no line on a failed render, and keeps its exit", () => {
    for (const args of [
      ["orchestrator", "T", "--bogus"],
      ["plan", "T", "nope"],
      ["backlog", "--bogus"],
      ["inbox", "x"],
    ]) {
      const r = prompt(args, { captain: "Janeway" });
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stdout, args.join(" ")).not.toContain("- You are ");
    }
  });
});
