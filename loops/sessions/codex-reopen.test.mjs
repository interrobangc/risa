// Codex orchestrators and planners reopen and rotate (offload-codex-app-server-1 slice 6):
// open-session.ts chooseCommand resumes a Codex record with a thread (live: input to its driver; dead:
// a driver resuming the thread) and starts one without fresh; rotate-into.sh rotates a Codex planner
// into a fresh `session.sh --headless --cli codex` run, a new thread.
// The rotation runs against rotate-fixture.mjs's throwaway repo with the fake app-server
// (test-support/fake-codex-app-server.ts) first on PATH as `codex`, under the session's driver. A
// Claude record reopens and rotates as before.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { carryOnPrompt, chooseCommand, chooseMainCommand } from "./open-choice.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runShort } from "../test-support/test-temp.mjs";
import { endCodexRuns } from "../test-support/codex-runs.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import {
  env,
  git,
  liveSession,
  loops,
  main,
  record,
  root,
  run,
  scripts,
  stateFile,
  useRotateRepo,
  waitSecs,
  wt,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const WRAPPER = "/o/loops/sessions/session.sh";
const prd = { dir: "/w/.loops/t", branch: "prd/t", runThrough: false, wrapper: WRAPPER };
const plan = { ...prd, dir: "/w/.loops/plan-t", branch: "plan/t" };
// A dead Codex record whose facts would let a Claude one resume: Codex still starts fresh.
const codexRecord = {
  headless: "true",
  cli: "codex",
  model: "gpt-old",
  sessionId: "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d",
  configDir: "/acct",
};
const dead = { live: false, configDir: "/acct", transcript: true };

describe("chooseCommand on a Codex record", () => {
  it("resumes a dead one through the runner, headless, with the resume prompt", () => {
    const c = chooseCommand({ ...prd, record: codexRecord, headless: dead });
    expect(c).toMatchObject({ mode: "resume", headless: true, session: "prd-t" });
    expect(c.command).toContain(`${WRAPPER} prd-t --headless --cli codex --resume -- "$(`);
    expect(c.command).toContain("RISA_AGENT_CLI=codex /o/loops/prompt.sh orchestrator t --resume");
    expect(c.command).not.toContain("--model");
    expect(c.command).not.toContain("--remote-control");
  });

  it("with --carry-on, resumes with the carry-on prompt alone; a planner's too", () => {
    const c = chooseCommand({
      ...prd,
      record: codexRecord,
      headless: dead,
      carryOn: true,
    });
    expect(c.mode).toBe("resume");
    expect(c.command).toContain(carryOnPrompt("prd", "t").slice(0, 30));
    expect(c.command).not.toContain("loops/prompt.sh");
    const p = chooseCommand({
      ...plan,
      record: codexRecord,
      headless: dead,
      carryOn: true,
    });
    expect(p.command).toContain(`${WRAPPER} plan-t --headless --cli codex --resume -- `);
  });

  it("resumes a live one too, its prompt going to the driver as input", () => {
    const c = chooseCommand({
      ...prd,
      record: { ...codexRecord, pid: 4242 },
      headless: { live: true, configDir: null, transcript: false },
      carryOn: true,
    });
    expect(c).toMatchObject({ mode: "resume", headless: true });
    expect(c.command).toContain(`${WRAPPER} prd-t --headless --cli codex --resume -- `);
  });

  it("starts a dead one with no thread fresh, on the role's model, else the record's", () => {
    const { sessionId: _s, ...noThread } = codexRecord;
    const role = { cli: "codex", model: "gpt-role" };
    const c = chooseCommand({ ...prd, record: noThread, headless: dead, choose: () => role });
    expect(c).toMatchObject({ mode: "fresh", headless: true, session: "prd-t" });
    expect(c.command).toContain(`${WRAPPER} prd-t --headless --cli codex -- --model gpt-role "$(`);
    expect(c.command).toContain("RISA_AGENT_CLI=codex /o/loops/prompt.sh orchestrator t --resume");
    expect(c.command).not.toContain("--resume --");
    expect(chooseCommand({ ...prd, record: noThread, headless: dead }).command).toContain(
      "--cli codex -- --model gpt-old ",
    );
  });

  it("starts fresh on the program its model was chosen on, not the one it ran on, and never resumes for a named one", () => {
    const { sessionId: _s, ...noThread } = codexRecord;
    const choose = () => ({ cli: "claude", model: "fable", by: /** @type {const} */ ("row") });
    const c = chooseCommand({ ...prd, record: noThread, headless: dead, choose });
    expect(c.command).toContain("--headless -- --model fable ");
    expect(c.command).not.toContain("codex");
    const named = chooseCommand({ ...prd, record: codexRecord, headless: dead, choose, fresh: true });
    expect(named).toMatchObject({ mode: "fresh" });
  });

  it("starts fresh a dead one whose rotation was cut short, and refuses a live one with no thread", () => {
    const { sessionId: _s, ...noThread } = codexRecord;
    const cut = chooseCommand({ ...prd, record: { ...codexRecord, rotating: true }, headless: dead });
    expect(cut.mode).toBe("fresh");
    expect(() =>
      chooseCommand({
        ...prd,
        record: { ...noThread, pid: 4242 },
        headless: { live: true, configDir: null, transcript: false },
      }),
    ).toThrow(/prd-t is live on Codex \(pid 4242\) with no thread/);
  });

  it("leaves a Claude headless record as it was: resumed, with no fallback, never on Codex", () => {
    const { cli: _cli, ...claude } = codexRecord;
    const c = chooseCommand({ ...prd, record: claude, headless: dead });
    expect(c.mode).toBe("resume");
    expect(c).not.toHaveProperty("fallback");
    expect(c.command).not.toContain("--cli codex");
    expect(c.command).not.toContain("RISA_AGENT_CLI");
  });
});

// The fake's cue: an interrupted turn ends at once, as app-server's does.
const INTERRUPTED = {
  on: "turn/interrupt",
  send: [
    { method: "turn/completed", params: { threadId: "", turn: { id: "turn-1", status: "interrupted" } } },
  ],
};

// A rotation or a reopen here is seconds of process starts (4-8 s at a load of 10): the same
// limit as rotate.test.mjs's rotations, past the 20 s default a loaded run outgrows (RISA-4314).
describe("chooseMainCommand on a Codex record", () => {
  it("opens a backlog session again on Codex, on its recorded model, with the Codex prompt and no Remote Control", () => {
    const c = chooseMainCommand({
      name: "backlog-tides",
      main: "/m",
      wrapper: WRAPPER,
      record: { kind: "backlog", cli: "codex", model: "gpt-old", managed: true, remote: "backlog - tides" },
    });
    expect(c.command).toContain(
      `${WRAPPER} backlog-tides --kind backlog --managed --headless --cli codex -- --model gpt-old "$(`,
    );
    expect(c.command).toContain("RISA_AGENT_CLI=codex /o/loops/prompt.sh");
    expect(c.command).not.toContain("--remote-control");
  });

  it("leaves a record that names no program on the default one", () => {
    const c = chooseMainCommand({
      name: "backlog-tides",
      main: "/m",
      wrapper: WRAPPER,
      record: { kind: "backlog", model: "opus", remote: "backlog - tides" },
    });
    expect(c.command).not.toContain("--cli");
    expect(c.command).toContain("--model opus ");
  });
});

describe("a Codex planner's rotation and reopen", { timeout: scaledWait(60_000) }, () => {
  useRotateRepo();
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
    const bins = join(root, "codex-bin");
    mkdirSync(bins, { recursive: true });
    codexShim(bins);
    const cues = join(root, "codex-cues.jsonl");
    writeFileSync(cues, JSON.stringify(INTERRUPTED) + "\n");
    fakeState = join(root, "codex-state");
    mkdirSync(fakeState, { recursive: true });
    const machine = join(root, "machine-codex.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [{ path: main }],
        agents: {
          "topic-planner": { cli: "codex", model: "gpt-plan" },
          orchestrator: { cli: "codex", model: "gpt-orch" },
        },
      }),
    );
    cxEnv = {
      PATH: `${bins}:${env.PATH}`,
      FAKE_CODEX_RECORD: join(fakeState, "codex-%p.jsonl"),
      FAKE_CODEX_SCRIPT: cues,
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
  afterEach(async () => {
    const all = existsSync(fakeState) ? calls() : [];
    await endCodexRuns(
      all.map((call) => call.pid),
      loops,
    );
    rmSync(fakeState, { recursive: true, force: true });
    mkdirSync(fakeState, { recursive: true });
  });

  /** The app-server runs, oldest first: each its driver's pid, its own (app), argv, model and first turn's text. */
  const calls = () =>
    readdirSync(fakeState)
      .map((f) => {
        const got = fakeRecord(join(fakeState, f));
        const head = got.find((m) => m.argv);
        return {
          pid: head.ppid,
          app: head.pid,
          argv: head.argv,
          model: got.find((m) => m.method === "thread/start")?.params.model,
          prompt: got.find((m) => m.method === "turn/start")?.params.input[0].text,
          at: statSync(join(fakeState, f)).birthtimeMs,
        };
      })
      .sort((a, b) => a.at - b.at);
  /** The PIDS still alive once they have ended, or the wait (10 s, scaled for the load) ran out. */
  const ended = async (/** @type {number[]} */ pids) => {
    const end = Date.now() + scaledWait(10_000);
    while (pids.some(alive) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return pids.filter(alive);
  };
  /** A live Codex planner plan-w, started as the dispatcher starts one. */
  const codexPlanner = () => {
    const r = run(
      "sessions/session.sh",
      [
        "plan-w",
        "--kind",
        "plan",
        "--topic",
        "w",
        "--auto",
        "--headless",
        "--cli",
        "codex",
        "--",
        "--model",
        "gpt-old",
        "the old prompt",
      ],
      cxEnv,
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const rec = record("plan-w");
    expect(rec).toMatchObject({ cli: "codex", headless: "true" });
    return rec.pid;
  };

  /** The opener's choice for plan-w, its command run as the dispatcher runs it (with --carry-on). */
  const reopen = () => {
    const choice = run("sessions/open-session.ts", [planDir, "--carry-on"], cxEnv);
    expect(choice.status, choice.stderr).toBe(0);
    const c = JSON.parse(choice.stdout);
    const r = runShort("bash", ["-c", c.command], {
      cwd: planDir,
      env: { ...process.env, ...cxEnv },
      encoding: "utf8",
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    return c;
  };
  const received = (/** @type {string} */ method) =>
    readdirSync(fakeState).flatMap((f) => fakeRecord(join(fakeState, f)).filter((m) => m.method === method));
  /**
   * What the app-server under DRIVER (its pid) received of METHOD. The files are named by the
   * app-server's pid, so their order is no clock: a busy machine's pids pass 99999 and wrap, and the
   * older run's file sorts last (RISA-4314).
   */
  const receivedBy = (/** @type {number} */ driver, /** @type {string} */ method) =>
    readdirSync(fakeState)
      .map((f) => fakeRecord(join(fakeState, f)))
      .filter((got) => got.find((m) => m.argv)?.ppid === driver)
      .flatMap((got) => got.filter((m) => m.method === method));

  it("reopens a live one by sending the carry-on prompt to its driver, nothing new started, and a dead one into a driver resuming its thread with that prompt as a turn", async () => {
    const old = codexPlanner();
    const thread = record("plan-w").sessionId;
    reopen();
    expect(record("plan-w").pid).toBe(old);
    expect(received("thread/resume")).toEqual([]);
    const sentTexts = [...received("turn/start"), ...received("turn/steer")].map(
      (m) => m.params.input[0].text,
    );
    expect(sentTexts).toContain(carryOnPrompt("plan", "w"));
    expect(calls()).toHaveLength(1);

    expect(run("sessions/headless.ts", ["stop", "plan-w"], cxEnv).status).toBe(0);
    expect(await ended([old])).toEqual([]);

    const c = reopen();
    expect(c.mode).toBe("resume");
    const rec = record("plan-w");
    expect(rec.pid).not.toBe(old);
    expect(rec.sessionId).toBe(thread);
    const [res] = received("thread/resume");
    expect(res?.params.threadId).toBe(thread);
    const turns = receivedBy(rec.pid, "turn/start").map((m) => m.params.input[0].text);
    expect(turns).toEqual([carryOnPrompt("plan", "w")]);
  });

  it("reopens a live one marked rotating, lander, removing and bye with each mark kept; a rotation then stops it and records a fresh Codex one, the brief and the Codex section in its prompt", async () => {
    const pid = codexPlanner();
    const [first] = calls();
    expect(first.pid).toBe(pid);
    const marks = {
      rotating: true,
      lander: "running",
      removing: "2026-12-17T10:00:00Z",
      bye: "1765965600000",
    };
    const set = run(
      "sessions/sessions.ts",
      ["set", "plan-w", ...Object.entries(marks).map(([k, v]) => `${k}=${v}`)],
      cxEnv,
    );
    expect(set.status, set.stderr).toBe(0);
    // The mark's own stamp, moved back: a reopen that stamps afresh would renew the rotation's grace.
    const rotatingAt = "2026-12-17T09:58:00.000Z";
    const stamp = run(
      "sessions/sessions.ts",
      ["set", "plan-w", "rotating=true", `rotatingAt=${rotatingAt}`],
      cxEnv,
    );
    expect(stamp.status, stamp.stderr).toBe(0);
    const r = run(
      "sessions/session.sh",
      ["plan-w", "--auto", "--headless", "--cli", "codex", "--resume", "--", "go on"],
      cxEnv,
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(record("plan-w")).toMatchObject({ ...marks, rotatingAt, pid });
    const sentTexts = [...received("turn/start"), ...received("turn/steer")].map(
      (m) => m.params.input[0].text,
    );
    expect(sentTexts).toContain("go on");

    // The marks taken back, as the flows that set them do.
    const cleared = [...Object.keys(marks), "rotatingAt"].map((k) => `${k}=`);
    expect(run("sessions/sessions.ts", ["set", "plan-w", ...cleared], cxEnv).status).toBe(0);
    const brief = join(root, "brief-plan-w.md");
    writeFileSync(brief, "Slice 3's rows are half cut: finish them.\n");
    const rotated = run("sessions/rotate-into.sh", ["plan-w", String(pid), "--brief", brief], cxEnv, planDir);
    expect(rotated.status, rotated.stdout + rotated.stderr).toBe(0);
    expect(rotated.stdout).toContain("on Codex");
    expect(await ended([first.pid, first.app])).toEqual([]);
    const rec = record("plan-w");
    expect(rec).toMatchObject({ cli: "codex", headless: "true", kind: "plan", topic: "w", auto: true });
    expect(rec.pid).not.toBe(pid);
    expect(rec).not.toHaveProperty("rotating");
    const next = calls().find((c) => c.pid === rec.pid);
    expect(next).toBeTruthy();
    const { argv, model, prompt } = next;
    expect(argv.slice(0, 2)).toEqual(["--dangerously-bypass-hook-trust", "app-server"]);
    expect(model).toBe("gpt-plan");
    expect(prompt).toContain("## Brief from the session before");
    expect(prompt).toContain("Slice 3's rows are half cut");
    expect(prompt).toContain("**You run on Codex:**");
    expect(prompt).toContain('planning agent for "w"');
    expect(existsSync(brief)).toBe(false);
  });

  it("rotates a Claude orchestrator as before where the machine names no other program for its role: its Remote Control name, no Codex run", async () => {
    const { s, pid } = await liveSession();
    const claude = join(root, "machine-claude.json");
    writeFileSync(claude, JSON.stringify({ repos: [{ path: main }], agents: {} }));
    const r = run(
      "sessions/rotate-into.sh",
      ["prd-w", String(pid)],
      { ...cxEnv, RISA_MACHINE_CONFIG: claude, STUB_MODE: "exit", STUB_NAME: "prd-w" },
      wt,
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    await s.done;
    expect(r.stdout).not.toContain("Codex");
    const args = stateFile("args").split("\n");
    expect(args).toContain("--remote-control");
    expect(args).not.toContain("--cli");
    expect(record("prd-w").cli).toBeUndefined();
    expect(calls()).toEqual([]);
  });
});
