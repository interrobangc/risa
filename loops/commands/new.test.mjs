// commands/new.sh slice reads the slice's section from the committed plan on the prd/ tip: a
// slice whose heading is only in the working tree's plan is refused, no branch made
// (RISA-1015); once committed it starts, and a topic with no plan file starts as
// before. prd.sh's <command> --help prints that command's usage and its commands/new.sh
// wrappers refuse an unknown flag, making nothing (RISA-1086). A new slice of a topic
// flagged replan in the registry is refused, taking no slot; an unflagged topic, no
// registry, or a resumed slice branch starts as before (RISA-998); a replan check that
// crashes refuses too, making nothing (RISA-3565). A slice whose plan
// names another project (`Repo: side`) is made in that side, from a Risa (tool.self)
// home only: the side's topic worktree and marker, then its slice worktree; an
// unlisted side, one with work off, a home that isn't Risa's own, or the side's PRD
// cap refuses, making nothing (RISA-820). With inbox.planning, a prd worktree pulls a
// store topic's plan (excluded from git) and a plan worktree of a topic in neither place
// starts as an empty store copy; a failed pull warns; without it, neither pulls. A
// fixes-* prd worktree of a topic in neither place starts its plan in the store as the
// fixes plan skeleton, saved; one the repo holds pulls nothing, one the store holds (or
// that to-store moved there) pulls the store's copy (RISA-1233). A new slice cut from a prd branch
// behind trunk says so in one line, never with --base (RISA-1471). A planner's start
// flags its row draft and stamps the draft's start (a reopen keeps the stamp; a standing
// row is left as it is); a store topic's planner is detached at the trunk with no plan
// branch, a repo topic's on plan/<topic>, and rm.sh removes a detached one, refusing
// over an unsaved plan edit (RISA-1280). A throwaway repo with the stub stack hook
// and fake pnpm, lsof and nvm (two beside it for a side).
// Tests ./new.sh
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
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
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { redoModel } from "../sessions/slice-redo.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;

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
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const newSh = (...args) => {
    const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), ...args], {
      cwd: main,
      env,
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const newSlice = (topic, n) => newSh("slice", topic, String(n));
  const prdSh = (...args) => {
    const r = spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), ...args], {
      cwd: main,
      env,
      encoding: "utf8",
    });
    return { status: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
  };
  const heads = () => git(main, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const loopsDirs = () => (existsSync(loops) ? readdirSync(loops).sort() : []);
  const branch = (b) => git(main, "branch", "--list", b);

  beforeAll(() => {
    root = realpathSync(tempDir("new-sh-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    mkdirSync(bin);
    mkdirSync(nvm);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LOAD_GATE: "off",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
    };
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter(loopsCopyFilter))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    // The backlog command, for the registry commands/new.sh slice reads (lib.sh's backlog_run).
    copyBacklog(main);
    env.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    git(main, "branch", "prd/r");
    git(main, "branch", "prd/q");
    git(main, "checkout", "-q", "prd/t");
    mkdirSync(join(main, "db"), { recursive: true });
    mkdirSync(join(main, "web"), { recursive: true });
    writeFileSync(join(main, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(main, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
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

  it("says when a new slice's prd branch is behind trunk, never with --base, cutting it either way (RISA-1471)", () => {
    git(main, "branch", "prd/b", "dev");
    // Two commits on dev the prd branch hasn't merged (dev isn't checked out here).
    for (const m of ["feat: one", "feat: two"]) {
      const c = git(main, "commit-tree", "dev^{tree}", "-p", "dev", "-m", m);
      git(main, "update-ref", "refs/heads/dev", c);
    }
    const behind = /behind dev/;

    let r = newSlice("b", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("prd/b is 2 commits behind dev:");
    expect(r.out).toContain("sync --force mid-wave");
    expect(r.out.match(/behind dev/g)).toHaveLength(1);
    expect(git(main, "rev-parse", "slice/b/1")).toBe(git(main, "rev-parse", "prd/b"));
    expect(existsSync(join(loops, "b-1"))).toBe(true);

    r = newSh("--base", "prd/b", "slice", "d", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(behind);
    expect(existsSync(join(loops, "d-1"))).toBe(true);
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
      const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), "slice", "w", "1"], {
        cwd: main,
        env: { ...env, RISA_MACHINE_CONFIG: machine, RISA_SLICE_QUEUE: join(root, "queue-2795") },
        encoding: "utf8",
      });
      expect(r.status, r.stderr).toBe(0);
      const naming = (text) => text.split("\n").filter((l) => /\bm-1\b/.test(l));
      expect(naming(r.stdout)).toHaveLength(1);
      expect(naming(r.stderr)).toEqual([]);
    } finally {
      git(main, "worktree", "remove", "--force", join(loops, "m-1"));
    }
  });

  it("reads a new slice's fields in one node start, refusing an unknown Model (RISA-3586)", () => {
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
      const r = spawnSync(
        "bash",
        [join(main, "loops/commands/new.sh"), "--plan-file", plan, "slice", "f", n],
        {
          cwd: main,
          env: { ...env, PATH: `${shim}:${env.PATH}` },
          encoding: "utf8",
        },
      );
      const reads = readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("slice-fields.mjs"));
      return { status: r.status, out: `${r.stdout}${r.stderr}`, reads };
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
      const rotateTs = join(main, "loops/sessions/rotate.ts");
      const saved = readFileSync(rotateTs, "utf8");
      writeFileSync(rotateTs, 'throw new Error("rotate broke");\n');
      try {
        const before = { heads: heads(), dirs: loopsDirs(), leases: leases() };
        const r = newSlice("r", 1);
        expect(r.status, r.out).toBe(1);
        expect(r.out).toContain("refused: can't tell whether r is flagged replan");
        expect(heads()).toBe(before.heads);
        expect(loopsDirs()).toEqual(before.dirs);
        expect(leases()).toEqual(before.leases);
      } finally {
        writeFileSync(rotateTs, saved);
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

describe("commands/new.sh slice in another repo (RISA-820)", () => {
  let root, home, side, off, env;
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const newSh = (...args) => {
    const r = spawnSync("bash", [join(home, "loops/commands/new.sh"), ...args], {
      cwd: home,
      env,
      encoding: "utf8",
    });
    return { status: r.status, err: r.stderr, out: `${r.stdout}${r.stderr}` };
  };
  const heads = (repo) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const dirs = (repo) => (existsSync(join(repo, ".loops")) ? readdirSync(join(repo, ".loops")).sort() : []);
  const state = () => [home, side, off].map((r) => ({ heads: heads(r), dirs: dirs(r) }));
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
  /** A repo on dev with NAME's config (the stub hooks; HOME also gets loops/ and backlog/). */
  const makeRepo = (dir, name, { self = false, tool = false } = {}) => {
    execFileSync("git", ["init", "-q", "-b", "dev", dir]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const path = stubHookConfig(dir);
    const raw = JSON.parse(readFileSync(path, "utf8"));
    raw.name = name;
    if (self) raw.tool = { ...raw.tool, self: true };
    writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`);
    if (tool) {
      mkdirSync(join(dir, "loops"));
      for (const f of readdirSync(HERE).filter(loopsCopyFilter))
        copyFileSync(join(HERE, f), join(dir, "loops", f));
      copyLoopsFolders(join(dir, "loops"));
      copyBacklog(dir);
    }
    writeFileSync(join(dir, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "chore: init");
    mkdirSync(join(dir, "db"), { recursive: true });
    mkdirSync(join(dir, "web"), { recursive: true });
    writeFileSync(join(dir, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(dir, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
  };
  /** Commits PLAN as TOPIC's plan on a new prd/TOPIC in the home. */
  const planBranch = (topic, plan) => {
    git(home, "checkout", "-q", "-b", `prd/${topic}`, "dev");
    mkdirSync(join(home, "plans"), { recursive: true });
    writeFileSync(join(home, `plans/${topic}-plan.md`), plan);
    git(home, "add", "plans");
    git(home, "commit", "-q", "-m", `docs: plan ${topic}`);
    git(home, "checkout", "-q", "dev");
  };

  beforeAll(() => {
    root = realpathSync(tempDir("new-sh-cross-"));
    home = join(root, "home");
    side = join(root, "side");
    off = join(root, "offside");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    mkdirSync(bin);
    mkdirSync(nvm);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    makeRepo(home, "home", { self: true, tool: true });
    makeRepo(side, "side");
    makeRepo(off, "offside");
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
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      RISA_MACHINE_CONFIG: machine,
      RISA_WORK_SELF: "",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LOAD_GATE: "off",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
    };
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
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("makes the side's topic worktree from its trunk, the marker, then the slice from that branch", () => {
    const r = newSh("slice", "t", "1");
    expect(r.status, r.out).toBe(0);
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
    const text = readFileSync(cfg, "utf8");
    const raw = JSON.parse(text);
    delete raw.tool.self;
    writeFileSync(cfg, JSON.stringify(raw));
    try {
      one(newSh("slice", "t", "6"), "refused: slice t-6: Repo: side is another project");
    } finally {
      writeFileSync(cfg, text);
    }
    expect(state()).toEqual(before);
  });

  it("counts the side's topic worktree toward the side's PRD cap", () => {
    writeFileSync(join(side, ".loops/.prd-cap"), "1\n");
    try {
      const before = state();
      const r = newSh("slice", "u", "1");
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain("already 1 PRD worktrees (cap 1;");
      expect(state()).toEqual(before);
    } finally {
      rmSync(join(side, ".loops/.prd-cap"));
    }
  });

  it("reuses the side's topic worktree for a later slice, and reruns a Sonnet one there on --redo, fresh on opus (RISA-2877)", () => {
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
  });

  it("reruns a home Sonnet slice on its kept worktree with no headless sessions: the ready lines, on opus, no second worktree (RISA-3444)", () => {
    let r = newSh("slice", "t", "8");
    expect(r.status, r.out).toBe(0);
    const wt = join(home, ".loops/t-8");
    const attempt = git(home, "rev-parse", "slice/t/8");
    const worktrees = () => git(home, "worktree", "list", "--porcelain");
    const before = worktrees();
    r = newSh("slice", "t", "8", "--redo", "check-failed-twice");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(
      `Worktree t-8 ready (kept from its sonnet attempt, tag sonnet-attempt/t/8) at ${wt} on slice/t/8`,
    );
    expect(r.out).toContain("spawn its agent on opus");
    // At home: no side's Risa line.
    expect(r.out).not.toContain("bin/risa");
    expect(worktrees()).toBe(before);
    expect(git(home, "rev-parse", "slice/t/8")).toBe(attempt);
    expect(redoModel(home, "t", 8, {})).toBe("opus");
  });

  it("makes a slice with no Repo in the home, as before", () => {
    const r = newSh("slice", "t", "5");
    expect(r.status, r.out).toBe(0);
    expect(git(join(home, ".loops/t-5"), "branch", "--show-current")).toBe("slice/t/5");
    expect(r.out).not.toContain("bin/risa");
    expect(dirs(side)).not.toContain("home-t-5");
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
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const newSlice = (topic, n) => {
    const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), "slice", topic, String(n)], {
      cwd: main,
      env,
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  const newSh = (args, extraEnv = {}) => {
    const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), ...args], {
      cwd: main,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  let cfg;

  beforeAll(async () => {
    root = realpathSync(tempDir("new-sh-store-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    const storeRemote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", storeRemote]);
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    mkdirSync(bin);
    mkdirSync(nvm);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    env = {
      ...process.env,
      ...identity,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      BACKLOG_BY: "",
      BACKLOG_PICKUP: "off",
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "20",
      RISA_LOAD_GATE: "off",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
    };
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter(loopsCopyFilter))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    copyBacklog(main);
    cfg = stubHookConfig(main);
    const raw = JSON.parse(readFileSync(cfg, "utf8"));
    writeFileSync(
      cfg,
      `${JSON.stringify({ ...raw, name: "sample", inbox: { repo: storeRemote, planning: true } }, null, 2)}\n`,
    );
    env.RISA_CONFIG = cfg;
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/s");
    git(main, "checkout", "-q", "prd/s");
    mkdirSync(join(main, "db"), { recursive: true });
    mkdirSync(join(main, "web"), { recursive: true });
    writeFileSync(join(main, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(main, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
    const { storeFor } = await import("../../backlog/inbox-store.mjs");
    const prev = Object.fromEntries(Object.keys(identity).map((k) => [k, process.env[k]]));
    Object.assign(process.env, identity);
    try {
      storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } }).writeFiles(
        [
          "sample/s-plan.md",
          "sample/s-prd.md",
          "sample/t-plan.md",
          "sample/fixes-s-plan.md",
          "sample/fixes-m-plan.md",
          "sample/backlog.md",
        ],
        () => ({
          "sample/s-plan.md": STORE_PLAN,
          "sample/s-prd.md": STORE_PRD,
          "sample/t-plan.md": STORE_T_PLAN,
          "sample/fixes-s-plan.md": STORE_FIXES_PLAN,
          "sample/fixes-m-plan.md": STORE_MOVED_PLAN,
          "sample/backlog.md": STORE_BACKLOG,
        }),
        "seed",
        { log: () => {} },
      );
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
    const status = inWt(wt, "backlog/backlog.mjs", "plans", "status", "fixes-n");
    expect(status.stdout.trim(), status.stderr).toBe("saved");
    const show = inWt(main, "backlog/backlog.mjs", "plans", "show", "fixes-n", "plan");
    expect(show.stdout, show.stderr).toBe(plan);
    const next = inWt(wt, "loops/store/status-trim.ts", "fixes-n", "--next");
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
    const status = inWt(join(loops, "fixes-r"), "backlog/backlog.mjs", "plans", "status", "fixes-r");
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
    expect(git(join(loops, "w"), "branch", "--show-current")).toBe("prd/w");
  });

  describe("a planner's start (RISA-1280)", () => {
    const skeptic = () => join(root, "skeptic");
    const own = () => ({ RISA_SKEPTIC_DIR: skeptic(), RISA_HUB_URL: "" });
    const rmSh = (name) => {
      const r = spawnSync("bash", [join(main, "loops/commands/rm.sh"), name], {
        cwd: main,
        env: { ...env, ...own() },
        encoding: "utf8",
      });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const row = (topic) => {
      const r = inWt(main, "backlog/backlog.mjs", "prd", "show", topic, "--json");
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout);
    };
    const stamp = (topic) => readFileSync(join(skeptic(), `plan-start-${topic}`), "utf8");

    it("checks a store topic out detached at the trunk, no plan branch, its row a draft, the start stamped; a reopen keeps the stamp", () => {
      const r = newSh(["plan", "s"], own());
      expect(r.status, r.out).toBe(0);
      const wt = join(loops, "plan-s");
      expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(wt, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
      expect(git(main, "branch", "--list", "plan/s")).toBe("");
      expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
      expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
      expect(git(wt, "status", "--porcelain")).toBe("");
      expect(row("s").flags).toContain("draft");
      const first = stamp("s");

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
      const add = inWt(main, "backlog/backlog.mjs", "prd", "add", "steady", "flags=standing");
      expect(add.status, add.stderr).toBe(0);
      const r = newSh(["plan", "steady"], own());
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("new store topic: steady");
      // The store holds no preferences here: the repo home, nothing pulled.
      expect(r.out).toContain("nothing to pull: the repo holds the preferences");
      expect(r.out).not.toContain("Warning: prefs pull");
      const status = inWt(join(loops, "plan-steady"), "backlog/backlog.mjs", "plans", "status", "steady");
      expect(status.status, `${status.stdout}${status.stderr}`).toBe(0);
      expect(status.stdout.trim()).toBe("saved");
      expect(row("steady").flags).toEqual(["standing"]);
      expect(existsSync(join(skeptic(), "plan-start-steady"))).toBe(false);
    });
  });
});
