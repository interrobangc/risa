// The writers' prompts for a store topic (inbox.planning, the plan's home): the
// orchestrator's and the planner's carry the save line when this worktree's pulled
// copy reads saved or unsaved, and are today's for a repo topic or with the setting
// off. Rendered as prompts/prompt-render.ts does (a throwaway repo on the sample
// config, prompt.sh run in it), with the store a temp bare repo, its clones the
// test's (RISA_INBOX_STORE), the config the throwaway repo's (RISA_CONFIG) and HOME
// a temp folder, so nothing reads ~/.risa.
//
// A render only reads, and costs a dozen node starts, so the file builds one repo and
// store (beforeAll), gives each setting a config file of its own (CONFIGS) and each
// state of the pulled copy a topic of its own (s saved, u unsaved), renders each prompt
// once and starts a case's renders together (RISA-3873). No case may change the repo.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writePlans } from "../backlog/plan-home.mjs";
import { loadConfig } from "./config/config.mjs";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { removeTemp, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { childEnv } from "./test-support/test-env.mjs";

const TOOL_DIR = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** The sample project's config, as written. */
const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let remote;
/** @type {Record<string, string>} */ let env;

/**
 * The throwaway repo's configs: the sample's with the store, `inbox.planning` on (risa.json) or
 * off, or on with no preferences doc.
 */
const CONFIGS = { on: "risa.json", off: "risa-off.json", noDoc: "risa-no-doc.json" };
const configure = () => {
  const write = (/** @type {string} */ name, /** @type {boolean} */ planning, /** @type {object} */ paths) =>
    writeFileSync(
      join(main, name),
      JSON.stringify({ ...SAMPLE, paths, inbox: { repo: remote, planning } }, null, 2),
    );
  const { preferences: _, ...noDoc } = SAMPLE.paths;
  write(CONFIGS.on, true, SAMPLE.paths);
  write(CONFIGS.off, false, SAMPLE.paths);
  write(CONFIGS.noDoc, true, noDoc);
};
const backlog = (/** @type {string[]} */ ...args) =>
  execFileSync("node", [join(main, "backlog/backlog.mjs"), ...args], { cwd: main, encoding: "utf8", env });

/** @typedef {{ out: string, sections: string[] }} Render prompt.sh's output and the sections it chose */
/** @type {Map<string, Promise<Render>>} */ const renders = new Map();
/**
 * prompt.sh run for ARGS in the throwaway repo, under CONFIG.
 * @param {keyof typeof CONFIGS} config
 * @param {string[]} args
 * @param {string} sectionsFile
 * @returns {Promise<Render>}
 */
const run = (config, args, sectionsFile) =>
  new Promise((done, fail) => {
    const child = spawnGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      env: { ...env, RISA_CONFIG: join(main, CONFIGS[config]), RISA_PROMPT_SECTIONS: sectionsFile },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout?.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("error", fail);
    child.on("close", (code, signal) => {
      if (code !== 0) return fail(new Error(`prompt.sh ${args.join(" ")}: exit ${code ?? signal}\n${err}`));
      const sections = existsSync(sectionsFile) ? readFileSync(sectionsFile, "utf8") : "";
      done({ out, sections: sections.split("\n").filter(Boolean) });
    });
  });
/** ARGS' render under CONFIG: the first asker's, for every later one; one that failed is run again. */
const render = (/** @type {keyof typeof CONFIGS} */ config, /** @type {string[]} */ ...args) => {
  const key = [config, ...args].join(" ");
  const known = renders.get(key);
  if (known) return known;
  const made = run(config, args, join(root, `sections-${key.replaceAll(" ", "_")}`));
  renders.set(key, made);
  made.catch(() => renders.delete(key));
  return made;
};
/** Each of LIST's prompts (its arguments) under CONFIG, rendered at once, in order. */
const prompts = async (/** @type {keyof typeof CONFIGS} */ config, /** @type {string[][]} */ list) =>
  (await Promise.all(list.map((args) => render(config, ...args)))).map((r, i) => ({
    ...r,
    args: list[i].join(" "),
  }));
const saveLine = (/** @type {string} */ topic) =>
  `\`risa backlog plans save ${topic} -m "<subject>"\` instead`;

beforeAll(() => {
  root = realpathSync(tempDir("prompt-store-"));
  main = join(root, "main");
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  for (const dir of [home, tmp]) mkdirSync(dir);
  const { plans } = SAMPLE.paths;
  // A repo topic, r, committed; the store topics, s and u, only in the store.
  makeRepo(main, { files: { [`${plans}/r-plan.md`]: "# Plan: r\n", [`${plans}/r-prd.md`]: "# PRD: r\n" } });
  // The prompts' store calls run backlog/ beside loops/, as in an install.
  cpSync(join(TOOL_DIR, "backlog"), join(main, "backlog"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
  env = childEnv({
    PATH: /** @type {string} */ (process.env.PATH),
    HOME: home,
    TMPDIR: tmp,
    // As bin/risa sets it, the fixture's own: each render's node starts read the last one's.
    NODE_COMPILE_CACHE: join(root, "node-compile-cache"),
    ...IDENTITY,
    RISA_CONFIG: join(main, CONFIGS.on),
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: "",
    RISA_CAPTAIN: "Nechayev",
    RISA_TOOL_DIR: TOOL_DIR,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
  });
  configure();
  const config = loadConfig({ path: join(main, CONFIGS.on), env }).config;
  for (const topic of ["s", "u"]) {
    writePlans(
      config,
      topic,
      () => ({
        prd: `# PRD: ${topic}\n`,
        plan: `# Plan: ${topic}\n\n## Slice 1: A\n\nStack: no · Reads: none · Tests: unit\n`,
      }),
      `plans: ${topic}`,
      { env, log: () => {} },
    );
    backlog("plans", "pull", topic);
  }
  writeFileSync(join(main, plans, "u-plan.md"), "# Plan: u\n\n## Slice 1\n");
});
afterAll(() => removeTemp(root));

describe("the writers' prompts for a store topic", () => {
  it("carry the save line, on a line of its own, with a pulled store copy, saved or unsaved", async () => {
    const status = spawnSync("node", [join(main, "backlog/backlog.mjs"), "plans", "status", "u"], {
      cwd: main,
      encoding: "utf8",
      env,
    });
    expect(status.stdout.trim()).toBe("unsaved: plan");
    const [orchestrator, plan, ...unsaved] = await prompts("on", [
      ["orchestrator", "s"],
      ["plan", "s"],
      ["orchestrator", "u"],
      ["plan", "u"],
    ]);
    for (const [{ out, args }, end] of /** @type {const} */ ([
      [orchestrator, "lands nothing"],
      [plan, "finishes the plan"],
    ])) {
      expect(out, args).toContain(saveLine("s"));
      expect(out, args).toMatch(
        new RegExp(`\\n- \\*\\*This is a store topic:\\*\\* work/plans/s-prd\\.md, .* ${end}\\.\\n- `),
      );
    }
    for (const { out, args } of unsaved) expect(out, args).toContain(saveLine("u"));
  });

  it("put a store topic's planner in a detached checkout, saved to the store and finished by land", async () => {
    const [{ out: plan }, { out: repo }] = await prompts("on", [
      ["plan", "s"],
      ["plan", "r"],
    ]);
    expect(plan).toContain("/.loops/plan-s, detached at main (no branch), with no Docker stack");
    expect(plan).toContain("make one (`git switch -c draft/s`) only to change area docs");
    expect(plan).toContain('Save both files (`risa backlog plans save s -m "docs(s): …"`)');
    expect(plan).not.toContain("Commit both files on draft/s");
    expect(plan).toContain("it finishes the plan in the store on the skeptic's verdict");
    expect(plan).toContain("`s: plan finished in the store` line");
    expect(repo).toContain("on branch draft/r (from main)");
    expect(repo).toContain("Commit both files on draft/r");
    expect(repo).not.toContain("finished in the store");
  });

  it("are today's for a repo topic, and with the setting off", async () => {
    const writers = (/** @type {string} */ topic) => [
      ["orchestrator", topic],
      ["plan", topic],
    ];
    const all = await Promise.all([prompts("on", writers("r")), prompts("off", writers("s"))]);
    for (const { out, args } of all.flat()) {
      expect(out, args).not.toContain("plans save");
      expect(out, args).not.toContain("store topic");
    }
  });

  it("leave the slice prompt as it is", async () => {
    expect((await render("on", "slice", "s", "1")).out).not.toContain("plans save");
  });
});

describe("the preferences in a store project's prompts", () => {
  /** @type {string} */ const doc = SAMPLE.paths.preferences;
  it("name `prefs show` for the backlog and tender, how a rule is written, and the plan's save", async () => {
    const [backlog, tender, plan] = await prompts("on", [["backlog"], ["tender"], ["plan", "s"]]);
    for (const { out, args } of [backlog, tender]) {
      expect(out, args).toContain("`risa backlog prefs show`");
      expect(out, args).not.toContain(doc);
    }
    expect(backlog.out).toContain("`risa backlog prefs pull --dir <checkout>`");
    expect(backlog.out).toContain('`risa backlog prefs save -m "<subject>"');
    expect(plan.out).toContain(`Read ${doc} (`);
    expect(plan.out).toContain('`risa backlog prefs save -m "<subject>"`');
  });

  /** OUT's line telling the session to read the preferences. */
  const startLine = (/** @type {string} */ out) =>
    out.split("\n").find((l) => l.startsWith("- **Read the preferences before")) ?? "";
  const READERS = [["backlog"], ["coordinator"]];

  it("have the backlog and coordinator read them at start, by the command or the doc", async () => {
    const [on, off] = await Promise.all([prompts("on", READERS), prompts("off", READERS)]);
    for (const { out, sections, args } of on) {
      expect(sections, args).toContain("prefs-start");
      expect(startLine(out), args).toContain("`risa backlog prefs show`");
      expect(startLine(out), args).not.toContain(doc);
    }
    for (const { out, sections, args } of off) {
      expect(sections, args).toContain("prefs-start");
      expect(startLine(out), args).toContain(doc);
      expect(startLine(out), args).not.toContain("prefs show");
    }
  });

  it("have no other session, and no project without the doc, read them at start", async () => {
    const others = [
      ["inbox"],
      ["hotfix", "h"],
      ["orchestrator", "s"],
      ["plan", "s"],
      ["slice", "s", "1"],
      ["backlog", "--guide"],
    ];
    const all = await Promise.all([prompts("on", others), prompts("noDoc", READERS)]);
    for (const { sections, args } of all.flat()) {
      // Each prompt records its kind's section, so an empty list is a lost file, not an answer.
      expect(sections, args).not.toEqual([]);
      expect(sections, args).not.toContain("prefs-start");
    }
  });

  it("name the path and no prefs command with the setting off", async () => {
    for (const { out, args } of await prompts("off", [["backlog"], ["tender"], ["plan", "s"]])) {
      expect(out, args).toContain(doc);
      expect(out, args).not.toContain("backlog prefs");
    }
  });
});
