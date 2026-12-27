// commands/new.sh slice reads the slice's section from the committed plan on the prd/ tip: a
// slice whose heading is only in the working tree's plan is refused, no branch made
// (RISA-1015); once committed it starts, and a topic with no plan file starts as
// before. prd.sh's <command> --help prints that command's usage and its commands/new.sh
// wrappers refuse an unknown flag, making nothing (RISA-1086). A new slice of a topic
// flagged replan in the registry is refused, taking no slot; an unflagged topic, no
// registry, or a resumed slice branch starts as before (RISA-998); a replan check that
// crashes refuses too, making nothing (RISA-3565). A slice in another project and the
// kept-worktree reruns are new-side.test.mjs's. With inbox.planning, a prd worktree pulls a
// store topic's plan (excluded from git) and a plan worktree of a topic in neither place
// starts as an empty store copy; a failed pull warns; without it, neither pulls. A
// fixes-* prd worktree of a topic in neither place starts its plan in the store as the
// fixes plan skeleton, saved; one the repo holds pulls nothing, one the store holds (or
// that to-store moved there) pulls the store's copy (RISA-1233). A new slice cut from a prd branch
// behind trunk with commits of its own says so in one line, never with --base (RISA-1471);
// one with nothing ahead is fast-forwarded first, in its clean worktree if one has it,
// a dirty one left as it stands with the line (RISA-2036); the plan's fields and section are
// read after that forward (RISA-3860). A planner's start
// flags its row draft and stamps the draft's start (a reopen keeps the stamp; a standing
// row is left as it is); a store topic's planner is detached at the trunk with no plan
// branch, a repo topic's on plan/<topic>, and rm.sh removes a detached one, refusing
// over an unsaved plan edit (RISA-1280). A new slice whose prompt builds launches its
// headless session on the stub claude, never the real one (RISA-4095). A throwaway repo with
// the stub stack hook and fake pnpm, lsof, nvm and claude (test-support/new-sh-fixture.ts).
// Tests ./new.sh
import { spawnSync } from "node:child_process";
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
import {
  buildablePrompt,
  claudeCalls,
  claudeLaunches,
  git,
  makeRepo,
  newShEnv,
  runNewSh,
} from "../test-support/new-sh-fixture.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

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
    env = newShEnv(root, { TRUNK: "dev" });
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

  // Moves dev on by one commit writing FILE: one git process and no checkout of the tool's
  // repo (no worktree has dev out), so a busy machine's cases keep their time (RISA-3884).
  const advanceDev = (file, text) => {
    const data = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
    const r = runGroup("git", ["-C", main, "fast-import", "--quiet", "--date-format=now"], {
      input: `commit refs/heads/dev
committer Test <test@example.com> now
${data(`feat: ${file}`)}from refs/heads/dev^0
M 100644 inline ${file}
${data(text)}`,
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
  };
  const forwarded = /fast-forwarded to dev/g;

  it("fast-forwards a new slice's prd branch behind trunk with nothing ahead (RISA-2036)", () => {
    git(main, "branch", "prd/b", "dev");
    advanceDev("one.txt", "one\n");
    advanceDev("two.txt", "two\n");

    const r = newSlice("b", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(r.out).not.toMatch(/needs .*sync/);
    const dev = git(main, "rev-parse", "dev");
    expect(git(main, "rev-parse", "prd/b")).toBe(dev);
    expect(git(main, "rev-parse", "slice/b/1")).toBe(dev);
  });

  it("leaves a prd branch behind trunk as it stands with --base (RISA-2036)", () => {
    git(main, "branch", "prd/d", "prd/t");
    const d = git(main, "rev-parse", "prd/d");
    advanceDev("three.txt", "three\n");
    const r = newSh("--base", "dev", "slice", "d", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/behind dev|fast-forwarded/);
    expect(git(main, "rev-parse", "prd/d")).toBe(d);
  });

  it("keeps a prd branch with commits of its own, warning and cutting it as it stands (RISA-1471)", () => {
    git(main, "branch", "prd/e", "dev");
    const own = git(main, "commit-tree", "prd/e^{tree}", "-p", "prd/e", "-m", "feat: own");
    git(main, "update-ref", "refs/heads/prd/e", own);
    advanceDev("e.txt", "e\n");

    const r = newSlice("e", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("prd/e is 1 commit behind dev:");
    expect(r.out).toContain("sync --force mid-wave");
    expect(r.out).not.toMatch(forwarded);
    expect(git(main, "rev-parse", "prd/e")).toBe(own);
    expect(git(main, "rev-parse", "slice/e/1")).toBe(own);
  });

  /** prd/NAME checked out in a worktree of its own, a commit behind dev, which changed g.txt since; EDIT: its own g.txt. */
  const behind = (name, edit = "") => {
    const wt = join(root, `prd-${name}`);
    advanceDev("g.txt", `g for ${name}\n`);
    git(main, "branch", `prd/${name}`, "dev");
    git(main, "worktree", "add", "-q", wt, `prd/${name}`);
    if (edit) writeFileSync(join(wt, "g.txt"), edit);
    advanceDev("g.txt", `g again for ${name}\n`);
    return wt;
  };

  it("fast-forwards a clean prd worktree in place (RISA-2036)", () => {
    const wt = behind("ff");
    const dev = git(main, "rev-parse", "dev");
    const r = newSlice("ff", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(git(wt, "rev-parse", "HEAD")).toBe(dev);
    expect(readFileSync(join(wt, "g.txt"), "utf8")).toBe("g again for ff\n");
    expect(git(main, "rev-parse", "slice/ff/1")).toBe(dev);
  });

  it("leaves a dirty prd worktree as it stands (RISA-2036)", () => {
    const wt = behind("fg", "mine\n");
    const g = git(main, "rev-parse", "prd/fg");
    const r = newSlice("fg", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("prd/fg is 1 commit behind dev:");
    expect(r.out).not.toMatch(forwarded);
    expect(git(wt, "rev-parse", "HEAD")).toBe(g);
    expect(readFileSync(join(wt, "g.txt"), "utf8")).toBe("mine\n");
    expect(git(main, "rev-parse", "slice/fg/1")).toBe(g);
    expect(existsSync(join(loops, "fg-1"))).toBe(true);
  });

  // A one-slice plan, its Slice 1 saying Stack: STACK.
  const plan1 = (stack) => `# Plan\n\n## Slice 1: One\n\nStack: ${stack} · Reads: none · Tests: unit\n`;
  const stackLine = /plan: slice \d+ says Stack: (\w+)/;

  it("brings a reused hotfix branch with nothing of its own up to the trunk, keeping one with commits (RISA-2197)", () => {
    const wt = join(loops, "hotfix-h");
    const reuse = () => git(main, "worktree", "remove", "--force", wt);
    // Cut on an older trunk, no commits of its own, no worktree; then the trunk moves on.
    git(main, "branch", "hotfix/h", "dev");
    advanceDev("hf-1.txt", "one\n");
    let r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    const dev = git(main, "rev-parse", "dev");
    expect(r.out).toContain("hotfix/h was 1 commit(s) behind dev with nothing of its own: moved to dev");
    expect(git(main, "rev-parse", "hotfix/h")).toBe(dev);
    expect(git(wt, "rev-parse", "HEAD")).toBe(dev);

    // Level with the trunk: resumes as before, no moved line.
    reuse();
    r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("moved to");
    expect(r.out).not.toMatch(/behind dev/);
    expect(git(main, "rev-parse", "hotfix/h")).toBe(dev);

    // A commit of its own, then the trunk moves on: kept, the line says how far behind.
    git(wt, "commit", "-q", "--allow-empty", "-m", "fix: by hand");
    const own = git(wt, "rev-parse", "HEAD");
    reuse();
    advanceDev("hf-2.txt", "two\n");
    r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("is 1 commit(s) behind dev: kept as is; its land will merge dev");
    expect(r.out).not.toContain("moved to");
    expect(git(main, "rev-parse", "hotfix/h")).toBe(own);
    expect(git(wt, "rev-parse", "HEAD")).toBe(own);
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

  // Two cases, so neither holds two slice starts under the limit of a busy machine (RISA-3884).
  it("reads a new slice's Stack after its prd branch is fast-forwarded: the trunk plan's (RISA-3860)", () => {
    advanceDev("plans/h-plan.md", plan1("no"));
    git(main, "branch", "prd/h", "dev");
    advanceDev("plans/h-plan.md", plan1("yes") + SLICE_2);
    const dev = git(main, "rev-parse", "dev");

    const r = newSh("--no-stack", "slice", "h", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("yes");
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(git(main, "rev-parse", "slice/h/1")).toBe(dev);
  });

  it("finds a new slice's section after its prd branch is fast-forwarded: only the trunk's plan has it (RISA-3860)", () => {
    advanceDev("plans/i-plan.md", plan1("no"));
    git(main, "branch", "prd/i", "dev");
    advanceDev("plans/i-plan.md", plan1("no") + SLICE_2);
    const r = newSlice("i", 2);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("refused");
    expect(git(main, "rev-parse", "slice/i/2")).toBe(git(main, "rev-parse", "dev"));
  });

  it("reads the plan from a prd branch that isn't forwarded: commits ahead, or a dirty worktree (RISA-3860)", () => {
    advanceDev("plans/j-plan.md", plan1("no"));
    advanceDev("plans/k-plan.md", plan1("no"));
    git(main, "branch", "prd/j", "dev");
    const own = git(main, "commit-tree", "prd/j^{tree}", "-p", "prd/j", "-m", "feat: own");
    git(main, "update-ref", "refs/heads/prd/j", own);
    const wt = join(root, "prd-k");
    git(main, "branch", "prd/k", "dev");
    git(main, "worktree", "add", "-q", wt, "prd/k");
    const k = git(main, "rev-parse", "prd/k");
    writeFileSync(join(wt, "plans/k-plan.md"), "mine\n");
    advanceDev("plans/j-plan.md", plan1("yes"));
    advanceDev("plans/k-plan.md", plan1("yes"));

    let r = newSh("--no-stack", "slice", "j", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("no");
    expect(git(main, "rev-parse", "prd/j")).toBe(own);

    r = newSh("--no-stack", "slice", "k", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("no");
    expect(git(wt, "rev-parse", "HEAD")).toBe(k);
    expect(readFileSync(join(wt, "plans/k-plan.md"), "utf8")).toBe("mine\n");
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

describe("commands/new.sh slice of a store topic (inbox.planning)", () => {
  // A temp bare repo stands in for the private store, holding topic s's plan and PRD
  // (`sample/s-plan.md`, `-prd.md`); the repo has neither, and its clones folder is the
  // test's (RISA_INBOX_STORE), so nothing reads ~/.risa.
  const STORE_PLAN = `# Plan: S

## Slice 1: From the store

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;
  const STORE_PRD = "# PRD: S\n";
  // The store's backlog (inbox.planning keeps it there): the registry a planner's start writes.
  const STORE_BACKLOG = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`s\` | — | — | — | the store topic |

## Items
`;
  const STORE_T_PLAN = "# Plan: T\n";
  const STORE_FIXES_PLAN = "# Plan: fixes-s\n\n## Status\n";
  const STORE_MOVED_PLAN = "# Plan: fixes-m (the store's)\n";
  let root, main, loops, env;
  const newSh = (args, extraEnv = {}) => runNewSh(main, { ...env, ...extraEnv }, args);
  const newSlice = (topic, n) => newSh(["slice", topic, String(n)]);

  beforeAll(async () => {
    root = realpathSync(tempDir("new-sh-store-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    const storeRemote = join(root, "store.git");
    gitInit(["-q", "--bare", storeRemote]);
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    env = newShEnv(root, {
      ...identity,
      TRUNK: "dev",
      BACKLOG_BY: "",
      BACKLOG_PICKUP: "off",
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MAX_PRDS: "20",
    });
    env.RISA_CONFIG = makeRepo(main, {
      tool: true,
      config: (raw) => ({ ...raw, name: "sample", inbox: { repo: storeRemote, planning: true } }),
    });
    git(main, "branch", "prd/s");
    git(main, "checkout", "-q", "prd/s");
    const { storeFor } = await import("../store/private-store-write.ts");
    const prev = Object.fromEntries(Object.keys(identity).map((k) => [k, process.env[k]]));
    Object.assign(process.env, identity);
    try {
      const seed = {
        "sample/s-plan.md": STORE_PLAN,
        "sample/s-prd.md": STORE_PRD,
        "sample/t-plan.md": STORE_T_PLAN,
        "sample/fixes-s-plan.md": STORE_FIXES_PLAN,
        "sample/fixes-m-plan.md": STORE_MOVED_PLAN,
        "sample/backlog.md": STORE_BACKLOG,
      };
      const store = storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } });
      store.writeFiles(Object.keys(seed), () => seed, "seed", { log: () => {} });
    } finally {
      for (const [k, v] of Object.entries(prev))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("cuts slice 1 from the store's plan and pulls the plan and PRD into its worktree, clean", () => {
    const r = newSlice("s", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("plan: slice 1 says Stack: no");
    expect(r.out).toContain("spawn its agent on sonnet (the plan's Model field)");
    const wt = join(loops, "s-1");
    expect(git(wt, "branch", "--show-current")).toBe("slice/s/1");
    expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
    expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
    expect(git(wt, "status", "--porcelain")).toBe("");
  });

  it("refuses a slice the store's plan has no section for, naming the store", () => {
    const r = newSlice("s", 2);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(
      'refused: slice s-2: no "Slice 2" section in the saved plan (inbox store: s-plan.md)',
    );
    expect(git(main, "branch", "--list", "slice/s/2")).toBe("");
    expect(existsSync(join(loops, "s-2"))).toBe(false);
  });

  /** A branch off dev whose commits write (then, with MOVED, remove) plans/<topic>-plan.md. */
  const planBranch = (name, topic, { moved = false } = {}) => {
    const tmp = join(root, `tmp-${name}`);
    git(main, "worktree", "add", "-q", "-b", name, tmp, "dev");
    mkdirSync(join(tmp, "plans"), { recursive: true });
    writeFileSync(join(tmp, "plans", `${topic}-plan.md`), `# Plan: ${topic} (the repo's)\n`);
    // -f: a store topic's pulled plan files are excluded in the shared info/exclude.
    git(tmp, "add", "-f", ".");
    git(tmp, "commit", "-q", "--no-verify", "-m", "docs: plan");
    if (moved) {
      git(tmp, "rm", "-q", `plans/${topic}-plan.md`);
      git(tmp, "commit", "-q", "--no-verify", "-m", "docs: to-store");
    }
    git(main, "worktree", "remove", "--force", tmp);
  };
  const inWt = (wt, script, ...args) =>
    spawnSync("node", [join(main, script), ...args], { cwd: wt, env, encoding: "utf8" });

  it("starts a new fixes topic's plan in the store: the skeleton, excluded from git, saved (RISA-1233)", () => {
    const r = newSh(["--no-stack", "prd", "fixes-n"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("new store topic: fixes-n");
    expect(r.out).not.toMatch(/Warning: plans (pull|save)|nothing to pull/);
    const wt = join(loops, "fixes-n");
    const plan = readFileSync(join(wt, "plans/fixes-n-plan.md"), "utf8");
    expect(plan).toMatch(/^# Plan: fixes-n\n/);
    for (const part of ["## Status", "**From the user:**", "**Landing mode:**", "## How to run this plan"])
      expect(plan).toContain(part);
    expect(plan).toContain("| Slice | Wave | Item | Model | State | Merge into `prd/fixes-n` |");
    expect(plan).toMatch(/^\| -+ \| -+ \| -+ \| -+ \| -+ \| -+ \|$/m);
    expect(git(wt, "status", "--porcelain")).toBe("");
    const status = inWt(wt, "loops/commands/backlog-front.ts", "plans", "status", "fixes-n");
    expect(status.stdout.trim(), status.stderr).toBe("saved");
    const show = inWt(main, "loops/commands/backlog-front.ts", "plans", "show", "fixes-n", "plan");
    expect(show.stdout, show.stderr).toBe(plan);
    const next = inWt(wt, "loops/planning/status-trim.ts", "fixes-n", "--next");
    expect(next.status, `${next.stdout}${next.stderr}`).toBe(0);
    expect(next.stdout.trim()).toBe("1");
  });

  it("pulls nothing for a fixes topic the repo holds, and the store's copy for one the store holds", () => {
    planBranch("with-fixes-r", "fixes-r");
    const repo = newSh(["--no-stack", "--base", "with-fixes-r", "prd", "fixes-r"]);
    expect(repo.status, repo.out).toBe(0);
    expect(repo.out).toContain("nothing to pull: fixes-r's plan is in the repo");
    expect(repo.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-r/plans/fixes-r-plan.md"), "utf8")).toBe(
      "# Plan: fixes-r (the repo's)\n",
    );
    const status = inWt(
      join(loops, "fixes-r"),
      "loops/commands/backlog-front.ts",
      "plans",
      "status",
      "fixes-r",
    );
    expect(status.stdout.trim()).toBe("in the repo");

    const store = newSh(["--no-stack", "prd", "fixes-s"]);
    expect(store.status, store.out).toBe(0);
    expect(store.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-s/plans/fixes-s-plan.md"), "utf8")).toBe(STORE_FIXES_PLAN);
    expect(git(join(loops, "fixes-s"), "status", "--porcelain")).toBe("");
  });

  it("warns when the pull fails (the store's clone can't be made) and still makes the worktree", () => {
    // The clones folder is a file: no clone, so the store can't be read and the pull fails.
    const blocked = join(root, "clones-blocked");
    writeFileSync(blocked, "not a folder\n");
    const r = newSh(["--no-stack", "prd", "w"], { RISA_INBOX_STORE: blocked });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Warning: plans pull w failed:");
    // Its row is in that store too: a fix topic left unmarked says so (RISA-4691).
    expect(r.out).toContain("w's row couldn't be read");
    expect(git(join(loops, "w"), "branch", "--show-current")).toBe("prd/w");
  });

  describe("a planner's start (RISA-1280)", () => {
    const skeptic = () => join(root, "skeptic");
    const own = () => ({ RISA_SKEPTIC_DIR: skeptic(), RISA_HUB_URL: "" });
    const rmSh = (name) => runNewSh(main, { ...env, ...own() }, [name], "loops/commands/rm.sh");
    const row = (topic) => {
      const r = inWt(main, "loops/commands/backlog-front.ts", "prd", "show", topic, "--json");
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout);
    };
    const stamp = (topic) => readFileSync(join(skeptic(), `plan-start-${topic}`), "utf8");

    // One story in two cases, so neither holds two planner starts and a removal (RISA-3884).
    let first;
    it("checks a store topic out detached at the trunk, no plan branch, its row a draft, the start stamped (RISA-1280)", () => {
      const r = newSh(["plan", "s"], own());
      expect(r.status, r.out).toBe(0);
      const wt = join(loops, "plan-s");
      expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(wt, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
      expect(git(main, "branch", "--list", "plan/s")).toBe("");
      expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
      expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
      expect(git(wt, "status", "--porcelain")).toBe("");
      // Not builder: its stored plan has slices (RISA-4691).
      expect(row("s").flags).toEqual(["draft"]);
      first = stamp("s");
    });

    it("removes a detached checkout, and a reopen keeps the stamp and the one draft flag", () => {
      const wt = join(loops, "plan-s");
      const gone = rmSh("plan-s");
      expect(gone.status, gone.out).toBe(0);
      expect(existsSync(wt)).toBe(false);
      expect(gone.out).not.toMatch(/error|fatal/i);

      const again = newSh(["plan", "s"], own());
      expect(again.status, again.out).toBe(0);
      expect(stamp("s")).toBe(first);
      expect(row("s").flags.filter((f) => f === "draft")).toHaveLength(1);
    });

    it("refuses to remove a detached plan checkout with an unsaved plan edit", () => {
      const wt = join(loops, "plan-s");
      const path = join(wt, "plans/s-plan.md");
      writeFileSync(path, `${STORE_PLAN}\nan unsaved line\n`);
      const r = rmSh("plan-s");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("unsaved plan edits");
      expect(existsSync(wt)).toBe(true);
      writeFileSync(path, STORE_PLAN);
      expect(rmSh("plan-s").status).toBe(0);
    });

    it("checks out detached a topic whose plan the trunk holds but the store holds too (planHome: store)", () => {
      planBranch("with-t", "t");
      const r = newSh(["--base", "with-t", "plan", "t"], own());
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, "plan-t"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(main, "branch", "--list", "plan/t")).toBe("");
    });

    it("keeps a repo topic's planner on plan/<topic>, its row a draft", () => {
      planBranch("with-r", "r");
      const r = newSh(["--base", "with-r", "plan", "r"], own());
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, "plan-r"), "branch", "--show-current")).toBe("plan/r");
      expect(row("r").flags).toContain("draft");
    });

    it("starts a topic in neither place as an empty store copy, the preferences the repo's, a standing row's flags left as they are", () => {
      const add = inWt(main, "loops/commands/backlog-front.ts", "prd", "add", "steady", "flags=standing");
      expect(add.status, add.stderr).toBe(0);
      const r = newSh(["plan", "steady"], own());
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("new store topic: steady");
      // The store holds no preferences here: the repo home, nothing pulled.
      expect(r.out).toContain("nothing to pull: the repo holds the preferences");
      expect(r.out).not.toContain("Warning: prefs pull");
      const status = inWt(
        join(loops, "plan-steady"),
        "loops/commands/backlog-front.ts",
        "plans",
        "status",
        "steady",
      );
      expect(status.status, `${status.stdout}${status.stderr}`).toBe(0);
      // No file anywhere yet: not saved, the first save named (RISA-1643).
      expect(status.stdout.trim()).not.toBe("saved");
      expect(status.stdout).toContain("plans save steady");
      expect(row("steady").flags).toEqual(["standing"]);
      expect(existsSync(join(skeptic(), "plan-start-steady"))).toBe(false);
    });

    it("marks a new topic's row builder, with nothing set, and its prompt asks for parts (RISA-4691)", () => {
      const r = newSh(["plan", "lamp"], own());
      expect(r.status, r.out).toBe(0);
      expect(row("lamp").flags).toEqual(["draft", "builder"]);
      // The prompt's words, which the tool repo's copy of loops/ leaves out, and the prompt.sh it stubs.
      const words = readdirSync(join(import.meta.dirname, "../roles/words"));
      copyLoops(main, {
        roots: [],
        extra: ["prompt.sh", ...words.map((f) => `roles/words/${f}`)],
        shell: false,
      });
      const prompt = runNewSh(main, { ...env, ...own() }, ["plan", "lamp"], "loops/prompt.sh");
      expect(prompt.status, prompt.out).toBe(0);
      expect(prompt.stdout).toContain("A builder topic's plan");
    });

    it("leaves a topic marked slices (RISA-4691)", () => {
      setRows("add", "shade", "flags=slices");
      const kept = newSh(["plan", "shade"], own());
      expect(kept.status, kept.out).toBe(0);
      expect(row("shade").flags).toEqual(["slices", "draft"]);
    });

    it("leaves a new topic with the setting off (RISA-4691)", () => {
      const off = join(root, "machine-off.json");
      writeFileSync(off, JSON.stringify({ repos: [], builder: { default: false } }));
      const r = newSh(["plan", "bulb"], { ...own(), RISA_MACHINE_CONFIG: off });
      expect(r.status, r.out).toBe(0);
      expect(row("bulb").flags).toEqual(["draft"]);
    });
  });

  const setRows = (...args) => {
    const r = inWt(main, "loops/commands/backlog-front.ts", "prd", ...args);
    expect(r.status, r.stderr).toBe(0);
  };

  const flagsOf = (topic) =>
    JSON.parse(inWt(main, "loops/commands/backlog-front.ts", "prd", "show", topic, "--json").stdout).flags;

  it("marks a standing topic's row builder as its worktree opens (RISA-4691)", () => {
    setRows("add", "fixes-lamp", "flags=standing");
    const fresh = newSh(["--no-stack", "prd", "fixes-lamp"]);
    expect(fresh.status, fresh.out).toBe(0);
    expect(fresh.out).not.toContain("couldn't be read");
    expect(flagsOf("fixes-lamp")).toEqual(["standing", "builder"]);
    expect(fresh.out).toContain("-- --model opus --remote-control prd-fixes-lamp ");
  });

  it("prints a builder-fable topic's opening line on Fable (RISA-5141)", () => {
    setRows("add", "fixes-glow", "flags=standing,builder-fable");
    const fresh = newSh(["--no-stack", "prd", "fixes-glow"]);
    expect(fresh.status, fresh.out).toBe(0);
    expect(fresh.out).toContain("-- --model fable --remote-control prd-fixes-glow ");
  });

  it("leaves a standing topic whose branch holds unlanded code (RISA-4691)", () => {
    setRows("add", "fixes-shade", "flags=standing");
    planBranch("prd/fixes-shade", "other"); // a commit of its own, never landed
    const held = newSh(["--no-stack", "prd", "fixes-shade"]);
    expect(held.status, held.out).toBe(0);
    expect(flagsOf("fixes-shade")).toEqual(["standing"]);
  });

  it("marks nothing and says so when the plan can't be pulled, and still opens (RISA-4691)", () => {
    setRows("add", "fixes-m", "flags=standing");
    // plans is a file on this base: the store's plan has no folder to go in, so its pull fails.
    const tmp = join(root, "tmp-plans-file");
    git(main, "worktree", "add", "-q", "-b", "plans-file", tmp, "dev");
    rmSync(join(tmp, "plans"), { recursive: true, force: true });
    writeFileSync(join(tmp, "plans"), "not a folder\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "--no-verify", "-m", "docs: no plans folder");
    git(main, "worktree", "remove", "--force", tmp);
    const r = newSh(["--no-stack", "--base", "plans-file", "prd", "fixes-m"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Warning: plans pull fixes-m failed:");
    expect(r.out).toContain("isn't marked builder");
    expect(flagsOf("fixes-m")).toEqual(["standing"]);
  });
});

describe("commands/new.sh cuts new work from origin's trunk (fleet-reconciler)", () => {
  let root, main, loops, env, origin;
  const newSh = (...args) => runNewSh(main, env, args);
  /** Another clone pushes one commit to origin's trunk; its sha. */
  const originMoves = (name) => {
    const other = join(root, `other-${name}`);
    runGroup("git", ["clone", "-q", origin, other]);
    git(other, "config", "core.hooksPath", "/dev/null");
    git(
      other,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      name,
    );
    git(other, "push", "-q", "origin", "dev");
    return git(other, "rev-parse", "HEAD");
  };

  beforeAll(() => {
    root = realpathSync(tempDir("new-origin-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    origin = join(root, "origin.git");
    env = newShEnv(root, { TRUNK: "dev" });
    env.RISA_CONFIG = makeRepo(main, { tool: true });
    runGroup("git", ["init", "-q", "--bare", "-b", "dev", origin]);
    git(main, "remote", "add", "origin", origin);
    git(main, "push", "-q", "origin", "dev");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("starts a prd worktree, a plan worktree and a hotfix at origin's commit, one past the local trunk", () => {
    const tip = originMoves("ahead");
    const local = git(main, "rev-parse", "dev");
    expect(local).not.toBe(tip);
    for (const [kind, topic, dir] of [
      ["prd", "kiln", "kiln"],
      ["plan", "glaze", "plan-glaze"],
      ["hotfix", "crack", "hotfix-crack"],
    ]) {
      const r = newSh("--no-stack", kind, topic);
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, dir), "rev-parse", "HEAD")).toBe(tip);
      // Its own branch, not one that follows origin's trunk.
      const on = git(join(loops, dir), "branch", "--show-current");
      if (on) expect(git(main, "for-each-ref", "--format=%(upstream)", `refs/heads/${on}`)).toBe("");
    }
    expect(git(main, "rev-parse", "dev")).toBe(local);
  });

  it("refuses in one line when origin can't be fetched, making nothing", () => {
    git(main, "remote", "set-url", "origin", join(root, "gone.git"));
    const r = newSh("--no-stack", "prd", "ash");
    git(main, "remote", "set-url", "origin", origin);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/origin's dev couldn't be fetched/);
    expect(existsSync(join(loops, "ash"))).toBe(false);
    expect(git(main, "branch", "--list", "prd/ash")).toBe("");
  });

  it("starts a prd and a slice worktree whose branch is on origin only at origin's tip, following it; a merged leftover is no start (RISA-4171)", () => {
    // Another machine's clone made prd/urn with its plan, cut slice 1 from it, committed on each and pushed both.
    const other = join(root, "other-urn");
    runGroup("git", ["clone", "-q", origin, other]);
    git(other, "config", "core.hooksPath", "/dev/null");
    const say = (/** @type {string} */ m) =>
      git(
        other,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        m,
      );
    git(other, "checkout", "-q", "-b", "prd/urn");
    mkdirSync(join(other, "plans"), { recursive: true });
    writeFileSync(
      join(other, "plans", "urn-plan.md"),
      "# Plan\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n",
    );
    git(other, "add", "-A");
    say("the plan");
    const tip = git(other, "rev-parse", "HEAD");
    git(other, "checkout", "-q", "-b", "slice/urn/1");
    say("slice work");
    const sliceTip = git(other, "rev-parse", "HEAD");
    git(other, "push", "-q", "origin", "prd/urn", "slice/urn/1");
    expect(git(main, "branch", "--list", "prd/urn", "slice/urn/1")).toBe("");

    let r = newSh("--no-stack", "prd", "urn");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "urn"), "rev-parse", "HEAD")).toBe(tip);
    expect(git(main, "for-each-ref", "--format=%(upstream:short)", "refs/heads/prd/urn")).toBe(
      "origin/prd/urn",
    );
    r = newSh("--no-stack", "slice", "urn", "1");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "urn-1"), "rev-parse", "HEAD")).toBe(sliceTip);

    // A finished topic's leftover: origin's prd/kettle is all in origin's trunk, so the name starts from the trunk.
    git(other, "checkout", "-q", "dev");
    git(other, "pull", "-q", "origin", "dev");
    say("kettle, landed");
    git(other, "push", "-q", "origin", "dev", "dev:prd/kettle");
    say("the trunk moves on");
    git(other, "push", "-q", "origin", "dev");
    r = newSh("--no-stack", "prd", "kettle");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "kettle"), "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "dev"));
    expect(git(main, "for-each-ref", "--format=%(upstream)", "refs/heads/prd/kettle")).toBe("");
  });

  it("cuts no slice while origin is out of reach, naming it; once back, the slice starts (RISA-5471)", () => {
    expect(newSh("--no-stack", "prd", "vat").status).toBe(0);
    const plan = join(loops, "vat", "plans", "vat-plan.md");
    mkdirSync(join(loops, "vat", "plans"), { recursive: true });
    writeFileSync(plan, "# Plan\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n");
    git(main, "remote", "set-url", "origin", join(root, "gone.git"));
    const r = newSh("--no-stack", "slice", "vat", "1");
    git(main, "remote", "set-url", "origin", origin);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/origin couldn't be asked for slice\/vat\/1 \(/);
    expect(existsSync(join(loops, "vat-1"))).toBe(false);
    expect(git(main, "branch", "--list", "slice/vat/1")).toBe("");
    const again = newSh("--no-stack", "slice", "vat", "1");
    expect(again.status, again.out).toBe(0);
    // Out of the cap's count again.
    for (const dir of ["vat-1", "vat"]) git(main, "worktree", "remove", "--force", join(loops, dir));
  });

  it("cuts from the local trunk where the repository has no origin", () => {
    git(main, "remote", "remove", "origin");
    const r = newSh("--no-stack", "prd", "slip");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "slip"), "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
  });
});
