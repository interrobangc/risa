// The plan check's wave cap and the cross-repo gate read a topic's plan through the
// plan's home (backlog/plan-home.mjs): the store's copy for a store topic, else the
// branch's file. A temp bare repo stands in for the private store, its clones live
// in the test's folder (RISA_INBOX_STORE), the config is a temp file (RISA_CONFIG)
// and the project a temp repo, so nothing reads ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePlans } from "../backlog/plan-home.mjs";
import { CONFIG_NAME, loadConfig } from "./config.mjs";
import { run } from "./cross-gate.mjs";

const HERE = import.meta.dirname;
const CLI = join(HERE, "check-plan.mjs");
const FIXTURE = join(HERE, "fixture-project");
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const saved = { ...process.env };
const quiet = () => {};

/** @type {string} */ let root;
/** @type {string} */ let repo;
/** @type {string} */ let remote;
/** @type {string} */ let conf;
/** @type {Record<string, string | undefined>} */ let env;

const git = (/** @type {string[]} */ ...args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
/** Commit FILES (path: text, null: removed) on the checked-out branch; its sha. */
const commit = (/** @type {Record<string, string | null>} */ files) => {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) rmSync(join(repo, file));
    else {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
    }
  }
  git("add", "-A");
  git("commit", "-qm", "c");
  return git("rev-parse", "HEAD");
};

/**
 * The fixture project's config in CONF, with `inbox.planning` on or off and EXTRA
 * merged in; its loaded config.
 * @param {boolean} planning @param {Record<string, any>} [extra]
 */
const configure = (planning, extra = {}) => {
  const raw = JSON.parse(readFileSync(join(FIXTURE, "risa.json"), "utf8"));
  raw.branches = { ...raw.branches, trunk: "main", protected: ["staging"] };
  if (planning) raw.inbox = { repo: remote, planning: true };
  else delete raw.inbox;
  for (const [k, v] of Object.entries(extra)) raw[k] = { ...raw[k], ...v };
  writeFileSync(join(conf, CONFIG_NAME), JSON.stringify(raw));
  return loadConfig({ path: join(conf, CONFIG_NAME), env }).config;
};

/** The store's copy of TOPIC's plan, written as `plans save` would. */
const storePlan = (/** @type {string} */ topic, /** @type {string} */ text) =>
  writePlans(configure(true), topic, () => ({ plan: text }), `plans: ${topic}`, { env, log: quiet });

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plan-store-readers-")));
  repo = join(root, "repo");
  conf = join(root, "conf");
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  mkdirSync(conf);
  const raw = JSON.parse(readFileSync(join(FIXTURE, "risa.json"), "utf8"));
  copyFileSync(join(FIXTURE, raw.paths.checkPlanRules), join(conf, raw.paths.checkPlanRules));
  const tiers = JSON.parse(readFileSync(join(FIXTURE, raw.paths.tierData), "utf8"));
  writeFileSync(join(conf, raw.paths.tierData), JSON.stringify({ ...tiers, waveTier: "components" }));
  env = {
    ...process.env,
    RISA_CONFIG: join(conf, CONFIG_NAME),
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MACHINE_CONFIG: join(root, "no-machine.json"),
  };
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  commit({ "README.md": "a\n" });
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  rmSync(root, { recursive: true, force: true });
});

describe("the plan check's wave cap", () => {
  const PLAN = "plans/wave-plan.md";
  const planWith = (/** @type {string} */ state) =>
    `# Plan\n\n## Status\n\n| Slice | State |\n| --- | --- |\n| 1 | merged |\n| 2 | ${state} |\n`;
  const propose = (/** @type {string} */ head) => {
    const r = spawnSync(
      "node",
      [CLI, "--propose", "--repo", repo, "--base", "main", "--head", head, "--branch", "prd/wave"],
      { encoding: "utf8", env },
    );
    expect(r.stderr).toBe("");
    return r.stdout.split("\n").slice(0, 2);
  };
  const CAPPED = ["components", "capped at components: not the last wave; the last runs full"];
  const OWN = ["full", "a file no rule covers (lib/c.mjs)"];

  it("caps a store topic's wave by the store's plan, as it does for that plan on the branch", () => {
    git("checkout", "-qb", "prd/wave");
    const head = commit({ "lib/c.mjs": "export {};\n" });
    storePlan("wave", planWith("planned"));
    // The plan only in the store: a slice left, so the full wave is capped.
    configure(true);
    expect(propose(head)).toEqual(CAPPED);
    // As the same plan on the branch caps it, with the setting off.
    configure(false);
    expect(propose(head)).toEqual(OWN); // no plan on the branch reads as the last
    const onBranch = commit({ [PLAN]: planWith("planned") });
    expect(propose(onBranch)).toEqual(CAPPED);
  });

  it("reads the branch's plan with the setting off, whatever the store holds", () => {
    git("checkout", "-qb", "prd/wave");
    const head = commit({ [PLAN]: planWith("merged"), "lib/c.mjs": "export {};\n" });
    storePlan("wave", planWith("planned"));
    configure(false);
    expect(propose(head)).toEqual(OWN);
    // On, the store's copy wins over the branch's.
    configure(true);
    expect(propose(head)).toEqual(CAPPED);
  });
});

describe("the cross-repo gate", () => {
  const planIn = (/** @type {string} */ side) =>
    `# Plan\n\n## Slice 1: At home\n\nStack: no · Reads: none · Tests: unit\n\n## Slice 2: In the side\n\nStack: no · Reads: none · Tests: unit · Repo: ${side}\n`;
  const gate = () => run(["check", "--branch", "prd/x", "--main", repo], { env, cwd: repo });
  const self = { tool: { self: true } };

  it("reads a store topic's sides from the store's plan", () => {
    git("checkout", "-qb", "prd/x");
    commit({ "lib/a.mjs": "export {};\n" });
    storePlan("x", planIn("stored"));
    configure(true, self);
    const r = gate();
    expect(r.code).toBe(1);
    expect(r.out).toContain('no repo named "stored"');
  });

  it("reads the branch's plan with the setting off, and with nothing of the topic in the store", () => {
    git("checkout", "-qb", "prd/x");
    commit({ "plans/x-plan.md": planIn("branched") });
    configure(true, self);
    expect(gate().out).toContain('no repo named "branched"');
    storePlan("x", planIn("stored"));
    configure(false, self);
    const r = gate();
    expect(r.code).toBe(1);
    expect(r.out).toContain('no repo named "branched"');
    // On, the store's copy wins.
    configure(true, self);
    expect(gate().out).toContain('no repo named "stored"');
  });
});
