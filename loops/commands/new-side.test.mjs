// commands/new.sh slice in another project, and its kept-worktree reruns. A slice whose plan
// names another project (`Repo: side`) is made in that side, from a Risa (tool.self) home
// only: the side's topic worktree and marker, then its slice worktree; an unlisted side, one
// with work off, a home that isn't Risa's own, or the side's PRD cap refuses, making nothing
// (RISA-820). A Sonnet slice's --redo reruns it on opus in its kept worktree, in a side or at
// home (RISA-2877, RISA-3444). The home and two sides (one with work
// off) are built once and shared: each case starts slices of its own, and compares the repos with
// themselves before it. The side's topic worktree, three runs of new.sh, is made by the first case
// that needs it (sideTopic), so any case runs alone too. The stub stack hook and fake pnpm, lsof, nvm and claude (a home
// slice's headless start launches the stub, a side's none: RISA-4095).
// Tests ./new.sh
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redoModel } from "../build/redo-log.ts";
import {
  buildablePrompt,
  claudeCalls,
  claudeLaunches,
  git,
  makeRepo,
  newShEnv,
  runNewSh,
} from "../test-support/new-sh-fixture.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const fields = (extra) => `Stack: no · Reads: none · Tests: unit${extra}`;
const PLAN_T = `# Plan: T

## Slice 1: In the side

${fields(" · Repo: side")}

## Slice 3: Unlisted

${fields(" · Repo: nowhere")}

## Slice 4: Work off

${fields(" · Repo: offside")}

## Slice 5: At home

${fields("")}

## Slice 6: In the side, from a home that isn't Risa's

${fields(" · Repo: side")}

## Slice 7: In the side, on Sonnet

${fields(" · Model: sonnet · Repo: side")}

## Slice 8: At home, on Sonnet

${fields(" · Model: sonnet")}
`;
const PLAN_U = `# Plan: U

## Slice 1: In the side

${fields(" · Repo: side")}
`;

describe("commands/new.sh slice in another repo (RISA-820)", () => {
  // A slice in a side is three runs of new.sh, each several node starts: one compile cache for the file.
  const compileCache = useCompileCache();
  /** A case of seven starts in the home, each three runs of new.sh: twice a case's limit. */
  const SEVEN_STARTS = scaledWait(2 * BASE.testTimeout);
  let root, home, side, off, env;
  const newSh = (...args) => runNewSh(home, env, args);
  const heads = (repo) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const dirs = (repo) => (existsSync(join(repo, ".loops")) ? readdirSync(join(repo, ".loops")).sort() : []);
  const state = () => [home, side, off].map((r) => ({ heads: heads(r), dirs: dirs(r) }));
  /** NAME's config (HOME's a Risa's own with loops/ and backlog/). */
  const repo = (dir, name, { self = false } = {}) =>
    makeRepo(dir, {
      tool: self,
      config: (raw) => ({ ...raw, name, ...(self ? { tool: { ...raw.tool, self: true } } : {}) }),
    });
  /** Commits PLAN as TOPIC's plan on a new prd/TOPIC in the home. */
  const planBranch = (topic, plan) => {
    git(home, "checkout", "-q", "-b", `prd/${topic}`, "dev");
    mkdirSync(join(home, "plans"), { recursive: true });
    writeFileSync(join(home, `plans/${topic}-plan.md`), plan);
    git(home, "add", "plans");
    git(home, "commit", "-q", "-m", `docs: plan ${topic}`);
    git(home, "checkout", "-q", "dev");
  };
  /** Slice t-1's start in the side, which makes the side's topic worktree prd/home-t: once, its run kept. */
  let started;
  const sideTopic = () => {
    if (started) return started;
    // A side's slice starts no headless session, even with a prompt that builds (RISA-4095).
    const restore = buildablePrompt(home);
    try {
      started = newSh("slice", "t", "1");
    } finally {
      restore();
    }
    expect(started.status, started.out).toBe(0);
    return started;
  };

  beforeAll(() => {
    root = realpathSync(tempDir("new-sh-cross-"));
    home = join(root, "home");
    side = join(root, "side");
    off = join(root, "offside");
    repo(home, "home", { self: true });
    repo(side, "side");
    repo(off, "offside");
    planBranch("t", PLAN_T);
    planBranch("u", PLAN_U);
    const machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: home, work: true },
          { path: side, work: true },
          { path: off, work: false },
        ],
      }),
    );
    env = newShEnv(root, { RISA_MACHINE_CONFIG: machine, RISA_WORK_SELF: "", ...compileCache(root) });
    // Each repo's config is found through the machine config, as on a real machine.
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "TRUNK",
      "RISA_CROSS_HOME",
      "RISA_WATCH_DIR",
    ])
      delete env[k];
  });
  afterAll(() => removeTemp(root));

  it("makes the side's topic worktree from its trunk, the marker, then the slice from that branch", () => {
    const r = sideTopic();
    const topicDir = join(side, ".loops/home-t");
    expect(git(topicDir, "branch", "--show-current")).toBe("prd/home-t");
    expect(git(side, "rev-parse", "prd/home-t")).toBe(git(side, "rev-parse", "dev"));
    expect(JSON.parse(readFileSync(join(side, ".loops/.cross/home-t.json"), "utf8"))).toEqual({
      home: "home",
      homeMain: home,
      topic: "t",
    });
    const sliceDir = join(side, ".loops/home-t-1");
    expect(git(sliceDir, "branch", "--show-current")).toBe("slice/home-t/1");
    expect(git(side, "rev-parse", "slice/home-t/1")).toBe(git(side, "rev-parse", "prd/home-t"));
    expect(r.out).toContain(`Worktree home-t-1 ready (no stack) at ${sliceDir} on slice/home-t/1`);
    expect(r.out).toContain(
      `  risa         ${join(home, ".loops/t")}/bin/risa (the topic's Risa; plain risa runs the pinned release)`,
    );
    // The side's topic worktree is the home orchestrator's: no orchestrator line.
    expect(r.out).not.toContain("Start its orchestrator");
    // Nothing in the home.
    expect(heads(home)).not.toContain("slice/t/1");
    expect(dirs(home)).not.toContain("t-1");
    expect(
      claudeCalls(root).filter((c) => c.args[0] === "--bg" && c.args.join(" ").includes("home-t")),
    ).toEqual([]);
  });

  it("refuses an unlisted side, a side with work off, and a home that isn't Risa's, with one line, making nothing", () => {
    const before = state();
    const one = (r, text) => {
      expect(r.status, r.out).toBe(1);
      expect(r.err.trim().split("\n"), r.out).toHaveLength(1);
      expect(r.err).toContain(text);
    };
    one(newSh("slice", "t", "3"), 'lists no repo named "nowhere"');
    one(newSh("slice", "t", "4"), "slice: the work switch is off");
    const cfg = join(home, "risa.json");
    const saved = readFileSync(cfg, "utf8");
    const raw = JSON.parse(saved);
    delete raw.tool.self;
    writeFileSync(cfg, JSON.stringify(raw));
    try {
      one(newSh("slice", "t", "6"), "refused: slice t-6: Repo: side is another project");
    } finally {
      writeFileSync(cfg, saved);
    }
    expect(state()).toEqual(before);
  });

  it("counts the side's topic worktree toward the side's PRD cap", () => {
    sideTopic();
    const cap = join(side, ".loops/.prd-cap");
    writeFileSync(cap, "1\n");
    try {
      const before = state();
      const r = newSh("slice", "u", "1");
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain("already 1 PRD worktrees (cap 1;");
      expect(state()).toEqual(before);
    } finally {
      rmSync(cap);
    }
  });

  it(
    "reuses the side's topic worktree for a later slice, and reruns a Sonnet one there on --redo, fresh on opus (RISA-2877)",
    () => {
      sideTopic();
      const head = git(side, "rev-parse", "prd/home-t");
      let r = newSh("slice", "t", "7");
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toContain("Worktree home-t ready");
      expect(git(side, "rev-parse", "prd/home-t")).toBe(head);
      expect(r.out).toContain(`${join(home, ".loops/t")}/bin/risa`);
      const attempt = git(side, "rev-parse", "slice/home-t/7");
      r = newSh("slice", "t", "7", "--redo", "check-failed-twice");
      expect(r.status, r.out).toBe(0);
      // The side's rerun log names it, so its start (and any later one) is on opus.
      expect(redoModel(side, "home-t", 7, {})).toBe("opus");
      expect(redoModel(home, "t", 7, {})).toBe(null);
      expect(git(side, "rev-parse", "sonnet-attempt/home-t/7")).toBe(attempt);
      expect(git(join(side, ".loops/home-t-7"), "branch", "--show-current")).toBe("slice/home-t/7");
      // The kept worktree's ready lines (RISA-3444): the agent is spawned on the rerun's model.
      const wt = join(side, ".loops/home-t-7");
      expect(r.out).toContain(
        `Worktree home-t-7 ready (kept from its sonnet attempt, tag sonnet-attempt/home-t/7) at ${wt}`,
      );
      expect(r.out).toContain("spawn its agent on opus");
      expect(r.out).toContain(`${join(home, ".loops/t")}/bin/risa`);
    },
    SEVEN_STARTS,
  );

  it("reruns a home Sonnet slice on its kept worktree: on opus, its attempt tagged, no second worktree (RISA-3444)", () => {
    let r = newSh("slice", "t", "8");
    expect(r.status, r.out).toBe(0);
    const wt = join(home, ".loops/t-8");
    const attempt = git(home, "rev-parse", "slice/t/8");
    const worktrees = () => git(home, "worktree", "list", "--porcelain");
    const before = worktrees();
    r = newSh("slice", "t", "8", "--redo", "check-failed-twice");
    expect(r.status, r.out).toBe(0);
    // Every slice starts headless now: the rerun line names its model and its attempt's tag.
    expect(r.out).toContain(
      "slice 8 of t reruns on opus (check-failed-twice); its sonnet attempt is tag sonnet-attempt/t/8",
    );
    expect(git(wt, "branch", "--show-current")).toBe("slice/t/8");
    // At home: no side's Risa line.
    expect(r.out).not.toContain("bin/risa");
    expect(worktrees()).toBe(before);
    expect(git(home, "rev-parse", "slice/t/8")).toBe(attempt);
    expect(redoModel(home, "t", 8, {})).toBe("opus");
  });

  it("makes a slice with no Repo in the home, as before, its headless session on the stub claude (RISA-4095)", () => {
    const restore = buildablePrompt(home);
    let r;
    try {
      r = newSh("slice", "t", "5");
    } finally {
      restore();
    }
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("started headless: slice-t-5");
    // Its launch: the plan's default model, the slice's own prompt.
    const launches = claudeLaunches(root, "slice-t-5");
    expect(launches).toHaveLength(1);
    const { args } = launches[0];
    expect(args[args.indexOf("--model") + 1]).toBe("opus");
    expect(args.some((a) => a.includes("slice prompt for t-5"))).toBe(true);
    expect(git(join(home, ".loops/t-5"), "branch", "--show-current")).toBe("slice/t/5");
    expect(r.out).not.toContain("bin/risa");
    expect(dirs(side)).not.toContain("home-t-5");
  });
});
