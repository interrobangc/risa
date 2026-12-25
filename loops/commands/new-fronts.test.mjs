// ./new.sh when its front fails (rewrite-workshop-20): a front's failure is never read as its answer. A word
// that throws, or ends well without its whole answer, ends the script with nothing made: no worktree, no
// branch, the slot and the slice's claim given back. The front is broken in the fixture's copy, a word at a time.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readClaims } from "../scheduling/slice-claims.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(2 * BASE.testTimeout) });

const PLAN = `# Plan: T\n\n${[1, 2, 3, 4]
  .map((n) => `## Slice ${n}: Part ${n}\n\nStack: ${n === 4 ? "yes" : "no"} · Reads: none · Tests: unit\n`)
  .join("\n")}`;

describe("new.sh, its front failing", () => {
  const compileCache = useCompileCache();
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);
  const newSh = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ more = {}) =>
    runNewSh(repo, { ...env, ...more }, args);
  /** The front as CHANGE makes it, for RUN; then as it was. @template T @param {(text: string) => string} change @param {() => T} run */
  const broken = (change, run) => {
    const path = join(repo, "loops/commands/new-front.ts");
    const was = readFileSync(path, "utf8");
    expect(change(was)).not.toBe(was);
    writeFileSync(path, change(was));
    try {
      return run();
    } finally {
      writeFileSync(path, was);
    }
  };
  /** WORD throws; every other word as it is. */
  const thrown = (/** @type {string} */ word) => (/** @type {string} */ text) =>
    `if (process.argv[2] === ${JSON.stringify(word)}) throw new Error("broken on purpose");\n${text}`;
  /** WORD ends well having written SAYS on its answer's descriptor. */
  const saying = (/** @type {string} */ word, /** @type {string} */ says) => (/** @type {string} */ text) =>
    `if (process.argv[2] === ${JSON.stringify(word)}) { (await import("node:fs")).writeSync(3, ${JSON.stringify(says)}); process.exit(0); }\n${text}`;
  const branches = () => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const slots = () =>
    existsSync(tree(".slots"))
      ? readdirSync(tree(".slots")).filter((n) => existsSync(tree(`.slots/${n}/name`)))
      : [];
  const claims = () => readClaims(join(root, "queue")).map((c) => c.path);
  const tmpLeft = () => readdirSync(join(root, "tmp")).filter((f) => /^risa-(slice-start|side-plan)/.test(f));

  beforeAll(() => {
    root = tempDir("new-fronts-");
    repo = join(root, "repo");
    for (const dir of ["home", "tmp"]) mkdirSync(join(root, dir));
    env = newShEnv(root, {
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      RISA_MAIN: repo,
      RISA_MACHINE_CONFIG: "",
      RISA_SLICE_QUEUE: join(root, "queue"),
      ...compileCache(root),
    });
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
    mkdirSync(join(repo, "plans"), { recursive: true });
    writeFileSync(join(repo, "plans/t-plan.md"), PLAN);
    git(repo, "add", "plans");
    git(repo, "commit", "-q", "-m", "docs: plan t");
    git(repo, "branch", "prd/t", "dev");
  });
  afterAll(() => removeTemp(root));

  /** Nothing of NAME on BRANCH: no folder, no branch, no slot, no claim, no temp file of the start's. */
  const nothingOf = (/** @type {string} */ name, /** @type {string} */ branch) => {
    expect(existsSync(tree(name))).toBe(false);
    expect(branches().split("\n")).not.toContain(branch);
    expect(slots()).toEqual([]);
    expect(claims()).toEqual([]);
    expect(tmpLeft()).toEqual([]);
  };

  it.for([
    ["first", ["prd", "kit"], "kit", "prd/kit"],
    ["first", ["slice", "t", "1"], "t-1", "slice/t/1"],
    ["slice", ["slice", "t", "1"], "t-1", "slice/t/1"],
    ["add", ["prd", "kit"], "kit", "prd/kit"],
    ["add", ["slice", "t", "1"], "t-1", "slice/t/1"],
    ["add", ["slice", "t", "4"], "t-4", "slice/t/4"],
  ])("%s throwing ends new.sh %j with nothing made", ([word, args, name, branch]) => {
    const r = broken(thrown(/** @type {string} */ (word)), () => newSh(/** @type {string[]} */ (args)));
    expect(r.status, r.out).toBe(1);
    expect(r.err).toContain("broken on purpose");
    expect(r.stdout).not.toMatch(/Worktree .* ready/);
    nothingOf(/** @type {string} */ (name), /** @type {string} */ (branch));
  });

  it.for([
    ["first", "", ["prd", "kit"], "kit", "prd/kit"],
    ["first", "do=make\nname=kit\nbranch=prd/kit\nbase=dev\nstack=0\n", ["prd", "kit"], "kit", "prd/kit"],
    [
      "slice",
      "do=make\nname=t-1\nbranch=slice/t/1\nbase=prd/t\nstack=0\n",
      ["slice", "t", "1"],
      "t-1",
      "slice/t/1",
    ],
  ])(
    "%s ending well with %j and no more is not its answer: nothing made",
    ([word, says, args, name, branch]) => {
      const change = saying(/** @type {string} */ (word), /** @type {string} */ (says));
      const r = broken(change, () => newSh(/** @type {string[]} */ (args)));
      expect(r.status, r.out).toBe(1);
      expect(r.err).toContain(`new: new-front.ts ${word} ended without its whole answer; nothing was made`);
      nothingOf(/** @type {string} */ (name), /** @type {string} */ (branch));
    },
  );

  it("the wait throwing, or ending without its answer, starts no slice and gives the claim back", () => {
    // The budget one slice, held by another's claim: the start has a wait to make.
    const held = {
      RISA_LOAD_GATE: "",
      RISA_LOAD_BUSY: "100000",
      RISA_MAX_SLICES: "1",
      RISA_SLICE_WAIT: "2",
      RISA_LOAD_POLL: "1",
    };
    const other = join(repo, ".loops/other-1");
    const budget = join(repo, "loops/scheduling/slice-budget.ts");
    const claim = (/** @type {string} */ flag) => {
      const args = [
        budget,
        ...(flag === "--claim" ? ["--main", repo] : []),
        flag,
        other,
        "--state",
        join(root, "queue"),
      ];
      expect(runGroup("node", args, { cwd: repo, env: { ...env, ...held }, encoding: "utf8" }).status).toBe(
        0,
      );
    };
    claim("--claim");
    for (const change of [thrown("wait"), saying("wait", "said=1\n")]) {
      const r = broken(change, () => newSh(["slice", "t", "2"], held));
      expect(r.status, r.out).toBe(1);
      expect(existsSync(tree("t-2"))).toBe(false);
      expect(branches().split("\n")).not.toContain("slice/t/2");
      expect(claims()).toEqual([other]);
      expect(readdirSync(join(root, "queue")).filter((f) => /^\d{12}-\d+$/.test(f))).toEqual([]);
      expect(tmpLeft()).toEqual([]);
    }
    claim("--release");
  });

  it("the row's flags unread leave the row unmarked and say so; the worktree stands", () => {
    const r = broken(thrown("row-flags"), () => newSh(["prd", "rowed"]));
    expect(existsSync(tree("rowed"))).toBe(true);
    expect(r.out).not.toMatch(/ERR_MODULE/);
    expect(r.status, r.out).toBe(0);
  });
});
