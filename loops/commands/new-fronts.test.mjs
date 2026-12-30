// ./new.sh when its front fails (rewrite-workshop-20): a front's failure is never read as its answer. A word
// that throws, or ends well without its whole answer, ends the script with nothing made: no worktree, no
// branch, the slot and the slice's claim given back. The front is broken in the fixture's copy, a word at a time.
// With them, the ends no front makes: a failed install, a stack that won't come up, a signal in the slot wait.
// Of the held items, RISA-3164 is the dispatcher's (no run of new.sh meets it); RISA-3825 and RISA-4227 keep
// today's answer and are named at their cases.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readClaims } from "../scheduling/slice-claims.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(2 * BASE.testTimeout) });

const PLAN = `# Plan: T\n\n${[1, 2, 3, 4]
  .map((n) => `## Slice ${n}: Part ${n}\n\nStack: ${n === 4 ? "yes" : "no"} · Reads: none · Tests: unit\n`)
  .join("\n")}`;

/** A load of one, in a file of ROOT's: with the gate on, a start waits over the machine's own (RISA-6117). */
const calm = (/** @type {string} */ root) => {
  const file = join(root, "calm-load");
  writeFileSync(file, "1 1 1\n");
  return file;
};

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
  const leased = () => slots().map((n) => readFileSync(tree(`.slots/${n}/name`), "utf8").trim());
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
      RISA_LOAD_FILE: calm(root),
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

  /** A pnpm that fails, first on the PATH. */
  const failingInstall = () => {
    const bin = join(root, "failbin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    return { PATH: `${bin}:${env.PATH}` };
  };

  // Held, today's answer kept (RISA-3825): a failed install leaves the worktree and its branch, which a later
  // start takes for a ready one. No slot is left leased to it.
  it("a failed install ends the start with 1, the worktree and its branch left, no slot its own (RISA-3825)", () => {
    const r = newSh(["prd", "broke"], { ...failingInstall(), RISA_MAX_PRDS: "40" });
    expect(r.status, r.out).toBe(1);
    expect(r.stdout).not.toMatch(/Worktree .* ready/);
    expect(leased()).not.toContain("broke");
    expect(existsSync(tree("broke"))).toBe(true);
    expect(branches().split("\n")).toContain("prd/broke");
  });

  // Held, today's answer kept (RISA-4227): a stack that won't come up ends the start with 1, the slot given
  // back, the bare worktree left and no session started.
  it("a stack that won't come up ends the start with 1, its slot given back, the worktree left (RISA-4227)", () => {
    const r = newSh(["--stack", "slice", "t", "3"], { SAMPLE_STACK_FAIL: "up:t-3" });
    expect(r.status, r.out).toBe(1);
    expect(r.stdout).not.toMatch(/Worktree .* ready/);
    expect(leased()).not.toContain("t-3");
    expect(claims()).toEqual([]);
    expect(existsSync(tree("t-3"))).toBe(true);
    expect(existsSync(join(tree("t-3"), ".sample-stack"))).toBe(false);
  });

  // The signal goes once new.sh itself has said it waits (never on the queue file alone, which stands a
  // moment before the script's trap does: RISA-5284's race).
  it("TERM, then INT, in the wait for a slice slot ends the start: no claim taken, no process left, its queue file dropped by the next to wait", async () => {
    const held = {
      RISA_LOAD_GATE: "",
      RISA_LOAD_FILE: calm(root),
      RISA_MAX_SLICES: "1",
      RISA_SLICE_WAIT: "600",
      RISA_SLICE_WAIT_EVERY: "600",
      RISA_LOAD_POLL: "1",
    };
    const queue = join(root, "queue");
    const other = join(repo, ".loops/other-1");
    const budget = join(repo, "loops/scheduling/slice-budget.ts");
    const claim = (/** @type {string[]} */ ...flags) =>
      expect(
        runGroup("node", [budget, ...flags, other, "--state", queue], {
          cwd: repo,
          env: { ...env, ...held },
          encoding: "utf8",
        }).status,
      ).toBe(0);
    const waiters = () => readdirSync(queue).filter((f) => /^\d{12}-\d+$/.test(f));
    claim("--main", repo, "--claim");
    let before = "";
    for (const [sig, n] of [
      ["TERM", "2"],
      ["INT", "1"],
    ]) {
      const child = spawnGroup("bash", [join(repo, "loops/commands/new.sh"), "slice", "t", n], {
        cwd: repo,
        env: { ...env, ...held },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let said = "";
      const waits = new Promise((done) => {
        for (const stream of [child.stdout, child.stderr])
          stream?.on("data", (d) => {
            said += d;
            if (/waiting up to 600s for a slot/.test(said)) done(true);
          });
      });
      const ended = new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
      await waits;
      // Today's answer, the shell's before the cut too: a start ended in its wait leaves its queue file, which
      // the next start to wait drops as a waiter that is gone.
      expect(waiters()).toHaveLength(1);
      const [file] = waiters();
      expect(file).not.toBe(before);
      before = file;
      // INT as a terminal sends it, to the whole group; TERM to the script alone, the pid its queue file names.
      const pid = Number(file.split("-")[1]);
      process.kill(sig === "INT" ? -(/** @type {number} */ (child.pid)) : pid, `SIG${sig}`);
      expect(await ended).not.toBe(0);
      expect(claims()).toEqual([other]);
      expect(existsSync(tree(`t-${n}`))).toBe(false);
      expect(branches().split("\n")).not.toContain(`slice/t/${n}`);
      await vi.waitFor(
        () => {
          const ps = runGroup("ps", ["-axo", "command"], { encoding: "utf8" }).stdout;
          expect(ps.split("\n").filter((l) => l.includes(`${repo}/loops`))).toEqual([]);
        },
        { timeout: scaledWait(10_000) },
      );
      expect(waiters()).toEqual([file]);
    }
    claim("--release");
  });
});
