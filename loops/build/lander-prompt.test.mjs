// The orchestrator's prompt for a lander topic (fix-lander slice 9, PRD _The orchestrator's
// part_): the flag on its row puts the four-case block before the wave bullets; a
// marker on this machine with no flag read puts the hold in their place; neither leaves the
// prompt as before. Each case runs prompt.sh in a throwaway repo on the sample project, its
// registry holding T's row with the case's flags, or torn ("fail").
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { writeMarker } from "./lander-store.ts";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const TOOL_DIR = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
/** The registry with T's row as MODE says, or one no reader can parse. @param {string} mode */
const registry = (mode) =>
  mode === "fail"
    ? "# Backlog\n\n## Topics\n\n| Torn |\n| --- |\n"
    : `# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`T\` | ${mode || "—"} | — | — | — |\n\n## Items\n`;

const LEAD = "The bullets below run a wave only when the lander doesn't have it";
const WAVE = ["watch T --wait", "git merge --no-ff"];

/** @type {string} */ let main;
/** @type {string} */ let root;
/** @type {string} */ let worktree;

beforeAll(() => {
  root = realpathSync(tempDir("lander-prompt-"));
  main = join(root, "main");
  const { paths } = loadConfig({ path: SAMPLE_CONFIG }).config;
  makeRepo(main, {
    files: {
      [`${paths.plans}/T-plan.md`]:
        "# Plan: T\n\n## Status\n\n## Slice 1: A fix\n\nStack: no · Reads: none · Tests: unit\n",
      [`${paths.plans}/T-prd.md`]: "# PRD: T\n",
      [paths.backlog]: registry(""),
    },
  });
  copyBacklog(main);
  worktree = join(main, ".loops/T");
  const added = runGroup("git", ["-C", main, "worktree", "add", "-q", "-b", "lt", worktree], {
    encoding: "utf8",
  });
  expect(added.status, String(added.stderr)).toBe(0);
});
afterAll(() => removeTemp(root));

/** The orchestrator prompt for T, its row as MODE says. @param {string} mode */
function prompt(mode) {
  const { paths } = loadConfig({ path: SAMPLE_CONFIG }).config;
  writeFileSync(join(main, paths.backlog), registry(mode));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const r = runGroup("bash", [join(main, "loops/prompt.sh"), "orchestrator", "T", "--auto"], {
    cwd: main,
    encoding: "utf8",
    env: childEnv({
      PATH: process.env.PATH,
      HOME: home,
      RISA_MACHINE_CONFIG: "",
      RISA_TOOL_DIR: TOOL_DIR,
    }),
  });
  if (mode === "fail") expect(r.stderr).toContain("row can't be read");
  else expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
}

/** Write T's marker (or another topic's) as the start does: from inside the topic's worktree. */
const mark = (topic = "T") =>
  writeMarker(topic, { wave: 2, startedAt: "2026-01-01T00:00:00Z" }, { cwd: worktree, env: {} });
const unmark = () => rmSync(join(main, ".loops/.lander"), { recursive: true, force: true });

/** @param {string} out */
function expectFourCases(out) {
  const lead = out.indexOf(LEAD);
  expect(lead).toBeGreaterThan(0);
  const block = out.slice(0, lead);
  const running = block.split("\n").find((l) => l.includes("**`running` or `landing`:**")) ?? "";
  expect(running).toContain("Touch nothing of it");
  expect(running).toContain("`risa end`");
  expect(running).toContain("`risa lander back T --why");
  expect(block).toContain("**`landed`, and _Status_ shows no later wave cut:**");
  expect(block).toContain("**`landed` or no wave, and _Status_ shows a later wave cut");
  expect(block).toContain("**`back`:**");
  expect(block).toContain("`risa lander state T`");
  expect(block).toContain("`risa lander start T --wave <n> --slices <n>:");
  const leadLine = out.slice(lead).split("\n")[0];
  expect(leadLine).toContain("`back`");
  expect(leadLine).toContain("`risa lander start` refused");
  for (const w of WAVE) {
    expect(block, w).not.toContain(w);
    expect(out.slice(lead), w).toContain(w);
  }
}

describe("the orchestrator's prompt for a lander topic", () => {
  it("with the flag: the four cases and the start before the lead line, the wave bullets after it", () => {
    unmark();
    expectFourCases(prompt("standing, lander"));
    mark();
    expectFourCases(prompt("standing, lander"));
  });

  it("with no flag and no marker: as before, whether the row reads or not", () => {
    unmark();
    const before = prompt("fail");
    expect(before).not.toContain("risa lander");
    for (const w of WAVE) expect(before, w).toContain(w);
    // A row read that fails is a topic (skeptic-placement), as a row with no flag is.
    expect(prompt("")).toBe(before);
    mark("U");
    expect(prompt("fail")).toBe(before);
  });

  it("with T's marker and no flag read: only the hold, none of the wave bullets", () => {
    unmark();
    mark();
    for (const mode of ["fail", "standing"]) {
      const out = prompt(mode);
      const hold =
        out.split("\n").find((l) => l.includes("Code has this topic's wave on this machine")) ?? "";
      expect(hold).toContain("Touch nothing of the wave");
      expect(hold).toContain("`risa end`");
      expect(hold).toContain("`risa lander back T --why");
      expect(out).not.toContain(LEAD);
      for (const w of WAVE) expect(out, w).not.toContain(w);
    }
  });
});
