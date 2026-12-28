// Stacks, test databases and gc (commands/new.sh, stack.sh, rm.sh, ls.sh, gc.sh) through
// the config's stack hooks, against a throwaway repo with these scripts copied
// in, the hooks on the sample project's stub (its copy in the repo, named by a
// relative path) and fake pnpm, lsof and nvm on PATH: nothing here touches real
// containers, slots or worktrees. What the project's hooks do is their own
// tests' (scripts/project/).
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_NAME, loadConfig } from "../config/config.ts";
import {
  FIXTURE_CONFIG,
  fixtureTierData,
  STUB_HOOK_COPY,
  stubHookConfig,
} from "../test-support/config-fixture.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { stackDownAtHandoff } from "../build/door.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
// The environment without the project's own variables (its NAME_ prefix): a run
// under a session inherits its records' folder, and the stub claude wrote
// prd-u.json and overwrote backlog.json in the real one (B-871). Without them the
// stub's records go to the throwaway repo's default folder.
const PREFIX = `${loadConfig({ path: FIXTURE_CONFIG }).config.name.toUpperCase().replace(/-/g, "_")}_`;
const compileCache = useCompileCache();
const INHERITED = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith(PREFIX)));
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
// A child's stdin written and closed: a child that exits before reading it closes the pipe,
// and the write's EPIPE is no fault of the run (its status tells), never an uncaught error
// (RISA-4281); any other stdin error fails the run.
const feedStdin = (child, input, fail) => {
  child.stdin.on("error", (e) => {
    if (e.code !== "EPIPE") fail(e);
  });
  child.stdin.end(input);
};

const PLAN = `# Plan: T

## Slice 1: Stackless

Stack: no · Reads: none · Tests: integration

## Slice 2: Needs a stack

Stack: yes · Reads: none · Tests: unit

## Slice 3: To be merged

Stack: no · Reads: none · Tests: unit

## Slice 5: Stack by --stack

Stack: no · Reads: none · Tests: unit

## Slice 6: Run log and states

Stack: no · Reads: none · Tests: unit

## Slice 7: Hand-off, then a fix

Stack: no · Reads: none · Tests: unit

## Slice 8: Migrations behind

Stack: yes · Reads: none · Tests: unit
`;

// The throwaway repo with the scripts and fakes in place, built once for the file at ROOT: each
// lane (below) works on its own copy.
const fixture = (root) => {
  const main = join(root, "repo");
  const bin = join(root, "bin");
  const nvm = join(root, "nvm");
  mkdirSync(bin);
  mkdirSync(nvm);
  writeFileSync(
    join(bin, "pnpm"),
    '#!/usr/bin/env bash\necho "pnpm $*" >> "$FAKE_LOG"\n[[ $1 != install || -z ${FAKE_INSTALL_FAIL:-} ]]\n',
  );
  writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
  for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
  // The stub claude, the nearest one rm.sh finds above it: with STUB_RECORD, it
  // holds that live session record (as session.sh writes it); then it runs
  // rm.sh from STUB_CWD. Its records are the default folder's, the repo's.
  writeFileSync(
    join(bin, "claude"),
    `#!/usr/bin/env bash
echo "$$" > "$STUB_STATE/pid"
[[ -z \${STUB_RECORD:-} ]] || node "$SESSIONS_MJS" set "$STUB_RECORD" "pid=$$" kind=prd "started=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cd "$STUB_CWD" && bash "$RM_SH" "$@" > "$STUB_STATE/out" 2>&1
echo "$?" > "$STUB_STATE/code"
`,
  );
  chmodSync(join(bin, "claude"), 0o755);

  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: [
      "commands/cli.ts",
      "planning/slice-fields.ts",
      "config/config.ts",
      "landing/run-log.ts",
      "shared/is-main.mjs",
      "sessions/sessions.ts",
      "config/host.ts",
      "commands/cost-front.ts",
    ]
      .map((f) => `loops/${f}`)
      // ci/tier-data.mjs (copied below) for the loops/ modules it imports.
      .concat("ci/tier-data.mjs"),
    extra: [
      ...readdirSync(HERE).filter((f) => f.endsWith(".sh")),
      ...readdirSync(join(HERE, "commands"))
        .filter((f) => f.endsWith(".sh"))
        .map((f) => `commands/${f}`),
    ],
  });
  // The backlog/ modules commands/cost-front.ts imports (rm's hub check), with no backlog CLI.
  copyBacklog(main, { roots: ["loops/commands/cost-front.ts"], cli: false });
  // In the repo, named by a relative path: the same in every copy.
  stubHookConfig(main, { copy: true });
  const ciDir = join(HERE, "../ci");
  mkdirSync(join(main, "ci"), { recursive: true });
  for (const f of ["outstanding.mjs", "tier-data.mjs"]) copyFileSync(join(ciDir, f), join(main, "ci", f));
  fixtureTierData(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n.sample-*\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/t-plan.md"), PLAN);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  git(main, "branch", "prd/t");
};
/** @type {string | undefined} */
let template;
afterAll(() => template && removeTemp(template));

// A worktree's stack, as the stub keeps it: its facts, or null without one.
const read = (...p) => readFileSync(join(...p), "utf8");
const stack = (dir) => (existsSync(join(dir, ".sample-stack")) ? read(dir, ".sample-stack") : null);

/**
 * A lane: a copy of the file's repo of its own (made before its first test) and the helpers on
 * it. Each script run is a dozen node and git starts, a second or several, so the lanes run side
 * by side (RISA-3998), each lane's tests in order: they build on each other's worktrees, slots
 * and branches.
 */
const lane = () => {
  const root = realpathSync(tempDir("stack-test-"));
  const main = join(root, "repo");
  const loops = join(main, ".loops");
  const log = join(root, "calls.log");
  const state = join(root, "stack-state");
  const env = {
    ...INHERITED,
    ...compileCache(root),
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    NVM_DIR: join(root, "nvm"),
    FAKE_LOG: log,
    TRUNK: "dev",
    // The temp repo's main, named: never found through `git worktree list` (RISA-3665).
    RISA_MAIN: main,
    RISA_GC_STOPPED_HOURS: "",
    SAMPLE_STACK_STATE: state,
    SAMPLE_STACK_LOG: log,
    RISA_CONFIG: join(main, CONFIG_NAME),
  };
  beforeAll(() => {
    if (!template) {
      template = realpathSync(tempDir("stack-template-"));
      fixture(template);
    }
    for (const f of readdirSync(template)) cpSync(join(template, f), join(root, f), { recursive: true });
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => rmSync(log, { force: true }));
  // Each command in a process group of its own (spawnGroup), ended with its test: the lanes run
  // concurrently, so the lane's own afterEach stands for the running test's onTestFinished.
  const stops = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });
  const started = (cmd, args, opts) =>
    spawnGroup(cmd, args, { ...opts, onFinished: (stop) => stops.push(stop) });

  // A script run as spawnSync's, without holding the event loop: the other lanes' runs go on.
  const sh = (script, args = [], opts = {}) =>
    new Promise((resolve, reject) => {
      const child = started(
        script.endsWith(".sh") ? "bash" : process.execPath,
        [join(main, "loops", script), ...args],
        { cwd: opts.cwd ?? main, env: { ...env, ...opts.env } },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      // Its group ended as it returns, as runGroup's: nothing it left runs into the next call.
      child.on("close", (status) => {
        child.stopGroup();
        resolve({ status, stdout, stderr });
      });
      feedStdin(child, opts.input ?? "", reject);
    });
  const ok = async (script, args, opts) => {
    const r = await sh(script, args, opts);
    if (r.status !== 0) throw new Error(`${script} ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const leases = () => (existsSync(join(loops, ".slots")) ? readdirSync(join(loops, ".slots")) : []);
  // The stub's running projects: PROJECT runs (or not).
  const setRunning = (project, on) => {
    const f = join(state, "running");
    const others = (existsSync(f) ? read(f) : "").split("\n").filter((l) => l && l !== project);
    writeFileSync(f, [...others, ...(on ? [project] : [])].map((l) => `${l}\n`).join(""));
  };
  // A worktree as bare git makes it, for a test of what reads one: commands/new.sh takes seconds.
  const bare = (name, branch, from) => {
    git(main, "worktree", "add", "-q", "-b", branch, join(loops, name), from);
    return join(loops, name);
  };
  // One with a stack, as `stack up` in it makes it, for a test of what comes after: commands/new.sh's
  // own stack is its own tests'.
  const stacked = async (name, branch, from) => {
    const dir = bare(name, branch, from);
    await ok("commands/stack.sh", ["up"], { cwd: dir });
    return dir;
  };
  // A finished test's worktree gone with its branch and slot, where rm.sh isn't what is tested.
  const drop = (name) => {
    const dir = join(loops, name);
    const branch = git(dir, "branch", "--show-current");
    git(main, "worktree", "remove", "--force", dir);
    git(main, "branch", "-q", "-D", branch);
    for (const s of leases())
      if (read(loops, ".slots", s, "name").trim() === name)
        rmSync(join(loops, ".slots", s), { recursive: true });
  };
  // A checkout of prd/t, to merge slices in.
  const prdTree = () => {
    const dir = join(root, "prd-t");
    if (!existsSync(dir)) git(main, "worktree", "add", "-q", dir, "prd/t");
    return dir;
  };
  return {
    root,
    main,
    loops,
    log,
    env,
    state,
    sh,
    ok,
    calls,
    leases,
    setRunning,
    bare,
    stacked,
    drop,
    prdTree,
    started,
  };
};
/** A lane's describe: its tests in order, beside the other lanes, each with twice the usual limit (five lanes share the machine). */
describe("feedStdin (RISA-4281)", () => {
  // Resolves on close with the status, or rejects on the first error fed to fail.
  const run = (script, input, onStart = () => {}) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(process.execPath, ["-e", script]);
      child.on("error", reject);
      child.on("close", (status) => resolve(status));
      feedStdin(child, input, reject);
      onStart(child);
    });

  it("a child that exits before reading its stdin raises no uncaught error", async () => {
    // More than a pipe holds, so the write is still pending when the child has gone.
    const status = await run("process.exit(3)", "x".repeat(4 * 1024 * 1024));
    expect(status).toBe(3);
  });

  it("any other stdin error still fails the run", async () => {
    const boom = Object.assign(new Error("stdin broke"), { code: "EIO" });
    await expect(
      run("setTimeout(() => {}, 5000)", "", (child) => child.stdin.emit("error", boom)),
    ).rejects.toBe(boom);
  });
});

const inOrder = { concurrent: false, timeout: scaledWait(BASE.testTimeout * 2) };

describe("lane: new.sh, stack up and down, rm.sh", { concurrent: true }, () => {
  const { root, main, loops, env, sh, ok, calls, leases, setRunning, bare, stacked, drop } = lane();

  describe("commands/new.sh slice", inOrder, () => {
    it("makes a Stack: no slice stackless, with its own test database", async () => {
      const out = await ok("commands/new.sh", ["slice", "t", "1"]);
      expect(out).toMatch(/Stack: no/);
      expect(out).toMatch(/^ {2}model {8}spawn its agent on opus /m);
      const dir = join(loops, "t-1");
      expect(stack(dir)).toBeNull();
      // The stackless env through the stack down hook, and its own test database.
      expect(calls()).toMatch(/^stack down t-1 --base prd\/t\ntest-db use t-1\n/m);
      expect(out).toMatch(/integration tests use sample test database sample_t-1/);
      expect(leases()).toEqual([]);
      expect(calls()).toMatch(/pnpm install --frozen-lockfile/);
      expect(calls()).not.toMatch(/^stack up/m);
    });

    it("gives a Stack: yes slice a slot and a stack, and no test container of its own", async () => {
      const out = await ok("commands/new.sh", ["slice", "t", "2"]);
      expect(out).toMatch(/Stack: yes/);
      const dir = join(loops, "t-2");
      expect(stack(dir)).toMatch(/^project=sample-loop1$/m);
      expect(leases()).toEqual(["1"]);
      // The stackless env first (before install), then the stack.
      expect(calls()).toMatch(/^stack down t-2 --base prd\/t\n(.*\n)*stack up t-2 --slot 1 --base prd\/t$/m);
      // The hook's facts, printed.
      expect(out).toMatch(
        /→ http:\/\/localhost:6173\n {2}sample stack sample-loop1 \(project sample-loop1\)\n/,
      );
      expect(out).toMatch(/pnpm test:integration → sample test database sample_t-2/);
    });

    it("gives the slot back when a stacked worktree's install fails, leaving it stackless", async () => {
      const before = leases();
      const r = await sh("commands/new.sh", ["--stack", "slice", "t", "5"], {
        env: { FAKE_INSTALL_FAIL: "1" },
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/install failed for t-5 \(it stays a worktree without a stack\)/);
      const dir = join(loops, "t-5");
      expect(calls()).toMatch(/^stack down t-5 --base prd\/t$/m);
      expect(calls()).not.toMatch(/^stack up t-5/m);
      expect(stack(dir)).toBeNull();
      expect(leases()).toEqual(before);
      drop("t-5");
    });
  });

  describe("commands/new.sh by a relative path, as pnpm prd runs it", inOrder, () => {
    // commands/new.sh cds into the new worktree before it writes the env files; the stack
    // hooks must still run from the tool's checkout, not from that worktree's,
    // which on a branch older than the hooks has no hook scripts at all. (commands/new.sh
    // fails when any hook does, so its success says the test-db hook ran too.)
    it("writes a worktree's env files with the tool's hooks on a branch that predates them", async () => {
      const hooks = dirname(STUB_HOOK_COPY);
      const tmp = join(root, "old-branch");
      git(main, "worktree", "add", "-q", "-b", "hotfix/old", tmp, "dev");
      git(tmp, "rm", "-q", "-r", hooks);
      git(tmp, "commit", "-q", "-m", "chore: before the stack hooks");
      git(main, "worktree", "remove", tmp);
      // With a stack every hook runs: the stackless env, the test database, then the stack.
      const before = leases().length;
      const r = runGroup("bash", ["loops/commands/new.sh", "--stack", "hotfix", "old"], {
        cwd: main,
        encoding: "utf8",
        env,
      });
      if (r.status !== 0) throw new Error(`commands/new.sh failed:\n${r.stdout}\n${r.stderr}`);
      const dir = join(loops, "hotfix-old");
      expect(existsSync(join(dir, hooks))).toBe(false);
      expect(stack(dir)).toMatch(/^slot=\d+$/m);
      expect(leases().length).toBe(before + 1);
      drop("hotfix-old");
    });
  });

  describe("stack up and down", inOrder, () => {
    it("adds a stack to a stackless worktree, then removes all of it", async () => {
      const dir = join(loops, "t-1");
      const up = await ok("commands/stack.sh", ["up"], { cwd: dir });
      expect(up).toMatch(/Stack up for t-1 \(slot 2/);
      expect(stack(dir)).toMatch(/^project=sample-loop2$/m);
      expect(leases().sort()).toEqual(["1", "2"]);
      expect(calls()).toMatch(/^stack up t-1 --slot 2 --base prd\/t$/m);

      // Its facts, from the stack status hook: the same slot, project and port.
      const facts = await ok("commands/stack.sh", ["status", "t-1"]);
      for (const f of ["slot=2", "project=sample-loop2", "web_port=6273"])
        expect(facts.split("\n")).toContain(f);
      expect(up).toMatch(/→ http:\/\/localhost:6273\n {2}sample stack sample-loop2\n/);
      // The ready hook's facts and exit, passed on.
      const ready = () => sh("commands/stack.sh", ["ready", "t-1"]);
      const r = await ready();
      expect([r.status, r.stdout]).toEqual([0, expect.stringMatching(/^containers=1\/1\nready=yes$/m)]);
      setRunning("sample-loop2", false);
      expect((await ready()).status).toBe(1);
      expect((await ready()).stdout).toMatch(/^containers=0\/1\nready=no$/m);
      // Up again on a stack it has: started, not leased again.
      expect(await ok("commands/stack.sh", ["up", "t-1"])).toMatch(
        /t-1 already has a stack \([^)]+\); starting it/,
      );
      expect(leases().sort()).toEqual(["1", "2"]);

      expect(calls()).toMatch(/^stack up t-1 --base prd\/t$/m);
      const down = await ok("commands/stack.sh", ["down", "t-1"]);
      expect(down).toMatch(/sample-loop2 removed, slot released/);
      expect(calls()).toMatch(/^stack down t-1 --base prd\/t$/m);
      expect(stack(dir)).toBeNull();
      expect(leases()).toEqual(["1"]);
    });

    it("says so for a worktree without a stack, and releases no other's slot", async () => {
      expect(await ok("commands/stack.sh", ["down", "t-1"])).toMatch(/has no stack/);
      expect(await ok("commands/stack.sh", ["status", "t-1"])).toBe("");
      expect(leases()).toEqual(["1"]);
    });

    it("prints the usage on --help or -h anywhere, touching nothing (RISA-1357)", async () => {
      const dir = join(loops, "t-1");
      const before = leases().sort();
      for (const cmd of ["up", "down", "status", "ready"])
        for (const flag of ["--help", "-h"])
          for (const args of [
            [cmd, flag],
            [cmd, "t-1", flag],
            [cmd, flag, "t-1"],
          ]) {
            const r = await sh("commands/stack.sh", args, { cwd: dir });
            expect([args, r.status, r.stderr]).toEqual([args, 0, ""]);
            expect(r.stdout).toMatch(/^Add, remove or read a worktree's dev stack/);
            expect(r.stdout).toMatch(/stack\.sh up \[name\]/);
          }
      // No hook ran (no compose, migrate or seed), no slot leased, no stack made.
      expect(calls()).toBe("");
      expect(leases().sort()).toEqual(before);
      expect(stack(dir)).toBeNull();
    });
  });

  describe("rm.sh", inOrder, () => {
    it("keeps the worktree when its stack down hook fails", async () => {
      await stacked("t-5", "slice/t/5", "prd/t");
      const r = await sh("commands/rm.sh", ["t-5"], { env: { SAMPLE_STACK_FAIL: "down:t-5" } });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/couldn't take down t-5's stack; the worktree stays/);
      expect(existsSync(join(loops, "t-5"))).toBe(true);
    });

    it("then takes down its stack and drops its test database through the hooks", async () => {
      expect(stack(join(loops, "t-5"))).toMatch(/^slot=/m);
      await ok("commands/rm.sh", ["t-5"]);
      expect(calls()).toMatch(/^stack down t-5\ntest-db drop t-5$/m);
      expect(existsSync(join(loops, "t-5"))).toBe(false);
      expect(leases()).toEqual(["1"]);
    });

    it("removes the worktree's session record and leaves the others", async () => {
      bare("plan-r", "plan/r", "dev");
      const sessions = join(loops, ".sessions");
      mkdirSync(sessions, { recursive: true });
      for (const n of ["plan-r", "prd-other"]) writeFileSync(join(sessions, `${n}.json`), '{"pid":1}\n');
      await ok("commands/rm.sh", ["plan-r"]);
      expect(existsSync(join(sessions, "plan-r.json"))).toBe(false);
      expect(existsSync(join(sessions, "prd-other.json"))).toBe(true);
    });
  });
});

describe("lane: status and gc", { concurrent: true }, () => {
  const { main, loops, ok, calls, leases, setRunning, bare, stacked, drop, prdTree } = lane();

  // t-1 a fresh slice, t-2 one whose stack holds slot 1 (sample-loop1): commands/new.sh's own
  // lane makes them that way; bare worktrees and stack up stand in here.
  beforeAll(async () => {
    bare("t-1", "slice/t/1", "prd/t");
    await stacked("t-2", "slice/t/2", "prd/t");
  });

  describe("status and gc", inOrder, () => {
    // Every ls.sh and gc.sh call walks every worktree, with a dozen or more git
    // and node starts each (B-740): a walk is 1-2 s alone and several times that
    // under load, a worktree more adds a fraction of that. So each test sets up
    // every state it reads side by side, in bare worktrees (commands/new.sh's are its own
    // tests'), and reads them in one walk per script, not one per state
    // (RISA-1258: at 3-5 walks a state apart, 9 s alone and past 20 s at load 28).
    it("flags a merged slice, not a fresh one, and gc removes it only after a yes", async () => {
      // t-1 fresh; t-3 merged and landed; t-5 merged after the landing, so its
      // wave hasn't: the worktree stays for a fix, and says so.
      const prd = prdTree();
      for (const n of [3, 5]) {
        const dir = bare(`t-${n}`, `slice/t/${n}`, "prd/t");
        writeFileSync(join(dir, `work-${n}.txt`), "done\n");
        git(dir, "add", ".");
        git(dir, "commit", "-q", "-m", `feat(t): work ${n}`);
      }
      const merge = (n) =>
        git(prd, "merge", "--no-ff", "-q", "-m", `feat(t): merge slice ${n}`, `slice/t/${n}`);
      merge(3);
      git(main, "merge", "--no-ff", "-q", "-m", "feat(t): land", "prd/t");
      merge(5);

      const status = await ok("commands/ls.sh", []);
      expect(status.match(/^merged: .*$/gm)).toEqual([
        "merged: t-3 (slice/t/3 is merged into prd/t): pnpm prd gc",
      ]);
      expect(status).toMatch(/^ {2}t-5: handed off$/m);
      expect(status).toMatch(/sample test database: stopped/);

      // gc lists what it would take and what it keeps before it asks.
      const no = await ok("commands/gc.sh", [], { input: "n\n" });
      expect(no).toMatch(/^remove {6}t-3 /m);
      expect(no).toMatch(/^keep {8}t-5 \(merged, but its wave hasn't landed\)/m);
      expect(no).not.toMatch(/t-1/);
      expect(no).toMatch(/Nothing changed/);
      expect(existsSync(join(loops, "t-3"))).toBe(true);

      const out = await ok("commands/gc.sh", [], { input: "y\n" });
      expect(out).toMatch(/Cleaned up 1/);
      expect(existsSync(join(loops, "t-3"))).toBe(false);
      expect(git(main, "branch", "--list", "slice/t/3")).toBe("");
      expect(calls()).toMatch(/^test-db drop t-3$/m);
      for (const n of [1, 5]) expect(existsSync(join(loops, `t-${n}`))).toBe(true);
      drop("t-5");
    });

    it("flags a stack stopped for over a day, and gc takes it down but keeps the worktree", async () => {
      // t-2's stack stopped three days, beside three bare worktrees with a stack
      // the stub reads from their .sample-stack: stopped three days but running
      // again, stopped a minute, and one whose ready hook fails.
      const dir = join(loops, "t-2");
      setRunning("sample-loop1", false);
      writeFileSync(join(dir, ".sample-stopped-secs"), `${3 * 86400}\n`);
      const others = { run: [true, 3 * 86400], fresh: [false, 60], fail: [false, 3 * 86400] };
      const failed = { env: { SAMPLE_STACK_FAIL: "ready:st-fail" } };
      try {
        for (const [i, [n, [running, secs]]] of Object.entries(others).entries()) {
          const d = bare(`st-${n}`, `hotfix/st-${n}`, "dev");
          writeFileSync(join(d, ".sample-stack"), `project=sample-${n}\nweb_port=${7073 + i * 100}\n`);
          writeFileSync(join(d, ".sample-stopped-secs"), `${secs}\n`);
          setRunning(`sample-${n}`, running);
        }
        const status = await ok("commands/ls.sh", [], failed);
        expect(status.match(/^stopped stack: .*$/gm)).toEqual([
          "stopped stack: t-2 (sample-loop1 stopped 3d ago): pnpm prd gc",
        ]);
        // A failed ready hook is no answer, not "no stack": ls says unknown, gc keeps it.
        expect(status).toMatch(/^st-fail +\? .* unknown +\? \(the stackReady hook failed\)$/m);
        const listed = await ok("commands/gc.sh", ["--list"], failed);
        expect(listed).toMatch(/^keep {8}st-fail \(its stack is unknown: the stackReady hook failed\)$/m);
        expect(listed.match(/^stack down .*$/gm)).toEqual([
          "stack down  t-2 (sample-loop1 stopped 3d ago; the worktree stays)",
        ]);

        const out = await ok("commands/gc.sh", ["--yes"], failed);
        expect(out.match(/^stack down .*$/gm)).toEqual([
          "stack down  t-2 (sample-loop1 stopped 3d ago; the worktree stays)",
        ]);
        expect(calls().match(/^stack down .*$/gm)).toEqual([expect.stringMatching(/^stack down t-2\b/)]);
        expect(existsSync(dir)).toBe(true);
        expect(stack(dir)).toBeNull();
        expect(leases()).toEqual([]);
        for (const n of Object.keys(others))
          expect(stack(join(loops, `st-${n}`))).toMatch(/^project=sample-/m);
      } finally {
        for (const n of Object.keys(others)) {
          if (existsSync(join(loops, `st-${n}`))) drop(`st-${n}`);
          setRunning(`sample-${n}`, false);
        }
      }
    });
  });
});

describe("lane: the run log and a slice's place", { concurrent: true }, () => {
  const { root, main, loops, log, env, sh, ok, calls, leases, bare, stacked, drop, prdTree } = lane();

  describe("the run log", inOrder, () => {
    it("records a slice's start at commands/new.sh and its end at rm.sh, the config rm reads being the worktree's own (RISA-972)", async () => {
      const runLog = join(root, "run-log.jsonl");
      await ok("commands/new.sh", ["slice", "t", "6"], { env: { RISA_RUN_LOG: runLog } });
      // The worktree's own committed copy of the sample config, pinned (a found one gives way to
      // the main checkout's by itself, config.ts) and gone before rm logs the end.
      const own = join(loops, "t-6", "risa.json");
      expect(existsSync(own)).toBe(true);
      const removed = await sh("commands/rm.sh", ["t-6"], {
        env: { RISA_CONFIG: own, RISA_CONFIG_FOUND: "", RISA_RUN_LOG: runLog },
      });
      expect(`${removed.stdout}${removed.stderr}`).not.toMatch(/no project config/);
      expect(removed.status).toBe(0);
      expect(existsSync(join(loops, "t-6"))).toBe(false);
      const events = read(runLog)
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      expect(events).toEqual([
        expect.objectContaining({
          kind: "slice-start",
          topic: "t",
          name: "t-6",
          branch: "slice/t/6",
          slice: 6,
        }),
        expect.objectContaining({
          kind: "slice-end",
          topic: "t",
          name: "t-6",
          branch: "slice/t/6",
          merged: true,
        }),
      ]);
    });
  });

  describe("a slice's place in its wave", inOrder, () => {
    const state = (dir, going) =>
      execFileSync(
        "bash",
        [
          "-c",
          'source "$1/commands/stack-lib.sh"; slice_state "$2" "$3"',
          "x",
          join(main, "loops"),
          dir,
          going,
        ],
        {
          encoding: "utf8",
          env,
        },
      ).trim();

    it("reads working, handed off, waiting for the run, then fixing after a second commit", async () => {
      const dir = bare("t-6", "slice/t/6", "prd/t");
      writeFileSync(join(dir, "six.txt"), "1\n");
      git(dir, "add", "six.txt");
      git(dir, "commit", "-q", "-m", "feat(t): six");
      expect(state(dir, "0")).toBe("working");
      git(prdTree(), "merge", "--no-ff", "-q", "-m", "feat(t): merge slice 6", "slice/t/6");
      expect(state(dir, "0")).toBe("handed off");
      expect(state(dir, "1")).toBe("waiting for the run");
      git(dir, "merge", "--no-ff", "-q", "-m", "chore(t): merge prd/t for a fix", "prd/t");
      writeFileSync(join(dir, "six.txt"), "2\n");
      git(dir, "commit", "-q", "-am", "fix(t): six");
      expect(state(dir, "1")).toBe("fixing");
      drop("t-6");
    });

    it("a hand-off's read takes its stack down, quiet with none, and stack up takes it again for a fix (RISA-3108)", async () => {
      const dir = await stacked("t-7", "slice/t/7", "prd/t");
      expect(stack(dir)).toMatch(/^slot=[0-9]/m);
      const leased = leases().length;
      const atHandoff = () =>
        stackDownAtHandoff(main, "t", "7", { stackSh: join(main, "loops", "commands", "stack.sh"), env });
      expect(atHandoff()).toEqual({ said: expect.stringMatching(/Stack down for t-7/), failed: false });
      expect(calls()).toMatch(/^stack down t-7 --base prd\/t$/m);
      expect(stack(dir)).toBeNull();
      expect(leases()).toHaveLength(leased - 1);
      // None up: no word and no hook call; a slice with no worktree, the same.
      rmSync(log, { force: true });
      expect(atHandoff()).toEqual({ said: "", failed: false });
      expect(
        stackDownAtHandoff(main, "t", "99", { stackSh: join(main, "loops", "commands", "stack.sh"), env }),
      ).toEqual({
        said: "",
        failed: false,
      });
      expect(calls()).not.toMatch(/^stack down/m);
      expect(await ok("commands/stack.sh", ["up"], { cwd: dir })).toMatch(/Stack up for t-7/);
      drop("t-7");
    });
  });
});

describe("lane: stack reset, no stack hooks, rm.sh from inside", { concurrent: true }, () => {
  const { root, main, loops, log, env, sh, ok, calls, leases, setRunning, bare, drop, started } = lane();

  describe("stack reset, the calling worktree's own stack only (RISA-1385)", inOrder, () => {
    const resets = () => calls().match(/^stack reset .*$/gm) ?? [];
    const data = (dir) => (existsSync(join(dir, ".sample-data")) ? read(dir, ".sample-data") : null);
    let own, other, project;
    beforeAll(async () => {
      own = bare("rs-own", "hotfix/rs-own", "dev");
      other = bare("rs-other", "hotfix/rs-other", "dev");
      await ok("commands/stack.sh", ["up"], { cwd: own });
      project = stack(own).match(/^project=(.*)$/m)[1];
    });
    afterAll(() => {
      for (const n of ["rs-own", "rs-other"]) drop(n);
      setRunning(project, false);
    });

    it("resets the stack of the worktree it runs in, through the hook, keeping its project", async () => {
      writeFileSync(join(own, ".sample-data"), "stale\n");
      rmSync(log, { force: true });
      const r = await sh("commands/stack.sh", ["reset"], { cwd: own });
      expect([r.status, r.stderr]).toEqual([0, ""]);
      expect(resets()).toEqual(["stack reset rs-own --base dev"]);
      expect(data(own)).toBe("reset\n");
      expect(stack(own)).toMatch(new RegExp(`^project=${project}$`, "m"));
    });

    it("refuses the main checkout, a name, no stack, another's lease and a remote host, resetting nothing", async () => {
      writeFileSync(join(own, ".sample-data"), "stale\n");
      const refused = async (args, cwd) => {
        const r = await sh("commands/stack.sh", args, { cwd });
        expect([args, cwd, r.status]).toEqual([args, cwd, 1]);
        expect(r.stderr).toMatch(/stack reset/);
      };
      await refused(["reset"], main);
      await refused(["reset", "rs-own"], main);
      await refused(["reset", "rs-own"], own);
      await refused(["reset"], other);
      // A stack in the other worktree, its slot's lease held by another worktree.
      const slot = leases().find((s) => read(loops, ".slots", s, "name").trim() === "rs-own");
      writeFileSync(join(other, ".sample-stack"), `slot=${slot}\nproject=sample-loop${slot}\n`);
      await refused(["reset"], other);
      rmSync(join(other, ".sample-stack"));
      // A worktree holding a lease of its own whose stack's facts name another's slot.
      const facts = stack(own);
      const spare = "18";
      mkdirSync(join(loops, ".slots", spare), { recursive: true });
      writeFileSync(join(loops, ".slots", spare, "name"), "rs-other\n");
      writeFileSync(join(other, ".sample-stack"), facts);
      try {
        await refused(["reset"], other);
      } finally {
        rmSync(join(other, ".sample-stack"));
        rmSync(join(loops, ".slots", spare), { recursive: true });
      }
      // Its own stack, but on another host.
      writeFileSync(join(own, ".sample-stack"), `${facts}host=db.example.com\n`);
      try {
        await refused(["reset"], own);
      } finally {
        writeFileSync(join(own, ".sample-stack"), facts);
      }
      expect(resets()).toEqual([]);
      expect(data(own)).toBe("stale\n");
    });

    it("refuses with no stackReset hook, and a failed hook keeps the lease", async () => {
      const raw = JSON.parse(read(env.RISA_CONFIG));
      delete raw.hooks.stackReset;
      const config = join(main, ".sample-config-no-reset.json");
      writeFileSync(config, JSON.stringify(raw));
      writeFileSync(join(own, ".sample-data"), "stale\n");
      const none = await sh("commands/stack.sh", ["reset"], { cwd: own, env: { RISA_CONFIG: config } });
      expect(none.status).toBe(1);
      expect(none.stderr).toMatch(/no stackReset hook in the config/);
      expect(resets()).toEqual([]);
      expect(data(own)).toBe("stale\n");
      expect(calls()).not.toMatch(/^stack (down|up) /m);

      const held = leases().sort();
      const failed = await sh("commands/stack.sh", ["reset"], {
        cwd: own,
        env: { SAMPLE_STACK_FAIL: "reset:rs-own" },
      });
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toMatch(/stack reset failed for rs-own/);
      expect(leases().sort()).toEqual(held);
      expect(stack(own)).toMatch(/^project=/m);
    });

    it("names reset in --help, running no hook", async () => {
      const r = await sh("commands/stack.sh", ["reset", "--help"], { cwd: own });
      expect([r.status, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toMatch(/stack\.sh reset/);
      expect(calls()).toBe("");
    });
  });

  describe("a repo with no stack or testDb hooks (RISA-973)", inOrder, () => {
    // One worktree through its life: a PRD's, the kind that asks for a stack by default.
    let opts;
    beforeAll(async () => {
      const raw = JSON.parse(read(env.RISA_CONFIG));
      for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
      const config = join(loops, "no-stack-hooks.json");
      writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
      opts = { env: { RISA_CONFIG: config } };
    });
    afterAll(() => rmSync(opts.env.RISA_CONFIG, { force: true }));

    it("starts a PRD worktree with no stack instead of finding every slot taken (RISA-985)", async () => {
      const made = await sh("commands/new.sh", ["prd", "nostack"], opts);
      expect(made.stderr).not.toMatch(/stackless env failed|slots are taken|no value for hooks/);
      expect(made.status).toBe(0);
      expect(made.stdout).toMatch(/no stack hooks in the config: nostack gets no stack/);
      expect(existsSync(join(loops, "nostack"))).toBe(true);
      // Earlier tests may hold slots; none is this worktree's.
      const holders = leases().map((s) => read(join(loops, ".slots", s, "name")).trim());
      expect(holders).not.toContain("nostack");
      expect(calls()).not.toMatch(/^(stack|test-db) /m);
    });

    it("ls.sh says there is no test database, not unknown (RISA-977)", async () => {
      const status = await ok("commands/ls.sh", [], opts);
      expect(status).toContain("test database: none (no testDb hook)");
      expect(status).not.toMatch(/test database: unknown/);
    });

    it("stack down, status and ready say there is no stack, and down frees a leased slot (RISA-991)", async () => {
      // A lease left from before the hooks went: down gives it back.
      mkdirSync(join(loops, ".slots", "19"), { recursive: true });
      writeFileSync(join(loops, ".slots", "19", "name"), "nostack\n");
      const down = await sh("commands/stack.sh", ["down", "nostack"], opts);
      expect(down.stderr).not.toMatch(/no value for hooks/);
      expect([down.status, down.stdout]).toEqual([0, "nostack has no stack\n"]);
      expect(leases()).not.toContain("19");
      for (const cmd of ["status", "ready"]) {
        const r = await sh("commands/stack.sh", [cmd, "nostack"], opts);
        expect([r.status, r.stdout, r.stderr]).toEqual([0, "", "nostack: no stack hooks in the config\n"]);
      }
      expect(calls()).toBe("");
    });

    it("rm.sh removes it, skipping the steps those hooks would do", async () => {
      const removed = await sh("commands/rm.sh", ["nostack"], opts);
      expect(removed.stderr).not.toMatch(/couldn't take down|no value for hooks/);
      expect(removed.status).toBe(0);
      expect(existsSync(join(loops, "nostack"))).toBe(false);
      expect(calls()).not.toMatch(/^(stack|test-db) /m);
    });
  });

  describe("rm.sh from inside the worktree it removes (B-812)", inOrder, () => {
    const stubState = () => join(root, "stub-state");
    const sessions = () => join(loops, ".sessions");
    /** Runs rm.sh ARGS (space-separated) from CWD under the stub claude; resolves {signal, out, code, pid}. */
    const underClaude = (args, cwd, record) =>
      new Promise((resolve) => {
        rmSync(stubState(), { recursive: true, force: true });
        mkdirSync(stubState(), { recursive: true });
        const child = started(join(root, "bin", "claude"), args.split(" "), {
          cwd: main,
          stdio: "ignore",
          env: {
            ...env,
            STUB_STATE: stubState(),
            STUB_CWD: cwd,
            STUB_RECORD: record ?? "",
            SESSIONS_MJS: join(main, "loops/sessions/sessions.ts"),
            RM_SH: join(main, "loops/commands/rm.sh"),
          },
        });
        child.on("close", (_code, signal) => {
          const f = (n) => (existsSync(join(stubState(), n)) ? read(stubState(), n) : "");
          resolve({ signal, out: f("out"), code: f("code").trim(), pid: Number(f("pid")) });
        });
      });
    beforeAll(() => void bare("u", "prd/u", "dev"));
    beforeEach(() => rmSync(sessions(), { recursive: true, force: true }));

    it("refuses another caller inside it, with the line to run from the main checkout", async () => {
      // A claude with no record (its orchestrator, maybe): the line ends it too.
      const r = await underClaude("u", join(loops, "u"));
      expect(r.signal).toBeNull();
      expect(r.code).toBe("1");
      expect(r.out).toContain(
        `rm: this shell is inside u, which rm would delete under it; run instead: cd ${main} && pnpm prd rm u && pnpm prd end`,
      );
      expect(existsSync(join(loops, "u"))).toBe(true);
      // Another session's claude, in a folder of it: no end in the line, and its options kept.
      const other = await underClaude("u --keep-branch", join(loops, "u", "plans"), "backlog");
      expect(other.code).toBe("1");
      expect(other.out).toMatch(/run instead: cd \S+ && pnpm prd rm u --keep-branch\n$/);
      expect(existsSync(join(loops, "u"))).toBe(true);
      // The stub's record went to the repo's own folder, not an inherited one (B-871).
      expect(JSON.parse(read(sessions(), "backlog.json"))).toMatchObject({ pid: other.pid, kind: "prd" });
    });

    // Its own session's rm from inside, which rm then ends: rm-session.test.mjs and rm-row-left.test.mjs.
    it("from the main checkout removes it and its record, and ends no session", async () => {
      const r = await underClaude("u", main, "prd-u");
      expect(r.signal).toBeNull();
      expect(r.code).toBe("0");
      expect(r.out).toMatch(/^Removed u and its branch prd\/u/m);
      expect(r.out).not.toMatch(/Ending/);
      expect(existsSync(join(loops, "u"))).toBe(false);
      expect(existsSync(join(sessions(), "prd-u.json"))).toBe(false);
    });
  });
});

describe("lane: serve and the browser checks", { concurrent: true }, () => {
  const { root, main, log, env, state, sh, calls, stacked } = lane();

  describe("serve and the browser checks on a stack whose migrations trail (RISA-1179)", inOrder, () => {
    it("refuse with the hook's line and the reset, starting no server; current or with no hook, both run", async () => {
      const dir = await stacked("t-8", "slice/t/8", "prd/t");
      expect(stack(dir)).toMatch(/^web_port=[0-9]+$/m);
      // A browser check the sample's browser hook runs from the worktree's top.
      mkdirSync(join(dir, "tools/browser-checks"), { recursive: true });
      writeFileSync(join(dir, "tools/checks"), "# check cap never-exits e2e\nspecpass 30 no yes\n");
      writeFileSync(
        join(dir, "tools/browser-checks/specpass.mjs"),
        'console.log("PASS core (1ms)\\n1/1 passed");\n',
      );
      writeFileSync(join(dir, ".nvmrc"), `${process.versions.node.split(".")[0]}\n`);
      // The same config, with a manifest and with or without the migrations hook.
      const base = JSON.parse(read(env.RISA_CONFIG));
      base.paths.checksManifest = "tools/checks";
      const withHook = structuredClone(base);
      withHook.hooks.migrationsBehind = `bash ${STUB_HOOK_COPY} migrations-behind`;
      // In the main checkout (ignored), so the hooks run from it, as the stub's copy is there.
      const configs = {
        hook: join(main, ".sample-config-hook.json"),
        none: join(main, ".sample-config-none.json"),
      };
      writeFileSync(configs.hook, JSON.stringify(withHook));
      writeFileSync(configs.none, JSON.stringify(base));
      const browserLog = join(root, "browser-runs.log");
      const runEnv = (config) => ({
        RISA_CONFIG: config,
        RISA_BROWSER_LEASES: join(root, "browser-leases"),
        RISA_BROWSER_FLAKES: join(root, "flakes.log"),
        RISA_RUN_LOG: join(root, "run-log.jsonl"),
        RISA_BROWSER_PAUSE: "0",
        RISA_LOAD_GATE: "off",
        SAMPLE_BROWSER_LOG: browserLog,
      });
      const served = () => calls().match(/^serve t-8.*$/gm) ?? [];
      const runs = () => (existsSync(browserLog) ? read(browserLog) : "");
      const behind = join(state, "migrations-behind");

      writeFileSync(behind, "missing 0042_add_due_date\n");
      const serve = await sh("commands/cli.ts", ["serve", "t-8"], { env: runEnv(configs.hook) });
      expect(serve.status).not.toBe(0);
      expect(serve.stderr).toMatch(/migrations trail the repo's[^\n]*\n {2}missing 0042_add_due_date\n/);
      expect(serve.stderr).toMatch(/Reset its datastore in .*t-8 first: pnpm datastore:reset/);
      const check = await sh("commands/browser.sh", ["specpass"], { cwd: dir, env: runEnv(configs.hook) });
      expect(check.status).not.toBe(0);
      expect(check.stderr).toMatch(/missing 0042_add_due_date/);
      expect(check.stderr).toMatch(/pnpm datastore:reset/);
      expect(calls()).toMatch(/^migrations-behind t-8$/m);
      expect(served()).toEqual([]);
      expect(runs()).toBe("");
      // A stop is never refused.
      expect(
        (await sh("commands/cli.ts", ["serve", "t-8", "--stop"], { env: runEnv(configs.hook) })).status,
      ).toBe(0);

      // Current, and with no hook: both run as before.
      rmSync(behind);
      for (const config of [configs.hook, configs.none]) {
        rmSync(log, { force: true });
        rmSync(browserLog, { force: true });
        const s = await sh("commands/cli.ts", ["serve", "t-8"], { env: runEnv(config) });
        expect([s.status, s.stdout]).toEqual([0, expect.stringMatching(/t-8 is running at/)]);
        const b = await sh("commands/browser.sh", ["specpass"], { cwd: dir, env: runEnv(config) });
        expect([b.status, b.stderr]).toEqual([0, ""]);
        expect(runs()).toMatch(/^run specpass/m);
        expect(served()).toEqual(["serve t-8", "serve t-8 --built --fresh"]);
        expect(calls().includes("migrations-behind")).toBe(config === configs.hook);
      }
    });
  });
});
