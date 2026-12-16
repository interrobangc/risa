// sessions/rotate-into.sh, the line rotate starts in the background, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { claimSlot, readClaims, slicePath } from "../dispatch/slice-claims.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import {
  shown,
  git,
  loops,
  main,
  plan,
  MERGED,
  root,
  sessions,
  state,
  stub,
  env,
  wt,
  scripts,
  record,
  stubPid,
  stateFile,
  run,
  start,
  until,
  waitSecs,
  liveSession,
  newArgs,
  promptOf,
  rotatedInto,
  settingsOf,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("rotate-into.sh", () => {
  /** Runs a rotate-into line as rotate starts it; the new session is the stub's background one. */
  const runLine = (line, extra = {}) =>
    spawnSync("bash", ["-c", line], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, STUB_MODE: "exit", STUB_NAME: "prd-w", ...extra },
    });
  /**
   * Rotates the live session as rotate's line would (the first case has rotate itself start
   * it), skipping rotate's own two seconds of checks: these cases test what
   * rotate-into carries over, one rotation each, so a loaded machine stays inside the limit.
   */
  const rotateInto = (/** @type {number} */ pid) =>
    runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`);

  it("marks rotating, ends the old session, and starts the fresh resume prompt under the same name", async () => {
    const { s, pid } = await liveSession();
    expect(run("commands/cli.ts", ["rotate", "w"]).status).toBe(0);
    const out = await rotatedInto("prd-w");
    expect(out.split("\n")[0]).toBe(
      `rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`,
    );
    expect(out).toContain(
      `Rotating prd-w: ending pid ${pid}, then a fresh headless session with the resume prompt.`,
    );
    expect((await s.done).code).toBe(143);
    // rotating was set before the kill, and the new session cleared it.
    expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid, rotating: true });
    const fresh = record("prd-w");
    expect(fresh.pid).not.toBe(pid);
    expect(fresh).not.toHaveProperty("rotating");
    // The old wrapper's end landed before the new start, never on top of it.
    expect(fresh).not.toHaveProperty("ended");
    expect(fresh).not.toHaveProperty("exit");
    // A by-hand session stays by hand.
    expect(fresh).toMatchObject({ kind: "prd", topic: "w", auto: false, managed: false, headless: "true" });
    // Fresh, the same name, the resume prompt; not run-through.
    const args = newArgs();
    expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
    const at = args.indexOf("--permission-mode");
    expect(args.slice(at, at + 6)).toEqual([
      "--permission-mode",
      "auto",
      "--model",
      "opus",
      "--remote-control",
      shown("prd-w", "prd", "prd-w"),
    ]);
    expect(args).not.toContain("--continue");
    const prompt = promptOf(args);
    expect(prompt).toContain('You are the PRD orchestrator for "w".');
    expect(prompt).toContain("**You're taking over after an interruption**");
    expect(prompt).not.toContain("**Landing mode: run everything through.**");
  });

  it("carries run-through over from the record", async () => {
    const { s, pid } = await liveSession({ auto: true });
    expect(rotateInto(pid).status).toBe(0);
    await s.done;
    expect(record("prd-w")).toMatchObject({ auto: true });
    expect(record("prd-w").pid).not.toBe(pid);
    expect(promptOf(newArgs())).toContain("**Landing mode: run everything through.**");
  });

  it("carries run-through over from _Status_", async () => {
    const { s, pid } = await liveSession();
    // _Status_ says run-through (an edit after rotate's own check, as rotate-into may see it).
    writeFileSync(join(wt, "plans/w-plan.md"), plan(MERGED, "run everything through"));
    try {
      const r = rotateInto(pid);
      expect(r.stdout).toContain(`ending pid ${pid}`);
      expect(r.stdout).toContain("(run-through)");
      await s.done;
      expect(record("prd-w")).toMatchObject({ auto: true });
      expect(record("prd-w").pid).not.toBe(pid);
      expect(promptOf(newArgs())).toContain("**Landing mode: run everything through.**");
    } finally {
      git(wt, "checkout", "--", "plans/w-plan.md");
    }
  });

  // A by-hand session staying by hand, and opus when no model was recorded: the first case.
  it("carries managed over from the record", async () => {
    const { s, pid } = await liveSession({ managed: true });
    expect(rotateInto(pid).status).toBe(0);
    await s.done;
    expect(record("prd-w")).toMatchObject({ managed: true, auto: false });
    expect(record("prd-w").pid).not.toBe(pid);
  });

  it("carries the record's model over (RISA-1109)", async () => {
    const { s, pid } = await liveSession({ model: "fable" });
    expect(rotateInto(pid).status).toBe(0);
    await s.done;
    expect(record("prd-w").pid).not.toBe(pid);
    const args = newArgs();
    const at = args.indexOf("--permission-mode");
    expect(args.slice(at, at + 6)).toEqual([
      "--permission-mode",
      "auto",
      "--model",
      "fable",
      "--remote-control",
      shown("prd-w", "prd", "prd-w"),
    ]);
    expect(record("prd-w")).toMatchObject({ model: "fable" });
  });

  // RISA-3719: a node start per record field (field()), one per 0.2 s of the wait for the old
  // wrapper's end, and their own starts for the live pid and run-through cost 2.4-3.7 s a rotation.
  // This rotation took 11 before: sessions get, five fields, run-through, set, the end wait's get and
  // field, the model's field. Now: the record's facts, set, the end wait. prompt.sh's are its own.
  it("starts node at most three times itself for one orchestrator rotation (RISA-3719)", async () => {
    const { s, pid } = await liveSession();
    const shim = join(root, "count-bin");
    const log = join(root, "node-starts.log");
    mkdirSync(shim, { recursive: true });
    rmSync(log, { force: true });
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\nps -o command= -p $PPID >>"${log}"\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
      PATH: `${shim}:${env.PATH}`,
    });
    expect(r.status, r.stderr).toBe(0);
    await s.done;
    const own = readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.includes("rotate-into.sh"));
    expect(own.length).toBeGreaterThan(0);
    expect(own.length).toBeLessThanOrEqual(3);
  });

  it("kills a session that ignores TERM after the wait, making a record when there was none", async () => {
    const s = start(stub, [], { STUB_MODE: "stubborn" }, wt);
    await until(() => existsSync(join(state, "ready")));
    const pid = stubPid();
    const r = runLine(`cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${pid}`, {
      RISA_ROTATE_WAIT: "1",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`pid ${pid} ignored TERM for 1s: killed it.`);
    expect((await s.done).signal).toBe("SIGKILL");
    expect(record("prd-w")).toMatchObject({ kind: "prd", topic: "w", headless: "true" });
    expect(record("prd-w").pid).not.toBe(pid);
    expect(newArgs()).not.toEqual([]);
  });

  describe("--waiter, the rotate --self that asked (RISA-2216)", () => {
    const backlog = async () => {
      const s = start(
        "bash",
        [
          scripts("sessions/session.sh"),
          "backlog",
          "--",
          "--model",
          "sonnet",
          "--remote-control",
          "backlog",
          "x",
        ],
        { STUB_MODE: "wait", STUB_NAME: "backlog" },
      );
      await until(() => existsSync(join(state, "ready")));
      return { s, pid: stubPid() };
    };
    const line = (/** @type {number} */ pid, /** @type {number} */ waiter) =>
      `cd ${main} && ${scripts("sessions/rotate-into.sh")} backlog ${pid} --waiter ${waiter}`;

    it("gone: ends nothing, leaves the record unmarked, writes the refusal and exits 0", async () => {
      const { s, pid } = await backlog();
      const dead = /** @type {number} */ (runGroup("true").pid);
      const r = runLine(line(pid, dead), { STUB_NAME: "backlog" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain(`(pid ${dead}) has stopped; nothing was ended`);
      expect(readFileSync(join(sessions, "backlog.refused"), "utf8")).toMatch(
        new RegExp(`^${pid}\t.*\\(pid ${dead}\\) has stopped; nothing was ended`),
      );
      expect(record("backlog")).toMatchObject({ pid });
      expect(record("backlog")).not.toHaveProperty("rotating");
      expect(process.kill(pid, 0)).toBe(true);
      process.kill(pid, "SIGTERM");
      await s.done;
    });

    it("alive: rotates as before", async () => {
      const { s, pid } = await backlog();
      const r = runLine(line(pid, process.pid), { STUB_NAME: "backlog" });
      expect(r.status, r.stderr).toBe(0);
      await s.done;
      expect(record("backlog").pid).not.toBe(pid);
      expect(newArgs()).not.toEqual([]);
      expect(existsSync(join(sessions, "backlog.refused"))).toBe(false);
    });
  });

  it("refuses a name it doesn't rotate, a planner with no worktree, or no pid", () => {
    expect(run("sessions/rotate-into.sh", ["hotfix-w", "123"]).stderr).toMatch(
      /usage: rotate-into\.sh prd-<topic>/,
    );
    expect(run("sessions/rotate-into.sh", ["plan-w", "123"]).stderr).toMatch(
      /no worktree plan-w in .*; nothing was ended/,
    );
    expect(run("sessions/rotate-into.sh", ["prd-w"]).status).toBe(1);
    expect(run("sessions/rotate-into.sh", ["prd-nope", "123"]).stderr).toMatch(/no worktree nope/);
  });

  // RISA-3646: a rotation's successor waited in its --continue prompt for a slot, the budget full
  // of others, though its predecessor held one until the rotation ended it.
  describe("a slice rotation's slot", () => {
    // A stub claude: --bg starts a sleeping process as the session (in the caller's process group,
    // which runGroup kills when it returns), agents lists them, stop ends one.
    const CLAUDE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.SLICE_STATE, a = process.argv.slice(2);
fs.mkdirSync(S, { recursive: true });
const file = path.join(S, "rows.json");
const rows = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []);
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "slice";
  const p = cp.spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", S], { stdio: "ignore" });
  p.unref();
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(file, JSON.stringify([...rows(), { pid: p.pid, id, cwd: process.cwd(), kind: "background",
    startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }]));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(rows()));
} else if (a[0] === "stop") {
  const all = rows();
  for (const r of all.filter((r) => r.id === a[1])) try { process.kill(r.pid); } catch {}
  fs.writeFileSync(file, JSON.stringify(all.filter((r) => r.id !== a[1])));
}
`;
    const NAME = "slice-w-2";
    const BG = "5d1c2b3a";
    /** @type {string} */ let dir;
    /** @type {string} */ let slState;
    /** @type {string} */ let queue;
    /** @type {NodeJS.ProcessEnv} */ let slEnv;

    beforeAll(() => {
      dir = join(loops, "w-2");
      slState = join(root, "slot-state");
      queue = join(root, "slot-queue");
      const claude = join(root, "slot-claude-stub");
      writeFileSync(claude, CLAUDE);
      chmodSync(claude, 0o755);
      // The settings files a headless start reads (the fixture copies only scripts).
      const here = new URL("..", import.meta.url).pathname;
      const settings = readdirSync(here).filter((f) => f.endsWith(".json"));
      for (const f of settings) copyFileSync(join(here, f), scripts(f));
      const machine = join(root, "machine-slot.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], headless: ["slice"] }));
      git(main, "worktree", "add", "-q", "-b", "slice/w/2", dir, "prd/w");
      writeFileSync(
        join(dir, "plans/w-plan.md"),
        "# Plan: W\n\n## Slice 2: Two\n\nStack: no · Reads: none · Tests: unit · Model: opus\n",
      );
      slEnv = {
        RISA_CLAUDE_BIN: claude,
        SLICE_STATE: slState,
        RISA_MACHINE_CONFIG: machine,
        RISA_HEADLESS_WAIT: waitSecs(5),
        RISA_ROTATE_WAIT: waitSecs(5),
        RISA_USAGE_DIR: join(root, "usage"),
        RISA_SESSION_NAME: "",
        RISA_SESSION_ID: "",
        RISA_SESSION_PID: "",
        RISA_CONTEXT_HOOK: "",
        CLAUDE_CONFIG_DIR: "",
        RISA_MAIN: "",
        // The slice budget on, one slot, held by another slice's claim; the load gate open.
        RISA_LOAD_GATE: "",
        RISA_LEASES: "",
        RISA_LOAD_BUSY: "100000",
        RISA_MAX_SLICES: "1",
        RISA_SLICE_WAIT: "2",
        RISA_LOAD_POLL: "0.1",
        RISA_SLICE_QUEUE: queue,
      };
    });
    afterAll(() => {
      git(main, "worktree", "remove", "--force", dir);
      git(main, "branch", "-D", "slice/w/2");
    });
    afterEach(() => {
      rmSync(slState, { recursive: true, force: true });
      rmSync(queue, { recursive: true, force: true });
    });

    /** Another slice's claim in force: the one slot is taken. */
    const fillBudget = () => {
      claimSlot(queue, join(loops, "x-9"), () => ({ state: "ok", budget: 1, held: [] }));
      return [slicePath(join(loops, "x-9"))];
    };
    /** A script of the fixture's, in a process group runGroup kills when it returns. */
    const runIn = (
      /** @type {string} */ script,
      /** @type {string[]} */ args,
      /** @type {Record<string, string>} */ extra = {},
      cwd = main,
    ) =>
      runGroup(script.endsWith(".ts") ? process.execPath : "bash", [scripts(script), ...args], {
        cwd,
        encoding: "utf8",
        env: { ...env, ...slEnv, ...extra },
      });
    /** The claims in force once a claim's reading has dropped the spent ones. */
    const claimsNow = () => {
      runIn("dispatch/slice-budget.ts", ["--main", main, "--claim", join(loops, "x-9"), "--state", queue]);
      return readClaims(queue).map((c) => c.path);
    };
    /** The old session: a sleeping process, its stub row, and its live headless record. */
    const oldSession = () => {
      mkdirSync(slState, { recursive: true });
      const p = spawnGroup(process.execPath, ["-e", "setTimeout(() => {}, 120000)", slState], {
        stdio: "ignore",
      });
      const pid = /** @type {number} */ (p.pid);
      writeFileSync(
        join(slState, "rows.json"),
        JSON.stringify([{ pid, id: BG, kind: "background", sessionId: `${BG}-0000` }]),
      );
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, `${NAME}.json`),
        JSON.stringify({
          kind: "slice",
          topic: "w",
          pid,
          started: new Date().toISOString(),
          model: "opus",
          dir,
          headless: "true",
          sessionId: `${BG}-0000`,
          bgId: BG,
        }),
      );
      return pid;
    };

    it("starts the successor on the predecessor's slot, with no wait, the claims as they were", () => {
      const others = fillBudget();
      const old = oldSession();
      expect(claimsNow()).toEqual(others);
      const r = runIn("sessions/rotate-into.sh", [NAME, String(old)]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`started headless: ${NAME}`);
      expect(r.stdout + r.stderr).not.toMatch(/slice slot/);
      expect(record(NAME).pid).not.toBe(old);
      // The rotation's claim is spent by the successor's start: the machine's claims are the others'.
      expect(claimsNow()).toEqual(others);
    });

    // Codex on PR #885: the claim can wait on the slot lock past rotate --self's own wait, so the
    // waiter is read after it, and a refusal gives the claim back.
    it("gives the claim back when the rotate --self that asked is gone", () => {
      const others = fillBudget();
      const old = oldSession();
      const dead = /** @type {number} */ (runGroup("true").pid);
      const r = runIn("sessions/rotate-into.sh", [NAME, String(old), "--waiter", String(dead)]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toContain(`(pid ${dead}) has stopped; nothing was ended`);
      expect(record(NAME)).toMatchObject({ pid: old });
      expect(record(NAME)).not.toHaveProperty("rotating");
      expect(readClaims(queue).map((c) => c.path)).toEqual(others);
    });

    it("a plain --continue with no claim still waits for a slot", () => {
      fillBudget();
      const r = runIn(
        "sessions/slice-session.ts",
        ["start", "w", "2", "--continue"],
        { RISA_SLICE_WAIT: "1" },
        dir,
      );
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`started headless: ${NAME}`);
      expect(r.stderr).toMatch(/slice w-2: waiting up to 1s for a slice slot/);
    });
  });
});

// RISA-4043: a Codex planner's brief was deleted as it was read, so a Codex start that failed
// (exit 1) lost it.
describe("a Codex planner's brief", () => {
  // The fake app-server (test-support/fake-codex-app-server.ts) as `codex`, a record file a run
  // (<state>/codex-<pid>.jsonl). Its cues: an interrupted turn ends at once; under FAIL_CUES it exits
  // at initialize, as a failed start does.
  const cueFile = (/** @type {string} */ name, /** @type {object} */ cue) => {
    const file = join(root, name);
    writeFileSync(file, JSON.stringify(cue) + "\n");
    return file;
  };
  /** The app-server runs: each its file, argv, pid, driver's pid (ppid) and thread's model. */
  const runs = () =>
    readdirSync(fakeState).map((f) => {
      const got = fakeRecord(join(fakeState, f));
      return {
        file: f,
        ...got.find((m) => m.argv),
        model: got.find((m) => m.method === "thread/start")?.params.model,
      };
    });
  /** @type {string} */ let planDir;
  /** @type {string} */ let fakeState;
  /** @type {Record<string, string>} */ let cxEnv;

  beforeAll(() => {
    planDir = join(loops, "plan-w");
    git(main, "worktree", "add", "-q", "-b", "plan/w", planDir, "dev");
    // The settings files a headless start reads (the fixture copies only scripts).
    const here = new URL("..", import.meta.url).pathname;
    const settings = readdirSync(here).filter((f) => f.endsWith(".json"));
    for (const f of settings) copyFileSync(join(here, f), scripts(f));
    const bins = join(root, "brief-codex-bin");
    mkdirSync(bins, { recursive: true });
    codexShim(bins);
    fakeState = join(root, "brief-codex-state");
    mkdirSync(fakeState, { recursive: true });
    const machine = join(root, "machine-brief-codex.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [{ path: main }],
        agents: { "topic-planner": { cli: "codex", model: "gpt-plan" } },
      }),
    );
    cxEnv = {
      PATH: `${bins}:${env.PATH}`,
      FAKE_CODEX_RECORD: join(fakeState, "codex-%p.jsonl"),
      FAKE_CODEX_SCRIPT: cueFile("brief-codex-cues.jsonl", {
        on: "turn/interrupt",
        send: [
          {
            method: "turn/completed",
            params: { threadId: "", turn: { id: "turn-1", status: "interrupted" } },
          },
        ],
      }),
      RISA_MACHINE_CONFIG: machine,
      RISA_HEADLESS_WAIT: waitSecs(5),
      RISA_ROTATE_WAIT: waitSecs(5),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSION_NAME: "",
      RISA_SESSION_ID: "",
      RISA_SESSION_PID: "",
      RISA_CONTEXT_HOOK: "",
      RISA_AGENT_CLI: "",
      CLAUDE_CONFIG_DIR: "",
      RISA_MAIN: "",
    };
  });
  afterEach(() => {
    for (const one of runs()) {
      for (const p of [-one.ppid, one.ppid, one.pid])
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone already
        }
      rmSync(join(fakeState, one.file), { force: true });
    }
  });
  afterAll(() => {
    git(main, "worktree", "remove", "--force", planDir);
    git(main, "branch", "-D", "plan/w");
  });

  /** A live Codex planner plan-w on MODEL (null: none named) and a brief for its successor. */
  const rotation = (/** @type {string | null} */ model = "gpt-old") => {
    const r = run(
      "sessions/session.sh",
      [
        "plan-w",
        "--kind",
        "plan",
        "--topic",
        "w",
        "--headless",
        "--cli",
        "codex",
        "--",
        ...(model ? ["--model", model] : []),
        "p",
      ],
      cxEnv,
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const old = record("plan-w").pid;
    expect(alive(old)).toBe(true);
    const brief = join(root, "brief-plan-w.md");
    writeFileSync(brief, "Slice 3's rows are half cut: finish them.\n");
    return { old, brief };
  };

  it("keeps the brief, naming its path, when the Codex start fails", () => {
    const { old, brief } = rotation();
    const r = run(
      "sessions/rotate-into.sh",
      ["plan-w", String(old), "--brief", brief],
      { ...cxEnv, FAKE_CODEX_SCRIPT: cueFile("brief-codex-fail.jsonl", { on: "initialize", exit: 1 }) },
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toContain(`its brief is kept at ${brief}`);
    expect(readFileSync(brief, "utf8")).toContain("Slice 3's rows are half cut");
  });

  it("deletes the brief once the Codex start succeeded", () => {
    const { old, brief } = rotation();
    const r = run("sessions/rotate-into.sh", ["plan-w", String(old), "--brief", brief], cxEnv, planDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(brief)).toBe(false);
  });

  // RISA-4044: a Codex rotation with no model handed Codex `--model opus`, a Claude model it
  // can't run. A Claude rotation with none still passes opus: rotate-into.sh's first case.
  describe("its model (RISA-4044)", () => {
    /** A machine whose planner role is Claude's: the Codex model is only the record's. */
    let plain = "";
    beforeAll(() => {
      plain = join(root, "machine-codex-plain.json");
      writeFileSync(plain, JSON.stringify({ repos: [{ path: main }] }));
    });
    /** The app-server run the rotation of OLD started. */
    const rotatedRun = (/** @type {number} */ old) => {
      const before = new Set(readdirSync(fakeState));
      const r = run(
        "sessions/rotate-into.sh",
        ["plan-w", String(old)],
        { ...cxEnv, RISA_MACHINE_CONFIG: plain },
        planDir,
      );
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const fresh = runs().filter((f) => !before.has(f.file));
      expect(fresh).toHaveLength(1);
      return fresh[0];
    };

    it("starts with no model when neither the role nor the record names one", () => {
      const { old } = rotation(null);
      expect(record("plan-w").model ?? "").toBe("");
      const fresh = rotatedRun(old);
      expect(fresh.argv[0]).toBe("app-server");
      expect(fresh.model).toBeNull();
    });

    it("passes the record's model when it names one", () => {
      const { old } = rotation("gpt-old");
      expect(rotatedRun(old).model).toBe("gpt-old");
    });
  });
});
