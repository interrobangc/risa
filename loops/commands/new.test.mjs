// commands/new.sh slice reads the slice's section from the committed plan on the prd/ tip: a
// slice whose heading is only in the working tree's plan is refused, no branch made
// (RISA-1015); once committed it starts, and a topic with no plan file starts as
// before. prd.sh's <command> --help prints that command's usage and its commands/new.sh
// wrappers refuse an unknown flag, making nothing (RISA-1086). A new slice of a topic
// flagged replan in the registry is refused, taking no slot; an unflagged topic, no
// registry, or a resumed slice branch starts as before (RISA-998); a replan check that
// crashes refuses too, making nothing (RISA-3565). Without inbox.planning no worktree pulls a
// plan. A new slice whose prompt builds launches its headless session on the stub claude, never
// the real one (RISA-4095). A slice in another project and the kept-worktree reruns are
// new-side.test.mjs's, a branch behind the trunk new-forward.test.mjs's, a store topic
// new-store.test.mjs's, origin's trunk new-origin.test.mjs's. Each has a throwaway repo with
// the stub stack hook and fake pnpm, lsof, nvm and claude (test-support/new-sh-fixture.ts).
// Tests ./new.sh
import {
  chmodSync,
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
import { useCompileCache } from "../test-support/compile-cache.ts";
import {
  buildablePrompt,
  claudeCalls,
  claudeLaunches,
  git,
  makeRepo,
  newShEnv,
  runNewSh,
} from "../test-support/new-sh-fixture.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

// The cases' node starts share one compile cache (CI's own where it set one): a start is a dozen of
// them, half of each one's CPU spent compiling (RISA-5599).
const compileCache = process.env.NODE_COMPILE_CACHE ? () => ({}) : useCompileCache();

const PLAN = `# Plan: T

## Slice 1: First

Stack: no · Reads: none · Tests: unit
`;
const SLICE_2 = `
## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Check: loops/x.test.mjs
`;

describe("commands/new.sh slice and the committed plan", () => {
  let root, main, loops, env;
  const newSh = (...args) => runNewSh(main, env, args);
  const newSlice = (topic, n) => newSh("slice", topic, String(n));
  const prdSh = (...args) => runNewSh(main, env, args, "loops/commands/cli.ts");
  const heads = () => git(main, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const loopsDirs = () => (existsSync(loops) ? readdirSync(loops).sort() : []);
  const branch = (b) => git(main, "branch", "--list", b);

  beforeAll(() => {
    root = realpathSync(tempDir("new-sh-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    env = newShEnv(root, { ...compileCache(root), TRUNK: "dev" });
    env.RISA_CONFIG = makeRepo(main, { tool: true, files: { "plans/t-plan.md": PLAN } });
    for (const b of ["prd/t", "prd/r", "prd/q"]) git(main, "branch", b);
    git(main, "checkout", "-q", "prd/t");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("refuses a slice whose section is only in the working tree's plan, then starts it once committed", () => {
    writeFileSync(join(main, "plans/t-plan.md"), PLAN + SLICE_2);
    let r = newSlice("t", 2);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(
      'refused: slice t-2: no "Slice 2" section in the committed plan (prd/t:plans/t-plan.md); commit the plan first',
    );
    expect(branch("slice/t/2")).toBe("");
    expect(existsSync(join(loops, "t-2"))).toBe(false);

    git(main, "commit", "-q", "-am", "docs: plan slice 2");
    r = newSlice("t", 2);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("refused");
    // prd/t is ahead of dev, not behind: no behind line (RISA-1471).
    expect(r.out).not.toMatch(/behind dev/);
    expect(branch("slice/t/2")).not.toBe("");
    expect(existsSync(join(loops, "t-2"))).toBe(true);
  });

  it("makes a stackless review worktree from the trunk, keeping an existing review branch's commits (RISA-3776)", () => {
    const wt = join(loops, "review-demo");
    let r = newSh("review", "demo");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("(no stack)");
    expect(git(wt, "branch", "--show-current")).toBe("review/demo");
    expect(git(main, "rev-parse", "review/demo")).toBe(git(main, "rev-parse", "dev"));

    git(wt, "commit", "-q", "--allow-empty", "-m", "feat: by hand");
    const kept = git(wt, "rev-parse", "HEAD");
    git(main, "worktree", "remove", "--force", wt);
    r = newSh("review", "demo");
    expect(r.status, r.out).toBe(0);
    expect(git(wt, "rev-parse", "HEAD")).toBe(kept);

    r = newSh("--stack", "review", "other");
    expect(r.status, r.out).not.toBe(0);
    expect(branch("review/other")).toBe("");

    r = newSh("nonsense", "other");
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/kind must be .*review/);
  });

  it("refuses a topic that starts with a dash, making no worktree and no branch (RISA-1070)", () => {
    const before = { heads: heads(), dirs: loopsDirs() };
    for (const [kind, topic] of [
      ["plan", "--help"],
      ["plan", "-x"],
      ["prd", "-a"],
    ]) {
      const r = newSh(kind, topic);
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(
        `refused: topic "${topic}": lowercase letters, digits and dashes, starting with a letter or digit`,
      );
    }
    expect(heads()).toBe(before.heads);
    expect(loopsDirs()).toEqual(before.dirs);
  });

  it("runs no plan pull for a prd or plan worktree without inbox.planning, risa plan <topic> starting one", () => {
    for (const [kind, topic, dir] of [
      ["prd", "x", "x"],
      ["plan", "y-1", "plan-y-1"],
      ["prd", "fixes-z", "fixes-z"],
    ]) {
      const r = kind === "plan" ? prdSh(kind, topic) : newSh("--no-stack", kind, topic);
      expect(r.status, r.out).toBe(0);
      if (kind === "plan") {
        expect(r.out).toContain("Start its planning session");
        expect(branch(`plan/${topic}`)).not.toBe("");
      }
      expect(r.out).not.toMatch(/pull|new store topic/);
      const gitDir = git(join(loops, dir), "rev-parse", "--absolute-git-dir");
      expect(existsSync(join(gitDir, "risa-plans"))).toBe(false);
    }
  });

  it("prints a command's usage for <command> --help or -h, making nothing (RISA-1086)", () => {
    const before = { heads: heads(), dirs: loopsDirs() };
    for (const [args, line] of [
      [["plan", "--help"], /^ {4}plan <topic> \[--open\]/m],
      [["slice", "-h"], /^ {4}slice <topic> <n> /m],
      [["land", "--help"], /^ {4}land <topic> \[-m subject\]/m],
    ]) {
      const r = prdSh(...args);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toMatch(line);
      // Only that command's lines, not the whole text.
      expect(r.stdout).not.toContain("See what's going on");
      expect(r.out).not.toContain("refused");
    }
    expect(heads()).toBe(before.heads);
    expect(loopsDirs()).toEqual(before.dirs);
  });

  it("refuses an unknown flag to plan, start, slice and hotfix, making nothing (RISA-1086)", () => {
    const before = { heads: heads(), dirs: loopsDirs() };
    for (const [args, flag] of [
      [["plan", "--bogus", "topic"], "--bogus"],
      [["start", "-x"], "-x"],
      [["slice", "t", "3", "--stack"], "--stack"],
      [["hotfix", "h-1", "--nope"], "--nope"],
    ]) {
      const r = prdSh(...args);
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(`${args[0]}: unknown flag ${flag}`);
      expect(r.out).toMatch(new RegExp(`^ {4}${args[0]} <`, "m"));
    }
    expect(heads()).toBe(before.heads);
    expect(loopsDirs()).toEqual(before.dirs);
  });

  it("passes slice's own --restart, --continue and --redo <why> to commands/new.sh, still refusing others (RISA-1195)", () => {
    const before = { heads: heads(), dirs: loopsDirs() };
    // --continue's pass is cli.test.mjs's (the flag check); --redo's value is skipped, not refused.
    const restart = prdSh("slice", "t", "3", "--restart");
    expect(restart.out).not.toContain("unknown flag");
    expect(restart.out).toContain("--restart: no worktree");
    expect(prdSh("slice", "t", "3", "--redo", "code-blocker").out).not.toContain("unknown flag");
    const r = prdSh("slice", "t", "3", "--bogus");
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain("slice: unknown flag --bogus");
    expect(heads()).toBe(before.heads);
    expect(loopsDirs()).toEqual(before.dirs);
  });

  it("still checks out a slice branch behind its prd branch unmoved (RISA-2197)", () => {
    const wt = join(loops, "t-1");
    let r = newSlice("t", 1);
    expect(r.status, r.out).toBe(0);
    const tip = git(main, "rev-parse", "slice/t/1");
    git(main, "worktree", "remove", "--force", wt);
    git(main, "commit", "-q", "--allow-empty", "-m", "docs: prd/t moves on");
    expect(git(main, "rev-parse", "prd/t")).not.toBe(tip);
    r = newSlice("t", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("branch slice/t/1 exists: checking it out");
    expect(r.out).not.toContain("moved to");
    expect(git(main, "rev-parse", "slice/t/1")).toBe(tip);
    expect(git(wt, "rev-parse", "HEAD")).toBe(tip);
  });

  it("says a slice whose merge git couldn't read with the slot wait's lines, once, not on stderr (RISA-2795)", () => {
    git(main, "branch", "prd/m", "dev");
    git(main, "branch", "prd/w", "dev");
    expect(newSlice("m", 1).status).toBe(0);
    // Its prd branch gone, git can't read whether slice m-1 is merged.
    git(main, "branch", "-D", "prd/m");
    const machine = join(root, "machine-2795.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
    try {
      const extra = { RISA_MACHINE_CONFIG: machine, RISA_SLICE_QUEUE: join(root, "queue-2795") };
      const r = runNewSh(main, { ...env, ...extra }, ["slice", "w", "1"]);
      expect(r.status, r.err).toBe(0);
      const naming = (text) => text.split("\n").filter((l) => /\bm-1\b/.test(l));
      expect(naming(r.stdout)).toHaveLength(1);
      expect(naming(r.err)).toEqual([]);
    } finally {
      git(main, "worktree", "remove", "--force", join(loops, "m-1"));
    }
  });

  // RISA-4052: a wave of eight starts on a busy load waited up to 150 s each at the load gate,
  // 20 minutes in all. A start waits for no load now, naming it: two starts in a row.
  it(
    "starts slices in a row on a busy load without a load wait, naming the load (RISA-4052)",
    () => {
      git(main, "branch", "prd/lw", "dev");
      const load = join(root, "load-4052");
      writeFileSync(load, "71 48 24\n");
      const machine = join(root, "machine-4052.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
      const busy = {
        ...env,
        RISA_LOAD_GATE: "",
        RISA_LEASES: "",
        RISA_LOAD_FILE: load,
        RISA_LOAD_BUSY: "16",
        RISA_LOAD_POLL: "0.2",
        RISA_LOAD_WAIT: "",
        RISA_LOAD_TREND: "",
        RISA_SLICE_LOAD_WAIT: "",
        RISA_MAX_SLICES: "1",
        RISA_SLICE_WAIT: "0",
        RISA_MACHINE_CONFIG: machine,
        RISA_SLICE_QUEUE: join(root, "queue-4052"),
        // The stub claude refuses these launches, as a failed start: its claim goes back.
        STUB_BG_FAIL: "slice-lw-",
      };
      try {
        for (const n of [1, 2]) {
          const r = runNewSh(main, busy, ["slice", "lw", String(n)]);
          expect(r.status, r.out).toBe(0);
          expect(r.out).toContain(
            `The machine is busy (5-minute load 48, over 16): starting slice lw-${n} without waiting; its checks wait for the load at their own lease (RISA_SLICE_LOAD_WAIT=0).`,
          );
          expect(r.out).not.toMatch(/waiting up to \d+s before|for the load after/);
          expect(existsSync(join(loops, `lw-${n}`))).toBe(true);
          // Neither waits for a slot: every slice starts headless now, and here its launch fails
          // (the fixture's prompt.sh has no prompt; with one, the stub refuses it), which gives its claim back. The budget's hold on a headless
          // start is build/slice-start.test.mjs's "a start held by a full slice budget".
          expect(r.out).not.toMatch(/for a slot/);
        }
      } finally {
        for (const n of [1, 2])
          if (existsSync(join(loops, `lw-${n}`)))
            git(main, "worktree", "remove", "--force", join(loops, `lw-${n}`));
      }
    },
    scaledWait(60_000),
  );

  it("reads a new slice's fields and its other start probes in one node start, refusing an unknown Model (RISA-3586, RISA-4060)", () => {
    const shim = join(root, "node-shim");
    const log = join(root, "node-log");
    mkdirSync(shim);
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\necho "$*" >>"${log}"\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    const plan = join(root, "f-plan.md");
    writeFileSync(
      plan,
      "## Slice 1: Stacked\n\nStack: yes · Reads: none · Tests: unit\n\n## Slice 2: Haiku\n\nStack: no · Model: haiku\n",
    );
    git(main, "branch", "prd/f", "dev");
    const start = (n) => {
      writeFileSync(log, "");
      const r = runNewSh(main, { ...env, PATH: `${shim}:${env.PATH}` }, [
        "--plan-file",
        plan,
        "slice",
        "f",
        n,
      ]);
      // The probes the start once ran each in its own node: now the one probe's start. Only
      // new.sh's own (named from its folder, loops/commands/): the headless start's prompt
      // (build/slice-prompt.ts), which every slice start now runs, reads its own.
      const reads = readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("/loops/commands/"))
        .filter((l) =>
          /slice-fields\.ts|redo-log\.ts|agent-cli\.ts|slice-front\.ts enabled|slice-probe-front\.ts/.test(l),
        );
      return { ...r, reads };
    };

    let r = start("1");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("plan: slice 1 says Stack: yes");
    expect(r.reads).toHaveLength(1);

    r = start("2");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('error: slice 2: Model must be opus or sonnet, not "haiku"');
    expect(branch("slice/f/2")).toBe("");
  });

  // RISA-4060: the start's probes (rerun model, drain) read in one node start refuse as each
  // did on its own, making no branch.
  it("refuses a rerun log it can't read and the drain", () => {
    const plan = join(root, "g-plan.md");
    writeFileSync(plan, "## Slice 1: G\n\nStack: no · Reads: none · Tests: unit\n");
    git(main, "branch", "prd/g", "dev");
    const start = (extra) => runNewSh(main, { ...env, ...extra }, ["--plan-file", plan, "slice", "g", "1"]);
    const refused = (extra, line) => {
      const r = start(extra);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(line);
      expect(branch("slice/g/1")).toBe("");
    };

    const watch = join(root, "watch-broken");
    mkdirSync(join(watch, "g/redo.jsonl"), { recursive: true });
    refused({ RISA_WATCH_DIR: watch }, "couldn't read slice g-1's rerun model (build/redo-log.ts model)");

    const usage = join(root, "usage-limited");
    mkdirSync(usage);
    const at = (ms) => new Date(ms).toISOString();
    writeFileSync(
      join(usage, "prd-g.json"),
      JSON.stringify({
        session: "prd-g",
        windows: { fiveHour: { percent: 99.7, at: at(Date.now()), resetsAt: at(Date.now() + 3_600_000) } },
      }),
    );
    refused({ RISA_USAGE_DIR: usage }, "refused: slice g-1: usage is limited: 5h 99.7%");

    const r = start({});
    expect(r.status, r.out).toBe(0);
    expect(branch("slice/g/1")).not.toBe("");
  });

  // RISA-4095: every slice starts headless; the fixture's claude is the stub (new-sh-fixture.ts),
  // so a start whose prompt builds launches the stub, never the real claude --bg.
  it("launches a new slice's headless session on the stub claude once its prompt builds (RISA-4095)", () => {
    git(main, "branch", "prd/hb", "dev");
    const restore = buildablePrompt(main);
    const before = claudeCalls(root).length;
    try {
      const r = newSlice("hb", 1);
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("started headless: slice-hb-1");
      const calls = claudeCalls(root).slice(before);
      expect(
        calls.filter((c) => c.args[0] === "--bg"),
        JSON.stringify(calls),
      ).toHaveLength(1);
      const [{ args }] = claudeLaunches(root, "slice-hb-1");
      expect(args[args.indexOf("--model") + 1]).toBe("opus");
      expect(args.some((a) => a.includes("slice prompt for hb-1"))).toBe(true);
    } finally {
      restore();
      // Its record names the stub's always-live pid: it goes, so no later start counts it.
      rmSync(join(loops, ".sessions/slice-hb-1.json"), { force: true });
    }
  });

  describe("a topic flagged replan (RISA-998)", () => {
    const REFUSED =
      "refused: r is flagged replan: land what is merged, then rotate (no new slice until it is replanned)";
    const registry = (rFlags) => `# Backlog tracker

Intro.

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`r\` | ${rFlags} | — | — | a PRD to plan again |
| \`q\` | — | — | — | a PRD |

## Items
`;
    const leases = () =>
      existsSync(env.RISA_LEASE_ROOT) ? readdirSync(env.RISA_LEASE_ROOT, { recursive: true }).sort() : [];
    const putRegistry = (flags) => writeFileSync(join(main, "plans/backlog.md"), registry(flags));
    afterAll(() => rmSync(join(main, "plans/backlog.md"), { force: true }));

    it("refuses a new slice, making no worktree or branch and taking no slot", () => {
      putRegistry("replan");
      const before = { heads: heads(), dirs: loopsDirs(), leases: leases() };
      for (const args of [
        ["slice", "r", "1"],
        ["--stack", "slice", "r", "1"],
      ]) {
        const r = newSh(...args);
        expect(r.status, r.out).toBe(1);
        expect(r.out).toContain(REFUSED);
      }
      expect(heads()).toBe(before.heads);
      expect(loopsDirs()).toEqual(before.dirs);
      expect(leases()).toEqual(before.leases);
    });

    it("refuses a new slice when the replan check crashes, making nothing (RISA-3565)", () => {
      putRegistry("—");
      const verdict = join(main, "loops/commands/close-verdict.ts");
      const saved = readFileSync(verdict, "utf8");
      writeFileSync(verdict, 'throw new Error("the verdict broke");\n');
      try {
        const before = { heads: heads(), dirs: loopsDirs(), leases: leases() };
        const r = newSlice("r", 1);
        expect(r.status, r.out).toBe(1);
        expect(r.out).toContain("refused: can't tell whether r is flagged replan");
        expect(heads()).toBe(before.heads);
        expect(loopsDirs()).toEqual(before.dirs);
        expect(leases()).toEqual(before.leases);
      } finally {
        writeFileSync(verdict, saved);
      }
    });

    it("resumes an existing slice branch of a flagged topic, as before", () => {
      putRegistry("replan");
      git(main, "branch", "slice/r/2", "prd/r");
      const r = newSlice("r", 2);
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toContain("refused");
      expect(r.out).toContain("branch slice/r/2 exists: checking it out");
      expect(existsSync(join(loops, "r-2"))).toBe(true);
    });

    it("starts a slice of an unflagged topic, as before", () => {
      putRegistry("replan");
      const r = newSlice("q", 1);
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toContain("refused");
      expect(existsSync(join(loops, "q-1"))).toBe(true);
    });

    it("starts a slice with no registry", () => {
      rmSync(join(main, "plans/backlog.md"), { force: true });
      const r = newSlice("r", 4);
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toContain("refused");
      expect(existsSync(join(loops, "r-4"))).toBe(true);
    });
  });
});
