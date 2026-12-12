// Stacks, test databases and gc (commands/new.sh, stack.sh, rm.sh, ls.sh, gc.sh) through
// the config's stack hooks, against a throwaway repo with these scripts copied
// in, the hooks on the sample project's stub (its copy in the repo, named by a
// relative path) and fake pnpm, lsof and nvm on PATH: nothing here touches real
// containers, slots or worktrees. What the project's hooks do is their own
// tests' (scripts/project/).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.mjs";
import {
  FIXTURE_CONFIG,
  fixtureTierData,
  STUB_HOOK_COPY,
  stubHookConfig,
} from "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { stackDownAtHandoff } from "../sessions/handoff-stack.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
// The environment without the project's own variables (its NAME_ prefix): a run
// under a session inherits its records' folder, and the stub claude wrote
// prd-u.json and overwrote backlog.json in the real one (B-871). Without them the
// stub's records go to the throwaway repo's default folder.
const PREFIX = `${loadConfig({ path: FIXTURE_CONFIG }).config.name.toUpperCase().replace(/-/g, "_")}_`;
const INHERITED = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith(PREFIX)));
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const PLAN = `# Plan: T

## Slice 1: Stackless

Stack: no · Reads: none · Tests: integration

## Slice 2: Needs a stack

Stack: yes · Reads: none · Tests: unit

## Slice 3: To be merged

Stack: no · Reads: none · Tests: unit

## Slice 4: No fields

## Slice 5: Stack by --stack

Stack: no · Reads: none · Tests: unit

## Slice 6: Run log and states

Stack: no · Reads: none · Tests: unit

## Slice 7: Hand-off, then a fix

Stack: no · Reads: none · Tests: unit

## Slice 8: Migrations behind

Stack: yes · Reads: none · Tests: unit
`;

let root, main, loops, log, env, state;
const sh = (script, args = [], opts = {}) =>
  spawnSync(script.endsWith(".sh") ? "bash" : process.execPath, [join(main, "loops", script), ...args], {
    cwd: opts.cwd ?? main,
    encoding: "utf8",
    env: { ...env, ...opts.env },
    input: opts.input ?? "",
  });
const ok = (script, args, opts) => {
  const r = sh(script, args, opts);
  if (r.status !== 0) throw new Error(`${script} ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
const leases = () => (existsSync(join(loops, ".slots")) ? readdirSync(join(loops, ".slots")) : []);
const read = (...p) => readFileSync(join(...p), "utf8");

// A throwaway repo with the scripts and fakes in place; `use` points sh, ok,
// calls and leases at it.
const fixture = () => {
  const root = realpathSync(tempDir("stack-test-"));
  const main = join(root, "repo");
  const loops = join(main, ".loops");
  const log = join(root, "calls.log");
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
  const env = {
    ...INHERITED,
    PATH: `${bin}:${process.env.PATH}`,
    NVM_DIR: nvm,
    FAKE_LOG: log,
    TRUNK: "dev",
    RISA_GC_STOPPED_HOURS: "",
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    SAMPLE_STACK_LOG: log,
  };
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
      "prompts/slice-fields.mjs",
      "config.mjs",
      "landing/run-log.mjs",
      "shared/is-main.mjs",
      "sessions/sessions.mjs",
      "config/host.mjs",
      "cost/cost.ts",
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
  // The backlog/ modules cost/cost.ts imports (rm's hub check), with no backlog CLI.
  copyBacklog(main, { roots: ["loops/cost/cost.ts"], cli: false });
  env.RISA_CONFIG = stubHookConfig(main, { copy: true });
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
  return { root, main, loops, log, env, state: env.SAMPLE_STACK_STATE };
};
const use = (f) => ({ root, main, loops, log, env, state } = f);
// A worktree's stack, as the stub keeps it: its facts, or null without one.
const stack = (dir) => (existsSync(join(dir, ".sample-stack")) ? read(dir, ".sample-stack") : null);
// The stub's running projects: PROJECT runs (or not).
const setRunning = (project, on) => {
  const f = join(state, "running");
  const others = (existsSync(f) ? read(f) : "").split("\n").filter((l) => l && l !== project);
  writeFileSync(f, [...others, ...(on ? [project] : [])].map((l) => `${l}\n`).join(""));
};

// One repo for the file, made once; only gc's merged-slice test has its own (below).
let shared;
beforeAll(() => use((shared = fixture())));
afterAll(() => rmSync(shared.root, { recursive: true, force: true }));
beforeEach(() => rmSync(log, { force: true }));

describe("commands/new.sh slice", () => {
  it("makes a Stack: no slice stackless, with its own test database", () => {
    const out = ok("commands/new.sh", ["slice", "t", "1"]);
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

  it("gives a Stack: yes slice a slot and a stack, and no test container of its own", () => {
    const out = ok("commands/new.sh", ["slice", "t", "2"]);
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

  it("gives the slot back when a stacked worktree's install fails, leaving it stackless", () => {
    const before = leases();
    const r = sh("commands/new.sh", ["--stack", "slice", "t", "5"], { env: { FAKE_INSTALL_FAIL: "1" } });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/install failed for t-5 \(it stays a worktree without a stack\)/);
    const dir = join(loops, "t-5");
    expect(calls()).toMatch(/^stack down t-5 --base prd\/t$/m);
    expect(calls()).not.toMatch(/^stack up t-5/m);
    expect(stack(dir)).toBeNull();
    expect(leases()).toEqual(before);
    ok("commands/rm.sh", ["t-5"]);
  });

  it("treats missing fields as no stack, and honours --stack", () => {
    ok("commands/new.sh", ["slice", "t", "4"]);
    expect(stack(join(loops, "t-4"))).toBeNull();
    ok("commands/rm.sh", ["t-4"]);
    ok("commands/new.sh", ["--stack", "slice", "t", "4"]);
    expect(stack(join(loops, "t-4"))).toMatch(/sample-loop2/);
    ok("commands/rm.sh", ["t-4"]);
    expect(leases()).toEqual(["1"]);
  });
});

describe("commands/new.sh by a relative path, as pnpm prd runs it", () => {
  // commands/new.sh cds into the new worktree before it writes the env files; the stack
  // hooks must still run from the tool's checkout, not from that worktree's,
  // which on a branch older than the hooks has no hook scripts at all. (commands/new.sh
  // fails when any hook does, so its success says the test-db hook ran too.)
  it("writes a worktree's env files with the tool's hooks on a branch that predates them", () => {
    const hooks = dirname(STUB_HOOK_COPY);
    const tmp = join(root, "old-branch");
    git(main, "worktree", "add", "-q", "-b", "hotfix/old", tmp, "dev");
    git(tmp, "rm", "-q", "-r", hooks);
    git(tmp, "commit", "-q", "-m", "chore: before the stack hooks");
    git(main, "worktree", "remove", tmp);
    git(main, "branch", "-q", "hotfix/old-stack", "hotfix/old");
    const rel = (args) => {
      const r = spawnSync("bash", ["loops/commands/new.sh", ...args], { cwd: main, encoding: "utf8", env });
      if (r.status !== 0)
        throw new Error(`commands/new.sh ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    };
    try {
      rel(["hotfix", "old"]);
      const dir = join(loops, "hotfix-old");
      expect(existsSync(join(dir, hooks))).toBe(false);
      expect(stack(dir)).toBeNull();

      const before = leases().length;
      rel(["--stack", "hotfix", "old-stack"]);
      const sdir = join(loops, "hotfix-old-stack");
      expect(stack(sdir)).toMatch(/^slot=\d+$/m);
      expect(leases().length).toBe(before + 1);
    } finally {
      for (const n of ["hotfix-old", "hotfix-old-stack"])
        if (existsSync(join(loops, n))) ok("commands/rm.sh", [n]);
      for (const b of ["hotfix/old", "hotfix/old-stack"])
        if (git(main, "branch", "--list", b)) git(main, "branch", "-q", "-D", b);
    }
  });
});

describe("the run log", () => {
  it("records a slice's start at commands/new.sh and its end at rm.sh", () => {
    const runLog = join(root, "run-log.jsonl");
    const opts = { env: { RISA_RUN_LOG: runLog } };
    ok("commands/new.sh", ["slice", "t", "6"], opts);
    ok("commands/rm.sh", ["t-6"], opts);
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

describe("stack up and down", () => {
  it("adds a stack to a stackless worktree, then removes all of it", () => {
    const dir = join(loops, "t-1");
    const up = ok("commands/stack.sh", ["up"], { cwd: dir });
    expect(up).toMatch(/Stack up for t-1 \(slot 2/);
    expect(stack(dir)).toMatch(/^project=sample-loop2$/m);
    expect(leases().sort()).toEqual(["1", "2"]);
    expect(calls()).toMatch(/^stack up t-1 --slot 2 --base prd\/t$/m);

    // Its facts, from the stack status hook: the same slot, project and port.
    const facts = ok("commands/stack.sh", ["status", "t-1"]);
    for (const f of ["slot=2", "project=sample-loop2", "web_port=6273"])
      expect(facts.split("\n")).toContain(f);
    expect(up).toMatch(/→ http:\/\/localhost:6273\n {2}sample stack sample-loop2\n/);
    // The ready hook's facts and exit, passed on.
    const ready = () => sh("commands/stack.sh", ["ready", "t-1"]);
    const r = ready();
    expect([r.status, r.stdout]).toEqual([0, expect.stringMatching(/^containers=1\/1\nready=yes$/m)]);
    setRunning("sample-loop2", false);
    expect(ready().status).toBe(1);
    expect(ready().stdout).toMatch(/^containers=0\/1\nready=no$/m);
    // Up again on a stack it has: started, not leased again.
    expect(ok("commands/stack.sh", ["up", "t-1"])).toMatch(/t-1 already has a stack \([^)]+\); starting it/);
    expect(leases().sort()).toEqual(["1", "2"]);

    expect(calls()).toMatch(/^stack up t-1 --base prd\/t$/m);
    const down = ok("commands/stack.sh", ["down", "t-1"]);
    expect(down).toMatch(/sample-loop2 removed, slot released/);
    expect(calls()).toMatch(/^stack down t-1 --base prd\/t$/m);
    expect(stack(dir)).toBeNull();
    expect(leases()).toEqual(["1"]);
  });

  it("says so for a worktree without a stack, and releases no other's slot", () => {
    expect(ok("commands/stack.sh", ["down", "t-1"])).toMatch(/has no stack/);
    expect(ok("commands/stack.sh", ["status", "t-1"])).toBe("");
    expect(leases()).toEqual(["1"]);
  });

  it("prints the usage on --help or -h anywhere, touching nothing (RISA-1357)", () => {
    const dir = join(loops, "t-1");
    const before = leases().sort();
    for (const cmd of ["up", "down", "status", "ready"])
      for (const flag of ["--help", "-h"])
        for (const args of [
          [cmd, flag],
          [cmd, "t-1", flag],
          [cmd, flag, "t-1"],
        ]) {
          const r = sh("commands/stack.sh", args, { cwd: dir });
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

describe("rm.sh", () => {
  it("takes down its stack and drops its test database through the hooks", () => {
    ok("commands/new.sh", ["--stack", "slice", "t", "5"]);
    rmSync(log, { force: true });
    ok("commands/rm.sh", ["t-5"]);
    expect(calls()).toMatch(/^stack down t-5\ntest-db drop t-5$/m);
    expect(existsSync(join(loops, "t-5"))).toBe(false);
    expect(leases()).toEqual(["1"]);
  });

  it("keeps the worktree when its stack down hook fails", () => {
    ok("commands/new.sh", ["slice", "t", "5"]);
    const r = sh("commands/rm.sh", ["t-5"], { env: { SAMPLE_STACK_FAIL: "down:t-5" } });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/couldn't take down t-5's stack; the worktree stays/);
    expect(existsSync(join(loops, "t-5"))).toBe(true);
    ok("commands/rm.sh", ["t-5"]);
  });

  it("removes the worktree's session record and leaves the others", () => {
    ok("commands/new.sh", ["plan", "r"]);
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions, { recursive: true });
    for (const n of ["plan-r", "prd-other"]) writeFileSync(join(sessions, `${n}.json`), '{"pid":1}\n');
    ok("commands/rm.sh", ["plan-r"]);
    expect(existsSync(join(sessions, "plan-r.json"))).toBe(false);
    expect(existsSync(join(sessions, "prd-other.json"))).toBe(true);
  });

  it("finishes after the removal when the config it reads is the worktree's own (RISA-972)", () => {
    const runLog = join(root, "rm-own-config.jsonl");
    for (const [args, name] of [
      [["plan", "own"], "plan-own"],
      [["slice", "t", "3"], "t-3"],
    ]) {
      ok("commands/new.sh", args);
      // The worktree's own committed copy of the sample config.
      const own = join(loops, name, "risa.json");
      expect(existsSync(own)).toBe(true);
      const r = sh("commands/rm.sh", [name], {
        env: { RISA_CONFIG: own, RISA_CONFIG_FOUND: own, RISA_RUN_LOG: runLog },
      });
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/no project config/);
      expect(r.status).toBe(0);
      expect(existsSync(join(loops, name))).toBe(false);
    }
    // The run log's step loads the config (its branch kinds): it ran.
    expect(read(runLog)).toMatch(/"kind":"slice-end".*"name":"t-3"/);
  });
});

describe("a repo with no stack or testDb hooks (RISA-973)", () => {
  it("makes and removes a stackless worktree, skipping the steps those hooks would do", () => {
    const raw = JSON.parse(read(env.RISA_CONFIG));
    for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
    const config = join(loops, "no-stack-hooks.json");
    mkdirSync(loops, { recursive: true });
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    try {
      const made = sh("commands/new.sh", ["slice", "t", "6"], { env: { RISA_CONFIG: config } });
      expect(made.stderr).not.toMatch(/stackless env failed|no value for hooks/);
      expect(made.status).toBe(0);
      expect(existsSync(join(loops, "t-6"))).toBe(true);
      const removed = sh("commands/rm.sh", ["t-6"], { env: { RISA_CONFIG: config } });
      expect(removed.stderr).not.toMatch(/couldn't take down|no value for hooks/);
      expect(removed.status).toBe(0);
      expect(existsSync(join(loops, "t-6"))).toBe(false);
      expect(calls()).not.toMatch(/^(stack|test-db) /m);
    } finally {
      rmSync(config, { force: true });
    }
  });

  it("ls.sh says there is no test database, not unknown (RISA-977)", () => {
    // A repo of its own with no worktrees: ls.sh walks every one (see "status and gc").
    use(fixture());
    try {
      const raw = JSON.parse(read(env.RISA_CONFIG));
      for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
      const config = join(root, "no-stack-hooks.json");
      writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
      const status = ok("commands/ls.sh", [], { env: { RISA_CONFIG: config } });
      expect(status).toContain("test database: none (no testDb hook)");
      expect(status).not.toMatch(/test database: unknown/);
      const sample = ok("commands/ls.sh", []);
      expect(sample).toMatch(/sample test database: /);
      expect(sample).not.toContain("no testDb hook");
    } finally {
      rmSync(root, { recursive: true, force: true });
      use(shared);
    }
  });

  it("starts a PRD worktree with no stack instead of finding every slot taken (RISA-985)", () => {
    const raw = JSON.parse(read(env.RISA_CONFIG));
    for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
    const config = join(loops, "no-stack-hooks.json");
    mkdirSync(loops, { recursive: true });
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    try {
      const made = sh("commands/new.sh", ["prd", "nostack"], { env: { RISA_CONFIG: config } });
      expect(made.stderr).not.toMatch(/slots are taken|no value for hooks/);
      expect(made.status).toBe(0);
      expect(made.stdout).toMatch(/no stack hooks in the config: nostack gets no stack/);
      expect(existsSync(join(loops, "nostack"))).toBe(true);
      // Earlier tests in the shared fixture may hold slots; none is this worktree's.
      const holders = leases().map((s) => read(join(loops, ".slots", s, "name")).trim());
      expect(holders).not.toContain("nostack");
      expect(calls()).not.toMatch(/^(stack|test-db) /m);
      expect(sh("commands/rm.sh", ["nostack"], { env: { RISA_CONFIG: config } }).status).toBe(0);
    } finally {
      rmSync(config, { force: true });
    }
  });

  it("stack down, status and ready say there is no stack, and down frees a leased slot (RISA-991)", () => {
    const raw = JSON.parse(read(env.RISA_CONFIG));
    for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$/.test(h)) delete raw.hooks[h];
    const config = join(loops, "no-stack-hooks.json");
    mkdirSync(loops, { recursive: true });
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    const opts = { env: { RISA_CONFIG: config } };
    try {
      expect(sh("commands/new.sh", ["slice", "t", "7"], opts).status).toBe(0);
      // A lease left from before the hooks went: down gives it back.
      mkdirSync(join(loops, ".slots", "19"), { recursive: true });
      writeFileSync(join(loops, ".slots", "19", "name"), "t-7\n");
      const before = calls();
      const down = sh("commands/stack.sh", ["down", "t-7"], opts);
      expect(down.stderr).not.toMatch(/no value for hooks/);
      expect([down.status, down.stdout]).toEqual([0, "t-7 has no stack\n"]);
      expect(leases()).not.toContain("19");
      for (const cmd of ["status", "ready"]) {
        const r = sh("commands/stack.sh", [cmd, "t-7"], opts);
        expect([r.status, r.stdout, r.stderr]).toEqual([0, "", "t-7: no stack hooks in the config\n"]);
      }
      expect(calls()).toBe(before);
      expect(sh("commands/rm.sh", ["t-7"], opts).status).toBe(0);
    } finally {
      rmSync(config, { force: true });
    }
  });
});

describe("rm.sh from inside the worktree it removes (B-812)", () => {
  const stubState = () => join(root, "stub-state");
  const sessions = () => join(loops, ".sessions");
  /** Runs rm.sh ARGS (space-separated) from CWD under the stub claude; resolves {signal, out, code, pid}. */
  const underClaude = (args, cwd, record) =>
    new Promise((resolve) => {
      rmSync(stubState(), { recursive: true, force: true });
      mkdirSync(stubState(), { recursive: true });
      const child = spawn(join(root, "bin", "claude"), args.split(" "), {
        cwd: main,
        stdio: "ignore",
        env: {
          ...env,
          STUB_STATE: stubState(),
          STUB_CWD: cwd,
          STUB_RECORD: record ?? "",
          SESSIONS_MJS: join(main, "loops/sessions/sessions.mjs"),
          RM_SH: join(main, "loops/commands/rm.sh"),
        },
      });
      child.on("close", (_code, signal) => {
        const f = (n) => (existsSync(join(stubState(), n)) ? read(stubState(), n) : "");
        resolve({ signal, out: f("out"), code: f("code").trim(), pid: Number(f("pid")) });
      });
    });
  beforeEach(() => {
    rmSync(sessions(), { recursive: true, force: true });
    if (!existsSync(join(loops, "u"))) ok("commands/new.sh", ["--no-stack", "prd", "u"]);
  });
  afterAll(() => {
    if (existsSync(join(loops, "u"))) ok("commands/rm.sh", ["u"]);
  });

  it("ends its own orchestrator's session once the worktree is gone", async () => {
    const r = await underClaude("u", join(loops, "u", "plans"), "prd-u");
    expect(r.signal).toBe("SIGTERM");
    expect(r.out).toMatch(/^Removed u and its branch prd\/u/m);
    expect(r.out).toContain(`Ending prd-u (pid ${r.pid}): its worktree is gone, so this was its last step.`);
    expect(existsSync(join(loops, "u"))).toBe(false);
    expect(existsSync(join(sessions(), "prd-u.json"))).toBe(false);
  });

  it("refuses another caller inside it, with the line to run from the main checkout", async () => {
    // A claude with no record (its orchestrator, maybe): the line ends it too.
    const r = await underClaude("u", join(loops, "u"));
    expect(r.signal).toBeNull();
    expect(r.code).toBe("1");
    expect(r.out).toContain(
      `rm: this shell is inside u, which rm would delete under it; run instead: cd ${main} && pnpm prd rm u && pnpm prd end`,
    );
    expect(existsSync(join(loops, "u"))).toBe(true);
    // Another session's claude: no end in the line, and its options kept.
    const other = await underClaude("u --keep-branch", join(loops, "u"), "backlog");
    expect(other.code).toBe("1");
    expect(other.out).toMatch(/run instead: cd \S+ && pnpm prd rm u --keep-branch\n$/);
    expect(existsSync(join(loops, "u"))).toBe(true);
    // The stub's record went to the repo's own folder, not an inherited one (B-871).
    expect(JSON.parse(read(sessions(), "backlog.json"))).toMatchObject({ pid: other.pid, kind: "prd" });
  });

  it("from the main checkout removes it as before and ends no session", async () => {
    const r = await underClaude("u", main, "prd-u");
    expect(r.signal).toBeNull();
    expect(r.code).toBe("0");
    expect(r.out).toMatch(/^Removed u and its branch prd\/u/m);
    expect(r.out).not.toMatch(/Ending/);
    expect(existsSync(join(loops, "u"))).toBe(false);
  });
});

describe("status and gc", () => {
  // Every ls.sh and gc.sh call walks every worktree, with a dozen or more git
  // and node starts each (B-740): a walk is 1-2 s alone and several times that
  // under load, a worktree more adds a fraction of that. So each test sets up
  // every state it reads side by side, in bare worktrees (commands/new.sh's are its own
  // tests'), and reads them in one walk per script, not one per state
  // (RISA-1258: at 3-5 walks a state apart, 9 s alone and past 20 s at load 28).
  describe("a merged slice", () => {
    // A repo of its own: the slices it reads and no others.
    beforeAll(() => {
      use(fixture());
      ok("commands/new.sh", ["slice", "t", "1"]);
    });
    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
      use(shared);
    });

    it("flags a merged slice, not a fresh one, and gc removes it only after a yes", () => {
      // t-1 fresh; t-3 merged and landed; t-5 merged after the landing, so its
      // wave hasn't: the worktree stays for a fix, and says so.
      const prd = join(root, "prd-t");
      git(main, "worktree", "add", "-q", prd, "prd/t");
      for (const n of [3, 5]) {
        const dir = join(loops, `t-${n}`);
        git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, dir, "prd/t");
        writeFileSync(join(dir, `work-${n}.txt`), "done\n");
        git(dir, "add", ".");
        git(dir, "commit", "-q", "-m", `feat(t): work ${n}`);
      }
      const merge = (n) =>
        git(prd, "merge", "--no-ff", "-q", "-m", `feat(t): merge slice ${n}`, `slice/t/${n}`);
      merge(3);
      git(main, "merge", "--no-ff", "-q", "-m", "feat(t): land", "prd/t");
      merge(5);

      const status = ok("commands/ls.sh", []);
      expect(status.match(/^merged: .*$/gm)).toEqual([
        "merged: t-3 (slice/t/3 is merged into prd/t): pnpm prd gc",
      ]);
      expect(status).toMatch(/^ {2}t-5: handed off$/m);
      expect(status).toMatch(/sample test database: stopped/);

      // gc lists what it would take and what it keeps before it asks.
      const no = ok("commands/gc.sh", [], { input: "n\n" });
      expect(no).toMatch(/^remove {6}t-3 /m);
      expect(no).toMatch(/^keep {8}t-5 \(merged, but its wave hasn't landed\)/m);
      expect(no).not.toMatch(/t-1/);
      expect(no).toMatch(/Nothing changed/);
      expect(existsSync(join(loops, "t-3"))).toBe(true);

      const out = ok("commands/gc.sh", [], { input: "y\n" });
      expect(out).toMatch(/Cleaned up 1/);
      expect(existsSync(join(loops, "t-3"))).toBe(false);
      expect(git(main, "branch", "--list", "slice/t/3")).toBe("");
      expect(calls()).toMatch(/^test-db drop t-3$/m);
      for (const n of [1, 5]) expect(existsSync(join(loops, `t-${n}`))).toBe(true);
    });
  });

  it("flags a stack stopped for over a day, and gc takes it down but keeps the worktree", () => {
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
        const d = join(loops, `st-${n}`);
        git(main, "worktree", "add", "-q", "-b", `hotfix/st-${n}`, d, "dev");
        writeFileSync(join(d, ".sample-stack"), `project=sample-${n}\nweb_port=${7073 + i * 100}\n`);
        writeFileSync(join(d, ".sample-stopped-secs"), `${secs}\n`);
        setRunning(`sample-${n}`, running);
      }
      const status = ok("commands/ls.sh", [], failed);
      expect(status.match(/^stopped stack: .*$/gm)).toEqual([
        "stopped stack: t-2 (sample-loop1 stopped 3d ago): pnpm prd gc",
      ]);
      // A failed ready hook is no answer, not "no stack": ls says unknown, gc keeps it.
      expect(status).toMatch(/^st-fail +\? .* unknown +\? \(the stackReady hook failed\)$/m);
      const listed = ok("commands/gc.sh", ["--list"], failed);
      expect(listed).toMatch(/^keep {8}st-fail \(its stack is unknown: the stackReady hook failed\)$/m);
      expect(listed.match(/^stack down .*$/gm)).toEqual([
        "stack down  t-2 (sample-loop1 stopped 3d ago; the worktree stays)",
      ]);

      const out = ok("commands/gc.sh", ["--yes"], failed);
      expect(out.match(/^stack down .*$/gm)).toEqual([
        "stack down  t-2 (sample-loop1 stopped 3d ago; the worktree stays)",
      ]);
      expect(calls().match(/^stack down .*$/gm)).toEqual([expect.stringMatching(/^stack down t-2\b/)]);
      expect(existsSync(dir)).toBe(true);
      expect(stack(dir)).toBeNull();
      expect(leases()).toEqual([]);
      for (const n of Object.keys(others)) expect(stack(join(loops, `st-${n}`))).toMatch(/^project=sample-/m);
    } finally {
      for (const n of Object.keys(others)) {
        if (existsSync(join(loops, `st-${n}`)))
          git(main, "worktree", "remove", "--force", join(loops, `st-${n}`));
        if (git(main, "branch", "--list", `hotfix/st-${n}`))
          git(main, "branch", "-q", "-D", `hotfix/st-${n}`);
        setRunning(`sample-${n}`, false);
      }
    }
  });
});

describe("a slice's place in its wave", () => {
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

  it("reads working, handed off, waiting for the run, then fixing after a second commit", () => {
    ok("commands/new.sh", ["slice", "t", "6"]);
    const dir = join(loops, "t-6");
    writeFileSync(join(dir, "six.txt"), "1\n");
    git(dir, "add", "six.txt");
    git(dir, "commit", "-q", "-m", "feat(t): six");
    expect(state(dir, "0")).toBe("working");
    const prd = join(root, "prd-t");
    if (!existsSync(prd)) git(main, "worktree", "add", "-q", prd, "prd/t");
    git(prd, "merge", "--no-ff", "-q", "-m", "feat(t): merge slice 6", "slice/t/6");
    expect(state(dir, "0")).toBe("handed off");
    expect(state(dir, "1")).toBe("waiting for the run");
    git(dir, "merge", "--no-ff", "-q", "-m", "chore(t): merge prd/t for a fix", "prd/t");
    writeFileSync(join(dir, "six.txt"), "2\n");
    git(dir, "commit", "-q", "-am", "fix(t): six");
    expect(state(dir, "1")).toBe("fixing");
    ok("commands/rm.sh", ["t-6", "--force"]);
  });

  it("a hand-off's read takes its stack down, quiet with none, and stack up takes it again for a fix (RISA-3108)", () => {
    ok("commands/new.sh", ["--stack", "slice", "t", "7"]);
    const dir = join(loops, "t-7");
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
    expect(ok("commands/stack.sh", ["up"], { cwd: dir })).toMatch(/Stack up for t-7/);
    ok("commands/stack.sh", ["down"], { cwd: dir });
    ok("commands/rm.sh", ["t-7", "--force"]);
  });
});

describe("serve and the browser checks on a stack whose migrations trail (RISA-1179)", () => {
  it("refuse with the hook's line and the reset, starting no server; current or with no hook, both run", () => {
    ok("commands/new.sh", ["slice", "t", "8"]);
    const dir = join(loops, "t-8");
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
    const serve = sh("commands/cli.ts", ["serve", "t-8"], { env: runEnv(configs.hook) });
    expect(serve.status).not.toBe(0);
    expect(serve.stderr).toMatch(/migrations trail the repo's[^\n]*\n {2}missing 0042_add_due_date\n/);
    expect(serve.stderr).toMatch(/Reset its datastore in .*t-8 first: pnpm datastore:reset/);
    const check = sh("commands/browser.sh", ["specpass"], { cwd: dir, env: runEnv(configs.hook) });
    expect(check.status).not.toBe(0);
    expect(check.stderr).toMatch(/missing 0042_add_due_date/);
    expect(check.stderr).toMatch(/pnpm datastore:reset/);
    expect(calls()).toMatch(/^migrations-behind t-8$/m);
    expect(served()).toEqual([]);
    expect(runs()).toBe("");
    // A stop is never refused.
    expect(sh("commands/cli.ts", ["serve", "t-8", "--stop"], { env: runEnv(configs.hook) }).status).toBe(0);

    // Current, and with no hook: both run as before.
    rmSync(behind);
    for (const config of [configs.hook, configs.none]) {
      rmSync(log, { force: true });
      rmSync(browserLog, { force: true });
      const s = sh("commands/cli.ts", ["serve", "t-8"], { env: runEnv(config) });
      expect([s.status, s.stdout]).toEqual([0, expect.stringMatching(/t-8 is running at/)]);
      const b = sh("commands/browser.sh", ["specpass"], { cwd: dir, env: runEnv(config) });
      expect([b.status, b.stderr]).toEqual([0, ""]);
      expect(runs()).toMatch(/^run specpass/m);
      expect(served()).toEqual(["serve t-8", "serve t-8 --built --fresh"]);
      expect(calls().includes("migrations-behind")).toBe(config === configs.hook);
    }
    ok("commands/rm.sh", ["t-8", "--force"]);
  });
});
