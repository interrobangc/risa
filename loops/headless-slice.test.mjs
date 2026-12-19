// Headless slices (RISA-912): a slice's settings (the prd kind's, its hand-off
// Stop hook and its own context hook), the machine config's `slice`, and
// session.sh slice-<topic>-<n> --headless against a stub claude that answers
// `--bg` and `agents --json` as headless.test.mjs's does.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG, stubHookConfig } from "./test-support/config-fixture.mjs";
import { HEADLESS_KINDS, isHeadless, restartLine, settingsFor } from "./sessions/headless.ts";
import { machineProblems } from "./config/machine.ts";
import { recordVerdict } from "./asks/skeptics.ts";
import { startHolder, writeRecord } from "./sessions/sessions.ts";
import { useCompileCache } from "./test-support/compile-cache.ts";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops, copyLoopsFolders, loopsCopyFilter } from "./test-support/test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const LOOPS_COPY = {
  roots: [
    "loops/config/config.ts",
    "loops/sessions/sessions.ts",
    "loops/sessions/headless.ts",
    "loops/config/host.ts",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.ts",
    "loops/prompts/flavor-line.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
  ],
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};

// The stub claude: `--bg` lists a background row with STUB_PID; `agents --json` lists it.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d", id = sid.slice(0, 8), name = v("--name") ?? "slice";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
}
`;

const base = JSON.parse(readFileSync(join(HERE, "context-settings.json"), "utf8"));
/** The session env the settings are built from: data, no child's env. */
const SESSION = {
  PATH: "/usr/bin:/bin",
  RISA_SESSION_NAME: "slice-T-2",
  RISA_SESSIONS_DIR: "/tmp/s",
  RISA_CONTEXT_HOOK: "/tool/loops/sessions/context.ts",
  RISA_SESSION_ID: "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18",
};
const handoffHook = (/** @type {any} */ entry) =>
  entry.hooks.some((/** @type {any} */ h) => /slice-handoff\.ts/.test(h.command));

describe("settingsFor a slice", () => {
  it("keeps the prd base's hooks and status line, adds the hand-off Stop hook beside the base's", () => {
    expect(HEADLESS_KINDS).toContain("slice");
    const s = settingsFor("slice", base, SESSION);
    expect(s.statusLine).toEqual(base.statusLine);
    for (const [event, entries] of Object.entries(base.hooks))
      if (event !== "Stop") expect(s.hooks[event]).toEqual(entries);
    expect(s.hooks.Stop).toHaveLength(base.hooks.Stop.length + 1);
    expect(s.hooks.Stop.slice(0, -1)).toEqual(base.hooks.Stop);
    const added = s.hooks.Stop.at(-1);
    expect(handoffHook(added)).toBe(true);
    expect(added.hooks[0].command).toMatch(/^node ".*\/slice-handoff\.ts" .*\|\| true$/);
    expect(s.env.RISA_CONTEXT_HOOK).toBe(join(HERE, "sessions", "slice-context.ts"));
    expect(s.env).toMatchObject({ RISA_SESSION_NAME: "slice-T-2", RISA_SESSION_PID: "" });
    // The base itself is left as it was.
    expect(base.hooks.Stop.some(handoffHook)).toBe(false);
  });

  it("gives a prd neither", () => {
    const s = settingsFor("prd", base, SESSION);
    expect(s.hooks).toEqual(base.hooks);
    expect(s.env.RISA_CONTEXT_HOOK).toBe("/tool/loops/sessions/context.ts");
  });
});

describe("isHeadless and restartLine, the one copy (RISA-3103)", () => {
  it("reads session.sh's string and a boolean as headless, anything else as not", () => {
    expect([{ headless: "true" }, { headless: true }].map(isHeadless)).toEqual([true, true]);
    expect([{ headless: "false" }, { headless: false }, {}, null, undefined].map(isHeadless)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("names the slice's topic and number in the restart command, under the tool given", () => {
    expect(restartLine("t", 7, "rz")).toBe("rz slice t 7 --restart");
  });
});

describe("the machine config's headless", () => {
  it("accepts plan and slice, and refuses hotfix", () => {
    expect(machineProblems({ repos: [], headless: ["plan", "slice"] })).toEqual([]);
    expect(machineProblems({ repos: [], headless: ["hotfix"] })).toEqual([
      "headless: must be a list of plan, prd, slice and side (the kinds started headless)",
    ]);
  });
});

describe("session.sh slice-<topic>-<n> --headless", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let tool;
  /** @type {string} */ let project;
  /** @type {string} */ let state;
  /** @type {import("node:child_process").ChildProcess} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let runEnv;

  beforeAll(() => {
    root = realpathSync(tempDir("headless-slice-test-"));
    tool = join(root, "tool");
    project = join(root, "project");
    state = join(root, "state");
    for (const [dir, name] of [
      [tool, "tool"],
      [project, "project"],
    ]) {
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "dev", dir]);
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
      for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
        if (existsSync(join(FIXTURE_CONFIG, "..", f)))
          copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
    }
    mkdirSync(join(tool, "loops"));
    copyLoops(tool, LOOPS_COPY);
    cpSync(join(HERE, "prompts"), join(tool, "loops/prompts"), { recursive: true });
    mkdirSync(state);
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: tool }, { path: project }] }));
    sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    runEnv = {
      ...process.env,
      RISA_MACHINE_CONFIG: machine,
      RISA_CLAUDE_BIN: stub,
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
      RISA_HEADLESS_WAIT: "2",
    };
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "RISA_SESSIONS_DIR",
      "CLAUDE_CONFIG_DIR",
    ])
      delete runEnv[k];
  }, scaledWait(60_000));
  afterAll(() => {
    sleeper?.kill();
    if (root) removeTemp(root);
  });

  it("records kind slice, topic T, headless, the row's pid and sessionId; its settings hold the prd kind's hooks", () => {
    const r = spawnSync(
      "bash",
      [
        join(tool, "loops/sessions/session.sh"),
        "slice-T-2",
        "--headless",
        "--",
        "--model",
        "opus",
        "a prompt",
      ],
      { cwd: project, encoding: "utf8", env: runEnv },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const calls = readFileSync(join(state, "calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const bg = calls.find((c) => c.args[0] === "--bg");
    const at = (/** @type {string} */ f) => bg.args[bg.args.indexOf(f) + 1];
    // --bg picks the session's id (RISA-3012); the env carries the launch's.
    const sessionId = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const rec = JSON.parse(readFileSync(join(project, ".loops/.sessions/slice-T-2.json"), "utf8"));
    expect(rec).toMatchObject({
      kind: "slice",
      topic: "T",
      headless: "true",
      pid: sleeper.pid,
      sessionId,
      model: "opus",
      settingsFile: at("--settings"),
    });
    const settings = JSON.parse(readFileSync(at("--settings"), "utf8"));
    for (const [event, entries] of Object.entries(base.hooks))
      expect(settings.hooks[event].slice(0, entries.length)).toEqual(entries);
    expect(settings.hooks.Stop.some(handoffHook)).toBe(true);
    expect(settings.statusLine).toEqual(base.statusLine);
    expect(settings.env).toMatchObject({
      RISA_SESSION_NAME: "slice-T-2",
      RISA_SESSION_ID: rec.launchId,
      RISA_CONTEXT_HOOK: join(tool, "loops/sessions/slice-context.ts"),
    });
  });
});

// The Opus rerun (RISA-2117): `commands/new.sh slice <topic> <n> --redo <why>` in a throwaway repo
// on prd/t (the loops copied in, a stub prompt.sh, the stub claude above), slice 2 and 4
// on sonnet, slice 3 on opus (no Model field).
const REDO_PLAN = `# Plan: T

## Slice 2: Sonnet, headless

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 3: Opus

Stack: no · Reads: none · Tests: unit

## Slice 4: Sonnet, not headless

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 5: Sonnet, its rerun log unreadable

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 6: Sonnet, its first start

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;

describe("commands/new.sh slice --redo", () => {
  const compileCache = useCompileCache();
  /** A rerun's limit: one new.sh is about 15 node starts, so twice a case's (RISA-4597). */
  const RERUN_LIMIT = scaledWait(2 * BASE.testTimeout);
  /** @type {{ status: number | null, out: string, models: string[] }} slice 6's start, beforeAll's */
  let first;
  /** @type {number} */ let sleeperAt;
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let state;
  /** @type {string} */ let plain;
  /** @type {import("node:child_process").ChildProcess} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let runEnv;
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const newSh = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ extra = {}) => {
    const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), "slice", "t", ...args], {
      cwd: main,
      env: { ...runEnv, ...extra },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  const bgModels = () =>
    (existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8") : "")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l).args)
      .filter((a) => a[0] === "--bg")
      .map((a) => a[a.indexOf("--model") + 1]);
  const commitIn = (/** @type {string} */ wt, /** @type {string} */ file) => {
    writeFileSync(join(wt, file), "sonnet\n");
    git(wt, "add", file);
    git(wt, "commit", "-q", "-m", `feat(t): ${file}`);
  };
  /**
   * Slice N as its first start on MODEL leaves it, with no new.sh run (RISA-4597): its branch and
   * worktree, the stub's row and a live headless record, which a rerun has to stop.
   */
  const seedStarted = (/** @type {string} */ n, model = "sonnet") => {
    const wt = join(main, `.loops/t-${n}`);
    const name = `slice-t-${n}`;
    const sessions = join(main, ".loops/.sessions");
    const sessionId = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const bgId = sessionId.slice(0, 8);
    git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, wt, "prd/t");
    writeFileSync(
      join(state, "row.json"),
      JSON.stringify({
        pid: sleeper.pid,
        id: bgId,
        cwd: wt,
        kind: "background",
        startedAt: sleeperAt,
        sessionId,
        name,
        status: "busy",
        state: "working",
      }),
    );
    writeRecord(sessions, name, {
      kind: "slice",
      topic: "t",
      dir: wt,
      model,
      headless: "true",
      pid: sleeper.pid,
      started: new Date(sleeperAt).toISOString(),
      sessionId,
      bgId,
    });
    // Live, or the rerun would have nothing to stop.
    expect(startHolder(sessions, name)).toContain(`${name} is already live`);
    return wt;
  };

  beforeAll(() => {
    root = realpathSync(tempDir("headless-redo-test-"));
    main = join(root, "repo");
    state = join(root, "state");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    for (const d of [bin, nvm, state, join(root, "projects")]) mkdirSync(d);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    const stub = join(root, "claude-stub");
    writeFileSync(stub, `${STUB}if (a[0] === "stop") fs.rmSync(rowFile, { force: true });\n`);
    chmodSync(stub, 0o755);
    sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    sleeperAt = Date.now();
    const listing = join(root, "machine-slice.json");
    plain = join(root, "machine-plain.json");
    writeFileSync(listing, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
    writeFileSync(plain, JSON.stringify({ repos: [{ path: main }] }));
    runEnv = {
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
      RISA_WATCH_DIR: "",
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_MACHINE_CONFIG: listing,
      RISA_CLAUDE_BIN: stub,
      RISA_HEADLESS_WAIT: "2",
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
      RISA_SKEPTIC_DIR: join(root, "skeptic"),
      ...compileCache(root),
    };
    for (const k of ["RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR", "RISA_CROSS_HOME"])
      delete runEnv[k];
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter((f) => loopsCopyFilter(f) || f.endsWith(".json")))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
    writeFileSync(join(main, "loops/prompt.sh"), '#!/usr/bin/env bash\necho "PROMPT $*"\n');
    // Every backlog/ module, with the .ts files their doors load (copyBacklog follows them).
    const backlogRoots = readdirSync(join(HERE, "../backlog"))
      .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
      .map((f) => `backlog/${f}`);
    copyBacklog(main, { roots: backlogRoots });
    runEnv.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), REDO_PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    git(main, "checkout", "-q", "prd/t");
    // The file's one sonnet first start, here under the hook's longer limit: its cold node starts
    // fill the compile cache every case below shares (RISA-4597). Its own case judges it.
    const { status, out } = newSh(["6"]);
    first = { status, out, models: bgModels() };
  }, scaledWait(60_000));
  afterAll(() => {
    sleeper?.kill();
    if (root) removeTemp(root);
  });

  it("a sonnet slice's first start runs headless on sonnet", () => {
    expect(first.status, first.out).toBe(0);
    expect(first.out).toContain("started headless: slice-t-6");
    expect(first.models).toEqual(["sonnet"]);
  });

  it(
    "on a merged headless sonnet slice: a continuing start on its kept worktree, on opus",
    () => {
      const before = bgModels().length;
      const wt = seedStarted("2");
      commitIn(wt, "two.txt");
      git(main, "merge", "-q", "--no-ff", "-m", "feat(t): two (slice 2, RISA-1)", "slice/t/2");
      recordVerdict(/** @type {string} */ (runEnv.RISA_SKEPTIC_DIR), {
        kind: "code",
        verdict: "blockers",
        why: "two is wrong",
        topic: "t",
        tip: "a".repeat(40),
        round: 1,
        findings: [{ level: "blocker", where: "two.txt:1", slice: 2, what: "two keeps the sonnet text" }],
      });
      const r = newSh(["2", "--redo", "code-blocker"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("started headless: slice-t-2");
      expect(bgModels().slice(before)).toEqual(["opus"]);
      // The rerun's prompt leads with the review's blocker for slice 2 (RISA-3092).
      const started = readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l).args)
        .filter((a) => a[0] === "--bg")
        .at(-1);
      expect(started.join(" ")).toContain("two keeps the sonnet text");
      // Continuing: the --continue prompt, on the attempt's own worktree and commits (RISA-2851).
      expect(started.join(" ")).toContain("PROMPT slice t 2 --continue");
      expect(readFileSync(join(wt, "two.txt"), "utf8")).toBe("sonnet\n");
      expect(git(wt, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "sonnet-attempt/t/2^{commit}"));
    },
    RERUN_LIMIT,
  );

  it("on an opus slice starts nothing and changes nothing", () => {
    seedStarted("3", "opus");
    const tip = git(main, "rev-parse", "slice/t/3");
    const before = bgModels().length;
    const r = newSh(["3", "--redo", "code-blocker"]);
    expect(r.status, r.out).toBe(0);
    expect(bgModels()).toHaveLength(before);
    expect(git(main, "rev-parse", "slice/t/3")).toBe(tip);
    expect(existsSync(join(main, ".loops/t-3"))).toBe(true);
  });

  it(
    "every machine starts a slice headless: the start after a rerun runs on opus",
    () => {
      const off = { RISA_MACHINE_CONFIG: plain };
      const before = bgModels().length;
      seedStarted("4");
      const r = newSh(["4", "--redo", "check-failed-twice"], off);
      expect(r.status, r.out).toBe(0);
      expect(bgModels().slice(before)).toEqual(["opus"]);
      expect(existsSync(join(main, ".loops/t-4"))).toBe(true);
    },
    RERUN_LIMIT,
  );

  it("a rerun log that can't be read stops the start, naming the read", () => {
    const watch = join(root, "watch-broken");
    mkdirSync(join(watch, "t/redo.jsonl"), { recursive: true });
    const r = newSh(["5"], { RISA_MACHINE_CONFIG: plain, RISA_WATCH_DIR: watch });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("couldn't read slice t-5's rerun model");
    expect(existsSync(join(main, ".loops/t-5"))).toBe(false);
  });

  it("the orchestrator prompt has the code record's --redo lines run as printed", () => {
    expect(readFileSync(join(HERE, "prompts/orchestrator.md"), "utf8")).toMatch(
      /slice … --redo` line the record prints, run as printed/,
    );
  });
});
