// landing/land.sh's cross-repo gates (landing/cross-gate.ts), on the land fixture's throwaway
// repo (test-support/land-fixture.mjs). The home gate: the fixture repo as the tool's own
// (`tool.self`), its prd/ branch carrying a plan with a slice in `side`, a second
// throwaway repo the temp machine config lists. The side gate: the fixture repo as
// a side (a marker for its branch), its home a third throwaway repo with the
// topic's landing and release tags. Each refusal, each pass, and a branch with
// neither, untouched.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { homeGate, run as gateRun } from "./cross-gate.ts";
import { recordVerdict } from "../review/door.ts";
import {
  root,
  repo,
  git,
  commit,
  config,
  landWith,
  branch,
  GH_CI,
  useLandRepo,
} from "../test-support/land-fixture.mjs";

useLandRepo();

/** git in DIR. @param {string} dir @param {string[]} a */
const gitIn = (dir, ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** A throwaway repo at root/NAME on trunk `main`, its risa.json the fixture's with NAME and PREFIXES. */
const project = (/** @type {string} */ name, /** @type {Record<string, string>} */ prefixes = {}) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const cfg = {
    ...base,
    name,
    branches: {
      ...base.branches,
      trunk: "main",
      protected: ["staging"],
      prefixes: { ...base.branches.prefixes, ...prefixes },
    },
  };
  gitIn(root, "init", "-q", "-b", "main", dir);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
  ])
    gitIn(dir, "config", k, v);
  writeFileSync(join(dir, "risa.json"), `${JSON.stringify(cfg, null, 2)}\n`);
  writeFileSync(join(dir, ".git", "info", "exclude"), ".loops/\n");
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-qm", "base");
  return dir;
};

/** Writes FILES in DIR and commits them. @param {string} dir @param {Record<string, string>} files */
const commitIn = (dir, files, msg = "work") => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-qm", msg);
  return gitIn(dir, "rev-parse", "HEAD");
};

const out = (/** @type {{ stdout: string, stderr: string }} */ r) => r.stdout + r.stderr;
const passed = (/** @type {{ stdout: string }} */ r) => r.stdout.includes("every refusal passed");
/**
 * The gates in process, as land.sh runs them (`cross-gate.ts check`) for prd/throwaway-x:
 * its output and exit code. Each refusal and pass below that one landing already
 * proves through land.sh's wiring runs here.
 * @param {Record<string, string>} extra
 */
const gate = (extra) =>
  gateRun(["check", "--branch", "prd/throwaway-x", "--main", repo], {
    env: { ...process.env, ...extra },
    cwd: repo,
  });

// What the force path reads before the gates: no CI verdicts, no brake, no notices.
const ciEnv = () => {
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  return {
    GH_CI: join(root, "gh-ci.mjs"),
    GH_CI_FIXTURE: join(root, "fixture.json"),
    RISA_CI_POLL: "0",
    RISA_LOAD_GATE: "off",
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_SKEPTIC_DIR: join(root, "skeptic"),
    RISA_RELEASES_DIR: join(root, "releases"),
  };
};

beforeEach(() => writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n"));

describe("the home gate", () => {
  const plan = `# Plan

## Slice 1: At home

Stack: no · Reads: none · Tests: unit

## Slice 2: In the side

Stack: no · Reads: none · Tests: unit · Repo: side
`;
  let side = "";
  let wt = "";
  let env = {};
  const sideBranch = "feature/fixture-throwaway-x";
  const land = (/** @type {string[]} */ args = [], extra = {}) => landWith({ ...env, ...extra }, ...args);

  beforeEach(() => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, JSON.stringify({ ...raw, tool: { ...raw.tool, self: true } }, null, 2));
    side = project("side", { prd: "feature/", slice: "task/" });
    gitIn(side, "branch", sideBranch);
    wt = join(side, ".loops", "fixture-throwaway-x");
    gitIn(side, "worktree", "add", "-q", wt, sideBranch);
    commitIn(wt, { "side.txt": "s" });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: side, work: true }] }));
    env = { ...ciEnv(), RISA_MACHINE_CONFIG: machine };
    branch({ "plans/throwaway-x-plan.md": plan });
  });

  it("passes a clean, synced side with no full check record: the side's own PR runs its tests", () => {
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(passed(r)).toBe(true);
    expect(existsSync(join(gitIn(wt, "rev-parse", "--absolute-git-dir"), "side-checked"))).toBe(false);
  });

  it("refuses while the side's branch lags its trunk: sync there", () => {
    commitIn(side, { "trunk.txt": "t" }, "trunk moves");
    const r = gate(env);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`land: side side (${wt}) lags its trunk main:`);
    expect(r.out).toContain("bin/risa sync`");
  });

  it("refuses while the side's worktree is dirty", () => {
    writeFileSync(join(wt, "side.txt"), "changed");
    const r = land();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`land: side side (${wt}) has uncommitted changes: commit them, then`);
    expect(r.stderr).not.toContain("check`");
  });

  it("refuses a side this machine doesn't list, and a side with no branch yet", () => {
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [] }));
    expect(gate(env)).toMatchObject({ code: 1, out: expect.stringContaining(`lists no repo named "side"`) });
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: side, work: true }] }));
    gitIn(side, "worktree", "remove", "--force", wt);
    gitIn(side, "branch", "-D", sideBranch);
    expect(gate(env)).toMatchObject({
      code: 1,
      out: expect.stringContaining(`has no branch ${sideBranch}: start its slices`),
    });
  });

  describe("with no branch in the side", () => {
    /** The plan with slice 3 (the home's) and a _Status_ table of STATES, slice 1's first. */
    const withStates = (/** @type {(string | null)[]} */ ...states) =>
      `${plan}
## Slice 3: At home, later

Stack: no · Reads: none · Tests: unit

## Status

| Slice | State |
| ----- | ----- |
${states.flatMap((s, i) => (s === null ? [] : [`| ${i + 1} | ${s} |`])).join("\n")}
`;
    const at = (/** @type {string} */ planText) => {
      const homeConfig = loadConfig({ path: config, env: { ...process.env, ...env } }).config;
      const topic = "throwaway-x";
      return homeGate({ homeMain: repo, topic, planText, homeConfig, env: { ...process.env, ...env } });
    };
    const refused = {
      refusal: expect.stringContaining(`has no branch ${sideBranch}: start its slices`),
      notes: [],
    };

    beforeEach(() => {
      gitIn(side, "worktree", "remove", "--force", wt);
      gitIn(side, "branch", "-D", sideBranch);
    });

    it("lands an early wave while the side's slices haven't started, and names them", () => {
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "plans/throwaway-x-plan.md": withStates("merged", "todo", "not started") }, "states");
      git("checkout", "-q", "dev");
      const r = land();
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout.split("\n")).toContain(
        "cross-repo gate: side side waits for a later landing (not started: slice 2)",
      );
      expect(passed(r)).toBe(true);
    });

    it("refuses the last landing, a started side, and a state that doesn't read", () => {
      expect(at(withStates("merged", "todo", "todo")).refusal).toBeNull();
      expect(at(withStates("merged", "todo", "merged")), "the home's last landing").toEqual(refused);
      expect(at(withStates("merged", "todo")), "no row for the home's later slice").toEqual(refused);
      expect(at(withStates("merged", "started", "todo")), "started").toEqual(refused);
      expect(at(withStates("merged", "?", "todo")), "an unknown state").toEqual(refused);
      expect(at(withStates("merged", null, "todo")), "no row for the side's slice").toEqual(refused);
    });

    it("trusts the branches over rows that lag them: a home slice merged, a side slice started", () => {
      const early = withStates("merged", "todo", "started");
      expect(at(early).refusal).toBeNull();
      gitIn(side, "branch", "task/fixture-throwaway-x/2");
      expect(at(early)).toEqual(refused);
      gitIn(side, "branch", "-D", "task/fixture-throwaway-x/2");
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "lib/late.txt": "3" }, "feat(throwaway-x): later (slice 3)");
      git("checkout", "-q", "dev");
      expect(at(early)).toEqual(refused);
    });
  });

  it("judges a side with a branch in full, also when its slices read not started", () => {
    git("checkout", "-q", "prd/throwaway-x");
    const table = "## Status\n\n| Slice | State |\n| --- | --- |\n| 1 | todo |\n| 2 | todo |\n";
    commit({ "plans/throwaway-x-plan.md": `${plan}\n${table}` }, "states");
    git("checkout", "-q", "dev");
    writeFileSync(join(wt, "side.txt"), "changed");
    const r = gate(env);
    expect(r.code).toBe(1);
    expect(r.out).toContain("has uncommitted changes");
  });

  it("--force with a skeptic's go keeps the gate; --force --by-user skips it, and says so", () => {
    writeFileSync(join(wt, "side.txt"), "changed");
    const id = recordVerdict(join(root, "skeptic"), {
      kind: "land",
      verdict: "go",
      why: "the failure is unrelated",
      topic: "throwaway-x",
      tip: git("rev-parse", "prd/throwaway-x"),
      action: "force",
    }).id;
    let r = land(["--force", "--skeptic", id]);
    expect(r.stdout).toContain("--force: skeptic");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("has uncommitted changes");
    r = land(["--force"]);
    expect(r.status).toBe(1);
    r = land(["--force", "--by-user"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("the cross-repo gate was skipped (--force --by-user): land: side side");
    expect(passed(r)).toBe(true);
  });
});

describe("the side gate", () => {
  let home = "";
  const land = (/** @type {string[]} */ args = []) => landWith(ciEnv(), "--no-review", "--by-user", ...args);
  const pin = (/** @type {string} */ v) => {
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "risa.json": `${JSON.stringify({ risaVersion: v })}\n` }, `pin ${v}`);
    git("checkout", "-q", "dev");
  };

  beforeEach(() => {
    home = project("throwaway");
    gitIn(home, "tag", "v0.1.0");
    gitIn(home, "checkout", "-qb", "prd/x");
    commitIn(home, { "loops/x.mjs": "x" });
    gitIn(home, "checkout", "-q", "main");
    mkdirSync(join(repo, ".loops", ".cross"), { recursive: true });
    writeFileSync(
      join(repo, ".loops", ".cross", "throwaway-x.json"),
      JSON.stringify({ home: "throwaway", homeMain: home, topic: "x" }),
    );
    branch({ "README.md": "side work" });
    pin("0.1.0");
  });

  it("refuses before the home's landing, then on a tag that lacks it, then on a release not installed; then passes", () => {
    const r = land();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `land: prd/throwaway-x is a side of throwaway's x, and main there holds no landing of prd/x: land the home first`,
    );

    // The rest in process: the landing above proves land.sh's wiring of a side's refusal.
    const env = ciEnv();
    gitIn(home, "merge", "-q", "--no-ff", "-m", "land x", "prd/x");
    const landing = gitIn(home, "rev-parse", "main").slice(0, 8);
    let g = gate(env);
    expect(g.code).toBe(1);
    expect(g.out).toContain(`its risaVersion 0.1.0 (v0.1.0) doesn't contain the home's landing ${landing}`);

    pin("0.2.0");
    expect(gate(env).out).toContain("its risaVersion 0.2.0 has no tag v0.2.0");
    gitIn(home, "tag", "v0.2.0");
    g = gate(env);
    expect(g.code).toBe(1);
    expect(g.out).toContain(
      `its risaVersion 0.2.0 isn't installed (${join(root, "releases", "v0.2.0")}): \`risa install 0.2.0\``,
    );

    mkdirSync(join(root, "releases", "v0.2.0"), { recursive: true });
    expect(gate(env)).toEqual({ out: "", code: 0 });

    // In a landing's own worktree the pin read is the landing's, whatever the builder bumps meanwhile.
    git("branch", "landing/prd/throwaway-x", "prd/throwaway-x");
    pin("0.3.0");
    expect(gate(env).code).toBe(1);
    const own = ["check", "--branch", "prd/throwaway-x", "--ref", "landing/prd/throwaway-x", "--main", repo];
    expect(gateRun(own, { env: { ...process.env, ...env }, cwd: repo })).toEqual({ out: "", code: 0 });
  });
});

describe("a branch with no side and no marker", () => {
  it("passes the gate untouched, also in the tool's own repo", () => {
    branch({ "README.md": "plain" });
    const r = landWith(ciEnv());
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).not.toMatch(/cross|side/);
    // The tool's own repo in process: the landing above proves land.sh prints a pass's notes alone.
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, JSON.stringify({ ...raw, tool: { ...raw.tool, self: true } }, null, 2));
    expect(gate(ciEnv())).toEqual({ out: "", code: 0 });
  });
});
