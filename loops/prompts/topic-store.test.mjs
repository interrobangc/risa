// ./topic.sh's store topic (inbox.planning): the planner of a new store topic with
// nothing written yet (`plans pull --new`, `plans status` reading "new store topic, no
// files yet") gets the store planner's section, as a saved one does; a repo topic's
// planner does not (RISA-3821). A throwaway repo on the sample config, prompt.sh run in
// it as prompt-store.test.mjs does, the store a temp bare repo and HOME a temp folder.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const TOOL_DIR = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {Record<string, string>} */ let env;

const backlog = (/** @type {string[]} */ ...args) =>
  runGroup("node", [join(main, "loops/commands/backlog-front.ts"), ...args], {
    cwd: main,
    encoding: "utf8",
    env,
  });
/** The sections prompt.sh's render of ARGS chose. */
const sections = (/** @type {string[]} */ ...args) => {
  const file = join(root, "sections");
  rmSync(file, { force: true });
  const r = runGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, RISA_PROMPT_SECTIONS: file },
  });
  expect(r.status, r.stderr).toBe(0);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};

beforeEach(() => {
  root = realpathSync(testTempDir("topic-store-"));
  main = join(root, "main");
  const remote = join(root, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", remote]).status).toBe(0);
  const home = join(root, "home");
  mkdirSync(home);
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  makeRepo(main, { files: { [`${raw.paths.plans}/r-plan.md`]: "# Plan: r\n" } });
  // The prompts' store calls run backlog/ beside loops/, as in an install.
  copyBacklog(main);
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...raw, inbox: { repo: remote, planning: true } }, null, 2),
  );
  env = childEnv({
    PATH: /** @type {string} */ (process.env.PATH),
    HOME: home,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    RISA_CONFIG: join(main, "risa.json"),
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: "",
    RISA_CAPTAIN: "Nechayev",
    RISA_TOOL_DIR: TOOL_DIR,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
  });
});

describe("a planner's store section", () => {
  it("is on for a new store topic with no files yet, off for a repo topic", () => {
    const pulled = backlog("plans", "pull", "n", "--new");
    expect(pulled.status, pulled.stderr).toBe(0);
    const status = backlog("plans", "status", "n");
    expect(status.status, status.stderr).toBe(0);
    expect(status.stdout).toMatch(/^new store topic/);
    expect(sections("plan", "n")).toContain("store-planner");
    expect(sections("plan", "r")).not.toContain("store-planner");
  });
});
