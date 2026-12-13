// The writers' prompts for a store topic (inbox.planning, the plan's home): the
// orchestrator's and the planner's carry the save line when this worktree's pulled
// copy reads saved or unsaved, and are today's for a repo topic or with the setting
// off. Rendered as prompts/prompt-render.ts does (a throwaway repo on the sample
// config, prompt.sh run in it), with the store a temp bare repo, its clones the
// test's (RISA_INBOX_STORE), the config the throwaway repo's (RISA_CONFIG) and HOME
// a temp folder, so nothing reads ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePlans } from "../backlog/plan-home.mjs";
import { loadConfig } from "./config/config.mjs";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { tempDir } from "./test-support/test-temp.mjs";
import { childEnv } from "./test-support/test-env.mjs";

const TOOL_DIR = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let remote;
/** @type {string} */ let plans;
/** @type {Record<string, string>} */ let env;

/** The sample config as the throwaway repo's risa.json, with the store and `inbox.planning` on or off. */
const configure = (/** @type {boolean} */ planning) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...raw, inbox: { repo: remote, planning } }, null, 2),
  );
};
const backlog = (/** @type {string[]} */ ...args) =>
  execFileSync("node", [join(main, "backlog/backlog.mjs"), ...args], { cwd: main, encoding: "utf8", env });
/** prompt.sh's output for ARGS, run in the throwaway repo. */
const prompt = (/** @type {string[]} */ ...args) => {
  const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], { cwd: main, encoding: "utf8", env });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
};
const saveLine = (/** @type {string} */ topic) =>
  `\`risa backlog plans save ${topic} -m "<subject>"\` instead`;

beforeEach(() => {
  root = realpathSync(tempDir("prompt-store-"));
  main = join(root, "main");
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const home = join(root, "home");
  mkdirSync(home);
  ({
    paths: { plans },
  } = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")));
  // A repo topic, r, committed; the store topic, s, only in the store.
  makeRepo(main, { files: { [`${plans}/r-plan.md`]: "# Plan: r\n", [`${plans}/r-prd.md`]: "# PRD: r\n" } });
  // The prompts' store calls run backlog/ beside loops/, as in an install.
  cpSync(join(TOOL_DIR, "backlog"), join(main, "backlog"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
  env = childEnv({
    PATH: /** @type {string} */ (process.env.PATH),
    HOME: home,
    ...IDENTITY,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: "",
    RISA_CAPTAIN: "Nechayev",
    RISA_TOOL_DIR: TOOL_DIR,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
  });
  configure(true);
  const config = loadConfig({ path: join(main, "risa.json"), env }).config;
  writePlans(
    config,
    "s",
    () => ({
      prd: "# PRD: s\n",
      plan: "# Plan: s\n\n## Slice 1: A\n\nStack: no · Reads: none · Tests: unit\n",
    }),
    "plans: s",
    { env, log: () => {} },
  );
  backlog("plans", "pull", "s");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the writers' prompts for a store topic", () => {
  it("carry the save line, on a line of its own, with a pulled store copy, saved or unsaved", () => {
    for (const [kind, end] of [
      ["orchestrator", "lands nothing"],
      ["plan", "finishes the plan"],
    ]) {
      const out = prompt(kind, "s");
      expect(out, kind).toContain(saveLine("s"));
      expect(out, kind).toMatch(
        new RegExp(`\\n- \\*\\*This is a store topic:\\*\\* work/plans/s-prd\\.md, .* ${end}\\.\\n- `),
      );
    }
    writeFileSync(join(main, plans, "s-plan.md"), "# Plan: s\n\n## Slice 1\n");
    const status = spawnSync("node", [join(main, "backlog/backlog.mjs"), "plans", "status", "s"], {
      cwd: main,
      encoding: "utf8",
      env,
    });
    expect(status.stdout.trim()).toBe("unsaved: plan");
    for (const kind of ["orchestrator", "plan"]) expect(prompt(kind, "s"), kind).toContain(saveLine("s"));
  });

  it("put a store topic's planner in a detached checkout, saved to the store and finished by land", () => {
    const plan = prompt("plan", "s");
    expect(plan).toContain("/.loops/plan-s, detached at main (no branch), with no Docker stack");
    expect(plan).toContain("make one (`git switch -c draft/s`) only to change area docs");
    expect(plan).toContain('Save both files (`risa backlog plans save s -m "docs(s): …"`)');
    expect(plan).not.toContain("Commit both files on draft/s");
    expect(plan).toContain("it finishes the plan in the store on the skeptic's verdict");
    expect(plan).toContain("`s: plan finished in the store` line");
    const repo = prompt("plan", "r");
    expect(repo).toContain("on branch draft/r (from main)");
    expect(repo).toContain("Commit both files on draft/r");
    expect(repo).not.toContain("finished in the store");
  });

  it("are today's for a repo topic, and with the setting off", () => {
    for (const kind of ["orchestrator", "plan"]) {
      expect(prompt(kind, "r"), kind).not.toContain("plans save");
      expect(prompt(kind, "r"), kind).not.toContain("store topic");
    }
    configure(false);
    for (const kind of ["orchestrator", "plan"]) {
      expect(prompt(kind, "s"), kind).not.toContain("plans save");
      expect(prompt(kind, "s"), kind).not.toContain("store topic");
    }
  });

  it("leave the slice prompt as it is", () => {
    expect(prompt("slice", "s", "1")).not.toContain("plans save");
  });
});

describe("the preferences in a store project's prompts", () => {
  /** @type {string} */ const doc = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.preferences;
  it("name `prefs show` for the backlog and tender, how a rule is written, and the plan's save", () => {
    for (const kind of ["backlog", "tender"]) {
      const out = prompt(kind);
      expect(out, kind).toContain("`risa backlog prefs show`");
      expect(out, kind).not.toContain(doc);
    }
    const out = prompt("backlog");
    expect(out).toContain("`risa backlog prefs pull --dir <checkout>`");
    expect(out).toContain('`risa backlog prefs save -m "<subject>"');
    const plan = prompt("plan", "s");
    expect(plan).toContain(`Read ${doc} (`);
    expect(plan).toContain('`risa backlog prefs save -m "<subject>"`');
  });

  /** The sections ARGS' render chose, and its line telling the session to read the preferences. */
  const start = (/** @type {string[]} */ ...args) => {
    const file = join(root, "sections");
    rmSync(file, { force: true });
    env.RISA_PROMPT_SECTIONS = file;
    const out = prompt(...args);
    delete env.RISA_PROMPT_SECTIONS;
    return {
      sections: existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [],
      line: out.split("\n").find((l) => l.startsWith("- **Read the preferences before")) ?? "",
    };
  };

  it("have the backlog and coordinator read them at start, by the command or the doc", () => {
    for (const kind of ["backlog", "coordinator"]) {
      const { sections, line } = start(kind);
      expect(sections, kind).toContain("prefs-start");
      expect(line, kind).toContain("`risa backlog prefs show`");
      expect(line, kind).not.toContain(doc);
    }
    configure(false);
    for (const kind of ["backlog", "coordinator"]) {
      const { sections, line } = start(kind);
      expect(sections, kind).toContain("prefs-start");
      expect(line, kind).toContain(doc);
      expect(line, kind).not.toContain("prefs show");
    }
  });

  it("have no other session, and no project without the doc, read them at start", () => {
    for (const args of [
      ["inbox"],
      ["hotfix", "h"],
      ["orchestrator", "s"],
      ["plan", "s"],
      ["slice", "s", "1"],
      ["backlog", "--guide"],
    ])
      expect(start(...args).sections, args.join(" ")).not.toContain("prefs-start");
    const file = join(main, "risa.json");
    const raw = JSON.parse(readFileSync(file, "utf8"));
    delete raw.paths.preferences;
    writeFileSync(file, JSON.stringify(raw));
    for (const kind of ["backlog", "coordinator"])
      expect(start(kind).sections, kind).not.toContain("prefs-start");
  });

  it("name the path and no prefs command with the setting off", () => {
    configure(false);
    for (const args of [["backlog"], ["tender"], ["plan", "s"]]) {
      const out = prompt(...args);
      expect(out, args[0]).toContain(doc);
      expect(out, args[0]).not.toContain("backlog prefs");
    }
  });
});
