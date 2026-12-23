// Every prompt kind and flag (prompt.sh), rendered on a project config into one text. A throwaway
// repo on the config (sample-project/repo.mjs's makeRepo), with the plans the cases read,
// runs each case and the outputs are joined, each under its `===== <args> (exit n)`
// line. A render is the prompt alone: stdout. What a case writes to stderr (a usage
// error, a notice like the slice's on the throwaway repo's missing backlog/) is kept
// apart, in renderSections' stderr (RISA-2934). The temp root, the test's pid and this tool's install (where the copied
// scripts' store CLI runs from: RISA_TOOL_DIR, not the throwaway repo) are written as `<root>`, `<pid>` and `<risa>`. The shells' HOME is
// `<root>/home`, empty, never the caller's.
//
//   renderPrompts(config, { cases, env, compileCache, files })   the config's path → the rendered text:
//     CASES, else the ones given; ENV added to the shells' (RISA_INBOX_STORE…)
//     FILES (path → text) added to the repo, and COMPILE_CACHE (useCompileCache's function) linking each render's root to one compile cache
//   renderSections(config, { cases, env })   each case's { text, stderr, sections }:
//     its part of that text, its stderr (normalized as the text is), and the names of the blocks the prompt chose, in order
//     (through RISA_PROMPT_SECTIONS; RISA-2879), so a
//     test checks a prompt's structure, never its wording
//
// Its users are tests, all on the sample project: the prompt tests that check a kind's
// text or sections (role-prompts, prompt-rules, prompt-memory,
// inbox-prompt, help-named).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config/config.ts";
import { makeRepo } from "../sample-project/repo.mjs";
import { childEnv } from "./test-env.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";

/** This tool's install: the folder above loops/. */
const TOOL_DIR = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

const PLAN = `# Plan: T

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Slice 1: Stackless

Stack: no · Reads: docs/loops.md · Tests: unit

## Slice 2: Needs a stack

Stack: yes · Reads: none · Tests: e2e:invites

## Slice 3: No fields
`;

/** A fixes plan whose slice 1 builds <id>20, its body mentioning <id>10 (RISA-2644). */
const FIXES_PLAN = `# Plan: fixes-x

## Slice 1: A fix

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

**Build (<id>20):** like <id>10's test name says.
`;

// Each case: the arguments (<id> is the config's backlog id prefix), and whether the dispatcher runs (a lock naming a live pid).
type Case = (string | { dispatcher: boolean })[];

// compileCache: useCompileCache's function (test-support/compile-cache.ts), so the shells' node
// starts share one compiled copy of the modules across a file's renders (RISA-4528).
type RenderOptions = {
  cases?: Case[];
  env?: Record<string, string>;
  compileCache?: (root: string) => Record<string, string>;
  files?: Record<string, string>;
};

type Section = { text: string; stderr: string; sections: string[] };

export const CASES: Case[] = [
  ["orchestrator", "T"],
  ["orchestrator", "T", "--auto"],
  ["orchestrator", "T", "--resume"],
  ["orchestrator", "T", "--resume", "--auto"],
  ["orchestrator", "fixes-x"],
  ["orchestrator", "fixes-x", "--auto"],
  ["orchestrator", "T", "--bogus"],
  ["plan", "T"],
  ["plan", "T", "<id>1", "<id>22"],
  ["plan", "T", "--auto"],
  ["plan", "T", "--auto", "<id>1"],
  ["plan", "fixes-x"],
  ["plan", "T", "nope"],
  ["slice", "T", "1"],
  ["slice", "T", "1", "--continue"],
  ["slice", "T", "2"],
  ["slice", "T", "3"],
  ["slice", "W", "2"],
  ["slice", "fixes-x", "1"],
  ["slice", "fixes-x", "1", "--continue"],
  ["slice", "T", "1", "--bogus"],
  ["hotfix", "h"],
  ["hotfix", "h", "the menu closes twice"],
  ["hotfix", "r", "the menu closes twice"],
  ["backlog"],
  ["backlog", "--guide"],
  ["backlog", "--guide", "prd"],
  ["backlog", "--guide", "run"],
  ["backlog", "--guide", "issue"],
  ["backlog", "--guide", "handoff"],
  ["backlog", "--guide", "session"],
  ["backlog", "--guide", "directive"],
  ["backlog", "--guide", "bogus"],
  ["backlog", "--brief", "<root>/brief.md"],
  ["backlog", "--brief", "<root>/empty.md"],
  ["backlog", "--no-brief"],
  ["backlog", "--bogus"],
  ["backlog", { dispatcher: true }],
  ["backlog", "--guide", { dispatcher: true }],
  ["backlog", "--guide", "run", { dispatcher: true }],
  ["inbox"],
  ["inbox", "extra"],
  ["recover"],
  ["tidy"],
  ["tender"],
  ["tender", "extra"],
  ["coordinator"],
  ["bogus", "T"],
];

/**
 * Every case's output on the config at `config`, joined.
 * @param config the config's path
 */
export function renderPrompts(config: string, opts: RenderOptions = {}): string {
  return renderCases(config, opts, false)
    .map((c) => c.text)
    .join("");
}

/**
 * Each case's text, its stderr apart, and the sections its prompt chose, in order, on the config at `config`.
 * @param config the config's path
 */
export function renderSections(config: string, opts: RenderOptions = {}): Section[] {
  return renderCases(config, opts, true);
}

/**
 * @param withSections whether the shells get RISA_PROMPT_SECTIONS
 */
function renderCases(
  config: string,
  { cases = CASES, env: extra = {}, compileCache, files = {} }: RenderOptions,
  withSections: boolean,
): Section[] {
  // Tagged with this pid as test-temp.mjs names its dirs: one a killed render leaves is swept.
  const root = realpathSync(mkdtempSync(join(tmpdir(), `prompt-render-rt${process.pid}-`)));
  // Only what git and the shells need: no tool knob, RISA_CONFIG or machine path
  // (RISA_INBOX_STORE…) from the caller, and a HOME of the render's own (RISA-1150):
  // nothing under the caller's ~/.risa (the inbox store's clones) reaches a case, so
  // one config renders one text on every machine. No machine config
  // (RISA_MACHINE_CONFIG empty): the default flavor, whatever this machine names; the
  // backlog's drawn admiral fixed (its flavor line).
  const home = join(root, "home");
  mkdirSync(home);
  const env = childEnv({
    PATH: process.env.PATH,
    HOME: home,
    RISA_MACHINE_CONFIG: "",
    RISA_CAPTAIN: "Nechayev",
    RISA_TOOL_DIR: TOOL_DIR,
    ...extra,
    ...compileCache?.(root),
  });
  try {
    const main = join(root, "main");
    const { paths, backlog } = loadConfig({ path: config }).config;
    makeRepo(main, {
      config,
      files: {
        [`${paths.plans}/T-plan.md`]: PLAN,
        [`${paths.plans}/T-prd.md`]: "# PRD: T\n",
        [`${paths.plans}/W-plan.md`]: PLAN,
        [`${paths.plans}/fixes-x-plan.md`]: FIXES_PLAN.replaceAll("<id>", `${backlog.idPrefix}-`),
        ...files,
      },
    });
    // The topic's row and items are read by backlog/, beside loops/ as in an install.
    copyBacklog(main);
    // A worktree that exists without a stack wins over the plan's "Stack: yes".
    mkdirSync(join(main, ".loops/W-2"), { recursive: true });
    writeFileSync(join(main, ".loops/W-2/.env.loop"), "SLOT=\nBASE_BRANCH=prd/W\n");
    // A hotfix the coordinator started (RISA-1562): its record's by renders the run-through.
    mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
    writeFileSync(
      join(main, ".loops/.sessions/hotfix-r.json"),
      JSON.stringify({ kind: "hotfix", topic: "r", by: "coordinator" }),
    );
    writeFileSync(join(root, "brief.md"), "What's in hand: one PRD.\n");
    writeFileSync(join(root, "empty.md"), "  \n");

    const run = (cased: Case, i: number) => {
      const args = cased.map((a) => (typeof a === "string" ? a.replace("<id>", `${backlog.idPrefix}-`) : a));
      const last = args.at(-1);
      const opts = typeof last === "object" ? last : { dispatcher: false };
      const argv = args.flatMap((a) => (typeof a === "string" ? [a.replace("<root>", root)] : []));
      const lock = join(main, ".loops/.dispatch.lock");
      const sectionsFile = join(root, `sections-${i}`);
      if (opts.dispatcher) writeFileSync(lock, `${process.pid}\n`);
      try {
        const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...argv], {
          cwd: main,
          encoding: "utf8",
          env: withSections ? { ...env, RISA_PROMPT_SECTIONS: sectionsFile } : env,
        });
        const norm = (s: string) =>
          s
            .replaceAll(root, "<root>")
            .replaceAll(TOOL_DIR, "<risa>")
            .replaceAll(`pid ${process.pid})`, "pid <pid>)");
        const label = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
        const text = `===== ${label} (exit ${r.status})\n${norm(r.stdout)}`;
        const sections = existsSync(sectionsFile)
          ? readFileSync(sectionsFile, "utf8").split("\n").filter(Boolean)
          : [];
        return { text, stderr: norm(r.stderr), sections };
      } finally {
        rmSync(lock, { force: true });
      }
    };
    return cases.map(run);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
