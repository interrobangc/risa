// project-check.mjs, the project-data check, on the sample project: a repo with
// every file the sample config names passes; with one thing broken, it names that
// one thing on one line, its file first. The fixture project passes it as it is.
// A config naming the retired prompt golden (paths.promptGolden) passes with no golden file.
// The planning store's preferences doc: a temp bare repo stands in for the store, its
// clones in the test's own folder (RISA_INBOX_STORE), so nothing reads ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "./store/private-store-write.ts";
import { loadConfig } from "./config/config.ts";
import { projectProblems, sharedNameProblems } from "./project-check.ts";
import { readRules } from "./review/door.ts";
import { fixRules } from "./planning/door.ts";
import { SAMPLE_CONFIG, makeRepo, sampleData } from "./sample-project/repo.mjs";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";

const tmp = realpathSync(tempDir("project-check-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const FIXTURE_PROJECT = fileURLToPath(new URL("./fixture-project/risa.json", import.meta.url));
const TIERS = JSON.parse(readFileSync(join(SAMPLE_CONFIG, "../tools/tiers.json"), "utf8"));

// The sample repo every case starts from, made once: makeRepo copies all of loops/ and
// commits it, which made each case's repo take a second or more and the file's cleanup
// remove thousands of files (RISA-2271). A case's repo copies its data files, links
// loops/ to the base's (the CLI runs the copy there) and gets a git dir of its own
// (lib.sh's shared names read it); none of the checks reads a commit.
let base = "";
/** The base's folders a case's copy leaves out. @type {Set<string>} */
let unshared = new Set();
beforeAll(() => {
  base = join(tmp, "base");
  makeRepo(base, { files: sampleData() });
  unshared = new Set([join(base, "loops"), join(base, ".git")]);
});

/**
 * A sample repo with the check's data, changed: files added or replaced (null: left out).
 * @param {Record<string, string | null>} [change]
 */
const repo = (change = {}) => {
  const main = mkdtempSync(join(tmp, "repo-"));
  cpSync(base, main, { recursive: true, filter: (src) => !unshared.has(src) });
  symlinkSync(join(base, "loops"), join(main, "loops"));
  for (const [path, text] of Object.entries(change)) {
    if (text === null) rmSync(join(main, path), { force: true });
    else {
      mkdirSync(dirname(join(main, path)), { recursive: true });
      writeFileSync(join(main, path), text);
    }
  }
  execFileSync("git", ["init", "-q", main]);
  return main;
};
const problems = (/** @type {string} */ main) =>
  projectProblems(loadConfig({ path: join(main, "risa.json") }));
const withPaths = (/** @type {Record<string, string>} */ paths) =>
  JSON.stringify({ ...SAMPLE, paths: { ...SAMPLE.paths, ...paths } });

describe("the project-data check", () => {
  it("passes on a sample repo with every file its config names", () => {
    expect(problems(repo())).toEqual([]);
  });

  it("passes on the fixture project (today's names, its own data)", () => {
    expect(projectProblems(loadConfig({ path: FIXTURE_PROJECT }))).toEqual([]);
  });

  it("names a path the config names that is missing", () => {
    expect(problems(repo({ "work/inbox.md": null }))).toEqual(["work/inbox.md: missing (paths.inbox)"]);
  });

  it("skips the backlog and archive paths while the planning store holds them, else names them", () => {
    const gone = { "work/backlog.md": null, "work/archive.md": null };
    const inbox = { repo: "git@example.test:sample/inbox.git" };
    const config = (/** @type {Record<string, unknown>} */ group) =>
      JSON.stringify({ ...SAMPLE, inbox: group });
    expect(problems(repo({ ...gone, "risa.json": config({ ...inbox, planning: true }) }))).toEqual([]);
    expect(problems(repo({ ...gone, "risa.json": config(inbox) }))).toEqual([
      "work/backlog.md: missing (paths.backlog)",
      "work/archive.md: missing (paths.archive)",
    ]);
  });

  it("names a tier data problem", () => {
    const { refPrefix: _, ...broken } = TIERS;
    expect(problems(repo({ "tools/tiers.json": JSON.stringify(broken) }))).toEqual([
      "tools/tiers.json: refPrefix: missing",
    ]);
  });

  it("names a check plan rule that doesn't load", () => {
    const rules = JSON.parse(readFileSync(join(SAMPLE_CONFIG, "../tools/check-plan-rules.json"), "utf8"));
    rules.suite.tier = "nightly";
    const [line, ...more] = problems(repo({ "tools/check-plan-rules.json": JSON.stringify(rules) }));
    expect(more).toEqual([]);
    expect(line).toMatch(/^tools\/check-plan-rules\.json: suite\.tier: not a tier/);
  });

  it("names a quarantine line that doesn't parse with the project's ids, and a brake list line", () => {
    const main = repo({
      "risa.json": withPaths({ quarantine: "tools/quarantine.txt", brakeList: "tools/brakes.txt" }),
      "tools/quarantine.txt": "# flaky\na.test.mjs\tit works\tSAM-1\nb.test.mjs\tit works\tB-1\n",
      "tools/brakes.txt": "# brakes\nweb/**\ncheck:smoke\n",
    });
    expect(problems(main)).toEqual([
      "tools/quarantine.txt:3: quarantine: a line needs <file><TAB><test name><TAB><SAM-n>: b.test.mjs\tit works\tB-1",
    ]);
    writeFileSync(join(main, "tools/brakes.txt"), "web/** db/**\n");
    expect(problems(main)).toContain("tools/brakes.txt:1: not one glob or check:<name>: web/** db/**");
  });

  it("names a doc beside the preferences that no role names, and a role's missing file", () => {
    expect(problems(repo({ "handbook/extra.md": "# Extra\n" }))).toEqual([
      "handbook/extra.md: no role names it (roles.<role>.additions or replacement)",
    ]);
    expect(problems(repo({ "handbook/roles/lead.md": null }))).toEqual([
      "handbook/roles/lead.md: missing (roles.orchestrator.replacement)",
    ]);
  });

  it("names a preferences doc with no never list", () => {
    expect(problems(repo({ "handbook/taste.md": "# Taste\n\nNothing here.\n" }))).toEqual([
      "handbook/taste.md: the skeptic brief: handbook/taste.md has no never list to brief from",
    ]);
  });

  it("passes a config naming the retired prompt golden with no golden file (RISA-2879)", () => {
    const main = repo({ "risa.json": withPaths({ promptGolden: "tools/prompt-golden.txt" }) });
    expect(problems(main)).toEqual([]);
  });

  it("refuses the retired golden flags as unknown arguments (RISA-2879)", () => {
    const main = repo();
    for (const flag of ["--pin-golden", "--write-golden"]) {
      const r = runGroup(
        process.execPath,
        [fileURLToPath(new URL("./project-check.mjs", import.meta.url)), flag],
        {
          cwd: main,
          env: { ...process.env, RISA_CONFIG: join(main, "risa.json") },
          encoding: "utf8",
        },
      );
      expect([flag, r.status, r.stdout]).toEqual([flag, 2, ""]);
    }
  });
});

describe("the project-data check on a preferences doc the planning store holds", () => {
  const TASTE = sampleData()["handbook/taste.md"];
  const IDENTITY = {
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  /**
   * A sample repo with no repo copy of the doc, its config's planning store at STORE
   * (a bare repo made here, unless MAKE is false); TEXT, when given, is the store's copy.
   * @param {{ text?: string, make?: boolean }} [opts]
   */
  const planned = ({ text, make = true } = {}) => {
    const dir = mkdtempSync(join(tmp, "store-"));
    const store = join(dir, "store.git");
    if (make) execFileSync("git", ["init", "-q", "--bare", store]);
    const env = { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(dir, "clones") };
    if (text !== undefined)
      storeFor(store, { env }).write("sample/preferences.md", () => text, "prefs", { log: () => {} });
    const config = JSON.stringify({ ...SAMPLE, inbox: { repo: store, planning: true } });
    const main = repo({ "handbook/taste.md": null, "risa.json": config });
    const loaded = loadConfig({ path: join(main, "risa.json") });
    return { main, env, config: loaded.config, check: () => projectProblems({ ...loaded, env }) };
  };

  it("counts a fetched store copy with a never list as present, and the brief reads it", () => {
    const { main, env, config, check } = planned({ text: TASTE });
    expect(check()).toEqual([]);
    expect(readRules(main, fixRules, config, { env }).neverList).toBe("money, data");
  });

  it("names a store-held doc with no never list", () => {
    const { check } = planned({ text: "# Taste\n\nNothing here.\n" });
    expect(check()).toEqual([
      "handbook/taste.md: the skeptic brief: handbook/taste.md has no never list to brief from",
    ]);
  });

  it("names nothing about the doc and doesn't throw with a store it can't fetch and no fetched copy, while the brief throws", () => {
    const { main, env, config, check } = planned({ make: false });
    expect(check()).toEqual([]);
    expect(() => readRules(main, fixRules, config, { env })).toThrow(/couldn't read the store/);
  });

  it("names the missing doc as today without inbox.planning", () => {
    expect(problems(repo({ "handbook/taste.md": null }))).toEqual([
      "handbook/taste.md: missing (paths.preferences)",
      "handbook/taste.md: the skeptic brief: the brief needs handbook/taste.md, and it's missing",
    ]);
  });
});

describe("the project-data check's shared names", () => {
  const names = {
    checked: "sample-checked",
    unsyncedMerge: "sample-unsynced-merge",
    backlogLock: "sample-backlog.lock",
  };

  it("passes when bash builds the names Node does, from a name they can carry", () => {
    expect(sharedNameProblems(SAMPLE, names)).toEqual([]);
  });

  it("names each shared name bash builds differently, and a lib.sh that didn't run", () => {
    expect(sharedNameProblems(SAMPLE, { ...names, checked: "other-checked" })).toEqual([
      'risa.json: the shared names: checked is "other-checked" in bash (lib.sh), "sample-checked" in Node',
    ]);
    expect(sharedNameProblems(SAMPLE, null)).toEqual([
      "risa.json: the shared names: lib.sh didn't run on the config",
    ]);
  });

  it("names a name the lock, the markers, the label and the status context can't carry", () => {
    expect(sharedNameProblems({ ...SAMPLE, name: "My Project" }, names)).toEqual([
      'risa.json: name: "My Project" can\'t carry the shared names (a-z, 0-9 and -)',
    ]);
  });
});

describe("project-check.mjs", () => {
  const { RISA_CONFIG: _, ...env } = process.env;
  const cli = (/** @type {string} */ main) =>
    // loops/ is a link to the base's: the script runs as the repo's own, finding its config.
    spawnSync(
      process.execPath,
      ["--preserve-symlinks", "--preserve-symlinks-main", join(main, "loops/project-check.mjs")],
      {
        cwd: main,
        encoding: "utf8",
        env,
      },
    );

  it("prints ok and exits 0 on the repo's own config, else the lines, a count and exit 1", () => {
    const good = cli(repo());
    expect(good).toMatchObject({ status: 0, stdout: "project-check: ok\n" });
    const bad = cli(repo({ "work/inbox.md": null }));
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe(
      "work/inbox.md: missing (paths.inbox)\nproject-check: 1 problem(s) in the project's data\n",
    );
  });
});
