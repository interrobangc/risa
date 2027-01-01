// The context watch as a program (context.ts): the size read, the hook
// as a command and `pnpm prd context`, against temporary folders. All
// transcript text is fictional; no real transcript or session is touched.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitInit, withOldGit } from "../test-support/git-init.mjs";
import { backlogUrgentReminder, inboxRotate, planCarryOnLine } from "./context-reminder.ts";
import { hookTurn, runHook, storeTopic } from "./context.ts";
import { liveSizes } from "./context-size.ts";
import { recordInbox, withInbox } from "./inbox-socket.ts";
import { toolCmd } from "../config/config.ts";
import { handOffLine } from "./handoff-line.ts";
import { processOf } from "../shared/processes.ts";
import { recordLive } from "./liveness.ts";
import { retakeRecord } from "./record-target.ts";
import { label, personaFor } from "../roles/persona.ts";
import { childEnv, hermeticEnv } from "../test-support/test-env.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { storeFor } from "../store/private-store-write.ts";

const CONTEXT = new URL("./context.ts", import.meta.url).pathname;
const RECORDER = new URL("./inbox-record.ts", import.meta.url).pathname;
// The test sessions' pid: past any pid the OS hands out (macOS 99999, Linux at most
// 2^22), so `--all` never finds a real process behind it.
const PID = 99_999_999;
const MIN = 60_000;
const NOW = Date.parse("2026-11-22T12:00:00Z");

const assistant = (input, read = 0, create = 0, extra = {}) =>
  JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: input,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: create,
        output_tokens: 999,
      },
    },
    ...extra,
  });

let root, sessions, context, transcript;
const roots = [];
beforeEach(() => {
  root = realpathSync(tempDir("context-test-"));
  roots.push(root);
  sessions = join(root, ".sessions");
  context = join(root, ".context");
  transcript = join(root, "s1.jsonl");
  mkdirSync(sessions);
  writeFileSync(
    join(sessions, "prd-t.json"),
    JSON.stringify({ pid: PID, kind: "prd", started: new Date().toISOString() }),
  );
});
afterAll(() => {
  for (const r of roots) {
    if (existsSync(context)) chmodSync(context, 0o755);
    rmSync(r, { recursive: true, force: true });
  }
});

// Only these reach a spawned hook or CLI: no machine config, no account state, and a temp
// HOME, so the real ~/.risa (an account swap under way) never reaches a test (RISA-2209).
const baseEnv = () =>
  childEnv({
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_MACHINE_CONFIG: "",
    RISA_ACCOUNT_STATE: "",
    HOME: root,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "prd-t",
    RISA_SESSION_PID: String(PID),
  });
const hook = (input, extra = {}) =>
  spawnSync("node", [CONTEXT, "hook"], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: { ...baseEnv(), ...extra },
  });
const sizeFile = () => JSON.parse(readFileSync(join(context, "prd-t.json"), "utf8"));
// The hook's turn in-process (hookTurn): its output as `stdout`, and its choice, `told` (the
// size step's reason).
const turn = (input, extra = {}) => {
  const t = hookTurn(JSON.stringify(input), { ...baseEnv(), ...extra });
  return { stdout: t.output, told: t.told };
};
const contextOf = (out) => JSON.parse(out).hookSpecificOutput;
// A slice's checkout: a git repo on a slice branch, at DIR.
const sliceRepo = (dir) => {
  mkdirSync(dir);
  gitInit(["-q", "-b", "slice/t/1", dir]);
  return dir;
};

describe("the hook as a command", () => {
  it("under the limit prints nothing and writes the size", () => {
    writeFileSync(transcript, assistant(100, 50_000, 0));
    const r = hook({ transcript_path: transcript });
    expect([r.status, r.stdout]).toEqual([0, ""]);
    expect(sizeFile()).toMatchObject({ pid: PID, size: 50_100 });
  });

  it("reads the builder mark and its conversation from the session's record (RISA-4686)", () => {
    const record = {
      pid: PID,
      kind: "prd",
      builder: true,
      sessionId: "c1",
      started: new Date().toISOString(),
    };
    writeFileSync(join(sessions, "prd-t.json"), JSON.stringify(record));
    const told = (size) => {
      writeFileSync(transcript, assistant(size));
      return turn({ transcript_path: transcript }).told;
    };
    expect([300_000, 40_000, 280_000].map(told)).toEqual([null, null, null]);
    expect(told(40_000)).toMatchObject({ to: "builder", compactions: 2 });
    expect(sizeFile()).toMatchObject({ conversation: "c1", compactions: 2 });
  });

  it("under the limit prints nothing while the parent's machine config is mid-swap", () => {
    // The parent's own environment names a machine whose current account isn't this
    // session's: the spawned hook must not see it.
    const machine = join(root, "machine.json");
    const state = join(root, "account.json");
    const home = join(root, "real-home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    const config = JSON.stringify({
      repos: [],
      accounts: [
        { name: "main", dir: "~/.claude" },
        { name: "work", dir: join(root, "acct-work") },
      ],
    });
    const swapped = JSON.stringify({ account: "work", at: "2026-11-28T10:00:00.000Z", auto: false });
    for (const [file, text] of [
      [machine, config],
      [state, swapped],
      [join(home, ".risa", "machine.json"), config],
      [join(home, ".risa", "account.json"), swapped],
    ])
      writeFileSync(file, text);
    const keys = ["RISA_MACHINE_CONFIG", "RISA_ACCOUNT_STATE", "HOME", "CLAUDE_CONFIG_DIR"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
    });
    try {
      expect(baseEnv()).toMatchObject({ RISA_MACHINE_CONFIG: "", RISA_ACCOUNT_STATE: "", HOME: root });
      writeFileSync(transcript, assistant(100, 50_000, 0));
      const r = hook({ transcript_path: transcript });
      expect([r.status, r.stdout]).toEqual([0, ""]);
      expect(sizeFile().swapToldAt).toBeUndefined();
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it("past hard adds the reminder as context, then stays quiet inside the repeat time", () => {
    writeFileSync(transcript, assistant(1, 240_000));
    const first = turn({ transcript_path: transcript });
    expect(contextOf(first.stdout).hookEventName).toBe("PostToolUse");
    const hard = { kind: "hard", to: "orchestrator", size: 240_001, limit: 225_000, hard: 225_000 };
    expect(first.told).toEqual(hard);
    expect(turn({ transcript_path: transcript })).toMatchObject({ stdout: "", told: null });
    const again = turn({ transcript_path: transcript }, { RISA_CONTEXT_REMIND_MIN: "0.00001" });
    expect(contextOf(again.stdout).additionalContext).not.toBe("");
    expect(again.told).toEqual(hard);
  });

  it("takes the soft and hard limits from the environment", () => {
    writeFileSync(transcript, assistant(1, 120_000));
    const env = { RISA_CONTEXT_LIMIT: "100000", RISA_CONTEXT_HARD_LIMIT: "110000" };
    expect(turn({ transcript_path: transcript }, env).told).toMatchObject({
      kind: "hard",
      limit: 110_000,
      hard: 110_000,
    });
    writeFileSync(transcript, assistant(1, 105_000));
    expect(turn({ transcript_path: transcript }, env).told).toMatchObject({
      kind: "soft",
      limit: 100_000,
      hard: 110_000,
    });
  });

  it("at 125k tells an orchestrator to rotate at the next wave boundary, and leaves its slice agent alone", () => {
    writeFileSync(transcript, assistant(1, 125_000));
    // Soft, never hard: the soft words wait for the wave boundary.
    expect(turn({ transcript_path: transcript }).told).toEqual({
      kind: "soft",
      to: "orchestrator",
      size: 125_001,
      limit: 120_000,
      hard: 225_000,
    });
    // A slice agent of that orchestrator: its own transcript, its own 175k limit.
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 125_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }).stdout).toBe("");
  });

  it("delivers a waiting nudge once and marks it in the record", () => {
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript });
    writeFileSync(
      join(context, "prd-t.json"),
      JSON.stringify({ ...sizeFile(), nudgeAt: new Date().toISOString() }),
    );
    expect(turn({ transcript_path: transcript }).told).toMatchObject({
      kind: "nudge",
      to: "orchestrator",
      size: 240_001,
    });
    expect(sizeFile().nudgeDeliveredAt).toBeTruthy();
    expect(hook({ transcript_path: transcript }).stdout).toBe("");
  });

  it("is silent while kept and speaks again once the keep has expired", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    mkdirSync(context);
    const keep = (until) =>
      writeFileSync(
        join(context, "prd-t.json"),
        JSON.stringify({ pid: PID, keep: { reason: "landing", until } }),
      );
    keep(new Date(Date.now() + 10 * MIN).toISOString());
    expect(hook({ transcript_path: transcript }).stdout).toBe("");
    keep(new Date(Date.now() - MIN).toISOString());
    expect(turn({ transcript_path: transcript }).told).toMatchObject({ kind: "soft", size: 170_001 });
  });

  it("gives a subagent's call the loop's words from its own transcript, leaving the session's size", () => {
    writeFileSync(transcript, assistant(1, 40_000));
    hook({ transcript_path: transcript });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    const r = turn({ transcript_path: transcript, agent_id: "a1", agent_type: "general-purpose" });
    expect(r.stdout).not.toBe("");
    expect(r.told).toEqual({
      kind: "soft",
      to: "loop",
      size: 180_001,
      limit: 175_000,
      hard: 300_000,
    });
    expect(sizeFile().size).toBe(40_001);
    // Its transcript missing: nothing, and never the session's transcript instead.
    expect(hook({ transcript_path: transcript, agent_id: "a2" }).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "prd-t", "a2.json"))).toBe(false);
  });

  it("gives a backlog session the backlog words, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    const asBacklog = { RISA_SESSION_NAME: "backlog" };
    writeFileSync(transcript, assistant(1, 100_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }, asBacklog).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "backlog"))).toBe(false);
    expect(turn({ transcript_path: transcript }, asBacklog).told).toEqual({
      kind: "soft",
      to: "backlog",
      size: 100_001,
      limit: 90_000,
      hard: null,
    });
  });

  it("gives a coordinator session the coordinator's words, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "coordinator.json"),
      JSON.stringify({ pid: PID, kind: "coordinator", started: new Date().toISOString() }),
    );
    const asCoordinator = { RISA_SESSION_NAME: "coordinator" };
    writeFileSync(transcript, assistant(1, 260_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a3.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a3" }, asCoordinator).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "coordinator"))).toBe(false);
    expect(turn({ transcript_path: transcript }, asCoordinator).told).toEqual({
      kind: "soft",
      to: "coordinator",
      size: 260_001,
      limit: 250_000,
      hard: null,
    });
  });

  it("gives the inbox session its hand-off by the main checkout's path, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "inbox.json"),
      JSON.stringify({ pid: PID, kind: "inbox", started: new Date().toISOString() }),
    );
    const asInbox = { RISA_SESSION_NAME: "inbox" };
    writeFileSync(transcript, assistant(1, 170_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a2.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a2" }, asInbox).stdout).toBe("");
    const r = turn({ transcript_path: transcript }, asInbox);
    expect(r.told).toEqual({ kind: "urgent", to: "inbox", size: 170_001, limit: 125_000, hard: null });
    // The sessions folder is <main>/.loops/.sessions; here <root>/.sessions, so main is root's parent.
    expect(contextOf(r.stdout).additionalContext).toBe(
      backlogUrgentReminder(170_001, 125_000, inboxRotate(dirname(root))),
    );
    // A project naming its own command (the sample project's `risa`) is handed that.
    writeFileSync(join(context, "inbox.json"), "{}");
    const sample = new URL("../sample-project/risa.json", import.meta.url).pathname;
    const own = hook({ transcript_path: transcript }, { ...asInbox, RISA_CONFIG: sample });
    expect(contextOf(own.stdout).additionalContext).toBe(
      backlogUrgentReminder(170_001, 125_000, inboxRotate(dirname(root), "risa")),
    );
    expect(JSON.parse(readFileSync(join(context, "inbox.json"), "utf8"))).toMatchObject({ size: 170_001 });
  });

  it("gives a planner a planner's words past each limit, and its subagents the loop's", () => {
    writeFileSync(
      join(sessions, "plan-t.json"),
      JSON.stringify({ pid: PID, kind: "plan", topic: "t", auto: true, started: new Date().toISOString() }),
    );
    const asPlanner = { RISA_SESSION_NAME: "plan-t" };
    writeFileSync(transcript, assistant(1, 170_000));
    expect(turn({ transcript_path: transcript }, asPlanner).told).toEqual({
      kind: "soft",
      to: "planner",
      size: 170_001,
      limit: 160_000,
      hard: 250_000,
    });
    writeFileSync(transcript, assistant(1, 260_000));
    expect(turn({ transcript_path: transcript }, asPlanner).told).toMatchObject({
      kind: "hard",
      to: "planner",
      limit: 250_000,
    });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a3.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    expect(turn({ transcript_path: transcript, agent_id: "a3" }, asPlanner).told).toMatchObject({
      kind: "soft",
      to: "loop",
      size: 180_001,
    });
  });

  it("exits 0 with no output on a missing transcript, bad input or an unwritable folder", () => {
    for (const input of [{ transcript_path: join(root, "none.jsonl") }, "not json", {}]) {
      const r = hook(input);
      expect([r.status, r.stdout]).toEqual([0, ""]);
    }
    writeFileSync(transcript, assistant(1, 170_000));
    writeFileSync(context, "a file where the folder should be");
    const r = hook({ transcript_path: transcript });
    expect([r.status, r.stdout]).toEqual([0, ""]);
    rmSync(context);
  });

  it("does nothing outside a wrapped session, or for a session its record no longer names", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    const own = spawnSync("node", [CONTEXT, "hook"], {
      input: JSON.stringify({ transcript_path: transcript }),
      encoding: "utf8",
      // No session's variables, and a test home, so nothing the child writes reaches ~/.risa.
      env: hermeticEnv(process.env, { home: join(root, "test-home") }),
    });
    expect([own.status, own.stdout]).toEqual([0, ""]);
    expect(hook({ transcript_path: transcript }, { RISA_SESSION_PID: "77" }).stdout).toBe("");
    expect(existsSync(join(context, "prd-t.json"))).toBe(false);
  });
});

describe("the account swap's hand-off line", () => {
  // A machine with two accounts: main is Claude Code's default folder (a temp HOME's),
  // work a temp folder. The test sessions run on main unless CLAUDE_CONFIG_DIR says work.
  let home, work, machine, state;
  beforeEach(() => {
    home = join(root, "home");
    work = join(root, "acct-work");
    mkdirSync(home);
    mkdirSync(work);
    machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "main", dir: "~/.claude" },
          { name: "work", dir: work },
        ],
      }),
    );
    state = join(root, "account.json");
  });
  const swapTo = (account, at) => writeFileSync(state, JSON.stringify({ account, at, auto: false }));
  const env = (extra = {}) => ({
    HOME: home,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: state,
    ...extra,
  });
  const told = (r) => (r.stdout ? contextOf(r.stdout).additionalContext : "");

  it("tells a session on the old account its kind's hand-off once, and again after another swap", () => {
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    const line = handOffLine("prd", "t", "main", "work", { inbox: "" });
    expect(told(hook({ transcript_path: transcript }, env()))).toBe(line);
    expect(sizeFile().swapToldAt).toBe("2026-11-28T10:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    // Back to main: this session is on the current account again, so nothing.
    swapTo("main", "2026-11-28T11:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    swapTo("work", "2026-11-28T12:00:00.000Z");
    expect(told(hook({ transcript_path: transcript }, env()))).toBe(line);
    // Past a size limit too, the line leads the size reminder.
    writeFileSync(transcript, assistant(1, 240_000));
    swapTo("work", "2026-11-28T13:00:00.000Z");
    const both = turn({ transcript_path: transcript }, env());
    expect(told(both).startsWith(`${line}\n\n`)).toBe(true);
    expect(both.told).toMatchObject({ kind: "hard", size: 240_001 });
  });

  it("gives a backlog session its own hand-off, and never a subagent", () => {
    writeFileSync(
      join(sessions, "backlog-t.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("main", "2026-11-28T10:00:00.000Z");
    const asWork = env({ RISA_SESSION_NAME: "backlog-t", CLAUDE_CONFIG_DIR: work });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 50_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }, asWork).stdout).toBe("");
    expect(told(hook({ transcript_path: transcript }, asWork))).toBe(
      handOffLine("backlog", "backlog-t", "work", "main", { inbox: "" }),
    );
  });

  it("tells a hand-opened planner it carries on, and a managed one its hand-off", () => {
    const planner = (/** @type {string} */ name, /** @type {boolean} */ managed) =>
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ pid: PID, kind: "plan", topic: "t", managed, started: new Date().toISOString() }),
      );
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    planner("plan-t", false);
    const byHand = told(hook({ transcript_path: transcript }, env({ RISA_SESSION_NAME: "plan-t" })));
    expect(byHand).toBe(planCarryOnLine("t", "main", "work", false));
    planner("plan-u", true);
    const managed = told(hook({ transcript_path: transcript }, env({ RISA_SESSION_NAME: "plan-u" })));
    expect(managed).toBe(handOffLine("plan", "t", "main", "work"));
  });

  it("tells a session on the current account, or with no accounts, nothing", () => {
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env({ CLAUDE_CONFIG_DIR: work })).stdout).toBe("");
    expect(hook({ transcript_path: transcript }, env({ RISA_MACHINE_CONFIG: "" })).stdout).toBe("");
    writeFileSync(machine, JSON.stringify({ repos: [] }));
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    expect(sizeFile().swapToldAt).toBeUndefined();
  });
});

describe("pnpm prd context", () => {
  const cli = (args, extra = {}, cwd = root) =>
    spawnSync("node", [CONTEXT, ...args], { cwd, encoding: "utf8", env: { ...baseEnv(), ...extra } });

  it("prints the caller's size and its limits", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    hook({ transcript_path: transcript });
    expect(cli([]).stdout).toMatch(/^prd-t: 170k over soft\b.*120k.*225k/);
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript });
    expect(cli([]).stdout).toMatch(/^prd-t: 240k OVER hard\b.*120k.*225k/);
  });

  it("prints a backlog session's soft limit only", () => {
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    const asBacklog = { RISA_SESSION_NAME: "backlog" };
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript }, asBacklog);
    expect(cli([], asBacklog).stdout).toMatch(/^backlog: 240k over soft\b.*90k.*no hard/);
  });

  it("refuses --keep without a reason, and with one sets the expiry", () => {
    expect(cli(["--keep"]).status).toBe(2);
    expect(cli(["--keep", "  "]).status).toBe(2);
    const before = Date.now();
    const r = cli(["--keep", "landing under way"]);
    expect(r.status).toBe(0);
    const { keep } = sizeFile();
    expect(keep.reason).toBe("landing under way");
    expect(Date.parse(keep.until)).toBeGreaterThanOrEqual(before + 30 * MIN);
    expect(Date.parse(keep.until)).toBeLessThanOrEqual(Date.now() + 30 * MIN);
  });

  it("refuses --keep outside a wrapped session and from a slice branch", () => {
    expect(cli(["--keep", "x"], { RISA_SESSION_NAME: "" }).status).toBe(1);
    const r = cli(["--keep", "x"], {}, sliceRepo(join(root, "slice")));
    expect(r.status).toBe(1);
    expect(existsSync(join(context, "prd-t.json"))).toBe(false);
  });

  it("a failed git init stops the slice fixture before any later git command", () => {
    const { error, calls } = withOldGit(() => sliceRepo(join(root, "old-git")));
    expect(error).toBeInstanceOf(Error);
    expect(calls).toEqual([`init -q -b slice/t/1 ${join(root, "old-git")}`]);
  });

  it("--all --json lists live sessions only and ignores a stale size record", async () => {
    // Outlives any slow run (killed below): a child gone mid-test drops every row.
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      // A live process under a record that started long before it: a reused pid, not the session.
      writeFileSync(
        join(sessions, "prd-reused.json"),
        JSON.stringify({ pid: child.pid, started: new Date(Date.now() - 10 * MIN).toISOString() }),
      );
      writeFileSync(
        join(sessions, "prd-live.json"),
        JSON.stringify({ pid: child.pid, kind: "prd", started, model: "sonnet" }),
      );
      writeFileSync(join(sessions, "prd-stale.json"), JSON.stringify({ pid: child.pid, started }));
      writeFileSync(
        join(sessions, "prd-gone.json"),
        JSON.stringify({ pid: child.pid, started, ended: started }),
      );
      mkdirSync(context);
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({ pid: child.pid, kind: "backlog", started }),
      );
      writeFileSync(join(sessions, "prd-big.json"), JSON.stringify({ pid: child.pid, started }));
      writeFileSync(join(context, "prd-live.json"), JSON.stringify({ pid: child.pid, size: 165_000 }));
      writeFileSync(join(context, "prd-stale.json"), JSON.stringify({ pid: 1, size: 199_000 }));
      // No kind: a planner's limits (limitsFor), hard 250k.
      writeFileSync(join(context, "prd-big.json"), JSON.stringify({ pid: child.pid, size: 260_000 }));
      writeFileSync(join(context, "backlog.json"), JSON.stringify({ pid: child.pid, size: 230_000 }));
      const rows = JSON.parse(cli(["--all", "--json"]).stdout);
      const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
      // In name order, whatever the files' times; prd-t (the fixed PID) and prd-reused never.
      expect(rows.map((r) => r.name)).toEqual(["backlog", "prd-big", "prd-live", "prd-stale"]);
      expect(byName["prd-live"]).toMatchObject({
        model: "sonnet",
        size: 165_000,
        limit: 120_000,
        hard: 225_000,
        over: true,
        overHard: false,
        note: "165k over soft",
        userAt: null,
      });
      expect(byName["prd-stale"]).toMatchObject({ size: null, over: false, note: "no size yet" });
      expect(byName["prd-stale"].model).toBeNull();
      expect(byName["prd-big"]).toMatchObject({ over: true, overHard: true, note: "260k OVER hard" });
      expect(byName.backlog).toMatchObject({
        limit: 90_000,
        hard: null,
        over: true,
        overHard: false,
        note: "230k over soft",
      });
      // The text form: one line per row, in the same order.
      const lines = cli(["--all"]).stdout.split("\n").filter(Boolean);
      expect(lines.map((l) => l.split("  ")[0])).toEqual(rows.map((r) => r.name));
    } finally {
      child.kill();
    }
  });

  it("--all --json gives each row its flavor label: starfleet's, and null under none or for a session the user doesn't talk to", () => {
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({ pid: child.pid, kind: "backlog", started, remote: "Adm Morrow · backlog (sample)" }),
      );
      writeFileSync(join(sessions, "prd-x.json"), JSON.stringify({ pid: child.pid, kind: "prd", started }));
      writeFileSync(join(sessions, "inbox.json"), JSON.stringify({ pid: child.pid, kind: "inbox", started }));
      mkdirSync(context);
      writeFileSync(join(context, "prd-x.json"), JSON.stringify({ pid: child.pid, size: 50_000 }));
      const listed = (flavor) => {
        const machine = join(root, `machine-${flavor}.json`);
        writeFileSync(machine, JSON.stringify({ flavor, repos: [] }));
        const out = cli(["--all", "--json"], { RISA_MACHINE_CONFIG: machine });
        return Object.fromEntries(JSON.parse(out.stdout).map((r) => [r.name, r]));
      };
      const starfleet = listed("starfleet");
      const inbox = label(personaFor("inbox", "inbox", "starfleet"));
      expect(inbox).not.toBe("");
      expect(starfleet.backlog.label).toBe("Admiral Morrow");
      expect(starfleet.inbox.label).toBe(inbox);
      // No persona for an orchestrator: the user doesn't talk to it (RISA-1688).
      expect(starfleet["prd-x"].label).toBeNull();
      const none = listed("none");
      expect(none.backlog.label).toBeNull();
      expect(none.inbox.label).toBeNull();
      // Every other field the same under either flavor.
      const rest = (/** @type {any} */ r) => ({ ...r, label: undefined });
      for (const name of ["backlog", "inbox", "prd-x"])
        expect(rest(none[name])).toEqual(rest(starfleet[name]));
      expect(starfleet["prd-x"]).toMatchObject({ size: 50_000, limit: 120_000, hard: 225_000, over: false });
    } finally {
      child.kill();
    }
  });

  it("gives each live row userAt and liveModel: its own heartbeat record's under its pid, never an agent's", () => {
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      for (const name of ["prd-typed", "prd-other-pid", "prd-none", "prd-agent-only"])
        writeFileSync(
          join(sessions, `${name}.json`),
          JSON.stringify({ pid: child.pid, kind: "prd", started }),
        );
      const beat = (name, file, record) => {
        const dir = join(root, ".heartbeat", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, file), JSON.stringify(record));
      };
      const typed = "2026-11-22T11:58:00.000Z";
      const answer = { type: "assistant", message: { model: "claude-opus-5-6" } };
      writeFileSync(join(root, "typed.jsonl"), `${JSON.stringify(answer)}\n`);
      const log = { transcript: join(root, "typed.jsonl") };
      beat("prd-typed", "session.json", { pid: child.pid, agent: null, promptAt: typed, ...log });
      // An agent's later promptAt under the same pid never counts.
      beat("prd-typed", "agent-1.json", {
        pid: child.pid,
        agent: "agent-1",
        promptAt: "2026-11-22T11:59:00.000Z",
      });
      // A record left by an earlier session under the name: another pid.
      beat("prd-other-pid", "session.json", { pid: PID, agent: null, promptAt: typed, ...log });
      beat("prd-agent-only", "agent-2.json", { pid: child.pid, agent: "agent-2", promptAt: typed });
      const rows = liveSizes(sessions, { flavor: "none" });
      const byName = Object.fromEntries(rows.map((r) => [r.name, r.userAt]));
      expect(byName).toEqual({
        "prd-agent-only": null,
        "prd-none": null,
        "prd-other-pid": null,
        "prd-typed": typed,
      });
      // The model it runs on is read from that same record's transcript.
      expect(rows.filter((r) => r.liveModel).map((r) => [r.name, r.liveModel])).toEqual([
        ["prd-typed", "claude-opus-5-6"],
      ]);
    } finally {
      child.kill();
    }
  });

  it("--all reads many records' processes with one ps", () => {
    // A ps on PATH that logs its calls and calls every pid asked a just-started process.
    const bin = join(root, "bin");
    const calls = join(root, "ps-calls");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "ps"),
      `#!/bin/sh\necho "$*" >>"${calls}"\nfor last; do :; done\nfor p in $(echo "$last" | tr , ' '); do echo "$p S 00:00"; done\n`,
    );
    chmodSync(join(bin, "ps"), 0o755);
    const started = new Date().toISOString();
    const names = Array.from({ length: 30 }, (_, i) => `prd-many-${i}`);
    for (const [i, name] of names.entries())
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: 2000 + i, kind: "prd", started }));
    const out = cli(["--all", "--json"], { PATH: `${bin}:${process.env.PATH}` }).stdout;
    expect(JSON.parse(out).map((r) => r.name)).toEqual(expect.arrayContaining(names));
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("--all never takes the test sessions' fixed pid for a live process", () => {
    // prd-t (every test's session) under a pid a busy machine could hand out was --all's row.
    expect(processOf(PID)).toBeNull();
    expect(JSON.parse(cli(["--all", "--json"]).stdout)).toEqual([]);
  });
});

describe("the session's inbox socket (RISA-4086)", () => {
  const SOCKET = "/fictional/run/claude-inbox-1.sock";
  // The env mark of a session Risa started accepting posts (offload-last-hop-4).
  const MARK = { RISA_INBOX_ACCEPT: "1" };
  const recordFile = () => join(sessions, "prd-t.json");
  const record = () => JSON.parse(readFileSync(recordFile(), "utf8"));
  const call = (socket, input = {}, extra = MARK) =>
    turn(
      { transcript_path: transcript, ...input },
      { ...extra, ...(socket === undefined ? {} : { CLAUDE_CODE_MESSAGING_SOCKET: socket }) },
    );
  beforeEach(() => writeFileSync(transcript, assistant(100, 50_000, 0)));

  it("the hook as a command records it in the session record", () => {
    const r = hook({ transcript_path: transcript }, { ...MARK, CLAUDE_CODE_MESSAGING_SOCKET: SOCKET });
    expect(r.status).toBe(0);
    expect(record().inboxSocket).toBe(SOCKET);
  });

  it("is recorded when a turn starts, after a call and when a turn ends; never on a call's start", () => {
    const before = record();
    for (const event of ["UserPromptSubmit", "PostToolUse", "Stop"]) {
      writeFileSync(recordFile(), JSON.stringify(before));
      call(SOCKET, { hook_event_name: event, session_id: "s1" });
      expect([event, record().inboxSocket]).toEqual([event, SOCKET]);
    }
    writeFileSync(recordFile(), JSON.stringify(before));
    call(SOCKET, { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read", tool_input: {} });
    expect(record()).toEqual(before);
  });

  it("is set, kept unwritten while unchanged, and removed when the env names none", () => {
    const before = record();
    call(SOCKET);
    expect(record()).toEqual({ ...before, inboxSocket: SOCKET });
    const written = statSync(recordFile());
    call(SOCKET);
    const again = statSync(recordFile());
    expect([again.ino, again.mtimeMs]).toEqual([written.ino, written.mtimeMs]);
    call(undefined);
    expect(record()).toEqual(before);
  });

  it("an empty socket sets none", () => {
    call("");
    expect(record()).not.toHaveProperty("inboxSocket");
  });

  it("records none without the session's mark, nor into a Codex record", () => {
    const before = record();
    call(SOCKET, {}, {});
    call(SOCKET, {}, { RISA_INBOX_ACCEPT: "" });
    expect(record()).toEqual(before);
    const codex = { ...before, cli: "codex" };
    writeFileSync(recordFile(), JSON.stringify(codex));
    call(SOCKET);
    expect(record()).toEqual(codex);
  });

  it("leaves an ended record and a missing one alone", () => {
    const ended = {
      pid: PID,
      kind: "prd",
      started: new Date().toISOString(),
      ended: new Date().toISOString(),
    };
    writeFileSync(recordFile(), JSON.stringify(ended));
    recordInbox({
      ...MARK,
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: "prd-t",
      CLAUDE_CODE_MESSAGING_SOCKET: SOCKET,
    });
    expect(record()).toEqual(ended);
    recordInbox({
      ...MARK,
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: "prd-gone",
      CLAUDE_CODE_MESSAGING_SOCKET: SOCKET,
    });
    expect(existsSync(join(sessions, "prd-gone.json"))).toBe(false);
  });

  it("a session restarted under a new pid takes its record back; a live, ended, signed-off, rotating or other one's is left (RISA-4608)", () => {
    const gone = runGroup("true", []).pid;
    const base = { kind: "coordinator", headless: "true", sessionId: "s1", started: "2026-11-29T10:00:00Z" };
    const retake = (over = {}, id = "s1") => {
      const before = { ...base, pid: gone, ...over };
      writeFileSync(recordFile(), JSON.stringify(before));
      const pid = retakeRecord(sessions, "prd-t", before, id, () => process.pid);
      expect(record().pid).toBe(pid);
      return record();
    };
    const after = retake();
    expect(after.pid).toBe(process.pid);
    expect(recordLive({ ...after, headless: undefined })).toBe(true);
    for (const over of [
      { ended: "x" },
      { bye: "x" },
      { rotating: true },
      { cli: "codex" },
      { headless: false },
    ])
      expect(retake(over).pid).toBe(gone);
    expect(retake({}, "s2").pid).toBe(gone);
    expect(retake({ pid: process.ppid }).pid).toBe(process.ppid);
  });

  it("withInbox returns a new object with every other field as it was", () => {
    const r = { pid: 1, kind: "slice", inboxSocket: "/old.sock" };
    const set = withInbox(r, { CLAUDE_CODE_MESSAGING_SOCKET: SOCKET });
    expect(set).not.toBe(r);
    expect(set).toEqual({ pid: 1, kind: "slice", inboxSocket: SOCKET });
    expect(withInbox(r, {})).toEqual({ pid: 1, kind: "slice" });
    expect(r).toEqual({ pid: 1, kind: "slice", inboxSocket: "/old.sock" });
  });

  it("the recorder as a command records the socket and prints nothing", () => {
    const r = runGroup(process.execPath, [RECORDER, "hook"], {
      input: JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }),
      encoding: "utf8",
      env: { ...baseEnv(), ...MARK, CLAUDE_CODE_MESSAGING_SOCKET: SOCKET },
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(record().inboxSocket).toBe(SOCKET);
  });
});

describe("storeTopic", () => {
  it("is true only for a topic the planning store holds, with inbox.planning on", () => {
    const root = realpathSync(tempDir("context-store-"));
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_INBOX_STORE: join(root, "clones"),
    };
    const configWith = (/** @type {any} */ inbox) => {
      const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      raw.inbox = inbox;
      const path = join(root, `cfg-${inbox.planning}.json`);
      writeFileSync(path, JSON.stringify(raw));
      return path;
    };
    const on = { ...env, RISA_CONFIG: configWith({ repo: remote, planning: true }) };
    const off = { ...env, RISA_CONFIG: configWith({ repo: remote, planning: false }) };
    storeFor(remote, { env }).write("sample/t-plan.md", () => "# Plan\n", "plan", { log: () => {} });
    expect(storeTopic("t", on)).toBe(true);
    expect(storeTopic("u", on)).toBe(false);
    expect(storeTopic("t", off)).toBe(false);
  });
});

// RISA-2850: a session's kill by pattern is denied before it runs, before the session lookup.
describe("runHook's kill guard", () => {
  const sessions = tempDir("risa-kill-guard-");
  const env = { RISA_SESSION_NAME: "fixes-1", RISA_SESSIONS_DIR: sessions };
  const call = (event, tool, command) =>
    runHook(JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: { command } }), env, NOW);

  it("denies a PreToolUse Bash pkill", () => {
    const out = JSON.parse(call("PreToolUse", "Bash", "pkill -f x -n -U 501"));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(typeof out.hookSpecificOutput.permissionDecisionReason).toBe("string");
  });

  it("leaves a PostToolUse with the same command, a non-Bash tool and a plain kill as before", () => {
    expect([
      call("PostToolUse", "Bash", "pkill -f x"),
      call("PreToolUse", "Read", "pkill -f x"),
      call("PreToolUse", "Bash", "kill 123"),
    ]).toEqual(["", "", ""]);
  });

  // RISA-3452: a Bash call's stdin is never closed, so a cat with no file waits forever.
  it("denies a PreToolUse Bash cat with no file and leaves a cat of a file", () => {
    const out = JSON.parse(call("PreToolUse", "Bash", "cat >> /dev/null"));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(call("PreToolUse", "Bash", "cat plan.md")).toBe("");
  });

  // RISA-3937: a Read or a cat of the machine file puts the hub's password in the transcript.
  it("denies a PreToolUse Read and a Bash cat of the machine file", () => {
    const read = runHook(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: "~/.risa/machine.json" },
      }),
      env,
      NOW,
    );
    for (const out of [read, call("PreToolUse", "Bash", "cat ~/.risa/machine.json")])
      expect(JSON.parse(out).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  });

  // RISA-1619: the Agent tool runs no shell, so a `$(cat …)` prompt reaches the agent as text.
  const agent = (event, tool, prompt) =>
    runHook(JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: { prompt } }), env, NOW);

  it("denies a PreToolUse Agent or Task call whose prompt is a $(cat …)", () => {
    for (const tool of ["Agent", "Task"]) {
      const out = JSON.parse(agent("PreToolUse", tool, "$(cat /tmp/p.txt)"));
      expect(out.hookSpecificOutput, tool).toMatchObject({
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      });
      expect(typeof out.hookSpecificOutput.permissionDecisionReason, tool).toBe("string");
    }
  });

  it("leaves an Agent call with a file-pointer prompt and a PostToolUse Agent call as before", () => {
    expect([
      agent("PreToolUse", "Agent", "Read /Users/x/.risa/tmp/s3.md whole first and follow it"),
      agent("PostToolUse", "Agent", "$(cat /tmp/p.txt)"),
    ]).toEqual(["", ""]);
  });

  // RISA-2669: a subagent's message goes out as its orchestrator; the session's own may send.
  const SEND = `${toolCmd.prd} message caretook --to orchestrator:t1 "q"`;
  const bash = (/** @type {Record<string, unknown>} */ extra) =>
    JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: SEND },
      ...extra,
    });

  it("denies a subagent's message send, naming the Question: way, and allows the session's own", () => {
    const out = JSON.parse(runHook(bash({ agent_id: "a1b2" }), env, NOW));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("Question:");
    expect(runHook(bash({}), env, NOW)).toBe("");
  });

  // RISA-6103: each guard was a Node process of its own, over a second on each Bash call.
  it("starts no other Node for its guards", () => {
    const dir = tempDir("risa-hook-starts-");
    const log = join(dir, "starts");
    const count = join(dir, "count.cjs");
    writeFileSync(
      count,
      `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv[1] + "\\n");`,
    );
    const hook = fileURLToPath(new URL("./context.ts", import.meta.url));
    const r = runGroup("node", [hook, "hook"], {
      env: { ...process.env, ...env, RISA_CONFIG: SAMPLE_CONFIG, NODE_OPTIONS: `--require ${count}` },
      input: bash({ agent_id: "a1b2", tool_input: { command: 'risa message lamp "q"' } }),
      encoding: "utf8",
      limit: 30,
    });
    expect(String(r.stdout), String(r.stderr)).toContain("Question:");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([hook]);
  });

  it("allows a subagent's send when its guard fails, saying so on stderr", () => {
    const root = tempDir("risa-msg-guard-");
    copyLoops(root, { roots: ["loops/sessions/context.ts", "loops/sessions/kill-guard.ts"] });
    rmSync(join(root, "loops/sessions/subagent-message-guard.ts"), { force: true });
    const r = runGroup("node", [join(root, "loops/sessions/context.ts"), "hook"], {
      env: { ...process.env, ...env, RISA_CONFIG: SAMPLE_CONFIG },
      input: bash({ agent_id: "a1b2" }),
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(String(r.stdout)).toBe("");
    expect(String(r.stderr)).toMatch(/guard failed.*allowed/);
  });
});
